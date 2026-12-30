'use strict';
// S74: a stand-in for `claude` in app/e2e/minimized.js. It prints one numbered line every 200 ms, as an
// agent at work, until the scenario asks for something by making a file beside $MAKO_E2E_CLAUDE_LOG:
//   .burst   the agent whose folder ends in "works" prints BURST_LINES lines at once, then goes on;
//   .ask     the agent whose folder ends in "asks" stops and asks a question, through claude-stub.js's
//            question mode: the menu, and the Notification hook pane status installed.
// `claude --version` is answered by claude-stub.js too. It reads nothing else and talks to no network.

const fs = require('fs');
const path = require('path');

const BURST_LINES = 12000;
const QUESTION = 'Which colour should the e2e button be?';
const log = process.env.MAKO_E2E_CLAUDE_LOG;

function run() {
  const cwd = process.cwd();
  const asks = cwd.endsWith('asks');
  let step = 0;
  let burst = false;
  const timer = setInterval(() => {
    if (asks && fs.existsSync(`${log}.ask`)) {
      clearInterval(timer);
      fs.writeFileSync(`${log}.menu.json`, JSON.stringify({ question: QUESTION, options: ['Red', 'Blue'] }));
      require('./claude-stub.js');
      return;
    }
    if (!asks && !burst && fs.existsSync(`${log}.burst`)) {
      burst = true;
      let s = '';
      for (let i = 0; i < BURST_LINES; i += 1) s += `made-up build line ${i} ${'x'.repeat(80)}\r\n`;
      process.stdout.write(s);
    }
    step += 1;
    process.stdout.write(`step ${step} of the made-up work\r\n`);
  }, 200);
}

if (require.main === module) {
  if (process.argv.includes('--version')) require('./claude-stub.js'); else run();
}

module.exports = { QUESTION, BURST_LINES };
