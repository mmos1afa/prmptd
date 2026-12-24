import * as vscode from "vscode";
import type { FramingMode } from "@prmptd/shared";
import { captureSelectionOrClipboard } from "./context.js";
import { DaemonClient, SECRET_API_KEY, SECRET_AUTH_TOKEN } from "./daemonClient.js";
import { DIFF_SCHEME, PromptDiffProvider } from "./diffProvider.js";
import { ensureEmbeddedDaemon, stopEmbeddedDaemon } from "./embeddedDaemon.js";
import { PrmptdSidebarProvider } from "./webviewProvider.js";

function framingLabel(mode: FramingMode): string {
  if (mode === "web") return "Chat";
  if (mode === "ai") return "Adv";
  return "Auto";
}

export function activate(context: vscode.ExtensionContext): void {
  const client = new DaemonClient(context.secrets);
  const diffProvider = new PromptDiffProvider();

  // Pinned always-visible Status Bar pill — works alongside Copilot, Codex,
  // Antigravity, Claude Code, and every other VS Code extension.
  const statusModeItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 101);
  statusModeItem.command = "prmptd.quickMenu";
  statusModeItem.tooltip = "prmptd mode & settings (Ctrl+Alt+M)";

  const statusImproveItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusImproveItem.command = "prmptd.rewriteSelectionOrClipboard";
  statusImproveItem.text = "$(sparkle) Improve";
  statusImproveItem.tooltip =
    "Improve selected text or clipboard via prmptd and copy result (Ctrl+Alt+P)";

  let sidebarProvider!: PrmptdSidebarProvider;

  const updateStatusBar = (busy = false): void => {
    const mode = framingLabel(sidebarProvider.getCurrentFraming());
    const h = sidebarProvider.getCurrentHumanize() ? " · H" : "";
    statusModeItem.text = `$(sliders) ${mode}${h}`;
    statusImproveItem.text = busy ? "$(sync~spin) Scoping…" : "$(sparkle) Improve";
  };

  sidebarProvider = new PrmptdSidebarProvider(context, client, diffProvider, () => updateStatusBar());
  updateStatusBar();
  statusModeItem.show();
  statusImproveItem.show();

  // Auto-start embedded loopback daemon seamlessly on extension activation
  void ensureEmbeddedDaemon(client.getBaseUrl()).then(() => sidebarProvider.refreshStatus());

  context.subscriptions.push(
    statusModeItem,
    statusImproveItem,
    vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, diffProvider),
    vscode.window.registerWebviewViewProvider(PrmptdSidebarProvider.viewType, sidebarProvider),
    vscode.commands.registerCommand("prmptd.quickMenu", async () => {
      const currentFraming = sidebarProvider.getCurrentFraming();
      const currentHumanize = sidebarProvider.getCurrentHumanize();
      const hasKey = Boolean((await context.secrets.get(SECRET_API_KEY))?.trim());

      type MenuItem = vscode.QuickPickItem & { action: string };
      const items: MenuItem[] = [
        {
          label: "$(sparkle) Improve Selection / Clipboard",
          description: "Ctrl+Alt+P",
          action: "improve"
        },
        { label: "", kind: vscode.QuickPickItemKind.Separator, action: "" },
        {
          label: `${currentFraming === "auto" ? "$(check) " : ""}Mode: Auto`,
          description: "Auto-route Q&A, tutor, polish, or coding",
          action: "framing:auto"
        },
        {
          label: `${currentFraming === "web" ? "$(check) " : ""}Mode: Chat`,
          description: "Web chat / explanation framing",
          action: "framing:web"
        },
        {
          label: `${currentFraming === "ai" ? "$(check) " : ""}Mode: Adv`,
          description: "Agent / coding framing",
          action: "framing:ai"
        },
        {
          label: `${currentHumanize ? "$(check) " : ""}Humanize: ${currentHumanize ? "On" : "Off"}`,
          description: "Toggle natural phrasing",
          action: "toggleHumanize"
        },
        { label: "", kind: vscode.QuickPickItemKind.Separator, action: "" },
        {
          label: hasKey ? "$(key) API Key: Set (click to replace)" : "$(key) Set API Key (SecretStorage)",
          action: "setApiKey"
        },
        {
          label: "$(sidebar-left) Open prmptd Sidebar",
          action: "openSidebar"
        },
        {
          label: "$(diff) Open Last Diff",
          action: "openDiff"
        }
      ];

      const picked = await vscode.window.showQuickPick(items, {
        title: "prmptd — Quick Mode & Settings",
        placeHolder: "Switch mode, toggle Humanize, or run Improve"
      });
      if (!picked || !picked.action) return;

      switch (picked.action) {
        case "improve":
          await vscode.commands.executeCommand("prmptd.rewriteSelectionOrClipboard");
          break;
        case "framing:auto":
        case "framing:web":
        case "framing:ai":
          await sidebarProvider.setFraming(picked.action.split(":")[1] as FramingMode);
          break;
        case "toggleHumanize":
          await sidebarProvider.setHumanize(!currentHumanize);
          break;
        case "setApiKey":
          await vscode.commands.executeCommand("prmptd.setApiKey");
          break;
        case "openSidebar":
          await vscode.commands.executeCommand("prmptd.sidebar.focus");
          break;
        case "openDiff":
          await sidebarProvider.openLastDiff();
          break;
      }
    }),
    vscode.commands.registerCommand("prmptd.rewriteSelectionOrClipboard", async () => {
      const captured = await captureSelectionOrClipboard();
      if (!captured.draft) {
        void vscode.window.showWarningMessage(
          "prmptd: Select prompt text in an editor or copy a draft to the clipboard first."
        );
        return;
      }

      const target = sidebarProvider.getCurrentTarget();
      const framing = sidebarProvider.getCurrentFraming();
      const humanize = sidebarProvider.getCurrentHumanize();
      const includeCtx = sidebarProvider.getIncludeWorkspaceContext();
      updateStatusBar(true);
      try {
        const result = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: "prmptd: Improving prompt…"
          },
          () =>
            ensureEmbeddedDaemon(client.getBaseUrl()).then(() =>
              client.rewrite({
                draft: captured.draft,
                target,
                framing,
                humanize,
                ...(includeCtx ? { context: captured.context } : {})
              })
            )
        );

        await vscode.env.clipboard.writeText(result.rewrittenPrompt);
        sidebarProvider.updateFromExternal(captured.draft, target, result);
        await diffProvider.openDiff(
          captured.draft,
          result.rewrittenPrompt,
          `prmptd diff (${result.meta.target} · from ${captured.source})`
        );

        const warnCount = result.warnings?.length ?? 0;
        const warnNote = warnCount > 0 ? ` · ${warnCount} warning${warnCount > 1 ? "s" : ""}` : "";
        const note = result.instructionPatchNote ? ` Note: ${result.instructionPatchNote}` : "";
        void vscode.window.showInformationMessage(
          `prmptd: Copied improved prompt (${result.meta.provider}${warnNote}).${note}`
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(`prmptd failed: ${message}`);
      } finally {
        updateStatusBar(false);
      }
    }),
    vscode.commands.registerCommand("prmptd.setApiKey", async () => {
      const key = await vscode.window.showInputBox({
        prompt: "Enter LLM provider API key (stored securely in VS Code SecretStorage)",
        password: true,
        ignoreFocusOut: true
      });
      if (!key?.trim()) return;
      await context.secrets.store(SECRET_API_KEY, key.trim());
      await sidebarProvider.refreshStatus();
      void vscode.window.showInformationMessage(
        "prmptd: API key saved to VS Code SecretStorage (used securely with local daemon)."
      );
    }),
    vscode.commands.registerCommand("prmptd.clearApiKey", async () => {
      await context.secrets.delete(SECRET_API_KEY);
      await sidebarProvider.refreshStatus();
      void vscode.window.showInformationMessage("prmptd: API key removed from VS Code SecretStorage.");
    }),
    vscode.commands.registerCommand("prmptd.setAuthToken", async () => {
      const token = await vscode.window.showInputBox({
        prompt: "Enter local daemon auth token (X-Prmptd-Token, stored in SecretStorage)",
        password: true,
        ignoreFocusOut: true
      });
      if (!token?.trim()) return;
      await context.secrets.store(SECRET_AUTH_TOKEN, token.trim());
      void vscode.window.showInformationMessage(
        "prmptd: Daemon auth token saved to VS Code SecretStorage."
      );
    }),
    vscode.commands.registerCommand("prmptd.clearAuthToken", async () => {
      await context.secrets.delete(SECRET_AUTH_TOKEN);
      void vscode.window.showInformationMessage("prmptd: Daemon auth token removed.");
    }),
    vscode.commands.registerCommand("prmptd.exportDiagnostics", async () => {
      const health = await client.checkHealth();
      const json = client.buildRedactedDiagnostics({
        health,
        target: sidebarProvider.getCurrentTarget(),
        humanize: sidebarProvider.getCurrentHumanize()
      });
      const doc = await vscode.workspace.openTextDocument({
        content: json,
        language: "json"
      });
      await vscode.window.showTextDocument(doc);
    })
  );
}

export function deactivate(): void {
  stopEmbeddedDaemon();
}
