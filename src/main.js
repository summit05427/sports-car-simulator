import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SPEC } from './spec.js';
import { FPhysics } from './physics.js';
import { FAudio } from './audio.js';
import { FRender } from './render.js';
import { FBody } from './car/body.js';
import { FWheels } from './car/wheels.js';
import { FMech } from './car/mech.js';
import { FAtelier } from './venues/atelier.js';
import { FPista } from './venues/pista.js';
import { FGalleria } from './venues/galleria.js';
import { FReveal } from './reveal.js';
import { FUI } from './ui/ui.js';
import DIR_CSS from './ui/director.css?inline';
import { A as iA, B as iB, isZH, applyDocumentLang } from './i18n/index.js';

// ════════════════════════════════ main.js (main) ════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════
// main.js — the integration layer of "541 P" (541 P, an original fictional concept; see NEUTRAL.md).
//
//   §0  helpers (springs, easing, temps)            §8  modes & transitions (streamline wipe, lazy scenes)
//   §1  boot (loader → renderer → car → scenes)     §9  UI actions
//   §2  car assembly & car-state → visuals          §10 Pista: lap timing, start lights, skids, reset, autopilot
//   §3  showroom engine model (Atelier/Galleria)    §11 Galleria: wing actuator, wind, viz
//   §4  Atelier: orbit, presets, flights, guida     §12 hotspots (projection + analytic occlusion)
//   §5  Svelamento (reveal) choreography            §13 photo mode (DOF, shutter)
//   §6  Pista cameras                               §14 frame loop
//   §7  input (keyboard, gamepad, touch)            §15 debug API (window.__supercar, window.__stats)
//   §16 director: chapters (skippable sequencer), cinematic camera & cuts, mode titles, invitation, seat, photo hints,
//       Pista start / lap moments, Galleria guided sweep, Verniciatura wet-paint front, sound-design layer
// Frames: car-local +X right, +Y up, −Z forward (ARCH). World: Pista heading 0 faces −Z, + = CCW.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════
(() => {
  'use strict';
  // ─────────────────────────────────────────── §0 helpers ───────────────────────────────────────────
  const DEG = Math.PI / 180;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const easeIO = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
  const damp = (a, b, k, dt) => lerp(a, b, 1 - Math.exp(-k * dt));
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  const wrapPi = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
  const toV3 = (o, out = V3()) => (Array.isArray(o) ? out.set(o[0], o[1], o[2]) : o ? out.set(num(o.x, 0), num(o.y, 0), num(o.z, 0)) : out.set(0, 0, 0));
  const warned = new Set();
  const warnOnce = (k, e) => { if (warned.has(k)) return; warned.add(k); console.warn('[main] ' + k + ':', e && (e.message || e)); };
  const call = (obj, fn, ...a) => { try { if (obj && typeof obj[fn] === 'function') return obj[fn](...a); } catch (e) { warnOnce(fn, e); } return undefined; };

  // critically damped spring (exact solution) — scalar and Vector3 (DESIGN §11.3: x'' = ω²(target − x) − 2ω x')
  function springS(s, target, omega, dt) {
    const d = s.x - target, e = Math.exp(-omega * dt), tmp = (s.v + omega * d) * dt;
    s.x = target + (d + tmp) * e; s.v = (s.v - omega * tmp) * e; return s.x;
  }
  class Spring3 {
    constructor(omega) { this.o = omega; this.x = V3(); this.v = V3(); this.ok = false; }
    snap(p) { this.x.copy(p); this.v.set(0, 0, 0); this.ok = true; return this.x; }
    step(target, dt, omega = this.o) {
      if (!this.ok) return this.snap(target);
      const e = Math.exp(-omega * dt);
      for (const k of ['x', 'y', 'z']) {
        const d = this.x[k] - target[k], v = this.v[k], tmp = (v + omega * d) * dt;
        this.x[k] = target[k] + (d + tmp) * e; this.v[k] = (v - omega * tmp) * e;
      }
      return this.x;
    }
  }

  // ─────────────────────────────────────────── §1 boot ───────────────────────────────────────────
  const app = document.getElementById('app') || document.body;
  const S = SPEC;
  const W0 = S.wheelPos;
  let booted = false;
  const pendingActions = [];
  let ui = null;
  try { ui = FUI.createUI({ chapters: 'host', onAction: (t, p) => (booted ? onAction(t, p) : pendingActions.push([t, p])) }); }
  catch (e) { console.warn('[main] UI failed', e); ui = null; }
  const UI = new Proxy({}, { get: (_, k) => (ui && typeof ui[k] === 'function' ? ui[k].bind(ui) : () => undefined) });
  UI.setLoading(0.02);
  queueMicrotask(() => { try { buildDirector(); } catch (e) { console.warn('[main] director DOM failed', e); } });

  // overlay for scene preparation / context loss (sits over the canvas, under the UI)
  const fx = document.createElement('div');
  fx.style.cssText = 'position:absolute;inset:0;z-index:2;background:#050505;opacity:0;pointer-events:none;transition:opacity .45s ease;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;color:#f1ece2;font:italic 22px "Instrument Serif",Georgia,serif;letter-spacing:.02em';
  const fxT = document.createElement('div'), fxS = document.createElement('div');
  fxS.style.cssText = 'font:500 10px "Archivo",Helvetica,Arial,sans-serif;letter-spacing:.18em;text-transform:uppercase;color:#8a8d91;font-style:normal';
  fx.append(fxT, fxS); app.appendChild(fx);
  const fxShow = (it, en, on = true) => { fxT.textContent = it || ''; fxS.textContent = en || ''; fx.style.opacity = on ? '1' : '0'; };

  // shared state
  const clock = { t: 0, last: performance.now(), frame: 0 };
  let mode = 'atelier';            // 'atelier' | 'pista' | 'galleria'
  let phase = 'loading';           // 'loading' | 'intro' | 'reveal' | 'live'
  let paused = false, menuOpen = false, hidden = false, contextLost = false;
  let driving = false;             // drive() owns the physics while it runs
  let frozen = false;              // debug: sim held after drive()/teleport() until resume() or a driving key
  let photo = false, muted = false;
  let physicsMs = 0;
  let inputIdle = 0;           // seconds since the last user input (idle-time scene building)
  const scenes = { atelier: null, pista: null, galleria: null };
  const building = {};             // mode → Promise (lazy scene creation)
  let R = null, renderer = null, A = null, rv = null;
  const adaptive = { want: true, raw: null };
  let body = null, wheels = [], mech = null, vehicle = null, audio = null;
  const carRoot = new THREE.Group(); carRoot.name = 'Car541P';
  const camera = new THREE.PerspectiveCamera(34, Math.max(1, innerWidth) / Math.max(1, innerHeight), 0.05, 120);
  camera.position.set(-5.2, 0.9, -5.6);
  const view = { target: V3(0, 0.55, 0) };
  let controls = null;

  const bootT = { t0: performance.now(), marks: [] };
  const bootMark = (k) => bootT.marks.push(k + ' ' + Math.round(performance.now() - bootT.t0));
  async function boot() {
    applyDocumentLang();
    await nextFrame();
    try { R = FRender.create({ container: app }); renderer = R.renderer; }
    catch (e) { fxShow(iA('WebGL is not available on this device', '此设备不支持 WebGL'), 'WebGL is not available'); UI.setLoading(1); console.warn('[main] renderer failed', e); return; }
    renderer.domElement.style.position = 'absolute'; renderer.domElement.style.inset = '0'; renderer.domElement.style.zIndex = '1';
    // the quality chip / menu show the level FRender actually runs (GPU class at start, then every adaptive step)
    UI.setState({ quality: R.quality }); autoQ.prev = R.quality;
    R.onQualityChange = onAutoQuality;
    // photo mode holds full resolution and then hands back the adaptive setting last asked for (debug API / tests)
    adaptive.raw = R.setAdaptive; R.setAdaptive = (on) => { adaptive.want = !!on; return adaptive.raw(on); };
    installContextLoss();
    UI.setLoading(0.08);
    await nextFrame();

    try { A = FAtelier.createAtelier({ renderer }); A.setMood('reveal', 0); scenes.atelier = A; }
    catch (e) { console.warn('[main] atelier failed', e); A = null; }
    if (!A) { fxShow('Atelier non disponibile', 'Showroom failed to load'); return; }
    UI.setLoading(0.2);
    await nextFrame();

    // ── car: body + 4 wheels + cockpit/V12 in one car-local group ──
    try { body = FBody.createBody({ renderer }); carRoot.add(body.group); if (body.contactShadow) carRoot.add(body.contactShadow); }
    catch (e) { console.warn('[main] body failed', e); body = null; }
    call(body, 'attachHeadlightSpots', true);
    try { installPaintWipe(); } catch (e) { warnOnce('paint wipe', e); }
    UI.setLoading(0.38);
    await nextFrame();
    try {
      wheels = [0, 1, 2, 3].map((i) => FWheels.createWheel({ index: i, renderer }));
      wheels.forEach((w, i) => { w.root.position.set(W0[i].x, W0[i].y, W0[i].z); carRoot.add(w.root); });
    } catch (e) { console.warn('[main] wheels failed', e); wheels = []; }
    UI.setLoading(0.52);
    await nextFrame();
    try { mech = FMech.createMech({ renderer }); carRoot.add(mech.group); call(mech, 'setDisplayPower', 0); }
    catch (e) { console.warn('[main] mech failed', e); mech = null; }
    A.carMount.add(carRoot);
    carRoot.updateMatrixWorld(true);
    UI.setLoading(0.64);
    await nextFrame();

    // ── silk cover: capture + first drape during loading (≈0.7 s pre-simulation) ──
    try { rv = FReveal.createReveal({ renderer, carGroup: carRoot, scene: A.scene }); rv.drape(); }
    catch (e) { console.warn('[main] reveal failed', e); rv = null; }
    UI.setLoading(0.82);
    await nextFrame();

    try { vehicle = FPhysics.createVehicle(S); call(vehicle, 'setDriveMode', 'SPORT'); vehicle.setHybridMode('HYBRID'); }
    catch (e) { console.warn('[main] physics failed', e); vehicle = null; }
    try { audio = FAudio.createAudio(); } catch (e) { console.warn('[main] audio failed', e); audio = null; }
    UI.setLoading(0.88);

    setupControls();
    applyCarLook();
    setIntroCamera(0);
    installInput();
    UI.setHelp(HELP);
    UI.setState({ telemetry: false }); // DESIGN §12: the telemetry strip opens with Tab; the Pista opens clean
    // FBody builds the Endurance '67 livery decals lazily: build them now (hidden) so the first toggle never stalls
    try { if (body && typeof body.setLivery === 'function') { body.setLivery(true); body.setLivery(false); } } catch (e) { warnOnce('livery prebuild', e); }
    await nextFrame();
    // compile every car + studio program before the first frame (no hitch when the intro appears)
    await compileScene(A.scene);
    // FReveal flips the silk to transparent for its fade (a different program): compile that variant now, not mid-reveal
    await compileVariant(rv && rv.material, A.scene);
    UI.setLoading(0.9); bootMark('atelier+car');
    await nextFrame();
    // the Pista is built behind the loader and drawn once off-screen (programs, textures, every shadow-caster depth
    // variant resident): no stall at the first swap or the first metres. The Galleria (≈ 2 s incl. its flow pre-solve)
    // is prepared in idle time instead — while the showroom sits still, or behind its own overlay on a first visit
    await ensureScene('pista'); UI.setLoading(0.94); bootMark('pista'); await nextFrame();
    warmRender('pista'); bootMark('pista warm'); await nextFrame();
    warmAtelier(); UI.setLoading(0.97); bootMark('atelier warm');

    booted = true;
    for (const [t, p] of pendingActions.splice(0)) onAction(t, p);
    phase = 'intro';
    bootMark('ready'); console.info('[main] boot · ' + bootT.marks.join(' · ') + ' ms');
    clock.last = performance.now();
    cancelAnimationFrame(rafId); rafId = requestAnimationFrame(loop);
    idleBuild();
  }

  // FRender draws every scene into a linear half-float target (tone mapping happens in its OutputPass), so programs are
  // compiled with that target bound — renderer.compile() against the screen would build the wrong (sRGB, tone-mapped) variants
  async function compileScene(sc, cam = camera, o) {
    try { await compileBudgeted(sc, cam, o); } catch (e) { warnOnce('compile', e); }
  }
  // A scene's programs without freezing the page:
  //  · compiled a slice per animation frame (renderer.compile of one object at a time, ≤ 4 new programs a slice, 48
  //    behind the loader): the GPU process translates and links what it is handed before the next frame can be shown —
  //    64 programs at once held the page 0.3–0.5 s with its main thread idle, 8 of the car's made a ≈ 100 ms frame. o.wrap(fn) runs a slice with the scene as it
  //    will be drawn (the car mounted in it, a wheel-blur state) and puts everything back after it, so the venue on screen
  //    never sees the borrowed state;
  //  · then only the new programs are asked about, newest first, once per frame and before the next slice (compileAsync
  //    polled every pending program every 10 ms, each unready answer a synchronous round trip to the GPU process of
  //    13–60 ms: 0.2–0.6 s freezes); a not-ready answer ends that frame's polling (links finish roughly in creation order);
  //  · a ready program also gets three's first use here (getUniforms: link / shader logs, uniform and attribute tables):
  //    Chromium / ANGLE blocks ≈ 10–100 ms per program reading those logs even once linked, so leaving it to the first draw
  //    made that draw one long task (0.45–0.7 s for the Galleria). At least one a frame, more while 10 ms last (40 at boot).
  // The first slice runs at once, and with nothing new to link the promise is already resolved. On the timeout (also a
  // hidden tab, where rAF stops) whatever is left is compiled in one go and the promise resolves.
  function compileBudgeted(sc, cam = camera, o = {}) {
    const loading = phase === 'loading', maxNew = loading ? 48 : 4, budget = loading ? 40 : 10, wrap = o.wrap || ((fn) => fn());
    const progs = renderer.info.programs, rt = R && R.composer && (R.composer.readBuffer || R.composer.renderTarget1);
    const pend = [];
    let objs = null, oi = 0;
    const slice = (rest) => {
      const n0 = progs.length, t0 = performance.now(), prev = renderer.getRenderTarget();
      try {
        wrap(() => {
          if (!objs) { objs = []; sc.traverse((x) => { if ((x.isMesh || x.isPoints || x.isLine || x.isSprite) && x.material) objs.push(x); }); }
          if (rt) renderer.setRenderTarget(rt);
          while (oi < objs.length && (rest || (progs.length - n0 < maxNew && performance.now() - t0 < budget))) renderer.compile(objs[oi++], cam, sc);
        });
      } catch (e) { warnOnce('compile', e); if (objs) oi = objs.length; }
      finally { try { renderer.setRenderTarget(prev); } catch (e) { /* ignore */ } }
      for (let i = n0; i < progs.length; i++) if (progs[i] && typeof progs[i].isReady === 'function') pend.push(progs[i]);
      return !objs || oi >= objs.length;
    };
    let compiled = slice(false);
    if (compiled && !pend.length) return Promise.resolve(); // nothing new to link
    return new Promise((res) => {
      let done = false;
      const end = () => { if (done) return; done = true; if (!compiled) compiled = slice(true); res(); };
      setTimeout(end, num(o.timeout, 4000));
      const tick = () => {
        if (done) return;
        const f0 = performance.now();
        try {
          while (pend.length) {
            const p = pend[pend.length - 1];
            if (!p.isReady()) break;
            pend.pop();
            if (p.program) p.getUniforms(); // (a released program has no GL program left)
            if (performance.now() - f0 > budget) break;
          }
        } catch (e) { pend.length = 0; } // a lost context: nothing to wait for
        if (!compiled) compiled = slice(false);
        if (compiled && !pend.length) end(); else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }
  // renderer.compile() points every material at the program for the scene it compiled, and three keeps that choice for
  // materials whose program does not follow the scene's lights / fog / environment (FBody's lamp-glow points). After the
  // car has been compiled in another venue its materials are handed back to the one it is drawn in: otherwise the next
  // frame there first-used the other venue's program before it had linked (a 0.45–0.5 s stall in the Atelier's reflection)
  function rehomeCar() {
    const home = carRoot.parent; if (!home || !renderer) return;
    let sc = home; while (sc.parent) sc = sc.parent;
    const prev = renderer.getRenderTarget(), rt = R && R.composer && (R.composer.readBuffer || R.composer.renderTarget1);
    home.remove(carRoot); // compiled as an object about to join `sc`, so its own lamps are counted once
    try { if (rt) renderer.setRenderTarget(rt); renderer.compile(carRoot, camera, sc); }
    catch (e) { warnOnce('compile home', e); }
    finally { home.add(carRoot); try { renderer.setRenderTarget(prev); } catch (e) { /* ignore */ } }
  }
  async function compileVariant(mat, sc) {
    if (!mat) return;
    try { const tr = mat.transparent; mat.transparent = !tr; mat.needsUpdate = true; await compileScene(sc); mat.transparent = tr; mat.needsUpdate = true; } catch (e) { warnOnce('compile variant', e); }
  }
  // one off-screen frame of a venue with the car in it (the loader covers the canvas)
  // the sun's shadow camera stretched over the whole circuit for one pass: every caster's depth program compiles now,
  // not when it first enters the car-following shadow frustum on track
  function widenSun(sc) {
    const sun = sc.sun, cl = sc.centerline; if (!sun || !sun.shadow || !sun.shadow.camera || !cl || !cl.length) return null;
    const c = sun.shadow.camera, keep = { l: c.left, r: c.right, t: c.top, b: c.bottom, n: c.near, f: c.far, p: sun.position.clone(), tp: sun.target.position.clone() };
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, y = 0;
    for (const q of cl) { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); z0 = Math.min(z0, q.z); z1 = Math.max(z1, q.z); y += num(q.y, 0) / cl.length; }
    const half = Math.max(x1 - x0, z1 - z0) * 0.5 + 250, dir = V3().subVectors(sun.position, sun.target.position).normalize();
    sun.target.position.set((x0 + x1) / 2, y, (z0 + z1) / 2); sun.position.copy(sun.target.position).addScaledVector(dir, half * 2.5);
    c.left = -half; c.right = half; c.top = half; c.bottom = -half; c.near = 1; c.far = half * 5; c.updateProjectionMatrix();
    sun.target.updateMatrixWorld(); sun.updateMatrixWorld(); sun.shadow.needsUpdate = true;
    return () => { c.left = keep.l; c.right = keep.r; c.top = keep.t; c.bottom = keep.b; c.near = keep.n; c.far = keep.f; c.updateProjectionMatrix(); sun.position.copy(keep.p); sun.target.position.copy(keep.tp); sun.target.updateMatrixWorld(); sun.updateMatrixWorld(); sun.shadow.needsUpdate = true; };
  }
  function warmRender(m) {
    const sc = scenes[m]; if (!sc || !R) return;
    const parent = carRoot.parent, holder = m === 'galleria' ? sc.carMount : sc.scene;
    let sunWide = null;
    const keep = { p: camera.position.clone(), q: camera.quaternion.clone(), fov: camera.fov, near: camera.near, far: camera.far };
    try {
      if (m === 'pista') {
        const st = sc.start; holder.add(carRoot); carRoot.position.set(st.position.x, st.position.y, st.position.z); carRoot.rotation.set(0, num(st.heading, 0), 0);
        sunWide = widenSun(sc);
        camera.position.set(st.position.x + 5.5 * Math.sin(num(st.heading, 0)), st.position.y + 1.7, st.position.z + 5.5 * Math.cos(num(st.heading, 0)));
        camera.near = 0.1; camera.far = num(sc.cameraFar, 16000); camera.fov = 55;
        camera.lookAt(st.position.x, st.position.y + 0.6, st.position.z);
      } else {
        holder.add(carRoot); carRoot.position.set(0, 0, 0); carRoot.rotation.set(0, 0, 0);
        const P0 = (sc.cameraPresets || {}).threeQuarter || { position: [-4.6, 1.75, -5.2], target: [0, 0.62, 0.3], fov: 38 };
        camera.position.fromArray(P0.position); camera.near = 0.05; camera.far = 220; camera.fov = P0.fov; camera.lookAt(...P0.target);
      }
      carRoot.updateMatrixWorld(true); camera.updateProjectionMatrix();
      if (sc.renderHints) applyLookFor(sc);
      R.render(sc.scene, camera, 1 / 60);
      if (sunWide) { sunWide(); sunWide = null; }
      for (const w of wheels) call(w, 'setSpeedBlur', 0.6);
      R.render(sc.scene, camera, 1 / 60);
    } catch (e) { warnOnce('warm ' + m, e); }
    finally {
      if (sunWide) sunWide();
      for (const w of wheels) call(w, 'setSpeedBlur', 0);
      if (parent) parent.add(carRoot); else holder.remove(carRoot);
      carRoot.position.set(0, 0, 0); carRoot.rotation.set(0, 0, 0); carRoot.updateMatrixWorld(true);
      camera.position.copy(keep.p); camera.quaternion.copy(keep.q); camera.fov = keep.fov; camera.near = keep.near; camera.far = keep.far; camera.updateProjectionMatrix();
      if (R) R.resetLook();
    }
  }
  // the Atelier drawn off-screen in its hardest states: silk mid-fade (transparent variant + depth pre-pass, also in the
  // planar reflection), livery decals on, studio lights; then once as the intro will show it
  function warmAtelier() {
    if (!A || !R) return;
    const m = rv && rv.material, pre = A.scene.getObjectByName('FReveal.fadePrepass'), proxy = A.scene.getObjectByName('FReveal.aoProxy');
    const keep = { tr: m && m.transparent, op: m && m.opacity, pre: pre && pre.visible, proxy: proxy && proxy.visible };
    const liv = !!(body && typeof body.setLivery === 'function');
    try {
      R.resetLook(); setIntroCamera(0);
      if (liv) body.setLivery(true);
      if (m) { m.transparent = true; m.opacity = 0.6; m.needsUpdate = true; }
      if (pre) pre.visible = true; if (proxy) proxy.visible = false;
      // metallic paints switch FBody's flake normal map on (a different paint program): draw one now
      const flakeP = S.paints.find((p) => num(p.flake, 0) > 0); if (flakeP) call(body, 'setPaint', flakeP.id, true);
      A.setMood('studio', 0); call(A, 'lightSweep', num(A.time, 0) - 2.3, { duration: 4.6 }); // the sweep bar mid-pass
      A.update(1 / 60, 0, camera); R.render(A.scene, camera, 1 / 60);
      // every Stella 67 finish (carbon twill and the metal finishes use different material features)
      for (const r of S.rims) { for (const w of wheels) call(w, 'setRimFinish', r.id); R.render(A.scene, camera, 1 / 60); }
      for (const w of wheels) call(w, 'setRimFinish', carLook.rim);
    } catch (e) { warnOnce('warm atelier', e); }
    finally {
      if (liv) body.setLivery(false);
      call(body, 'setPaint', carLook.paint, true);
      if (m) { m.transparent = keep.tr; m.opacity = keep.op; m.needsUpdate = true; }
      if (pre) pre.visible = keep.pre; if (proxy) proxy.visible = keep.proxy;
      try { call(A, 'lightSweep', num(A.time, 0) - 100, { duration: 1 }); A.setMood('reveal', 0); A.update(1 / 60, 0, camera); R.render(A.scene, camera, 1 / 60); } catch (e) { warnOnce('warm atelier 2', e); }
    }
  }
  // Galleria opens with its flow field already solved for the car's HD pose (capture + SDF + solve + derive ≈ 1.1–2 s of
  // main-thread work) and its programs / textures / Cp overlay drawn once. Done off the boot path, in short chunks while
  // the showroom sits idle (never on the animated intro screen, during the Svelamento, a chapter, a flight or a drive), or
  // behind the black "Preparazione" overlay if the Galleria is asked for first. Each chunk borrows the car in the tunnel's
  // HD pose and hands it back before the next frame, so the showroom never sees it move.
  const galPrep = { solved: false, drawn: false, running: null, t: 0, fg: false };
  // quiet = a still showroom (no reveal / chapter / flight / drive / cut, 1.2 s after the last input, before the idle
  // auto-rotate starts): a chunk's ≈ 30–60 ms then lands on a frame nobody sees move. The intro screen is not quiet: its
  // camera orbits the silk-covered car, so a 0.3–0.5 s build or compile there is a visible freeze
  const galQuiet = () => (phase === 'live' && mode === 'atelier' && at.mode === 'orbit' && !at.autorotate && at.idle < 11.5 && !rev.active && !SEQ.cur && !driving && !flight.active && !switching && cut.t < 0 && inputIdle > 1.2 &&
    clock.t - liveSince > 3 && Math.abs(vo.zoom - vo.zoomWant) < 0.004 && Math.abs(vo.x - vo.want) < 1.5 && Math.abs(vo.y - vo.wantY) < 1.5); // …and the UI / framing have settled after the reveal
  async function untilQuiet() { while (!galQuiet() && !galPrep.fg) await sleep(250); }
  function withCarInTunnel(g, fn) {
    const parent = carRoot.parent, p = carRoot.position.clone(), q = carRoot.quaternion.clone();
    try {
      g.carMount.add(carRoot); carRoot.position.set(0, 0, 0); carRoot.quaternion.identity();
      call(body, 'setWing', { deploy: gal.wing.deploy, angleDeg: gal.wing.angle }, true); call(body, 'setFrontFlaps', gal.wing.flap, true);
      carRoot.updateMatrixWorld(true);
      fn();
    } finally {
      if (parent) parent.add(carRoot); else g.carMount.remove(carRoot);
      carRoot.position.copy(p); carRoot.quaternion.copy(q);
      if (mode !== 'galleria') { call(body, 'setWing', { deploy: 0, angleDeg: 0 }, true); call(body, 'setFrontFlaps', 0, true); }
      carRoot.updateMatrixWorld(true);
    }
  }
  function prepGalleria(fg) {
    if (fg) galPrep.fg = true; // a visit is waiting behind the overlay: an idle run in progress finishes at full speed
    if (galPrep.running) return galPrep.running;
    const g = scenes.galleria; if (!g || (galPrep.solved && galPrep.drawn)) return Promise.resolve();
    galPrep.running = (async () => {
      const t0 = performance.now();
      g.setWindSpeed(gal.wind); g.setViz(gal.viz);
      const upd = () => { g.update(1 / 60, galPrep.t, { wingDeg: gal.wing.angle, mode: gal.mode, carGroup: carRoot }); galPrep.t += 1 / 60; };
      // flow updates in idle chunks of ≈ 40 ms of script (one update is 30–60 ms here; behind the overlay, 4 at a time).
      // Until the tunnel's environment is baked (PMREM, inside the first update that finds its programs linked) every
      // update runs alone
      const envBaked = () => !!(g.scene.environment && g.scene.environment.isRenderTargetTexture);
      for (let i = 0; i < 360 && !galPrep.solved;) {
        if (galPrep.fg) { if (i) await nextFrame(); } else { await untilQuiet(); await nextFrame(); if (!galQuiet() && !galPrep.fg) continue; }
        const c0 = performance.now(), n = envBaked() || galPrep.fg ? 4 : 1;
        withCarInTunnel(g, () => {
          for (let k = 0; k < n; k++) {
            upd(); i++;
            if (g.metrics && g.metrics.flowReady) { galPrep.solved = true; break; }
            if (!galPrep.fg && performance.now() - c0 > 40) break;
          }
        });
      }
      galPrep.solved = true;
      if (!galPrep.drawn) {
        // off-screen draws into the composer's linear target (never the canvas): Cp overlay, smoke, both wheel-blur states.
        // Their programs are created first with the car mounted, linked in parallel and first-used a few per frame
        // (compileBudgeted), so a draw never blocks on a link or a log read (was a 0.3–0.7 s freeze). In the showroom the
        // overlay update, each compile and each draw is its own idle slot; behind the overlay they run back to back
        const rt = R && R.composer && (R.composer.readBuffer || R.composer.renderTarget1), cam = new THREE.PerspectiveCamera(38, camera.aspect, 0.05, 220);
        cam.position.set(-4.6, 1.75, -5.2); cam.lookAt(0, 0.62, 0.3);
        const slot = async () => { if (!galPrep.fg) { await untilQuiet(); await nextFrame(); } };
        // one update with both views on: the pressure overlay's meshes are built lazily by update() and must exist when
        // the programs are compiled (they were born inside the draw, each a blocking link)
        await slot();
        withCarInTunnel(g, () => { try { g.setViz('both'); upd(); } catch (e) { warnOnce('galleria viz update', e); } finally { try { g.setViz(gal.viz); } catch (e) { /* ignore */ } } });
        for (const b of [0, 0.6]) {
          await slot();
          const wrap = (fn) => {
            withCarInTunnel(g, () => {
              try { g.setViz('both'); for (const w of wheels) call(w, 'setSpeedBlur', b); fn(); }
              finally { for (const w of wheels) call(w, 'setSpeedBlur', 0); try { g.setViz(gal.viz); } catch (e) { /* ignore */ } }
            });
            rehomeCar();
          };
          try { await compileBudgeted(g.scene, cam, { wrap, timeout: 8000 }); } catch (e) { warnOnce('galleria compile', e); }
        }
        for (const b of [0, 0.6]) {
          await slot(); if (galPrep.fg) await nextFrame();
          withCarInTunnel(g, () => {
            const prev = renderer.getRenderTarget();
            try {
              g.setViz('both');
              for (const w of wheels) call(w, 'setSpeedBlur', b);
              if (rt) renderer.setRenderTarget(rt);
              renderer.render(g.scene, cam);
            } catch (e) { warnOnce('galleria warm draw', e); }
            finally { for (const w of wheels) call(w, 'setSpeedBlur', 0); renderer.setRenderTarget(prev); try { g.setViz(gal.viz); } catch (e) { /* ignore */ } }
          });
        }
        galPrep.drawn = true;
      }
      console.info(`[main] galleria prepared (${galPrep.fg ? 'on demand' : 'idle'}) in ${(performance.now() - t0).toFixed(0)} ms`);
    })().catch((e) => warnOnce('galleria prep', e)).finally(() => { galPrep.running = null; galPrep.fg = false; });
    return galPrep.running;
  }
  function applyLookFor(sc) { const h = sc.renderHints; if (h.exposure !== undefined) R.setExposure(h.exposure); if (h.bloom) R.setBloom(h.bloom); if (h.toneMapping) R.setToneMapping(h.toneMapping); }
  function installContextLoss() {
    const cv = renderer.domElement;
    cv.addEventListener('webglcontextlost', (e) => { e.preventDefault(); contextLost = true; fxShow('Contesto grafico perso', 'Graphics context lost · recovering — reload if it does not return'); }, false);
    cv.addEventListener('webglcontextrestored', () => {
      contextLost = false; fxShow('', '', false); UI.toast(iA('Graphics restored', '图形上下文已恢复'), 'Graphics restored');
      try { A && A.rebakeEnvironment(); } catch (e) { /* ignore */ }
      UI.setState({ quality: R.quality });
      // exactly one frame loop: a loss + restore with no frame in between would otherwise leave the old one running too.
      // Before boot() has finished there is no loop yet: boot starts it (restarting here as well made two chains)
      if (booted) { cancelAnimationFrame(rafId); clock.last = performance.now(); rafId = requestAnimationFrame(loop); }
    }, false);
  }

  // ─────────────────────────────────── §2 car state → visuals ───────────────────────────────────
  const carLook = { paint: 'rosso-corsa', caliper: 'giallo', rim: 'forged-dark', doors: false, lightsMode: 0, awake: false, bay: 0, bayTarget: 0, livery: false };
  function wakeCar() { // "Accensione Luci": the 12 cells wake in firing order to low beam, palpebre draw, rings breathe
    carLook.awake = true; carLook.lightsMode = Math.max(1, carLook.lightsMode);
    call(body, 'wakeLights'); call(mech, 'setDisplayPower', 1);
    UI.setState({ lights: true });
  }
  function applyCarLook() {
    call(body, 'setPaint', carLook.paint, true);
    for (const w of wheels) { call(w, 'setCaliperColor', carLook.caliper); call(w, 'setRimFinish', carLook.rim); }
  }
  const vis = { brake: 0, glow: [0, 0, 0, 0], heat: 0, spin: [0, 0, 0, 0] };
  function setWheelsStatic(dt, omegaVis) {
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      w.root.position.set(W0[i].x, W0[i].y, W0[i].z);
      w.steer.rotation.y = damp(w.steer.rotation.y, 0, 6, dt);
      const r = i < 2 ? S.tires.front.radius : S.tires.rear.radius;
      const om = omegaVis !== undefined ? omegaVis / r : 0;
      vis.spin[i] += om * dt; w.spin.rotation.x = -vis.spin[i];
      vis.glow[i] = damp(vis.glow[i], 0, 0.6, dt); call(w, 'setBrakeGlow', vis.glow[i]);
      call(w, 'setSpeedBlur', FWheels.blurFromOmega ? FWheels.blurFromOmega(om) : 0);
    }
  }
  function applyVehicleVisuals(s, dt) {
    // chassis pose (physics output is already interpolated between its 480 Hz sub-steps)
    carRoot.position.set(s.position.x, s.position.y, s.position.z);
    carRoot.quaternion.set(s.quaternion.x, s.quaternion.y, s.quaternion.z, s.quaternion.w);
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i], ws = s.wheels[i]; if (!ws) continue;
      w.root.position.set(W0[i].x, W0[i].y + num(ws.suspensionOffset, 0), W0[i].z);
      w.steer.rotation.y = num(ws.steerAngle, 0);
      w.spin.rotation.x = -num(ws.spinAngle, 0);
      vis.spin[i] = num(ws.spinAngle, 0);
      const g = FWheels.glowFromTemp ? FWheels.glowFromTemp(ws.brakeTemp) : sstep(500, 950, ws.brakeTemp);
      vis.glow[i] = g; call(w, 'setBrakeGlow', g);
      call(w, 'setSpeedBlur', FWheels.blurFromOmega ? FWheels.blurFromOmega(ws.omega) : 0);
    }
  }
  function applyBodyState(s, dt, o = {}) {
    // physics reports the raw pedals; in reverse S drives and W brakes (physics swaps their roles), so the lamps follow W there
    const brakeIn = o.brake !== undefined ? o.brake : num(s.gear === -1 ? s.throttle : s.brake, 0);
    vis.brake = damp(vis.brake, brakeIn > 0.04 ? 1 : 0, 30, dt);
    const lm = carLook.lightsMode, awake = carLook.awake ? 1 : 0;
    call(body, 'setLights', { drl: awake, tail: awake, low: awake && lm >= 1 ? 1 : 0, high: awake && lm >= 2 ? 1 : 0, brake: vis.brake, reverse: s.gear === -1 ? 1 : 0, indicatorL: 0, indicatorR: 0 });
    const ae = o.aero || s.aero || {};
    // on track the physics already models the actuators (hydraulic wing, lagged vanes): show its value as is, no second spring
    const inst = mode === 'pista';
    call(body, 'setWing', { deploy: num(ae.deploy, 0), angleDeg: num(ae.wingDeg, 0) }, inst);
    call(body, 'setFrontFlaps', num(ae.flap, 0), inst);
    call(body, 'update', dt, clock.t);
    // cockpit
    if (mech) {
      call(mech, 'setDoors', num(body && body.doors, 0));
      call(mech, 'setSteer', num(s.steerAngleDeg, 0) * DEG * 13);
      const hot = num(s.rpm, 0) > 8000 && (s.engineRunning !== false);
      vis.heat = clamp(vis.heat + (hot ? dt / 5 : -dt / 25), 0, 1);
      call(mech, 'setEngineHeat', vis.heat);
      carLook.bay = damp(carLook.bay, carLook.bayTarget, 2.6, dt);
      call(mech, 'setBayLight', carLook.bay);
      call(mech, 'update', dt, s);
    }
  }

  // ─────────────────────────── §3 showroom engine (Atelier / Galleria, physics idle) ───────────────────────────
  // Mirrors FAudio's start/blip timings so the cluster, the UI tach and the sound agree.
  const IDLE = num(S.engine.idleRpm, 1000);
  const eng = { state: 'off', t: 0, rpm: 0, flare: null, blip: null, stopRpm: 0 };
  const ritual = { t: -1, crank: false, twitch: false };
  function startRitual() { ritual.t = 0; ritual.crank = false; ritual.twitch = false; }
  function stepRitual(dt) {
    if (ritual.t < 0) return;
    ritual.t += dt;
    if (!ritual.crank && ritual.t >= 0.42) { ritual.crank = true; call(body, 'crankLights', 0.8); }
    if (!ritual.twitch && ritual.t >= 0.6) { ritual.twitch = true; call(body, 'selfTest'); }
    if (ritual.t > 3) ritual.t = -1;
  }
  function engStart(o) {
    if (eng.state === 'running' || eng.state === 'priming' || eng.state === 'cranking') return;
    eng.state = 'priming'; eng.t = 0; eng.blip = null; eng.flare = null; startRitual();
    call(mech, 'setDisplayPower', 1); call(mech, 'selfTest');
    call(audio, 'startEngine', o);
  }
  function bayWarm(on) { carLook.bayTarget = on ? 1 : 0; UI.setState({ bayLight: !!on }); } // V12 bay LEDs warm up at the catch
  function engStop() {
    if (eng.state === 'off' || eng.state === 'stopping') return;
    bayWarm(false);
    eng.state = 'stopping'; eng.stopRpm = Math.max(eng.rpm, 300);
    call(audio, 'stopEngine');
  }
  function engBlip(peak = 8500) {
    if (eng.state !== 'running') return;
    eng.blip = { t: 0, from: Math.max(eng.rpm, IDLE), peak };
    call(audio, 'blip', peak);
  }
  function engUpdate(dt) {
    eng.t += dt;
    if (eng.state === 'priming' && eng.t >= 0.42) { eng.state = 'cranking'; eng.t = 0; }
    // the catch lands with FAudio's (its starter runs 0.62–0.90 s, randomised): followed while its starter turns, 0.75 s
    // when there is no sound engine to follow, never past 0.92 s
    const as = audio ? audio.engineState : undefined, aCrank = as === 'priming' || as === 'cranking';
    if (eng.state === 'cranking') { eng.rpm = 180 + 80 * sstep(0, 0.2, eng.t) + 10 * Math.sin(eng.t * 60); if ((eng.t >= 0.6 && as === 'running') || (eng.t >= 0.75 && !aCrank) || eng.t >= 0.92) { eng.state = 'running'; eng.t = 0; eng.flare = { t: 0, peak: 2800 + 250 * Math.random(), top: 0 }; bayWarm(true); } }
    if (eng.state === 'running') {
      let r = IDLE + 12 * Math.sin(clock.t * 3.4) + 6 * Math.sin(clock.t * 8.6 + 1.3);
      if (eng.flare) { const f = eng.flare; f.t += dt; let fr; if (f.t < 0.3) { fr = 250 + (f.peak - 250) * (1 - Math.exp(-f.t / 0.075)); f.top = fr; } else fr = IDLE + (f.top - IDLE) * Math.exp(-(f.t - 0.3) / 0.5); r = Math.max(r, fr); if (f.t > 3) eng.flare = null; }
      if (eng.blip) { const b = eng.blip; b.t += dt; const rise = 0.1 + (b.peak - IDLE) / 30000; let br; if (b.t < rise) br = b.from + (b.peak - b.from) * Math.pow(sstep(0, rise, b.t), 0.85); else br = IDLE + (b.peak - IDLE) * Math.exp(-(b.t - rise) / 0.3); r = Math.max(r, br); if (b.t > rise + 2) eng.blip = null; }
      eng.rpm = r;
    }
    if (eng.state === 'stopping') { eng.stopRpm -= (600 + 0.9 * eng.stopRpm) * dt; eng.rpm = Math.max(0, eng.stopRpm); if (eng.rpm <= 0) { eng.state = 'off'; eng.rpm = 0; } }
    if (eng.state === 'off') eng.rpm = 0;
  }
  // showroom state object handed to FMech / FUI (and a trimmed copy to FAudio, which runs its own start/blip model)
  const shState = {
    rpm: 0, gear: 0, gearLabel: 'N', speed: 0, speedKmh: 0, throttle: 0, brake: 0, steer: 0, steerAngleDeg: 0, handbrake: 0,
    engineRunning: false, cranking: false, driveMode: 'SPORT', hybridMode: 'HYBRID', transmission: 'auto', battery: 0.85, motorPowerKw: 0,
    aero: { mode: 'LD', setting: 'auto', wingDeg: 0, deploy: 0, flap: 0, downforceF: 0, downforceR: 0, drag: 0 },
    gLat: 0, gLong: 0, limiter: false, shifting: false, shiftEvent: 0, tcActive: false, absActive: false, escActive: false, launchState: 'off', time: 0,
    wheels: [0, 1, 2, 3].map(() => ({ brakeTemp: 40, tireTemp: 28, load: 0, slipRatio: 0, slipAngle: 0, skid: 0, grounded: true, surface: 'concrete', steerAngle: 0, spinAngle: 0, omega: 0, suspensionOffset: 0 })),
  };
  const audState = { rpm: 0, throttle: 0, gear: 0, speedKmh: 0, speed: 0, hybridMode: 'HYBRID', driveMode: 'SPORT', aero: { mode: 'LD' }, wheels: [] };
  function fillShowroomState(aero) {
    const v = vehicle ? vehicle.state : null;
    shState.rpm = eng.rpm; shState.engineRunning = eng.state === 'running'; shState.cranking = eng.state === 'cranking' || eng.state === 'priming';
    shState.throttle = eng.blip && eng.blip.t < 0.35 ? 1 : 0;
    if (v) { shState.driveMode = v.driveMode || shState.driveMode; shState.hybridMode = v.hybridMode; shState.transmission = v.transmission; shState.battery = v.battery; }
    shState.time = clock.t;
    const a = shState.aero; a.mode = aero ? aero.mode : 'LD'; a.wingDeg = aero ? aero.angle : 0; a.deploy = aero ? aero.deploy : 0; a.flap = aero ? aero.flap : 0;
    audState.hybridMode = shState.hybridMode; audState.driveMode = shState.driveMode; audState.aero.mode = a.mode;
    return shState;
  }

  // ─────────────────────────────────── §4 Atelier camera ───────────────────────────────────
  const PRESETS = {
    eroe: { pos: [-3.7, 0.85, -4.3], target: [0, 0.52, -0.35], fov: 38 },
    profilo: { pos: [-12.5, 0.70, 0.0], target: [0, 0.52, 0], fov: 22 },  // long lens (≈ 62 mm): DESIGN's 20°, stepped back to clear the rail and drawer
    coda: { pos: [3.4, 1.55, 4.3], target: [0, 0.70, 0.9], fov: 40 },
    muso: { pos: [0.0, 0.45, -5.4], target: [0, 0.45, -1.6], fov: 34 },
    vetrina: { pos: [2.9, 3.5, 5.9], target: [0, 0.75, 1.0], fov: 32 },  // the V12 under glass with the buttresses and the tail; far enough that the whole car fits beside the UI with little lens widening
    pianta: { pos: [-0.33, 11.2, 0.0], target: [0, 0, 0], fov: 30 },     // plan view laid out like a drawing: nose left, length across the 16:9 frame
  };
  // lit: the lens sits on (or is flying to) at.preset — the view chip lights only then; litPos = where it landed.
  // prePreset: the preset a hotspot close-up returns to. rotUI: what the Rotazione button shows (user toggle or idle turn)
  const at = { mode: 'intro', preset: 'eroe', lit: true, litPos: null, prePreset: 'eroe', rotUI: false, idle: 0, focus: null, autorotate: false, look: { yaw: 0, pitch: 0, vy: 0, vp: 0, drag: false, relT: 0 }, guidaPrevDoors: false };
  const flight = { active: false, segs: [], i: 0, t: 0, done: null };
  // car keep-out box (car-local), for the orbit guard
  const KEEP = { x: 1.32, y: 1.42, z: 2.72 };

  function setupControls() {
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true; controls.dampingFactor = 0.075;
    controls.enablePan = false; controls.rotateSpeed = 0.55; controls.zoomSpeed = 0.7;
    controls.minDistance = 3.2; controls.maxDistance = 11;
    controls.minPolarAngle = 0.03; controls.maxPolarAngle = Math.PI / 2 + 0.05;
    controls.autoRotateSpeed = 4 * 60 / 360; // 4°/s (DESIGN §11.3)
    controls.target.copy(view.target);
    controls.enabled = false;
    controls.addEventListener('start', () => { at.idle = 0; at.focus = null; if (mode === 'atelier' && at.mode === 'guida') exitGuida(); if (flight.active) cancelFlight(); });
    renderer.domElement.addEventListener('wheel', () => { at.idle = 0; if (mode === 'atelier' && at.mode === 'guida') exitGuida(); }, { passive: true });
  }
  function configureControls(ctx) {
    if (!controls) return;
    if (ctx === 'atelier') { controls.minDistance = 3.2; controls.maxDistance = 11; controls.minPolarAngle = 0.03; }
    else if (ctx === 'galleria') { controls.minDistance = 2.6; controls.maxDistance = 9.5; controls.minPolarAngle = 0.08; }
    else if (ctx === 'pista') { controls.minDistance = 2.8; controls.maxDistance = 40; controls.minPolarAngle = 0.05; }
    controls.maxPolarAngle = Math.PI / 2 + 0.05;
  }
  // keep the lens out of the car (slab exit along target→camera) and above the floor
  const _g1 = V3(), _g2 = V3(), _g3 = V3();
  function guardCamera(floorY, frameObj, box = KEEP) {
    const p = _g2.copy(camera.position), tgt = _g1.copy(controls ? controls.target : view.target);
    if (frameObj) { frameObj.worldToLocal(p); frameObj.worldToLocal(tgt); }
    if (Math.abs(p.x) < box.x && p.y < box.y && Math.abs(p.z) < box.z) {
      const dir = _g3.copy(p).sub(tgt); const len = dir.length();
      if (len > 1e-4) {
        dir.divideScalar(len);
        let tExit = Infinity;
        for (const [k, lo, hi] of [['x', -box.x, box.x], ['y', -10, box.y], ['z', -box.z, box.z]]) {
          const d = dir[k]; if (Math.abs(d) < 1e-6) continue;
          const t1 = (lo - tgt[k]) / d, t2 = (hi - tgt[k]) / d; tExit = Math.min(tExit, Math.max(t1, t2));
        }
        if (isFinite(tExit) && tExit > len) p.copy(tgt).addScaledVector(dir, tExit + 0.02);
      }
    }
    if (frameObj) frameObj.localToWorld(p);
    camera.position.copy(p);
    if (floorY !== null && floorY !== undefined && camera.position.y < floorY) camera.position.y = floorY;
  }
  function cylInterp(a, b, e, out, centre, minClear) {
    const ax = a.x - centre.x, az = a.z - centre.z, bx = b.x - centre.x, bz = b.z - centre.z;
    const ra = Math.hypot(ax, az), rb = Math.hypot(bx, bz);
    const aa = Math.atan2(az, ax), ab0 = rb < 0.02 ? aa : Math.atan2(bz, bx);
    const da = wrapPi(ab0 - aa);
    const ang = aa + da * e;
    let r = lerp(ra, rb, e); const y = lerp(a.y, b.y, e);
    if (minClear && y < 1.7) { // stay outside an ellipse around the car while low
      const c = Math.cos(ang), s = Math.sin(ang);
      const re = 1 / Math.sqrt((c * c) / (minClear.x * minClear.x) + (s * s) / (minClear.z * minClear.z));
      const k = 1 - sstep(0.9, 1.7, y);
      r = Math.max(r, lerp(r, re, k));
    }
    return out.set(centre.x + Math.cos(ang) * r, y, centre.z + Math.sin(ang) * r);
  }
  // flights: a queue of eased segments; each segment {to:{pos,target,fov,near?}, dur, path:'orbit'|'line', when?()}
  function flyTo(segs, done) {
    flight.segs = segs.map((s) => ({ ...s, from: null })); flight.i = 0; flight.t = 0; flight.active = true; flight.done = done || null;
    if (controls) controls.enabled = false;
    const last = segs[segs.length - 1]; if (last && last.to && last.to.fit) planFit(last.to);
  }
  function flightDone() { // inside a sequence the cinematic camera takes over exactly where the flight landed
    flight.active = false; const d = flight.done; flight.done = null;
    if (SEQ.cur) ccHold({ near: camera.near });
    if (d) d();
  }
  function cancelFlight() { flight.active = false; flight.segs = []; if (mode === 'atelier' && at.mode === 'flight') { at.mode = 'orbit'; syncControls(); } }
  const _fp = V3(), _ft = V3(), _fc = V3();
  function stepFlight(dt) {
    if (!flight.active) return false;
    const sg = flight.segs[flight.i];
    if (!sg) { flightDone(); return false; }
    if (!sg.from) {
      if (sg.when && !sg.when()) return true; // wait (e.g. doors opening)
      sg.from = { pos: camera.position.clone(), target: view.target.clone(), fov: camera.fov, near: camera.near };
      sg.dur = sg.dur || clamp(1.5 + 0.35 * Math.abs(wrapPi(Math.atan2(sg.to.pos.z, sg.to.pos.x) - Math.atan2(sg.from.pos.z, sg.from.pos.x))), 1.4, 2.6);
      flight.t = 0;
    }
    flight.t += dt;
    const u = clamp(flight.t / sg.dur, 0, 1), e = easeIO(u);
    if (sg.path === 'line') _fp.lerpVectors(sg.from.pos, sg.to.pos, e);
    else cylInterp(sg.from.pos, sg.to.pos, e, _fp, _fc.set(0, 0, sg.centreZ || 0), sg.clear === false ? null : { x: 1.9, z: 3.3 });
    _ft.lerpVectors(sg.from.target, sg.to.target, e);
    camera.position.copy(_fp); view.target.copy(_ft);
    camera.fov = lerp(sg.from.fov, sg.to.fov, e);
    if (sg.to.near !== undefined) camera.near = lerp(sg.from.near, sg.to.near, sstep(0, 0.4, u));
    camera.lookAt(view.target);
    if (u >= 1) { flight.i++; if (flight.i >= flight.segs.length) flightDone(); }
    return true;
  }
  const presetTo = (id) => { const p = PRESETS[id] || PRESETS.eroe; return { pos: V3(...p.pos), target: V3(...p.target), fov: p.fov, near: 0.05, fit: true }; };
  function syncControls() {
    if (!controls) return;
    // the lens comes back from a flight / snap at rest: a drag's leftover inertia (kept while the controls were off)
    // would otherwise carry the camera off the preset it just landed on
    if (controls._sphericalDelta) controls._sphericalDelta.set(0, 0, 0);
    if (controls._panOffset) controls._panOffset.set(0, 0, 0);
    controls.target.copy(view.target);
    const d = camera.position.distanceTo(controls.target), base = mode === 'galleria' ? 9.5 : mode === 'pista' ? 40 : 11;
    controls.maxDistance = Math.max(base, d + 0.02);
    controls.enabled = true; controls.update();
  }
  function setAtelierPreset(id, instant) {
    if (id === 'guida' || id === 'driver') return enterGuida();
    if (!PRESETS[id]) return;
    at.preset = id; at.lit = true; at.litPos = null; at.idle = 0; at.focus = null;
    const leaving = at.mode === 'guida';
    const to = presetTo(id);
    if (instant) { camera.position.copy(to.pos); view.target.copy(to.target); camera.fov = to.fov; camera.near = 0.05; camera.lookAt(view.target); at.mode = 'orbit'; syncControls(); planFit(to, true); return; }
    at.mode = 'flight';
    if (leaving) return exitGuida(id);
    flyTo([{ to }], () => { at.mode = 'orbit'; syncControls(); });
  }
  let introT = 0;
  const GUIDA_PITCH = 9 * DEG; // seat arrival looks down at the wheel and the yellow tach (Pista cockpit keeps DESIGN's −3°)
  const GUIDA_REST = 5 * DEG;   // …then the head comes up to the gunsight: both pontoon crests on the horizon
  const guidaRest = { pitch: GUIDA_REST };
  const guidaEye = () => { const e = mech && mech.driverEye ? mech.driverEye : toV3(S.pkg.driver.eye); return V3(e.x, e.y, e.z); };
  function enterGuida() {
    if (mode !== 'atelier' || at.mode === 'guida') return;
    if (phase === 'live') { seqGuida(); return; } // the Posto di guida chapter (skippable)
    at.idle = 0; at.focus = null; at.guidaPrevDoors = carLook.doors;
    setDoors(true);
    const eye = guidaEye();
    const outside = { pos: V3(-2.45, 1.05, 0.05), target: V3(eye.x, eye.y - 0.05, eye.z - 0.2), fov: 44, near: 0.05 };
    const seat = { pos: eye.clone(), target: V3(eye.x, eye.y - Math.tan(GUIDA_PITCH) * 4, eye.z - 4), fov: 55, near: 0.02 };
    at.mode = 'flight';
    flyTo([
      { to: outside, dur: 1.5 },
      { to: seat, dur: 1.6, path: 'line', when: () => num(body && body.doors, 1) > 0.82 },
    ], () => {
      at.mode = 'guida'; at.look.yaw = 0; at.look.pitch = 0;
      UI.setState({ camera: 'guida' });
      setTimeout(() => { if (at.mode === 'guida' && !at.guidaPrevDoors) setDoors(false); }, 700);
    });
  }
  function exitGuida(nextPreset) {
    const eye = guidaEye();
    setDoors(true);
    const out = { pos: V3(-2.45, 1.05, 0.05), target: V3(eye.x, eye.y, eye.z), fov: 44, near: 0.05 };
    const id = typeof nextPreset === 'string' && PRESETS[nextPreset] ? nextPreset : 'eroe';
    at.mode = 'flight'; at.preset = id; at.lit = true; at.litPos = null;
    flyTo([
      { to: out, dur: 1.3, path: 'line', when: () => num(body && body.doors, 1) > 0.82 },
      { to: presetTo(id), when: () => { if (!at.guidaPrevDoors) setDoors(false); return true; } },
    ], () => { at.mode = 'orbit'; syncControls(); UI.setState({ camera: id }); });
  }
  function setIntroCamera(t) {
    const a = -2.3 + t * 0.035, r = 7.6;
    camera.position.set(Math.cos(a) * r, 0.95 + 0.1 * Math.sin(t * 0.2), Math.sin(a) * r - 0.2);
    // compose the car to the right of the title card: aim a little to the camera's left of the car
    const rx = Math.sin(a), rz = -Math.cos(a); // horizontal "right" of a camera looking at the origin from angle a
    const off = innerWidth > innerHeight * 1.2 ? 1.55 : 0;
    view.target.set(-rx * off, 0.62, -0.1 - rz * off);
    camera.fov = 32; camera.near = 0.05; camera.far = Math.max(90, num(A && A.recommendedFar, 80) + 10);
    camera.lookAt(view.target);
  }
  const _lookQ = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
  function stepLook(dt) { // shared mouse look (cockpit / guida): springs back to centre after release
    const L = at.look;
    if (!L.drag && performance.now() - L.relT > 1200) { const s1 = { x: L.yaw, v: L.vy }; L.yaw = springS(s1, 0, 3.2, dt); L.vy = s1.v; const s2 = { x: L.pitch, v: L.vp }; L.pitch = springS(s2, 0, 3.2, dt); L.vp = s2.v; }
  }
  function atelierCamera(dt) {
    if (at.mode === 'hold') { camera.lookAt(view.target); return; }
    if (at.mode === 'seq') { if (flight.active) stepFlight(dt); else ccStep(fdt.w); return; }
    if (at.mode === 'specdrift') { specDriftCamera(dt); return; }
    if (at.mode === 'intro') { if (phase === 'intro') introT += dt; setIntroCamera(introT); return; } // still from the Entra click (FAudio's init runs then)
    if (at.mode === 'reveal') { revealCamera(dt); return; }
    if (flight.active) { stepFlight(dt); return; }
    if (at.mode === 'guida') {
      stepLook(dt);
      const eye = guidaEye();
      camera.position.copy(eye); camera.near = 0.02; camera.fov = damp(camera.fov, photo && camera.userData.photoFov ? camera.userData.photoFov : 55, 4, dt);
      _e.set(-guidaRest.pitch + at.look.pitch, at.look.yaw, 0); camera.quaternion.setFromEuler(_e);
      view.target.copy(eye).add(_g3.set(0, 0, -4).applyQuaternion(camera.quaternion));
      return;
    }
    // orbit
    if (!controls.enabled) syncControls();
    at.idle += dt;
    controls.autoRotate = !photo && (at.autorotate || at.idle > 12);
    if (at.lit) { if (!at.litPos) at.litPos = camera.position.clone(); else if (camera.position.distanceTo(at.litPos) > 0.12) at.lit = false; } // dragged / turned off the preset
    const dist = camera.position.distanceTo(controls.target);
    controls.maxDistance = Math.max(11, Math.min(controls.maxDistance, dist + 0.02));
    controls.maxPolarAngle = Math.PI / 2 + Math.asin(clamp((controls.target.y - 0.25) / Math.max(dist, 0.5), 0, 0.9));
    controls.update(dt);
    guardCamera(0.25, carRoot);
    view.target.copy(controls.target);
    camera.near = 0.05;
  }

  // narrow screens keep the 16:9 horizontal framing (every preset is authored at 16:9): widen the vertical FOV instead
  const REF_ASPECT = 16 / 9;
  function aspectFov(v, a = camera.aspect) {
    if (!(a > 0) || a >= REF_ASPECT * 0.98) return v;
    const h = 2 * Math.atan(Math.tan(v * DEG / 2) * REF_ASPECT), full = 2 * Math.atan(Math.tan(h / 2) / a) / DEG;
    return Math.min(Math.max(v, lerp(v, full, 0.85)), 82);
  }
  // the UI-safe fit widens the lens on top (Atelier / Galleria only): at most 70° vertical, or 75° horizontal on portrait
  const zoomCapFov = (base, a = camera.aspect) => Math.max(base, 70, 2 * Math.atan(Math.tan(37.5 * DEG) / Math.max(a, 0.2)) / DEG);
  function zoomFov(base, z, a) { return z > 1.0005 ? Math.min(zoomCapFov(base, a), 2 * Math.atan(Math.tan(base * DEG / 2) * z) / DEG) : base; }
  function fitFov(v) { const b = aspectFov(v); return mode !== 'pista' ? zoomFov(b, vo.zoom) : b; }
  function fitProjection() { camera.userData.designFov = camera.fov; camera.fov = fitFov(camera.fov); camera.updateProjectionMatrix(); }
  function restoreFov() { if (camera.userData.designFov !== undefined) { camera.fov = camera.userData.designFov; camera.userData.designFov = undefined; } }

  // UI-safe framing (Atelier / Galleria, every screen size): the car's projected bounds are fitted into the largest free
  // rectangle left by the UI (chapter rail and chip row, Configura drawer or test-bench printout, action bar, invitation,
  // top bar, mode nav). The lens widens only as far as needed (fitFov) and the projection centre shifts so the car sits in
  // the middle of that rectangle. Measured in the unzoomed design projection, so the fit never feeds back on itself.
  const vo = { x: 0, y: 0, t: 0, want: 0, wantY: 0, zoom: 1, zoomWant: 1, fitCar: true, dRef: 0, rect: null };
  const _vb = V3(), _fitCam = new THREE.PerspectiveCamera();
  const FIT_OBST = ['.fui .tb', '.fui .rail', '.fui .drawer', '.fui .acts', '.fui .nav', '.fui .gal', '.fui .ghero', '.fd-inv.on'];
  function uiObstacles(W, H) {
    const out = [], m = 10;
    for (const sel of FIT_OBST) {
      for (const el of document.querySelectorAll(sel)) {
        if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') continue;
        let shown = true;
        for (let e = el; e && e !== document.body; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity < 0.05) { shown = false; break; } }
        if (!shown) continue;
        const b = el.getBoundingClientRect();
        if (b.width > 4 && b.height > 4 && b.right > 0 && b.left < W && b.bottom > 0 && b.top < H) out.push([b.left - m, b.top - m, b.right + m, b.bottom + m]);
      }
    }
    return out;
  }
  // maximal empty rectangles: for every pair of vertical cut lines, the free vertical runs between the obstacles in that band
  function freeRects(obs, W, H) {
    const e = 8, xs = [e, W - e];
    for (const o of obs) { if (o[0] > e && o[0] < W - e) xs.push(o[0]); if (o[2] > e && o[2] < W - e) xs.push(o[2]); }
    xs.sort((a, b) => a - b);
    const out = [];
    for (let i = 0; i < xs.length; i++) {
      for (let j = i + 1; j < xs.length; j++) {
        const xa = xs[i], xb = xs[j]; if (xb - xa < 80) continue;
        const band = obs.filter((o) => o[0] < xb - 0.5 && o[2] > xa + 0.5).sort((a, b) => a[1] - b[1]);
        let y = e;
        for (const o of band) { if (o[1] - y >= 60) out.push([xa, y, xb, o[1]]); y = Math.max(y, o[3]); }
        if (H - e - y >= 60) out.push([xa, y, xb, H - e]);
      }
    }
    return out;
  }
  // projected bounds of the car's box (car-local) for a camera pose, without zoom or offset (Galleria adds ≈ 1 m of wake)
  function carBounds(cam, W, H) {
    const z1 = mode === 'galleria' ? 3.45 : 2.45;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, n = 0;
    for (let i = 0; i < 8; i++) {
      _vb.set(i & 1 ? 1.02 : -1.02, i & 2 ? 1.18 : 0.05, i & 4 ? z1 : -2.45); carRoot.localToWorld(_vb); _vb.project(cam);
      if (_vb.z > 1 || _vb.z < -1) continue; n++;
      const sx = (_vb.x * 0.5 + 0.5) * W, sy = (-_vb.y * 0.5 + 0.5) * H;
      x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
    }
    return n >= 8 ? { x0, x1, y0, y1 } : null;
  }
  function fitCamFor(pos, target, quat, designFov, W, H) {
    const c = _fitCam; c.position.copy(pos); c.up.set(0, 1, 0);
    if (quat) c.quaternion.copy(quat); else c.lookAt(target);
    c.aspect = W / H; c.near = camera.near; c.far = camera.far; c.fov = aspectFov(designFov, c.aspect); c.clearViewOffset(); c.updateProjectionMatrix(); c.updateMatrixWorld(true);
    return c;
  }
  // solve zoom + centre offset for a pose; focus (car-local) = centre that point instead (hotspot close-ups: no zoom)
  function solveFit(pos, target, quat, designFov, focus, userDist) {
    const W = innerWidth, H = innerHeight;
    const c = fitCamFor(pos, target, quat, designFov, W, H);
    const rects = freeRects(uiObstacles(W, H), W, H);
    const big = rects.reduce((best, r) => (!best || (r[2] - r[0]) * (r[3] - r[1]) > (best[2] - best[0]) * (best[3] - best[1]) ? r : best), null) || [0, 0, W, H];
    if (focus) {
      _vb.copy(focus); carRoot.localToWorld(_vb); _vb.project(c);
      const px = (_vb.x * 0.5 + 0.5) * W, py = (-_vb.y * 0.5 + 0.5) * H;
      vo.zoomWant = 1; vo.want = clamp(px - (big[0] + big[2]) / 2, -W * 0.12, W * 0.12); vo.wantY = clamp(py - (big[1] + big[3]) / 2, -H * 0.1, H * 0.1);
      return;
    }
    const b = carBounds(c, W, H); if (!b) return;
    const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
    // the rectangle that lets the car be largest (hysteresis: keep the previous one unless another is clearly better)
    let best = null, bestNeed = Infinity, prevNeed = Infinity;
    for (const r of rects) {
      const need = Math.max(bw / ((r[2] - r[0]) * 0.92), bh / ((r[3] - r[1]) * 0.92));
      if (need < bestNeed - 1e-6 || (Math.abs(need - bestNeed) < 1e-6 && best && (r[2] - r[0]) * (r[3] - r[1]) > (best[2] - best[0]) * (best[3] - best[1]))) { bestNeed = need; best = r; }
      if (vo.rect && Math.abs(r[0] - vo.rect[0]) + Math.abs(r[1] - vo.rect[1]) + Math.abs(r[2] - vo.rect[2]) + Math.abs(r[3] - vo.rect[3]) < 16) prevNeed = need;
    }
    if (!best) best = big;
    if (vo.rect && prevNeed < bestNeed * 1.08 && prevNeed < Infinity) { const pr = rects.find((r) => Math.abs(r[0] - vo.rect[0]) + Math.abs(r[1] - vo.rect[1]) + Math.abs(r[2] - vo.rect[2]) + Math.abs(r[3] - vo.rect[3]) < 16); if (pr) { best = pr; bestNeed = prevNeed; } }
    vo.rect = best;
    let need = Math.max(1, bestNeed);
    // a user who has dollied in closer than the preset wants a bigger car: keep the preset's lens, never counter-zoom
    if (vo.fitCar && userDist && vo.dRef > 0 && userDist < vo.dRef) need = Math.max(1, Math.min(need, need * userDist / vo.dRef));
    if (!vo.fitCar) need = 1;
    const base = c.fov, zf = zoomFov(base, need, c.aspect), z = Math.tan(zf * DEG / 2) / Math.tan(base * DEG / 2);
    vo.zoomWant = z;
    // zoom scales the image about the principal point; then shift so the car's centre lands on the rectangle's centre
    const cx = W / 2 + ((b.x0 + b.x1) / 2 - W / 2) / z, cy = H / 2 + ((b.y0 + b.y1) / 2 - H / 2) / z;
    const fx = (best[0] + best[2]) / 2, fy = (best[1] + best[3]) / 2;
    if (vo.fitCar) { vo.want = cx - fx; vo.wantY = cy - fy; }
    else { vo.want = clamp(cx - fx, -W * 0.12, W * 0.12); vo.wantY = clamp(cy - fy, -H * 0.1, H * 0.1); }
  }
  // plan the fit for where a preset flight will land (so the reframe rides the flight instead of following it)
  function planFit(to, snap) {
    vo.fitCar = true; vo.dRef = to.pos.distanceTo(to.target); vo.rect = null;
    if (!(mode === 'atelier' || mode === 'galleria') || phase !== 'live') return;
    try { solveFit(to.pos, to.target, null, to.fov, null, 0); } catch (e) { warnOnce('fit plan', e); }
    if (snap) { vo.x = vo.want; vo.y = vo.wantY; vo.zoom = vo.zoomWant; vo.t = 0.25; } // the live measure takes over after landing
  }
  function fitActive() {
    const cine = !!(SEQ.cur || rev.active) || at.mode === 'specdrift' || at.mode === 'seq';
    return !cine && (mode === 'atelier' || mode === 'galleria') && phase === 'live' && !photo && at.mode !== 'guida' && at.mode !== 'hold';
  }
  // Pista chase: the HUD cluster owns the bottom of the screen — lift the image (lens shift, no re-pitch) just enough
  // that the car's lowest points clear its top edge, at any aspect ratio
  const LIFT_PTS = [[-1.0, 0, 1.35], [1.0, 0, 1.35], [-0.9, 0.1, 2.4], [0.9, 0.1, 2.4]];
  function pistaLift(W, H) {
    const el = ui && ui.el && ui.el.querySelector('.clu'); if (!el || el.offsetParent === null) return 0;
    const top = el.getBoundingClientRect().top; if (!(top > H * 0.3)) return 0;
    const c = fitCamFor(camera.position, null, camera.quaternion, camera.fov, W, H);
    let bottom = -Infinity;
    for (const p of LIFT_PTS) { _vb.set(p[0], p[1], p[2]); carRoot.localToWorld(_vb); _vb.project(c); if (_vb.z < 1) bottom = Math.max(bottom, (-_vb.y * 0.5 + 0.5) * H); }
    let lift = isFinite(bottom) ? clamp(bottom + 14 - top, 0, H * 0.12) : 0;
    // the first-drive pill is an obstacle too: the lift never raises the car's roof into it
    if (lift > 0 && go.on && dir.go) {
      const g = dir.go.getBoundingClientRect(), b = carBounds(c, W, H);
      if (b && g.width > 4 && g.right > b.x0 && g.left < b.x1 && g.bottom < b.y0) lift = Math.min(lift, Math.max(0, b.y0 - g.bottom - 8));
    }
    return lift;
  }
  function updateViewOffset(dt) {
    const W = innerWidth, H = innerHeight;
    if (mode === 'pista') {
      const chase = !photo && pc.name === 'chase' && fren.t < 0;
      vo.t -= dt;
      if (chase && vo.t <= 0) { vo.t = 0.25; try { vo.wantY = pistaLift(W, H); } catch (e) { warnOnce('lift', e); vo.wantY = 0; } }
      const ty = chase ? vo.wantY : 0;
      vo.x = 0; vo.zoom = 1; vo.y = damp(vo.y, ty, 3, dt);
      if (Math.abs(vo.y) < 0.3 && ty === 0) { if (camera.view && camera.view.enabled) camera.clearViewOffset(); return; }
      camera.setViewOffset(W, H, 0, vo.y, W, H);
      return;
    }
    if (mode === 'atelier' && (phase === 'intro' || phase === 'reveal') && !photo) { introOffset(W, H, dt); return; }
    const live = fitActive();
    const on = live && (!flight.active || at.focus);
    vo.t -= dt;
    if (on && vo.t <= 0) {
      vo.t = 0.2;
      try {
        const tgt = controls && controls.enabled ? controls.target : view.target;
        solveFit(camera.position, tgt, camera.quaternion, camera.fov, at.focus && mode === 'atelier' ? at.focus : null, camera.position.distanceTo(tgt));
      } catch (e) { warnOnce('fit', e); }
    }
    const keep = on || (flight.active && live);
    const tx = keep ? vo.want : 0, ty = keep ? vo.wantY : 0, tz = keep ? vo.zoomWant : 1;
    vo.x = damp(vo.x, tx, 2.2, dt); vo.y = damp(vo.y, ty, 2.2, dt); vo.zoom = damp(vo.zoom, tz, 2.2, dt);
    if (Math.abs(vo.zoom - 1) < 5e-4 && tz === 1) vo.zoom = 1;
    if (Math.abs(vo.x) < 0.3 && Math.abs(vo.y) < 0.3 && tx === 0 && ty === 0) { if (camera.view && camera.view.enabled) camera.clearViewOffset(); return; }
    camera.setViewOffset(W, H, vo.x, vo.y, W, H);
  }
  // Phones on the intro screen: the covered car sat behind the '541 P' title (portrait) or ran into it (landscape). A lens
  // shift (no re-aim, no zoom) moves it into the free part of the frame — above the intro text block on portrait, right
  // of the text column on a landscape phone — and eases back to 0 as the intro text fades after Entra. Desktop: none.
  function introObstacles() {
    const out = [], box = ui && ui.el && ui.el.querySelector('.in .in-box'); if (!box) return out;
    const fading = +getComputedStyle(box.parentElement).opacity >= 0.05; // after Entra the text fades out over ≈ 1 s
    if (!(ui.getState && ui.getState().phase === 'intro') && !fading) return out; // …and while it fades in, it counts already
    const rg = document.createRange();
    for (const el of box.children) {
      rg.selectNodeContents(el); let b = rg.getBoundingClientRect(); // the glyphs, not the block's full width
      if (!(b.width > 2 && b.height > 2)) b = el.getBoundingClientRect();
      if (b.width > 2 && b.height > 2) out.push({ r: [b.left - 12, b.top - 12, b.right + 12, b.bottom + 12], hard: el.classList.contains('in-mark') || el.classList.contains('in-row') });
    }
    return out;
  }
  function introShift(W, H) {
    const portrait = W < H, landPh = !portrait && H <= 500;
    if (!portrait && !landPh) return [0, 0];
    const obs = introObstacles(); if (!obs.length) return [0, 0];
    const fc = fitCamFor(camera.position, null, camera.quaternion, camera.fov, W, H);
    const b = carBounds(fc, W, H); if (!b) return [0, 0];
    if (portrait) { // car and turntable ring bottom above the text block's top, car top at least 56 px down (top bar / notch)
      const top = Math.min(...obs.map((o) => o.r[1]));
      let y1 = b.y1; // the floor's turntable ring (r 3.35 m, atelier) swings below the car on a tall frame: its on-screen part counts
      for (let i = 0; i < 72; i++) {
        const a = i * Math.PI / 36; _vb.set(Math.cos(a) * 3.35, 0, Math.sin(a) * 3.35).project(fc);
        const sx = (_vb.x * 0.5 + 0.5) * W; if (_vb.z < 1 && _vb.z > -1 && sx >= 0 && sx <= W) y1 = Math.max(y1, (-_vb.y * 0.5 + 0.5) * H);
      }
      return [0, clamp(y1 - top, 0, Math.min(H * 0.3, Math.max(0, b.y0 - 56)))];
    }
    // landscape phone: the smallest shift to the right that clears the title and the Entra row (and, if it can, the
    // tagline lines), without pushing the car off the right edge
    let best = 0, bestCost = Infinity;
    for (let dx = 0; dx <= W * 0.22; dx += 4) {
      let cost = Math.max(0, b.x1 + dx - (W - 6)) * (b.y1 - b.y0) * 2;
      for (const o of obs) { const ix = Math.min(b.x1 + dx, o.r[2]) - Math.max(b.x0 + dx, o.r[0]), iy = Math.min(b.y1, o.r[3]) - Math.max(b.y0, o.r[1]); if (ix > 0 && iy > 0) cost += ix * iy * (o.hard ? 20 : 1); }
      if (cost < bestCost - 1) { bestCost = cost; best = dx; }
      if (cost === 0) break;
    }
    return [-best, 0];
  }
  function introOffset(W, H, dt) {
    vo.t -= dt;
    if (vo.t <= 0) {
      vo.t = 0.2;
      try { const w = introShift(W, H); vo.want = w[0]; vo.wantY = w[1]; } catch (e) { warnOnce('intro fit', e); vo.want = vo.wantY = 0; }
      if (!vo.introSnap && phase === 'intro' && (vo.want || vo.wantY)) { vo.introSnap = true; vo.x = vo.want; vo.y = vo.wantY; } // the loader hands over to a framed intro
    }
    vo.zoom = vo.zoomWant = 1;
    vo.x = damp(vo.x, vo.want, 2.2, dt); vo.y = damp(vo.y, vo.wantY, 2.2, dt);
    if (Math.abs(vo.x) < 0.3 && Math.abs(vo.y) < 0.3 && vo.want === 0 && vo.wantY === 0) { vo.x = vo.y = 0; if (camera.view && camera.view.enabled) camera.clearViewOffset(); return; }
    camera.setViewOffset(W, H, vo.x, vo.y, W, H);
  }
  function resetFit() { vo.x = vo.y = vo.want = vo.wantY = 0; vo.zoom = vo.zoomWant = 1; vo.rect = null; vo.t = 0; if (camera.view && camera.view.enabled) camera.clearViewOffset(); }
  window.addEventListener('resize', () => { vo.t = 0; vo.rect = null; });

  // ─────────────────────────────────── §5 Svelamento (reveal) ───────────────────────────────────
  const rev = { active: false, t: 0, fired: {}, resolve: [], spring: new Spring3(2.2), tspring: new Spring3(2.2), fov: { x: 34, v: 0 } };
  const REVEAL_START = { pos: V3(-4.9, 0.78, -5.75), target: V3(0, 0.5, -0.3), fov: 34 };
  function playReveal() {
    return new Promise((res) => {
      if (!A) return res(false);
      rev.resolve.push(res);
      if (rev.active) return;
      if (mode !== 'atelier') { res(false); rev.resolve.pop(); return; }
      if (SEQ.cur) seqEnd(true);
      cancelCut();
      hideInvite();
      cancelFlight();
      if (rv && rv.state !== 'draped' && rv.state !== 'draping') { try { rv.drape(); } catch (e) { warnOnce('drape', e); } }
      setDoors(false);
      carLook.awake = false;
      A.setMood('reveal', 0);
      UI.cinematic(true);
      UI.setHotspots([]);
      caption({ n: '01', kick: iA('Chapter', '章节'), en: 'The reveal', zh: '揭幕', line: 'Under the silk, the spirit of the 1960s endurance prototypes.', zhLine: '丝布之下，是 1960 年代耐力原型车的灵魂。' });
      on(dir.skip, true); on(dir.prog, true);
      phase = 'reveal'; rev.active = true; rev.t = 0; rev.fired = {};
      const fromIntro = at.mode === 'intro';
      at.mode = 'reveal';
      if (!fromIntro) { camera.position.copy(REVEAL_START.pos); view.target.copy(REVEAL_START.target); camera.fov = REVEAL_START.fov; }
      camera.near = 0.05;
      rev.spring.snap(camera.position); rev.tspring.snap(view.target); rev.fov = { x: camera.fov, v: 0 };
      if (controls) controls.enabled = false;
    });
  }
  function revealStep(dt) {
    if (!rev.active) return;
    rev.t += dt;
    const T = rev.t, F = rev.fired;
    const fire = (k, at0, fn) => { if (!F[k] && T >= at0) { F[k] = true; try { fn(); } catch (e) { warnOnce('reveal ' + k, e); } } };
    if (dir.prog) dir.prog.firstChild.style.transform = `scaleX(${clamp(T / 8.6, 0, 1).toFixed(4)})`;
    fire('pull', 0.0, () => { if (rv) rv.pull(null, { duration: 4.6 }); sfxSilk(4.6); });
    fire('cap', 4.3, () => caption(null));
    fire('sweep', 1.2, () => A.lightSweep(A.time, { duration: 4.6 }));
    fire('mood', 3.0, () => A.setMood((ui && ui.getState && ui.getState().mood) === 'noir' ? 'noir' : 'studio', 2.4)); // a Noir choice survives a replay
    fire('wake', 3.2, () => wakeCar());
    fire('title', 4.8, () => UI.revealTitle({ hold: 3300 }));
    fire('ui', 8.6, () => finishReveal());
  }
  const REVEAL_HERO = { pos: [-4.55, 1.02, -5.35], target: [0.1, 0.18, -0.25], fov: 38 }; // Eroe line, wider, car high in frame for the title
  function revealCamera(dt) {
    const T = rev.t;
    if (T < 2.0) { // ease from wherever the intro left the lens onto the low front 3/4, 7.5 m out, with a slow push-in
      _fp.copy(REVEAL_START.pos).multiplyScalar(1 - 0.03 * (T / 2.0)); _fp.y = REVEAL_START.pos.y;
      rev.spring.step(_fp, dt, 2.6); rev.tspring.step(REVEAL_START.target, dt, 2.6); springS(rev.fov, REVEAL_START.fov, 2.6, dt);
    } else {
      const to = T < 7.9 ? REVEAL_HERO : PRESETS.eroe;
      rev.spring.step(_fp.set(...to.pos), dt); rev.tspring.step(_ft.set(...to.target), dt);
      springS(rev.fov, to.fov, 2.2, dt);
    }
    camera.position.copy(rev.spring.x); view.target.copy(rev.tspring.x); camera.fov = rev.fov.x; camera.lookAt(view.target);
  }
  let liveSince = 0;
  function finishReveal(instant) {
    rev.active = false; phase = 'live'; liveSince = clock.t;
    caption(null); on(dir.skip, false); on(dir.prog, false);
    if (instant) sfxStopSilk();
    setTimeout(showInvite, instant ? 900 : 1600); // first run: invite the Accensione
    if (instant) {
      if (rv) { try { rv.setVisible(false); rv.active = false; rv.state = 'done'; } catch (e) { /* ignore */ } }
      A.setMood(ui && ui.getState ? (ui.getState().mood || 'studio') : 'studio', 0);
      wakeCar();
    }
    UI.cinematic(false);
    at.mode = 'orbit'; at.preset = 'eroe'; at.lit = true; at.litPos = null; at.idle = 0;
    railClear();
    if (instant) setAtelierPreset('eroe', true); else { syncControls(); vo.fitCar = true; vo.dRef = camera.position.distanceTo(view.target); vo.rect = null; vo.t = 0; }
    UI.setState({ camera: 'eroe' });
    for (const r of rev.resolve.splice(0)) r(true);
  }

  // ─────────────────────────────────── §6 Pista cameras ───────────────────────────────────
  const CHASE = { dist: 6.3, height: 1.68, look: 0.9, lookY: 0.62 }; // DESIGN §11.3: 5.6 / 1.75 / 0.9 / 0.6 — pulled back 0.7 m for the 4.78 m car
  const PCAMS = ['chase', 'cockpit', 'hood', 'bumper', 'wheel', 'tv', 'orbit', 'free'];
  const pc = {
    name: 'chase', snap: true, pos: new Spring3(9), look: new Spring3(12), yaw: { x: 0, v: 0 }, fov: 55, shake: 0, roll: 0,
    tvIdx: -1, tvAim: new Spring3(7), tvFov: 20, lastDist: 0, orbitA: 0, head: { x: 0, y: 0, vx: 0, vy: 0 }, freeLast: V3(), freeInit: false, expK: 1,
  };
  const _sa = V3(), _sq = new THREE.Quaternion();
  const _hl2 = V3();
  const _cp = V3(), _cf = V3(), _cr = V3(), _cu = V3(), _ct = V3(), _cq = new THREE.Quaternion();
  function carFrame() { // forward (−Z), right (+X), up (+Y) of the car in world
    _cq.copy(carRoot.quaternion);
    _cf.set(0, 0, -1).applyQuaternion(_cq); _cr.set(1, 0, 0).applyQuaternion(_cq); _cu.set(0, 1, 0).applyQuaternion(_cq);
  }
  function setPistaCamera(name) {
    if (name === 'next') name = PCAMS[(PCAMS.indexOf(pc.name) + 1) % PCAMS.length];
    if (!PCAMS.includes(name)) return pc.name;
    pc.name = name; pc.snap = true; pc.tvIdx = -1; pc.freeInit = false; pb.k = -1; // the first frame of the new lens gets its own bloom
    at.look.yaw = 0; at.look.pitch = 0;
    if (controls) controls.enabled = name === 'free';
    UI.setState({ camera: name });
    return name;
  }
  // line of sight from a trackside lens to the car: the roof (y + 0.9) and the sill line (y + 0.35). Returns how many of
  // the two lines are blocked (0 = clear). Terrain (incl. the bridge deck) is sampled every 0.45 m over the last 24 m (a
  // 1.1 m parapet beside the car slipped between evenly spaced samples on a 160 m TV sightline), coarser beyond; barriers
  // are an exact segment test (FPista's segmentWall: a thin rail cannot fall between samples)
  const _losU = [];
  function losBlocked(from, carPos) {
    const P = scenes.pista; if (!P) return 0;
    const L = Math.max(1, Math.hypot(carPos.x - from.x, carPos.y - from.y, carPos.z - from.z));
    _losU.length = 0;
    for (let d = 0.6; d < Math.min(24, L - 1); d += 0.45) _losU.push(1 - d / L);
    for (let k = 1; k < 30; k++) { const u = k / 30; if ((1 - u) * L > 24) _losU.push(u); }
    let n = 0;
    try {
      const seg = P.core.segmentWall;
      for (const hy of [0.9, 0.35]) {
        const tx = carPos.x, ty = carPos.y + hy, tz = carPos.z;
        let bl = !!seg && seg(from.x, from.y, from.z, tx, ty, tz) >= 0;
        for (let i = 0; i < _losU.length && !bl; i++) {
          const u = _losU[i], x = from.x + (tx - from.x) * u, y = from.y + (ty - from.y) * u, z = from.z + (tz - from.z) * u;
          const g = P.core.ground(x, y + 0.2, z);
          if (g && isFinite(g.y) && y < g.y + 0.15) bl = true;
        }
        if (bl) n++;
      }
    } catch (e) { return 0; }
    return n;
  }
  const losClear = (from, carPos) => losBlocked(from, carPos) === 0;
  // the TV lens clears its own housing: 1.1 m out from the rail toward the car, 0.25 m up (sightlines are tested from here)
  function tvLens(c, cp, out) {
    const dx = cp.x - c.position.x, dz = cp.z - c.position.z, hl = Math.hypot(dx, dz) || 1, k = Math.min(1.1, hl * 0.2) / hl;
    return out.set(c.position.x + dx * k, c.position.y + 0.25, c.position.z + dz * k);
  }
  // keep a lens above the terrain and out of the barriers; with `from` (the car) it is also pulled back in front of any
  // barrier between the car and the lens (a chase / drone lens swung behind a rail would film the rail)
  function terrainClamp(p, clearance, from) {
    const P = scenes.pista; if (!P) return;
    try {
      const g = P.core.ground(p.x, p.y + 2.5, p.z);
      if (g && isFinite(g.y) && p.y < g.y + clearance) p.y = g.y + clearance;
      const w = P.core.wall(p.x, p.y, p.z, 0.35);
      if (w && isFinite(w.depth)) { p.x += w.nx * w.depth; p.z += w.nz * w.depth; }
      if (from && P.core.segmentWall) {
        const ay = from.y + 0.8, t = P.core.segmentWall(from.x, ay, from.z, p.x, p.y, p.z);
        if (t >= 0) {
          const len = Math.hypot(p.x - from.x, p.y - ay, p.z - from.z) || 1, k = Math.max(0, t - 0.4 / len);
          p.set(from.x + (p.x - from.x) * k, ay + (p.y - ay) * k, from.z + (p.z - from.z) * k);
        }
      }
    } catch (e) { /* ignore */ }
  }
  function pistaCamera(dt, s, dtSim = dt) {
    const P = scenes.pista;
    const snapped = pc.snap; // a cut / teleport / new lens this frame (the TV branch may pick a new lens below)
    carFrame();
    const cp = carRoot.position;
    const kmh = Math.abs(num(s.speedKmh, 0));
    const name = photo ? 'free' : pc.name;
    let near = 0.1, fov = 55, tvExp = 1;
    // shake: speed rumble, kerbs, wall hits (DESIGN: no handheld shake otherwise)
    let kerb = 0; for (const w of s.wheels) if (w.grounded && w.surface === 'kerb') kerb += 0.25;
    pc.shake = Math.max(pc.shake * Math.exp(-5 * dt), clamp(num(s.wallHit, 0), 0, 1));
    const shakeA = 0.0025 * Math.pow(kmh / 250, 2) + 0.006 * kerb * clamp(kmh / 80, 0, 1) + 0.05 * pc.shake;
    const tt = clock.t;
    const shx = shakeA * (Math.sin(tt * 37.1) * 0.6 + Math.sin(tt * 71.3 + 1.1) * 0.4), shy = shakeA * (Math.sin(tt * 43.7 + 0.4) * 0.6 + Math.sin(tt * 89.9) * 0.4);
    if (name === 'chase') {
      // chase yaw lags the car heading (and follows the velocity vector in slides) → the car turns in before the camera
      let hd = num(s.heading, 0);
      const vx = s.velocity.x, vz = s.velocity.z, sp = Math.hypot(vx, vz);
      if (sp > 4 && s.gear !== -1) { const vh = Math.atan2(-vx, -vz); hd = hd + wrapPi(vh - hd) * 0.45; }
      if (pc.snap) { pc.yaw = { x: hd, v: 0 }; }
      else { const s1 = { x: 0, v: pc.yaw.v }; const d = wrapPi(hd - pc.yaw.x); springS(s1, d, 5.5, dt); pc.yaw.x = wrapPi(pc.yaw.x + s1.x); pc.yaw.v = s1.v; }
      // offsets are sprung in the car's moving frame (no 2v/ω trailing lag at speed); longitudinal g breathes the distance
      const k300 = clamp(kmh / 300, 0, 1);
      const dist = CHASE.dist + k300 * 0.8 + clamp(num(s.gLong, 0), -1.6, 1.6) * 0.22, h = CHASE.height - k300 * 0.18;
      const bx = Math.sin(pc.yaw.x), bz = Math.cos(pc.yaw.x); // behind = +Z rotated by the chase yaw
      _cp.set(bx * dist, h, bz * dist);
      if (pc.snap) pc.pos.snap(_cp); else pc.pos.step(_cp, dt, 9);
      // look ahead of the car at y 0.6, leaning into the corner with the yaw rate
      const lead = clamp(num(s.yawRate, 0) * clamp(kmh / 3.6, 0, 60) * 0.045, -2.2, 2.2);
      _ct.set(0, 0, 0).addScaledVector(_cf, CHASE.look + kmh * 0.004).addScaledVector(_cr, -lead); _ct.y = CHASE.lookY;
      if (pc.snap) pc.look.snap(_ct); else pc.look.step(_ct, dt, 12);
      camera.position.copy(cp).add(pc.pos.x);
      terrainClamp(camera.position, 0.55, cp);
      camera.position.x += shx * _cr.x; camera.position.z += shx * _cr.z; camera.position.y += shy;
      camera.up.set(0, 1, 0); camera.lookAt(_ct.copy(cp).add(pc.look.x));
      pc.roll = damp(pc.roll, clamp(-num(s.gLat, 0) * 0.9, -1.5, 1.5) * DEG, 4, dt);
      camera.rotateZ(pc.roll);
      // speed widens the lens; longitudinal g kicks it (and every upshift punches it) like a camera car on a bungee
      pc.kick = damp(num(pc.kick, 0), clamp(num(s.gLong, 0), 0, 1.4) * 3.4, 3.2, dt);
      if (s.shiftEvent === 1 && kmh > 30) pc.punch = 1.3;
      pc.punch = num(pc.punch, 0) * Math.exp(-dt * 5.5);
      fov = 55 + 8 * Math.pow(clamp(kmh / 300, 0, 1), 1.4) + pc.kick + pc.punch;
      near = 0.1;
    } else if (name === 'cockpit' || name === 'hood' || name === 'bumper' || name === 'wheel') {
      stepLook(dt);
      let local, pitch = -3 * DEG, yaw = 0, look = null;
      if (name === 'cockpit') {
        const e = guidaEye();
        // head: lags lateral & longitudinal g (≤ 1.5 cm), tilt 0.8°/g lat, pitch 0.5°/g long
        const hx = { x: pc.head.x, v: pc.head.vx }; springS(hx, clamp(-num(s.gLat, 0) * 0.008, -0.02, 0.02), 7, dt); pc.head.x = hx.x; pc.head.vx = hx.v;
        const hy = { x: pc.head.y, v: pc.head.vy }; springS(hy, clamp(num(s.gLong, 0) * 0.01, -0.02, 0.02), 7, dt); pc.head.y = hy.x; pc.head.vy = hy.v;
        const vib = 0.0004 * clamp(num(s.rpm, 0) / 9000, 0, 1) * Math.sin(tt * num(s.rpm, 1000) / 60 * 2 * Math.PI * 0.5);
        local = _g3.set(e.x + pc.head.x, e.y + vib + 0.004 * kerb * Math.sin(tt * 60), e.z + pc.head.y);
        yaw = at.look.yaw; pitch += at.look.pitch - num(s.gLong, 0) * 0.5 * DEG;
        pc.roll = damp(pc.roll, num(s.gLat, 0) * 0.8 * DEG, 5, dt);
        near = 0.02; fov = 50;
      } else if (name === 'hood') { const m = (body && body.anchors && body.anchors.cameraMounts && body.anchors.cameraMounts.hood) || { x: 0, y: 0.83, z: -1.10 }; local = _g3.set(m.x, m.y + 0.02, m.z); near = 0.05; fov = 58; pc.roll = 0; yaw = at.look.yaw; pitch += at.look.pitch; }
      else if (name === 'bumper') { const m = (body && body.anchors && body.anchors.cameraMounts && body.anchors.cameraMounts.bumper) || { x: 0, y: 0.28, z: -2.45 }; local = _g3.set(m.x, m.y, m.z - 0.02); near = 0.05; fov = 64; pc.roll = 0; pitch = -1 * DEG; yaw = at.look.yaw; }
      else { local = _g3.set(1.22, 0.36, -0.28); look = _hl2.set(W0[1].x, W0[1].y, W0[1].z + 0.05); near = 0.05; fov = 50; pc.roll = 0; }
      _cp.copy(local).applyMatrix4(carRoot.matrixWorld);
      camera.position.copy(_cp);
      if (look) { camera.up.copy(_cu); camera.lookAt(look.applyMatrix4(carRoot.matrixWorld)); camera.up.set(0, 1, 0); }
      else { _e.set(pitch, yaw, pc.roll, 'YXZ'); _lookQ.setFromEuler(_e); camera.quaternion.copy(carRoot.quaternion).multiply(_lookQ); }
      if (name !== 'cockpit') { camera.position.x += shx * 0.5; camera.position.y += shy * 0.5; }
    } else if (name === 'tv' && P && P.cameras && P.cameras.length) {
      // nearest trackside camera that has the car within range and a clear line of sight (terrain, bridge deck,
      // barriers); sticky until the car leaves it or the view stays blocked for 0.4 s
      const C = P.cameras;
      const dTo = (c) => Math.hypot(c.position.x - cp.x, c.position.y - cp.y, c.position.z - cp.z);
      // a long lens aimed into the low sun veils the whole frame: angle (deg) between the lens → car line and the sun
      const sd = P.U && P.U.uSunDir && P.U.uSunDir.value;
      const sunAng = (c) => (sd ? Math.acos(clamp(_sa.subVectors(cp, c.position).normalize().dot(sd), -1, 1)) / DEG : 180);
      let cur = C[pc.tvIdx];
      pc.tvCheck = pc.snap ? 0 : (pc.tvCheck || 0) - dt; // a teleport / reset re-checks the sightline at once
      if (cur && pc.tvCheck <= 0) {
        pc.tvCheck = 0.2; pc.tvSun = sunAng(cur) < 28; // 28° < 35°: hysteresis
        // both sightlines blocked (a wall of grass or a barrier over the whole car): cut now. One line (a rail over the
        // sills): tolerated for 0.4 s so a lens does not flicker at the edge of a parapet
        const nb = losBlocked(tvLens(cur, cp, _g3), cp);
        pc.tvBlocked = nb === 0 ? 0 : nb === 2 ? 1e9 : (pc.tvBlocked || 0) + 0.2;
      }
      const bad = !cur || dTo(cur) > (cur.lookAtCarWithin || 150) * 1.05 || dTo(cur) < 9 || (pc.tvBlocked || 0) > 0.4 || pc.tvSun;
      if (bad) {
        let best = -1, bd = Infinity;
        for (let i = 0; i < C.length; i++) {
          const d = dTo(C[i]), r = C[i].lookAtCarWithin || 150;
          // into the sun: worse than too close, better than out of range or a blocked view
          const score = d + (d <= r ? 0 : 1e5) + (d < 16 ? 5e4 : 0) + (sunAng(C[i]) < 35 ? 6e4 : 0) + (C[i].position.y < cp.y - 3 ? 3e4 : 0) + [0, 1.5e5, 2.5e5][losBlocked(tvLens(C[i], cp, _g3), cp)]; // a lens far below the car (under the bridge deck) only as a last resort; one blocked line beats two
          if (score < bd) { bd = score; best = i; }
        }
        if (best !== pc.tvIdx) { pc.tvIdx = best; pc.snap = true; pb.k = -1; } // the cut lands with this lens's bloom, not the last one's
        pc.tvBlocked = 0; pc.tvCheck = 0.2; pc.tvSun = false;
        cur = C[pc.tvIdx];
      }
      tvExp = sstep(15, 35, sunAng(cur)); // a lens left facing the sun (no other choice) is stopped down
      tvLens(cur, cp, camera.position);
      // operator framing: a slight lead in the direction of travel, sprung relative to the car (no trailing lag)
      _ct.set(s.velocity.x * 0.035, 0.55, s.velocity.z * 0.035);
      if (pc.snap) pc.tvAim.snap(_ct); else pc.tvAim.step(_ct, dt, 5);
      camera.up.set(0, 1, 0); camera.lookAt(_ct.copy(cp).add(pc.tvAim.x));
      const d = camera.position.distanceTo(cp);
      const want = clamp(2 * Math.atan(3.4 / (2 * Math.max(d, 1))) / DEG, 2.2, 40);
      pc.tvFov = pc.snap ? want : damp(pc.tvFov, want, 2.5, dt);
      if (pc.snap) pb.k = -1; // a lens cut / teleport lands with this focal length's bloom, never the last one's
      fov = pc.tvFov; near = 0.5;
    } else if (name === 'orbit') { // drone / helicopter orbit
      pc.orbitA += dt * 0.16;
      const R0 = 11 + clamp(kmh / 300, 0, 1) * 9;
      _cp.set(cp.x + Math.cos(pc.orbitA) * R0, cp.y + 5.2 + clamp(kmh / 300, 0, 1) * 3, cp.z + Math.sin(pc.orbitA) * R0);
      terrainClamp(_cp, 3, cp);
      if (pc.snap) pc.pos.snap(_cp); else pc.pos.step(_cp, dt, 3.2);
      _ct.set(cp.x, cp.y + 0.5, cp.z);
      if (pc.snap) pc.look.snap(_ct); else pc.look.step(_ct, dt, 8);
      camera.position.copy(pc.pos.x); camera.up.set(0, 1, 0); camera.lookAt(pc.look.x); fov = 38; near = 0.2;
    } else { // free orbit (also photo mode): OrbitControls whose target rides with the car
      if (!pc.freeInit || !controls.enabled) {
        configureControls('pista'); controls.enabled = true;
        if (!pc.freeInit) { camera.position.copy(cp).addScaledVector(_cf, -6).add(_g3.set(0, 2.0, 0)).addScaledVector(_cr, 3); }
        controls.target.set(cp.x, cp.y + 0.6, cp.z); pc.freeLast.copy(cp); pc.freeInit = true; controls.update();
      }
      _g3.copy(cp).sub(pc.freeLast); pc.freeLast.copy(cp);
      camera.position.add(_g3); controls.target.add(_g3);
      controls.autoRotate = false;
      controls.update(dt);
      guardCamera(null, carRoot);
      terrainClamp(camera.position, 0.3);
      fov = photo ? (camera.userData.photoFov || 40) : 45; near = 0.05;
      camera.up.set(0, 1, 0);
    }
    const blurCam = !photo && (name === 'chase' || name === 'cockpit' || name === 'hood' || name === 'bumper' || name === 'wheel');
    pc.mb = damp(num(pc.mb, 0), blurCam ? sstep(90, 330, kmh) * (name === 'cockpit' ? 0.42 : name === 'chase' ? 0.55 : 0.7) : 0, 4, dt);
    if (R && Math.abs(pc.mb - num(pc.mbSet, -1)) > 0.004) { pc.mbSet = pc.mb; R.setMotionBlur(pc.mb); }
    const fovNow = pc.snap ? fov : damp(camera.fov, fov, 6, dt);
    camera.fov = fovNow; camera.near = near; camera.far = num(P && P.cameraFar, 16000);
    // the low sun in or near the frame (chase / cockpit / hood driving into it): the wide-lens bloom of the sun and of the
    // sheen on paint and asphalt veils the car, so pistaBloom eases it down by pc.sunV — 1 while the sun is inside the
    // frame, 0 once it is ≥ 60 % of a frame width/height outside it (a 55° chase lens: ≈ 36° → 1, ≥ 55° → 0). Measured on
    // the lens, not a fixed angle, so a 55° lens with the sun in its corner counts. Eased at 3/s so turning through a corner
    // never pops; a cut lands with its own value
    const sd = P && P.U && P.U.uSunDir && P.U.uSunDir.value;
    let sunV = 0;
    if (sd) {
      _sa.copy(sd).applyQuaternion(_sq.copy(camera.quaternion).invert()); // sun direction in the lens frame (looks down −Z)
      if (_sa.z < -1e-3) {
        const ty = Math.tan(camera.fov * DEG / 2), e = Math.max(Math.abs(_sa.x / -_sa.z) / (ty * camera.aspect), Math.abs(_sa.y / -_sa.z) / ty);
        sunV = 1 - sstep(0.9, 1.6, e);
      }
    }
    pc.sunV = pc.snap ? sunV : damp(num(pc.sunV, 0), sunV, 3, dt);
    if (sunV === 0 && pc.sunV < 0.004) pc.sunV = 0; // facing away: the scene's own bloom, exactly
    pc.snap = false;
    // TV lens forced toward the sun: exposure × 0.72 … 1 (the scene's own exposure everywhere else); pistaBloom also
    // turns the bloom down (pc.sunK): the sun sheen on paint and asphalt is far above any threshold and veils the frame
    pc.sunK = 1 - tvExp;
    const hx = P && P.renderHints && P.renderHints.exposure, ek = lerp(0.72, 1, tvExp) * (name === 'chase' || name === 'cockpit' || name === 'hood' ? lerp(1, 0.92, pc.sunV) : 1);
    if (R && hx !== undefined && (Math.abs(ek - pc.expK) > 0.002 || (ek === 1 && pc.expK !== 1))) { pc.expK = ek; R.setExposure(hx * ek); } // back to the scene's exposure exactly
    // listener: cockpit vs exterior, distance, radial velocity (Doppler on the TV cameras)
    // (never across a cut: the jump in distance is not a velocity — it was a ±120 m/s pitch spike for one frame)
    const dist = camera.position.distanceTo(cp);
    const cutNow = snapped || name !== pc.lastCam || pc.tvIdx !== pc.lastTv;
    const rvel = cutNow ? 0 : (dist - pc.lastDist) / Math.max(dtSim, 1e-3); // per sim second: the car moved dtSim, not the clamped dt
    pc.lastDist = dist; pc.lastCam = name; pc.lastTv = pc.tvIdx;
    call(audio, 'setListener', { mode: name === 'cockpit' ? 'cockpit' : 'exterior', distance: name === 'cockpit' ? 0 : dist, radialVelocity: name === 'tv' || name === 'orbit' ? clamp(rvel, -120, 120) : 0 });
  }

  // ─────────────────────────────────── §7 input ───────────────────────────────────
  const keys = new Set();
  const inp = { throttle: 0, brake: 0, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false };
  const kb = { steer: 0 };
  let enterHold = null;
  const HELP = {
    keyboard: [
      { it: 'Guida', en: 'Driving · Pista', rows: [
        [['W', '↑'], 'Acceleratore', 'Throttle'], [['S', '↓'], 'Freno · retromarcia', 'Brake · reverse'], [['A', 'D', '←', '→'], 'Sterzo', 'Steer'],
        [['Spazio'], 'Freno a mano', 'Handbrake'], [['E', 'PgUp'], 'Marcia su', 'Upshift'], [['Q', 'PgDn'], 'Marcia giù', 'Downshift'],
        [['M'], 'Automatico · manuale', 'Auto · manual'], [['1', '–', '5'], 'Selettore', 'Drive modes'], [['R'], 'Riposiziona', 'Reset to track'],
        [['Tab'], 'Telemetria', 'Telemetry'],
      ] },
      { it: 'Vettura e vista', en: 'Car & view', rows: [
        [['C'], 'Visuale', 'Cycle camera'], [['L'], 'Fari', 'Lights'], [['H', 'B'], 'Colpo di gas', 'Throttle blip'], [['P'], 'Scatto', 'Photo mode'],
        [['Invio'], 'Tieni premuto: avvia', 'Hold: engine start'], [['Esc'], 'Menu', 'Menu'], [['?'], 'Aiuto', 'Help'],
        [['Esc', 'Spazio'], 'Salta la sequenza', 'Skip a cinematic'], [['[', ']'], 'Focale', 'Focal length · photo'], [['Invio'], 'Scatta', 'Shutter · photo'],
      ] },
      { it: 'Atelier', en: 'Showroom', rows: [
        [['Trascina'], 'Orbita', 'Orbit'], [['Rotella'], 'Zoom', 'Zoom'], [['D'], 'Porte', 'Doors'], [['O'], 'Rotazione', 'Auto-rotate'], [['N'], 'Ambiente', 'Mood'],
        [['1', '2', '3'], 'Atelier · Galleria · Pista', 'Modes'],
      ] },
      { it: 'Galleria del Vento', en: 'Wind tunnel', rows: [
        [['[', ']'], 'Vento −/+ 10 km/h', 'Wind −/+'], [['V'], 'Visualizzazione', 'Flow view'], [['A'], 'Ala · auto LD HD AB', 'Wing mode'],
        [['G'], 'Dimostrazione guidata', 'Guided sweep 160 → 300 km/h'],
      ] },
    ],
    gamepad: [
      [['RT'], 'Acceleratore', 'Throttle'], [['LT'], 'Freno', 'Brake'], [['LS'], 'Sterzo', 'Steer'], [['RB', 'A'], 'Marcia su', 'Upshift'],
      [['LB', 'B'], 'Marcia giù', 'Downshift'], [['View'], 'Automatico · manuale', 'Auto · manual'], [['X'], 'Freno a mano', 'Handbrake'], [['Y'], 'Visuale', 'Camera'], [['RS'], 'Guarda', 'Look around'], [['Start'], 'Menu', 'Menu'],
    ],
  };
  const typing = () => { const a = document.activeElement; if (!a) return false; const t = a.tagName; return t === 'INPUT' || t === 'SELECT' || t === 'TEXTAREA' || a.isContentEditable; };
  function onKeyCapture(e) {
    if (typing() || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!booted || phase === 'loading' || phase === 'intro') return;
    const c = e.code, k = e.key;
    const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (cineActive()) { // cinematics: Esc / Space / Enter skip; every other key waits
      if (k === 'Escape' || c === 'Space' || c === 'Enter' || c === 'NumpadEnter') { stop(); if (!e.repeat) skipCinematic(); }
      else e.stopImmediatePropagation();
      return;
    }
    if (photo) {
      if (k === 'Escape') { stop(); UI.setPhoto(false); setPhoto(false); return; }
      if (c === 'Enter' || c === 'NumpadEnter' || c === 'Space') { stop(); if (!e.repeat) shutterWanted = true; return; }
      if (c === 'BracketLeft' || c === 'BracketRight' || c === 'Minus' || c === 'Equal') { stop(); photoFocal(c === 'BracketRight' || c === 'Equal' ? 1 : -1); return; }
    }
    if (k === 'Escape' && mode === 'atelier' && at.mode === 'guida' && !(ui && ui.isOverlayOpen && ui.isOverlayOpen())) { stop(); exitGuida(); }
  }
  function installInput() {
    window.addEventListener('keydown', onKeyCapture, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', (e) => { keys.delete(e.code); if (e.code === 'Enter' || e.code === 'NumpadEnter') enterHold = null; });
    let down = null; // the canvas pointer gesture in progress (mouse look / photo tap-to-focus)
    // a drag that ends where the canvas cannot see it (alt-tab, lost capture, a button released outside the window)
    const dropDrag = () => { down = null; if (at.look.drag) { at.look.drag = false; at.look.relT = performance.now(); } };
    window.addEventListener('blur', () => { keys.clear(); enterHold = null; dropDrag(); });
    document.addEventListener('visibilitychange', () => {
      hidden = document.hidden;
      if (audio) call(audio, 'setEnabled', !hidden && !muted);
      if (!hidden) clock.last = performance.now();
    });
    // mouse look (cockpit / guida / hood) + photo tap-to-focus
    const cv = renderer.domElement;
    cv.addEventListener('lostpointercapture', () => dropDrag());
    cv.addEventListener('pointerdown', (e) => {
      at.idle = 0; inputIdle = 0; down = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false };
      if (lookActive()) { at.look.drag = true; try { cv.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ } }
    });
    cv.addEventListener('pointermove', (e) => {
      if (e.buttons === 0 && e.pointerType === 'mouse' && (down || at.look.drag)) { dropDrag(); return; }
      if (!down) return;
      const dx = e.movementX || 0, dy = e.movementY || 0;
      if (Math.abs(e.clientX - down.x) + Math.abs(e.clientY - down.y) > 4) down.moved = true;
      if (at.look.drag && lookActive()) { at.look.yaw = clamp(at.look.yaw - dx * 0.0045, -2.1, 2.1); at.look.pitch = clamp(at.look.pitch - dy * 0.0035, -0.7, 0.55); at.look.vy = 0; at.look.vp = 0; }
    });
    const up = (e) => { if (down && !down.moved && photo) photoFocusAt(e.clientX, e.clientY); down = null; if (at.look.drag) { at.look.drag = false; at.look.relT = performance.now(); } };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    cv.addEventListener('dblclick', (e) => { if (mode === 'atelier' && at.mode === 'orbit') focusHotspotNear(e.clientX, e.clientY); });
    window.addEventListener('gamepadconnected', () => UI.toast(iA('Gamepad connected', '手柄已连接'), 'Gamepad connected'));
  }
  const lookActive = () => (mode === 'pista' && !photo && (pc.name === 'cockpit' || pc.name === 'hood' || pc.name === 'bumper')) || (mode === 'atelier' && at.mode === 'guida');
  function onKeyDown(e) {
    if (typing() || e.metaKey || e.altKey || e.ctrlKey) return; // Ctrl+key belongs to the browser (Ctrl+W, Ctrl+S…), never to the car
    if (!booted || phase === 'loading' || phase === 'intro') return;
    const c = e.code;
    const first = !e.repeat;
    at.idle = 0; inputIdle = 0;
    if (ui && ui.isOverlayOpen && ui.isOverlayOpen() && c !== 'KeyP') return;
    keys.add(c);
    if (c === 'Enter' || c === 'NumpadEnter') { if (first && phase === 'live') { if (!engRunningAny()) enterHold = { t0: performance.now() }; else if (mode !== 'pista') engBlip(); } return; }
    if (phase === 'reveal') return;
    if (mode === 'pista') {
      frozen = false;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab', 'PageUp', 'PageDown'].includes(c)) e.preventDefault();
      if (!first) return;
      if (c === 'KeyE' || c === 'PageUp') inp.shiftUp = true; // not Shift: typing '?' presses it first (and a shift in AUTO flips to manual)
      else if (c === 'KeyQ' || c === 'PageDown') inp.shiftDown = true;
      else if (c === 'KeyM') onAction('transmission', vehicle && vehicle.state.transmission === 'auto' ? 'manual' : 'auto', true);
      else if (c === 'KeyC') onAction('camera', 'next', true);
      else if (c === 'KeyL') cycleLights();
      else if (/^Digit[1-5]$/.test(c)) { const dm = S.driveModes && S.driveModes[+c.slice(5) - 1]; if (dm) onAction('driveMode', dm, true); }
      else if (c === 'KeyR') onAction('reset', undefined, true);
      else if (c === 'KeyH' || c === 'KeyB') pistaBlip();
      else if (c === 'KeyP') UI.togglePhoto();
      else if (c === 'Tab') { const st = ui && ui.getState ? ui.getState() : {}; UI.setState({ telemetry: !st.telemetry }); }
      return;
    }
    if (!first) return;
    if (photo && /^Digit[123]$/.test(c)) { UI.setPhoto(false); setPhoto(false); } // leave the photo lens before changing venue
    if (c === 'Digit1') UI.transition('atelier');
    else if (c === 'Digit2') UI.transition('galleria');
    else if (c === 'Digit3') UI.transition('pista');
    else if (c === 'KeyP') UI.togglePhoto();
    else if (c === 'KeyL') cycleLights();
    else if (c === 'KeyH' || c === 'KeyB') { if (engRunningAny()) engBlip(); else UI.toast(iA('Engine off · hold Enter', '发动机未启动 · 长按 Enter'), 'Engine off · hold Enter'); }
    else if (mode === 'atelier') {
      if (c === 'KeyD') { setDoors(!carLook.doors); }
      else if (c === 'KeyO') { at.autorotate = !at.autorotate; UI.setState({ autorotate: at.autorotate }); UI.toast(at.autorotate ? iA('Auto-rotate on', '自动旋转开启') : iA('Auto-rotate off', '自动旋转关闭'), 'Auto-rotate'); }
      else if (c === 'KeyN') { const m = A.mood === 'noir' ? 'studio' : 'noir'; onAction('mood', m, true); UI.setState({ mood: m }); }
      else if (c === 'KeyC') { const ids = Object.keys(PRESETS); const i = ids.indexOf(at.preset); const id = ids[(i + 1) % ids.length]; setAtelierPreset(id); UI.setState({ camera: id }); }
    } else if (mode === 'galleria') {
      const g = scenes.galleria;
      if (c === 'BracketLeft' || c === 'BracketRight') { const w = clamp(Math.round((num(g && g.windTarget, 250) + (c === 'BracketRight' ? 10 : -10)) / 10) * 10, 0, 350); onAction('wind', w, true); UI.setState({ wind: w }); }
      else if (c === 'KeyV') { const seq = ['smoke', 'pressure', 'both', 'laser']; const v = seq[(seq.indexOf(gal.viz) + 1) % seq.length]; onAction('viz', v, true); UI.setState({ viz: v }); }
      else if (c === 'KeyA') { const seq = ['auto', 'LD', 'HD', 'AB']; const v = seq[(seq.indexOf(gal.aero) + 1) % seq.length]; onAction('aero', v, true); UI.setState({ aero: v }); }
      else if (c === 'KeyC') { const ids = Object.keys((g && g.cameraPresets) || {}); if (ids.length) { const id = ids[(ids.indexOf(gal.cam) + 1) % ids.length]; onAction('camera', id, true); } }
      else if (c === 'KeyG') seqGalleriaDemo();
    }
  }
  function cycleLights() {
    carLook.lightsMode = (carLook.lightsMode + 1) % 3;
    UI.setState({ lights: carLook.lightsMode > 0 });
    UI.toast([iA('Lights · DRL', '车灯 · 日行灯'), iA('Lights · low beam', '车灯 · 近光'), iA('Lights · high beam', '车灯 · 远光')][carLook.lightsMode], ['Lights · DRL', 'Lights · low beam', 'Lights · high beam'][carLook.lightsMode]);
  }
  const pad = { prev: [], present: false, shiftT: -1e9 };
  function pollInput(dt, s) {
    const kmh = Math.abs(num(s && s.speedKmh, 0));
    // keyboard: speed-dependent steering ramp with self-centring
    const kl = keys.has('KeyA') || keys.has('ArrowLeft'), kr = keys.has('KeyD') || keys.has('ArrowRight');
    const target = (kr ? 1 : 0) - (kl ? 1 : 0);
    const rise = lerp(5.0, 2.4, clamp(kmh / 220, 0, 1)), back = lerp(7.0, 4.5, clamp(kmh / 220, 0, 1));
    const rate = target === 0 || Math.sign(target) !== Math.sign(kb.steer) ? back : rise;
    kb.steer += clamp(target - kb.steer, -rate * dt, rate * dt);
    let thr = keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0;
    let brk = keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0;
    let hb = keys.has('Space') ? 1 : 0;
    let steer = kb.steer;
    // gamepad (standard mapping)
    let gp = null;
    try { const list = navigator.getGamepads ? navigator.getGamepads() : []; for (const g of list) if (g && g.connected) { gp = g; break; } } catch (e) { gp = null; }
    if (gp) {
      const b = (i) => { const x = gp.buttons[i]; return x ? (typeof x === 'object' ? x.value || (x.pressed ? 1 : 0) : x) : 0; };
      const edge = (i) => { const on = b(i) > 0.5; const was = !!pad.prev[i]; pad.prev[i] = on; return on && !was; };
      const ax = num(gp.axes[0], 0), dz = 0.12;
      const st = Math.abs(ax) < dz ? 0 : Math.sign(ax) * Math.pow((Math.abs(ax) - dz) / (1 - dz), 1.35);
      if (Math.abs(st) > Math.abs(steer)) steer = st;
      thr = Math.max(thr, b(7)); brk = Math.max(brk, b(6)); hb = Math.max(hb, b(2));
      if (mode === 'pista') {
        const up = edge(5), up2 = edge(0), dn = edge(4), dn2 = edge(1); // every button's edge state updates each poll
        if (up || up2) inp.shiftUp = true;
        if (dn || dn2) inp.shiftDown = true;
        if (up || up2 || dn || dn2) pad.shiftT = performance.now(); // a paddle in AUTO selects MANUAL: the toast names View
        if (edge(3)) onAction('camera', 'next', true);
        if (edge(8) && vehicle) onAction('transmission', vehicle.state.transmission === 'auto' ? 'manual' : 'auto', true); // View: the pad's M
      } else { edge(5); edge(0); edge(4); edge(1); edge(3); edge(8); }
      if (edge(9)) UI.toggleMenu();
      const rx = num(gp.axes[2], 0), ry = num(gp.axes[3], 0);
      if (lookActive() && (Math.abs(rx) > 0.15 || Math.abs(ry) > 0.15)) { at.look.yaw = clamp(at.look.yaw - rx * 2.2 * dt, -2.1, 2.1); at.look.pitch = clamp(at.look.pitch - ry * 1.4 * dt, -0.7, 0.55); at.look.relT = performance.now(); }
      if (!pad.present) { pad.present = true; }
    }
    // touch (FUI pedals / steering / paddles)
    if (ui && ui.getTouchInput && mode === 'pista') {
      const t = ui.getTouchInput();
      if (t) {
        if (t.active) { thr = Math.max(thr, num(t.throttle, 0)); brk = Math.max(brk, num(t.brake, 0)); if (Math.abs(num(t.steer, 0)) > Math.abs(steer)) steer = num(t.steer, 0); hb = Math.max(hb, num(t.handbrake, 0)); }
        if (t.shiftUp) inp.shiftUp = true; if (t.shiftDown) inp.shiftDown = true;
      }
    }
    inp.throttle = thr; inp.brake = brk; inp.steer = clamp(steer, -1, 1); inp.handbrake = hb;
    // Enter (hold 1.2 s) → engine start
    if (enterHold && performance.now() - enterHold.t0 > 1200) { enterHold = null; if (!engRunningAny()) { onAction('engine', true, 'enter'); UI.setState({ engine: true }); } }
  }

  // ─────────────────────────────────── §8 modes & transitions ───────────────────────────────────
  const modeWaiters = [];
  let switching = null;
  function resolveMode(m) { for (let i = modeWaiters.length - 1; i >= 0; i--) if (modeWaiters[i].m === m) { modeWaiters[i].res(m); modeWaiters.splice(i, 1); } }
  function ensureScene(m) {
    if (scenes[m]) return Promise.resolve(scenes[m]);
    if (building[m]) return building[m];
    building[m] = (async () => {
      const t0 = performance.now();
      let sc = null;
      try {
        if (m === 'pista') sc = FPista.createPista({ renderer });
        else if (m === 'galleria') {
          // built in FGalleria's short setTimeout slices (one ≈ 150–200 ms task before); nothing sees it until scenes[m] is set
          sc = await FGalleria.createGalleria({ renderer, defer: true }).ready; sc.setWindSpeed(gal.wind); sc.setViz(gal.viz);
          // framings that read the smoke best: down the flank from the tunnel wall (inside its bounds, so the lens is not
          // clamped) with the streamlines over the roof in frame, and a plan view under the vault centred on car + 1 m of wake
          const cp = sc.cameraPresets;
          if (cp && cp.side) Object.assign(cp.side, { position: [-6.3, 0.95, 0.3], target: [0, 0.68, 0.45], fov: 42 });
          if (cp && cp.top) Object.assign(cp.top, { position: [0.01, 7.1, 0.5], target: [0, 0, 0.5], fov: 44 });
        }
      } catch (e) { console.warn('[main] ' + m + ' failed', e); sc = null; }
      if (!sc) { building[m] = null; return null; }
      scenes[m] = sc;
      await nextFrame();
      await precompile(m);
      console.log(`[main] ${m} ready in ${(performance.now() - t0).toFixed(0)} ms`);
      return sc;
    })();
    return building[m];
  }
  // compile the venue the car has just been mounted in (its current look × this light rig, both wheel-blur states) with
  // frames held, so no frame draws a half-compiled scene (the synchronous compile was the 0.1–1.2 s stall). KHR parallel
  // compile keeps the main thread free; one draw into the composer's target then catches shadow-depth variants and
  // texture uploads. The streamline wipe covers ≈ 0.2 s; if it takes longer the scene overlay covers the rest.
  let compileHold = 0;
  async function compileHeld(m, cover) {
    const sc = scenes[m]; if (!sc || !renderer || m !== mode) return;
    compileHold++;
    let covered = false;
    const slow = cover ? setTimeout(() => { covered = true; fx.style.transition = 'none'; fxShow('', '', true); void fx.offsetWidth; fx.style.transition = ''; }, 190) : 0;
    try {
      const ps = [];
      for (const b of [0.5, 0]) ps.push(compileScene(sc.scene, camera, { wrap: (fn) => { for (const w of wheels) call(w, 'setSpeedBlur', b); try { fn(); } finally { for (const w of wheels) call(w, 'setSpeedBlur', 0); } } }));
      await Promise.race([Promise.all(ps), sleep(1500)]);
      const rt = R && R.composer && (R.composer.readBuffer || R.composer.renderTarget1), prev = renderer.getRenderTarget();
      try {
        carRoot.updateMatrixWorld(true);
        if (m === 'pista' && vehicle) { pistaCamera(1 / 60, vehicle.state); pc.snap = true; call(sc, 'update', 0, clock.t, carRoot.position, camera); } // the lens and sun as the first frame will have them
        camera.updateProjectionMatrix(); camera.updateMatrixWorld();
        if (rt) renderer.setRenderTarget(rt); renderer.render(sc.scene, camera);
      } catch (e) { warnOnce('compile draw', e); } finally { renderer.setRenderTarget(prev); }
    } catch (e) { warnOnce('compile hold', e); }
    finally { clearTimeout(slow); compileHold--; clock.last = performance.now(); if (covered) fxShow('', '', false); }
  }
  // compile the scene with the car inside it (the car's programs differ per light rig), plus the blurred-wheel variant
  async function precompile(m) {
    const sc = scenes[m]; if (!sc || !renderer) return;
    if (m === mode) return; // the car is already in it; the first frame compiles
    const holder = m === 'galleria' ? sc.carMount : sc.scene, st = m === 'pista' ? sc.start.position : null;
    const cam = new THREE.PerspectiveCamera(50, camera.aspect, 0.1, 1000);
    if (st) { cam.position.set(st.x, st.y + 3, st.z + 8); cam.lookAt(st.x, st.y, st.z); }
    else { cam.position.set(-4, 1.5, -5); cam.lookAt(0, 0.6, 0); }
    // each compile slice borrows the car into this venue (blurred wheels: the variant a first drive needs) and hands it
    // back before the next frame
    const wrap = (fn) => {
      const parent = carRoot.parent, p = carRoot.position.clone(), q = carRoot.quaternion.clone();
      try {
        holder.add(carRoot); if (st) carRoot.position.set(st.x, st.y, st.z); else carRoot.position.set(0, 0, 0); carRoot.updateMatrixWorld(true);
        for (const w of wheels) call(w, 'setSpeedBlur', 0.5);
        fn();
      } finally {
        for (const w of wheels) call(w, 'setSpeedBlur', 0);
        if (parent) parent.add(carRoot); else holder.remove(carRoot);
        carRoot.position.copy(p); carRoot.quaternion.copy(q); carRoot.updateMatrixWorld(true);
        if (parent) rehomeCar();
      }
    };
    try { await compileScene(sc.scene, cam, { wrap }); } catch (e) { warnOnce('precompile ' + m, e); }
  }
  // build the other two scenes in idle time: when the showroom has been still for a while (see galQuiet)
  function idleBuild() {
    (async () => {
      await sleep(700);
      if (!scenes.pista) { await untilQuiet(); await ensureScene('pista'); } // normally built behind the loader
      await untilQuiet(); await nextFrame();
      if (!scenes.galleria && galQuiet()) await ensureScene('galleria');
      else if (!scenes.galleria) { await untilQuiet(); await ensureScene('galleria'); }
      await prepGalleria(false);
    })().catch((e) => warnOnce('idle build', e));
  }
  const SPOT_CD = { atelier: 5, galleria: 4, pista: 60 }; // headlight SpotLights: a soft pool in the studio, full 60 cd on track
  // Pista bloom follows the focal length: a long TV lens aimed down-sun magnifies the road sheen and the lamps, so the
  // veiling glare eases off (threshold up, strength and radius down) as the field of view narrows below ~24°, and the
  // strength drops further (0.03) while a TV lens has to face the sun (pc.sunK, set by pistaCamera)
  // Any lens with the low sun in or near its frame (pc.sunV, every Pista camera) first eases the wide-lens values to
  // strength 0.05 / radius 0.28 (0.08 / 0.3 still left the chase car's shadow side at luma p5 ≈ 14 driving into it).
  const pb = { k: -1, sun: 0, sv: 0 };
  function pistaBloom(dt) {
    const h = scenes.pista && scenes.pista.renderHints && scenes.pista.renderHints.bloom; if (!h || !R) return;
    const target = sstep(24, 8, camera.fov), sun = num(pc.sunK, 0), sv = num(pc.sunV, 0);
    const k = pb.k < 0 ? target : damp(pb.k, target, 5, dt);
    if (Math.abs(k - pb.k) < 0.004 && Math.abs(sun - pb.sun) < 0.01 && Math.abs(sv - pb.sv) < 0.004 && (sv === 0) === (pb.sv === 0)) return;
    pb.k = k; pb.sun = sun; pb.sv = sv;
    const s0 = lerp(h.strength, 0.05, sv), r0 = lerp(h.radius, 0.28, sv);
    R.setBloom({ strength: lerp(lerp(s0, 0.1, k), 0.03, sun), radius: lerp(r0, 0.3, k), threshold: lerp(h.threshold, 3.2, k) });
  }
  function applyLook(m) {
    pb.k = -1; pc.mbSet = -1; pc.expK = 1; // the scene's exposure below (a TV stop-down never survives a look change)
    if (body && body.headlightSpots) body.headlightSpots.candela = SPOT_CD[m] || 0;
    if (!R) return;
    R.resetLook();
    const sc = scenes[m];
    if (m !== 'atelier' && sc && sc.renderHints) {
      const h = sc.renderHints;
      if (h.exposure !== undefined) R.setExposure(h.exposure);
      if (h.bloom) R.setBloom(h.bloom);
      if (h.toneMapping) R.setToneMapping(h.toneMapping);
    }
    applyAO();
    if (photo) applyPhotoDOF(true);
  }
  // the Cp map is data, not a surface: no ambient occlusion over it (also buys ~1.5 ms in the heaviest view). The open
  // track gets none either: its GTAO prepass redrew the whole world (≈ 1.2 M tris, 150 calls) for no visible grounding
  function applyAO() { if (R) R.setAO({ enabled: mode !== 'pista' && !(mode === 'galleria' && (gal.viz === 'pressure' || gal.viz === 'both')) }); }
  // Car LOD from the lens-normalised distance (a 7° TV lens at 30 m frames the car like the 55° chase lens at 4 m: the
  // yellow calipers must not vanish from a car that fills the frame):
  //   mid  (> 5 m, back at 4.5 m) — the Pista chase and TV lenses only: FMech meshes that cannot be seen from there
  //   far  (> 25 m, back at 20 m; > 8 m at 'low' quality) — the chase, TV, drone and free lenses: the whole cockpit /
  //        V12 and the brake internals
  // Never in the cockpit, bonnet, bumper or wheel lenses, in photo mode, the Atelier or the Galleria; leaving the Pista
  // restores every mesh. (Only FWheels' wheelShadowProxy casts the car's wheel shadows, so there is no shadow tier.)
  // The sets come from A/B renders of the LOD against every mesh visible, two renders inside one task (grain off, noise
  // 0 px) at 18 poses around the lap per lens: LOD_MID (22 draws) was never visible from the chase or TV lenses; the
  // drone and the Galleria's high views look into the cockpit through the glass (display, lamps, pedals: up to 85 px, and
  // the tunnel's AO prints the cabin onto the glass), so they get no mid tier. The cabin mirror catches the light through
  // the glass from either lens and stays. LOD_CHASE (4 steering-wheel draws) is seen by TV lenses (3 px) but never by the
  // chase lens, low behind the car. Keys are mesh name @ FMech sub-group; every V12 / bay mesh stays
  const LOD_MID = new Set([
    'mech.hv@cab', 'mech.knurl@cab', 'mech.stitch@cab', 'mech.display@cab', 'mech.crackle@cab', 'mech.red@cab', // cabin: HV loom, pedal knurl, seams, cluster, switch plate
    'mech.glowRed@steeringWheel/wheelSpin', 'mech.red@steeringWheel/wheelSpin', 'mech.polished@steeringWheel/wheelSpin/selettore', 'mech.brushed@steeringWheel/wheelSpin/selettore', 'mech.vc@steeringWheel/wheelSpin/selettore', 'mech.polished@steeringWheel/wheelSpin/eSelettore',
    'mech.gloss@steeringWheel/wheelSpin/eSelettore', 'mech.vc@steeringWheel/wheelSpin/eSelettore', // steering wheel: knobs, lamps
    'mech.stitch@doorR/Group', 'mech.brushed@doorR/Group', 'mech.satinBlack@doorR/Group', 'mech.decal@doorR/Group', 'mech.stitch@doorL/Group', 'mech.brushed@doorL/Group', 'mech.satinBlack@doorL/Group', 'mech.decal@doorL/Group', // door trims: only with the doors shut
  ]);
  const LOD_CHASE = new Set(['mech.shiftLEDs@steeringWheel/wheelSpin', 'mech.carbon@steeringWheel', 'mech.vc@steeringWheel/wheelSpin', 'mech.decal@steeringWheel/wheelSpin']);
  const lod = { tier: 0, doorHid: false, chaseHid: false, parts: null };
  function lodParts() {
    if (lod.parts) return lod.parts;
    const hide = [], mid = [], door = [], chase = [], H = ['caliper', 'disc', 'bell', 'upright'];
    for (const w of wheels) w.root.traverse((o) => { if (o.isMesh && H.includes(o.name)) hide.push(o); });
    if (mech && mech.group) mech.group.traverse((o) => {
      if (!o.isMesh) return;
      const c = []; for (let p = o.parent; p && p !== mech.group; p = p.parent) c.push(String(p.name || p.type).replace('FMech.', ''));
      const k = (o.name || o.type) + '@' + (c.reverse().join('/') || 'cab');
      if (LOD_MID.has(k)) (k.includes('@door') ? door : mid).push(o);
      else if (LOD_CHASE.has(k)) chase.push(o);
    });
    lod.parts = { hide, mid, door, chase }; return lod.parts;
  }
  // lens: 'chase' | 'tv' (mid and far tiers), 'far' (far tier only: the drone), anything else: none
  function setCarLod(dEff, lens = null, farAt = 25) {
    const P = lodParts(), ext = lens === 'chase' || lens === 'tv' || lens === 'far';
    const far = ext && (dEff > farAt || (lod.tier === 2 && dEff > farAt * 0.8));
    const mid = (lens === 'chase' || lens === 'tv') && (dEff > 5 || (lod.tier >= 1 && dEff > 4.5));
    const tier = far ? 2 : mid ? 1 : 0;
    const doorHid = tier === 1 && num(body && body.doors, 0) < 0.01; // an open butterfly door shows its trim
    if (doorHid !== lod.doorHid) { lod.doorHid = doorHid; for (const o of P.door) o.visible = !doorHid; }
    const chaseHid = tier === 1 && lens === 'chase';
    if (chaseHid !== lod.chaseHid) { lod.chaseHid = chaseHid; for (const o of P.chase) o.visible = !chaseHid; }
    if (tier === lod.tier) return;
    lod.tier = tier;
    if (mech && mech.group) mech.group.visible = tier < 2;
    for (const o of P.hide) o.visible = tier < 2;
    for (const o of P.mid) o.visible = tier < 1;
  }
  const lensDist = () => camera.position.distanceTo(carRoot.position) * Math.tan(camera.fov * DEG / 2) / Math.tan(27.5 * DEG);
  function mountCar(parent) {
    parent.add(carRoot);
    carRoot.position.set(0, 0, 0); carRoot.quaternion.identity(); carRoot.updateMatrixWorld(true);
    for (let i = 0; i < wheels.length; i++) { wheels[i].root.position.set(W0[i].x, W0[i].y, W0[i].z); wheels[i].steer.rotation.y = 0; }
  }
  async function switchMode(m) {
    if (!['atelier', 'pista', 'galleria'].includes(m)) return mode;
    if (m === mode && !switching) { resolveMode(m); return mode; }
    while (switching) await switching;
    if (m === mode) { resolveMode(m); return mode; }
    let done; switching = new Promise((r) => { done = r; });
    hideInvite(true); // the Atelier invitation never sits over the 'Preparazione' overlay or the wipe (no fade-out tail)
    try {
      const unready = !scenes[m] || (m === 'galleria' && !(galPrep.solved && galPrep.drawn));
      if (unready) {
        fxShow(m === 'pista' ? 'Preparazione della pista' : 'Preparazione della galleria', m === 'pista' ? 'Preparing the track' : 'Preparing the wind tunnel', true);
        await sleep(460);
        await ensureScene(m);
        if (!scenes[m]) { fxShow('', '', false); UI.setMode(mode); UI.toast(iA('Mode unavailable', '该模式不可用'), 'Mode unavailable'); return mode; }
        if (m === 'galleria') await prepGalleria(true); // the flow pre-solve finishes behind the overlay too
      }
      leaveMode(mode);
      mode = m;
      modeTitle(m); duckAudio(0.28, 0.35); sfxAir();
      enterMode(m);
      await compileHeld(m, !unready); // the car as configured (paint, rims, livery) in this venue's light rig, under the wipe
      await nextFrame(); await nextFrame();
      fxShow('', '', false);
    } finally { switching = null; done(); }
    resolveMode(m);
    return mode;
  }
  function leaveMode(m) {
    frozen = false;
    if (rev.active) { finishReveal(true); sfxStopSilk(); } // a mode picked from the menu mid-reveal: the car arrives live
    if (SEQ.cur) seqEnd(true);
    cancelCut();
    hideInvite();
    if (m === 'atelier' && (at.mode === 'hold' || at.mode === 'specdrift' || at.mode === 'seq')) { at.mode = 'orbit'; UI.hideSpecSheet && UI.hideSpecSheet(); }
    if (flight.active) { flight.active = false; flight.segs = []; }
    if (m === 'pista') {
      inp.throttle = inp.brake = 0; if (photo) paused = false; if (lights.on) { lights.on = false; call(scenes.pista, 'setStartLights', 0); }
      if (lights.via && lights.via.isConnected) lights.via.remove(); lights.via = null; // no 'Via' toast carried indoors
      pistaSkid.last = [null, null, null, null]; syncEngineFromPhysics(); setCarLod(0);
      fren.t = -1; fren.prevMode = 'LD'; // a slow-motion cut in progress never replays on the grid next visit (fren.done stays)
    }
    if (m === 'galleria') { call(audio, 'setWindTunnel', 0); setCarLod(0); }
    if (m === 'atelier') { UI.setHotspots([]); if (at.mode === 'guida') { at.mode = 'orbit'; if (!at.guidaPrevDoors) setDoors(false); } }
  }
  function enterMode(m) {
    applyLook(m);
    camera.up.set(0, 1, 0);
    if (m !== 'pista' && carLook.showroomLights !== undefined) { // back from the track: the showroom lamps as the user left them
      carLook.lightsMode = carLook.showroomLights; carLook.showroomLights = undefined; UI.setState({ lights: carLook.lightsMode > 0 });
    }
    if (m === 'atelier') {
      mountCar(A.carMount);
      camera.far = Math.max(90, num(A.recommendedFar, 80) + 10); camera.near = 0.05;
      configureControls('atelier');
      call(audio, 'setEnvironment', 'studio');
      if (phase === 'live' && !rev.active) setAtelierPreset(at.preset && PRESETS[at.preset] ? at.preset : 'eroe', true);
      UI.setState({ camera: at.preset });
    } else if (m === 'galleria') {
      const g = scenes.galleria;
      mountCar(g.carMount);
      camera.far = 220; camera.near = 0.05;
      configureControls('galleria');
      call(audio, 'setEnvironment', 'tunnel');
      call(audio, 'setWindTunnel', g.windTarget);
      setGalleriaCamera(gal.cam || 'threeQuarter', true);
    } else if (m === 'pista') {
      const P = scenes.pista;
      if (photo) { UI.setPhoto(false); setPhoto(false); } // photo mode never survives a venue change (Pista would run un-paused under it)
      resetFit();
      P.scene.add(carRoot);
      camera.far = num(P.cameraFar, 16000); camera.near = 0.1;
      configureControls('pista');
      if (controls) controls.enabled = false;
      call(audio, 'setEnvironment', 'track');
      if (carLook.doors) setDoors(false); // doors down before the car rolls
      placeOnGrid();
      carLook.showroomLights = carLook.lightsMode; // restored when the car returns indoors
      carLook.lightsMode = 0; UI.setState({ lights: false }); // golden-hour daylight: DRL + position lights only (L for beams)
      setPistaCamera(pc.name === 'free' ? 'chase' : pc.name);
      startLights();
      if (!go.shown) setTimeout(() => { if (mode === 'pista' && !photo && lights.on && vehicle && Math.abs(vehicle.state.speedKmh) < 3) showGoHint(); }, 1500);
      if (eng.state === 'off' || eng.state === 'stopping') pistaIgnition(); // the physics car idles by default; the V12 has not been started yet
      else if (vehicle && !vehicle.state.engineRunning && !vehicle.state.cranking) vehicle.setEngineRunning(true); // showroom V12 already lit
    }
    UI.setMode(m);
  }
  function requestMode(m) {
    return new Promise((res) => {
      if (m === mode && !switching) return res(m);
      modeWaiters.push({ m, res });
      const st0 = ui && ui.getState ? ui.getState().mode : mode;
      if (ui && ui.wipe && st0 !== m) ui.wipe(() => { UI.setMode(m); switchMode(m); });
      else switchMode(m);
    });
  }

  // ─────────────────────────────────── §9 UI actions ───────────────────────────────────
  function setDoors(v) { carLook.doors = !!v; call(body, 'setDoors', v ? 1 : 0); UI.setState({ doors: !!v }); }
  const engRunningAny = () => (mode === 'pista' && vehicle ? !!(vehicle.state.engineRunning || vehicle.state.cranking) : eng.state !== 'off' && eng.state !== 'stopping');
  // leaving the Pista: the physics V12 is the truth — the showroom model, FAudio and the START button all follow it
  function syncEngineFromPhysics() {
    if (!vehicle) return;
    const on = !!(vehicle.state.engineRunning || vehicle.state.cranking);
    eng.t = 0; eng.flare = null; eng.blip = null; ritual.t = -1;
    const as = audio ? audio.engineState : undefined;
    if (on) {
      eng.state = 'running'; eng.rpm = IDLE; bayWarm(true);
      if (as === 'off' || as === 'stopping') call(audio, 'startEngine', { instant: true, selfTest: false });
    } else {
      eng.state = 'off'; eng.rpm = 0; bayWarm(false);
      if (as && as !== 'off' && as !== 'stopping') call(audio, 'stopEngine', { silent: true });
    }
    UI.setState({ engine: on });
  }
  function mirrorEngine(st) { // Pista: the showroom model mirrors the physics V12 every frame (no stale priming / stopping)
    const phy = !!(st.engineRunning || st.cranking);
    if (phy && eng.state !== 'running') { eng.state = 'running'; eng.t = 0; eng.rpm = IDLE; eng.flare = null; eng.blip = null; }
    else if (!phy && eng.state !== 'off') { eng.state = 'off'; eng.t = 0; eng.rpm = 0; eng.flare = null; eng.blip = null; }
  }
  function pistaEngine(on) {
    if (!vehicle) return;
    const st = vehicle.state;
    if (on) {
      if (!st.engineRunning && !st.cranking) {
        // the physics starts in HYBRID from eDRIVE: the e-Selettore choice the stop took away comes back at the catch
        const want = ignition.userMode;
        vehicle.setEngineRunning(true); startRitual(); call(mech, 'setDisplayPower', 1); call(mech, 'selfTest');
        ignition.restore = want && want !== 'eDRIVE' ? want : null; ignition.forced = vehicle.state.hybridMode; ignition.pending = true; ignition.t = 0;
      }
      hideInvite();
    } else {
      if (st.hybridMode !== 'eDRIVE') ignition.userMode = st.hybridMode; // the physics drops to eDRIVE with the V12 off
      vehicle.setEngineRunning(false); bayWarm(false);
    }
    mirrorEngine(vehicle.state);
  }
  // a showroom blip on track only at a standstill (or in neutral) with the V12 lit; never while driving, never starts it
  function pistaBlip() {
    const st = vehicle && vehicle.state; if (!st) return;
    if (!st.engineRunning) { UI.toast(iA('Engine off · hold Enter', '发动机未启动 · 长按 Enter'), 'Engine off · hold Enter'); return; }
    if (Math.abs(num(st.speedKmh, 0)) < 3 || st.gear === 0) call(audio, 'blip', 7800);
  }
  function onAction(type, payload, fromKeys) {
    try { handleAction(type, payload, fromKeys); } catch (e) { warnOnce('action ' + type, e); }
  }
  function handleAction(type, p, fromKeys) {
    at.idle = 0; inputIdle = 0;
    // a cinematic owns the lens: camera / hotspot / reset wait (Esc, Space or the Salta pill skip it). A mode change is
    // honoured — leaveMode ends the reveal or chapter cleanly first
    if (cineActive() && (type === 'camera' || type === 'hotspot' || type === 'reset')) return;
    switch (type) {
      case 'enter':
        call(audio, 'init'); call(audio, 'setEnabled', !muted); call(audio, 'setEnvironment', 'studio');
        if (skipReveal) { skipReveal = false; finishReveal(true); }
        else {
          // FUI has just switched to the live phase: letterbox + hidden chrome in this same frame, so the live UI never
          // flashes on before the reveal starts (playReveal sets them again; idempotent)
          UI.cinematic(true); UI.setHotspots([]);
          setTimeout(() => { if (phase === 'intro' || phase === 'reveal') playReveal(); else if (!rev.active && !SEQ.cur) UI.cinematic(false); }, 350);
        }
        if (phase === 'intro') phase = 'reveal';
        break;
      case 'mode': if (photo) { UI.setPhoto(false); setPhoto(false); } switchMode(p); break;
      case 'chapter': playChapter(p); break;
      case 'paint': if (SEQ.cur && SEQ.cur.id === 'paint') { SEQ.cur.userPicked = true; seqEnd(true); } paintWipe(p, { dur: 1.5, instant: mode !== 'atelier' && mode !== 'galleria' }); lookChanged(); break;
      case 'caliper': carLook.caliper = p; for (const w of wheels) call(w, 'setCaliperColor', p); break;
      case 'rim': carLook.rim = p; for (const w of wheels) call(w, 'setRimFinish', p); lookChanged(); break;
      case 'doors': setDoors(!!p); break;
      case 'lights': carLook.lightsMode = p ? 1 : 0; break;
      case 'livery': carLook.livery = !!p; if (body && typeof body.setLivery === 'function') call(body, 'setLivery', !!p); else UI.toast(iA('Livery · in preparation', '涂装 · 准备中'), 'Livery · in preparation'); lookChanged(); break;
      case 'bayLight': carLook.bayTarget = p ? 1 : 0; break;
      case 'mood': if (A) A.setMood(p === 'noir' ? 'noir' : 'studio', 1.8); break;
      case 'engine':
        if (mode === 'pista') { pistaEngine(!!p); break; } // the physics owns the V12 on track; FAudio follows its edges
        if (p) {
          const ritualFirst = mode === 'atelier' && phase === 'live' && !SEQ.cur && !SEQ.played.engine && !photo && at.mode !== 'guida' && (!fromKeys || fromKeys === 'enter');
          engStart();
          hideInvite();
          if (ritualFirst) seqAccensione({ pressed: true }); // the first START is the full ritual; later starts stay quiet
          else if (mode === 'atelier' && !carLook.awake) setTimeout(() => { if (eng.state === 'running' && !carLook.awake) wakeCar(); }, 1400);
        } else engStop();
        break;
      case 'blip': if (mode === 'pista') pistaBlip(); else engBlip(8500); break;
      case 'camera':
        if (mode === 'atelier') { if (p === 'guida' || p === 'driver') enterGuida(); else setAtelierPreset(p); }
        else if (mode === 'pista') { if (!photo) setPistaCamera(p === 'guida' ? 'cockpit' : p); } // photo owns the lens (C, pad Y); Esc returns to the camera it left
        else if (mode === 'galleria') setGalleriaCamera(p);
        break;
      case 'driveMode': if (vehicle) {
        call(vehicle, 'setDriveMode', p); UI.setState({ driveMode: p });
        if (fromKeys) { const L = S.driveModeLabels || {}, LE = S.driveModeLabelsEn || {}; UI.toast(iA('Selector', '选择器') + ' · ' + (L[p] || p), LE[p] || { WET: 'Wet', SPORT: 'Sport', RACE: 'Race', 'CT OFF': 'Traction control off', 'ESC OFF': 'Stability control off' }[p] || ''); }
      } break;
      case 'hybridMode': if (vehicle) {
        ignition.restore = null; ignition.userMode = null; const r = vehicle.setHybridMode(p); // the user's choice now stands
        if (r !== p) { // refused (ELETTRICO below 10 % charge): display labels only, never the internal id; the knob snaps back
          const L = S.hybridModeLabels || {}, LE = S.hybridModeLabelsEn || {};
          UI.toast(iA('Battery too low', '电量不足') + ' · ' + (L[p] || 'mode'), (LE[p] || 'This mode') + ' needs at least 10 % charge');
          UI.setState({ hybridMode: vehicle.state.hybridMode });
        }
      } break;
      case 'transmission': if (vehicle) { vehicle.setTransmission(p); UI.setState({ transmission: p }); if (fromKeys) UI.toast(iA('Transmission', '变速箱') + ' · ' + (p === 'auto' ? iA('Automatic', '自动') : iA('Manual', '手动')), p === 'auto' ? 'Automatic' : 'Manual'); } break;
      case 'aero':
        if (mode === 'galleria') { setGalleriaAero(p); gal.aero = p; }
        else if (vehicle && p !== 'AB') vehicle.setAeroMode(p);
        break;
      case 'wind': gal.wind = clamp(num(p, 250), 0, 350); if (scenes.galleria) scenes.galleria.setWindSpeed(gal.wind); if (mode === 'galleria') call(audio, 'setWindTunnel', gal.wind); break;
      case 'viz': gal.viz = p; if (scenes.galleria) scenes.galleria.setViz(p); applyAO(); break;
      case 'yaw': if (scenes.galleria && scenes.galleria.setYaw) scenes.galleria.setYaw(num(p, 0)); break;
      case 'mute': muted = !!p; call(audio, 'setEnabled', !muted && !hidden); break;
      case 'quality': applyQuality(p); break;
      case 'photo': setPhoto(!!p); break;
      case 'shutter': shutterWanted = true; break;
      case 'reset': if (mode === 'pista') resetToTrack(); else if (mode === 'atelier') { setAtelierPreset('eroe'); UI.setState({ camera: 'eroe' }); } else setGalleriaCamera('threeQuarter'); break;
      case 'autorotate': at.autorotate = !!p; break;
      case 'hotspot': if (p == null) closeHotspot(); else flyToHotspot(p); break;
      case 'reveal': playChapter('reveal'); break;
      case 'menu': menuOpen = !!p; break;
      case 'shiftUp': inp.shiftUp = true; break;
      case 'shiftDown': inp.shiftDown = true; break;
      default: break;
    }
  }
  // a new paint / rim / livery on track or in the tunnel: its programs for that venue compile with frames held (the
  // Atelier's were prewarmed at boot); coalesced so a burst of clicks compiles once
  let lookT = 0;
  function lookChanged() { if (mode !== 'pista' && mode !== 'galleria') return; clearTimeout(lookT); lookT = setTimeout(() => { if (!switching) compileHeld(mode, false); }, 30); }
  let skipReveal = false;
  // Below ultra every level shares the environment cube size and the programs (MSAA, shadow map size, AO, bloom and pixel
  // ratio only): those changes apply at once, no veil. To or from ultra the studio environment re-bakes at a new cube
  // size, which is a shader parameter: every PBR material needs a new program. That runs behind a short veil with
  // rendering held, compiled in parallel (compileBudgeted), then revealed.
  let renderHold = false, qualityBusy = null;
  const Q_LABEL = { ultra: [iA('Ultra', '极高'), iB('Ultra', '极高')], high: [iA('High', '高'), iB('High', '高')], medium: [iA('Medium', '中'), iB('Medium', '中')], low: [iA('Low', '低'), iB('Low', '低')] };
  const Q_ORDER = ['low', 'medium', 'high', 'ultra'];
  const autoQ = { prev: null, told: false };
  function onAutoQuality(l) { // FRender stepped the level on its own (frame-time ladder)
    try {
      UI.setState({ quality: l });
      const down = autoQ.prev !== null && Q_ORDER.indexOf(l) < Q_ORDER.indexOf(autoQ.prev);
      if (down && !autoQ.told && phase === 'live' && Q_LABEL[l]) { autoQ.told = true; UI.toast(iA('Automatic quality', '自动画质') + ' · ' + Q_LABEL[l][0], 'Automatic quality · ' + Q_LABEL[l][1]); } // once per session
    } catch (e) { /* a UI hook must not stop rendering */ }
    autoQ.prev = l;
  }
  function applyQuality(p) {
    if (!R || !Q_LABEL[p]) return;
    const run = async () => {
      if (R.quality !== 'ultra' && p !== 'ultra') {
        try { R.setQuality(p); } catch (e) { warnOnce('quality', e); }
        autoQ.prev = R.quality; UI.setState({ quality: R.quality });
        return;
      }
      fxShow(iA('Quality', '画质') + ' · ' + Q_LABEL[p][0], 'Rendering quality · ' + Q_LABEL[p][1], true);
      await sleep(470);
      renderHold = true;
      try {
        R.setQuality(p); if (A) call(A, 'rebakeEnvironment');
        // bake the studio environment at its new cube size now (FAtelier otherwise bakes on its next update, i.e. the first
        // frame after the hold), so the parallel compile below builds the programs that frame will really use
        if (A && mode === 'atelier') call(A, 'update', 0, clock.t, camera);
        const sc = scenes[mode]; if (sc) await compileScene(sc.scene);
      } catch (e) { warnOnce('quality', e); }
      renderHold = false; clock.last = performance.now();
      autoQ.prev = R.quality; UI.setState({ quality: R.quality });
      await afterFrames(2);
      fxShow('', '', false);
    };
    qualityBusy = (qualityBusy || Promise.resolve()).then(run, run);
  }

  // ─────────────────────────── §10 Pista: grid, lights, laps, skids, reset, autopilot ───────────────────────────
  const world = { ground: (x, y, z) => scenes.pista.core.ground(x, y, z), wall: (x, y, z, r) => scenes.pista.core.wall(x, y, z, r) };
  const lap = { active: false, start: 0, n: 0, last: 0, best: 0, sPrev: null, sector: 0, cp: [false, false], s: 0, d: 0, corner: '' };
  const lights = { t: 0, n: 0, out: 0, on: false, via: null };
  const pistaSkid = { last: [null, null, null, null] };
  function placeOnGrid(slot = 0) {
    const P = scenes.pista; if (!P || !vehicle) return;
    const g = (P.grid && P.grid[slot]) || P.start;
    vehicle.reset(g.position, g.heading, { world });
    applyVehicleVisuals(vehicle.state, 0); carRoot.updateMatrixWorld(true);
    lap.active = false; lap.sPrev = null; lap.cp = [false, false];
    pistaSkid.last = [null, null, null, null];
    pc.snap = true;
  }
  function startLights() {
    const P = scenes.pista; if (!P) return;
    lights.t = 0; lights.n = 0; lights.on = true; lights.out = 4.4 + Math.random() * 1.4;
    call(P, 'setStartLights', 0);
  }
  function stepLights(dt) {
    if (!lights.on) return;
    const P = scenes.pista;
    lights.t += dt;
    const n = Math.min(5, Math.floor((lights.t - 0.6) / 0.8) + 1);
    if (n > lights.n && n >= 1 && lights.t < lights.out) { lights.n = n; call(P, 'setStartLights', n); }
    if (lights.t >= lights.out) {
      lights.on = false; call(P, 'setStartLights', 0);
      const leaving = !!(ui && ui.el && ui.el.querySelector('.wipe.run')) || !!switching;
      if (go.on) { const t = dir.go.querySelector('.t'); if (t) t.textContent = 'Via'; go.t = Math.max(go.t, 8.5); } // the card itself says it
      else if (!leaving) { UI.toast(iA('Lights out', '发车'), 'Lights out'); const tl = ui && ui.el && ui.el.querySelector('.toasts'); lights.via = tl ? tl.lastElementChild : null; }
    }
  }
  function pistaIgnition() { // Accensione on the grid: physics starter → catch; FAudio follows the physics edges
    if (!vehicle) return;
    const hy = vehicle.state.hybridMode !== 'eDRIVE' ? vehicle.state.hybridMode : ignition.userMode;
    vehicle.setEngineRunning(false); vehicle.setEngineRunning(true);
    ignition.restore = hy && hy !== 'eDRIVE' ? hy : null; ignition.forced = vehicle.state.hybridMode; ignition.pending = true; ignition.t = 0; startRitual();
    eng.state = 'running';
    call(mech, 'setDisplayPower', 1); call(mech, 'selfTest');
  }
  const ignition = { restore: null, forced: null, pending: false, t: 0, userMode: null }; // userMode: the e-Selettore before a stop
  function stepIgnition(dt) {
    if (!ignition.pending || !vehicle) return;
    ignition.t += dt;
    if (ignition.t > 0.4 && vehicle.state.engineRunning && !vehicle.state.cranking) { // only undo the mode the starter forced, never a user's choice
      if (ignition.restore && vehicle.state.hybridMode === ignition.forced) vehicle.setHybridMode(ignition.restore);
      ignition.restore = null; ignition.pending = false; bayWarm(true);
    }
    else if (ignition.t > 6) { ignition.restore = null; ignition.pending = false; }
  }
  function resetToTrack(sOverride, opts = {}) {
    const P = scenes.pista; if (!P || !vehicle) return;
    const st = vehicle.state;
    const s = sOverride !== undefined ? P.core.wrapS(sOverride) : P.progress(st.position.x, st.position.z, st.position.y);
    const o = P.core.at(s);
    const d = num(opts.d, 0);
    vehicle.reset({ x: o.x + o.nx * d, y: o.e, z: o.z + o.nz * d }, o.heading, { world, speed: num(opts.speed, 0) });
    applyVehicleVisuals(vehicle.state, 0); carRoot.updateMatrixWorld(true);
    lap.active = false; lap.sPrev = null; lap.cp = [false, false];
    pistaSkid.last = [null, null, null, null];
    pc.snap = true;
    if (lights.on) { lights.on = false; call(P, 'setStartLights', 0); }
  }
  function lapUpdate(dt) {
    const P = scenes.pista; if (!P || !vehicle) return;
    const st = vehicle.state, L = P.length;
    const s = P.progress(st.position.x, st.position.z, st.position.y);
    lap.s = s;
    const t = st.time;
    if (lap.sPrev !== null) {
      const fwd = lap.sPrev > L - 90 && s < 90, back = lap.sPrev < 90 && s > L - 90;
      if (fwd) {
        const ds = (L - lap.sPrev) + s; const frac = ds > 1e-6 ? s / ds : 0; const tc = t - dt * frac;
        if (lap.active && lap.cp[0] && lap.cp[1]) {
          const lt = tc - lap.start, prevBest = lap.best; lap.last = lt; lap.best = lap.best > 0 ? Math.min(lap.best, lt) : lt; lap.n++;
          if (!driving) showLapCard(lap.n, lt, lap.best === lt, prevBest);
        }
        lap.active = true; lap.start = tc; lap.cp = [false, false];
      } else if (back) { lap.active = false; }
    }
    const sec = P.sectors || [L / 3, 2 * L / 3];
    const sector = s < sec[0] ? 0 : s < sec[1] ? 1 : 2;
    if (lap.active) { if (sector === 1) lap.cp[0] = true; if (sector === 2 && lap.cp[0]) lap.cp[1] = true; }
    lap.sector = sector; lap.sPrev = s;
    // corner name
    let cn = '';
    if (P.corners) for (const c of P.corners) { const a = P.core.wrapS(s - (c.sIn - 40)), len = P.core.wrapS(c.sOut + 10 - (c.sIn - 40)); if (a <= len) { cn = c.name; break; } }
    lap.corner = cn;
  }
  const fmtLap = (t) => { const ms = Math.round(t * 1000), m = Math.floor(ms / 60000), s2 = (ms - m * 60000) / 1000; return m + ':' + (s2 < 10 ? '0' : '') + s2.toFixed(3); }; // round first: 69.9996 → 1:10.000
  const _sk = V3(), _sd = V3();
  function skidUpdate() {
    const P = scenes.pista; if (!P || !P.addSkid || !vehicle) return;
    const st = vehicle.state;
    for (let i = 0; i < 4; i++) {
      const w = st.wheels[i];
      const c = w.contact;
      if (w.grounded && w.skid > 0.28 && isFinite(c.x)) {
        const l = pistaSkid.last[i];
        if (l) {
          const dx = c.x - l.x, dz = c.z - l.z, d = Math.hypot(dx, dz);
          if (d > 0.22) { _sk.set(c.x, c.y, c.z); _sd.set(dx, c.y - l.y, dz); P.addSkid(_sk, _sd, (i < 2 ? S.tires.front.width : S.tires.rear.width) * 0.92, clamp((w.skid - 0.2) * 1.4, 0.1, 1)); l.x = c.x; l.y = c.y; l.z = c.z; }
          if (d > 5) { l.x = c.x; l.y = c.y; l.z = c.z; }
        } else pistaSkid.last[i] = { x: c.x, y: c.y, z: c.z };
      } else pistaSkid.last[i] = null;
    }
  }
  function sanity(dt) { // auto-recover from NaN, flips, falling through the world or being stranded far off track (dt = sim time)
    if (!vehicle) return;
    const st = vehicle.state, P = scenes.pista;
    const bad = !isFinite(st.position.x + st.position.y + st.position.z + st.speed);
    let far = false;
    if (!bad && P) { try { const loc = P.locate(st.position.x, st.position.z, st.position.y); far = Math.abs(loc.d) > loc.hw + 70 || st.position.y < loc.e - 12; } catch (e) { far = false; } }
    sanity.flipT = st.flipped ? (sanity.flipT || 0) + num(dt, 1 / 60) : 0;
    if (bad || far || sanity.flipT > 2.5) { sanity.flipT = 0; resetToTrack(bad ? lap.s : undefined); UI.toast(iA('Car reset to the track', '车辆已重置到赛道'), 'Car reset to the track'); }
  }
  // scripted driver (pure pursuit + curvature speed profile, as in test/physics.pista.node.mjs)
  const ap = { O: {}, O2: {}, iE: 0, stuck: 0 };
  function autopilot(dt, st) {
    const P = scenes.pista, core = P.core;
    const sNow = core.progress(st.position.x, st.position.z, st.position.y);
    const loc = core.locate(st.position.x, st.position.z, st.position.y);
    const ld = clamp(4 + 0.42 * st.speed, 6, 45);
    const o = core.at(core.wrapS(sNow + ld), ap.O);
    const tx = o.x - st.position.x, tz = o.z - st.position.z;
    const hd = Math.atan2(-tx, -tz); const a = wrapPi(hd - st.heading);
    const delta = Math.atan(2 * S.dims.wheelbase * Math.sin(a) / Math.max(1, Math.hypot(tx, tz))) * 1.1 - clamp(loc.d, -4, 4) * 0.004;
    const maxA = st.steer !== 0 && Math.abs(st.steerAngleDeg) > 0.05 ? Math.abs(st.steerAngleDeg / st.steer) : 30;
    let steer = clamp(-(delta / DEG) / maxA, -1, 1);
    if (st.speed > 5 && Math.abs(st.sideslipDeg) > 4) steer = clamp(steer + Math.sign(st.sideslipDeg) * Math.min(25, Math.abs(st.sideslipDeg) - 4) * 1.2 / maxA, -1, 1);
    const MU = 1.18;
    const vCorner = (k) => { const ak = Math.abs(k); if (ak < 1e-4) return 96; const v0 = Math.sqrt(MU * 9.81 / ak); return Math.min(96, v0 * (1 + 0.22 * clamp((v0 - 25) / 40, 0, 1))); };
    let vt = 96;
    for (let d = 0; d <= 340; d += 4) { const q = core.at(core.wrapS(sNow + d), ap.O2); const vc = vCorner(q.k); vt = Math.min(vt, Math.sqrt(vc * vc + 2 * 10.5 * Math.max(0, d - 0.25 * st.speed))); }
    const e = vt - st.speed; ap.iE = clamp(ap.iE + e * dt * 0.3, -0.2, 0.4);
    let throttle = clamp(0.2 + 0.35 * e + ap.iE, 0, 1); const brake = clamp(-0.18 * e - 0.05, 0, 1);
    if (st.speed > 5 && Math.abs(st.sideslipDeg) > 5) throttle *= clamp(1 - (Math.abs(st.sideslipDeg) - 5) / 8, 0, 1);
    if (st.speed < 1 && throttle > 0.5) ap.stuck += dt; else if (st.speed > 3) ap.stuck = 0;
    if (ap.stuck > 1.5 && ap.stuck < 4.5) return { throttle: 0, brake: 1, steer: -steer, handbrake: 0 };
    if (ap.stuck >= 4.5) ap.stuck = 0;
    return { throttle, brake, steer, handbrake: 0 };
  }
  // Frenata aerodinamica (DESIGN §11.2): first AB deployment above 150 km/h → 0.3× time for 0.8 s + low rear 3/4 cut
  const fren = { done: false, t: -1, prevMode: 'LD' };
  function stepFrenata(dtReal, st) {
    if (fren.t >= 0) { fren.t += dtReal; if (fren.t > 0.8) { fren.t = -1; pc.snap = true; } return; }
    const m = st.aero && st.aero.mode;
    if (!fren.done && !driving && m === 'AB' && fren.prevMode !== 'AB' && st.speedKmh > 150 && pc.name === 'chase') { fren.done = true; fren.t = 0; }
    fren.prevMode = m;
  }
  const timeScale = () => (fren.t >= 0 ? 0.3 : 1);
  function frenataCamera() {
    _cp.set(1.6, 0.5, 4.2).applyMatrix4(carRoot.matrixWorld); _ct.set(0, 0.9, 1.8).applyMatrix4(carRoot.matrixWorld);
    terrainClamp(_cp, 0.3);
    camera.position.copy(_cp); camera.up.set(0, 1, 0); camera.lookAt(_ct); camera.fov = 40; camera.near = 0.05;
    pc.pos.snap(_cp);
  }

  // ─────────────────────────────────── §11 Galleria ───────────────────────────────────
  const WING = { LD: { deploy: 0, angle: 0, flap: 0 }, HD: { deploy: 0.7, angle: 14, flap: 1 }, AB: { deploy: 1.0, angle: 58, flap: 1 } };
  const gal = { wind: 250, viz: 'smoke', aero: 'auto', mode: 'HD', cam: 'threeQuarter', wing: { deploy: 0.7, angle: 14, flap: 1 }, act: null, flapLag: 1, prewarmed: false, spin: 0 };
  function setGalleriaAero(p) {
    const m = p === 'auto' ? 'HD' : WING[p] ? p : 'HD';
    if (m === gal.mode && gal.act) return;
    gal.act = { from: { ...gal.wing }, to: WING[m], t: 0, dur: m === 'AB' ? 0.25 : 0.35, over: m === 'AB' ? 0.03 : 0 };
    gal.mode = m;
  }
  function stepGalleriaWing(dt) {
    const a = gal.act;
    if (a) {
      a.t += dt; const u = clamp(a.t / a.dur, 0, 1);
      let e = easeIO(u); if (a.over) e += a.over * Math.sin(Math.PI * u) * (u > 0.6 ? 1 : 0);
      gal.wing.deploy = lerp(a.from.deploy, a.to.deploy, e); gal.wing.angle = lerp(a.from.angle, a.to.angle, e);
      if (u >= 1 && a.t > a.dur + 0.25) { gal.wing.deploy = a.to.deploy; gal.wing.angle = a.to.angle; gal.act = null; }
    }
    gal.flapLag = damp(gal.flapLag, WING[gal.mode].flap, 10, dt); gal.wing.flap = gal.flapLag;
  }
  function setGalleriaCamera(id, instant) {
    const g = scenes.galleria; if (!g) return;
    const P0 = (g.cameraPresets || {})[id]; if (!P0) return;
    gal.cam = id;
    const to = { pos: V3(...P0.position), target: V3(...P0.target), fov: P0.fov || 40, near: 0.05, fit: true };
    UI.setState({ camera: id });
    if (instant) { camera.position.copy(to.pos); view.target.copy(to.target); camera.fov = to.fov; camera.lookAt(view.target); syncControls(); planFit(to, true); return; }
    flyTo([{ to, centreZ: 0.3, clear: { x: 1.9, z: 3.3 } }], () => syncControls());
  }
  function galleriaCamera(dt) {
    if (SEQ.cur && SEQ.cur.scope === 'galleria') {
      if (flight.active) stepFlight(dt); else ccStep(fdt.w);
      const b = scenes.galleria.bounds; if (b) { const p = camera.position; p.x = clamp(p.x, b.xMin, b.xMax); p.y = clamp(p.y, Math.max(0.2, b.yMin), b.yMax); p.z = clamp(p.z, b.zMin, b.zMax); }
      return;
    }
    if (flight.active) { stepFlight(dt); return; }
    if (!controls.enabled) syncControls();
    controls.autoRotate = false;
    const dist = camera.position.distanceTo(controls.target);
    controls.maxPolarAngle = Math.PI / 2 + Math.asin(clamp((controls.target.y - 0.2) / Math.max(dist, 0.5), 0, 0.9));
    controls.update(dt);
    guardCamera(0.2, carRoot);
    const b = scenes.galleria.bounds;
    if (b) { const p = camera.position; p.x = clamp(p.x, b.xMin, b.xMax); p.y = clamp(p.y, Math.max(0.2, b.yMin), b.yMax); p.z = clamp(p.z, b.zMin, b.zMax); }
    view.target.copy(controls.target);
  }

  // ─────────────────────────────────── §12 hotspots ───────────────────────────────────
  const HS_FALLBACK = {
    bocca: [0, 0.21, -2.36], fari: [0.74, 0.64, -2.10], treBocche: [0, 0.53, -1.92], pontoni: [0.82, 0.84, -1.34], feritoie: [0.93, 0.79, -1.10],
    taglio: [0.86, 0.40, -0.60], cintura: [0.97, 0.58, 0.10], presa: [0.80, 0.42, 0.72], archi: [0.62, 1.00, 1.05], vetrina: [0, 1.00, 1.10],
    ala: [0, 0.93, 2.13], anelli: [0.60, 0.76, 2.39], ruota: [0.99, 0.35, 1.34], abitacolo: [-0.35, 0.95, -0.10],
  };
  const HS_EXTRA = ['pontoni', 'taglio', 'cintura', 'abitacolo']; // from body.hotspotsAll, on top of body.hotspots (curated); cintura = Linea di Cintura
  function hotspotList() {
    const out = [];
    const copy = (typeof FUI !== 'undefined' && FUI.hotspotCopy) ? (() => { try { return FUI.hotspotCopy(); } catch (e) { return null; } })() : null;
    const push = (id, p, n) => { if (id == null || !p) return; id = String(id); if (copy && !copy[id]) return; if (out.some((h) => h.id === id)) return; out.push({ id, p: toV3(p), n: n ? toV3(n).normalize() : null }); };
    const norm = (list) => (Array.isArray(list) ? list : list && typeof list === 'object' ? Object.keys(list).map((k) => ({ id: k, ...(list[k].position ? list[k] : { position: list[k] }) })) : []);
    try {
      const main = typeof (body && body.hotspots) === 'function' ? body.hotspots() : body && body.hotspots;
      for (const h of norm(main)) push(h.id, h.position || h.pos || h.p, h.normal || h.n);
      for (const h of norm(body && body.hotspotsAll)) if (HS_EXTRA.includes(h.id)) push(h.id, h.position || h.pos || h.p, h.normal || h.n);
    } catch (e) { warnOnce('hotspots', e); }
    if (!out.length) for (const k in HS_FALLBACK) push(k, HS_FALLBACK[k]);
    for (const h of out) if (!h.n) h.n = estNormal(h.p);
    return out;
  }
  function estNormal(p) { return V3(Math.abs(p.x) > 0.3 ? Math.sign(p.x) : 0, p.y > 0.85 ? 1 : 0.25, p.z < -1.9 ? -1 : p.z > 2.1 ? 1 : 0).normalize(); }
  let HS = null;
  // analytic occluder from the DESIGN tables (plan width, top line, crest) — cheap segment march, no raycast against 0.7 M tris
  const DT = (typeof FBody !== 'undefined' && FBody.DESIGN_TABLES) || null;
  function tableAt(tab, z, col = 1) { if (!tab || !tab.length) return null; if (z <= tab[0][0]) return tab[0][col]; for (let i = 1; i < tab.length; i++) if (z <= tab[i][0]) { const a = tab[i - 1], b = tab[i]; return lerp(a[col], b[col], (z - a[0]) / (b[0] - a[0])); } return tab[tab.length - 1][col]; }
  // ignoreGlass: opaque volumes only — over the greenhouse loft (z −0.92 … 0.62) the body stops at the belt (y 0.80), so a
  // ray may pass the windscreen and side glass (the roof panel is tested separately: roofBlocks)
  function insideCar(x, y, z, ignoreGlass) {
    if (Math.abs(z) > 2.37 || y < 0.12) return false;
    const hw = DT ? tableAt(DT.plan, z) : 0.98; if (Math.abs(x) > hw - 0.02) return false;
    let top = DT ? tableAt(DT.topLine, z) : 1.0; const cx = DT ? tableAt(DT.crest, z, 1) : 0.85, cy = DT ? tableAt(DT.crest, z, 2) : 0.85;
    if (ignoreGlass && z > -0.92 && z < 0.62) top = Math.min(top, 0.80);
    const ax = Math.abs(x);
    let h = ax < cx ? lerp(top, Math.max(top, cy), sstep(cx * 0.35, cx, ax)) : lerp(cy, 0.45, sstep(cx, hw, ax));
    if (!ignoreGlass && Math.abs(z) < 0.7 && ax < 0.75) h = Math.max(h, top); // greenhouse
    return y < h - 0.03;
  }
  // the opaque roof panel (header → roof end, between the roof rails, underside ≈ 1.04 m) crossed by the ray p + d·t, t ≤ tMax
  function roofBlocks(p, d, tMax) {
    if (d.y < 1e-3 || p.y >= 1.04) return false;
    const t = (1.04 - p.y) / d.y; if (t > tMax) return false;
    const ax = Math.abs(p.x + d.x * t), z = p.z + d.z * t;
    return ax < 0.53 && z > -0.12 + 0.08 * (ax / 0.53) * (ax / 0.53) && z < 0.62;
  }
  const _hp = V3(), _hc = V3(), _hn = V3(), _hl = V3();
  let hsTimer = 0;
  function updateHotspots(dt) {
    if (mode !== 'atelier' || phase !== 'live' || at.mode === 'guida' || at.mode === 'reveal' || at.mode === 'seq' || at.mode === 'hold' || at.mode === 'specdrift' || SEQ.cur || photo) { if (hsTimer !== -1) { UI.setHotspots([]); hsTimer = -1; } return; }
    hsTimer = 0;
    if (!HS) HS = hotspotList();
    const list = [];
    const W = innerWidth, H = innerHeight;
    _hc.copy(camera.position); carRoot.worldToLocal(_hc);
    for (const h of HS) {
      // side-specific hotspots are mirrored toward the camera (the car is symmetric)
      const sx = h.p.x !== 0 && Math.sign(_hc.x) !== Math.sign(h.p.x) ? -h.p.x : h.p.x;
      _hp.set(sx, h.p.y, h.p.z); _hn.set(Math.sign(sx) === Math.sign(h.p.x) ? h.n.x : -h.n.x, h.n.y, h.n.z);
      _hl.copy(_hc).sub(_hp); const dist = _hl.length(); _hl.divideScalar(dist || 1);
      let visible = _hn.dot(_hl) > 0.1;
      const glass = h.id === 'abitacolo'; // the cockpit is seen through the glass: only opaque volumes hide it
      if (visible && glass && roofBlocks(_hp, _hl, dist)) visible = false;
      if (visible) { // march toward the camera: blocked if the ray enters the body volume
        for (let k = 1; k <= 26; k++) { const tq = 0.06 + (k / 26) * Math.min(dist, 5.5); const x = _hp.x + _hl.x * tq, y = _hp.y + _hl.y * tq, z = _hp.z + _hl.z * tq; if (insideCar(x, y, z, glass)) { visible = false; break; } }
      }
      _g3.copy(_hp); carRoot.localToWorld(_g3); _g3.project(camera);
      if (_g3.z > 1) visible = false;
      list.push({ id: h.id, screenX: (_g3.x * 0.5 + 0.5) * W, screenY: (-_g3.y * 0.5 + 0.5) * H, visible });
    }
    UI.setHotspots(list);
  }
  function flyToHotspot(id) {
    if (mode !== 'atelier') return;
    if (at.mode === 'guida') return;
    if (!HS) HS = hotspotList();
    const h = HS.find((x) => x.id === id); if (!h) return;
    if (id === 'vetrina') { setAtelierPreset('vetrina'); UI.setState({ camera: 'vetrina' }); return; }
    _hc.copy(camera.position); carRoot.worldToLocal(_hc);
    const sx = h.p.x !== 0 && Math.sign(_hc.x) !== Math.sign(h.p.x) ? -h.p.x : h.p.x;
    const P0 = V3(sx, h.p.y, h.p.z), N0 = V3(Math.sign(sx) === Math.sign(h.p.x) ? h.n.x : -h.n.x, h.n.y, h.n.z).normalize();
    // stand off along the surface's horizontal facing (a near-vertical normal — pontoon crest, bonnet vents, lamps —
    // flew the lens 4–5 m up into a top-down macro): outward from the car's centre when the normal is mostly vertical,
    // at most 1.4 m above the feature (≈ 22° down from 3.4 m), so crests read against the bonnet from a low ¾ view
    const hl = Math.hypot(N0.x, N0.z), dirH = hl >= 0.3 ? V3(N0.x / hl, 0, N0.z / hl) : V3(P0.x, 0, P0.z);
    if (hl < 0.3) { if (dirH.lengthSq() < 1e-4) dirH.set(Math.sign(_hc.x) || -1, 0, 0); dirH.normalize(); }
    const pos = P0.clone().addScaledVector(dirH, 3.4); pos.y = Math.max(0.4, P0.y + Math.min(1.4, 0.55 + 0.6 * Math.max(0, N0.y)));
    // keep it outside the keep-out box
    if (Math.abs(pos.x) < KEEP.x && Math.abs(pos.z) < KEEP.z && pos.y < KEEP.y) pos.addScaledVector(dirH, 1.2);
    const tgt = P0.clone();
    if (!at.focus) at.prePreset = at.preset && PRESETS[at.preset] ? at.preset : 'eroe'; // where × returns (chained close-ups keep the first)
    at.lit = false;
    at.mode = 'flight'; at.idle = -8; // hold the auto-rotate a little longer after a hotspot flight
    at.focus = P0.clone(); vo.t = 0; vo.fitCar = false; vo.rect = null;
    flyTo([{ to: { pos, target: tgt, fov: 34, near: 0.05 } }], () => { at.mode = 'orbit'; syncControls(); });
  }
  // the card was closed by the user (×, Esc): back to the preset the close-up left. Not when the user has taken the lens
  // meanwhile (an orbit drag clears at.focus) — then the camera stays where they put it
  function closeHotspot() {
    if (mode !== 'atelier' || at.mode === 'guida' || !at.focus) return;
    const id = at.prePreset && PRESETS[at.prePreset] ? at.prePreset : 'eroe';
    setAtelierPreset(id); UI.setState({ camera: id });
  }
  function focusHotspotNear(x, y) {
    if (!HS) return;
    let best = null, bd = 60;
    for (const h of HS) { _g3.copy(h.p); carRoot.localToWorld(_g3); _g3.project(camera); const sx = (_g3.x * 0.5 + 0.5) * innerWidth, sy = (-_g3.y * 0.5 + 0.5) * innerHeight; const d = Math.hypot(sx - x, sy - y); if (d < bd) { bd = d; best = h; } }
    if (best) flyToHotspot(best.id);
  }

  // ─────────────────────────────────── §13 photo mode ───────────────────────────────────
  let shutterWanted = false;
  const photoFocus = { dist: 6, manual: false };
  function setPhoto(on) {
    if (on === photo) return;
    if (on && cineActive()) skipCinematic();
    photo = on;
    photoHint(on);
    if (mode === 'pista') {
      paused = on;
      if (on) { pc.prevName = pc.name; pc.freeInit = false; if (fren.t >= 0) { fren.t = -1; pc.snap = true; } } // the slow-motion cut ends: its clock is held while paused
      else { setPistaCamera(pc.prevName || 'chase'); }
    }
    // a photo is a still: full post resolution while composing (FRender's adaptive scale would soften the saved PNG)
    if (R && adaptive.raw) { try { adaptive.raw(on ? false : adaptive.want); UI.setState({ quality: R.quality }); } catch (e) { warnOnce('photo adaptive', e); } }
    if (on) {
      photoFocus.manual = false;
      camera.userData.prePhotoFov = camera.userData.designFov !== undefined ? camera.userData.designFov : camera.fov; // the lens to come back to
      camera.userData.photoFov = camera.userData.prePhotoFov; applyPhotoDOF(true); photoHint(true);
    } else {
      if (R) R.setDOF({ enabled: false });
      if ((mode === 'atelier' || mode === 'galleria') && camera.userData.prePhotoFov !== undefined) camera.fov = camera.userData.prePhotoFov;
      camera.userData.photoFov = undefined; camera.userData.prePhotoFov = undefined;
      vo.t = 0; // re-fit around the UI that comes back
    }
  }
  // autofocus (until the user clicks a focus point): the car's box in view depth [zmin, zmax]; focus 40 % into it and an
  // aperture that keeps the whole car within ≈ 0.4 px of blur (BokehShader: sample spread ≈ 0.4 · |depth − focus| ·
  // aperture in UV; measured: 0.0003 already costs 35–40 % of the car's pixel-level detail), so the car stays sharp and
  // the landscape / far studio still falls off. A click-focus keeps the creative 0.0018.
  const _pf = V3();
  function applyPhotoDOF(force) {
    if (!R || !photo) return;
    let aperture = 0.0018;
    if (!photoFocus.manual) {
      camera.updateMatrixWorld();
      let z0 = Infinity, z1 = -Infinity;
      for (let i = 0; i < 8; i++) {
        _pf.set(i & 1 ? 1.02 : -1.02, i & 2 ? 1.18 : 0.05, i & 4 ? 2.45 : -2.45); carRoot.localToWorld(_pf); _pf.applyMatrix4(camera.matrixWorldInverse);
        z0 = Math.min(z0, -_pf.z); z1 = Math.max(z1, -_pf.z);
      }
      z0 = Math.max(z0, camera.near); z1 = Math.max(z1, z0);
      photoFocus.dist = z0 + 0.4 * (z1 - z0);
      const W = Math.max(1, renderer.domElement.width);
      aperture = clamp(0.4 / (W * Math.max(z1 - photoFocus.dist, photoFocus.dist - z0, 1e-3)), 0.00005, 0.0018);
    }
    R.setDOF({ enabled: true, focus: photoFocus.dist, aperture, maxblur: 0.009 });
    void force;
  }
  const _ray = new THREE.Raycaster();
  function photoFocusAt(x, y) {
    _ray.setFromCamera(new THREE.Vector2((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1), camera);
    const hits = _ray.intersectObject(carRoot, true);
    // BokehShader focuses on view depth (distance along the lens axis), not the ray length: 6 % off at the frame edge,
    // 20–35 % with the 24 mm lens
    if (hits.length) { camera.updateMatrixWorld(); photoFocus.dist = -_pf.copy(hits[0].point).applyMatrix4(camera.matrixWorldInverse).z; photoFocus.manual = true; UI.toast(iA('Focus', '对焦') + ' · ' + photoFocus.dist.toFixed(1) + ' m', 'Focus'); }
    else photoFocus.manual = false;
  }
  function shutter() {
    shutterWanted = false;
    try {
      const src = renderer.domElement;
      const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
      const g = c.getContext('2d'); g.drawImage(src, 0, 0);
      const k = c.height / 900;
      g.font = `500 ${Math.round(11 * k)}px "IBM Plex Mono", Menlo, monospace`; g.fillStyle = 'rgba(241,236,226,0.72)'; g.textAlign = 'right';
      g.fillText(S.disclaimer || S.project || '541 P — Concept Sports Car', c.width - 24 * k, c.height - 20 * k);
      g.textAlign = 'left'; g.font = `800 ${Math.round(22 * k)}px "Archivo", Helvetica, Arial, sans-serif`; g.fillText(S.model, 24 * k, c.height - 20 * k);
      c.toBlob((b) => { if (!b) return; const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'Supercar-challenge-541P-' + mode + '-' + Date.now() + '.png'; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500); }, 'image/png');
      UI.toast(iA('Capture saved', '照片已保存'), 'Capture saved');
      shutterFx(); // after the grab: the flash is DOM over the canvas, never in the PNG
    } catch (e) { warnOnce('shutter', e); }
  }
  // photo mode hides the toasts: a white flash, a shutter tick, and the hint pill reads "Salvato" for a moment
  function shutterFx() {
    if (!dir.flash) { dir.flash = hEl('div', null); dir.flash.style.cssText = 'position:fixed;inset:0;z-index:30;background:#fff;opacity:0;pointer-events:none'; document.body.appendChild(dir.flash); }
    const f = dir.flash; clearTimeout(f.__t);
    f.style.transition = 'none'; f.style.opacity = '0.85'; void f.offsetWidth;
    f.__t = setTimeout(() => { f.style.transition = 'opacity .25s ease-out'; f.style.opacity = '0'; }, 120);
    if (sfxInit()) { const t = sfx.ctx.currentTime; sfxGesture(t, [[0, 2600, 0], [0.004, 3200, 0.09], [0.03, 2200, 0]], { q: 1.2 }); sfxGesture(t + 0.07, [[0, 1800, 0], [0.004, 2400, 0.06], [0.035, 1500, 0]], { q: 1.2 }); }
    if (ph.on && dir.ph) {
      clearTimeout(ph.savedT);
      dir.ph.classList.remove('dim'); ph.t = 0;
      dir.ph.innerHTML = '<span class="lab">Salvato · Saved</span>';
      ph.savedT = setTimeout(() => { if (photo && ph.on) photoHint(true); }, 1200);
    }
  }

  // ─────────────────────────────────── §14 frame loop ───────────────────────────────────
  const _carPos = V3();
  const hitch = { list: [] };
  let firstFrame = true;
  const progTrack = { n: -1, log: [] };
  let rafId = 0, loopTs = -1;
  function loop(ts) {
    if (contextLost) return;
    // a second rAF chain in the same frame (same timestamp) ends here instead of rendering the frame twice
    if (ts !== undefined && ts === loopTs) return;
    if (ts !== undefined) loopTs = ts;
    rafId = requestAnimationFrame(loop);
    const now = ts === undefined ? performance.now() : ts;
    let dtReal = (now - clock.last) / 1000; clock.last = now;
    // no time has passed since the last frame (or the clock was reset after this frame began): nothing to simulate or
    // draw. A zero dt is never replaced by 1/60 — only a call without a timestamp falls back to it
    if (!(dtReal > 0) && ts !== undefined) return;
    const dtSim = Math.min(dtReal > 0 ? dtReal : 1 / 60, 0.1); // the physics / lap clock keep wall time down to 10 fps
    // clocks that must stay in step with sound FAudio schedules on its own wall clock (showroom starter / catch, chapter
    // timelines and cuts, the Frenata cut): wall time down to 4 fps, so a 7.8 fps machine hears and sees the catch together
    const dtWall = Math.min(dtReal > 0 ? dtReal : 1 / 60, 0.25);
    if (dtReal > 0.05 && !hidden && !renderHold && booted && phase !== 'loading') { hitch.list.push({ ms: Math.round(dtReal * 1000), t: +clock.t.toFixed(2), pt: +(now / 1000).toFixed(2), mode, phase, seq: SEQ.cur ? SEQ.cur.id : null, rev: rev.active ? +rev.t.toFixed(2) : null, progs: renderer && renderer.info.programs ? renderer.info.programs.length : 0 }); if (hitch.list.length > 200) hitch.list.shift(); }
    if (!(dtReal > 0)) dtReal = 1 / 60;
    dtReal = Math.min(dtReal, 0.05); // camera springs, damping and visual smoothing
    if (hidden || renderHold || compileHold > 0) return;
    try { frame(dtReal, dtSim, dtWall); } catch (e) { warnOnce('frame', e); }
  }
  let overlayWas = false;
  // telemetry pedal bars show what each pedal does: in reverse S is the throttle and W the brake (a view over the state)
  const pv = { src: null, view: null };
  function pedalView(st) {
    if (!st || st.gear !== -1) return st;
    if (pv.src !== st) { pv.src = st; pv.view = Object.create(st); }
    pv.view.throttle = st.brake; pv.view.brake = st.throttle;
    return pv.view;
  }
  const fdt = { w: 1 / 60 }; // this frame's wall-clock step (see loop): chapters, cuts, cinematic camera, showroom engine
  function frame(dtReal, dtSimRaw = dtReal, dtWall = dtReal) {
    const dt = dtReal * (mode === 'pista' ? timeScale() : 1), dtSim = dtSimRaw * (mode === 'pista' ? timeScale() : 1);
    fdt.w = dtWall;
    clock.t += dtReal; clock.frame++; inputIdle += dtReal;
    // help / spec sheet / menu: the Pista holds like the menu does, and keys held when it opened are dropped (no stuck W)
    const overlay = !!(ui && ui.isOverlayOpen && ui.isOverlayOpen());
    if (overlay && !overlayWas) { keys.clear(); kb.steer = 0; enterHold = null; inp.throttle = inp.brake = inp.steer = inp.handbrake = 0; inp.shiftUp = inp.shiftDown = false; }
    overlayWas = overlay;
    directorFrame(dtReal, dtWall);
    if (photo && mode !== 'pista' && camera.userData.photoFov) camera.fov = damp(camera.fov, camera.userData.photoFov, 9, dtReal);
    stepRitual(dtWall);
    let st = shState;
    let uiExtra = { fps: R ? R.stats().fps : 0 };
    // ── simulation ──
    if (mode === 'pista' && scenes.pista && vehicle) {
      const P = scenes.pista;
      pollInput(dtSim, vehicle.state); // the keyboard steering ramp runs on the physics' clock
      // start procedure: the car rests free (holding the brake at standstill would select reverse); on the throttle the
      // brakes hold it — revs against the brakes in SPORT, launch control in RACE / CT OFF / ESC OFF — until lights out
      if (lights.on) { inp.brake = inp.throttle > 0.05 ? 1 : 0; inp.handbrake = 0; }
      // the start procedure keeps sim time: help / menu / photo hold the lights, the go hint and the ignition watchdog
      // too (not drive(): the debug driver still sees the lights go out)
      const held = paused || menuOpen || overlay, simPaused = held || frozen;
      if (!simPaused) { stepLights(dtSim); stepIgnition(dtSim); }
      if (!held) stepGoHint(dtSim, vehicle.state); // a debug freeze (teleport / drive) still clears the first-drive card
      if (!simPaused && !driving) {
        const t0 = performance.now();
        vehicle.step(dtSim, inp, world);
        physicsMs = physicsMs * 0.9 + (performance.now() - t0) * 0.1;
        inp.shiftUp = false; inp.shiftDown = false;
        lapUpdate(dtSim);
        skidUpdate();
        sanity(dtSim);
        stepFrenata(dtWall, vehicle.state);
      }
      st = vehicle.state;
      mirrorEngine(st);
      applyVehicleVisuals(st, dt);
      carRoot.updateMatrixWorld(true);
      applyBodyState(st, dt);
      if (fren.t >= 0) frenataCamera(); else pistaCamera(dtReal, st, simPaused || driving ? dtReal : dtSim);
      { const lens = photo || fren.t >= 0 ? null : pc.name === 'chase' || pc.name === 'tv' ? pc.name : pc.name === 'orbit' || pc.name === 'free' ? 'far' : null;
        setCarLod(photo ? 0 : lensDist(), lens, renderer.__fq && renderer.__fq.level === 'low' ? 8 : 25); }
      updateViewOffset(dtReal); fitProjection();
      pistaBloom(dtReal);
      _carPos.copy(carRoot.position);
      P.update(dt, clock.t, _carPos, camera);
      call(audio, 'update', dt, st);
      uiExtra = {
        fps: uiExtra.fps, camera: photo ? 'free' : pc.name, corner: lap.corner, lap: lap.n + 1,
        lapTime: lap.active ? Math.max(0, st.time - lap.start) : null, sector: lap.active ? lap.sector : null,
        lastLap: lap.last || null, bestLap: lap.best || null, startLights: lights.on,
        padInput: performance.now() - pad.shiftT < 4000, // the last shift came from the pad: FUI's manual-gearbox toast names View
      };
    } else {
      pollInput(dtReal, null);
      engUpdate(dtWall);
      if (mode === 'galleria' && scenes.galleria) {
        const g = scenes.galleria;
        stepGalleriaWing(dtReal);
        st = fillShowroomState({ mode: gal.mode, angle: gal.wing.angle, deploy: gal.wing.deploy, flap: gal.wing.flap });
        const belt = num(g.metrics.beltMs, 0);
        setWheelsStatic(dtReal, belt);
        applyBodyState(st, dtReal, { brake: shState.cranking ? 1 : 0 });
        galleriaCamera(dtReal);
        updateViewOffset(dtReal); fitProjection();
        g.update(dtReal, clock.t, { wingDeg: gal.wing.angle, mode: gal.mode, carGroup: carRoot });
        audState.speedKmh = 0; call(audio, 'update', dtReal, audState);
        call(audio, 'setListener', { mode: 'exterior', distance: camera.position.distanceTo(carRoot.position) });
        uiExtra = { fps: uiExtra.fps, galleria: g.metrics, yawDeg: g.yaw, camera: gal.cam };
      } else if (A) {
        st = fillShowroomState(null);
        setWheelsStatic(dtReal);
        applyBodyState(st, dtReal, { brake: shState.cranking ? 1 : 0 });
        revealStep(dtReal);
        atelierCamera(dtReal);
        updateViewOffset(dtReal); fitProjection();
        breathApply(dtReal);
        if (rv) { try { rv.update(dtReal); } catch (e) { warnOnce('reveal update', e); } }
        A.update(dtReal, clock.t, camera);
        call(audio, 'update', dtReal, audState);
        call(audio, 'setListener', { mode: at.mode === 'guida' ? 'cockpit' : 'exterior', distance: at.mode === 'guida' ? 0 : camera.position.distanceTo(carRoot.position) });
        updateHotspots(dtReal);
        // the view chip shows the preset only while the lens is on it ('free' = orbiting off any preset: no chip lit)
        uiExtra = { fps: uiExtra.fps, camera: at.mode === 'guida' ? 'guida' : at.lit ? at.preset : 'free' };
        const rot = at.autorotate || (at.mode === 'orbit' && phase === 'live' && !photo && at.idle > 12); // the idle turn lights Rotazione too
        if (rot !== at.rotUI) { at.rotUI = rot; UI.setState({ autorotate: rot }); }
      }
    }
    if (photo) applyPhotoDOF(false);
    if (camera.userData.designFov === undefined) fitProjection(); else camera.updateProjectionMatrix();
    if (ui) { try { ui.update(pedalView(st), uiExtra); } catch (e) { warnOnce('ui.update', e); } }
    const sc = scenes[mode];
    R.render(sc.scene, camera, dtReal);
    breathRestore();
    restoreFov();
    if (shutterWanted) shutter();
    { const n = renderer.info.programs ? renderer.info.programs.length : 0; if (progTrack.n >= 0 && n !== progTrack.n) { progTrack.log.push({ names: renderer.info.programs.slice(progTrack.n).map((pp) => pp.name + ':' + String(pp.cacheKey).slice(0, 60)), t: +clock.t.toFixed(2), from: progTrack.n, to: n, mode, rev: rev.active ? +rev.t.toFixed(2) : null, seq: SEQ.cur ? SEQ.cur.id : null }); if (progTrack.log.length > 100) progTrack.log.shift(); } progTrack.n = n; }
    for (const f of frameWaiters.splice(0)) f();
    if (firstFrame) {
      firstFrame = false;
      window.__ready = true;
      UI.ready();
    }
  }
  const frameWaiters = [];
  const afterFrames = (n = 1) => new Promise((res) => { let k = 0; const f = () => { if (++k >= n) res(); else frameWaiters.push(f); }; frameWaiters.push(f); });

  // ─────────────────────────────────── §16 director (chapters, cinematics, sound design) ───────────────────────────────────
  // Everything that turns the modules into a film: a skippable sequencer for the five Capitoli, the cinematic camera
  // (critically damped moves, eased flights, intentional dip-to-black cuts, handheld breathing in the showroom only),
  // the mode title card, the Accensione invitation, the driver's-seat UI, photo hints, Pista start / lap moments, the
  // Galleria guided sweep, the Verniciatura wet-paint front, and a quiet sound-design layer (room tone, silk, air).
  const dir = {};
  const hEl = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const touchUI = () => { try { return window.matchMedia('(pointer: coarse)').matches; } catch (e) { return false; } };
  const compactUI = () => { try { return window.matchMedia('(max-width:900px), (orientation:portrait) and (max-width:1100px), (max-height:500px) and (orientation:landscape)').matches; } catch (e) { return innerWidth < 900; } };
  function buildDirector() {
    const css = document.createElement('style'); css.textContent = DIR_CSS; document.head.appendChild(css);
    const root = hEl('div', 'fdir'); root.setAttribute('aria-live', 'polite');
    dir.root = root;
    dir.cut = hEl('div', 'fd-cut'); document.body.appendChild(dir.cut);
    dir.cap = hEl('div', 'fd-cap fade');
    dir.skip = hEl('button', 'fd-skip fade', '<span class="lab">Salta · Skip</span>' + (touchUI() ? '' : '<kbd>Esc</kbd>')); dir.skip.type = 'button';
    dir.skip.addEventListener('click', (e) => { e.stopPropagation(); skipCinematic(); });
    dir.prog = hEl('div', 'fd-prog fade', '<i></i>');
    dir.mt = hEl('div', 'fd-mt fade');
    dir.inv = hEl('div', 'fd-inv pnl fade');
    dir.seat = hEl('div', 'fd-seatp pnl fade');
    dir.ph = hEl('div', 'fd-ph pnl fade');
    dir.lap = hEl('div', 'fd-lap pnl fade');
    dir.go = hEl('div', 'fd-go pnl fade');
    const lo = hEl('div', 'fdir'); lo.style.zIndex = '19'; // hints live under the UI layer, so the mode wipe covers them
    dir.lo = lo;
    root.append(dir.prog, dir.cap, dir.skip, dir.mt);
    lo.append(dir.inv, dir.seat, dir.ph, dir.lap, dir.go);
    document.body.appendChild(lo); document.body.appendChild(root);
    // driver's-seat panel
    dir.seat.innerHTML = '<div class="lab k">03 · Posto di guida</div><div class="serif t">Al volante</div><div class="lab en">Driver’s seat</div>' +
      '<p>I due pontoni stanno sull’orizzonte come mirini. <span class="en">Both pontoon crests sit on the horizon like gunsights.</span></p>' +
      '<div class="r"><kbd>Trascina</kbd><span>guarda intorno · look around</span></div><div class="r"><kbd>Invio</kbd><span class="ek">tieni premuto · hold to start</span></div>';
    const out = hEl('button', 'fd-btn', '<span class="lab">Esci · Exit</span>' + (touchUI() ? '' : '<kbd>Esc</kbd>')); out.type = 'button'; // no key cap on a touch screen
    out.addEventListener('click', (e) => { e.stopPropagation(); if (mode === 'atelier' && at.mode === 'guida') exitGuida(); });
    // hold-to-start from the seat (the action bar would sit on the steering wheel)
    const st = hEl('button', 'fd-btn fd-start', '<span class="lab">' + seatStartLabel(false) + '</span><i></i>'); st.type = 'button';
    let holdT = 0, nagT = -1e9;
    // released before the 1.2 s hold (the hold-to-start line is hidden on phones): say so, at most every 4 s, and shake
    const endHold = () => {
      if (!holdT) return;
      clearTimeout(holdT); holdT = 0; st.classList.remove('hold');
      if (performance.now() - nagT > 4000) { nagT = performance.now(); UI.toast(iA('Hold to start', '长按启动'), 'Hold to start'); }
      st.classList.remove('shake'); void st.offsetWidth; st.classList.add('shake');
    };
    st.addEventListener('pointerdown', (e) => {
      e.stopPropagation(); if (engRunningAny()) { onAction('engine', false); UI.setState({ engine: false }); refreshSeatStart(); return; }
      st.classList.remove('shake'); st.classList.add('hold'); holdT = setTimeout(() => { holdT = 0; st.classList.remove('hold'); onAction('engine', true); UI.setState({ engine: true }); refreshSeatStart(); }, 1200);
    });
    st.addEventListener('pointerup', endHold); st.addEventListener('pointerleave', endHold); st.addEventListener('pointercancel', endHold);
    dir.seatStart = st;
    const row = hEl('div', null); row.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap';
    row.append(st, out); dir.seat.append(row);
    installGalleriaDemoButton();
  }
  const seatStartLabel = (running) => (running ? iA('Stop', '停止') : touchUI() ? iA('Hold to start', '长按启动') : iA('Start', '启动')); // touch: the hold is on the button
  function refreshSeatStart() {
    const b = dir.seatStart; if (!b) return; const r = engRunningAny();
    if (b.__r !== r) {
      b.__r = r; b.classList.toggle('on', r); b.querySelector('.lab').textContent = seatStartLabel(r); b.title = r ? iA('Stop', '停止') : iA('Hold to start', '长按启动');
      const ek = dir.seat && dir.seat.querySelector('.ek'); if (ek) ek.textContent = r ? 'colpo di gas · blip' : 'tieni premuto · hold to start'; // what Enter does now
    }
  }
  const on = (el, v) => { if (!el) return; if (!!v !== el.classList.contains('on')) el.classList.toggle('on', !!v); };
  function caption(c) {
    if (!dir.cap) return;
    if (!c) { on(dir.cap, false); return; }
    const enTitle = String(c.en || c.it || ''), zhTitle = String(c.zh || c.en || c.it || '');
    const title = isZH ? zhTitle : enTitle;
    const letters = [...title].map((ch, i) => `<span style="transition-delay:${(i * 40).toFixed(0)}ms">${ch === ' ' ? '&nbsp;' : esc(ch)}</span>`).join('');
    dir.cap.innerHTML = `<div class="lab k"><i></i>${esc(c.n || '')}${c.n ? ' · ' : ''}${esc(c.kick || '')}</div><div class="serif t">${letters}</div>` +
      (enTitle ? `<div class="lab en">${esc(isZH ? enTitle : zhTitle)}</div>` : '') + (c.line !== undefined ? `<div class="l${c.mono ? ' mono' : ''}">${isZH && c.zhLine ? c.zhLine : c.line}</div>` : '');
    dir.cap.classList.remove('on'); void dir.cap.offsetWidth; on(dir.cap, true);
  }
  function captionLine(html) { const l = dir.cap && dir.cap.querySelector('.l'); if (l && l.__h !== html) { l.__h = html; l.innerHTML = html; } }

  // ── dip-to-black cuts (frame-driven so the new shot renders before the fade-in) ──
  const cut = { t: -1, fn: null, fired: false, out: 0.2, inn: 0.45, a: 0 };
  // a cut requested while another is on screen continues from the current darkness (inverse smoothstep): no flash, the
  // new shot is set under black
  function cutTo(fn, o = {}) {
    const a0 = cut.t >= 0 ? clamp(cut.a, 0, 1) : 0;
    cut.fn = fn; cut.fired = false; cut.out = num(o.out, 0.2); cut.inn = num(o.inn, 0.5);
    cut.t = a0 >= 0.999 ? cut.out : cut.out * (0.5 - Math.sin(Math.asin(1 - 2 * a0) / 3));
  }
  function cancelCut() { cut.t = -1; cut.fn = null; cut.a = 0; if (dir.cut) dir.cut.style.opacity = '0'; }
  function stepCut(dt) {
    if (cut.t < 0) { if (cut.a !== 0) { cut.a = 0; dir.cut.style.opacity = '0'; } return; }
    cut.t += dt; let a;
    if (cut.t < cut.out) a = sstep(0, cut.out, cut.t);
    else {
      if (!cut.fired) { cut.fired = true; const f = cut.fn; cut.fn = null; try { f && f(); } catch (e) { warnOnce('cut', e); } }
      a = 1 - sstep(cut.out + 0.06, cut.out + 0.06 + cut.inn, cut.t);
      if (cut.t > cut.out + 0.06 + cut.inn) { cut.t = -1; a = 0; }
    }
    cut.a = a; dir.cut.style.opacity = a.toFixed(3);
  }

  // ── the cinematic camera: critically damped moves with optional slow drift (push-ins, cranes) ──
  const cc = { pos: new Spring3(2.2), tgt: new Spring3(2.2), fov: { x: 38, v: 0 }, wp: V3(), wt: V3(), wf: 38, omega: 2.2, dp: V3(), dtg: V3(), near: 0.05, look: null };
  function ccSet(pos, tgt, fov, o = {}) {
    cc.wp.copy(pos); cc.wt.copy(tgt); cc.wf = fov; cc.omega = num(o.omega, 2.2); cc.near = num(o.near, 0.05);
    cc.dp.set(0, 0, 0); cc.dtg.set(0, 0, 0); if (o.drift) cc.dp.fromArray(o.drift); if (o.tdrift) cc.dtg.fromArray(o.tdrift);
    cc.look = o.look || null;
    if (o.snap) { cc.pos.snap(pos); cc.tgt.snap(tgt); cc.fov.x = fov; cc.fov.v = 0; }
  }
  function ccHold(o = {}) { ccSet(camera.position, view.target, camera.fov, { snap: true, near: camera.near, ...o }); }
  function ccStep(dt) {
    cc.wp.addScaledVector(cc.dp, dt); cc.wt.addScaledVector(cc.dtg, dt);
    cc.pos.step(cc.wp, dt, cc.omega); cc.tgt.step(cc.wt, dt, cc.omega); springS(cc.fov, cc.wf, cc.omega, dt);
    camera.position.copy(cc.pos.x); camera.fov = cc.fov.x; camera.near = cc.near; camera.up.set(0, 1, 0);
    if (cc.look) { // seat look: position fixed at the eye, orientation from sprung pitch / yaw (no lookAt roll)
      const L = cc.look; const sp = { x: L.p, v: L.vp }; L.p = springS(sp, L.tp, num(L.w, 2.4), dt); L.vp = sp.v; const sy = { x: L.y, v: L.vy }; L.y = springS(sy, L.ty, num(L.w, 2.4), dt); L.vy = sy.v;
      _e.set(L.p, L.y, 0); camera.quaternion.setFromEuler(_e);
      view.target.copy(camera.position).add(_g3.set(0, 0, -4).applyQuaternion(camera.quaternion));
    } else { view.target.copy(cc.tgt.x); camera.lookAt(view.target); }
  }
  // subtle handheld breathing (Atelier only; not in the seat, not in photo mode) — applied around R.render, never stored
  const breath = { on: false, p: V3(), q: new THREE.Quaternion(), k: 0 };
  const _bq = new THREE.Quaternion(), _be = new THREE.Euler(0, 0, 0, 'YXZ'), _bv = V3();
  function breathApply(dt) {
    const want = mode === 'atelier' && (phase === 'live' || phase === 'reveal') && !photo && at.mode !== 'guida' && at.mode !== 'hold' && !(SEQ.cur && cc.look);
    breath.k = damp(breath.k, want ? 1 : 0, 1.5, dt);
    breath.applied = false; breath.on = breath.k > 0.002; if (!breath.on) return;
    const t = clock.t, k = breath.k;
    // two incommensurate slow sines per axis ≈ a camera operator's breathing + weight shift
    const x = (Math.sin(t * 0.73 + 0.4) * 0.6 + Math.sin(t * 1.91 + 2.1) * 0.25) * 0.014 * k;
    const y = (Math.sin(t * 0.52 + 1.3) * 0.7 + Math.sin(t * 1.37) * 0.2) * 0.011 * k;
    const rx = (Math.sin(t * 0.61 + 0.9) * 0.6 + Math.sin(t * 1.53 + 0.2) * 0.3) * 0.0011 * k, ry = (Math.sin(t * 0.47 + 2.6) * 0.7 + Math.sin(t * 1.21) * 0.2) * 0.0013 * k;
    breath.p.copy(camera.position); breath.q.copy(camera.quaternion);
    _bv.set(x, y, 0).applyQuaternion(camera.quaternion); camera.position.add(_bv);
    _be.set(rx, ry, 0); _bq.setFromEuler(_be); camera.quaternion.multiply(_bq); camera.updateMatrixWorld();
    breath.applied = true;
  }
  function breathRestore() { if (!breath.applied) return; breath.applied = false; camera.position.copy(breath.p); camera.quaternion.copy(breath.q); camera.updateMatrixWorld(); }

  // ── sequencer: timelines with steps at absolute times or relative to named marks (events) ──
  const SEQ = { cur: null, played: {} };
  function seqStart(def) {
    if (SEQ.cur) seqEnd(true);
    cancelCut(); // a skipped chapter's closing cut must not land inside this one
    hideInvite();
    const s = { t: 0, fired: new Set(), marks: {}, watch: {}, ...def };
    s.steps = (def.steps || []).map((x) => (Array.isArray(x) ? { at: x[0], fn: x[1] } : x));
    SEQ.cur = s;
    if (flight.active) { flight.active = false; flight.segs = []; }
    if (controls) controls.enabled = false;
    at.focus = null; at.idle = 0;
    if (s.scope !== 'galleria') { at.mode = 'seq'; UI.setHotspots([]); }
    try { if (ui && ui.getState && ui.getState().hotspot) ui.el.querySelector('.card .x') && ui.el.querySelector('.card .x').click(); } catch (e) { /* ignore */ }
    UI.cinematic(true);
    caption(def.caption); on(dir.skip, true); on(dir.prog, true);
    ccHold();
    try { s.start && s.start(s); } catch (e) { warnOnce('seq start ' + s.id, e); }
    return s;
  }
  const mark = (name) => { const s = SEQ.cur; if (s && s.marks[name] === undefined) s.marks[name] = s.t; };
  function seqStep(dt) {
    const s = SEQ.cur; if (!s) return;
    s.t += dt;
    for (const k in s.watch) { if (s.marks[k] === undefined) { let ok = false; try { ok = s.watch[k](s); } catch (e) { ok = false; } if (ok) s.marks[k] = s.t; } }
    for (let i = 0; i < s.steps.length; i++) {
      if (s.fired.has(i)) continue;
      const st = s.steps[i]; const base = st.after ? s.marks[st.after] : 0;
      if (base === undefined) continue;
      if (s.t >= base + (st.at || 0)) { s.fired.add(i); try { st.fn(s); } catch (e) { warnOnce('seq ' + s.id + ' step ' + i, e); } if (SEQ.cur !== s) return; }
    }
    try { if (s.tick) s.tick(dt, s); } catch (e) { warnOnce('seq tick', e); }
    const est = num(s.dur, 10);
    dir.prog.firstChild.style.transform = `scaleX(${clamp(s.t / est, 0, 1).toFixed(4)})`;
    if (s.done || (s.until ? s.until(s) : s.t >= est + 30)) seqEnd(false);
  }
  function seqEnd(skipped) {
    const s = SEQ.cur; if (!s) return;
    SEQ.cur = null; SEQ.played[s.id] = true;
    if (flight.active) { flight.active = false; flight.segs = []; flight.done = null; }
    cc.look = null;
    caption(null); on(dir.skip, false); on(dir.prog, false);
    railClear(); // finish() re-lights what stays on screen: the seat (camera 'guida') or the open spec sheet
    if (!s.keepCine) UI.cinematic(false);
    if (at.mode === 'seq') at.mode = 'orbit';
    try { s.finish && s.finish(!!skipped, s); } catch (e) { warnOnce('seq finish ' + s.id, e); }
    if (mode === 'atelier' && at.mode === 'orbit' && !flight.active) syncControls();
  }
  function skipCinematic() {
    if (rev.active) { finishReveal(true); caption(null); on(dir.skip, false); on(dir.prog, false); sfxStopSilk(); return true; }
    if (SEQ.cur) { seqEnd(true); return true; }
    return false;
  }
  const cineActive = () => !!(SEQ.cur || rev.active);
  // FUI lights a rail chapter on click and only clears 05 (when its sheet closes); main plays the chapters, so it clears
  // the highlight when one ends (FUI has no setter for it: its .chs .ch buttons carry the 'on' class)
  function railClear() { try { if (ui && ui.el) for (const b of ui.el.querySelectorAll('.chs .ch.on')) b.classList.remove('on'); } catch (e) { /* ignore */ } }

  // ── shots (car-local; the Atelier car sits at the origin) ──
  const SH = {
    outL: () => ({ pos: V3(-2.55, 1.08, 0.35), target: V3(-0.4, 0.72, -0.2), fov: 38, near: 0.05 }),
    door: () => ({ pos: V3(-1.62, 1.0, 0.55), target: V3(-0.36, 0.66, -0.22), fov: 34, near: 0.03 }),
    wheel: () => ({ pos: V3(0.12, 0.88, 0.38), target: V3(-0.36, 0.62, -0.32), fov: 34, near: 0.02 }),
    bay: () => ({ pos: V3(1.55, 2.05, 3.55), target: V3(0, 0.78, 1.35), fov: 32 }),
    front: () => ({ pos: V3(-2.1, 0.40, -4.9), target: V3(0.1, 0.52, -2.0), fov: 30 }),
    profile: () => ({ pos: V3(-12.5, 0.70, 0.0), target: V3(0, 0.52, 0), fov: 22 }),
    plan: () => ({ pos: V3(-0.33, 11.2, 0.0), target: V3(0, 0, 0), fov: 30 }),
  };
  const shotSnap = (sh) => { camera.position.copy(sh.pos); view.target.copy(sh.target); camera.fov = sh.fov; camera.near = num(sh.near, 0.05); camera.lookAt(view.target); ccHold(); };

  // ── chapters ──
  function playChapter(a) {
    if (!booted || phase === 'loading' || phase === 'intro') return;
    if (mode !== 'atelier') { requestMode('atelier').then(() => setTimeout(() => playChapter(a), 350)); return; }
    if (photo) { UI.setPhoto(false); setPhoto(false); }
    hideInvite();
    if (a === 'reveal') { if (SEQ.cur) seqEnd(true); if (at.mode === 'guida') { at.mode = 'orbit'; setDoors(false); } playReveal(); return; }
    if (rev.active) return;
    if (a === 'engine') seqAccensione({});
    else if (a === 'guida') seqGuida();
    else if (a === 'paint') seqVerniciatura();
    else if (a === 'spec') seqScheda();
  }

  // 02 · ACCENSIONE — the engine-start ritual. {pressed:true}: the START hold already fired the starter (cut to the wheel).
  function seqAccensione(o = {}) {
    const wasRunning = eng.state === 'running' || eng.state === 'priming' || eng.state === 'cranking';
    const pressed = !!o.pressed;
    const prevDoors = carLook.doors;
    const press = () => {
      if (eng.state === 'stopping') { eng.state = 'off'; eng.rpm = 0; }
      engStart({ selfTest: false }); ritual.twitch = true; // the visual twitch is timed with the bay shot below
      UI.setState({ engine: true }); mark('press');
    };
    seqStart({
      id: 'engine', dur: pressed ? 9.2 : 12.4,
      caption: { n: '02', kick: iA('Chapter', '章节'), en: 'Engine start', zh: '启动发动机', line: 'One V12, one firing order: <span class="mono">' + esc(S.engine.firingOrder) + '</span>', zhLine: '一台 V12，一种点火顺序：<span class="mono">' + esc(S.engine.firingOrder) + '</span>' },
      watch: { catch: (s) => s.marks.press !== undefined && s.t > s.marks.press + 0.3 && eng.state === 'running' },
      tick(dt, s) { // watchdog: the V12 stopped before the catch, or no catch at all → leave the chapter as a skip does
        if (s.marks.catch !== undefined) return;
        const died = s.marks.press !== undefined && s.t > s.marks.press + 0.05 && (eng.state === 'off' || eng.state === 'stopping');
        if (died || s.t > 12) skipCinematic();
      },
      start(s) {
        carLook.awake = false; // the car sleeps: the Dodici wake with the engine
        if (pressed) { s.marks.press = 0; ritual.twitch = true; cutTo(() => { shotSnap(SH.wheel()); ccSet(SH.wheel().pos, SH.wheel().target.clone().add(V3(0.02, 0, 0)), 31, { drift: [-0.012, -0.004, -0.02], near: 0.02, omega: 1.2 }); }, { out: 0.16, inn: 0.35 }); }
        else {
          if (wasRunning) engStop();
          call(mech, 'setDisplayPower', 0); carLook.bayTarget = 0;
          setDoors(true);
          flyTo([{ to: SH.outL(), dur: 1.8 }, { to: SH.door(), dur: 1.5, path: 'line', when: () => num(body && body.doors, 1) > 0.8 }], () => { ccHold({ near: 0.03, drift: [0.03, -0.006, -0.03], omega: 1.4 }); mark('arrived'); });
        }
      },
      steps: [
        { after: 'arrived', at: 0.55, fn: () => press() },
        { after: 'catch', at: 0.12, fn: () => cutTo(() => { shotSnap(SH.bay()); ccSet(SH.bay().pos.clone(), SH.bay().target, 32, { drift: [0.05, 0.05, 0.02], omega: 1.0 }); if (!prevDoors) setDoors(false); }, { out: 0.14, inn: 0.4 }) },
        { after: 'catch', at: 1.1, fn: () => { call(body, 'selfTest'); call(audio, 'actuate', 'twitch'); } },
        { after: 'catch', at: 2.7, fn: () => cutTo(() => { shotSnap(SH.front()); ccSet(SH.front().pos, SH.front().target, 30, { drift: [0.035, 0.004, 0.03], omega: 1.0 }); }, { out: 0.16, inn: 0.45 }) },
        { after: 'catch', at: 3.05, fn: () => wakeCar() },
        { after: 'catch', at: 4.35, fn: () => engBlip(7400) },
        { after: 'catch', at: 5.5, fn: () => { caption({ n: '02', kick: iA('Engine start', '启动发动机'), en: 'The V12 is awake', zh: 'V12 已苏醒', line: '<span class="mono">' + fmtInt(S.engine.displacementL * 1000) + ' cm³ · ' + esc(S.engine.layout) + ' · ' + fmtInt(S.engine.redlineRpm) + ' rpm</span>', zhLine: '<span class="mono">' + fmtInt(S.engine.displacementL * 1000) + ' cm³ · ' + esc(S.engine.layout) + ' · ' + fmtInt(S.engine.redlineRpm) + ' 转/分</span>' }); flyTo([{ to: presetTo('eroe'), dur: 2.2 }], () => { mark('home'); }); } },
        { after: 'home', at: 0.3, fn: (s) => { s.done = true; } },
      ],
      finish(skipped, s) {
        if (skipped) {
          if (s.marks.press === undefined) { // never pressed: start instantly
            if (eng.state === 'stopping') { eng.state = 'off'; eng.rpm = 0; }
            engStart({ selfTest: false, instant: true }); eng.state = 'running'; eng.t = 0; eng.rpm = IDLE; eng.flare = null;
            UI.setState({ engine: true }); ritual.t = -1;
          }
          if (eng.state === 'running') bayWarm(true);
          wakeCar();
          if (!prevDoors) setDoors(false); // doors the user opened stay open
          at.mode = 'hold';
          cutTo(() => { setAtelierPreset(at.preset && PRESETS[at.preset] ? at.preset : 'eroe', true); UI.setState({ camera: at.preset }); }, { out: 0.12, inn: 0.4 });
        } else { at.mode = 'orbit'; at.preset = 'eroe'; at.lit = true; at.litPos = null; syncControls(); UI.setState({ camera: 'eroe' }); }
        call(mech, 'setDisplayPower', 1);
      },
    });
  }
  const fmtInt = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

  // 03 · POSTO DI GUIDA — doors rise, glide through the opening, wheel LEDs sweep, tilt up to the gunsight horizon
  function seqGuida() {
    const prevDoors = at.mode === 'guida' ? at.guidaPrevDoors : carLook.doors;
    const eye = guidaEye();
    const inSeat = at.mode === 'guida';
    const seatLook = { p: -GUIDA_PITCH, y: 0, tp: -GUIDA_PITCH, ty: 0, vp: 0, vy: 0, w: 1.6 };
    seqStart({
      id: 'guida', dur: 7.4,
      caption: { n: '03', kick: iA('Chapter', '章节'), en: 'Driver’s seat', zh: '驾驶座', line: 'Seat fixed to the tub; wheel and pedals adjust.', zhLine: '座椅固定在碳纤维浴盆上，方向盘与踏板可调。' },
      start() {
        at.guidaPrevDoors = prevDoors;
        setDoors(true);
        const outside = { pos: V3(-2.45, 1.05, 0.05), target: V3(eye.x, eye.y - 0.05, eye.z - 0.2), fov: 44, near: 0.05 };
        const seat = { pos: eye.clone(), target: V3(eye.x, eye.y - Math.tan(GUIDA_PITCH) * 4, eye.z - 4), fov: 55, near: 0.02 };
        const go = () => flyTo([{ to: outside, dur: 1.6 }, { to: seat, dur: 1.8, path: 'line', when: () => num(body && body.doors, 1) > 0.82 }], () => {
          at.look.yaw = 0; at.look.pitch = 0;
          ccSet(eye, seat.target, 55, { snap: true, near: 0.02, look: seatLook });
          mark('seat');
        });
        if (inSeat) cutTo(() => { shotSnap(outside); go(); }, { out: 0.18, inn: 0.4 }); else go();
      },
      steps: [
        { after: 'seat', at: 0.15, fn: () => { call(mech, 'setDisplayPower', 1); call(mech, 'selfTest'); } },
        { after: 'seat', at: 0.8, fn: () => { if (!prevDoors) setDoors(false); } },
        { after: 'seat', at: 1.2, fn: () => { seatLook.tp = -GUIDA_REST; caption({ n: '03', kick: iA('Driver’s seat', '驾驶座'), en: 'Pontoon crests on the horizon', zh: '浮筒脊线在地平线上', line: 'The pontoon crests mark the line of sight.', zhLine: '浮筒脊线标出视线。' }); } },
        { after: 'seat', at: 4.4, fn: (s) => { s.done = true; } },
      ],
      finish(skipped, s) {
        if (skipped && s.marks.seat === undefined) { if (!prevDoors) setDoors(false); }
        guidaRest.pitch = GUIDA_REST; at.look.yaw = 0; at.look.pitch = 0; at.look.vy = 0; at.look.vp = 0;
        if (skipped && s.marks.seat === undefined) { at.mode = 'hold'; cutTo(() => { at.mode = 'guida'; camera.position.copy(eye); camera.near = 0.02; camera.fov = 55; }, { out: 0.12, inn: 0.35 }); }
        else at.mode = 'guida';
        UI.setState({ camera: 'guida' });
        call(mech, 'setDisplayPower', 1);
      },
    });
  }
  

  // 04 · VERNICIATURA — long-lens profile, a wet-paint front runs nose → tail with the light sweep chasing it
  const vern = { last: null }; // the showcase colour the chapter last demonstrated (each replay steps on)
  function seqVerniciatura(id) {
    const list = S.paints; const cur = carLook.paint || (body && body.paintId);
    // the chapter shows the paint front at its most legible: a contrasting showcase order, never red → red. It is a
    // demonstration: the user's own paint comes back with a second wet coat at the end (or at once on a skip)
    const SHOW = ['giallo-sole', 'blu-notte', 'bianco-gesso', 'nero-profondo', 'grigio-titanio', 'verde-bosco', 'rosso-corsa'].filter((x) => list.some((p) => p.id === x));
    let next = id || SHOW[(SHOW.indexOf(vern.last || cur) + 1) % SHOW.length] || list[0].id;
    if (!id && next === cur && SHOW.length > 1) next = SHOW[(SHOW.indexOf(next) + 1) % SHOW.length];
    vern.last = next;
    const P = list.find((p) => p.id === next) || list[0], U = list.find((p) => p.id === cur) || null;
    seqStart({
      id: 'paint', dur: 9.2, userPaint: cur,
      caption: { n: '04', kick: iA('Chapter', '章节'), en: 'Paint', zh: '车漆', line: 'A wet coat runs the beltline crease, nose to tail.', zhLine: '一道湿漆沿腰线折痕，从车头流到车尾。' },
      start() { flyTo([{ to: SH.profile(), dur: 2.2 }], () => { ccHold({ drift: [0, 0, 0.05], tdrift: [0, 0, 0.05], omega: 1.2 }); mark('side'); }); },
      steps: [
        { after: 'side', at: 0.35, fn: () => {
          paintWipe(next, { dur: 1.8 });
          call(A, 'lightSweep', A.time, { duration: 2.9, from: -5.6, to: 5.6 });
          caption({ n: '04', kick: iA('Paint', '车漆'), en: P.name, zh: P.name, line: '<span class="mono">' + (P.metallic > 0.05 ? 'metallic' : 'solid') + ' · clear gloss</span>', zhLine: '<span class="mono">' + (P.metallic > 0.05 ? '金属漆' : '素色') + ' · 亮光清漆</span>' }); // no hex codes or clearcoat percentages on screen
        } },
        { after: 'side', at: 3.3, fn: () => ccSet(V3(-4.9, 0.72, -3.9), V3(0.1, 0.5, -0.2), 34, { omega: 0.9, drift: [0.02, 0, 0.03] }) },
        { after: 'side', at: 4.6, fn: () => { // the second coat: back to the paint the user chose
          if (!U || U.id === next) return;
          paintWipe(U.id, { dur: 1.6 });
          caption({ n: '04', kick: iA('Paint', '车漆'), en: 'Your colour', zh: '你的颜色', line: '<span class="mono">' + (U.metallic > 0.05 ? 'metallic' : 'solid') + ' · clear gloss</span>', zhLine: '<span class="mono">' + (U.metallic > 0.05 ? '金属漆' : '素色') + ' · 亮光清漆</span>' });
        } },
        { after: 'side', at: 6.8, fn: (s) => { s.done = true; } },
      ],
      finish(skipped, s) {
        // the chapter never keeps its showcase colour: a swatch picked during it wins (handleAction paints it next),
        // otherwise the user's paint is back (already wiped in on a full play, at once on a skip)
        const keep = s.userPicked ? null : (U ? U.id : next);
        if (keep && (skipped || carLook.paint !== keep)) paintWipe(keep, { instant: true });
        if (keep) UI.setState({ paint: keep });
        at.mode = 'orbit'; at.preset = 'eroe'; at.lit = true; at.litPos = null;
        flyTo([{ to: presetTo('eroe'), dur: 2.0 }], () => { at.mode = 'orbit'; syncControls(); });
        at.mode = 'flight';
        UI.setState({ camera: 'eroe' });
        flashDrawerPaint();
      },
    });
  }
  const paintFinish = (p) => (p.flake > 0.05 ? iA('metallic flake', '金属闪粉') : iA('solid', '素色'));
  function flashDrawerPaint() {
    try {
      const sec = ui && ui.el && ui.el.querySelector('.drawer .dr-body .sec'); if (!sec) return;
      setTimeout(() => { sec.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); sec.classList.remove('flash'); void sec.offsetWidth; sec.classList.add('flash'); }, 700);
    } catch (e) { /* ignore */ }
  }

  // 05 · SCHEDA TECNICA — the camera rises to a plan view (a drawing), the sheet opens, the plan turns slowly behind it
  function seqScheda() {
    seqStart({
      id: 'spec', dur: 2.6,
      caption: { n: '05', kick: iA('Chapter', '章节'), en: 'Specifications', zh: '技术规格', line: 'Every number is read live from the specification.', zhLine: '每一个数字都实时取自规格表。' },
      start() { flyTo([{ to: SH.plan(), dur: 2.2 }], () => { ccHold(); mark('up'); }); },
      steps: [{ after: 'up', at: 0.2, fn: (s) => { s.done = true; } }],
      finish() { at.mode = 'specdrift'; specDrift.a = Math.atan2(camera.position.z, camera.position.x); specDrift.t = 0; UI.showSpecSheet(true); },
    });
  }
  const specDrift = { a: 0, t: 0 };
  function specDriftCamera(dt) { // turntable plan view while the sheet is open; back to the orbit when it closes
    specDrift.t += dt;
    const open = !!(ui && ui.el && ui.el.querySelector('.ov.spec.open'));
    if (!open && specDrift.t > 0.4) { at.mode = 'flight'; flyTo([{ to: presetTo('eroe'), dur: 2.0 }], () => { at.mode = 'orbit'; syncControls(); }); UI.setState({ camera: 'eroe' }); at.preset = 'eroe'; at.lit = true; at.litPos = null; return; }
    specDrift.a += dt * 3 * DEG;
    const r = 0.33, h = 11.2;
    camera.position.set(Math.cos(specDrift.a) * r, h, Math.sin(specDrift.a) * r); view.target.set(0, 0, 0); camera.fov = 30; camera.lookAt(view.target);
  }

  // ── the Accensione invitation (first run, after the reveal) ──
  const invite = { shown: false, on: false, t: 0 };
  function showInvite() {
    if (invite.shown || engRunningAny() || mode !== 'atelier' || phase !== 'live' || SEQ.cur || switching || (ui && ui.getState && ui.getState().mode !== 'atelier')) return;
    invite.shown = true; invite.on = true; invite.t = 0;
    const kb = touchUI() ? '' : '<span class="lab">o tieni premuto</span><kbd>Invio</kbd><span class="lab en">or hold Enter</span>'; // Enter starts on a 1.2 s hold, like START
    dir.inv.innerHTML = '<div class="lab k">02 · Accensione</div><div class="serif t">Il V12 attende.</div><div class="s"><span class="lab">Tieni premuto START</span><span class="lab en">Hold START</span></div>' + (kb ? '<div class="s" style="margin-top:6px">' + kb + '</div>' : '');
    if (ui && ui.el) ui.el.classList.add('fd-invite');
    placeInvite(); on(dir.inv, true);
  }
  function hideInvite(instant) {
    if (!invite.on) return; invite.on = false;
    if (instant) { dir.inv.style.transition = 'none'; on(dir.inv, false); void dir.inv.offsetWidth; dir.inv.style.transition = ''; } else on(dir.inv, false);
    if (ui && ui.el) ui.el.classList.remove('fd-invite');
  }
  // desktop: beside the START cluster (left of PORTE, else right of ROTAZIONE), top-aligned with the action bar so it never
  // rises into the car's frame; with no room either side it sits above the bar and the UI-safe fit treats it as a panel.
  // Phones: a one-line pill under the top bar (CSS), also a fit obstacle.
  function placeInvite() {
    const a = ui && ui.el && ui.el.querySelector('.acts'); if (!a) return;
    const r = a.getBoundingClientRect(); if (r.height < 4) return;
    const inv = dir.inv, st = inv.style;
    if (compactUI()) { inv.classList.remove('side', 'side-l', 'side-r'); st.left = st.top = st.bottom = ''; return; }
    const g = clamp(innerWidth * 0.0225, 16, 40), gap = 16, w = 200;
    const d = ui.el.querySelector('.drawer'), dr = d && d.offsetParent !== null ? d.getBoundingClientRect() : null;
    const right = dr && dr.width > 4 ? dr.left - 12 : innerWidth - g;
    const side = r.left - gap - w >= g ? 'l' : r.right + gap + w <= right ? 'r' : null;
    inv.classList.toggle('side', !!side); inv.classList.toggle('side-l', side === 'l'); inv.classList.toggle('side-r', side === 'r');
    if (side) { st.left = (side === 'l' ? r.left - gap - w : r.right + gap).toFixed(0) + 'px'; st.top = r.top.toFixed(0) + 'px'; st.bottom = 'auto'; }
    else { st.left = ''; st.top = ''; st.bottom = (innerHeight - r.top + 16).toFixed(0) + 'px'; }
  }

  // ── mode title card (streamline wipe) + audio duck ──
  const MODE_TITLES = {
    atelier: () => ({ it: iA('Showroom', '展厅'), en: iB('Showroom', '展厅'), m: iA('Emilia · Style Room', '艾米利亚 · 造型室') }),
    galleria: () => ({ it: iA('Wind tunnel', '风洞'), en: iB('Wind tunnel', '风洞'), m: iA('Run N° 541-67 · 0 – 350 km/h', '试验编号 541-67 · 0 – 350 km/h') }),
    pista: () => ({ it: iA('Track', '赛道'), en: iB('Track', '赛道'), m: iA('Collina Rossa', '红丘赛道') + ' · ' + fmtInt(num(scenes.pista && scenes.pista.length, 3067)) + ' m · ' + iA('Emilia', '艾米利亚') }),
  };
  const mt = { t: -1 };
  function modeTitle(m) {
    const d = (MODE_TITLES[m] || MODE_TITLES.atelier)();
    dir.mt.innerHTML = `<div class="serif t">${esc(d.it)}</div><div class="lab e">${esc(d.en)}</div><i class="ln"></i><div class="mono m">${esc(d.m)}</div>`;
    dir.mt.classList.remove('on'); void dir.mt.offsetWidth; on(dir.mt, true); mt.t = 0;
  }
  const duck = { v: 1, target: 1, hold: 0 };
  function duckAudio(level, hold) { duck.target = level; duck.hold = hold; duck.v = Math.min(duck.v, 1); }
  function stepDuck(dt) {
    if (duck.hold > 0) { duck.hold -= dt; if (duck.hold <= 0) duck.target = 1; }
    const nv = damp(duck.v, duck.target, duck.target < duck.v ? 14 : 2.4, dt);
    if (Math.abs(nv - duck.v) > 1e-4 || (duck.v !== 1 && Math.abs(nv - 1) < 1e-3)) { duck.v = Math.abs(nv - 1) < 1e-3 ? 1 : nv; call(audio, 'setVolume', 0.8 * duck.v); }
  }

  // ── Pista moments: first-drive hint, lap card ──
  const go = { shown: false, on: false, t: 0 };
  function showGoHint() {
    if (go.shown) return; go.shown = true; go.on = true; go.t = 0;
    const tch = touchUI();
    dir.go.innerHTML = '<div class="lab k" style="color:rgba(241,236,226,.6)">Pista · prima guida<span class="en"> · first drive</span></div>' +
      `<div class="serif t">${tch ? 'Al via, premi GAS' : 'Al via, tieni premuto W'}</div>` +
      (tch ? '<div class="r"><span class="lab">Sterzo a sinistra · steer on the left pad</span></div>' :
        '<div class="r"><span><kbd>W</kbd><kbd>S</kbd>gas · freno</span><span><kbd>A</kbd><kbd>D</kbd>sterzo</span><span><kbd>C</kbd>visuale</span><span><kbd>R</kbd>riposiziona</span><span><kbd>?</kbd>aiuto</span></div>');
    placeGo(); on(dir.go, true);
  }
  // landscape phones: the card at the top centre sat on the chase car's roof — a one-line pill docked under the lap box
  const landPhone = () => { try { return window.matchMedia('(max-height:500px) and (orientation:landscape)').matches; } catch (e) { return false; } };
  function placeGo() {
    const g = dir.go; if (!g) return;
    const dock = landPhone(), lb = dock && ui && ui.el ? ui.el.querySelector('.lap') : null, r = lb && lb.offsetParent !== null ? lb.getBoundingClientRect() : null;
    g.classList.toggle('dock', dock);
    g.style.left = dock ? Math.round(r && r.width > 4 ? r.left : 12) + 'px' : ''; g.style.top = dock ? Math.round((r && r.height > 4 ? r.bottom : 110) + 8) + 'px' : '';
  }
  function stepGoHint(dt, st) { if (!go.on) return; go.t += dt; if (landPhone() && (clock.frame % 20) === 0) placeGo(); if (go.t > 11 || (go.t > 1.5 && Math.abs(num(st && st.speedKmh, 0)) > 12) || mode !== 'pista' || photo) { go.on = false; on(dir.go, false); } }
  const lapCard = { t: -1 };
  function showLapCard(n, t, best, prevBest) {
    const isBest = best;
    const d = prevBest > 0 ? t - prevBest : null;
    dir.lap.className = 'fd-lap pnl fade' + (isBest ? ' best' : '');
    dir.lap.innerHTML = `<div class="lab k">${isBest ? iA('Best lap', '最快圈') : (isZH ? '第 ' + n + ' 圈' : 'Lap ' + n)}</div><div class="xp v">${fmtLap(t)}</div>` +
      (d !== null ? `<div class="mono d" style="color:${d <= 0 ? '#1fa35a' : 'rgba(241,236,226,.7)'}">${d <= 0 ? '−' : '+'}${Math.abs(d).toFixed(3)} s</div>` : `<div class="mono d en">${iA('first timed lap', '首个计时圈')}</div>`);
    void dir.lap.offsetWidth; on(dir.lap, true); lapCard.t = 0;
  }

  // ── photo mode hint + focal length ──
  const ph = { t: 0, on: false };
  const fovToMm = (f) => 12 / Math.tan(f * DEG / 2);
  const mmToFov = (mm) => 2 * Math.atan(12 / mm) / DEG;
  function photoHint(show) {
    ph.on = show; ph.t = 0;
    if (show) {
      dir.ph.classList.remove('dim');
      dir.ph.innerHTML = `<span class="lab">Scatto</span><span><b class="fmm">${Math.round(fovToMm(camera.userData.photoFov || camera.fov))} mm</b></span>` +
        (touchUI() ? '<span class="lab en">tocca per mettere a fuoco</span>' : '<span class="hm"><kbd>clic</kbd> fuoco</span><span class="hm"><kbd>[</kbd><kbd>]</kbd> focale</span><span><kbd>Invio</kbd> scatta</span><span><kbd>Esc</kbd> esci</span>');
    }
    on(dir.ph, show);
  }
  function photoFocal(dir2) {
    const f0 = camera.userData.photoFov || camera.fov;
    const mm = clamp(fovToMm(f0) * (dir2 > 0 ? 1.18 : 1 / 1.18), 24, 135);
    camera.userData.photoFov = mmToFov(mm);
    const b = dir.ph.querySelector('.fmm'); if (b) b.textContent = Math.round(mm) + ' mm';
    dir.ph.classList.remove('dim'); ph.t = 0;
  }

  // ── Galleria guided sweep: three runs, 160 / 250 / 300 km/h in LD → HD → AB (never from wind 0: Cd = D/q is undefined there) ──
  function installGalleriaDemoButton() {
    try {
      const hd = ui && ui.el && ui.el.querySelector('.gal .gal-hd'); if (!hd) return;
      const b = document.createElement('button'); b.type = 'button'; b.className = 'fd-demo';
      b.innerHTML = '<span><span class="serif">Dimostrazione guidata</span><br><span class="lab">Tre prove · 160 → 300 km/h · LD HD AB</span></span><svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
      b.addEventListener('click', (e) => { e.stopPropagation(); seqGalleriaDemo(); });
      hd.after(b);
    } catch (e) { warnOnce('demo button', e); }
  }
  function seqGalleriaDemo() {
    if (mode !== 'galleria' || !scenes.galleria) return;
    const g = scenes.galleria;
    const prev = { wind: gal.wind, viz: gal.viz, aero: gal.aero, cam: gal.cam };
    const setW = (k) => { gal.wind = k; g.setWindSpeed(k); call(audio, 'setWindTunnel', k); };
    const aero = (m) => { gal.aero = m; setGalleriaAero(m); };
    const shotG = (id, dur = 2.6) => { const P0 = GAL_SHOTS[id] || (g.cameraPresets || {})[id]; if (!P0) return; flyTo([{ to: { pos: V3(...P0.position), target: V3(...P0.target), fov: P0.fov || 40, near: 0.05 }, dur, centreZ: 0.3 }], () => ccHold({ drift: P0.drift || [0, 0, 0], omega: 1.0 })); };
    const phaseCap = (k, en, zh, extra) => caption({ n: iA('Wind Tunnel', '风洞'), kick: k, en, zh, line: '', mono: true, extra });
    // every wing change makes FGalleria re-capture the car and re-solve its flow (≈ 0.1–0.2 s of main-thread work some
    // seconds later, on its slow-motion clock). The sweep is event-driven: change the wing, hold the camera still until
    // that solve has started and finished (the smoke only shows the new wing after it anyway), then fly to the next view.
    const hold = () => ccHold({ omega: 1.0 });
    const fx = { phase: null, seen: false, t0: 0 };
    const arm = (ph) => { fx.phase = ph; fx.seen = false; fx.t0 = SEQ.cur ? SEQ.cur.t : 0; };
    const settled = (ph) => (s) => {
      if (fx.phase !== ph) return false;
      const fi = g.flowInfo || {};
      if (fi.phase === 'solving' || fi.phase === 'capturing') fx.seen = true;
      return (fx.seen && fi.phase === 'ready' && s.t - fx.t0 > 1.4) || s.t - fx.t0 > 9;
    };
    seqStart({
      id: 'demo', scope: 'galleria', dur: 36,
      caption: { n: iA('Wind Tunnel', '风洞'), kick: iA('Three runs · 160 / 250 / 300 km/h', '三轮 · 160 / 250 / 300 km/h'), en: 'Run N° 541-67', zh: '试验编号 541-67', line: 'Smoke rake, rolling road, balance.', zhLine: '烟耙、移动路面、天平。' },
      watch: { ld: settled('ld'), hd: settled('hd'), ab: settled('ab') },
      start() { gal.viz = 'smoke'; g.setViz('smoke'); applyAO(); shotG('longSide', 2.6); },
      steps: [
        [2.7, () => { hold(); aero('LD'); setW(160); arm('ld'); phaseCap('LD · 1 / 3', 'Low drag · the wing sleeps flush', '低阻 · 尾翼平贴'); }],
        { after: 'ld', at: 1.0, fn: () => ccHold({ omega: 1.0, drift: [0, 0, 0.06], tdrift: [0, 0, 0.04] }) },
        { after: 'ld', at: 3.2, fn: () => { hold(); aero('HD'); setW(250); arm('hd'); phaseCap('HD · 2 / 3', 'High downforce · wing +14°, vanes open', '高下压力 · 尾翼 +14°，导流片开启'); } },
        { after: 'hd', at: 1.0, fn: () => shotG('threeQuarter', 2.6) },
        { after: 'hd', at: 5.8, fn: () => { hold(); aero('AB'); setW(300); arm('ab'); phaseCap('AB · 3 / 3', 'Air-brake · wing 58°', '空气刹车 · 尾翼 58°'); } },
        { after: 'ab', at: 1.0, fn: () => shotG('wakeHigh', 2.6) },
        { after: 'ab', at: 5.8, fn: () => { hold(); gal.viz = 'both'; g.setViz('both'); applyAO(); phaseCap('Cp', 'Pressure map and smoke', '压力图与烟流'); } },
        { after: 'ab', at: 6.6, fn: () => shotG('rearL', 2.6) },
        { after: 'ab', at: 12.2, fn: (s) => { s.done = true; } },
      ],
      tick() {
        const m = g.metrics || {};
        if (SEQ.cur && SEQ.cur.t > 1.8) captionLine(isZH
          ? `${fmtInt(num(m.windKmh, 0))} km/h · 下压力 ${fmtInt(num(m.downforceKg, 0))} kg · 阻力 ${fmtInt(num(m.dragN, 0))} N · Cd ${num(m.cd, 0).toFixed(2)} · 尾翼 ${num(gal.wing.angle, 0).toFixed(0)}°`
          : `${fmtInt(num(m.windKmh, 0))} km/h · downforce ${fmtInt(num(m.downforceKg, 0))} kg · drag ${fmtInt(num(m.dragN, 0))} N · Cd ${num(m.cd, 0).toFixed(2)} · wing ${num(gal.wing.angle, 0).toFixed(0)}°`);
      },
      finish() {
        setW(prev.wind); gal.viz = prev.viz; g.setViz(prev.viz); applyAO(); aero(prev.aero);
        UI.setState({ wind: prev.wind, viz: prev.viz, aero: prev.aero });
        setGalleriaCamera(prev.cam || 'threeQuarter');
      },
    });
  }
  // extra Galleria framings for the smoke (long lens along the flank, a high rear view down the wake)
  const GAL_SHOTS = {
    longSide: { position: [-8.2, 0.95, 0.3], target: [0, 0.68, 0.35], fov: 32, drift: [0, 0, 0.06] },
    threeQuarter: { position: [-4.6, 1.75, -5.2], target: [0, 0.62, 0.3], fov: 38, drift: [0.05, 0, 0.02] },
    wakeHigh: { position: [2.6, 2.9, 7.4], target: [0, 0.7, 1.6], fov: 38, drift: [-0.05, 0, 0] },
    upstream: { position: [2.2, 1.25, -9.5], target: [0, 0.7, 0], fov: 36, drift: [-0.04, 0, 0.05] },
    rearL: { position: [-5.6, 1.7, 3.0], target: [0, 0.58, 0.1], fov: 36, drift: [0.03, 0, -0.05] },
  };

  // ── Verniciatura wet-paint front: wraps FBody's paint shader (read-only use of body.materials.paint) ──
  const WIPE_OFF = 1e5; // front parked far behind the tail: every fragment reads "new paint"
  const wipeU = { z: { value: WIPE_OFF }, old: { value: new THREE.Color(0xd40000) }, oldMR: { value: new THREE.Vector2(0, 0.28) }, inv: { value: new THREE.Matrix4() } };
  const wipe = { t: -1, dur: 1.8, from: -2.75, to: 2.75 + 4.2 };
  function installPaintWipe() {
    const m = body && body.materials && body.materials.paint; if (!m || m.userData.fdWipe) return;
    const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey;
    m.userData.fdWipe = true;
    m.onBeforeCompile = function (sh, r) {
      if (typeof prev === 'function') prev.call(this, sh, r);
      sh.uniforms.uFdWipeZ = wipeU.z; sh.uniforms.uFdOld = wipeU.old; sh.uniforms.uFdOldMR = wipeU.oldMR; sh.uniforms.uFdInv = wipeU.inv;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vFdW;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFdW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vFdW;\nuniform float uFdWipeZ; uniform vec3 uFdOld; uniform vec2 uFdOldMR; uniform mat4 uFdInv;')
        .replace('#include <color_fragment>', `#include <color_fragment>
vec3 fdL = (uFdInv * vec4(vFdW, 1.0)).xyz;
float fdFront = uFdWipeZ + 0.05 * sin(fdL.y * 17.0 + fdL.x * 6.0 + uFdWipeZ * 3.1) + 0.03 * sin(fdL.x * 29.0 - fdL.y * 11.0 + uFdWipeZ * 1.7);
float fdNew = 1.0 - smoothstep(fdFront - 0.125, fdFront + 0.125, fdL.z);
float fdWet = fdNew * (1.0 - smoothstep(0.0, 4.2, fdFront - fdL.z));
diffuseColor.rgb = mix(uFdOld, diffuseColor.rgb, fdNew);
diffuseColor.rgb *= 1.0 - 0.18 * fdWet * (1.0 - smoothstep(0.0, 0.5, fdFront - fdL.z));`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(uFdOldMR.y, roughnessFactor, fdNew);\nroughnessFactor = mix(roughnessFactor, 0.05, fdWet);')
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = mix(uFdOldMR.x, metalnessFactor, fdNew);')
        .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\nmaterial.clearcoatRoughness = mix(material.clearcoatRoughness, 0.0, fdWet);\n#endif');
    };
    m.customProgramCacheKey = function () { return (typeof prevKey === 'function' ? prevKey.call(this) : '') + '|fdwipe1'; };
    m.needsUpdate = true;
  }
  function paintWipe(id, o = {}) {
    const m = body && body.materials && body.materials.paint;
    const P = S.paints.find((p) => p.id === id); if (!P) return;
    carLook.paint = id;
    if (!m || !m.userData.fdWipe || o.instant) { call(body, 'setPaint', id, !!o.instant); wipe.t = -1; wipeU.z.value = WIPE_OFF; return; }
    wipeU.old.value.copy(m.color); wipeU.oldMR.value.set(m.metalness, m.roughness);
    call(body, 'setPaint', id, true);
    wipe.t = 0; wipe.dur = num(o.dur, 1.6); wipeU.z.value = wipe.from;
    sfxSpray(wipe.dur);
  }
  function stepWipe(dt) {
    wipeU.inv.value.copy(carRoot.matrixWorld).invert(); // car-local frame for the shader, wherever the car is (Pista!)
    if (wipe.t < 0) { wipeU.z.value = WIPE_OFF; return; }
    wipe.t += dt;
    const speed = (2.75 * 2) / wipe.dur; // nose → tail in wipe.dur, then the wet sheen settles for 1.2 s behind the front
    wipeU.z.value = wipe.from + wipe.t * speed;
    if (wipeU.z.value >= wipe.to) { wipe.t = -1; wipeU.z.value = WIPE_OFF; }
  }

  // ── sound design layer: studio room tone, silk cover, transition air, paint mist (quiet; follows mute) ──
  const sfx = { ctx: null, out: null, noise: null, roomG: null, silk: [] };
  function sfxInit() {
    if (sfx.ctx) return true;
    const ctx = audio && audio.context; if (!ctx) return false;
    try {
      sfx.ctx = ctx;
      sfx.out = ctx.createGain(); sfx.out.gain.value = muted || hidden ? 0 : 1; sfx.out.connect(ctx.destination);
      const n = ctx.sampleRate * 3, buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
      let b = 0; for (let i = 0; i < n; i++) { const w = Math.random() * 2 - 1; b = 0.985 * b + 0.12 * w; d[i] = 0.55 * w + 0.45 * b; }
      sfx.noise = buf;
      // room tone: dark air of a big quiet studio (HVAC), ≈ −46 dBFS
      const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 240; lp.Q.value = 0.5;
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 28;
      sfx.roomG = ctx.createGain(); sfx.roomG.gain.value = 0;
      src.connect(lp); lp.connect(hp); hp.connect(sfx.roomG); sfx.roomG.connect(sfx.out); src.start();
      return true;
    } catch (e) { warnOnce('sfx', e); sfx.ctx = null; return false; }
  }
  function sfxUpdate() {
    if (!sfx.ctx && !sfxInit()) return;
    const t = sfx.ctx.currentTime;
    const want = muted || hidden ? 0 : 1;
    if (sfx.lastOut !== want) { sfx.lastOut = want; sfx.out.gain.setTargetAtTime(want, t, 0.08); }
    const room = mode === 'atelier' ? (phase === 'live' || phase === 'reveal' ? 0.16 : 0.1) : 0;
    if (sfx.lastRoom !== room) { sfx.lastRoom = room; sfx.roomG.gain.setTargetAtTime(room, t, 0.9); }
  }
  // a band-passed noise gesture: [[t, freq, gain], …] keyframes (linear ramps) starting at `at` (ctx seconds)
  function sfxGesture(at, keys, o = {}) {
    if (!sfx.ctx && !sfxInit()) return null;
    const ctx = sfx.ctx;
    try {
      const src = ctx.createBufferSource(); src.buffer = sfx.noise; src.loop = true; src.playbackRate.value = num(o.rate, 1);
      const bp = ctx.createBiquadFilter(); bp.type = o.type || 'bandpass'; bp.Q.value = num(o.q, 0.9);
      const g = ctx.createGain(); g.gain.value = 0;
      src.connect(bp); bp.connect(g); g.connect(sfx.out);
      const t0 = Math.max(ctx.currentTime + 0.01, at);
      bp.frequency.setValueAtTime(keys[0][1], t0); g.gain.setValueAtTime(0, t0);
      for (const [dt, f, a] of keys) { bp.frequency.linearRampToValueAtTime(f, t0 + dt); g.gain.linearRampToValueAtTime(a, t0 + dt); }
      const end = t0 + keys[keys.length - 1][0] + 0.05;
      src.start(t0, Math.random() * 2); src.stop(end + 0.1);
      src.onended = () => { try { g.disconnect(); } catch (e) { /* ignore */ } };
      return { src, g, end };
    } catch (e) { warnOnce('sfx gesture', e); return null; }
  }
  function sfxSilk(pullDuration = 4.6) { // lift → carry over the body → flick → settle (FReveal's pull keyframes at 4.6 s)
    if (!sfxInit()) return;
    const k = pullDuration / 4.6, t0 = sfx.ctx.currentTime + 0.02;
    sfxStopSilk();
    sfx.silk = [
      sfxGesture(t0, [[0, 260, 0], [0.45 * k, 520, 0.05], [0.7 * k, 700, 0.035], [2.2 * k, 1100, 0.045], [2.8 * k, 900, 0.02], [3.3 * k, 700, 0.01]], { q: 0.7 }),
      sfxGesture(t0 + 0.6 * k, [[0, 3200, 0], [0.25, 4200, 0.012], [1.2 * k, 5200, 0.018], [2.0 * k, 3800, 0.008], [2.3 * k, 3000, 0]], { q: 1.4, rate: 1.3 }),
      sfxGesture(t0 + 3.3 * k, [[0, 380, 0], [0.13, 1400, 0.12], [0.36, 2600, 0.05], [0.9, 900, 0.012], [1.3, 500, 0]], { q: 0.8 }),
      sfxGesture(t0 + 4.0 * k, [[0, 320, 0], [0.2, 300, 0.02], [0.9, 240, 0]], { q: 0.6 }),
    ].filter(Boolean);
  }
  function sfxStopSilk() { if (!sfx.ctx) return; const t = sfx.ctx.currentTime; for (const s of sfx.silk) { try { s.g.gain.cancelScheduledValues(t); s.g.gain.setTargetAtTime(0, t, 0.05); s.src.stop(t + 0.3); } catch (e) { /* ignore */ } } sfx.silk = []; }
  function sfxAir() { if (!sfxInit()) return; const t = sfx.ctx.currentTime; sfxGesture(t, [[0, 500, 0], [0.35, 1300, 0.035], [0.7, 2200, 0.02], [1.2, 700, 0]], { q: 0.7 }); }
  function sfxSpray(dur) { if (!sfxInit()) return; const t = sfx.ctx.currentTime; sfxGesture(t, [[0, 5200, 0], [0.25, 6000, 0.012], [dur, 6800, 0.01], [dur + 0.5, 6000, 0]], { q: 0.6, type: 'bandpass' }); }

  // ── per-frame director work (called at the start of every frame) ──
  function directorFrame(dt, dtW = dt) {
    stepCut(dtW);
    seqStep(dtW);
    stepWipe(dt);
    stepDuck(dt);
    if (mt.t >= 0) { mt.t += dt; if (mt.t > 1.35) { on(dir.mt, false); mt.t = -1; } }
    if (go.on && (mode !== 'pista' || cineActive() || photo)) { go.on = false; on(dir.go, false); } // never in a photo (its timer is held while paused)
    if (lapCard.t >= 0) { lapCard.t += dt; if (lapCard.t > 4.2 || mode !== 'pista') { on(dir.lap, false); lapCard.t = -1; } }
    if (invite.on) {
      invite.t += dt; if (dir.inv.classList.contains('on') && (invite.t < 0.5 || (clock.frame % 20) === 0)) placeInvite();
      if (invite.t > 9 && dir.inv.classList.contains('on')) on(dir.inv, false);
      if (engRunningAny() || mode !== 'atelier' || photo || at.mode === 'guida') hideInvite();
    }
    if (ph.on) { ph.t += dt; if (ph.t > 4.5 && !dir.ph.classList.contains('dim')) dir.ph.classList.add('dim'); }
    const seat = mode === 'atelier' && at.mode === 'guida' && !SEQ.cur && !photo && phase === 'live';
    if (seat !== !!dir.seatOn) { dir.seatOn = seat; on(dir.seat, seat); if (ui && ui.el) ui.el.classList.toggle('fd-seat', seat); refreshSeatStart(); }
    else if (seat && (clock.frame % 15) === 0) refreshSeatStart();
    sfxUpdate();
  }

  // ─────────────────────────────────── §15 debug API ───────────────────────────────────
  function compactState() {
    const v = vehicle ? vehicle.state : null;
    const P = scenes.pista;
    const o = { mode, phase, camera: mode === 'pista' ? pc.name : mode === 'galleria' ? gal.cam : (at.mode === 'guida' ? 'guida' : at.preset), paused, photo };
    if (v) {
      Object.assign(o, {
        pos: [v.position.x, v.position.y, v.position.z].map((x) => +x.toFixed(2)), speedKmh: +v.speedKmh.toFixed(1), gear: v.gear, rpm: Math.round(v.rpm),
        heading: +v.heading.toFixed(3), aero: v.aero.mode, wingDeg: +v.aero.wingDeg.toFixed(1), driveMode: v.driveMode, hybridMode: v.hybridMode, transmission: v.transmission,
        engineRunning: v.engineRunning, gLat: +v.gLat.toFixed(2), gLong: +v.gLong.toFixed(2), brakeTemp: v.wheels.map((w) => Math.round(w.brakeTemp)), recoveries: v.recoveries,
        nan: !isFinite(v.position.x + v.position.y + v.position.z + v.speed + v.rpm), time: +v.time.toFixed(2),
      });
    }
    if (P && v && mode === 'pista') {
      let loc = null; try { loc = P.locate(v.position.x, v.position.z, v.position.y); } catch (e) { loc = null; }
      o.lap = { n: lap.n, s: +lap.s.toFixed(1), d: loc ? +loc.d.toFixed(2) : null, hw: loc ? +loc.hw.toFixed(1) : null, active: lap.active, current: lap.active ? +(v.time - lap.start).toFixed(3) : 0, last: +lap.last.toFixed(3), best: +lap.best.toFixed(3), sector: lap.sector, corner: lap.corner };
    }
    o.engine = eng.state; o.atMode = at.mode; o.seq = SEQ.cur ? SEQ.cur.id : null; o.paint = carLook.paint; o.doors = carLook.doors; o.awake = carLook.awake;
    return o;
  }
  async function drive(seconds, input = 'auto', opts = {}) {
    if (mode !== 'pista') await requestMode('pista');
    if (!vehicle || !scenes.pista) return null;
    driving = true; frozen = false;
    const dt = num(opts.dt, 1 / 120), n = Math.max(1, Math.round(num(seconds, 1) / dt));
    const stats = { steps: 0, nan: 0, maxSpeed: 0, offTrack: 0, wallT: 0, lapsStart: lap.n };
    try {
      let k = 0;
      while (k < n) {
        const end = Math.min(n, k + 360);
        for (; k < end; k++) {
          const st = vehicle.state;
          const i0 = typeof input === 'function' ? input(st, k * dt) : input === 'auto' ? autopilot(dt, st) : input;
          vehicle.step(dt, i0 || {}, world);
          lapUpdate(dt); skidUpdate(); sanity(dt);
          const s2 = vehicle.state;
          if (!isFinite(s2.position.x + s2.position.y + s2.position.z + s2.speed)) { stats.nan++; resetToTrack(lap.s); }
          stats.maxSpeed = Math.max(stats.maxSpeed, s2.speedKmh);
          if (s2.wallHit > 0.05) stats.wallT += dt;
          if (k % 30 === 0) { try { const loc = scenes.pista.locate(s2.position.x, s2.position.z, s2.position.y); if (Math.abs(loc.d) > loc.hw + 0.5) stats.offTrack++; } catch (e) { /* ignore */ } }
          stats.steps++;
        }
        await sleep(0);
      }
    } finally { driving = false; frozen = opts.freeze !== false; }
    pc.snap = true;
    await afterFrames(3);
    return { ...compactState(), drive: { ...stats, maxSpeed: +stats.maxSpeed.toFixed(1), wallT: +stats.wallT.toFixed(2), laps: lap.n - stats.lapsStart } };
  }
  async function skipIntro() {
    // FUI swaps loader → intro card 650 ms after ready(); wait for it so its timer cannot re-open the intro
    for (let i = 0; i < 60 && ui && ui.getState && ui.getState().phase === 'loading'; i++) await sleep(50);
    if (phase === 'intro' || phase === 'loading') { skipReveal = true; UI.enter(); if (phase !== 'live') { skipReveal = false; finishReveal(true); } }
    else if (rev.active || phase === 'reveal') finishReveal(true);
    await afterFrames(2);
    return compactState();
  }
  // keep FUI's own widgets in step when an action arrives from outside the UI (debug API / automation)
  function syncUI(type, p) {
    const map = { paint: 'paint', caliper: 'caliper', rim: 'rim', doors: 'doors', lights: 'lights', livery: 'livery', bayLight: 'bayLight', mood: 'mood', engine: 'engine', driveMode: 'driveMode', hybridMode: 'hybridMode', transmission: 'transmission', aero: 'aero', wind: 'wind', viz: 'viz', yaw: 'yaw', mute: 'muted', quality: 'quality', autorotate: 'autorotate', photo: 'photo' };
    const k = map[type]; if (!k) return;
    if ((type === 'hybridMode' || type === 'driveMode') && vehicle) p = vehicle.state[type]; // the mode the car accepted (a refused ELETTRICO stays on the old one)
    try { UI.setState({ [k]: p }); } catch (e) { /* ignore */ }
  }
  window.__supercar = {
    setMode: (m) => requestMode(m).then(() => afterFrames(2)).then(() => mode),
    setCamera: (name) => { onAction('camera', name); return afterFrames(1).then(() => name); },
    action: (type, payload) => { onAction(type, payload, true); syncUI(type, payload); return compactState(); },
    setPaint: (id) => { onAction('paint', id); UI.setState({ paint: id }); return id; },
    drive, teleport: (s, o = {}) => { const go = () => { resetToTrack(s, o); frozen = o.freeze !== false; return afterFrames(2).then(compactState); }; return mode !== 'pista' ? requestMode('pista').then(go) : go(); },
    resume: () => { frozen = false; return compactState(); },
    state: compactState,
    reveal: () => playReveal().then(() => afterFrames(2)).then(() => compactState()),
    skipIntro,
    frames: (n) => afterFrames(n),
    look: (yaw = 0, pitch = 0) => { at.look.yaw = yaw; at.look.pitch = pitch; at.look.relT = performance.now() + 1e6; return [yaw, pitch]; },
    chapter: (a) => { onAction('chapter', a); return new Promise((res) => { const t0 = performance.now(); const f = () => { if ((!SEQ.cur && !rev.active && cut.t < 0 && !flight.active) || performance.now() - t0 > 40000) afterFrames(2).then(() => res(compactState())); else setTimeout(f, 100); }; setTimeout(f, 200); }); },
    skip: () => { const r = skipCinematic(); return afterFrames(2).then(() => ({ skipped: r, ...compactState() })); },
    demo: () => { seqGalleriaDemo(); return compactState(); },
    programs: () => progTrack.log.slice(),
    lapCard: (n = 3, t = 76.194, best = true, prev = 77.666) => { showLapCard(n, t, best, prev); return true; },
    hitches: (reset) => { const l = hitch.list.slice(); if (reset) hitch.list.length = 0; return l; },
    get flight() { return { active: flight.active, i: flight.i, t: +flight.t.toFixed(2), n: flight.segs.length, at: at.mode, cut: +cut.t.toFixed(2) }; },
    get seq() { return SEQ.cur ? { id: SEQ.cur.id, t: +SEQ.cur.t.toFixed(2), marks: { ...SEQ.cur.marks } } : null; },
    hold: (px, py, pz, tx, ty, tz, fov, near = 0.02) => { cancelFlight(); at.mode = 'hold'; if (controls) controls.enabled = false; camera.position.set(px, py, pz); view.target.set(tx, ty, tz); camera.fov = fov; camera.near = near; camera.lookAt(view.target); UI.cinematic(true); return afterFrames(2).then(compactState); },
    cam: (px, py, pz, tx, ty, tz, fov) => { cancelFlight(); camera.position.set(px, py, pz); view.target.set(tx, ty, tz); if (fov) camera.fov = fov; camera.lookAt(view.target); if (controls) { controls.target.copy(view.target); controls.update(); } at.idle = -1e9; return compactState(); },
    get vehicle() { return vehicle; }, get body() { return body; }, get wheels() { return wheels; }, get mech() { return mech; }, get audio() { return audio; }, get ui() { return ui; },
    get R() { return R; }, get scenes() { return scenes; }, get camera() { return camera; }, get controls() { return controls; }, get carRoot() { return carRoot; }, get cover() { return rv; },
    get lap() { return { ...lap }; }, get lod() { return { tier: lod.tier, far: lod.tier === 2 }; }, get pc() { return pc; }, los: (i) => { const P = scenes.pista; return P ? losClear(tvLens(P.cameras[i], carRoot.position, V3()), carRoot.position) : null; }, get gal() { return gal; }, get at() { return at; },
    memory: () => (renderer ? { ...renderer.info.memory, programs: renderer.info.programs ? renderer.info.programs.length : 0 } : null),
    boot: () => bootT.marks.slice(), get galPrep() { return { solved: galPrep.solved, drawn: galPrep.drawn, busy: !!galPrep.running }; },
  };
  window.__stats = () => ({ ...(R ? R.stats() : {}), mode, phase, physicsMs: +physicsMs.toFixed(3), memory: renderer ? { ...renderer.info.memory } : null });

  boot().catch((e) => { console.warn('[main] boot failed', e); fxShow(iA('Start-up failed', '启动失败'), 'Start-up failed · ' + (e && e.message)); });
})();