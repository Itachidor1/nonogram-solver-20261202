// Nonogram solver — entry 1.
// One program answers 10 puzzles in a single run within a 60 s wall budget.
// Deterministic: budgets are counted in units of work (line solves), never
// wall-clock time, no Math.random, no environment-dependent variation.
//
// Method (own implementation):
//   1. Exact line solving by forward/backward DP to a fixed point.
//   2. Full probing: every unknown cell tried both ways; a value that
//      contradicts is ruled out, cells both trials agree on are settled.
//   3. Depth-first search over line solving, branching on the cell of the
//      most constrained line, value order by placement majority on that line.
//   4. Every puzzle always gets a well-formed answer (unknowns written '.').
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---- work budget (deterministic: counted in line-solve calls) ----
const PROBE_BUDGET = 150000;
const DFS_BUDGET = 300000;
const GLOBAL_BUDGET = 900000;

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

interface Budget {
  work: number;
  limit: number;
}

function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.split(' ').map(Number);
  const clue = (l: string): number[] => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height!).map(clue);
  const cols = lines.slice(1 + height!, 1 + height! + width!).map(clue);
  return { width: width!, height: height!, rows, cols };
}

// ---- exact line solver (forward/backward DP) ----
// Scratch buffers reused across every solveLine call: allocating the DP
// tables per line was the dominant cost (millions of calls). Single
// threaded and never re-entrant, so module-level reuse is safe.
const scratch = {
  L: 0,
  K: 0,
  emptyBefore: new Int32Array(0),
  filledBefore: new Int32Array(0),
  fwd: new Uint8Array(0),
  bwd: new Uint8Array(0),
  canEmpty: new Uint8Array(0),
  fillMark: new Int32Array(0),
  rowBuf: new Int8Array(0),
  rowOut: new Int8Array(0),
  colBuf: new Int8Array(0),
  colOut: new Int8Array(0),
};
function ensureScratch(L: number, k: number, W: number, H: number): void {
  if (L > scratch.L || k > scratch.K) {
    const nL = Math.max(L, scratch.L);
    const nK = Math.max(k, scratch.K);
    scratch.emptyBefore = new Int32Array(nL + 1);
    scratch.filledBefore = new Int32Array(nL + 1);
    scratch.fwd = new Uint8Array((nK + 1) * (nL + 1));
    scratch.bwd = new Uint8Array((nK + 1) * (nL + 2));
    scratch.canEmpty = new Uint8Array(nL);
    scratch.fillMark = new Int32Array(nL + 1);
    scratch.L = nL;
    scratch.K = nK;
  }
  if (W > scratch.rowBuf.length) {
    scratch.rowBuf = new Int8Array(W);
    scratch.rowOut = new Int8Array(W);
  }
  if (H > scratch.colBuf.length) {
    scratch.colBuf = new Int8Array(H);
    scratch.colOut = new Int8Array(H);
  }
}

// solveLine(line, clue, out): writes into out every cell all consistent
// placements agree on; returns false when no placement fits.
function solveLine(line: Int8Array, clue: number[], out: Int8Array): boolean {
  const L = line.length;
  const k = clue.length;
  // Fast paths: no blocks, or blocks exactly fill the line.
  if (k === 0) {
    for (let i = 0; i < L; i++) {
      if (line[i] === FILLED) return false;
      out[i] = EMPTY;
    }
    return true;
  }
  let total = k - 1;
  for (let j = 0; j < k; j++) total += clue[j]!;
  if (total === L) {
    let pos = 0;
    for (let j = 0; j < k; j++) {
      const len = clue[j]!;
      for (let i = 0; i < len; i++) {
        if (line[pos] === EMPTY) return false;
        out[pos++] = FILLED;
      }
      if (j < k - 1) {
        if (line[pos] === FILLED) return false;
        out[pos++] = EMPTY;
      }
    }
    return true;
  }
  ensureScratch(L, k, L, L);
  const emptyBefore = scratch.emptyBefore;
  const filledBefore = scratch.filledBefore;
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  // Range emptiness/filledness, inlined (no closures in the hot loops).
  const noEmpty = (a: number, b: number): boolean => emptyBefore[b]! - emptyBefore[a]! === 0;

  // fwd[j*(L+1)+i]: blocks 0..j-1 fit inside [0, i).
  const W1 = L + 1;
  const fwd = scratch.fwd;
  for (let i = 0; i <= L; i++) fwd[i] = filledBefore[i]! === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    fwd[j * W1] = 0; // no block fits in an empty prefix (stale scratch otherwise)
    const len = clue[j - 1]!;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[j * W1 + i - 1] === 1 && line[i - 1] !== FILLED;
      const s = i - len;
      if (!ok && s >= 0 && noEmpty(s, i)) {
        ok = j === 1 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[(j - 1) * W1 + s - 1] === 1;
      }
      fwd[j * W1 + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  // bwd[j*(L+2)+i]: blocks j..k-1 fit inside [i, L).
  const W2 = L + 2;
  const bwd = scratch.bwd;
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = filledBefore[L]! - filledBefore[i]! === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    bwd[j * W2 + L] = 0; // a block cannot fit in an empty suffix (stale scratch otherwise)
    const len = clue[j]!;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[j * W2 + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && noEmpty(i, e)) {
        ok = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      }
      bwd[j * W2 + i] = ok ? 1 : 0;
    }
  }

  const canEmpty = scratch.canEmpty;
  canEmpty.fill(0, 0, L);
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  // fillMark: difference array of cells covered by at least one feasible block placement.
  const fillMark = scratch.fillMark;
  fillMark.fill(0, 0, L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[s]!++;
      fillMark[e]!--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c]!;
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = line[c] !== UNKNOWN ? line[c]! : f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

