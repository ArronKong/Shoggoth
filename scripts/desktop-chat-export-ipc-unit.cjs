'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  CHANNEL,
  MAX_CHAT_EXPORT_BYTES,
  registerDesktopChatExportIpc,
} = require('../app/desktop-chat-export-ipc');

for (const surface of ['main', 'desktop']) {
  test(`${surface} chat export validates caller frame, extensions, payload size, honors cancellation, and writes atomically`, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shg-chat-export-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const mdTarget = path.join(root, 'research-assistant.md');
    const jsonTarget = path.join(root, 'research-assistant.json');
    await fs.writeFile(mdTarget, 'existing-markdown');

    let closed = false;
    const mainFrame = {};
    const window = {
      isDestroyed: () => closed,
      webContents: { mainFrame, isDestroyed: () => false },
    };
    const otherWindow = {
      isDestroyed: () => false,
      webContents: { mainFrame: {}, isDestroyed: () => false },
      show() {
        assert.fail('exporting from one window must not show the other');
      },
    };
    const event = { sender: window.webContents, senderFrame: mainFrame };

    let handler;
    let canceled = true;
    let calls = 0;
    let chosen = mdTarget;
    let lastOptions = null;
    let closeDuringDialog = false;

    const dispose = registerDesktopChatExportIpc({
      getMainWindow: () => (surface === 'main' ? window : otherWindow),
      getDesktopWindow: () => (surface === 'desktop' ? window : otherWindow),
      ipcMain: {
        handle(channel, fn) {
          assert.equal(channel, CHANNEL);
          handler = fn;
        },
        removeHandler() {},
      },
      dialog: {
        async showSaveDialog(owner, options) {
          assert.equal(owner, window, 'the caller owns the native save dialog');
          calls++;
          lastOptions = options;
          if (closeDuringDialog) closed = true;
          return { canceled, filePath: chosen };
        },
      },
    });

    const mdInput = { name: 'research-assistant.md', content: '# Research Assistant\n\nHello world\n' };
    const jsonInput = { name: 'research-assistant.json', content: JSON.stringify({ format: 'shoggoth.chat-export', version: 1 }) };

    // Untrusted frame / sender checks
    assert.deepEqual(await handler({ ...event, senderFrame: {} }, mdInput), { ok: false, error: 'PRIVILEGED_RENDERER_REQUIRED' });
    assert.deepEqual(await handler({ ...event, sender: {} }, mdInput), { ok: false, error: 'PRIVILEGED_RENDERER_REQUIRED' });
    assert.equal(calls, 0);

    // Invalid filename & extension checks
    assert.deepEqual(await handler(event, { ...mdInput, name: '../escape.md' }), { ok: false, error: 'INVALID_EXPORT' });
    assert.deepEqual(await handler(event, { ...mdInput, name: 'nested/file.md' }), { ok: false, error: 'INVALID_EXPORT' });
    assert.deepEqual(await handler(event, { ...mdInput, name: 'bad\\file.md' }), { ok: false, error: 'INVALID_EXPORT' });
    assert.deepEqual(await handler(event, { ...mdInput, name: 'bad\u0000file.md' }), { ok: false, error: 'INVALID_EXPORT' });
    assert.deepEqual(await handler(event, { ...mdInput, name: 'notes.txt' }), { ok: false, error: 'INVALID_EXPORT' });
    assert.deepEqual(await handler(event, { ...mdInput, name: 'notes.zip' }), { ok: false, error: 'INVALID_EXPORT' });
    assert.deepEqual(await handler(event, { ...mdInput, name: `${'a'.repeat(198)}.md` }), { ok: false, error: 'INVALID_EXPORT' });

    // Invalid payload checks
    assert.deepEqual(await handler(event, { ...mdInput, content: '' }), { ok: false, error: 'INVALID_EXPORT' });
    assert.deepEqual(await handler(event, { ...mdInput, content: 123 }), { ok: false, error: 'INVALID_EXPORT' });
    assert.deepEqual(
      await handler(event, { ...mdInput, content: 'x'.repeat(MAX_CHAT_EXPORT_BYTES + 1) }),
      { ok: false, error: 'INVALID_EXPORT' },
    );
    assert.equal(calls, 0);

    // Native save dialog cancellation preserves existing file
    assert.deepEqual(await handler(event, mdInput), { ok: true, canceled: true });
    assert.equal(calls, 1);
    assert.equal(lastOptions.defaultPath, 'research-assistant.md');
    assert.deepEqual(lastOptions.filters, [{ name: 'Markdown', extensions: ['md'] }]);
    assert.equal(await fs.readFile(mdTarget, 'utf8'), 'existing-markdown');

    // Atomic Markdown write
    canceled = false;
    assert.deepEqual(await handler(event, mdInput), { ok: true, canceled: false });
    assert.equal(await fs.readFile(mdTarget, 'utf8'), mdInput.content);
    assert.equal((await fs.stat(mdTarget)).mode & 0o777, 0o600);
    assert.deepEqual(await fs.readdir(root), ['research-assistant.md']);

    // Atomic JSON write with JSON filter
    chosen = jsonTarget;
    assert.deepEqual(await handler(event, jsonInput), { ok: true, canceled: false });
    assert.deepEqual(lastOptions.filters, [{ name: 'JSON', extensions: ['json'] }]);
    assert.equal(await fs.readFile(jsonTarget, 'utf8'), jsonInput.content);
    assert.equal((await fs.stat(jsonTarget)).mode & 0o777, 0o600);

    // Failed replacement leaves destination intact and cleans temporary file
    chosen = path.join(root, 'blocked');
    await fs.mkdir(chosen);
    await fs.writeFile(path.join(chosen, 'keep'), 'keep');
    assert.deepEqual(await handler(event, mdInput), { ok: false, error: 'EXPORT_SAVE_FAILED' });
    assert.equal(await fs.readFile(path.join(chosen, 'keep'), 'utf8'), 'keep');
    assert.deepEqual((await fs.readdir(root)).sort(), ['blocked', 'research-assistant.json', 'research-assistant.md']);

    // Closing the caller window while save dialog is open prevents writing
    closeDuringDialog = true;
    chosen = path.join(root, 'closed.md');
    assert.deepEqual(await handler(event, mdInput), { ok: false, error: 'PRIVILEGED_RENDERER_REQUIRED' });
    assert.deepEqual((await fs.readdir(root)).sort(), ['blocked', 'research-assistant.json', 'research-assistant.md']);

    dispose();
  });
}
