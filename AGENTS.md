# AGENTS.md

Instructions for contributors and coding agents working in `ArronKong/Shoggoth`.

## CI Test Suites Manifest

Offline domain test suites are governed by a reviewed manifest (`scripts/ci-test-suites.json`) and executed in the `isolated-checks` CI job via `scripts/run-ci-test-suites.cjs`. Never auto-glob `scripts/` — live, probe, and packaged scripts require explicit review.

### Run the full CI test manifest locally

```bash
npm run test:ci-manifest
```

On Linux, Electron-backed UI entries in the manifest expect an X11 display (for example `xvfb-run -a npm run test:ci-manifest`) and `/private/tmp` to exist (`mode 1777`).

The runner automatically defaults `MANAGED_HOST_FIXTURE_NODE`, `SHOGGOTH_TEST_OPENCLAW_NODE`, and `MANAGED_HOST_FIXTURE_PYTHON` from the active `node` and `python3` binaries when unset, or you can override them explicitly:

```bash
MANAGED_HOST_FIXTURE_NODE="$(command -v node)" \
MANAGED_HOST_FIXTURE_PYTHON="$(command -v python3)" \
npm run test:ci-manifest
```

### List domains and run a single domain group

```bash
node scripts/run-ci-test-suites.cjs --list
node scripts/run-ci-test-suites.cjs --domain chat-secrets
node scripts/run-ci-test-suites.cjs --domain managed-hosts
node scripts/run-ci-test-suites.cjs --domain mcp-connectors
node scripts/run-ci-test-suites.cjs --domain official-skill-connectors
node scripts/run-ci-test-suites.cjs --domain standalone-regressions
node scripts/run-ci-test-suites.cjs --domain runtime-baseline
```

Multiple domains can be combined with commas or repeated `--domain` flags:

```bash
node scripts/run-ci-test-suites.cjs --domain chat-secrets,mcp-connectors
```

### Run the CI coverage drift guard

```bash
npm run test:ci-manifest:guard
```

Whenever you add, rename, or remove a `test:*` script in `package.json`, you must update `scripts/ci-test-suites.json` (under `domains`, `ciWorkflowScripts`, or `excludedScripts` with a clear `category` and `reason`). The drift guard (`scripts/ci-test-suites-drift-unit.cjs`) fails locally and in CI if any `test:*` script is unaccounted for or duplicated.

## macOS Apple Device Tests

`test:apple-device` requires macOS (`darwin`) and the compiled N-API addon `.vendor/apple-device/apple-device.node`, and runs in the `macos-hook-checks` CI job:

```bash
npm run build:apple-device
npm run test:apple-device
```

## Existing CI Gates

Keep these core CI checks green before opening a pull request:

```bash
# Type check and production UI bundle + budget check
npm --prefix app/manage-ui exec -- tsc --noEmit --project app/manage-ui/tsconfig.json
npm run build:manage

# Core offline gates (isolated-checks)
npm run test:core
npm run test:memory-core
npm run test:mcp-connectors
npm run test:mcp-connectors:history

# Release automation & provenance contracts (do not rename isolated-checks or macos-hook-checks)
node --test scripts/release-automation-unit.cjs scripts/release-local-unit.cjs

# Dependency vulnerability policy
node --test scripts/dependency-audit-policy-unit.cjs scripts/picomatch-security-unit.cjs
npm run audit:release

# macOS hook checks (macos-hook-checks)
SHOGGOTH_CONNECTOR_HOOK_RUNTIME=source npm run test:hooks
```

## CI Job Name Guardrail

Preserve the exact job names `isolated-checks` and `macos-hook-checks` in `.github/workflows/ci.yml`; release provenance verification (`scripts/release-source-ci.cjs`, `scripts/release-publication.cjs`, `scripts/release-recovery.cjs`) enforces those exact names and the 40-minute `mainCiBudgetMs` budget.
