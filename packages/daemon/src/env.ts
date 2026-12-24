import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isProviderName, isTargetProfile, type ProviderName, type TargetProfile } from "@prmptd/shared";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

function parseEnvFile(content: string): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key) entries[key] = value;
  }
  return entries;
}

function splitList(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === "") return fallback;
  return /^(?:1|true|yes|on)$/i.test(raw.trim());
}

function parsePositiveInt(raw: string | undefined, fallback: number, min = 0): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const num = Number(raw);
  return Number.isInteger(num) && num >= min ? num : fallback;
}

function getModuleDir(): string {
  if (typeof import.meta?.url === "string" && import.meta.url.length > 0) {
    return path.dirname(fileURLToPath(import.meta.url));
  }
  return process.cwd();
}

export function loadDotEnv(): void {
  const moduleDir = getModuleDir();
  const candidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(moduleDir, "../../../.env")
  ];

  const seen = new Set<string>();
  for (const filePath of candidates) {
    if (seen.has(filePath) || !fs.existsSync(filePath)) continue;
    seen.add(filePath);
    try {
      const content = fs.readFileSync(filePath, "utf8");
      const parsed = parseEnvFile(content);
      for (const [key, value] of Object.entries(parsed)) {
        if (process.env[key] === undefined) {
          process.env[key] = value;
        }
      }
    } catch {
      // Ignore unreadable optional .env file
    }
  }
}

interface WorkspacePolicyFile {
  airGapped?: boolean;
  allowedProviders?: string[];
  blockedProviders?: string[];
  blockedTargets?: string[];
  redactBeforeLlm?: boolean;
}

function loadWorkspacePolicyFile(): WorkspacePolicyFile {
  const moduleDir = getModuleDir();
  const candidates = [
    path.resolve(process.cwd(), ".prmptd.policy.json"),
    path.resolve(moduleDir, "../../../.prmptd.policy.json")
  ];
  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as WorkspacePolicyFile;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      console.warn(`[prmptd] Ignoring invalid policy file: ${filePath}`);
    }
  }
  return {};
}

function defaultSecretsFilePath(): string {
  if (process.platform === "win32") {
    const appData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(appData, "prmptd", "secrets.json");
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(xdg, "prmptd", "secrets.json");
}

export interface DaemonPolicy {
  airGapped: boolean;
  allowedProviders: ProviderName[];
  blockedProviders: ProviderName[];
  blockedTargets: TargetProfile[];
  redactBeforeLlm: boolean;
}

export interface DaemonConfig {
  host: string;
  port: number;
  providerPref: string;
  openaiApiKey?: string;
  openaiModel: string;
  openaiBaseUrl: string;
  geminiApiKey?: string;
  geminiModel: string;
  anthropicApiKey?: string;
  anthropicModel: string;
  authToken?: string;
  allowedOrigins: string[];
  allowedExtensionIds: string[];
  maxBodyBytes: number;
  rateLimitMax: number;
  rateLimitWindowMs: number;
  providerTimeoutMs: number;
  providerMaxRetries: number;
  fallbackOrder: ProviderName[];
  cacheMaxEntries: number;
  cacheTtlMs: number;
  logFile?: string;
  logMaxBytes: number;
  logMaxFiles: number;
  pidFile?: string;
  secretsFile: string;
  policy: DaemonPolicy;
}

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.trim().toLowerCase());
}

