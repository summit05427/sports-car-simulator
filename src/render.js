import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { BokehPass } from 'three/addons/postprocessing/BokehPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

// ════════════════════════════════ render.js (FRender) ════════════════════════════════

// FRender — renderer + post-processing pipeline.
//   [GTAO (ultra/high): computed first, multiplied in during the scene draw before the see-through objects]
//   → RenderPass (scene into its own HalfFloat MSAA target, copied into the single-sampled chain)
//   → UnrealBloom (high threshold, input clamped: see BLOOM_MAX_L) → Bokeh (photo mode)
//   → OutputPass (tone mapping + sRGB) → LensPass (chromatic aberration, vignette, film grain, dither, speed blur).
// Tone mapper chosen by evidence (see test/atelier.test.js 'tm' comparison): Khronos PBR Neutral keeps Rosso Corsa
// on hue (no orange drift, no pink/desaturation) while still rolling off speculars; AgX/ACES are selectable.
// Quality hints for other modules are published on `renderer.__fq` = { level, reflScale, envSize, shadowSize, scale }.
// The starting level comes from the GPU class; under sustained load the adaptive loop first lowers the render scale,
// then steps whole levels (high → medium → low), probes back up when the load is gone, and calls
// R.onQualityChange(level) after each automatic level step. The load signal is the GPU time of R.render when timer
// queries work, else the rAF interval (see "adaptive resolution + quality ladder").
// After a WebGL context restore the post chain is rebuilt: targets made for the lost context are dropped, never disposed.
export const FRender = (() => {
  const TONE = {
    neutral: THREE.NeutralToneMapping,
    agx: THREE.AgXToneMapping,
    aces: THREE.ACESFilmicToneMapping,
    linear: THREE.LinearToneMapping,
  };
  const DEFAULT_TONE = 'neutral';

  // per-level settings. pr = pixel-ratio cap; samples = MSAA on the scene target; aoScale = GTAO resolution factor.
  // envSize is a shader parameter (every PBR program depends on it): it is the same on every level below ultra, so an
  // automatic step never rebuilds programs.
  const QUALITY = {
    ultra: { pr: 2.0, samples: 4, ao: true, aoScale: 0.5, aoSamples: 16, bloom: true, shadow: 4096, reflScale: 0.75, envSize: 512 },
    high: { pr: 1.5, samples: 4, ao: true, aoScale: 0.5, aoSamples: 12, bloom: true, shadow: 2048, reflScale: 0.5, envSize: 256 },
    medium: { pr: 1.25, samples: 2, ao: false, aoScale: 0.5, aoSamples: 8, bloom: true, shadow: 2048, reflScale: 0.5, envSize: 256 },
    low: { pr: 1.0, samples: 0, ao: false, aoScale: 0.5, aoSamples: 8, bloom: false, shadow: 1024, reflScale: 0.35, envSize: 256 },
  };
  const LADDER = ['low', 'medium', 'high']; // levels the adaptive loop may step between (ultra is only ever chosen)
  const HIDPI_CAP = 1.25; // on dpr ≥ 2 screens the effective pixel ratio below ultra is capped here (medium: 1.0)
  const RESIZE_SETTLE_MS = 150; // a resize is applied once the container size has been stable this long (and 2 frames)

  // Starting level from the GPU class (renderer string) and, on hi-dpi screens, the canvas size at 'high'.
  // Integrated / mobile GPUs and a masked or unknown renderer start at medium, software rasterisers at low.
  function initialLevel(renderer, dpr, w, h) {
    let gpu = '';
    try {
      const gl = renderer.getContext();
      gpu = String(gl.getParameter(gl.RENDERER) || '');
      // Chromium / WebKit mask RENDERER; Firefox returns the real one (and deprecates the debug extension)
      if (!gpu || /^(WebKit WebGL|Mozilla)$/i.test(gpu)) {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        if (ext) gpu = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || gpu);
      }
    } catch (e) { gpu = ''; }
    let l = 'high';
    if (/SwiftShader|llvmpipe|Software/i.test(gpu)) l = 'low';
    else if (!gpu || /^(WebKit WebGL|Mozilla|WebKit)$/i.test(gpu)) l = 'medium'; // masked: nothing says it is a big GPU
    else if (/Intel|Iris|UHD|Mali|Adreno|PowerVR|Apple GPU|Apple M1(?! (Pro|Max|Ultra))|Apple M2(?! (Pro|Max|Ultra))|Radeon(\(TM\))? Graphics|Radeon (Vega|\d{3}M)|Vega \d|GeForce MX/i.test(gpu)) l = 'medium';
    else if (dpr >= 2 && w * h * HIDPI_CAP * HIDPI_CAP > 3e6) l = 'medium';
    console.info(`[FRender] GPU "${gpu || 'unknown'}" -> quality ${l}`);
    return l;
  }

  // Final "lens" pass: runs AFTER OutputPass, so it works on display-referred (sRGB) values.
  const LensShader = {
    name: 'FRender.LensShader',
    uniforms: {
      tDiffuse: { value: null },
      uRes: { value: new THREE.Vector2(1, 1) },
      uTime: { value: 0 },
      uVignette: { value: 0.32 },
      uCA: { value: 0.0022 },
      uGrain: { value: 0.022 },
      uBlur: { value: 0 },
    },
    vertexShader: /* glsl */`
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform sampler2D tDiffuse;
      uniform vec2 uRes;
      uniform float uTime, uVignette, uCA, uGrain, uBlur;
      varying vec2 vUv;
      float hash13(vec3 p3) { p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
      void main() {
        vec2 uv = vUv;
        vec2 d = uv - 0.5;
        float aspect = uRes.x / max(uRes.y, 1.0);
        vec2 da = d * vec2(aspect, 1.0);
        float r2 = dot(da, da);
        // lateral chromatic aberration: grows with r^2 towards the frame edge (real lens behaviour)
        vec2 caOff = d * uCA * r2 * 2.0;
        vec3 col;
        col.r = texture2D(tDiffuse, uv - caOff).r;
        col.g = texture2D(tDiffuse, uv).g;
        col.b = texture2D(tDiffuse, uv + caOff).b;
        float fr = floor(uTime * 30.0);
        // optional radial speed blur (zoom blur towards the frame centre)
        if (uBlur > 0.001) {
          vec3 acc = col;
          float k = uBlur * 0.045 * smoothstep(0.05, 0.6, length(da));
          // per-pixel jitter (interleaved gradient noise, stepped with the grain clock): each tap lands anywhere in its
          // 1/7 stratum instead of on a fixed offset, so a hard edge smears into a gradient rather than 8 ghost copies
          float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy + 5.588238 * mod(fr, 64.0), vec2(0.06711056, 0.00583715))));
          for (int i = 1; i < 8; i++) {
            float s = (float(i) - j) / 7.0 * k;
            acc += texture2D(tDiffuse, uv - d * s).rgb;
          }
          col = acc / 8.0;
        }
        // optical vignette (cos^4-ish falloff, gentle)
        float v = 1.0 - smoothstep(0.18, 1.05, r2 * 1.35);
        col *= mix(1.0, v, uVignette);
        // film grain — luminance-dependent (strongest in shadows / mids), temporally varying, triangular PDF
        float n = hash13(vec3(gl_FragCoord.xy, fr)) + hash13(vec3(gl_FragCoord.xy + 71.3, fr + 3.1)) - 1.0;
        float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
        col += n * uGrain * (0.25 + 0.75 * (1.0 - smoothstep(0.0, 0.8, l)));
        // 8-bit dither to kill banding in dark studio gradients
        col += (hash13(vec3(gl_FragCoord.xy * 1.7, fr * 1.3 + 9.0)) - 0.5) / 255.0;
        gl_FragColor = vec4(max(col, 0.0), 1.0);
      }`,
  };

  // Bloom input clamp (linear luminance, before exposure). A sun glint off a near-mirror surface (the windscreen, low
  // Pista sun) is a few pixels at L ≈ 1 000–2 800, ~50× the sun disc itself (≈ 56): a few pixels that bright made a
  // bloom blob larger than the sun's own. The highest emitters measured stay under the clamp (sun disc ≈ 56, lamps and
  // studio lightformers ≤ 13 in the Atelier); only such hot specks lose bloom energy. Their own pixels are unchanged.
  const BLOOM_MAX_L = 64;
  const clampBloomInput = (bloom) => {
    const m = bloom.materialHighPassFilter, a = 'uniform float smoothWidth;', b = 'gl_FragColor = mix( outputColor, texel, alpha );';
    if (!m.fragmentShader.includes(a) || !m.fragmentShader.includes(b)) { console.warn('[FRender] bloom clamp: high-pass shader not recognised'); return; }
    bloom.highPassUniforms.maxLuminance = { value: BLOOM_MAX_L }; // the material's uniforms object
    m.fragmentShader = m.fragmentShader.replace(a, a + '\n\t\tuniform float maxLuminance;')
      .replace(b, 'texel.rgb *= min( 1.0, maxLuminance / max( v, 1e-4 ) );\n\t\t\t' + b);
    m.needsUpdate = true;
  };

  // `?debug` in the page URL turns three's shader error checks back on (see create)
  const debugShaders = () => { try { return new URLSearchParams(location.search).has('debug'); } catch (e) { return false; } };

  function create({ container } = {}) {
    container = container || document.body;
    const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false, alpha: false, depth: true });
    // three's shader checks call getProgramInfoLog / getShaderInfoLog on a program's first use; in Chromium / ANGLE each
    // blocks 50–110 ms even after compileAsync has resolved (mode-switch hitches). Off in production, on with ?debug
    renderer.debug.checkShaderErrors = debugShaders();
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = TONE[DEFAULT_TONE];
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap; // r186: PCFSoftShadowMap was removed; PCF is Vogel-disk soft with shadow.radius
    renderer.info.autoReset = false;
    renderer.setClearColor(0x000000, 1);
    renderer.domElement.style.display = 'block';
    container.appendChild(renderer.domElement);
    const gl = renderer.getContext();
    const render0 = renderer.render; // replaced by a profiler → its own timer queries, which cannot nest with ours

    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 3));
    const size = { w: 1, h: 1 }; // CSS size the GPU buffers are allocated for
    const want = { w: 1, h: 1, t: 0, dirty: false, quiet: 0 }; // latest observed container size (applied by render() once settled)
    const readSize = () => {
      want.w = Math.max(1, Math.floor(container.clientWidth || window.innerWidth || 1));
      want.h = Math.max(1, Math.floor(container.clientHeight || window.innerHeight || 1));
      want.t = performance.now(); want.dirty = true; want.quiet = 0;
    };
    readSize();
    size.w = want.w; size.h = want.h; want.dirty = false;

    let level = initialLevel(renderer, dpr, size.w, size.h);
    let ceiling = level; // the chosen level (heuristic or setQuality): automatic steps never go above it
    let q = QUALITY[level];
    let dynScale = 1.0; // adaptive resolution multiplier (post targets only; the canvas keeps basePr)
    // below ultra, hi-dpi screens get at most HIDPI_CAP (medium: 1.0, i.e. CSS pixels)
    const basePr = () => { const p = Math.min(dpr, q.pr); return (dpr >= 2 && level !== 'ultra') ? Math.min(p, level === 'medium' ? 1.0 : HIDPI_CAP) : p; };
    const pixelRatio = () => Math.max(0.5, basePr() * dynScale);
    renderer.setDrawingBufferSize(size.w, size.h, basePr());

    const dummyScene = new THREE.Scene();
    const dummyCam = new THREE.PerspectiveCamera(40, size.w / size.h, 0.1, 200);
    let curScene = null, curCam = null;
    let aoWanted = true, bloomWanted = true; // what the modes asked for (a level change must not override it)
    const alloc = { cw: 0, ch: 0, bw: 0, bh: 0 }; // what the canvas and the post targets are allocated for

    // ── post pipeline. Built here and again after a WebGL context restore: the GL objects of the old targets died with
    //    the lost context, so the old targets are dropped, never disposed (a dispose would delete names that do not
    //    belong to the new context). The look (bloom, AO, DOF, lens settings) carries over from `prev`. ──
    let composer, sceneRT, renderPass, gtao, bloom, bokeh, output, lens, passes;
    let mainCalls = 0, mainTris = 0; // the scene render only
    function buildPipeline(prev) {
      const bw = Math.max(1, Math.round(size.w * pixelRatio())), bh = Math.max(1, Math.round(size.h * pixelRatio()));
      // composer ping-pong targets: HalfFloat, single-sampled (every post pass writes and reads them)
      const rt = new THREE.WebGLRenderTarget(bw, bh, { type: THREE.HalfFloatType, samples: 0, depthBuffer: true, stencilBuffer: false });
      rt.texture.name = 'FRender.hdr';
      composer = new EffectComposer(renderer, rt);
      composer._pixelRatio = 1; // composer sizes are device pixels: one setSize = one reallocation
      // MSAA only where it matters: the scene renders into its own multisampled target (resolved at the end of that
      // render call, depth not resolved), then one copy puts it at the head of the post chain
      sceneRT = new THREE.WebGLRenderTarget(bw, bh, { type: THREE.HalfFloatType, samples: q.samples, depthBuffer: true, stencilBuffer: false, resolveDepthBuffer: false });
      sceneRT.texture.name = 'FRender.scene';

      // main pass: scene → sceneRT (MSAA) → copy into the composer's read buffer; without MSAA straight into it
      renderPass = new RenderPass(dummyScene, dummyCam);
      const rpRender = renderPass.render.bind(renderPass), rp = renderPass;
      const copyPass = composer.copyPass; // CopyShader, NoBlending
      copyPass.material.depthTest = false; copyPass.material.depthWrite = false;
      renderPass.render = (r, w, rd, dt, mask) => {
        const ms = sceneRT.samples > 0 && !rp.renderToScreen, ao = gtao.enabled;
        if (ao) gtao.render(r, null, null); // this frame's AO first (output Off; wrapPrepass hides the see-through objects)
        const c0 = renderer.info.render.calls, t0 = renderer.info.render.triangles;
        if (ao) renderWithAO(r, rpRender, w, ms ? sceneRT : rd, dt, mask);
        else rpRender(r, w, ms ? sceneRT : rd, dt, mask);
        mainCalls = renderer.info.render.calls - c0; mainTris = renderer.info.render.triangles - t0;
        if (ms) copyPass.render(r, rd, sceneRT);
      };
      composer.addPass(renderPass);

      // GTAO is not a composer pass: the render pass runs it before the scene draw (see "AO before the see-through pass")
      const pg = prev && prev.gtao;
      gtao = new GTAOPass(dummyScene, dummyCam, size.w, size.h);
      gtao.output = GTAOPass.OUTPUT.Off; // AO only; renderWithAO multiplies it into the scene target
      gtao.blendIntensity = pg ? pg.blendIntensity : 0.85;
      gtao.updateGtaoMaterial({ radius: pg ? pg.gtaoMaterial.uniforms.radius.value : 0.32, distanceExponent: 1.4, thickness: 1.2, scale: 1.0, samples: q.aoSamples, distanceFallOff: 1.0, screenSpaceRadius: false });
      gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
      gtao.enabled = q.ao && aoWanted;
      wrapPrepass(gtao);
      // GTAO at a fraction of the composer size (it is denoised & blended, full res is wasted fill-rate)
      const gtaoSetSize = gtao.setSize.bind(gtao);
      gtao.setSize = (w, h) => gtaoSetSize(Math.max(2, Math.round(w * q.aoScale)), Math.max(2, Math.round(h * q.aoScale)));
      gtao.setSize(bw, bh);

      const pb = prev && prev.bloom;
      bloom = new UnrealBloomPass(new THREE.Vector2(size.w, size.h), pb ? pb.strength : 0.07, pb ? pb.radius : 0.22, pb ? pb.threshold : 3.5);
      bloom.enabled = q.bloom && bloomWanted;
      clampBloomInput(bloom);
      composer.addPass(bloom);

      const pd = prev && prev.bokeh && prev.bokeh.uniforms;
      bokeh = new BokehPass(dummyScene, dummyCam, pd ? { focus: pd.focus.value, aperture: pd.aperture.value, maxblur: pd.maxblur.value } : { focus: 6.0, aperture: 0.0025, maxblur: 0.010 });
      bokeh.enabled = prev ? prev.bokeh.enabled : false;
      wrapPrepass(bokeh);
      composer.addPass(bokeh);

      output = new OutputPass();
      composer.addPass(output);

      lens = new ShaderPass(LensShader);
      if (prev) { for (const k of ['uVignette', 'uCA', 'uGrain', 'uBlur', 'uTime']) lens.uniforms[k].value = prev.lens.uniforms[k].value; lens.enabled = prev.lens.enabled; }
      lens.uniforms.uRes.value.set(bw, bh);
      composer.addPass(lens);

      passes = { render: renderPass, gtao, bloom, bokeh, output, lens };
      alloc.bw = bw; alloc.bh = bh;
      curScene = null; curCam = null; // render() binds the scene and camera to the new passes
    }

    // GTAO / Bokeh re-render the scene with override materials: hide transparent & haze objects so they don't
    // write fake occluders (glass, light shafts, dust) into the normal/depth buffers.
    const hidden = [];
    const hideForPrepass = (scene) => {
      scene.traverseVisible((o) => {
        if (!o.isMesh && !o.isPoints && !o.isLine && !o.isSprite) return;
        const m = o.material;
        const tr = Array.isArray(m) ? m.some(x => x && (x.transparent || x.userData?.noAO)) : (m && (m.transparent || m.userData?.noAO));
        if (tr || o.userData.noAO || o.isPoints || o.isSprite) hidden.push(o);
      });
      for (const o of hidden) o.visible = false;
    };
    const restorePrepass = () => { for (const o of hidden) o.visible = true; hidden.length = 0; };
    // The RenderPass refreshes this frame's shadow maps (after GTAO, before Bokeh): the override-material prepasses must
    // not draw them (they don't even sample them).
    const wrapPrepass = (pass) => {
      const orig = pass.render.bind(pass);
      pass.render = (r, w, rd, dt, mask) => {
        const au = renderer.shadowMap.autoUpdate;
        renderer.shadowMap.autoUpdate = false;
        hideForPrepass(pass.scene);
        try { orig(r, w, rd, dt, mask); } finally { restorePrepass(); renderer.shadowMap.autoUpdate = au; }
      };
    };

    // ── AO before the see-through pass ──
    // GTAO is multiplied onto what lies under the see-through surfaces, never onto them. With AO on, the AO of the frame
    // is computed first (its prepass does not need the colour pass), then the scene is drawn in ONE pass with a full-screen
    // quad that multiplies the AO into the target, placed in the transparent list after the decals (transparent +
    // polygonOffset: liveries, contact shadow, caliper script, skids: they keep the AO of the surface they lie on) and
    // before every other transparent object (glass, lamp lenses, haze, smoke, dust, glows). Before, the half-resolution
    // AO of the cabin behind the glass was printed onto the glass's reflections as stair-stepped dark contours.
    // One scene draw, as before: a second draw of the late objects after the AO pass (other targets, an MSAA resolve in
    // between) lost the depth buffer's early rejection and cost +2.3 ms of glass shading in a windscreen close-up.
    const isLate = (o) => {
      const m = o.material;
      if (Array.isArray(m)) return m.some((x) => x && x.transparent && !x.polygonOffset);
      return !!(m && m.transparent && !m.polygonOffset);
    };
    const aoQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      name: 'FRender.aoMultiply',
      uniforms: { tAO: { value: null }, uIntensity: { value: 1 } },
      vertexShader: /* glsl */`varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      // GTAOBlendShader's output, multiplied into the target (dst × src) by the blend state. Unoccluded pixels (factor
      // within 0.3 % of 1) are discarded: the blend into the 4× MSAA target is a read-modify-write of every sample
      fragmentShader: /* glsl */`uniform sampler2D tAO; uniform float uIntensity; varying vec2 vUv;
        void main() { vec4 t = texture2D(tAO, vUv); vec3 f = mix(vec3(1.0), t.rgb, uIntensity); if (min(f.r, min(f.g, f.b)) > 0.997) discard; gl_FragColor = vec4(f, t.a); }`,
      transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation, blendSrc: THREE.DstColorFactor, blendDst: THREE.ZeroFactor,
      blendEquationAlpha: THREE.AddEquation, blendSrcAlpha: THREE.DstAlphaFactor, blendDstAlpha: THREE.ZeroFactor,
    }));
    aoQuad.name = 'FRender.aoQuad'; aoQuad.frustumCulled = false; aoQuad.matrixAutoUpdate = false; aoQuad.layers.enableAll();
    // three's own transparent order (reversePainterSortStable) inside each group: decals, then the AO quad, then the rest
    const rank = (o) => (o === aoQuad ? 1 : isLate(o) ? 2 : 0);
    const lateSort = (a, b) => {
      const ra = rank(a.object), rb = rank(b.object);
      if (ra !== rb) return ra - rb;
      if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder;
      if (a.renderOrder !== b.renderOrder) return a.renderOrder - b.renderOrder;
      if (a.z !== b.z) return b.z - a.z;
      return a.id - b.id;
    };
    const renderWithAO = (r, rpRender, w, target, dt, mask) => {
      const scene = renderPass.scene;
      aoQuad.material.uniforms.tAO.value = gtao.gtaoMap; aoQuad.material.uniforms.uIntensity.value = gtao.blendIntensity;
      scene.children.push(aoQuad); // listed for this draw only (never add(): no parent, no events)
      r.setTransparentSort(lateSort);
      try { rpRender(r, w, target, dt, mask); }
      finally {
        r.setTransparentSort(null);
        const i = scene.children.lastIndexOf(aoQuad); if (i >= 0) scene.children.splice(i, 1);
      }
    };
    buildPipeline(null);

    // ── state ──
    const shadowApplied = new WeakMap(); // scene -> shadow size applied
    const publishHints = () => {
      renderer.__fq = { level, reflScale: q.reflScale, envSize: q.envSize, shadowSize: q.shadow, scale: dynScale, pixelRatio: pixelRatio() };
    };
    publishHints();

    // One allocation per real change: the canvas follows the level's pixel ratio; the post targets (composer, its passes
    // and the MSAA scene target) follow the adaptive scale too — CSS stretches the canvas, the last pass upsamples.
    const applySize = () => {
      const cpr = basePr(), pr = pixelRatio();
      const cw = Math.round(size.w * cpr), ch = Math.round(size.h * cpr);
      if (cw !== alloc.cw || ch !== alloc.ch) { renderer.setDrawingBufferSize(size.w, size.h, cpr); alloc.cw = cw; alloc.ch = ch; }
      const bw = Math.max(1, Math.round(size.w * pr)), bh = Math.max(1, Math.round(size.h * pr));
      if (bw !== alloc.bw || bh !== alloc.bh) { composer.setSize(bw, bh); sceneRT.setSize(bw, bh); gtao.setSize(bw, bh); alloc.bw = bw; alloc.bh = bh; }
      lens.uniforms.uRes.value.set(bw, bh);
      publishHints();
    };
    // the camera always matches the displayed (CSS) aspect, also while a resize waits to be applied
    const syncAspect = (camera) => {
      const a = want.w / want.h;
      if (camera && camera.isPerspectiveCamera && camera.aspect !== a) { camera.aspect = a; camera.updateProjectionMatrix(); }
      bokeh.uniforms.aspect.value = a;
    };

    const setSamples = (s) => { if (sceneRT.samples !== s) { sceneRT.samples = s; sceneRT.dispose(); } };

    // A shadow map set up before a context loss still carries the lost context's bookkeeping (renderer.properties of
    // that context) and its dispose listener: forget that bookkeeping first, so dispose() frees only what the current
    // context owns. A cube target cannot be forgotten that way; it is only dropped.
    const lostProps = [];
    const disposeTarget = (t) => {
      const stale = lostProps.filter((p) => p.has(t));
      if (stale.length && t.isWebGLCubeRenderTarget) return;
      for (const p of stale) { p.remove(t); for (const x of t.textures) p.remove(x); if (t.depthTexture) p.remove(t.depthTexture); }
      t.dispose();
    };
    const applyShadowQuality = (scene) => {
      if (shadowApplied.get(scene) === q.shadow) return;
      shadowApplied.set(scene, q.shadow);
      scene.traverse((o) => {
        if (!o.isLight || !o.castShadow || !o.shadow || o.userData.fixedShadow) return;
        const s = Math.max(256, Math.min(8192, Math.round(q.shadow * (o.userData.shadowScale || 1))));
        if (o.shadow.mapSize.x !== s) {
          o.shadow.mapSize.set(s, s);
          if (o.shadow.map) { disposeTarget(o.shadow.map); o.shadow.map = null; }
        }
      });
    };

    function applyLevel(l) {
      level = l; q = QUALITY[l]; dynScale = 1;
      setSamples(q.samples);
      gtao.enabled = q.ao && aoWanted;
      gtao.updateGtaoMaterial({ samples: q.aoSamples });
      bloom.enabled = q.bloom && bloomWanted;
      applySize();
      if (curScene) { shadowApplied.delete(curScene); applyShadowQuality(curScene); }
    }

    // ── adaptive resolution + quality ladder ──
    // Load signal: the GPU time of R.render when EXT_disjoint_timer_query_webgl2 delivers results (so CPU-bound frames
    // step nothing): p50 > 13 ms for 2 s steps down; p90 < 7 ms for 8 s steps a level up (below full resolution: room
    // for a larger scale predicted to stay ≤ 12 ms, cost ∝ pixels). Without the extension, the rAF interval: > 42 fps
    // budget steps down, vsync-locked 60 Hz steps up, and neither while R.render's own CPU time is ≥ 80 % of the interval.
    // Intervals are capped at 100 ms, not skipped, so a 5–8 fps device adapts too, and intervals over 90 ms for 1.5 s
    // (the 40th percentile, so every-other-frame hitches do not count) step a whole level at once whatever the cause.
    // Every step up is a probe: if the load is back within 3 s it is undone, and the next probe waits twice as long
    // (10 → 20 → 40 s …) and at least a minute after the failure, so a constant load costs at most one up/down cycle
    // per minute. setQuality resets the back-off.
    const GPU_OVER = 13, GPU_UNDER = 7; // ms
    let adaptive = true;
    let ftEma = 16.7, cpuEma = 0, lastNow = 0, coolUntil = 0, slowFor = 0, fastFor = 0, lvlSlow = 0, lvlFast = 0;
    const fpsWin = { n: 0, t: 0, fps: 60 };
    const ivl = { t: [], d: [], t0: 0 }; // capped frame intervals of the last 2 s, collected since t0 (the last reset)
    const probe = { t: 0, scale: 0, fails: 0, failT: -Infinity }; // step up under watch (scale: what a resolution probe undoes to)
    let gpuP50 = null;
    const sorted = (ts, vs, since) => { const a = []; for (let i = 0; i < ts.length; i++) if (ts[i] >= since) a.push(vs[i]); return a.sort((x, y) => x - y); };
    const at = (a, p) => a[Math.min(a.length - 1, Math.floor(p * a.length))];

    // GPU time: one TIME_ELAPSED query around each composer.render, read back a few frames later. Skipped while a
    // profiler wraps renderer.render (its own timer queries cannot nest with ours); dropped if results never arrive.
    const gt = { ext: null, pool: [], pend: [], t: [], ms: [] };
    const timerInit = () => {
      gt.ext = null; gt.pool.length = 0; gt.pend.length = 0; gt.t.length = 0; gt.ms.length = 0; // a lost context's queries are dropped, never deleted
      try { gt.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2'); } catch (e) { gt.ext = null; }
    };
    timerInit();
    const gpuBegin = () => {
      const ext = gt.ext;
      if (!ext || renderer.render !== render0 || gt.pend.length > 8 || gl.isContextLost() || gl.getQuery(ext.TIME_ELAPSED_EXT, gl.CURRENT_QUERY)) return null;
      const qy = gt.pool.pop() || gl.createQuery();
      gl.beginQuery(ext.TIME_ELAPSED_EXT, qy);
      return qy;
    };
    const gpuEnd = (qy, now) => {
      if (!qy || !gt.ext) return;
      if (gl.getQuery(gt.ext.TIME_ELAPSED_EXT, gl.CURRENT_QUERY) !== qy) { gt.ext = null; return; } // another timer ended ours
      gl.endQuery(gt.ext.TIME_ELAPSED_EXT);
      gt.pend.push({ q: qy, t: now });
    };
    const gpuPoll = (now) => {
      const ext = gt.ext; if (!ext) return;
      let disjoint = null;
      while (gt.pend.length && gl.getQueryParameter(gt.pend[0].q, gl.QUERY_RESULT_AVAILABLE)) {
        const p = gt.pend.shift();
        if (disjoint === null) disjoint = !!gl.getParameter(ext.GPU_DISJOINT_EXT); // results of a disjoint period are void
        if (!disjoint) { gt.t.push(p.t); gt.ms.push(gl.getQueryParameter(p.q, gl.QUERY_RESULT) / 1e6); }
        gt.pool.push(p.q);
      }
      if (gt.pend.length && now - gt.pend[0].t > 2000) gt.ext = null; // no results: the interval signal takes over
      while (gt.t.length && now - gt.t[0] > 1000) { gt.t.shift(); gt.ms.shift(); }
    };

    const resetAdapt = (cd, now = performance.now()) => {
      slowFor = 0; fastFor = 0; lvlSlow = 0; lvlFast = 0; probe.t = 0;
      coolUntil = Math.max(coolUntil, now + cd * 1000);
      ivl.t.length = 0; ivl.d.length = 0; ivl.t0 = now;
    };
    // any step down while a probe is under watch means the probe failed
    const downed = (now) => { if (probe.t && now - probe.t < 3000) { probe.fails++; probe.failT = now; } probe.t = 0; };
    const stepLevel = (l, now) => {
      if (LADDER.indexOf(l) < LADDER.indexOf(level)) downed(now);
      applyLevel(l);
      resetAdapt(2.0, now);
      console.info(`[FRender] adaptive quality -> ${l}`);
      if (typeof R.onQualityChange === 'function') { try { R.onQualityChange(level); } catch (e) { /* a UI hook must not stop rendering */ } }
    };
    const setScale = (s, now, cd) => {
      if (s < dynScale) downed(now);
      dynScale = s; slowFor = 0; fastFor = 0; coolUntil = now + cd * 1000; applySize();
    };
    const adapt = (dc, now) => {
      const dtS = dc / 1000;
      ivl.t.push(now); ivl.d.push(dc);
      while (ivl.t.length && now - ivl.t[0] > 2000) { ivl.t.shift(); ivl.d.shift(); }
      gpuPoll(now);
      const ga = sorted(gt.t, gt.ms, Math.max(now - 1000, ivl.t0, probe.t)); // the last second, since the last step
      const gpu = ga.length >= 3 && ga[ga.length - 1] > 0.05 ? { p50: at(ga, 0.5), p90: at(ga, 0.9) } : null; // all ~0: a timer that does not measure
      gpuP50 = gpu ? gpu.p50 : null;
      if (!adaptive) return;
      const li = LADDER.indexOf(level), ci = LADDER.indexOf(ceiling);
      // ≤ 11 fps for 1.5 s: a whole level down at once (and no step up while it lasts)
      const va = (ftEma > 50 && now - ivl.t0 >= 1500) ? sorted(ivl.t, ivl.d, now - 1500) : null;
      const verySlow = !!va && va.length >= 3 && va[Math.floor(0.4 * (va.length - 1))] > 90; // p40: every-other-frame hitches do not count
      if (verySlow && li > 0 && now >= coolUntil) { stepLevel(LADDER[li - 1], now); return; }
      // probe watch (the first 0.5 s is the step's own reallocation hitch)
      if (probe.t) {
        const age = now - probe.t;
        if (age >= 3000) probe.t = 0;
        else if (age >= 500 && (gpu ? gpu.p50 > GPU_OVER : ftEma > 20)) {
          if (probe.scale) setScale(probe.scale, now, 2.0); else stepLevel(LADDER[li - 1], now);
          return;
        }
      }
      const cpuBound = !gpu && cpuEma >= 0.8 * ftEma;
      const over = gpu ? gpu.p50 > GPU_OVER : !cpuBound && ftEma > 1000 / 42;
      // below full resolution with GPU times: room for the scale that is predicted (cost ∝ pixels) to stay ≤ 12 ms
      const upScale = gpu ? Math.min(1, dynScale * Math.sqrt(12 / Math.max(0.1, gpu.p90))) : Math.min(1, dynScale / 0.8);
      const under = !verySlow && (gpu ? (dynScale < 1 ? upScale >= dynScale * 1.05 : gpu.p90 < GPU_UNDER) : !cpuBound && ftEma <= 17.5);
      // ladder timers run through the resolution cooldowns: how long the load has been over / under budget
      // (between the bands the fast timers only pause: a single dropped frame must not restart them)
      lvlSlow = (!gpu && !cpuBound && ftEma > 24) ? lvlSlow + dtS : 0;
      if (under && dynScale >= 1) lvlFast += dtS; else if (over || verySlow || dynScale < 1) lvlFast = 0;
      if (now < coolUntil) return;
      if (over) { slowFor += dtS; fastFor = 0; } else if (under) { fastFor += dtS; slowFor = 0; } else { slowFor = 0; if (verySlow) fastFor = 0; }
      const back = 2 ** probe.fails, mayProbe = now - probe.failT >= 60000;
      if (li > 0 && dynScale <= 0.7 && (gpu ? slowFor >= 2 : lvlSlow >= 3)) stepLevel(LADDER[li - 1], now);
      else if (mayProbe && li >= 0 && li < ci && lvlFast >= (gpu ? 8 : 10) * back) { stepLevel(LADDER[li + 1], now); probe.t = now; probe.scale = 0; }
      else if (slowFor >= (gpu ? 2 : 1) && dynScale > 0.56) {
        // pixel cost ∝ scale²: aim a little under budget; ≤ 20 % per step, so a short burst of slow frames
        // (a compile, a mood bake) costs one small step, and sustained load reaches ≤ 0.7 on the second
        const k = Math.min(0.9, Math.max(0.8, Math.sqrt(gpu ? 11 / gpu.p50 : 14 / ftEma)));
        setScale(Math.max(0.55, +(dynScale * k).toFixed(3)), now, 1.0);
      } else if (mayProbe && dynScale < 1.0 && fastFor >= (gpu ? 8 : 6) * back) {
        const s = dynScale;
        setScale(+upScale.toFixed(3), now, 3.5); probe.t = now; probe.scale = s;
      }
    };

    function setQuality(l) {
      if (!QUALITY[l]) return level;
      ceiling = l;
      applyLevel(l);
      resetAdapt(0);
      probe.fails = 0; probe.failT = -Infinity;
      return level;
    }

    // resize events only record the size; render() applies it (see RESIZE_SETTLE_MS). R.resize() applies at once.
    const onResize = () => { readSize(); resetAdapt(1.5); };
    function resize() { readSize(); want.dirty = false; size.w = want.w; size.h = want.h; applySize(); resetAdapt(1.5); }
    const onVisibility = () => { lastNow = 0; resetAdapt(1.5); };
    document.addEventListener('visibilitychange', onVisibility);

    // ── WebGL context loss / restore ──
    renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault(); console.warn('[FRender] WebGL context lost');
      lostProps.push(renderer.properties); gt.ext = null;
    }, false);
    // three.js has rebuilt its own GL state by now (its listener was added first): rebuild the post chain on fresh
    // targets, with the current look, and start the load measurements over
    renderer.domElement.addEventListener('webglcontextrestored', () => {
      buildPipeline(passes);
      applySize();
      timerInit(); lastNow = 0; resetAdapt(2.0);
      console.info('[FRender] WebGL context restored · post chain rebuilt');
    }, false);

    let ro = null;
    try {
      if (typeof ResizeObserver !== 'undefined') { ro = new ResizeObserver(onResize); ro.observe(container); }
      else window.addEventListener('resize', onResize);
    } catch (e) { window.addEventListener('resize', onResize); }

    let lastStats = { calls: 0, triangles: 0 };
    let time = 0;

    function render(scene, camera, dt) {
      if (!scene || !camera) return;
      const now = performance.now();
      if (lastNow) {
        const d = now - lastNow;
        fpsWin.n++; fpsWin.t += Math.min(250, d);
        if (fpsWin.t >= 500) { fpsWin.fps = (fpsWin.n * 1000) / fpsWin.t; fpsWin.n = 0; fpsWin.t = 0; }
        // capped, not skipped: a hitch weighs like a 10 fps frame, and a 5 fps device still adapts. Hidden-tab frames
        // and the first frame after a visibility change say nothing about the load.
        if (!document.hidden) { const dc = Math.min(100, d); ftEma = ftEma * 0.93 + dc * 0.07; adapt(dc, now); }
      } else resetAdapt(2.0, now); // first frame (boot, tab shown again, context restored): let it settle first
      lastNow = now;
      dt = (typeof dt === 'number' && isFinite(dt)) ? dt : 1 / 60;
      time += dt;

      if (want.dirty) { // a large (first-time / orientation) change applies at once, a drag once it has settled:
        // no new size for RESIZE_SETTLE_MS and for 2 rendered frames (a drag whose frames are slower than the settle
        // time still reports a new size every frame)
        want.quiet++;
        const big = Math.abs(want.w - size.w) > 0.4 * size.w || Math.abs(want.h - size.h) > 0.4 * size.h;
        if (big || (want.quiet >= 2 && now - want.t >= RESIZE_SETTLE_MS)) {
          want.dirty = false;
          if (want.w !== size.w || want.h !== size.h) { size.w = want.w; size.h = want.h; applySize(); }
        }
      }
      syncAspect(camera);
      if (scene !== curScene || camera !== curCam) {
        curScene = scene; curCam = camera;
        renderPass.scene = scene; renderPass.camera = camera;
        gtao.scene = scene; gtao.camera = camera;
        bokeh.scene = scene; bokeh.camera = camera;
        gtao.gtaoMaterial.uniforms.cameraNear.value = camera.near;
        gtao.gtaoMaterial.uniforms.cameraFar.value = camera.far;
        gtao.setSize(alloc.bw, alloc.bh);
      }
      applyShadowQuality(scene);
      lens.uniforms.uTime.value = time;
      const qy = gpuBegin();
      composer.render(dt);
      gpuEnd(qy, now);
      lastStats = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
      renderer.info.reset();
      cpuEma = cpuEma * 0.93 + (performance.now() - now) * 0.07;
    }

    function setExposure(v) { if (isFinite(v)) renderer.toneMappingExposure = Math.max(0.01, v); }
    function setBloom({ strength, radius, threshold, enabled } = {}) {
      if (strength !== undefined) bloom.strength = strength;
      if (radius !== undefined) bloom.radius = radius;
      if (threshold !== undefined) bloom.threshold = threshold;
      if (enabled !== undefined) { bloomWanted = !!enabled; bloom.enabled = bloomWanted && q.bloom; }
    }
    function setDOF({ enabled, focus, aperture, maxblur } = {}) {
      if (enabled !== undefined) bokeh.enabled = !!enabled;
      if (focus !== undefined) bokeh.uniforms.focus.value = focus;
      if (aperture !== undefined) bokeh.uniforms.aperture.value = aperture;
      if (maxblur !== undefined) bokeh.uniforms.maxblur.value = maxblur;
    }
    function setMotionBlur(v) { lens.uniforms.uBlur.value = Math.max(0, Math.min(1, v || 0)); }
    function setLens({ vignette, ca, grain, enabled } = {}) {
      if (vignette !== undefined) lens.uniforms.uVignette.value = vignette;
      if (ca !== undefined) lens.uniforms.uCA.value = ca;
      if (grain !== undefined) lens.uniforms.uGrain.value = grain;
      if (enabled !== undefined) lens.enabled = !!enabled;
    }
    function setToneMapping(name) {
      const t = TONE[name]; if (t === undefined) return;
      renderer.toneMapping = t;
    }
    function setAO({ enabled, intensity, radius } = {}) {
      if (enabled !== undefined) { aoWanted = !!enabled; gtao.enabled = aoWanted && q.ao; }
      if (intensity !== undefined) gtao.blendIntensity = intensity;
      if (radius !== undefined) gtao.updateGtaoMaterial({ radius });
    }
    const LOOK = { exposure: 1.0, bloom: { strength: 0.07, radius: 0.22, threshold: 3.5 }, tone: DEFAULT_TONE, lens: { vignette: 0.32, ca: 0.0022, grain: 0.022 } };
    // restore the house look (modes such as the wind tunnel may push their own exposure / bloom / tone mapper)
    function resetLook() {
      setExposure(LOOK.exposure); setBloom({ ...LOOK.bloom, enabled: true }); setToneMapping(LOOK.tone); setLens({ ...LOOK.lens, enabled: true });
      setMotionBlur(0); setDOF({ enabled: false });
    }
    // off = fixed at the chosen level and full scale (undoes automatic steps)
    function setAdaptive(on) { adaptive = !!on; if (!adaptive && level !== ceiling) applyLevel(ceiling); else if (!adaptive && dynScale !== 1) { dynScale = 1; applySize(); } }
    function stats() {
      return {
        fps: +fpsWin.fps.toFixed(1), ms: +ftEma.toFixed(2), cpuMs: +cpuEma.toFixed(2), gpuMs: gpuP50 === null ? null : +gpuP50.toFixed(2),
        calls: lastStats.calls, triangles: lastStats.triangles, mainCalls, mainTriangles: mainTris,
        quality: level, pixelRatio: +pixelRatio().toFixed(3), scale: dynScale,
        toneMapping: Object.keys(TONE).find(k => TONE[k] === renderer.toneMapping) || 'custom',
        width: Math.round(size.w * pixelRatio()), height: Math.round(size.h * pixelRatio()),
      };
    }
    function dispose() {
      try { ro && ro.disconnect(); } catch (e) { }
      window.removeEventListener('resize', onResize); document.removeEventListener('visibilitychange', onVisibility);
      sceneRT.dispose(); gtao.dispose(); composer.dispose(); aoQuad.geometry.dispose(); aoQuad.material.dispose(); renderer.dispose();
    }

    const R = {
      renderer,
      get composer() { return composer; }, get passes() { return passes; }, // rebuilt after a context restore
      render, resize, setQuality, setExposure, setBloom, setDOF, setMotionBlur, setLens, setToneMapping, setAO, setAdaptive, resetLook, stats, dispose,
      get quality() { return level; },
      onQualityChange: null, // (level) => void — called after every automatic level step (not after setQuality)
    };
    setQuality(level);
    return R;
  }

  return { create, QUALITY, TONE, initialLevel };
})();