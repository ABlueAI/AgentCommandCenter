'use strict';

// The two guards that keep the first-window smoke off a real Mako profile, kept free of Electron
// so app/first-window-pc-checks.test.js can prove each one refuses (review run 1 on PR #456).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PROFILE_PREFIX = 'mako-first-window-';

// True only for an existing directory named mako-first-window-*, directly inside the real temp
// folder, given as its own real absolute path.
function isSmokeProfile(profile, { fsImpl = fs, tmpdir = os.tmpdir() } = {}) {
  if (typeof profile !== 'string' || !profile || !path.isAbsolute(profile)) return false;
  if (!path.basename(profile).startsWith(PROFILE_PREFIX)) return false;
  try {
    if (fsImpl.realpathSync(profile) !== profile) return false;
    if (path.dirname(profile) !== fsImpl.realpathSync(tmpdir)) return false;
    return fsImpl.statSync(profile).isDirectory();
  } catch {
    return false; // a path that can't be resolved or read is not a smoke profile
  }
}

// True only when the dev copy reports the fixture's marker and home, appData and userData all
// point into the smoke profile.
function isIsolated(observed, { profile, userData }) {
  return Boolean(observed && observed.marker) &&
    observed.home === profile && observed.appData === profile && observed.userData === userData;
}

module.exports = { PROFILE_PREFIX, isSmokeProfile, isIsolated };
