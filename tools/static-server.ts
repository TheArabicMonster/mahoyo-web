import { createReadStream, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { extname, join, posix } from "node:path";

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

export function startStaticServer(
  distDir: string,
  assetsRoot: string,
  cache: "none" | "assets" | "all",
): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolveStart, rejectStart) => {
    const server = createServer((req, res) => {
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
      const safePath = posix.normalize("/" + pathname.replaceAll("\\", "/"));
      const isAsset = safePath.startsWith("/assets/");
      const roots = isAsset ? [assetsRoot, distDir] : [distDir, assetsRoot];
      let chosen: string | undefined;
      for (const root of roots) {
        const candidate = join(root, safePath);
        try {
          if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) {
            chosen = candidate;
            break;
          }
        } catch (error) {
          console.warn("Fichier local inaccessible", error);
        }
      }
      if (!chosen) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      const ext = extname(chosen).toLowerCase();
      res.setHeader("Content-Type", MIME[ext] ?? "application/octet-stream");
      if (cache === "all" || (cache === "assets" && isAsset)) {
        res.setHeader("Cache-Control", "public, max-age=3600");
      }
      createReadStream(chosen).on("error", (error) => {
        console.warn("Lecture du fichier local impossible", error);
        if (res.headersSent) return res.destroy();
        res.removeHeader("Cache-Control");
        res.writeHead(500).end();
      }).pipe(res);
    });
    server.once("error", rejectStart);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") return rejectStart(new Error("Port invalide"));
      resolveStart({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}
