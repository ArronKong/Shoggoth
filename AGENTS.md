# AGENTS.md

Instructions for contributors and coding agents working in this repository.

## Setup and Git Hooks

Install both dependency trees from the repository root:

```sh
npm ci
npm --prefix app/manage-ui ci
```

Running `npm ci` at the repository root runs `npm run prepare` (`node scripts/setup-git-hooks.cjs`), which configures:

```sh
git config core.hooksPath scripts/hooks
```

When `.git` is absent (for example, inside a source archive created by `npm run export:source`), `scripts/setup-git-hooks.cjs` logs a short notice and exits with status `0`.

If you installed dependencies with `--ignore-scripts` or need to re-apply hook configuration, run:

```sh
npm run prepare
```

## Pre-Commit Hook (`scripts/hooks/pre-commit`)

`scripts/hooks/pre-commit` is executable (`100755`), POSIX-shell compatible, and **fail-closed**:

1. Verifies `app/manage-ui/node_modules/.bin/tsc` exists (otherwise exits `1` and instructs you to run `npm --prefix app/manage-ui ci`).
2. Type-checks both `app/manage-ui/tsconfig.json` and `app/page-kit/tsconfig.json` with `tsc --noEmit`.
3. Runs `node scripts/check-release-private-keys.cjs --staged` against staged Git index blobs (`git diff --cached` / `git show :<path>`).
4. Runs `gitleaks protect --staged --config .gitleaks.toml --redact --no-banner` when `gitleaks` is on `PATH` (or prints a notice recommending installation when absent).

Install `gitleaks` locally for full parity with `.github/workflows/ci.yml`:

- macOS (Homebrew): `brew install gitleaks`
- Other platforms: download from [gitleaks releases](https://github.com/gitleaks/gitleaks/releases).

Emergency bypass (`git commit --no-verify`) should only be used when strictly necessary; run the standalone checks below before pushing.

## Manual Verification Commands

Run the full pre-commit hook directly:

```sh
scripts/hooks/pre-commit
```

Or run each check standalone:

```sh
app/manage-ui/node_modules/.bin/tsc --noEmit --project app/manage-ui/tsconfig.json
app/manage-ui/node_modules/.bin/tsc --noEmit --project app/page-kit/tsconfig.json
node scripts/check-release-private-keys.cjs --staged
gitleaks protect --staged --config .gitleaks.toml --redact --no-banner
```

Common additional checks before opening a PR:

```sh
npm run build:manage
node scripts/check-release-private-keys-unit.cjs
node scripts/git-hooks-unit.cjs
npm run licenses:check
npm run audit:release
```

## Repository Guardrails

- Follow `CONTRIBUTING.md` for licensing, third-party notices, and `resources/legal/source-components.json` / `npm run release:metadata` requirements whenever dependencies or copied third-party code change.
- Keep backend contracts in `app/core/agent-backend.js` and route management through `app/core/backend-registry.js`.
- Never commit credentials, private keys, `.env` files, user data, downloaded runtime binaries, or build output.
- Backend smoke tests that touch real OpenClaw, Hermes, or external account state require a disposable test environment and must not be added to `scripts/hooks/pre-commit`.
