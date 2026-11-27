import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { SPEC } from '../spec.js';

// ════════════════════════════════ wheels.js (FWheels) ════════════════════════════════

// FWheels — "Stella 67" forged centre-lock wheels, semi-slick tyres and carbon-ceramic brakes for the 541 P
// (original fictional design study, 541 P). DESIGN.md §6. Everything is procedural: lathe / ring-structured meshes, canvas and
// DataTexture maps (normal, roughness, AO, heat).
//
// Wheel-local frame: origin at the wheel centre, spin axis X. Geometry is authored ONCE per axle for a RIGHT wheel
// (outer face +X) and mirrored (x → −x) for left wheels, so handed parts (disc vanes, drilling spiral, caliper, upright,
// centre-lock arrow) are true mirror images. Text-bearing parts (tyre lettering, the engraved "541" cap, the caliper script)
// are rotated / UV-unflipped instead, so nothing ever reads backwards.
//
//   w.root  ─ w.steer (rotation.y = steerAngle, + = left) ─┬─ w.spin (rotation.x = −spinAngle): tyre, rim, nut, disc, bell
//                                                           └─ caliper, pads, upright, cooling duct (non-rotating)
export const FWheels = (() => {
  const TAU = Math.PI * 2;
  const DEG = Math.PI / 180;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const lerp = (a, b, t) => a + (b - a) * t;
  const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const hasDOM = typeof document !== 'undefined' && typeof document.createElement === 'function';

  // ───────────────────────────── deterministic noise ─────────────────────────────
  function rng(seed) {
    let s = (seed >>> 0) || 1;
    return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  }
  // tileable value noise on a px × py lattice; f(x, y) with x, y in lattice units
  function vnoise(px, py, seed) {
    const r = rng(seed * 9973 + 17);
    const L = new Float32Array(px * py);
    for (let i = 0; i < L.length; i++) L[i] = r();
    return (x, y) => {
      const xi = Math.floor(x), yi = Math.floor(y);
      const fx = x - xi, fy = y - yi;
      const x0 = ((xi % px) + px) % px, y0 = ((yi % py) + py) % py;
      const x1 = (x0 + 1) % px, y1 = (y0 + 1) % py;
      const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
      const a = L[y0 * px + x0], b = L[y0 * px + x1], c = L[y1 * px + x0], d = L[y1 * px + x1];
      return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    };
  }

  // ───────────────────────────── configuration from SPEC ─────────────────────────────
  function axleConfig(front) {
    const sp = (typeof SPEC !== 'undefined' && SPEC) || {};
    const tt = (sp.tires && (front ? sp.tires.front : sp.tires.rear)) || {};
    const bb = (sp.brakes && (front ? sp.brakes.front : sp.brakes.rear)) || {};
    const num = (v, d) => (typeof v === 'number' && isFinite(v) && v > 0 ? v : d);
    const c = { front };
    c.R = num(tt.radius, front ? 0.35 : 0.37);
    c.W = num(tt.width, front ? 0.275 : 0.345);
    c.Rr = num(tt.rimRadius, front ? 0.254 : 0.2667);
    c.RW = num(tt.rimWidth, front ? 0.254 : 0.318);
    c.size = typeof tt.size === 'string' && tt.size ? tt.size : (front ? '275/35 ZR20' : '345/30 ZR21');
    c.li = front ? '(102Y) XL' : '(106Y) XL';   // generic load index / speed symbol markings
    c.rDo = num(bb.discDiameter, front ? 0.41 : 0.39) / 2;
    c.tD = num(bb.discThickness, front ? 0.038 : 0.034);
    c.pistons = Math.max(2, Math.round(num(bb.pistons, front ? 6 : 4)));
    // rim (DESIGN §6 "Stella 67")
    c.xL = c.RW / 2 + 0.008;            // diamond-cut lip face (outboard)
    c.D = front ? 0.025 : 0.045;        // face dish
    c.r0 = 0.036;                       // face inner edge (under the centre-lock nut)
    c.rWs = 0.080;                      // large-window inner end
    c.rS = 0.130;                       // Y split
    c.rE = Math.min(front ? 0.235 : 0.247, c.Rr - 0.018); // legs meet the rim
    c.rF = c.Rr + 0.0055;               // face ring → lip
    c.rFl = c.Rr + 0.0175;              // flange top
    c.rBi = c.Rr - 0.0065;              // barrel inner surface
    c.rNut = 0.0425;                    // Ø 0.085 castellated nut
    c.rCap = 0.0225;                    // Ø 0.045 engraved centre cap
    // disc & caliper layout
    c.rDi = c.rDo - (front ? 0.068 : 0.066);
    c.padGap = front ? 0.013 : 0.012;
    c.calT = front ? 0.028 : 0.026;     // caliper half (body) thickness
    c.calPsi = 30 * DEG;                // behind the axle, 30° above horizontal (DESIGN §6)
    c.calPhi = front ? 0.62 : 0.50;     // half angular span
    c.calR1 = c.rDo - (front ? 0.063 : 0.058);
    c.calR2 = c.rDo + 0.026;
    return c;
  }

  // ───────────────────────────── the "Stella 67" face model ─────────────────────────────
  // Polar, per 72° sector, spoke axis at u = 0 (u = arc length from the spoke axis at radius r).
  // Leg A spans u ∈ [SG, A − LG] (SG = small-window half gap, LG = large-window half gap, A = r·36°); leg B mirrors it.
  function faceModel(c) {
    const { r0, rWs, rS, rE, rF, xL, D } = c;
    const half = Math.PI / 5;
    const wlS = 0.0122, wlE = 0.0128, aE = 10.8 * DEG;
    const ucE = rE * aE;
    const tS = (r) => clamp((r - rS) / (rE - rS), 0, 1);
    const wl = (r) => lerp(wlS, wlE, tS(r));
    const uc = (r) => { const t = tS(r); return wlS + (ucE - wlS) * t * (1.3 - 0.3 * t); };
    const wb = (r) => lerp(0.0290, 2 * wlS, clamp((r - rWs) / (rS - rWs), 0, 1));
    const Ar = (r) => r * half;
    const capOpen = (r, a, d, n) => (r <= a ? 0 : r >= a + d ? 1 : Math.pow(Math.max(0, 1 - Math.pow((a + d - r) / d, n)), 1 / n));
    const capEnd = (r, e, d, n) => (r >= e ? 0 : r <= e - d ? 1 : Math.pow(Math.max(0, 1 - Math.pow((r - (e - d)) / d, n)), 1 / n));
    const dLo = 0.020, nLo = 2.0, dLe = 0.016, nLe = 3.2, dSe = 0.011, nSe = 2.4, rhoA = 0.0048;
    // small window: V between the legs, apex rounded by a circle of radius rhoA tangent to both edges
    const sgBody = (r) => Math.max(0, uc(r) - wl(r));
    const mS = Math.max(0.05, (sgBody(rS + 0.003) - sgBody(rS)) / 0.003);
    const q = Math.sqrt(1 + mS * mS);
    const dC = rhoA * q / mS, dT = dC - rhoA * mS / q;
    const rAp = rS + dC - rhoA;          // window apex radius
    const SG = (r) => {
      if (r >= rE) return 0;
      const d = r - rS;
      let g;
      if (d <= dC - rhoA) g = 0;
      else if (d < dT) g = Math.sqrt(Math.max(0, rhoA * rhoA - (d - dC) * (d - dC)));
      else g = sgBody(r);
      return g * capEnd(r, rE, dSe, nSe);
    };
    const uOb = (r) => (r <= rS ? wb(r) : uc(r) + wl(r));
    const LG = (r) => {
      if (r <= rWs || r >= rE) return 0;
      return Math.max(0, Ar(r) - uOb(r)) * capOpen(r, rWs, dLo, nLo) * capEnd(r, rE, dLe, nLe);
    };
    // heights relative to the dish base
    const Hc = (r) => {
      const hub = sstep(0.046, 0.066, r);
      const base = r < rS ? 0.0064 : lerp(0.0064, 0.0052, tS(r));
      return base * hub * (1 - sstep(rE - 0.036, rE - 0.004, r));
    };
    const L1 = 0.030, PdY = 0.0030, PdMax = 0.0045;
    const yStart = rS - L1 + 0.006;
    const uCrest = (r) => (r >= rS ? uc(r) : wlS * sstep(yStart, rS, r));
    const h0 = (r) => (r <= yStart ? Hc(r) : r <= rAp ? lerp(Hc(r), -PdY, sstep(yStart, rAp, r)) : -PdY * (1 - sstep(rAp, rAp + 0.018, r)));
    const h1 = (r) => (r <= rWs ? -PdMax * sstep(0.049, rWs, r) : -PdMax * (1 - sstep(rWs, rWs + 0.024, r)));
    const xb = (r) => { const s = clamp((r - r0) / (rF - r0), 0, 1); return xL - 0.0025 - D * (1 - s * s); };
    const T = (r) => lerp(0.030, 0.018, clamp((r - r0) / (rE - r0), 0, 1));
    const xk = (r) => xb(r) - T(r);
    const coverage = (r) => clamp(1 - (SG(r) + LG(r)) / Ar(r), 0, 1);

    const rCut = rE + 0.0012;               // spoke mesh ends here; the face ring beyond is a smooth lathe
    function rings(detail) {
      const out = [];
      const rTop = rCut;
      const add = (r) => { if (r >= r0 - 1e-9 && r <= rTop + 1e-9 && isFinite(r)) out.push(clamp(r, r0, rTop)); };
      const step = detail >= 1 ? 0.0054 : 0.0085;
      const K = detail >= 1 ? 6 : 4;
      for (let r = r0; r < rTop; r += step) add(r);
      add(rTop); add(rE); add(rWs); add(rS); add(rAp);
      for (let r = yStart; r < rAp + 0.02; r += step * 0.6) add(r);
      for (let r = rWs - 0.024; r < rWs + 0.024; r += step * 0.7) add(r);
      for (let k = 0; k <= K; k++) {
        const phi = (k / K) * Math.PI / 2;
        add(rWs + dLo * (1 - Math.pow(Math.cos(phi), 2 / nLo)));          // large window inner end
        add(rE - dLe + dLe * Math.pow(Math.sin(phi), 2 / nLe));           // large window outer end
        add(rE - dSe + dSe * Math.pow(Math.sin(phi), 2 / nSe));           // small window outer end
        add(rS + dC - rhoA * Math.cos(phi * 1.2));                          // small window apex arc
      }
      out.sort((a, b) => a - b);
      const res = [];
      for (const r of out) if (!res.length || r - res[res.length - 1] > 0.0005) res.push(r);
      if (res[res.length - 1] < rTop - 1e-7) res.push(rTop); else res[res.length - 1] = rTop;
      return res;
    }

    // leg A cross-section at radius r → 5 panels of [u, h] columns (increasing u)
    function legCols(r, nI, nO) {
      const sg = SG(r), lg = LG(r), A = Ar(r);
      const uI = sg, uO = A - lg;
      const oI = sstep(0, 0.0016, sg), oO = sstep(0, 0.0016, lg);
      const cw = 0.0012, cd = 0.0011;
      const cwI = cw * oI, cdI = cd * oI, cwO = cw * oO, cdO = cd * oO;
      const hc = Hc(r), a0 = h0(r), a1 = h1(r);
      const fw = 0.0004;
      const lo = Math.min(uI + cwI, uO), hi = Math.max(uO - cwO, lo);
      const ucr = clamp(uCrest(r), lo, hi);
      const c1 = clamp(ucr - fw, lo, hi), c2 = clamp(ucr + fw, lo, hi);
      const Q0 = [[uI, a0 - cdI], [lo, a0]];
      const Q1 = []; for (let k = 0; k <= nI; k++) { const t = k / nI; Q1.push([lerp(lo, c1, t), lerp(a0, hc, 1 - Math.pow(1 - t, 1.3))]); }
      const Q2 = [[c1, hc], [c2, hc]];
      const Q3 = []; for (let k = 0; k <= nO; k++) { const t = k / nO; Q3.push([lerp(c2, hi, t), lerp(hc, a1, Math.pow(t, 1.3))]); }
      const Q4 = [[hi, a1], [uO, a1 - cdO]];
      return { panels: [Q0, Q1, Q2, Q3, Q4], uI, uO, oI, oO, sg, lg };
    }
    return { SG, LG, Hc, h0, h1, xb, xk, T, Ar, coverage, rings, legCols, rAp, uc, wl, rCut };
  }

  // ───────────────────────────── geometry helpers ─────────────────────────────
  class GB {
    constructor() { this.P = []; this.N = []; this.U = []; this.C = []; this.I = []; this.n = 0; }
    v(x, y, z, nx, ny, nz, u, w, c) { this.P.push(x, y, z); this.N.push(nx, ny, nz); this.U.push(u, w); const k = c === undefined ? 1 : c; this.C.push(k, k, k); return this.n++; }
    t(a, b, c) { this.I.push(a, b, c); }
    // quad a-b-c-d; skipped if (nearly) zero area
    q(a, b, c, d) {
      const P = this.P;
      const area = (i, j, k) => {
        const ax = P[j * 3] - P[i * 3], ay = P[j * 3 + 1] - P[i * 3 + 1], az = P[j * 3 + 2] - P[i * 3 + 2];
        const bx = P[k * 3] - P[i * 3], by = P[k * 3 + 1] - P[i * 3 + 1], bz = P[k * 3 + 2] - P[i * 3 + 2];
        const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
        return cx * cx + cy * cy + cz * cz;
      };
      const e = 1e-17;
      if (area(a, b, c) > e) this.I.push(a, b, c);
      if (area(a, c, d) > e) this.I.push(a, c, d);
    }
    build(computeNormals) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(this.P, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(this.N, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(this.U, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(this.C, 3));
      g.setIndex(this.I);
      if (computeNormals) g.computeVertexNormals();
      return g;
    }
  }

  // Surface of revolution about +X. prof = [{x, r, hard?, c?, v?}]. sgn = +1: outward normal is the LEFT normal
  // (−dr, dx) of the walking direction. uv: 'lathe' → (uScale·θ/2π, p.v) | 'planar' → (−z, y) metres | fn(y, z, p, j).
  function lathe(gb, prof, segs, { sgn = 1, uScale = 1, uv = 'lathe' } = {}) {
    const n = prof.length;
    const segN = [];
    for (let i = 0; i < n - 1; i++) {
      const dx = prof[i + 1].x - prof[i].x, dr = prof[i + 1].r - prof[i].r;
      const L = Math.hypot(dx, dr) || 1;
      segN.push([sgn * -dr / L, sgn * dx / L]);
    }
    const rows = [];
    for (let i = 0; i < n; i++) {
      const p = prof[i];
      const a = i > 0 ? segN[i - 1] : null, b = i < n - 1 ? segN[i] : null;
      if (p.hard && a && b) { rows.push({ p, nx: a[0], nr: a[1], dup: false }); rows.push({ p, nx: b[0], nr: b[1], dup: true }); }
      else {
        let nx = 0, nr = 0; if (a) { nx += a[0]; nr += a[1]; } if (b) { nx += b[0]; nr += b[1]; }
        const L = Math.hypot(nx, nr) || 1; rows.push({ p, nx: nx / L, nr: nr / L, dup: false });
      }
    }
    const base = gb.n, R = rows.length;
    for (let j = 0; j <= segs; j++) {
      const th = TAU * j / segs, ct = Math.cos(th), st = Math.sin(th);
      for (let i = 0; i < R; i++) {
        const { p, nx, nr } = rows[i];
        const y = p.r * ct, z = -p.r * st;
        let u, w;
        if (uv === 'planar') { u = -z; w = y; }
        else if (typeof uv === 'function') { const t = uv(y, z, p, j); u = t[0]; w = t[1]; }
        else { u = uScale * j / segs; w = p.v !== undefined ? p.v : 0; }
        gb.v(p.x, y, z, nx, nr * ct, -nr * st, u, w, p.c);
      }
    }
    for (let j = 0; j < segs; j++) for (let i = 0; i < R - 1; i++) {
      if (rows[i + 1].dup) continue;
      const a = base + j * R + i, b = a + 1, d = base + (j + 1) * R + i, cc = d + 1;
      if (sgn > 0) { gb.t(a, b, cc); gb.t(a, cc, d); } else { gb.t(a, cc, b); gb.t(a, d, cc); }
    }
  }

  // flat-shaded quad oriented towards hint normal
  function quadO(gb, A, B, C, D, hint, col, uvf) {
    const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2];
    const vx = D[0] - A[0], vy = D[1] - A[1], vz = D[2] - A[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const L = Math.hypot(nx, ny, nz) || 1; nx /= L; ny /= L; nz /= L;
    const flip = nx * hint[0] + ny * hint[1] + nz * hint[2] < 0;
    if (flip) { nx = -nx; ny = -ny; nz = -nz; }
    const ids = [A, B, C, D].map((P) => { const t = uvf ? uvf(P) : [0, 0]; return gb.v(P[0], P[1], P[2], nx, ny, nz, t[0], t[1], col); });
    if (!flip) gb.q(ids[0], ids[1], ids[2], ids[3]); else gb.q(ids[0], ids[3], ids[2], ids[1]);
  }

  // make a geometry mergeable: indexed, with normal / uv / color
  function prep(g, col = 1) {
    if (!g.attributes.normal) g.computeVertexNormals();
    const n = g.attributes.position.count;
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
    if (!g.attributes.color) { const a = new Float32Array(n * 3).fill(col); g.setAttribute('color', new THREE.Float32BufferAttribute(a, 3)); }
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(k)) g.deleteAttribute(k);
    if (!g.index) { const idx = new (n > 65535 ? Uint32Array : Uint16Array)(n); for (let i = 0; i < n; i++) idx[i] = i; g.setIndex(new THREE.BufferAttribute(idx, 1)); }
    g.clearGroups();
    return g;
  }
  function merge(list) {
    const gs = list.filter(Boolean).map((g) => prep(g));
    if (!gs.length) return new THREE.BufferGeometry();
    const m = gs.length === 1 ? gs[0] : mergeGeometries(gs, false);
    return m || gs[0];
  }
  // mirror across the wheel's YZ plane (right wheel → left wheel), fixing winding & normals
  function mirrorX(g, flipU = false) {
    const m = g.clone();
    const p = m.attributes.position, n = m.attributes.normal, uv = m.attributes.uv;
    for (let i = 0; i < p.count; i++) { p.setX(i, -p.getX(i)); if (n) n.setX(i, -n.getX(i)); if (flipU && uv) uv.setX(i, 1 - uv.getX(i)); }
    const a = m.index.array;
    for (let i = 0; i < a.length; i += 3) { const t = a[i + 1]; a[i + 1] = a[i + 2]; a[i + 2] = t; }
    m.index.needsUpdate = true;
    m.computeBoundingSphere(); m.computeBoundingBox();
    return m;
  }
  function rotY180(g) { const m = g.clone(); m.rotateY(Math.PI); m.computeBoundingSphere(); return m; }
  // ExtrudeGeometry in the wheel plane: shape coords (sx, sy) = (−z, y), extruded along +x from x0 (bevel included)
  function extrudeYZ(shape, x0, thick, { bevel = 0, bevelSeg = 3, curveSeg = 8 } = {}) {
    const depth = Math.max(0.0002, thick - 2 * bevel);
    const g = new THREE.ExtrudeGeometry(shape, {
      depth, steps: 1, curveSegments: curveSeg,
      bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel * 0.95, bevelOffset: 0, bevelSegments: bevelSeg,
    });
    g.rotateY(Math.PI / 2); // (sx, sy, sz) → (x = sz, y = sy, z = −sx)
    g.translate(x0 + bevel, 0, 0);
    return g;
  }
  const ptYZ = (r, psi) => new THREE.Vector2(-r * Math.cos(psi), r * Math.sin(psi)); // ψ from +Z (behind) towards +Y (up)
  function hull2(points) {
    const P = points.slice().sort((a, b) => (a.x - b.x) || (a.y - b.y));
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const lo = [], up = [];
    for (const p of P) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (let i = P.length - 1; i >= 0; i--) { const p = P[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
    up.pop(); lo.pop();
    return lo.concat(up);
  }
  function capsuleShape(c0, r0, c1, r1, n = 20) {
    const pts = [];
    for (let k = 0; k < n; k++) { const a = TAU * k / n; pts.push(new THREE.Vector2(c0.x + r0 * Math.cos(a), c0.y + r0 * Math.sin(a))); pts.push(new THREE.Vector2(c1.x + r1 * Math.cos(a), c1.y + r1 * Math.sin(a))); }
    return new THREE.Shape(hull2(pts));
  }

  // ───────────────────────────── tyre profile ─────────────────────────────
  function tyreProfile(c, detail) {
    const { R, W, Rr, xL, rFl } = c;
    const hw = W / 2, sh = R - Rr, cd = 0.0045;
    const xc = hw - (c.front ? 0.021 : 0.024);
    const rb = Rr + 0.50 * sh;
    const half = [
      [0, R], [xc * 0.5, R - cd * 0.25], [xc, R - cd], [xc + 0.0085, R - cd - 0.0036],
      [hw - 0.0075, R - 0.0146], [hw - 0.0022, R - 0.0276], [hw, rb + 0.012], [hw - 0.0006, rb - 0.010],
      [hw - 0.0034, Rr + 0.034], [xL + 0.0038, Rr + 0.0236], [xL + 0.0012, Rr + 0.0196],
      [xL - 0.0024, rFl + 0.0013], [xL - 0.0080, rFl - 0.0016],
    ];
    const ctrl = [];
    for (let i = half.length - 1; i >= 1; i--) ctrl.push(new THREE.Vector3(-half[i][0], half[i][1], 0));
    for (let i = 0; i < half.length; i++) ctrl.push(new THREE.Vector3(half[i][0], half[i][1], 0));
    const curve = new THREE.CatmullRomCurve3(ctrl, false, 'centripetal');
    const dense = curve.getPoints(4000);
    // adaptive resampling (turning angle + length)
    const maxA = (detail >= 1 ? 10 : 15) * DEG, maxL = detail >= 1 ? 0.024 : 0.035;
    let pts = [{ x: dense[0].x, r: dense[0].y }];
    let acc = 0, prevAng = Math.atan2(dense[1].y - dense[0].y, dense[1].x - dense[0].x);
    for (let i = 1; i < dense.length; i++) {
      const a = dense[i - 1], b = dense[i];
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      let da = ang - prevAng; while (da > Math.PI) da -= TAU; while (da < -Math.PI) da += TAU;
      acc += Math.abs(da) / maxA + Math.hypot(b.x - a.x, b.y - a.y) / maxL;
      prevAng = ang;
      if (acc >= 1 || i === dense.length - 1) { pts.push({ x: b.x, r: b.y }); acc = 0; }
    }
    // crown radius at x (for grooves)
    const crownR = (x) => { let best = pts[0], bd = 1e9; for (const p of pts) { if (p.r < R - 0.02) continue; const d = Math.abs(p.x - x); if (d < bd) { bd = d; best = p; } } return best.r; };
    const grooves = c.front ? [-0.042, 0.042] : [-0.078, 0, 0.078];
    const gw = c.front ? 0.0095 : 0.011, gd = 0.0056, ch = 0.0008, dr = 0.0009;
    for (const gx of grooves) {
      const rs = crownR(gx);
      const lo = gx - gw / 2 - ch - 0.0025, hi = gx + gw / 2 + ch + 0.0025;
      const keep = pts.filter((p) => !(p.r > R - 0.02 && p.x > lo && p.x < hi));
      const ins = [
        { x: gx - gw / 2 - ch - 0.0025, r: crownR(gx - gw / 2 - ch - 0.0025) },
        { x: gx - gw / 2 - ch, r: rs, hard: true },
        { x: gx - gw / 2, r: rs - ch, hard: true },
        { x: gx - gw / 2 + dr, r: rs - gd + 0.0016, c: 0.5 },
        { x: gx - gw / 2 + dr + 0.0016, r: rs - gd, c: 0.4 },
        { x: gx + gw / 2 - dr - 0.0016, r: rs - gd, c: 0.4 },
        { x: gx + gw / 2 - dr, r: rs - gd + 0.0016, c: 0.5 },
        { x: gx + gw / 2, r: rs - ch, hard: true },
        { x: gx + gw / 2 + ch, r: rs, hard: true },
        { x: gx + gw / 2 + ch + 0.0025, r: crownR(gx + gw / 2 + ch + 0.0025) },
      ];
      // insert in order along the crown (x increasing on the crown)
      let at = keep.findIndex((p) => p.r > R - 0.02 && p.x > gx);
      if (at < 0) at = keep.length;
      keep.splice(at, 0, ...ins);
      pts = keep;
    }
    // arc length
    let s = 0;
    pts[0].s = 0;
    for (let i = 1; i < pts.length; i++) { s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].r - pts[i - 1].r); pts[i].s = s; }
    const sEnd = s;
    // shoulder mid points (tangent at ±45°)
    // shoulder mid-points: first tangent crossing of ±45° coming up from each bead (the rim protector is excluded by r)
    let sA = sEnd * 0.3, sB = sEnd * 0.7;
    for (let i = 1; i < pts.length; i++) {
      const ang = Math.atan2(pts[i].r - pts[i - 1].r, pts[i].x - pts[i - 1].x);
      if (pts[i].r > R - 0.05 && ang < Math.PI / 4) { sA = pts[i].s; break; }
    }
    for (let i = pts.length - 1; i >= 1; i--) {
      const ang = Math.atan2(pts[i].r - pts[i - 1].r, pts[i].x - pts[i - 1].x);
      if (pts[i - 1].r > R - 0.05 && ang > -Math.PI / 4) { sB = pts[i - 1].s; break; }
    }
    const vA = 0.14, vB = 0.5;
    for (const p of pts) {
      p.v = p.s < sA ? (p.s / sA) * vA : p.s < sB ? vA + ((p.s - sA) / (sB - sA)) * (vB - vA) : vB + ((p.s - sB) / (sEnd - sB)) * (1 - vB);
      if (p.c === undefined) p.c = (p.r < c.rFl + 0.004) ? 0.55 : 1;
    }
    return { pts, sA, sB, sEnd, vA, vB };
  }

  // ───────────────────────────── canvas / texture helpers ─────────────────────────────
  function canvas2d(w, h) {
    if (!hasDOM) return null;
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    return ctx ? { cv, ctx } : null;
  }
  function dataTex(data, w, h, { srgb = false, wrapU = false, wrapV = false, aniso = 8 } = {}) {
    const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = wrapU ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    t.wrapT = wrapV ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
    t.anisotropy = aniso; t.needsUpdate = true;
    return t;
  }
  function canvasTex(cv, { srgb = true, aniso = 8 } = {}) {
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = aniso; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
    t.needsUpdate = true;
    return t;
  }
  // height field (metres) → tangent-space normal map (RGBA8); du(j)/dv(j) = metres per texel along u/v at row j
  function heightToNormal(hgt, w, h, du, dv, wrapU, wrapV) {
    const out = new Uint8Array(w * h * 4);
    for (let j = 0; j < h; j++) {
      const jm = wrapV ? (j - 1 + h) % h : Math.max(0, j - 1), jp = wrapV ? (j + 1) % h : Math.min(h - 1, j + 1);
      const iu = 1 / (2 * du(j)), iv = 1 / ((jp - jm || 1) * dv(j));
      for (let i = 0; i < w; i++) {
        const im = wrapU ? (i - 1 + w) % w : Math.max(0, i - 1), ip = wrapU ? (i + 1) % w : Math.min(w - 1, i + 1);
        const hx = (hgt[j * w + ip] - hgt[j * w + im]) * (wrapU || (i > 0 && i < w - 1) ? iu : iu * 2);
        const hy = (hgt[jp * w + i] - hgt[jm * w + i]) * iv;
        let nx = -hx, ny = -hy, nz = 1;
        const L = Math.sqrt(nx * nx + ny * ny + 1); nx /= L; ny /= L; nz /= L;
        const o = (j * w + i) * 4;
        out[o] = Math.round((nx * 0.5 + 0.5) * 255); out[o + 1] = Math.round((ny * 0.5 + 0.5) * 255); out[o + 2] = Math.round((nz * 0.5 + 0.5) * 255); out[o + 3] = 255;
      }
    }
    return out;
  }
  function boxBlur(src, w, h, rad, wrapU) {
    const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    const n = 2 * rad + 1;
    for (let j = 0; j < h; j++) {
      let acc = 0;
      for (let k = -rad; k <= rad; k++) { const i = wrapU ? (k + w) % w : clamp(k, 0, w - 1); acc += src[j * w + i]; }
      for (let i = 0; i < w; i++) {
        tmp[j * w + i] = acc / n;
        const iOut = wrapU ? (i - rad + w) % w : clamp(i - rad, 0, w - 1), iIn = wrapU ? (i + rad + 1) % w : clamp(i + rad + 1, 0, w - 1);
        acc += src[j * w + iIn] - src[j * w + iOut];
      }
    }
    for (let i = 0; i < w; i++) {
      let acc = 0;
      for (let k = -rad; k <= rad; k++) acc += tmp[clamp(k, 0, h - 1) * w + i];
      for (let j = 0; j < h; j++) {
        out[j * w + i] = acc / n;
        acc += tmp[clamp(j + rad + 1, 0, h - 1) * w + i] - tmp[clamp(j - rad, 0, h - 1) * w + i];
      }
    }
    return out;
  }
  const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

  // ───────────────────────────── tyre textures ─────────────────────────────
  // Atlas: u = half circumference (repeats twice around the tyre), v = profile (0 inner bead … 1 outer bead).
  // v ∈ [0, vA) inner sidewall · [vA, vB) tread & shoulders · [vB, 1] outer (lettered) sidewall.
  function tyreTextures(c, prof, detail) {
    const Wt = detail >= 1 ? 4096 : 2048, Ht = detail >= 1 ? 512 : 256;
    const { pts, sA, sB, sEnd, vA, vB } = prof;
    const sOfV = (v) => (v < vA ? (v / vA) * sA : v < vB ? sA + ((v - vA) / (vB - vA)) * (sB - sA) : sB + ((v - vB) / (1 - vB)) * (sEnd - sB));
    const dsdv = (v) => (v < vA ? sA / vA : v < vB ? (sB - sA) / (vB - vA) : (sEnd - sB) / (1 - vB));
    const at = (s) => {
      let lo = 0, hi = pts.length - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m].s <= s) lo = m; else hi = m; }
      const a = pts[lo], b = pts[hi], t = clamp((s - a.s) / ((b.s - a.s) || 1), 0, 1);
      return { x: lerp(a.x, b.x, t), r: lerp(a.r, b.r, t) };
    };
    const rowR = new Float32Array(Ht), rowS = new Float32Array(Ht), rowDv = new Float32Array(Ht), rowDu = new Float32Array(Ht), rowReg = new Uint8Array(Ht);
    for (let j = 0; j < Ht; j++) {
      const v = (j + 0.5) / Ht, s = sOfV(v), q = at(s);
      rowR[j] = q.r; rowS[j] = s; rowDv[j] = dsdv(v) / Ht; rowDu[j] = (Math.PI * q.r) / Wt;
      rowReg[j] = v < vA ? 0 : v < vB ? 1 : 2;
    }
    // row (canvas y) of a radius on the OUTER sidewall
    const rowOfR = (r) => {
      for (let j = Math.floor(vB * Ht); j < Ht - 1; j++) if (rowR[j] >= r && rowR[j + 1] < r) return j + (rowR[j] - r) / (rowR[j] - rowR[j + 1]);
      return Ht * 0.75;
    };
    const rowsPerM = Ht * (1 - vB) / (sEnd - sB);
    const hgt = new Float32Array(Wt * Ht);
    const rough = new Float32Array(Wt * Ht);
    const ao = new Float32Array(Wt * Ht).fill(1);
    const nA = vnoise(256, 32, 11), nB = vnoise(1024, 64, 12), nC = vnoise(6, 512, 13), nE = vnoise(48, 2048, 14);
    for (let j = 0; j < Ht; j++) {
      const reg = rowReg[j], s = rowS[j];
      for (let i = 0; i < Wt; i++) {
        const o = j * Wt + i;
        const fu = i / Wt;
        const g1 = nB(fu * 1024, (j / Ht) * 64), g2 = nA(fu * 256, (j / Ht) * 32);
        if (reg === 1) {
          // tread: fine scrubbed grain + circumferential scrub streaks
          const streak = nC(fu * 6, s * 900) * 0.6 + nE(fu * 48, s * 3000) * 0.4; // circumferential scrub lines (tile in u)
          hgt[o] = (g1 - 0.5) * 0.00005;
          rough[o] = 0.83 + 0.07 * streak + 0.03 * (g2 - 0.5);
        } else {
          hgt[o] = (g1 - 0.5) * 0.000025 + (g2 - 0.5) * 0.00003;
          rough[o] = 0.9 + 0.03 * (g2 - 0.5);
        }
      }
    }
    // shoulder sipes (lateral slots) on both shoulders
    const sipes = (sMid, dirIn) => {
      const s0 = sMid - dirIn * 0.017, s1 = sMid + dirIn * 0.009;
      const sLo = Math.min(s0, s1), sHi = Math.max(s0, s1);
      const pitch = 0.036, n = Math.max(8, Math.round((Math.PI * c.R) / pitch));
      for (let j = 0; j < Ht; j++) {
        const s = rowS[j]; if (s < sLo - 0.002 || s > sHi + 0.002) continue;
        const t = (s - sLo) / (sHi - sLo);
        const endTaper = Math.sqrt(Math.max(0, 1 - Math.pow(clamp(Math.abs(t - 0.5) * 2, 0, 1.2), 6)));
        const halfW = (0.0017 * endTaper) / rowDu[j];
        if (halfW < 0.3) continue;
        for (let k = 0; k < n; k++) {
          const cu = ((k + 0.5) / n) * Wt + (s - sMid) * 0.08 / rowDu[j] * dirIn;
          const i0 = Math.floor(cu - halfW - 2), i1 = Math.ceil(cu + halfW + 2);
          for (let i = i0; i <= i1; i++) {
            const ii = ((i % Wt) + Wt) % Wt, o = j * Wt + ii;
            const cov = clamp(halfW + 0.5 - Math.abs(i - cu), 0, 1);
            if (cov <= 0) continue;
            hgt[o] -= 0.0028 * cov; rough[o] = lerp(rough[o], 0.96, cov); ao[o] = Math.min(ao[o], 1 - 0.62 * cov);
          }
        }
      }
    };
    sipes(sB, 1); sipes(sA, -1);

    // ── outer sidewall artwork (canvas mask) ──
    const cvs = canvas2d(Wt, Ht);
    if (cvs) {
      const { ctx } = cvs;
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, Wt, Ht);
      ctx.fillStyle = '#fff'; ctx.strokeStyle = '#fff';
      const sh = c.R - c.Rr;
      const rT = (c.Rr + 0.034 + c.R - 0.030) / 2; // centre of the flat sidewall band
      const kx = (r) => Wt / (Math.PI * r);
      // draws text centred at (uFrac, radius), cap height hc metres; letter spacing in em; stretch = horizontal factor
      const text = (str, uFrac, rc, hc, { weight = 700, stretch = 1, spacing = 0.06, italic = false } = {}) => {
        const fpx = 120;
        ctx.font = `${italic ? 'italic ' : ''}${weight} ${fpx}px ${FONT}`;
        const capPx = fpx * 0.715;
        const sy = (hc * rowsPerM) / capPx, sx = ((hc * kx(rc)) / capPx) * stretch;
        const chars = [...str];
        const widths = chars.map((ch) => ctx.measureText(ch).width);
        const total = widths.reduce((a, b) => a + b, 0) + spacing * fpx * (chars.length - 1);
        const y = rowOfR(rc);
        for (const off of [-Wt, 0, Wt]) {
          ctx.save();
          ctx.translate(uFrac * Wt + off, y);
          ctx.scale(sx, sy);
          ctx.textBaseline = 'alphabetic';
          let xx = -total / 2;
          for (let k = 0; k < chars.length; k++) { ctx.fillText(chars[k], xx, capPx / 2); xx += widths[k] + spacing * fpx; }
          ctx.restore();
        }
        return (total * sx) / Wt; // width in u
      };
      const hBig = c.front ? 0.0205 : 0.023;
      // big tyre-type word: centred in the free span between "STRADA / PISTA" and "541 P", tracking sized to fit it
      text('SEMI-SLICK', 0.335, rT, hBig, { weight: 800, stretch: 1.55, spacing: 0.18 });
      text('541 P', 0.585, rT + 0.0068, 0.0102, { weight: 800, stretch: 1.1, spacing: 0.05, italic: true });
      text(`${c.size}  ${c.li}`, 0.745, rT + 0.0068, 0.0092, { weight: 700, stretch: 1.12, spacing: 0.06 });
      text('TUBELESS   ·   RADIAL', 0.66, rT - 0.0082, 0.0052, { weight: 600, stretch: 1.25, spacing: 0.12 });
      text('STRADA  /  PISTA', 0.045, rT - 0.0068, 0.0058, { weight: 600, stretch: 1.3, spacing: 0.18 });
      // generic regulatory type-approval mark: circled "E3" followed by an obvious placeholder number (not a real approval)
      {
        const uK = 0.888, y = rowOfR(rT), rc = 0.0078, hw = rc * kx(rT), hh = rc * rowsPerM;
        ctx.save(); ctx.lineWidth = Math.max(2, 0.0009 * rowsPerM);
        for (const off of [-Wt, 0, Wt]) { ctx.beginPath(); ctx.ellipse(uK * Wt + off, y, hw, hh, 0, 0, TAU); ctx.stroke(); }
        ctx.restore();
        text('E3', uK, rT, 0.0060, { weight: 800, stretch: 1.0, spacing: 0.04 });
        text('00541 67', uK + 0.036, rT, 0.0046, { weight: 700, stretch: 1.1, spacing: 0.06 });
      }
      // TWI triangles near the shoulder, and two fine moulded rings framing the lettering band
      const rTwi = c.R - 0.030;
      for (const uf of [0.11, 0.44, 0.78]) {
        const y = rowOfR(rTwi), s = 0.0034;
        ctx.beginPath();
        ctx.moveTo(uf * Wt, y - s * rowsPerM); ctx.lineTo(uf * Wt + s * kx(rTwi), y + s * rowsPerM * 0.7); ctx.lineTo(uf * Wt - s * kx(rTwi), y + s * rowsPerM * 0.7);
        ctx.closePath(); ctx.fill();
      }
      for (const rr of [rT + 0.0158, rT - 0.0158]) { const y = rowOfR(rr); ctx.fillRect(0, y - 0.00045 * rowsPerM, Wt, Math.max(1.5, 0.0009 * rowsPerM)); }
      const img = ctx.getImageData(0, 0, Wt, Ht).data;
      const mask = new Float32Array(Wt * Ht);
      for (let k = 0; k < mask.length; k++) mask[k] = img[k * 4] / 255;
      const soft = boxBlur(mask, Wt, Ht, 1, true);
      // fine radial serration ("velvet" band) just below the shoulder
      const rb0 = rT + 0.0185, rb1 = Math.min(c.R - 0.0265, rT + 0.026);
      const j0 = Math.floor(rowOfR(rb1)), j1 = Math.ceil(rowOfR(rb0));
      for (let j = Math.max(0, j0); j <= Math.min(Ht - 1, j1); j++) {
        const period = 0.00085 / rowDu[j];
        const fade = sstep(j0, j0 + 2, j) * (1 - sstep(j1 - 2, j1, j));
        for (let i = 0; i < Wt; i++) {
          const o = j * Wt + i;
          hgt[o] += 0.00007 * fade * (0.5 + 0.5 * Math.sin((TAU * i) / period));
          rough[o] = lerp(rough[o], 0.97, 0.5 * fade);
        }
      }
      for (let j = Math.floor(vB * Ht); j < Ht; j++) for (let i = 0; i < Wt; i++) {
        const o = j * Wt + i, m = mask[o], sm = soft[o];
        if (sm <= 0.001) continue;
        hgt[o] += 0.00065 * sstep(0.08, 0.92, sm);
        rough[o] = lerp(rough[o], 0.36, sstep(0.3, 0.9, m));
        ao[o] = Math.min(ao[o], 1 - 0.18 * (sm - m > 0 ? sm - m : 0));
      }
    }
    const nrm = heightToNormal(hgt, Wt, Ht, (j) => rowDu[j], (j) => rowDv[j], true, false);
    const orm = new Uint8Array(Wt * Ht * 4);
    for (let k = 0; k < Wt * Ht; k++) { orm[k * 4] = Math.round(clamp(ao[k], 0, 1) * 255); orm[k * 4 + 1] = Math.round(clamp(rough[k], 0.04, 1) * 255); orm[k * 4 + 2] = 0; orm[k * 4 + 3] = 255; }
    // low-res albedo multiplier (linear): scrubbed grey tread, deep-black sidewall
    const Wa = Wt / 4, Ha = Ht / 4;
    const alb = new Uint8Array(Wa * Ha * 4);
    const nD = vnoise(128, 16, 21);
    for (let j = 0; j < Ha; j++) {
      const jj = Math.min(Ht - 1, j * 4 + 2), reg = rowReg[jj];
      for (let i = 0; i < Wa; i++) {
        const nn = nD((i / Wa) * 128, (j / Ha) * 16);
        let a = reg === 1 ? 0.95 + 0.08 * (nn - 0.5) : 0.68 + 0.03 * (nn - 0.5);
        if (reg === 1) { const s = rowS[jj]; const edge = Math.min(Math.abs(s - sA), Math.abs(s - sB)); a *= 0.86 + 0.14 * sstep(0.004, 0.03, edge); }
        const o = (j * Wa + i) * 4, b = Math.round(clamp(a, 0, 1) * 255);
        alb[o] = b; alb[o + 1] = b; alb[o + 2] = b; alb[o + 3] = 255;
      }
    }
    return {
      normal: dataTex(nrm, Wt, Ht, { wrapU: true }),
      orm: dataTex(orm, Wt, Ht, { wrapU: true }),
      albedo: dataTex(alb, Wa, Ha, { wrapU: true }),
    };
  }

  // ───────────────────────────── carbon-ceramic disc textures ─────────────────────────────
  // Planar mapping: uv = 0.5 + (−z, y) / (2·1.02·rOut). Pattern in normalised radius ρ = r / rOut (shared F / R).
  function discTextures(detail) {
    const N = detail >= 1 ? 1024 : 512;
    const S = 1 / (0.5 / 1.02);               // uv-radius → ρ
    const mPerPx = (2 * 1.02 * 0.205) / N;    // front scale (rear is within 5 %)
    const hgt = new Float32Array(N * N), alb = new Float32Array(N * N), rgh = new Float32Array(N * N), heat = new Float32Array(N * N);
    // chopped-fibre mottling from a canvas of short strokes
    let fib = null;
    const cv = canvas2d(N, N);
    if (cv) {
      const { ctx } = cv; const r = rng(77);
      ctx.fillStyle = 'rgb(128,128,128)'; ctx.fillRect(0, 0, N, N);
      ctx.lineCap = 'round';
      const nF = detail >= 1 ? 9000 : 3000;
      for (let k = 0; k < nF; k++) {
        const x = r() * N, y = r() * N, a = r() * TAU, L = (0.002 + r() * 0.006) / mPerPx;
        const g = 90 + Math.floor(r() * 80);
        ctx.strokeStyle = `rgba(${g},${g},${g},${0.25 + r() * 0.35})`;
        ctx.lineWidth = Math.max(1, (0.0003 + r() * 0.0006) / mPerPx);
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(a) * L, y + Math.sin(a) * L); ctx.stroke();
      }
      const d = ctx.getImageData(0, 0, N, N).data;
      fib = new Float32Array(N * N);
      for (let k = 0; k < N * N; k++) fib[k] = d[k * 4] / 255 - 0.5;
    }
    const nM = vnoise(64, 64, 31), nR = vnoise(512, 8, 32);
    const rows = [0.785, 0.858, 0.931], nArm = 18, kSweep = 0.075, holeR = 0.0034 / 0.205, cham = 0.0007 / 0.205;
    const sw0 = 0.725, sw1 = 0.985;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const o = j * N + i;
      const ux = (i + 0.5) / N - 0.5, vy = (j + 0.5) / N - 0.5;
      const rho = Math.hypot(ux, vy) * S;
      const ang = Math.atan2(vy, ux);
      const f = fib ? fib[o] : 0;
      const mott = nM(((i / N) * 64), ((j / N) * 64)) - 0.5;
      const ring = nR(((ang / TAU) + 0.5) * 512 * 0.02, rho * 90) - 0.5; // concentric scoring
      const swept = sstep(sw0 - 0.01, sw0 + 0.01, rho) * (1 - sstep(sw1 - 0.008, sw1, rho));
      let a = 0.19 + 0.17 * f + 0.05 * mott;
      a = lerp(a, 0.235 + 0.07 * f + 0.05 * ring, swept * 0.8);
      let rg = lerp(0.68 + 0.12 * f, 0.5 + 0.10 * ring + 0.05 * f, swept);
      let h = 0.00004 * f;
      // cross-drilling: 3 rows × nArm, each arm swept by kSweep per row
      let hot = 1;
      for (let rI = 0; rI < 3; rI++) {
        const phi0 = rI * kSweep + (rI === 1 ? Math.PI / nArm : 0);
        const kk = Math.round(((ang - phi0) * nArm) / TAU);
        const pa = phi0 + (kk * TAU) / nArm;
        const hx = Math.cos(pa) * rows[rI], hy = Math.sin(pa) * rows[rI];
        const d = Math.hypot(ux * S - hx, vy * S - hy);
        if (d < holeR + cham * 3) {
          if (d < holeR) { h = -0.004; a = 0.025; rg = 0.95; hot = 0.35; }
          else if (d < holeR + cham) { const t = (d - holeR) / cham; h = Math.min(h, -0.0007 * (1 - t)); a = lerp(0.12, a, t); rg = lerp(0.5, rg, t); }
          else { const t = (d - holeR - cham) / (2 * cham); a *= lerp(0.8, 1, t); }
        }
      }
      hgt[o] = h; alb[o] = clamp(a, 0, 1); rgh[o] = clamp(rg, 0.2, 1);
      // heat distribution: hottest mid-band, streaky pad deposits, glowing vented rim
      const band = Math.exp(-Math.pow((rho - 0.86) / 0.105, 2));
      let ht = 0.12 + 0.88 * band * (0.86 + 0.14 * (ring + 0.5)) * swept + 0.1 * mott;
      ht = Math.max(ht, sstep(0.975, 0.995, rho) * 0.82);
      heat[o] = clamp(ht * hot, 0, 1);
    }
    const nrm = heightToNormal(hgt, N, N, () => mPerPx, () => mPerPx, false, false);
    const albD = new Uint8Array(N * N * 4), ormD = new Uint8Array(N * N * 4), heatD = new Uint8Array(N * N * 4);
    for (let k = 0; k < N * N; k++) {
      const a = Math.round(alb[k] * 255); albD[k * 4] = a; albD[k * 4 + 1] = a; albD[k * 4 + 2] = Math.round(alb[k] * 1.03 * 255 > 255 ? 255 : alb[k] * 1.03 * 255); albD[k * 4 + 3] = 255;
      ormD[k * 4] = 255; ormD[k * 4 + 1] = Math.round(rgh[k] * 255); ormD[k * 4 + 2] = 0; ormD[k * 4 + 3] = 255;
      const hh = Math.round(heat[k] * 255); heatD[k * 4] = hh; heatD[k * 4 + 1] = hh; heatD[k * 4 + 2] = hh; heatD[k * 4 + 3] = 255;
    }
    return {
      map: dataTex(albD, N, N, { srgb: true }), normal: dataTex(nrm, N, N), orm: dataTex(ormD, N, N), heat: dataTex(heatD, N, N, { aniso: 4 }),
    };
  }

  // ───────────────────────────── centre-lock nut + centre cap atlas ─────────────────────────────
  // left square: nut (0.1 m × 0.1 m), right square: cap (0.05 m × 0.05 m). Viewed from outside (+X): u → −Z, v → +Y.
  // Plain red-anodised aluminium throughout. The rotation arrow, torque ticks, a fine locating ring and the model
  // numerals "541" are laser-engraved: bleached anodise in the albedo / ORM, plus a shallow recess in a small normal map
  // so the engraving edges catch the light. No emblem of any kind.
  function hubTextures() {
    const W = 1024, H = 512;
    const a = canvas2d(W, H), b = canvas2d(W, H), e = canvas2d(W, H);
    if (!a || !b) return null;
    const cx = a.ctx, co = b.ctx, ce = e ? e.ctx : null;   // albedo · ORM (G rough, B metal) · engraving mask
    const ENG = '#eeece7', ENG_ORM = 'rgb(255,112,0)';    // laser-bleached anodise: near-white, satin, dielectric
    if (ce) { ce.fillStyle = '#000'; ce.fillRect(0, 0, W, H); }
    const all = (fn) => { fn(cx, ENG); fn(co, ENG_ORM); if (ce) fn(ce, '#fff'); };

    // ── nut: anodised Rosso, engraved rotation arrow (clockwise from outside = forward rotation, right side)
    cx.fillStyle = '#b3000c'; cx.fillRect(0, 0, 512, 512);
    co.fillStyle = 'rgb(255,78,230)'; co.fillRect(0, 0, 512, 512); // AO 1, rough 0.30, metal 0.9
    const pxm = 512 / 0.1;
    for (let k = 0; k < 90; k++) { // lathe rings in the roughness
      const rr = (0.024 + k * 0.0002) * pxm; co.strokeStyle = `rgba(255,${60 + (k % 3) * 14},230,0.6)`; co.lineWidth = 1; co.beginPath(); co.arc(256, 256, rr, 0, TAU); co.stroke();
    }
    const rA = 0.0318 * pxm, wA = 0.0030 * pxm;
    const a0 = -2.55, a1 = -0.62;
    const arrow = (ctx, style) => {
      ctx.strokeStyle = style; ctx.fillStyle = style; ctx.lineWidth = wA; ctx.lineCap = 'butt';
      ctx.beginPath(); ctx.arc(256, 256, rA, a0, a1 - 0.12); ctx.stroke();
      const ex = 256 + Math.cos(a1) * rA, ey = 256 + Math.sin(a1) * rA;
      const tx = -Math.sin(a1), ty = Math.cos(a1); // clockwise tangent in canvas space
      const nx = Math.cos(a1), ny = Math.sin(a1), L = 0.0062 * pxm, Wd = 0.0042 * pxm;
      ctx.beginPath(); ctx.moveTo(ex + tx * L * 0.35, ey + ty * L * 0.35);
      ctx.lineTo(ex - tx * L * 0.65 + nx * Wd, ey - ty * L * 0.65 + ny * Wd);
      ctx.lineTo(ex - tx * L * 0.65 - nx * Wd, ey - ty * L * 0.65 - ny * Wd); ctx.closePath(); ctx.fill();
      // small tick marks (torque reference) at 12 positions
      ctx.lineWidth = 0.0009 * pxm;
      for (let k = 0; k < 12; k++) { const t = k * TAU / 12 + 0.26; ctx.beginPath(); ctx.moveTo(256 + Math.cos(t) * 0.0385 * pxm, 256 + Math.sin(t) * 0.0385 * pxm); ctx.lineTo(256 + Math.cos(t) * 0.0405 * pxm, 256 + Math.sin(t) * 0.0405 * pxm); ctx.stroke(); }
    };
    all(arrow);

    // ── cap (right square): face-turned red anodised dome, polished bezel, engraved ring + "541"
    const c0 = 768, pc = 512 / 0.05;
    cx.fillStyle = '#a9000b'; cx.fillRect(512, 0, 512, 512);
    co.fillStyle = 'rgb(255,70,230)'; co.fillRect(512, 0, 512, 512);
    // face-turning: dense concentric grooves in the roughness, plus a faint radial sheen gradient in the albedo
    for (let k = 0; k < 120; k++) {
      const rr = (0.0006 + k * 0.000168) * pc;
      co.strokeStyle = `rgba(255,${50 + (k % 4) * 11},230,0.55)`; co.lineWidth = 1; co.beginPath(); co.arc(c0, 256, rr, 0, TAU); co.stroke();
    }
    {
      const gr = cx.createRadialGradient(c0, 256, 0, c0, 256, 0.0204 * pc);
      gr.addColorStop(0, 'rgba(200,10,20,0.35)'); gr.addColorStop(0.75, 'rgba(160,0,10,0.0)'); gr.addColorStop(1, 'rgba(60,0,4,0.45)');
      cx.fillStyle = gr; cx.beginPath(); cx.arc(c0, 256, 0.0204 * pc, 0, TAU); cx.fill();
    }
    const bez0 = 0.0204 * pc, bez1 = 0.0232 * pc;
    cx.fillStyle = '#c9ccd0'; cx.beginPath(); cx.arc(c0, 256, bez1, 0, TAU); cx.arc(c0, 256, bez0, 0, TAU, true); cx.fill('evenodd');
    co.fillStyle = 'rgb(255,30,255)'; co.beginPath(); co.arc(c0, 256, bez1, 0, TAU); co.arc(c0, 256, bez0, 0, TAU, true); co.fill('evenodd');
    // engraved locating ring and the model numerals, centred; clean geometric sans, slightly tracked
    const numerals = (ctx, style) => {
      ctx.save();
      ctx.strokeStyle = style; ctx.fillStyle = style;
      ctx.lineWidth = 0.00042 * pc; ctx.beginPath(); ctx.arc(c0, 256, 0.0166 * pc, 0, TAU); ctx.stroke();
      const hc = 0.0074 * pc;               // numeral height
      let fpx = hc / 0.72;
      ctx.font = `600 ${fpx.toFixed(1)}px ${FONT}`;
      const m0 = ctx.measureText('541');
      const asc = m0.actualBoundingBoxAscent || fpx * 0.72;
      fpx *= hc / asc; ctx.font = `600 ${fpx.toFixed(1)}px ${FONT}`;
      const chars = ['5', '4', '1'], track = 0.09 * fpx;
      const wid = chars.map((ch) => ctx.measureText(ch).width);
      const m = ctx.measureText('541');
      const a2 = m.actualBoundingBoxAscent || hc, d2 = m.actualBoundingBoxDescent || 0;
      const total = wid.reduce((s, w) => s + w, 0) + track * (chars.length - 1);
      let x = c0 - total / 2; const y = 256 + (a2 - d2) / 2;
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      for (let k = 0; k < chars.length; k++) { ctx.fillText(chars[k], x, y); x += wid[k] + track; }
      ctx.restore();
    };
    all(numerals);

    const out = { map: canvasTex(a.cv, { srgb: true }), orm: canvasTex(b.cv, { srgb: false }), normal: null };
    if (ce) {
      // engraving mask → recessed height (texel units per half, so one normal pass serves both scales) → normal map.
      // The canvases are uploaded with flipY; the DataTexture is not, so rows are flipped here (row 0 = v 0 = bottom).
      const img = ce.getImageData(0, 0, W, H).data;
      const mask = new Float32Array(W * H);
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) mask[(H - 1 - j) * W + i] = img[(j * W + i) * 4] / 255;
      const soft = boxBlur(mask, W, H, 1, false);
      const hgt = new Float32Array(W * H);
      const depthNut = 0.00011 / (0.1 / 512), depthCap = 0.00008 / (0.05 / 512);
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const o = j * W + i; hgt[o] = -(i < 512 ? depthNut : depthCap) * soft[o]; }
      out.normal = dataTex(heightToNormal(hgt, W, H, () => 1, () => 1, false, false), W, H, { aniso: 8 });
    }
    return out;
  }

  // ───────────────────────────── caliper script / carbon weave / blur disc ─────────────────────────────
  function scriptTexture(dark) {
    const k = canvas2d(512, 128); if (!k) return null;
    const { ctx } = k;
    ctx.clearRect(0, 0, 512, 128);
    ctx.fillStyle = dark ? '#121212' : '#ffffff';
    ctx.font = `italic 800 92px ${FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.save(); ctx.translate(256, 66); ctx.scale(1.18, 1); ctx.fillText('541 P', 0, 0); ctx.restore();
    ctx.fillRect(118, 104, 276, 5);
    const t = canvasTex(k.cv, { srgb: true });
    t.premultiplyAlpha = false;
    return t;
  }
  function carbonTextures() {
    const N = 512, tows = 16, H = new Float32Array(N * N), A = new Uint8Array(N * N * 4);
    const cell = N / tows;
    const nz = vnoise(64, 64, 41);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const ci = Math.floor(i / cell), cj = Math.floor(j / cell);
      const fi = (i % cell) / cell, fj = (j % cell) / cell;
      const warp = ((ci + cj) >> 1) % 2 === 0; // 2×2 twill
      const across = warp ? fi : fj, along = warp ? fj : fi;
      const hh = Math.sin(Math.PI * across) * 0.6 + 0.4 * Math.sin(Math.PI * along);
      H[j * N + i] = hh * 0.00018;
      const sheen = warp ? 0.9 + 0.35 * Math.sin(Math.PI * across) : 0.65 + 0.2 * Math.sin(Math.PI * across);
      const g = clamp((0.075 + 0.05 * (nz((i / N) * 64, (j / N) * 64) - 0.5)) * sheen, 0, 1);
      const o = (j * N + i) * 4; const v = Math.round(g * 255);
      A[o] = v; A[o + 1] = v; A[o + 2] = Math.round(v * 1.06 > 255 ? 255 : v * 1.06); A[o + 3] = 255;
    }
    const mpp = 0.064 / N;
    const nrm = heightToNormal(H, N, N, () => mpp, () => mpp, true, true);
    const map = dataTex(A, N, N, { srgb: true, wrapU: true, wrapV: true }), normal = dataTex(nrm, N, N, { wrapU: true, wrapV: true });
    for (const t of [map, normal]) t.repeat.set(1 / 0.064, 1 / 0.064);
    return { map, normal };
  }
  function blurTexture(F, c) {
    const N = 256, d = new Uint8Array(N * 4);
    const nz = vnoise(64, 1, 51);
    for (let i = 0; i < N; i++) {
      const r = lerp(c.r0, F.rCut, i / (N - 1));
      const cov = F.coverage(r);
      // smeared knife-edge highlights: rings at the star crests, the Y junction and the leg flare into the rim
      const ring = (r0_, w) => Math.exp(-Math.pow((r - r0_) / w, 2));
      const streak = 0.62 + 0.26 * nz((i / N) * 64, 0) + 0.3 * ring(0.062, 0.006) + 0.34 * ring(c.rS + 0.006, 0.007) + 0.22 * ring(c.rE - 0.012, 0.006);
      const b = Math.round(clamp(streak, 0, 1) * 255);
      d[i * 4] = b; d[i * 4 + 1] = b; d[i * 4 + 2] = b; d[i * 4 + 3] = Math.round(clamp(cov * 1.12, 0, 1) * 255);
    }
    const t = new THREE.DataTexture(d, N, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.colorSpace = THREE.NoColorSpace; t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; t.needsUpdate = true;
    return t;
  }

  // ───────────────────────────── per-axle geometry (canonical right wheel) ─────────────────────────────
  function buildAxle(front, detail) {
    const c = axleConfig(front);
    const F = faceModel(c);
    const hi = detail >= 1;
    const segs = hi ? 128 : 64;

    // ── brake stack placement from the spoke back (≥ 7 mm clearance to the caliper face) ──
    let minBack = 1;
    for (let r = c.calR1; r <= c.calR2; r += 0.002) minBack = Math.min(minBack, F.xk(r));
    c.xCo = minBack - 0.007;
    c.xCi = c.xCo - c.calT;                // outer caliper half: inner face
    c.xDo = c.xCi - c.padGap;              // disc outer face
    c.xD = c.xDo - c.tD / 2;
    c.xDi = c.xD - c.tD / 2;
    c.xHat = F.xk(0.095) - 0.0015;         // bell hat face (against the wheel hub)

    // ── tyre ──
    const prof = tyreProfile(c, detail);
    const gbT = new GB();
    lathe(gbT, prof.pts.map((p) => ({ x: p.x, r: p.r, hard: p.hard, v: p.v, c: p.c })), hi ? 100 : 60, { sgn: 1, uScale: 2 });
    const tyre = gbT.build(false);

    // ── rim face (spokes, walls, backs) ──
    const rings = F.rings(detail);
    const nI = hi ? 2 : 1, nO = hi ? 3 : 2;
    const RD = rings.map((r) => F.legCols(r, nI, nO));
    const gbF = new GB();
    const aoTop = (h) => clamp(1 + 38 * Math.min(0, h), 0.6, 1);
    const P = (k, r, u, x) => { const th = (k * TAU) / 5 + u / r; return [x, r * Math.cos(th), -r * Math.sin(th)]; };
    const tops = [];                     // top panels' vertex grids (rows = rings), re-shaded below
    for (let k = 0; k < 5; k++) {
      for (const side of [1, -1]) {
        for (let p = 0; p < 5; p++) {
          const grid = [];
          tops.push({ k, side, p, grid });
          for (let i = 0; i < rings.length; i++) {
            const r = rings[i];
            const pan = side > 0 ? RD[i].panels[p] : RD[i].panels[4 - p].slice().reverse();
            const row = [];
            for (const [u0, h] of pan) { const q = P(k, r, side * u0, F.xb(r) + h); row.push(gbF.v(q[0], q[1], q[2], 1, 0, 0, q[2] * -1, q[1], aoTop(h))); }
            grid.push(row);
          }
          for (let i = 0; i < rings.length - 1; i++) {
            const A = grid[i], B = grid[i + 1];
            for (let j = 0; j < A.length - 1; j++) gbF.q(A[j], A[j + 1], B[j + 1], B[j]);
          }
        }
        // window walls: edge 'I' (small window) & 'O' (large window)
        for (const edge of ['I', 'O']) {
          const open = rings.map((r, i) => (edge === 'I' ? RD[i].sg : RD[i].lg) > 1e-7);
          const facePlusU = (edge === 'O') === (side > 0);
          let i = 0;
          while (i < rings.length) {
            if (!open[i]) { i++; continue; }
            let a = i; while (i < rings.length && open[i]) i++;
            const i0 = Math.max(0, a - 1), i1 = Math.min(rings.length - 1, i);
            const T = [], B = [];
            for (let m = i0; m <= i1; m++) {
              const r = rings[m], d = RD[m];
              const pan = edge === 'I' ? d.panels[0][0] : d.panels[4][1];
              const uE = pan[0], hE = pan[1];
              const uc = 0.0018 * (edge === 'I' ? d.oI : d.oO);
              const uB = edge === 'I' ? uE + uc : uE - uc;
              const qt = P(k, r, side * uE, F.xb(r) + hE), qb = P(k, r, side * uB, F.xk(r));
              T.push(gbF.v(qt[0], qt[1], qt[2], 1, 0, 0, -qt[2], qt[1], 0.85));
              B.push(gbF.v(qb[0], qb[1], qb[2], 1, 0, 0, -qb[2], qb[1], 0.32));
            }
            for (let m = 0; m < T.length - 1; m++) {
              if (facePlusU) { gbF.t(T[m], B[m], B[m + 1]); gbF.t(T[m], B[m + 1], T[m + 1]); }
              else { gbF.t(T[m], B[m + 1], B[m]); gbF.t(T[m], T[m + 1], B[m + 1]); }
            }
          }
        }
        // spoke backs (faces −X), up to the barrel
        const back = [];
        for (let i = 0; i < rings.length; i++) {
          const r = rings[i];
          const d = RD[i];
          const uI = d.uI + 0.0018 * d.oI, uO = d.uO - 0.0018 * d.oO;
          const cols = [uI, (uI + uO) / 2, uO].map((u) => side * u);
          if (side < 0) cols.reverse();
          back.push(cols.map((u) => { const q = P(k, r, u, F.xk(r)); return gbF.v(q[0], q[1], q[2], -1, 0, 0, -q[2], q[1], 0.3); }));
        }
        for (let i = 0; i < back.length - 1; i++) { const A = back[i], B = back[i + 1]; for (let j = 0; j < A.length - 1; j++) gbF.q(A[j], B[j], B[j + 1], A[j + 1]); }
      }
    }
    const face = gbF.build(true);
    {
      // Machined facets. Each top panel (chamfers, the two slopes, the crest land) is shaded as ONE plane across its
      // width: normal = chord (first → last column) × along-spoke tangent, the tangent taken from the analytic face
      // model by a central difference over ±dR in r. Area-weighted vertex normals instead picked up the uneven ring
      // spacing and the twist of skewed quads, which a mirror finish showed as crinkled "liquid metal". Panels already
      // own their vertices, so every chamfer / crest / valley boundary stays a crisp normal break.
      const nA = face.attributes.normal, dR = 0.0025;
      const RDm = rings.map((r) => F.legCols(Math.max(c.r0, r - dR), nI, nO));
      const RDp = rings.map((r) => F.legCols(Math.min(F.rCut, r + dR), nI, nO));
      const ends = (d, p, side) => { const pan = side > 0 ? d.panels[p] : d.panels[4 - p].slice().reverse(); return [pan[0], pan[pan.length - 1]]; };
      const at = (k, r, side, q) => P(k, r, side * q[0], F.xb(r) + q[1]);
      for (const { k, side, p, grid } of tops) {
        const ns = rings.map((r, i) => {
          const [a, b] = ends(RD[i], p, side), A = at(k, r, side, a), B = at(k, r, side, b);
          const ch = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
          if (Math.hypot(ch[0], ch[1], ch[2]) < 2e-5) return null;           // collapsed panel: no plane here
          const rm = Math.max(c.r0, r - dR), rp = Math.min(F.rCut, r + dR);
          const [am, bm] = ends(RDm[i], p, side), [ap, bp] = ends(RDp[i], p, side);
          const M0 = at(k, rm, side, am), M1 = at(k, rm, side, bm), N0 = at(k, rp, side, ap), N1 = at(k, rp, side, bp);
          const al = [0, 1, 2].map((j) => (N0[j] + N1[j] - M0[j] - M1[j]) / 2);
          const n = [ch[1] * al[2] - ch[2] * al[1], ch[2] * al[0] - ch[0] * al[2], ch[0] * al[1] - ch[1] * al[0]];
          const L = Math.hypot(n[0], n[1], n[2]); if (L < 1e-12) return null;
          const s = n[0] < 0 ? -1 / L : 1 / L;                                 // top panels face outboard (+X)
          return n.map((v) => v * s);
        });
        for (let i = 0; i < ns.length; i++) {                                 // collapsed rings borrow the nearest plane
          if (ns[i]) continue;
          for (let d = 1; d < ns.length; d++) { const q = ns[i - d] || ns[i + d]; if (q) { ns[i] = q; break; } }
        }
        grid.forEach((row, i) => { const n = ns[i]; if (n) for (const id of row) nA.setXYZ(id, n[0], n[1], n[2]); });
      }
      nA.needsUpdate = true;
    }

    // ── rim body: centre bore wall + barrel + inboard flange ──
    const gbB = new GB();
    lathe(gbB, [{ x: F.xb(c.r0), r: c.r0, c: 0.6 }, { x: F.xk(c.r0), r: c.r0, c: 0.3 }], hi ? 48 : 24, { sgn: 1, uv: 'planar' });
    const RWh = c.RW / 2, xk0 = F.xk(c.rBi);
    lathe(gbB, [
      { x: xk0, r: c.rBi, c: 0.62 },
      { x: xk0 - 0.014, r: c.rBi, c: 0.55 },
      { x: -0.02, r: c.rBi - 0.0012, c: 0.42 },
      { x: -0.045, r: c.rBi - 0.004, c: 0.36 },
      { x: -0.062, r: c.rBi - 0.0092, c: 0.32 },
      { x: -RWh + 0.032, r: c.rBi - 0.0092, c: 0.32 },
      { x: -RWh + 0.012, r: c.rBi - 0.002, c: 0.36 },
      { x: -RWh - 0.003, r: c.rBi, hard: true, c: 0.45 },
      { x: -RWh - 0.008, r: c.rBi + 0.004, c: 0.55 },
      { x: -RWh - 0.008, r: c.rFl - 0.003, c: 0.7 },
      { x: -RWh - 0.0063, r: c.rFl - 0.0004, c: 0.75 },
      { x: -RWh - 0.003, r: c.rFl, c: 0.7 },
      { x: -RWh + 0.001, r: c.rFl - 0.0025, c: 0.5 },
    ], segs, { sgn: 1, uv: (y, z, p, j) => [(j / segs) * TAU * c.rBi, p.x] });
    {
      // face ring (r ≥ rCut): top surface tucked 0.25 mm under the spoke mesh edge so no crack can show, and its back
      const rA = F.rCut - 0.0025, nR = 5, top = [], bk = [];
      for (let k = 0; k <= nR; k++) { const r = lerp(c.rF, rA, k / nR); top.push({ x: F.xb(r) - (r < F.rCut + 0.0005 ? 0.00025 : 0), r, c: 1 }); }
      lathe(gbB, top, segs, { sgn: 1, uv: 'planar' });
      for (let k = 0; k <= 2; k++) { const r = lerp(rA, c.rBi, k / 2); bk.push({ x: F.xk(r), r, c: 0.35 }); }
      lathe(gbB, bk, segs, { sgn: 1, uv: 'planar' });
    }
    const body = gbB.build(false);

    // ── diamond-cut lip (polar uv for concentric machining anisotropy) ──
    const gbL = new GB();
    const xL = c.xL;
    lathe(gbL, [
      { x: xL - 0.0085, r: c.rFl - 0.0012 },
      { x: xL - 0.0070, r: c.rFl },
      { x: xL - 0.0030, r: c.rFl },
      { x: xL - 0.0009, r: c.rFl - 0.0008 },
      { x: xL, r: c.rFl - 0.0030, hard: true },
      { x: xL, r: c.rF + 0.0022, hard: true },
      { x: xL - 0.0025, r: c.rF },
    ], segs, { sgn: 1, uv: (y, z, p, j) => [(j / segs) * 64, p.r * 40] });
    const lip = gbL.build(false);

    // ── centre-lock nut (castellated) + engraved centre cap ──
    const hn = front ? 0.026 : 0.030;
    const xN0 = F.xb(c.r0) + 0.0004;
    const nutShape = (() => {
      const bev = 0.0011, Ro = c.rNut - bev, notchD = 0.0036, notchW = 0.0058, nN = 12, Rin = Ro - notchD;
      const pts = [];
      for (let k = 0; k < nN; k++) {
        const a1 = ((k + 0.5) / nN) * TAU, span = TAU / nN;
        const h1 = (notchW / 2 + bev) / Ro, h2 = (notchW / 2 + bev) / Rin;
        const aS = a1 - span / 2 + h1, aE = a1 + span / 2 - h1;
        for (let s = 0; s <= 5; s++) { const a = lerp(aS, aE, s / 5); pts.push(new THREE.Vector2(Ro * Math.cos(a), Ro * Math.sin(a))); }
        const an = a1 + span / 2;
        pts.push(new THREE.Vector2(Rin * Math.cos(an - h2), Rin * Math.sin(an - h2)));
        pts.push(new THREE.Vector2(Rin * Math.cos(an + h2), Rin * Math.sin(an + h2)));
      }
      const sh = new THREE.Shape(pts);
      const hole = new THREE.Path(); hole.absarc(0, 0, c.rCap + 0.0008 + bev, 0, TAU, true); sh.holes.push(hole);
      return sh;
    })();
    const nutG = extrudeYZ(nutShape, xN0, hn, { bevel: 0.0011, bevelSeg: 2, curveSeg: 30 });
    const hubUV = (g, cxU, scale) => {
      const p = g.attributes.position; const uv = new Float32Array(p.count * 2);
      for (let i = 0; i < p.count; i++) { uv[i * 2] = cxU + ((-p.getZ(i)) / scale) * 0.5; uv[i * 2 + 1] = 0.5 + p.getY(i) / scale; }
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      return g;
    };
    hubUV(nutG, 0.25, 0.1);
    const xCap = xN0 + hn - 0.0035;
    const gbC = new GB();
    const capProf = [{ x: xCap + 0.0024, r: 0 }];
    for (let k = 1; k <= 8; k++) { const t = k / 8, rr = t * 0.0204; capProf.push({ x: xCap + 0.0024 - 0.0019 * t * t, r: rr }); }
    capProf.push({ x: xCap + 0.0012, r: 0.0212, hard: true }, { x: xCap + 0.0012, r: 0.0228, hard: true }, { x: xCap - 0.006, r: 0.0228 });
    capProf.reverse();
    lathe(gbC, capProf, hi ? 48 : 28, { sgn: 1, uv: (y, z) => [0.75 + (-z / 0.05) * 0.5, 0.5 + y / 0.05] });
    const cap = gbC.build(false);

    // ── carbon-ceramic disc (vented) ──
    const gbD = new GB();
    const ro = c.rDo, ri = c.rDi, tv = c.tD * 0.42, xo = c.xDo, xi = c.xDi, xd = c.xD;
    const duv = (y, z) => [0.5 + (-z) / (2 * 1.02 * ro), 0.5 + y / (2 * 1.02 * ro)];
    lathe(gbD, [
      { x: xd + tv / 2, r: ro, c: 0.9 }, { x: xo - 0.0008, r: ro, hard: true }, { x: xo, r: ro - 0.0008, hard: true },
      { x: xo, r: (ro + ri) / 2 }, { x: xo, r: ri + 0.0006, hard: true }, { x: xo - 0.0006, r: ri, hard: true, c: 0.6 },
      { x: xi + 0.0006, r: ri, hard: true, c: 0.6 }, { x: xi, r: ri + 0.0006, hard: true, c: 0.7 }, { x: xi, r: ro - 0.0008, hard: true, c: 0.7 },
      { x: xi + 0.0008, r: ro, hard: true, c: 0.9 }, { x: xd - tv / 2, r: ro, c: 0.9 },
    ], hi ? 112 : 64, { sgn: 1, uv: (y, z) => duv(y, z) });
    {
      const nV = hi ? 48 : 30, dep = 0.022, dv = 0.0027 / ro, kap = 0.14;
      const at = (r, a, x) => [x, r * Math.cos(a), -r * Math.sin(a)];
      const uvp = (P) => duv(P[1], P[2]);
      for (let k = 0; k < nV; k++) {
        const p0 = (k * TAU) / nV, p1 = ((k + 1) * TAU) / nV;
        const xa = xd - tv / 2, xb = xd + tv / 2, rb = ro - dep;
        const radial = (a) => [0, Math.cos(a), -Math.sin(a)];
        // vane end cap
        quadO(gbD, at(ro, p0 - dv, xa), at(ro, p0 + dv, xa), at(ro, p0 + dv, xb), at(ro, p0 - dv, xb), radial(p0), 0.85, uvp);
        // channel (curved vanes: the channel sweeps by kap towards the hub)
        const A0 = p0 + dv, A1 = p1 - dv, B0 = p0 + dv + kap, B1 = p1 - dv + kap;
        quadO(gbD, at(ro, A0, xb), at(ro, A1, xb), at(rb, B1, xb), at(rb, B0, xb), [-1, 0, 0], 0.22, uvp);
        quadO(gbD, at(ro, A0, xa), at(ro, A1, xa), at(rb, B1, xa), at(rb, B0, xa), [1, 0, 0], 0.22, uvp);
        const tng = (a) => [0, -Math.sin(a), -Math.cos(a)];
        quadO(gbD, at(ro, A0, xa), at(rb, B0, xa), at(rb, B0, xb), at(ro, A0, xb), tng(A0 + kap / 2), 0.28, uvp);
        quadO(gbD, at(ro, A1, xa), at(rb, B1, xa), at(rb, B1, xb), at(ro, A1, xb), tng(A1 + kap / 2).map((v) => -v), 0.28, uvp);
        quadO(gbD, at(rb, B0, xa), at(rb, B1, xa), at(rb, B1, xb), at(rb, B0, xb), radial((B0 + B1) / 2), 0.07, uvp);
      }
    }
    const disc = gbD.build(false);

    // ── aluminium bell + drive bobbins + valve ──
    const gbA = new GB();
    lathe(gbA, [
      { x: xo + 0.0005, r: ri + 0.011, c: 0.8 }, { x: xo + 0.0065, r: ri + 0.011, hard: true }, { x: xo + 0.0065, r: ri + 0.001, hard: true },
      { x: xo + 0.0085, r: ri - 0.002 }, { x: lerp(xo + 0.0085, c.xHat - 0.004, 0.5), r: lerp(ri - 0.002, 0.104, 0.5) - 0.002 },
      { x: c.xHat - 0.004, r: 0.104 }, { x: c.xHat - 0.0008, r: 0.1015 }, { x: c.xHat, r: 0.098, hard: true },
      { x: c.xHat, r: 0.047, hard: true }, { x: c.xHat - 0.007, r: 0.047, c: 0.5 },
    ], hi ? 96 : 48, { sgn: 1, uv: 'planar' });
    const extras = [];
    const nBob = 10;
    for (let k = 0; k < nBob; k++) {
      const a = ((k + 0.5) * TAU) / nBob, rr = ri + 0.0045;
      const g1 = new THREE.CylinderGeometry(0.0056, 0.0056, 0.009, hi ? 10 : 6).rotateZ(-Math.PI / 2).translate(xo + 0.0045, rr * Math.cos(a), -rr * Math.sin(a));
      const g2 = new THREE.CylinderGeometry(0.0072, 0.0072, 0.0022, hi ? 12 : 6).rotateZ(-Math.PI / 2).translate(xo + 0.0092, rr * Math.cos(a), -rr * Math.sin(a));
      extras.push(g1, g2);
    }
    {
      // valve stem on the face ring, centred in a large window's outer end
      const a = Math.PI / 5, rr = (c.rE + c.rF) / 2 + 0.001;
      const xb0 = F.xb(rr);
      const dir = new THREE.Vector3(0.82, 0.57 * Math.cos(a), -0.57 * Math.sin(a)).normalize();
      const stem = new THREE.CylinderGeometry(0.0032, 0.0036, 0.008, hi ? 10 : 6);
      const capG = new THREE.CylinderGeometry(0.0040, 0.0040, 0.0065, hi ? 12 : 6).translate(0, 0.0068, 0);
      for (const g of [stem, capG]) {
        g.translate(0, 0.004, 0);
        g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir));
        g.translate(xb0, rr * Math.cos(a), -rr * Math.sin(a));
        extras.push(g);
      }
    }
    const alu = merge([gbA.build(false), ...extras]);

    // ── caliper (monobloc, rounded), pads, upright, duct ──
    const cal = caliperGeometry(c, hi);

    // ── blur disc (radial motion-blur surface over the spokes) ──
    const gbZ = new GB();
    const nZ = hi ? 26 : 14;
    const zProf = [];
    for (let k = 0; k <= nZ; k++) { const r = lerp(c.r0, F.rCut, k / nZ); zProf.push({ x: F.xb(r) + Math.max(F.Hc(r), 0) + 0.0012, r, v: k / nZ }); }
    zProf.reverse();
    lathe(gbZ, zProf, hi ? 72 : 40, { sgn: 1, uv: (y, z, p) => [clamp((p.r - c.r0) / (F.rCut - c.r0), 0, 1), 0.5] });
    const blur = gbZ.build(false);

    const proxy = shadowProxy(c, F, xN0 + hn - 0.003);

    return { c, F, tyre, prof, face, body, lip, nut: nutG, cap, disc, alu, blur, proxy, ...cal };
  }

  // Shadow-only stand-in for one wheel: ≈ 1.6 k tris and ONE caster per shadow pass instead of 8 detailed meshes
  // (≈ 58 k tris). Tyre + barrel as one closed section, the brake disc + bell as a solid disc, the centre-lock nut, and
  // the Stella face as a sheet at mid-spoke thickness with its 10 windows cut from the same analytic window functions, so
  // the spoke shadows turn with the wheel. Everything sits 3–7 mm inside the real surfaces: the detailed parts, which
  // still receive shadows, never self-shadow against it, and the wheel envelope seen by other captures is unchanged.
  function shadowProxy(c, F, xNutTop) {
    const gb = new GB();
    const hard = (pts) => pts.map(([x, r]) => ({ x, r, hard: true }));
    const xm = (r) => { const q = Math.max(r, c.r0); return F.xb(q) - 0.5 * F.T(q); };
    // tyre + barrel: hexagonal section from the barrel's inner skin to the crown
    const xO = c.xL - 0.005, rIn = c.rBi + 0.004, xc = c.W / 2 - (c.front ? 0.021 : 0.024) - 0.004, rb = (c.Rr + c.R) / 2;
    lathe(gb, hard([[-xO, rIn], [xO, rIn], [xO, rb], [xc, c.R - 0.007], [-xc, c.R - 0.007], [-xO, rb], [-xO, rIn]]), 40, { uv: 'planar' });
    // brake disc + bell (solid) and the centre-lock nut
    lathe(gb, hard([[c.xD, 0], [c.xD, c.rDo - 0.004]]), 40, { uv: 'planar' });
    lathe(gb, hard([[xm(0), c.rNut - 0.003], [xNutTop, c.rNut - 0.003], [xNutTop, 0]]), 24, { uv: 'planar' });
    // face: solid hub out to the large windows' inner end, the ten legs, then the solid face ring out to the lip
    const ring = (r0, r1, n) => { const p = []; for (let k = 0; k <= n; k++) { const r = lerp(r0, r1, k / n); p.push({ x: xm(r), r }); } return p; };
    lathe(gb, ring(0, c.rWs, 3), 40, { uv: 'planar' });
    lathe(gb, ring(c.rE, c.rF, 1), 40, { uv: 'planar' });
    const rs = [c.rS, F.rAp];
    for (let k = 0; k <= 14; k++) rs.push(lerp(c.rWs, c.rE, k / 14));
    rs.sort((a, b) => a - b);
    for (let k = 0; k < 5; k++) for (const side of [1, -1]) {
      let prev = null;
      for (const r of rs) {
        const u0 = F.SG(r), u1 = Math.max(u0, F.Ar(r) - F.LG(r));   // leg: small-window edge → large-window edge
        const row = [0, 0.5, 1].map((t) => { const th = (k * TAU) / 5 + (side * lerp(u0, u1, t)) / r; return gb.v(xm(r), r * Math.cos(th), -r * Math.sin(th), 1, 0, 0, 0, 0, 1); });
        if (prev) for (let j = 0; j < 2; j++) gb.q(prev[j], prev[j + 1], row[j + 1], row[j]);
        prev = row;
      }
    }
    return gb.build(false);
  }

  // Rounded "pebble" slab over a closed outline (shape coords (sx, sy) = (−z, y)) between x0 and x0 + T:
  // quarter-round edges of radius re, gently domed faces, optional bump(sx, sy, side, λ) (piston bulges).
  function pillow(outline, x0, T, re, domeTop, domeBot, bump, nIn, nRound, medial = null, medialR = 0) {
    const n = outline.length;
    let cx = 0, cy = 0, area = 0;
    for (let i = 0; i < n; i++) { const a = outline[i], b = outline[(i + 1) % n]; cx += a.x; cy += a.y; area += a.x * b.y - b.x * a.y; }
    cx /= n; cy /= n;
    const ccw = area > 0;
    re = Math.min(re, T / 2);
    const hw = T / 2 - re, xm = x0 + T / 2;
    const nrm = outline.map((p, i) => {
      const a = outline[(i - 1 + n) % n], b = outline[(i + 1) % n];
      let tx = b.x - a.x, ty = b.y - a.y; const L = Math.hypot(tx, ty) || 1; tx /= L; ty /= L;
      return ccw ? [-ty, tx] : [ty, -tx]; // inward
    });
    const inset = outline.map((p, i) => [p.x + nrm[i][0] * re, p.y + nrm[i][1] * re]);
    const rows = [];
    const interior = (side, dome) => {
      const ks = []; for (let k = 0; k <= nIn; k++) ks.push(k / nIn);
      if (side < 0) ks.reverse();
      for (const lam of ks) rows.push(inset.map(([qx, qy], i) => {
        const [mx, my] = medial ? medial(qx, qy, i, outline[i]) : [cx, cy];
        const sx = mx + lam * (qx - mx), sy = my + lam * (qy - my);
        const h = hw + re + dome * (1 - lam * lam) + (bump ? bump(sx, sy, side, lam) : 0);
        return [sx, sy, side * h];
      }));
    };
    interior(1, domeTop);
    for (let k = 1; k <= nRound; k++) { const ph = (Math.PI / 2) * (1 - k / nRound); rows.push(outline.map((p, i) => [p.x + nrm[i][0] * re * (1 - Math.cos(ph)), p.y + nrm[i][1] * re * (1 - Math.cos(ph)), hw + re * Math.sin(ph)])); }
    if (hw > 1e-5) rows.push(outline.map((p) => [p.x, p.y, -hw]));
    for (let k = 1; k <= nRound; k++) { const ph = -(Math.PI / 2) * (k / nRound); rows.push(outline.map((p, i) => [p.x + nrm[i][0] * re * (1 - Math.cos(ph)), p.y + nrm[i][1] * re * (1 - Math.cos(ph)), -hw + re * Math.sin(ph)])); }
    rows.pop(); // last bottom-round row equals the first bottom-interior row (λ = 1)
    interior(-1, domeBot);
    const gb = new GB();
    const ids = rows.map((row) => row.map(([sx, sy, h]) => gb.v(xm + h, sy, -sx, 1, 0, 0, 0, 0, 1)));
    // orientation: the top interior must face +x
    const P = gb.P, pt = (id) => [P[id * 3], P[id * 3 + 1], P[id * 3 + 2]];
    const a = pt(ids[nIn - 1][0]), b = pt(ids[nIn - 1][1]), cc = pt(ids[nIn][1]);
    const ux = b[1] - a[1], uz = b[2] - a[2], vx = cc[1] - a[1], vz = cc[2] - a[2];
    const flip = ux * vz - uz * vx < 0; // x component of (b−a)×(c−a) must be > 0
    for (let k = 0; k < rows.length - 1; k++) for (let i = 0; i < n; i++) {
      const i1 = (i + 1) % n, A = ids[k][i], B = ids[k][i1], C = ids[k + 1][i1], D = ids[k + 1][i];
      if (!flip) gb.q(A, B, C, D); else gb.q(A, D, C, B);
    }
    // weld coincident vertices (collapsed medial rows) so the vaulted face shades without a seam
    let g = gb.build(false);
    try { g = mergeVertices(g, 1e-6); } catch (e) { /* keep unwelded */ }
    g.computeVertexNormals();
    if (medialR > 0) {
      // the two sides' λ = 0 rows interleave along the medial arc: average their normals so the vault shades seamlessly
      const p = g.attributes.position, nA = g.attributes.normal, ids = [];
      for (let i = 0; i < p.count; i++) if (Math.abs(Math.hypot(p.getY(i), p.getZ(i)) - medialR) < 1e-5) ids.push(i);
      const acc = ids.map(() => new THREE.Vector3());
      const v = new THREE.Vector3(), w = new THREE.Vector3();
      ids.forEach((i, k) => {
        v.fromBufferAttribute(p, i);
        for (const j of ids) {
          if (Math.sign(nA.getX(i)) !== Math.sign(nA.getX(j))) continue;
          if (w.fromBufferAttribute(p, j).distanceTo(v) < 0.006) acc[k].x += nA.getX(j), acc[k].y += nA.getY(j), acc[k].z += nA.getZ(j);
        }
      });
      ids.forEach((i, k) => { acc[k].normalize(); nA.setXYZ(i, acc[k].x, acc[k].y, acc[k].z); });
    }
    return g;
  }

  function caliperGeometry(c, hi) {
    const psiC = c.calPsi, Phi = c.calPhi, r1 = c.calR1, r2 = c.calR2;
    const rm = (r1 + r2) / 2;
    // kidney outline following the disc arc, superellipse corners, piston bulges on the inner edge
    const kidney = (A, B, n, bulges, bulgeAmt) => {
      const pts = [];
      const N = hi ? 60 : 36;
      for (let k = 0; k < N; k++) {
        const t = (k / N) * TAU;
        const ct = Math.cos(t), st = Math.sin(t);
        const a = A * Math.sign(ct) * Math.pow(Math.abs(ct), 2 / n);
        let b = B * Math.sign(st) * Math.pow(Math.abs(st), 2 / n);
        if (st < 0 && bulges) { let s = 0; for (const ap of bulges) s += Math.exp(-Math.pow((a - ap * A) / (0.15 * A), 2)); b -= bulgeAmt * s * Math.pow(Math.abs(st), 0.5); }
        const q = ptYZ(rm + b, psiC + a / rm); q.a = a; // t and 2π − t share `a` → identical medial targets
        pts.push(q);
      }
      return pts;
    };
    const A = Phi * rm, B = (r2 - r1) / 2;
    const pist = c.pistons >= 6 ? [-0.62, 0, 0.62] : [-0.42, 0.42];
    const rP = c.rDo - 0.029;
    const pistonXY = pist.map((ap) => ptYZ(rP, psiC + (ap * A) / rm));
    const bump = (amp) => (sx, sy, side, lam) => {
      let s = 0; for (const q of pistonXY) s += Math.exp(-((sx - q.x) ** 2 + (sy - q.y) ** 2) / (0.019 * 0.019));
      return amp * s * (1 - Math.pow(lam, 8)) * (side > 0 ? 1 : 1);
    };
    const nIn = hi ? 5 : 3, nRd = hi ? 4 : 3;
    // interior rows collapse onto the medial arc (r = rm), so the banana never folds and the face vaults across its height
    const medial = (sx, sy, i, o) => { const psi = clamp(psiC + (o && o.a !== undefined ? o.a / rm : Math.atan2(sy, -sx) - psiC), psiC - Phi * 0.8, psiC + Phi * 0.8); const q = ptYZ(rm, psi); return [q.x, q.y]; };
    const outer = pillow(kidney(A, B, 3.4, pist, 0.0055), c.xCi, c.calT, 0.0105, 0.0022, 0.0005, (sx, sy, side, lam) => (side > 0 ? bump(0.0022)(sx, sy, side, lam) : 0), nIn, nRd, medial, rm);
    const inner = pillow(kidney(A, B, 3.4, pist, 0.0055), c.xDi - c.padGap - c.calT, c.calT, 0.0095, 0.0005, 0.0016, (sx, sy, side, lam) => (side < 0 ? bump(0.0022)(sx, sy, side, lam) : 0), nIn, nRd, medial, rm);
    // bridges over the disc rim (two end bridges + a centre strut), leaving windows onto the pads
    const bridges = [];
    const bridge = (psi0, psi1) => {
      const rA = c.rDo + 0.005, rB = r2 - 0.004;
      const aH = ((psi1 - psi0) / 2) * ((rA + rB) / 2), bH = (rB - rA) / 2;
      const pts = [];
      for (let k = 0; k < 28; k++) {
        const t = (k / 28) * TAU, ct = Math.cos(t), st = Math.sin(t);
        const a = aH * Math.sign(ct) * Math.pow(Math.abs(ct), 0.5), b = bH * Math.sign(st) * Math.pow(Math.abs(st), 0.5);
        pts.push(ptYZ((rA + rB) / 2 + b, (psi0 + psi1) / 2 + a / ((rA + rB) / 2)));
      }
      const x0 = c.xDi - c.padGap - 0.008, T = c.tD + 2 * c.padGap + 0.016;
      bridges.push(pillow(pts, x0, T, 0.004, 0, 0, null, 2, hi ? 3 : 2));
    };
    const endW = 0.21;
    bridge(psiC - Phi + 0.03, psiC - Phi + 0.03 + endW);
    bridge(psiC + Phi - 0.03 - endW, psiC + Phi - 0.03);
    bridge(psiC - 0.04, psiC + 0.04);
    // bleed nipple + brake-line boss on the top of the outer half
    const extras = [];
    {
      const psi = psiC + Phi * 0.72, rr = r2 - 0.002;
      const g = new THREE.CylinderGeometry(0.0038, 0.0045, 0.012, 10);
      g.rotateZ(-Math.PI / 2); // along x... then tilt radially
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0.25, Math.sin(psi), Math.cos(psi)).normalize()));
      g.translate(c.xCi + c.calT * 0.5, rr * Math.sin(psi), rr * Math.cos(psi));
      extras.push(g);
    }
    const caliper = merge([outer, inner, ...bridges, ...extras]);
    // AO: inner half darker
    {
      const p = caliper.attributes.position, col = caliper.attributes.color;
      for (let i = 0; i < p.count; i++) { const x = p.getX(i); const k = x < c.xDi ? 0.55 : x < c.xCi ? 0.78 : 1; col.setXYZ(i, k, k, k); }
    }
    // decal: "541 P" on the outer face, baseline along the arc tangent, letter-up radially outward; conformed to the dome
    const dW = Math.min(0.082, A * 0.75), dH = dW * 0.25;
    const rD = rm + B * 0.34;
    const tU = new THREE.Vector3(0, Math.cos(psiC), -Math.sin(psiC));   // increasing ψ
    const tV = new THREE.Vector3(0, Math.sin(psiC), Math.cos(psiC));    // radial
    const cen = new THREE.Vector3(0, rD * Math.sin(psiC), rD * Math.cos(psiC));
    const probe = new THREE.Mesh(outer); probe.updateMatrixWorld(true);
    const rc = new THREE.Raycaster();
    const gbS = new GB();
    const nu = 10, nv = 3, grid = [];
    for (let j = 0; j <= nv; j++) {
      const row = [];
      for (let i = 0; i <= nu; i++) {
        const q = cen.clone().addScaledVector(tU, (i / nu - 0.5) * dW).addScaledVector(tV, (j / nv - 0.5) * dH);
        rc.set(new THREE.Vector3(c.xCo + 0.05, q.y, q.z), new THREE.Vector3(-1, 0, 0));
        const hit = rc.intersectObject(probe, false)[0];
        const x = hit ? hit.point.x + 0.00035 : c.xCo + 0.0005;
        const nn = hit && hit.face ? hit.face.normal : new THREE.Vector3(1, 0, 0);
        row.push(gbS.v(x, q.y, q.z, nn.x, nn.y, nn.z, i / nu, j / nv, 1));
      }
      grid.push(row);
    }
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) gbS.q(grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]);
    const decal = gbS.build(false);
    {
      // make sure the decal faces +x
      const nA = decal.attributes.normal; const pA = decal.attributes.position; const idx = decal.index.array;
      const v0 = new THREE.Vector3().fromBufferAttribute(pA, idx[0]), v1 = new THREE.Vector3().fromBufferAttribute(pA, idx[1]), v2 = new THREE.Vector3().fromBufferAttribute(pA, idx[2]);
      const nf = v1.sub(v0).cross(v2.sub(v0));
      if (nf.x < 0) { for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; } }
      void nA;
    }

    // dark parts: pads, upright, mounting lugs, cooling duct
    const dark = [];
    const padShape = () => {
      const pts = []; const pA = Phi - 0.10, rA = c.rDo - 0.056, rB = c.rDo - 0.002;
      for (let k = 0; k <= 16; k++) pts.push(ptYZ(rB, psiC - pA + (2 * pA * k) / 16));
      for (let k = 16; k >= 0; k--) pts.push(ptYZ(rA, psiC - pA + (2 * pA * k) / 16));
      return new THREE.Shape(pts);
    };
    dark.push(extrudeYZ(padShape(), c.xDo + 0.0004, c.padGap - 0.0008, {}));
    dark.push(extrudeYZ(padShape(), c.xDi - c.padGap + 0.0004, c.padGap - 0.0008, {}));
    {
      const rr = c.rDo + 0.012, a = psiC + 0.085;
      dark.push(new THREE.CylinderGeometry(0.0028, 0.0028, c.tD + 2 * c.padGap + 0.01, 10).rotateZ(-Math.PI / 2).translate(c.xD, rr * Math.sin(a), rr * Math.cos(a)));
    }
    const xU1 = c.xDi - c.padGap - c.calT - 0.006, xU0 = xU1 - 0.030;
    dark.push(new THREE.CylinderGeometry(0.056, 0.064, 0.05, hi ? 36 : 18, 1).rotateZ(-Math.PI / 2).translate(xU0 - 0.004, 0, 0));
    const arm = (psi, rr, w0, w1) => capsuleShape(ptYZ(0.0, 0), w0, ptYZ(rr, psi), w1);
    dark.push(extrudeYZ(arm(98 * DEG, 0.205, 0.032, 0.019), xU0, 0.026, { bevel: 0.007, bevelSeg: 2 }));
    dark.push(extrudeYZ(arm(262 * DEG, 0.19, 0.034, 0.02), xU0, 0.026, { bevel: 0.007, bevelSeg: 2 }));
    dark.push(extrudeYZ(arm(c.front ? 4 * DEG : 176 * DEG, 0.165, 0.024, 0.013), xU0 + 0.002, 0.02, { bevel: 0.005, bevelSeg: 2 }));
    for (const s of [-1, 1]) {
      const psi = psiC + s * (Phi - 0.16), rr = r1 + 0.014;
      dark.push(extrudeYZ(capsuleShape(ptYZ(0.06, psi), 0.012, ptYZ(rr, psi), 0.012), xU1 - 0.006, 0.014, { bevel: 0.003, bevelSeg: 2 }));
    }
    {
      const duct = new THREE.BoxGeometry(0.036, 0.03, 0.13, 1, 1, 1);
      duct.rotateX(-0.28); duct.translate(xU0 - 0.024, -0.07, -0.115);
      const col = new Float32Array(duct.attributes.position.count * 3).fill(0.35);
      duct.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      dark.push(duct);
    }
    const darkG = merge(dark);
    return { caliper, decal, dark: darkG };
  }

  // ───────────────────────────── caches ─────────────────────────────
  const cache = { axle: {}, tex: {}, disc: null, hub: undefined, carbon: null, script: {} };
  function axleSet(front, detail) {
    const key = (front ? 'F' : 'R') + (detail >= 1 ? 'h' : 'l');
    if (cache.axle[key]) return cache.axle[key];
    const a = buildAxle(front, detail);
    const rightSet = { tyre: a.tyre, face: a.face, body: a.body, lip: a.lip, hub: merge([a.nut, a.cap]), disc: a.disc, alu: a.alu, blur: a.blur, caliper: a.caliper, decal: a.decal, dark: a.dark, proxy: a.proxy };
    const leftSet = {
      tyre: rotY180(a.tyre), face: mirrorX(a.face), body: mirrorX(a.body), lip: mirrorX(a.lip),
      hub: merge([mirrorX(a.nut.index ? a.nut : prep(a.nut)), rotY180(a.cap)]),
      disc: mirrorX(a.disc), alu: mirrorX(a.alu), blur: mirrorX(a.blur), caliper: mirrorX(a.caliper), decal: mirrorX(a.decal, true), dark: mirrorX(a.dark),
      proxy: mirrorX(a.proxy),
    };
    for (const s of [rightSet, leftSet]) {
      for (const g of Object.values(s)) { g.computeBoundingSphere(); g.computeBoundingBox(); }
      try { s.lip.computeTangents(); } catch (e) { /* derivative TBN fallback */ }
    }
    const res = { a, R: rightSet, L: leftSet };
    cache.axle[key] = res;
    return res;
  }
  function tyreTex(front, detail, prof, c) {
    const key = (front ? 'F' : 'R') + (detail >= 1 ? 'h' : 'l');
    if (cache.tex[key] === undefined) { try { cache.tex[key] = tyreTextures(c, prof, detail); } catch (e) { console.warn('[FWheels] tyre textures failed', e); cache.tex[key] = null; } }
    return cache.tex[key];
  }
  function discTex(detail) { if (cache.disc === null) { try { cache.disc = discTextures(detail); } catch (e) { console.warn('[FWheels] disc textures failed', e); cache.disc = false; } } return cache.disc || null; }
  function hubTex() { if (cache.hub === undefined) { try { cache.hub = hubTextures(); } catch (e) { cache.hub = null; } } return cache.hub; }
  function carbonTex() { if (!cache.carbon) { try { cache.carbon = carbonTextures(); } catch (e) { cache.carbon = null; } } return cache.carbon; }
  function scriptTex(dark) { const k = dark ? 'd' : 'w'; if (cache.script[k] === undefined) { try { cache.script[k] = scriptTexture(dark); } catch (e) { cache.script[k] = null; } } return cache.script[k]; }

  // ───────────────────────────── incandescence ramp (DESIGN §4) ─────────────────────────────
  // DESIGN §4 stops on [0, 1]; the hottest texels (core of the swept band at full heat) run past 1.0 into a
  // yellow-white "white-hot" extension, as a blackbody does, which is also what lets the core cross the bloom threshold.
  const RAMP = [[0.0, '#3a0400'], [0.35, '#8a1200'], [0.7, '#ff4a00'], [1.0, '#ffb040'], [1.18, '#fff1d6']];
  const glsl = (v) => (Number.isInteger(v) ? v.toFixed(1) : String(+v.toFixed(5)));
  const rampGLSL = (() => {
    const cs = RAMP.map(([t, h]) => { const col = new THREE.Color(h); return [t, col.r, col.g, col.b]; }); // linear
    const v3 = (q) => `vec3(${glsl(q[1])}, ${glsl(q[2])}, ${glsl(q[3])})`;
    return `vec3 fwHeatRamp(float t) {
      vec3 c = mix(${v3(cs[0])}, ${v3(cs[1])}, smoothstep(${glsl(cs[0][0])}, ${glsl(cs[1][0])}, t));
      c = mix(c, ${v3(cs[2])}, smoothstep(${glsl(cs[1][0])}, ${glsl(cs[2][0])}, t));
      c = mix(c, ${v3(cs[3])}, smoothstep(${glsl(cs[2][0])}, ${glsl(cs[3][0])}, t));
      c = mix(c, ${v3(cs[4])}, smoothstep(${glsl(cs[3][0])}, ${glsl(cs[4][0])}, t));
      return c;
    }`;
  })();

  // rotational motion blur of a planar-mapped albedo about uv centre(s); uv scaled by (sx, 1) to be metric
  const angularMap = (centreExpr, sx) => `
    #ifdef USE_MAP
      vec4 sampledDiffuseColor = texture2D( map, vMapUv );
      if ( uFwBlur > 0.002 ) {
        vec2 fwC = ${centreExpr};
        vec2 fwD = ( vMapUv - fwC ) * vec2( ${sx}, 1.0 );
        float fwSpread = uFwBlur * 3.14159;
        vec4 fwAcc = vec4( 0.0 );
        for ( int k = 0; k < 12; k ++ ) {
          float a = ( float( k ) / 11.0 - 0.5 ) * fwSpread;
          float ca = cos( a ), sa = sin( a );
          vec2 r = vec2( ca * fwD.x - sa * fwD.y, sa * fwD.x + ca * fwD.y ) / vec2( ${sx}, 1.0 );
          fwAcc += texture2D( map, fwC + r );
        }
        sampledDiffuseColor = mix( sampledDiffuseColor, fwAcc / 12.0, smoothstep( 0.0, 0.25, uFwBlur ) );
      }
      diffuseColor *= sampledDiffuseColor;
    #endif`;

  function patch(mat, key, { blur, heat, blurAlbedo, angular } = {}) {
    mat.onBeforeCompile = (sh) => {
      if (blur) sh.uniforms.uFwBlur = blur;
      if (heat) sh.uniforms.uFwHeat = heat;
      let fs = sh.fragmentShader;
      const decl = `${blur ? 'uniform float uFwBlur;\n' : ''}${heat ? 'uniform float uFwHeat;\n' + rampGLSL + '\n' : ''}`;
      fs = fs.replace('#include <common>', '#include <common>\n' + decl);
      if (blur) {
        fs = fs.replace('#include <normal_fragment_maps>', THREE.ShaderChunk.normal_fragment_maps.replace('mapN.xy *= normalScale;', 'mapN.xy *= normalScale * (1.0 - 0.92 * uFwBlur);'));
        if (angular) fs = fs.replace('#include <map_fragment>', angularMap(angular[0], angular[1]));
        else if (blurAlbedo) fs = fs.replace('#include <map_fragment>', THREE.ShaderChunk.map_fragment + `\n#ifdef USE_MAP\n diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${blurAlbedo}), 0.85 * uFwBlur);\n#endif\n`);
      }
      if (heat) {
        fs = fs.replace('#include <emissivemap_fragment>', `
          #ifdef USE_EMISSIVEMAP
            float fwH = texture2D( emissiveMap, vEmissiveMapUv ).r;
          #else
            float fwH = 1.0;
          #endif
          float fwT = clamp( uFwHeat * ( 0.62 + 0.56 * fwH ) - 0.12 * ( 1.0 - fwH ), 0.0, 1.18 );
          totalEmissiveRadiance = fwHeatRamp( fwT ) * ( 6.0 * fwT * fwT ) * step( 0.001, uFwHeat );
        `);
      }
      sh.fragmentShader = fs;
    };
    mat.customProgramCacheKey = () => key;
    return mat;
  }

  function resolveRim(entry) {
    const list = (typeof SPEC !== 'undefined' && SPEC && Array.isArray(SPEC.rims)) ? SPEC.rims : [];
    if (typeof entry === 'string') entry = list.find((r) => r.id === entry) || { id: entry };
    const def = list[0] || { id: 'forged-dark', hex: '#2a2c30', metalness: 0.85, roughness: 0.38 };
    const e = entry && typeof entry === 'object' ? entry : def;
    return {
      id: e.id || def.id, hex: e.hex || def.hex,
      metalness: typeof e.metalness === 'number' ? e.metalness : def.metalness,
      roughness: typeof e.roughness === 'number' ? e.roughness : def.roughness,
    };
  }
  function resolveCaliper(v) {
    const list = (typeof SPEC !== 'undefined' && SPEC && Array.isArray(SPEC.calipers)) ? SPEC.calipers : [];
    if (v && typeof v === 'object') return { id: v.id || '', hex: v.hex || '#f5c400' };
    if (typeof v === 'string') { const f = list.find((c) => c.id === v); if (f) return { id: f.id, hex: f.hex }; return { id: '', hex: v }; }
    if (typeof v === 'number') return { id: '', hex: v };
    return list[0] ? { id: list[0].id, hex: list[0].hex } : { id: 'giallo', hex: '#f5c400' };
  }

  // ───────────────────────────── public factory ─────────────────────────────
  function createWheel({ index = 0, renderer = null, detail = 1 } = {}) {
    index = clamp(Math.round(+index || 0), 0, 3);
    const sp = (typeof SPEC !== 'undefined' && SPEC) || {};
    const wp = (sp.wheelPos && sp.wheelPos[index]) || { x: index % 2 ? 0.86 : -0.86, y: 0.35, z: index < 2 ? -1.34 : 1.34, front: index < 2, side: index % 2 ? 'R' : 'L' };
    const front = wp.front !== undefined ? !!wp.front : index < 2;
    const left = wp.side ? wp.side === 'L' : (wp.x !== undefined ? wp.x < 0 : index % 2 === 0);
    const det = detail >= 1 ? 1 : 0.5;
    const set = axleSet(front, det);
    const G = left ? set.L : set.R;
    const { c } = set.a;
    const aniso = renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy ? Math.min(16, renderer.capabilities.getMaxAnisotropy()) : 8;

    const uBlur = { value: 0 }, uHeat = { value: 0 };
    const tt = tyreTex(front, det, set.a.prof, c);
    const dt = discTex(det);
    const ht = hubTex();
    for (const t of [tt && tt.normal, tt && tt.orm, dt && dt.map, dt && dt.normal, dt && dt.orm]) if (t && t.anisotropy !== aniso) { t.anisotropy = aniso; t.needsUpdate = true; }

    const M = {};
    M.tyre = patch(new THREE.MeshPhysicalMaterial({
      name: 'FWheels.tyre', color: new THREE.Color(0.024, 0.024, 0.0245), roughness: 1, metalness: 0,
      normalMap: tt ? tt.normal : null, roughnessMap: tt ? tt.orm : null, aoMap: tt ? tt.orm : null, aoMapIntensity: 1, map: tt ? tt.albedo : null,
      sheen: 0.22, sheenRoughness: 0.5, sheenColor: new THREE.Color(0.035, 0.036, 0.04), specularIntensity: 0.6, vertexColors: true,
    }), 'fw-tyre', { blur: uBlur });
    if (!tt) M.tyre.roughness = 0.9;
    M.face = new THREE.MeshPhysicalMaterial({ name: 'FWheels.rimFace', vertexColors: true, clearcoat: 0.5, clearcoatRoughness: 0.12 });
    M.body = new THREE.MeshPhysicalMaterial({ name: 'FWheels.rimBody', vertexColors: true, clearcoat: 0.3, clearcoatRoughness: 0.2, envMapIntensity: 0.7 });
    {
      // Inboard barrel + flange: darker, rougher, uncoated cast finish. Left wheels use mirrored geometry, so wheel-local
      // x · side < 0 is toward the car centre; the side is a per-wheel uniform so all four wheels share one program.
      // The ramp ends at the wheel centre plane: the outboard barrel seen through the windows, the face ring and the bore
      // keep the finish.
      const uSide = { value: left ? -1 : 1 };
      M.body.onBeforeCompile = (sh) => {
        sh.uniforms.uFwSide = uSide;
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\nuniform float uFwSide;\nvarying float vFwX;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFwX = position.x * uFwSide;');
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying float vFwX;')
          .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
            float fwIn = 1.0 - smoothstep( -0.03, 0.005, vFwX );
            diffuseColor.rgb *= mix( 1.0, 0.35, fwIn );
            roughnessFactor = mix( roughnessFactor, 0.7, fwIn );`)
          .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
            #ifdef USE_CLEARCOAT
              material.clearcoat *= 1.0 - fwIn;
            #endif`);
      };
      M.body.customProgramCacheKey = () => 'fw-rimbody';
    }
    M.lip = new THREE.MeshPhysicalMaterial({ name: 'FWheels.lip', color: new THREE.Color('#d9dcdf'), metalness: 1, roughness: 0.22, anisotropy: 0.65, anisotropyRotation: Math.PI / 2 });
    M.hub = patch(new THREE.MeshPhysicalMaterial({ name: 'FWheels.centreLock', color: 0xffffff, map: ht ? ht.map : null, roughnessMap: ht ? ht.orm : null, metalnessMap: ht ? ht.orm : null, normalMap: ht && ht.normal ? ht.normal : null, roughness: 1, metalness: 1, clearcoat: 0.7, clearcoatRoughness: 0.14 }),
      'fw-hub', { blur: uBlur, angular: ['vec2( vMapUv.x < 0.5 ? 0.25 : 0.75, 0.5 )', '2.0'] });
    if (!ht) { M.hub.color.set('#b3000c'); M.hub.metalness = 0.9; M.hub.roughness = 0.3; }
    M.disc = patch(new THREE.MeshPhysicalMaterial({
      name: 'FWheels.disc', color: 0xffffff, map: dt ? dt.map : null, normalMap: dt ? dt.normal : null, roughnessMap: dt ? dt.orm : null, roughness: 1, metalness: 0.0,
      emissive: 0xffffff, emissiveMap: dt ? dt.heat : null, emissiveIntensity: 1, sheen: 0.18, sheenRoughness: 0.45, sheenColor: new THREE.Color(0.12, 0.12, 0.13),
      vertexColors: true, envMapIntensity: 0.8,
    }), 'fw-disc', { blur: uBlur, heat: uHeat, angular: ['vec2( 0.5 )', '1.0'] });
    if (!dt) { M.disc.color.set('#35353a'); M.disc.roughness = 0.55; }
    M.alu = new THREE.MeshPhysicalMaterial({ name: 'FWheels.bell', color: new THREE.Color('#5d6167'), metalness: 1, roughness: 0.34, vertexColors: true, envMapIntensity: 0.8 });
    M.caliper = new THREE.MeshPhysicalMaterial({ name: 'FWheels.caliper', color: 0xf5c400, metalness: 0, roughness: 0.35, clearcoat: 0.8, clearcoatRoughness: 0.08, vertexColors: true });
    M.decal = new THREE.MeshStandardMaterial({ name: 'FWheels.caliperScript', color: 0xffffff, roughness: 0.45, metalness: 0, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    M.dark = new THREE.MeshStandardMaterial({ name: 'FWheels.upright', color: new THREE.Color('#2e3034'), metalness: 0.55, roughness: 0.55, vertexColors: true, envMapIntensity: 0.55 });
    M.blur = new THREE.MeshStandardMaterial({ name: 'FWheels.speedBlur', transparent: true, depthWrite: false, opacity: 0 });
    // shadow-only proxy: writes nothing in colour passes. (A shadow-only layer can't be used: r186's shadow pass tests
    // layers against the main camera.)
    M.shadow = new THREE.MeshBasicMaterial({ name: 'FWheels.shadowProxy', colorWrite: false, depthWrite: false, side: THREE.DoubleSide });
    try { M.blur.map = blurTexture(set.a.F, c); } catch (e) { /* optional */ }

    const root = new THREE.Group(); root.name = `FWheels.wheel${index}`;
    const steer = new THREE.Group(); steer.name = 'steer';
    const spin = new THREE.Group(); spin.name = 'spin';
    root.add(steer); steer.add(spin);
    root.position.set(wp.x || 0, wp.y || c.R, wp.z || 0);
    const mk = (g, m, parent, cast = true, name = '') => { const o = new THREE.Mesh(g, m); o.name = name; o.castShadow = cast; o.receiveShadow = true; parent.add(o); return o; };
    // the detailed meshes receive shadows only; the wheel's shadow comes from one cheap proxy that spins with it
    const meshes = {
      tyre: mk(G.tyre, M.tyre, spin, false, 'tyre'),
      face: mk(G.face, M.face, spin, false, 'rimFace'),
      body: mk(G.body, M.body, spin, false, 'rimBody'),
      lip: mk(G.lip, M.lip, spin, false, 'lip'),
      hub: mk(G.hub, M.hub, spin, false, 'centreLock'),
      disc: mk(G.disc, M.disc, spin, false, 'disc'),
      alu: mk(G.alu, M.alu, spin, false, 'bell'),
      blur: mk(G.blur, M.blur, spin, false, 'speedBlur'),
      caliper: mk(G.caliper, M.caliper, steer, false, 'caliper'),
      decal: mk(G.decal, M.decal, steer, false, 'caliperScript'),
      dark: mk(G.dark, M.dark, steer, false, 'upright'),
      shadowProxy: mk(G.proxy, M.shadow, spin, true, 'wheelShadowProxy'),
    };
    meshes.blur.visible = false; meshes.blur.renderOrder = 2; meshes.face.renderOrder = 1;
    meshes.decal.renderOrder = 1;
    meshes.blur.userData.noAO = true; meshes.decal.userData.noAO = true;
    meshes.shadowProxy.receiveShadow = false; meshes.shadowProxy.userData.noAO = true; meshes.shadowProxy.raycast = () => { };

    let rimState = null, calState = null, blurV = 0;
    function setRimFinish(entry) {
      const f = resolveRim(entry);
      const carbon = f.id === 'carbon';
      const ct = carbon ? carbonTex() : null;
      const base = new THREE.Color(f.hex);
      // Oro Opaco: a physically plausible satin champagne-bronze F0 (linear), not the lifted SPEC hex: the lift pushed
      // #8a6b2f to a saturated mustard (R/B ≈ 8 linear) that merged with the Giallo calipers
      if (f.id === 'gold') { base.setRGB(0.62, 0.45, 0.22); f.metalness = 1; f.roughness = 0.38; }
      else if (f.metalness > 0.5) { for (const k of ['r', 'g', 'b']) base[k] = Math.min(1, base[k] * (1 + 1.25 * (1 - base[k]))); }
      for (const m of [M.face, M.body]) {
        const had = !!m.normalMap;
        if (carbon && ct) m.color.set('#ffffff'); else m.color.copy(base);
        m.metalness = f.metalness; m.roughness = f.roughness;
        m.map = carbon && ct ? ct.map : null; m.normalMap = carbon && ct ? ct.normal : null;
        m.clearcoat = carbon ? 1 : f.id === 'gold' ? 0 : f.id === 'forged-diamond' ? 0.7 : 0.5;
        m.clearcoatRoughness = carbon ? 0.04 : 0.12;
        if (had !== !!m.normalMap) m.needsUpdate = true;
      }
      // time-averaged spokes: same base, highlights smeared into rings (rougher, no coat)
      M.blur.color.copy(carbon && ct ? new THREE.Color('#1b1b1e') : base);
      M.blur.metalness = f.metalness * 0.8; M.blur.roughness = Math.min(0.75, f.roughness + 0.22);
      // lip: bright diamond cut (on carbon: gloss carbon lip)
      const hadMap = !!M.lip.map;
      if (carbon && ct) { M.lip.map = ct.map; M.lip.color.set('#ffffff'); M.lip.metalness = 0.2; M.lip.roughness = 0.3; M.lip.anisotropy = 0; }
      else { M.lip.map = null; M.lip.color.set(f.id === 'gold' ? '#e2d6bd' : '#dcdfe2'); M.lip.metalness = 1; M.lip.roughness = f.id === 'forged-diamond' ? 0.18 : 0.22; M.lip.anisotropy = 0.65; }
      if (hadMap !== !!M.lip.map) M.lip.needsUpdate = true;
      rimState = f;
      return f;
    }
    function setCaliperColor(v) {
      const k = resolveCaliper(v);
      M.caliper.color.set(k.hex);
      const lum = M.caliper.color.r * 0.2126 + M.caliper.color.g * 0.7152 + M.caliper.color.b * 0.0722; // linear
      const silver = k.id === 'argento';
      M.caliper.metalness = silver ? 0.55 : 0;
      M.caliper.roughness = silver ? 0.3 : 0.35;
      // script: white per DESIGN §6; dark only on silver (white would vanish on Argento)
      const tex = scriptTex(silver || (lum > 0.5 && !k.id));
      if (M.decal.map !== tex) { M.decal.map = tex; M.decal.needsUpdate = true; }
      meshes.decal.visible = !!tex;
      calState = k;
      return k;
    }
    function setBrakeGlow(g) { uHeat.value = clamp(+g || 0, 0, 1); }
    function setSpeedBlur(b) {
      const v = clamp(+b || 0, 0, 1);
      uBlur.value = v;
      const on = v > 0.01;
      if (on !== M.face.transparent) { M.face.transparent = on; M.face.depthWrite = true; M.face.needsUpdate = true; }
      // crossfade: real spokes fade out while the time-averaged coverage disc fades in
      M.face.opacity = on ? 1 - sstep(0.1, 0.92, v) : 1;
      meshes.face.visible = v < 0.97;
      M.blur.opacity = sstep(0.0, 0.65, v);
      meshes.blur.visible = on;
      blurV = v;
    }
    setRimFinish(null);
    setCaliperColor(null);

    function stats() {
      let triangles = 0, calls = 0;
      root.traverse((o) => { if (o.isMesh && o.visible && o.geometry) { calls++; const g = o.geometry; triangles += (g.index ? g.index.count : g.attributes.position.count) / 3; } });
      return { triangles: Math.round(triangles), drawCalls: calls };
    }
    function dispose() {
      for (const m of Object.values(M)) { if (m === M.blur && m.map) m.map.dispose(); m.dispose(); }
      if (root.parent) root.parent.remove(root);
    }

    return {
      index, front, side: left ? 'L' : 'R', root, steer, spin, meshes, materials: M,
      radius: c.R, width: c.W, config: c,
      setCaliperColor, setRimFinish, setBrakeGlow, setSpeedBlur,
      get rimFinish() { return rimState; }, get caliper() { return calState; }, get speedBlur() { return blurV; }, get brakeGlow() { return uHeat.value; },
      stats, dispose,
    };
  }

  // helpers for integration (optional; DESIGN §4 / §6)
  const glowFromTemp = (tC) => sstep(500, 950, +tC || 0);
  const blurFromOmega = (omega) => sstep(6, 25, Math.abs(+omega || 0) / TAU); // rev/s → 0..1 (full by ≈ 25 rev/s)
  function preload(detail = 1) { for (const f of [true, false]) { const s = axleSet(f, detail); tyreTex(f, detail, s.a.prof, s.a.c); } discTex(detail); hubTex(); }
  // compile the blurred (transparent) variants up front so the first high-speed frame doesn't hitch
  function prewarm(renderer, scene, camera, wheels) {
    if (!renderer || !scene || !camera || !Array.isArray(wheels)) return;
    const prev = wheels.map((w) => w.speedBlur);
    try { for (const w of wheels) w.setSpeedBlur(0.5); renderer.compile(scene, camera); }
    catch (e) { /* optional */ }
    finally { wheels.forEach((w, i) => w.setSpeedBlur(prev[i] || 0)); }
  }

  return { createWheel, glowFromTemp, blurFromOmega, preload, prewarm };
})();