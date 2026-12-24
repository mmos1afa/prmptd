import * as vscode from "vscode";
import {
  MAX_DRAFT_CHARS,
  TARGET_PROFILES,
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

interface SidebarState {
  target: TargetSelection;
  framing: FramingMode;
  draft: string;
  lockedSpans: string;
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
    private readonly diffProvider: PromptDiffProvider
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
      draft: typeof saved?.draft === "string" ? saved.draft : "",
      lockedSpans: typeof saved?.lockedSpans === "string" ? saved.lockedSpans : "",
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
          }
          break;
        case "updateHumanize":
          if (typeof msg.humanize === "boolean") {
            this.state.humanize = msg.humanize;
            await this.context.workspaceState.update("prmptd.sidebarState", this.state);
          }
          break;
        case "updateLockedSpans":
          if (typeof msg.lockedSpans === "string") {
            this.state.lockedSpans = msg.lockedSpans.slice(0, 1000);
            await this.context.workspaceState.update("prmptd.sidebarState", this.state);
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
            this.postStatus("Copied rewritten prompt to clipboard.");
          }
          break;
        case "showDiff":
          if (this.state.lastResult?.rewrittenPrompt) {
            await this.diffProvider.openDiff(
              this.state.draft,
              this.state.lastResult.rewrittenPrompt,
              `prmptd diff (${this.state.lastResult.meta.target})`
            );
          }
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
      this.postError("Enter a draft prompt or capture selection/clipboard first.");
      return;
    }
    if (trimmed.length > MAX_DRAFT_CHARS) {
      this.postError(`Draft exceeds ${MAX_DRAFT_CHARS.toLocaleString()} character limit.`);
      return;
    }

    const lockedSpans = this.state.lockedSpans
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 20);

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
        ...(lockedSpans.length > 0 ? { lockedSpans } : {}),
        ...(wsContext ? { context: wsContext } : {})
      });
      this.state.lastResult = result;
      await this.context.workspaceState.update("prmptd.sidebarState", this.state);
      await vscode.env.clipboard.writeText(result.rewrittenPrompt);
      this.postState();
      this.postStatus("Prompt improved and copied to clipboard.");
      await this.pushHealth();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.postError(message);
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
    this.view?.webview.postMessage({ type: "state", state: this.state });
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
      body {
        font-family: var(--vscode-font-family);
        font-size: var(--vscode-font-size);
        color: var(--vscode-foreground);
        padding: 10px;
        margin: 0;
        display: flex;
        flex-direction: column;
        gap: 9px;
      }
      .top-bar { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
      .pill {
        font-size: 11px;
        padding: 1px 7px;
        border-radius: 999px;
        border: 1px solid var(--vscode-panel-border);
        color: var(--vscode-descriptionForeground);
      }
      .pill.ok { color: var(--vscode-testing-iconPassed); border-color: var(--vscode-testing-iconPassed); }
      .pill.err { color: var(--vscode-errorForeground); border-color: var(--vscode-errorForeground); }
      .composer {
        border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
        border-radius: 8px;
        background: var(--vscode-input-background);
        display: flex;
        flex-direction: column;
      }
      textarea {
        width: 100%;
        box-sizing: border-box;
        border: 0;
        outline: none;
        background: transparent;
        color: var(--vscode-input-foreground);
        font-family: var(--vscode-font-family);
        font-size: 12px;
        padding: 8px;
        resize: vertical;
      }
      textarea[readonly] {
        border: 1px solid var(--vscode-panel-border);
        border-radius: 6px;
        font-family: var(--vscode-editor-font-family, monospace);
      }
      .composer-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 6px 8px;
        border-top: 1px solid var(--vscode-panel-border);
        position: relative;
      }
      .mode-btn {
        font: inherit;
        font-size: 11px;
        padding: 3px 8px;
        border-radius: 999px;
        border: 1px solid var(--vscode-panel-border);
        background: transparent;
        color: var(--vscode-foreground);
        cursor: pointer;
      }
      .mode-popover {
        position: absolute;
        left: 8px;
        top: calc(100% + 4px);
        z-index: 20;
        min-width: 170px;
        padding: 8px;
        border-radius: 8px;
        border: 1px solid var(--vscode-panel-border);
        background: var(--vscode-editorWidget-background, var(--vscode-sideBar-background));
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .mode-popover[hidden] { display: none; }
      .mode-group { display: flex; gap: 4px; }
      .mode-group button { flex: 1; padding: 3px 6px; font-size: 11px; }
      .row { display: flex; gap: 6px; align-items: center; }
      button {
        font-family: var(--vscode-font-family);
        font-size: 12px;
        font-weight: 600;
        border: none;
        border-radius: 5px;
        padding: 6px 10px;
        cursor: pointer;
        color: var(--vscode-button-foreground);
        background: var(--vscode-button-background);
      }
      button.secondary {
        color: var(--vscode-button-secondaryForeground);
        background: var(--vscode-button-secondaryBackground);
      }
      button[aria-checked="false"].seg {
        color: var(--vscode-descriptionForeground);
        background: transparent;
        border: 1px solid var(--vscode-panel-border);
      }
      button:disabled { opacity: 0.6; cursor: not-allowed; }
      input[type="text"] {
        width: 100%;
        box-sizing: border-box;
        font-size: 11px;
        padding: 5px 6px;
        border-radius: 4px;
        border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
        background: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
      }
      details {
        border: 1px solid var(--vscode-panel-border);
        border-radius: 6px;
        padding: 6px 8px;
        font-size: 11px;
      }
      summary { cursor: pointer; font-weight: 600; }
      .hint { font-size: 11px; color: var(--vscode-descriptionForeground); margin: 0; }
      .status { font-size: 11px; color: var(--vscode-testing-iconPassed); margin: 0; }
      .error {
        font-size: 11px;
        color: var(--vscode-errorForeground);
        border: 1px solid var(--vscode-errorForeground);
        border-radius: 4px;
        padding: 6px;
        margin: 0;
      }
      .callout {
        border: 1px solid var(--vscode-editorWarning-foreground);
        border-radius: 4px;
        padding: 6px;
        font-size: 11px;
      }
      @media (prefers-reduced-motion: reduce) {
        * { transition: none !important; animation: none !important; }
      }
    </style>
  </head>
  <body>
    <div class="top-bar">
      <strong>prmptd</strong>
      <div class="row">
        <button id="apiKeyBtn" class="secondary" type="button" style="height:22px;padding:0 8px;font-size:10.5px;">Set Key</button>
        <span id="health" class="pill">checking…</span>
      </div>
    </div>

    <p id="offlineBanner" class="error" hidden></p>

    <div class="composer">
      <textarea id="draft" rows="6" maxlength="${MAX_DRAFT_CHARS}" placeholder="Write or capture a prompt to scope…"></textarea>
      <div class="composer-bar">
        <div class="row">
          <button id="modePill" class="mode-btn" type="button" aria-haspopup="dialog" aria-expanded="false">Auto ▾</button>
          <span id="routeReceipt" class="hint">auto</span>
        </div>
        <div id="modePopover" class="mode-popover" role="dialog" hidden>
          <div class="mode-group" role="radiogroup" aria-label="Framing mode">
            <button class="seg" type="button" role="radio" data-framing="auto" aria-checked="true">Auto</button>
            <button class="seg" type="button" role="radio" data-framing="web" aria-checked="false">Chat</button>
            <button class="seg" type="button" role="radio" data-framing="ai" aria-checked="false">Adv</button>
          </div>
          <label style="display:flex;align-items:center;gap:6px;font-size:11px;">
            <input id="humanize" type="checkbox" /> Humanize
          </label>
        </div>
        <div class="row">
          <button id="captureBtn" class="secondary" type="button">Pull</button>
          <button id="improveBtn" type="button">Improve</button>
        </div>
      </div>
    </div>

    <details id="optionsDrawer">
      <summary>Options &amp; Context</summary>
      <div style="display:flex;flex-direction:column;gap:6px;margin-top:6px;">
        <label style="display:flex;align-items:center;gap:6px;">
          <input id="includeContext" type="checkbox" checked />
          Include workspace &amp; git context
        </label>
        <p id="instFiles" class="hint">Instruction files: none detected</p>
        <div class="row" style="align-items:center;gap:6px;">
          <label for="providerSelect" style="font-size:11px;white-space:nowrap;">Provider</label>
          <select id="providerSelect" style="flex:1;font-size:11px;padding:3px 5px;border-radius:4px;border:1px solid var(--vscode-input-border, var(--vscode-panel-border));background:var(--vscode-input-background);color:var(--vscode-input-foreground);">
            <option value="auto">Auto</option>
            <option value="openai">OpenAI</option>
            <option value="gemini">Gemini</option>
            <option value="anthropic">Anthropic</option>
            <option value="local">Local fallback</option>
          </select>
          <button id="clearKeyBtn" class="secondary" type="button" hidden>Clear Key</button>
        </div>
        <div class="row">
          <button id="improveSelectionBtn" class="secondary" style="flex:1;" type="button">Selection / Clipboard</button>
          <button id="diagBtn" class="secondary" type="button">Diag</button>
        </div>
      </div>
    </details>

    <p id="status" class="status" hidden></p>
    <p id="error" class="error" hidden></p>

    <section id="result" hidden style="display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--vscode-panel-border);padding-top:8px;">
      <div class="top-bar">
        <strong style="font-size:11px;">Output</strong>
        <span id="meta" class="pill"></span>
      </div>
      <textarea id="output" rows="8" readonly></textarea>
      <div class="row">
        <button id="copyBtn" class="secondary" style="flex:1;" type="button">Copy</button>
        <button id="diffBtn" class="secondary" style="flex:1;" type="button">Diff</button>
      </div>
      <div id="warningsBox" class="callout" hidden>
        <strong>Warnings</strong>
        <ul id="warnings" style="margin:4px 0 0;padding-left:16px;"></ul>
      </div>
      <div id="patchBox" class="callout" hidden>
        <strong>Instruction file note</strong>
        <p id="patchText" style="margin:4px 0 0;"></p>
      </div>
    </section>

    <script nonce="${nonce}">
      const vscode = acquireVsCodeApi();
      const healthEl = document.getElementById("health");
      const apiKeyBtn = document.getElementById("apiKeyBtn");
      const providerSelect = document.getElementById("providerSelect");
      const clearKeyBtn = document.getElementById("clearKeyBtn");
      const offlineBanner = document.getElementById("offlineBanner");
      const draftEl = document.getElementById("draft");
      const modePill = document.getElementById("modePill");
      const modePopover = document.getElementById("modePopover");
      const routeReceipt = document.getElementById("routeReceipt");
      const humanizeEl = document.getElementById("humanize");
      const includeContextEl = document.getElementById("includeContext");
      const instFilesEl = document.getElementById("instFiles");
      const improveBtn = document.getElementById("improveBtn");
      const captureBtn = document.getElementById("captureBtn");
      const improveSelectionBtn = document.getElementById("improveSelectionBtn");
      const diagBtn = document.getElementById("diagBtn");
      const statusEl = document.getElementById("status");
      const errorEl = document.getElementById("error");
      const resultEl = document.getElementById("result");
      const metaEl = document.getElementById("meta");
      const outputEl = document.getElementById("output");
      const copyBtn = document.getElementById("copyBtn");
      const diffBtn = document.getElementById("diffBtn");
      const warningsBox = document.getElementById("warningsBox");
      const warningsEl = document.getElementById("warnings");
      const patchBox = document.getElementById("patchBox");
      const patchText = document.getElementById("patchText");
      const segButtons = Array.from(document.querySelectorAll("[data-framing]"));

      let currentFraming = "auto";

      function setPopoverOpen(open) {
        modePopover.hidden = !open;
        modePill.setAttribute("aria-expanded", String(open));
      }

      function updateFramingUi() {
        const label = currentFraming === "auto" ? "Auto" : currentFraming === "web" ? "Chat" : "Adv";
        modePill.textContent = label + (humanizeEl.checked ? " · H" : "") + " ▾";
        for (const btn of segButtons) {
          btn.setAttribute("aria-checked", String(btn.dataset.framing === currentFraming));
        }
      }

      function showError(msg) {
        errorEl.hidden = !msg;
        errorEl.textContent = msg || "";
      }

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

      humanizeEl.addEventListener("change", () => {
        updateFramingUi();
        vscode.postMessage({ type: "updateHumanize", humanize: humanizeEl.checked });
      });
      includeContextEl.addEventListener("change", () => {
        vscode.postMessage({ type: "updateIncludeContext", includeWorkspaceContext: includeContextEl.checked });
      });
      draftEl.addEventListener("input", () => {
        vscode.postMessage({ type: "updateDraft", draft: draftEl.value });
      });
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
      copyBtn.addEventListener("click", () => vscode.postMessage({ type: "copyResult" }));
      diffBtn.addEventListener("click", () => vscode.postMessage({ type: "showDiff" }));

      window.addEventListener("message", (event) => {
        const msg = event.data;
        if (msg.type === "state" && msg.state) {
          currentFraming = msg.state.framing || "auto";
          humanizeEl.checked = Boolean(msg.state.humanize);
          includeContextEl.checked = msg.state.includeWorkspaceContext !== false;
          draftEl.value = msg.state.draft || "";
          updateFramingUi();
          const res = msg.state.lastResult;
          resultEl.hidden = !res;
          if (res) {
            outputEl.value = res.rewrittenPrompt || "";
            const route = res.meta?.autoRouted && res.meta?.intent ? "auto · " + res.meta.intent : (res.meta?.target || "local");
            routeReceipt.textContent = route;
            metaEl.textContent = route + " · " + (res.meta?.provider || "local") + " · " + (res.meta?.latencyMs ?? 0) + "ms";
            warningsEl.innerHTML = "";
            const ws = Array.isArray(res.warnings) ? res.warnings : [];
            warningsBox.hidden = ws.length === 0;
            for (const w of ws) {
              const li = document.createElement("li");
              li.textContent = w.message;
              warningsEl.appendChild(li);
            }
            patchBox.hidden = !res.instructionPatchNote;
            patchText.textContent = res.instructionPatchNote || "";
          }
        } else if (msg.type === "instructionFiles") {
          const files = Array.isArray(msg.files) ? msg.files : [];
          instFilesEl.textContent = files.length
            ? "Instruction files: " + files.join(", ")
            : "Instruction files: none detected";
        } else if (msg.type === "authStatus") {
          const hasKey = Boolean(msg.hasApiKey);
          apiKeyBtn.textContent = hasKey ? "Key ✓" : "Set Key";
          apiKeyBtn.title = hasKey
            ? "API key stored in VS Code SecretStorage (click to replace)"
            : "Store your LLM API key securely in VS Code SecretStorage";
          clearKeyBtn.hidden = !hasKey;
          if (typeof msg.provider === "string") {
            providerSelect.value = msg.provider;
          }
        } else if (msg.type === "health" && msg.health) {
          if (msg.health.status === "online" && msg.health.health) {
            healthEl.textContent = msg.health.health.airGapped ? "air-gapped" : (msg.health.health.defaultProvider || "local");
            healthEl.className = "pill ok";
            offlineBanner.hidden = true;
          } else if (msg.health.status === "degraded") {
            healthEl.textContent = "degraded";
            healthEl.className = "pill";
            offlineBanner.hidden = false;
            offlineBanner.textContent = "Daemon degraded: local fallback remains available.";
          } else {
            healthEl.textContent = "offline";
            healthEl.className = "pill err";
            offlineBanner.hidden = false;
            offlineBanner.textContent = "Local daemon unreachable. Check prmptd.daemonUrl or restart VS Code.";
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
