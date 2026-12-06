// Rubik's Cube solver — two-phase (Kociemba) with multi-axis search and premoves.
// Written from scratch in this session for make.fun "Build the best Rubik's Cube
// solver, 6 December 2026" (rubiks-cube-solver-01-run-20261206).
//
// Design: the score rewards SHORT solutions (200 + 800 * min(1, par/moves)^2 per
// instance, par = scramble length - 2, i.e. 14-16). A plain first-solution
// two-phase solver lands ~20-22 moves (~585k practice, the house baseline).
// This entry chases near-optimal length instead:
//   - iterative deepening over the TOTAL length (shortest two-phase solution first),
//   - three phase-1 axes (UD, RL, FB) via a facelet relabelling of the input cube,
//   - one-move premove tails when the best solution is still above par,
//   - node-count budgets only (never the wall clock), so the two grader runs are
//     byte-identical by construction.
// Runtime: Node 22, stdlib only, no network, no clock, no environment reads for
// decisions. One run answers 10 instances in /input/<id>/cube.txt and writes
// /output/<id>/solution.txt.
//
// Cube model: Kociemba facelet order U R F D L B, 54 letters. Corners
// URF UFL ULB UBR DFR DLF DBL DRB (0-7); edges UR UF UL UB DR DF DL DB FR FL
// BL BR (0-11). A move is face*3 + power (0 quarter clockwise, 1 half, 2
// counter-clockwise), 18 moves. Half-turn metric: every move counts one.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// The six quarter-turn face moves as cubie permutations + orientation deltas.
// cp[to] = position the cubie now at `to` came from; co[to] = orientation added.
// These are the geometric definitions of the face turns (the kit's subject
// definition): U cycles URF->UFL->ULB->UBR, R cycles URF->DFR->DRB->UBR, etc.
const BASIC = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Compose two moves: apply a, then b. newCp[i] = a.cp[b.cp[i]],
// newCo[i] = (a.co[b.cp[i]] + b.co[i]) % 3 (same shape for edges, mod 2).
function composeMove(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

// All 18 moves: face*3 + power. power 0 = one quarter turn, 1 = half, 2 = three.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  MOVES.push(BASIC[f]);
  MOVES.push(composeMove(BASIC[f], BASIC[f]));
  MOVES.push(composeMove(MOVES[f * 3 + 1], BASIC[f]));
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
// Phase-2 moves only: U U2 U' D D2 D' R2 L2 F2 B2 (quarter turns of R/L/F/B
// would break the phase-1 subgroup, so phase 2 allows only their halves).
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// Facelet positions of each corner / edge (Kociemba net: faces U R F D L B,
// nine facelets each, row by row as seen from outside with U up).
const fidx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)], [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)], [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)], [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)], [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)], [fidx('U', 8), fidx('F', 2)], [fidx('U', 4), fidx('L', 2)], [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)], [fidx('D', 2), fidx('F', 8)], [fidx('D', 4), fidx('L', 8)], [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)], [fidx('F', 4), fidx('L', 6)], [fidx('B', 6), fidx('L', 4)], [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Parse a 54-letter facelet string into cubie form, or null when it names no cube.
function parseCube(s) {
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
  return { cp, co, ep, eo };
}

// Apply move m to a cubie state in place (arrays are the caller's).
function applyMove(st, m) {
  const mv = MOVES[m];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = st.cp[mv.cp[i]]; co[i] = (st.co[mv.cp[i]] + mv.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = st.ep[mv.ep[i]]; eo[i] = (st.eo[mv.ep[i]] + mv.eo[i]) % 2; }
  st.cp = cp; st.co = co; st.ep = ep; st.eo = eo;
  return st;
}
function cloneState(st) {
  return { cp: st.cp.slice(), co: st.co.slice(), ep: st.ep.slice(), eo: st.eo.slice() };
}
function isSolvedState(st) {
  for (let i = 0; i < 8; i++) if (st.cp[i] !== i || st.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  return true;
}

// ---- Coordinates ----------------------------------------------------------
// Phase 1: twist (corner orientation, 3^7 = 2187), flip (edge orientation,
// 2^11 = 2048), slice (which 4 of the 12 edge slots hold a middle-slice edge
// FR/FL/BL/BR, C(12,4) = 495). Phase 2: corner permutation (8! = 40320),
// edge permutation of the 8 U/D edges (40320), slice permutation (4! = 24).

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
// Binomial coefficients C(n, k), n <= 12.
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 12; k++) {
    if (k === 0 || k === n) BINOM[n][k] = 1;
    else if (k > n) BINOM[n][k] = 0;
    else BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}

// Twist: co[0..6] as base-3 digits (co[7] is fixed by the orientation sum).
function twistOf(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function twistToCo(t, co) {
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
}
// Flip: eo[0..10] as bits (eo[11] is fixed by the orientation parity).
function flipOf(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function flipToEo(f, eo) {
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = f & 1; s += eo[i]; f >>= 1; }
  eo[11] = s % 2;
}
// Slice: rank of the 4 slice-edge slots among the 12 edge slots, inverted so
// the solved arrangement (slice edges at slots 8..11) is coordinate 0.
function sliceOf(ep) {
  let rank = 0;
  let k = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) { rank += BINOM[i][k + 1]; k++; }
  }
  return 494 - rank;
}
function sliceToSlots(coord, slots) {
  // Unrank: the k-th slice edge (k = 0..3) sits at the largest p with C(p, k+1) <= rank.
  let r = 494 - coord;
  let n = 0;
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (BINOM[p + 1][k + 1] <= r) p++;
    slots[n++] = p;
    r -= BINOM[p][k + 1];
  }
}
// Permutation <-> Lehmer code (factorial number system) for n elements.
function permOf(arr, n) {
  let code = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) c++;
    code += c * FACT[n - 1 - i];
  }
  return code;
}
function permToArr(code, n, arr) {
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (code / f) | 0;
    code -= c * f;
    let seen = -1;
    for (let v = 0; v < n; v++) {
      if (!used[v]) { seen++; if (seen === c) { arr[i] = v; used[v] = true; break; } }
    }
  }
}

