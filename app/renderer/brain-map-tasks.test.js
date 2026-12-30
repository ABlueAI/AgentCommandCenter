'use strict';
// Run: node app/renderer/brain-map-tasks.test.js
// S98 part 2: live tasks as the star map's rings. Every name here is made up.
const { ringsFor, elsewhereLine, COLOURS, PALE } = require('./brain-map-tasks.js');
let passed = 0, failed = 0;
const eq = (got, want, label) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { process.stdout.write(`  ✓ ${label}\n`); passed++; } else { process.stderr.write(`  ✗ FAIL: ${label}\n    got  ${a}\n    want ${b}\n`); failed++; }
};
const kids = ['app', 'docs'].map((n) => ({ id: `Lighthouse/${n}`, kind: 'folder', slot: 'head', root: 'Lighthouse' }));
const stars = [{ id: 'slot:head', kind: 'project', slot: 'head', root: 'Lighthouse', kids }, ...kids, { id: 'slot:tail', kind: 'project', slot: 'tail', root: 'paper-boat', kids: [] }];
const slots = { head: { root: 'Lighthouse', name: 'My light' }, tail: { root: 'paper-boat' }, fin: { name: 'Summer trip' }, top: null };
const task = (title, repo, state, word) => ({ id: title, title, repo, state, word });
const run = (...tasks) => ringsFor({ tasks, slots, stars });

eq(run(task('Fix login', 'lighthouse', 'working', 'Working')), { rings: [['Fix login', 'working', COLOURS.working, 'slot:head']], elsewhere: [] }, 'a task rings its project\'s star, whatever the folder name\'s case');
eq(run(task('A', 'Lighthouse', 'ended', 'Turn ended'), task('B', 'Lighthouse', 'working', 'Working'), task('C', 'Lighthouse', 'needs', 'Needs you')).rings.map((r) => [r[0], r[3]]),
  [['C', 'slot:head'], ['B', 'Lighthouse/app'], ['A', 'Lighthouse/docs']], 'one ring per task, each on its own star, the most urgent on the project\'s');
eq(run(...['A', 'B', 'C', 'D'].map((n) => task(n, 'Lighthouse', 'working', 'Working'))).elsewhere, [{ title: 'D', word: 'working', why: 'its project has no free star left' }], 'more tasks than stars: the rest are said, not stacked');
eq(run(task('Gone', 'Lighthouse', 'exited', 'Exited')), { rings: [], elsewhere: [] }, 'an ended pane has no ring');
eq(run(task('X', 'other', 'needs', 'Needs you'), task('Y', '', 'working', 'Working')), { rings: [], elsewhere: [{ title: 'X', word: 'needs you', why: 'its project is not on the map' }, { title: 'Y', word: 'working', why: 'it has no project' }] }, 'a task whose project is not on the map is said, never dropped');
eq(run(task('Q', 'paper-boat', 'idle', 'Queued'), task('H', 'Lighthouse', 'held', 'Held by Blue')).rings.map((r) => r[2]), [PALE, PALE].slice(), 'queued and held use no red, amber or green');
eq(run(task('S', 'Lighthouse', 'needs', 'Stalled')).rings[0].slice(1, 3), ['stalled', COLOURS.needs], 'a stalled task is red, with its own word');
eq(run(task('U', 'constructor', 'working', 'Working')).elsewhere.length, 1, 'a project called like a built-in name is just not on the map');
{
  const two = { head: { root: 'Lighthouse' }, tail: { root: 'Lighthouse-2' } };
  eq(ringsFor({ tasks: [task('T', 'Lighthouse', 'working', 'Working')], slots: two, stars }).elsewhere[0].why, 'two folders on the map may be its project', 'two folders of one name: it does not guess');
  eq(ringsFor({ tasks: [task('T', 'Lighthouse', 'working', 'Working')], slots: { tail: { root: 'Lighthouse-2' } }, stars }).elsewhere[0].why, 'its project is not on the map', 'only the second folder on the map: no wrong ring');
}
eq(run(task('a\n b', 'Lighthouse', 'working', '')).rings[0].slice(0, 2), ['a b', 'status unknown'], 'a title is one line; a missing word is said');
eq(run().rings.length + run().elsewhere.length, 0, 'no tasks, no rings');
eq(elsewhereLine([]), '', 'nothing left out, nothing said');
eq(elsewhereLine(['A', 'B', 'C', 'D', 'E'].map((title) => ({ title, word: 'working', why: 'it has no project' }))),
  'No ring: A, working (it has no project); B, working (it has no project); C, working (it has no project); and 2 more', 'the line names three and counts the rest');
let threw = ''; try { ringsFor({ tasks: null, stars }); } catch (e) { threw = e.message; }
eq(threw, 'ringsFor: tasks and stars are lists', 'a malformed input is refused');
process.stdout.write(`\nbrain-map-tasks: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
