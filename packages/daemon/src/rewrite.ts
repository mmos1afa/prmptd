import crypto from "node:crypto";
import {
  PRMPTD_API_VERSION,
  detectContradictions,
  estimateCostUsd,
  estimateTokens,
  normalizeRewriteResponse,
  redactObject,
  redactSecrets,
  type ContradictionWarning,
  type ProviderName,
  type RewriteRequest,
  type RewriteResponse
} from "@prmptd/shared";
import type { DaemonConfig } from "./env.js";
import { isProviderAllowed } from "./policy.js";
import { buildRewritePrompts, classifyIntent } from "./profiles.js";
import {
  callAnthropic,
  callGemini,
  callOpenAI,
  modelForProvider,
  providerApiKey,
  runLocalFallback,
  type RequestOverrides
} from "./providers.js";
import { CircuitBreaker, LruCache, retryWithBackoff } from "./resilience.js";

function tryParseJson(candidate: string): unknown {
  try {
    return JSON.parse(candidate);
  } catch {
    // Retry after stripping trailing commas before closing braces/brackets
    const repaired = candidate.replace(/,\s*([}\]])/g, "$1");
    return JSON.parse(repaired);
  }
}

export function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  try {
    return tryParseJson(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return tryParseJson(candidate.slice(start, end + 1));
    }
    throw new Error("Provider response did not contain valid JSON.");
  }
}

export function checkMissingLockedSpans(
  rewrittenPrompt: string,
  lockedSpans?: string[]
): ContradictionWarning[] {
  if (!lockedSpans?.length) return [];
  const missing = lockedSpans.filter((span) => !rewrittenPrompt.includes(span));
  if (missing.length === 0) return [];
  return [
    {
      code: "LOCKED_SPAN_MISSING",
      message: `Locked span(s) not preserved verbatim by provider: ${missing.join(", ")}`,
      spans: missing
    }
  ];
}

function buildFallbackChain(
  config: DaemonConfig,
  req: RewriteRequest,
  overrides: RequestOverrides,
  resolvedTarget?: string
): Array<{ provider: ProviderName; apiKey?: string; model: string }> {
  const preferred = overrides.provider ?? req.provider;
  const envPref = config.providerPref !== "auto" ? (config.providerPref as ProviderName) : undefined;
  const targetHint: ProviderName | undefined =
    !preferred && !envPref && resolvedTarget === "claude" ? "anthropic" : undefined;
  const first = preferred ?? envPref ?? targetHint;

  const candidates: ProviderName[] = [];
  if (first === "local") {
    return [{ provider: "local", model: "prmptd-heuristic-v1" }];
  }
  if (first) candidates.push(first);
  for (const p of config.fallbackOrder) {
    if (!candidates.includes(p)) candidates.push(p);
  }

  const chain: Array<{ provider: ProviderName; apiKey?: string; model: string }> = [];
  for (const provider of candidates) {
    if (provider === "local") {
      chain.push({ provider: "local", model: "prmptd-heuristic-v1" });
      continue;
    }
    if (!isProviderAllowed(config, provider)) {
      continue;
    }
    const apiKey =
      overrides.apiKey && (!first || first === provider)
        ? overrides.apiKey
        : providerApiKey(config, provider);
    if (!apiKey) continue;
    chain.push({
      provider,
      apiKey,
      model: modelForProvider(config, provider, overrides.model ?? req.model)
    });
  }

  if (!chain.some((c) => c.provider === "local")) {
    chain.push({ provider: "local", model: "prmptd-heuristic-v1" });
  }
  return chain;
}

function redactRequest(req: RewriteRequest): { sanitized: RewriteRequest; count: number } {
  const draftRedacted = redactSecrets(req.draft);
  let count = draftRedacted.count;

  let context = req.context;
  if (context) {
    const ctxRedacted = redactObject(context);
    count += ctxRedacted.count;
    context = ctxRedacted.value;
  }

  return {
    sanitized: {
      ...req,
      draft: draftRedacted.text,
      ...(context ? { context } : {})
    },
    count
  };
}

export interface RewriteRuntime {
  breaker: CircuitBreaker;
  cache: LruCache<RewriteResponse>;
}

export function createRewriteRuntime(config: DaemonConfig): RewriteRuntime {
  return {
    breaker: new CircuitBreaker(3, 30_000),
    cache: new LruCache<RewriteResponse>(config.cacheMaxEntries, config.cacheTtlMs)
  };
}

