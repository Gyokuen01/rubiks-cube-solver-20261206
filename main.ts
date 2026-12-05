// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261206.
//
// One program, one run: reads MAKEFUN_INPUT_DIR/<id>/cube.txt (a 54-letter
// Kociemba facelet string, faces U,R,F,D,L,B) and writes
// MAKEFUN_OUTPUT_DIR/<id>/solution.txt, a space-separated move string in the
// half-turn metric that solves the cube as short as possible.
//
// Method: Herbert Kociemba's two-phase algorithm, implemented from scratch in
// this file. Phase 1 drives the cube into the subgroup H (all corners and
// edges oriented, the four middle-slice edges in the middle slice) with an
// IDA* search over the twist / flip / slice coordinates, pruned by exact
// breadth-first distance tables. Phase 2 solves inside H with an IDA* search
// over corner permutation / UD-edge permutation / slice permutation, again
// pruned by exact BFS tables. For every cube the search enumerates phase-1
// states and keeps the shortest total solution it can find inside a fixed,
// deterministic node budget, over several deterministic move orderings, so the
// answer is far shorter than a first-solution two-phase run. The search is
// budgeted by node count, never by the clock, and every tie-break uses a
// fixed-seed generator, so two runs on the same set write identical bytes.
//
// The cube model (facelet order, corner/edge numbering, the six face turns)
// follows the kit's generator/subject/cube.mjs, the shared contract the
// checker replays with. No network, no clock, no environment input.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model

const FACES = 'URFDLB';

// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR,
// DF, DL, DB, FR, FL, BL, BR. A basic turn m = { cp, co, ep, eo }: the cube
// after the turn has cp[to] = cp[m.cp[to]], co[to] = (co[m.cp[to]] + m.co[to])
// % 3, and the same pattern for the edges with % 2.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cube a 54-letter facelet string names, as { cp, co, ep, eo }, or null.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  // Parity check: the permutation parity of corners must equal that of edges.
  const parity = (p) => {
    let inv = 0;
    for (let i = 0; i < p.length; i++) for (let k = i + 1; k < p.length; k++) if (p[i] > p[k]) inv++;
    return inv & 1;
  };
  if (parity(cp) !== parity(ep)) return null;
  return { cp, co, ep, eo };
}

// Apply one basic face turn (face 0..5) `times` quarter turns to a cubie cube.
function turnCube(c, face, times) {
  const m = BASIC[face];
  for (let k = 0; k < times; k++) {
    const cp = new Array(8);
    const co = new Array(8);
    const ep = new Array(12);
    const eo = new Array(12);
    for (let to = 0; to < 8; to++) {
      cp[to] = c.cp[m.cp[to]];
      co[to] = (c.co[m.cp[to]] + m.co[to]) % 3;
    }
    for (let to = 0; to < 12; to++) {
      ep[to] = c.ep[m.ep[to]];
      eo[to] = (c.eo[m.ep[to]] + m.eo[to]) % 2;
    }
    c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
  }
  return c;
}

// Move number m = face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const oppFace = (face) => (face + 3) % 6;

// ------------------------------------------------------------ small utilities