// ---- Move tables (built once at startup, deterministic) -------------------
// twistMove[t][m], flipMove[f][m], sliceMove[s][m]: phase-1 coordinate moves.
// cpMove[c][m]: corner permutation move. ep8Move[e][m]: permutation of the 8
// U/D edges (only phase-2 moves keep these 8 edges among slots 0..7).
// slicePermMove[s][m]: permutation of the 4 slice edges (same restriction).
let twistMove, flipMove, sliceMove, cpMove, ep8Move, slicePermMove;

function buildMoveTables() {
  twistMove = new Uint16Array(2187 * 18);
  flipMove = new Uint16Array(2048 * 18);
  sliceMove = new Uint16Array(495 * 18);
  cpMove = new Uint16Array(40320 * 18);
  ep8Move = new Uint16Array(40320 * 18);
  slicePermMove = new Uint8Array(24 * 18);
  const co = new Array(8);
  const eo = new Array(12);
  const slots = new Array(4);
  const arr = new Array(8);
  const arr4 = new Array(4);
  const isSlice = new Array(12);
  for (let m = 0; m < 18; m++) {
    const mv = MOVES[m];
    for (let t = 0; t < 2187; t++) {
      twistToCo(t, co);
      const nc = new Array(8);
      for (let i = 0; i < 8; i++) nc[i] = (co[mv.cp[i]] + mv.co[i]) % 3;
      twistMove[t * 18 + m] = twistOf(nc);
    }
    for (let fl = 0; fl < 2048; fl++) {
      flipToEo(fl, eo);
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = (eo[mv.ep[i]] + mv.eo[i]) % 2;
      flipMove[fl * 18 + m] = flipOf(ne);
    }
    for (let s = 0; s < 495; s++) {
      sliceToSlots(s, slots);
      for (let i = 0; i < 12; i++) isSlice[i] = 0;
      for (let k = 0; k < 4; k++) isSlice[slots[k]] = 1;
      // After the move, slot i holds the edge that was at slot mv.ep[i].
      const ep2 = new Array(12);
      for (let i = 0; i < 12; i++) ep2[i] = isSlice[mv.ep[i]] ? 8 : 0;
      sliceMove[s * 18 + m] = sliceOf(ep2);
    }
    for (let c = 0; c < 40320; c++) {
      permToArr(c, 8, arr);
      const nc = new Array(8);
      for (let i = 0; i < 8; i++) nc[i] = arr[mv.cp[i]];
      cpMove[c * 18 + m] = permOf(nc, 8);
    }
    for (let e = 0; e < 40320; e++) {
      permToArr(e, 8, arr);
      const ne = new Array(8);
      for (let i = 0; i < 8; i++) ne[i] = arr[mv.ep[i]];
      ep8Move[e * 18 + m] = permOf(ne, 8);
    }
    for (let s = 0; s < 24; s++) {
      permToArr(s, 4, arr4);
      const ns = new Array(4);
      for (let i = 0; i < 4; i++) ns[i] = arr4[mv.ep[8 + i] - 8];
      slicePermMove[s * 18 + m] = permOf(ns, 4);
    }
  }
}

