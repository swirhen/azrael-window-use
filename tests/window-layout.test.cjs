'use strict';
const { fixtureExecutable } = require('./fixture-paths.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createLayout, slots } = require('../vendor/azrael/window-layout.cjs');
const { layoutSettings } = require('../src/layout-settings.cjs');
const { PermissionService } = require('../src/permissions.cjs');
const { createRuntime } = require('../src/runtime.cjs');

const win = (hwnd, pid = process.pid) => ({ hwnd: String(hwnd), pid, processCreated: 'abc', executable: 'C:/Apps/App' + hwnd + '.exe' });
const area = { left: 0, top: 0, right: 3840, bottom: 2088 };

test('slots are filled rectangles of agent cells', () => {
  const s = slots({ columns: 3, rows: 2 }).map(x => x.cells);
  assert.deepEqual(s, [[1], [1, 4], [1, 2], [1, 2, 4, 5], [4], [4, 5], [2], [2, 5], [5]]);
  assert.deepEqual(slots({ columns: 3, rows: 2, userCells: [1, 2, 3, 4, 5] }).map(x => x.cells), [[6]]);
});

test('reserve picks the smallest fitting slot, two windows per cell, and releases with the session', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'window-layout-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const a = createLayout({ directory, workspaceName: 'A' }), b = createLayout({ directory, workspaceName: 'B' });
  // Empty cells first, left column first, one cell by default.
  assert.deepEqual([1, 2, 3, 4].map(n => a.reserve({ session: 's1', window: win(n), area }).cells), [[1], [4], [2], [5]]);
  // Then cells holding one window; never the user column.
  assert.deepEqual(b.reserve({ session: 's2', window: win(5), area }).cells, [1]);
  assert.deepEqual([6, 7, 8].map(n => b.reserve({ session: 's2', window: win(n), area }).cells), [[4], [2], [5]]);
  assert.throws(() => b.reserve({ session: 's2', window: win(9), area }), { code: 'window_busy' });
  // keep:true returns an existing reservation unchanged.
  assert.deepEqual(a.reserve({ session: 's1', window: win(1), area, keep: true }), { cells: [1], previous: [1], grid: { columns: 3, rows: 2 }, rectangle: null, existing: true });
  a.releaseSession(); b.releaseSession();
  assert.equal(a.claims().size, 0);
  // A size request takes the smallest slot that fits: 1280x1044 per cell.
  const tall = a.reserve({ session: 's1', window: win(1), area, minHeight: 1500 });
  assert.deepEqual([tall.cells, tall.rectangle], [[1, 4], { columns: 3, rows: 2, column: 0, row: 0, columnSpan: 1, rowSpan: 2 }]);
  const wide = a.reserve({ session: 's1', window: win(2), area, minWidth: 2000, minHeight: 1500 });
  assert.deepEqual(wide.cells, [1, 2, 4, 5]);
  assert.throws(() => a.reserve({ session: 's1', window: win(3), area, minWidth: 3000 }), err => err.code === 'invalid_request' && /largest is 2560x2088/.test(err.message));
  // Cells 1 and 4 now hold two windows, so the next tall slot is column 2;
  // after that every tall slot is full.
  assert.deepEqual(a.reserve({ session: 's1', window: win(3), area, minHeight: 1500 }).cells, [2, 5]);
  assert.throws(() => a.reserve({ session: 's1', window: win(4), area, minHeight: 1500 }), { code: 'window_busy' });
  // Re-reserving a window moves it and reports where it was.
  a.releaseSession(); a.reserve({ session: 's1', window: win(2), area, minWidth: 2000, minHeight: 1500 });
  const moved = a.reserve({ session: 's1', window: win(2), area });
  assert.deepEqual([moved.cells, moved.previous], [[1], [1, 2, 4, 5]]);
  a.restore({ session: 's1', window: win(2), previous: moved.previous, grid: moved.grid });
  assert.deepEqual(a.cellsOf(win(2), 's1'), { cells: [1, 2, 4, 5], workspaceName: 'A', isCurrentSession: true });
  const summary = b.summary('s2', undefined, undefined, undefined, area);
  assert.deepEqual([summary.grid, summary.userCells, summary.cellSize, summary.held.length], ['3x2', [3, 6], { width: 1280, height: 1044 }, 1]);
  // Windows missing from the live list or whose process exited lapse.
  assert.deepEqual([...b.claims(new Set([b.windowKey(win(2))])).keys()], [b.windowKey(win(2))]);
  const dead = createLayout({ directory, alive: pid => pid !== 4242 });
  dead.reserve({ session: 's3', window: win(9, 4242), area });
  assert.equal(dead.claims().has(dead.windowKey(win(9, 4242))), false);
});

