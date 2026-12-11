# Shoggoth Development & Local Checks

## Dependency Installation

Install both the root and `app/manage-ui` lockfile dependencies from the repository root:

```sh
npm ci
npm --prefix app/manage-ui ci
```

`app/page-kit` resolves its TypeScript compiler, React/Base UI types, and Vite build toolchain from `app/manage-ui/node_modules`, so `npm --prefix app/manage-ui ci` must be run before typechecking or building `app/page-kit`.

## Typechecking & UI Build

Run these commands from the repository root:

- `npm run typecheck` — runs strict TypeScript typechecking (`tsc --noEmit`) for both `app/manage-ui` and `app/page-kit`.
- `npm run typecheck:manage-ui` — runs `tsc --noEmit` only for `app/manage-ui/tsconfig.json`.
- `npm run typecheck:page-kit` — runs `tsc --noEmit` only for `app/page-kit/tsconfig.json`.
- `npm run build:manage` — builds `app/page-kit` (`build:page-kit`), builds `app/manage-ui`, and runs the bundle budget regression check (`scripts/manage-bundle-budget-regression.mjs`).

## Pre-commit Hook

`scripts/hooks/pre-commit` runs `npm run typecheck` from the repository root when `app/manage-ui/node_modules` is present.