// ---- Pruning tables (breadth-first search at startup, deterministic) ------
// Phase 1 uses COMBINED tables: twistFlipD (twist x flip, 2187*2048) and
// flipSliceD (flip x slice, 2048*495). Separate twist/flip/slice tables cap
// the heuristic at 7 while the true phase-1 depth is ~10, which explodes the
// phase-1 tree; the combined tables are within 0-2 of the true depth and
// prune it by orders of magnitude. cpSliceD / epSliceD: phase-2 depths of
// (corner perm, slice perm) and (edge perm, slice perm), indexed cp*24+sp.
let twistFlipD, flipSliceD, cpSliceD, epSliceD;

function bfsSingle(size, next, moves) {
  const depth = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  depth[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = depth[cur];
    for (let k = 0; k < moves.length; k++) {
      const nx = next(cur, moves[k]);
      if (depth[nx] === 255) { depth[nx] = d + 1; queue[tail++] = nx; }
    }
  }
  return depth;
}

// Combined (twist, flip) BFS: state = twist * 2048 + flip.
function buildTwistFlip() {
  const N = 2187 * 2048;
  const depth = new Uint8Array(N).fill(255);
  const queue = new Int32Array(N);
  let head = 0;
  let tail = 0;
  depth[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = depth[cur] + 1;
    const tw = (cur / 2048) | 0;
    const fl = cur - tw * 2048;
    const baseT = tw * 18;
    const baseF = fl * 18;
    for (let m = 0; m < 18; m++) {
      const nx = twistMove[baseT + m] * 2048 + flipMove[baseF + m];
      if (depth[nx] === 255) { depth[nx] = d; queue[tail++] = nx; }
    }
  }
  return depth;
}

// Combined (flip, slice) BFS: state = flip * 495 + slice.
function buildFlipSlice() {
  const N = 2048 * 495;
  const depth = new Uint8Array(N).fill(255);
  const queue = new Int32Array(N);
  let head = 0;
  let tail = 0;
  depth[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = depth[cur] + 1;
    const fl = (cur / 495) | 0;
    const sl = cur - fl * 495;
    const baseF = fl * 18;
    const baseS = sl * 18;
    for (let m = 0; m < 18; m++) {
      const nx = flipMove[baseF + m] * 495 + sliceMove[baseS + m];
      if (depth[nx] === 255) { depth[nx] = d; queue[tail++] = nx; }
    }
  }
  return depth;
}

function buildPruningTables() {
  twistFlipD = buildTwistFlip();
  flipSliceD = buildFlipSlice();
  // Phase-2 combined tables: state = coord * 24 + slicePerm.
  const nextCp = (st, m) => cpMove[((st / 24) | 0) * 18 + m] * 24 + slicePermMove[(st % 24) * 18 + m];
  const nextEp = (st, m) => ep8Move[((st / 24) | 0) * 18 + m] * 24 + slicePermMove[(st % 24) * 18 + m];
  cpSliceD = bfsSingle(40320 * 24, nextCp, P2);
  epSliceD = bfsSingle(40320 * 24, nextEp, P2);
}