// Binomial coefficients C(n, k) for n <= 12.
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK[n] = [];
  for (let k = 0; k <= 12; k++) {
    if (k === 0 || k === n) CNK[n][k] = 1;
    else if (k > n) CNK[n][k] = 0;
    else CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// Lehmer code of a permutation of 0..n-1 (0 .. n!-1).
function permToIndex(p) {
  let idx = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let k = i + 1; k < n; k++) if (p[k] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function indexToPerm(idx, n, out) {
  const rest = [];
  for (let i = 0; i < n; i++) rest.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    out[i] = rest.splice(q, 1)[0];
  }
  return out;
}

// Combinadic index of a sorted 4-subset of {0..11} (0 .. C(12,4)-1 = 494).
function subsetToIndex(pos) {
  return CNK[pos[0]][1] + CNK[pos[1]][2] + CNK[pos[2]][3] + CNK[pos[3]][4];
}
function indexToSubset(idx, out) {
  // Decode index = C(p0,1) + C(p1,2) + C(p2,3) + C(p3,4), p0 < p1 < p2 < p3:
  // take the largest p3 with C(p3,4) <= idx, subtract, then p2, p1, p0.
  let remaining = idx;
  let prev = 12;
  for (let r = 4; r >= 1; r--) {
    let v = prev - 1;
    while (CNK[v][r] > remaining) v--;
    out[r - 1] = v;
    remaining -= CNK[v][r];
    prev = v;
  }
  return out;
}

// Deterministic PRNG (mulberry32) — fixed seeds only, never the clock.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- coordinates
//
// Phase 1: twist (corner orientation, 3^7 = 2187), flip (edge orientation,
// 2^11 = 2048), slice (which 4 of the 12 edge positions hold the middle-slice
// edges FR, FL, BL, BR; C(12,4) = 495). Phase 2, inside H: corner
// permutation (8! = 40320), UD-edge permutation (8! = 40320), slice
// permutation (the order of the four middle edges, 4! = 24), corner parity.

function coordsOf(c) {
  // twist: co[0..6] as a base-3 number (co[7] is forced by the sum).
  let twist = 0;
  for (let i = 6; i >= 0; i--) twist = twist * 3 + c.co[i];
  // flip: eo[0..10] as bits (eo[11] is forced).
  let flip = 0;
  for (let i = 10; i >= 0; i--) flip = flip * 2 + c.eo[i];
  // slice: positions holding edges 8..11, indexed so the solved cube is 0:
  // the solved positions {8,9,10,11} are the LAST combination (index 494).
  const pos = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  const slice = 494 - subsetToIndex(pos);
  // corner permutation, UD-edge permutation, slice permutation, parity.
  const cp = permToIndex(c.cp);
  const ep = permToIndex(c.ep.slice(0, 8));
  const sp = permToIndex(c.ep.slice(8, 12).map((e) => e - 8));
  let inv = 0;
  for (let i = 0; i < 8; i++) for (let k = i + 1; k < 8; k++) if (c.cp[i] > c.cp[k]) inv++;
  return { twist, flip, slice, cp, ep, sp, parity: inv & 1 };
}

// --------------------------------------------------------------- move tables
//
// Each table maps (coordinate, move) -> coordinate after the move. Built once
// at startup by decoding a coordinate, applying a basic turn to the decoded
// cubie pieces, and re-encoding. Phase 1 uses all 18 moves; phase 2 only the
// 10 moves of H (U, U2, U', D, D2, D', R2, L2, F2, B2).

const H_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2

function buildTwistMove() {
  const t = new Uint16Array(2187 * 18);
  const co = new Array(8);
  for (let v = 0; v < 2187; v++) {
    let x = v;
    let sum = 0;
    for (let i = 0; i < 7; i++) { co[i] = x % 3; sum += co[i]; x = (x / 3) | 0; }
    co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      const mv = BASIC[face];
      const times = (m % 3) + 1;
      let cur = co.slice();
      for (let k = 0; k < times; k++) {
        const next = new Array(8);
        for (let to = 0; to < 8; to++) next[to] = (cur[mv.cp[to]] + mv.co[to]) % 3;
        cur = next;
      }
      let enc = 0;
      for (let i = 6; i >= 0; i--) enc = enc * 3 + cur[i];
      t[v * 18 + m] = enc;
    }
  }
  return t;
}

function buildFlipMove() {
  const t = new Uint16Array(2048 * 18);
  const eo = new Array(12);
  for (let v = 0; v < 2048; v++) {
    let x = v;
    let sum = 0;
    for (let i = 0; i < 11; i++) { eo[i] = x & 1; sum += eo[i]; x >>= 1; }
    eo[11] = sum & 1;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      const mv = BASIC[face];
      const times = (m % 3) + 1;
      let cur = eo.slice();
      for (let k = 0; k < times; k++) {
        const next = new Array(12);
        for (let to = 0; to < 12; to++) next[to] = (cur[mv.ep[to]] + mv.eo[to]) % 2;
        cur = next;
      }
      let enc = 0;
      for (let i = 10; i >= 0; i--) enc = enc * 2 + cur[i];
      t[v * 18 + m] = enc;
    }
  }
  return t;
}

function buildSliceMove() {
  const t = new Uint16Array(495 * 18);
  const pos = new Array(4);
  const mask = new Array(12);
  for (let v = 0; v < 495; v++) {
    indexToSubset(494 - v, pos);
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      const mv = BASIC[face];
      const times = (m % 3) + 1;
      for (let i = 0; i < 12; i++) mask[i] = 0;
      for (const p of pos) mask[p] = 1;
      let cur = mask.slice();
      for (let k = 0; k < times; k++) {
        const next = new Array(12);
        for (let to = 0; to < 12; to++) next[to] = cur[mv.ep[to]];
        cur = next;
      }
      const nextPos = [];
      for (let i = 0; i < 12; i++) if (cur[i]) nextPos.push(i);
      t[v * 18 + m] = 494 - subsetToIndex(nextPos);
    }
  }
  return t;
}

