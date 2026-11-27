import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { SPEC } from '../spec.js';

// ════════════════════════════════ mech.js (FMech) ════════════════════════════════

// FMech — 541 P "Abitacolo Prototipo" (cockpit), carbon tub, and "Vetrina del Dodici" (the 6.5 L 65° V12 bay).
// Original fictional design study (541 P). Everything is procedural: lofts / sweeps / lathes for geometry; canvas-generated
// carbon twill, red crinkle paint, leather grain, microsuede nap, brushed / knurled metal, a decal atlas (boss tricolore
// band, labels, cast lettering) and the live instrument cluster (yellow contagiri face) redrawn at ≤ 30 Hz.
// Static geometry is merged per material inside each moving group (tub+bay, steering wheel, engine, doors).
// Car-local frame: +X right, +Y up, −Z forward. LHD — the driver sits at SPEC.pkg.driver.hPoint.x.
export const FMech = (() => {
  const DEG = Math.PI / 180;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const lerp = (a, b, t) => a + (b - a) * t;
  const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const num = (v, d = 0) => (typeof v === 'number' && isFinite(v) ? v : d);
  const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
  let _seed = 1;
  const reseed = (s) => { _seed = (Math.abs(Math.floor(s)) % 2147483646) + 1; };
  const rnd = () => { _seed = (_seed * 16807) % 2147483647; return (_seed - 1) / 2147483646; };

  // monotone cubic (Fritsch–Carlson) interpolation of a table [[x, y], …] (x ascending)
  function mono(tb) {
    const n = tb.length;
    if (n === 1) return () => tb[0][1];
    const xs = tb.map((p) => p[0]), ys = tb.map((p) => p[1]);
    const d = [], m = new Array(n);
    for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-9, xs[i + 1] - xs[i]));
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    for (let i = 0; i < n - 1; i++) {
      if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
      const a = m[i] / d[i], b = m[i + 1] / d[i], h = a * a + b * b;
      if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
    }
    return (x) => {
      if (x <= xs[0]) return ys[0];
      if (x >= xs[n - 1]) return ys[n - 1];
      let i = 0; while (i < n - 2 && x > xs[i + 1]) i++;
      const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
      return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
    };
  }

  // ─────────────────────────────── geometry helpers ───────────────────────────────
  function M(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
    return new THREE.Matrix4().compose(V(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), V(sx, sy, sz));
  }
  const basisM = (o, X, Y, Z) => new THREE.Matrix4().makeBasis(X, Y, Z).setPosition(o);

  // keep only position/normal/uv (+extra), make indexed
  function clean(g, extra) {
    if (!g.attributes.normal) g.computeVertexNormals();
    const keep = ['position', 'normal', 'uv'].concat(extra || []);
    for (const k of Object.keys(g.attributes)) if (!keep.includes(k)) g.deleteAttribute(k);
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    if (!g.index) {
      const n = g.attributes.position.count, idx = new (n > 65535 ? Uint32Array : Uint16Array)(n);
      for (let i = 0; i < n; i++) idx[i] = i;
      g.setIndex(new THREE.BufferAttribute(idx, 1));
    }
    g.clearGroups();
    return g;
  }

  function mergeGeos(list, extra) {
    const names = ['position', 'normal', 'uv'].concat(extra || []);
    let vc = 0, ic = 0;
    for (const g of list) { vc += g.attributes.position.count; ic += g.index.count; }
    const out = new THREE.BufferGeometry();
    for (const n of names) {
      const size = list[0].attributes[n].itemSize;
      const arr = new Float32Array(vc * size);
      let o = 0;
      for (const g of list) {
        const a = g.attributes[n], cnt = g.attributes.position.count;
        if (a) {
          if (a.isInterleavedBufferAttribute) { for (let i = 0; i < cnt; i++) for (let c = 0; c < size; c++) arr[o + i * size + c] = a.getComponent(i, c); }
          else arr.set(a.array.subarray(0, cnt * size), o);
        }
        o += cnt * size;
      }
      out.setAttribute(n, new THREE.BufferAttribute(arr, size));
    }
    const idx = new (vc > 65535 ? Uint32Array : Uint16Array)(ic);
    let io = 0, vo = 0;
    for (const g of list) { const s = g.index.array, c = g.index.count; for (let i = 0; i < c; i++) idx[io++] = s[i] + vo; vo += g.attributes.position.count; }
    out.setIndex(new THREE.BufferAttribute(idx, 1));
    out.computeBoundingSphere(); out.computeBoundingBox();
    return out;
  }

  // box-projected UVs in metres × scale (triplanar-style, per-vertex dominant axis)
  function boxUV(g, s) {
    const p = g.attributes.position, n = g.attributes.normal, uv = new Float32Array(p.count * 2);
    for (let i = 0; i < p.count; i++) {
      const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
      let u, v;
      if (ax >= ay && ax >= az) { u = p.getZ(i); v = p.getY(i); } else if (ay >= az) { u = p.getX(i); v = p.getZ(i); } else { u = p.getX(i); v = p.getY(i); }
      uv[i * 2] = u * s; uv[i * 2 + 1] = v * s;
    }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  }

  // grid surface from rows (along) × columns (across) of Vector3; optional wrap and per-quad tag
  function gridGeo(rows, { wrapJ = false, wrapI = false, tag = null, uv = null } = {}) {
    const R = rows.length, C = rows[0].length;
    const pos = new Float32Array(R * C * 3), uvs = new Float32Array(R * C * 2);
    for (let i = 0; i < R; i++) {
      const row = rows[i];
      for (let j = 0; j < C; j++) {
        const p = row[j], k = i * C + j;
        pos[3 * k] = p.x; pos[3 * k + 1] = p.y; pos[3 * k + 2] = p.z;
        if (uv) { const t = uv(i, j); uvs[2 * k] = t[0]; uvs[2 * k + 1] = t[1]; }
        else { uvs[2 * k] = j / Math.max(1, C - 1); uvs[2 * k + 1] = i / Math.max(1, R - 1); }
      }
    }
    const idx = [], tags = tag ? [] : null;
    const Ri = wrapI ? R : R - 1, Cj = wrapJ ? C : C - 1;
    for (let i = 0; i < Ri; i++) for (let j = 0; j < Cj; j++) {
      const i1 = (i + 1) % R, j1 = (j + 1) % C;
      const a = i * C + j, b = i * C + j1, c = i1 * C + j, d = i1 * C + j1;
      idx.push(a, b, c, b, d, c);
      if (tags) { const t = tag(i, j); tags.push(t, t); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    if (tags) g.userData.tags = tags;
    return g;
  }

  // split a tagged geometry into { tag: geometry }
  function splitTags(g) {
    const tags = g.userData.tags, out = {};
    if (!tags) return out;
    const idx = g.index.array, P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv;
    const groups = {};
    for (let t = 0; t < tags.length; t++) { const k = tags[t]; if (k === null || k === undefined) continue; (groups[k] || (groups[k] = [])).push(t); }
    for (const key in groups) {
      const map = new Map(), pos = [], nor = [], uv = [], ind = [];
      for (const t of groups[key]) for (let k = 0; k < 3; k++) {
        const v = idx[t * 3 + k];
        let n = map.get(v);
        if (n === undefined) { n = pos.length / 3; map.set(v, n); pos.push(P.getX(v), P.getY(v), P.getZ(v)); nor.push(N.getX(v), N.getY(v), N.getZ(v)); uv.push(U.getX(v), U.getY(v)); }
        ind.push(n);
      }
      const ng = new THREE.BufferGeometry();
      ng.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      ng.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      ng.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      ng.setIndex(ind);
      out[key] = ng;
    }
    return out;
  }

  // fan cap for a closed ring of points
  function capGeo(ring) {
    const c = V(); for (const p of ring) c.add(p); c.multiplyScalar(1 / ring.length);
    const pos = [c.x, c.y, c.z], idx = [];
    for (const p of ring) pos.push(p.x, p.y, p.z);
    for (let j = 0; j < ring.length; j++) idx.push(0, 1 + j, 1 + ((j + 1) % ring.length));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx); g.computeVertexNormals();
    return g;
  }

  // thick shell from an open grid: top, bottom (offset along −normal) and the rim strip
  function solidify(rows, t) {
    const top = gridGeo(rows);
    const n = top.attributes.normal, R = rows.length, C = rows[0].length;
    const bot = rows.map((r, i) => r.map((p, j) => { const k = i * C + j; return V(p.x - n.getX(k) * t, p.y - n.getY(k) * t, p.z - n.getZ(k) * t); }));
    const per = [];
    for (let j = 0; j < C; j++) per.push([0, j]);
    for (let i = 1; i < R; i++) per.push([i, C - 1]);
    for (let j = C - 2; j >= 0; j--) per.push([R - 1, j]);
    for (let i = R - 2; i > 0; i--) per.push([i, 0]);
    per.push(per[0]);
    const edge = gridGeo(per.map(([i, j]) => [rows[i][j], bot[i][j]]));
    return { top, bottom: gridGeo(bot), edge };
  }

  // frames along a polyline: n = up × T (lateral), b = T × n (≈ up)
  function framesFrom(pts, upFn) {
    return pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const T = b.clone().sub(a).normalize();
      const up = upFn(i, p, T);
      const n = new THREE.Vector3().crossVectors(up, T).normalize();
      const bb = new THREE.Vector3().crossVectors(T, n).normalize();
      return { p, t: T, n, b: bb };
    });
  }
  function sweepGeo(frames, section, opts = {}) {
    const rows = frames.map((f, i) => section(i, f).map(([a, c]) => V(
      f.p.x + f.n.x * a + f.b.x * c, f.p.y + f.n.y * a + f.b.y * c, f.p.z + f.n.z * a + f.b.z * c)));
    const g = gridGeo(rows, { wrapJ: opts.openSection ? false : true, wrapI: !!opts.wrapI, tag: opts.tag || null, uv: opts.uv || null });
    if (opts.caps) g.userData.caps = [capGeo(rows[0]), capGeo(rows[rows.length - 1])];
    return g;
  }
  const ellipse = (rx, ry, n = 16, e = 2) => {
    const out = [];
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      out.push([rx * Math.sign(c) * Math.pow(Math.abs(c), 2 / e), ry * Math.sign(s) * Math.pow(Math.abs(s), 2 / e)]);
    }
    return out;
  };
  const rrect = (w, h, r, n = 4) => { // rounded rectangle loop (CCW), n points per corner
    const out = [], cs = [[w / 2 - r, h / 2 - r, 0], [-w / 2 + r, h / 2 - r, 90], [-w / 2 + r, -h / 2 + r, 180], [w / 2 - r, -h / 2 + r, 270]];
    for (const [cx, cy, a0] of cs) for (let k = 0; k <= n; k++) { const a = (a0 + (k / n) * 90) * DEG; out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
    return out;
  };

  const _Y = V(0, 1, 0);
  function rod(a, b, r, seg = 12, r2 = r, open = false) {
    const d = b.clone().sub(a), L = d.length();
    const g = new THREE.CylinderGeometry(r2, r, L, seg, 1, open);
    g.translate(0, L / 2, 0);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(_Y, d.normalize()));
    g.translate(a.x, a.y, a.z);
    return g;
  }
  const ball = (p, r, w = 12, h = 8) => new THREE.SphereGeometry(r, w, h).translate(p.x, p.y, p.z);
  const rbox = (w, h, d, r, seg = 2) => new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4, d / 2 - 1e-4));
  function tube(pts, r, seg = 48, rad = 10, closed = false) {
    const c = new THREE.CatmullRomCurve3(pts, closed, 'centripetal');
    return new THREE.TubeGeometry(c, seg, r, rad, closed);
  }
  function roundedShape(pts, r) {
    const s = new THREE.Shape(), n = pts.length;
    for (let i = 0; i < n; i++) {
      const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n];
      const rr = Array.isArray(r) ? r[i] : r;
      const d1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), d2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
      const k1 = Math.min(rr, d1 / 2) / d1, k2 = Math.min(rr, d2 / 2) / d2;
      const a = [p1[0] + (p0[0] - p1[0]) * k1, p1[1] + (p0[1] - p1[1]) * k1];
      const b = [p1[0] + (p2[0] - p1[0]) * k2, p1[1] + (p2[1] - p1[1]) * k2];
      if (i === 0) s.moveTo(a[0], a[1]); else s.lineTo(a[0], a[1]);
      s.quadraticCurveTo(p1[0], p1[1], b[0], b[1]);
    }
    s.closePath();
    return s;
  }
  function extrude(shape, depth, bevel = 0.002, curveSegments = 10) {
    const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel * 0.9, bevelSegments: 2, curveSegments });
    g.translate(0, 0, -depth / 2);
    return g;
  }
  function lathe(prof, seg = 32) { return new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(Math.max(0, r), y)), seg); }
  function mirrorX(g) {
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) p.setX(i, -p.getX(i));
    const idx = g.index;
    if (idx) { const a = idx.array; for (let i = 0; i < a.length; i += 3) { const t = a[i + 1]; a[i + 1] = a[i + 2]; a[i + 2] = t; } idx.needsUpdate = true; }
    g.computeVertexNormals();
    return g;
  }

  // ─────────────────────────────── procedural textures ───────────────────────────────
  const mkCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  function canvasTex(c, { srgb = false, repeat = true, aniso = 8 } = {}) {
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    if (repeat) { t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.RepeatWrapping; }
    t.anisotropy = aniso;
    t.needsUpdate = true;
    return t;
  }
  // tileable value noise, N×N, lattice period P
  function vnoise(N, P, seed) {
    reseed(seed * 7919 + 17);
    const lat = new Float32Array(P * P);
    for (let i = 0; i < P * P; i++) lat[i] = rnd();
    const out = new Float32Array(N * N);
    for (let y = 0; y < N; y++) {
      const fy = (y / N) * P, y0 = Math.floor(fy), ty = fy - y0, sy = ty * ty * (3 - 2 * ty), r0 = (y0 % P) * P, r1 = ((y0 + 1) % P) * P;
      for (let x = 0; x < N; x++) {
        const fx = (x / N) * P, x0 = Math.floor(fx), tx = fx - x0, sx = tx * tx * (3 - 2 * tx), c0 = x0 % P, c1 = (x0 + 1) % P;
        out[y * N + x] = lerp(lerp(lat[r0 + c0], lat[r0 + c1], sx), lerp(lat[r1 + c0], lat[r1 + c1], sx), sy);
      }
    }
    return out;
  }
  function normalCanvasFromHeight(H, N, strength) {
    const c = mkCanvas(N, N), ctx = c.getContext('2d'), img = ctx.createImageData(N, N), d = img.data;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const l = H[y * N + ((x - 1 + N) % N)], r = H[y * N + ((x + 1) % N)];
      const u = H[((y - 1 + N) % N) * N + x], dn = H[((y + 1) % N) * N + x];
      let nx = (l - r) * strength, ny = (dn - u) * strength, nz = 1;
      const il = 1 / Math.hypot(nx, ny, nz); nx *= il; ny *= il; nz *= il;
      const k = (y * N + x) * 4;
      d[k] = (nx * 0.5 + 0.5) * 255; d[k + 1] = (ny * 0.5 + 0.5) * 255; d[k + 2] = (nz * 0.5 + 0.5) * 255; d[k + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  function makeCarbon(aniso) {
    const N = 512, tows = 16, cell = N / tows;
    const H = new Float32Array(N * N);
    const col = mkCanvas(N, N), cctx = col.getContext('2d'), cimg = cctx.createImageData(N, N);
    const an = mkCanvas(N, N), actx = an.getContext('2d'), aimg = actx.createImageData(N, N);
    reseed(4242);
    const fib = new Float32Array(N); for (let i = 0; i < N; i++) fib[i] = rnd();
    const fib2 = new Float32Array(N); for (let i = 0; i < N; i++) fib2[i] = (fib[i] + fib[(i + 1) % N] + fib[(i + N - 1) % N]) / 3;
    const tone = new Float32Array(tows * tows); for (let i = 0; i < tone.length; i++) tone[i] = 0.92 + 0.16 * rnd();
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = Math.floor(x / cell), j = Math.floor(y / cell);
      const fx = ((x % cell) + 0.5) / cell, fy = ((y % cell) + 0.5) / cell;
      const ph = (i + j) & 3, warp = ph < 2;
      const a = warp ? fx : fy, al = warp ? fy : fx;
      const k = warp ? ph : ph - 2;
      const run = (k + al) / 2;
      const across = Math.sqrt(Math.max(0, 1 - Math.pow(2 * a - 1, 2)));
      const ends = Math.pow(Math.max(0, Math.sin(Math.PI * run)), 0.4);
      const st = warp ? fib2[x] : fib2[y];
      const h = across * (0.5 + 0.5 * ends) + (st - 0.5) * 0.10;
      H[y * N + x] = h;
      const t = tone[j * tows + i] * (warp ? 1.0 : 0.88) * (0.80 + 0.20 * across) * (0.93 + 0.14 * st);
      const q = (y * N + x) * 4;
      cimg.data[q] = 26 * t; cimg.data[q + 1] = 26 * t; cimg.data[q + 2] = 29 * t; cimg.data[q + 3] = 255;
      aimg.data[q] = warp ? 128 : 255; aimg.data[q + 1] = warp ? 255 : 128; aimg.data[q + 2] = 255 * (0.55 + 0.45 * across); aimg.data[q + 3] = 255;
    }
    cctx.putImageData(cimg, 0, 0); actx.putImageData(aimg, 0, 0);
    return {
      map: canvasTex(col, { srgb: true, aniso }),
      normal: canvasTex(normalCanvasFromHeight(H, N, 3.0), { aniso }),
      aniso: canvasTex(an, { aniso }),
    };
  }
  function heightTex(N, fn, strength, aniso) {
    const H = new Float32Array(N * N);
    fn(H, N);
    return canvasTex(normalCanvasFromHeight(H, N, strength), { aniso });
  }
  function makeTextures(renderer) {
    let aniso = 8;
    try { aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy()); } catch (e) { /* default */ }
    const T = { aniso };
    T.carbon = makeCarbon(aniso);
    // red crinkle ("wrinkle") paint: ridged multi-octave noise
    T.crinkle = heightTex(512, (H, N) => {
      const o1 = vnoise(N, 32, 1), o2 = vnoise(N, 64, 2), o3 = vnoise(N, 128, 3);
      for (let i = 0; i < N * N; i++) {
        const r1 = 1 - Math.abs(2 * o1[i] - 1), r2 = 1 - Math.abs(2 * o2[i] - 1), r3 = 1 - Math.abs(2 * o3[i] - 1);
        H[i] = Math.pow(r1, 3) * 0.55 + Math.pow(r2, 3) * 0.3 + Math.pow(r3, 2) * 0.15;
      }
    }, 9, aniso);
    // semi-aniline leather: fine pebbled grain
    T.leather = heightTex(256, (H, N) => {
      const a = vnoise(N, 48, 5), b = vnoise(N, 96, 6);
      for (let i = 0; i < N * N; i++) H[i] = Math.pow(1 - Math.abs(2 * a[i] - 1), 2) * 0.7 + b[i] * 0.3;
    }, 2.2, aniso);
    // microsuede nap
    T.suede = heightTex(256, (H, N) => {
      const a = vnoise(N, 128, 8), b = vnoise(N, 64, 9);
      for (let i = 0; i < N * N; i++) H[i] = a[i] * 0.7 + b[i] * 0.3;
    }, 1.2, aniso);
    // brushed metal: streaks along u
    T.brushed = heightTex(256, (H, N) => {
      reseed(33); const row = new Float32Array(N); for (let i = 0; i < N; i++) row[i] = rnd();
      const a = vnoise(N, 8, 10);
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) H[y * N + x] = row[y] * 0.8 + a[y * N + x] * 0.2;
    }, 0.9, aniso);
    // diamond knurl
    T.knurl = heightTex(256, (H, N) => {
      const p = 8;
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const a = Math.abs(Math.sin(Math.PI * (x + y) / p)), b = Math.abs(Math.sin(Math.PI * (x - y) / p));
        H[y * N + x] = Math.sqrt(Math.min(a, b));
      }
    }, 2.5, aniso);
    // harness webbing: fine twill ribs
    T.webbing = heightTex(128, (H, N) => {
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) H[y * N + x] = 0.5 + 0.5 * Math.sin((2 * Math.PI * (x * 2 + y)) / 8);
    }, 1.5, aniso);
    // sand-cast aluminium / magnesium
    T.cast = heightTex(256, (H, N) => {
      const a = vnoise(N, 64, 12), b = vnoise(N, 16, 13);
      for (let i = 0; i < N * N; i++) H[i] = a[i] * 0.75 + b[i] * 0.25;
    }, 1.6, aniso);
    // stitch dashes (alpha)
    {
      const c = mkCanvas(64, 16), x = c.getContext('2d');
      x.clearRect(0, 0, 64, 16);
      const g = x.createLinearGradient(0, 0, 0, 16);
      g.addColorStop(0, 'rgba(255,255,255,0.0)'); g.addColorStop(0.2, 'rgba(255,255,255,1)'); g.addColorStop(0.5, 'rgba(255,255,255,1)'); g.addColorStop(0.8, 'rgba(210,210,210,1)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = g;
      x.beginPath(); x.moveTo(10, 3); x.lineTo(50, 3); x.quadraticCurveTo(56, 8, 50, 13); x.lineTo(10, 13); x.quadraticCurveTo(4, 8, 10, 3); x.fill();
      T.stitch = canvasTex(c, { srgb: true, aniso });
    }
    return T;
  }

  // ─────────────────────────────── decal atlas ───────────────────────────────
  const AT_W = 2048, AT_H = 640;
  const AT = {
    boss: [0, 0, 256, 64], start: [256, 0, 256, 256], sel: [512, 0, 256, 256], esel: [768, 0, 256, 256],
    mono: [1024, 0, 256, 256], touch: [1280, 0, 256, 128], hv: [1280, 128, 256, 128], camplate: [1536, 0, 512, 128],
    gate: [1536, 128, 320, 480], sill: [0, 336, 1024, 128], camcast: [0, 480, 1024, 160], button: [1280, 256, 128, 128],
    grille: [1024, 256, 256, 256],
  };
  const F_EXP = '"Archivo", "Helvetica Neue", Helvetica, Arial, sans-serif';
  const F_MONO = '"IBM Plex Mono", Menlo, Consolas, monospace';
  const setFont = (ctx, weight, px, fam, stretch) => { ctx.font = `${weight} ${px}px ${fam}`; try { ctx.fontStretch = stretch || 'normal'; } catch (e) { /* older canvas */ } };
  const setSpacing = (ctx, v) => { try { ctx.letterSpacing = v; } catch (e) { /* unsupported */ } };
  // largest font size ≤ px (step 2) at which `text` fits maxW with the given tracking (measured on ctx)
  const fitFont = (ctx, text, weight, px, fam, stretch, track, maxW) => {
    let f = px;
    for (; f > 12; f -= 2) { setFont(ctx, weight, f, fam, stretch); setSpacing(ctx, track + 'px'); if (ctx.measureText(text).width <= maxW) break; }
    setSpacing(ctx, '0px');
    return f;
  };
  // Italian tricolore (sRGB): verde, bianco, rosso
  const TRI = ['#009246', '#f4f5f0', '#ce2b37'];
  // visible e-Selettore labels (Italian); the internal hybrid-mode ids stay for state comparisons
  const HYL = (typeof SPEC !== 'undefined' && SPEC.hybridModeLabels) || { eDRIVE: 'ELETTRICO', HYBRID: 'IBRIDO', PERFORMANCE: 'PRESTAZIONI', QUALIFY: 'QUALIFICA' };
  // visible Selettore labels (SPEC is the single source; an id without a label is shown as is)
  const DRL = (typeof SPEC !== 'undefined' && SPEC.driveModeLabels) || {};

  function makeAtlas(aniso) {
    const col = mkCanvas(AT_W, AT_H), mr = mkCanvas(AT_W, AT_H), nrm = mkCanvas(AT_W, AT_H), hgt = mkCanvas(AT_W, AT_H);
    const hctx = hgt.getContext('2d', { willReadFrequently: true });
    const tex = { map: canvasTex(col, { srgb: true, repeat: false, aniso }), mr: canvasTex(mr, { repeat: false, aniso }), normal: canvasTex(nrm, { repeat: false, aniso }) };
    for (const t of Object.values(tex)) { t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.ClampToEdgeWrapping; }
    const draw = () => {
      const c = col.getContext('2d'), m = mr.getContext('2d'), h = hctx;
      c.clearRect(0, 0, AT_W, AT_H);
      m.fillStyle = 'rgb(255,128,0)'; m.fillRect(0, 0, AT_W, AT_H);
      h.fillStyle = '#000'; h.fillRect(0, 0, AT_W, AT_H);
      // mr fill helper: roughness r, metalness k
      const MR = (r, k) => `rgb(255,${Math.round(r * 255)},${Math.round(k * 255)})`;
      const region = (R, fn) => { for (const ctx of [c, m, h]) { ctx.save(); ctx.beginPath(); ctx.rect(R[0], R[1], R[2], R[3]); ctx.clip(); ctx.translate(R[0], R[1]); } fn(R[2], R[3]); for (const ctx of [c, m, h]) ctx.restore(); };
      const brushedFill = (ctx, w, hh, base) => {
        ctx.fillStyle = base; ctx.fillRect(0, 0, w, hh);
        reseed(77);
        for (let y = 0; y < hh; y += 1) { ctx.fillStyle = `rgba(255,255,255,${(rnd() * 0.07).toFixed(3)})`; ctx.fillRect(0, y, w, 1); ctx.fillStyle = `rgba(0,0,0,${(rnd() * 0.06).toFixed(3)})`; ctx.fillRect(0, y, w, 1); }
      };
      // boss band (steering-wheel hub): thin tricolore inlay in a polished frame — enamel segments, hairline separators
      region(AT.boss, (w, hh) => {
        const x0 = 8, x1 = w - 8, y0 = 18, y1 = hh - 18, ins = 4;
        const frame = (ctx, fill) => { rrPath(ctx, x0, y0, x1 - x0, y1 - y0, 6); ctx.fillStyle = fill; ctx.fill(); };
        const segW = (x1 - x0 - 2 * ins) / 3;
        const seg = (ctx, k, fill) => { const a = x0 + ins + k * segW + (k ? 1 : 0), b = x0 + ins + (k + 1) * segW - (k < 2 ? 1 : 0); rrPath(ctx, a, y0 + ins, b - a, y1 - y0 - 2 * ins, k === 1 ? 0.5 : 3); ctx.fillStyle = fill; ctx.fill(); };
        frame(c, '#c9ccd1');
        for (let k = 0; k < 3; k++) {
          seg(c, k, TRI[k]);
          // soft enamel sheen along the top edge
          const g = c.createLinearGradient(0, y0 + ins, 0, y1 - ins); g.addColorStop(0, 'rgba(255,255,255,0.18)'); g.addColorStop(0.45, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(0,0,0,0.10)');
          seg(c, k, g);
        }
        frame(m, MR(0.16, 1)); for (let k = 0; k < 3; k++) seg(m, k, MR(0.12, 0));
        frame(h, '#c0c0c0'); for (let k = 0; k < 3; k++) seg(h, k, '#8a8a8a');
      });
      // START button face (satin black, white legend, turned aluminium edge ring); the red is on the flip guard above it
      region(AT.start, (w, hh) => {
        const r = w / 2 - 2;
        c.beginPath(); c.arc(w / 2, hh / 2, r, 0, Math.PI * 2);
        const g = c.createRadialGradient(w / 2 - 30, hh / 2 - 40, 10, w / 2, hh / 2, r); g.addColorStop(0, '#232326'); g.addColorStop(1, '#0a0a0b'); c.fillStyle = g; c.fill();
        c.strokeStyle = '#b9bcc1'; c.lineWidth = 6; c.beginPath(); c.arc(w / 2, hh / 2, r - 5, 0, Math.PI * 2); c.stroke();
        c.fillStyle = '#f4f2ee'; c.textAlign = 'center'; c.textBaseline = 'middle';
        const f = fitFont(c, 'START', 800, 60, F_EXP, 'condensed', 4, w - 64);
        setFont(c, 800, f, F_EXP, 'condensed'); setSpacing(c, '4px'); c.fillText('START', w / 2 + 2, hh / 2 + 2); setSpacing(c, '0px');
        m.fillStyle = MR(0.4, 0); m.fillRect(0, 0, w, hh);
        m.strokeStyle = MR(0.25, 1); m.lineWidth = 6; m.beginPath(); m.arc(w / 2, hh / 2, r - 5, 0, Math.PI * 2); m.stroke();
        h.fillStyle = '#808080'; h.beginPath(); h.arc(w / 2, hh / 2, r, 0, Math.PI * 2); h.fill();
      });
      // Selettore (drive mode) & e-Selettore (hybrid mode) label discs (black, white print).
      // Each label starts at its size/position heuristic. If it would cross the rim, the knob, a tick or an earlier
      // label, it is nudged along its row or set just outside its tick, and the font is scaled down to the free slot.
      const labelDisc = (labels, angles, accent, RK = 64) => (w, hh) => { // RK: knob keep-out radius (px)
        const cx = w / 2, cy = hh / 2, RO = w / 2 - 9, GAP = 3;
        c.fillStyle = '#0b0b0c'; c.beginPath(); c.arc(cx, cy, w / 2 - 2, 0, Math.PI * 2); c.fill();
        c.strokeStyle = '#3a3a3e'; c.lineWidth = 3; c.beginPath(); c.arc(cx, cy, w / 2 - 6, 0, Math.PI * 2); c.stroke();
        c.textAlign = 'center'; c.textBaseline = 'middle';
        const dirs = angles.map((d) => [Math.sin(d * DEG), -Math.cos(d * DEG)]); // 0 = up, clockwise
        // keep-out boxes [x0, x1, y0, y1]: the tick marks (5 px strokes, r 62 → 76), then each placed label
        const boxes = labels.map((lab, i) => {
          const [rx, ry] = dirs[i];
          c.strokeStyle = i === accent ? '#ff2a2a' : '#ffffff'; c.lineWidth = 5;
          c.beginPath(); c.moveTo(cx + rx * 62, cy + ry * 62); c.lineTo(cx + rx * 76, cy + ry * 76); c.stroke();
          return [cx + Math.min(rx * 62, rx * 76) - 2.5, cx + Math.max(rx * 62, rx * 76) + 2.5, cy + Math.min(ry * 62, ry * 76) - 2.5, cy + Math.max(ry * 62, ry * 76) + 2.5];
        });
        // free horizontal run on the text row y0..y1 (inside the rim, clear of the knob and the boxes) nearest to x
        const slot = (x, y0, y1) => {
          const dMax = Math.max(Math.abs(y0 - cy), Math.abs(y1 - cy));
          if (dMax >= RO) return null;
          const ch = Math.sqrt(RO * RO - dMax * dMax);
          const dMin = y0 <= cy && y1 >= cy ? 0 : Math.min(Math.abs(y0 - cy), Math.abs(y1 - cy));
          const block = dMin < RK ? [[cx - Math.sqrt(RK * RK - dMin * dMin), cx + Math.sqrt(RK * RK - dMin * dMin)]] : [];
          for (const b of boxes) if (b[3] > y0 - GAP && b[2] < y1 + GAP) block.push([b[0] - GAP, b[1] + GAP]);
          let runs = [[cx - ch, cx + ch]];
          for (const [b0, b1] of block) runs = runs.flatMap(([r0, r1]) => (b1 <= r0 || b0 >= r1 ? [[r0, r1]] : [[r0, b0], [b1, r1]].filter(([p, q]) => q > p)));
          let best = null, bd = Infinity;
          for (const r of runs) { const d = x < r[0] ? r[0] - x : x > r[1] ? x - r[1] : 0; if (d < bd) { bd = d; best = r; } }
          return best;
        };
        c.fillStyle = '#f4f2ee';
        labels.forEach((lab, i) => {
          const [rx, ry] = dirs[i];
          const rr = lab.length > 7 ? 97 : 100;
          const f0 = lab.length > 9 ? 13 : lab.length > 6 ? 16 : lab.length > 5 ? 18 : 21;
          const x0 = cx + rx * rr * (lab.length > 9 ? 0.8 : 1);
          const tipY = cy + ry * 76, side = ry <= 0 ? -1 : 1;
          let put = null;
          for (let f = f0; f >= 9 && !put; f--) {
            setFont(c, 700, f, F_EXP, 'condensed');
            const tw = c.measureText(lab).width, b = f * 0.4;
            for (const y of [cy + ry * rr * 0.9 + 2, tipY + side * (GAP + b + 2.5)]) {
              const s = slot(x0, y - b, y + b);
              if (s && s[1] - s[0] >= tw) { put = { f, y, tw, b, x: clamp(x0, s[0] + tw / 2, s[1] - tw / 2) }; break; }
            }
          }
          if (!put) { setFont(c, 700, 9, F_EXP, 'condensed'); put = { f: 9, y: cy + ry * rr * 0.9 + 2, tw: c.measureText(lab).width, b: 3.6, x: x0 }; }
          setFont(c, 700, put.f, F_EXP, 'condensed');
          c.fillText(lab, put.x, put.y);
          boxes.push([put.x - put.tw / 2, put.x + put.tw / 2, put.y - put.b, put.y + put.b]);
        });
        m.fillStyle = MR(0.45, 0); m.fillRect(0, 0, w, hh);
        h.fillStyle = '#808080'; h.fillRect(0, 0, w, hh);
      };
      const drv = ((typeof SPEC !== 'undefined' && SPEC.driveModes) || ['WET', 'SPORT', 'RACE', 'CT OFF', 'ESC OFF']).map((id) => DRL[id] || id);
      const hyb = ((typeof SPEC !== 'undefined' && SPEC.hybridModes) || ['eDRIVE', 'HYBRID', 'PERFORMANCE', 'QUALIFY']).map((id) => HYL[id] || id);
      region(AT.sel, labelDisc(drv, SEL_ANG.slice(0, drv.length), 4, SEL_RK));
      region(AT.esel, labelDisc(hyb, ESEL_ANG.slice(0, hyb.length), -1));
      // headrest emboss: tone-on-tone "541" monogram over a tracked "PROTOTIPO" line (alpha = letters)
      region(AT.mono, (w, hh) => {
        const draw541 = (ctx, fill) => {
          ctx.fillStyle = fill; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
          const f = fitFont(ctx, '541', 800, 112, F_EXP, 'expanded', 4, w - 28);
          setFont(ctx, 800, f, F_EXP, 'expanded'); setSpacing(ctx, '4px'); ctx.fillText('541', w / 2 + 2, 150); setSpacing(ctx, '0px');
          ctx.fillRect(w / 2 - 78, 172, 156, 5);
          const g = fitFont(ctx, 'PROTOTIPO', 700, 26, F_EXP, 'expanded', 7, w - 40);
          setFont(ctx, 700, g, F_EXP, 'expanded'); setSpacing(ctx, '7px'); ctx.fillText('PROTOTIPO', w / 2 + 4, 214); setSpacing(ctx, '0px');
        };
        draw541(c, '#6f4524');
        m.fillStyle = MR(0.5, 0); m.fillRect(0, 0, w, hh);
        h.filter = 'blur(2.5px)'; draw541(h, '#ffffff'); h.filter = 'none';
      });
      // capacitive touch pad icons
      region(AT.touch, (w, hh) => {
        c.fillStyle = '#050506'; c.fillRect(0, 0, w, hh);
        c.strokeStyle = '#e8e6e1'; c.fillStyle = '#e8e6e1'; c.lineWidth = 6; c.lineCap = 'round';
        // indicators ◀ ▶
        c.beginPath(); c.moveTo(40, hh / 2); c.lineTo(66, hh / 2 - 18); c.lineTo(66, hh / 2 + 18); c.closePath(); c.fill();
        c.beginPath(); c.moveTo(w - 40, hh / 2); c.lineTo(w - 66, hh / 2 - 18); c.lineTo(w - 66, hh / 2 + 18); c.closePath(); c.fill();
        // wiper arc
        c.beginPath(); c.arc(w / 2, hh / 2 + 26, 34, Math.PI * 1.15, Math.PI * 1.85); c.stroke();
        c.beginPath(); c.moveTo(w / 2, hh / 2 + 26); c.lineTo(w / 2 + 20, hh / 2 - 4); c.stroke();
        m.fillStyle = MR(0.12, 0); m.fillRect(0, 0, w, hh);
      });
      // HV warning label
      region(AT.hv, (w, hh) => {
        c.fillStyle = '#111'; c.fillRect(0, 0, w, hh);
        c.fillStyle = '#ffd400'; c.beginPath(); c.moveTo(20, hh - 14); c.lineTo(76, 12); c.lineTo(132, hh - 14); c.closePath(); c.fill();
        c.fillStyle = '#111'; c.beginPath(); c.moveTo(84, 36); c.lineTo(64, 76); c.lineTo(80, 76); c.lineTo(70, 104); c.lineTo(94, 62); c.lineTo(78, 62); c.closePath(); c.fill();
        c.fillStyle = '#ffd400'; setFont(c, 800, 54, F_EXP, 'normal'); c.textAlign = 'left'; c.textBaseline = 'middle'; c.fillText('HV', 150, hh / 2 + 4);
        m.fillStyle = MR(0.4, 0); m.fillRect(0, 0, w, hh);
      });
      // cam-cover plate: black enamel + polished raised model designation "541 P" (the cast lettering carries "V12 · 6492")
      region(AT.camplate, (w, hh) => {
        const PLATE = '541 P';
        const rr = (ctx, x, y, ww, h2, r) => { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, ww, h2, r) : ctx.rect(x, y, ww, h2); };
        const txt = (ctx, fill) => { ctx.fillStyle = fill; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; setFont(ctx, 800, 58, F_EXP, 'expanded'); setSpacing(ctx, '16px'); ctx.fillText(PLATE, w / 2 + 8, hh / 2 + 3); setSpacing(ctx, '0px'); };
        rr(c, 4, 4, w - 8, hh - 8, 18); c.fillStyle = '#c9ccd1'; c.fill();
        rr(c, 12, 12, w - 24, hh - 24, 12); c.fillStyle = '#0b0b0c'; c.fill();
        txt(c, '#e7e7ea');
        m.fillStyle = MR(0.2, 1); m.fillRect(0, 0, w, hh);
        rr(m, 12, 12, w - 24, hh - 24, 12); m.fillStyle = MR(0.22, 0); m.fill();
        txt(m, MR(0.14, 1));
        h.fillStyle = '#909090'; rr(h, 4, 4, w - 8, hh - 8, 18); h.fill(); h.fillStyle = '#606060'; rr(h, 12, 12, w - 24, hh - 24, 12); h.fill();
        h.filter = 'blur(1.5px)'; txt(h, '#d0d0d0'); h.filter = 'none';
      });
      // bridge switch plate overlay (alpha = print): the black crackle finish is the plate mesh underneath. White legends
      // R · AUTO · LC on the driver's side of the three guarded toggles (canvas y 275), "541 P · PROTOTIPO" and a hairline
      // border engraved through the paint to bare aluminium, four slotted screws.
      region(AT.gate, (w, hh) => {
        const cx = [w * 0.2, w * 0.5, w * 0.8], yLeg = 352, BARE = '#b9bcc1';
        const engrave = (ctx, fill, stroke) => {
          ctx.strokeStyle = stroke; ctx.lineWidth = 3; rrPath(ctx, 12, 12, w - 24, hh - 24, 16); ctx.stroke();
          ctx.fillStyle = fill; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          const f = fitFont(ctx, '541 P · PROTOTIPO', 600, 24, F_MONO, 'normal', 3, w - 64);
          setFont(ctx, 600, f, F_MONO, 'normal'); setSpacing(ctx, '3px'); ctx.fillText('541 P · PROTOTIPO', w / 2 + 1, 84); setSpacing(ctx, '0px');
        };
        engrave(c, BARE, BARE);
        c.fillStyle = '#f4f2ee'; c.textAlign = 'center'; c.textBaseline = 'middle';
        const fl = fitFont(c, 'AUTO', 800, 38, F_EXP, 'condensed', 2, w * 0.28);
        setFont(c, 800, fl, F_EXP, 'condensed'); setSpacing(c, '2px');
        ['R', 'AUTO', 'LC'].forEach((t, i) => c.fillText(t, cx[i] + 1, yLeg));
        setSpacing(c, '0px');
        for (const x of cx) c.fillRect(x - 14, yLeg - fl * 0.5 - 12, 28, 3); // index bar between toggle and legend
        const screws = [[26, 26], [w - 26, 26], [26, hh - 26], [w - 26, hh - 26]];
        for (const [sx, sy] of screws) { c.fillStyle = '#8d9096'; c.beginPath(); c.arc(sx, sy, 9, 0, Math.PI * 2); c.fill(); c.strokeStyle = '#2a2a2c'; c.lineWidth = 3; c.beginPath(); c.moveTo(sx - 6, sy - 2); c.lineTo(sx + 6, sy + 2); c.stroke(); }
        m.fillStyle = MR(0.55, 0); m.fillRect(0, 0, w, hh);
        engrave(m, MR(0.32, 1), MR(0.32, 1));
        for (const [sx, sy] of screws) { m.fillStyle = MR(0.35, 1); m.beginPath(); m.arc(sx, sy, 9, 0, Math.PI * 2); m.fill(); }
        h.fillStyle = '#909090'; h.fillRect(0, 0, w, hh);
        h.filter = 'blur(1.2px)'; engrave(h, '#4a4a4a', '#4a4a4a'); h.filter = 'none';
        for (const [sx, sy] of screws) { h.fillStyle = '#b0b0b0'; h.beginPath(); h.arc(sx, sy, 9, 0, Math.PI * 2); h.fill(); }
      });
      // sill plate: brushed, engraved "541 P" + the project code name
      region(AT.sill, (w, hh) => {
        const SILL = 'PROGETTO SESSANTASETTE';
        const fs = fitFont(c, SILL, 500, 30, F_MONO, 'normal', 6, w - 40 - 444);
        brushedFill(c, w, hh, '#c6c9ce');
        c.fillStyle = '#18181a'; c.textBaseline = 'middle';
        setFont(c, 800, 64, F_EXP, 'expanded'); c.textAlign = 'left'; c.fillText('541 P', 40, hh / 2 + 2);
        setFont(c, 500, fs, F_MONO, 'normal'); setSpacing(c, '6px'); c.textAlign = 'right'; c.fillText(SILL, w - 40, hh / 2 + 2); setSpacing(c, '0px');
        c.fillStyle = '#d40000'; c.fillRect(300, hh / 2 - 2, 120, 4);
        m.fillStyle = MR(0.28, 1); m.fillRect(0, 0, w, hh);
        h.fillStyle = '#909090'; h.fillRect(0, 0, w, hh); h.fillStyle = '#404040'; h.textBaseline = 'middle';
        setFont(h, 800, 64, F_EXP, 'expanded'); h.textAlign = 'left'; h.fillText('541 P', 40, hh / 2 + 2);
        setFont(h, 500, fs, F_MONO, 'normal'); setSpacing(h, '6px'); h.textAlign = 'right'; h.fillText(SILL, w - 40, hh / 2 + 2); setSpacing(h, '0px');
      });
      // cast cam-cover lettering "V12 · 6492" (alpha = letters) — displacement in cc, Archivo Expanded
      region(AT.camcast, (w, hh) => {
        const cc = (typeof SPEC !== 'undefined' && SPEC.engine && isFinite(SPEC.engine.displacementL)) ? Math.round(SPEC.engine.displacementL * 1000) : 6492;
        const CAST = 'V12 · ' + cc;
        const f = fitFont(c, CAST, 800, 118, F_EXP, 'expanded', 22, w - 72);
        const cast = (ctx, fill) => { ctx.fillStyle = fill; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; setFont(ctx, 800, f, F_EXP, 'expanded'); setSpacing(ctx, '22px'); ctx.fillText(CAST, w / 2 + 11, hh / 2 + 6); setSpacing(ctx, '0px'); };
        cast(c, '#e8e9ec');
        m.fillStyle = MR(0.16, 1); m.fillRect(0, 0, w, hh);
        h.filter = 'blur(4px)'; cast(h, '#ffffff'); h.filter = 'none';
      });
      // small round black button with a thin white ring
      region(AT.button, (w, hh) => {
        c.fillStyle = '#070708'; c.beginPath(); c.arc(w / 2, hh / 2, w / 2 - 2, 0, Math.PI * 2); c.fill();
        c.strokeStyle = '#d8d6d0'; c.lineWidth = 4; c.beginPath(); c.arc(w / 2, hh / 2, w / 2 - 22, 0.3, Math.PI * 2 - 0.3); c.stroke();
        c.beginPath(); c.moveTo(w / 2, hh / 2 - 34); c.lineTo(w / 2, hh / 2 - 8); c.stroke();
        m.fillStyle = MR(0.2, 0); m.fillRect(0, 0, w, hh);
      });
      // speaker grille: perforated satin black with a turned rim
      region(AT.grille, (w, hh) => {
        c.fillStyle = '#9a9da2'; c.beginPath(); c.arc(w / 2, hh / 2, w / 2 - 2, 0, Math.PI * 2); c.fill();
        c.fillStyle = '#0d0d0e'; c.beginPath(); c.arc(w / 2, hh / 2, w / 2 - 14, 0, Math.PI * 2); c.fill();
        c.fillStyle = '#000'; for (let y = 24; y < hh - 20; y += 12) for (let x = 24; x < w - 20; x += 12) { const dx = x - w / 2, dy = y - hh / 2; if (dx * dx + dy * dy < (w / 2 - 22) ** 2) { c.beginPath(); c.arc(x + ((y / 12) % 2) * 6, y, 3.4, 0, Math.PI * 2); c.fill(); } }
        m.fillStyle = MR(0.25, 1); m.beginPath(); m.arc(w / 2, hh / 2, w / 2 - 2, 0, Math.PI * 2); m.fill(); m.fillStyle = MR(0.6, 0.3); m.beginPath(); m.arc(w / 2, hh / 2, w / 2 - 14, 0, Math.PI * 2); m.fill();
        h.fillStyle = '#909090'; h.fillRect(0, 0, w, hh); h.fillStyle = '#707070'; h.beginPath(); h.arc(w / 2, hh / 2, w / 2 - 14, 0, Math.PI * 2); h.fill();
      });
      // height → normal (whole atlas, once)
      const N = nrm.getContext('2d'), hi = h.getImageData(0, 0, AT_W, AT_H).data, out = N.createImageData(AT_W, AT_H), o = out.data;
      const st = 2.2 / 255;
      for (let y = 0; y < AT_H; y++) for (let x = 0; x < AT_W; x++) {
        const k = (y * AT_W + x) * 4;
        const l = hi[k - 4 >= 0 && x > 0 ? k - 4 : k], r = hi[x < AT_W - 1 ? k + 4 : k], u = hi[y > 0 ? k - AT_W * 4 : k], d = hi[y < AT_H - 1 ? k + AT_W * 4 : k];
        let nx = (l - r) * st, ny = (d - u) * st;
        const il = 1 / Math.sqrt(nx * nx + ny * ny + 1); nx *= il; ny *= il;
        o[k] = (nx * 0.5 + 0.5) * 255; o[k + 1] = (ny * 0.5 + 0.5) * 255; o[k + 2] = il * 255; o[k + 3] = 255;
      }
      N.putImageData(out, 0, 0);
      tex.map.needsUpdate = true; tex.mr.needsUpdate = true; tex.normal.needsUpdate = true;
    };
    draw();
    return { ...tex, draw };
  }
  // Selettore / e-Selettore detent angles (0 = 12 o'clock, clockwise, degrees)
  const SEL_ANG = [-76, -40, 0, 40, 76];
  // Selettore knob radius (m) on its 31 mm label disc, and the labels' keep-out radius in atlas px: the cap's outer
  // lip (1.06 r) plus a 3 px margin for the cap's height seen slightly off-axis
  const SEL_R = 0.0158, SEL_DISC = 0.031, SEL_RK = Math.round((SEL_R * 1.06 / SEL_DISC) * 126) + 3;
  const ESEL_ANG = [-70, -28, 20, 66];

  // remap the 0..1 uv of a geometry into an atlas region
  function atlasUV(g, reg) {
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i), v = uv.getY(i);
      uv.setXY(i, (reg[0] + 2 + u * (reg[2] - 4)) / AT_W, 1 - (reg[1] + 2 + (1 - v) * (reg[3] - 4)) / AT_H);
    }
    uv.needsUpdate = true;
    return g;
  }
  // circle-disc geometry with planar uv 0..1 (for round decals)
  function discGeo(r, seg = 40) {
    const g = new THREE.CircleGeometry(r, seg);
    const p = g.attributes.position, uv = g.attributes.uv;
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / (2 * r) + 0.5, p.getY(i) / (2 * r) + 0.5);
    return g;
  }

  // ─────────────────────────────── materials ───────────────────────────────
  // uv scale (UV units per metre) for materials that use box-projected UVs
  const UVS = { carbon: 17, carbonSatin: 17, suede: 14, cuoio: 9, harness: 22, brushed: 5, knurl: 10, crinkle: 16, crackle: 30, castAlu: 7, magnesium: 7, titanium: 6 };
  const EXTRA = { nickelAlloy: ['color', 'aGlow'], vc: ['color'] };

  function makeMaterials(T, atlas, cluster, copilot, heatU) {
    const DS = THREE.DoubleSide;
    const std = (o) => new THREE.MeshStandardMaterial({ side: DS, ...o });
    const phy = (o) => new THREE.MeshPhysicalMaterial({ side: DS, ...o });
    const ns = (v) => new THREE.Vector2(v, v);
    const mats = {
      carbon: phy({ name: 'mech.carbon', color: 0xffffff, map: T.carbon.map, normalMap: T.carbon.normal, normalScale: ns(0.35), roughness: 0.36, metalness: 0.0, clearcoat: 1.0, clearcoatRoughness: 0.05, anisotropy: 0.6, anisotropyMap: T.carbon.aniso }),
      carbonSatin: phy({ name: 'mech.carbonSatin', color: 0xe6e6e6, map: T.carbon.map, normalMap: T.carbon.normal, normalScale: ns(0.4), roughness: 0.5, clearcoat: 0.35, clearcoatRoughness: 0.32, anisotropy: 0.45, anisotropyMap: T.carbon.aniso }),
      suede: phy({ name: 'mech.suede', color: 0x141414, roughness: 0.93, sheen: 0.5, sheenRoughness: 0.8, sheenColor: new THREE.Color(0x2c2c2c), normalMap: T.suede, normalScale: ns(0.35) }),
      cuoio: phy({ name: 'mech.cuoio', color: 0x8a5a33, roughness: 0.52, sheen: 0.3, sheenRoughness: 0.5, sheenColor: new THREE.Color(0xc79a70), normalMap: T.leather, normalScale: ns(0.45), clearcoat: 0.12, clearcoatRoughness: 0.45 }),
      harness: std({ name: 'mech.harness', color: 0xb10d12, roughness: 0.78, normalMap: T.webbing, normalScale: ns(0.5) }),
      stitch: std({ name: 'mech.stitch', color: 0xc8141c, roughness: 0.6, map: T.stitch, alphaTest: 0.5 }),
      brushed: std({ name: 'mech.brushed', color: 0xc8cbd0, metalness: 1, roughness: 0.3, normalMap: T.brushed, normalScale: ns(0.14) }),
      polished: std({ name: 'mech.polished', color: 0xe8e9ec, metalness: 1, roughness: 0.1 }),
      satinBlack: std({ name: 'mech.satinBlack', color: 0x0c0c0d, metalness: 0.2, roughness: 0.55 }),
      gloss: phy({ name: 'mech.gloss', color: 0x040405, roughness: 0.22, clearcoat: 1, clearcoatRoughness: 0.03 }),
      rubber: std({ name: 'mech.rubber', color: 0x0f0f10, roughness: 0.9 }),
      red: phy({ name: 'mech.red', color: 0xc8000a, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.05 }),
      crinkle: phy({ name: 'mech.crinkle', color: 0xa80008, roughness: 0.6, normalMap: T.crinkle, normalScale: ns(1.0), clearcoat: 0.2, clearcoatRoughness: 0.55 }),
      crackle: std({ name: 'mech.crackle', color: 0x0d0d0e, roughness: 0.62, normalMap: T.crinkle, normalScale: ns(0.8) }), // black crackle-finish switch plate
      castAlu: std({ name: 'mech.castAlu', color: 0x8d9096, metalness: 0.85, roughness: 0.52, normalMap: T.cast, normalScale: ns(0.5) }),
      magnesium: std({ name: 'mech.magnesium', color: 0x5c6066, metalness: 0.75, roughness: 0.55, normalMap: T.cast, normalScale: ns(0.6) }),
      titanium: std({ name: 'mech.titanium', color: 0x9a9da2, metalness: 1, roughness: 0.4, normalMap: T.brushed, normalScale: ns(0.08) }),
      nickelAlloy: std({ name: 'mech.nickelAlloy', color: 0xffffff, vertexColors: true, metalness: 1, roughness: 0.36 }),
      hv: std({ name: 'mech.hv', color: 0xf2600c, roughness: 0.42 }),
      hose: std({ name: 'mech.hose', color: 0x1b2a48, roughness: 0.62 }),
      glass: new THREE.MeshPhysicalMaterial({ name: 'mech.glass', color: 0xffffff, roughness: 0.03, metalness: 0, transparent: true, opacity: 0.12, ior: 1.5, envMapIntensity: 1.2, depthWrite: false, side: THREE.FrontSide }),
      mirror: std({ name: 'mech.mirror', color: 0x9a9a9a, metalness: 1, roughness: 0.03 }),
      display: phy({ name: 'mech.display', color: 0x000000, roughness: 0.35, metalness: 0, emissive: 0xffffff, emissiveMap: cluster.tex, emissiveIntensity: 1.25, clearcoat: 1, clearcoatRoughness: 0.02 }),
      display2: phy({ name: 'mech.display2', color: 0x000000, roughness: 0.35, metalness: 0, emissive: 0xffffff, emissiveMap: copilot.tex, emissiveIntensity: 1.1, clearcoat: 1, clearcoatRoughness: 0.02 }),
      led: new THREE.MeshBasicMaterial({ name: 'mech.led', color: 0xffffff }),
      glowRed: new THREE.MeshBasicMaterial({ name: 'mech.glowRed', color: new THREE.Color(1.0, 0.05, 0.03).multiplyScalar(1.6) }),
      bayLed: new THREE.MeshBasicMaterial({ name: 'mech.bayLed', color: new THREE.Color(0, 0, 0) }),
      decal: phy({ name: 'mech.decal', map: atlas.map, roughnessMap: atlas.mr, metalnessMap: atlas.mr, normalMap: atlas.normal, roughness: 1, metalness: 1, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
      vc: std({ name: 'mech.vc', color: 0xffffff, vertexColors: true, roughness: 0.35 }),
      knurl: std({ name: 'mech.knurl', color: 0x8e9196, metalness: 1, roughness: 0.42, normalMap: T.knurl, normalScale: ns(1.2) }),
    };
    mats.display.emissiveMap.colorSpace = THREE.SRGBColorSpace;
    // Nickel-alloy heat glow: per-vertex weight (aGlow) × uHeat drives incandescence near the exhaust ports
    mats.nickelAlloy.onBeforeCompile = (sh) => {
      sh.uniforms.uHeat = heatU;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aGlow;\nvarying float vGlow;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = aGlow;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vGlow;\nuniform float uHeat;')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          float g = clamp(uHeat * vGlow, 0.0, 1.0);
          vec3 hc = mix(vec3(0.55, 0.035, 0.0), vec3(1.0, 0.30, 0.04), smoothstep(0.45, 1.0, g));
          totalEmissiveRadiance += hc * (pow(g, 2.2) * 2.6);
        }`);
    };
    mats.nickelAlloy.customProgramCacheKey = () => 'fmech-nickelAlloy-v1';
    return mats;
  }

  // ─────────────────────────────── instrument cluster (canvas) ───────────────────────────────
  const COL = { ivory: '#f1ece2', grigio: '#8a8d91', grafite: '#2a2b2e', rosso: '#d40000', giallo: '#f6c700', verde: '#1fa35a', blu: '#2f6bff' };
  const TACH = { cx: 512, cy: 206, R: 164 };
  const rpmAng = (r) => (225 - 270 * clamp(r, 0, 10000) / 10000) * DEG; // math angle (y up)
  const rrPath = (ctx, x, y, w, h, r) => { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); };

  function makeCluster() {
    const W = 1024, H = 384;
    const cv = mkCanvas(W, H), ctx = cv.getContext('2d');
    const bg = mkCanvas(W, H), b = bg.getContext('2d');
    const tex = canvasTex(cv, { srgb: true, repeat: false, aniso: 4 });
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false; tex.minFilter = THREE.LinearFilter; // re-uploaded live: no mip chain to rebuild per upload
    const drawStatic = () => {
      b.clearRect(0, 0, W, H);
      b.fillStyle = '#020203'; b.fillRect(0, 0, W, H);
      const pg = b.createLinearGradient(0, 0, 0, H); pg.addColorStop(0, '#0e0e10'); pg.addColorStop(1, '#070708');
      for (const x of [22, 700]) { rrPath(b, x, 34, 302, 318, 22); b.fillStyle = pg; b.fill(); b.strokeStyle = '#1c1d20'; b.lineWidth = 2; b.stroke(); }
      const { cx, cy, R } = TACH;
      // bezel
      const bz = b.createLinearGradient(cx - R, cy - R, cx + R, cy + R); bz.addColorStop(0, '#d7d9dd'); bz.addColorStop(0.5, '#4a4c50'); bz.addColorStop(1, '#a4a7ac');
      b.beginPath(); b.arc(cx, cy, R + 9, 0, Math.PI * 2); b.fillStyle = bz; b.fill();
      b.beginPath(); b.arc(cx, cy, R + 2, 0, Math.PI * 2); b.fillStyle = '#111'; b.fill();
      // giallo face with soft vignette
      const fg = b.createRadialGradient(cx - 30, cy - 50, 10, cx, cy, R);
      fg.addColorStop(0, '#fbd52a'); fg.addColorStop(0.6, '#f2c200'); fg.addColorStop(0.92, '#dcae00'); fg.addColorStop(1, '#b88f00');
      b.beginPath(); b.arc(cx, cy, R, 0, Math.PI * 2); b.fillStyle = fg; b.fill();
      // red sector 9.5 → 10
      b.beginPath(); b.arc(cx, cy, R - 5, -rpmAng(9500), -rpmAng(10000)); b.arc(cx, cy, R - 30, -rpmAng(10000), -rpmAng(9500), true); b.closePath(); b.fillStyle = COL.rosso; b.fill();
      // ticks
      b.strokeStyle = '#0a0a0a'; b.lineCap = 'butt';
      for (let r = 0; r <= 10000; r += 250) {
        const a = rpmAng(r), major = r % 1000 === 0, mid = r % 500 === 0;
        const l = major ? 24 : mid ? 15 : 8;
        b.lineWidth = major ? 5 : mid ? 3 : 2;
        b.beginPath(); b.moveTo(cx + Math.cos(a) * (R - 6), cy - Math.sin(a) * (R - 6)); b.lineTo(cx + Math.cos(a) * (R - 6 - l), cy - Math.sin(a) * (R - 6 - l)); b.stroke();
      }
      b.fillStyle = '#0a0a0a'; b.textAlign = 'center'; b.textBaseline = 'middle';
      setFont(b, 700, 30, F_EXP, 'expanded');
      for (let i = 0; i <= 10; i++) { const a = rpmAng(i * 1000); b.fillText(String(i), cx + Math.cos(a) * (R - 52), cy - Math.sin(a) * (R - 52) + 1); }
      setFont(b, 500, 12, F_MONO, 'normal'); setSpacing(b, '2px'); b.fillStyle = '#2a2206';
      b.fillText('× 1000 giri/min', cx, cy - 44);
      setSpacing(b, '0px');
      setFont(b, 800, 17, F_EXP, 'expanded'); b.fillStyle = '#1a1604'; b.fillText('541 P', cx, cy - 64);
      // pod labels
      const lab = (t, x, y, align) => { setFont(b, 500, 13, F_EXP, 'condensed'); setSpacing(b, '3px'); b.fillStyle = COL.grigio; b.textAlign = align || 'left'; b.textBaseline = 'alphabetic'; b.fillText(t, x, y); setSpacing(b, '0px'); };
      lab('VELOCITÀ · km/h', 44, 64); lab('IBRIDO · e-SELETTORE', 44, 232); lab('BATTERIA', 44, 296);
      lab('SELETTORE', 722, 64); lab('AERO', 900, 64); lab('ACCELERAZIONE', 722, 150); lab('PNEUMATICI °C', 884, 150);
      // g-meter rings
      b.strokeStyle = '#2a2b2e'; b.lineWidth = 2;
      for (const r of [26, 52]) { b.beginPath(); b.arc(784, 258, r, 0, Math.PI * 2); b.stroke(); }
      b.beginPath(); b.moveTo(726, 258); b.lineTo(842, 258); b.moveTo(784, 200); b.lineTo(784, 316); b.stroke();
      // car outline for tyres
      b.strokeStyle = '#3a3b3f'; b.lineWidth = 2; rrPath(b, 918, 184, 44, 150, 18); b.stroke();
    };
    drawStatic();
    const st = { needle: 0, nv: 0, lastDraw: -1, sweepT: -1 };
    return { canvas: cv, ctx, tex, bg, drawStatic, st, W, H };
  }

  // shift-light colour for LED i (0..9) at rpm r; returns [r,g,b] linear-ish (HDR ≤ 2.4) or null (off)
  const LED_TH = [6500, 6933, 7367, 7800, 8100, 8400, 8700, 9000, 9167, 9333];
  const LED_COL = [[0.05, 1.9, 0.25], [0.05, 1.9, 0.25], [0.05, 1.9, 0.25], [2.2, 0.04, 0.03], [2.2, 0.04, 0.03], [2.2, 0.04, 0.03], [2.2, 0.04, 0.03], [0.15, 0.45, 2.4], [0.15, 0.45, 2.4], [0.15, 0.45, 2.4]];
  function ledState(i, rpm, t, limiter, launch, redline) {
    if (launch) { const p = 0.5 + 0.5 * Math.sin(t * 8); return [2.0 * p, 1.5 * p, 0.0]; }
    if (limiter || rpm >= redline + 90) return (Math.floor(t * 15) % 2) ? [1.2, 1.6, 2.4] : null;
    if (rpm >= redline) return (Math.floor(t * 8) % 2) ? [0.15, 0.45, 2.4] : null;
    return rpm >= LED_TH[i] ? LED_COL[i] : null;
  }
  const hex = (c) => '#' + c.map((v) => Math.round(clamp(v / 2.4, 0, 1) * 255).toString(16).padStart(2, '0')).join('');

  function drawCluster(cl, s, t, o) {
    const { ctx, W, H } = cl;
    ctx.clearRect(0, 0, W, H);
    if (o.power <= 0.001) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); return; }
    ctx.globalAlpha = 1;
    ctx.drawImage(cl.bg, 0, 0);
    const { cx, cy, R } = TACH;
    const rpm = o.rpm, red = o.redline;
    // shift dots
    for (let i = 0; i < 10; i++) {
      const x = 384 + i * 28.4, y = 16, c = ledState(i, rpm, t, o.limiter, o.launch, red);
      ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.fillStyle = c ? hex(c) : '#141416'; ctx.fill();
    }
    // LAUNCH
    if (o.launch) {
      rrPath(ctx, cx - 64, cy + 128, 128, 26, 8); ctx.fillStyle = (Math.floor(t * 4) % 2) ? COL.giallo : '#2a2408'; ctx.fill();
      ctx.fillStyle = '#0a0a0a'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; setFont(ctx, 800, 18, F_EXP, 'expanded'); ctx.fillText('LAUNCH', cx, cy + 142);
    }
    // gear (inside the dial, lower gap)
    ctx.fillStyle = '#0a0a0a'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    setFont(ctx, 800, 92, F_EXP, 'expanded');
    ctx.fillText(o.gearTxt, cx, cy + 74);
    // needle (spring-damped value in cl.st.needle)
    const a = rpmAng(cl.st.needle);
    const ux = Math.cos(a), uy = -Math.sin(a), px = -uy, py = ux;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = 8; ctx.shadowOffsetX = 3; ctx.shadowOffsetY = 4;
    ctx.beginPath();
    ctx.moveTo(cx - ux * 26 + px * 5, cy - uy * 26 + py * 5);
    ctx.lineTo(cx + ux * (R - 14) + px * 1.4, cy + uy * (R - 14) + py * 1.4);
    ctx.lineTo(cx + ux * (R - 14) - px * 1.4, cy + uy * (R - 14) - py * 1.4);
    ctx.lineTo(cx - ux * 26 - px * 5, cy - uy * 26 - py * 5);
    ctx.closePath(); ctx.fillStyle = '#d40000'; ctx.fill();
    ctx.restore();
    ctx.beginPath(); ctx.arc(cx, cy, 21, 0, Math.PI * 2); ctx.fillStyle = '#0b0b0b'; ctx.fill();
    ctx.beginPath(); ctx.arc(cx, cy, 21, 0, Math.PI * 2); ctx.strokeStyle = '#3a3a3a'; ctx.lineWidth = 2; ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy, 5, 0, Math.PI * 2); ctx.fillStyle = '#d40000'; ctx.fill();
    // ── left pod: speed, e-Selettore (hybrid mode), battery
    ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = COL.ivory;
    setFont(ctx, 800, 104, F_EXP, 'expanded'); ctx.fillText(String(Math.round(o.speed)), 304, 176);
    setFont(ctx, 500, 16, F_MONO, 'normal'); ctx.fillStyle = COL.grigio; ctx.fillText('km/h', 304, 204);
    const em = o.hybrid, emIdx = o.hybridIdx;
    ctx.textAlign = 'left'; setFont(ctx, 700, fitFont(ctx, em, 700, 22, F_EXP, 'condensed', 2, 260), F_EXP, 'condensed'); setSpacing(ctx, '2px'); ctx.fillStyle = COL.ivory; ctx.fillText(em, 44, 258); setSpacing(ctx, '0px');
    for (let i = 0; i < 4; i++) { ctx.fillStyle = i === emIdx ? (i === 0 ? COL.verde : COL.rosso) : '#26272a'; ctx.fillRect(44 + i * 66, 266, 60, 5); }
    ctx.fillStyle = '#1a1b1e'; rrPath(ctx, 44, 306, 206, 16, 4); ctx.fill();
    const bw = 206 * clamp(o.battery, 0, 1);
    if (bw > 2) { rrPath(ctx, 44, 306, bw, 16, 4); ctx.fillStyle = o.battery < 0.15 ? COL.rosso : COL.ivory; ctx.fill(); }
    setFont(ctx, 500, 16, F_MONO, 'normal'); ctx.fillStyle = COL.ivory; ctx.textAlign = 'right'; ctx.fillText(Math.round(o.battery * 100) + '%', 304, 320);
    const kw = o.motorKw;
    ctx.textAlign = 'left'; ctx.fillStyle = kw < -1 ? COL.verde : COL.grigio; setFont(ctx, 500, 15, F_MONO, 'normal');
    ctx.fillText((kw >= 0 ? '+' : '−') + Math.abs(Math.round(kw)) + ' kW', 44, 342);
    // ── right pod: Selettore (drive mode), aero, g-meter, tyres
    const dm = o.drive, dl = DRL[dm] || dm; // colour keys on the id, the pod prints the label
    setFont(ctx, 800, fitFont(ctx, dl, 800, 22, F_EXP, 'condensed', 2, 150), F_EXP, 'condensed'); setSpacing(ctx, '2px');
    const mw = ctx.measureText(dl).width + 24;
    rrPath(ctx, 722, 76, mw, 36, 6); ctx.fillStyle = dm === 'WET' ? '#1f4fb8' : dm === 'SPORT' ? '#2a2b2e' : COL.rosso; ctx.fill();
    ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(dl, 734, 95); setSpacing(ctx, '0px');
    const ab = o.aero === 'AB';
    rrPath(ctx, 900, 76, 68, 36, 6); ctx.fillStyle = ab ? ((Math.floor(t * 6) % 2) ? COL.giallo : '#3a3208') : COL.ivory; ctx.fill();
    ctx.fillStyle = '#0a0a0a'; ctx.textAlign = 'center'; setFont(ctx, 800, 20, F_EXP, 'expanded'); ctx.fillText(o.aero, 934, 95);
    // g dot
    const gx = clamp(o.gLat / 2, -1, 1) * 52, gy = clamp(-o.gLong / 2, -1, 1) * 52;
    ctx.beginPath(); ctx.arc(784 + gx, 258 + gy, 7, 0, Math.PI * 2); ctx.fillStyle = COL.giallo; ctx.fill();
    ctx.fillStyle = COL.ivory; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; setFont(ctx, 500, 15, F_MONO, 'normal');
    ctx.fillText(Math.hypot(o.gLat, o.gLong).toFixed(2) + ' g', 730, 342);
    // tyres
    const tpos = [[912, 196], [956, 196], [912, 286], [956, 286]];
    for (let i = 0; i < 4; i++) {
      const T = o.tyres[i];
      const c = T < 60 ? '#2f6bff' : T < 80 ? '#3fb0d0' : T < 102 ? COL.verde : T < 115 ? '#f0a020' : COL.rosso;
      rrPath(ctx, tpos[i][0], tpos[i][1], 16, 40, 5); ctx.fillStyle = c; ctx.fill();
      ctx.fillStyle = COL.ivory; setFont(ctx, 500, 13, F_MONO, 'normal'); ctx.textAlign = i % 2 ? 'left' : 'right';
      ctx.fillText(String(Math.round(T)), i % 2 ? tpos[i][0] + 22 : tpos[i][0] - 6, tpos[i][1] + 26);
    }
    // aids
    const aid = (txt, on, x) => { setFont(ctx, 700, 13, F_EXP, 'condensed'); setSpacing(ctx, '2px'); ctx.fillStyle = on ? COL.giallo : '#26272a'; ctx.textAlign = 'center'; ctx.fillText(txt, x, 372); setSpacing(ctx, '0px'); };
    aid('TC', o.tc && (Math.floor(t * 6) % 2), 394); aid('ABS', o.abs && (Math.floor(t * 6) % 2), 436); aid('ESC', o.esc && (Math.floor(t * 6) % 2), 568); aid('AUTO', o.trans === 'AUTO', 616);
    if (o.power < 1) { ctx.fillStyle = `rgba(0,0,0,${(1 - o.power).toFixed(3)})`; ctx.fillRect(0, 0, W, H); }
  }

  // what the cluster shows, quantised (needle 0.5°, speed 1 km/h, battery 1 %, tyres 1 °C, g-dot 1 px, blink phases):
  // an unchanged key skips the redraw and the upload
  function clusterKey(o, t, needle) {
    if (o.power <= 0.001) return 'off';
    const b6 = Math.floor(t * 6) % 2, kw = o.motorKw;
    let k = Math.round(o.power * 100) + '|' + Math.round(clamp(needle, 0, 10000) * 0.054) + '|';
    for (let i = 0; i < 10; i++) { const c = ledState(i, o.rpm, t, o.limiter, o.launch, o.redline); k += c ? hex(c) : '-'; }
    return k + '|' + (o.launch ? 1 + (Math.floor(t * 4) % 2) : 0) + o.gearTxt + '|' + Math.round(o.speed) + '|' + o.hybrid + o.hybridIdx
      + '|' + Math.round(o.battery * 100) + '|' + (kw < -1 ? 'r' : '') + (kw >= 0 ? '+' : '-') + Math.abs(Math.round(kw)) + '|' + o.drive + '|' + o.aero + (o.aero === 'AB' ? b6 : '')
      + '|' + Math.round(clamp(o.gLat / 2, -1, 1) * 52) + ',' + Math.round(clamp(-o.gLong / 2, -1, 1) * 52) + ',' + Math.hypot(o.gLat, o.gLong).toFixed(2)
      + '|' + o.tyres.map((x) => Math.round(x)).join(',') + '|' + (o.tc && b6 ? 1 : 0) + (o.abs && b6 ? 1 : 0) + (o.esc && b6 ? 1 : 0) + o.trans;
  }
  function copilotKey(o) {
    if (o.power <= 0.001) return 'off';
    return Math.round(o.power * 100) + '|' + Math.round(o.speed) + '|' + Math.round(o.rpm) + '|' + o.gearTxt + '|' + Math.round(clamp(o.gLat / 2, -1, 1) * 34)
      + ',' + Math.round(clamp(-o.gLong / 2, -1, 1) * 34) + ',' + Math.hypot(o.gLat, o.gLong).toFixed(2);
  }

  function makeCopilot() {
    const W = 512, H = 128, cv = mkCanvas(W, H), ctx = cv.getContext('2d');
    const tex = canvasTex(cv, { srgb: true, repeat: false, aniso: 4 });
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false; tex.minFilter = THREE.LinearFilter;
    return { canvas: cv, ctx, tex, W, H, st: {} };
  }
  function drawCopilot(cp, o, t) {
    const { ctx, W, H } = cp;
    ctx.fillStyle = '#020203'; ctx.fillRect(0, 0, W, H);
    if (o.power <= 0.001) return;
    ctx.fillStyle = COL.ivory; ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic';
    setFont(ctx, 800, 62, F_EXP, 'expanded'); ctx.fillText(String(Math.round(o.speed)), 176, 84);
    setFont(ctx, 500, 13, F_MONO, 'normal'); ctx.fillStyle = COL.grigio; ctx.fillText('km/h', 176, 106);
    // rpm bar
    const x0 = 206, x1 = 404, y = 52;
    ctx.fillStyle = '#18191b'; ctx.fillRect(x0, y, x1 - x0, 14);
    const f = clamp(o.rpm / 10000, 0, 1);
    ctx.fillStyle = COL.giallo; ctx.fillRect(x0, y, (x1 - x0) * Math.min(f, 0.95), 14);
    if (f > 0.95) { ctx.fillStyle = COL.rosso; ctx.fillRect(x0 + (x1 - x0) * 0.95, y, (x1 - x0) * (f - 0.95), 14); }
    ctx.fillStyle = COL.rosso; ctx.fillRect(x0 + (x1 - x0) * 0.95, y + 16, (x1 - x0) * 0.05, 3);
    setFont(ctx, 500, 13, F_MONO, 'normal'); ctx.fillStyle = COL.grigio; ctx.textAlign = 'left'; ctx.fillText(Math.round(o.rpm) + ' giri/min', x0, 96);
    ctx.textAlign = 'right'; ctx.fillStyle = COL.ivory; setFont(ctx, 800, 30, F_EXP, 'expanded'); ctx.fillText(o.gearTxt, x1, 40);
    // g
    ctx.strokeStyle = '#2a2b2e'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(458, 60, 34, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(458 + clamp(o.gLat / 2, -1, 1) * 34, 60 + clamp(-o.gLong / 2, -1, 1) * 34, 5, 0, Math.PI * 2); ctx.fillStyle = COL.giallo; ctx.fill();
    ctx.fillStyle = COL.ivory; setFont(ctx, 500, 12, F_MONO, 'normal'); ctx.textAlign = 'center'; ctx.fillText(Math.hypot(o.gLat, o.gLong).toFixed(2) + ' g', 458, 112);
    setFont(ctx, 500, 11, F_EXP, 'condensed'); setSpacing(ctx, '3px'); ctx.fillStyle = COL.grigio; ctx.textAlign = 'left'; ctx.fillText('CO-PILOTA', 206, 26); setSpacing(ctx, '0px');
    if (o.power < 1) { ctx.fillStyle = `rgba(0,0,0,${(1 - o.power).toFixed(3)})`; ctx.fillRect(0, 0, W, H); }
  }

  // ─────────────────────────────── build context ───────────────────────────────
  function Bins() {
    const map = new Map();
    return {
      map,
      add(key, g, m) {
        if (!g) return;
        if (m) g.applyMatrix4(m);
        clean(g, EXTRA[key]);
        if (UVS[key] && !(g.userData && g.userData.keepUV)) boxUV(g, UVS[key]);
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(g);
      },
      addTagged(g, m) { if (m) g.applyMatrix4(m); const parts = splitTags(g); for (const k in parts) this.add(k, parts[k]); },
    };
  }
  // Mech parts receive shadows but do not cast them by default: the body shell encloses the cabin and bay, so casting
  // only added shadow-pass draws (63 meshes, ≈200k tris per shadow render) with no visible change in A/B shots of the
  // Atelier (eroe, vetrina bay, guida) and the Pista cockpit/chase views.
  function emit(bins, mats, parent, { shadows = false } = {}) {
    const meshes = [];
    for (const [key, list] of bins.map) {
      const mat = mats[key];
      if (!mat || !list.length) continue;
      const g = mergeGeos(list, EXTRA[key]);
      const mesh = new THREE.Mesh(g, mat);
      mesh.name = 'mech.' + key;
      mesh.castShadow = shadows && !mat.transparent && key !== 'bayLed' && key !== 'led';
      mesh.receiveShadow = !mat.transparent;
      if (mat.transparent) mesh.renderOrder = 3;
      parent.add(mesh);
      meshes.push(mesh);
    }
    return meshes;
  }

  // ─────────────────────────────── SEATS & HARNESS ───────────────────────────────
  function buildSeat(bins, cx, H, withEmboss) {
    const dy = H.y - 0.26, dz = H.z - 0.06;
    const cl = [[-0.370, 0.250], [-0.300, 0.230], [-0.200, 0.206], [-0.080, 0.184], [0.040, 0.173], [0.115, 0.178], [0.168, 0.212], [0.200, 0.285], [0.236, 0.385], [0.276, 0.495], [0.316, 0.605], [0.356, 0.705], [0.392, 0.790], [0.422, 0.860], [0.446, 0.925], [0.462, 0.980]];
    const curve = new THREE.CatmullRomCurve3(cl.map(([z, y]) => V(0, y + dy, z + dz)), false, 'centripetal');
    const L = curve.getLength();
    const S = 104;
    const near = (z, y) => { let best = 0, bd = 1e9; for (let i = 0; i <= 400; i++) { const p = curve.getPointAt(i / 400); const d = (p.z - z - dz) ** 2 + (p.y - y - dy) ** 2; if (d < bd) { bd = d; best = i / 400; } } return best; };
    const uB = near(0.16, 0.20), uL = near(0.236, 0.385), uS = near(0.34, 0.665), uN = near(0.392, 0.79), uH = near(0.43, 0.88);
    const wOut = mono([[0, 0.205], [uB * 0.45, 0.232], [uB, 0.238], [uL, 0.244], [uS, 0.256], [(uS + uN) / 2, 0.215], [uN, 0.158], [uH, 0.136], [1, 0.128]]);
    const wCen = mono([[0, 0.118], [uB * 0.5, 0.124], [uB, 0.122], [uL, 0.116], [uS, 0.108], [uN, 0.082], [uH, 0.074], [1, 0.07]]);
    const hb = mono([[0, 0.028], [uB * 0.4, 0.05], [uB * 0.8, 0.056], [uB, 0.044], [uL, 0.108], [(uL + uS) / 2, 0.118], [uS, 0.078], [uN, 0.03], [uH, 0.058], [1, 0.042]]);
    const tb = mono([[0, 0.022], [uB * 0.5, 0.022], [uB, 0.03], [uL, 0.052], [uS, 0.056], [uN, 0.05], [uH, 0.062], [1, 0.056]]);
    const gW = 0.013 / L;
    const grooves = [uB * 0.5, uL + (uS - uL) * 0.33, uL + (uS - uL) * 0.66];
    const groove = (u) => { let g = 0; for (const c of grooves) g += Math.exp(-(((u - c) / gW) ** 2)); return 0.0095 * Math.min(1, g); };
    const frame = (u) => { const p = curve.getPointAt(u), T = curve.getTangentAt(u).normalize(); return { p, T, N: V(0, T.z, -T.y).normalize() }; };
    // surface offset (along N) of the upholstery at lateral offset x (|x| ≤ wOut) for station u
    const prof = (x, u, noGroove) => {
      const ax = Math.abs(x), wc = wCen(u), wo = wOut(u), h = hb(u);
      if (ax <= wc) { const q = ax / wc; return 0.011 * Math.sqrt(Math.max(0, 1 - q ** 4)) - (noGroove ? 0 : groove(u)) - 0.004 * sstep(0.85, 1, q); }
      const q = (ax - wc) / Math.max(1e-4, wo - wc);
      if (q < 0.62) return h * Math.pow(Math.sin((Math.PI / 2) * (q / 0.62)), 1.15) - 0.004 * (1 - sstep(0, 0.12, q));
      return h * (1 - 0.5 * ((q - 0.62) / 0.38) ** 2);
    };
    const NC = 18, NB = 12;
    const ringXN = (u) => {
      const wc = wCen(u), wo = wOut(u), h = hb(u), t = tb(u), pts = [];
      // A: upholstery, −wOut → +wOut
      for (let k = NB; k >= 1; k--) { const q = k / NB, x = -(wc + (wo - wc) * q); pts.push([x, prof(x, u), 'suede']); }
      for (let k = 0; k <= NC; k++) { const x = -wc + (2 * wc * k) / NC; pts.push([x, prof(x, u), 'cuoio']); }
      for (let k = 1; k <= NB; k++) { const q = k / NB, x = wc + (wo - wc) * q; pts.push([x, prof(x, u), 'suede']); }
      // B: right rim → back (carbon shell lip)
      const lip = [[0.010, 0.62], [0.017, 0.32], [0.020, 0.0], [0.016, -0.55], [0.004, -0.95]];
      for (const [dx, f] of lip) pts.push([wo + dx, f >= 0 ? h * 0.5 * f : t * f, 'carbon']);
      // C: back of shell, +wo → −wo
      for (let k = 1; k < 12; k++) { const x = wo - (2 * wo * k) / 12; pts.push([x, -t - 0.005 * (1 - (x / wo) ** 2), 'carbon']); }
      for (let k = lip.length - 1; k >= 0; k--) { const [dx, f] = lip[k]; pts.push([-(wo + dx), f >= 0 ? h * 0.5 * f : t * f, 'carbon']); }
      return pts;
    };
    const rows = [], rowTags = [];
    const push = (fr, pts, shift, contract) => {
      let mx = 0, mn = 0; for (const p of pts) { mx += p[0]; mn += p[1]; } mx /= pts.length; mn /= pts.length;
      const row = pts.map(([x, n]) => {
        const xx = mx + (x - mx) * contract, nn = mn + (n - mn) * contract;
        return V(cx + xx, fr.p.y + fr.N.y * nn + shift.y, fr.p.z + fr.N.z * nn + shift.z);
      });
      rows.push(row); rowTags.push(pts.map((p) => p[2]));
    };
    const K = 4;
    { // rounded front (cushion nose)
      const f0 = frame(0), pts = ringXN(0);
      for (let k = K; k >= 1; k--) { const ph = (k / K) * (Math.PI / 2); push(f0, pts, f0.T.clone().multiplyScalar(-0.035 * Math.sin(ph)), Math.cos(ph) * 0.97 + 0.03); }
    }
    for (let i = 0; i <= S; i++) { const u = i / S; push(frame(u), ringXN(u), V(), 1); }
    { // rounded headrest top
      const f1 = frame(1), pts = ringXN(1);
      for (let k = 1; k <= K; k++) { const ph = (k / K) * (Math.PI / 2); push(f1, pts, f1.T.clone().multiplyScalar(0.03 * Math.sin(ph)), Math.cos(ph) * 0.97 + 0.03); }
    }
    const g = gridGeo(rows, { wrapJ: true, tag: (i, j) => { const a = rowTags[i][j], b = rowTags[i][(j + 1) % rowTags[i].length]; return a === b ? a : (a === 'carbon' || b === 'carbon') ? 'carbon' : 'suede'; } });
    bins.addTagged(g);
    bins.add('carbon', capGeo(rows[0])); bins.add('carbon', capGeo(rows[rows.length - 1]));

    // point on the upholstery (x lateral from seat centre, u along, dn above surface) + surface normal
    const surf = (x, u, dn, noGroove = true) => {
      const fr = frame(clamp(u, 0, 1)), n = prof(x, u, noGroove) + dn;
      return V(cx + x, fr.p.y + fr.N.y * n, fr.p.z + fr.N.z * n);
    };
    const surfN = (x, u) => {
      const e = 0.004, du = 0.004;
      const a = surf(x - e, u, 0), b = surf(x + e, u, 0), c = surf(x, u - du, 0), d = surf(x, u + du, 0);
      return new THREE.Vector3().crossVectors(d.sub(c), b.sub(a)).normalize();
    };
    const ribbon = (key, pts2, width, th, up) => { // pts2: [[x,u,dn]]
      const P = pts2.map(([x, u, dn]) => surf(x, u, dn));
      const curveR = new THREE.CatmullRomCurve3(P, false, 'centripetal');
      const n = Math.max(8, Math.round(curveR.getLength() / 0.012));
      const pp = curveR.getSpacedPoints(n);
      const us = pp.map((p) => { let best = pts2[0][1], bd = 1e9; for (let k = 0; k < pts2.length; k++) { const d = p.distanceToSquared(P[k]); if (d < bd) { bd = d; best = pts2[k][1]; } } return best; });
      const ups = pp.map((p, i) => (up ? up.clone() : surfN(p.x - cx, us[i])));
      const sm = ups.map((u, i) => { const a = V(); for (let k = -4; k <= 4; k++) a.add(ups[clamp(i + k, 0, ups.length - 1)]); return a.normalize(); });
      const fr = framesFrom(pp, (i) => sm[i]);
      const sec = [[-width / 2, -th / 2], [width / 2, -th / 2], [width / 2, th / 2], [-width / 2, th / 2]];
      const gg = sweepGeo(fr, () => sec, { caps: true });
      bins.add(key, gg); bins.add(key, gg.userData.caps[0]); bins.add(key, gg.userData.caps[1]);
      return pp;
    };
    // stitching along the centre / bolster seams (rosso thread)
    const stitchLine = (pts) => {
      const n = Math.max(4, pts.length);
      const fr = framesFrom(pts, (i) => surfN(pts[i].x - cx, pts[i].u || 0.5));
      let acc = 0;
      const rows2 = fr.map((f, i) => { if (i) acc += pts[i].distanceTo(pts[i - 1]); return [f.p.clone().addScaledVector(f.n, -0.0011), f.p.clone().addScaledVector(f.n, 0.0011)]; });
      let acc2 = 0;
      const g2 = gridGeo(rows2, { uv: (i, j) => { if (j === 0 && i > 0) acc2 += pts[i].distanceTo(pts[i - 1]); return [acc2 / 0.0055, j]; } });
      bins.add('stitch', g2);
      return n;
    };
    for (const sgn of [-1, 1]) {
      const pts = [];
      for (let i = 2; i <= S - 2; i++) { const u = i / S; const x = sgn * (wCen(u) + 0.006); const p = surf(x, u, 0.0012, true); p.u = u; pts.push(p); }
      stitchLine(pts);
    }
    for (const gu of grooves) { // across the tuck grooves (two lines each)
      for (const off of [-0.55, 0.55]) {
        const uu = gu + off * gW * 1.6, pts = [];
        const wc = wCen(uu) - 0.004;
        for (let k = 0; k <= 30; k++) { const x = -wc + (2 * wc * k) / 30; const p = surf(x, uu, 0.001, false); p.u = uu; pts.push(p); }
        stitchLine(pts);
      }
    }
    // headrest emboss (tone-on-tone "541" monogram)
    if (withEmboss) {
      const uc = uH + (1 - uH) * 0.28, du = 0.05 / L, rowsE = [];
      for (let i = 0; i <= 12; i++) { const row = []; const u = uc + du * (1 - (2 * i) / 12); for (let j = 0; j <= 12; j++) { const x = -0.05 + (0.1 * j) / 12; row.push(surf(x, u, 0.0012, true)); } rowsE.push(row); }
      bins.add('decal', gridGeo(rowsE, { uv: (i, j) => { const u = 1 - j / 12, v = 1 - i / 12; return [(AT.mono[0] + 4 + u * (AT.mono[2] - 8)) / AT_W, 1 - (AT.mono[1] + 4 + (1 - v) * (AT.mono[3] - 8)) / AT_H]; } }));
    }
    // ── 4-point harness (red webbing), laid neatly on the empty seat
    const uBk = uB * 0.46;
    for (const sg of [-1, 1]) {
      ribbon('harness', [[sg * 0.078, uS + 0.035, 0.004], [sg * 0.07, uS - 0.02, 0.004], [sg * 0.06, (uL + uS) / 2, 0.004], [sg * 0.052, uL, 0.005], [sg * 0.045, uB + 0.02, 0.006], [sg * 0.036, uB - 0.035, 0.006], [sg * 0.03, uBk + 0.03, 0.007], [sg * 0.026, uBk + 0.012, 0.009]], 0.048, 0.0025);
      ribbon('harness', [[sg * (wCen(uB) + 0.002), uB + 0.012, 0.004], [sg * 0.105, uB - 0.02, 0.006], [sg * 0.078, uBk + 0.06, 0.008], [sg * 0.048, uBk + 0.016, 0.01], [sg * 0.03, uBk, 0.012]], 0.072, 0.0025);
      // adjuster buckles on the shoulder straps
      const pa = surf(sg * 0.06, (uL + uS) / 2, 0.009), na = surfN(sg * 0.06, (uL + uS) / 2);
      const fa = frame((uL + uS) / 2);
      bins.add('brushed', rbox(0.058, 0.018, 0.006, 0.002), basisM(pa, V(1, 0, 0), fa.T.clone(), na.clone()));
      // harness slot bezel
      const ps = surf(sg * 0.078, uS + 0.035, 0.002);
      bins.add('gloss', rbox(0.062, 0.014, 0.008, 0.003), basisM(ps, V(1, 0, 0), frame(uS + 0.035).T.clone(), surfN(sg * 0.078, uS + 0.035)));
    }
    // cam-lock buckle
    {
      const pb = surf(0, uBk, 0.014), nb = surfN(0, uBk), fb = frame(uBk);
      const Xb = V(1, 0, 0), Yb = new THREE.Vector3().crossVectors(nb, Xb).normalize();
      const mb = basisM(pb, Xb, nb, Yb.multiplyScalar(-1));
      bins.add('brushed', lathe([[0, 0.009], [0.030, 0.009], [0.036, 0.006], [0.037, 0.0], [0.036, -0.005], [0.0, -0.005]], 40), mb);
      bins.add('polished', lathe([[0, 0.013], [0.016, 0.013], [0.019, 0.010], [0.019, 0.008], [0, 0.008]], 32), mb);
      bins.add('red', rbox(0.030, 0.006, 0.010, 0.002), mb.clone().multiply(M(0, 0.014, -0.004)));
      void fb;
    }
    return { surf, uB, uS, uH, frame };
  }

  // ─────────────────────────────── TUB, BULKHEADS, TRIM ───────────────────────────────
  // roof inner surface: centre line from DESIGN T1, crown fitted to the roof sections
  const roofC = mono([[-0.12, 1.090], [0.0, 1.118], [0.12, 1.130], [0.30, 1.122], [0.45, 1.100], [0.62, 1.060]]);
  const roofY = (x, z) => roofC(z) - (0.1425 * x * x + 0.28 * x ** 4);
  const zCowl = (x) => -0.92 + 0.08 * (x / 0.72) ** 2;

  function buildTub(bins) {
    // floor pan
    bins.add('carbonSatin', rbox(1.25, 0.03, 1.62, 0.012), M(0, 0.125, -0.195));
    // sills (closed profile lofted along z), both sides
    const sillProf = [[0.618, 0.13], [0.618, 0.34], [0.632, 0.382], [0.668, 0.401], [0.715, 0.404], [0.742, 0.392], [0.752, 0.36], [0.752, 0.13]];
    for (const s of [-1, 1]) {
      const rows = [];
      const zs = []; for (let k = 0; k <= 28; k++) zs.push(-0.90 + (1.34 * k) / 28);
      for (const z of zs) rows.push(sillProf.map(([x, y]) => V(s * x, y, z)));
      const g = gridGeo(rows, { wrapJ: true });
      bins.add('carbon', g);
      bins.add('carbon', capGeo(rows[0])); bins.add('carbon', capGeo(rows[rows.length - 1]));
      // rear quarter inner panel (behind the door)
      bins.add('carbon', rbox(0.02, 0.70, 0.17, 0.008), M(s * 0.635, 0.49, 0.525));
      // front wheel-arch bulge in the footwell corner (tub around the front wheel)
      const Ra = 0.47, ac = { y: 0.35, z: -1.34 }, a0 = Math.asin((0.14 - ac.y) / Ra), a1 = Math.acos((-1.02 - ac.z) / Ra); // footwell part only (z ≥ −1.02)
      const rowsA = [];
      for (let k = 0; k <= 10; k++) { const x = 0.49 + (0.265 * k) / 10; const row = []; for (let j = 0; j <= 16; j++) { const a = a0 + ((a1 - a0) * j) / 16; row.push(V(s * x, ac.y + Ra * Math.sin(a), ac.z + Ra * Math.cos(a))); } rowsA.push(row); }
      bins.add('carbonSatin', gridGeo(rowsA));
      const side = []; for (let j = 0; j <= 16; j++) { const a = a0 + ((a1 - a0) * j) / 16; side.push(V(s * 0.49, ac.y + Ra * Math.sin(a), ac.z + Ra * Math.cos(a))); }
      side.push(V(s * 0.49, 0.14, -1.02));
      bins.add('carbonSatin', capGeo(side));
      // sill plate (brushed, engraved)
      bins.add('brushed', rbox(0.066, 0.003, 0.52, 0.0012), M(s * 0.692, 0.4045, -0.24));
      const sp = atlasUV(new THREE.PlaneGeometry(0.50, 0.0625), AT.sill);
      bins.add('decal', sp, basisM(V(s * 0.692, 0.4063, -0.24), V(0, 0, -s), V(-s, 0, 0), V(0, 1, 0)));
    }
    // central tunnel (HV + coolant run under it)
    {
      const prof = [[-0.078, 0.13], [-0.078, 0.2], [-0.066, 0.232], [-0.03, 0.242], [0.03, 0.242], [0.066, 0.232], [0.078, 0.2], [0.078, 0.13]];
      const rows = []; for (let k = 0; k <= 20; k++) { const z = -0.97 + (1.56 * k) / 20; rows.push(prof.map(([x, y]) => V(x, y, z))); }
      bins.add('carbon', gridGeo(rows, { wrapJ: true })); bins.add('carbon', capGeo(rows[0])); bins.add('carbon', capGeo(rows[rows.length - 1]));
      // orange HV cables on the tunnel spine (visible under the floating bridge console)
      for (const x of [-0.022, 0.022]) {
        bins.add('hv', tube([V(x, 0.2495, -0.97), V(x, 0.2495, 0.2), V(x, 0.2495, 0.52), V(x * 1.4, 0.24, 0.60), V(x * 2, 0.22, 0.64)], 0.0075, 64, 10));
      }
      for (let z = -0.8; z < 0.55; z += 0.27) bins.add('brushed', rbox(0.086, 0.012, 0.018, 0.004), M(0, 0.254, z));
    }
    // front bulkhead (footwell) + pedal box
    bins.add('carbonSatin', rbox(1.0, 0.60, 0.025, 0.01), M(0, 0.44, -1.0));
    // rear bulkhead: carbon lower wall + glass pane in a carbon frame
    bins.add('carbon', rbox(1.28, 0.49, 0.024, 0.01), M(0, 0.375, 0.615));
    {
      const pane = [[-0.60, 0.62], [0.60, 0.62], [0.60, 0.80], [0.56, 0.87], [0.50, 0.945], [0.42, 0.995], [0.30, 1.012], [0.0, 1.022], [-0.30, 1.012], [-0.42, 0.995], [-0.50, 0.945], [-0.56, 0.87], [-0.60, 0.80]];
      const outer = roundedShape(pane.map(([x, y]) => [x * 1.0, y]), 0.03);
      const inner = pane.map(([x, y]) => [x * 0.93, 0.62 + (y - 0.62) * 0.9 + 0.015]);
      const hole = new THREE.Path(); inner.slice().reverse().forEach(([x, y], i) => (i ? hole.lineTo(x, y) : hole.moveTo(x, y))); hole.closePath();
      outer.holes.push(hole);
      // frame only: the bulkhead glass itself (z 0.628) belongs to FBody (DESIGN §2.7)
      bins.add('carbon', extrude(outer, 0.014, 0.0025, 6), M(0, 0, 0.609));
    }
    // headliner (Nero microsuede) under the fixed roof (the door carries x > 0.36)
    {
      const rows = [];
      for (let i = 0; i <= 16; i++) { const z = -0.075 + (0.675 * i) / 16; const row = []; for (let j = 0; j <= 16; j++) { const x = -0.35 + (0.70 * j) / 16; row.push(V(x, roofY(x, z) - 0.018, z)); } rows.push(row); }
      const sd = solidify(rows, 0.008);
      bins.add('suede', sd.top); bins.add('suede', sd.bottom); bins.add('suede', sd.edge);
      // interior mirror on the header
      bins.add('carbon', rod(V(0, 1.07, -0.10), V(0, 1.035, -0.125), 0.006, 8));
      bins.add('carbon', rbox(0.19, 0.052, 0.026, 0.012), M(0, 1.02, -0.13, -8 * DEG));
      bins.add('mirror', new THREE.PlaneGeometry(0.176, 0.040), M(0, 1.019, -0.1165, -8 * DEG));
    }
    // A-pillar trims (microsuede), just inside DESIGN's pillar line
    for (const s of [-1, 1]) {
      const pts = [V(s * 0.688, 0.782, -0.83), V(s * 0.634, 0.838, -0.60), V(s * 0.562, 0.918, -0.35), V(s * 0.476, 0.996, -0.085)];
      const pp = new THREE.CatmullRomCurve3(pts).getSpacedPoints(24);
      const fr = framesFrom(pp, () => V(s * 0.6, 0.8, 0).normalize());
      bins.add('suede', sweepGeo(fr, () => ellipse(0.022, 0.009, 12)));
    }
    // passenger foot plate (knurled)
    bins.add('knurl', rbox(0.20, 0.006, 0.17, 0.003), M(0.345, 0.143, -0.84, 0.12));
  }

  // ─────────────────────────────── DASHBOARD "ALA" + CLUSTER + CONSOLE ───────────────────────────────
  function buildDash(bins, eye, pasEye) {
    // the floating carbon wing: closed airfoil sections lofted across x, microsuede top (anti-glare)
    const X0 = 0.675, NS = 60, rows = [], tags = [];
    const sec = (x) => {
      const q = x / X0, zle = zCowl(x) + 0.03, zte = -0.628 - 0.05 * q * q;
      const yle = 0.768 - 0.004 * q * q, yte = 0.742 - 0.006 * q * q, t = 0.034 - 0.006 * q * q;
      const pts = [];
      for (let k = 0; k <= 12; k++) { const f = k / 12; pts.push([lerp(zle, zte, f), lerp(yle, yte, f) + 0.004 * Math.sin(Math.PI * f), 'suede']); }
      for (let k = 1; k < 8; k++) { const a = Math.PI / 2 - (k / 8) * Math.PI; pts.push([zte + (t / 2) * Math.cos(a), yte - t / 2 + (t / 2) * Math.sin(a), 'carbon']); }
      for (let k = 0; k <= 10; k++) { const f = k / 10; pts.push([lerp(zte, zle, f), lerp(yte, yle, f) - t - 0.003 * Math.sin(Math.PI * f), 'carbon']); }
      for (let k = 1; k < 8; k++) { const a = -Math.PI / 2 - (k / 8) * Math.PI; pts.push([zle + (t / 2) * Math.cos(a), yle - t / 2 + (t / 2) * Math.sin(a), 'carbon']); }
      return pts;
    };
    const xsList = [];
    for (let k = 0; k <= NS; k++) xsList.push(-X0 + (2 * X0 * k) / NS);
    const addRow = (x, contract) => {
      const s = sec(clamp(x, -X0, X0));
      let mz = 0, my = 0; for (const p of s) { mz += p[0]; my += p[1]; } mz /= s.length; my /= s.length;
      rows.push(s.map(([z, y]) => V(x, my + (y - my) * contract, mz + (z - mz) * contract))); tags.push(s.map((p) => p[2]));
    };
    for (let k = 4; k >= 1; k--) { const ph = (k / 4) * Math.PI / 2; addRow(-X0 - 0.016 * Math.sin(ph), Math.cos(ph) * 0.95 + 0.05); }
    for (const x of xsList) addRow(x, 1);
    for (let k = 1; k <= 4; k++) { const ph = (k / 4) * Math.PI / 2; addRow(X0 + 0.016 * Math.sin(ph), Math.cos(ph) * 0.95 + 0.05); }
    const g = gridGeo(rows, { wrapJ: true, tag: (i, j) => (tags[i][j] === 'suede' && tags[i][(j + 1) % tags[i].length] === 'suede' ? 'suede' : 'carbon') });
    bins.addTagged(g);
    bins.add('carbon', capGeo(rows[0])); bins.add('carbon', capGeo(rows[rows.length - 1]));
    // stitch along the microsuede trailing edge
    {
      const r2 = [];
      let acc = 0, prev = null;
      for (let k = 0; k <= 80; k++) {
        const x = -X0 + 0.03 + ((2 * X0 - 0.06) * k) / 80, s = sec(x), p = s[12];
        const P = V(x, p[1] + 0.0009, p[0] - 0.003);
        if (prev) acc += P.distanceTo(prev); prev = P;
        r2.push({ P, acc });
      }
      bins.add('stitch', gridGeo(r2.map(({ P }) => [P.clone().add(V(0, 0, -0.0011)), P.clone().add(V(0, 0, 0.0011))]), { uv: (i, j) => [r2[i].acc / 0.0055, j] }));
    }
    // slotted flap under the main plane's trailing edge (two-element "Ala"), brushed end plates at the tips
    {
      const XF = X0 - 0.02, rowsF = [];
      const fsec = (x) => {
        const q = x / X0, zte = -0.628 - 0.05 * q * q, yb = 0.742 - 0.006 * q * q - (0.034 - 0.006 * q * q);
        const z0 = zte - 0.05, z1 = zte + 0.03, y0 = yb - 0.010, y1 = yb - 0.026, t = 0.012, pts = [];
        for (let k = 0; k <= 8; k++) { const f = k / 8; pts.push([lerp(z0, z1, f), lerp(y0, y1, f) + 0.004 * Math.sin(Math.PI * f)]); }
        for (let k = 1; k < 5; k++) { const a = Math.PI / 2 - (k / 5) * Math.PI; pts.push([z1 + (t / 2) * Math.cos(a) * 0.8, y1 - t / 2 + (t / 2) * Math.sin(a)]); }
        for (let k = 0; k <= 8; k++) { const f = k / 8; pts.push([lerp(z1, z0, f), lerp(y1, y0, f) - t * (0.35 + 0.65 * Math.sin(Math.PI * (0.15 + 0.85 * f)))]); }
        for (let k = 1; k < 5; k++) { const a = -Math.PI / 2 - (k / 5) * Math.PI; pts.push([z0 + (t / 2) * Math.cos(a), y0 - t / 2 + (t / 2) * Math.sin(a)]); }
        return pts;
      };
      for (let k = 0; k <= 48; k++) { const x = -XF + (2 * XF * k) / 48; rowsF.push(fsec(x).map(([z, y]) => V(x, y, z))); }
      bins.add('carbon', gridGeo(rowsF, { wrapJ: true })); bins.add('carbon', capGeo(rowsF[0])); bins.add('carbon', capGeo(rowsF[rowsF.length - 1]));
      for (const s of [-1, 1]) {
        const ep = [[-0.855, 0.705], [-0.852, 0.772], [-0.80, 0.776], [-0.672, 0.752], [-0.646, 0.722], [-0.668, 0.69], [-0.78, 0.686]];
        const eg = extrude(roundedShape(ep, 0.01), 0.004, 0.001, 6); // shape (x = car z, y = car y), depth → car x
        bins.add('titanium', eg, new THREE.Matrix4().makeBasis(V(0, 0, 1), V(0, 1, 0), V(-1, 0, 0)).setPosition(s * (X0 + 0.006), 0, 0));
      }
    }
    // round turbine vents at the wing tips
    for (const s of [-1, 1]) {
      const c = V(s * 0.585, 0.694, -0.675);
      const m = basisM(c, V(1, 0, 0), V(0, 0, -1), V(0, 1, 0)).multiply(M(0, 0, 0, 0, 0, 0)); // lathe axis (+y) → −z (toward the windscreen)
      const mm = new THREE.Matrix4().makeBasis(V(1, 0, 0), V(0, 0.2, 1).normalize(), new THREE.Vector3().crossVectors(V(1, 0, 0), V(0, 0.2, 1).normalize())).setPosition(c);
      void m;
      bins.add('carbon', lathe([[0.046, -0.05], [0.047, -0.01], [0.046, 0.0], [0.041, 0.004]], 36), mm);
      bins.add('brushed', lathe([[0.041, 0.004], [0.043, 0.008], [0.041, 0.012], [0.034, 0.012], [0.033, 0.006], [0.033, -0.02]], 40), mm);
      bins.add('satinBlack', lathe([[0.033, -0.02], [0.031, -0.045], [0.0, -0.045]], 24), mm);
      bins.add('polished', lathe([[0.0, 0.006], [0.010, 0.006], [0.011, 0.002], [0.010, -0.03], [0, -0.03]], 20), mm);
      for (let k = 0; k < 7; k++) bins.add('satinBlack', new THREE.BoxGeometry(0.024, 0.02, 0.0016), mm.clone().multiply(M(0, -0.006, 0, 0, (k / 7) * Math.PI * 2, 0)).multiply(M(0.0205, 0, 0, 0.6, 0, 0)));
    }
    // ── driver cluster pod: curved 12.3" display in an open carbon cowl (top ≤ 0.82)
    const dc = V(eye.x, 0.657, -0.588);
    const nz = V(0, eye.y - dc.y, eye.z - dc.z).normalize(), ny = new THREE.Vector3().crossVectors(nz, V(1, 0, 0)).normalize().multiplyScalar(-1), nx = V(1, 0, 0);
    if (ny.y < 0) ny.multiplyScalar(-1);
    const DW = 0.294, DH = 0.1103, RC = 0.42;
    const cmap = (u, v, off) => { // u,v ∈ [-.5,.5] (m-scaled by width/height), off along −nz (into the pod)
      const th = (u * DW) / RC;
      return dc.clone().addScaledVector(nx, RC * Math.sin(th)).addScaledVector(ny, v * DH).addScaledVector(nz, RC * (1 - Math.cos(th)) - off);
    };
    const cmapM = (x, y, off) => { const th = x / RC; return dc.clone().addScaledVector(nx, RC * Math.sin(th)).addScaledVector(ny, y).addScaledVector(nz, RC * (1 - Math.cos(th)) - off); };
    {
      const rowsD = [];
      for (let i = 0; i <= 8; i++) { const v = 0.5 - i / 8; const row = []; for (let j = 0; j <= 32; j++) row.push(cmap(j / 32 - 0.5, v, 0)); rowsD.push(row); }
      bins.add('display', gridGeo(rowsD, { uv: (i, j) => [j / 32, 1 - i / 8] }));
      // bezel + housing: curved slab (rounded-rect outline mapped through the display curvature)
      const ol = rrect(DW + 0.018, DH + 0.018, 0.012, 5);
      const front = ol.map(([x, y]) => cmapM(x, y, 0.0012)), back = ol.map(([x, y]) => cmapM(x * 0.97, y * 0.9 - 0.004, 0.05));
      const inner = rrect(DW + 0.0006, DH + 0.0006, 0.004, 5).map(([x, y]) => cmapM(x, y, 0.0006));
      // bezel ring (gloss black) between inner (display edge) and outer outline: build as strip by sampling both loops at the same parameter
      const resample = (loop, n) => { const out = [], L = []; let acc = 0; for (let i = 0; i < loop.length; i++) { const a = loop[i], b = loop[(i + 1) % loop.length]; L.push(acc); acc += a.distanceTo(b); } for (let k = 0; k < n; k++) { const d = (k / n) * acc; let i = 0; while (i < loop.length - 1 && L[i + 1] < d) i++; const a = loop[i], b = loop[(i + 1) % loop.length], seg = a.distanceTo(b) || 1; out.push(a.clone().lerp(b, (d - L[i]) / seg)); } return out; };
      const NQ = 96;
      const fo = resample(front, NQ), fi = resample(inner, NQ), bo = resample(back, NQ);
      // align start points roughly (both rrect loops start at the same corner param)
      bins.add('gloss', gridGeo([fi, fo], { wrapJ: true }));
      bins.add('carbon', gridGeo([fo, bo], { wrapJ: true }));
      bins.add('carbon', capGeo(bo));
      // binnacle hood: carbon arch springing from the wing, microsuede underside, lip proud of the screen
      const hoodRows = [];
      for (let i = 0; i <= 14; i++) {
        const sI = i / 14; // front (inside the wing) → lip
        const row = [];
        for (let j = 0; j <= 28; j++) {
          const a = -Math.PI / 2 + (j / 28) * Math.PI;
          const ca = Math.cos(a), sa = Math.sin(a);
          const hw = 0.188 + 0.004 * sI;
          const x = eye.x + hw * sa;
          const ytop = lerp(0.768, 0.762, sI);
          const drop = lerp(0.07, 0.132, Math.pow(sI, 0.7));
          const y = ytop - drop * (1 - Math.pow(Math.max(0, ca), 0.42));
          const z = lerp(-0.74, -0.535, sI) + 0.034 * (1 - ca) * sI;
          row.push(V(x, y, z));
        }
        hoodRows.push(row);
      }
      const sh = solidify(hoodRows, 0.006);
      bins.add('suede', sh.top); bins.add('carbon', sh.bottom); bins.add('carbon', sh.edge);
      // brushed trim line on the hood lip
      const lipPts = hoodRows[hoodRows.length - 1].map((p) => p.clone().add(V(0, 0.0005, 0.0035)));
      bins.add('titanium', tube(lipPts, 0.0016, 56, 6));
    }
    // ── co-pilota strip (8") on the passenger side of the wing
    {
      const pc = V(pasEye.x - 0.02, 0.771, -0.668);
      const pz = V(0, 0.42, 1).normalize(), py = new THREE.Vector3().crossVectors(pz, V(1, 0, 0)).normalize().multiplyScalar(-1);
      if (py.y < 0) py.multiplyScalar(-1);
      const pm = basisM(pc, V(1, 0, 0), py, pz);
      bins.add('display2', new THREE.PlaneGeometry(0.19, 0.0475), pm.clone().multiply(M(0, 0, 0.0035)));
      bins.add('gloss', rbox(0.202, 0.058, 0.004, 0.0018), pm.clone().multiply(M(0, 0, 0.0012)));
      bins.add('carbon', rbox(0.206, 0.062, 0.012, 0.004), pm.clone().multiply(M(0, 0, -0.006)));
    }
    // ── steering column cover down into the dash
    bins.add('carbon', rod(V(eye.x, 0.553, -0.52), V(eye.x, 0.47, -0.86), 0.03, 16, 0.036));
    // ── pedals (driver)
    const px = eye.x;
    bins.add('carbon', rbox(0.24, 0.07, 0.07, 0.01), M(px, 0.56, -0.975));
    bins.add('carbon', rod(V(px - 0.035, 0.55, -0.955), V(px - 0.035, 0.33, -0.93), 0.009, 10));
    bins.add('knurl', rbox(0.092, 0.08, 0.012, 0.004), M(px - 0.035, 0.30, -0.905, 0.52));
    bins.add('carbon', rod(V(px + 0.07, 0.17, -0.95), V(px + 0.07, 0.19, -0.92), 0.012, 10));
    bins.add('knurl', rbox(0.056, 0.15, 0.010, 0.004), M(px + 0.07, 0.25, -0.89, 0.55));
    bins.add('knurl', rbox(0.095, 0.17, 0.010, 0.004), M(px - 0.155, 0.235, -0.885, 0.62));
    bins.add('knurl', rbox(0.20, 0.006, 0.16, 0.003), M(px, 0.143, -0.80, 0.08));
  }

  function buildConsole(bins) {
    // bridge console: a floating carbon bridge from the wing down to the tunnel, black crackle-finish switch plate on top
    const path = [V(0, 0.628, -0.60), V(0, 0.56, -0.515), V(0, 0.468, -0.41), V(0, 0.418, -0.30), V(0, 0.405, -0.12), V(0, 0.385, 0.02), V(0, 0.33, 0.11), V(0, 0.262, 0.16)];
    const pp = new THREE.CatmullRomCurve3(path, false, 'centripetal').getSpacedPoints(60);
    const fr = framesFrom(pp, (i, p, T) => new THREE.Vector3().crossVectors(V(1, 0, 0), T).normalize().multiplyScalar(-1).negate());
    const wAt = (i) => { const f = i / (pp.length - 1); return lerp(0.092, 0.128, sstep(0, 0.45, f)) - 0.018 * sstep(0.85, 1, f); };
    const g = sweepGeo(fr, (i) => rrect(wAt(i), 0.026, 0.009, 3).map(([a, b]) => [a, b]), { caps: true });
    bins.add('carbonSatin', g); bins.add('carbonSatin', g.userData.caps[0]); bins.add('carbonSatin', g.userData.caps[1]);
    bins.add('carbon', rbox(0.05, 0.11, 0.028, 0.01), M(0, 0.672, -0.628, 0.5)); // slim stem up to the wing
    // brushed chamfer rails along the bridge edges
    for (const sg of [-1, 1]) { const rail = pp.slice(2, 50).map((p, i) => { const f = fr[i + 2]; return p.clone().addScaledVector(f.n, sg * (wAt(i + 2) / 2 - 0.002)).addScaledVector(f.b.y < 0 ? f.b.clone().negate() : f.b, 0.0125); }); bins.add('titanium', tube(rail, 0.0018, 80, 6)); }
    // switch plate (black crackle finish + printed / engraved overlay) at the flat part of the bridge
    let iG = 0, bd = 1e9; pp.forEach((p, i) => { const d = Math.abs(p.z + 0.2); if (d < bd) { bd = d; iG = i; } });
    const f = fr[iG];
    // plate frame: x = lateral (n), y = along bridge (t), z = up (b)
    const Xp = f.n.clone().x < 0 ? f.n.clone().negate() : f.n.clone();
    const Zp = f.b.clone().y < 0 ? f.b.clone().negate() : f.b.clone();
    const Yp = new THREE.Vector3().crossVectors(Zp, Xp).normalize();
    const base = f.p.clone().addScaledVector(Zp, 0.0135);
    const pm = basisM(base, Xp, Yp, Zp);
    bins.add('crackle', rbox(0.118, 0.176, 0.006, 0.003), pm.clone().multiply(M(0, 0, 0.003)));
    bins.add('decal', atlasUV(new THREE.PlaneGeometry(0.110, 0.165), AT.gate), pm.clone().multiply(M(0, 0, 0.0062)));
    // three guarded aircraft toggles (R · AUTO · LC): washer, hex nut and bushing, a chrome bat lever thrown fore/aft
    // (AUTO forward = −z, toward the dash) and a wire guard loop standing over each lever across the throw
    const gx = [-0.033, 0, 0.033], up = (m) => m.multiply(M(0, 0, 0, Math.PI / 2)); // cylinder axis y → plate z
    gx.forEach((x, i) => {
      const at = pm.clone().multiply(M(x, -0.012, 0.006));
      bins.add('brushed', new THREE.CylinderGeometry(0.0064, 0.0064, 0.0008, 28), up(at.clone().multiply(M(0, 0, 0.0004))));
      bins.add('polished', new THREE.CylinderGeometry(0.0052, 0.0052, 0.0026, 6), up(at.clone().multiply(M(0, 0, 0.0021))));
      bins.add('polished', new THREE.CylinderGeometry(0.0033, 0.0033, 0.0036, 16), up(at.clone().multiply(M(0, 0, 0.0052))));
      const lev = at.clone().multiply(M(0, 0, 0.0068, i === 1 ? -0.32 : 0.32, 0, 0));
      bins.add('polished', rod(V(0, 0, 0), V(0, 0, 0.0185), 0.0014, 12, 0.0022), lev);
      bins.add('polished', ball(V(0, 0, 0.0188), 0.0025, 14, 10), lev);
      bins.add('polished', tube([V(-0.0112, 0, 0), V(-0.0112, 0, 0.018), V(-0.0085, 0, 0.0285), V(0, 0, 0.0325), V(0.0085, 0, 0.0285), V(0.0112, 0, 0.018), V(0.0112, 0, 0)], 0.0011, 48, 6), at);
      for (const sx of [-0.0112, 0.0112]) bins.add('polished', new THREE.CylinderGeometry(0.0020, 0.0026, 0.0024, 12), up(at.clone().multiply(M(sx, 0, 0.0012))));
    });
    // switch row ahead of the switch plate (lift, hazard, window ×2)
    let iS = 0; bd = 1e9; pp.forEach((p, i) => { const d = Math.abs(p.z + 0.40); if (d < bd) { bd = d; iS = i; } });
    const fs = fr[iS];
    const Zs = fs.b.clone().y < 0 ? fs.b.clone().negate() : fs.b.clone(), Xs = fs.n.clone().x < 0 ? fs.n.clone().negate() : fs.n.clone(), Ys = new THREE.Vector3().crossVectors(Zs, Xs).normalize();
    const sm = basisM(fs.p.clone().addScaledVector(Zs, 0.0135), Xs, Ys, Zs);
    bins.add('gloss', rbox(0.105, 0.03, 0.004, 0.002), sm.clone().multiply(M(0, 0, 0.002)));
    for (let k = 0; k < 4; k++) bins.add(k === 1 ? 'red' : 'satinBlack', rbox(0.016, 0.012, 0.009, 0.003), sm.clone().multiply(M(-0.036 + k * 0.024, 0, 0.007, k === 1 ? 0 : 0.2)));
  }

  // ─────────────────────────────── DOOR INNER TRIMS ───────────────────────────────
  function buildDoorTrim(bins) { // right door (x > 0), closed position, car coordinates
    const belt = mono([[-0.86, 0.80], [-0.20, 0.80], [0.30, 0.83], [0.44, 0.858]]);
    const beltX = mono([[-0.86, 0.72], [-0.20, 0.72], [0.30, 0.71], [0.44, 0.672]]);
    const z0 = -0.835, z1 = 0.415, NZ = 40;
    const rows = [];
    for (let i = 0; i <= NZ; i++) {
      const z = lerp(z0, z1, i / NZ);
      const arm = sstep(-0.62, -0.42, z) * (1 - sstep(0.08, 0.28, z)); // armrest window
      const yb = belt(z), xb = beltX(z) - 0.006;
      const prof = [
        [xb, yb - 0.004], [xb - 0.012, yb - 0.022], [xb - 0.016, yb - 0.06],
        [xb - 0.02, 0.64], [0.70 - 0.035 * arm, 0.60], [0.695 - 0.05 * arm, 0.575], [0.70 - 0.045 * arm, 0.55], [0.715 - 0.02 * arm, 0.52],
        [0.728, 0.46], [0.745, 0.418], [0.772, 0.40], [0.80, 0.33], [0.818, 0.24],
      ];
      rows.push(prof.map(([x, y]) => V(x, y, z)));
    }
    const sd = solidify(rows, 0.012);
    bins.add('carbon', sd.top); bins.add('carbon', sd.bottom); bins.add('carbon', sd.edge);
    // Microsuede armrest pad
    const pad = [];
    for (let i = 0; i <= 20; i++) { const z = lerp(-0.50, 0.14, i / 20); const w = sstep(-0.5, -0.44, z) * (1 - sstep(0.08, 0.14, z)); pad.push([V(0.668 + 0.004 * (1 - w), 0.602, z), V(0.652, 0.598 + 0.004 * w, z), V(0.648, 0.585, z), V(0.652, 0.572, z)]); }
    bins.add('suede', gridGeo(pad));
    // Cuoio pull strap (loop) with brushed end caps
    { // Cuoio leather upper band (belt → 0.70), 1.5 mm proud of the carbon, red stitch lines
      const band = [], NZb = 36;
      const prof = (z) => { const yb = belt(z), xb = beltX(z) - 0.006; return [[xb, yb - 0.004], [xb - 0.012, yb - 0.022], [xb - 0.016, yb - 0.06], [xb - 0.02, 0.64]]; };
      const onProf = (z, y) => { const P = prof(z); for (let k = 0; k < P.length - 1; k++) { const [x0, y0] = P[k], [x1, y1] = P[k + 1]; if (y <= y0 && y >= y1) { const f = (y0 - y) / Math.max(1e-6, y0 - y1); return lerp(x0, x1, f); } } return P[P.length - 1][0]; };
      for (let i = 0; i <= NZb; i++) {
        const z = lerp(-0.80, 0.39, i / NZb), yb = belt(z) - 0.014, row = [];
        for (let j = 0; j <= 8; j++) { const y = lerp(yb, 0.705, j / 8); row.push(V(onProf(z, y) - 0.0016, y, z)); }
        band.push(row);
      }
      bins.add('cuoio', gridGeo(band));
      for (const j of [1, 7]) {
        let acc = 0; const pts = band.map((r) => r[j].clone().add(V(-0.0008, 0, 0)));
        bins.add('stitch', gridGeo(pts.map((p) => [p.clone().add(V(0, -0.0011, 0)), p.clone().add(V(0, 0.0011, 0))]), { uv: (i, jj) => { if (jj === 0 && i > 0) acc += pts[i].distanceTo(pts[i - 1]); return [acc / 0.0055, jj]; } }));
      }
    }
    const strapPts = [V(0.700, 0.652, -0.40), V(0.672, 0.648, -0.335), V(0.655, 0.645, -0.25), V(0.672, 0.648, -0.165), V(0.700, 0.652, -0.10)];
    const sp = new THREE.CatmullRomCurve3(strapPts).getSpacedPoints(30);
    const sfr = framesFrom(sp, () => V(0, 1, 0));
    bins.add('cuoio', sweepGeo(sfr, () => rrect(0.006, 0.026, 0.0025, 2)));
    for (const z of [-0.40, -0.10]) bins.add('brushed', rbox(0.012, 0.034, 0.018, 0.004), M(0.707, 0.655, z));
    // door release lever
    bins.add('brushed', rbox(0.01, 0.018, 0.07, 0.004), M(0.704, 0.70, -0.66, 0, -0.08));
    bins.add('satinBlack', rbox(0.008, 0.032, 0.09, 0.004), M(0.712, 0.70, -0.66));
    // speaker grille
    bins.add('decal', atlasUV(discGeo(0.052, 40), AT.grille), basisM(V(0.742, 0.30, -0.66), V(0, 0, 1), V(0, 1, 0), V(-1, 0, 0)).multiply(M(0, 0, 0.004)));
    // Microsuede lining under the door's roof strip (x 0.36–0.51)
    const rr = [];
    for (let i = 0; i <= 10; i++) { const z = lerp(-0.02, 0.33, i / 10); const row = []; for (let j = 0; j <= 6; j++) { const x = lerp(0.362, 0.505, j / 6); row.push(V(x, roofY(x, z) - 0.018, z)); } rr.push(row); }
    bins.add('suede', gridGeo(rr));
  }

  // ─────────────────────────────── STEERING WHEEL ───────────────────────────────
  // wheel-local frame: X right, Y up (in the wheel plane), Z toward the driver. Scaled by SPEC radius / 0.165.
  function buildWheel(spinBins, rootBins, mats) {
    const half = [[0, 0.1315], [0.055, 0.1315], [0.100, 0.1255], [0.137, 0.103], [0.158, 0.062], [0.1665, 0.0], [0.160, -0.052], [0.141, -0.090], [0.104, -0.114], [0.052, -0.1215], [0, -0.1225]];
    const loop = half.concat(half.slice(1, -1).reverse().map(([x, y]) => [-x, y]));
    const curve = new THREE.CatmullRomCurve3(loop.map(([x, y]) => V(x, y, 0)), true, 'centripetal');
    const NP = 200;
    const pts = curve.getSpacedPoints(NP).slice(0, NP);
    const fr = framesFrom(pts.concat([pts[0]]), () => V(0, 0, 1)).slice(0, NP);
    // fix tangents at the seam
    { const T = pts[1].clone().sub(pts[NP - 1]).normalize(); const n = new THREE.Vector3().crossVectors(V(0, 0, 1), T).normalize(); fr[0] = { p: pts[0], t: T, n, b: V(0, 0, 1) }; }
    const region = (p) => (p.y > 0.06 && Math.abs(p.x) < 0.108 ? 'top' : p.y < -0.08 && Math.abs(p.x) < 0.07 ? 'bot' : 'grip');
    const section = (i) => {
      const p = pts[i], r = region(p);
      const side = 1 - sstep(0.08, 0.14, Math.abs(p.x) < 0.01 ? 0 : Math.abs(p.y)) * 0; void side;
      const grip = r === 'grip' ? 1 + 0.07 * Math.exp(-(((p.y - 0.02) / 0.04) ** 2)) : 1;
      if (r === 'top') return ellipse(0.0135, 0.0205, 22, 2.8);
      return ellipse(0.0152 * grip, 0.0172 * grip, 22, 2.2);
    };
    const g = sweepGeo(fr, section, { wrapI: true, tag: (i) => { const r = region(pts[i]); return r === 'grip' ? 'suede' : 'carbon'; } });
    spinBins.addTagged(g);
    // polished transition rings at the material boundaries
    for (let i = 0; i < NP; i++) {
      const a = region(pts[i]), b = region(pts[(i + 1) % NP]);
      if (a !== b) {
        const f = fr[i], m = basisM(f.p, f.n, f.b, f.t);
        const ring = sweepGeo(framesFrom([V(0, 0, -0.0011), V(0, 0, 0.0011)], () => V(0, 1, 0)), () => ellipse(0.0156, 0.0184, 22, 2.5));
        spinBins.add('titanium', ring, m);
      }
    }
    // tricolore 12 o'clock marker (one of the three on the car)
    {
      const cols = [[0.0, 0.572, 0.275], [1, 1, 1], [0.808, 0.169, 0.216]].map((c) => new THREE.Color().setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace));
      for (let k = 0; k < 3; k++) {
        const x0 = -0.006 + k * 0.004, x1 = x0 + 0.004;
        const rowsT = [];
        for (const x of [x0, x1]) { const row = []; for (let j = 0; j <= 16; j++) { const a = (-25 + (j / 16) * 230) * DEG; const ca = Math.cos(a), sa = Math.sin(a); row.push(V(x, 0.1315 + 0.0143 * Math.sign(sa) * Math.pow(Math.abs(sa), 2 / 2.8), 0.0217 * Math.sign(ca) * Math.pow(Math.abs(ca), 2 / 2.8))); } rowsT.push(row); }
        const gt = gridGeo(rowsT);
        const cc = new Float32Array(gt.attributes.position.count * 3); for (let i = 0; i < cc.length; i += 3) { cc[i] = cols[k].r; cc[i + 1] = cols[k].g; cc[i + 2] = cols[k].b; }
        gt.setAttribute('color', new THREE.BufferAttribute(cc, 3));
        spinBins.add('vc', gt);
      }
    }
    // spoke plate (carbon), hub (microsuede) and details
    const FZ = 0.0122; // spoke-plate front face (wheel-local z)
    const plate = [[0.046, 0.020], [0.10, 0.024], [0.150, 0.023], [0.163, 0.016], [0.163, -0.026], [0.142, -0.034], [0.110, -0.042], [0.103, -0.068], [0.084, -0.088], [0.044, -0.100], [0.030, -0.119],
      [-0.030, -0.119], [-0.044, -0.100], [-0.084, -0.088], [-0.103, -0.068], [-0.110, -0.042], [-0.142, -0.034], [-0.163, -0.026], [-0.163, 0.016], [-0.150, 0.023], [-0.10, 0.024], [-0.046, 0.020]];
    spinBins.add('carbon', extrude(roundedShape(plate, 0.012), 0.016, 0.003, 8), M(0, 0, 0.001));
    // boss / airbag pad: plain carbon cushion (rounded rectangle, flat crown) with a brushed bezel and a thin tricolore band
    {
      const hw = 0.052, hh = 0.041, hy = -0.021;
      const pad = [];
      for (let i = 0; i <= 14; i++) { const f = i / 14, k = Math.sin((f * Math.PI) / 2); pad.push(rrect(hw * 2 * (0.86 + 0.14 * k), hh * 2 * (0.84 + 0.16 * k), 0.022 * (0.75 + 0.25 * k), 14).map(([x, y]) => V(x, y + hy, FZ + 0.020 * Math.cos((f * Math.PI) / 2) + 0.001))); }
      pad.reverse();
      // weave UVs "draped" over the crown edge: the flat crown keeps the planar (x, y) projection that boxUV gives the top cap,
      // and each side column unfolds outward by its true arc length — so the twill runs continuously round the edge
      const nT = pad.length - 1, top = pad[nT], su = UVS.carbon;
      const drape = top.map((pt, j) => {
        const dx = pad[0][j].x - pt.x, dy = pad[0][j].y - pt.y, dl = Math.hypot(dx, dy) || 1;
        const arc = new Array(pad.length).fill(0);
        for (let i = nT - 1; i >= 0; i--) arc[i] = arc[i + 1] + pad[i][j].distanceTo(pad[i + 1][j]);
        return { x: pt.x, y: pt.y, nx: dx / dl, ny: dy / dl, arc };
      });
      const pg = gridGeo(pad, { wrapJ: true, uv: (i, j) => { const d = drape[j]; return [(d.x + d.nx * d.arc[i]) * su, (d.y + d.ny * d.arc[i]) * su]; } });
      pg.userData.keepUV = true;
      spinBins.add('carbon', pg); spinBins.add('carbon', capGeo(pad[0])); spinBins.add('carbon', capGeo(pad[pad.length - 1]));
      const bez = rrect(hw * 2 + 0.006, hh * 2 + 0.006, 0.024, 6), bez2 = rrect(hw * 2 - 0.001, hh * 2 - 0.001, 0.021, 6);
      spinBins.add('titanium', gridGeo([bez.map(([x, y]) => V(x, y + hy, FZ + 0.0035)), bez2.map(([x, y]) => V(x, y + hy, FZ + 0.0035)), bez2.map(([x, y]) => V(x, y + hy, FZ))], { wrapJ: true }));
      spinBins.add('decal', atlasUV(new THREE.PlaneGeometry(0.056, 0.014), AT.boss), M(0, hy + 0.001, FZ + 0.0213));
    }
    // START (upper left spoke): black push button under a hinged red flip guard, shown flipped up (armed)
    const sxy = [-0.116, -0.006];
    spinBins.add('titanium', lathe([[0.0105, 0.0], [0.0142, 0.0], [0.0148, 0.004], [0.0132, 0.0072], [0.0118, 0.0064]], 32), M(sxy[0], sxy[1], FZ, Math.PI / 2));
    spinBins.add('gloss', lathe([[0, 0.0098], [0.0085, 0.0094], [0.0112, 0.0068], [0.0115, 0.0]], 32), M(sxy[0], sxy[1], FZ, Math.PI / 2));
    spinBins.add('decal', atlasUV(discGeo(0.0094, 32), AT.start), M(sxy[0], sxy[1], FZ + 0.0101));
    spinBins.add('glowRed', new THREE.TorusGeometry(0.0145, 0.0007, 6, 40), M(sxy[0], sxy[1], FZ + 0.0062));
    {
      // guard: a red box lid (closed pose: 34 × 33 mm, 12 mm deep, open face down over the button) on a hinge barrel
      // along the top edge of the bezel; the lid is rotated up about the hinge (x axis) by GUARD_OPEN
      const hy = sxy[1] + 0.0172, hz = FZ + 0.0016, GUARD_OPEN = -100 * DEG; // near edge-on from the driver's eye, so it hides little of the cluster
      const lid = basisM(V(sxy[0], hy, hz), V(1, 0, 0), V(0, 1, 0), V(0, 0, 1)).multiply(M(0, 0, 0, GUARD_OPEN));
      const W2 = 0.017, L = 0.033, D = 0.012, T = 0.0014; // half width, length (from the hinge down), depth, wall
      spinBins.add('red', rbox(2 * W2, L, T, 0.0006, 1), lid.clone().multiply(M(0, -L / 2, D - T / 2)));             // top
      for (const sx of [-1, 1]) spinBins.add('red', rbox(T, L, D, 0.0006, 1), lid.clone().multiply(M(sx * (W2 - T / 2), -L / 2, D / 2))); // sides
      spinBins.add('red', rbox(2 * W2, T, D, 0.0006, 1), lid.clone().multiply(M(0, -L + T / 2, D / 2)));             // free end (finger lip)
      spinBins.add('titanium', rod(V(sxy[0] - W2 + 0.002, hy, hz), V(sxy[0] + W2 - 0.002, hy, hz), 0.0019, 12));      // hinge barrel
      for (const sx of [-1, 1]) spinBins.add('titanium', rbox(0.004, 0.005, 0.003, 0.001), M(sxy[0] + sx * (W2 - 0.002), hy - 0.001, FZ + 0.0008)); // hinge blocks
    }
    // capacitive pad (upper right spoke)
    spinBins.add('gloss', rbox(0.040, 0.024, 0.004, 0.0035), M(0.122, -0.008, FZ + 0.0012));
    spinBins.add('decal', atlasUV(new THREE.PlaneGeometry(0.038, 0.019), AT.touch), M(0.122, -0.008, FZ + 0.0033));
    // small round buttons
    for (const [x, y] of [[-0.078, 0.006], [0.078, 0.006], [-0.147, -0.012], [0.153, -0.012]]) {
      spinBins.add('gloss', lathe([[0, 0.004], [0.0066, 0.0036], [0.0076, 0.0015], [0.0076, 0]], 24), M(x, y, FZ, Math.PI / 2));
      spinBins.add('decal', atlasUV(discGeo(0.0064, 20), AT.button), M(x, y, FZ + 0.0041));
    }
    // Selettore (drive mode, lower right) and e-Selettore (hybrid mode, lower left) label discs
    spinBins.add('decal', atlasUV(discGeo(SEL_DISC, 48), AT.sel), M(0.078, -0.062, FZ + 0.0004));
    spinBins.add('decal', atlasUV(discGeo(0.029, 48), AT.esel), M(-0.078, -0.062, FZ + 0.0004));
    // rotating knobs (separate meshes, animated to the selected detent)
    const knob = (r, h, key, lever, line = new THREE.Color(0.95, 0.95, 0.95), lineW = 0.0024) => {
      const b = Bins();
      b.add('polished', lathe([[r * 0.98, 0], [r * 1.06, 0.0015], [r * 1.06, 0.003], [r, 0.0045]], 40), M(0, 0, 0, Math.PI / 2));
      const cap = lathe([[r * 0.98, 0.0045], [r * 0.98, h * 0.8], [r * 0.9, h], [0, h]], 40);
      const cu = cap.attributes.uv; for (let i = 0; i < cu.count; i++) cu.setXY(i, cu.getX(i) * 6, cu.getY(i) * 1.5);
      cap.userData.keepUV = true; // lathe uv (u round, v along the profile): a brushed map reads as a turned, concentric finish
      b.add(key, cap, M(0, 0, 0, Math.PI / 2));
      for (let k = 0; k < 24; k++) b.add(key, new THREE.BoxGeometry(0.0016, 0.0014, h * 0.6), M(0, 0, h * 0.45, 0, 0, (k / 24) * Math.PI * 2).multiply(M(r * 0.99, 0, 0)));
      if (lever) b.add(key, rbox(0.0056, 0.0056, 0.0062, 0.0022), M(0, r + 0.0006, h * 0.5)); // grip nub, ends at the tick ring (clear of the labels)
      b.add('vc', (() => { const gg = new THREE.BoxGeometry(lineW, r * 0.9, 0.0008); gg.translate(0, r * 0.45, h + 0.0004); const c = new Float32Array(gg.attributes.position.count * 3); for (let i = 0; i < c.length; i += 3) line.toArray(c, i); gg.setAttribute('color', new THREE.BufferAttribute(c, 3)); return gg; })());
      const grp = new THREE.Group();
      emit(b, mats, grp);
      return grp;
    };
    // Selettore: machined aluminium cap with a thin Rosso pointer line (e-Selettore: gloss black, white line)
    const sel = knob(SEL_R, 0.012, 'brushed', true, new THREE.Color(0xd40000), 0.0018); sel.position.set(0.078, -0.062, FZ + 0.0004); sel.name = 'FMech.selettore';
    const esel = knob(0.0122, 0.0095, 'gloss', false); esel.position.set(-0.078, -0.062, FZ + 0.0004); esel.name = 'FMech.eSelettore';
    // shift LEDs (instanced, driven per frame) on the carbon top segment's driver face
    const ledGeo = rbox(0.0118, 0.0052, 0.003, 0.0012);
    const leds = new THREE.InstancedMesh(ledGeo, mats.led, 10);
    leds.name = 'mech.shiftLEDs';
    const lx = [-0.078, -0.0615, -0.045, -0.0285, -0.012, 0.012, 0.0285, 0.045, 0.0615, 0.078];
    const dm = new THREE.Object3D();
    for (let i = 0; i < 10; i++) {
      const x = lx[i], y = 0.1315 - 0.2 * (x * x) - 0.006;
      dm.position.set(x, y, 0.0192); dm.rotation.set(-0.35, 0, -Math.atan(0.4 * x) * 0.6); dm.updateMatrix();
      leds.setMatrixAt(i, dm.matrix); leds.setColorAt(i, new THREE.Color(0.02, 0.02, 0.022));
    }
    leds.instanceMatrix.needsUpdate = true; if (leds.instanceColor) leds.instanceColor.needsUpdate = true;
    // dark LED lens strip
    spinBins.add('gloss', rbox(0.184, 0.0098, 0.0036, 0.0016), M(0, 0.1245, 0.0184, -0.35));
    // ── non-rotating: column boss, paddles (separate meshes), paddle housing
    rootBins.add('carbon', rod(V(0, -0.004, -0.004), V(0, -0.004, -0.05), 0.040, 32, 0.042));
    rootBins.add('carbon', rod(V(0, -0.004, -0.05), V(0, -0.004, -0.26), 0.042, 24, 0.034));
    rootBins.add('carbon', rbox(0.11, 0.05, 0.034, 0.012), M(0, -0.004, -0.045));
    const paddle = (s) => {
      const out = [[0.045, 0.010], [0.12, 0.016], [0.165, 0.028], [0.203, 0.058], [0.224, 0.052], [0.229, -0.022], [0.208, -0.064], [0.15, -0.070], [0.09, -0.050], [0.045, -0.032]].map(([x, y]) => [s * x, y]);
      if (s < 0) out.reverse();
      const b = Bins();
      b.add('carbon', extrude(roundedShape(out, 0.016), 0.007, 0.0022, 8), M(0, 0, 0));
      b.add('brushed', rod(V(s * 0.045, -0.02, 0), V(s * 0.045, 0.03, 0), 0.0055, 16));
      const grp = new THREE.Group();
      emit(b, mats, grp);
      const piv = new THREE.Group(); piv.position.set(s * 0.045, 0.004, -0.038);
      grp.position.set(-s * 0.045, -0.004 + 0.004, 0);
      piv.add(grp);
      return piv;
    };
    return { sel, esel, leds, paddleL: paddle(-1), paddleR: paddle(1) };
  }

  // ─────────────────────────────── V12 ENGINE BAY ───────────────────────────────
  const BANK = 32.5 * DEG;
  function buildEngine(eng, bay, crank) {
    // eng: bins for the rocking engine (coords relative to crank); bay: static bins (car coords)
    const cy = crank.y;
    const bankAxes = (s) => ({ b: V(s * Math.sin(BANK), Math.cos(BANK), 0), p: V(s * Math.cos(BANK), -Math.sin(BANK), 0) });
    const zc = (i, s) => 0.90 + i * 0.11 + (s < 0 ? 0.02 : 0) - crank.z; // cylinder z (engine-local)
    const Z0 = 0.78 - crank.z, Z1 = 1.58 - crank.z;
    // crankcase / block: V profile extruded along z
    {
      const P = []; const pc = (a, pp, s) => { const { b, p } = bankAxes(s); return [b.x * a + p.x * pp, b.y * a + p.y * pp]; };
      P.push([0.16, -0.14], [0.22, -0.11], [0.245, -0.03], pc(0.25, 0.115, 1), pc(0.25, -0.02, 1), [0.06, 0.2], [-0.06, 0.2], pc(0.25, -0.02, -1), pc(0.25, 0.115, -1), [-0.245, -0.03], [-0.22, -0.11], [-0.16, -0.14]);
      const sh = roundedShape(P, 0.02);
      const g = extrude(sh, Z1 - Z0, 0.008, 6);
      eng.add('castAlu', g, M(0, 0, (Z0 + Z1) / 2));
      // ribbed sump
      for (let k = 0; k < 7; k++) eng.add('castAlu', rbox(0.34, 0.012, 0.012, 0.004), M(0, -0.135, Z0 + 0.08 + k * 0.11));
      // timing cover (front)
      eng.add('castAlu', rbox(0.40, 0.34, 0.04, 0.03), M(0, 0.05, Z0 - 0.01));
      for (const s of [-1, 1]) eng.add('satinBlack', lathe([[0.0, 0.012], [0.045, 0.012], [0.047, 0.0], [0, 0]], 28), M(s * 0.09, -0.02, Z0 - 0.042, -Math.PI / 2));
      eng.add('satinBlack', lathe([[0.0, 0.012], [0.06, 0.012], [0.062, 0.0], [0, 0]], 32), M(0, -0.08, Z0 - 0.042, -Math.PI / 2));
    }
    const heads = [];
    for (const s of [-1, 1]) {
      const { b, p } = bankAxes(s);
      const zs = zc(0, s) - 0.1, ze = zc(5, s) + 0.1, zm = (zs + ze) / 2, L = ze - zs;
      const basis = (a, pp, z) => V(b.x * a + p.x * pp, b.y * a + p.y * pp, z);
      const bm = (a, pp, z) => basisM(basis(a, pp, z), p.clone(), b.clone(), V(0, 0, 1));
      // cylinder head
      eng.add('castAlu', rbox(0.225, 0.13, L + 0.02, 0.012), bm(0.31, 0, zm));
      // exhaust port bosses on the outer face
      for (let i = 0; i < 6; i++) eng.add('castAlu', rbox(0.02, 0.05, 0.06, 0.008), bm(0.31, 0.118, zc(i, s)));
      // cam cover (red crinkle): crowned section with a coil channel on the inner half, rounded ends
      const secP = [[0.104, 0.0], [0.106, 0.035], [0.1, 0.062], [0.088, 0.073], [0.06, 0.078], [0.022, 0.08], [0.005, 0.08], [-0.012, 0.079], [-0.018, 0.068], [-0.024, 0.063], [-0.066, 0.063], [-0.072, 0.068], [-0.078, 0.075], [-0.092, 0.072], [-0.102, 0.06], [-0.106, 0.035], [-0.104, 0.0]];
      const rows = [], NZc = 40, zc0 = zs + 0.005, zc1 = ze - 0.005, rEnd = 0.05;
      const endK = (z) => { const d = Math.min(z - zc0, zc1 - z); return d >= rEnd ? 1 : Math.sqrt(Math.max(0, 1 - ((rEnd - d) / rEnd) ** 2)); };
      const zlist = []; for (let k = 0; k <= NZc; k++) { const t = k / NZc; const tt = 0.5 - 0.5 * Math.cos(Math.PI * t); zlist.push(lerp(zc0, zc1, tt * 0.3 + t * 0.7)); }
      for (const z of zlist) { const k = Math.max(0.12, endK(z)); rows.push(secP.map(([pp, a]) => basis(0.375 + a * (0.35 + 0.65 * k), pp * (0.5 + 0.5 * k) * (s < 0 ? -1 : 1) * s, z))); }
      bins_add_rows(eng, 'crinkle', rows);
      // polished ribs along the top edges
      for (const pp of [0.094, -0.097]) {
        const rp = []; for (let k = 2; k <= NZc - 2; k++) rp.push(basis(0.375 + 0.0745, pp * s * (s < 0 ? -1 : 1), zlist[k]));
        eng.add('polished', tube(rp, 0.0042, 48, 8));
      }
      // cast "V12 · 6492" lettering + "541 P" plate on the outer crown
      const topN = b.clone(), outDir = p.clone();
      const Xl = V(0, 0, s > 0 ? -1 : 1), Yl = topN.clone().cross(Xl).normalize();
      const lm = basisM(basis(0.4555, 0.042, zm + 0.08), Xl, Yl, topN);
      void outDir;
      eng.add('decal', atlasUV(new THREE.PlaneGeometry(0.34, 0.053), AT.camcast), lm);
      eng.add('decal', atlasUV(new THREE.PlaneGeometry(0.10, 0.025), AT.camplate), basisM(basis(0.4555, 0.042, zc0 + 0.075), Xl, Yl, topN));
      // coil packs in the channel (six per bank) + loom
      const loom = [];
      for (let i = 0; i < 6; i++) {
        const z = zc(i, s);
        eng.add('satinBlack', rbox(0.034, 0.05, 0.036, 0.006), bm(0.375 + 0.063 + 0.02, -0.045 * s * (s < 0 ? -1 : 1), z));
        eng.add('castAlu', rbox(0.02, 0.012, 0.016, 0.003), bm(0.375 + 0.063 + 0.048, -0.045 * s * (s < 0 ? -1 : 1), z + 0.008));
        loom.push(basis(0.375 + 0.063 + 0.052, -0.045 * s * (s < 0 ? -1 : 1) - 0.004, z - 0.012));
      }
      eng.add('rubber', tube(loom, 0.004, 40, 6));
      // oil filler cap on the right cover
      if (s > 0) eng.add('polished', lathe([[0, 0.014], [0.018, 0.014], [0.021, 0.008], [0.021, 0.0]], 28), basisM(basis(0.452, 0.072, zc0 + 0.09), p.clone(), b.clone(), V(0, 0, 1)));
      heads.push({ s, b, p, basis });
    }
    // carbon airbox tray inside the V (no lid) + 12 open velocity stacks
    {
      const yF = 0.70 - cy, zt0 = 0.845 - crank.z, zt1 = 1.535 - crank.z;
      const prof = [[-0.148, 0.038], [-0.14, 0.004], [-0.12, -0.002], [0.12, -0.002], [0.14, 0.004], [0.148, 0.038]];
      const rows = [];
      const NZt = 24;
      for (let k = 0; k <= NZt; k++) {
        const z = lerp(zt0, zt1, k / NZt), e = Math.min(z - zt0, zt1 - z), kk = e >= 0.04 ? 1 : Math.sqrt(Math.max(0, 1 - ((0.04 - e) / 0.04) ** 2));
        rows.push(prof.map(([x, y]) => V(x * (0.35 + 0.65 * kk), yF + y, z)));
      }
      const sd = solidify(rows, 0.004);
      eng.add('carbon', sd.top); eng.add('carbon', sd.bottom); eng.add('carbon', sd.edge);
      // polished lip
      const lip = []; for (let k = 0; k <= 64; k++) { const a = (k / 64) * Math.PI * 2; lip.push(V(0.149 * Math.sign(Math.cos(a)) * Math.pow(Math.abs(Math.cos(a)), 0.25), yF + 0.04, (zt0 + zt1) / 2 + (zt1 - zt0) / 2 * Math.sign(Math.sin(a)) * Math.pow(Math.abs(Math.sin(a)), 0.25))); }
      eng.add('polished', tube(lip.slice(0, 64), 0.0035, 128, 8, true));
      const bodyP = [[0.0236, 0.006], [0.0246, 0.045], [0.0268, 0.092], [0.0298, 0.124]];
      const mouthP = [[0.0298, 0.124], [0.032, 0.134], [0.0352, 0.1425], [0.0374, 0.1478], [0.0372, 0.1502], [0.0352, 0.1512], [0.0322, 0.1482], [0.0285, 0.140], [0.0248, 0.121]];
      const innerP = [[0.0248, 0.121], [0.0232, 0.03], [0.0, 0.03]];
      const flangeP = [[0.0236, 0.006], [0.033, 0.006], [0.0335, 0.002], [0.033, 0.0]];
      for (const s of [-1, 1]) for (let i = 0; i < 6; i++) {
        const m = M(s * 0.055, yF, zc(i, s));
        eng.add('carbon', lathe(bodyP, 32), m.clone());
        eng.add('polished', lathe(mouthP, 40), m.clone());
        eng.add('satinBlack', lathe(innerP, 24), m.clone());
        eng.add('polished', lathe(flangeP, 32), m.clone());
      }
      // fuel rails
      for (const s of [-1, 1]) {
        eng.add('polished', rod(V(s * 0.103, yF + 0.046, zt0 + 0.03), V(s * 0.103, yF + 0.046, zt1 - 0.03), 0.0065, 14));
        for (let i = 0; i < 6; i++) eng.add('satinBlack', rod(V(s * 0.103, yF + 0.046, zc(i, s)), V(s * 0.082, yF + 0.03, zc(i, s)), 0.0042, 8));
      }
    }
    // gallerie ram-feed ducts: tunnel intake → airbox front
    for (const s of [-1, 1]) {
      const path = [V(s * 0.625, 0.832, 0.80), V(s * 0.52, 0.826, 0.792), V(s * 0.36, 0.812, 0.796), V(s * 0.22, 0.772, 0.818), V(s * 0.138, 0.75, 0.856)].map((p) => p.sub(crank));
      const pp = new THREE.CatmullRomCurve3(path, false, 'centripetal').getSpacedPoints(40);
      const fr = framesFrom(pp, () => V(0, 1, 0));
      const g = sweepGeo(fr, (i) => rrect(0.085 - 0.012 * (i / 40), 0.04, 0.015, 4), { caps: false });
      eng.add('carbon', g);
      // mesh screen at the mouth
      const mouth = pp[0];
      for (let k = -3; k <= 3; k++) eng.add('satinBlack', new THREE.BoxGeometry(0.0035, 0.0025, 0.078), M(mouth.x + k * 0.0075 * s, mouth.y + 0.016, mouth.z));
    }
    // Nickel-alloy headers: six-into-one per bank along the outboard sides (x ±0.40–0.50)
    {
      const hdr = [];
      const tint = (t, jitter) => {
        const stops = [[0.0, [0.16, 0.18, 0.40]], [0.10, [0.30, 0.22, 0.45]], [0.2, [0.62, 0.42, 0.18]], [0.34, [0.74, 0.60, 0.36]], [0.55, [0.66, 0.64, 0.60]], [1.0, [0.60, 0.60, 0.60]]];
        let i = 0; while (i < stops.length - 2 && t > stops[i + 1][0]) i++;
        const f = clamp((t - stops[i][0]) / (stops[i + 1][0] - stops[i][0]), 0, 1), a = stops[i][1], b = stops[i + 1][1];
        return [lerp(a[0], b[0], f) * jitter, lerp(a[1], b[1], f) * jitter, lerp(a[2], b[2], f) * jitter];
      };
      const colorize = (g, g0, g1, tOff = 0, tScale = 1) => {
        const uv = g.attributes.uv, n = uv.count, col = new Float32Array(n * 3), gl = new Float32Array(n);
        reseed(n * 13 + Math.round(g0 * 100));
        const jit = 0.9 + 0.2 * rnd();
        const ph = rnd() * 6.28;
        for (let i = 0; i < n; i++) {
          const t = tOff + uv.getX(i) * tScale; const c = tint(t, jit * (0.96 + 0.08 * Math.sin(uv.getY(i) * 12.6 + t * 40))); col[i * 3] = c[0]; col[i * 3 + 1] = c[1]; col[i * 3 + 2] = c[2];
          const u = clamp(uv.getX(i), 0, 1), fall = g1 < g0 ? Math.exp(-3.2 * u) : 1;
          gl[i] = (g0 * fall + (g1 < g0 ? 0 : g1 - g0) * u) * (0.9 + 0.1 * Math.sin(u * 23 + ph + uv.getY(i) * 6.28));
        }
        g.setAttribute('color', new THREE.BufferAttribute(col, 3));
        g.setAttribute('aGlow', new THREE.BufferAttribute(gl, 1));
        return g;
      };
      // lane assignment keeps the bundle tidy: front pipes run outer/low, rear pipes inner/high (no crossings)
      const LANE = [[2, 0], [1, 0], [2, 1], [0, 0], [1, 1], [0, 1]];
      for (const h of heads) {
        const { s, p, basis } = h;
        const coll = V(s * 0.428, 0.416 - cy, 1.665 - crank.z);
        for (let i = 0; i < 6; i++) {
          const z = zc(i, s);
          const port = basis(0.31, 0.128, z);
          const [c, r] = LANE[i];
          const lx = s * (0.386 + 0.042 * c), ly = 0.393 + 0.042 * r - cy;
          const ex = s * (0.428 + (c - 1) * 0.021), ey = 0.416 + (r - 0.5) * 0.024 - cy;
          const pts = [port, port.clone().addScaledVector(p, 0.04), V(lerp(port.x, lx, 0.75), lerp(port.y, ly, 0.8), z + 0.045)];
          const zl = z + 0.11, zEnd = coll.z - 0.16;
          if (zl < zEnd - 0.05) pts.push(V(lx, ly, zl), V(lx, ly, lerp(zl, zEnd, 0.5)), V(lx, ly, zEnd));
          else pts.push(V(lerp(lx, ex, 0.4), lerp(ly, ey, 0.4), Math.min(zl, zEnd + 0.04)));
          pts.push(V(ex, ey, coll.z - 0.05), V(ex, ey, coll.z + 0.02));
          hdr.push(colorize(tube(pts, 0.0195, 96, 10), 1.0, 0.1));
        }
        // collector (merge cone) and the tail pipe to the high exhaust exit
        const c0 = coll.clone().add(V(0, 0, 0.02)), c1 = coll.clone().add(V(-s * 0.02, 0.01, 0.13));
        hdr.push(colorize(rod(c0, c1, 0.064, 24, 0.040, true), 0.16, 0.16, 0.42, 0));
        const ex = (typeof SPEC !== 'undefined' && SPEC.pkg) ? SPEC.pkg : { exhaustY: 0.52, exhaustZ: 2.30 };
        const tip = V(s * 0.13, num(ex.exhaustY, 0.52) - cy, num(ex.exhaustZ, 2.30) - 0.012 - crank.z);
        const pipe = [c1, c1.clone().add(V(-s * 0.03, 0.02, 0.1)), V(s * 0.30, 0.47 - cy, 1.98 - crank.z), V(s * 0.19, 0.515 - cy, 2.17 - crank.z), tip];
        hdr.push(colorize(tube(pipe, 0.038, 48, 16), 0.1, 0.02, 0.5, 0.5));
        hdr.push(colorize(lathe([[0.038, 0], [0.042, 0.002], [0.042, 0.012], [0.038, 0.014]], 24).applyMatrix4(basisM(tip, V(1, 0, 0), V(0, 0, 1), V(0, -1, 0))), 0.0, 0.0, 0.8, 0));
        // flange plates at the ports
        for (let i = 0; i < 6; i++) eng.add('castAlu', rbox(0.006, 0.05, 0.055, 0.004), basisM(basis(0.31, 0.131, zc(i, s)), p.clone(), h.b.clone(), V(0, 0, 1)));
      }
      for (const g of hdr) eng.add('nickelAlloy', g);
    }
    // DCT gearbox behind the engine (bolted to it, rocks with it)
    {
      const st = [[1.575, 0.19, 0.155, 0.32], [1.66, 0.18, 0.152, 0.33], [1.80, 0.162, 0.16, 0.36], [1.93, 0.15, 0.14, 0.36], [2.05, 0.122, 0.105, 0.345], [2.17, 0.098, 0.078, 0.362]];
      const rows = [];
      for (const [z, w, h, yc] of st) { rows.push(ellipse(w, h, 32, 2.6).map(([x, y]) => V(x, yc + y - cy, z - crank.z))); }
      const g = gridGeo(rows, { wrapJ: true });
      eng.add('magnesium', g); eng.add('magnesium', capGeo(rows[rows.length - 1]));
      for (const [z, w, h, yc] of [[1.70, 0.176, 0.156, 0.338], [1.86, 0.158, 0.155, 0.36], [2.0, 0.136, 0.126, 0.35]]) {
        const ring = ellipse(w + 0.006, h + 0.006, 32, 2.6).map(([x, y]) => V(x, yc + y - cy, z - crank.z));
        const ring2 = ellipse(w + 0.006, h + 0.006, 32, 2.6).map(([x, y]) => V(x, yc + y - cy, z - crank.z + 0.012));
        eng.add('magnesium', gridGeo([ring, ring2], { wrapJ: true }));
      }
      eng.add('satinBlack', rbox(0.12, 0.05, 0.14, 0.012), M(0, 0.54 - cy, 1.86 - crank.z)); // e-diff actuator / TCU
    }
    // ── static bay: lining, bulkhead face, subframe trellis, suspension hints, HV/coolant, LED strips
    const z0 = 0.66, z1 = 1.95;
    for (const s of [-1, 1]) {
      bay.add('carbonSatin', rbox(0.012, 0.49, z1 - z0, 0.004), M(s * 0.562, 0.455, (z0 + z1) / 2));
      bay.add('carbonSatin', rbox(0.012, 0.08, 1.52 - z0, 0.004), M(s * 0.562, 0.175, (z0 + 1.52) / 2));
      bay.add('bayLed', new THREE.BoxGeometry(0.005, 0.004, 0.80), M(s * 0.508, 0.791, 1.14));
      bay.add('satinBlack', new THREE.BoxGeometry(0.014, 0.01, 0.84), M(s * 0.514, 0.797, 1.14));
    }
    bay.add('carbonSatin', rbox(1.12, 0.012, 1.44 - z0, 0.004), M(0, 0.124, (z0 + 1.44) / 2));
    bay.add('satinBlack', rbox(1.12, 0.64, 0.01, 0.004), M(0, 0.48, 0.652)); // ceramic-coated bulkhead face
    // inverter (finned) + HV cables + coolant hoses
    bay.add('brushed', rbox(0.34, 0.11, 0.05, 0.008), M(0, 0.30, 0.685));
    for (let k = 0; k < 12; k++) bay.add('brushed', new THREE.BoxGeometry(0.003, 0.03, 0.045), M(-0.15 + k * 0.0273, 0.37, 0.685));
    bay.add('decal', atlasUV(new THREE.PlaneGeometry(0.06, 0.03), AT.hv), M(0.10, 0.30, 0.7105));
    for (const x of [-0.05, 0.05]) bay.add('hv', tube([V(x * 0.5, 0.22, 0.655), V(x * 0.7, 0.22, 0.69), V(x, 0.25, 0.70), V(x * 1.4, 0.27, 0.705)], 0.0095, 24, 8));
    for (const s of [-1, 1]) bay.add('hose', tube([V(s * 0.17, 0.31, 0.71), V(s * 0.24, 0.30, 0.74), V(s * 0.30, 0.25, 0.80), V(s * 0.36, 0.22, 0.95), V(s * 0.40, 0.21, 1.2)], 0.012, 40, 10));
    bay.add('brushed', rbox(0.46, 0.07, 0.10, 0.008), M(0, 0.172, 0.715));
    for (let k = 0; k < 16; k++) bay.add('brushed', new THREE.BoxGeometry(0.0025, 0.022, 0.09), M(-0.21 + k * 0.028, 0.216, 0.715));
    bay.add('decal', atlasUV(new THREE.PlaneGeometry(0.05, 0.025), AT.hv), M(-0.15, 0.18, 0.7655));
    for (const s of [-1, 1]) bay.add('hose', tube([V(s * 0.20, 0.19, 0.765), V(s * 0.21, 0.23, 0.75), V(s * 0.19, 0.28, 0.72), V(s * 0.17, 0.31, 0.71)], 0.009, 24, 8));
    // subframe trellis (satin titanium, 30 mm tubes) framing the engine — spaceframe nod
    const T = [];
    for (const s of [-1, 1]) {
      const up = [V(s * 0.53, 0.765, 0.68), V(s * 0.53, 0.765, 1.10), V(s * 0.515, 0.745, 1.60), V(s * 0.44, 0.70, 2.02)];
      const lo = [V(s * 0.515, 0.225, 0.68), V(s * 0.515, 0.225, 1.10), V(s * 0.515, 0.225, 1.60), V(s * 0.42, 0.262, 2.06)];
      for (let k = 0; k < 3; k++) { T.push([up[k], up[k + 1]], [lo[k], lo[k + 1]], [lo[k], up[k + 1]]); }
      for (let k = 0; k < 4; k++) T.push([lo[k], up[k]]);
      for (const p of up.concat(lo)) bay.add('castAlu', ball(p, 0.021, 14, 10));
      // pushrod → rocker → horizontal damper (rear suspension hint)
      const rk = V(s * 0.445, 0.735, 1.37);
      bay.add('titanium', rod(V(s * 0.70, 0.21, 1.36), rk, 0.0105, 10));
      bay.add('castAlu', extrude(roundedShape([[0, 0.03], [0.05, -0.02], [-0.03, -0.03]], 0.01), 0.018, 0.003), basisM(rk, V(0, 0, 1), V(0, 1, 0), V(1, 0, 0)));
      const d0 = V(s * 0.44, 0.752, 1.34), d1 = V(s * 0.44, 0.752, 1.06);
      bay.add('satinBlack', rod(d0, d0.clone().lerp(d1, 0.55), 0.021, 18));
      bay.add('polished', rod(d0.clone().lerp(d1, 0.55), d1, 0.008, 12));
      const helix = []; for (let k = 0; k <= 160; k++) { const t = k / 160, a = t * Math.PI * 2 * 7; const pz = lerp(1.30, 1.10, t); helix.push(V(s * 0.44 + 0.03 * Math.cos(a), 0.752 + 0.03 * Math.sin(a), pz)); }
      bay.add('satinBlack', tube(helix, 0.0048, 320, 6));
      bay.add('castAlu', lathe([[0.042, 0], [0.044, 0.006], [0.0, 0.006]], 24), basisM(V(s * 0.44, 0.752, 1.30), V(1, 0, 0), V(0, 0, -1), V(0, 1, 0)));
      bay.add('castAlu', lathe([[0.042, 0], [0.044, 0.006], [0.0, 0.006]], 24), basisM(V(s * 0.44, 0.752, 1.10), V(1, 0, 0), V(0, 0, 1), V(0, -1, 0)));
      // engine mounts
      for (const z of [0.95, 1.40]) bay.add('rubber', rod(V(s * 0.25, 0.26, z), V(s * 0.505, 0.235, z), 0.018, 12));
    }
    T.push([V(-0.44, 0.70, 2.02), V(0.44, 0.70, 2.02)], [V(-0.42, 0.262, 2.06), V(0.42, 0.262, 2.06)], [V(-0.30, 0.70, 2.025), V(-0.30, 0.262, 2.058)], [V(0.30, 0.70, 2.025), V(0.30, 0.262, 2.058)]);
    for (const [a, b] of T) bay.add('titanium', rod(a, b, 0.015, 14));
  }
  // helper used by the cam-cover loft (keeps the builder readable)
  function bins_add_rows(b, key, rows) {
    b.add(key, gridGeo(rows));
    b.add(key, capGeo(rows[0])); b.add(key, capGeo(rows[rows.length - 1]));
  }

  // ─────────────────────────────── factory ───────────────────────────────
  function createMech({ renderer } = {}) {
    const S = typeof SPEC !== 'undefined' ? SPEC : {};
    const P = S.pkg || {};
    const D = P.driver || {};
    const eyeS = D.eye || { x: -0.345, y: 0.84, z: 0.34 };
    const hpS = D.hPoint || { x: -0.345, y: 0.26, z: 0.06 };
    const swS = D.steeringWheel || { x: -0.345, y: 0.64, z: -0.30, tiltDeg: 22, radius: 0.165 };
    const pasX = num(P.passengerX, 0.345);
    const eng = S.engine || {};
    const REDLINE = num(eng.redlineRpm, 9500), LIMITER = num(eng.limiterRpm, 9600), IDLE = num(eng.idleRpm, 1000);
    const DRIVEL = S.driveModes || ['WET', 'SPORT', 'RACE', 'CT OFF', 'ESC OFF'];
    const HYBRIDL = S.hybridModes || ['eDRIVE', 'HYBRID', 'PERFORMANCE', 'QUALIFY'];

    const group = new THREE.Group(); group.name = 'FMech';
    const T = makeTextures(renderer);
    const atlas = makeAtlas(T.aniso);
    const cluster = makeCluster();
    const copilot = makeCopilot();
    const heatU = { value: 0 };
    const mats = makeMaterials(T, atlas, cluster, copilot, heatU);

    const eye = { x: num(eyeS.x, -0.345), y: num(eyeS.y, 0.84), z: num(eyeS.z, 0.34) };
    const pasEye = { x: pasX, y: eye.y, z: eye.z };

    // static cockpit + bay
    const stat = Bins();
    buildTub(stat);
    buildDash(stat, eye, pasEye);
    buildConsole(stat);
    const seatD = buildSeat(stat, num(hpS.x, -0.345), hpS, true);
    buildSeat(stat, pasX, { x: pasX, y: hpS.y, z: hpS.z }, true);
    void seatD;

    // engine (rocks on its mounts about the crank axis)
    const crank = V(0, 0.30, 1.18);
    const engine = new THREE.Group(); engine.name = 'FMech.engine'; engine.position.copy(crank);
    const engB = Bins();
    buildEngine(engB, stat, crank);
    emit(engB, mats, engine);
    group.add(engine);
    emit(stat, mats, group);

    // doors (inner trims hinge with the butterfly doors, DESIGN §2.9)
    const doorR = new THREE.Group(), doorL = new THREE.Group();
    const hinge = P.doorHinge || { z: -0.88, y: 0.98 };
    const H = { x: 0.72, y: num(hinge.y, 0.98), z: num(hinge.z, -0.88) };
    {
      const b = Bins(); buildDoorTrim(b);
      const inner = new THREE.Group(); emit(b, mats, inner); inner.position.set(-H.x, -H.y, -H.z);
      doorR.position.set(H.x, H.y, H.z); doorR.add(inner); doorR.name = 'FMech.doorR';
      const bl = Bins(); buildDoorTrim(bl);
      for (const list of bl.map.values()) for (const g of list) mirrorX(g);
      const innerL = new THREE.Group(); emit(bl, mats, innerL); innerL.position.set(H.x, -H.y, -H.z);
      doorL.position.set(-H.x, H.y, H.z); doorL.add(innerL); doorL.name = 'FMech.doorL';
      group.add(doorR, doorL);
    }
    const kR = V(-0.26, 0.42, 0.87).normalize(), kL = V(0.26, 0.42, 0.87).normalize();

    // steering wheel
    const wheelRoot = new THREE.Group(); wheelRoot.name = 'FMech.steeringWheel';
    const wheelSpin = new THREE.Group(); wheelSpin.name = 'FMech.wheelSpin';
    const scale = num(swS.radius, 0.165) / 0.165;
    wheelRoot.position.set(num(swS.x, -0.345), num(swS.y, 0.64), num(swS.z, -0.30));
    wheelRoot.rotation.x = -num(swS.tiltDeg, 22) * DEG;
    wheelRoot.scale.setScalar(scale);
    const spinB = Bins(), rootB = Bins();
    const W = buildWheel(spinB, rootB, mats);
    emit(spinB, mats, wheelSpin);
    emit(rootB, mats, wheelRoot);
    wheelSpin.add(W.sel, W.esel, W.leds);
    wheelRoot.add(wheelSpin, W.paddleL, W.paddleR);
    group.add(wheelRoot);

    // bay lights (warm 3000 K wash from the strips under the buttress edges). They cast no shadows, so every surface in
    // reach is lit, body skin and engine glass included. Downward cones from just under the glass reach only the engine:
    // nothing above the lights (glass, deck skin, buttresses) is inside a cone, and the 0.85 m range ends short of the
    // Kamm tail (z ≈ 2.3) and the road.
    const bayLights = [];
    for (const s of [-1, 1]) {
      const l = new THREE.SpotLight(0xffb36b, 0, 0.85, 80 * DEG, 0.3, 2);
      l.position.set(s * 0.22, 0.90, 1.10); l.target.position.set(s * 0.22, 0, 1.10); l.castShadow = false; l.name = 'FMech.bayLight';
      group.add(l, l.target); bayLights.push(l);
    }

    group.traverse((o) => { if (o.isMesh) o.frustumCulled = true; });

    // ── runtime state
    const st = {
      t: 0, steer: 0, steerSet: false, heat: 0, heatSet: false, bay: 0, doors: 0, power: 1,
      driveIdx: 2, driveAng: 0, hybridIdx: 1, hybridAng: 0, padL: 0, padR: 0, drawAcc: 1, cpAcc: 1,
      rpmPrev: 0, roll: 0, rollV: 0, selfTest: -1, lastState: null,
    };
    const ledColor = new THREE.Color();
    const idxOf = (list, v, d) => { const i = list.indexOf(v); return i >= 0 ? i : d; };

    // display visibility, recorded by the panels' own draws (frustum-culled; mech meshes cast no shadows). Several passes
    // in one frame keep the nearest camera. The distance is scaled to a 40° lens, so a long lens on the cabin counts as near.
    const dispVis = { cl: { seen: -1e9, dist: 1e9 }, cp: { seen: -1e9, dist: 1e9 } };
    const _dp = V(0, 0, 0), _cp = V(0, 0, 0), TAN20 = Math.tan(20 * DEG);
    for (const [name, v] of [['mech.display', dispVis.cl], ['mech.display2', dispVis.cp]]) {
      const mesh = group.getObjectByName(name);
      if (!mesh) continue;
      if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
      const c = mesh.geometry.boundingSphere.center.clone();
      mesh.onBeforeRender = (r, sc, cam) => {
        let d = _dp.copy(c).applyMatrix4(mesh.matrixWorld).distanceTo(_cp.setFromMatrixPosition(cam.matrixWorld));
        if (cam.isPerspectiveCamera) d *= Math.tan(cam.fov * DEG / 2) / (TAN20 * (cam.zoom || 1));
        v.dist = v.seen === st.t ? Math.min(v.dist, d) : d; v.seen = st.t;
      };
    }
    function dispDue(v, acc, hz, disc, ds) {
      const seen = st.t - v.seen <= 0.3;
      if (seen && v.dist < 2.5) return acc >= 1 / hz;
      if (seen && v.dist < 8) return acc >= 0.5;
      return disc !== ds.disc && acc >= 0.5;
    }

    const STEER_LOCK = 430 * DEG; // steering-wheel lock: 32° standstill road-wheel lock × 13:1 ratio ≈ 416°
    function setSteer(rad) {
      st.steerSet = true;
      st.steer = clamp(num(rad, 0), -STEER_LOCK, STEER_LOCK);
      wheelSpin.rotation.z = st.steer;
    }
    function setEngineHeat(v) { st.heatSet = true; st.heat = clamp(num(v, 0), 0, 1); heatU.value = st.heat; }
    function setBayLight(v) {
      st.bay = clamp(num(v, 0), 0, 1);
      const k = st.bay;
      mats.bayLed.color.setRGB(1.0 * 2.2 * k, 0.70 * 2.2 * k, 0.42 * 2.2 * k);
      for (const l of bayLights) l.intensity = 2.0 * k;
    }
    function setDoors(v) {
      st.doors = clamp(num(v, 0), 0, 1);
      const th = st.doors * 75 * DEG;
      doorR.quaternion.setFromAxisAngle(kR, th);
      doorL.quaternion.setFromAxisAngle(kL, -th);
    }
    function setDisplayPower(v) { st.power = clamp(num(v, 1), 0, 1); }
    function selfTest() { st.selfTest = 0; }

    function update(dt, s) {
      dt = clamp(num(dt, 1 / 60), 0, 0.1);
      st.t += dt;
      const t = st.t;
      const has = !!s;
      const rpm = has ? clamp(num(s.rpm, 0), 0, 20000) : 0;
      const running = rpm > 50;
      // tach self-test sweep 0 → redline → 0 over 1.0 s (engine-start ritual)
      let sweep = -1;
      if (st.selfTest >= 0) { st.selfTest += dt; const x = st.selfTest / 1.0; if (x >= 1) st.selfTest = -1; else sweep = REDLINE * Math.sin(Math.PI * x); }
      const target = clamp(sweep >= 0 ? sweep : rpm, 0, 11000);
      // needle: spring-damped (ζ ≈ 0.667 → ~6 % overshoot)
      const w = 26, z = 0.667;
      let n = Math.max(1, Math.ceil(dt / (1 / 240)));
      const h = dt / n;
      const C = cluster.st;
      while (n--) { const a = w * w * (target - C.needle) - 2 * z * w * C.nv; C.nv += a * h; C.needle += C.nv * h; }
      C.needle = clamp(C.needle, -200, 10400); C.nv = clamp(C.nv, -80000, 80000);
      // steering from physics when the host does not drive it explicitly
      if (!st.steerSet && has && isFinite(s.steerAngleDeg)) wheelSpin.rotation.z = clamp(num(s.steerAngleDeg, 0) * DEG * 13, -STEER_LOCK, STEER_LOCK);
      // shift LEDs
      const limiter = has && (!!s.limiter || rpm >= LIMITER - 5);
      const launch = has && !!s.launchActive;
      const ledRpm = sweep >= 0 ? sweep : rpm;
      for (let i = 0; i < 10; i++) {
        const c = (running || sweep >= 0) && st.power > 0.5 ? ledState(i, ledRpm, t, limiter && sweep < 0, launch && sweep < 0, REDLINE) : null;
        if (c) ledColor.setRGB(c[0], c[1], c[2]); else ledColor.setRGB(0.018, 0.018, 0.02);
        W.leds.setColorAt(i, ledColor);
      }
      if (W.leds.instanceColor) W.leds.instanceColor.needsUpdate = true;
      // Selettore (drive mode) / e-Selettore (hybrid mode) knobs → detents (critically damped)
      if (has) { st.driveIdx = idxOf(DRIVEL, s.driveMode, st.driveIdx); st.hybridIdx = idxOf(HYBRIDL, s.hybridMode, st.hybridIdx); }
      const driveT = -(SEL_ANG[st.driveIdx] || 0) * DEG, hybridT = -(ESEL_ANG[st.hybridIdx] || 0) * DEG;
      st.driveAng += (driveT - st.driveAng) * (1 - Math.exp(-dt * 18));
      st.hybridAng += (hybridT - st.hybridAng) * (1 - Math.exp(-dt * 18));
      W.sel.rotation.z = st.driveAng; W.esel.rotation.z = st.hybridAng;
      // paddles flick on shift events
      if (has && s.shiftEvent > 0) st.padR = 1; if (has && s.shiftEvent < 0) st.padL = 1;
      st.padR = Math.max(0, st.padR - dt * 7); st.padL = Math.max(0, st.padL - dt * 7);
      W.paddleR.rotation.y = -4 * DEG * Math.sin(Math.PI * st.padR);
      W.paddleL.rotation.y = 4 * DEG * Math.sin(Math.PI * st.padL);
      // engine life: torque-reaction roll on revs + idle shake that smooths with rpm
      const drpm = dt > 0 ? (rpm - st.rpmPrev) / dt : 0; st.rpmPrev = rpm;
      const thr = has ? num(s.throttle, 0) : 0;
      const tq = has ? num(s.engineTorque, 0) : 0;
      const rollT = running ? clamp(-(tq / 725) * 0.35 * DEG - clamp(drpm / 30000, -1, 1) * 0.25 * DEG - thr * 0.05 * DEG, -0.6 * DEG, 0.6 * DEG) : 0;
      st.rollV += ((rollT - st.roll) * 220 - st.rollV * 18) * dt; st.roll += st.rollV * dt;
      const shake = running ? 0.0016 * (1 - sstep(IDLE, IDLE * 3, rpm)) + 0.0002 : 0;
      engine.rotation.z = st.roll + (running ? shake * 0.35 * Math.sin(t * 71.0) : 0);
      engine.position.y = crank.y + (running ? shake * Math.sin(t * 57.3 + 1.3) * 0.6 : 0);
      engine.position.x = running ? shake * 0.4 * Math.sin(t * 43.1) : 0;
      // exhaust heat (auto model unless the host drives it): sustained revs above 8,000 → glow
      if (!st.heatSet) {
        const hot = running && rpm > 8000 ? 1 : 0;
        st.heat += hot ? (1 - st.heat) * (1 - Math.exp(-dt / 5)) : -st.heat * (1 - Math.exp(-dt / 25));
        heatU.value = st.heat;
      }
      // displays: each canvas redraw + GPU re-upload costs several ms of GPU time, so it happens only when
      // a camera sees the panel and what it shows has changed: ≤ 30 Hz (co-pilota 15 Hz) up close, ≤ 2 Hz at 2.5–8 m,
      // otherwise only after a discrete change (power, gear, modes, gearbox, launch/limiter) so a cut to the cabin is right.
      st.drawAcc += dt; st.cpAcc += dt;
      const gear = has ? num(s.gear, 0) : 0;
      const gearTxt = gear < 0 ? 'R' : gear === 0 ? 'N' : String(gear);
      const trans = has && s.transmission === 'manual' ? 'MAN' : 'AUTO';
      const lim = limiter && sweep < 0, lau = launch && sweep < 0;
      const disc = Math.round(st.power * 100) + gearTxt + '|' + st.driveIdx + st.hybridIdx + trans + (lim ? 1 : 0) + (lau ? 1 : 0);
      const dueC = dispDue(dispVis.cl, st.drawAcc, 30, disc, cluster.st), dueP = dispDue(dispVis.cp, st.cpAcc, 15, disc, copilot.st);
      if (dueC || dueP) {
        const o = {
          power: st.power, rpm: sweep >= 0 ? sweep : rpm, redline: REDLINE,
          limiter: lim, launch: lau, gearTxt, trans,
          speed: has ? Math.abs(num(s.speedKmh, 0)) : 0,
          hybrid: HYL[HYBRIDL[st.hybridIdx]] || HYBRIDL[st.hybridIdx] || 'IBRIDO', hybridIdx: st.hybridIdx,
          battery: has ? clamp(num(s.battery, 0.8), 0, 1) : 0.8,
          motorKw: has ? num(s.motorPowerKw, 0) : 0,
          drive: DRIVEL[st.driveIdx] || 'SPORT',
          aero: has && s.aero && s.aero.mode ? String(s.aero.mode) : 'LD',
          gLat: has ? num(s.gLat, 0) : 0, gLong: has ? num(s.gLong, 0) : 0,
          tyres: [0, 1, 2, 3].map((i) => (has && s.wheels && s.wheels[i] ? num(s.wheels[i].tireTemp, 25) : 25)),
          tc: has && !!s.tcActive, abs: has && !!s.absActive, esc: has && !!s.escActive,
        };
        if (dueC) {
          st.drawAcc = 0; cluster.st.disc = disc;
          const k = clusterKey(o, t, C.needle);
          if (k !== cluster.st.key) { cluster.st.key = k; drawCluster(cluster, s, t, o); cluster.tex.needsUpdate = true; }
        }
        if (dueP) {
          st.cpAcc = 0; copilot.st.disc = disc;
          const k = copilotKey(o);
          if (k !== copilot.st.key) { copilot.st.key = k; drawCopilot(copilot, o, t); copilot.tex.needsUpdate = true; }
        }
      }
    }

    // redraw static layers once web fonts arrive (Archivo / IBM Plex Mono are loaded by the UI)
    let fontTimer = 0, fontRedraws = 0, disposed = false;
    const refreshFonts = () => {
      if (disposed || fontRedraws >= 4) return;
      clearTimeout(fontTimer);
      fontTimer = setTimeout(() => { if (disposed) return; fontRedraws++; try { cluster.drawStatic(); atlas.draw(); cluster.st.key = cluster.st.disc = copilot.st.key = copilot.st.disc = null; st.drawAcc = st.cpAcc = 1; } catch (e) { /* ignore */ } }, 250);
    };
    try {
      if (document.fonts && document.fonts.addEventListener) {
        document.fonts.addEventListener('loadingdone', refreshFonts);
        if (document.fonts.ready) document.fonts.ready.then(refreshFonts).catch(() => {});
      }
    } catch (e) { /* no FontFaceSet */ }

    // prime displays
    update(1 / 30, null);
    setDoors(0); setBayLight(0);

    const driverEye = V(eye.x, eye.y, eye.z);
    function stats() {
      let tris = 0, calls = 0;
      group.traverse((o) => { if (o.isMesh && o.geometry) { const g = o.geometry; const n = g.index ? g.index.count / 3 : g.attributes.position.count / 3; tris += o.isInstancedMesh ? n * o.count : n; calls++; } });
      return { triangles: Math.round(tris), drawCalls: calls };
    }
    function dispose() {
      disposed = true; clearTimeout(fontTimer);
      try { document.fonts && document.fonts.removeEventListener && document.fonts.removeEventListener('loadingdone', refreshFonts); } catch (e) { /* ignore */ }
      const texs = new Set();
      group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
      for (const m of Object.values(mats)) { for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'anisotropyMap']) if (m[k]) texs.add(m[k]); m.dispose(); }
      for (const t of texs) t.dispose();
      if (group.parent) group.parent.remove(group);
    }
    return {
      group, driverEye, update, setSteer, setEngineHeat, setBayLight, setDoors, setDisplayPower, selfTest, wake: selfTest, stats, dispose,
      materials: mats, textures: T,
      parts: { engine, wheelRoot, wheelSpin, doorL, doorR, leds: W.leds, selector: W.sel, eSelector: W.esel, paddleL: W.paddleL, paddleR: W.paddleR, bayLights },
      canvases: { cluster: cluster.canvas, copilot: copilot.canvas, atlas: atlas.map.image },
    };
  }

  return { createMech };
})();