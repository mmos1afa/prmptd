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

Grab the latest builds from **[prmptd v0.2.0](https://github.com/mmos1afa/prmptd/releases/tag/v0.2.0)**:

| Download | For | Requirements |
| --- | --- | --- |
| [`prmptd-0.2.0.vsix`](https://github.com/mmos1afa/prmptd/releases/download/v0.2.0/prmptd-0.2.0.vsix) | **VS Code extension** (50/50 split sidebar + pinned Status Bar pill + embedded daemon) | VS Code `>= 1.90` (no Node.js or terminal needed) |
| [`prmptd-chrome-ext-v0.2.0.zip`](https://github.com/mmos1afa/prmptd/releases/download/v0.2.0/prmptd-chrome-ext-v0.2.0.zip) | **Chrome / Brave extension** (in-page composer pill + side panel) | Running local daemon (VS Code's embedded daemon or standalone) |
| [`prmptd-daemon-v0.2.0.zip`](https://github.com/mmos1afa/prmptd/releases/download/v0.2.0/prmptd-daemon-v0.2.0.zip) | **Standalone local daemon** + MCP wrapper (`mcp.mjs`) | Node.js `>= 20` (no `npm install` needed) |

### 1. VS Code Extension (`prmptd-0.2.0.vsix`)

1. Download [`prmptd-0.2.0.vsix`](https://github.com/mmos1afa/prmptd/releases/download/v0.2.0/prmptd-0.2.0.vsix).
2. Install it in VS Code:
   - **UI:** Open Extensions (`Ctrl+Shift+X` / `Cmd+Shift+X`) → click **`···`** → **Install from VSIX…** → pick `prmptd-0.2.0.vsix`.
   - **CLI:**
     ```bash
     code --install-extension prmptd-0.2.0.vsix
     ```
3. Reload VS Code if prompted. The local loopback daemon **auto-starts automatically** on `127.0.0.1:4318`.
4. Open the **prmptd** icon in the Activity Bar (50/50 **Draft** / **Output** split with native `Ctrl+Z` across **Pull** and **Clear**), or use the pinned bottom-right Status Bar controls:
   - **`Auto`** → Quick Menu (`Ctrl+Alt+M` / `Cmd+Alt+M`) to switch `Auto / Chat / Adv`, toggle **Humanize**, or set your API key.
   - **`Improve`** → Scopes selection or clipboard (`Ctrl+Alt+P` / `Cmd+Alt+P`), copies the result, and opens a side-by-side diff.
5. *(Optional)* Click **Set key** in the top bar to save an OpenAI, Gemini, or Anthropic API key securely in **VS Code `SecretStorage`** (or leave it unset for the free local fallback). Open **Options** to pick a provider, clear your key, see the indexed open folder summary (always on — secrets, binaries, and build folders are excluded), or export redacted diagnostics.

### 2. Chrome / Brave Extension (`prmptd-chrome-ext-v0.2.0.zip`)

1. Unzip `prmptd-chrome-ext-v0.2.0.zip` into a permanent folder.
2. Open `chrome://extensions` or `brave://extensions`, enable **Developer mode**, click **Load unpacked**, and select the unzipped folder.
3. Make sure the local daemon is running on `127.0.0.1:4318` (either keep VS Code open with `prmptd` installed, or run the standalone daemon below).
4. Refresh any open ChatGPT, Claude, or Gemini tab to use the in-page composer pill, or open the **prmptd** side panel for full options and **Settings** (BYOK keys).

### 3. Standalone Local Daemon (`prmptd-daemon-v0.2.0.zip`)

Only needed if you use the browser extension without VS Code open (or want the MCP wrapper):

1. Unzip `prmptd-daemon-v0.2.0.zip` into a folder.
2. *(Optional)* Copy `.env.example` to `.env` to configure API keys, auth tokens, or origin allowlists.
3. Start the daemon (no `npm install` needed):

```bash
node server.mjs
```

The daemon binds strictly to `http://127.0.0.1:4318`. An optional MCP stdio wrapper (`mcp.mjs`) is included in the same archive.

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
