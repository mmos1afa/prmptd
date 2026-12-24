import crypto from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PRMPTD_API_VERSION,
  PRMPTD_VERSION,
  isProviderName,
  validateRewriteRequest,
  type ErrorCode,
  type HealthResponse,
  type ProviderName,
  type SettingsProviderKey,
  type TestConnectionResponse
} from "@prmptd/shared";
import { loadConfig, type DaemonConfig } from "./env.js";
import { acquirePidLock, releasePidLock } from "./lifecycle.js";
import { createLogger } from "./logger.js";
import { evaluateTargetPolicy, isProviderAllowed } from "./policy.js";
import { classifyIntent } from "./profiles.js";
import { modelForProvider, providerApiKey, type RequestOverrides } from "./providers.js";
import { RateLimiter } from "./resilience.js";
import { createRewriteRuntime, rewritePrompt } from "./rewrite.js";
import {
  applySecretStoreToConfig,
  buildSettingsSnapshot,
  captureEnvBaseline,
  isSettingsProviderKey,
  loadSecretStore,
  saveSecretStore
} from "./secretStore.js";

function isAllowedOrigin(config: DaemonConfig, origin: string | undefined): boolean {
  if (!origin) return true; // Non-browser CLI / MCP requests omit Origin
  if (config.allowedOrigins.length > 0) {
    return config.allowedOrigins.includes(origin);
  }
  if (origin.startsWith("chrome-extension://")) {
    if (config.allowedExtensionIds.length === 0) return true;
    const extId = origin.slice("chrome-extension://".length).split("/")[0];
    return config.allowedExtensionIds.includes(extId);
  }
  return (
    origin.startsWith("vscode-webview://") ||
    /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(origin)
  );
}

function applyCors(config: DaemonConfig, req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(config, origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, X-Prmptd-Provider, X-Prmptd-Api-Key, X-Prmptd-Model, X-Prmptd-Token, X-Request-Id"
  );
  res.setHeader("Access-Control-Expose-Headers", "X-Request-Id, Deprecation, Link");
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

function sendError(
  res: ServerResponse,
  status: number,
  code: ErrorCode,
  message: string,
  requestId: string,
  retryable = false
): void {
  sendJson(res, status, {
    code,
    message,
    error: message, // backward-compatibility for v0 clients
    requestId,
    retryable
  });
}

function verifyToken(expected: string | undefined, provided: unknown): boolean {
  if (!expected) return true;
  if (typeof provided !== "string" || !provided.trim()) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided.trim(), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        chunks.length = 0;
        reject(new Error("BODY_TOO_LARGE"));
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text.trim()) {
        reject(new Error("EMPTY_BODY"));
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error("INVALID_JSON"));
      }
    });

    req.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

function extractOverrides(req: IncomingMessage): RequestOverrides {
  const overrides: RequestOverrides = {};
  const rawProvider = req.headers["x-prmptd-provider"];
  const rawKey = req.headers["x-prmptd-api-key"];
  const rawModel = req.headers["x-prmptd-model"];

  if (typeof rawProvider === "string" && isProviderName(rawProvider.trim().toLowerCase())) {
    overrides.provider = rawProvider.trim().toLowerCase() as RequestOverrides["provider"];
  }
  if (typeof rawKey === "string" && rawKey.trim()) {
    overrides.apiKey = rawKey.trim();
  }
  if (typeof rawModel === "string" && rawModel.trim()) {
    overrides.model = rawModel.trim();
  }
  return overrides;
}

function detectDefaultProvider(config: DaemonConfig): ProviderName {
  if (config.policy.airGapped || config.providerPref === "local") return "local";
  if (config.providerPref !== "auto" && isProviderName(config.providerPref)) {
    const hasKey =
      (config.providerPref === "openai" && Boolean(config.openaiApiKey)) ||
      (config.providerPref === "gemini" && Boolean(config.geminiApiKey)) ||
      (config.providerPref === "anthropic" && Boolean(config.anthropicApiKey));
    return hasKey && isProviderAllowed(config, config.providerPref) ? config.providerPref : "local";
  }
  for (const p of config.fallbackOrder) {
    if (p === "local") break;
    if (!isProviderAllowed(config, p)) continue;
    if (
      (p === "openai" && config.openaiApiKey) ||
      (p === "gemini" && config.geminiApiKey) ||
      (p === "anthropic" && config.anthropicApiKey)
    ) {
      return p;
    }
  }
  return "local";
}

