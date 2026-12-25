'use strict';

// Dedicated Quick Links privilege boundary. It does not import or call the legacy open-external
// handler/bridge. The renderer can list/save the bounded config and request an open by stored ID only.

const path = require('path');
const { createTrustedSenderGate } = require('./trusted-ipc-sender');
const policy = require('./quick-links-policy');
const { STORE_REASON } = require('./quick-links-store');

const IPC_REASON = Object.freeze({
  INVALID_ID: 'invalid-id',
  UNKNOWN_ID: 'unknown-id',
  OPEN_FAILED: 'open-failed',
  STORE_FAILURE: 'store-failure',
});
const TRUST_REASONS = Object.freeze([
  'no-trusted-window', 'untrusted-sender', 'not-main-frame', 'untrusted-document',
]);
// S55 Firefox preset refusals (quick-links-presets.js and helper-programs.js).
const PRESET_REASONS = Object.freeze([
  'presets-file-missing', 'presets-file-not-regular', 'presets-file-unreadable', 'presets-invalid-utf8',
  'presets-invalid', 'preset-urls-invalid', 'preset-https-required',
  'firefox-platform-unsupported', 'firefox-profile-missing', 'firefox-profiles-unreadable',
  'firefox-profiles-invalid', 'firefox-profile-ambiguous', 'firefox-profile-path-invalid',
  'firefox-profile-unreadable', 'firefox-not-found', 'firefox-executable-unreadable', 'firefox-launch-failed',
]);
// Refusals that come from the stored file itself (read on list and open), so the reply names the
// file and its folder. Save refuses the draft with policy reasons, so on save only the store's own
// file reasons count.
const FILE_REASONS = new Set([
  ...Object.values(policy.REASON).filter((reason) => reason !== policy.REASON.DEFAULTS_INVALID),
  STORE_REASON.READ_FAILED, STORE_REASON.REPARSE_POINT, STORE_REASON.NOT_REGULAR_FILE,
  STORE_REASON.INVALID_UTF8, STORE_REASON.EXISTING_CONFIG_INVALID, STORE_REASON.WRITE_FAILED,
]);
const SAVE_FILE_REASONS = new Set([STORE_REASON.EXISTING_CONFIG_INVALID, STORE_REASON.WRITE_FAILED]);
const ALLOWED_REASONS = new Set([
  ...Object.values(policy.REASON), ...Object.values(STORE_REASON), ...Object.values(IPC_REASON),
  ...TRUST_REASONS, ...PRESET_REASONS,
]);

