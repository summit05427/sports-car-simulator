import * as THREE from 'three';
import { SPEC } from './spec.js';

// ════════════════════════════════ reveal.js (FReveal) ════════════════════════════════
// FReveal — the "Prima Mondiale" silk-cover reveal (Svelamento, DESIGN.md §11.2).
// A real-time Verlet/PBD cloth (90×128 particles: structural + shear + bend constraints, fixed 120 Hz sub-steps,
// quadratic aerodynamic drag, separable turbulence, long-range tethers while held) draped over whatever car group is
// passed in. Collision uses a height field captured at init by rendering the car top-down with an orthographic camera
// into a float render target (readRenderTargetPixels) + a stacked-prism side-exit field, the ground plane, and
// Coulomb friction with a static threshold (the silk clings to the haunches and sags into the valleys).
// Rendering: the particle grid is uploaded to an RGBA32F texture each frame and the visible surface is a finer mesh
// whose vertices sit on the bicubic B-spline through the particles (analytic normals + tangents on the GPU; the
// same evaluation drives the shadow depth/distance materials). An invisible coarse proxy feeds screen-space AO
// pre-passes; a depth pre-pass makes the final fade dissolve the cover as one surface.
// Material: Rosso satin — MeshPhysicalMaterial with sheen + anisotropic GGX, tiled warp-streak weave normal map, a
// crêpe (low-specular) reverse side, a gold-piped hem with a small woven tricolore ribbon tab at the front centre, and
// gold-thread embroidered typography only — the "541 P" monogram on the hood and a "Prima Mondiale" lockup on the tail
// (procedural canvas atlas, no emblems) — injected via onBeforeCompile.
//
// Contract:
//   FReveal.createReveal({ renderer, carGroup, scene, subdivision? }) -> rv
//   rv.drape(opts?)        // { animate:false } — instant pre-simulated drape (cached per collider) or a lowered drop
//   rv.pull(onDone, opts?) // { duration:4.6 } — two assistants grip the front hem, lift it over the fenders, roof and
//                          //   tail, flick it up and let go; the silk floats down behind the car and fades; onDone at T
//   rv.update(dt); rv.mesh; rv.active; rv.state ('hidden'|'draping'|'draped'|'pulling'|'done'); rv.progress (0..1 of pull)
//   extras: rv.rebuildCollider(), rv.material, rv.stats, rv.collider, rv.setVisible(bool), rv.dispose()
// The cover is simulated in car-local space; its meshes (cover + AO proxy + fade pre-pass, added to `scene` or kept
// beside rv.mesh's parent) follow carGroup's world matrix every update, so turntables/re-mounts just work.
export const FReveal = (() => {
  const CFG = {
    nx: 90, nz: 128,              // particles across (x) / along (z)
    sub: 2,                       // render subdivision: SUB×SUB bicubic B-spline vertices per cloth cell (GPU); 3 at 'ultra'
    width: 4.75, length: 6.7,     // flat sheet size (m): drapes to the floor with a hand-span of pooling
    hz: 120,                      // fixed sub-step rate (Hz)
    maxSub: 5,                    // max sub-steps per frame (frame dt clamp)
    structIters: 2,
    budgetMs: 3.0,                // per-frame sim budget; sustained overruns → 1 structural iteration
    kStretch: 1.0, kCompress: 0.5, kShear: 0.6, kBend: 0.2,
    gravity: -9.81,
    damping: 0.9985,              // per sub-step velocity retention (internal friction)
    areaMass: 0.13,               // kg/m² (heavy silk satin ≈ 110–150 g/m²)
    cdNormal: 1.05,               // flat-plate normal drag coefficient
    cdTangent: 0.05,
    rho: 1.225,
    carMargin: 0.016, groundMargin: 0.004,
    muCar: 0.32, muGround: 0.62, staticCar: 0.00005, staticGround: 0.0001,
    hfTexel: 0.0125,              // height-field resolution (m)
    tailor: true, hemKeep: 0.24,
    faceCollide: true,
    fastPins: true,               // pull uses the equal-mass fast solver + re-imposed kinematic pins (≈15% cheaper)
    billow: 0.05,                 // initial undulation of the dropped sheet (m) → slack that lands as natural folds  // made-to-measure: hem sits this far (m) outside the body line on the floor
    sleepDisp: 0.00022,           // draped cloth sleeps once the mean drift per sub-step falls below this (m)
  };
  const ROSSO_SATIN = '#8e000b';
  const GOLD = '#c8a456';
  // front hem tab: a woven tricolore grosgrain ribbon folded over the hem on the centreline, running from the hem
  // across the floor pool and a hand-span up the nose (m of cloth)
  const TAB = { width: 0.09, length: 0.28 };
  function tricoloreLinear() {
    let t = null;
    try { t = (typeof SPEC !== 'undefined' && SPEC.palette && Array.isArray(SPEC.palette.tricolore)) ? SPEC.palette.tricolore : null; } catch (e) { t = null; }
    if (!t || t.length < 3) t = ['#009246', '#ffffff', '#ce2b37'];
    const c = t.slice(0, 3).map((h) => { try { return new THREE.Color(h); } catch (e) { return new THREE.Color(0.5, 0.5, 0.5); } });
    c[1].multiplyScalar(0.8);                       // silk-white yarn, not paper white
    return c;
  }

  // ════════════════════════════════════════════════════════════════════════════════════
  // Height field capture (top-down orthographic render of the car into a float target)
  // ════════════════════════════════════════════════════════════════════════════════════
  const HF_VS = `
    varying float vH;
    void main() {
      vec4 p = vec4(position, 1.0);
      #ifdef USE_INSTANCING
        p = instanceMatrix * p;
      #endif
      vec4 wp = modelMatrix * p;
      vH = wp.y;
      gl_Position = projectionMatrix * viewMatrix * wp;
    }`;
  const HF_FS_FLOAT = `
    varying float vH;
    void main() { gl_FragColor = vec4(vH, 1.0, 0.0, 1.0); }`;
  const HF_FS_PACK = `
    varying float vH;
    void main() {
      float h = clamp(vH / 2.56, 0.0, 0.99998) * 65535.0;
      float hi = floor(h / 256.0); float lo = h - hi * 256.0;
      gl_FragColor = vec4(hi / 255.0, lo / 255.0, 1.0, 1.0);
    }`;

  function specNum(path, fallback) {
    try {
      let o = (typeof SPEC !== 'undefined') ? SPEC : null;
      for (const k of path.split('.')) { if (!o) break; o = o[k]; }
      return (typeof o === 'number' && isFinite(o)) ? o : fallback;
    } catch (e) { return fallback; }
  }

  function makeHF(x0, z0, w, h, dx, dz) {
    return { x0, z0, w, h, dx, dz, inv: 1 / dx, invz: 1 / dz, H: new Float32Array(w * h), maxH: 0, source: 'none' };
  }

  function captureHeightField(renderer, carGroup) {
    const noseZ = specNum('dims.noseZ', -2.39), tailZ = specNum('dims.tailZ', 2.39);
    const halfW = specNum('dims.halfWidth', 1.025), carH = specNum('dims.height', 1.13);
    if (!renderer || !carGroup) return null;
    const inv = new THREE.Matrix4(), rel = new THREE.Matrix4();
    carGroup.updateWorldMatrix(true, true);
    inv.copy(carGroup.matrixWorld).invert();
    const gl = renderer.getContext ? renderer.getContext() : null;
    const canFloat = !!(renderer.capabilities && renderer.capabilities.isWebGL2 !== false && renderer.extensions && renderer.extensions.has('EXT_color_buffer_float'));
    const mat = new THREE.ShaderMaterial({ vertexShader: HF_VS, fragmentShader: canFloat ? HF_FS_FLOAT : HF_FS_PACK, side: THREE.DoubleSide });
    const tmpScene = new THREE.Scene();
    const box = new THREE.Box3(), tb = new THREE.Box3();
    let n = 0;
    carGroup.traverseVisible((o) => {
      if (!o.isMesh || o.isSprite || o.isBatchedMesh) return;
      if (o.userData && (o.userData.noCover || o.userData.noCollide)) return;
      const g = o.geometry; if (!g || !g.attributes || !g.attributes.position) return;
      const m = o.material;
      if (Array.isArray(m) ? m.every((x) => !x || x.visible === false) : (!m || m.visible === false)) return;
      rel.multiplyMatrices(inv, o.matrixWorld);
      if (!g.boundingBox) g.computeBoundingBox();
      tb.copy(g.boundingBox).applyMatrix4(rel);
      if (!o.isInstancedMesh && tb.max.y < 0.03) return;                // contact-shadow / reflection planes
      if (!o.isInstancedMesh && (tb.max.x - tb.min.x > 7 || tb.max.z - tb.min.z > 9)) return; // floors / sky
      let p;
      if (o.isInstancedMesh) { p = new THREE.InstancedMesh(g, mat, o.count); p.instanceMatrix = o.instanceMatrix; }
      else p = new THREE.Mesh(g, mat);
      p.matrixAutoUpdate = false; p.matrix.copy(rel); p.frustumCulled = false;
      tmpScene.add(p);
      if (!o.isInstancedMesh) box.union(tb);
      n++;
    });
    if (!n) { mat.dispose(); return null; }
    // capture window (car-local), clamped to a sane envelope around SPEC dims
    const pad = 0.7;                                                  // include a floor ring for the hem distance field
    let xMin = Math.max(box.isEmpty() ? -halfW : box.min.x, -halfW - 0.55) - pad;
    let xMax = Math.min(box.isEmpty() ? halfW : box.max.x, halfW + 0.55) + pad;
    let zMin = Math.max(box.isEmpty() ? noseZ : box.min.z, noseZ - 0.6) - pad;
    let zMax = Math.min(box.isEmpty() ? tailZ : box.max.z, tailZ + 0.6) + pad;
    const w = Math.min(360, Math.max(64, Math.ceil((xMax - xMin) / CFG.hfTexel)));
    const h = Math.min(640, Math.max(64, Math.ceil((zMax - zMin) / CFG.hfTexel)));
    const dx = (xMax - xMin) / w, dz = (zMax - zMin) / h;
    const cx = (xMin + xMax) / 2, cz = (zMin + zMax) / 2;
    const cam = new THREE.OrthographicCamera(-(xMax - xMin) / 2, (xMax - xMin) / 2, (zMax - zMin) / 2, -(zMax - zMin) / 2, 0.05, 30);
    cam.position.set(cx, 12, cz); cam.rotation.set(-Math.PI / 2, 0, 0); cam.updateMatrixWorld(true);
    // screen right = +X, screen up = −Z  → framebuffer row 0 (bottom) = zMax
    const rt = new THREE.WebGLRenderTarget(w, h, {
      type: canFloat ? THREE.FloatType : THREE.UnsignedByteType, format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true, generateMipmaps: false,
    });
    const hf = makeHF(xMin + dx * 0.5, zMin + dz * 0.5, w, h, dx, dz);
    const prevRT = renderer.getRenderTarget();
    const prevClear = new THREE.Color(); renderer.getClearColor(prevClear);
    const prevAlpha = renderer.getClearAlpha(), prevAuto = renderer.autoClear;
    const prevShadowAuto = renderer.shadowMap ? renderer.shadowMap.autoUpdate : true;
    let ok = false;
    try {
      if (renderer.shadowMap) renderer.shadowMap.autoUpdate = false;
      renderer.setRenderTarget(rt);
      renderer.setClearColor(0x000000, 0); renderer.autoClear = true;
      renderer.clear(true, true, true);
      renderer.render(tmpScene, cam);
      const buf = canFloat ? new Float32Array(w * h * 4) : new Uint8Array(w * h * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, w, h, buf);
      const maxAllowed = carH + 0.6;
      let mx = 0, covered = 0;
      for (let py = 0; py < h; py++) {
        const iz = h - 1 - py;                                          // flip: row 0 = zMax
        for (let px = 0; px < w; px++) {
          const k = (py * w + px) * 4;
          let v = 0;
          if (canFloat) { if (buf[k + 1] > 0.5) v = buf[k]; }
          else if (buf[k + 2] > 127) v = ((buf[k] * 256 + buf[k + 1]) / 65535) * 2.56;
          if (!(v > 0)) v = 0; if (v > maxAllowed) v = maxAllowed;
          if (v > 0.02) covered++;
          hf.H[iz * w + px] = v; if (v > mx) mx = v;
        }
      }
      hf.maxH = mx;
      ok = mx > 0.3 && covered > 200;
      hf.source = canFloat ? 'render-float' : 'render-packed';
    } catch (e) { ok = false; }
    finally {
      renderer.setRenderTarget(prevRT);
      renderer.setClearColor(prevClear, prevAlpha); renderer.autoClear = prevAuto;
      if (renderer.shadowMap) { renderer.shadowMap.autoUpdate = prevShadowAuto; renderer.shadowMap.needsUpdate = true; }
      rt.dispose(); mat.dispose();
    }
    if (!ok) return null;
    postProcessHF(hf);
    return hf;
  }

  // Fallback when no car/renderer: an analytic mid-engine berlinetta envelope from SPEC.
  function analyticHeightField() {
    const noseZ = specNum('dims.noseZ', -2.39), tailZ = specNum('dims.tailZ', 2.39);
    const halfW = specNum('dims.halfWidth', 1.025), carH = specNum('dims.height', 1.13);
    const xMin = -halfW - 0.2, xMax = halfW + 0.2, zMin = noseZ - 0.2, zMax = tailZ + 0.2;
    const w = Math.ceil((xMax - xMin) / 0.02), h = Math.ceil((zMax - zMin) / 0.02);
    const dx = (xMax - xMin) / w, dz = (zMax - zMin) / h;
    const hf = makeHF(xMin + dx / 2, zMin + dz / 2, w, h, dx, dz);
    const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    for (let iz = 0; iz < h; iz++) {
      const z = hf.z0 + iz * dz; const zt = (z - noseZ) / (tailZ - noseZ);
      const hw = halfW * (0.82 + 0.18 * Math.sin(Math.PI * Math.min(1, zt * 1.15)));
      const top = 0.42 + 0.4 * sm(0, 0.35, zt) + 0.12 * sm(0.55, 0.8, zt);
      for (let ix = 0; ix < w; ix++) {
        const x = hf.x0 + ix * dx; const ax = Math.abs(x) / hw;
        let v = 0;
        if (ax < 1 && zt > 0 && zt < 1) {
          v = top * Math.pow(1 - Math.pow(ax, 4), 0.25) * sm(0, 0.03, zt) * (1 - sm(0.97, 1, zt) * 0.5);
          const cz = (zt - 0.48) / 0.2, cxn = x / 0.62;
          const q = 1 - cz * cz - cxn * cxn;
          if (q > 0) v = Math.max(v, 0.78 + (carH - 0.78) * Math.sqrt(q));
        }
        hf.H[iz * w + ix] = v; if (v > hf.maxH) hf.maxH = v;
      }
    }
    hf.source = 'analytic';
    postProcessHF(hf);
    return hf;
  }

  // Dilate (so the fabric stands off thin features & can't fall into narrow slots) then smooth slightly.
  function postProcessHF(hf) {
    const { w, h } = hf; let A = hf.H, B = new Float32Array(w * h);
    const R = 3;
    for (let z = 0; z < h; z++) for (let x = 0; x < w; x++) {
      let m = 0; for (let k = -R; k <= R; k++) { const xx = x + k; if (xx >= 0 && xx < w) { const v = A[z * w + xx]; if (v > m) m = v; } }
      B[z * w + x] = m;
    }
    for (let z = 0; z < h; z++) for (let x = 0; x < w; x++) {
      let m = 0; for (let k = -R; k <= R; k++) { const zz = z + k; if (zz >= 0 && zz < h) { const v = B[zz * w + x]; if (v > m) m = v; } }
      A[z * w + x] = m;
    }
    // round the crests (fabric can't follow a knife edge; also keeps contact normals stable): separable box blur ×2,
    // then keep the envelope close to the dilated shape: max(blurred, dilated − 1 cm)
    const Cc = new Float32Array(w * h); Cc.set(A);
    const RB = 2;
    for (let pass = 0; pass < 2; pass++) {
      for (let z = 0; z < h; z++) for (let x = 0; x < w; x++) {
        let s = 0, c = 0; for (let k = -RB; k <= RB; k++) { const xx = x + k; if (xx >= 0 && xx < w) { s += Cc[z * w + xx]; c++; } }
        B[z * w + x] = s / c;
      }
      for (let z = 0; z < h; z++) for (let x = 0; x < w; x++) {
        let s = 0, c = 0; for (let k = -RB; k <= RB; k++) { const zz = z + k; if (zz >= 0 && zz < h) { s += B[zz * w + x]; c++; } }
        Cc[z * w + x] = s / c;
      }
    }
    for (let i = 0; i < w * h; i++) A[i] = Math.max(Cc[i], A[i] - 0.01);
    hf.H = A;
    let mx = 0; for (let i = 0; i < w * h; i++) if (A[i] > mx) mx = A[i];
    hf.maxH = mx;
    // car bounds within the field (cells above 5 cm)
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let z = 0; z < h; z++) for (let x = 0; x < w; x++) if (A[z * w + x] > 0.05) {
      const X = hf.x0 + x * hf.dx, Z = hf.z0 + z * hf.dz;
      if (X < x0) x0 = X; if (X > x1) x1 = X; if (Z < z0) z0 = Z; if (Z > z1) z1 = Z;
    }
    hf.bounds = isFinite(x0) ? { x0, x1, z0, z1 } : { x0: -1, x1: 1, z0: -2.4, z1: 2.4 };
    // footprint distance transform (two-pass chamfer, metres) — used to tailor the hem around the body line
    const D = new Float32Array(w * h), INF = 1e6, a = hf.dx, c = hf.dz, dg = Math.hypot(hf.dx, hf.dz);
    for (let i = 0; i < w * h; i++) D[i] = A[i] > 0.04 ? 0 : INF;
    for (let z = 0; z < h; z++) for (let x = 0; x < w; x++) {
      const i = z * w + x; let v = D[i];
      if (x > 0 && D[i - 1] + a < v) v = D[i - 1] + a;
      if (z > 0) {
        if (D[i - w] + c < v) v = D[i - w] + c;
        if (x > 0 && D[i - w - 1] + dg < v) v = D[i - w - 1] + dg;
        if (x < w - 1 && D[i - w + 1] + dg < v) v = D[i - w + 1] + dg;
      }
      D[i] = v;
    }
    for (let z = h - 1; z >= 0; z--) for (let x = w - 1; x >= 0; x--) {
      const i = z * w + x; let v = D[i];
      if (x < w - 1 && D[i + 1] + a < v) v = D[i + 1] + a;
      if (z < h - 1) {
        if (D[i + w] + c < v) v = D[i + w] + c;
        if (x < w - 1 && D[i + w + 1] + dg < v) v = D[i + w + 1] + dg;
        if (x > 0 && D[i + w - 1] + dg < v) v = D[i + w - 1] + dg;
      }
      D[i] = v;
    }
    hf.D = D;
    // stacked-prism SDF: for height levels L, the horizontal distance from an occupied cell (H > L) to free space.
    // A particle below the surface exits along the shorter of: straight up, or sideways at its own height.
    const lw = Math.ceil(w / 2), lh = Math.ceil(h / 2);
    const LV = [0.04, 0.1, 0.17, 0.25, 0.33, 0.41, 0.49, 0.57, 0.65, 0.73, 0.81, 0.89, 0.97, 1.05, 1.13, 1.22];
    const ldx = hf.dx * 2, ldz = hf.dz * 2, ldg = Math.hypot(ldx, ldz);
    const Hl = new Float32Array(lw * lh);
    for (let z = 0; z < lh; z++) for (let x = 0; x < lw; x++) {
      let m = 0;
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) { const xx = Math.min(w - 1, x * 2 + i), zz = Math.min(h - 1, z * 2 + j); const v = A[zz * w + xx]; if (v > m) m = v; }
      Hl[z * lw + x] = m;
    }
    hf.lv = { w: lw, h: lh, dx: ldx, dz: ldz, x0: hf.x0 + hf.dx * 0.5, z0: hf.z0 + hf.dz * 0.5, levels: LV, fields: [] };
    for (const L of LV) {
      const F = new Float32Array(lw * lh);
      for (let i = 0; i < lw * lh; i++) F[i] = Hl[i] > L ? INF : 0;
      for (let z = 0; z < lh; z++) for (let x = 0; x < lw; x++) {
        const i = z * lw + x; let v = F[i]; if (v === 0) continue;
        v = Math.min(v, x > 0 ? F[i - 1] + ldx : ldx, z > 0 ? F[i - lw] + ldz : ldz);
        if (z > 0) { if (x > 0) v = Math.min(v, F[i - lw - 1] + ldg); if (x < lw - 1) v = Math.min(v, F[i - lw + 1] + ldg); }
        F[i] = v;
      }
      for (let z = lh - 1; z >= 0; z--) for (let x = lw - 1; x >= 0; x--) {
        const i = z * lw + x; let v = F[i]; if (v === 0) continue;
        v = Math.min(v, x < lw - 1 ? F[i + 1] + ldx : ldx, z < lh - 1 ? F[i + lw] + ldz : ldz);
        if (z < lh - 1) { if (x < lw - 1) v = Math.min(v, F[i + lw + 1] + ldg); if (x > 0) v = Math.min(v, F[i + lw - 1] + ldg); }
        F[i] = v;
      }
      hf.lv.fields.push(F);
    }
  }

  // sideways exit for a point at height y inside the car prism: returns distance (m) and outward direction in out[]
  function sideExit(hf, x, y, z, out) {
    const lv = hf.lv; if (!lv) return -1;
    const LV = lv.levels; let li = 0;
    while (li < LV.length - 1 && LV[li + 1] <= y) li++;
    const t = li < LV.length - 1 ? Math.min(1, Math.max(0, (y - LV[li]) / (LV[li + 1] - LV[li]))) : 0;
    const fx = (x - lv.x0) / lv.dx, fz = (z - lv.z0) / lv.dz;
    if (fx < 1 || fz < 1 || fx >= lv.w - 2 || fz >= lv.h - 2) return -1;
    const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz, W = lv.w, c = iz * W + ix;
    let d = 0, gx = 0, gz = 0;
    for (let q = 0; q < 2; q++) {
      const wq = q === 0 ? 1 - t : t; if (wq <= 0) continue;
      const F = lv.fields[Math.min(LV.length - 1, li + q)];
      d += wq * ((F[c] * (1 - tx) + F[c + 1] * tx) * (1 - tz) + (F[c + W] * (1 - tx) + F[c + W + 1] * tx) * tz);
      gx += wq * ((F[c + 1] - F[c - 1]) + (F[c + W + 1] - F[c + W - 1]));
      gz += wq * ((F[c + W] - F[c - W]) + (F[c + W + 1] - F[c - W + 1]));
    }
    if (d <= 0) return 0;
    const gl = Math.hypot(gx, gz);
    if (gl < 1e-6) return -1;
    out[0] = -gx / gl; out[1] = -gz / gl;
    return d;
  }


  function sampleHF(hf, x, z) {
    const fx = (x - hf.x0) * hf.inv, fz = (z - hf.z0) * hf.invz;
    if (fx < 0 || fz < 0 || fx >= hf.w - 1 || fz >= hf.h - 1) return 0;
    const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz, k = iz * hf.w + ix, H = hf.H;
    return (H[k] * (1 - tx) + H[k + 1] * tx) * (1 - tz) + (H[k + hf.w] * (1 - tx) + H[k + hf.w + 1] * tx) * tz;
  }

  // ════════════════════════════════════════════════════════════════════════════════════
  // Procedural textures
  // ════════════════════════════════════════════════════════════════════════════════════
  function mkCanvas(w, h) {
    const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
  }

  // height (Float32Array, 0..1) → tangent-space normal map RGBA (wraps if tile)
  function heightToNormal(H, w, h, strength, wrap) {
    const out = new Uint8ClampedArray(w * h * 4);
    const at = (x, y) => {
      if (wrap) { x = (x + w) % w; y = (y + h) % h; } else { x = x < 0 ? 0 : x >= w ? w - 1 : x; y = y < 0 ? 0 : y >= h ? h - 1 : y; }
      return H[y * w + x];
    };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;   // canvas y is down; texture +v is up (flipY)
      let nx = -dx, ny = dy, nz = 1; const l = 1 / Math.hypot(nx, ny, nz);
      nx *= l; ny *= l; nz *= l;
      const k = (y * w + x) * 4;
      out[k] = (nx * 0.5 + 0.5) * 255; out[k + 1] = (ny * 0.5 + 0.5) * 255; out[k + 2] = (nz * 0.5 + 0.5) * 255; out[k + 3] = 255;
    }
    return out;
  }

  function hash2(x, y) { let n = (x * 374761393 + y * 668265263) | 0; n = (n ^ (n >>> 13)) * 1274126177; n = n ^ (n >>> 16); return (n >>> 0) / 4294967295; }

  // Silk satin surface tile (seamless 512², ≈ 0.3 m): warp-direction float streaks of varying width/height (what gives
  // real satin its streaky, liquid sheen at viewing distance) + fine fibre noise. Warp runs along the sheet's length (v).
  function makeWeaveTexture() {
    const N = 512; const H = new Float32Array(N * N);
    // column profile: sum of random-width streaks (periodic in x)
    const col = new Float32Array(N);
    for (let s = 0; s < 70; s++) {
      const cx = hash2(s, 11) * N, w = 1.5 + hash2(s, 23) * 9, a = (hash2(s, 37) - 0.5) * 2;
      for (let x = 0; x < N; x++) { let d = Math.abs(x - cx); d = Math.min(d, N - d); col[x] += a * Math.exp(-(d * d) / (w * w)); }
    }
    for (let y = 0; y < N; y++) {
      const ty = y / N * Math.PI * 2;
      for (let x = 0; x < N; x++) {
        const tx = x / N * Math.PI * 2;
        // streaks wander slightly and fade in/out along their length (periodic → seamless)
        const xs = (x + Math.round(3 * Math.sin(ty * 2 + tx * 3))) & (N - 1);
        const along = 0.75 + 0.25 * Math.sin(ty * 3 + hash2(x >> 3, 5) * 6.283);
        let v = col[xs] * along;
        v += (hash2(x, y) - 0.5) * 0.18 + (hash2(x >> 1, y >> 4) - 0.5) * 0.22;     // fibres, elongated along v
        H[y * N + x] = v;
      }
    }
    const px = heightToNormal(H, N, N, 0.9, true);
    const c = mkCanvas(N, N); const ctx = c.getContext('2d');
    ctx.putImageData(new ImageData(px, N, N), 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.colorSpace = THREE.NoColorSpace;
    tex.anisotropy = 8; tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter;
    return tex;
  }

  // Model designation for the embroidered monogram: SPEC.model, else SPEC.name (both '541 P'); '' → generic lockup.
  function conceptName() {
    try {
      if (typeof SPEC !== 'undefined') {
        for (const v of [SPEC.model, SPEC.name]) {
          const s = String(v || '').trim();
          if (s && !/^concept$/i.test(s)) return s.toUpperCase();
        }
      }
    } catch (e) { /* ignore */ }
    return '';
  }

  // Embroidery atlas (typography only — no emblems): region A (top 1024×1024) = hood monogram "541 P" over a thin rule
  // and a spaced "PROTOTIPO"; region B (bottom 1024×512) = tail lockup "PRIMA MONDIALE" · rule · "MMXXVII".
  // Returns { colorTex (sRGB, alpha = thread coverage), normalTex }.
  const EMB_FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';
  function makeEmbroidery() {
    const W = 1024, H = 1536;
    const mask = mkCanvas(W, H), mctx = mask.getContext('2d');
    // satin-stitch lay per band of the atlas: large numerals are fill-stitched on a diagonal, small lettering and
    // rules are laid vertically (across the stroke) — [y0, y1, angle]
    const lay = [];
    // ── motif masks
    const drawMotifs = (ctx, fill) => {
      ctx.save();
      ctx.fillStyle = fill; ctx.strokeStyle = fill;
      ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      const setLS = (v) => { try { ctx.letterSpacing = v; } catch (e) { /* older canvas: no tracking */ } };
      // tracking adds space after every glyph (incl. the last): nudge right by half of it to stay optically centred
      const text = (s, weight, px, track, x, y) => { ctx.font = `${weight} ${px}px ${EMB_FONT}`; setLS(track + 'px'); ctx.fillText(s, x + track / 2, y); };
      const nm = conceptName();
      // region A (hood): the model designation as a quiet monogram lockup
      if (nm) {
        // fit the designation to ≈ 560 px (≈ 0.7 m on the hood) whatever its length
        let px = 180; ctx.font = `500 ${px}px ${EMB_FONT}`; setLS('20px');
        const w0 = ctx.measureText(nm).width; if (w0 > 560) px = Math.max(90, Math.floor(px * 560 / w0));
        text(nm, 500, px, Math.round(px * 0.11), 512, 500);
        lay.push([500 - px * 0.78, 512, 0.95]);
        ctx.fillRect(512 - 120, 562, 240, 5);
        text('PROTOTIPO', 600, 44, 22, 512, 648);
      } else {
        text('PROTOTIPO', 600, 96, 36, 512, 520);
        ctx.fillRect(512 - 120, 572, 240, 5);
      }
      // region B (tail): Prima Mondiale lockup
      text('PRIMA MONDIALE', 600, 40, 22, 512, 1024 + 196);
      ctx.fillRect(512 - 70, 1024 + 236, 140, 4);
      text('MMXXVII', 500, 86, 30, 512, 1024 + 352);
      ctx.restore();
    };
    mctx.clearRect(0, 0, W, H);
    drawMotifs(mctx, '#fff');
    const md = mctx.getImageData(0, 0, W, H).data;
    // ── height: raised padding + satin-stitch ridges (direction varies by region) + outline cord
    const Hh = new Float32Array(W * H), laneV = new Float32Array(W * H);
    const cov = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) cov[i] = md[i * 4 + 3] / 255;
    // edge cord (split-stitch outline) from mask gradient
    const edge = new Float32Array(W * H);
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const g = Math.abs(cov[i + 1] - cov[i - 1]) + Math.abs(cov[i + W] - cov[i - W]);
      edge[i] = Math.min(1, g * 1.2);
    }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x; const c = cov[i]; if (c <= 0 && edge[i] <= 0) continue;
      // satin stitch: parallel ridges; the large numerals use a diagonal fill lay, lettering and rules a vertical one
      let ang = 1.5708;
      for (const L of lay) if (y >= L[0] && y < L[1]) { ang = L[2]; break; }
      const fillLay = ang !== 1.5708;
      const s = x * Math.cos(ang) + y * Math.sin(ang);
      // stitches are laid in ~7 mm lanes (brick-offset): each lane has its own thread tension → the lanes catch the
      // light differently, which is what makes embroidery read as thread at viewing distance
      const t = -x * Math.sin(ang) + y * Math.cos(ang), lane = Math.floor(t / 6.0);
      const ridge = 0.5 + 0.5 * Math.cos((s + hash2(lane, 3) * 4.2) * (2 * Math.PI / 4.2));
      const jitter = (hash2(x >> 1, y >> 1) - 0.5) * 0.15;
      const lf = t / 6.0 - lane, laneEdge = Math.min(lf, 1 - lf) < 0.12 ? -0.12 : 0;   // the needle-down groove
      Hh[i] = c * (0.55 + 0.35 * ridge + jitter + laneEdge) + edge[i] * 0.3;
      laneV[i] = hash2(lane, fillLay ? 17 : 29);
    }
    // soften: small separable blur on height (thread roundness)
    const tmp = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; tmp[i] = (Hh[i - 1] + 2 * Hh[i] + Hh[i + 1]) * 0.25; }
    for (let y = 1; y < H - 1; y++) for (let x = 0; x < W; x++) { const i = y * W + x; Hh[i] = (tmp[i - W] + 2 * tmp[i] + tmp[i + W]) * 0.25; }
    const npx = heightToNormal(Hh, W, H, 3.4, false);
    const nC = mkCanvas(W, H); nC.getContext('2d').putImageData(new ImageData(npx, W, H), 0, 0);
    // ── colour: gold thread with per-stitch brightness variation; alpha = coverage
    const cC = mkCanvas(W, H), cctx = cC.getContext('2d');
    const img = cctx.createImageData(W, H), d = img.data;
    const g0 = [0.86, 0.66, 0.31];                     // antique gold (Oro) thread
    for (let i = 0; i < W * H; i++) {
      const a = Math.max(cov[i], edge[i] * 0.8);
      if (a <= 0) continue;
      const shade = (0.64 + 0.46 * Hh[i]) * (0.86 + 0.24 * laneV[i]) * (1 - 0.3 * edge[i]);   // outline cord sits darker
      const k = i * 4;
      d[k] = Math.min(255, g0[0] * shade * 255); d[k + 1] = Math.min(255, g0[1] * shade * 255); d[k + 2] = Math.min(255, g0[2] * shade * 255);
      d[k + 3] = Math.min(255, a * 255);
    }
    cctx.putImageData(img, 0, 0);
    const colorTex = new THREE.CanvasTexture(cC);
    colorTex.colorSpace = THREE.SRGBColorSpace; colorTex.anisotropy = 8;
    colorTex.wrapS = colorTex.wrapT = THREE.ClampToEdgeWrapping;
    const normalTex = new THREE.CanvasTexture(nC);
    normalTex.colorSpace = THREE.NoColorSpace; normalTex.anisotropy = 8;
    normalTex.wrapS = normalTex.wrapT = THREE.ClampToEdgeWrapping;
    return { colorTex, normalTex, canvas: cC, normalCanvas: nC };
  }

  // ════════════════════════════════════════════════════════════════════════════════════
  // Satin material
  // ════════════════════════════════════════════════════════════════════════════════════
  // GPU surface: the particle grid lives in an RGBA32F texture (xyz = car-local position, w = hem distance). Every
  // render vertex carries its continuous grid coordinate and is placed on the uniform bicubic B-spline through the
  // 4×4 surrounding particles (C² smooth: no faceting at crumples/corners), with the analytic normal ∂P/∂v × ∂P/∂u.
  const CLOTH_EVAL_GLSL = `
    uniform sampler2D uClothPos;
    attribute vec2 aGrid;
    vec4 cFetch(ivec2 c, ivec2 n) { return texelFetch(uClothPos, clamp(c, ivec2(0), n - 1), 0); }
    void clothEval(out vec3 P, out vec3 N, out vec3 T, out float E) {
      ivec2 n = textureSize(uClothPos, 0);
      ivec2 c = ivec2(min(floor(aGrid), vec2(n - 2)));
      vec2 t = aGrid - vec2(c), s = 1.0 - t, t2 = t * t, t3 = t2 * t;
      vec4 wu = vec4(s.x * s.x * s.x, 3.0 * t3.x - 6.0 * t2.x + 4.0, -3.0 * t3.x + 3.0 * t2.x + 3.0 * t.x + 1.0, t3.x) / 6.0;
      vec4 wv = vec4(s.y * s.y * s.y, 3.0 * t3.y - 6.0 * t2.y + 4.0, -3.0 * t3.y + 3.0 * t2.y + 3.0 * t.y + 1.0, t3.y) / 6.0;
      vec4 du = vec4(-s.x * s.x, 3.0 * t2.x - 4.0 * t.x, -3.0 * t2.x + 2.0 * t.x + 1.0, t2.x) * 0.5;
      vec4 dv = vec4(-s.y * s.y, 3.0 * t2.y - 4.0 * t.y, -3.0 * t2.y + 2.0 * t.y + 1.0, t2.y) * 0.5;
      P = vec3(0.0); vec3 Pu = vec3(0.0), Pv = vec3(0.0);
      for (int b = 0; b < 4; b++) {
        vec3 r = vec3(0.0), rd = vec3(0.0);
        for (int a = 0; a < 4; a++) {
          vec3 p = cFetch(c + ivec2(a - 1, b - 1), n).xyz;
          r += wu[a] * p; rd += du[a] * p;
        }
        P += wv[b] * r; Pu += wv[b] * rd; Pv += dv[b] * r;
      }
      vec3 nn = cross(Pv, Pu);
      float l = length(nn);
      N = l > 1e-12 ? nn / l : vec3(0.0, 1.0, 0.0);
      float lu = length(Pu);
      T = lu > 1e-9 ? Pu / lu : vec3(1.0, 0.0, 0.0);
      float e00 = cFetch(c, n).w, e10 = cFetch(c + ivec2(1, 0), n).w, e01 = cFetch(c + ivec2(0, 1), n).w, e11 = cFetch(c + ivec2(1, 1), n).w;
      E = mix(mix(e00, e10, t.x), mix(e01, e11, t.x), t.y);
    }`;

  function makeSatinMaterial(weave, emb, sheet, posTex) {
    const mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(ROSSO_SATIN),
      roughness: 0.36, metalness: 0.0,
      sheen: 0.85, sheenColor: new THREE.Color('#d4261c'), sheenRoughness: 0.45,
      anisotropy: 0.7, anisotropyRotation: 0.0,   // fibres along the warp (v) → highlight spreads across them (u)
      specularIntensity: 1.0, ior: 1.52,
      normalMap: weave, normalScale: new THREE.Vector2(0.22, 0.22),
      side: THREE.DoubleSide,
      transparent: false, opacity: 1,
    });
    if (mat.normalMap) mat.normalMap.repeat.set(sheet.width / 0.3, sheet.length / 0.3);
    const U = {
      uEmbColor: { value: emb ? emb.colorTex : null },
      uEmbNormal: { value: emb ? emb.normalTex : null },
      uEmbOn: { value: emb ? 1 : 0 },
      uRectA: { value: new THREE.Vector4(0.4, 0.2, 0.2, 0.2) }, // u0, v0, du, dv (sheet uv)
      uRectB: { value: new THREE.Vector4(0.4, 0.7, 0.2, 0.1) },
      uSheet: { value: new THREE.Vector2(sheet.width, sheet.length) },
      uGold: { value: new THREE.Color(GOLD) },
      uTri: { value: tricoloreLinear() },
      uTab: { value: new THREE.Vector4(TAB.width, TAB.length, 1, 0) },   // width, length (m), on, sheet v of the front hem
      uBackBias: { value: 0.025 },
      uClothPos: { value: posTex },
    };
    mat.userData.uniforms = U;
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vCUv;\nvarying float vEdge;\n' + CLOTH_EVAL_GLSL)
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvCUv = uv;')
        .replace('#include <beginnormal_vertex>', 'vec3 cP, cN, cT; float cE; clothEval(cP, cN, cT, cE); vEdge = cE;\nvec3 objectNormal = cN;\n#ifdef USE_TANGENT\nvec3 objectTangent = cT;\n#endif')
        .replace('#include <begin_vertex>', 'vec3 transformed = cP;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
          varying vec2 vCUv; varying float vEdge;
          uniform sampler2D uEmbColor; uniform sampler2D uEmbNormal; uniform float uEmbOn;
          uniform vec4 uRectA; uniform vec4 uRectB; uniform vec2 uSheet; uniform vec3 uGold; uniform float uBackBias;
          uniform vec3 uTri[3]; uniform vec4 uTab;
          uniform mat4 projectionMatrix;
          float cEmb = 0.0; vec3 cEmbN = vec3(0.0, 0.0, 1.0); float cHem = 0.0; float cBand = 0.0;
          float cTab = 0.0; vec2 cTabTilt = vec2(0.0);
          // map sheet uv → atlas uv. A: top 2/3 of atlas (flip X, front viewer); B: bottom 1/3 (flip Y, rear viewer)
          vec4 embSample(sampler2D t, out vec2 auv, out float inside) {
            vec2 a = (vCUv - uRectA.xy) / uRectA.zw;
            vec2 b = (vCUv - uRectB.xy) / uRectB.zw;
            inside = 0.0; auv = vec2(0.0);
            if (a.x > 0.0 && a.x < 1.0 && a.y > 0.0 && a.y < 1.0) { inside = 1.0; auv = vec2(1.0 - a.x, 1.0/3.0 + a.y * 2.0/3.0); }
            else if (b.x > 0.0 && b.x < 1.0 && b.y > 0.0 && b.y < 1.0) { inside = 1.0; auv = vec2(b.x, (1.0 - b.y) / 3.0); }
            return inside > 0.5 ? texture2D(t, auv) : vec4(0.0);
          }`)
        .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
          if (vEdge < 0.0) discard;
          #if !defined( USE_LOGARITHMIC_DEPTH_BUFFER )
          {
            // back faces (the underside of a lifted flap) are biased ~2.5 cm toward the camera so a lower layer that
            // grazes through during the pull (no self-collision) never shows through as stripes
            float zv = -vViewPosition.z + (gl_FrontFacing ? 0.0 : uBackBias);
            vec4 cp = projectionMatrix * vec4(0.0, 0.0, zv, 1.0);
            gl_FragDepth = gl_FrontFacing ? gl_FragCoord.z : clamp((cp.z / cp.w) * 0.5 + 0.5, 0.0, 1.0);
          }
          #endif`)
        .replace('#include <map_fragment>', `#include <map_fragment>
          {
            vec2 auv; float inside;
            vec4 ec = embSample(uEmbColor, auv, inside);
            cEmb = ec.a * uEmbOn * inside;
            if (!gl_FrontFacing) cEmb *= 0.2;   // reverse side: only the faint bobbin side of the stitching shows through
            if (cEmb > 0.001) { cEmbN = texture2D(uEmbNormal, auv).xyz * 2.0 - 1.0; }
            diffuseColor.rgb = mix(diffuseColor.rgb, ec.rgb, cEmb);
            // hem: folded border band + double gold piping line, measured in metres from the tailored edge
            float de = vEdge;
            float aa = max(fwidth(de), 1e-4);
            float l1 = 1.0 - smoothstep(0.0024, 0.0024 + aa, abs(de - 0.046));
            float l2 = 1.0 - smoothstep(0.0012, 0.0012 + aa, abs(de - 0.058));
            cHem = max(l1, l2 * 0.9);
            cBand = 1.0 - smoothstep(0.042 - aa, 0.042 + aa, de);
            // tricolore tab: grosgrain ribbon folded over the front hem on the centreline, sewn on top of the piping.
            // Stripes run along the ribbon: green on the car's right (the viewer's left, facing the nose), white, red.
            vec3 tabRGB = vec3(0.0); float tabHalo = 0.0;
            if (uTab.z > 0.5 && vCUv.y < 0.5) {
              // measured on the cloth itself (rest space): across from the centreline, along from the hem's centre point
              float xc = (vCUv.x - 0.5) * uSheet.x;                  // m, + = car right
              float dv = (vCUv.y - uTab.w) * uSheet.y;               // m of cloth from the front hem
              float ax = max(fwidth(xc), 1e-4), av = max(fwidth(dv), 1e-4), hw = uTab.x * 0.5;
              float tl = gl_FrontFacing ? uTab.y : min(uTab.y, 0.045);  // inside: just the folded-over end
              cTab = (1.0 - smoothstep(hw - ax, hw + ax, abs(xc))) * (1.0 - smoothstep(tl - av, tl + av, dv));
              float outD = max(abs(xc) - hw, dv - tl);                // distance outside the ribbon
              tabHalo = (1.0 - cTab) * (1.0 - smoothstep(0.0, 0.007, outD)) * step(0.0, outD);
              if (cTab > 0.001) {
                float s0 = smoothstep(-hw / 3.0 - ax, -hw / 3.0 + ax, xc), s1 = smoothstep(hw / 3.0 - ax, hw / 3.0 + ax, xc);
                tabRGB = mix(uTri[2], mix(uTri[1], uTri[0], s1), s0);
                // fine grosgrain ribs across the ribbon (faded out before they alias) + hairline stripe seams
                float rib = 0.5 + 0.5 * cos(dv * 6.2832 / 0.0018);
                tabRGB *= 0.94 + 0.06 * mix(0.5, rib, clamp(1.4 - av / 0.0009, 0.0, 1.0));
                float seam = max(1.0 - smoothstep(0.0, ax * 1.5, abs(abs(xc) - hw / 3.0)), 0.0);
                tabRGB *= 1.0 - 0.18 * seam;
                // edge stitching: dashed thread 4 mm inside both sides and across the sewn end
                float dSide = hw - abs(xc), dEnd = tl - dv;
                float sLine = 1.0 - smoothstep(0.0005, 0.0005 + max(ax, av), abs(min(dSide, dEnd) - 0.004));
                float dash = step(0.4, fract((dSide < dEnd ? dv : xc) / 0.004));
                tabRGB *= 1.0 - 0.3 * sLine * dash;
                // ribbon thickness: rolled selvedges and the folded-under sewn end catch the light
                cTabTilt = vec2(sign(xc) * smoothstep(hw - 0.003, hw, abs(xc)), smoothstep(tl - 0.003, tl, dv)) * 0.55;
                cHem *= 1.0 - cTab; cBand *= 1.0 - cTab;
              }
            }
            diffuseColor.rgb *= mix(1.0, 0.82, cBand);
            diffuseColor.rgb = mix(diffuseColor.rgb, uGold * 0.9, cHem);
            diffuseColor.rgb = mix(diffuseColor.rgb, tabRGB, cTab);
            diffuseColor.rgb *= 1.0 - 0.28 * tabHalo;                // soft contact shadow of the ribbon on the satin
            if (!gl_FrontFacing) diffuseColor.rgb *= 0.72;   // matte crêpe back of the satin
          }`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
          roughnessFactor = mix(roughnessFactor, 0.34, cEmb); roughnessFactor = mix(roughnessFactor, 0.3, cHem);
          roughnessFactor = mix(roughnessFactor, 0.52, cTab);
          if (!gl_FrontFacing) roughnessFactor = max(roughnessFactor, 0.78);`)
        .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
          #ifdef USE_SHEEN
          material.sheenColor = mix(material.sheenColor, diffuseColor.rgb * 0.6, cTab);   // the ribbon's own yarn colour
          #endif
          if (!gl_FrontFacing) {
            // crêpe reverse: the float yarns are on the face side, so the back scatters instead of mirroring
            material.specularColor *= 0.3; material.specularColorBlended *= 0.3; material.specularF90 *= 0.3;
            #ifdef USE_SHEEN
            material.sheenColor *= 0.75;
            #endif
          }`)
        .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
          metalnessFactor = mix(metalnessFactor, 0.5, cEmb); metalnessFactor = mix(metalnessFactor, 0.75, cHem);
          metalnessFactor *= 1.0 - cTab;`)
        .replace('normal = normalize( tbn * mapN );', `
          mapN.xy *= (1.0 - max(max(cEmb, cHem), cTab) * 0.8);
          if (cEmb > 0.001) { mapN = normalize(mapN + vec3(cEmbN.xy * cEmb * 1.6, 0.0)); }
          if (cTab > 0.001) { mapN = normalize(mapN + vec3(cTabTilt * cTab, 0.0)); }
          normal = normalize( tbn * mapN );`);
    };
    mat.customProgramCacheKey = () => 'freveal-satin-v10';
    return mat;
  }

  // ════════════════════════════════════════════════════════════════════════════════════
  // Cloth
  // ════════════════════════════════════════════════════════════════════════════════════
  function createReveal(opts = {}) {
    const renderer = opts.renderer && opts.renderer.isWebGLRenderer ? opts.renderer : (opts.renderer && opts.renderer.renderer) || null;
    const carGroup = opts.carGroup || null;
    const scene = opts.scene || null;
    const NX = CFG.nx, NZ = CFG.nz, N = NX * NZ;
    const SW = CFG.width, SL = CFG.length;
    const DX = SW / (NX - 1), DZ = SL / (NZ - 1);
    const h = 1 / CFG.hz;
    const id = (i, j) => j * NX + i;

    // ── state arrays
    const P = new Float32Array(N * 3);       // positions (shared with the geometry)
    const Q = new Float32Array(N * 3);       // previous positions
    const Wm = new Float32Array(N);          // inverse mass (0 = pinned / cut away)
    const NRM = new Float32Array(N * 3);     // vertex normals (shared with the geometry)
    const EDGE = new Float32Array(N);        // signed distance to the hem (m, material space); < 0 is cut away
    const alive = new Uint8Array(N).fill(1); // particle belongs to the tailored cover
    const tether = new Float32Array(N);      // long-range attachment rest length (−1 = none)
    const tetherHand = new Int8Array(N);
    const rest0 = new Float32Array(N * 2);   // material coords (flat sheet)
    const rectEdge = new Float32Array(N);
    for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
      const k = id(i, j); rest0[k * 2] = -SW / 2 + i * DX; rest0[k * 2 + 1] = -SL / 2 + j * DZ;
      rectEdge[k] = Math.min(i * DX, (NX - 1 - i) * DX, j * DZ, (NZ - 1 - j) * DZ);
      EDGE[k] = rectEdge[k];
    }
    const NB = new Int32Array(N * 4);
    const Pframe = new Float32Array(N * 3);   // positions at the start of a frame (sleep detection)        // normal stencil neighbours (right, left, up, down) respecting the cut

    // ── constraints (rebuilt after tailoring)
    let CS, CH, CB;
    function buildSet(list) {
      const n = list.length / 3, A = new Int32Array(n), B = new Int32Array(n), R = new Float32Array(n);
      for (let c = 0; c < n; c++) { A[c] = list[c * 3]; B[c] = list[c * 3 + 1]; R[c] = list[c * 3 + 2]; }
      return { A, B, R, n };
    }
    function buildConstraints() {
      const sl = [], sh = [], bl = [];
      const ok = (a, b) => alive[a] && alive[b];
      const dd = Math.hypot(DX, DZ);
      for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
        const a = id(i, j);
        if (i < NX - 1 && ok(a, a + 1)) sl.push(a, a + 1, DX);
        if (j < NZ - 1 && ok(a, a + NX)) sl.push(a, a + NX, DZ);
        // shear: one diagonal per quad, alternating (checkerboard) → no directional bias, half the cost of both
        if (i < NX - 1 && j < NZ - 1) {
          if ((i + j) & 1) { if (ok(a, a + NX + 1)) sh.push(a, a + NX + 1, dd); }
          else if (ok(a + 1, a + NX)) sh.push(a + 1, a + NX, dd);
        }
        if (i < NX - 2 && ok(a, a + 2)) bl.push(a, a + 2, 2 * DX);
        if (j < NZ - 2 && ok(a, a + 2 * NX)) bl.push(a, a + 2 * NX, 2 * DZ);
      }
      CS = buildSet(sl); CH = buildSet(sh); CB = buildSet(bl);
    }
    function buildNeighbors() {
      for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
        const k = id(i, j), o = k * 4;
        NB[o] = (i < NX - 1 && alive[k + 1]) ? k + 1 : k;
        NB[o + 1] = (i > 0 && alive[k - 1]) ? k - 1 : k;
        NB[o + 2] = (j < NZ - 1 && alive[k + NX]) ? k + NX : k;
        NB[o + 3] = (j > 0 && alive[k - NX]) ? k - NX : k;
      }
    }
    buildConstraints(); buildNeighbors();

    // fast path (no pinned particles, all inverse masses 1): ~10 ns per constraint in V8
    function solveFast(C, kS, kC) {
      const A = C.A, B = C.B, R = C.R, n = C.n, p = P;
      for (let c = 0; c < n; c++) {
        const ia = A[c] * 3, ib = B[c] * 3;
        const dx = p[ib] - p[ia], dy = p[ib + 1] - p[ia + 1], dz = p[ib + 2] - p[ia + 2];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-9, r = R[c];
        const s = (d > r ? kS : kC) * (d - r) / (d * 2);
        const ex = dx * s, ey = dy * s, ez = dz * s;
        p[ia] += ex; p[ia + 1] += ey; p[ia + 2] += ez;
        p[ib] -= ex; p[ib + 1] -= ey; p[ib + 2] -= ez;
      }
    }
    // general path (pinned particles present): weighted by inverse mass, alternating sweep direction
    function solve(C, kS, kC, reverse) {
      if (!pins.length || CFG.fastPins) { solveFast(C, kS, kC); if (pins.length) reapplyPins(); return; }
      const A = C.A, B = C.B, R = C.R, n = C.n, p = P, w = Wm;
      for (let q = 0; q < n; q++) {
        const c = reverse ? n - 1 - q : q;
        const a = A[c], b = B[c];
        const wa = w[a], wb = w[b], ws = wa + wb;
        if (ws === 0) continue;
        const ia = a * 3, ib = b * 3;
        const dx = p[ib] - p[ia], dy = p[ib + 1] - p[ia + 1], dz = p[ib + 2] - p[ia + 2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < 1e-12) continue;
        const d = Math.sqrt(d2), r = R[c];
        const s = (d > r ? kS : kC) * (d - r) / (d * ws);
        const sa = s * wa, sb = s * wb;
        p[ia] += dx * sa; p[ia + 1] += dy * sa; p[ia + 2] += dz * sa;
        p[ib] -= dx * sb; p[ib + 1] -= dy * sb; p[ib + 2] -= dz * sb;
      }
    }

    // ── collider
    let hf = null;
    function rebuildCollider() {
      let f = null;
      try { f = captureHeightField(renderer, carGroup); } catch (e) { f = null; }
      hf = f || analyticHeightField();
      rv.collider = { source: hf.source, w: hf.w, h: hf.h, maxH: +hf.maxH.toFixed(3), bounds: hf.bounds };
      placeDecals();
      tailored = false; snapshot = null;
      return rv.collider;
    }

    // ── geometry / meshes
    // (1) the particle grid itself (position = P, normal = NRM): an invisible depth/normal proxy for screen-space AO /
    //     DOF pre-passes that re-render the scene with override materials (they can't run the spline vertex shader)
    const geo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(P, 3); posAttr.setUsage(THREE.DynamicDrawUsage);
    const nrmAttr = new THREE.BufferAttribute(NRM, 3); nrmAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', posAttr);
    geo.setAttribute('normal', nrmAttr);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.5, 0), 12);
    // (2) the rendered surface: SUB×SUB spline vertices per cloth cell, positioned on the GPU from the particle texture
    // FRender publishes its quality level on renderer.__fq: ultra → 3×3 spline vertices per cell, otherwise 2×2
    const fqLevel = renderer && renderer.__fq ? renderer.__fq.level : null;
    const SUB = Math.max(1, Math.min(4, (opts.subdivision || (fqLevel === 'ultra' ? 3 : CFG.sub)) | 0));
    const RX = (NX - 1) * SUB + 1, RZ = (NZ - 1) * SUB + 1, RN = RX * RZ;
    const fgeo = new THREE.BufferGeometry();
    {
      const grid = new Float32Array(RN * 2), fuv = new Float32Array(RN * 2), fpos = new Float32Array(RN * 3), tan = new Float32Array(RN * 4);
      for (let b = 0; b < RZ; b++) for (let a = 0; a < RX; a++) {
        const r = b * RX + a, gi = a / SUB, gj = b / SUB;
        grid[r * 2] = gi; grid[r * 2 + 1] = gj;
        fuv[r * 2] = gi / (NX - 1); fuv[r * 2 + 1] = gj / (NZ - 1);
        fpos[r * 3] = -SW / 2 + gi * DX; fpos[r * 3 + 2] = -SL / 2 + gj * DZ;
        tan[r * 4] = 1; tan[r * 4 + 3] = -1;            // xyz replaced by ∂P/∂u in the shader; w = −1 → bitangent along +v
      }
      fgeo.setAttribute('position', new THREE.BufferAttribute(fpos, 3));
      fgeo.setAttribute('aGrid', new THREE.BufferAttribute(grid, 2));
      fgeo.setAttribute('uv', new THREE.BufferAttribute(fuv, 2));
      fgeo.setAttribute('tangent', new THREE.BufferAttribute(tan, 4));
      fgeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.5, 0), 12);
    }
    // particle texture (+ for cut-away texels: the nearest living particle, so the spline stencil stays on the cloth)
    const texData = new Float32Array(N * 4);
    const fillSrc = new Int32Array(N); for (let k = 0; k < N; k++) fillSrc[k] = k;
    const posTex = new THREE.DataTexture(texData, NX, NZ, THREE.RGBAFormat, THREE.FloatType);
    posTex.minFilter = posTex.magFilter = THREE.NearestFilter; posTex.generateMipmaps = false; posTex.flipY = false;
    posTex.colorSpace = THREE.NoColorSpace; posTex.needsUpdate = true;
    function uploadSurface() {
      const T = texData;
      for (let k = 0, o = 0; k < N; k++, o += 4) {
        const s3 = fillSrc[k] * 3;
        T[o] = P[s3]; T[o + 1] = P[s3 + 1]; T[o + 2] = P[s3 + 2]; T[o + 3] = EDGE[k];
      }
      posTex.needsUpdate = true;
      posAttr.needsUpdate = true; nrmAttr.needsUpdate = true;
    }
    function buildFillSrc() {
      // multi-source BFS over the grid from every living particle
      const q = new Int32Array(N); let qh = 0, qt = 0;
      for (let k = 0; k < N; k++) { if (alive[k]) { fillSrc[k] = k; q[qt++] = k; } else fillSrc[k] = -1; }
      while (qh < qt) {
        const k = q[qh++], i = k % NX, j = (k / NX) | 0, s = fillSrc[k];
        if (i > 0 && fillSrc[k - 1] < 0) { fillSrc[k - 1] = s; q[qt++] = k - 1; }
        if (i < NX - 1 && fillSrc[k + 1] < 0) { fillSrc[k + 1] = s; q[qt++] = k + 1; }
        if (j > 0 && fillSrc[k - NX] < 0) { fillSrc[k - NX] = s; q[qt++] = k - NX; }
        if (j < NZ - 1 && fillSrc[k + NX] < 0) { fillSrc[k + NX] = s; q[qt++] = k + NX; }
      }
      for (let k = 0; k < N; k++) if (fillSrc[k] < 0) fillSrc[k] = k;
    }
    function buildIndex() {
      const idx = [], fidx = [];
      for (let j = 0; j < NZ - 1; j++) for (let i = 0; i < NX - 1; i++) {
        const a = id(i, j), b = a + 1, c = a + NX, d = c + 1;
        if (!(alive[a] && alive[b] && alive[c] && alive[d])) continue;
        if (Math.max(EDGE[a], EDGE[b], EDGE[c], EDGE[d]) <= 0) continue;
        // coarse AO proxy: only triangles entirely inside the hem (it can't run the hem discard, and anything poking
        // past the visible edge would stamp the cloth's unoccluded AO onto the floor as a bright halo)
        const tri = (x, y, z) => { if (EDGE[x] >= 0 && EDGE[y] >= 0 && EDGE[z] >= 0) idx.push(x, y, z); };
        if ((i + j) & 1) { tri(a, c, b); tri(b, c, d); } else { tri(a, c, d); tri(a, d, b); }
        for (let sb = 0; sb < SUB; sb++) for (let sa = 0; sa < SUB; sa++) {
          const A = (j * SUB + sb) * RX + i * SUB + sa, B = A + 1, C = A + RX, D = C + 1;
          if ((sa + sb + i + j) & 1) fidx.push(A, C, B, B, C, D); else fidx.push(A, C, D, A, D, B);
        }
      }
      geo.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1));
      fgeo.setIndex(new THREE.BufferAttribute(new Uint32Array(fidx), 1));
      if (rv) { rv.stats.triangles = fidx.length / 3; rv.stats.simTriangles = idx.length / 3; }
    }

    const tInit = performance.now();
    let weave = null, emb = null;
    try { weave = makeWeaveTexture(); } catch (e) { weave = null; }
    try { emb = makeEmbroidery(); } catch (e) { emb = null; }
    const texMs = performance.now() - tInit;
    const material = makeSatinMaterial(weave, emb, { width: SW, length: SL }, posTex);
    const mesh = new THREE.Mesh(fgeo, material);
    mesh.name = 'FReveal.silkCover';
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.visible = false;
    mesh.userData.noCover = true;
    mesh.userData.noAO = true;          // FRender: skip in override-material pre-passes (the proxy stands in)
    const proxyMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide });
    const proxy = new THREE.Mesh(geo, proxyMat);
    proxy.name = 'FReveal.aoProxy';
    proxy.castShadow = false; proxy.receiveShadow = false; proxy.frustumCulled = false;
    proxy.matrixAutoUpdate = false; proxy.visible = false; proxy.renderOrder = -10;
    proxy.userData.noCover = true;
    // shadow casters evaluate the same spline surface and honour the tailored (discarded) hem
    // + a 2 cm push away from the light in the depth pass: a thin self-shadowing sheet stays acne-free whatever
    //   bias the scene's lights use (perspective and orthographic shadow cameras alike)
    const shadowUniforms = { uClothPos: { value: posTex } };
    const cutInject = (sh) => {
      Object.assign(sh.uniforms, shadowUniforms);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vEdge;\n' + CLOTH_EVAL_GLSL)
        .replace('#include <begin_vertex>', 'vec3 cP, cN, cT; float cE; clothEval(cP, cN, cT, cE); vEdge = cE;\nvec3 transformed = cP;')
        .replace('#include <project_vertex>', '#include <project_vertex>\n#ifndef FREVEAL_DISTANCE\nmvPosition.z -= 0.02; gl_Position = projectionMatrix * mvPosition;\n#endif');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vEdge;')
        .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif (vEdge < 0.0) discard;');
    };
    const depthMat = new THREE.MeshDepthMaterial(); depthMat.onBeforeCompile = cutInject; depthMat.customProgramCacheKey = () => 'freveal-depth-spline';
    const distMat = new THREE.MeshDistanceMaterial(); distMat.defines = { FREVEAL_DISTANCE: 1 }; distMat.onBeforeCompile = cutInject; distMat.customProgramCacheKey = () => 'freveal-dist-spline';
    mesh.customDepthMaterial = depthMat; mesh.customDistanceMaterial = distMat;
    // depth pre-pass used only while the cover fades: lays down the nearest cloth layer's depth (4 mm behind it) so
    // the translucent silk dissolves as ONE surface instead of revealing its own hidden folds and layers
    const preMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true, transparent: true, side: THREE.DoubleSide });
    preMat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, shadowUniforms, { uBackBias: material.userData.uniforms.uBackBias });
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vEdge;\nvarying float vCZ;\n' + CLOTH_EVAL_GLSL)
        .replace('#include <begin_vertex>', 'vec3 cP, cN, cT; float cE; clothEval(cP, cN, cT, cE); vEdge = cE;\nvec3 transformed = cP;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvCZ = -mvPosition.z;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vEdge;\nvarying float vCZ;\nuniform float uBackBias;\nuniform mat4 projectionMatrix;')
        .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
          if (vEdge < 0.0) discard;
          #if !defined( USE_LOGARITHMIC_DEPTH_BUFFER )
          { float zv = vCZ - (gl_FrontFacing ? 0.0 : uBackBias) + 0.004;   // view distance: back faces pulled forward like the satin pass, then 4 mm behind
            vec4 cp = projectionMatrix * vec4(0.0, 0.0, -zv, 1.0);
            gl_FragDepth = clamp((cp.z / cp.w) * 0.5 + 0.5, 0.0, 1.0); }
          #endif`);
    };
    preMat.customProgramCacheKey = () => 'freveal-prepass';
    const pre = new THREE.Mesh(fgeo, preMat);
    pre.name = 'FReveal.fadePrepass';
    pre.castShadow = false; pre.receiveShadow = false; pre.frustumCulled = false;
    pre.matrixAutoUpdate = false; pre.visible = false; pre.renderOrder = 0;
    pre.userData.noCover = true; pre.userData.noAO = true;
    mesh.renderOrder = 1;
    if (scene && !mesh.parent) { scene.add(mesh); scene.add(proxy); scene.add(pre); }
    function setShown(v) { mesh.visible = !!v; proxy.visible = !!v && !material.transparent; pre.visible = !!v && material.transparent; }

    // sheet placement (car-local): centred over the car, derived from the collider
    const place = { cx: 0, cz: 0, y0: 1.3, peakZ: 0 };
    let tailored = false;
    let snapshot = null;              // settled drape (deterministic per collider) → instant re-drapes

    // arc length along the centreline of the collider from the roof peak → sheet v for a car z
    function sheetVForCarZ(zc) {
      const b = hf.bounds; let peakZ = 0, peakH = -1;
      for (let z = b.z0; z <= b.z1; z += 0.02) { const v = sampleHF(hf, 0, z); if (v > peakH) { peakH = v; peakZ = z; } }
      place.peakZ = peakZ;
      let s = 0; const dir = zc < peakZ ? -1 : 1; let z = peakZ, hPrev = sampleHF(hf, 0, z);
      while ((zc - z) * dir > 0.0) { const zn = z + dir * 0.01; const hn = sampleHF(hf, 0, zn); s += Math.hypot(0.01, hn - hPrev); hPrev = hn; z = zn; }
      const sheetZ = (peakZ - place.cz) + dir * s;     // sheet local (−L/2..L/2)
      return (sheetZ + SL / 2) / SL;
    }
    // the tricolore ribbon is sewn on where the front hem crosses the centreline: sheet v of that EDGE zero crossing
    // (the render mesh interpolates EDGE bilinearly, so the crossing is linear between particle rows)
    function anchorTab() {
      let sum = 0, n = 0;
      for (const i of [(NX - 1) >> 1, NX >> 1]) {
        let prev = EDGE[id(i, 0)];
        if (prev >= 0) { n++; continue; }              // untailored: the sheet's own front edge (v = 0)
        for (let j = 1; j < NZ >> 1; j++) {
          const e = EDGE[id(i, j)];
          if (e >= 0) { sum += (j - 1 + (-prev) / Math.max(1e-6, e - prev)) / (NZ - 1); n++; break; }
          prev = e;
        }
      }
      material.userData.uniforms.uTab.value.w = n ? sum / n : 0;
    }
    function placeDecals() {
      if (!hf) return;
      const b = hf.bounds;
      place.cx = (b.x0 + b.x1) / 2; place.cz = (b.z0 + b.z1) / 2;
      place.y0 = hf.maxH + 0.05;
      const U = material.userData.uniforms;
      const nose = b.z0, tail = b.z1;
      const cowlZ = specNum('pkg.cowl.z', -0.92), roofEnd = specNum('pkg.roofEnd.z', 0.62);
      const hoodZ = nose + (cowlZ - nose) * 0.52;
      const deckZ = roofEnd + (tail - roofEnd) * 0.5;
      const vA = sheetVForCarZ(hoodZ), vB = sheetVForCarZ(deckZ);
      const aW = 1.28, aL = 1.28, bW = 1.3, bL = 0.65;
      U.uRectA.value.set(0.5 - aW / SW / 2, vA - aL / SL / 2, aW / SW, aL / SL);
      U.uRectB.value.set(0.5 - bW / SW / 2, vB - bL / SL / 2, bW / SW, bL / SL);
    }

    // ── simulation parameters that change by phase
    const phase = { drag: 1, damp: CFG.damping, wind: 0 };
    let drapeT = 0, tSim = 0, acc = 0, sleeping = false, quietTime = 0, maxDisp = 0, maxDispK = -1, overBudget = 0;
    const windCol = new Float32Array(NX), windRow = new Float32Array(NZ);
    const windDir = { x: 0.2, y: 0, z: 1 };
    const sdir = new Float32Array(2);
    let traceK = -1, traceLog = null;
    const tr = (tag, k, extra) => { if (k === traceK && traceLog) { const k3 = k * 3; traceLog.push([tag, +P[k3].toFixed(4), +P[k3 + 1].toFixed(4), +P[k3 + 2].toFixed(4), +Q[k3].toFixed(4), +Q[k3 + 1].toFixed(4), +Q[k3 + 2].toFixed(4), extra]); } };

    function resetFlat() {
      const y0 = place.y0;
      for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
        const k = id(i, j), k3 = k * 3;
        const x = place.cx + rest0[k * 2], z = place.cz + rest0[k * 2 + 1];
        // gentle pre-billow + tiny noise so symmetric folds break naturally
        const y = alive[k] ? y0 + CFG.billow * Math.sin(i * 0.46 + j * 0.09) * Math.sin(j * 0.31 + 0.7) + (hash2(i, j) - 0.5) * 0.006 : -4;
        P[k3] = x; P[k3 + 1] = y; P[k3 + 2] = z;
        Q[k3] = x; Q[k3 + 1] = y; Q[k3 + 2] = z;
        Wm[k] = alive[k] ? 1 : 0; tether[k] = -1;
      }
      pins.length = 0; hands.length = 0;
      computeNormals();
    }

    // ── wind (separable turbulence; cheap)
    function updateWind(tt) {
      const A = phase.wind;
      for (let i = 0; i < NX; i++) windCol[i] = Math.sin(i * 0.11 + tt * 1.3) * 0.6 + Math.sin(i * 0.037 - tt * 0.7) * 0.4;
      for (let j = 0; j < NZ; j++) windRow[j] = A * (0.55 + 0.45 * (Math.sin(j * 0.09 - tt * 1.1) * 0.7 + Math.sin(j * 0.023 + tt * 0.43) * 0.3));
    }

    // ── integrate (Verlet + gravity + quadratic aerodynamic drag along the normal)
    // Drag: dv/dt = −(ρ·Cd / 2m_A)·|v_n|·v_n  ⇒ per step (displacement units s = v·h): Δs = −kq·s_n·|s_n|
    function integrate() {
      const g = CFG.gravity * h * h, damp = phase.damp;
      const kq = phase.drag * CFG.rho * CFG.cdNormal / (2 * CFG.areaMass);   // 1/m
      const kt = 1 - phase.drag * CFG.cdTangent * 0.5 * h;
      const wx = windDir.x, wz = windDir.z;
      let md = 0, mk = -1;
      for (let j = 0; j < NZ; j++) {
        const wr = windRow[j];
        for (let i = 0; i < NX; i++) {
          const k = j * NX + i; if (Wm[k] === 0) continue;
          const k3 = k * 3;
          const x = P[k3], y = P[k3 + 1], z = P[k3 + 2];
          let vx = (x - Q[k3]) * damp, vy = (y - Q[k3 + 1]) * damp, vz = (z - Q[k3 + 2]) * damp;   // per-step displacement
          if (kq > 0) {
            const wc = wr * windCol[i] * h;
            const rx = vx - wx * wc, ry = vy - 0.15 * wc, rz = vz - wz * wc;
            const nx = NRM[k3], ny = NRM[k3 + 1], nz = NRM[k3 + 2];
            const vn = rx * nx + ry * ny + rz * nz;
            let dvn = kq * vn * Math.abs(vn);
            if (Math.abs(dvn) > Math.abs(vn) * 0.85) dvn = vn * 0.85;          // unconditionally stable
            vx -= dvn * nx; vy -= dvn * ny; vz -= dvn * nz;
            vx = wx * wc + (vx - wx * wc) * kt; vz = wz * wc + (vz - wz * wc) * kt;  // light skin friction
          }
          Q[k3] = x; Q[k3 + 1] = y; Q[k3 + 2] = z;
          P[k3] = x + vx; P[k3 + 1] = y + vy + g; P[k3 + 2] = z + vz;
          const dd = vx * vx + vy * vy + vz * vz; if (dd > md) { md = dd; mk = k; }
        }
      }
      maxDisp = Math.sqrt(md); maxDispK = mk;
    }

    // ── collisions: car (stacked-prism height field: exit up or sideways) + ground.
    // Position is projected out; velocity is handled separately (inelastic: the inward normal component is removed,
    // Coulomb friction scales the tangential part by μ·|Δv_n|, a small static threshold makes silk cling).
    function contact(k3, x, y, z, nx, ny, nz, mu, st) {
      const vx = P[k3] - Q[k3], vy = P[k3 + 1] - Q[k3 + 1], vz = P[k3 + 2] - Q[k3 + 2];   // pre-contact step
      const vn = vx * nx + vy * ny + vz * nz;
      const dvn = vn < 0 ? -vn : 0;
      let ux = vx + nx * dvn, uy = vy + ny * dvn, uz = vz + nz * dvn;                       // inward part removed
      const un = ux * nx + uy * ny + uz * nz;
      const tx = ux - un * nx, ty = uy - un * ny, tz = uz - un * nz, tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
      if (tl > 0) {
        const f = tl < mu * 1.3 * dvn + st ? 0 : 1 - (mu * dvn + st * 0.5) / tl;
        ux = un * nx + tx * f; uy = un * ny + ty * f; uz = un * nz + tz * f;
      }
      P[k3] = x; P[k3 + 1] = y; P[k3 + 2] = z;
      Q[k3] = x - ux; Q[k3 + 1] = y - uy; Q[k3 + 2] = z - uz;
    }
    function collide() {
      const H = hf.H, W = hf.w, HH = hf.h, x0 = hf.x0, z0 = hf.z0, ix_ = hf.inv, iz_ = hf.invz;
      const mC = CFG.carMargin, mG = CFG.groundMargin, muC = CFG.muCar, muG = CFG.muGround;
      const sC = CFG.staticCar, sG = CFG.staticGround;
      for (let k = 0; k < N; k++) {
        if (Wm[k] === 0) continue;
        const k3 = k * 3;
        let x = P[k3], y = P[k3 + 1], z = P[k3 + 2];
        let hc = 0, c = -1, tx = 0, tz = 0;
        const fx = (x - x0) * ix_, fz = (z - z0) * iz_;
        if (fx >= 1 && fz >= 1 && fx < W - 2 && fz < HH - 2) {
          const ix = fx | 0, iz = fz | 0; tx = fx - ix; tz = fz - iz; c = iz * W + ix;
          hc = (H[c] * (1 - tx) + H[c + 1] * tx) * (1 - tz) + (H[c + W] * (1 - tx) + H[c + W + 1] * tx) * tz;
        }
        if (hc > 0.01) {
          const lim = hc + mC;
          if (y < lim) {
            const du = lim - y;
            // exit direction by where the particle came from: from above → up; from beside the body → sideways
            if (du > 0.012 && Q[k3 + 1] < lim - 0.004) {
              const ds0 = sideExit(hf, x, y, z, sdir);
              // the level field gives the exit direction; march the full-res field along it for the exact distance
              // candidates: level-field gradient + the four axes → shortest exact exit (no diagonal creep at corners)
              let push = -1;
              if (ds0 > 0) {
                const st = hf.dx * 0.5;
                let best = Math.min(du, ds0 + 0.05), bx = 0, bz = 0;
                for (let q = 0; q < 5; q++) {
                  const ex = q === 0 ? sdir[0] : q === 1 ? 1 : q === 2 ? -1 : 0, ez = q === 0 ? sdir[1] : q === 3 ? 1 : q === 4 ? -1 : 0;
                  for (let m = st; m < best; m += st) if (sampleHF(hf, x + ex * m, z + ez * m) + mC <= y) { best = m; bx = ex; bz = ez; push = m; break; }
                }
                sdir[0] = bx; sdir[1] = bz;
              }
              if (push > 0 && push < du) {
                if (k === traceK) tr('side', k, [+du.toFixed(4), +push.toFixed(4), +sdir[0].toFixed(3), +sdir[1].toFixed(3)]);
                contact(k3, x + sdir[0] * push, y, z + sdir[1] * push, sdir[0], 0, sdir[1], muC, sC);
                continue;
              }
            }
            // surface normal from the height-field gradient (one-texel central differences)
            const gx = ((H[c + 1] - H[c - 1]) * (1 - tz) + (H[c + W + 1] - H[c + W - 1]) * tz) * 0.5 * ix_;
            const gz = ((H[c + W] - H[c - W]) * (1 - tx) + (H[c + W + 1] - H[c - W + 1]) * tx) * 0.5 * iz_;
            // project along the surface normal by the planar depth du·n_y (consistent position & velocity treatment:
            // on slopes the fabric slides down-hill, on steep walls it is pushed out sideways instead of being lifted)
            const il = 1 / Math.sqrt(gx * gx + 1 + gz * gz);
            const nx = -gx * il, ny = il, nz = -gz * il, d = du * il;
            if (k === traceK) tr('up', k, [+du.toFixed(4), +nx.toFixed(3), +ny.toFixed(3), +nz.toFixed(3)]);
            contact(k3, x + nx * d, y + ny * d, z + nz * d, nx, ny, nz, muC, sC);
            continue;
          }
        }
        if (y < mG) contact(k3, x, mG, z, 0, 1, 0, muG, sG);
      }
      if (CFG.faceCollide && pull) collideFaces();   // only while the cover slides (static drape rests on particles)
    }

    // face collision: a quad whose centroid dips under the body surface is lifted as a whole, so thin features
    // (mirrors, wing tips, crease lines) tent the fabric instead of slicing through between particles
    function collideFaces() {
      for (let j = 0; j < NZ - 1; j++) {
        for (let i = 0; i < NX - 1; i++) {
          const a = j * NX + i, b = a + 1, c = a + NX, d = c + 1;
          if (!(Wm[a] || Wm[b] || Wm[c] || Wm[d])) continue;
          if (!(alive[a] && alive[b] && alive[c] && alive[d])) continue;
          const a3 = a * 3, b3 = b * 3, c3 = c * 3, d3 = d * 3;
          const cy = (P[a3 + 1] + P[b3 + 1] + P[c3 + 1] + P[d3 + 1]) * 0.25;
          if (cy > hf.maxH) continue;
          const cx = (P[a3] + P[b3] + P[c3] + P[d3]) * 0.25, cz = (P[a3 + 2] + P[b3 + 2] + P[c3 + 2] + P[d3 + 2]) * 0.25;
          const hc = sampleHF(hf, cx, cz);
          if (hc < 0.02) continue;
          const pen = hc - cy;                                         // zero margin: only real poke-through (sharp crests)
          if (pen <= 0 || pen > 0.035) continue;                     // deep = a hanging panel beside the body, not a tent
          // pure position correction (P and Q shifted together → no velocity injected)
          if (Wm[a]) { P[a3 + 1] += pen; Q[a3 + 1] += pen; }
          if (Wm[b]) { P[b3 + 1] += pen; Q[b3 + 1] += pen; }
          if (Wm[c]) { P[c3 + 1] += pen; Q[c3 + 1] += pen; }
          if (Wm[d]) { P[d3 + 1] += pen; Q[d3 + 1] += pen; }
        }
      }
    }

    // ── long-range attachments to the hands (prevents rubbery stretch while hanging)
    function applyTethers() {
      if (!hands.length || (pull && pull.released)) return;
      for (let k = 0; k < N; k++) {
        const r = tether[k]; if (r < 0 || Wm[k] === 0) continue;
        const hnd = hands[tetherHand[k]]; const k3 = k * 3;
        const dx = P[k3] - hnd.pos.x, dy = P[k3 + 1] - hnd.pos.y, dz = P[k3 + 2] - hnd.pos.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d > r) { const s = (d - r) / d; P[k3] -= dx * s; P[k3 + 1] -= dy * s; P[k3 + 2] -= dz * s; }
      }
    }

    // ── normals (central differences on the grid — no per-triangle accumulation)
    function computeNormals() {
      for (let k = 0; k < N; k++) {
        if (!alive[k]) continue;
        const o = k * 4;
        const a = NB[o] * 3, b = NB[o + 1] * 3, c = NB[o + 2] * 3, d = NB[o + 3] * 3;
        const ux = P[a] - P[b], uy = P[a + 1] - P[b + 1], uz = P[a + 2] - P[b + 2];
        const vx = P[c] - P[d], vy = P[c + 1] - P[d + 1], vz = P[c + 2] - P[d + 2];
        const nx = vy * uz - vz * uy, ny = vz * ux - vx * uz, nz = vx * uy - vy * ux;   // v × u → +Y when flat
        const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
        const k3 = k * 3;
        if (l > 1e-12) { NRM[k3] = nx / l; NRM[k3 + 1] = ny / l; NRM[k3 + 2] = nz / l; }
      }
    }

    // ── tailoring: cut the floor-length excess so the hem sits a hand-span outside the body line
    function footDist(x, z) {
      const D = hf.D; if (!D) return 0;
      const fx = (x - hf.x0) * hf.inv, fz = (z - hf.z0) * hf.invz;
      const cx = Math.min(hf.w - 1, Math.max(0, fx)), cz = Math.min(hf.h - 1, Math.max(0, fz));
      const extra = Math.hypot((fx - cx) * hf.dx, (fz - cz) * hf.dz);
      return D[(cz | 0) * hf.w + (cx | 0)] + extra;
    }
    function tailor() {
      const keep = CFG.hemKeep;
      let f = new Float32Array(N), g = new Float32Array(N);
      for (let k = 0; k < N; k++) {
        const k3 = k * 3;
        f[k] = P[k3 + 1] < 0.05 ? Math.min(keep, keep - footDist(P[k3], P[k3 + 2])) : keep;
      }
      for (let pass = 0; pass < 5; pass++) {
        for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
          let s = 0, c = 0;
          for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
            const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= NX || jj >= NZ) continue;
            s += f[id(ii, jj)]; c++;
          }
          g[id(i, j)] = s / c;
        }
        const t = f; f = g; g = t;
      }
      const cutoff = -3.2 * Math.max(DX, DZ);   // one spare ring beyond the hem: the 4×4 spline stencil stays on live cloth
      for (let k = 0; k < N; k++) { EDGE[k] = Math.min(f[k], rectEdge[k]); alive[k] = EDGE[k] > cutoff ? 1 : 0; }
      // keep only the piece connected to the centre of the sheet (no floating islands)
      const seen = new Uint8Array(N), stack = [id(NX >> 1, NZ >> 1)]; seen[stack[0]] = 1;
      while (stack.length) {
        const k = stack.pop(), i = k % NX, j = (k / NX) | 0;
        const nb = [i > 0 ? k - 1 : -1, i < NX - 1 ? k + 1 : -1, j > 0 ? k - NX : -1, j < NZ - 1 ? k + NX : -1];
        for (const q of nb) if (q >= 0 && !seen[q] && alive[q]) { seen[q] = 1; stack.push(q); }
      }
      let n = 0;
      for (let k = 0; k < N; k++) {
        if (!seen[k]) alive[k] = 0;
        if (!alive[k]) { Wm[k] = 0; P[k * 3 + 1] = -4; Q[k * 3 + 1] = -4; } else n++;
      }
      buildConstraints(); buildNeighbors(); buildIndex();
      buildFillSrc();
      anchorTab();
      tailored = true;
      rv.stats.particles = n; rv.stats.constraints = CS.n + CH.n + CB.n;
    }

    // ── pull choreography
    const pins = [];   // { k, hand, ox, oy, oz }
    const hands = [];  // { curve, pos:Vector3, start:Vector3 }
    let pull = null;   // { t, T, done:[fn] }
    // Each hand follows a Catmull-Rom path through timed keys. Time → path parameter is a monotone cubic
    // (Fritsch–Carlson) through (t_k, k): C¹ hand velocity (no jerks injected into the cloth), starting from rest.
    function makeTrack(pts, times) {
      const n = pts.length, m = new Float32Array(n), d = new Float32Array(n - 1);
      for (let k = 0; k < n - 1; k++) d[k] = 1 / Math.max(1e-3, times[k + 1] - times[k]);
      m[0] = 0; m[n - 1] = d[n - 2];
      for (let k = 1; k < n - 1; k++) m[k] = 2 / (1 / d[k - 1] + 1 / d[k]);     // harmonic mean → monotone
      for (let k = 0; k < n - 1; k++) {                                          // Fritsch–Carlson limiter
        const a = m[k] / d[k], b = m[k + 1] / d[k], r = a * a + b * b;
        if (r > 9) { const t = 3 / Math.sqrt(r); m[k] = t * a * d[k]; m[k + 1] = t * b * d[k]; }
      }
      const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
      return { curve, times, m, n };
    }
    function trackAt(tr, t, out) {
      const { times, m, n } = tr;
      let u;
      if (t <= times[0]) u = 0;
      else if (t >= times[n - 1]) u = n - 1;
      else {
        let k = 0; while (k < n - 2 && t > times[k + 1]) k++;
        const h = times[k + 1] - times[k], x = (t - times[k]) / h, x2 = x * x, x3 = x2 * x;
        u = (2 * x3 - 3 * x2 + 1) * k + (x3 - 2 * x2 + x) * h * m[k] + (-2 * x3 + 3 * x2) * (k + 1) + (x3 - x2) * h * m[k + 1];
      }
      return tr.curve.getPoint(Math.min(1, Math.max(0, u / (n - 1))), out);
    }

    function startPull() {
      const b = hf.bounds, top = hf.maxH;
      const nose = b.z0, tail = b.z1, mid = (nose + tail) * 0.5;
      const hw = Math.max(0.6, Math.max(-b.x0, b.x1) - 0.08);            // hands just outside the body line
      const TS = pull.T / 4.6;                                           // choreography authored for 4.6 s
      const handCols = [Math.round((NX - 1) * 0.25), Math.round((NX - 1) * 0.75)];
      hands.length = 0; pins.length = 0;
      pull.releaseT = 3.42 * TS; pull.released = false;               // the assistants let go at the top of the flick
      const hc = [];
      for (let hI = 0; hI < 2; hI++) {
        const ci = handCols[hI], s = hI === 0 ? -1 : 1;
        // front hem of this column (first particle inside the tailored cover)
        let j0 = 0; while (j0 < NZ - 3 && !(alive[id(ci, j0)] && EDGE[id(ci, j0)] >= 0.02)) j0++;
        const cluster = [];
        for (let j = j0; j <= j0 + 1; j++) for (let i = ci - 4; i <= ci + 4; i++) { const k = id(i, j); if (alive[k] && EDGE[k] > -0.06) cluster.push(k); }
        hc.push({ x: rest0[id(ci, j0) * 2], z: rest0[id(ci, j0) * 2 + 1] });
        const c = new THREE.Vector3();
        for (const k of cluster) c.x += P[k * 3], c.y += P[k * 3 + 1], c.z += P[k * 3 + 2];
        c.multiplyScalar(1 / Math.max(1, cluster.length));
        // two assistants: lift the front corners to chest height, walk them up over the fenders and the roof,
        // carry the hem past the tail and throw it up and back. The right-hand assistant trails by a beat.
        const lag = hI === 0 ? 0 : 0.07, lift = hI === 0 ? 0 : 0.05;
        const pts = [
          c.clone(),
          new THREE.Vector3(c.x * 0.6 + s * hw * 0.4, 0.95 + lift, Math.min(c.z, nose) - 0.1),
          new THREE.Vector3(s * (hw - 0.02), top + 0.42 + lift, nose * 0.5),
          new THREE.Vector3(s * (hw - 0.12), top + 0.72 + lift, mid + 0.25),
          new THREE.Vector3(s * (hw - 0.08), top + 0.82 + lift, tail - 0.15),
          new THREE.Vector3(s * (hw + 0.05), top + 1.55 + lift, tail + 1.5),
          new THREE.Vector3(s * (hw + 0.3), top + 4.6, tail + 5.2),
        ];
        const times = [0, 0.6, 1.3, 2.0, 2.65, 3.3, 4.75].map((t, q) => (q === 0 ? 0 : (t + lag) * TS));
        hands.push({ track: makeTrack(pts, times), pos: c.clone(), start: c.clone(), cluster, s, phase: hI * 1.7 });
        for (const k of cluster) {
          pins.push({ k, hand: hI, ox: P[k * 3] - c.x, oy: P[k * 3 + 1] - c.y, oz: P[k * 3 + 2] - c.z, tx: P[k * 3], ty: P[k * 3 + 1], tz: P[k * 3 + 2] });
          Wm[k] = 0;
        }
      }
      // tethers: material distance to the nearer hand's grip (+ slack) — stops rubbery stretch while it hangs
      for (let k = 0; k < N; k++) {
        if (!alive[k]) { tether[k] = -1; continue; }
        const mx = rest0[k * 2], mz = rest0[k * 2 + 1];
        const d0 = Math.hypot(mx - hc[0].x, mz - hc[0].z), d1 = Math.hypot(mx - hc[1].x, mz - hc[1].z);
        tetherHand[k] = d0 < d1 ? 0 : 1; tether[k] = Math.min(d0, d1) * 1.03 + 0.05;
      }
    }

    function releaseHands() {
      // let go: the gripped hem keeps the hands' velocity (Q holds the previous kinematic target) and the silk
      // parachutes down behind the car under quadratic drag, billowing in the studio air
      for (const pn of pins) Wm[pn.k] = 1;
      pins.length = 0; pull.released = true;
      phase.wind = 1.1;
    }
    function updateHands(tp) {
      if (!pull.released && tp >= pull.releaseT) releaseHands();
      if (pull.released) return;
      // grip: the hand closes on the hem over the first half second (a 45 cm run of hem bunched to half)
      const g = Math.min(1, tp / 0.5), gs = 1 - 0.5 * (g * g * (3 - 2 * g));
      for (const hnd of hands) {
        trackAt(hnd.track, tp, hnd.pos);
        // human, not robotic: a small breathing sway of the arms once the hem is up
        const w = Math.min(1, Math.max(0, (tp - 0.5) / 0.6));
        hnd.pos.y += w * 0.035 * Math.sin(tp * 5.1 + hnd.phase);
        hnd.pos.x += w * 0.03 * hnd.s * Math.sin(tp * 3.3 + hnd.phase * 0.7);
      }
      for (const pn of pins) {
        const hp = hands[pn.hand].pos, k3 = pn.k * 3;
        Q[k3] = pn.tx; Q[k3 + 1] = pn.ty; Q[k3 + 2] = pn.tz;           // previous target → kinematic velocity
        pn.tx = hp.x + pn.ox * gs; pn.ty = hp.y + pn.oy * gs; pn.tz = hp.z + pn.oz * gs;
        P[k3] = pn.tx; P[k3 + 1] = pn.ty; P[k3 + 2] = pn.tz;
      }
    }
    // kinematic hands: pinned particles are put back on their targets after every (equal-mass) constraint pass
    function reapplyPins() {
      for (let q = 0; q < pins.length; q++) { const pn = pins[q], k3 = pn.k * 3; P[k3] = pn.tx; P[k3 + 1] = pn.ty; P[k3 + 2] = pn.tz; }
    }

    // ── one fixed sub-step
    function substep(rev) {
      if (traceK >= 0) tr('start', traceK);
      integrate();
      if (traceK >= 0) tr('integ', traceK);
      if (pull) updateHands(pull.t);
      for (let it = 0; it < CFG.structIters; it++) solve(CS, CFG.kStretch, CFG.kCompress, (it + rev) & 1);
      solve(CH, CFG.kShear, CFG.kShear * 0.5, rev);
      solve(CB, CFG.kBend, CFG.kBend, rev ^ 1);
      if (pull) applyTethers();
      if (traceK >= 0) tr('solved', traceK);
      collide();
      if (traceK >= 0) tr('collided', traceK);
      tSim += h;
      if (pull) pull.t += h;
    }

    function simulate(steps) {
      for (let s = 0; s < steps; s++) {
        if ((s & 3) === 0) updateWind(tSim);
        substep(s & 1);
        if ((s & 7) === 7) computeNormals();   // keep drag normals fresh during long pre-sims
      }
    }

    // pre-simulated drop: fast fall with reduced drag, then a realistic relax
    function presimDrop(seconds) {
      const steps = Math.max(60, Math.round(seconds * CFG.hz));
      const a = Math.round(steps * 0.6);
      phase.drag = 0.15; phase.damp = 0.992; phase.wind = 0;
      simulate(a);
      phase.drag = 0.6; phase.damp = 0.985;
      simulate(steps - a);
      phase.drag = 1; phase.damp = CFG.damping; phase.wind = 0;
    }

    // ── public API
    const rv = {
      mesh, material, active: false, state: 'hidden', progress: 0,
      stats: { simMs: 0, substeps: 0, particles: N, constraints: 0, sleeping: false, triangles: 0 },
      collider: null,
      rebuildCollider,
    };
    rv.stats.constraints = CS.n + CH.n + CB.n;
    buildIndex();

    function setOpacity(o) {
      const tr = o < 0.999;
      if (material.transparent !== tr) { material.transparent = tr; material.needsUpdate = true; }
      material.opacity = o;
      material.depthWrite = true;
      proxy.visible = mesh.visible && !tr;
      pre.visible = mesh.visible && tr;
      mesh.castShadow = o > 0.4;
    }

    rv.drape = (o = {}) => {
      // (re)capture if we only had the analytic fallback (e.g. the car was still being built at createReveal time)
      if (!hf || (hf.source === 'analytic' && carGroup && renderer)) rebuildCollider();
      const t0 = performance.now();
      pull = null; hands.length = 0; pins.length = 0;
      if (!tailored && CFG.tailor) {
        // first drape of this car: drop the full sheet, tailor it to the car, relax
        alive.fill(1); for (let k = 0; k < N; k++) EDGE[k] = rectEdge[k];
        buildConstraints(); buildNeighbors();
        resetFlat(); presimDrop(o.seconds || 3.0);
        tailor();
      }
      resetFlat(); setOpacity(1);
      rv.active = true; setShown(true); rv.progress = 0; sleeping = false; quietTime = 0; acc = 0;
      if (o.animate) {
        // lowered like a real cover: the settled, car-shaped silk is held ~1 m above the car with its skirt flared
        // out like a bell, then released — it floats down on its air cushion (terminal ≈ 1.4 m/s) and the skirt
        // swings in and settles onto the floor (flaring outward keeps the hem clear of the body on the way down)
        if (!snapshot) { presimDrop(3.0); snapshot = new Float32Array(P); }
        const lift = o.height !== undefined ? o.height : 1.0, top = hf.maxH;
        for (let k = 0; k < N; k++) {
          if (!alive[k]) continue;
          const k3 = k * 3, y = snapshot[k3 + 1], hang = Math.max(0, Math.min(1, (top - y) / top));
          P[k3] = place.cx + (snapshot[k3] - place.cx) * (1 + 0.14 * hang * hang);
          P[k3 + 2] = place.cz + (snapshot[k3 + 2] - place.cz) * (1 + 0.05 * hang * hang);
          P[k3 + 1] = y + lift - 0.12 * hang * hang;
        }
        Q.set(P);
        computeNormals();
        phase.drag = 1; phase.damp = CFG.damping; phase.wind = 0.35;
        rv.state = 'draping'; drapeT = 0;
      } else {
        if (snapshot && !o.seconds) { P.set(snapshot); }
        else { presimDrop(o.seconds || 3.0); snapshot = new Float32Array(P); }
        Q.set(P);                       // start at rest
        computeNormals();
        rv.state = 'draped';
      }
      rv.stats.presimMs = performance.now() - t0;
      uploadSurface();
      syncMatrix();
      return rv;
    };

    rv.pull = (onDone, o = {}) => {
      if (rv.state === 'pulling') { if (typeof onDone === 'function' && pull) pull.done.push(onDone); return rv; }
      if (!rv.active || (rv.state !== 'draped' && rv.state !== 'draping')) { if (typeof onDone === 'function') onDone(); return rv; }
      pull = { t: 0, T: Math.max(2.5, o.duration || 4.6), done: typeof onDone === 'function' ? [onDone] : [] };
      phase.drag = 1; phase.damp = CFG.damping; phase.wind = 0.6;
      sleeping = false; quietTime = 0;
      startPull();
      rv.state = 'pulling'; rv.progress = 0;
      return rv;
    };

    rv.setVisible = (v) => { setShown(!!v && rv.active); };

    const _m = new THREE.Matrix4(), trio = [mesh, proxy, pre];
    function syncMatrix() {
      if (mesh.parent) { if (!proxy.parent) mesh.parent.add(proxy); if (!pre.parent) mesh.parent.add(pre); }   // host re-parented the cover
      if (carGroup) {
        carGroup.updateWorldMatrix(true, false);
        for (const o of trio) {
          if (o.parent) {
            o.parent.updateWorldMatrix(true, false);
            o.matrix.copy(_m.copy(o.parent.matrixWorld).invert().multiply(carGroup.matrixWorld));
          } else o.matrix.copy(carGroup.matrixWorld);
        }
      } else { mesh.matrix.identity(); proxy.matrix.identity(); pre.matrix.identity(); }
      mesh.matrixWorldNeedsUpdate = true; proxy.matrixWorldNeedsUpdate = true; pre.matrixWorldNeedsUpdate = true;
    }

    function finish() {
      const cbs = pull ? pull.done : [];
      pull = null; hands.length = 0; pins.length = 0;
      for (let k = 0; k < N; k++) Wm[k] = alive[k] ? 1 : 0;
      rv.active = false; setShown(false); rv.state = 'done'; rv.progress = 1;
      setOpacity(1);
      for (const f of cbs) { try { f(); } catch (e) { console.warn('FReveal onDone callback failed', e); } }
    }

    rv.update = (dt) => {
      if (!rv.active) return;
      syncMatrix();
      if (!(dt > 0)) return;
      dt = Math.min(dt, CFG.maxSub / CFG.hz);
      if (sleeping) { rv.stats.simMs = 0; rv.stats.substeps = 0; return; }
      const t0 = performance.now();
      const watchSleep = rv.state === 'draped';
      if (watchSleep) Pframe.set(P);
      acc += dt;
      let n = 0;
      while (acc >= h && n < CFG.maxSub) { if ((n & 1) === 0) updateWind(tSim); substep(n & 1); acc -= h; n++; }
      if (n >= CFG.maxSub) acc = 0;
      if (n > 0) {
        computeNormals();
        uploadSurface();
      }
      // NaN guard (should never trigger): restart the drape
      const probe = (N >> 1) * 3 + 1;
      if (!(P[probe] === P[probe])) { console.warn('FReveal: cloth diverged, re-draping'); rv.drape(); return; }
      if (rv.state === 'draping') {
        drapeT += n * h;
        phase.wind = 0.35 * Math.max(0, 1 - drapeT / 2.5);            // the studio air calms as the silk lands
        if (drapeT > 1.2 && maxDisp < 0.0008) quietTime += n * h; else quietTime = 0;
        if (quietTime > 0.5 || drapeT > 7) { rv.state = 'draped'; phase.wind = 0; quietTime = 0; }
      } else if (rv.state === 'draped' && n > 0) {
        // net motion of the settled cover this frame (contact/constraint exchange cancels out)
        let md = 0, mdk = -1, sum = 0, cnt = 0;
        for (let k = 0; k < N * 3; k += 3) {
          if (!Wm[k / 3]) continue;
          const dx = P[k] - Pframe[k], dy = P[k + 1] - Pframe[k + 1], dz = P[k + 2] - Pframe[k + 2];
          const d2 = dx * dx + dy * dy + dz * dz; sum += Math.sqrt(d2); cnt++;
          if (d2 > md) { md = d2; mdk = k / 3; }
        }
        // sleep on the mean drift (a handful of corner particles trading contact pushes by < 1 cm is invisible)
        rv.stats.frameDisp = Math.sqrt(md) / n; rv.stats.frameDispK = mdk; rv.stats.meanDisp = sum / Math.max(1, cnt) / n;
        if (rv.stats.meanDisp < CFG.sleepDisp && rv.stats.frameDisp < 0.03) quietTime += n * h; else quietTime = 0;
        if (quietTime > 0.4) { sleeping = true; Q.set(P); }
      } else if (rv.state === 'pulling' && pull) {
        const T = pull.T;
        rv.progress = Math.min(1, pull.t / T);
        const f0 = T * 0.76, f1 = T * 0.97;
        if (pull.t > f0) setOpacity(Math.max(0, 1 - (pull.t - f0) / (f1 - f0)));
        if (pull.t >= T) finish();
      }
      rv.stats.sleeping = sleeping; rv.stats.maxDisp = maxDisp; rv.stats.maxDispK = maxDispK;
      rv.stats.substeps = n;
      const ms = performance.now() - t0;
      rv.stats.lastMs = ms;
      // adaptive guard for slow laptops: sustained over-budget frames drop to one structural iteration per sub-step
      if (n > 0 && CFG.structIters > 1) { overBudget = ms > CFG.budgetMs ? overBudget + 1 : 0; if (overBudget > 30) { CFG.structIters = 1; rv.stats.degraded = true; } }
      rv.stats.simMs = rv.stats.simMs ? rv.stats.simMs * 0.9 + ms * 0.1 : ms;
    };

    rv.dispose = () => {
      if (mesh.parent) mesh.parent.remove(mesh);
      if (proxy.parent) proxy.parent.remove(proxy);
      if (pre.parent) pre.parent.remove(pre);
      geo.dispose(); fgeo.dispose(); posTex.dispose(); proxyMat.dispose(); preMat.dispose(); material.dispose(); depthMat.dispose(); distMat.dispose();
      if (weave) weave.dispose();
      if (emb) { emb.colorTex.dispose(); emb.normalTex.dispose(); }
      rv.active = false; rv.state = 'hidden';
    };

    rv._debug = {
      trace(k, n) { traceK = k; traceLog = []; for (let i = 0; i < n; i++) substep(i & 1); traceK = -1; const l = traceLog; traceLog = null; return l; },
      get hf() { return hf; }, emb, weave, P, Q, EDGE, alive, place, CFG, hands, NX, NZ, proxy, pre, SUB };

    const tCol = performance.now();
    rebuildCollider();
    rv.stats.initMs = { textures: +texMs.toFixed(1), collider: +(performance.now() - tCol).toFixed(1) };
    return rv;
  }

  return { createReveal };
})();