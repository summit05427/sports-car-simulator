import { A, B } from './i18n/index.js';

// ════════════════════════════════ spec.js (SPEC) ════════════════════════════════
// SPEC — the single source of truth for hard points, engineering data and colour palette.
// Units: SI (m, kg, s, N, Nm, W, rad) unless the key says otherwise (…Kmh, …Deg, …Rpm, …Cv).
// CAR-LOCAL FRAME: origin on the ground plane (y=0) at the lateral centre, midway between the axles.
//   +X = car's RIGHT, +Y = UP, −Z = FORWARD (the nose points to −Z). Left-hand drive (driver on −X).
// WHEEL ORDER everywhere: 0 FL, 1 FR, 2 RL, 3 RR.
export const SPEC = (() => {
  const S = {
    // ── identity (concept name/story are finalised in DESIGN.md; keep these in sync) ──
    // Brand-neutral: an ORIGINAL, fictional concept. No real manufacturer names, marks or logos anywhere (see NEUTRAL.md).
    name: '541 P',
    model: '541 P',
    project: '541 P — Concept Sports Car',
    tagline: A('1967 in spirit. 2027 in engineering. The prototype returns.', '1967 在灵魂里。2027 在工程里。原型归来。'),
    taglineEn: B('1967 in spirit. 2027 in engineering. The prototype returns.', '1967 在灵魂里。2027 在工程里。原型归来。'),
    pageTitle: '541 P — Concept Sports Car',
    disclaimer: A('Original fictional design study. Not affiliated with or endorsed by any vehicle manufacturer.', '原创虚构设计研究，与任何汽车制造商均无关联，也未获其背书。'),

    // ── exterior dimensions / hard points ──
    dims: {
      length: 4.78, width: 2.05, height: 1.13,
      wheelbase: 2.68, trackF: 1.72, trackR: 1.66,       // track = distance between tyre centre-planes
      frontAxleZ: -1.34, rearAxleZ: 1.34,
      noseZ: -2.39, tailZ: 2.39,                          // front overhang 1.05, rear overhang 1.05
      groundClearance: 0.10,                              // underbody (flat floor) height at static ride
      halfWidth: 1.025,                                   // widest body point (rear haunches), no mirrors
      mirrorWidth: 2.20,
    },
    // greenhouse / package hard points (body shell & cockpit & engine bay must agree on these)
    pkg: {
      cowl: { z: -0.92, y: 0.80 },            // base of windscreen (centreline)
      screenTop: { z: -0.12, y: 1.09 },       // top of windscreen / front of roof
      roofPeak: { z: 0.12, y: 1.13 },
      roofEnd: { z: 0.62, y: 1.06 },          // rear of canopy → engine-cover glass begins
      cabinHalfWidthAtBeltline: 0.74,         // inner cabin half width at y≈0.80
      beltlineY: 0.80,
      cockpit: { xMin: -0.70, xMax: 0.70, yMin: 0.14, yMax: 1.06, zMin: -1.05, zMax: 0.62 }, // interior volume
      engineBay: { xMin: -0.56, xMax: 0.56, yMin: 0.16, yMax: 0.90, zMin: 0.66, zMax: 1.95 }, // V12 lives here
      driver: {
        hPoint: { x: -0.345, y: 0.26, z: 0.06 },  // hip point
        eye: { x: -0.345, y: 0.84, z: 0.34 },     // camera for cockpit view (looks toward −Z)
        steeringWheel: { x: -0.345, y: 0.64, z: -0.30, tiltDeg: 22, radius: 0.165 },
        pedalZ: -0.92,
      },
      passengerX: 0.345,
      doorHinge: { z: -0.88, y: 0.98 },       // butterfly door hinge line near the A-pillar top
      exhaustZ: 2.30, exhaustY: 0.52,          // high-mounted exhaust exit(s), see DESIGN.md for layout
      archRadiusF: 0.405, archRadiusR: 0.425, // wheel-arch opening radii (centred on axle, at static ride)
    },

    // ── tyres & wheels (semi-slick sizes) ──
    tires: {
      front: { size: '275/35 ZR20', radius: 0.350, width: 0.275, rimRadius: 0.254, rimWidth: 0.254, inertia: 1.25, mass: 22 },
      rear:  { size: '345/30 ZR21', radius: 0.370, width: 0.345, rimRadius: 0.2667, rimWidth: 0.318, inertia: 1.65, mass: 27 },
    },
    brakes: { // carbon-ceramic, ventilated & cross-drilled
      front: { discDiameter: 0.410, discThickness: 0.038, pistons: 6 },
      rear:  { discDiameter: 0.390, discThickness: 0.034, pistons: 4 },
    },

    // ── mass & inertia ──
    mass: 1620,                // kg, kerb + driver
    weightFront: 0.415,        // static front weight fraction
    cgHeight: 0.40,
    inertia: { pitch: 2300, yaw: 2450, roll: 560 }, // kg·m² about CoG (x=pitch axis, y=yaw axis, z=roll axis)

    // ── suspension (double wishbone, magnetorheological dampers) ──
    suspension: {
      springF: 118000, springR: 138000,       // N/m at the wheel
      damperBumpF: 7200, damperReboundF: 9800, // N·s/m
      damperBumpR: 8200, damperReboundR: 11200,
      arbF: 42000, arbR: 30000,               // N/m anti-roll equivalent at the wheel
      travel: 0.055,                           // ± m from static
      staticCompression: 0.0,                  // wheel centre y = tyre radius at static ride (by definition)
      rearSteerMaxDeg: 2.5,                     // rear-wheel steering (low speed opposite, high speed same phase)
    },

    // ── powertrain: 6.5 L (12 × 541.0 cm³) naturally-aspirated 65° V12 + front e-axle (2 motors, torque vectoring) ──
    engine: {
      layout: 'V12 65°', displacementL: 6.492, cylinders: 12,
      powerCv: 840, powerRpm: 9250, torqueNm: 725, torqueRpm: 7250,
      idleRpm: 1000, redlineRpm: 9500, limiterRpm: 9600,
      inertia: 0.22,                          // kg·m² crank + flywheel
      frictionNm: [18, 0.0045],               // engine braking: a + b*rpm  (Nm)
      // full-load torque curve [rpm, Nm] — linear interpolation puts the power peak at 9,250 rpm, 618 kW = 840 cv
      torqueCurve: [[1000, 420], [2000, 520], [3000, 600], [4000, 652], [5000, 690], [6000, 714], [7250, 725], [8000, 714], [9000, 650], [9250, 638], [9500, 602], [9600, 560]],
      firingOrder: '1-7-5-11-3-9-6-12-2-8-4-10',
    },
    hybrid: {
      frontMotors: 2, motorPowerKw: 125, motorTorqueNm: 240, motorRatio: 11.0, // per motor, at motor shaft
      eAxleCutoffKmh: 240,                    // front motors decouple above this speed
      batteryKwh: 2.3, regenMaxKw: 180,
      batteryPeakKw: 105,                     // pack discharge limit, the same as physics QUALIFY battKw
      systemPowerCv: 983,                     // engine 840 cv + 105 kW pack peak; the 2×125 kW motor rating is pack-limited
    },
    gearbox: {
      type: '8-speed dual-clutch',
      ratios: [4.35, 2.95, 2.18, 1.72, 1.42, 1.22, 1.08, 0.94], reverse: 3.90, final: 3.20,
      shiftTimeS: 0.09,                       // RACE mode; SPORT 0.14, WET 0.20
      efficiency: 0.92,
    },

    // ── aero (active: LD = low drag, HD = high downforce, AB = air-brake) ──
    aero: {
      frontalArea: 1.88, rho: 1.225,
      modes: {
        LD: { cd: 0.33, clA: 1.55, wingDeg: 0, balanceFront: 0.43 },
        HD: { cd: 0.42, clA: 3.45, wingDeg: 14, balanceFront: 0.40 },   // ≈1,050 kg downforce @ 250 km/h
        AB: { cd: 0.72, clA: 3.80, wingDeg: 58, balanceFront: 0.32 },   // air-brake under heavy braking > 150 km/h
      },
      balanceFront: 0.40,                      // share of downforce on the front axle (base = HD; physics blends +0.03 at LD, −0.08 at AB = the per-mode values above)
      rollingResistance: 0.012,
    },

    // ── published-style performance targets = RACE·QUALIFY figures measured by test/physics.node.mjs (0–200 5.97 s, 200–0 97.7 m), rounded ──
    targets: {
      zeroTo100s: 2.2, zeroTo200s: 6.0, topSpeedKmh: 350 /* limited */, braking100to0m: 29, braking200to0m: 98,
      maxLatG: 1.7,
    },

    // ── driver aids: steering-wheel drive-mode selector ("Selettore") and hybrid-mode selector ("e-Selettore") ──
    driveModes: ['WET', 'SPORT', 'RACE', 'CT OFF', 'ESC OFF'],   // internal ids (physics/audio/main switch on these)
    driveModeLabels: { WET: A('Wet', '雨天'), SPORT: A('Sport', '运动'), RACE: A('Race', '赛道'), 'CT OFF': A('TC OFF', '牵引力关闭'), 'ESC OFF': A('ESC OFF', '稳定控制关闭') },   // visible Selettore labels ('TC' matches the HUD lamp)
    driveModeLabelsEn: { WET: B('Wet', '雨天'), SPORT: B('Sport', '运动'), RACE: B('Race', '赛道'), 'CT OFF': B('TC OFF', '牵引力关闭'), 'ESC OFF': B('ESC OFF', '稳定控制关闭') },
    hybridModes: ['eDRIVE', 'HYBRID', 'PERFORMANCE', 'QUALIFY'],   // internal ids (physics/audio/main switch on these) — never shown
    hybridModeLabels: { eDRIVE: A('Electric', '纯电'), HYBRID: A('Hybrid', '混动'), PERFORMANCE: A('Performance', '性能'), QUALIFY: A('Qualifying', '排位') },   // visible e-Selettore labels
    hybridModeLabelsEn: { eDRIVE: B('Electric', '纯电'), HYBRID: B('Hybrid', '混动'), PERFORMANCE: B('Performance', '性能'), QUALIFY: B('Qualifying', '排位') },

    // ── paint palette (original Italian colour names; values tuned for linear-workflow PBR) ──
    paints: [
      { id: 'rosso-corsa',     name: 'Rosso Corsa',           hex: '#d40000', metallic: 0.0, flake: 0.0,  clearcoat: 1.0, roughness: 0.28 },
      { id: 'rosso-vivo',      name: 'Rosso Vivo',            hex: '#ff2800', metallic: 0.0, flake: 0.0,  clearcoat: 1.0, roughness: 0.28 },
      { id: 'rosso-brace',     name: 'Rosso Brace',           hex: '#7a0a0c', metallic: 0.55, flake: 0.6, clearcoat: 1.0, roughness: 0.32 },
      { id: 'giallo-sole',     name: 'Giallo Sole',           hex: '#f6c700', metallic: 0.0, flake: 0.0,  clearcoat: 1.0, roughness: 0.28 },
      { id: 'blu-notte',       name: 'Blu Notte',             hex: '#1a2a4f', metallic: 0.45, flake: 0.5, clearcoat: 1.0, roughness: 0.34 },
      { id: 'nero-profondo',   name: 'Nero Profondo',         hex: '#0b0c0e', metallic: 0.6, flake: 0.7,  clearcoat: 1.0, roughness: 0.30 },
      { id: 'bianco-gesso',    name: 'Bianco Gesso',          hex: '#eeece6', metallic: 0.0, flake: 0.0,  clearcoat: 1.0, roughness: 0.30 },
      { id: 'grigio-titanio',  name: 'Grigio Titanio',     hex: '#5d6166', metallic: 0.7, flake: 0.7,  clearcoat: 1.0, roughness: 0.32 },
      { id: 'verde-bosco',     name: 'Verde Bosco',           hex: '#0f2a1d', metallic: 0.4, flake: 0.5,  clearcoat: 1.0, roughness: 0.34 },
    ],
    calipers: [
      { id: 'giallo', name: 'Giallo', hex: '#f5c400' }, { id: 'rosso', name: 'Rosso', hex: '#c20a0a' },
      { id: 'nero', name: 'Nero', hex: '#141414' }, { id: 'argento', name: 'Argento', hex: '#b9bcc0' },
    ],
    rims: [
      { id: 'forged-dark', name: 'Forgiato · Grigio Corsa', hex: '#2a2c30', metalness: 0.85, roughness: 0.38 },
      { id: 'forged-diamond', name: 'Forgiato · Diamantato', hex: '#c9cdd2', metalness: 1.0, roughness: 0.18 },
      { id: 'carbon', name: 'Fibra di carbonio', hex: '#1a1a1c', metalness: 0.2, roughness: 0.35 },
      { id: 'gold', name: 'Forgiato · Oro Opaco', hex: '#ceb381', metalness: 1.0, roughness: 0.38 },
    ],
    palette: {
      rossoCorsa: '#d40000', giallo: '#fff200', accentYellow: '#ffd400', black: '#0a0a0a', tricolore: ['#009246', '#ffffff', '#ce2b37'],
    },
  };
  // derived helpers
  const d = S.dims;
  S.wheelPos = [
    { x: -d.trackF / 2, y: S.tires.front.radius, z: d.frontAxleZ, front: true, side: 'L' },
    { x: d.trackF / 2, y: S.tires.front.radius, z: d.frontAxleZ, front: true, side: 'R' },
    { x: -d.trackR / 2, y: S.tires.rear.radius, z: d.rearAxleZ, front: false, side: 'L' },
    { x: d.trackR / 2, y: S.tires.rear.radius, z: d.rearAxleZ, front: false, side: 'R' },
  ];
  S.cgZ = d.frontAxleZ + d.wheelbase * (1 - S.weightFront); // ≈ +0.228
  return S;
})();