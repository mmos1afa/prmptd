import fs from "node:fs";
import path from "node:path";
import type {
  DaemonSettingsResponse,
  ProviderKeyStatus,
  ProviderName,
  SettingsProviderKey
} from "@prmptd/shared";
import type { DaemonConfig } from "./env.js";

export interface StoredProviderEntry {
  apiKey?: string;
  model?: string;
}

export interface SecretStoreData {
  preferredProvider?: "auto" | ProviderName;
  providers: Partial<Record<SettingsProviderKey, StoredProviderEntry>>;
}

export const SETTINGS_PROVIDERS: readonly SettingsProviderKey[] = [
  "openai",
  "gemini",
  "anthropic"
] as const;

export function isSettingsProviderKey(value: unknown): value is SettingsProviderKey {
  return value === "openai" || value === "gemini" || value === "anthropic";
}

export function maskSecret(secret?: string): string | undefined {
  if (!secret || !secret.trim()) return undefined;
  const trimmed = secret.trim();
  const tail = trimmed.slice(-4);
  if (trimmed.length <= 8) return "••••";
  const prefixMatch = trimmed.match(/^(sk-proj-|sk-ant-|sk-|AIza)/);
  const prefix = prefixMatch ? prefixMatch[1] : "";
  return prefix ? `${prefix}…${tail}` : `••••${tail}`;
}

export function loadSecretStore(filePath: string): SecretStoreData {
  try {
    if (!fs.existsSync(filePath)) {
      return { providers: {} };
    }
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<SecretStoreData>;
    return {
      preferredProvider: parsed.preferredProvider,
      providers:
        parsed.providers && typeof parsed.providers === "object" && !Array.isArray(parsed.providers)
          ? parsed.providers
          : {}
    };
  } catch {
    return { providers: {} };
  }
}

export function saveSecretStore(filePath: string, data: SecretStoreData): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  fs.writeFileSync(filePath, serialized, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // chmod is best-effort on Windows
  }
}

export interface EnvBaselineKeys {
  openaiApiKey?: string;
  geminiApiKey?: string;
  anthropicApiKey?: string;
  openaiModel: string;
  geminiModel: string;
  anthropicModel: string;
  providerPref: string;
}

export function captureEnvBaseline(config: DaemonConfig): EnvBaselineKeys {
  return {
    openaiApiKey: config.openaiApiKey,
    geminiApiKey: config.geminiApiKey,
    anthropicApiKey: config.anthropicApiKey,
    openaiModel: config.openaiModel,
    geminiModel: config.geminiModel,
    anthropicModel: config.anthropicModel,
    providerPref: config.providerPref
  };
}

export function applySecretStoreToConfig(
  config: DaemonConfig,
  store: SecretStoreData,
  baseline: EnvBaselineKeys
): void {
  config.providerPref = store.preferredProvider ?? baseline.providerPref;

  const oa = store.providers.openai;
  config.openaiApiKey = oa?.apiKey?.trim() || baseline.openaiApiKey;
  config.openaiModel = oa?.model?.trim() || baseline.openaiModel;

  const gm = store.providers.gemini;
  config.geminiApiKey = gm?.apiKey?.trim() || baseline.geminiApiKey;
  config.geminiModel = gm?.model?.trim() || baseline.geminiModel;

  const an = store.providers.anthropic;
  config.anthropicApiKey = an?.apiKey?.trim() || baseline.anthropicApiKey;
  config.anthropicModel = an?.model?.trim() || baseline.anthropicModel;
}

function statusForProvider(
  provider: SettingsProviderKey,
  config: DaemonConfig,
  store: SecretStoreData
): ProviderKeyStatus {
  const storedKey = store.providers[provider]?.apiKey?.trim();
  const activeKey =
    provider === "openai"
      ? config.openaiApiKey
      : provider === "gemini"
        ? config.geminiApiKey
        : config.anthropicApiKey;
  const model =
    provider === "openai"
      ? config.openaiModel
      : provider === "gemini"
        ? config.geminiModel
        : config.anthropicModel;

  if (storedKey) {
    return {
      configured: true,
      source: "store",
      masked: maskSecret(storedKey),
      model
    };
  }
  if (activeKey) {
    return {
      configured: true,
      source: "env",
      masked: maskSecret(activeKey),
      model
    };
  }
  return {
    configured: false,
    source: "none",
    model
  };
}

export function buildSettingsSnapshot(
  config: DaemonConfig,
  store: SecretStoreData
): DaemonSettingsResponse {
  const pref = config.providerPref;
  const preferredProvider: DaemonSettingsResponse["preferredProvider"] =
    pref === "openai" ||
    pref === "gemini" ||
    pref === "anthropic" ||
    pref === "local" ||
    pref === "auto"
      ? pref
      : "auto";

  return {
    preferredProvider,
    storagePath: config.secretsFile,
    providers: {
      openai: statusForProvider("openai", config, store),
      gemini: statusForProvider("gemini", config, store),
      anthropic: statusForProvider("anthropic", config, store)
    }
  };
}
