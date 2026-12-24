import { redactObject } from "./redaction.js";
import {
  PRMPTD_API_VERSION,
  PRMPTD_VERSION,
  type DaemonSettingsResponse,
  type ErrorCode,
  type HealthResponse,
  type ProviderName,
  type RewriteRequest,
  type RewriteResponse,
  type StructuredError,
  type TestConnectionRequest,
  type TestConnectionResponse,
  type UpdateSettingsRequest
} from "./types.js";

const OMITTED_DIAG_KEYS = new Set([
  "settings",
  "apiKey",
  "apikey",
  "sessionApiKey",
  "sessionKeys",
  "authToken",
  "token",
  "credentials",
  "secret",
  "secrets"
]);

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1")
    );
  } catch {
    return false;
  }
}

export class PrmptdClientError extends Error {
  public readonly status: number;
  public readonly code: ErrorCode;
  public readonly requestId?: string;
  public readonly retryable: boolean;

  constructor(
    message: string,
    options: { status?: number; code?: ErrorCode; requestId?: string; retryable?: boolean } = {}
  ) {
    super(message);
    this.name = "PrmptdClientError";
    this.status = options.status ?? 0;
    this.code = options.code ?? "INTERNAL_ERROR";
    this.requestId = options.requestId;
    this.retryable = Boolean(options.retryable);
  }
}

export interface PrmptdClientOptions {
  baseUrl?: string;
  timeoutMs?: number;
  getAuthToken?: () => string | undefined | Promise<string | undefined>;
  getApiKey?: () => string | undefined | Promise<string | undefined>;
  getPreferredProvider?: () => ProviderName | undefined | Promise<ProviderName | undefined>;
}

export interface RewriteCallOptions {
  sessionApiKey?: string;
  sessionProvider?: ProviderName;
}

export interface HealthCheckResult {
  status: "online" | "degraded" | "offline";
  health?: HealthResponse;
  error?: string;
}

export class PrmptdClient {
  private baseUrl: string;
  private readonly timeoutMs: number;
  private readonly getAuthToken?: PrmptdClientOptions["getAuthToken"];
  private readonly getApiKey?: PrmptdClientOptions["getApiKey"];
  private readonly getPreferredProvider?: PrmptdClientOptions["getPreferredProvider"];

  constructor(options: PrmptdClientOptions = {}) {
    this.baseUrl = (options.baseUrl || "http://127.0.0.1:4318").trim().replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 35000;
    this.getAuthToken = options.getAuthToken;
    this.getApiKey = options.getApiKey;
    this.getPreferredProvider = options.getPreferredProvider;
  }

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  public setBaseUrl(url: string): void {
    this.baseUrl = url.trim().replace(/\/+$/, "");
  }

  private async buildHeaders(
    requestProvider?: ProviderName,
    sessionOverride?: RewriteCallOptions
  ): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json"
    };

    const effectiveProvider =
      sessionOverride?.sessionProvider ??
      requestProvider ??
      (this.getPreferredProvider ? await this.getPreferredProvider() : undefined);
    if (effectiveProvider) {
      headers["X-Prmptd-Provider"] = effectiveProvider;
    }

    // Never send API keys or local daemon auth tokens to non-loopback hosts
    if (isLoopbackUrl(this.baseUrl)) {
      if (this.getAuthToken) {
        const token = await this.getAuthToken();
        if (token && token.trim()) {
          headers["X-Prmptd-Token"] = token.trim();
        }
      }
      const key =
        sessionOverride?.sessionApiKey?.trim() ||
        (this.getApiKey ? (await this.getApiKey())?.trim() : undefined);
      if (key) {
        headers["X-Prmptd-Api-Key"] = key;
      }
    }

    return headers;
  }

  private async parseResponseJson<T>(res: Response): Promise<T> {
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new PrmptdClientError(`Daemon returned non-JSON response (${res.status}).`, {
        status: res.status,
        code: "INTERNAL_ERROR"
      });
    }

    if (!res.ok) {
      const errObj =
        parsed && typeof parsed === "object"
          ? (parsed as Partial<StructuredError> & { error?: string })
          : {};
      const message =
        typeof errObj.message === "string"
          ? errObj.message
          : typeof errObj.error === "string"
            ? errObj.error
            : `HTTP ${res.status}`;
      throw new PrmptdClientError(message, {
        status: res.status,
        code: errObj.code ?? "INTERNAL_ERROR",
        requestId: errObj.requestId ?? res.headers.get("x-request-id") ?? undefined,
        retryable: Boolean(errObj.retryable)
      });
    }

    return parsed as T;
  }

  public async checkHealth(): Promise<HealthCheckResult> {
    const tryEndpoint = async (path: string): Promise<Response> =>
      fetch(`${this.baseUrl}${path}`, {
        signal: AbortSignal.timeout(2500)
      });

    try {
      let res = await tryEndpoint(`/${PRMPTD_API_VERSION}/health`);
      if (res.status === 404) {
        res = await tryEndpoint("/health");
      }
      if (!res.ok) {
        return { status: "degraded", error: `HTTP ${res.status}` };
      }
      const data = (await res.json()) as HealthResponse;
      if (!data.ok) {
        return { status: "degraded", health: data, error: "Daemon reported unhealthy state" };
      }
      const openCircuits = Object.values(data.circuitStates ?? {}).some((s) => s === "open");
      return {
        status: openCircuits ? "degraded" : "online",
        health: data
      };
    } catch (err) {
      return {
        status: "offline",
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  public async rewrite(
    request: RewriteRequest,
    options?: RewriteCallOptions
  ): Promise<RewriteResponse> {
    const headers = await this.buildHeaders(request.provider, options);
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/${PRMPTD_API_VERSION}/rewrite`, {
        method: "POST",
        headers,
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (err) {
      throw new PrmptdClientError(
        `Could not reach prmptd daemon at ${this.baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
        { status: 0, code: "PROVIDER_ERROR", retryable: true }
      );
    }

    return this.parseResponseJson<RewriteResponse>(res);
  }

  public async getSettings(): Promise<DaemonSettingsResponse> {
    const headers = await this.buildHeaders();
    const res = await fetch(`${this.baseUrl}/${PRMPTD_API_VERSION}/settings`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(5000)
    });
    return this.parseResponseJson<DaemonSettingsResponse>(res);
  }

  public async updateSettings(payload: UpdateSettingsRequest): Promise<DaemonSettingsResponse> {
    const headers = await this.buildHeaders();
    const res = await fetch(`${this.baseUrl}/${PRMPTD_API_VERSION}/settings`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000)
    });
    return this.parseResponseJson<DaemonSettingsResponse>(res);
  }

  public async testConnection(payload: TestConnectionRequest): Promise<TestConnectionResponse> {
    const headers = await this.buildHeaders();
    const res = await fetch(`${this.baseUrl}/${PRMPTD_API_VERSION}/settings/test`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000)
    });
    return this.parseResponseJson<TestConnectionResponse>(res);
  }

  public buildRedactedDiagnostics(info: Record<string, unknown>): string {
    const sanitizedTopLevel: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(info)) {
      if (OMITTED_DIAG_KEYS.has(key)) continue;
      sanitizedTopLevel[key] = value;
    }
    const payload = {
      generatedAt: new Date().toISOString(),
      clientVersion: PRMPTD_VERSION,
      apiVersion: PRMPTD_API_VERSION,
      daemonUrl: this.baseUrl,
      ...sanitizedTopLevel
    };
    const { value } = redactObject(payload);
    return JSON.stringify(value, null, 2);
  }
}
