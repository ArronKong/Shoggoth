#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { serviceError } = require("../app/agent-service/security");
const {
  cloneShallowOwnData,
  createCanonicalCloner,
  createProtocolErrorFactory,
  createPublicErrorMapper,
  createResponseFrameSizer,
  exactObject,
  jsonlBytes,
  ownDataObject,
  probeOwnDataValue,
  queryForPage,
  validInteger,
  validOpaqueId,
  validRequestId,
  validString,
  validTimestamp,
  validUuid,
} = require("../app/agent-service/service-protocol-common");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

test("service-protocol-common has zero imports from *-service-protocol.js", () => {
  const source = fs.readFileSync(
    path.join(ROOT, "app", "agent-service", "service-protocol-common.js"),
    "utf8",
  );
  assert.equal(/-service-protocol\b/u.test(source), false);
  assert.equal(/\brequire\s*\(/u.test(source), false);
});

test("createProtocolErrorFactory maps known/unknown codes and supports custom error constructor", () => {
  const messages = Object.freeze({
    INVALID_PARAMS: "bad params",
    INTERNAL_ERROR: "internal failure",
  });
  const makeError = createProtocolErrorFactory(messages);
  const known = makeError("INVALID_PARAMS");
  assert.equal(known instanceof Error, true);
  assert.equal(known.code, "INVALID_PARAMS");
  assert.equal(known.message, "bad params");

  const unknown = makeError("NO_SUCH_CODE");
  assert.equal(unknown.code, "INTERNAL_ERROR");
  assert.equal(unknown.message, "internal failure");

  const nonString = makeError(null);
  assert.equal(nonString.code, "INTERNAL_ERROR");

  let customCalls = 0;
  const makeHarnessError = createProtocolErrorFactory(messages, {
    createError: (code, message) => {
      customCalls += 1;
      return serviceError(code, message);
    },
  });
  const harnessErr = makeHarnessError("INVALID_PARAMS");
  assert.equal(customCalls, 1);
  assert.equal(harnessErr.code, "INVALID_PARAMS");
  assert.equal(harnessErr.message, "bad params");
});

test("probeOwnDataValue avoids getters, inherited properties, and throwing proxies", () => {
  assert.deepEqual(probeOwnDataValue(null, "code"), { ok: true, found: false, value: undefined });
  assert.deepEqual(probeOwnDataValue("str", "code"), { ok: true, found: false, value: undefined });
  assert.deepEqual(probeOwnDataValue({ code: "OK" }, "code"), { ok: true, found: true, value: "OK" });

  const inherited = Object.create({ code: "INHERITED" });
  assert.deepEqual(probeOwnDataValue(inherited, "code"), { ok: true, found: false, value: undefined });

  let getterReads = 0;
  const accessorObj = {};
  Object.defineProperty(accessorObj, "code", {
    enumerable: true,
    get() { getterReads += 1; return "SECRET"; },
  });
  assert.deepEqual(probeOwnDataValue(accessorObj, "code"), { ok: true, found: false, value: undefined });
  assert.equal(getterReads, 0);

  const throwingProxy = new Proxy({}, {
    getOwnPropertyDescriptor() { throw new Error("boom"); },
  });
  assert.deepEqual(probeOwnDataValue(throwingProxy, "code"), { ok: false, found: false, value: undefined });
});

test("createPublicErrorMapper handles ownDescriptor, direct, and tryCatch modes with throwing error.code getters", () => {
  const messages = Object.freeze({
    INVALID_PARAMS: "bad params",
    MAPPED_PUBLIC: "mapped public",
    REMAPPED_PRE: "remapped pre",
    EXISTING_CODE: "existing code",
    INTERNAL_ERROR: "internal failure",
  });

  let getterReads = 0;
  const throwingError = new Error("secret");
  Object.defineProperty(throwingError, "code", {
    enumerable: true,
    get() {
      getterReads += 1;
      throw new Error("getter exploded");
    },
  });

  // ownDescriptor mode: never invokes getter, fails closed to INTERNAL_ERROR
  const ownDescriptorMapper = createPublicErrorMapper(messages, {
    codeReadMode: "ownDescriptor",
    directMap: { INTERNAL_FOO: "MAPPED_PUBLIC" },
    resolveCode: (code, ctx) => (code === "DYNAMIC" && ctx?.allow ? "MAPPED_PUBLIC" : undefined),
  });
  const resOwn = ownDescriptorMapper(throwingError);
  assert.equal(Object.isFrozen(resOwn), true);
  assert.deepEqual(resOwn, { code: "INTERNAL_ERROR", message: "internal failure" });
  assert.equal(getterReads, 0);
  assert.deepEqual(ownDescriptorMapper({ code: "INTERNAL_FOO" }), {
    code: "MAPPED_PUBLIC",
    message: "mapped public",
  });
  assert.deepEqual(ownDescriptorMapper({ code: "DYNAMIC" }, { allow: true }), {
    code: "MAPPED_PUBLIC",
    message: "mapped public",
  });

  // direct mode: reads error?.code directly (so throwing getter propagates)
  const directMapper = createPublicErrorMapper(messages, {
    codeReadMode: "direct",
    directMap: { INTERNAL_FOO: "MAPPED_PUBLIC" },
  });
  assert.throws(() => directMapper(throwingError), /getter exploded/u);
  assert.equal(getterReads, 1);
  assert.deepEqual(directMapper({ code: "INTERNAL_FOO" }), {
    code: "MAPPED_PUBLIC",
    message: "mapped public",
  });

  // tryCatch mode: catches throwing getter and supports mapCode overriding existing PUBLIC_MESSAGES keys
  const tryCatchMapper = createPublicErrorMapper(messages, {
    codeReadMode: "tryCatch",
    mapCode: (code) => (code === "EXISTING_CODE" ? "REMAPPED_PRE" : code),
  });
  const resTryCatch = tryCatchMapper(throwingError);
  assert.equal(Object.isFrozen(resTryCatch), true);
  assert.deepEqual(resTryCatch, { code: "INTERNAL_ERROR", message: "internal failure" });
  assert.equal(getterReads, 2);
  assert.deepEqual(tryCatchMapper({ code: "EXISTING_CODE" }), {
    code: "REMAPPED_PRE",
    message: "remapped pre",
  });
});

test("ownDataObject and exactObject enforce rejectUndefined, checkDescriptors, and non-enumerable properties", () => {
  assert.equal(ownDataObject(null), false);
  assert.equal(ownDataObject([]), false);
  assert.equal(ownDataObject(Object.create(null)), false);
  assert.equal(ownDataObject({ [Symbol("s")]: 1 }), false);

  // Undefined property values
  const withUndefined = { a: 1, b: undefined };
  assert.equal(ownDataObject(withUndefined), true);
  assert.equal(ownDataObject(withUndefined, { rejectUndefined: true }), false);
  assert.equal(exactObject(withUndefined, ["a", "b"]), true);
  assert.equal(exactObject(withUndefined, ["a", "b"], { rejectUndefined: true }), false);

  // Non-enumerable properties
  const withNonEnum = { a: 1 };
  Object.defineProperty(withNonEnum, "hidden", { value: 2, enumerable: false });
  assert.equal(ownDataObject(withNonEnum), false);
  assert.equal(exactObject(withNonEnum, ["a"]), false);
  assert.equal(ownDataObject(withNonEnum, { checkDescriptors: false }), true);
  assert.equal(exactObject(withNonEnum, ["a"], { checkDescriptors: false }), true);

  // Accessor properties
  let getterReads = 0;
  const withGetter = {};
  Object.defineProperty(withGetter, "a", {
    enumerable: true,
    get() { getterReads += 1; return 1; },
  });
  assert.equal(ownDataObject(withGetter), false);
  assert.equal(getterReads, 0);
  assert.equal(ownDataObject(withGetter, { checkDescriptors: false }), true);
  assert.equal(getterReads, 0);
});

test("validString, validOpaqueId, validUuid, validTimestamp, validInteger, and validRequestId validate bounds", () => {
  assert.equal(validString("hello", 5), true);
  assert.equal(validString("hello!", 5), false);
  assert.equal(validString("", 5), false);
  assert.equal(validString("", 5, { allowEmpty: true }), true);
  assert.equal(validString(null, 5), false);
  assert.equal(validString(null, 5, { nullable: true }), true);
  assert.equal(validString(null, 5, true), true);
  assert.equal(validString("a\0b", 10), false);
  assert.equal(validString("\uD800", 10), false);
  assert.equal(validString("你好", 6), true);
  assert.equal(validString("你好", 5), false);

  // validOpaqueId: 128-byte default vs 256-char option
  assert.equal(validOpaqueId("a".repeat(128)), true);
  assert.equal(validOpaqueId("a".repeat(129)), false);
  assert.equal(validOpaqueId("a".repeat(256), { maxChars: 256 }), true);
  assert.equal(validOpaqueId("a".repeat(257), { maxChars: 256 }), false);
  assert.equal(validOpaqueId(null, { nullable: true }), true);
  assert.equal(validOpaqueId("-bad"), false);
  assert.equal(validOpaqueId("custom_1", { pattern: /^custom_\d+$/u }), true);
  assert.equal(validOpaqueId("other_1", { pattern: /^custom_\d+$/u }), false);

  assert.equal(validUuid("550e8400-e29b-41d4-a716-446655440000"), true);
  assert.equal(validUuid("not-a-uuid"), false);

  assert.equal(validTimestamp(0), true);
  assert.equal(validTimestamp(-1), false);
  assert.equal(validTimestamp(null), false);
  assert.equal(validTimestamp(null, true), true);

  assert.equal(validInteger(0), true);
  assert.equal(validInteger(-1), false);
  assert.equal(validInteger(5, { min: 1, max: 10 }), true);
  assert.equal(validInteger(0, { min: 1, max: 10 }), false);
  assert.equal(validInteger(11, { min: 1, max: 10 }), false);
  assert.equal(validInteger(null, true), true);

  assert.equal(validRequestId("req-1"), true);
  assert.equal(validRequestId("a".repeat(256)), true);
  assert.equal(validRequestId("a".repeat(257)), false);
  assert.equal(validRequestId(42), true);
  assert.equal(validRequestId(Number.POSITIVE_INFINITY), false);
  assert.equal(validRequestId(null), false);
});

test("createCanonicalCloner enforces depth limits, undefined values, non-enumerable props, and __proto__ safety", () => {
  const fail = () => {
    const err = new Error("invalid");
    err.code = "INVALID";
    throw err;
  };
  const strictClone = createCanonicalCloner({
    maxDepth: 64,
    onInvalid: fail,
    ownDataObjectOptions: { rejectUndefined: true },
    rejectUndefinedArrayItems: true,
  });
  const defaultClone = createCanonicalCloner({
    maxDepth: 64,
    onInvalid: fail,
  });

  // Depth 64 succeeds, depth 65 fails
  let depth64 = "leaf";
  for (let i = 0; i < 64; i += 1) depth64 = { nested: depth64 };
  assert.deepEqual(strictClone(depth64), depth64);

  let depth65 = "leaf";
  for (let i = 0; i < 65; i += 1) depth65 = { nested: depth65 };
  assert.throws(() => strictClone(depth65), { code: "INVALID" });
  assert.throws(() => defaultClone(depth65), { code: "INVALID" });

  // Undefined values in objects and arrays
  assert.throws(() => strictClone({ a: undefined }), { code: "INVALID" });
  assert.throws(() => defaultClone({ a: undefined }), { code: "INVALID" });
  assert.throws(() => strictClone([1, undefined]), { code: "INVALID" });
  assert.throws(() => defaultClone([1, undefined]), { code: "INVALID" });

  // Sparse array & non-enumerable property
  // eslint-disable-next-line no-sparse-arrays
  assert.throws(() => strictClone([1, , 3]), { code: "INVALID" });
  const nonEnumObj = { a: 1 };
  Object.defineProperty(nonEnumObj, "b", { value: 2, enumerable: false });
  assert.throws(() => strictClone(nonEnumObj), { code: "INVALID" });

  // Circular reference
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => strictClone(cyclic), { code: "INVALID" });

  // __proto__ own data property preserved safely without prototype pollution
  const protoInput = JSON.parse('{"__proto__":{"polluted":true},"ok":1}');
  const protoOutput = strictClone(protoInput);
  assert.equal(Object.getPrototypeOf(protoOutput), Object.prototype);
  assert.deepEqual(Object.getOwnPropertyDescriptor(protoOutput, "__proto__").value, { polluted: true });
  assert.equal(({}).polluted, undefined);
});

