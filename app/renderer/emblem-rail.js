'use strict';
// S66: the repo emblem rail (docs/DESIGN-BRIEF-1.1.md sections 1, 3.4 and 8). A narrow rail of round
// emblems, one per repo, down the left of the three-tab layout: the repo's first letter on one of
// the eight emblem colours (a stable choice per repo name), a red "needs you" dot that S19 sets, and
// a click that switches to that repo. Repo names are untrusted (folder names), so they reach the DOM
// only as text and attribute values on fixed attribute names.
//
// S73 (D-100): rail favourites and sorting. Blue favourites a repo (right-click, or F on a focused
// emblem) and moves a favourite up or down (Alt+Up, Alt+Down). Favourites come first, in his order,
// then every other repo in the picker's order, and the 64-emblem cap applies after that ordering, so
// a favourite always stays on the rail. A favourite whose folder isn't listed right now is kept in
// the saved list (a drive that is offline comes back), but not drawn. The repo selected in the
// picker is always drawn: past the cap it takes the last non-favourite slot, so any repo can be
// reached on the rail and favourited there.
//
// Dual browser-<script> / CommonJS module; the pure parts are tested in plain node
// (emblem-rail.test.js), the DOM in the shell's Electron harness.

(function publish(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ccEmblemRail = api;
})(typeof window !== 'undefined' ? window : globalThis, function factory() {
  const SLOTS = 8;
  const MAX_EMBLEMS = 64;
  const MAX_FAVOURITES = MAX_EMBLEMS;
  const MAX_VALUE_LENGTH = 1024;

  // The saved favourites: a list of repo values (the picker's option values), each once, at most 64.
  // main.js checks the same shape when it saves or reads settings.json.
  function validFavourites(v) {
    return Array.isArray(v) && v.length <= MAX_FAVOURITES
      && v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= MAX_VALUE_LENGTH)
      && new Set(v).size === v.length;
  }

  // Favourites first, in the saved order, then the rest in their given order. Returns new objects
  // with `favourite` set; a favourite not in `repos` is skipped.
  function orderRepos(repos, favourites) {
    const list = Array.isArray(repos) ? repos : [];
    const favs = validFavourites(favourites) ? favourites : [];
    const byValue = new Map();
    for (const r of list) if (r && !byValue.has(r.value)) byValue.set(r.value, r);
    const out = [];
    for (const v of favs) if (byValue.has(v)) out.push({ ...byValue.get(v), favourite: true });
    const favSet = new Set(favs);
    for (const r of byValue.values()) if (!favSet.has(r.value)) out.push({ ...r, favourite: false });
    return out;
  }

  // The emblems to draw: the ordered list cut to `max`, except that the selected repo, if it is past
  // the cut, takes the place of the last non-favourite drawn (favourites are never pushed off).
  // With every slot a favourite, the selected repo is not drawn (a 65th favourite is refused anyway).
  function capRepos(ordered, selected, max) {
    const list = Array.isArray(ordered) ? ordered : [];
    const out = list.slice(0, max);
    if (!selected || out.some((r) => r.value === selected)) return out;
    const sel = list.find((r) => r.value === selected);
    if (!sel) return out;
    for (let i = out.length - 1; i >= 0; i -= 1) {
      if (!out[i].favourite) { out[i] = sel; return out; }
    }
    return out;
  }

  // Add a repo at the end of the favourites, or remove it. Returns { ok, list, reason }.
  function toggleFavourite(favourites, value) {
    const favs = validFavourites(favourites) ? favourites.slice() : [];
    if (typeof value !== 'string' || !value || value.length > MAX_VALUE_LENGTH) return { ok: false, list: favs, reason: 'invalid-repo' };
    const i = favs.indexOf(value);
    if (i >= 0) { favs.splice(i, 1); return { ok: true, list: favs }; }
    if (favs.length >= MAX_FAVOURITES) return { ok: false, list: favs, reason: 'too-many-favourites' };
    favs.push(value);
    return { ok: true, list: favs };
  }

  // Move a favourite one place up (delta -1) or down (+1) among the favourites that are drawn
  // (`shown`, the values on the rail now), so a move always changes what Blue sees. A favourite
  // that is not drawn keeps its place in the list.
  function moveFavourite(favourites, value, delta, shown) {
    const favs = validFavourites(favourites) ? favourites.slice() : [];
    const visible = Array.isArray(shown) ? favs.filter((v) => shown.includes(v)) : favs.slice();
    const at = visible.indexOf(value);
    const to = at + (delta < 0 ? -1 : 1);
    if (at < 0) return { ok: false, list: favs, reason: 'not-a-favourite' };
    if (to < 0 || to >= visible.length) return { ok: false, list: favs, reason: 'at-the-end' };
    const a = favs.indexOf(value);
    const b = favs.indexOf(visible[to]);
    favs[a] = visible[to];
    favs[b] = value;
    return { ok: true, list: favs };
  }

  // FNV-1a over the name's UTF-16 code units: the same repo always gets the same colour slot (1-8).
  function colourSlot(name) {
    let h = 0x811c9dc5;
    const s = String(name || '');
    for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return (h % SLOTS) + 1;
  }

  // The emblem's letter: the first letter or digit of the name, upper-cased; "?" when there is none.
  function emblemLetter(name) {
    const m = /[\p{L}\p{N}]/u.exec(String(name || ''));
    return m ? m[0].toLocaleUpperCase() : '?';
  }

  /**
   * deps: { doc, host (the rail element), onSelect(repoValue), log(line),
   *         onFavouritesChange(list) (S73: called with the new list after Blue changes it) }
   * Returns { render(repos, selectedValue), setNeedsYou(repoValue, on), setFavourites(list),
   *           getFavourites() }.
   * repos: [{ value, name }] (value is the repo picker's option value).
   */
  function createEmblemRail(deps) {
    const { doc, host } = deps;
    if (!host) throw new Error('emblem-rail: the rail element is missing');
    const log = typeof deps.log === 'function' ? deps.log : () => {};
    const needs = new Set();
    let current = { repos: [], selected: '' };
    let favourites = [];

    function changeFavourites(result, value) {
      if (!result.ok) {
        if (result.reason !== 'at-the-end') log(`[shell] rail favourites: ${result.reason}\n`);
        return;
      }
      favourites = result.list;
      render(current.repos, current.selected, value);
      if (typeof deps.onFavouritesChange === 'function') {
        try { deps.onFavouritesChange(favourites.slice()); }
        catch { log('[shell] rail favourites: save-failed\n'); }
      }
    }

    host.setAttribute('role', 'navigation');
    host.setAttribute('aria-label', 'Repos');
    const list = doc.createElement('ul');
    list.className = 'mk-rail-list';
    host.appendChild(list);

    // repos is the picker's full list; the cap applies after favourites are put first.
    function render(repos, selected, focusValue) {
      current = { repos: Array.isArray(repos) ? repos.slice() : [], selected: selected || '' };
      const drawn = capRepos(orderRepos(current.repos, favourites), current.selected, MAX_EMBLEMS);
      while (list.firstChild) list.removeChild(list.firstChild);
      for (const r of drawn) {
        const li = doc.createElement('li');
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = `mk-emblem mk-emblem-${colourSlot(r.name)}`;
        b.textContent = emblemLetter(r.name);
        const label = [r.name, r.favourite ? 'favourite' : '', needs.has(r.value) ? 'needs you' : ''].filter(Boolean).join(', ');
        b.setAttribute('aria-label', label);
        b.setAttribute('title', `${label} (right-click or F: ${r.favourite ? 'unfavourite' : 'favourite'}${r.favourite ? '; Alt+Up or Alt+Down: move' : ''})`);
        b.setAttribute('aria-current', r.value === current.selected ? 'true' : 'false');
        if (r.favourite) {
          const star = doc.createElement('span');
          star.className = 'mk-emblem-star';
          star.setAttribute('aria-hidden', 'true');
          b.appendChild(star);
        }
        if (needs.has(r.value)) {
          const dot = doc.createElement('span');
          dot.className = 'mk-emblem-dot';
          dot.setAttribute('aria-hidden', 'true');
          b.appendChild(dot);
        }
        b.addEventListener('click', () => {
          try { deps.onSelect(r.value); }
          catch { log('[shell] switching repo from the emblem rail failed: select-failed\n'); }
        });
        b.addEventListener('contextmenu', (e) => {
          if (e && typeof e.preventDefault === 'function') e.preventDefault();
          changeFavourites(toggleFavourite(favourites, r.value), r.value);
        });
        b.addEventListener('keydown', (e) => {
          if (!e) return;
          const key = e.key;
          if (!e.altKey && !e.ctrlKey && !e.metaKey && (key === 'f' || key === 'F')) {
            if (typeof e.preventDefault === 'function') e.preventDefault();
            changeFavourites(toggleFavourite(favourites, r.value), r.value);
          } else if (e.altKey && (key === 'ArrowUp' || key === 'ArrowDown')) {
            if (typeof e.preventDefault === 'function') e.preventDefault();
            const shown = drawn.map((d) => d.value);
            changeFavourites(moveFavourite(favourites, r.value, key === 'ArrowUp' ? -1 : 1, shown), r.value);
          }
        });
        li.appendChild(b);
        list.appendChild(li);
        if (focusValue !== undefined && r.value === focusValue && typeof b.focus === 'function') b.focus();
      }
    }

    // Load the saved favourites (from settings.json at start). An invalid list is refused visibly
    // and the rail goes on with none.
    function setFavourites(v) {
      if (v === undefined) favourites = [];
      else if (validFavourites(v)) favourites = v.slice();
      else { favourites = []; log('[settings] railFavourites not recognised; the rail starts with no favourites\n'); }
      render(current.repos, current.selected);
    }

    function setNeedsYou(value, on) {
      if (on) needs.add(value); else needs.delete(value);
      render(current.repos, current.selected);
    }

    return { render, setNeedsYou, setFavourites, getFavourites: () => favourites.slice() };
  }

  return {
    SLOTS, MAX_EMBLEMS, MAX_FAVOURITES, MAX_VALUE_LENGTH, colourSlot, emblemLetter,
    validFavourites, orderRepos, capRepos, toggleFavourite, moveFavourite, createEmblemRail,
  };
});
