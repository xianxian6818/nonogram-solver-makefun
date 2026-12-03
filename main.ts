// Nonogram solver for make.fun bounty "Build the best nonogram solver, 2 December 2026".
// Original implementation written for this entry (no kit code copied).
//
// Method:
//   1. Exact line solving: for each row/column, a forward/backward DP over the
//      block clues finds every cell that is the same in all consistent placements.
//   2. Propagation: dirty-line queue, line solving to a fixed point.
//   3. Probing: full passes over the unknown cells; a value that contradicts is
//      ruled out, cells both trials agree on are fixed. Probing is what cracks
//      the medium puzzles that line solving alone cannot finish.
//   4. Depth-first search: branch on the row/column with the fewest consistent
//      placements (or on a single cell when no line is enumerable), propagating
//      after each choice, with shallow probing inside the search.
//   5. Deterministic work budget only (counted line solves). No clock, no
//      randomness, no environment reads: two runs produce identical bytes.
//   6. Always writes a valid-format solution.txt, even if the budget runs out
//      (unknown cells written as '.'), so every instance stays "answered".
//
// Input:  /input/<id>/puzzle.txt  (or $MAKEFUN_INPUT_DIR)
//   line 1: "<width> <height>"
//   next <height> lines: row clues, then <width> lines: column clues.
//   A clue is space-separated block lengths, or "0" for an empty line.
// Output: /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR)
//   one line per row, '#' filled, '.' empty, newline after each line.
//
// Runtime: Node 22, `node main.ts` (plain JavaScript in a .ts file, no
// dependencies, no network, no file access outside /input and /output).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// --- Deterministic work budget (counted line solves, never the clock) ---
let work = 0;        // line solves spent on the current puzzle
let workLimit = 0;   // line solves allowed for the current puzzle
let budgetOut = false;

// --- Reused scratch buffers (keeps line solving allocation-free) ---
let scrFwd = new Uint8Array(0);
let scrBwd = new Uint8Array(0);
let scrFilled = new Int32Array(0);
let scrEmpty = new Int32Array(0);
let scrCanEmpty = new Uint8Array(0);
let scrCanFill = new Uint8Array(0);
let scrDiff = new Int32Array(0);
let scrRowBuf = new Int8Array(0);
let scrRowOut = new Int8Array(0);
let scrColBuf = new Int8Array(0);
let scrColOut = new Int8Array(0);
function ensureScratch(L, k) {
  const need = (k + 1) * (L + 1);
  if (scrFwd.length < need) {
    scrFwd = new Uint8Array(need);
    scrBwd = new Uint8Array(need);
  }
  if (scrFilled.length < L + 1) {
    scrFilled = new Int32Array(L + 1);
    scrEmpty = new Int32Array(L + 1);
    scrDiff = new Int32Array(L + 1);
  }
  if (scrCanEmpty.length < L) {
    scrCanEmpty = new Uint8Array(L);
    scrCanFill = new Uint8Array(L);
  }
  if (scrRowBuf.length < L) { scrRowBuf = new Int8Array(L); scrRowOut = new Int8Array(L); }
}

// ---------------------------------------------------------------- puzzle
function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const parts = lines[0].trim().split(/\s+/);
  const width = Number(parts[0]);
  const height = Number(parts[1]);
  const clue = (l) => {
    const t = l.trim();
    return t === '0' || t === '' ? [] : t.split(/\s+/).map(Number);
  };
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x]));
  return { width, height, rows, cols };
}

