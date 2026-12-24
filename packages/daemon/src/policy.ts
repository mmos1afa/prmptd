import type { ProviderName, RewriteRequest, TargetProfile } from "@prmptd/shared";
import type { DaemonConfig } from "./env.js";

export interface PolicyDecision {
  allowed: boolean;
  reason?: string;
}

export function evaluateTargetPolicy(
  config: DaemonConfig,
  req: RewriteRequest,
  resolvedTarget?: TargetProfile
): PolicyDecision {
  const effective = resolvedTarget ?? (req.target && req.target !== "auto" ? req.target : undefined);
  if (effective && config.policy.blockedTargets.includes(effective)) {
    return {
      allowed: false,
      reason: `Target "${effective}" is disabled by local workspace policy.`
    };
  }
  return { allowed: true };
}

export function isProviderAllowed(config: DaemonConfig, provider: ProviderName): boolean {
  if (provider === "local") return true;
  if (config.policy.airGapped) return false;
  if (config.policy.blockedProviders.includes(provider)) return false;
  if (
    config.policy.allowedProviders.length > 0 &&
    !config.policy.allowedProviders.includes(provider)
  ) {
    return false;
  }
  return true;
}
