# Architecture & ADRs

## Overview

```mermaid
flowchart TD
  Shared["@prmptd/shared (Types, Validation, Redaction, Guardrails, PrmptdClient SDK)"]
  Daemon["@prmptd/daemon (HTTP /v1/*, MCP stdio, Policy, Cache, Circuit Breaker, Fallback)"]
  Chrome["@prmptd/chrome-ext (MV3 Side Panel + Managed Policy)"]
  VSCode["@prmptd/vscode-ext (Activity Bar + Shortcut + SecretStorage + Diff)"]

  Chrome --> Shared
  VSCode --> Shared
  Daemon --> Shared
  Chrome -->|"127.0.0.1:4318/v1/rewrite"| Daemon
  VSCode -->|"127.0.0.1:4318/v1/rewrite"| Daemon
```

## Key ADRs

### ADR-001: Local-First Daemon with Deterministic Zero-Key Fallback
- **Decision**: Route all clients through a loopback HTTP daemon (`127.0.0.1:4318`) with a zero-key deterministic local rewriter fallback.
- **Why**: Works immediately out of the box, supports air-gapped environments, and provides deterministic CI/eval regression testing.

### ADR-002: BYOK Secret Boundary
- **Decision**: Never bundle or persist LLM API keys in Chrome storage or extension builds. Keys reside in OS env / `.env` or VS Code `SecretStorage` and are only forwarded to loopback hosts (`127.0.0.1`, `localhost`, `::1`).
- **Why**: Eliminates native keychain build fragility across OSes while keeping credentials out of browser storage and build artifacts.

### ADR-003: Versioned API (`/v1/*`) with Backward-Compatible Legacy Paths
- **Decision**: Serve `/v1/health` and `/v1/rewrite` as the canonical API while keeping `/health` and `/rewrite` active with `Deprecation: true` and `Link` headers.
- **Why**: Enables non-breaking evolution of contracts, MCP tooling, and enterprise clients.