// ------------------------------------------------------- exact line solve
// solveLine(line, clue, out): writes into out[] the value forced by the clue
// for every cell (UNKNOWN when both values are possible).
// Returns 1 ok, 0 contradiction, -1 work budget exceeded.
// Standard forward/backward DP: fwd[j][i] = first j blocks fit in cells
// [0, i); bwd[j][i] = blocks j..k-1 fit in cells [i, L).
function solveLine(line, clue, out) {
  const L = line.length;
  const k = clue.length;
  work++;
  if (work > workLimit) { budgetOut = true; return -1; }
  ensureScratch(L, k);
  const fwd = scrFwd;
  const bwd = scrBwd;
  const filledBefore = scrFilled;
  const emptyBefore = scrEmpty;
  for (let i = 0; i < L; i++) {
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
  }

  const W = L + 1;
  // Cells the DP never writes must still hold their true values (0): the
  // scratch buffers are reused across calls, so initialise them explicitly.
  filledBefore[0] = 0;
  emptyBefore[0] = 0;
  for (let j = 1; j <= k; j++) fwd[j * W] = 0;
  for (let j = 0; j < k; j++) bwd[j * W + L] = 0;
  for (let i = 0; i <= L; i++) fwd[i] = filledBefore[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
      const s = i - len;
      if (!ok && s >= 0 && emptyBefore[i] - emptyBefore[s] === 0) {
        if (j === 1) ok = fwd[s] === 1;
        else ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W + L] !== 1) return 0;

  for (let i = 0; i <= L; i++) bwd[k * W + i] = filledBefore[L] - filledBefore[i] === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W;
    const next = (j + 1) * W;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && emptyBefore[e] - emptyBefore[i] === 0) {
        if (j === k - 1) ok = bwd[k * W + e] === 1;
        else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }

  // canEmpty[c]: some split of the blocks leaves cell c empty.
  const canEmpty = scrCanEmpty;
  const canFill = scrCanFill;
  const diff = scrDiff;
  for (let c = 0; c < L; c++) { canEmpty[c] = 0; canFill[c] = 0; diff[c] = 0; }
  diff[L] = 0;
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W + c] === 1 && bwd[j * W + c + 1] === 1) { canEmpty[c] = 1; break; }
    }
  }
  // canFill[c]: some block placed over cell c is consistent both sides.
  // Mark covered ranges with a difference array instead of inner loops.
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (emptyBefore[s + len] - emptyBefore[s] !== 0) continue;
      const left = j === 0
        ? fwd[s] === 1
        : s >= 1 && line[s - 1] !== FILLED && fwd[j * W + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1
        ? bwd[k * W + e] === 1
        : e < L && line[e] !== FILLED && bwd[(j + 1) * W + e + 1] === 1;
      if (!right) continue;
      diff[s]++;
      diff[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += diff[c];
    canFill[c] = run > 0 ? 1 : 0;
  }
  for (let c = 0; c < L; c++) {
    const f = canFill[c] === 1;
    const e = canEmpty[c] === 1;
    if (!f && !e) return 0;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return 1;
}

// ------------------------------------------------------------ propagation
// Propagate line solving to a fixed point. dirtyRows/dirtyCols (Uint8Array)
// say which lines to start from; null means all lines.
// Returns 'solved' | 'stuck' | 'contradiction' | 'budget'. Grid in place.
function propagate(puz, grid, dirtyRows, dirtyCols) {
  const W = puz.width;
  const H = puz.height;
  const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
  const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
  if (scrRowBuf.length < Math.max(W, H)) {
    scrRowBuf = new Int8Array(Math.max(W, H));
    scrRowOut = new Int8Array(Math.max(W, H));
    scrColBuf = new Int8Array(Math.max(W, H));
    scrColOut = new Int8Array(Math.max(W, H));
  }
  const rowBuf = scrRowBuf;
  const rowOut = scrRowOut;
  const colBuf = scrColBuf;
  const colOut = scrColOut;
  for (;;) {
    let changed = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unk = 0;
      for (let x = 0; x < W; x++) { rowBuf[x] = grid[y * W + x]; if (rowBuf[x] === UNKNOWN) unk++; }
      if (unk === 0) continue;
      // Pass exact-length views: the scratch buffers are reused across
      // puzzles and may be longer than this puzzle's lines.
      const r = solveLine(rowBuf.subarray(0, W), puz.rows[y], rowOut.subarray(0, W));
      if (r === 0) return 'contradiction';
      if (r < 0) return 'budget';
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) { grid[y * W + x] = rowOut[x]; colDirty[x] = 1; changed = true; }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unk = 0;
      for (let y = 0; y < H; y++) { colBuf[y] = grid[y * W + x]; if (colBuf[y] === UNKNOWN) unk++; }
      if (unk === 0) continue;
      const r = solveLine(colBuf.subarray(0, H), puz.cols[x], colOut.subarray(0, H));
      if (r === 0) return 'contradiction';
      if (r < 0) return 'budget';
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) { grid[y * W + x] = colOut[y]; rowDirty[y] = 1; changed = true; }
      }
    }
    if (!changed) break;
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verify(puz, grid) ? 'solved' : 'contradiction';
}

