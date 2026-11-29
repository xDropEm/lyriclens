/**
 * After `tauri build`: copies the NSIS installer to <repo>/release/ so every release
 * artifact (installer + extension zip) ends up in one folder.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const conf = JSON.parse(readFileSync(join(desktop, "src-tauri/tauri.conf.json"), "utf8")) as {
  version?: unknown;
};
const version = typeof conf.version === "string" ? conf.version : "";
const bundleDir = join(desktop, "src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis");
if (!existsSync(bundleDir)) throw new Error(`no NSIS bundle in ${bundleDir}`);

const installer = readdirSync(bundleDir).find(
  (f) => f.endsWith("-setup.exe") && f.includes(`_${version}_`),
);
if (!installer) throw new Error(`no installer for version ${version} in ${bundleDir}`);

const releaseDir = resolve(desktop, "../../release");
mkdirSync(releaseDir, { recursive: true });
const out = join(releaseDir, installer);
copyFileSync(join(bundleDir, installer), out);
console.log(`installer → ${out} (${(statSync(out).size / 1024 / 1024).toFixed(1)} MB)`);
