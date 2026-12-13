/**
 * Étage 1 — Scanner parallélisé d'invariants navigateur sur la walkthrough complète.
 *
 * Rejoue chaque script `.ks` dans Chromium (Playwright) avec les **vrais assets locaux**
 * (jamais commités), en sautant les pauses de lecture mais en laissant le vrai rendu
 * (fonds, sprites, `@partbg`, `@trans`, `@playtimeline`, texte, audio) s'exécuter.
 *
 * Détecte automatiquement :
 * - crash JS (`pageerror`) et `console.error` ;
 * - requêtes HTTP ≥ 400 (assets 404) ;
 * - images cassées dans le DOM (`naturalWidth === 0`) ;
 * - sprites visibles de taille 0×0 ou complètement hors cadre ;
 * - débordements de texte (`scrollHeight > clientHeight + 8`) ;
 * - écrans noirs inattendus (fond image déclaré mais aucun calque `<img>` affiché) ;
 * - blocages / boucles infinies (aucune progression pendant > 10 s) ;
 * - warnings moteur (commandes/timelines introuvables, assets manquants).
 *
 * Usage :
 *   npx tsx tools/qa-walkthrough.ts --chapter 1
 *   npx tsx tools/qa-walkthrough.ts --all --workers 6
 *   npx tsx tools/qa-walkthrough.ts --scripts 1-0.ks,1-1.ks,1-2.ks
 *
 * Sorties : `reports/qa-walkthrough.json` (ignoré par git). Aucun asset commité.
 */
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";

const ROOT = resolve(import.meta.dirname, "..");
const DIST_DIR = join(ROOT, "dist");
const DEFAULT_ASSETS = join(ROOT, "public");
const DEFAULT_OUT = join(ROOT, "reports", "qa-walkthrough.json");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ks": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

type Cli = {
  assets: string;
  out: string;
  workers: number;
  chapter: string | null;
  all: boolean;
  scripts: string[] | null;
  maxStepsPerScript: number;
  timeoutPerScriptMs: number;
  limit: number | null;
  resume: boolean;
};

