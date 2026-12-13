import { defineConfig } from "vite";
import { resolve } from "path";

const publicDir = process.env.MAHOYO_E2E_ASSETS ? resolve(process.env.MAHOYO_E2E_ASSETS) : "public";

export default defineConfig({
  publicDir,
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
    },
  },
  build: {
    target: "es2022",
    outDir: "dist",
    sourcemap: true,
    // Manifeste des bundles hachés, lu par `tools/pwa-sw.ts` pour précacher la coquille (#96).
    manifest: true,
  },
  server: {
    port: 5173,
  },
  plugins: [
    {
      name: "mahoyo-dev-assets-cache",
      configureServer(server) {
        // Active le cache disque navigateur sur /assets/* en dev (évite les re-téléchargements sur localhost:5173).
        server.middlewares.use((req, res, next) => {
          if (req.url && req.url.startsWith("/assets/") && !req.url.endsWith(".json")) {
            res.setHeader("Cache-Control", "public, max-age=86400");
          }
          next();
        });
      },
    },
  ],
  preview: {
    port: 4173,
  },
});
