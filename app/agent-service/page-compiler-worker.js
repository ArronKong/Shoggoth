"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parentPort } = require("node:worker_threads");

// The packaged worker runs inside app.asar. The release uses explicit
// locked compiler inputs in Resources rather than including all UI dependencies.
const sourceRoot = path.resolve(__dirname, "../..");
const compilerRoot =
  path.basename(sourceRoot) === "app.asar"
    ? path.resolve(sourceRoot, "../page-compiler")
    : path.resolve(__dirname, "../manage-ui/node_modules");
const tsModule = require.resolve(path.join(compilerRoot, "typescript"));
const ts = require(tsModule);
const { loadPageSdkDeclaration } = require("./page-sdk-types");

const ALLOWED_MODULES = new Set(["shoggoth/page", "grok/canvas"]);
const FORBIDDEN_COMPONENTS = new Set(["ReplyButton", "WatchCard", "Suggestions"]);
const STANDARD_TAGS = new Map(
  [
    ["main h1", "<Page> 的 title"],
    ["article section header h2 h3 h4 h5 h6", "<Section> 的 heading 或 <Page> 的标题与摘要"],
    ["p", "<Text>"],
    ["aside", "<Callout> 或 <Section>"],
    ["blockquote", "<Quote>"],
    ["pre", "<CodeBlock>"],
    ["hr", "<Divider>"],
    ["ul ol li menu", "<BulletList>、<NumberedList>、<Rows> 或 <Checklist>"],
    ["dl dt dd", "<Properties>"],
    ["table caption col colgroup thead tbody tfoot tr th td", "<Table>"],
    ["nav", "<TableOfContents> 或 <LinkCards>"],
    ["footer", "<Footnote> 或 <Page> 的 sources"],
    ["a", "<TextLink>、<LinkButton> 或 <LinkCards>"],
    ["button", "<Button>、<Segmented> 或 <Toggle>"],
    ["label input textarea", "带 label 的 <Input>、<Toggle>、<Checkbox> 或 <Stepper>"],
    ["select datalist optgroup option", "<Select> 或 <Segmented>"],
    ["details summary", "可折叠的 <Section>"],
    ["dialog", "<Confirm> 或 <Section>"],
    ["meter progress output", "<Bars>、<Metrics> 或 <Status>"],
    ["img picture figure figcaption", "<Image>、<Gallery> 或 <Section> 的 caption"],
    ["audio video source track", "<Audio> 或 <Video>"],
    ["canvas", "<LineChart>、<Bars>、<Columns> 或其他 Page SDK 图表组件"],
  ].flatMap(([tags, component]) => tags.split(" ").map((tag) => [tag, component])),
);
const STANDARD_ROLES = new Map(
  [
    ["heading", "<Section> 的 heading"],
    ["button", "<Button>"],
    ["tab tablist tabpanel radio radiogroup", "<Segmented> 或 <Select>"],
    ["switch checkbox", "<Toggle> 或 <Checkbox>"],
    ["combobox listbox option", "<Select>"],
    ["textbox searchbox spinbutton slider", "<Input> 或 <Stepper>"],
    ["table grid row rowgroup columnheader rowheader cell gridcell", "<Table> 或 <Grid>"],
    ["list listitem", "<BulletList>、<NumberedList> 或 <Rows>"],
    ["navigation link", "<TableOfContents> 或 <TextLink>"],
    ["dialog alertdialog alert status", "<Confirm>、<Callout> 或 <Status>"],
    ["meter progressbar", "<Bars> 或 <Metrics>"],
  ].flatMap(([roles, component]) => roles.split(" ").map((role) => [role, component])),
);
const LAYOUT_STYLE_KEYS = new Set([
  "alignContent",
  "alignItems",
  "columnGap",
  "flexDirection",
  "flexWrap",
  "gap",
  "justifyContent",
  "rowGap",
]);
const FORBIDDEN_IDENTIFIERS = new Set([
  "eval",
  "Function",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "require",
  "process",
]);
const FORBIDDEN_MEMBER_ACCESS = [
  ["window", "top"],
  ["window", "parent"],
  ["window", "opener"],
  ["document", "cookie"],
  ["document", "domain"],
  ["globalThis", "fetch"],
  ["globalThis", "eval"],
];