export async function rewritePrompt(
  config: DaemonConfig,
  req: RewriteRequest,
  overrides: RequestOverrides = {},
  runtime?: RewriteRuntime,
  requestId: string = crypto.randomUUID()
): Promise<RewriteResponse> {
  const startedAt = Date.now();
  const warnings = detectContradictions(req.draft, req.context?.notes);
  const { sanitized: redactedReq, count: redactionsApplied } = config.policy.redactBeforeLlm
    ? redactRequest(req)
    : { sanitized: req, count: 0 };

  const classification = classifyIntent(redactedReq, overrides.provider ?? config.providerPref);

  if (warnings.some((w) => w.code === "UNCLEAR_INPUT") && !req.force) {
    return {
      rewrittenPrompt: req.draft,
      clarifyingQuestions: ["What task, topic, or question did you mean to ask?"],
      suggestedEdits: [],
      warnings,
      meta: {
        apiVersion: PRMPTD_API_VERSION,
        requestId,
        target: classification.resolvedTarget,
        intent: classification.intent,
        framing: classification.framing,
        autoRouted: classification.autoRouted,
        provider: "local",
        model: "prmptd-heuristic-v1",
        latencyMs: Date.now() - startedAt,
        fallbackUsed: false,
        humanized: Boolean(req.humanize),
        noOp: true,
        cacheHit: false,
        redactionsApplied,
        tokenEstimate: {
          inputTokens: estimateTokens(req.draft),
          outputTokens: 0,
          estimatedCostUsd: 0
        }
      }
    };
  }

  const cacheKey = LruCache.hashKey({
    apiVersion: PRMPTD_API_VERSION,
    draft: redactedReq.draft,
    target: classification.resolvedTarget,
    intent: classification.intent,
    framing: classification.framing,
    autoRouted: classification.autoRouted,
    humanize: Boolean(redactedReq.humanize),
    force: Boolean(redactedReq.force),
    lockedSpans: redactedReq.lockedSpans ?? [],
    context: redactedReq.context ?? null,
    provider: overrides.provider ?? redactedReq.provider ?? config.providerPref,
    model: overrides.model ?? redactedReq.model ?? null,
    airGapped: config.policy.airGapped
  });

  const cached = runtime?.cache.get(cacheKey);
  if (cached) {
    return {
      ...cached,
      meta: {
        ...cached.meta,
        requestId,
        latencyMs: Date.now() - startedAt,
        cacheHit: true
      }
    };
  }

  const chain = buildFallbackChain(config, redactedReq, overrides, classification.resolvedTarget);
  const reasons: string[] = [];
  if (config.policy.airGapped) {
    reasons.push("air_gapped_policy");
  }

  let response: RewriteResponse | undefined;

  for (const candidate of chain) {
    if (candidate.provider === "local") {
      const localRes = runLocalFallback(redactedReq, {
        requestId,
        latencyMs: Date.now() - startedAt,
        fallbackReason:
          reasons.length > 0
            ? reasons.join("; ")
            : config.providerPref === "local" || req.provider === "local" || overrides.provider === "local"
              ? undefined
              : "no_provider_api_key",
        redactionsApplied,
        warnings,
        classification
      });
      response = localRes;
      break;
    }

    if (runtime && !runtime.breaker.canAttempt(candidate.provider)) {
      reasons.push(`${candidate.provider}:circuit_open`);
      continue;
    }

    try {
      const prompts = buildRewritePrompts(
        redactedReq,
        warnings.map((w) => w.message),
        classification
      );
      const rawText = await retryWithBackoff(
        () => {
          if (candidate.provider === "openai") {
            return callOpenAI(
              config,
              candidate.apiKey!,
              candidate.model,
              prompts,
              config.providerTimeoutMs
            );
          }
          if (candidate.provider === "gemini") {
            return callGemini(candidate.apiKey!, candidate.model, prompts, config.providerTimeoutMs);
          }
          return callAnthropic(
            candidate.apiKey!,
            candidate.model,
            prompts,
            config.providerTimeoutMs
          );
        },
        { maxRetries: config.providerMaxRetries }
      );

      const parsed = extractJsonObject(rawText);
      const inputTokens = estimateTokens(`${prompts.system}\n${prompts.user}`);
      const outputTokens = estimateTokens(rawText);

      const normalized = normalizeRewriteResponse(parsed, {
        apiVersion: PRMPTD_API_VERSION,
        requestId,
        target: classification.resolvedTarget,
        intent: classification.intent,
        framing: classification.framing,
        autoRouted: classification.autoRouted,
        provider: candidate.provider,
        model: candidate.model,
        latencyMs: Date.now() - startedAt,
        fallbackUsed: reasons.length > 0,
        ...(reasons.length > 0 ? { fallbackReason: reasons.join("; ") } : {}),
        humanized: Boolean(req.humanize),
        cacheHit: false,
        redactionsApplied,
        tokenEstimate: {
          inputTokens,
          outputTokens,
          estimatedCostUsd: estimateCostUsd(candidate.provider, inputTokens, outputTokens)
        }
      });

      if (!normalized.rewrittenPrompt) {
        throw new Error("Provider returned an empty rewrittenPrompt.");
      }

      const missingLockedWarnings = checkMissingLockedSpans(
        normalized.rewrittenPrompt,
        redactedReq.lockedSpans
      );
      const combinedWarnings = [...(normalized.warnings ?? []), ...warnings, ...missingLockedWarnings];
      if (combinedWarnings.length > 0) {
        normalized.warnings = combinedWarnings;
      }

      runtime?.breaker.recordSuccess(candidate.provider);
      response = normalized;
      break;
    } catch (err) {
      runtime?.breaker.recordFailure(candidate.provider);
      const detail = err instanceof Error ? err.message : String(err);
      reasons.push(`${candidate.provider}:${detail.slice(0, 80)}`);
    }
  }

  const finalResponse =
    response ??
    runLocalFallback(redactedReq, {
      requestId,
      latencyMs: Date.now() - startedAt,
      fallbackReason: reasons.join("; ") || "fallback_exhausted",
      redactionsApplied,
      warnings,
      classification
    });

  runtime?.cache.set(cacheKey, finalResponse);
  return finalResponse;
}