function verify(puz, grid) {
  const W = puz.width;
  const H = puz.height;
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const lineClue = (cells) => {
    const out = [];
    let run = 0;
    for (const c of cells) {
      if (c === FILLED) run++;
      else if (run > 0) { out.push(run); run = 0; }
    }
    if (run > 0) out.push(run);
    return out;
  };
  for (let y = 0; y < H; y++) {
    if (!same(lineClue(grid.subarray(y * W, (y + 1) * W)), puz.rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    const col = [];
    for (let y = 0; y < H; y++) col.push(grid[y * W + x]);
    if (!same(lineClue(col), puz.cols[x])) return false;
  }
  return true;
}

function countUnknown(grid) {
  let n = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) n++;
  return n;
}

// ---------------------------------------------------------------- probing
// Try one cell with one value on a copy; propagate only the affected lines.
function trial(puz, grid, cell, value) {
  const W = puz.width;
  const H = puz.height;
  const g = grid.slice();
  g[cell] = value;
  const dr = new Uint8Array(H);
  const dc = new Uint8Array(W);
  dr[(cell / W) | 0] = 1;
  dc[cell % W] = 1;
  const status = propagate(puz, g, dr, dc);
  return { grid: g, status };
}

// Full probing passes over the unknown cells, in deterministic row-major
// order, until a whole pass moves nothing. A value that contradicts is ruled
// out (the other trial's grid is adopted, it already holds every consequence
// of that value); cells both trials agree on are fixed. Stops early when the
// probing work cap is reached ('budget'). Returns a propagate-like status.
function probe(puz, grid, maxProbeWork) {
  const startWork = work;
  for (;;) {
    let changed = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (work - startWork > maxProbeWork) return 'budget';
      const a = trial(puz, grid, cell, FILLED);
      if (a.status === 'budget') return 'budget';
      if (a.status === 'solved') { grid.set(a.grid); return 'solved'; }
      const b = trial(puz, grid, cell, EMPTY);
      if (b.status === 'budget') return 'budget';
      if (b.status === 'solved') { grid.set(b.grid); return 'solved'; }
      if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
      if (a.status === 'contradiction') {
        grid.set(b.grid);
        changed = true;
      } else if (b.status === 'contradiction') {
        grid.set(a.grid);
        changed = true;
      } else {
        let fixed = false;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            fixed = true;
          }
        }
        if (fixed) {
          const s = propagate(puz, grid);
          if (s === 'solved') return 'solved';
          if (s === 'contradiction') return 'contradiction';
          if (s === 'budget') return 'budget';
          changed = true;
        }
      }
    }
    if (!changed) return 'stuck';
  }
}

// ------------------------------------------------- placement enumeration
// All placements of a line's blocks consistent with its known cells.
// A placement is an array of block start positions. Enumeration stops and
// reports capped=true once more than `cap` placements exist.
function enumeratePlacements(line, clue, cap) {
  const L = line.length;
  const k = clue.length;
  const placements = [];
  let capped = false;
  const suffixMin = new Int32Array(k + 1);
  for (let j = k - 1; j >= 0; j--) suffixMin[j] = suffixMin[j + 1] + clue[j] + (j < k - 1 ? 1 : 0);
  const starts = new Int32Array(k);
  const rec = (j, pos) => {
    if (capped) return;
    if (placements.length > cap) { capped = true; return; }
    if (j === k) {
      for (let i = pos; i < L; i++) if (line[i] === FILLED) return;
      placements.push(Array.from(starts));
      return;
    }
    const len = clue[j];
    const last = L - suffixMin[j];
    for (let s = pos; s <= last; s++) {
      let bad = false;
      for (let i = pos; i < s; i++) if (line[i] === FILLED) { bad = true; break; }
      if (bad) break; // a later start leaves that FILLED cell uncovered too
      if (j > 0 && line[s - 1] === FILLED) continue;
      let coversEmpty = false;
      for (let i = s; i < s + len; i++) if (line[i] === EMPTY) { coversEmpty = true; break; }
      if (coversEmpty) continue;
      starts[j] = s;
      rec(j + 1, s + len + 1);
      if (capped) return;
    }
  };
  rec(0, 0);
  return { placements, capped };
}

function lineCells(puz, grid, isRow, idx) {
  const W = puz.width;
  const H = puz.height;
  if (isRow) return Array.from(grid.subarray(idx * W, (idx + 1) * W));
  const out = new Array(H);
  for (let y = 0; y < H; y++) out[y] = grid[y * W + idx];
  return out;
}

