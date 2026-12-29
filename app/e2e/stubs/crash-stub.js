'use strict';
// S74: the stand-in `claude` of app/e2e/crash-recovery.js. It writes down its own process ID, so the
// check can find this exact process again after Mako was killed, then behaves as claude-stub.js does:
// it logs how it was started and stays running until its pane ends.
const fs = require('fs');

const log = process.env.MAKO_E2E_CLAUDE_LOG;
if (log) fs.appendFileSync(`${log}.pids`, `${process.pid}\n`);
require('./claude-stub.js');
