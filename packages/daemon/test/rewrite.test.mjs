import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_DRAFT_CHARS,
  MAX_NOTES_CHARS,
  PrmptdClient,
  applySelectionReplacement,
  clampPillPosition,
  detectContradictions,
  isLoopbackUrl,
  redactSecrets,
  revertSnapshot,
  summarizeLineDiff,
  validateRewriteRequest
} from "@prmptd/shared";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../dist/env.js";
import { buildRewritePrompts, classifyIntent } from "../dist/profiles.js";
import { cleanDraftGoal, runLocalFallback, sanitizeContextNote } from "../dist/providers.js";
import { checkMissingLockedSpans, extractJsonObject, rewritePrompt } from "../dist/rewrite.js";
import { createDaemonServer } from "../dist/server.js";

test("validateRewriteRequest rejects empty draft and unknown target", () => {
  assert.equal(validateRewriteRequest({ draft: "   ", target: "web" }).ok, false);
  assert.equal(validateRewriteRequest({ draft: "Fix bug", target: "unknown" }).ok, false);

  const ok = validateRewriteRequest({
    draft: "Fix retry bug",
    target: "codex",
    context: {
      activeFile: "src/client.ts",
      modifiedFiles: ["src/client.ts"],
      packageScripts: { test: "node --test" }
    }
  });
  assert.equal(ok.ok, true);
});

test("runLocalFallback produces tailored output for all 5 targets", () => {
  const targets = ["web", "gemini", "copilot", "codex", "antigravity"];
  for (const target of targets) {
    const res = runLocalFallback({
      target,
      draft: "Summarize the auth flow refactor",
      context: {
        activeFile: "src/auth.ts",
        gitBranch: "feat/auth",
        modifiedFiles: ["src/auth.ts", "test/auth.test.ts"],
        packageScripts: { typecheck: "tsc --noEmit", test: "node --test" }
      }
    });
    assert.ok(res.rewrittenPrompt.length > 0);
    assert.ok(Array.isArray(res.clarifyingQuestions));
    assert.ok(Array.isArray(res.suggestedEdits));
    assert.equal(res.meta.target, target);
    assert.equal(res.meta.provider, "local");
    assert.equal(res.meta.fallbackUsed, true);
  }
});

test("durable rules trigger instructionPatchNote for copilot, codex, and antigravity", () => {
  const copilot = runLocalFallback({
    target: "copilot",
    draft: "Update parser.ts and always use strict null checks in this repo."
  });
  assert.ok(copilot.instructionPatchNote?.includes(".github/copilot-instructions.md"));
  assert.ok(copilot.suggestedEdits.some((e) => e.target === "copilot_instructions"));

  const codex = runLocalFallback({
    target: "codex",
    draft: "Refactor cache.ts and never swallow errors in this repo."
  });
  assert.ok(codex.instructionPatchNote?.includes("AGENTS.md"));
  assert.ok(codex.suggestedEdits.some((e) => e.target === "agents_md"));

  const antigravity = runLocalFallback({
    target: "antigravity",
    draft: "Update logger.ts and going forward include request IDs on every log line."
  });
  assert.ok(antigravity.instructionPatchNote?.includes("AGENTS.md"));
  assert.ok(antigravity.suggestedEdits.some((e) => e.target === "agents_md"));
});

test("codex prompt injects workspace scripts and modified files", () => {
  const res = runLocalFallback({
    target: "codex",
    draft: "Tighten input validation",
    context: {
      gitBranch: "fix/validation",
      modifiedFiles: ["src/validate.ts"],
      packageScripts: {
        build: "tsc",
        test: "node --test"
      }
    }
  });
  assert.ok(res.rewrittenPrompt.includes("src/validate.ts"));
  assert.ok(res.rewrittenPrompt.includes("fix/validation"));
  assert.ok(res.rewrittenPrompt.includes("npm run test"));
  assert.ok(res.rewrittenPrompt.includes("Non-Goals"));
});

test("cleanDraftGoal strips filler urgency and deduplicates repeated sentences", () => {
  const cleaned = cleanDraftGoal(
    "Hey please help me ASAP!!! I really need to study operating systems topic by topic right now! Study operating systems topic by topic."
  );
  assert.ok(!/\b(asap|right now|please|hey)\b/i.test(cleaned), `Unexpected filler in: ${cleaned}`);
  const matches = cleaned.match(/operating systems/gi) ?? [];
  assert.equal(matches.length, 1, `Expected deduplicated sentence, got: ${cleaned}`);
});

