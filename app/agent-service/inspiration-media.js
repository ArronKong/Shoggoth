"use strict";

const path = require("node:path");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { transaction } = require("./inspiration-database");
const { atomicWritePrivateFile, readPrivateFile, readPrivateFileAsync } = require("./private-file");
const { serviceError } = require("./security");
const { PAGE_QUOTE_MIME_TYPE } = require("./page-contract");
const { captureLocalFile, localFileError, readLocalFile } = require("./chat-local-file");

const CHUNK_BYTES = 24 * 1024;
const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
const MAX_CHAT_MEDIA_BYTES = 25 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_ATTACHMENTS = 8;
const ARCHIVE_MIME = "application/vnd.shoggoth.inspiration+zip";
const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
const MIME_EXTENSIONS = Object.freeze({
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/heif": "heif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/wav": "wav",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "application/json": "json",
  [PAGE_QUOTE_MIME_TYPE]: "tsx",
  "application/pdf": "pdf",
  "application/rtf": "rtf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.oasis.opendocument.presentation": "odp",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/zip": "zip",
  "application/octet-stream": "bin",
  [ARCHIVE_MIME]: "zip",
});
const isDocumentType = (mime) => !/^(image|audio|video)\//u.test(mime);
const mediaLimit = (mime, imageAudioBytes = MAX_CHAT_MEDIA_BYTES) =>
  mime === ARCHIVE_MIME
    ? MAX_ARCHIVE_BYTES
    : mime.startsWith("video/") || isDocumentType(mime)
      ? MAX_VIDEO_BYTES
      : imageAudioBytes;
const mediaId = (value) =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value);
const validAttachment = (value) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length ===
    4 + Number(Object.hasOwn(value, "textOffset")) + Number(value.local === true) &&
  mediaId(value.id) &&
  (value.local !== true ||
    (!Object.hasOwn(value, "textOffset") &&
      ![ARCHIVE_MIME, PAGE_QUOTE_MIME_TYPE].includes(value.mimeType))) &&
  (!Object.hasOwn(value, "textOffset") ||
    (Number.isSafeInteger(value.textOffset) &&
      value.textOffset >= 0 &&
      value.textOffset <= 16 * 1024)) &&
  typeof value.name === "string" &&
  value.name.trim().length > 0 &&
  value.name.isWellFormed() &&
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
  !/[\x00-\x1f\x7f]/u.test(value.name) &&
  Buffer.byteLength(JSON.stringify(value.name)) <= 256 &&
  Object.hasOwn(MIME_EXTENSIONS, value.mimeType) &&
  Number.isSafeInteger(value.size) &&
  value.size > 0 &&
  (value.local === true || value.size <= mediaLimit(value.mimeType));
const validAttachments = (value) =>
  Array.isArray(value) &&
  value.length <= MAX_ATTACHMENTS &&
  value.every((item) => validAttachment(item) && item.mimeType !== ARCHIVE_MIME) &&
  new Set(value.map((item) => item.id)).size === value.length;
const validInspirationAttachments = (value) =>
  validAttachments(value) &&
  value.every(
    ({ mimeType, size, local }) => !local && size <= mediaLimit(mimeType, MAX_MEDIA_BYTES),
  );
const attachmentDescriptor = ({ id, name, mimeType, size, local }) => ({
  id,
  name,
  mimeType,
  size,
  ...(local === true ? { local } : {}),
});
const attachmentFields = (value, fields) =>
  value && Object.hasOwn(value, "attachments") ? [...fields, "attachments"] : fields;
const fail = (code = "INSPIRATION_INVALID") => {
  throw serviceError(
    code,
    code === "INSPIRATION_NOT_FOUND" ? "附件不存在或尚未上传完成" : "媒体附件无效",
  );
};

function decodeChunk(content) {
  if (typeof content !== "string" || content.length > (CHUNK_BYTES * 4) / 3 || !content.length)
    fail();
  const data = Buffer.from(content, "base64");
  if (data.toString("base64") !== content) fail();
  return data;
}