const TS_LIB_DIR = path.dirname(tsModule);
const REACT_TYPES_DIR = path.join(compilerRoot, "@types/react");
const CSSTYPE_DIR = path.join(compilerRoot, "csstype");
const SDK_DECL_TEXT = loadPageSdkDeclaration();

const cachedFiles = new Map();

function readDiskCached(filePath) {
  if (cachedFiles.has(filePath)) return cachedFiles.get(filePath);
  try {
    const text = fs.readFileSync(filePath, "utf8");
    cachedFiles.set(filePath, text);
    return text;
  } catch {
    cachedFiles.set(filePath, null);
    return null;
  }
}

function posOf(sf, pos) {
  const lc = sf.getLineAndCharacterOfPosition(pos);
  return { line: lc.line + 1, column: lc.character + 1 };
}

function jsxString(initializer) {
  const value =
    initializer && ts.isJsxExpression(initializer) ? initializer.expression : initializer;
  return value && ts.isStringLiteral(value) ? value.text : null;
}

function isLayoutStyle(initializer) {
  const style = initializer && ts.isJsxExpression(initializer) ? initializer.expression : null;
  return (
    style &&
    ts.isObjectLiteralExpression(style) &&
    style.properties.every((property) => {
      if (!ts.isPropertyAssignment(property)) return false;
      const key = property.name;
      if (!ts.isIdentifier(key) && !ts.isStringLiteral(key)) return false;
      return (
        LAYOUT_STYLE_KEYS.has(key.text) ||
        (key.text === "display" &&
          ts.isStringLiteral(property.initializer) &&
          ["flex", "inline-flex"].includes(property.initializer.text))
      );
    })
  );
}

function isJsxTag(node) {
  return ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node);
}

function containsSdkArrow(node, sdkImports, sf) {
  return (
    (isJsxTag(node) && sdkImports.get(node.tagName.getText(sf)) === "SvgArrow") ||
    Boolean(ts.forEachChild(node, (child) => containsSdkArrow(child, sdkImports, sf) || undefined))
  );
}

function standardComponentHint(node, tagName, sdkImports, sf) {
  const replacement = STANDARD_TAGS.get(tagName);
  if (replacement) return `请用 ${replacement} 替换原生 <${tagName}>。`;

  if (
    tagName === "svg" &&
    !containsSdkArrow(ts.isJsxOpeningElement(node) ? node.parent : node, sdkImports, sf)
  ) {
    return "图表和图示请使用 Page SDK 的 LineChart、Bars、Columns、Diagram 等组件。插图用 Image，需要自定义图示时可组合 SvgArrow。";
  }

  for (const prop of node.attributes.properties) {
    if (ts.isJsxSpreadAttribute(prop)) {
      return `请显式声明原生 <${tagName}> 的属性。数据展示和交互由 Page SDK 组件实现。`;
    }
    const name = prop.name.getText(sf);
    if (name === "role") {
      const roles = jsxString(prop.initializer)?.split(/\s+/u) || [];
      const standard = roles.map((role) => STANDARD_ROLES.get(role)).find(Boolean);
      if (standard) return `请用 ${standard} 实现 ${roles.join(" ")}。`;
    }
    if (
      name === "className" ||
      name === "class" ||
      (name === "style" && !isLayoutStyle(prop.initializer))
    ) {
      return `原生 <${tagName}> 只支持简单布局样式。用 Grid 做分栏，Rows 或 Metrics 展示数据，LineChart、Bars 或 Columns 绘制图表。`;
    }
    if (
      /^on[A-Z]/u.test(name) ||
      ["tabIndex", "contentEditable", "dangerouslySetInnerHTML"].includes(name)
    ) {
      return `请用 Button、Segmented、Input 等 Page SDK 组件实现 <${tagName}> 上的交互，并用 JSX 表达页面内容。`;
    }
  }
  return null;
}

