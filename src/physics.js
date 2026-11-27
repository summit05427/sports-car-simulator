import { SPEC } from './spec.js';

// ════════════════════════════════ physics.js (FPhysics) ════════════════════════════════
// FPhysics — vehicle dynamics for the concept (pure JS, no THREE).
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Model summary
//  • 6-DOF rigid chassis (mass + diagonal inertia about the CoG), semi-implicit Euler, quaternion attitude,
//    fixed 1/480 s sub-steps with an accumulator and render-state interpolation.
//  • Per-corner suspension: ray/plane contact from the wheel hard point along chassis −Y against world.ground
//    (multi-level: queried with the current height). Massless-wheel model: tyre vertical spring in series with a
//    coil spring ∥ bump/rebound damper, bump & rebound stops, anti-roll bars, roll-centre / anti-dive / anti-squat
//    jacking forces. Chassis floor / body probe points (bottoming, scrape sparks, rollover) and barrier probes.
//  • Tyres: normalised-slip Pacejka Magic Formula (B,C,D,E) for Fx and Fy with combined slip, load sensitivity,
//    surface grip, first-order relaxation (contact-patch deflection states → no creep at standstill), low-speed
//    damping (implicit on the wheel), thermal model (slip-power + hysteresis heating, speed-dependent cooling)
//    with a grip window.
//  • Wheel spin + driveline solved as bounded velocity constraints (projected Gauss–Seidel): friction brakes
//    (exact lock-up, no sign chatter), DCT clutch (capacity-limited slip → launch / anti-stall / shift inertia),
//    rear e-diff (controlled locking torque).
//  • Powertrain: 65° V12 torque curve, crank inertia, friction/pumping (engine braking), deceleration fuel cut-off,
//    starter & idle control, rev-limiter fuel-cut bounce; 8-speed dual-clutch: shift map per drive mode & throttle
//    (up- and part-throttle down-lines, kick-down with cornering recognition), rev-matched downshifts that end at
//    synchronisation, clutch-to-clutch ignition-cut upshifts, paddles (a paddle in AUTO switches to MANUAL, the usual
//    dual-clutch convention); launch control (4,500 rpm, clutch torque-controlled to an adaptive rear-traction estimate);
//    game-style reverse (electric via the front e-axle, mechanical fallback; full throttle on the held brake undoes an
//    auto-selected R, so launch control can be armed brake-first).
//  • Front e-axle: two motors, torque vectoring to the outer wheel, per-wheel slip servo (traction control),
//    decouple above eAxleCutoffKmh, regen blended with the carbon-ceramic brakes, battery SoC;
//    eDRIVE/HYBRID/PERFORMANCE/QUALIFY.
//  • Aero: drag at the centre of pressure, downforce split at the axles, active LD/HD/AB with the DESIGN.md auto
//    logic (hysteresis, 0.8 s holds, AB exit 0.4 s after brake release) and eased wing / lagged vane actuators.
//  • Brakes: 58/42 bias, front regen blended through it (single-pressure brake-by-wire, the rear share it frees handed
//    to the fronts within their tyre capacity; regen fades to 35 % while a front wheel is in ABS), two-node (rub
//    surface + bulk) disc thermal model, fade > 800 °C; ABS with individual fronts (limiting regen + friction) and a
//    select-low rear axle; ESC (single-track yaw reference fitted to the car, demand-scaled deadband, yaw-lag aware on
//    unwinding, side-slip limit, counter-steer aware) and TC (corner-aware slip target) per drive mode (Selettore),
//    side-slip-angle allowance in CT OFF.
// Frames: car-local +X right, +Y up, −Z forward. Wheel order FL, FR, RL, RR. steer input −1 = full LEFT.
export const FPhysics = (() => {
  const G = 9.81;
  const PI = Math.PI;
  const D2R = PI / 180, R2D = 180 / PI;
  const RAD2RPM = 60 / (2 * PI), RPM2RAD = (2 * PI) / 60;
  const H_SUB = 1 / 480;
  const MAX_FRAME = 0.1;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const lerp = (a, b, t) => a + (b - a) * t;
  const sstep = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
  const toward = (x, target, step) => (x < target ? Math.min(target, x + step) : Math.max(target, x - step));
  const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

  // ── Magic Formula helpers (normalised: peak at s = 1) ──
  function mf(x, C, E) { return Math.sin(C * Math.atan(x - E * (x - Math.atan(x)))); }
  function solveBn(C, E) { // find u with C·atan(u − E(u − atan u)) = π/2  → B for a peak at unit normalised slip
    const T = Math.tan(PI / (2 * C)); let u = T;
    for (let k = 0; k < 40; k++) { const f = u - E * (u - Math.atan(u)) - T; const df = 1 - E * (1 - 1 / (1 + u * u)); u -= f / df; }
    return u;
  }
  function makeTyre(o) {
    return {
      muX: o.muX, muY: o.muY, Fz0: o.Fz0, lsens: o.lsens, kp: o.kp, tanAp: Math.tan(o.apDeg * D2R), apDeg: o.apDeg,
      Cx: o.Cx, Ex: o.Ex, Bnx: solveBn(o.Cx, o.Ex), Cy: o.Cy, Ey: o.Ey, Bny: solveBn(o.Cy, o.Ey),
      sigX: o.sigX, sigY: o.sigY, tdx: o.tdx, tdy: o.tdy, size: o.size || '',
    };
  }
  // combined-slip evaluation → writes TFx, TFy, TS (normalised combined slip)
  let TFx = 0, TFy = 0, TS = 0;
  function loadSens(tp, N) { // friction-coefficient load sensitivity (softer gain when unloaded)
    const dfz = (N - tp.Fz0) / tp.Fz0;
    return dfz > 0 ? Math.max(0.45, 1 - tp.lsens * dfz) : Math.min(1.1, 1 - 0.6 * tp.lsens * dfz);
  }
  function tyreEval(tp, N, grip, kappa, tanA) {
    if (N <= 0) { TFx = 0; TFy = 0; TS = 0; return; }
    const dfz = (N - tp.Fz0) / tp.Fz0;
    const ls = loadSens(tp, N);
    const pk = tp.kp * clamp(1 + 0.12 * dfz, 0.75, 1.4);
    const pa = tp.tanAp * clamp(1 + 0.10 * dfz, 0.75, 1.4);
    const sx = kappa / pk, sy = tanA / pa;
    const s = Math.sqrt(sx * sx + sy * sy); TS = s;
    if (s < 1e-9) { TFx = 0; TFy = 0; return; }
    const Dx = tp.muX * ls * grip * N, Dy = tp.muY * ls * grip * N;
    TFx = Dx * mf(tp.Bnx * s, tp.Cx, tp.Ex) * sx / s;
    TFy = Dy * mf(tp.Bny * s, tp.Cy, tp.Ey) * sy / s;
  }
  function tyreTempGrip(T) { // grip window ~85–110 °C
    if (T < 90) { const x = (90 - clamp(T, -20, 90)) / 65; return Math.max(0.8, 1 - 0.09 * x * x); }
    if (T > 108) { const x = (clamp(T, 108, 260) - 108) / 40; return Math.max(0.7, 1 - 0.25 * x * x); }
    return 1;
  }
  function curveAt(c, x) {
    if (x <= c[0][0]) return c[0][1] * clamp(x / c[0][0], 0, 1) ** 0.6;
    for (let i = 1; i < c.length; i++) if (x <= c[i][0]) { const a = c[i - 1], b = c[i]; return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]); }
    const l = c[c.length - 1]; return Math.max(0, l[1] * (1 - (x - l[0]) / 600));
  }

  // Drive-mode calibration (Selettore: WET / SPORT / RACE / CT OFF / ESC OFF). tc = slip-ratio target, beta = allowed side-slip (deg)
  const DRIVE_MODES = {
    'WET':     { shiftK: 0.55, tcOn: true, tc: 0.05, escOn: true, beta: 3.5, yawThr: 0.035, shift: 0.20, pedal: 1.45, torqueCap: 0.8, up: 8000, upLow: 2300, brakeDown: 5200, coastDown: 1400, diffP: 0.22, diffC: 0.12, launch: false, tv: 0.6, escK: 1.3 },
    'SPORT':   { shiftK: 0.8, tcOn: true, tc: 0.09, escOn: true, beta: 6.0, yawThr: 0.05, shift: 0.14, pedal: 1.2, torqueCap: 1, up: 9100, upLow: 3100, brakeDown: 6800, coastDown: 1600, diffP: 0.38, diffC: 0.2, launch: false, tv: 0.8, escK: 1.0 },
    'RACE':    { shiftK: 1.08, tcOn: true, tc: 0.13, escOn: true, beta: 10.0, yawThr: 0.08, shift: 0.09, pedal: 1.0, torqueCap: 1, up: 9350, upLow: 4400, brakeDown: 8300, coastDown: 2600, diffP: 0.5, diffC: 0.26, launch: true, tv: 1.0, escK: 0.8 },
    'CT OFF':  { shiftK: 1.08, tcOn: false, tc: 0.2, escOn: true, beta: 18.0, yawThr: 0.26, shift: 0.09, pedal: 1.0, torqueCap: 1, up: 9350, upLow: 4400, brakeDown: 8300, coastDown: 2600, diffP: 0.6, diffC: 0.3, launch: true, tv: 1.0, escK: 0.7 },
    'ESC OFF': { shiftK: 1.12, tcOn: false, tc: 0.2, escOn: false, beta: 90, yawThr: 9, shift: 0.09, pedal: 1.0, torqueCap: 1, up: 9350, upLow: 4400, brakeDown: 8300, coastDown: 2600, diffP: 0.65, diffC: 0.32, launch: true, tv: 1.0, escK: 0 },
  };
  // Hybrid-mode calibration (e-Selettore): deploy = fraction of motor torque available, battKw = discharge limit
  const HYBRID = {
  // battKw: a 2.3 kWh high-power pack is cell-limited to ≈100–120 kW discharge (~45–50C, typical of a 2.3 kWh-class motorsport-derived hybrid pack);
  // the 2 × 125 kW motors exceed it — their headroom is used for torque vectoring and 180 kW regen
    'eDRIVE':      { engine: false, deploy: 1.0, battKw: 100, coastKw: 22, sustain: 0, vmax: 135 },
    'HYBRID':      { engine: true, deploy: 0.55, battKw: 55, coastKw: 18, sustain: 0.45, vmax: 999 },
    'PERFORMANCE': { engine: true, deploy: 0.8, battKw: 80, coastKw: 22, sustain: 0.62, vmax: 999 },
    'QUALIFY':     { engine: true, deploy: 1.0, battKw: 105, coastKw: 6, sustain: 0, vmax: 999 },
  };

  function createVehicle(S0, opts) {
    const S = S0 || (typeof SPEC !== 'undefined' ? SPEC : {});
    opts = opts || {};
    const dims = S.dims || {};
    const L = num(dims.wheelbase, 2.68);
    const zF = num(dims.frontAxleZ, -L / 2), zR = num(dims.rearAxleZ, L / 2);
    const mass = num(S.mass, 1620);
    const cgY = num(S.cgHeight, 0.4);
    const cgZ = num(S.cgZ, zF + L * (1 - num(S.weightFront, 0.415)));
    const inert = S.inertia || {};
    const Ixx = num(inert.pitch, 2300), Iyy = num(inert.yaw, 2450), Izz = num(inert.roll, 560);
    const sus = S.suspension || {};
    const tires = S.tires || {};
    const tfS = tires.front || {}, trS = tires.rear || {};
    const eng = S.engine || {};
    const hyb = S.hybrid || {};
    const gbx = S.gearbox || {};
    const aer = S.aero || {};
    const tgt = S.targets || {};
    // mode lists follow SPEC.driveModes / SPEC.hybridModes (UI order), restricted to calibrated positions
    const modeList = (arr, table) => { const l = Array.isArray(arr) ? arr.filter((k) => table[k]) : []; return l.length ? l : Object.keys(table); };
    const DRIVE_MODE_LIST = modeList(S.driveModes, DRIVE_MODES), HYBRID_MODE_LIST = modeList(S.hybridModes, HYBRID);
    const wheelPos = S.wheelPos || [
      { x: -0.86, y: 0.35, z: zF }, { x: 0.86, y: 0.35, z: zF }, { x: -0.83, y: 0.37, z: zR }, { x: 0.83, y: 0.37, z: zR }];
    const trackF = Math.abs(wheelPos[1].x - wheelPos[0].x), trackR = Math.abs(wheelPos[3].x - wheelPos[2].x);
    const groundClear = num(dims.groundClearance, 0.1);
    const noseZ = num(dims.noseZ, -2.39), tailZ = num(dims.tailZ, 2.39), halfW = num(dims.halfWidth, 1.02);
    const vmaxKmh = num(tgt.topSpeedKmh, 350);

    // engine
    const curve = Array.isArray(eng.torqueCurve) && eng.torqueCurve.length > 2 ? eng.torqueCurve : [[1000, 420], [4000, 650], [7250, 725], [9000, 668], [9600, 560]];
    const Tmax = curve.reduce((m, p) => Math.max(m, p[1]), 0);
    const idleRpm = num(eng.idleRpm, 1000), limiterRpm = num(eng.limiterRpm, 9600), redlineRpm = num(eng.redlineRpm, 9500);
    const Ie = num(eng.inertia, 0.22);
    const fr = Array.isArray(eng.frictionNm) ? eng.frictionNm : [18, 0.0045];
    const ratios = Array.isArray(gbx.ratios) && gbx.ratios.length ? gbx.ratios : [4.35, 2.95, 2.18, 1.72, 1.42, 1.22, 1.08, 0.94];
    const NG = ratios.length;
    const finalDrive = num(gbx.final, 3.2), revRatio = num(gbx.reverse, 3.9), eta = num(gbx.efficiency, 0.92) * 0.955; // DCT × (bevel final drive ≈97 % · e-diff clutch-pack drag · CV joints & hub bearings) ≈ 0.88 overall
    const launchRpm = 4500; // DESIGN.md: LAUNCH holds 4,500 rpm
    const holdRpm = 4000;   // stationary rev limit with the car held on the brakes outside launch control (clutch open)
    const IgBox = 0.045; // DCT input shafts + gear sets, kg·m² on the clutch driven side
    // e-axle
    const motorKw = num(hyb.motorPowerKw, 125), motorNm = num(hyb.motorTorqueNm, 240), motorRatio = num(hyb.motorRatio, 11);
    const eCut = num(hyb.eAxleCutoffKmh, 240), battKwh = num(hyb.batteryKwh, 2.3), regenKw = num(hyb.regenMaxKw, 180);
    const rotorI = 0.011, motorEta = 0.91; // motor × inverter × reduction gear
    const wBaseM = motorKw * 1000 / motorNm, wTopM = Math.max(wBaseM * 1.5, (eCut / 3.6) / num(tfS.radius, 0.35) * motorRatio);
    // aero
    const modes = aer.modes || {};
    const AM = {
      LD: { cd: num(modes.LD && modes.LD.cd, 0.33), clA: num(modes.LD && modes.LD.clA, 1.55), wing: num(modes.LD && modes.LD.wingDeg, 0) },
      HD: { cd: num(modes.HD && modes.HD.cd, 0.42), clA: num(modes.HD && modes.HD.clA, 3.45), wing: num(modes.HD && modes.HD.wingDeg, 14) },
      AB: { cd: num(modes.AB && modes.AB.cd, 0.72), clA: num(modes.AB && modes.AB.clA, 3.8), wing: num(modes.AB && modes.AB.wingDeg, 58) },
    };
    const rho = num(aer.rho, 1.225), Afront = num(aer.frontalArea, 1.88), balF = num(aer.balanceFront, 0.4), crr0 = num(aer.rollingResistance, 0.012);

    // static corner loads from geometry (consistent with the CoG position)
    const F0f = mass * G * (zR - cgZ) / L / 2, F0r = mass * G * (cgZ - zF) / L / 2;
    const tyreF = makeTyre({ size: tfS.size, muX: 1.5, muY: 1.68, Fz0: F0f, lsens: 0.27, kp: 0.095, apDeg: 7.4, Cx: 1.5, Ex: 0.05, Cy: 1.42, Ey: 0.12, sigX: 0.13, sigY: 0.42, tdx: 0.024, tdy: 0.035 });
    const tyreR = makeTyre({ size: trS.size, muX: 1.52, muY: 1.62, Fz0: F0r, lsens: 0.25, kp: 0.105, apDeg: 6.6, Cx: 1.5, Ex: 0.05, Cy: 1.42, Ey: 0.12, sigX: 0.14, sigY: 0.45, tdx: 0.024, tdy: 0.035 });

    const W = [];
    for (let i = 0; i < 4; i++) {
      const wp = wheelPos[i], front = i < 2, ts = front ? tfS : trS;
      W.push({
        i, front, side: wp.x < 0 ? -1 : 1, partner: i ^ 1,
        bx: wp.x, by: wp.y, bz: wp.z, rx: wp.x, ry: wp.y - cgY, rz: wp.z - cgZ,
        R: num(ts.radius, front ? 0.35 : 0.37), Iw: num(ts.inertia, front ? 1.25 : 1.65),
        ks: front ? num(sus.springF, 118000) : num(sus.springR, 138000),
        kt: front ? 300000 : 330000,
        cb: front ? num(sus.damperBumpF, 7200) : num(sus.damperBumpR, 8200),
        cr: front ? num(sus.damperReboundF, 9800) : num(sus.damperReboundR, 11200),
        karb: front ? num(sus.arbF, 42000) : num(sus.arbR, 30000),
        F0: front ? F0f : F0r, travel: num(sus.travel, 0.055),
        tp: front ? tyreF : tyreR, brakeMax: front ? 5200 : 3800, discC: front ? 5600 : 4600,
        treadA: front ? num(tfS.width, 0.275) * num(tfS.radius, 0.35) / (num(trS.width, 0.345) * num(trS.radius, 0.37)) : 1, // tread area vs the rear tyre (cooling)
        rc: front ? 0.025 : 0.12, anti: front ? 0.22 : 0.32, halfTrack: Math.abs(wp.x),
        // dynamic state
        omega: 0, spin: 0, spinPrev: 0, cs: 0, csPrev: 0, csRate: 0, ux: 0, uy: 0, N: 0, Ft: 0,
        Fx: 0, Fy: 0, Fbx: 0, Fbz: 0, grounded: false, surface: 'asphalt', grip: 1, crr: crr0,
        px: 0, py: 0, pz: 0, nx: 0, ny: 1, nz: 0, fx: 0, fy: 0, fz: -1, rgx: 1, rgy: 0, rgz: 0,
        vx: 0, vy: 0, kappa: 0, alpha: 0, sN: 0, steer: 0, tyreT: 70, brakeT: 60, absF: 1, tcF: 1,
        brakeCmd: 0, brakeApplied: 0, motorT: 0, Ieff: 1, dFdw: 0, skid: 0, slidePow: 0, lastLam: 0,
        absOn: false, absOnT: 0, tcOn: false, tcOnT: 0, brakeB: 60,
      });
    }

    // body probe points (car-local) — floor (bottoming / scrape) and upper body (rollover)
    const floorPts = [
      [-0.78, groundClear + 0.02, noseZ + 0.22], [0.78, groundClear + 0.02, noseZ + 0.22],
      [-0.9, groundClear, -0.75], [0.9, groundClear, -0.75], [-0.92, groundClear, 0.55], [0.92, groundClear, 0.55],
      [-0.72, groundClear + 0.07, tailZ - 0.28], [0.72, groundClear + 0.07, tailZ - 0.28], [0, groundClear, -0.1],
    ];
    const bodyPts = [
      [0, 1.1, 0.1], [-0.62, 0.98, -0.45], [0.62, 0.98, -0.45], [-0.62, 0.96, 0.75], [0.62, 0.96, 0.75],
      [-halfW + 0.02, 0.55, -1.5], [halfW - 0.02, 0.55, -1.5], [-halfW + 0.02, 0.6, 1.4], [halfW - 0.02, 0.6, 1.4],
      [0, 0.32, noseZ + 0.05], [0, 0.6, tailZ - 0.05],
    ];
    const wallR = 0.12, WALL_CRUSH = 0.4; // share of the along-barrier speed a full-severity hit (≥ 28 m/s into the rail) bleeds
    const wallPts = [
      [-0.9, 0.42, noseZ + 0.2], [0.9, 0.42, noseZ + 0.2], [0, 0.4, noseZ + wallR], [-halfW + wallR, 0.5, -1.0], [halfW - wallR, 0.5, -1.0],
      [-halfW + wallR, 0.5, 0.9], [halfW - wallR, 0.5, 0.9], [-0.92, 0.55, tailZ - 0.2], [0.92, 0.55, tailZ - 0.2], [0, 0.55, tailZ - wallR],
      // roof rails and sills: a rolled body meets the barrier with these instead of climbing over a 1 m rail
      [-0.85, 0.95, -0.9], [0.85, 0.95, -0.9], [-0.85, 0.95, 0.9], [0.85, 0.95, 0.9], [-0.95, 0.18, 0], [0.95, 0.18, 0],
    ];

    // ── chassis state (CoG) ──
    let px = 0, py = 0, pz = 0, vx = 0, vy = 0, vz = 0, qx = 0, qy = 0, qz = 0, qw = 1, wbx = 0, wby = 0, wbz = 0;
    const M = new Float64Array(9);
    // accumulated force/torque (world) for the current sub-step
    let FX = 0, FY = 0, FZ = 0, TX = 0, TY = 0, TZ = 0;
    // powertrain / control state
    let we = idleRpm * RPM2RAD, engineOn = true, cranking = 0, idleFlare = 0, idleI = 0.05, thLag = 0, limCut = false, limT = 0, stallT = 0, stallHold = 0;
    let paddleQ = 0, gear = 1, shifting = false, shiftT = 0, shiftDur = 0.09, shiftDir = 0, shiftCool = 0, shiftEvt = 0, shiftDenied = false, shiftTq = 0;
    let clutchMode = 'open', Tcap = 0, TclutchOut = 0, clutchKickT = 0, clutchFill = 0;
    let transmission = 'auto', driveMode = 'SPORT', hybridMode = 'HYBRID', aeroMode = 'auto';
    let DM = DRIVE_MODES[driveMode], HYB = HYBRID[hybridMode];
    let tcF = 1, escCut = 1, tcActive = false, absActive = false, escActive = false, escT = 0, tcT = 0, absT = 0;
    let betaPrev = 0, betaDot = 0, steerPrev = 0, steerRate = 0; // ESC slide / steering-rate estimators
    let launchState = 'off', launchT = 0, launchMu = 1.35, launchTcap = 0;
    let tracStart = false, revStart = false, slipW = 0, tracFb = 1; // traction-limited slip start without launch control
    let revTimer = 0, fwdTimer = 0, electricReverse = false, revAuto = false; // revAuto: R chosen by the brake-hold timer
    let soc = 0.85, motorPowerKw = 0, eAxleOn = true, battPowerKw = 0;
    let wing = 0, aeroTarget = 'LD', aeroState = 'LD', aeroStateT = 9, abRelease = 0, ldPush = 0, cruiseT = 0, brakeOnT = 0, aeroCd = AM.LD.cd, aeroClA = AM.LD.clA, aeroBal = balF, DFf = 0, DFr = 0, DRAG = 0;
    let wFrom = 0, wTo = 0, wP = 1, wDur = 0.35, wOver = 0, flapHist = 0, flapLag = 0; // wing / vane actuators
    let steerF = 0, thF = 0, brF = 0, hbF = 0, brakeP = 0, regenScale = 1;
    let thDrive = 0, brDrive = 0, holdActive = false, speedLimited = false;
    let Te = 0, TeCmd = 0, rpmOut = 0, overrun = 0, scrape = 0, scrapeX = 0, scrapeY = 0, scrapeZ = 0, wallHit = 0;
    let aFx = 0, aFy = 0, aFz = 0, pvx = 0, pvy = 0, pvz = 0;
    let acc = 0, simTime = 0, odometer = 0, airborneT = 0, flippedT = 0, recoveries = 0;
    let steerAngleF = 0, rearSteer = 0;
    // interpolation (car-local origin)
    let o0x = 0, o0y = 0, o0z = 0, q0x = 0, q0y = 0, q0z = 0, q0w = 1, o1x = 0, o1y = 0, o1z = 0;
    let snap = null, snapT = 0;
    let input = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
    let world = null;
    const defaultWorld = { ground: (x, y, z) => ({ y: 0, nx: 0, ny: 1, nz: 0, grip: 1, surface: 'asphalt' }) };

    // ── public state (mutated in place) ──
    const state = {
      position: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, velocity: { x: 0, y: 0, z: 0 }, angularVelocity: { x: 0, y: 0, z: 0 },
      speed: 0, speedKmh: 0, localVelocity: { x: 0, y: 0, z: 0 }, heading: 0, yawRate: 0, pitch: 0, roll: 0, sideslipDeg: 0,
      gLat: 0, gLong: 0, gVert: 0,
      rpm: idleRpm, gear: 1, gearLabel: '1', shifting: false, shiftEvent: 0, shiftDenied: false, limiter: false,
      throttle: 0, brake: 0, steer: 0, steerAngleDeg: 0, rearSteerDeg: 0, handbrake: 0,
      engineTorque: 0, enginePowerKw: 0, motorPowerKw: 0, battery: soc, hybridMode, driveMode, transmission, engineRunning: true,
      clutch: 0, clutchTorque: 0, overrun: 0, eAxleEngaged: true, driveForceF: 0, driveForceR: 0,
      tcActive: false, absActive: false, escActive: false, launchActive: false, launchState: 'off', autoHold: false, speedLimited: false,
      aero: { mode: 'LD', target: 'LD', setting: 'auto', wingDeg: 0, deploy: 0, flap: 0, downforceF: 0, downforceR: 0, drag: 0, cd: AM.LD.cd, clA: AM.LD.clA, balance: balF },
      wheels: W.map(() => ({ steerAngle: 0, spinAngle: 0, omega: 0, compression: 0, suspensionOffset: 0, load: 0, slipRatio: 0, slipAngle: 0,
        grounded: false, surface: 'asphalt', brakeTemp: 60, brakeCore: 60, tireTemp: 70, skid: 0, contact: { x: 0, y: 0, z: 0 }, fx: 0, fy: 0, tyreDeflection: 0, brakeTorque: 0 })),
      scrape: 0, scrapePoint: { x: 0, y: 0, z: 0 }, wallHit: 0, airborne: false, flipped: false,
      odometer: 0, time: 0, recoveries: 0, perf: { stepMs: 0, substeps: 0 },
    };

    // ── math helpers on the chassis ──
    function updM() {
      const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
      const xx = qx * x2, xy = qx * y2, xz = qx * z2, yy = qy * y2, yz = qy * z2, zz = qz * z2, wx = qw * x2, wy = qw * y2, wz = qw * z2;
      M[0] = 1 - (yy + zz); M[1] = xy - wz; M[2] = xz + wy;
      M[3] = xy + wz; M[4] = 1 - (xx + zz); M[5] = yz - wx;
      M[6] = xz - wy; M[7] = yz + wx; M[8] = 1 - (xx + yy);
    }
    function addForceAt(fx, fy, fz, ax, ay, az) { // world force at world point
      FX += fx; FY += fy; FZ += fz;
      const rx = ax - px, ry = ay - py, rz = az - pz;
      TX += ry * fz - rz * fy; TY += rz * fx - rx * fz; TZ += rx * fy - ry * fx;
    }
    // apply an instantaneous impulse at a world point (velocity-level)
    function impulseAt(ax, ay, az, jx, jy, jz) {
      vx += jx / mass; vy += jy / mass; vz += jz / mass;
      const rx = ax - px, ry = ay - py, rz = az - pz;
      const tx = ry * jz - rz * jy, ty = rz * jx - rx * jz, tz = rx * jy - ry * jx;
      const bx = M[0] * tx + M[3] * ty + M[6] * tz, by = M[1] * tx + M[4] * ty + M[7] * tz, bz = M[2] * tx + M[5] * ty + M[8] * tz;
      wbx += bx / Ixx; wby += by / Iyy; wbz += bz / Izz;
    }
    // barrier impulse (jx, jz horizontal, world) at body point (bx, 0, bz) from the CoG: full linear effect, but the angular
    // impulse acts about the body up-axis only (yaw) — and the matching effective inverse mass along horizontal n
    function wallImpulse(bx, bz, jx, jz) {
      vx += jx / mass; vz += jz / mass;
      wby += (bz * (M[0] * jx + M[6] * jz) - bx * (M[2] * jx + M[8] * jz)) / Iyy;
    }
    function wallInvMass(bx, bz, nx, nz) { const c = bz * (M[0] * nx + M[6] * nz) - bx * (M[2] * nx + M[8] * nz); return 1 / mass + c * c / Iyy; }
    function pointVel(ax, ay, az, out) {
      const wx = M[0] * wbx + M[1] * wby + M[2] * wbz, wy = M[3] * wbx + M[4] * wby + M[5] * wbz, wz = M[6] * wbx + M[7] * wby + M[8] * wbz;
      const rx = ax - px, ry = ay - py, rz = az - pz;
      out[0] = vx + wy * rz - wz * ry; out[1] = vy + wz * rx - wx * rz; out[2] = vz + wx * ry - wy * rx;
    }
    const PV = [0, 0, 0];
    const GQ = { y: 0, nx: 0, ny: 1, nz: 0, grip: 1, surface: 'asphalt', ok: false };
    function groundAt(x, y, z) {
      let g = null;
      try { g = world.ground(x, y, z); } catch (e) { g = null; }
      if (!g || !Number.isFinite(g.y)) { GQ.ok = false; return GQ; }
      let nx = num(g.nx, 0), ny = num(g.ny, 1), nz = num(g.nz, 0);
      const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1; nx /= nl; ny /= nl; nz /= nl;
      if (ny < 0.05) { nx = 0; ny = 1; nz = 0; }
      GQ.y = g.y; GQ.nx = nx; GQ.ny = ny; GQ.nz = nz; GQ.grip = num(g.grip, 1); GQ.surface = g.surface || 'asphalt'; GQ.ok = true;
      return GQ;
    }
    const SURF_CRR = { asphalt: 1, kerb: 1.4, concrete: 1.1, grass: 5, gravel: 22 };

    const ratioOf = (g) => (g > 0 ? ratios[Math.min(g, NG) - 1] * finalDrive : g < 0 ? -revRatio * finalDrive : 0);
    const engineFric = (rpm, th) => (fr[0] + fr[1] * rpm) * (1 + 1.0 * (1 - th)) + (rpm < 400 ? 25 : 0); // + closed-throttle pumping
    function maxSteerDeg(vk) { // speed-sensitive rack (≈32° standstill → 5° at 300 km/h)
      const k = (1 - Math.exp(-Math.max(0, vk) / 90)) / (1 - Math.exp(-300 / 90));
      return Math.max(5, 32 - 27 * Math.min(1, k));
    }
    function upRpm(th) { const t = clamp((th - 0.12) / 0.78, 0, 1); return lerp(DM.upLow, DM.up, Math.pow(t, 1.15)); }
    const easeIO = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2); // easeInOutCubic
    function setAero(st) { // commanded aero state change → start an eased wing transition
      if (st === aeroState || !AM[st]) return;
      const prev = aeroState; aeroState = st; aeroStateT = 0;
      wFrom = wing; wTo = AM[st].wing; wP = 0; wOver = 0;
      let dur = st === 'AB' ? 0.25 : st === 'HD' ? 0.35 : 0.5;
      if (st === 'AB') wOver = 0.03;
      const full = Math.abs(AM[st].wing - AM[prev].wing) || 1, dist = Math.abs(wTo - wFrom);
      wDur = Math.max(0.12, dur * Math.min(1, dist / full));
      if (dist < 0.01) wP = 1;
    }
    function downRpm(th) { return lerp(DM.coastDown, 0.6 * DM.up, Math.pow(clamp(th, 0, 1), 1.4)); } // part-throttle downshift line

    function startShift(dir, target) {
      const ng = target !== undefined ? target : gear + dir;
      if (ng === gear) return;
      shiftTq = Math.max(0.3 * Tmax, Te);
      gear = ng; shifting = gear !== 0 && engineOn; shiftDur = DM.shift; shiftT = shiftDur; shiftDir = dir;
      shiftCool = shiftDur + (transmission === 'auto' ? 0.28 : 0.05);
      shiftEvt = dir > 0 ? 1 : -1;
    }

    // rear-axle traction as clutch-input torque (launch control, traction-limited slip starts): rear loads from the
    // ride-height sensors × an adaptive µ learnt from wheel slip (integral); tracFb = slip feedback (proportional)
    function rearTraction(h, Gr, kT) {
      let kR = 0; for (let i = 2; i < 4; i++) kR = Math.max(kR, (W[i].omega * W[i].R - W[i].vx) / Math.max(Math.abs(W[i].vx), 3));
      launchMu = clamp(launchMu + h * (kR > kT ? -6 * (kR - kT) / kT : 0.3), 0.5, 1.7);
      tracFb = clamp(1 - 2.5 * (kR - kT) / kT, 0.35, 1);
      const gripR = (W[2].grip + W[3].grip) * 0.5;
      return (W[2].N + W[3].N) * launchMu * gripR * W[2].R / (Math.abs(Gr) * eta);
    }
    function paddleDown() {
      const rpmLow = Math.abs((W[2].omega + W[3].omega) * 0.5 * ratioOf(gear - 1)) * RAD2RPM;
      if (rpmLow < limiterRpm - 250) { startShift(-1); return true; }
      shiftDenied = true; paddleQ = 0; return false; // over-rev protection (the car beeps and refuses)
    }
    function selectGearForSpeed() { // used after engine start / eDRIVE exit
      const wc = (W[2].omega + W[3].omega) * 0.5;
      let best = 1;
      for (let g = 1; g <= NG; g++) { const r = Math.abs(wc * ratioOf(g)) * RAD2RPM; if (r > 2600) best = g; }
      gear = Math.max(1, best);
    }

    // ═════════════════════════════════════ SUB-STEP ═════════════════════════════════════
    function substep(h) {
      updM();
      const exx = M[0], exy = M[3], exz = M[6], eyx = M[1], eyy = M[4], eyz = M[7], ezx = M[2], ezy = M[5], ezz = M[8];
      const wwx = M[0] * wbx + M[1] * wby + M[2] * wbz, wwy = M[3] * wbx + M[4] * wby + M[5] * wbz, wwz = M[6] * wbx + M[7] * wby + M[8] * wbz;
      FX = 0; FY = -mass * G; FZ = 0; TX = 0; TY = 0; TZ = 0;
      // body-frame CoG velocity
      const lvx = exx * vx + exy * vy + exz * vz, lvz = ezx * vx + ezy * vy + ezz * vz;
      const vFwd = -lvz, speed = Math.sqrt(vx * vx + vy * vy + vz * vz), vKmh = speed * 3.6;

      // ── driver input filtering (pedal & rack rates) ──
      const tIn = clamp(num(input.throttle, 0), 0, 1), bIn = clamp(num(input.brake, 0), 0, 1), sIn = clamp(num(input.steer, 0), -1, 1), hIn = clamp(num(input.handbrake, 0), 0, 1);
      thF = toward(thF, tIn, h * (tIn > thF ? 16 : 20));
      brF = toward(brF, bIn, h * (bIn > brF ? 12 : 16));
      hbF = toward(hbF, hIn, h * 10);
      const sRate = lerp(3.4, 1.5, clamp(vKmh / 220, 0, 1)) * (Math.abs(sIn) < Math.abs(steerF) ? 1.4 : 1);
      steerF = toward(steerF, sIn, h * sRate);

      // ── reverse (game-style) & pedal roles ──
      const stopped = speed < 0.4;
      if (gear >= 0 && stopped && bIn > 0.3 && tIn < 0.05 && launchState === 'off') { revTimer += h; if (revTimer > 0.45) { gear = -1; shiftEvt = -1; revTimer = 0; shifting = false; electricReverse = soc > 0.04 || !engineOn; revAuto = true; } } else revTimer = 0;
      if (gear === -1 && stopped && tIn > 0.3 && bIn < 0.05) { fwdTimer += h; if (fwdTimer > 0.15) { gear = 1; shiftEvt = 1; fwdTimer = 0; } } else fwdTimer = 0;
      // brake-first launch: an R that the brake-hold timer chose is undone when full throttle joins the held brake (the
      // launch-control gesture; in R the throttle pedal brakes, so the car is brought to rest first) → 1st, and the launch arms below
      if (gear === -1 && revAuto && stopped && DM.launch && engineOn && tIn > 0.85 && bIn > 0.5) { gear = 1; shiftEvt = 1; electricReverse = false; }
      if (gear !== -1) revAuto = false;
      if (gear === -1) { thDrive = brF; brDrive = thF; } else { thDrive = thF; brDrive = brF; }

      // ── launch control state machine ──
      if (launchState === 'off') {
        if (DM.launch && engineOn && stopped && gear >= 0 && (input.launch || (bIn > 0.5 && tIn > 0.85))) { launchState = 'armed'; if (gear === 0) gear = 1; }
      } else if (launchState === 'armed') {
        if (tIn < 0.5 || !engineOn || !DM.launch || gear < 1) launchState = 'off';
        else if (bIn < 0.15) { launchState = 'go'; launchT = 0; launchMu = 1.35; launchTcap = 0; }
      } else if (launchState === 'go') {
        launchT += h;
        if (tIn < 0.6 || vKmh > 105 || launchT > 6 || gear > 3) launchState = 'off';
      }

      // ── steering: speed-sensitive rack, Ackermann, rear-wheel steer ──
      const dMax = maxSteerDeg(vKmh) * D2R;
      const delta = -steerF * dMax; // + = left
      steerAngleF = delta;
      const ad = Math.abs(delta);
      let dIn = ad, dOut = ad;
      if (ad > 1e-4) {
        const Rt = L / Math.tan(ad);
        dIn = lerp(ad, Math.atan(L / Math.max(0.5, Rt - trackF / 2)), 0.6);
        dOut = lerp(ad, Math.atan(L / (Rt + trackF / 2)), 0.6);
      }
      if (delta >= 0) { W[0].steer = dIn; W[1].steer = dOut; } else { W[0].steer = -dOut; W[1].steer = -dIn; }
      const rsRatio = vKmh < 60 ? -0.12 * (1 - vKmh / 60) : 0.1 * clamp((vKmh - 60) / 90, 0, 1);
      const rsMax = num(sus.rearSteerMaxDeg, 2.5) * D2R;
      rearSteer = toward(rearSteer, clamp(delta * rsRatio, -rsMax, rsMax), h * 25 * D2R);
      W[2].steer = rearSteer; W[3].steer = rearSteer;

      // ── wheels: ground contact, suspension, tyre kinematics ──
      let nGround = 0, sumCy = 0;
      const upright = eyy >= 0.6; // rolled or pitched past ≈53°: the tyres no longer meet the road (the body probes take over)
      const crrSpeed = 1 + (vKmh / 200) * (vKmh / 200); // tyre rolling loss rises with speed (standing-wave / hysteresis)
      for (let i = 0; i < 4; i++) {
        const w = W[i];
        const rwx = M[0] * w.rx + M[1] * w.ry + M[2] * w.rz, rwy = M[3] * w.rx + M[4] * w.ry + M[5] * w.rz, rwz = M[6] * w.rx + M[7] * w.ry + M[8] * w.rz;
        const Hx = px + rwx, Hy = py + rwy, Hz = pz + rwz;
        const gq = groundAt(Hx - eyx * w.R, Hy, Hz - eyz * w.R);
        let pen = -1, nd = 0;
        if (gq.ok) {
          const h0 = gq.nx * (Hx - (Hx - eyx * w.R)) + gq.ny * (Hy - gq.y) + gq.nz * (Hz - (Hz - eyz * w.R));
          nd = gq.nx * eyx + gq.ny * eyy + gq.nz * eyz;
          if (nd > 0.25 && upright) pen = (w.R - h0) / nd;
          w.nx = gq.nx; w.ny = gq.ny; w.nz = gq.nz; w.grip = gq.grip; w.surface = gq.surface; w.crr = crr0 * (SURF_CRR[gq.surface] || 1) * crrSpeed;
        }
        w.csPrev = w.cs;
        const dAbs = nd > 0.25 && upright ? w.F0 / w.kt + pen - w.cs : -1;
        let Ft = 0;
        if (dAbs > 0) {
          const o = W[w.partner];
          const arb = w.karb * (w.cs - o.cs);
          const spr = w.F0 + w.ks * w.cs, sprF = spr > 0 ? spr : 0, kS = spr > 0 ? w.ks : 0;
          let bs = 0, kbs = 0;
          const ov = w.cs - w.travel; if (ov > 0) { bs = 2.6e5 * ov + 6e7 * ov * ov; kbs = 2.6e5 + 1.2e8 * ov; }
          const un = -w.travel - w.cs; if (un > 0) { bs -= 2.6e5 * un + 6e7 * un * un; kbs += 2.6e5 + 1.2e8 * un; }
          const f = w.kt * dAbs - sprF - arb - bs;
          const c = f > 0 ? w.cb : w.cr;
          const dcs = h * f / (c + h * (w.kt + kS + w.karb + kbs));
          w.cs += dcs;
          Ft = w.kt * (w.F0 / w.kt + pen - w.cs); if (Ft < 0) Ft = 0;
        } else {
          w.cs += (-w.travel * 0.85 - w.cs) * Math.min(1, h / 0.05);
        }
        w.csRate = (w.cs - w.csPrev) / h;
        // jacking (roll centre, anti-dive / anti-squat) from last sub-step's tyre forces (body frame)
        let jack = 0;
        if (Ft > 0) {
          jack = w.Fbx * (-w.side) * w.rc / w.halfTrack + (w.front ? 1 : -1) * w.Fbz * w.anti * cgY / L;
          jack = clamp(jack, -0.6 * Ft, 0.6 * Ft);
        }
        const N = Ft > 0 ? Math.max(0, Ft + jack) : 0;
        w.Ft = Ft; w.N = N; w.grounded = N > 0;
        // contact point: wheel centre projected to the ground plane
        const Cx = Hx + eyx * w.cs, Cy = Hy + eyy * w.cs, Cz = Hz + eyz * w.cs;
        if (gq.ok) {
          const dpl = gq.nx * (Cx - (Hx - eyx * w.R)) + gq.ny * (Cy - gq.y) + gq.nz * (Cz - (Hz - eyz * w.R));
          w.px = Cx - gq.nx * dpl; w.py = Cy - gq.ny * dpl; w.pz = Cz - gq.nz * dpl;
        } else { w.px = Cx - eyx * w.R; w.py = Cy - eyy * w.R; w.pz = Cz - eyz * w.R; }
        // wheel heading in the ground plane
        const sd = Math.sin(w.steer), cd = Math.cos(w.steer);
        let fx = -sd * M[0] - cd * M[2], fy = -sd * M[3] - cd * M[5], fz = -sd * M[6] - cd * M[8];
        const fn = fx * w.nx + fy * w.ny + fz * w.nz; fx -= w.nx * fn; fy -= w.ny * fn; fz -= w.nz * fn;
        const fl = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1; fx /= fl; fy /= fl; fz /= fl;
        w.fx = fx; w.fy = fy; w.fz = fz;
        w.rgx = fy * w.nz - fz * w.ny; w.rgy = fz * w.nx - fx * w.nz; w.rgz = fx * w.ny - fy * w.nx; // right = f × n
        pointVel(w.px, w.py, w.pz, PV);
        w.vx = PV[0] * fx + PV[1] * fy + PV[2] * fz;
        w.vy = PV[0] * w.rgx + PV[1] * w.rgy + PV[2] * w.rgz;
        if (w.grounded) { nGround++; sumCy += w.py; }
      }
      airborneT = nGround === 0 ? airborneT + h : 0;
      flippedT = eyy < 0.5 ? flippedT + h : Math.max(0, flippedT - 2 * h);

      // ── aerodynamics (active LD / HD / AB) ──
      {
        // auto logic (DESIGN.md §5), with hysteresis; every state holds ≥ 0.8 s except AB
        const lat = Math.abs(aFx * exx + aFy * exy + aFz * exz) / G;
        aeroStateT += h;
        brakeOnT = brDrive > 0.1 ? brakeOnT + h : 0;
        // brake → HD only once the pedal has settled (80 ms) above 150 km/h, so a stab straight to AB is one clean move
        const bOn = brakeOnT > (vKmh > 150 ? 0.08 : 0), noBrake = brDrive <= 0.02;
        // AB: brake > 0.6 above 150 km/h; exits to HD 0.4 s after the brake drops below 0.2 (or below 80 km/h)
        if (aeroState === 'AB') {
          abRelease = brDrive < 0.2 ? abRelease + h : 0;
          if (abRelease >= 0.4 || vKmh < 80) setAero('HD');
        } else if (aeroMode !== 'LD' && brDrive > 0.6 && vKmh > 150) { setAero('AB'); abRelease = 0; }
        if (aeroState !== 'AB') {
          if (aeroMode === 'HD') { if (aeroState !== 'HD') setAero('HD'); }
          else if (aeroMode === 'LD') { if (aeroState !== 'LD') setAero('LD'); }
          else {
            const cornering = lat > 0.3 || Math.abs(steerF) > 0.15;
            const wantHD = vKmh >= 80 && (lat > 0.5 || bOn || (vKmh < 150 && cornering));
            ldPush = lat < 0.3 && noBrake && thDrive > 0.5 ? ldPush + h : 0;        // committed straight-line acceleration
            cruiseT = lat < 0.3 && noBrake && !cornering ? cruiseT + h : 0;           // steady cruise → low drag
            const wantLD = vKmh < (aeroState === 'HD' ? 75 : 80) || ldPush > 0.8 || cruiseT > 2.5;
            if (aeroStateT >= 0.8) {
              if (aeroState === 'LD' && wantHD) setAero('HD');
              else if (aeroState === 'HD' && wantLD && !wantHD) setAero('LD');
            }
          }
        }
        aeroTarget = aeroState;
        // wing actuator: eased transitions (LD→HD 0.35 s easeInOutCubic; →AB 0.25 s with a 3 % overshoot settle)
        if (wP < 1) {
          wP = Math.min(1, wP + h / wDur);
          let e;
          if (wOver > 0) { const p1 = Math.min(1, wP / 0.72); e = easeIO(p1) * (1 + wOver); if (wP > 0.72) e = (1 + wOver) - wOver * sstep(0.72, 1, wP); }
          else e = easeIO(wP);
          wing = wFrom + (wTo - wFrom) * e;
        }
        // front vanes (Bocca) follow the wing with a 0.1 s lag
        flapHist = toward(flapHist, aeroState === 'LD' ? 0 : 1, h / 0.35);
        flapLag += (flapHist - flapLag) * Math.min(1, h / 0.1);
        let cdv, cla, bal;
        if (wing <= AM.HD.wing) { const t = AM.HD.wing > 0 ? wing / AM.HD.wing : 1; cdv = lerp(AM.LD.cd, AM.HD.cd, t); cla = lerp(AM.LD.clA, AM.HD.clA, t); bal = lerp(balF + 0.03, balF, t); }
        else { const t = (wing - AM.HD.wing) / (AM.AB.wing - AM.HD.wing); cdv = lerp(AM.HD.cd, AM.AB.cd, t); cla = lerp(AM.HD.clA, AM.AB.clA, t); bal = lerp(balF, balF - 0.08, t); }
        aeroCd = cdv; aeroClA = cla; aeroBal = bal;
        const q = 0.5 * rho * vFwd * vFwd * (vFwd > 0 ? 1 : 0.3);
        const groundFx = airborneT > 0.15 ? 0.35 : 1; // floor loses its ground effect when airborne
        // pitch sensitivity of the floor / wing: rake relative to the road from the ride heights (front − rear suspension
        // compression over the wheelbase, nose-down +), so a gradient is not read as pitch. The reference is the design
        // attitude: static ride height plus the squat the car's own downforce puts on its springs (the aero platform is
        // tuned for the attitude it runs at). With fewer than three wheels on the ground, the body's pitch in the world.
        const DF0 = q * cla * groundFx;
        const rake = nGround >= 3 ? ((W[0].cs + W[1].cs) - (W[2].cs + W[3].cs) - DF0 * (bal / W[0].ks - (1 - bal) / W[2].ks)) * 0.5 / L : Math.asin(clamp(ezy, -1, 1));
        const pitchFx = clamp(1 - Math.abs(rake) * 3, 0.2, 1);
        const DF = DF0 * pitchFx;
        DFf = DF * bal; DFr = DF * (1 - bal);
        // downforce along −Y_body at the axles
        const af = [0, 0.35 - cgY, zF - cgZ], ar = [0, 0.35 - cgY, zR - cgZ];
        const fAx = px + M[1] * af[1] + M[2] * af[2], fAy = py + M[4] * af[1] + M[5] * af[2], fAz = pz + M[7] * af[1] + M[8] * af[2];
        const rAx = px + M[1] * ar[1] + M[2] * ar[2], rAy = py + M[4] * ar[1] + M[5] * ar[2], rAz = pz + M[7] * ar[1] + M[8] * ar[2];
        addForceAt(-eyx * DFf, -eyy * DFf, -eyz * DFf, fAx, fAy, fAz);
        addForceAt(-eyx * DFr, -eyy * DFr, -eyz * DFr, rAx, rAy, rAz);
        // drag at the centre of pressure, opposing the air-relative velocity
        DRAG = 0.5 * rho * speed * speed * cdv * Afront;
        if (speed > 0.05) {
          const cpY = 0.47 - cgY, cpZ = 0.15 - cgZ;
          const cx = px + M[1] * cpY + M[2] * cpZ, cy = py + M[4] * cpY + M[5] * cpZ, cz = pz + M[7] * cpY + M[8] * cpZ;
          const k = -DRAG / speed; addForceAt(vx * k, vy * k, vz * k, cx, cy, cz);
        }
        // a little aerodynamic rotational damping
        TX -= wwx * 40; TY -= wwy * 60; TZ -= wwz * 40;
      }

      // ── tyre forces (from relaxed deflection + low-speed damping), with dFx/dω for the implicit wheel ──
      for (let i = 0; i < 4; i++) {
        const w = W[i];
        const tp = w.tp;
        const vsx = w.omega * w.R - w.vx, vsy = -w.vy;
        const vc = Math.abs(w.vx) + 0.5 * Math.abs(w.vy);
        // low-speed damping weight; up to 7× with the patch and the wheel at rest (locked / stopped: the rubber's hysteresis
        // bleeds the elastic deflection instead of letting it spring the car back and forth)
        const lw = (1 - sstep(1.0, 4.5, vc)) * (1 + 6 * (1 - clamp(Math.max(Math.abs(w.omega * w.R), Math.hypot(w.vx, w.vy)) / 0.5, 0, 1)));
        const grip = w.grip * tyreTempGrip(w.tyreT);
        w.kappa = vsx / Math.max(Math.abs(w.vx), 1.0);
        w.alpha = Math.atan2(w.vy, Math.max(Math.abs(w.vx), 0.5));
        if (!w.grounded) { w.Fx = 0; w.Fy = 0; w.dFdw = 0; w.sN = 0; continue; }
        const k0 = (w.ux + tp.tdx * lw * vsx) / tp.sigX;
        const t0 = (w.uy + tp.tdy * lw * vsy) / tp.sigY;
        tyreEval(tp, w.N, grip, k0, t0);
        w.Fx = TFx; w.Fy = TFy; w.sN = TS;
        if (lw > 0) {
          const dw = 0.5;
          tyreEval(tp, w.N, grip, k0 + tp.tdx * lw * w.R * dw / tp.sigX, t0);
          w.dFdw = Math.max(0, (TFx - w.Fx) / dw);
        } else w.dFdw = 0;
      }

      // ── engine & hybrid controls ──
      const wc = (W[2].omega + W[3].omega) * 0.5;
      const Gr = ratioOf(gear);
      const wg = Gr * wc; // gearbox input shaft speed (clutch driven side)
      let rpm = we * RAD2RPM;
      // speed governors
      const vLim = gear === -1 ? 25 : (HYB.engine ? vmaxKmh : Math.min(vmaxKmh, HYB.vmax));
      const spdF = clamp((vLim + 0.9 - vKmh) / 1.1, 0, 1); // electronic speed limiter (Vmax 350, eDRIVE 135, R 25)
      speedLimited = spdF < 0.999 && thDrive > 0.1;
      const pedalMap = Math.pow(thDrive, DM.pedal) * DM.torqueCap;
      const brakeHoldNoLaunch = brDrive > 0.3 && stopped && launchState === 'off'; // held on the brakes, clutch open
      // engine on/off & starter
      // stall guard: below ~350 rpm the V12 cannot make idle torque (curveAt → 0), so a crank dragged down there for
      // 0.2 s has stalled → engine off (engineRunning false: audio / UI see the edge). In the V12 modes the starter
      // re-cranks it after a 0.3 s pause once the clutch is open (hybridMode unchanged).
      if (engineOn && cranking <= 0 && rpm < 350) { stallT += h; if (stallT > 0.2) { engineOn = false; limCut = false; stallT = 0; stallHold = 0.3; } } else stallT = 0;
      stallHold = Math.max(0, stallHold - h);
      const wantEngine = HYB.engine || (soc < 0.1);
      if (wantEngine && !engineOn && cranking <= 0 && stallHold <= 0 && clutchMode === 'open') { cranking = 0.001; }
      if (!wantEngine && engineOn) { engineOn = false; limCut = false; }
      let th = 0;
      if (cranking > 0) {
        cranking += h;
        if (cranking > 0.42 && rpm > 200) { cranking = 0; engineOn = true; idleFlare = 1; if (speed > 3) selectGearForSpeed(); }
      }
      if (engineOn) {
        th = pedalMap * spdF;
        if (gear === -1 && electricReverse) th = 0; // electric reverse: engine idles
        // launch control: hold the launch rpm with the throttle while armed; after release, while the clutch slips,
        // engine torque is managed to the clutch torque + an rpm-hold term (no flare, no bog)
        if (launchState === 'armed') th = clamp(0.25 + (launchRpm - rpm) * 0.004, 0, 1);
        else if (brakeHoldNoLaunch) th = Math.min(th, clamp(0.25 + (holdRpm - rpm) * 0.004, 0, 1)); // stationary rev limit (no launch)
        else if ((launchState === 'go' || tracStart) && clutchMode !== 'drive') { // (also a traction-limited slip start)
          const wtL = Math.max(launchState === 'go' ? launchRpm * RPM2RAD : slipW, Math.abs(wg) + 40);
          const TeDes = (launchTcap + Ie * 25 * (wtL - we)) / (launchState === 'go' ? 1 : eta); // (slip start: the driveline loss is made up)
          const Tf0 = engineFric(rpm, 1), Tfu = curveAt(curve, rpm);
          th = Math.min(th, clamp((TeDes + Tf0) / Math.max(Tfu + Tf0, 1), 0.05, 1));
        }
        // DCT downshift: rev-matching throttle blip
        // (the blip ends exactly at synchronisation, so no blip torque is pushed into the wheels while braking)
        if (shifting && shiftDir < 0) { const eW = wg - we; if (eW > 0) th = Math.max(th, clamp(0.15 + eW * 0.03, 0, 1)); } // signed: no blip toward a backwards-turning shaft
        // idle controller (PI) with post-start flare
        idleFlare = Math.max(0, idleFlare - h / 1.4);
        const idleTgt = idleRpm + 850 * idleFlare * idleFlare;
        const ie = (idleTgt - rpm) / 1000;
        idleI = clamp(idleI + h * 1.2 * ie, 0, 0.25);
        th = Math.max(th, clamp(idleI + 0.9 * ie, 0, 0.45));
        // rev limiter (fuel cut with hysteresis → bounce)
        if (rpm > limiterRpm) limCut = true; else if (rpm < limiterRpm - 170) limCut = false;
        if (limCut) limT = 0.15;
      }
      limT = Math.max(0, limT - h);
      // drive-by-wire throttle + manifold filling lag; spark/fuel cuts (TC, ESC, shift, limiter) act instantly
      thLag += (th - thLag) * Math.min(1, h / 0.035);
      let spark = tcF * escCut;
      if (shifting && shiftDir > 0 && we > Math.abs(wg) + 12) spark = 0; // upshift ignition cut until synchronised
      if (limCut) spark = 0;
      // deceleration fuel cut-off (DFCO): closed throttle above 1,600 rpm → no combustion torque at once (pure engine
      // braking; the manifold-lag tail would otherwise push the wheels after a lift or a braking downshift)
      if (engineOn && th <= 0.001 && rpm > 1600 && cranking <= 0) spark = 0;
      const thE = engineOn ? thLag * spark : 0;
      const Tfull = curveAt(curve, rpm);
      const Tf = engineFric(rpm, thE);
      Te = engineOn ? thE * Tfull - (1 - thE) * Tf : -Tf * 1.2;
      if (cranking > 0) Te = (rpm < 260 ? 140 : 60) - (fr[0] + fr[1] * rpm) + (cranking > 0.3 ? 60 : 0);
      TeCmd = Te;
      overrun = engineOn && thDrive < 0.05 && rpm > 4200 && gear > 0 && clutchMode === 'drive' ? Math.min(1, overrun + h * 6) : Math.max(0, overrun - h * 2.5);

      // ── clutch capacity (DCT controller) ──
      const wIdle = idleRpm * RPM2RAD;
      clutchKickT = Math.max(0, clutchKickT - h);
      let trac = false;
      if (brakeHoldNoLaunch) revStart = thDrive > 0.5; // revved on the brakes → the start slips at the launch rpm
      if (!engineOn || gear === 0 || (gear === -1 && electricReverse) || hbF > 0.5 || brakeHoldNoLaunch || launchState === 'armed' || clutchKickT > 0) {
        clutchMode = 'open'; Tcap = launchState === 'armed' ? 25 : 0; clutchFill = 0; if (launchState !== 'go') launchMu = 1.35;
      } else if (shifting && wg >= wIdle * 0.92) {
        // upshift (inertia phase): the on-coming clutch holds ≈ the pre-shift torque while the spark cut lets the
        // flywheel energy flow to the wheels → seamless, and the shift time emerges (≈ Ie·Δω / T ≈ 0.09 s in RACE);
        // downshift: clutch slips at low capacity during the rev-match blip, then clamps once synchronised
        // (only while the input shaft turns forward above idle — see the slip rules below)
        const ph = clamp(1 - shiftT / shiftDur, 0, 1);
        const sync = Math.abs(we - Math.abs(wg)) < 20;
        Tcap = shiftDir > 0 ? Math.max(0.25 * Tmax, shiftTq * DM.shiftK)
          : (ph < 0.5 && !sync ? 0.3 : lerp(0.3, 1.6, clamp((ph - 0.3) / 0.7, 0, 1))) * Tmax;
        clutchMode = 'drive';
      } else {
        // wg is signed in the engine's rotation sense (> 0 when the wheels turn the crank forwards in the selected
        // gear, forward or reverse). A shaft below idle — or turning backwards after a spin / backwards slide — never
        // stays clamped: the clutch slips (capacity 0 unless the throttle-driven launch slip has a target).
        if (clutchMode === 'drive') { if (wg < wIdle * 0.92) clutchMode = 'slip'; }
        else {
          if (Math.abs(we - wg) < 10 && wg > wIdle * 0.97 && thDrive > 0.02) clutchMode = 'drive';
          else if (wg > wIdle * 1.2 && thDrive <= 0.02) clutchMode = 'drive';
          else if (clutchMode === 'open') clutchMode = 'slip';
        }
        if (clutchMode === 'drive') Tcap = Math.min(1.6 * Tmax, Tcap + h * 9000);
        else {
          if (thDrive > 0.02 || launchState === 'go') {
            // a firm standing start with TC on (no launch control) is traction-limited like a launch — see below
            trac = launchState !== 'go' && DM.tcOn && thDrive > 0.5 && vFwd < 15 && gear > 0 && Gr !== 0;
            const wt = launchState === 'go' || (trac && revStart) ? Math.max(launchRpm * RPM2RAD, wg + 40) : lerp(wIdle * 1.35, 3400 * RPM2RAD, Math.pow(thDrive, 1.2));
            // clutch fill / kiss-point phase: hydraulic fill limits the torque build-up (~0.22 s to full capacity)
            clutchFill = Math.min(1, clutchFill + h / (launchState === 'go' ? 0.16 : 0.22));
            Tcap = clamp(Math.max(Te, 0) + 6 * (we - wt), 0, 1.6 * Tmax) * (0.15 + 0.85 * clutchFill * clutchFill);
            const stallGuard = clamp((we - 0.75 * wt) / (0.2 * wt), 0, 1);
            if (launchState === 'go' && Gr !== 0) {
              // launch control: the clutch is torque-controlled to the rear axle's traction estimate (rear loads from
              // the ride-height sensors × an adaptive µ learnt from wheel slip), so the rears never flare up
              const Ttrac = rearTraction(h, Gr, 0.11);
              Tcap = Math.min(1.6 * Tmax, Ttrac) * (0.15 + 0.85 * clutchFill * clutchFill) * stallGuard * tracFb;
              launchTcap = Tcap;
            } else if (trac) {
              // the same traction limit caps the clutch at the drive mode's TC slip target (TC acts through the clutch
              // while it slips); the engine is managed to the clutch torque around the slip target (engine block),
              // so it neither flares on the throttle nor dumps its flywheel into the rears and bogs
              const Tped = Math.max(0, pedalMap * spdF * escCut * Tfull); // what the pedal asks of the engine (it is managed below that)
              Tcap = Math.min(clamp(Tped + 6 * (we - wt), 0, 1.6 * Tmax) * (0.15 + 0.85 * clutchFill * clutchFill), rearTraction(h, Gr, DM.tc) * stallGuard * tracFb);
              launchTcap = Tcap; slipW = wt;
              if (tracFb < 0.95) tcT = 0.25;
            }
          } else { Tcap = 0; clutchFill = 0; launchMu = 1.35; }
        }
      }

      tracStart = trac; if (!trac && !brakeHoldNoLaunch) revStart = false;

      // ── traction control (engine torque factor from rear slip) ──
      const tcOn = DM.tcOn || launchState === 'go';
      // in a corner the slip target falls with lateral acceleration (−40 % at 1.2 g; combined slip: past the longitudinal
      // peak the rears lose lateral grip, so an exit keeps lateral reserve instead of power-oversteering into an ESC
      // intervention), but never below half the rear tyre's peak slip, where the lateral grip is already kept (WET)
      const tcTarget = launchState === 'go' ? 0.1 : Math.min(DM.tc, Math.max(0.5 * tyreR.kp, DM.tc * (1 - 0.4 * clamp(Math.abs(aFx * exx + aFy * exy + aFz * exz) / (1.2 * G), 0, 1))));
      {
        let eMax = -1;
        for (let i = 2; i < 4; i++) { const w = W[i]; if (!w.grounded) continue; const k = (w.omega * w.R - w.vx) / Math.max(Math.abs(w.vx), 3); if (k - tcTarget > eMax) eMax = k - tcTarget; }
        const clutchSlipLaunch = (launchState === 'go' || tracStart) && clutchMode !== 'drive'; // the clutch is the actuator then
        // Tcap > 0: TC trims only torque the clutch can pass on — an open clutch (handbrake, rears locked while the
        // car slides backwards) reads as +100 % slip, and cutting the spark then would just stall the idling engine
        if (tcOn && eMax > 0 && TeCmd > 0 && gear !== 0 && !clutchSlipLaunch && Tcap > 0) { tcF = Math.max(0.03, tcF - h * (14 * eMax / tcTarget + 2)); tcT = 0.25; }
        else tcF = Math.min(1, tcF + h * (tcOn ? 2.2 : 50));
        // side-slip based torque reduction (side-slip-angle control) when beyond the allowed angle
      }

      // ── ESC: yaw-rate reference (single-track model fitted to this car) + side-slip limit ──
      escCut = toward(escCut, 1, h * 3);
      const escBrake = [0, 0, 0, 0];
      const yawRate = M[3] * wbx + M[4] * wby + M[5] * wbz; // about world up ≈ body up
      const beta = speed > 2 && vFwd > -1 ? Math.atan2(lvx, Math.max(vFwd, 0.01)) : 0;
      // side-slip rate (≈40 ms filter) and steering unwind rate (≈60 ms) for the ESC's slide logic
      betaDot += ((beta - betaPrev) / h - betaDot) * Math.min(1, h / 0.04); betaPrev = beta;
      steerRate += ((steerAngleF - steerPrev) / h - steerRate) * Math.min(1, h / 0.06); steerPrev = steerAngleF;
      if (DM.escOn && speed > 5 && vFwd > -0.5 && hbF < 0.3 && nGround >= 3) {
        const dEff = (W[0].steer + W[1].steer) * 0.5 - rearSteer;
        const vRef = Math.max(vFwd, 3);
        // understeer gradient K fitted to this car's steady-state yaw gain (torque vectoring + rear steer active,
        // 60–200 km/h, ≤ 1 g: K ≈ 1.75e-4 s²/m²); bounded by the friction limit — nominal µ with downforce, or the
        // lateral acceleration the tyres are delivering now if that is higher (adaptive µ)
        const rLin = vRef * dEff / (L * (1 + 1.75e-4 * vRef * vRef));
        const aLat = Math.abs(aFx * exx + aFy * exy + aFz * exz);
        const rMax = Math.max(0.9 * 1.4 * G * (1 + (DFf + DFr) / (mass * G)), aLat) / vRef;
        const rRef = clamp(rLin, -rMax, rMax);
        const e = yawRate - rRef; // > 0 → the car needs a clockwise (rightward) corrective moment
        const betaEx = Math.max(0, Math.abs(beta) * R2D - DM.beta) * D2R;
        // oversteer-type error: yawing faster than the reference in its direction, or against it (the driver is
        // counter-steering a slide) → brake the front wheel on the side the moment must pull toward (outer front);
        // understeer-type: yawing less than asked → brake the inner rear. Side-slip beyond the drive mode's allowance
        // (side-slip-angle control in CT OFF) always counts as oversteer, in the direction of the slide.
        const overType = Math.abs(rRef) < 0.02 || Math.sign(yawRate) !== Math.sign(rRef) || Math.abs(yawRate) > Math.abs(rRef);
        // deadband: base + a reference-model tolerance — 15 % of the yaw demand plus a 1.5 m/s² lateral-acceleration
        // mismatch (÷ v in yaw terms, so it tightens at speed, where a yaw error means more lateral error). When the
        // steering asks for more yaw than the tyres can give (linear reference 1.0–1.4 × the friction bound) the reference
        // IS the friction limit and a yaw rate above it cannot be sustained (the car must be sliding): the tolerance fades out
        const thr = DM.yawThr + (0.15 * Math.abs(rRef) + 1.5 / vRef) * clamp((1.4 - Math.abs(rLin) / rMax) / 0.4, 0, 1);
        // while the driver unwinds the lock (steering demand moving against the current yaw) the yaw rate lags the
        // reference through yaw inertia: that excess counts as oversteer only once the car is really sliding —
        // side-slip past 40 % of the mode's allowance (which shrinks above ≈145 km/h, where the same angle is closer to
        // the stability limit), or a side-slip growing faster than 1.5 × the allowance per second
        const lagging = steerRate * Math.sign(yawRate) < -0.02;
        const sliding = Math.abs(beta) > 0.4 * DM.beta * D2R * Math.min(1, 40 / vRef) || (beta * betaDot > 0 && Math.abs(betaDot) > 1.5 * DM.beta * D2R);
        const over = (overType && (sliding || !lagging) ? Math.abs(e) : 0) - thr + betaEx * 1.5;
        if (over > 0) {
          const dirCW = betaEx > 0.02 ? beta > 0 : e > 0;
          const wF = dirCW ? 1 : 0; // CW moment ← right-front brake force
          escBrake[wF] = Math.min(3200, 9000 * over * DM.escK * (speed / 30 + 0.5));
          if (betaEx > 0) escBrake[wF] = Math.max(escBrake[wF], Math.min(3600, 14000 * betaEx));
          // torque cut (spark) — allowed to go to zero once the slide exceeds the permitted side-slip
          escCut = Math.max(betaEx > 0.05 ? 0 : 0.2, escCut - h * (12 * over + 40 * betaEx));
          escT = 0.3;
        } else if (!overType) {
          const under = Math.abs(e) - thr * 1.6;
          if (under > 0 && Math.abs(rRef) > 0.05) {
            const inner = rRef > 0 ? 2 : 3; // left turn → brake inner (left) rear
            escBrake[inner] = Math.min(1500, 4000 * under * DM.escK);
            escT = Math.max(escT, 0.2);
          }
        }
      }

      // ── front e-axle: drive / regen / torque vectoring / per-wheel TC ──
      if (eAxleOn) { if (vKmh > eCut + 2) eAxleOn = false; } else if (vKmh < eCut - 8) eAxleOn = true;
      let regenAvail = 0;
      const battP = HYB.battKw * (soc > 0.06 ? 1 : 0) * 1000;
      {
        const socRoom = clamp((0.985 - soc) / 0.03, 0, 1);
        const regenLowSpeed = sstep(1.5, 4, Math.abs(vFwd));
        let driveReq = 0;
        if (gear === -1 && electricReverse) driveReq = -thDrive * 0.7 * spdF;
        else if (gear !== 0 || !engineOn) driveReq = pedalMap * HYB.deploy * spdF * escCut;
        if (launchState === 'armed') driveReq = 0;
        // torque vectoring: outer front wheel gets more
        const latG = (aFx * exx + aFy * exy + aFz * exz) / G; // + right
        const tvDir = Math.abs(steerAngleF) > 0.003 ? Math.sign(steerAngleF) : -Math.sign(latG); // + left turn
        const tvB = clamp((0.25 * Math.abs(latG) + 3.0 * Math.abs(steerAngleF)) * DM.tv, 0, 0.45);
        // charge-sustaining (through-the-road hybrid): below the mode's SoC target, while cruising, the front motors generate
        // up to 12 kW (less with more throttle) — the V12 pays for it through the road
        const sustainW = HYB.sustain > 0 && soc < HYB.sustain && engineOn && eAxleOn && thDrive > 0.05 && thDrive < 0.6 && vFwd > 8 && gear > 0 ? 6000 * (1 - thDrive) : 0; // per motor
        let pSum = 0;
        for (let i = 0; i < 2; i++) {
          const w = W[i];
          const wm = Math.abs(w.omega) * motorRatio;
          const fw = 1 - 0.3 * clamp((wm - wBaseM) / (wTopM - wBaseM), 0, 1); // field weakening above base speed
          const tMaxM = Math.min(motorNm, motorKw * 1000 * fw / Math.max(wm, 1));
          let T = 0;
          if (eAxleOn && driveReq !== 0) {
            const outer = tvDir > 0 ? i === 1 : i === 0;
            const tvk = 1 + (outer ? tvB : -tvB);
            T = driveReq * tMaxM * motorRatio * motorEta * tvk;
            // per-wheel traction control (motor torque is known and acts within ms): once the wheel exceeds its slip
            // target, the torque is servoed to the tyre's transmitted torque ± a stability-limited slip correction
            const sg = Math.sign(T || 1);
            const k = (w.omega * w.R - w.vx) / Math.max(Math.abs(w.vx), 3) * sg;
            const tt = launchState === 'go' ? 0.1 : DM.tcOn ? DM.tc : 0.22;
            if (!w.grounded) { w.tcOn = false; w.tcF = 0.3; T *= 0.3; }
            else {
              if (!w.tcOn && k > tt * 1.02) w.tcOn = true;
              if (w.tcOn) {
                const pk = w.tp.kp, avx = Math.max(Math.abs(w.vx), 3), Tt = Math.abs(w.Fx) * w.R;
                const Iwm = w.Iw + rotorI * motorRatio * motorRatio;
                const e = (tt - k) / pk; // > 0 → below the target slip
                const Kg = Math.min(1.6, 0.7 * Iwm * avx * pk / (Math.max(Tt, 200) * w.R * h));
                const Tc = clamp(Tt * (1 + Kg * e) + (e > 0 ? 300 * e : 0), 0, Math.abs(T));
                if (Tc >= Math.abs(T) * 0.999 && e > 0.3) { w.tcOnT += h; if (w.tcOnT > 0.1) { w.tcOn = false; w.tcOnT = 0; } } else w.tcOnT = 0;
                w.tcF = Math.abs(T) > 1 ? Tc / Math.abs(T) : 1;
                T = sg * Tc;
                if (w.tcF < 0.95 && DM.tcOn) tcT = 0.25;
              } else w.tcF = 1;
            }
          } else w.tcF = Math.min(1, w.tcF + h * 3);
          // coast regen (lift-off) when not braking
          if (eAxleOn && thDrive < 0.02 && brDrive < 0.02 && gear !== -1 && vFwd > 3 && socRoom > 0) {
            const tc = HYB.coastKw * 500 / Math.max(Math.abs(w.omega), 1);
            T -= tc * regenLowSpeed * Math.sign(w.omega);
          }
          if (sustainW > 0) T = Math.max(-tMaxM * motorRatio, T - sustainW / Math.max(Math.abs(w.omega), 20)); // drive request first, then generation
          w.motorT = T;
          pSum += T * w.omega;
          regenAvail += eAxleOn && socRoom > 0 ? Math.min(motorNm * motorRatio, regenKw * 500 / Math.max(Math.abs(w.omega), 1)) * regenLowSpeed * socRoom : 0;
        }
        // battery discharge limit
        if (pSum > battP && pSum > 0) { const k = battP / pSum; W[0].motorT *= k; W[1].motorT *= k; }
        regenAvail *= 0.5; // per wheel
      }
      if (!eAxleOn) { W[0].motorT = 0; W[1].motorT = 0; }

      // ── brakes: pressure build, bias, regen blending, ABS, ESC, hold, handbrake ──
      brakeP += (brDrive - brakeP) * Math.min(1, h / 0.03);
      // AUTO HOLD: latches at standstill, released by throttle (or if the car is shoved above walking pace)
      if (thDrive > 0.02 || launchState === 'go' || speed > 2.5) holdActive = false;
      else if (stopped) holdActive = true;
      absActive = false;
      // Brake-by-wire request per wheel. Front e-axle regen covers the front demand first; the single hydraulic pressure
      // falls by regen's share of the TOTAL demand, and the rear share lost that way is handed to the front axle
      // (force-neutral, so the fronts stay the working discs). The front ABS limits each front wheel's TOTAL torque
      // (regen + friction + hand-over), and whatever it cannot carry goes straight back to the rear — continuously, so
      // part-pedal braking has no hand-over on/off (ABS ↔ blend limit cycle). While a front wheel is in ABS its regen
      // fades to 35 % (60 ms) and the caliper takes the difference: same front force, the fronts do the friction work.
      regenScale = toward(regenScale, W[0].absOn || W[1].absOn ? 0.35 : 1, 0.65 * h / 0.06);
      const req = [0, 0, 0, 0], rgw = [0, 0];
      let rgF = 0, demP = 0;
      for (let i = 0; i < 4; i++) { req[i] = brakeP * W[i].brakeMax; demP += req[i] / W[i].R; }
      if (brakeP > 0 && regenAvail > 0 && gear !== -1) for (let i = 0; i < 2; i++) { rgw[i] = Math.min(req[i], regenAvail * regenScale); rgF += rgw[i] / W[i].R; }
      const pHyd = demP > 0 ? 1 - rgF / demP : 1; // hydraulic pressure after regen (fraction of the pedal's)
      let toFront = 0; // rear braking force handed to the front axle (N)
      for (let i = 2; i < 4; i++) { const d = req[i] * pHyd; toFront += (req[i] - d) / W[i].R; req[i] = d; }
      // each front wheel takes the hand-over only up to 85 % of its tyre's peak force (the controller's capacity estimate
      // from wheel load): at speed the fronts carry it all, at low speed where regen already loads the front axle they
      // keep lateral reserve and stay out of ABS at part pedal; what they cannot take stays on the rear
      let hand = 0;
      for (let i = 0; i < 2; i++) {
        const w = W[i], cap = 0.85 * w.tp.muX * loadSens(w.tp, w.N) * w.grip * tyreTempGrip(w.tyreT) * w.N * w.R;
        const add = Math.max(0, Math.min(0.5 * toFront * w.R, cap - req[i], w.brakeMax + rgw[i] - req[i]));
        req[i] += add; hand += add / w.R;
      }
      for (let i = 2; i < 4; i++) req[i] += 0.5 * (toFront - hand) * W[i].R;
      // ABS: wheel-speed slip control around the estimated tyre capacity (force estimated from wheel dynamics, as a
      // modern ABS/EBD does with pressure + wheel-speed sensors), stability-limited feedback gain. Fronts run
      // individually near peak slip; the rear axle runs select-low at a lower slip target (lateral reserve → stable
      // trail-braking), which is also what keeps real rear discs cooler than the fronts.
      for (let i = 0; i < 4; i++) {
        const w = W[i];
        if (i === 2) { // front demand the front ABS could not carry → back to the rear, up to its full hydraulic share
          let back = 0; for (let j = 0; j < 2; j++) back += req[j] * (1 - W[j].absF) / W[j].R;
          for (let j = 2; j < 4; j++) req[j] = Math.min(brakeP * W[j].brakeMax, req[j] + 0.5 * back * W[j].R);
        }
        const dem = req[i];
        if (dem > 50 && Math.abs(w.vx) > 2.0 && w.grounded) {
          const avx = Math.abs(w.vx);
          const pk = w.tp.kp * clamp(1 + 0.12 * (w.N - w.tp.Fz0) / w.tp.Fz0, 0.75, 1.4);
          const kt = (w.front ? -0.92 : -0.7) * pk;
          const k = (w.omega * w.R - w.vx) / avx * Math.sign(w.vx);
          const Tcap = Math.abs(w.Fx) * w.R;
          if (!w.absOn && k < kt * 1.05) w.absOn = true;
          if (w.absOn) {
            const e = (k - kt) / pk; // < 0 → too much slip
            const Kg = Math.min(1.6, 0.7 * w.Iw * avx * pk / (Math.max(Tcap, 300) * w.R * h));
            const Tc = clamp(Tcap * (1 + Kg * e) + (e > 0 ? 400 * e : 0), 0, dem);
            w.absF = Tc / dem;
            if (Tc >= dem * 0.999 && e > 0.3) { w.absOnT = (w.absOnT || 0) + h; if (w.absOnT > 0.08) { w.absOn = false; w.absOnT = 0; } } else w.absOnT = 0;
          } else w.absF = 1;
        } else { w.absF = 1; w.absOn = false; }
        if (!w.grounded && dem > 0) w.absF = Math.min(w.absF, 0.5);
        if (w.absF < 0.97 && dem > 50) absActive = true;
      }
      if (W[2].absOn || W[3].absOn) { const lo = Math.min(W[2].absF, W[3].absF); W[2].absF = lo; W[3].absF = lo; } // rear select-low
      for (let i = 0; i < 4; i++) {
        const w = W[i];
        const fade = w.brakeT > 800 ? 1 - 0.35 * sstep(800, 1050, w.brakeT) : (w.brakeT < 80 ? 0.93 + 0.07 * sstep(20, 80, w.brakeT) : 1); // CCM: slightly low µ cold, fade > 800 °C
        let dem = req[i] * w.absF;
        if (w.front && rgw[i] > 0) { const rg = Math.min(rgw[i], dem); w.motorT -= rg * Math.sign(w.omega || 1); dem -= rg; } // regen first, friction for the rest
        let T = dem * fade + escBrake[i];
        if (!w.front) T += hbF * 3200;
        if (holdActive) T = Math.max(T, 1600);
        if (launchState === 'armed') T = Math.max(T, 3000);
        w.brakeCmd = T;
      }
      if (absActive) absT = 0.2;

      // ── rear e-diff locking torque ──
      // Electronic diff: locks with input torque for traction, opens in steady-state cornering (rotation), and adds
      // locking when the rear is sliding (stability / drift control)
      const Tin = Math.abs(TclutchOut * Gr);
      const latAbs = Math.abs(aFx * exx + aFy * exy + aFz * exz) / G;
      const steadyCorner = clamp((latAbs - 0.5) / 0.7, 0, 1) * clamp((0.85 - thDrive) / 0.4, 0, 1);
      const Tlock = 80 + (TeCmd > 0 ? DM.diffP : DM.diffC) * Tin * (1 - 0.7 * steadyCorner) + clamp((Math.abs(beta) - 0.06) * 4000, 0, 700);

      // ── explicit torques, then bounded constraints (brakes, e-diff, clutch) by projected Gauss–Seidel ──
      const Tdrive = TeCmd > 0 ? TeCmd * eta : TeCmd;
      let we1 = we + h * Tdrive / Ie;
      const w1 = [0, 0, 0, 0], Ieff = [0, 0, 0, 0], lamB = [0, 0, 0, 0], bnd = [0, 0, 0, 0];
      for (let i = 0; i < 4; i++) {
        const w = W[i];
        // + e-motor rotor (front, when coupled) / DCT gear-set & shafts reflected through the engaged ratio (rear)
        const Iw = w.Iw + (w.front ? (eAxleOn ? rotorI * motorRatio * motorRatio : 0) : (engineOn ? IgBox * Gr * Gr * 0.25 : 0));
        Ieff[i] = Iw + h * w.R * w.dFdw;
        w1[i] = w.omega + h * (w.motorT - w.R * w.Fx) / Ieff[i];
        // friction-type torques (exact stick at zero speed): brakes, tyre rolling loss, bearings, and on the rear the
        // DCT oil-churning / bearing drag reflected through the engaged ratio
        const churn = !w.front && Gr !== 0 && engineOn ? (4 + 0.011 * Math.abs(wg)) * Math.abs(Gr) * 0.5 : 0;
        bnd[i] = (w.brakeCmd + (w.grounded ? w.crr * w.N * w.R : 0) + 2 + churn) * h;
      }
      let lamC = 0, lamD = 0;
      const capC = Tcap * h, capD = Tlock * h;
      const KC = Gr !== 0 ? 1 / (1 / Ie + Gr * Gr * 0.25 * (1 / Ieff[2] + 1 / Ieff[3])) : 0;
      const KD = 1 / (1 / Ieff[2] + 1 / Ieff[3]);
      for (let it = 0; it < 10; it++) {
        if (capC > 0 && Gr !== 0) {
          const cd = Gr * 0.5 * (w1[2] + w1[3]) - we1;
          const old = lamC; lamC = clamp(old - cd * KC, -capC, capC); const d = lamC - old;
          we1 -= d / Ie; w1[2] += Gr * 0.5 * d / Ieff[2]; w1[3] += Gr * 0.5 * d / Ieff[3];
        }
        {
          const cd = w1[2] - w1[3];
          const old = lamD; lamD = clamp(old - cd * KD, -capD, capD); const d = lamD - old;
          w1[2] += d / Ieff[2]; w1[3] -= d / Ieff[3];
        }
        for (let i = 0; i < 4; i++) {
          const old = lamB[i]; lamB[i] = clamp(old - w1[i] * Ieff[i], -bnd[i], bnd[i]); const d = lamB[i] - old;
          w1[i] += d / Ieff[i];
        }
      }
      TclutchOut = lamC / h;
      if (we1 < 0) we1 = 0;
      we = we1;
      if (!engineOn && cranking <= 0) we = Math.max(0, we);
      // wheel updates, tyre force consistent with the implicit linearisation, brake heat
      let driveF = 0, driveR = 0;
      for (let i = 0; i < 4; i++) {
        const w = W[i];
        const dw = w1[i] - w.omega;
        if (w.grounded) {
          let Fx = w.Fx + w.dFdw * dw;
          const lim = w.tp.muX * 1.25 * w.N * w.grip;
          Fx = clamp(Fx, -lim, lim);
          w.Fx = Fx;
        }
        w.omega = w1[i];
        w.brakeApplied = Math.abs(lamB[i]) / h;
        const bPow = Math.abs(lamB[i] / h * w.omega) * (w.brakeCmd > 0 ? 1 : 0) * (w.brakeCmd / (w.brakeCmd + (w.grounded ? w.crr * w.N * w.R : 0) + 2));
        // two-node carbon-ceramic disc: friction heat enters the rub-surface layer (a ≈3 mm skin, 6.5 % of the disc's
        // heat capacity), conducts into the bulk through the low-conductivity C/SiC (τ ≈ 1.6 s, ≈230 W/K front); the
        // surface convects/radiates, the bulk is cooled by the ventilation vanes (speed-dependent). brakeTemp reports
        // the surface (what glows): ≈600–700 °C front after the big stops of a hot lap.
        const vAir = Math.abs(vFwd);
        const Cs = 0.065 * w.discC, Cb = 0.935 * w.discC;
        const qsb = (Cs / 1.6) * (w.brakeT - w.brakeB);
        const coolS = (1.5 + 0.7 * vAir) * (w.brakeT - 25) + 5.67e-8 * 0.85 * 0.22 * (Math.pow(w.brakeT + 273, 4) - Math.pow(298, 4));
        const coolB = (3.5 + 1.5 * vAir) * (w.brakeB - 25);
        w.brakeT = clamp(w.brakeT + h * (bPow - qsb - coolS) / Cs, 20, 1100);
        w.brakeB = clamp(w.brakeB + h * (qsb - coolB) / Cb, 20, 1100);
        if (i < 2) driveF += w.Fx; else driveR += w.Fx;
      }

      // ── apply tyre forces to the chassis (at the contact patch) ──
      for (let i = 0; i < 4; i++) {
        const w = W[i];
        if (!w.grounded) { w.Fbx = 0; w.Fbz = 0; continue; }
        const Fwx = w.fx * w.Fx + w.rgx * w.Fy + w.nx * w.N;
        const Fwy = w.fy * w.Fx + w.rgy * w.Fy + w.ny * w.N;
        const Fwz = w.fz * w.Fx + w.rgz * w.Fy + w.nz * w.N;
        addForceAt(Fwx, Fwy, Fwz, w.px, w.py, w.pz);
        const hx = w.fx * w.Fx + w.rgx * w.Fy, hy = w.fy * w.Fx + w.rgy * w.Fy, hz = w.fz * w.Fx + w.rgz * w.Fy;
        w.Fbx = hx * exx + hy * exy + hz * exz;
        w.Fbz = hx * ezx + hy * ezy + hz * ezz;
      }

      // ── body probes: floor bottoming / scrape, rollover ──
      let scr = 0;
      const planeY = nGround > 0 ? sumCy / nGround : -1e9;
      for (let k = 0; k < floorPts.length + bodyPts.length; k++) {
        const p = k < floorPts.length ? floorPts[k] : bodyPts[k - floorPts.length];
        const bx = p[0], by = p[1] - cgY, bz = p[2] - cgZ;
        const Px = px + M[0] * bx + M[1] * by + M[2] * bz, Py = py + M[3] * bx + M[4] * by + M[5] * bz, Pz = pz + M[6] * bx + M[7] * by + M[8] * bz;
        if (nGround >= 3 && Py > planeY + 0.09) continue; // cheap reject (well above the contact plane)
        const gq = groundAt(Px, Py + 0.3, Pz);
        if (!gq.ok) continue;
        const depth = (gq.y - Py) * gq.ny; // penetration along the surface normal
        if (depth <= 0) continue;
        pointVel(Px, Py, Pz, PV);
        const vn = PV[0] * gq.nx + PV[1] * gq.ny + PV[2] * gq.nz;
        let Fn = 1.6e6 * depth - 2.5e4 * vn; if (Fn < 0) Fn = 0;
        const tvx = PV[0] - vn * gq.nx, tvy = PV[1] - vn * gq.ny, tvz = PV[2] - vn * gq.nz;
        const tv = Math.sqrt(tvx * tvx + tvy * tvy + tvz * tvz);
        const mu = k < floorPts.length ? 0.35 : 0.55;
        const Ff = tv > 1e-4 ? mu * Fn * Math.min(1, tv / 0.3) / tv : 0;
        addForceAt(gq.nx * Fn - tvx * Ff, gq.ny * Fn - tvy * Ff, gq.nz * Fn - tvz * Ff, Px, Py, Pz);
        const sc = Fn * tv;
        if (sc > scr) { scr = sc; scrapeX = Px; scrapeY = Py; scrapeZ = Pz; }
      }
      scrape = Math.max(scrape * Math.exp(-h / 0.12), clamp(scr / 6e4, 0, 1));

      // ── integrate chassis (semi-implicit Euler) ──
      const ovx = vx, ovy = vy, ovz = vz;
      vx += h * FX / mass; vy += h * FY / mass; vz += h * FZ / mass;
      const tbx = M[0] * TX + M[3] * TY + M[6] * TZ, tby = M[1] * TX + M[4] * TY + M[7] * TZ, tbz = M[2] * TX + M[5] * TY + M[8] * TZ;
      wbx += h * (tbx - (wby * Izz * wbz - wbz * Iyy * wby)) / Ixx;
      wby += h * (tby - (wbz * Ixx * wbx - wbx * Izz * wbz)) / Iyy;
      wbz += h * (tbz - (wbx * Iyy * wby - wby * Ixx * wbx)) / Izz;
      px += h * vx; py += h * vy; pz += h * vz;
      {
        const hx = 0.5 * h * wbx, hy = 0.5 * h * wby, hz = 0.5 * h * wbz;
        const nqw = qw - qx * hx - qy * hy - qz * hz;
        const nqx = qx + qw * hx + qy * hz - qz * hy;
        const nqy = qy + qw * hy + qz * hx - qx * hz;
        const nqz = qz + qw * hz + qx * hy - qy * hx;
        const ql = 1 / Math.sqrt(nqw * nqw + nqx * nqx + nqy * nqy + nqz * nqz);
        qw = nqw * ql; qx = nqx * ql; qy = nqy * ql; qz = nqz * ql;
      }
      updM();

      // ── barriers (velocity-level impulses + positional push-out) ──
      // The impulse acts at the probe moved to CoG height along the body up-axis and only yaws the car: a barrier deflects
      // and spins it, but its rail height is no lever to roll or pitch it over (a real Armco / tyre wall meets the whole
      // flank). Nearly plastic (e = 0.06, sliding friction 0.6) with an extra crush loss for severe hits.
      if (world.wall) {
        let hit = 0;
        for (let k = 0; k < wallPts.length; k++) {
          const p = wallPts[k];
          const bx = p[0], by = p[1] - cgY, bz = p[2] - cgZ;
          const Px = px + M[0] * bx + M[1] * by + M[2] * bz, Py = py + M[3] * bx + M[4] * by + M[5] * bz, Pz = pz + M[6] * bx + M[7] * by + M[8] * bz;
          let c = null;
          try { c = world.wall(Px, Py, Pz, wallR); } catch (e) { c = null; }
          if (!c || !(c.depth > 0)) continue;
          let nx = num(c.nx, 0), nz = num(c.nz, 0); const nl = Math.hypot(nx, nz); if (nl < 1e-6) continue; nx /= nl; nz /= nl;
          const Ax = px + M[0] * bx + M[2] * bz, Ay = py + M[3] * bx + M[5] * bz, Az = pz + M[6] * bx + M[8] * bz; // at CoG height
          pointVel(Ax, Ay, Az, PV);
          const vn = PV[0] * nx + PV[2] * nz;
          if (vn < 0) {
            const km = wallInvMass(bx, bz, nx, nz);
            const jn = -(1 + 0.06) * vn / km;
            wallImpulse(bx, bz, nx * jn, nz * jn);
            pointVel(Ax, Ay, Az, PV); // sliding velocity after the normal impulse (which also yawed the car)
            const vn1 = PV[0] * nx + PV[2] * nz;
            let tx = PV[0] - vn1 * nx, tz = PV[2] - vn1 * nz; const tl = Math.hypot(tx, tz);
            if (tl > 1e-3) { tx /= tl; tz /= tl; const jt = Math.min(0.6 * jn, tl / wallInvMass(bx, bz, tx, tz)); wallImpulse(bx, bz, -tx * jt, -tz * jt); }
            // crush loss: a severe hit (nose / rail deformation, pocketing) also bleeds the car's speed along the barrier —
            // a point contact alone would let a 60° hit pivot off the nose at ≈ 80 km/h of a 286 km/h approach
            const sev = WALL_CRUSH * clamp((-vn - 8) / 20, 0, 1);
            if (sev > 0) { const vt = -vx * nz + vz * nx; vx += nz * vt * sev; vz -= nx * vt * sev; }
            hit = Math.max(hit, -vn);
          }
          const push = Math.min(c.depth, 0.2) * 0.35; px += nx * push; pz += nz * push;
        }
        wallHit = Math.max(wallHit * Math.exp(-h / 0.2), clamp(hit / 15, 0, 1));
        if (wallHit > 0.05) { const dmp = Math.exp(-h * 8); wbx *= dmp; wbz *= dmp; } // barrier contact damps roll & pitch (not yaw)
      }

      // ── contact-patch deflection (relaxation) with the new velocities ──
      for (let i = 0; i < 4; i++) {
        const w = W[i];
        if (!w.grounded) { w.ux *= 0.9; w.uy *= 0.9; w.slidePow = 0; w.skid = Math.max(0, w.skid - h * 4); continue; }
        pointVel(w.px, w.py, w.pz, PV);
        const cvx = PV[0] * w.fx + PV[1] * w.fy + PV[2] * w.fz;
        const cvy = PV[0] * w.rgx + PV[1] * w.rgy + PV[2] * w.rgz;
        const vsx = w.omega * w.R - cvx, vsy = -cvy;
        const tp = w.tp, avx = Math.abs(cvx);
        w.ux = (w.ux + h * vsx) / (1 + h * avx / tp.sigX);
        w.uy = (w.uy + h * vsy) / (1 + h * avx / tp.sigY);
        // stored deflection ≤ 8 × the peak-force slip; with the patch and the wheel at rest (locked / stopped) only the
        // elastic part stays (≤ ≈30 % of the peak force: enough to hold the car on any gradient here) — a slide that ends
        // on the tyres no longer leaves its sliding deflection behind as a spring that rocks the car back and forth
        const vRest = Math.max(Math.abs(w.omega * w.R), Math.hypot(cvx, cvy));
        const snMax = vRest < 0.5 ? lerp(0.1, 8, vRest / 0.5) : 8;
        const sn = Math.hypot(w.ux / (tp.sigX * tp.kp), w.uy / (tp.sigY * tp.tanAp));
        if (sn > snMax) { w.ux *= snMax / sn; w.uy *= snMax / sn; }
        // tyre thermal model: slip power + rolling hysteresis heating, speed-dependent cooling
        const slipP = Math.abs(w.Fx * vsx) + Math.abs(w.Fy * vsy);
        w.slidePow = slipP;
        const heat = 0.72 * slipP + 0.8 * w.crr * w.N * avx; // ≈70 % of the sliding power stays in the tread
        const coolT = w.treadA * (16 + 3.2 * avx) * (w.tyreT - 25); // forced convection + conduction into the road, ∝ tread area
        w.tyreT = clamp(w.tyreT + h * (heat - coolT) / 9000, -10, 250);
        const vsl = Math.hypot(vsx, vsy);
        const sk = clamp((w.sN - 0.55) / 0.9, 0, 1) * clamp(vsl / 1.5, 0, 1) * clamp(w.N / 2000, 0, 1); // squeal from ~80 % of the limit
        w.skid += (sk - w.skid) * Math.min(1, h / 0.04);
      }

      // ── accelerations (filtered, for g readouts & aero logic) ──
      const ax = (vx - ovx) / h, ay = (vy - ovy) / h, az = (vz - ovz) / h;
      const fa = Math.min(1, h / 0.06);
      aFx += (ax - aFx) * fa; aFy += (ay - aFy) * fa; aFz += (az - aFz) * fa;

      // ── gearbox logic ──
      if (shifting) {
        shiftT -= h;
        const el = shiftDur - shiftT;
        const wgN = Math.abs((W[2].omega + W[3].omega) * 0.5 * ratioOf(gear));
        const sync = Math.abs(we - wgN) < 15;
        if ((sync && el > 0.03 && (shiftDir > 0 || shiftT <= 0)) || el > shiftDur * 2.5) {
          shifting = false; if (sync) Tcap = Math.max(Tcap, 0.9 * Tmax);
          if (paddleQ < 0 && gear > 1) { paddleQ++; paddleDown(); } else if (paddleQ > 0 && gear < NG) { paddleQ--; startShift(1); } else paddleQ = 0;
        }
      }
      shiftCool = Math.max(0, shiftCool - h);
      if (engineOn && transmission === 'auto' && gear >= 1 && !shifting && shiftCool <= 0 && launchState !== 'armed' && clutchMode !== 'open') {
        const wcn = (W[2].omega + W[3].omega) * 0.5;
        const rpmG = Math.abs(wcn * ratioOf(gear)) * RAD2RPM;
        const up = upRpm(thDrive);
        const latG = Math.abs((aFx * M[0] + aFy * M[3] + aFz * M[6]) / G);
        const holdCorner = driveMode !== 'WET' && driveMode !== 'SPORT' && latG > 0.9 && thDrive < 0.9 && rpmG < DM.up;
        const lifting = thDrive < 0.05 || brDrive > 0.05; // hold the gear on lift-off / braking (engine braking)
        if (gear < NG && ((rpmG > up && !holdCorner && !lifting) || rpmG > DM.up + 120) && clutchMode === 'drive') startShift(1);
        else if (gear > 1) {
          const rpmLow = rpmG * ratioOf(gear - 1) / ratioOf(gear);
          if (brDrive > 0.12 && rpmLow < DM.brakeDown) { startShift(-1); shiftCool = shiftDur + 0.1; }
          else if (thDrive > 0.85 && rpmG < 0.7 * DM.up) {
            // kick-down (multi-gear); with cornering recognition above 1 g only one gear at a time (no mid-corner snap)
            let g = gear; while (g > 1 && rpmG * ratioOf(g - 1) / ratioOf(gear) < DM.up - 900) g--;
            if (latG > 1.0) g = Math.max(g, gear - 1);
            if (g < gear) startShift(-1, g);
          } else if (thDrive >= 0.05 && brDrive <= 0.05 && rpmG < downRpm(thDrive) && rpmLow < up * 0.93) startShift(-1); // part-throttle map
          else if (thDrive < 0.3 && brDrive <= 0.12 && rpmG < DM.coastDown && rpmLow < DM.upLow * 0.95) startShift(-1);
          else if (rpmG < 1250 && thDrive > 0.05) startShift(-1);
        }
      } else if (engineOn && transmission === 'manual' && gear > 1 && !shifting) {
        const rpmG = Math.abs((W[2].omega + W[3].omega) * 0.5 * ratioOf(gear)) * RAD2RPM;
        if (rpmG < 1150) startShift(-1); // anti-stall auto downshift (standard DCT strategy)
      }
      if (!engineOn && gear >= 1 && transmission === 'auto') { // virtual gear tracking in eDRIVE
        const rpmG = Math.abs((W[2].omega + W[3].omega) * 0.5 * ratioOf(gear)) * RAD2RPM;
        if (gear < NG && rpmG > 3200) gear++; else if (gear > 1 && rpmG < 1400) gear--;
      }

      // ── battery ──
      let pe = 0;
      for (let i = 0; i < 2; i++) { const p = W[i].motorT * W[i].omega; pe += p > 0 ? p / motorEta : p * motorEta; }
      motorPowerKw = (W[0].motorT * W[0].omega + W[1].motorT * W[1].omega) / 1000;
      battPowerKw = pe / 1000;
      soc = clamp(soc - h * pe / (battKwh * 3.6e6), 0, 1);
      if (!HYB.engine && soc < 0.08 && hybridMode === 'eDRIVE') { hybridMode = 'HYBRID'; HYB = HYBRID[hybridMode]; }

      // timers & misc
      tcT = Math.max(0, tcT - h); escT = Math.max(0, escT - h); absT = Math.max(0, absT - h);
      odometer += speed * h; simTime += h;
      state.driveForceF = driveF; state.driveForceR = driveR;
      rpmOut = we * RAD2RPM;
    }

    // ═════════════════════════════════════ public API ═════════════════════════════════════
    function originFromCG() { // car-local origin = CoG − M·(0, cgY, cgZ)
      return [px - (M[1] * cgY + M[2] * cgZ), py - (M[4] * cgY + M[5] * cgZ), pz - (M[7] * cgY + M[8] * cgZ)];
    }
    function reset(pos, heading, o) {
      o = o || {};
      pos = pos || {}; heading = num(heading, 0);
      const x = num(pos.x, 0), z = num(pos.z, 0);
      let y = num(pos.y, 0);
      qx = 0; qy = Math.sin(heading / 2); qz = 0; qw = Math.cos(heading / 2);
      // optional: sit the car on the ground surface (pitch/roll from the four contact patches; multi-level aware)
      const aw = o.world && typeof o.world.ground === 'function' ? o.world : null;
      if (aw) {
        const ch = Math.cos(heading), sh = Math.sin(heading), hs = [];
        const probeY = Number.isFinite(pos.y) ? pos.y + 1.0 : 1e6;
        for (let i = 0; i < 4; i++) {
          const wp = W[i]; const wx = x + wp.bx * ch + wp.bz * sh, wz = z - wp.bx * sh + wp.bz * ch; // yaw rotation of (bx, bz)
          let g = null; try { g = aw.ground(wx, probeY, wz); } catch (e) { g = null; }
          hs.push(g && Number.isFinite(g.y) ? g.y : y);
        }
        const hf = (hs[0] + hs[1]) / 2, hr = (hs[2] + hs[3]) / 2, hl = (hs[0] + hs[2]) / 2, hrt = (hs[1] + hs[3]) / 2;
        const pitch = Math.atan2(hf - hr, zR - zF), roll = Math.atan2(hl - hrt, (trackF + trackR) / 2);
        y = (hs[0] + hs[1] + hs[2] + hs[3]) / 4 + 0.005;
        // q = yaw ⊗ pitch(about +X) ⊗ roll(about +Z, right-side-down = −angle)
        const cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2), cr = Math.cos(-roll / 2), sr = Math.sin(-roll / 2);
        const ax = sp * cr, ay = sp * sr * 0, az = cp * sr, aw4 = cp * cr; // pitch⊗roll (x then z): (sp,0,0,cp)⊗(0,0,sr,cr)
        const bx = sp * cr, by = -sp * sr, bz = cp * sr, bw = cp * cr;
        const yw = Math.cos(heading / 2), yy = Math.sin(heading / 2);
        qw = yw * bw - yy * by; qx = yw * bx + yy * bz; qy = yw * by + yy * bw; qz = yw * bz - yy * bx;
        void ax; void ay; void az; void aw4;
      }
      updM();
      px = x + M[1] * cgY + M[2] * cgZ; py = y + M[4] * cgY + M[5] * cgZ; pz = z + M[7] * cgY + M[8] * cgZ;
      const v0 = num(o.speed, 0); // optional initial forward speed (m/s)
      vx = -M[2] * v0; vy = -M[5] * v0; vz = -M[8] * v0; wbx = 0; wby = 0; wbz = 0;
      for (const w of W) {
        w.omega = v0 / w.R; w.spin = 0; w.spinPrev = 0; w.cs = 0; w.csPrev = 0; w.csRate = 0; w.ux = 0; w.uy = 0; w.Fx = 0; w.Fy = 0; w.Fbx = 0; w.Fbz = 0;
        w.N = w.F0; w.tyreT = num(o.tyreTemp, 70); w.brakeT = num(o.brakeTemp, 60); w.brakeB = w.brakeT; w.absOn = false; w.tcOn = false; w.absF = 1; w.tcF = 1; w.skid = 0; w.motorT = 0;
      }
      steerF = 0; thF = 0; brF = 0; hbF = 0; brakeP = 0; regenScale = 1; thLag = 0; tcF = 1; escCut = 1; launchState = 'off'; revTimer = 0; fwdTimer = 0; revAuto = false;
      betaPrev = 0; betaDot = 0; steerPrev = 0; steerRate = 0;
      shifting = false; shiftT = 0; shiftCool = 0; limCut = false; clutchMode = 'open'; Tcap = 0; TclutchOut = 0; clutchKickT = 0;
      aFx = 0; aFy = 0; aFz = 0; acc = 0; airborneT = 0; flippedT = 0; scrape = 0; wallHit = 0; rearSteer = 0;
      if (o.battery !== undefined) soc = clamp(num(o.battery, soc), 0, 1);
      engineOn = HYB.engine || soc < 0.1; cranking = 0; idleFlare = 0; idleI = 0.05; stallT = 0; stallHold = 0;
      we = engineOn ? idleRpm * RPM2RAD : 0;
      gear = 1;
      if (v0 > 1) { selectGearForSpeed(); clutchMode = 'drive'; Tcap = 1.6 * Tmax; we = Math.max(we, Math.abs((W[2].omega + W[3].omega) * 0.5 * ratioOf(gear))); }
      wing = 0; aeroState = 'LD'; aeroTarget = 'LD'; aeroStateT = 9; abRelease = 0; ldPush = 0; cruiseT = 0; wP = 1; wFrom = wTo = 0; flapHist = 0; flapLag = 0;
      const org = originFromCG();
      o0x = o1x = org[0]; o0y = o1y = org[1]; o0z = o1z = org[2]; q0x = qx; q0y = qy; q0z = qz; q0w = qw;
      snap = null; snapT = 0;
      writeState(1);
    }

    function isBad() {
      if (!(Number.isFinite(px + py + pz + vx + vy + vz + qx + qy + qz + qw + wbx + wby + wbz + we))) return true;
      if (Math.abs(vx) + Math.abs(vy) + Math.abs(vz) > 300 || Math.abs(wbx) + Math.abs(wby) + Math.abs(wbz) > 80) return true;
      for (const w of W) if (!Number.isFinite(w.omega + w.cs + w.ux + w.uy + w.tyreT + w.brakeT + w.brakeB) || Math.abs(w.omega) > 2000) return true;
      return false;
    }
    function takeSnap() {
      snap = { px, py, pz, qx, qy, qz, qw, gear, soc };
    }
    function recover() {
      recoveries++;
      if (snap) { px = snap.px; py = snap.py + 0.05; pz = snap.pz; qx = snap.qx; qy = snap.qy; qz = snap.qz; qw = snap.qw; }
      else { px = 0; py = cgY + 0.05; pz = cgZ; qx = 0; qy = 0; qz = 0; qw = 1; }
      const ql = Math.hypot(qx, qy, qz, qw); if (!(ql > 0.5)) { qx = 0; qy = 0; qz = 0; qw = 1; } else { qx /= ql; qy /= ql; qz /= ql; qw /= ql; }
      vx = vy = vz = 0; wbx = wby = wbz = 0; we = engineOn ? idleRpm * RPM2RAD : 0; thLag = 0;
      for (const w of W) { w.omega = 0; w.cs = 0; w.ux = 0; w.uy = 0; w.Fx = 0; w.Fy = 0; w.Fbx = 0; w.Fbz = 0; if (!Number.isFinite(w.tyreT)) w.tyreT = 70; if (!Number.isFinite(w.brakeT)) w.brakeT = 60; if (!Number.isFinite(w.brakeB)) w.brakeB = 60; }
      aFx = aFy = aFz = 0; acc = 0; shifting = false; gear = 1; clutchMode = 'open'; Tcap = 0;
      if (!Number.isFinite(soc)) soc = 0.5;
    }

    function step(dt, inp, wrl) {
      const t0 = now();
      dt = num(dt, 0); if (dt < 0) dt = 0; if (dt > MAX_FRAME) dt = MAX_FRAME;
      world = wrl && typeof wrl.ground === 'function' ? wrl : defaultWorld;
      input = inp || input;
      // edge-triggered driver commands (once per frame)
      shiftEvt = 0; shiftDenied = false;
      if (inp) {
        if (inp.shiftUp || inp.shiftDown) {
          if (transmission === 'auto' && (inp.shiftUp || inp.shiftDown)) transmission = 'manual'; // dual-clutch convention: paddle in AUTO → MANUAL
          if (inp.shiftUp) {
            if (gear === -1) { if (speedNow() < 1) { gear = 0; shiftEvt = 1; } }
            else if (gear === 0) { gear = 1; shiftEvt = 1; }
            else if (gear < NG) { if (!shifting) startShift(1); else paddleQ = Math.min(2, Math.max(0, paddleQ) + 1); }
          } else if (inp.shiftDown) {
            if (gear > 1 && shifting) paddleQ = Math.max(-3, Math.min(0, paddleQ) - 1); // queued like a production DCT
            else if (gear > 1) paddleDown();
            else if (gear === 1 && speedNow() < 1) { gear = 0; shiftEvt = -1; }
            else if (gear === 0 && speedNow() < 1) { gear = -1; electricReverse = soc > 0.04 || !engineOn; shiftEvt = -1; }
          }
        }
        if (inp.clutchKick && engineOn && gear > 0) clutchKickT = 0.12;
      }
      acc += dt;
      let n = 0;
      o0x = o1x; o0y = o1y; o0z = o1z; q0x = qx; q0y = qy; q0z = qz; q0w = qw;
      for (const w of W) w.spinPrev = w.spin;
      const evt = shiftEvt; let evtAcc = evt;
      while (acc >= H_SUB) {
        // previous pose for interpolation = pose before the last sub-step of this frame
        const org = originFromCG();
        o0x = org[0]; o0y = org[1]; o0z = org[2]; q0x = qx; q0y = qy; q0z = qz; q0w = qw;
        for (const w of W) w.spinPrev = w.spin;
        shiftEvt = 0;
        substep(H_SUB);
        if (shiftEvt !== 0) evtAcc = shiftEvt;
        for (const w of W) w.spin += w.omega * H_SUB;
        acc -= H_SUB; n++;
        if (isBad()) { recover(); break; }
      }
      shiftEvt = evtAcc;
      updM();
      const org = originFromCG(); o1x = org[0]; o1y = org[1]; o1z = org[2];
      if (n === 0) { o0x = o1x; o0y = o1y; o0z = o1z; q0x = qx; q0y = qy; q0z = qz; q0w = qw; }
      // snapshot for auto-recover
      snapT += dt; if (snapT > 0.5 && !isBad() && Math.abs(M[4]) > 0.5) { snapT = 0; takeSnap(); }
      writeState(n > 0 ? acc / H_SUB : 1);
      state.perf.stepMs = now() - t0; state.perf.substeps = n;
      return state;
    }
    function speedNow() { return Math.sqrt(vx * vx + vy * vy + vz * vz); }

    function writeState(alpha) {
      const a = clamp(alpha, 0, 1);
      const s = state;
      s.position.x = lerp(o0x, o1x, a); s.position.y = lerp(o0y, o1y, a); s.position.z = lerp(o0z, o1z, a);
      // nlerp quaternion (shortest path)
      let bx = qx, by = qy, bz = qz, bw = qw;
      if (q0x * bx + q0y * by + q0z * bz + q0w * bw < 0) { bx = -bx; by = -by; bz = -bz; bw = -bw; }
      let ix = lerp(q0x, bx, a), iy = lerp(q0y, by, a), iz = lerp(q0z, bz, a), iw = lerp(q0w, bw, a);
      const il = 1 / (Math.sqrt(ix * ix + iy * iy + iz * iz + iw * iw) || 1);
      s.quaternion.x = ix * il; s.quaternion.y = iy * il; s.quaternion.z = iz * il; s.quaternion.w = iw * il;
      updM();
      const wwx = M[0] * wbx + M[1] * wby + M[2] * wbz, wwy = M[3] * wbx + M[4] * wby + M[5] * wbz, wwz = M[6] * wbx + M[7] * wby + M[8] * wbz;
      // velocity of the car-local origin
      const ox = -(M[1] * cgY + M[2] * cgZ), oy = -(M[4] * cgY + M[5] * cgZ), oz = -(M[7] * cgY + M[8] * cgZ);
      s.velocity.x = vx + wwy * oz - wwz * oy; s.velocity.y = vy + wwz * ox - wwx * oz; s.velocity.z = vz + wwx * oy - wwy * ox;
      s.angularVelocity.x = wwx; s.angularVelocity.y = wwy; s.angularVelocity.z = wwz;
      const sp = speedNow(); s.speed = sp; s.speedKmh = sp * 3.6;
      s.localVelocity.x = M[0] * vx + M[3] * vy + M[6] * vz; s.localVelocity.y = M[1] * vx + M[4] * vy + M[7] * vz; s.localVelocity.z = M[2] * vx + M[5] * vy + M[8] * vz;
      s.heading = Math.atan2(M[2], M[8]); // forward = −ez → heading = atan2(−fx, −fz) = atan2(ez.x, ez.z)
      s.yawRate = wwy;
      s.pitch = Math.asin(clamp(-M[5], -1, 1)); // + = nose up (forward axis −ez rises)
      s.roll = Math.asin(clamp(-M[3], -1, 1));  // + = right side down
      const vF = -s.localVelocity.z;
      s.sideslipDeg = vF > 1 ? Math.atan2(s.localVelocity.x, vF) * R2D : 0;
      s.gLat = clamp((aFx * M[0] + aFy * M[3] + aFz * M[6]) / G, -8, 8);   // + = toward the car's right
      s.gLong = clamp(-(aFx * M[2] + aFy * M[5] + aFz * M[8]) / G, -8, 8); // + = accelerating forward
      s.gVert = clamp((aFx * M[1] + aFy * M[4] + aFz * M[7]) / G, -8, 8);  // kinematic, 0 at rest
      s.rpm = we * RAD2RPM; s.gear = gear; s.gearLabel = gear === -1 ? 'R' : gear === 0 ? 'N' : String(gear);
      s.shifting = shifting; s.shiftEvent = shiftEvt; s.shiftDenied = shiftDenied; s.limiter = limT > 0;
      s.throttle = thF; s.brake = brF; s.handbrake = hbF; s.steer = steerF;
      s.steerAngleDeg = (W[0].steer + W[1].steer) * 0.5 * R2D; s.rearSteerDeg = rearSteer * R2D;
      s.engineTorque = engineOn ? TeCmd : 0; s.enginePowerKw = engineOn ? TeCmd * we / 1000 : 0; s.engineRunning = engineOn; s.cranking = cranking > 0;
      s.motorPowerKw = motorPowerKw; s.batteryPowerKw = battPowerKw; s.battery = soc; s.hybridMode = hybridMode; s.driveMode = driveMode; s.transmission = transmission;
      s.clutch = clutchMode === 'drive' ? 1 : clamp(Tcap / (1.6 * Tmax), 0, 1); s.clutchTorque = TclutchOut; s.overrun = overrun; s.eAxleEngaged = eAxleOn;
      s.tcActive = tcT > 0; s.absActive = absT > 0; s.escActive = escT > 0; s.launchActive = launchState !== 'off'; s.launchState = launchState;
      s.autoHold = holdActive; s.speedLimited = speedLimited;
      const ae = s.aero;
      ae.mode = aeroState; // commanded state (changes at the start of a transition → hydraulic hum cue); wingDeg lags it
      // wing deploy (DESIGN.md: LD 0, HD 0.7, AB 1.0) as a function of the actual wing angle; front vanes 0..1
      ae.deploy = wing <= AM.HD.wing ? 0.7 * clamp(wing / Math.max(AM.HD.wing, 1e-3), 0, 1) : 0.7 + 0.3 * clamp((wing - AM.HD.wing) / Math.max(AM.AB.wing - AM.HD.wing, 1e-3), 0, 1);
      ae.flap = flapLag;
      ae.target = aeroTarget; ae.setting = aeroMode; ae.wingDeg = wing; ae.downforceF = DFf; ae.downforceR = DFr; ae.drag = DRAG; ae.cd = aeroCd; ae.clA = aeroClA; ae.balance = aeroBal;
      for (let i = 0; i < 4; i++) {
        const w = W[i], o = s.wheels[i];
        o.steerAngle = w.steer; o.spinAngle = lerp(w.spinPrev, w.spin, a); o.omega = w.omega;
        o.compression = w.cs; o.suspensionOffset = w.cs; o.load = w.N; o.slipRatio = clamp(w.kappa, -5, 5); o.slipAngle = w.alpha;
        o.grounded = w.grounded; o.surface = w.surface; o.brakeTemp = w.brakeT; o.brakeCore = w.brakeB; o.tireTemp = w.tyreT; o.skid = w.skid;
        o.contact.x = w.px; o.contact.y = w.py; o.contact.z = w.pz; o.fx = w.Fx; o.fy = w.Fy; o.tyreDeflection = Math.max(0, w.N / w.kt); o.brakeTorque = w.brakeApplied;
      }
      s.scrape = scrape; s.scrapePoint.x = scrapeX; s.scrapePoint.y = scrapeY; s.scrapePoint.z = scrapeZ; s.wallHit = wallHit;
      s.airborne = airborneT > 0.05;
      s.flipped = M[4] < 0.25 || flippedT > 0.6; // upside down, or on its side / tumbling for 0.6 s (main resets after 2.5 s more)
      s.odometer = odometer; s.time = simTime; s.recoveries = recoveries;
    }

    // mode setters
    function setDriveMode(m) { if (DRIVE_MODES[m]) { driveMode = m; DM = DRIVE_MODES[m]; state.driveMode = m; if (!DM.launch) launchState = 'off'; } return driveMode; }
    function setHybridMode(m) {
      if (!HYBRID[m]) return hybridMode;
      if (m === 'eDRIVE' && soc < 0.1) return hybridMode; // not enough charge
      hybridMode = m; HYB = HYBRID[m]; state.hybridMode = m; return hybridMode;
    }
    function setTransmission(t) { if (t === 'auto' || t === 'manual') { transmission = t; state.transmission = t; if (t === 'auto' && gear === 0) gear = 1; } return transmission; }
    function setAeroMode(m) { if (m === 'auto' || m === 'LD' || m === 'HD') aeroMode = m; state.aero.setting = aeroMode; return aeroMode; }
    function setEngineRunning(on) { // starter crank → catch → idle flare; off = fuel cut wind-down
      if (on) { if (!engineOn && cranking <= 0) { cranking = 0.001; if (!HYB.engine) { hybridMode = 'HYBRID'; HYB = HYBRID.HYBRID; state.hybridMode = hybridMode; } } }
      else { engineOn = false; cranking = 0; if (HYB.engine) { hybridMode = 'eDRIVE'; HYB = HYBRID.eDRIVE; state.hybridMode = hybridMode; } }
    }
    function applyImpulse(p, j) {
      if (!p || !j) return;
      const jx = num(j.x, 0), jy = num(j.y, 0), jz = num(j.z, 0);
      updM(); impulseAt(num(p.x, px), num(p.y, py), num(p.z, pz), jx, jy, jz);
    }
    // Magic-Formula curve sampler for UI plots: axle 'front'|'rear', kind 'lat'|'long'; returns [[slip, Fnormalised]...]
    function tireCurve(axle, kind, loadN, n) {
      const tp = axle === 'rear' ? tyreR : tyreF; n = n || 64; const N = num(loadN, tp.Fz0); const out = [];
      const max = kind === 'long' ? 0.5 : 20 * D2R;
      for (let k = 0; k <= n; k++) {
        const s = max * k / n;
        if (kind === 'long') { tyreEval(tp, N, 1, s, 0); out.push([s, TFx / N]); } else { tyreEval(tp, N, 1, 0, Math.tan(s)); out.push([s * R2D, TFy / N]); }
      }
      return out;
    }
    const info = {
      model: 'normalised-slip Magic Formula tyres · relaxation-length transient slip · 6-DOF chassis @ 480 Hz',
      substepHz: 1 / H_SUB, mass, cgHeight: cgY, cgZ, inertia: { pitch: Ixx, yaw: Iyy, roll: Izz }, staticLoads: [F0f, F0f, F0r, F0r],
      tyres: { front: { ...tyreF }, rear: { ...tyreR } }, brakeTorqueMax: [5200, 5200, 3800, 3800], brakeBiasFront: 5200 / (5200 + 3800),
      launchRpm, driveModes: DRIVE_MODE_LIST, hybridModes: HYBRID_MODE_LIST,
    };

    const vehicle = {
      state, reset, step, setDriveMode, setHybridMode, setTransmission, setAeroMode, setEngineRunning, applyImpulse, tireCurve, info,
      get driveMode() { return driveMode; }, get hybridMode() { return hybridMode; },
      setBattery(v) { soc = clamp(num(v, soc), 0, 1); state.battery = soc; },
      debug() { return { we, gear, clutchMode, Tcap, TclutchOut, tcF, escCut, launchState, soc, wing, W: W.map(w => ({ omega: w.omega, N: w.N, Fx: w.Fx, Fy: w.Fy, ux: w.ux, uy: w.uy, cs: w.cs, absF: w.absF, tcF: w.tcF, motorT: w.motorT, brakeCmd: w.brakeCmd, kappa: w.kappa, alpha: w.alpha })) }; },
    };
    reset({ x: 0, y: 0, z: 0 }, 0);
    return vehicle;
  }

  return { createVehicle, version: '1.2.0', DRIVE_MODES: Object.keys(DRIVE_MODES), HYBRID_MODES: Object.keys(HYBRID) };
})();