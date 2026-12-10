"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { ownDataObject, exactObject, stableJson } = require("../app/core/object-json-helpers");

test("ownDataObject rejects non-plain objects, primitives, arrays, and null-prototype objects", () => {
  for (const invalid of [
    null,
    undefined,
    false,
    true,
    0,
    42,
    "",
    "hello",
    Symbol("s"),
    () => {},
    [],
    [1, 2],
    Object.create(null),
    new Date(),
    new Map(),
    new (class Custom {})(),
  ]) {
    assert.equal(ownDataObject(invalid), false);
    assert.equal(ownDataObject(invalid, { rejectNonEnumerable: true }), false);
    assert.equal(ownDataObject(invalid, { rejectUndefined: true }), false);
    assert.equal(ownDataObject(invalid, { rejectNonEnumerable: true, rejectUndefined: true }), false);
  }
});

test("ownDataObject rejects own symbol keys and accessor descriptors in all modes", () => {
  const sym = Symbol("hidden");
  const withEnumerableSymbol = { a: 1, [sym]: 2 };
  const withNonEnumerableSymbol = { a: 1 };
  Object.defineProperty(withNonEnumerableSymbol, sym, { value: 2, enumerable: false });

  const withGetter = { a: 1 };
  Object.defineProperty(withGetter, "b", { get: () => 2, enumerable: true });

  const withSetter = { a: 1 };
  Object.defineProperty(withSetter, "b", { set() {}, enumerable: true });

  const modes = [
    undefined,
    {},
    { rejectNonEnumerable: true },
    { rejectUndefined: true },
    { rejectNonEnumerable: true, rejectUndefined: true },
  ];
  for (const mode of modes) {
    assert.equal(ownDataObject(withEnumerableSymbol, mode), false);
    assert.equal(ownDataObject(withNonEnumerableSymbol, mode), false);
    assert.equal(ownDataObject(withGetter, mode), false);
    assert.equal(ownDataObject(withSetter, mode), false);
  }
});

test("ownDataObject honors rejectNonEnumerable and rejectUndefined flag combinations", () => {
  const plain = { a: 1, b: "x", c: null };

  const withNonEnum = { a: 1 };
  Object.defineProperty(withNonEnum, "hidden", { value: 2, enumerable: false });

  const withNonEnumAccessor = { a: 1 };
  Object.defineProperty(withNonEnumAccessor, "hidden", { get: () => 2, enumerable: false });

  const withUndefined = { a: 1, b: undefined };

  const withBoth = { a: 1, b: undefined };
  Object.defineProperty(withBoth, "hidden", { value: 2, enumerable: false });

  // Default mode: { rejectNonEnumerable: false, rejectUndefined: false }
  assert.equal(ownDataObject(plain), true);
  assert.equal(ownDataObject(withNonEnum), true);
  assert.equal(ownDataObject(withNonEnumAccessor), true);
  assert.equal(ownDataObject(withUndefined), true);
  assert.equal(ownDataObject(withBoth), true);

  // Strict-key mode: { rejectNonEnumerable: true }
  assert.equal(ownDataObject(plain, { rejectNonEnumerable: true }), true);
  assert.equal(ownDataObject(withNonEnum, { rejectNonEnumerable: true }), false);
  assert.equal(ownDataObject(withNonEnumAccessor, { rejectNonEnumerable: true }), false);
  assert.equal(ownDataObject(withUndefined, { rejectNonEnumerable: true }), true);
  assert.equal(ownDataObject(withBoth, { rejectNonEnumerable: true }), false);

  // Defined-value mode: { rejectUndefined: true }
  assert.equal(ownDataObject(plain, { rejectUndefined: true }), true);
  assert.equal(ownDataObject(withNonEnum, { rejectUndefined: true }), true);
  assert.equal(ownDataObject(withUndefined, { rejectUndefined: true }), false);
  assert.equal(ownDataObject(withBoth, { rejectUndefined: true }), false);

  // Combined strict mode: { rejectNonEnumerable: true, rejectUndefined: true }
  assert.equal(ownDataObject(plain, { rejectNonEnumerable: true, rejectUndefined: true }), true);
  assert.equal(ownDataObject(withNonEnum, { rejectNonEnumerable: true, rejectUndefined: true }), false);
  assert.equal(ownDataObject(withUndefined, { rejectNonEnumerable: true, rejectUndefined: true }), false);
  assert.equal(ownDataObject(withBoth, { rejectNonEnumerable: true, rejectUndefined: true }), false);
});

