# Security Policy

## Reporting a Vulnerability

Please **do not** open public GitHub issues for security vulnerabilities.
Instead, report privately via GitHub Security Advisories or email the maintainers with:

- Affected package (`shared`, `daemon`, `chrome-ext`, `vscode-ext`)
- Reproduction steps and impact assessment
- Any suggested remediation

We aim to acknowledge reports within 72 hours.

## Security Model Highlights

- **Loopback-only binding**: `packages/daemon` refuses non-loopback `PRMPTD_HOST` values and binds to `127.0.0.1` by default.
- **No keys in extension bundles or `chrome.storage`**: LLM API keys live in OS env / `.env`, VS Code `SecretStorage`, or the local daemon's restricted `0600` secrets file (`GET /v1/settings` returns masked status only). Chrome side-panel "Session-only" keys stay strictly in memory and are cleared when the panel closes.
- **Origin & token hardening**: Set `PRMPTD_AUTH_TOKEN` (requires `X-Prmptd-Token` with timing-safe comparison) and `PRMPTD_ALLOWED_EXTENSION_IDS` to lock `127.0.0.1:4318` to specific local clients.
- **Redaction by default**: `PRMPTD_REDACT_BEFORE_LLM` defaults to `true`. VS Code workspace instruction-file detection checks filenames only (`AGENTS.md`, `CLAUDE.md`, `.github/copilot-instructions.md`) and never reads secret files.
- **Diagnostics redaction**: `buildRedactedDiagnostics()` / `Diag` exports explicitly strip `settings`, `apiKey`, `sessionApiKey`, `authToken`, and credential patterns before copying.
- **Secret & PII redaction**: Outbound LLM requests and optional local JSON logs pass through `redactSecrets()` / `redactObject()` before leaving the process or hitting disk.
- **Zero telemetry**: `prmptd` never phones home or sends analytics externally.
- **Minimal browser permissions**: `packages/chrome-ext` requests only `["sidePanel", "storage"]` and loopback `host_permissions`.
