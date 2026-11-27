import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { SPEC } from '../spec.js';

// ════════════════════════════════ galleria.js (FGalleria) ════════════════════════════════

// FGalleria — "Galleria del Vento": a full-scale closed-return wind-tunnel test section with live aero visualisation.
//
// Scene: hexagonal test section (grey acoustic panels, continuous LED strips, structural frames), 5-belt rolling road
// (centre belt + 4 wheel-drive units) on a 6-component-balance turntable, boundary-layer suction slot, a smoke rake of
// 98 nozzles, backlit honeycomb flow-straightener upstream, collector + 11-blade fan downstream, control-room window.
//
// Aerodynamics (all derived at runtime from WHATEVER car group is mounted):
//   1. Proxy: the car's triangles are rasterised (in JS) in 3 orthographic projections, nearest surface from both sides =
//      6 depth views; the intersection of the six depth-carved half-spaces (a "depth hull") gives a 5 cm occupancy grid
//      + exact signed-distance field (EDT).
//   2. Mean flow: incompressible potential flow (Laplace, Neumann on the body / tunnel walls / moving ground, Dirichlet
//      freestream at inlet & outlet) solved by coarse-to-fine SOR on a 10 cm grid, time-sliced over frames.
//   3. Lift: U-vortex lattice (bound + trailing legs) for the rear wing (circulation Γ = clA_wing·U / 2b from SPEC.aero + wingDeg) and the
//      underbody/diffuser — Biot–Savart with Vatistas-style core regularisation. Inverted wings give downwash ahead and
//      UPWASH behind (the rooster tail), with tip vortices rolling up inboard-up/outboard-down.
//   4. Separation: base footprint = rear-facing, near-vertical closing faces; wake = velocity deficit with a short
//      recirculation bubble, base pressure Cp≈-0.3, and Kraichnan synthetic turbulence (divergence-free Fourier modes with
//      a Kolmogorov k^-5/3 spectrum) convected with the flow (Taylor's frozen-turbulence hypothesis).
//   5. Near wall: no-penetration projection + 1/7-power-law turbulent boundary layer growing from the nose.
//   Smoke = streaklines (each nozzle's particles joined in release order), rendered as screen-aligned ribbons whose
//   brightness is conserved under stretching (smoke dilutes in the wake), coloured by Cp = 1 - |v|²/U² (Bernoulli).
//   Pressure mode = "pressure-sensitive paint": the car's meshes cloned with a Cp shader sampling the solved 3D Cp
//   texture (plus a local normal·flow term), isobars every ΔCp 0.1, and ground-plane Cp on the rolling road.
//
// Visual time: the tunnel is shown through a "high-speed camera" — all motion (smoke, belt, fan) runs at
// TIME_SCALE × real time so filaments stay readable; forces/metrics are real-time SI values.
export const FGalleria = (() => {
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  // a real surface of the car for aero purposes: lit PBR materials count even when transparent (canopy / engine glass
  // are solid to the air); unlit transparent or additive materials are effects (light cones, haze, glows)
  const isSurfaceMaterial = (m) => {
    if (m.blending === THREE.AdditiveBlending) return false;
    const pbr = m.isMeshStandardMaterial || m.isMeshPhysicalMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial;
    if (m.transparent && m.depthWrite === false && !pbr) return false;
    if (m.transparent && m.opacity < 0.02) return false;
    return true;
  };
  const visibleIn = (o, root) => { for (let p = o; p; p = p.parent) { if (!p.visible) return false; if (p === root) return true; } return true; };
  const rng = (seed) => { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

  const TIME_SCALE = 0.11;          // visual slow-motion factor (smoke / belt / fan)
  // test section: vertical walls to yw, then a shallow barrel vault (a curved, vaulted roof over the test hall)
  const TUN = { hw: 7.0, H: 7.6, yw: 5.4, zUp: -18.0, zDn: 20.0 };
  const VAULT = (() => { const s = TUN.H - TUN.yw, R = (TUN.hw * TUN.hw + s * s) / (2 * s); return { R, yc: TUN.H - R, phi0: Math.asin(TUN.hw / R) }; })();
  const vaultY = (x) => VAULT.yc + Math.sqrt(Math.max(0, VAULT.R * VAULT.R - x * x));
  function vaultPts(n) { const out = []; for (let i = 0; i <= n; i++) { const f = VAULT.phi0 * (1 - 2 * i / n); out.push([VAULT.R * Math.sin(f), VAULT.yc + VAULT.R * Math.cos(f)]); } out[0] = [TUN.hw, TUN.yw]; out[n] = [-TUN.hw, TUN.yw]; return out; }
  // vault shell as one smooth strip (radial normals, UV v = arc length) facing the inside
  function vaultGeo(n, z0, z1, su, sv) {
    const P = vaultPts(n), pos = [], nor = [], uv = [], idx = []; let acc = 0;
    for (let i = 0; i <= n; i++) {
      if (i) acc += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
      const nx = -P[i][0] / VAULT.R, ny = -(P[i][1] - VAULT.yc) / VAULT.R;
      for (const z of [z0, z1]) { pos.push(P[i][0], P[i][1], z); nor.push(nx, ny, 0); uv.push(z / su, acc / sv); }
    }
    for (let i = 0; i < n; i++) { const a = i * 2, b = a + 1, c = a + 2, d = a + 3; idx.push(a, c, b, b, c, d); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
    // make sure the faces look inward (towards the tunnel axis)
    const pa = new THREE.Vector3(...pos.slice(0, 3)), pb = new THREE.Vector3(...pos.slice(3, 6)), pc = new THREE.Vector3(...pos.slice(6, 9));
    const fn = new THREE.Vector3().subVectors(pc, pa).cross(new THREE.Vector3().subVectors(pb, pa));
    if (fn.x * nor[0] + fn.y * nor[1] < 0) { for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; } g.setIndex(idx); }
    return g;
  }
  const RAKE_Z = -4.55;
  // smoke-rake columns (x, m): the centreline plane plus three lateral planes each side — the vertical feed tubes of
  // the rake sit exactly on these so every brass nozzle is carried by a tube
  const RAKE_COLS = [-1.3, -0.64, -0.32, 0, 0.32, 0.64, 1.3];
  const RAKE_PYLON = 1.46;
  const CP_MIN = -1.5, CP_MAX = 1.0;

  // ── rear-wing finder (car frame, so yaw / deploy / angle never matter) ──
  // the wing = aero-relevant mesh(es) that are thin, wide (span), short (chord) and sit high over the rear half.
  // A mesh named like a wing ("wing", "ala", "spoiler", "flap") is preferred; otherwise geometry decides.
  const _wb = new THREE.Box3(), _wm = new THREE.Matrix4(), _wi = new THREE.Matrix4();
  const WING_NAME_RE = /wing|ala\b|alettone|spoiler|flap/i;
  function findWingMeshes(car, include) {
    if (!car) return null;
    car.updateWorldMatrix(true, true);
    _wi.copy(car.matrixWorld).invert();
    const cand = [];
    car.traverse((o) => {
      if (!o.isMesh || o.isInstancedMesh || !o.geometry || !include(o)) return;
      for (let p = o; p && p !== car; p = p.parent) if (!p.visible) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      _wm.multiplyMatrices(_wi, o.matrixWorld); _wb.copy(o.geometry.boundingBox).applyMatrix4(_wm);
      const sx = _wb.max.x - _wb.min.x, sy = _wb.max.y - _wb.min.y, sz = _wb.max.z - _wb.min.z;
      const cx = (_wb.min.x + _wb.max.x) / 2, cy = (_wb.min.y + _wb.max.y) / 2, cz = (_wb.min.z + _wb.max.z) / 2;
      const named = WING_NAME_RE.test(o.name || '') || WING_NAME_RE.test((o.parent && o.parent.name) || '');
      const shapeOk = sx >= 0.7 && sx <= 2.3 && sy <= Math.min(0.45, 0.4 * sx) && sz >= 0.06 && sz <= 0.75 && Math.abs(cx) < 0.3;
      const placeOk = cy >= 0.72 && cz >= 0.5;
      if (shapeOk && placeOk) cand.push({ o, box: _wb.clone(), score: sx * sz * (named ? 10 : 1) });
    });
    if (!cand.length) return null;
    cand.sort((p, q) => q.score - p.score);
    const best = cand[0].box, box = best.clone(), meshes = [cand[0].o];
    const by = (best.min.y + best.max.y) / 2;
    for (let i = 1; i < cand.length; i++) {
      const b = cand[i].box;
      if (b.min.z < best.max.z + 0.1 && b.max.z > best.min.z - 0.1 && Math.abs((b.min.y + b.max.y) / 2 - by) < 0.25) { box.union(b); meshes.push(cand[i].o); }
    }
    return { meshes, box };
  }

  // ════════════════════════════════════════ aero numbers (SPEC.aero) ════════════════════════════════════════
  function aeroModes() {
    const A = (typeof SPEC !== 'undefined' && SPEC.aero) || {};
    const M = A.modes || {};
    const g = (m, k, d) => num(m && m[k], d);
    const LD = { cd: g(M.LD, 'cd', 0.33), clA: g(M.LD, 'clA', 1.55), wingDeg: g(M.LD, 'wingDeg', 0) };
    const HD = { cd: g(M.HD, 'cd', 0.42), clA: g(M.HD, 'clA', 3.45), wingDeg: g(M.HD, 'wingDeg', 14) };
    const AB = { cd: g(M.AB, 'cd', 0.72), clA: g(M.AB, 'clA', 3.80), wingDeg: g(M.AB, 'wingDeg', 58) };
    // downforce split = SPEC.aero.balanceFront (DESIGN §5); a per-mode SPEC override is honoured if one is ever added
    const bal = num(A.balanceFront, 0.40);
    LD.bal = g(M.LD, 'balanceFront', bal); HD.bal = g(M.HD, 'balanceFront', bal); AB.bal = g(M.AB, 'balanceFront', bal);
    return { LD, HD, AB, area: num(A.frontalArea, 1.88), rho: num(A.rho, 1.225), bodyClA: Math.max(0.2, LD.clA - 0.12) };
  }
  function aeroAt(M, wingDeg) {
    let a, b;
    if (wingDeg <= M.HD.wingDeg) { a = M.LD; b = M.HD; } else { a = M.HD; b = M.AB; }
    const t = clamp((wingDeg - a.wingDeg) / Math.max(1e-6, b.wingDeg - a.wingDeg), 0, 1);
    const clA = lerp(a.clA, b.clA, t);
    return { cd: lerp(a.cd, b.cd, t), clA, bal: lerp(a.bal, b.bal, t), wingClA: 0.12 + 0.62 * Math.max(0, clA - M.bodyClA) };
  }

  // ════════════════════════════════════════ colour ramp (shared by smoke, PSP overlay, floor, UI legend) ═══════
  // DESIGN §11.2 ramp: #2446ff (−1.5) → #7fd3ff → #f1ece2 (0) → #ff8a3d → #d40000 (+1); values below are linear-light.
  // A small dead band around Cp 0 keeps free-stream smoke ivory; the suction side has the larger range (−1.5).
  const CP_STOPS = [[-1.5, '#2446ff'], [-0.6, '#7fd3ff'], [0.0, '#f1ece2'], [0.45, '#ff8a3d'], [1.0, '#d40000']];
  const GLSL_RAMP = /* glsl */`
    vec3 fgCpRamp(float cp) {
      vec3 iv = vec3(0.879, 0.839, 0.761);
      if (cp >= 0.0) {
        float t = clamp(cp, 0.0, 1.0);
        vec3 c = mix(iv, vec3(1.0, 0.254, 0.047), smoothstep(0.06, 0.48, t));
        return mix(c, vec3(0.658, 0.0, 0.0), smoothstep(0.42, 0.95, t));
      }
      float t = clamp(-cp, 0.0, 1.5);
      vec3 c = mix(iv, vec3(0.212, 0.651, 1.0), smoothstep(0.06, 0.62, t));
      return mix(c, vec3(0.0176, 0.0612, 1.0), smoothstep(0.55, 1.45, t));
    }`;
  // cubic B-spline 3D texture filtering from 8 trilinear taps (Sigg & Hadwiger, GPU Gems 2 ch. 20): C2-smooth, so the
  // 10 cm solver grid never shows as blotches / kinked isobars on the pressure map
  const GLSL_TRICUBIC = /* glsl */`
    vec4 fgCubic(highp sampler3D tex, vec3 uvw, vec3 size) {
      vec3 coord = uvw * size - 0.5; vec3 f = fract(coord); vec3 i0 = coord - f;
      vec3 f2 = f * f, f3 = f2 * f;
      vec3 w0 = (1.0 / 6.0) * (-f3 + 3.0 * f2 - 3.0 * f + 1.0), w1 = (1.0 / 6.0) * (3.0 * f3 - 6.0 * f2 + 4.0);
      vec3 w2 = (1.0 / 6.0) * (-3.0 * f3 + 3.0 * f2 + 3.0 * f + 1.0), w3 = (1.0 / 6.0) * f3;
      vec3 g0 = w0 + w1, g1 = w2 + w3;
      vec3 a = (i0 - 1.0 + w1 / g0 + 0.5) / size, b = (i0 + 1.0 + w3 / g1 + 0.5) / size;
      vec4 t000 = texture(tex, vec3(a.x, a.y, a.z)), t100 = texture(tex, vec3(b.x, a.y, a.z));
      vec4 t010 = texture(tex, vec3(a.x, b.y, a.z)), t110 = texture(tex, vec3(b.x, b.y, a.z));
      vec4 t001 = texture(tex, vec3(a.x, a.y, b.z)), t101 = texture(tex, vec3(b.x, a.y, b.z));
      vec4 t011 = texture(tex, vec3(a.x, b.y, b.z)), t111 = texture(tex, vec3(b.x, b.y, b.z));
      return g0.z * (g0.y * (g0.x * t000 + g1.x * t100) + g1.y * (g0.x * t010 + g1.x * t110))
           + g1.z * (g0.y * (g0.x * t001 + g1.x * t101) + g1.y * (g0.x * t011 + g1.x * t111));
    }`;
  const _rc = new THREE.Color();
  function cpRampLinear(cp) { // exact JS mirror of fgCpRamp → [r,g,b] linear
    const iv = [0.879, 0.839, 0.761]; const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
    if (cp >= 0) { const t = clamp(cp, 0, 1); return mix3(mix3(iv, [1.0, 0.254, 0.047], sstep(0.06, 0.48, t)), [0.658, 0, 0], sstep(0.42, 0.95, t)); }
    const t = clamp(-cp, 0, 1.5); return mix3(mix3(iv, [0.212, 0.651, 1.0], sstep(0.06, 0.62, t)), [0.0176, 0.0612, 1.0], sstep(0.55, 1.45, t));
  }
  function cpColor(cp) { // → '#rrggbb' (sRGB) for legends / UI
    const c = cpRampLinear(clamp(num(cp, 0), CP_MIN, CP_MAX));
    return '#' + _rc.setRGB(c[0], c[1], c[2], THREE.LinearSRGBColorSpace).getHexString(THREE.SRGBColorSpace);
  }

  // ════════════════════════════════════════ procedural textures ════════════════════════════════════════
  function mkCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')]; }
  function cTex(c, srgb, aniso = 8, repeat = true) {
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = aniso; t.needsUpdate = true;
    return t;
  }
  function normalFromHeight(hf, w, h, strength) {
    const [c, x] = mkCanvas(w, h); const img = x.createImageData(w, h); const d = img.data;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const l = hf[j * w + ((i - 1 + w) % w)], r = hf[j * w + ((i + 1) % w)], u = hf[((j - 1 + h) % h) * w + i], dn = hf[((j + 1) % h) * w + i];
      let nx = (l - r) * strength, ny = (dn - u) * strength, nz = 1; const il = 1 / Math.hypot(nx, ny, nz);
      const o = (j * w + i) * 4; d[o] = (nx * il * 0.5 + 0.5) * 255; d[o + 1] = (ny * il * 0.5 + 0.5) * 255; d[o + 2] = (nz * il * 0.5 + 0.5) * 255; d[o + 3] = 255;
    }
    x.putImageData(img, 0, 0); return c;
  }

  function makeTextures(aniso) {
    const T = {};
    const R = rng(7);
    // ── wall panels: 1024×512 px ⇔ 4.8 m (along z) × 2.4 m (up); 1.2 × 0.8 m panels, acoustic micro-perforation up top
    {
      const W = 1024, H = 512, pw = W / 3, ph = H / 2;
      const [c, x] = mkCanvas(W, H); const hf = new Float32Array(W * H);
      const img = x.createImageData(W, H); const d = img.data;
      const tone = []; for (let p = 0; p < 12; p++) tone.push((R() - 0.5) * 5);
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
        const pi = Math.min(2, Math.floor(i / pw)), pj = Math.min(1, Math.floor(j / ph)); const lx = i - pi * pw, ly = j - pj * ph;
        let v = 168 + tone[pj * 3 + pi] + (R() - 0.5) * 4;
        let hgt = 0;
        const seam = Math.min(lx, pw - 1 - lx, ly, ph - 1 - ly);
        if (seam < 1.5) { v = 118; hgt = -1.2; } else if (seam < 3) { v -= 8; hgt = -0.5; }
        // fasteners
        const fx = Math.min(lx, pw - lx), fy = Math.min(ly, ph - ly);
        if (Math.hypot(fx - 12, fy - 12) < 2.2) { v -= 22; hgt = 0.6; }
        // micro-perforated acoustic panels (top row)
        if (pj === 0 && seam > 16 && (lx % 6) < 2 && (ly % 6) < 2) { v -= 26; hgt -= 0.4; }
        const o = (j * W + i) * 4; d[o] = v * 0.97; d[o + 1] = v * 0.99; d[o + 2] = v * 1.02; d[o + 3] = 255;
        hf[j * W + i] = hgt;
      }
      x.putImageData(img, 0, 0);
      T.wall = cTex(c, true, aniso); T.wallN = cTex(normalFromHeight(hf, W, H, 0.9), false, aniso);
    }
    // ── floor epoxy: 512² ⇔ 4 m; colour + roughness (G) variation
    {
      const W = 512; const [c, x] = mkCanvas(W, W); const [rc, rx] = mkCanvas(W, W);
      const img = x.createImageData(W, W), d = img.data; const rimg = rx.createImageData(W, W), rd = rimg.data;
      // low-frequency mottling via a few octaves of value noise
      const oct = (s) => { const g = []; for (let i = 0; i < s * s; i++) g.push(R()); return (u, v) => { const X = u * s, Y = v * s; const i0 = Math.floor(X), j0 = Math.floor(Y); const tx = X - i0, ty = Y - j0; const q = (i, j) => g[((j % s + s) % s) * s + ((i % s + s) % s)]; const a = lerp(q(i0, j0), q(i0 + 1, j0), tx * tx * (3 - 2 * tx)), b = lerp(q(i0, j0 + 1), q(i0 + 1, j0 + 1), tx * tx * (3 - 2 * tx)); return lerp(a, b, ty * ty * (3 - 2 * ty)); }; };
      const n1 = oct(4), n2 = oct(11), n3 = oct(37);
      for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
        const u = i / W, v = j / W; const m = n1(u, v) * 0.5 + n2(u, v) * 0.33 + n3(u, v) * 0.17;
        const s = R() < 0.012 ? (R() - 0.3) * 40 : 0;
        const g = 33 + m * 5 + (R() - 0.5) * 2.5 + s * 0.35;
        const o = (j * W + i) * 4; d[o] = g * 0.95; d[o + 1] = g; d[o + 2] = g * 1.07; d[o + 3] = 255;
        const rough = clamp(0.2 + (1 - m) * 0.07 + (R() - 0.5) * 0.02, 0, 1) * 255;
        rd[o] = rough; rd[o + 1] = rough; rd[o + 2] = rough; rd[o + 3] = 255;
      }
      x.putImageData(img, 0, 0); rx.putImageData(rimg, 0, 0);
      T.floor = cTex(c, true, aniso); T.floorR = cTex(rc, false, aniso);
    }
    // ── rolling-road steel belt: 256 × 1024 ⇔ 1 m (across) × 4 m (along); grain along travel + centre dashes + registration bars
    {
      const W = 256, H = 1024; const [c, x] = mkCanvas(W, H); const img = x.createImageData(W, H), d = img.data;
      const col = []; let drift = 0; for (let i = 0; i < W; i++) { drift = drift * 0.9 + (R() - 0.5) * 6; col.push(drift + (R() - 0.5) * 10); }
      for (let j = 0; j < H; j++) {
        const bar = (j % 256) < 3 ? -26 : 0;
        for (let i = 0; i < W; i++) {
          let g = 118 + col[i] + (R() - 0.5) * 8 + bar;
          const u = i / W, vv = (j % 256) / 256;
          if (Math.abs(u - 0.5) < 0.022 && vv > 0.2 && vv < 0.62) g = 225;                 // centre dash (reads as a moving road)
          if ((Math.abs(u - 0.06) < 0.018 || Math.abs(u - 0.94) < 0.018) && (j % 128) < 10) g = 205; // edge ticks
          const o = (j * W + i) * 4; d[o] = g * 0.97; d[o + 1] = g; d[o + 2] = g * 1.03; d[o + 3] = 255;
        }
      }
      x.putImageData(img, 0, 0); T.belt = cTex(c, true, aniso);
    }
    // ── turntable: 1024² ⇔ Ø 6.8 m; machined concentric finish, 1°/5°/30° engraved scale
    {
      const W = 1024, r0 = W / 2; const [c, x] = mkCanvas(W, W);
      x.fillStyle = '#34383d'; x.fillRect(0, 0, W, W);
      for (let r = 4; r < r0; r += 2) { x.strokeStyle = `rgba(${R() < 0.5 ? '255,255,255' : '0,0,0'},${0.025 + R() * 0.03})`; x.lineWidth = 1; x.beginPath(); x.arc(r0, r0, r, 0, TAU); x.stroke(); }
      x.translate(r0, r0);
      // engraved yaw scale: 1° / 5° / 30° ticks; 0° at the nose (−z); +ψ = nose left (counter-clockwise from above)
      for (let a = 0; a < 360; a++) {
        const L = a % 30 === 0 ? 22 : a % 5 === 0 ? 13 : 6;
        const near = a <= 15 || a >= 345;
        x.save(); x.rotate((a / 360) * TAU); x.fillStyle = a % 30 === 0 ? 'rgba(235,235,235,0.75)' : near ? 'rgba(225,225,225,0.6)' : 'rgba(200,200,200,0.32)';
        x.fillRect(-0.7, -r0 + 7, a % 5 === 0 ? 1.8 : 1.0, L); x.restore();
      }
      x.fillStyle = 'rgba(225,225,225,0.55)'; x.font = '500 13px "Helvetica Neue", Helvetica, Arial, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
      for (let a = 0; a < 360; a += 30) { const sgn = a === 0 || a === 180 ? a : a > 180 ? 360 - a : -a; x.save(); x.rotate((a / 360) * TAU); x.translate(0, -r0 + 42); x.rotate(Math.PI); x.fillText((sgn > 0 && sgn !== 180 ? '+' : '') + sgn + '°', 0, 0); x.restore(); }
      x.fillStyle = 'rgba(212,0,0,0.9)'; x.beginPath(); x.moveTo(0, -r0 + 32); x.lineTo(-5, -r0 + 40); x.lineTo(5, -r0 + 40); x.closePath(); x.fill();
      x.strokeStyle = 'rgba(220,220,220,0.18)'; x.lineWidth = 2; x.beginPath(); x.arc(0, 0, r0 * 0.84, 0, TAU); x.stroke();
      x.setTransform(1, 0, 0, 1, 0, 0);
      T.turn = cTex(c, true, aniso, false);
    }
    // ── honeycomb flow straightener (backlit): 512² ⇔ 1 m, 12.5 cm cells, dark cell walls over a diffuse glow
    {
      const W = 512; const [c, x] = mkCanvas(W, W); x.fillStyle = '#b9c6d2'; x.fillRect(0, 0, W, W);
      const s2 = W / 8 / Math.sqrt(3), hh = s2 * Math.sqrt(3) / 2;
      x.strokeStyle = '#15171a'; x.lineWidth = 5; x.lineJoin = 'round';
      for (let row = -1; row < 12; row++) for (let colI = -1; colI < 20; colI++) {
        const cx = colI * s2 * 1.5, cy = row * hh * 2 + (colI % 2 ? hh : 0);
        x.beginPath();
        for (let k = 0; k <= 6; k++) { const a = k * TAU / 6; const px = cx + Math.cos(a) * s2, py = cy + Math.sin(a) * s2; k ? x.lineTo(px, py) : x.moveTo(px, py); }
        x.stroke();
      }
      T.honey = cTex(c, true, aniso);
    }
    // ── signage: "GALLERIA DEL VENTO"
    {
      const W = 2048, H = 320; const [c, x] = mkCanvas(W, H);
      x.clearRect(0, 0, W, H);
      x.fillStyle = '#c40000'; x.fillRect(8, 40, 16, 150);
      x.fillStyle = '#1a1c1f'; x.font = '700 140px "Helvetica Neue", Helvetica, Arial, sans-serif'; x.textBaseline = 'alphabetic';
      if ('letterSpacing' in x) x.letterSpacing = '18px';
      x.fillText('GALLERIA DEL VENTO', 60, 180);
      x.font = '500 46px "Helvetica Neue", Helvetica, Arial, sans-serif'; if ('letterSpacing' in x) x.letterSpacing = '12px';
      x.fillStyle = '#3a3e44'; x.fillText('REPARTO AERODINAMICA  ·  EMILIA', 64, 262);
      const tw = 150, ty = 236; x.fillStyle = '#009246'; x.fillRect(W - 3 * tw - 40, ty, tw, 22); x.fillStyle = '#f4f4f4'; x.fillRect(W - 2 * tw - 40, ty, tw, 22); x.fillStyle = '#ce2b37'; x.fillRect(W - tw - 40, ty, tw, 22);
      T.sign = cTex(c, true, aniso, false);
    }
    // ── metric ruler (anodised strip): 4096 × 64 ⇔ 16 m (z −8…+8) × 0.25 m
    {
      const W = 4096, H = 64, ppm = W / 16; const [c, x] = mkCanvas(W, H);
      x.fillStyle = '#131416'; x.fillRect(0, 0, W, H);
      x.fillStyle = '#e8e8e8'; x.font = '600 22px "Helvetica Neue", Helvetica, Arial, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'bottom';
      for (let t = 0; t <= 160; t++) {
        const px = t * ppm / 10; const L = t % 10 === 0 ? 30 : t % 5 === 0 ? 18 : 9;
        x.fillRect(px - 1, 0, 2, L);
        if (t % 10 === 0) { const m = Math.abs(t / 10 - 8); x.fillText(m === 0 ? '0 m' : String(m), px + (t === 0 ? 14 : t === 160 ? -14 : 0), H - 4); }
      }
      T.ruler = cTex(c, true, aniso, false);
    }
    // ── control-room monitors (seen through the window)
    {
      const W = 1024, H = 256; const [c, x] = mkCanvas(W, H);
      x.fillStyle = '#07080a'; x.fillRect(0, 0, W, H);
      const pal = ['#39d0ff', '#ffb02e', '#6dff9a', '#ff4a3d', '#ffffff'];
      for (let m = 0; m < 6; m++) {
        const mx = 40 + m * 162, my = 60, mw = 140, mh = 86;
        x.fillStyle = '#0d1a24'; x.fillRect(mx, my, mw, mh);
        for (let l = 0; l < 3; l++) {
          x.strokeStyle = pal[(m + l) % pal.length]; x.globalAlpha = 0.85; x.lineWidth = 1.5; x.beginPath();
          let yv = my + 20 + l * 22;
          for (let i = 0; i <= mw - 10; i += 3) { yv += (R() - 0.5) * 5; yv = clamp(yv, my + 6, my + mh - 6); i ? x.lineTo(mx + 5 + i, yv) : x.moveTo(mx + 5, yv); }
          x.stroke();
        }
        x.globalAlpha = 1;
        x.fillStyle = '#1a2b38'; x.fillRect(mx, my + mh + 6, mw, 4);
      }
      x.fillStyle = '#0a0c0f'; x.fillRect(0, 170, W, 86); // desk
      T.screens = cTex(c, true, aniso, false);
    }
    return T;
  }

  // ════════════════════════════════════════ geometry helpers ════════════════════════════════════════
  // quad from 4 corners (p = [x,y,z]) with explicit UVs; `inward` = a point the face should look at
  function quad(p0, p1, p2, p3, uv, inward) {
    const n = new THREE.Vector3().subVectors(new THREE.Vector3(...p1), new THREE.Vector3(...p0)).cross(new THREE.Vector3().subVectors(new THREE.Vector3(...p2), new THREE.Vector3(...p0)));
    const c = new THREE.Vector3((p0[0] + p2[0]) / 2, (p0[1] + p2[1]) / 2, (p0[2] + p2[2]) / 2);
    let P = [p0, p1, p2, p0, p2, p3], U = [uv[0], uv[1], uv[2], uv[0], uv[2], uv[3]];
    if (inward && n.dot(new THREE.Vector3(...inward).sub(c)) < 0) { P = [p0, p2, p1, p0, p3, p2]; U = [uv[0], uv[2], uv[1], uv[0], uv[3], uv[2]]; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P.flat(), 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(U.flat(), 2));
    g.computeVertexNormals();
    return g;
  }
  // horizontal rectangle at height y with UVs in metres (u = (x-uc)/su + 0.5, v = z/sv), facing up (or down)
  function hRect(x0, x1, z0, z1, y, su, sv, uc = 0, down = false) {
    const u = (x) => (x - uc) / su + 0.5, v = (z) => -z / sv;
    return quad([x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1], [[u(x0), v(z0)], [u(x1), v(z0)], [u(x1), v(z1)], [u(x0), v(z1)]], [((x0 + x1) / 2), y + (down ? -1 : 1), (z0 + z1) / 2]);
  }
  // section edge a→b ([x,y]) extruded along z; UV u = z/su, v = s/sv (s from a)
  function extrude(a, b, z0, z1, su, sv, inward) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return quad([a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], [a[0], a[1], z1], [[z0 / su, 0], [z0 / su, len / sv], [z1 / su, len / sv], [z1 / su, 0]], inward);
  }
  function box(w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
    const g = new THREE.BoxGeometry(w, h, d); if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
    g.translate(x, y, z); return g;
  }
  function norm(g) { // strip to position/normal/uv, non-indexed (so everything merges)
    let q = g.index ? g.toNonIndexed() : g;
    for (const k of Object.keys(q.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') q.deleteAttribute(k);
    if (!q.attributes.normal) q.computeVertexNormals();
    if (!q.attributes.uv) q.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(q.attributes.position.count * 2), 2));
    q.morphAttributes = {}; q.clearGroups();
    return q;
  }

  // ════════════════════════════════════════ FLOW FIELD ════════════════════════════════════════
  // coarse potential-flow grid (10 cm): x ±3.2, y 0…3.0, z −6.4…9.6  (freestream +z; car nose at −z)
  const GC = { h: 0.1, x0: -3.2, y0: 0.0, z0: -6.4, nx: 64, ny: 30, nz: 160 };
  let FINE_SWEEPS = 140;
  const BCH = 12; // base channels: vm(3) k cp wake Vw(3) Vb(3)
  const LCH = 5;  // live channels: v(3) k cpc

  function createFlow() {
    const G = GC, NX = G.nx, NY = G.ny, NZ = G.nz, N = NX * NY * NZ, H = G.h, IH = 1 / H;
    const base = new Float32Array(N * BCH);
    const live = new Float32Array(N * LCH);
    const solid = new Uint8Array(N);                 // θ < 0.5 (for wake / band bookkeeping)
    const act = new Uint8Array(N).fill(1);            // cell carries fluid (θ > 0.02)
    const theta = new Float32Array(N).fill(1);        // fluid volume fraction (cut-cell)
    const AXf = new Float32Array(N), AYf = new Float32Array(N), AZf = new Float32Array(N); // open fraction of the +x/+y/+z face
    // shader-side field: R = wall-extrapolated Cp, G = field Cp (wake-corrected), both mapped [-2,1] → [0,1]; B = |v|/2
    const cpBytes = new Uint8Array(N * 4);
    const cpTex = new THREE.Data3DTexture(cpBytes, NX, NY, NZ);
    cpTex.format = THREE.RGBAFormat; cpTex.type = THREE.UnsignedByteType; cpTex.minFilter = cpTex.magFilter = THREE.LinearFilter;
    cpTex.wrapS = cpTex.wrapT = cpTex.wrapR = THREE.ClampToEdgeWrapping; cpTex.unpackAlignment = 1; cpTex.needsUpdate = true;
    const st = { phase: 'none', progress: 0, iters: [0, 0], resid: 0, ms: { capture: 0, sdf: 0, solve: 0, derive: 0 }, cpValid: 0, version: 0 };
    let fine = null;       // { x0,y0,z0,h,nx,ny,nz, occ, sdf }
    let gen = null;
    let gw = 0, gb = 0, liveGw = NaN, liveGb = NaN;
    // `base` holds a complete solution (the live field may be rebuilt from it); false while a job is rewriting it
    let baseOK = true;
    // ── time slicing: capture → SDF → solve → derive is ONE generator driven by step(budget). Heavy loops check
    // over() and yield when this frame's slice is spent; the SOR sweeps may get a shorter slice (sorDeadline).
    let deadline = 0, sorDeadline = 0, stage = 'capture';
    const over = () => performance.now() > (stage === 'solve' ? sorDeadline : deadline);
    const wing = { found: false, x0: -0.7, x1: 0.7, y: 1.05, z: 2.05, chord: 0.3 };
    const body = { x0: -0.62, x1: 0.62, y: 0.24, z: 2.1 };
    let noseZ = -2.4, tailZ = 2.4;

    function clearFree(soft) { // soft: keep serving the previous solution (live field + Cp texture) until the new one lands
      base.fill(0); solid.fill(0); act.fill(1); theta.fill(1); resetFaces();
      for (let c = 0; c < N; c++) { const o = c * BCH; base[o + 2] = 1; base[o + 3] = 0.002; }
      if (soft) return;
      liveGw = NaN; st.cpValid = 0;
      rebuildLive(true);
    }

    // ── capture: 6-view "depth hull" of the car, rasterised on the CPU ─────────────────────────────
    // Three orthographic projections at PIX = 1.25 cm — plan (x,z), side (z,y) and front (x,y) — keep, per pixel, the
    // nearest surface seen from either side (max / min of the depth coordinate): the six views of the depth hull. Every
    // triangle counts from both sides and covers a pixel when the pixel centre lies inside it, as a GPU rasteriser samples
    // it. Plain JS, time-sliced by over() like the rest of the job: nothing is read back from the GPU (one read-back is a
    // synchronous round trip to the GPU process, 15–60 ms of blocked main thread while the GPU is busy).
    const SKIP_RE = /shadow|contact|decal|helper|glow|flare|beam|halo|cone|shaft|haze|dust|blob/i;
    function includeMesh(o) {
      if (!(o.isMesh || o.isInstancedMesh) || o.isSkinnedMesh) return false;
      if (SKIP_RE.test(o.name || '') || o.userData?.noAero) return false;
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (!m || m.visible === false) return false;
      if (!isSurfaceMaterial(m)) return false;
      if (!o.geometry || !o.geometry.attributes || !o.geometry.attributes.position) return false;
      return true;
    }
    const PIX = 0.0125;
    let wv = new Float32Array(0); // world-space vertices of the mesh being rasterised (grow-only scratch)
    // first step: aero bounding box, 5 cm grid, the three projection planes and the meshes to rasterise
    function setupCapture(car) {
      car.updateWorldMatrix(true, true);
      const box = new THREE.Box3(), tmp = new THREE.Box3(), meshes = [];
      car.traverse((o) => {
        if (!(o.isMesh || o.isInstancedMesh) || !visibleIn(o, car) || !includeMesh(o)) return;
        if (o.isInstancedMesh) { o.computeBoundingBox?.(); if (o.boundingBox) { tmp.copy(o.boundingBox).applyMatrix4(o.matrixWorld); box.union(tmp); } }
        else {
          if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
          tmp.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
          if (tmp.max.y - tmp.min.y < 0.012 && tmp.max.y < 0.03) return; // flat on the floor (contact shadow, decal): not aero
          box.union(tmp);
        }
        meshes.push(o);
      });
      if (box.isEmpty() || box.max.y - box.min.y < 0.3 || box.max.z - box.min.z < 1.0) throw new Error('empty car');
      // grid box (5 cm), clamped to the flow domain
      const hf = 0.05, M = 0.22;
      const bx0 = Math.max(G.x0 + 0.2, box.min.x - M), bx1 = Math.min(-G.x0 - 0.2, box.max.x + M);
      const by0 = 0, by1 = Math.min(G.y0 + G.ny * H - 0.3, box.max.y + M);
      const bz0 = Math.max(G.z0 + 0.5, box.min.z - M), bz1 = Math.min(G.z0 + G.nz * H - 1.0, box.max.z + M);
      const fnx = Math.ceil((bx1 - bx0) / hf), fny = Math.ceil((by1 - by0) / hf), fnz = Math.ceil((bz1 - bz0) / hf);
      const F = { x0: bx0, y0: by0, z0: bz0, h: hf, nx: fnx, ny: fny, nz: fnz, noseZ: box.min.z, tailZ: box.max.z };
      const orig = [bx0, by0, bz0], ext = [bx1 - bx0, by1 - by0, bz1 - bz0];
      // plane: pixel axes a, b and depth axis d; the grid box fills it exactly (pixel ≤ PIX, at most 720 px a side)
      const plane = (a, b, d) => {
        const na = Math.min(720, Math.ceil(ext[a] / PIX)), nb = Math.min(720, Math.ceil(ext[b] / PIX));
        return { a, b, d, na, nb, sa: ext[a] / na, sb: ext[b] / nb, oa: orig[a], ob: orig[b], ka: na / ext[a], kb: nb / ext[b], lo: orig[d] - 0.1, hi: orig[d] + ext[d] + 0.1, mx: new Float32Array(na * nb).fill(-Infinity), mn: new Float32Array(na * nb).fill(Infinity) };
      };
      const planes = [plane(0, 2, 1), plane(2, 1, 0), plane(0, 1, 2)];
      // a view = one side of a plane (the hull is carved from above / below, left / right, front / rear)
      const views = [
        { key: 'top', p: planes[0], max: true }, { key: 'bot', p: planes[0], max: false },
        { key: 'left', p: planes[1], max: false }, { key: 'right', p: planes[1], max: true },
        { key: 'front', p: planes[2], max: false }, { key: 'rear', p: planes[2], max: true },
      ];
      return { F, meshes, planes, views, cellsA: [fnx, fny, fnz], maps: {} };
    }
    // one triangle (vertex offsets a, b, c into w) into the three planes
    function rasterTri(P, w, a, b, c) {
      for (let q = 0; q < 3; q++) {
        const p = P[q], A = p.a, B = p.b;
        const u0 = (w[a + A] - p.oa) * p.ka, u1 = (w[b + A] - p.oa) * p.ka, u2 = (w[c + A] - p.oa) * p.ka;
        let x0 = Math.ceil(Math.min(u0, u1, u2) - 0.5), x1 = Math.floor(Math.max(u0, u1, u2) - 0.5);
        if (x0 > x1) continue; // no pixel centre across it (most triangles are smaller than a pixel)
        const v0 = (w[a + B] - p.ob) * p.kb, v1 = (w[b + B] - p.ob) * p.kb, v2 = (w[c + B] - p.ob) * p.kb;
        let y0 = Math.ceil(Math.min(v0, v1, v2) - 0.5), y1 = Math.floor(Math.max(v0, v1, v2) - 0.5);
        if (y0 > y1) continue;
        if (x0 < 0) x0 = 0; if (y0 < 0) y0 = 0; if (x1 > p.na - 1) x1 = p.na - 1; if (y1 > p.nb - 1) y1 = p.nb - 1;
        const area = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
        if (area === 0) continue; // edge-on in this projection
        const sg = area > 0 ? 1 : -1, inv = 1 / area, D = p.d, d0 = w[a + D], d1 = w[b + D], d2 = w[c + D], mx = p.mx, mn = p.mn;
        for (let y = y0; y <= y1; y++) {
          const pv = y + 0.5;
          for (let x = x0; x <= x1; x++) {
            const pu = x + 0.5;
            const e0 = (u1 - pu) * (v2 - pv) - (u2 - pu) * (v1 - pv), e1 = (u2 - pu) * (v0 - pv) - (u0 - pu) * (v2 - pv), e2 = area - e0 - e1;
            if (e0 * sg < 0 || e1 * sg < 0 || e2 * sg < 0) continue;
            const dep = (e0 * d0 + e1 * d1 + e2 * d2) * inv, o = y * p.na + x;
            if (dep > mx[o]) mx[o] = dep;
            if (dep < mn[o]) mn[o] = dep;
          }
        }
      }
    }
    // one mesh (world space; an instanced mesh instance by instance, within its draw range)
    const _im = new THREE.Matrix4(), _mm = new THREE.Matrix4();
    function* rasterMesh(C, o) {
      const g = o.geometry, pos = g.attributes.position, idx = g.index ? g.index.array : null, nv = pos.count;
      const il = pos.isInterleavedBufferAttribute, src = il ? pos.data.array : pos.array, stride = il ? pos.data.stride : pos.itemSize, off = il ? pos.offset : 0;
      const t0 = Math.max(0, g.drawRange.start), t1 = Math.min(idx ? idx.length : nv, t0 + g.drawRange.count);
      if (wv.length < nv * 3) wv = new Float32Array(nv * 3);
      const w = wv, nInst = o.isInstancedMesh ? o.count : 1;
      for (let n = 0; n < nInst; n++) {
        if (o.isInstancedMesh) { o.getMatrixAt(n, _im); _mm.multiplyMatrices(o.matrixWorld, _im); }
        const e = (o.isInstancedMesh ? _mm : o.matrixWorld).elements;
        for (let i = 0; i < nv; i++) {
          let x, y, z;
          if (pos.normalized) { x = pos.getX(i); y = pos.getY(i); z = pos.getZ(i); } else { const s = off + i * stride; x = src[s]; y = src[s + 1]; z = src[s + 2]; }
          w[i * 3] = e[0] * x + e[4] * y + e[8] * z + e[12]; w[i * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]; w[i * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
        }
        for (let k = t0, t = 0; k + 2 < t1; k += 3, t++) {
          if ((t & 2047) === 2047 && over()) yield;
          if (idx) rasterTri(C.planes, w, idx[k] * 3, idx[k + 1] * 3, idx[k + 2] * 3); else rasterTri(C.planes, w, k * 3, k * 3 + 3, k * 3 + 6);
        }
        if (over()) yield;
      }
    }
    // conservative per-cell 2D map over a view's plane — min or max of first hits over the pixels in the cell footprint
    function* buildMap(C, v) {
      const p = v.p, hf = C.F.h, W = p.na, Hh = p.nb, src = v.max ? p.mx : p.mn, wantMax = v.max;
      const na = C.cellsA[p.a], nb = C.cellsA[p.b], ka = hf / p.sa, kb = hf / p.sb;
      const out = new Float32Array(na * nb).fill(NaN);
      for (let ib = 0; ib < nb; ib++) {
        const j0 = clamp(Math.floor(ib * kb + 0.25), 0, Hh - 1), j1 = clamp(Math.ceil((ib + 1) * kb - 0.25) - 1, 0, Hh - 1);
        for (let ia = 0; ia < na; ia++) {
          const i0 = clamp(Math.floor(ia * ka + 0.25), 0, W - 1), i1 = clamp(Math.ceil((ia + 1) * ka - 0.25) - 1, 0, W - 1);
          let best = NaN;
          for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
            const val = src[j * W + i]; if (val === Infinity || val === -Infinity) continue; // no surface at this pixel
            if (best !== best || (wantMax ? val > best : val < best)) best = val;
          }
          out[ib * na + ia] = best === best ? clamp(best, p.lo, p.hi) : NaN;
        }
        if (over()) yield;
      }
      C.maps[v.key] = { a: out, na };
    }
    // the capture job: rasterise the car, the six maps, then the occupancy grid
    function* capture(car) {
      const t0 = performance.now();
      try {
        const C = setupCapture(car);
        for (const o of C.meshes) yield* rasterMesh(C, o);
        for (const v of C.views) yield* buildMap(C, v);
        // occupancy (centre tests along each view's depth axis, footprint-conservative laterally)
        const F = C.F, { nx: fnx, ny: fny, nz: fnz, x0: bx0, y0: by0, z0: bz0, h: hf } = F, maps = C.maps;
        const FN = fnx * fny * fnz; const occ = new Uint8Array(FN);
        const T = maps.top.a, Bm = maps.bot.a, Lm = maps.left.a, Rm = maps.right.a, Fm = maps.front.a, Km = maps.rear.a;
        let nSolid = 0;
        for (let k = 0; k < fnz; k++) {
          const z = bz0 + (k + 0.5) * hf;
          for (let j = 0; j < fny; j++) {
            const y = by0 + (j + 0.5) * hf;
            for (let i = 0; i < fnx; i++) {
              const x = bx0 + (i + 0.5) * hf;
              const ixz = k * fnx + i, izy = j * fnz + k, ixy = j * fnx + i;
              const yt = T[ixz], yb = Bm[ixz], xl = Lm[izy], xr = Rm[izy], zf = Fm[ixy], zr = Km[ixy];
              if (yt === yt && yb === yb && xl === xl && xr === xr && zf === zf && zr === zr && y <= yt && y >= yb && x >= xl && x <= xr && z >= zf && z <= zr) { occ[(k * fny + j) * fnx + i] = 1; nSolid++; }
            }
          }
          if (over()) yield;
        }
        if (nSolid < 50) throw new Error('capture produced an empty hull');
        F.occ = occ; F.nSolid = nSolid;
        st.ms.captureWall = performance.now() - t0;
        return F;
      } catch (err) {
        if (!(err && /empty/.test(err.message))) console.warn('[FGalleria] car capture failed:', err && err.message);
        return null;
      }
    }

    // analytic fallback proxy (no car / capture failed): a superellipsoid coupe from SPEC.dims
    function analyticFine() {
      const d = (typeof SPEC !== 'undefined' && SPEC.dims) || {};
      const L = num(d.length, 4.78), Wd = num(d.width, 2.05), Ht = num(d.height, 1.13), gc = num(d.groundClearance, 0.1);
      const hf = 0.05, M = 0.22;
      const F = { x0: -Wd / 2 - M, y0: 0, z0: -L / 2 - M, h: hf };
      F.nx = Math.ceil((Wd + 2 * M) / hf); F.ny = Math.ceil((Ht + M) / hf); F.nz = Math.ceil((L + 2 * M) / hf);
      const occ = new Uint8Array(F.nx * F.ny * F.nz); let n = 0;
      for (let k = 0; k < F.nz; k++) for (let j = 0; j < F.ny; j++) for (let i = 0; i < F.nx; i++) {
        const x = F.x0 + (i + 0.5) * hf, y = (j + 0.5) * hf, z = F.z0 + (k + 0.5) * hf;
        const u = z / (L / 2); if (Math.abs(u) > 1) continue;
        const top = gc + (Ht - gc) * (0.55 + 0.45 * Math.sqrt(Math.max(0, 1 - Math.pow((u - 0.05) / 1.05, 2)))) * (1 - 0.35 * Math.pow(Math.max(0, -u), 3));
        const hw = (Wd / 2) * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(u), 6)), 0.25) * (y > 0.75 * Ht ? 0.75 : 1);
        if (y >= gc && y <= top && Math.abs(x) <= hw) { occ[(k * F.ny + j) * F.nx + i] = 1; n++; }
      }
      F.noseZ = -L / 2; F.tailZ = L / 2; F.occ = occ; F.nSolid = n;
      return F;
    }

    // ── exact Euclidean distance transform (Felzenszwalb–Huttenlocher), separable in 3D ──
    function* edt3(seed, nx, ny, nz) { // seed: Uint8Array (1 = feature) → squared distances (cells)
      const n = nx * ny * nz, BIG = 1e10; const D = new Float32Array(n);
      for (let i = 0; i < n; i++) D[i] = seed[i] ? 0 : BIG;
      const mx = Math.max(nx, ny, nz); const f = new Float64Array(mx), d = new Float64Array(mx), v = new Int32Array(mx), zz = new Float64Array(mx + 1);
      const pass = function* (len, count, idxOf) {
        for (let l = 0; l < count; l++) {
          if ((l & 63) === 63 && over()) yield;
          for (let q = 0; q < len; q++) f[q] = D[idxOf(l, q)];
          let k = 0; v[0] = 0; zz[0] = -BIG; zz[1] = BIG;
          for (let q = 1; q < len; q++) {
            let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
            while (s <= zz[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
            k++; v[k] = q; zz[k] = s; zz[k + 1] = BIG;
          }
          k = 0;
          for (let q = 0; q < len; q++) { while (zz[k + 1] < q) k++; const dq = q - v[k]; d[q] = dq * dq + f[v[k]]; }
          for (let q = 0; q < len; q++) D[idxOf(l, q)] = d[q];
        }
      };
      yield* pass(nx, ny * nz, (l, q) => l * nx + q);
      yield* pass(ny, nx * nz, (l, q) => { const i = l % nx, k = (l / nx) | 0; return (k * ny + q) * nx + i; });
      yield* pass(nz, nx * ny, (l, q) => { const i = l % nx, j = (l / nx) | 0; return (q * ny + j) * nx + i; });
      return D;
    }
    function* buildSDF(F) {
      const n = F.nx * F.ny * F.nz; const inv = new Uint8Array(n);
      for (let i = 0; i < n; i++) inv[i] = F.occ[i] ? 0 : 1;
      const dOut = yield* edt3(F.occ, F.nx, F.ny, F.nz); yield;
      const dIn = yield* edt3(inv, F.nx, F.ny, F.nz); yield;
      const sdf = new Float32Array(n); const bias = 0.012; // footprint-conservative capture dilates ≈ h/4
      for (let i = 0; i < n; i++) sdf[i] = (F.occ[i] ? -(Math.sqrt(dIn[i]) - 0.5) : (Math.sqrt(dOut[i]) - 0.5)) * F.h + bias;
      // two separable [1 2 1]/4 passes → C1-ish field, smooth normals from the trilinear gradient
      const tmp = new Float32Array(n); const strides = [1, F.nx, F.nx * F.ny], dims = [F.nx, F.ny, F.nz];
      for (let rep2 = 0; rep2 < 2; rep2++) for (let ax = 0; ax < 3; ax++) {
        yield;
        const st2 = strides[ax], dim = dims[ax]; tmp.set(sdf);
        for (let i = 0; i < n; i++) {
          const c = ax === 0 ? i % F.nx : ax === 1 ? ((i / F.nx) | 0) % F.ny : (i / (F.nx * F.ny)) | 0;
          const a = c > 0 ? tmp[i - st2] : tmp[i], b = c < dim - 1 ? tmp[i + st2] : tmp[i];
          sdf[i] = 0.25 * a + 0.5 * tmp[i] + 0.25 * b;
        }
      }
      F.sdf = sdf;
      // central-difference gradient per cell (interleaved xyz), sampled trilinearly → a C0-continuous surface normal
      // (the per-cell constant gradient of a trilinear SDF jumps every 5 cm and makes near-wall smoke zig-zag)
      const gr = new Float32Array(n * 3), sx = 1, sy = F.nx, sz = F.nx * F.ny;
      for (let k = 0; k < F.nz; k++) {
        for (let j = 0; j < F.ny; j++) for (let i = 0; i < F.nx; i++) {
          const c = (k * F.ny + j) * F.nx + i;
          const xm = i > 0 ? c - sx : c, xp = i < F.nx - 1 ? c + sx : c, ym = j > 0 ? c - sy : c, yp = j < F.ny - 1 ? c + sy : c, zm = k > 0 ? c - sz : c, zp = k < F.nz - 1 ? c + sz : c;
          gr[c * 3] = (sdf[xp] - sdf[xm]) / Math.max(1, (xp - xm) / sx); gr[c * 3 + 1] = (sdf[yp] - sdf[ym]) / Math.max(1, (yp - ym) / sy); gr[c * 3 + 2] = (sdf[zp] - sdf[zm]) / Math.max(1, (zp - zm) / sz);
        }
        if (over()) yield;
      }
      F.grad = gr;
    }

    // ── wing & diffuser detection (for the U-vortices) ──
    function detectWing(F, hint) {
      const S = (typeof SPEC !== 'undefined' && SPEC.aero && SPEC.aero.wing) || null;
      if (hint && hint.a && hint.b) { // from the mesh finder: quarter-chord line tip to tip (world), exact under yaw / deploy
        const a = hint.a, b = hint.b;
        Object.assign(wing, { found: true, hinted: true, x0: Math.min(a[0], b[0]), x1: Math.max(a[0], b[0]), y: (a[1] + b[1]) / 2, z: (a[2] + b[2]) / 2, chord: clamp(num(hint.chord, 0.28), 0.12, 0.8), ax: a[0], az: a[2], bx: b[0], bz: b[2] });
      }
      // a wing = a thin (≤ 25 cm) plate with air below it, forming ONE contiguous span-wise run that crosses
      // the centreline (so fender tops over the wheel arches — thin shells with a gap above the tyre — never qualify)
      const rows = [];
      const zMin = tailZ - 1.05; const ic = clamp(Math.round((0 - F.x0) / F.h - 0.5), 0, F.nx - 1);
      const ov = new Uint8Array(F.nx), oy = new Float32Array(F.nx);
      for (let k = 0; k < F.nz; k++) {
        const z = F.z0 + (k + 0.5) * F.h; if (z < zMin) continue;
        ov.fill(0);
        for (let i = 0; i < F.nx; i++) {
          let j = F.ny - 1; while (j >= 0 && !F.occ[(k * F.ny + j) * F.nx + i]) j--;
          if (j < 0) continue;
          const jt = j; while (j >= 0 && F.occ[(k * F.ny + j) * F.nx + i]) j--;
          const jb = j + 1; const thick = jt - jb + 1;
          if (j < 0 || thick > 5) continue;                 // no gap below → not an overhang; thick → body
          const yb = F.y0 + jb * F.h; if (yb < 0.55) continue;
          let gap = 0; while (j >= 0 && !F.occ[(k * F.ny + j) * F.nx + i]) { gap++; j--; }
          if (gap < 1) continue;
          ov[i] = 1; oy[i] = F.y0 + (jb + jt + 1) * 0.5 * F.h;
        }
        if (!ov[ic]) continue;
        let a = ic, b = ic; while (a > 0 && ov[a - 1]) a--; while (b < F.nx - 1 && ov[b + 1]) b++;
        const x0 = F.x0 + a * F.h, x1 = F.x0 + (b + 1) * F.h;
        if (x1 - x0 < 0.6) continue;
        let ysum = 0; for (let i = a; i <= b; i++) ysum += oy[i];
        rows.push({ z, x0, x1, y: ysum / (b - a + 1) });
      }
      if (!wing.found && rows.length >= 2) {
        const med = (arr) => { const s = arr.slice().sort((p, q) => p - q); return s[s.length >> 1]; };
        const z0 = rows[0].z - F.h / 2, z1 = rows[rows.length - 1].z + F.h / 2;
        if (z1 - z0 < 0.7) Object.assign(wing, { found: true, x0: med(rows.map(r => r.x0)), x1: med(rows.map(r => r.x1)), z: z0 + 0.25 * (z1 - z0), chord: Math.max(0.2, z1 - z0), y: rows.reduce((s, r) => s + r.y, 0) / rows.length });
      }
      if (!wing.found) {
        if (S && isFinite(S.z)) Object.assign(wing, { x0: -num(S.span, 1.3) / 2, x1: num(S.span, 1.3) / 2, y: num(S.y, 1.05), z: num(S.z, tailZ - 0.35), chord: num(S.chord, 0.3) });
        else { // integrated spoiler at the trailing edge of the deck
          const zw = tailZ - 0.3; const k = clamp(Math.round((zw - F.z0) / F.h), 0, F.nz - 1); const ic = Math.round((0 - F.x0) / F.h);
          let j = F.ny - 1; while (j > 0 && !F.occ[(k * F.ny + j) * F.nx + ic]) j--;
          Object.assign(wing, { x0: -0.65, x1: 0.65, y: F.y0 + (j + 1) * F.h + 0.03, z: zw, chord: 0.28 });
        }
      }
      if (!wing.hinted) Object.assign(wing, { ax: wing.x0, az: wing.z, bx: wing.x1, bz: wing.z });
      // diffuser: trailing edge of the flat floor, spanning ~62% of body width
      let wmax = 0; for (let i = 0; i < F.nx; i++) for (let k = 0; k < F.nz; k++) { let any = 0; for (let j = 0; j < F.ny && !any; j++) any = F.occ[(k * F.ny + j) * F.nx + i]; if (any) wmax = Math.max(wmax, Math.abs(F.x0 + (i + 0.5) * F.h)); }
      Object.assign(body, { x0: -0.62 * wmax, x1: 0.62 * wmax, y: 0.24, z: tailZ - 0.28 });
    }

    // ── cut-cell geometry (FAVOR): fluid volume fraction θ per 10 cm cell (27 samples) and open fraction per face (9 samples)
    function resetFaces() {
      AXf.fill(1); AYf.fill(1); AZf.fill(1);
      for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) { AXf[(k * NY + j) * NX + NX - 1] = 0; }
      for (let k = 0; k < NZ; k++) for (let i = 0; i < NX; i++) { AYf[(k * NY + NY - 1) * NX + i] = 0; }
      for (let c = (NZ - 1) * NX * NY; c < N; c++) AZf[c] = 0;
    }
    function* coarseFromFine(F) {
      solid.fill(0); act.fill(1); theta.fill(1); resetFaces();
      const occ = (x, y, z) => { const fi = Math.floor((x - F.x0) / F.h), fj = Math.floor((y - F.y0) / F.h), fk = Math.floor((z - F.z0) / F.h); return (fi >= 0 && fj >= 0 && fk >= 0 && fi < F.nx && fj < F.ny && fk < F.nz) ? F.occ[(fk * F.ny + fj) * F.nx + fi] : 0; };
      const i0 = clamp(Math.floor((F.x0 - G.x0) / H) - 1, 0, NX - 1), i1 = clamp(Math.ceil((F.x0 + F.nx * F.h - G.x0) / H) + 1, 0, NX - 1);
      const j1 = clamp(Math.ceil((F.y0 + F.ny * F.h - G.y0) / H) + 1, 0, NY - 1);
      const k0 = clamp(Math.floor((F.z0 - G.z0) / H) - 1, 0, NZ - 1), k1 = clamp(Math.ceil((F.z0 + F.nz * F.h - G.z0) / H) + 1, 0, NZ - 1);
      const o3 = [-H / 3, 0, H / 3];
      for (let k = k0; k <= k1; k++) {
        for (let j = 0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
          const x = G.x0 + (i + 0.5) * H, y = G.y0 + (j + 0.5) * H, z = G.z0 + (k + 0.5) * H; const c = (k * NY + j) * NX + i;
          let n = 0; for (const a of o3) for (const b of o3) for (const d of o3) n += occ(x + a, y + b, z + d);
          theta[c] = 1 - n / 27;
          let fx = 0, fy = 0, fz = 0;
          for (const a of o3) for (const b of o3) { fx += occ(x + H / 2, y + a, z + b); fy += occ(x + a, y + H / 2, z + b); fz += occ(x + a, y + b, z + H / 2); }
          if (i < NX - 1) AXf[c] = 1 - fx / 9; if (j < NY - 1) AYf[c] = 1 - fy / 9; if (k < NZ - 1) AZf[c] = 1 - fz / 9;
        }
        if (over()) yield;
      }
      for (let c = 0; c < N; c++) { act[c] = theta[c] > 0.02 ? 1 : 0; solid[c] = theta[c] < 0.5 ? 1 : 0; }
      yield;
      // a face is open only between two active cells
      const sxy = NX * NY;
      for (let c = 0; c < N; c++) {
        if (!act[c]) { AXf[c] = AYf[c] = AZf[c] = 0; if (c % NX > 0) AXf[c - 1] = 0; if (((c / NX) | 0) % NY > 0) AYf[c - NX] = 0; if (c >= sxy) AZf[c - sxy] = 0; }
      }
    }

    // ── SOR sweep on a level (cut-cell Laplacian: Σ a_f (φ_nb − φ_c) = 0) ──
    function sweep(Lv, omega, kA = 1, kB = Lv.nz - 1) { // slabs kA…kB−1 (a full sweep by default; chunks keep the order)
      const { ny, nx, phi, act: A, AX, AY, AZ, full } = Lv; const sxy = nx * ny; let maxd = 0;
      for (let k = kA; k < kB; k++) {
        for (let j = 0; j < ny; j++) {
          let c = (k * ny + j) * nx;
          for (let i = 0; i < nx; i++, c++) {
            if (full[c]) { // all six faces open: the stencil below with a_f = 1. The cell updated just before (c − 1) is
              // summed last, so each update waits on it for fewer operations (Gauss–Seidel is latency-bound): ~2× faster
              const p = phi[c], d = (phi[c + 1] + phi[c - nx] + phi[c + nx] + phi[c - sxy] + phi[c + sxy] + phi[c - 1]) * (1 / 6) - p; phi[c] = p + omega * d;
              if (d > maxd) maxd = d; else if (-d > maxd) maxd = -d;
              continue;
            }
            if (!A[c]) continue;
            let s = 0, n = 0, a;
            if (i > 0 && (a = AX[c - 1]) > 0) { s += a * phi[c - 1]; n += a; }
            if ((a = AX[c]) > 0) { s += a * phi[c + 1]; n += a; }
            if (j > 0 && (a = AY[c - nx]) > 0) { s += a * phi[c - nx]; n += a; }
            if ((a = AY[c]) > 0) { s += a * phi[c + nx]; n += a; }
            if ((a = AZ[c - sxy]) > 0) { s += a * phi[c - sxy]; n += a; }
            if ((a = AZ[c]) > 0) { s += a * phi[c + sxy]; n += a; }
            if (n < 1e-6) continue;
            const d = s / n - phi[c]; phi[c] += omega * d;
            if (d > maxd) maxd = d; else if (-d > maxd) maxd = -d;
          }
        }
      }
      return maxd;
    }
    // 2:1 restriction of the cut-cell geometry (volume fraction = mean, face fraction = mean of the 4 sub-faces)
    function restrictLevel(L) {
      const nx = L.nx >> 1, ny = L.ny >> 1, nz = L.nz >> 1, n = nx * ny * nz; const sx = L.nx, sy = L.ny;
      const th = new Float32Array(n), A = new Uint8Array(n), AX = new Float32Array(n), AY = new Float32Array(n), AZ = new Float32Array(n);
      const idx = (i, j, k) => (k * sy + j) * sx + i;
      for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const c = (k * ny + j) * nx + i; let t = 0, ax = 0, ay = 0, az = 0;
        for (let q = 0; q < 8; q++) t += L.th[idx(2 * i + (q & 1), 2 * j + ((q >> 1) & 1), 2 * k + (q >> 2))];
        for (let q = 0; q < 4; q++) {
          const a = q & 1, b = q >> 1;
          ax += i < nx - 1 ? L.AX[idx(2 * i + 1, 2 * j + a, 2 * k + b)] : 0;
          ay += j < ny - 1 ? L.AY[idx(2 * i + a, 2 * j + 1, 2 * k + b)] : 0;
          az += k < nz - 1 ? L.AZ[idx(2 * i + a, 2 * j + b, 2 * k + 1)] : 0;
        }
        th[c] = t / 8; A[c] = th[c] > 0.02 ? 1 : 0; AX[c] = ax / 4; AY[c] = ay / 4; AZ[c] = az / 4;
      }
      return { nx, ny, nz, th, act: A, AX, AY, AZ };
    }
    // cells with all six faces fully open (the free stream, most of the domain) take the plain 7-point stencil in sweep()
    function markFull(L) {
      const { nx, ny, nz, act: A, AX, AY, AZ } = L, sxy = nx * ny, full = new Uint8Array(nx * ny * nz);
      for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny; j++) for (let i = 1; i < nx; i++) {
        const c = (k * ny + j) * nx + i;
        if (A[c] && AX[c - 1] === 1 && AX[c] === 1 && AY[c - nx] === 1 && AY[c] === 1 && AZ[c - sxy] === 1 && AZ[c] === 1) full[c] = 1;
      }
      L.full = full; return L;
    }

    // ── Biot–Savart (regularised) for a straight vortex segment a→b, unit circulation; accumulates into o[0..2] ──
    function seg(px, py, pz, ax, ay, az, bx, by, bz, rc, o) {
      const r1x = px - ax, r1y = py - ay, r1z = pz - az, r2x = px - bx, r2y = py - by, r2z = pz - bz;
      const r0x = bx - ax, r0y = by - ay, r0z = bz - az;
      const cxv = r1y * r2z - r1z * r2y, cyv = r1z * r2x - r1x * r2z, czv = r1x * r2y - r1y * r2x;
      const n1 = Math.sqrt(r1x * r1x + r1y * r1y + r1z * r1z), n2 = Math.sqrt(r2x * r2x + r2y * r2y + r2z * r2z);
      if (n1 < 1e-6 || n2 < 1e-6) return;
      const r0sq = r0x * r0x + r0y * r0y + r0z * r0z;
      const dot = r0x * (r1x / n1 - r2x / n2) + r0y * (r1y / n1 - r2y / n2) + r0z * (r1z / n1 - r2z / n2);
      const den = cxv * cxv + cyv * cyv + czv * czv + rc * rc * r0sq;
      const K = dot / (4 * Math.PI * den);
      o[0] += K * cxv; o[1] += K * cyv; o[2] += K * czv;
    }
    // U-vortex for a DOWNFORCE surface: legs come from +∞ into the right tip, bound vortex right→left, leg out to +∞
    // + its mirror image below the moving ground (y → −y, reversed sense) so the floor is a stream surface
    // bound vortex from the right tip B (bx,bz) to the left tip A (ax,az) — under yaw the bound vortex is skewed with the
    // car while the trailing legs follow the free stream (+z)
    function uVortex(px, py, pz, sv, rise, rcB, rcT, o) {
      const FAR = 40; const yF = sv.y + rise * FAR, y = sv.y;
      const ax = num(sv.ax, sv.x0), az = num(sv.az, sv.z), bx = num(sv.bx, sv.x1), bz = num(sv.bz, sv.z);
      seg(px, py, pz, bx, yF, bz + FAR, bx, y, bz, rcT, o);
      seg(px, py, pz, bx, y, bz, ax, y, az, rcB, o);
      seg(px, py, pz, ax, y, az, ax, yF, az + FAR, rcT, o);
      seg(px, py, pz, bx, -y, bz, bx, -yF, bz + FAR, rcT, o);
      seg(px, py, pz, ax, -y, az, bx, -y, bz, rcB, o);
      seg(px, py, pz, ax, -yF, az + FAR, ax, -y, az, rcT, o);
    }
    const _o = [0, 0, 0];
    function* bakeVortices() {
      for (let k = 0; k < NZ; k++) {
        if (over()) yield;
        const z = G.z0 + (k + 0.5) * H;
        for (let j = 0; j < NY; j++) {
          const y = G.y0 + (j + 0.5) * H;
          for (let i = 0; i < NX; i++) {
            const x = G.x0 + (i + 0.5) * H; const o = ((k * NY + j) * NX + i) * BCH;
            _o[0] = _o[1] = _o[2] = 0; uVortex(x, y, z, wing, 0.05, Math.max(0.1, wing.chord * 0.5), 0.1, _o);
            base[o + 6] = _o[0]; base[o + 7] = _o[1]; base[o + 8] = _o[2];
            _o[0] = _o[1] = _o[2] = 0; uVortex(x, y, z, body, 0.04, 0.2, 0.16, _o);
            base[o + 9] = _o[0]; base[o + 10] = _o[1]; base[o + 11] = _o[2];
          }
        }
      }
    }

    // ── derive velocity / wake / turbulence / Cp from the converged potential ──
    function* derive(phi) {
      const sxy = NX * NY;
      // cell velocity = open-fraction-weighted mean of the face gradients (closed faces carry no flux)
      const wavg = (a0, g0, a1, g1) => (a0 + a1 > 1e-6 ? (a0 * g0 + a1 * g1) / (a0 + a1) : 0);
      for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
        if (i === 0 && j === 0 && over()) yield;
        const c = (k * NY + j) * NX + i, o = c * BCH;
        if (!act[c]) { base[o] = base[o + 1] = base[o + 2] = 0; continue; }
        const ax0 = i > 0 ? AXf[c - 1] : 0, ax1 = AXf[c], ay0 = j > 0 ? AYf[c - NX] : 0, ay1 = AYf[c];
        base[o] = wavg(ax0, ax0 > 0 ? (phi[c] - phi[c - 1]) * IH : 0, ax1, ax1 > 0 ? (phi[c + 1] - phi[c]) * IH : 0);
        base[o + 1] = wavg(ay0, ay0 > 0 ? (phi[c] - phi[c - NX]) * IH : 0, ay1, ay1 > 0 ? (phi[c + NX] - phi[c]) * IH : 0);
        if (k === 0) base[o + 2] = (phi[c + sxy] - phi[c]) * IH;
        else if (k === NZ - 1) base[o + 2] = (phi[c] - phi[c - sxy]) * IH;
        else { const az0 = AZf[c - sxy], az1 = AZf[c]; base[o + 2] = wavg(az0, az0 > 0 ? (phi[c] - phi[c - sxy]) * IH : 0, az1, az1 > 0 ? (phi[c + sxy] - phi[c]) * IH : 0); }
      }
      yield;
      // base footprint (rear-facing, near-vertical closing faces of long columns) on the fine grid
      const F = fine; const bx = [], by = [], bzE = [];
      if (F) {
        const zEnd = new Float32Array(F.nx * F.ny).fill(NaN), zSt = new Float32Array(F.nx * F.ny).fill(NaN);
        for (let j = 0; j < F.ny; j++) for (let i = 0; i < F.nx; i++) {
          for (let k = F.nz - 1; k >= 0; k--) if (F.occ[(k * F.ny + j) * F.nx + i]) { zEnd[j * F.nx + i] = F.z0 + (k + 1) * F.h; break; }
          for (let k = 0; k < F.nz; k++) if (F.occ[(k * F.ny + j) * F.nx + i]) { zSt[j * F.nx + i] = F.z0 + k * F.h; break; }
        }
        for (let j = 0; j < F.ny; j++) for (let i = 0; i < F.nx; i++) {
          const e = zEnd[j * F.nx + i]; if (e !== e) continue;
          if (e - zSt[j * F.nx + i] < 1.0 || e < 0.5 * tailZ) continue;
          const dn = j > 0 ? zEnd[(j - 1) * F.nx + i] : NaN, up = j < F.ny - 1 ? zEnd[(j + 1) * F.nx + i] : NaN;
          const vert = (dn === dn && Math.abs(dn - e) <= 2.5 * F.h) || (up === up && Math.abs(up - e) <= 2.5 * F.h);
          if (!vert) continue;
          bx.push(F.x0 + (i + 0.5) * F.h); by.push(F.y0 + (j + 0.5) * F.h); bzE.push(e);
        }
      }
      // coarse 2D maps: distance to base footprint & nearest base z
      const dFp = new Float32Array(NX * NY), zB = new Float32Array(NX * NY), eX = new Float32Array(NX * NY), eY = new Float32Array(NX * NY);
      yield;
      for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
        if (i === 0 && over()) yield;
        const x = G.x0 + (i + 0.5) * H, y = G.y0 + (j + 0.5) * H; let best = 1e9, bz = 1e9, ex = 0, ey = 0;
        for (let q = 0; q < bx.length; q++) { const dx = x - bx[q], dy = (y < by[q] && by[q] < 0.4) ? 0 : y - by[q]; const d2 = dx * dx + dy * dy; if (d2 < best) { best = d2; bz = bzE[q]; ex = -dx; ey = -dy; } }
        const d = Math.sqrt(best); dFp[j * NX + i] = d; zB[j * NX + i] = bz; eX[j * NX + i] = d > 1e-6 ? ex / d : 0; eY[j * NX + i] = d > 1e-6 ? ey / d : 0;
      }
      // wake blend, turbulence intensity, Cp
      for (let k = 0; k < NZ; k++) {
        if (over()) yield;
        const z = G.z0 + (k + 0.5) * H;
        for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
          const c = (k * NY + j) * NX + i, o = c * BCH;
          const vx = base[o], vy = base[o + 1], vz = base[o + 2];
          let cp = 1 - (vx * vx + vy * vy + vz * vz), kk = 0.002, w = 0;
          if (act[c]) {
            const dz = z - zB[j * NX + i];
            if (dz > -0.2 && bx.length) {
              const rw = 0.06 + 0.16 * Math.pow(Math.max(0, dz), 0.6);
              const wl = 1 - sstep(0, rw + 0.08, dFp[j * NX + i]);
              w = wl * sstep(-0.2, 0.06, dz);
              if (w > 0) {
                const dzp = Math.max(0, dz);
                const D = 0.22 * Math.exp(-dzp / 5) + 1.05 * Math.exp(-Math.pow(dzp / 0.85, 1.5));
                base[o] = lerp(vx, vx * 0.35, w); base[o + 1] = lerp(vy, vy * 0.35, w); base[o + 2] = lerp(vz, 1 - D, w);
                cp = lerp(Math.min(cp, 0.05), -0.30 * Math.exp(-dzp / 1.8) - 0.02, w);
                kk = Math.max(kk, w * (0.045 + 0.13 * Math.exp(-dzp / 1.6)));
              }
              // separated shear layer: a turbulent halo around the bubble that entrains outer fluid inwards (this is
              // how smoke passing the Kamm edge gets pulled down and fills the wake in real smoke photographs)
              const dzp = Math.max(0, dz), d = dFp[j * NX + i];
              const halo = (1 - sstep(rw, rw + 0.4, d)) * (1 - wl) * sstep(-0.05, 0.25, dz) * Math.exp(-dzp / 2.2);
              if (halo > 0.001) {
                const ent = 0.16 * halo; base[o] += ent * eX[j * NX + i]; base[o + 1] += ent * eY[j * NX + i];
                kk = Math.max(kk, halo * 0.085);
              }
            }
          }
          base[o + 3] = kk; base[o + 4] = cp; base[o + 5] = w;
        }
      }
      // extrapolate v, k, cp into solid cells (so trilinear samples next to the wall see slip values)
      // small cut cells (θ < 0.6) carry unreliable gradients → refill them from well-resolved neighbours
      const filled = new Uint8Array(N); for (let c = 0; c < N; c++) filled[c] = theta[c] >= 0.6 ? 1 : 0;
      const nb = [1, -1, NX, -NX, sxy, -sxy];
      for (let pass = 0; pass < 6; pass++) {
        const add = [];
        for (let c = 0; c < N; c++) {
          if ((c & 16383) === 16383 && over()) yield;
          if (filled[c]) continue;
          let n = 0, a0 = 0, a1 = 0, a2 = 0, a3 = 0, a4 = 0, a5 = 0;
          for (const d of nb) { const q = c + d; if (q < 0 || q >= N || !filled[q]) continue; const o = q * BCH; a0 += base[o]; a1 += base[o + 1]; a2 += base[o + 2]; a3 += base[o + 3]; a4 += base[o + 4]; a5 += base[o + 5]; n++; }
          if (n) { const o = c * BCH; base[o] = a0 / n; base[o + 1] = a1 / n; base[o + 2] = a2 / n; base[o + 3] = a3 / n; base[o + 4] = a4 / n; base[o + 5] = a5 / n; add.push(c); }
        }
        for (const c of add) filled[c] = 1;
      }
      // smooth the staircase signature of the 10 cm boundary out of the near-wall band (±2 cells around the body)
      const band = new Uint8Array(N);
      for (let c = 0; c < N; c++) if (solid[c]) band[c] = 3;
      for (let pass = 0; pass < 2; pass++) for (let c = 0; c < N; c++) { if ((c & 16383) === 16383 && over()) yield; if (band[c]) continue; for (const d of nb) { const q = c + d; if (q >= 0 && q < N && band[q] === 3 - pass) { band[c] = 2 - pass; break; } } }
      const tmpc = new Float32Array(N);
      for (let pass = 0; pass < 3; pass++) {
        yield;
        for (let c = 0; c < N; c++) tmpc[c] = base[c * BCH + 4];
        for (let c = 0; c < N; c++) {
          if ((c & 16383) === 16383 && over()) yield;
          if (!band[c]) continue;
          let n = 0, a = 0; for (const d of nb) { const q = c + d; if (q < 0 || q >= N) continue; a += tmpc[q]; n++; }
          base[c * BCH + 4] = 0.45 * tmpc[c] + 0.55 * a / n;
        }
      }
      // velocity: a wider, tapered band (5 layers ≈ 0.5 m) — the staircase of a 10 cm cut-cell boundary leaves a
      // cell-periodic ripple in the near-body velocity that shows as wavy streaklines 5–30 cm off curved surfaces
      // (roof, canopy); smoothing at that scale keeps the 0.5–5 m flow structure intact
      const layer = new Uint8Array(N).fill(255);
      for (let c = 0; c < N; c++) if (solid[c]) layer[c] = 0;
      for (let L = 1; L <= 5; L++) for (let c = 0; c < N; c++) { if ((c & 16383) === 16383 && over()) yield; if (layer[c] !== 255) continue; for (const d of nb) { const q = c + d; if (q >= 0 && q < N && layer[q] === L - 1) { layer[c] = L; break; } } }
      const VALPHA = [0.6, 0.6, 0.6, 0.6, 0.45, 0.3];
      const tmp = new Float32Array(N * 3);
      for (let pass = 0; pass < 3; pass++) {
        yield;
        for (let c = 0; c < N; c++) {
          const o = c * BCH; tmp[c * 3] = base[o]; tmp[c * 3 + 1] = base[o + 1]; tmp[c * 3 + 2] = base[o + 2];
        }
        for (let c = 0; c < N; c++) {
          if ((c & 16383) === 16383 && over()) yield;
          const L = layer[c]; if (L > 5) continue;
          let n = 0, a0 = 0, a1 = 0, a2 = 0;
          for (const d of nb) { const q = c + d; if (q < 0 || q >= N) continue; a0 += tmp[q * 3]; a1 += tmp[q * 3 + 1]; a2 += tmp[q * 3 + 2]; n++; }
          const al = VALPHA[L], o = c * BCH;
          base[o] = (1 - al) * tmp[c * 3] + al * a0 / n; base[o + 1] = (1 - al) * tmp[c * 3 + 1] + al * a1 / n; base[o + 2] = (1 - al) * tmp[c * 3 + 2] + al * a2 / n;
        }
      }
    }

    // ── wall-pressure extrapolation: irrotational flow over a curved wall has |v| ∝ 1/r across the streamlines, so the
    // speed at the wall is v(d)·(1 + d·κ_s), κ_s = streamwise normal curvature of the surface. κ_s is the second
    // directional derivative of the (smoothed) SDF along the local flow tangent at the wall foot point — smooth and
    // view-independent. Stored per cell as the dynamic-pressure factor K = (1 + d·κ_s)² → Cp_wall = 1 − (1 − Cp)·K.
    const wallK = new Float32Array(N).fill(1), cpwA = new Float32Array(N), wallMask = new Uint8Array(N);
    let wallList = new Int32Array(0), cpwT = new Float32Array(0), wallN = 0;
    function* bakeWallCurvature() {
      wallK.fill(1); wallMask.fill(0); wallN = 0;
      const F = fine; if (!F) return;
      const hs = 0.1, sxy = NX * NY;
      const i0 = clamp(Math.floor((F.x0 - G.x0) / H), 0, NX - 1), i1 = clamp(Math.ceil((F.x0 + F.nx * F.h - G.x0) / H), 0, NX - 1);
      const j1 = clamp(Math.ceil((F.y0 + F.ny * F.h - G.y0) / H), 0, NY - 1);
      const k0 = clamp(Math.floor((F.z0 - G.z0) / H), 0, NZ - 1), k1 = clamp(Math.ceil((F.z0 + F.nz * F.h - G.z0) / H), 0, NZ - 1);
      const done = new Uint8Array(N);
      for (let k = k0; k <= k1; k++) for (let j = 0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        if (i === i0 && j === 0 && over()) yield;
        const c = (k * NY + j) * NX + i; if (!act[c] || theta[c] < 0.5) continue;
        const x = G.x0 + (i + 0.5) * H, y = G.y0 + (j + 0.5) * H, z = G.z0 + (k + 0.5) * H;
        sample(x, y, z); const phi = out.sd; if (phi > 0.3 || phi < -0.02) continue;
        const nx = out.nx, ny = out.ny, nz = out.nz;
        const wx = x - phi * nx, wy = y - phi * ny, wz = z - phi * nz;
        const o = c * BCH; let tx = base[o], ty = base[o + 1], tz = base[o + 2];
        if (tx * tx + ty * ty + tz * tz < 0.01) { tx = 0; ty = 0; tz = 1; }
        const vn = tx * nx + ty * ny + tz * nz; tx -= vn * nx; ty -= vn * ny; tz -= vn * nz;
        const tl = Math.sqrt(tx * tx + ty * ty + tz * tz); if (tl < 1e-3) continue; tx /= tl; ty /= tl; tz /= tl;
        sample(wx, wy, wz); const p0 = out.sd;
        sample(wx + hs * tx, wy + hs * ty, wz + hs * tz); const pa = out.sd;
        sample(wx - hs * tx, wy - hs * ty, wz - hs * tz); const pb = out.sd;
        if (pa > 8 || pb > 8) continue;
        const kap = clamp((pa - 2 * p0 + pb) / (hs * hs), -3, 6);
        let f = clamp(1 + Math.max(0, phi) * kap * (1 - sstep(0.12, 0.3, phi)), 0.55, 1.6);
        // a convex edge that the flow leaves into the separated wake (Kamm edge, tail corners) cannot sustain the
        // full potential-flow suction peak: cap the curvature boost when 30 cm downstream lies in the wake
        {
          const qx = wx + 0.3 * tx + 0.1 * nx, qy = wy + 0.3 * ty + 0.1 * ny, qz = wz + 0.3 * tz + 0.1 * nz;
          const qi = clamp(Math.floor((qx - G.x0) / H), 0, NX - 1), qj = clamp(Math.floor((qy - G.y0) / H), 0, NY - 1), qk = clamp(Math.floor((qz - G.z0) / H), 0, NZ - 1);
          const wq = base[((qk * NY + qj) * NX + qi) * BCH + 5];
          if (wq > 0.05 && f > 1) f = 1 + (f - 1) * (1 - 0.75 * sstep(0.05, 0.5, wq));
        }
        wallK[c] = f * f; done[c] = 1;
      }
      // carry K into the solid / small cut cells next to the wall so the tricubic filter sees wall values
      const nb = [1, -1, NX, -NX, sxy, -sxy];
      for (let pass = 0; pass < 3; pass++) {
        const add = [];
        for (let k = k0; k <= k1; k++) for (let j = 0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
          const c = (k * NY + j) * NX + i; if (done[c] || theta[c] >= 0.5) continue;
          let n = 0, a = 0; for (const d of nb) { const q = c + d; if (q >= 0 && q < N && done[q]) { a += wallK[q]; n++; } }
          if (n) { wallK[c] = a / n; add.push(c); }
        }
        for (const c of add) done[c] = 1;
      }
      let n = 0; for (let c = 0; c < N; c++) if (done[c]) n++;
      wallList = new Int32Array(n); cpwT = new Float32Array(n); wallN = n;
      n = 0; for (let c = 0; c < N; c++) if (done[c]) { wallList[n++] = c; wallMask[c] = 1; }
    }

    // live field = mean + Γ-scaled vortex fields; Cp with Bernoulli correction for the induced velocity
    function rebuildLive(force) {
      if (!force && Math.abs(gw - liveGw) < 0.004 && Math.abs(gb - liveGb) < 0.004) return false;
      liveGw = gw; liveGb = gb;
      for (let c = 0; c < N; c++) {
        const o = c * BCH, l = c * LCH;
        const mx = base[o], my = base[o + 1], mz = base[o + 2];
        const vx = mx + gw * base[o + 6] + gb * base[o + 9], vy = my + gw * base[o + 7] + gb * base[o + 10], vz = mz + gw * base[o + 8] + gb * base[o + 11];
        live[l] = vx; live[l + 1] = vy; live[l + 2] = vz; live[l + 3] = base[o + 3];
        const cpc = base[o + 4] - Math.max(-0.6, (vx * vx + vy * vy + vz * vz) - (mx * mx + my * my + mz * mz));
        live[l + 4] = cpc;
        cpwA[c] = 1 - (1 - cpc) * wallK[c];
        const b4 = c * 4; cpBytes[b4 + 1] = clamp(Math.round((cpc + 2) / 3 * 255), 0, 255);
        cpBytes[b4 + 2] = clamp(Math.round(Math.sqrt(vx * vx + vy * vy + vz * vz) / 2 * 255), 0, 255); cpBytes[b4 + 3] = 255;
      }
      // surface-following smoothing of the wall channel inside the near-wall band (removes cut-cell blotches without
      // bleeding free-stream values onto the body)
      const nb = [1, -1, NX, -NX, NX * NY, -NX * NY];
      for (let pass = 0; pass < 3; pass++) {
        for (let q = 0; q < wallN; q++) {
          const c = wallList[q]; let a = 0, n = 0;
          for (const d of nb) { const e = c + d; if (e >= 0 && e < N && wallMask[e]) { a += cpwA[e]; n++; } }
          cpwT[q] = n ? 0.4 * cpwA[c] + 0.6 * a / n : cpwA[c];
        }
        for (let q = 0; q < wallN; q++) cpwA[wallList[q]] = cpwT[q];
      }
      for (let c = 0; c < N; c++) cpBytes[c * 4] = clamp(Math.round((cpwA[c] + 2) / 3 * 255), 0, 255);
      cpTex.needsUpdate = true; st.version++;
      return true;
    }

    function* solver() {
      // vortex lattice (unit circulation) — geometry only
      stage = 'vortex'; yield* bakeVortices(); yield;
      stage = 'solve';
      // coarse-to-fine cascade: 40 cm → 20 cm → 10 cm (each level seeds the next by trilinear prolongation)
      const prolong = function* (src, sx, sy, sz, dst, dx, dy, dz, hDst) {
        for (let k = 0; k < dz; k++) for (let j = 0; j < dy; j++) for (let i = 0; i < dx; i++) {
          if (i === 0 && j === 0 && over()) yield;
          const fx = clamp((i + 0.5) / 2 - 0.5, 0, sx - 1.001), fy = clamp((j + 0.5) / 2 - 0.5, 0, sy - 1.001), fz = clamp((k + 0.5) / 2 - 0.5, 0, sz - 1.001);
          const i0 = fx | 0, j0 = fy | 0, k0 = fz | 0, tx = fx - i0, ty = fy - j0, tz = fz - k0;
          const at = (a, b, cc) => src[((k0 + cc) * sy + j0 + b) * sx + i0 + a];
          dst[(k * dy + j) * dx + i] = lerp(lerp(lerp(at(0, 0, 0), at(1, 0, 0), tx), lerp(at(0, 1, 0), at(1, 1, 0), tx), ty), lerp(lerp(at(0, 0, 1), at(1, 0, 1), tx), lerp(at(0, 1, 1), at(1, 1, 1), tx), ty), tz);
        }
        for (const k of [0, dz - 1]) for (let j = 0; j < dy; j++) for (let i = 0; i < dx; i++) dst[(k * dy + j) * dx + i] = G.z0 + (k + 0.5) * hDst;
      };
      const L0g = markFull({ nx: NX, ny: NY, nz: NZ, th: theta, act, AX: AXf, AY: AYf, AZ: AZf }); yield;
      const L1g = markFull(restrictLevel(L0g)), L2g = markFull(restrictLevel(L1g)); yield; // NY = 30 → 15 → 7 rows (top 20 cm of level 2 is a slip wall)
      const phi2 = new Float32Array(L2g.nx * L2g.ny * L2g.nz); for (let k = 0; k < L2g.nz; k++) for (let c = 0; c < L2g.nx * L2g.ny; c++) phi2[k * L2g.nx * L2g.ny + c] = G.z0 + (k + 0.5) * 4 * H;
      const L2 = { ...L2g, phi: phi2 };
      let it = 0, r = 1;
      for (; it < 260; it++) { r = sweep(L2, 1.85); st.progress = 0.05 + 0.1 * it / 260; if (over()) yield; }
      const phi1 = new Float32Array(L1g.nx * L1g.ny * L1g.nz);
      yield* prolong(phi2, L2g.nx, L2g.ny, L2g.nz, phi1, L1g.nx, L1g.ny, L1g.nz, 2 * H);
      const L1 = { ...L1g, phi: phi1 };
      for (it = 0; it < 180; it++) { r = sweep(L1, 1.9); st.iters[0] = it + 1; st.resid = r; st.progress = 0.15 + 0.2 * it / 180; if (over()) yield; }
      const phi = new Float32Array(N);
      yield* prolong(phi1, L1g.nx, L1g.ny, L1g.nz, phi, NX, NY, NZ, H);
      yield;
      const L0 = { ...L0g, phi };
      // ω ≈ the SOR optimum for this grid (Jacobi radius ≈ 0.998 → 1.87); stops once converged to float32 round-off: the
      // largest update levels off at ≈ 1e-5 after ~65 sweeps (φ ≈ z, up to 10), further sweeps only stir the last bit
      for (it = 0; it < FINE_SWEEPS; it++) {
        r = 0; for (let k = 1; k < NZ - 1; k += 32) { r = Math.max(r, sweep(L0, 1.87, k, Math.min(NZ - 1, k + 32))); if (over()) yield; }
        st.iters[1] = it + 1; st.resid = r; st.progress = 0.35 + 0.55 * it / FINE_SWEEPS;
        if (r < 2e-5) break;
      }
      stage = 'derive'; yield* derive(phi); yield;
      stage = 'wall'; yield* bakeWallCurvature(); yield;
      stage = 'live'; rebuildLive(true); baseOK = true;
      st.cpValid = 1; st.progress = 1; st.phase = 'ready';
    }

    // one job = capture → SDF → cut cells → solve → derive, resumed every frame by step(). Until it lands, smoke and the
    // pressure map keep serving the previous solution (soft) — only the SDF (the car's shape) switches when it is ready.
    function* job(car, soft, hint) {
      const t0 = performance.now();
      stage = 'capture';
      let F = car ? yield* capture(car) : null;
      st.source = F ? 'capture' : 'analytic';
      if (!F) F = analyticFine();
      stage = 'sdf'; yield* buildSDF(F);
      fine = F; noseZ = F.noseZ; tailZ = F.tailZ;
      stage = 'setup'; yield;
      Object.assign(wing, { found: false, hinted: false }); detectWing(F, F.nSolid && st.source === 'capture' ? hint : null); yield;
      baseOK = false; clearFree(soft); yield;
      yield* coarseFromFine(F);
      if (!soft) {
        // provisional field: freestream everywhere, zero inside solids (particles use the SDF projection meanwhile)
        for (let c = 0; c < N; c++) if (solid[c]) { const o = c * BCH; base[o + 2] = 0; }
        rebuildLive(true); yield;
      }
      st.phase = 'solving';
      yield* solver();
      st.ms.total = performance.now() - t0;
    }
    function begin(car, soft, hint) {
      soft = !!soft && st.cpValid > 0;
      st.phase = 'capturing'; st.progress = 0; st.iters = [0, 0]; if (!soft) st.cpValid = 0;
      for (const k of ['capture', 'captureWall', 'sdf', 'setup', 'vortex', 'solve', 'derive', 'wall', 'live', 'maxStep']) st.ms[k] = 0;
      gen = job(car, soft, hint); stage = 'capture'; st.captures = (st.captures || 0) + 1;
    }
    // run the job for ~budgetMs of this frame (the SOR sweeps for sorFrac of it); work time is booked per stage (st.ms)
    // and the longest slice is kept
    function step(budgetMs, sorFrac = 1) {
      if (!gen) return;
      const t0 = performance.now(); deadline = t0 + budgetMs; sorDeadline = t0 + budgetMs * sorFrac;
      try {
        while (!over()) {
          const a = performance.now(), sg = stage, r = gen.next(); st.ms[sg] = (st.ms[sg] || 0) + performance.now() - a;
          if (r.done) { gen = null; break; }
        }
      } catch (e) { console.warn('[FGalleria] flow solver error:', e && e.message); gen = null; st.phase = 'ready'; }
      st.ms.maxStep = Math.max(st.ms.maxStep || 0, performance.now() - t0);
    }
    function reset() { gen = null; fine = null; st.phase = 'none'; wallK.fill(1); wallMask.fill(0); wallN = 0; clearFree(); baseOK = true; }
    // the live field follows the circulation (wing angle) at up to 10 Hz: a rebuild costs ~5 ms, and the slow-motion
    // smoke cannot show faster changes during the ~0.35 s wing swing
    let liveAt = -1e9;
    function setCirculation(a, b) {
      gw = a; gb = b; if (gen || !baseOK || performance.now() - liveAt < 100) return false;
      const r = rebuildLive(false); if (r) liveAt = performance.now(); return r;
    }

    // ── hot path: sample live field (trilinear) + fine SDF (trilinear value & gradient) ──
    const out = { vx: 0, vy: 0, vz: 1, k: 0.002, cp: 0, sd: 9, nx: 0, ny: 1, nz: 0 };
    const GX0 = G.x0, GY0 = G.y0, GZ0 = G.z0, DX = LCH, DY = NX * LCH, DZ = NX * NY * LCH;
    function sample(x, y, z) {
      let fx = (x - GX0) * IH - 0.5, fy = (y - GY0) * IH - 0.5, fz = (z - GZ0) * IH - 0.5;
      if (fx < 0 || fz < 0 || fx >= NX - 1 || fz >= NZ - 1 || fy >= NY - 1) { out.vx = 0; out.vy = 0; out.vz = 1; out.k = 0.002; out.cp = 0; }
      else {
        if (fy < 0) fy = 0;
        const i0 = fx | 0, j0 = fy | 0, k0 = fz | 0, tx = fx - i0, ty = fy - j0, tz = fz - k0;
        const sx = 1 - tx, sy = 1 - ty, sz = 1 - tz;
        const c = ((k0 * NY + j0) * NX + i0) * LCH;
        const w000 = sx * sy * sz, w100 = tx * sy * sz, w010 = sx * ty * sz, w110 = tx * ty * sz, w001 = sx * sy * tz, w101 = tx * sy * tz, w011 = sx * ty * tz, w111 = tx * ty * tz;
        const c1 = c + DX, c2 = c + DY, c3 = c + DY + DX, c4 = c + DZ, c5 = c + DZ + DX, c6 = c + DZ + DY, c7 = c + DZ + DY + DX;
        const L = live;
        out.vx = w000 * L[c] + w100 * L[c1] + w010 * L[c2] + w110 * L[c3] + w001 * L[c4] + w101 * L[c5] + w011 * L[c6] + w111 * L[c7];
        out.vy = w000 * L[c + 1] + w100 * L[c1 + 1] + w010 * L[c2 + 1] + w110 * L[c3 + 1] + w001 * L[c4 + 1] + w101 * L[c5 + 1] + w011 * L[c6 + 1] + w111 * L[c7 + 1];
        out.vz = w000 * L[c + 2] + w100 * L[c1 + 2] + w010 * L[c2 + 2] + w110 * L[c3 + 2] + w001 * L[c4 + 2] + w101 * L[c5 + 2] + w011 * L[c6 + 2] + w111 * L[c7 + 2];
        out.k = w000 * L[c + 3] + w100 * L[c1 + 3] + w010 * L[c2 + 3] + w110 * L[c3 + 3] + w001 * L[c4 + 3] + w101 * L[c5 + 3] + w011 * L[c6 + 3] + w111 * L[c7 + 3];
        out.cp = w000 * L[c + 4] + w100 * L[c1 + 4] + w010 * L[c2 + 4] + w110 * L[c3 + 4] + w001 * L[c4 + 4] + w101 * L[c5 + 4] + w011 * L[c6 + 4] + w111 * L[c7 + 4];
      }
      // fine SDF
      out.sd = 9;
      const F = fine; if (!F) return out;
      let gx = (x - F.x0) / F.h - 0.5, gy = (y - F.y0) / F.h - 0.5, gz = (z - F.z0) / F.h - 0.5;
      if (gx < 0 || gz < 0 || gx >= F.nx - 1 || gz >= F.nz - 1 || gy >= F.ny - 1) return out;
      if (gy < 0) gy = 0;
      const i0 = gx | 0, j0 = gy | 0, k0 = gz | 0, tx = gx - i0, ty = gy - j0, tz = gz - k0;
      const S = F.sdf, fnx = F.nx, fsxy = F.nx * F.ny;
      const b = (k0 * F.ny + j0) * fnx + i0;
      const d000 = S[b], d100 = S[b + 1], d010 = S[b + fnx], d110 = S[b + fnx + 1], d001 = S[b + fsxy], d101 = S[b + fsxy + 1], d011 = S[b + fsxy + fnx], d111 = S[b + fsxy + fnx + 1];
      const x00 = d000 + (d100 - d000) * tx, x10 = d010 + (d110 - d010) * tx, x01 = d001 + (d101 - d001) * tx, x11 = d011 + (d111 - d011) * tx;
      const y0 = x00 + (x10 - x00) * ty, y1 = x01 + (x11 - x01) * ty;
      out.sd = y0 + (y1 - y0) * tz;
      // every caller reads the normal only within 0.3 m of the wall
      if (out.sd > 0.5) { out.nx = 0; out.ny = 1; out.nz = 0; return out; }
      // gradient: trilinear blend of the per-cell central differences (continuous across cells)
      let ddx, ddy, ddz;
      const Gr = F.grad;
      if (Gr) {
        const sx = 1 - tx, sy = 1 - ty, sz = 1 - tz;
        const w0 = sx * sy * sz, w1 = tx * sy * sz, w2 = sx * ty * sz, w3 = tx * ty * sz, w4 = sx * sy * tz, w5 = tx * sy * tz, w6 = sx * ty * tz, w7 = tx * ty * tz;
        const q0 = b * 3, q1 = q0 + 3, q2 = (b + fnx) * 3, q3 = q2 + 3, q4 = (b + fsxy) * 3, q5 = q4 + 3, q6 = (b + fsxy + fnx) * 3, q7 = q6 + 3;
        ddx = w0 * Gr[q0] + w1 * Gr[q1] + w2 * Gr[q2] + w3 * Gr[q3] + w4 * Gr[q4] + w5 * Gr[q5] + w6 * Gr[q6] + w7 * Gr[q7];
        ddy = w0 * Gr[q0 + 1] + w1 * Gr[q1 + 1] + w2 * Gr[q2 + 1] + w3 * Gr[q3 + 1] + w4 * Gr[q4 + 1] + w5 * Gr[q5 + 1] + w6 * Gr[q6 + 1] + w7 * Gr[q7 + 1];
        ddz = w0 * Gr[q0 + 2] + w1 * Gr[q1 + 2] + w2 * Gr[q2 + 2] + w3 * Gr[q3 + 2] + w4 * Gr[q4 + 2] + w5 * Gr[q5 + 2] + w6 * Gr[q6 + 2] + w7 * Gr[q7 + 2];
      } else {
        ddx = lerp(lerp(d100 - d000, d110 - d010, ty), lerp(d101 - d001, d111 - d011, ty), tz);
        ddy = lerp(lerp(d010 - d000, d110 - d100, tx), lerp(d011 - d001, d111 - d101, tx), tz);
        ddz = lerp(lerp(d001 - d000, d101 - d100, tx), lerp(d011 - d010, d111 - d110, tx), ty);
      }
      const il = 1 / (Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz) + 1e-9);
      out.nx = ddx * il; out.ny = ddy * il; out.nz = ddz * il;
      return out;
    }

    clearFree();
    return {
      G, st, cpTex, wing, body, out, sample, begin, step, reset, setCirculation, includeMesh,
      get fine() { return fine; }, get noseZ() { return noseZ; }, get tailZ() { return tailZ; },
      get busy() { return !!gen; },
    };
  }

  // ════════════════════════════════════════ synthetic turbulence (Kraichnan) ════════════════════════════════════════
  // cos(x) to ≈ 1e-8: range reduction in turns, then an even Taylor polynomial on [0, π/2]. About 2× faster than Math.cos
  // in the smoke's inner loop (14 modes per velocity sample, thousands of samples per frame); the error is invisible.
  const ITAU = 1 / TAU;
  function fcos(x) {
    let t = x * ITAU; t -= Math.floor(t + 0.5);
    if (t < 0) t = -t;
    let s = 1; if (t > 0.25) { t = 0.5 - t; s = -1; }
    const u = t * TAU, u2 = u * u;
    return s * (1 + u2 * (-1 / 2 + u2 * (1 / 24 + u2 * (-1 / 720 + u2 * (1 / 40320 + u2 * (-1 / 3628800 + u2 / 479001600))))));
  }
  function createTurbulence(nModes = 14, seed = 11) {
    const R = rng(seed); const kx = new Float32Array(nModes), ky = new Float32Array(nModes), kz = new Float32Array(nModes);
    const ax = new Float32Array(nModes), ay = new Float32Array(nModes), az = new Float32Array(nModes), ph = new Float32Array(nModes), om = new Float32Array(nModes);
    const kmin = TAU / 2.2, kmax = TAU / 0.45; let e = 0; // smallest resolved eddy ≈ 45 cm (≥ 6 streak samples per wavelength)
    for (let m = 0; m < nModes; m++) {
      const km = kmin * Math.pow(kmax / kmin, m / (nModes - 1));
      const u = R() * 2 - 1, th = R() * TAU, s = Math.sqrt(1 - u * u);
      const dx = s * Math.cos(th), dy = s * Math.sin(th), dz = u;
      // random unit vector ⟂ k  (divergence-free mode)
      let px = R() - 0.5, py = R() - 0.5, pz = R() - 0.5; const d = px * dx + py * dy + pz * dz; px -= d * dx; py -= d * dy; pz -= d * dz;
      const pl = 1 / (Math.hypot(px, py, pz) + 1e-9); const amp = Math.pow(km / kmin, -1 / 3);
      kx[m] = dx * km; ky[m] = dy * km; kz[m] = dz * km; ax[m] = px * pl * amp; ay[m] = py * pl * amp; az[m] = pz * pl * amp;
      ph[m] = R() * TAU; om[m] = 0.18 * km; e += amp * amp;
    }
    const norm = Math.sqrt(6 / e); for (let m = 0; m < nModes; m++) { ax[m] *= norm; ay[m] *= norm; az[m] *= norm; }
    const o = { x: 0, y: 0, z: 0 };
    // x' = x − ẑ·s (frozen turbulence convected a distance s), τ = decorrelation "time"
    o.eval = (x, y, z, s, tau) => {
      let ux = 0, uy = 0, uz = 0; const zz = z - s;
      for (let m = 0; m < nModes; m++) { const c = fcos(kx[m] * x + ky[m] * y + kz[m] * zz + ph[m] + om[m] * tau); ux += ax[m] * c; uy += ay[m] * c; uz += az[m] * c; }
      o.x = ux; o.y = uy; o.z = uz; return o;
    };
    return o;
  }

  // ════════════════════════════════════════ SMOKE (streaklines) ════════════════════════════════════════
  const SMOKE_VS = /* glsl */`
    attribute vec4 iP; attribute vec4 iA; attribute vec4 iB; attribute vec4 iC; attribute vec4 dA; attribute vec4 dB;
    uniform vec2 uRes; uniform float uW0, uWGrow, uMinPx, uTint, uGain, uDashP, uDashAmt, uSpacing, uM, uSideGain, uLaser, uLaserZ, uFade;
    varying vec3 vCol; varying float vA; varying float vSide;
    ${GLSL_RAMP}
    float fgHash(float n) { return fract(sin(n * 12.9898 + 4.1414) * 43758.5453); }
    void main() {
      float t = position.x, side = position.y;
      vec3 A = iA.xyz, B = iB.xyz; vec3 sg = B - A; float segLen = length(sg);
      vec4 d = mix(dA, dB, t);
      // cubic Hermite through the streakline (tangents = neighbour chords rescaled to this segment's length, so
      // unevenly stretched segments never overshoot): smooth filaments instead of polylines
      vec3 d0 = B - iP.xyz, d1 = iC.xyz - A; float l0 = length(d0), l1 = length(d1);
      vec3 m1 = l0 > 1e-5 ? d0 * (segLen / l0) : sg, m2 = l1 > 1e-5 ? d1 * (segLen / l1) : sg;
      // at a sharp kink (turbulent wake, particles doubling back) the cubic would loop inside the segment and the
      // screen-space ribbon would fold into a bright star — fall back to the straight chord there
      float kinkFade = 1.0;
      if (segLen > 1e-6) {
        float kink = min(dot(m1, sg), dot(m2, sg)) / (segLen * segLen);
        float lin = 1.0 - smoothstep(0.25, 0.7, kink);
        m1 = mix(m1, sg, lin); m2 = mix(m2, sg, lin);
        // filaments that double back on themselves are smoke being torn up in the wake: they read as diffuse haze in
        // real photographs, not as crisp lines, so they are dimmed
        kinkFade = mix(0.3, 1.0, smoothstep(-0.3, 0.5, kink));
      }
      float t2 = t * t, t3 = t2 * t;
      vec3 P = (2.0 * t3 - 3.0 * t2 + 1.0) * A + (t3 - 2.0 * t2 + t) * m1 + (3.0 * t2 - 2.0 * t3) * B + (t3 - t2) * m2;
      vec3 T = (6.0 * t2 - 6.0 * t) * A + (3.0 * t2 - 4.0 * t + 1.0) * m1 + (6.0 * t - 6.0 * t2) * B + (3.0 * t2 - 2.0 * t) * m2;
      if (dot(T, T) < 1e-10) T = sg; if (dot(T, T) < 1e-10) T = vec3(0.0, 0.0, 1.0);
      vec4 c0 = projectionMatrix * modelViewMatrix * vec4(P, 1.0);
      vec4 c1 = projectionMatrix * modelViewMatrix * vec4(P + normalize(T) * 0.02, 1.0);
      vec2 s0 = c0.xy / c0.w * uRes, s1 = c1.xy / c1.w * uRes;
      vec2 dir = s1 - s0; float dl = length(dir); dir = dl > 1e-5 ? dir / dl : vec2(1.0, 0.0);
      vec2 nrm = vec2(-dir.y, dir.x);
      float wf = 1.0 + uWGrow * min(d.y, 6.0); float wWorld = uW0 * wf;
      float pxW = wWorld * projectionMatrix[1][1] * uRes.y * 0.5 / max(c0.w, 1e-3);
      float drawW = max(pxW, uMinPx);
      c0.xy += nrm * side * drawW / uRes * c0.w;
      gl_Position = c0;
      float noz = floor((float(gl_InstanceID) + 1.0) / uM);
      float h1 = fgHash(noz);
      float alive = step(1e-4, dA.w) * step(1e-4, dB.w);
      float a = d.w * alive * kinkFade;
      float dilute = clamp(uSpacing / max(segLen, 1e-4), 0.0, 1.0);
      a *= pow(dilute, 0.8) * (1.0 - smoothstep(0.5, 0.9, segLen)) * smoothstep(0.0, 0.3 * uSpacing, segLen);
      float dash = 0.5 + 0.5 * cos(6.2831853 * mod(d.z, 8192.0) / uDashP);
      float pulse = mix(1.0 - uDashAmt, 1.0, dash * dash * dash);
      float isSide = step(8191.5, max(dA.z, dB.z));
      float lane = mix(1.0, uSideGain * 0.8, isSide);
      vec3 col = mix(vec3(1.0), fgCpRamp(d.x), uTint);
      float las = uLaser * exp(-pow((P.z - uLaserZ) / 0.045, 2.0));
      vCol = col * uGain * pulse * (0.85 + 0.3 * h1) * lane + vec3(0.15, 1.0, 0.35) * las * 5.0;
      vA = a * (pxW / drawW) * uFade * (1.0 + las * 2.0) * step(0.02, lane) / (1.0 + 0.85 * (wf - 1.0));
      vSide = side;
    }`;
  const SMOKE_FS = /* glsl */`
    varying vec3 vCol; varying float vA; varying float vSide;
    void main() {
      float a = vA * exp(-vSide * vSide * 2.6);
      if (a < 0.0015) discard;
      gl_FragColor = vec4(vCol, a);
    }`;
  const MOTE_VS = /* glsl */`
    attribute vec4 mP; attribute vec4 mV;
    uniform vec2 uRes; uniform float uShutter, uW, uMinPx, uGain, uFade;
    varying float vA; varying float vSide;
    void main() {
      float t = position.x, side = position.y;
      vec3 A = mP.xyz, B = mP.xyz - mV.xyz * uShutter;
      vec3 P = mix(A, B, t);
      vec4 c0 = projectionMatrix * modelViewMatrix * vec4(P, 1.0);
      vec4 ca = projectionMatrix * modelViewMatrix * vec4(A, 1.0), cb = projectionMatrix * modelViewMatrix * vec4(B + vec3(0.0, 0.0, -1e-3), 1.0);
      vec2 dir = ca.xy / ca.w * uRes - cb.xy / cb.w * uRes; float dl = length(dir); dir = dl > 1e-4 ? dir / dl : vec2(1.0, 0.0);
      vec2 nrm = vec2(-dir.y, dir.x);
      float pxW = uW * projectionMatrix[1][1] * uRes.y * 0.5 / max(c0.w, 1e-3);
      float drawW = max(pxW, uMinPx);
      // extend the streak ends by half a width so short streaks read as round dots
      c0.xy += nrm * side * drawW / uRes * c0.w + dir * (t < 0.5 ? 1.0 : -1.0) * drawW * 0.5 / uRes * c0.w;
      gl_Position = c0;
      float len = length(mV.xyz) * uShutter;
      vA = mV.w * uGain * uFade * (pxW / drawW) / (1.0 + len * 8.0);
      vSide = side;
    }`;
  const MOTE_FS = /* glsl */`
    varying float vA; varying float vSide;
    void main() { float a = vA * exp(-vSide * vSide * 2.4); if (a < 0.001) discard; gl_FragColor = vec4(vec3(0.82, 0.9, 1.0), a); }`;

  // ribbon strip: `sub` sections along t ∈ [0,1] × side ±1 (x = t, y = side)
  function quadGeo(sub = 1) {
    const g = new THREE.InstancedBufferGeometry(); const pos = [], idx = [];
    for (let i = 0; i <= sub; i++) pos.push(i / sub, -1, 0, i / sub, 1, 0);
    for (let i = 0; i < sub; i++) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 2, a + 3, a + 1); }
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    return g;
  }

  // streak samples per nozzle by FRender quality level (renderer.__fq.level). Fewer samples are spaced wider, so every
  // level shows the same ≈ 12 m of streakline; ultra / high keep the full 176 × 7 cm.
  const SMOKE_M = { ultra: 176, high: 176, medium: 96, low: 48 };
  function createSmoke(flow, turb, level) {
    // centre plane: 26 tubes (the classic side-view smoke photograph); six lateral planes of 12 for the 3D views
    const MMAX = 176, DS0 = 0.07;
    let M = MMAX, DS = DS0;
    const noz = [];
    for (let r = 0; r < 26; r++) noz.push({ x: 0, y: 0.065 + r * (1.72 - 0.065) / 25, lane: 0 });
    RAKE_COLS.filter(x => x !== 0).forEach((x, c) => {
      for (let r = 0; r < 12; r++) noz.push({ x, y: clamp(0.09 + r * 0.142 + ((c * 5) % 6) / 6 * 0.07, 0.07, 1.72), lane: 1 });
    });
    const COLS = [...new Set(noz.map(n => n.x))].sort((a, b) => a - b);
    const NN = noz.length, P = NN * MMAX; // buffers sized for the top level; only NN × M are advected and drawn
    const px = new Float32Array(P), py = new Float32Array(P), pz = new Float32Array(P), pcp = new Float32Array(P), prel = new Float32Array(P), pmix = new Float32Array(P), pslow = new Float32Array(P);
    const head = new Int32Array(NN), count = new Int32Array(NN), acc = new Float64Array(NN), rel = new Float64Array(NN);
    // GPU buffers (logical order: nozzle-major, newest first)
    const posArr = new Float32Array(P * 4 + 16), datArr = new Float32Array(P * 4 + 16);
    const posIB = new THREE.InstancedInterleavedBuffer(posArr, 4, 1).setUsage(THREE.DynamicDrawUsage);
    const datIB = new THREE.InstancedInterleavedBuffer(datArr, 4, 1).setUsage(THREE.DynamicDrawUsage);
    const geo = quadGeo(4);
    geo.setAttribute('iP', new THREE.InterleavedBufferAttribute(posIB, 4, 0));
    geo.setAttribute('iA', new THREE.InterleavedBufferAttribute(posIB, 4, 4));
    geo.setAttribute('iB', new THREE.InterleavedBufferAttribute(posIB, 4, 8));
    geo.setAttribute('iC', new THREE.InterleavedBufferAttribute(posIB, 4, 12));
    geo.setAttribute('dA', new THREE.InterleavedBufferAttribute(datIB, 4, 4));
    geo.setAttribute('dB', new THREE.InterleavedBufferAttribute(datIB, 4, 8));
    geo.instanceCount = P - 3;
    const uniforms = {
      uRes: { value: new THREE.Vector2(1600, 900) }, uW0: { value: 0.011 }, uWGrow: { value: 1.6 }, uMinPx: { value: 1.35 },
      uTint: { value: 0.9 }, uGain: { value: 1.25 }, uDashP: { value: 14 }, uDashAmt: { value: 0.45 }, uSpacing: { value: DS * 1.25 },
      uM: { value: M }, uSideGain: { value: 1.0 }, uLaser: { value: 0 }, uLaserZ: { value: 0 }, uFade: { value: 1 },
    };
    const mat = new THREE.ShaderMaterial({ uniforms, vertexShader: SMOKE_VS, fragmentShader: SMOKE_FS, transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending });
    const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; mesh.renderOrder = 5; mesh.name = 'galleria-smoke'; mesh.userData.noAO = true;
    // layout: nozzle-major runs of M samples, DS apart; fades / dash period scale with the spacing so a change of M
    // keeps the look (dash ≈ 1 m, fade-out over the last quarter of the streak). M = min(quality level's M, CPU
    // governor's M). A level change re-seeds from the rake; a governor step resamples the live streaks instead.
    // hMax: longest near-body RK2 sub-step. It keeps neighbouring samples' truncation errors alike (else the streak
    // wiggles with period 2·DS), so it scales with the sample spacing: 4.5 cm at 7 cm spacing, always < the 10 cm grid.
    let fadeIn = 4, fadeOut0 = M - 44, fadeOut1 = M - 2, hMax = 0.045, lvM = MMAX, govM = MMAX;
    function layout(m, keep) {
      if (m === M) return false;
      if (keep) resample(m);
      M = m; DS = DS0 * MMAX / M; const k = M / MMAX;
      fadeIn = Math.max(1.5, 4 * k); fadeOut0 = M - 44 * k; fadeOut1 = M - 2 * k; hMax = Math.min(0.095, 0.045 / k);
      uniforms.uM.value = M; uniforms.uSpacing.value = DS * 1.25; uniforms.uDashP.value = 14 * DS0 / DS;
      geo.instanceCount = NN * M - 3;
      if (!keep) reset();
      return true;
    }
    function setLevel(lv) { lvM = SMOKE_M[lv] || MMAX; return layout(Math.min(lvM, govM), false); }
    // the streaks re-laid on m samples per nozzle: new sample j sits at old (fractional) index j·M/m of the same
    // streak, so every filament keeps its shape, length, colour and dash phase — no restart from the rake
    const scratch = new Float32Array(P);
    function resample(m) {
      const r = m / M, cnt2 = new Int32Array(NN);
      for (let n = 0; n < NN; n++) cnt2[n] = count[n] ? Math.min(m, Math.floor((count[n] - 1) * r) + 1) : 0;
      for (const [A, s] of [[px, 1], [py, 1], [pz, 1], [pcp, 1], [pmix, 1], [pslow, 1], [prel, r]]) {
        scratch.set(A.subarray(0, NN * M));
        for (let n = 0; n < NN; n++) {
          const b = n * M, h = head[n], c = count[n], c2 = cnt2[n];
          for (let j = 0; j < c2; j++) {
            const f = j / r, j0 = Math.floor(f), j1 = Math.min(c - 1, j0 + 1), w = f - j0;
            const a0 = scratch[b + ((h - j0 + M) % M)], a1 = scratch[b + ((h - j1 + M) % M)];
            A[n * m + c2 - 1 - j] = (a0 + (a1 - a0) * w) * s;
          }
        }
      }
      for (let n = 0; n < NN; n++) { count[n] = cnt2[n]; head[n] = Math.max(0, cnt2[n] - 1); acc[n] *= r; rel[n] *= r; }
    }
    // CPU governor: advecting and uploading the streaks is ≈ 60 % of the Galleria frame's CPU at 176 samples per nozzle,
    // so M follows the measured cost of update() (EMA, τ 0.3 s), not the GPU quality level. Above 4 ms for 1 s it steps
    // down to the largest notch predicted to cost ≤ 3.5 ms (at least one notch); after 5 s under 2 ms it steps one notch up
    // (predicted ≤ 2.8 ms, so it never oscillates), never above the level's M.
    const STEPS = [176, 128, 96, 64, 48];
    const gov = { ema: 0, over: 0, under: 0, steps: 0 };
    function govern(ms, dt) {
      if (!(dt > 0) || !(ms >= 0)) return;
      gov.ema += (ms - gov.ema) * (1 - Math.exp(-dt / 0.3));
      gov.over = gov.ema > 4 ? gov.over + dt : 0; gov.under = gov.ema < 2 ? gov.under + dt : 0;
      let m = M;
      if (gov.over > 1 && M > STEPS[STEPS.length - 1]) {
        m = STEPS.find((s) => s < M && gov.ema * s / M <= 3.5) || STEPS[STEPS.length - 1];
      } else if (gov.under > 5 && M < lvM) {
        m = Math.min(lvM, STEPS[Math.max(0, STEPS.indexOf(M) - 1)] || lvM);
      }
      if (m === M) return;
      const m0 = M; govM = m; layout(Math.min(lvM, govM), true);
      gov.ema *= M / m0; gov.over = gov.under = 0; gov.steps++;
    }
    const _cd = new THREE.Vector3(); const baseGain = uniforms.uGain.value;
    // lateral planes fade out when the view is square-on to the side, leaving the classic single-plane smoke photograph
    mesh.onBeforeRender = (r, sc, cam) => { cam.getWorldDirection(_cd); uniforms.uSideGain.value = 1 - sstep(0.7, 0.93, Math.abs(_cd.x)); uniforms.uGain.value = baseGain * (1 - 0.62 * sstep(0.6, 0.97, Math.abs(_cd.y))); };

    let sConv = 0; // convected distance (visual metres) for frozen turbulence
    const out = flow.out;
    // velocity (normalised, U=1) at a point; returns turbulence-inclusive velocity in vel[], cp in out.cp
    const vel = [0, 0, 1]; let kLast = 0;
    function velocity(x, y, z, tau, wingT) {
      flow.sample(x, y, z);
      let vx = out.vx, vy = out.vy, vz = out.vz;
      let k = out.k;
      // wing wake (dynamic with wing angle): thin turbulent sheet behind the trailing edge, rising with the upwash
      const W = flow.wing;
      if (wingT > 0 && z > W.z && x > W.x0 - 0.1 && x < W.x1 + 0.1) {
        const dz = z - W.z; const yc = W.y + 0.1 * dz; const sig = 0.05 + 0.25 * wingT + 0.04 * dz;
        const g = Math.exp(-((y - yc) * (y - yc)) / (sig * sig)) * Math.exp(-dz / 4);
        k += g * (0.05 + 0.3 * wingT); vz -= g * 0.5 * wingT;
      }
      kLast = k;
      if (k > 0.004) { const u = turb.eval(x, y, z, sConv * 0.75, tau); vx += k * u.x; vy += k * u.y; vz += k * u.z; }
      if (out.sd < 0.3) {
        const d = out.sd, nx = out.nx, ny = out.ny, nz = out.nz;
        const vn = vx * nx + vy * ny + vz * nz;
        if (vn < 0) { const s = 1 - sstep(0.0, 0.2, d); vx -= vn * nx * s; vy -= vn * ny * s; vz -= vn * nz * s; }
        const delta = 0.012 + 0.022 * Math.max(0, z - flow.noseZ);
        if (d < delta) { const f = Math.pow(Math.max(d, 0.004) / delta, 1 / 7); vx *= f; vy *= f; vz *= f; }
        // thin under-body channel (downward-facing surface overhead, moving ground below — both walls are parallel):
        // the 10 cm solver grid cannot resolve the gap, so suppress the cross-channel component instead of letting
        // smoke zig-zag between the floor and the belt
        if (ny < -0.45 && y < 0.4) { const c = (1 - sstep(0.05, 0.22, d)) * sstep(0.45, 0.8, -ny); vy *= 1 - 0.85 * c; }
      }
      vel[0] = vx; vel[1] = vy; vel[2] = vz;
      return vel;
    }

    function advect(i, dt, U, idle, tau, wingT) {
      let x = px[i], y = py[i], z = pz[i];
      let v = velocity(x, y, z, tau, wingT);
      const near = out.sd < 0.45;
      let vx = v[0], vy = v[1], vz = v[2]; const cp = out.cp;
      if (kLast > 0.01) pmix[i] += (kLast - 0.008) * (U * dt + 0.02 * dt) * 3.4; // sub-grid mixing: smoke dilutes in turbulence
      if (near || out.sd < 0.9) {
        // midpoint (RK2) near the body, sub-stepped so no step exceeds hMax (4.5 cm at full density): a 12–18 cm frame step over a 10 cm
        // trilinear field (plus frame-time jitter) gives every particle a different truncation error, which shows up
        // as a 2·DS-period wiggle along the streakline
        const nsub = near ? clamp(Math.ceil(Math.sqrt(vx * vx + vy * vy + vz * vz) * U * dt / hMax), 1, 4) : 1;
        const hs = dt / nsub;
        for (let s = 0; s < nsub; s++) {
          if (s) { v = velocity(x, y, z, tau, wingT); vx = v[0]; vy = v[1]; vz = v[2]; }
          const h = 0.5 * hs;
          const mx = x + (vx * U + idle.x) * h, my = y + (vy * U + idle.y) * h, mz = z + (vz * U + idle.z) * h;
          v = velocity(mx, my, mz, tau, wingT); vx = v[0]; vy = v[1]; vz = v[2];
          x += (vx * U + idle.x) * hs; y += (vy * U + idle.y) * hs; z += (vz * U + idle.z) * hs;
        }
      } else { x += (vx * U + idle.x) * dt; y += (vy * U + idle.y) * dt; z += (vz * U + idle.z) * dt; }
      // stagnant particles (trapped in separated pockets) fade out instead of piling up into a hot spot
      const sp2 = vx * vx + vy * vy + vz * vz;
      pslow[i] = clamp(pslow[i] + (sp2 < 0.09 ? dt * 3 : -dt * 2), 0, 4);
      // keep out of the body / floor
      if (near) {
        flow.sample(x, y, z);
        if (out.sd < -0.04) pslow[i] = 4;
        if (out.sd < 0.006) { const p = 0.008 - out.sd; x += out.nx * p; y += out.ny * p; z += out.nz * p; }
      }
      if (y < 0.012) y = 0.012;
      px[i] = x; py[i] = y; pz[i] = z; pcp[i] = cp;
    }

    const idle = { x: 0, y: 0, z: 0 };
    let dormant = false;
    function update(dt, U, tVis, wingT, active) {
      // fully faded out (pressure view): no advection at all; coming back, the streaks restart from the rake instead of
      // resuming stale filaments frozen in an older flow
      if (!active) { dormant = true; return; }
      if (dormant) { dormant = false; reset(); }
      sConv += U * dt;
      const tau = sConv * 0.18 + tVis * 0.12;
      // idle convection (smoke generator exit velocity + buoyancy + room drafts) dominates at zero wind
      const still = 1 - sstep(0.0, 1.2, U);
      idle.x = 0; idle.y = 0.035 * still; idle.z = 0.14 * still;
      for (let n = 0; n < NN; n++) {
        const b = n * M, h = head[n], cnt = count[n];
        for (let j = 0; j < cnt; j++) {
          const i = b + ((h - j + M) % M);
          if (still > 0.01) { // fan off: filaments meander, diffuse and dissolve instead of hanging in the air as lines
            const u = turb.eval(px[i], py[i], pz[i], 0, tVis * 0.25 + n); px[i] += u.x * 0.06 * still * dt; py[i] += u.y * 0.06 * still * dt; pz[i] += u.z * 0.06 * still * dt;
            pmix[i] += dt * 0.55 * still;
          }
          advect(i, dt, U, idle, tau, wingT);
        }
        // emit
        acc[n] += (U + idle.z) * dt / DS;
        let e = 0;
        while (acc[n] >= 1 && e < 12) {
          acc[n] -= 1; e++;
          const nh = (head[n] + 1) % M; head[n] = nh; const i = b + nh;
          const lead = acc[n] * DS; const N0 = noz[n];
          px[i] = N0.x; py[i] = N0.y; pz[i] = RAKE_Z + 0.04 + lead; pcp[i] = 0; pmix[i] = 0; pslow[i] = 0; prel[i] = rel[n]; rel[n] += 1;
          if (count[n] < M) count[n]++;
        }
        if (acc[n] > 4) acc[n] = 4;
      }
      // upload in logical order
      for (let n = 0; n < NN; n++) {
        const b = n * M, h = head[n], cnt = count[n];
        let lx = N0x(n), ly = noz[n].y, lz = RAKE_Z;
        for (let j = 0; j < M; j++) {
          const dst = (b + j) * 4;
          if (j < cnt) {
            const i = b + ((h - j + M) % M);
            lx = px[i]; ly = py[i]; lz = pz[i];
            posArr[dst] = lx; posArr[dst + 1] = ly; posArr[dst + 2] = lz; posArr[dst + 3] = 0;
            let a = sstep(0, fadeIn, j) * (1 - sstep(fadeOut0, fadeOut1, j)) * (1 - sstep(8.5, 9.6, lz));
            if (j === 0 || j === M - 1 || j === cnt - 1) a = 0;
            a /= 1 + pmix[i]; a *= Math.exp(-pslow[i] * 1.2);
            datArr[dst] = pcp[i]; datArr[dst + 1] = j / M + 4 * pmix[i]; datArr[dst + 2] = (prel[i] % 4096) + (noz[n].lane ? 8192 : 0); datArr[dst + 3] = a;
          } else {
            posArr[dst] = lx; posArr[dst + 1] = ly; posArr[dst + 2] = lz; posArr[dst + 3] = 0;
            datArr[dst] = 0; datArr[dst + 1] = 1; datArr[dst + 2] = noz[n].lane ? 8192 : 0; datArr[dst + 3] = 0;
          }
        }
      }
      const used = NN * M * 4 + 16; // upload only the live part of the buffers
      posIB.clearUpdateRanges(); posIB.addUpdateRange(0, used); datIB.clearUpdateRanges(); datIB.addUpdateRange(0, used);
      posIB.needsUpdate = true; datIB.needsUpdate = true;
    }
    function N0x(n) { return noz[n].x; }
    function reset() { head.fill(0); count.fill(0); acc.fill(0); }
    function debugLong(minLen = 0.5) {
      const res = [];
      for (let q = 0; q < NN * M - 1; q++) {
        if ((q + 1) % M === 0) continue;
        const a = q * 4, b = (q + 1) * 4;
        const dx = posArr[b] - posArr[a], dy = posArr[b + 1] - posArr[a + 1], dz = posArr[b + 2] - posArr[a + 2];
        const L = Math.hypot(dx, dy, dz);
        if (L > minLen && datArr[a + 3] > 0.01 && datArr[b + 3] > 0.01) res.push({ n: Math.floor(q / M), j: q % M, L: +L.toFixed(2), A: [posArr[a], posArr[a + 1], posArr[a + 2]].map(v => +v.toFixed(2)), B: [posArr[b], posArr[b + 1], posArr[b + 2]].map(v => +v.toFixed(2)), aA: +datArr[a + 3].toFixed(2), aB: +datArr[b + 3].toFixed(2) });
      }
      return res;
    }
    setLevel(level);
    return { mesh, uniforms, update, reset, setLevel, govern, nozzles: noz, get count() { return NN * M; }, get M() { return M; }, get gov() { return { ...gov, M, lvM, govM }; }, debugLong };
  }

  function createMotes(flow, turb, n = 2600) {
    const R = rng(99);
    const p = new Float32Array(n * 3), life = new Float32Array(n);
    const arr = new Float32Array(n * 8);
    const ib = new THREE.InstancedInterleavedBuffer(arr, 8, 1).setUsage(THREE.DynamicDrawUsage);
    const geo = quadGeo();
    geo.setAttribute('mP', new THREE.InterleavedBufferAttribute(ib, 4, 0));
    geo.setAttribute('mV', new THREE.InterleavedBufferAttribute(ib, 4, 4));
    geo.instanceCount = n;
    const uniforms = { uRes: { value: new THREE.Vector2(1600, 900) }, uShutter: { value: 0.022 }, uW: { value: 0.0055 }, uMinPx: { value: 1.2 }, uGain: { value: 0.55 }, uFade: { value: 1 } };
    const mat = new THREE.ShaderMaterial({ uniforms, vertexShader: MOTE_VS, fragmentShader: MOTE_FS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; mesh.renderOrder = 4; mesh.name = 'galleria-motes'; mesh.userData.noAO = true;
    const spawn = (i, anywhere) => {
      p[i * 3] = (R() * 2 - 1) * 4.6; p[i * 3 + 1] = 0.03 + Math.pow(R(), 1.3) * 4.2; p[i * 3 + 2] = anywhere ? -9 + R() * 24 : -9 - R() * 2; life[i] = 0.5 + R() * 0.5;
    };
    for (let i = 0; i < n; i++) spawn(i, true);
    const out = flow.out;
    function update(dt, U, tVis) {
      const still = 1 - sstep(0, 1.2, U);
      for (let i = 0; i < n; i++) {
        let x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
        flow.sample(x, y, z);
        let vx = out.vx, vy = out.vy, vz = out.vz;
        if (out.k > 0.01) { const u = turb.eval(x, y, z, 0, tVis * 0.6); vx += out.k * u.x; vy += out.k * u.y; vz += out.k * u.z; }
        if (out.sd < 0.2) { const vn = vx * out.nx + vy * out.ny + vz * out.nz; if (vn < 0) { vx -= vn * out.nx; vy -= vn * out.ny; vz -= vn * out.nz; } }
        const wx = vx * U, wy = vy * U + 0.02 * still, wz = vz * U + 0.06 * still;
        x += wx * dt; y += wy * dt; z += wz * dt;
        if (out.sd < 0.01) { x += out.nx * 0.02; y += out.ny * 0.02; z += out.nz * 0.02; }
        if (z > 15 || z < -12 || y < 0.01 || y > 5 || Math.abs(x) > 5.5) { spawn(i, false); x = p[i * 3]; y = p[i * 3 + 1]; z = p[i * 3 + 2]; }
        p[i * 3] = x; p[i * 3 + 1] = y; p[i * 3 + 2] = z;
        const o = i * 8; const fade = sstep(-11, -8, z) * (1 - sstep(11, 15, z));
        arr[o] = x; arr[o + 1] = y; arr[o + 2] = z; arr[o + 3] = 0; arr[o + 4] = wx; arr[o + 5] = wy; arr[o + 6] = wz; arr[o + 7] = life[i] * fade;
      }
      ib.needsUpdate = true;
    }
    return { mesh, uniforms, update };
  }

  // ════════════════════════════════════════ PRESSURE-SENSITIVE-PAINT overlay ════════════════════════════════════════
  function createPSP(flow) {
    const G = flow.G;
    const uniforms = {
      uCpTex: { value: flow.cpTex }, uGridMin: { value: new THREE.Vector3(G.x0, G.y0, G.z0) }, uGridSize: { value: new THREE.Vector3(G.nx * G.h, G.ny * G.h, G.nz * G.h) },
      uTexSize: { value: new THREE.Vector3(G.nx, G.ny, G.nz) },
      uGridValid: { value: 0 }, uReveal: { value: -10 }, uIso: { value: 1 }, uGlow: { value: 0.26 }, uOff: { value: 0.07 },
      // rear-wing lifting-surface loading (car frame): chord extent along z, sectional c_l, stall blend (air-brake)
      uCarInv: { value: new THREE.Matrix4() }, uWingZ0: { value: 1.9 }, uWingZ1: { value: 2.2 }, uWingY0: { value: 0.95 }, uWingY1: { value: 1.0 }, uWingCl: { value: 0 }, uWingSep: { value: 0 },
    };
    const patch = (sh) => {
      Object.assign(sh.uniforms, uniforms);
      sh.vertexShader = 'varying vec3 vFgW;\nvarying vec3 vFgN;\n' + sh.vertexShader.replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
        {
          vec4 fgp = vec4(transformed, 1.0); vec3 fgn = objectNormal;
          #ifdef USE_INSTANCING
            fgp = instanceMatrix * fgp; fgn = mat3(instanceMatrix) * fgn;
          #endif
          vFgW = (modelMatrix * fgp).xyz; vFgN = normalize(mat3(modelMatrix) * fgn);
        }`);
      sh.fragmentShader = `uniform highp sampler3D uCpTex; uniform vec3 uGridMin, uGridSize, uTexSize; uniform float uGridValid, uReveal, uIso, uGlow, uOff;
        uniform mat4 uCarInv; uniform float uWingZ0, uWingZ1, uWingY0, uWingY1, uWingCl, uWingSep;
        varying vec3 vFgW; varying vec3 vFgN;
        ${GLSL_RAMP}
        ${GLSL_TRICUBIC}
        ` + sh.fragmentShader
        .replace('vec4 diffuseColor = vec4( diffuse, opacity );', `
          vec3 fgN = normalize(vFgN) * (gl_FrontFacing ? 1.0 : -1.0);
          // wall Cp (solved field extrapolated to the wall with the streamwise-curvature correction), tricubic, sampled a
          // few cm off the surface so the foot of the stencil sits in the first fluid cells
          vec3 fu1 = (vFgW + fgN * uOff - uGridMin) / uGridSize;
          float fin = step(0.0, fu1.x) * step(fu1.x, 1.0) * step(0.0, fu1.y) * step(fu1.y, 1.0) * step(0.0, fu1.z) * step(fu1.z, 1.0);
          float cpP = fgCubic(uCpTex, clamp(fu1, 0.0, 1.0), uTexSize).r * 3.0 - 2.0;
          // Newtonian stagnation on faces square to the wind (bocca, pontoon noses, screen base)
          float cn = -fgN.z;
          float cpL = cn > 0.0 ? 1.0 - 2.1 * (1.0 - cn * cn) : -0.12 - 0.2 * (1.0 - cn * cn);
          float cpS = mix(cpP, max(cpP, cpL), smoothstep(0.35, 0.97, cn));
          float fgCp = mix(cpL, cpS, uGridValid * fin);
          // separated base (steep rear-facing faces behind the closing edges): the dead-air region carries a nearly
          // uniform base pressure, Cp ≈ −0.1 … −0.4 — no curvature-driven suction peaks there
          fgCp = mix(fgCp, clamp(fgCp, -0.42, -0.08), smoothstep(0.45, 0.85, fgN.z));
          #ifdef FG_WING
          {
            // thin-aerofoil chordwise loading on the rear wing (the 10 cm field cannot tell its two faces apart):
            // flat-plate ΔCp(s) = (2/π)·c_l·√((1−s)/s) — suction peak at the leading edge, Kutta condition at the
            // trailing edge. Inverted wing: the upper face is the pressure side. Stalled (air-brake): stagnation on
            // the windward face, uniform base suction behind.
            vec3 wl = (uCarInv * vec4(vFgW, 1.0)).xyz; vec3 wn = normalize(mat3(uCarInv) * fgN);
            float s = clamp((wl.z - uWingZ0) / max(uWingZ1 - uWingZ0, 1e-3), 0.0, 1.0);
            float ld = 0.6366 * sqrt((1.0 - s) / max(s, 0.02));
            float cpUp = min(1.0, 0.3 * uWingCl * ld + 0.06), cpLo = max(-1.6, -0.7 * uWingCl * ld - 0.04);
            cpUp = mix(cpUp, 0.9 - 0.3 * s, uWingSep); cpLo = mix(cpLo, -0.95 + 0.15 * s, uWingSep);
            float upF = smoothstep(-0.3, 0.3, wn.y - 0.6 * wn.z * uWingSep);
            // tip faces / end caps: split along the chord line (pressure side above it, suction side below)
            upF = mix(upF, smoothstep(-0.006, 0.006, wl.y - mix(uWingY0, uWingY1, s)), smoothstep(0.6, 0.9, abs(wn.x)));
            fgCp = mix(fgCp, mix(cpLo, cpUp, upF), 0.9);
          }
          #endif
          vec3 fgCol = fgCpRamp(fgCp);
          // isobars every ΔCp 0.1 (hairline) and 0.5 (stronger), anti-aliased with fwidth
          float fgF = fgCp / 0.1; float fgw = fwidth(fgF);
          float fgIso = (1.0 - smoothstep(0.0, fgw * 1.1 + 1e-4, abs(fract(fgF + 0.5) - 0.5))) * (1.0 - smoothstep(0.2, 0.5, fgw));
          float fgF5 = fgCp / 0.5; float fgw5 = fwidth(fgF5);
          float fgIso5 = (1.0 - smoothstep(0.0, fgw5 * 1.6 + 1e-4, abs(fract(fgF5 + 0.5) - 0.5))) * (1.0 - smoothstep(0.2, 0.5, fgw5));
          fgCol *= 1.0 - (0.12 * fgIso + 0.34 * fgIso5) * uIso;
          if (vFgW.z > uReveal) discard;
          vec4 diffuseColor = vec4(fgCol * 0.3, opacity);`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          totalEmissiveRadiance += fgCol * uGlow;
          float fgEdge = 1.0 - smoothstep(0.0, 0.12, uReveal - vFgW.z);
          totalEmissiveRadiance += vec3(0.55, 0.85, 1.0) * fgEdge * 2.5;`);
    };
    const mk = (side, wingDef) => {
      const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82, metalness: 0.0, side, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
      if (wingDef) m.defines = { FG_WING: '' };
      m.onBeforeCompile = patch; m.customProgramCacheKey = () => 'fg-psp-7' + (wingDef ? 'w' : ''); m.envMapIntensity = 0.25;
      return m;
    };
    const mats = { [THREE.FrontSide]: mk(THREE.FrontSide), [THREE.DoubleSide]: mk(THREE.DoubleSide), [THREE.BackSide]: mk(THREE.BackSide) };
    const wingMats = { [THREE.FrontSide]: mk(THREE.FrontSide, true), [THREE.DoubleSide]: mk(THREE.DoubleSide, true), [THREE.BackSide]: mk(THREE.BackSide, true) };
    const group = new THREE.Group(); group.name = 'galleria-psp'; group.matrixAutoUpdate = false;
    let pairs = []; let built = null; let wingSrc = [];
    const _wbx = new THREE.Box3(), _wbu = new THREE.Box3(), _wmx = new THREE.Matrix4();
    const COCKPIT = (typeof SPEC !== 'undefined' && SPEC.pkg && SPEC.pkg.cockpit) || null;
    const BAY = (typeof SPEC !== 'undefined' && SPEC.pkg && SPEC.pkg.engineBay) || null;
    const _b = new THREE.Box3(), _c = new THREE.Vector3(), _s = new THREE.Vector3(), _bm = new THREE.Matrix4(), _carInv = new THREE.Matrix4();
    function build(car, wingInfo) {
      clear(); built = car;
      if (!car) return;
      car.updateMatrixWorld(true);
      _carInv.copy(car.matrixWorld).invert();
      wingSrc = (wingInfo && wingInfo.meshes) || [];
      car.traverse((o) => {
        if (!(o.isMesh || o.isInstancedMesh) || o.isSkinnedMesh) return;
        if (/shadow|contact|decal|helper|glow|flare|beam|halo|cone|shaft|haze|dust|blob/i.test(o.name || '')) return;
        const m = Array.isArray(o.material) ? o.material[0] : o.material; if (!m) return;
        if (!isSurfaceMaterial(m)) return;
        if (!o.geometry || !o.geometry.attributes.normal) return;
        // skip parts buried in the cabin or the engine bay (the painted greenhouse / engine glass hides them in PSP
        // mode; saves draw calls). Tested in the car frame so a yawed turntable changes nothing.
        if ((COCKPIT || BAY) && !o.isInstancedMesh) {
          if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
          _bm.multiplyMatrices(_carInv, o.matrixWorld); _b.copy(o.geometry.boundingBox).applyMatrix4(_bm); _b.getCenter(_c);
          const s = _b.getSize(_s), big = Math.max(s.x, s.y, s.z);
          if (COCKPIT && _c.x > COCKPIT.xMin + 0.08 && _c.x < COCKPIT.xMax - 0.08 && _c.y > COCKPIT.yMin && _c.y < COCKPIT.yMax - 0.14 && _c.z > COCKPIT.zMin + 0.1 && _c.z < COCKPIT.zMax - 0.1 && big < 0.9) return;
          if (BAY && _c.x > BAY.xMin && _c.x < BAY.xMax && _c.y > BAY.yMin && _c.y < BAY.yMax - 0.1 && _c.z > BAY.zMin && _c.z < BAY.zMax && big < 1.0) return;
          if (big < 0.035) return; // fasteners, badges, tiny trim: invisible at map scale, one draw call each
        }
        const set = wingSrc.includes(o) ? wingMats : mats;
        const mat = set[m.side] || set[THREE.FrontSide];
        let ov;
        if (o.isInstancedMesh) { ov = new THREE.InstancedMesh(o.geometry, mat, o.count); ov.instanceMatrix = o.instanceMatrix; ov.count = o.count; }
        else ov = new THREE.Mesh(o.geometry, mat);
        ov.matrixAutoUpdate = false; ov.matrixWorldAutoUpdate = false; ov.frustumCulled = o.frustumCulled;
        ov.castShadow = false; ov.receiveShadow = true; ov.name = 'psp:' + (o.name || '');
        ov.onBeforeRender = () => { ov.matrixWorld.copy(o.matrixWorld); if (o.isInstancedMesh) ov.count = o.count; };
        ov.matrixWorld.copy(o.matrixWorld);
        pairs.push([o, ov]); group.add(ov);
      });
    }
    function visibleUpTo(o, root) { for (let p = o; p; p = p.parent) { if (!p.visible) return false; if (p === root) return true; } return true; }
    // wing loading: sectional c_l and stall blend from the live aero state; chord extent tracked every frame so the
    // loading follows the wing through deploy / pitch transitions
    function sync(wingCl, wingSep) {
      for (const [o, ov] of pairs) { ov.visible = visibleUpTo(o, built); ov.matrixWorld.copy(o.matrixWorld); }
      if (!built || !wingSrc.length) { uniforms.uWingCl.value = 0; return; }
      uniforms.uCarInv.value.copy(built.matrixWorld).invert();
      _wbu.makeEmpty();
      for (const o of wingSrc) {
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        _wmx.multiplyMatrices(uniforms.uCarInv.value, o.matrixWorld); _wbx.copy(o.geometry.boundingBox).applyMatrix4(_wmx); _wbu.union(_wbx);
      }
      if (!_wbu.isEmpty()) {
        const cz = _wbu.max.z - _wbu.min.z;
        uniforms.uWingZ0.value = _wbu.min.z; uniforms.uWingZ1.value = _wbu.max.z;
        // chord line (trailing edge up on a downforce wing): leading-edge centre → trailing edge
        uniforms.uWingY0.value = _wbu.min.y + 0.05 * cz + 0.008; uniforms.uWingY1.value = Math.max(_wbu.min.y + 0.05 * cz + 0.008, _wbu.max.y - 0.02 * cz);
      }
      uniforms.uWingCl.value = num(wingCl, 0); uniforms.uWingSep.value = clamp(num(wingSep, 0), 0, 1);
    }
    function clear() { for (const [, ov] of pairs) group.remove(ov); pairs = []; built = null; wingSrc = []; }
    return { group, uniforms, build, sync, clear, get car() { return built; }, get count() { return pairs.length; }, get wingCount() { return wingSrc.length; } };
  }

  // floor/belt Cp patch (ground-effect footprint in pressure mode)
  function patchFloorCp(mat, flow, shared) {
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, shared);
      sh.vertexShader = 'varying vec3 vFgW;\n' + sh.vertexShader.replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n vFgW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = `uniform highp sampler3D uCpTex; uniform vec3 uGridMin, uGridSize; uniform float uFloorCp, uGridValid; varying vec3 vFgW;\n${GLSL_RAMP}\n` + sh.fragmentShader
        .replace('#include <map_fragment>', `#include <map_fragment>
          vec3 fgFloor = vec3(0.0);
          if (uFloorCp * uGridValid > 0.001) {
            vec3 fuvw = (vec3(vFgW.x, 0.05, vFgW.z) - uGridMin) / uGridSize;
            float edge = smoothstep(0.0, 0.08, fuvw.x) * smoothstep(1.0, 0.92, fuvw.x) * smoothstep(0.0, 0.08, fuvw.z) * smoothstep(1.0, 0.92, fuvw.z);
            float cpF = texture(uCpTex, clamp(fuvw, 0.0, 1.0)).g * 3.0 - 2.0;
            float k = uFloorCp * uGridValid * edge * smoothstep(0.18, 0.55, abs(cpF));
            vec3 fc = fgCpRamp(cpF * 1.3);
            fgFloor = fc * k;
            diffuseColor.rgb = mix(diffuseColor.rgb, fc * 0.16, k * 0.9);
          }`)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += fgFloor * 0.07;');
    };
    mat.customProgramCacheKey = () => 'fg-floorcp-' + mat.name;
  }

  // ════════════════════════════════════════ scene: the test section ════════════════════════════════════════
  function buildTunnel(T, flow, floorShared) {
    const S = (typeof SPEC !== 'undefined') ? SPEC : null;
    const mats = {
      wall: new THREE.MeshStandardMaterial({ name: 'fg-wall', map: T.wall, normalMap: T.wallN, normalScale: new THREE.Vector2(0.5, 0.5), roughness: 0.55, metalness: 0.0, color: 0x8f969d }),
      vault: new THREE.MeshStandardMaterial({ name: 'fg-vault', map: T.wall, normalMap: T.wallN, normalScale: new THREE.Vector2(0.4, 0.4), roughness: 0.7, metalness: 0.0, color: 0x4f555c }),
      floor: new THREE.MeshStandardMaterial({ name: 'fg-floor', map: T.floor, roughnessMap: T.floorR, roughness: 1.0, metalness: 0.0, color: 0xffffff, envMapIntensity: 1.0 }),
      kick: new THREE.MeshStandardMaterial({ name: 'fg-kick', color: 0x17191c, roughness: 0.5, metalness: 0.3 }),
      rib: new THREE.MeshStandardMaterial({ name: 'fg-rib', color: 0x3a3e44, roughness: 0.45, metalness: 0.6 }),
      red: new THREE.MeshStandardMaterial({ name: 'fg-red', color: 0xc00000, roughness: 0.35, metalness: 0.0, emissive: 0x300000 }),
      strip: new THREE.MeshBasicMaterial({ name: 'fg-strip', color: new THREE.Color(0.93, 0.97, 1.0).multiplyScalar(7.0) }),
      stripDim: new THREE.MeshBasicMaterial({ name: 'fg-stripdim', color: new THREE.Color(0.93, 0.97, 1.0).multiplyScalar(1.6) }),
      turn: new THREE.MeshStandardMaterial({ name: 'fg-turn', map: T.turn, roughness: 0.42, metalness: 0.55, color: 0xffffff }),
      steel: new THREE.MeshStandardMaterial({ name: 'fg-steel', color: 0xc9cdd2, roughness: 0.26, metalness: 1.0 }),
      ringm: new THREE.MeshStandardMaterial({ name: 'fg-ring', color: 0x7d838a, roughness: 0.42, metalness: 1.0 }),
      belt: new THREE.MeshStandardMaterial({ name: 'fg-belt', map: T.belt, roughness: 0.38, metalness: 0.75, color: 0xffffff }),
      frame: new THREE.MeshStandardMaterial({ name: 'fg-frame', color: 0x1e2124, roughness: 0.55, metalness: 0.5 }),
      grate: new THREE.MeshStandardMaterial({ name: 'fg-grate', color: 0x0c0d0f, roughness: 0.7, metalness: 0.4 }),
      glass: new THREE.MeshStandardMaterial({ name: 'fg-glass', color: 0x0a0d11, roughness: 0.04, metalness: 0.35, transparent: true, opacity: 0.82, envMapIntensity: 1.2 }),
      room: new THREE.MeshStandardMaterial({ name: 'fg-room', color: 0x0d0f12, roughness: 0.9, metalness: 0.0 }),
      screens: new THREE.MeshBasicMaterial({ name: 'fg-screens', map: T.screens, color: new THREE.Color(1, 1, 1).multiplyScalar(1.1) }),
      sign: new THREE.MeshStandardMaterial({ name: 'fg-sign', map: T.sign, transparent: true, roughness: 0.5, metalness: 0.0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }),
      ruler: new THREE.MeshStandardMaterial({ name: 'fg-ruler', map: T.ruler, roughness: 0.4, metalness: 0.3 }),
      honey: new THREE.MeshStandardMaterial({ name: 'fg-honey', color: 0x1a1c1f, roughness: 0.6, metalness: 0.3, emissive: 0xcfe2ff, emissiveMap: T.honey, emissiveIntensity: 0.3 }),
      duct: new THREE.MeshStandardMaterial({ name: 'fg-duct', color: 0x2c3034, roughness: 0.55, metalness: 0.5, side: THREE.BackSide }),
      fan: new THREE.MeshStandardMaterial({ name: 'fg-fan', color: 0x8d949b, roughness: 0.35, metalness: 0.85, side: THREE.DoubleSide }),
      hub: new THREE.MeshStandardMaterial({ name: 'fg-hub', color: 0xd6d9dc, roughness: 0.3, metalness: 0.6 }),
      gridm: new THREE.MeshStandardMaterial({ name: 'fg-grid', color: 0x2b2e32, roughness: 0.4, metalness: 0.8, transparent: true }),
      rake: new THREE.MeshStandardMaterial({ name: 'fg-rake', color: 0x141517, roughness: 0.32, metalness: 0.7 }),
      brass: new THREE.MeshStandardMaterial({ name: 'fg-brass', color: 0xc69a5a, roughness: 0.28, metalness: 1.0 }),
    };
    for (const k of ['floor', 'turn', 'belt', 'frame']) patchFloorCp(mats[k], flow, floorShared);
    // fan-guard bars, "phone-wire" anti-aliasing: a bar is never drawn thinner than 1.5 px and its coverage goes into
    // alpha instead (width × alpha stays the real Ø 8 mm), so the guard far down the tunnel reads as an even, fine screen
    // on every quality level (MSAA or not) instead of breaking up into dots
    const wire = { uWireR: { value: 0.004 }, uWireResY: { value: 900 } };
    mats.gridm.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, wire);
      sh.vertexShader = 'uniform float uWireR, uWireResY;\nvarying float vWireCov;\n' + sh.vertexShader.replace('#include <project_vertex>', `{
          float wpx = -(modelViewMatrix * vec4(transformed, 1.0)).z / (projectionMatrix[1][1] * uWireResY * 0.5); // m per px
          float wr = max(uWireR, 0.75 * wpx); transformed += objectNormal * (wr - uWireR); vWireCov = uWireR / wr;
        }
        #include <project_vertex>`);
      sh.fragmentShader = 'varying float vWireCov;\n' + sh.fragmentShader.replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse, opacity * vWireCov );');
    };
    mats.gridm.customProgramCacheKey = () => 'fg-wire';
    const _wres = new THREE.Vector2();
    T.belt.repeat.set(1, 1);
    const bins = new Map(); const add = (k, g) => { if (!bins.has(k)) bins.set(k, []); bins.get(k).push(norm(g)); };
    const { hw, H, yw, zUp, zDn } = TUN; const axis = (z) => [0, H * 0.45, z];
    const L = zDn - zUp, zc = (zUp + zDn) / 2;
    // ── floor (dark epoxy) with a hole-free slab; turntable & belts sit a few mm above
    add('floor', hRect(-hw, hw, zUp, zDn, 0, 4, 4));
    // painted lines: yellow safety edges & centreline dashes outside the rolling road
    const yellow = new THREE.MeshStandardMaterial({ name: 'fg-yellow', color: 0xe8b400, roughness: 0.5 }); mats.yellow = yellow;
    const white = new THREE.MeshStandardMaterial({ name: 'fg-white', color: 0xd8dadc, roughness: 0.5 }); mats.white = white;
    for (const s of [-1, 1]) add('yellow', hRect(s * 5.9 - 0.06, s * 5.9 + 0.06, zUp, zDn, 0.002, 1, 1));
    for (let z = zUp + 1; z < zDn - 1; z += 2.4) { if (Math.abs(z + 0.6) < 4.3) continue; add('white', hRect(-0.04, 0.04, z, z + 1.2, 0.002, 1, 1)); }
    // ── walls: −x wall full (signage); +x wall with the control-room window (z −5.2…5.2, y 1.25…3.55) = dark backdrop for side-view smoke
    const WZ0 = -5.2, WZ1 = 5.2, WY0 = 1.25, WY1 = 3.55; const WX = hw;
    add('wall', extrude([-hw, 0], [-hw, yw], zUp, zDn, 4.8, 2.4, axis(0)));
    add('wall', extrude([WX, 0], [WX, WY0], zUp, zDn, 4.8, 2.4, axis(0)));
    add('wall', extrude([WX, WY1], [WX, yw], zUp, zDn, 4.8, 2.4, axis(0)));
    add('wall', extrude([WX, WY0], [WX, WY1], zUp, WZ0, 4.8, 2.4, axis(0)));
    add('wall', extrude([WX, WY0], [WX, WY1], WZ1, zDn, 4.8, 2.4, axis(0)));
    // barrel vault (acoustic panels)
    add('vault', vaultGeo(48, zUp, zDn, 4.8, 2.4));
    // kick plates + Rosso Corsa datum line
    for (const s of [-1, 1]) {
      add('kick', box(0.04, 0.34, L, s * (hw - 0.02), 0.17, zc));
      add('red', box(0.02, 0.035, L, s * (hw - 0.012), 1.06, zc));
    }
    // LED strips: six continuous lines following the vault
    for (const x of [-5.1, -3.3, -1.25, 1.25, 3.3, 5.1]) { const ang = Math.asin(x / VAULT.R); add('strip', box(0.14, 0.03, L - 0.4, x - 0.02 * Math.sin(ang), vaultY(x) - 0.02 * Math.cos(ang), zc, 0, 0, -ang)); }
    // arched frames every 4.8 m: wall columns + a rib following the vault, with a dim light line on its intrados
    const VP = vaultPts(24);
    for (let z = zUp + 2.4; z < zDn - 1; z += 4.8) {
      for (const s of [-1, 1]) add('rib', box(0.22, yw, 0.16, s * (hw - 0.11), yw / 2, z));
      for (let i = 0; i < 24; i++) {
        const [x0, y0] = VP[i], [x1, y1] = VP[i + 1]; const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, len = Math.hypot(x1 - x0, y1 - y0) + 0.01;
        const nx = -mx / VAULT.R, ny = -(my - VAULT.yc) / VAULT.R, ang = Math.atan2(y1 - y0, x1 - x0);
        add('rib', box(len, 0.2, 0.16, mx + nx * 0.1, my + ny * 0.1, z, 0, 0, ang));
        add('stripDim', box(len, 0.02, 0.04, mx + nx * 0.205, my + ny * 0.205, z, 0, 0, ang));
      }
    }
    // ── control-room window & room (+x side)
    const RX = WX + 2.6, inRoom = [WX + 1.3, 2.4, 0];
    add('glass', quad([WX - 0.03, WY0, WZ0], [WX - 0.03, WY1, WZ0], [WX - 0.03, WY1, WZ1], [WX - 0.03, WY0, WZ1], [[0, 0], [0, 1], [1, 1], [1, 0]], [0, 2, 0]));
    add('room', extrude([WX, WY0], [RX, WY0], WZ0, WZ1, 4, 4, inRoom));
    add('room', extrude([WX, WY1], [RX, WY1], WZ0, WZ1, 4, 4, inRoom));
    add('room', quad([WX, WY0, WZ0], [RX, WY0, WZ0], [RX, WY1, WZ0], [WX, WY1, WZ0], [[0, 0], [1, 0], [1, 1], [0, 1]], inRoom));
    add('room', quad([WX, WY0, WZ1], [RX, WY0, WZ1], [RX, WY1, WZ1], [WX, WY1, WZ1], [[0, 0], [1, 0], [1, 1], [0, 1]], inRoom));
    add('screens', quad([RX, WY0, WZ0], [RX, WY1, WZ0], [RX, WY1, WZ1], [RX, WY0, WZ1], [[0, 0], [0, 1], [1, 1], [1, 0]], [0, 2, 0]));
    for (const z of [WZ0, WZ0 + 2.6, 0, WZ1 - 2.6, WZ1]) add('kick', box(0.08, WY1 - WY0 + 0.08, 0.08, WX - 0.04, (WY0 + WY1) / 2, z));
    add('kick', box(0.1, 0.08, WZ1 - WZ0 + 0.08, WX - 0.05, WY0, 0)); add('kick', box(0.1, 0.08, WZ1 - WZ0 + 0.08, WX - 0.05, WY1, 0));
    // ── signage (−x wall, reads left→right from inside) & metric rulers (symmetric labels)
    add('sign', quad([-hw + 0.03, 4.25, 1.7], [-hw + 0.03, 5.29, 1.7], [-hw + 0.03, 5.29, -4.95], [-hw + 0.03, 4.25, -4.95], [[0, 0], [0, 1], [1, 1], [1, 0]], [0, 2, 0]));
    add('ruler', quad([WX - 0.025, 0.72, -8], [WX - 0.025, 0.97, -8], [WX - 0.025, 0.97, 8], [WX - 0.025, 0.72, 8], [[0, 0], [0, 1], [1, 1], [1, 0]], [0, 2, 0]));
    add('ruler', quad([-hw + 0.025, 0.72, 8], [-hw + 0.025, 0.97, 8], [-hw + 0.025, 0.97, -8], [-hw + 0.025, 0.72, -8], [[0, 0], [0, 1], [1, 1], [1, 0]], [0, 2, 0]));
    // ── turntable + ring + 5-belt rolling road
    const tt = new THREE.CircleGeometry(3.4, 128); tt.rotateX(-Math.PI / 2); tt.translate(0, 0.004, 0);
    add('turn', tt);
    const ring = new THREE.RingGeometry(3.4, 3.53, 128); ring.rotateX(-Math.PI / 2); ring.translate(0, 0.005, 0); add('ringm', ring);
    const wp = (S && S.wheelPos) || [{ x: -0.86, z: -1.34 }, { x: 0.86, z: -1.34 }, { x: -0.83, z: 1.34 }, { x: 0.83, z: 1.34 }];
    const tw = [num(S?.tires?.front?.width, 0.275), num(S?.tires?.rear?.width, 0.345)];
    const innerF = Math.abs(wp[0].x) - tw[0] / 2, innerR = Math.abs(wp[2].x) - tw[1] / 2;
    const cbw = Math.max(0.5, Math.min(innerF, innerR) - 0.1);
    const bz0 = num(S?.dims?.noseZ, -2.39) + 0.4, bz1 = num(S?.dims?.tailZ, 2.39) + 0.6;
    add('frame', hRect(-cbw - 0.05, cbw + 0.05, bz0 - 0.05, bz1 + 0.05, 0.007, 1, 1));
    add('belt', hRect(-cbw, cbw, bz0, bz1, 0.009, 2 * cbw, 4, 0));
    wp.forEach((p, i) => {
      const w = tw[i < 2 ? 0 : 1] + 0.1, z = p.z;
      add('frame', hRect(p.x - w / 2 - 0.05, p.x + w / 2 + 0.05, z - 0.5, z + 0.5, 0.007, 1, 1));
      add('belt', hRect(p.x - w / 2, p.x + w / 2, z - 0.45, z + 0.45, 0.009, 1, 4, p.x));
    });
    // boundary-layer suction slot (scoop) ahead of the belts + tangential blowing slot
    add('grate', hRect(-1.4, 1.4, bz0 - 0.42, bz0 - 0.26, 0.006, 1, 1));
    for (let i = 0; i < 28; i++) add('steel', hRect(-1.4 + i * 0.1 + 0.035, -1.4 + i * 0.1 + 0.045, bz0 - 0.42, bz0 - 0.26, 0.0075, 1, 1));
    // ── smoke rake (7 vertical tubes, top aerofoil beam, pylons, brass nozzle tips)
    add('rake', box(2 * RAKE_PYLON + 0.05, 0.05, 0.13, 0, 1.86, RAKE_Z));
    for (const s of [-1, 1]) { add('rake', box(0.05, 1.86, 0.14, s * RAKE_PYLON, 0.93, RAKE_Z)); add('rake', box(0.22, 0.03, 0.4, s * RAKE_PYLON, 0.015, RAKE_Z)); }
    for (const x of RAKE_COLS) { const c = new THREE.CylinderGeometry(0.009, 0.009, 1.84, 10); c.translate(x, 0.93, RAKE_Z - 0.012); add('rake', c); }
    // ── upstream: honeycomb flow-straightener, backlit
    const sec = new THREE.Shape([new THREE.Vector2(-hw, 0), new THREE.Vector2(hw, 0), ...vaultPts(32).map(p => new THREE.Vector2(p[0], p[1]))]);
    { const g = new THREE.ShapeGeometry(sec); const uv = g.attributes.uv; const pos = g.attributes.position; for (let i = 0; i < uv.count; i++) uv.setXY(i, pos.getX(i) / 1.0, pos.getY(i) / 1.0); g.translate(0, 0, zUp); add('honey', g); }
    // ── downstream: collector face with a circular throat, duct, safety grid, fan
    const RD = 3.3;
    { const sh = sec.clone(); const hole = new THREE.Path(); hole.absarc(0, RD + 0.05, RD, 0, TAU, true); sh.holes.push(hole); const g = new THREE.ShapeGeometry(sh, 64); g.rotateY(Math.PI); g.translate(0, 0, zDn); add('rib', g); }
    { const g = new THREE.CylinderGeometry(RD, RD, 16, 72, 1, true); g.rotateX(Math.PI / 2); g.translate(0, RD + 0.05, zDn + 8); add('duct', g); }
    for (const z of [zDn + 1.4, zDn + 3.8]) { const g = new THREE.TorusGeometry(RD - 0.04, 0.02, 8, 96); g.translate(0, RD + 0.05, z); add('stripDim', g); }
    // safety guard ahead of the fan: round bars (Ø 8 mm) on a 10.25 cm square mesh, the vertical ones on the upstream face
    // of the horizontal ones, clipped to the throat. Real geometry: an alpha-tested texture breaks up into dots and moiré
    // once it is minified
    {
      const Rg = RD - 0.02, P = Rg / 32, rb = 0.004, cy = RD + 0.05, zg = zDn + 5.2;
      for (let n = -31; n <= 31; n++) {
        const t = n * P, h = Math.sqrt(Rg * Rg - t * t);
        add('gridm', new THREE.CylinderGeometry(rb, rb, 2 * h, 6, 1, true).translate(t, cy, zg - rb));
        add('gridm', new THREE.CylinderGeometry(rb, rb, 2 * h, 6, 1, true).rotateZ(Math.PI / 2).translate(0, cy + t, zg + rb));
      }
    }
    { const g = new THREE.CircleGeometry(RD, 48); g.translate(0, RD + 0.05, zDn + 15.5); add('kick', g); }
    // first corner of the closed return circuit: a cascade of quarter-circle turning vanes (flow +z → +y), laid along
    // the corner diagonal, each with a dim service light on its leading edge — glimpsed through the fan
    {
      const NV = 9, D = 2 * RD, zc0 = zDn + 11.2, Rv = 0.62, SEG = 10;
      for (let v = 0; v < NV; v++) {
        const f = (v + 0.5) / NV;
        const cz = zc0 + (1 - f) * (D - Rv) * 0.62, cy = 0.05 + f * D + Rv * 0.35; // arc centre (near-top side of the vane)
        const pos = [], idx = [];
        for (let s = 0; s <= SEG; s++) {
          const a = -Math.PI / 2 + (s / SEG) * (Math.PI / 2);
          const z = cz + Rv * Math.cos(a), y = cy + Rv * Math.sin(a);
          pos.push(-RD, y, z, RD, y, z);
          if (s) { const q = (s - 1) * 2; idx.push(q, q + 2, q + 1, q + 1, q + 2, q + 3); }
        }
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
        add('fan', g);
        add('stripDim', box(2 * RD - 0.2, 0.018, 0.018, 0, cy - Rv, cz));
      }
    }
    const group = new THREE.Group(); group.name = 'galleria-tunnel';
    // the balance turntable carries the 5-belt rolling road and the boundary-layer slot: it yaws with the car
    const turnGroup = new THREE.Group(); turnGroup.name = 'galleria-turntable'; group.add(turnGroup);
    const TURN_KEYS = new Set(['turn', 'frame', 'belt', 'grate', 'steel']);
    for (const [k, list] of bins) {
      const g = mergeGeometries(list, false); if (!g) continue;
      const m = new THREE.Mesh(g, mats[k]); m.name = 'tunnel-' + k; m.matrixAutoUpdate = false;
      if (TURN_KEYS.has(k)) { turnGroup.add(m); m.receiveShadow = true; continue; }
      m.receiveShadow = ['floor', 'turn', 'belt', 'frame', 'steel', 'grate', 'wall', 'kick', 'yellow', 'white'].includes(k);
      m.castShadow = k === 'rake';
      if (k === 'glass' || k === 'sign') m.userData.noAO = true;
      if (k === 'gridm') m.onBeforeRender = (r) => { const t = r.getRenderTarget(); wire.uWireResY.value = t ? t.height : r.getDrawingBufferSize(_wres).y; };
      group.add(m);
    }
    // nozzle tips (brass) placed by the smoke module's nozzle list → added later via addNozzles()
    // fan (rotating)
    const fan = new THREE.Group(); fan.position.set(0, RD + 0.05, zDn + 9.5); fan.name = 'galleria-fan';
    {
      const blades = []; const NB = 11;
      for (let b = 0; b < NB; b++) {
        const pos = [], idx = []; const RS = 8, r0 = 0.95, r1 = RD - 0.12;
        for (let s = 0; s <= RS; s++) {
          const r = lerp(r0, r1, s / RS), c = lerp(0.95, 0.55, s / RS), pitch = lerp(0.95, 0.42, s / RS);
          for (const e of [-0.5, 0.5]) { const t = e * c; pos.push(t * Math.cos(pitch), r, t * Math.sin(pitch)); }
          if (s) { const a = (s - 1) * 2, q = s * 2; idx.push(a, a + 1, q, a + 1, q + 1, q); }
        }
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
        g.rotateZ(b * TAU / NB); blades.push(norm(g));
      }
      const bm = new THREE.Mesh(mergeGeometries(blades, false), mats.fan); fan.add(bm);
      const hub = new THREE.Mesh(norm(new THREE.SphereGeometry(0.98, 40, 20, 0, TAU, 0, Math.PI / 2).rotateX(-Math.PI / 2).scale(1, 1, 1.5)), mats.hub); fan.add(hub);
      const nac = new THREE.Mesh(norm(new THREE.CylinderGeometry(0.98, 0.98, 2.4, 40).rotateX(Math.PI / 2).translate(0, 0, 1.2)), mats.hub); fan.add(nac);
    }
    group.add(fan);
    return { group, mats, fan, turnGroup };
  }

  function buildEnvScene() {
    const s = new THREE.Scene(); const { hw, H, yw, zUp, zDn } = TUN;
    const col = (v, r = 1, g = 1, b = 1) => new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b).multiplyScalar(v), side: THREE.DoubleSide });
    const add = (g, m) => { const me = new THREE.Mesh(g, m); s.add(me); return me; };
    const ext = (a, b, m) => add(extrude(a, b, zUp - 20, zDn + 20, 1, 1, [0, 3, 0]), m);
    ext([hw, 0], [hw, yw], col(0.34)); ext([-hw, 0], [-hw, yw], col(0.4)); ext([-hw, 0], [hw, 0], col(0.03));
    add(vaultGeo(24, zUp - 20, zDn + 20, 1, 1), col(0.12));
    add(box(2.3, 0.02, 10.4, hw - 0.03, 2.4, 0, 0, 0, Math.PI / 2), col(0.012));
    const strip = col(26, 0.93, 0.97, 1.0);
    for (const x of [-5.1, -3.3, -1.25, 1.25, 3.3, 5.1]) { const ang = Math.asin(x / VAULT.R); add(box(0.16, 0.05, zDn - zUp + 30, x, vaultY(x) - 0.04, (zUp + zDn) / 2, 0, 0, -ang), strip); }
    const VP = vaultPts(12);
    for (let z = zUp + 2.4; z < zDn; z += 4.8) for (let i = 0; i < 12; i++) {
      const [x0, y0] = VP[i], [x1, y1] = VP[i + 1];
      add(box(Math.hypot(x1 - x0, y1 - y0), 0.03, 0.05, (x0 + x1) / 2, (y0 + y1) / 2 - 0.25, z, 0, 0, Math.atan2(y1 - y0, x1 - x0)), col(6));
    }
    add(new THREE.PlaneGeometry(2 * hw, H).translate(0, H / 2, zUp - 0.5), col(1.1, 0.9, 0.95, 1.0));
    add(new THREE.PlaneGeometry(2 * hw, H).translate(0, H / 2, zDn + 0.5), col(0.03));
    add(new THREE.CircleGeometry(3.4, 48).rotateX(-Math.PI / 2).translate(0, 0.01, 0), col(0.05));
    return s;
  }

  // ════════════════════════════════════════ factory ════════════════════════════════════════
  // createGalleria({ renderer }) builds synchronously (≈ 150 ms of main thread). With defer: true it returns { ready }
  // at once and builds in three setTimeout slices — textures | flow grid + tunnel | environment, lights, aero viz — each
  // its own task; `ready` resolves to the Galleria. The synchronous result carries `ready` as well.
  function createGalleria({ renderer, defer = false } = {}) {
    const it = buildGalleria(renderer);
    const done = (g) => { g.ready = Promise.resolve(g); return g; };
    if (!defer) { let r = it.next(); while (!r.done) r = it.next(); return done(r.value); }
    return { ready: new Promise((resolve, reject) => {
      const slice = () => { try { const r = it.next(); if (r.done) resolve(done(r.value)); else setTimeout(slice, 0); } catch (e) { reject(e); } };
      setTimeout(slice, 0);
    }) };
  }
  function* buildGalleria(renderer) {
    try { RectAreaLightUniformsLib.init(); } catch (e) { /* area lights will fall back to env only */ }
    const aniso = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 4;
    const T = makeTextures(aniso);
    yield;
    const flow = createFlow();
    const turb = createTurbulence();
    const scene = new THREE.Scene(); scene.name = 'Galleria del Vento';
    scene.background = new THREE.Color(0x0b0c0e);
    const floorShared = { uCpTex: { value: flow.cpTex }, uGridMin: { value: new THREE.Vector3(flow.G.x0, flow.G.y0, flow.G.z0) }, uGridSize: { value: new THREE.Vector3(flow.G.nx * flow.G.h, flow.G.ny * flow.G.h, flow.G.nz * flow.G.h) }, uFloorCp: { value: 0 }, uGridValid: { value: 0 } };
    const tunnel = buildTunnel(T, flow, floorShared);
    scene.add(tunnel.group);
    yield;
    const carMount = new THREE.Group(); carMount.name = 'galleria-carMount'; scene.add(carMount);

    // environment (PMREM of a tunnel replica). Not baked here: inside fromScene its three new programs (the replica's
    // basic material, PMREM's background box, its sphere blur) would link synchronously — ≈ 200 ms of blocked main
    // thread. They are compiled now in parallel (compileAsync → KHR_parallel_shader_compile) and the first update()
    // after they are ready bakes in a few ms (after ENV_WAIT it bakes anyway). Until then scene.environment is a stand-in
    // with the PMREM's layout (never uploaded; nothing draws this scene before its first update), so every program
    // compiled against this scene meanwhile is already the final variant. Baked again, synchronously, after a WebGL
    // context restore.
    const ENV_WAIT = 2000;
    let envRT = null, envDirty = !!renderer;
    const env = { pm: null, scene: null, trash: [], ready: false, t0: 0 };
    const envSize = () => (renderer.__fq && renderer.__fq.envSize) || 256;
    function prepareEnv() {
      const pm = env.pm = new THREE.PMREMGenerator(renderer), sc = env.scene = buildEnvScene();
      const size = envSize(), face = 2 ** Math.floor(Math.log2(size));
      const standIn = new THREE.Texture({ width: 3 * Math.max(face, 112), height: 4 * face }, THREE.CubeUVReflectionMapping);
      scene.environment = standIn; scene.environmentIntensity = 0.85; env.trash.push(standIn);
      if (typeof renderer.compileAsync !== 'function') return;
      const probes = new THREE.Group();
      const bg = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ side: THREE.BackSide, depthWrite: false, depthTest: false }));
      probes.add(bg); env.trash.push(bg.geometry, bg.material);
      if (typeof pm._setSize === 'function' && typeof pm._allocateTargets === 'function') { // private (r186): makes the blur / GGX materials fromScene will use
        pm._setSize(size); const t = pm._allocateTargets(); if (t && t.dispose) t.dispose();
        // drawn on PMREM's own LOD planes: their attributes are part of the program key (hasPositionAttribute)
        const lod = pm._lodMeshes && pm._lodMeshes[0] && pm._lodMeshes[0].geometry;
        const g = lod || new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9), 3));
        if (!lod) env.trash.push(g);
        for (const m of [pm._blurMaterial, pm._ggxMaterial]) if (m) probes.add(new THREE.Mesh(g, m));
      }
      // compiled with a linear target bound, as fromScene renders them (no tone mapping, working colour space)
      const cam = new THREE.PerspectiveCamera(90, 1, 0.1, 120), rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false }), prev = renderer.getRenderTarget();
      let ps = [];
      try { renderer.setRenderTarget(rt); ps = [renderer.compileAsync(sc, cam), renderer.compileAsync(probes, cam)]; } finally { renderer.setRenderTarget(prev); }
      env.t0 = performance.now();
      Promise.all(ps).catch(() => {}).then(() => { env.ready = true; rt.dispose(); });
    }
    function bakeEnv() {
      const pm = env.pm || new THREE.PMREMGenerator(renderer), envScene = env.scene || buildEnvScene();
      env.pm = env.scene = null;
      // every program here is one of three.js's stock shaders (basic, PMREM blur / GGX): their info logs are not read on
      // first use — in some browsers that read blocks as long as a synchronous link, even after a parallel compile
      const chk = renderer.debug.checkShaderErrors; renderer.debug.checkShaderErrors = false;
      try {
        const rt = pm.fromScene(envScene, 0.015, 0.1, 120, { size: envSize(), position: new THREE.Vector3(0, 0.8, 0) });
        if (envRT) envRT.dispose();
        envRT = rt; scene.environment = rt.texture; scene.environmentIntensity = 0.85; envDirty = false;
      } finally {
        renderer.debug.checkShaderErrors = chk;
        pm.dispose();
        envScene.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
        for (const d of env.trash.splice(0)) d.dispose();
      }
    }
    if (renderer) {
      try { prepareEnv(); } catch (e) { console.warn('[FGalleria] PMREM prepare failed', e && e.message); }
    }
    // lights: two long ceiling area lights over the car + a soft shadow key from the ceiling
    const areas = [];
    for (const x of [-1.25, 1.25]) {
      const l = new THREE.RectAreaLight(0xeef5ff, 20, 0.35, 11); l.position.set(x, vaultY(x) - 0.05, 0.3); l.rotation.x = -Math.PI / 2; scene.add(l); areas.push(l);
    }
    for (const x of [-3.3, 3.3]) {
      const l = new THREE.RectAreaLight(0xeef5ff, 14, 0.3, 11); l.position.set(x, vaultY(x) - 0.05, 0.3); l.rotation.x = -Math.PI / 2; scene.add(l); areas.push(l);
    }
    const key = new THREE.DirectionalLight(0xf1f6ff, 1.1);
    key.position.set(0.6, 9, 0.8); key.target.position.set(0, 0, 0.3);
    key.castShadow = true; key.shadow.mapSize.set(2048, 2048); key.shadow.radius = 7; key.shadow.blurSamples = 16;
    Object.assign(key.shadow.camera, { left: -3.8, right: 3.8, top: 5.2, bottom: -5.2, near: 2, far: 14 }); key.shadow.bias = -0.0004; key.shadow.normalBias = 0.02;
    key.shadow.camera.updateProjectionMatrix();
    scene.add(key, key.target);
    const hemi = new THREE.HemisphereLight(0xdfe8f0, 0x15171a, 0.25); scene.add(hemi);

    // aero viz
    const fqLevel = () => (renderer && renderer.__fq && renderer.__fq.level) || 'high';
    const smoke = createSmoke(flow, turb, fqLevel());
    const motes = createMotes(flow, turb);
    const psp = createPSP(flow);
    scene.add(smoke.mesh, motes.mesh, psp.group);
    // brass nozzle tips on the rake
    {
      const g = []; for (const n of smoke.nozzles) { const c = new THREE.CylinderGeometry(0.0045, 0.006, 0.05, 8); c.rotateX(Math.PI / 2); c.translate(n.x, n.y, RAKE_Z + 0.015); g.push(norm(c)); }
      const m = new THREE.Mesh(mergeGeometries(g, false), tunnel.mats.brass); m.name = 'galleria-nozzles'; m.matrixAutoUpdate = false; scene.add(m);
    }

    // ── state ──
    const M = aeroModes();
    const st = {
      windTarget: 250, wind: 0, lastOptSpeed: undefined, viz: 'smoke', smokeFade: 1, pspFade: 0, reveal: -10,
      wingDeg: M.HD.wingDeg, mode: 'HD', car: null, captureWanted: false, time: 0, fanAngle: 0, beltOff: 0, laser: false, laserZ: -2.6,
      yaw: 0, yawTarget: 0, sigCur: null, sigCap: null, sigChange: 0, sigCheck: -1, smokeLevel: fqLevel(),
    };
    const metrics = { windKmh: 0, yawDeg: 0, sideForceN: 0, downforceN: 0, dragN: 0, balanceFront: M.HD.bal, cd: M.HD.cd, clA: M.HD.clA, downforceKg: 0, downforceFrontN: 0, downforceRearN: 0, dragPowerKw: 0, liftToDrag: 0, wingDeg: M.HD.wingDeg, mode: 'HD', timeScale: TIME_SCALE, beltMs: 0, beltKmh: 0, fanRpm: 0, wheelOmega: 0, flowReady: false, flowProgress: 0, cpRange: [CP_MIN, CP_MAX] };
    const res = new THREE.Vector2();
    const perf = { smokeMs: 0, motesMs: 0 };
    // flow-job time slice (ms). While the Galleria is on screen (its scene was drawn since the last update) the job gets
    // what the previous frame left of ~14 ms of main-thread time — min(6, 14 − (frame − job)), at least 2 — a frame being
    // timed from the animation-frame start to the end of the task that ran update(). Sized that way the slice never
    // pushes a frame past its vsync, so while frames still average slower than 50 fps the frame rate is set elsewhere
    // (GPU, compositor): a smaller slice buys no frames and only drags the re-solve out, and the job may take 6 ms. Either
    // way update() itself stays within ~10 ms (`spent` = its time so far). Off screen (the batched updates of the idle
    // pre-solve) every update keeps 6 ms.
    const slice = { start: 0, end: 0, flow: 0, drawn: false, period: 16.7 };
    scene.onAfterRender = () => { slice.drawn = true; };
    const frameEnd = () => { slice.end = performance.now(); };
    function flowBudget(spent) {
      const now = performance.now(), tl = typeof document !== 'undefined' && document.timeline ? document.timeline.currentTime : null;
      const start = typeof tl === 'number' && tl <= now && now - tl < 100 ? tl : now;
      let b = 6;
      if (slice.drawn && slice.end > slice.start) {
        slice.period += 0.1 * (clamp(start - slice.start, 0, 100) - slice.period); // frame period, ~10-frame average
        b = clamp(Math.min(slice.period > 20 ? 6 : 14 - (slice.end - slice.start - slice.flow), 10 - spent), 2, 6);
      }
      slice.start = start; slice.drawn = false; slice.flow = 0; queueMicrotask(frameEnd);
      return b;
    }

    // WebGL context restore: every GL object made before the loss is gone, so the environment is baked again and the
    // render targets this scene owns are re-created rather than disposed (disposing them would touch objects of the dead
    // context). The flow job is plain JS and never touches the GL context.
    const glLost = () => { try { return !!renderer && renderer.getContext().isContextLost(); } catch (e) { return false; } };
    if (renderer && renderer.domElement && renderer.domElement.addEventListener) {
      renderer.domElement.addEventListener('webglcontextrestored', () => {
        // a prepared generator / replica / stand-in belong to the dead context: dropped, not disposed
        try { key.shadow.map = null; envRT = null; env.pm = env.scene = null; env.trash.length = 0; envDirty = true; bakeEnv(); } catch (e) { envDirty = true; /* retried from update() */ }
      }, false);
    }

    function setWindSpeed(kmh) { st.windTarget = clamp(num(kmh, st.windTarget), 0, 350); }
    function setViz(v) {
      if (v !== 'smoke' && v !== 'pressure' && v !== 'both' && v !== 'laser') return st.viz;
      const wasPsp = st.viz === 'pressure' || st.viz === 'both';
      st.viz = v; st.laser = v === 'laser';
      const isPsp = v === 'pressure' || v === 'both';
      if (isPsp && !wasPsp) st.reveal = flow.noseZ - 0.3;
      return st.viz;
    }
    function hasGeometry(car) { let n = 0; car.traverse((o) => { if ((o.isMesh || o.isInstancedMesh) && o.geometry) n++; }); return n > 0; }
    function recapture() { st.captureWanted = true; }
    // quarter-chord line of the rear wing (world), from the wing meshes' car-frame box — feeds the vortex lattice
    function wingHint(car) {
      try {
        const w = findWingMeshes(car, flow.includeMesh); if (!w) return null;
        const b = w.box, zq = b.min.z + 0.25 * (b.max.z - b.min.z), y = (b.min.y + b.max.y) / 2;
        const A = new THREE.Vector3(b.min.x, y, zq).applyMatrix4(car.matrixWorld), B = new THREE.Vector3(b.max.x, y, zq).applyMatrix4(car.matrixWorld);
        const chord = Math.hypot(b.max.z - b.min.z, Math.max(0, b.max.y - b.min.y - 0.03));
        return { a: [A.x, A.y, A.z], b: [B.x, B.y, B.z], chord };
      } catch (e) { return null; }
    }
    function setYaw(deg) { st.yawTarget = clamp(num(deg, 0), -10, 10); return st.yawTarget; }
    // pose signature: world-space bounding-box centres of the aero-relevant meshes (+ visibility). Wheel spin leaves it
    // unchanged; wing deploy / angle, doors, yaw or a swapped part change it → the flow is re-solved in the background.
    // Entry 0 = the car's own world pose (yaw, placement; never ignored); then one entry per mesh in car-local space.
    const _sb = new THREE.Vector3(), _inv = new THREE.Matrix4();
    function poseSignature(car) {
      const e = car.matrixWorld.elements;
      const out = [e[12], e[13], e[14], Math.round(Math.atan2(e[8], e[10]) * 1000) / 1000];
      _inv.copy(car.matrixWorld).invert();
      car.traverse((o) => {
        if (!(o.isMesh || o.isInstancedMesh) || !flow.includeMesh(o)) return;
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        o.geometry.boundingBox.getCenter(_sb).applyMatrix4(o.matrixWorld).applyMatrix4(_inv);
        out.push(_sb.x, _sb.y, _sb.z, visibleIn(o, car) ? 1 : 0);
      });
      return out;
    }
    // parts that keep moving (wheel spokes, spinning discs, fans …) are learnt and ignored after 12 consecutive changed
    // checks (2.4 s — longer than any door / wing transition); they count again after 2 s at rest
    let sigSpin = new Uint8Array(0), sigSkip = new Uint8Array(0), sigStill = new Uint8Array(0);
    const moved = (a, b, m) => Math.abs(a[m * 4] - b[m * 4]) > 0.012 || Math.abs(a[m * 4 + 1] - b[m * 4 + 1]) > 0.012 || Math.abs(a[m * 4 + 2] - b[m * 4 + 2]) > 0.012 || a[m * 4 + 3] !== b[m * 4 + 3];
    function sigDiffers(a, b) {
      if (!a || !b || a.length !== b.length) return true;
      for (let m = 0; m < a.length / 4; m++) if (!sigSkip[m] && moved(a, b, m)) return true;
      return false;
    }
    function sigLearn(sg, prev) {
      const n = sg.length / 4;
      if (sigSpin.length !== n || !prev || prev.length !== sg.length) { sigSpin = new Uint8Array(n); sigSkip = new Uint8Array(n); sigStill = new Uint8Array(n); return; }
      for (let m = 1; m < n; m++) {
        if (moved(sg, prev, m)) { sigStill[m] = 0; if (sigSpin[m] < 255) sigSpin[m]++; } else { sigSpin[m] = 0; if (sigStill[m] < 255) sigStill[m]++; }
        if (sigSpin[m] >= 12) sigSkip[m] = 1; else if (sigStill[m] >= 10) sigSkip[m] = 0;
      }
    }

    function update(dt, t, o = {}) {
      const u0 = performance.now();
      dt = clamp(num(dt, 1 / 60), 0, 0.1);
      st.time = num(t, st.time + dt);
      if (envDirty && renderer && !glLost() && (env.ready || performance.now() - env.t0 > ENV_WAIT)) { envDirty = false; try { bakeEnv(); } catch (e) { console.warn('[FGalleria] PMREM bake failed', e && e.message); } }
      { const lv = fqLevel(); if (lv !== st.smokeLevel) { st.smokeLevel = lv; smoke.setLevel(lv); } }
      if (typeof o.speedKmh === 'number' && isFinite(o.speedKmh) && o.speedKmh !== st.lastOptSpeed) { st.lastOptSpeed = o.speedKmh; setWindSpeed(o.speedKmh); }
      if (typeof o.mode === 'string' && M[o.mode]) st.mode = o.mode; else if (o.mode === 'auto') st.mode = 'HD';
      st.wingDeg = clamp(num(o.wingDeg, M[st.mode] ? M[st.mode].wingDeg : st.wingDeg), -5, 80);
      const car = o.carGroup || (carMount.children.length ? carMount.children[0] : null);
      if (car !== st.car) { st.car = car; psp.clear(); flow.reset(); smoke.reset(); st.captureWanted = !!car; st.sigCap = st.sigCur = null; }
      // yaw (turntable + car rotate together; the rake, walls and free stream stay put)
      st.yaw += clamp(st.yawTarget - st.yaw, -6 * dt, 6 * dt);
      tunnel.turnGroup.rotation.y = carMount.rotation.y = st.yaw * Math.PI / 180;
      if (st.captureWanted && car && hasGeometry(car) && !glLost()) {
        st.captureWanted = false; car.updateMatrixWorld(true);
        const soft = flow.st.cpValid > 0 && st.sigCap !== null;
        flow.begin(car, soft, wingHint(car)); st.sigCap = st.sigCur = poseSignature(car); st.sigChange = st.time;
      } else if (car && st.sigCap && st.time - st.sigCheck > 0.2) {
        st.sigCheck = st.time;
        const sg = poseSignature(car);
        sigLearn(sg, st.sigCur);
        if (sigDiffers(sg, st.sigCur)) { st.sigChange = st.time; if (sg.length !== (st.sigCur || []).length && psp.count) psp.build(car, findWingMeshes(car, flow.includeMesh)); }
        st.sigCur = sg;
        if (!flow.busy && st.time - st.sigChange > 0.3 && sigDiffers(sg, st.sigCap)) st.captureWanted = true;
      }
      // wind-tunnel fan dynamics: ~100 km/h/s slew, first-order settle
      const err = st.windTarget - st.wind; st.wind += clamp(err * 2.2, -130, 100) * dt; if (Math.abs(err) < 0.05) st.wind = st.windTarget;
      const Vr = st.wind / 3.6;                 // real m/s
      const U = Vr * TIME_SCALE;                // visual m/s

      // aero numbers
      const a = aeroAt(M, st.wingDeg); const q = 0.5 * M.rho * Vr * Vr;
      // yaw (model estimate, not a spec): Cd rises ~6 % and ClA falls ~5 % at 10°; side force CY ≈ 0.036 / deg
      const ps2 = st.yaw * st.yaw; a.cd *= 1 + 0.0006 * ps2; a.clA *= 1 - 0.0005 * ps2;
      metrics.yawDeg = st.yaw; metrics.sideForceN = q * 0.036 * st.yaw * M.area;
      metrics.windKmh = st.wind; metrics.cd = a.cd; metrics.clA = a.clA; metrics.balanceFront = a.bal;
      metrics.dragN = q * a.cd * M.area; metrics.downforceN = q * a.clA; metrics.downforceKg = metrics.downforceN / 9.81;
      metrics.downforceFrontN = metrics.downforceN * a.bal; metrics.downforceRearN = metrics.downforceN * (1 - a.bal);
      metrics.dragPowerKw = metrics.dragN * Vr / 1000; metrics.liftToDrag = a.clA / (a.cd * M.area);
      metrics.wingDeg = st.wingDeg; metrics.mode = st.mode; metrics.beltMs = U; metrics.beltKmh = st.wind;
      const rTyre = num(typeof SPEC !== 'undefined' && SPEC.tires && SPEC.tires.rear && SPEC.tires.rear.radius, 0.37);
      metrics.wheelOmega = U / rTyre; metrics.fanRpm = (st.wind / 350) * 520;
      metrics.flowReady = flow.st.phase === 'ready'; metrics.flowProgress = flow.st.progress;

      // circulations (normalised by U): wing Γ = clA_w / 2b ; underbody/diffuser Γ = clA_body / 2b (60% shed at the diffuser)
      const bw = Math.max(0.5, flow.wing.x1 - flow.wing.x0), bb = Math.max(0.5, flow.body.x1 - flow.body.x0);
      flow.setCirculation(a.wingClA / (2 * bw), 0.6 * M.bodyClA / (2 * bb));
      const wingT = clamp(Math.sin(clamp(st.wingDeg, 0, 90) * Math.PI / 180) * 1.6, 0, 1);

      // fan & belt (visual time)
      st.fanAngle += (metrics.fanRpm / 60) * TAU * TIME_SCALE * dt; tunnel.fan.rotation.z = -st.fanAngle;
      st.beltOff = (st.beltOff + U * dt / 4) % 1; T.belt.offset.y = st.beltOff;

      // viz fades
      const wantSmoke = st.viz !== 'pressure', wantPsp = st.viz === 'pressure' || st.viz === 'both';
      st.smokeFade = clamp(st.smokeFade + (wantSmoke ? 1 : -1) * dt * 2.5, 0, 1);
      st.pspFade = clamp(st.pspFade + (wantPsp ? 1 : -1) * dt * 2.5, 0, 1);
      smoke.mesh.visible = st.smokeFade > 0.001;
      smoke.uniforms.uFade.value = st.smokeFade * (st.viz === 'both' ? 0.75 : 1);
      smoke.uniforms.uTint.value = st.viz === 'both' ? 0.35 : 0.9;
      motes.uniforms.uFade.value = 0.35 + 0.65 * sstep(0, 8, U);
      // laser sheet sweeps nose → wake
      smoke.uniforms.uLaser.value = st.laser ? 1 : 0;
      if (st.laser) { st.laserZ += dt * 0.55; if (st.laserZ > 6.5) st.laserZ = flow.noseZ - 0.5; smoke.uniforms.uLaserZ.value = st.laserZ; }

      // PSP overlay
      if (wantPsp && car && (psp.car !== car || psp.count === 0)) psp.build(car, findWingMeshes(car, flow.includeMesh));
      psp.group.visible = st.pspFade > 0.001 && psp.count > 0;
      if (psp.group.visible) {
        // sectional c_l of the wing ∝ its share of the live circulation (≈ 2.0 in HD), stall above ~25°
        const gHD = aeroAt(M, M.HD.wingDeg).wingClA;
        psp.sync(2.0 * clamp(a.wingClA / Math.max(1e-3, gHD), 0, 1.15), sstep(24, 40, st.wingDeg));
        const target = wantPsp ? flow.tailZ + 0.6 : flow.noseZ - 0.4;
        st.reveal += clamp(target - st.reveal, -dt * 9, dt * 4.2);
        psp.uniforms.uReveal.value = st.reveal;
      } else if (!wantPsp) st.reveal = flow.noseZ - 0.4;
      psp.uniforms.uGridValid.value = flow.st.cpValid;
      floorShared.uGridValid.value = flow.st.cpValid; floorShared.uFloorCp.value = st.pspFade;

      // particles
      renderer && renderer.getDrawingBufferSize(res);
      if (res.x > 0) { smoke.uniforms.uRes.value.copy(res); motes.uniforms.uRes.value.copy(res); }
      const p0 = performance.now();
      smoke.update(dt, U, st.time, wingT, st.smokeFade > 0.001);
      const p1 = performance.now();
      motes.update(dt, U, st.time);
      const p2 = performance.now();
      perf.smokeMs = perf.smokeMs * 0.95 + (p1 - p0) * 0.05; perf.motesMs = perf.motesMs * 0.95 + (p2 - p1) * 0.05;
      if (st.smokeFade > 0.001) smoke.govern(p1 - p0, dt);
      tunnel.mats.strip.color.setRGB(0.93, 0.97, 1.0).multiplyScalar(7.0);

      // the flow job runs last, in its slice (flowBudget); on medium / low the SOR sweeps take half of it
      const budget = flowBudget(performance.now() - u0);
      if (flow.busy) { const lv = fqLevel(), f0 = performance.now(); flow.step(budget, lv === 'medium' || lv === 'low' ? 0.5 : 1); slice.flow = performance.now() - f0; }
    }

    const g = {
      scene, carMount, update, setWindSpeed, setViz, setYaw, recapture, metrics, perf,
      get viz() { return st.viz; }, get windTarget() { return st.windTarget; }, get yaw() { return st.yaw; },
      setLaser(on) { st.laser = !!on; if (on) st.laserZ = flow.noseZ - 0.5; },
      cpColor, cpLegend: { min: CP_MIN, max: CP_MAX, stops: CP_STOPS.map(s => ({ cp: s[0], color: s[1] })), css: 'linear-gradient(90deg,' + [-1.5, -1.2, -0.9, -0.6, -0.3, -0.1, 0, 0.1, 0.25, 0.45, 0.7, 1.0].map(c => cpColor(c) + ' ' + (((c + 1.5) / 2.5) * 100).toFixed(1) + '%').join(',') + ')' },
      renderHints: { exposure: 1.0, bloom: { strength: 0.32, radius: 0.5, threshold: 1.1 }, toneMapping: 'neutral' },
      cameraPresets: {
        side: { position: [-6.3, 1.0, 0.45], target: [0, 0.66, 0.45], fov: 40 },
        threeQuarter: { position: [-4.6, 1.75, -5.2], target: [0, 0.62, 0.3], fov: 38 },
        rearWake: { position: [3.2, 2.1, 8.6], target: [0, 0.75, 1.0], fov: 40 },
        top: { position: [0.01, 6.6, 0.9], target: [0, 0, 0.9], fov: 42 },
        upstream: { position: [2.2, 1.25, -9.5], target: [0, 0.7, 0], fov: 36 },
        rake: { position: [2.4, 1.1, -7.2], target: [0, 0.8, -3.6], fov: 40 },
      },
      bounds: { xMin: -TUN.hw + 0.5, xMax: TUN.hw - 0.5, yMin: 0.12, yMax: TUN.H - 0.4, zMin: TUN.zUp + 1, zMax: TUN.zDn - 0.5 },
      get flowInfo() { const s = flow.st; return { phase: s.phase, progress: +s.progress.toFixed(3), source: s.source, iters: s.iters.slice(), resid: s.resid, ms: { ...s.ms }, wing: { ...flow.wing }, fine: flow.fine ? { nx: flow.fine.nx, ny: flow.fine.ny, nz: flow.fine.nz, solid: flow.fine.nSolid } : null, particles: smoke.count, psp: psp.count }; },
      _flow: flow, _smoke: smoke, _psp: psp,
      get _sigInfo() { const a = st.sigCap || [], b = st.sigCur || []; let m = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) m = Math.max(m, Math.abs(a[i] - b[i])); let sk = 0; for (let i = 0; i < sigSkip.length; i++) sk += sigSkip[i]; return { n: a.length / 4, skip: sk, m, change: st.sigChange, check: st.sigCheck, time: st.time, busy: flow.busy, want: st.captureWanted, captures: flow.st.captures }; },
      _setSweeps(n) { FINE_SWEEPS = Math.max(10, n | 0); st.captureWanted = true; },
      probe(x, y, z) { const o = flow.sample(x, y, z); return { v: [o.vx, o.vy, o.vz].map(v => +v.toFixed(3)), cp: +o.cp.toFixed(3), k: +o.k.toFixed(3), sd: +o.sd.toFixed(3) }; },
      dispose() {
        psp.clear(); scene.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
        for (const k of Object.keys(T)) T[k].dispose(); flow.cpTex.dispose(); if (envRT) envRT.dispose();
        if (env.pm) env.pm.dispose(); for (const d of env.trash.splice(0)) d.dispose();
      },
    };
    return g;
  }

  return { createGalleria, cpColor, aeroAt: (deg) => aeroAt(aeroModes(), deg), TIME_SCALE };
})();