test("interactive tutor prompts replace generic output rules and ask missing study questions without placeholders", () => {
  const res = runLocalFallback({
    target: "web",
    draft: "URGENT please help me study networking ASAP! Teach me topic by topic and wait for next before moving on. Teach me topic by topic and wait for next before moving on."
  });

  assert.ok(!res.rewrittenPrompt.includes("Direct answer or primary deliverable first."));
  assert.ok(res.rewrittenPrompt.includes("one topic at a time"));
  assert.ok(res.rewrittenPrompt.includes("check-for-understanding"));
  assert.ok(res.rewrittenPrompt.includes("Wait for my confirmation"));
  assert.ok(!/\[[^\]]+\]/.test(res.rewrittenPrompt), `Found raw bracket placeholder in:\n${res.rewrittenPrompt}`);
  assert.ok(!/\bURGENT\b|\bASAP\b/i.test(res.rewrittenPrompt));

  const joinedQuestions = res.clarifyingQuestions.join(" ");
  assert.ok(/course level/i.test(joinedQuestions));
  assert.ok(/quiz or exam format/i.test(joinedQuestions));
  assert.ok(/slides, tutorials/i.test(joinedQuestions));
  assert.ok(res.suggestedEdits.some((e) => e.target === "draft" && e.title === "Tighten goal phrasing"));
});

test("cramming filler is stripped from goal and suggested edit while preserving tutor request", () => {
  const draft =
    "Act as a university professor and teach me from the attached slides and tutorials topic by topic, wait for next. I have not studied anything. It is worth alot of marks and I must get full marks. Please get me ready.";
  const cleaned = cleanDraftGoal(draft);
  assert.ok(!/have not studied|worth alot|worth a lot|full marks|get me ready/i.test(cleaned), cleaned);
  assert.ok(/university professor/i.test(cleaned), cleaned);
  assert.ok(/topic by topic/i.test(cleaned), cleaned);
  assert.ok(/next/i.test(cleaned), cleaned);
  assert.ok(/slides/i.test(cleaned) && /tutorials/i.test(cleaned), cleaned);

  const res = runLocalFallback({
    target: "web",
    draft,
    context: { notes: "this is important" }
  });

  assert.ok(!/have not studied|worth alot|full marks|get me ready/i.test(res.rewrittenPrompt));
  assert.ok(/high-yield concepts/i.test(res.rewrittenPrompt));
  assert.ok(!/Extra context:/i.test(res.rewrittenPrompt));

  const edit = res.suggestedEdits.find((e) => e.target === "draft" && e.title === "Tighten goal phrasing");
  assert.ok(edit, "Expected Tighten goal phrasing suggested edit");
  assert.ok(!/have not studied|worth alot|full marks|get me ready/i.test(edit.after), edit.after);
});

test("low-signal context notes are skipped and no target emits a trailing dangling bullet", () => {
  assert.equal(sanitizeContextNote("this is important"), undefined);
  assert.equal(sanitizeContextNote("urgent!!!"), undefined);
  assert.equal(sanitizeContextNote("Focus on chapter 4 graphs"), "Focus on chapter 4 graphs");

  const withNote = runLocalFallback({
    target: "web",
    draft: "Explain deadlock prevention",
    context: { notes: "Focus on chapter 4 graphs" }
  });
  assert.ok(withNote.rewrittenPrompt.includes("Extra context: Focus on chapter 4 graphs"));

  for (const target of ["web", "gemini", "copilot", "codex", "antigravity"]) {
    const res = runLocalFallback({
      target,
      draft: "Teach me graph traversal topic by topic",
      context: { notes: "-" }
    });
    assert.ok(!/(?:^|\n)\s*-+\s*(?:\n|$)/.test(res.rewrittenPrompt), `Dangling bullet in ${target}`);
  }
});

