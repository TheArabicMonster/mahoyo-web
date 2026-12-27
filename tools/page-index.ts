/** Index local de lecture. Uniquement les positions numériques, jamais le texte. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseStoryChain } from "../src/core/story-chain.js";
import { parseLanguageIndex, hasTranslation } from "../src/core/language.js";
import { lex } from "../src/kag/lexer.js";
import { parse } from "../src/kag/parser.js";
import { readingPages, type PageIndex } from "../src/player/page-progress.js";
import { mainStoryFiles } from "../src/ui/chapter-list.js";

const root = join(process.env.MAHOYO_E2E_ASSETS || "public", "assets");
const json = (file: string) => existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
const chain = parseStoryChain(json(join(root, "story-chain.json")));
if (chain) {
  const files = mainStoryFiles(chain);
  const index: PageIndex = {};
  for (const lang of ["ja", "fr", "en"]) {
    const base = lang === "ja" ? root : join(root, "lang", lang);
    const translation = lang === "ja" ? null : parseLanguageIndex(json(join(base, "index.json")));
    for (const file of files) {
      if (lang !== "ja" && !hasTranslation(translation, file)) continue;
      const path = join(base, "scenario", file);
      if (!existsSync(path)) continue;
      (index[lang] ??= {})[file] = readingPages(parse(lex(readFileSync(path, "utf8"))));
    }
  }
  const target = join(root, "page-index.json");
  const data = JSON.stringify(index);
  if (!existsSync(target) || readFileSync(target, "utf8") !== data) writeFileSync(target, data);
  console.log(`[pages] Index de lecture — ${files.length} scènes du parcours principal.`);
}
