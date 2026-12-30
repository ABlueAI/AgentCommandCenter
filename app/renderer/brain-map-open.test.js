'use strict';
// Run: node app/renderer/brain-map-open.test.js
// S98 part 2: zooming in on the shark opens the map only past its closest view. The map's opening,
// Esc, resizing and closing are tested in the real Mako (app/e2e/brain-map.js, part `tab`).
const fs = require('fs');
const path = require('path');
const { createZoomIn } = require('./brain-map-open.js');
let passed = 0, failed = 0;
const assert = (c, l) => { if (c) { process.stdout.write(`  ✓ ${l}\n`); passed++; } else { process.stderr.write(`  ✗ FAIL: ${l}\n`); failed++; } };
const spin = (z, n, dy) => { for (let i = 0; i < n; i++) z.wheel(dy); };
{
  let n = 0; const z = createZoomIn(() => { n++; });
  spin(z, 9, -100); assert(n === 0, 'zooming in to the closest view does not open the map');
  spin(z, 6, -100); assert(n === 1, 'zooming on past it does, once');
}
{
  let n = 0; const z = createZoomIn(() => { n++; });
  spin(z, 11, -100); z.wheel(100); spin(z, 2, -100); assert(n === 0, 'a notch back out starts the count again');
  z.reset(); spin(z, 9, -100); assert(n === 0, 'a double-click (the view reset) starts from the usual distance');
  z.wheel(NaN); z.wheel(undefined); assert(n === 0, 'a wheel event with no number does nothing');
}
{ // the sum follows the approved wheel line; if that changes, this must too
  const shark = fs.readFileSync(path.join(__dirname, 'shark-renderer.js'), 'utf8');
  assert(shark.includes('cam.zoom = Math.max(0.35, Math.min(1.8, cam.zoom * (1 + e.deltaY * 0.001)))'), 'the shark\'s own zoom has the limits this follows');
}
process.stdout.write(`\nbrain-map-open: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
