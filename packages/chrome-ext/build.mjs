import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const pkgDir = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(pkgDir, "dist");

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

await build({
  entryPoints: [
    path.join(pkgDir, "src", "background.ts"),
    path.join(pkgDir, "src", "sidepanel.ts")
  ],
  outdir: distDir,
  bundle: true,
  format: "esm",
  target: "chrome120",
  sourcemap: false,
  minify: false
});

await build({
  entryPoints: [path.join(pkgDir, "src", "content.ts")],
  outfile: path.join(distDir, "content.js"),
  bundle: true,
  format: "iife",
  target: "chrome120",
  sourcemap: false,
  minify: false
});

for (const [src, dest] of [
  ["manifest.json", "manifest.json"],
  ["policy_schema.json", "policy_schema.json"],
  ["src/sidepanel.html", "sidepanel.html"],
  ["src/sidepanel.css", "sidepanel.css"]
]) {
  fs.copyFileSync(path.join(pkgDir, src), path.join(distDir, dest));
}

const iconsSrc = path.join(pkgDir, "icons");
if (fs.existsSync(iconsSrc)) {
  fs.cpSync(iconsSrc, path.join(distDir, "icons"), { recursive: true });
}

console.log("[chrome-ext] Built dist/");