function analyzeAstAndPolicy(sf) {
  const errors = [];
  const sdkImports = new Map();
  const referencedAssets = new Set();
  const metadata = {
    title: null,
    summary: null,
    width: "column",
    lang: null,
  };
  let hasDefaultExport = false;
  let pageTag = null;

  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement) || !ALLOWED_MODULES.has(statement.moduleSpecifier.text))
      continue;
    const clause = statement.importClause;
    if (
      !clause ||
      clause.isTypeOnly ||
      !clause.namedBindings ||
      !ts.isNamedImports(clause.namedBindings)
    )
      continue;
    for (const binding of clause.namedBindings.elements) {
      if (!binding.isTypeOnly)
        sdkImports.set(binding.name.text, binding.propertyName?.text || binding.name.text);
    }
  }

  const pushPolicyError = (node, code, message) => {
    const { line, column } = posOf(sf, node.getStart(sf));
    errors.push({ stage: "policy", line, column, code, message });
  };

  function visit(node) {
    // 1. Imports
    if (ts.isImportDeclaration(node)) {
      const modText = ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : "";
      if (!ALLOWED_MODULES.has(modText)) {
        pushPolicyError(
          node,
          "PAGE_IMPORT_FORBIDDEN",
          `只允许从 "shoggoth/page"（或兼容别名 "grok/canvas"）导入，禁止导入 "${modText}"。`,
        );
      } else if (node.importClause) {
        if (node.importClause.name) {
          pushPolicyError(
            node.importClause,
            "PAGE_DEFAULT_IMPORT_FORBIDDEN",
            '请使用命名导入：import { Page, Section, ... } from "shoggoth/page"。',
          );
        }
        const bindings = node.importClause.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) {
          for (const el of bindings.elements) {
            if (el.isTypeOnly || node.importClause.isTypeOnly) continue;
            const orig = el.propertyName ? el.propertyName.text : el.name.text;
            if (FORBIDDEN_COMPONENTS.has(orig)) {
              pushPolicyError(
                el,
                "PAGE_COMPONENT_UNAVAILABLE",
                `组件 "${orig}" 在当前页面环境中不可用（依赖回聊投递），请改用正文、Callout 或本地视图 Button。`,
              );
            }
          }
        } else if (bindings && ts.isNamespaceImport(bindings)) {
          pushPolicyError(
            bindings,
            "PAGE_NAMESPACE_IMPORT_FORBIDDEN",
            "请使用显式命名导入，不要使用 import * as ...。",
          );
        }
      }
    }

    // 2. Dynamic import()
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      pushPolicyError(node, "PAGE_DYNAMIC_IMPORT_FORBIDDEN", "禁止使用动态 import()。");
    }

    // 3. Default export detection
    if (ts.isExportAssignment(node) && !node.isExportEquals) {
      hasDefaultExport = true;
    }
    if (
      (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
      node.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
    ) {
      hasDefaultExport = true;
    }

    // 4. JSX tag & attribute checks + metadata extraction
    if (isJsxTag(node)) {
      const tagName = node.tagName.getText(sf);
      const isSdkPage = sdkImports.get(tagName) === "Page";
      if (isSdkPage) {
        if (pageTag)
          pushPolicyError(node, "PAGE_ROOT_REQUIRED", "请将内容合并到唯一的 Page SDK <Page> 中。");
        pageTag = node;
      }
      if (tagName === "form") {
        pushPolicyError(
          node,
          "PAGE_FORM_FORBIDDEN",
          "页面组件环境禁止使用 <form>，请直接用 useState 驱动视图控件。",
        );
      } else if (["style", "script"].includes(tagName)) {
        pushPolicyError(
          node,
          "PAGE_STANDARD_COMPONENT_REQUIRED",
          "使用 Page SDK 组件和主题，通过 JSX 表达页面内容。",
        );
      } else if (ts.isIdentifier(node.tagName) && /^[a-z]/u.test(tagName)) {
        const hint = standardComponentHint(node, tagName, sdkImports, sf);
        if (hint) pushPolicyError(node, "PAGE_STANDARD_COMPONENT_REQUIRED", hint);
      }
      if (FORBIDDEN_COMPONENTS.has(tagName)) {
        pushPolicyError(
          node,
          "PAGE_COMPONENT_UNAVAILABLE",
          `组件 <${tagName}> 在当前页面环境中不可用。`,
        );
      }
      for (const prop of node.attributes.properties) {
        if (ts.isJsxAttribute(prop)) {
          const attrName = prop.name.getText(sf);
          if (attrName === "onSubmit") {
            pushPolicyError(prop, "PAGE_ONSUBMIT_FORBIDDEN", "禁止使用 onSubmit。");
          }
          if (isSdkPage) {
            const strVal = jsxString(prop.initializer);
            if (strVal !== null) {
              if (attrName === "title") metadata.title = strVal;
              else if (attrName === "summary") metadata.summary = strVal;
              else if (attrName === "width" && ["column", "wide", "full"].includes(strVal)) {
                metadata.width = strVal;
              } else if (attrName === "lang") metadata.lang = strVal;
            }
          }
        }
      }
    }

    // 5. Asset references
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (node.text.startsWith("asset:") && node.text.length > 6) {
        referencedAssets.add(node.text);
      }
    }

    // 6. Dangerous identifiers / member access
    if (ts.isIdentifier(node) && FORBIDDEN_IDENTIFIERS.has(node.text)) {
      const parent = node.parent;
      const isPropName =
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertySignature(parent) && parent.name === node) ||
        ts.isImportSpecifier(parent);
      if (!isPropName) {
        pushPolicyError(node, "PAGE_GLOBAL_FORBIDDEN", `沙箱页面禁止访问全局符号 "${node.text}"。`);
      }
    }

    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const obj = node.expression.text;
      const prop = node.name.text;
      if (FORBIDDEN_MEMBER_ACCESS.some(([o, p]) => o === obj && p === prop)) {
        pushPolicyError(node, "PAGE_GLOBAL_FORBIDDEN", `沙箱页面禁止访问 "${obj}.${prop}"。`);
      }
      if (
        (obj === "React" && prop === "createElement") ||
        (obj === "document" && ["createElement", "createElementNS"].includes(prop))
      ) {
        pushPolicyError(
          node,
          "PAGE_STANDARD_COMPONENT_REQUIRED",
          "通过 JSX 使用 Page SDK 组件，让编译器能校验页面结构。",
        );
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);

  if (!hasDefaultExport) {
    errors.push({
      stage: "policy",
      line: 1,
      column: 1,
      code: "PAGE_MISSING_DEFAULT_EXPORT",
      message: "页面模块必须包含 export default function App() 默认导出。",
    });
  }
  if (!pageTag) {
    pushPolicyError(
      sf,
      "PAGE_ROOT_REQUIRED",
      '请从 "shoggoth/page" 导入 <Page>，并用它包裹页面内容。',
    );
  }

  return {
    errors,
    referencedAssets: Array.from(referencedAssets),
    metadata,
  };
}