// ---- Search ----------------------------------------------------------------
// Node-count budgets only (never the wall clock): the two grader executions
// take exactly the same path, so their outputs are byte-identical.
const BUDGET = {};
let S_nodes = 0; // nodes spent in the current search call
let S_cap = 0; // node cap for the current search call
let S_path = new Array(48); // current move path (phase 1 then phase 2)
let S_found = null; // solution found by the current search call (move numbers)

function h1(tw, fl, sl) {
  const a = twistFlipD[tw * 2048 + fl];
  const b = flipSliceD[fl * 495 + sl];
  return a > b ? a : b;
}
function h2(cp, ep, sp) {
  const a = cpSliceD[cp * 24 + sp];
  const b = epSliceD[ep * 24 + sp];
  return a > b ? a : b;
}

// Phase-2 depth-first search to an EXACT depth. State (cp, ep, sp) is a G1
// state (orientations solved, slice edges in the slice). `at` is the write
// offset in S_path. Returns true when a solution was recorded in S_found.
function dfs2(cp, ep, sp, depth, prevFace, at) {
  if (++S_nodes > S_cap) throw BUDGET;
  if (depth === 0) {
    if (cp === 0 && ep === 0 && sp === 0) { S_found = S_path.slice(0, at); return true; }
    return false;
  }
  if (h2(cp, ep, sp) > depth) return false;
  for (let k = 0; k < P2.length; k++) {
    const m = P2[k];
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    S_path[at] = m;
    if (dfs2(cpMove[cp * 18 + m], ep8Move[ep * 18 + m], slicePermMove[sp * 18 + m], depth - 1, f, at + 1)) return true;
  }
  return false;
}

// Phase-2 search up to maxDepth (increasing depth, first solution wins).
function phase2UpTo(cp, ep, sp, maxDepth, at) {
  const lo = h2(cp, ep, sp);
  for (let d = lo; d <= maxDepth; d++) {
    S_found = null;
    if (dfs2(cp, ep, sp, d, -1, at)) return S_found;
  }
  return null;
}

// Phase-2 coordinates of a cube after applying the first `len` moves of S_path
// to the initial cubie state (cp0, ep0). Only called at G1 leaves, where the
// slice edges are all in the slice and the 8 U/D edges are all in slots 0..7.
function phase2Coords(cp0, ep0, len) {
  const cp = cp0.slice();
  const ep = ep0.slice();
  for (let i = 0; i < len; i++) {
    const mv = MOVES[S_path[i]];
    const nc = new Array(8);
    const ne = new Array(12);
    for (let j = 0; j < 8; j++) nc[j] = cp[mv.cp[j]];
    for (let j = 0; j < 12; j++) ne[j] = ep[mv.ep[j]];
    for (let j = 0; j < 8; j++) cp[j] = nc[j];
    for (let j = 0; j < 12; j++) ep[j] = ne[j];
  }
  const ep8 = new Array(8);
  const sp = new Array(4);
  for (let j = 0; j < 8; j++) ep8[j] = ep[j];
  for (let j = 0; j < 4; j++) sp[j] = ep[8 + j] - 8;
  return { cp: permOf(cp, 8), ep: permOf(ep8, 8), sp: permOf(sp, 4) };
}

// Phase-1 depth-first search to an EXACT depth. At a G1 leaf, runs phase 2
// (shortest solution up to maxTotal - depth) and returns the full solution.
function dfs1UpTo(tw, fl, sl, depth, prevFace, at, maxTotal, cp0, ep0) {
  if (++S_nodes > S_cap) throw BUDGET;
  if (depth === 0) {
    if (tw === 0 && fl === 0 && sl === 0) {
      const c2 = phase2Coords(cp0, ep0, at);
      const sol = phase2UpTo(c2.cp, c2.ep, c2.sp, maxTotal - at, at);
      if (sol) { S_found = sol; return true; }
    }
    return false;
  }
  if (h1(tw, fl, sl) > depth) return false;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    S_path[at] = m;
    if (dfs1UpTo(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], depth - 1, f, at + 1, maxTotal, cp0, ep0)) return true;
  }
  return false;
}