function matchesMediaType(data, mime) {
  const head = data.subarray(0, 12);
  // Documents are opaque originals, always delivered as downloads, never rendered as HTML.
  if (isDocumentType(mime))
    return mime !== ARCHIVE_MIME || (head.length >= 4 && head.readUInt32LE(0) === 0x04034b50);
  if (mime === "image/png")
    return head.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  if (mime === "image/jpeg") return head.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"));
  if (mime === "image/gif") return ["GIF87a", "GIF89a"].includes(head.toString("ascii", 0, 6));
  if (mime === "image/webp" || mime === "audio/wav")
    return (
      head.toString("ascii", 0, 4) === "RIFF" &&
      head.toString("ascii", 8, 12) === (mime === "image/webp" ? "WEBP" : "WAVE")
    );
  if (mime === "audio/webm" || mime === "video/webm")
    return head.subarray(0, 4).equals(Buffer.from("1a45dfa3", "hex"));
  if (mime === "audio/ogg") return head.toString("ascii", 0, 4) === "OggS";
  if (mime === "image/heic" || mime === "image/heif")
    return (
      head.toString("ascii", 4, 8) === "ftyp" &&
      ["heic", "heix", "hevc", "hevx", "mif1", "msf1"].includes(head.toString("ascii", 8, 12))
    );
  if (mime === "audio/mp4" || mime === "video/mp4") return head.toString("ascii", 4, 8) === "ftyp";
  if (mime === "video/quicktime")
    return ["ftyp", "moov", "mdat", "wide"].includes(head.toString("ascii", 4, 8));
  return (
    mime === "audio/mpeg" &&
    (head.toString("ascii", 0, 3) === "ID3" || (head[0] === 255 && (head[1] & 224) === 224))
  );
}

const MEDIA_SCHEMA = `
CREATE TABLE inspiration_media (id TEXT PRIMARY KEY, metadata TEXT NOT NULL CHECK(json_valid(metadata)), received INTEGER NOT NULL);
CREATE TABLE inspiration_media_chunks (media_id TEXT NOT NULL REFERENCES inspiration_media(id), offset INTEGER NOT NULL,
  data BLOB NOT NULL, PRIMARY KEY(media_id, offset));
PRAGMA user_version=3;
`;
const ATTACHMENT_FILES_DIRECTORY = "attachment-files";

class InspirationMediaStore {
  constructor(db, paths) {
    this.db = db;
    this.paths = paths;
    this.previewTasks = new Map();
    this.previewQueue = Promise.resolve();
  }

  // Only a checked desktop capture can create one of these handles. The
  // Inbox receives a normal attachment descriptor, never pixels or a path.
  #screens = new Map();

  stageScreen({ sessionKey, operationId, pointer, saveScreenshots, check }, { data, mimeType }) {
    const name = "Companion-" + Date.now() + (mimeType === "image/png" ? ".png" : ".jpg");
    const attachment = { id: randomUUID(), name, mimeType, size: data?.length };
    if (
      !mediaId(sessionKey) ||
      !Buffer.isBuffer(data) ||
      !validAttachment(attachment) ||
      !["image/jpeg", "image/png"].includes(mimeType) ||
      !matchesMediaType(data, mimeType)
    )
      fail();
    const frame = {
      attachment,
      sessionKey,
      operationId,
      pointer,
      data,
      check,
      saveScreenshots,
      saved: false,
    };
    this.#screens.set(attachment.id, frame);
    return frame;
  }

  releaseScreen(id) {
    this.#screens.delete(id);
  }

