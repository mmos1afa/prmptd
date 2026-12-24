import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// 1. Chrome manifest permissions audit
const chromeManifestPath = path.join(rootDir, "packages", "chrome-ext", "dist", "manifest.json");
assert.ok(fs.existsSync(chromeManifestPath), "Missing packages/chrome-ext/dist/manifest.json (run build first)");
const manifest = JSON.parse(fs.readFileSync(chromeManifestPath, "utf8"));
const allowedPermissions = new Set(["sidePanel", "storage"]);
for (const perm of manifest.permissions ?? []) {
  assert.ok(allowedPermissions.has(perm), `Unexpected Chrome permission: ${perm}`);
}
for (const host of manifest.host_permissions ?? []) {
  assert.ok(host.startsWith("http://127.0.0.1:"), `Unexpected non-loopback host permission: ${host}`);
}
const allowedContentMatches = new Set([
  "https://chatgpt.com/*",
  "https://chat.openai.com/*",
  "https://claude.ai/*",
  "https://gemini.google.com/*"
]);
for (const entry of manifest.content_scripts ?? []) {
  for (const match of entry.matches ?? []) {
    assert.ok(
      allowedContentMatches.has(match),
      `Unexpected broad or unapproved content_scripts match: ${match}`
    );
  }
}
console.log("[audit] Chrome manifest permissions & per-site content_scripts OK:", JSON.stringify(manifest.permissions));

// 2. Bundle size budgets (bytes)
const budgets = [
  ["packages/chrome-ext/dist/sidepanel.js", 120 * 1024],
  ["packages/chrome-ext/dist/background.js", 32 * 1024],
  ["packages/chrome-ext/dist/content.js", 64 * 1024],
  ["packages/vscode-ext/dist/extension.js", 200 * 1024]
];
for (const [relPath, maxBytes] of budgets) {
  const fullPath = path.join(rootDir, relPath);
  assert.ok(fs.existsSync(fullPath), `Missing bundle: ${relPath}`);
  const size = fs.statSync(fullPath).size;
  assert.ok(size <= maxBytes, `Bundle ${relPath} (${size}B) exceeds budget (${maxBytes}B)`);
  console.log(`[audit] Bundle OK: ${relPath} = ${size}B (budget ${maxBytes}B)`);
}

// 3. Lightweight secret scan of built extension bundles
const secretPatterns = [
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\b(?:ghp|gho)_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/
];
for (const [relPath] of budgets) {
  const content = fs.readFileSync(path.join(rootDir, relPath), "utf8");
  for (const re of secretPatterns) {
    assert.ok(!re.test(content), `Potential secret pattern ${re} found in ${relPath}`);
  }
}
console.log("[audit] Extension bundle secret scan OK.");

// 4. Trusted Types guardrail: content.js must never assign innerHTML (gemini.google.com blocks it)
const contentBundle = fs.readFileSync(
  path.join(rootDir, "packages/chrome-ext/dist/content.js"),
  "utf8"
);
assert.ok(
  !/\.innerHTML\s*=/.test(contentBundle),
  "packages/chrome-ext/dist/content.js must not assign innerHTML (breaks Trusted Types CSP on Gemini)"
);
console.log("[audit] Content script Trusted Types check OK (no innerHTML).");