function createQuickLinksIpc(deps) {
  const store = deps && deps.store;
  const openExternal = deps && deps.openExternal;
  const log = (deps && deps.log) || (() => {});
  if (!store || typeof store.load !== 'function' || typeof store.saveText !== 'function') {
    throw new Error('quick-links-ipc: store with load/saveText is required');
  }
  if (typeof openExternal !== 'function') throw new Error('quick-links-ipc: openExternal is required');
  const presets = deps && deps.presets;
  if (!presets || typeof presets.list !== 'function' || typeof presets.open !== 'function') {
    throw new Error('quick-links-ipc: presets with list/open is required');
  }
  const gate = createTrustedSenderGate({
    entryUrl: deps && deps.entryUrl,
    getTrustedWindow: deps && deps.getTrustedWindow,
  });

  function emit(operation, result, reason, count) {
    // Construct logs from bounded constants/numbers only. No URL, origin, host, path, query,
    // fragment, userinfo, label, config body, or caught exception is accepted as an argument.
    const suffix = typeof count === 'number' ? ` count=${Math.max(0, Math.min(count, policy.MAX_ENTRIES))}` : '';
    log(`[quick-links] operation=${operation} result=${result}${reason ? ` reason=${reason}` : ''}${suffix}`);
  }
  function boundedReason(reason) {
    return typeof reason === 'string' && ALLOWED_REASONS.has(reason) ? reason : IPC_REASON.STORE_FAILURE;
  }
  function refuse(operation, reason) {
    const bounded = boundedReason(reason);
    emit(operation, 'refused', bounded);
    return { ok: false, error: bounded };
  }
  // The file's name and folder go back to the renderer only (Blue's own window), never into a log.
  function fileOf() {
    let full;
    // A store without a path (or one whose getter throws) only leaves the folder out of the
    // message; the refusal itself still goes back to the renderer.
    try { full = typeof store.configPath === 'function' ? store.configPath() : null; }
    catch { full = null; }
    if (typeof full !== 'string' || !full) return null;
    return { name: path.basename(full), folder: path.dirname(full) };
  }
  function refuseFromStore(operation, result) {
    const reply = refuse(operation, (result && result.reason) || IPC_REASON.STORE_FAILURE);
    const fileReasons = operation === 'save' ? SAVE_FILE_REASONS : FILE_REASONS;
    if (fileReasons.has(reply.error)) {
      const file = fileOf();
      if (file) reply.file = file;
    }
    // A policy refusal names the entry by its 0-based position: in the draft on save, in the
    // stored file on list and open.
    if (result && Number.isInteger(result.index)
        && result.index >= 0 && result.index < policy.MAX_ENTRIES) {
      reply.index = result.index;
    }
    return reply;
  }
  function assess(event, operation) {
    const result = gate.assess(event);
    return result.ok ? null : refuse(operation, result.reason);
  }

  function handleList(event) {
    const denied = assess(event, 'list');
    if (denied) return denied;
    const result = store.load();
    if (!result || !result.ok) return refuseFromStore('list', result);
    emit('list', 'ok', null, result.config.entries.length);
    return { ok: true, config: result.config };
  }

  function handleSave(event, text) {
    const denied = assess(event, 'save');
    if (denied) return denied;
    const result = store.saveText(text);
    if (!result || !result.ok) return refuseFromStore('save', result);
    emit('save', 'ok', null, result.config.entries.length);
    return { ok: true, config: result.config };
  }

  function validId(id) {
    return typeof id === 'string' && id.length <= policy.MAX_ID_LENGTH && policy.ID_PATTERN.test(id);
  }

  async function handleOpen(event, id) {
    const denied = assess(event, 'open');
    if (denied) return denied;
    if (!validId(id)) {
      return refuse('open', IPC_REASON.INVALID_ID);
    }
    // Re-read and revalidate the complete persisted configuration for EVERY click. No cached renderer
    // value authorizes OS dispatch, and a malformed on-disk change fails closed.
    const loaded = store.load();
    if (!loaded || !loaded.ok) return refuseFromStore('open', loaded);
    const entry = loaded.config.entries.find((candidate) => candidate.id === id);
    if (!entry) return refuse('open', IPC_REASON.UNKNOWN_ID);
    // Load validated it, and this second structured parse is deliberately immediate before dispatch:
    // an alternate/test store cannot smuggle an unvalidated URL through an allegedly valid config.
    const url = policy.validateUrl(entry.url);
    if (!url.ok) return refuse('open', url.reason);
    try { await openExternal(url.url); }
    catch { return refuse('open', IPC_REASON.OPEN_FAILED); }
    emit('open', 'ok');
    return { ok: true };
  }

  function handleListPresets(event) {
    const denied = assess(event, 'presets-list');
    if (denied) return denied;
    let result;
    try { result = presets.list(); }
    catch { return refuse('presets-list', IPC_REASON.STORE_FAILURE); }
    if (!result || !result.ok) return refuse('presets-list', (result && result.reason) || IPC_REASON.STORE_FAILURE);
    emit('presets-list', 'ok', null, result.presets.length);
    return { ok: true, presets: result.presets };
  }

  async function handleOpenPreset(event, id) {
    const denied = assess(event, 'preset-open');
    if (denied) return denied;
    if (!validId(id)) return refuse('preset-open', IPC_REASON.INVALID_ID);
    let result;
    try { result = await presets.open(id); }
    catch { return refuse('preset-open', 'firefox-launch-failed'); }
    if (!result || !result.ok) return refuse('preset-open', (result && result.reason) || IPC_REASON.STORE_FAILURE);
    emit('preset-open', 'ok');
    return { ok: true };
  }

  return { handleList, handleSave, handleOpen, handleListPresets, handleOpenPreset };
}

module.exports = { createQuickLinksIpc, IPC_REASON, ALLOWED_REASONS, PRESET_REASONS, FILE_REASONS };
