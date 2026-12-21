"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const yaml = require("js-yaml");
const { hasEnabledEntitlement } = require("./packaged-renderer-signature.cjs");

const jitEntitlement = "com.apple.security.cs.allow-jit";
const displayEntry = `[Dict]\n\t[Key] ${jitEntitlement}\n\t[Value]\n\t\t`;
assert.equal(hasEnabledEntitlement(`${displayEntry}[Bool] true\n`, jitEntitlement), true);
assert.equal(hasEnabledEntitlement(`${displayEntry}[Bool] false\n`, jitEntitlement), false);
assert.equal(hasEnabledEntitlement(`${displayEntry}[String] true\n`, jitEntitlement), false);
if (process.platform === "darwin") {
  const legacyEntitlements = value => `<?xml version="1.0"?>\n<plist version="1.0"><dict>
    <key>${jitEntitlement}</key>${value}<key>unrelated</key><data>YQ==</data>
    </dict></plist>`;
  assert.equal(hasEnabledEntitlement(legacyEntitlements("<true/>"), jitEntitlement), true);
  assert.equal(hasEnabledEntitlement(legacyEntitlements("<false/>"), jitEntitlement), false);
  assert.equal(hasEnabledEntitlement(legacyEntitlements("<string>true</string>"), jitEntitlement), false);
  assert.equal(hasEnabledEntitlement(legacyEntitlements("<true/>"), `${jitEntitlement}-unknown`), false);
}

const root = path.resolve(__dirname, "..");
const builder = yaml.load(fs.readFileSync(path.join(root, "electron-builder.yml"), "utf8"));
assert.deepEqual(builder.publish, {
  provider: "github",
  owner: "ArronKong",
  repo: "Shoggoth",
  releaseType: "draft",
});
for (const moduleName of ["electron-updater", "builder-util-runtime", "fs-extra", "tiny-typed-emitter"]) {
  assert.ok(builder.files.includes(`node_modules/${moduleName}/**/*`), `${moduleName} must be packaged`);
}
assert.ok(builder.mac.target.some((target) => target.target === "zip"
  && target.arch.includes("arm64") && target.arch.includes("x64")));

const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "release.yml"), "utf8");
assert.deepEqual(Object.keys(yaml.load(workflow).on), ["workflow_dispatch"],
  "signed release must require a deliberate manual trigger");
const release = yaml.load(workflow);
assert.deepEqual(release.permissions, { contents: "read" });
assert.equal(release.concurrency.group, "shoggoth-release-${{ inputs.tag }}");
assert.equal(release.jobs.build.strategy["fail-fast"], false);
assert.deepEqual(release.jobs.build.strategy.matrix.include.map(row => [row.arch, row.runner]),
  [["arm64", "macos-latest"], ["x64", "macos-15-intel"]]);
assert.deepEqual(release.jobs.build.needs, ["validate", "source-ci"]);
assert.equal(release.jobs["source-ci"].uses, "./.github/workflows/ci.yml");
assert.equal(release.jobs["source-ci"].if, "needs.validate.outputs.source_ci_run_id == ''");
assert.deepEqual(release.jobs["source-ci"].permissions, { contents: "read", actions: "read", "pull-requests": "read" });
assert.equal(release.jobs.validate.permissions.actions, "read");
assert.equal(release.jobs.validate.permissions["pull-requests"], "read");
assert.equal(release.jobs.validate.outputs.source_ci_run_id, "${{ steps.existing-ci.outputs.run_id }}");
assert.equal(release.jobs.validate.steps.find(step => step.id === "existing-ci").run, "node scripts/release-source-ci.cjs");
assert.match(release.jobs.build.if, /needs\.source-ci\.result == 'skipped' && needs\.validate\.outputs\.source_ci_run_id != ''/u);
assert.equal(release.jobs["native-verification"].uses, "./.github/workflows/verify-signed-draft.yml");
assert.deepEqual(release.jobs.draft.permissions, { contents: "write", actions: "read", "id-token": "write", attestations: "write" });
for (const [name, job] of Object.entries(release.jobs)) {
  if (name === "draft") continue;
  assert.equal(job.permissions?.["id-token"], undefined, `${name} must not grant id-token permission`);
  assert.equal(job.permissions?.attestations, undefined, `${name} must not grant attestations permission`);
}
const draftSteps = release.jobs.draft.steps;
const verifyBytesIndex = draftSteps.findIndex(step => step.name === "Verify all uploaded bytes");
const attestStepIndex = draftSteps.findIndex(step => step.uses?.startsWith("actions/attest-build-provenance@"));
assert.ok(verifyBytesIndex >= 0 && attestStepIndex > verifyBytesIndex,
  "Build provenance attestation must run after byte verification in draft");