test("exactObject default mode checks plain Object.prototype and exact own key set", () => {
  assert.equal(exactObject({ a: 1, b: 2 }, ["a", "b"]), true);
  assert.equal(exactObject({}, []), true);
  assert.equal(exactObject({ a: 1 }, ["a", "b"]), false);
  assert.equal(exactObject({ a: 1, b: 2, c: 3 }, ["a", "b"]), false);
  assert.equal(exactObject({ a: 1, c: 2 }, ["a", "b"]), false);
  assert.equal(exactObject({ a: 1 }, ["toString"]), false);
  assert.equal(exactObject(null, []), false);
  assert.equal(exactObject(undefined, []), false);
  assert.equal(exactObject([], []), false);

  const nullProto = Object.assign(Object.create(null), { a: 1 });
  assert.equal(exactObject(nullProto, ["a"]), false);

  // Default mode does not run ownDataObject checks (accepts getter, symbol, undefined, non-enumerable)
  const withGetter = {};
  Object.defineProperty(withGetter, "a", { get: () => 1, enumerable: true });
  assert.equal(exactObject(withGetter, ["a"]), true);

  const sym = Symbol("s");
  assert.equal(exactObject({ a: 1, [sym]: 2 }, ["a"]), true);
  assert.equal(exactObject({ a: undefined }, ["a"]), true);
});

test("exactObject strict mode delegates to ownDataObject with all option flags", () => {
  const sym = Symbol("s");
  const withSymbol = { a: 1, [sym]: 2 };
  const withGetter = {};
  Object.defineProperty(withGetter, "a", { get: () => 1, enumerable: true });
  const withNonEnum = { a: 1 };
  Object.defineProperty(withNonEnum, "hidden", { value: 2, enumerable: false });
  const withUndefined = { a: undefined };

  // { ownData: true }
  assert.equal(exactObject({ a: 1, b: 2 }, ["a", "b"], { ownData: true }), true);
  assert.equal(exactObject({ a: 1 }, ["a", "b"], { ownData: true }), false);
  assert.equal(exactObject(withSymbol, ["a"], { ownData: true }), false);
  assert.equal(exactObject(withGetter, ["a"], { ownData: true }), false);
  assert.equal(exactObject(withNonEnum, ["a"], { ownData: true }), true);
  assert.equal(exactObject(withUndefined, ["a"], { ownData: true }), true);

  // { ownData: true, rejectNonEnumerable: true }
  assert.equal(exactObject(withNonEnum, ["a"], { ownData: true, rejectNonEnumerable: true }), false);
  assert.equal(exactObject(withUndefined, ["a"], { ownData: true, rejectNonEnumerable: true }), true);

  // { ownData: true, rejectUndefined: true }
  assert.equal(exactObject(withNonEnum, ["a"], { ownData: true, rejectUndefined: true }), true);
  assert.equal(exactObject(withUndefined, ["a"], { ownData: true, rejectUndefined: true }), false);

  // { ownData: true, rejectNonEnumerable: true, rejectUndefined: true }
  assert.equal(exactObject({ a: 1 }, ["a"], { ownData: true, rejectNonEnumerable: true, rejectUndefined: true }), true);
  assert.equal(exactObject(withNonEnum, ["a"], { ownData: true, rejectNonEnumerable: true, rejectUndefined: true }), false);
  assert.equal(exactObject(withUndefined, ["a"], { ownData: true, rejectNonEnumerable: true, rejectUndefined: true }), false);
});

test("stableJson produces deterministic recursively sorted JSON", () => {
  assert.equal(stableJson(null), "null");
  assert.equal(stableJson(true), "true");
  assert.equal(stableJson(false), "false");
  assert.equal(stableJson(0), "0");
  assert.equal(stableJson(3.14), "3.14");
  assert.equal(stableJson("hello \"world\""), "\"hello \\\"world\\\"\"");
  assert.equal(stableJson(undefined), undefined);

  assert.equal(stableJson([]), "[]");
  assert.equal(stableJson({}), "{}");
  assert.equal(stableJson([3, 1, 2]), "[3,1,2]");

  const a = { z: 1, a: { d: 4, b: [true, { y: "2", x: "1" }] }, m: null };
  const b = { m: null, a: { b: [true, { x: "1", y: "2" }], d: 4 }, z: 1 };
  const expected = "{\"a\":{\"b\":[true,{\"x\":\"1\",\"y\":\"2\"}],\"d\":4},\"m\":null,\"z\":1}";
  assert.equal(stableJson(a), expected);
  assert.equal(stableJson(b), expected);

  const nullProto = Object.assign(Object.create(null), { b: 2, a: 1 });
  assert.equal(stableJson(nullProto), "{\"a\":1,\"b\":2}");
});