test('the grid comes from settings and a grid change drops old reservations', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'window-layout-grid-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const settings = layoutSettings(directory);
  assert.deepEqual(settings.read(), { columns: 3, rows: 2, userCells: [3, 6], autoPlace: true, stopOnError: true });
  for (const bad of [{ columns: 1, rows: 2 }, { columns: 7, rows: 2 }, { columns: 3, rows: 5 }, { columns: 3, rows: 2, extra: 1 }, { columns: 2.5, rows: 2 }]) assert.throws(() => settings.save(bad), { code: 'invalid_settings' });
  fs.writeFileSync(settings.file, '{broken');
  assert.deepEqual(settings.read(), { columns: 3, rows: 2, userCells: [3, 6], autoPlace: true, stopOnError: true });
  assert.deepEqual(settings.save({ columns: 4, rows: 2 }), { columns: 4, rows: 2, userCells: [4, 8], autoPlace: true, stopOnError: true });
  for (const bad of [[9], [1, 1], [1, 2, 3, 4, 5, 6, 7, 8], 'x']) assert.throws(() => settings.saveUserCells(bad), { code: 'invalid_settings' });
  const layout = createLayout({ directory: path.join(directory, 'layout'), grid: () => settings.read() });
  assert.deepEqual(layout.reserve({ session: 's', window: win(1), area }).cells, [1]);
  assert.deepEqual(settings.saveUserCells([1, 5]), { columns: 4, rows: 2, userCells: [1, 5], autoPlace: true, stopOnError: true });
  assert.deepEqual(settings.saveStopOnError(false), { columns: 4, rows: 2, userCells: [1, 5], autoPlace: true, stopOnError: false });
  assert.throws(() => settings.saveStopOnError('no'), { code: 'invalid_settings' });
  assert.deepEqual(layout.reserve({ session: 's', window: win(2), area }).cells, [2]);
  settings.save({ columns: 3, rows: 3 });
  assert.equal(layout.claims().size, 0);
  const three = layout.summary('s', undefined, undefined, undefined, area);
  assert.deepEqual([three.numbering, three.userCells, three.cellSize], ['1-3 top row, 4-6 row 2, 7-9 bottom row', [3, 6, 9], { width: 1280, height: 696 }]);
  assert.deepEqual(layout.reserve({ session: 's', window: win(1), area, minHeight: 2000 }).rectangle, { columns: 3, rows: 3, column: 0, row: 0, columnSpan: 1, rowSpan: 3 });
});

function fixture(t, name, windows, { autoPlace = true } = {}) {
  const root = path.resolve(__dirname, '../artifacts/verification/unit');
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, name + '-'));
  if (!autoPlace) layoutSettings(directory).saveAutoPlace(false);
  const permissions = new PermissionService({ directory, selfExecutables: [fixtureExecutable('WindowUse/WindowUse.exe')] });
  const places = [], acts = [];
  const geometry = { originX: 0, originY: 0, widthPx: 800, heightPx: 600, dpi: 96 };
  let sequence = 0;
  const find = args => windows.find(w => w.hwnd === args.window.hwnd);
  const backend = {
    async request(method, args) {
      if (method === 'listWindows') { const list = windows.map(w => ({ ...w, arrangeable: w.arrangeable ?? true })); Object.defineProperty(list, 'workArea', { value: area, enumerable: false }); return list; }
      const window = find(args);
      if (method === 'status') return { window, captureGeometry: { ...geometry } };
      if (method === 'place') { places.push({ title: window.title, column: args.column, row: args.row, columnSpan: args.columnSpan, rowSpan: args.rowSpan }); geometry.originX += 1; return { window, fitted: true }; }
      if (method === 'observe') return { window, observationId: 'o' + (++sequence), frameTimestamp: String(sequence), widthPx: 800, heightPx: 600, dpi: 96, captureGeometry: { ...geometry }, elements: args.includeUIA ? [{ id: 'field', name: 'Field', controlType: 'Edit' }] : [], elementsTruncated: false, retrieval: { coverage: args.includeUIA ? 'complete' : 'image-only' }, image: { mimeType: 'image/png', data: 'aGVsbG8=' } };
      if (method === 'act') { acts.push(args.action); return { window }; }
      throw new Error('Unexpected native operation: ' + method);
    },
    async dispose() {},
  };
  const delivered = [];
  const switchedInput = { async input(thread, target, packet, guard) { await guard(); delivered.push(packet); return { delivered: true }; }, async release() {}, async dispose() {} };
  const runtime = createRuntime({ directory, permissions, backend, switchedInput });
  t.after(async () => { try { await runtime.dispose(); } finally { permissions.dispose(); fs.rmSync(directory, { recursive: true }); } });
  permissions.save({ mode: 'full' });
  return { runtime, places, acts, delivered };
}
const base = { pid: process.pid, processCreated: 'abc', minimized: false, widthPx: 800, heightPx: 600, dpi: 96 };

