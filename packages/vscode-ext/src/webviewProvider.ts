import * as vscode from "vscode";
import {
  MAX_DRAFT_CHARS,
  TARGET_PROFILES,
  computeLineDiff,
  type FramingMode,
  type RewriteResponse,
  type TargetSelection
} from "@prmptd/shared";
import {
  captureSelectionOrClipboard,
  collectWorkspaceContext,
  detectInstructionFiles
} from "./context.js";
import { SECRET_API_KEY, type DaemonClient } from "./daemonClient.js";
import type { PromptDiffProvider } from "./diffProvider.js";
import { ensureEmbeddedDaemon } from "./embeddedDaemon.js";

type ThemeMode = "system" | "light" | "dark";

interface SidebarState {
  target: TargetSelection;
  framing: FramingMode;
  theme: ThemeMode;
  draft: string;
  humanize: boolean;
  includeWorkspaceContext: boolean;
  lastResult?: RewriteResponse;
}

export class PrmptdSidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "prmptd.sidebar";

  private view?: vscode.WebviewView;
  private state: SidebarState;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly client: DaemonClient,
    private readonly diffProvider: PromptDiffProvider,
    private readonly onModeChange?: () => void
  ) {
    const defaultTarget = vscode.workspace
      .getConfiguration("prmptd")
      .get<TargetSelection>("defaultTarget", "auto");
    const defaultHumanize = vscode.workspace
      .getConfiguration("prmptd")
      .get<boolean>("humanizeDefault", false);

    const saved = context.workspaceState.get<Partial<SidebarState>>("prmptd.sidebarState");
    this.state = {
      target:
        saved?.target === "auto" ||
        (saved?.target && TARGET_PROFILES.some((p) => p.id === saved.target))
          ? saved.target
          : defaultTarget,
      framing:
        saved?.framing === "auto" || saved?.framing === "web" || saved?.framing === "ai"
          ? saved.framing
          : "auto",
      theme:
        saved?.theme === "system" || saved?.theme === "light" || saved?.theme === "dark"
          ? saved.theme
          : "system",
      draft: typeof saved?.draft === "string" ? saved.draft : "",
      humanize: typeof saved?.humanize === "boolean" ? saved.humanize : defaultHumanize,
      includeWorkspaceContext:
        typeof saved?.includeWorkspaceContext === "boolean"
          ? saved.includeWorkspaceContext
          : true,
      lastResult: saved?.lastResult
    };
  }

  public getCurrentTarget(): TargetSelection {
    return this.state.target;
  }

  public getCurrentFraming(): FramingMode {
    return this.state.framing;
  }

  public getCurrentHumanize(): boolean {
    return this.state.humanize;
  }

  public getIncludeWorkspaceContext(): boolean {
    return this.state.includeWorkspaceContext;
  }

  public async setFraming(framing: FramingMode): Promise<void> {
    this.state.framing = framing;
    await this.context.workspaceState.update("prmptd.sidebarState", this.state);
    this.onModeChange?.();
    this.postState();
  }

  public async setHumanize(humanize: boolean): Promise<void> {
    this.state.humanize = humanize;
    await this.context.workspaceState.update("prmptd.sidebarState", this.state);
    this.onModeChange?.();
    this.postState();
  }

  public async openLastDiff(): Promise<void> {
    if (!this.state.lastResult?.rewrittenPrompt) {
      void vscode.window.showInformationMessage("prmptd: Run Improve first to open a diff.");
      return;
    }
    await this.diffProvider.openDiff(
      this.state.draft,
      this.state.lastResult.rewrittenPrompt,
      `prmptd diff (${this.state.lastResult.meta.target})`
    );
  }

  public updateFromExternal(draft: string, target: TargetSelection, result: RewriteResponse): void {
    this.state = { ...this.state, draft, target, lastResult: result };
    void this.context.workspaceState.update("prmptd.sidebarState", this.state);
    this.postState();
  }

  public async refreshStatus(): Promise<void> {
    await Promise.all([this.pushHealth(), this.pushAuthStatus()]);
  }

  public async resolveWebviewView(webviewView: vscode.WebviewView): Promise<void> {
    this.view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    webviewView.webview.html = this.getHtml(webviewView.webview);

    webviewView.webview.onDidReceiveMessage(async (msg: Record<string, unknown>) => {
      switch (msg.type) {
        case "ready":
          this.postState();
          await ensureEmbeddedDaemon(this.client.getBaseUrl());
          await Promise.all([this.pushHealth(), this.pushAuthStatus(), this.pushInstructionFiles()]);
          break;
        case "setApiKey":
          await vscode.commands.executeCommand("prmptd.setApiKey");
          break;
        case "clearApiKey":
          await vscode.commands.executeCommand("prmptd.clearApiKey");
          break;
        case "updateProvider":
          if (
            msg.provider === "auto" ||
            msg.provider === "openai" ||
            msg.provider === "gemini" ||
            msg.provider === "anthropic" ||
            msg.provider === "local"
          ) {
            await vscode.workspace
              .getConfiguration("prmptd")
              .update("provider", msg.provider, vscode.ConfigurationTarget.Global);
            await this.pushAuthStatus();
          }
          break;
        case "updateDraft":
          if (typeof msg.draft === "string") {
            this.state.draft = msg.draft.slice(0, MAX_DRAFT_CHARS);
            await this.context.workspaceState.update("prmptd.sidebarState", this.state);
          }
          break;
        case "updateFraming":
          if (msg.framing === "auto" || msg.framing === "web" || msg.framing === "ai") {
            this.state.framing = msg.framing;
            await this.context.workspaceState.update("prmptd.sidebarState", this.state);
            this.onModeChange?.();
          }
          break;
        case "updateTheme":
          if (msg.theme === "system" || msg.theme === "light" || msg.theme === "dark") {
            this.state.theme = msg.theme;
            await this.context.workspaceState.update("prmptd.sidebarState", this.state);
          }
          break;
        case "updateHumanize":
          if (typeof msg.humanize === "boolean") {
            this.state.humanize = msg.humanize;
            await this.context.workspaceState.update("prmptd.sidebarState", this.state);
            this.onModeChange?.();
          }
          break;
        case "updateIncludeContext":
          if (typeof msg.includeWorkspaceContext === "boolean") {
            this.state.includeWorkspaceContext = msg.includeWorkspaceContext;
            await this.context.workspaceState.update("prmptd.sidebarState", this.state);
          }
          break;
        case "improveDraft":
          await this.handleImproveDraft(
            typeof msg.draft === "string" ? msg.draft : this.state.draft
          );
          break;
        case "improveSelectionOrClipboard":
          await vscode.commands.executeCommand("prmptd.rewriteSelectionOrClipboard");
          break;
        case "exportDiagnostics":
          await vscode.commands.executeCommand("prmptd.exportDiagnostics");
          break;
        case "capture":
          await this.handleCapture();
          break;
        case "copyResult":
          if (this.state.lastResult?.rewrittenPrompt) {
            await vscode.env.clipboard.writeText(this.state.lastResult.rewrittenPrompt);
            this.postStatus("Copied rewritten prompt.");
          }
          break;
        case "showDiff":
          await this.openLastDiff();
          break;
      }
    });
  }

  private async pushInstructionFiles(): Promise<void> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    const files = folder ? await detectInstructionFiles(folder.uri.fsPath) : [];
    this.view?.webview.postMessage({ type: "instructionFiles", files });
  }

  private async handleCapture(): Promise<void> {
    const captured = await captureSelectionOrClipboard();
    if (!captured.draft) {
      this.postError("No editor selection or clipboard text found.");
      return;
    }
    this.state.draft = captured.draft.slice(0, MAX_DRAFT_CHARS);
    await this.context.workspaceState.update("prmptd.sidebarState", this.state);
    this.postState();
    this.postStatus(`Captured from ${captured.source}.`);
  }

  private async handleImproveDraft(draft: string): Promise<void> {
    const trimmed = draft.trim();
    if (!trimmed) {
      this.postError("Enter a draft prompt or pull from selection/clipboard.");
      return;
    }
    if (trimmed.length > MAX_DRAFT_CHARS) {
      this.postError(`Draft exceeds ${MAX_DRAFT_CHARS.toLocaleString()} character limit.`);
      return;
    }

    this.state.draft = draft;
    await this.context.workspaceState.update("prmptd.sidebarState", this.state);

    this.view?.webview.postMessage({ type: "busy", busy: true });
    try {
      await ensureEmbeddedDaemon(this.client.getBaseUrl());
      const wsContext = this.state.includeWorkspaceContext
        ? await collectWorkspaceContext(false)
        : undefined;
      const result = await this.client.rewrite({
        draft: trimmed,
        target: this.state.target,
        framing: this.state.framing,
        humanize: this.state.humanize,
        ...(wsContext ? { context: wsContext } : {})
      });
      this.state.lastResult = result;
      await this.context.workspaceState.update("prmptd.sidebarState", this.state);
      await vscode.env.clipboard.writeText(result.rewrittenPrompt);
      this.postState();
      this.postStatus(
        result.meta.noOp
          ? result.warnings?.length
            ? "Unclear input — check warning."
            : "Looks solid."
          : "Improved and copied to clipboard."
      );
      await this.pushHealth();
    } catch (err) {
      this.postError(err instanceof Error ? err.message : String(err));
    } finally {
      this.view?.webview.postMessage({ type: "busy", busy: false });
    }
  }

  private async pushHealth(): Promise<void> {
    const health = await this.client.checkHealth();
    this.view?.webview.postMessage({ type: "health", health });
  }

  private async pushAuthStatus(): Promise<void> {
    // Only send a boolean to the webview — never expose the raw API key.
    const existing = await this.context.secrets.get(SECRET_API_KEY);
    const provider = vscode.workspace
      .getConfiguration("prmptd")
      .get<string>("provider", "auto");
    this.view?.webview.postMessage({
      type: "authStatus",
      hasApiKey: Boolean(existing?.trim()),
      provider
    });
  }

  private postState(): void {
    const diff = this.state.lastResult?.rewrittenPrompt
      ? computeLineDiff(this.state.draft, this.state.lastResult.rewrittenPrompt)
      : [];
    this.view?.webview.postMessage({ type: "state", state: this.state, diff });
  }

  private postStatus(message: string): void {
    this.view?.webview.postMessage({ type: "status", message });
  }

  private postError(message: string): void {
    this.view?.webview.postMessage({ type: "error", message });
  }

  private getHtml(webview: vscode.Webview): string {
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);

    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';"
    />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>prmptd</title>
    <style>
      :root {
        --ease: cubic-bezier(0.23, 1, 0.32, 1);
        --bg: #09090b;
        --surface: #111114;
        --surface-hover: #1a1a1f;
        --surface-inset: #0c0c0f;
        --line: rgba(255, 255, 255, 0.085);
        --line-strong: rgba(255, 255, 255, 0.16);
        --hi: rgba(255, 255, 255, 0.055);
        --shadow-pop: 0 16px 36px rgba(0, 0, 0, 0.52), inset 0 1px 0 var(--hi);
        --ink: #f4f4f5;
        --ink-muted: #a1a1aa;
        --ink-faint: #71717a;
        --cta-bg: #f4f4f5;
        --cta-hover: #e4e4e7;
        --cta-ink: #09090b;
        --ok: #34d399;
        --warn: #f59e0b;
        --warn-soft: rgba(245, 158, 11, 0.09);
        --warn-line: rgba(245, 158, 11, 0.28);
        --err: #fb7185;
        --err-soft: rgba(251, 113, 133, 0.1);
        --err-line: rgba(251, 113, 133, 0.28);
        --diff-add: rgba(16, 185, 129, 0.13);
        --diff-rem: rgba(244, 63, 94, 0.12);
        --track: rgba(255, 255, 255, 0.18);
        --ring: rgba(244, 244, 245, 0.42);
      }
      body.vscode-light:not([data-theme="dark"]),
      body[data-theme="light"] {
        --bg: #f5f5f7;
        --surface: #ffffff;
        --surface-hover: #ececf0;
        --surface-inset: #f0f0f3;
        --line: rgba(9, 9, 11, 0.09);
        --line-strong: rgba(9, 9, 11, 0.16);
        --hi: rgba(255, 255, 255, 0.85);
        --shadow-pop: 0 14px 32px rgba(9, 9, 11, 0.14);
        --ink: #09090b;
        --ink-muted: #52525b;
        --ink-faint: #71717a;
        --cta-bg: #09090b;
        --cta-hover: #27272a;
        --cta-ink: #ffffff;
        --ok: #059669;
        --warn: #b45309;
        --warn-soft: rgba(217, 119, 6, 0.08);
        --warn-line: rgba(217, 119, 6, 0.28);
        --err: #e11d48;
        --err-soft: rgba(225, 29, 72, 0.08);
        --err-line: rgba(225, 29, 72, 0.26);
        --diff-add: rgba(16, 185, 129, 0.14);
        --diff-rem: rgba(244, 63, 94, 0.12);
        --track: rgba(9, 9, 11, 0.18);
        --ring: rgba(9, 9, 11, 0.28);
      }
      * { box-sizing: border-box; }
      html, body { height: 100%; margin: 0; }
      body {
        display: flex;
        flex-direction: column;
        background: var(--bg);
        color: var(--ink);
        font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
        font-size: 12.5px;
        line-height: 1.45;
        -webkit-font-smoothing: antialiased;
      }
      .topbar {
        flex-shrink: 0;
        height: 42px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 0 12px;
        border-bottom: 1px solid var(--line);
      }
      .brand { display: inline-flex; align-items: center; gap: 6px; color: var(--ink); }
      .wordmark { font-size: 13px; font-weight: 650; letter-spacing: -0.02em; }
      .topbar-right { display: flex; align-items: center; gap: 4px; }
      .status-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 10.5px;
        font-weight: 500;
        color: var(--ink-muted);
        white-space: nowrap;
        padding: 0 4px;
      }
      .status-pill::before {
        content: "";
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--ink-faint);
      }
      .status-pill.ok::before { background: var(--ok); }
      .status-pill.err { color: var(--err); }
      .status-pill.err::before { background: var(--err); }
      .btn-top {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        height: 24px;
        padding: 0 7px;
        border-radius: 6px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--ink-muted);
        font: inherit;
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        transition: background 140ms var(--ease), color 140ms var(--ease), border-color 140ms var(--ease), transform 110ms var(--ease);
      }
      .btn-top:hover { color: var(--ink); background: var(--surface-hover); border-color: var(--line); }
      .btn-top:active { transform: scale(0.96); }
      .btn-top[aria-expanded="true"] { color: var(--ink); background: var(--surface-hover); border-color: var(--line); }
      .btn-top.key-ok { color: var(--ok); }
      .btn-icon { width: 24px; padding: 0; }
      .shell {
        flex: 1;
        min-height: 0;
        padding: 12px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        overflow-y: auto;
      }
      .composer {
        flex-shrink: 0;
        border-radius: 10px;
        border: 1px solid var(--line-strong);
        background: var(--surface);
        box-shadow: inset 0 1px 0 var(--hi);
        display: flex;
        flex-direction: column;
      }
      .composer-input {
        width: 100%;
        min-height: 92px;
        padding: 10px 11px;
        border: 0;
        outline: none;
        resize: vertical;
        background: transparent;
        color: var(--ink);
        font: inherit;
        font-size: 12.5px;
        line-height: 1.5;
      }
      .composer-input::placeholder { color: var(--ink-faint); }
      .composer-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 6px 8px;
        border-top: 1px solid var(--line);
        position: relative;
      }
      .row { display: flex; align-items: center; gap: 5px; }
      .mode-pill-btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 26px;
        padding: 0 8px;
        border-radius: 999px;
        border: 1px solid var(--line-strong);
        background: var(--surface-inset);
        color: var(--ink);
        font: inherit;
        font-size: 11px;
        font-weight: 550;
        cursor: pointer;
        transition: background 140ms var(--ease), transform 110ms var(--ease);
      }
      .mode-pill-btn:hover { background: var(--surface-hover); }
      .mode-pill-btn:active { transform: scale(0.96); }
      .mode-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ok); }
      .mode-dot[hidden] { display: none; }
      .route-receipt { font-size: 10.5px; color: var(--ink-faint); white-space: nowrap; }
      .mode-popover {
        position: absolute;
        left: 8px;
        top: calc(100% + 6px);
        z-index: 30;
        min-width: 210px;
        padding: 9px;
        border-radius: 12px;
        border: 1px solid var(--line-strong);
        background: var(--surface);
        box-shadow: var(--shadow-pop);
        display: flex;
        flex-direction: column;
        gap: 8px;
        transform-origin: top left;
        animation: popIn 140ms var(--ease);
      }
      .mode-popover[hidden] { display: none; }
      @keyframes popIn {
        from { opacity: 0; transform: translateY(-4px) scale(0.96); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      .modes {
        display: flex;
        gap: 2px;
        padding: 2px;
        border-radius: 8px;
        background: var(--surface-inset);
        border: 1px solid var(--line);
      }
      .seg {
        flex: 1;
        height: 24px;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: var(--ink-muted);
        font: inherit;
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        transition: background 140ms var(--ease), color 140ms var(--ease), transform 110ms var(--ease);
      }
      .seg:hover:not([aria-checked="true"]) { color: var(--ink); }
      .seg:active { transform: scale(0.96); }
      .seg[aria-checked="true"] { background: var(--cta-bg); color: var(--cta-ink); font-weight: 600; }
      .divider { height: 1px; background: var(--line); }
      .switch-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 11.5px;
        font-weight: 500;
        color: var(--ink);
        cursor: pointer;
        user-select: none;
      }
      .sr-only { position: absolute; opacity: 0; width: 1px; height: 1px; pointer-events: none; }
      .switch-track {
        position: relative;
        width: 32px;
        height: 18px;
        border-radius: 999px;
        background: var(--track);
        transition: background 180ms var(--ease);
        flex-shrink: 0;
      }
      .switch-thumb {
        position: absolute;
        top: 2px;
        left: 2px;
        width: 14px;
        height: 14px;
        border-radius: 50%;
        background: #ffffff;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
        transition: transform 180ms var(--ease);
      }
      .switch-row:has(input:checked) .switch-track { background: #34d399; }
      .switch-row:has(input:checked) .switch-thumb { transform: translateX(14px); }
      .btn-subtle {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 27px;
        padding: 0 9px;
        border-radius: 7px;
        border: 1px solid var(--line);
        background: transparent;
        color: var(--ink-muted);
        font: inherit;
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        transition: background 140ms var(--ease), color 140ms var(--ease), border-color 140ms var(--ease), transform 110ms var(--ease);
      }
      .btn-subtle:hover:not(:disabled) { color: var(--ink); background: var(--surface-hover); border-color: var(--line-strong); }
      .btn-subtle:active:not(:disabled) { transform: scale(0.96); }
      .btn-cta {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 27px;
        padding: 0 11px;
        border: 0;
        border-radius: 7px;
        background: var(--cta-bg);
        color: var(--cta-ink);
        font: inherit;
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        transition: background 140ms var(--ease), transform 110ms var(--ease);
      }
      .btn-cta:hover:not(:disabled) { background: var(--cta-hover); }
      .btn-cta:active:not(:disabled) { transform: scale(0.96); }
      .btn-cta:disabled { opacity: 0.52; cursor: not-allowed; }
      .options-drawer {
        flex-shrink: 0;
        border-radius: 10px;
        border: 1px solid var(--line);
        background: var(--surface);
        padding: 10px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .options-drawer[hidden] { display: none; }
      select {
        flex: 1;
        height: 27px;
        padding: 0 7px;
        border-radius: 7px;
        border: 1px solid var(--line);
        background: var(--surface-inset);
        color: var(--ink);
        font: inherit;
        font-size: 11px;
      }
      .hint { margin: 0; font-size: 11px; color: var(--ink-faint); }
      .toast { margin: 0; font-size: 11px; color: var(--ok); }
      .error {
        margin: 0;
        padding: 7px 10px;
        border-radius: 8px;
        border: 1px solid var(--err-line);
        background: var(--err-soft);
        color: var(--err);
        font-size: 11.5px;
      }
      .empty-stage {
        flex: 1;
        min-height: 150px;
        border: 1px dashed var(--line-strong);
        border-radius: 10px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        text-align: center;
        gap: 4px;
        padding: 18px;
        color: var(--ink-faint);
      }
      .empty-stage[hidden] { display: none; }
      .empty-title { margin: 0; font-size: 12.5px; font-weight: 600; color: var(--ink-muted); }
      .output-stage { flex: 1; min-height: 210px; display: flex; flex-direction: column; gap: 8px; }
      .output-stage[hidden] { display: none; }
      .output-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
      .view-switch {
        display: inline-flex;
        padding: 2px;
        border-radius: 7px;
        background: var(--surface);
        border: 1px solid var(--line);
      }
      .view-tab {
        height: 21px;
        padding: 0 8px;
        border: 0;
        border-radius: 5px;
        background: transparent;
        color: var(--ink-muted);
        font: inherit;
        font-size: 11px;
        font-weight: 550;
        cursor: pointer;
      }
      .view-tab[aria-selected="true"] { background: var(--surface-hover); color: var(--ink); }
      .meta-badge { font-size: 10.5px; color: var(--ink-faint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .output-surface {
        flex: 1;
        min-height: 150px;
        display: flex;
        flex-direction: column;
        border-radius: 10px;
        border: 1px solid var(--line);
        background: var(--surface);
        overflow: hidden;
      }
      .output-text {
        flex: 1;
        width: 100%;
        min-height: 150px;
        padding: 11px;
        border: 0;
        outline: none;
        resize: vertical;
        background: transparent;
        color: var(--ink);
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 11.5px;
        line-height: 1.55;
      }
      .diff-view {
        flex: 1;
        min-height: 150px;
        overflow: auto;
        padding: 6px 0;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 11px;
        line-height: 1.5;
      }
      .diff-view[hidden] { display: none; }
      .diff-line { padding: 1px 10px; white-space: pre-wrap; word-break: break-word; }
      .diff-add { background: var(--diff-add); color: var(--ink); }
      .diff-remove { background: var(--diff-rem); color: var(--ink-muted); }
      .callout {
        padding: 8px 10px;
        border-radius: 9px;
        border: 1px solid var(--warn-line);
        background: var(--warn-soft);
        font-size: 11.5px;
      }
      .callout strong { display: block; font-size: 11px; color: var(--warn); margin-bottom: 3px; }
      .callout ul { margin: 0; padding-left: 16px; color: var(--ink); }
      .callout p { margin: 0; color: var(--ink-muted); }
      .footer { display: flex; gap: 6px; flex-shrink: 0; }
      .footer .btn-cta { flex: 1; height: 31px; }
      @media (prefers-reduced-motion: reduce) {
        .mode-popover { animation: none; }
        * { transition: none !important; }
      }
    </style>
  </head>
  <body>
    <header class="topbar">
      <div class="brand">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="1.25" y="1.75" width="13.5" height="12.5" rx="3" stroke="currentColor" stroke-width="1.4" />
          <path d="M4.75 6L7.25 8L4.75 10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          <path d="M8.75 10H11.25" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
        </svg>
        <span class="wordmark">prmptd</span>
      </div>
      <div class="topbar-right">
        <span id="health" class="status-pill">checking</span>
        <button id="themeBtn" class="btn-top btn-icon" type="button" title="Theme: Auto" aria-label="Theme">
          <svg id="themeIcon" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.4" />
            <path d="M8 2.5a5.5 5.5 0 0 1 0 11z" fill="currentColor" />
          </svg>
        </button>
        <button id="apiKeyBtn" class="btn-top" type="button">Set Key</button>
        <button id="optionsBtn" class="btn-top" type="button" aria-expanded="false">Options</button>
      </div>
    </header>

    <main class="shell">
      <p id="offlineBanner" class="error" hidden></p>

      <section class="composer">
        <textarea id="draft" class="composer-input" rows="5" maxlength="${MAX_DRAFT_CHARS}" placeholder="Write or pull a rough prompt to scope…"></textarea>
        <div class="composer-bar">
          <div class="row">
            <button id="modePill" class="mode-pill-btn" type="button" aria-haspopup="dialog" aria-expanded="false">
              <span id="modeDot" class="mode-dot" hidden></span>
              <span id="modeLabel">Auto</span>
              <svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M4.5 6.25L8 9.75L11.5 6.25" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
            <span id="routeReceipt" class="route-receipt">auto</span>
          </div>

          <div id="modePopover" class="mode-popover" role="dialog" hidden>
            <div class="modes" role="radiogroup" aria-label="Framing mode">
              <button class="seg" type="button" role="radio" data-framing="auto" aria-checked="true">Auto</button>
              <button class="seg" type="button" role="radio" data-framing="web" aria-checked="false">Chat</button>
              <button class="seg" type="button" role="radio" data-framing="ai" aria-checked="false">Adv</button>
            </div>
            <div class="divider"></div>
            <label class="switch-row" for="humanize">
              <span>Humanize</span>
              <input id="humanize" class="sr-only" type="checkbox" />
              <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
            </label>
            <div class="modes" role="radiogroup" aria-label="Theme">
              <button class="seg" type="button" role="radio" data-theme="system" aria-checked="true">Auto</button>
              <button class="seg" type="button" role="radio" data-theme="light" aria-checked="false">Light</button>
              <button class="seg" type="button" role="radio" data-theme="dark" aria-checked="false">Dark</button>
            </div>
          </div>

          <div class="row">
            <button id="captureBtn" class="btn-subtle" type="button">Pull</button>
            <button id="improveBtn" class="btn-cta" type="button">Improve</button>
          </div>
        </div>
      </section>

      <section id="optionsDrawer" class="options-drawer" hidden>
        <label class="switch-row" for="includeContext">
          <span>Workspace &amp; git context</span>
          <input id="includeContext" class="sr-only" type="checkbox" checked />
          <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
        </label>
        <div class="row">
          <select id="providerSelect" aria-label="Provider">
            <option value="auto">Auto provider</option>
            <option value="openai">OpenAI</option>
            <option value="gemini">Gemini</option>
            <option value="anthropic">Anthropic</option>
            <option value="local">Local fallback</option>
          </select>
          <button id="clearKeyBtn" class="btn-subtle" type="button" hidden>Clear Key</button>
        </div>
        <p id="instFiles" class="hint">Instruction files: none detected</p>
        <div class="row">
          <button id="improveSelectionBtn" class="btn-subtle" style="flex:1;" type="button">Selection / Clipboard</button>
          <button id="diagBtn" class="btn-subtle" type="button">Diag</button>
        </div>
      </section>

      <p id="status" class="toast" hidden></p>
      <p id="error" class="error" hidden></p>

      <section id="emptyState" class="empty-stage">
        <p class="empty-title">Ready to scope</p>
        <p class="hint">Pinned pill at bottom-right works alongside Copilot, Codex, Antigravity &amp; Claude Code (Ctrl+Alt+P).</p>
      </section>

      <section id="result" class="output-stage" hidden>
        <div class="output-head">
          <div class="row">
            <div class="view-switch" role="tablist">
              <button id="viewPromptBtn" class="view-tab" type="button" role="tab" aria-selected="true">Prompt</button>
              <button id="viewDiffBtn" class="view-tab" type="button" role="tab" aria-selected="false">Diff</button>
            </div>
            <button id="diffBtn" class="btn-subtle" style="height:24px;padding:0 7px;" type="button">Side-by-side ↗</button>
          </div>
          <span id="meta" class="meta-badge"></span>
        </div>

        <div class="output-surface">
          <textarea id="output" class="output-text" readonly></textarea>
          <div id="diffOutput" class="diff-view" hidden></div>
        </div>

        <div id="warningsBox" class="callout" hidden>
          <strong>Warnings</strong>
          <ul id="warnings"></ul>
        </div>
        <div id="patchBox" class="callout" hidden>
          <strong>Instruction file note</strong>
          <p id="patchText"></p>
        </div>

        <div class="footer">
          <button id="copyBtn" class="btn-cta" type="button">Copy</button>
        </div>
      </section>
    </main>

    <script nonce="${nonce}">
      const vscode = acquireVsCodeApi();
      const healthEl = document.getElementById("health");
      const themeBtn = document.getElementById("themeBtn");
      const themeIcon = document.getElementById("themeIcon");
      const apiKeyBtn = document.getElementById("apiKeyBtn");
      const optionsBtn = document.getElementById("optionsBtn");
      const optionsDrawer = document.getElementById("optionsDrawer");
      const offlineBanner = document.getElementById("offlineBanner");
      const draftEl = document.getElementById("draft");
      const modePill = document.getElementById("modePill");
      const modeDot = document.getElementById("modeDot");
      const modeLabel = document.getElementById("modeLabel");
      const modePopover = document.getElementById("modePopover");
      const routeReceipt = document.getElementById("routeReceipt");
      const humanizeEl = document.getElementById("humanize");
      const includeContextEl = document.getElementById("includeContext");
      const providerSelect = document.getElementById("providerSelect");
      const clearKeyBtn = document.getElementById("clearKeyBtn");
      const instFilesEl = document.getElementById("instFiles");
      const improveBtn = document.getElementById("improveBtn");
      const captureBtn = document.getElementById("captureBtn");
      const improveSelectionBtn = document.getElementById("improveSelectionBtn");
      const diagBtn = document.getElementById("diagBtn");
      const statusEl = document.getElementById("status");
      const errorEl = document.getElementById("error");
      const emptyState = document.getElementById("emptyState");
      const resultEl = document.getElementById("result");
      const viewPromptBtn = document.getElementById("viewPromptBtn");
      const viewDiffBtn = document.getElementById("viewDiffBtn");
      const diffBtn = document.getElementById("diffBtn");
      const metaEl = document.getElementById("meta");
      const outputEl = document.getElementById("output");
      const diffOutput = document.getElementById("diffOutput");
      const copyBtn = document.getElementById("copyBtn");
      const warningsBox = document.getElementById("warningsBox");
      const warningsEl = document.getElementById("warnings");
      const patchBox = document.getElementById("patchBox");
      const patchText = document.getElementById("patchText");
      const segButtons = Array.from(document.querySelectorAll("[data-framing]"));
      const themeButtons = Array.from(document.querySelectorAll("[data-theme]"));

      let currentFraming = "auto";
      let currentTheme = "system";
      let showingDiff = false;
      let copyTimer;

      const THEME_ICONS = {
        system: '<circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.4" /><path d="M8 2.5a5.5 5.5 0 0 1 0 11z" fill="currentColor" />',
        light: '<circle cx="8" cy="8" r="3" stroke="currentColor" stroke-width="1.4" /><path d="M8 1.75v1.35M8 12.9v1.35M1.75 8h1.35M12.9 8h1.35M3.58 3.58l.95.95M11.47 11.47l.95.95M12.42 3.58l-.95.95M4.53 11.47l-.95.95" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />',
        dark: '<path d="M12.9 10.1A5.25 5.25 0 0 1 5.9 3.1a5.5 5.5 0 1 0 7 7Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />'
      };

      function applyTheme(mode) {
        currentTheme = mode === "light" || mode === "dark" ? mode : "system";
        if (currentTheme === "system") document.body.removeAttribute("data-theme");
        else document.body.setAttribute("data-theme", currentTheme);
        themeBtn.title = "Theme: " + (currentTheme === "system" ? "Auto" : currentTheme === "light" ? "Light" : "Dark");
        themeIcon.innerHTML = THEME_ICONS[currentTheme];
        for (const b of themeButtons) b.setAttribute("aria-checked", String(b.dataset.theme === currentTheme));
      }

      function setView(diff) {
        showingDiff = diff;
        viewPromptBtn.setAttribute("aria-selected", String(!diff));
        viewDiffBtn.setAttribute("aria-selected", String(diff));
        outputEl.hidden = diff;
        diffOutput.hidden = !diff;
      }

      function setPopoverOpen(open) {
        modePopover.hidden = !open;
        modePill.setAttribute("aria-expanded", String(open));
      }

      function updateFramingUi() {
        modeLabel.textContent = currentFraming === "auto" ? "Auto" : currentFraming === "web" ? "Chat" : "Adv";
        modeDot.hidden = !humanizeEl.checked;
        for (const btn of segButtons) btn.setAttribute("aria-checked", String(btn.dataset.framing === currentFraming));
      }

      function showError(msg) {
        errorEl.hidden = !msg;
        errorEl.textContent = msg || "";
      }

      optionsBtn.addEventListener("click", () => {
        const open = optionsDrawer.hidden;
        optionsDrawer.hidden = !open;
        optionsBtn.setAttribute("aria-expanded", String(open));
      });
      themeBtn.addEventListener("click", () => {
        const next = currentTheme === "system" ? "light" : currentTheme === "light" ? "dark" : "system";
        applyTheme(next);
        vscode.postMessage({ type: "updateTheme", theme: next });
      });
      modePill.addEventListener("click", (e) => {
        e.stopPropagation();
        setPopoverOpen(modePopover.hidden);
      });
      document.addEventListener("click", (e) => {
        if (!modePopover.hidden && !modePopover.contains(e.target) && !modePill.contains(e.target)) {
          setPopoverOpen(false);
        }
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && !modePopover.hidden) {
          setPopoverOpen(false);
          modePill.focus();
        }
      });
      for (const btn of segButtons) {
        btn.addEventListener("click", () => {
          currentFraming = btn.dataset.framing;
          updateFramingUi();
          vscode.postMessage({ type: "updateFraming", framing: currentFraming });
        });
      }
      for (const btn of themeButtons) {
        btn.addEventListener("click", () => {
          applyTheme(btn.dataset.theme);
          vscode.postMessage({ type: "updateTheme", theme: btn.dataset.theme });
        });
      }
      humanizeEl.addEventListener("change", () => {
        updateFramingUi();
        vscode.postMessage({ type: "updateHumanize", humanize: humanizeEl.checked });
      });
      includeContextEl.addEventListener("change", () => {
        vscode.postMessage({ type: "updateIncludeContext", includeWorkspaceContext: includeContextEl.checked });
      });
      draftEl.addEventListener("input", () => vscode.postMessage({ type: "updateDraft", draft: draftEl.value }));
      improveBtn.addEventListener("click", () => {
        showError("");
        setPopoverOpen(false);
        vscode.postMessage({ type: "improveDraft", draft: draftEl.value });
      });
      captureBtn.addEventListener("click", () => vscode.postMessage({ type: "capture" }));
      apiKeyBtn.addEventListener("click", () => vscode.postMessage({ type: "setApiKey" }));
      clearKeyBtn.addEventListener("click", () => vscode.postMessage({ type: "clearApiKey" }));
      providerSelect.addEventListener("change", () => vscode.postMessage({ type: "updateProvider", provider: providerSelect.value }));
      improveSelectionBtn.addEventListener("click", () => vscode.postMessage({ type: "improveSelectionOrClipboard" }));
      diagBtn.addEventListener("click", () => vscode.postMessage({ type: "exportDiagnostics" }));
      viewPromptBtn.addEventListener("click", () => setView(false));
      viewDiffBtn.addEventListener("click", () => setView(true));
      diffBtn.addEventListener("click", () => vscode.postMessage({ type: "showDiff" }));
      copyBtn.addEventListener("click", () => {
        vscode.postMessage({ type: "copyResult" });
        if (copyTimer) clearTimeout(copyTimer);
        copyBtn.textContent = "Copied";
        copyTimer = setTimeout(() => { copyBtn.textContent = "Copy"; }, 1600);
      });

      window.addEventListener("message", (event) => {
        const msg = event.data;
        if (msg.type === "state" && msg.state) {
          currentFraming = msg.state.framing || "auto";
          humanizeEl.checked = Boolean(msg.state.humanize);
          includeContextEl.checked = msg.state.includeWorkspaceContext !== false;
          draftEl.value = msg.state.draft || "";
          applyTheme(msg.state.theme || "system");
          updateFramingUi();
          const res = msg.state.lastResult;
          emptyState.hidden = Boolean(res);
          resultEl.hidden = !res;
          if (res) {
            outputEl.value = res.rewrittenPrompt || "";
            const route = res.meta?.autoRouted && res.meta?.intent ? "auto · " + res.meta.intent : (res.meta?.target || "local");
            routeReceipt.textContent = route;
            metaEl.textContent = route + " · " + (res.meta?.provider || "local") + " · " + (res.meta?.latencyMs ?? 0) + "ms";
            diffOutput.textContent = "";
            for (const entry of (Array.isArray(msg.diff) ? msg.diff : [])) {
              const line = document.createElement("div");
              line.className = "diff-line diff-" + entry.type;
              line.textContent = (entry.type === "add" ? "+ " : entry.type === "remove" ? "- " : "  ") + entry.line;
              diffOutput.appendChild(line);
            }
            warningsEl.textContent = "";
            const ws = Array.isArray(res.warnings) ? res.warnings : [];
            warningsBox.hidden = ws.length === 0;
            for (const w of ws) {
              const li = document.createElement("li");
              li.textContent = w.message;
              warningsEl.appendChild(li);
            }
            patchBox.hidden = !res.instructionPatchNote;
            patchText.textContent = res.instructionPatchNote || "";
            setView(showingDiff);
          }
        } else if (msg.type === "instructionFiles") {
          const files = Array.isArray(msg.files) ? msg.files : [];
          instFilesEl.textContent = files.length
            ? "Instruction files: " + files.join(", ")
            : "Instruction files: none detected";
        } else if (msg.type === "authStatus") {
          const hasKey = Boolean(msg.hasApiKey);
          apiKeyBtn.textContent = hasKey ? "Key ✓" : "Set Key";
          apiKeyBtn.className = hasKey ? "btn-top key-ok" : "btn-top";
          clearKeyBtn.hidden = !hasKey;
          if (typeof msg.provider === "string") providerSelect.value = msg.provider;
        } else if (msg.type === "health" && msg.health) {
          if (msg.health.status === "online" && msg.health.health) {
            healthEl.textContent = msg.health.health.airGapped ? "air-gapped" : (msg.health.health.defaultProvider || "local");
            healthEl.className = "status-pill ok";
            offlineBanner.hidden = true;
          } else {
            healthEl.textContent = "offline";
            healthEl.className = "status-pill err";
            offlineBanner.hidden = false;
            offlineBanner.textContent = "Local daemon unreachable. Check prmptd.daemonUrl or reload VS Code.";
          }
        } else if (msg.type === "busy") {
          improveBtn.disabled = Boolean(msg.busy);
          improveBtn.textContent = msg.busy ? "Scoping…" : "Improve";
        } else if (msg.type === "status") {
          statusEl.hidden = !msg.message;
          statusEl.textContent = msg.message || "";
        } else if (msg.type === "error") {
          showError(msg.message);
        }
      });

      vscode.postMessage({ type: "ready" });
    </script>
  </body>
</html>`;
  }
}