type LineStatus = 'solved' | 'stuck' | 'contradiction';

// Line solving to a fixed point on grid (changed in place). Dirty-line
// tracking keeps each call cheap; work counts solveLine calls.
function lineSolve(p: Puzzle, grid: Int8Array, b: Budget, dirtyRows?: Uint8Array, dirtyCols?: Uint8Array): LineStatus {
  const W = p.width;
  const H = p.height;
  // Copied: lineSolve clears flags as it goes, and callers reuse their
  // arrays across sibling branches (DFS) — a shared array would come back
  // cleared for the next sibling.
  const rowDirty = dirtyRows ? dirtyRows.slice() : new Uint8Array(H).fill(1);
  const colDirty = dirtyCols ? dirtyCols.slice() : new Uint8Array(W).fill(1);
  ensureScratch(Math.max(W, H), 0, W, H);
  // Subarrays of exact length: the scratch buffers may be longer (sized by
  // an earlier, bigger puzzle), and solveLine takes its length from
  // line.length — a longer buffer would solve a phantom longer line.
  const rowBuf = scratch.rowBuf.subarray(0, W);
  const rowOut = scratch.rowOut.subarray(0, W);
  const colBuf = scratch.colBuf.subarray(0, H);
  const colOut = scratch.colOut.subarray(0, H);
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x]!;
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++b.work > b.limit) return 'stuck';
      if (!solveLine(rowBuf, p.rows[y]!, rowOut)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x]!;
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x]!;
        if (colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++b.work > b.limit) return 'stuck';
      if (!solveLine(colBuf, p.cols[x]!, colOut)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y]!;
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verify(p, grid) ? 'solved' : 'contradiction';
}

function lineClue(cells: ArrayLike<number>): number[] {
  const out: number[] = [];
  let run = 0;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === FILLED) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

