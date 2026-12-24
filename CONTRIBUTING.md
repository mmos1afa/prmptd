# Contributing to prmptd

Thank you for contributing!

## Development Setup

```bash
npm run setup
npm run dev:daemon
```

On Windows PowerShell where `.ps1` shims are blocked, use `npm.cmd`.

## Pull Request Checklist

1. Keep changes scoped to the relevant package(s).
2. Add or update unit tests in `packages/daemon/test/rewrite.test.mjs` and/or golden evals in `packages/daemon/eval/fixtures.json` (never include real secrets or private user data).
3. Ensure the full CI gate passes locally:
   ```bash
   npm run ci
   ```
4. Preserve minimal extension permissions (`["sidePanel", "storage"]` in Chrome) and loopback-only secret forwarding.
