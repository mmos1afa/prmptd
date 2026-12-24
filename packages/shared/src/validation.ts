import {
  MAX_DRAFT_CHARS,
  MAX_NOTES_CHARS,
  MAX_SELECTION_CHARS,
  type ContradictionWarning,
  type FramingMode,
  type ProviderName,
  type RewriteMeta,
  type RewriteRequest,
  type RewriteResponse,
  type SuggestedEdit,
  type SuggestedEditTarget,
  type TargetProfile,
  type TargetSelection,
  type WorkspaceContext
} from "./types.js";

const TARGET_SET = new Set<string>(["web", "gemini", "copilot", "codex", "antigravity", "claude"]);
const FRAMING_SET = new Set<string>(["auto", "web", "ai"]);
const PROVIDER_SET = new Set<string>(["openai", "gemini", "anthropic", "local"]);
const EDIT_TARGET_SET = new Set<string>([
  "draft",
  "agents_md",
  "copilot_instructions",
  "claude_md",
  "prompt_section"
]);

export function isTargetProfile(value: unknown): value is TargetProfile {
  return typeof value === "string" && TARGET_SET.has(value);
}

export function isTargetSelection(value: unknown): value is TargetSelection {
  return value === "auto" || isTargetProfile(value);
}

export function isFramingMode(value: unknown): value is FramingMode {
  return typeof value === "string" && FRAMING_SET.has(value);
}

export function isProviderName(value: unknown): value is ProviderName {
  return typeof value === "string" && PROVIDER_SET.has(value);
}

function asTrimmedString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

function sanitizeContext(raw: unknown): WorkspaceContext | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const ctx: WorkspaceContext = {};

  const workspaceName = asTrimmedString(obj.workspaceName, 200);
  const activeFile = asTrimmedString(obj.activeFile, 500);
  const languageId = asTrimmedString(obj.languageId, 64);
  const selection = asTrimmedString(obj.selection, MAX_SELECTION_CHARS);
  const gitBranch = asTrimmedString(obj.gitBranch, 200);
  const notes = asTrimmedString(obj.notes, MAX_NOTES_CHARS);

  if (workspaceName) ctx.workspaceName = workspaceName;
  if (activeFile) ctx.activeFile = activeFile;
  if (languageId) ctx.languageId = languageId;
  if (selection) ctx.selection = selection;
  if (gitBranch) ctx.gitBranch = gitBranch;
  if (notes) ctx.notes = notes;

  if (Array.isArray(obj.modifiedFiles)) {
    const files = obj.modifiedFiles
      .map((item) => asTrimmedString(item, 500))
      .filter((item): item is string => Boolean(item))
      .slice(0, 50);
    if (files.length > 0) ctx.modifiedFiles = files;
  }

  if (Array.isArray(obj.instructionFiles)) {
    const inst = obj.instructionFiles
      .map((item) => asTrimmedString(item, 120))
      .filter((item): item is string => Boolean(item))
      .slice(0, 10);
    if (inst.length > 0) ctx.instructionFiles = inst;
  }

  if (Array.isArray(obj.workspaceFiles)) {
    const tree = obj.workspaceFiles
      .map((item) => asTrimmedString(item, 240))
      .filter((item): item is string => Boolean(item))
      .slice(0, 300);
    if (tree.length > 0) ctx.workspaceFiles = tree;
  }

  if (Array.isArray(obj.relevantFiles)) {
    const snippets: Array<{ path: string; snippet: string }> = [];
    for (const item of obj.relevantFiles.slice(0, 8)) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const filePath = asTrimmedString(entry.path, 240);
      const snippet = asTrimmedString(entry.snippet, 1800);
      if (filePath && snippet) {
        snippets.push({ path: filePath, snippet });
      }
    }
    if (snippets.length > 0) ctx.relevantFiles = snippets;
  }

  if (obj.packageScripts && typeof obj.packageScripts === "object" && !Array.isArray(obj.packageScripts)) {
    const scripts: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj.packageScripts as Record<string, unknown>).slice(0, 30)) {
      const key = asTrimmedString(k, 80);
      const val = asTrimmedString(v, 300);
      if (key && val) scripts[key] = val;
    }
    if (Object.keys(scripts).length > 0) ctx.packageScripts = scripts;
  }

  return Object.keys(ctx).length > 0 ? ctx : undefined;
}

