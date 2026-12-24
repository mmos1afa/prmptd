import * as vscode from "vscode";
import {
  PrmptdClient,
  type HealthCheckResult,
  type ProviderName,
  type RewriteRequest,
  type RewriteResponse
} from "@prmptd/shared";

export const SECRET_API_KEY = "prmptd.apiKey";
export const SECRET_AUTH_TOKEN = "prmptd.authToken";

export class DaemonClient {
  private readonly sdk: PrmptdClient;

  constructor(private readonly secrets: vscode.SecretStorage) {
    this.sdk = new PrmptdClient({
      baseUrl: this.getBaseUrl(),
      getAuthToken: () => Promise.resolve(this.secrets.get(SECRET_AUTH_TOKEN)),
      getApiKey: () => Promise.resolve(this.secrets.get(SECRET_API_KEY)),
      getPreferredProvider: () => {
        const config = vscode.workspace.getConfiguration("prmptd");
        const pref = (config.get<string>("provider") || "auto").trim().toLowerCase();
        return pref !== "auto" ? (pref as ProviderName) : undefined;
      }
    });
  }

  getBaseUrl(): string {
    const config = vscode.workspace.getConfiguration("prmptd");
    const raw = (config.get<string>("daemonUrl") || "http://127.0.0.1:4318").trim();
    return raw.replace(/\/+$/, "");
  }

  async checkHealth(): Promise<HealthCheckResult> {
    this.sdk.setBaseUrl(this.getBaseUrl());
    return this.sdk.checkHealth();
  }

  async rewrite(request: RewriteRequest): Promise<RewriteResponse> {
    this.sdk.setBaseUrl(this.getBaseUrl());
    return this.sdk.rewrite(request);
  }

  buildRedactedDiagnostics(extra: Record<string, unknown>): string {
    this.sdk.setBaseUrl(this.getBaseUrl());
    return this.sdk.buildRedactedDiagnostics({
      surface: "vscode-ext",
      ...extra
    });
  }
}
