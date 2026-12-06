// Two-phase Rubik's Cube solver, written fresh for this bounty.
// Own design: the six face turns are derived at startup from a 3D rotation
// model of the cube (verified against the kit's notation spec during
// development); the Kociemba two-phase search (phase 1 to the G1 subgroup,
// phase 2 inside it) with BFS pruning tables is implemented from scratch.
// Deterministic: search is cut off by a node count, never by the clock.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- geometry
// Facelet slots: position (x,y,z) and outward normal, index = face*9+row*3+col.
// Faces U=0 R=1 F=2 D=3 L=4 B=5, rows/cols as seen from outside with U up,
// F at the bottom of U's picture and at the top of D's (the kit's net).
const SLOTS = [];
function addSlot(face, r, c, p, n) { SLOTS[face * 9 + r * 3 + c] = { p, n }; }
for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
  addSlot(0, r, c, [c - 1, 1, r - 1], [0, 1, 0]);
  addSlot(1, r, c, [1, 1 - r, 1 - c], [1, 0, 0]);
  addSlot(2, r, c, [c - 1, 1 - r, 1], [0, 0, 1]);
  addSlot(3, r, c, [c - 1, -1, 1 - r], [0, -1, 0]);
  addSlot(4, r, c, [-1, 1 - r, c - 1], [-1, 0, 0]);
  addSlot(5, r, c, [1 - c, 1 - r, -1], [0, 0, -1]);
}
const slotKey = (p, n) => p.join(',') + '|' + n.join(',');
const SLOT_BY_KEY = new Map(SLOTS.map((s, i) => [slotKey(s.p, s.n), i]));

// -90 deg about +x/+y/+z and +90 deg about +x/+y/+z (right-hand rule).
const rotXneg = (v) => [v[0], v[2], -v[1]];
const rotXpos = (v) => [v[0], -v[2], v[1]];
const rotYneg = (v) => [-v[2], v[1], v[0]];
const rotYpos = (v) => [v[2], v[1], -v[0]];
const rotZneg = (v) => [v[1], -v[0], v[2]];
const rotZpos = (v) => [-v[1], v[0], v[2]];
// A clockwise face turn as seen from outside is -90 deg about the face's
// outward normal. [axis, layer value, rotation]
const FACE_TURN = [
  { axis: 1, val: 1, rot: rotYneg },  // U
  { axis: 0, val: 1, rot: rotXneg },  // R
  { axis: 2, val: 1, rot: rotZneg },  // F
  { axis: 1, val: -1, rot: rotYpos }, // D
  { axis: 0, val: -1, rot: rotXpos }, // L
  { axis: 2, val: -1, rot: rotZpos }, // B
];
function faceletPerm(face) {
  const t = FACE_TURN[face];
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const s = SLOTS[i];
    if (s.p[t.axis] === t.val) {
      perm[i] = SLOT_BY_KEY.get(slotKey(t.rot(s.p), t.rot(s.n)));
    } else perm[i] = i;
  }
  return perm;
}