// Two-phase search for a solution of total length <= maxTotal: phase-1 depth
// ascending (shallow G1 states first, where phase 2 has the largest budget),
// phase 2 by iterative deepening at each G1 state. Returns the move list, or
// null when no solution fits in maxTotal / the node cap. With allD1, tries
// every phase-1 depth and keeps the shortest solution (for improvement); else
// returns the first solution found (for a fast first answer).
function solveUpTo(st, maxTotal, cap, allD1) {
  S_nodes = 0;
  S_cap = cap;
  const tw0 = twistOf(st.co);
  const fl0 = flipOf(st.eo);
  const sl0 = sliceOf(st.ep);
  const d1min = h1(tw0, fl0, sl0);
  const d1max = Math.min(12, maxTotal);
  let best = null;
  try {
    for (let d1 = d1min; d1 <= d1max; d1++) {
      S_found = null;
      if (dfs1UpTo(tw0, fl0, sl0, d1, -1, 0, maxTotal, st.cp, st.ep)) {
        if (!allD1) return S_found;
        if (!best || S_found.length < best.length) best = S_found;
        if (best.length <= 14) return best;
      }
      if (S_nodes >= S_cap) break;
    }
    return best;
  } catch (e) {
    if (e !== BUDGET) throw e;
    return best;
  }
}

// First-solution search (like the house baseline's): any solution up to 22
// moves. Fast, and guarantees a valid answer for every cube.
function solveFirst(st, cap) {
  return solveUpTo(st, 22, cap, false);
}

// Merge consecutive moves on the same face (U U' cancels, U U becomes U2).
// Preserves the net permutation, so the result still solves the cube.
function simplify(moves) {
  const out = [];
  for (const m of moves) {
    const f = (m / 3) | 0;
    const p = m % 3;
    const top = out.length - 1;
    if (top >= 0 && ((out[top] / 3) | 0) === f) {
      // Powers count quarter turns as p+1; combining two same-face moves adds
      // their quarter counts. A multiple of 4 cancels out.
      const total = (out[top] % 3) + p + 2;
      if (total % 4 === 0) out.pop();
      else out[top] = f * 3 + ((total % 4) - 1);
    } else {
      out.push(m);
    }
  }
  return out;
}

// ---- Multi-axis relabelling -------------------------------------------------
// A different phase-1 axis means measuring orientation against another pair of
// opposite faces. That is done by relabelling the input cube: permute the 54
// facelet positions by a whole-cube rotation and rename the colours to match,
// which yields a valid cube string whose UD axis is the original cube's RL
// (or FB) axis. Solving the relabelled cube and translating the moves back
// (each move's face through the inverse rotation, power unchanged) solves the
// original. The rotation is derived from 3D coordinates, not hand-mapped.

// Facelet 3D position + outward normal, from the net: U's bottom row is F,
// D's top row is F, R/F/L/B are seen from outside with U up.
function buildFaceletCoords() {
  const normals = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
  const coords = new Array(54);
  for (let f = 0; f < 6; f++) {
    for (let n = 0; n < 9; n++) {
      const row = (n / 3) | 0;
      const col = n % 3;
      let x, y, z;
      if (f === 0) { x = col - 1; y = 1; z = row - 1; }
      else if (f === 1) { x = 1; y = 1 - row; z = 1 - col; }
      else if (f === 2) { x = col - 1; y = 1 - row; z = 1; }
      else if (f === 3) { x = col - 1; y = -1; z = 1 - row; }
      else if (f === 4) { x = -1; y = 1 - row; z = col - 1; }
      else { x = 1 - col; y = 1 - row; z = -1; }
      coords[f * 9 + n] = [x, y, z, normals[f][0], normals[f][1], normals[f][2]];
    }
  }
  return coords;
}
const FACELET_COORDS = buildFaceletCoords();
const FACELET_INDEX = new Map();
for (let i = 0; i < 54; i++) FACELET_INDEX.set(FACELET_COORDS[i].join(','), i);