const attestStep = draftSteps[attestStepIndex];
assert.match(attestStep.uses, /^actions\/attest-build-provenance@[a-f0-9]{40}$/u);
assert.notEqual(attestStep["continue-on-error"], true, "Attestation failures must fail the draft job");
const attestedSubjects = String(attestStep.with?.["subject-path"] || "").trim().split(/\r?\n/u).map(line => line.trim());
assert.deepEqual(attestedSubjects, [
  "dist/*.dmg",
  "dist/*.zip",
  "dist/*.zip.blockmap",
  "dist/latest-mac.yml",
  "dist/SHA256SUMS.txt",
]);
assert.deepEqual(release.jobs["accepted-draft"].needs, ["validate", "draft", "native-verification"]);
assert.equal(release.on.workflow_dispatch.inputs.release_mode.default, "draft");
assert.deepEqual(release.on.workflow_dispatch.inputs.release_mode.options, ["draft", "publish"]);
assert.match(release.jobs.publish.if, /inputs\.release_mode == 'publish'/u);
assert.deepEqual(release.jobs.publish.needs, ["validate", "draft", "accepted-draft"]);
assert.deepEqual(release.jobs.publish.concurrency, { group: "shoggoth-release-publication", "cancel-in-progress": false },
  "Serialize publication across versions before checking and updating Latest");
assert.deepEqual(release.jobs.publish.permissions, { contents: "write", actions: "read", "pull-requests": "read" });
assert.ok(!release.jobs.publish.environment && !release.jobs.publish.env.MACOS_CERTIFICATE_BASE64,
  "Publication must not load signing credentials");
const publicationSteps = release.jobs.publish.steps.map(step => step.run || "").join("\n");
assert.match(publicationSteps, /dependency-audit-policy\.cjs --output publication\/audit-root\.json/u);
assert.match(publicationSteps, /dependency-audit-policy\.cjs --directory app\/manage-ui --output publication\/audit-ui\.json/u);
assert.match(publicationSteps, /release-publication\.cjs publish/u);
assert.equal(release.jobs.publish.outputs.receipt_artifact, "${{ steps.publish.outputs.receipt_artifact }}");
const verification = release.jobs["verify-public"];
assert.deepEqual(verification.needs, ["validate", "publish"]);
assert.deepEqual(verification.permissions, { contents: "read" });
assert.ok(!verification.environment);
assert.equal(verification.steps.find(step => step.uses?.startsWith("actions/download-artifact")).with.name,
  "${{ needs.publish.outputs.receipt_artifact }}");
assert.equal(verification.steps.find(step => step.name === "Verify anonymous downloads for the published release").run,
  "node scripts/release-publication.cjs verify-public");
