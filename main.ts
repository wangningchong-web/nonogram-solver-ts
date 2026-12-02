// Nonogram solver for make.fun's nonogram-solver bounty.
//
// Approach: exact line solving (automaton DP over block placements), propagation
// to a fixed point, full single-cell probing, then deterministic DFS backtracking.
// Search is budgeted by counted line-solver calls, never by the clock, so two runs
// on the same input write byte-identical outputs.
//
// Grid cells: 0 = unknown, 1 = filled ('#'), 2 = empty ('.').
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Propagate return codes.
const OK = 0;
const CONTRADICTION = 1;
const BUDGET = 2;

// solveLine returns the number of newly forced cells (>= 0), or this sentinel
// when the line has no feasible placement. It must differ from every count.
const LINE_CONTRADICTION = -1;

// ---------------------------------------------------------------------------
// Puzzle parsing
// ---------------------------------------------------------------------------

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const first = lines[0].trim().split(/\s+/).map(Number);
  const width = first[0];
  const height = first[1];
  const clue = (line) => {
    const t = line.trim();
    if (t === '0' || t === '') return [];
    return t.split(/\s+/).map(Number);
  };
  const rowClues = [];
  for (let y = 0; y < height; y++) rowClues.push(clue(lines[1 + y] ?? '0'));
  const colClues = [];
  for (let x = 0; x < width; x++) colClues.push(clue(lines[1 + height + x] ?? '0'));
  return { width, height, rowClues, colClues };
}

// ---------------------------------------------------------------------------
// Line automaton
//
// States: A_b (b blocks completed, previous cell empty or start) for b = 0..k,
// then B_{b,r} (inside block b with r filled cells placed, 1 <= r <= len_b).
// A_b ids are 0..k. B ids follow in block order.
// ---------------------------------------------------------------------------

function buildLineInfo(clue) {
  const k = clue.length;
  let sumLen = 0;
  for (const len of clue) sumLen += len;
  const stateCount = k + 1 + sumLen;
  const transFilled = new Int16Array(stateCount).fill(-1);
  const transEmpty = new Int16Array(stateCount).fill(-1);
  const accept = new Uint8Array(stateCount);
  // Start of each block's B states.
  const blockStart = new Int32Array(k);
  {
    let next = k + 1;
    for (let b = 0; b < k; b++) {
      blockStart[b] = next;
      next += clue[b];
    }
  }
  const aId = (b) => b;
  const bId = (b, r) => blockStart[b] + (r - 1);
  for (let b = 0; b <= k; b++) {
    // From A_b: empty stays in A_b; filled starts block b.
    transEmpty[aId(b)] = aId(b);
    if (b < k) transFilled[aId(b)] = bId(b, 1);
  }
  for (let b = 0; b < k; b++) {
    for (let r = 1; r <= clue[b]; r++) {
      const s = bId(b, r);
      if (r < clue[b]) {
        transFilled[s] = bId(b, r + 1);
      } else {
        // Block complete: next cell must be empty, moving to A_{b+1}.
        transEmpty[s] = aId(b + 1);
      }
    }
  }
  accept[aId(k)] = 1;
  if (k > 0) accept[bId(k - 1, clue[k - 1])] = 1;
  return { clue, stateCount, transFilled, transEmpty, accept };
}

// Scratch buffers reused by every line-solver call (calls are sequential).
const MAX_LINE = 256;
const MAX_STATES = 512;
const fwd = new Uint8Array((MAX_LINE + 1) * MAX_STATES);
const bwd = new Uint8Array((MAX_LINE + 1) * MAX_STATES);
const changedPos = new Int32Array(MAX_LINE);

