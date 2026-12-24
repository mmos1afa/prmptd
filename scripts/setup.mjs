import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

function checkNodeVersion() {
  const major = Number(process.versions.node.split(".")[0]);
  if (Number.isNaN(major) || major < 20) {
    console.error(`[prmptd setup] Node.js >= 20 is required (found ${process.version}).`);
    process.exit(1);
  }
  console.log(`[prmptd setup] Using Node.js ${process.version}`);
}

function run(command, args) {
  console.log(`[prmptd setup] Running: ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    cwd: rootDir,
    stdio: "inherit",
    shell: process.platform === "win32"
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function ensureEnvFile() {
  const envExample = path.join(rootDir, ".env.example");
  const envPath = path.join(rootDir, ".env");
  if (!fs.existsSync(envPath) && fs.existsSync(envExample)) {
    fs.copyFileSync(envExample, envPath);
    console.log("[prmptd setup] Created .env from .env.example (edit it to add an LLM API key, or leave blank for local mode).");
  } else {
    console.log("[prmptd setup] Existing .env preserved.");
  }
}

checkNodeVersion();
ensureEnvFile();
run(npmCmd, ["install"]);
run(npmCmd, ["run", "build"]);

console.log(`
[prmptd setup] Done! Next steps:
  1. Start the daemon:     ${npmCmd} run dev:daemon
  2. Run the smoke test:   ${npmCmd} run smoke
  3. Run unit tests:       ${npmCmd} test
  4. Chrome extension:     Load unpacked from packages/chrome-ext/dist
  5. VS Code extension:    Press F5 in VS Code on packages/vscode-ext (or install packaged VSIX)
  6. MCP stdio wrapper:    ${npmCmd} run dev:mcp (requires daemon running on 127.0.0.1:4318)
`);
