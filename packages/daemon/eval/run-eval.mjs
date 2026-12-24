import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runLocalFallback } from "../dist/providers.js";

const evalDir = path.dirname(fileURLToPath(import.meta.url));
const fixtures = JSON.parse(fs.readFileSync(path.join(evalDir, "fixtures.json"), "utf8"));

let passed = 0;
for (const fixture of fixtures) {
  const res = runLocalFallback(fixture.request);
  const { expect } = fixture;

  assert.ok(res.rewrittenPrompt.trim().length > 0, `${fixture.id}: empty rewrittenPrompt`);
  assert.ok(!/(?:^|\n)\s*-+\s*(?:\n|$)/.test(res.rewrittenPrompt), `${fixture.id}: dangling bullet found`);

  for (const needle of expect.mustInclude ?? []) {
    assert.ok(
      res.rewrittenPrompt.toLowerCase().includes(needle.toLowerCase()),
      `${fixture.id}: expected output to include "${needle}"\n---\n${res.rewrittenPrompt}`
    );
  }
  for (const banned of expect.mustExclude ?? []) {
    assert.ok(
      !res.rewrittenPrompt.toLowerCase().includes(banned.toLowerCase()),
      `${fixture.id}: expected output NOT to include "${banned}"\n---\n${res.rewrittenPrompt}`
    );
  }
  if (typeof expect.minQuestions === "number") {
    assert.ok(
      res.clarifyingQuestions.length >= expect.minQuestions,
      `${fixture.id}: expected >= ${expect.minQuestions} clarifyingQuestions`
    );
  }
  if (expect.requirePatchNote) {
    assert.ok(Boolean(res.instructionPatchNote), `${fixture.id}: expected instructionPatchNote`);
  }
  if (typeof expect.humanized === "boolean") {
    assert.equal(res.meta.humanized, expect.humanized, `${fixture.id}: meta.humanized mismatch`);
  }
  if (typeof expect.minWarnings === "number") {
    assert.ok(
      (res.warnings?.length ?? 0) >= expect.minWarnings,
      `${fixture.id}: expected >= ${expect.minWarnings} warnings`
    );
  }
  if (expect.warningCode) {
    assert.ok(
      (res.warnings ?? []).some((w) => w.code === expect.warningCode),
      `${fixture.id}: expected warning code ${expect.warningCode}`
    );
  }
  if (expect.intent) {
    assert.equal(res.meta.intent, expect.intent, `${fixture.id}: meta.intent mismatch`);
  }
  if (expect.framing) {
    assert.equal(res.meta.framing, expect.framing, `${fixture.id}: meta.framing mismatch`);
  }
  if (typeof expect.autoRouted === "boolean") {
    assert.equal(res.meta.autoRouted, expect.autoRouted, `${fixture.id}: meta.autoRouted mismatch`);
  }

  passed += 1;
  console.log(`[eval] PASS ${fixture.id}`);
}

console.log(`[eval] ${passed}/${fixtures.length} golden fixtures passed.`);
