# AGENTS.md

Instructions for coding agents and developers working in this repository.

## Dependency Setup

Install both dependency trees using the locked manifests (matching CI's `--ignore-scripts` setup):

```sh
npm ci --ignore-scripts
node scripts/picomatch-security.cjs apply
npm --prefix app/manage-ui ci --ignore-scripts
node scripts/picomatch-security.cjs apply app/manage-ui
```

## Required Local Checks (CI Parity)

Before opening or updating a pull request, run the same checks enforced by `.github/workflows/ci.yml` (`isolated-checks`):

- **Lint and format check (strict, matches CI):**
  ```sh
  npm run check
  ```
- **Lint only:**
  ```sh
  npm run lint
  ```
- **Format check only:**
  ```sh
  npm run format:check
  ```
- **Auto-format files in place:**
  ```sh
  npm run format
  ```
- **TypeScript type-check (`app/manage-ui`):**
  ```sh
  npm --prefix app/manage-ui exec -- tsc --noEmit --project app/manage-ui/tsconfig.json
  ```
- **Production UI build & bundle budget:**
  ```sh
  npm run build:manage
  ```

## Compliance & Release Checks

When modifying dependencies (`package.json` / `package-lock.json`) or public source files, also run:

```sh
npm run release:metadata
npm run licenses:check
npm run audit:release
node scripts/export-public-source-unit.mjs
```

Generated metadata files (`build/release-sbom.cdx.json`, `resources/legal/THIRD-PARTY-NOTICES.md`, `resources/legal/third-party-index.json`, `resources/legal/LICENSE-SHA256SUMS`) and `app/agent-service/shoggoth-memory/core.cjs` must not be edited by hand.

## Repository Guardrails

- Backend contracts live in `app/core/agent-backend.js`; route management goes through `app/core/backend-registry.js`.
- Biome (`biome.json`) enforces recommended lint and formatter rules across `app/`, `app/manage-ui/`, `app/page-kit/`, `scripts/`, and root `.js` files. Do not disable recommended rules or suppress errors without a clear justification.
- Local pre-commit validation is provided by `scripts/hooks/pre-commit`, which runs Biome on staged JS/TS files and `npx tsc --noEmit` in `app/manage-ui`.
- Keep unrelated local work intact and add targeted regression tests when behavior or security boundaries change.
