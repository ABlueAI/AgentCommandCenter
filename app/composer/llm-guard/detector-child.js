'use strict';

// S93: the injection detector's child process. detector.js starts it with process.execPath and a
// child-only ELECTRON_RUN_AS_NODE=1 (the followup-child.js pattern), an allowlisted environment and
// no shell. It loads LLM Guard's V2 model through @huggingface/transformers (already a Mako
// dependency) and answers classification requests over stdin and stdout, one JSON object per line.
//
//   argv[2]  the model cache folder (Mako's own, under userData)
//   argv[3]  "download" to allow the one-time download from huggingface.co, else "local-only"
//
// First line out: { "ready": true, "model": ..., "revision": ... } once loaded, or
// { "fatal": "<reason>" } and exit code 2. Then, for each line in { "id": n, "inputs": [...] },
// one line out: { "id": n, "results": [{ "label", "score" }, ...] } or { "id": n, "error": "..." }.
// Text travels only through stdin; nothing is written to disk but the model cache.

const { sliceWhole } = require('../../slice-whole');
const readline = require('node:readline');
const { MODEL } = require('./prompt-injection');

const MAX_INPUTS = 512;
const MAX_INPUT_CHARS = 1024;

function out(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

// The fatal line is written before the exit, not cut off by it (a pipe write can be asynchronous
// on Windows): the parent reports this reason, and BLUE-CHECKLIST step 114 asks Blue to copy it.
function quit(reason) {
  process.stdout.write(`${JSON.stringify({ fatal: reason })}\n`, () => process.exit(2));
}

function reasonOf(e) {
  return sliceWhole(String((e && e.message) || e).replace(/\s+/g, ' '), 300);
}

async function main() {
  const cacheDir = process.argv[2];
  const mode = process.argv[3];
  if (typeof cacheDir !== 'string' || !cacheDir || (mode !== 'download' && mode !== 'local-only')) {
    quit('started without a cache folder and a download mode');
    return;
  }
  let classifier;
  try {
    const { pipeline, env } = require('@huggingface/transformers');
    env.cacheDir = cacheDir;
    env.useFSCache = true;
    if (mode === 'download') {
      env.allowLocalModels = false;
      env.allowRemoteModels = true;
    } else {
      // Only the cache: transformers.js looks in the cache first, then in localModelPath, which
      // points at a folder that is never written, so nothing but the cached download is read.
      env.allowLocalModels = true;
      env.localModelPath = require('node:path').join(cacheDir, 'no-local-models');
      env.allowRemoteModels = false;
    }
    classifier = await pipeline('text-classification', MODEL.id, { revision: MODEL.revision, dtype: MODEL.dtype, device: 'cpu' });
  } catch (e) {
    quit(`the detector model did not load: ${reasonOf(e)}`);
    return;
  }
  out({ ready: true, model: MODEL.id, revision: MODEL.revision });

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    let req;
    try { req = JSON.parse(line); } catch { out({ id: null, error: 'a request was not JSON' }); continue; }
    const id = req && Number.isInteger(req.id) ? req.id : null;
    const inputs = req && req.inputs;
    if (id === null || !Array.isArray(inputs) || inputs.length === 0 || inputs.length > MAX_INPUTS
      || inputs.some((t) => typeof t !== 'string' || t.length > MAX_INPUT_CHARS)) {
      out({ id, error: 'a request was out of shape' });
      continue;
    }
    try {
      const raw = await classifier(inputs, { top_k: 1 });
      // One input answers one object or a one-item list, depending on the version: normalise.
      const list = Array.isArray(raw) ? raw : [raw];
      const results = list.map((r) => (Array.isArray(r) ? r[0] : r)).map((r) => ({ label: r && r.label, score: r && r.score }));
      out({ id, results });
    } catch (e) {
      out({ id, error: `the detector failed: ${reasonOf(e)}` });
    }
  }
}

main().catch((e) => quit(`the detector stopped: ${reasonOf(e)}`));
