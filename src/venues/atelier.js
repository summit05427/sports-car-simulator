import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';

// ════════════════════════════════ atelier.js (FAtelier) ════════════════════════════════

// FAtelier — the design-reveal studio ("Atelier"): an infinite dark cyclorama, black high-gloss epoxy floor with a
// contact-hardening planar reflection, long overhead linear softboxes that paint reflection lines along the flanks,
// rim panels, a top key spot with a volumetric light shaft + dust, and a custom lightformer environment
// (CubeCamera → PMREM) that is re-baked live during mood transitions and the light sweep.
export const FAtelier = (() => {
  const FLOOR_Y = 0.0;
  const STUDIO_R = 15.0;          // floor radius where the cove starts
  const KEY_POS = new THREE.Vector3(0, 8.6, 0.15);
  const KEY_TARGET = new THREE.Vector3(0, 0, 0.1);
  const WARM = [1.0, 0.972, 0.94];   // ~5200 K studio LED
  const ROSSO = [0.62, 0.012, 0.008];

  // Radiance / intensity bases (physical light units; exposure 1.0)
  const BASE = { keyCd: 520, top: 4.2, strip: 11.0, stripLo: 7.0, rim: 5.5, sweepL: 26, sweepRect: 30, wand: 42, rimRect: 14 };

  // Mood presets (multipliers of BASE + scene tints). Everything lerps smoothly between moods.
  const MOODS = {
    reveal: {
      key: 1.0, keyAngle: 0.30, keyPen: 0.45, top: 0.12, strip: 0.0, stripLo: 0.0, rim: 0.0, rimSpot: 0.0,
      cycBase: 0.0003, halo: 0.004, haloColor: [1.0, 0.97, 0.94], haloPow: 6.0, accent: 0.0,
      envWall: 0.0012, envPool: 0.035, envFloor: 0.0008,
      haze: 1.5, dust: 1.0, ring: 0.55, ringColor: WARM, refl: 1.0, fogDensity: 0.030,
    },
    studio: {
      key: 0.55, keyAngle: 0.52, keyPen: 0.95, top: 1.0, strip: 1.0, stripLo: 1.0, rim: 1.0, rimSpot: 0.0,
      cycBase: 0.004, halo: 0.035, haloColor: [1.0, 0.975, 0.95], haloPow: 3.0, accent: 0.0,
      envWall: 0.030, envPool: 0.10, envFloor: 0.006,
      haze: 0.22, dust: 0.35, ring: 0.0, ringColor: WARM, refl: 1.0, fogDensity: 0.012,
    },
    noir: {
      key: 0.10, keyAngle: 0.34, keyPen: 0.8, top: 0.03, strip: 0.0, stripLo: 0.0, rim: 0.45, rimSpot: 1.0,
      cycBase: 0.0005, halo: 0.06, haloColor: ROSSO, haloPow: 5.0, accent: 1.0,
      envWall: 0.0025, envPool: 0.02, envFloor: 0.0008,
      haze: 0.55, dust: 0.6, ring: 0.55, ringColor: [1.0, 0.05, 0.03], refl: 1.0, fogDensity: 0.024,
    },
  };
  const MOOD_KEYS = Object.keys(MOODS.studio);

  // ─────────────────────────── small helpers ───────────────────────────
  function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  const smooth = (x) => x * x * (3 - 2 * x);
  const easeInOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

  // periodic value noise → tileable height fields (for floor micro-normal & roughness smudges)
  function periodicNoise(N, periods, seed, weights) {
    const rnd = mulberry32(seed);
    const out = new Float32Array(N * N);
    let wsum = 0;
    periods.forEach((P, oi) => {
      const g = new Float32Array(P * P);
      for (let i = 0; i < P * P; i++) g[i] = rnd();
      const w = weights ? weights[oi] : 1 / (oi + 1);
      wsum += w;
      for (let y = 0; y < N; y++) {
        const fy = (y / N) * P, y0 = Math.floor(fy), ty = smooth(fy - y0), y1 = (y0 + 1) % P;
        for (let x = 0; x < N; x++) {
          const fx = (x / N) * P, x0 = Math.floor(fx), tx = smooth(fx - x0), x1 = (x0 + 1) % P;
          const a = g[y0 * P + x0], b = g[y0 * P + x1], c = g[y1 * P + x0], d = g[y1 * P + x1];
          out[y * N + x] += w * ((a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty);
        }
      }
    });
    for (let i = 0; i < out.length; i++) out[i] /= wsum;
    return out;
  }

  function makeFloorTextures() {
    const N = 256;
    const h = periodicNoise(N, [8, 16, 32, 64, 128], 7, [0.5, 0.35, 0.25, 0.18, 0.12]);
    const nd = new Uint8Array(N * N * 4);
    const k = 3.2;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const hx = h[y * N + ((x + 1) % N)] - h[y * N + ((x - 1 + N) % N)];
      const hy = h[((y + 1) % N) * N + x] - h[((y - 1 + N) % N) * N + x];
      let nx = -hx * k, ny = -hy * k, nz = 1;
      const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
      const i = (y * N + x) * 4;
      nd[i] = (nx * 0.5 + 0.5) * 255; nd[i + 1] = (ny * 0.5 + 0.5) * 255; nd[i + 2] = (nz * 0.5 + 0.5) * 255; nd[i + 3] = 255;
    }
    const normalTex = new THREE.DataTexture(nd, N, N, THREE.RGBAFormat);
    normalTex.wrapS = normalTex.wrapT = THREE.RepeatWrapping;
    normalTex.repeat.set(9, 9);
    normalTex.magFilter = THREE.LinearFilter; normalTex.minFilter = THREE.LinearMipmapLinearFilter; normalTex.generateMipmaps = true;
    normalTex.anisotropy = 8;
    normalTex.needsUpdate = true;

    const r = periodicNoise(N, [3, 6, 12, 24], 19, [0.55, 0.3, 0.2, 0.1]);
    const rd = new Uint8Array(N * N * 4);
    for (let i = 0; i < N * N; i++) {
      // soft smudges / polish swirls: roughness multiplier 0.55..1.0
      const v = Math.min(1, Math.max(0, (r[i] - 0.25) * 1.6));
      const m = 0.55 + 0.45 * smooth(v);
      rd[i * 4] = 255; rd[i * 4 + 1] = m * 255; rd[i * 4 + 2] = 255; rd[i * 4 + 3] = 255;
    }
    const roughTex = new THREE.DataTexture(rd, N, N, THREE.RGBAFormat);
    roughTex.wrapS = roughTex.wrapT = THREE.RepeatWrapping;
    roughTex.repeat.set(3, 3);
    roughTex.magFilter = THREE.LinearFilter; roughTex.minFilter = THREE.LinearMipmapLinearFilter; roughTex.generateMipmaps = true;
    roughTex.needsUpdate = true;
    return { normalTex, roughTex };
  }

  // Emissive panel material (shared by the visible fixture AND its environment lightformer twin → always consistent).
  function panelMaterial(color, softness) {
    return new THREE.ShaderMaterial({
      name: 'FAtelier.Panel',
      uniforms: { uColor: { value: new THREE.Color().setRGB(color[0], color[1], color[2]) }, uIntensity: { value: 1 }, uSoft: { value: softness }, uVis: { value: 1 } },
      vertexShader: /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: /* glsl */`
        uniform vec3 uColor; uniform float uIntensity, uVis; uniform vec2 uSoft; varying vec2 vUv;
        void main(){
          vec2 e = min(vUv, 1.0 - vUv);
          float m = smoothstep(0.0, uSoft.x, e.x) * smoothstep(0.0, uSoft.y, e.y);
          // diffuser hot-centre falloff (real softboxes are ~20% brighter in the middle)
          vec2 c = vUv - 0.5;
          float hot = 1.0 - 0.22 * dot(c * 2.0, c * 2.0);
          gl_FragColor = vec4(uColor * uIntensity * uVis * m * hot, 1.0);
        }`,
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: false,
    });
  }

  // ─────────────────────────── factory ───────────────────────────
  function createAtelier({ renderer } = {}) {
    if (!renderer) throw new Error('FAtelier: renderer required');
    try { RectAreaLightUniformsLib.init(); } catch (e) { console.warn('[FAtelier] RectAreaLight LTC init failed', e); }

    const scene = new THREE.Scene();
    scene.name = 'Atelier';
    scene.background = new THREE.Color(0x000000);
    scene.fog = new THREE.FogExp2(0x000000, 0.012);
    scene.environmentIntensity = 1.0;

    const carMount = new THREE.Object3D();
    carMount.name = 'carMount';
    scene.add(carMount);

    const P = {}; // live (lerped) mood params
    for (const k of MOOD_KEYS) { const v = MOODS.studio[k]; P[k] = Array.isArray(v) ? v.slice() : v; }
    let moodName = 'studio';
    let trans = null; // { from, to, t, dur }

    // ─── shared panel materials ───
    const matTop = panelMaterial(WARM, [0.10, 0.04]);
    const matStrip = panelMaterial(WARM, [0.25, 0.012]);
    const matStripLo = panelMaterial(WARM, [0.25, 0.012]);
    const matRim = panelMaterial(WARM, [0.08, 0.2]);
    const matSweep = panelMaterial([1.0, 0.985, 0.96], [0.06, 0.12]);
    // what the lens sees of the sweep bar is exposure-matched to the room (the env/lighting still gets full power)
    const VIS = new Map([[matSweep, 0.4]]);

    // Fixture layout (world space). Each entry: { mat, w (local X), h (local Y), pos, lookAt }
    // PlaneGeometry faces +Z; we orient each panel so its +Z faces `lookAt`.
    const layout = [];
    layout.push({ id: 'top', mat: matTop, w: 2.9, h: 7.4, pos: [0, 5.7, 0.1], look: [0, 0, 0.1], up: [0, 0, -1] }); // keep in sync with TOP_Y
    for (const s of [-1, 1]) {
      layout.push({ id: 'strip' + s, mat: matStrip, w: 0.26, h: 9.0, pos: [s * 3.4, 4.6, 0.1], look: [s * 0.2, 0.6, 0.1], up: [0, 0, -1] });
      layout.push({ id: 'stripLo' + s, mat: matStripLo, w: 0.2, h: 9.6, pos: [s * 5.2, 2.6, 0.1], look: [0, 0.45, 0.1], up: [0, 0, -1] });
    }
    for (const s of [-1, 1]) {
      layout.push({ id: 'rim' + s, mat: matRim, w: 3.8, h: 1.1, pos: [0, 4.7, s * 6.6], look: [0, 0.6, s * 1.6], up: [0, 1, 0] });
    }

    const tmpObj = new THREE.Object3D();
    const orientPanel = (mesh, L) => {
      mesh.position.set(L.pos[0], L.pos[1], L.pos[2]);
      mesh.up.set(L.up[0], L.up[1], L.up[2]);
      // Object3D.lookAt on a non-camera points local +Z at the target
      mesh.lookAt(L.look[0], L.look[1], L.look[2]);
      mesh.updateMatrix();
    };

    // visible fixtures (emissive face + black housing merged)
    const fixtures = new THREE.Group(); fixtures.name = 'fixtures'; scene.add(fixtures);
    const housingGeos = [];
    const panelGroups = new Map(); // mat -> [geometry]
    for (const L of layout) {
      tmpObj.position.set(0, 0, 0); tmpObj.rotation.set(0, 0, 0); tmpObj.scale.set(1, 1, 1);
      orientPanel(tmpObj, L);
      const g = new THREE.PlaneGeometry(L.w, L.h).applyMatrix4(tmpObj.matrix);
      if (!panelGroups.has(L.mat)) panelGroups.set(L.mat, []);
      panelGroups.get(L.mat).push(g);
      // housing: a slim box just behind the diffuser, slightly larger
      const hb = new THREE.BoxGeometry(L.w + 0.08, L.h + 0.08, 0.12).translate(0, 0, -0.065).applyMatrix4(tmpObj.matrix);
      housingGeos.push(hb);
      // suspension cables up to the rigging
      for (const sy of [-1, 1]) {
        const local = new THREE.Vector3(0, sy * L.h * 0.38, -0.1).applyMatrix4(tmpObj.matrix);
        const len = 16 - local.y;
        if (len > 0.2) housingGeos.push(new THREE.CylinderGeometry(0.006, 0.006, len, 5, 1, true).translate(local.x, local.y + len / 2, local.z));
      }
    }
    // key spot housing (cylinder can + yoke) and its rigging
    housingGeos.push(new THREE.CylinderGeometry(0.28, 0.24, 0.62, 32, 1, false).translate(KEY_POS.x, KEY_POS.y + 0.36, KEY_POS.z));
    housingGeos.push(new THREE.CylinderGeometry(0.012, 0.012, 16 - KEY_POS.y, 6, 1, true).translate(KEY_POS.x, (16 + KEY_POS.y) / 2 + 0.3, KEY_POS.z));
    const housingMat = new THREE.MeshStandardMaterial({ color: 0x0c0c0e, roughness: 0.55, metalness: 0.6, envMapIntensity: 0.6 });
    const housing = new THREE.Mesh(mergeGeometries(housingGeos, false), housingMat);
    housing.name = 'fixtureHousings';
    fixtures.add(housing);
    housingGeos.forEach(g => g.dispose());
    const panelMeshes = [];
    for (const [mat, geos] of panelGroups) {
      const m = new THREE.Mesh(mergeGeometries(geos, false), mat);
      m.name = 'fixturePanels';
      m.userData.noAO = true;
      fixtures.add(m); panelMeshes.push(m);
      geos.forEach(g => g.dispose());
    }
    // key-spot lens (small emissive disc facing down)
    const lensMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.96, 0.9), toneMapped: false, fog: false });
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.22, 32).rotateX(Math.PI / 2).translate(KEY_POS.x, KEY_POS.y + 0.04, KEY_POS.z), lensMat);
    lens.userData.noAO = true;
    fixtures.add(lens);

    // ─── the light sweep: a suspended linear softbox travelling nose → tail over the car, flanked by two tall
    // "light wands" out at the sides (outside any camera's frame, as a photographer light-paints). The wands are the two
    // rim RectAreaLights borrowed for the duration (LTC = position-correct, so a real band travels along each flank). ───
    const sweepGroup = new THREE.Group(); sweepGroup.name = 'sweepBar'; scene.add(sweepGroup);
    const SWEEP_W = 5.3, SWEEP_H = 0.3, SWEEP_Y = 2.45, WAND_X = 5.4, WAND_H = 2.7;
    const sweepPanel = new THREE.Mesh(new THREE.PlaneGeometry(SWEEP_W, SWEEP_H).rotateX(Math.PI / 2), matSweep); // faces −Y
    sweepPanel.userData.noAO = true;
    const sweepHousing = new THREE.Mesh(mergeGeometries([
      new THREE.BoxGeometry(SWEEP_W + 0.1, 0.08, SWEEP_H + 0.1).translate(0, 0.05, 0),
      new THREE.CylinderGeometry(0.006, 0.006, 16 - SWEEP_Y, 5, 1, true).translate(-SWEEP_W * 0.4, (16 - SWEEP_Y) / 2, 0),
      new THREE.CylinderGeometry(0.006, 0.006, 16 - SWEEP_Y, 5, 1, true).translate(SWEEP_W * 0.4, (16 - SWEEP_Y) / 2, 0),
    ], false), housingMat);
    sweepGroup.add(sweepPanel, sweepHousing);
    sweepGroup.position.set(0, SWEEP_Y, -6);
    sweepGroup.visible = false;
    const sweepRect = new THREE.RectAreaLight(0xfff8ee, 0, SWEEP_W, SWEEP_H);
    sweepRect.position.set(0, SWEEP_Y - 0.01, -6);
    sweepRect.lookAt(0, 0, -6);
    scene.add(sweepRect);
    let sweep = null; // { t0, dur }

    // ─── lights ───
    const key = new THREE.SpotLight(0xfff4e8, BASE.keyCd, 0, 0.4, 0.8, 2);
    key.name = 'keySpot';
    key.position.copy(KEY_POS);
    key.target.position.copy(KEY_TARGET);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.near = 3.0; key.shadow.camera.far = 14;
    key.shadow.bias = -0.00015; key.shadow.normalBias = 0.02; key.shadow.radius = 5;
    key.shadow.focus = 0.95;
    scene.add(key, key.target);

    // rim lights are rigged relative to the lens (the photographer's technique): always behind the car,
    // high and split left/right, so the silhouette is edged with light from any orbit angle.
    // Long rectangular (LTC) softboxes rather than point spots: they draw elongated highlight lines along the roof,
    // shoulders and haunches instead of pin-point hot spots.
    const rimSpots = [];
    const RIM_W = 4.2, RIM_H = 0.32;
    const _rimTgt = new THREE.Vector3();
    for (const s of [-1, 1]) {
      const r = new THREE.RectAreaLight(0xfff1e6, 0, RIM_W, RIM_H);
      r.position.set(s * -4.2, 4.2, s * 7.2);
      r.userData.side = s;
      scene.add(r);
      rimSpots.push(r);
    }
    const _rimDir = new THREE.Vector3(), _rimSide = new THREE.Vector3();
    const placeRims = (camPos) => {
      _rimDir.set(-camPos.x, 0, -camPos.z);
      if (_rimDir.lengthSq() < 1e-4) _rimDir.set(0, 0, 1);
      _rimDir.normalize();                           // from camera, through the car, to the back
      _rimSide.set(-_rimDir.z, 0, _rimDir.x);
      for (const r of rimSpots) {
        const s = r.userData.side;
        r.position.set(_rimDir.x * 5.2 + _rimSide.x * s * 2.4, 3.1, _rimDir.z * 5.2 + _rimSide.z * s * 2.4);
        _rimTgt.set(-_rimSide.x * s * 0.3, 0.55, -_rimSide.z * s * 0.3);
        r.lookAt(_rimTgt);
      }
    };

    // ─── floor: black epoxy with contact-hardening planar reflection ───
    const { normalTex, roughTex } = makeFloorTextures();
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x1a1a1c, roughness: 0.24, metalness: 0.0, envMapIntensity: 0.0,
      normalMap: normalTex, normalScale: new THREE.Vector2(0.007, 0.007), roughnessMap: roughTex,
    });
    const RECT_FLOOR = 0.045;
    const reflUniforms = {
      tR0: { value: null }, tR1: { value: null }, tR2: { value: null }, tR3: { value: null },
      uR1Size: { value: new THREE.Vector2(1, 1) }, uR2Size: { value: new THREE.Vector2(1, 1) }, uR3Size: { value: new THREE.Vector2(1, 1) },
      uRMat: { value: new THREE.Matrix4() },
      uRStr: { value: 1.0 }, uRBlur: { value: 0.036 }, uRFade: { value: 0.55 }, uRDistort: { value: 0.004 },
      uRResY: { value: 900 }, uREnabled: { value: 0.0 },
      uRingR: { value: 3.35 }, uRingGlow: { value: 0.0 }, uRingCol: { value: new THREE.Color(1, 0.97, 0.94) },
      uRectFloor: { value: RECT_FLOOR },
    };
    // three.js has no light linking: scale RectAreaLight (rim / sweep) contribution on the floor only, so the
    // glossy floor shows a soft streak instead of a blinding second light source.
    const RECT_CALL = 'RE_Direct_RectArea( rectAreaLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
    const floorLightsChunk = (THREE.ShaderChunk.lights_fragment_begin || '').includes(RECT_CALL)
      ? THREE.ShaderChunk.lights_fragment_begin.replace(RECT_CALL, `{ ReflectedLight rlA = ReflectedLight( vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ) );
          RE_Direct_RectArea( rectAreaLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, rlA );
          vec3 lnA = normalize( - cross( rectAreaLight.halfWidth, rectAreaLight.halfHeight ) );
          float sideA = smoothstep( 0.0, 1.8, dot( lnA, geometryPosition - rectAreaLight.position ) ); // no hard terminator line
          reflectedLight.directDiffuse += rlA.directDiffuse * uRectFloor * sideA; reflectedLight.directSpecular += rlA.directSpecular * uRectFloor * sideA; }`)
      : null;
    floorMat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, reflUniforms);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vFW;')
        .replace('#include <fog_vertex>', '#include <fog_vertex>\nvFW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
          varying vec3 vFW;
          uniform sampler2D tR0, tR1, tR2, tR3;
          uniform vec2 uR1Size, uR2Size, uR3Size;
          uniform mat4 uRMat;
          vec4 fCubicW(float v){ vec4 n = vec4(1.0, 2.0, 3.0, 4.0) - v; vec4 s = n * n * n; float x = s.x, y = s.y - 4.0 * s.x, z = s.z - 4.0 * s.y + 6.0 * s.x; return vec4(x, y, z, 6.0 - x - y - z) * (1.0 / 6.0); }
          // B-spline bicubic from 4 bilinear taps: removes the blocky look of the coarse blur levels
          vec4 fTexBicubic(sampler2D t, vec2 uv, vec2 ts){
            vec2 inv = 1.0 / ts; uv = uv * ts - 0.5; vec2 f = fract(uv); uv -= f;
            vec4 xc = fCubicW(f.x), yc = fCubicW(f.y);
            vec4 c = uv.xxyy + vec2(-0.5, 1.5).xyxy;
            vec4 sm = vec4(xc.xz + xc.yw, yc.xz + yc.yw);
            vec4 o = (c + vec4(xc.yw, yc.yw) / sm) * inv.xxyy;
            vec4 s0 = texture2D(t, o.xz), s1 = texture2D(t, o.yz), s2 = texture2D(t, o.xw), s3 = texture2D(t, o.yw);
            float sx = sm.x / (sm.x + sm.y), sy = sm.z / (sm.z + sm.w);
            return mix(mix(s3, s2, sx), mix(s1, s0, sx), sy);
          }
          uniform float uRStr, uRBlur, uRFade, uRDistort, uRResY, uREnabled, uRingR, uRingGlow, uRectFloor;
          uniform vec3 uRingCol;`)
        .replace('#include <lights_fragment_begin>', floorLightsChunk || '#include <lights_fragment_begin>')
        .replace('#include <opaque_fragment>', `
          {
            float rr = length(vFW.xz);
            // turntable groove + hairline light ring (flush in the floor)
            float fw = fwidth(rr);
            float groove = 1.0 - smoothstep(0.004, 0.004 + fw * 1.2, abs(rr - uRingR));
            float hair = 1.0 - smoothstep(0.0015, 0.0015 + fw * 1.2, abs(rr - uRingR));
            vec3 V = normalize(cameraPosition - vFW);
            float NoV = clamp(V.y, 0.0, 1.0);
            // Schlick fresnel for epoxy (n≈1.55 → F0≈0.047)
            float F = 0.047 + 0.953 * pow(1.0 - NoV, 5.0);
            vec3 refl = vec3(0.0);
            if (uREnabled > 0.5) {
              vec3 nW = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
              vec4 rp = uRMat * vec4(vFW, 1.0);
              vec2 ruv = rp.xy / rp.w + nW.xz * uRDistort;
              ruv = clamp(ruv, vec2(0.001), vec2(0.999));
              vec4 c0 = texture2D(tR0, ruv), c1 = fTexBicubic(tR1, ruv, uR1Size);
              vec4 c2 = fTexBicubic(tR2, ruv, uR2Size), c3 = fTexBicubic(tR3, ruv, uR3Size);
              // reflected point's height above the floor lives in alpha (×8 m); taken from the smooth (bicubic) blurred
              // levels only, so the sharp/blurred boundary never follows the coarse levels' texel grid
              float h = mix(c1.a, c2.a, 0.5) * 8.0;
              float dist = max(length(cameraPosition - vFW), 0.3);
              // glossy lobe footprint grows with the reflected point's height (contact hardening); level 0 always
              // carries a little of level 1, so its reduced-resolution edges never show unfiltered
              float px = h * uRBlur * (0.6 + 1.6 * roughnessFactor) / dist * uRResY;
              float lod = clamp(log2(max(px, 1.0)), 0.25, 3.0);
              refl = lod < 1.0 ? mix(c0.rgb, c1.rgb, lod) : (lod < 2.0 ? mix(c1.rgb, c2.rgb, lod - 1.0) : mix(c2.rgb, c3.rgb, lod - 2.0));
              float fadeH = exp(-h * uRFade) * 0.85 + 0.15 * exp(-h * 0.08);
              float fadeD = 1.0 - smoothstep(9.0, ${(STUDIO_R - 0.5).toFixed(1)}, rr);
              refl *= F * uRStr * fadeH * fadeD * (1.15 - 0.6 * roughnessFactor);
            }
            outgoingLight = outgoingLight * (1.0 - F * 0.5) + refl;
            outgoingLight *= 1.0 - groove * 0.7;
            outgoingLight += uRingCol * uRingGlow * hair;
          }
          #include <opaque_fragment>`);
    };
    floorMat.customProgramCacheKey = () => 'FAtelier.floor.v1';
    const floor = new THREE.Mesh(new THREE.CircleGeometry(STUDIO_R + 0.05, 180).rotateX(-Math.PI / 2), floorMat);
    floor.name = 'floor';
    floor.position.y = FLOOR_Y;
    floor.receiveShadow = true;
    scene.add(floor);

    // ─── cyclorama: floor cove → wall → ceiling cove (unlit, camera-relative backdrop halo) ───
    const prof = [];
    const COVE = 5.0, WALL_TOP = 11.0, TOPCOVE = 4.0;
    for (let i = 0; i <= 24; i++) { const a = (i / 24) * Math.PI / 2; prof.push(new THREE.Vector2(STUDIO_R + COVE * Math.sin(a), COVE - COVE * Math.cos(a))); }
    for (let i = 1; i <= 8; i++) prof.push(new THREE.Vector2(STUDIO_R + COVE, COVE + (WALL_TOP - COVE) * (i / 8)));
    for (let i = 1; i <= 16; i++) { const a = (i / 16) * Math.PI / 2; prof.push(new THREE.Vector2(STUDIO_R + COVE - TOPCOVE + TOPCOVE * Math.cos(a), WALL_TOP + TOPCOVE * Math.sin(a))); }
    for (let i = 1; i <= 8; i++) prof.push(new THREE.Vector2((STUDIO_R + COVE - TOPCOVE) * (1 - i / 8) + 0.01, WALL_TOP + TOPCOVE));
    const cycUniforms = {
      uCam: { value: new THREE.Vector3(6, 1.5, 6) }, uTarget: { value: new THREE.Vector3(0, 0.6, 0) },
      uBase: { value: new THREE.Color(0.02, 0.02, 0.02) }, uHalo: { value: new THREE.Color(0.1, 0.1, 0.1) }, uHaloPow: { value: 3.0 },
      uTime: { value: 0 },
    };
    const cycMat = new THREE.ShaderMaterial({
      name: 'FAtelier.Cyc',
      uniforms: cycUniforms,
      vertexShader: /* glsl */`varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`
        uniform vec3 uCam, uTarget, uBase, uHalo; uniform float uHaloPow, uTime; varying vec3 vW;
        float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
        void main(){
          float y = vW.y;
          // lower wall catches spill, ceiling falls to black
          float vert = smoothstep(-0.2, 1.6, y) * (1.0 - smoothstep(3.5, 13.0, y)) + 0.08;
          vec3 col = uBase * vert;
          // backdrop halo behind the car as seen from the camera (the photographer's background light)
          vec2 dir = normalize(uTarget.xz - uCam.xz + vec2(1e-4));
          vec2 pd = normalize(vW.xz + vec2(1e-4));
          float c = max(dot(dir, pd), 0.0);
          float halo = pow(c, uHaloPow) * exp(-pow((y - 3.2) / 3.4, 2.0)) * smoothstep(0.1, 1.8, y);
          col += uHalo * halo;
          // subtle broad secondary glow so the room never reads as a flat void
          col += uHalo * 0.18 * pow(c, 1.2) * smoothstep(0.0, 2.5, y) * (1.0 - smoothstep(4.0, 12.0, y));
          gl_FragColor = vec4(col, 1.0);
        }`,
      side: THREE.DoubleSide,
      fog: false,
    });
    const cyc = new THREE.Mesh(new THREE.LatheGeometry(prof, 160), cycMat);
    cyc.name = 'cyclorama';
    cyc.position.y = FLOOR_Y;
    cyc.userData.noAO = true;
    scene.add(cyc);

    // ─── volumetric light shaft (analytic cone march; proxy = open cylinder, back faces, no depth test) ───
    const beamR = KEY_POS.y * Math.tan(0.62) + 0.5;
    const TOP_Y = 5.7; // the top softbox: the key beam emerges from beneath its aperture
    const carBoxMin = new THREE.Vector3(1, 1, 1), carBoxMax = new THREE.Vector3(-1, -1, -1);
    const hazeUniforms = {
      uApex: { value: KEY_POS.clone() }, uAxis: { value: new THREE.Vector3().subVectors(KEY_TARGET, KEY_POS).normalize() },
      uCosO: { value: Math.cos(0.4) }, uCosI: { value: Math.cos(0.3) }, uHaze: { value: 1.0 }, uColor: { value: new THREE.Color(1, 0.96, 0.9) },
      uBoxMin: { value: carBoxMin }, uBoxMax: { value: carBoxMax }, uTime: { value: 0 }, uR: { value: beamR }, uTop: { value: TOP_Y - 0.08 },
      uKey: { value: 1.0 },
    };
    const hazeMat = new THREE.ShaderMaterial({
      name: 'FAtelier.Haze',
      uniforms: hazeUniforms,
      vertexShader: /* glsl */`varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`
        uniform vec3 uApex, uAxis, uColor, uBoxMin, uBoxMax; uniform float uCosO, uCosI, uHaze, uTime, uR, uTop, uKey;
        varying vec3 vW;
        float hash13(vec3 p3){ p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
        float vnoise(vec3 p){ vec3 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
          return mix(mix(mix(hash13(i), hash13(i+vec3(1,0,0)), f.x), mix(hash13(i+vec3(0,1,0)), hash13(i+vec3(1,1,0)), f.x), f.y),
                     mix(mix(hash13(i+vec3(0,0,1)), hash13(i+vec3(1,0,1)), f.x), mix(hash13(i+vec3(0,1,1)), hash13(i+vec3(1,1,1)), f.x), f.y), f.z); }
        // soft ellipsoid occluder fitted to the car's bounds: returns (entry t, occlusion 0..1 fading towards the rim)
        vec2 ellOcc(vec3 ro, vec3 rd, vec3 c, vec3 r){
          vec3 o = (ro - c) / r, d = rd / r; float a = dot(d, d), b = dot(o, d), cc = dot(o, o) - 1.0;
          float disc = b * b - a * cc; if (disc <= 0.0) return vec2(1e9, 0.0);
          float tE = (-b - sqrt(disc)) / a;
          float bImp = sqrt(max(cc + 1.0 - b * b / a, 0.0)); // closest approach (0 = dead centre, 1 = grazing)
          return vec2(tE, 1.0 - smoothstep(0.55, 1.0, bImp));
        }
        void main(){
          vec3 ro = cameraPosition; vec3 rd = normalize(vW - ro);
          // clip the ray to the beam's bounding cylinder (vertical, radius uR) and y ∈ [0, uTop]
          vec2 oc = ro.xz - uApex.xz; float a = dot(rd.xz, rd.xz), b = dot(oc, rd.xz), c = dot(oc, oc) - uR * uR;
          float disc = b * b - a * c; if (disc <= 0.0 || a < 1e-6) discard;
          float sq = sqrt(disc); float t0 = (-b - sq) / a, t1 = (-b + sq) / a;
          float ty0 = (0.0 - ro.y) / rd.y, ty1 = (uTop - ro.y) / rd.y;
          t0 = max(t0, min(ty0, ty1)); t1 = min(t1, max(ty0, ty1)); t0 = max(t0, 0.0);
          if (t1 <= t0) discard;
          // the car occludes what is behind it (soft-edged, so no hard silhouette appears in the haze)
          vec3 bc = (uBoxMin + uBoxMax) * 0.5, br = max((uBoxMax - uBoxMin) * vec3(0.5, 0.62, 0.52), vec3(0.01));
          vec2 occ = (uBoxMax.x > uBoxMin.x) ? ellOcc(ro, rd, bc, br) : vec2(1e9, 0.0);
          const int N = 14;
          float dt = (t1 - t0) / float(N);
          float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          float acc = 0.0;
          for (int i = 0; i < N; i++) {
            vec3 p = ro + rd * (t0 + (float(i) + jit) * dt);
            vec3 L = p - uApex; float dl = length(L); vec3 Ld = L / dl;
            float cone = smoothstep(uCosO, uCosI, dot(Ld, uAxis));
            float tS = t0 + (float(i) + jit) * dt;
            if (tS > occ.x) cone *= 1.0 - occ.y;
            // under-car shadow column (soft elliptical footprint)
            if (uBoxMax.x > uBoxMin.x) {
              vec2 q = (p.xz - bc.xz) / (br.xz * 1.05);
              float col = 1.0 - smoothstep(bc.y - 0.15, bc.y + br.y * 0.6, p.y);
              cone *= mix(1.0, mix(0.08, 1.0, smoothstep(0.75, 1.05, length(q))), col);
            }
            float n = vnoise(p * 1.35 + vec3(0.0, -uTime * 0.06, uTime * 0.035)) * 0.65 + vnoise(p * 3.7 + vec3(uTime * 0.05, 0.0, 0.0)) * 0.35;
            float dens = 0.45 + 1.1 * n * n;
            float g = 0.35; float ct = dot(Ld, -rd);
            float hg = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * ct, 1.5);
            float groundFade = smoothstep(0.0, 0.6, p.y);
            acc += cone * dens * hg * groundFade / max(dl * dl, 4.0);
          }
          vec3 col = uColor * acc * dt * uHaze * uKey * 0.9;
          gl_FragColor = vec4(col, 1.0);
        }`,
      side: THREE.BackSide, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    });
    const haze = new THREE.Mesh(new THREE.CylinderGeometry(beamR, beamR, KEY_POS.y, 48, 1, true).translate(KEY_POS.x, KEY_POS.y / 2, KEY_POS.z), hazeMat);
    haze.name = 'lightShaft';
    haze.frustumCulled = false;
    haze.renderOrder = 10;
    haze.userData.noAO = true;
    scene.add(haze);

    // ─── dust motes drifting through the beam ───
    const DUST = 1400;
    const dPos = new Float32Array(DUST * 3), dSeed = new Float32Array(DUST * 4);
    const rnd = mulberry32(99);
    for (let i = 0; i < DUST; i++) {
      const r = Math.sqrt(rnd()) * beamR * 0.8, a = rnd() * Math.PI * 2;
      dPos[i * 3] = KEY_POS.x + Math.cos(a) * r; dPos[i * 3 + 1] = rnd() * (TOP_Y - 0.3); dPos[i * 3 + 2] = KEY_POS.z + Math.sin(a) * r;
      dSeed[i * 4] = rnd(); dSeed[i * 4 + 1] = rnd(); dSeed[i * 4 + 2] = rnd(); dSeed[i * 4 + 3] = rnd();
    }
    const dGeo = new THREE.BufferGeometry();
    dGeo.setAttribute('position', new THREE.BufferAttribute(dPos, 3));
    dGeo.setAttribute('aSeed', new THREE.BufferAttribute(dSeed, 4));
    dGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, KEY_POS.y / 2, 0), KEY_POS.y);
    const dustUniforms = {
      uTime: { value: 0 }, uApex: hazeUniforms.uApex, uAxis: hazeUniforms.uAxis, uCosO: hazeUniforms.uCosO, uCosI: hazeUniforms.uCosI,
      uDust: { value: 1.0 }, uPR: { value: 1.0 }, uTop: { value: TOP_Y - 0.3 }, uKey: hazeUniforms.uKey,
    };
    const dustMat = new THREE.ShaderMaterial({
      name: 'FAtelier.Dust',
      uniforms: dustUniforms,
      vertexShader: /* glsl */`
        attribute vec4 aSeed; uniform float uTime, uPR, uTop, uCosO, uCosI, uDust, uKey; uniform vec3 uApex, uAxis; varying float vB;
        void main(){
          vec3 p = position;
          float t = uTime * (0.25 + aSeed.x * 0.35);
          p.x += sin(t * 0.7 + aSeed.y * 6.28) * 0.35 + sin(t * 1.9 + aSeed.z * 9.0) * 0.06;
          p.z += cos(t * 0.6 + aSeed.z * 6.28) * 0.35 + cos(t * 2.3 + aSeed.w * 7.0) * 0.06;
          p.y = mod(p.y - uTime * (0.015 + aSeed.w * 0.03), uTop) + 0.15;
          vec3 L = p - uApex; float dl = length(L);
          float cone = smoothstep(uCosO, uCosI, dot(L / dl, uAxis));
          float tw = 0.55 + 0.45 * sin(uTime * (1.5 + aSeed.x * 3.0) + aSeed.y * 20.0);
          vB = cone * tw * uDust * uKey * 18.0 / max(dl * dl, 4.0);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = clamp((1.2 + aSeed.z * 2.4) * uPR * 5.0 / max(-mv.z, 0.5), 1.0, 7.0 * uPR);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        varying float vB;
        void main(){ vec2 c = gl_PointCoord - 0.5; float d = dot(c, c); float a = exp(-d * 14.0);
          if (vB * a < 0.0005) discard; gl_FragColor = vec4(vec3(1.0, 0.96, 0.9) * vB * a, 1.0); }`,
      transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, fog: false,
    });
    const dust = new THREE.Points(dGeo, dustMat);
    dust.name = 'dust';
    dust.renderOrder = 11;
    dust.userData.noAO = true;
    scene.add(dust);

    // ─────────────────── lightformer environment (CubeCamera → PMREM) ───────────────────
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x000000);
    const envRoomUniforms = {
      uWall: { value: 0.02 }, uPool: { value: 0.08 }, uFloor: { value: 0.004 }, uAccent: { value: new THREE.Color(0, 0, 0) },
    };
    const envRoomMat = new THREE.ShaderMaterial({
      name: 'FAtelier.EnvRoom',
      uniforms: envRoomUniforms,
      vertexShader: /* glsl */`varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`
        uniform float uWall, uPool, uFloor; uniform vec3 uAccent; varying vec3 vW;
        void main(){
          float r = length(vW.xz);
          vec3 col;
          if (vW.y < 0.02) {
            // floor: dark epoxy with the light pool under the car
            col = vec3(uFloor + uPool * exp(-r * r / 9.0));
          } else {
            // cyc wall: soft band near the horizon (this paints the "horizon line" along the doors), black ceiling
            float y = vW.y;
            float band = smoothstep(-0.1, 1.2, y) * (1.0 - smoothstep(2.5, 9.0, y));
            col = vec3(uWall) * band + uAccent * band;
            col *= r > 1.0 ? 1.0 : 0.0;
          }
          gl_FragColor = vec4(col, 1.0);
        }`,
      side: THREE.DoubleSide,
    });
    const ENV_R = 16;
    envScene.add(new THREE.Mesh(new THREE.CircleGeometry(ENV_R, 64).rotateX(-Math.PI / 2), envRoomMat));
    envScene.add(new THREE.Mesh(new THREE.CylinderGeometry(ENV_R, ENV_R, 14, 64, 1, true).translate(0, 7, 0), envRoomMat));
    for (const L of layout) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(L.w, L.h), L.mat);
      orientPanel(m, L);
      m.matrixAutoUpdate = false;
      envScene.add(m);
    }

    let envSize = 0, cubeRT = null, cubeCam = null, envRT = null;
    // Two PMREM generators write into the SAME target (so scene.environment never changes identity):
    //   HQ  = stock 256-sample GGX prefilter for the settled environment,
    //   fast = 40-sample variant used while a mood cross-fade re-bakes every other frame (~5× cheaper).
    // Keeping both alive keeps both shader variants compiled → no hitch when a transition settles.
    let pmremHQ = null, pmremFast = null, fastReady = false;
    const FAST_SAMPLES = 40;
    const setupEnv = (size) => {
      if (size === envSize && cubeRT) return;
      envSize = size;
      if (cubeRT) cubeRT.dispose();
      if (envRT) { envRT.dispose(); envRT = null; }
      if (pmremHQ) pmremHQ.dispose();
      if (pmremFast) pmremFast.dispose();
      pmremHQ = new THREE.PMREMGenerator(renderer);
      pmremFast = new THREE.PMREMGenerator(renderer);
      fastReady = false;
      if (cubeCam) envScene.remove(cubeCam);
      cubeRT = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false, depthBuffer: true });
      cubeCam = new THREE.CubeCamera(0.05, 60, cubeRT);
      cubeCam.position.set(0, 0.72, 0);
      envScene.add(cubeCam);
    };
    const bakeEnv = (fast) => {
      if (!cubeRT) setupEnv(envSize || 256); // dropped by a context restore
      const prevRT = renderer.getRenderTarget();
      for (const m of VIS.keys()) m.uniforms.uVis.value = 1;
      cubeCam.update(renderer, envScene);
      for (const [m, v] of VIS) m.uniforms.uVis.value = v;
      if (!envRT) {
        envRT = pmremHQ.fromCubemap(cubeRT.texture);
      } else if (fast && fastReady) {
        pmremFast.fromCubemap(cubeRT.texture, envRT);
      } else {
        pmremHQ.fromCubemap(cubeRT.texture, envRT);
      }
      if (!fastReady) {
        // warm the fast generator once (allocates its ping-pong buffer + compiles its shader) during load
        try {
          const tmp = pmremFast.fromCubemap(cubeRT.texture);
          tmp.dispose();
          const m = pmremFast._ggxMaterial;
          if (m && m.defines && m.defines.GGX_SAMPLES !== undefined) { m.defines.GGX_SAMPLES = FAST_SAMPLES; m.needsUpdate = true; }
          pmremFast.fromCubemap(cubeRT.texture, envRT); // compile the fast variant now
          pmremHQ.fromCubemap(cubeRT.texture, envRT);
        } catch (e) { console.warn('[FAtelier] fast PMREM unavailable', e); }
        fastReady = true;
      }
      renderer.setRenderTarget(prevRT);
      if (scene.environment !== envRT.texture) scene.environment = envRT.texture;
    };
    let envDirty = true, frameNo = 0;

    // ─────────────────── planar reflection targets ───────────────────
    const reflCam = new THREE.PerspectiveCamera();
    const reflTex = { rt0: null, rtC: null, h: [], v: [] };
    let reflW = 0, reflH = 0;
    const mkRT = (w, h, depth) => {
      const o = { type: THREE.HalfFloatType, depthBuffer: !!depth, stencilBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
      if (depth) o.depthTexture = new THREE.DepthTexture(w, h);
      return new THREE.WebGLRenderTarget(w, h, o);
    };
    const ensureReflTargets = (w, h) => {
      w = Math.max(16, Math.round(w)); h = Math.max(16, Math.round(h));
      if (w === reflW && h === reflH && reflTex.rt0) return;
      reflW = w; reflH = h;
      const lw = (i) => Math.max(4, w >> i), lh = (i) => Math.max(4, h >> i);
      if (!reflTex.rt0) {
        reflTex.rt0 = mkRT(w, h, true);
        reflTex.rtC = mkRT(w, h, false);
        for (let i = 1; i <= 3; i++) { reflTex.h[i] = mkRT(lw(i), lh(i), false); reflTex.v[i] = mkRT(lw(i), lh(i), false); }
      } else {
        reflTex.rt0.setSize(w, h); reflTex.rtC.setSize(w, h);
        for (let i = 1; i <= 3; i++) { reflTex.h[i].setSize(lw(i), lh(i)); reflTex.v[i].setSize(lw(i), lh(i)); }
      }
      reflUniforms.tR0.value = reflTex.rtC.texture;
      reflUniforms.tR1.value = reflTex.v[1].texture; reflUniforms.tR2.value = reflTex.v[2].texture; reflUniforms.tR3.value = reflTex.v[3].texture;
      reflUniforms.uR1Size.value.set(lw(1), lh(1)); reflUniforms.uR2Size.value.set(lw(2), lh(2)); reflUniforms.uR3Size.value.set(lw(3), lh(3));
      composeMat.uniforms.tColor.value = reflTex.rt0.texture;
      composeMat.uniforms.tDepth.value = reflTex.rt0.depthTexture;
      composeMat.uniforms.uPx.value.set(1 / w, 1 / h);
    };
    const blurMat = new THREE.ShaderMaterial({
      name: 'FAtelier.ReflBlur',
      uniforms: { tSrc: { value: null }, uDir: { value: new THREE.Vector2() } },
      vertexShader: /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */`uniform sampler2D tSrc; uniform vec2 uDir; varying vec2 vUv;
        void main(){ vec4 c = texture2D(tSrc, vUv) * 0.2270270270;
          c += (texture2D(tSrc, vUv + uDir * 1.3846153846) + texture2D(tSrc, vUv - uDir * 1.3846153846)) * 0.3162162162;
          c += (texture2D(tSrc, vUv + uDir * 3.2307692308) + texture2D(tSrc, vUv - uDir * 3.2307692308)) * 0.0702702703;
          gl_FragColor = c; }`,
      depthTest: false, depthWrite: false,
    });
    // compose: colour + reflected-point height (reconstructed from the oblique reflection depth) → alpha.
    // The mirror renders at reduced resolution without MSAA (4× MSAA added ~60% to the mirror pass), so the colour is
    // anti-aliased here (FXAA, console variant, ~0.05 ms): the sharp contact level would otherwise show its staircase
    // edges magnified on the floor.
    const composeMat = new THREE.ShaderMaterial({
      name: 'FAtelier.ReflCompose',
      uniforms: { tColor: { value: null }, tDepth: { value: null }, uInv: { value: new THREE.Matrix4() }, uPx: { value: new THREE.Vector2() } },
      vertexShader: /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */`uniform sampler2D tColor, tDepth; uniform mat4 uInv; uniform vec2 uPx; varying vec2 vUv;
        vec3 tc(vec2 o){ return texture2D(tColor, vUv + o * uPx).rgb; }
        float lu(vec3 c){ float l = dot(c, vec3(0.299, 0.587, 0.114)); return l / (1.0 + l); } // HDR → 0..1 luma
        vec3 fxaa(){
          vec3 cM = tc(vec2(0.0));
          float lNW = lu(tc(vec2(-1.0, -1.0))), lNE = lu(tc(vec2(1.0, -1.0))), lSW = lu(tc(vec2(-1.0, 1.0))), lSE = lu(tc(vec2(1.0, 1.0))), lM = lu(cM);
          float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE))), lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
          vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE)); // along the local edge
          float red = max((lNW + lNE + lSW + lSE) * (0.25 / 8.0), 1.0 / 128.0);
          dir = clamp(dir / (min(abs(dir.x), abs(dir.y)) + red), -8.0, 8.0);
          vec3 a = 0.5 * (tc(dir * (1.0 / 3.0 - 0.5)) + tc(dir * (2.0 / 3.0 - 0.5)));
          vec3 b = a * 0.5 + 0.25 * (tc(dir * -0.5) + tc(dir * 0.5));
          float lB = lu(b);
          return (lB < lMin || lB > lMax) ? a : b;
        }
        void main(){ vec3 c = fxaa(); float d = texture2D(tDepth, vUv).r;
          vec4 w = uInv * vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
          float h = d >= 0.99999 ? 8.0 : clamp(w.y / w.w - ${FLOOR_Y.toFixed(3)}, 0.0, 8.0);
          gl_FragColor = vec4(c, h / 8.0); }`,
      depthTest: false, depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), blurMat);
    quad.frustumCulled = false;
    const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const blurInto = (src, dst, dx, dy) => {
      blurMat.uniforms.tSrc.value = src.texture;
      blurMat.uniforms.uDir.value.set(dx / dst.width, dy / dst.height);
      renderer.setRenderTarget(dst);
      renderer.render(quad, quadCam);
    };

    const _n = new THREE.Vector3(0, 1, 0), _rp = new THREE.Vector3(0, FLOOR_Y, 0);
    const _cam = new THREE.Vector3(), _view = new THREE.Vector3(), _look = new THREE.Vector3(), _tgt = new THREE.Vector3();
    const _rot = new THREE.Matrix4(), _plane = new THREE.Plane(), _clip = new THREE.Vector4(), _q = new THREE.Vector4();
    const _bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    const _vp = new THREE.Matrix4();
    const _db = new THREE.Vector2();

    // FMech (seats, dash, steering wheel, door trims, V12) sits inside the closed body shell, so the mirror camera under
    // the floor barely sees it — yet it is ~65 draw calls / ~200 k triangles of the reflection pass. Hide its meshes for
    // that pass only. Kept: the carbon tub (mech.carbon*, 2 calls), the cabin's outer shell that shows through the body's
    // intakes and gaps. Not the FMech group itself: that would drop its bay point lights from the light list, change the
    // lights hash and make every lit material switch programs twice a frame. With a door open the cabin is visible
    // through the opening, so it then stays in.
    let mechRoot = null;
    const mechHidden = [];
    function hideMechForReflection() {
      let o = mechRoot;
      while (o && o !== carMount) o = o.parent;
      if (!o) mechRoot = carMount.getObjectByName('FMech') || null; // first use, or the car was re-mounted
      if (!mechRoot) return;
      for (const c of mechRoot.children) if (c.name.startsWith('FMech.door') && c.quaternion.w < 0.99999) return; // door ajar (> ~0.5°)
      for (const c of mechRoot.children) {
        if (!c.isLight && c.visible && !c.name.startsWith('mech.carbon')) { c.visible = false; mechHidden.push(c); }
      }
    }

    let reflOn = true;
    function renderReflection(camera) {
      const fq = renderer.__fq || {};
      const scaleR = (fq.reflScale === undefined) ? 0.5 : fq.reflScale;
      if (!reflOn || !(scaleR > 0)) { reflUniforms.uREnabled.value = 0; return; }
      // size from the main image (FRender's adaptive scale shrinks it below the canvas), not the drawing buffer
      renderer.getSize(_db).multiplyScalar(fq.pixelRatio || renderer.getPixelRatio());
      ensureReflTargets(_db.x * scaleR, _db.y * scaleR);
      reflUniforms.uRResY.value = _db.y;

      camera.updateMatrixWorld();
      _cam.setFromMatrixPosition(camera.matrixWorld);
      _view.subVectors(_rp, _cam);
      if (_view.dot(_n) > 0) { reflUniforms.uREnabled.value = 0; return; }
      _view.reflect(_n).negate().add(_rp);
      _rot.extractRotation(camera.matrixWorld);
      _look.set(0, 0, -1).applyMatrix4(_rot).add(_cam);
      _tgt.subVectors(_rp, _look).reflect(_n).negate().add(_rp);
      reflCam.position.copy(_view);
      reflCam.up.set(0, 1, 0).applyMatrix4(_rot).reflect(_n);
      reflCam.lookAt(_tgt);
      reflCam.near = camera.near; reflCam.far = camera.far;
      reflCam.updateMatrixWorld();
      reflCam.projectionMatrix.copy(camera.projectionMatrix);
      {
        // guard band: render a slightly wider frustum so blurred / distorted lookups never clamp at the RT edge
        const pe = reflCam.projectionMatrix.elements, g = 1 / 1.12;
        pe[0] *= g; pe[4] *= g; pe[8] *= g; pe[12] *= g; pe[1] *= g; pe[5] *= g; pe[9] *= g; pe[13] *= g;
      }
      reflUniforms.uRMat.value.copy(_bias).multiply(reflCam.projectionMatrix).multiply(reflCam.matrixWorldInverse);
      // oblique near plane = floor plane (Lengyel)
      _plane.setFromNormalAndCoplanarPoint(_n, _rp).applyMatrix4(reflCam.matrixWorldInverse);
      _clip.set(_plane.normal.x, _plane.normal.y, _plane.normal.z, _plane.constant);
      const e = reflCam.projectionMatrix.elements;
      _q.x = (Math.sign(_clip.x) + e[8]) / e[0];
      _q.y = (Math.sign(_clip.y) + e[9]) / e[5];
      _q.z = -1.0;
      _q.w = (1.0 + e[10]) / e[14];
      _clip.multiplyScalar(2.0 / _clip.dot(_q));
      e[2] = _clip.x; e[6] = _clip.y; e[10] = _clip.z + 1.0 - 0.0005; e[14] = _clip.w;
      reflCam.projectionMatrixInverse.copy(reflCam.projectionMatrix).invert();
      _vp.multiplyMatrices(reflCam.projectionMatrix, reflCam.matrixWorldInverse);
      composeMat.uniforms.uInv.value.copy(_vp).invert();

      const prevRT = renderer.getRenderTarget();
      const prevShadow = renderer.shadowMap.autoUpdate;
      // reuse this frame's shadow maps; only let them build here if they don't exist yet (first frame)
      renderer.shadowMap.autoUpdate = !key.shadow.map;
      floor.visible = false; haze.visible = false; dust.visible = false;
      hideMechForReflection();
      try {
        renderer.setRenderTarget(reflTex.rt0);
        renderer.clear(true, true, false);
        renderer.render(scene, reflCam);
      } finally {
        floor.visible = true; haze.visible = hazeOn; dust.visible = dustOn;
        for (const c of mechHidden) c.visible = true;
        mechHidden.length = 0;
        renderer.shadowMap.autoUpdate = prevShadow;
      }
      // blur chain: level i = downsample(level i-1) + separable gaussian
      quad.material = composeMat;
      renderer.setRenderTarget(reflTex.rtC);
      renderer.render(quad, quadCam);
      quad.material = blurMat;
      let src = reflTex.rtC;
      for (let i = 1; i <= 3; i++) {
        blurInto(src, reflTex.h[i], 1, 0);
        blurInto(reflTex.h[i], reflTex.v[i], 0, 1);
        src = reflTex.v[i];
      }
      renderer.setRenderTarget(prevRT);
      reflUniforms.uREnabled.value = 1;
    }

    // ─────────────────── mood application ───────────────────
    let hazeOn = true, dustOn = true;
    function applyParams() {
      key.intensity = BASE.keyCd * P.key;
      key.angle = P.keyAngle;
      key.penumbra = P.keyPen;
      hazeUniforms.uCosO.value = Math.cos(P.keyAngle);
      hazeUniforms.uCosI.value = Math.cos(P.keyAngle * (1 - P.keyPen));
      hazeUniforms.uKey.value = P.key;
      matTop.uniforms.uIntensity.value = BASE.top * P.top;
      matStrip.uniforms.uIntensity.value = BASE.strip * P.strip;
      matStripLo.uniforms.uIntensity.value = BASE.stripLo * P.stripLo;
      matRim.uniforms.uIntensity.value = BASE.rim * P.rim;
      for (const r of rimSpots) r.intensity = BASE.rimRect * P.rimSpot;
      cycUniforms.uBase.value.setRGB(P.cycBase, P.cycBase, P.cycBase);
      cycUniforms.uHalo.value.setRGB(P.haloColor[0] * P.halo, P.haloColor[1] * P.halo, P.haloColor[2] * P.halo);
      cycUniforms.uHaloPow.value = P.haloPow;
      envRoomUniforms.uWall.value = P.envWall;
      envRoomUniforms.uPool.value = P.envPool;
      envRoomUniforms.uFloor.value = P.envFloor;
      envRoomUniforms.uAccent.value.setRGB(ROSSO[0] * 0.02 * P.accent, ROSSO[1] * 0.02 * P.accent, ROSSO[2] * 0.02 * P.accent);
      hazeUniforms.uHaze.value = P.haze;
      dustUniforms.uDust.value = P.dust;
      hazeOn = P.haze > 0.005; dustOn = P.dust > 0.005;
      haze.visible = hazeOn; dust.visible = dustOn;
      reflUniforms.uRingGlow.value = P.ring * 2.2;
      reflUniforms.uRingCol.value.setRGB(P.ringColor[0], P.ringColor[1], P.ringColor[2]);
      reflUniforms.uRStr.value = P.refl;
      scene.fog.density = P.fogDensity;
      envDirty = true;
    }
    applyParams();

    function setMood(name, duration) {
      if (!MOODS[name]) return moodName;
      const dur = (duration === undefined) ? 2.4 : Math.max(0, +duration || 0);
      moodName = name;
      const to = MOODS[name];
      if (dur <= 0) {
        for (const k of MOOD_KEYS) P[k] = Array.isArray(to[k]) ? to[k].slice() : to[k];
        trans = null; applyParams(); return moodName;
      }
      const from = {};
      for (const k of MOOD_KEYS) from[k] = Array.isArray(P[k]) ? P[k].slice() : P[k];
      trans = { from, to, t: 0, dur };
      return moodName;
    }

    function stepTransition(dt) {
      if (!trans) return;
      trans.t = Math.min(1, trans.t + dt / trans.dur);
      const e = easeInOut(trans.t);
      for (const k of MOOD_KEYS) {
        const a = trans.from[k], b = trans.to[k];
        if (Array.isArray(a)) { for (let i = 0; i < a.length; i++) P[k][i] = a[i] + (b[i] - a[i]) * e; }
        else P[k] = a + (b - a) * e;
      }
      applyParams();
      if (trans.t >= 1) trans = null;
    }

    // ─────────────────── light sweep ───────────────────
    let time = 0;
    function lightSweep(t0, opts = {}) {
      const dur = opts.duration || 4.6;
      sweep = { t0: (typeof t0 === 'number' && isFinite(t0)) ? t0 : time, dur, from: opts.from ?? -5.2, to: opts.to ?? 5.2 };
      return dur;
    }
    function stepSweep() {
      if (!sweep) return;
      const u = (time - sweep.t0) / sweep.dur;
      if (u < 0) { sweepGroup.visible = false; sweepRect.intensity = 0; return; }
      if (u > 1) {
        sweep = null; sweepGroup.visible = false; sweepRect.intensity = 0;
        matSweep.uniforms.uIntensity.value = 0;
        for (const r of rimSpots) { r.width = RIM_W; r.height = RIM_H; }
        reflUniforms.uRectFloor.value = RECT_FLOOR;
        applyParams();
        return;
      }
      const e = easeInOut(u);
      const z = sweep.from + (sweep.to - sweep.from) * e;
      const fade = Math.min(1, u / 0.12) * Math.min(1, (1 - u) / 0.12);
      sweepGroup.visible = true;
      sweepGroup.position.set(0, SWEEP_Y, z);
      sweepRect.position.set(0, SWEEP_Y - 0.01, z);
      sweepRect.lookAt(0, 0, z);
      sweepRect.intensity = BASE.sweepRect * fade;
      matSweep.uniforms.uIntensity.value = BASE.sweepL * fade;
      reflUniforms.uRectFloor.value = 0.0; // the wands/bar are out of frame: keep their glossy floor streaks out too
      for (const r of rimSpots) {
        const sd = r.userData.side;
        r.width = 0.34; r.height = WAND_H;
        r.position.set(sd * WAND_X, WAND_H / 2 + 0.1, z);
        r.lookAt(0, WAND_H / 2 + 0.1, z);
        r.intensity = BASE.wand * fade;
      }
    }

    // ─────────────────── per-frame update ───────────────────
    const box = new THREE.Box3();
    let boxTimer = 0;
    let lastFq = null;
    function update(dt, t, camera) {
      dt = (typeof dt === 'number' && isFinite(dt)) ? Math.min(0.1, Math.max(0, dt)) : 1 / 60;
      time = (typeof t === 'number' && isFinite(t)) ? t : time + dt;
      const fq = renderer.__fq || {};
      if (fq !== lastFq) { lastFq = fq; setupEnv(fq.envSize || 256); if (!envRT) envDirty = true; }
      if (!cubeRT) setupEnv(fq.envSize || 256);

      stepTransition(dt);
      stepSweep();

      hazeUniforms.uTime.value = time;
      dustUniforms.uTime.value = time;
      dustUniforms.uPR.value = fq.pixelRatio || renderer.getPixelRatio(); // point size in main-image pixels
      cycUniforms.uTime.value = time;

      boxTimer -= dt;
      if (boxTimer <= 0) {
        boxTimer = 0.25;
        box.makeEmpty();
        if (carMount.children.length) { carMount.updateMatrixWorld(true); box.setFromObject(carMount, false); }
        if (box.isEmpty()) { carBoxMin.set(1, 1, 1); carBoxMax.set(-1, -1, -1); }
        else { carBoxMin.copy(box.min).addScalar(0.05); carBoxMax.copy(box.max).addScalar(-0.05); }
      }

      frameNo++;
      if (envDirty || !envRT) {
        // live re-bake: during a mood cross-fade bake every other frame with a lighter GGX prefilter; the frame the
        // cross-fade settles (trans === null) always bakes at full quality.
        const fast = !!trans && !!envRT;
        if (!fast || (frameNo & 1) === 0) { bakeEnv(fast); envDirty = false; }
      }

      if (camera) {
        camera.updateMatrixWorld();
        cycUniforms.uCam.value.setFromMatrixPosition(camera.matrixWorld);
        const cy = cycUniforms.uCam.value.y;
        // overhead rigging would block a bird's-eye view: fly it out when the lens rises into the grid
        fixtures.visible = cy < 4.2;
        if (P.rimSpot > 0.001 && !sweep) placeRims(cycUniforms.uCam.value);
        renderReflection(camera);
      }
    }

    function dispose() {
      if (pmremHQ) pmremHQ.dispose(); if (pmremFast) pmremFast.dispose(); if (cubeRT) cubeRT.dispose(); if (envRT) envRT.dispose();
      if (reflTex.rt0) { reflTex.rt0.dispose(); reflTex.rtC.dispose(); for (let i = 1; i <= 3; i++) { reflTex.h[i].dispose(); reflTex.v[i].dispose(); } }
      scene.traverse(o => { if (o.geometry) o.geometry.dispose(); });
      normalTex.dispose(); roughTex.dispose();
    }

    // A restored WebGL context loses every render target. The pre-loss targets and PMREM generators are dropped, NOT
    // disposed: three.js's pre-loss dispose listeners would delete GL objects of the lost context (INVALID_OPERATION).
    // The next update re-creates them (setupEnv / ensureReflTargets) and re-bakes the environment.
    try {
      renderer.domElement.addEventListener('webglcontextrestored', () => {
        reflTex.rt0 = reflTex.rtC = null;
        for (let i = 1; i <= 3; i++) { reflTex.h[i] = reflTex.v[i] = null; }
        reflW = reflH = 0;
        cubeRT = envRT = pmremHQ = pmremFast = null; fastReady = false;
        envDirty = true;
      }, false);
    } catch (e) { }

    // bake the environment immediately so scene.environment exists before the first frame / any renderer.compile()
    try { setupEnv((renderer.__fq && renderer.__fq.envSize) || 256); bakeEnv(false); envDirty = false; lastFq = renderer.__fq || null; }
    catch (e) { console.warn('[FAtelier] initial environment bake deferred', e); envDirty = true; }

    const a = {
      scene, carMount, update, setMood, lightSweep, dispose,
      get mood() { return moodName; },
      get time() { return time; },
      get sweeping() { return !!sweep; },
      lights: { key, rimSpots, sweepRect },
      floor, cyc, envScene,
      rebakeEnvironment() { envDirty = true; },
      setReflection(on) { reflOn = !!on; if (!reflOn) reflUniforms.uREnabled.value = 0; },
      recommendedFar: 80, // the cyclorama reaches ~20 m (wall) / 15 m (ceiling): keep camera.far ≥ this
      setParam(k, v) { if (k in P) { P[k] = Array.isArray(v) ? v.slice() : v; applyParams(); } return P[k]; },
      params: P,
    };
    return a;
  }

  return { createAtelier, MOODS };
})();