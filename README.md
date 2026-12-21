<p align="center">
  <img src="app/manage-ui/public/logo.png" width="96" height="96" alt="Shoggoth logo" />
</p>

<h1 align="center">Shoggoth</h1>

<p align="center"><strong>Shoggoth is a personal AI agent for macOS.</strong></p>
<p align="center">Runs on the built-in Codex harness by default. Sign in with your ChatGPT account to get started.</p>
<p align="center">Also works with OpenClaw, Hermes, Codex CLI, Grok, DeepSeek, Pi, OpenCode, and Antigravity. Use your existing accounts or API keys without a separate Shoggoth subscription.</p>

<p align="center">
  <a href="https://github.com/ArronKong/Shoggoth/releases/latest"><strong>Download for macOS</strong></a>
  · <a href="#product-tour">Product tour</a>
  · <a href="#build-from-source">Build from source</a>
  · <a href="docs/privacy.en.md">Privacy</a>
  · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">macOS 13+ · Apple Silicon and Intel · <a href="LICENSE">Apache-2.0</a></p>

## Product tour

<table>
<tr>
<td width="50%" align="center" valign="top">
  <a href=".github/readme-assets/dashboard.png">
    <img src=".github/readme-assets/dashboard.png" width="100%" alt="Shoggoth Dashboard showing token usage, cost, agent activity, and recent files" />
  </a><br />
  <strong>Dashboard</strong>
</td>
<td width="50%" align="center" valign="top">
  <a href=".github/readme-assets/chat.png">
    <img src=".github/readme-assets/chat.png" width="100%" alt="Agent chat showing a daily digest" />
  </a><br />
  <strong>Chat</strong>
</td>
</tr>
<tr>
<td width="50%" align="center" valign="top">
  <a href=".github/readme-assets/cron.png">
    <img src=".github/readme-assets/cron.png" width="100%" alt="Weekly calendar of scheduled jobs in Shoggoth" />
  </a><br />
  <strong>Cron</strong>
</td>
<td width="50%" align="center" valign="top">
  <a href=".github/readme-assets/spark-notes.png">
    <img src=".github/readme-assets/spark-notes.png" width="100%" alt="Spark Notes composer and a grid of saved notes" />
  </a><br />
  <strong>Spark Notes</strong>
</td>
</tr>
</table>

## A better way to manage your agents

- **Dashboard.** See daily usage, agent activity, and recent outputs at a glance.
- **Cron.** Schedule recurring work and see when tasks will run in the calendar.
- **Spark Notes.** Capture ideas as they come and develop them when you're ready.
- **Token Usage.** Track token usage and costs in one place.

Chat with agents one-on-one or bring them together in a group. Manage models, skills, and MCP connectors from the same app.

The desktop app runs a local agent service. Model requests and connected tools may use external services, depending on what you configure.

## Get started