function makeRelabel(M) {
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const c = FACELET_COORDS[i];
    const p = M([c[0], c[1], c[2]]);
    const n = M([c[3], c[4], c[5]]);
    perm[i] = FACELET_INDEX.get([p[0], p[1], p[2], n[0], n[1], n[2]].join(','));
  }
  const normals = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
  const faceMap = new Array(6);
  for (let f = 0; f < 6; f++) {
    const n = M(normals[f]);
    faceMap[f] = normals.findIndex((v) => v[0] === n[0] && v[1] === n[1] && v[2] === n[2]);
  }
  const invFaceMap = new Array(6);
  for (let f = 0; f < 6; f++) invFaceMap[faceMap[f]] = f;
  return { perm, faceMap, invFaceMap };
}
// UD axis -> RL axis, and UD axis -> FB axis (quarter turns about F and R).
const RELABELS = [
  makeRelabel(([x, y, z]) => [-y, x, z]),
  makeRelabel(([x, y, z]) => [x, -z, y]),
];
function relabelString(s, rel) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[rel.perm[i]] = FACES[rel.faceMap[FACES.indexOf(s[i])]];
  return out.join('');
}
function translateMoves(moves, invFaceMap) {
  return moves.map((m) => invFaceMap[(m / 3) | 0] * 3 + (m % 3));
}

// The facelet string of a cubie state (inverse of parseCube).
function toFacelets(st) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + st.co[i]) % 3]] = CORNER_COLOR[st.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + st.eo[i]) % 2]] = EDGE_COLOR[st.ep[i]][n];
  return out.join('');
}

// The inverse cube state: if t solves this state, the inverse of t solves the
// original. Corner twists negate, edge flips are their own inverse.
function inverseState(st) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[st.cp[i]] = i; co[st.cp[i]] = (3 - st.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[st.ep[i]] = i; eo[st.ep[i]] = st.eo[i]; }
  return { cp, co, ep, eo };
}

// Invert a move sequence (reverse order, invert each move: U <-> U', U2 stays).
function invertMoves(moves) {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[moves.length - 1 - i];
    const p = m % 3;
    out[i] = (m - p) + (p === 0 ? 2 : p === 2 ? 0 : 1);
  }
  return out;
}

// ---- Driver -----------------------------------------------------------------
// Per-instance node budget. 14 is the "maxed" target: par is 14-16, so a
// solution of 14 moves or fewer scores the full 1000 on every instance, and
// no shorter search is needed. (The entry never sees par; it is not in the input.)
const TOTAL_NODES = 40000000;
const FIRST_CAP = 10000000;
let U_used = 0;
function callCap(want) { return Math.max(0, Math.min(want, TOTAL_NODES - U_used)); }
function charge() { U_used += S_nodes; S_nodes = 0; }

// Improve a cube: search for a solution of total length <= maxL, spending at
// most `share` nodes, keeping the shortest across all phase-1 depths.
// Returns the shortest solution found, or null.
function improve(st, maxL, share) {
  if (maxL < 10) return null;
  // No per-depth G1 cap: the working state can lie deep in the enumeration
  // order, and the node cap plus the dynamic phase-2 tightening bound the cost.
  const found = solveBest(st, maxL, callCap(share), 1000000000);
  charge();
  return found ? simplify(found) : null;
}

