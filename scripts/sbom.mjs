import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lockPath = path.join(rootDir, "package-lock.json");
const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
const lock = fs.existsSync(lockPath) ? JSON.parse(fs.readFileSync(lockPath, "utf8")) : { packages: {} };

const components = [];
for (const [pkgPath, meta] of Object.entries(lock.packages ?? {})) {
  if (!pkgPath) continue;
  const name = meta.name || pkgPath.replace(/^.*node_modules\//, "");
  const version = meta.version || "0.0.0";
  components.push({
    type: "library",
    name,
    version,
    purl: `pkg:npm/${encodeURIComponent(name)}@${version}`,
    scope: meta.dev ? "optional" : "required"
  });
}

components.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));

const sbom = {
  bomFormat: "CycloneDX",
  specVersion: "1.5",
  serialNumber: `urn:uuid:${crypto.createHash("sha256").update(JSON.stringify(components)).digest("hex").slice(0, 32)}`,
  version: 1,
  metadata: {
    component: {
      type: "application",
      name: rootPkg.name,
      version: rootPkg.version
    }
  },
  components
};

const outDir = path.join(rootDir, "dist");
fs.mkdirSync(outDir, { recursive: true });
const outPath = path.join(outDir, "sbom.cdx.json");
fs.writeFileSync(outPath, `${JSON.stringify(sbom, null, 2)}\n`, "utf8");
console.log(`[sbom] Wrote ${outPath} (${components.length} components).`);
