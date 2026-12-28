// Issue #1112: a way out of a speech bundle that can load nothing more.
//
// The bundled transformers.js (inside vendor/kokoro.web.js, and Dictate's own copy) keeps the promise
// of its first ONNX session for good and awaits it before every later one (`wasmInitPromise`). When
// that first session fails, a graphics card short of memory say, every later load in this window
// fails with that SAME error, the processor (WASM) one included, until Mako restarts.
//
// So a load that fails with the very error the same copy gave last time runs again on a new copy: the
// module imported under another address, which has no failed session. "The very error" is the same
// object, or the same bare number, which ONNX Runtime's C++ side throws. Any other failure (a
// download, a real processor failure) goes on as it is.
//
//   first          the bundle already imported
//   importAgain(n) -> Promise of a new copy of it, the nth
//   load(bundle, ...args) -> Promise of the model
//   name           for the log line
//   maybeStuck(bundle) -> true when a session may have started on it. For a model of several files:
//                  they download side by side, so a load on a stuck copy would fail while one still
//                  downloads, and the next would fetch it a second time. A load after a failed one then
//                  starts on a new copy, before anything is fetched. A failed download starts no
//                  session, so it must answer false: being offline then never uses up the copies.
//
// A stuck copy stays in memory until Mako closes, so there are at most MAX_COPIES new ones. After
// that the last copy is used as it is, and a failure it repeats says to restart Mako.
export const MAX_COPIES = 4;

const reasonOf = (e) => String((e && e.message) || e);

export function createFreshBundleLoad({ first, importAgain, load, name = 'speech model', maybeStuck = () => false }) {
  let current = first;
  let renewing = null;
  let copies = 0;
  const failures = new Map(); // bundle -> { error }: what its last load failed with

  // One new copy for the loads that found the same bundle stuck, never one each.
  function renew(stuck) {
    if (current !== stuck) return Promise.resolve(current);
    if (renewing) return renewing;
    const reason = reasonOf(failures.get(stuck).error);
    const n = ++copies;
    console.warn(`[${name}] a load failed (${reason.slice(0, 200)}); the next one uses a new copy of the speech code (${n} of ${MAX_COPIES})`);
    renewing = importAgain(n)
      .then((bundle) => { failures.delete(stuck); current = bundle; return bundle; }, (e) => {
        throw new Error(`${reason.slice(0, 80)} (and the speech code could not be loaded again: ${reasonOf(e).slice(0, 60)})`, { cause: e });
      })
      .finally(() => { renewing = null; });
    return renewing;
  }

  async function attempt(bundle, args) {
    try { return { model: await load(bundle, ...args) }; } catch (error) {
      const last = failures.get(bundle);
      failures.set(bundle, { error });
      return { error, repeated: last !== undefined && Object.is(last.error, error) };
    }
  }

  return async function loadWithFreshBundle(...args) {
    let used = current;
    if (failures.has(used) && copies < MAX_COPIES && maybeStuck(used)) used = await renew(used);
    let result = await attempt(used, args);
    if (result.repeated && (current !== used || copies < MAX_COPIES)) result = await attempt(await renew(used), args);
    if (result.repeated) throw new Error(`restart Mako to try again: ${reasonOf(result.error)}`, { cause: result.error });
    if ('error' in result) throw result.error;
    return result.model;
  };
}