function solveCube(facelets) {
  U_used = 0;
  const st0 = parseCube(facelets);
  let best = solveFirst(st0, callCap(FIRST_CAP));
  charge();
  if (!best) {
    best = solveFirst(st0, callCap(TOTAL_NODES - U_used));
    charge();
  }
  if (!best) return []; // unreachable in practice; scores 0 for this instance
  best = simplify(best);
  if (best.length <= 14) return best;
  // Improve a cube given by its facelet string over all three axes. `backFn`
  // maps a solution from that cube's frame back to the original cube's frame
  // (identity for the cube itself, move inversion for the inverse cube).
  // `share` is the node budget per axis.
  const tryViews = (fs, backFn, share) => {
    const st = parseCube(fs);
    if (!st) return;
    let imp = improve(st, best.length - 1, share);
    if (imp) {
      const cand = simplify(backFn(imp));
      if (cand.length < best.length) best = cand;
    }
    if (best.length <= 14) return;
    for (const rel of RELABELS) {
      if (U_used >= TOTAL_NODES || best.length <= 14) break;
      const stR = parseCube(relabelString(fs, rel));
      if (!stR) continue;
      imp = improve(stR, best.length - 1, share);
      if (imp) {
        const cand = simplify(backFn(translateMoves(imp, rel.invFaceMap)));
        if (cand.length < best.length) best = cand;
      }
    }
  };
  // Normal views (3 axes).
  tryViews(facelets, (m) => m, 6000000);
  if (best.length <= 14) return best;
  // Inverse views: solve the inverse cube (3 axes), invert the solution back.
  // The inverse often has a shorter two-phase decomposition than the cube.
  tryViews(toFacelets(inverseState(st0)), (m) => invertMoves(m), 4000000);
  if (best.length <= 14) return best;
  // One-move premoves: solve p(cube) shorter, then prepend p.
  for (let p = 0; p < 18 && U_used < TOTAL_NODES; p++) {
    if (best.length <= 14) break;
    const target = best.length - 2;
    if (target < 10) break;
    const stP = cloneState(st0);
    applyMove(stP, p);
    const share = Math.floor((TOTAL_NODES - U_used) / (18 - p));
    const imp = improve(stP, target, share);
    if (imp) {
      const cand = simplify([p, ...imp]);
      if (cand.length < best.length) best = cand;
    }
  }
  return best;
}

// ---- Best-solution search (improvement) --------------------------------------
// Like solveUpTo, but enumerates MANY phase-1 (G1) states per depth instead of
// stopping at the first: different G1 states at the same depth have phase-2
// depths varying by 2-3 moves, so the shortest total comes from the best
// (depth, state) pair, not the first state tried. Once a best solution of
// length B exists, a later state only needs a phase-2 solution shorter than
// B - depth, so the phase-2 cap tightens dynamically and the extra states
// stay cheap.
let SB_best = null;
let SB_bestLen = 1e9;
let SB_count = 0;
let SB_maxG1 = 100;

function dfs1Best(tw, fl, sl, depth, prevFace, at, maxTotal, cp0, ep0) {
  if (++S_nodes > S_cap) throw BUDGET;
  if (SB_count >= SB_maxG1) return true; // enough G1 states at this depth
  if (depth === 0) {
    if (tw === 0 && fl === 0 && sl === 0) {
      SB_count++;
      const c2 = phase2Coords(cp0, ep0, at);
      const cap2 = Math.min(maxTotal - at, SB_bestLen - at - 1);
      const sol = phase2UpTo(c2.cp, c2.ep, c2.sp, cap2, at);
      if (sol && sol.length < SB_bestLen) { SB_best = sol; SB_bestLen = sol.length; }
      if (SB_count >= SB_maxG1) return true;
    }
    return false;
  }
  if (h1(tw, fl, sl) > depth) return false;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    S_path[at] = m;
    if (dfs1Best(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], depth - 1, f, at + 1, maxTotal, cp0, ep0)) return true;
  }
  return false;
}

function solveBest(st, maxTotal, cap, maxG1) {
  S_nodes = 0;
  S_cap = cap;
  SB_best = null;
  SB_bestLen = 1e9;
  SB_maxG1 = maxG1;
  const tw0 = twistOf(st.co);
  const fl0 = flipOf(st.eo);
  const sl0 = sliceOf(st.ep);
  const d1min = h1(tw0, fl0, sl0);
  const d1max = Math.min(12, maxTotal);
  try {
    for (let d1 = d1min; d1 <= d1max; d1++) {
      SB_count = 0;
      dfs1Best(tw0, fl0, sl0, d1, -1, 0, maxTotal, st.cp, st.ep);
      if (SB_best && SB_bestLen <= 14) break;
      if (S_nodes >= S_cap) break;
    }
    return SB_best;
  } catch (e) {
    if (e !== BUDGET) throw e;
    return SB_best;
  }
}

// ---- Entry point -------------------------------------------------------------
function main() {
  buildMoveTables();
  buildPruningTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    if (!parseCube(facelets)) throw new Error(id + '/cube.txt names no cube');
    const moves = solveCube(facelets);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}
main();

