'use strict';

// S80 part 2, step 4b (first piece): the receipt pieces of a Composer lane's pane.
//
// A worker hands its receipt to the app through receipt-hook.js, a `Stop` hook that only a worker
// pane has (receipt-hook.js "WHERE IT GOES"). For that, a lane's launch needs two things, and this
// module builds both, so the launch line (pty-start, a later step: #839's TLDR) only adds them:
//
//   const r = laneReceiptLaunch({ receiptsDir, paneId, nodePath, hookPath });
//   r.env       { MAKO_RECEIPT_FILE: <receiptsDir>/<paneId>.receipt.json }, for the pane's environment
//   r.settings  the Stop hook, `"<node>" "<receipt-hook.js>"`, as receiptHookSettings gives it
//   r.file      the same file, for receipt-store.js's fileFor
//
//   withStopHook(settings, r.settings)  the launch's one --settings with the Stop hook added: every
//                                       hook already there (the role's fence, the safe-phrase rules)
//                                       is kept, and none is replaced
//   withDenyRules(settings, rules)      the same settings with a worker's deny rules added to
//                                       permissions.deny, every rule already there kept
//   receiptFileFor(receiptsDir, paneId) the file alone, or null when either part can't make one
//   laneWriteHookSettings({ nodePath, hookPath })  the worker's PreToolUse write check,
//                                       `"<node>" "<write-hook.js>"`, as writeHookSettings gives it,
//                                       for withPreToolUseHook (S80 part 2b)
//
// Every input is main's own: the receipts folder in the app's user data, the pane id pty-reserve
// minted ('pty' and a number), and the node and hook paths main resolved. A value that doesn't fit
// throws (a TypeError naming which part), so a launch with a bad receipt part refuses visibly instead
// of starting a worker whose receipt can never arrive. Nothing here reads or writes a file.

const path = require('node:path');
const { FILE_ENV, isReceiptFile, receiptHookSettings } = require('./receipt-hook');
const { writeHookSettings } = require('./write-hook');

const RECEIPTS_FOLDER = 'mako-receipts';
const PANE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function isAbsoluteAny(p) {
  return path.win32.isAbsolute(p) || path.posix.isAbsolute(p);
}

