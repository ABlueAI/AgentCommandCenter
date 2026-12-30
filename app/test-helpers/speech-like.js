'use strict';
// A made-up sound with the timing of speech, for the shark's glow tests (S81): syllables of uneven
// length and strength about 4 to 5 times a second, a short gap after each word, and a longer pause
// between phrases. Not a voice: it stands in for Kokoro, whose model CI's unit tests don't download.
// Written as one plain function, so voice-glow-harness.js can also run it inside its page.
function speechLike(seconds, rate) {
  const out = new Float32Array(Math.floor(seconds * rate));
  let seed = 7;
  const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  let t = 0.1;
  for (let word = 0; t < seconds; word++) {
    const syllables = 1 + Math.floor(rand() * 3);
    for (let s = 0; s < syllables; s++) {
      const len = 0.16 + rand() * 0.1;
      const gain = 0.12 + rand() * 0.25;
      const pitch = 110 + rand() * 40;
      for (let i = 0; i < len * rate; i++) {
        const at = Math.floor(t * rate) + i;
        if (at < out.length) out[at] = gain * Math.sin((Math.PI * i) / (len * rate)) * Math.sin((2 * Math.PI * pitch * i) / rate);
      }
      t += len;
    }
    t += word % 5 === 4 ? 0.6 : 0.05;
  }
  return out;
}
module.exports = { speechLike };
