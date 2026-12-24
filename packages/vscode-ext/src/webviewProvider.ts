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
        case "clearOutput":
          this.state.draft = "";
          this.state.lastResult = undefined;
          await this.context.workspaceState.update("prmptd.sidebarState", this.state);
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
        case "exportDiagnostics":
          await vscode.commands.executeCommand("prmptd.exportDiagnostics");
          break;
        case "capture":
          await this.handleCapture();
          break;
        case "copyResult":
          if (this.state.lastResult?.rewrittenPrompt) {
            await vscode.env.clipboard.writeText(this.state.lastResult.rewrittenPrompt);
            this.postStatus("Copied to clipboard");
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
      this.postError("Select text in an editor or copy a draft first.");
      return;
    }
    this.state.draft = captured.draft.slice(0, MAX_DRAFT_CHARS);
    await this.context.workspaceState.update("prmptd.sidebarState", this.state);
    this.view?.webview.postMessage({ type: "pulledDraft", draft: this.state.draft });
    this.postStatus(`Pulled from ${captured.source}`);
  }

  private async handleImproveDraft(draft: string): Promise<void> {
    const trimmed = draft.trim();
    if (!trimmed) {
      this.postError("Write a prompt or pull from selection/clipboard.");
      return;
    }
    if (trimmed.length > MAX_DRAFT_CHARS) {
      this.postError(`Draft exceeds ${MAX_DRAFT_CHARS.toLocaleString()} characters.`);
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
            ? "Unclear input — review warning below"
            : "Already clear"
          : "Improved and copied"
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
    // Only pass a boolean to the webview — never expose the raw API key.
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
        --bg: var(--vscode-sideBar-background, #18181b);
        --surface: var(--vscode-editor-background, #111114);
        --hover: var(--vscode-list-hoverBackground, rgba(255, 255, 255, 0.06));
        --line: var(--vscode-panel-border, rgba(255, 255, 255, 0.1));
        --ink: var(--vscode-foreground, #e4e4e7);
        --muted: var(--vscode-descriptionForeground, #a1a1aa);
        --cta-bg: var(--vscode-button-background, #f4f4f5);
        --cta-hover: var(--vscode-button-hoverBackground, #e4e4e7);
        --cta-ink: var(--vscode-button-foreground, #09090b);
        --ring: var(--vscode-focusBorder, rgba(244, 244, 245, 0.45));
        --ok: var(--vscode-testing-iconPassed, #34d399);
        --warn: var(--vscode-editorWarning-foreground, #e5a93c);
        --warn-bg: rgba(229, 169, 60, 0.09);
        --err: var(--vscode-errorForeground, #f47174);
        --err-bg: rgba(244, 113, 116, 0.09);
        --diff-add: var(--vscode-diffEditor-insertedLineBackground, rgba(46, 160, 67, 0.16));
        --diff-rem: var(--vscode-diffEditor-removedLineBackground, rgba(248, 81, 73, 0.15));
        --track: rgba(128, 128, 136, 0.32);
        --pop-shadow: 0 12px 28px rgba(0, 0, 0, 0.38);
      }

      body[data-theme="dark"] {
        --bg: #0c0c0e;
        --surface: #131316;
        --hover: rgba(255, 255, 255, 0.06);
        --line: rgba(255, 255, 255, 0.085);
        --ink: #f4f4f5;
        --muted: #9898a3;
        --cta-bg: #f4f4f5;
        --cta-hover: #e4e4e7;
        --cta-ink: #09090b;
        --ring: rgba(244, 244, 245, 0.4);
        --ok: #34d399;
        --warn: #eab308;
        --warn-bg: rgba(234, 179, 8, 0.08);
        --err: #fb7185;
        --err-bg: rgba(251, 113, 133, 0.08);
        --diff-add: rgba(16, 185, 129, 0.14);
        --diff-rem: rgba(244, 63, 94, 0.13);
        --track: rgba(255, 255, 255, 0.18);
        --pop-shadow: 0 16px 36px rgba(0, 0, 0, 0.56);
      }

      body[data-theme="light"] {
        --bg: #f6f6f7;
        --surface: #ffffff;
        --hover: rgba(9, 9, 11, 0.055);
        --line: rgba(9, 9, 11, 0.09);
        --ink: #09090b;
        --muted: #52525b;
        --cta-bg: #09090b;
        --cta-hover: #27272a;
        --cta-ink: #ffffff;
        --ring: rgba(9, 9, 11, 0.3);
        --ok: #059669;
        --warn: #b45309;
        --warn-bg: rgba(180, 83, 9, 0.07);
        --err: #be123c;
        --err-bg: rgba(190, 18, 60, 0.07);
        --diff-add: rgba(16, 185, 129, 0.14);
        --diff-rem: rgba(244, 63, 94, 0.12);
        --track: rgba(9, 9, 11, 0.2);
        --pop-shadow: 0 14px 32px rgba(9, 9, 11, 0.14);
      }

      * { box-sizing: border-box; }
      ::selection { background: var(--hover); color: var(--ink); }
      ::-webkit-scrollbar { width: 5px; height: 5px; }
      ::-webkit-scrollbar-track { background: transparent; }
      ::-webkit-scrollbar-thumb { background: var(--line); border-radius: 999px; }

      html, body { height: 100%; margin: 0; }
      body {
        display: flex;
        flex-direction: column;
        min-width: 260px;
        min-height: 440px;
        overflow: auto;
        background: var(--bg);
        color: var(--ink);
        font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
        font-size: 12px;
        line-height: 1.45;
        -webkit-font-smoothing: antialiased;
      }

      button, select, textarea { font: inherit; color: inherit; }
      button:focus-visible, select:focus-visible, textarea:focus-visible {
        outline: 1.5px solid var(--ring);
        outline-offset: -1.5px;
      }

      /* Flush top bar */
      .topbar {
        flex-shrink: 0;
        height: 38px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 0 12px 0 14px;
        border-bottom: 1px solid var(--line);
      }
      .brand {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        flex-shrink: 0;
      }
      .wordmark {
        font-size: 12.5px;
        font-weight: 600;
        letter-spacing: -0.02em;
      }
      .status-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--muted);
        transition: background 160ms var(--ease);
      }
      .status-dot.ok { background: var(--ok); }
      .status-dot.err { background: var(--err); }

      .nav-actions {
        display: inline-flex;
        align-items: center;
        gap: 2px;
      }
      .btn-quiet {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 24px;
        padding: 0 7px;
        border: 0;
        border-radius: 5px;
        background: transparent;
        color: var(--muted);
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
        transition: background 140ms var(--ease), color 140ms var(--ease), transform 110ms var(--ease);
      }
      .btn-quiet:hover { background: var(--hover); color: var(--ink); }
      .btn-quiet:active { transform: scale(0.97); }
      .btn-quiet[aria-expanded="true"] { background: var(--hover); color: var(--ink); }
      .key-dot {
        width: 5px;
        height: 5px;
        border-radius: 50%;
        background: var(--ok);
      }
      .key-dot[hidden] { display: none; }

      /* Split-view stack: true 50% old prompt / 50% new prompt */
      .stack {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }

      /* Top half — Draft (old prompt) */
      .draft-section {
        flex: 1 1 50%;
        min-height: 150px;
        display: flex;
        flex-direction: column;
        border-bottom: 1px solid var(--line);
      }
      .pane-bar {
        flex-shrink: 0;
        height: 30px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 0 10px 0 14px;
        border-bottom: 1px solid var(--line);
      }
      .pane-label {
        font-size: 11px;
        font-weight: 600;
        color: var(--muted);
        user-select: none;
      }
      .pane-actions {
        display: inline-flex;
        align-items: center;
        gap: 2px;
      }
      .draft-input {
        flex: 1;
        min-height: 0;
        width: 100%;
        padding: 10px 14px;
        border: 0;
        resize: none;
        overflow-y: auto;
        background: transparent;
        color: var(--ink);
        caret-color: var(--ink);
        font-size: 12.5px;
        line-height: 1.55;
        display: block;
      }
      .draft-input::placeholder { color: var(--muted); opacity: 0.72; }

      /* Middle action bar bridging old → new */
      .action-bar {
        flex-shrink: 0;
        position: relative;
        height: 40px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 0 12px;
        border-bottom: 1px solid var(--line);
        background: var(--bg);
      }

      .mode-trigger {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 26px;
        padding: 0 7px;
        border: 0;
        border-radius: 6px;
        background: var(--hover);
        color: var(--ink);
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        transition: background 140ms var(--ease), transform 110ms var(--ease);
      }
      .mode-trigger:hover { filter: brightness(1.08); }
      .mode-trigger:active { transform: scale(0.97); }
      .humanize-dot {
        width: 5px;
        height: 5px;
        border-radius: 50%;
        background: var(--ok);
      }
      .humanize-dot[hidden] { display: none; }

      .btn-cta {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 26px;
        padding: 0 11px;
        border: 0;
        border-radius: 5px;
        background: var(--cta-bg);
        color: var(--cta-ink);
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
        transition: background 140ms var(--ease), transform 110ms var(--ease);
      }
      .btn-cta:hover:not(:disabled) { background: var(--cta-hover); }
      .btn-cta:active:not(:disabled) { transform: scale(0.97); }
      .btn-cta:disabled { opacity: 0.5; cursor: not-allowed; }

      /* Mode popover — elevation declared once (shadow, no heavy border) */
      .popover {
        position: absolute;
        left: 12px;
        top: calc(100% + 2px);
        z-index: 20;
        width: 212px;
        padding: 10px;
        border-radius: 10px;
        background: var(--surface);
        box-shadow: var(--pop-shadow);
        display: flex;
        flex-direction: column;
        gap: 9px;
        transform-origin: top left;
        animation: popIn 140ms var(--ease);
      }
      .popover[hidden] { display: none; }
      @keyframes popIn {
        from { opacity: 0; transform: translateY(-4px) scale(0.96); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      .seg-row {
        display: flex;
        gap: 2px;
        padding: 2px;
        border-radius: 6px;
        background: var(--hover);
      }
      .seg {
        flex: 1;
        height: 23px;
        border: 0;
        border-radius: 4px;
        background: transparent;
        color: var(--muted);
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        transition: background 130ms var(--ease), color 130ms var(--ease);
      }
      .seg:hover:not([aria-checked="true"]) { color: var(--ink); }
      .seg[aria-checked="true"] {
        background: var(--cta-bg);
        color: var(--cta-ink);
        font-weight: 600;
      }
      .rule { height: 1px; background: var(--line); }

      /* iOS-style switch */
      .switch-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 11.5px;
        color: var(--ink);
        cursor: pointer;
        user-select: none;
      }
      .sr-only { position: absolute; opacity: 0; width: 1px; height: 1px; pointer-events: none; }
      .switch-track {
        position: relative;
        width: 30px;
        height: 17px;
        border-radius: 999px;
        background: var(--track);
        transition: background 180ms var(--ease);
        flex-shrink: 0;
      }
      .switch-thumb {
        position: absolute;
        top: 2px;
        left: 2px;
        width: 13px;
        height: 13px;
        border-radius: 50%;
        background: #ffffff;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.28);
        transition: transform 180ms var(--ease);
      }
      .switch-row:has(input:checked) .switch-track { background: #34d399; }
      .switch-row:has(input:checked) .switch-thumb { transform: translateX(13px); }

      /* Options flush inspector drawer */
      .options {
        flex-shrink: 0;
        padding: 12px 14px;
        border-bottom: 1px solid var(--line);
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .options[hidden] { display: none; }
      .option-line {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .option-line label {
        font-size: 11px;
        color: var(--muted);
        white-space: nowrap;
      }
      select {
        flex: 1;
        height: 26px;
        padding: 0 6px;
        border: 1px solid var(--line);
        border-radius: 5px;
        background: var(--surface);
        color: var(--ink);
        font-size: 11px;
      }
      .meta-note {
        margin: 0;
        font-size: 11px;
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }

      /* Inline notices (scrollable cap so output half never collapses) */
      .notice {
        flex-shrink: 0;
        margin: 0;
        padding: 7px 14px;
        max-height: 84px;
        overflow-y: auto;
        border-bottom: 1px solid var(--line);
        font-size: 11.5px;
      }
      .notice[hidden] { display: none; }
      .notice-ok { color: var(--ok); }
      .notice-err { color: var(--err); background: var(--err-bg); }
      .notice-warn { color: var(--warn); background: var(--warn-bg); }
      .notice-warn ul { margin: 3px 0 0; padding-left: 16px; color: var(--ink); }
      .notice-title { font-weight: 600; font-size: 11px; margin-bottom: 1px; }

      /* Bottom half — Output (new prompt), always 50% height */
      .output-section {
        flex: 1 1 50%;
        min-height: 150px;
        display: flex;
        flex-direction: column;
      }
      .tab-bar {
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0 10px 0 14px;
        height: 32px;
        border-bottom: 1px solid var(--line);
      }
      .tabs {
        display: inline-flex;
        align-items: stretch;
        gap: 14px;
        height: 100%;
      }
      .tab {
        display: inline-flex;
        align-items: center;
        padding: 0;
        border: 0;
        border-bottom: 1.5px solid transparent;
        background: transparent;
        color: var(--muted);
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        transition: color 130ms var(--ease), border-color 130ms var(--ease);
      }
      .tab:hover { color: var(--ink); }
      .tab[aria-selected="true"] {
        color: var(--ink);
        border-bottom-color: var(--ink);
      }
      .btn-quiet:disabled, .btn-cta:disabled { opacity: 0.45; cursor: not-allowed; }
      .output-body {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        background: var(--surface);
      }
      .output-text {
        flex: 1;
        min-height: 0;
        width: 100%;
        padding: 10px 14px;
        border: 0;
        resize: none;
        overflow-y: auto;
        background: transparent;
        color: var(--ink);
        font-family: var(--vscode-editor-font-family, ui-monospace, SFMono-Regular, Menlo, monospace);
        font-size: 11.5px;
        line-height: 1.6;
      }
      .output-text::placeholder { color: var(--muted); opacity: 0.65; }
      .diff-view {
        flex: 1;
        min-height: 0;
        overflow: auto;
        padding: 8px 0;
        font-family: var(--vscode-editor-font-family, ui-monospace, SFMono-Regular, Menlo, monospace);
        font-size: 11px;
        line-height: 1.55;
      }
      .diff-view[hidden] { display: none; }
      .diff-line { padding: 1px 14px; white-space: pre-wrap; word-break: break-word; }
      .diff-add { background: var(--diff-add); }
      .diff-remove { background: var(--diff-rem); color: var(--muted); }

      .output-footer {
        flex-shrink: 0;
        height: 40px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 0 12px 0 14px;
        border-top: 1px solid var(--line);
      }
      .output-meta {
        font-size: 10.5px;
        color: var(--muted);
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      @media (prefers-reduced-motion: reduce) {
        .popover { animation: none; }
        * { transition: none !important; }
      }
    </style>
  </head>
  <body>
    <header class="topbar">
      <div class="brand">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="1.25" y="1.75" width="13.5" height="12.5" rx="3" stroke="currentColor" stroke-width="1.4" />
          <path d="M4.75 6L7.25 8L4.75 10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          <path d="M8.75 10H11.25" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
        </svg>
        <span class="wordmark">prmptd</span>
        <span id="healthDot" class="status-dot" title="Checking local daemon"></span>
      </div>
      <div class="nav-actions">
        <button id="apiKeyBtn" class="btn-quiet" type="button" title="API key (SecretStorage)">
          <span id="keyDot" class="key-dot" hidden></span>
          <span id="keyLabel">Key</span>
        </button>
        <button id="optionsBtn" class="btn-quiet" type="button" aria-expanded="false">Options</button>
      </div>
    </header>

    <main class="stack">
      <p id="offlineBanner" class="notice notice-err" hidden></p>

      <section id="optionsDrawer" class="options" hidden>
        <label class="switch-row" for="includeContext">
          <span>Include workspace &amp; git context</span>
          <input id="includeContext" class="sr-only" type="checkbox" checked />
          <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
        </label>
        <div class="option-line">
          <label for="providerSelect">Provider</label>
          <select id="providerSelect">
            <option value="auto">Auto</option>
            <option value="openai">OpenAI</option>
            <option value="gemini">Gemini</option>
            <option value="anthropic">Anthropic</option>
            <option value="local">Local fallback</option>
          </select>
          <button id="clearKeyBtn" class="btn-quiet" type="button" hidden>Clear key</button>
        </div>
        <p id="instFiles" class="meta-note">Instruction files: none detected</p>
        <button id="diagBtn" class="btn-quiet" style="align-self:flex-start;padding-left:0;" type="button">Export redacted diagnostics</button>
      </section>

      <section class="draft-section">
        <div class="pane-bar">
          <span class="pane-label">Draft</span>
          <div class="pane-actions">
            <button id="captureBtn" class="btn-quiet" type="button" title="Pull from selection or clipboard">Pull</button>
            <button id="clearBtn" class="btn-quiet" type="button" title="Clear draft and output">Clear</button>
          </div>
        </div>
        <textarea
          id="draft"
          class="draft-input"
          maxlength="${MAX_DRAFT_CHARS}"
          placeholder="Write or pull a prompt to scope…"
        ></textarea>
      </section>

      <div class="action-bar">
        <button id="modePill" class="mode-trigger" type="button" aria-haspopup="dialog" aria-expanded="false">
          <span id="modeDot" class="humanize-dot" hidden></span>
          <span id="modeLabel">Auto</span>
          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M4.5 6.25L8 9.75L11.5 6.25" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>

        <div id="modePopover" class="popover" role="dialog" hidden>
          <div class="seg-row" role="radiogroup" aria-label="Mode">
            <button class="seg" type="button" role="radio" data-framing="auto" aria-checked="true">Auto</button>
            <button class="seg" type="button" role="radio" data-framing="web" aria-checked="false">Chat</button>
            <button class="seg" type="button" role="radio" data-framing="ai" aria-checked="false">Adv</button>
          </div>
          <label class="switch-row" for="humanize">
            <span>Humanize</span>
            <input id="humanize" class="sr-only" type="checkbox" />
            <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
          </label>
          <div class="rule"></div>
          <div class="seg-row" role="radiogroup" aria-label="Theme">
            <button class="seg" type="button" role="radio" data-theme="system" aria-checked="true">Auto</button>
            <button class="seg" type="button" role="radio" data-theme="light" aria-checked="false">Light</button>
            <button class="seg" type="button" role="radio" data-theme="dark" aria-checked="false">Dark</button>
          </div>
        </div>

        <button id="improveBtn" class="btn-cta" type="button">Improve</button>
      </div>

      <section id="result" class="output-section">
        <div class="tab-bar">
          <div class="tabs" role="tablist">
            <button id="viewPromptBtn" class="tab" type="button" role="tab" aria-selected="true">Prompt</button>
            <button id="viewDiffBtn" class="tab" type="button" role="tab" aria-selected="false">Diff</button>
          </div>
          <button id="diffBtn" class="btn-quiet" type="button" disabled title="Open native side-by-side diff">
            <span>Compare</span>
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M9.5 2.75H13.25V6.5M13.25 2.75L7.5 8.5M6.5 3.75H3.75A1 1 0 0 0 2.75 4.75V12.25A1 1 0 0 0 3.75 13.25H11.25A1 1 0 0 0 12.25 12.25V9.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </div>

        <p id="status" class="notice notice-ok" hidden></p>
        <p id="error" class="notice notice-err" hidden></p>
        <div id="warningsBox" class="notice notice-warn" hidden>
          <div class="notice-title">Warnings</div>
          <ul id="warnings"></ul>
        </div>
        <div id="patchBox" class="notice notice-warn" hidden>
          <div class="notice-title">Instruction file note</div>
          <div id="patchText"></div>
        </div>

        <div class="output-body">
          <textarea
            id="output"
            class="output-text"
            readonly
            placeholder="Improved prompt appears here (Ctrl+Alt+P)"
          ></textarea>
          <div id="diffOutput" class="diff-view" hidden></div>
        </div>

        <footer class="output-footer">
          <span id="meta" class="output-meta"></span>
          <button id="copyBtn" class="btn-cta" type="button" disabled>Copy</button>
        </footer>
      </section>
    </main>

    <script nonce="${nonce}">
      const vscode = acquireVsCodeApi();
      const healthDot = document.getElementById("healthDot");
      const apiKeyBtn = document.getElementById("apiKeyBtn");
      const keyDot = document.getElementById("keyDot");
      const keyLabel = document.getElementById("keyLabel");
      const optionsBtn = document.getElementById("optionsBtn");
      const optionsDrawer = document.getElementById("optionsDrawer");
      const offlineBanner = document.getElementById("offlineBanner");
      const draftEl = document.getElementById("draft");
      const modePill = document.getElementById("modePill");
      const modeDot = document.getElementById("modeDot");
      const modeLabel = document.getElementById("modeLabel");
      const modePopover = document.getElementById("modePopover");
      const humanizeEl = document.getElementById("humanize");
      const includeContextEl = document.getElementById("includeContext");
      const providerSelect = document.getElementById("providerSelect");
      const clearKeyBtn = document.getElementById("clearKeyBtn");
      const instFilesEl = document.getElementById("instFiles");
      const improveBtn = document.getElementById("improveBtn");
      const captureBtn = document.getElementById("captureBtn");
      const clearBtn = document.getElementById("clearBtn");
      const diagBtn = document.getElementById("diagBtn");
      const statusEl = document.getElementById("status");
      const errorEl = document.getElementById("error");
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
      let hydrated = false;
      let copyTimer;

      // Edit textarea via Chromium's native command pipeline so Ctrl+Z / Ctrl+Y
      // continues to work cleanly after Pull and Clear.
      function replaceDraftPreservingUndo(nextText) {
        if (draftEl.value === nextText) return;
        draftEl.focus();
        draftEl.select();
        const ok =
          nextText === ""
            ? typeof document.execCommand === "function" && document.execCommand("delete", false)
            : typeof document.execCommand === "function" && document.execCommand("insertText", false, nextText);
        if (!ok) {
          draftEl.value = nextText;
        }
        vscode.postMessage({ type: "updateDraft", draft: draftEl.value });
      }

      function applyTheme(mode) {
        currentTheme = mode === "light" || mode === "dark" ? mode : "system";
        if (currentTheme === "system") document.body.removeAttribute("data-theme");
        else document.body.setAttribute("data-theme", currentTheme);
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
      clearBtn.addEventListener("click", () => {
        showError("");
        statusEl.hidden = true;
        replaceDraftPreservingUndo("");
        outputEl.value = "";
        diffOutput.textContent = "";
        metaEl.textContent = "";
        warningsBox.hidden = true;
        patchBox.hidden = true;
        copyBtn.disabled = true;
        diffBtn.disabled = true;
        setView(false);
        vscode.postMessage({ type: "clearOutput" });
      });
      apiKeyBtn.addEventListener("click", () => vscode.postMessage({ type: "setApiKey" }));
      clearKeyBtn.addEventListener("click", () => vscode.postMessage({ type: "clearApiKey" }));
      providerSelect.addEventListener("change", () => vscode.postMessage({ type: "updateProvider", provider: providerSelect.value }));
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
        if (msg.type === "pulledDraft" && typeof msg.draft === "string") {
          replaceDraftPreservingUndo(msg.draft);
        } else if (msg.type === "state" && msg.state) {
          currentFraming = msg.state.framing || "auto";
          humanizeEl.checked = Boolean(msg.state.humanize);
          includeContextEl.checked = msg.state.includeWorkspaceContext !== false;
          const nextDraft = msg.state.draft || "";
          if (!hydrated) {
            draftEl.value = nextDraft;
            hydrated = true;
          } else if (draftEl.value !== nextDraft) {
            replaceDraftPreservingUndo(nextDraft);
          }
          applyTheme(msg.state.theme || "system");
          updateFramingUi();
          const res = msg.state.lastResult;
          const hasResult = Boolean(res && res.rewrittenPrompt);
          copyBtn.disabled = !hasResult;
          diffBtn.disabled = !hasResult;
          if (hasResult) {
            outputEl.value = res.rewrittenPrompt || "";
            const route = res.meta?.autoRouted && res.meta?.intent ? "auto · " + res.meta.intent : (res.meta?.target || "local");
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
          } else {
            outputEl.value = "";
            diffOutput.textContent = "";
            metaEl.textContent = "";
            warningsBox.hidden = true;
            patchBox.hidden = true;
            setView(false);
          }
        } else if (msg.type === "instructionFiles") {
          const files = Array.isArray(msg.files) ? msg.files : [];
          instFilesEl.textContent = files.length
            ? "Instruction files: " + files.join(", ")
            : "Instruction files: none detected";
        } else if (msg.type === "authStatus") {
          const hasKey = Boolean(msg.hasApiKey);
          keyDot.hidden = !hasKey;
          keyLabel.textContent = hasKey ? "Key" : "Set key";
          apiKeyBtn.title = hasKey ? "API key stored in SecretStorage (click to replace)" : "Set API key in SecretStorage";
          clearKeyBtn.hidden = !hasKey;
          if (typeof msg.provider === "string") providerSelect.value = msg.provider;
        } else if (msg.type === "health" && msg.health) {
          if (msg.health.status === "online" && msg.health.health) {
            const label = msg.health.health.airGapped ? "air-gapped" : (msg.health.health.defaultProvider || "local");
            healthDot.className = "status-dot ok";
            healthDot.title = "Daemon online · " + label;
            offlineBanner.hidden = true;
          } else {
            healthDot.className = "status-dot err";
            healthDot.title = "Daemon offline";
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