function buildCpMove() {
  const t = new Uint16Array(40320 * 10);
  const cp = new Array(8);
  for (let v = 0; v < 40320; v++) {
    indexToPerm(v, 8, cp);
    for (let h = 0; h < 10; h++) {
      const m = H_MOVES[h];
      const face = (m / 3) | 0;
      const mv = BASIC[face];
      const times = (m % 3) + 1;
      let cur = cp.slice();
      for (let k = 0; k < times; k++) {
        const next = new Array(8);
        for (let to = 0; to < 8; to++) next[to] = cur[mv.cp[to]];
        cur = next;
      }
      t[v * 10 + h] = permToIndex(cur);
    }
  }
  return t;
}

function buildEpMove() {
  const t = new Uint16Array(40320 * 10);
  const ep = new Array(8);
  // Track all 12 edge positions: an H half turn moves middle edges through
  // the UD positions halfway, so compose on the full 12-permutation and only
  // then read the eight UD positions back.
  const full = new Array(12);
  for (let v = 0; v < 40320; v++) {
    indexToPerm(v, 8, ep);
    for (let h = 0; h < 10; h++) {
      const m = H_MOVES[h];
      const face = (m / 3) | 0;
      const mv = BASIC[face];
      const times = (m % 3) + 1;
      for (let i = 0; i < 8; i++) full[i] = ep[i];
      for (let i = 8; i < 12; i++) full[i] = i;
      let cur = full.slice();
      for (let k = 0; k < times; k++) {
        const next = new Array(12);
        for (let to = 0; to < 12; to++) next[to] = cur[mv.ep[to]];
        cur = next;
      }
      t[v * 10 + h] = permToIndex(cur.slice(0, 8));
    }
  }
  return t;
}

function buildSlicePermMove() {
  const t = new Uint8Array(24 * 10);
  const sp = new Array(4);
  // As with the UD edges, compose on the full 12 edge positions: a half turn
  // of R, L, F or B moves middle edges through UD positions halfway.
  const full = new Array(12);
  for (let v = 0; v < 24; v++) {
    indexToPerm(v, 4, sp);
    for (let h = 0; h < 10; h++) {
      const m = H_MOVES[h];
      const face = (m / 3) | 0;
      const mv = BASIC[face];
      const times = (m % 3) + 1;
      for (let i = 0; i < 8; i++) full[i] = i;
      for (let i = 0; i < 4; i++) full[8 + i] = 8 + sp[i];
      let cur = full.slice();
      for (let k = 0; k < times; k++) {
        const next = new Array(12);
        for (let to = 0; to < 12; to++) next[to] = cur[mv.ep[to]];
        cur = next;
      }
      t[v * 10 + h] = permToIndex(cur.slice(8, 12).map((e) => e - 8));
    }
  }
  return t;
}

// Parity of a corner permutation flips on a quarter turn of U or D and stays
// on a half turn; under H moves that is all that matters.
const PARITY_MOVE = new Uint8Array([1, 0, 1, 1, 0, 1, 0, 0, 0, 0]); // per H move

// ------------------------------------------------------------- pruning tables
//
// Exact BFS distances in a coordinate subspace, from the solved state. Each
// entry is the smallest number of moves that reaches that coordinate pair, so
// it lower-bounds the true distance: an admissible heuristic for IDA*.

function bfsPair(sizeA, sizeB, moveA, moveB, nMoves, strideA) {
  const total = sizeA * sizeB;
  const dist = new Uint8Array(total);
  dist.fill(255);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / sizeB) | 0;
    const b = s % sizeB;
    const d = dist[s];
    const nd = d + 1;
    const baseA = a * strideA;
    const baseB = b * strideA;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (dist[ns] === 255) {
        dist[ns] = nd;
        queue[tail++] = ns;
      }
    }
  }
  return dist;
}

function bfsSingle(size, move, nMoves) {
  const dist = new Uint8Array(size);
  dist.fill(255);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s];
    const nd = d + 1;
    const base = s * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = move[base + m];
      if (dist[ns] === 255) {
        dist[ns] = nd;
        queue[tail++] = ns;
      }
    }
  }
  return dist;
}

