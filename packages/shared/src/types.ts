export const PRMPTD_API_VERSION = "v1" as const;
export const PRMPTD_VERSION = "0.2.0" as const;
export const MAX_DRAFT_CHARS = 20_000;
export const MAX_NOTES_CHARS = 2_000;
export const MAX_SELECTION_CHARS = 8_000;

export type TargetProfile =
  | "web"
  | "gemini"
  | "copilot"
  | "codex"
  | "antigravity"
  | "claude";

export type TargetSelection = TargetProfile | "auto";
export type FramingMode = "auto" | "web" | "ai";
export type IntentKind = "qa" | "tutor" | "polish" | "coding";

export interface TargetProfileMeta {
  id: TargetProfile;
  label: string;
  group: "chat" | "editor" | "agent";
  description: string;
}

export const TARGET_PROFILES: readonly TargetProfileMeta[] = [
  {
    id: "web",
    label: "Web Chat",
    group: "chat",
    description: "Clarify audience, assumptions, and explicit output structure."
  },
  {
    id: "gemini",
    label: "Gemini",
    group: "chat",
    description: "Clarify audience, grounding/assumptions, and scannable output structure."
  },
  {
    id: "copilot",
    label: "Copilot",
    group: "editor",
    description: "Tight scope to active symbols/files; flag permanent rules for .github/copilot-instructions.md."
  },
  {
    id: "codex",
    label: "Codex",
    group: "agent",
    description: "Enforce file scope, non-goals, and exact verification commands; flag durable rules for AGENTS.md."
  },
  {
    id: "antigravity",
    label: "Antigravity",
    group: "agent",
    description: "Enforce explicit file scope, non-goals, and exact verification commands; flag durable rules for AGENTS.md."
  },
  {
    id: "claude",
    label: "Claude",
    group: "agent",
    description: "Clear reasoning, grounded assumptions, crisp structure; route durable conventions to CLAUDE.md."
  }
] as const;

export type ProviderName = "openai" | "gemini" | "anthropic" | "local";

export type ErrorCode =
  | "BAD_REQUEST"
  | "UNAUTHORIZED"
  | "FORBIDDEN_ORIGIN"
  | "POLICY_BLOCKED"
  | "RATE_LIMITED"
  | "PAYLOAD_TOO_LARGE"
  | "PROVIDER_ERROR"
  | "CIRCUIT_OPEN"
  | "NOT_FOUND"
  | "INTERNAL_ERROR";

export interface StructuredError {
  code: ErrorCode;
  message: string;
  requestId: string;
  retryable?: boolean;
}

export interface WorkspaceFileSnippet {
  path: string;
  snippet: string;
}

export interface WorkspaceContext {
  workspaceName?: string;
  activeFile?: string;
  languageId?: string;
  selection?: string;
  gitBranch?: string;
  modifiedFiles?: string[];
  packageScripts?: Record<string, string>;
  instructionFiles?: string[];
  workspaceFiles?: string[];
  relevantFiles?: WorkspaceFileSnippet[];
  notes?: string;
}

export interface RewriteRequest {
  draft: string;
  target?: TargetSelection;
  framing?: FramingMode;
  context?: WorkspaceContext;
  provider?: ProviderName;
  model?: string;
  humanize?: boolean;
  force?: boolean;
  lockedSpans?: string[];
  presetId?: string;
}

export type SuggestedEditTarget =
  | "draft"
  | "agents_md"
  | "copilot_instructions"
  | "claude_md"
  | "prompt_section";

export interface SuggestedEdit {
  target: SuggestedEditTarget;
  title: string;
  rationale: string;
  before?: string;
  after: string;
}

export interface ContradictionWarning {
  code: string;
  message: string;
  spans?: string[];
}

export interface TokenEstimate {
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd?: number;
}

export interface RewriteMeta {
  apiVersion: typeof PRMPTD_API_VERSION;
  requestId: string;
  target: TargetProfile;
  intent?: IntentKind;
  framing?: FramingMode;
  autoRouted?: boolean;
  provider: ProviderName;
  model: string;
  latencyMs: number;
  fallbackUsed: boolean;
  fallbackReason?: string;
  humanized: boolean;
  noOp?: boolean;
  cacheHit: boolean;
  redactionsApplied: number;
  tokenEstimate?: TokenEstimate;
}

export interface RewriteResponse {
  rewrittenPrompt: string;
  clarifyingQuestions: string[];
  instructionPatchNote?: string;
  suggestedEdits: SuggestedEdit[];
  warnings?: ContradictionWarning[];
  meta: RewriteMeta;
}

export interface HealthResponse {
  ok: boolean;
  service: string;
  version: string;
  apiVersion: typeof PRMPTD_API_VERSION;
  host: string;
  port: number;
  defaultProvider: ProviderName;
  airGapped: boolean;
  authRequired: boolean;
  fallbackOrder: ProviderName[];
  cacheSize?: number;
  circuitStates?: Record<string, "closed" | "open" | "half_open">;
}

export interface WorkspacePreset {
  id: string;
  name: string;
  target: TargetSelection;
  framing?: FramingMode;
  humanize: boolean;
  notes?: string;
  lockedSpans?: string[];
}

export interface ManagedPolicy {
  daemonUrl?: string;
  authToken?: string;
  lockedTargets?: TargetProfile[];
  defaultTarget?: TargetProfile;
  forceHumanize?: boolean;
  disablePresets?: boolean;
}

export type SettingsProviderKey = "openai" | "gemini" | "anthropic";

export interface ProviderKeyStatus {
  configured: boolean;
  source: "env" | "store" | "none";
  masked?: string;
  model: string;
}

export interface DaemonSettingsResponse {
  preferredProvider: "auto" | ProviderName;
  storagePath: string;
  providers: Record<SettingsProviderKey, ProviderKeyStatus>;
}

export interface UpdateSettingsRequest {
  preferredProvider?: "auto" | ProviderName;
  provider?: SettingsProviderKey;
  apiKey?: string;
  model?: string;
  clearKey?: boolean;
}

export interface TestConnectionRequest {
  provider: SettingsProviderKey;
  apiKey?: string;
  model?: string;
}

export interface TestConnectionResponse {
  ok: boolean;
  provider: SettingsProviderKey;
  model: string;
  latencyMs: number;
  message: string;
}