// Solve one line in place. Cells live at grid[offset + i * stride].
// Returns LINE_CONTRADICTION, or the number of cells newly forced (>= 0) with
// their positions recorded in changedPos[0..count).
function solveLine(grid, offset, stride, n, info) {
  const { stateCount: S, transFilled, transEmpty, accept } = info;
  // Fast path: fully known line only needs verification (single automaton walk).
  let hasUnknown = false;
  for (let i = 0; i < n; i++) {
    if (grid[offset + i * stride] === UNKNOWN) { hasUnknown = true; break; }
  }
  if (!hasUnknown) {
    let state = 0;
    for (let i = 0; i < n; i++) {
      const cell = grid[offset + i * stride];
      state = cell === FILLED ? transFilled[state] : transEmpty[state];
      if (state < 0) return LINE_CONTRADICTION;
    }
    return accept[state] ? 0 : LINE_CONTRADICTION;
  }
  // Forward reachable sets.
  fwd.fill(0, 0, (n + 1) * S);
  fwd[0] = 1;
  for (let pos = 0; pos < n; pos++) {
    const cell = grid[offset + pos * stride];
    const base = pos * S;
    const nextBase = (pos + 1) * S;
    let any = false;
    for (let s = 0; s < S; s++) {
      if (!fwd[base + s]) continue;
      if (cell !== EMPTY) {
        const t = transFilled[s];
        if (t >= 0) { fwd[nextBase + t] = 1; any = true; }
      }
      if (cell !== FILLED) {
        const t = transEmpty[s];
        if (t >= 0) { fwd[nextBase + t] = 1; any = true; }
      }
    }
    if (!any) return LINE_CONTRADICTION;
  }
  // Backward feasibility sets.
  bwd.fill(0, 0, (n + 1) * S);
  for (let s = 0; s < S; s++) bwd[n * S + s] = accept[s];
  for (let pos = n - 1; pos >= 0; pos--) {
    const cell = grid[offset + pos * stride];
    const base = pos * S;
    const nextBase = (pos + 1) * S;
    for (let s = 0; s < S; s++) {
      let ok = 0;
      if (cell !== EMPTY) {
        const t = transFilled[s];
        if (t >= 0 && bwd[nextBase + t]) ok = 1;
      }
      if (!ok && cell !== FILLED) {
        const t = transEmpty[s];
        if (t >= 0 && bwd[nextBase + t]) ok = 1;
      }
      bwd[base + s] = ok;
    }
  }
  if (!bwd[0]) return LINE_CONTRADICTION;
  // Cells that can only take one value in every feasible placement are forced.
  let changed = 0;
  for (let pos = 0; pos < n; pos++) {
    const idx = offset + pos * stride;
    if (grid[idx] !== UNKNOWN) continue;
    const base = pos * S;
    const nextBase = (pos + 1) * S;
    let canFilled = false;
    let canEmpty = false;
    for (let s = 0; s < S; s++) {
      if (!fwd[base + s]) continue;
      if (!canFilled) {
        const t = transFilled[s];
        if (t >= 0 && bwd[nextBase + t]) canFilled = true;
      }
      if (!canEmpty) {
        const t = transEmpty[s];
        if (t >= 0 && bwd[nextBase + t]) canEmpty = true;
      }
      if (canFilled && canEmpty) break;
    }
    if (!canFilled && !canEmpty) return LINE_CONTRADICTION;
    if (canFilled && !canEmpty) {
      grid[idx] = FILLED;
      changedPos[changed++] = pos;
    } else if (canEmpty && !canFilled) {
      grid[idx] = EMPTY;
      changedPos[changed++] = pos;
    }
  }
  return changed;
}

// ---------------------------------------------------------------------------
// Solver for one puzzle
// ---------------------------------------------------------------------------

class Solver {
  constructor(puzzle) {
    this.width = puzzle.width;
    this.height = puzzle.height;
    this.rowInfos = puzzle.rowClues.map(buildLineInfo);
    this.colInfos = puzzle.colClues.map(buildLineInfo);
    this.work = 0; // counted line-solver calls
    this.workLimit = 0;
    // Queue bookkeeping for propagation. The queues are plain arrays reused
    // across calls (reset at the start of each propagate): a line can be
    // queued, processed, and queued again within one propagation, so a
    // fixed-size buffer indexed by a monotonic tail would overflow.
    this.rowInQueue = new Uint8Array(this.height);
    this.colInQueue = new Uint8Array(this.width);
    this.rowQueue = [];
    this.colQueue = [];
  }

  // Propagate from the given dirty rows/columns to a fixed point.
  // dirtyRows/dirtyCols are arrays of line indices, or null for "all lines".
  propagate(grid, dirtyRows, dirtyCols) {
    const { width: W, height: H } = this;
    const rowQueue = this.rowQueue;
    const colQueue = this.colQueue;
    rowQueue.length = 0;
    colQueue.length = 0;
    let rowHead = 0;
    let colHead = 0;
    const pushRow = (y) => {
      if (!this.rowInQueue[y]) { this.rowInQueue[y] = 1; rowQueue.push(y); }
    };
    const pushCol = (x) => {
      if (!this.colInQueue[x]) { this.colInQueue[x] = 1; colQueue.push(x); }
    };
    if (dirtyRows === null) {
      for (let y = 0; y < H; y++) pushRow(y);
    } else {
      for (const y of dirtyRows) pushRow(y);
    }
    if (dirtyCols === null) {
      for (let x = 0; x < W; x++) pushCol(x);
    } else {
      for (const x of dirtyCols) pushCol(x);
    }
    // Alternate row/column sweeps until both queues drain. The queues are
    // processed in insertion order, which is deterministic. On an early exit
    // (contradiction or budget) the in-queue flags of lines still queued must
    // be cleared, or later propagations would wrongly skip those lines.
    const drainFlags = () => {
      for (let i = rowHead; i < rowQueue.length; i++) this.rowInQueue[rowQueue[i]] = 0;
      for (let i = colHead; i < colQueue.length; i++) this.colInQueue[colQueue[i]] = 0;
    };
    while (rowHead < rowQueue.length || colHead < colQueue.length) {
      while (rowHead < rowQueue.length) {
        const y = rowQueue[rowHead++];
        this.rowInQueue[y] = 0;
        if (this.work >= this.workLimit) { drainFlags(); return BUDGET; }
        this.work++;
        const changed = solveLine(grid, y * W, 1, W, this.rowInfos[y]);
        if (changed === LINE_CONTRADICTION) { drainFlags(); return CONTRADICTION; }
        for (let i = 0; i < changed; i++) pushCol(changedPos[i]);
      }
      while (colHead < colQueue.length) {
        const x = colQueue[colHead++];
        this.colInQueue[x] = 0;
        if (this.work >= this.workLimit) { drainFlags(); return BUDGET; }
        this.work++;
        const changed = solveLine(grid, x, W, H, this.colInfos[x]);
        if (changed === LINE_CONTRADICTION) { drainFlags(); return CONTRADICTION; }
        for (let i = 0; i < changed; i++) pushRow(changedPos[i]);
      }
    }
    return OK;
  }

