# Shoggoth 公开源码与 macOS 正式发布流程

本文件是每次公开源码更新和正式 macOS 发布的检查清单。开发目录与 `output/public-source` 是两个独立的 Git 仓库；公开仓库只接收审核后的源码快照，不能推送开发目录的 Git 历史。Shoggoth 自有代码采用 Apache-2.0；第三方组件保留各自的许可证和署名。

自动化入口有两种。`.github/workflows/release.yml` 使用两台 GitHub 托管 Mac 并行签名、公证；`scripts/release-local.cjs` 使用本机钥匙串依次构建两个架构，再调用 GitHub 双架构原生验收。两者共用构建、公证、资产收据和验收逻辑。云端默认保留草稿，也可在触发时明确选择 `publish`，授权全部门禁通过后自动正式公开；本机路径仍保留草稿，正式公开是独立操作。云端路径需要配置下文的发布环境 Secrets，本机路径使用已有钥匙串身份和公证 profile。推送版本标签本身不会自动打包或发布。

**公开边界：**草稿 Release 的可见性限制不覆盖公开仓库的源码、Actions 日志和工作流 artifacts；这些内容均应按可公开材料审核。源码推送前的人工隐私复核不能由推送后的 CI 代替。自动扫描覆盖常见密钥与凭据模式，不保证识别全部姓名、账号、对话或二进制元数据。打包输入来自固定公开标签和明确资源列表，不读取本机用户运行数据目录。GitHub Secrets 会在获授权的签名 job 内解密，日志自动遮罩不是绝对保证；不得打印凭据、上传钥匙串或把完整 runner 临时目录作为 artifact。签名包中的公开开发者证书身份是正常公开信息，私钥不属于包内容。

## 1. 冻结本次源码

1. 确定版本号、待发布的开发提交、工作区改动和发行说明。只纳入本次版本的改动；其他任务的未提交工作须隔离。记录公开仓库当前 `main`、拟发布的源码提交和导出清单。
2. 从开发目录导出到**新的空目录**：`npm run export:source -- /absolute/path/to/new-empty-directory`。脚本会在目录旁生成 `<directory>.manifest.json`，记录文件名、权限、大小和 SHA-256。导出拒绝已退役的插件包资源；MCP 连接器的固定依赖锁、许可证和运行时重建资料须一并审核；已退役的 OpenConnector 资源不得重新引入。它不会覆盖已有 `output/public-source`，也不会自动识别夹在允许文件中的隐私内容。
3. 对照清单逐项比较新导出与 `output/public-source` 的完整文件列表和内容。确认增加、删除和修改都有来源与用途；不能只看 Git 的文本 diff。`resources/bundled-plugins/packages/` 在再分发权利完成审核前不得进入公开导出。

## 2. 推送前审核 `public-source`：必须通过

- 检查源码、测试、构建配置、必要资源、文档、`LICENSE`、`NOTICE` 和 `resources/legal`。核对第三方许可证及再分发条件，保留第三方合法署名。Shoggoth 自有代码的许可声明须与 Apache-2.0 一致。
- 检查完整文件树与新增二进制资源的内容或元数据。排除日志、缓存、备份、旧安装包、开发截图、内部文档、用户资料、会话记录、账号、令牌、私钥、非必要的个人姓名或邮箱、本机绝对路径和内部地址。DMG、ZIP、blockmap 与更新清单只作为单独审核的 Release 资产，不进入源码 Git 树。
- 推送前对新的空目录导出运行 `node scripts/check-release-private-keys.cjs /absolute/path/to/new-export`，同时运行 Gitleaks，并人工复核命中项以及它无法识别的隐私内容。私钥检查会阻止常见密钥文件、完整或疑似真实的 PEM/DER 私钥和私有 JWK；模拟测试文本或库里的私钥格式识别代码不会被当成真实密钥。检查公开仓库新增提交的作者和提交者、版本标签的创建者及注释元数据；使用 GitHub `noreply` 邮箱。核对待推送的分支与标签中不会带入开发仓库历史。
- 执行锁定依赖安装、前端类型检查与构建、许可一致性检查、相关隔离测试及两份依赖审计。检查 `output/public-source` 与新导出的一致性。所有例外必须有明确解释和审核结果。

**停止条件：**任何文件来源、隐私命中、许可范围、哈希或测试结果无法解释时，先修复并重新审核；CI 通过不能代替这项人工检查。审核通过后，通过公开仓库的 PR 合并源码更新，等待必需 CI 成功，并确认远端 `main` 与已审核内容一致。源码上传不等于安装包发布。

