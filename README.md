<p align="left">
  <img src="assets/logo-256.png" alt="prmptd logo" width="72" height="72" />
</p>

# prmptd

> **Fully vibecoded.**
>
> **Copyright © 2026 `mmos1afa`. All rights reserved.** Only the repository owner edits and maintains this repository — external pull requests are not accepted. Users should download ready-to-run artifacts from **[GitHub Releases](https://github.com/mmos1afa/prmptd/releases)**.

Local-first prompt rewriting and scoping tool for web chats and VS Code agent workflows (`auto`, `web`, `gemini`, `claude`, `copilot`, `codex`, `antigravity`).

## Highlights

- **Single auto-routed flow**: Deterministic intent classification (`qa`, `tutor`, `polish`, `coding`) with an expandable in-input **Mode pill** (`Auto`, `Chat`, `Adv`), an iOS-style **Humanize** switch, and synced **Auto / Light / Dark** theming.
- **In-page composer pill (Chrome / Brave)**: Works directly inside ChatGPT, Claude, and Gemini with selection-only rewrite, inline `Undo`, standalone dismissible **Warnings** (contradictions & garbled input), an expandable side-by-side **Diff** overlay (`×` to retract), and smart `"Looks solid"` no-op toast.
- **Zero-key deterministic fallback**: Works immediately without any LLM API key and supports air-gapped repos.
- **Daemon-backed BYOK Settings**: Store API keys locally on the daemon (`0600` file outside git) or keep them **Session-only** in memory — never in `chrome.storage` or `Diag` exports.

## Download & Setup (from Releases)

Grab the latest `.zip` files from **[GitHub Releases](https://github.com/mmos1afa/prmptd/releases)**. Requires Node.js `>= 20` for the local daemon.

### 1. Local Daemon (`prmptd-daemon-v0.2.0.zip`)

1. Unzip `prmptd-daemon-v0.2.0.zip` into a folder.
2. *(Optional)* Copy `.env.example` to `.env` if you want to configure API keys, auth tokens, or origin allowlists.
3. Run the daemon (no `npm install` needed):

```bash
node server.mjs
```

The daemon binds strictly to `http://127.0.0.1:4318`. An optional MCP stdio wrapper (`mcp.mjs`) is included in the same archive.

### 2. Chrome / Brave Extension (`prmptd-chrome-ext-v0.2.0.zip`)

1. Unzip `prmptd-chrome-ext-v0.2.0.zip` into a permanent folder.
2. Open `chrome://extensions` or `brave://extensions`.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the unzipped folder.
5. Refresh any open ChatGPT, Claude, or Gemini tab to see the in-page composer pill, or open the **prmptd** side panel for full options and **Settings** (BYOK keys).

### 3. VS Code Extension (`prmptd-0.2.0.vsix`)

1. Download `prmptd-0.2.0.vsix` from **[GitHub Releases](https://github.com/mmos1afa/prmptd/releases)** and install it:

```bash
code --install-extension prmptd-0.2.0.vsix
```

2. Open the **prmptd** Activity Bar view — the local loopback daemon **auto-starts inside VS Code automatically** (no terminal commands required).
3. Click **Set Key** in the sidebar top bar to save your LLM API key securely in **VS Code `SecretStorage`**, then start improving prompts right away (`Ctrl+Alt+P` / `Cmd+Alt+P` on macOS, or the **Improve** / sparkle button).
4. Optional: open **Options & Context** to choose your preferred provider (`Auto` / `OpenAI` / `Gemini` / `Anthropic` / `Local fallback`), clear your saved key, or toggle workspace/git context hydration (auto-detects `AGENTS.md`, `CLAUDE.md`, and `.github/copilot-instructions.md`).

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
| Pill or side panel shows **offline** | Start the daemon with `node server.mjs` and confirm `http://127.0.0.1:4318/v1/health` returns `{ "ok": true }`. |
| `EADDRINUSE: 127.0.0.1:4318` | Another daemon is already listening on `4318`. Stop it or run with `PRMPTD_PORT=4319`. |
| `401 UNAUTHORIZED` | `PRMPTD_AUTH_TOKEN` is set on the daemon; configure the matching token via VS Code `SecretStorage` or Chrome `storage.managed`. |
| `403 FORBIDDEN_ORIGIN` | Add your extension ID to `PRMPTD_ALLOWED_EXTENSION_IDS` or update `PRMPTD_ALLOWED_ORIGINS`. |
| PowerShell `npm.ps1 cannot be loaded` | Run `npm.cmd` instead of `npm`. |

## Documentation

- [Architecture & ADRs](docs/ARCHITECTURE.md)
- [Threat Model](docs/THREAT_MODEL.md)
- [OS Supervisor Setup](docs/SUPERVISOR.md)
- [Security Policy](SECURITY.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)

## License & Ownership

**Copyright © 2026 `mmos1afa`. All rights reserved.** See [LICENSE](LICENSE).

Only the owner may edit this repository. You may download official release artifacts from [GitHub Releases](https://github.com/mmos1afa/prmptd/releases) for personal local use; copying, modifying, redistributing, or commercial use is not permitted without written permission.