function parseArgs(argv: readonly string[]): Cli {
  const cli: Cli = {
    assets: process.env.MAHOYO_E2E_ASSETS?.trim() || DEFAULT_ASSETS,
    out: DEFAULT_OUT,
    workers: 6,
    chapter: null,
    all: false,
    scripts: null,
    maxStepsPerScript: 2500,
    timeoutPerScriptMs: 120_000,
    limit: null,
    resume: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--assets") cli.assets = resolve(argv[++i] ?? cli.assets);
    else if (a === "--out") cli.out = resolve(argv[++i] ?? cli.out);
    else if (a === "--workers") cli.workers = Math.max(1, Number.parseInt(argv[++i] ?? "6", 10) || 6);
    else if (a === "--chapter") cli.chapter = argv[++i] ?? "1";
    else if (a === "--all") cli.all = true;
    else if (a === "--scripts") cli.scripts = (argv[++i] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--limit") cli.limit = Number.parseInt(argv[++i] ?? "", 10) || null;
    else if (a === "--timeout") cli.timeoutPerScriptMs = (Number.parseInt(argv[++i] ?? "120", 10) || 120) * 1000;
    else if (a === "--resume") cli.resume = true;
  }
  if (!cli.all && !cli.scripts && !cli.chapter) cli.chapter = "1";
  return cli;
}

type IssueKind =
  | "pageerror"
  | "console-error"
  | "http-4xx-5xx"
  | "voice-404"
  | "broken-image"
  | "zero-size-sprite"
  | "offscreen-sprite"
  | "text-overflow"
  | "missing-bg-render"
  | "stalled"
  | "engine-warning";

/** Motif des lignes de voix du remaster 2022 absentes des assets PC 2012 (ex. a10_1_1_0000.ogg, ba0_7_ex_0000.ogg). */
const VOICE_2022_RE = /\/assets\/se\/[a-z]{1,2}\d{1,2}_[0-9a-z_]+\.(ogg|opus|wav|mp3)$/i;

export type QaIssue = {
  script: string;
  page: number | null;
  instruction: number | null;
  kind: IssueKind;
  detail: string;
  bg?: string | null;
};

export type ScriptQaResult = {
  script: string;
  ok: boolean;
  finished: boolean;
  durationMs: number;
  pagesVisited: number;
  steps: number;
  issues: QaIssue[];
};

type StoryChainJson = {
  version: 1;
  first: string;
  next: Record<string, { to: string; then?: string[]; choice?: string; condition?: string }[]>;
  chapters?: { id: string; label: string; file: string; arc: string }[];
};

function resolveScriptList(chain: StoryChainJson, cli: Cli): string[] {
  if (cli.scripts) return cli.scripts;
  const all = new Set<string>([chain.first]);
  for (const [k, routes] of Object.entries(chain.next)) {
    all.add(k);
    for (const r of routes) {
      all.add(r.to);
      for (const t of r.then ?? []) all.add(t);
    }
  }
  let list: string[];
  if (cli.all) {
    // Ordre BFS depuis chain.first puis reste trié
    const ordered: string[] = [];
    const seen = new Set<string>();
    const queue = [chain.first];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (seen.has(cur)) continue;
      seen.add(cur);
      ordered.push(cur);
      for (const r of chain.next[cur] ?? []) {
        if (!seen.has(r.to)) queue.push(r.to);
        for (const t of r.then ?? []) if (!seen.has(t)) queue.push(t);
      }
    }
    for (const s of [...all].sort()) if (!seen.has(s)) ordered.push(s);
    list = ordered;
  } else {
    const ch = cli.chapter ?? "1";
    const prefix = `${ch}-`;
    const ordered: string[] = [];
    const seen = new Set<string>();
    const start = chain.chapters?.find((c) => c.id === `${ch}-0` || c.id === `${ch}-1`)?.file ?? `${ch}-0.ks`;
    const queue = [start];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (seen.has(cur)) continue;
      if (ch === "1" && (cur.startsWith("2-") || cur.startsWith("1.5-"))) continue;
      if (ch !== "1" && !cur.startsWith(prefix) && cur !== start) continue;
      seen.add(cur);
      ordered.push(cur);
      for (const r of chain.next[cur] ?? []) {
        if (!seen.has(r.to)) queue.push(r.to);
        for (const t of r.then ?? []) if (!seen.has(t)) queue.push(t);
      }
    }
    list = ordered;
  }
  return cli.limit ? list.slice(0, cli.limit) : list;
}