// A path that goes into the hook's command line between double quotes: absolute, one line, and with
// no character that could end the quoting or start another command.
function checkCommandPath(p, label) {
  if (typeof p !== 'string' || !p || p.length > 1000 || !isAbsoluteAny(p) || /["\u0000-\u001F%!^&|<>`$]/.test(p)) {
    throw new TypeError(`lane receipt: the ${label} path is not a plain absolute path`);
  }
  return p;
}

function receiptFileFor(receiptsDir, paneId) {
  if (typeof receiptsDir !== 'string' || !isAbsoluteAny(receiptsDir)) return null;
  if (typeof paneId !== 'string' || !PANE_ID_RE.test(paneId)) return null;
  const sep = path.win32.isAbsolute(receiptsDir) && !receiptsDir.startsWith('/') ? '\\' : '/';
  const dir = receiptsDir.replace(/[\\/]+$/, '');
  if (dir.split(/[\\/]/).pop() !== RECEIPTS_FOLDER) return null;
  const file = `${dir}${sep}${paneId}.receipt.json`;
  return isReceiptFile(file) ? file : null;
}

function laneReceiptLaunch({ receiptsDir, paneId, nodePath, hookPath } = {}) {
  const file = receiptFileFor(receiptsDir, paneId);
  if (!file) throw new TypeError(`lane receipt: no receipt file for this pane (the folder must be an absolute path ending in ${RECEIPTS_FOLDER}, and the pane id a plain id)`);
  const command = `"${checkCommandPath(nodePath, 'node')}" "${checkCommandPath(hookPath, 'receipt hook')}"`;
  return { file, env: { [FILE_ENV]: file }, settings: receiptHookSettings(command) };
}

// The lane worker's write-check hook (write-hook.js) as one PreToolUse entry, with the same checks on
// both paths as the receipt hook's command. S80 part 2b, step 3c.
function laneWriteHookSettings({ nodePath, hookPath } = {}) {
  const command = `"${checkCommandPath(nodePath, 'node')}" "${checkCommandPath(hookPath, 'write hook')}"`;
  return writeHookSettings(command);
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.prototype.toString.call(v) === '[object Object]';
}

function withStopHook(settings, hookSettings) {
  if (settings !== undefined && settings !== null && !isPlainObject(settings)) throw new TypeError('lane receipt: the launch settings must be a plain object');
  const stop = isPlainObject(hookSettings) && isPlainObject(hookSettings.hooks) && Array.isArray(hookSettings.hooks.Stop) ? hookSettings.hooks.Stop : null;
  if (!stop || stop.length !== 1) throw new TypeError('lane receipt: the receipt hook settings must hold exactly one Stop entry');
  const merged = settings ? JSON.parse(JSON.stringify(settings)) : {};
  if (merged.hooks !== undefined && !isPlainObject(merged.hooks)) throw new TypeError('lane receipt: the launch settings\' hooks must be a plain object');
  const hooks = merged.hooks ? merged.hooks : {};
  if (hooks.Stop !== undefined && !Array.isArray(hooks.Stop)) throw new TypeError('lane receipt: the launch settings\' Stop hooks must be a list');
  hooks.Stop = [...(hooks.Stop || []), JSON.parse(JSON.stringify(stop[0]))];
  merged.hooks = hooks;
  return merged;
}

// The launch's one --settings with a lane worker's write-check hook (write-hook.js writeHookSettings)
// added to hooks.PreToolUse, after every PreToolUse hook already there (the role's fence included),
// which it never replaces. S80 part 2b; main.js's laneReceiptPart adds it to every lane's launch.
function withPreToolUseHook(settings, hookSettings) {
  if (settings !== undefined && settings !== null && !isPlainObject(settings)) throw new TypeError('lane receipt: the launch settings must be a plain object');
  const pre = isPlainObject(hookSettings) && isPlainObject(hookSettings.hooks) && Array.isArray(hookSettings.hooks.PreToolUse) ? hookSettings.hooks.PreToolUse : null;
  if (!pre || pre.length !== 1 || Object.keys(hookSettings.hooks).length !== 1) throw new TypeError('lane receipt: the write hook settings must hold exactly one PreToolUse entry and nothing else');
  const merged = settings ? JSON.parse(JSON.stringify(settings)) : {};
  if (merged.hooks !== undefined && !isPlainObject(merged.hooks)) throw new TypeError('lane receipt: the launch settings\' hooks must be a plain object');
  const hooks = merged.hooks ? merged.hooks : {};
  if (hooks.PreToolUse !== undefined && !Array.isArray(hooks.PreToolUse)) throw new TypeError('lane receipt: the launch settings\' PreToolUse hooks must be a list');
  hooks.PreToolUse = [...(hooks.PreToolUse || []), JSON.parse(JSON.stringify(pre[0]))];
  merged.hooks = hooks;
  return merged;
}

// The launch's one --settings with a worker's deny rules (dispatch-policy.js workerDenyRules(tier))
// added to permissions.deny: every rule already there is kept, and a rule is listed once.
function withDenyRules(settings, rules) {
  if (settings !== undefined && settings !== null && !isPlainObject(settings)) throw new TypeError('lane receipt: the launch settings must be a plain object');
  if (!Array.isArray(rules) || rules.length === 0 || rules.some((r) => typeof r !== 'string' || !r)) throw new TypeError('lane receipt: the worker deny rules must be a list of rules');
  const merged = settings ? JSON.parse(JSON.stringify(settings)) : {};
  if (merged.permissions !== undefined && !isPlainObject(merged.permissions)) throw new TypeError('lane receipt: the launch settings\' permissions must be a plain object');
  const permissions = merged.permissions ? merged.permissions : {};
  if (permissions.deny !== undefined && !Array.isArray(permissions.deny)) throw new TypeError('lane receipt: the launch settings\' deny rules must be a list');
  const deny = [...(permissions.deny || [])];
  for (const r of rules) if (!deny.includes(r)) deny.push(r);
  permissions.deny = deny;
  merged.permissions = permissions;
  return merged;
}

module.exports = { laneReceiptLaunch, laneWriteHookSettings, withStopHook, withPreToolUseHook, withDenyRules, receiptFileFor, RECEIPTS_FOLDER };
