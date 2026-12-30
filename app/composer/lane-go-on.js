'use strict';

// S80 (docs/COMPOSER-V1.md V10, "Resume all lets each pane continue from its own session"): Pause all's
// Esc ends a worker's turn, and nothing restarts it. This remembers which lanes the core's own Esc
// stopped mid-work; at Resume all the core gives each of them GO_ON, a fixed text, once.
//
//   note(pane_id, ended)     the pause's Esc went into this working lane; ended: its turn is known to be over
//   onState(pane_id, state)  work seen after its turn had ended is a new turn (Blue typed): nothing is owed
//   finished(pane_id)        its report for this turn was read: it had finished before the Esc
//   owed()                   the lanes that are owed the word
//   claim(pane_id)           true once for a lane that is owed it: the caller now gives it
//
// It starts nothing, raises nothing and carries no one's words: the lane goes on with the work it already
// had, under its own tier. A lane Blue or the Composer interrupted by itself is never in here.

const GO_ON = 'Mako paused your work with Esc, and Blue has now resumed it. Go on with the task you were given, from where you stopped. First check what the step that was cut off left behind. If the task is already done, end with your report.';

function createGoOn() {
  const lanes = new Map(); // pane_id -> whether its turn was seen to end since the Esc
  return {
    note: (id, ended) => { lanes.set(id, ended === true); },
    onState(id, state) {
      if (!lanes.has(id)) return;
      if (state === 'turn_ended') lanes.set(id, true);
      else if (state === 'gone' || (state === 'working' && lanes.get(id))) lanes.delete(id);
    },
    finished: (id) => { lanes.delete(id); },
    owed: () => [...lanes.keys()],
    claim: (id) => lanes.delete(id),
  };
}

module.exports = { createGoOn, GO_ON };