## 3. 从已审核的公开源码提交制作正式包

1. 固定 `output/public-source` 中已通过 CI 的提交和 `package.json` 版本。打包前再次从该提交导出到新的空目录，运行 `node scripts/check-release-private-keys.cjs /absolute/path/to/new-export`；命中即停止。用两份锁文件安装依赖，完成 `build:manage`、`prepare:runtimes`、`release:metadata`、`licenses:check`。构建输入必须是该公开提交，不得混入开发目录未公开的改动。
2. 分别构建 Apple Silicon（arm64）和 Intel（x64）ZIP。Electron 组装每个 App 后，`afterPack` 会扫描完整 App（包括 `app.asar` 与附加资源），私钥命中即停止，**此时尚未签名、公证或上传**。使用 `SHOGGOTH_CODESIGN_MODE=developer-id`、指定的 Developer ID Application 身份与受控钥匙串、公证凭据。确认两个 App 的签名、Team ID、公证结果为 `Accepted`，并已附加和验证公证票据。签名私钥与公证凭据不能放入源码或安装包。
3. 保留正式签名环境及 `SHOGGOTH_RELEASE_DISTRIBUTION=official`，对两个已签名 App 分别运行 `node scripts/create-macos-dmg.mjs --arch arm64 --distribution official` 和 `--arch x64 --distribution official`。脚本使用 Xcode 编译并单独签署 `Install Shoggoth.app`，原有 App 和票据保留在 `Contents/Helpers/Shoggoth.app`。两个 DMG 各自提交 Apple 公证，要求 `Accepted`，再执行 `stapler staple`、`stapler validate` 和 `hdiutil verify`。原生验收同时核对安装器和内嵌 App 的架构、版本、签名、Team ID 和 Gatekeeper 结果，并比对 ZIP 与内嵌 App 的 ASAR。
4. 生成并验证 `SHA256SUMS.txt`。正式 Release 的资产是两个 DMG、两个 ZIP、两个对应的 `.blockmap`、`latest-mac.yml` 和 `SHA256SUMS.txt`。`Shoggoth-<version>-mac.zip` 是 Intel 更新包；`Shoggoth-<version>-arm64-mac.zip` 是 Apple Silicon 更新包。云端 `.github/workflows/release.yml` 路径在核对全部已上传字节后，还会为这八项文件生成 SLSA Build Provenance v1 证明并写入 GitHub Artifact Attestations API，不向 Release 额外增加资产。

## 4. 草稿验收、公开发布与回查

1. 确认版本标签指向上述公开源码提交，创建草稿 Release 并上传全部资产。逐个核对名称、大小、SHA-256、架构、版本、Developer ID 签名、App/DMG 公证票据、Gatekeeper、DMG 中的 App、ZIP 更新元数据和源码一致性。运行打包后 Runtime 烟测。
2. 在原生 Intel 和 Apple Silicon runner 分别验收对应 ZIP 和 DMG；`verify-signed-draft.yml` 按双架构矩阵检查实际硬件、Runtime、离线 E5 与分发资产。它还在空的一次性 GitHub-hosted 账号上，将精确草稿 App 复制到该 runner 的 `/Applications`（已有 App 即停止），重核哈希、签名和公证后设置下载隔离标记，并通过 LaunchServices 正常启动，要求 Gatekeeper 已启用、可见窗口、Renderer、私有 Service 和正常退出，保存截图与结果。仅可确认标准下载的“打开”提示，不绕过“已损坏”或隐私权限提示。该受控隔离标记不等于实际浏览器下载，也不证明此前报告问题的用户设备已复测。本机已有用户数据的账号不得运行此首次启动脚本。公开源码 CI 和全部安装包验收成功后，才将草稿公开。任一门禁失败就保留草稿，不发布或覆盖已有正式资产。
3. 发布后核对仓库公开状态、标签指向、Release 状态、八项资产及下载链接，并保存导出清单、哈希、签名、公证与验收记录。用户与发布操作者可使用 `gh attestation verify` 验证任意已下载发布文件的构建来源证明（期望签名工作流身份为 `ArronKong/Shoggoth/.github/workflows/release.yml`，对应标签引用 `refs/tags/v<VERSION>` 及该标签指向的提交 SHA；本机手动构建 `scripts/release-local.cjs` 不产生 GitHub OIDC 构建证明）：

