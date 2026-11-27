import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

// ════════════════════════════════ pista.js (FPista) ════════════════════════════════
// FPista — "Pista Collina Rossa": a fictional private test circuit in the Emilian hills, at golden hour (original design).
// World frame: SI metres, +X = east, +Y = up, −Z = north. Heading 0 faces −Z, + = CCW (left) seen from above.
// Core (layout, profile, ground/wall/progress) is pure JS (no THREE) so physics & node tests can use it.
export const FPista = (() => {
  'use strict';
  const DEG = Math.PI / 180;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
  const smoother = (t) => { t = clamp(t, 0, 1); return t * t * t * (t * (t * 6 - 15) + 10); };
  function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function hash2(ix, iz) { let h = Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16; return (h >>> 0) / 4294967296; }
  function vnoise(x, z) { // value noise, C1, ~[0,1]
    const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
    const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
    const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
    return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
  }
  function fbm(x, z, oct) { let s = 0, a = 0.5, f = 1; for (let i = 0; i < oct; i++) { s += a * vnoise(x * f, z * f); f *= 2.03; a *= 0.5; } return s; }

  // ───────────────────────── layout (turtle: straights + clothoid-eased arcs; figure-8 with one 90° crossing) ─────────────────────────
  // Map frame for design: X east, Y north, phi CCW from east. + arc angle = left turn.
  const LAYOUT = {
    phiC: 45, Lt: 22, rot: 70, target: 3067, // lap length: 3,067 m
    loopA: [['S', 130], ['A', 280, -30], ['S', 170], ['A', 110, 75], ['S', 100], ['A', 55, 90], ['S', 600], ['A', 30, 110], ['S', 170], ['A', 60, -45], ['A', 60, 70], ['S', 140]],
    closeA: [4, 6],
    loopB: [['S', 120], ['A', 200, 20], ['S', 300], ['A', 35, -150], ['S', 180], ['A', 90, 40], ['A', 65, -80], ['S', 140], ['A', 120, -100], ['S', 120]],
    closeB: [2, 4],
    mainStraight: 6, // index in loopA
  };
  // track identity (fictional) and corner names (Italian countryside vocabulary: farm, water, trees), in lap order from the grid
  const TRACK = { name: 'Pista Collina Rossa', location: 'Emilia \u00b7 Italia' };
  const CORNER_NAMES = ['Tornante del Pozzo', 'Curva della Villa', 'Esse delle Vigne', 'Il Ponte (sotto)', 'Curva del Mulino', 'Tornante del Fosso',
    'Curva del Fienile', 'Esse della Cascina', 'Curvone dei Pioppi', 'Il Ponte (sopra)', 'Curva dei Cipressi', 'Curva dell\u2019Olmo', 'Curva del Traguardo'];

  function turtle(prims, phi0, Lt) {
    const segs = [], primS = [];
    let acc = 0;
    for (const p of prims) {
      primS.push(acc);
      if (p[0] === 'S') { segs.push({ L: Math.max(0, p[1]), k0: 0, k1: 0 }); acc += Math.max(0, p[1]); } else {
        const k = Math.sign(p[2]) / p[1], A = Math.abs(p[2]) * DEG, R = p[1];
        const lt = Math.min(Lt, A * R * 0.45), Lc = A * R - lt;
        segs.push({ L: lt, k0: 0, k1: k }, { L: Lc, k0: k, k1: k }, { L: lt, k0: k, k1: 0 });
        acc += lt * 2 + Lc;
      }
    }
    primS.push(acc);
    const out = { X: [], Y: [], K: [], x: 0, y: 0, phi: phi0, s: 0, primS };
    let x = 0, y = 0, phi = phi0, s = 0; const ds = 0.25;
    for (const g of segs) {
      const n = Math.max(1, Math.round(g.L / ds)); const h = g.L / n;
      for (let i = 0; i < n; i++) {
        const k = g.k0 + (g.k1 - g.k0) * (i + 0.5) / n;
        const pm = phi + k * h / 2; x += Math.cos(pm) * h; y += Math.sin(pm) * h; phi += k * h; s += h;
        out.X.push(x); out.Y.push(y); out.K.push(k);
      }
    }
    out.x = x; out.y = y; out.phi = phi; out.s = s;
    return out;
  }
  function closeLoop(prims, phi0, ia, ib, Lt) {
    prims = prims.map((p) => p.slice());
    const hdg = (idx) => turtle(prims.slice(0, idx), phi0, Lt).phi;
    for (let it = 0; it < 5; it++) {
      const r = turtle(prims, phi0, Lt); const ex = -r.x, ey = -r.y;
      if (Math.hypot(ex, ey) < 1e-7) break;
      const a = hdg(ia), b = hdg(ib);
      const ux = Math.cos(a), uy = Math.sin(a), vx = Math.cos(b), vy = Math.sin(b), det = ux * vy - uy * vx;
      prims[ia] = ['S', prims[ia][1] + (ex * vy - ey * vx) / det];
      prims[ib] = ['S', prims[ib][1] + (ux * ey - uy * ex) / det];
    }
    return prims;
  }

  // ───────────────────────── terrain (analytic, shared by physics and meshes) ─────────────────────────
  function T0(x, z) {
    let h = 0.85 * Math.sin(x * 0.0023 + 0.7) * Math.sin(z * 0.0019 + 1.9) + 0.45 * Math.sin((x - z) * 0.0041 + 0.3) + 0.22 * Math.sin(x * 0.011 + z * 0.007 + 2.0);
    const r = Math.sqrt(x * x + z * z);
    if (r > 520) { const a = smooth(520, 1700, r); h += a * (7.5 * (fbm(x * 0.0017 + 11.3, z * 0.0017 - 4.1, 3) - 0.45) + 3.0 * Math.sin(x * 0.0009 - 1.1)); }
    return h;
  }

  // ───────────────────────── core build ─────────────────────────
  function buildCore() {
    const A = closeLoop(LAYOUT.loopA, LAYOUT.phiC * DEG, LAYOUT.closeA[0], LAYOUT.closeA[1], LAYOUT.Lt);
    const phiB = LAYOUT.phiC * DEG + A.reduce((a, p) => a + (p[0] === 'A' ? p[2] * DEG : 0), 0);
    const B = closeLoop(LAYOUT.loopB, phiB, LAYOUT.closeB[0], LAYOUT.closeB[1], LAYOUT.Lt);
    const ra = turtle(A, LAYOUT.phiC * DEG, LAYOUT.Lt), rb = turtle(B, phiB, LAYOUT.Lt);
    const rawL = ra.s + rb.s, k = LAYOUT.target / rawL;
    const RX = ra.X.concat(rb.X), RY = ra.Y.concat(rb.Y), RK = ra.K.concat(rb.K);
    const nr = RX.length; // raw samples, spacing 0.25*k (approx; turtle steps vary slightly)
    // raw cumulative s
    const RS = new Float64Array(nr); { let s = 0, px = 0, py = 0; for (let i = 0; i < nr; i++) { s += Math.hypot(RX[i] - px, RY[i] - py); RS[i] = s; px = RX[i]; py = RY[i]; } }
    const rawLen = RS[nr - 1];
    // rotation + map→world (x = X', z = −Y') + scale
    const cr = Math.cos(LAYOUT.rot * DEG), sr = Math.sin(LAYOUT.rot * DEG);
    const wx = (X, Y) => (X * cr - Y * sr) * k, wz = (X, Y) => -(X * sr + Y * cr) * k;
    let minx = 1e9, maxx = -1e9, minz = 1e9, maxz = -1e9;
    for (let i = 0; i < nr; i++) { const x = wx(RX[i], RY[i]), z = wz(RX[i], RY[i]); if (x < minx) minx = x; if (x > maxx) maxx = x; if (z < minz) minz = z; if (z > maxz) maxz = z; }
    const cx = (minx + maxx) / 2, cz = (minz + maxz) / 2;
    const L = rawLen * k;
    // start/finish line: 64% along the main straight
    const msRaw0 = ra.primS[LAYOUT.mainStraight], msRaw1 = ra.primS[LAYOUT.mainStraight + 1];
    const sScale = rawLen / rawL; // turtle s vs measured s (≈1)
    const sMS0raw = msRaw0 * sScale * k, sMS1raw = msRaw1 * sScale * k;
    const sLineRaw = sMS0raw + 0.64 * (sMS1raw - sMS0raw);
    // uniform resample, s = 0 at the line
    const N = Math.round(L); const ds = L / N;
    const X = new Float64Array(N), Z = new Float64Array(N), KR = new Float64Array(N);
    { let j = 0; for (let i = 0; i < N; i++) {
      let sr0 = (sLineRaw + i * ds) % L; const sq = sr0 / k; // raw s
      if (sq < RS[j]) j = 0; while (j < nr - 1 && RS[j + 1] < sq) j++;
      let x0, y0, s0, x1, y1, s1;
      if (sq <= RS[0]) { x0 = 0; y0 = 0; s0 = 0; x1 = RX[0]; y1 = RY[0]; s1 = RS[0]; } else { x0 = RX[j]; y0 = RY[j]; s0 = RS[j]; x1 = RX[j + 1]; y1 = RY[j + 1]; s1 = RS[j + 1]; }
      const t = s1 > s0 ? clamp((sq - s0) / (s1 - s0), 0, 1) : 0; const Xm = lerp(x0, x1, t), Ym = lerp(y0, y1, t);
      X[i] = wx(Xm, Ym) - cx; Z[i] = wz(Xm, Ym) - cz; KR[i] = RK[Math.min(nr - 1, j + 1)] / k;
    } }
    const wrapS = (s) => ((s % L) + L) % L;
    const sDist = (a, b) => { const d = Math.abs(wrapS(a) - wrapS(b)); return Math.min(d, L - d); };
    const sU = wrapS(0 - sLineRaw); // upper branch through the crossing (loop A start)
    const sD = wrapS(ra.s * sScale * k - sLineRaw); // lower branch (loop A end)
    const sMS0 = wrapS(sMS0raw - sLineRaw), sMS1 = wrapS(sMS1raw - sLineRaw);
    const crossX = wx(0, 0) - cx, crossZ = wz(0, 0) - cz;
    // tangents
    const TX = new Float64Array(N), TZ = new Float64Array(N);
    for (let i = 0; i < N; i++) { const a = (i + N - 1) % N, b = (i + 1) % N; const dx = X[b] - X[a], dz = Z[b] - Z[a], l = Math.hypot(dx, dz) || 1; TX[i] = dx / l; TZ[i] = dz / l; }
    // circular gaussian smoothing helper
    const gsmooth = (src, sigma) => { const r = Math.ceil(sigma * 3 / ds), w = []; let ws = 0; for (let o = -r; o <= r; o++) { const v = Math.exp(-0.5 * (o * ds / sigma) ** 2); w.push(v); ws += v; } const out = new Float64Array(N); for (let i = 0; i < N; i++) { let a = 0; for (let o = -r; o <= r; o++) a += src[(i + o + N) % N] * w[o + r]; out[i] = a / ws; } return out; };
    const KS = gsmooth(KR, 9);
    const plateau = (a, flat, ramp) => (a <= flat ? 1 : a >= flat + ramp ? 0 : 1 - smoother((a - flat) / ramp));
    // elevation
    const T0c = new Float64Array(N); for (let i = 0; i < N; i++) T0c[i] = T0(X[i], Z[i]);
    const E = gsmooth(T0c, 45);
    const BR_H = 6.15, BR_DIP = 0.95, SPAN = 16, BR_FLAT = 30, BR_RAMP = 185;
    for (let i = 0; i < N; i++) { const s = i * ds; E[i] += BR_H * plateau(sDist(s, sU), BR_FLAT, BR_RAMP) - BR_DIP * plateau(sDist(s, sD), 34, 95); }
    // equalise the base under the crossing so the deck sits exactly BR_H + BR_DIP above the lower road
    { const iu = Math.round(sU / ds) % N, id = Math.round(sD / ds) % N; const base = (E[iu] - BR_H + E[id] + BR_DIP) / 2; const du = base - (E[iu] - BR_H), dd = base - (E[id] + BR_DIP);
      for (let i = 0; i < N; i++) { const s = i * ds; E[i] += du * plateau(sDist(s, sU), 60, 200) + dd * plateau(sDist(s, sD), 60, 200); } }
    // bank (cross slope, + = right side higher), zero near the crossing
    const BANK = new Float64Array(N);
    for (let i = 0; i < N; i++) { const s = i * ds; BANK[i] = clamp(1.35 * KS[i], -0.042, 0.042) * (1 - plateau(sDist(s, sU), 45, 60)) * (1 - plateau(sDist(s, sD), 45, 60)); }
    // crown (camber for drainage): parabolic, 1.5 % crossfall at the edges on straights; fades out where the road is banked
    // (one-way cross slope) and on the bridge deck (flat slab). h_crown(d) = −CR·min(d², hw²)/hw
    const CROWN = 0.0075, CR = new Float64Array(N);
    for (let i = 0; i < N; i++) { const s = i * ds; CR[i] = CROWN * (1 - smooth(0.006, 0.03, Math.abs(BANK[i]))) * (1 - plateau(sDist(s, sU), 45, 60)); }
    // width: 14 m on the main straight, 12 m elsewhere
    const HW = new Float64Array(N);
    const inMS = (s) => { const a = wrapS(s - sMS0), len = wrapS(sMS1 - sMS0); return a <= len ? 0 : Math.min(a - len, L - a); }; // distance outside the main straight interval
    for (let i = 0; i < N; i++) HW[i] = 6 + 1.0 * plateau(inMS(i * ds), 0, 70);
    // ── corners (from smoothed curvature)
    const corners = [];
    { const TH = 1 / 420; let i0 = -1;
      // find a start index on a straight
      let st = 0; while (Math.abs(KS[st]) > TH) st++;
      for (let q = 0; q <= N; q++) {
        const i = (st + q) % N; const on = Math.abs(KS[i]) > TH && q < N;
        if (on && i0 < 0) i0 = q; if (!on && i0 >= 0) {
          let pk = 0, pi = 0; for (let r = i0; r < q; r++) { const v = Math.abs(KS[(st + r) % N]); if (v > pk) { pk = v; pi = r; } }
          const sgn = Math.sign(KS[(st + pi) % N]);
          let a = pi, b = pi; while (a > i0 && Math.abs(KS[(st + a) % N]) > pk * 0.5) a--; while (b < q - 1 && Math.abs(KS[(st + b) % N]) > pk * 0.5) b++;
          let turn = 0; for (let r = i0; r < q; r++) turn += KS[(st + r) % N] * ds;
          if (pk > 1 / 330) corners.push({ sIn: wrapS((st + i0) * ds), sApex: wrapS((st + pi) * ds), sOut: wrapS((st + q) * ds), sK0: wrapS((st + a) * ds), sK1: wrapS((st + b) * ds), peak: pk, radius: 1 / pk, dir: sgn > 0 ? 'L' : 'R', angle: Math.abs(turn) / DEG });
          i0 = -1;
        }
      }
      corners.sort((p, q2) => p.sApex - q2.sApex);
    }
    // ── per-sample kerb widths, gravel, barrier offsets
    const KL = new Float64Array(N), KRb = new Float64Array(N), GL = new Float64Array(N), GR = new Float64Array(N), TYL = new Float64Array(N), TYR = new Float64Array(N);
    const addRange = (arr, sa, sb, val, taper) => { const len = wrapS(sb - sa); for (let o = -taper; o <= len + taper; o += ds) { const i = Math.round(wrapS(sa + o) / ds) % N; const w = o < 0 ? 1 + o / taper : o > len ? 1 - (o - len) / taper : 1; arr[i] = Math.max(arr[i], val * clamp(w, 0, 1)); } };
    const KW = 1.25;
    for (const c of corners) {
      const inside = c.dir === 'L' ? KL : KRb, outside = c.dir === 'L' ? KRb : KL;
      const nearX = sDist(c.sApex, sU) < 70 || sDist(c.sApex, sD) < 70; if (nearX || c.radius > 210) continue;
      const half = clamp(0.35 * wrapS(c.sK1 - c.sK0), 8, 30);
      addRange(inside, c.sApex - half, c.sApex + half, 1, 2.5);
      const exitA = c.sApex + 0.55 * wrapS(c.sK1 - c.sApex);
      addRange(outside, exitA, Math.min(exitA + 48, c.sK1 + 22), 1, 3);
      if (c.peak > 1 / 45) addRange(outside, c.sIn - 22, c.sIn + 6, 1, 3);
      if (c.peak > 1 / 135) { const g = outside === KL ? GL : GR; addRange(g, c.sIn - 12, c.sOut + 36, clamp(12 + (c.peak - 1 / 135) * 900, 12, 22), 14); }
      if (c.radius < 40) addRange(outside === KL ? TYL : TYR, c.sIn - 30, c.sOut + 20, 1, 0.5); // tyre walls only at the slow hairpins
    }
    // clearance to other parts of the circuit (per side) → caps for gravel/barriers
    const CLL = new Float64Array(N).fill(200), CLR = new Float64Array(N).fill(200);
    { const cell = 40, gx0 = -900, gz0 = -900, gn = 45, buckets = new Map();
      for (let i = 0; i < N; i += 2) { const key = Math.floor((X[i] - gx0) / cell) + Math.floor((Z[i] - gz0) / cell) * gn; if (!buckets.has(key)) buckets.set(key, []); buckets.get(key).push(i); }
      for (let i = 0; i < N; i++) {
        const bx = Math.floor((X[i] - gx0) / cell), bz = Math.floor((Z[i] - gz0) / cell);
        for (let oz = -3; oz <= 3; oz++) for (let ox = -3; ox <= 3; ox++) { const list = buckets.get(bx + ox + (bz + oz) * gn); if (!list) continue;
          const nearXi = sDist(i * ds, sU) < 130 ? 1 : sDist(i * ds, sD) < 130 ? 2 : 0;
          for (const j of list) { if (sDist(i * ds, j * ds) < 90) continue;
            if (nearXi && ((nearXi === 1 && sDist(j * ds, sD) < 130) || (nearXi === 2 && sDist(j * ds, sU) < 130))) continue; // the crossing itself is handled explicitly
            const dx = X[j] - X[i], dz = Z[j] - Z[i]; const lon = dx * TX[i] + dz * TZ[i]; if (Math.abs(lon) > 14) continue; const lat = -dx * TZ[i] + dz * TX[i]; // N = (−tz, tx)
            if (lat > 0) CLR[i] = Math.min(CLR[i], lat); else CLL[i] = Math.min(CLL[i], -lat); } }
      }
    }
    const minFilter = (src, rad) => { const out = new Float64Array(N); const r = Math.round(rad / ds); for (let i = 0; i < N; i++) { let m = 1e9; for (let o = -r; o <= r; o++) m = Math.min(m, src[(i + o + N) % N]); out[i] = m; } return out; };
    const cL = minFilter(CLL, 25), cR = minFilter(CLR, 25);
    // pit lane (left side of the main straight, towards the infield)
    const PIT_W = 13.5; // paved pit-lane width beyond the pit wall gap
    const sPit0 = wrapS(sMS0 + 95), sPit1 = wrapS(sMS0 + 0.64 * wrapS(sMS1 - sMS0) + 55), PIT_TAPER = 70;
    const PIT = new Float64Array(N);
    { const len = wrapS(sPit1 - sPit0); for (let o = -PIT_TAPER; o <= len + PIT_TAPER; o += ds) { const i = Math.round(wrapS(sPit0 + o) / ds) % N; const w = o < 0 ? 1 + o / PIT_TAPER : o > len ? 1 - (o - len) / PIT_TAPER : 1; PIT[i] = Math.max(PIT[i], PIT_W * smoother(clamp(w, 0, 1))); } }
    const inPit = (s) => { const a = wrapS(s - sPit0); return a <= wrapS(sPit1 - sPit0); };
    // embankment weight for the upper branch; layer id
    const EMB = new Float64Array(N), LAYER = new Uint8Array(N);
    const ZONE = BR_FLAT + BR_RAMP + 25;
    for (let i = 0; i < N; i++) { const a = sDist(i * ds, sU); EMB[i] = plateau(a, BR_FLAT + 40, BR_RAMP - 40); LAYER[i] = a < ZONE ? 1 : 0; }
    // barriers (offset from centreline, 0 = none) and type 1 armco, 2 armco+tyres, 3 concrete (pit wall/parapet)
    const BL = new Float64Array(N), BRr = new Float64Array(N), BTL = new Uint8Array(N), BTR = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      const s = i * ds, hw = HW[i];
      let l = hw + 11, r = hw + 11; let tl = 1, tr = 1;
      if (GL[i] > 0) { l = Math.max(l, hw + KW + 2.5 + GL[i] + 3.5); if (TYL[i] > 0.5) tl = 2; }
      if (GR[i] > 0) { r = Math.max(r, hw + KW + 2.5 + GR[i] + 3.5); if (TYR[i] > 0.5) tr = 2; }
      l = Math.min(l, cL[i] * 0.5 - 1.8); r = Math.min(r, cR[i] * 0.5 - 1.8);
      // crossing: embankment top & underpass
      const au = sDist(s, sU), ad = sDist(s, sD);
      if (au < BR_FLAT + BR_RAMP) { const e = EMB[i]; const deck = hw + 1.25, top = hw + 3.3; const v = au < SPAN ? deck : lerp(deck, top, smooth(SPAN, SPAN + 22, au)); l = lerp(l, v, Math.max(e, au < SPAN + 30 ? 1 : 0)); r = lerp(r, v, Math.max(e, au < SPAN + 30 ? 1 : 0)); if (au < SPAN) { tl = 3; tr = 3; } }
      if (ad < 75) { l = Math.min(l, hw + 4.2); r = Math.min(r, hw + 4.2); }
      if (inPit(s)) { l = hw + 1.35; tl = 3; } else if (PIT[i] > 0.5) { l = 0; }
      BL[i] = l; BRr[i] = r; BTL[i] = tl; BTR[i] = tr;
    }
    // smooth barrier offsets (keep minima)
    const smB = (arr) => { const m = minFilter(arr.map((v) => (v === 0 ? 1e9 : v)), 6); const g = gsmooth(m.map((v) => (v > 1e8 ? 0 : v)), 5); for (let i = 0; i < N; i++) if (arr[i] !== 0) arr[i] = Math.min(arr[i], g[i] > 0 ? g[i] : arr[i]); };
    smB(BL); smB(BRr);
    // gravel capped by barriers
    for (let i = 0; i < N; i++) { if (GL[i] > 0) GL[i] = Math.max(0, Math.min(GL[i], BL[i] - HW[i] - KW - 2.5 - 2.5)); if (GR[i] > 0) GR[i] = Math.max(0, Math.min(GR[i], BRr[i] - HW[i] - KW - 2.5 - 2.5)); }

    // ── lateral profile (height & surface) for sample-interpolated params
    const P = { h: 0, surf: 0, grip: 1, dhdd: 0 }; // surf ids: 0 asphalt, 1 kerb, 2 grass, 3 gravel, 4 concrete
    const SURF = ['asphalt', 'kerb', 'grass', 'gravel', 'concrete'];
    const GRIP = [1.0, 0.9, 0.55, 0.42, 0.92];
    function sampleIdx(s) { s = wrapS(s); const f = s / ds; let i = Math.floor(f); const t = f - i; i %= N; return [i, (i + 1) % N, t]; }
    // profile at (s, d) with world pos (x,z) for terrain blending. out = P
    function profile(i0, i1, t, s, d, x, z, out) {
      const e = lerp(E[i0], E[i1], t), bank = lerp(BANK[i0], BANK[i1], t), hw = lerp(HW[i0], HW[i1], t), cr = lerp(CR[i0], CR[i1], t);
      const ad = d < 0 ? -d : d, left = d < 0, sg = left ? -1 : 1;
      out.w = 1;
      if (ad <= hw) { out.h = e + bank * d - cr * d * d / hw; out.surf = 0; return out; }
      const ce = -cr * hw; // crown drop at the edge (constant beyond it)
      const kw = (left ? lerp(KL[i0], KL[i1], t) : lerp(KRb[i0], KRb[i1], t)) * KW;
      const pit = left ? lerp(PIT[i0], PIT[i1], t) : 0;
      let u0, base;
      if (pit > 0.02) { // pit lane / blend area: flat continuation of the road edge
        const pe = e - bank * hw + ce; u0 = hw + Math.max(0.35, pit);
        if (ad <= u0) { out.h = pe; out.surf = 0; return out; }
        base = pe;
      } else {
        const kt = kw > 0 ? 0.05 * Math.min(1, kw / KW * 1.5) : 0;
        if (ad <= hw + kw) { // raised kerb (rounded rise + fine rumble ribs)
          const u = ad - hw, un = u / kw;
          out.h = e + bank * d + ce + kt * (1 - (1 - un) * (1 - un)) + 0.004 * kt * 20 * smooth(0, 0.3, u) * (0.5 + 0.5 * Math.cos(s * Math.PI * 4)); out.surf = 1; return out;
        }
        u0 = hw + Math.max(0.35, kw);
        if (ad <= u0) { out.h = e + bank * d + ce + kt; out.surf = 0; return out; }
        base = e + bank * sg * u0 + kt + ce;
      }
      // grass verge → blends to terrain
      const emb = lerp(EMB[i0], EMB[i1], t);
      const v = ad - u0;
      const fw = lerp(9.5, 3.4, emb);
      const lip = 0.04 * smooth(0, 0.25, v);
      let h = base - lip - 0.012 * Math.min(v, fw);
      out.w = 1;
      if (v > fw) { const hf = base - 0.04 - 0.012 * fw; const tt = T0(x, z); const dl = tt - hf; const Lb = Math.max(16, 1.7 * Math.abs(dl) / 0.46); h = hf + dl * smooth(0, Lb, v - fw); out.w = 1 - smooth(0.55 * Lb, Lb, v - fw); }
      out.surf = 2;
      const g = left ? lerp(GL[i0], GL[i1], t) : lerp(GR[i0], GR[i1], t);
      if (g > 0.3) { const q = v - 2.5; const m = smooth(-0.6, 0.6, q) * (1 - smooth(g - 0.6, g + 0.6, q)); h -= 0.08 * m; if (m > 0.5) out.surf = 3; }
      out.h = h; return out;
    }
    // lateral start of grass (for meshes) at sample-interpolated params
    function grassStart(i0, i1, t, left) {
      const hw = lerp(HW[i0], HW[i1], t);
      const pit = left ? lerp(PIT[i0], PIT[i1], t) : 0;
      if (pit > 0.02) return hw + Math.max(0.35, pit);
      const kw = (left ? lerp(KL[i0], KL[i1], t) : lerp(KRb[i0], KRb[i1], t)) * KW;
      return hw + Math.max(0.35, kw);
    }
    // ── spatial grids over centreline segments (segment i: sample i → i+1)
    const G = { x0: -1e9, z0: 0, cell: 12, nx: 0, nz: 0 };
    { let a = 1e9, b = -1e9, c = 1e9, d2 = -1e9; for (let i = 0; i < N; i++) { a = Math.min(a, X[i]); b = Math.max(b, X[i]); c = Math.min(c, Z[i]); d2 = Math.max(d2, Z[i]); }
      G.x0 = a - 80; G.z0 = c - 80; G.nx = Math.ceil((b - a + 160) / G.cell); G.nz = Math.ceil((d2 - c + 160) / G.cell); }
    function buildGrid(pad) {
      const counts = new Int32Array(G.nx * G.nz + 1);
      const each = (i, fn) => { const j = (i + 1) % N; const x0 = Math.min(X[i], X[j]) - pad, x1 = Math.max(X[i], X[j]) + pad, z0 = Math.min(Z[i], Z[j]) - pad, z1 = Math.max(Z[i], Z[j]) + pad;
        const cx0 = clamp(Math.floor((x0 - G.x0) / G.cell), 0, G.nx - 1), cx1 = clamp(Math.floor((x1 - G.x0) / G.cell), 0, G.nx - 1), cz0 = clamp(Math.floor((z0 - G.z0) / G.cell), 0, G.nz - 1), cz1 = clamp(Math.floor((z1 - G.z0) / G.cell), 0, G.nz - 1);
        for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) fn(cx + cz * G.nx); };
      for (let i = 0; i < N; i++) each(i, (c) => counts[c + 1]++);
      for (let c = 0; c < G.nx * G.nz; c++) counts[c + 1] += counts[c];
      const items = new Int32Array(counts[G.nx * G.nz]); const fill = counts.slice();
      for (let i = 0; i < N; i++) each(i, (c) => { items[fill[c]++] = i; });
      return { off: counts, items };
    }
    const gridNear = buildGrid(16), gridFar = buildGrid(52);
    // nearest segment per layer; result arrays
    const NS = { i: [-1, -1], t: [0, 0], d: [0, 0], dist: [1e9, 1e9] };
    function nearest(x, z, grid, pad) {
      NS.i[0] = NS.i[1] = -1; NS.dist[0] = NS.dist[1] = pad;
      const cx = Math.floor((x - G.x0) / G.cell), cz = Math.floor((z - G.z0) / G.cell);
      if (cx < 0 || cz < 0 || cx >= G.nx || cz >= G.nz) return 0;
      const c = cx + cz * G.nx, a = grid.off[c], b = grid.off[c + 1], it = grid.items; let found = 0;
      for (let q = a; q < b; q++) {
        const i = it[q], j = i + 1 === N ? 0 : i + 1;
        const ax = X[i], az = Z[i], dx = X[j] - ax, dz = Z[j] - az, l2 = dx * dx + dz * dz;
        let t = ((x - ax) * dx + (z - az) * dz) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = ax + dx * t - x, pz = az + dz * t - z, dist = Math.sqrt(px * px + pz * pz);
        const ly = LAYER[i];
        if (dist < NS.dist[ly]) {
          if ((t >= 1 && LAYER[j] !== ly) || (t <= 0 && LAYER[i === 0 ? N - 1 : i - 1] !== ly)) continue; // clamped to a layer-boundary vertex: not a real foot point
          NS.dist[ly] = dist; NS.i[ly] = i; NS.t[ly] = t; found = 1;
        }
      }
      return found;
    }
    // signed lateral: + = right of travel. Right normal N = (−tz, tx). d = (p−a)·N
    function lateral(x, z, i, t) { const j = (i + 1) % N; const ax = lerp(X[i], X[j], t), az = lerp(Z[i], Z[j], t); const tx = X[j] - X[i], tz = Z[j] - Z[i], l = Math.hypot(tx, tz); return ((x - ax) * (-tz) + (z - az) * tx) / l; }
    // surface for one layer at a found nearest segment; returns false if none (deck edge / open air)
    const PR = { h: 0, surf: 0, grip: 1, w: 1 };
    const RES = [{ h: 0, surf: 2, nx: 0, ny: 1, nz: 0, s: 0, d: 0, ok: false }, { h: 0, surf: 2, nx: 0, ny: 1, nz: 0, s: 0, d: 0, ok: false }];
    const DECK_HALF = 6 + 1.6;
    function evalLayer(ly, x, z, r) {
      const i = NS.i[ly], t = NS.t[ly]; r.ok = false; if (i < 0) return r;
      const j = (i + 1) % N, s = (i + t) * ds, d = lateral(x, z, i, t);
      r.s = wrapS(s); r.d = d;
      const tx = X[j] - X[i], tz = Z[j] - Z[i], tl = Math.hypot(tx, tz), ux = tx / tl, uz = tz / tl;
      r.deck = false; r.w = 1; r.emb = lerp(EMB[i], EMB[j], t);
      if (ly === 1 && sDist(s, sU) < SPAN) { // deck
        if (Math.abs(d) > DECK_HALF) return r;
        r.deck = true;
        const e = lerp(E[i], E[j], t); r.h = e; r.surf = Math.abs(d) > 6.35 ? 4 : 0;
        const dhds = (E[j] - E[i]) / tl; r.nx = -ux * dhds; r.nz = -uz * dhds; r.ny = 1; const n = Math.hypot(r.nx, 1, r.nz); r.nx /= n; r.ny = 1 / n; r.nz /= n; r.ok = true; return r;
      }
      profile(i, j, t, s, d, x, z, PR);
      r.h = PR.h; r.surf = PR.surf; r.w = PR.w; r.ok = true;
      // gradient: along-track from sample slope, lateral by finite difference of the profile
      const eps = 0.06; const h2 = profile(i, j, t, s, d + eps, x - tz / tl * eps, z + tx / tl * eps, { h: 0 }).h; // x,z shifted along +N
      const dhdd = (h2 - PR.h) / eps;
      const hwq = lerp(HW[i], HW[j], t), c2 = -Math.min(d * d, hwq * hwq) / hwq;
      const dhds = (lerp(E[j], E[(j + 1) % N], t) - lerp(E[i], E[j], t)) / ds + (lerp(BANK[j], BANK[(j + 1) % N], t) - lerp(BANK[i], BANK[j], t)) / ds * d + (lerp(CR[j], CR[(j + 1) % N], t) - lerp(CR[i], CR[j], t)) / ds * c2;
      const Nx = -uz, Nz = ux; // right normal
      const gx = ux * dhds + Nx * dhdd, gz = uz * dhds + Nz * dhdd;
      const n = Math.sqrt(gx * gx + 1 + gz * gz); r.nx = -gx / n; r.ny = 1 / n; r.nz = -gz / n;
      return r;
    }
    const OUT = { y: 0, nx: 0, ny: 1, nz: 0, grip: 1, surface: 'asphalt', s: 0, d: 0, layer: 0 };
    const TA = { ok: true, h: 0, nx: 0, ny: 1, nz: 0, surf: 2, s: 0, d: 0, deck: false, w: 1 }, TOUT = { y: 0, nx: 0, ny: 1, nz: 0 };
    function terrainOnly(x, z, out) { const h = T0(x, z), e = 0.5; const hx = T0(x + e, z) - h, hz = T0(x, z + e) - h; const n = Math.hypot(hx / e, 1, hz / e); out.y = h; out.nx = -hx / e / n; out.ny = 1 / n; out.nz = -hz / e / n; out.grip = GRIP[2]; out.surface = 'grass'; out.layer = -1; out.s = -1; out.d = 1e9; return out; }
    // Combine the two layers. Layer 1 (the bridge branch) is either the deck (open underneath: choose by the query height)
    // or an embankment (solid: union with the layer-0 ground, faded out at its toe so cuts/verges of layer 0 survive).
    // Below a surface that is > 0.5 m above the query point (abutment faces), the lower surface is returned.
    function ground(x, y, z, out) {
      out = out || OUT;
      if (!Number.isFinite(x) || !Number.isFinite(z)) return terrainOnly(0, 0, out);
      const dxC = x - crossX, dzC = z - crossZ, nearCross = dxC * dxC + dzC * dzC < 90000;
      if (nearCross || !nearest(x, z, gridNear, 16) || (NS.i[0] < 0 && NS.i[1] < 0)) { if (!nearest(x, z, gridFar, 52)) return terrainOnly(x, z, out); }
      let a = evalLayer(0, x, z, RES[0]); const b = evalLayer(1, x, z, RES[1]);
      // Only the bridge branch is near. On its embankment (EMB→1) the raised profile is a union over the terrain; away from the
      // ramps (EMB→0, e.g. where the same road re-enters layer 0) its own profile is used as is — a smooth blend between the two.
      if (!a.ok && b.ok && !b.deck && b.emb < 1) {
        const T = terrainOnly(x, z, TOUT).y, hU = T + Math.max(0, b.h - T) * b.w, eb = b.emb;
        const wb = b.h > T ? lerp(1, b.w, eb) : 1 - eb;
        out.y = lerp(b.h, hU, eb);
        let nx = lerp(TOUT.nx, b.nx, wb), ny = lerp(TOUT.ny, b.ny, wb), nz = lerp(TOUT.nz, b.nz, wb); const l = Math.hypot(nx, ny, nz); out.nx = nx / l; out.ny = ny / l; out.nz = nz / l;
        const pk = wb >= 0.5 ? b : null; out.surface = pk ? SURF[b.surf] : 'grass'; out.grip = pk ? GRIP[b.surf] : GRIP[2]; out.s = pk ? b.s : -1; out.d = pk ? b.d : 1e9; out.layer = pk ? 1 : -1;
        return out;
      }
      if (!a.ok && b.ok && !b.deck) { terrainOnly(x, z, out); a = TA; a.ok = true; a.h = out.y; a.nx = out.nx; a.ny = out.ny; a.nz = out.nz; a.surf = 2; a.s = -1e6; a.d = 1e9; a.deck = false; }
      const lim = (y === undefined || y === null || !(y === y)) ? 1e9 : y + 0.5;
      let pick = null, h = 0, wmix = 0;
      if (a.ok && b.ok) {
        if (sDist(a.s, b.s) < 60) { pick = NS.dist[0] <= NS.dist[1] ? a : b; h = pick.h; }
        else if (b.deck) { pick = (b.h >= a.h ? (b.h <= lim ? b : a) : (a.h <= lim ? a : b)); h = pick.h; }
        else {
          const hu = a.h + Math.max(0, b.h - a.h) * b.w;
          if (hu > lim && a.h <= lim) { pick = a; h = a.h; } else { wmix = b.h > a.h ? b.w : 0; pick = wmix > 0.5 ? b : a; h = hu; }
        }
      } else if (a.ok) { pick = a; h = a.h; } else if (b.ok) { pick = b; h = b.h; }
      if (!pick) return terrainOnly(x, z, out);
      let nx = pick.nx, ny = pick.ny, nz = pick.nz;
      if (wmix > 0 && wmix < 1) { const o = pick === a ? b : a, w = pick === b ? wmix : 1 - wmix; nx = lerp(o.nx, pick.nx, w); ny = lerp(o.ny, pick.ny, w); nz = lerp(o.nz, pick.nz, w); const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l; }
      out.y = h; out.nx = nx; out.ny = ny; out.nz = nz; out.surface = SURF[pick.surf]; out.grip = GRIP[pick.surf]; out.s = pick.s; out.d = pick.d; out.layer = pick === a ? 0 : 1;
      return out;
    }
    // height helper for meshes: solid ground (union), never the deck. Returns also whether a road surface owns the point.
    const SH = { h: 0, road: false, s: 0, d: 0, layer: 0, surf: 2 };
    function surfaceHeight(x, z) {
      SH.road = false; SH.surf = 2;
      if (!nearest(x, z, gridFar, 52)) { SH.h = T0(x, z); SH.layer = -1; return SH; }
      const a = evalLayer(0, x, z, RES[0]), b = evalLayer(1, x, z, RES[1]);
      const bOk = b.ok && !b.deck && !(sDist(b.s, sU) < SPAN);
      if (!a.ok && bOk) { const T = T0(x, z); SH.h = lerp(b.h, T + Math.max(0, b.h - T) * b.w, b.emb); const own = (b.h > T ? lerp(1, b.w, b.emb) : 1 - b.emb) >= 0.5;
        SH.surf = own ? b.surf : 2; SH.s = own ? b.s : -1; SH.d = own ? b.d : 1e9; SH.layer = own ? 1 : -1; SH.road = SH.surf === 0 || SH.surf === 1; return SH; }
      if (a.ok && bOk) {
        if (sDist(a.s, b.s) < 60) { const p2 = NS.dist[0] <= NS.dist[1] ? a : b; SH.h = p2.h; SH.surf = p2.surf; SH.s = p2.s; SH.d = p2.d; SH.layer = p2 === a ? 0 : 1; }
        else { SH.h = a.h + Math.max(0, b.h - a.h) * b.w; const p2 = b.h > a.h && b.w > 0.5 ? b : a; SH.surf = p2.surf; SH.s = p2.s; SH.d = p2.d; SH.layer = p2 === a ? 0 : 1; }
      } else if (a.ok) { SH.h = a.h; SH.surf = a.surf; SH.s = a.s; SH.d = a.d; SH.layer = 0; } else if (bOk) { SH.h = b.h; SH.surf = b.surf; SH.s = b.s; SH.d = b.d; SH.layer = 1; } else { SH.h = T0(x, z); SH.layer = -1; }
      SH.road = SH.surf === 0 || SH.surf === 1;
      return SH;
    }

    // ── centreline evaluation at arbitrary s
    function at(s, o) {
      o = o || {}; const [i, j, t] = sampleIdx(s);
      o.i = i; o.j = j; o.t = t; o.x = lerp(X[i], X[j], t); o.z = lerp(Z[i], Z[j], t);
      let tx = lerp(TX[i], TX[j], t), tz = lerp(TZ[i], TZ[j], t); const l = Math.hypot(tx, tz) || 1; o.tx = tx / l; o.tz = tz / l; o.nx = -o.tz; o.nz = o.tx; // right normal
      o.e = lerp(E[i], E[j], t); o.bank = lerp(BANK[i], BANK[j], t); o.hw = lerp(HW[i], HW[j], t); o.k = lerp(KS[i], KS[j], t); o.cr = lerp(CR[i], CR[j], t);
      o.heading = Math.atan2(-o.tx, -o.tz); return o;
    }
    // ── walls: face segments (normal → safe side) with the barrier's real thickness th behind the face, grouped per solid.
    // two = 1: a free-standing barrier (Armco, tyre wall, concrete wall, abutment) — a point inside the slab leaves by the nearer
    //          of its two faces, and a point beyond its back face is free space (a car behind a barrier stays behind it);
    // two = 0: one face of a solid (building box) — th = its half-size, the nearest face of the group is the exit.
    // Open runs get end caps (normal ±tangent) at their free ends so a nose-on hit deflects off the end.
    const W = { ax: [], az: [], bx: [], bz: [], nx: [], nz: [], y0: [], y1: [], grp: [], type: [], th: [], two: [] };
    let wallGroups = 0, wallGrid = null;
    function addWallSeg(ax, az, bx, bz, nx, nz, y0, y1, grp, type, th, two) { W.ax.push(ax); W.az.push(az); W.bx.push(bx); W.bz.push(bz); W.nx.push(nx); W.nz.push(nz); W.y0.push(y0); W.y1.push(y1); W.grp.push(grp); W.type.push(type || 0); W.th.push(th > 0 ? th : 0.3); W.two.push(two ? 1 : 0); wallGrid = null; }
    // polyline with normals chosen towards refFn(A, B) (the safe side). o: { th: m | (A, B) => m, two, caps: [start, end] } (caps: open only)
    function addWallPolyline(pts, refFn, y0fn, y1fn, type, closed, o = {}) {
      const g = wallGroups++; const n = pts.length; const thOf = typeof o.th === 'function' ? o.th : () => o.th; let first = null, last = null;
      for (let k = 0; k < (closed ? n : n - 1); k++) {
        const A = pts[k], B = pts[(k + 1) % n]; const dx = B.x - A.x, dz = B.z - A.z, l = Math.hypot(dx, dz); if (l < 1e-4) continue;
        let nx = -dz / l, nz = dx / l; const r = refFn(A, B); const mx = (A.x + B.x) / 2, mz = (A.z + B.z) / 2;
        if ((r.x - mx) * nx + (r.z - mz) * nz < 0) { nx = -nx; nz = -nz; }
        const th = thOf(A, B), y0 = y0fn(A, B), y1 = y1fn(A, B);
        addWallSeg(A.x, A.z, B.x, B.z, nx, nz, y0, y1, g, type, th, o.two);
        const seg = { P: null, ux: dx / l, uz: dz / l, nx, nz, th, y0, y1 }; if (!first) first = { ...seg, P: A, sg: -1 }; last = { ...seg, P: B, sg: 1 };
      }
      if (!closed && o.caps) for (const [e, on] of [[first, o.caps[0]], [last, o.caps[1]]]) { // end face across the barrier's thickness
        if (!e || !on) continue; const bx = e.P.x - e.nx * e.th, bz = e.P.z - e.nz * e.th;
        addWallSeg(e.P.x, e.P.z, bx, bz, e.ux * e.sg, e.uz * e.sg, e.y0, e.y1, g, type, e.th, 0);
      }
      return g;
    }
    // box wall (building footprint) with outward normals; rot = yaw (rad, CCW from above)
    function addWallBox(cx, cz, hx, hz, rot, y0, y1, type) {
      const c = Math.cos(rot), s2 = Math.sin(rot); const P2 = (lx, lz) => ({ x: cx + lx * c + lz * s2, z: cz - lx * s2 + lz * c, h: 0 });
      const pts = [P2(-hx, -hz), P2(hx, -hz), P2(hx, hz), P2(-hx, hz)]; pts[0].h = hz; pts[1].h = hx; pts[2].h = hz; pts[3].h = hx; // half-size behind each face
      return addWallPolyline(pts, (A, B) => { const mx = (A.x + B.x) / 2, mz = (A.z + B.z) / 2; return { x: 2 * mx - cx, z: 2 * mz - cz }; }, () => y0, () => y1, type || 4, true, { th: (A) => A.h, two: false });
    }
    const gy = { y: 0 };
    function groundY(x, z, yh) { return ground(x, yh, z, OUT).y; }
    // barrier polylines from per-sample offsets
    const barrierRuns = []; // for meshes: { side, type, pts:[{x,z,y,s,b}] }
    for (const side of [-1, 1]) {
      const Bo = side < 0 ? BL : BRr, Bt = side < 0 ? BTL : BTR;
      let run = null;
      const flush = () => { if (run && run.pts.length > 1) barrierRuns.push(run); run = null; };
      // start at a sample with no barrier or type change, else 0
      let st = 0; for (let i = 0; i < N; i++) { if (Bo[i] === 0 || Bt[i] !== Bt[(i + N - 1) % N]) { st = i; break; } }
      const qs = []; for (let q = 0; q < N; q += 2) qs.push(q); qs.push(N); // …always ending on q = N, so a barrier that runs all the way round closes on itself
      for (const q of qs) {
        const i = (st + q) % N; const b = Bo[i], ty = Bt[i];
        const cat = ty === 3 ? 3 : 1;
        if (b <= 0 || q === N) { if (run && q === N && b > 0) { const o = at(i * ds); run.pts.push({ x: o.x + o.nx * side * b, z: o.z + o.nz * side * b, s: i * ds, b, i }); } flush(); continue; }
        if (run && run.cat !== cat) { const o = at(i * ds); run.pts.push({ x: o.x + o.nx * side * b, z: o.z + o.nz * side * b, s: i * ds, b, i }); flush(); }
        if (!run) run = { side, cat, pts: [] };
        const o = at(i * ds); run.pts.push({ x: o.x + o.nx * side * b, z: o.z + o.nz * side * b, s: i * ds, b, i, tyres: ty === 2 });
      }
      flush();
    }
    // free ends (end caps) vs joints: a run whose end point is another run's end point (Armco ↔ bridge parapet) continues there
    const joined = (P, self) => barrierRuns.some((o) => o.side === self.side && [o.pts[0], o.pts[o.pts.length - 1]].some((Q) => Q !== P && Math.hypot(Q.x - P.x, Q.z - P.z) < 0.5));
    for (const run of barrierRuns) {
      for (const p2 of run.pts) { const o = at(p2.s); p2.y = groundY(p2.x, p2.z, o.e + 1.2); }
      const ref = (A) => { const o = at(A.s); return { x: o.x, z: o.z }; };
      const caps = [!joined(run.pts[0], run), !joined(run.pts[run.pts.length - 1], run)];
      // concrete (pit wall, bridge parapets): 0.32 m thick, both faces solid (the pit lane runs behind the pit wall)
      if (run.cat === 3) addWallPolyline(run.pts, ref, (A) => A.y - 0.4, (A) => A.y + 1.15, 3, false, { th: 0.32, two: true, caps });
      else {
        // tyre stacks stand ~1 m in front of the armco: face at b − 1.05, solid back to the Armco's back (1.35 m); Armco alone 0.3 m
        const face = run.pts.map((p2) => { if (!p2.tyres) return p2; const o = at(p2.s); const b = p2.b - 1.05; return { x: o.x + o.nx * run.side * b, z: o.z + o.nz * run.side * b, s: p2.s, y: p2.y, tyres: true }; });
        addWallPolyline(face, ref, (A) => A.y - 0.4, (A) => A.y + 1.0, 1, false, { th: (A, B) => (A.tyres && B.tyres ? 1.35 : 0.3), two: true, caps });
      }
    }
    // bridge abutments: faces at s = sU ± SPAN across the embankment, facing the underpass
    const abutments = [];
    for (const sgn of [-1, 1]) {
      const sa = sU + sgn * SPAN, o = at(sa); const pts = [];
      for (let d = -34; d <= 34.01; d += 2) pts.push({ x: o.x + o.nx * d, z: o.z + o.nz * d, d });
      const hs = pts.map((p2) => { const q = { h: 0 }; const [i, j, t] = sampleIdx(sa + sgn * 0.6); profile(i, j, t, sa, p2.d, p2.x, p2.z, q); return q.h; });
      const lowY = E[Math.round(sD / ds) % N];
      abutments.push({ s: sa, sgn, o, pts, hs, lowY });
      for (const side of [-1, 1]) {
        const part = pts.filter((p2) => side * p2.d >= DECK_HALF - 0.05);
        if (side < 0) part.reverse();
        addWallPolyline(part, () => ({ x: o.x - o.tx * sgn * 10, z: o.z - o.tz * sgn * 10 }), () => lowY - 1.5, (A) => hs[pts.indexOf(A)] + 0.4, 5, false, { th: 0.9, two: true, caps: [true, true] });
      }
    }
    // ── site features shared by physics (walls) and visuals: pit garages, start gantry, la Villa, TV towers, farmsteads
    const clearOf = (x, z, r) => { // true when every centreline sample is farther than r (exact brute force: build-time only)
      const r2 = r * r; for (let i = 0; i < N; i += 2) { const dx = X[i] - x, dz = Z[i] - z; if (dx * dx + dz * dz < r2) return false; } return true; };
    const yawAt = (o) => Math.atan2(o.tx, o.tz); // box local +Z along the travel direction
    const features = { towers: [], farms: [] };
    { // pit garages: behind the pit lane, left of the main straight
      const sa = -150, sb = -12, mid = (sa + sb) / 2, o = at(mid), hw = o.hw, depth = 17, len = sb - sa;
      const dc = -(hw + PIT_W + 0.4 + depth / 2); const cx = o.x + o.nx * dc, cz = o.z + o.nz * dc; const y = E[Math.round(wrapS(mid) / ds) % N];
      features.pit = { x: cx, z: cz, y, rot: yawAt(o), len, depth, h: 6.6, s: mid, dFront: -(hw + PIT_W + 0.4) };
      addWallBox(cx, cz, depth / 2, len / 2, yawAt(o), y - 1, y + 8, 4);
    }
    { // start / finish gantry spanning track + pit lane
      const o = at(2.0); const dl = -(o.hw + PIT_W + 1.1), dr = o.hw + 3.2;
      features.gantry = { s: 2.0, dl, dr, y: o.e, rot: yawAt(o), x: o.x, z: o.z, nx: o.nx, nz: o.nz };
      for (const d of [dl, dr]) addWallBox(o.x + o.nx * d, o.z + o.nz * d, 0.6, 0.6, yawAt(o), o.e - 1, o.e + 9, 4);
    }
    { // la Villa: Emilian farmhouse villa inside the loop, near the pits, facing the circuit; with its barn (fienile)
      let best = null;
      for (let sv = -330; sv <= -120; sv += 15) for (let dv = -70; dv >= -150; dv -= 10) { const o = at(sv); const x = o.x + o.nx * dv, z = o.z + o.nz * dv; if (!clearOf(x, z, 55)) continue; const sc = -Math.abs(sv + 230) * 0.2 + dv * 0.1; if (!best || sc > best.sc) best = { x, z, sc, rot: yawAt(o), sv, dv }; }
      if (best) { const y = T0(best.x, best.z); features.villa = { x: best.x, z: best.z, y, rot: best.rot + Math.PI / 2, s: best.sv, d: best.dv };
        addWallBox(best.x, best.z, 11.5, 7, best.rot + Math.PI / 2, y - 1, y + 12, 4); }
    }
    { // TV camera towers (scaffold platforms) on the outside of corners, plus a few straight-line positions
      const picks = []; for (const c of corners) picks.push({ s: c.sApex + 0.15 * wrapS(c.sOut - c.sApex), side: c.dir === 'L' ? 1 : -1, range: clamp(c.radius * 2.2, 110, 240) });
      picks.push({ s: wrapS(sMS0 + 120), side: 1, range: 260 }); picks.push({ s: wrapS(sU - 60), side: 1, range: 200 });
      for (const pk of picks) { const o = at(pk.s); const b = (pk.side < 0 ? BL : BRr)[Math.round(wrapS(pk.s) / ds) % N] || (o.hw + 12); let d = pk.side * (b + 7);
        let x = o.x + o.nx * d, z = o.z + o.nz * d; if (!clearOf(x, z, Math.abs(d) - 2)) { d = pk.side * (b + 4); x = o.x + o.nx * d; z = o.z + o.nz * d; if (!clearOf(x, z, Math.abs(d) - 2)) continue; }
        const y = T0(x, z); features.towers.push({ x, z, y, h: 5.5, s: wrapS(pk.s), range: pk.range, rot: yawAt(o) }); addWallBox(x, z, 1.3, 1.3, yawAt(o), y - 1, y + 7, 4); }
    }
    { // farmsteads out in the fields
      const r = rng(1898);
      for (let k = 0; k < 400 && features.farms.length < 22; k++) { const a = r() * Math.PI * 2, rad = 520 + r() * 1300; const x = Math.cos(a) * rad, z = Math.sin(a) * rad; if (!clearOf(x, z, 140)) continue; if (features.farms.some((f) => Math.hypot(f.x - x, f.z - z) < 260)) continue;
        features.farms.push({ x, z, y: T0(x, z), rot: -24 * DEG + (r() < 0.5 ? 0 : Math.PI / 2) + (r() - 0.5) * 0.1, size: 0.8 + r() * 0.5, seed: Math.floor(r() * 1e6) }); }
    }

    function buildWallGrid() {
      const n = W.ax.length, cell = 16; const nxC = G.nx, nzC = G.nz; // reuse centreline grid extents (cell 12) → own grid
      const gx0 = G.x0 - 400, gz0 = G.z0 - 400, gnx = Math.ceil((G.nx * G.cell + 800) / cell), gnz = Math.ceil((G.nz * G.cell + 800) / cell);
      const counts = new Int32Array(gnx * gnz + 1); const pad = 4;
      const each = (k, fn) => { const x0 = Math.min(W.ax[k], W.bx[k]) - pad, x1 = Math.max(W.ax[k], W.bx[k]) + pad, z0 = Math.min(W.az[k], W.bz[k]) - pad, z1 = Math.max(W.az[k], W.bz[k]) + pad;
        const cx0 = clamp(Math.floor((x0 - gx0) / cell), 0, gnx - 1), cx1 = clamp(Math.floor((x1 - gx0) / cell), 0, gnx - 1), cz0 = clamp(Math.floor((z0 - gz0) / cell), 0, gnz - 1), cz1 = clamp(Math.floor((z1 - gz0) / cell), 0, gnz - 1);
        for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) fn(cx + cz * gnx); };
      for (let k = 0; k < n; k++) each(k, (c) => counts[c + 1]++);
      for (let c = 0; c < gnx * gnz; c++) counts[c + 1] += counts[c];
      const items = new Int32Array(counts[gnx * gnz]); const fill = counts.slice();
      for (let k = 0; k < n; k++) each(k, (c) => { items[fill[c]++] = k; });
      const f = (a) => Float64Array.from(a);
      wallGrid = { gx0, gz0, gnx, gnz, cell, off: counts, items, ax: f(W.ax), az: f(W.az), bx: f(W.bx), bz: f(W.bz), nx: f(W.nx), nz: f(W.nz), y0: f(W.y0), y1: f(W.y1), th: f(W.th), two: Uint8Array.from(W.two), grp: Int32Array.from(W.grp) };
    }
    const WOUT = { nx: 0, nz: 0, depth: 0, type: 0 };
    const grpBest = new Map();
    // push-out for a sphere (x, y, z, r): per solid the shallowest way out (never opposite faces summed), then summed over solids
    function wall(x, y, z, r) {
      if (!wallGrid) buildWallGrid();
      if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
      const g = wallGrid; r = r > 0 ? r : 0.5; if (!Number.isFinite(y)) y = 0;
      const cx = Math.floor((x - g.gx0) / g.cell), cz = Math.floor((z - g.gz0) / g.cell);
      if (cx < 0 || cz < 0 || cx >= g.gnx || cz >= g.gnz) return null;
      const c = cx + cz * g.gnx, a = g.off[c], b = g.off[c + 1]; if (a === b) return null;
      grpBest.clear();
      for (let q = a; q < b; q++) {
        const k = g.items[q];
        if (y < g.y0[k] - r || y > g.y1[k] + r) continue;
        const ax = g.ax[k], az = g.az[k], dx = g.bx[k] - ax, dz = g.bz[k] - az, l2 = dx * dx + dz * dz;
        const t = ((x - ax) * dx + (z - az) * dz) / l2; if (t < -0.02 || t > 1.02) continue;
        const sd = (x - ax) * g.nx[k] + (z - az) * g.nz[k], th = g.th[k];
        if (sd >= r || sd < -(th + r)) continue; // in front of the face, or beyond the barrier's back: free space
        let depth = r - sd, sg = 1;
        if (g.two[k]) { const back = r + th + sd; if (back < depth) { depth = back; sg = -1; } } // nearer to the back face: leave that way
        const gp = g.grp[k]; const prev = grpBest.get(gp);
        if (!prev || depth < prev.depth) grpBest.set(gp, { depth, nx: g.nx[k] * sg, nz: g.nz[k] * sg });
      }
      if (!grpBest.size) return null;
      let px = 0, pz = 0, dmax = 0; for (const v of grpBest.values()) { px += v.nx * v.depth; pz += v.nz * v.depth; dmax = Math.max(dmax, v.depth); }
      const l = Math.hypot(px, pz); if (l < 1e-9) return null;
      WOUT.nx = px / l; WOUT.nz = pz / l; WOUT.depth = Math.min(l, dmax * 1.5); return WOUT;
    }
    // first crossing (0..1 along a→b) of a segment with a barrier face, or −1 — for line-of-sight and camera tests (wall() is a
    // push-out for bodies: it reports a point only inside a barrier's real thickness, so sparse samples along a ray step over it)
    let segStamp = null, segCur = 0;
    function segmentWall(ax, ay, az, bx, by, bz) {
      if (!wallGrid) buildWallGrid();
      if (!(Number.isFinite(ax + ay + az + bx + by + bz))) return -1;
      const g = wallGrid, n = g.ax.length; if (!segStamp || segStamp.length !== n) segStamp = new Uint32Array(n); segCur = (segCur + 1) >>> 0 || 1;
      const dx = bx - ax, dz = bz - az; let best = 2;
      const cx0 = clamp(Math.floor((Math.min(ax, bx) - g.gx0) / g.cell), 0, g.gnx - 1), cx1 = clamp(Math.floor((Math.max(ax, bx) - g.gx0) / g.cell), 0, g.gnx - 1);
      const cz0 = clamp(Math.floor((Math.min(az, bz) - g.gz0) / g.cell), 0, g.gnz - 1), cz1 = clamp(Math.floor((Math.max(az, bz) - g.gz0) / g.cell), 0, g.gnz - 1);
      for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
        const c = cx + cz * g.gnx;
        for (let q = g.off[c]; q < g.off[c + 1]; q++) {
          const k = g.items[q]; if (segStamp[k] === segCur) continue; segStamp[k] = segCur;
          const ex = g.bx[k] - g.ax[k], ez = g.bz[k] - g.az[k], den = dx * ez - dz * ex; if (Math.abs(den) < 1e-12) continue;
          const wx = g.ax[k] - ax, wz = g.az[k] - az, t = (wx * ez - wz * ex) / den, u = (wx * dz - wz * dx) / den;
          if (t < 0 || t >= best || u < 0 || u > 1) continue;
          const y = ay + (by - ay) * t; if (y >= g.y0[k] && y <= g.y1[k]) best = t;
        }
      }
      return best <= 1 ? best : -1;
    }
    // ── progress along the lap (s = 0 at the start/finish line)
    let lastS = 0;
    function progress(x, z, y) {
      if (!Number.isFinite(x) || !Number.isFinite(z)) return lastS;
      if (!nearest(x, z, gridFar, 52)) { let best = 1e18, bi = 0; for (let i = 0; i < N; i += 2) { const d2 = (X[i] - x) ** 2 + (Z[i] - z) ** 2; if (d2 < best) { best = d2; bi = i; } } lastS = bi * ds; return lastS; }
      const c = [];
      for (let ly = 0; ly < 2; ly++) if (NS.i[ly] >= 0) c.push({ ly, s: wrapS((NS.i[ly] + NS.t[ly]) * ds), dist: NS.dist[ly] });
      let pick = c[0];
      if (c.length === 2 && sDist(c[0].s, c[1].s) < 40) pick = c[0].dist <= c[1].dist ? c[0] : c[1];
      else if (c.length === 2) {
        if (y !== undefined && y !== null && y === y) { const hy = c.map((q) => Math.abs(E[Math.round(q.s / ds) % N] - y)); pick = hy[0] <= hy[1] ? c[0] : c[1]; }
        else if (Math.abs(c[0].dist - c[1].dist) > 8) pick = c[0].dist < c[1].dist ? c[0] : c[1];
        else pick = sDist(c[0].s, lastS) <= sDist(c[1].s, lastS) ? c[0] : c[1];
      }
      lastS = pick.s; return pick.s;
    }
    function locate(x, z, y) { const s = progress(x, z, y); const o = at(s); return { s, d: (x - o.x) * o.nx + (z - o.z) * o.nz, hw: o.hw, e: o.e, heading: o.heading }; }
    // ── grid slots, start pose, sectors
    const grid = [];
    for (let k = 0; k < 10; k++) { const sf = -10 - 8 * k; const d = (k % 2 === 0 ? 1 : -1) * 3.1; const so = sf - 2.39 - 0.35; const o = at(so); grid.push({ k, sFront: wrapS(sf), s: wrapS(so), d, position: { x: o.x + o.nx * d, y: 0, z: o.z + o.nz * d }, heading: o.heading }); }
    for (const g2 of grid) g2.position.y = groundY(g2.position.x, g2.position.z, at(g2.s).e + 1);
    const start = { position: { ...grid[0].position }, heading: grid[0].heading };
    const sectors = [wrapS(corners[4] ? corners[4].sOut + 40 : L / 3), wrapS(sU + 110)];
    return {
      N, ds, L, X, Z, TX, TZ, E, BANK, CR, HW, KS, KL, KR: KRb, GL, GR, BL, BR: BRr, BTL, BTR, PIT, EMB, LAYER, CLL: cL, CLR: cR,
      sU, sD, sMS0, sMS1, sPit0, sPit1, PIT_W, PIT_TAPER, crossX, crossZ, corners, KW, SPAN, DECK_HALF, BR_H, BR_DIP,
      wrapS, sDist, sampleIdx, profile, grassStart, ground, surfaceHeight, nearest, gridNear, gridFar, NS, evalLayer, RES, T0, lateral, inPit, plateau, SURF, GRIP,
      at, wall, segmentWall, progress, locate, addWallSeg, addWallPolyline, addWallBox, barrierRuns, abutments, grid, start, sectors, W, groundY, features, clearOf,
    };
  }


  // ───────────────────────── "Cielo": art-directed physical golden-hour sky (shared by sky dome, haze and env map) ─────────────────────────
  // Rayleigh-like zenith→horizon gradient, azimuth-dependent horizon haze (gold towards the sun, lavender away from it),
  // two Henyey-Greenstein Mie lobes for the aureole, a real sun disc, and sparse altocumulus / cirrus lit from below.
  const CIELO = {
    zen: [0.040, 0.086, 0.215], mid: [0.215, 0.33, 0.54], horAnti: [0.60, 0.53, 0.57], horSun: [1.30, 0.90, 0.54],
    tint: [1.0, 0.60, 0.29], glow: [1.05, 0.70, 0.85, 0.955], sunLight: [1.0, 0.76, 0.52],
  };
  const CIELO_GLSL = /* glsl */`
    uniform vec3 uSunDir; uniform vec3 uSunTint; uniform vec3 uSkyZen; uniform vec3 uSkyMid; uniform vec3 uHorAnti; uniform vec3 uHorSun; uniform vec4 uGlowK;
    float cHG(float c, float g) { float g2 = g * g; return (1.0 - g2) / (12.566371 * pow(max(1.0 + g2 - 2.0 * g * c, 1e-5), 1.5)); }
    float cSide(vec3 d) { vec2 dh = d.xz / max(length(d.xz), 1e-4); vec2 sh = uSunDir.xz / max(length(uSunDir.xz), 1e-4); return clamp(dot(dh, sh) * 0.5 + 0.5, 0.0, 1.0); }
    vec3 cieloBase(vec3 d) {
      float y = clamp(d.y, 0.0, 1.0); float side = cSide(d); float cs = dot(d, uSunDir);
      vec3 hor = mix(uHorAnti, uHorSun, pow(side, 2.6));
      vec3 c = mix(uSkyZen, uSkyMid, pow(1.0 - y, 2.4));
      c = mix(c, hor, pow(1.0 - y, 6.5));
      float glow = uGlowK.x * cHG(cs, uGlowK.y) + uGlowK.z * cHG(cs, uGlowK.w);
      return c + uSunTint * glow * (0.3 + 0.7 * pow(1.0 - y, 3.0));
    }`;
  const cHGjs = (c, g) => (1 - g * g) / (12.566371 * Math.pow(Math.max(1 + g * g - 2 * g * c, 1e-5), 1.5));
  function cieloBaseJS(d, sun) {
    const y = clamp(d.y, 0, 1); const lh = Math.hypot(d.x, d.z) || 1e-4, ls = Math.hypot(sun.x, sun.z) || 1e-4; const side = clamp(((d.x * sun.x + d.z * sun.z) / (lh * ls)) * 0.5 + 0.5, 0, 1); const cs = d.x * sun.x + d.y * sun.y + d.z * sun.z;
    const out = [0, 0, 0]; const glow = CIELO.glow[0] * cHGjs(cs, CIELO.glow[1]) + CIELO.glow[2] * cHGjs(cs, CIELO.glow[3]);
    for (let k = 0; k < 3; k++) { const hor = lerp(CIELO.horAnti[k], CIELO.horSun[k], Math.pow(side, 2.6)); let c = lerp(CIELO.zen[k], CIELO.mid[k], Math.pow(1 - y, 2.4)); c = lerp(c, hor, Math.pow(1 - y, 6.5)); out[k] = c + CIELO.tint[k] * glow * (0.3 + 0.7 * Math.pow(1 - y, 3)); }
    return out;
  }
  const SKY_VS = /* glsl */`
    varying vec3 vDir;
    void main() { vec4 wp = modelMatrix * vec4(position, 1.0); vDir = wp.xyz - cameraPosition; gl_Position = projectionMatrix * viewMatrix * wp; gl_Position.z = gl_Position.w; }`;
  const SKY_FS = /* glsl */`
    varying vec3 vDir; uniform float uTime; uniform float uDisc; uniform float uClouds;
    ${CIELO_GLSL}
    float cHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
    float cNoise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f); return mix(mix(cHash(i), cHash(i + vec2(1, 0)), u.x), mix(cHash(i + vec2(0, 1)), cHash(i + vec2(1, 1)), u.x), u.y); }
    float cFbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * cNoise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; } return s; }
    void main() {
      vec3 d = normalize(vDir);
      vec3 dd = vec3(d.x, max(d.y, 0.0), d.z); if (d.y < 0.0) dd = normalize(vec3(d.x + 1e-4, 0.0, d.z));
      vec3 c = cieloBase(dd);
      float cs = dot(d, uSunDir); float side = cSide(d);
      // sun disc (0.27° radius) with limb darkening
      float disc = smoothstep(0.999965, 0.999990, cs);
      vec3 sunC = uSunTint * (38.0 + 22.0 * smoothstep(0.999975, 0.999995, cs)) * uDisc;
      float cloudA = 0.0;
      if (uClouds > 0.0 && d.y > 0.0) {
        vec2 uv = d.xz / (d.y + 0.045) * 0.55 + vec2(uTime * 0.0016, uTime * 0.0004);
        float n = cFbm(uv * 1.35 + 3.1);
        float st = cFbm(uv * vec2(0.35, 2.6) + vec2(11.0, 4.0));
        float alto = smoothstep(0.56, 0.78, n) * smoothstep(0.35, 0.65, cFbm(uv * 0.23 + 20.0));
        float cirr = smoothstep(0.58, 0.86, st) * 0.55;
        float band = smoothstep(0.012, 0.09, d.y) * (1.0 - 0.75 * smoothstep(0.25, 0.7, d.y));
        cloudA = clamp(max(alto, cirr) * band * uClouds, 0.0, 1.0);
        float dens = smoothstep(0.6, 0.95, n);
        vec3 lit = mix(vec3(0.98, 0.60, 0.55), uSunTint * 2.1 + vec3(0.25, 0.12, 0.05), pow(side, 2.8));
        vec3 shd = mix(vec3(0.26, 0.24, 0.30), vec3(0.55, 0.36, 0.28), pow(side, 3.0));
        vec3 col = mix(lit, shd, dens * 0.8);
        col += uSunTint * 7.0 * pow(max(cs, 0.0), 22.0) * (1.0 - dens * 0.7);
        col = mix(col, c, 0.35 * (1.0 - smoothstep(0.02, 0.15, d.y)));
        c = mix(c, col, cloudA);
      }
      c += sunC * disc * (1.0 - cloudA);
      // below the horizon (only visible past the terrain edge): fade to the horizon haze
      gl_FragColor = vec4(c, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`;
  // ───────────────────────── procedural texture helpers ─────────────────────────
  function pHash(ix, iy, p, seed) { ix = ((ix % p) + p) % p; iy = ((iy % p) + p) % p; return hash2(ix * 7919 + seed * 131, iy * 104729 + seed); }
  function pNoise(x, y, p, seed) { const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy; const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const a = pHash(ix, iy, p, seed), b = pHash(ix + 1, iy, p, seed), c = pHash(ix, iy + 1, p, seed), d = pHash(ix + 1, iy + 1, p, seed); return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy; }
  function pFbm(u, v, base, oct, seed) { let s = 0, a = 0.5, f = base, n = 0; for (let i = 0; i < oct; i++) { s += a * pNoise(u * f, v * f, f, seed + i * 17); n += a; f *= 2; a *= 0.5; } return s / n; }
  // periodic worley: returns [d1 nearest, d2 second-nearest, cellId]
  function makeWorley(cells, seed) {
    const pts = []; const r = rng(seed); for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) pts.push([(i + r()) / cells, (j + r()) / cells, r()]);
    return (u, v) => { const ci = Math.floor(u * cells), cj = Math.floor(v * cells); let f1 = 9, f2 = 9, id = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { let ii = ci + di, jj = cj + dj; let ox = 0, oy = 0; if (ii < 0) { ii += cells; ox = -1; } else if (ii >= cells) { ii -= cells; ox = 1; } if (jj < 0) { jj += cells; oy = -1; } else if (jj >= cells) { jj -= cells; oy = 1; }
        const p = pts[ii + jj * cells]; const dx = p[0] + ox - u, dy = p[1] + oy - v, d = dx * dx + dy * dy; if (d < f1) { f2 = f1; f1 = d; id = p[2]; } else if (d < f2) f2 = d; }
      return [Math.sqrt(f1) * cells, Math.sqrt(f2) * cells, id]; };
  }
  function normalFromHeight(h, n, strength) { const out = new Uint8Array(n * n * 4);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const i = y * n + x; const l = h[y * n + ((x + n - 1) % n)], r = h[y * n + ((x + 1) % n)], u = h[((y + n - 1) % n) * n + x], d = h[((y + 1) % n) * n + x];
      let nx = (l - r) * strength, ny = (u - d) * strength, nz = 1; const len = Math.hypot(nx, ny, nz); nx /= len; ny /= len; nz /= len;
      out[i * 4] = (nx * 0.5 + 0.5) * 255; out[i * 4 + 1] = (ny * 0.5 + 0.5) * 255; out[i * 4 + 2] = (nz * 0.5 + 0.5) * 255; out[i * 4 + 3] = 255; }
    return out; }
  const toSRGB8 = (v) => { v = clamp(v, 0, 1); return Math.round((v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055) * 255); };
  function dataTex(data, n, srgb, aniso) {
    const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
    t.anisotropy = aniso || 1; if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true; return t;
  }
  // asphalt (1 m tile): packed aggregate in dark bitumen
  function makeAsphalt(n, aniso) {
    const w1 = makeWorley(96, 11), w2 = makeWorley(190, 23);
    const h = new Float32Array(n * n), alb = new Uint8Array(n * n * 4), rgh = new Uint8Array(n * n * 4); const mean = [0, 0, 0];
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const u = x / n, v = y / n, i = y * n + x;
      const [a1, b1, id1] = w1(u, v), [a2, b2, id2] = w2(u, v);
      const e1 = clamp((b1 - a1) * 1.6, 0, 1), e2 = clamp((b2 - a2) * 2.2, 0, 1);
      const stone = smooth(0.08, 0.5, e1), sand = smooth(0.05, 0.6, e2);
      const fn = pFbm(u, v, 8, 4, 5);
      h[i] = stone * (0.55 + 0.45 * id1) + 0.25 * sand + 0.15 * fn;
      // linear albedo: bitumen 0.035, stones 0.07–0.22 (a few pale limestone chips)
      const sc = id1 < 0.07 ? 0.24 : 0.095 + 0.085 * id1; const binder = 0.062 + 0.02 * sand * id2;
      let c = lerp(binder, sc, stone * 0.9) * (0.9 + 0.2 * fn);
      const warm = 1.03 + 0.05 * (id2 - 0.5);
      alb[i * 4] = toSRGB8(c * warm); alb[i * 4 + 1] = toSRGB8(c); alb[i * 4 + 2] = toSRGB8(c * (0.98 - 0.03 * (id2 - 0.5))); alb[i * 4 + 3] = 255;
      mean[0] += c * warm; mean[1] += c; mean[2] += c * (0.98 - 0.03 * (id2 - 0.5));
      const r = clamp(0.93 - 0.2 * stone * id1 - 0.05 * sand, 0.55, 1); rgh[i * 4] = rgh[i * 4 + 1] = rgh[i * 4 + 2] = Math.round(r * 255); rgh[i * 4 + 3] = 255;
    }
    return { map: dataTex(alb, n, true, aniso), normal: dataTex(normalFromHeight(h, n, 3.2), n, false, aniso), rough: dataTex(rgh, n, false, aniso), mean: mean.map((v) => v / (n * n)) };
  }
  // grass detail (2.2 m tile): luminance/tint variation around 1.0 + normals
  function makeGrass(n, aniso) {
    const h = new Float32Array(n * n), alb = new Uint8Array(n * n * 4); const wc = makeWorley(24, 41);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const u = x / n, v = y / n, i = y * n + x;
      const b0 = pNoise(u * 360, v * 120, 360, 5), b1 = pNoise(u * 180, v * 180, 180, 3), b2 = pNoise(u * 90 + 0.5, v * 90, 90, 7), cl = pFbm(u, v, 6, 4, 9);
      const [f1, , cid] = wc(u, v); const clump = smooth(0.9, 0.2, f1) * (cid > 0.6 ? 1 : 0);
      const blade = b0 * 0.45 + b1 * 0.35 + b2 * 0.2;
      h[i] = blade * 0.9 + cl * 0.25 + clump * 0.08;
      const lum = 0.8 + 0.42 * (blade - 0.5) + 0.14 * (cl - 0.5) + 0.05 * clump + 0.2; const dry = smooth(0.62, 0.8, pFbm(u + 0.3, v, 4, 3, 13));
      const r = lum * (1 + 0.28 * dry), g = lum * (1 + 0.02 * dry), b = lum * (0.92 - 0.25 * dry);
      alb[i * 4] = clamp(Math.round(r * 128), 0, 255); alb[i * 4 + 1] = clamp(Math.round(g * 128), 0, 255); alb[i * 4 + 2] = clamp(Math.round(b * 128), 0, 255); alb[i * 4 + 3] = 255;
    }
    return { map: dataTex(alb, n, false, aniso), normal: dataTex(normalFromHeight(h, n, 1.6), n, false, aniso) };
  }
  // gravel (1.4 m tile)
  function makeGravel(n, aniso) {
    const w = makeWorley(70, 61); const h = new Float32Array(n * n), alb = new Uint8Array(n * n * 4);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const u = x / n, v = y / n, i = y * n + x; const [a, b, id] = w(u, v); const e = clamp((b - a) * 1.8, 0, 1); const peb = smooth(0.0, 0.55, e);
      h[i] = peb * (0.6 + 0.4 * id); const tone = 0.25 + 0.17 * id * id + (id > 0.93 ? 0.08 : 0); const shade = lerp(0.55, 1, peb);
      const r = tone * shade * 1.1, g = tone * shade * 1.0, bb = tone * shade * 0.8;
      alb[i * 4] = toSRGB8(r); alb[i * 4 + 1] = toSRGB8(g); alb[i * 4 + 2] = toSRGB8(bb); alb[i * 4 + 3] = 255;
    }
    return { map: dataTex(alb, n, true, aniso), normal: dataTex(normalFromHeight(h, n, 4.0), n, false, aniso) };
  }
  // concrete (2 m tile) — luminance around 1.0, tinted by material colour
  function makeConcrete(n, aniso) {
    const h = new Float32Array(n * n), alb = new Uint8Array(n * n * 4);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const u = x / n, v = y / n, i = y * n + x; const f = pFbm(u, v, 4, 5, 71), p = pNoise(u * 220, v * 220, 220, 73), st = pFbm(u, v * 0.5, 2, 3, 79);
      h[i] = f * 0.25 + (p > 0.86 ? -0.3 : 0);
      const l = (0.9 + 0.07 * (f - 0.5)) * (p > 0.86 ? 0.86 : 1) * (1 - 0.06 * smooth(0.55, 0.75, st)); const c = clamp(Math.round(l * 205), 0, 255);
      alb[i * 4] = c; alb[i * 4 + 1] = c; alb[i * 4 + 2] = Math.round(c * 0.97); alb[i * 4 + 3] = 255;
    }
    return { map: dataTex(alb, n, true, aniso), normal: dataTex(normalFromHeight(h, n, 1.6), n, false, aniso) };
  }
  // lime plaster (intonaco, 2.5 m tile): linear multiplier 0.72..1 (tinted by vertex colour) — stains, trowel marks, patched areas
  function makePlaster(n, aniso) {
    const h = new Float32Array(n * n), alb = new Uint8Array(n * n * 4);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const u = x / n, v = y / n, i = y * n + x; const f = pFbm(u, v, 3, 5, 91), t = pFbm(u, v, 24, 3, 95), st = pFbm(u * 0.5, v * 3.0, 2, 3, 97);
      h[i] = 0.6 * t + 0.4 * f; const l = clamp(0.93 + 0.14 * (f - 0.5) - 0.07 * smooth(0.55, 0.8, st) + 0.05 * (t - 0.5), 0.72, 1);
      alb[i * 4] = Math.round(l * 255); alb[i * 4 + 1] = Math.round(l * 0.985 * 255); alb[i * 4 + 2] = Math.round(l * 0.96 * 255); alb[i * 4 + 3] = 255;
    }
    return { map: dataTex(alb, n, false, aniso), normal: dataTex(normalFromHeight(h, n, 1.2), n, false, aniso) };
  }
  // terracotta "coppi" roof (tile = 1.0 m across × 1.2 m up-slope): 5 channels of half-round tiles, 3 overlapping courses
  function makeRoof(n, aniso) {
    const h = new Float32Array(n * n), alb = new Uint8Array(n * n * 4), rg = new Uint8Array(n * n * 4);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const u = x / n, v = y / n, i = y * n + x;
      const cu = u * 5, col = Math.floor(cu), fu = cu - col; const cv = v * 3 + (col % 2) * 0.5, row = Math.floor(cv), fv = cv - row;
      const over = col % 2 === 0; // "canale" (concave, below) vs "coppo" (convex, above) alternate
      const prof = Math.sin(Math.PI * fu); const bump = over ? 0.25 * (1 - prof) : 0.45 + 0.55 * prof;
      const lip = smooth(0.88, 0.99, fv); const id = hash2(col * 31 + 7, row * 17 + 3);
      h[i] = bump + 0.25 * lip * (over ? 0 : 1) - 0.15 * (1 - smooth(0, 0.05, fv));
      const lich = smooth(0.62, 0.82, pFbm(u, v, 6, 4, 131)) * 0.5; const soot = (1 - prof) * (over ? 0.35 : 0.15);
      let r = lerp(0.32, 0.52, id), g = lerp(0.105, 0.2, id * id), b = lerp(0.06, 0.1, id);
      r *= 1 - soot; g *= 1 - soot * 0.9; b *= 1 - soot * 0.8; r = lerp(r, 0.22, lich); g = lerp(g, 0.2, lich); b = lerp(b, 0.14, lich);
      const sh = 1 - 0.35 * (1 - smooth(0, 0.12, fv)); r *= sh; g *= sh; b *= sh;
      alb[i * 4] = toSRGB8(r); alb[i * 4 + 1] = toSRGB8(g); alb[i * 4 + 2] = toSRGB8(b); alb[i * 4 + 3] = 255;
      const ro = clamp(0.78 + 0.15 * lich - 0.08 * prof * (over ? 0 : 1), 0, 1); rg[i * 4] = rg[i * 4 + 1] = rg[i * 4 + 2] = Math.round(ro * 255); rg[i * 4 + 3] = 255;
    }
    return { map: dataTex(alb, n, true, aniso), normal: dataTex(normalFromHeight(h, n, 5.0), n, false, aniso), rough: dataTex(rg, n, false, aniso) };
  }
  // 3D value noise (build-time: tree crowns, hills)
  function hash3(ix, iy, iz) { let h = Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(iz | 0, 2147483647); h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16; return (h >>> 0) / 4294967296; }
  function noise3(x, y, z) {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z), fx = x - ix, fy = y - iy, fz = z - iz;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
    const l = (a, b, t) => a + (b - a) * t;
    const c = (dx, dy, dz) => hash3(ix + dx, iy + dy, iz + dz);
    return l(l(l(c(0, 0, 0), c(1, 0, 0), ux), l(c(0, 1, 0), c(1, 1, 0), ux), uy), l(l(c(0, 0, 1), c(1, 0, 1), ux), l(c(0, 1, 1), c(1, 1, 1), ux), uy), uz);
  }

  // ───────────────────────── shader patches shared by every pista material ─────────────────────────
  // • baked long-shadow map (trees / buildings at golden hour) that fades out inside the live shadow-map box
  // • height-attenuated exponential haze with sun-ward in-scattering (aerial perspective), matched to the Preetham sky
  const PISTA_COMMON_FS = /* glsl */`
    varying vec3 vPW;
    ${CIELO_GLSL}
    uniform float uFogSigma; uniform float uFogScaleH; uniform vec3 uSunCol; uniform vec3 uFogAvg; uniform vec3 uAmb; uniform float uSunK;
    uniform sampler2D uBaked; uniform vec4 uBakedRect; float gHazeK = 1.0;
    uniform vec3 uShC; uniform vec3 uShR; uniform vec3 uShU; uniform float uShHalf;
    float pistaBaked() {
      vec2 buv = (vPW.xz - uBakedRect.xy) * uBakedRect.zw;
      float b = 1.0;
      if (buv.x > 0.001 && buv.x < 0.999 && buv.y > 0.001 && buv.y < 0.999) b = texture2D(uBaked, buv).r;
      vec3 rel = vPW - uShC; float m = max(abs(dot(rel, uShR)), abs(dot(rel, uShU)));
      return mix(b, 1.0, 1.0 - smoothstep(uShHalf * 0.7, uShHalf * 0.93, m));
    }
    vec3 pistaHaze(vec3 col) {
      vec3 fv = vPW - cameraPosition; float fd = length(fv); vec3 fdir = fv / max(fd, 1e-3);
      float k = 1.0 / uFogScaleH; float h0 = max(cameraPosition.y, 0.0), h1 = max(vPW.y, 0.0);
      float dh = h1 - h0; float avg = abs(dh) < 1.0 ? exp(-h0 * k) : (exp(-h0 * k) - exp(-h1 * k)) / (dh * k);
      float tau = uFogSigma * fd * avg * gHazeK;
      float ff = 1.0 - exp(-tau);
      float hl = length(fdir.xz); // steep views: in-scattering at ~90° to the sun → azimuth-averaged horizon haze
      vec3 fc = mix(uFogAvg, cieloBase(normalize(vec3(fdir.x, max(fdir.y, 0.0) * 0.5 + 0.012, fdir.z))), smoothstep(0.25, 0.75, hl));
      return mix(col, fc, ff);
    }`;
  const SUNK_AT = 'getDirectionalLightInfo( directionalLight, directLight );';
  const SUNK_OK = !!(THREE.ShaderChunk && THREE.ShaderChunk.lights_fragment_begin && THREE.ShaderChunk.lights_fragment_begin.includes(SUNK_AT));
  const LIGHTS_BEGIN_SUNK = SUNK_OK ? THREE.ShaderChunk.lights_fragment_begin.replace(SUNK_AT, SUNK_AT + ' directLight.color *= uSunK;') : '#include <lights_fragment_begin>';
  function patchMat(mat, key, U, ex) {
    ex = ex || {};
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, U, ex.uniforms || {});
      let vs = sh.vertexShader, fs = sh.fragmentShader;
      vs = vs.replace('#include <common>', '#include <common>\nvarying vec3 vPW;\n' + (ex.vsDecl || ''));
      if (ex.vsBegin) vs = vs.replace('#include <begin_vertex>', '#include <begin_vertex>\n' + ex.vsBegin);
      vs = vs.replace('#include <fog_vertex>', '#include <fog_vertex>\n{ vec4 pwp = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\n pwp = instanceMatrix * pwp;\n#endif\n pwp = modelMatrix * pwp; vPW = pwp.xyz; }\n' + (ex.vsMain || ''));
      fs = fs.replace('#include <common>', '#include <common>\n' + PISTA_COMMON_FS + '\n' + (ex.fsDecl || ''));
      if (ex.fsMap) fs = fs.replace('#include <map_fragment>', '#include <map_fragment>\n' + ex.fsMap);
      if (ex.fsRough) fs = fs.replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n' + ex.fsRough);
      if (ex.fsNormal) fs = fs.replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + ex.fsNormal);
      fs = fs.replace('#include <lights_fragment_begin>', LIGHTS_BEGIN_SUNK); // the sun (the only directional light) at the landscape's intensity
      // uAmb: skylight + ground-bounce lift for the landscape (indirect diffuse only, so reflections stay consistent with the visible sky).
      // Compensates the PBR-Neutral toe, which would otherwise crush sky-lit shadows to navy-black (see report).
      fs = fs.replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n { float nUp = inverseTransformDirection(normal, viewMatrix).y; reflectedLight.indirectDiffuse *= mix(vec3(1.2), uAmb, smoothstep(-0.75, 0.55, nUp)); }\n' + (ex.noBaked ? '' : '{ float pbs = pistaBaked(); reflectedLight.directDiffuse *= pbs; reflectedLight.directSpecular *= pbs; }\n') + (ex.fsLight || ''));
      fs = fs.replace('#include <fog_fragment>', '#ifdef USE_FOG\n gl_FragColor.rgb = pistaHaze(gl_FragColor.rgb);\n#endif\n' + (ex.fsFog || ''));
      sh.vertexShader = vs; sh.fragmentShader = fs;
    };
    mat.customProgramCacheKey = () => 'pista-' + key;
    return mat;
  }

  // ───────────────────────── the Apennine foothills (shared by the hill meshes and the env-map horizon band) ─────────────────────────
  // az from north, clockwise (deg); r0..r1 radial extent (m); crest h0..h1 (m); f ridge frequency along the arc; albedo lo/hi;
  // haze = optical-depth scale of the regular haze; mist = extra blend towards the horizon colour at the crest / at the foot of the layer
  const HILLS = [
    { r0: 4300, r1: 6000, a0: 102, a1: 262, h0: 40, h1: 300, f: 3.0, lo: '#33402b', hi: '#4a5538', haze: 0.6, mist: [0.0, 0.24], seed: 3 },
    { r0: 7400, r1: 8900, a0: 96, a1: 272, h0: 150, h1: 720, f: 2.2, lo: '#3a4537', hi: '#525b48', haze: 0.8, mist: [0.14, 0.4], seed: 11 },
    { r0: 11800, r1: 14200, a0: 120, a1: 246, h0: 420, h1: 1750, f: 1.5, lo: '#454f63', hi: '#5d6475', haze: 0.95, mist: [0.32, 0.6], seed: 29 },
  ];
  function hillCrest(Ly, t) { // crest height at arc fraction t (0..1)
    const env = Math.pow(Math.sin(Math.PI * clamp(t, 0, 1)), 0.55); const x = t * Ly.f * 4 + Ly.seed;
    const ridge = 1 - Math.abs(2 * clamp((fbm(x, 0.5, 4) - 0.2) / 0.55, 0, 1) - 1); // ridged noise: sharp crests, rounded saddles
    const big = clamp((fbm(t * Ly.f + Ly.seed + 40, 2.5, 3) - 0.25) / 0.45, 0, 1); // slow swell groups the peaks into massifs
    return lerp(Ly.h0, Ly.h1, clamp(0.62 * big + 0.38 * ridge * ridge, 0, 1)) * env;
  }
  function hillElev(az) { // silhouette elevation angle (rad) seen from the circuit, az in radians from north
    let e = 0; const ad = ((az / DEG) % 360 + 360) % 360;
    for (const Ly of HILLS) { if (ad < Ly.a0 || ad > Ly.a1) continue; const t = (ad - Ly.a0) / (Ly.a1 - Ly.a0); e = Math.max(e, Math.atan2(hillCrest(Ly, t) - 18, lerp(Ly.r0, Ly.r1, 0.55))); }
    return Math.max(0, e);
  }

  // ───────────────────────── createPista ─────────────────────────
  function createPista({ renderer } = {}) {
    const T_START = (typeof performance !== 'undefined' ? performance.now() : 0);
    const core = buildCore();
    const { N, ds, L, X, Z, E, HW, sU, sD, SPAN, DECK_HALF } = core;
    const scene = new THREE.Scene(); scene.name = 'FPista';
    const aniso = renderer && renderer.capabilities ? Math.min(16, renderer.capabilities.getMaxAnisotropy()) : 4;
    const stats = { buildMs: 0, meshes: 0, instances: 0 };
    const disposables = [];
    const track = (o) => { disposables.push(o); return o; };

    // ── sun: late-September golden hour over the Emilian hills (sun low in the WSW), Apennine foothills to the south
    // SUN_I: the landscape's sun (its look is tuned to it). SUN_CAR: the DirectionalLight itself, i.e. the sun as the car's (and any
    // non-Pista) material sees it. At 5.4 a saturated paint facing the 8.5° sun head-on (the flat Kamm tail in the chase view) pushes
    // its red channel past the Neutral tone-mapper's knee and desaturates to salmon; at 2.3 the tail stays a shaded Rosso. Pista
    // materials scale the directional light back up by uSunK = SUN_I / SUN_CAR, so the landscape, its shadows and glints are unchanged.
    const SUN_AZ = 256 * DEG, SUN_EL = 8.5 * DEG, SUN_I = 5.4, SUN_CAR = SUNK_OK ? 2.3 : SUN_I; // azimuth from north (clockwise), elevation (DESIGN: 8–10°), intensities
    const sunDir = new THREE.Vector3(Math.sin(SUN_AZ) * Math.cos(SUN_EL), Math.sin(SUN_EL), -Math.cos(SUN_AZ) * Math.cos(SUN_EL)).normalize();
    const sunCol = new THREE.Color(...CIELO.sunLight);
    const v3 = (a3) => new THREE.Vector3(a3[0], a3[1], a3[2]);
    const U = {
      uSunDir: { value: sunDir.clone() }, uSunTint: { value: v3(CIELO.tint) }, uSkyZen: { value: v3(CIELO.zen) }, uSkyMid: { value: v3(CIELO.mid) },
      uHorAnti: { value: v3(CIELO.horAnti) }, uHorSun: { value: v3(CIELO.horSun) }, uGlowK: { value: new THREE.Vector4(...CIELO.glow) },
      uFogSigma: { value: 0.0002 }, uFogScaleH: { value: 650 },
      uBaked: { value: null }, uBakedRect: { value: new THREE.Vector4(0, 0, 1, 1) },
      uShC: { value: new THREE.Vector3() }, uShR: { value: new THREE.Vector3(1, 0, 0) }, uShU: { value: new THREE.Vector3(0, 1, 0) }, uShHalf: { value: 42 },
      uFogAvg: { value: new THREE.Vector3() }, uTime: { value: 0 }, uAmb: { value: new THREE.Vector3(2.3 * 0.97, 2.3 * 1.03, 2.3 * 1.0) }, uSunCol: { value: new THREE.Vector3(CIELO.sunLight[0] * SUN_I, CIELO.sunLight[1] * SUN_I, CIELO.sunLight[2] * SUN_I) }, uSunK: { value: SUN_I / SUN_CAR },
    };
    const horizonAt = (az) => cieloBaseJS({ x: Math.sin(az) * 0.9999, y: 0.012, z: -Math.cos(az) * 0.9999 }, sunDir);
    const fogSky = [0, 0, 0]; for (let k = 0; k < 12; k++) { const h = horizonAt(SUN_AZ + (90 + k * 15) * DEG); for (let c = 0; c < 3; c++) fogSky[c] += h[c] / 12; }
    scene.fog = new THREE.FogExp2(new THREE.Color(...fogSky), 0.00016); U.uFogAvg.value.set(...fogSky);

    // ── textures
    const TXS = { asphalt: makeAsphalt(512, aniso), grass: makeGrass(512, aniso), gravel: makeGravel(256, aniso), concrete: makeConcrete(256, aniso) };
    for (const k in TXS) for (const t in TXS[k]) if (TXS[k][t].isTexture) track(TXS[k][t]);
    { const one = new Uint8Array([255, 255, 255, 255]); const t = new THREE.DataTexture(one, 1, 1); t.needsUpdate = true; U.uBaked.value = t; track(t); }

    // ── track mask (rubber line, braking marks, repair patches, dust): lateral 128 × along 4096
    const MW = 128, MH = 4096, MLAT = 17; // lateral span −8.5..+8.5 m
    const maskData = new Uint8Array(MW * MH * 4);
    {
      const r = rng(1972);
      // racing line from a "mexican hat" of curvature (outside → apex → outside)
      const kn = new Float64Array(N), kw2 = new Float64Array(N);
      const gs = (src, sig) => { const rr = Math.ceil(sig * 3), w = []; let ws = 0; for (let o = -rr; o <= rr; o++) { const v = Math.exp(-0.5 * (o / sig) ** 2); w.push(v); ws += v; } const out = new Float64Array(N); for (let i = 0; i < N; i++) { let a = 0; for (let o = -rr; o <= rr; o++) a += src[(i + o + N) % N] * w[o + rr]; out[i] = a / ws; } return out; };
      const ksm = gs(core.KS, 8), kwd = gs(core.KS, 45);
      const line = new Float64Array(N); for (let i = 0; i < N; i++) { const hw = HW[i] - 1.3; line[i] = clamp(-Math.tanh((ksm[i] - kwd[i]) * 260) * hw, -hw, hw); }
      const line2 = gs(line, 6);
      // speed proxy for rubber intensity (braking zones before tight corners)
      const brake = new Float64Array(N); for (const c of core.corners) { if (c.peak < 1 / 140) continue; const len = clamp(10 / (c.radius / 30), 25, 90); for (let o = 0; o < len; o++) { const i = Math.round(core.wrapS(c.sIn - o) / ds) % N; brake[i] = Math.max(brake[i], (1 - o / len) * clamp(30 / c.radius, 0.3, 1)); } }
      const brS = gs(brake, 4);
      const marks = []; // braking streaks
      for (const c of core.corners) { if (c.peak < 1 / 70) continue; for (let m = 0; m < 9; m++) { const s0 = c.sIn - 8 - r() * 70; const len = 12 + r() * 38; const wh = (r() < 0.5 ? -1 : 1) * (0.78 + r() * 0.12); marks.push({ s0, len, off: wh + (r() - 0.5) * 0.5, w: 0.13 + r() * 0.1, a: 0.35 + r() * 0.5, curve: (r() - 0.5) * 0.9 }); } }
      for (let q = 0; q < 26; q++) { const c = core.corners[Math.floor(r() * core.corners.length)]; const s0 = c.sApex + r() * 60; marks.push({ s0, len: 20 + r() * 40, off: (r() - 0.5) * 6, w: 0.2 + r() * 0.1, a: 0.25 + r() * 0.3, curve: (r() - 0.5) * 3 }); }
      const patches = []; for (let q = 0; q < 70; q++) patches.push({ s0: r() * L, len: 3 + r() * 14, d0: (r() - 0.5) * 11, w: 2.5 + r() * 5, tone: r() < 0.55 ? -1 : 1, a: 0.25 + r() * 0.4 });
      for (let y = 0; y < MH; y++) {
        const s = (y + 0.5) / MH * L; const i = Math.min(N - 1, Math.floor(s / ds));
        const rl = line2[i]; const hw = HW[i]; const inten = 0.55 + 0.45 * clamp(brS[i] + Math.abs(ksm[i]) * 25, 0, 1);
        for (let x = 0; x < MW; x++) {
          const d = ((x + 0.5) / MW - 0.5) * MLAT; const o = (y * MW + x) * 4;
          // rubber: two tyre tracks ±0.8 m around the line, broad smear
          const dd = d - rl; let rub = Math.exp(-0.5 * ((Math.abs(dd) - 0.82) / 0.42) ** 2) * 0.8 + Math.exp(-0.5 * (dd / 1.6) ** 2) * 0.35;
          rub *= inten * (0.8 + 0.4 * vnoise(s * 0.08, d * 0.7));
          // dust / marbles beyond the line towards the edges
          const edge = smooth(hw - 2.2, hw - 0.2, Math.abs(d)); const dust = clamp(edge * (0.5 + 0.8 * vnoise(s * 0.15 + 3, d)) * (1 - rub), 0, 1);
          maskData[o] = Math.round(clamp(rub, 0, 1) * 255); maskData[o + 1] = 0; maskData[o + 2] = 128; maskData[o + 3] = Math.round(dust * 255);
        }
      }
      const put = (s, d, ch, v, mode) => { const y = Math.floor(core.wrapS(s) / L * MH), x = Math.floor((d / MLAT + 0.5) * MW); if (x < 0 || x >= MW) return; const o = (y * MW + x) * 4 + ch; maskData[o] = mode === 'max' ? Math.max(maskData[o], v) : v; };
      for (const m of marks) { for (let q = 0; q < m.len; q += 0.25) { const t = q / m.len; const a = Math.sin(Math.PI * Math.min(1, t * 1.3)) * m.a; const off = m.off + m.curve * t * t; for (let k = -2; k <= 2; k++) put(m.s0 + q, off + k * 0.06, 1, Math.round(255 * a * Math.exp(-(k * k) / (2 * (m.w / 0.12) ** 2))), 'max'); } }
      for (const p of patches) { for (let q = 0; q < p.len; q += 0.5) for (let dd = 0; dd < p.w; dd += 0.1) { const v = 128 + p.tone * Math.round(p.a * 60 * (0.85 + 0.15 * vnoise(q, dd))); put(p.s0 + q, p.d0 + dd - p.w / 2, 2, v); } }
    }
    const maskTex = track(new THREE.DataTexture(maskData, MW, MH, THREE.RGBAFormat));
    maskTex.wrapS = THREE.ClampToEdgeWrapping; maskTex.wrapT = THREE.RepeatWrapping; maskTex.minFilter = THREE.LinearMipmapLinearFilter; maskTex.magFilter = THREE.LinearFilter; maskTex.generateMipmaps = true; maskTex.anisotropy = aniso; maskTex.needsUpdate = true;

    // ── materials
    // asphalt albedo: warm grey ≈ 0.09 linear on average (texture mean × macro/rubber factors); the mean is also the fade target of the
    // aggregate micro-texture at distance
    const ASPH_K = 0.88, asphMean = new THREE.Vector3(...TXS.asphalt.mean).multiplyScalar(ASPH_K);
    const matRoad = patchMat(new THREE.MeshStandardMaterial({ color: new THREE.Color(ASPH_K, ASPH_K, ASPH_K), map: TXS.asphalt.map, normalMap: TXS.asphalt.normal, roughnessMap: TXS.asphalt.rough, roughness: 1, metalness: 0, normalScale: new THREE.Vector2(0.9, 0.9) }), 'road', U, {
      uniforms: { uMask: { value: maskTex }, uTrackLen: { value: L }, uMaskLat: { value: MLAT }, uAsphMean: { value: asphMean } },
      vsDecl: 'attribute vec4 aTrack; varying vec4 vTrack;', vsMain: 'vTrack = aTrack;',
      fsDecl: /* glsl */`varying vec4 vTrack; uniform sampler2D uMask; uniform float uTrackLen; uniform float uMaskLat; uniform vec3 uAsphMean; float gPaint = 0.0; float gRub = 0.0; float gMark = 0.0; float gTone = 0.5;
        float rH(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        float rN(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f); return mix(mix(rH(i), rH(i + vec2(1.0, 0.0)), u.x), mix(rH(i + vec2(0.0, 1.0)), rH(i + vec2(1.0, 1.0)), u.x), u.y); }
        float roadFar() { return mix(0.85, 0.42, smoothstep(12.0, 140.0, length(vPW - cameraPosition))); } // micro-texture amplitude vs distance`,
      fsMap: /* glsl */`
        {
          vec4 mk = texture2D(uMask, vec2(vTrack.x / uMaskLat + 0.5, vTrack.y / uTrackLen));
          float macro = texture2D(map, vMapUv * 0.063 + 0.31).g * 2.0 + texture2D(map, vMapUv * 0.0131).r * 2.0;
          gRub = mk.r; gMark = mk.g;
          // the aggregate's contrast fades with viewing distance (a long lens otherwise shows uniform coarse grain)
          diffuseColor.rgb = mix(uAsphMean, diffuseColor.rgb, roadFar());
          // low-frequency tone: resurfacing blotches and weathering, world space (7 m / 29 m)
          float lt = rN(vPW.xz / 7.0) * 0.45 + rN(vPW.xz / 29.0 + 17.3) * 0.55; gTone = lt;
          vec3 c = diffuseColor.rgb * (0.86 + 0.14 * macro) * (0.9 + 0.2 * lt);
          c *= (1.0 - 0.7 * mk.r) * (1.0 - 0.72 * mk.g); // rubbered racing line, braking streaks
          c *= 1.0 + (mk.b - 0.5) * 0.9;
          c = mix(c, vec3(0.13, 0.115, 0.095), mk.a * 0.35);
          // painted lines (track limits, start/finish, pit lane)
          float ad = abs(vTrack.x), hw = vTrack.z, fw = max(fwidth(vTrack.x), 0.004);
          float edge = smoothstep(hw - 0.26 - fw, hw - 0.26 + fw, ad) * (1.0 - smoothstep(hw - 0.06 - fw, hw - 0.06 + fw, ad));
          float fs = max(fwidth(vTrack.y), 0.004);
          float sLine = 1.0 - smoothstep(0.3 - fs, 0.3 + fs, abs(vTrack.y - 0.0 + (vTrack.y > uTrackLen * 0.5 ? -uTrackLen : 0.0)));
          sLine *= step(ad, hw);
          // chequered band just past the line (3 rows of 0.4 m squares, box-filtered) and the staggered grid slots behind it
          float sg = vTrack.y > uTrackLen * 0.5 ? vTrack.y - uTrackLen : vTrack.y;
          float chq = 0.0, chqB = 0.0;
          if (sg > 0.0 && sg < 1.6 && ad < hw - 0.3) {
            vec2 q = vec2(vTrack.x + 20.0, sg - 0.3) / 0.4; vec2 qw = max(fwidth(q), vec2(1e-3));
            vec2 ii = 2.0 * (abs(fract((q - 0.5 * qw) / 2.0) - 0.5) - abs(fract((q + 0.5 * qw) / 2.0) - 0.5)) / qw;
            float band = smoothstep(0.3 - fs, 0.3 + fs, sg) * (1.0 - smoothstep(1.5 - fs, 1.5 + fs, sg));
            float chk = 0.5 - 0.5 * ii.x * ii.y; chq = band * chk; chqB = band * (1.0 - chk);
          }
          float gridM = 0.0;
          if (sg < -8.0 && sg > -94.0) {
            float u = -10.0 - sg; float k = floor((u + 0.6) / 8.0);
            if (k >= 0.0 && k <= 9.0) {
              float loc = u - k * 8.0; float dk = mod(k, 2.0) < 0.5 ? 3.1 : -3.1; float ax = abs(vTrack.x - dk);
              float front = (1.0 - smoothstep(0.1 - fs, 0.1 + fs, abs(loc))) * (1.0 - smoothstep(1.3 - fw, 1.3 + fw, ax));
              float legs = smoothstep(-fs, fs, loc) * (1.0 - smoothstep(1.6 - fs, 1.6 + fs, loc)) * (1.0 - smoothstep(0.07 - fw, 0.07 + fw, abs(ax - 1.23)));
              gridM = max(front, legs);
            }
          }
          c = mix(c, vec3(0.012, 0.012, 0.013), chqB * 0.85);
          float pit = 0.0;
          if (vTrack.w > 0.5) { float pd = -vTrack.x - hw; pit = (smoothstep(1.62 - fw, 1.62 + fw, pd) - smoothstep(1.78 - fw, 1.78 + fw, pd)) + (smoothstep(7.4 - fw, 7.4 + fw, pd) - smoothstep(7.55 - fw, 7.55 + fw, pd)) * step(0.5, fract(vTrack.y / 6.0)); }
          gPaint = clamp(edge + sLine + pit + chq + gridM, 0.0, 1.0) * (0.82 + 0.18 * macro * 0.5);
          c = mix(c, vec3(0.78, 0.78, 0.74), gPaint);
          diffuseColor.rgb = c;
        }`,
      fsRough: 'roughnessFactor *= 0.9 + 0.2 * gTone; roughnessFactor = mix(roughnessFactor, 0.62, gRub * 0.55 + gMark * 0.5); roughnessFactor = mix(roughnessFactor, 0.48, gPaint);',
      fsNormal: 'normal = normalize(mix(nonPerturbedNormal, normal, roadFar()));',
      // sky fill on the road: keep its luminance, drop most of its blue (the lifted sky irradiance otherwise turns the asphalt violet)
      fsLight: /* glsl */`{ const vec3 LW = vec3(0.2126, 0.7152, 0.0722);
        reflectedLight.indirectDiffuse = mix(vec3(dot(reflectedLight.indirectDiffuse, LW)), reflectedLight.indirectDiffuse, 0.35);
        reflectedLight.indirectSpecular = mix(vec3(dot(reflectedLight.indirectSpecular, LW)), reflectedLight.indirectSpecular, 0.55); }`,
    });
    const matGrassBase = { color: 0xffffff, roughness: 0.9, metalness: 0, normalMap: TXS.grass.normal, normalScale: new THREE.Vector2(0.55, 0.55) };
    const landU = { uLand: { value: null }, uLandRect: { value: new THREE.Vector4(0, 0, 1, 1) }, uGrassD: { value: TXS.grass.map }, uGravel: { value: TXS.gravel.map } };
    const grassEx = (key) => ({
      uniforms: landU,
      vsDecl: 'attribute vec4 aVerge; varying vec4 vVerge;', vsMain: 'vVerge = aVerge;',
      fsDecl: 'varying vec4 vVerge; uniform sampler2D uLand; uniform vec4 uLandRect; uniform sampler2D uGrassD; uniform sampler2D uGravel; float gGrav = 0.0;',
      fsMap: /* glsl */`
        {
          vec2 luv = (vPW.xz - uLandRect.xy) * uLandRect.zw;
          if (luv.x < 0.0 || luv.y < 0.0 || luv.x > 1.0 || luv.y > 1.0) luv = fract(luv) * 0.3 + 0.02; // beyond the painted map: farmland only
          vec3 land = texture2D(uLand, luv).rgb;
          vec3 det = texture2D(uGrassD, vPW.xz / 2.2).rgb * 2.0;
          vec3 det2 = texture2D(uGrassD, vPW.xz / 17.0 + 0.37).rgb * 2.0;
          vec3 c = land * det * mix(vec3(1.0), det2, 0.5);
          c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, 0.84) * vec3(1.04, 1.0, 0.9); // late-September lawn: a touch drier / less saturated
          // mown stripes parallel to the track
          float st = sin(vVerge.y * 3.14159 / 3.4 + 0.4);
          c *= 1.0 + vVerge.z * (0.075 * smoothstep(-0.25, 0.25, st) - 0.0375);
          // worn / dry verge next to the asphalt
          c = mix(c, c * vec3(1.18, 1.08, 0.82), vVerge.w * 0.5);
          gGrav = vVerge.x;
          vec3 g = texture2D(uGravel, vPW.xz / 1.4).rgb * vec3(1.02, 0.98, 0.92);
          diffuseColor.rgb = mix(c, g, gGrav);
        }`,
      fsRough: 'roughnessFactor = mix(roughnessFactor, 0.97, gGrav);',
    });
    const matGround = patchMat(new THREE.MeshStandardMaterial(matGrassBase), 'ground', U, grassEx('ground'));
    const matVerge = patchMat(new THREE.MeshStandardMaterial({ ...matGrassBase, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }), 'verge', U, grassEx('verge'));
    const matKerb = patchMat(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.5, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }), 'kerb', U, {});

    // ── helpers
    const O = {}; // scratch centreline sample
    const addMesh = (geo, mat, opts = {}) => { const m = new THREE.Mesh(geo, mat); m.castShadow = !!opts.cast; m.receiveShadow = opts.receive !== false; m.matrixAutoUpdate = false; m.updateMatrix(); if (opts.name) m.name = opts.name; scene.add(m); stats.meshes++; track(geo); return m; };
    // Whole-lap ribbons are split into spatial tiles for frustum culling: one Mesh per tile, all sharing the full geometry's vertex
    // buffers (the same BufferAttributes: no seams, one upload) with the tile's triangles as its index and a bounding sphere over
    // just those vertices. key[t] = tile of triangle t. Names: name#key.
    const TILE_S = L / Math.round(L / 305), tileOfS = (s) => Math.floor(core.wrapS(s) / TILE_S); // ≈ 300 m (10 tiles): shorter tiles add more draw calls than they cull triangles in a chase view
    const addTiled = (g, mat, key, opts = {}) => {
      if (!(key instanceof Int16Array)) key = Int16Array.from(key); // one array type for every caller: the loops below stay monomorphic
      const idx = g.index.array, P = g.attributes.position.array, out = []; let kmax = 0; for (let t = 0; t < key.length; t++) if (key[t] > kmax) kmax = key[t];
      const cnt = new Int32Array(kmax + 1); for (let t = 0; t < key.length; t++) cnt[key[t]]++;
      const lists = [], fill = new Int32Array(kmax + 1); for (let k = 0; k <= kmax; k++) lists.push(cnt[k] ? new Uint32Array(cnt[k] * 3) : null);
      for (let t = 0; t < key.length; t++) { const k = key[t], a = lists[k]; let n = fill[k]; a[n++] = idx[t * 3]; a[n++] = idx[t * 3 + 1]; a[n++] = idx[t * 3 + 2]; fill[k] = n; }
      for (let k = 0; k <= kmax; k++) { const a = lists[k]; if (!a) continue;
        let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
        for (let q = 0; q < a.length; q++) { const i = a[q] * 3, x = P[i], y = P[i + 1], z = P[i + 2]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z; }
        const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = (z0 + z1) / 2; let r2 = 0;
        for (let q = 0; q < a.length; q++) { const i = a[q] * 3, dx = P[i] - cx, dy = P[i + 1] - cy, dz = P[i + 2] - cz, d2 = dx * dx + dy * dy + dz * dz; if (d2 > r2) r2 = d2; }
        const gt = new THREE.BufferGeometry(); for (const nm in g.attributes) gt.setAttribute(nm, g.attributes[nm]); gt.setIndex(new THREE.BufferAttribute(a, 1));
        gt.boundingBox = new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1)); gt.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, cy, cz), Math.sqrt(r2));
        out.push(addMesh(gt, mat, { ...opts, name: opts.name + '#' + k }));
      }
      track(g); return out;
    };
    const indexGrid = (rows, cols, skip) => { const idx = []; for (let r = 0; r < rows - 1; r++) { if (skip && skip(r)) continue; for (let c = 0; c < cols - 1; c++) { const a = r * cols + c, b = a + 1, cc = a + cols, d = cc + 1; idx.push(a, b, cc, b, d, cc); } } return idx; }; // columns → +N (right), rows → +T: CCW from above
    // row s-values: 1.5 m spacing + exact span edges
    const rowS = []; { const n = Math.round(L / 1.5); for (let k = 0; k < n; k++) rowS.push(k * L / n); for (const e of [sU - SPAN, sU + SPAN]) rowS.push(core.wrapS(e)); rowS.sort((a, b) => a - b); }

    // ── road ribbon (asphalt incl. pit lane & bridge deck), with skirts
    {
      const colsL = 12, colsR = 2, colsT = 13; // left extension (pit lane), right shoulder, across the track
      const cols = 1 + colsL + colsT + colsR + 1; // + skirts
      const R = rowS.length + 1; const pos = new Float32Array(R * cols * 3), uv = new Float32Array(R * cols * 2), at4 = new Float32Array(R * cols * 4);
      for (let r = 0; r < R; r++) {
        const s = r < rowS.length ? rowS[r] : L; core.at(s, O); const [i, j, t] = core.sampleIdx(s);
        const hw = O.hw, pit = lerp(core.PIT[i], core.PIT[j], t), extL = Math.max(0.35, pit + 0.05), extR = 0.35;
        const ds2 = []; ds2.push(-(hw + extL));
        for (let c = colsL; c >= 1; c--) ds2.push(-(hw + extL * (c / colsL)));
        for (let c = 0; c < colsT; c++) ds2.push(-hw + 2 * hw * c / (colsT - 1));
        for (let c = 1; c <= colsR; c++) ds2.push(hw + extR * c / colsR);
        ds2.push(hw + extR);
        for (let c = 0; c < cols; c++) {
          const d = ds2[c]; const k = (r * cols + c);
          const x = O.x + O.nx * d, z = O.z + O.nz * d;
          let y = Math.abs(d) <= hw ? O.e + O.bank * d - O.cr * d * d / hw : (d < 0 && pit > 0.02 ? O.e - O.bank * hw : O.e + O.bank * d) - O.cr * hw;
          if (c === 0 || c === cols - 1) y -= 0.35; // skirt
          pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z;
          uv[k * 2] = d; uv[k * 2 + 1] = s;
          at4[k * 4] = d; at4[k * 4 + 1] = s; at4[k * 4 + 2] = hw; at4[k * 4 + 3] = pit > 1 ? 1 : 0;
        }
      }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setAttribute('aTrack', new THREE.BufferAttribute(at4, 4));
      g.setIndex(indexGrid(R, cols)); g.computeVertexNormals();
      const key = new Int16Array(g.index.count / 3); for (let t = 0; t < key.length; t++) { const r = Math.floor(t / (2 * (cols - 1))); key[t] = tileOfS(r < rowS.length ? rowS[r] : L - 0.1); }
      addTiled(g, matRoad, key, { name: 'road' });
    }

    // ── verge ribbons (grass / gravel), exact profile near the track; terrain grid underneath
    const VCOLS = [0, 0.12, 0.3, 0.6, 1.0, 1.6, 2.4, 3.4, 4.6, 6.0, 7.6, 9.4, 11.5, 14, 17, 20.5, 24.5, 29, 34];
    {
      const rows = []; for (let k = 0, n = Math.round(L / 2); k < n; k++) rows.push(k * L / n); for (const e of [sU - SPAN, sU + SPAN]) rows.push(core.wrapS(e)); rows.sort((a, b) => a - b); rows.push(L);
      // both sides in one vertex buffer (side −1 first, then +1): one tiled mesh per stretch of the lap
      const C = VCOLS.length, R = rows.length; const pos = new Float32Array(2 * R * C * 3), uv = new Float32Array(2 * R * C * 2), av = new Float32Array(2 * R * C * 4); const skipRow = [];
      const idx = [], key = [];
      for (const side of [-1, 1]) {
        const o0 = side < 0 ? 0 : R * C; skipRow.length = 0;
        for (let r = 0; r < R; r++) {
          const s = rows[r]; core.at(s, O); const [i, j, t] = core.sampleIdx(s);
          const g0 = core.grassStart(i, j, t, side < 0);
          const au = core.sDist(s, sU), ad = core.sDist(s, sD);
          let wmax = 34; if (O.k * side < 0) wmax = Math.min(wmax, 0.8 / Math.max(1e-4, Math.abs(O.k)) - g0); // inside of a bend: never fold over
          if (ad < 42) wmax = Math.min(wmax, SPAN - 0.3 - g0); // lower road under the bridge: stop at the abutment faces
          skipRow.push(au < SPAN - 0.01);
          for (let c = 0; c < C; c++) {
            const off = Math.min(VCOLS[c], Math.max(0.05, wmax)); const d = side * (g0 + off); const k = o0 + r * C + c;
            const x = O.x + O.nx * d, z = O.z + O.nz * d;
            const sh = core.surfaceHeight(x, z); let y = sh.h;
            if (au >= SPAN - 0.01 && au < SPAN + 0.5 && Math.abs(d) > DECK_HALF) { /* abutment edge: keep embankment height */ }
            pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z; uv[k * 2] = x / 2.2; uv[k * 2 + 1] = z / 2.2;
            const gv = sh.surf === 3 ? 1 : 0; const stripe = 1 - smooth(20, 32, off);
            av[k * 4] = gv; av[k * 4 + 1] = d; av[k * 4 + 2] = stripe * (sh.surf === 3 ? 0 : 1); av[k * 4 + 3] = 1 - smooth(0.1, 1.2, off);
          }
        }
        // gravel mask: soften by neighbour averaging along columns
        for (let r = 0; r < R; r++) for (let c = 1; c < C - 1; c++) { const k = o0 + r * C + c; av[k * 4] = (av[(k - 1) * 4] + 2 * av[k * 4] + av[(k + 1) * 4]) / 4; }
        for (let r = 0; r < R - 1; r++) { if (skipRow[r] && skipRow[r + 1]) continue; if (skipRow[r] || skipRow[r + 1]) { const s0 = rows[r], s1 = rows[r + 1]; if (core.sDist((s0 + s1) / 2, sU) < SPAN) continue; } const kt = tileOfS(Math.min(rows[r], L - 0.1)); for (let c = 0; c < C - 1; c++) { const a = o0 + r * C + c, b = a + 1, cc = a + C, d = cc + 1; if (side > 0) idx.push(a, b, cc, b, d, cc); else idx.push(a, cc, b, b, cc, d); key.push(kt, kt); } }
      }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setAttribute('aVerge', new THREE.BufferAttribute(av, 4));
      g.setIndex(idx); g.computeVertexNormals();
      addTiled(g, matVerge, key, { name: 'verge' });
    }

    // ── terrain grid (dense around the circuit, stretching to the horizon)
    let bb = { x0: 1e9, x1: -1e9, z0: 1e9, z1: -1e9 }; for (let i = 0; i < N; i++) { bb.x0 = Math.min(bb.x0, X[i]); bb.x1 = Math.max(bb.x1, X[i]); bb.z0 = Math.min(bb.z0, Z[i]); bb.z1 = Math.max(bb.z1, Z[i]); }
    {
      const axis = (a0, a1, step, far) => { const v = []; for (let x = a0; x <= a1 + 1e-6; x += step) v.push(x); let st = step, x = a1; while (x < far) { st *= 1.2; x += st; v.push(x); } st = step; x = a0; while (x > -far) { st *= 1.2; x -= st; v.unshift(x); } return v; };
      const xs = axis(Math.floor(bb.x0 - 360), Math.ceil(bb.x1 + 360), 7.5, 9000), zs = axis(Math.floor(bb.z0 - 360), Math.ceil(bb.z1 + 360), 7.5, 9000);
      const NX = xs.length, NZ = zs.length; const pos = new Float32Array(NX * NZ * 3), uv = new Float32Array(NX * NZ * 2), av = new Float32Array(NX * NZ * 4);
      const oU = {};
      for (let zi = 0; zi < NZ; zi++) for (let xi = 0; xi < NX; xi++) {
        const x = xs[xi], z = zs[zi], k = zi * NX + xi; let y;
        const near = x > bb.x0 - 90 && x < bb.x1 + 90 && z > bb.z0 - 90 && z < bb.z1 + 90;
        if (near) {
          const sh = core.surfaceHeight(x, z); y = sh.h;
          if (sh.layer >= 0) {
            const hwv = HW[Math.round(sh.s / ds) % N]; const ad2 = Math.abs(sh.d);
            if (sh.road || ad2 < hwv + 2.0) y -= 0.5; // hidden under road, kerbs and the first strip of verge
            else if (ad2 < hwv + 4.5) y -= 0.18;
            av[k * 4 + 2] = 0; av[k * 4 + 0] = sh.surf === 3 ? 1 : 0; av[k * 4 + 1] = sh.d;
          }
          // around the abutments: pull grid vertices inside/near the underpass down to the lower level (walls hide the step)
          const lu = core.locate(x, z, 50); const au = core.sDist(lu.s, sU);
          if (au < SPAN + 7 && Math.abs(lu.d) < 38 && Math.abs(lu.d) > 1) { core.nearest(x, z, core.gridFar, 52); const a = core.evalLayer(0, x, z, core.RES[0]); if (a.ok) y = Math.min(y, a.h - (au < SPAN + 7 && au > SPAN - 1 ? 0.3 : 0)); }
        } else y = core.T0(x, z);
        pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z; uv[k * 2] = x / 2.2; uv[k * 2 + 1] = z / 2.2;
      }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setAttribute('aVerge', new THREE.BufferAttribute(av, 4));
      // 2 × 2 tiles: quarters of the dense area around the circuit, each running on out to the horizon (a 4 × 4 split keeps ~13 of
      // 16 tiles in a chase view: +12 draw calls for ~20 k triangles)
      const q2 = (v, a0, a1) => clamp(Math.floor((v - a0) / (a1 - a0) * 2), 0, 1), X0 = bb.x0 - 360, X1 = bb.x1 + 360, Z0 = bb.z0 - 360, Z1 = bb.z1 + 360;
      const idx = [], key = []; for (let zi = 0; zi < NZ - 1; zi++) for (let xi = 0; xi < NX - 1; xi++) { const a = zi * NX + xi, b = a + 1, c = a + NX, d = c + 1; idx.push(a, c, b, b, c, d);
        const kt = q2((xs[xi] + xs[xi + 1]) / 2, X0, X1) + 2 * q2((zs[zi] + zs[zi + 1]) / 2, Z0, Z1); key.push(kt, kt); }
      g.setIndex(idx); g.computeVertexNormals();
      addTiled(g, matGround, key, { name: 'terrain' });
      stats.terrainVerts = NX * NZ;
    }

    // ── kerbs: continuous ribbons with exact 1 m red/white paint stripes, raised rounded profile (same as physics)
    {
      const KW = core.KW; const red = new THREE.Color(0xb8101a), white = new THREE.Color(0xeeede6);
      const UCOL = [0, 0.08, 0.2, 0.36, 0.55, 0.75, 0.9, 1.0];
      const pos = [], col = [], idx = [], key = []; // both sides in one vertex buffer: one tiled mesh per stretch of the lap
      for (const side of [-1, 1]) {
        const KA = side < 0 ? core.KL : core.KR; let kerbLen = 0;
        const C = UCOL.length + 2;
        let prevRow = -1;
        const addRow = (s, stripe, joinPrev) => {
          core.at(s, O); const [i, j, t] = core.sampleIdx(s); const kw = lerp(KA[i], KA[j], t) * KW; const kt = 0.05 * Math.min(1, kw / KW * 1.5);
          const base = pos.length / 3; const c = stripe % 2 === 0 ? red : white;
          const P2 = (u, dy) => { const d = side * (O.hw + u); const y = O.e + O.bank * d - O.cr * O.hw + dy; pos.push(O.x + O.nx * d, y, O.z + O.nz * d); col.push(c.r, c.g, c.b); };
          P2(0, -0.05);
          for (const f of UCOL) { const u = f * kw; P2(u, kt * (1 - (1 - f) * (1 - f)) + 0.004); }
          P2(kw, -0.09);
          if (joinPrev && prevRow >= 0) { const kt = tileOfS(s - 0.25); for (let q = 0; q < C - 1; q++) { const a0 = prevRow + q, b0 = a0 + 1, c0 = base + q, d0 = c0 + 1; if (side > 0) idx.push(a0, b0, c0, b0, d0, c0); else idx.push(a0, c0, b0, b0, c0, d0); key.push(kt, kt); } }
          prevRow = base;
        };
        let on = false;
        for (let q = 0; q <= L / 0.5; q++) {
          const s = q * 0.5; const [i, j, t] = core.sampleIdx(s); const kw = lerp(KA[i], KA[j], t);
          if (kw < 0.04) { on = false; prevRow = -1; continue; }
          const stripe = Math.floor(s / 1.0);
          if (on && Math.abs(s / 1.0 - Math.round(s / 1.0)) < 1e-6) { addRow(s, stripe - 1, true); addRow(s, stripe, false); }
          else addRow(s, stripe, on);
          on = true; kerbLen += 0.5;
        }
        stats.kerbMetres = (stats.kerbMetres || 0) + Math.round(kerbLen);
      }
      if (pos.length) {
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx); g.computeVertexNormals();
        addTiled(g, matKerb, key, { name: 'kerbs' });
      }
    }

    // ── land use: Emilian farmland on the Roman centuriation grid (ancient field orientation); the circuit sits in a mown park
    const LAND = { x0: -2000, z0: -2000, size: 4000, px: 2048 };
    let landDraw = null; // canvas access for later features (villa drive)
    const FROT = -24 * DEG, fCos = Math.cos(FROT), fSin = Math.sin(FROT), CEN = 710;
    const f2w = (a, b) => [a * fCos - b * fSin, a * fSin + b * fCos]; // centuriation frame → world (x, z)
    const fields = [], croads = []; // fields: {a,b,w,h,crop}; croads: centuria limits (strade bianche) as world segments
    // circuit park: convex hull of the centreline, grown by PARK_OFF (rounded) — lawns, hedges and poplar rows on its edge
    const PARK_OFF = 62;
    const hull = (() => { const pts = []; for (let i = 0; i < N; i += 3) pts.push([X[i], Z[i]]); pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); const lo = [], up = [];
      for (const q of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
      for (let k = pts.length - 1; k >= 0; k--) { const q = pts[k]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
      up.pop(); lo.pop(); return lo.concat(up); })(); // CCW in (x, z)
    // signed distance to the hull (negative inside), convex polygon
    const hullDist = (x, z) => { let inside = true, best = 1e9; const n = hull.length;
      for (let k = 0; k < n; k++) { const a = hull[k], b = hull[(k + 1) % n]; const ex = b[0] - a[0], ez = b[1] - a[1], l2 = ex * ex + ez * ez; let t = ((x - a[0]) * ex + (z - a[1]) * ez) / l2; t = clamp(t, 0, 1);
        const dx = x - a[0] - ex * t, dz = z - a[1] - ez * t; best = Math.min(best, Math.hypot(dx, dz)); if (ex * (z - a[1]) - ez * (x - a[0]) < 0) inside = false; }
      return inside ? -best : best; };
    // park boundary polyline (hull offset by PARK_OFF, sampled every ~2 m, rounded corners)
    const parkEdge = (() => { const out = []; const n = hull.length;
      for (let k = 0; k < n; k++) { const a = hull[(k + n - 1) % n], b = hull[k], c = hull[(k + 1) % n];
        const n0 = Math.atan2(-(b[0] - a[0]), b[1] - a[1]), n1 = Math.atan2(-(c[0] - b[0]), c[1] - b[1]); // outward normals of the incoming / outgoing edges (CCW hull → right side is outward)
        let d1 = n1 - n0; while (d1 < 0) d1 += Math.PI * 2; while (d1 >= Math.PI * 2) d1 -= Math.PI * 2; if (d1 > Math.PI) d1 -= Math.PI * 2;
        const steps = Math.max(1, Math.ceil(Math.abs(d1) * PARK_OFF / 2));
        for (let q = 0; q <= steps; q++) { const t = n0 + d1 * q / steps; out.push([b[0] + Math.cos(t) * PARK_OFF, b[1] + Math.sin(t) * PARK_OFF]); }
        const e = [c[0] - b[0], c[1] - b[1]]; const len = Math.hypot(e[0], e[1]); const m = Math.floor(len / 2);
        for (let q = 1; q < m; q++) out.push([b[0] + e[0] * q / m + Math.cos(n1) * PARK_OFF, b[1] + e[1] * q / m + Math.sin(n1) * PARK_OFF]); }
      return out; })();
    {
      const r = rng(1947);
      const crops = [
        { c: ['#b89e5f', '#ae9357', '#c4aa6c'], rows: 0, w: 5, name: 'stubble' },     // wheat stubble (golden)
        { c: ['#6e5438', '#644b32', '#785d3f'], rows: 1, w: 4, name: 'plough' },      // fresh ploughing
        { c: ['#8b7152', '#937a5a'], rows: 1, w: 2, name: 'harrow' },                 // harrowed
        { c: ['#6b8a3c', '#5f7f35', '#76914a'], rows: 0, w: 3, name: 'alfalfa' },     // alfalfa (erba medica)
        { c: ['#8f8a48', '#7d7b3e'], rows: 1, w: 2, name: 'maize' },                  // drying maize
        { c: ['#566f38', '#5d7a3c'], rows: 2, w: 2, name: 'vines' },                  // vineyard rows (vigneti)
        { c: ['#4f422d', '#584a31'], rows: 0, w: 1, name: 'sunflower' },              // sunflower stubble
        { c: ['#7e8c4a', '#86934f'], rows: 0, w: 2, name: 'meadow' },                 // meadow
      ];
      const wsum = crops.reduce((a, c) => a + c.w, 0); const pick = () => { let v = r() * wsum; for (const c of crops) { v -= c.w; if (v <= 0) return c; } return crops[0]; };
      for (let cz = -4; cz < 4; cz++) for (let cx = -4; cx < 4; cx++) {
        const A0 = cx * CEN, B0 = cz * CEN; let u = 0; const alongX = r() < 0.5;
        croads.push([f2w(A0, B0), f2w(A0 + CEN, B0)], [f2w(A0, B0), f2w(A0, B0 + CEN)]);
        while (u < CEN) { const wdt = Math.min(60 + r() * 120, CEN - u); const cr = pick(); const col = cr.c[Math.floor(r() * cr.c.length)];
          const rect = alongX ? [A0, B0 + u, CEN, wdt] : [A0 + u, B0, wdt, CEN];
          fields.push({ a: rect[0], b: rect[1], w: rect[2], h: rect[3], crop: cr, col, alongX, seed: Math.floor(r() * 1e6) }); u += wdt; }
      }
      const cv = document.createElement('canvas'); cv.width = cv.height = LAND.px; const g = cv.getContext('2d');
      const W2P = LAND.px / LAND.size; const tp = (x, z) => [(x - LAND.x0) * W2P, (z - LAND.z0) * W2P];
      g.fillStyle = '#8b8350'; g.fillRect(0, 0, LAND.px, LAND.px);
      g.save(); g.translate(...tp(0, 0)); g.rotate(FROT); g.scale(W2P, W2P);
      for (const f of fields) {
        const rr = rng(f.seed); const rect = [f.a, f.b, f.w, f.h];
        g.fillStyle = f.col; g.fillRect(...rect);
        if (f.crop.rows) { g.strokeStyle = f.crop.rows === 2 ? 'rgba(60,48,30,0.55)' : 'rgba(0,0,0,0.13)'; g.lineWidth = f.crop.rows === 2 ? 1.2 : 1.1; g.beginPath(); const step = f.crop.rows === 2 ? 3.2 : 2.4;
          if (f.alongX) for (let q = rect[1]; q < rect[1] + rect[3]; q += step) { g.moveTo(rect[0], q); g.lineTo(rect[0] + rect[2], q); } else for (let q = rect[0]; q < rect[0] + rect[2]; q += step) { g.moveTo(q, rect[1]); g.lineTo(q, rect[1] + rect[3]); }
          g.stroke(); }
        // soft within-field variation (soil moisture, crop density), clipped to the field
        g.save(); g.beginPath(); g.rect(...rect); g.clip();
        for (let k = 0; k < 7; k++) { g.fillStyle = `rgba(${rr() < 0.5 ? '255,240,200' : '40,30,10'},${0.035 + rr() * 0.04})`; const px = rect[0] + rr() * rect[2], pz = rect[1] + rr() * rect[3]; g.beginPath(); g.ellipse(px, pz, 30 + rr() * 90, 12 + rr() * 30, f.alongX ? 0 : Math.PI / 2, 0, 7); g.fill(); }
        g.restore();
        // ditch / grass margin between strips
        g.strokeStyle = 'rgba(58,66,32,0.75)'; g.lineWidth = 2.4; g.strokeRect(...rect);
      }
      // white gravel farm roads (strade bianche) on the centuria limits
      g.strokeStyle = '#c9bc98'; g.lineWidth = 4.5;
      for (let cz = -4; cz <= 4; cz++) { g.beginPath(); g.moveTo(-4 * CEN, cz * CEN); g.lineTo(4 * CEN, cz * CEN); g.stroke(); }
      for (let cx = -4; cx <= 4; cx++) { g.beginPath(); g.moveTo(cx * CEN, -4 * CEN); g.lineTo(cx * CEN, 4 * CEN); g.stroke(); }
      g.restore();
      // the circuit park: mown lawn inside the (rounded) hull, with a gravel service road around it
      const hullPath = () => { g.beginPath(); for (let k = 0; k < hull.length; k++) { const [px, pz] = tp(hull[k][0], hull[k][1]); if (k === 0) g.moveTo(px, pz); else g.lineTo(px, pz); } g.closePath(); };
      g.lineJoin = 'round';
      hullPath(); g.strokeStyle = '#b9ad8a'; g.lineWidth = 2 * (PARK_OFF + 5) * W2P; g.stroke(); // service road (outer)
      hullPath(); g.strokeStyle = '#5d7a36'; g.lineWidth = 2 * (PARK_OFF - 3) * W2P; g.stroke(); g.fillStyle = '#5d7a36'; g.fill();
      // mowing stripes (7 m passes, parallel to the main straight), clipped to the park
      { const oMS = core.at(core.wrapS(core.sMS0 + 150)); const ang = Math.atan2(oMS.tz, oMS.tx); g.save(); hullPath(); g.clip(); g.translate(...tp(oMS.x, oMS.z)); g.rotate(ang);
        for (let k = -220; k < 220; k++) { g.fillStyle = k % 2 === 0 ? 'rgba(122,146,72,0.3)' : 'rgba(62,92,36,0.22)'; g.fillRect(-2600 * W2P, k * 7 * W2P, 5200 * W2P, 7 * W2P); }
        g.restore(); }
      // lawn tone variation (mowing, irrigation), low-frequency
      for (let k = 0; k < 700; k++) { const x = -PARK_OFF + (bb.x0) + r() * (bb.x1 - bb.x0 + 2 * PARK_OFF), z = bb.z0 - PARK_OFF + r() * (bb.z1 - bb.z0 + 2 * PARK_OFF); if (hullDist(x, z) > PARK_OFF - 10) continue; const [px, pz] = tp(x, z);
        g.fillStyle = `rgba(${r() < 0.55 ? '160,150,80' : '40,70,20'},${0.04 + r() * 0.05})`; g.beginPath(); g.ellipse(px, pz, (6 + r() * 22) * W2P, (4 + r() * 12) * W2P, r() * 3, 0, 7); g.fill(); }
      // slightly fresher, irrigated grass right next to the asphalt
      g.strokeStyle = 'rgba(104,138,62,0.85)'; g.lineWidth = 30 * W2P; g.beginPath(); for (let i = 0; i <= N; i += 3) { const [px, pz] = tp(X[i % N], Z[i % N]); if (i === 0) g.moveTo(px, pz); else g.lineTo(px, pz); } g.stroke();
      const lt = track(new THREE.CanvasTexture(cv)); lt.flipY = false; lt.colorSpace = THREE.SRGBColorSpace; lt.anisotropy = aniso; lt.minFilter = THREE.LinearMipmapLinearFilter; lt.wrapS = lt.wrapT = THREE.RepeatWrapping;
      landU.uLand.value = lt; landU.uLandRect.value.set(LAND.x0, LAND.z0, 1 / LAND.size, 1 / LAND.size);
      landDraw = { g, tp, W2P, tex: lt };
    }

    const lodTiles = []; // instanced tiles with hi/lo geometry, switched by camera distance in update()
    // ═══════════════════════ structures: merged geometry per material (barriers, bridge, buildings) ═══════════════════════
    const C3 = (hex, k = 1) => { const c = new THREE.Color(hex); return [c.r * k, c.g * k, c.b * k]; };
    const TXB = { plaster: makePlaster(256, aniso), roof: makeRoof(256, aniso) };
    for (const k in TXB) for (const t in TXB[k]) track(TXB[k][t]);
    TXB.plaster.map.repeat.set(0.4, 0.4); TXB.plaster.normal.repeat.set(0.4, 0.4);
    for (const t of [TXB.roof.map, TXB.roof.normal, TXB.roof.rough]) t.repeat.set(1, 1 / 1.2);
    TXB.cMap = track(TXS.concrete.map.clone()); TXB.cNrm = track(TXS.concrete.normal.clone()); // structures: 3.3 m texture scale (uv = metres)
    for (const t of [TXB.cMap, TXB.cNrm]) { t.repeat.set(0.3, 0.3); t.needsUpdate = true; }
    const SM = {
      plaster: patchMat(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, map: TXB.plaster.map, normalMap: TXB.plaster.normal, normalScale: new THREE.Vector2(0.5, 0.5), roughness: 0.9, metalness: 0 }), 'plaster', U, { noBaked: true }),
      roof: patchMat(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, map: TXB.roof.map, normalMap: TXB.roof.normal, roughnessMap: TXB.roof.rough, normalScale: new THREE.Vector2(1, 1), roughness: 1, metalness: 0 }), 'roof', U, { noBaked: true }),
      glass: patchMat(new THREE.MeshStandardMaterial({ color: 0x06080a, roughness: 0.05, metalness: 0.0, envMapIntensity: 1.5 }), 'glass', U, { noBaked: true }),
      steel: patchMat(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.38, metalness: 0.92, side: THREE.DoubleSide }), 'steel', U, { noBaked: true }),
      // Armco W-beams: weathered hot-dip galvanising (broad, dull sheen). Each ~4 m panel sits at a slightly different pitch and
      // wear, so the low sun leaves short sheens panel by panel instead of one glowing line along the whole run.
      rail: patchMat(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.56, metalness: 0.75, side: THREE.DoubleSide }), 'rail', U, {
        noBaked: true, vsDecl: 'varying vec2 vRailUv;', vsMain: 'vRailUv = uv;',
        fsDecl: 'varying vec2 vRailUv; float railH(float p) { return fract(sin(p * 12.9898 + 4.1) * 43758.5453); }',
        fsRough: 'roughnessFactor = clamp(roughnessFactor + (railH(floor(vRailUv.x / 4.0)) - 0.5) * 0.22, 0.44, 0.7);',
        fsNormal: '{ float pid = floor(vRailUv.x / 4.0); normal = normalize(normal + mat3(viewMatrix) * vec3(0.0, (railH(pid + 17.0) - 0.5) * 0.2, 0.0)); }',
      }),
      paint: patchMat(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.5, metalness: 0.1 }), 'paint', U, { noBaked: true }),
      concrete: patchMat(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, map: TXB.cMap, normalMap: TXB.cNrm, normalScale: new THREE.Vector2(0.45, 0.45), roughness: 0.9, metalness: 0 }), 'concreteV', U, { noBaked: true }),
      glow: patchMat(new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true }), 'glow', U, { noBaked: true }),
    };
    for (const k in SM) track(SM[k]);
    // builder: planar convex polygons in world space (CCW seen from the front), uv = planar metres
    const GB = {}; const gb = (k) => GB[k] || (GB[k] = { p: [], n: [], u: [], c: [], i: [] });
    const V3 = THREE.Vector3; const _a = new V3(), _b = new V3(), _nrm = new V3(), _U = new V3(), _Vv = new V3(), _q = new V3();
    function poly(k, pts, col, want) { // want: optional desired world normal [x,y,z] → winding is flipped to match
      _a.set(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1], pts[1][2] - pts[0][2]); const l = pts[pts.length - 1];
      _b.set(l[0] - pts[0][0], l[1] - pts[0][1], l[2] - pts[0][2]); _nrm.crossVectors(_a, _b);
      if (_nrm.lengthSq() < 1e-12) return;
      if (want && _nrm.x * want[0] + _nrm.y * want[1] + _nrm.z * want[2] < 0) { pts = pts.slice().reverse(); if (Array.isArray(col) && Array.isArray(col[0])) col = col.slice().reverse(); return poly(k, pts, col); }
      _nrm.normalize(); _U.copy(_a).normalize(); _Vv.crossVectors(_nrm, _U).normalize();
      const B = gb(k); const base = B.p.length / 3;
      for (let q = 0; q < pts.length; q++) { const P = pts[q]; B.p.push(P[0], P[1], P[2]); B.n.push(_nrm.x, _nrm.y, _nrm.z);
        _q.set(P[0], P[1], P[2]); B.u.push(_q.dot(_U), _q.dot(_Vv)); // world-anchored planar uv: segmented faces (deck, walls) tile seamlessly
        const cc = Array.isArray(col[0]) ? col[q] : col; B.c.push(cc[0], cc[1], cc[2]); }
      for (let q = 1; q < pts.length - 1; q++) B.i.push(base, base + q, base + q + 1);
    }
    // local frame (yaw rot: local +Z = (sin rot, cos rot) in world xz, local +X = (cos rot, −sin rot))
    const FR = (x, y, z, rot) => ({ x, y, z, c: Math.cos(rot), s: Math.sin(rot) });
    const Wp = (F, lx, ly, lz) => [F.x + lx * F.c + lz * F.s, F.y + ly, F.z - lx * F.s + lz * F.c];
    const Wn = (F, nx, ny, nz) => [nx * F.c + nz * F.s, ny, -nx * F.s + nz * F.c];
    const dampCol = (col, k) => [col, col, col.map((v) => v * k), col.map((v) => v * k)];
    function box(k, F, lx, ly, lz, hx, hy, hz, col, opt = {}) { // centre (lx,ly,lz), half extents; opt.skip: string of faces 'xXyYzZ'; opt.damp
      const P = (sx, sy, sz) => Wp(F, lx + sx * hx, ly + sy * hy, lz + sz * hz); const sk = opt.skip || '';
      const cw = (a, b, c, d, face, n) => { if (sk.includes(face)) return; const cs = opt.damp && 'xXzZ'.includes(face) ? [col.map((v) => v * opt.damp), col.map((v) => v * opt.damp), col, col] : col; poly(k, [a, b, c, d], cs, Wn(F, ...n)); };
      cw(P(1, -1, 1), P(1, -1, -1), P(1, 1, -1), P(1, 1, 1), 'X', [1, 0, 0]);
      cw(P(-1, -1, -1), P(-1, -1, 1), P(-1, 1, 1), P(-1, 1, -1), 'x', [-1, 0, 0]);
      cw(P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1), 'Z', [0, 0, 1]);
      cw(P(1, -1, -1), P(-1, -1, -1), P(-1, 1, -1), P(1, 1, -1), 'z', [0, 0, -1]);
      cw(P(-1, 1, 1), P(1, 1, 1), P(1, 1, -1), P(-1, 1, -1), 'Y', [0, 1, 0]);
      cw(P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1), 'y', [0, -1, 0]);
    }
    // hip roof over the rectangle (lx±hx, lz±hz) with eaves at y0; ridge along the longer axis. soffit underneath.
    function hipRoof(F, lx, lz, hx, hz, y0, pitch, ov, col, soffitCol) {
      const ex = hx + ov, ez = hz + ov, tp = Math.tan(pitch), m = Math.min(ex, ez), hr = m * tp, yE = y0 - ov * tp * 0.35;
      const P = (x, y, z) => Wp(F, lx + x, y, lz + z); const up = (n) => Wn(F, ...n);
      if (ez >= ex) {
        const r0 = P(0, yE + hr, -ez + m), r1 = P(0, yE + hr, ez - m);
        poly('roof', [P(ex, yE, ez), P(ex, yE, -ez), r0, r1], col, up([tp, 1, 0])); poly('roof', [P(-ex, yE, -ez), P(-ex, yE, ez), r1, r0], col, up([-tp, 1, 0]));
        poly('roof', [P(-ex, yE, ez), P(ex, yE, ez), r1], col, up([0, 1, tp])); poly('roof', [P(ex, yE, -ez), P(-ex, yE, -ez), r0], col, up([0, 1, -tp]));
      } else {
        const r0 = P(-ex + m, yE + hr, 0), r1 = P(ex - m, yE + hr, 0);
        poly('roof', [P(-ex, yE, ez), P(ex, yE, ez), r1, r0], col, up([0, 1, tp])); poly('roof', [P(ex, yE, -ez), P(-ex, yE, -ez), r0, r1], col, up([0, 1, -tp]));
        poly('roof', [P(ex, yE, ez), P(ex, yE, -ez), r1], col, up([tp, 1, 0])); poly('roof', [P(-ex, yE, -ez), P(-ex, yE, ez), r0], col, up([-tp, 1, 0]));
      }
      poly('plaster', [P(-ex, yE, -ez), P(ex, yE, -ez), P(ex, yE, ez), P(-ex, yE, ez)], soffitCol || C3('#6b5a48'), up([0, -1, 0]));
      return yE + hr;
    }
    // gable roof, ridge along local z; gable end walls in the wall colour
    function gableRoof(F, lx, lz, hx, hz, y0, pitch, ov, col, wallCol) {
      const ex = hx + ov, ez = hz + ov * 0.6, tp = Math.tan(pitch), hr = hx * tp, yE = y0 - ov * tp;
      const P = (x, y, z) => Wp(F, lx + x, y, lz + z); const up = (n) => Wn(F, ...n);
      poly('roof', [P(ex, yE, ez), P(ex, yE, -ez), P(0, y0 + hr, -ez), P(0, y0 + hr, ez)], col, up([tp, 1, 0]));
      poly('roof', [P(-ex, yE, -ez), P(-ex, yE, ez), P(0, y0 + hr, ez), P(0, y0 + hr, -ez)], col, up([-tp, 1, 0]));
      poly('plaster', [P(-hx, y0, hz), P(hx, y0, hz), P(0, y0 + hr, hz)], wallCol, up([0, 0, 1])); poly('plaster', [P(hx, y0, -hz), P(-hx, y0, -hz), P(0, y0 + hr, -hz)], wallCol, up([0, 0, -1]));
      poly('plaster', [P(-ex, yE, -ez), P(ex, yE, -ez), P(ex, yE, ez), P(-ex, yE, ez)], C3('#5a4a3c'), up([0, -1, 0]));
      return y0 + hr;
    }
    // window on a wall plane: centre (lx, ly, lz) on the face whose outward normal is local (nx, 0, nz); w×h; shutters
    const SHUTTER = C3('#2e4636'), FRAME = C3('#e8e0cf');
    function windowOn(F, lx, ly, lz, nx, nz, w, h, opt = {}) {
      const tx = -nz, tz = nx; // tangent along the wall (right, seen from outside)
      const Pp = (u, v, o) => Wp(F, lx + tx * u + nx * o, ly + v, lz + tz * u + nz * o); const n = Wn(F, nx, 0, nz);
      const fr = 0.09;
      poly('plaster', [Pp(-w / 2 - fr, -h / 2 - fr, 0.03), Pp(w / 2 + fr, -h / 2 - fr, 0.03), Pp(w / 2 + fr, h / 2 + fr, 0.03), Pp(-w / 2 - fr, h / 2 + fr, 0.03)], opt.frame || FRAME, n);
      if (opt.closed) poly('paint', [Pp(-w / 2, -h / 2, 0.05), Pp(w / 2, -h / 2, 0.05), Pp(w / 2, h / 2, 0.05), Pp(-w / 2, h / 2, 0.05)], opt.shutter || SHUTTER, n);
      else if (opt.lit) poly('glow', [Pp(-w / 2, -h / 2, 0.04), Pp(w / 2, -h / 2, 0.04), Pp(w / 2, h / 2, 0.04), Pp(-w / 2, h / 2, 0.04)], opt.lit, n);
      else poly('glass', [Pp(-w / 2, -h / 2, 0.04), Pp(w / 2, -h / 2, 0.04), Pp(w / 2, h / 2, 0.04), Pp(-w / 2, h / 2, 0.04)], [1, 1, 1], n);
      if (opt.shutters !== false && !opt.closed) for (const sd of [-1, 1]) { const u0 = sd * (w / 2 + fr + 0.02), u1 = sd * (w / 2 + fr + 0.02 + w / 2); poly('paint', [Pp(Math.min(u0, u1), -h / 2, 0.06), Pp(Math.max(u0, u1), -h / 2, 0.06), Pp(Math.max(u0, u1), h / 2, 0.06), Pp(Math.min(u0, u1), h / 2, 0.06)], opt.shutter || SHUTTER, n); }
    }
    // Emilian portico / barn arcade: wall of thickness t in the local plane x = xf (front faces −X), round arches between piers
    function arcade(F, xf, t, z0, bays, pitch, span, ys, top, col, kind = 'plaster') {
      const ra = span / 2;
      for (let j = 0; j < bays; j++) {
        const za = z0 + j * pitch, zb = za + pitch, zc = (za + zb) / 2;
        for (const side of [0, 1]) { // front (−X) and back (+X)
          const x = side ? xf + t : xf; const nn = Wn(F, side ? 1 : -1, 0, 0); const P = (z, y) => Wp(F, x, y, z);
          poly(kind, [P(za, 0), P(zc - ra, 0), P(zc - ra, ys), P(za, ys)], col, nn); poly(kind, [P(zc + ra, 0), P(zb, 0), P(zb, ys), P(zc + ra, ys)], col, nn);
          const th = [Math.PI, Math.atan2(top - ys, za - zc), Math.atan2(top - ys, zb - zc), 0]; for (let q = 1; q < 12; q++) th.push(Math.PI * q / 12); th.sort((a, b) => b - a);
          for (let q = 0; q < th.length - 1; q++) {
            const A = (a) => [zc + ra * Math.cos(a), ys + ra * Math.sin(a)];
            const Bp = (a) => { const c = Math.cos(a), s = Math.sin(a); let tt = 1e9; if (c > 1e-6) tt = Math.min(tt, (zb - zc) / c); if (c < -1e-6) tt = Math.min(tt, (za - zc) / c); if (s > 1e-6) tt = Math.min(tt, (top - ys) / s); return [zc + tt * c, ys + tt * s]; };
            const a0 = A(th[q]), a1 = A(th[q + 1]), b0 = Bp(th[q]), b1 = Bp(th[q + 1]);
            poly(kind, [P(a0[0], a0[1]), P(a1[0], a1[1]), P(b1[0], b1[1]), P(b0[0], b0[1])], col, nn);
          }
        }
        // intrados + pier returns
        const I = (z, y, o) => Wp(F, xf + o, y, z);
        for (let q = 0; q < 12; q++) { const a0 = Math.PI * (1 - q / 12), a1 = Math.PI * (1 - (q + 1) / 12); const c0 = [zc + ra * Math.cos(a0), ys + ra * Math.sin(a0)], c1 = [zc + ra * Math.cos(a1), ys + ra * Math.sin(a1)]; const am = (a0 + a1) / 2;
          poly(kind, [I(c0[0], c0[1], 0), I(c1[0], c1[1], 0), I(c1[0], c1[1], t), I(c0[0], c0[1], t)], col.map((v) => v * 0.8), Wn(F, 0, -Math.sin(am), -Math.cos(am))); }
        poly(kind, [I(zc - ra, 0, 0), I(zc - ra, 0, t), I(zc - ra, ys, t), I(zc - ra, ys, 0)], col.map((v) => v * 0.85), Wn(F, 0, 0, 1));
        poly(kind, [I(zc + ra, 0, 0), I(zc + ra, 0, t), I(zc + ra, ys, t), I(zc + ra, ys, 0)], col.map((v) => v * 0.85), Wn(F, 0, 0, -1));
      }
    }
    const building = { rects: [] }; // footprints (for tree / feature clearance)
    const addRect = (x, z, hx, hz, rot, m) => building.rects.push({ x, z, hx: hx + m, hz: hz + m, c: Math.cos(rot), s: Math.sin(rot) });
    const inRects = (x, z, rad) => { for (const r of building.rects) { const dx = x - r.x, dz = z - r.z; const lx = dx * r.c - dz * r.s, lz = dx * r.s + dz * r.c; if (Math.abs(lx) < r.hx + rad && Math.abs(lz) < r.hz + rad) return true; } return false; };

    // ── barriers: double Armco W-beams on posts, tyre walls with painted stacks, concrete pit wall & parapets
    const tyreSpots = [];
    {
      const WPROF = [[0.0, 0.0], [0.07, 0.05], [0.065, 0.115], [0.02, 0.155], [0.065, 0.195], [0.07, 0.26], [0.0, 0.31]];
      const postCol = C3('#8e9396'), railCol = C3('#8e9396', 0.85); // rails ~15 % darker than the posts
      const concreteCol = C3('#bdb6aa'), pitWallTop = C3('#d8d3c8');
      for (const run of core.barrierRuns) {
        const pts = run.pts; const n = pts.length; if (n < 2) continue;
        const face = (q) => { const o = core.at(pts[q].s); return [-run.side * o.nx, -run.side * o.nz]; }; // horizontal direction towards the track
        if (run.cat === 3) { // concrete wall (pit wall / bridge parapet): track face at the barrier line, 0.32 thick, chamfered top
          const onDeck = core.sDist(pts[Math.floor(n / 2)].s, sU) < SPAN + 1;
          const prof = [[0, -0.35], [0, 1.02], [-0.06, 1.1], [-0.26, 1.1], [-0.32, 1.02], [-0.32, -0.35]]; // (towards track +, y)
          for (let q = 0; q < n - 1; q++) {
            const A = pts[q], B = pts[q + 1]; const fa = face(q), fb = face(q + 1);
            const ya = onDeck ? core.at(A.s).e : A.y, yb = onDeck ? core.at(B.s).e : B.y;
            for (let k = 0; k < prof.length - 1; k++) {
              const p0 = prof[k], p1 = prof[k + 1]; const nx2 = p1[1] - p0[1], ny2 = -(p1[0] - p0[0]); // outward normal in (f, y)
              const V = (P, f, y, pp) => [P.x + f[0] * pp[0], y + pp[1], P.z + f[1] * pp[0]];
              const cc = k === 0 && !onDeck ? [0.92, 0.92, 0.9] : k >= 1 && k <= 3 ? pitWallTop : concreteCol;
              poly('concrete', [V(A, fa, ya, p0), V(B, fb, yb, p0), V(B, fb, yb, p1), V(A, fa, ya, p1)], k === 0 && !onDeck ? C3('#e9e6df') : cc, [fa[0] * nx2, ny2, fa[1] * nx2]);
            }
          }
          continue;
        }
        // Armco: two W-beams (0.42 and 0.78 m), posts every other point (≈ 4 m)
        const b = gb('rail'); const base0 = b.p.length / 3; const rows = [];
        for (const y0 of [0.42, 0.78]) {
          const start = b.p.length / 3;
          for (let q = 0; q < n; q++) {
            const P = pts[q]; const f = face(q);
            for (let k = 0; k < WPROF.length; k++) {
              const pp = WPROF[k]; const pk0 = WPROF[Math.max(0, k - 1)], pk1 = WPROF[Math.min(WPROF.length - 1, k + 1)];
              const tf = pk1[0] - pk0[0], ty = pk1[1] - pk0[1], tl = Math.hypot(tf, ty) || 1; const nf = ty / tl, ny2 = -tf / tl; // normal in (f,y)
              b.p.push(P.x + f[0] * pp[0], P.y + y0 + pp[1], P.z + f[1] * pp[0]); b.n.push(f[0] * nf, ny2, f[1] * nf); b.u.push(q * 2, pp[1]); b.c.push(...railCol);
            }
          }
          const C = WPROF.length; for (let q = 0; q < n - 1; q++) { const kt = tileOfS(pts[q].s + 0.5); for (let k = 0; k < C - 1; k++) { const a = start + q * C + k, a2 = a + 1, c2 = a + C, d = c2 + 1; if (run.side > 0) b.i.push(a, a2, c2, a2, d, c2); else b.i.push(a, c2, a2, a2, c2, d); (b.t || (b.t = [])).push(kt, kt); } } // winding matches the track-facing normal (DoubleSide flips by facing); b.t: spatial tile per triangle
          rows.push(start);
        }
        void base0; void rows;
        for (let q = 0; q < n; q += 2) { const P = pts[q]; const f = face(q); const F = FR(P.x - f[0] * 0.1, P.y, P.z - f[1] * 0.1, Math.atan2(f[0], f[1])); box('steel', F, 0, 0.35, 0, 0.05, 0.75, 0.075, postCol, { skip: 'y' }); }
        // tyre walls in front of the Armco (physics face at b − 1.05)
        for (let q = 0; q < n - 1; q++) { if (!pts[q].tyres) continue; const A = pts[q], B = pts[q + 1]; const fa = face(q); const seg = Math.hypot(B.x - A.x, B.z - A.z); const cnt = Math.max(1, Math.round(seg / 0.64));
          for (let m = 0; m < cnt; m++) { const t = (m + 0.5) / cnt; const x = lerp(A.x, B.x, t) + fa[0] * 0.74, z = lerp(A.z, B.z, t) + fa[1] * 0.74; tyreSpots.push({ x, z, y: lerp(A.y, B.y, t), k: tyreSpots.length }); } }
      }
      // tyre stacks (3 tyres, top one painted per instance): spatial tiles with a detailed and a low-poly stack, switched by distance
      if (tyreSpots.length) {
        const stackGeo = (segs, prof) => { const pos = [], col = [], idx = [];
          for (let tq = 0; tq < 3; tq++) { const y0 = tq * 0.2, base = pos.length / 3; const cv = tq === 2 ? 1 : 0.035;
            for (const pp of prof) for (let sgi = 0; sgi < segs; sgi++) { const a = sgi / segs * Math.PI * 2; pos.push(Math.cos(a) * pp[0], y0 + pp[1], Math.sin(a) * pp[0]); col.push(cv, cv, cv); }
            for (let r2 = 0; r2 < prof.length - 1; r2++) for (let sgi = 0; sgi < segs; sgi++) { const a = base + r2 * segs + sgi, b2 = base + r2 * segs + (sgi + 1) % segs, c2 = a + segs, d2 = b2 + segs; idx.push(a, c2, b2, b2, c2, d2); } }
          const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx); g.computeVertexNormals(); g.computeBoundingSphere(); return track(g); };
        const tgHi = stackGeo(10, [[0.2, 0.0], [0.285, 0.008], [0.312, 0.05], [0.312, 0.15], [0.285, 0.192], [0.2, 0.2]]), tgLo = stackGeo(6, [[0.2, 0.0], [0.31, 0.02], [0.31, 0.18], [0.2, 0.2]]);
        const tm = patchMat(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.82, metalness: 0 }), 'tyre', U, { noBaked: true }); track(tm);
        const M4 = new THREE.Matrix4(), q4 = new THREE.Quaternion(), s4 = new V3(1, 1, 1), p4 = new V3(), yAx = new V3(0, 1, 0); const cR = new THREE.Color(0xc41018), cW = new THREE.Color(0xf0efe9), cK = new THREE.Color(0x111111);
        const tiles = new Map(); for (const t of tyreSpots) { const key = Math.floor(t.x / 180) + ',' + Math.floor(t.z / 180); if (!tiles.has(key)) tiles.set(key, []); tiles.get(key).push(t); }
        for (const [key, list] of tiles) {
          const mk = (g) => { const im = new THREE.InstancedMesh(g, tm, list.length); list.forEach((t, k) => { q4.setFromAxisAngle(yAx, hash2(t.k, 7) * 6.28); p4.set(t.x, t.y - 0.02, t.z); M4.compose(p4, q4, s4); im.setMatrixAt(k, M4); const band = Math.floor(t.k / 4) % 3; im.setColorAt(k, band === 0 ? cR : band === 1 ? cW : cK); });
            im.instanceMatrix.needsUpdate = true; im.instanceColor.needsUpdate = true; im.castShadow = true; im.receiveShadow = true; im.name = 'tyres-' + key; im.computeBoundingSphere(); scene.add(im); return im; };
          const hi = mk(tgHi), lo = mk(tgLo); lo.visible = false; let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (const t of list) { x0 = Math.min(x0, t.x); x1 = Math.max(x1, t.x); z0 = Math.min(z0, t.z); z1 = Math.max(z1, t.z); }
          lodTiles.push({ hi, lo, x0, x1, z0, z1, r: 140 });
        }
        stats.instances += tyreSpots.length; stats.tyreStacks = tyreSpots.length;
      }
    }

    // ── the bridge ("Il Ponte"): deck slab, fascia, soffit, walkway strips, abutments with coping
    {
      const deckT = 1.3, s0 = sU - SPAN - 0.6, s1 = sU + SPAN + 0.6, steps = 34; const concreteCol = C3('#b8b1a4'), fascia = C3('#a50d12'), fasciaLine = C3('#ece9e1');
      const at2 = (s, d, dy) => { const o = core.at(s); return [o.x + o.nx * d, o.e + dy, o.z + o.nz * d]; };
      for (let q = 0; q < steps; q++) {
        const sa = lerp(s0, s1, q / steps), sb = lerp(s0, s1, (q + 1) / steps); const oa = core.at(sa);
        for (const side of [-1, 1]) {
          const d = side * DECK_HALF, n = [side * oa.nx, 0, side * oa.nz];
          poly('concrete', [at2(sa, d, -deckT), at2(sb, d, -deckT), at2(sb, d, -0.95), at2(sa, d, -0.95)], concreteCol, n);
          poly('paint', [at2(sa, d + side * 0.01, -0.95), at2(sb, d + side * 0.01, -0.95), at2(sb, d + side * 0.01, -0.18), at2(sa, d + side * 0.01, -0.18)], fascia, n);
          poly('paint', [at2(sa, d + side * 0.012, -0.9), at2(sb, d + side * 0.012, -0.9), at2(sb, d + side * 0.012, -0.84), at2(sa, d + side * 0.012, -0.84)], fasciaLine, n);
          poly('concrete', [at2(sa, d, -0.18), at2(sb, d, -0.18), at2(sb, d, 0.0), at2(sa, d, 0.0)], concreteCol, n);
          // walkway strip between the asphalt and the parapet
          poly('concrete', [at2(sa, side * (oa.hw + 0.3), 0.01), at2(sb, side * (oa.hw + 0.3), 0.01), at2(sb, d, 0.01), at2(sa, d, 0.01)], C3('#a9a397'), [0, 1, 0]);
        }
        // soffit: 0.45 m slab on six precast girders — two edge beams behind the fascia, four I-girders between them
        const EB = DECK_HALF - 1.0, soff = C3('#8a847a'), gcol = C3('#958e82');
        poly('concrete', [at2(sa, -EB, -0.45), at2(sb, -EB, -0.45), at2(sb, EB, -0.45), at2(sa, EB, -0.45)], soff, [0, -1, 0]);
        for (const side of [-1, 1]) {
          poly('concrete', [at2(sa, side * EB, -deckT), at2(sb, side * EB, -deckT), at2(sb, side * DECK_HALF, -deckT), at2(sa, side * DECK_HALF, -deckT)], gcol, [0, -1, 0]);
          poly('concrete', [at2(sa, side * EB, -deckT), at2(sb, side * EB, -deckT), at2(sb, side * EB, -0.45), at2(sa, side * EB, -0.45)], gcol, [-side * oa.nx, 0, -side * oa.nz]);
        }
        for (const gd of [-3.9, -1.3, 1.3, 3.9]) {
          const w = 0.14, fl = 0.36, fy = -1.12; // web half-width, flange half-width, flange top
          for (const side of [-1, 1]) {
            poly('concrete', [at2(sa, gd + side * w, fy), at2(sb, gd + side * w, fy), at2(sb, gd + side * w, -0.45), at2(sa, gd + side * w, -0.45)], gcol, [side * oa.nx, 0, side * oa.nz]);
            poly('concrete', [at2(sa, gd + side * fl, -deckT), at2(sb, gd + side * fl, -deckT), at2(sb, gd + side * fl, fy), at2(sa, gd + side * fl, fy)], gcol, [side * oa.nx, 0, side * oa.nz]);
            poly('concrete', [at2(sa, gd + side * w, fy), at2(sb, gd + side * w, fy), at2(sb, gd + side * fl, fy - 0.04), at2(sa, gd + side * fl, fy - 0.04)], gcol, [side * oa.nx * 0.3, 1, side * oa.nz * 0.3]);
          }
          poly('concrete', [at2(sa, gd - fl, -deckT), at2(sb, gd - fl, -deckT), at2(sb, gd + fl, -deckT), at2(sa, gd + fl, -deckT)], gcol, [0, -1, 0]);
        }
      }
      // end diaphragms (close the girder bays above the abutment seats)
      for (const [se, sgn] of [[s0, 1], [s1, -1]]) { const o = core.at(se); poly('concrete', [at2(se, -DECK_HALF, -deckT - 0.02), at2(se, DECK_HALF, -deckT - 0.02), at2(se, DECK_HALF, 0), at2(se, -DECK_HALF, 0)], C3('#8f897e'), [o.tx * sgn, 0, o.tz * sgn]); }
      // abutments (face the underpass) — the embankment ends in a concrete retaining wall with a coping
      for (const ab of core.abutments) {
        const o = ab.o, sg = ab.sgn; const th = 0.9; const dirT = [o.tx * sg, o.tz * sg];
        for (let k = 0; k < ab.pts.length - 1; k++) {
          const A = ab.pts[k], B = ab.pts[k + 1]; let ha = ab.hs[k] + 0.12, hb = ab.hs[k + 1] + 0.12;
          if (Math.abs(A.d) < DECK_HALF + 0.01) ha = o.e - deckT; if (Math.abs(B.d) < DECK_HALF + 0.01) hb = o.e - deckT;
          const lo = ab.lowY - 0.7; const n = [-dirT[0], 0, -dirT[1]];
          poly('concrete', [[A.x, lo, A.z], [B.x, lo, B.z], [B.x, hb, B.z], [A.x, ha, A.z]], concreteCol, n);
          poly('concrete', [[A.x, ha, A.z], [B.x, hb, B.z], [B.x + dirT[0] * th, hb, B.z + dirT[1] * th], [A.x + dirT[0] * th, ha, A.z + dirT[1] * th]], C3('#cfc9bd'), [0, 1, 0]);
        }
        for (const e of [0, ab.pts.length - 1]) { const A = ab.pts[e]; const sd = e === 0 ? -1 : 1; const h = ab.hs[e] + 0.12; const tx = o.nx * sd, tz = o.nz * sd;
          poly('concrete', [[A.x, ab.lowY - 0.7, A.z], [A.x + dirT[0] * th, ab.lowY - 0.7, A.z + dirT[1] * th], [A.x + dirT[0] * th, h, A.z + dirT[1] * th], [A.x, h, A.z]], concreteCol, [tx, 0, tz]); }
      }
    }

    // ── buildings: pit portico (Emilian arcade) with control tower, start gantry, la Villa with colombaia & fienile, farmsteads, TV towers
    const OCHRE = C3('#c29a62'), OCHRE_D = C3('#b48c58'), ROOF = [1, 1, 1], CREAM = C3('#e4d9c2');
    const startLights = { mesh: null, n: 0 };
    let flag = null;
    {
      const P = core.features.pit; const F = FR(P.x, P.y, P.z, P.rot); const hx = P.depth / 2, hz = P.len / 2, H = 7.2;
      addRect(P.x, P.z, hx, hz, P.rot, 4);
      const zT = hz - 16; // control tower occupies the +z (finish-line) end
      const bays = 16, pitch = (zT - -hz) / bays;
      // arcade (portico) on the pit-lane side, garage wall 4 m behind it
      arcade(F, -hx, 0.7, -hz, bays, pitch, pitch - 1.7, 3.0, H, OCHRE);
      box('plaster', F, 0, H / 2, (-hz + zT) / 2, hx, H / 2, (zT + hz) / 2, OCHRE, { skip: 'xy', damp: 0.86 }); // back & ends (front is the arcade)
      box('plaster', F, -hx + 0.35, H - 0.3, (-hz + zT) / 2, 0.36, 0.3, (zT + hz) / 2, OCHRE_D, { skip: 'yY' }); // cornice band over the arches
      poly('plaster', [Wp(F, -hx + 0.7, H - 0.6, -hz), Wp(F, -4.5, H - 0.6, -hz), Wp(F, -4.5, H - 0.6, zT), Wp(F, -hx + 0.7, H - 0.6, zT)], C3('#d8c7a6'), Wn(F, 0, -1, 0)); // portico ceiling
      poly('concrete', [Wp(F, -hx, 0.1, zT), Wp(F, -4.5, 0.1, zT), Wp(F, -4.5, 0.1, -hz), Wp(F, -hx, 0.1, -hz)], C3('#bdb5a6'), Wn(F, 0, 1, 0)); // portico floor
      for (let j = 0; j < bays; j++) { // garage doors on the inner wall (x = −4.5), some open with a warm-lit workshop
        const zc = -hz + (j + 0.5) * pitch; const open = j === 3 || j === 4 || j === 9 || j === 13;
        const Pd = (z, y) => Wp(F, -4.5 - 0.02, y, z); const n = Wn(F, -1, 0, 0);
        poly('plaster', [Pd(-hz + j * pitch, 0), Pd(zc - 2.6, 0), Pd(zc - 2.6, H - 0.6), Pd(-hz + j * pitch, H - 0.6)], OCHRE, n);
        poly('plaster', [Pd(zc + 2.6, 0), Pd(-hz + (j + 1) * pitch, 0), Pd(-hz + (j + 1) * pitch, H - 0.6), Pd(zc + 2.6, H - 0.6)], OCHRE, n);
        poly('plaster', [Pd(zc - 2.6, 4.3), Pd(zc + 2.6, 4.3), Pd(zc + 2.6, H - 0.6), Pd(zc - 2.6, H - 0.6)], OCHRE, n);
        if (open) poly('glow', [Pd(zc - 2.6, 0.1), Pd(zc + 2.6, 0.1), Pd(zc + 2.6, 4.3), Pd(zc - 2.6, 4.3)], [0.95, 0.66, 0.4], n);
        else { poly('paint', [Pd(zc - 2.6, 0.1), Pd(zc + 2.6, 0.1), Pd(zc + 2.6, 4.3), Pd(zc - 2.6, 4.3)], j % 5 === 2 ? C3('#8d1a17') : C3('#c9c6bd'), n);
          for (let r2 = 0; r2 < 12; r2++) { const y = 0.3 + r2 * 0.33; poly('paint', [Wp(F, -4.53, y, zc - 2.6), Wp(F, -4.53, y, zc + 2.6), Wp(F, -4.53, y + 0.03, zc + 2.6), Wp(F, -4.53, y + 0.03, zc - 2.6)], C3('#8e8b84'), n); } }
      }
      for (let j = 0; j < 22; j++) { const zc = -hz + 3.2 + j * ((zT - -hz - 6.4) / 21); windowOn(F, hx, 4.6, zc, 1, 0, 1.1, 1.5, { shutters: false, closed: j % 4 === 1, shutter: C3('#5b5a52') }); }
      hipRoof(F, 0, (-hz + zT) / 2, hx, (zT + hz) / 2, H, 16 * DEG, 1.0, ROOF);
      // control tower (torre di controllo) with glazed race-control room
      const tx0 = -hx, tx1 = 3.0, txc = (tx0 + tx1) / 2, thx = (tx1 - tx0) / 2, tzc = (zT + hz) / 2, thz = (hz - zT) / 2, TH = 11.2;
      box('plaster', F, txc, 3.6, tzc, thx, 3.6, thz, OCHRE_D, { skip: 'y', damp: 0.86 });
      box('plaster', F, txc, 10.6, tzc, thx, 0.6, thz, OCHRE_D, { skip: 'y' });
      box('glass', F, txc, 8.6, tzc, thx - 0.15, 1.45, thz - 0.15, [1, 1, 1], { skip: 'yY' });
      for (let q = 0; q <= 6; q++) { const zz = zT + 0.15 + q * (2 * thz - 0.3) / 6; box('paint', F, tx0 + 0.1, 8.6, zz, 0.07, 1.45, 0.07, C3('#2b2b2b'), { skip: 'yY' }); }
      box('paint', F, tx0 - 0.9, 7.1, tzc, 0.9, 0.08, thz, C3('#9a958b')); // balcony slab
      for (let q = 0; q <= 10; q++) box('steel', F, tx0 - 1.75, 7.6, zT + q * (2 * thz) / 10, 0.02, 0.5, 0.02, C3('#9ba0a3'));
      box('steel', F, tx0 - 1.75, 8.12, tzc, 0.035, 0.035, thz, C3('#b9bec2'));
      for (let q = 0; q < 3; q++) windowOn(F, txc - thx + 2 + q * 3.3, 3.2, hz, 0, 1, 1.2, 1.8, { shutters: true });
      windowOn(F, tx0, 3.3, tzc + 3, -1, 0, 1.4, 2.0, { shutters: false, lit: [0.8, 0.55, 0.32] }); windowOn(F, tx0, 3.3, tzc - 3, -1, 0, 1.4, 2.0, { shutters: false });
      hipRoof(F, txc, tzc, thx, thz, TH, 18 * DEG, 1.2, ROOF);
      // flag pole with the Tricolore at the tower corner
      const fp = Wp(F, tx0 - 3.2, 0, hz + 3.5); box('steel', FR(fp[0], P.y, fp[2], P.rot), 0, 8, 0, 0.06, 8, 0.06, C3('#d7dadc'));
      flag = { x: fp[0], y: P.y + 15.8, z: fp[2], w: 2.7, h: 1.8 };
    }
    { // start / finish gantry (Rosso Corsa pillars, galvanised truss, 5-pair start light panel facing the grid)
      const Gt = core.features.gantry; const o = core.at(Gt.s); const F = FR(o.x, o.e, o.z, Math.atan2(o.tx, o.tz));
      const xl = -Gt.dl, xr = -Gt.dr; // local x = −d
      for (const x of [xl, xr]) box('paint', F, x, 4.9, 0, 0.45, 4.9, 0.45, C3('#b0100f'), { skip: 'y' });
      for (const y of [7.0, 8.5]) for (const z of [-0.45, 0.45]) box('steel', F, (xl + xr) / 2, y, z, Math.abs(xl - xr) / 2, 0.07, 0.07, C3('#c2c6c8'));
      for (let x = Math.min(xl, xr); x <= Math.max(xl, xr); x += 1.6) for (const z of [-0.45, 0.45]) box('steel', F, x, 7.75, z, 0.05, 0.75, 0.05, C3('#aeb2b4'));
      box('paint', F, 0, 6.35, -0.2, 1.9, 0.62, 0.22, C3('#0d0d0d'));
      // start lights: instanced discs so main can drive them (p.setStartLights)
      const lg = new THREE.CircleGeometry(0.13, 16); const lm = new THREE.MeshBasicMaterial({ color: 0xffffff }); track(lg); track(lm);
      const lmesh = new THREE.InstancedMesh(lg, lm, 10); const M4 = new THREE.Matrix4(), q4 = new THREE.Quaternion().setFromAxisAngle(new V3(0, 1, 0), Math.atan2(o.tx, o.tz) + Math.PI), s4 = new V3(1, 1, 1);
      for (let k = 0; k < 10; k++) { const col = k % 5, row = Math.floor(k / 5); const w = Wp(F, -1.44 + col * 0.72, 6.55 - row * 0.4, -0.43); M4.compose(new V3(...w), q4, s4); lmesh.setMatrixAt(k, M4); lmesh.setColorAt(k, new THREE.Color(0.05, 0.004, 0.004)); }
      lmesh.instanceMatrix.needsUpdate = true; lmesh.instanceColor.needsUpdate = true; lmesh.name = 'startLights'; lmesh.computeBoundingSphere(); scene.add(lmesh); startLights.mesh = lmesh;
    }
    { // la Villa: two-storey Emilian farmhouse villa in red ochre with green shutters, a colombaia (dovecote tower) and a brick fienile
      const Vf = core.features.villa; if (Vf) {
        const F = FR(Vf.x, Vf.y, Vf.z, Vf.rot); const hx = 11.5, hz = 7, H = 8.4; const wall = C3('#a8583c'), wallD = C3('#9d5237');
        addRect(Vf.x, Vf.z, hx + 8, hz + 30, Vf.rot, 4);
        box('plaster', F, 0, H / 2, 0, hx, H / 2, hz, wall, { skip: 'y', damp: 0.82 });
        box('plaster', F, 0, 1.05 / 2, 0, hx + 0.06, 0.52, hz + 0.06, C3('#8a4a33'), { skip: 'yY' }); // zoccolo (base band)
        box('plaster', F, 0, H - 0.2, 0, hx + 0.1, 0.2, hz + 0.1, CREAM, { skip: 'y' }); // cornice
        for (const fz of [-1, 1]) for (let c = 0; c < 6; c++) { const x = -hx + 2.2 + c * (2 * hx - 4.4) / 5; for (const y of [2.2, 5.9]) { if (fz < 0 && y < 3 && (c === 2 || c === 3)) continue; windowOn(F, x, y, fz * hz, 0, fz, 1.05, 1.6, { closed: hash2(c * 7 + (y > 3 ? 1 : 0), fz + 9) < 0.35 }); } }
        for (const fx of [-1, 1]) for (let c = 0; c < 3; c++) for (const y of [2.2, 5.9]) windowOn(F, fx * hx, y, -hz + 2.6 + c * (2 * hz - 5.2) / 2, fx, 0, 1.05, 1.6, { closed: c === 1 && y < 3 });
        // front door with a stone arch surround
        box('plaster', F, 0, 1.6, -hz - 0.06, 1.25, 1.6, 0.05, CREAM, { skip: 'Z' }); box('paint', F, 0, 1.45, -hz - 0.1, 0.85, 1.45, 0.04, C3('#3b2a1f'), { skip: 'Z' });
        hipRoof(F, 0, 0, hx, hz, H, 22 * DEG, 0.9, ROOF);
        // colombaia at the +x end
        const cx = hx - 2.6; box('plaster', F, cx, 12.4 / 2, 0, 2.6, 12.4 / 2, 2.6, wallD, { skip: 'y', damp: 0.84 });
        for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const u of [-0.7, 0.7]) { const lx = cx + nx * 2.6 + (nz !== 0 ? u : 0), lz = nz * 2.6 + (nx !== 0 ? u : 0); windowOn(F, lx, 11.2, lz, nx, nz, 0.3, 0.45, { shutters: false, frame: CREAM }); }
        box('plaster', F, cx, 12.2, 0, 2.7, 0.14, 2.7, CREAM, { skip: 'y' });
        hipRoof(F, cx, 0, 2.6, 2.6, 12.4, 26 * DEG, 0.7, ROOF);
        // fienile (barn) behind, with three brick arches
        const Fb = FR(...Wp(F, -3, 0, 22), Vf.rot - Math.PI / 2); const bhx = 5.5, bhz = 10, BH = 7.2; const brick = C3('#96533a'); // barn front faces the courtyard
        arcade(Fb, -bhx, 0.6, -bhz, 3, (2 * bhz) / 3, (2 * bhz) / 3 - 1.4, 3.3, BH, brick);
        box('plaster', Fb, 0.3, BH / 2, 0, bhx - 0.3, BH / 2, bhz, brick, { skip: 'xy', damp: 0.85 });
        poly('paint', [Wp(Fb, -bhx + 0.62, 0.02, -bhz), Wp(Fb, -bhx + 0.62, 0.02, bhz), Wp(Fb, -bhx + 0.62, BH, bhz), Wp(Fb, -bhx + 0.62, BH, -bhz)], C3('#1e1812'), Wn(Fb, -1, 0, 0)); // dark interior
        gableRoof(Fb, 0, 0, bhx, bhz, BH, 20 * DEG, 0.8, ROOF, brick);
      }
    }
    { // farmsteads (case coloniche) in the fields: house + attached fienile, sometimes a colombaia
      const PAL = ['#c9a15d', '#d6be86', '#c98f78', '#a95e45', '#d8ccae', '#b98a5a', '#cdb07a'].map((h) => C3(h));
      for (const fm of core.features.farms) {
        const rr = rng(fm.seed); const sc = fm.size; const F = FR(fm.x, fm.y - 0.2, fm.z, fm.rot); const wall = PAL[Math.floor(rr() * PAL.length)];
        const hx = 6.5 * sc, hz = 4.8 * sc, H = 7.6; addRect(fm.x, fm.z, hx + 16 * sc, hz + 8, fm.rot, 6);
        box('plaster', F, 0, H / 2, 0, hx, H / 2, hz, wall, { skip: 'y', damp: 0.82 });
        for (const fz of [-1, 1]) for (let c = 0; c < 3; c++) for (const y of [2.1, 5.6]) windowOn(F, -hx + 1.8 + c * (2 * hx - 3.6) / 2, y, fz * hz, 0, fz, 0.95, 1.4, { closed: rr() < 0.4 });
        hipRoof(F, 0, 0, hx, hz, H, 22 * DEG, 0.7, ROOF);
        const bhx = 5 * sc, bhz = 7.5 * sc, BH = 6.8; const Fb = FR(...Wp(F, hx + bhz, -0.0, 0), fm.rot + Math.PI / 2); const brick = rr() < 0.6 ? C3('#8f5038') : wall;
        arcade(Fb, -bhx, 0.55, -bhz, 3, (2 * bhz) / 3, (2 * bhz) / 3 - 1.3, 3.0, BH, brick);
        box('plaster', Fb, 0.3, BH / 2, 0, bhx - 0.3, BH / 2, bhz, brick, { skip: 'xy' });
        poly('paint', [Wp(Fb, -bhx + 0.57, 0.02, -bhz), Wp(Fb, -bhx + 0.57, 0.02, bhz), Wp(Fb, -bhx + 0.57, BH, bhz), Wp(Fb, -bhx + 0.57, BH, -bhz)], C3('#1e1812'), Wn(Fb, -1, 0, 0));
        gableRoof(Fb, 0, 0, bhx, bhz, BH, 20 * DEG, 0.7, ROOF, brick);
        if (rr() < 0.35) { const cx = -hx - 2.4; box('plaster', F, cx, 5.5, 0, 2.4, 5.5, 2.4, wall, { skip: 'y' }); hipRoof(F, cx, 0, 2.4, 2.4, 11, 26 * DEG, 0.6, ROOF); }
      }
    }
    { // TV towers: galvanised scaffold, platform, railing, camera with a parasol
      for (const tw of core.features.towers) {
        const F = FR(tw.x, tw.y, tw.z, tw.rot); const h = tw.h; const g2 = C3('#a7abae'); addRect(tw.x, tw.z, 1.4, 1.4, tw.rot, 1);
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) box('steel', F, sx * 0.95, h / 2 + 0.6, sz * 0.95, 0.045, h / 2 + 0.6, 0.045, g2, { skip: 'y' });
        for (const y of [1.8, 3.7]) { box('steel', F, 0, y, 0.95, 0.95, 0.03, 0.03, g2); box('steel', F, 0, y, -0.95, 0.95, 0.03, 0.03, g2); box('steel', F, 0.95, y, 0, 0.03, 0.03, 0.95, g2); box('steel', F, -0.95, y, 0, 0.03, 0.03, 0.95, g2); }
        box('paint', F, 0, h, 0, 1.15, 0.06, 1.15, C3('#6d6a63'));
        for (const y of [h + 1.05]) { box('steel', F, 0, y, 1.1, 1.1, 0.03, 0.03, g2); box('steel', F, 0, y, -1.1, 1.1, 0.03, 0.03, g2); box('steel', F, 1.1, y, 0, 0.03, 0.03, 1.1, g2); box('steel', F, -1.1, y, 0, 0.03, 0.03, 1.1, g2); }
        box('paint', F, 0, h + 1.35, 0, 0.14, 0.2, 0.32, C3('#1c1c1c')); box('paint', F, 0, h + 0.7, 0, 0.03, 0.55, 0.03, C3('#222222'));
        box('steel', F, 0, h + 2.4, 0, 0.02, 1.1, 0.02, g2); box('paint', F, 0, h + 3.45, 0, 1.2, 0.03, 1.2, C3('#e8e4da'));
      }
    }
    // ── signage (one textured mesh): "PARTENZA · ARRIVO" banner on both faces of the gantry truss, and 150 / 100 / 50 m braking
    // boards before the slow corners that follow a real straight (foam boards on light posts: visual only, no physics walls)
    const signs = { boards: [] };
    {
      const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 512; const g = cv.getContext('2d');
      g.fillStyle = '#121212'; g.fillRect(0, 0, 1024, 128); g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#f1ede3'; g.font = '600 64px "Helvetica Neue", Helvetica, Arial, sans-serif';
      const spaced = (txt, cx, cy, sp) => { const w = [...txt].map((ch) => g.measureText(ch).width); const tot = w.reduce((a, b) => a + b, 0) + sp * (w.length - 1); let x = cx - tot / 2; [...txt].forEach((ch, k) => { g.fillText(ch, x + w[k] / 2, cy); x += w[k] + sp; }); };
      spaced('PARTENZA  ·  ARRIVO', 512, 60, 9);
      const tri = ['#009246', '#f4f5f0', '#ce2b37']; tri.forEach((c, k) => { g.fillStyle = c; g.fillRect(392 + k * 80, 106, 80, 5); });
      ['150', '100', '50'].forEach((t, k) => { const x = k * 341 + 2; g.fillStyle = '#f3f1ea'; g.fillRect(x, 130, 337, 252); g.fillStyle = '#b0100f'; g.fillRect(x, 130, 337, 20); g.fillRect(x, 362, 337, 20);
        g.fillStyle = '#141414'; g.font = 'bold 168px "Helvetica Neue", Helvetica, Arial, sans-serif'; g.fillText(t, x + 168, 262); });
      g.fillStyle = '#8f8d86'; g.fillRect(0, 388, 1024, 124);
      const tex = track(new THREE.CanvasTexture(cv)); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = aniso; tex.minFilter = THREE.LinearMipmapLinearFilter;
      const pos = [], nrm = [], uv = [], idx = [];
      const quad = (P0, P1, P2, P3, n, u0, v0, u1, v1) => { const b = pos.length / 3; for (const P of [P0, P1, P2, P3]) pos.push(P[0], P[1], P[2]); for (let q = 0; q < 4; q++) nrm.push(n[0], n[1], n[2]);
        uv.push(u0, v0, u1, v0, u1, v1, u0, v1); idx.push(b, b + 1, b + 2, b, b + 2, b + 3); };
      const V = (v) => 1 - v / 512, Ux = (u) => u / 1024;
      { const Gt = core.features.gantry; const o = core.at(Gt.s); const F = FR(o.x, o.e, o.z, Math.atan2(o.tx, o.tz)); const hw2 = 5.0, y0 = 7.12, y1 = 8.38;
        for (const sz of [-1, 1]) { const z = sz * 0.53; const n = Wn(F, 0, 0, sz); const a = Wp(F, sz * hw2, y0, z), b = Wp(F, -sz * hw2, y0, z), c = Wp(F, -sz * hw2, y1, z), d = Wp(F, sz * hw2, y1, z);
          quad(a, b, c, d, n, 0, V(128), 1, V(0)); } }
      for (const c of core.corners) {
        if (c.radius > 62) continue; let straight = true; for (let q = 20; q <= 200; q += 5) if (Math.abs(core.at(c.sIn - q).k) > 1 / 280) { straight = false; break; }
        if (!straight || core.inPit(core.wrapS(c.sIn - 100)) || core.sDist(c.sIn, sU) < 260) continue;
        const side = c.dir === 'R' ? -1 : 1;
        [150, 100, 50].forEach((dist, k) => { const s2 = core.wrapS(c.sIn - dist + 12); const o = core.at(s2); const [i, j, t] = core.sampleIdx(s2); const d = side * (core.grassStart(i, j, t, side < 0) + 2.2);
          const x = o.x + o.nx * d, z = o.z + o.nz * d, y = core.surfaceHeight(x, z).h; const F = FR(x, y, z, Math.atan2(o.tx, o.tz)); const w = 0.62, h0 = 0.62, h1 = 1.34;
          const nF = Wn(F, 0, 0, -1), nB = Wn(F, 0, 0, 1);
          quad(Wp(F, w, h0, -0.03), Wp(F, -w, h0, -0.03), Wp(F, -w, h1, -0.03), Wp(F, w, h1, -0.03), nF, Ux(k * 341 + 2), V(382), Ux(k * 341 + 339), V(130));
          quad(Wp(F, -w, h0, 0.03), Wp(F, w, h0, 0.03), Wp(F, w, h1, 0.03), Wp(F, -w, h1, 0.03), nB, 0.02, V(505), 0.98, V(392));
          for (const px of [-0.45, 0.45]) box('steel', F, px, 0.34, 0.07, 0.025, 0.4, 0.025, C3('#9aa0a4'));
          signs.boards.push({ s: s2, d, dist }); });
      }
      const g2 = new THREE.BufferGeometry(); g2.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g2.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3)); g2.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g2.setIndex(idx);
      const m = patchMat(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.62, metalness: 0 }), 'signs', U, { noBaked: true }); track(m);
      addMesh(g2, m, { name: 'signs', cast: true }); stats.brakeBoards = signs.boards.length;
    }
    // emit merged structure meshes (one per material)
    const structureMeshes = []; let railTiles = [];
    for (const k in GB) {
      const B = GB[k]; if (!B.i.length) continue;
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(B.p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(B.n, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(B.u, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(B.c, 3)); g.setIndex(B.i); g.computeBoundingSphere();
      const o = { name: 'struct-' + k, cast: k !== 'glow' && k !== 'glass', receive: k !== 'glow' };
      if (B.t) { railTiles = addTiled(g, SM[k], B.t, o); structureMeshes.push(...railTiles); } else structureMeshes.push(addMesh(g, SM[k], o)); // the Armco W-beams run the whole lap: tiled
      stats.structTris = (stats.structTris || 0) + B.i.length / 3;
    }
    // Tricolore (animated in update)
    let flagGeo = null;
    if (flag) {
      const nu = 14, nv = 8, pos = new Float32Array(nu * nv * 3), col = []; const idx = [];
      for (let v = 0; v < nv; v++) for (let u = 0; u < nu; u++) { const c = u < nu / 3 ? C3('#009246') : u < 2 * nu / 3 ? C3('#f4f5f0') : C3('#ce2b37'); col.push(...c); }
      for (let v = 0; v < nv - 1; v++) for (let u = 0; u < nu - 1; u++) { const a = v * nu + u, b = a + 1, c = a + nu, d = c + 1; idx.push(a, b, c, b, d, c); }
      flagGeo = new THREE.BufferGeometry(); flagGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); flagGeo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); flagGeo.setIndex(idx);
      const fm = patchMat(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.8, side: THREE.DoubleSide }), 'flag', U, { noBaked: true }); track(fm);
      const mesh = new THREE.Mesh(flagGeo, fm); mesh.frustumCulled = false; mesh.castShadow = true; mesh.name = 'tricolore'; scene.add(mesh); track(flagGeo);
      flag.nu = nu; flag.nv = nv;
    }
    const windDir = new V3(sunDir.x, 0, sunDir.z).normalize().negate(); // evening breeze from the west, flag streams east
    function updateFlag(t) {
      if (!flagGeo) return; const pa = flagGeo.attributes.position; const { nu, nv, w, h } = flag; const wx = windDir.x, wz = windDir.z;
      for (let v = 0; v < nv; v++) for (let u = 0; u < nu; u++) { const fu = u / (nu - 1), fv = v / (nv - 1); const wave = Math.sin(fu * 5.5 - t * 6.2 + fv * 0.8) * 0.16 * fu + Math.sin(fu * 9 - t * 9.1) * 0.05 * fu;
        const x = flag.x + wx * fu * w - wz * wave, z = flag.z + wz * fu * w + wx * wave, y = flag.y - fv * h - fu * fu * 0.18; pa.setXYZ(v * nu + u, x, y, z); }
      pa.needsUpdate = true; flagGeo.computeVertexNormals();
    }
    updateFlag(0);

    // ═══════════════════════ vegetation: Lombardy poplars (pioppi cipressini), Italian cypresses, broadleaves, hedges ═══════════════════════
    // Geometry: displaced lathes (poplar / cypress) and noise-displaced icosphere clusters (broadleaf / shrub), with baked AO in the
    // vertex colour; a leafy micro-normal + back-lit translucency shader. Near trees are split into spatial tiles (culling, live shadows).
    const TREES = { poplar: [], cypress: [], broad: [], shrub: [] };
    {
      const trR = rng(2027);
      const PAL = { poplar: ['#6f7b35', '#7d8439', '#8d8b3b', '#627532', '#747f37', '#9a8d3c'], cypress: ['#35432a', '#2e3c26', '#3b4a2d'], broad: ['#5b6c2d', '#677735', '#506329', '#7b7c36', '#6c602d', '#5f6f31'], shrub: ['#5e6b31', '#6b7437', '#56652d'] };
      const tint = (sp) => { const c = new THREE.Color(PAL[sp][Math.floor(trR() * PAL[sp].length)]); const j = 0.88 + trR() * 0.24; return [c.r * j, c.g * j, c.b * j * (0.9 + trR() * 0.2)]; };
      const trackClear = (x, z, rad) => {
        if (!core.nearest(x, z, core.gridFar, 52)) return true;
        for (let ly = 0; ly < 2; ly++) { const i = core.NS.i[ly]; if (i < 0) continue; const dist = core.NS.dist[ly]; const left = core.lateral(x, z, i, core.NS.t[ly]) < 0;
          let B = (left ? core.BL : core.BR)[i]; if (!(B > 0) || (left && core.PIT[i] > 0.5)) B = core.HW[i] + 44;
          if (dist < Math.max(B + 5 + rad, 17 + rad)) return false; }
        return true;
      };
      const plant = (sp, x, z, h, w, rad) => { rad = rad === undefined ? w * 0.45 : rad; if (!trackClear(x, z, rad) || inRects(x, z, rad)) return false; if (Math.hypot(x - core.crossX, z - core.crossZ) < 60) return false;
        TREES[sp].push({ x, y: core.surfaceHeight(x, z).h - 0.25, z, h, w, rot: trR() * 6.283, c: tint(sp) }); return true; };
      // (a) the park boundary: a continuous row of poplars, with a clipped hedge inside it along most of the perimeter
      { let acc = 0, next = 0, hedgeOn = true, hedgeNext = 0; for (let k = 1; k < parkEdge.length; k++) { const a = parkEdge[k - 1], b = parkEdge[k]; const seg = Math.hypot(b[0] - a[0], b[1] - a[1]); acc += seg;
          if (acc >= next) { next = acc + 8 + trR() * 1.6; if (trR() > 0.07) plant('poplar', b[0] + (trR() - 0.5) * 1.6, b[1] + (trR() - 0.5) * 1.6, 17.5 + trR() * 10, 3.0 + trR() * 1.8, 1.5); }
          if (acc >= hedgeNext) { hedgeNext = acc + 3.6; if (trR() < 0.012) hedgeOn = !hedgeOn; if (hedgeOn) { const cx = (hull.reduce((s, q) => s + q[0], 0) / hull.length), cz = (hull.reduce((s, q) => s + q[1], 0) / hull.length); const dx = cx - b[0], dz = cz - b[1], dl = Math.hypot(dx, dz); plant('shrub', b[0] + dx / dl * 5 + (trR() - 0.5), b[1] + dz / dl * 5 + (trR() - 0.5), 2.1 + trR() * 0.9, 3.9 + trR() * 1.3, 1.2); } } } }
      // (b) infield: clumps of oaks / planes, and a few cypress groups
      for (let k = 0, made = 0; k < 400 && made < 34; k++) {
        const x = bb.x0 + trR() * (bb.x1 - bb.x0), z = bb.z0 + trR() * (bb.z1 - bb.z0); if (hullDist(x, z) > -14 || !trackClear(x, z, 10)) continue; made++;
        if (made % 6 === 0) { const a = trR() * 3.14, n = 3 + Math.floor(trR() * 3); for (let q = 0; q < n; q++) plant('cypress', x + Math.cos(a) * q * 3.4, z + Math.sin(a) * q * 3.4, 12 + trR() * 5, 2.1 + trR() * 0.6); }
        else { const n = 2 + Math.floor(trR() * 5); for (let q = 0; q < n; q++) { const a = trR() * 6.283, r2 = q === 0 ? 0 : 6 + trR() * 9; plant('broad', x + Math.cos(a) * r2, z + Math.sin(a) * r2, 9 + trR() * 6, 8 + trR() * 5); } }
      }
      // (c) la Villa: a cypress avenue (viale di cipressi) leading to the house, garden trees
      const Vf = core.features.villa;
      if (Vf) { const F = FR(Vf.x, Vf.y, Vf.z, Vf.rot); for (let q = 0; q < 8; q++) for (const sz of [-7, 5]) { const p = Wp(F, -22 - q * 9.5, 0, sz); TREES.cypress.push({ x: p[0], y: core.surfaceHeight(p[0], p[2]).h - 0.25, z: p[2], h: 13 + trR() * 4, w: 2.2 + trR() * 0.5, rot: trR() * 6.28, c: tint('cypress') }); }
        for (const [lx, lz] of [[14, 30], [-14, 31], [25, 15], [27, -9], [-3, 42], [4, 55]]) { const p = Wp(F, lx, 0, lz); TREES.broad.push({ x: p[0], y: core.surfaceHeight(p[0], p[2]).h - 0.25, z: p[2], h: 11 + trR() * 5, w: 10 + trR() * 4, rot: trR() * 6.28, c: tint('broad') }); }
        for (const lx of [-4.2, 4.2]) { const p = Wp(F, lx, 0, -12.5); TREES.cypress.push({ x: p[0], y: core.surfaceHeight(p[0], p[2]).h - 0.25, z: p[2], h: 9 + trR() * 2, w: 1.8, rot: trR() * 6.28, c: tint('cypress') }); }
        if (landDraw) { const { g, tp, W2P } = landDraw; const a = Wp(F, -12, 0, -1), b = Wp(F, -104, 0, -1); g.strokeStyle = '#c8bb97'; g.lineWidth = 4.2 * W2P; g.lineCap = 'round'; g.beginPath(); g.moveTo(...tp(a[0], a[2])); g.lineTo(...tp(b[0], b[2])); g.stroke();
          const c0 = Wp(F, 0, 0, 0); g.fillStyle = '#c3b692'; g.beginPath(); g.ellipse(...tp(c0[0], c0[2]), 30 * W2P, 30 * W2P, 0, 0, 7); g.fill(); landDraw.tex.needsUpdate = true; } }
      // (d) a line of cypresses behind the pit building
      { const P = core.features.pit; const F = FR(P.x, P.y, P.z, P.rot); for (let q = 0; q < 12; q++) { const p = Wp(F, P.depth / 2 + 9, 0, -P.len / 2 + 6 + q * 11); TREES.cypress.push({ x: p[0], y: core.surfaceHeight(p[0], p[2]).h - 0.25, z: p[2], h: 12 + trR() * 4, w: 2.2 + trR() * 0.5, rot: trR() * 6.28, c: tint('cypress') }); } }
      // (e) the countryside: poplar rows along the strade bianche, hedgerows between strips, oaks around farms and in the fields
      const outPark = (x, z) => hullDist(x, z) > PARK_OFF + 12;
      for (const [A, B] of croads) {
        const mx = (A[0] + B[0]) / 2, mz = (A[1] + B[1]) / 2; if (Math.hypot(mx, mz) > 2500 || trR() > 0.42) continue;
        const dx = B[0] - A[0], dz = B[1] - A[1], L2 = Math.hypot(dx, dz); const nx = -dz / L2, nz = dx / L2; const side = trR() < 0.5 ? -5 : 5; const sp = trR() < 0.85 ? 'poplar' : 'broad';
        let gap = 0; for (let t = 4; t < L2 - 4; t += sp === 'poplar' ? 8.2 : 13) { if (gap > 0) { gap -= 8; continue; } if (trR() < 0.02) gap = 30 + trR() * 120; if (trR() < 0.1) continue;
          const x = A[0] + dx * t / L2 + nx * side, z = A[1] + dz * t / L2 + nz * side; if (!outPark(x, z) || inRects(x, z, 3)) continue;
          if (sp === 'poplar') TREES.poplar.push({ x, y: core.T0(x, z) - 0.25, z, h: 19 + trR() * 8, w: 3.4 + trR() * 1.2, rot: trR() * 6.28, c: tint('poplar') });
          else TREES.broad.push({ x, y: core.T0(x, z) - 0.25, z, h: 9 + trR() * 5, w: 8 + trR() * 4, rot: trR() * 6.28, c: tint('broad') }); }
      }
      for (const f of fields) {
        const c0 = f2w(f.a + f.w / 2, f.b + f.h / 2); if (Math.hypot(c0[0], c0[1]) > 1700 || trR() > 0.075) continue;
        const along = f.w > f.h; const L2 = along ? f.w : f.h; const e0 = along ? [f.a, f.b] : [f.a, f.b]; const dir = along ? [1, 0] : [0, 1];
        for (let t = 3; t < L2 - 3; t += 6) { if (trR() < 0.15) continue; const p = f2w(e0[0] + dir[0] * t, e0[1] + dir[1] * t); if (!outPark(p[0], p[1]) || inRects(p[0], p[1], 3)) continue;
          if (trR() < 0.16) TREES.broad.push({ x: p[0], y: core.T0(p[0], p[1]) - 0.25, z: p[1], h: 8 + trR() * 6, w: 7 + trR() * 4, rot: trR() * 6.28, c: tint('broad') });
          else TREES.shrub.push({ x: p[0], y: core.T0(p[0], p[1]) - 0.2, z: p[1], h: 2.4 + trR() * 1.6, w: 3.2 + trR() * 1.6, rot: trR() * 6.28, c: tint('shrub') }); }
      }
      for (const fm of core.features.farms) {
        const n = 5 + Math.floor(trR() * 6); for (let q = 0; q < n; q++) { const a = trR() * 6.283, r2 = 20 + trR() * 30; const x = fm.x + Math.cos(a) * r2, z = fm.z + Math.sin(a) * r2; if (inRects(x, z, 3) || !outPark(x, z)) continue; TREES.broad.push({ x, y: core.T0(x, z) - 0.25, z, h: 10 + trR() * 7, w: 9 + trR() * 5, rot: trR() * 6.28, c: tint('broad') }); }
        if (trR() < 0.55) { const F = FR(fm.x, fm.y, fm.z, fm.rot); const sp = trR() < 0.6 ? 'poplar' : 'cypress'; for (let q = 0; q < 9; q++) { const p = Wp(F, -30 + q * 8, 0, 26); if (!outPark(p[0], p[2])) continue; TREES[sp].push({ x: p[0], y: core.T0(p[0], p[2]) - 0.25, z: p[2], h: sp === 'poplar' ? 20 + trR() * 6 : 12 + trR() * 4, w: sp === 'poplar' ? 3.6 + trR() : 2.2 + trR() * 0.5, rot: trR() * 6.28, c: tint(sp) }); } }
      }
      for (let k = 0, made = 0; k < 600 && made < 70; k++) { const a = trR() * 6.283, r2 = 450 + trR() * 1700; const x = Math.cos(a) * r2, z = Math.sin(a) * r2; if (!outPark(x, z) || inRects(x, z, 8)) continue; made++; TREES.broad.push({ x, y: core.T0(x, z) - 0.25, z, h: 12 + trR() * 7, w: 12 + trR() * 6, rot: trR() * 6.28, c: tint('broad') }); }
    }
    // tree geometry (reference sizes; instances scale to their own h / w)
    // near LOD: trunk + a dark solid inner core + alpha-tested leaf-cluster cards on the crown envelope, shaded with crown-radial
    // normals (one soft volume with a lit and a shadow side, like a real canopy); far LOD: noise-cut displaced lathes / blobs.
    // aBark (vertex kind): 0 blob foliage (noise cut-outs), 1 bark, 2 leaf card (atlas alpha), 3 solid inner core
    const REF = { poplar: { h: 24, w: 4.2 }, cypress: { h: 15, w: 2.5 }, broad: { h: 13, w: 11 }, shrub: { h: 3, w: 3.6 } };
    // leaf-cluster atlas, 2×2 cells of 256 px: 0 broadleaf (oak / plane), 1 poplar, 2 cypress spray, 3 opaque (bark, blobs, cores)
    const leafTex = (() => {
      const S = 256, cv = document.createElement('canvas'); cv.width = cv.height = 2 * S; const g = cv.getContext('2d'); const r = rng(1929);
      g.fillStyle = '#ffffff'; g.fillRect(S, S, S, S);
      const leaf = (x, y, len, wid, ang, l) => { g.save(); g.translate(x, y); g.rotate(ang); const c = Math.round(clamp(l, 0, 1) * 255); g.fillStyle = `rgb(${c},${c},${c})`;
        g.beginPath(); g.moveTo(-len / 2, 0); g.quadraticCurveTo(-len * 0.1, -wid, len / 2, 0); g.quadraticCurveTo(-len * 0.1, wid, -len / 2, 0); g.fill(); g.restore(); };
      const cluster = (ox, oy, n, len, wid, sx, sy, twigs) => {
        g.save(); g.beginPath(); g.rect(ox + 2, oy + 2, S - 4, S - 4); g.clip(); const cx = ox + S / 2, cy = oy + S / 2;
        g.strokeStyle = 'rgb(74,64,50)'; g.lineWidth = 1.7; for (let k = 0; k < twigs; k++) { const a = r() * 6.283; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a) * S * 0.38 * sx, cy + Math.sin(a) * S * 0.38 * sy); g.stroke(); }
        for (let k = 0; k < n; k++) { const a = r() * 6.283, rr = Math.pow(r(), 0.62) * 0.45; const depth = 1 - rr / 0.45;
          leaf(cx + Math.cos(a) * rr * S * sx, cy + Math.sin(a) * rr * S * sy, len * (0.7 + 0.6 * r()), wid * (0.7 + 0.6 * r()), a + (r() - 0.5) * 1.8, 0.66 + 0.34 * r() - 0.2 * depth); }
        g.restore(); };
      cluster(0, 0, 170, 30, 11, 1, 1, 7); cluster(S, 0, 260, 21, 10, 1, 1, 6); cluster(0, S, 1400, 11, 3.2, 0.62, 1, 0);
      const img = g.getImageData(0, 0, 2 * S, 2 * S); const d = new Uint8Array(img.data.buffer.slice(0));
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] < 100) { d[i] = d[i + 1] = d[i + 2] = 200; } // dilate colour under the cut-out (no dark mip fringes)
      const t = new THREE.DataTexture(d, 2 * S, 2 * S, THREE.RGBAFormat); t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = Math.min(4, aniso); t.needsUpdate = true;
      return track(t);
    })();
    const SHAPE = {
      poplar: (t) => Math.sqrt(smooth(0, 0.14, t)) * (1 - 0.32 * t) * Math.sqrt(Math.max(0, 1 - smooth(0.62, 1.0, t) * 0.97)),
      cypress: (t) => Math.pow(Math.max(0, Math.sin(Math.PI * Math.pow(t, 0.86))), 0.62) * (1 - 0.15 * t),
    };
    function treeGeo(sp, lod) {
      const pos = [], col = [], bark = [], idx = []; const barkC = [0.085, 0.07, 0.058];
      const vtx = (x, y, z, c, b) => { pos.push(x, y, z); if (b === 1) col.push(...barkC); else col.push(c, c, c); bark.push(b); return pos.length / 3 - 1; };
      const trunk = (r0, r1, h, segs) => { const base = pos.length / 3; for (let k = 0; k <= 1; k++) for (let s = 0; s < segs; s++) { const a = s / segs * 6.283; const r = k ? r1 : r0; vtx(Math.cos(a) * r, k * h - 0.3, Math.sin(a) * r, 1, 1); }
        for (let s = 0; s < segs; s++) { const a = base + s, b = base + (s + 1) % segs, c = a + segs, d = b + segs; idx.push(a, c, b, b, c, d); } };
      const lathe = (y0, y1, rMax, shape, segs, rings, dA, dF, seed, kind, aoK) => { const base = pos.length / 3;
        for (let k = 0; k <= rings; k++) { const t = k / rings; const y = lerp(y0, y1, t); const r = rMax * shape(t);
          for (let s = 0; s < segs; s++) { const a = (s + (k % 2) * 0.5) / segs * 6.283; let x = Math.cos(a) * r, z = Math.sin(a) * r;
            const n1 = noise3(Math.cos(a) * 1.6 + seed, y * dF, Math.sin(a) * 1.6) - 0.5, n2 = noise3(Math.cos(a) * 4 + 9, y * dF * 2.7, Math.sin(a) * 4 + seed) - 0.5;
            const n3 = noise3(Math.cos(a) * 9 + seed, y * dF * 6.5, Math.sin(a) * 9) - 0.5; const f = 1 + dA * (2.2 * n1 + 0.9 * n2 + 0.7 * n3) * (0.6 + 0.4 * t); x *= f; z *= f; const ao = (0.42 + 0.58 * Math.pow(t, 0.55)) * clamp(0.78 + 1.1 * n1 + 0.6 * n3, 0.45, 1.15);
            vtx(x, y + n2 * 0.4, z, ao * aoK, kind); } }
        for (let k = 0; k < rings; k++) for (let s = 0; s < segs; s++) { const a = base + k * segs + s, b = base + k * segs + (s + 1) % segs, c = a + segs, d = b + segs; idx.push(a, c, b, b, c, d); } };
      const puffs = (list, detail, dA, crownC, kind, aoK) => {
        for (const [cx, cy, cz, r] of list) {
          let g = new THREE.IcosahedronGeometry(1, detail); g.deleteAttribute('normal'); g.deleteAttribute('uv'); g = mergeVertices(g);
          const p = g.attributes.position; const base = pos.length / 3; const seed = cx * 3.1 + cz * 1.7;
          for (let v = 0; v < p.count; v++) { const ux = p.getX(v), uy = p.getY(v), uz = p.getZ(v); const n1 = noise3(ux * 1.8 + seed, uy * 1.8, uz * 1.8) - 0.5, n2 = noise3(ux * 4.5, uy * 4.5 + seed, uz * 4.5) - 0.5;
            const f = 1 + dA * (2 * n1 + 0.8 * n2); const x = cx + ux * r * f, y = cy + uy * r * 0.84 * f, z = cz + uz * r * f;
            const ox = x - crownC[0], oy = y - crownC[1], oz = z - crownC[2]; const ol = Math.hypot(ox, oy, oz) || 1; const outw = (ux * ox + uy * oy + uz * oz) / ol;
            const ao = clamp((0.5 + 0.35 * (y - crownC[1] + crownC[3]) / (2 * crownC[3])) * (0.72 + 0.34 * outw) * (0.85 + 0.6 * n1), 0.3, 1.15); vtx(x, y, z, ao * aoK, kind); }
          const ii = g.index; for (let q = 0; q < ii.count; q += 3) idx.push(base + ii.getX(q), base + ii.getX(q + 1), base + ii.getX(q + 2)); g.dispose(); }
      };
      const near = lod === 0;
      const BROAD_NEAR = [[0.3, 11.2, 0.2, 2.5], [2.2, 10.2, 1.6, 2.3], [-2.0, 10.4, 1.2, 2.4], [0.9, 10.0, -2.3, 2.3], [-1.8, 9.8, -1.9, 2.3], [4.0, 8.4, 0.2, 2.3], [-4.1, 8.3, 0.9, 2.4], [1.2, 8.1, 3.9, 2.3], [-0.9, 7.9, -4.0, 2.4], [3.0, 6.6, -2.8, 2.3], [-3.2, 6.4, 2.9, 2.3], [2.6, 6.1, 2.6, 2.1], [-2.7, 6.2, -2.5, 2.2], [0.2, 5.4, 0.2, 2.9]];
      const BROAD_FAR = [[0, 9.6, 0, 3.9], [1.9, 7.0, 1.2, 4.0], [-1.9, 7.0, -1.2, 4.0]], SHRUB_FAR = [[0, 1.4, 0, 1.75], [0.9, 1.2, 0.3, 1.3]];
      if (!near) {
        if (sp === 'poplar') { trunk(0.32, 0.16, 7, 3); lathe(1.0, 24.4, 2.55, SHAPE.poplar, 5, 7, 0.14, 0.42, 3.7, 0, 1); }
        else if (sp === 'cypress') { trunk(0.22, 0.12, 3, 3); lathe(0.3, 15.3, 1.45, SHAPE.cypress, 8, 9, 0.07, 0.9, 8.1, 0, 1); }
        else if (sp === 'broad') { trunk(0.42, 0.24, 5.2, 4); puffs(BROAD_FAR.map(([x, y, z, rr]) => [x, y, z, rr * 1.12]), 0, 0.12, [0, 7.6, 0, 4.4], 0, 1); }
        else puffs(SHRUB_FAR.map(([x, y, z, rr]) => [x, y, z, rr * 1.1]), 0, 0.18, [0, 1.4, 0, 1.4], 0, 1);
      } else {
        // solid cores: 16-sided lathes (a long TV lens magnifies an 8-sided core's straight facet edges between the cards)
        if (sp === 'poplar') { trunk(0.32, 0.16, 7, 7); lathe(1.6, 21.0, 1.35, SHAPE.poplar, 16, 10, 0.1, 0.42, 3.7, 3, 0.55); }
        else if (sp === 'cypress') { trunk(0.22, 0.12, 3, 6); lathe(0.8, 12.9, 0.95, SHAPE.cypress, 16, 9, 0.06, 0.9, 8.1, 3, 0.75); }
        else if (sp === 'broad') { trunk(0.42, 0.24, 6.2, 7); for (const [a, e] of [[0.4, 0.9], [2.5, 0.8], [4.4, 0.85]]) { const base = pos.length / 3; const bx = Math.cos(a) * 2.6, bz = Math.sin(a) * 2.6; // three main limbs
            for (const [x, y, z, rr] of [[0, 4.4, 0, 0.2], [bx, 4.4 + 2.6 * e, bz, 0.09]]) for (let s = 0; s < 4; s++) { const aa = s / 4 * 6.283; vtx(x + Math.cos(aa) * rr, y, z + Math.sin(aa) * rr, 1, 1); }
            for (let s = 0; s < 4; s++) { const p0 = base + s, p1 = base + (s + 1) % 4, p2 = p0 + 4, p3 = p1 + 4; idx.push(p0, p2, p1, p1, p2, p3); } }
          puffs(BROAD_FAR.map(([x, y, z, rr]) => [x * 0.7, y + 0.9, z * 0.7, rr * 0.42]), 1, 0.1, [0, 7.6, 0, 4.4], 3, 0.55); } // core at 70 %: the cards always cover its outline
        else puffs(SHRUB_FAR.map(([x, y, z, rr]) => [x, y * 0.95, z, rr * 0.8]), 0, 0.1, [0, 1.4, 0, 1.4], 3, 0.5);
      }
      const g0 = new THREE.BufferGeometry(); g0.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g0.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g0.setAttribute('aBark', new THREE.Float32BufferAttribute(bark, 1));
      g0.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3 * 2).fill(0.75), 2)); g0.setIndex(idx); g0.computeVertexNormals();
      const dense = sp === 'cypress' ? 1 : 0; g0.setAttribute('aDense', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3).fill(dense), 1)); // scale-leaf cypress: dense, barely translucent
      // soften blob normals towards the crown radial (reads as one mass, not a pile of balls) and tilt them up (sky-lit tops)
      const cy = sp === 'broad' ? 7.6 : sp === 'shrub' ? 1.3 : null;
      const radial = (x, y, z, out) => { let rx = x, ry = cy === null ? 0.25 + 1.4 * smooth(0.8, 1.0, y / REF[sp].h) : (y - cy) * 0.9, rz = z; const rl = Math.hypot(rx, ry, rz) || 1; out[0] = rx / rl; out[1] = ry / rl + 0.12; out[2] = rz / rl; const l2 = Math.hypot(out[0], out[1], out[2]); out[0] /= l2; out[1] /= l2; out[2] /= l2; return out; };
      { const P = g0.attributes.position, Nn = g0.attributes.normal; const rv = [0, 0, 0];
        for (let v = 0; v < P.count; v++) { if (bark[v] === 1) continue; radial(P.getX(v), P.getY(v), P.getZ(v), rv); let nx = Nn.getX(v) * 0.55 + rv[0] * 0.45, ny = Nn.getY(v) * 0.55 + rv[1] * 0.45, nz = Nn.getZ(v) * 0.55 + rv[2] * 0.45; const nl = Math.hypot(nx, ny, nz) || 1; Nn.setXYZ(v, nx / nl, ny / nl, nz / nl); } }
      if (!near) { g0.computeBoundingSphere(); return g0; }
      // ── leaf cards
      const r = rng(sp.length * 131 + 7); const cp = [], cn = [], cc = [], cb = [], cu = [], ci = []; const rv = [0, 0, 0];
      const card = (cx2, cy2, cz2, nx, ny, nz, size, cell, ao) => {
        let l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
        let ax = r() - 0.5, ay = r() - 0.5, az = r() - 0.5; const dp = ax * nx + ay * ny + az * nz; ax -= nx * dp; ay -= ny * dp; az -= nz * dp; l = Math.hypot(ax, ay, az) || 1; ax /= l; ay /= l; az /= l;
        const bx = ny * az - nz * ay, by = nz * ax - nx * az, bz = nx * ay - ny * ax; const h = size / 2, base = cp.length / 3, u0 = (cell % 2) * 0.5, v0 = Math.floor(cell / 2) * 0.5;
        for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const px = cx2 + (ax * su + bx * sv) * h, py = cy2 + (ay * su + by * sv) * h, pz = cz2 + (az * su + bz * sv) * h;
          cp.push(px, py, pz); radial(px, py, pz, rv); cn.push(rv[0], rv[1], rv[2]); cc.push(ao, ao, ao); cb.push(2); cu.push(u0 + 0.004 + (su + 1) * 0.246, v0 + 0.004 + (sv + 1) * 0.246); }
        ci.push(base, base + 1, base + 2, base, base + 2, base + 3); };
      if (sp === 'poplar' || sp === 'cypress') {
        const P = sp === 'poplar' ? { y0: 1.2, y1: 24, R: 2.0, n: 440, s0: 1.5, s1: 2.3, cell: 1 } : { y0: 0.5, y1: 15, R: 1.25, n: 560, s0: 0.62, s1: 0.95, cell: 2 };
        for (let k = 0; k < P.n; k++) {
          let t = 0, R = 0; for (let tries = 0; tries < 8; tries++) { t = 0.02 + 0.97 * r(); R = P.R * SHAPE[sp](t); if (r() < R / P.R + 0.15) break; }
          const a = r() * 6.283, f = 0.5 + 0.55 * Math.sqrt(r()), y = lerp(P.y0, P.y1, t); const x = Math.cos(a) * R * f, z = Math.sin(a) * R * f;
          const ao = (0.5 + 0.5 * f) * (0.55 + 0.45 * Math.pow(t, 0.5)); const tip = t > 0.92 ? 0.6 : 1;
          card(x, y, z, Math.cos(a) + (r() - 0.5) * 1.3, 0.3 + (r() - 0.5) * 1.3, Math.sin(a) + (r() - 0.5) * 1.3, lerp(P.s0, P.s1, r()) * tip, P.cell, ao);
        }
      } else {
        const lobes = sp === 'broad' ? BROAD_NEAR : [[0, 1.55, 0, 1.6], [1.1, 1.3, 0.35, 1.3], [-1.0, 1.25, -0.35, 1.35]]; const n = sp === 'broad' ? 420 : 80; const C = sp === 'broad' ? [0, 7.6, 0, 4.4] : [0, 1.4, 0, 1.4];
        const wsum = lobes.reduce((s2, q) => s2 + q[3] * q[3], 0);
        for (let k = 0; k < n; k++) {
          let v = r() * wsum, L = lobes[0]; for (const q of lobes) { v -= q[3] * q[3]; if (v <= 0) { L = q; break; } }
          let dx = r() * 2 - 1, dy = r() * 2 - 1, dz = r() * 2 - 1; const dl = Math.hypot(dx, dy, dz) || 1; dx /= dl; dy /= dl; dz /= dl; if (dy < -0.8) dy = -dy * 0.5;
          const f = 0.6 + 0.45 * Math.sqrt(r()); const x = L[0] + dx * L[3] * f, y = L[1] + dy * L[3] * 0.84 * f, z = L[2] + dz * L[3] * f;
          const ox = x - C[0], oy = y - C[1], oz = z - C[2]; const outw = Math.hypot(ox, oy * 1.2, oz) / (C[3] * 1.25);
          const ao = clamp((0.45 + 0.55 * outw) * (0.7 + 0.3 * (y - C[1] + C[3]) / (2 * C[3])), 0.3, 1.1);
          card(x, y, z, dx + (r() - 0.5) * 1.2, dy + (r() - 0.5) * 1.2 + 0.2, dz + (r() - 0.5) * 1.2, sp === 'broad' ? lerp(1.9, 2.8, r()) : lerp(0.9, 1.3, r()), 0, ao);
        }
      }
      const g1 = new THREE.BufferGeometry(); g1.setAttribute('position', new THREE.Float32BufferAttribute(cp, 3)); g1.setAttribute('normal', new THREE.Float32BufferAttribute(cn, 3)); g1.setAttribute('color', new THREE.Float32BufferAttribute(cc, 3));
      g1.setAttribute('aBark', new THREE.Float32BufferAttribute(cb, 1)); g1.setAttribute('uv', new THREE.Float32BufferAttribute(cu, 2)); g1.setIndex(ci);
      g1.setAttribute('aDense', new THREE.Float32BufferAttribute(new Float32Array(cb.length).fill(dense), 1));
      const g = mergeGeometries([g0, g1]); g0.dispose(); g1.dispose(); g.computeBoundingSphere(); return g;
    }
    const TREE_BEGIN = /* glsl */`#ifdef USE_INSTANCING
{ vec3 ip = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
  float h1 = fract(sin(dot(ip.xz, vec2(12.9898, 78.233))) * 43758.5453), h2 = fract(h1 * 17.13 + 0.31);
  float yy = max(transformed.y, 0.0) / 20.0; float k = yy * yy * (abs(aBark - 1.0) < 0.5 ? 0.2 : 1.0);
  float sw = sin(uTime * (0.9 + 0.5 * h2) + h1 * 6.283) * 0.05 + sin(uTime * 2.3 + h2 * 9.0) * 0.015;
  if (aBark > 1.5 && aBark < 2.5) sw += sin(uTime * 3.1 + dot(transformed, vec3(1.7, 0.9, 1.3))) * 0.012 / max(k, 0.05) * yy; // leaf flutter
  transformed.x += ((h1 - 0.5) * 1.5 + sw) * k; transformed.z += ((h2 - 0.5) * 1.5 + sw * 0.6) * k; }
#endif`;
    const matTree = patchMat(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, map: leafTex, alphaTest: 0.42, roughness: 0.82, metalness: 0, side: THREE.DoubleSide, alphaToCoverage: true }), 'tree', U, {
      noBaked: true,
      vsDecl: 'attribute float aBark; attribute float aDense; varying float vBark; varying float vDense; uniform float uTime;', vsBegin: TREE_BEGIN, vsMain: 'vBark = aBark; vDense = aDense;\n#ifdef USE_COLOR\n vColor.xyz = mix(vColor.xyz, color.xyz, abs(aBark - 1.0) < 0.5 ? 1.0 : 0.0);\n#endif',
      fsDecl: /* glsl */`varying float vBark; varying float vDense; float gLeaf = 0.5;
        float tHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
        float tNoise(vec3 x) { vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(tHash(i), tHash(i + vec3(1.0, 0.0, 0.0)), f.x), mix(tHash(i + vec3(0.0, 1.0, 0.0)), tHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
                     mix(mix(tHash(i + vec3(0.0, 0.0, 1.0)), tHash(i + vec3(1.0, 0.0, 1.0)), f.x), mix(tHash(i + vec3(0.0, 1.0, 1.0)), tHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z); }`,
      // far blobs: alpha-to-coverage cut-outs that open up towards the silhouette; near cards: atlas alpha + clump-scale tint variation
      fsMap: /* glsl */`if (vBark < 0.5) {
          float ndv = abs(dot(normalize(vNormal), normalize(vViewPosition)));
          float cl = tNoise(vPW * 2.4) * 0.6 + tNoise(vPW * 6.3 + 5.1) * 0.4;
          float edge = 1.0 - smoothstep(0.05, 0.8, ndv);
          float thr = gl_FrontFacing ? 0.1 + 0.52 * edge : 0.3;
          float a = smoothstep(thr - 0.06, thr + 0.06, cl);
          if (a < 0.03) discard;
          diffuseColor.a = a; gLeaf = cl;
          float fine = tNoise(vPW * 13.0 + 2.3);
          diffuseColor.rgb *= (0.86 + 0.2 * smoothstep(thr, thr + 0.32, cl)) * (0.95 + 0.1 * fine); // soft, low-contrast clumps
          if (!gl_FrontFacing) diffuseColor.rgb *= 0.62;
        } else if (vBark > 1.5 && vBark < 2.5) {
          float cv = tNoise(vPW * 0.55 + 3.7) * 0.6 + tNoise(vPW * 1.9) * 0.4; gLeaf = cv;
          // keep the cut-out coverage stable down the mip chain (alpha averages towards 0.5 in small mips → ghostly crowns)
          vec2 tuv = vMapUv * 512.0; vec2 tdx = dFdx(tuv), tdy = dFdy(tuv); float mlod = max(0.0, 0.5 * log2(max(dot(tdx, tdx), dot(tdy, tdy))));
          diffuseColor.a = clamp(diffuseColor.a * (1.0 + 0.32 * mlod), 0.0, 1.0);
          diffuseColor.rgb *= 1.25 * (0.72 + 0.56 * cv);
        } else if (vBark > 2.5) { diffuseColor.rgb *= 0.8; }`,
      fsNormal: /* glsl */`if (vBark < 0.5) { vec3 q = vPW * 3.3; vec3 nz = vec3(tNoise(q), tNoise(q + 11.3), tNoise(q + 27.1)) - 0.5; normal = normalize(normal + (mat3(viewMatrix) * nz) * 0.75); }
        else if (vBark > 1.5) { normal = normalize(vNormal); if (vBark < 2.5) { vec3 q = vPW * 1.6; vec3 nz = vec3(tNoise(q), tNoise(q + 11.3), tNoise(q + 27.1)) - 0.5; normal = normalize(normal + (mat3(viewMatrix) * nz) * 0.9); } }`,
      // back-lit leaf transmission (yellow-green), and a much weaker, rougher sheen than the default dielectric F0 on leaves
      fsLight: /* glsl */`if (vBark < 0.5 || (vBark > 1.5 && vBark < 2.5)) { vec3 Vw = normalize(cameraPosition - vPW); float bt = pow(clamp(dot(-Vw, uSunDir), 0.0, 1.0), 5.0); reflectedLight.directDiffuse += diffuseColor.rgb * mix(vec3(0.95, 1.0, 0.45), vec3(0.8, 0.9, 0.6), vDense) * uSunCol * 0.38 * mix(1.0, 0.22, vDense) * bt * (0.3 + 0.7 * gLeaf); }
        if (abs(vBark - 1.0) > 0.5) { reflectedLight.directSpecular *= 0.3; reflectedLight.indirectSpecular *= 0.45; }`,
    });
    track(matTree); matTree.userData.noAO = true; // GTAO's override-material prepass knows neither the wind lean nor the cut-outs → ghost halos
    const matTreeDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: leafTex, alphaTest: 0.42 }); track(matTreeDepth);
    matTreeDepth.onBeforeCompile = (sh) => { sh.uniforms.uTime = U.uTime; sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aBark; uniform float uTime;').replace('#include <begin_vertex>', '#include <begin_vertex>\n' + TREE_BEGIN); };
    matTreeDepth.customProgramCacheKey = () => 'pista-tree-depth';
    // Trees beyond the NEAR box exist only as far blobs. A long trackside lens (fov 2.2–6°) magnifies them up to 16×, so the far trees
    // inside its frustum and within the zoom-scaled LOD distance swap to the near geometry, instance by instance (updateFarHi):
    // the far instance is collapsed to a point and a copy is drawn in a small near-LOD overlay mesh per species.
    // One far mesh per species would span the whole countryside (bounding sphere ≈ 3 km: it contains every camera, so it is never
    // frustum-culled and is drawn behind the camera too). Each species' far set is split into FAR_SECTORS azimuth sectors around the
    // estate centre, one InstancedMesh with its own bounding sphere per sector (same geometry and material: no new programs).
    const farSets = [], FAR_HI_CAP = 96, FAR_SECTORS = 8;
    {
      const NEAR = { x0: bb.x0 - PARK_OFF - 230, x1: bb.x1 + PARK_OFF + 230, z0: bb.z0 - PARK_OFF - 230, z1: bb.z1 + PARK_OFF + 230 }, TILES = 6;
      const ECX = (NEAR.x0 + NEAR.x1) / 2, ECZ = (NEAR.z0 + NEAR.z1) / 2; // estate centre
      const geos = {}; for (const sp in TREES) geos[sp] = [treeGeo(sp, 0), treeGeo(sp, 1)]; for (const sp in geos) for (const g of geos[sp]) track(g);
      stats.treeTris = {}; for (const sp in geos) stats.treeTris[sp] = [geos[sp][0].index.count / 3, geos[sp][1].index.count / 3];
      const M4 = new THREE.Matrix4(), q4 = new THREE.Quaternion(), s4 = new V3(), p4 = new V3(), yAx = new V3(0, 1, 0), cc = new THREE.Color();
      let meshes = 0;
      const makeIM = (g, list, ref, name, shadow) => { const im = new THREE.InstancedMesh(g, matTree, list.length); im.customDepthMaterial = matTreeDepth;
        list.forEach((t, k) => { q4.setFromAxisAngle(yAx, t.rot); s4.set(t.w / ref.w, t.h / ref.h, t.w / ref.w); p4.set(t.x, t.y, t.z); M4.compose(p4, q4, s4); im.setMatrixAt(k, M4); im.setColorAt(k, cc.setRGB(t.c[0], t.c[1], t.c[2])); });
        im.instanceMatrix.needsUpdate = true; im.instanceColor.needsUpdate = true; im.computeBoundingSphere(); im.castShadow = shadow; im.receiveShadow = shadow; im.name = name; scene.add(im); meshes++; return im; };
      for (const sp in TREES) {
        const buckets = new Map(); const ref = REF[sp];
        for (const t of TREES[sp]) { const near = t.x > NEAR.x0 && t.x < NEAR.x1 && t.z > NEAR.z0 && t.z < NEAR.z1; const key = near ? Math.min(TILES - 1, Math.floor((t.x - NEAR.x0) / (NEAR.x1 - NEAR.x0) * TILES)) + TILES * Math.min(TILES - 1, Math.floor((t.z - NEAR.z0) / (NEAR.z1 - NEAR.z0) * TILES)) : -1; if (!buckets.has(key)) buckets.set(key, []); buckets.get(key).push(t); }
        for (const [key, list] of buckets) {
          stats.instances += list.length;
          if (key < 0) {
            // k indexes the species' far set in sector order; parts[secOf[k]] owns instance k - k0 of it
            const secs = Array.from({ length: FAR_SECTORS }, () => []), parts = [], ord = [];
            for (const t of list) secs[Math.floor((Math.atan2(t.z - ECZ, t.x - ECX) / (2 * Math.PI) + 1) * FAR_SECTORS) % FAR_SECTORS].push(t);
            secs.forEach((sub, j) => { if (!sub.length) return; parts.push({ im: makeIM(geos[sp][1], sub, ref, `trees-${sp}-a${j}-far`, false), k0: ord.length, d0: Infinity, d1: -1 }); ord.push(...sub); });
            const hi = new THREE.InstancedMesh(geos[sp][0], matTree, FAR_HI_CAP); hi.customDepthMaterial = matTreeDepth; hi.setColorAt(0, cc.setRGB(1, 1, 1));
            hi.count = 0; hi.visible = false; hi.frustumCulled = false; hi.castShadow = hi.receiveShadow = false; hi.name = `trees-${sp}-far-hi`; scene.add(hi); meshes++;
            const n = ord.length, sph = new Float32Array(n * 4), secOf = new Uint8Array(n), orig = new Float32Array(n * 16), col = new Float32Array(n * 3); // sph: bounding sphere per tree (x, y, z, radius)
            parts.forEach((P, j) => { secOf.fill(j, P.k0, P.k0 + P.im.count); orig.set(P.im.instanceMatrix.array, P.k0 * 16); col.set(P.im.instanceColor.array, P.k0 * 3); });
            ord.forEach((t, k) => { t.far = true; sph[k * 4] = t.x; sph[k * 4 + 1] = t.y + t.h / 2; sph[k * 4 + 2] = t.z; sph[k * 4 + 3] = 0.55 * Math.hypot(t.h, t.w) + 1; });
            farSets.push({ sp, parts, secOf, hi, n, sph, orig, col, on: new Uint8Array(n), cur: [], r: sp === 'shrub' ? 130 : 210 });
            continue;
          }
          const hi = makeIM(geos[sp][0], list, ref, `trees-${sp}-tile${key}`, true), lo = makeIM(geos[sp][1], list, ref, `trees-${sp}-tile${key}-lo`, true);
          let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (const t of list) { x0 = Math.min(x0, t.x - t.w); x1 = Math.max(x1, t.x + t.w); z0 = Math.min(z0, t.z - t.w); z1 = Math.max(z1, t.z + t.w); }
          lodTiles.push({ hi, lo, x0, x1, z0, z1, r: sp === 'shrub' ? 130 : 210 }); lo.visible = false;
        }
      }
      stats.treeMeshes = meshes; stats.trees = Object.fromEntries(Object.entries(TREES).map(([k, v]) => [k, v.length]));
    }

    // ═══════════════════════ baked long shadows (trees, buildings, bridge deck) for everything beyond the live shadow box ═══════════════════════
    {
      const BK = { x0: -1000, z0: -1000, size: 2000, px: 2048 }; const s = BK.px / BK.size;
      const cv = document.createElement('canvas'); cv.width = cv.height = BK.px; const g = cv.getContext('2d');
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, BK.px, BK.px);
      const tp = (x, z) => [(x - BK.x0) * s, (z - BK.z0) * s];
      const hl = Math.hypot(sunDir.x, sunDir.z); const ux = -sunDir.x / hl, uz = -sunDir.z / hl; const kk = 1 / Math.tan(SUN_EL); const ang = Math.atan2(uz, ux);
      const CROWN = { poplar: [1.3 / 24, 1], cypress: [0.5 / 15, 1], broad: [3.4 / 13, 1], shrub: [0.2, 1] }; const ALPHA = { poplar: 0.78, cypress: 0.9, broad: 0.86, shrub: 0.8 };
      for (const sp in TREES) {
        g.fillStyle = `rgba(0,0,0,${ALPHA[sp]})`; g.strokeStyle = 'rgba(0,0,0,0.7)';
        for (const t of TREES[sp]) {
          if (t.x < BK.x0 - 300 || t.x > BK.x0 + BK.size + 300 || t.z < BK.z0 - 300 || t.z > BK.z0 + BK.size + 300) continue;
          const y0 = CROWN[sp][0] * t.h, y1 = t.h; const hc = (y0 + y1) / 2, a = (y1 - y0) / 2; const w = t.w * (sp === 'broad' ? 0.46 : 0.42);
          const cx = t.x + ux * hc * kk, cz = t.z + uz * hc * kk; const [px, pz] = tp(cx, cz);
          g.beginPath(); g.ellipse(px, pz, Math.max(1, (a * kk + w * 0.4) * s), Math.max(0.6, w * s), ang, 0, Math.PI * 2); g.fill();
          if (sp === 'broad') { g.lineWidth = Math.max(0.6, 0.5 * s); g.beginPath(); g.moveTo(...tp(t.x, t.z)); g.lineTo(...tp(t.x + ux * y0 * kk, t.z + uz * y0 * kk)); g.stroke(); }
        }
      }
      // extruded footprints: shadow = hull(footprint + u·h0·k ∪ footprint + u·h1·k)
      const hull2 = (pts) => { pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]); const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); const lo = [], up = []; for (const q of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); } for (let k = pts.length - 1; k >= 0; k--) { const q = pts[k]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); } up.pop(); lo.pop(); return lo.concat(up); };
      const castPoly = (foot, h0, h1, alpha) => { const pts = []; for (const [x, z] of foot) { pts.push([x + ux * h0 * kk, z + uz * h0 * kk], [x + ux * h1 * kk, z + uz * h1 * kk]); } const H = hull2(pts); g.fillStyle = `rgba(0,0,0,${alpha || 0.95})`; g.beginPath(); H.forEach((q, k) => { const [px, pz] = tp(q[0], q[1]); if (k === 0) g.moveTo(px, pz); else g.lineTo(px, pz); }); g.closePath(); g.fill(); };
      const rectFoot = (F, lx, lz, hx, hz) => [Wp(F, lx - hx, 0, lz - hz), Wp(F, lx + hx, 0, lz - hz), Wp(F, lx + hx, 0, lz + hz), Wp(F, lx - hx, 0, lz + hz)].map((p) => [p[0], p[2]]);
      { const P = core.features.pit; const F = FR(P.x, P.y, P.z, P.rot); castPoly(rectFoot(F, 0, -8, P.depth / 2 + 1, 62), 0, 8.6); castPoly(rectFoot(F, -2.75, 61, 6.5, 9), 0, 13.2); }
      if (core.features.villa) { const Vf = core.features.villa; const F = FR(Vf.x, Vf.y, Vf.z, Vf.rot); castPoly(rectFoot(F, 0, 0, 12.3, 7.8), 0, 11.5); castPoly(rectFoot(F, 8.9, 0, 3.2, 3.2), 0, 14.2); const Fb = FR(...Wp(F, -3, 0, 22), Vf.rot - Math.PI / 2); castPoly(rectFoot(Fb, 0, 0, 6.2, 10.5), 0, 9.2); }
      for (const fm of core.features.farms) { const F = FR(fm.x, fm.y, fm.z, fm.rot); castPoly(rectFoot(F, 0, 0, 6.5 * fm.size + 0.7, 4.8 * fm.size + 0.7), 0, 10); castPoly(rectFoot(F, 6.5 * fm.size + 7.5 * fm.size, 0, 7.5 * fm.size + 0.6, 5 * fm.size + 0.6), 0, 8.4); }
      { const foot = []; for (const s2 of [sU - SPAN, sU + SPAN]) for (const d of [-DECK_HALF, DECK_HALF]) { const o = core.at(s2); foot.push([o.x + o.nx * d, o.z + o.nz * d]); } const e = core.at(sU).e - E[Math.round(sD / ds) % N]; castPoly(foot, e - 1.3, e + 1.1, 0.97); }
      for (const tw of core.features.towers) castPoly([[tw.x - 1.2, tw.z - 1.2], [tw.x + 1.2, tw.z - 1.2], [tw.x + 1.2, tw.z + 1.2], [tw.x - 1.2, tw.z + 1.2]], tw.h - 0.1, tw.h + 3.5, 0.55);
      let src = cv;
      try { const cv2 = document.createElement('canvas'); cv2.width = cv2.height = BK.px; const g2 = cv2.getContext('2d'); if ('filter' in g2) { g2.filter = 'blur(1.2px)'; g2.drawImage(cv, 0, 0); src = cv2; } } catch (e) { /* no canvas filters: keep sharp */ }
      const bt = track(new THREE.CanvasTexture(src)); bt.flipY = false; bt.colorSpace = THREE.NoColorSpace; bt.wrapS = bt.wrapT = THREE.ClampToEdgeWrapping; bt.minFilter = THREE.LinearMipmapLinearFilter; bt.magFilter = THREE.LinearFilter; bt.anisotropy = Math.min(8, aniso);
      U.uBaked.value = bt; U.uBakedRect.value.set(BK.x0, BK.z0, 1 / BK.size, 1 / BK.size);
    }

    // ═══════════════════════ the Apennine foothills to the south: three hazy ridge layers ═══════════════════════
    // Each layer's crest is a ridged fbm along the azimuth (sharp crests, rounded saddles) grouped into massifs by a slow swell;
    // farther layers are lower in frequency and higher. Aerial perspective: after the regular haze, each layer is blended further
    // towards the horizon sky colour by its distance, and more in its lower slopes (evening mist in the valleys), so the ridges
    // separate as progressively paler silhouettes. The env map's horizon band uses the same crest function (hillElev).
    {
      const pos = [], col = [], mist = [], idx = [];
      for (const Ly of HILLS) {
        const na = 320, nr = 9, base = pos.length / 3; const lo = new THREE.Color(Ly.lo), hi = new THREE.Color(Ly.hi);
        for (let i = 0; i <= na; i++) {
          const t = i / na, az = (Ly.a0 + (Ly.a1 - Ly.a0) * t) * DEG; const crest = hillCrest(Ly, t);
          for (let j = 0; j <= nr; j++) { const rr = j / nr; const R = lerp(Ly.r0, Ly.r1, rr); const prof = rr < 0.55 ? smooth(0, 0.55, rr) : 1 - 0.35 * smooth(0.55, 1, rr);
            const det = fbm(t * Ly.f * 18 + Ly.seed, rr * 3.0, 3) - 0.5; const y = crest * prof * (1 + 0.25 * det) - 18;
            pos.push(Math.sin(az) * R, y, -Math.cos(az) * R); const c = lo.clone().lerp(hi, clamp(0.5 + det * 1.2, 0, 1)); col.push(c.r, c.g, c.b);
            mist.push(Ly.haze, lerp(Ly.mist[1], Ly.mist[0], smooth(0, 1, (y + 18) / Math.max(40, crest)))); }
        }
        for (let i = 0; i < na; i++) for (let j = 0; j < nr; j++) { const a = base + i * (nr + 1) + j, b = a + 1, c = a + nr + 1, d = c + 1; idx.push(a, b, c, b, d, c); }
      }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('aMist', new THREE.Float32BufferAttribute(mist, 2)); g.setIndex(idx); g.computeVertexNormals();
      const m = patchMat(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 1, metalness: 0 }), 'hills', U, { noBaked: true,
        vsDecl: 'attribute vec2 aMist; varying vec2 vMist;', vsMain: 'vMist = aMist;', fsDecl: 'varying vec2 vMist;', fsMap: 'gHazeK = vMist.x;',
        fsFog: '{ vec3 hd = normalize(vPW - cameraPosition); gl_FragColor.rgb = mix(gl_FragColor.rgb, cieloBase(normalize(vec3(hd.x, max(hd.y, 0.0) * 0.5 + 0.012, hd.z))), vMist.y); }' }); track(m);
      const hills = addMesh(g, m, { name: 'appennino', receive: false }); hills.frustumCulled = false; hills.userData.noAO = true;
    }

    // ═══════════════════════ skid marks: instanced quads in a ring buffer (multiply-blended onto the asphalt) ═══════════════════════
    const SKID_N = 3072;
    const skidGeo = track(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
    const skidMat = track(new THREE.MeshBasicMaterial({ color: 0xffffff, blending: THREE.MultiplyBlending, premultipliedAlpha: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8, fog: false }));
    const skids = new THREE.InstancedMesh(skidGeo, skidMat, SKID_N); skids.count = 0; skids.frustumCulled = false; skids.name = 'skids'; skids.renderOrder = 2; skids.userData.noAO = true;
    skids.setColorAt(0, new THREE.Color(1, 1, 1)); scene.add(skids);
    let skidHead = 0;
    const _sm = new THREE.Matrix4(), _sx = new V3(), _sy = new V3(), _sz = new V3(), _sc = new THREE.Color(), _sg = {};
    function addSkid(pos, dir, width, intensity) {
      if (!pos || !dir || !isFinite(pos.x) || !isFinite(pos.z)) return;
      const dl = Math.hypot(dir.x || 0, dir.z || 0); if (!(dl > 1e-6)) return;
      const len = dl > 0.05 && dl < 6 ? dl : 0.5; const ux = dir.x / dl, uz = dir.z / dl; const w = clamp(width || 0.3, 0.05, 1);
      const gr = core.ground(pos.x, (isFinite(pos.y) ? pos.y : 0) + 0.5, pos.z, _sg);
      _sy.set(gr.nx, gr.ny, gr.nz); _sx.set(ux, 0, uz); _sx.addScaledVector(_sy, -_sx.dot(_sy)).normalize(); _sz.crossVectors(_sx, _sy);
      _sm.makeBasis(_sx.multiplyScalar(len * 1.04), _sy, _sz.multiplyScalar(w)); _sm.setPosition(pos.x - ux * len / 2, gr.y + 0.012, pos.z - uz * len / 2);
      skids.setMatrixAt(skidHead, _sm); const k = 1 - 0.62 * clamp(intensity === undefined ? 1 : intensity, 0, 1); const soft = gr.surface === 'grass' || gr.surface === 'gravel';
      skids.setColorAt(skidHead, soft ? _sc.setRGB(lerp(1, 0.78, 1 - k), lerp(1, 0.72, 1 - k), lerp(1, 0.6, 1 - k)) : _sc.setRGB(k, k, k * 1.01));
      skids.instanceMatrix.addUpdateRange(skidHead * 16, 16); skids.instanceMatrix.needsUpdate = true; skids.instanceColor.addUpdateRange(skidHead * 3, 3); skids.instanceColor.needsUpdate = true;
      skidHead = (skidHead + 1) % SKID_N; skids.count = Math.max(skids.count, skidHead === 0 ? SKID_N : skidHead);
    }
    function clearSkids() { skids.count = 0; skidHead = 0; }

    // ═══════════════════════ trackside TV cameras (from the scaffold towers) + a few low "bassa" positions ═══════════════════════
    // (the lens sits at the platform rail on the track side, so the deck never intrudes into a long-lens shot)
    // Build-time guard: no trees in the foreground of a trackside shot. The sight lines from a lens to the stretch of track it
    // covers (centreline points within its range) form its view cone; a tree within 20 m whose trunk-to-crown span crosses one
    // of those lines fails the position. Low cameras then try a higher stand or the other side of the track; a camera with no
    // clean position is left out (the director cuts to the next one).
    const camTrees = []; for (const sp in TREES) for (const t of TREES[sp]) camTrees.push(t);
    const _cg = {};
    function foregroundTrees(p, range) {
      let n = 0;
      for (const t of camTrees) {
        const dx = t.x - p.x, dz = t.z - p.z; if (Math.abs(dx) > 20 || Math.abs(dz) > 20) continue; const d = Math.hypot(dx, dz); if (d > 20) continue;
        const a = Math.atan2(dx, dz), half = Math.atan2(t.w * 0.5 + 0.5, Math.max(d, 0.5));
        for (let s2 = 0; s2 < L; s2 += 3) {
          const o = core.at(s2, O); const tx = o.x - p.x, tz = o.z - p.z, D = Math.hypot(tx, tz); if (D > range || D < 9 || D < d) continue;
          let q = Math.abs(Math.atan2(tx, tz) - a); if (q > Math.PI) q = 2 * Math.PI - q; if (q > half) continue;
          const yr = p.y + (o.e + 0.9 - p.y) * d / D; if (yr > t.y + t.h || yr < t.y) continue; // sight line passes over / under the crown
          n++; break;
        }
      }
      return n;
    }
    const camCheck = [];
    const cameras = [];
    const placeCam = (name, s, range, fov, cands, onStand) => {
      for (let k = 0; k < cands.length; k++) {
        const p = cands[k]; if (!onStand && (core.wall(p.x, p.y - 1, p.z, 0.5) || p.y < core.ground(p.x, p.y + 1, p.z, _cg).y + 0.8)) continue;
        const n = foregroundTrees(p, range); if (n) { camCheck.push({ name, s: Math.round(s), cand: k, trees: n }); continue; }
        camCheck.push({ name, s: Math.round(s), cand: k, trees: 0, ok: true });
        cameras.push({ name, position: p, lookAtCarWithin: range, s, fov }); return true;
      }
      camCheck.push({ name, s: Math.round(s), dropped: true }); return false;
    };
    for (const tw of core.features.towers) { const o = core.at(tw.s); const dx = o.x - tw.x, dz = o.z - tw.z, dl = Math.hypot(dx, dz) || 1;
      placeCam('Torre', tw.s, tw.range, 16, [new V3(tw.x + dx / dl * 1.3, tw.y + tw.h + 1.55, tw.z + dz / dl * 1.3)], true); }
    const camAt = (sAt, sd, d, h) => { const o = core.at(sAt); return new V3(o.x + o.nx * sd * d, o.e + h, o.z + o.nz * sd * d); };
    { const sP = sD + 55; placeCam('Il Ponte', core.wrapS(sD + 20), 150, 28, [camAt(sP, 1, 9.2, 1.1), camAt(sP, 1, 9.2, 3.6), camAt(sP, -1, 9.2, 1.1), camAt(sP, -1, 9.2, 3.6)]);
      const c0 = core.corners[0]; if (c0) { const sT = c0.sApex + 25, sd = c0.dir === 'L' ? 1 : -1, iT = Math.round(core.wrapS(sT) / ds) % N; const b = (sd < 0 ? core.BL : core.BR)[iT] || 14, b2 = (sd < 0 ? core.BR : core.BL)[iT] || 14;
        placeCam('Tornante', c0.sApex, 120, 24, [camAt(sT, sd, b + 1.5, 1.4), camAt(sT, sd, b + 1.5, 3.9), camAt(sT, -sd, b2 + 1.5, 1.4), camAt(sT, -sd, b2 + 1.5, 3.9)]); }
      const og = core.at(-40); placeCam('Griglia', core.wrapS(-40), 160, 30, [camAt(-40, 1, og.hw + 4.5, 2.2), camAt(-40, 1, og.hw + 4.5, 4.7)]); }
    cameras.sort((a, b) => a.s - b.s);
    // Long-lens audit: car positions every 20 m in each camera's range where main's auto-zoom (a 3.4 m frame at the car, fov ≥ 2.2°)
    // is a long lens (< 6°). In that frame: bg = trees up to 400 m beyond the car (all of them render near-LOD at this zoom), farHi =
    // far-set trees that updateFarHi must swap to the near LOD (worst sample per camera; capOk: every species ≤ FAR_HI_CAP).
    // Runs on the first read of debug.camCheck (≈ 35 ms; a test aid, kept off the load path).
    let lensAudited = false;
    function lensAudit() { lensAudited = true; const tA = performance.now(), HF = Math.hypot(1, 16 / 9), T4 = []; for (const sp in TREES) for (const t of TREES[sp]) T4.push({ x: t.x, y: t.y + t.h / 2, z: t.z, rad: 0.55 * Math.hypot(t.h, t.w) + 1, far: !!t.far, sp });
      const nf = (f) => f.poplar + f.cypress + f.broad + f.shrub;
      cameras.forEach((c, tv) => {
        const p = c.position; let worst = null;
        for (let s2 = 0; s2 < L; s2 += 20) {
          const o = core.at(s2, O); let ax = o.x - p.x, ay = o.e + 0.6 - p.y, az = o.z - p.z; const d = Math.hypot(ax, ay, az); if (d > c.lookAtCarWithin || d < 9) continue;
          const fov = Math.max(2.2 * DEG, 2 * Math.atan(3.4 / (2 * d))); if (fov >= 6 * DEG) continue;
          const zk = Math.min(16, Math.tan(25 * DEG) / Math.tan(fov / 2)), tq = Math.tan(fov / 2) * HF; ax /= d; ay /= d; az /= d;
          let bg = 0; const farHi = { poplar: 0, cypress: 0, broad: 0, shrub: 0 };
          for (const t of T4) { const tx = t.x - p.x, ty = t.y - p.y, tz = t.z - p.z, al = tx * ax + ty * ay + tz * az; if (al <= d) continue; // beyond the car only
            const px = tx - ax * al, py = ty - ay * al, pz = tz - az * al; if (px * px + py * py + pz * pz > (al * tq + t.rad) ** 2) continue; // outside the frame
            if (al < d + 400) bg++;
            if (t.far && tx * tx + tz * tz < ((t.sp === 'shrub' ? 130 : 210) * zk) ** 2) farHi[t.sp]++; }
          if (!worst || nf(farHi) > nf(worst.farHi)) worst = { s: Math.round(s2), fov: +(fov / DEG).toFixed(1), bg, farHi };
        }
        if (worst) camCheck.push({ name: c.name, tv, lens: 'long', ...worst, capOk: Object.values(worst.farHi).every((v) => v <= FAR_HI_CAP) });
      }); stats.lensAuditMs = Math.round(performance.now() - tA); }

    // ── sky, sun light, environment
    const makeSky = (disc, clouds, scale) => { const m = new THREE.ShaderMaterial({ name: 'FPista.Cielo', uniforms: { ...U, uDisc: { value: disc }, uClouds: { value: clouds } }, vertexShader: SKY_VS, fragmentShader: SKY_FS, side: THREE.BackSide, depthWrite: false, depthTest: true, fog: false });
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), m); mesh.scale.setScalar(scale); mesh.frustumCulled = false; mesh.renderOrder = -10; return mesh; };
    const sky = makeSky(1, 1, 5000); sky.name = 'sky'; scene.add(sky); track(sky.geometry); track(sky.material);
    const sun = new THREE.DirectionalLight(sunCol, SUN_CAR); sun.name = 'sun';
    sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.userData.shadowScale = 1.5;
    const SH_HALF = 42; const shc = sun.shadow.camera; shc.left = -SH_HALF; shc.right = SH_HALF; shc.top = SH_HALF; shc.bottom = -SH_HALF; shc.near = 1; shc.far = 900; shc.updateProjectionMatrix();
    sun.shadow.bias = -0.00025; sun.shadow.normalBias = 0.035; sun.shadow.radius = 2.5;
    scene.add(sun); scene.add(sun.target);
    U.uShHalf.value = SH_HALF;
    const hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, 0.0); scene.add(hemi); // env map does the ambient; kept for tuning
    // environment: sky without sun disc + dark ground + tree-line / hills silhouettes so paint reflects a real horizon
    let envTex = null;
    function bakeEnv() {
      const envScene = new THREE.Scene(); const es = makeSky(0, 1, 900); envScene.add(es);
      const gcol = new THREE.Color(0.105, 0.098, 0.062); // average lit farmland/lawn radiance (ground bounce)
      const ground = new THREE.Mesh(new THREE.CircleGeometry(800, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: gcol })); ground.position.y = -1.6; envScene.add(ground);
      // horizon band: trees & farmhouses (vertex-coloured, lit side towards the sun)
      const hb = []; const hc = []; const rr2 = rng(77);
      for (let a = 0; a < 256; a++) { const t0 = a / 256 * Math.PI * 2, t1 = (a + 1) / 256 * Math.PI * 2; const h0 = 0.8 + rr2() * 5.5 * (rr2() < 0.7 ? 1 : 0.3), R = 300;
        const p = (t, y) => [Math.sin(t) * R, y, -Math.cos(t) * R]; const v = [p(t0, -2), p(t1, -2), p(t1, h0), p(t0, h0)]; hb.push(...v[0], ...v[1], ...v[2], ...v[0], ...v[2], ...v[3]);
        const facing = Math.max(0, Math.cos(t0 - SUN_AZ)); const c = new THREE.Color(0x1e2a12).lerp(new THREE.Color(0x4a4a26), 0.2 + 0.4 * (1 - facing)).multiplyScalar(0.7); for (let q = 0; q < 6; q++) hc.push(c.r, c.g, c.b); }
      // Apennine foothills to the south
      for (let a = 0; a < 128; a++) { const t0 = Math.PI / 2 + a / 128 * Math.PI, t1 = Math.PI / 2 + (a + 1) / 128 * Math.PI; const R = 700; const hh = (t) => R * Math.tan(hillElev(t)); // same ridgelines as the hill meshes
        const p = (t, y) => [Math.sin(t) * R, y, -Math.cos(t) * R]; const v = [p(t0, -2), p(t1, -2), p(t1, hh(t1)), p(t0, hh(t0))]; hb.push(...v[0], ...v[1], ...v[2], ...v[0], ...v[2], ...v[3]);
        const c = new THREE.Color(...fogSky).multiplyScalar(0.72).lerp(new THREE.Color(0x5a5a70), 0.25); for (let q = 0; q < 6; q++) hc.push(c.r, c.g, c.b); }
      const hg = new THREE.BufferGeometry(); hg.setAttribute('position', new THREE.Float32BufferAttribute(hb, 3)); hg.setAttribute('color', new THREE.Float32BufferAttribute(hc, 3));
      envScene.add(new THREE.Mesh(hg, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide })));
      const pm = new THREE.PMREMGenerator(renderer); const tex = pm.fromScene(envScene, 0.0, 0.1, 2000).texture; pm.dispose();
      envScene.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
      return tex;
    }
    if (renderer) {
      try { envTex = bakeEnv(); scene.environment = envTex; scene.environmentIntensity = 1.0; track(envTex); } catch (e) { console.warn('[FPista] env map failed', e); }
      // WebGL context restore: the PMREM cube existed only on the GPU, so bake it again. The old texture belongs to the lost context:
      // drop it without dispose() (deleting it on the new context raises INVALID_OPERATION). three.js re-uploads the rest itself.
      try { renderer.domElement.addEventListener('webglcontextrestored', () => {
        try { const k = disposables.indexOf(envTex); if (k >= 0) disposables.splice(k, 1); envTex = bakeEnv(); scene.environment = envTex; track(envTex); } catch (e) { console.warn('[FPista] env re-bake failed', e); }
      }, false); } catch (e) { /* no DOM canvas */ }
    }

    // ── per-frame update: shadow box follows the car (texel-snapped), haze/baked-shadow uniforms, clouds drift
    const shLightR = new THREE.Vector3(), shLightU = new THREE.Vector3(), tmpV = new THREE.Vector3(), lastCar = new THREE.Vector3();
    const LOD_TAN = Math.tan(25 * DEG); // LOD distances are tuned for a ~50° vertical field of view
    { const f = sunDir.clone().negate(); shLightR.crossVectors(f, new THREE.Vector3(0, 1, 0)).normalize(); shLightU.crossVectors(shLightR, f).normalize(); }
    const _frus = new THREE.Frustum(), _pm = new THREE.Matrix4(), _fsph = new THREE.Sphere(), _fd = [];
    function updateFarHi(camera, kq, zk) {
      const on = zk > 1.5, cp = camera.position;
      if (on) { camera.updateMatrixWorld(); _pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); _frus.setFromProjectionMatrix(_pm); }
      for (const F of farSets) {
        const want = [], S = F.sph;
        if (on) {
          const r = F.r * kq * zk, r2 = r * r;
          for (let k = 0; k < F.n; k++) { const dx = S[k * 4] - cp.x, dz = S[k * 4 + 2] - cp.z, d2 = dx * dx + dz * dz; if (d2 > r2) continue;
            _fsph.center.set(S[k * 4], S[k * 4 + 1], S[k * 4 + 2]); _fsph.radius = S[k * 4 + 3] * 1.25; if (_frus.intersectsSphere(_fsph)) { want.push(k); _fd[k] = d2; } }
          if (want.length > FAR_HI_CAP) { want.sort((a, b) => _fd[a] - _fd[b]); want.length = FAR_HI_CAP; } // nearest first
        }
        let same = want.length === F.cur.length; for (let q = 0; same && q < want.length; q++) same = F.on[want[q]] === 1;
        if (same) continue;
        const O = F.orig, H = F.hi.instanceMatrix.array, HC = F.hi.instanceColor.array, PS = F.parts;
        const put = (k, collapse) => { const P = PS[F.secOf[k]], i = k - P.k0, A = P.im.instanceMatrix.array; // write in the owning sector, widen its dirty range
          for (let e = 0; e < 16; e++) A[i * 16 + e] = collapse && e < 12 ? 0 : O[k * 16 + e]; if (i < P.d0) P.d0 = i; if (i > P.d1) P.d1 = i; };
        for (const k of F.cur) F.on[k] = 2;
        for (const k of want) { if (F.on[k] !== 2) put(k, true); F.on[k] = 1; } // collapse the far blob to its base point
        for (const k of F.cur) if (F.on[k] === 2) { put(k, false); F.on[k] = 0; }
        F.cur = want;
        want.forEach((k, q) => { for (let e = 0; e < 16; e++) H[q * 16 + e] = O[k * 16 + e]; for (let e = 0; e < 3; e++) HC[q * 3 + e] = F.col[k * 3 + e]; });
        F.hi.count = want.length; F.hi.visible = want.length > 0; F.hi.instanceMatrix.needsUpdate = true; F.hi.instanceColor.needsUpdate = true;
        for (const P of PS) if (P.d1 >= 0) { P.im.instanceMatrix.addUpdateRange(P.d0 * 16, (P.d1 - P.d0 + 1) * 16); P.im.instanceMatrix.needsUpdate = true; P.d0 = Infinity; P.d1 = -1; }
      }
    }
    function update(dt, t, carPos, camera) {
      if (carPos && isFinite(carPos.x)) lastCar.copy(carPos); else if (camera) lastCar.copy(camera.position);
      // centre the box slightly ahead of the car towards the camera's view, snap to shadow texels
      const size = sun.shadow.mapSize.x || 2048; const texel = (2 * SH_HALF) / size;
      const cx = lastCar.dot(shLightR), cy = lastCar.dot(shLightU); const sx = Math.round(cx / texel) * texel, sy = Math.round(cy / texel) * texel;
      tmpV.copy(lastCar).addScaledVector(shLightR, sx - cx).addScaledVector(shLightU, sy - cy);
      sun.target.position.copy(tmpV); sun.position.copy(tmpV).addScaledVector(sunDir, 450); sun.target.updateMatrixWorld(); sun.updateMatrixWorld();
      U.uShC.value.copy(tmpV); U.uShR.value.copy(shLightR); U.uShU.value.copy(shLightU);
      // Armco shadows only from the tiles near the car: the low sun stretches the shadow frustum ±450 m along its azimuth, which
      // would pull most of the lap's rail tiles into the shadow pass for thin shadows nobody sees at that range
      for (const m of railTiles) m.castShadow = m.geometry.boundingSphere.distanceToPoint(lastCar) < 110;
      U.uTime.value = t || 0;
      if (camera) { // near/far LOD per spatial tile; the switch distance follows the renderer's quality level (renderer.__fq)
        const lvl = renderer && renderer.__fq ? renderer.__fq.level : 'high'; const kq = lvl === 'low' ? 0.45 : lvl === 'medium' ? 0.7 : lvl === 'ultra' ? 1.3 : 1.0;
        // …and the lens: a long TV lens magnifies distant trees, so the switch works on on-screen size (distance × zoom factor)
        // rather than raw distance; the narrow frustum culls the extra near tiles
        const zk = camera.isPerspectiveCamera && camera.fov > 0 ? clamp(LOD_TAN / Math.tan(camera.fov * DEG / 2), 1, 16) : 1;
        const cp = camera.position; for (const T of lodTiles) { const dx = Math.max(T.x0 - cp.x, 0, cp.x - T.x1), dz = Math.max(T.z0 - cp.z, 0, cp.z - T.z1); const r = T.r * kq * zk; const on = dx * dx + dz * dz < r * r; T.hi.visible = on; T.lo.visible = !on; }
        updateFarHi(camera, kq, zk); }
      if (isFinite(t)) updateFlag(t);
    }
    update(0, 0, new THREE.Vector3(core.start.position.x, core.start.position.y, core.start.position.z));

    stats.buildMs = Math.round((typeof performance !== 'undefined' ? performance.now() : 0) - T_START);
    const centerline = []; for (let i = 0; i < N; i += 2) centerline.push({ x: X[i], y: E[i], z: Z[i], s: i * ds });
    const p = {
      scene, core, sun, sky, U, stats, debug: { lodTiles, get camCheck() { if (!lensAudited) lensAudit(); return camCheck; }, farSets },
      name: TRACK.name, location: TRACK.location, // fictional circuit identity for UI readouts
      start: core.start, grid: core.grid, length: L, sectors: core.sectors, centerline,
      corners: core.corners.map((c, k) => ({ name: CORNER_NAMES[k] || ('T' + (k + 1)), s: c.sApex, sIn: c.sIn, sOut: c.sOut, dir: c.dir, radius: Math.round(c.radius), angle: Math.round(c.angle) })),
      bridge: { sUpper: sU, sLower: sD, x: core.crossX, z: core.crossZ, deckY: E[Math.round(sU / ds) % N], roadY: E[Math.round(sD / ds) % N] },
      ground: (x, y, z, out) => core.ground(x, y, z, out || {}),
      wall: (x, y, z, r) => core.wall(x, y, z, r),
      segmentWall: (ax, ay, az, bx, by, bz) => core.segmentWall(ax, ay, az, bx, by, bz),
      progress: (x, z, y) => core.progress(x, z, y),
      locate: (x, z, y) => core.locate(x, z, y),
      update, cameras, addSkid, clearSkids,
      // start-light gantry: n = 0..5 red pairs lit; opts.green = true lights all green (lights out → go)
      setStartLights(n, opts = {}) { const m = startLights.mesh; if (!m) return; const c = new THREE.Color(); for (let k = 0; k < 10; k++) { const col = k % 5; const on = opts.green ? true : col < n; m.setColorAt(k, opts.green ? c.setRGB(0.1, 2.6, 0.5) : on ? c.setRGB(4.2, 0.12, 0.05) : c.setRGB(0.05, 0.004, 0.004)); } m.instanceColor.needsUpdate = true; },
      exposure: 1.0, cameraNear: 0.1, cameraFar: 16000,
      renderHints: { exposure: 1.0, bloom: { strength: 0.28, radius: 0.55, threshold: 1.8 }, toneMapping: 'neutral' }, // only the sun disc, lamps and hot glints bloom
      dispose() { for (const o of disposables) { try { o.dispose && o.dispose(); } catch (e) { /* ignore */ } } },
    };
    return p;
  }

  return { createPista, buildCore, T0, LAYOUT, TRACK, CORNER_NAMES, _util: { clamp, lerp, smooth, smoother, rng, vnoise, fbm, hash2 } };
})();