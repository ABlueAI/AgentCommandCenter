'use strict';
// Mako's own window menu (queue item 2, Blue's real-window try-out of 2026-12-24).
//
// With no menu set, Electron gives the window its default one, and that menu brings Reload
// (Ctrl+R), Force Reload (Ctrl+Shift+R) and Close (Ctrl+W) with their keys. With the keyboard
// outside a terminal, Ctrl+R emptied Mako's screen while every agent kept running with no pane,
// and Ctrl+W closed Mako and every agent at once. This menu keeps what Blue uses (undo, redo, cut,
// copy, paste, select all, zoom, full screen, minimize) and has no item that reloads the page or
// closes the window, so neither key does anything. The window's own X still closes Mako.
//
// The template is plain data so app/app-menu.test.js can check it without Electron; main.js hands
// it to Menu.buildFromTemplate once the app is ready.

// Electron menu roles that reload the page, close the window or open DevTools (which controls the
// page holding the agents' bridge to main). None may appear anywhere in Mako's menu, at any depth;
// buildMenuTemplate refuses a template that holds one. The ready-made menus are refused too, as
// Electron's View and Window menus hold Reload, DevTools and Close.
const FORBIDDEN_ROLES = Object.freeze(['reload', 'forcereload', 'close', 'quit', 'toggleDevTools', 'fileMenu', 'viewMenu', 'windowMenu', 'appMenu', 'help']);
// Keys that reload the page, close the window or open DevTools in Electron's default menu. No item
// may claim them.
const FORBIDDEN_ACCELERATORS = Object.freeze(['commandorcontrol+r', 'commandorcontrol+shift+r', 'f5', 'shift+f5', 'commandorcontrol+w', 'commandorcontrol+f4', 'commandorcontrol+shift+i', 'f12']);

function buildMenuTemplate() {
  const template = [
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { type: 'separator' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }],
    },
  ];
  const bad = forbiddenItems(template);
  if (bad.length) throw new Error(`Mako's menu would reload or close the window: ${bad.join(', ')}`);
  return template;
}

// One spelling for a key: modifiers lower-cased, every Ctrl or Cmd spelling as commandorcontrol,
// sorted (commandorcontrol, alt, shift), then the key itself, so "Shift+Ctrl+R" reads as
// "commandorcontrol+shift+r".
const MOD = { ctrl: 'commandorcontrol', control: 'commandorcontrol', cmd: 'commandorcontrol', command: 'commandorcontrol', cmdorctrl: 'commandorcontrol', commandorcontrol: 'commandorcontrol', alt: 'alt', option: 'alt', altgr: 'alt', shift: 'shift' };
const MOD_ORDER = ['commandorcontrol', 'alt', 'shift'];
function normaliseKey(accelerator) {
  const parts = accelerator.toLowerCase().replace(/\s+/g, '').split('+').filter(Boolean);
  const mods = new Set();
  const keys = [];
  for (const p of parts) { if (MOD[p]) mods.add(MOD[p]); else keys.push(p); }
  return [...MOD_ORDER.filter((m) => mods.has(m)), ...keys].join('+');
}

// Every item (at any depth) whose role or key reloads the page or closes the window.
function forbiddenItems(template) {
  const roles = new Set(FORBIDDEN_ROLES.map((r) => r.toLowerCase()));
  const keys = new Set(FORBIDDEN_ACCELERATORS);
  const out = [];
  const walk = (items) => {
    for (const item of items || []) {
      const role = typeof item.role === 'string' ? item.role.toLowerCase() : '';
      const key = typeof item.accelerator === 'string' ? normaliseKey(item.accelerator) : '';
      if (role && roles.has(role)) out.push(`role ${item.role}`);
      if (key && keys.has(key)) out.push(`key ${item.accelerator}`);
      if (Array.isArray(item.submenu)) walk(item.submenu);
    }
  };
  walk(template);
  return out;
}

module.exports = { buildMenuTemplate, forbiddenItems, normaliseKey, FORBIDDEN_ROLES, FORBIDDEN_ACCELERATORS };