1. Open the [latest release](https://github.com/ArronKong/Shoggoth/releases/latest) and download the DMG for your Mac. In **About This Mac**, **Chip** means Apple Silicon (arm64); an Intel **Processor** means Intel (x64).
2. Open the DMG and double-click **Install Shoggoth**. The installer puts Shoggoth in Applications and opens it. Upgrading automatically quits the previous version and interrupts running tasks. Finish any work you want to keep first.
3. Sign in with ChatGPT to start chatting. Manage models and accounts in **Models**, or connect an existing OpenClaw or Hermes installation in **Settings**.

## Build from source

- macOS 13 or newer on Apple Silicon or Intel.
- Node.js 22.22.3 or newer and npm. The packaged app carries its own runtime.
- Internet access during dependency and pinned runtime downloads.
- Accounts and any external CLI/backend you choose to connect. They are not
  required to build the UI or run the isolated tests.

From the repository root:

```sh
npm ci
npm --prefix app/manage-ui ci
npm run prepare:runtimes
npm run build:manage
npm start
```

Running `npm ci` at the repository root also executes `npm run prepare`, which
configures `git config core.hooksPath scripts/hooks` inside a Git checkout so
`scripts/hooks/pre-commit` runs automatically on commits. If you installed with
`--ignore-scripts`, run `npm run prepare` to activate the hooks. Install
`gitleaks` (for example, `brew install gitleaks`) for full local parity with
the CI secret scan.

`prepare:runtimes` obtains the pinned Codex, Cua and offline E5 resources,
prepares SQLite binaries for both Mac architectures, and builds the local
workspace, Apple-device and media helpers. Downloads and extracted binaries
are verified against manifests under `build/`. It does not configure external
agents or sign in to an account. Generated resources live in `.vendor/`.
Do not commit that directory.

To work on the UI, run `npm --prefix app/manage-ui run dev` and, in a second
terminal, `npm run start:dev`. The desktop process supplies the local API.
To build ZIP archives containing the application:

```sh
npm run dist
```

The output is under `dist/`. Builds without a configured Developer ID and
notarization profile are **internal previews**. Public Mac binary distribution
requires Developer ID signing, notarization, Gatekeeper checks and validation
on a clean Mac account.

## Signed releases and automatic updates

Official builds check the public [GitHub Releases](https://github.com/ArronKong/Shoggoth/releases)
feed after launch and every six hours. A release must contain both macOS ZIPs
and `latest-mac.yml`; source archives alone cannot update the installed app.
Development, ad-hoc and internal preview builds deliberately keep the production
update channel disabled.

Follow the [release checklist](RELEASING.md) for every source update and signed
macOS release. It requires a fresh source export, a manual review of the complete
`public-source` tree for private or unnecessary files, license and CI checks,
Developer ID signing and notarization of both architectures, and verification
of a draft Release before publication. The current release path uses local
signing credentials and a native Intel runner to verify the draft.

The `Signed macOS release` GitHub Actions workflow is manual-only. It is an
optional path after end-to-end validation; the public repository must have
these Actions secrets before it can run:

- `MACOS_CERTIFICATE_BASE64`, `MACOS_CERTIFICATE_PASSWORD`, `MACOS_SIGNING_IDENTITY`
- `APPLE_API_KEY_BASE64`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `APPLE_TEAM_ID`

Pushing a version tag does not automatically build or publish a release. The
first updater-capable signed build must be installed manually; later signed
releases can update it in place.

For each source update, run `npm run export:source -- /absolute/path/to/an-empty-directory`.
The export excludes internal development notes, Git history and retired plugin /
OpenConnector resources. Connections use the Service-managed MCP client and
its recommended-app catalog. Registry tools are installed only after the user
confirms their exact versions and launch settings. The file-hash manifest is
written beside the directory as `<directory>.manifest.json` for local verification.
Review and scan every export before updating the public repository.

## Integrations and data

Connect the local backends you need in Settings and configure models/accounts
in Models. OpenClaw and Hermes remain separate installations; follow their
upstream installation instructions. Local files, conversations and configuration
may contain private data. Never copy application data or credentials into a
public issue or repository.

Native **Claude Code** connections and execution are paused in this release.
Existing assistants retain their conversation history. Select a model from
another runtime to continue in the same conversation. Scheduled tasks targeting
Claude Code skip execution. Other configured backends can still provide
Anthropic models.


Desktop group drafts and original send records are stored in the private Electron
`userData/group-send-journal/journal.json` file. This client journal is separate
from the Service authority backup; include it in desktop data backups and
preserve unconfirmed entries during cache cleanup. Restart recovery checks the
original message ID without automatically resending it.

## Checks

Activate or verify the local Git pre-commit hook:

```sh
npm run prepare
scripts/hooks/pre-commit
```

Run the pre-commit checks individually (install `gitleaks`, e.g. `brew install gitleaks`,
for full local parity with `.github/workflows/ci.yml`):

```sh
app/manage-ui/node_modules/.bin/tsc --noEmit --project app/manage-ui/tsconfig.json
app/manage-ui/node_modules/.bin/tsc --noEmit --project app/page-kit/tsconfig.json
node scripts/check-release-private-keys.cjs --staged
gitleaks protect --staged --config .gitleaks.toml --redact --no-banner
```

Full local verification suite:

```sh
npm --prefix app/manage-ui exec -- tsc --noEmit --project app/manage-ui/tsconfig.json
npm --prefix app/manage-ui exec -- tsc --noEmit --project app/page-kit/tsconfig.json
npm run build:manage
npm run release:metadata
npm run licenses:check
node scripts/third-party-licenses-unit.mjs
node scripts/desktop-app-update-unit.cjs
node scripts/app-update-release-contract-unit.cjs
node scripts/adhoc-sign-unit.cjs
node scripts/notarize-unit.cjs
node scripts/shoggoth-builtin-cli-profiles-unit.cjs
node scripts/runtime-cli-auth-unit.cjs
node scripts/shoggoth-runtime-adapter-registry-unit.cjs
node scripts/proxy-smoke.mjs
node scripts/proxy-chat-smoke.mjs
node scripts/hermes-start-smoke.cjs
node --test scripts/dependency-audit-policy-unit.cjs scripts/undici-security-regression.cjs
npm run audit:release
```

For a built candidate, run the package checks against its explicit output directory:

```sh
SHOGGOTH_SMOKE_DIST_DIR=/absolute/path/to/candidate npm run test:mcp-connectors:app -- --spike-arm64
```

Use `--spike-x64` for the Intel candidate; a formal release also requires native
Intel acceptance. Dependency audit applicability reviews are documented in
[RELEASING.md](RELEASING.md), with the original audit reports retained.

On macOS, after installing Electron and building the UI:

```sh
node_modules/.bin/electron scripts/ui-security-electron-smoke.cjs
```

These checks use fixtures and temporary local services. Tests that require real
accounts or mutate external backends are separate; see [contributing](CONTRIBUTING.md).
If a runtime download fails, rerun `npm run prepare:runtimes`; do not skip hash
checks. If Electron downloads need your configured HTTP(S) proxy, use
`ELECTRON_GET_USE_PROXY=1 npm ci`. After changing dependencies, install from both lockfiles and regenerate
release metadata before packaging.

## License

Shoggoth-authored code is available under the [Apache License 2.0](LICENSE).
See the [project notice](NOTICE) for the copyright statement and license scope.
Third-party code, fonts and bundled programs retain their original licenses.
See the [complete third-party notices](resources/legal/THIRD-PARTY-NOTICES.md),
[license index](resources/legal/third-party-index.json) and
[runtime source locations](resources/legal/RUNTIME-LICENSE-SOURCES.md).
The application includes these documents under `Contents/Resources/legal`.
