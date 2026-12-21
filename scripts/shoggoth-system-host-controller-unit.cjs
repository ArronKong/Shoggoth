#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { SystemHostController } = require("../app/agent-service/system-host-controller");

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function appBundle(root, directory, bundleId, name) {
  const target = path.join(root, directory);
  const contents = path.join(target, "Contents");
  fs.mkdirSync(contents, { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    path.join(contents, "Info.plist"),
    JSON.stringify({
      CFBundleIdentifier: bundleId,
      CFBundleDisplayName: name,
    }),
    { mode: 0o600 },
  );
  return target;
}

function localizedAppName(applicationPath, locale, name) {
  const directory = path.join(applicationPath, "Contents", "Resources", `${locale}.lproj`);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    path.join(directory, "InfoPlist.strings"),
    JSON.stringify({
      CFBundleDisplayName: name,
      CFBundleName: name,
    }),
    { mode: 0o600 },
  );
}

function fixture({ native = false } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-system-host-")));
  fs.chmodSync(root, 0o700);
  const home = path.join(root, "home");
  const userApplications = path.join(home, "Applications");
  const systemApplications = path.join(root, "SystemApplications");
  fs.mkdirSync(userApplications, { recursive: true, mode: 0o700 });
  fs.mkdirSync(systemApplications, { recursive: true, mode: 0o700 });
  const calls = [];
  const host = {
    async openPath(target) {
      calls.push(["openPath", target]);
      return "";
    },
    async openExternal(target) {
      calls.push(["openExternal", target]);
      return true;
    },
    async showItemInFolder(target) {
      calls.push(["showItemInFolder", target]);
      return true;
    },
  };
  const controller = new SystemHostController({
    host,
    platform: "darwin",
    homeDirectory: home,
    applicationRoots: [userApplications, systemApplications],
    folderRoots: [home],
    readPlist: native ? undefined : (target) => JSON.parse(fs.readFileSync(target, "utf8")),
  });
  return {
    root,
    home,
    userApplications,
    systemApplications,
    calls,
    host,
    controller,
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test("陪伴应用列表仅包含可唯一定位的应用名称和包标识", async () => {
  const value = fixture();
  try {
    appBundle(value.systemApplications, "Safari.app", "com.apple.Safari", "Safari");
    appBundle(value.userApplications, "Other.app", "com.example.Duplicate", "Other");
    appBundle(value.systemApplications, "Test.app", "com.example.Duplicate", "Test");
    appBundle(value.userApplications, "Shoggoth.app", "ai.shoggoth.desktop", "Shoggoth");
    assert.deepEqual(await value.controller.companionApplications(), [
      { id: "com.apple.Safari", name: "Safari" },
    ]);
    assert.deepEqual(value.calls, []);
  } finally {
    value.cleanup();
  }
});

test("陪伴模式只接受完整且唯一的本地化应用名", async () => {
  const value = fixture();
  try {
    const quark = appBundle(value.userApplications, "Quark.app", "com.quark.desktop", "Quark");
    localizedAppName(quark, "zh_CN", "夸克浏览器");
    localizedAppName(quark, "ja", "重名");
    const other = appBundle(value.systemApplications, "Other.app", "com.example.Other", "Other");
    localizedAppName(other, "zh_CN", "重名");
    const notes = appBundle(value.systemApplications, "Notes.app", "com.apple.Notes", "Notes");
    const resources = path.join(notes, "Contents", "Resources");
    fs.mkdirSync(resources);
    fs.writeFileSync(
      path.join(resources, "InfoPlist.loctable"),
      JSON.stringify({
        zh_CN: { CFBundleDisplayName: "备忘录", NSMicrophoneUsageDescription: "录音" },
      }),
    );
    assert.equal(await value.controller.companionAlias("备忘录"), "com.apple.Notes");
    assert.equal(await value.controller.companionAlias("录音"), null);
    assert.equal(await value.controller.companionAlias("夸克浏览器"), "com.quark.desktop");
    assert.equal(await value.controller.companionAlias("夸克"), null);
    assert.equal(await value.controller.companionAlias("重名"), null);
    assert.deepEqual(value.calls, []);
  } finally {
    value.cleanup();
  }
});

test("陪伴预读和查找合并，过期重验文件，启动仍查唯一性及授权", async () => {
  const value = fixture({ native: process.platform === "darwin" });
  const { controller, userApplications, systemApplications, calls } = value;
  const now = Date.now;
  try {
    const bundleId = "com.example.First";
    const bundle = appBundle(userApplications, "Example.app", bundleId, "First");
    localizedAppName(bundle, "zh_CN", "甲应用");
    fs.symlinkSync(bundle, path.join(systemApplications, "Linked.app"));
    const task = controller.companionApplications();
    assert.equal(controller.companionApplications(), task);
    assert.equal(controller.needsCompanionCatalog(), false);
    const [rows, alias] = await Promise.all([task, controller.companionAlias("甲应用")]);
    assert.deepEqual(rows, [{ id: bundleId, name: "First" }]);
    assert.equal(alias, bundleId);
    assert.equal(await controller.companionAlias("甲"), null);
    localizedAppName(bundle, "zh_CN", "乙应用");
    assert.equal(await controller.companionAlias("乙应用"), null);
    Date.now = () => now() + 16000;
    assert.equal(controller.needsCompanionCatalog(), true);
    assert.equal(await controller.companionAlias("乙应用"), bundleId);
    assert.equal(await controller.companionAlias("甲应用"), null);
    await assert.rejects(
      controller.launch({ bundleId }, () => {
        throw Error("revoked");
      }),
      /revoked/,
    );
    let checks = 0;
    await controller.launch({ bundleId }, () => checks++);
    appBundle(systemApplications, "Duplicate.app", bundleId, "Second");
    await assert.rejects(
      controller.launch({ bundleId }, () => checks++),
      { code: "SYSTEM_APPLICATION_AMBIGUOUS" },
    );
    assert.equal(checks, 1);
    assert.deepEqual(calls, [["openPath", bundle]]);
  } finally {
    Date.now = now;
    controller.closeCompanionCatalog();
    value.cleanup();
  }
});

test("真实陪伴目录读取放在后台线程，关闭时取消，失败后可再读", async () => {
  if (process.platform !== "darwin") return;
  const value = fixture({ native: true });
  const { controller, systemApplications, calls } = value;
  try {
    const bundleId = "com.example.Read";
    appBundle(systemApplications, "Read.app", bundleId, "Read");
    const pending = controller.companionApplications();
    assert.equal(controller.companionScans.size, 1);
    controller.closeCompanionCatalog();
    await assert.rejects(pending, { code: "SYSTEM_HOST_FAILED" });
    assert.equal(controller.needsCompanionCatalog(), true);
    const next = controller.companionApplications();
    assert.deepEqual(await next, [{ id: bundleId, name: "Read" }]);
    assert.equal(await controller.companionAlias("unused"), null);
    const abort = new AbortController();
    const opening = controller.launch(
      { bundleId },
      () => assert.fail("canceled launch"),
      abort.signal,
    );
    abort.abort();
    await assert.rejects(opening, { code: "SYSTEM_HOST_FAILED" });
    assert.equal(controller.companionScans.size, 0);
    assert.deepEqual(calls, []);
  } finally {
    controller.closeCompanionCatalog();
    value.cleanup();
  }
});

test("陪伴启动在目录读取和打开之间拒绝被替换的身份文件或路径", async () => {
  for (const change of ["replace", "symlink"]) {
    const value = fixture();
    try {
      const bundleId = "com.example.Once";
      const target = appBundle(value.userApplications, "Once.app", bundleId, "Once");
      // The fixture reads the directory now. Dispatch must resume after our
      // replacement and revalidate the exact file from that snapshot.
      const opening = value.controller.launch({ bundleId }, () => {});
      if (change === "replace")
        appBundle(value.userApplications, "Once.app", "com.example.Other", "Other");
      else {
        fs.renameSync(target, target + ".old");
        fs.symlinkSync(target + ".old", target);
      }
      await assert.rejects(opening, {
        code: change === "replace" ? "SYSTEM_APPLICATION_INVALID" : "UNSAFE_SYMLINK",
      });
      assert.deepEqual(value.calls, []);
    } finally {
      value.cleanup();
    }
  }
});

test("应用搜索只返回受信任根中的规范 bundle，并稳定排序", () => {
  const value = fixture();
  try {
    appBundle(value.systemApplications, "Safari.app", "com.apple.Safari", "Safari");
    appBundle(
      value.userApplications,
      "Safari Technology Preview.app",
      "com.apple.SafariTechnologyPreview",
      "Safari Technology Preview",
    );
    fs.symlinkSync(
      path.join(value.systemApplications, "Safari.app"),
      path.join(value.userApplications, "Linked.app"),
    );
    assert.deepEqual(value.controller.search({ query: "safari", limit: 10 }), {
      applications: [
        {
          name: "Safari",
          bundleId: "com.apple.Safari",
          path: path.join(value.systemApplications, "Safari.app"),
        },
        {
          name: "Safari Technology Preview",
          bundleId: "com.apple.SafariTechnologyPreview",
          path: path.join(value.userApplications, "Safari Technology Preview.app"),
        },
      ],
    });
  } finally {
    value.cleanup();
  }
});

test("应用搜索匹配安全读取的本地化名称但仍返回规范 bundle 身份", () => {
  const value = fixture();
  try {
    const quark = appBundle(value.userApplications, "Quark.app", "com.quark.desktop", "Quark");
    localizedAppName(quark, "zh_CN", "夸克");
    const originalReadPlist = value.controller.readPlist;
    let readCount = 0;
    value.controller.readPlist = (target) => {
      readCount += 1;
      return originalReadPlist(target);
    };
    assert.deepEqual(value.controller.search({ query: "夸克", limit: 10 }), {
      applications: [
        {
          name: "Quark",
          bundleId: "com.quark.desktop",
          path: quark,
        },
      ],
    });
    const firstReadCount = readCount;
    assert.equal(value.controller.search({ query: "Quark", limit: 10 }).applications.length, 1);
    assert.equal(readCount, firstReadCount, "短 TTL 内搜索必须复用只读 catalog");
  } finally {
    value.cleanup();
  }
});

test("应用搜索不跟随本地化资源 symlink 或读取 hardlink", () => {
  const value = fixture();
  try {
    const quark = appBundle(value.userApplications, "Quark.app", "com.quark.desktop", "Quark");
    const outside = path.join(value.root, "outside-localized.plist");
    fs.writeFileSync(outside, JSON.stringify({ CFBundleDisplayName: "伪夸克" }), { mode: 0o600 });
    const linkedLocale = path.join(quark, "Contents", "Resources", "zh_CN.lproj");
    const hardlinkedLocale = path.join(quark, "Contents", "Resources", "zh_TW.lproj");
    fs.mkdirSync(linkedLocale, { recursive: true, mode: 0o700 });
    fs.mkdirSync(hardlinkedLocale, { recursive: true, mode: 0o700 });
    fs.symlinkSync(outside, path.join(linkedLocale, "InfoPlist.strings"));
    const table = path.join(value.root, "outside.loctable");
    fs.writeFileSync(table, JSON.stringify({ zh_CN: { CFBundleDisplayName: "伪夸克" } }));
    fs.symlinkSync(table, path.join(quark, "Contents", "Resources", "InfoPlist.loctable"));
    fs.linkSync(outside, path.join(hardlinkedLocale, "InfoPlist.strings"));
    assert.deepEqual(value.controller.search({ query: "伪夸克", limit: 10 }), { applications: [] });
    assert.equal(value.controller.search({ query: "Quark", limit: 10 }).applications.length, 1);
  } finally {
    value.cleanup();
  }
});

test("应用启动支持精确 bundle/path，同一 bundle 多副本固定拒绝猜测", async () => {
  const value = fixture();
  try {
    const safari = appBundle(value.systemApplications, "Safari.app", "com.apple.Safari", "Safari");
    assert.equal((await value.controller.launch({ bundleId: "com.apple.Safari" })).launched, true);
    assert.equal(
      (await value.controller.launch({ applicationPath: safari })).application.path,
      safari,
    );
    assert.deepEqual(value.calls, [
      ["openPath", safari],
      ["openPath", safari],
    ]);
    appBundle(value.userApplications, "Safari Copy.app", "com.apple.Safari", "Safari Copy");
    await assert.rejects(
      () => value.controller.launch({ bundleId: "com.apple.Safari" }),
      (error) => error.code === "SYSTEM_APPLICATION_AMBIGUOUS",
    );
  } finally {
    value.cleanup();
  }
});

test("URL 只允许无凭据 HTTP(S)，危险协议和宿主失败不伪报成功", async () => {
  const value = fixture();
  try {
    assert.deepEqual(await value.controller.openUrl({ url: "https://example.com/a?q=1" }), {
      url: "https://example.com/a?q=1",
      opened: true,
    });
    for (const url of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "https://user:pass@example.com/",
    ]) {
      await assert.rejects(
        () => value.controller.openUrl({ url }),
        (error) => error.code === "SYSTEM_URL_FORBIDDEN",
      );
    }
    value.host.openExternal = async () => "Launch Services rejected the URL";
    await assert.rejects(
      () => value.controller.openUrl({ url: "https://example.com/" }),
      (error) => error.code === "SYSTEM_HOST_FAILED",
    );
  } finally {
    value.cleanup();
  }
});

test("Finder 支持 ~/目录和直接子项选择，拒绝越界、symlink 与 hardlink", async () => {
  const value = fixture();
  try {
    const downloads = path.join(value.home, "Downloads");
    fs.mkdirSync(downloads, { mode: 0o700 });
    const selected = path.join(downloads, "report.txt");
    fs.writeFileSync(selected, "report", { mode: 0o600 });
    assert.deepEqual(
      await value.controller.openFolder({ path: "~/Downloads", select: "report.txt" }),
      {
        path: downloads,
        selected,
        opened: true,
      },
    );
    assert.deepEqual(value.calls, [
      ["openPath", downloads],
      ["showItemInFolder", selected],
    ]);
    const outside = path.join(value.root, "outside");
    fs.mkdirSync(outside, { mode: 0o700 });
    await assert.rejects(
      () => value.controller.openFolder({ path: outside, select: null }),
      (error) => error.code === "SYSTEM_HOST_PATH_INVALID",
    );
    fs.symlinkSync(outside, path.join(value.home, "escape"));
    await assert.rejects(
      () => value.controller.openFolder({ path: path.join(value.home, "escape"), select: null }),
      (error) => error.code === "UNSAFE_SYMLINK",
    );
    fs.linkSync(selected, path.join(downloads, "linked.txt"));
    await assert.rejects(
      () => value.controller.openFolder({ path: downloads, select: "linked.txt" }),
      (error) => error.code === "UNSAFE_HARDLINK",
    );
  } finally {
    value.cleanup();
  }
});

test("非 macOS 平台固定 unavailable，不触碰 Host Adapter", async () => {
  const value = fixture();
  try {
    const controller = new SystemHostController({
      host: value.host,
      platform: "linux",
      homeDirectory: value.home,
      applicationRoots: [value.userApplications],
      folderRoots: [value.home],
      readPlist: () => ({}),
    });
    assert.throws(
      () => controller.search({ query: "Safari", limit: 10 }),
      (error) => error.code === "SYSTEM_HOST_UNSUPPORTED",
    );
    assert.deepEqual(value.calls, []);
  } finally {
    value.cleanup();
  }
});

test("真实 macOS Applications/Cryptex 根可只读发现 Safari", () => {
  if (process.platform !== "darwin") return;
  const controller = new SystemHostController({
    platform: "darwin",
    host: {
      openPath: async () => "",
      openExternal: async () => true,
      showItemInFolder: async () => true,
    },
  });
  const result = controller.search({ query: "com.apple.Safari", limit: 5 });
  assert.equal(
    result.applications.some(
      (application) =>
        application.bundleId === "com.apple.Safari" && path.isAbsolute(application.path),
    ),
    true,
  );
});

(async () => {
  for (const { name, fn } of tests) {
    await fn();
    console.log(`PASS ${name}`);
  }
  console.log(`PASS shoggoth system host controller unit (${tests.length})`);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