export function validateRewriteRequest(
  body: unknown
): { ok: true; value: RewriteRequest } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object." };
  }
  const obj = body as Record<string, unknown>;
  const draft = asTrimmedString(obj.draft, MAX_DRAFT_CHARS);
  if (!draft) {
    return { ok: false, error: "`draft` must be a non-empty string." };
  }
  let target: TargetSelection = "auto";
  if (obj.target !== undefined) {
    if (!isTargetSelection(obj.target)) {
      return {
        ok: false,
        error: "`target` must be one of: auto, web, gemini, copilot, codex, antigravity, claude."
      };
    }
    target = obj.target;
  }

  const req: RewriteRequest = {
    draft,
    target
  };

  if (obj.framing !== undefined) {
    if (!isFramingMode(obj.framing)) {
      return { ok: false, error: "`framing` must be one of: auto, web, ai." };
    }
    req.framing = obj.framing;
  }

  const context = sanitizeContext(obj.context);
  if (context) req.context = context;

  if (obj.provider !== undefined) {
    if (!isProviderName(obj.provider)) {
      return {
        ok: false,
        error: "`provider` must be one of: openai, gemini, anthropic, local."
      };
    }
    req.provider = obj.provider;
  }

  if (obj.model !== undefined) {
    const model = asTrimmedString(obj.model, 120);
    if (!model) {
      return { ok: false, error: "`model` must be a non-empty string when provided." };
    }
    req.model = model;
  }

  if (obj.humanize !== undefined) {
    if (typeof obj.humanize !== "boolean") {
      return { ok: false, error: "`humanize` must be a boolean when provided." };
    }
    req.humanize = obj.humanize;
  }

  if (obj.force !== undefined) {
    if (typeof obj.force !== "boolean") {
      return { ok: false, error: "`force` must be a boolean when provided." };
    }
    req.force = obj.force;
  }

  if (obj.lockedSpans !== undefined) {
    if (!Array.isArray(obj.lockedSpans)) {
      return { ok: false, error: "`lockedSpans` must be an array of strings when provided." };
    }
    const spans = obj.lockedSpans
      .map((s) => asTrimmedString(s, 500))
      .filter((s): s is string => Boolean(s))
      .slice(0, 20);
    if (spans.length > 0) req.lockedSpans = spans;
  }

  if (obj.presetId !== undefined) {
    const presetId = asTrimmedString(obj.presetId, 80);
    if (presetId) req.presetId = presetId;
  }

  return { ok: true, value: req };
}

function normalizeSuggestedEdit(raw: unknown): SuggestedEdit | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const target: SuggestedEditTarget =
    typeof obj.target === "string" && EDIT_TARGET_SET.has(obj.target)
      ? (obj.target as SuggestedEditTarget)
      : "prompt_section";
  const title = asTrimmedString(obj.title, 160);
  const rationale = asTrimmedString(obj.rationale, 600);
  const before = asTrimmedString(obj.before, 4000);
  const after = asTrimmedString(obj.after, 4000);

  if (!title || !rationale || !after) {
    return undefined;
  }
  return before ? { target, title, rationale, before, after } : { target, title, rationale, after };
}

function normalizeWarning(raw: unknown): ContradictionWarning | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const code = asTrimmedString(obj.code, 80);
  const message = asTrimmedString(obj.message, 400);
  if (!code || !message) return undefined;
  const spans = Array.isArray(obj.spans)
    ? obj.spans.map((s) => asTrimmedString(s, 120)).filter((s): s is string => Boolean(s)).slice(0, 6)
    : undefined;
  return spans?.length ? { code, message, spans } : { code, message };
}

export function normalizeRewriteResponse(raw: unknown, meta: RewriteMeta): RewriteResponse {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};

  const rewrittenPrompt = asTrimmedString(obj.rewrittenPrompt, 24000) ?? "";
  const clarifyingQuestions = Array.isArray(obj.clarifyingQuestions)
    ? obj.clarifyingQuestions
        .map((q) => asTrimmedString(q, 400))
        .filter((q): q is string => Boolean(q))
        .slice(0, 8)
    : [];

  const instructionPatchNote = asTrimmedString(obj.instructionPatchNote, 1200);
  const suggestedEdits = Array.isArray(obj.suggestedEdits)
    ? obj.suggestedEdits
        .map((item) => normalizeSuggestedEdit(item))
        .filter((item): item is SuggestedEdit => Boolean(item))
        .slice(0, 8)
    : [];

  const warnings = Array.isArray(obj.warnings)
    ? obj.warnings
        .map((w) => normalizeWarning(w))
        .filter((w): w is ContradictionWarning => Boolean(w))
        .slice(0, 8)
    : [];

  const response: RewriteResponse = {
    rewrittenPrompt,
    clarifyingQuestions,
    suggestedEdits,
    meta
  };

  if (instructionPatchNote) {
    response.instructionPatchNote = instructionPatchNote;
  }
  if (warnings.length > 0) {
    response.warnings = warnings;
  }

  return response;
}
