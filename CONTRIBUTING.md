# Contributing

Shoggoth-authored contributions follow the project's Apache-2.0 license.
Keep third-party copyright and license notices with any copied or adapted code.

Backend contracts live in `app/core/agent-backend.js`. Keep configuration in
its existing stores and route management through `app/core/backend-registry.js`. Keep
unrelated local work intact and add targeted regression coverage when behavior
or a security boundary changes.

Install both dependency trees with `npm ci`, following `README.md`. Running `npm ci`
at the repository root invokes `npm run prepare` (`node scripts/setup-git-hooks.cjs`),
which sets `git config core.hooksPath scripts/hooks` when inside a Git checkout (and
exits cleanly when `.git` is absent, such as in a source export). To configure hooks
manually at any time, run `npm run prepare` or `git config core.hooksPath scripts/hooks`.

`scripts/hooks/pre-commit` runs automatically on every commit and fails closed if
`app/manage-ui` dependencies are missing, if TypeScript checks fail for `app/manage-ui`
or `app/page-kit`, or if staged files contain private keys or secrets. Install
`gitleaks` locally (for example, `brew install gitleaks` on macOS) for full parity with
the CI secret scan in `.github/workflows/ci.yml`. To run the pre-commit checks manually:

```sh
app/manage-ui/node_modules/.bin/tsc --noEmit --project app/manage-ui/tsconfig.json
app/manage-ui/node_modules/.bin/tsc --noEmit --project app/page-kit/tsconfig.json
node scripts/check-release-private-keys.cjs --staged
gitleaks protect --staged --config .gitleaks.toml --redact --no-banner
```

Run the relevant isolated checks and the production UI build. Backend smoke tests that
write to real OpenClaw, Hermes or account state require a disposable test setup;
do not run them against personal data just to obtain a green result.

When adding a dependency, check its actual version's license and retain the
lockfile. When copying or adapting code, record the upstream URL, revision,
affected local files, changes, copyright and full license in
`resources/legal/source-components.json` and `resources/legal/licenses/source/`.
Keep the original notices in copied source files. Run `npm run release:metadata`
and `npm run licenses:check`; generated documents must not be edited by hand.

Changes to bundled runtimes require updated source links, archive/binary hashes
and architecture-specific verification. Never replace a third-party license with
Shoggoth's Apache-2.0 license or assume a brand logo's copyright license grants
use of the corresponding trademark.

Do not commit credentials, user data, screenshots of private sessions, downloaded
runtime binaries, dependencies, build output or internal acceptance reports.

Use the [pull request template](.github/pull_request_template.md) to describe the
change and its verification. Maintainers follow the [PR review workflow](.github/PR_TRIAGE.md).