// Tables, built once in initTables().
let TWIST_MOVE, FLIP_MOVE, SLICE_MOVE, CP_MOVE, EP_MOVE, SP_MOVE;
let TWIST_FLIP_PRUN, SLICE_TWIST_PRUN, SLICE_FLIP_PRUN;
let CP_SLICE_PRUN, EP_SLICE_PRUN, CP_DIST, EP_DIST;

function initTables() {
  TWIST_MOVE = buildTwistMove();
  FLIP_MOVE = buildFlipMove();
  SLICE_MOVE = buildSliceMove();
  CP_MOVE = buildCpMove();
  EP_MOVE = buildEpMove();
  SP_MOVE = buildSlicePermMove();
  // Phase 1: pairs over the 18 moves.
  TWIST_FLIP_PRUN = bfsPair(2187, 2048, TWIST_MOVE, FLIP_MOVE, 18, 18);
  SLICE_TWIST_PRUN = bfsPair(495, 2187, SLICE_MOVE, TWIST_MOVE, 18, 18);
  SLICE_FLIP_PRUN = bfsPair(495, 2048, SLICE_MOVE, FLIP_MOVE, 18, 18);
  // Phase 2: pairs over the 10 moves of H, plus single-coordinate distances.
  CP_SLICE_PRUN = bfsPair(40320, 24, CP_MOVE, SP_MOVE, 10, 10);
  EP_SLICE_PRUN = bfsPair(40320, 24, EP_MOVE, SP_MOVE, 10, 10);
  CP_DIST = bfsSingle(40320, CP_MOVE, 10);
  EP_DIST = bfsSingle(40320, EP_MOVE, 10);
}

// ------------------------------------------------------------------- search
//
// Two-phase IDA* search. The phase-1 heuristic is the max of the three exact
// phase-1 BFS tables; the phase-2 heuristic is the max of the two exact
// phase-2 pair tables and the two single-coordinate distances. Both are
// admissible, so a depth limit that cannot hold a solution is pruned exactly.
//
// The search is budgeted by node count only (never by the clock), so it is
// deterministic: the same input always yields the same bytes.

const BUDGET_OUT = { out: true }; // thrown when the node budget is spent

function h1Of(tw, fl, sl) {
  const a = TWIST_FLIP_PRUN[tw * 2048 + fl];
  const b = SLICE_TWIST_PRUN[sl * 2187 + tw];
  const c = SLICE_FLIP_PRUN[sl * 2048 + fl];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}

function h2Of(cp, ep, sp) {
  const a = CP_SLICE_PRUN[cp * 24 + sp];
  const b = EP_SLICE_PRUN[ep * 24 + sp];
  const c = CP_DIST[cp];
  const d = EP_DIST[ep];
  let m = a;
  if (b > m) m = b;
  if (c > m) m = c;
  if (d > m) m = d;
  return m;
}

// Search state, reset per cube.
let nodes = 0;
let nodeBudget = 0;
let bestMoves = null;
let bestLen = 99;

// Phase 2: IDA* inside H from (cp, ep, sp), depth at most maxD. Tries the
// depth limit from the heuristic bound upward, so the first solution found
// is the shortest for this state. Each limit's search is cut off by a
// per-call node budget: a state whose shortest phase-2 solution is far above
// the heuristic bound would burn the whole budget proving it, so it is
// abandoned and the search moves on to the next phase-1 state. Returns the
// H-move indices, or null.
const CALL_OUT = { call: true }; // thrown when a single phase-2 call is spent
let callStart = 0;
let callBudget = 0; // nodes one phase-2 call may spend (set by its caller)

function searchPhase2(cp0, ep0, sp0, maxD, order) {
  const lo = h2Of(cp0, ep0, sp0);
  if (lo > maxD) return null;
  const path = [];
  for (let limit = lo; limit <= maxD; limit++) {
    callStart = nodes;
    callBudget = P2_CALL_BUDGET;
    try {
      if (dfs2(cp0, ep0, sp0, 0, limit, -1, path, order)) return path.slice();
    } catch (e) {
      if (e === CALL_OUT) return null; // this state is too expensive: abandon it
      throw e;
    }
    if (nodes >= nodeBudget) throw BUDGET_OUT;
  }
  return null;
}