function verify(p: Puzzle, grid: Int8Array): boolean {
  const W = p.width;
  const H = p.height;
  const same = (a: number[], b: number[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < H; y++) if (!same(lineClue(grid.subarray(y * W, (y + 1) * W)), p.rows[y]!)) return false;
  for (let x = 0; x < W; x++) {
    const col: number[] = [];
    for (let y = 0; y < H; y++) col.push(grid[y * W + x]!);
    if (!same(lineClue(col), p.cols[x]!)) return false;
  }
  return true;
}

// One trial: set cell to value on a copy, line-solve with only its row/col dirty.
function trial(p: Puzzle, grid: Int8Array, cell: number, value: number, b: Budget): { grid: Int8Array; status: LineStatus } {
  const g = grid.slice();
  g[cell] = value;
  const W = p.width;
  const H = p.height;
  const dr = new Uint8Array(H);
  const dc = new Uint8Array(W);
  dr[((cell / W) | 0)] = 1;
  dc[cell % W] = 1;
  const status = lineSolve(p, g, b, dr, dc);
  return { grid: g, status };
}

// Full probing: every unknown cell tried both ways until a full pass moves
// nothing. Cells are ordered by how constrained their line is (fewest
// unknowns in its row/column first), then by index — fully deterministic.
// (Probing must stay unrestricted: on i005 it settles all but 26 cells, and
// the DFS then finishes in tens of work; a tight-lines-only probe leaves
// the puzzle nearly untouched and the DFS drowns.)
function probe(p: Puzzle, grid: Int8Array, b: Budget): LineStatus {
  let status = lineSolve(p, grid, b);
  if (status !== 'stuck' || b.work > b.limit) return status;
  const W = p.width;
  for (let moved = true; moved; ) {
    moved = false;
    // Order unknown cells by the tightest line they sit on.
    const rowUnknown = new Int32Array(p.height);
    const colUnknown = new Int32Array(W);
    for (let y = 0; y < p.height; y++) {
      let n = 0;
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) n++;
      rowUnknown[y] = n;
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      for (let y = 0; y < p.height; y++) if (grid[y * W + x] === UNKNOWN) n++;
      colUnknown[x] = n;
    }
    const cells: number[] = [];
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) cells.push(i);
    cells.sort((a, c) => {
      const sa = Math.min(rowUnknown[(a / W) | 0]!, colUnknown[a % W]!);
      const sc = Math.min(rowUnknown[(c / W) | 0]!, colUnknown[c % W]!);
      return sa - sc || a - c;
    });
    for (const cell of cells) {
      if (grid[cell] !== UNKNOWN) continue;
      if (b.work > b.limit) return 'stuck';
      const a = trial(p, grid, cell, FILLED, b);
      if (a.status === 'solved') {
        grid.set(a.grid);
        return 'solved';
      }
      if (b.work > b.limit) return 'stuck';
      const c2 = trial(p, grid, cell, EMPTY, b);
      if (c2.status === 'solved' && a.status === 'contradiction') {
        grid.set(c2.grid);
        return 'solved';
      }
      if (a.status === 'contradiction' && c2.status === 'contradiction') return 'contradiction';
      let changed = false;
      if (a.status === 'contradiction') {
        grid.set(c2.grid);
        changed = true;
      } else if (c2.status === 'contradiction') {
        grid.set(a.grid);
        changed = true;
      } else {
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === c2.grid[i]) {
            grid[i] = a.grid[i]!;
            changed = true;
          }
        }
        if (changed) {
          const r = lineSolve(p, grid, b);
          if (r !== 'stuck') return r;
        }
      }
      if (changed) moved = true;
    }
  }
  return 'stuck';
}

// Enumerate consistent placements of one line (cap: stop after `cap`).
// Returns {placements, capped}: placements as arrays of FILLED/EMPTY per cell.
function enumPlacements(line: Int8Array, clue: number[], cap: number): { placements: Int8Array[]; capped: boolean } {
  const L = line.length;
  const placements: Int8Array[] = [];
  let capped = false;
  const cur = new Int8Array(L).fill(EMPTY);
  const rec = (j: number, pos: number): void => {
    if (placements.length >= cap) {
      capped = true;
      return;
    }
    if (j === clue.length) {
      // Rest must be empty-compatible.
      for (let i = pos; i < L; i++) if (line[i] === FILLED) return;
      placements.push(cur.slice());
      return;
    }
    const len = clue[j]!;
    // Minimum space the remaining blocks need after this one.
    let rest = 0;
    for (let t = j + 1; t < clue.length; t++) rest += clue[t]! + 1;
    for (let s = pos; s + len + rest <= L; s++) {
      let ok = true;
      for (let i = pos; i < s; i++) if (line[i] === FILLED) { ok = false; break; }
      if (!ok) break; // a FILLED cell before s blocks every later start too
      for (let i = s; i < s + len; i++) if (line[i] === EMPTY) { ok = false; break; }
      if (!ok) continue;
      if (s > 0 && line[s - 1] === FILLED) continue;
      if (s + len < L && line[s + len] === FILLED) continue;
      for (let i = s; i < s + len; i++) cur[i] = FILLED;
      rec(j + 1, s + len + 1);
      for (let i = s; i < s + len; i++) cur[i] = EMPTY;
      if (placements.length >= cap) {
        capped = true;
        return;
      }
      if (line[s] === FILLED) break; // block must cover this FILLED cell
    }
  };
  rec(0, 0);
  return { placements, capped };
}

// Branch cell: first unknown cell of the line (row or column) with the
// fewest unknown cells. Returns cell index, or -1 when none is unknown.
function branchCell(p: Puzzle, grid: Int8Array): number {
  const W = p.width;
  const H = p.height;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  return best;
}