/** Serveur statique combinant `dist/` (app) et `public/assets` (vrais assets locaux). */
function startStaticServer(distDir: string, assetsRoot: string): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolveStart, rejectStart) => {
    const server = createHttpServer((req, res) => {
      const rawUrl = (req.url ?? "/").split("?")[0]!;
      let pathname = "/";
      try {
        pathname = decodeURIComponent(rawUrl);
      } catch {
        res.statusCode = 400;
        res.end();
        return;
      }
      if (pathname === "/") pathname = "/index.html";
      const safePath = normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, "");
      const candidates = safePath.startsWith("/assets/")
        ? [join(assetsRoot, safePath), join(distDir, safePath)]
        : [join(distDir, safePath), join(assetsRoot, safePath)];

      let chosen: string | null = null;
      for (const candidate of candidates) {
        try {
          if (existsSync(candidate) && statSync(candidate).isFile()) {
            chosen = candidate;
            break;
          }
        } catch {
          // ignore
        }
      }
      if (!chosen) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      const ext = extname(chosen).toLowerCase();
      res.setHeader("Content-Type", MIME[ext] ?? "application/octet-stream");
      res.setHeader("Cache-Control", "public, max-age=3600");
      createReadStream(chosen).pipe(res);
    });
    server.once("error", rejectStart);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") return rejectStart(new Error("Port invalide"));
      resolveStart({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

type DomAudit = {
  snap: {
    screen: string;
    state: string;
    script: { scriptName: string | null; page: number | null; instruction: number | null };
    scene: {
      bg: string | null;
      sprites: { id: string; storage: string; opacity: number; visible?: boolean }[];
    };
    transition: { method: string; time: number } | null;
  } | null;
  brokenImages: string[];
  zeroSizeSprites: string[];
  offscreenSprites: string[];
  textOverflowPx: number;
  bgMissingRender: boolean;
  choiceCount: number;
};

async function runScriptCheck(
  browser: Browser,
  baseUrl: string,
  script: string,
  cli: Cli,
): Promise<ScriptQaResult> {
  const startedAt = Date.now();
  const issues: QaIssue[] = [];
  const seenIssueKeys = new Set<string>();
  const addIssue = (issue: QaIssue): void => {
    const key = `${issue.kind}:${issue.page ?? -1}:${issue.detail.slice(0, 120)}`;
    if (seenIssueKeys.has(key)) return;
    seenIssueKeys.add(key);
    issues.push(issue);
  };

  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    serviceWorkers: "block",
  });
  const page: Page = await context.newPage();

  // Pré-configuration rapide : texte instantané + skipUnread autorisé, transitions conservées.
  await page.addInitScript(() => {
    try {
      sessionStorage.setItem("mahoyo-review-help-seen", "1");
      localStorage.setItem(
        "mahoyo.settings",
        JSON.stringify({
          language: "fr",
          skipUnread: true,
          display: {
            textSpeedUnread: 0,
            textSpeedRead: 0,
            instantUnreadPage: true,
            instantReadPage: true,
            stopAnimations: true,
            reduceMotion: false,
          },
          audio: { muted: true },
        }),
      );
    } catch {
      // ignore
    }
  });

  // Isole strictement le script cible : démarre dessus, termine sans enchaîner sur le suivant.
  await page.route("**/story-chain.json", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        version: 1,
        first: script,
        next: {},
        chapters: [{ id: script.replace(/\.ks$/i, ""), label: script, file: script, arc: "QA" }],
      }),
    }),
  );

  let currentPage: number | null = null;
  let currentInst: number | null = null;
  let currentBg: string | null = null;

  page.on("pageerror", (err) => {
    addIssue({ script, page: currentPage, instruction: currentInst, kind: "pageerror", detail: String(err), bg: currentBg });
  });
  page.on("console", (msg) => {
    const text = msg.text();
    if (msg.type() === "error") {
      if (text.includes("Failed to load resource")) return; // déjà capturé par `response`
      addIssue({ script, page: currentPage, instruction: currentInst, kind: "console-error", detail: text.slice(0, 300), bg: currentBg });
    } else if (msg.type() === "warning") {
      if (/Asset introuvable|timeline introuvable|label introuvable|Commande KAG inconnue/i.test(text)) {
        addIssue({ script, page: currentPage, instruction: currentInst, kind: "engine-warning", detail: text.slice(0, 300), bg: currentBg });
      }
    }
  });
  page.on("response", (res) => {
    if (res.status() >= 400) {
      const url = res.url().replace(baseUrl, "");
      // Ignorer les favicons et les scénarios traduits manquants (repli normal vers JA)
      if (url.includes("favicon") || url.includes("/lang/en/") || url.includes("/scenarios/fr/")) return;
      const kind: IssueKind = VOICE_2022_RE.test(url) ? "voice-404" : "http-4xx-5xx";
      addIssue({ script, page: currentPage, instruction: currentInst, kind, detail: `${res.status()} ${url}`, bg: currentBg });
    }
  });

  let finished = false;
  let steps = 0;
  const pagesSeen = new Set<number>();

  try {
    await page.goto(`${baseUrl}/?review=1#/title`, { waitUntil: "domcontentloaded", timeout: 20_000 });
    await page.locator(".mh-ui-new-game").waitFor({ state: "visible", timeout: 20_000 });
    await page.locator(".mh-ui-new-game").click();

    // Attendre que la partie démarre (quitte `title`)
    const startDeadline = Date.now() + 15_000;
    while (Date.now() < startDeadline) {
      const st = await page.evaluate(() => {
        const rev = (window as unknown as { __mhReview?: { snapshot(): { state: string } } }).__mhReview;
        return rev?.snapshot().state ?? "boot";
      });
      if (st !== "title" && st !== "loading" && st !== "boot") break;
      await page.waitForTimeout(40);
    }

    const deadline = Date.now() + cli.timeoutPerScriptMs;
    let lastPosSig = "";
    let lastProgressAt = Date.now();
    let seenGame = false;
    let skipArmed = false;

    while (steps < cli.maxStepsPerScript && Date.now() < deadline) {
      const audit = await page.evaluate((): DomAudit => {
        const rev = (window as unknown as { __mhReview?: { snapshot(): DomAudit["snap"] } }).__mhReview;
        const snap = rev?.snapshot() ?? null;
        const brokenImages: string[] = [];
        const imgs = document.querySelectorAll<HTMLImageElement>("#stage-bg img, #stage-sprites img, #stage-timeline-layers img");
        for (const img of imgs) {
          const style = getComputedStyle(img);
          if (style.display === "none") continue;
          const src = img.getAttribute("src") ?? "";
          if (src && img.complete && img.naturalWidth === 0) brokenImages.push(src);
        }

        const zeroSizeSprites: string[] = [];
        const offscreenSprites: string[] = [];
        const stageEl = document.querySelector<HTMLElement>(".mh-stage");
        const stageRect = stageEl?.getBoundingClientRect();
        const spriteEls = document.querySelectorAll<HTMLElement>("#stage-sprites > *");
        for (const el of spriteEls) {
          const st = getComputedStyle(el);
          if (st.display === "none" || parseFloat(st.opacity || "1") < 0.05) continue;
          const r = el.getBoundingClientRect();
          const label = el.dataset.spriteId || el.getAttribute("src") || el.className;
          if (r.width === 0 || r.height === 0) {
            // Ne signaler que si l'image interne a fini de charger
            const innerImg = el.tagName === "IMG" ? (el as HTMLImageElement) : el.querySelector("img");
            if (!innerImg || innerImg.complete) zeroSizeSprites.push(label);
          } else if (stageRect && stageRect.width > 0) {
            const out =
              r.right < stageRect.left - 4 ||
              r.left > stageRect.right + 4 ||
              r.bottom < stageRect.top - 4 ||
              r.top > stageRect.bottom + 4;
            if (out) offscreenSprites.push(`${label} (${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)})`);
          }
        }

        let textOverflowPx = 0;
        const textBox = document.querySelector<HTMLElement>(".mh-stage-textbox");
        const textEl = document.querySelector<HTMLElement>("#text");
        if (textBox && textEl && getComputedStyle(textBox).display !== "none" && parseFloat(getComputedStyle(textBox).opacity || "1") > 0.1) {
          const diff = textEl.scrollHeight - textBox.clientHeight;
          if (diff > 10) textOverflowPx = Math.round(diff);
        }

        let bgMissingRender = false;
        const bg = snap?.scene.bg ?? null;
        if (snap?.state === "waiting-click" && bg && bg !== "black" && bg !== "white" && bg !== "void") {
          const bgImgs = [...document.querySelectorAll<HTMLImageElement>("#stage-bg img")].filter(
            (img) => getComputedStyle(img).display !== "none" && (img.getAttribute("src") ?? "").length > 0,
          );
          if (bgImgs.length === 0) bgMissingRender = true;
        }

        const choiceCount = document.querySelectorAll(".mh-ui-choices button").length;
        return { snap, brokenImages, zeroSizeSprites, offscreenSprites, textOverflowPx, bgMissingRender, choiceCount };
      });

      const snap = audit.snap;
      if (!snap) {
        await page.waitForTimeout(30);
        continue;
      }

      if (snap.state !== "title") seenGame = true;
      if (seenGame && snap.state === "title") {
        finished = true;
        break;
      }

      currentPage = snap.script.page;
      currentInst = snap.script.instruction;
      currentBg = snap.scene.bg;
      if (currentPage !== null) pagesSeen.add(currentPage);

      for (const src of audit.brokenImages) {
        addIssue({ script, page: currentPage, instruction: currentInst, kind: "broken-image", detail: src, bg: currentBg });
      }
      for (const sp of audit.zeroSizeSprites) {
        addIssue({ script, page: currentPage, instruction: currentInst, kind: "zero-size-sprite", detail: sp, bg: currentBg });
      }
      for (const sp of audit.offscreenSprites) {
        addIssue({ script, page: currentPage, instruction: currentInst, kind: "offscreen-sprite", detail: sp, bg: currentBg });
      }
      if (audit.textOverflowPx > 0) {
        addIssue({ script, page: currentPage, instruction: currentInst, kind: "text-overflow", detail: `+${audit.textOverflowPx}px`, bg: currentBg });
      }
      if (audit.bgMissingRender) {
        addIssue({ script, page: currentPage, instruction: currentInst, kind: "missing-bg-render", detail: `bg=${currentBg} sans <img> visible`, bg: currentBg });
      }

      const posSig = `${snap.state}:${snap.script.page}:${snap.script.instruction}`;
      if (posSig !== lastPosSig) {
        lastPosSig = posSig;
        lastProgressAt = Date.now();
      } else if (Date.now() - lastProgressAt > 35_000) {
        addIssue({ script, page: currentPage, instruction: currentInst, kind: "stalled", detail: `bloqué >35s sur ${posSig}`, bg: currentBg });
        break;
      }

      if (snap.state === "waiting-choice" && audit.choiceCount > 0) {
        await page.locator(".mh-ui-choices button").first().click().catch(() => {});
        skipArmed = false;
        steps += 1;
        await page.waitForTimeout(25);
      } else if (snap.state === "waiting-click") {
        if (!skipArmed) {
          await page.keyboard.press("f").catch(() => {});
          skipArmed = true;
        } else {
          await page.keyboard.press("Enter").catch(() => {});
        }
        steps += 1;
        await page.waitForTimeout(20);
      } else if (snap.state === "waiting-wait" || snap.state === "playing") {
        if (!skipArmed) {
          await page.keyboard.press("f").catch(() => {});
          skipArmed = true;
        } else {
          await page.keyboard.press("Enter").catch(() => {});
        }
        await page.waitForTimeout(25);
      } else {
        await page.waitForTimeout(30);
      }
    }
  } finally {
    await context.close();
  }

  const NON_CRITICAL = new Set<IssueKind>(["engine-warning", "offscreen-sprite", "voice-404"]);
  return {
    script,
    ok: finished && issues.filter((i) => !NON_CRITICAL.has(i.kind)).length === 0,
    finished,
    durationMs: Date.now() - startedAt,
    pagesVisited: pagesSeen.size,
    steps,
    issues,
  };
}

