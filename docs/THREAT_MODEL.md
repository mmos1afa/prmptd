# Threat Model

## Assets Protected

1. User prompt drafts and workspace context (active files, git state, scripts).
2. LLM provider API keys (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`).
3. Local daemon auth token (`PRMPTD_AUTH_TOKEN` / `X-Prmptd-Token`).
4. Target repository integrity (preventing accidental prompt injection or broad agent edits).

## Trust Boundaries

```mermaid
flowchart LR
  subgraph Local["Local Machine (Trusted Loopback)"]
    Chrome["Chrome Side Panel"]
    VSCode["VS Code Extension"]
    MCP["MCP Stdio Wrapper"]
    Daemon["prmptd-daemon (127.0.0.1:4318)"]
    Logs["Opt-in Rotating JSON Logs"]
  end
  LLM["External LLM API (Optional BYOK)"]

  Chrome -->|"POST /v1/rewrite (Origin + X-Prmptd-Token)"| Daemon
  VSCode -->|"POST /v1/rewrite (SecretStorage headers)"| Daemon
  MCP -->|"POST /v1/rewrite (stdio -> HTTP)"| Daemon
  Daemon -->|"Redacted JSON log"| Logs
  Daemon -->|"Redacted + delimited payload"| LLM
```

## Key Threats & Mitigations

| Threat | Mitigation |
| --- | --- |
| Arbitrary local websites calling `127.0.0.1:4318` | Strict `Origin` allowlist + optional `PRMPTD_ALLOWED_EXTENSION_IDS` + optional timing-safe `X-Prmptd-Token`. |
| API keys leaking into extension bundles or browser storage | Chrome Settings writes keys directly to the local daemon's `0600` store (or holds them strictly in memory when Session-only is enabled); `GET /v1/settings` returns masked status only; `Diag` exports strip `settings`/keys/tokens; `scripts/audit.mjs` scans bundles in CI. |
| Credentials/PII sent to external LLMs or written to logs | `redactSecrets()` and `redactObject()` scrub keys, bearer tokens, credentialed/internal URLs, emails, and SSNs before outbound calls and logs. |
| Prompt injection inside draft or repo context | Untrusted inputs are wrapped in `<untrusted_draft>` / `<untrusted_context>` delimiters with explicit system isolation instructions. |
| Malicious/buggy local client DoS | Max body size (`PRMPTD_MAX_BODY_BYTES`), sliding-window rate limiter, per-provider timeouts, and circuit breakers. |
| Sensitive repos sending prompts to external models | `PRMPTD_AIR_GAPPED=true` or `.prmptd.policy.json` (`blockedTargets`, `allowedProviders`, `blockedProviders`). |
| Brittle browser DOM attacks or auto-send accidents | Chrome extension uses only `sidePanel` + `storage` permissions and never auto-submits or injects into third-party chat DOMs. |