for (const name of ["build", "draft", "native-verification", "accepted-draft", "publish", "verify-public"]) {
  const job = release.jobs[name];
  assert.match(job.if, /^!cancelled\(\)/u);
  for (const dependency of job.needs) {
    assert.ok(job.if.includes(`needs.${dependency}.result == 'success'`), `${name} requires ${dependency} success`);
  }
}
assert.equal(release.jobs.build.env.SHOGGOTH_CODESIGN_MODE, "developer-id");
assert.equal(release.jobs.build.env.SHOGGOTH_EXPECT_NOTARIZED, "1");
assert.equal(release.jobs.build.environment, "macos-signing");
assert.equal(release.jobs.build.env.DEVELOPER_DIR, "/Applications/Xcode_26.3.app/Contents/Developer");
const buildSteps = release.jobs.build.steps;
const importStep = buildSteps.find(step => step.name === "Import Developer ID certificate and Notary credentials");
const packageStepIndex = buildSteps.findIndex(step => step.run === "node scripts/release-build.cjs");
assert.ok(buildSteps.indexOf(importStep) < packageStepIndex, "Signing readiness must fail before packaging");
assert.match(importStep.run, /'find-identity', '-v', '-p', 'codesigning'/u);
assert.match(importStep.run, /codesign --verify --strict/u);
assert.match(importStep.run, /shoggoth-keychain-search-list\.json/u);
assert.doesNotMatch(importStep.run, /add-trusted-cert|trustRoot|trustAsRoot/u);
const cleanupStep = buildSteps.find(step => step.name === "Remove temporary signing credentials");
assert.equal(cleanupStep.if, "always()");
assert.match(cleanupStep.run, /'list-keychains', '-d', 'user', '-s'/u);
assert.match(cleanupStep.run, /security delete-keychain/u);
for (const workflowName of ["release.yml", "verify-signed-draft.yml", "ci.yml", "release-recovery.yml"]) {
  const parsed = yaml.load(fs.readFileSync(path.join(root, ".github/workflows", workflowName), "utf8"));
  for (const job of Object.values(parsed.jobs)) for (const step of job.steps || []) {
    if (step.uses) assert.match(step.uses, /^actions\/[a-z-]+@[a-f0-9]{40}$/u, "Release actions must pin immutable commits");
  }
}
const recovery = yaml.load(fs.readFileSync(path.join(root, ".github/workflows/release-recovery.yml"), "utf8"));
assert.deepEqual(recovery.on, { workflow_run: { workflows: ["Signed macOS draft", "CI"], types: ["completed"] } });
assert.deepEqual(recovery.permissions, { contents: "read", actions: "write", checks: "read", "pull-requests": "read" });
assert.match(recovery.jobs.recover.if, /head_repository\.full_name == github\.repository/u);
assert.match(recovery.jobs.recover.if, /event == 'pull_request'.*startsWith\(github\.event\.workflow_run\.head_branch, 'codex\/release-v'\)/su);
assert.equal(recovery.jobs.recover.steps[0].with.ref, "${{ github.sha }}", "Recovery must execute trusted default-branch code");
assert.equal(recovery.jobs.recover.steps[0].with["persist-credentials"], false);
assert.ok(!recovery.jobs.recover.environment, "Recovery cannot read the signing environment");
assert.ok(!JSON.stringify(recovery).includes("secrets."));
assert.ok(recovery.jobs.recover.steps.at(-1).with.name.includes("observer-${{ github.run_attempt }}"),
  "A controller rerun must preserve earlier recovery receipts without an artifact-name collision");