```bash
gh attestation verify <file> --repo ArronKong/Shoggoth
gh attestation verify <file> \
  --repo ArronKong/Shoggoth \
  --signer-workflow ArronKong/Shoggoth/.github/workflows/release.yml \
  --source-ref refs/tags/v<VERSION>
```

若公开后的下载核对失败，版本可能已公开；必须按发布收据读取现状，不能重新签名、替换资产或把它误记为仍在草稿。下一版本重新执行整套审核；不得沿用上次的检查结论。

票据查询与附加只对 `stapler` 退出码 68 且明确包含 Apple 网络超时（-1001）或连接断开（-1005）的情况做最多四次尝试，间隔 3/6/12 秒。票据缺失、无效、撤销、TLS 信任错误及其他未知失败不自动重试，最终仍必须返回成功。它不会重新提交公证。App 的 Accepted 公证编号会立即保存，后续票据校验失败也保留原提交证据；最终 build-receipt 仍需全部门禁通过后才能生成。

GitHub 托管 Intel runner 的 HTTP/3 网络路径故障已由 [runner-images #14924](https://github.com/actions/runner-images/issues/14924#issuecomment-6188826956) 复现。构建与原生验收仅在确认 `github-hosted`、macOS、X64 的临时 runner 上添加独立 PF anchor 阻止 UDP 443，让 Apple 工具使用 TCP HTTPS；保留系统原有规则，结束时移除本任务 anchor 并释放自己的 PF enable 引用。本机入口不改用户网络配置。该处理不关闭 TLS、Gatekeeper 或票据检查。

原生验收先初始化固定 Xcode 的二进制检查工具，再准备依赖和下载草稿；网络兼容规则在随后票据与首次启动验收期间生效。原有依赖架构读取的 10 秒限制保持不变，工具初始化与实际资产检查分别失败即停止。

## 依赖审计与安全补丁

正式发布执行 `npm run audit:release`，根目录和 UI 仍各自调用 `npm audit --audit-level=moderate --json`。完整原始报告与实际 npm 退出码应随验收记录保存；未解释的中危及以上结果、网络错误、无效报告和未知依赖链均阻止发布。

### picomatch，2026-11-18

根目录和前端的构建工具各安装一份 picomatch 4.0.7。随 App 分发的 Playwright 还在 `lib/matchers/expect.js` 中内嵌了一份解析器。Shoggoth 对这三处应用同一项源码修复。含星号的单分支重复组若无法按上游已有规则安全处理，会在编译匹配规则时抛出语法错误。普通路径通配符和字面量重复仍可使用。[GitHub 安全公告](https://github.com/advisories/GHSA-fc5q-39xc-vjpf)

常规 npm 安装通过 `postinstall` 应用补丁。使用 `--ignore-scripts` 安装时，随后在仓库根目录执行以下命令。每条命令都核对锁定的原包和文件字节，重复执行时验证已有补丁。

```sh
node scripts/picomatch-security.cjs apply
node scripts/picomatch-security.cjs apply app/manage-ui
```

两份实时审计会保留 npm 的原始高危记录和退出码。至 2026-12-02 00:00 UTC，仅在补丁哈希、完整公告标识、开发依赖版本和传递关系均与复核结果一致时，才将这一项记作已修补。新增公告、额外安装位置或补丁缺失会使门禁失败。双架构 App 在签名前分别核对 ASAR 索引与实际分发的 Playwright 文件。源码 SBOM 记录原包完整性及修改后文件的 SHA-256。上游发布修复版后应复核升级，同时单独核对 Playwright 的内嵌副本。

### glob，2026-12-21，范围复核于 2027-01-04 UTC 到期

已对照 [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) 及 npm 官方压缩包重新复核旧构建依赖。现代 `glob` 固定为修复版 `14.0.6`。`glob@7.2.3` 来自 `@electron/asar@3.4.1` 和 `rimraf@2.6.3`，只用于构建。该版本的同步和异步入口共用 `common.js`，忽略规则编译与根路径解析分别执行，缺少公告所述的现代路径处理逻辑。

`dependency-audit-policy.cjs` 核对 `glob@7.2.3` 的官方来源、SHA-512 锁定值、安装清单和三份 JavaScript 文件的 SHA-256。它还核对这条公告在 npm 报告中的十条记录，以及各依赖的位置、版本和开发用途。核对结果仍保留完整原始审计记录及 npm 退出码。检查不匹配、新增未解释的中危及以上记录或复核到期均会阻止发布。Electron Builder 26.18.1 仍使用这两条旧依赖链。

### minimatch，2026-11-02，范围复核已于 2026-11-16 UTC 到期

此前复核了 [GHSA-g3hv-75wg-m249](https://github.com/isaacs/minimatch/security/advisories/GHSA-g3hv-75wg-m249) 在旧构建依赖中的适用范围。维护者公告指向 minimatch 10.2.6 的 `optimizationLevel >= 2` 和 `firstPhasePreProcess` / `secondPhasePreProcess`；数据库的 `<11.0.1` 范围还涵盖没有该优化器的 3.1.5 与 5.1.9，[范围澄清问题](https://github.com/github/advisory-database/issues/10811) 尚未结案。这是根据维护者公告和固定源码所作的项目级范围复核。

`dependency-audit-policy.cjs` 只接受上述两份源码的精确 SHA-256、锁文件版本与 dev-only 用途，逐个核对全部安装位置及优化器缺席，并只传播这一个已复核条目的传递标记。任何其它公告、版本、源码变化、生产用途、较高严重级别或复核到期都会阻止验收。原始报告可能仍列出 15 个受该条目传播的构建依赖记录，交付时应报告该事实。现代 glob/minimatch 分支固定为 14.0.6 和 11.0.10，旧构建工具保留其 callable API。

从 v0.8.405 起，electron-builder 和 node-gyp 使用 tar 8.1.0。两者的上游依赖范围仍指向 tar 7，因此在根清单中固定替代版本。CI 和云端发布使用与该版本兼容的 Node.js 22。

Undici 分别固定为根依赖 7.30.1、node-gyp 的 6.29.1、记忆核心内嵌依赖 8.12.2。记忆依赖的官方归档完整性、来源及逐文件哈希记录在 `build/shoggoth-memory/manifest.json`；OpenClaw 上游源文件仍保持原 revision 与哈希，重建核心后须通过完整记忆回归。

## MCP 连接器

连接器通过 Service 托管的 MCP 客户端接入。App 不再携带 OpenConnector、Bun 编译 sidecar 或原 sidecar 的 313 项依赖清单；与主进程或 UI 共同使用的包仍按各自依赖闭包保留在 SBOM 中。Registry 包由用户明确确认后使用本机 npx / uvx / Docker 启动精确版本，不在 App 启动时自动安装。

升级保留 OpenConnector 原数据和密钥，不启动旧 writer。MCP 连接确认账本由 App Host 持有独占 writer lease；离线备份和恢复必须取得同一 lease，拒绝活跃 App writer。恢复覆盖当前精确请求范围的确认屏障并把 pending 转为 unknown，不重发任何已接受或不确定的确认。旧插件退役凭证、历史、独立 Skills、外部 Host 桥、模型 Runtime 和记忆分别保留。`connector-package-checks.cjs` 的旧模块名保留供打包工具兼容，其现行合同改为拒绝包内任何已退役资源或 SBOM 条目；不再要求已删除的 sidecar 来源或 Bun/WebKit 重链接审查。Developer ID、公证、完整性、依赖闭包、私钥与发布授权门禁继续执行。

## 内部预览包（开发目录或 worktree，不公证、不发布）

内部候选先完成隔离验收。安装到现有 App 需另有用户授权，产物留在本机。

1. 冻结准确源码和改动范围。版本变化后同步 `package.json`、锁文件、发行元数据和 SBOM；保留并行任务修改。
2. 根目录和 UI `node_modules` 使用与各自锁文件一致的真实目录。worktree 可 APFS 克隆后核对版本；符号链接会让 builder 丢失传递依赖。Electron binary 的实际版本也必须匹配 npm 包，不能只改 package.json。
3. 运行 `npm run dist:arm64`。入口先核对钥匙串里的 Developer ID，然后准备固定 Runtime 和构建组件。构建后检查依赖锁、私钥、MCP 合同和已退役资源缺席。
4. `afterPack` 在签名前检查实际 App 的私钥、SQLite、依赖闭包、MCP 协议与已退役资源缺席。签名后检查 App 的 Developer ID、发行标记及完整签名，复核已退役资源缺席。
5. 运行 `SHOGGOTH_SMOKE_DIST_DIR=<候选产物绝对目录> npm run test:mcp-connectors:app -- --spike-arm64`（必须明确提供候选路径）；包含 MCP 连接器、Service 持久化、无旧 writer、自然停止和退出。再做 ZIP CRC、实际解包后的 App 重验，记录各自证据。
仅检查开发候选 App 目录时可用 `--app-arm64`；此模式仍执行完整 App 门禁，但不代表 ZIP CRC、解包或分发验收。ZIP 归档失败不能记为 ZIP 成功。

6. 交付说明分别报告源码、UI/Service、真实 Host/Provider、App/ZIP 和安装版状态。真实账号和业务结果不能由夹具代替；推送、安装、公开发布分别遵守用户授权。

7. 每次新包必须附更新清单：以上一份已交付包的实际构建来源为基线，对比本次固定提交，归纳全部用户可见新增、改进和修复，不能只列最后一次合入。记录对应版本与来源，把未实施计划和验收限制单列；清单与 App、ZIP 和验收记录一同交付，并写入 PROGRESS。

### 本机交付的保留策略

- 用 `.artifacts/<本次产物>/package/package-receipt.json` 记录已通过的内部 App 和 ZIP 验收。把 `npm run local:finish -- .artifacts/<本次产物>` 接在验收之后，自动保留本次包，清理带有匹配回执的较旧本机 App、ZIP 和对应 blockmap。
- 本轮还要安装时，在新版启动、后台和聊天历史核验通过并写入 `evidence/install-receipt.json` 后，运行同一入口并加 `--installed`。它重新核对安装版和本轮回退快照，再轮换更早的回退 App 和数据副本。只打包时继续保留现有回退点。
- 收尾范围为仓库 `.artifacts` 中身份可确认的内部产物。同版本候选、正式发行资产、未有完整回执的材料、在用数据和验收记录保留。文件被占用、摘要不符或无法核对时跳过。可加 `--dry-run` 预览。实际清理写入本次的 `evidence/local-retention.jsonl`。

### 保持 macOS 升级签名一致

本机日常出包沿用 `Developer ID Application: Arron Kong (MK3JHXWR7H)`。给同一 Team 续签证书可保留原指定签名要求。`npm run dist` 和 `npm run dist:arm64` 都会在编译前检查有效身份。找不到签名身份、身份不符或有多个可用证书时立即停止。需选用指定证书时设置 `SHOGGOTH_CODESIGN_IDENTITY` 为证书指纹，使用专用钥匙串时设置 `SHOGGOTH_CODESIGN_KEYCHAIN` 为其绝对路径。

直接运行 electron-builder 时也会在组装 App 前查验身份。完成签名后，`afterPack` 验证 Apple Developer ID 证书链、Team ID、`ai.shoggoth.desktop` 和 App 的完整签名。ZIP smoke 对解包后的 App 执行同一门禁，独立检查可运行 `node scripts/macos-release-signing.cjs verify /absolute/path/to/Shoggoth.app`。内部包保持 `internal/developer-id`，公证与自动更新由单独的正式发布流程管理。

本地签名脚本用于旧包排查。升级包遇到本地证书或 ad-hoc 请求时立即停止。CI 的隔离 DMG 预览显式设置 `SHOGGOTH_ISOLATED_PREVIEW=1` 和 `SHOGGOTH_CODESIGN_MODE=adhoc`，产物标为隔离预览，仅用于临时测试环境。

## GitHub Actions 自动发布路径

`Signed macOS draft` 以已审核的公开源码标签为输入。必须从该版本标签触发，`tag` 必须等于 `v<package.json version>`。按本文件前述流程完成源码审核、公开 PR 和版本标签后，选择一种模式触发一次即可。后续由 GitHub 执行，不依赖本机在线。

只验收草稿（默认）：

```bash
gh workflow run release.yml --repo ArronKong/Shoggoth --ref v<VERSION> -f tag=v<VERSION>
```

验收通过后自动正式发布：在源码审核阶段准备并提交 `release-notes/v<VERSION>.md`，先写完整 `## English`，再写完整 `## 简体中文`，两部分包含相同的更新要点和下载／源码链接。说明文件本身也要经过隐私审核；它必须属于同一公开标签，不接受本机临时文件或未提交内容。然后执行：

```bash
gh workflow run release.yml --repo ArronKong/Shoggoth --ref v<VERSION> \
  -f tag=v<VERSION> -f release_mode=publish \
  -f notes_file=release-notes/v<VERSION>.md
```

在 Actions 页面操作时，工作流来源须选择版本标签、填写相同 `tag`，将 `release_mode` 选为 `publish`，并填写说明文件的相对路径。若网页只提供分支、无法选择版本标签，使用上方带 `--ref` 的 CLI 命令；不能保留来源为 `main` 后只填写 tag 输入。选中 `publish` 就是对该固定版本在验收后正式公开的授权，无须流水线结束时再次确认。源码推送前的人工隐私审核仍须先完成。

1. 固定源码 SHA，核对草稿归属及公开状态，再重新扫描源码。优先复用同仓库已合并 PR 的 CI。GitHub 最新一次尝试的作业列表必须显示 Linux 和 macOS 均成功。局部重跑可以沿用 GitHub 保留的成功作业。两项作业都必须记录实际测试的 PR 合并树，且与标签提交的 Git 树完全一致。只有标签提交属于公开 `main` 才复用该运行。若无法复用 PR，则查对应精确 SHA 的 `main` push CI，最多等待至其创建后 40 分钟。缺少有效证据时，发布工作流运行完整 CI。签名前必须取得有效源码 CI 结果，正式公开前再次核对记录的运行与尝试编号。
2. 在 `macos-latest` arm64 与 `macos-15-intel` x64 上并行安装锁定依赖、构建、签名及公证。固定选择 Xcode 26.3，先验证 Icon Composer 工具链。临时钥匙串加入搜索列表，Apple 公开中间证书核对固定摘要后导入，不改变系统信任设置；验证指定 Developer ID、Team ID 并实际签名一个临时探针后才打包。保留 App 和 DMG 的四次独立公证、Accepted、staple/validate、许可证、包内私钥和源码一致性门禁。凭据仅用于签名 job，退出时恢复钥匙串搜索列表并清理临时文件和钥匙串。
3. 汇总两个架构的构建收据，核对源码 SHA、运行编号、架构和资产摘要。合并 `latest-mac.yml` 的两个 ZIP 条目并保留 Intel fallback，重新计算 SHA-512 与全部七项资产的 SHA-256 清单。
4. 创建带操作标记的草稿，通过 Release ID 上传八项资产并读取远端字节核对。部分上传可以重试，只有同源码、同归属、同字节的已有资产才能复用。冲突、来源不明或已公开的资产会停止流程，需先调查。字节核对通过后，`draft` 作业使用仅授予该作业的 `id-token: write` 与 `attestations: write` 权限，调用固定完整提交 SHA 的 `actions/attest-build-provenance` 为 `dist/` 中的全部八项发布文件生成 SLSA Build Provenance v1 证明并存入 GitHub Artifact Attestations API（保持 Release 的八项资产清单不变）。草稿或正式发布后，均可通过 `gh attestation verify <file> --repo ArronKong/Shoggoth --signer-workflow ArronKong/Shoggoth/.github/workflows/release.yml --source-ref refs/tags/v<VERSION>` 核验文件摘要、工作流路径 `.github/workflows/release.yml` 与标签提交 SHA。
5. 调用 `verify-signed-draft.yml` 进行双架构原生验收。两个架构分别下载并核对草稿资产，临时传输故障只重读受影响的资产，大小或摘要不符即停止。原生验收覆盖 ZIP、Runtime、离线 E5、签名、公证、Gatekeeper、DMG、隔离首次启动、窗口、Renderer、Service 与自然退出，并保存截图。最后将草稿状态和资产 ID、大小、摘要与已验字节收据再次核对，生成 `accepted-draft` artifact。
6. 仅 `publish` 模式在 Linux 作业刷新两份依赖审计。复核源码 CI、双架构签名公证、草稿和双架构原生验收，确认标签未移动、源码属于已合并公开 PR 和 main、提交使用 noreply 邮箱，以及草稿资产与验收收据完全相同。使用已审核双语说明公开同一个 Release ID 并设为 Latest，保存 `publication-attempt-*`。
7. 独立只读作业 `verify-public` 按已公开的 Release ID 复核资产，再匿名核对 Latest 跳转、八个下载链接及大小、双架构更新元数据和七项 SHA-256，保存 `public-verification-attempt-*`。失败时汇总显示「已公开，下载回查待完成」，可单独重跑该作业。

同一标签的运行通过 concurrency 串行化。已成功上传的架构产物属于同一 Actions run，失败作业可单独重跑。若重新构建导致字节改变，而草稿已有旧字节，上传会停止并保留现场。新的源码提交应使用新的版本标签。默认模式成功表示草稿通过自动门禁，`publish` 模式还须完成正式公开和匿名回查。

正式公开 job 另外跨版本串行，并在拿到执行权后核对 Latest，防止两个版本争改最新版本指向。

### 自动恢复与失败处理

源码 CI 与签名前的准备步骤使用锁定版本的 Electron 官方安装器。官方安装包下载遇到 HTTP `502`、`503` 或 `504` 时，在同一步内最多重试三次，分别等待 15、45 和 120 秒。安装器继续校验下载内容，永久 HTTP 错误和校验失败会直接停止。

E5 下载检查已落盘文件的大小和 SHA-256，沿用已验证的文件。当前文件遇到网络超时、连接断开或 HTTP `502`、`503`、`504` 时，在同一步内等待 5 秒和 15 秒后重试。每次丢弃该文件未完成的临时下载，成功后再原子写入目标文件。大小超限、摘要不符或永久 HTTP 错误会停止构建。

App 和 DMG 都把 Apple 文件提交与等待结果拆开。提交时给同一份文件使用唯一名称，将该名称和取得的提交编号保存至构建证据。等待时遇到短暂网络故障，只重新查询同一个编号。若 Apple ID 公证请求在已识别的认证端点超时或断连，先按唯一名称查询 Apple 公证历史。查到一条记录就沿用其编号，确认无记录后才重试当前文件。提交和等待共用 30 分钟预算。每个操作允许两次临时故障重试，间隔 5 秒和 15 秒。未知上传结果、公证拒绝、凭据错误和超出预算的情况保留证据并停止。App 和 DMG 都必须取得匹配编号的 `Accepted` 后再附加、验证票据。

`release-recovery.yml` 在 GitHub 默认分支合并后生效。它在发布或发布分支的 PR CI 结束后，使用默认分支上的受信代码检查同一个运行。它只读取运行、PR 和检查证据，写权限限于重跑 Actions。

- 同仓库 `codex/release-v*` 到 `main` 的 PR 仍开放且头提交相同，Linux CI 已成功，macOS 作业未分到 runner、未执行任何步骤且 GitHub 注解确认分配失败时，只重跑 macOS 作业。等待恢复时查看同一个 CI 运行，不需要新建 PR 或重跑 Linux。
- 同仓库手动触发的云端发布继续核对固定版本标签和公开 `main`。允许自动重跑的情况包括未执行任何步骤的 Mac 分配失败、源码 CI／原生验收／公开回查被托管 runner 明确关停、Intel 首次启动脚本的自测进程在下载草稿前超时，以及已公开后的短暂只读传输故障。控制器核对对应的 GitHub 日志或注解及步骤状态。
- 第一次等待 1 分钟，第二次等待 3 分钟，同一运行最多三次尝试，包含首次执行和人工重跑。只重跑符合条件的失败作业及下游依赖，复用已成功的 CI 和架构产物。多个失败须逐个符合条件。已开始的签名、公证和发布写入保留现场供核对。
- 显式取消、测试失败、隐私命中、凭据缺失、无效签名、公证拒绝、校验冲突和未知错误均停止，Summary 列出失败步骤和作业链接。GitHub 按账号的 Actions 通知设置发送失败通知。
- 创建草稿、触发重跑和正式公开的写请求不盲目重发。上传发生临时错误时，先回读资产清单并逐字节比较，最多三次，只补相同来源、相同字节的缺失项；冲突立即停止。正式公开响应丢失时按 Release ID 回读，已公开且身份相同才接续核对。

`codex/release-v*` 分支通过 PR 运行完整 CI。同一 PR 更新时取消旧源码的运行。合并到 `main` 后先查 PR 的文件树证据，匹配则复用，直接推送或无法证明一致时运行完整 CI。`result` 记录复用的 CI、发布和回查状态，`release-recovery-*` 保存恢复决策。

签名 Secrets 放在受保护的 `macos-signing` Environment，只有签名 job 声明并使用它，不放在仓库通用 Secrets。环境只接受 `v*` 标签，仓库版本标签规则限制创建、更新和删除为管理员操作。普通分支、PR 和 fork 不获得这些签名凭据。当前保护通过标签规则和环境部署限制执行，没有额外配置每次运行的人工 reviewer。管理员仍能更改规则或工作流，因此应保持管理员账号安全。所有外部 Actions 固定到完整提交 SHA。

通过 GitHub 加密 Secrets 渠道配置以下四项通用配置和一组公证凭据，私钥值不进入代码、日志或聊天。签名私钥移交 GitHub 托管 runner 前须取得用户相应授权。

| Secret | 用途 |
| --- | --- |
| `MACOS_CERTIFICATE_BASE64` | 包含 Developer ID 私钥的加密 PKCS#12，编码为单行 Base64 |
| `MACOS_CERTIFICATE_PASSWORD` | PKCS#12 的随机强密码 |
| `MACOS_SIGNING_IDENTITY` | Developer ID 身份的 SHA-1 指纹 |
| `APPLE_TEAM_ID` | Developer ID 所属 Team ID |

公证方式任选一组。API Key 使用 `APPLE_API_KEY_BASE64`、`APPLE_API_KEY_ID` 和 `APPLE_API_ISSUER`（App Store Connect 团队 API Key）；Apple ID 方式使用 `APPLE_ID` 和 `APPLE_APP_SPECIFIC_PASSWORD`（应用专用密码，不能填 Apple 账号登录密码）。两组都完整时优先使用 API Key。缺少证书或任一完整公证方式即停止，临时钥匙串和密钥文件在 job 结束时清理。

Apple ID 方式可在 [Apple 账号页面](https://account.apple.com/) 的「登录和安全 → App 专用密码」生成独立密码，例如命名 `Shoggoth GitHub Actions`，再到仓库 Settings → Environments → `macos-signing` → Environment secrets 分别填写开发者账号邮箱和生成的密码。此功能需要双重认证；生成与撤销步骤见 [Apple 说明](https://support.apple.com/zh-cn/102654)。凭据直接填写在 GitHub，不经聊天传递。

独立的 `Verify notarized macOS draft` 手动验收入口继续接受 `tag` 和 `release_id`，用于复验已有草稿。

## 本机签名、GitHub 双架构验收路径

本机需要 Node 22.22.3、已登录并有仓库写权限的 `gh`、Xcode 工具、可用 Developer ID 私钥和已验证的 `shoggoth-notary` profile。发布时 Mac 必须保持在线，构建会占用本机资源和临时磁盘空间。脚本从公开 GitHub 标签建立独立检出，等待该精确提交的 CI 成功，不打包当前开发目录。先做只读预检，再用同一标签运行完整流程。

```bash
node scripts/release-local.cjs --tag v<VERSION> --check-only
node scripts/release-local.cjs --tag v<VERSION>
```

如果本机通过 `HTTP_PROXY` / `HTTPS_PROXY` 联网，在上述命令前加 `NODE_USE_ENV_PROXY=1`，让锁定的 Node 22.22.3 下载器使用现有代理。例如 `NODE_USE_ENV_PROXY=1 node scripts/release-local.cjs --tag v<VERSION>`。它不改变系统代理配置，下载仍校验锁定的官方摘要。

可用 `--identity`、`--keychain`、`--notary-profile` 和 `--notary-keychain` 指定已有凭据。默认不传公证钥匙串路径，让 Apple 工具使用其默认钥匙串搜索，兼容存于数据保护钥匙串的 profile。本机路径不读取 GitHub 签名 Secrets，也不导出本机私钥。

脚本先重新导出并扫描固定源码、安装锁定依赖和准备构建输入，然后依次生成两个架构的已签名、公证 ZIP 和 DMG。每个架构验完 ZIP CRC 后，收集原始文件与签名回执，并移除本任务独立检出中的可由 ZIP 恢复的临时 App，以控制空间。汇总采用文件系统支持的复制优化，随后上传草稿、核对全部远端字节，触发唯一运行编号对应的双架构原生验收。下载验收证据后生成 `accepted-draft.json`，草稿仍保持未公开。

状态、包和证据默认保存在 `.artifacts/local-draft-v<VERSION>/`，也可用 `--work-dir /absolute/path` 指定。网络上传中断后用同一命令加 `--resume`，只续传相同字节。已完成但尚未收集的构建可根据原收据恢复；没有 Accepted 构建收据的签名或公证中断会停止，须先核对 Apple 提交状态，不能盲目重签。遗留 `release.lock` 须确认对应进程已退出后处理。验收失败应检查已有 run，按失败原因修复或重跑失败 job，再恢复本地等待。请求发出后未找到对应 run 时先核对 Actions，不自动重复触发。

两条路径可以分别体验，但同一版本只应有一套确定的签名产物。测试另一条路径时使用新的已审核版本标签，不能覆盖已有草稿中不同字节的资产。
