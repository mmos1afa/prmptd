import * as vscode from "vscode";

export const DIFF_SCHEME = "prmptd-diff";

export class PromptDiffProvider implements vscode.TextDocumentContentProvider {
  private readonly contents = new Map<string, string>();
  private readonly onDidChangeEmitter = new vscode.EventEmitter<vscode.Uri>();

  readonly onDidChange = this.onDidChangeEmitter.event;

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.contents.get(uri.toString()) ?? "";
  }

  async openDiff(original: string, rewritten: string, title: string): Promise<void> {
    const id = Date.now().toString(36);
    const leftUri = vscode.Uri.parse(`${DIFF_SCHEME}:/draft-${id}.md`);
    const rightUri = vscode.Uri.parse(`${DIFF_SCHEME}:/rewritten-${id}.md`);

    this.contents.set(leftUri.toString(), original);
    this.contents.set(rightUri.toString(), rewritten);
    this.onDidChangeEmitter.fire(leftUri);
    this.onDidChangeEmitter.fire(rightUri);

    await vscode.commands.executeCommand("vscode.diff", leftUri, rightUri, title);
  }
}