const ci = yaml.load(fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8"));
assert.deepEqual(ci.on.push, { "branches-ignore": ["codex/release-v*"] }, "Release branches use the PR CI and tags use release.yml");
const prReuse = ci.jobs["reviewed-pr-ci"];
assert.equal(prReuse.if, "github.event_name == 'push' && github.ref == 'refs/heads/main'");
assert.deepEqual(prReuse.permissions, release.jobs["source-ci"].permissions);
assert.equal(prReuse.steps.at(-1).run, "node scripts/release-source-ci.cjs --pull-request-only");
const ciTimeouts = {
  "isolated-checks": {
    job: 60,
    steps: {
      "Prepare sandboxed Linux desktop fixtures": 5,
      "Native context handoff and lifecycle recovery": 20,
    },
  },
  "macos-hook-checks": {
    job: 45,
    steps: {
      "Native chat recovery and group re-entry in Electron": 15,
      "Actual Pi tool loop with controlled model input": 10,
    },
  },
};
for (const name of ["isolated-checks", "macos-hook-checks"]) {
  const job = ci.jobs[name];
  const expectedTimeouts = ciTimeouts[name];
  assert.equal(job.needs, "reviewed-pr-ci");
  assert.match(job.if, /needs\.reviewed-pr-ci\.result != 'success' \|\| needs\.reviewed-pr-ci\.outputs\.run_id == ''/u);
  assert.ok(Number.isInteger(job["timeout-minutes"]) && job["timeout-minutes"] > 0,
    `${name} must declare a positive integer timeout-minutes`);
  assert.equal(job["timeout-minutes"], expectedTimeouts.job);
  for (const [stepName, expectedMinutes] of Object.entries(expectedTimeouts.steps)) {
    const step = job.steps.find(candidate => candidate.name === stepName);
    assert.ok(step, `${name} must include step ${stepName}`);
    assert.ok(Number.isInteger(step["timeout-minutes"]) && step["timeout-minutes"] > 0 && step["timeout-minutes"] < job["timeout-minutes"],
      `${name} step ${stepName} must declare a positive integer timeout-minutes below the job limit`);
    assert.equal(step["timeout-minutes"], expectedMinutes);
  }
  assert.match(job.steps.find(step => step.id === "pr-tree").run, /git rev-parse HEAD.*GITHUB_SHA/u);
  assert.equal(job.steps.find(step => step.name?.startsWith("Tested PR #")).if, "github.event_name == 'pull_request'");
}
assert.ok(ci.on.workflow_call !== undefined && ci.on.pull_request !== undefined);
assert.match(workflow, /node scripts\/release-build\.cjs/u);
const build = fs.readFileSync(path.join(root, "scripts/release-build.cjs"), "utf8");
for (const gate of ["electron-builder", '"--publish", "never"', "shoggoth-host-capability-coverage-unit.cjs", "shoggoth-source-parity.cjs",
  "verify-app-update-release.mjs", "create-macos-dmg.mjs", "await notarizeArchive(dmg, receiptPath,",
  'runStapler("staple", dmg)', 'runStapler("validate", dmg)',
  '"/usr/bin/hdiutil", ["verify"', "recordBuild("]) assert.ok(build.includes(gate));
assert.match(workflow, /release-draft\.cjs confirm/u);
assert.doesNotMatch(workflow, /--draft=false|--publish always|--clobber/u);
const native = yaml.load(fs.readFileSync(path.join(root, ".github/workflows/verify-signed-draft.yml"), "utf8"));
assert.equal(native.jobs.macos.env.DEVELOPER_DIR, release.jobs.build.env.DEVELOPER_DIR);
assert.ok(native.on.workflow_dispatch && native.on.workflow_call);
for (const steps of [buildSteps, native.jobs.macos.steps]) {
  const transport = steps.find(step => step.name === "Use TCP HTTPS on the hosted Intel runner");
  assert.equal(transport.if, "matrix.arch == 'x64'");
  assert.match(transport.run, /test "\$RUNNER_ENVIRONMENT" = github-hosted/u);
  assert.match(transport.run, /pfctl -a com\.apple\/shoggoth-notary -f -/u);
  assert.doesNotMatch(transport.run, /pfctl -f -/u, "Do not replace the runner's root firewall rules");
  const restore = steps.find(step => step.name === "Remove the hosted Intel transport workaround");
  assert.equal(restore.if, "always() && matrix.arch == 'x64'");
  assert.match(restore.run, /pfctl -X "\$PF_REFERENCE"/u);
}
const nativeSteps = native.jobs.macos.steps.map(step => step.run || "").join("\n");
const harness = native.jobs.macos.steps.find(step => step.name === "Verify first-launch harness and preserve tagged product source");
assert.equal(harness["timeout-minutes"], 6);
assert.match(harness.run, /timeout: 210000/u);
assert.match(harness.run, /unitTestsPassed: false.*first-launch-self-test-timeout/u);
assert.equal(native.jobs.macos.steps.find(step => step.name === "Preserve first-launch evidence").with["if-no-files-found"], "error");
assert.match(nativeSteps, /node scripts\/release-native-download\.cjs/u);
for (const gate of ["shoggoth-packaged-runtime-smoke.mjs", "shoggoth-memory-e5-packaged.cjs",
  "shoggoth-quarantined-first-launch.cjs", "release-stapler.cjs validate", "codesign --verify --deep --strict",
  "verify-app-update-release.mjs", "spctl --assess", "hdiutil verify"]) assert.ok(nativeSteps.includes(gate));
console.log("App update release contract unit: PASS");
