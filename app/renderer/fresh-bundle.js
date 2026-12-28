// Issue #1112: a way out of a speech bundle that can load nothing more.
//
// The bundled transformers.js (inside vendor/kokoro.web.js, and Dictate's own copy) keeps the promise
// of its first ONNX session for good and awaits it before every later one (`wasmInitPromise`). When
// that first session fails, a graphics card short of memory say, every later load in this window
// rejects with that SAME error, the processor (WASM) one included, until Mako restarts.
//
// So the sign is exact: an error object this bundle already threw once. Only then is the module
// loaded again under another address, which gives a copy with no failed session, and the load is
// tried on that copy. Any other failure (a download, a real processor failure) goes on as it is.
//
//   first          the bundle already imported
//   importAgain(n) -> Promise of a new copy of it, the nth
//   load(bundle, ...args) -> Promise of the model
export function createFreshBundleLoad({ first, importAgain, load }) {
  let current = first;
  let renewing = null;
  let copies = 0;
  const thrown = new WeakSet(); // every error a load gave; a second time means a stuck bundle

  async function attempt(bundle, args) {
    try { return { model: await load(bundle, ...args) }; } catch (error) {
      const known = error !== null && typeof error === 'object';
      const stuck = known && thrown.has(error);
      if (known) thrown.add(error);
      return { error, stuck };
    }
  }

  // One new copy for the loads that found the same bundle stuck, never one each.
  function renew(stuckBundle) {
    if (current !== stuckBundle) return Promise.resolve(current);
    renewing ??= importAgain(++copies)
      .then((bundle) => { current = bundle; return bundle; })
      .finally(() => { renewing = null; });
    return renewing;
  }

  return async function loadWithFreshBundle(...args) {
    const used = current;
    let result = await attempt(used, args);
    if (result.stuck) {
      let bundle;
      try { bundle = await renew(used); } catch (e) {
        throw new Error(`the speech code could not be loaded again (${(e && e.message) || e}) after: ${result.error.message}`, { cause: e });
      }
      result = await attempt(bundle, args);
    }
    if ('error' in result) throw result.error;
    return result.model;
  };
}