test("cloneShallowOwnData copies own enumerable data properties", () => {
  const input = { a: 1, b: "two" };
  const cloned = cloneShallowOwnData(input);
  assert.deepEqual(cloned, input);
  assert.notEqual(cloned, input);
});

test("jsonlBytes, createResponseFrameSizer, and queryForPage enforce frame-size limits and check order", () => {
  const fail = (code = "INVALID_FRAME") => {
    const err = new Error(code);
    err.code = code;
    throw err;
  };

  // jsonlBytes string guard
  assert.equal(jsonlBytes({ a: 1 }), Buffer.byteLength('{"a":1}\n', "utf8"));
  assert.throws(() => jsonlBytes(undefined, { onInvalid: fail, requireString: true }), {
    code: "INVALID_FRAME",
  });
  assert.equal(
    jsonlBytes(undefined, { onInvalid: fail, requireString: false }),
    Buffer.byteLength("undefined\n", "utf8"),
  );

  // Domain-style sizer: checks maxFrameBytes BEFORE invalid responseId
  const domainSizer = createResponseFrameSizer({
    maxFrameBytes: 64,
    onInvalid: fail,
    onTooLarge: () => fail("RESPONSE_TOO_LARGE"),
    checkResponseIdFirst: false,
    requireString: true,
  });
  const okBytes = domainSizer("req-1", { ok: 1 });
  assert.equal(okBytes <= 64, true);
  assert.throws(
    () => domainSizer({ bad: "id" }, { payload: "x".repeat(100) }),
    { code: "RESPONSE_TOO_LARGE" },
  );
  assert.throws(
    () => domainSizer({ bad: "id" }, { ok: 1 }),
    { code: "INVALID_FRAME" },
  );

  // Chat-style sizer: checks responseId FIRST
  const chatSizer = createResponseFrameSizer({
    onInvalid: fail,
    checkResponseIdFirst: true,
    requireString: false,
  });
  assert.throws(
    () => chatSizer({ bad: "id" }, { payload: "x".repeat(100) }),
    { code: "INVALID_FRAME" },
  );
  assert.equal(
    chatSizer(null, { a: 1 }),
    Buffer.byteLength('{"id":null,"ok":true,"result":{"a":1}}\n', "utf8"),
  );

  // queryForPage strips cursor without mutating input
  const params = { profileId: "p1", cursor: "abc", limit: 20 };
  const query = queryForPage("kanban.board.list", params);
  assert.deepEqual(query, {
    method: "kanban.board.list",
    params: { profileId: "p1", limit: 20 },
  });
  assert.equal(params.cursor, "abc");
});

console.log(`service-protocol-common unit: ${passed} passed`);