  countUnknown(grid) {
    let count = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) count++;
    return count;
  }

  // Full single-cell probing: for every unknown cell, try both values with
  // propagation. A contradicting side forces the other; cells both sides agree
  // on are forced too. Repeats until a round makes no progress.
  probing(grid) {
    const { width: W, height: H } = this;
    const rowUnknown = new Int32Array(H);
    const colUnknown = new Int32Array(W);
    for (;;) {
      if (this.work >= this.workLimit) return BUDGET;
      rowUnknown.fill(0);
      colUnknown.fill(0);
      const unknowns = [];
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (grid[y * W + x] === UNKNOWN) {
            rowUnknown[y]++;
            colUnknown[x]++;
            unknowns.push(y * W + x);
          }
        }
      }
      if (unknowns.length === 0) return OK;
      // Most constrained cells first (fewest unknowns in their row/column),
      // ties broken by position: fully deterministic.
      unknowns.sort((a, b) => {
        const ay = (a / W) | 0;
        const ax = a % W;
        const by = (b / W) | 0;
        const bx = b % W;
        const scoreA = Math.min(rowUnknown[ay], colUnknown[ax]);
        const scoreB = Math.min(rowUnknown[by], colUnknown[bx]);
        return scoreA - scoreB || a - b;
      });
      let progress = false;
      for (const idx of unknowns) {
        if (grid[idx] !== UNKNOWN) continue;
        if (this.work >= this.workLimit) return BUDGET;
        const y = (idx / W) | 0;
        const x = idx % W;
        const trialFilled = grid.slice();
        trialFilled[idx] = FILLED;
        const resFilled = this.propagate(trialFilled, [y], [x]);
        if (resFilled === BUDGET) return BUDGET;
        const trialEmpty = grid.slice();
        trialEmpty[idx] = EMPTY;
        const resEmpty = this.propagate(trialEmpty, [y], [x]);
        if (resEmpty === BUDGET) return BUDGET;
        if (resFilled === CONTRADICTION && resEmpty === CONTRADICTION) return CONTRADICTION;
        if (resFilled === CONTRADICTION) {
          grid.set(trialEmpty);
          progress = true;
          continue;
        }
        if (resEmpty === CONTRADICTION) {
          grid.set(trialFilled);
          progress = true;
          continue;
        }
        // Both sides feasible: adopt every cell they agree on.
        const dirtyRows = new Set();
        const dirtyCols = new Set();
        let agreed = false;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && trialFilled[i] !== UNKNOWN && trialFilled[i] === trialEmpty[i]) {
            grid[i] = trialFilled[i];
            dirtyRows.add((i / W) | 0);
            dirtyCols.add(i % W);
            agreed = true;
          }
        }
        if (agreed) {
          progress = true;
          const res = this.propagate(grid, [...dirtyRows], [...dirtyCols]);
          if (res !== OK) return res;
        }
      }
      if (!progress) return OK;
    }
  }

  // Pick the unknown cell in the line with the fewest unknowns (rows before
  // columns, lowest line index first, first unknown in the line).
  pickBranchCell(grid) {
    const { width: W, height: H } = this;
    let bestCount = Infinity;
    let bestIdx = -1;
    for (let y = 0; y < H; y++) {
      let count = 0;
      let first = -1;
      for (let x = 0; x < W; x++) {
        const idx = y * W + x;
        if (grid[idx] === UNKNOWN) {
          count++;
          if (first < 0) first = idx;
        }
      }
      if (count > 0 && count < bestCount) { bestCount = count; bestIdx = first; }
    }
    for (let x = 0; x < W; x++) {
      let count = 0;
      let first = -1;
      for (let y = 0; y < H; y++) {
        const idx = y * W + x;
        if (grid[idx] === UNKNOWN) {
          count++;
          if (first < 0) first = idx;
        }
      }
      if (count > 0 && count < bestCount) { bestCount = count; bestIdx = first; }
    }
    return bestIdx;
  }

  // Verify a complete grid against every clue (automaton walk per line).
  verify(grid) {
    const { width: W, height: H } = this;
    const checkLine = (offset, stride, n, info) => {
      let state = 0;
      for (let i = 0; i < n; i++) {
        const cell = grid[offset + i * stride];
        if (cell === UNKNOWN) return false;
        state = cell === FILLED ? info.transFilled[state] : info.transEmpty[state];
        if (state < 0) return false;
      }
      return info.accept[state] === 1;
    };
    for (let y = 0; y < H; y++) if (!checkLine(y * W, 1, W, this.rowInfos[y])) return false;
    for (let x = 0; x < W; x++) if (!checkLine(x, W, H, this.colInfos[x])) return false;
    return true;
  }

  // DFS backtracking. dirtyRows/dirtyCols describe where propagation starts.
  // Returns a solved grid, or null when no solution is found within budget.
  dfs(grid, dirtyRows, dirtyCols) {
    if (this.work >= this.workLimit) return null;
    const res = this.propagate(grid, dirtyRows, dirtyCols);
    if (res !== OK) return null;
    let unknowns = this.countUnknown(grid);
    if (unknowns === 0) return this.verify(grid) ? grid : null;
    if (unknowns <= 80) {
      const probeRes = this.probing(grid);
      if (probeRes === CONTRADICTION) return null;
      unknowns = this.countUnknown(grid);
      if (unknowns === 0) return this.verify(grid) ? grid : null;
      if (this.work >= this.workLimit) return null;
    }
    const idx = this.pickBranchCell(grid);
    if (idx < 0) return this.verify(grid) ? grid : null;
    const y = (idx / this.width) | 0;
    const x = idx % this.width;
    for (const value of [FILLED, EMPTY]) {
      if (this.work >= this.workLimit) return null;
      const child = grid.slice();
      child[idx] = value;
      const solved = this.dfs(child, [y], [x]);
      if (solved !== null) return solved;
    }
    return null;
  }

  solve() {
    const { width: W, height: H } = this;
    const cells = W * H;
    // Work budgets (line-solver calls), tiered by puzzle size so that the four
    // large instances get a bounded attempt and cannot starve the rest.
    // Measured on the practice set: the small and medium instances solve far
    // below their caps, while a large instance burns its whole cap in roughly
    // 1.5 s per 35000 calls, so the large tier is capped to keep the whole
    // set comfortably inside the 60 s wall on a slower grader CPU.
    let probeBudget;
    let totalBudget;
    if (cells <= 800) {
      probeBudget = 100000;
      totalBudget = 250000;
    } else if (cells <= 2500) {
      probeBudget = 120000;
      totalBudget = 220000;
    } else {
      probeBudget = 25000;
      totalBudget = 35000;
    }
    const grid = new Int8Array(cells);
    this.workLimit = probeBudget;
    let res = this.propagate(grid, null, null);
    if (res === CONTRADICTION) return grid;
    res = this.probing(grid);
    if (res === CONTRADICTION) return grid;
    if (this.countUnknown(grid) === 0) return grid;
    this.workLimit = totalBudget;
    const solved = this.dfs(grid, null, null);
    return solved !== null ? solved : grid;
  }
}