  screenInput(attachments, sessionKey, operationId, { projecting = false } = {}) {
    if (!operationId || attachments?.length !== 1) return null;
    const [item] = attachments;
    let frame = this.#screens.get(item.id);
    if (!frame && item.name.startsWith("Companion-")) {
      // An accepted chat may resume after a Service restart. A screenshot
      // explicitly reused in another operation is an ordinary attachment.
      let record;
      try {
        record = this.#record(item.id);
      } catch (error) {
        // A stop or restart can drop a transient frame between acceptance
        // and projection. Keep the user text, never a broken image link.
        // Dispatch still fails closed if the bytes are gone.
        if (projecting && error.code === "INSPIRATION_NOT_FOUND")
          return { saved: false, saveScreenshots: false };
        throw error;
      }
      if (record.companionOperationId !== operationId) return null;
      frame = {
        attachment: record.attachment,
        sessionKey: record.companionSessionKey,
        operationId,
        pointer: null,
        saved: true,
        saveScreenshots: true,
      };
    }
    if (!frame) return null;
    if (
      frame.sessionKey !== sessionKey ||
      frame.operationId !== operationId ||
      !require("node:util").isDeepStrictEqual(item, frame.attachment)
    )
      fail();
    return frame;
  }

  screenBytes(frame) {
    return (
      frame.data ||
      Buffer.concat(
        this.db
          .prepare("SELECT data FROM inspiration_media_chunks WHERE media_id=? ORDER BY offset")
          .all(frame.attachment.id)
          .map((row) => row.data),
      )
    );
  }

  // Persist at the same time as the ordinary user message. Failure to save
  // the preview does not require another capture or model invocation.
  commitScreen(frame) {
    if (frame.saved || !frame.saveScreenshots) return;
    const { attachment, data, sessionKey, operationId } = frame;
    try {
      transaction(this.db, () => {
        this.db.prepare("INSERT INTO inspiration_media VALUES (?,?,?)").run(
          attachment.id,
          JSON.stringify({
            ...attachment,
            companionSessionKey: sessionKey,
            companionOperationId: operationId,
          }),
          attachment.size,
        );
        const insert = this.db.prepare("INSERT INTO inspiration_media_chunks VALUES (?,?,?)");
        for (let offset = 0; offset < data.length; offset += CHUNK_BYTES) {
          insert.run(attachment.id, offset, data.subarray(offset, offset + CHUNK_BYTES));
        }
      });
      frame.saved = true;
    } catch {
      frame.saveScreenshots = false;
    }
  }

  discardCompanionImages(sessionKey, imageId = null) {
    if (!mediaId(sessionKey) || (imageId !== null && !mediaId(imageId))) fail();
    transaction(this.db, () => {
      const owned = this.db
        .prepare(
          "SELECT id FROM inspiration_media WHERE json_extract(metadata, '$.companionSessionKey')=? AND (? IS NULL OR id=?)",
        )
        .all(sessionKey, imageId, imageId);
      const chunks = this.db.prepare("DELETE FROM inspiration_media_chunks WHERE media_id=?");
      const metadata = this.db.prepare("DELETE FROM inspiration_media WHERE id=?");
      for (const { id } of owned) {
        chunks.run(id);
        metadata.run(id);
      }
    });
  }

  write({ attachment, offset, content }) {
    if (
      !validAttachment(attachment) ||
      attachment.local ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset % CHUNK_BYTES ||
      offset >= attachment.size
    )
      fail();
    const data = decodeChunk(content);
    if (
      data.length !== Math.min(CHUNK_BYTES, attachment.size - offset) ||
      (offset === 0 && !matchesMediaType(data, attachment.mimeType))
    )
      fail();
    const metadata = JSON.stringify({
      id: attachment.id,
      name: attachment.name,
      mimeType: attachment.mimeType,
      size: attachment.size,
    });
    return transaction(this.db, () => {
      let row = this.db
        .prepare("SELECT metadata,received FROM inspiration_media WHERE id=?")
        .get(attachment.id);
      if (!row) {
        if (offset !== 0) fail();
        this.db
          .prepare("INSERT INTO inspiration_media VALUES (?,?,0)")
          .run(attachment.id, metadata);
        row = { metadata, received: 0 };
      }
      if (row.metadata !== metadata || offset > row.received) fail();
      if (offset < row.received) {
        const previous = this.db
          .prepare("SELECT data FROM inspiration_media_chunks WHERE media_id=? AND offset=?")
          .get(attachment.id, offset);
        if (!previous || !Buffer.from(previous.data).equals(data)) fail();
      } else {
        this.db
          .prepare("INSERT INTO inspiration_media_chunks VALUES (?,?,?)")
          .run(attachment.id, offset, data);
        this.db
          .prepare("UPDATE inspiration_media SET received=? WHERE id=?")
          .run(offset + data.length, attachment.id);
      }
      return { attachment, nextOffset: offset + data.length };
    });
  }

