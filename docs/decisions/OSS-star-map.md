# OSS record: the brain map (S98, the star map on the shark)

Written 2026-12-24 by the session that moves the map into Mako, in the AGENTS.md OSS shape.

## Need

Row S98: Blue's projects as bright stars inside one nebula, with their agents, folders and files as
smaller stars around them, and Mako's shark laid over it. He refused a first trial ("honestly those
look horrible", 2026-12-24) and approved a second one, on a private page, the same day: "Yes! thats
it! but more vibrant i think. can i get a couple options?", then "A Rich" (the colour).

## Verdict

**The approved trial's own code moves in; it is not redrawn.** That trial was built from the parts
below, so this record lists what came along. What is marked "from the trial's scan" was checked by
the session that built the trial and is **not verified** again here, because this session's GitHub
access covers only Mako's repository.

| Part | Pinned at | Licence | Maker | Used for | Verdict |
|---|---|---|---|---|---|
| Orion Nebula photo, ESO picture eso1723a | the file at `cdn.eso.org`, sha256 starts `d52306aa7bba`, 2,033,103 bytes | CC BY 4.0, credit must stay visible | European Southern Observatory, G. Beccari | the nebula | ADOPT, changed as the credit says |
| `jarvisOrbRenderer.js` from bertrandmbanwi/Jarvis | `d17d396404515a14b8cc511dba550a107d7a53e2` | MIT | one GitHub user, bertrandmbanwi; no name or place given | star glow, slow wobble, halo (in `brain.js`) | FORK of a named part |
| three.js `webgl_buffergeometry_drawrange` example | tag r170 | MIT | three.js authors | the rule for joining near stars | FORK of a named part |
| 3D simplex noise (`snoise`, `perm`, `m9` in `brain.js`) | webgl-noise; compared with `src/noise3D.glsl` in the npm package `webgl-noise` 0.0.1 | MIT | Ian McEwan, Ashima Arts, and Stefan Gustavson | the slow wobble | FORK of a named part |
| three.js 0.160.0 | Mako's own vendored copy, unchanged | MIT | three.js authors | drawing | already in Mako |
| Mako's shark | `app/renderer/shark-renderer.js` on `main` at `da3e6800` | Mako's own | Mako | the map's own copy of the shark, with the changes the trial made | Mako's own file does not change |

Left out on purpose by the trial: `ethanplusai/jarvis`, whose licence bans business use. The first
trial (Galaxy Nodes against 3d-force-graph) is the one Blue refused.

## Scan (2026-12-24)

- **Nothing new is installed.** No npm package, no script that runs at install, no change to
  `app/package.json`. Verified: the PR's diff.
- **What it reaches:** the map asks nothing of the internet. Verified: `app/e2e/brain-map.js` counts
  every request the real window makes while the map is used, and Mako's page policy
  (`connect-src 'self'` and the rest) is unchanged.
- **China-origin AI:** passed. Nothing here runs or calls any AI model. The photo's stars were
  removed and its colour changed by a script written with AI help; no AI picture generator was used
  (from the trial's scan).
- **`jarvisOrbRenderer.js`:** all 857 lines were read; no imports, network calls or hidden code
  (from the trial's scan). The rest of that project was not read and none of it was taken. **Not
  settled:** who bertrandmbanwi is.
- **The noise code had no credit in the trial.** Found by this PR's review. The function in
  `brain.js` is webgl-noise's, shortened: same steps and numbers (verified by reading both side by
  side, 2026-12-24). Whether it came with the Jarvis file or was added for the trial is **not
  verified**. The credit and the licence text are in this PR.
- **Credits and licences:** THIRD-PARTY-NOTICES.md ("Adapted code"), `LICENSES/MIT-jarvis-orb.txt`,
  `LICENSES/MIT-three.js.txt`, `LICENSES/MIT-webgl-noise.txt`,
  `LICENSES/CC-BY-4.0-nebula-photo.txt`. The photo credit is drawn on
  the map itself, and a test checks it is there.

## How "the same code" is proved

`app/brain-map-approved.test.js` holds the SHA-256 of each approved file. Every change made to fit it
into Mako is listed, old text and new text, in `app/renderer/brain-map/approved-changes.json`. The
test puts the old text back and the result must have the approved checksum, so an unlisted change of
even one letter fails. Two of the approved files named private folders. The list has a
note in their place, and those two files are checked against their checksum with that note put in.
The shark is checked twice: against Mako's own `shark-renderer.js`, and against what the approved
page's `patch-shark.mjs` makes of it. The page's markup is checked against the
body cut out of the approved `index.html`, not against that whole file.

## What was measured

- **The star cap, 3,000 files for each project** (🤖 builder's default). Measured 2026-12-24 in the
  real Mako window on this cloud machine, with 8 made-up projects of 3,000 files each (24,584 stars):
  reading the lists took 0.8 seconds, building the map 1.2 seconds, and Mako's own code 1.3 to 2.9
  milliseconds a frame, where 30 frames a second leaves 33. Shallow files come first, and a project
  over the cap says how many files were left off.
- **Not measured:** the drawing itself on a real graphics card. This machine has none and draws in
  software. The trial measured it on Blue's PC, on the page he approved, at 1920 x 1080: 74 frames a
  second at the lowest, on the Intel chip in the open nebula (from the trial's notes, with that
  trial's own number of stars, not this cap).
