/**
 * Builds the extension into dist/, loadable unpacked.
 *
 * MV3 content scripts cannot be ES modules and must not share chunks, so every script is
 * built on its own: content scripts as single-file IIFE, the service worker as a
 * single-file ES module. The popup is a normal HTML entry. Then the manifest and icons
 * are copied.
 */
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(root, "dist");
const target = "chrome116";

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const scripts: { entry: string; file: string; format: "iife" | "es" }[] = [
  { entry: "src/page/main-world.ts", file: "main-world.js", format: "iife" },
  { entry: "src/content/isolated.ts", file: "isolated.js", format: "iife" },
  { entry: "src/background/worker.ts", file: "worker.js", format: "es" },
];

for (const s of scripts) {
  await build({
    configFile: false,
    root,
    logLevel: "warn",
    build: {
      outDir,
      emptyOutDir: false,
      target,
      minify: false,
      copyPublicDir: false,
      lib: {
        entry: resolve(root, s.entry),
        formats: [s.format],
        name: "LyricLens",
        fileName: () => s.file,
      },
    },
  });
}

await build({
  configFile: false,
  root: resolve(root, "src/popup"),
  base: "./",
  logLevel: "warn",
  publicDir: false,
  build: {
    outDir,
    emptyOutDir: false,
    target,
    copyPublicDir: false,
    rolldownOptions: { input: resolve(root, "src/popup/popup.html") },
  },
});

cpSync(resolve(root, "manifest.json"), resolve(outDir, "manifest.json"));
const icons = resolve(root, "public/icons");
if (!existsSync(icons))
  throw new Error("public/icons missing: run `pnpm --filter @lyriclens/extension icons`");
cpSync(icons, resolve(outDir, "icons"), { recursive: true });
console.log(`built ${outDir}`);