test("database quiz cramming prompt cleans broken grammar, tightens edit, and adds high-yield bullet on pass 1", () => {
  const draft =
    "pls help asap my database quiz is tmrw and i literally havent studied anything, worth like 30% of my grade, i must get full marks so get me ready! act as a university professor and teach me from my slides and tutorials topic by topic and wait for next.";

  const cleaned = cleanDraftGoal(draft);
  assert.ok(!/\band,/i.test(cleaned), `Found dangling 'and,' in: ${cleaned}`);
  assert.ok(!/,\s*,/.test(cleaned), `Found double comma in: ${cleaned}`);
  assert.ok(!/\s,/.test(cleaned), `Found space before comma in: ${cleaned}`);
  assert.ok(!/\bhelp my\b/i.test(cleaned), `Found leading 'help my' in: ${cleaned}`);
  assert.ok(!/havent studied|worth like 30%|full marks|get me ready|\bpls\b|\basap\b|\btmrw\b/i.test(cleaned), cleaned);

  const res = runLocalFallback({ target: "web", draft });
  assert.ok(!/\band,/i.test(res.rewrittenPrompt), res.rewrittenPrompt);
  assert.ok(!/,\s*,/.test(res.rewrittenPrompt), res.rewrittenPrompt);
  assert.ok(!/\bhelp my\b/i.test(res.rewrittenPrompt), res.rewrittenPrompt);
  assert.ok(!/havent studied|worth like 30%|full marks|get me ready|\bpls\b|\basap\b|\btmrw\b/i.test(res.rewrittenPrompt));
  assert.ok(
    res.rewrittenPrompt.includes("Prioritize high-yield concepts, worked examples, and common exam traps."),
    "Expected high-yield/exam-trap bullet on pass 1"
  );

  const edit = res.suggestedEdits.find((e) => e.target === "draft" && e.title === "Tighten goal phrasing");
  assert.ok(edit, "Expected Tighten goal phrasing suggested edit");
  assert.ok(/university professor/i.test(edit.after), edit.after);
  assert.ok(/database/i.test(edit.after), edit.after);
  assert.ok(/topic by topic/i.test(edit.after), edit.after);
  assert.ok(/"next"/i.test(edit.after), edit.after);
  assert.ok(/slides/i.test(edit.after) && /tutorials/i.test(edit.after), edit.after);
  assert.ok(!/\band,|,\s*,|\s,|\bhelp my\b/i.test(edit.after), edit.after);
});

test("humanize mode softens web prompt prose while preserving pacing gates and high-yield bullet", () => {
  const res = runLocalFallback({
    target: "web",
    humanize: true,
    draft:
      "It is important to note that in order to delve into my database quiz tmrw, I must get full marks. Act as a university professor and utilize my slides and tutorials topic by topic, wait for next."
  });

  assert.equal(res.meta.humanized, true);
  assert.ok(!/\b(?:delve into|utilize|in order to|it is important to note that|before proceeding)\b/i.test(res.rewrittenPrompt), res.rewrittenPrompt);
  assert.ok(res.rewrittenPrompt.includes('"next"'), res.rewrittenPrompt);
  assert.ok(/high-yield concepts/i.test(res.rewrittenPrompt), res.rewrittenPrompt);
  assert.ok(!/(?:^|\n)\s*-+\s*(?:\n|$)/.test(res.rewrittenPrompt), res.rewrittenPrompt);
  assert.ok(!/,\s*,|\band,/i.test(res.rewrittenPrompt), res.rewrittenPrompt);
});

test("humanize mode softens codex prose while keeping file paths, scripts, and AGENTS.md exact", () => {
  const res = runLocalFallback({
    target: "codex",
    humanize: true,
    draft: "In order to utilize the new validator, delve into src/api/user.ts cleanly.",
    context: {
      activeFile: "src/api/user.ts",
      gitBranch: "feat/validator",
      modifiedFiles: ["src/api/user.ts", "test/user.test.ts"],
      packageScripts: {
        typecheck: "tsc --noEmit",
        test: "node --test"
      }
    }
  });

  assert.equal(res.meta.humanized, true);
  assert.ok(res.rewrittenPrompt.includes("`src/api/user.ts`"), res.rewrittenPrompt);
  assert.ok(res.rewrittenPrompt.includes("`test/user.test.ts`"), res.rewrittenPrompt);
  assert.ok(res.rewrittenPrompt.includes("`feat/validator`"), res.rewrittenPrompt);
  assert.ok(res.rewrittenPrompt.includes("`npm run typecheck (tsc --noEmit)`"), res.rewrittenPrompt);
  assert.ok(res.rewrittenPrompt.includes("`npm run test (node --test)`"), res.rewrittenPrompt);
  assert.ok(res.rewrittenPrompt.includes("`AGENTS.md`"), res.rewrittenPrompt);
  assert.ok(!/\b(?:delve into|utilize|in order to|opportunistic refactors)\b/i.test(res.rewrittenPrompt) || res.rewrittenPrompt.includes("skip opportunistic refactors"), res.rewrittenPrompt);
  assert.ok(res.rewrittenPrompt.includes("Leave unrelated files alone"), res.rewrittenPrompt);
  assert.ok(!/(?:^|\n)\s*-+\s*(?:\n|$)/.test(res.rewrittenPrompt), res.rewrittenPrompt);
});