  reference({ id, name, mimeType, path: filename, size: expectedSize }) {
    return captureLocalFile(filename, (fd, size, source) => {
      if (size !== expectedSize) throw localFileError();
      const head = Buffer.alloc(Math.min(size, 12));
      fs.readSync(fd, head, 0, head.length, 0);
      if (
        !Object.hasOwn(MIME_EXTENSIONS, mimeType) ||
        [ARCHIVE_MIME, PAGE_QUOTE_MIME_TYPE].includes(mimeType) ||
        !matchesMediaType(head, mimeType)
      )
        mimeType = "application/octet-stream";
      const attachment = { id, name, mimeType, size, local: true };
      if (!validAttachment(attachment)) throw localFileError();
      this.db
        .prepare("INSERT INTO inspiration_media VALUES (?,?,?)")
        .run(id, JSON.stringify({ ...attachment, source }), size);
      return { attachment };
    });
  }

  #record(id) {
    if (!mediaId(id)) fail();
    const row = this.db
      .prepare("SELECT metadata,received FROM inspiration_media WHERE id=?")
      .get(id);
    if (!row) fail("INSPIRATION_NOT_FOUND");
    const { source, companionSessionKey, companionOperationId, ...attachment } = JSON.parse(
      row.metadata,
    );
    if (
      !validAttachment(attachment) ||
      row.received !== attachment.size ||
      Boolean(source) !== (attachment.local === true)
    )
      fail("INSPIRATION_NOT_FOUND");
    return { attachment, source, companionSessionKey, companionOperationId };
  }

  descriptor(id) {
    return this.#record(id).attachment;
  }

  assertAvailable(attachments, { retain = false } = {}) {
    if (!validAttachments(attachments)) fail();
    const reused = [];
    for (const attachment of attachments) {
      const { attachment: saved, companionSessionKey } = this.#record(attachment.id);
      if (
        saved.local !== attachment.local ||
        Object.keys(saved).some((key) => saved[key] !== attachment[key])
      )
        fail();
      if (retain && companionSessionKey) reused.push(saved);
    }
    // An explicitly reused screenshot follows the normal shared attachment
    // lifetime. Viewing history or opening a preview never transfers ownership.
    for (const saved of reused) {
      this.db
        .prepare("UPDATE inspiration_media SET metadata=? WHERE id=?")
        .run(JSON.stringify(saved), saved.id);
    }
  }

  localPath(attachment) {
    this.assertAvailable([attachment]);
    return this.revealLocalPath(attachment.id);
  }

  revealLocalPath(id) {
    const { source } = this.#record(id);
    if (!source) throw localFileError();
    return readLocalFile(source, () => source.path);
  }

  read({ id, offset }) {
    const { attachment, source } = this.#record(id);
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset % CHUNK_BYTES ||
      offset >= attachment.size
    )
      fail();
    if (source)
      return readLocalFile(source, (fd) => {
        const data = Buffer.alloc(Math.min(CHUNK_BYTES, attachment.size - offset));
        if (fs.readSync(fd, data, 0, data.length, offset) !== data.length) throw localFileError();
        return { attachment, content: data.toString("base64"), nextOffset: offset + data.length };
      });
    const row = this.db
      .prepare("SELECT data FROM inspiration_media_chunks WHERE media_id=? AND offset=?")
      .get(id, offset);
    if (!row) fail("INSPIRATION_NOT_FOUND");
    const data = Buffer.from(row.data);
    return { attachment, content: data.toString("base64"), nextOffset: offset + data.length };
  }

  async readPreview({ id, offset }) {
    const { attachment, source } = this.#record(id);
    const convertible = source
      ? attachment.mimeType.startsWith("image/")
      : ["image/heic", "image/heif", "video/quicktime", "video/mp4"].includes(attachment.mimeType);
    if (!convertible) return this.read({ id, offset });
    if (source) readLocalFile(source, () => {});
    if (!Number.isSafeInteger(offset) || offset < 0 || offset % CHUNK_BYTES) fail();
    const {
      previewPath,
      readPreviewChunk,
      convertPreview,
    } = require("./inspiration-media-preview");
    const file = previewPath(this.paths, attachment);
    const cached = readPreviewChunk(file, attachment, offset);
    if (cached) return cached;
    if (!this.previewTasks.has(id)) {
      // Serialize expensive native conversions; requests for the same asset share the work.
      const task = this.previewQueue
        .catch(() => {})
        .then(async () => {
          const original = source
            ? readLocalFile(source, () => source.path)
            : this.materialize(attachment);
          await convertPreview(original, file, attachment, this.paths);
          if (source) readLocalFile(source, () => {});
        });
      this.previewTasks.set(id, task);
      this.previewQueue = task;
      void task.finally(() => this.previewTasks.delete(id)).catch(() => {});
    }
    await this.previewTasks.get(id);
    return readPreviewChunk(file, attachment, offset);
  }

  filePath(attachment) {
    return path.join(
      this.paths.stateDir,
      ATTACHMENT_FILES_DIRECTORY,
      `${attachment.id}.${MIME_EXTENSIONS[attachment.mimeType]}`,
    );
  }

  #materialization(attachment) {
    if (attachment.local) throw localFileError();
    this.assertAvailable([attachment]);
    const file = this.filePath(attachment);
    const data = Buffer.concat(
      this.db
        .prepare("SELECT data FROM inspiration_media_chunks WHERE media_id=? ORDER BY offset")
        .all(attachment.id)
        .map((row) => row.data),
    );
    return { file, data };
  }

  materialize(attachment) {
    const { file, data } = this.#materialization(attachment);
    // Runtime tools receive only a file generated from the saved bytes, never a user-supplied path.
    let previous;
    try {
      previous = readPrivateFile(file, { maxBytes: MAX_VIDEO_BYTES });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (!previous?.equals(data))
      atomicWritePrivateFile(file, data, { trustedRoot: this.paths.trustedRoot });
    return file;
  }

  async materializeWithDataAsync(attachment) {
    const { file, data } = this.#materialization(attachment);
    let previous;
    try {
      previous = await readPrivateFileAsync(file, { maxBytes: MAX_VIDEO_BYTES });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    this.assertAvailable([attachment]);
    if (!previous?.equals(data))
      atomicWritePrivateFile(file, data, { trustedRoot: this.paths.trustedRoot });
    return { file, data };
  }
}

module.exports = {
  CHUNK_BYTES,
  MAX_MEDIA_BYTES,
  MAX_CHAT_MEDIA_BYTES,
  MAX_VIDEO_BYTES,
  MAX_ATTACHMENTS,
  MEDIA_SCHEMA,
  InspirationMediaStore,
  ATTACHMENT_FILES_DIRECTORY,
  ARCHIVE_MIME,
  MAX_ARCHIVE_BYTES,
  isDocumentType,
  matchesMediaType,
  mediaLimit,
  validAttachment,
  validAttachments,
  validInspirationAttachments,
  attachmentDescriptor,
  attachmentFields,
  mediaId,
  decodeChunk,
};
