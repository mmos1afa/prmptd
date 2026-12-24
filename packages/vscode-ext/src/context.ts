import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import * as vscode from "vscode";
import { MAX_SELECTION_CHARS, type WorkspaceContext } from "@prmptd/shared";

const KNOWN_INSTRUCTION_FILES = [
  "AGENTS.md",
  "CLAUDE.md",
  ".github/copilot-instructions.md"
] as const;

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

export async function collectWorkspaceContext(includeSelection = true): Promise<WorkspaceContext> {
  const ctx: WorkspaceContext = {};
  const folder = vscode.workspace.workspaceFolders?.[0];
  const editor = vscode.window.activeTextEditor;

  if (folder) {
    ctx.workspaceName = folder.name;
    const cwd = folder.uri.fsPath;

    const [branch, statusOut, scripts, instructionFiles] = await Promise.all([
      runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
      runGit(cwd, ["status", "--short"]),
      readPackageScripts(cwd),
      detectInstructionFiles(cwd)
    ]);

    if (branch) ctx.gitBranch = branch;
    if (statusOut) {
      const files = statusOut
        .split(/\r?\n/)
        .map((line) => line.slice(3).trim())
        .filter(Boolean)
        .slice(0, 25);
      if (files.length > 0) ctx.modifiedFiles = files;
    }
    if (scripts) ctx.packageScripts = scripts;
    if (instructionFiles.length > 0) ctx.instructionFiles = instructionFiles;
  }

  if (editor) {
    ctx.activeFile = vscode.workspace.asRelativePath(editor.document.uri, false);
    ctx.languageId = editor.document.languageId;
    if (includeSelection && !editor.selection.isEmpty) {
      const selected = editor.document.getText(editor.selection).trim();
      if (selected) ctx.selection = selected.slice(0, MAX_SELECTION_CHARS);
    }
  }

  return ctx;
}

export async function captureSelectionOrClipboard(): Promise<CapturedDraft> {
  const context = await collectWorkspaceContext(true);
  if (context.selection) {
    return {
      draft: context.selection,
      source: "selection",
      context
    };
  }

  const clipboardText = (await vscode.env.clipboard.readText()).trim();
  if (clipboardText) {
    return {
      draft: clipboardText,
      source: "clipboard",
      context
    };
  }

  return {
    draft: "",
    source: "empty",
    context
  };
}