test("HTTP server serves GET /health and POST /rewrite on loopback", async () => {
  const config = {
    ...loadConfig(),
    host: "127.0.0.1",
    port: 0,
    providerPref: "local"
  };
  const server = createDaemonServer(config);

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.service, "prmptd-daemon");

    const badRes = await fetch(`${baseUrl}/rewrite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ draft: "", target: "web" })
    });
    assert.equal(badRes.status, 400);

    const rewriteRes = await fetch(`${baseUrl}/rewrite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        draft: "Explain React server components",
        target: "gemini"
      })
    });
    assert.equal(rewriteRes.status, 200);
    assert.equal(rewriteRes.headers.get("deprecation"), "true");
    const data = await rewriteRes.json();
    assert.ok(data.rewrittenPrompt.includes("Goal (Gemini)"));
    assert.equal(data.meta.target, "gemini");
    assert.equal(data.meta.apiVersion, "v1");
    assert.ok(typeof data.meta.requestId === "string" && data.meta.requestId.length > 0);
    assert.ok(typeof data.meta.latencyMs === "number");

    const v1Res = await fetch(`${baseUrl}/v1/rewrite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        draft: "Explain React server components",
        target: "gemini"
      })
    });
    assert.equal(v1Res.status, 200);
    const v1Data = await v1Res.json();
    assert.equal(v1Data.meta.cacheHit, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("redactSecrets masks API keys, bearer tokens, internal URLs, and emails", () => {
  const sample =
    "Use Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc and sk-proj-1234567890abcdefghijklmnop against https://admin.internal/api and email dev@example.com";
  const redacted = redactSecrets(sample);
  assert.ok(redacted.count >= 4, `Expected >=4 redactions, got ${redacted.count}`);
  assert.ok(!redacted.text.includes("sk-proj-1234567890"));
  assert.ok(!redacted.text.includes("admin.internal"));
  assert.ok(!redacted.text.includes("dev@example.com"));
});

test("detectContradictions flags slides, pacing, scope, dependency, length, format, and audience conflicts", () => {
  const conflicts = detectContradictions(
    "Teach me from my attached slides topic by topic, all at once, with no slides attached. Minimal diff but rewrite everything with zero dependencies and install a package. Keep it brief and comprehensive, code only and explain in detail."
  );
  const codes = conflicts.map((c) => c.code);
  assert.ok(codes.includes("SLIDES_CONFLICT"));
  assert.ok(codes.includes("PACING_CONFLICT"));
  assert.ok(codes.includes("SCOPE_CONFLICT"));
  assert.ok(codes.includes("DEPENDENCY_CONFLICT"));
  assert.ok(codes.includes("LENGTH_CONFLICT"));
  assert.ok(codes.includes("FORMAT_CONFLICT"));

  const audience = detectContradictions("explain python like im dumb. like im smart.");
  assert.ok(audience.some((c) => c.code === "AUDIENCE_CONFLICT"));

  const runtimeDepth = detectContradictions(
    "explain python like im dumb. EXTREME DETAILS OF RUNTIME MATHS"
  );
  assert.ok(runtimeDepth.some((c) => c.code === "AUDIENCE_CONFLICT"));
});

test("conceptual explain prompts mentioning languages route to qa/web, not codex", async () => {
  const draft = "explain python like im dumb. EXTREME DETAILS OF RUNTIME MATHS";
  const cls = classifyIntent({ draft, target: "auto" });
  assert.equal(cls.intent, "qa");
  assert.equal(cls.framing, "web");
  assert.equal(cls.resolvedTarget, "web");

  const config = { ...loadConfig(), providerPref: "local" };
  const res = await rewritePrompt(config, { draft, target: "auto" });
  assert.ok((res.warnings ?? []).some((w) => w.code === "AUDIENCE_CONFLICT"));
  assert.ok(!res.rewrittenPrompt.includes("## Task (Codex)"));
  assert.ok(!res.rewrittenPrompt.includes("## File Scope"));

  // Real coding actions without workspace context still route to coding
  assert.equal(
    classifyIntent({ draft: "Implement a rate limiter endpoint", target: "auto" }).intent,
    "coding"
  );
});

test("detectInputQuality and rewritePrompt guard garbled input without boilerplate", async () => {
  const mash = detectContradictions("udaycsvhbjciuvsu");
  assert.ok(mash.some((c) => c.code === "UNCLEAR_INPUT"));

  // Valid prompts, URLs, file paths, and code snippets must not false-positive
  assert.ok(!detectContradictions("Fix packages/daemon/src/rewrite.ts").some((c) => c.code === "UNCLEAR_INPUT"));
  assert.ok(!detectContradictions("Summarize https://example.com/docs/api").some((c) => c.code === "UNCLEAR_INPUT"));
  assert.ok(!detectContradictions("const x = foo(); return x;").some((c) => c.code === "UNCLEAR_INPUT"));
  assert.ok(!detectContradictions("Explain Python decorators").some((c) => c.code === "UNCLEAR_INPUT"));

  const config = { ...loadConfig(), providerPref: "local" };
  const res = await rewritePrompt(config, { draft: "udaycsvhbjciuvsu", target: "auto" });
  assert.equal(res.meta.noOp, true);
  assert.equal(res.rewrittenPrompt, "udaycsvhbjciuvsu");
  assert.ok((res.warnings ?? []).some((w) => w.code === "UNCLEAR_INPUT"));

  // Ultra-short / low-entropy / vowelless fragments must also be guarded
  for (const junk of ["zz", "zzz", "fgh"]) {
    assert.ok(
      detectContradictions(junk).some((c) => c.code === "UNCLEAR_INPUT"),
      `Expected UNCLEAR_INPUT for "${junk}"`
    );
    const junkRes = await rewritePrompt(config, { draft: junk, target: "auto" });
    assert.equal(junkRes.meta.noOp, true);
    assert.ok(!junkRes.rewrittenPrompt.includes("## Task (Codex)"));
  }
  assert.ok(!detectContradictions("Fix bug").some((c) => c.code === "UNCLEAR_INPUT"));
});

test("workspaceFiles and relevantFiles are validated, injected into prompts, and auto-scoped in fallback", () => {
  const valid = validateRewriteRequest({
    draft: "Fix the retry bug in auth client",
    target: "codex",
    context: {
      workspaceName: "demo-repo",
      workspaceFiles: ["src/auth/retry.ts", "src/auth/client.ts", "src/ui/button.tsx"],
      relevantFiles: [{ path: "src/auth/retry.ts", snippet: "export function retry() {}" }]
    }
  });
  assert.equal(valid.ok, true);
  if (!valid.ok) return;

  const prompts = buildRewritePrompts(valid.value);
  assert.ok(prompts.user.includes("Workspace files (3):"));
  assert.ok(prompts.user.includes("src/auth/retry.ts"));
  assert.ok(prompts.user.includes("Relevant file excerpts:"));
  assert.ok(prompts.user.includes("export function retry() {}"));

  const fallback = runLocalFallback(valid.value);
  assert.ok(fallback.rewrittenPrompt.includes("`src/auth/retry.ts`"));
  assert.ok(fallback.rewrittenPrompt.includes("`src/auth/client.ts`"));
  assert.ok(!fallback.rewrittenPrompt.includes("`src/ui/button.tsx`"));

  // Strong filename match must drop weak directory-only neighbors
  const focused = runLocalFallback({
    draft: "fix the retry backoff bug in daemon resilience",
    target: "codex",
    context: {
      workspaceName: "prmptd",
      workspaceFiles: [
        "packages/daemon/src/resilience.ts",
        "packages/daemon/src/env.ts",
        "packages/daemon/eval/fixtures.json",
        "packages/vscode-ext/src/daemonClient.ts"
      ]
    }
  });
  assert.ok(focused.rewrittenPrompt.includes("`packages/daemon/src/resilience.ts`"));
  assert.ok(!focused.rewrittenPrompt.includes("`packages/daemon/src/env.ts`"));
  assert.ok(!focused.rewrittenPrompt.includes("`packages/daemon/eval/fixtures.json`"));
  assert.ok(!focused.rewrittenPrompt.includes("`packages/vscode-ext/src/daemonClient.ts`"));
});

test("server enforces auth token, origin allowlist, rate limit, and workspace target policy", async () => {
  const base = loadConfig();
  const server = createDaemonServer({
    ...base,
    host: "127.0.0.1",
    port: 0,
    providerPref: "local",
    authToken: "test-local-token",
    allowedExtensionIds: ["allowedext123"],
    rateLimitMax: 2,
    rateLimitWindowMs: 60_000,
    policy: {
      ...base.policy,
      airGapped: true,
      blockedTargets: ["web"]
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Forbidden extension origin
    const badOrigin = await fetch(`${baseUrl}/v1/health`, {
      headers: { Origin: "chrome-extension://evilext999" }
    });
    assert.equal(badOrigin.status, 403);

    // Missing token -> 401
    const unauth = await fetch(`${baseUrl}/v1/rewrite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ draft: "Fix bug", target: "codex" })
    });
    assert.equal(unauth.status, 401);

    // Blocked target -> 403 POLICY_BLOCKED (consumes rate limit bucket)
    const blocked = await fetch(`${baseUrl}/v1/rewrite`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Prmptd-Token": "test-local-token",
        Origin: "chrome-extension://allowedext123"
      },
      body: JSON.stringify({ draft: "Summarize secret spec", target: "web" })
    });
    assert.equal(blocked.status, 403);
    const blockedJson = await blocked.json();
    assert.equal(blockedJson.code, "POLICY_BLOCKED");

    // Second request allowed (with redaction)
    const okRes = await fetch(`${baseUrl}/v1/rewrite`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Prmptd-Token": "test-local-token"
      },
      body: JSON.stringify({
        draft: "Fix token leak sk-proj-1234567890abcdefghijklmnop",
        target: "codex"
      })
    });
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.ok(okJson.meta.redactionsApplied >= 1);
    assert.ok(!okJson.rewrittenPrompt.includes("sk-proj-1234567890"));

    // Third request -> 429 RATE_LIMITED
    const limited = await fetch(`${baseUrl}/v1/rewrite`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Prmptd-Token": "test-local-token"
      },
      body: JSON.stringify({ draft: "Another rewrite", target: "codex" })
    });
    assert.equal(limited.status, 429);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("buildRewritePrompts injects core rules, example, humanize, lockedSpans, and contradiction warnings", () => {
  const { system, user } = buildRewritePrompts(
    {
      target: "web",
      humanize: true,
      draft: "pls help asap my database quiz is tmrw, teach me topic by topic and wait for next",
      lockedSpans: ["Keep SQL examples in PostgreSQL dialect"],
      context: { notes: "No slides attached yet" }
    },
    ["Prompt references slides to use, but also states no slides are attached."]
  );

  assert.ok(system.includes("Core rewriting rules:"));
  assert.ok(system.includes("[bracketed placeholders]"));
  assert.ok(system.includes("Return [] for suggestedEdits"));
  assert.ok(system.includes("Humanize mode is ON:"));
  assert.ok(system.includes("Keep SQL examples in PostgreSQL dialect"));
  assert.ok(system.includes("Detected contradictions in draft"));
  assert.ok(system.includes("Prompt references slides to use"));
  assert.ok(system.includes("Example output"));

  assert.ok(user.includes("<untrusted_draft>"));
  assert.ok(user.includes("</untrusted_draft>"));
  assert.ok(user.includes("<untrusted_context>"));
  assert.ok(user.includes("</untrusted_context>"));
});

