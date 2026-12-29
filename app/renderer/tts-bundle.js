// The read-aloud bundle as tts.js uses it: vendor/kokoro.web.js, with a load that gets past a failed
// first ONNX session (issue #1112; fresh-bundle.js says why). `env` is the first copy's, which tts.js
// points at the local runtime before each load (#274); a later copy gets the same path here.
import * as vendor from './vendor/kokoro.web.js';
import { configureTtsRuntime } from './speech-runtime-paths.js';
import { createFreshBundleLoad } from './fresh-bundle.js';

export const env = vendor.env;

export const KokoroTTS = {
  from_pretrained: createFreshBundleLoad({
    name: 'read aloud',
    first: vendor,
    importAgain: async (n) => {
      const again = await import(`./vendor/kokoro.web.js?again=${n}`);
      configureTtsRuntime(again.env);
      return again;
    },
    load: (bundle, ...args) => bundle.KokoroTTS.from_pretrained(...args),
  }),
};