// Cubie positions. Corners URF UFL ULB UBR DFR DLF DBL DRB; edges
// UR UF UL UB DR DF DL DB FR FL BL BR.
const CORNER_POS = [[1,1,1],[-1,1,1],[-1,1,-1],[1,1,-1],[1,-1,1],[-1,-1,1],[-1,-1,-1],[1,-1,-1]];
const EDGE_POS = [[1,1,0],[0,1,1],[-1,1,0],[0,1,-1],[1,-1,0],[0,-1,1],[-1,-1,0],[0,-1,-1],[1,0,1],[-1,0,1],[-1,0,-1],[1,0,-1]];
const cornerIdx = new Map(CORNER_POS.map((p, i) => [p.join(','), i]));
const edgeIdx = new Map(EDGE_POS.map((p, i) => [p.join(','), i]));
// Facelet slots of each cubie position, from the net: first entry is the
// U/D facelet of the position, then the other two in cyclic order.
const F = (face, n) => 9 * face + n - 1;
const CORNER_FACELET = [
  [F(0,9), F(1,1), F(2,3)], [F(0,7), F(2,1), F(4,3)],
  [F(0,1), F(4,1), F(5,3)], [F(0,3), F(5,1), F(1,3)],
  [F(3,3), F(2,9), F(1,7)], [F(3,1), F(4,9), F(2,7)],
  [F(3,7), F(5,9), F(4,7)], [F(3,9), F(1,9), F(5,7)],
];
const EDGE_FACELET = [
  [F(0,6), F(1,2)], [F(0,8), F(2,2)], [F(0,4), F(4,2)], [F(0,2), F(5,2)],
  [F(3,6), F(1,8)], [F(3,2), F(2,8)], [F(3,4), F(4,8)], [F(3,8), F(5,8)],
  [F(2,6), F(1,4)], [F(2,4), F(4,6)], [F(5,6), F(4,4)], [F(5,4), F(1,6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
const FACES = 'URFDLB';

// Derive the cubie table of one clockwise face turn from its facelet perm:
// cp[to] = the position the cubie at `to` came from; co[to] = the twist
// added to it; same shape for edges. (Verified against the kit's notation
// spec during development: all six faces match exactly.)
function deriveQuarter(face) {
  const perm = faceletPerm(face);
  const t = FACE_TURN[face];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const p = CORNER_POS[i];
    const p2 = p[t.axis] === t.val ? t.rot(p) : p;
    const to = cornerIdx.get(p2.join(','));
    cp[to] = i;
    co[to] = CORNER_FACELET[to].indexOf(perm[CORNER_FACELET[i][0]]);
  }
  for (let i = 0; i < 12; i++) {
    const p = EDGE_POS[i];
    const p2 = p[t.axis] === t.val ? t.rot(p) : p;
    const to = edgeIdx.get(p2.join(','));
    ep[to] = i;
    eo[to] = EDGE_FACELET[to].indexOf(perm[EDGE_FACELET[i][0]]);
  }
  return { cp, co, ep, eo };
}
function composeMove(a, b) {
  // Apply a, then b.
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const f = b.cp[to];
    cp[to] = a.cp[f];
    co[to] = (a.co[f] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const f = b.ep[to];
    ep[to] = a.ep[f];
    eo[to] = (a.eo[f] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}
const QUARTER = [];
for (let f = 0; f < 6; f++) QUARTER.push(deriveQuarter(f));
// 18 moves: move m = face*3 + power, power 0 quarter, 1 half, 2 counter.
const MCP = [], MCO = [], MEP = [], MEO = [];
for (let f = 0; f < 6; f++) {
  const q = QUARTER[f];
  const h = composeMove(q, q);
  const cc = composeMove(h, q);
  for (const t of [q, h, cc]) { MCP.push(t.cp); MCO.push(t.co); MEP.push(t.ep); MEO.push(t.eo); }
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const FACE_OF = (m) => (m / 3) | 0;
const OPPOSITE = [3, 4, 5, 0, 1, 2]; // U<->D, R<->L, F<->B
// Phase-2 moves: quarter/half turns of U and D, half turns of R L F B.
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ---------------------------------------------------------------- parsing
// Parse a 54-letter facelet string into cubie form. Orientation of a corner
// is the index of its U/D facelet in the position's list; of an edge, 0
// when its first colour sits on the position's first facelet.
function parseCube(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}
function applyMove(st, m) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { const f = MCP[m][to]; cp[to] = st.cp[f]; co[to] = (st.co[f] + MCO[m][to]) % 3; }
  for (let to = 0; to < 12; to++) { const f = MEP[m][to]; ep[to] = st.ep[f]; eo[to] = (st.eo[f] + MEO[m][to]) % 2; }
  return { cp, co, ep, eo };
}
function isSolved(st) {
  for (let i = 0; i < 8; i++) if (st.cp[i] !== i || st.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push(new Array(13).fill(0));
  for (let k = 0; k <= n; k++) BINOM[n][k] = k === 0 || k === n ? 1 : BINOM[n - 1][k - 1] + BINOM[n - 1][k];
}
function encodePerm(p) {
  const n = p.length;
  let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}
function decodePerm(r, n) {
  const rem = [];
  for (let i = 0; i < n; i++) rem.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (r / f) | 0;
    r -= c * f;
    p[i] = rem.splice(c, 1)[0];
  }
  return p;
}
function encodeTwist(co) {
  let v = 0;
  for (let i = 6; i >= 0; i--) v = v * 3 + co[i];
  return v;
}
function decodeTwist(v) {
  const co = new Array(8).fill(0);
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = v % 3; s += co[i]; v = (v / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
function encodeFlip(eo) {
  let v = 0;
  for (let i = 10; i >= 0; i--) v = (v << 1) | eo[i];
  return v;
}
function decodeFlip(v) {
  const eo = new Array(12).fill(0);
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = (v >> i) & 1; s += eo[i]; }
  eo[11] = s % 2;
  return eo;
}
// Slice coordinate: the sorted positions of the four E-slice edge cubies
// (8..11) among the twelve, ranked so the solved set {8,9,10,11} is 0.
function encodeSlice(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  let r = 0;
  for (let i = 0; i < 4; i++) r += BINOM[11 - pos[3 - i]][i + 1];
  return r;
}
function decodeSlice(r) {
  const q = new Array(4);
  for (let i = 3; i >= 0; i--) {
    let qq = i;
    while (BINOM[qq + 1][i + 1] <= r) qq++;
    q[i] = qq;
    r -= BINOM[qq][i + 1];
  }
  return [11 - q[3], 11 - q[2], 11 - q[1], 11 - q[0]];
}
// Position permutation of a move: where a cubie sitting at s ends up.
const POSC = [], POSE = [];
for (let m = 0; m < 18; m++) {
  const pc = new Array(8), pe = new Array(12);
  for (let to = 0; to < 8; to++) pc[MCP[m][to]] = to;
  for (let to = 0; to < 12; to++) pe[MEP[m][to]] = to;
  POSC.push(pc); POSE.push(pe);
}
// Coordinate move tables.
const TW_MOVE = [], FL_MOVE = [], SL_MOVE = [];
for (let m = 0; m < 18; m++) {
  const tw = new Uint16Array(2187), fl = new Uint16Array(2048), sl = new Uint16Array(495);
  for (let v = 0; v < 2187; v++) {
    const co = decodeTwist(v);
    const nc = new Array(8);
    for (let to = 0; to < 8; to++) nc[to] = (co[MCP[m][to]] + MCO[m][to]) % 3;
    tw[v] = encodeTwist(nc);
  }
  for (let v = 0; v < 2048; v++) {
    const eo = decodeFlip(v);
    const ne = new Array(12);
    for (let to = 0; to < 12; to++) ne[to] = (eo[MEP[m][to]] + MEO[m][to]) % 2;
    fl[v] = encodeFlip(ne);
  }
  for (let v = 0; v < 495; v++) {
    const pos = decodeSlice(v);
    const np = pos.map((s) => POSE[m][s]).sort((a, b) => a - b);
    let r = 0;
    for (let i = 0; i < 4; i++) r += BINOM[11 - np[3 - i]][i + 1];
    sl[v] = r;
  }
  TW_MOVE.push(tw); FL_MOVE.push(fl); SL_MOVE.push(sl);
}
const CP_MOVE = [], EP_MOVE = [], SP_MOVE = [];
for (let pm = 0; pm < 10; pm++) {
  const m = P2[pm];
  const cpT = new Uint16Array(40320), epT = new Uint16Array(40320), spT = new Uint8Array(24);
  for (let v = 0; v < 40320; v++) {
    const p = decodePerm(v, 8);
    const np = new Array(8);
    for (let to = 0; to < 8; to++) np[to] = p[MCP[m][to]];
    cpT[v] = encodePerm(np);
    const q = decodePerm(v, 8);
    const nq = new Array(8);
    for (let to = 0; to < 8; to++) nq[to] = q[MEP[m][to]];
    epT[v] = encodePerm(nq);
  }
  for (let v = 0; v < 24; v++) {
    const p = decodePerm(v, 4);
    const np = new Array(4);
    for (let j = 0; j < 4; j++) np[j] = p[MEP[m][8 + j] - 8];
    spT[v] = encodePerm(np);
  }
  CP_MOVE.push(cpT); EP_MOVE.push(epT); SP_MOVE.push(spT);
}
// Pruning tables: BFS distance to solved over COMBINED coordinates.
// Phase 1: (slice, flip) and (slice, twist); phase 2: (slicePerm, cornerPerm)
// and (slicePerm, edgePerm). Combined tables are far tighter than the
// separate ones (a random cube's phase-1 lower bound rises from ~6 to ~9),
// which is what makes the IDA* search affordable at all.
function buildPrune2(moveA, sizeA, moveB, sizeB, nMoves) {
  const dist = new Int8Array(sizeA * sizeB).fill(-1);
  dist[0] = 0;
  const q = [0];
  for (let qi = 0; qi < q.length; qi++) {
    const v = q[qi];
    const a = (v / sizeB) | 0, b = v % sizeB;
    const d = dist[v] + 1;
    for (let m = 0; m < nMoves; m++) {
      const w = moveA[m][a] * sizeB + moveB[m][b];
      if (dist[w] < 0) { dist[w] = d; q.push(w); }
    }
  }
  return dist;
}
const SLFL_PR = buildPrune2(SL_MOVE, 495, FL_MOVE, 2048, 18);
const SLTW_PR = buildPrune2(SL_MOVE, 495, TW_MOVE, 2187, 18);
const SLCP_PR = buildPrune2(SP_MOVE, 24, CP_MOVE, 40320, 10);
const SLEP_PR = buildPrune2(SP_MOVE, 24, EP_MOVE, 40320, 10);

// ---------------------------------------------------------------- search
// Deterministic node budget per cube: the only cutoff, never the clock.
const NODE_BUDGET = 15000000;
let nodes = 0;
let abortSearch = false;
let bestMoves = null;
let bestLen = 30;
let found2 = false;

function solveCube(init) {
  const tw0 = encodeTwist(init.co);
  const fl0 = encodeFlip(init.eo);
  const sl0 = encodeSlice(init.ep);
  const h1 = Math.max(SLFL_PR[sl0 * 2048 + fl0], SLTW_PR[sl0 * 2187 + tw0]);
  nodes = 0; abortSearch = false; bestMoves = null; bestLen = 30;

  // Phase 2 at a fixed depth cap; records the first solution found at that
  // cap and stops (found2), so the caller can deepen one step at a time and
  // the first solution it gets is the shortest for this phase-1 prefix.
  function dfs2(depth, maxDepth, lastFace, cp, ep, sp, path1, path2) {
    nodes++;
    if (nodes > NODE_BUDGET) { abortSearch = true; return; }
    const h = Math.max(SLCP_PR[sp * 40320 + cp], SLEP_PR[sp * 40320 + ep]);
    if (h === 0) {
      const total = path1.length + depth;
      if (total < bestLen) { bestLen = total; bestMoves = path1.concat(path2); }
      found2 = true;
      return;
    }
    if (depth + h > maxDepth || depth >= maxDepth || found2) return;
    for (let pm = 0; pm < 10; pm++) {
      const m = P2[pm];
      const f = FACE_OF(m);
      if (f === lastFace) continue;
      if (lastFace >= 0 && OPPOSITE[f] === lastFace && f < lastFace) continue;
      path2.push(m);
      dfs2(depth + 1, maxDepth, f, CP_MOVE[pm][cp], EP_MOVE[pm][ep], SP_MOVE[pm][sp], path1, path2);
      path2.pop();
      if (abortSearch || found2) return;
    }
  }

  function tryPhase2(path1) {
    const len1 = path1.length;
    const maxD2 = Math.min(18, bestLen - 1 - len1);
    if (maxD2 < 0) return;
    let st = init;
    for (const m of path1) st = applyMove(st, m);
    const cp0 = encodePerm(st.cp);
    const ep0 = encodePerm(st.ep.slice(0, 8));
    const sp0 = encodePerm(st.ep.slice(8, 12).map((x) => x - 8));
    const h2 = Math.max(SLCP_PR[sp0 * 40320 + cp0], SLEP_PR[sp0 * 40320 + ep0]);
    for (let d2 = h2; d2 <= maxD2 && !abortSearch; d2++) {
      found2 = false;
      dfs2(0, d2, -1, cp0, ep0, sp0, path1, []);
      if (found2) break; // shortest completion for this prefix
    }
  }

  function dfs1(depth, maxDepth, lastFace, tw, fl, sl, path) {
    nodes++;
    if (nodes > NODE_BUDGET) { abortSearch = true; return; }
    const h = Math.max(SLFL_PR[sl * 2048 + fl], SLTW_PR[sl * 2187 + tw]);
    if (h === 0) {
      // Only try phase 2 when the G1 node is at exactly this round's depth:
      // a shallower one was already tried in its own round.
      if (depth === maxDepth) tryPhase2(path);
      return;
    }
    if (depth + h > maxDepth || depth >= maxDepth) return;
    for (let m = 0; m < 18; m++) {
      const f = FACE_OF(m);
      if (f === lastFace) continue;
      if (lastFace >= 0 && OPPOSITE[f] === lastFace && f < lastFace) continue;
      path.push(m);
      dfs1(depth + 1, maxDepth, f, TW_MOVE[m][tw], FL_MOVE[m][fl], SL_MOVE[m][sl], path);
      path.pop();
      if (abortSearch) return;
    }
  }

  for (let d1 = h1; d1 <= 12 && !abortSearch; d1++) {
    dfs1(0, d1, -1, tw0, fl0, sl0, []);
    if (bestLen <= d1 + 1) break;
  }
  return bestMoves;
}

// ---------------------------------------------------------------- main
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const init = parseCube(facelets);
  let moves = [];
  if (init) {
    const found = solveCube(init);
    if (found) {
      let st = init;
      for (const m of found) st = applyMove(st, m);
      if (isSolved(st)) moves = found;
    }
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