function dfs2(cp, ep, sp, depth, limit, prevFace, path, order) {
  if (cp === 0 && ep === 0 && sp === 0) return true;
  if (depth === limit) return false;
  if (nodes >= nodeBudget) throw BUDGET_OUT;
  if (nodes - callStart > callBudget) throw CALL_OUT;
  nodes++;
  if (depth + h2Of(cp, ep, sp) > limit) return false;
  for (let oi = 0; oi < 10; oi++) {
    const hi = order[oi];
    const m = H_MOVES[hi];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === oppFace(prevFace) && face < prevFace) continue;
    path.push(hi);
    if (dfs2(CP_MOVE[cp * 10 + hi], EP_MOVE[ep * 10 + hi], SP_MOVE[sp * 10 + hi],
      depth + 1, limit, face, path, order)) return true;
    path.pop();
    if (nodes >= nodeBudget) throw BUDGET_OUT;
    if (nodes - callStart > callBudget) throw CALL_OUT;
  }
  return false;
}

// Phase 2 as a plain depth-capped DFS (first solution, not the shortest).
// Inside H every state is within 18 moves of solved, so a cap of 18 always
// has a solution; a smaller cap is a cheap feasibility test for a state.
function searchPhase2First(cp0, ep0, sp0, maxD, order, budget) {
  const path = [];
  callStart = nodes;
  callBudget = budget;
  try {
    if (dfs2(cp0, ep0, sp0, 0, maxD, -1, path, order)) return path.slice();
  } catch (e) {
    if (e === CALL_OUT) return null;
    throw e;
  }
  return null;
}

// Phase 1: depth-first enumeration of states in H at depth at most `limit`.
// Every phase-1 solution found runs a phase-2 search; the best total wins.
// `ctx` carries the phase-2 move order, the per-depth solution cap, and the
// starting cube: the phase-2 coordinates of an H state are found by replaying
// the phase-1 moves on the starting cube, because the UD-edge and slice
// permutations are only defined inside H and cannot be tracked through
// arbitrary moves by a table of their own.
function dfs1(tw, fl, sl, depth, limit, prevFace, path, order, ctx) {
  if (nodes >= nodeBudget) throw BUDGET_OUT;
  if (ctx.p1Count >= ctx.p1Cap) return;
  nodes++;
  if (tw === 0 && fl === 0 && sl === 0) {
    ctx.p1Count++;
    const c2 = { cp: ctx.cube.cp.slice(), co: ctx.cube.co.slice(), ep: ctx.cube.ep.slice(), eo: ctx.cube.eo.slice() };
    for (const m of path) turnCube(c2, (m / 3) | 0, (m % 3) + 1);
    const s2 = coordsOf(c2);
    if (ctx.fallback) {
      const sol2 = searchPhase2First(s2.cp, s2.ep, s2.sp, 18, ctx.order2, 1000000);
      if (sol2 !== null) {
        bestLen = depth + sol2.length;
        bestMoves = path.slice();
        for (const hi of sol2) bestMoves.push(H_MOVES[hi]);
      }
    } else if (depth + h2Of(s2.cp, s2.ep, s2.sp) < bestLen) {
      // Two steps. First a depth-capped DFS: it finds a solution fast when
      // the state has one under the cap, and rejects a bad state after at
      // most the (small) capped space. Then an IDA* below the length found,
      // which is cheap because the cap is small, to get this state's
      // shortest phase-2 solution. Only improvements on the best total win.
      const cap = Math.min(bestLen - 1 - depth, P2_TEST_CAP);
      const first = searchPhase2First(s2.cp, s2.ep, s2.sp, cap, ctx.order2, P2_CALL_BUDGET);
      if (first !== null) {
        let best2 = first;
        if (first.length > h2Of(s2.cp, s2.ep, s2.sp)) {
          const refined = searchPhase2(s2.cp, s2.ep, s2.sp, first.length - 1, ctx.order2);
          if (refined !== null) best2 = refined;
        }
        const total = depth + best2.length;
        if (total < bestLen) {
          bestLen = total;
          bestMoves = path.slice();
          for (const hi of best2) bestMoves.push(H_MOVES[hi]);
        }
      }
    }
    return; // a longer phase-1 path through H is covered by a higher limit
  }
  if (depth === limit) return;
  if (depth + h1Of(tw, fl, sl) > limit) return;
  // Rotate the trial order at every node (seeded, so deterministic): the
  // phase-1 states one attempt enumerates then spread over the search tree
  // instead of sharing long common prefixes, which makes the sampled states
  // far less correlated and the best total found much smaller.
  const start = (ctx.rng() * 18) | 0;
  for (let k = 0; k < 18; k++) {
    const m = order[(start + k) % 18];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === oppFace(prevFace) && face < prevFace) continue;
    path.push(m);
    dfs1(TWIST_MOVE[tw * 18 + m], FLIP_MOVE[fl * 18 + m], SLICE_MOVE[sl * 18 + m],
      depth + 1, limit, face, path, order, ctx);
    path.pop();
    if (nodes >= nodeBudget) throw BUDGET_OUT;
    if (ctx.p1Count >= ctx.p1Cap) return;
  }
}