function compilePageTsx(source) {
  const startedAt = Date.now();
  if (typeof source !== "string" || !source.trim()) {
    return {
      ok: false,
      diagnostics: [
        {
          stage: "policy",
          line: 1,
          column: 1,
          code: "PAGE_EMPTY_SOURCE",
          message: "源码不能为空。",
        },
      ],
      durationMs: Date.now() - startedAt,
    };
  }
  if (Buffer.byteLength(source, "utf8") > 512 * 1024) {
    return {
      ok: false,
      diagnostics: [
        {
          stage: "policy",
          line: 1,
          column: 1,
          code: "PAGE_TOO_LARGE",
          message: "页面源码超过 512 KiB 上限。",
        },
      ],
      durationMs: Date.now() - startedAt,
    };
  }

  const entryFile = "/virtual/page.canvas.tsx";
  const sdkFile = "/virtual/shoggoth-page.d.ts";
  const sf = ts.createSourceFile(
    entryFile,
    source,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.TSX,
  );

  const astResult = analyzeAstAndPolicy(sf);
  if (astResult.errors.length > 0) {
    return {
      ok: false,
      diagnostics: astResult.errors,
      metadata: astResult.metadata,
      referencedAssets: astResult.referencedAssets,
      durationMs: Date.now() - startedAt,
    };
  }

  const compilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.React,
    jsxFactory: "React.createElement",
    jsxFragmentFactory: "React.Fragment",
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
  };

  const virtualFiles = new Map([
    [entryFile, source],
    [sdkFile, SDK_DECL_TEXT],
  ]);

  const resolveVirtualPath = (fileName) => {
    if (virtualFiles.has(fileName)) return fileName;
    if (fileName.startsWith("/lib/")) {
      return path.join(TS_LIB_DIR, fileName.slice("/lib/".length));
    }
    return fileName;
  };

  const host = {
    getSourceFile(fileName, languageVersion) {
      if (virtualFiles.has(fileName)) {
        return ts.createSourceFile(
          fileName,
          virtualFiles.get(fileName),
          languageVersion,
          true,
          fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
        );
      }
      const diskPath = resolveVirtualPath(fileName);
      const text = readDiskCached(diskPath);
      if (text !== null) {
        return ts.createSourceFile(fileName, text, languageVersion, true);
      }
      return undefined;
    },
    getDefaultLibFileName: () => "/lib/lib.es2022.d.ts",
    getDefaultLibLocation: () => "/lib",
    writeFile: () => {},
    getCurrentDirectory: () => "/virtual",
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists(fileName) {
      if (virtualFiles.has(fileName)) return true;
      const diskPath = resolveVirtualPath(fileName);
      return readDiskCached(diskPath) !== null;
    },
    readFile(fileName) {
      if (virtualFiles.has(fileName)) return virtualFiles.get(fileName);
      return readDiskCached(resolveVirtualPath(fileName)) ?? undefined;
    },
    resolveModuleNames(moduleNames) {
      return moduleNames.map((mod) => {
        if (ALLOWED_MODULES.has(mod)) {
          return { resolvedFileName: sdkFile, isExternalLibraryImport: true };
        }
        if (mod === "react") {
          return {
            resolvedFileName: path.join(REACT_TYPES_DIR, "index.d.ts"),
            isExternalLibraryImport: true,
          };
        }
        if (mod === "csstype") {
          return {
            resolvedFileName: path.join(CSSTYPE_DIR, "index.d.ts"),
            isExternalLibraryImport: true,
          };
        }
        return undefined;
      });
    },
  };

  // Inject React JSX namespace reference in program root so TSX compiles without `import React`
  const reactTypesEntry = path.join(REACT_TYPES_DIR, "index.d.ts");
  const program = ts.createProgram([entryFile, sdkFile, reactTypesEntry], compilerOptions, host);
  const entrySf = program.getSourceFile(entryFile);
  const rawDiagnostics = [
    ...program.getSyntacticDiagnostics(entrySf),
    ...program.getSemanticDiagnostics(entrySf),
  ];

  // Filter benign React-not-in-scope diagnostic since runtime injects React globally
  const diagnostics = rawDiagnostics
    .filter((d) => {
      if (d.code === 2686 || d.code === 2503) {
        const msg = ts.flattenDiagnosticMessageText(d.messageText, "\n");
        if (msg.includes("'React'") || msg.includes("JSX")) return false;
      }
      return true;
    })
    .map((d) => {
      const loc = d.file && d.start !== undefined ? posOf(d.file, d.start) : { line: 1, column: 1 };
      return {
        stage: "type",
        line: loc.line,
        column: loc.column,
        code: `TS${d.code}`,
        message: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
      };
    });

  if (diagnostics.length > 0) {
    return {
      ok: false,
      diagnostics,
      metadata: astResult.metadata,
      referencedAssets: astResult.referencedAssets,
      durationMs: Date.now() - startedAt,
    };
  }

  // Transpile to CJS factory that takes (__runtime) and returns default export
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      jsxFactory: "React.createElement",
      jsxFragmentFactory: "React.Fragment",
      esModuleInterop: true,
    },
    fileName: "page.canvas.tsx",
  });

  const wrappedJs = `(function(__runtime){\n"use strict";\nvar React = __runtime.React;\nvar exports = {};\nvar module = { exports: exports };\nfunction require(id){\n  if (id === "shoggoth/page" || id === "grok/canvas") return __runtime.sdk;\n  throw new Error("Disallowed module: " + id);\n}\n${transpiled.outputText}\nreturn (module.exports && module.exports.default) || exports.default || null;\n})`;

  return {
    ok: true,
    compiledJs: wrappedJs,
    diagnostics: [],
    metadata: astResult.metadata,
    referencedAssets: astResult.referencedAssets,
    durationMs: Date.now() - startedAt,
  };
}

if (parentPort) {
  parentPort.on("message", (msg) => {
    try {
      const result = compilePageTsx(msg.source);
      parentPort.postMessage({ id: msg.id, result });
    } catch (error) {
      parentPort.postMessage({
        id: msg.id,
        result: {
          ok: false,
          diagnostics: [
            {
              stage: "compiler",
              line: 1,
              column: 1,
              code: "PAGE_COMPILER_INTERNAL",
              message: error instanceof Error ? error.message : String(error),
            },
          ],
          durationMs: 0,
        },
      });
    }
  });
}

module.exports = { compilePageTsx };
