import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import * as vscode from "vscode";
import {
  MAX_SELECTION_CHARS,
  type WorkspaceContext,
  type WorkspaceFileSnippet
} from "@prmptd/shared";

const KNOWN_INSTRUCTION_FILES = [
  "AGENTS.md",
  "CLAUDE.md",
  ".github/copilot-instructions.md"
] as const;

const ROOT_MANIFEST_FILES = new Set([
  "AGENTS.md",
  "CLAUDE.md",
  ".github/copilot-instructions.md",
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
  "README.md"
]);

const EXCLUDE_GLOB =
  "**/{node_modules,.git,dist,build,out,.next,coverage,target,__pycache__,.venv,venv,.cache}/**";

const BLOCKED_EXT_RE =
  /\.(?:pem|key|p12|pfx|crt|cer|png|jpe?g|gif|webp|ico|bmp|pdf|zip|tar|gz|7z|vsix|woff2?|ttf|otf|eot|mp4|mp3|wav|webm|exe|dll|so|dylib|bin|db|sqlite3?)$/i;

const BLOCKED_NAME_RE =
  /(?:^|\/)(?:\.env(?!\.example$)(?:\..*)?|secrets?\.json|.*credentials?.*|id_rsa.*|package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i;

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "about", "what",
  "how", "why", "fix", "add", "update", "make", "change", "edit", "want", "need",
  "please", "file", "files", "code", "bug", "error", "issue", "help", "all", "one"
]);

const MAX_WORKSPACE_FILES = 250;
const MAX_SNIPPET_FILES = 6;
const MAX_FILE_READ_BYTES = 128 * 1024;
const MAX_SNIPPET_CHARS = 1500;

export function isBlockedSecretPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, "/");
  return BLOCKED_NAME_RE.test(norm) || BLOCKED_EXT_RE.test(norm);
}

export async function detectInstructionFiles(cwd: string): Promise<string[]> {
  const found: string[] = [];
  for (const rel of KNOWN_INSTRUCTION_FILES) {
    try {
      await fs.access(path.join(cwd, rel));
      found.push(rel);
    } catch {
      // File not present
    }
  }
  return found;
}

export async function scanWorkspaceFiles(maxFiles = MAX_WORKSPACE_FILES): Promise<string[]> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return [];
  try {
    const uris = await vscode.workspace.findFiles("**/*", EXCLUDE_GLOB, maxFiles * 2);
    const files: string[] = [];
    for (const uri of uris) {
      const rel = vscode.workspace.asRelativePath(uri, false).replace(/\\/g, "/");
      if (!rel || isBlockedSecretPath(rel)) continue;
      files.push(rel);
    }
    files.sort((a, b) => a.localeCompare(b));
    return files.slice(0, maxFiles);
  } catch {
    return [];
  }
}

function extractKeywords(text: string | undefined): string[] {
  if (!text) return [];
  const words = text.toLowerCase().match(/[a-z0-9_.-]{3,}/g) ?? [];
  const seen = new Set<string>();
  for (const w of words) {
    if (!STOP_WORDS.has(w)) seen.add(w);
  }
  return Array.from(seen).slice(0, 20);
}

async function readSafeSnippet(cwd: string, rel: string): Promise<string | undefined> {
  if (isBlockedSecretPath(rel)) return undefined;
  const full = path.resolve(cwd, rel);
  if (!full.startsWith(path.resolve(cwd))) return undefined;
  try {
    const stat = await fs.stat(full);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_FILE_READ_BYTES) return undefined;
    const raw = await fs.readFile(full, "utf8");
    if (raw.includes("\0")) return undefined;
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    return trimmed.slice(0, MAX_SNIPPET_CHARS);
  } catch {
    return undefined;
  }
}