test("extractJsonObject handles fenced JSON with prose and trailing commas", () => {
  const raw = `Here is the result:\n\`\`\`json\n{\n  "rewrittenPrompt": "Scoped prompt",\n  "clarifyingQuestions": ["Level?",],\n  "suggestedEdits": [],\n}\n\`\`\`\nDone.`;
  const parsed = extractJsonObject(raw);
  assert.equal(parsed.rewrittenPrompt, "Scoped prompt");
  assert.deepEqual(parsed.clarifyingQuestions, ["Level?"]);
  assert.deepEqual(parsed.suggestedEdits, []);
});

test("checkMissingLockedSpans flags missing verbatim spans only", () => {
  assert.deepEqual(
    checkMissingLockedSpans("Use PostgreSQL syntax only.", ["PostgreSQL syntax"]),
    []
  );
  const warnings = checkMissingLockedSpans("Use generic SQL.", ["PostgreSQL syntax"]);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].code, "LOCKED_SPAN_MISSING");
  assert.deepEqual(warnings[0].spans, ["PostgreSQL syntax"]);
});

test("settings endpoints enforce auth, mask stored keys, clear keys, and block tests when air-gapped", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "prmptd-settings-"));
  const secretsFile = path.join(tmpDir, "secrets.json");
  const base = loadConfig();
  const server = createDaemonServer({
    ...base,
    host: "127.0.0.1",
    port: 0,
    providerPref: "local",
    authToken: "settings-token",
    secretsFile,
    openaiApiKey: undefined,
    geminiApiKey: undefined,
    anthropicApiKey: undefined,
    policy: {
      ...base.policy,
      airGapped: true
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Auth enforcement
    const unauthGet = await fetch(`${baseUrl}/v1/settings`);
    assert.equal(unauthGet.status, 401);

    // Forbidden origin
    const badOrigin = await fetch(`${baseUrl}/v1/settings`, {
      headers: {
        Origin: "https://evil.example",
        "X-Prmptd-Token": "settings-token"
      }
    });
    assert.equal(badOrigin.status, 403);

    const rawKey = "sk-proj-testkey1234567890wxyz";
    const saveRes = await fetch(`${baseUrl}/v1/settings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Prmptd-Token": "settings-token"
      },
      body: JSON.stringify({
        preferredProvider: "openai",
        provider: "openai",
        apiKey: rawKey,
        model: "gpt-4.1-mini"
      })
    });
    assert.equal(saveRes.status, 200);
    const savedText = await saveRes.text();
    assert.ok(!savedText.includes(rawKey), "Raw API key must never be returned");
    const saved = JSON.parse(savedText);
    assert.equal(saved.providers.openai.configured, true);
    assert.equal(saved.providers.openai.source, "store");
    assert.equal(saved.providers.openai.masked, "sk-proj-…wxyz");

    // GET never returns raw key
    const getRes = await fetch(`${baseUrl}/v1/settings`, {
      headers: { "X-Prmptd-Token": "settings-token" }
    });
    assert.equal(getRes.status, 200);
    const getText = await getRes.text();
    assert.ok(!getText.includes(rawKey));

    // Connection test respects air-gapped policy
    const testRes = await fetch(`${baseUrl}/v1/settings/test`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Prmptd-Token": "settings-token"
      },
      body: JSON.stringify({ provider: "openai" })
    });
    assert.equal(testRes.status, 200);
    const testJson = await testRes.json();
    assert.equal(testJson.ok, false);
    assert.match(testJson.message, /air-gapped/i);

    // Clear key
    const clearRes = await fetch(`${baseUrl}/v1/settings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Prmptd-Token": "settings-token"
      },
      body: JSON.stringify({ provider: "openai", clearKey: true })
    });
    assert.equal(clearRes.status, 200);
    const cleared = await clearRes.json();
    assert.equal(cleared.providers.openai.configured, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("buildRedactedDiagnostics explicitly strips keys, tokens, and settings payloads", () => {
  const sdk = new PrmptdClient({ baseUrl: "http://127.0.0.1:4318" });
  const output = sdk.buildRedactedDiagnostics({
    surface: "chrome-ext",
    apiKey: "sk-proj-shouldneverappear123456",
    sessionApiKey: "AIzaShouldNeverAppear1234567890",
    authToken: "secret-daemon-token",
    settings: { providers: { openai: { apiKey: "sk-secret" } } },
    note: "harmless sk-proj-1234567890abcdefghijklmnop"
  });
  assert.ok(!output.includes("shouldneverappear"));
  assert.ok(!output.includes("secret-daemon-token"));
  assert.ok(!output.includes('"settings"'));
  assert.ok(!output.includes("sk-proj-1234567890"));
});

test("classifyIntent routes qa, tutor, polish, and coding prompts and supports claude profile", () => {
  const qa = classifyIntent({ draft: "Compare REST and GraphQL briefly" });
  assert.equal(qa.intent, "qa");
  assert.equal(qa.framing, "web");
  assert.equal(qa.autoRouted, true);

  const tutor = classifyIntent({ draft: "Teach me SQL joins topic by topic, wait for next" });
  assert.equal(tutor.intent, "tutor");
  assert.equal(tutor.framing, "web");

  const polish = classifyIntent({ draft: "Rewrite this email draft to sound clearer and more concise" });
  assert.equal(polish.intent, "polish");
  assert.equal(polish.framing, "web");

  const coding = classifyIntent(
    { draft: "Debug auth timeout", context: { activeFile: "src/auth.ts" } },
    "anthropic"
  );
  assert.equal(coding.intent, "coding");
  assert.equal(coding.framing, "ai");
  assert.equal(coding.resolvedTarget, "claude");

  const claude = runLocalFallback({
    target: "claude",
    draft: "Update src/api.ts and always validate JSON schemas in this repo."
  });
  assert.ok(claude.instructionPatchNote?.includes("CLAUDE.md"));
  assert.ok(claude.suggestedEdits.some((e) => e.target === "claude_md"));
  assert.equal(claude.meta.target, "claude");
});

test("limits, instructionFiles sanitization, framing overrides, and loopback-only client guardrails", async () => {
  const oversizedDraft = "a".repeat(MAX_DRAFT_CHARS + 50);
  const validated = validateRewriteRequest({
    draft: oversizedDraft,
    target: "auto",
    framing: "ai",
    humanize: true,
    context: {
      notes: "b".repeat(MAX_NOTES_CHARS + 50),
      instructionFiles: ["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md"]
    }
  });
  assert.equal(validated.ok, true);
  if (validated.ok) {
    assert.equal(validated.value.draft.length, MAX_DRAFT_CHARS);
    assert.equal(validated.value.context?.notes?.length, MAX_NOTES_CHARS);
    assert.equal(validated.value.framing, "ai");
    assert.deepEqual(validated.value.context?.instructionFiles, [
      "AGENTS.md",
      "CLAUDE.md",
      ".github/copilot-instructions.md"
    ]);
  }

  assert.equal(isLoopbackUrl("http://127.0.0.1:4318"), true);
  assert.equal(isLoopbackUrl("http://localhost:4318"), true);
  assert.equal(isLoopbackUrl("https://evil.example"), false);

  const vscodeDiag = new PrmptdClient({ baseUrl: "http://127.0.0.1:4318" }).buildRedactedDiagnostics({
    surface: "vscode-ext",
    framing: "ai",
    authToken: "must-strip",
    apiKey: "sk-proj-muststrip1234567890",
    settings: { openai: "sk-hidden" }
  });
  assert.ok(!vscodeDiag.includes("must-strip"));
  assert.ok(!vscodeDiag.includes("muststrip"));
  assert.ok(!vscodeDiag.includes('"settings"'));

  const base = loadConfig();
  const server = createDaemonServer({
    ...base,
    host: "127.0.0.1",
    port: 0,
    providerPref: "local",
    maxBodyBytes: 2048
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  try {
    const tooBig = await fetch(`http://127.0.0.1:${addr.port}/v1/rewrite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ draft: "x".repeat(4000) })
    });
    assert.equal(tooBig.status, 413);
    const json = await tooBig.json();
    assert.equal(json.code, "PAYLOAD_TOO_LARGE");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("chrome-ext manifest uses minimal permissions and explicit per-site content_scripts", () => {
  const baseDir = path.resolve(
    path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")),
    "../../chrome-ext"
  );
  for (const rel of ["manifest.json", "dist/manifest.json"]) {
    const manifest = JSON.parse(fs.readFileSync(path.join(baseDir, rel), "utf8"));
    assert.deepEqual(manifest.permissions, ["sidePanel", "storage"], `${rel}: permissions mismatch`);
    assert.ok(Array.isArray(manifest.content_scripts) && manifest.content_scripts.length === 1, `${rel}: content_scripts missing`);
    const matches = manifest.content_scripts[0].matches;
    assert.ok(!matches.includes("<all_urls>"), `${rel}: <all_urls> forbidden`);
    assert.ok(matches.includes("https://chatgpt.com/*"), `${rel}: missing chatgpt match`);
    assert.ok(matches.includes("https://claude.ai/*"), `${rel}: missing claude match`);
    assert.ok(matches.includes("https://gemini.google.com/*"), `${rel}: missing gemini match`);
    assert.deepEqual(manifest.content_scripts[0].js, ["content.js"], `${rel}: js mismatch`);
  }
});

test("selection-only replacement and undo snapshot revert preserve surrounding text", () => {
  const original = "Intro text. fix this rough bit here. Outro text.";
  const start = original.indexOf("fix this");
  const end = start + "fix this rough bit here".length;
  const applied = applySelectionReplacement(original, start, end, "Refine the query safely");

  assert.equal(applied.replacedSelection, true);
  assert.equal(applied.nextText, "Intro text. Refine the query safely. Outro text.");

  const reverted = revertSnapshot(applied.snapshot);
  assert.equal(reverted.text, original);
  assert.equal(reverted.start, start);
  assert.equal(reverted.end, end);

  const full = applySelectionReplacement("Rough draft", 0, 0, "Scoped draft");
  assert.equal(full.replacedSelection, false);
  assert.equal(full.nextText, "Scoped draft");
  assert.equal(revertSnapshot(full.snapshot).text, "Rough draft");
});

test("clampPillPosition prevents header/editable overlap and flips popover direction", () => {
  // Plenty of space above composer
  const normal = clampPillPosition({
    anchorRect: { top: 420, left: 200, right: 900, bottom: 520 },
    editRect: { top: 428, left: 210, right: 890, bottom: 512 },
    pillW: 180,
    pillH: 32,
    viewportW: 1200,
    viewportH: 700
  });
  assert.ok(normal.top + 32 <= 420, `Expected pill above composer, got top=${normal.top}`);
  assert.equal(normal.popoverDir, "up");

  // Multi-line tall composer pushed near top header -> flip below and popover down or clamped
  const nearTop = clampPillPosition({
    anchorRect: { top: 40, left: 200, right: 900, bottom: 300 },
    editRect: { top: 48, left: 210, right: 890, bottom: 292 },
    pillW: 180,
    pillH: 32,
    viewportW: 1200,
    viewportH: 700
  });
  assert.ok(nearTop.top >= 300, `Expected pill below near-top composer, got top=${nearTop.top}`);
  assert.ok(nearTop.left >= 8 && nearTop.left + 180 <= 1192);
});

test("smart no-op returns Looks solid state for already-clear prompts unless force is true", () => {
  const clearDraft = [
    "## Task",
    "Update src/api/user.ts to return structured error codes for timeout failures.",
    "",
    "## Verification",
    "Run npm test and confirm timeout tests pass without changing unrelated files."
  ].join("\n");

  const noopRes = runLocalFallback({ target: "codex", draft: clearDraft });
  assert.equal(noopRes.meta.noOp, true);
  assert.equal(noopRes.rewrittenPrompt, clearDraft);

  const forcedRes = runLocalFallback({ target: "codex", draft: clearDraft, force: true });
  assert.equal(forcedRes.meta.noOp, false);
  assert.ok(forcedRes.rewrittenPrompt.includes("## Non-Goals"));

  const diff = summarizeLineDiff(clearDraft, forcedRes.rewrittenPrompt);
  assert.ok(diff.added > 0);
});
