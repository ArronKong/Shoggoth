# Contributing

Shoggoth-authored contributions follow the project's Apache-2.0 license.
Keep third-party copyright and license notices with any copied or adapted code.

Backend contracts live in `app/core/agent-backend.js`. Keep configuration in
its existing stores and route management through `app/core/backend-registry.js`. Keep
unrelated local work intact and add targeted regression coverage when behavior
or a security boundary changes.

Install both dependency trees with `npm ci`, following `README.md`. Before
pushing or opening a pull request, run the local lint and format checks that
match CI:

- `npm run check` — run Biome lint and format checks across `app/`, `app/manage-ui/`, `app/page-kit/`, `scripts/`, and root `.js` files (matches `.github/workflows/ci.yml`).
- `npm run lint` — run Biome lint rules only.
- `npm run format:check` — verify formatting without modifying files.
- `npm run format` — auto-format files in place with Biome.

Run the relevant isolated checks, `app/manage-ui` type checking, and the
production UI build. Backend smoke tests that write to real OpenClaw, Hermes or
account state require a disposable test setup; do not run them against personal
data just to obtain a green result.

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
