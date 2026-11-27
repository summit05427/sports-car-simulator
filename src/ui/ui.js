import { SPEC } from '../spec.js';
import CSS_SRC from './ui.css?inline';
import { L, L2, A, B, zhOf, isZH, toggleLang, LANG_TOGGLE_LABEL, applyDocumentLang } from '../i18n/index.js';

// ════════════════════════════════ ui.js (FUI) ════════════════════════════════
// FUI — every DOM/CSS surface of the 541 P experience (DESIGN.md §11–§12):
//   loader (Linea di Cintura line, yellow tach needle, 12 cylinders lighting in firing order) → intro ("Entra") →
//   live chrome (wordmark, icons, mode nav with streamline wipe, disclaimer) and three mode layers:
//   ATELIER  — chapters rail, Configura drawer (Colore / Pinze / Cerchi / Livrea / Porte / Fari / Ambiente), hold-to-start
//              ENGINE START STOP, Blip, autorotate, camera presets, hotspots + info cards, Scheda tecnica overlay.
//   PISTA    — contagiri giallo (spring needle, shift LEDs, gear, speed), Selettore + e-Selettore rotaries, aero chip,
//              battery / e-axle, TC-ABS-ESC lamps, lap & sector stack with deltas, g-g circle with trail, per-wheel panel,
//              camera chip, launch / air-brake callouts, controls hint, touch pedals + steering (coarse pointers).
//   GALLERIA — test-bench printout (wind slider, viz, wing mode, live aero readouts, downforce curve), Cp legend.
//   Global   — help, menu (Esc), toasts, photo mode, quality, mute, letterbox + title card for cinematics.
// Rules honoured: Italian first + English echo; no exclamation marks; every number from SPEC or telemetry;
// DOM writes throttled to 30 Hz and only on change; the tach needle is a compositor transform; buttons never keep focus
// (WASD stays with the game). Original fictional design study (NEUTRAL.md: no real marques, models, events, people or
// marks anywhere) — the disclaimer is always visible.
// Integration notes (beyond the ARCH contract):
//   drive-mode selector actions: 'driveMode' (SPEC.driveModes entry, the "Selettore"), 'hybridMode' (SPEC.hybridModes, "e-Selettore").
//   extra actions: 'yaw' (deg −10…10, Galleria turntable → g.setYaw), 'camera' with 'next' (Pista chip) or a Galleria preset id
//   (threeQuarter/side/rearWake/top/upstream/rake), 'livery' (bool), 'bayLight' (bool), 'mood' ('studio'|'noir'), 'shutter',
//   'menu' (bool), 'shiftUp'/'shiftDown' (touch paddles), 'hotspot' null (the user closed the card: ×, Esc, a click outside). ui.update extra also reads: lap (number), corner (string),
//   galleria (FGalleria metrics), yawDeg, startLights (bool: main holds the brakes until lights out), camera (Pista 'cockpit' / 'wheel'
//   re-lay the HUD via root[data-cam]), padInput (bool: the shift came from a gamepad; the manual-gearbox toast names View). State fields read if present: engineRunning, cranking, launchState, gearLabel, time, driveMode, hybridMode.
//   Other API: ui.setState({...}), ui.getState(), ui.getTouchInput(), ui.setTouchControls('auto'|bool), ui.cinematic(bool),
//   ui.revealTitle(), ui.hideRevealTitle(), ui.transition(mode) (wipe + emits 'mode'; clicks during a wipe are queued), ui.setHelp(sections), ui.isUIEvent(e), ui.wantsKeyboard(), ui.stats().
//   The UI owns only '?' (help), Esc (close overlay / menu) and Enter/Space on the intro; pass { keys:false } to disable.
export const FUI = (() => {
  const FONT_HREF = 'https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,100..900&family=Instrument+Serif:ital@0;1&family=IBM+Plex+Mono:wght@400;500&display=swap';
  const NNB = ' ', MINUS = '−', NDASH = '–', MID = '·', ELL = '…';
  const D2R = Math.PI / 180;
  const COMPACT_Q = '(max-width:900px), (orientation:portrait) and (max-width:1100px), (max-height:500px) and (orientation:landscape)';
  const compact = () => { try { return window.matchMedia(COMPACT_Q).matches; } catch (_) { return innerWidth < 768; } };
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  const lerp = (a, b, t) => a + (b - a) * t;
  const spec = () => (typeof SPEC !== 'undefined' && SPEC ? SPEC : {});
  const pick = (o, path, d) => { let c = o; for (const k of path.split('.')) { if (c == null) return d; c = c[k]; } return c == null ? d : c; };
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  // ───────────────────────── formatting (thin-space thousands, '.' decimals, true minus) ─────────────────────────
  const group = (s) => s.replace(/\B(?=(\d{3})+(?!\d))/g, NNB);
  function fmt(n, d = 0) {
    if (typeof n !== 'number' || !isFinite(n)) return NDASH;
    const neg = n < 0 && Math.abs(n) >= 0.5 * Math.pow(10, -d);
    const s = Math.abs(n).toFixed(d); const i = s.indexOf('.');
    return (neg ? MINUS : '') + (i < 0 ? group(s) : group(s.slice(0, i)) + s.slice(i));
  }
  function fmtLap(t) {
    if (typeof t !== 'number' || !isFinite(t) || t <= 0) return '–:––.–––';
    const ms = Math.round(t * 1000), m = Math.floor(ms / 60000), s = (ms - m * 60000) / 1000; // round first, then pad
    return m + ':' + (s < 10 ? '0' : '') + s.toFixed(3);
  }
  const fmtSplit = (t) => (typeof t === 'number' && isFinite(t) && t > 0 ? (Math.round(t * 1000) >= 60000 ? fmtLap(t) : t.toFixed(3)) : '––.–––');
  const fmtDelta = (d) => (typeof d === 'number' && isFinite(d) ? (d < 0 ? MINUS : '+') + Math.abs(d).toFixed(3) : '');

  // ───────────────────────── DOM helpers ─────────────────────────
  function h(tag, a, ...kids) {
    const e = document.createElement(tag);
    if (a) for (const k in a) {
      const v = a[k];
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'style') e.style.cssText = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k === 'text') e.textContent = v;
      else if (k.length > 2 && k[0] === 'o' && k[1] === 'n') e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat(3)) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
    return e;
  }
  const fill = (el, ...kids) => { for (const c of kids.flat(3)) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c))); return el; };
  // Scroll affordance (the Configura drawer's): the host gets .dmore — a bottom fade on the scroller and a 'Più · More ↓' pill —
  // only while there is more below. The pill is appended as the host's direct child, right after the scroller.
  function moreCue(scroller) {
    const pill = h('button', { class: 'dr-more lab', type: 'button', 'aria-label': A('More below', '下方还有内容'), onclick: () => { try { scroller.scrollBy({ top: Math.max(120, scroller.clientHeight * 0.7), behavior: 'smooth' }); } catch (_) { scroller.scrollTop += 200; } } }, A('More ↓', '更多 ↓'));
    const refresh = () => { const host = pill.parentElement; if (host) cls(host, 'dmore', scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 8); };
    scroller.addEventListener('scroll', refresh, { passive: true });
    try { new ResizeObserver(refresh).observe(scroller); } catch (_) { /* older browsers: open / resize refreshes only */ }
    pill.refresh = refresh;
    return pill;
  }
  const svgEl = (s) => { const t = document.createElement('template'); t.innerHTML = s.trim(); return t.content.firstChild; };
  const txt = (el, v) => { v = String(v); if (el.__t !== v) { el.__t = v; el.textContent = v; return 1; } return 0; };
  const sty = (el, k, v) => { const kk = '__s' + k; if (el[kk] !== v) { el[kk] = v; el.style.setProperty(k, v); return 1; } return 0; };
  const cls = (el, c, on) => { on = !!on; const k = '__c' + c; if (el[k] !== on) { el[k] = on; el.classList.toggle(c, on); if (c === 'on' && el.tagName === 'BUTTON') el.setAttribute('aria-pressed', on ? 'true' : 'false'); return 1; } return 0; };
  const dat = (el, k, v) => { const kk = '__d' + k; if (el[kk] !== v) { el[kk] = v; if (v == null || v === false) el.removeAttribute('data-' + k); else el.setAttribute('data-' + k, v === true ? '' : v); return 1; } return 0; };

  // ───────────────────────── colour ─────────────────────────
  function hexRgb(hex) { const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '')); const n = m ? parseInt(m[1], 16) : 0x888888; return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  const rgb = (c, a) => (a === undefined ? `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})` : `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`);
  const shade = (c, k) => c.map((v) => clamp(v * k, 0, 255));
  const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
  function ramp(stops, x) { // stops: [[x, '#hex'], …] ascending
    if (x <= stops[0][0]) return hexRgb(stops[0][1]);
    for (let i = 1; i < stops.length; i++) if (x <= stops[i][0]) { const a = stops[i - 1], b = stops[i]; return mix(hexRgb(a[1]), hexRgb(b[1]), (x - a[0]) / (b[0] - a[0])); }
    return hexRgb(stops[stops.length - 1][1]);
  }
  const TYRE_RAMP = [[40, '#4d78b8'], [70, '#6f9fd8'], [85, '#1fa35a'], [105, '#1fa35a'], [118, '#f6c700'], [135, '#d40000']];
  const BRAKE_RAMP = [[60, '#3a3b3e'], [300, '#5e4a44'], [500, '#8a1200'], [660, '#c02a00'], [800, '#ff4a00'], [950, '#ffb040']];
  const BRAKE_TXT = [[250, '#8a8d91'], [420, '#d9a38c'], [600, '#ff7a4a'], [780, '#ff9a3c'], [950, '#ffc46a']];
  const CP_RAMP = 'linear-gradient(90deg,#2446ff 0%,#7fd3ff 36%,#f1ece2 60%,#ff8a3d 80%,#d40000 100%)'; // Cp −1.5 … 0 … +1

  // ───────────────────────── copy (DESIGN.md: Italian first, English echo; no hype, no exclamation marks) ─────────────────────────
  const MODES = [
    { id: 'atelier', it: 'Atelier', en: 'Showroom' },
    { id: 'galleria', it: A('Wind Tunnel', '风洞'), en: 'Wind tunnel' },
    { id: 'pista', it: 'Pista', en: 'Track' },
  ];
  const CHAPTERS = [
    { n: '01', it: 'Svelamento', en: 'Reveal', act: 'reveal' },
    { n: '02', it: 'Accensione', en: 'Engine start', act: 'engine' },
    { n: '03', it: 'Posto di guida', en: 'Driver’s seat', act: 'guida' },
    { n: '04', it: 'Verniciatura', en: 'Paint', act: 'paint' },
    { n: '05', it: A('Specifications', '技术规格'), en: 'Specifications', act: 'spec' },
  ];
  const VIEWS = [
    { id: 'eroe', it: 'Eroe', en: 'Hero' }, { id: 'profilo', it: 'Profilo', en: 'Profile' }, { id: 'coda', it: 'Coda', en: 'Rear ¾' },
    { id: 'muso', it: 'Muso', en: 'Nose' }, { id: 'vetrina', it: 'Vetrina', en: 'V12' }, { id: 'pianta', it: 'Pianta', en: 'Plan' },
  ];
  const CAM_NAMES = {
    chase: ['Inseguimento', 'Chase'], inseguimento: ['Inseguimento', 'Chase'], cockpit: ['Abitacolo', 'Cockpit'], abitacolo: ['Abitacolo', 'Cockpit'],
    hood: ['Cofano', 'Bonnet'], bonnet: ['Cofano', 'Bonnet'], cofano: ['Cofano', 'Bonnet'], bumper: ['Paraurti', 'Bumper'], paraurti: ['Paraurti', 'Bumper'],
    wheel: ['Ruota', 'Wheel'], ruota: ['Ruota', 'Wheel'], tv: ['TV', 'Trackside'], orbit: ['Orbita', 'Orbit'], free: ['Libera', 'Free'],
    eroe: ['Eroe', 'Hero'], hero: ['Eroe', 'Hero'], profilo: ['Profilo', 'Profile'], profile: ['Profilo', 'Profile'], coda: ['Coda', 'Rear ¾'], rear: ['Coda', 'Rear ¾'],
    muso: ['Muso', 'Nose'], nose: ['Muso', 'Nose'], vetrina: ['Vetrina', 'V12'], pianta: ['Pianta', 'Plan'], top: ['Pianta', 'Plan'],
    guida: ['Posto di guida', 'Driver’s seat'], driver: ['Posto di guida', 'Driver’s seat'], side: ['Laterale', 'Side'], front: ['Frontale', 'Front'],
    threequarter: ['Tre quarti', 'Three-quarter'], rearwake: ['Scia', 'Wake'], upstream: ['Controcorrente', 'Upstream'], rake: ['Sonda fumo', 'Smoke rake'],
  };
  const QUALITY = [{ id: 'ultra', it: 'Ultra', en: 'Ultra' }, { id: 'high', it: 'Alta', en: 'High' }, { id: 'medium', it: 'Media', en: 'Medium' }, { id: 'low', it: 'Bassa', en: 'Low' }];
  const VIZ = [{ id: 'smoke', it: 'Fumo', en: 'Smoke' }, { id: 'pressure', it: 'Pressione', en: 'Pressure' }, { id: 'both', it: 'Entrambi', en: 'Both' }, { id: 'laser', it: 'Lama laser', en: 'Laser sheet' }];
  const AERO = [{ id: 'auto', it: 'Auto', en: 'Automatic' }, { id: 'LD', it: 'LD', en: 'Low drag' }, { id: 'HD', it: 'HD', en: 'High downforce' }, { id: 'AB', it: 'AB', en: 'Air-brake' }];
  const GVIEWS = [{ id: 'threeQuarter', it: 'Tre quarti', en: 'Three-quarter' }, { id: 'side', it: 'Laterale', en: 'Side' }, { id: 'rearWake', it: 'Scia', en: 'Wake' }, { id: 'top', it: 'Pianta', en: 'Plan' }, { id: 'upstream', it: 'Controcorrente', en: 'Upstream' }, { id: 'rake', it: 'Sonda', en: 'Smoke rake' }];
  const MOODS = [{ id: 'studio', it: 'Studio', en: 'Studio' }, { id: 'noir', it: 'Noir', en: 'Night' }];
  // Language pass: every table above keeps its English field as the source and
  // gets the two display slots (hero + echo) filled from the i18n module.
  for (const list of [MODES, CHAPTERS, VIEWS, QUALITY, VIZ, AERO, GVIEWS, MOODS]) for (const o of list) Object.assign(o, L(o.en));
  for (const k in CAM_NAMES) CAM_NAMES[k] = L2(CAM_NAMES[k][1]);
  // System power from SPEC; if absent, engine cv + the pack's peak discharge (the 2 × 125 kW front motors are pack-limited).
  const sysCv = (S) => num(pick(S, 'hybrid.systemPowerCv'), Math.round(num(pick(S, 'engine.powerCv'), 840) + num(pick(S, 'hybrid.batteryPeakKw'), 105) / 0.7355));
  // The concept's story: a generic homage (NEUTRAL.md) — no marques, models, races, drivers, designers or coachbuilders.
  const story = (S) => isZH
    ? `541 P 是一份原创设计研究。它设想：如果 1960 年代末的意大利耐力原型车血脉从未中断，今天会是什么样子——低矮、浮筒式翼子板、驾驶者身后的 V12，白色圆标上的赛车号码。代号 Sessantasette 取自定义其精神的那一年，定档 2027，恰逢六十年后；名字本身就是算术：541 cc 是那台 6.5 升 65° V12 的单缸排量，P 仍然代表 Prototipo。它的设计语言 Futurismo Classico，用 2020 年代末的工程重建运动原型车的语法。浮筒翼子板通过轮拱呼吸，三个出口呼出 S 形风道，单一腰线折痕环绕车身，V12 在玻璃下陈列。前电驱桥、${fmt(sysCv(S))} cv、静止时隐形的空气动力学。不复古，是延续。`
    : `The 541 P is an original design study. It imagines what the Italian endurance prototypes of the late 1960s would be if their bloodline had never paused: low, pontoon-fendered, a V12 behind the driver and a race number on a white roundel. Code-named Sessantasette after the year that defines its spirit, it is timed for 2027, sixty years on, and its name is its own arithmetic: 541 cc is the swept volume of one cylinder of its 6.5-litre 65° V12, and P still means Prototipo. Its language, Futurismo Classico, rebuilds the sports-prototype grammar with late-2020s engineering. Pontoon fenders breathe through the wheel wells, three ports exhale an S-duct, a single beltline crease wraps the body, and the V12 sits on display under glass. A front e-axle, ${fmt(sysCv(S))} cv, aero that hides at rest. Not retro. A continuation.`;

  // Hotspot copy (DESIGN §11.4 ids & captions; numbers from SPEC). The "ref" lines are generic design notes — era and
  // idea only, never a real car, maker, race, person or coachbuilder (NEUTRAL.md).
  // Id aliases: FBody / main may name the beltline crease 'cintura', 'lineaCintura' or 'linea'. The aliases resolve to the
  // same copy but are non-enumerable, so Object.keys() (card numbering "01 / 12") still counts each hotspot once.
  const HS_ALIAS = { lineaCintura: 'cintura', linea: 'cintura', beltline: 'cintura', tagliolaterale: 'taglio', anello: 'anelli' };
  function hotspotCopy() {
    const S = spec(), E = S.engine || {}, M = pick(S, 'aero.modes', {}), T = S.tires || {}, Bk = S.brakes || {};
    const unit = E.displacementL && E.cylinders ? Math.round(E.displacementL * 1000 / E.cylinders) : 541;
    const fo = E.firingOrder || '1-7-5-11-3-9-6-12-2-8-4-10';
    const w = (m) => fmt(pick(M, m + '.wingDeg', 0), 0) + '°';
    const copy = {
      bocca: { it: 'Bocca', en: 'Egg-crate mouth, active vanes', body: 'Square egg-crate cells, never hexagonal. Two active vanes turn the air up into the S-duct. No emblem on the nose: the mouth itself is the signature.', ref: 'Early-1960s racing practice · egg-crate grille' },
      fari: { it: 'Fari Dodici', en: 'Twelve lights, one per cylinder', body: `Six micro-projector cells per side. At wake-up they light in the V12’s firing order, ${fo}, hopping right, left, right.`, ref: '1960s covered headlamps · reinterpreted as 12 cells' },
      treBocche: { it: 'Tre Bocche', en: 'S-duct exits', body: 'Three D-shaped exits on the valley bonnet release the S-duct air: front suction, and clean flow onto the windscreen.', ref: 'Race-car aero · front downforce without a wing' },
      pontoni: { it: 'Pontoni', en: 'Pontoon fenders', body: 'Pontoon-crested fenders over a valley bonnet. Air enters the pontoon inlets, passes through the wheel wells and leaves along the flank scallop.', ref: 'Late-1950s sports racers · pontoon fenders' },
      feritoie: { it: 'Tre Feritoie', en: 'Arch vents', body: 'Three vertical gills on each pontoon relieve wheel-arch pressure. From the driver’s seat they sit on the crest like sight marks.', ref: 'Classic front-engined GT practice · three fender vents' },
      taglio: { it: 'Taglio Laterale', en: 'Flank scallop', body: 'The cut-away behind the front wheel seals the flank and guides pontoon air towards the side radiators.', ref: 'Scalloped flanks · a 1950s coachbuilding device' },
      cintura: { it: 'Linea di Cintura', en: 'The beltline crease', body: 'One horizontal crease divides the upper and lower body and wraps the car from nose to tail.', ref: 'Wedge-era concept cars · one wraparound equator' },
      presa: { it: 'Presa Laterale', en: 'Radiator intake', body: 'Fed by the scallop, it breathes for the V12 coolant radiators and the gearbox oil cooler.', ref: 'Side radiator intakes · mid-engine packaging' },
      archi: { it: 'Archi Rampanti', en: 'Flying buttresses, air tunnels', body: 'Tunnels under the buttresses ram-feed the open airbox of the V12 and keep the flow attached over the deck.', ref: 'Flying-buttress sail panels · late-1960s mid-engine practice' },
      vetrina: { it: 'Vetrina del Dodici', en: 'The V12 under glass, 24 vents', body: `A ${fmt(num(E.displacementL, 6.5), 1)}-litre ${E.layout || 'V12 65°'}, ${unit} cm³ per cylinder: red crinkle cam covers and twelve open trumpets under glass pierced by 24 round vents.`, ref: '1970s show cars · the engine as exhibit' },
      ala: { it: 'Ala Mobile', en: 'Active wing', body: `Stowed flush at rest. LD ${w('LD')}, HD ${w('HD')}, AB ${w('AB')} as an air-brake. Under braking a red hairline rises with it: the second horizon.`, ref: 'Active aero · 1960s high-wing experiments, made discreet' },
      anelli: { it: 'Fanali ad Anello', en: 'Halo tail-lamps', body: 'Two free-standing halo rings per side. Under braking each smoked aperture fills with a soft red disc.', ref: 'Round tail-lamps · 1960s GT tradition' },
      ruota: { it: 'Stella 67', en: 'Forged centre-lock', body: `Five twin-spokes. ${pick(T, 'front.size', '')} front, ${pick(T, 'rear.size', '')} rear; carbon-ceramic discs ${Math.round(pick(B, 'front.discDiameter', 0.41) * 1000)} / ${Math.round(pick(B, 'rear.discDiameter', 0.39) * 1000)} mm.`, ref: 'Five-spoke star · a 1970s racing-wheel classic' },
      abitacolo: { it: 'Abitacolo', en: 'The cockpit', body: 'Seats fixed to the carbon tub; the pedal box and wheel adjust. Yellow rev counter, an aluminium Selettore with a red pointer for the drive modes, e-Selettore for the hybrid.', ref: 'Steering-wheel mode selectors · motorsport practice' },
    };
    // Chinese copy for the same hotspots (hero = active language, echo = the other one)
    const zhCopy = {
      bocca: { t: '蛋格前脸', b: '方形蛋格栅，绝不用六边形。两片主动叶片把气流翻入 S 形风道。车头不设徽标：这张“嘴”本身就是签名。', r: '1960 年代初赛车做法 · 蛋格栅' },
      fari: { t: 'Fari Dodici 十二灯', b: `每侧六枚微型投影单元。唤醒时按 V12 点火顺序点亮，${fo}，右、左、右跳动。`, r: '1960 年代隐藏式大灯 · 重释为 12 个单元' },
      treBocche: { t: '三出口', b: '机舱盖谷地处的三个 D 形出口释放 S 形风道气流：前部抽吸，并把干净气流送上风挡。', r: '赛车空气动力学 · 无尾翼的前部下压力' },
      pontoni: { t: '浮筒式翼子板', b: '浮筒脊线翼子板搭配谷地机舱盖。气流从浮筒进气口进入，穿过轮拱，沿侧翼凹槽离开。', r: '1950 年代末运动赛车 · 浮筒翼子板' },
      feritoie: { t: '三道鳃口', b: '每个浮筒上三条竖向鳃口，释放轮拱压力。从驾驶座看去，它们像瞄准标记落在脊线上。', r: '经典前置 GT 做法 · 三片翼子板通风口' },
      taglio: { t: '侧翼凹槽', b: '前轮后的切面封住侧翼，并把浮筒气流引向侧置散热器。', r: '凹槽侧翼 · 1950 年代车身工艺' },
      cintura: { t: '腰线折痕', b: '一条水平折痕把车身分为上下两部分，从车头绕到车尾。', r: '楔形时代概念车 · 一条环绕赤道线' },
      presa: { t: '侧进气口', b: '由凹槽供气，为 V12 冷却液散热器和变速箱油冷器呼吸。', r: '侧置散热器进气 · 中置发动机布局' },
      archi: { t: '飞拱与气道', b: '飞拱下方的通道为 V12 开放式进气盒冲压供气，并让气流贴合尾部甲板。', r: '飞拱帆板 · 1960 年代末中置赛车做法' },
      vetrina: { t: '玻璃下的 V12 · 24 个通风口', b: `一台 ${fmt(num(E.displacementL, 6.5), 1)} 升 ${E.layout || 'V12 65°'}，单缸 ${unit} cm³：红色皱面凸轮轴盖与十二支开放式喇叭口，藏在被 24 个圆形通风口穿透的玻璃下。`, r: '1970 年代展车 · 把发动机当作展品' },
      ala: { t: '主动尾翼', b: `静止时与车身齐平收纳。LD ${w('LD')}，HD ${w('HD')}，AB ${w('AB')} 作为空气刹车。制动时一条红色细线随尾翼升起：第二道地平线。`, r: '主动空气动力学 · 1960 年代高尾翼实验的克制版本' },
      anelli: { t: '光环尾灯', b: '每侧两枚独立光环。制动时，每个烟熏灯腔被柔和的红色圆盘填满。', r: '圆形尾灯 · 1960 年代 GT 传统' },
      ruota: { t: 'Stella 67 锻造中央锁止', b: `五组双辐。前 ${pick(T, 'front.size', '')}，后 ${pick(T, 'rear.size', '')}；碳陶刹车盘 ${Math.round(pick(Bk, 'front.discDiameter', 0.41) * 1000)} / ${Math.round(pick(Bk, 'rear.discDiameter', 0.39) * 1000)} mm。`, r: '五辐星形 · 1970 年代赛车车轮经典' },
      abitacolo: { t: '座舱', b: '座椅固定在碳纤维浴盆上，踏板箱与方向盘可调。黄色转速表、带红色指针的铝制 Selettore 选择驾驶模式，e-Selettore 控制混动。', r: '方向盘模式选择器 · 赛车做法' },
    };
    for (const id in copy) {
      const z = zhCopy[id]; if (!z) continue;
      const c = copy[id];
      c.it = A(c.en, z.t); c.en = B(c.en, z.t);
      c.body = A(c.body, z.b); c.ref = A(c.ref, z.r);
    }
    for (const a in HS_ALIAS) if (copy[HS_ALIAS[a]]) Object.defineProperty(copy, a, { value: copy[HS_ALIAS[a]], enumerable: false });
    return copy;
  }

  // Default controls (the integration can replace them with ui.setHelp(sections)).
  const HELP_DEFAULT = {
    keyboard: [
      { it: 'Guida', en: 'Driving', rows: [
        [['W', '↑'], 'Acceleratore', 'Throttle'], [['S', '↓'], 'Freno · retromarcia', 'Brake · reverse'], [['A', 'D', '←', '→'], 'Sterzo', 'Steer'],
        [['Spazio'], 'Freno a mano', 'Handbrake'], [['E', 'PgUp'], 'Marcia su', 'Upshift'], [['Q', 'PgDn'], 'Marcia giù', 'Downshift'],
        [['M'], 'Automatico · manuale', 'Auto · manual'], [['1', '–', '5'], 'Selettore', 'Drive modes'], [['R'], 'Riposiziona', 'Reset'],
      ] },
      { it: 'Vettura e vista', en: 'Car & view', rows: [
        [['C'], 'Visuale', 'Camera'], [['L'], 'Fari', 'Lights'], [['H'], 'Clacson · blip', 'Horn · blip'], [['P'], 'Scatto', 'Photo mode'],
        [['Esc'], 'Menu', 'Menu'], [['?'], 'Aiuto', 'Help'],
      ] },
      { it: 'Atelier', en: 'Showroom', rows: [
        [['Trascina'], 'Orbita', 'Orbit'], [['Rotella'], 'Zoom', 'Zoom'], [['Invio'], 'Tieni premuto per avviare', 'Hold to start'],
      ] },
      { it: A('Wind Tunnel', '风洞'), en: 'Wind tunnel', rows: [
        [['[', ']'], 'Vento −/+ 10 km/h', 'Wind −/+'], [['V'], 'Visualizzazione', 'Flow view'],
      ] },
    ],
    gamepad: [
      [['RT'], 'Acceleratore', 'Throttle'], [['LT'], A('Brake', '刹车'), 'Brake'], [['LS'], 'Sterzo', 'Steer'], [['RB'], 'Marcia su', 'Upshift'],
      [['LB'], 'Marcia giù', 'Downshift'], [['A'], 'Freno a mano', 'Handbrake'], [['Y'], 'Visuale', 'Camera'], [['Start'], 'Menu', 'Menu'],
    ],
    touch: [
      [['↔'], 'Sterzo', 'Left pad: steer'], [['GAS'], 'Pedale destro', 'Right pedal'], [['FRENO'], 'Pedale sinistro', 'Left pedal'],
      [['−', '+'], 'Palette', 'Paddles'], [['1 dito'], 'Orbita (Atelier)', 'Orbit'], [['2 dita'], 'Zoom', 'Pinch zoom'],
    ],
  };

  // ───────────────────────── icons (1.5 px line) ─────────────────────────
  const IC = {
    help: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.6"/><path d="M9.7 9.4a2.4 2.4 0 1 1 3.3 2.2c-.7.3-1 .8-1 1.5v.5"/><circle class="f" cx="12" cy="16.6" r=".75"/></svg>',
    audio: '<svg viewBox="0 0 24 24"><path d="M4 9.6h3.3L12 5.8v12.4l-4.7-3.8H4z"/><path d="M15.3 9.2a4 4 0 0 1 0 5.6M17.8 6.8a7.4 7.4 0 0 1 0 10.4"/></svg>',
    mute: '<svg viewBox="0 0 24 24"><path d="M4 9.6h3.3L12 5.8v12.4l-4.7-3.8H4z"/><path d="M15.8 9.8l4.4 4.4m0-4.4l-4.4 4.4"/></svg>',
    photo: '<svg viewBox="0 0 24 24"><path d="M3.6 8.3h3.3l1.5-2.2h7.2l1.5 2.2h3.3v10.2H3.6z"/><circle cx="12" cy="13.1" r="3.3"/></svg>',
    menu: '<svg viewBox="0 0 24 24"><path d="M4.5 8h15M4.5 12h15M4.5 16h9"/></svg>',
    close: '<svg viewBox="0 0 24 24"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>',
    quality: '<svg viewBox="0 0 24 24"><path d="M5.5 17.5v-4M10 17.5v-7M14.5 17.5v-5.5M19 17.5V6.5"/></svg>',
    doors: '<svg viewBox="0 0 24 24"><path d="M3 17.5h18"/><path d="M5.5 17.5c.4-3.6 2.4-6 6.4-6.7"/><path d="M11.9 10.8l5-6.3 2.3 1.5-3.8 6.4"/></svg>',
    lights: '<svg viewBox="0 0 24 24"><path d="M10.5 6.2C6.8 6.2 4.3 8.7 4.3 12s2.5 5.8 6.2 5.8z"/><path d="M14 8.2h6.2M14 12h6.2M14 15.8h6.2"/></svg>',
    blip: '<svg viewBox="0 0 24 24"><path d="M4.6 16.6a7.9 7.9 0 1 1 14.8 0"/><path d="M12 13.2l4.6-4.8"/><circle class="f" cx="12" cy="13.2" r="1.1"/></svg>',
    rotate: '<svg viewBox="0 0 24 24"><path d="M19.2 12.5a7.3 7.3 0 1 1-2.1-5.6"/><path d="M19.4 3.8v3.9h-3.9"/></svg>',
    headphones: '<svg viewBox="0 0 24 24"><path d="M4.2 15.2v-3a7.8 7.8 0 0 1 15.6 0v3"/><rect x="3.6" y="13.8" width="3.9" height="6" rx="1.2"/><rect x="16.5" y="13.8" width="3.9" height="6" rx="1.2"/></svg>',
    arrow: '<svg viewBox="0 0 24 24"><path d="M5 12h14M13.5 6.5L19 12l-5.5 5.5"/></svg>',
    camera: '<svg viewBox="0 0 24 24"><rect x="3" y="7.2" width="12.6" height="9.6" rx="1"/><path d="M15.6 10.6l5-2.8v8.4l-5-2.8"/></svg>',
    reset: '<svg viewBox="0 0 24 24"><path d="M4.8 12a7.2 7.2 0 1 0 2.1-5.1"/><path d="M4.6 3.9v3.8h3.8"/></svg>',
    shutter: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><circle class="f" cx="12" cy="12" r="5.6"/></svg>',
    chev: '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>',
  };
  const icon = (k, c) => { const e = svgEl(IC[k] || IC.help); if (c) e.setAttribute('class', c); return e; };

  // Stella 67 wheel glyph (five twin-spokes) in a rim colour; plain centre-lock nut with a red locking ring (no badge).
  function wheelGlyph(hex) {
    const base = hexRgb(hex), lum = 0.2126 * base[0] + 0.7152 * base[1] + 0.0722 * base[2];
    const col = rgb(lum < 60 ? mix(base, [150, 154, 160], 0.35) : base), hi = '#c4c8cd'; // diamond-cut lip (DESIGN §6)
    let spokes = '';
    for (let k = 0; k < 5; k++) {
      const a = k * 72 * D2R - Math.PI / 2;
      const P = (r, da) => `${(24 + r * Math.cos(a + da)).toFixed(2)} ${(24 + r * Math.sin(a + da)).toFixed(2)}`;
      spokes += `<path d="M${P(6.2, 0)}L${P(11.5, 0)}L${P(17.2, -0.2)}M${P(11.5, 0)}L${P(17.2, 0.2)}" />`;
    }
    return svgEl(`<svg viewBox="0 0 48 48" class="wg"><circle cx="24" cy="24" r="22.5" fill="#101012" stroke="#2a2b2e" stroke-width="1"/><circle cx="24" cy="24" r="17.6" fill="#08080a" stroke="${hi}" stroke-width="1.3"/><g stroke="${col}" stroke-width="2.3" stroke-linecap="round" fill="none">${spokes}</g><circle cx="24" cy="24" r="5.4" fill="${col}"/><circle cx="24" cy="24" r="3.1" fill="#141416" stroke="${hi}" stroke-width=".7"/><circle cx="24" cy="24" r="1.3" fill="none" stroke="#d40000" stroke-width=".8"/></svg>`);
  }
  // Paint "sphere" chip with a baked specular gradient (DESIGN §12).
  function paintBg(p) {
    const c = hexRgb(p.hex), metal = num(p.metallic, 0) > 0.05;
    const base = rgb(shade(c, 1.12)), mid = rgb(c), dark = rgb(shade(c, 0.28)), rim = rgb(shade(c, 0.55));
    const spec = metal ? 'radial-gradient(circle at 34% 28%, rgba(255,255,255,.92) 0, rgba(255,255,255,.45) 7%, rgba(255,255,255,.08) 22%, transparent 34%)'
      : 'radial-gradient(circle at 33% 27%, rgba(255,255,255,.95) 0, rgba(255,255,255,.35) 5%, transparent 12%)';
    const flake = metal ? `, radial-gradient(circle at 60% 70%, ${rgb(shade(c, 1.6), 0.35)} 0, transparent 45%)` : '';
    return `${spec}${flake}, radial-gradient(circle at 70% 82%, ${rgb(shade(c, 1.35), 0.35)} 0, transparent 30%), radial-gradient(circle at 42% 38%, ${base} 0, ${mid} 38%, ${rim} 78%, ${dark} 100%)`;
  }

  // ───────────────────────── stylesheet ─────────────────────────
  // stylesheet: imported as a string (Vite `?inline`) and injected by createUI
  const CSS = CSS_SRC.replace('__CP_RAMP__', CP_RAMP);
  // "hero · echo" line used across the cockpit and wind-tunnel panels
  const BI = (en) => A(en, zhOf(en)) + ' ' + MID + ' ' + B(en, zhOf(en));

  // ───────────────────────── factory ─────────────────────────
  function createUI(opts = {}) {
    const S = spec();
    const onAction = typeof opts.onAction === 'function' ? opts.onAction : () => {};
    const emit = (type, payload) => { try { onAction(type, payload); } catch (e) { console.warn('[FUI] onAction(' + type + ') failed:', e && e.message); } };
    const paints = Array.isArray(S.paints) && S.paints.length ? S.paints : [{ id: 'rosso-corsa', name: 'Rosso Corsa', hex: '#d40000', metallic: 0 }];
    const calipers = Array.isArray(S.calipers) && S.calipers.length ? S.calipers : [{ id: 'giallo', name: 'Giallo', hex: '#f5c400' }];
    const rims = Array.isArray(S.rims) && S.rims.length ? S.rims : [{ id: 'forged-dark', name: 'Forged', hex: '#2a2c30' }];
    const drivePos = Array.isArray(S.driveModes) && S.driveModes.length ? S.driveModes : ['WET', 'SPORT', 'RACE', 'CT OFF', 'ESC OFF']; // Selettore
    const hybridPos = Array.isArray(S.hybridModes) && S.hybridModes.length ? S.hybridModes : ['eDRIVE', 'HYBRID', 'PERFORMANCE', 'QUALIFY']; // e-Selettore
    // visible e-Selettore labels (the ids above stay internal: state, emit, comparisons)
    const HYL = S.hybridModeLabels || { eDRIVE: 'ELETTRICO', HYBRID: 'IBRIDO', PERFORMANCE: 'PRESTAZIONI', QUALIFY: 'QUALIFICA' };
    const HYLEN = S.hybridModeLabelsEn || { eDRIVE: 'Electric', HYBRID: 'Hybrid', PERFORMANCE: 'Performance', QUALIFY: 'Qualifying' };
    const hyl = (id) => HYL[id] || id;
    const DML = S.driveModeLabels || {};
    const DMLEN = S.driveModeLabelsEn || { WET: 'Wet', SPORT: 'Sport', RACE: 'Race', 'CT OFF': 'Traction control off', 'ESC OFF': 'Stability control off' };
    const dml = (id) => DML[id] || id;
    const E = S.engine || {};
    const redline = num(E.redlineRpm, 9500), limiter = num(E.limiterRpm, 9600), idle = num(E.idleRpm, 1000);
    const dialMax = Math.ceil((limiter + 1) / 1000) * 1000; // 10 000 for SPEC
    const firing = String(E.firingOrder || '1-7-5-11-3-9-6-12-2-8-4-10').split('-').map((v) => parseInt(v, 10)).filter((v) => v >= 1 && v <= 12);
    const model = S.model || '541 P';
    // identity lines (NEUTRAL.md): the car is the fictional 541 P; the project is the 541 P. No maker name.
    const project = S.project || '541 P — Concept Sports Car';
    const challenge = A('Concept Sports Car', '概念跑车');
    const code = '541-67'; // internal project number (also the Galleria test sheet number)
    const discText = (() => {
      const d = S.disclaimer || 'Original fictional design study for the ' + project + '. Not affiliated with or endorsed by any vehicle manufacturer.';
      return d.includes(project) ? d : d + ' ' + MID + ' ' + project;
    })();
    const HS = hotspotCopy();

    const st = {
      phase: 'loading', mode: 'atelier', load: 0,
      paint: (paints.find((p) => p.id === 'rosso-corsa') || paints[0]).id, caliper: calipers[0].id, rim: rims[0].id,
      livery: false, doors: false, lights: false, bayLight: false, engine: false, autorotate: false, mood: 'studio',
      muted: false, quality: 'high', photo: false, cine: false,
      driveMode: drivePos.includes('SPORT') ? 'SPORT' : drivePos[0], hybridMode: hybridPos.includes('HYBRID') ? 'HYBRID' : hybridPos[0],
      transmission: 'auto', aero: 'auto', wind: 250, yaw: 0, viz: 'smoke', camera: null, chapter: null, hotspot: null,
      touch: 'auto', telemetry: true, help: HELP_DEFAULT,
    };

    // fonts (one stylesheet link, DESIGN §12) + styles
    if (typeof document === 'undefined') throw new Error('FUI needs a DOM');
    if (!document.querySelector('link[data-fui-fonts]')) {
      try {
        for (const href of ['https://fonts.googleapis.com', 'https://fonts.gstatic.com']) document.head.append(h('link', { rel: 'preconnect', href, crossorigin: href.includes('gstatic') ? 'anonymous' : null }));
        document.head.append(h('link', { rel: 'stylesheet', href: FONT_HREF, 'data-fui-fonts': '1' }));
      } catch (e) { /* offline: fall back to system faces */ }
    }
    let styleEl = document.getElementById('fui-style');
    if (!styleEl) { styleEl = h('style', { id: 'fui-style' }); styleEl.textContent = CSS; document.head.append(styleEl); }

    const root = h('div', { class: 'fui', 'data-phase': 'loading', 'data-mode': 'atelier', role: 'application', 'aria-label': (S.name || '541 P') + ' ' + MID + ' ' + (S.project || '541 P — Concept Sports Car') });
    const mount = opts.container || document.body;

    // ════════════════════ LOADER ════════════════════
    const ldNeedle = h('i', { class: 'ld-needle' });
    const ldLine = h('i');
    const ldPct = h('span', { class: 'mono ld-pct' }, '0%');
    const ldCap = h('span', { class: 'serif' }, A('Warming up the engine', '发动机预热') + ELL);
    const cylDots = [];
    const ldCyl = h('div', { class: 'ld-cyl', 'aria-hidden': 'true' });
    for (let c = 1; c <= 12; c++) { const d = h('i', { title: A('Cylinder ', '气缸 ') + c }); cylDots[c] = d; }
    for (let c = 1; c <= 6; c++) ldCyl.append(cylDots[c]);
    for (let c = 7; c <= 12; c++) ldCyl.append(cylDots[c]);
    const foSpans = firing.map((c, i) => h('span', null, (i ? '-' : '') + c));
    const ldFo = h('div', { class: 'mono ld-fo' }, foSpans);
    const ldDialSvg = (() => {
      let t = '';
      for (let r = 0; r <= 10000; r += 500) {
        const a = (-135 + 270 * r / 10000 - 90) * D2R, major = r % 1000 === 0;
        const r0 = major ? 50 : 54, r1 = 59;
        t += `<line x1="${(66 + r0 * Math.cos(a)).toFixed(2)}" y1="${(66 + r0 * Math.sin(a)).toFixed(2)}" x2="${(66 + r1 * Math.cos(a)).toFixed(2)}" y2="${(66 + r1 * Math.sin(a)).toFixed(2)}" stroke="rgba(241,236,226,${major ? 0.55 : 0.25})" stroke-width="${major ? 1.4 : 1}"/>`;
      }
      const a0 = (-135 + 270 * redline / 10000 - 90) * D2R, a1 = (135 - 90) * D2R;
      t += `<path d="M${(66 + 63.5 * Math.cos(a0)).toFixed(2)} ${(66 + 63.5 * Math.sin(a0)).toFixed(2)} A63.5 63.5 0 0 1 ${(66 + 63.5 * Math.cos(a1)).toFixed(2)} ${(66 + 63.5 * Math.sin(a1)).toFixed(2)}" stroke="#d40000" stroke-width="3" fill="none"/>`;
      for (let k = 0; k <= 10; k += 2) { const a = (-135 + 27 * k - 90) * D2R; t += `<text x="${(66 + 40 * Math.cos(a)).toFixed(2)}" y="${(66 + 40 * Math.sin(a) + 3).toFixed(2)}" fill="rgba(241,236,226,.4)" stroke="none" font-size="8.5" font-family="IBM Plex Mono, Menlo, monospace" text-anchor="middle">${k}</text>`; }
      return svgEl(`<svg viewBox="0 0 132 132">${t}</svg>`);
    })();
    const loader = h('div', { class: 'ld' },
      h('div', { class: 'ld-line' }, ldLine),
      h('div', { class: 'ld-top' },
        h('div', { class: 'ld-dial' }, ldDialSvg, ldNeedle, h('i', { class: 'ld-hub' })),
        h('div', { class: 'ld-mark' }, model),
        h('div', { class: 'lab ld-sub' }, A('Project «Sessantasette»', '项目「Sessantasette」') + ' ' + MID + ' ' + code)),
      h('div', { class: 'ld-bot' }, ldCyl, ldFo, h('div', { class: 'ld-cap' }, ldCap, ldPct)));

    // ════════════════════ INTRO ════════════════════
    const tagline = S.tagline || A('1967 in spirit. 2027 in engineering. The prototype returns.', '1967 在灵魂里。2027 在工程里。原型归来。');
    const introGo = h('button', { class: 'in-go', type: 'button', 'aria-label': A('Enter', '进入') },
      h('span', { class: 'ring' }, icon('arrow')), h('span', null, h('span', { class: 'serif' }, A('Enter', '进入')), h('span', { class: 'lab' }, B('Enter', '进入'))));
    const intro = h('div', { class: 'in', onclick: () => enter() },
      h('div', { class: 'in-scrim' }),
      h('button', { class: 'in-lang lab', type: 'button', title: A('Language: 中文', '语言：English'), onclick: (e) => { e.stopPropagation(); toggleLang(); } }, LANG_TOGGLE_LABEL),
      h('div', { class: 'in-box' },
        h('div', { class: 'lab in-kick' }, challenge + ' ' + MID + ' 2027'),
        h('h1', { class: 'in-mark' }, model),
        h('i', { class: 'tric in-tric' }),
        h('p', { class: 'serif in-tag' }, tagline),
        h('div', { class: 'lab in-echo' }, S.taglineEn || B('1967 in spirit. 2027 in engineering. The prototype returns.', '1967 在灵魂里。2027 在工程里。原型归来。'), h('br'), B('Not retro. A continuation.', '不复古，是延续。')),
        h('div', { class: 'in-row' }, introGo,
          h('div', { class: 'in-hp' }, icon('headphones'), h('span', { class: 'lab' }, A('Headphones recommended', '建议佩戴耳机'))))),
      h('div', { class: 'in-meta mono' },
        h('div', null, h('b', null, code), ' ' + MID + ' ' + A('Project «Sessantasette»', '项目「Sessantasette」')), h('div', null, 'Futurismo Classico'),
        h('div', null, fmt(num(E.displacementL, 6.492) * 1000, 0) + ' cm³ ' + MID + ' ' + (E.layout || 'V12 65°') + ' ' + MID + ' ' + fmt(sysCv(S)) + ' cv')));

    // ════════════════════ TOP BAR ════════════════════
    const btnHelp = h('button', { class: 'ib', type: 'button', title: A('Help (?)', '帮助 (?)'), 'aria-label': A('Help', '帮助'), onclick: () => toggleHelp() }, icon('help'));
    const qLabel = h('span', { class: 'lab' }, A('High', '高'));
    const qFps = h('div', { class: 'qfps mono' }, NDASH);
    const qPop = h('div', { class: 'qpop panel', role: 'menu' });
    const qBtns = QUALITY.map((q) => { const b = h('button', { type: 'button', role: 'menuitem', onclick: (e) => { e.stopPropagation(); setQuality(q.id, true); qPop.classList.remove('open'); } }, h('span', { class: 'serif', style: 'font-size:17px' }, q.it), h('span', { class: 'lab en' }, q.en)); b.__id = q.id; qPop.append(b); return b; });
    qPop.append(qFps);
    const btnQ = h('button', { class: 'ib pill', type: 'button', title: A('Quality', '画质'), 'aria-label': A('Quality', '画质'), onclick: (e) => { e.stopPropagation(); qPop.classList.toggle('open'); } }, icon('quality'), qLabel);
    const btnAudio = h('button', { class: 'ib', type: 'button', title: 'Audio', 'aria-label': 'Audio', onclick: () => setMuted(!st.muted, true) }, icon('audio'));
    const btnPhoto = h('button', { class: 'ib', type: 'button', title: A('Photo mode (P)', '拍照模式 (P)'), 'aria-label': A('Photo mode', '拍照模式'), onclick: () => setPhoto(true, true) }, icon('photo'));
    const btnMenu = h('button', { class: 'ib', type: 'button', title: 'Menu (Esc)', 'aria-label': A('Menu', '菜单'), onclick: () => toggleMenu() }, icon('menu'));
    const btnLang = h('button', { class: 'ib pill', type: 'button', title: A('Language: 中文', '语言：English'), 'aria-label': A('Switch to Chinese', 'Switch to English'), onclick: () => toggleLang() }, h('span', { class: 'lab', style: 'font-size:10px' }, LANG_TOGGLE_LABEL));
    const topbar = h('header', { class: 'tb chrome vz v-all' },
      h('div', { class: 'tb-mark' }, h('div', { class: 'wm' }, model), h('div', { class: 'lab tb-sub' }, h('span', { class: 'tb-proj' }, challenge + ' ' + MID + ' '), MID + ' 2027'), h('i', { class: 'tric' })),
      h('div', { class: 'tb-ic pe' }, btnHelp, h('div', { class: 'qwrap' }, btnQ, qPop), btnLang, btnAudio, btnPhoto, btnMenu));

    // ════════════════════ NAV + FOOTER ════════════════════
    const navUl = h('i', { class: 'nav-ul' });
    const navBtns = {};
    const nav = h('nav', { class: 'nav chrome vz v-all pe', 'aria-label': A('Modes', '模式') });
    MODES.forEach((m, i) => {
      if (i) nav.append(h('i', { class: 'sep' }));
      const b = h('button', { type: 'button', 'data-mode': m.id, onclick: () => requestMode(m.id) }, h('span', { class: 'serif' }, m.it), h('span', { class: 'lab' }, m.en));
      navBtns[m.id] = b; nav.append(b);
    });
    nav.append(navUl);
    const disc = h('div', { class: 'disc' }, discText);

    // ════════════════════ ATELIER ════════════════════
    const chBtns = {};
    const chs = h('div', { class: 'chs' }, CHAPTERS.map((c) => { const b = h('button', { class: 'ch', type: 'button', onclick: () => chapter(c.act) }, h('span', { class: 'mono' }, c.n), h('span', { class: 'serif' }, c.it), h('span', { class: 'lab' }, c.en)); chBtns[c.act] = b; return b; }));
    const viewBtns = {};
    const views = h('div', { class: 'views' }, VIEWS.map((v) => { const b = h('button', { class: 'chip lab', type: 'button', title: v.en, onclick: () => { setCamera(v.id); emit('camera', v.id); } }, v.it); viewBtns[v.id] = b; return b; }));
    const rail = h('div', { class: 'rail chrome vz lt v-at pe' }, h('div', { class: 'lab rail-h' }, A('Chapters', '章节')), chs, views);

    // Configura drawer
    const paintBtns = {}, calBtns = {}, rimBtns = {};
    const pName = h('span', { class: 'mono' }), pFin = h('span', { class: 'lab' });
    const secPaint = h('div', { class: 'sec' }, secHead('Colore', 'Paint'),
      h('div', { class: 'paints' }, paints.map((p) => { const b = h('button', { class: 'pc', type: 'button', title: p.name, 'aria-label': p.name, style: 'background:' + paintBg(p), onclick: () => { setPaint(p.id); emit('paint', p.id); } }); paintBtns[p.id] = b; return b; })),
      h('div', { class: 'pname' }, pName, pFin));
    const calName = h('span');
    const secCal = h('div', { class: 'sec' }, secHead('Pinze', 'Calipers'),
      h('div', { class: 'cals' }, calipers.map((c) => { const b = h('button', { class: 'cal', type: 'button', onclick: () => { setCaliper(c.id); emit('caliper', c.id); } }, h('i', { style: 'background:' + c.hex }), c.name); calBtns[c.id] = b; return b; })));
    const rimName = h('div', { class: 'rimname' });
    const secRim = h('div', { class: 'sec' }, secHead('Cerchi', 'Wheels · Stella 67'),
      h('div', { class: 'rims' }, rims.map((r) => { const b = h('button', { class: 'rim', type: 'button', title: r.name, 'aria-label': r.name, onclick: () => { setRim(r.id); emit('rim', r.id); } }, wheelGlyph(r.hex)); rimBtns[r.id] = b; return b; })), rimName);
    function secHead(it, en) { const z = zhOf(en); return h('div', { class: 'sec-h' }, h('span', { class: 'serif' }, A(en, z)), h('span', { class: 'lab' }, B(en, z))); }
    function tgl(it, en, key, action) {
      const b = h('button', { class: 'tg', type: 'button', onclick: () => { const v = !st[key]; st[key] = v; refreshToggles(); emit(action, v); } }, h('span', { class: 't' }, h('span', { class: 'serif' }, A(en, zhOf(en))), h('span', { class: 'lab' }, B(en, zhOf(en)))), h('span', { class: 'sw' }));
      b.__key = key; return b;
    }
    const tgLivery = tgl('Livrea Endurance ’67', 'Livery · race roundels', 'livery', 'livery');
    const tgDoors = tgl('Porte', 'Doors · butterfly', 'doors', 'doors');
    const tgLights = tgl('Fari', 'Lights · twelve cells', 'lights', 'lights');
    const tgBay = tgl('Vano motore', 'Engine bay light', 'bayLight', 'bayLight');
    const moodBtns = {};
    const secMore = h('div', { class: 'sec' }, secHead('Allestimento', 'Setup'), tgLivery, tgDoors, tgLights, tgBay,
      h('div', { class: 'tg', style: 'cursor:default' }, h('span', { class: 't' }, h('span', { class: 'serif' }, A('Mood', '氛围')), h('span', { class: 'lab' }, B('Mood', '氛围'))),
        h('span', { style: 'display:flex;gap:6px' }, MOODS.map((m) => { const b = h('button', { class: 'chip lab', type: 'button', style: 'height:26px;font-size:8.5px', onclick: () => { st.mood = m.id; refreshToggles(); emit('mood', m.id); } }, m.it); moodBtns[m.id] = b; return b; }))));
    const drBody = h('div', { class: 'dr-body' }, secPaint, secCal, secRim, secMore);
    // compact layouts: the whole header toggles the sheet (tap, or swipe up / down); 'Tutto · All' is its visible label
    const drExp = h('button', { class: 'lab gexp', type: 'button', style: 'color:var(--grigio);font-size:8.5px;align-items:center;gap:4px' }, A('All', '全部'));
    function sheet(on) { cls(drawer, 'exp', on); dat(root, 'sheet', on && st.mode === 'atelier'); txt(drExp, on ? A('Close', '关闭') : A('All', '全部')); }
    const drHead = h('div', { class: 'dr-h' }, h('span', { class: 'serif' }, A('Configure', '配置')), h('span', { style: 'display:flex;gap:12px;align-items:baseline' }, h('span', { class: 'lab en' }, B('Configure', '配置')), drExp));
    {
      let sw = null, swiped = false;
      drHead.addEventListener('pointerdown', (e) => { if (!compact()) return; sw = { y: e.clientY, id: e.pointerId }; try { drHead.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ } });
      drHead.addEventListener('pointermove', (e) => { if (!sw || e.pointerId !== sw.id) return; const dy = e.clientY - sw.y; if (Math.abs(dy) > 30) { sheet(dy < 0); sw = null; swiped = true; } });
      const end = () => { sw = null; };
      drHead.addEventListener('pointerup', end); drHead.addEventListener('pointercancel', end);
      drHead.addEventListener('click', () => { if (swiped) { swiped = false; return; } if (compact()) sheet(!drawer.classList.contains('exp')); });
    }
    const drMore = h('button', { class: 'dr-more lab', type: 'button', 'aria-label': A('More options', '更多选项'), onclick: () => { try { drBody.scrollBy({ top: Math.max(120, drBody.clientHeight * 0.7), behavior: 'smooth' }); } catch (_) { drBody.scrollTop += 200; } } }, A('More ↓', '更多 ↓'));
    function refreshDrMore() { const can = !(compact() && !drawer.classList.contains('exp')) && drBody.scrollHeight - drBody.clientHeight - drBody.scrollTop > 6; cls(drawer, 'dmore', can); }
    drBody.addEventListener('scroll', refreshDrMore, { passive: true });
    const drawer = h('aside', { class: 'drawer panel chrome vz rt v-at pe', 'aria-label': A('Configure', '配置') },
      drHead,
      drBody, drMore,
      h('div', { class: 'dr-foot mono' }, h('span', null, model + ' ' + MID + ' ' + A('Style Room', '造型室')), h('span', null, A('Emilia · Italy', '艾米利亚 · 意大利'))));
    try { new ResizeObserver(refreshDrMore).observe(drBody); } catch (_) { /* older browsers: scroll / resize events only */ }
    // action bar + ENGINE START STOP
    const act = (ic, it, en, fn) => h('button', { class: 'act', type: 'button', title: A(en, zhOf(en)) + ' · ' + B(en, zhOf(en)), onclick: fn }, icon(ic), h('span', { class: 'lab' }, A(en, zhOf(en))));
    const aDoors = act('doors', 'Porte', 'Doors', () => { st.doors = !st.doors; refreshToggles(); emit('doors', st.doors); });
    const aLights = act('lights', 'Fari', 'Lights', () => { st.lights = !st.lights; refreshToggles(); emit('lights', st.lights); });
    const aBlip = act('blip', 'Colpo di gas', 'Throttle blip', () => { if (st.engine) { emit('blip'); blipFx(); } else toast(A('Engine off.', '发动机未启动。'), 'Engine off'); });
    const aRot = act('rotate', 'Rotazione', 'Auto-rotate', () => { st.autorotate = !st.autorotate; refreshToggles(); emit('autorotate', st.autorotate); });
    const engPrg = svgEl('<svg class="ring" viewBox="0 0 104 104"><circle class="trk" cx="52" cy="52" r="50"/><circle class="prg" cx="52" cy="52" r="50"/></svg>');
    const engPrgC = engPrg.querySelector('.prg');
    const engDots = [];
    const engDotWrap = h('div', { class: 'dots' });
    for (let c = 1; c <= 12; c++) { // bank 1 (cyl 1–6) on the right half, bank 2 (7–12) on the left, like the lamps
      const k = c <= 6 ? c - 1 : c - 7, side = c <= 6 ? 1 : -1;
      const R = 47, d = h('i');
      // angle clockwise from top: bank 1 spans 15°…165° (right), bank 2 spans 345°…195° (left)
      const ang = (side > 0 ? 15 + k * 30 : 345 - k * 30) * D2R;
      d.style.transform = `translate(${(R * Math.sin(ang)).toFixed(1)}px,${(-R * Math.cos(ang)).toFixed(1)}px)`;
      engDots[c] = d; engDotWrap.append(d);
    }
    const engCap = h('div', { class: 'eng-cap lab' });
    const engRpm = h('span', { class: 'eng-rpm mono' });
    const engBtn = h('button', { class: 'eng-btn', type: 'button', 'aria-label': A('Engine start / stop', '发动机启动 / 停止') }, h('span', null, A('Engine', '发动机')), h('b', null, A('START', '启动')), h('span', { class: 'lo' }, A('Start · Stop', '启动 · 停止')));
    const eng = h('div', { class: 'eng' }, engPrg, engDotWrap, engBtn, engCap, engRpm);
    const acts = h('div', { class: 'acts chrome vz v-at pe' }, aDoors, aLights, eng, aBlip, aRot);

    // hotspots + card
    const hsl = h('div', { class: 'hsl chrome vz v-at v-ga' });
    const cardK = h('div', { class: 'k mono' }), cardH = h('h3'), cardEn = h('div', { class: 'lab' }), cardP = h('p'), cardRef = h('div', { class: 'ref' });
    const cardLn = h('i', { class: 'card-ln chrome', 'aria-hidden': 'true' });
    const card = h('div', { class: 'card panel pe chrome', role: 'dialog' }, h('button', { class: 'x', type: 'button', 'aria-label': A('Close', '关闭'), onclick: () => closeCard(true) }, icon('close')), cardK, cardH, cardEn, cardP, cardRef);


    // Scheda tecnica (the overlay sheets scroll inside .sh-b, each with a 'Più · More ↓' cue)
    let specMore = null, helpMore = null, menuMore = null, specDynoCv = null, dynoData = null; // dynoData: see dyno()
    const specOv = h('div', { class: 'ov spec', onclick: (e) => { if (e.target === specOv) showSpec(false); } });
    specOv.append(buildSpecSheet());

    // ════════════════════ PISTA ════════════════════
    const dialCv = h('canvas', { 'aria-hidden': 'true' });
    const needleEl = h('div', { class: 'nd' }, h('i'));
    const gearEl = h('div', { class: 'gear' }, 'N');
    const gtagEl = h('div', { class: 'gtag' }, 'AUTO');
    const dspEl = h('div', { class: 'dsp' }, 'giri/min × 1000');
    const leds = []; const ledWrap = h('div', { class: 'leds', 'aria-hidden': 'true' });
    for (let i = 0; i < 10; i++) { const l = h('i'); leds.push(l); ledWrap.append(l); }
    const ledRpm = [6500, 6933, 7367, 7800, 8100, 8400, 8700, 9000, 9167, 9333].map((v) => v * redline / 9500);
    const ledCol = ['g', 'g', 'g', 'r', 'r', 'r', 'r', 'b', 'b', 'b'];
    const launchTx = h('span', null, A('LAUNCH', '弹射')), launchEn = h('small');
    const launchEl = h('div', { class: 'launch' }, launchTx, launchEn);
    const dial = h('div', { class: 'dial' }, dialCv, needleEl, gearEl, gtagEl, dspEl);
    const dialW = h('div', { class: 'dialw' }, launchEl, ledWrap, dial);
    const spdEl = h('b', null, '0');
    // LD / HD fix the aero (clicking the fixed mode again returns to auto); AB is the air-brake, a live indicator only
    const aeroChips = {}; const aeroWrap = h('div', { class: 'aero pe', role: 'group', 'aria-label': A('Aero', '空气动力学') });
    let aeroSetting = 'auto'; // the driver's setting as the physics reports it (state.aero.setting), else the UI's own
    const aeroPick = (m) => {
      const v = aeroSetting === m ? 'auto' : m;
      aeroSetting = v; st.aero = v; emit('aero', v);
      refreshAeroSet();
      toast(A('Aero', '空气动力学') + ' ' + (v === 'auto' ? A('Auto', '自动') : v), AERO.find((a) => a.id === v).en);
    };
    for (const m of ['LD', 'HD']) {
      const en = AERO.find((a) => a.id === m).en;
      const b = h('button', { type: 'button', title: m + ' ' + A('again: auto', '再次点击：自动'), 'aria-label': A('Aero', '空气动力学') + ' ' + m + ', ' + en, onclick: () => aeroPick(m) }, m);
      aeroChips[m] = b; aeroWrap.append(b);
    }
    function refreshAeroSet() { for (const k of ['LD', 'HD']) if (cls(aeroChips[k], 'set', k === aeroSetting)) aeroChips[k].setAttribute('aria-pressed', k === aeroSetting ? 'true' : 'false'); }
    aeroChips.AB = h('i', { title: 'AB ' + MID + ' ' + A('Air-brake, automatic', '空气刹车，自动'), 'aria-label': A('Air-brake indicator', '空气刹车指示') }, 'AB'); aeroWrap.append(aeroChips.AB);
    const aeroSet = h('span', { class: 'mono', style: 'font-size:10.5px;color:var(--grigio)' });
    const wingEl = h('span', { class: 'mono' }), dfEl = h('span', { class: 'mono' });
    const battBar = h('b'), battPct = h('span', { class: 'mono', style: 'font-size:11px' }), eModeEl = h('span', { class: 'lab emd' });
    const motTag = h('span', { class: 'lab' }), motVal = h('span', { class: 'mono' }), motEl = h('span', { class: 'mot' }, motTag, ' ', motVal); // regen (−) vs deploy (+)
    const lampTC = h('i', null, 'TC'), lampABS = h('i', null, 'ABS'), lampESC = h('i', null, 'ESC');
    const transEl = h('button', { class: 'chip lab pe', type: 'button', style: 'height:26px;font-size:9px', title: A('Transmission (M)', '变速箱 (M)'), onclick: () => { setTransmission(st.transmission === 'auto' ? 'manual' : 'auto', true); } }, 'Auto');
    const podL = h('div', { class: 'pod l' },
      h('div', { class: 'kv', style: 'align-items:flex-end' }, h('span', { class: 'lab' }, BI('Aero')), aeroWrap),
      h('div', { class: 'kv', style: 'align-items:flex-end' }, h('span', { class: 'lab' }, BI('Wing')), h('span', { style: 'display:flex;gap:10px;align-items:baseline' }, aeroSet, wingEl)),
      h('div', { class: 'kv hide-m', style: 'align-items:flex-end' }, h('span', { class: 'lab' }, BI('Downforce')), dfEl),
      h('div', { class: 'kv', style: 'align-items:flex-end' }, h('span', { class: 'lab' }, BI('Battery')), h('div', { class: 'batt' }, battPct, h('div', { class: 'bar' }, battBar))),
      h('div', { class: 'kv hide-m', style: 'align-items:flex-end' }, h('span', { class: 'lab' }, BI('e-axle')), eModeEl, motEl));
    const podR = h('div', { class: 'pod r' },
      h('div', { class: 'spd' }, spdEl, h('span', null, 'km/h')),
      h('div', { class: 'kv' }, h('span', { class: 'lab' }, BI('Gearbox')), transEl),
      h('div', { class: 'lamps' }, lampTC, lampABS, lampESC));
    const cluster = h('div', { class: 'clu chrome vz v-pi' }, podL, dialW, podR);
    // cockpit camera: the in-car wheel and cluster carry the frame, so the big tach steps aside for one compact chip
    const ckSpd = h('b', null, '0'), ckGear = h('b', { class: 'g' }, 'N'), ckDelta = h('span', { class: 'mono d' });
    const ckLamps = ['TC', 'ABS', 'ESC'].map((t) => h('i', null, t));
    // the gearbox chip is hidden in this layout, so the chip carries its own AUTO / MAN toggle (tap / click: the other one)
    const ckTrans = h('button', { class: 'ck-t pe', type: 'button', title: A('Transmission (M)', '变速箱 (M)'), onclick: () => setTransmission(st.transmission === 'auto' ? 'manual' : 'auto', true) }, 'AUTO');
    const ckChip = h('div', { class: 'ck chrome' },
      h('div', { class: 'ck-c panel' }, h('span', { class: 'ck-s', 'aria-hidden': 'true' }, ckSpd, h('small', null, 'km/h')), h('i', { class: 'ck-sep' }), ckGear, ckTrans, ckDelta),
      h('div', { class: 'lamps', 'aria-hidden': 'true' }, ckLamps));

    // Selettore (drive modes) & e-Selettore (hybrid modes) — steering-wheel rotaries
    const drv = knob('drive', drivePos, 72, [-80, -40, 0, 40, 80], BI('Drive mode'), (v) => { setDriveMode(v, true); }, dml);
    const hyb = knob('e', hybridPos, 50, [-80, -28, 28, 80], BI('Hybrid mode'), (v) => { setHybridMode(v, true); }, hyl);
    const selBox = h('div', { class: 'sel chrome vz v-pi pe' }, h('div', { class: 'epill' }, h('span', { class: 'lab' }, BI('Hybrid')), hyb.mob2), hyb.el, drv.el);
    const selBoxM = h('div', { class: 'sel-m chrome vz v-pi pe' }, drv.mob, hyb.mob);

    // telemetry
    const ggCv = h('canvas', { width: 280, height: 280 });
    const thB = h('b'), brB = h('b');
    const ggLat = h('span', { class: 'mono' }), ggLong = h('span', { class: 'mono' });
    const whEls = [0, 1, 2, 3].map((i) => {
      const bdisc = h('b', { class: 'bd' }), ty = h('i', { class: 'ty' }, bdisc), ldb = h('b'), tt = h('span', { class: 'mono' }), bt = h('span', { class: 'mono bt' }), sl = h('span', { class: 'mono sl' });
      const el = h('div', { class: 'wh' + (i % 2 ? ' r' : '') }, ty, h('i', { class: 'lb' }, ldb), h('div', { class: 'nums' }, tt, bt, sl));
      el.style.gridColumn = i % 2 ? '3' : '1'; el.style.gridRow = i < 2 ? '1' : '2';
      return { el, ty, bdisc, ldb, tt, bt, sl };
    });
    const teleDynoCv = h('canvas', { 'aria-hidden': 'true' }), dynRd = h('span', { class: 'mono' });
    const carTop = svgEl('<svg class="car" viewBox="0 0 56 120" preserveAspectRatio="xMidYMid meet"><path d="M28 3c-9 0-15 4-17 11l-1.5 14c-.8 5 1 8 1 12v36c0 5-1.5 9-1 14l1.5 12c1 8 7 15 17 15s16-7 17-15l1.5-12c.5-5-1-9-1-14V40c0-4 1.8-7 1-12L45 14C43 7 37 3 28 3z"/><path d="M17 42c3-5 19-5 22 0l-2 26c-5 3-13 3-18 0z" /></svg>');
    const teleBody = h('div', { class: 'tele-b' },
      h('div', { class: 'gg' }, ggCv, h('div', { class: 'pedals' }, h('div', { class: 'th' }, h('i', { class: 'pb' }, thB), h('span', { class: 'lab' }, A('Throttle', '油门'))), h('div', { class: 'br' }, h('i', { class: 'pb' }, brB), h('span', { class: 'lab' }, A('Brake', '刹车'))))),
      h('div', { class: 'ggv' }, ggLat, ggLong),
      h('div', { class: 'dyn' }, h('div', { class: 'dyn-h' }, h('span', { class: 'lab' }, BI('Dyno')), dynRd), teleDynoCv),
      h('div', { class: 'whs' }, carTop, whEls.map((w) => w.el)),
      h('div', { class: 'wleg mono' }, h('span', null, h('i', { class: 'k1' }), A('tyre', '轮胎')), h('span', null, h('i', { class: 'k2' }), A('brake °C', '刹车 °C')), h('span', null, h('i', { class: 'k3' }), A('slip', '滑移')), h('span', null, h('i', { class: 'k4' }), A('load', '载荷'))));
    const teleMin = h('button', { type: 'button', class: 'lab', onclick: () => { st.telemetry = !st.telemetry; cls(tele, 'min', !st.telemetry); txt(teleMin, st.telemetry ? A('Collapse', '收起') : A('Expand', '展开')); } }, A('Collapse', '收起'));
    const tele = h('div', { class: 'tele panel chrome vz v-pi pe' }, h('div', { class: 'tele-h' }, h('span', null, h('span', { class: 'serif' }, A('Telemetry', '遥测')), h('span', { class: 'lab en', style: 'margin-left:8px;font-size:8.5px' }, B('Telemetry', '遥测'))), teleMin), teleBody);
    tele.addEventListener('click', (e) => { if (!st.telemetry && !teleMin.contains(e.target)) teleMin.click(); }); // collapsed: the whole card expands it

    // lap & sectors
    const lapNo = h('span', { class: 'lab' }), lapT = h('div', { class: 'lap-t' }, fmtLap(0)), lapD = h('div', { class: 'lap-d mono' });
    const secEls = [0, 1, 2].map((i) => { const v = h('span', { class: 'mono' }, fmtSplit(0)); const el = h('div', null, h('span', { class: 'lab' }, A('Sector', '赛段') + ' ' + (i + 1)), v); return { el, v }; });
    const lastEl = h('span', { class: 'v' }), bestEl = h('span', { class: 'v' });
    const lapBox = h('div', { class: 'lap panel chrome vz rt v-pi' },
      h('div', { class: 'lap-h' }, h('span', { class: 'lab' }, BI('Lap')), lapNo),
      lapT, lapD, h('div', { class: 'secs' }, secEls.map((s) => s.el)),
      h('div', { class: 'row' }, h('span', { class: 'k' }, A('Last', '上一圈'), h('small', null, B('Last', '上一圈'))), h('span', { class: 'd' }), lastEl),
      h('div', { class: 'row', style: 'border-bottom:0' }, h('span', { class: 'k' }, A('Best lap', '最快圈'), h('small', null, B('Best lap', '最快圈'))), h('span', { class: 'd' }), bestEl));

    // camera chip, air-brake callout, hint
    const camIt = h('span', { class: 'serif' }), camEn = h('span', { class: 'lab' }), cornerEl = h('div', { class: 'cn' });
    const pcamBtn = h('button', { class: 'row1', type: 'button', title: A('Camera (C)', '视角 (C)'), 'aria-label': A('Next camera', '切换视角'), onclick: () => { emit('camera', 'next'); cls(pcam, 'dim', false); } }, icon('camera'), camIt, camEn);
    const pReset = h('button', { class: 'ib sm', type: 'button', title: A('Reset (R)', '重置 (R)'), 'aria-label': A('Reset', '重置'), onclick: () => { emit('reset'); toast(A('Reset', '重置'), 'Reset'); } }, icon('reset'));
    const pcam = h('div', { class: 'pcam chrome vz v-pi' }, h('div', { class: 'pcr pe' }, pcamBtn, pReset), cornerEl);
    const frenG = h('span', { class: 'xp' });
    const fren = h('div', { class: 'fren chrome' }, h('div', { class: 'lab' }, A('Air-brake', '空气刹车')), frenG, h('div', { class: 'lab en' }, BI('peak deceleration')));
    const kb = (...k) => k.map((x) => h('kbd', null, x));
    const hint = h('div', { class: 'hint chrome vz v-pi' },
      h('span', null, kb('W', 'S'), A('throttle', '油门') + ' ' + MID + ' ' + A('brake', '刹车')), h('span', null, kb('A', 'D'), A('steer', '转向')), h('span', null, kb('E', 'Q'), A('gears', '挡位')),
      h('span', null, kb('M'), A('auto', '自动') + ' ' + MID + ' ' + A('manual', '手动')),
      h('span', null, kb('C'), A('camera', '视角')), h('span', null, kb('1–5'), A('modes', '模式')), h('span', null, kb('?'), A('help', '帮助')));

    // touch controls
    const tKnob = h('i', { class: 'kn' });
    const tSteer = h('div', { class: 't-steer' }, h('span', { class: 'lab' }, BI('Steer')), tKnob);
    const tGas = h('div', { class: 't-ped t-gas' }, h('span', { class: 'lab' }, A('Throttle', '油门')));
    const tBrk = h('div', { class: 't-ped t-brk' }, h('span', { class: 'lab' }, A('Brake', '刹车')));
    const tUp = h('div', { class: 't-pad t-up', role: 'button', 'aria-label': A('Upshift', '升挡') }, '+');
    const tDn = h('div', { class: 't-pad t-dn', role: 'button', 'aria-label': A('Downshift', '降挡') }, MINUS);
    const touchL = h('div', { class: 'touch chrome' }, tSteer, tDn, tUp, tBrk, tGas);
    const touchIn = { throttle: 0, brake: 0, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false, active: false };

    // ════════════════════ GALLERIA ════════════════════
    const gDate = h('span');
    const windOut = h('b', null, '250');
    const windRng = h('input', { class: 'rng', type: 'range', min: '0', max: '350', step: '5', value: '250', 'aria-label': A('Wind speed', '风速') });
    const vizBtns = {}, aeroBtns = {};
    const vizRow = h('div', { class: 'chips' }, VIZ.map((v) => { const b = h('button', { class: 'chip', type: 'button', title: v.en, onclick: () => { st.viz = v.id; refreshGal(); emit('viz', v.id); } }, v.it); vizBtns[v.id] = b; return b; }));
    const aeroRow = h('div', { class: 'chips' }, AERO.map((a) => { const b = h('button', { class: 'chip', type: 'button', title: a.en, onclick: () => { st.aero = a.id; refreshGal(); emit('aero', a.id); } }, a.it); aeroBtns[a.id] = b; return b; }));
    const gWing = h('span', { class: 'mono', style: 'color:var(--grigio);font-size:10.5px' });
    const yawOut = h('span', { class: 'mono', style: 'font-size:12px' }, '0.0°');
    const yawRng = h('input', { class: 'rng yaw', type: 'range', min: '-10', max: '10', step: '0.5', value: '0', 'aria-label': A('Yaw', '偏航角') });
    const gViewBtns = {};
    const gViewRow = h('div', { class: 'chips' }, GVIEWS.map((v) => { const b = h('button', { class: 'chip', type: 'button', title: v.en, onclick: () => { setCamera(v.id); emit('camera', v.id); } }, v.it); gViewBtns[v.id] = b; return b; }));
    const R = (k, en, cls2) => { const v = h('span', { class: 'v' }); const row = h('div', { class: 'row' + (cls2 ? ' ' + cls2 : '') }, h('span', { class: 'k' }, en ? A(en, zhOf(en)) : k, en ? h('small', null, ' ' + B(en, zhOf(en))) : null), h('span', { class: 'd' }), v); return { row, v }; };
    const gr = {
      wind: R('Vento', 'Wind'), drag: R('Resistenza', 'Drag'), df: R('Carico', 'Downforce'), dfF: R('Anteriore', 'Front', 'ind'), dfR: R('Posteriore', 'Rear', 'ind'),
      cd: R('Cd'), cla: R('ClA'), ld: R('L/D'), bal: R('Bilanciamento', 'Balance'), pw: R('Potenza assorbita', 'Drag power'), yaw: R('Imbardata', 'Yaw'), side: R('Forza laterale', 'Side force', 'ind'),
    };
    const balF = h('i', { class: 'f' }), balR = h('i', { class: 'r' }), balL = h('span'), balRt = h('span');
    const curveCv = h('canvas', { width: 620, height: 240 });
    const gFlow = h('span', { class: 'ga-flow mono', role: 'status' });
    const galBody = h('div', { class: 'gal-b' }); // filled below; the bench scrolls, with the shared 'Più · More ↓' cue
    const galMore = moreCue(galBody);
    const galExp = h('button', { class: 'lab gexp', type: 'button', style: 'color:var(--grigio);font-size:8.5px', onclick: () => gal.classList.toggle('exp') }, A('Data', '数据'));
    const gal = h('aside', { class: 'gal panel chrome vz rt v-ga pe', 'aria-label': A('Wind Tunnel', '风洞') },
      h('div', { class: 'gal-perf' }),
      fill(galBody,
        h('div', { class: 'gal-hd' }, A('TEST N° ', '试验编号 ') + code + ' ' + MID + ' ' + A('WIND TUNNEL', '风洞'), h('br'), A('AERODYNAMICS DEPT', '空气动力学部门') + ' ' + MID + ' ' + A('EMILIA', '艾米利亚'), h('br'), gDate),
        h('div', { class: 'gal-sec' }, h('span', { class: 'lab', style: 'display:flex;justify-content:space-between' }, BI('Wind speed'), galExp),
          h('div', { class: 'wind' }, windOut, h('span', null, 'km/h')), windRng, h('div', { class: 'ticks' }, ['0', '100', '200', '250', '350'].map((t) => h('span', null, t))),
          h('div', { class: 'more' }, h('span', { class: 'lab', style: 'display:flex;justify-content:space-between;align-items:baseline;margin-top:12px' }, h('span', null, BI('Yaw')), yawOut), yawRng,
            h('div', { class: 'ticks' }, [MINUS + '10°', MINUS + '5°', '0°', '+5°', '+10°'].map((t) => h('span', null, t))))),
        h('div', { class: 'gal-sec' }, h('span', { class: 'lab' }, BI('View')), vizRow,
          h('span', { class: 'lab', style: 'display:flex;justify-content:space-between;margin-top:12px' }, h('span', null, BI('Wing mode')), gWing), aeroRow, gFlow,
          h('div', { class: 'more' }, h('span', { class: 'lab', style: 'display:block;margin-top:12px' }, BI('Camera')), gViewRow)),
        h('div', { class: 'gal-sec' }, h('span', { class: 'lab' }, BI('Readings')), gr.wind.row, gr.drag.row, gr.df.row, gr.dfF.row, gr.dfR.row, gr.cd.row, gr.cla.row,
          h('div', { class: 'more' }, gr.ld.row, gr.bal.row, gr.pw.row, gr.yaw.row, gr.side.row,
            h('div', { class: 'bal' }, h('div', { class: 'bb' }, balF, balR), h('div', { class: 'bl' }, balL, balRt)))),
        h('div', { class: 'gal-sec more', style: 'border-bottom:0' }, h('span', { class: 'lab' }, BI('Downforce vs speed')),
          h('div', { class: 'curve' }, curveCv, h('div', { class: 'lg' }, h('span', null, h('i', { style: 'background:#5c5e62' }), 'LD'), h('span', null, h('i', { style: 'background:var(--avorio)' }), 'HD'), h('span', null, h('i', { style: 'background:var(--giallo)' }), 'AB')))),
        h('div', { class: 'gal-ft' }, 'F = ½ρv²·ClA ' + MID + ' D = ½ρv²·Cd·A ' + MID + ' ρ ' + fmt(num(pick(S, 'aero.rho', 1.225), 1.225), 3) + ' kg/m³ ' + MID + ' A ' + fmt(num(pick(S, 'aero.frontalArea', 1.88), 1.88), 2) + ' m²')), galMore);
    const gHeroW = h('b', null, '250'), gHeroDf = h('span', { class: 'mono' }), gHeroDr = h('span', { class: 'mono' });
    const cpl = h('div', { class: 'cpl off' }, h('span', { class: 'lab', style: 'color:var(--grigio);font-size:8.5px' }, BI('Cp')), h('div', { class: 'bar', style: 'margin-top:6px' }), h('div', { class: 'ends' }, h('span', null, MINUS + '1.5'), h('span', null, '0'), h('span', null, '+1')));
    const ghero = h('div', { class: 'ghero panel chrome vz v-ga' }, h('span', { class: 'lab' }, BI('Wind')), h('div', { class: 'big' }, gHeroW, h('span', null, 'km/h')),
      h('div', { class: 'sub' }, h('div', { class: 'kv' }, h('span', { class: 'lab' }, BI('Downforce')), gHeroDf), h('div', { class: 'kv' }, h('span', { class: 'lab' }, BI('Drag')), gHeroDr)), cpl);

    // ════════════════════ OVERLAYS ════════════════════
    const helpOv = h('div', { class: 'ov help', onclick: (e) => { if (e.target === helpOv) toggleHelp(false); } });
    const menuOv = h('div', { class: 'ov menu', onclick: (e) => { if (e.target === menuOv) toggleMenu(false); } });
    const toasts = h('div', { class: 'toasts' });
    const wipe = h('div', { class: 'wipe', 'aria-hidden': 'true' });
    const wipeRows = [];
    for (let i = 0; i < 40; i++) { const r = h('i', { style: `top:${(i * 2.5).toFixed(2)}%;height:calc(2.5% + 1px)` }); wipeRows.push(r); wipe.append(r); }
    const lbx = h('div', { class: 'lbx' });
    const ttlTag = h('div', { class: 'serif' });
    const ttl = h('div', { class: 'ttl' }, h('div', { class: 'xp' }, model), h('i', { class: 'tric' }), ttlTag, h('div', { class: 'lab en', style: 'margin-top:8px' }, A('The prototype returns.', '原型归来。')));
    const shotBar = h('div', { class: 'shot pe' },
      h('button', { class: 'act', type: 'button', onclick: () => emit('shutter') }, icon('shutter'), h('span', { class: 'lab' }, BI('Capture'))),
      h('button', { class: 'act', type: 'button', onclick: () => setPhoto(false, true) }, icon('close'), h('span', { class: 'lab' }, BI('Exit'))));

    const menuModeBtns = {}, menuQBtns = {};
    const menuAudio = h('button', { class: 'chip', type: 'button', onclick: () => setMuted(!st.muted, true) });
    root.append(h('i', { class: 'scr t', 'aria-hidden': 'true' }), h('i', { class: 'scr b', 'aria-hidden': 'true' }), lbx, hsl, rail, drawer, acts, cardLn, card, cluster, ckChip, selBox, selBoxM, tele, lapBox, pcam, fren, hint, gal, ghero, touchL, topbar, nav, specOv, helpOv, menuOv, ttl, shotBar, toasts, intro, loader, wipe, disc);
    mount.append(root);
    buildHelp(); buildMenu();

    // ════════════════════ interactions ════════════════════
    // Buttons never keep focus after a pointer click, so Space / WASD / arrows go to the game.
    root.addEventListener('pointerup', () => { requestAnimationFrame(() => { const a = document.activeElement; if (a && root.contains(a) && a.tagName !== 'TEXTAREA' && !(a.tagName === 'INPUT' && a.type === 'text')) a.blur(); }); }, true);
    document.addEventListener('click', (e) => { if (!qPop.contains(e.target) && e.target !== btnQ) qPop.classList.remove('open'); });

    // engine start: hold 1.2 s (DESIGN §11.2 Accensione); press to stop when running
    const HOLD = 1.2;
    let hold = null;
    let holdDone = false; // the click that ends a completed hold must not also stop the engine it just started
    engBtn.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      holdDone = false;
      if (st.engine) return;
      try { engBtn.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      hold = { t0: now(), id: e.pointerId }; engPrgC.style.transition = '';
      const step = () => {
        if (!hold) return;
        const p = clamp((now() - hold.t0) / 1000 / HOLD, 0, 1);
        engPrgC.style.strokeDashoffset = String(314.16 * (1 - p));
        if (p >= 1) { hold = null; holdDone = true; engineOn(true, true); return; }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    const endHold = () => {
      if (!hold) return;
      const p = (now() - hold.t0) / 1000 / HOLD; hold = null;
      engPrgC.style.transition = 'stroke-dashoffset .4s ease'; engPrgC.style.strokeDashoffset = '314.16';
      setTimeout(() => { engPrgC.style.transition = ''; }, 420);
      if (p < 1) { holdDone = false; flashEngCap(); if (!st.engine) shortPressFx(p); }
    };
    let shortToastT = -1e9;
    function shortPressFx(p) {
      try {
        const from = 314.16 * (1 - clamp(p, 0, 1)), peak = 314.16 * (1 - Math.max(clamp(p, 0, 1), 0.34));
        engPrgC.animate([{ strokeDashoffset: from, stroke: '#f6c700' }, { strokeDashoffset: peak, stroke: '#f6c700', offset: 0.4 }, { strokeDashoffset: 314.16, stroke: '#f1ece2' }], { duration: 350, easing: 'ease-out' });
        if (!reduced) engBtn.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-2px)' }, { transform: 'translateX(2px)' }, { transform: 'translateX(-2px)' }, { transform: 'translateX(1px)' }, { transform: 'translateX(0)' }], { duration: 350, easing: 'ease-out' });
      } catch (_) { /* no Web Animations: the caption flash and the toast remain */ }
      const t = now(); if (t - shortToastT > 4000) { shortToastT = t; toast(A('Hold to start', '长按启动'), 'Hold to start'); }
    }
    engBtn.addEventListener('pointerup', endHold); engBtn.addEventListener('pointercancel', endHold); engBtn.addEventListener('lostpointercapture', endHold);
    engBtn.addEventListener('click', () => { if (holdDone) { holdDone = false; return; } if (st.engine && !hold) engineOn(false, true); });
    engBtn.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && !st.engine) { e.preventDefault(); engineOn(true, true); } });
    function flashEngCap() { engCap.innerHTML = ''; engCap.append(h('b', null, A('Hold to start.', '长按启动。')), B('Hold to start', '长按启动')); cls(engCap, 'flash', true); clearTimeout(flashEngCap.t); flashEngCap.t = setTimeout(refreshEngine, 2600); }
    let primeT = 0;
    function engineOn(on, user) {
      st.engine = !!on; st.engineT = now();
      if (on) { primeT = now(); startSweep(); }
      refreshEngine();
      if (user) { emit('engine', st.engine); if (!on) toast(A('Engine off.', '发动机已关闭。'), 'Engine off'); }
    }
    function blipFx() { st.blipT = now(); }

    // wind slider
    let windEmitT = 0;
    windRng.addEventListener('input', () => { st.wind = +windRng.value; refreshGal(); const t = now(); if (t - windEmitT > 50) { windEmitT = t; emit('wind', st.wind); } clearTimeout(windRng.__t); windRng.__t = setTimeout(() => emit('wind', st.wind), 60); });
    windRng.addEventListener('change', () => { emit('wind', st.wind); windRng.blur(); });
    let yawEmitT = 0;
    yawRng.addEventListener('input', () => { st.yaw = +yawRng.value; refreshGal(); const t = now(); if (t - yawEmitT > 50) { yawEmitT = t; emit('yaw', st.yaw); } clearTimeout(yawRng.__t); yawRng.__t = setTimeout(() => emit('yaw', st.yaw), 60); });
    yawRng.addEventListener('change', () => { emit('yaw', st.yaw); yawRng.blur(); });
    yawRng.addEventListener('dblclick', () => { st.yaw = 0; refreshGal(); emit('yaw', 0); });

    // touch controls
    function bindPress(el, on, off) {
      el.addEventListener('pointerdown', (e) => { e.preventDefault(); try { el.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ } cls(el, 'on', true); on(e); touchIn.active = true; });
      const up = () => { cls(el, 'on', false); off && off(); };
      el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); el.addEventListener('lostpointercapture', up);
    }
    bindPress(tGas, () => { touchIn.throttle = 1; }, () => { touchIn.throttle = 0; });
    bindPress(tBrk, () => { touchIn.brake = 1; }, () => { touchIn.brake = 0; });
    bindPress(tUp, () => { touchIn.shiftUp = true; emit('shiftUp'); });
    bindPress(tDn, () => { touchIn.shiftDown = true; emit('shiftDown'); });
    {
      let sid = null;
      const upd = (e) => { const r = tSteer.getBoundingClientRect(); const v = clamp((e.clientX - (r.left + r.width / 2)) / (r.width / 2 - 32), -1, 1); touchIn.steer = v; tKnob.style.transform = `translateX(${(v * (r.width / 2 - 36)).toFixed(1)}px) rotate(${(v * 60).toFixed(0)}deg)`; };
      tSteer.addEventListener('pointerdown', (e) => { e.preventDefault(); sid = e.pointerId; try { tSteer.setPointerCapture(sid); } catch (_) { /* ignore */ } touchIn.active = true; upd(e); });
      tSteer.addEventListener('pointermove', (e) => { if (e.pointerId === sid) upd(e); });
      const rel = () => { sid = null; touchIn.steer = 0; tKnob.style.transform = ''; };
      tSteer.addEventListener('pointerup', rel); tSteer.addEventListener('pointercancel', rel);
    }
    const coarse = (() => { try { return window.matchMedia('(pointer: coarse)'); } catch (_) { return null; } })();
    function refreshTouch() { const on = st.touch === 'auto' ? !!(coarse && coarse.matches) : !!st.touch; if (dat(root, 'touch', on)) buildHelp(); }
    if (coarse && coarse.addEventListener) coarse.addEventListener('change', refreshTouch);
    refreshTouch();

    // UI-owned keys (can be disabled with opts.keys === false): '?' help, Esc closes overlays / toggles the menu,
    // Enter/Space on the intro. Never preventDefault on game keys.
    function onKey(e) {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'TEXTAREA' || (tag === 'INPUT' && e.target.type === 'text')) return;
      if (st.phase === 'intro' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); enter(); return; }
      if (st.phase !== 'live') return;
      if (e.key === '?') { toggleHelp(); return; }
      if (e.key === 'Escape') { e.preventDefault(); escape(); }
    }
    if (opts.keys !== false) window.addEventListener('keydown', onKey);
    function escape() {
      if (st.photo) { setPhoto(false, true); return; }
      if (helpOv.classList.contains('open')) { toggleHelp(false); return; }
      if (specOv.classList.contains('open')) { showSpec(false); return; }
      if (st.hotspot) { closeCard(true); return; }
      toggleMenu();
    }

    // photo-mode toolbar wakes on pointer movement
    let shotT = 0;
    window.addEventListener('pointermove', () => { if (!st.photo) return; cls(shotBar, 'awake', true); clearTimeout(shotT); shotT = setTimeout(() => cls(shotBar, 'awake', false), 2400); }, { passive: true });

    // resize → nav underline + tach face
    let rzT = 0;
    const refreshCues = () => { for (const p of [galMore, specMore, helpMore, menuMore]) if (p) p.refresh(); };
    const onResize = () => { cancelAnimationFrame(rzT); rzT = requestAnimationFrame(() => { placeNavUl(); drawDialFace(true); refreshDrMore(); refreshCues(); if (specOv.classList.contains('open')) drawSpecDyno(); dynDot = ''; }); };
    window.addEventListener('resize', onResize);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { placeNavUl(); drawDialFace(true); drawCurve(true); drawSpecDyno(); dynDot = ''; refreshDrMore(); refreshCues(); }).catch(() => {});

    // ════════════════════ builders ════════════════════
    function knob(kind, labels, size, angles, caption, onPick, disp = (t) => t) {
      const W = kind === 'drive' ? 200 : 196, kc = 66, Hh = kc + size / 2 + 26;
      const kn = h('div', { class: 'kn', role: 'slider', 'aria-label': caption, tabindex: '0', title: caption + ' (drag / scroll)' });
      const el = h('div', { class: 'knob' + (kind === 'e' ? ' e' : ''), style: `width:${W}px;height:${Hh}px;--ks:${size}px;--kc:${kc}px` }, kn, h('div', { class: 'kc lab' + (kind === 'e' ? ' nc' : '') }, kind === 'e' ? 'e-' + caption.slice(2).toUpperCase() : caption)); // keep the lowercase 'e' of e-Selettore
      const lab = labels.map((t, i) => {
        const a = angles[i] * D2R, rr = size / 2 + (kind === 'drive' ? 16 : 14);
        const side = angles[i] < -8 ? ' al' : angles[i] > 8 ? ' ar' : '';
        const b = h('button', { class: 'kl' + side, type: 'button', style: `left:${(W / 2 + rr * Math.sin(a)).toFixed(1)}px;top:${(kc - rr * Math.cos(a)).toFixed(1)}px`, onclick: () => onPick(t) }, disp(t));
        el.append(b); return b;
      });
      let drag = null;
      const pickAt = (e) => {
        const r = kn.getBoundingClientRect(); const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const ang = Math.atan2(e.clientX - cx, cy - e.clientY) / D2R;
        let best = 0, bd = 1e9; angles.forEach((a, i) => { const d = Math.abs(a - ang); if (d < bd) { bd = d; best = i; } });
        if (labels[best] !== drag.last) { drag.last = labels[best]; onPick(labels[best]); }
      };
      kn.addEventListener('pointerdown', (e) => { e.preventDefault(); try { kn.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ } drag = { last: null }; kn.style.cursor = 'grabbing'; });
      kn.addEventListener('pointermove', (e) => { if (drag && (e.buttons || e.pointerType === 'touch')) pickAt(e); });
      const up = () => { drag = null; kn.style.cursor = ''; };
      kn.addEventListener('pointerup', up); kn.addEventListener('pointercancel', up);
      let wheelT = 0;
      el.addEventListener('wheel', (e) => { e.preventDefault(); const t = now(); if (t - wheelT < 140) return; wheelT = t; const cur = labels.indexOf(get()); const n = clamp(cur + (e.deltaY > 0 || e.deltaX > 0 ? 1 : -1), 0, labels.length - 1); if (n !== cur) onPick(labels[n]); }, { passive: false });
      kn.addEventListener('keydown', (e) => { const cur = labels.indexOf(get()); if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); onPick(labels[Math.min(labels.length - 1, cur + 1)]); } if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); onPick(labels[Math.max(0, cur - 1)]); } });
      const get = () => (kind === 'drive' ? st.driveMode : st.hybridMode);
      function set(v) { const i = Math.max(0, labels.indexOf(v)); sty(kn, 'transform', `rotate(${angles[i]}deg)`); lab.forEach((b, j) => cls(b, 'on', j === i)); kn.setAttribute('aria-valuetext', disp(labels[i])); }
      const pills = [0, 1].map(() => { const i = h('i'), t = h('span'); const b = h('button', { class: 'kmob' + (kind === 'e' ? ' e' : ''), type: 'button', 'aria-label': caption, title: caption, onclick: () => { const cur = labels.indexOf(get()); onPick(labels[(cur + 1) % labels.length]); } }, i, t); return { b, i, t }; });
      const mob = pills[0].b, mob2 = pills[1].b;
      const set0 = set;
      function setAll(v) { set0(v); const i = Math.max(0, labels.indexOf(v)); for (const p of pills) { sty(p.i, 'transform', `rotate(${angles[i]}deg)`); txt(p.t, disp(labels[i])); } }
      return { el, set: setAll, mob, mob2 };
    }

    function buildSpecSheet() {
      const Ae = S.aero || {}, Mo = Ae.modes || {}, Hy = S.hybrid || {}, Gb = S.gearbox || {}, T = S.targets || {}, D = S.dims || {}, Ti = S.tires || {}, Br = S.brakes || {}, Su = S.suspension || {};
      const mm = (m) => fmt(num(m, 0) * 1000, 0) + ' mm';
      const q250 = 0.5 * num(Ae.rho, 1.225) * Math.pow(250 / 3.6, 2);
      const unit = E.displacementL && E.cylinders ? E.displacementL * 1000 / E.cylinders : 541;
      const kw = num(E.powerCv, 840) * 0.73549875;
      const sys = sysCv(S);
      const mass = num(S.mass, 1620);
      const row = (k, en, v) => h('div', { class: 'row' }, h('span', { class: 'k' }, en ? A(en, zhOf(en)) : k, en ? h('small', null, B(en, zhOf(en))) : null), h('span', { class: 'd' }), h('span', { class: 'v' }, v));
      const grp = (it, en, rows) => h('div', { class: 'sp-g' }, h('h4', null, h('span', { class: 'serif' }, A(en, zhOf(en))), h('span', { class: 'lab' }, B(en, zhOf(en)))), rows);
      const modes = ['LD', 'HD', 'AB'].filter((m) => Mo[m]);
      const close = h('button', { class: 'x', type: 'button', 'aria-label': A('Close', '关闭'), onclick: () => showSpec(false) }, icon('close'));
      const body = h('div', { class: 'sh-b' });
      specMore = moreCue(body);
      return h('div', { class: 'sheet panel', role: 'dialog', 'aria-label': A('Specifications', '技术规格') },
        h('i', { class: 'tric' }), close, fill(body,
        h('div', { class: 'sp-h' }, h('div', { class: 'wm' }, model), h('div', null, h('div', { class: 'serif' }, A('Specifications', '技术规格')), h('div', { class: 'lab' }, A('Specifications', '技术规格') + ' ' + MID + ' ' + code + ' ' + MID + ' ' + A('Project «Sessantasette»', '项目「Sessantasette」')))),
        h('div', { class: 'sp-hero' },
          h('div', null, h('b', null, fmt(sys), h('small', null, 'cv')), h('div', { class: 'lab' }, BI('System power'))),
          h('div', null, h('b', null, fmt(num(T.zeroTo100s, 2.2), 1), h('small', null, 's')), h('div', { class: 'lab' }, '0' + NDASH + '100 km/h')),
          h('div', null, h('b', null, fmt(num(T.topSpeedKmh, 350)), h('small', null, 'km/h')), h('div', { class: 'lab' }, BI('Top speed (limited)'))),
          h('div', null, h('b', null, fmt(redline), h('small', null, 'giri/min')), h('div', { class: 'lab' }, BI('Redline')))),
        h('div', { class: 'sp-cols' },
          h('div', { class: 'sp-story' }, h('span', { class: 'serif' }, A('Not retro. A continuation.', '不复古，是延续。')),
            h('p', { class: 'lead' }, A('Twelve × ', '十二 × ') + fmt(Math.round(unit)) + ' cm³' + A(': the name is its arithmetic.', '：名字就是它的算术。')), h('p', null, story(S)),
            h('div', { class: 'mono' }, A('Language', '设计语言') + ' ' + MID + ' ' + A('Classic Futurism', '经典未来主义'), h('br'), A('Launch colour', '首发颜色') + ' ' + MID + ' ' + 'Rosso Corsa', h('br'), A('Firing order', '点火顺序') + ' ' + MID + ' ' + (E.firingOrder || ''))),
          h('div', { class: 'sp-grid' },
            h('div', null,
              grp('Motore', 'Engine', [
                row('Architettura', 'Layout', (E.layout || 'V12 65°') + ', ' + A('naturally aspirated', '自然吸气')),
                row('Cilindrata', 'Displacement', fmt(num(E.displacementL, 6.492) * 1000) + ' cm³'),
                row('Cilindrata unitaria', 'Per cylinder', fmt(unit, 1) + ' cm³'),
                row('Potenza massima', 'Max power', fmt(num(E.powerCv, 840)) + ' cv ' + MID + ' ' + fmt(kw) + ' kW'),
                row('Regime di potenza', 'Power peak', fmt(num(E.powerRpm, 9250)) + ' giri/min'),
                row('Potenza specifica', 'Specific output', fmt(num(E.powerCv, 840) / num(E.displacementL, 6.492)) + ' cv/l'),
                row('Coppia massima', 'Max torque', fmt(num(E.torqueNm, 725)) + ' Nm @ ' + fmt(num(E.torqueRpm, 7250)) + ' giri/min'),
                row('Limitatore', 'Limiter', fmt(limiter) + ' giri/min'),
              ]),
              grp('Ibrido', 'Hybrid', [
                row('Assale anteriore', 'Front e-axle · motor peak', num(Hy.frontMotors, 2) + ' × ' + fmt(num(Hy.motorPowerKw, 125)) + ' kW'),
                row('Batteria · scarica', 'Pack discharge', fmt(num(Hy.batteryPeakKw, 105)) + ' kW'),
                row('Recupero · ricarica', 'Regen charge (pulse)', fmt(num(Hy.regenMaxKw, 180)) + ' kW'),
                h('div', { class: 'sp-note' }, A('Motors sized for regen; deploy is pack-limited.', '电机按回收功率设计；放电受电池限制。')),
                row('Batteria', 'Battery', fmt(num(Hy.batteryKwh, 2.3), 1) + ' kWh'),
                row('Disinnesto', 'e-axle cut-off', fmt(num(Hy.eAxleCutoffKmh, 240)) + ' km/h'),
                row('Potenza di sistema', 'System', fmt(sys) + ' cv'),
              ]),
              grp('Cambio', 'Transmission', [
                row('Tipo', 'Type', A('Dual-clutch, ', '双离合，') + (Array.isArray(Gb.ratios) && Gb.ratios.length ? Gb.ratios.length : 8) + A(' speeds', ' 个挡位')),
                row('Cambiata', 'Shift (Race)', fmt(num(Gb.shiftTimeS, 0.09) * 1000) + ' ms'),
                row('Rapporto finale', 'Final drive', fmt(num(Gb.final, 3.2), 2)),
              ])),
            h('div', null,
              grp('Prestazioni', 'Performance', [
                row('0' + NDASH + '100 km/h', '', fmt(num(T.zeroTo100s, 2.2), 1) + ' s'),
                row('0' + NDASH + '200 km/h', '', fmt(num(T.zeroTo200s, 6.0), 1) + ' s'),
                row('100' + NDASH + '0 km/h', 'Braking', fmt(num(T.braking100to0m, 29)) + ' m'),
                row('200' + NDASH + '0 km/h', 'Braking', fmt(num(T.braking200to0m, 98)) + ' m'),
                row('Accelerazione laterale', 'Lateral', fmt(num(T.maxLatG, 1.7), 2) + ' g'),
                row('Rapporto peso/potenza', 'Weight/power', fmt(mass / sys, 2) + ' kg/cv'),
              ]),
              grp('Dimensioni e pesi', 'Dimensions & weights', [
                row('Dimensioni', 'L × W × H', mm(D.length).replace(' mm', '') + ' × ' + mm(D.width).replace(' mm', '') + ' × ' + mm(D.height)),
                row('Passo', 'Wheelbase', mm(D.wheelbase)),
                row('Carreggiate', 'Tracks F/R', mm(D.trackF).replace(' mm', '') + ' / ' + mm(D.trackR)),
                row('Massa con pilota', 'Mass incl. driver', fmt(mass) + ' kg'),
                row('Ripartizione', 'Distribution F/R', fmt(num(S.weightFront, 0.415) * 100, 1) + ' / ' + fmt((1 - num(S.weightFront, 0.415)) * 100, 1) + ' %'),
              ]),
              grp('Aerodinamica', 'Aero · downforce at 250 km/h', modes.map((m) => row(m, 'Cd ' + fmt(Mo[m].cd, 2) + ' · ClA ' + fmt(Mo[m].clA, 2), fmt(q250 * Mo[m].clA / 9.81) + ' kg'))),
              grp('Telaio', 'Chassis', [
                row('Pneumatici', 'Tyres F / R', pick(Ti, 'front.size', '') + ' / ' + pick(Ti, 'rear.size', '')),
                row('Freni carboceramici', 'Carbon-ceramic', Math.round(pick(Br, 'front.discDiameter', 0.41) * 1000) + ' / ' + Math.round(pick(Br, 'rear.discDiameter', 0.39) * 1000) + ' mm'),
                row('Sterzo posteriore', 'Rear steer', '±' + fmt(num(Su.rearSteerMaxDeg, 2.5), 1) + '°'),
              ])))),
        specDyno(),
        h('div', { class: 'sp-foot' }, discText)), specMore);
    }

    // 'Banco prova · Dyno': the V12's full-load curves from SPEC (power over torque, one axis each, shared rpm), with the
    // e-axle's pack-limited boost as the dashed system curve and the redline → limiter band hatched
    function specDyno() {
      const D = dyno();
      specDynoCv = h('canvas', { role: 'img', 'aria-label': `Curve a pieno carico: coppia massima ${fmt(D.tPk)} Nm a ${fmt(D.tPkR)} giri/min, potenza massima ${fmt(D.pPk)} cv a ${fmt(D.pPkR)} giri/min, sistema ${fmt(D.sPk)} cv` });
      const key = (c, t, en) => h('span', null, h('i', { class: c }), t, h('small', null, en));
      return h('div', { class: 'sp-g sp-dyno' },
        h('h4', null, h('span', { class: 'serif' }, A('Dyno', '测功机')), h('span', { class: 'lab' }, A('Dyno', '测功机') + ' ' + MID + ' ' + A('full-load curves', '全负荷曲线'))),
        h('div', { class: 'dy' }, specDynoCv,
          h('div', { class: 'lg' },
            key('v12', 'V12 ' + MID + ' ' + A('torque and power', '扭矩与功率'), 'Engine torque and power, full load'),
            key('sys', A('System', '系统') + ' ' + MID + ' V12 + ' + fmt(D.battKw) + ' kW', 'System: engine plus pack-limited e-axle'),
            key('red', A('Redline zone', '红线区') + ' ' + MID + ' ' + fmt(redline) + NDASH + fmt(limiter) + A(' rpm', ' 转/分'), 'Redline to limiter'))));
    }

    function buildHelp() {
      const H = st.help || HELP_DEFAULT;
      const kr = (r) => h('div', { class: 'kr' }, h('span', { class: 'keys' }, r[0].map((k) => (k === '–' ? h('span', { class: 'mono', style: 'color:var(--grigio)' }, k) : h('kbd', null, k)))), h('span', null, A(r[2], zhOf(r[2])), h('small', null, B(r[2], zhOf(r[2])))));
      const grp = (g) => h('div', { class: 'hp-g' }, h('div', { class: 'lab' }, A(g.en, zhOf(g.en)) + ' ' + MID + ' ' + B(g.en, zhOf(g.en))), (g.rows || []).map(kr));
      // touch screens open on the Touch section; elsewhere it follows the gamepad
      const touchFirst = touchOn();
      const touchSec = [h('h4', touchFirst ? null : { style: 'margin-top:22px' }, h('span', { class: 'serif' }, A('Touch', '触屏')), h('span', { class: 'lab' }, B('Touch', '触屏'))), (H.touch || []).map(kr)];
      const body = h('div', { class: 'sh-b' },
        h('div', { class: 'hp-h' }, h('span', { class: 'serif' }, A('Help & controls', '帮助与操作')), h('span', { class: 'lab' }, B('Help & controls', '帮助与操作'))),
        h('div', { class: 'hp-cols' },
          touchFirst ? h('div', { class: 'hp-c' }, touchSec) : null,
          h('div', { class: 'hp-c' }, h('h4', null, h('span', { class: 'serif' }, A('Keyboard', '键盘')), h('span', { class: 'lab' }, B('Keyboard', '键盘'))),
            (H.keyboard || []).slice(0, 1).map(grp)),
          h('div', { class: 'hp-c' }, h('h4', { class: 'hp-cont' }, h('span', { class: 'serif' }, A('Keyboard, cont.', '键盘（续）')), h('span', { class: 'lab' }, B('Keyboard, cont.', '键盘（续）'))),
            (H.keyboard || []).slice(1).map(grp)),
          h('div', { class: 'hp-c' }, h('h4', null, h('span', { class: 'serif' }, A('Controller', '手柄')), h('span', { class: 'lab' }, B('Controller', '手柄'))), (H.gamepad || []).map(kr),
            touchFirst ? null : touchSec,
            h('p', { class: 'mono', style: 'margin-top:18px;font-size:10.5px;color:var(--grigio);line-height:1.6' }, A('Headphones recommended.', '建议佩戴耳机。'), h('br'), discText))));
      helpMore = moreCue(body);
      helpOv.innerHTML = '';
      helpOv.append(h('div', { class: 'sheet panel', role: 'dialog', 'aria-label': A('Help', '帮助') },
        h('button', { class: 'x', type: 'button', 'aria-label': A('Close', '关闭'), onclick: () => toggleHelp(false) }, icon('close')), body, helpMore));
    }
    function touchOn() { if (st.touch !== 'auto') return !!st.touch; try { return window.matchMedia('(pointer: coarse)').matches; } catch (_) { return false; } }

    function buildMenu() {
      const mi = (it, en, fn) => h('button', { class: 'mi', type: 'button', onclick: fn }, h('span', { class: 'serif' }, A(en, zhOf(en))), h('span', { class: 'lab' }, B(en, zhOf(en))));
      // the five Atelier chapters: the rail is hidden on phones and portrait tablets, so the menu carries them too (main
      // switches to the Atelier first when a chapter is picked elsewhere)
      const chapterRow = h('div', { class: 'mn-ch' }, h('span', { class: 'lab' }, A('Chapters', '章节')),
        h('div', { class: 'chips' }, CHAPTERS.map((c) => h('button', { class: 'chip', type: 'button', title: c.en, 'aria-label': c.n + ' ' + c.it + ', ' + c.en, onclick: () => { toggleMenu(false); chapter(c.act); } }, h('span', { class: 'mono' }, c.n), h('span', { class: 'serif' }, c.it)))));
      const body = h('div', { class: 'sh-b' });
      menuMore = moreCue(body);
      menuOv.append(h('div', { class: 'sheet panel', role: 'dialog', 'aria-label': 'Menu' },
        h('button', { class: 'x', type: 'button', 'aria-label': A('Close', '关闭'), onclick: () => toggleMenu(false) }, icon('close')), fill(body,
        h('div', { class: 'mn-h' }, h('div', { class: 'serif' }, A('Paused', '已暂停')), h('div', { class: 'lab' }, A('Menu', '菜单') + ' ' + MID + ' ' + model)),
        mi('Riprendi', 'Resume', () => toggleMenu(false)),
        chapterRow,
        MODES.map((m) => { const b = mi(m.it, m.en, () => { toggleMenu(false); requestMode(m.id); }); menuModeBtns[m.id] = b; return b; }),
        mi(A('Specifications', '技术规格'), 'Specifications', () => { toggleMenu(false); showSpec(true); }),
        mi('Aiuto', 'Help & controls', () => { toggleMenu(false); toggleHelp(true); }),
        mi('Riposiziona', 'Reset car', () => { toggleMenu(false); emit('reset'); }),
        h('div', { class: 'mrow' }, h('span', { class: 'lab en' }, A('Quality', '画质')), h('div', { class: 'chips' }, QUALITY.map((q) => { const b = h('button', { class: 'chip', type: 'button', onclick: () => setQuality(q.id, true) }, q.it); menuQBtns[q.id] = b; return b; }))),
        h('div', { class: 'mrow' }, h('span', { class: 'lab en' }, 'Audio'), menuAudio)), menuMore));
    }

    // ════════════════════ state → DOM ════════════════════
    function refreshConfig() {
      for (const id in paintBtns) cls(paintBtns[id], 'on', id === st.paint);
      const p = paints.find((x) => x.id === st.paint) || paints[0];
      txt(pName, p.name); txt(pFin, num(p.metallic, 0) > 0.05 ? A('Metallic', '金属漆') : A('Solid', '素色'));
      for (const id in calBtns) cls(calBtns[id], 'on', id === st.caliper);
      for (const id in rimBtns) cls(rimBtns[id], 'on', id === st.rim);
      const r = rims.find((x) => x.id === st.rim) || rims[0]; txt(rimName, r.name);
    }
    function refreshToggles() {
      for (const b of [tgLivery, tgDoors, tgLights, tgBay]) cls(b, 'on', st[b.__key]);
      cls(aDoors, 'on', st.doors); cls(aLights, 'on', st.lights); cls(aRot, 'on', st.autorotate);
      for (const id in moodBtns) cls(moodBtns[id], 'on', id === st.mood);
    }
    function refreshEngine() {
      cls(eng, 'run', st.engine);
      aBlip.disabled = !st.engine;
      engCap.innerHTML = '';
      if (st.engine) engCap.append(h('b', null, A('Engine ready.', '发动机已就绪。')), A('Press to stop', '点击停止'));
      else engCap.append(h('b', null, A('Start', '启动')), A('Hold to start', '长按启动'));
      if (!hold) { engPrgC.style.transition = 'stroke-dashoffset .6s ease'; engPrgC.style.strokeDashoffset = st.engine ? '0' : '314.16'; }
      if (!st.engine) { txt(engRpm, ''); for (let c = 1; c <= 12; c++) { cls(engDots[c], 'on', false); cls(engDots[c], 'idle', false); } }
    }
    function refreshTop() {
      btnAudio.innerHTML = ''; btnAudio.append(icon(st.muted ? 'mute' : 'audio'));
      cls(btnAudio, 'on', st.muted);
      const q = QUALITY.find((x) => x.id === st.quality) || QUALITY[1];
      txt(qLabel, q.it);
      qBtns.forEach((b) => cls(b, 'on', b.__id === st.quality));
      for (const id in menuQBtns) cls(menuQBtns[id], 'on', id === st.quality);
      menuAudio.textContent = st.muted ? 'Disattivato · Off' : 'Attivo · On'; cls(menuAudio, 'on', !st.muted);
    }
    function refreshGal() {
      for (const id in vizBtns) cls(vizBtns[id], 'on', id === st.viz);
      for (const id in aeroBtns) cls(aeroBtns[id], 'on', id === st.aero);
      if (+windRng.value !== st.wind && document.activeElement !== windRng) windRng.value = String(st.wind);
      sty(windRng, '--p', (st.wind / 350 * 100).toFixed(1) + '%');
      txt(windOut, fmt(st.wind));
      cls(cpl, 'off', !(st.viz === 'pressure' || st.viz === 'both'));
      if (+yawRng.value !== st.yaw && document.activeElement !== yawRng) yawRng.value = String(st.yaw);
      txt(yawOut, (st.yaw > 0 ? '+' : '') + fmt(st.yaw, 1) + '°');
      for (const id in gViewBtns) cls(gViewBtns[id], 'on', id === st.camera);
    }
    function refreshKnobs() {
      drv.set(st.driveMode); hyb.set(st.hybridMode);
      const man = st.transmission === 'manual';
      txt(transEl, man ? 'Manuale' : 'Auto');
      if (txt(ckTrans, man ? 'MAN' : 'AUTO')) ckTrans.setAttribute('aria-label', man ? A('Manual: tap for auto', '手动：点击切换自动') : A('Automatic: tap for manual', '自动：点击切换手动'));
      cls(ckTrans, 'man', man);
    }
    // the dual-clutch convention (a paddle in AUTO selects MANUAL) must never be silent: say how to get back. In the cockpit
    // camera the gearbox chip is hidden, so a touch user is pointed at the MAN segment of the speed chip instead. A gamepad
    // shift (main's extra.padInput) points at the pad's View button.
    function manualNotice(x) {
      const pad = !!(x && x.padInput), touchUI = root.hasAttribute('data-touch'), ck = root.getAttribute('data-cam') === 'cockpit';
      const it = pad ? A('press View for auto', '按 View 切换自动') : touchUI ? (ck ? A('tap MAN for auto', '点击 MAN 切换自动') : A('tap the gearbox chip for auto', '点击变速箱切换自动')) : A('press M for auto', '按 M 切换自动');
      const en = pad ? 'Manual gearbox · press View for auto' : touchUI ? (ck ? 'Manual gearbox · tap MAN for auto' : 'Manual gearbox · tap the gearbox chip for auto') : 'Manual gearbox · press M for auto';
      toast(A('Transmission', '变速箱') + ' ' + MID + ' ' + A('Manual', '手动') + ' — ' + it, en, { tone: 'giallo', ms: 3500 });
      const pulse = [transEl, gtagEl, ckTrans];
      for (const el of pulse) { el.classList.remove('tpl'); void el.offsetWidth; el.classList.add('tpl'); }
      clearTimeout(manualNotice.t); manualNotice.t = setTimeout(() => { for (const el of pulse) el.classList.remove('tpl'); }, 1050);
    }
    const navMode = () => pendingMode || st.mode; // the nav shows where the user is going, even mid-wipe
    function refreshNav() { const m = navMode(); for (const id in navBtns) cls(navBtns[id], 'on', id === m); for (const id in menuModeBtns) cls(menuModeBtns[id], 'on', id === m); placeNavUl(); }
    function placeNavUl() {
      const b = navBtns[navMode()]; if (!b || !b.offsetWidth) return;
      const sp = b.querySelector('.serif') || b; const x0 = b.offsetLeft + (sp === b ? 0 : sp.offsetLeft), w = sp.offsetWidth;
      sty(navUl, 'transform', `translateX(${x0.toFixed(1)}px) scaleX(${(w / 100).toFixed(3)})`);
    }
    function refreshCamera() {
      if (typeof refreshGal === 'function') refreshGal();
      const n = st.camera ? (CAM_NAMES[String(st.camera).toLowerCase()] || [String(st.camera), '']) : ['', ''];
      txt(camIt, n[0]); txt(camEn, n[1]);
      for (const id in viewBtns) cls(viewBtns[id], 'on', id === st.camera);
      cls(pcam, 'dim', false); clearTimeout(refreshCamera.t); refreshCamera.t = setTimeout(() => cls(pcam, 'dim', true), 2600);
      cls(chBtns.guida, 'on', st.camera === 'guida' || st.camera === 'driver');
    }

    // ════════════════════ actions / setters ════════════════════
    function setPaint(id) { if (paints.some((p) => p.id === id)) { st.paint = id; refreshConfig(); } }
    function setCaliper(id) { if (calipers.some((p) => p.id === id)) { st.caliper = id; refreshConfig(); } }
    function setRim(id) { if (rims.some((p) => p.id === id)) { st.rim = id; refreshConfig(); } }
    function setCamera(name) { st.camera = name; refreshCamera(); }
    function setQuality(l, user) { if (!QUALITY.some((q) => q.id === l)) return; st.quality = l; refreshTop(); if (user) { emit('quality', l); toast(A('Quality', '画质') + ' ' + MID + ' ' + QUALITY.find((q) => q.id === l).it, 'Quality'); } }
    function setMuted(m, user) { st.muted = !!m; refreshTop(); if (user) emit('mute', st.muted); }
    function setDriveMode(v, user) {
      if (!drivePos.includes(v) || v === st.driveMode) return;
      st.driveMode = v; refreshKnobs();
      if (user) { emit('driveMode', v); toast(A('Selector', '选择器') + ' ' + MID + ' ' + dml(v), DMLEN[v] || ''); }
    }
    function setHybridMode(v, user) {
      if (!hybridPos.includes(v) || v === st.hybridMode) return;
      st.hybridMode = v; refreshKnobs();
      if (user) {
        emit('hybridMode', v);
        if (st.hybridMode !== v) return; // refused by the car (ELETTRICO below 10 %): main already toasted why and set the knob back
        toast('e-Selettore ' + MID + ' ' + hyl(v), HYLEN[v] || '');
      }
    }
    let transUserT = -1e9;
    function setTransmission(v, user) { if (v !== 'auto' && v !== 'manual') return; st.transmission = v; refreshKnobs(); if (user) { transUserT = now(); emit('transmission', v); toast(A('Transmission', '变速箱') + ' ' + MID + ' ' + (v === 'auto' ? A('Automatic', '自动') : A('Manual', '手动')), v === 'auto' ? 'Automatic' : 'Manual'); } }
    function chapter(a) {
      st.chapter = a;
      for (const k in chBtns) cls(chBtns[k], 'on', k === a);
      if (opts.chapters === 'host') { emit('chapter', a); return; } // the host choreographs every chapter (main.js)
      if (a === 'reveal') emit('reveal');
      else if (a === 'engine') { if (!st.engine) { flashEngCap(); toast(A('Hold to start.', '长按启动。'), 'Hold ENGINE START'); } else emit('blip'); }
      else if (a === 'guida') { setCamera('guida'); emit('camera', 'guida'); }
      else if (a === 'paint') { secPaint.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); secPaint.classList.remove('flash'); void secPaint.offsetWidth; secPaint.classList.add('flash'); if (compact()) sheet(true); }
      else if (a === 'spec') showSpec(true);
    }
    function showSpec(on) { on = on === undefined ? !specOv.classList.contains('open') : !!on; cls(specOv, 'open', on); if (on) { cls(chBtns.spec, 'on', true); specMore.refresh(); drawSpecDyno(); } else if (st.chapter === 'spec') cls(chBtns.spec, 'on', false); overlayState(); }
    function toggleHelp(on) { on = on === undefined ? !helpOv.classList.contains('open') : !!on; if (on) toggleMenu(false); cls(helpOv, 'open', on); if (on) helpMore.refresh(); overlayState(); }
    function toggleMenu(on) { on = on === undefined ? !menuOv.classList.contains('open') : !!on; if (on) { toggleHelp(false); showSpec(false); } cls(menuOv, 'open', on); if (on) menuMore.refresh(); overlayState(); emit('menu', on); }
    const overlayOpen = () => helpOv.classList.contains('open') || menuOv.classList.contains('open') || specOv.classList.contains('open');
    let toastFlushT = 0;
    function overlayState() {
      const open = overlayOpen();
      dat(root, 'overlay', open);
      clearTimeout(toastFlushT);
      if (!open && toastQ.length) toastFlushT = setTimeout(flushToasts, 250); // toasts that waited behind the overlay
    }
    function setPhoto(on, user) {
      st.photo = !!on; dat(root, 'photo', st.photo);
      if (st.photo) { toggleMenu(false); toggleHelp(false); showSpec(false); closeCard(); cls(shotBar, 'awake', true); clearTimeout(shotT); shotT = setTimeout(() => cls(shotBar, 'awake', false), 2600); }
      if (user) emit('photo', st.photo);
    }

    // mode changes: the nav plays the streamline wipe and emits 'mode' when the screen is fully covered (≈ 550 ms)
    let wipeBusy = false, pendingMode = null; // a nav click during a wipe is queued (the last click wins), never dropped
    function requestMode(m) {
      if (!MODES.some((x) => x.id === m)) return;
      if (wipeBusy) { pendingMode = m; refreshNav(); return; }
      if (m === st.mode) return;
      dropQueuedToasts();
      doWipe(() => { setMode(m); emit('mode', m); });
    }
    function endWipe() {
      wipeBusy = false; cls(wipe, 'run', false);
      const p = pendingMode; pendingMode = null;
      if (p && p !== st.mode) requestMode(p); else if (p) refreshNav();
    }
    const reduced = (() => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { return false; } })();
    function doWipe(mid) {
      wipeBusy = true; cls(wipe, 'run', true);
      if (reduced || typeof wipe.animate !== 'function') {
        wipe.style.background = '#060606'; wipe.style.opacity = '0';
        const a = wipe.animate ? wipe.animate([{ opacity: 0 }, { opacity: 1 }, { opacity: 1 }, { opacity: 0 }], { duration: 700 }) : null;
        setTimeout(() => { try { mid && mid(); } catch (e) { console.warn('[FUI] wipe callback', e && e.message); } }, 300);
        setTimeout(() => { wipe.style.background = ''; wipe.style.opacity = ''; endWipe(); }, 720); if (a) a.onfinish = null; return;
      }
      // each hairline row: in (40 %) → hold fully covered (20 %) → out; the scene swaps while every row is in its hold window
      const D = 1000, EZ = 'cubic-bezier(.65,0,.35,1)'; let maxDelay = 0;
      wipeRows.forEach((r, i) => {
        const u = (i + 0.5) / wipeRows.length * 2 - 1; const d = Math.max(0, 140 * (1 - Math.sqrt(Math.max(0, 1 - u * u))) + 5 * Math.sin(i * 2.3)); maxDelay = Math.max(maxDelay, d);
        r.animate([{ transform: 'translateX(-101%)', easing: EZ }, { transform: 'translateX(0%)', offset: 0.4 }, { transform: 'translateX(0%)', offset: 0.6, easing: EZ }, { transform: 'translateX(101%)' }], { duration: D, delay: d, fill: 'both' }).onfinish = function () { this.cancel(); };
      });
      setTimeout(() => { try { mid && mid(); } catch (e) { console.warn('[FUI] wipe callback', e && e.message); } }, D * 0.4 + maxDelay + 12);
      setTimeout(endWipe, D + maxDelay + 20);
    }
    function setMode(m) {
      if (!MODES.some((x) => x.id === m)) return;
      st.mode = m; dat(root, 'mode', m); refreshNav(); closeCard(); hideRevealTitle(); dropQueuedToasts();
      for (const n of hsNodes.values()) { n.vis = false; cls(n.el, 'off', true); }
      if (m !== 'atelier') { showSpec(false); sheet(false); }
      if (m === 'pista') { drawDialFace(true); hintWake(); }
      cls(fren, 'on', false); fr.until = 0;
      if (m === 'galleria') drawCurve(true);
      lapS.lapStartSeen = false;
    }
    function enter() {
      if (st.phase !== 'intro') return;
      st.phase = 'live'; dat(root, 'phase', 'live');
      emit('enter');
      setTimeout(placeNavUl, 50);
    }

    // ════════════════════ toasts ════════════════════
    // While help / spec / menu is open a new toast waits (hidden, .q; the last 2 are kept) and shows 250 ms after it closes.
    // The element is appended at once, so a caller holding it (main's 'Via' toast) can still remove it.
    const toastQ = [];
    function toast(text, sub, o) {
      if (!text) return;
      if (typeof sub === 'object' && sub) { o = sub; sub = o.sub; }
      o = o || {};
      const isNum = /\d/.test(text) && text.length < 28;
      const t = h('div', { class: 'toast panel' + (o.tone === 'giallo' ? ' g' : '') }, h('span', { class: isNum ? 'mono' : 'serif' }, text), sub ? h('span', { class: 'lab' }, sub) : null);
      toasts.append(t);
      if (overlayOpen()) { t.classList.add('q'); toastQ.push([t, o.ms]); while (toastQ.length > 2) toastQ.shift()[0].remove(); return; }
      showToast(t, o.ms);
    }
    function showToast(t, ms) {
      const live = [...toasts.children].filter((c) => !c.classList.contains('q'));
      while (live.length > 3) live.shift().remove();
      requestAnimationFrame(() => requestAnimationFrame(() => t.classList.add('shw')));
      setTimeout(() => { t.classList.remove('shw'); setTimeout(() => t.remove(), 700); }, ms || 2600);
    }
    function flushToasts() {
      if (overlayOpen()) return; // re-opened meanwhile: they keep waiting
      const q = toastQ.splice(0);
      for (const [t, ms] of q) if (t.isConnected) { t.classList.remove('q'); showToast(t, ms); }
    }
    function dropQueuedToasts() { clearTimeout(toastFlushT); for (const [t] of toastQ.splice(0)) t.remove(); }

    // ════════════════════ hotspots ════════════════════
    const hsNodes = new Map();
    let hsLayoutT = 0, hsList = [];
    let blockT = 0, blockers = [];
    let freeL = 0, freeR = 0, actsTop = 1e4; // free area between the chapter rail and the Configura drawer (hotspot cards anchor to its edges)
    function refreshBlockers() {
      blockers = [];
      for (const el of [drawer, acts, views, chs, topbar, nav]) {
        if (!el || !el.isConnected || el.offsetParent === null) continue;
        const r = el.getBoundingClientRect(); if (r.width > 4 && r.height > 4) blockers.push([r.left - 8, r.top - 8, r.right + 8, r.bottom + 8]);
      }
      const edge = (el, k, d) => { if (st.mode !== 'atelier' || !el.isConnected || el.offsetParent === null) return d; const r = el.getBoundingClientRect(); return r.width > 4 ? r[k] : d; };
      freeL = edge(rail, 'right', 0); freeR = edge(drawer, 'left', innerWidth); actsTop = edge(acts, 'top', 1e4);
    }
    function setHotspots(list) {
      hsList = Array.isArray(list) ? list : [];
      const seen = new Set();
      const W = innerWidth, Hh = innerHeight;
      const tb = now(); if (tb - blockT > 400) { blockT = tb; refreshBlockers(); }
      // compact layouts: a dot closer than 44 px to one already kept is hidden (hit areas never overlap on a small car);
      // the open card's dot is kept first, then main's order, so the primary hotspots win
      const dense = compact(), kept = [];
      const order = dense && st.hotspot ? [...hsList.filter((x) => x && String(x.id) === st.hotspot), ...hsList.filter((x) => !x || String(x.id) !== st.hotspot)] : hsList;
      for (const it of order) {
        if (!it || it.id == null) continue;
        const id = String(it.id); seen.add(id);
        let n = hsNodes.get(id);
        if (!n) {
          const copy = HS[id] || {};
          const tB = h('b', null, it.label || copy.it || id), tE = h('em', null, copy.en || '');
          const el = h('div', { class: 'hs off' }, h('i', { class: 'hs-ln' }), h('span', { class: 'hs-t' }, tB, tE));
          const b = h('button', { class: 'hs-b pe', type: 'button', 'aria-label': (it.label || copy.it || id) + (copy.en ? ', ' + copy.en : ''), onclick: (e) => { e.stopPropagation(); openCard(id); } }, h('i'));
          el.prepend(b); hsl.append(el);
          n = { el, tB, x: -1, y: -1, vis: false, left: false }; hsNodes.set(id, n);
        }
        if (it.label && n.tB.__t !== it.label) txt(n.tB, it.label);
        const x = num(it.screenX, -999), y = num(it.screenY, -999);
        let vis = it.visible !== false && x > -20 && y > -20 && x < W + 20 && y < Hh + 20 && st.mode === 'atelier' && !blockers.some((b) => x > b[0] && x < b[2] && y > b[1] && y < b[3]);
        if (vis && dense) { const gap = n.crowded ? 50 : 44; n.crowded = kept.some((k) => Math.hypot(k[0] - x, k[1] - y) < gap); if (n.crowded) vis = false; else kept.push([x, y]); } // 6 px hysteresis: no flicker at the threshold
        n.vis = vis; n.sx = x; n.sy = y;
        cls(n.el, 'off', !vis); if (!vis && !dense) cls(n.el, 'nolab', true); // a dot that comes back rests captionless until the next layout
        if (vis && (Math.abs(x - n.x) > 0.25 || Math.abs(y - n.y) > 0.25)) { n.x = x; n.y = y; n.el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`; }
      }
      for (const [id, n] of hsNodes) if (!seen.has(id)) { cls(n.el, 'off', true); n.vis = false; if (!dense) cls(n.el, 'nolab', true); }
      const t = now();
      if (hsPreviewUntil < 0 && st.phase === 'live' && !dense && [...hsNodes.values()].some((n) => n.vis)) { hsPreviewUntil = t + 3000; hsLayoutT = 0; } // the first live Atelier: every caption once, for 3 s
      if (t - hsLayoutT > 120) { hsLayoutT = t; layoutHotspotLabels(); }
      if (st.hotspot) { const n = hsNodes.get(st.hotspot); if (!n || !n.vis) closeCard(); else placeCard(n); }
    }
    // Progressive captions (DESIGN §11.4 keeps ring, leader and caption, but not all at once): on desktop a dot rests without
    // its caption. A caption shows for the open card's dot, for the one dot nearest a hovering pointer (≤ 90 px) and, once,
    // for 3 s when the live Atelier first shows its hotspots (CSS adds :hover / :focus-within). Shown captions avoid each other
    // and the dots; a caption that fits on neither side stays hidden. Compact layouts hide every caption in CSS.
    let hsNear = null, hsPtr = null, hsPreviewUntil = -1;
    function nearestDot() {
      if (!hsPtr) return null;
      let best = null, bd = 90;
      for (const n of hsNodes.values()) if (n.vis) { const d = Math.hypot(n.sx - hsPtr.x, n.sy - hsPtr.y); if (d < bd) { bd = d; best = n; } }
      return best;
    }
    function layoutHotspotLabels() {
      const W = innerWidth, desk = !compact(), preview = now() < hsPreviewUntil;
      hsNear = desk ? nearestDot() : null;
      const open = st.hotspot ? hsNodes.get(st.hotspot) : null;
      const rank = (n) => (n === open ? 0 : n === hsNear ? 1 : 2); // the open card's caption, then the pointer's, claim space first
      const vis = [...hsNodes.values()].filter((n) => n.vis).sort((a, b) => rank(a) - rank(b) || a.sy - b.sy);
      const placed = vis.map((n) => ({ x0: n.sx - 9, x1: n.sx + 9, y0: n.sy - 9, y1: n.sy + 9 }));
      for (const n of vis) {
        const w = 12 + 7.2 * (n.tB.textContent || '').length * 1.1, hgt = 16;
        const tryRect = (left) => (left ? { x0: n.sx - 24 - w, x1: n.sx - 20, y0: n.sy - 32, y1: n.sy - 32 + hgt } : { x0: n.sx + 20, x1: n.sx + 24 + w, y0: n.sy - 32, y1: n.sy - 32 + hgt });
        const edge = (r) => r.x0 < 8 || r.x1 > W - 8;
        const hit = (r) => placed.some((p) => r.x0 < p.x1 + 6 && r.x1 > p.x0 - 6 && r.y0 < p.y1 + 4 && r.y1 > p.y0 - 4) || edge(r);
        let left = n.sx > W * 0.62, r = tryRect(left), ok;
        if (!desk || preview || rank(n) < 2) {
          ok = !hit(r);
          if (!ok) { left = !left; r = tryRect(left); ok = !hit(r); }
          if (ok) placed.push(r);
        } else { ok = false; if (edge(r)) left = !left; } // resting dot: no caption; the side is kept ready for :hover / :focus
        cls(n.el, 'left', left); cls(n.el, 'nolab', !ok && (desk || hsNodes.size > 1));
      }
    }
    // the pointer's caption: a hovering mouse or pen, never a touch or an orbit drag (buttons held)
    window.addEventListener('pointermove', (e) => {
      const p = e.pointerType === 'touch' || e.buttons ? null : { x: e.clientX, y: e.clientY };
      if (!p && !hsPtr) return;
      hsPtr = p;
      if (st.mode === 'atelier' && hsNodes.size && !compact() && nearestDot() !== hsNear) layoutHotspotLabels();
    }, { passive: true });
    window.addEventListener('pointerout', (e) => { if (!e.relatedTarget && hsPtr) { hsPtr = null; if (hsNear) layoutHotspotLabels(); } }, { passive: true });
    function openCard(id) {
      const c = HS[id] || { it: id, en: '', body: '', ref: '' };
      const n = hsNodes.get(id);
      if (st.hotspot && hsNodes.get(st.hotspot)) cls(hsNodes.get(st.hotspot).el, 'on', false);
      st.hotspot = id;
      const present = new Set(hsList.map((x) => (x && x.id != null ? HS_ALIAS[String(x.id)] || String(x.id) : null)));
      let ids = Object.keys(HS).filter((k2) => present.has(k2)); if (!ids.length) ids = Object.keys(HS); // numbered over the hotspots on this car
      const k = ids.indexOf(HS_ALIAS[id] || id);
      txt(cardK, (k >= 0 ? String(k + 1).padStart(2, '0') + ' / ' + String(ids.length).padStart(2, '0') : '') + '  ' + MID + '  ' + model);
      const label = (hsList.find((x) => String(x.id) === id) || {}).label;
      txt(cardH, c.it || label || id); txt(cardEn, c.en || ''); txt(cardP, c.body || ''); txt(cardRef, c.ref ? '↳ ' + c.ref : '');
      cardRef.style.display = c.ref ? '' : 'none';
      cardSide = null; refreshBlockers(); blockT = now();
      cls(card, 'open', true); dat(root, 'hs', true);
      if (n) { cls(n.el, 'on', true); placeCard(n); }
      layoutHotspotLabels();
      emit('hotspot', id);
    }
    // Desktop: the card sits at the edge of the free area on the roomier side of the dot, clear of the feature it explains
    // (≥ 120 px from the dot), with a hairline leader to the dot. Compact: the bottom-sheet placement.
    let cardSide = null;
    const CARD_GAP = 124; // ≥ 120 px from the dot, with a little margin for pixel rounding
    function placeCard(n) {
      const W = innerWidth, Hh = innerHeight, cw = card.offsetWidth || 300, chh = card.offsetHeight || 220;
      const top = 70, bot = Math.min(Hh - 90, actsTop - 26); // never over the action bar (START lives there)
      let x, y, lead = false;
      if (compact()) { x = 16; y = Math.min(Hh - chh - 340, Math.max(70, n.sy + 30)); }
      else {
        const L = freeL, Rr = freeR || W, roomL = n.sx - L, roomR = Rr - n.sx;
        let side = roomL > roomR ? 'l' : 'r';
        if (cardSide && side !== cardSide && Math.abs(roomL - roomR) < 60) side = cardSide; // no flip-flop while the camera flies
        cardSide = side;
        x = side === 'l' ? L + 16 : Rr - 16 - cw;
        const gx = Math.max(x - n.sx, n.sx - (x + cw), 0);
        if (gx >= CARD_GAP) y = n.sy - chh / 2;
        else {
          const ya = n.sy - CARD_GAP - chh, yb = n.sy + CARD_GAP;
          const xl = n.sx - CARD_GAP - cw, xr = n.sx + CARD_GAP;
          if (ya >= top) y = ya;
          else if (yb + chh <= bot) y = yb;
          else if (xl >= 16 || xr + cw <= W - 16) { // no vertical room: step sideways past the dot, over the quiet edge of the rail (else the drawer)
            x = xl >= 16 ? xl : xr; y = n.sy - chh / 2;
          } else y = yb;
        }
        lead = true;
      }
      x = clamp(x, 16, W - cw - 16); y = clamp(y, top, Math.max(top, bot - chh));
      sty(card, 'transform', `translate3d(${x.toFixed(0)}px,${y.toFixed(0)}px,0)`);
      // leader: from the nearest point of the card to the dot's ring
      const ax = clamp(n.sx, x, x + cw), ay = clamp(n.sy, y, y + chh), dx = n.sx - ax, dy = n.sy - ay, len = Math.hypot(dx, dy) - 11;
      lead = lead && len > 8;
      cls(cardLn, 'on', lead && card.classList.contains('open'));
      if (lead) { sty(cardLn, 'width', len.toFixed(1) + 'px'); sty(cardLn, 'transform', `translate3d(${ax.toFixed(1)}px,${ay.toFixed(1)}px,0) rotate(${Math.atan2(dy, dx).toFixed(4)}rad)`); }
    }
    // user = the × button, Esc or a pointerdown outside the card: main is told (hotspot null) so it can restore its preset;
    // programmatic closes (the dot hid, a mode change, photo mode) stay silent
    function closeCard(user) {
      if (!st.hotspot) return;
      const n = hsNodes.get(st.hotspot); if (n) cls(n.el, 'on', false);
      st.hotspot = null; cls(card, 'open', false); cls(cardLn, 'on', false); dat(root, 'hs', false);
      layoutHotspotLabels();
      if (user) emit('hotspot', null);
    }
    document.addEventListener('pointerdown', (e) => { if (st.hotspot && !card.contains(e.target) && !(e.target.closest && e.target.closest('.hs'))) closeCard(true); });

    // ════════════════════ tach face (static canvas, redrawn only on resize / font load) ════════════════════
    let faceSize = 0;
    function drawDialFace(force) {
      const size = Math.round(dial.clientWidth || 0);
      if (!size || (!force && size === faceSize)) return;
      faceSize = size;
      const dpr = clamp(window.devicePixelRatio || 1, 1, 2.5);
      dialCv.width = dialCv.height = Math.round(size * dpr);
      const g = dialCv.getContext('2d'); if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, size, size);
      const c = size / 2, R = size / 2 - 0.5;
      const A = (rpm) => (135 + 270 * rpm / dialMax) * D2R;
      // machined bezel
      let bez;
      try { bez = g.createConicGradient(-Math.PI / 2, c, c); [[0, '#d7d9dc'], [0.12, '#6f7277'], [0.25, '#c9cbcf'], [0.4, '#55585c'], [0.55, '#e3e5e8'], [0.7, '#606368'], [0.85, '#bfc2c6'], [1, '#d7d9dc']].forEach((s) => bez.addColorStop(s[0], s[1])); }
      catch (_) { bez = g.createLinearGradient(0, 0, size, size); bez.addColorStop(0, '#d7d9dc'); bez.addColorStop(0.5, '#55585c'); bez.addColorStop(1, '#c9cbcf'); }
      g.beginPath(); g.arc(c, c, R, 0, Math.PI * 2); g.fillStyle = bez; g.fill();
      g.beginPath(); g.arc(c, c, R - size * 0.022, 0, Math.PI * 2); g.fillStyle = '#0c0c0d'; g.fill();
      // Giallo face with a soft vignette (#f2c200, DESIGN §12)
      const rf = R - size * 0.036;
      const face = g.createRadialGradient(c - rf * 0.18, c - rf * 0.28, rf * 0.05, c, c, rf);
      face.addColorStop(0, '#ffd21f'); face.addColorStop(0.55, '#f2c200'); face.addColorStop(0.9, '#d6a800'); face.addColorStop(1, '#a88200');
      g.beginPath(); g.arc(c, c, rf, 0, Math.PI * 2); g.fillStyle = face; g.fill();
      // red sector from the redline
      g.beginPath(); g.arc(c, c, rf - size * 0.03, A(redline), A(dialMax)); g.lineWidth = size * 0.052; g.strokeStyle = '#d40000'; g.lineCap = 'butt'; g.stroke();
      // ticks
      for (let r = 0; r <= dialMax + 1; r += 250) {
        const a = A(r), major = r % 1000 === 0, mid = r % 500 === 0;
        const r1 = rf - size * 0.012, r0 = r1 - (major ? size * 0.085 : mid ? size * 0.055 : size * 0.032);
        g.beginPath(); g.moveTo(c + r0 * Math.cos(a), c + r0 * Math.sin(a)); g.lineTo(c + r1 * Math.cos(a), c + r1 * Math.sin(a));
        g.lineWidth = major ? size * 0.014 : size * 0.0065; g.strokeStyle = r >= redline ? '#1a0000' : '#0a0a0a'; g.stroke();
      }
      // numerals 0–10 (×1000)
      g.fillStyle = '#0a0a0a'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = `700 ${Math.round(size * 0.088)}px Archivo, 'Helvetica Neue', Arial, sans-serif`;
      try { g.fontStretch = 'semi-condensed'; } catch (_) { /* older canvas */ }
      for (let k = 0; k <= dialMax / 1000; k++) { const a = A(k * 1000), rr = rf - size * 0.155; g.fillText(String(k), c + rr * Math.cos(a), c + rr * Math.sin(a) + size * 0.004); }
      // legends
      g.font = `500 ${Math.round(size * 0.042)}px 'IBM Plex Mono', Menlo, monospace`; g.fillStyle = 'rgba(10,10,10,.72)';
      g.fillText(model, c, c - rf * 0.47);
      // inner glass sheen
      const sh = g.createLinearGradient(0, c - rf, 0, c + rf); sh.addColorStop(0, 'rgba(255,255,255,.16)'); sh.addColorStop(0.45, 'rgba(255,255,255,0)'); sh.addColorStop(1, 'rgba(0,0,0,.08)');
      g.beginPath(); g.arc(c, c, rf, 0, Math.PI * 2); g.fillStyle = sh; g.fill();
    }

    // ════════════════════ g-g plot ════════════════════
    const ggTrail = []; const GG_MAX = 2.2;
    function drawGG(gl, glong) {
      const g = ggCv.getContext('2d'); if (!g) return;
      const S2 = ggCv.width, c = S2 / 2, R2 = S2 / 2 - 6;
      g.clearRect(0, 0, S2, S2);
      g.lineWidth = 1.5;
      for (const [gr, a] of [[0.5, 0.07], [1, 0.2], [1.5, 0.07], [2, 0.2]]) { g.beginPath(); g.arc(c, c, R2 * gr / GG_MAX, 0, Math.PI * 2); g.strokeStyle = `rgba(241,236,226,${a})`; g.stroke(); }
      g.beginPath(); g.moveTo(c - R2, c); g.lineTo(c + R2, c); g.moveTo(c, c - R2); g.lineTo(c, c + R2); g.strokeStyle = 'rgba(241,236,226,.1)'; g.stroke();
      g.fillStyle = 'rgba(138,141,145,.9)'; g.font = '500 17px "IBM Plex Mono", Menlo, monospace'; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
      g.textAlign = 'center'; g.fillText('1 g', c + 16, c - R2 / GG_MAX - 5); g.fillText('2 g', c + 16, c - 2 * R2 / GG_MAX + 18);
      const P = (p) => [c + clamp(p[0], -GG_MAX, GG_MAX) / GG_MAX * R2, c - clamp(p[1], -GG_MAX, GG_MAX) / GG_MAX * R2];
      for (let i = 1; i < ggTrail.length; i++) {
        const a = P(ggTrail[i - 1]), b = P(ggTrail[i]); const t = i / ggTrail.length;
        g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.strokeStyle = `rgba(241,236,226,${(t * t * 0.75).toFixed(3)})`; g.lineWidth = 1 + 2.5 * t; g.stroke();
      }
      const p = P([gl, glong]);
      g.beginPath(); g.arc(p[0], p[1], 9, 0, Math.PI * 2); g.fillStyle = '#d40000'; g.fill(); g.lineWidth = 3; g.strokeStyle = '#f1ece2'; g.stroke();
    }

    // ════════════════════ downforce curve (Galleria) ════════════════════
    let curveKey = '';
    function drawCurve(force, wind, mode) {
      const Mo = pick(S, 'aero.modes', {}); const rho = num(pick(S, 'aero.rho', 1.225), 1.225);
      const key = (wind | 0) + mode + curveCv.clientWidth;
      if (!force && key === curveKey) return; curveKey = key;
      const g = curveCv.getContext('2d'); if (!g) return;
      const W = curveCv.width, Hh = curveCv.height, padL = 64, padB = 34, padT = 12, padR = 10;
      g.clearRect(0, 0, W, Hh);
      const kgMax = 0.5 * rho * Math.pow(350 / 3.6, 2) * num(pick(Mo, 'AB.clA', 3.8), 3.8) / 9.81;
      const top = Math.ceil(kgMax / 500) * 500;
      const X = (v) => padL + (W - padL - padR) * v / 350, Y = (kg) => Hh - padB - (Hh - padB - padT) * kg / top;
      g.font = '500 18px "IBM Plex Mono", Menlo, monospace'; g.fillStyle = '#5c5e62'; g.textAlign = 'right'; g.textBaseline = 'middle';
      g.lineWidth = 1;
      for (let k = 0; k <= top; k += 500) { g.strokeStyle = k ? 'rgba(241,236,226,.06)' : 'rgba(241,236,226,.2)'; g.beginPath(); g.moveTo(padL, Y(k)); g.lineTo(W - padR, Y(k)); g.stroke(); if (k % 1000 === 0) g.fillText(fmt(k), padL - 8, Y(k)); }
      g.textAlign = 'center'; g.textBaseline = 'top';
      for (const v of [0, 100, 200, 300]) { g.fillText(String(v), X(v), Hh - padB + 8); }
      const col = { LD: '#5c5e62', HD: '#f1ece2', AB: '#f6c700' };
      for (const m of ['LD', 'HD', 'AB']) {
        if (!Mo[m]) continue;
        g.beginPath();
        for (let v = 0; v <= 350; v += 5) { const kg = 0.5 * rho * Math.pow(v / 3.6, 2) * Mo[m].clA / 9.81; v ? g.lineTo(X(v), Y(kg)) : g.moveTo(X(v), Y(kg)); }
        g.strokeStyle = col[m]; g.lineWidth = m === mode ? 3 : 1.5; g.globalAlpha = m === mode ? 1 : 0.55; g.setLineDash(m === mode ? [] : [6, 6]); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
      }
      const m = Mo[mode] ? mode : 'HD';
      if (Mo[m]) {
        const kg = 0.5 * rho * Math.pow(wind / 3.6, 2) * Mo[m].clA / 9.81;
        g.strokeStyle = 'rgba(212,0,0,.5)'; g.lineWidth = 1; g.beginPath(); g.moveTo(X(wind), Hh - padB); g.lineTo(X(wind), Y(kg)); g.stroke();
        g.beginPath(); g.arc(X(wind), Y(kg), 7, 0, Math.PI * 2); g.fillStyle = '#d40000'; g.fill(); g.lineWidth = 2.5; g.strokeStyle = '#f1ece2'; g.stroke();
      }
    }

    // ════════════════════ dyno: Scheda tecnica chart + Pista telemetry mini (same data, same style) ════════════════════
    // Full-load torque from SPEC.engine.torqueCurve, interpolated like the physics' curveAt; cv = Nm·rpm/7023; the system
    // curve adds the pack's peak discharge (the 2 × 125 kW front motors are pack-limited), as SPEC.hybrid.systemPowerCv does.
    function dyno() {
      if (dynoData) return dynoData;
      const Tm = num(E.torqueNm, 725), c0 = pick(S, 'engine.torqueCurve');
      const c = Array.isArray(c0) && c0.length > 1 ? c0 : [[idle, Tm * 0.58], [num(E.torqueRpm, 7250), Tm], [limiter, Tm * 0.77]];
      const at = (x) => { if (x <= c[0][0]) return c[0][1]; for (let i = 1; i < c.length; i++) if (x <= c[i][0]) { const a = c[i - 1], b = c[i]; return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]); } return c[c.length - 1][1]; };
      const cv = (x) => at(x) * x / 7023, battKw = num(pick(S, 'hybrid.batteryPeakKw'), 105), add = battKw / 0.7355;
      let tPk = 0, tPkR = idle, pPk = 0, pPkR = idle;
      for (let x = idle; x <= limiter; x += 5) { const t = at(x), q = cv(x); if (t > tPk) { tPk = t; tPkR = x; } if (q > pPk) { pPk = q; pPkR = x; } }
      return (dynoData = { at, cv, add, battKw, r0: idle, r1: limiter, tPk, tPkR, pPk, pPkR, sPk: pPk + add, tTop: Math.ceil(tPk * 1.1 / 200) * 200, pTop: Math.ceil((pPk + add) / 0.85 / 200) * 200 });
    }
    function prepCv(cv) { // a devicePixelRatio-sharp context sized to the canvas's CSS box (null while not laid out)
      const w = Math.round(cv.clientWidth), hh = Math.round(cv.clientHeight); if (!w || !hh) return null;
      const dpr = clamp(window.devicePixelRatio || 1, 1, 2.5), W = Math.round(w * dpr), H = Math.round(hh * dpr);
      if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
      const g = cv.getContext('2d'); if (!g) return null;
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, hh);
      return { g, w, h: hh };
    }
    // one panel: gridlines with value labels (grigio, recessive), the redline → limiter band hatched in Rosso
    function dynoPanel(g, D, X, y0, y1, top, step, fs) {
      g.font = `500 ${fs}px "IBM Plex Mono", Menlo, monospace`; g.textAlign = 'right'; g.textBaseline = 'middle'; g.lineWidth = 1;
      for (let v = 0; v <= top + 1e-6; v += step) { const y = Math.round(y1 - (y1 - y0) * v / top) + 0.5; g.strokeStyle = v ? 'rgba(241,236,226,.07)' : 'rgba(241,236,226,.24)'; g.beginPath(); g.moveTo(X(D.r0), y); g.lineTo(X(D.r1), y); g.stroke(); g.fillStyle = '#8a8d91'; g.fillText(fmt(v), X(D.r0) - 6, y); }
      const xa = X(redline), xb = X(limiter);
      g.save(); g.beginPath(); g.rect(xa, y0, xb - xa, y1 - y0); g.clip(); g.fillStyle = 'rgba(212,0,0,.2)'; g.fillRect(xa, y0, xb - xa, y1 - y0);
      g.strokeStyle = 'rgba(255,58,34,.85)'; g.lineWidth = 1; g.beginPath(); for (let k = y0 - 12; k < y1 + 12; k += 4) { g.moveTo(xa - 2, k + 8); g.lineTo(xb + 2, k); } g.stroke(); g.restore();
    }
    function dynoLine(g, D, X, Y, f, col, lw, dash) {
      g.beginPath(); for (let r = D.r0; r <= D.r1; r += 25) { const x = X(r), y = Y(f(r)); r === D.r0 ? g.moveTo(x, y) : g.lineTo(x, y); }
      g.strokeStyle = col; g.lineWidth = lw; g.lineJoin = 'round'; g.setLineDash(dash || []); g.stroke(); g.setLineDash([]);
    }
    // peak marker (surface ring) + direct label in text ink, beside the peak (align 'right': to its left) and clear of the
    // curve along the label's whole width (dir +1: below it, −1: above it) whatever the canvas width
    function dynoMark(g, D, X, Y, f, r, text, align, dir) {
      const x = X(r), y = Y(f(r));
      g.beginPath(); g.arc(x, y, 3.5, 0, Math.PI * 2); g.fillStyle = '#f1ece2'; g.fill(); g.lineWidth = 2; g.strokeStyle = '#101012'; g.stroke();
      g.font = '500 10.5px "IBM Plex Mono", Menlo, monospace'; const tw = g.measureText(text).width;
      const tx = align === 'right' ? x - 9 : x, x0 = align === 'right' ? tx - tw : tx - tw / 2, x1 = x0 + tw;
      let e = y; for (let k = 0; k <= 12; k++) { const xx = x0 + (x1 - x0) * k / 12, rr = D.r0 + (D.r1 - D.r0) * (xx - X(D.r0)) / (X(D.r1) - X(D.r0)); if (rr >= D.r0 && rr <= D.r1) e = dir > 0 ? Math.max(e, Y(f(rr))) : Math.min(e, Y(f(rr))); }
      g.fillStyle = 'rgba(241,236,226,.9)'; g.textAlign = align; g.textBaseline = 'middle'; g.fillText(text, tx, e + dir * 11);
    }
    function drawSpecDyno() {
      const c = specDynoCv && prepCv(specDynoCv); if (!c) return;
      const { g, w, h: H } = c, D = dyno();
      const padL = 50, padR = 10, X = (r) => padL + (w - padL - padR) * (r - D.r0) / (D.r1 - D.r0);
      const aT = 22, aB = Math.round(22 + (H - 88) * 0.58), bT = aB + 30, bB = H - 34; // Potenza above, Coppia below, one axis each
      const Yp = (v) => aB - (aB - aT) * v / D.pTop, Yt = (v) => bB - (bB - bT) * v / D.tTop;
      dynoPanel(g, D, X, aT, aB, D.pTop, D.pTop / 3, 10);
      dynoPanel(g, D, X, bT, bB, D.tTop, D.tTop / 2, 10);
      g.font = '500 10px "IBM Plex Mono", Menlo, monospace'; g.fillStyle = '#8a8d91'; g.textAlign = 'left'; g.textBaseline = 'middle';
      g.fillText('Potenza ' + MID + ' cv', X(D.r0), aT - 12); g.fillText('Coppia ' + MID + ' Nm', X(D.r0), bT - 12);
      // rpm axis: ticks every 1 000, labels every 2 000, the unit as the axis title
      g.strokeStyle = 'rgba(241,236,226,.24)'; g.lineWidth = 1; g.textAlign = 'center';
      for (let r = Math.ceil(D.r0 / 1000) * 1000; r <= D.r1; r += 1000) { const x = Math.round(X(r)) + 0.5; g.beginPath(); g.moveTo(x, bB); g.lineTo(x, bB + 4); g.stroke(); if ((r - D.r0) % 2000 === 0) g.fillText(fmt(r), x, bB + 13); }
      g.fillText('giri/min', (X(D.r0) + X(D.r1)) / 2, bB + 28);
      dynoLine(g, D, X, Yp, (r) => D.cv(r) + D.add, '#f6c700', 1.5, [5, 4]);
      dynoLine(g, D, X, Yp, D.cv, '#f1ece2', 2);
      dynoLine(g, D, X, Yt, D.at, '#f1ece2', 2);
      dynoMark(g, D, X, Yp, (r) => D.cv(r) + D.add, D.pPkR, 'Sistema ' + fmt(D.sPk) + ' cv', 'right', -1);
      dynoMark(g, D, X, Yp, D.cv, D.pPkR, fmt(D.pPk) + ' cv @ ' + fmt(D.pPkR), 'right', 1);
      dynoMark(g, D, X, Yt, D.at, D.tPkR, fmt(D.tPk) + ' Nm @ ' + fmt(D.tPkR), 'center', 1);
    }
    // Pista telemetry: the torque curve small, with the live operating point (state.rpm, state.engineTorque)
    let dynDot = '';
    function drawTeleDyno(rpm, nm, on) {
      const D = dyno(), w = Math.round(teleDynoCv.clientWidth);
      const key = w + (on ? ':' + Math.round(rpm / 20) + ':' + Math.round(nm / 4) : ':off');
      if (key === dynDot) return 0; dynDot = key;
      const c = prepCv(teleDynoCv); if (!c) return 0;
      const { g, w: W, h: H } = c, padL = 28, padR = 4, bT = 5, bB = H - 13;
      const X = (r) => padL + (W - padL - padR) * (clamp(r, D.r0, D.r1) - D.r0) / (D.r1 - D.r0), Y = (v) => bB - (bB - bT) * clamp(v, 0, D.tTop) / D.tTop;
      dynoPanel(g, D, X, bT, bB, D.tTop, D.tTop / 2, 9);
      g.textAlign = 'center'; for (const r of [Math.ceil(D.r0 / 1000), Math.round((D.r0 + D.r1) / 2000), Math.floor(D.r1 / 1000)].map((k) => k * 1000)) g.fillText(fmt(r), clamp(X(r), padL + 12, W - 16), bB + 8);
      dynoLine(g, D, X, Y, D.at, '#f1ece2', 1.5);
      if (on) { g.beginPath(); g.arc(X(rpm), Y(nm), 4.5, 0, Math.PI * 2); g.fillStyle = '#d40000'; g.fill(); g.lineWidth = 1.5; g.strokeStyle = '#f1ece2'; g.stroke(); }
      return 1;
    }

    // ════════════════════ per-frame update ════════════════════
    let lastT = now(), lastDom = 0, domWrites = 0, domWritesPerSec = 0, domWin = now(), updMs = 0;
    const needle = { x: 0, v: 0 };
    let sweep = null;
    function startSweep() { sweep = { t0: now() }; }
    const lapS = { sector: -1, secStart: 0, splits: [null, null, null], prev: [null, null, null], best: [Infinity, Infinity, Infinity], bestLapSplits: null, lastLap: null, colors: ['', '', ''], lap: 1, showPrevUntil: 0, prevColors: ['', '', ''], delta: null, lapStartSeen: false };
    const perf = { armed: false, t0: null, tRel: null, done100: false, done200: false, bPrev: 0, kPrev: 0, tPrev: null, lights: false };
    let fr = { active: false, peak: 0, until: 0, shown: false };
    let prevEngineState;
    let hintT = 0, lastInputT = 0;
    function hintWake() { cls(hint, 'fade', false); hintT = now(); }

    function update(s, x) {
      const t0 = now();
      s = s || {}; x = x || {};
      let dt = (t0 - lastT) / 1000; lastT = t0; dt = clamp(dt, 0, 0.1);
      // mirror state that other inputs may have changed (keyboard in main, physics)
      if (typeof s.engineRunning === 'boolean' || typeof x.engine === 'boolean') {
        const run = typeof x.engine === 'boolean' ? x.engine : (s.engineRunning || !!s.cranking);
        if (run !== prevEngineState) { prevEngineState = run; if (run !== st.engine) { st.engine = run; if (run) { primeT = now(); startSweep(); } refreshEngine(); } }
      }
      if (st.mode === 'pista' && st.phase === 'live') { stepNeedle(dt, s); stepPerf(s, x, t0); }
      if (t0 - lastDom >= 32) {
        lastDom = t0;
        if (st.phase === 'live' && !st.photo) {
          if (typeof s.driveMode === 'string' && s.driveMode !== st.driveMode && drivePos.includes(s.driveMode)) { st.driveMode = s.driveMode; refreshKnobs(); }
          if (typeof s.hybridMode === 'string' && s.hybridMode !== st.hybridMode && hybridPos.includes(s.hybridMode)) { st.hybridMode = s.hybridMode; refreshKnobs(); }
          if ((s.transmission === 'auto' || s.transmission === 'manual') && s.transmission !== st.transmission) {
            const toMan = st.transmission === 'auto' && s.transmission === 'manual' && now() - transUserT > 300; // a paddle / E / Q in AUTO
            st.transmission = s.transmission; refreshKnobs();
            if (toMan && st.mode === 'pista') manualNotice(x);
          }
          dat(root, 'cam', x.camera ? String(x.camera) : null); // Pista cockpit / wheel cameras re-lay the HUD (CSS)
          if (x.camera && x.camera !== st.camera) setCamera(x.camera);
          if (st.mode === 'pista') updPista(s, x, t0);
          else if (st.mode === 'galleria') updGal(s, x);
          else updAtelier(s, x, t0);
        }
        if (t0 - domWin > 1000) { domWritesPerSec = domWrites; domWrites = 0; domWin = t0; }
      }
      fpsN++; if (t0 - fpsT0 >= 500) { fpsVal = fpsN * 1000 / (t0 - fpsT0); fpsN = 0; fpsT0 = t0; if (qPop.classList.contains('open')) txt(qFps, fmt(num(x.fps, fpsVal), 0) + ' fps ' + MID + ' ' + (innerWidth | 0) + '×' + (innerHeight | 0)); }
      updMs = updMs * 0.95 + (now() - t0) * 0.05;
    }
    let fpsN = 0, fpsT0 = now(), fpsVal = 0;

    function stepNeedle(dt, s) {
      const running = st.engine || s.engineRunning || s.cranking;
      let target = running ? clamp(num(s.rpm, 0), 0, dialMax) : 0;
      if (sweep) { const u = (now() - sweep.t0) / 1000; if (u > 1.05) sweep = null; else target = redline * Math.sin(Math.PI * clamp(u / 1.0, 0, 1)); }
      // spring with ≈6 % overshoot (ζ ≈ 0.67)
      const w = 30, z = 0.67; let n = Math.max(1, Math.ceil(dt / (1 / 240))); const h2 = dt / n;
      while (n--) { const a = w * w * (target - needle.x) - 2 * z * w * needle.v; needle.v += a * h2; needle.x += needle.v * h2; }
      if (!isFinite(needle.x)) { needle.x = 0; needle.v = 0; }
      const ang = -135 + 270 * clamp(needle.x, -200, dialMax + 150) / dialMax;
      if (sty(needleEl, 'transform', `rotate(${ang.toFixed(2)}deg)`)) domWrites++;
    }

    function updAtelier(s, x, t) {
      if (st.engine) {
        const since = (t - primeT) / 1000; const cranking = !!s.cranking || since < 1.6;
        const step = Math.floor(t / 60) % 12; // firing-order chase during crank, then steady glow
        for (let i = 0; i < firing.length; i++) { const c = firing[i]; domWrites += cls(engDots[c], 'on', cranking ? (i === step || i === (step + 11) % 12) : false); domWrites += cls(engDots[c], 'idle', !cranking); }
        const rpm = num(s.rpm, 0);
        domWrites += txt(engRpm, rpm > 50 ? fmt(Math.round(rpm / 10) * 10) + ' giri/min' : '');
      }
    }

    function updPista(s, x, t) {
      const rpm = num(s.rpm, 0), kmh = Math.abs(num(s.speedKmh, num(s.speed, 0) * 3.6));
      const gear = s.gearLabel || (s.gear === -1 ? 'R' : s.gear === 0 ? 'N' : s.gear != null ? String(s.gear) : 'N');
      domWrites += txt(gearEl, gear);
      domWrites += txt(gtagEl, (st.transmission === 'manual' ? 'MAN' : 'AUTO') + (s.shifting ? ' ·' : ''));
      domWrites += txt(spdEl, String(Math.round(kmh)));
      const lim = !!s.limiter || rpm >= limiter - 5;
      domWrites += cls(gearEl, 'lim', lim);
      const ckOn = x.camera === 'cockpit';
      if (ckOn) { domWrites += txt(ckSpd, String(Math.round(kmh))) + txt(ckGear, gear) + cls(ckGear, 'lim', lim); }
      // shift LEDs: 3 green · 4 red · 3 blue; all blue flash ≥ redline, hard flash at the limiter
      const flash = rpm >= redline - 1 ? ((t / (lim ? 55 : 110)) | 0) % 2 === 0 : true;
      for (let i = 0; i < 10; i++) {
        const l = leds[i]; const lit = (st.engine || s.engineRunning) && rpm >= ledRpm[i];
        const c = rpm >= redline - 1 ? (flash ? 'b' : '') : lit ? ledCol[i] : '';
        domWrites += cls(l, 'g', c === 'g') + cls(l, 'r', c === 'r') + cls(l, 'b', c === 'b');
      }
      // launch
      const ls = s.launchState || (s.launchActive ? 'go' : 'off');
      domWrites += cls(launchEl, 'on', ls !== 'off'); domWrites += cls(launchEl, 'armed', ls === 'armed');
      // main holds the brakes itself while the start lights are on (x.startLights), so there is no brake to release yet
      const lWait = ls === 'armed' && x.startLights === true;
      domWrites += txt(launchTx, ls === 'armed' ? 'LAUNCH ' + MID + (lWait ? ' attendi il via' : ' rilascia il freno') : A('LAUNCH', '弹射'));
      domWrites += txt(launchEn, ls === 'armed' ? (lWait ? 'wait for lights out' : 'release the brake') : '');
      // aero
      const ae = s.aero || {}; const am = ae.mode || 'LD';
      for (const m in aeroChips) { domWrites += cls(aeroChips[m], 'lv', m === am); domWrites += cls(aeroChips[m], 'ab', m === 'AB'); }
      const okSet = (v) => v === 'auto' || v === 'LD' || v === 'HD';
      const setting = okSet(ae.setting) ? ae.setting : okSet(st.aero) ? st.aero : 'auto';
      if (setting !== aeroSetting) { aeroSetting = setting; refreshAeroSet(); domWrites++; }
      domWrites += txt(aeroSet, setting === 'auto' ? 'AUTO' : 'FISSO');
      domWrites += txt(wingEl, fmt(num(ae.wingDeg, 0), 0) + '°');
      const dfN = num(ae.downforceF, 0) + num(ae.downforceR, 0);
      domWrites += txt(dfEl, fmt(dfN / 9.81) + ' kg');
      // battery / e-axle
      const soc = clamp(num(s.battery, 0), 0, 1);
      domWrites += sty(battBar, 'transform', `scaleX(${soc.toFixed(3)})`); domWrites += sty(battBar, 'width', '100%');
      domWrites += cls(battBar, 'lo', soc < 0.15);
      domWrites += txt(battPct, fmt(soc * 100) + '%');
      const mk = num(s.motorPowerKw, 0), rgn = mk < -0.5, dep = mk > 0.5; // − = regen under braking, + = deploy
      domWrites += txt(motTag, rgn ? 'Recupero ' + MID + ' Regen' : dep ? 'Spinta ' + MID + ' Deploy' : '');
      domWrites += txt(motVal, rgn ? fmt(-mk) + ' kW' : dep ? '+' + fmt(mk) + ' kW' : '0 kW');
      domWrites += cls(motEl, 'rg', rgn);
      domWrites += txt(eModeEl, hyl(s.hybridMode || st.hybridMode));
      // lamps
      const blink = ((t / 90) | 0) % 2 === 0;
      domWrites += cls(lampTC, 'on', !!s.tcActive && blink) + cls(lampABS, 'on', !!s.absActive && blink) + cls(lampESC, 'on', !!s.escActive && blink);
      if (ckOn) domWrites += cls(ckLamps[0], 'on', !!s.tcActive && blink) + cls(ckLamps[1], 'on', !!s.absActive && blink) + cls(ckLamps[2], 'on', !!s.escActive && blink);
      // air-brake callout (Frenata aerodinamica): AB above 150 km/h
      if (am === 'AB' && kmh > 60) { if (!fr.active) { fr.active = true; fr.peak = 0; } fr.peak = Math.max(fr.peak, -num(s.gLong, 0)); fr.until = t + 1600; }
      else fr.active = false;
      const frOn = t < fr.until && fr.peak > 0.3;
      domWrites += cls(fren, 'on', frOn); if (frOn) domWrites += txt(frenG, fmt(fr.peak, 2) + ' g');
      // telemetry
      const gl = num(s.gLat, 0), glo = num(s.gLong, 0);
      ggTrail.push([gl, glo]); if (ggTrail.length > 90) ggTrail.shift();
      if (st.telemetry && tele.offsetParent !== null) {
        drawGG(gl, glo);
        { const on = !!(st.engine || s.engineRunning), rpm = num(s.rpm, 0), nm = num(s.engineTorque, 0);
          domWrites += drawTeleDyno(rpm, nm, on) + txt(dynRd, on ? fmt(Math.max(0, nm)) + ' Nm @ ' + fmt(Math.round(rpm / 10) * 10) : NDASH); }
        domWrites += txt(ggLat, 'lat ' + fmt(gl, 2) + ' g') + txt(ggLong, 'long ' + fmt(glo, 2) + ' g');
        domWrites += sty(thB, 'transform', `scaleY(${clamp(num(s.throttle, 0), 0, 1).toFixed(3)})`) + sty(brB, 'transform', `scaleY(${clamp(num(s.brake, 0), 0, 1).toFixed(3)})`);
        const W4 = Array.isArray(s.wheels) ? s.wheels : [];
        for (let i = 0; i < 4; i++) {
          const w = W4[i] || {}, e = whEls[i];
          const tt = num(w.tireTemp, 20), bt = num(w.brakeTemp, 20);
          domWrites += sty(e.ty, 'background', rgb(ramp(TYRE_RAMP, tt)));
          const sr = Math.abs(num(w.slipRatio, 0)), sa = Math.abs(num(w.slipAngle, 0));
          const lock = num(w.slipRatio, 0) < -0.25 && num(s.brake, 0) > 0.2;
          const slip = !lock && (sr > 0.12 || sa > 0.13);
          domWrites += cls(e.ty, 'slip', slip) + cls(e.ty, 'lock', lock);
          domWrites += sty(e.ldb, 'transform', `scaleY(${clamp(num(w.load, 0) / 9000, 0, 1).toFixed(3)})`);
          domWrites += txt(e.tt, fmt(tt) + '°');
          domWrites += txt(e.bt, fmt(bt) + '°');
          domWrites += sty(e.bt, 'color', rgb(ramp(BRAKE_TXT, bt)));
          domWrites += sty(e.bdisc, 'background', rgb(ramp(BRAKE_RAMP, bt)));
          domWrites += sty(e.bdisc, 'box-shadow', bt > 620 ? `0 0 0 1.5px rgba(10,10,10,.75),0 0 ${(4 + clamp((bt - 620) / 60, 0, 6)).toFixed(0)}px ${rgb(ramp(BRAKE_RAMP, bt), 0.9)}` : '0 0 0 1.5px rgba(10,10,10,.75)');
          const srp = num(w.slipRatio, 0) * 100, sad = num(w.slipAngle, 0) / D2R;
          domWrites += txt(e.sl, (Math.abs(srp) < 0.5 ? '0' : (srp < 0 ? MINUS : '') + fmt(Math.abs(srp))) + '%  ' + fmt(Math.abs(sad), 1) + '°');
          domWrites += cls(e.sl, 'hot', slip) + cls(e.sl, 'lk', lock);
        }
      }
      // laps & sectors
      updLap(x, t);
      // camera + corner
      if (x.corner !== undefined) domWrites += txt(cornerEl, x.corner || '');
      // hint fades after 12 s of driving
      if (Math.abs(num(s.throttle, 0)) > 0.05 || kmh > 3) lastInputT = t;
      if (t - hintT > 12000 && lastInputT && t - lastInputT < 1000) domWrites += cls(hint, 'fade', true);
    }

    // Rolling 0–100 / 0–200 (SPEC targets alongside), timed like a launch: from brake release with the throttle applied, or
    // from the throttle when there was no brake. On the grid main holds the brakes until lights out (x.startLights) and
    // through the step that ends on it, so a grid start counts from lights out. Runs on every sim step (not the 30 Hz DOM
    // tick) and interpolates each crossing between steps.
    function stepPerf(s, x, t) {
      const simT = num(s.time, t / 1000);
      if (simT === perf.tPrev) return; // the simulation did not step (paused, menu)
      const lightsOut = perf.lights && x.startLights !== true; perf.lights = x.startLights === true;
      const kmh = Math.abs(num(s.speedKmh, num(s.speed, 0) * 3.6)), br = num(s.brake, 0), th = num(s.throttle, 0);
      // a teleport / reset or a drive() jump, not a run: main's frame step is ≤ 0.1 s, so a real launch never gains 40 km/h in one
      if (perf.tPrev !== null && kmh - perf.kPrev > 40) { perf.armed = false; perf.t0 = null; }
      if (kmh < 0.8) {
        perf.armed = true; perf.t0 = null; perf.done100 = perf.done200 = false;
        if (!lightsOut && (th <= 0.3 || (br > 0.05 && br >= perf.bPrev - 1e-4))) perf.tRel = simT; // not launched yet: no throttle, or the brake still held
      } else if (perf.armed && perf.t0 === null && th > 0.3) perf.t0 = perf.tRel !== null && simT - perf.tRel < 0.6 ? perf.tRel : simT;
      if (perf.t0 !== null) {
        if (br > 0.3 && br >= perf.bPrev) { perf.armed = false; perf.t0 = null; } // braking again (a release still decaying is not)
        else {
          const at = (v) => (perf.kPrev < v && kmh > perf.kPrev ? perf.tPrev + (simT - perf.tPrev) * (v - perf.kPrev) / (kmh - perf.kPrev) : simT) - perf.t0;
          const bad = (tt) => !isFinite(tt) || tt <= 0.5; // no car reaches 100 km/h in half a second: a jump slipped through, disarm
          if (!perf.done100 && kmh >= 100) { const tt = at(100); perf.done100 = true; if (bad(tt)) { perf.armed = false; perf.t0 = null; } else toast('0' + NDASH + '100 km/h ' + MID + ' ' + tt.toFixed(2) + ' s', 'Dichiarato ' + MID + ' Claimed ' + fmt(num(pick(S, 'targets.zeroTo100s', 2.2), 2.2), 1) + ' s', { tone: 'giallo', ms: 3600 }); }
          if (perf.t0 !== null && !perf.done200 && kmh >= 200) { const tt = at(200); perf.done200 = true; perf.armed = false; if (bad(tt)) perf.t0 = null; else toast('0' + NDASH + '200 km/h ' + MID + ' ' + tt.toFixed(2) + ' s', 'Dichiarato ' + MID + ' Claimed ' + fmt(num(pick(S, 'targets.zeroTo200s', 6.0), 6.0), 1) + ' s', { tone: 'giallo', ms: 3600 }); }
        }
      }
      perf.bPrev = br; perf.kPrev = kmh; perf.tPrev = simT;
    }

    function updLap(x, t) {
      const lapTime = num(x.lapTime, null);
      const sector = x.sector != null ? clamp(Math.floor(num(x.sector, 0)), 0, 2) : null;
      // lap completed? (lap counter increment when provided, else a new lastLap value)
      const ll = num(x.lastLap, null);
      let lapInc = false;
      if (typeof x.lap === 'number' && isFinite(x.lap)) { lapInc = lapS.lapSeen != null && x.lap > lapS.lapSeen; lapS.lapSeen = x.lap; lapS.lap = x.lap; }
      if (ll !== null && ll > 0 && (ll !== lapS.lastLap || lapInc)) {
        const first = lapS.lastLap === null && !lapS.lapStartSeen;
        lapS.lastLap = ll;
        if (!first || lapS.splits[0] !== null) {
          const s3 = ll - (lapS.splits[0] || 0) - (lapS.splits[1] || 0);
          if (lapS.splits[0] !== null && lapS.splits[1] !== null && s3 > 0) lapS.splits[2] = s3;
          for (let i = 0; i < 3; i++) if (lapS.splits[i] !== null && !lapS.colors[i]) colorSplit(i);
          const bl = num(x.bestLap, null);
          if (bl !== null && Math.abs(bl - ll) < 1e-6 && lapS.splits.every((v) => v !== null)) lapS.bestLapSplits = lapS.splits.slice();
          lapS.prevDisp = lapS.splits.slice(); lapS.prevColors = lapS.colors.slice(); lapS.showPrevUntil = t + 5000; lapS.showPrevSim = true;
          lapS.prev = lapS.splits.slice();
          if (typeof x.lap !== 'number') lapS.lap++;
        }
        lapS.splits = [null, null, null]; lapS.colors = ['', '', '']; lapS.secStart = 0; lapS.delta = null; lapS.sector = 0;
      }
      if (sector !== null && lapTime !== null) {
        lapS.lapStartSeen = true;
        if (lapS.sector >= 0 && sector === lapS.sector + 1) {
          const k = lapS.sector; lapS.splits[k] = Math.max(0, lapTime - lapS.secStart); lapS.secStart = lapTime; colorSplit(k);
          if (lapS.bestLapSplits) { let a = 0, b = 0; for (let i = 0; i <= k; i++) { a += lapS.splits[i] || 0; b += lapS.bestLapSplits[i] || 0; } lapS.delta = a - b; }
        } else if (sector < lapS.sector && lapTime < 1) { lapS.splits = [null, null, null]; lapS.colors = ['', '', '']; lapS.secStart = 0; }
        lapS.sector = sector;
      }
      if (Array.isArray(x.sectors)) for (let i = 0; i < 3; i++) if (typeof x.sectors[i] === 'number' && x.sectors[i] > 0 && lapS.splits[i] === null) { lapS.splits[i] = x.sectors[i]; colorSplit(i); }
      domWrites += txt(lapT, fmtLap(lapTime !== null ? lapTime : 0));
      domWrites += txt(lapNo, lapS.lap ? 'N° ' + lapS.lap : '');
      // the finished lap's splits stay up for the first 5 s of the new lap (sim time when available, so slow-motion is honoured)
      if (lapS.showPrevSim && lapTime !== null && lapTime > 5) lapS.showPrevSim = false;
      const showPrev = !!lapS.prevDisp && (lapTime !== null ? lapS.showPrevSim : t < lapS.showPrevUntil);
      for (let i = 0; i < 3; i++) {
        const v = showPrev ? lapS.prevDisp[i] : lapS.splits[i], c = showPrev ? lapS.prevColors[i] : lapS.colors[i];
        const e = secEls[i];
        domWrites += txt(e.v, v !== null && v !== undefined ? fmtSplit(v) : (i === lapS.sector && !showPrev && lapTime !== null ? fmtSplit(lapTime - lapS.secStart) : fmtSplit(0)));
        domWrites += cls(e.el, 'v', c === 'v') + cls(e.el, 'p', c === 'p') + cls(e.el, 'y', c === 'y') + cls(e.el, 'cur', !showPrev && i === lapS.sector && !c);
      }
      const d = lapS.delta;
      domWrites += txt(lapD, d !== null && d !== undefined ? fmtDelta(d) + '  vs miglior giro' : '');
      domWrites += sty(lapD, 'color', d == null ? '' : d <= 0 ? 'var(--verde)' : 'var(--giallo)');
      if (x.camera === 'cockpit') { domWrites += txt(ckDelta, d != null ? fmtDelta(d) : ''); domWrites += sty(ckDelta, 'color', d == null ? '' : d <= 0 ? 'var(--verde)' : 'var(--giallo)'); }
      domWrites += txt(lastEl, fmtLap(num(x.lastLap, 0)));
      domWrites += txt(bestEl, fmtLap(num(x.bestLap, 0)));
      domWrites += cls(bestEl, 'best', num(x.bestLap, 0) > 0 && num(x.bestLap, 0) === num(x.lastLap, -1) && showPrev);
    }
    function colorSplit(i) {
      const v = lapS.splits[i]; if (v === null || !(v > 0)) return;
      if (v < lapS.best[i]) { lapS.best[i] = v; lapS.colors[i] = 'p'; }
      else if (lapS.prev[i] !== null && v < lapS.prev[i]) lapS.colors[i] = 'v';
      else lapS.colors[i] = 'y';
    }

    let galRead = null, galSec = -1;
    function localAero(kmh, mode) {
      const A = S.aero || {}, Mo = A.modes || {}, m = Mo[mode] || Mo.HD || { cd: 0.42, clA: 3.45, wingDeg: 14 };
      const v = kmh / 3.6, q = 0.5 * num(A.rho, 1.225) * v * v, area = num(A.frontalArea, 1.88), bal = num(A.balanceFront, 0.4);
      const df = q * m.clA, dr = q * m.cd * area;
      return { windKmh: kmh, downforceN: df, downforceKg: df / 9.81, dragN: dr, cd: m.cd, clA: m.clA, balanceFront: bal, downforceFrontN: df * bal, downforceRearN: df * (1 - bal), dragPowerKw: dr * v / 1000, liftToDrag: m.clA / (m.cd * area), wingDeg: m.wingDeg, mode: Mo[mode] ? mode : 'HD' };
    }
    function updGal(s, x) {
      const m = x.galleria || x.aeroMetrics || null;
      const mode = st.aero === 'auto' ? 'HD' : st.aero;
      const r = m && typeof m.downforceN === 'number' ? m : localAero(st.wind, mode);
      if (!galRead) galRead = { ...r };
      for (const k of ['windKmh', 'downforceN', 'downforceKg', 'dragN', 'cd', 'clA', 'balanceFront', 'downforceFrontN', 'downforceRearN', 'dragPowerKw', 'liftToDrag', 'wingDeg']) {
        const v = num(r[k], 0); galRead[k] = Math.abs(v - num(galRead[k], v)) < 1e-4 ? v : lerp(num(galRead[k], v), v, 0.35); // odometer-like roll
      }
      const g = galRead, kg = (n) => fmt(n / 9.81) + ' kg';
      domWrites += txt(gr.wind.v, fmt(g.windKmh, 1) + ' km/h');
      domWrites += txt(gr.drag.v, fmt(g.dragN) + ' N');
      domWrites += txt(gr.df.v, fmt(g.downforceN) + ' N ' + MID + ' ' + fmt(g.downforceN / 9.81) + ' kg');
      domWrites += txt(gr.dfF.v, kg(g.downforceFrontN)); domWrites += txt(gr.dfR.v, kg(g.downforceRearN));
      domWrites += txt(gr.cd.v, fmt(g.cd, 3)); domWrites += txt(gr.cla.v, fmt(g.clA, 2) + ' m²');
      domWrites += txt(gr.ld.v, fmt(g.liftToDrag, 2)); domWrites += txt(gr.bal.v, fmt(g.balanceFront * 100, 1) + ' % ant.');
      domWrites += txt(gr.pw.v, fmt(g.dragPowerKw) + ' kW'); domWrites += txt(gr.yaw.v, fmt(num(x.yawDeg, num(m && m.yawDeg, st.yaw)), 1) + '°');
      domWrites += txt(gr.side.v, fmt(Math.abs(num(m && m.sideForceN, 0))) + ' N');
      domWrites += sty(balF, 'width', (g.balanceFront * 100).toFixed(1) + '%');
      domWrites += txt(balL, 'Ant. ' + fmt(g.balanceFront * 100, 1) + ' %'); domWrites += txt(balRt, 'Post. ' + fmt((1 - g.balanceFront) * 100, 1) + ' %');
      domWrites += txt(gWing, (r.mode || mode) + ' ' + MID + ' ' + fmt(g.wingDeg, 1) + '°');
      domWrites += txt(gHeroW, fmt(g.windKmh)); domWrites += txt(gHeroDf, fmt(g.downforceN / 9.81) + ' kg'); domWrites += txt(gHeroDr, fmt(g.dragN) + ' N');
      if (m && typeof m.flowReady === 'boolean') { domWrites += txt(gFlow, m.flowReady ? 'Campo di flusso pronto ' + MID + ' flow field ready' : 'Calcolo del flusso ' + fmt(num(m.flowProgress, 0) * 100) + ' % ' + MID + ' solving flow'); domWrites += cls(gFlow, 'busy', !m.flowReady); }
      const d = new Date(); if (d.getSeconds() !== galSec) { galSec = d.getSeconds(); domWrites += txt(gDate, d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' }) + ' ' + MID + ' ' + d.toLocaleTimeString('it-IT', { hour12: false }) + ' ' + MID + ' ' + (r.mode || mode)); }
      drawCurve(false, g.windKmh, r.mode || mode);
    }

    // ════════════════════ loader / intro API ════════════════════
    let shownLoad = 0, ldReady = false;
    function setLoading(p) {
      p = clamp(num(p, 0), 0, 1); if (p < shownLoad) p = shownLoad; shownLoad = p; st.load = p;
      ldLine.style.transform = `scaleX(${p.toFixed(4)})`;
      ldNeedle.style.transform = `rotate(${(-135 + 270 * p * redline / 10000).toFixed(2)}deg)`;
      const lit = Math.floor(p * 12 + 1e-6);
      firing.forEach((c, i) => { cls(cylDots[c], 'on', i < lit); cls(foSpans[i], 'lit', i < lit); });
      if (!ldReady) txt(ldPct, Math.round(p * 100) + '%  ' + MID + '  ' + A('Warming up', '预热'));
    }
    function ready() {
      if (st.phase !== 'loading') return;
      setLoading(1); ldReady = true;
      txt(ldCap, A('Engine ready.', '发动机已就绪。')); txt(ldPct, A('Ready', '就绪'));
      setTimeout(() => { st.phase = 'intro'; dat(root, 'phase', 'intro'); }, 650);
    }

    // cinematics
    function cinematic(on) { st.cine = !!on; dat(root, 'cine', st.cine); if (!st.cine) hideRevealTitle(); }
    // every title timer is tracked, so a skipped Svelamento can never leave the wordmark over the live UI
    let typeStartT = 0, typeT = 0, hideT = 0;
    function clearTitleTimers() { clearTimeout(typeStartT); clearInterval(typeT); clearTimeout(hideT); }
    function revealTitle(o = {}) {
      const text = o.tagline || tagline; clearTitleTimers(); ttlTag.textContent = '';
      ttl.classList.remove('fast'); cls(ttl, 'show', false); void ttl.offsetWidth; cls(ttl, 'show', true);
      let i = 0; typeStartT = setTimeout(() => { typeT = setInterval(() => { i++; ttlTag.textContent = text.slice(0, i); if (i >= text.length) clearInterval(typeT); }, 40); }, 700);
      hideT = setTimeout(() => cls(ttl, 'show', false), o.hold || 5200);
    }
    function hideRevealTitle() {
      clearTitleTimers();
      if (!ttl.classList.contains('show')) return; // already fading out on its own schedule
      ttl.classList.add('fast'); cls(ttl, 'show', false); ttlTag.textContent = '';
    }

    // initial state
    refreshConfig(); refreshToggles(); refreshEngine(); refreshTop(); refreshGal(); refreshKnobs(); refreshAeroSet(); refreshNav(); setLoading(0);

    // ════════════════════ public API ════════════════════
    const ui = {
      el: root,
      setLoading, ready,
      enter: () => { if (st.phase === 'loading') { st.phase = 'intro'; } enter(); },
      setMode, transition: requestMode, wipe: doWipe,
      update,
      toast,
      setHotspots,
      showSpecSheet: (on) => showSpec(on === undefined ? true : on), hideSpecSheet: () => showSpec(false),
      toggleHelp, toggleMenu, setPhoto: (on) => setPhoto(on, false), togglePhoto: () => setPhoto(!st.photo, true),
      cinematic, revealTitle, hideRevealTitle,
      setHelp(sections) { if (sections && typeof sections === 'object') { st.help = { ...HELP_DEFAULT, ...sections }; buildHelp(); } },
      setTouchControls(v) { st.touch = v === 'auto' ? 'auto' : !!v; refreshTouch(); },
      getTouchInput() { const o = { ...touchIn }; touchIn.shiftUp = false; touchIn.shiftDown = false; return o; },
      get touch() { return touchIn; },
      setState(o = {}) {
        if (o.paint) setPaint(o.paint); if (o.caliper) setCaliper(o.caliper); if (o.rim) setRim(o.rim);
        for (const k of ['livery', 'doors', 'lights', 'bayLight', 'autorotate']) if (typeof o[k] === 'boolean') st[k] = o[k];
        if (o.mood) st.mood = o.mood;
        refreshToggles();
        if (typeof o.engine === 'boolean' && o.engine !== st.engine) engineOn(o.engine, false);
        if (typeof o.muted === 'boolean') setMuted(o.muted, false);
        if (o.quality) setQuality(o.quality, false);
        if (o.driveMode) setDriveMode(o.driveMode, false);
        if (o.hybridMode) setHybridMode(o.hybridMode, false);
        if (o.transmission) setTransmission(o.transmission, false);
        if (o.aero) st.aero = o.aero;
        if (typeof o.wind === 'number' && isFinite(o.wind)) st.wind = clamp(Math.round(o.wind), 0, 350);
        if (typeof o.yaw === 'number' && isFinite(o.yaw)) st.yaw = clamp(Math.round(o.yaw * 2) / 2, -10, 10);
        if (o.viz) st.viz = o.viz;
        refreshGal();
        if (o.camera) setCamera(o.camera);
        if (typeof o.photo === 'boolean') setPhoto(o.photo, false);
        if (typeof o.telemetry === 'boolean') { st.telemetry = o.telemetry; cls(tele, 'min', !st.telemetry); txt(teleMin, st.telemetry ? A('Collapse', '收起') : A('Expand', '展开')); }
        if (typeof o.blip === 'boolean' && o.blip) blipFx();
      },
      getState() { return { ...st, help: undefined }; },
      isOverlayOpen: overlayOpen,
      wantsKeyboard() { const a = document.activeElement; return !!a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && a.type === 'text') || a.isContentEditable); },
      isUIEvent(e) { const t = e && e.target; return !!t && t !== document.body && root.contains(t) && !!(t.closest && t.closest('.pe,.ov,.in,.ld')); },
      stats() { return { domWritesPerSec, updateMs: +updMs.toFixed(4), hotspots: hsNodes.size, mode: st.mode, phase: st.phase, nodes: root.getElementsByTagName('*').length }; },
      destroy() { window.removeEventListener('keydown', onKey); window.removeEventListener('resize', onResize); root.remove(); },
      CAM_NAMES, VIEWS, MODES,
    };
    return ui;
  }

  return { createUI, CSS_VERSION: 1, VIEWS, MODES, CAM_NAMES, hotspotCopy };
})();