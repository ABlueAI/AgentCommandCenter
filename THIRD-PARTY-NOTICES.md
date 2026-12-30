# Third-party notices

Mako's own code is under the MIT licence in [LICENSE](LICENSE). The files listed here are not Mako's
own code: they were copied into this repository from other projects and stay under their own
licences. The full licence texts are in [LICENSES/](LICENSES/).

This file records notices and where to get the source. It is not legal advice, and it does not
answer how these licences affect Mako as a whole.

Checked on 2026-11-07 against the npm packages each file came from (sha256 of each file compared;
details under "How each version was checked"). `app/third-party-notices.test.js` fails if a tracked
file under `app/renderer/vendor/` is missing from the table below.

## Vendored files (`app/renderer/vendor/`)

| File | Upstream project | Version | Licence | Copyright | Source (pinned) |
|---|---|---|---|---|---|
| `app/renderer/vendor/xterm.js` | xterm.js (`@xterm/xterm`, `lib/xterm.js`) | 6.0.0 | MIT ([text](LICENSES/MIT-xterm.js.txt)) | Copyright (c) 2017-2019, The xterm.js authors; Copyright (c) 2014-2016, SourceLair Private Company; Copyright (c) 2012-2013, Christopher Jeffrey | [xtermjs/xterm.js@f447274 (tag 6.0.0)](https://github.com/xtermjs/xterm.js/tree/f447274f430fd22513f6adbf9862d19524471c04) |
| `app/renderer/vendor/xterm.css` | xterm.js (`@xterm/xterm`, `css/xterm.css`) | 6.0.0 | MIT ([text](LICENSES/MIT-xterm.js.txt); the file also carries its own notice) | Copyright (c) 2014 The xterm.js authors; Copyright (c) 2012-2013, Christopher Jeffrey | [xtermjs/xterm.js@f447274 (tag 6.0.0)](https://github.com/xtermjs/xterm.js/tree/f447274f430fd22513f6adbf9862d19524471c04) |
| `app/renderer/vendor/addon-fit.js` | xterm.js fit addon (`@xterm/addon-fit`, `lib/addon-fit.js`) | 0.11.0 | MIT ([text](LICENSES/MIT-xterm.js.txt)) | Copyright (c) 2019, The xterm.js authors | [xtermjs/xterm.js@f447274, `addons/addon-fit`](https://github.com/xtermjs/xterm.js/tree/f447274f430fd22513f6adbf9862d19524471c04/addons/addon-fit) |
| `app/renderer/vendor/addon-unicode11.js` | xterm.js Unicode 11 addon (`@xterm/addon-unicode11`, `lib/addon-unicode11.js`) | 0.9.0 | MIT ([text](LICENSES/MIT-xterm.js.txt)) | Copyright (c) 2019, The xterm.js authors | [xtermjs/xterm.js@f447274, `addons/addon-unicode11`](https://github.com/xtermjs/xterm.js/tree/f447274f430fd22513f6adbf9862d19524471c04/addons/addon-unicode11) |
| `app/renderer/vendor/addon-web-links.js` | xterm.js web links addon (`@xterm/addon-web-links`, `lib/addon-web-links.js`) | 0.12.0 | MIT ([text](LICENSES/MIT-xterm.js.txt)) | Copyright (c) 2017, The xterm.js authors | [xtermjs/xterm.js@f447274, `addons/addon-web-links`](https://github.com/xtermjs/xterm.js/tree/f447274f430fd22513f6adbf9862d19524471c04/addons/addon-web-links) |
| `app/renderer/vendor/addon-webgl.js` | xterm.js WebGL addon (`@xterm/addon-webgl`, `lib/addon-webgl.js`) | 0.19.0 | MIT ([text](LICENSES/MIT-xterm.js.txt)) | Copyright (c) 2018, The xterm.js authors | [xtermjs/xterm.js@f447274, `addons/addon-webgl`](https://github.com/xtermjs/xterm.js/tree/f447274f430fd22513f6adbf9862d19524471c04/addons/addon-webgl) |
| `app/renderer/vendor/kokoro.web.js` | kokoro-js (`kokoro-js`, `dist/kokoro.web.js`), a prebuilt bundle; **contains eSpeak NG, GPL-3.0-or-later** (next section) | 1.2.1 | Mixed: GPL-3.0-or-later ([text](LICENSES/GPL-3.0.txt)) for the eSpeak NG engine and data; Apache-2.0 ([text](LICENSES/Apache-2.0.txt)) and MIT ([text](LICENSES/MIT-kokoro-bundle.txt)) for the rest | See the next section, one line per component | See the next section, one link per component |
| `app/renderer/vendor/fonts/InterVariable.woff2` | Inter, the UI font of the 1.1 layout (S66); `web/InterVariable.woff2` from the release file `Inter-4.1.zip`, unmodified | 4.1 | OFL-1.1 ([text](LICENSES/OFL-1.1-Inter.txt)) | Copyright (c) 2016 The Inter Project Authors | [rsms/inter@e3a3d4c (tag v4.1)](https://github.com/rsms/inter/tree/e3a3d4c57d5ecc01453a575621882a384c1995a3) |
| `app/renderer/vendor/fonts/CascadiaCode.woff2` | Cascadia Code, the code font of the 1.1 layout (S66); `woff2/CascadiaCode.woff2` from the release file `CascadiaCode-2407.24.zip`, unmodified (the licence reserves the name "Cascadia Code" for unmodified copies) | 2407.24 | OFL-1.1 ([text](LICENSES/OFL-1.1-CascadiaCode.txt)) | Copyright (c) 2019 - Present, Microsoft Corporation, with Reserved Font Name Cascadia Code | [microsoft/cascadia-code@56bcca3 (tag v2407.24)](https://github.com/microsoft/cascadia-code/tree/56bcca3f2c1e4cb19458954f0e2bb4635960df91) |
| `app/renderer/vendor/three/three.module.min.js` | Three.js, the shark renderer's engine (S18); `build/three.module.min.js`, unmodified | 0.160.0 | MIT ([text](LICENSES/MIT-three.js.txt)) | Copyright © 2010-2023 three.js authors | [npm `three@0.160.0`](https://www.npmjs.com/package/three/v/0.160.0), tarball integrity `sha512-DLU8lc0zNIPkM7rH5/e1Ks1Z8tWCGRq6g8mPowdDJpw1CFBJMU7UoJjC6PefXW7z//SSl0b2+GCw14LB+uDhng==` |
| `app/renderer/vendor/three/addons/postprocessing/EffectComposer.js` | Three.js addon (S18 bloom); `examples/jsm/postprocessing/EffectComposer.js`, with only its `'three'` import rewritten to `../../three.module.min.js` (app/vendor-three.test.js proves it) | 0.160.0 | MIT ([text](LICENSES/MIT-three.js.txt)) | Copyright © 2010-2023 three.js authors | [npm `three@0.160.0`](https://www.npmjs.com/package/three/v/0.160.0), tarball integrity `sha512-DLU8lc0zNIPkM7rH5/e1Ks1Z8tWCGRq6g8mPowdDJpw1CFBJMU7UoJjC6PefXW7z//SSl0b2+GCw14LB+uDhng==` |
| `app/renderer/vendor/three/addons/postprocessing/MaskPass.js` | Three.js addon (S18 bloom); `examples/jsm/postprocessing/MaskPass.js`, with only its `'three'` import rewritten to `../../three.module.min.js` (app/vendor-three.test.js proves it) | 0.160.0 | MIT ([text](LICENSES/MIT-three.js.txt)) | Copyright © 2010-2023 three.js authors | [npm `three@0.160.0`](https://www.npmjs.com/package/three/v/0.160.0), tarball integrity `sha512-DLU8lc0zNIPkM7rH5/e1Ks1Z8tWCGRq6g8mPowdDJpw1CFBJMU7UoJjC6PefXW7z//SSl0b2+GCw14LB+uDhng==` |
| `app/renderer/vendor/three/addons/postprocessing/OutputPass.js` | Three.js addon (S18 bloom); `examples/jsm/postprocessing/OutputPass.js`, with only its `'three'` import rewritten to `../../three.module.min.js` (app/vendor-three.test.js proves it) | 0.160.0 | MIT ([text](LICENSES/MIT-three.js.txt)) | Copyright © 2010-2023 three.js authors | [npm `three@0.160.0`](https://www.npmjs.com/package/three/v/0.160.0), tarball integrity `sha512-DLU8lc0zNIPkM7rH5/e1Ks1Z8tWCGRq6g8mPowdDJpw1CFBJMU7UoJjC6PefXW7z//SSl0b2+GCw14LB+uDhng==` |
| `app/renderer/vendor/three/addons/postprocessing/Pass.js` | Three.js addon (S18 bloom); `examples/jsm/postprocessing/Pass.js`, with only its `'three'` import rewritten to `../../three.module.min.js` (app/vendor-three.test.js proves it) | 0.160.0 | MIT ([text](LICENSES/MIT-three.js.txt)) | Copyright © 2010-2023 three.js authors | [npm `three@0.160.0`](https://www.npmjs.com/package/three/v/0.160.0), tarball integrity `sha512-DLU8lc0zNIPkM7rH5/e1Ks1Z8tWCGRq6g8mPowdDJpw1CFBJMU7UoJjC6PefXW7z//SSl0b2+GCw14LB+uDhng==` |
| `app/renderer/vendor/three/addons/postprocessing/RenderPass.js` | Three.js addon (S18 bloom); `examples/jsm/postprocessing/RenderPass.js`, with only its `'three'` import rewritten to `../../three.module.min.js` (app/vendor-three.test.js proves it) | 0.160.0 | MIT ([text](LICENSES/MIT-three.js.txt)) | Copyright © 2010-2023 three.js authors | [npm `three@0.160.0`](https://www.npmjs.com/package/three/v/0.160.0), tarball integrity `sha512-DLU8lc0zNIPkM7rH5/e1Ks1Z8tWCGRq6g8mPowdDJpw1CFBJMU7UoJjC6PefXW7z//SSl0b2+GCw14LB+uDhng==` |
| `app/renderer/vendor/three/addons/postprocessing/ShaderPass.js` | Three.js addon (S18 bloom); `examples/jsm/postprocessing/ShaderPass.js`, with only its `'three'` import rewritten to `../../three.module.min.js` (app/vendor-three.test.js proves it) | 0.160.0 | MIT ([text](LICENSES/MIT-three.js.txt)) | Copyright © 2010-2023 three.js authors | [npm `three@0.160.0`](https://www.npmjs.com/package/three/v/0.160.0), tarball integrity `sha512-DLU8lc0zNIPkM7rH5/e1Ks1Z8tWCGRq6g8mPowdDJpw1CFBJMU7UoJjC6PefXW7z//SSl0b2+GCw14LB+uDhng==` |
| `app/renderer/vendor/three/addons/postprocessing/UnrealBloomPass.js` | Three.js addon (S18 bloom); `examples/jsm/postprocessing/UnrealBloomPass.js`, with only its `'three'` import rewritten to `../../three.module.min.js` (app/vendor-three.test.js proves it) | 0.160.0 | MIT ([text](LICENSES/MIT-three.js.txt)) | Copyright © 2010-2023 three.js authors | [npm `three@0.160.0`](https://www.npmjs.com/package/three/v/0.160.0), tarball integrity `sha512-DLU8lc0zNIPkM7rH5/e1Ks1Z8tWCGRq6g8mPowdDJpw1CFBJMU7UoJjC6PefXW7z//SSl0b2+GCw14LB+uDhng==` |
| `app/renderer/vendor/three/addons/shaders/CopyShader.js` | Three.js addon (S18 bloom); `examples/jsm/shaders/CopyShader.js`, with only its `'three'` import rewritten to `../../three.module.min.js` (app/vendor-three.test.js proves it) | 0.160.0 | MIT ([text](LICENSES/MIT-three.js.txt)) | Copyright © 2010-2023 three.js authors | [npm `three@0.160.0`](https://www.npmjs.com/package/three/v/0.160.0), tarball integrity `sha512-DLU8lc0zNIPkM7rH5/e1Ks1Z8tWCGRq6g8mPowdDJpw1CFBJMU7UoJjC6PefXW7z//SSl0b2+GCw14LB+uDhng==` |
| `app/renderer/vendor/three/addons/shaders/LuminosityHighPassShader.js` | Three.js addon (S18 bloom); `examples/jsm/shaders/LuminosityHighPassShader.js`, with only its `'three'` import rewritten to `../../three.module.min.js` (app/vendor-three.test.js proves it) | 0.160.0 | MIT ([text](LICENSES/MIT-three.js.txt)) | Copyright © 2010-2023 three.js authors | [npm `three@0.160.0`](https://www.npmjs.com/package/three/v/0.160.0), tarball integrity `sha512-DLU8lc0zNIPkM7rH5/e1Ks1Z8tWCGRq6g8mPowdDJpw1CFBJMU7UoJjC6PefXW7z//SSl0b2+GCw14LB+uDhng==` |
| `app/renderer/vendor/three/addons/shaders/OutputShader.js` | Three.js addon (S18 bloom); `examples/jsm/shaders/OutputShader.js`, with only its `'three'` import rewritten to `../../three.module.min.js` (app/vendor-three.test.js proves it) | 0.160.0 | MIT ([text](LICENSES/MIT-three.js.txt)) | Copyright © 2010-2023 three.js authors | [npm `three@0.160.0`](https://www.npmjs.com/package/three/v/0.160.0), tarball integrity `sha512-DLU8lc0zNIPkM7rH5/e1Ks1Z8tWCGRq6g8mPowdDJpw1CFBJMU7UoJjC6PefXW7z//SSl0b2+GCw14LB+uDhng==` |

The five xterm.js npm packages above were all published from the same xterm.js commit, `f447274`
(each package's `gitHead`).

## Adapted code (`app/renderer/`, `app/` and `app/goal-loop/`)

Code ported from another project into one of Mako's own files, not copied as a vendored file. The
file's header comment names what was taken and what Mako changed. Record:
[docs/decisions/OSS-pixel-agents.md](docs/decisions/OSS-pixel-agents.md).

| File | Upstream files | Licence | Copyright | Source (pinned) |
|---|---|---|---|---|
| `app/renderer/aquarium-engine.js` | Pixel Agents 1.6.0: `webview-ui/src/office/sprites/spriteCache.ts`, `webview-ui/src/office/engine/gameLoop.ts`, `webview-ui/src/office/engine/blink.ts` and their constants, ported to JavaScript (S20) | MIT ([text](LICENSES/MIT-pixel-agents.txt)) | Copyright (c) 2026 Pablo De Lucca | [pixel-agents-hq/pixel-agents@4dd14d6 (tag v1.6.0)](https://github.com/pixel-agents-hq/pixel-agents/tree/4dd14d612fd37d89ffbbc977959f572395c4eec8) |
| `app/renderer/aquarium.js` | The permission bubble only: Pixel Agents 1.6.0 `webview-ui/src/office/sprites/bubble-permission.json`, recoloured (S20); the fish and the rest of the file are Mako's own | MIT ([text](LICENSES/MIT-pixel-agents.txt)) | Copyright (c) 2026 Pablo De Lucca | [pixel-agents-hq/pixel-agents@4dd14d6 (tag v1.6.0)](https://github.com/pixel-agents-hq/pixel-agents/tree/4dd14d612fd37d89ffbbc977959f572395c4eec8) |
| `app/connector-profiles.js` | gsong/ccmcp `src/selection-cache.ts` (sha256 `f529c6565ef132a79b8beb9a3cd42725a66f84787f8f04c1abf2932958a85a9d`), ported whole to JavaScript with the changes its header lists (S99; record: [docs/decisions/OSS-connector-guard.md](docs/decisions/OSS-connector-guard.md)) | MIT ([text](LICENSES/MIT-ccmcp.txt)) | Copyright (c) 2025 George Song | [gsong/ccmcp@d95db76 (tag v1.4.4)](https://github.com/gsong/ccmcp/tree/d95db761fc769f2a7efa97babd2a041a6bab465f) |
| `app/connector-profiles.test.js` | The 21 tests of gsong/ccmcp `src/__tests__/selection-cache.test.ts` (sha256 `bc806c226b95bc60c6101c4210148fbefee32cb1ba7862defadc0f522140dacb`), ported to plain node tests; the store cases use the caller's folder instead of a cache folder (getCacheDir, "configDir does not match" became "the store does not match"), the damaged-file case writes the name the loader reads, and three getProjectDir cases changed with the module (only "not a git repository" falls back, to the project's real path; other git failures throw) (S99; record: [docs/decisions/OSS-connector-guard.md](docs/decisions/OSS-connector-guard.md)) | MIT ([text](LICENSES/MIT-ccmcp.txt)) | Copyright (c) 2025 George Song | [gsong/ccmcp@d95db76 (tag v1.4.4)](https://github.com/gsong/ccmcp/tree/d95db761fc769f2a7efa97babd2a041a6bab465f) |
| `app/connector-policy.js` | brendanlong/clawed-abode `src/lib/mcp-tool-filter.ts` (sha256 `c69e2a7fdc94b82217b3ba1a16568a632d9de2ed6a2440c0fc21070387bb4b3f`), ported whole to JavaScript, its zod schema unchanged; the app list and the wrapper are Mako's own (S99; record: [docs/decisions/OSS-connector-guard.md](docs/decisions/OSS-connector-guard.md)) | MIT ([text](LICENSES/MIT-clawed-abode.txt)) | Copyright (c) 2026 Brendan Long | [brendanlong/clawed-abode@93c5610](https://github.com/brendanlong/clawed-abode/tree/93c5610eea4bbc586e16886b1de5f1f31f14759e) |
| `app/connector-policy.test.js` | The 11 tests of brendanlong/clawed-abode `src/lib/mcp-tool-filter.test.ts` (sha256 `4f6b83b8255a8a6db4e01b382038b4d25fb2518d6dc5855fbc75f0fada57a089`), ported unchanged to plain node tests (S99; record: [docs/decisions/OSS-connector-guard.md](docs/decisions/OSS-connector-guard.md)) | MIT ([text](LICENSES/MIT-clawed-abode.txt)) | Copyright (c) 2026 Brendan Long | [brendanlong/clawed-abode@93c5610](https://github.com/brendanlong/clawed-abode/tree/93c5610eea4bbc586e16886b1de5f1f31f14759e) |
| `app/hidden-ascii-scanner.js` | LlamaFirewall `LlamaFirewall/src/llamafirewall/scanners/hidden_ascii_scanner.py` (sha256 `6c7b8cb4ce64a7233cb865b9379cacfe8329652098909c444572c12f4dbf8c8e`), ported whole to JavaScript (S94; record: [docs/decisions/OSS-injection-defense.md](docs/decisions/OSS-injection-defense.md)) | MIT ([text](LICENSES/MIT-LlamaFirewall.txt)) | Copyright (c) Meta Platforms, Inc. and affiliates | [meta-llama/PurpleLlama@55ff24c](https://github.com/meta-llama/PurpleLlama/tree/55ff24c1baa317094bdde042c77bf5aac01eec84/LlamaFirewall) |
| `app/hidden-ascii-scanner.test.js` | The 2 tests of LlamaFirewall `LlamaFirewall/tests/test_hidden_ascii_scanner.py` (sha256 `cd3f96ac16e77447b4844aa410b8631a292db2aa53c6a0d74034383d2a4f1277`), ported with their inputs and checks (S94) | MIT ([text](LICENSES/MIT-LlamaFirewall.txt)) | Copyright (c) Meta Platforms, Inc. and affiliates | [meta-llama/PurpleLlama@55ff24c](https://github.com/meta-llama/PurpleLlama/tree/55ff24c1baa317094bdde042c77bf5aac01eec84/LlamaFirewall) |
| `app/goal-loop/stop-hook.js` | Anthropic `ralph-loop` plugin, `plugins/ralph-loop/hooks/stop-hook.sh` (1.0.1), ported one-for-one to JavaScript (S47; record: [docs/decisions/OSS-symvibe.md](docs/decisions/OSS-symvibe.md)); Mako's changes are the required, bounded iteration cap and a message for a state file missing a field | Apache-2.0 ([text](LICENSES/Apache-2.0.txt)) | No copyright line or NOTICE file upstream; author: Anthropic (`plugin.json`) | [anthropics/claude-plugins-official@30202c7, `plugins/ralph-loop`](https://github.com/anthropics/claude-plugins-official/tree/30202c767cfaf325212b3921ab484f83adaec850/plugins/ralph-loop) |
| `app/goal-loop/goal-state.js` | The state-file layout only of `plugins/ralph-loop/scripts/setup-ralph-loop.sh` (1.0.1); the checks and the code are Mako's own (S47) | Apache-2.0 ([text](LICENSES/Apache-2.0.txt)) | No copyright line or NOTICE file upstream; author: Anthropic (`plugin.json`) | [anthropics/claude-plugins-official@30202c7, `plugins/ralph-loop`](https://github.com/anthropics/claude-plugins-official/tree/30202c767cfaf325212b3921ab484f83adaec850/plugins/ralph-loop) |
| `app/renderer/brain-map/brain.js` | The star glow, the slow wobble and the halo: bertrandmbanwi/Jarvis `jarvisOrbRenderer.js`, ported into the brain map Blue approved (S98; record: [docs/decisions/OSS-star-map.md](docs/decisions/OSS-star-map.md)). The rule that joins near stars with lines: the three.js r170 `webgl_buffergeometry_drawrange` example, computed once and not every frame. Its `snoise`, `perm` and `m9`: 3D simplex noise from webgl-noise (`src/noise3D.glsl`), shortened | MIT ([Jarvis](LICENSES/MIT-jarvis-orb.txt), [three.js](LICENSES/MIT-three.js.txt), [webgl-noise](LICENSES/MIT-webgl-noise.txt)) | Copyright (c) 2026 bertrandmbanwi; Copyright © 2010-2023 three.js authors; Copyright (C) 2011 Ashima Arts and Stefan Gustavson | [bertrandmbanwi/Jarvis@d17d396](https://github.com/bertrandmbanwi/Jarvis/tree/d17d396404515a14b8cc511dba550a107d7a53e2); [mrdoob/three.js, tag r170](https://github.com/mrdoob/three.js/tree/r170); npm `webgl-noise` 0.0.1 (the text compared; [ashima/webgl-noise](https://github.com/ashima/webgl-noise)) |
| `app/renderer/brain-map/nebula.jpg` | The Orion Nebula, ESO picture eso1723a, made smaller, its stars removed, recoloured to violet and blue by a script written with AI help (no AI picture generator); S98; record: [docs/decisions/OSS-star-map.md](docs/decisions/OSS-star-map.md). **The credit "ESO/G. Beccari, CC BY 4.0" must stay visible wherever the picture is shown**; the map draws it in its lower left corner. ESO does not endorse Mako | CC-BY-4.0 ([note](LICENSES/CC-BY-4.0-nebula-photo.txt), [licence](https://creativecommons.org/licenses/by/4.0/)) | ESO/G. Beccari | [eso1723a](https://www.eso.org/public/images/eso1723a/) |

**Shark noise (not confirmed).** `app/renderer/shark-renderer.js` is Blue's approved design's own
code (S18, docs/DECISIONS.md D-162), and `app/renderer/brain-map/shark.js` is the brain map's copy of it
(S98). Its shader functions `hash3` and `vnoise` (a hash and 3D value
noise, used by `fbm`) are credited on the approved page to Inigo Quilez's 3D value noise, under MIT.
That source and licence are **not verified**: the session that ported the code (PR #725) could not
reach a primary source (Shadertoy and iquilezles.org are outside its network). The credit stays in
the file's comment, and the functions are not swapped for another noise, because that would change
the approved look. To confirm: open Inigo Quilez's Shadertoy shader "Noise - value - 3D" and his
noise articles, compare the `hash` and `noise` functions with `hash3` and `vnoise`, and if they
match and carry an MIT header, add a row to the table above with the shader's link, year and
holder, and the licence text under `LICENSES/`.

Second try, 2026-12-24: still **not confirmed**. With both sites open to the cloud session, Shadertoy
answered with a check for human visitors, and iquilezles.org's `robots.txt` asks AI agents not to
read it, so neither was read further. (The one article an agent's fetch tool returned from a stored
copy, "morenoise", showed neither these functions nor a licence.) A person has to do this check, in
an ordinary browser (BLUE-CHECKLIST.md step 122): https://www.shadertoy.com/view/4sfGzS should be that shader (the link is from
the agent's memory, not verified; the title on the page must match). What settles it is the comment
at the top of its code (licence, year, holder) and its `hash` and `noise` functions.

## Adapted code (`app/composer/`)

Code ported from another project into one of Mako's own files. The file's header comment names what
was taken and what Mako changed. Record:
[docs/decisions/OSS-injection-defense.md](docs/decisions/OSS-injection-defense.md) (S92).

| File | Upstream files | Licence | Copyright | Source (pinned) |
|---|---|---|---|---|
| `app/composer/trust-labels.js` | FIDES's label core in Microsoft Agent Framework: `python/packages/core/agent_framework/security.py` (the label classes, `combine_labels`, `check_confidentiality_allowed`, the variable store and reference, `store_untrusted_content`, the tool-policy parse, the policy decision and the tiered result label), ported to JavaScript (S92) | MIT ([text](LICENSES/MIT-agent-framework.txt)) | Copyright (c) Microsoft Corporation | [microsoft/agent-framework@3ed5159](https://github.com/microsoft/agent-framework/tree/3ed51591a9646c47822003546e7d618495e74a27) |
| `app/composer/trust-labels.test.js` | The matching test cases of `python/packages/core/tests/test_security.py`, ported to plain node tests (S92) | MIT ([text](LICENSES/MIT-agent-framework.txt)) | Copyright (c) Microsoft Corporation | [microsoft/agent-framework@3ed5159](https://github.com/microsoft/agent-framework/tree/3ed51591a9646c47822003546e7d618495e74a27) |
| `app/composer/held-words.js` | FIDES's hide-by-default in Microsoft Agent Framework: `python/packages/core/agent_framework/security.py` (`LabelTrackingFunctionMiddleware`'s `auto_hide_untrusted`, `hide_threshold`, `_should_hide` and `_hide_item`, with its variable metadata), ported to JavaScript (S97) | MIT ([text](LICENSES/MIT-agent-framework.txt)) | Copyright (c) Microsoft Corporation | [microsoft/agent-framework@e48a96e](https://github.com/microsoft/agent-framework/tree/e48a96ed0026881e20c1cace1cf514922aca7390) |
| `app/composer/held-words.test.js` | `TestAutomaticHiding` from `python/packages/core/tests/test_security.py`, ported to plain node tests (S97) | MIT ([text](LICENSES/MIT-agent-framework.txt)) | Copyright (c) Microsoft Corporation | [microsoft/agent-framework@e48a96e](https://github.com/microsoft/agent-framework/tree/e48a96ed0026881e20c1cace1cf514922aca7390) |

## Adapted code (`app/composer/llm-guard/`)

S93 ports named parts of LLM Guard and of the detect-secrets plugins it enables into Mako's own
files (a FORK of named parts, D-126). Each file's header comment names what was taken and what Mako
changed. Record: [docs/decisions/OSS-llm-guard.md](docs/decisions/OSS-llm-guard.md). detect-secrets
has no `NOTICE` file upstream; its LICENSE ends "Copyright 2017-2018 Yelp Inc." The injection
detector is not a port: it is the `@stackone/defender` npm package, adopted whole (Blue, 2026-12-22).

| File | Upstream files | Licence | Copyright | Source (pinned) |
|---|---|---|---|---|
| `app/composer/llm-guard/secrets.js` | LLM Guard `llm_guard/input_scanners/secrets.py` (the scan, the risk score and the redaction, reworked to mask every occurrence by position) | MIT ([text](LICENSES/MIT-llm-guard.txt)) | Copyright (c) Protect AI | [protectai/llm-guard@168c103](https://github.com/protectai/llm-guard/tree/168c1034ffdb33837e7ae6fd6a16b80567c1be03) |
| `app/composer/llm-guard/secret-patterns.js` | LLM Guard's 94 plugins in `llm_guard/input_scanners/secrets_plugins/`, converted to JavaScript patterns | MIT ([text](LICENSES/MIT-llm-guard.txt)) | Copyright (c) Protect AI | [protectai/llm-guard@168c103](https://github.com/protectai/llm-guard/tree/168c1034ffdb33837e7ae6fd6a16b80567c1be03) |
| `app/composer/llm-guard/secret-patterns.js` | The 16 detect-secrets plugins LLM Guard enables, in `detect_secrets/plugins/`, converted to JavaScript patterns | Apache-2.0 ([text](LICENSES/Apache-2.0.txt)) | Copyright 2017-2018 Yelp Inc. | [Yelp/detect-secrets@5e14193](https://github.com/Yelp/detect-secrets/tree/5e141933554a0b74e7341841f318be21e895339c) |
| `app/composer/llm-guard/fixtures/secret-upstream-cases.json` | Test cases from detect-secrets `tests/plugins/` and LLM Guard `tests/input_scanners/test_secrets.py` | Apache-2.0 ([text](LICENSES/Apache-2.0.txt)); MIT ([text](LICENSES/MIT-llm-guard.txt)) | Copyright 2017-2018 Yelp Inc.; Copyright (c) Protect AI | [Yelp/detect-secrets@5e14193](https://github.com/Yelp/detect-secrets/tree/5e141933554a0b74e7341841f318be21e895339c); [protectai/llm-guard@168c103](https://github.com/protectai/llm-guard/tree/168c1034ffdb33837e7ae6fd6a16b80567c1be03) |
| `app/composer/llm-guard/fixtures/prompt-injection-cases.json` | Test cases from LLM Guard `tests/input_scanners/test_prompt_injection.py` | MIT ([text](LICENSES/MIT-llm-guard.txt)) | Copyright (c) Protect AI | [protectai/llm-guard@168c103](https://github.com/protectai/llm-guard/tree/168c1034ffdb33837e7ae6fd6a16b80567c1be03) |

## Adapted agent files (`.claude/agents/`)

These project agents (S39 and S40) are edited copies of other projects' agent prompts, or, for
`pr-reviewer`, Mako's own reviewer with parts of one folded in. Each file's header comment names its
source, its licence and what Mako changed. Details and file hashes:
[docs/decisions/OSS-ecc.md](docs/decisions/OSS-ecc.md).

| File | Upstream file | Licence | Copyright | Source (pinned) |
|---|---|---|---|---|
| `.claude/agents/security-reviewer.md` | ECC `agents/security-reviewer.md` (v2.2.3) | MIT ([text](LICENSES/MIT-ECC.txt)) | Copyright (c) 2026 Affaan Mustafa | [affaan-m/ECC@d2ef268](https://github.com/affaan-m/ECC/tree/d2ef2680594f9a17526a6e1a2e18b3d242c5d17b) |
| `.claude/agents/typescript-reviewer.md` | ECC `agents/typescript-reviewer.md` (v2.2.3) | MIT ([text](LICENSES/MIT-ECC.txt)) | Copyright (c) 2026 Affaan Mustafa | [affaan-m/ECC@d2ef268](https://github.com/affaan-m/ECC/tree/d2ef2680594f9a17526a6e1a2e18b3d242c5d17b) |
| `.claude/agents/silent-failure-hunter.md` | Anthropic `pr-review-toolkit` plugin, `agents/silent-failure-hunter.md` (1.0.1) | Apache-2.0 ([text](LICENSES/Apache-2.0.txt)) | No copyright line or NOTICE file upstream; author: Anthropic (`plugin.json`) | [anthropics/claude-plugins-official@b5b01ac, `plugins/pr-review-toolkit`](https://github.com/anthropics/claude-plugins-official/tree/b5b01ac4f889fec0c4c6bb89f27ca7c8574473f6/plugins/pr-review-toolkit) |
| `.claude/agents/pr-test-analyzer.md` | Anthropic `pr-review-toolkit` plugin, `agents/pr-test-analyzer.md` (1.0.1) | Apache-2.0 ([text](LICENSES/Apache-2.0.txt)) | No copyright line or NOTICE file upstream; author: Anthropic (`plugin.json`) | [anthropics/claude-plugins-official@b5b01ac, `plugins/pr-review-toolkit`](https://github.com/anthropics/claude-plugins-official/tree/b5b01ac4f889fec0c4c6bb89f27ca7c8574473f6/plugins/pr-review-toolkit) |
| `.claude/agents/pr-reviewer.md` | Parts of ECC `agents/code-reviewer.md` (v2.2.3), folded into Mako's own reviewer | MIT ([text](LICENSES/MIT-ECC.txt)) | Copyright (c) 2026 Affaan Mustafa | [affaan-m/ECC@d2ef268](https://github.com/affaan-m/ECC/tree/d2ef2680594f9a17526a6e1a2e18b3d242c5d17b) |
| `.claude/agents/planner.md` | ECC `agents/planner.md` (v2.2.3) | MIT ([text](LICENSES/MIT-ECC.txt)) | Copyright (c) 2026 Affaan Mustafa | [affaan-m/ECC@d2ef268](https://github.com/affaan-m/ECC/tree/d2ef2680594f9a17526a6e1a2e18b3d242c5d17b) |
| `.claude/agents/agent-evaluator.md` | ECC `agents/agent-evaluator.md` (v2.2.3) | MIT ([text](LICENSES/MIT-ECC.txt)) | Copyright (c) 2026 Affaan Mustafa | [affaan-m/ECC@d2ef268](https://github.com/affaan-m/ECC/tree/d2ef2680594f9a17526a6e1a2e18b3d242c5d17b) |
| `docs/HARNESS-CHANGES.md` | The method of ECC `agents/harness-optimizer.md` (v2.2.3), rewritten as text | MIT ([text](LICENSES/MIT-ECC.txt)) | Copyright (c) 2026 Affaan Mustafa | [affaan-m/ECC@d2ef268](https://github.com/affaan-m/ECC/tree/d2ef2680594f9a17526a6e1a2e18b3d242c5d17b) |

## Adopted skill (`.claude/skills/`)

UI UX Pro Max's core skill folder (issue #734, the S14 follow-up; Blue's decision sheet of
2026-11-16: "the core skill folder only, pinned at `4f2dbb6`"), copied from upstream's
`.claude/skills/ui-ux-pro-max/`. Every file is upstream's at the pin except one line form in
`SKILL.md`: its search command is rooted at the repository instead of `${CLAUDE_PLUGIN_ROOT}`,
which only a plugin install sets. Upstream's plugin, command-line tool and `stack` folder are not
installed. `app/ui-ux-pro-max-pin.test.js` checks each file's git blob hash against
`app/ui-ux-pro-max-pin.json`, read from upstream's tree at the pin. The search command works from
the repository or worktree root. The verdict, the pin-and-scan and the scanner's results are in
[docs/decisions/OSS-ui-ux-pro-max.md](docs/decisions/OSS-ui-ux-pro-max.md).

| File | Upstream file | Licence | Copyright | Source (pinned) |
|---|---|---|---|---|
| `.claude/skills/ui-ux-pro-max/` | `.claude/skills/ui-ux-pro-max/` (the whole folder) | MIT ([text](LICENSES/MIT-ui-ux-pro-max.txt)) | Copyright (c) 2024 Next Level Builder | [nextlevelbuilder/ui-ux-pro-max-skill@4f2dbb67e64969a9a30ab00742f2d55d66ddec2b](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/tree/4f2dbb67e64969a9a30ab00742f2d55d66ddec2b/.claude/skills/ui-ux-pro-max) |

## What is inside `kokoro.web.js`

`app/renderer/vendor/kokoro.web.js` is byte-for-byte the `dist/kokoro.web.js` file of the npm package
`kokoro-js` 1.2.1 (sha256
`6067712fe4c43cdb36c762f860a5ab8d96ea1d9c8882466438eb9f3d0d20be8f`). It is one minified file that
bundles several projects. npm declares kokoro-js and phonemizer as Apache-2.0 only, but the bundle
also carries the eSpeak NG speech engine and its data, which are licensed GPL-3.0-or-later. The
bundle has no licence comments of its own.

| Component in the bundle | Version | Licence | Copyright | Complete corresponding source (pinned) |
|---|---|---|---|---|
| **eSpeak NG** engine, compiled to WebAssembly/JavaScript with Emscripten (the `eSpeakNGWorker` class, `espeak_VOICE_*` and `synthesize_ipa` symbols), plus its `espeak-ng-data` files (phoneme tables, dictionaries, voices) | Unverified: the build doesn't record it. The Emscripten glue it uses is unchanged in espeak-ng from release 1.51.1 to `master`, so the version can't be read from it. The newest release before phonemizer.js was built (January 2025) is [1.52.0 (`4870adf`)](https://github.com/espeak-ng/espeak-ng/tree/4870adfa25b1a32b4361592f1be8a40337c58d6c) | **GPL-3.0-or-later** ([text](LICENSES/GPL-3.0.txt)); espeak-ng's README states "GPL version 3 or later". Its repository also carries `COPYING.APACHE`, `COPYING.BSD2` and `COPYING.UCD` for some parts | Copyright (C) 2005 to 2013 Jonathan Duddington; Copyright (C) 2013-2017 Reece H. Dunn; and the other eSpeak NG contributors (from espeak-ng's source headers) | [espeak-ng/espeak-ng](https://github.com/espeak-ng/espeak-ng), release [1.52.0](https://github.com/espeak-ng/espeak-ng/tree/4870adfa25b1a32b4361592f1be8a40337c58d6c) (most likely; unverified). The Emscripten build is that repository's [`emscripten/`](https://github.com/espeak-ng/espeak-ng/tree/4870adfa25b1a32b4361592f1be8a40337c58d6c/emscripten) directory; the prebuilt worker as bundled is [`src/espeakng.worker.js`](https://github.com/xenova/phonemizer.js/blob/6835144b7ee9043129222549c1ed2f6a27216278/src/espeakng.worker.js) and [`data/espeakng.worker.data`](https://github.com/xenova/phonemizer.js/blob/6835144b7ee9043129222549c1ed2f6a27216278/data/espeakng.worker.data) in phonemizer.js below |
| phonemizer.js (`phonemizer`), the wrapper that loads the eSpeak NG worker | 1.2.1 | Apache-2.0 ([text](LICENSES/Apache-2.0.txt)) for the wrapper; the eSpeak NG worker it carries is GPL-3.0-or-later (row above) | No copyright line in its LICENSE; author: Xenova (Joshua Lochner) | [xenova/phonemizer.js@6835144 ("Update to v1.2.1", the npm `gitHead`)](https://github.com/xenova/phonemizer.js/tree/6835144b7ee9043129222549c1ed2f6a27216278) |
| kokoro-js itself (`src/kokoro.js` and friends) | 1.2.1 | Apache-2.0 ([text](LICENSES/Apache-2.0.txt)) | No copyright line in its LICENSE; author: hexgrad, contributor: Xenova (`package.json`) | [hexgrad/kokoro@664c76a, `kokoro.js/` ("Update to 1.2.1", the npm `gitHead`)](https://github.com/hexgrad/kokoro/tree/664c76a704021239ba59c84dcbaa4d3dece01fe9/kokoro.js) |
| Transformers.js (`@huggingface/transformers`), web build | 3.5.1 | Apache-2.0 ([text](LICENSES/Apache-2.0.txt)) | No copyright line in its LICENSE; author: Hugging Face (`package.json`) | [huggingface/transformers.js@746c8c2 (tag 3.5.1)](https://github.com/huggingface/transformers.js/tree/746c8c25bf27c5e0684a20f76889b4bb8d23e295) |
| `@huggingface/jinja`, bundled by Transformers.js | 0.4.1 | MIT ([text](LICENSES/MIT-kokoro-bundle.txt)) | Copyright (c) 2023 Hugging Face | [npm tarball 0.4.1, which includes `src/`](https://registry.npmjs.org/@huggingface/jinja/-/jinja-0.4.1.tgz) (the package records no git commit) |
| ONNX Runtime Web (`onnxruntime-web` and `onnxruntime-common`), JavaScript only | `onnxruntime-web` 1.22.0-dev.20250409-89f8206ba4; `onnxruntime-common` 1.21.0 (the bundle carries both version strings) | MIT ([text](LICENSES/MIT-kokoro-bundle.txt)) | Copyright (c) Microsoft Corporation | [microsoft/onnxruntime@89f8206, `js/`](https://github.com/microsoft/onnxruntime/tree/89f8206ba4f1c22c39e0297fb55272e8ce8cd7d0/js) |

None of the three Apache-2.0 npm packages above ships a `NOTICE` file.

The component versions other than kokoro-js come from `kokoro.js/package-lock.json` at the kokoro-js
1.2.1 commit, plus version strings found in the bundle. That the published bundle was built from
exactly that lockfile is likely but unverified. The bundle may also hold small modules that its
upstream builds compiled in and that this table doesn't name; a string search found no sign of the
other packages in that lockfile's dependency tree (`long`, `flatbuffers`, `guid-typescript`,
`protobufjs`, `platform`).

### Earlier copies in this repository's history

`app/renderer/vendor/kokoro.web.js` was added in commit `d2b2eea` (PR #19, 2026-06-30) and has not
changed since: the copy in `d2b2eea` and the copy on `main` have the same sha256. Everything in
this notice applies to that file in every commit since `d2b2eea`, including the earlier copies.

The same commit also added `app/renderer/vendor/transformers.web.min.js`, byte-for-byte the
`dist/transformers.web.min.js` of `@huggingface/transformers` 3.8.1 (Apache-2.0, Hugging Face;
source: [huggingface/transformers.js@2ec882e (tag 3.8.1)](https://github.com/huggingface/transformers.js/tree/2ec882e739e4cb461f8d440d4d7394cbf5372429)).
Commit `efa5207` removed it the same day and `.gitignore` keeps it out, so only the history holds it.
It does not contain eSpeak NG.

## npm packages outside the permissive list

`npm ci` in `app/` installs these from the npm registry; none of them is stored in this repository.
They are the only packages in `app/package-lock.json` whose declared licence isn't one of the
permissive licences listed in `app/licence-policy.js` (S57). Each is an optional platform package
of sharp, which `@huggingface/transformers` depends on; npm installs only the one for the machine it
runs on. The libvips image library in them is LGPL-3.0-or-later and stays a separate prebuilt
library that sharp loads at run time.

| npm package | Version | Licence (as declared) | Source |
|---|---|---|---|
| `@img/sharp-libvips-darwin-arm64` | 1.2.4 | LGPL-3.0-or-later | [lovell/sharp-libvips](https://github.com/lovell/sharp-libvips) |
| `@img/sharp-libvips-darwin-x64` | 1.2.4 | LGPL-3.0-or-later | [lovell/sharp-libvips](https://github.com/lovell/sharp-libvips) |
| `@img/sharp-libvips-linux-arm` | 1.2.4 | LGPL-3.0-or-later | [lovell/sharp-libvips](https://github.com/lovell/sharp-libvips) |
| `@img/sharp-libvips-linux-arm64` | 1.2.4 | LGPL-3.0-or-later | [lovell/sharp-libvips](https://github.com/lovell/sharp-libvips) |
| `@img/sharp-libvips-linux-ppc64` | 1.2.4 | LGPL-3.0-or-later | [lovell/sharp-libvips](https://github.com/lovell/sharp-libvips) |
| `@img/sharp-libvips-linux-riscv64` | 1.2.4 | LGPL-3.0-or-later | [lovell/sharp-libvips](https://github.com/lovell/sharp-libvips) |
| `@img/sharp-libvips-linux-s390x` | 1.2.4 | LGPL-3.0-or-later | [lovell/sharp-libvips](https://github.com/lovell/sharp-libvips) |
| `@img/sharp-libvips-linux-x64` | 1.2.4 | LGPL-3.0-or-later | [lovell/sharp-libvips](https://github.com/lovell/sharp-libvips) |
| `@img/sharp-libvips-linuxmusl-arm64` | 1.2.4 | LGPL-3.0-or-later | [lovell/sharp-libvips](https://github.com/lovell/sharp-libvips) |
| `@img/sharp-libvips-linuxmusl-x64` | 1.2.4 | LGPL-3.0-or-later | [lovell/sharp-libvips](https://github.com/lovell/sharp-libvips) |
| `@img/sharp-wasm32` | 0.34.5 | Apache-2.0 AND LGPL-3.0-or-later AND MIT | [lovell/sharp](https://github.com/lovell/sharp) |
| `@img/sharp-win32-arm64` | 0.34.5 | Apache-2.0 AND LGPL-3.0-or-later | [lovell/sharp](https://github.com/lovell/sharp) |
| `@img/sharp-win32-ia32` | 0.34.5 | Apache-2.0 AND LGPL-3.0-or-later | [lovell/sharp](https://github.com/lovell/sharp) |
| `@img/sharp-win32-x64` | 0.34.5 | Apache-2.0 AND LGPL-3.0-or-later | [lovell/sharp](https://github.com/lovell/sharp) |

The full LGPL-3.0 text isn't in `LICENSES/` yet; each package ships its own licence files.

## Downloaded at runtime, not in this repository

Read-aloud downloads these when it first runs; none of them is stored in the repository:

- The Kokoro model weights and voice files, from Hugging Face
  (`onnx-community/Kokoro-82M-v1.0-ONNX`), under the terms that repository states.

The Composer's injection detector (S93) downloads nothing: its model is bundled in the
`@stackone/defender` npm package (Apache-2.0, StackOne; pinned at 0.9.9 in `app/package.json`),
which `npm ci` installs in `app/node_modules`.

The ONNX Runtime WebAssembly binaries are no longer downloaded: read-aloud and Dictate load them
from the `onnxruntime-web` (MIT) and `@huggingface/transformers` (Apache-2.0) packages that `npm ci`
installs in `app/node_modules` (`app/renderer/speech-runtime-paths.js`, issue #274).

## How each version was checked

On 2026-11-07, each npm package named above was downloaded with `npm pack`, and each file in
`app/renderer/vendor/` matched the named file in that package exactly (sha256). For
`kokoro.web.js`, the gzip-compressed, base64-encoded eSpeak NG blob inside it is identical to the
one in `phonemizer` 1.2.0 and 1.2.1's `dist/phonemizer.js`, and kokoro-js 1.2.1's lockfile pins
1.2.1. Each commit linked above is the package's npm `gitHead`, or a tag that resolves to that
commit, except espeak-ng (version unverified, above) and `@huggingface/jinja` (no `gitHead`).

The two fonts (S66, 2026-11-24) were checked the same way against their upstream release files
rather than npm: `Inter-4.1.zip` (sha256 `9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e`)
and `CascadiaCode-2407.24.zip` (sha256 `e67a68ee3386db63f48b9054bd196ea752bc6a4ebb4df35adce6733da50c8474`),
downloaded from each project's GitHub release for the tag linked above; each font file here is the
named file in its zip, byte for byte (`InterVariable.woff2` sha256 `693b77d4…29a8e3`,
`CascadiaCode.woff2` sha256 `3ec1f7e7…bc60dccc`). The fonts are copied unmodified, so the Reserved
Font Name in Cascadia Code's licence doesn't apply (it restricts modified versions). The licence
texts in `LICENSES/` are each project's own licence file at that tag.

## File checksums

SHA-256 pins the vendored files and linked licence texts checked into the repository.
The test treats CRLF as LF for JavaScript, CSS and plain text; it hashes binary files byte for byte.

| File | SHA-256 |
|---|---|
| `app/renderer/vendor/addon-fit.js` | `ba3ea256ce0620a0992a197d6c9baea64823fc93d8da07a9e366ca9943c18527` |
| `app/renderer/vendor/addon-unicode11.js` | `72353b5178e1a7382716df1cfedf8ab070eea655d38995bb9f4f284fe56e2f2b` |
| `app/renderer/vendor/addon-web-links.js` | `b74864125ef3889753b94e61eb4dabb99b2a27f920f0c9a7bd53cbe6d10f032a` |
| `app/renderer/vendor/addon-webgl.js` | `b85f8d4b3e9756bebb757e3fe47134d70f03ea3d6b187624426d2e2b65dec06c` |
| `app/renderer/vendor/fonts/CascadiaCode.woff2` | `3ec1f7e7250c055d35504a1500e8a9ba12b26f25214a86da6537e28abc60dccc` |
| `app/renderer/vendor/fonts/InterVariable.woff2` | `693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3` |
| `app/renderer/vendor/kokoro.web.js` | `6067712fe4c43cdb36c762f860a5ab8d96ea1d9c8882466438eb9f3d0d20be8f` |
| `app/renderer/vendor/three/addons/postprocessing/EffectComposer.js` | `9936afeb9cf7743ad8263efe3d5e75fc3af487f21456797e93e8b9ed72237b42` |
| `app/renderer/vendor/three/addons/postprocessing/MaskPass.js` | `328cf7db0da5d9be83ffe39d54b01d5ac1fddf108cc98182ddbb056f5c8b537f` |
| `app/renderer/vendor/three/addons/postprocessing/OutputPass.js` | `5cc29024844fdbaf2dcc753fceda5d41607662b5e0e946ccac937034ef3e1137` |
| `app/renderer/vendor/three/addons/postprocessing/Pass.js` | `52f4a298d2ab39c5f034af04a7a9f184b8a1d7976f17a85abe120779f088d8de` |
| `app/renderer/vendor/three/addons/postprocessing/RenderPass.js` | `3b1f50e44846820331fe5e04028c20b6c1e1a14bcb10dbd56bfeee476d97b53b` |
| `app/renderer/vendor/three/addons/postprocessing/ShaderPass.js` | `e1127e62e93a629106702697311098863b71c69311ddf1a67aa2975cf4232413` |
| `app/renderer/vendor/three/addons/postprocessing/UnrealBloomPass.js` | `22b95440b70ce58b0095d3915f71a34b712fe29ac51c6e2e81beb5e9490d34f4` |
| `app/renderer/vendor/three/addons/shaders/CopyShader.js` | `4e3346db194db56a596cd074e9bdb39fb5eb52040c333e0d29dc4eb1324d3b1d` |
| `app/renderer/vendor/three/addons/shaders/LuminosityHighPassShader.js` | `8f0e847eeecb23a0a5401a27e4ed2bbcd6d0753ea00abf953bc264545162b3f9` |
| `app/renderer/vendor/three/addons/shaders/OutputShader.js` | `53a52e430c27bc36ceaab8ae90a2b4af7b02672d7ee4b29d6ba3c28e09c92c2a` |
| `app/renderer/vendor/three/three.module.min.js` | `3e690ac7d180b0aadf0891bea39eec643e29e2d3e75c99b18689518665f69ba6` |
| `app/renderer/vendor/xterm.css` | `854a7c0fb70e8b1a083c16797ab827299fb18744f5ad34f227b48337e33293c6` |
| `app/renderer/vendor/xterm.js` | `14903579ff54664cd72f8e8699e6961a6272c21863ec1c3b118cdc8af5d4a972` |
| `LICENSES/Apache-2.0.txt` | `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30` |
| `LICENSES/CC-BY-4.0-nebula-photo.txt` | `f1c418a8a9832e500c9829f59fe8a88d78ee0677bd563a61613b7020da4a1972` |
| `LICENSES/GPL-3.0.txt` | `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986` |
| `LICENSES/MIT-ccmcp.txt` | `1569098068ccdc1b6b6817d44531f9892a8918d5a46e06b0a9623918d4a3f510` |
| `LICENSES/MIT-clawed-abode.txt` | `239ec04a831038a10b4bad8c4b603118033b168dfc5783abb2183a3b71c51fd6` |
| `LICENSES/MIT-agent-framework.txt` | `646f8936b8ddcd14e13e578ff6857e368780b0d1a4f6066bee89211923a373e2` |
| `LICENSES/MIT-ECC.txt` | `326146379f01bb137c0a5d3c54770c1aa31076705c8b88a7f6b26a460f6221b2` |
| `LICENSES/MIT-LlamaFirewall.txt` | `da6d3703ed11cbe42bd212c725957c98da23cbff1998c05fa4b3d976d1a58e93` |
| `LICENSES/MIT-jarvis-orb.txt` | `e8023149496a153cb8da46473a876e4fec440dc378f42b978df1bf10d15af9ee` |
| `LICENSES/MIT-kokoro-bundle.txt` | `01fa396390f296fc111c9c6d4e88b0719d6fe0cbeaa3bb1dc276d49feba9e64e` |
| `LICENSES/MIT-llm-guard.txt` | `31dcbe8e380febbbe677c74631d0d84108bb48fc9de5f8ac2cac5c9862741822` |
| `LICENSES/MIT-pixel-agents.txt` | `20729e3cb9d06d64cdf78d43070ead3eae96e67a5b35b1aa35b5520906cb8ab5` |
| `LICENSES/MIT-ui-ux-pro-max.txt` | `738f69dfa83db5c347c678fb9d90e560877059f0de93a327c39001bff92dc014` |
| `LICENSES/MIT-three.js.txt` | `852e0e8699169bf9f6fdc6bda3e682d078dcbc738b5d33e74df594721bff271d` |
| `LICENSES/MIT-webgl-noise.txt` | `bdafce1bb01517c9ae6c4f3620c01340790b5e9d039ae9e356347d1174250916` |
| `LICENSES/MIT-xterm.js.txt` | `647680a4785240f888d42260bf7b7b6c121fca920712ca84d5d80e698d806e7a` |
| `LICENSES/OFL-1.1-CascadiaCode.txt` | `82c05d6c53dfa0c9025985c19e371810020b74ed2c61d51d370f2a8ab2506d52` |
| `LICENSES/OFL-1.1-Inter.txt` | `262481e844521b326f5ecd053e59b98c8b2da78c8ee1bdbb6e8174305e54935a` |

## Keeping this file current

Anyone who adds, replaces or updates a file under `app/renderer/vendor/` updates its row here, and
adds any new licence text to `LICENSES/`. Update the checksums above after verifying changed files
and licence texts against upstream. The test `app/third-party-notices.test.js` (run by
`npm test` in `app/`) checks that every tracked file under `app/renderer/vendor/` has a row, that
every row names a tracked file, every licence cell is filled, and the vendored files and linked
licence texts match their recorded checksums. Since S57 it also
fails if an npm package in `app/package-lock.json` or a row in this file's file tables carries a
licence that isn't on the permissive list in `app/licence-policy.js` and isn't one of that file's
named exceptions, and if the npm table above doesn't list exactly those exceptions with the
licence and version the lockfile has.