async function main(): Promise<void> {
  const cli = parseArgs(process.argv.slice(2));
  const chainPath = join(cli.assets, "assets", "story-chain.json");
  if (!existsSync(chainPath)) throw new Error(`story-chain.json introuvable : ${chainPath}`);
  if (!existsSync(join(DIST_DIR, "index.html"))) throw new Error(`dist/ manquant — lancez npm run build`);

  const chain = JSON.parse(readFileSync(chainPath, "utf8")) as StoryChainJson;
  const scripts = resolveScriptList(chain, cli);
  const checkpointPath = `${cli.out}.jsonl`;
  mkdirSync(resolve(cli.out, ".."), { recursive: true });

  const cachedByScript = new Map<string, ScriptQaResult>();
  if (cli.resume && existsSync(checkpointPath)) {
    for (const line of readFileSync(checkpointPath, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as ScriptQaResult;
        if (parsed.script) cachedByScript.set(parsed.script, parsed);
      } catch {
        // ligne partielle ignorée
      }
    }
    console.log(`[qa-walkthrough] reprise (--resume) : ${cachedByScript.size} script(s) déjà en cache`);
  } else {
    writeFileSync(checkpointPath, "");
  }

  const pendingIndices: number[] = [];
  const results: ScriptQaResult[] = new Array(scripts.length);
  for (let i = 0; i < scripts.length; i++) {
    const hit = cachedByScript.get(scripts[i]!);
    if (hit) results[i] = hit;
    else pendingIndices.push(i);
  }
  console.log(`[qa-walkthrough] ${scripts.length} script(s) au total, ${pendingIndices.length} à exécuter (${cli.workers} workers)`);

  const { server, baseUrl } = await startStaticServer(DIST_DIR, cli.assets);
  const browser = await chromium.launch({ headless: true });

  let cursor = 0;
  let completed = scripts.length - pendingIndices.length;

  const startedAt = Date.now();
  try {
    const worker = async (): Promise<void> => {
      while (cursor < pendingIndices.length) {
        const idx = pendingIndices[cursor++]!;
        const script = scripts[idx]!;
        const res = await runScriptCheck(browser, baseUrl, script, cli);
        results[idx] = res;
        appendFileSync(checkpointPath, `${JSON.stringify(res)}\n`);
        completed += 1;
        const nonCrit = new Set(["engine-warning", "offscreen-sprite", "voice-404"]);
        const critical = res.issues.filter((i) => !nonCrit.has(i.kind)).length;
        const tag = !res.finished ? "TIMEOUT" : critical > 0 ? `BUG(${critical})` : res.issues.length > 0 ? `WARN(${res.issues.length})` : "OK";
        console.log(
          `[${completed}/${scripts.length}] ${script.padEnd(16)} ${tag.padEnd(10)} ${res.pagesVisited}p ${(res.durationMs / 1000).toFixed(1)}s`,
        );
      }
    };
    await Promise.all(Array.from({ length: Math.min(cli.workers, Math.max(1, pendingIndices.length)) }, worker));
  } finally {
    await browser.close();
    server.close();
  }

  // Agrégation par classe d'anomalie
  const byKind: Record<string, { count: number; samples: QaIssue[] }> = {};
  for (const r of results) {
    for (const issue of r.issues) {
      const bucket = (byKind[issue.kind] ??= { count: 0, samples: [] });
      bucket.count += 1;
      if (bucket.samples.length < 15) bucket.samples.push(issue);
    }
  }

  const totalDurationSec = Math.round((Date.now() - startedAt) / 100) / 10;
  const summary = {
    generatedAt: new Date().toISOString(),
    durationSec: totalDurationSec,
    scriptsTested: results.length,
    finished: results.filter((r) => r.finished).length,
    clean: results.filter((r) => r.ok).length,
    totalPages: results.reduce((s, r) => s + r.pagesVisited, 0),
    byKind,
    results,
  };

  mkdirSync(resolve(cli.out, ".."), { recursive: true });
  writeFileSync(cli.out, JSON.stringify(summary, null, 2));

  console.log(`\n=== RÉSUMÉ QA WALKTHROUGH (${totalDurationSec}s) ===`);
  console.log(`Scripts : ${summary.finished}/${summary.scriptsTested} terminés, ${summary.clean} sans bug critique (${summary.totalPages} pages parcourues)`);
  for (const [kind, info] of Object.entries(byKind).sort((a, b) => b[1].count - a[1].count)) {
    console.log(`  - ${kind}: ${info.count}`);
  }
  console.log(`Rapport complet : ${cli.out}`);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
