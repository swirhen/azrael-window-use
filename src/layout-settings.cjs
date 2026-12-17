'use strict';
// Screen layout for place_window, kept apart from permissions.json so a
// change never revokes app grants. Default: 3 columns x 2 rows with the
// right-most column as the user's area. userCells lists the cells agents leave
// to the user (row-major numbers from 1); changing the grid size resets it to
// the right-most column. At least one cell must stay available to agents.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const fail = (code, message) => Object.assign(new Error(message), { code, actionExecuted: false });
const LIMITS = Object.freeze({ columns: [2, 6], rows: [1, 4] });
const rightColumn = (columns, rows) => Array.from({ length: rows }, (_, row) => row * columns + columns);
const DEFAULT_GRID = Object.freeze({ columns: 3, rows: 2, userCells: Object.freeze(rightColumn(3, 2)), autoPlace: true, stopOnError: true });
function validSize(value) {
  return !!value && Number.isInteger(value.columns) && Number.isInteger(value.rows)
    && value.columns >= LIMITS.columns[0] && value.columns <= LIMITS.columns[1]
    && value.rows >= LIMITS.rows[0] && value.rows <= LIMITS.rows[1];
}
function validCells(cells, columns, rows) {
  const count = columns * rows;
  return Array.isArray(cells) && cells.length < count && new Set(cells).size === cells.length && cells.every(c => Number.isInteger(c) && c >= 1 && c <= count);
}
const normalize = value => {
  const userCells = validCells(value.userCells, value.columns, value.rows) ? [...value.userCells].sort((a, b) => a - b) : rightColumn(value.columns, value.rows);
  const autoPlace = typeof value.autoPlace === 'boolean' ? value.autoPlace : true;
  const stopOnError = typeof value.stopOnError === 'boolean' ? value.stopOnError : true;
  return { columns: value.columns, rows: value.rows, userCells, autoPlace, stopOnError };
};
const validGrid = value => validSize(value) && (value.userCells === undefined || validCells(value.userCells, value.columns, value.rows));
function layoutSettings(directory) {
  const file = path.join(directory, 'layout.json');
  // A missing or invalid file falls back to the default layout.
  function read() {
    try {
      const info = fs.lstatSync(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) return normalize(DEFAULT_GRID);
      const value = JSON.parse(fs.readFileSync(file, 'utf8'));
      return value?.schema === 1 && validSize(value) ? normalize(value) : normalize(DEFAULT_GRID);
    } catch { return normalize(DEFAULT_GRID); }
  }
  function write(value) {
    fs.mkdirSync(directory, { recursive: true });
    const temp = file + '.' + crypto.randomUUID() + '.tmp';
    try { fs.writeFileSync(temp, JSON.stringify({ schema: 1, columns: value.columns, rows: value.rows, userCells: value.userCells, autoPlace: value.autoPlace !== false, stopOnError: value.stopOnError !== false }) + '\n', { flag: 'wx', mode: 0o600 }); fs.renameSync(temp, file); }
    finally { try { fs.unlinkSync(temp); } catch {} }
    return read();
  }
  // Sets the grid size; the user area returns to the right-most column.
  function save(grid) {
    if (!validSize(grid) || Object.keys(grid).some(key => !['columns', 'rows'].includes(key))) throw fail('invalid_settings', `グリッドは横 ${LIMITS.columns[0]}-${LIMITS.columns[1]}列、縦 ${LIMITS.rows[0]}-${LIMITS.rows[1]}行である必要があります。`);
    const current = read();
    return write({ columns: grid.columns, rows: grid.rows, userCells: rightColumn(grid.columns, grid.rows), autoPlace: current.autoPlace, stopOnError: current.stopOnError });
  }
  function saveAutoPlace(enabled) {
    if (typeof enabled !== 'boolean') throw fail('invalid_settings', '自動配置の設定値が不正です。');
    return write({ ...read(), autoPlace: enabled });
  }
  function saveStopOnError(enabled) {
    if (typeof enabled !== 'boolean') throw fail('invalid_settings', '異常終了時停止の設定値が不正です。');
    return write({ ...read(), stopOnError: enabled });
  }
  // Sets which cells of the current grid belong to the user.
  function saveUserCells(cells) {
    const current = read();
    if (!validCells(cells, current.columns, current.rows)) throw fail('invalid_settings', 'ユーザー優先セルは現在のグリッド内のセルであり、作業セルが1つ以上残る必要があります。');
    return write({ ...current, userCells: [...cells].sort((a, b) => a - b) });
  }
  function reset() { return write(normalize(DEFAULT_GRID)); }
  return { read, save, saveUserCells, saveAutoPlace, saveStopOnError, reset, file };
}
module.exports = { layoutSettings, DEFAULT_GRID, LIMITS, validGrid, rightColumn };
