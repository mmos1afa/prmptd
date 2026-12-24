import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(rootDir, "packages", "daemon", "dist", "server.js");
const host = "127.0.0.1";
const port = Number(process.env.PRMPTD_PORT || "4318");
const baseUrl = `http://${host}:${port}`;

const TARGETS = ["web", "gemini", "copilot", "codex", "antigravity", "claude"];

async function waitForHealth(timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/v1/health`);
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // retry until timeout
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Daemon did not become healthy at ${baseUrl}/v1/health within ${timeoutMs}ms`);
}

function validateContract(payload, expectedTarget) {
  assert.equal(typeof payload.rewrittenPrompt, "string", `${expectedTarget}: rewrittenPrompt must be a string`);
  assert.ok(payload.rewrittenPrompt.trim().length > 0, `${expectedTarget}: rewrittenPrompt must be non-empty`);
  assert.ok(Array.isArray(payload.clarifyingQuestions), `${expectedTarget}: clarifyingQuestions must be an array`);
  assert.ok(Array.isArray(payload.suggestedEdits), `${expectedTarget}: suggestedEdits must be an array`);
  if (payload.instructionPatchNote !== undefined) {
    assert.equal(typeof payload.instructionPatchNote, "string", `${expectedTarget}: instructionPatchNote must be a string`);
  }
  assert.equal(payload.meta?.apiVersion, "v1", `${expectedTarget}: meta.apiVersion must be v1`);
  assert.equal(typeof payload.meta?.requestId, "string", `${expectedTarget}: meta.requestId must be a string`);
  assert.equal(typeof payload.meta?.latencyMs, "number", `${expectedTarget}: meta.latencyMs must be a number`);
  assert.equal(payload.meta?.target, expectedTarget, `${expectedTarget}: meta.target mismatch`);
  assert.equal(typeof payload.meta?.provider, "string", `${expectedTarget}: meta.provider must be a string`);
  assert.equal(typeof payload.meta?.model, "string", `${expectedTarget}: meta.model must be a string`);
  assert.equal(typeof payload.meta?.fallbackUsed, "boolean", `${expectedTarget}: meta.fallbackUsed must be a boolean`);
  assert.equal(typeof payload.meta?.humanized, "boolean", `${expectedTarget}: meta.humanized must be a boolean`);
  assert.equal(typeof payload.meta?.cacheHit, "boolean", `${expectedTarget}: meta.cacheHit must be a boolean`);
}

async function main() {
  const child = spawn(process.execPath, [serverEntry], {
    env: {
      ...process.env,
      PRMPTD_HOST: host,
      PRMPTD_PORT: String(port),
      PRMPTD_PROVIDER: process.env.PRMPTD_SMOKE_PROVIDER || "local"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  try {
    const health = await waitForHealth();
    assert.equal(health.ok, true, "GET /v1/health should return ok: true");
    assert.equal(health.apiVersion, "v1");
    console.log(`[smoke] GET /v1/health OK (v${health.version}, ${health.host}:${health.port}, defaultProvider=${health.defaultProvider})`);

    for (const target of TARGETS) {
      const res = await fetch(`${baseUrl}/v1/rewrite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target,
          humanize: target === "web",
          draft: "Refactor the retry logic in fetchUser and always use exponential backoff in this repo.",
          context: {
            activeFile: "src/api/user.ts",
            gitBranch: "feat/retry-logic",
            modifiedFiles: ["src/api/user.ts", "test/user.test.ts"],
            packageScripts: {
              build: "npm run build",
              test: "npm test"
            }
          }
        })
      });

      assert.equal(res.status, 200, `${target}: expected HTTP 200, got ${res.status}`);
      const payload = await res.json();
      validateContract(payload, target);

      if (target === "copilot" || target === "codex" || target === "antigravity" || target === "claude") {
        assert.ok(
          typeof payload.instructionPatchNote === "string" && payload.instructionPatchNote.length > 0,
          `${target}: expected instructionPatchNote for durable rule prompt`
        );
      }

      console.log(
        `[smoke] POST /v1/rewrite (${target}) OK — latency=${payload.meta.latencyMs}ms, questions=${payload.clarifyingQuestions.length}, edits=${payload.suggestedEdits.length}, patchNote=${Boolean(payload.instructionPatchNote)}`
      );
    }

    // Verify auto-routing without explicit target
    const autoRes = await fetch(`${baseUrl}/v1/rewrite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ draft: "Teach me indexing topic by topic and wait for next." })
    });
    assert.equal(autoRes.status, 200);
    const autoJson = await autoRes.json();
    assert.equal(autoJson.meta.autoRouted, true);
    assert.equal(autoJson.meta.intent, "tutor");
    console.log(`[smoke] Auto-routing OK — intent=${autoJson.meta.intent}, framing=${autoJson.meta.framing}, target=${autoJson.meta.target}`);

    // Verify legacy /rewrite deprecation header
    const legacyRes = await fetch(`${baseUrl}/rewrite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "web", draft: "Summarize API design." })
    });
    assert.equal(legacyRes.status, 200);
    assert.equal(legacyRes.headers.get("deprecation"), "true");
    console.log("[smoke] Legacy POST /rewrite deprecation header OK.");

    console.log("[smoke] All smoke checks passed.");
  } finally {
    child.kill();
    if (stderr.trim()) {
      console.error("[smoke] daemon stderr:", stderr.trim());
    }
  }
}

main().catch((err) => {
  console.error("[smoke] FAILED:", err);
  process.exit(1);
});