async function collectRelevantFileSnippets(
  cwd: string,
  workspaceFiles: string[],
  draftHint: string | undefined,
  activeFile: string | undefined,
  modifiedFiles: string[] | undefined
): Promise<WorkspaceFileSnippet[]> {
  const keywords = extractKeywords(draftHint);
  const modifiedSet = new Set((modifiedFiles ?? []).map((f) => f.replace(/\\/g, "/")));
  const scored: Array<{ path: string; score: number }> = [];

  for (const rel of workspaceFiles) {
    let score = 0;
    const lower = rel.toLowerCase();
    const base = path.posix.basename(lower);

    if (activeFile && rel === activeFile) score += 100;
    if (modifiedSet.has(rel)) score += 40;
    if (ROOT_MANIFEST_FILES.has(rel)) score += 18;

    for (const kw of keywords) {
      if (base.includes(kw)) score += 28;
      else if (lower.includes(kw)) score += 14;
    }

    if (score > 0) scored.push({ path: rel, score });
  }

  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));

  const snippets: WorkspaceFileSnippet[] = [];
  for (const item of scored) {
    if (snippets.length >= MAX_SNIPPET_FILES) break;
    const snippet = await readSafeSnippet(cwd, item.path);
    if (snippet) snippets.push({ path: item.path, snippet });
  }
  return snippets;
}

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      timeout: 2000,
      maxBuffer: 256 * 1024
    });
    const trimmed = stdout.trim();
    return trimmed || undefined;
  } catch {
    return undefined;
  }
}

async function readPackageScripts(cwd: string): Promise<Record<string, string> | undefined> {
  try {
    const pkgPath = path.join(cwd, "package.json");
    const raw = await fs.readFile(pkgPath, "utf8");
    const parsed = JSON.parse(raw) as { scripts?: unknown };
    if (!parsed.scripts || typeof parsed.scripts !== "object" || Array.isArray(parsed.scripts)) {
      return undefined;
    }
    const scripts: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed.scripts as Record<string, unknown>).slice(0, 20)) {
      if (typeof v === "string" && v.trim()) {
        scripts[k] = v.trim();
      }
    }
    return Object.keys(scripts).length > 0 ? scripts : undefined;
  } catch {
    return undefined;
  }
}

export interface CapturedDraft {
  draft: string;
  source: "selection" | "clipboard" | "empty";
  context: WorkspaceContext;
}

export async function collectWorkspaceContext(
  includeSelection = true,
  draftHint?: string
): Promise<WorkspaceContext> {
  const ctx: WorkspaceContext = {};
  const folder = vscode.workspace.workspaceFolders?.[0];
  const editor = vscode.window.activeTextEditor;

  if (editor) {
    ctx.activeFile = vscode.workspace.asRelativePath(editor.document.uri, false).replace(/\\/g, "/");
    ctx.languageId = editor.document.languageId;
    if (includeSelection && !editor.selection.isEmpty) {
      const selected = editor.document.getText(editor.selection).trim();
      if (selected) ctx.selection = selected.slice(0, MAX_SELECTION_CHARS);
    }
  }

  if (folder) {
    ctx.workspaceName = folder.name;
    const cwd = folder.uri.fsPath;

    const [branch, statusOut, scripts, instructionFiles, workspaceFiles] = await Promise.all([
      runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
      runGit(cwd, ["status", "--short"]),
      readPackageScripts(cwd),
      detectInstructionFiles(cwd),
      scanWorkspaceFiles()
    ]);

    if (branch) ctx.gitBranch = branch;
    if (statusOut) {
      const files = statusOut
        .split(/\r?\n/)
        .map((line) => line.slice(3).trim().replace(/\\/g, "/"))
        .filter((f) => Boolean(f) && !isBlockedSecretPath(f))
        .slice(0, 25);
      if (files.length > 0) ctx.modifiedFiles = files;
    }
    if (scripts) ctx.packageScripts = scripts;
    if (instructionFiles.length > 0) ctx.instructionFiles = instructionFiles;
    if (workspaceFiles.length > 0) {
      ctx.workspaceFiles = workspaceFiles;
      const relevantFiles = await collectRelevantFileSnippets(
        cwd,
        workspaceFiles,
        draftHint ?? ctx.selection,
        ctx.activeFile,
        ctx.modifiedFiles
      );
      if (relevantFiles.length > 0) ctx.relevantFiles = relevantFiles;
    }
  }

  return ctx;
}

export async function captureSelectionOrClipboard(): Promise<CapturedDraft> {
  const editor = vscode.window.activeTextEditor;
  const selection =
    editor && !editor.selection.isEmpty
      ? editor.document.getText(editor.selection).trim().slice(0, MAX_SELECTION_CHARS)
      : "";

  if (selection) {
    const context = await collectWorkspaceContext(true, selection);
    return { draft: selection, source: "selection", context };
  }

  const clipboardText = (await vscode.env.clipboard.readText()).trim();
  const context = await collectWorkspaceContext(false, clipboardText || undefined);
  if (clipboardText) {
    return { draft: clipboardText, source: "clipboard", context };
  }

  return { draft: "", source: "empty", context };
}