test('the first control action places the window into a free slot', { skip: process.platform !== 'win32' }, async t => {
  const memo = { ...base, executable: fixtureExecutable('Apps/Memo.exe'), hwnd: 'm', title: 'Memo' };
  const paint = { ...base, executable: fixtureExecutable('Apps/Paint.exe'), hwnd: 'p', title: 'Paint' };
  const dialog = { ...base, executable: fixtureExecutable('Apps/Tool.exe'), hwnd: 't', title: 'Tool', arrangeable: false };
  const { runtime, places, acts, delivered } = fixture(t, 'layout-auto', [memo, paint, dialog]);
  const list = await runtime.call('list_windows', {});
  assert.deepEqual([list.layout.grid, list.layout.userCells, list.layout.cellSize], ['3x2', [3, 6], { width: 1280, height: 1044 }]);
  const id = title => list.candidates.find(c => c.title === title).windowId;
  // Observation alone never moves a window.
  let o = await runtime.call('capture', { windowId: id('Memo'), includeUIA: true });
  assert.equal(places.length, 0);
  // An element action places first and then runs with the same observation.
  const set = await runtime.call('set_value', { windowId: id('Memo'), observationId: o.observationId, elementId: 'field', value: 'x' });
  assert.deepEqual(set.placement, { placed: true, cells: [1], fitted: true });
  assert.deepEqual([places.map(p => [p.title, p.column, p.row, p.columnSpan, p.rowSpan]), acts], [[['Memo', 0, 0, 1, 1]], ['setValue']]);
  // Later actions on the same window do not move it again.
  o = await runtime.call('capture', { windowId: id('Memo'), includeUIA: true });
  const again = await runtime.call('set_value', { windowId: id('Memo'), observationId: o.observationId, elementId: 'field', value: 'y' });
  assert.equal(again.placement, undefined);
  assert.equal(places.length, 1);
  // Pointer input: placed first, nothing sent, capture again.
  o = await runtime.call('capture', { windowId: id('Paint') });
  await assert.rejects(runtime.call('switched_input', { windowId: id('Paint'), observationId: o.observationId, input: { points: [[10, 10]] } }), err => err.code === 'state_changed' && err.actionExecuted === false && /cells 4/.test(err.message));
  assert.deepEqual([places.at(-1).title, places.at(-1).row, delivered.length], ['Paint', 1, 0]);
  o = await runtime.call('capture', { windowId: id('Paint') });
  const sent = await runtime.call('switched_input', { windowId: id('Paint'), observationId: o.observationId, input: { points: [[10, 10]] } });
  assert.equal(sent.placement, undefined);
  assert.equal(delivered.length, 1);
  // A window the native list does not mark arrangeable is left in place.
  o = await runtime.call('capture', { windowId: id('Tool'), includeUIA: true });
  const tool = await runtime.call('set_value', { windowId: id('Tool'), observationId: o.observationId, elementId: 'field', value: 'z' });
  assert.equal(tool.placement, undefined);
  assert.equal(places.length, 2);
  const listed = await runtime.call('list_windows', {});
  assert.deepEqual(listed.candidates.filter(c => c.layout).map(c => [c.title, c.layout.cells]), [['Memo', [1]], ['Paint', [4]]]);
});

