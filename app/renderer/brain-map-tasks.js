'use strict';
// S98 part 2: Mako's live tasks as the star map's rings (docs/PLAN-1.1.md, row S98: "live tasks show
// as pulsing rings at their repo's star"). Pure rules, no DOM: brain-map-open.js hands the result to
// the map's setTasks and shows the tasks that have no ring.
//
//   ringsFor({ tasks, slots, stars }) -> { rings, elsewhere }
//     tasks: brain-stage.js buildTask's tasks: { id, title, repo, state, word }
//     slots: the map's places: { head: { root, name } | null, ... }; a root's id is its folder's name
//     stars: the map's stars: { id, kind, slot, root, kids }
//     rings: [[title, state word, colour, star id]], what the map's setTasks takes, one per task
//     elsewhere: [{ title, word, why }], live tasks with no star of their own: said, never dropped
//
// Red, amber and green are only for tasks (Blue, 2026-12-22, D-166): red needs him, amber works, green
// has ended its turn. A task that is none of these (queued, held, status unknown) gets a pale ring.
// The first task of a project rings the project's own star; the next ones ring its small stars, so two
// rings never lie on top of each other.
//
// Dual browser-<script> / CommonJS module; brain-map-tasks.test.js.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ccBrainMapTasks = api;
})(typeof window !== 'undefined' ? window : globalThis, () => {
  const COLOURS = Object.freeze({ needs: '#ff5b5b', working: '#ffb340', ended: '#4fe08a' });
  const PALE = '#d5dbf6';
  const URGENT = ['needs', 'working', 'held', 'idle', 'ended'];
  const text = (v, max) => Array.from(String(v == null ? '' : v).replace(/\s+/g, ' ').trim()).slice(0, max).join('');
  const rank = (t) => { const i = URGENT.indexOf(t.state); return i < 0 ? URGENT.length : i; };

  // Which place a task's project has. Windows folder names don't tell upper and lower case apart. The
  // map names a second folder of the same name "name-2" (app/brain-map.js addFolder), and a pane knows
  // only its project's name, so with both on the map nothing says which one is meant.
  function placeOf(repo, slots) {
    const want = repo.toLowerCase();
    const hits = Object.entries(slots || {}).filter(([, u]) => {
      const id = u && typeof u.root === 'string' ? u.root.toLowerCase() : '';
      return id === want || (id.startsWith(`${want}-`) && /^\d+$/.test(id.slice(want.length + 1)));
    });
    if (!hits.some(([, u]) => u.root.toLowerCase() === want)) return { why: 'its project is not on the map' };
    if (hits.length > 1) return { why: 'two folders on the map may be its project' };
    return { slot: hits[0][0] };
  }

  function ringsFor(input) {
    const { tasks, slots, stars } = input || {};
    if (!Array.isArray(tasks) || !Array.isArray(stars)) throw new Error('ringsFor: tasks and stars are lists');
    const rings = [];
    const elsewhere = [];
    const used = new Map(); // place -> how many of its stars have a ring
    const live = tasks.filter((t) => t && t.state !== 'exited')
      .map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i);
    for (const { t } of live) {
      const title = text(t.title, 60) || 'Untitled task';
      const word = text(t.word, 40).toLowerCase() || 'status unknown';
      const no = (why) => elsewhere.push({ title, word, why });
      const repo = text(t.repo, 80);
      if (!repo) { no('it has no project'); continue; }
      const at = placeOf(repo, slots);
      if (at.why) { no(at.why); continue; }
      const main = stars.find((s) => s.kind === 'project' && s.slot === at.slot);
      const n = used.get(at.slot) || 0;
      const star = !main ? null : n === 0 ? main : (main.kids || [])[n - 1];
      if (!star) { no('its project has no free star left'); continue; }
      used.set(at.slot, n + 1);
      rings.push([title, word, COLOURS[t.state] || PALE, star.id]);
    }
    return { rings, elsewhere };
  }

  // The line for the tasks with no ring: the first three by name, then how many more.
  function elsewhereLine(elsewhere) {
    if (!elsewhere.length) return '';
    const more = elsewhere.length - 3;
    return `No ring: ${elsewhere.slice(0, 3).map((e) => `${e.title}, ${e.word} (${e.why})`).join('; ')}${more > 0 ? `; and ${more} more` : ''}`;
  }

  return { ringsFor, elsewhereLine, COLOURS, PALE };
});
