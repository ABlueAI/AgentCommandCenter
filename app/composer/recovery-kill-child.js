'use strict';

// Test helper for recovery.test.js (not a test itself): plays a Mako main process mid-run. It writes
// a fixed set of tasks to the event log in the folder given as argv[2], prints "ready", then keeps
// appending state records as fast as it can until the test kills it with SIGKILL, so the kill can
// land during an append.

const { createEventLog } = require('./event-log');

const dir = process.argv[2];
const log = createEventLog({ dir });
const rb = log.readBack();
if (rb.state !== 'ok') { process.stderr.write(`log unreadable: ${rb.reason}\n`); process.exit(2); }

const sid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const must = (e) => { const r = log.append(e); if (!r.ok) { process.stderr.write(r.reason + '\n'); process.exit(3); } };
const base = { provider: 'claude', model: 'opus-5.5', effort: 'high', repo: 'AgentCommandCenter' };

// working, tier 1
must({ kind: 'intent', action: 'start', task_id: 'task-build', lane_id: 'lane-1', tier: 1, session_id: sid(1), ...base });
must({ kind: 'state', task_id: 'task-build', lane_id: 'lane-1', pane_id: 'pane-1', to: 'working' });
// waiting on Blue, tier 2
must({ kind: 'intent', action: 'start', task_id: 'task-build', lane_id: 'lane-2', tier: 2, session_id: sid(2), ...base });
must({ kind: 'state', task_id: 'task-build', lane_id: 'lane-2', pane_id: 'pane-2', to: 'needs_you' });
// tier 3, working
must({ kind: 'intent', action: 'start', task_id: 'task-ci', lane_id: 'lane-1', tier: 3, session_id: sid(3), ...base });
must({ kind: 'state', task_id: 'task-ci', lane_id: 'lane-1', pane_id: 'pane-3', to: 'working' });
// a fenced role, working
must({ kind: 'intent', action: 'start', task_id: 'task-scout', lane_id: 'lane-1', tier: 1, session_id: sid(4), role: 'web-scout', ...base });
must({ kind: 'state', task_id: 'task-scout', lane_id: 'lane-1', pane_id: 'pane-4', to: 'working' });
// finished before the kill: not on the card
must({ kind: 'intent', action: 'start', task_id: 'task-done', lane_id: 'lane-1', tier: 1, session_id: sid(5), ...base });
must({ kind: 'state', task_id: 'task-done', lane_id: 'lane-1', pane_id: 'pane-5', to: 'turn_ended' });
// intent written, killed before the launch answered
must({ kind: 'intent', action: 'start', task_id: 'task-new', lane_id: 'lane-1', tier: 1, session_id: sid(6), ...base });

process.stdout.write('ready\n');
// Busy appends on pane-1 until killed: each stays "working", so the fold's answer doesn't depend on
// where the kill lands.
for (;;) must({ kind: 'state', task_id: 'task-build', lane_id: 'lane-1', pane_id: 'pane-1', from: 'working', to: 'working' });