// Deterministic shuffle of an array of move indices with a seeded generator.
function shuffled(n, rng) {
  const a = [];
  for (let i = 0; i < n; i++) a.push(i);
  for (let i = n - 1; i > 0; i--) {
    const j = (rng() * (i + 1)) | 0;
    const tmp = a[i]; a[i] = a[j]; a[j] = tmp;
  }
  return a;
}

// Small deterministic hash of a facelet string, for seeding the per-cube PRNG.
function faceletHash(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Solve one cube. Returns the move numbers (0..17), shortest found inside
// the node budget. The loop only ever accepts improvements on the best total
// found so far, starting from "any solution of at most 22 moves" (the house
// baseline's level) and tightening from there; a state that needs a long
// phase 2 is abandoned after its per-call budget instead of being proved.
// If no solution was found at all, a fallback pass takes the first phase-1
// states and solves them with a plain depth-capped phase 2, which always
// succeeds inside H within 18 moves, so a valid cube always gets an answer.
function solveCube(facelets, cube) {
  const start = coordsOf(cube);
  nodes = 0;
  nodeBudget = NODE_BUDGET_PER_CUBE;
  bestMoves = null;
  bestLen = 23; // accept a first solution of at most 22 moves, then improve
  const seed = faceletHash(facelets);
  try {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      if (nodes >= nodeBudget) break;
      if (bestLen <= 16) break; // at or under par for every scramble length
      const rng = mulberry32((seed ^ Math.imul(attempt + 1, 0x9E3779B1)) >>> 0);
      const order1 = attempt === 0 ? [...Array(18).keys()] : shuffled(18, rng);
      const order2 = attempt === 0 ? [...Array(10).keys()] : shuffled(10, rng);
      const h1 = h1Of(start.twist, start.flip, start.slice);
      for (let d1 = h1; d1 <= 12; d1++) {
        if (d1 >= bestLen) break; // a longer phase 1 cannot beat the best total
        if (nodes >= nodeBudget) break;
        const ctx = { p1Count: 0, p1Cap: P1_CAP, order2, cube, rng };
        dfs1(start.twist, start.flip, start.slice,
          0, d1, -1, [], order1, ctx);
      }
    }
  } catch (e) {
    if (e !== BUDGET_OUT) throw e;
  }
  if (bestMoves === null) {
    // Fallback: first phase-1 states, plain depth-capped phase 2. This runs
    // even when the main loop spent its whole budget, so it gets its own.
    try {
      const order2 = [...Array(10).keys()];
      const h1 = h1Of(start.twist, start.flip, start.slice);
      nodeBudget = nodes + FALLBACK_BUDGET;
      for (let d1 = h1; d1 <= 12 && bestMoves === null; d1++) {
        const ctx = { p1Count: 0, p1Cap: 10, order2, cube, fallback: true, rng: mulberry32((seed ^ 0x51ED) >>> 0) };
        dfs1(start.twist, start.flip, start.slice,
          0, d1, -1, [], [...Array(18).keys()], ctx);
      }
    } catch (e) {
      if (e !== BUDGET_OUT) throw e;
    }
  }
  return bestMoves;
}

// Budgets, tuned on the practice set (see README): a fixed node count per
// cube, a fixed number of attempts, and a fixed cap of phase-1 solutions
// tried per phase-1 depth. No clock is ever read.
const NODE_BUDGET_PER_CUBE = 25000000;
const ATTEMPTS = 30;
const P1_CAP = 120;
const P2_TEST_CAP = 12; // depth cap of the phase-2 feasibility test
const P2_CALL_BUDGET = 100000; // nodes one phase-2 call may spend
const FALLBACK_BUDGET = 3000000; // extra nodes for the guarantee pass

// ---------------------------------------------------------------------- main

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initTables();
  for (const id of readdirSync(I).sort()) {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(facelets, cube) ?? [];
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

main();