// Value order for the branch cell: majority value across the consistent
// placements of its most constrained line (cap 256); ties go FILLED first.
function branchOrder(p: Puzzle, grid: Int8Array, cell: number): number[] {
  const W = p.width;
  const y = (cell / W) | 0;
  const x = cell % W;
  // Count unknowns on the cell's row and column; use the tighter line.
  let rowN = 0;
  for (let i = 0; i < W; i++) if (grid[y * W + i] === UNKNOWN) rowN++;
  let colN = 0;
  for (let i = 0; i < p.height; i++) if (grid[i * W + x] === UNKNOWN) colN++;
  let filled = 0;
  let total = 0;
  if (rowN <= colN) {
    const line = grid.subarray(y * W, (y + 1) * W);
    const { placements } = enumPlacements(line, p.rows[y]!, 256);
    total = placements.length;
    for (const pl of placements) if (pl[x] === FILLED) filled++;
  } else {
    const line = new Int8Array(p.height);
    for (let i = 0; i < p.height; i++) line[i] = grid[i * W + x]!;
    const { placements } = enumPlacements(line, p.cols[x]!, 256);
    total = placements.length;
    for (const pl of placements) if (pl[y] === FILLED) filled++;
  }
  if (total === 0) return [FILLED, EMPTY];
  return filled * 2 >= total ? [FILLED, EMPTY] : [EMPTY, FILLED];
}

// Depth-first search: line-solve at each node, branch on the most
// constrained line's cell. `b` bounds all work deterministically.
// Incremental: only the lines the parent's branch touched start dirty —
// the rest were already at a fixed point, so a full re-solve per node
// would redo the same work hundreds of times.
function dfs(p: Puzzle, grid: Int8Array, b: Budget, dirtyRows?: Uint8Array, dirtyCols?: Uint8Array): boolean {
  if (b.work > b.limit) return false;
  const status = lineSolve(p, grid, b, dirtyRows, dirtyCols);
  if (status === 'solved') return true;
  if (status === 'contradiction' || b.work > b.limit) return false;
  const cell = branchCell(p, grid);
  if (cell < 0) return false;
  const dr = new Uint8Array(p.height);
  const dc = new Uint8Array(p.width);
  dr[((cell / p.width) | 0)] = 1;
  dc[cell % p.width] = 1;
  for (const v of branchOrder(p, grid, cell)) {
    const g = grid.slice();
    g[cell] = v;
    if (dfs(p, g, b, dr, dc)) {
      grid.set(g);
      return true;
    }
    if (b.work > b.limit) return false;
  }
  return false;
}

function solvePuzzle(p: Puzzle, global: Budget): { grid: Int8Array; solved: boolean } {
  const grid = new Int8Array(p.width * p.height);
  // Phase 1: line solving + full probing, within its own work budget.
  const probeBudget: Budget = { work: 0, limit: Math.min(PROBE_BUDGET, global.limit - global.work) };
  const status = probe(p, grid, probeBudget);
  global.work += probeBudget.work;
  if (status === 'solved') return { grid, solved: true };
  if (status === 'contradiction') {
    // Should not happen on a well-formed puzzle; fall through with the grid.
  }
  // Phase 2: DFS, bounded by the remaining global budget. When probing
  // left few unknowns the DFS finishes fast, so it gets a large budget;
  // when thousands remain the DFS is hopeless, so it gets only a token
  // budget instead of eating the whole run.
  let unknown = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) unknown++;
  const dfsLimit = unknown <= 150 ? DFS_BUDGET : 40000;
  const dfsBudget: Budget = { work: 0, limit: Math.min(dfsLimit, global.limit - global.work) };
  const ok = dfs(p, grid, dfsBudget);
  global.work += dfsBudget.work;
  return { grid, solved: ok };
}

function gridText(p: Puzzle, grid: Int8Array): string {
  const out: string[] = [];
  for (let y = 0; y < p.height; y++) {
    let row = '';
    for (let x = 0; x < p.width; x++) row += grid[y * p.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

function main(): void {
  const global: Budget = { work: 0, limit: GLOBAL_BUDGET };
  for (const id of readdirSync(INPUT).sort()) {
    const puzzle = parsePuzzle(readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8'));
    const { grid } = solvePuzzle(puzzle, global);
    mkdirSync(join(OUTPUT, id), { recursive: true });
    writeFileSync(join(OUTPUT, id, 'solution.txt'), gridText(puzzle, grid));
  }
}

// The grader runs `node /bot/main.ts`; importing this file from a test
// harness does not run the solver loop.
if (process.argv[1] !== undefined && process.argv[1].endsWith('main.ts')) main();

export { solveLine, lineSolve, probe, dfs, verify, parsePuzzle, UNKNOWN, FILLED, EMPTY };
