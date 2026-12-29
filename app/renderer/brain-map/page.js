// The map's own page inside Mako's page. The approved map was written as a whole web page: its own
// ids, its own style sheet, names placed in window pixels. openPage gives it the same thing in a
// box: a shadow root (its ids and styles can't meet Mako's), a size of its own, and listeners that
// go quiet when the box is hidden or closed. New code (S98); the approved files' changes to use it
// are listed in app/brain-map-approved.test.js.
import { MARKUP } from './page-markup.js';

const openIn = new WeakMap(); // host -> close: a box holds one map, also after one that failed to open

export async function openPage(host) {
  openIn.get(host)?.();
  const frame = document.createElement('div');
  frame.style.position = 'absolute';
  frame.style.inset = '0';
  const root = frame.attachShadow({ mode: 'open' });
  const sheet = document.createElement('link');
  sheet.rel = 'stylesheet';
  const styled = new Promise((done, no) => {
    sheet.onload = done;
    sheet.onerror = () => no(new Error("the map's style sheet did not load"));
  });
  sheet.href = new URL('./brain-map.css', import.meta.url).href;
  const body = document.createElement('div');
  body.id = 'page';
  body.innerHTML = MARKUP;
  root.append(sheet, body);
  host.append(frame);

  const stops = [];
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    frame.remove();
    for (const stop of stops) stop();
    if (openIn.get(host) === close) openIn.delete(host);
  };
  openIn.set(host, close);
  try {
    await styled;
    if (closed) throw new Error('the map was closed while it was opening');
    if (!frame.clientWidth || !frame.clientHeight) throw new Error('the map was opened in a hidden box');
  } catch (e) { close(); throw e; }

  const box = () => frame.getBoundingClientRect();
  const size = () => ({ width: frame.clientWidth, height: frame.clientHeight });
  const shown = () => !closed && frame.clientWidth > 0 && frame.clientHeight > 0 && document.visibilityState !== 'hidden';
  // A key belongs to the map only while the keyboard is in it, or nowhere: never while Blue types in
  // a pane or another box of Mako's.
  const mine = () => { const at = document.activeElement; return !at || at === document.body || at === frame; };

  // The approved code's window listeners. 'resize' means this box, and is not told of a hidden one.
  // It is told of the size once at the start: the box may have changed while the projects were read.
  function listen(type, fn, options) {
    if (type === 'resize') {
      let last = { width: 0, height: 0 };
      const watch = new ResizeObserver(() => {
        const now = size();
        if (!now.width || !now.height || (now.width === last.width && now.height === last.height)) return;
        last = now;
        fn(now);
      });
      watch.observe(frame);
      stops.push(() => watch.disconnect());
      return;
    }
    const heard = (e) => {
      if (!shown() || e.defaultPrevented) return;
      if (type === 'keydown' && !mine()) return;
      fn(e);
    };
    window.addEventListener(type, heard, options);
    stops.push(() => window.removeEventListener(type, heard, options));
  }
  // fn every ms while the map is on screen; a run still going is never started twice.
  function every(ms, fn) {
    let busy = false;
    const timer = setInterval(async () => {
      if (busy || !shown()) return;
      busy = true;
      try { await fn(); } finally { busy = false; }
    }, ms);
    stops.push(() => clearInterval(timer));
  }
  return { root, body, box, size, shown, listen, every, close, closed: () => closed, atClose: (fn) => { stops.push(fn); } };
}
