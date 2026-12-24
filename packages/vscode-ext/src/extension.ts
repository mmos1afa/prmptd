import * as vscode from "vscode";
import { captureSelectionOrClipboard } from "./context.js";
import { DaemonClient, SECRET_API_KEY, SECRET_AUTH_TOKEN } from "./daemonClient.js";
import { DIFF_SCHEME, PromptDiffProvider } from "./diffProvider.js";
import { ensureEmbeddedDaemon, stopEmbeddedDaemon } from "./embeddedDaemon.js";
import { PrmptdSidebarProvider } from "./webviewProvider.js";

export function activate(context: vscode.ExtensionContext): void {
  const client = new DaemonClient(context.secrets);
  const diffProvider = new PromptDiffProvider();
  const sidebarProvider = new PrmptdSidebarProvider(context, client, diffProvider);

  // Auto-start embedded loopback daemon seamlessly on extension activation
  void ensureEmbeddedDaemon(client.getBaseUrl()).then(() => sidebarProvider.refreshStatus());

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, diffProvider),
    vscode.window.registerWebviewViewProvider(PrmptdSidebarProvider.viewType, sidebarProvider),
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
      try {
        const result = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `prmptd: Improving prompt…`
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
          `prmptd diff (${target} · from ${captured.source})`
        );

        const note = result.instructionPatchNote ? ` Note: ${result.instructionPatchNote}` : "";
        void vscode.window.showInformationMessage(
          `prmptd: Rewritten prompt copied to clipboard (${result.meta.provider}).${note}`
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(`prmptd failed: ${message}`);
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
