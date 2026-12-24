# prmptd

Local-first monorepo for rewriting and scoping AI prompts across web chats and VS Code agent workflows (`auto`, `web`, `gemini`, `claude`, `copilot`, `codex`, `antigravity`).

## Highlights

- **Single auto-routed flow**: Deterministic intent classification (`qa`, `tutor`, `polish`, `coding`) with an expandable in-input **Mode pill** (`Auto`, `Web`, `AI`, plus `Humanize`) on both Chrome/Brave and VS Code.
- **Optional uncluttered context drawer**: Holds workspace context notes, `Locked spans`, reusable `Presets`, `Diff` view, and redacted `Diag` export.
- **Zero-key deterministic fallback**: Works immediately without any LLM API key and supports air-gapped repos.
- **Daemon-backed BYOK Settings**: Save API keys directly to the local daemon (`0600` file outside git) or hold them **Session-only** in memory—never in `chrome.storage` or `Diag` exports.

## Quick Setup

Requires Node.js `>= 20`. On Windows PowerShell where `.ps1` shims are blocked, use `npm.cmd`.

```bash
npm run setup
npm run dev:daemon
```

## Browser Setup (Chrome / Brave)

1. Open `chrome://extensions` or `brave://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `packages/chrome-ext/dist`.
4. Open the **prmptd** side panel; click the mode pill inside the input to switch `Auto` / `Web` / `AI` or toggle `Humanize`, click **Options** for context/locked spans/presets/diagnostics, or click **Settings** for BYOK keys.

## VS Code Setup

1. Open `packages/vscode-ext` in VS Code and press `F5` to launch an Extension Development Host (or package with `vsce`).
2. Open the **prmptd** Activity Bar view, click the in-input mode pill (`Auto` / `Web` / `AI` + `Humanize`), toggle **Options & Context** to opt in/out of workspace/git context hydration (auto-detects `AGENTS.md`, `CLAUDE.md`, and `.github/copilot-instructions.md`), or press `Ctrl+Alt+P` (`Cmd+Alt+P` on macOS).
3. Optional: run `prmptd: Set API Key (SecretStorage)` or `prmptd: Set Local Daemon Auth Token (SecretStorage)`.

## Daemon Auth & Origin Hardening

Configure in `.env` (or OS environment):

- `PRMPTD_AUTH_TOKEN` — Require `X-Prmptd-Token` (timing-safe check) on `/v1/rewrite` and `/v1/settings*`.
- `PRMPTD_ALLOWED_EXTENSION_IDS` — Comma-separated Chrome/Brave extension IDs permitted to call the daemon.
- `PRMPTD_ALLOWED_ORIGINS` — Explicit CORS/origin allowlist override.
- `PRMPTD_AIR_GAPPED=true` — Force local deterministic fallback and disable outbound LLM calls.
- `PRMPTD_REDACT_BEFORE_LLM=true` — Redact secrets/PII before outbound calls (enabled by default).
- `PRMPTD_PID_FILE` — Optional lockfile preventing duplicate `EADDRINUSE` instances.

See `.env.example` and `.prmptd.policy.json` support in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/SUPERVISOR.md](docs/SUPERVISOR.md).

## Troubleshooting

| Issue | Fix |
| --- | --- |
| Side panel shows **offline** | Start the daemon with `npm run dev:daemon` and confirm `http://127.0.0.1:4318/v1/health` returns `{ "ok": true }`. |
| `EADDRINUSE: 127.0.0.1:4318` | Another daemon is already listening on `4318`. Stop it or run with `PRMPTD_PORT=4319`. |
| `401 UNAUTHORIZED` | `PRMPTD_AUTH_TOKEN` is set on the daemon; configure the matching token via VS Code `SecretStorage` or Chrome `storage.managed`. |
| `403 FORBIDDEN_ORIGIN` | Add your extension ID to `PRMPTD_ALLOWED_EXTENSION_IDS` or update `PRMPTD_ALLOWED_ORIGINS`. |
| PowerShell `npm.ps1 cannot be loaded` | Run `npm.cmd` instead of `npm`. |

## Scripts

- `npm run build` / `npm run typecheck` — Build and typecheck all 4 packages
- `npm test` — Unit & security integration tests
- `npm run eval` — Golden prompt evals (`packages/daemon/eval/fixtures.json`)
- `npm run audit:release` — Manifest permissions, bundle size budgets, and secret scan
- `npm run verify:release` — Single check running `build`, `typecheck`, `test`, `eval`, and `audit:release`
- `npm run sbom` — CycloneDX SBOM (`dist/sbom.cdx.json`)
- `npm run smoke` — End-to-end loopback smoke test
- `npm run ci` — Run all gates sequentially

## Documentation

- [Architecture & ADRs](docs/ARCHITECTURE.md)
- [Threat Model](docs/THREAT_MODEL.md)
- [OS Supervisor Setup](docs/SUPERVISOR.md)
- [Security Policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)

## License

[MIT](LICENSE)
