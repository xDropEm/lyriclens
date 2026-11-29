/**
 * Builds the extension and zips dist/ into <repo>/release/lyriclens-extension-<version>.zip.
 * The version comes from manifest.json, so the zip name always matches what the browser
 * shows. Run with `pnpm --filter @lyriclens/extension package` (or `pnpm package:extension`).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createZip, type ZipEntry } from "./zip.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const releaseDir = resolve(root, "../../release");

execFileSync(process.execPath, [join(root, "build.ts")], { stdio: "inherit", cwd: root });

const manifest = JSON.parse(readFileSync(join(dist, "manifest.json"), "utf8")) as {
  version?: unknown;
};
if (typeof manifest.version !== "string" || !/^\d+(\.\d+){0,3}$/.test(manifest.version)) {
  throw new Error("dist/manifest.json has no valid version");
}

function walk(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? walk(path) : [path];
    });
}

// manifest.json first: some tools only look at the first entry.
const manifestPath = join(dist, "manifest.json");
const files = [manifestPath, ...walk(dist).filter((p) => p !== manifestPath)];
const entries: ZipEntry[] = files.map((path) => ({
  name: relative(dist, path).split(sep).join("/"),
  data: readFileSync(path),
}));

mkdirSync(releaseDir, { recursive: true });
const out = join(releaseDir, `lyriclens-extension-${manifest.version}.zip`);
const zip = createZip(entries);
writeFileSync(out, zip);
console.log(`packaged ${entries.length} files → ${out} (${(zip.length / 1024).toFixed(1)} KB)`);