// ---------------------------------------------------------------------------
// Main: answer every instance, always writing a correctly sized grid.
// ---------------------------------------------------------------------------

function gridToText(grid, width, height) {
  const rows = [];
  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < width; x++) {
      row += grid[y * width + x] === FILLED ? '#' : '.';
    }
    rows.push(row);
  }
  return rows.join('\n') + '\n';
}

function fallbackText(width, height) {
  const row = '.'.repeat(width);
  return (row + '\n').repeat(height);
}

let instanceIds = [];
try {
  instanceIds = readdirSync(INPUT_DIR).sort();
} catch {
  instanceIds = [];
}
for (const id of instanceIds) {
  let width = 0;
  let height = 0;
  let text = null;
  try {
    const puzzle = parsePuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8'));
    width = puzzle.width;
    height = puzzle.height;
    const solver = new Solver(puzzle);
    const grid = solver.solve();
    text = gridToText(grid, width, height);
  } catch {
    text = null;
  }
  if (text === null) {
    // Last resort: re-read just the dimensions so the grid is still sized right.
    try {
      const head = readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8').split('\n')[0].trim().split(/\s+/).map(Number);
      width = head[0];
      height = head[1];
    } catch {
      continue;
    }
    text = fallbackText(width, height);
  }
  try {
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), text);
  } catch {
    // Nothing more can be done for this instance.
  }
}