export function loadConfig(): DaemonConfig {
  loadDotEnv();
  const filePolicy = loadWorkspacePolicyFile();

  const rawHost = (process.env.PRMPTD_HOST || "127.0.0.1").trim();
  const host = isLoopbackHost(rawHost) ? rawHost : "127.0.0.1";
  if (host !== rawHost) {
    console.warn(`[prmptd] Refusing non-loopback host "${rawHost}"; binding to 127.0.0.1 instead.`);
  }

  const rawPort = Number(process.env.PRMPTD_PORT ?? "4318");
  const port = Number.isInteger(rawPort) && rawPort >= 0 && rawPort <= 65535 ? rawPort : 4318;

  const fallbackOrderRaw = splitList(process.env.PRMPTD_FALLBACK_ORDER || "openai,gemini,anthropic,local")
    .map((p) => p.toLowerCase())
    .filter(isProviderName);
  const fallbackOrder: ProviderName[] =
    fallbackOrderRaw.length > 0 ? fallbackOrderRaw : ["openai", "gemini", "anthropic", "local"];
  if (!fallbackOrder.includes("local")) fallbackOrder.push("local");

  const allowedProviders = [
    ...splitList(process.env.PRMPTD_ALLOWED_PROVIDERS).map((s) => s.toLowerCase()),
    ...(filePolicy.allowedProviders ?? []).map((s) => s.toLowerCase())
  ].filter(isProviderName);

  const blockedProviders = [
    ...splitList(process.env.PRMPTD_BLOCKED_PROVIDERS).map((s) => s.toLowerCase()),
    ...(filePolicy.blockedProviders ?? []).map((s) => s.toLowerCase())
  ].filter(isProviderName);

  const blockedTargets = [
    ...splitList(process.env.PRMPTD_BLOCKED_TARGETS).map((s) => s.toLowerCase()),
    ...(filePolicy.blockedTargets ?? []).map((s) => s.toLowerCase())
  ].filter(isTargetProfile);

  return {
    host,
    port,
    providerPref: (process.env.PRMPTD_PROVIDER || "auto").trim().toLowerCase(),
    openaiApiKey: process.env.OPENAI_API_KEY?.trim() || undefined,
    openaiModel: process.env.OPENAI_MODEL?.trim() || "gpt-4.1-mini",
    openaiBaseUrl: (process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/+$/, ""),
    geminiApiKey: process.env.GEMINI_API_KEY?.trim() || undefined,
    geminiModel: process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash",
    anthropicApiKey: process.env.ANTHROPIC_API_KEY?.trim() || undefined,
    anthropicModel: process.env.ANTHROPIC_MODEL?.trim() || "claude-3-5-haiku-latest",
    authToken: process.env.PRMPTD_AUTH_TOKEN?.trim() || undefined,
    allowedOrigins: splitList(process.env.PRMPTD_ALLOWED_ORIGINS),
    allowedExtensionIds: splitList(process.env.PRMPTD_ALLOWED_EXTENSION_IDS),
    maxBodyBytes: parsePositiveInt(process.env.PRMPTD_MAX_BODY_BYTES, 256 * 1024, 1024),
    rateLimitMax: parsePositiveInt(process.env.PRMPTD_RATE_LIMIT_MAX, 60, 1),
    rateLimitWindowMs: parsePositiveInt(process.env.PRMPTD_RATE_LIMIT_WINDOW_MS, 60_000, 1000),
    providerTimeoutMs: parsePositiveInt(process.env.PRMPTD_PROVIDER_TIMEOUT_MS, 30_000, 1000),
    providerMaxRetries: parsePositiveInt(process.env.PRMPTD_PROVIDER_MAX_RETRIES, 2, 0),
    fallbackOrder,
    cacheMaxEntries: parsePositiveInt(process.env.PRMPTD_CACHE_MAX_ENTRIES, 128, 0),
    cacheTtlMs: parsePositiveInt(process.env.PRMPTD_CACHE_TTL_MS, 10 * 60_000, 1000),
    logFile: process.env.PRMPTD_LOG_FILE?.trim() || undefined,
    logMaxBytes: parsePositiveInt(process.env.PRMPTD_LOG_MAX_BYTES, 2 * 1024 * 1024, 1024),
    logMaxFiles: parsePositiveInt(process.env.PRMPTD_LOG_MAX_FILES, 3, 1),
    pidFile: process.env.PRMPTD_PID_FILE?.trim() || undefined,
    secretsFile: process.env.PRMPTD_SECRETS_FILE?.trim() || defaultSecretsFilePath(),
    policy: {
      airGapped: parseBool(process.env.PRMPTD_AIR_GAPPED, Boolean(filePolicy.airGapped)),
      allowedProviders: Array.from(new Set(allowedProviders)),
      blockedProviders: Array.from(new Set(blockedProviders)),
      blockedTargets: Array.from(new Set(blockedTargets)),
      redactBeforeLlm: parseBool(
        process.env.PRMPTD_REDACT_BEFORE_LLM,
        filePolicy.redactBeforeLlm ?? true
      )
    }
  };
}
