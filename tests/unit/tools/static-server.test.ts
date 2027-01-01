// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { startStaticServer } from "../../../tools/static-server.js";

const hour = "public, max-age=3600";

it.each([
  ["none", null, null],
  ["assets", null, hour],
  ["all", hour, hour],
] as const)("sert les fichiers locaux avec le cache %s", async (cache, appCache, assetCache) => {
  const root = mkdtempSync(join(tmpdir(), "mahoyo-server-"));
  const dist = join(root, "dist");
  const local = join(root, "public");
  try {
    for (const dir of [dist, local]) {
      mkdirSync(join(dir, "assets"), { recursive: true });
      writeFileSync(join(dir, "index.html"), dir);
      writeFileSync(join(dir, "assets", "a b.json"), dir);
    }
    writeFileSync(join(dist, "assets", "placeholder"), "demo");
    const { server, baseUrl } = await startStaticServer(dist, local, cache);
    try {
      const app = await fetch(baseUrl);
      expect(await app.text()).toBe(dist);
      expect(app.headers.get("cache-control")).toBe(appCache);
      const asset = await fetch(baseUrl + "/assets/a%20b.json?v=1");
      expect(await asset.text()).toBe(local);
      expect(asset.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(asset.headers.get("cache-control")).toBe(assetCache);
      expect(await (await fetch(baseUrl + "/assets/placeholder")).text()).toBe("demo");
      expect((await fetch(baseUrl + "/absent")).status).toBe(404);
      expect((await fetch(baseUrl + "/%zz")).status).toBe(400);
    } finally {
      server.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
