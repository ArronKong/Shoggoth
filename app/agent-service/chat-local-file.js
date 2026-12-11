"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { serviceError } = require("./security");
const LOCAL_FILE_READ_INSTRUCTIONS =
  "Use the referenced paths to read the files. If additional read access is required, request approval for the exact file through your Runtime's permission flow. Respect the user's decision. If the file remains unavailable, tell the user.";

function localFileError() {
  return Object.assign(
    serviceError(
      "CHAT_LOCAL_FILE_UNREADABLE",
      require("./chat-error-messages.json").chatRequests.CHAT_LOCAL_FILE_UNREADABLE,
    ),
    { admissionAccepted: false },
  );
}

function validLocalFilePath(value) {
  return (
    typeof value === "string" &&
    value.isWellFormed() &&
    path.isAbsolute(value) &&
    Buffer.byteLength(value) <= 4096 &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
    !/[\x00-\x1f\x7f]/u.test(value)
  );
}

function withLocalFile(filename, callback) {
  let fd;
  let stat;
  try {
    if (!validLocalFilePath(filename) || fs.realpathSync(filename) !== filename)
      throw localFileError();
    fd = fs.openSync(
      filename,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.size <= 0n || stat.size > BigInt(Number.MAX_SAFE_INTEGER))
      throw localFileError();
  } catch {
    if (fd !== undefined) fs.closeSync(fd);
    throw localFileError();
  }
  try {
    return callback(fd, stat);
  } finally {
    fs.closeSync(fd);
  }
}

function fileIdentity(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

function captureLocalFile(filename, callback) {
  if (!validLocalFilePath(filename)) throw localFileError();
  let real;
  try {
    real = fs.realpathSync(filename);
  } catch {
    throw localFileError();
  }
  return withLocalFile(real, (fd, stat) =>
    callback(fd, Number(stat.size), { path: real, identity: fileIdentity(stat) }),
  );
}

function readLocalFile(source, callback) {
  return withLocalFile(source?.path, (fd, stat) => {
    if (fileIdentity(stat) !== source.identity) throw localFileError();
    return callback(fd);
  });
}

module.exports = {
  captureLocalFile,
  localFileError,
  readLocalFile,
  validLocalFilePath,
  LOCAL_FILE_READ_INSTRUCTIONS,
};
