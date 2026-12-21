"use strict";

const semver = require("semver");
const { DEFAULT_NATIVE_RUNTIME_ACCOUNT_ID_BY_RUNTIME } = require("./runtime-account");
const { isRuntimeAvailable } = require("../runtime-availability");

const READ = "runtime.cli.version";
const UPDATE = "runtime.cli.update";
const ERRORS = Object.freeze({
  CLI_VERSION_UNAVAILABLE: "CLI version information is unavailable",
  CLI_UPDATE_BUSY: "This installation is in use",
  CLI_UPDATE_CHANGED: "The CLI installation or available version changed",
  CLI_UPDATE_FAILED: "The original installer could not complete the update",
  STORAGE_FULL: "There is not enough disk space to update the CLI",
  CLI_UPDATE_UNVERIFIED: "The updated CLI version could not be verified",
});
const states = [
  "unchecked",
  "current",
  "ahead",
  "available",
  "manual",
  "check-failed",
  "unknown",
  "missing",
  "updating",
];
const sources = ["npm", "pnpm", "bun", "brew", "vendor", "acp", "unknown"];
const offerId = (value) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const version = (value) =>
  typeof value === "string" && value.length <= 96 && /^\d/u.test(value) && !!semver.valid(value);
const exact = (value, fields) =>
  value &&
  Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).length === fields.length &&
  fields.every((key) => Object.hasOwn(value, key));
function failure(code) {
  return Object.assign(new Error(ERRORS[code] || "Invalid CLI request"), { code });
}
function validateParams(method, input) {
  const update = method === UPDATE;
  if (
    (!update && method !== READ) ||
    !exact(input, ["runtime", update ? "offer" : "check"]) ||
    typeof input.runtime !== "string" ||
    !Object.hasOwn(DEFAULT_NATIVE_RUNTIME_ACCOUNT_ID_BY_RUNTIME, input.runtime) ||
    !isRuntimeAvailable(input.runtime) ||
    !(update ? offerId(input.offer) : ["installed", "latest", "refresh"].includes(input.check))
  ) {
    throw failure("INVALID_PARAMS");
  }
  return input;
}
function validateResult(result) {
  if (
    !exact(result, ["current", "latest", "source", "state", "offer"]) ||
    ![result.current, result.latest].every((v) => v === null || version(v)) ||
    !states.includes(result.state) ||
    !sources.includes(result.source) ||
    !(result.state === "available"
      ? offerId(result.offer) &&
        result.current &&
        result.latest &&
        result.source !== "unknown" &&
        semver.gt(result.latest, result.current)
      : result.offer === null)
  ) {
    throw failure("CLI_VERSION_UNAVAILABLE");
  }
  return result;
}
module.exports = { READ, UPDATE, ERRORS, failure, version, validateParams, validateResult };