test('autoPlace:false leaves windows in place on control actions', { skip: process.platform !== 'win32' }, async t => {
  const memo = { ...base, executable: fixtureExecutable('Apps/Memo.exe'), hwnd: 'm-off', title: 'MemoOff' };
  const { runtime, places, acts } = fixture(t, 'layout-auto-off', [memo], { autoPlace: false });
  const list = await runtime.call('list_windows', {});
  const id = list.candidates.find(c => c.title === 'MemoOff').windowId;
  const o = await runtime.call('capture', { windowId: id, includeUIA: true });
  const set = await runtime.call('set_value', { windowId: id, observationId: o.observationId, elementId: 'field', value: 'x' });
  assert.equal(set.placement, undefined);
  assert.equal(places.length, 0);
  assert.deepEqual(acts, ['setValue']);
});

test('place_window requests a larger slot by size and a full grid leaves windows in place', { skip: process.platform !== 'win32' }, async t => {
  const windows = Array.from({ length: 10 }, (_, i) => ({ ...base, executable: fixtureExecutable('Apps/App' + i + '.exe'), hwnd: 'w' + i, title: 'App' + i }));
  const { runtime, places } = fixture(t, 'layout-size', windows);
  const list = await runtime.call('list_windows', {});
  const id = n => list.candidates.find(c => c.title === 'App' + n).windowId;
  const big = await runtime.call('place_window', { windowId: id(0), minWidth: 2000, minHeight: 1500 });
  assert.deepEqual([big.cells, big.fitted, big.layout.held.length], [[1, 2, 4, 5], true, 1]);
  await assert.rejects(runtime.call('place_window', { windowId: id(1), minWidth: 4000 }), err => err.code === 'invalid_request' && /largest/.test(err.message));
  await assert.rejects(runtime.call('place_window', { windowId: id(1), cells: [1] }), { code: 'invalid_request' });
  const small = await runtime.call('place_window', { windowId: id(0) });
  assert.deepEqual(small.cells, [1]);
  for (let n = 1; n <= 7; n++) await runtime.call('place_window', { windowId: id(n) });
  // Every agent cell now holds two windows: the action runs where it is.
  const count = places.length;
  const o = await runtime.call('capture', { windowId: id(8), includeUIA: true });
  const result = await runtime.call('set_value', { windowId: id(8), observationId: o.observationId, elementId: 'field', value: 'v' });
  assert.deepEqual([result.placement, places.length], [{ placed: false, reason: 'no_free_slot' }, count]);
});

test('MCP results carry layout, cells, fitted and placement only', () => {
  const { callResult, toolDefinitions } = require('../vendor/azrael/window-control-mcp.cjs');
  const parse = r => JSON.parse(callResult(r).content[0].text);
  const listed = parse({ candidates: [{ windowId: 'w', appName: 'a.exe', title: 't', minimized: false, layout: { cells: [1, 4], workspaceName: 'A', isCurrentSession: true, extra: 1 }, coversWorkCells: [1] }], layout: { grid: '3x2', numbering: 'n', userCells: [3, 6], held: [{ cells: [1, 4, 25], workspaceName: 'A', isCurrentSession: false }], cellSize: { width: 1280, height: 1044 }, freeAgentCells: [2] } });
  assert.deepEqual(listed.candidates[0], { windowId: 'w', appName: 'a.exe', title: 't', minimized: false, layout: { cells: [1, 4], workspaceName: 'A', isCurrentSession: true } });
  assert.deepEqual(listed.layout, { grid: '3x2', numbering: 'n', userCells: [3, 6], held: [{ cells: [1, 4], workspaceName: 'A', isCurrentSession: false }], cellSize: { width: 1280, height: 1044 } });
  const placed = parse({ windowId: 'w', state: 'ready', cells: [2, 5], fitted: false, observationRequired: true, tidied: [], layoutChanged: {} });
  assert.deepEqual([placed.cells, placed.fitted, placed.tidied, placed.layoutChanged], [[2, 5], false, undefined, undefined]);
  assert.deepEqual(parse({ placement: { placed: true, cells: [1], fitted: true, extra: 1 } }).placement, { placed: true, cells: [1], fitted: true });
  assert.deepEqual(parse({ placement: { placed: false, reason: 'no_free_slot' } }).placement, { placed: false, reason: 'no_free_slot' });
  const schema = toolDefinitions().find(d => d.name === 'place_window').inputSchema;
  assert.deepEqual(Object.keys(schema.properties).sort(), ['minHeight', 'minWidth', 'windowId']);
});