async function testProviderConnection(
  config: DaemonConfig,
  provider: SettingsProviderKey,
  overrideKey?: string,
  overrideModel?: string
): Promise<TestConnectionResponse> {
  const model = modelForProvider(config, provider, overrideModel);
  const startedAt = Date.now();

  if (!isProviderAllowed(config, provider)) {
    return {
      ok: false,
      provider,
      model,
      latencyMs: Date.now() - startedAt,
      message: config.policy.airGapped
        ? "Blocked by air-gapped policy."
        : `Provider "${provider}" is blocked by workspace policy.`
    };
  }

  const apiKey = overrideKey?.trim() || providerApiKey(config, provider);
  if (!apiKey) {
    return {
      ok: false,
      provider,
      model,
      latencyMs: Date.now() - startedAt,
      message: `No API key configured for ${provider}.`
    };
  }

  try {
    let res: Response;
    if (provider === "openai") {
      res = await fetch(`${config.openaiBaseUrl}/models`, {
        method: "GET",
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(10000)
      });
    } else if (provider === "gemini") {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}?key=${encodeURIComponent(apiKey)}`;
      res = await fetch(url, {
        method: "GET",
        signal: AbortSignal.timeout(10000)
      });
    } else {
      res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01"
        },
        body: JSON.stringify({
          model,
          max_tokens: 1,
          messages: [{ role: "user", content: "ping" }]
        }),
        signal: AbortSignal.timeout(10000)
      });
    }

    const latencyMs = Date.now() - startedAt;
    if (!res.ok) {
      return {
        ok: false,
        provider,
        model,
        latencyMs,
        message: `${provider} returned HTTP ${res.status}.`
      };
    }

    return {
      ok: true,
      provider,
      model,
      latencyMs,
      message: `Connected to ${provider} (${latencyMs}ms).`
    };
  } catch (err) {
    return {
      ok: false,
      provider,
      model,
      latencyMs: Date.now() - startedAt,
      message: `Connection failed: ${err instanceof Error ? err.message : String(err)}`
    };
  }
}

export function createDaemonServer(config: DaemonConfig = loadConfig()): http.Server {
  const baseline = captureEnvBaseline(config);
  const secretStore = loadSecretStore(config.secretsFile);
  applySecretStoreToConfig(config, secretStore, baseline);

  const runtime = createRewriteRuntime(config);
  const limiter = new RateLimiter(config.rateLimitMax, config.rateLimitWindowMs);
  const logger = createLogger({
    logFile: config.logFile,
    maxBytes: config.logMaxBytes,
    maxFiles: config.logMaxFiles
  });

  return http.createServer(async (req, res) => {
    const incomingReqId = req.headers["x-request-id"];
    const requestId =
      typeof incomingReqId === "string" && incomingReqId.trim()
        ? incomingReqId.trim().slice(0, 80)
        : crypto.randomUUID();
    res.setHeader("X-Request-Id", requestId);

    const origin = req.headers.origin;
    if (origin && !isAllowedOrigin(config, origin)) {
      logger.warn("forbidden_origin", { requestId, origin });
      sendError(res, 403, "FORBIDDEN_ORIGIN", "Origin is not permitted by daemon policy.", requestId);
      return;
    }

    applyCors(config, req, res);

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const urlPath = (req.url || "/").split("?")[0];
    const isLegacyHealth = urlPath === "/health";
    const isLegacyRewrite = urlPath === "/rewrite";

    if (req.method === "GET" && (urlPath === "/v1/health" || isLegacyHealth)) {
      if (isLegacyHealth) {
        res.setHeader("Deprecation", "true");
        res.setHeader("Link", '</v1/health>; rel="successor-version"');
      }
      const health: HealthResponse = {
        ok: true,
        service: "prmptd-daemon",
        version: PRMPTD_VERSION,
        apiVersion: PRMPTD_API_VERSION,
        host: config.host,
        port: config.port,
        defaultProvider: detectDefaultProvider(config),
        airGapped: config.policy.airGapped,
        authRequired: Boolean(config.authToken),
        fallbackOrder: config.fallbackOrder,
        cacheSize: runtime.cache.size,
        circuitStates: runtime.breaker.snapshot()
      };
      sendJson(res, 200, health);
      return;
    }

    if (req.method === "GET" && urlPath === "/v1/settings") {
      if (!verifyToken(config.authToken, req.headers["x-prmptd-token"])) {
        logger.warn("unauthorized", { requestId, urlPath });
        sendError(res, 401, "UNAUTHORIZED", "Missing or invalid X-Prmptd-Token header.", requestId);
        return;
      }
      const clientKey = req.socket.remoteAddress || "local";
      const limit = limiter.check(clientKey);
      if (!limit.allowed) {
        sendError(res, 429, "RATE_LIMITED", "Local rate limit exceeded.", requestId, true);
        return;
      }
      sendJson(res, 200, buildSettingsSnapshot(config, secretStore));
      return;
    }

    if (req.method === "POST" && urlPath === "/v1/settings") {
      if (!verifyToken(config.authToken, req.headers["x-prmptd-token"])) {
        logger.warn("unauthorized", { requestId, urlPath });
        sendError(res, 401, "UNAUTHORIZED", "Missing or invalid X-Prmptd-Token header.", requestId);
        return;
      }
      const clientKey = req.socket.remoteAddress || "local";
      const limit = limiter.check(clientKey);
      if (!limit.allowed) {
        sendError(res, 429, "RATE_LIMITED", "Local rate limit exceeded.", requestId, true);
        return;
      }

      let body: unknown;
      try {
        body = await readJsonBody(req, Math.min(config.maxBodyBytes, 32 * 1024));
      } catch {
        sendError(res, 400, "BAD_REQUEST", "Request body must be valid JSON.", requestId);
        return;
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        sendError(res, 400, "BAD_REQUEST", "Settings payload must be a JSON object.", requestId);
        return;
      }
      const obj = body as Record<string, unknown>;

      if (obj.preferredProvider !== undefined) {
        const pref = typeof obj.preferredProvider === "string" ? obj.preferredProvider.trim().toLowerCase() : "";
        if (pref === "auto" || isProviderName(pref)) {
          secretStore.preferredProvider = pref as "auto" | ProviderName;
        } else {
          sendError(res, 400, "BAD_REQUEST", "Invalid preferredProvider.", requestId);
          return;
        }
      }

      if (obj.provider !== undefined) {
        if (!isSettingsProviderKey(obj.provider)) {
          sendError(res, 400, "BAD_REQUEST", "provider must be openai, gemini, or anthropic.", requestId);
          return;
        }
        const entry = { ...(secretStore.providers[obj.provider] ?? {}) };
        if (obj.clearKey === true) {
          delete entry.apiKey;
        } else if (typeof obj.apiKey === "string" && obj.apiKey.trim()) {
          entry.apiKey = obj.apiKey.trim();
        }
        if (typeof obj.model === "string") {
          const trimmedModel = obj.model.trim().slice(0, 120);
          if (trimmedModel) {
            entry.model = trimmedModel;
          } else {
            delete entry.model;
          }
        }
        if (!entry.apiKey && !entry.model) {
          delete secretStore.providers[obj.provider];
        } else {
          secretStore.providers[obj.provider] = entry;
        }
      }

      try {
        saveSecretStore(config.secretsFile, secretStore);
        applySecretStoreToConfig(config, secretStore, baseline);
        logger.info("settings_updated", {
          requestId,
          preferredProvider: secretStore.preferredProvider ?? config.providerPref,
          provider: isSettingsProviderKey(obj.provider) ? obj.provider : undefined,
          cleared: obj.clearKey === true,
          keyUpdated: typeof obj.apiKey === "string" && Boolean(obj.apiKey.trim())
        });
        sendJson(res, 200, buildSettingsSnapshot(config, secretStore));
      } catch (err) {
        logger.error("settings_save_failed", { requestId, error: err instanceof Error ? err.message : String(err) });
        sendError(res, 500, "INTERNAL_ERROR", "Could not persist local settings file.", requestId);
      }
      return;
    }

    if (req.method === "POST" && urlPath === "/v1/settings/test") {
      if (!verifyToken(config.authToken, req.headers["x-prmptd-token"])) {
        logger.warn("unauthorized", { requestId, urlPath });
        sendError(res, 401, "UNAUTHORIZED", "Missing or invalid X-Prmptd-Token header.", requestId);
        return;
      }
      const clientKey = req.socket.remoteAddress || "local";
      const limit = limiter.check(clientKey);
      if (!limit.allowed) {
        sendError(res, 429, "RATE_LIMITED", "Local rate limit exceeded.", requestId, true);
        return;
      }

      let body: unknown;
      try {
        body = await readJsonBody(req, Math.min(config.maxBodyBytes, 32 * 1024));
      } catch {
        sendError(res, 400, "BAD_REQUEST", "Request body must be valid JSON.", requestId);
        return;
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        sendError(res, 400, "BAD_REQUEST", "Test payload must be a JSON object.", requestId);
        return;
      }
      const obj = body as Record<string, unknown>;
      if (!isSettingsProviderKey(obj.provider)) {
        sendError(res, 400, "BAD_REQUEST", "provider must be openai, gemini, or anthropic.", requestId);
        return;
      }

      const result = await testProviderConnection(
        config,
        obj.provider,
        typeof obj.apiKey === "string" ? obj.apiKey : undefined,
        typeof obj.model === "string" ? obj.model : undefined
      );
      logger.info("settings_test", {
        requestId,
        provider: obj.provider,
        ok: result.ok,
        latencyMs: result.latencyMs
      });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "POST" && (urlPath === "/v1/rewrite" || isLegacyRewrite)) {
      if (isLegacyRewrite) {
        res.setHeader("Deprecation", "true");
        res.setHeader("Link", '</v1/rewrite>; rel="successor-version"');
      }

      if (!verifyToken(config.authToken, req.headers["x-prmptd-token"])) {
        logger.warn("unauthorized", { requestId, urlPath });
        sendError(
          res,
          401,
          "UNAUTHORIZED",
          "Missing or invalid X-Prmptd-Token header.",
          requestId
        );
        return;
      }

      const clientKey = req.socket.remoteAddress || "local";
      const limit = limiter.check(clientKey);
      if (!limit.allowed) {
        logger.warn("rate_limited", { requestId, clientKey });
        res.setHeader("Retry-After", String(Math.ceil(limit.resetMs / 1000)));
        sendError(
          res,
          429,
          "RATE_LIMITED",
          "Local rate limit exceeded. Please retry shortly.",
          requestId,
          true
        );
        return;
      }

      let body: unknown;
      try {
        body = await readJsonBody(req, config.maxBodyBytes);
      } catch (err) {
        const message = err instanceof Error ? err.message : "";
        if (message === "BODY_TOO_LARGE") {
          sendError(
            res,
            413,
            "PAYLOAD_TOO_LARGE",
            `Request body exceeds ${config.maxBodyBytes} byte limit.`,
            requestId
          );
        } else {
          sendError(res, 400, "BAD_REQUEST", "Request body must be valid JSON.", requestId);
        }
        return;
      }

      const validated = validateRewriteRequest(body);
      if (!validated.ok) {
        sendError(res, 400, "BAD_REQUEST", validated.error, requestId);
        return;
      }

      const classification = classifyIntent(validated.value, config.providerPref);
      const policyDecision = evaluateTargetPolicy(
        config,
        validated.value,
        classification.resolvedTarget
      );
      if (!policyDecision.allowed) {
        logger.warn("policy_blocked", {
          requestId,
          target: validated.value.target,
          reason: policyDecision.reason
        });
        sendError(
          res,
          403,
          "POLICY_BLOCKED",
          policyDecision.reason || "Blocked by workspace policy.",
          requestId
        );
        return;
      }

      try {
        const overrides = extractOverrides(req);
        const result = await rewritePrompt(config, validated.value, overrides, runtime, requestId);
        logger.info("rewrite_ok", {
          requestId,
          target: result.meta.target,
          provider: result.meta.provider,
          model: result.meta.model,
          latencyMs: result.meta.latencyMs,
          cacheHit: result.meta.cacheHit,
          fallbackUsed: result.meta.fallbackUsed,
          humanized: result.meta.humanized,
          redactionsApplied: result.meta.redactionsApplied
        });
        sendJson(res, 200, result);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Rewrite failed.";
        logger.error("rewrite_failed", { requestId, error: message });
        sendError(res, 502, "PROVIDER_ERROR", message, requestId, true);
      }
      return;
    }

    sendError(res, 404, "NOT_FOUND", "Not found", requestId);
  });
}

const isMain =
  Boolean(process.argv[1]) &&
  typeof import.meta?.url === "string" &&
  import.meta.url.length > 0 &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const config = loadConfig();
  if (config.pidFile) {
    try {
      acquirePidLock(config.pidFile);
    } catch (err) {
      console.error(`[prmptd] ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
    const cleanup = (): void => releasePidLock(config.pidFile!);
    process.on("exit", cleanup);
    process.on("SIGINT", () => {
      cleanup();
      process.exit(0);
    });
    process.on("SIGTERM", () => {
      cleanup();
      process.exit(0);
    });
  }

  const server = createDaemonServer(config);
  server.listen(config.port, config.host, () => {
    const addr = server.address();
    const activePort = typeof addr === "object" && addr ? addr.port : config.port;
    console.log(
      `[prmptd] Daemon v${PRMPTD_VERSION} listening on http://${config.host}:${activePort} (defaultProvider=${detectDefaultProvider(
        config
      )}, airGapped=${config.policy.airGapped}, authRequired=${Boolean(config.authToken)})`
    );
  });
}