// Choose the branching line: the row/column with the fewest consistent
// placements (>= 2). Only lines with at most 16 unknown cells are enumerated
// (the most constrained ones); otherwise fall back to a single unknown cell
// on the line with the fewest unknowns.
function chooseBranch(puz, grid) {
  const W = puz.width;
  const H = puz.height;
  let best = null;
  let bestCount = Infinity;
  let fallbackCell = -1;
  let fallbackUnknowns = Infinity;
  const consider = (isRow, idx, line, clue) => {
    let unk = 0;
    let first = -1;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === UNKNOWN) { unk++; if (first < 0) first = i; }
    }
    if (unk === 0) return;
    if (unk < fallbackUnknowns) {
      fallbackUnknowns = unk;
      fallbackCell = isRow ? idx * W + first : first * W + idx;
    }
    if (unk > 16 || bestCount <= 2) return;
    const { placements, capped } = enumeratePlacements(line, clue, 200);
    if (capped) return;
    if (placements.length >= 2 && placements.length < bestCount) {
      bestCount = placements.length;
      best = { isRow, idx, placements };
    }
  };
  for (let y = 0; y < H; y++) consider(true, y, lineCells(puz, grid, true, y), puz.rows[y]);
  for (let x = 0; x < W; x++) consider(false, x, lineCells(puz, grid, false, x), puz.cols[x]);
  if (best) return { kind: 'line', ...best };
  if (fallbackCell >= 0) return { kind: 'cell', cell: fallbackCell };
  return null;
}

function applyPlacement(grid, puz, isRow, idx, starts, clue) {
  const W = puz.width;
  const L = isRow ? W : puz.height;
  const filled = new Uint8Array(L);
  for (let j = 0; j < clue.length; j++) {
    for (let i = 0; i < clue[j]; i++) filled[starts[j] + i] = 1;
  }
  for (let i = 0; i < L; i++) {
    const cell = isRow ? idx * W + i : i * W + idx;
    grid[cell] = filled[i] ? FILLED : EMPTY;
  }
}

// ------------------------------------------------------------- DFS search
function dfs(puz, grid, depth) {
  if (budgetOut) return null;
  const status = propagate(puz, grid);
  if (budgetOut || status === 'budget') return null;
  if (status === 'contradiction') return null;
  if (status === 'solved') return grid;
  // Shallow probing inside the search: after a branch the puzzle is often
  // nearly line-solvable, and probing then cascades. Capped per node; a
  // probe that only hits its own cap (not the global budget) just means
  // "no probing here", and the search continues to branching.
  if (depth <= 2) {
    const p = probe(puz, grid, depth === 0 ? 20000 : 8000);
    if (budgetOut) return null;
    if (p === 'solved') return grid;
    if (p === 'contradiction') return null;
  }
  const branch = chooseBranch(puz, grid);
  if (!branch) return null; // stuck with no move: should not happen
  if (branch.kind === 'line') {
    for (const starts of branch.placements) {
      if (budgetOut) return null;
      const g = grid.slice();
      applyPlacement(g, puz, branch.isRow, branch.idx, starts, branch.isRow ? puz.rows[branch.idx] : puz.cols[branch.idx]);
      const r = dfs(puz, g, depth + 1);
      if (r) return r;
      if (budgetOut) return null;
    }
    return null;
  }
  for (const v of [FILLED, EMPTY]) {
    if (budgetOut) return null;
    const g = grid.slice();
    g[branch.cell] = v;
    const r = dfs(puz, g, depth + 1);
    if (r) return r;
    if (budgetOut) return null;
  }
  return null;
}

// ------------------------------------------------------------ one puzzle
function solvePuzzle(puz) {
  const cells = puz.width * puz.height;
  // Work cap scales with size; the whole set must fit in 60s on 1 CPU.
  work = 0;
  budgetOut = false;
  workLimit = cells <= 1000 ? 20000 : cells <= 2500 ? 150000 : 80000;
  const grid = new Int8Array(cells);
  const status = propagate(puz, grid);
  if (status === 'solved') return grid;
  if (status === 'budget') return grid;
  if (status !== 'contradiction') {
    const p = probe(puz, grid, Math.floor(workLimit * 0.4));
    if (p === 'solved') return grid;
    // 'budget' here means only the probe's own cap (not the global one)
    // was hit: still worth trying the search, unless the global budget
    // itself ran out.
    if (p !== 'contradiction' && !budgetOut) {
      const solved = dfs(puz, grid, 0);
      if (solved) return solved;
    }
  }
  // Budget out, or search exhausted without a solution: return the best
  // partial grid we have (unknown cells written as '.'), still valid format.
  return grid;
}

// ------------------------------------------------------------------ main
function gridText(puz, grid) {
  const out = [];
  for (let y = 0; y < puz.height; y++) {
    let row = '';
    for (let x = 0; x < puz.width; x++) {
      row += grid[y * puz.width + x] === FILLED ? '#' : '.';
    }
    out.push(row);
  }
  return out.join('\n') + '\n';
}

for (const id of readdirSync(INPUT_DIR).sort()) {
  const text = readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8');
  const puz = parsePuzzle(text);
  const grid = solvePuzzle(puz);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(puz, grid));
}
