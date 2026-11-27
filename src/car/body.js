import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';
import { SPEC } from '../spec.js';

// ════════════════════════════════ body.js (FBody) ════════════════════════════════

// FBody — 541 P exterior (original fictional design study, 541 P).  STAGE 1: shell & form · STAGE 2: lights, aero, details, badging.
//
// Surface technique: a SECTION LOFT.  Every half cross-section is a smooth curve through 12 named features
//   C centre-top · R/G/T deck/valley/tunnel · K crest · U/V upper side · M Linea di Cintura crease · S/L lower side · P sill · F floor edge
// whose (x, y) are smooth functions of the nominal station coordinate zn (monotone cubic over DESIGN keypoints,
// then Gaussian-smoothed in z).  Each section = centripetal Catmull-Rom chains (split at the crease), Gaussian-smoothed
// along the curve (curvature-continuous highlights), with a tiny fillet at the crease (crisp, not faceted).
// Stations are warped near the nose so the loft rows start on the nose outline and roll over into the bocca face.
// Openings (wheel arches, canopy / engine-glass footprints, door shut lines with real 4 mm gaps) are cut by a generic
// SDF clipper that splits triangles exactly on the curve and evaluates every new vertex ON the analytic surface
// (exact positions + normals: no staircase, no pinched normals).
// Stage 2: Fari a goccia (12 projector cells + palpebra), Fanali ad Anello, Ala Mobile, bocca vanes, Tre Bocche, Tre Feritoie,
// Presa laterale, egg-crates, diffuser, exhausts, mirrors, "541" fender numerals + tricolore tabs, "541 P" tail letters — see the STAGE 2 section.
export const FBody = (() => {
  // ════════════════════════════ DESIGN_TABLES (verbatim from DESIGN.md §2.12) ════════════════════════════
  // DESIGN_TABLES — 541 P. Car-local metres: +X right, +Y up, −Z forward, ground y=0, axle mid z=0.
  // Right-half values (mirror to −X). All tables are monotone in z; interpolate with monotone cubic Hermite (Fritsch–Carlson).
  const DESIGN_TABLES = {
    // T1 — centreline top line (z, y), nose → tail. Body + windscreen + roof + engine glass + deck.
    topLine: [
      [-2.390, 0.300], [-2.370, 0.315], [-2.330, 0.370], [-2.250, 0.420], [-2.100, 0.470], [-1.950, 0.510],
      [-1.750, 0.550], [-1.500, 0.585], [-1.340, 0.610], [-1.150, 0.680], [-1.000, 0.760], [-0.920, 0.800],
      [-0.700, 0.885], [-0.500, 0.958], [-0.300, 1.030], [-0.120, 1.090], [0.000, 1.118], [0.120, 1.130],
      [0.300, 1.122], [0.450, 1.100], [0.620, 1.060], [0.800, 1.025], [1.000, 0.990], [1.200, 0.965],
      [1.400, 0.948], [1.620, 0.935], [1.800, 0.930], [2.000, 0.928], [2.200, 0.930], [2.330, 0.940],
      [2.370, 0.947], [2.390, 0.935],
    ],
    // T2 — crest rail: pontoon crest → door shoulder → haunch crest (z, x, y).
    crest: [
      [-2.280, 0.700, 0.500], [-2.260, 0.705, 0.545], [-2.200, 0.720, 0.600], [-2.100, 0.755, 0.665],
      [-1.950, 0.790, 0.730], [-1.700, 0.810, 0.800], [-1.340, 0.820, 0.835], [-1.100, 0.830, 0.820],
      [-0.900, 0.840, 0.800], [-0.400, 0.880, 0.775], [0.000, 0.885, 0.780], [0.400, 0.900, 0.820],
      [0.800, 0.840, 0.875], [1.100, 0.840, 0.925], [1.340, 0.840, 0.940], [1.700, 0.830, 0.935],
      [2.100, 0.800, 0.920], [2.360, 0.760, 0.905],
    ],
    // T3 — plan view: maximum body half-width at any height, no mirrors (z, hw).
    plan: [
      [-2.390, 0.250], [-2.385, 0.360], [-2.370, 0.525], [-2.350, 0.600], [-2.335, 0.625], [-2.300, 0.660],
      [-2.280, 0.800], [-2.265, 0.860], [-2.240, 0.880], [-2.200, 0.895], [-2.170, 0.910], [-2.100, 0.935],
      [-2.000, 0.955], [-1.900, 0.975], [-1.750, 0.995], [-1.600, 1.006], [-1.340, 1.012], [-1.100, 1.008],
      [-1.000, 1.005], [-0.850, 0.975], [-0.600, 0.965], [-0.200, 0.955], [0.200, 0.965], [0.300, 0.975],
      [0.500, 0.985], [0.650, 0.995], [0.800, 1.005], [1.000, 1.018], [1.100, 1.020], [1.340, 1.025],
      [1.600, 1.020], [1.800, 1.000], [2.000, 0.975], [2.200, 0.945], [2.330, 0.905], [2.390, 0.880],
    ],
    // T4 — half cross-sections [x, y, tag]. Tags: C centre-top, K crest, M Linea di Cintura crease (y 0.58),
    // W widest, P sill lip, F floor edge, A arch cut (outer side ends here), G glass/canopy base edge, T tunnel floor.
    // Polylines run top-inboard → outboard → floor edge. Floor continues flat to x = 0 (see floorPlan).
    sections: {
      '-2.20': [[0, 0.437, 'C'], [0.30, 0.445], [0.48, 0.490], [0.62, 0.575], [0.72, 0.600, 'K'], [0.80, 0.580, 'M'], [0.855, 0.500], [0.883, 0.400], [0.890, 0.320, 'W'], [0.875, 0.220], [0.845, 0.150, 'P'], [0.780, 0.110, 'F']],
      '-2.00': [[0, 0.497, 'C'], [0.30, 0.510], [0.50, 0.580], [0.66, 0.685], [0.785, 0.715, 'K'], [0.90, 0.675], [0.950, 0.580, 'M'], [0.955, 0.400, 'W'], [0.930, 0.200], [0.890, 0.140, 'P'], [0.850, 0.110, 'F']],
      '-1.70': [[0, 0.557, 'C'], [0.32, 0.575], [0.50, 0.660], [0.66, 0.775], [0.81, 0.800, 'K'], [0.94, 0.750], [0.993, 0.620], [0.998, 0.580, 'M'], [0.998, 0.536, 'A']],
      '-1.34': [[0, 0.610, 'C'], [0.32, 0.625], [0.50, 0.700], [0.66, 0.800], [0.82, 0.835, 'K'], [0.95, 0.803], [0.99, 0.782], [1.012, 0.755, 'A']],
      '-1.00': [[0, 0.760, 'C'], [0.30, 0.765], [0.50, 0.785], [0.66, 0.810], [0.83, 0.820, 'K'], [0.95, 0.780], [1.000, 0.700], [1.005, 0.580, 'M'], [1.005, 0.570, 'A']],
      '-0.93': [[0, 0.795, 'C'], [0.40, 0.800], [0.66, 0.810], [0.84, 0.800, 'K'], [0.95, 0.760], [0.985, 0.660], [0.990, 0.580, 'M'], [0.900, 0.400], [0.880, 0.240], [0.890, 0.150, 'P'], [0.870, 0.105, 'F']],
      '-0.70': [[0.74, 0.800, 'G'], [0.856, 0.790, 'K'], [0.940, 0.720], [0.965, 0.580, 'M'], [0.830, 0.400], [0.835, 0.240], [0.890, 0.150, 'P'], [0.870, 0.105, 'F']],
      '-0.20': [[0.74, 0.800, 'G'], [0.885, 0.775, 'K'], [0.945, 0.700], [0.955, 0.580, 'M'], [0.835, 0.410], [0.845, 0.240], [0.890, 0.150, 'P'], [0.870, 0.105, 'F']],
      '0.30': [[0.73, 0.830, 'G'], [0.896, 0.810, 'K'], [0.960, 0.720], [0.972, 0.580, 'M'], [0.870, 0.420], [0.870, 0.240], [0.900, 0.150, 'P'], [0.880, 0.105, 'F']],
      '0.65': [[0.465, 1.025, 'G'], [0.540, 0.960], [0.600, 0.880], [0.640, 0.860, 'T'], [0.840, 0.860, 'K'], [0.960, 0.800], [0.993, 0.700], [0.995, 0.580, 'M'], [0.990, 0.400], [0.950, 0.240], [0.920, 0.150, 'P'], [0.880, 0.105, 'F']],
      '1.00': [[0.500, 0.965, 'G'], [0.560, 0.920], [0.660, 0.880, 'T'], [0.720, 0.885], [0.840, 0.905, 'K'], [0.970, 0.840], [1.017, 0.720], [1.018, 0.625, 'A']],
      '1.34': [[0.520, 0.930, 'G'], [0.580, 0.915], [0.660, 0.900, 'T'], [0.720, 0.905], [0.840, 0.940, 'K'], [0.970, 0.880], [1.025, 0.795, 'A']],
      '1.80': [[0, 0.930, 'C'], [0.45, 0.930], [0.70, 0.940], [0.830, 0.935, 'K'], [0.960, 0.860], [1.000, 0.720, 'W'], [0.995, 0.580, 'M'], [0.970, 0.400], [0.920, 0.240], [0.700, 0.150, 'F']],
      '2.20': [[0, 0.930, 'C'], [0.62, 0.930], [0.800, 0.920, 'K'], [0.910, 0.860], [0.945, 0.720, 'W'], [0.940, 0.580, 'M'], [0.910, 0.420], [0.850, 0.300], [0.700, 0.270, 'F']],
      '2.37': [[0, 0.947, 'C'], [0.60, 0.945], [0.760, 0.905, 'K'], [0.860, 0.840], [0.885, 0.700, 'W'], [0.880, 0.580, 'M'], [0.855, 0.420], [0.800, 0.360, 'F']],
    },
    // Nose face (front view outline, projected — NOT a planar section). Face depth z_face(x) below.
    noseFace: {
      outline: [[0, 0.315], [0.30, 0.318], [0.50, 0.310], [0.60, 0.270], [0.63, 0.200], [0.60, 0.130], [0.45, 0.100], [0, 0.100]],
      zFace: [[0, -2.370], [0.30, -2.368], [0.45, -2.362], [0.52, -2.352], [0.58, -2.338], [0.62, -2.320], [0.63, -2.300]],
      mouth: { cy: 0.205, a: 0.52, b: 0.078, recess: 0.12 },
      pontoneInlet: { x0: 0.62, x1: 0.86, y0: 0.14, y1: 0.34, zFace: -2.27, depth: 0.25 },
      pontoonNoseZ: -2.28,
    },
    // Lower line
    floorPlan: [ // (z, half-width of the flat floor / diffuser at y = floorY)
      [-2.39, 0.62], [-2.10, 0.62], [-1.80, 0.50], [-0.93, 0.50], [-0.90, 0.87], [0.90, 0.87], [0.93, 0.58],
      [1.75, 0.58], [1.90, 0.70], [2.39, 0.70],
    ],
    floorY: 0.100,
    splitter: { y0: 0.100, y1: 0.112, lipAhead: 0.020, halfWidth: 0.62, endPlateTopY: 0.16 },
    sill: { z0: -0.93, z1: 0.91, y0: 0.12, y1: 0.20, xOuter: 0.90 },
    // round 3: exit lowered 0.36 → 0.28 (a satin exit header closes it up to the Kamm face's lower edge, y 0.36), so the
    // strakes stay short and the exit reads as a framed dark mouth from the chase camera instead of a row of hanging blades
    diffuserRoof: [[1.45, 0.10], [1.75, 0.14], [2.00, 0.19], [2.20, 0.235], [2.39, 0.28]],
    diffuserStrakesX: [0.22, 0.44],
    kamm: { z: 2.39, yTop: 0.947, yBottom: 0.36, halfWidth: 0.88, cornerR: 0.06, concave: 0.03 },
    // Arches & tyres (from SPEC)
    arches: {
      front: { z: -1.34, y: 0.35, r: 0.405, lipHalfWidth: 1.012, lip: 0.008, tub: { profile: [[0.55, 0.36], [0.70, 0.44], [0.86, 0.44], [0.96, 0.425], [1.004, 0.415]] } }, // tub radius vs x (liner meets the inside of the lip)
      rear: { z: 1.34, y: 0.37, r: 0.425, lipHalfWidth: 1.025, lip: 0.008, tub: { profile: [[0.60, 0.45], [0.66, 0.46], [0.92, 0.46], [1.017, 0.433]] } },
    },
    // Greenhouse (canopy loft z −0.92 … 0.62)
    greenhouse: {
      screenBase: [[0, 0.80, -0.920], [0.30, 0.80, -0.906], [0.50, 0.80, -0.881], [0.72, 0.80, -0.840]],
      header: [[0, 1.090, -0.120], [0.30, 1.080, -0.100], [0.53, 1.055, -0.040]],
      aPillar: [[0.74, 0.80, -0.86], [0.69, 0.86, -0.62], [0.62, 0.95, -0.36], [0.53, 1.055, -0.04]],
      screenSections: { '-0.70': [[0, 0.885], [0.40, 0.870], [0.62, 0.845], [0.70, 0.830]], '-0.30': [[0, 1.030], [0.30, 1.020], [0.50, 0.990], [0.60, 0.975]] },
      roofSections: { '0.12': [[0, 1.130], [0.25, 1.120], [0.40, 1.100], [0.52, 1.060]], '0.45': [[0, 1.100], [0.30, 1.090], [0.50, 1.050]] },
      roofRail: [[0.53, 1.055, -0.04], [0.52, 1.060, 0.12], [0.51, 1.055, 0.30], [0.52, 1.052, 0.40]],
      belt: [[0.74, 0.80, -0.86], [0.74, 0.80, -0.20], [0.73, 0.83, 0.30], [0.64, 0.88, 0.50]],
      dloTip: [0.64, 0.88, 0.50],
      roofEnd: [0, 1.060, 0.620],
      fritWidth: 0.025, pillarWidth: 0.050,
    },
    // Engine glass + buttresses
    engineGlass: {
      z0: 0.62, z1: 1.62, halfWidth: [[0.62, 0.46], [1.00, 0.50], [1.25, 0.52], [1.62, 0.48]], crown: [[0.62, 0.025], [1.25, 0.025], [1.62, 0.012]], endRadius: 0.10, // crown = centre height above edge
      vents: { d: 0.055, rows: [{ x: 0.19, z: [0.85, 0.97, 1.09, 1.21, 1.33, 1.45] }, { x: 0.29, z: [0.91, 1.03, 1.15, 1.27, 1.39, 1.51] }] },
    },
    buttressSpine: [[0.52, 1.055, 0.40], [0.56, 1.040, 0.70], [0.62, 1.000, 1.05], [0.67, 0.965, 1.40], [0.71, 0.940, 1.75], [0.74, 0.930, 1.95]],
    buttressSection: { width: 0.055, height: 0.090 },
    tunnelFloor: [[0.62, 0.860, 0.50], [0.64, 0.860, 0.65], [0.66, 0.880, 1.00], [0.66, 0.900, 1.34], [0.70, 0.905, 1.60]],
    galleriaIntake: { z0: 0.72, z1: 0.95, x0: 0.58, x1: 0.70 },
    // Doors (right; mirror for left)
    door: {
      hinge: [0.72, 0.98, -0.88], axisRight: [-0.26, 0.42, 0.87], openDeg: 75,
      outline: [ // closed loop on the skin, right door
        [0.74, 0.80, -0.86], [0.69, 0.86, -0.62], [0.62, 0.95, -0.36], [0.53, 1.055, -0.04], // along A-pillar rear edge
        [0.36, 1.100, -0.02], [0.36, 1.120, 0.34], [0.51, 1.055, 0.34], // roof strip
        [0.60, 0.950, 0.46], [0.66, 0.880, 0.52], [0.88, 0.835, 0.52], // sail / shoulder
        [0.980, 0.620, 0.44], [0.980, 0.580, 0.42], [0.888, 0.400, 0.42], [0.875, 0.215, 0.42], // rear edge (scallop, then just above the sill blade)
        [0.855, 0.215, -0.85], [0.860, 0.400, -0.85], [0.975, 0.580, -0.85], [0.880, 0.790, -0.86], // bottom edge y 0.215, front edge
      ],
    },
    sideIntake: { z0: 0.55, z1: 0.90, y0: 0.26, y1: 0.58, recessX: 0.62 },
    scallop: [[-0.93, 0.900], [-0.85, 0.860], [-0.70, 0.830], [-0.45, 0.830], [-0.20, 0.835], [0.05, 0.850], [0.30, 0.870], [0.50, 0.900]], // (z, x at y 0.40)
    crease: { y: 0.58, chamfer: 0.004, z0: -2.22, z1: 2.39 },
    // Wing (Ala Mobile)
    wing: { span: 1.28, chord: 0.28, le: 1.99, te: 2.27, pivotZ: 2.06, topY: 0.928, recess: { z0: 1.975, z1: 2.285, halfWidth: 0.645 }, armsX: 0.34, liftMax: 0.14,
      modes: { LD: { deploy: 0.0, deg: 0 }, HD: { deploy: 0.7, deg: 14 }, AB: { deploy: 1.0, deg: 58 } } },
    exhausts: [{ x: -0.13, y: 0.52, z: 2.345 }, { x: 0.13, y: 0.52, z: 2.345 }],
    rings: { y: 0.76, x: [0.50, 0.70], z: 2.39, R: 0.065, tube: 0.005 },
  };
  const DT = DESIGN_TABLES;

  // ════════════════════════════ math helpers ════════════════════════════
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const lerp = (a, b, t) => a + (b - a) * t;
  const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const PI = Math.PI;
  const FRIT_PITCH = 0.0028; // ceramic frit halftone cell (m), measured on the glass surface

  // Fritsch–Carlson monotone cubic Hermite (DESIGN §2.12). pts: [[x, y], …] sorted by x.
  function mono(pts) {
    const n = pts.length, xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    if (n === 1) return () => ys[0];
    const d = [], m = new Array(n);
    for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    for (let i = 0; i < n - 1; i++) {
      if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
      const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
      if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
    }
    return (x) => {
      if (x <= xs[0]) return ys[0]; if (x >= xs[n - 1]) return ys[n - 1];
      let lo = 0, hi = n - 1; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] > x) hi = mid; else lo = mid; }
      const i = lo, h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
      return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
    };
  }
  // Bake a monotone table into a 1 mm lookup and Gaussian-smooth it (sigma may vary with z) → C∞-ish parameter curves.
  const BAKE_A = -2.46, BAKE_B = 2.46, BAKE_H = 0.001;
  function bake(pts, sigmaFn) {
    const f = mono(pts), n = Math.round((BAKE_B - BAKE_A) / BAKE_H) + 1;
    const raw = new Float64Array(n);
    for (let i = 0; i < n; i++) raw[i] = f(BAKE_A + i * BAKE_H);
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const s = sigmaFn(BAKE_A + i * BAKE_H) / BAKE_H;
      if (s < 0.6) { out[i] = raw[i]; continue; }
      const R = Math.ceil(3 * s); let acc = 0, ws = 0;
      for (let k = -R; k <= R; k++) { const j = clamp(i + k, 0, n - 1); const w = Math.exp(-0.5 * k * k / (s * s)); acc += w * raw[j]; ws += w; }
      out[i] = acc / ws;
    }
    return (z) => {
      const t = (z - BAKE_A) / BAKE_H;
      if (t <= 0) return out[0]; if (t >= n - 1) return out[n - 1];
      const i = t | 0, fr = t - i; return out[i] + (out[i + 1] - out[i]) * fr;
    };
  }
  const v3 = {
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
    dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    len: (a) => Math.hypot(a[0], a[1], a[2]),
    norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
    lerp: (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
  };
  // signed distance to a closed 2D polygon (negative inside)
  function sdPoly(px, py, poly) {
    let d = Infinity, inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const ax = poly[j][0], ay = poly[j][1], bx = poly[i][0], by = poly[i][1];
      const ex = bx - ax, ey = by - ay, wx = px - ax, wy = py - ay;
      const t = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey || 1e-12), 0, 1);
      const dx = wx - ex * t, dy = wy - ey * t; const dd = dx * dx + dy * dy; if (dd < d) d = dd;
      if ((ay > py) !== (by > py) && px < ax + (py - ay) * ex / (ey || 1e-12)) inside = !inside;
    }
    return inside ? -Math.sqrt(d) : Math.sqrt(d);
  }
  // round the corners of a closed polygon with radius r (quadratic-Bezier arcs)
  function roundPoly(pts, rFn) {
    const out = [], n = pts.length;
    for (let i = 0; i < n; i++) {
      const p = pts[i], a = pts[(i + n - 1) % n], b = pts[(i + 1) % n];
      const l1 = Math.hypot(p[0] - a[0], p[1] - a[1]), l2 = Math.hypot(b[0] - p[0], b[1] - p[1]);
      const e1 = [(p[0] - a[0]) / l1, (p[1] - a[1]) / l1], e2 = [(b[0] - p[0]) / l2, (b[1] - p[1]) / l2];
      const cosT = clamp(-(e1[0] * e2[0] + e1[1] * e2[1]), -1, 1), th = Math.acos(cosT);
      const r = typeof rFn === 'function' ? rFn(i) : rFn;
      if (r <= 0 || th > PI * 0.97) { out.push(p); continue; }
      const L = Math.min(r / Math.tan(th / 2), 0.45 * l1, 0.45 * l2);
      const s = [p[0] - e1[0] * L, p[1] - e1[1] * L], e = [p[0] + e2[0] * L, p[1] + e2[1] * L];
      for (let k = 0; k <= 6; k++) { const t = k / 6, u = 1 - t; out.push([u * u * s[0] + 2 * u * t * p[0] + t * t * e[0], u * u * s[1] + 2 * u * t * p[1] + t * t * e[1]]); }
    }
    return out;
  }

  // ════════════════════════════ design curves ════════════════════════════
  const zN = SPEC.dims.noseZ, zT = SPEC.dims.tailZ;
  const topLine = mono(DT.topLine);
  const planHW = mono(DT.plan);
  const crestX = mono(DT.crest.map(c => [c[0], c[1]])), crestY = mono(DT.crest.map(c => [c[0], c[2]]));
  const zFaceFn = mono(DT.noseFace.zFace);
  const diffRoof = mono(DT.diffuserRoof);
  const floorPlanFn = (z) => { const t = DT.floorPlan; for (let i = 0; i < t.length - 1; i++) if (z <= t[i + 1][0]) return lerp(t[i][1], t[i + 1][1], clamp((z - t[i][0]) / (t[i + 1][0] - t[i][0]), 0, 1)); return t[t.length - 1][1]; };
  const AF = DT.arches.front, AR = DT.arches.rear;
  const WP = SPEC.wheelPos;
  // arch centres/radii straight from SPEC (the DESIGN block mirrors them)
  const ARCH = [
    { z: WP[0].z, y: WP[0].y, r: SPEC.pkg.archRadiusF, prof: AF.tub.profile, lip: AF.lipHalfWidth },
    { z: WP[2].z, y: WP[2].y, r: SPEC.pkg.archRadiusR, prof: AR.tub.profile, lip: AR.lipHalfWidth },
  ];

  // ── feature keypoints [zn, x, y] (right half). DESIGN sections/tables → features; hidden (trimmed) regions carry
  //    smooth stand-in values so the surface stays fair where it is cut. K = T2 crest; C = T1 top line where visible.
  //    R and T from the nose to z −1.70 are re-faired (minimum curvature variation, 5 cm keypoints): the old nose drops
  //    rebounded in curvature at z −2.25 / −2.20. G's nose rise is built from R below (after baking).
  const FK = {
    R: [[-2.39, 0.300, 0.316], [-2.35, 0.300, 0.358], [-2.30, 0.300, 0.3951], [-2.25, 0.300, 0.4229], [-2.20, 0.300, 0.4437], [-2.15, 0.300, 0.4613], [-2.10, 0.300, 0.4782], [-2.05, 0.300, 0.4947], [-2.00, 0.300, 0.5099], [-1.95, 0.3015, 0.5232], [-1.90, 0.3052, 0.5352], [-1.85, 0.310, 0.5461], [-1.80, 0.3148, 0.5564], [-1.75, 0.3185, 0.5659], [-1.70, 0.320, 0.575], [-1.34, 0.320, 0.625], [-1.00, 0.300, 0.765], [-0.93, 0.300, 0.798], [-0.80, 0.340, 0.800], [-0.20, 0.400, 0.801], [0.30, 0.400, 0.833], [0.45, 0.430, 0.935], [0.62, 0.460, 1.035], [0.65, 0.465, 1.030], [0.80, 0.480, 1.000], [1.00, 0.500, 0.966], [1.25, 0.520, 0.937], [1.40, 0.515, 0.928], [1.62, 0.480, 0.926], [1.80, 0.450, 0.930], [2.00, 0.420, 0.929], [2.20, 0.400, 0.930], [2.33, 0.370, 0.940], [2.37, 0.350, 0.946], [2.39, 0.350, 0.944]],
    G: [[-2.39, 0.480, 0.313], [-2.37, 0.480, 0.330], [-2.35, 0.480, 0.352], [-2.30, 0.480, 0.405], [-2.25, 0.480, 0.452], [-2.20, 0.480, 0.488], [-2.00, 0.500, 0.580], [-1.70, 0.500, 0.660], [-1.34, 0.500, 0.700], [-1.15, 0.540, 0.748], [-1.00, 0.600, 0.797], [-0.93, 0.680, 0.809], [-0.86, 0.740, 0.801], [-0.20, 0.740, 0.800], [0.30, 0.730, 0.830], [0.50, 0.655, 0.872], [0.62, 0.560, 0.945], [0.65, 0.560, 0.935], [1.00, 0.570, 0.916], [1.34, 0.580, 0.915], [1.60, 0.600, 0.922], [1.80, 0.600, 0.935], [2.00, 0.580, 0.931], [2.20, 0.550, 0.930], [2.37, 0.500, 0.946], [2.39, 0.500, 0.944]],
    T: [[-2.39, 0.600, 0.360], [-2.37, 0.603, 0.415], [-2.35, 0.606, 0.445], [-2.30, 0.612, 0.496], [-2.25, 0.616, 0.5374], [-2.20, 0.620, 0.5729], [-2.15, 0.6302, 0.603], [-2.10, 0.6435, 0.6316], [-2.05, 0.6551, 0.6595], [-2.00, 0.660, 0.6846], [-1.95, 0.660, 0.7057], [-1.90, 0.660, 0.7236], [-1.85, 0.660, 0.7392], [-1.80, 0.660, 0.753], [-1.75, 0.660, 0.7648], [-1.70, 0.660, 0.775], [-1.34, 0.660, 0.800], [-1.15, 0.680, 0.812], [-1.00, 0.720, 0.815], [-0.93, 0.770, 0.806], [-0.86, 0.795, 0.800], [-0.70, 0.800, 0.797], [-0.20, 0.815, 0.790], [0.30, 0.815, 0.822], [0.50, 0.700, 0.862], [0.65, 0.640, 0.860], [1.00, 0.660, 0.880], [1.34, 0.660, 0.900], [1.60, 0.700, 0.905], [1.80, 0.720, 0.938], [2.00, 0.700, 0.932], [2.20, 0.680, 0.928], [2.37, 0.640, 0.938], [2.39, 0.640, 0.936]],
    K: [[-2.39, 0.700, 0.400], [-2.37, 0.705, 0.470], [-2.35, 0.708, 0.510], [-2.32, 0.711, 0.545], [-2.28, 0.715, 0.575], [-2.20, 0.725, 0.618], ...DT.crest.slice(3), [2.39, 0.752, 0.898]],
    U: [[-2.39, 0.770, 0.395], [-2.37, 0.770, 0.455], [-2.35, 0.770, 0.495], [-2.32, 0.769, 0.530], [-2.28, 0.770, 0.560], [-2.20, 0.790, 0.605], [-2.10, 0.848, 0.640], [-2.00, 0.900, 0.675], [-1.70, 0.940, 0.750], [-1.34, 0.972, 0.800], [-1.00, 0.950, 0.780], [-0.93, 0.950, 0.760], [-0.70, 0.940, 0.720], [-0.20, 0.945, 0.700], [0.30, 0.960, 0.720], [0.65, 0.960, 0.800], [1.00, 0.970, 0.840], [1.34, 0.982, 0.878], [1.80, 0.960, 0.860], [2.20, 0.910, 0.860], [2.37, 0.860, 0.840], [2.39, 0.857, 0.837]],
    V: [[-2.39, 0.812, 0.380], [-2.37, 0.822, 0.430], [-2.35, 0.822, 0.465], [-2.32, 0.819, 0.505], [-2.28, 0.819, 0.540], [-2.20, 0.835, 0.594], [-2.10, 0.885, 0.615], [-2.00, 0.935, 0.630], [-1.70, 0.993, 0.620], [-1.34, 1.022, 0.735], [-1.00, 1.002, 0.700], [-0.93, 0.985, 0.660], [-0.70, 0.962, 0.640], [-0.20, 0.953, 0.640], [0.30, 0.970, 0.645], [0.65, 0.993, 0.700], [1.00, 1.017, 0.720], [1.34, 1.0305, 0.775], [1.80, 1.000, 0.720], [2.20, 0.945, 0.720], [2.37, 0.885, 0.700], [2.39, 0.882, 0.700]],
    M: [[-2.39, 0.836, 0.335], [-2.37, 0.845, 0.380], [-2.35, 0.845, 0.410], [-2.32, 0.840, 0.450], [-2.28, 0.836, 0.500], [-2.20, 0.847, 0.580], [-2.10, 0.897, 0.580], [-2.00, 0.950, 0.580], [-1.70, 0.998, 0.580], [-1.34, 1.012, 0.580], [-1.00, 1.005, 0.580], [-0.93, 0.990, 0.580], [-0.70, 0.965, 0.580], [-0.20, 0.955, 0.580], [0.30, 0.972, 0.580], [0.65, 0.995, 0.580], [1.00, 1.018, 0.580], [1.34, 1.025, 0.580], [1.80, 0.995, 0.580], [2.20, 0.940, 0.580], [2.37, 0.880, 0.580], [2.39, 0.877, 0.580]],
    S: [[-2.39, 0.852, 0.280], [-2.37, 0.874, 0.292], [-2.35, 0.883, 0.310], [-2.28, 0.887, 0.360], [-2.20, 0.892, 0.400], [-2.10, 0.925, 0.400], [-2.00, 0.955, 0.400], [-1.70, 0.990, 0.400], [-1.34, 1.000, 0.400], [-1.00, 0.970, 0.400], [-0.93, 0.900, 0.400], [-0.85, 0.860, 0.400], [-0.70, 0.830, 0.400], [-0.45, 0.830, 0.400], [-0.20, 0.835, 0.400], [0.05, 0.850, 0.400], [0.30, 0.870, 0.400], [0.50, 0.905, 0.400], [0.65, 0.955, 0.400], [0.85, 0.990, 0.400], [1.00, 1.000, 0.400], [1.34, 1.000, 0.400], [1.80, 0.950, 0.400], [2.20, 0.888, 0.400], [2.37, 0.842, 0.420], [2.39, 0.840, 0.420]],
    L: [[-2.39, 0.846, 0.195], [-2.37, 0.868, 0.200], [-2.30, 0.880, 0.215], [-2.20, 0.884, 0.240], [-2.10, 0.915, 0.240], [-2.00, 0.935, 0.240], [-1.70, 0.960, 0.240], [-1.00, 0.930, 0.240], [-0.93, 0.880, 0.240], [-0.70, 0.835, 0.240], [-0.20, 0.845, 0.240], [0.30, 0.870, 0.240], [0.50, 0.890, 0.240], [0.65, 0.925, 0.240], [0.85, 0.950, 0.240], [1.00, 0.960, 0.240], [1.34, 0.950, 0.240], [1.80, 0.920, 0.240], [2.00, 0.895, 0.262], [2.20, 0.850, 0.300], [2.37, 0.830, 0.385], [2.39, 0.828, 0.385]],
    P: [[-2.39, 0.815, 0.128], [-2.37, 0.832, 0.133], [-2.30, 0.842, 0.142], [-2.20, 0.848, 0.150], [-2.10, 0.875, 0.145], [-2.00, 0.890, 0.140], [-1.70, 0.900, 0.140], [-0.93, 0.890, 0.150], [0.30, 0.900, 0.150], [0.65, 0.920, 0.150], [1.00, 0.900, 0.150], [1.34, 0.850, 0.160], [1.80, 0.800, 0.175], [2.00, 0.780, 0.212], [2.20, 0.770, 0.280], [2.37, 0.812, 0.366], [2.39, 0.812, 0.366]],
    F: [[-2.39, 0.770, 0.110], [-2.30, 0.778, 0.110], [-2.20, 0.785, 0.110], [-2.00, 0.850, 0.110], [-0.93, 0.870, 0.105], [0.30, 0.880, 0.105], [0.65, 0.880, 0.105], [1.34, 0.760, 0.130], [1.80, 0.700, 0.150], [2.00, 0.700, 0.200], [2.20, 0.700, 0.270], [2.37, 0.800, 0.360], [2.39, 0.800, 0.360]],
  };
  // (F at the nose: y 0.110 = the face's lower edge, so nose and pontoon share one skirt line down to the splitter)
  // centre-top y: T1 where visible; hidden cabin / engine-glass spans get fair stand-ins (they are trimmed away)
  const CY = [[-2.39, 0.316], [-2.35, 0.360], [-2.30, 0.393], [-2.25, 0.421], [-2.20, 0.438], [-2.10, 0.470], [-1.95, 0.510], [-1.75, 0.550], [-1.50, 0.585], [-1.34, 0.610], [-1.15, 0.680], [-1.00, 0.760], [-0.92, 0.800], [-0.80, 0.801], [-0.40, 0.802], [0.00, 0.806], [0.25, 0.830], [0.45, 0.930], [0.62, 1.030], [0.80, 0.998], [1.00, 0.965], [1.20, 0.942], [1.40, 0.931], [1.62, 0.935], [1.80, 0.930], [2.00, 0.928], [2.20, 0.930], [2.33, 0.940], [2.37, 0.947], [2.39, 0.944]];
  const FEAT = ['C', 'R', 'G', 'T', 'K', 'U', 'V', 'M', 'S', 'L', 'P', 'F'];
  const FAIR = { feats: ['C', 'R', 'G', 'T'], sigma: 0.04, sec: 0.04, z0: -2.25, z1: -0.95, ramp: 0.15 };
  // z-smoothing: tight at nose / tail (sharp transitions), 20 mm elsewhere
  const sigmaZ = (z) => {
    const ends = sstep(-2.36, -2.25, z) * (1 - sstep(2.27, 2.35, z));
    const mid = sstep(-0.90, -0.70, z) * (1 - sstep(0.55, 0.80, z));  // long door / shoulder span: fair harder
    const base = 0.003 + ends * (0.019 + 0.030 * mid);
    const nose = z < -2.1 ? 0.004 + 0.009 * sstep(-2.392, -2.362, z) : 0;   // fair the pontoon roll-up (no knot kinks)
    return Math.max(base, nose);
  };
  // valley bonnet (between the pontoon crests): the rows C…T are faired harder over the front deck, where 20 mm of
  // smoothing left wobbles that broke the bonnet reflections into closed islands
  const DECK = new Set(FAIR.feats);
  // (built from C2 smoothersteps: a kink in sigma(z) — as from a max() of two terms — prints a curvature spike into the
  // smoothed row. Same levels as max(sigmaZ, 40 mm ramp); plain sigmaZ from −0.95 on.)
  const s5 = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * t * (10 + t * (6 * t - 15)); };
  const sigmaDeck = (z) => z > FAIR.z1 ? sigmaZ(z) : 0.004 + 0.009 * s5(-2.392, -2.362, z) + 0.009 * s5(-2.31, FAIR.z0, z)
    + (FAIR.sigma - 0.022) * (s5(FAIR.z0, FAIR.z0 + FAIR.ramp, z) - s5(FAIR.z1 - FAIR.ramp, FAIR.z1, z));
  const fx = {}, fy = {};
  for (const k of FEAT) {
    const sg = DECK.has(k) ? sigmaDeck : sigmaZ;
    if (k === 'C') { fx.C = () => 0; fy.C = bake(CY, sg); continue; }
    fx[k] = bake(FK[k].map(p => [p[0], p[1]]), sg);
    fy[k] = bake(FK[k].map(p => [p[0], p[2]]), sg);
  }
  // Nose valley (z < −1.95): G rises off R by D(z) = D∞ − (D∞ − D0)·e^(−(z − zN)/λ), so the R→G twist is largest at the
  // face and decays monotonically. The table's G (level with R, even below it, to z −2.33 and then rising fast) put a
  // twist bump at z ≈ −2.25 that bent the EROE bonnet highlight into a Z. Blends back into the table by z −1.95.
  {
    const G0 = fy.G, R = fy.R, lam = 0.3, zB = -1.95, d0 = G0(zN) - R(zN), e = Math.exp(-(zB - zN) / lam);
    const Dinf = (G0(zB) - R(zB) - d0 * e) / (1 - e);
    fy.G = (z) => z >= zB ? G0(z) : lerp(R(z) + Dinf - (Dinf - d0) * Math.exp(-(z - zN) / lam), G0(z), s5(zB - 0.12, zB, z));
  }
  const creaseR = () => DT.crease.chamfer; // constant 4 mm; the crease fades in by angle (M on the V–S chord at the nose)

  // ════════════════════════════ section model ════════════════════════════
  // dense Catmull-Rom samples per span: chain 1 (C-R, R-G, G-T, T-K, K-U, U-V, V-M), chain 2 (M-S, S-L, L-P, P-F)
  const SPAN = [34, 24, 20, 20, 18, 12, 16, 20, 18, 12, 8];
  // output v-grid: 12 segments between 13 boundaries [C R G T K U V A B S L P F] (A/B = crease fillet ends)
  const SEGN = [13, 11, 10, 13, 11, 7, 9, 4, 10, 8, 7, 4]; // valley / scallop spans are gentle: 20–25 mm is plenty (analytic normals)
  const NSEG = 12, V_K = 4, V_G = 2, V_A = 7, V_B = 8;
  const VGRID = (() => { const v = []; for (let s = 0; s < NSEG; s++) for (let k = 0; k < SEGN[s]; k++) v.push(s + k / SEGN[s]); v.push(NSEG); return v; })();
  const ZW = -1.90;                              // nose warp blends out here
  // front face surface z(x): DESIGN z_face for the bocca, curving back into the pontoon noses (Pontone face ≈ −2.28)
  const zfFace = mono([[0, -2.370], [0.30, -2.368], [0.45, -2.362], [0.52, -2.352], [0.58, -2.338], [0.62, -2.318], [0.66, -2.296], [0.70, -2.285], [0.80, -2.281], [0.95, -2.278]]);
  // loft rows start ON the face: z of station 0 per feature boundary [C R G T K U V A B S L P F]
  const FACE_LEAN = 0.0; // pontoon faces rake back toward the top (m of z per m of y)
  const zfXY = (x, y) => zfFace(x) + FACE_LEAN * sstep(0.60, 0.70, x) * Math.max(0, y - 0.11);
  const ZFRONT = [0, 1, 2, 3, 4, 5, 6, 7, 7, 8, 9, 10, 11].map(i => zfXY(fx[FEAT[i]](zN), fy[FEAT[i]](zN)));
  const RN = 0.018, RT = 0.008;                   // nose / tail roll-over radii
  // nose roll-over radius per section position: 18 mm over the top, opening to 28 mm down the pontoon flank (a soft
  // leading edge instead of a blade in front of the inlet), none on the lower skirt, whose edge sits on the splitter
  const rnV = (v) => (RN + 0.010 * sstep(4.6, 6.2, v)) * (1 - sstep(10.9, 11.9, v));

  function crSpan(P0, P1, P2, P3, n, X, Y, off) {
    const d01 = Math.sqrt(Math.hypot(P1[0] - P0[0], P1[1] - P0[1])) || 1e-4;
    const d12 = Math.sqrt(Math.hypot(P2[0] - P1[0], P2[1] - P1[1])) || 1e-4;
    const d23 = Math.sqrt(Math.hypot(P3[0] - P2[0], P3[1] - P2[1])) || 1e-4;
    const t0 = 0, t1 = d01, t2 = t1 + d12, t3 = t2 + d23;
    for (let k = 0; k < n; k++) {
      const t = t1 + (t2 - t1) * k / n;
      const a1x = ((t1 - t) * P0[0] + (t - t0) * P1[0]) / (t1 - t0), a1y = ((t1 - t) * P0[1] + (t - t0) * P1[1]) / (t1 - t0);
      const a2x = ((t2 - t) * P1[0] + (t - t1) * P2[0]) / (t2 - t1), a2y = ((t2 - t) * P1[1] + (t - t1) * P2[1]) / (t2 - t1);
      const a3x = ((t3 - t) * P2[0] + (t - t2) * P3[0]) / (t3 - t2), a3y = ((t3 - t) * P2[1] + (t - t2) * P3[1]) / (t3 - t2);
      const b1x = ((t2 - t) * a1x + (t - t0) * a2x) / (t2 - t0), b1y = ((t2 - t) * a1y + (t - t0) * a2y) / (t2 - t0);
      const b2x = ((t3 - t) * a2x + (t - t1) * a3x) / (t3 - t1), b2y = ((t3 - t) * a2y + (t - t1) * a3y) / (t3 - t1);
      X[off + k] = ((t2 - t) * b1x + (t - t1) * b2x) / (t2 - t1);
      Y[off + k] = ((t2 - t) * b1y + (t - t1) * b2y) / (t2 - t1);
    }
  }
  // Gaussian smoothing along a chain with a PHYSICAL radius (weights by arc length, not sample index) so every span is
  // faired equally. startMode: 'mirror' (x→−x, symmetric centreline) | 'fixed' (odd extension keeps point + tangent); end fixed.
  function smoothChain(X, Y, startMode, sigma, sigmaAt = null) { // sigmaAt(arc) → per-point radius (optional)
    const n = X.length, S = new Float64Array(n);
    for (let i = 1; i < n; i++) S[i] = S[i - 1] + Math.hypot(X[i] - X[i - 1], Y[i] - Y[i - 1]);
    const L = S[n - 1], m = n - 1, N3 = 3 * n - 2;
    // extended arrays over indices −m … 2m (offset m)
    const EX = new Float64Array(N3), EY = new Float64Array(N3), ES = new Float64Array(N3);
    for (let i = -m; i <= 2 * m; i++) {
      let x, y, sv;
      if (i < 0) { const k = -i; if (startMode === 'mirror') { x = -X[k]; y = Y[k]; } else { x = 2 * X[0] - X[k]; y = 2 * Y[0] - Y[k]; } sv = -S[k]; }
      else if (i > m) { const k = 2 * m - i; x = 2 * X[m] - X[k]; y = 2 * Y[m] - Y[k]; sv = 2 * L - S[k]; }
      else { x = X[i]; y = Y[i]; sv = S[i]; }
      EX[i + m] = x; EY[i + m] = y; ES[i + m] = sv;
    }
    const ox = new Float64Array(n), oy = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const c = i + m, si = S[i], sg = sigmaAt ? sigmaAt(si) : sigma, inv = 1 / (2 * sg * sg), lim = 9 * sg * sg;
      let ax = EX[c], ay = EY[c], ws = 1;
      for (let j = c - 1; j >= 0; j--) { const d = ES[j] - si, d2 = d * d; if (d2 > lim) break; const w = Math.exp(-d2 * inv); ax += w * EX[j]; ay += w * EY[j]; ws += w; }
      for (let j = c + 1; j < N3; j++) { const d = ES[j] - si, d2 = d * d; if (d2 > lim) break; const w = Math.exp(-d2 * inv); ax += w * EX[j]; ay += w * EY[j]; ws += w; }
      ox[i] = ax / ws; oy[i] = ay / ws;
    }
    if (startMode !== 'mirror') { ox[0] = X[0]; oy[0] = Y[0]; } else ox[0] = 0;
    ox[m] = X[m]; oy[m] = Y[m];
    X.set(ox); Y.set(oy);
  }
  function featuresAt(zn) { const f = new Array(12); for (let i = 0; i < 12; i++) { const k = FEAT[i]; f[i] = [fx[k](zn), fy[k](zn)]; } return f; }

  function buildSection(zn) {
    const f = featuresAt(zn);
    // chain 1: C..M with phantom mirror start (horizontal tangent at the centreline) and linear phantom end
    const c1 = f.slice(0, 8), c2 = f.slice(7);
    const n1 = SPAN.slice(0, 7).reduce((a, b) => a + b, 0) + 1, n2 = SPAN.slice(7).reduce((a, b) => a + b, 0) + 1;
    const X1 = new Float64Array(n1), Y1 = new Float64Array(n1), X2 = new Float64Array(n2), Y2 = new Float64Array(n2);
    const ext1 = [[-c1[1][0], c1[1][1]], ...c1, [2 * c1[7][0] - c1[6][0], 2 * c1[7][1] - c1[6][1]]];
    const fi1 = [0]; let off = 0;
    for (let s = 0; s < 7; s++) { crSpan(ext1[s], ext1[s + 1], ext1[s + 2], ext1[s + 3], SPAN[s], X1, Y1, off); off += SPAN[s]; fi1.push(off); }
    X1[n1 - 1] = c1[7][0]; Y1[n1 - 1] = c1[7][1];
    const ext2 = [[2 * c2[0][0] - c2[1][0], 2 * c2[0][1] - c2[1][1]], ...c2, [2 * c2[4][0] - c2[3][0], 2 * c2[4][1] - c2[3][1]]];
    const fi2 = [0]; off = 0;
    for (let s = 0; s < 4; s++) { crSpan(ext2[s], ext2[s + 1], ext2[s + 2], ext2[s + 3], SPAN[7 + s], X2, Y2, off); off += SPAN[7 + s]; fi2.push(off); }
    X2[n2 - 1] = c2[4][0]; Y2[n2 - 1] = c2[4][1];
    // valley bonnet: over the front deck the C…T span of the section is faired with a wider radius (curvature spread
    // evenly across the valley instead of bunching at R and G), tapering back to 16 mm between T and the crest K (kept).
    // Full strength from the nose: ramping it in over z −2.25 … −2.10 reshaped the sections there along z (and left the
    // Catmull-Rom overshoot next to R unfaired at the nose), both part of the EROE bonnet highlight's Z-jog.
    const wD = FAIR.sec * (1 - sstep(FAIR.z1 - FAIR.ramp, FAIR.z1, zn));
    let sigAt = null;
    if (wD > 1e-4) {
      let sT = 0, sK = 0; for (let i = 1; i <= fi1[4]; i++) { const l = Math.hypot(X1[i] - X1[i - 1], Y1[i] - Y1[i - 1]); if (i <= fi1[3]) sT += l; sK += l; }
      sigAt = (sa) => 0.016 + wD * (1 - sstep(sT, sK, sa));
    }
    smoothChain(X1, Y1, 'mirror', 0.016, sigAt);
    smoothChain(X2, Y2, 'fixed', 0.012);
    // crease fillet: A on chain 1 at arc rf before M, B on chain 2 at arc rf after M, quadratic arc with control M
    const mx = X1[n1 - 1], my = Y1[n1 - 1];
    const lenSpan = (X, Y, a, b) => { let L = 0; for (let i = a; i < b; i++) L += Math.hypot(X[i + 1] - X[i], Y[i + 1] - Y[i]); return L; };
    let rf = creaseR(zn);
    rf = Math.min(rf, 0.45 * lenSpan(X1, Y1, fi1[6], n1 - 1), 0.45 * lenSpan(X2, Y2, 0, fi2[1]));
    let iA = n1 - 1, acc = 0, ax = mx, ay = my;
    while (iA > 0) { const l = Math.hypot(X1[iA] - X1[iA - 1], Y1[iA] - Y1[iA - 1]); if (acc + l >= rf) { const t = (rf - acc) / l; ax = X1[iA] + (X1[iA - 1] - X1[iA]) * t; ay = Y1[iA] + (Y1[iA - 1] - Y1[iA]) * t; break; } acc += l; iA--; }
    let iB = 0; acc = 0; let bx = mx, by = my;
    while (iB < n2 - 1) { const l = Math.hypot(X2[iB + 1] - X2[iB], Y2[iB + 1] - Y2[iB]); if (acc + l >= rf) { const t = (rf - acc) / l; bx = X2[iB] + (X2[iB + 1] - X2[iB]) * t; by = Y2[iB] + (Y2[iB + 1] - Y2[iB]) * t; break; } acc += l; iB++; }
    // merged polyline: X1[0..iA-1], A, fillet(5 interior), B, X2[iB+1..]
    const NF = 6;
    const N = iA + 1 + (NF - 1) + 1 + (n2 - 1 - iB);
    const X = new Float64Array(N), Y = new Float64Array(N);
    let w = 0;
    for (let i = 0; i < iA; i++) { X[w] = X1[i]; Y[w] = Y1[i]; w++; }
    const idxA = w; X[w] = ax; Y[w] = ay; w++;
    for (let k = 1; k < NF; k++) { const t = k / NF, u = 1 - t; X[w] = u * u * ax + 2 * u * t * mx + t * t * bx; Y[w] = u * u * ay + 2 * u * t * my + t * t * by; w++; }
    const idxB = w; X[w] = bx; Y[w] = by; w++;
    for (let i = iB + 1; i < n2; i++) { X[w] = X2[i]; Y[w] = Y2[i]; w++; }
    const shift = idxB - iB;
    const FI = [fi1[0], fi1[1], fi1[2], fi1[3], fi1[4], fi1[5], fi1[6], idxA, idxB, fi2[1] + shift, fi2[2] + shift, fi2[3] + shift, N - 1];
    for (let i = 1; i < 13; i++) if (FI[i] <= FI[i - 1]) FI[i] = FI[i - 1] + 1; // degenerate guard
    const CUM = new Float64Array(N), TX = new Float64Array(N), TY = new Float64Array(N);
    for (let i = 1; i < N; i++) CUM[i] = CUM[i - 1] + Math.hypot(X[i] - X[i - 1], Y[i] - Y[i - 1]);
    for (let i = 0; i < N; i++) {
      const a = Math.max(0, i - 1), b = Math.min(N - 1, i + 1);
      let tx = X[b] - X[a], ty = Y[b] - Y[a]; const l = Math.hypot(tx, ty) || 1; TX[i] = tx / l; TY[i] = ty / l;
    }
    TX[0] = 1; TY[0] = 0;
    return { zn, X, Y, TX, TY, CUM, FI, f };
  }
  let secCache = new Map();
  function getSection(zn) {
    const key = Math.round(zn * 1e7);
    let s = secCache.get(key);
    if (!s) { s = buildSection(zn); secCache.set(key, s); }
    return s;
  }
  // point on a section at global v ∈ [0, 12]
  function secAt(sec, v) {
    const seg = Math.min(NSEG - 1, Math.max(0, Math.floor(v))), fr = clamp(v - seg, 0, 1);
    const i0 = sec.FI[seg], i1 = sec.FI[seg + 1], C = sec.CUM;
    const target = C[i0] + fr * (C[i1] - C[i0]);
    let lo = i0, hi = i1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (C[m] > target) hi = m; else lo = m; }
    const L = C[hi] - C[lo] || 1e-12, t = clamp((target - C[lo]) / L, 0, 1);
    let tx = sec.TX[lo] + (sec.TX[hi] - sec.TX[lo]) * t, ty = sec.TY[lo] + (sec.TY[hi] - sec.TY[lo]) * t; const tl = Math.hypot(tx, ty) || 1;
    return { x: sec.X[lo] + (sec.X[hi] - sec.X[lo]) * t, y: sec.Y[lo] + (sec.Y[hi] - sec.Y[lo]) * t, tx: tx / tl, ty: ty / tl, s: target };
  }
  // face z where each loft row starts, per 0.01 v: over the deck (C … T) z_face at the row's own station-0 point, easing
  // back to the per-feature table from T to the crest K and outboard. (Interpolating ZFRONT linearly in v kinked the
  // nose warp at every feature boundary; times the nose's steep y_z that printed a slope kink into the deck sections.)
  let ZFV = null;
  function zFrontV(v) {
    if (!ZFV) {
      const s0 = getSection(zN); ZFV = new Float64Array(NSEG * 100 + 1);
      for (let i = 0; i <= NSEG * 100; i++) { const u = i / 100, r = secAt(s0, u), seg = Math.min(NSEG - 1, Math.floor(u)); ZFV[i] = lerp(zfXY(r.x, r.y), lerp(ZFRONT[seg], ZFRONT[seg + 1], u - seg), s5(V_K - 1, V_K, u)); }
    }
    const t = clamp(v, 0, NSEG) * 100, i = Math.min(NSEG * 100 - 1, t | 0); return ZFV[i] + (ZFV[i + 1] - ZFV[i]) * (t - i);
  }
  function warpZ(zn, v) { if (zn >= ZW) return zn; const s = (zn - zN) / (ZW - zN), u = 1 - s; return zn + (zFrontV(v) - zN) * u * u * u; }
  function bodyPoint(zn, v) {
    const r = secAt(getSection(zn), v);
    let x = r.x, y = r.y; const nx = -r.ty, ny = r.tx; // outward in-section normal
    const zw = warpZ(zn, v);
    const rn = rnV(v);
    let d = zw - zFrontV(v); if (d < rn) { const ins = rn - Math.sqrt(Math.max(0, rn * rn - (rn - d) * (rn - d))); x -= nx * ins; y -= ny * ins; }
    d = zT - zn; if (d < RT) { const ins = RT - Math.sqrt(Math.max(0, RT * RT - (RT - d) * (RT - d))); x -= nx * ins; y -= ny * ins; }
    if (x < 0) x = 0;
    return [x, y, zw, r.s];
  }
  function bodyEval(zn, v) {
    const E = 0.0012, DV = 0.012;
    const p = bodyPoint(zn, v);
    const pa = bodyPoint(Math.max(zN, zn - E), v), pb = bodyPoint(Math.min(zT, zn + E), v);
    const vb = Math.min(NSEG, v + DV), va = v - DV;
    const qb = bodyPoint(zn, vb);
    let qa; if (va < 0) { const m = bodyPoint(zn, -va); qa = [-m[0], m[1], m[2]]; } else qa = bodyPoint(zn, va);
    const dz = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]], dv = [qb[0] - qa[0], qb[1] - qa[1], qb[2] - qa[2]];
    let n = v3.norm(v3.cross(dz, dv));
    if (v === 0 || p[0] < 1e-6) n = v3.norm([0, n[1], n[2]]);
    return { p: [p[0], p[1], p[2]], n, uv: [p[2], p[3]] };
  }
  const bodyEvalQ = (q) => bodyEval(q[0], q[1]);
  // body surface y at plan position (x, z) on the upper chain (C..K); used by glass & canopy seating
  function bodyYAt(x, z) {
    const sec = getSection(z);
    let lo = 0, hi = V_K;
    if (secAt(sec, hi).x < x) return secAt(sec, hi).y;
    for (let it = 0; it < 40; it++) { const m = (lo + hi) / 2; if (secAt(sec, m).x < x) lo = m; else hi = m; }
    return secAt(sec, (lo + hi) / 2).y;
  }

  // station distribution (nominal zn): 18 mm base, dense at nose / tail roll-overs and near cut lines
  function stations() {
    const feats = [ARCH[0].z - ARCH[0].r, ARCH[0].z + ARCH[0].r, ARCH[1].z - ARCH[1].r, ARCH[1].z + ARCH[1].r, -0.855, 0.42, 0.52, 0.62, 1.62];
    const h = (z) => {
      let v = 0.0205;
      v = Math.min(v, 0.0022 + (z - zN) * 0.075);
      v = Math.min(v, 0.0016 + (zT - z) * 0.09);
      for (const f of feats) v = Math.min(v, 0.009 + 0.35 * Math.abs(z - f));
      return v;
    };
    const Z = [zN]; let z = zN;
    while (z < zT - 1e-6) { z += h(z); Z.push(Math.min(z, zT)); }
    // rescale so the last station lands exactly on the tail
    const k = (zT - zN) / (Z[Z.length - 1] - zN); for (let i = 0; i < Z.length; i++) Z[i] = zN + (Z[i] - zN) * k;
    if (Z[Z.length - 1] - Z[Z.length - 2] < 0.0008) Z.splice(Z.length - 2, 1);
    return Z;
  }

  // ════════════════════════════ mesh pool + SDF clipper ════════════════════════════
  class Pool {
    constructor(evalFn) { this.P = []; this.N = []; this.Q = []; this.UV = []; this.tag = []; this.D = []; this.evalFn = evalFn; }
    add(p, n, q, uv, tag = 0) { const i = this.tag.length; this.P.push(p[0], p[1], p[2]); this.N.push(n[0], n[1], n[2]); this.Q.push(q[0], q[1]); this.UV.push(uv[0], uv[1]); this.tag.push(tag); return i; }
    p(i) { return [this.P[i * 3], this.P[i * 3 + 1], this.P[i * 3 + 2]]; }
    n(i) { return [this.N[i * 3], this.N[i * 3 + 1], this.N[i * 3 + 2]]; }
    get count() { return this.tag.length; }
  }
  // Split triangles by sdf(p) with a gap: neg keeps d ≤ −gap/2, pos keeps d ≥ +gap/2. New vertices are solved ON the
  // analytic surface (regula falsi in parameter space) so cut edges follow the curve exactly.
  function split(pool, tris, sdf, gap, tag, keep = 'both') {
    const D = []; // dense per-vertex SDF cache (vertex ids are consecutive integers)
    const dOf = (i) => { let v = D[i]; if (v === undefined) { v = sdf(pool.p(i)); D[i] = v; } return v; };
    const edge = new Map();
    const cut = (a, b, thr) => {
      const key = (a < b ? a + ':' + b : b + ':' + a) + ':' + thr;
      let id = edge.get(key); if (id !== undefined) return id;
      let qa = [pool.Q[a * 2], pool.Q[a * 2 + 1]], qb = [pool.Q[b * 2], pool.Q[b * 2 + 1]];
      let fa = dOf(a) - thr, fb = dOf(b) - thr, e = null, q = null;
      for (let it = 0; it < 4; it++) {
        const t = clamp(fa / (fa - fb), 0, 1);
        q = [qa[0] + (qb[0] - qa[0]) * t, qa[1] + (qb[1] - qa[1]) * t];
        e = pool.evalFn(q);
        const f = sdf(e.p) - thr;
        if (Math.abs(f) < 1.5e-5) break;
        if ((f < 0) === (fa < 0)) { qa = q; fa = f; } else { qb = q; fb = f; }
      }
      id = pool.add(e.p, e.n, q, e.uv, typeof tag === 'function' ? tag(e.p) : tag); D[id] = thr; edge.set(key, id);
      return id;
    };
    const clipPoly = (poly, thr, s) => {
      const out = [];
      for (let k = 0; k < poly.length; k++) {
        const a = poly[k], b = poly[(k + 1) % poly.length];
        const fa = s * (dOf(a) - thr), fb = s * (dOf(b) - thr);
        const ina = fa <= 0, inb = fb <= 0;
        if (ina) out.push(a);
        if (ina !== inb && fa !== 0 && fb !== 0) out.push(cut(a, b, thr));
      }
      return out;
    };
    const area = (a, b, c) => { const pa = pool.p(a), pb = pool.p(b), pc = pool.p(c); return v3.len(v3.cross(v3.sub(pb, pa), v3.sub(pc, pa))); };
    const emit = (poly, out) => { for (let k = 1; k < poly.length - 1; k++) { if (area(poly[0], poly[k], poly[k + 1]) > 1e-10) out.push(poly[0], poly[k], poly[k + 1]); } };
    const neg = [], pos = [];
    const tn = -gap / 2, tp = gap / 2;
    for (let i = 0; i < tris.length; i += 3) {
      const a = tris[i], b = tris[i + 1], c = tris[i + 2];
      const da = dOf(a), db = dOf(b), dc = dOf(c);
      if (keep !== 'pos') {
        if (da <= tn && db <= tn && dc <= tn) neg.push(a, b, c);
        else if (!(da > tn && db > tn && dc > tn)) emit(clipPoly([a, b, c], tn, 1), neg);
      }
      if (keep !== 'neg') {
        if (da >= tp && db >= tp && dc >= tp) pos.push(a, b, c);
        else if (!(da < tp && db < tp && dc < tp)) emit(clipPoly([a, b, c], tp, -1), pos);
      }
    }
    return { neg, pos };
  }
  // boundary edges (used by one triangle), oriented as in their triangle; optional vertex filter
  function boundaryEdges(tris, filt) { // a vertex-only filter can be applied before counting (same result, far fewer keys)
    const cnt = new Map(), dir = new Map();
    for (let i = 0; i < tris.length; i += 3) for (let k = 0; k < 3; k++) {
      const a = tris[i + k], b = tris[i + (k + 1) % 3], c = tris[i + (k + 2) % 3];
      if (filt && !filt(a, b)) continue;
      const key = a < b ? a * 4194304 + b : b * 4194304 + a;
      cnt.set(key, (cnt.get(key) || 0) + 1); dir.set(key, [a, b, c]);
    }
    const out = [];
    for (const [key, n] of cnt) if (n === 1) { const e = dir.get(key); if (!filt || filt(e[0], e[1])) out.push(e); }
    return out;
  }
  // Extrude boundary edges inward (−normal) by depth → a return flange / jamb wall. Faces point away from the panel.
  function extrudeEdges(pool, edges, depth, uvScale = 1) {
    const P = [], N = [], UV = [], I = [];
    const vn = new Map(); // per boundary vertex: accumulated outward-in-plane direction
    for (const [a, b] of edges) {
      const pa = pool.p(a), pb = pool.p(b), na = pool.n(a), nb = pool.n(b);
      const nm = v3.norm(v3.add(na, nb));
      const e = v3.norm(v3.cross(v3.sub(pb, pa), nm));
      for (const i of [a, b]) { const o = vn.get(i) || [0, 0, 0]; vn.set(i, v3.add(o, e)); }
    }
    for (const [a, b] of edges) {
      const base = P.length / 3;
      for (const i of [a, b]) {
        const p = pool.p(i), n = pool.n(i), o = v3.norm(vn.get(i));
        const d = typeof depth === 'function' ? depth(p) : depth;
        P.push(...p, ...v3.sub(p, v3.scale(n, d)));
        N.push(...o, ...o);
        UV.push(p[2] * uvScale, 0, p[2] * uvScale, d * uvScale);
      }
      // verts: a0 a1(inner) b0 b1(inner) → tris (a, b', b), (a, a', b')
      I.push(base, base + 3, base + 2, base, base + 1, base + 3);
    }
    const g = makeGeo(P, N, UV, I); fixWinding(g); return g;
  }
  // Offset copy of a pooled surface (inner door panel etc.), reversed winding, normals flipped
  function offsetGeo(pool, tris, depth) {
    const map = new Map(), P = [], N = [], UV = [], I = [];
    const vid = (i) => { let k = map.get(i); if (k !== undefined) return k; k = P.length / 3; const p = pool.p(i), n = pool.n(i); P.push(...v3.sub(p, v3.scale(n, depth))); N.push(-n[0], -n[1], -n[2]); UV.push(pool.UV[i * 2], pool.UV[i * 2 + 1]); map.set(i, k); return k; };
    for (let i = 0; i < tris.length; i += 3) I.push(vid(tris[i]), vid(tris[i + 2]), vid(tris[i + 1]));
    const g = makeGeo(P, N, UV, I); fixWinding(g); return g;
  }
  function makeGeo(P, N, UV, I, extra) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
    if (extra) for (const k in extra) g.setAttribute(k, new THREE.Float32BufferAttribute(extra[k].array, extra[k].size));
    g.setIndex(I);
    return g;
  }
  // pooled triangles → compact BufferGeometry (optional per-vertex extra attribute function)
  function poolGeo(pool, tris, extraFn) {
    const map = new Map(), P = [], N = [], UV = [], I = [], EX = extraFn ? [] : null;
    for (let i = 0; i < tris.length; i++) {
      const v = tris[i]; let k = map.get(v);
      if (k === undefined) {
        k = P.length / 3; map.set(v, k);
        P.push(pool.P[v * 3], pool.P[v * 3 + 1], pool.P[v * 3 + 2]); N.push(pool.N[v * 3], pool.N[v * 3 + 1], pool.N[v * 3 + 2]);
        if (extraFn && extraFn.uv) UV.push(...extraFn.uv(v)); else UV.push(pool.UV[v * 2], pool.UV[v * 2 + 1]);
        if (EX) EX.push(extraFn(v));
      }
      I.push(k);
    }
    return makeGeo(P, N, UV, I, EX ? { fritD: { array: EX, size: 1 } } : null);
  }
  // structured grid (rows × cols of [p, n, uv]) → geometry; winding makes the face normal = d/drow × d/dcol unless flip
  function gridGeo(pts, rows, cols, flip, extraArr) {
    const P = [], N = [], UV = [], I = [];
    for (const v of pts) { P.push(v.p[0], v.p[1], v.p[2]); N.push(v.n[0], v.n[1], v.n[2]); UV.push(v.uv[0], v.uv[1]); }
    for (let i = 0; i < rows - 1; i++) for (let j = 0; j < cols - 1; j++) {
      const a = i * cols + j, b = a + 1, c = a + cols, d = c + 1;
      if (!flip) I.push(a, c, b, b, c, d); else I.push(a, b, c, b, d, c);
    }
    return makeGeo(P, N, UV, I, extraArr ? { fritD: { array: extraArr, size: 1 } } : null);
  }
  // normals of a structured grid by central differences; orient so that dot(n, hint(p)) > 0
  function gridNormals(pts, rows, cols, hint) {
    const at = (i, j) => pts[clamp(i, 0, rows - 1) * cols + clamp(j, 0, cols - 1)].p;
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
      const du = v3.sub(at(i + 1, j), at(i - 1, j)), dv = v3.sub(at(i, j + 1), at(i, j - 1));
      const cr = v3.cross(du, dv);
      const h = hint(pts[i * cols + j].p, i, j);
      let n = v3.len(cr) < 1e-12 ? v3.norm(h) : v3.norm(cr);
      if (v3.dot(n, h) < 0) n = v3.scale(n, -1);
      pts[i * cols + j].n = n;
    }
  }
  function mirrorGeo(g) {
    const m = g.clone();
    const p = m.attributes.position.array, n = m.attributes.normal ? m.attributes.normal.array : null;
    for (let i = 0; i < p.length; i += 3) { p[i] = -p[i]; if (n) n[i] = -n[i]; }
    if (m.index) { const idx = m.index.array; for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; } }
    else for (const k in m.attributes) { // non-indexed: swap vertices 1 and 2 of every triangle
      const at = m.attributes[k], a = at.array, sz = at.itemSize;
      for (let t = 0; t < at.count; t += 3) for (let c = 0; c < sz; c++) { const i1 = (t + 1) * sz + c, i2 = (t + 2) * sz + c, v = a[i1]; a[i1] = a[i2]; a[i2] = v; }
    }
    return m;
  }
  const withMirror = (g) => mergeGeometries([g, mirrorGeo(g)]);
  const merge = (list) => { const l = list.filter(Boolean); return l.length === 1 ? l[0] : mergeGeometries(l); };

  // ════════════════════════════ cut-line SDFs (car-local, right half) ════════════════════════════
  const TAG_DOOR = 7, TAG_WS = 3, TAG_DLO = 4;
  function archSDF(A) {
    return (p) => {
      const dy = p[1] - A.y, dz = p[2] - A.z;
      const d = dy >= 0 ? Math.hypot(dy, dz) - A.r : Math.abs(dz) - A.r;
      return Math.max(d, 0.74 - p[0]); // only the outer skin
    };
  }
  const zCowl = (x) => -0.92 + 0.08 * (x / 0.72) * (x / 0.72);
  // canopy footprint in plan: z > zCowl(x), x < G(z), z < 0.62
  function canopySDF(p) {
    if (p[1] < 0.70) return 1;
    const x = p[0], z = p[2];
    return Math.max(zCowl(x) - z, x - fx.G(clamp(z, -0.95, 0.62)), z - 0.62);
  }
  const egHW = mono(DT.engineGlass.halfWidth), egCrown = mono(DT.engineGlass.crown);
  const EG0 = DT.engineGlass.z0, EG1 = DT.engineGlass.z1, EGR = DT.engineGlass.endRadius;
  function egHWE(z) { const hw = egHW(z); const dz = z - (EG1 - EGR); if (dz <= 0) return hw; return hw - EGR + Math.sqrt(Math.max(0, EGR * EGR - dz * dz)); }
  function engineGlassSDF(p) {
    if (p[1] < 0.70) return 1;
    const z = p[2];
    return Math.max(p[0] - egHWE(clamp(z, EG0, EG1)), z - EG1, EG0 - z);
  }
  // door: side projection (z, y) of the DESIGN outline, roof strip lifted clear of the roof; plus x > 0.36 (roof strip inboard edge)
  const DOOR_SIDE = roundPoly([
    [-0.860, 0.800], [-0.620, 0.860], [-0.360, 0.950], [-0.040, 1.055],
    [-0.025, 1.250], [0.340, 1.250], [0.340, 1.055],
    [0.460, 0.950], [0.520, 0.880], [0.520, 0.835],
    [0.440, 0.620], [0.420, 0.580], [0.420, 0.400], [0.420, 0.215],
    [-0.850, 0.215], [-0.850, 0.400], [-0.850, 0.580], [-0.860, 0.790],
  ], (i) => ([0, 4, 5, 9, 10, 11, 12, 15, 16].includes(i) ? 0 : i === 13 || i === 14 ? 0.032 : i === 6 ? 0.03 : i === 17 ? 0.012 : 0.015));
  function doorSDF(p) {
    if (p[0] < 0.3) return 1;
    return Math.max(sdPoly(p[2], p[1], DOOR_SIDE), 0.36 - p[0]);
  }

  // ════════════════════════════ canopy ("Visiera") ════════════════════════════
  const GH = DT.greenhouse;
  const CAN_SIG = { rail: 0.06, p: 0.08, top: 0.05 };
  const railPts = [...GH.aPillar, ...GH.roofRail.slice(1), [0.50, 1.045, 0.52], [0.47, 1.034, 0.62]];
  // The canopy's design curves are faired (Gaussian over a monotone cubic, ends extended linearly so the ends keep their
  // slope): the raw monotone cubics are only C1, and their slope wobble broke the softbox reflection into islands.
  const fairTable = (pts, sigma) => {
    const n = pts.length, a = pts[0], b = pts[1], c = pts[n - 2], d = pts[n - 1];
    return bake([[a[0] - 0.6, a[1] - 0.6 * (b[1] - a[1]) / (b[0] - a[0])], ...pts, [d[0] + 0.6, d[1] + 0.6 * (d[1] - c[1]) / (d[0] - c[0])]], () => sigma);
  };
  const railX = fairTable([[-0.95, 0.745], ...railPts.map(p => [p[2], p[0]])], CAN_SIG.rail);
  const railY = fairTable([[-0.95, 0.795], ...railPts.map(p => [p[2], p[1]])], CAN_SIG.rail);
  const railP = fairTable([[-0.92, 2.0], [-0.70, 2.3], [-0.30, 2.45], [0.12, 2.65], [0.45, 3.0], [0.62, 3.2]], CAN_SIG.p);
  const topC = fairTable(DT.topLine.filter(q => q[0] > -1.4 && q[0] < 1.2), CAN_SIG.top); // canopy crown line (T1, faired)
  const headerZ = mono([[0, -0.120], [0.30, -0.100], [0.53, -0.040], [0.80, 0.02]]);
  function canopyH(x, z, xg, yg) {
    const yT = topC(z);
    let xr = Math.min(railX(z), xg - 0.002), yr = railY(z);
    const p = railP(z);
    if (x <= xr) return yT - (yT - yr) * Math.pow(Math.max(0, x) / xr, p);
    const dx = Math.max(1e-4, xg - xr), t = clamp((x - xr) / dx, 0, 1);
    const s0 = -(yT - yr) * p / xr, m = (yg - yr) / dx, s1 = Math.min(1.15 * m, s0);
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * yr + (t3 - 2 * t2 + t) * dx * s0 + (-2 * t3 + 3 * t2) * yg + (t3 - t2) * dx * s1;
  }
  let cowlDelta = null; // per-row correction so every canopy row starts exactly on the deck at the windscreen base
  function canopyPoint(s, w) {
    const x0 = 0.74 * w, zs = zCowl(x0), z = zs + clamp(s, 0, 1) * (0.62 - zs);
    const xg = fx.G(z), yg = fy.G(z), x = clamp(w, 0, 1) * xg;
    let y = canopyH(x, z, xg, yg);
    if (cowlDelta) y += cowlDelta(w) * (1 - sstep(0, 0.12, z - zs));
    // rear quarter: melt the canopy side into the body's tunnel wall so the z 0.62 seam is continuous
    const xr = railX(z);
    if (z > 0.54 && x > xr - 0.02) { const b = sstep(0.54, 0.62, z) * sstep(xr - 0.02, xr + 0.03, x); if (b > 0) y = lerp(y, bodyYAt(x, z) + 0.0008, b); }
    return [x, y, z];
  }
  function canopyEval(q) {
    const s = q[0], w = q[1], e = 0.0015;
    const p = canopyPoint(s, w);
    const sa = canopyPoint(Math.max(0, s - e), w), sb = canopyPoint(Math.min(1, s + e), w);
    const wb = canopyPoint(s, Math.min(1, w + e));
    let wa; if (w - e < 0) { const m = canopyPoint(s, e - w); wa = [-m[0], m[1], m[2]]; } else wa = canopyPoint(s, w - e);
    let n = v3.norm(v3.cross(v3.sub(sb, sa), v3.sub(wb, wa)));
    if (n[1] < -0.2 && p[0] < 0.5) n = v3.scale(n, -1);
    if (w === 0) n = v3.norm([0, n[1], n[2]]);
    return { p, n, uv: [p[2], p[0] * 1.0 + p[1] * 0.3] };
  }
  function windscreenSDF(p) { // negative → windscreen glass
    const x = p[0], z = p[2];
    return Math.max(x - (railX(z) - GH.pillarWidth), z - headerZ(x));
  }
  const DLO_SIDE = [[-1.2, 0.60], [-1.2, 1.30], [0.230, 1.30], [0.262, 1.075], [0.300, 1.030], [0.370, 0.985], [0.435, 0.935], [0.480, 0.895], [0.505, 0.868], [0.52, 0.80], [0.52, 0.60]];
  function dloSDF(p) { return Math.max(railX(p[2]) + 0.002 - p[0], sdPoly(p[2], p[1], DLO_SIDE)); }

  // ════════════════════════════ procedural textures ════════════════════════════
  function flakeNormalTex(renderer) {
    const S = 256, d = new Uint8Array(S * S * 4);
    let seed = 1337; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < S * S; i++) {
      let a = rnd() * 2 * PI, r = Math.sqrt(rnd()) * 0.55; const nx = Math.cos(a) * r, ny = Math.sin(a) * r, nz = Math.sqrt(1 - nx * nx - ny * ny);
      d[i * 4] = (nx * 0.5 + 0.5) * 255; d[i * 4 + 1] = (ny * 0.5 + 0.5) * 255; d[i * 4 + 2] = (nz * 0.5 + 0.5) * 255; d[i * 4 + 3] = 255;
    }
    const t = new THREE.DataTexture(d, S, S, THREE.RGBAFormat);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
    t.repeat.set(9.0, 9.0); t.colorSpace = THREE.NoColorSpace;
    try { t.anisotropy = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 4; } catch (e) { t.anisotropy = 4; }
    t.needsUpdate = true;
    return t;
  }
  // 2×2 twill carbon: colour, normal and anisotropy-direction maps from one canvas pass
  function carbonTextures(renderer) {
    const S = 512, TOWS = 16, cell = S / TOWS;
    const mk = () => { const c = document.createElement('canvas'); c.width = c.height = S; return c; };
    const cc = mk(), cn = mk(), ca = mk();
    const xc = cc.getContext('2d'), xn = cn.getContext('2d'), xa = ca.getContext('2d');
    const ic = xc.createImageData(S, S), inn = xn.createImageData(S, S), ia = xa.createImageData(S, S);
    let seed = 99; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const streak = new Float32Array(S); for (let i = 0; i < S; i++) streak[i] = rnd();
    for (let py = 0; py < S; py++) for (let px = 0; px < S; px++) {
      const i = Math.floor(px / cell), j = Math.floor(py / cell);
      const warp = ((((i - j) % 4) + 4) % 4) < 2;
      const u = (px % cell + 0.5) / cell, v = (py % cell + 0.5) / cell;
      const across = warp ? u : v, along = warp ? v : u;
      // position along the 2-cell float of this tow (dives under at its ends)
      const fl = warp ? ((((j - i) % 4) + 4) % 4 === 0 ? along * 0.5 : 0.5 + along * 0.5) : ((((i - j) % 4) + 4) % 4 === 2 ? along * 0.5 : 0.5 + along * 0.5);
      const bulge = Math.sin(PI * across), dive = Math.sin(PI * clamp(fl, 0, 1));
      const fib = streak[(warp ? px : py) % S] * 0.12 + streak[((warp ? px : py) * 7 + 13) % S] * 0.06;
      let lum = 0.055 + 0.05 * bulge * (0.55 + 0.45 * dive) + fib * 0.08 + (warp ? 0.012 : 0);
      const o = (py * S + px) * 4;
      ic.data[o] = clamp(lum * 255 * 0.96, 0, 255); ic.data[o + 1] = clamp(lum * 255 * 0.98, 0, 255); ic.data[o + 2] = clamp(lum * 255 * 1.06, 0, 255); ic.data[o + 3] = 255;
      const sa = -Math.cos(PI * across) * 0.55, sl = -Math.cos(PI * clamp(fl, 0, 1)) * 0.25 * (1 - bulge * 0.3);
      let nx = warp ? sa : sl, ny = warp ? sl : sa; const nz = Math.sqrt(Math.max(0.05, 1 - nx * nx - ny * ny));
      inn.data[o] = (nx * 0.5 + 0.5) * 255; inn.data[o + 1] = (-ny * 0.5 + 0.5) * 255; inn.data[o + 2] = (nz * 0.5 + 0.5) * 255; inn.data[o + 3] = 255;
      ia.data[o] = warp ? 128 : 255; ia.data[o + 1] = warp ? 255 : 128; ia.data[o + 2] = 255; ia.data[o + 3] = 255;
    }
    xc.putImageData(ic, 0, 0); xn.putImageData(inn, 0, 0); xa.putImageData(ia, 0, 0);
    const tex = (c, srgb) => {
      const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.repeat.set(15.6, 15.6); try { t.anisotropy = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 4; } catch (e) { t.anisotropy = 4; }
      return t;
    };
    return { map: tex(cc, true), normalMap: tex(cn, false), anisotropyMap: tex(ca, false) };
  }
  function contactShadowTex() {
    const W = 256, H = 512, c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    const sx = W / 2.8, sz = H / 5.6; // metres → px (plane 2.8 × 5.6 m)
    const px = (X) => W / 2 + X * sx, pz = (Z) => H / 2 + Z * sz;
    try { x.filter = 'blur(18px)'; } catch (e) { }
    x.fillStyle = 'rgba(0,0,0,0.55)';
    const rr = (x0, y0, w, h, r) => { x.beginPath(); x.moveTo(x0 + r, y0); x.arcTo(x0 + w, y0, x0 + w, y0 + h, r); x.arcTo(x0 + w, y0 + h, x0, y0 + h, r); x.arcTo(x0, y0 + h, x0, y0, r); x.arcTo(x0, y0, x0 + w, y0, r); x.closePath(); x.fill(); };
    rr(px(-0.93), pz(-2.25), 1.86 * sx, 4.55 * sz, 60);
    try { x.filter = 'blur(10px)'; } catch (e) { }
    x.fillStyle = 'rgba(0,0,0,0.35)';
    rr(px(-0.80), pz(-2.0), 1.60 * sx, 4.0 * sz, 40);
    try { x.filter = 'blur(6px)'; } catch (e) { }
    for (const w of SPEC.wheelPos) {
      const tw = (w.front ? SPEC.tires.front : SPEC.tires.rear).width;
      x.fillStyle = 'rgba(0,0,0,0.9)';
      x.beginPath(); x.ellipse(px(w.x), pz(w.z), tw * 0.55 * sx, 0.20 * sz, 0, 0, 2 * PI); x.fill();
    }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  // ════════════════════════════ materials ════════════════════════════
  function hexLin(h) { return new THREE.Color(h); } // THREE.Color(hex) converts sRGB → linear working space
  // three.js ignores material.envMapIntensity when the IBL comes from scene.environment (it uses scene.environmentIntensity),
  // so a per-material IBL level has to be baked into the shader: call from onBeforeCompile (k is part of the program key).
  // dirW (optional): GLSL weight on the specular IBL as a function of the world-space reflection vector `reflectVec`.
  function envK(sh, k, dirW = null) {
    const scale = k > 0 && k !== 1;
    if (!scale && !dirW) return;
    let c = THREE.ShaderChunk.envmap_physical_pars_fragment;
    if (dirW) {
      const R = 'return envMapColor.rgb * envMapIntensity', i = c.indexOf('vec3 getIBLRadiance('), j = i < 0 ? -1 : c.indexOf(R, i);
      if (j > 0) c = c.slice(0, j) + `${R} * (${dirW})` + c.slice(j + R.length);
    }
    if (scale) c = c.split('* envMapIntensity').join(`* envMapIntensity * ${k.toFixed(3)}`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <envmap_physical_pars_fragment>', c);
  }
  function makePaint(flakeTex) {
    const m = new THREE.MeshPhysicalMaterial({ color: 0xd40000, metalness: 0, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.03, side: THREE.DoubleSide, envMapIntensity: 1.0 });
    m.userData.flakeTex = flakeTex;
    m.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vObjPos;\nvarying vec3 vObjN;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObjPos = position; vObjN = normal;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
varying vec3 vObjPos;
varying vec3 vObjN;
float fbRoundRect(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
float fbShut(float sd) { float w = 0.0006; float aa = max(fwidth(sd), 1e-5); return 1.0 - smoothstep(w - aa, w + aa, abs(sd)); }`)
        .replace('#include <color_fragment>', `#include <color_fragment>
float fbLine = 0.0;
if (vObjPos.y > 0.40 && vObjN.y > 0.25 && abs(vObjPos.x) < 0.52) {
  // frunk lid shut line (DESIGN §2.11): half-width 0.40, z −2.15 … −1.05, r 0.08
  fbLine = fbShut(fbRoundRect(vec2(vObjPos.x, vObjPos.z + 1.60), vec2(0.40, 0.55), 0.08));
}
// fuel flap: right haunch, ahead of the side intake (plan-projected rounded square)
if (vObjPos.x > 0.80 && vObjPos.z > 0.60 && vObjPos.z < 0.80 && vObjN.y > 0.35) fbLine = max(fbLine, fbShut(fbRoundRect(vec2(vObjPos.x - 0.902, vObjPos.z - 0.700), vec2(0.036, 0.048), 0.016)));
// tow-hook covers: nose face (right, between the bocca and the Pontone inlet) and Kamm face (right, below the rings)
if (vObjN.z < -0.55 && vObjPos.z < -2.28 && vObjPos.x > 0.50) fbLine = max(fbLine, fbShut(length(vec2(vObjPos.x - 0.575, vObjPos.y - 0.205)) - 0.017));
if (vObjN.z > 0.55 && vObjPos.z > 2.30 && vObjPos.x > 0.45) fbLine = max(fbLine, fbShut(fbRoundRect(vec2(vObjPos.x - 0.620, vObjPos.y - 0.470), vec2(0.024, 0.016), 0.012)));
diffuseColor.rgb *= 1.0 - 0.92 * fbLine;`)
        .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
#ifdef USE_CLEARCOAT
material.clearcoat *= 1.0 - fbLine;
#endif
material.roughness = mix(material.roughness, 0.7, fbLine);
if (!gl_FrontFacing) {
  material.diffuseColor = vec3(0.010); material.diffuseContribution = vec3(0.010);
  material.metalness = 0.0; material.roughness = 0.85;
  material.specularColor = vec3(0.02); material.specularColorBlended = vec3(0.02); material.specularF90 = 0.4;
  #ifdef USE_CLEARCOAT
  material.clearcoat = 0.0;
  #endif
}`);
    };
    m.customProgramCacheKey = () => 'fbody-paint-v2';
    return m;
  }
  // Glass: reflections are NOT attenuated by alpha (premultiplied output), Fresnel raises opacity at grazing angles,
  // ceramic frit band + halftone dots from a per-vertex edge distance. Optional engine-glass vents (round through-holes).
  // tint: [y0, y1, k] raises the opacity smoothly from ×1 at car-local y0 to ×k at y1 (a shade band toward the roof);
  // backSpec scales the reflection seen on back faces (the far side of the bubble, seen through the near glass).
  // rough / dirW: surface roughness and a reflection-direction weight on the IBL (see envK)
  function makeGlass({ color = 0x1b2024, opacity = 0.3, vents = false, fritW = 0.025, fritFade = 0.022, env = 1.25, tint = null, backSpec = 1, ibl = 1, rough = 0.02, dirW = null } = {}) {
    const m = new THREE.MeshPhysicalMaterial({ color, metalness: 0, roughness: rough, ior: 1.5, transparent: true, opacity, premultipliedAlpha: true, depthWrite: false, side: THREE.DoubleSide, envMapIntensity: env, specularIntensity: 1 });
    m.onBeforeCompile = (sh) => {
      envK(sh, ibl, dirW);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float fritD;\nvarying float vFrit;\nvarying vec3 vGPos;\nvarying vec2 vFritUV;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFrit = fritD; vGPos = position; vFritUV = uv;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
varying float vFrit;
varying vec3 vGPos;
varying vec2 vFritUV;`)
        .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
${vents ? `{
  // 24 through-vents Ø55 (DESIGN §2.8): inner rows x ±0.19, z 0.85 + 0.12k; outer rows x ±0.29, z 0.91 + 0.12k
  float ax = abs(vGPos.x);
  float zi = clamp(floor((vGPos.z - 0.85) / 0.12 + 0.5), 0.0, 5.0) * 0.12 + 0.85;
  float zo = clamp(floor((vGPos.z - 0.91) / 0.12 + 0.5), 0.0, 5.0) * 0.12 + 0.91;
  float dv = min(length(vec2(ax - 0.19, vGPos.z - zi)), length(vec2(ax - 0.29, vGPos.z - zo)));
  if (dv < 0.0275) discard;
  vFritV = dv - 0.0275;
}` : ''}`)
        .replace('#include <opaque_fragment>', `
float gNdV = clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0);
float gF = pow(1.0 - gNdV, 5.0);
float gA0 = ${tint ? `diffuseColor.a * mix(1.0, ${tint[2].toFixed(3)}, smoothstep(${tint[0].toFixed(3)}, ${tint[1].toFixed(3)}, vGPos.y))` : 'diffuseColor.a'};
float gA = clamp(gA0 + (1.0 - gA0) * gF, 0.0, 1.0);
vec3 gSpec = (outgoingLight - totalDiffuse) * (gl_FrontFacing ? 1.0 : ${(+backSpec).toFixed(3)});
vec3 gCol = totalDiffuse * gA + gSpec;
// ceramic frit: solid band + halftone dots fading inward. The dot grid lives in the glass's own metric uv (edge glass:
// [arc length along the edge, distance from it] → rows parallel to the band), so cells stay round on raked/wrapped glass;
// once a cell spans fewer than ~8 px it blends to its area-average coverage (a smooth gradient, no comb / moiré).
float fd = min(vFrit, vFritV);
vec2 fp = vFritUV / ${FRIT_PITCH.toFixed(4)};
vec2 cellp = fract(fp - vec2(0.0, ${(fritW / FRIT_PITCH).toFixed(4)})) - 0.5;
float dotR = 0.5 * (1.0 - clamp((fd - ${fritW.toFixed(4)}) / ${fritFade.toFixed(4)}, 0.0, 1.0));
float aa = fwidth(fd) + 1e-5;
float band = 1.0 - smoothstep(${fritW.toFixed(4)} - aa, ${fritW.toFixed(4)} + aa, fd);
float cellPx = max(fwidth(fp.x), fwidth(fp.y));
float dw = 0.04 + 0.7 * cellPx;
float dots = (1.0 - smoothstep(dotR - dw, dotR + dw, length(cellp))) * step(0.02, dotR);
dots = mix(dots, 3.14159 * dotR * dotR, smoothstep(0.12, 0.3, cellPx));
float frit = max(band, dots);
gCol = mix(gCol, gSpec * 0.9 + vec3(0.0035), frit);
gA = mix(gA, 1.0, frit);
gl_FragColor = vec4(gCol, gA);`)
        .replace('#include <premultiplied_alpha_fragment>', '');
      sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'void main() {\nfloat vFritV = 1e3;');
    };
    m.customProgramCacheKey = () => 'fbody-glass-' + (vents ? 'v' : 'n') + fritW + (tint ? 't' + tint.join('_') : '') + 'b' + backSpec + 'k' + ibl + (dirW ? 'w' + dirW : '');
    return m;
  }
  function makeCarbon(renderer) {
    let tx = null; try { tx = carbonTextures(renderer); } catch (e) { tx = null; }
    const m = new THREE.MeshPhysicalMaterial({ color: tx ? 0xffffff : 0x141416, metalness: 0.25, roughness: 0.35, clearcoat: 0.6, clearcoatRoughness: 0.18, side: THREE.DoubleSide });
    if (tx) { m.map = tx.map; m.normalMap = tx.normalMap; m.normalScale = new THREE.Vector2(0.35, 0.35); m.anisotropy = 0.4; m.anisotropyMap = tx.anisotropyMap; }
    return m;
  }

  // ════════════════════════════ builders ════════════════════════════
  const T_BUILD = {};
  function timed(name, fn) { const t0 = performance.now(); const r = fn(); T_BUILD[name] = +(performance.now() - t0).toFixed(1); return r; }

  // ── main shell loft + all cuts ──
  function buildShell() {
    const Z = stations(), V = VGRID, NI = Z.length, NJ = V.length;
    const pool = new Pool(bodyEvalQ);
    let tq = performance.now(); const lap = (k) => { const t = performance.now(); T_BUILD['shell.' + k] = +(t - tq).toFixed(1); tq = t; };
    for (let i = 0; i < NI; i++) for (let j = 0; j < NJ; j++) { const e = bodyEval(Z[i], V[j]); pool.add(e.p, e.n, [Z[i], V[j]], e.uv); }
    lap('loft');
    let T = [];
    for (let i = 0; i < NI - 1; i++) for (let j = 0; j < NJ - 1; j++) { const a = i * NJ + j, b = a + 1, c = a + NJ, d = c + 1; T.push(a, c, b, b, c, d); }
    // ── cut list (stage 2 appends intakes / inlets / grille / wing recess here) ──
    T = split(pool, T, archSDF(ARCH[0]), 0, 1, 'pos').pos;
    T = split(pool, T, archSDF(ARCH[1]), 0, 2, 'pos').pos;
    T = split(pool, T, canopySDF, 0, 5, 'pos').pos;
    T = split(pool, T, engineGlassSDF, 0, 6, 'pos').pos;
    lap('stage1cuts');
    // stage 2: lamp covers, S-duct exits, arch gills, side intakes, wing recess (neg sides kept for lenses / floors)
    const lamp = split(pool, T, lampSDF, 0, TAG_LAMP); T = lamp.pos; lap('lamp');
    // combined passes (one triangle sweep each); new vertices are tagged by region
    const bf = split(pool, T, (p) => Math.min(bboccheSDF(p), feritoieSDF(p)), 0, (p) => (p[2] < -1.5 ? TAG_BOC : TAG_FER)); T = bf.pos; lap('bocFer');
    const zc = (t, i) => (pool.P[t[i] * 3 + 2] + pool.P[t[i + 1] * 3 + 2] + pool.P[t[i + 2] * 3 + 2]) / 3;
    const pick = (t, f) => { const o = []; for (let i = 0; i < t.length; i += 3) if (f(zc(t, i))) o.push(t[i], t[i + 1], t[i + 2]); return o; };
    const pw = split(pool, T, (p) => Math.min(presaSDF(p), wingRecessSDF(p), airboxSDF(p)), 0, (p) => (p[1] < 0.70 ? TAG_PRESA : p[2] > 1.9 ? TAG_WING : TAG_AIRBOX)); T = pw.pos;
    lap('presaWingAirbox');
    const boc = { neg: pick(bf.neg, (z) => z < -1.5) }, fer = { neg: pick(bf.neg, (z) => z >= -1.5) }, wr = { neg: pick(pw.neg, (z) => z > 1.9) };
    const d = split(pool, T, doorSDF, 0.004, TAG_DOOR); lap('door');
    return { pool, bodyT: d.pos, doorT: d.neg, NI, NJ, Z, lampT: lamp.neg, bocT: boc.neg, ferT: fer.neg, wingT: wr.neg };
  }

  // door inner panel: the same door region on a coarse (30 mm × every other v) loft — it is a dark, soft, 45 mm
  // offset surface, so the full shell resolution is wasted there (saves ≈ 19k triangles for the pair)
  function buildDoorInner() {
    const Zc = []; for (let z = -0.93; z <= 0.585; z += 0.03) Zc.push(+z.toFixed(4));
    const Vc = VGRID.filter((v, i) => i % 2 === 0 || i === VGRID.length - 1), NJ = Vc.length;
    const evalS = (q) => { // position on the skin, normal blurred over ±0.9 v-segments (≈ ±6 cm across the crease)
      const e = bodyEval(q[0], q[1]); let n = [0, 0, 0];
      for (const dv of [-0.9, -0.45, 0, 0.45, 0.9]) n = v3.add(n, bodyEval(q[0], clamp(q[1] + dv, 0, NSEG)).n);
      return { p: e.p, n: v3.norm(n), uv: e.uv };
    };
    const pool = new Pool(evalS);
    for (const z of Zc) for (const v of Vc) { const e = evalS([z, v]); pool.add(e.p, e.n, [z, v], e.uv); }
    let T = [];
    for (let i = 0; i < Zc.length - 1; i++) for (let j = 0; j < NJ - 1; j++) { const a = i * NJ + j, b = a + 1, c = a + NJ, d = c + 1; T.push(a, c, b, b, c, d); }
    T = split(pool, T, canopySDF, 0, 5, 'pos').pos;
    T = split(pool, T, doorSDF, 0.004, TAG_DOOR, 'neg').neg;
    return { pool, T };
  }

  // ── wheel arches: rolled lip (paint) + tub liner (dark) + inner wall ──
  function buildArch(A) {
    const R = A.r, prof = A.prof, xIn = prof[0][0];
    const tubR = mono(prof);
    const samples = [];
    const yBot = (z) => fy.F(z) + 0.004;
    const nV = 10, nC = 84;
    for (let k = 0; k < nV; k++) samples.push({ y: lerp(yBot(A.z - R), A.y, k / nV), z: A.z - R, ey: 0, ez: -1 });
    for (let k = 0; k <= nC; k++) { const ps = -PI / 2 + PI * k / nC; samples.push({ y: A.y + R * Math.cos(ps), z: A.z + R * Math.sin(ps), ey: Math.cos(ps), ez: Math.sin(ps) }); }
    for (let k = 1; k <= nV; k++) samples.push({ y: lerp(A.y, yBot(A.z + R), k / nV), z: A.z + R, ey: 0, ez: 1 });
    const NCURL = 7, NT = 9, NP = NCURL + NT;
    const pts = [];
    for (const s of samples) {
      const sec = getSection(s.z);
      let lo = V_K, hi = NSEG;
      if (secAt(sec, hi).y >= s.y) lo = hi; else for (let it = 0; it < 40; it++) { const m = (lo + hi) / 2; if (secAt(sec, m).y > s.y) lo = m; else hi = m; }
      const e = bodyEval(s.z, (lo + hi) / 2), p = e.p, n = e.n;
      const er = [0, s.ey, s.ez];
      let tin = v3.sub(v3.scale(er, -1), v3.scale(n, -v3.dot(n, er)));
      tin = v3.norm(tin);
      const rl = 0.0045;
      for (let k = 0; k < NCURL; k++) {
        const ph = PI * k / (NCURL - 1);
        pts.push({ p: v3.add(p, v3.add(v3.scale(tin, rl * Math.sin(ph)), v3.scale(n, -rl * (1 - Math.cos(ph))))), uv: [s.z, k * 0.003] });
      }
      const x0 = p[0] - 0.022;
      for (let k = 0; k < NT; k++) {
        const t = k / (NT - 1), x = lerp(x0, xIn, Math.pow(t, 0.8));
        const dl = k === 0 ? Math.max(tubR(x) - R, 0.011) : Math.max(tubR(x) - R, lerp(0.008, -1, sstep(0.04, 0.10, x0 - x)));
        const yq = s.y + s.ey * dl, zq = s.z + s.ez * dl;
        let xq = x;
        if (s.ey < 0.45 && dl > 0) xq = Math.min(xq, sideX(yq, zq) - 0.007); // never break through the skin where it recedes (scallop / sill)
        pts.push({ p: [xq, yq, zq], uv: [s.z, 0.03 + (x0 - x)] });
      }
    }
    const rows = samples.length;
    // normals: lip faces out of the skin at k=0, tub faces the wheel (toward the axle / outboard)
    gridNormals(pts, rows, NP, (p, i, k) => {
      const s = samples[i];
      if (k === 0) return bodyEval(s.z, V_K + 0.5).n; // any outward-ish reference
      if (k < NCURL) return [0, -s.ey, -s.ez];
      return [0, -s.ey, -s.ez];
    });
    // first ring must match the skin normal exactly
    for (let i = 0; i < rows; i++) { const s = samples[i]; const q = pts[i * NP]; void s; void q; }
    const lipPts = [], tubPts = [];
    for (let i = 0; i < rows; i++) {
      for (let k = 0; k <= NCURL; k++) lipPts.push(pts[i * NP + k]);
      for (let k = NCURL; k < NP; k++) tubPts.push(pts[i * NP + k]);
    }
    const lip = gridGeo(lipPts, rows, NCURL + 1, false);
    const tub = gridGeo(tubPts, rows, NP - NCURL, false);
    fixWinding(lip); fixWinding(tub);
    // inner wall (x = xIn): fan from the axle centre to the tub's innermost ring
    const P = [], N = [], UV = [], I = [];
    P.push(xIn, A.y, A.z); N.push(1, 0, 0); UV.push(A.z, A.y);
    for (let i = 0; i < rows; i++) { const q = pts[i * NP + NP - 1].p; P.push(q[0], q[1], q[2]); N.push(1, 0, 0); UV.push(q[2], q[1]); }
    for (let i = 0; i < rows - 1; i++) I.push(0, i + 1, i + 2);
    const wall = makeGeo(P, N, UV, I); fixWinding(wall);
    return { lip, tub, wall };
  }
  // make each triangle's winding agree with its vertex normals (robust for procedurally swept strips)
  function fixWinding(g) {
    const p = g.attributes.position.array, n = g.attributes.normal.array, idx = g.index.array;
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
      const e1 = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]], e2 = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
      const fn = v3.cross(e1, e2);
      const vn = [n[a] + n[b] + n[c], n[a + 1] + n[b + 1] + n[c + 1], n[a + 2] + n[b + 2] + n[c + 2]];
      if (v3.dot(fn, vn) < 0) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
    }
  }

  // ── canopy: one heightfield-like loft; windscreen / DLO / paint / door parts by exact SDF splits ──
  function buildCanopy() {
    // per-row deck correction at the windscreen base
    const NW = 64;
    const cd = new Float64Array(NW + 1);
    cowlDelta = null;
    for (let j = 0; j <= NW; j++) { const w = j / NW, x0 = 0.74 * w, zs = zCowl(x0); const yb = bodyYAt(x0, zs); cd[j] = yb + 0.0015 - canopyPoint(0, w)[1]; }
    cowlDelta = (w) => { const t = clamp(w, 0, 1) * NW, i = Math.min(NW - 1, t | 0); return cd[i] + (cd[i + 1] - cd[i]) * (t - i); };
    const NS = 92, NWc = 50;
    const pool = new Pool(canopyEval);
    for (let i = 0; i <= NS; i++) for (let j = 0; j <= NWc; j++) {
      const s = i / NS, w = j / NWc, e = canopyEval([s, w]);
      pool.add(e.p, e.n, [s, w], e.uv);
    }
    const C = NWc + 1; let T = [];
    for (let i = 0; i < NS; i++) for (let j = 0; j < NWc; j++) { const a = i * C + j, b = a + 1, c = a + C, d = c + 1; T.push(a, c, b, b, c, d); }
    const ws = split(pool, T, windscreenSDF, 0, TAG_WS);
    const dr = split(pool, ws.pos, doorSDF, 0.004, TAG_DOOR);
    const dl = split(pool, dr.neg, dloSDF, 0, TAG_DLO);
    return { pool, wsT: ws.neg, fixT: dr.pos, doorPaintT: dl.pos, doorGlassT: dl.neg };
  }
  // distance from each glass vertex to the glass-region boundary (for the frit). fn.uv(v) = [s, d]: s is the arc length of
  // the nearest boundary point along its chained edge, so the frit's halftone grid runs in rows parallel to the edge with
  // metric (round) cells on the glass itself; a closed loop's length is rounded to whole FRIT_PITCH cells (no seam).
  function fritDistances(pool, tris, excludeEdge) {
    const edges = boundaryEdges(tris, excludeEdge ? (a, b) => !excludeEdge(pool.p(a), pool.p(b)) : null);
    const segs = edges.map(([a, b]) => [pool.p(a), pool.p(b)]);
    const next = new Map(), hasIn = new Set(), S = new Map(), E = new Map(); // E: closed loop → its (rounded) length at the start vertex
    edges.forEach(([a, b], i) => { next.set(a, i); hasIn.add(b); });
    const walk = (start, loop) => {
      const chain = []; let v = start, L = 0;
      while (next.has(v) && !S.has(v)) { S.set(v, L); const i = next.get(v); chain.push(v); L += v3.len(v3.sub(segs[i][1], segs[i][0])); v = edges[i][1]; }
      if (!S.has(v)) S.set(v, L);
      if (loop && L > 0) { const k = Math.max(1, Math.round(L / FRIT_PITCH)) * FRIT_PITCH / L; for (const c of chain) S.set(c, S.get(c) * k); E.set(start, L * k); }
      return L;
    };
    for (const [a] of edges) if (!hasIn.has(a) && !S.has(a)) walk(a, false);
    for (const [a] of edges) if (!S.has(a)) walk(a, true);
    const cache = new Map();
    const near = (v) => {
      let r = cache.get(v); if (r !== undefined) return r;
      const p = pool.p(v); let d = 1, s = 0;
      segs.forEach(([a, b], i) => {
        const ab = v3.sub(b, a), ap = v3.sub(p, a); const t = clamp(v3.dot(ap, ab) / (v3.dot(ab, ab) || 1e-12), 0, 1);
        const q = v3.add(a, v3.scale(ab, t)); const dd = v3.len(v3.sub(p, q));
        if (dd < d) { d = dd; const sa = S.get(edges[i][0]), sb = S.get(edges[i][1]); s = sa + ((sb > sa ? sb : E.get(edges[i][1]) ?? sa + v3.len(ab)) - sa) * t; }
      });
      r = [s, d]; cache.set(v, r); return r;
    };
    const fn = (v) => near(v)[1];
    fn.uv = near;
    return fn;
  }

  // ── engine glass (Vetrina motore): crowned panel on the tunnel edges, vents in-shader, black gasket band ──
  function buildEngineGlass() {
    const NZ = 56, NWg = 22, pts = [], fr = [];
    for (let i = 0; i <= NZ; i++) {
      const z = EG0 + (EG1 - EG0) * i / NZ;
      const hw = egHW(z), hwe = egHWE(z);
      const yEdge = bodyYAt(hw, z) + 0.003;
      const crown = Math.max(0.006, topLine(z) - yEdge) - 0.009 * (1 - sstep(EG0, EG0 + 0.10, z));
      for (let j = 0; j <= NWg; j++) {
        const x = hwe * j / NWg;
        const y = yEdge + crown * (1 - (x / hw) * (x / hw));
        pts.push({ p: [x, y, z], uv: [z, x] });
        fr.push(Math.min(hwe - x, EG1 - z + (hw - hwe) * 0.0, z - EG0 + 0.03));
      }
    }
    gridNormals(pts, NZ + 1, NWg + 1, () => [0, 1, 0]);
    for (let i = 0; i <= NZ; i++) { const n = pts[i * (NWg + 1)].n; pts[i * (NWg + 1)].n = v3.norm([0, n[1], n[2]]); }
    const glass = gridGeo(pts, NZ + 1, NWg + 1, false, fr); fixWinding(glass);
    // gasket: vertical black band under the outer edge (sides + rear end)
    const G = [], GN = [], GUV = [], GI = [];
    const edge = [];
    for (let i = 0; i <= NZ; i++) edge.push(pts[i * (NWg + 1) + NWg].p);
    for (let j = NWg - 1; j >= 0; j--) edge.push(pts[NZ * (NWg + 1) + j].p);
    for (let k = 0; k < edge.length; k++) {
      const p = edge[k], q = edge[Math.min(edge.length - 1, k + 1)], o = edge[Math.max(0, k - 1)];
      const t = v3.norm(v3.sub(q, o)); const out = v3.norm(v3.cross(t, [0, 1, 0]));
      G.push(p[0], p[1] + 0.001, p[2], p[0] + out[0] * 0.002, p[1] - 0.012, p[2] + out[2] * 0.002);
      GN.push(out[0], 0.2, out[2], out[0], 0.2, out[2]); GUV.push(p[2], 0, p[2], 0.01);
      if (k < edge.length - 1) { const b = k * 2; GI.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); }
    }
    const gasket = makeGeo(G, GN, GUV, GI); fixWinding(gasket);
    return { glass, gasket };
  }

  // ── cockpit bulkhead glass (vertical, z 0.625) ──
  function buildBulkhead() {
    const NX = 24, NY = 16, pts = [], fr = [];
    const z = 0.628, xMax = 0.54;
    for (let i = 0; i <= NY; i++) for (let j = 0; j <= NX; j++) {
      const x = xMax * j / NX;
      const top = canopyH(x, 0.60, fx.G(0.60), fy.G(0.60)) - 0.03;
      const y = lerp(0.36, top, i / NY);
      pts.push({ p: [x, y, z], n: [0, 0, -1], uv: [x, y] });
      fr.push(Math.min(xMax - x, y - 0.36, top - y));
    }
    const g = gridGeo(pts, NY + 1, NX + 1, false, fr); fixWinding(g);
    return g;
  }

  // ── nose: one front face (z = zfFace(x)) bounded by the loft's station-0 outline, with the bocca and the two
  //    Pontone inlets cut by the SDF clipper; boundary vertices snapped to the loft so the seam is watertight.
  const MOUTH = DT.noseFace.mouth;
  const INLET = { x0: 0.625, x1: 0.838, y0: 0.145, y1: 0.335, r: 0.062, depth: DT.noseFace.pontoneInlet.depth };
  const sdMouth = (x, y) => { const ex = x / MOUTH.a, ey = (y - MOUTH.cy) / MOUTH.b; return (Math.hypot(ex, ey) - 1) * Math.min(MOUTH.a, MOUTH.b) * 1.2; };
  const INLET_POLY = roundPoly([[0.630, 0.152], [0.784, 0.152], [0.786, 0.306], [0.630, 0.280]], 0.042); // ≥ 35 mm painted frame to the pontoon's leading edge
  const sdInlet = (x, y) => sdPoly(x, y, INLET_POLY);
  function faceEval(q) {
    const x = q[0], y = q[1], e = 0.002;
    const dz = (zfFace(x + e) - zfFace(Math.max(0, x - e))) / (x + e - Math.max(0, x - e));
    const dzy = (zfXY(x, y + e) - zfXY(x, Math.max(0, y - e))) / (y + e - Math.max(0, y - e));
    const dzx = (zfXY(x + e, y) - zfXY(Math.max(0, x - e), y)) / (x + e - Math.max(0, x - e));
    void dz;
    return { p: [x, y, zfXY(x, y)], n: v3.norm([x < 1e-6 ? 0 : dzx, dzy, -1]), uv: [x, y] };
  }
  // closed tube following a 2D outline (x,y) from the face back to zBack; normals face the tube axis
  function ductGeo(outline2d, zBack, shrink = 0.03) {
    const n = outline2d.length, ND = 5, pts = [];
    let cx = 0, cy = 0; for (const o of outline2d) { cx += o[0] / n; cy += o[1] / n; }
    for (let i = 0; i < n; i++) {
      const [x, y] = outline2d[i];
      const a = outline2d[(i + n - 1) % n], b = outline2d[(i + 1) % n];
      const t = [b[0] - a[0], b[1] - a[1]]; let nr = [-t[1], t[0]]; const l = Math.hypot(nr[0], nr[1]) || 1; nr = [nr[0] / l, nr[1] / l];
      if (nr[0] * (cx - x) + nr[1] * (cy - y) < 0) nr = [-nr[0], -nr[1]];
      for (let k = 0; k <= ND; k++) {
        const f = k / ND, sc = 1 - shrink * f;
        pts.push({ p: [cx + (x - cx) * sc, cy + (y - cy) * sc, lerp(zfXY(x, y) + 0.001, zBack, f)], n: [nr[0], nr[1], 0], uv: [x, y] });
      }
    }
    pts.push(...pts.slice(0, ND + 1)); // close the loop
    const tube = gridGeo(pts, n + 1, ND + 1, false); fixWinding(tube);
    const P = [cx, cy, zBack], N = [0, 0, -1], UV = [0, 0], I = [];
    for (let i = 0; i <= n; i++) { const q = pts[i * (ND + 1) + ND].p; P.push(q[0], q[1], q[2]); N.push(0, 0, -1); UV.push(q[0], q[1]); if (i < n) I.push(0, i + 1, i + 2); }
    const back = makeGeo(P, N, UV, I); fixWinding(back);
    return merge([tube, back]);
  }
  function buildNose() {
    // station-0 outline of the loft (post roll-over) + bottom closure along the splitter + the centreline
    const loop = VGRID.map(v => bodyPoint(zN, v));
    const last = loop[loop.length - 1];
    const poly = loop.map(p => [p[0], p[1]]);
    for (let k = 1; k <= 12; k++) poly.push([lerp(last[0], -0.01, k / 12), last[1]]);
    poly.push([-0.01, loop[0][1]]);
    const pool = new Pool(faceEval);
    const X0 = 0, X1 = 0.92, Y0 = 0.08, Y1 = 0.56, H = 0.011;
    const NX = Math.ceil((X1 - X0) / H), NY = Math.ceil((Y1 - Y0) / H);
    for (let j = 0; j <= NY; j++) for (let i = 0; i <= NX; i++) { const e = faceEval([X0 + (X1 - X0) * i / NX, Y0 + (Y1 - Y0) * j / NY]); pool.add(e.p, e.n, [e.p[0], e.p[1]], e.uv); }
    let T = [];
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const a = j * (NX + 1) + i, b = a + 1, c = a + NX + 1, d = c + 1; T.push(a, b, c, b, d, c); }
    const TAG_LOOP = 11;
    T = split(pool, T, (p) => sdPoly(p[0], p[1], poly), 0, TAG_LOOP, 'neg').neg;
    T = split(pool, T, (p) => sdMouth(p[0], p[1]), 0, 12, 'pos').pos;
    T = split(pool, T, (p) => sdInlet(p[0], p[1]), 0, 13, 'pos').pos;
    // snap the loop-boundary vertices onto the loft's station-0 curve (x, y, z); loopS = position along the loop
    // (segment k + t) of each vertex that lies on it, for the seam weld in createBody (weldSeam)
    const loopS = new Map();
    for (let i = 0; i < pool.count; i++) {
      if (pool.tag[i] !== TAG_LOOP) continue;
      const x = pool.P[i * 3], y = pool.P[i * 3 + 1];
      let best = 1e9, bz = null, bs = 0;
      for (let k = 0; k < loop.length - 1; k++) {
        const a = loop[k], b = loop[k + 1], ex = b[0] - a[0], ey = b[1] - a[1];
        const t = clamp(((x - a[0]) * ex + (y - a[1]) * ey) / (ex * ex + ey * ey || 1e-12), 0, 1);
        const d = Math.hypot(x - a[0] - ex * t, y - a[1] - ey * t); if (d < best) { best = d; bz = a[2] + (b[2] - a[2]) * t; bs = k + t; }
      }
      if (bz !== null && best < 0.004) pool.P[i * 3 + 2] = bz;
      if (best < 0.0005) loopS.set(i, bs);
    }
    // triangles were built with the +z-facing winding of the (x, y) grid → flip to face forward (−z)
    for (let i = 0; i < T.length; i += 3) { const t = T[i + 1]; T[i + 1] = T[i + 2]; T[i + 2] = t; }
    const face = () => { const g = poolGeo(pool, T); fixWinding(g); return g; }; // built after weldSeam
    // mouth recess (to the S-duct back-plate at z −2.25) and Pontone inlet ducts (0.25 deep)
    const mo = []; for (let i = 0; i <= 40; i++) { const t = PI / 2 - PI * i / 40; mo.push([MOUTH.a * Math.cos(t), MOUTH.cy + MOUTH.b * Math.sin(t)]); }
    const mouthOutline = [...mo, ...mo.slice(1, -1).reverse().map(p => [-p[0], p[1]])];
    const mouthGeo = ductGeo(mouthOutline, -2.25, 0.04);
    // mouthGeo covers both halves: pre-mirror it by halving → keep as-is and do not mirror (handled by caller)
    const io = INLET_POLY.map(p => [p[0], p[1]]);
    const inletGeo = ductGeo(io, zfFace(0.73) + INLET.depth, 0.10);
    return { face, mouth: mouthGeo, inlet: inletGeo, loop, pool, T, loopS };
  }
  // Weld a face patch to the loft row it was snapped to (nose face ↔ station 0, Kamm face ↔ last station). Both boundaries lie on the same polyline
  // but were sampled differently: the face's cut points sit inside the loft's row edges (T-junctions) and the face cuts
  // across each loft vertex with a chord, which rasterised as a dotted line of pinholes along the seam. Each side gets
  // the other side's boundary vertices (exact copies) and the affected triangles are fanned, so both meshes share one
  // polyline with identical vertices → watertight.
  function weldSeam(sp, sT, rowVal, rowBase, fp, fT, fS, faceN) {
    const EPS = 1e-7, rowS = (i) => { // loop position of a loft row vertex from its v parameter
      const v = sp.Q[i * 2 + 1]; let lo = 0, hi = VGRID.length - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (VGRID[m] > v) hi = m; else lo = m; }
      return lo + (v - VGRID[lo]) / (VGRID[hi] - VGRID[lo] || 1);
    };
    const onRow = (i) => sp.Q[i * 2] === rowVal;
    const fan = (T, t, a, b, c, mids) => { // triangle t → fan a, mids…, b around c (same winding); extra triangles appended
      const seq = [a, ...mids, b]; T[t] = seq[0]; T[t + 1] = seq[1]; T[t + 2] = c;
      for (let k = 1; k < seq.length - 1; k++) T.push(seq[k], seq[k + 1], c);
    };
    // face boundary vertices sorted by loop position; loft row vertex j (loop point j) = pool id rowBase + j
    const fv = [...fS.entries()].sort((p, q) => p[1] - q[1]);
    let addS = 0, addF = 0;
    // 1) loft side: insert face boundary vertices into loft row edges
    for (let t = 0; t < sT.length; t += 3) {
      for (let e = 0; e < 3; e++) {
        const a = sT[t + e], b = sT[t + (e + 1) % 3], c = sT[t + (e + 2) % 3];
        if (!onRow(a) || !onRow(b) || onRow(c)) continue;
        const sa = rowS(a), sb = rowS(b), lo = Math.min(sa, sb) + EPS, hi = Math.max(sa, sb) - EPS;
        const inside = fv.filter(([, s]) => s > lo && s < hi);
        if (!inside.length) continue;
        if (sa > sb) inside.reverse();
        const na = sp.n(a), nb = sp.n(b), va = sp.Q[a * 2 + 1], vb = sp.Q[b * 2 + 1];
        const mids = inside.map(([fi, s]) => {
          const f = (s - sa) / (sb - sa), n = v3.norm(v3.add(v3.scale(na, 1 - f), v3.scale(nb, f)));
          return sp.add(fp.p(fi), n, [rowVal, lerp(va, vb, f)], [sp.UV[a * 2] + (sp.UV[b * 2] - sp.UV[a * 2]) * f, sp.UV[a * 2 + 1] + (sp.UV[b * 2 + 1] - sp.UV[a * 2 + 1]) * f]);
        });
        addS += mids.length; fan(sT, t, a, b, c, mids); break;
      }
    }
    // 2) face side: insert the loft row vertices (exact positions) into the face's boundary edges
    const cnt = new Map(), key = (a, b) => (a < b ? a * 4194304 + b : b * 4194304 + a);
    for (let t = 0; t < fT.length; t += 3) for (let e = 0; e < 3; e++) { const k = key(fT[t + e], fT[t + (e + 1) % 3]); cnt.set(k, (cnt.get(k) || 0) + 1); }
    for (let t = 0; t < fT.length; t += 3) {
      for (let e = 0; e < 3; e++) {
        const a = fT[t + e], b = fT[t + (e + 1) % 3], c = fT[t + (e + 2) % 3];
        if (!fS.has(a) || !fS.has(b) || cnt.get(key(a, b)) !== 1) continue;
        const sa = fS.get(a), sb = fS.get(b), js = [];
        for (let j = Math.floor(Math.min(sa, sb)) + 1; j < Math.max(sa, sb) - EPS; j++) if (j > Math.min(sa, sb) + EPS) js.push(j);
        if (!js.length) continue;
        if (sa > sb) js.reverse();
        const mids = js.map((j) => { const p = sp.p(rowBase + j); const i = fp.add(p, faceN(p), [p[0], p[1]], [p[0], p[1]], fp.tag[a]); fS.set(i, j); return i; });
        addF += mids.length; fan(fT, t, a, b, c, mids); e = -1; // rescan the reshaped triangle (a corner may have a 2nd boundary edge)
      }
    }
    return { addS, addF };
  }

  // ── flying buttresses (Archi rampanti): lens-section sweep, body colour on top, carbon underneath ──
  function buildButtress() {
    const spine = DT.buttressSpine;
    const zs = mono(spine.map(p => [p[2], p[0]])), ys = mono(spine.map(p => [p[2], p[1]]));
    const z0 = spine[0][2] - 0.05, z1 = spine[spine.length - 1][2] + 0.06;
    const NZ = 72, NA = 16, W = DT.buttressSection.width / 2, H = DT.buttressSection.height;
    const top = [], bot = [];
    // spine sinks into the canopy at the front and into the haunch at the back
    const P = (z) => [zs(z), ys(z) - 0.012 * (1 - sstep(z0, z0 + 0.12, z)) - 0.060 * sstep(z1 - 0.16, z1, z), z];
    for (let i = 0; i <= NZ; i++) {
      const z = lerp(z0, z1, i / NZ), c = P(z);
      const t = v3.norm(v3.sub(P(z + 0.003), P(z - 0.003)));
      let side = v3.norm(v3.cross(t, [0, 1, 0])); if (side[0] < 0) side = v3.scale(side, -1);
      let up = v3.norm(v3.cross(t, side)); if (up[1] < 0) up = v3.scale(up, -1);
      const grow = 0.12 + 0.88 * sstep(z0, z0 + 0.20, z);           // emerges from the roof rail
      const wz = W * (0.9 + 0.35 * sstep(z1 - 0.35, z1, z)) * (0.55 + 0.45 * grow); // flares slightly as it lands on the haunch
      for (let k = 0; k <= NA; k++) {
        const a = PI * k / NA, ca = Math.cos(a), sa = Math.sin(a);
        // blade: flat-sided superellipse, rounded crown (top 60 % of the height, body colour)
        const lx = wz * Math.sign(ca) * Math.pow(Math.abs(ca), 0.45);
        top.push({ p: v3.add(c, v3.add(v3.scale(side, lx), v3.scale(up, H * 0.60 * grow * Math.pow(sa, 1.6)))), uv: [z, k / NA * 0.1] });
        // underside: carbon, tapering to a keel
        bot.push({ p: v3.add(c, v3.add(v3.scale(side, lx * (0.55 + 0.45 * Math.pow(Math.abs(ca), 0.6))), v3.scale(up, -H * 0.40 * grow * Math.pow(sa, 0.7)))), uv: [z * 3, lx * 3] });
      }
    }
    const hintT = (p, i) => { const z = lerp(z0, z1, i / NZ); return v3.sub(p, P(z)); };
    gridNormals(top, NZ + 1, NA + 1, hintT); gridNormals(bot, NZ + 1, NA + 1, hintT);
    const gt = gridGeo(top, NZ + 1, NA + 1, false), gb = gridGeo(bot, NZ + 1, NA + 1, false);
    fixWinding(gt); fixWinding(gb);
    return { paint: gt, carbon: gb };
  }

  // ── flat carbon underbody + diffuser roof + splitter blade (lip 20 mm ahead of the face, ±0.62) ──
  // splitter lip height across x: a 12 mm blade whose top ramps smoothly over its outer 15 cm down to the skirt's lower
  // edge (the face / F row, y 0.110), so seen from the front the painted lower edge is one level line out to the pontoon
  // skirts. (An up-curled tip with a vertical end plate put a 2 cm step and a black tab in that line at x ±0.62.)
  const splitTopY = (x) => lerp(DT.splitter.y1, fy.F(zN) + 0.0008, s5(DT.splitter.halfWidth - 0.15, DT.splitter.halfWidth, x));
  function xSplit(z) { // splitter plan outline: z = zfFace(x) − lipAhead
    const la = DT.splitter.lipAhead; if (z <= zfFace(0) - la) return 0; if (z >= zfFace(DT.splitter.halfWidth) - la) return DT.splitter.halfWidth;
    let lo = 0, hi = DT.splitter.halfWidth; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (zfFace(m) - la < z) lo = m; else hi = m; } return lo;
  }
  function buildUnderbody() {
    const NX = 8, pts = [], Zs = [];
    const ZD = 1.45; // diffuser roof starts here (own satin material; the grid gets a shared row at ZD)
    for (let z = zN; z < zT; ) { if (z > ZD && Zs[Zs.length - 1] < ZD) Zs.push(ZD); Zs.push(z); z += z < -2.2 ? 0.004 : z > 2.3 ? 0.008 : 0.03; }
    Zs.push(zT);
    const inArch = (z) => { for (const A of ARCH) { const d = Math.abs(z - A.z) - A.r; if (d < 0.01) return sstep(0.01, -0.01, d); } return 0; };
    const hwAt = (z) => {
      let hw = z < -2.279 ? xSplit(z) : Math.max(fx.F(z) - 0.004, z < -2.10 ? DT.splitter.halfWidth : 0);
      return lerp(hw, floorPlanFn(z), inArch(z));
    };
    for (const z of Zs) {
      const hw = hwAt(z), y = z < ZD ? DT.floorY : diffRoof(z) - 0.004;
      for (let j = 0; j <= NX; j++) { const x = hw * j / NX; pts.push({ p: [x, y, z], n: [0, -1, 0], uv: [x, z] }); }
    }
    gridNormals(pts, Zs.length, NX + 1, () => [0, -1, 0]);
    const kD = Zs.indexOf(ZD), C = NX + 1;
    const g = gridGeo(pts.slice(0, (kD + 1) * C), kD + 1, C, false); fixWinding(g);
    const gd = gridGeo(pts.slice(kD * C), Zs.length - kD, C, false); fixWinding(gd);
    // splitter lip band (front edge), sampled in x — densest toward the tip
    const ed = [];
    for (let k = 0, NL = 64; k <= NL; k++) { const x = DT.splitter.halfWidth * Math.sin(0.5 * PI * k / NL); ed.push([x, zfFace(x) - DT.splitter.lipAhead]); }
    const P = [], N = [], UV = [], I = [];
    for (let k = 0; k < ed.length; k++) {
      const a = ed[Math.max(0, k - 1)], b = ed[Math.min(ed.length - 1, k + 1)];
      let nx = b[1] - a[1], nz = -(b[0] - a[0]); const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l; if (nz > 0) { nx = -nx; nz = -nz; }
      P.push(ed[k][0], DT.splitter.y0, ed[k][1], ed[k][0], splitTopY(ed[k][0]), ed[k][1]); N.push(nx, 0, nz, nx, 0, nz); UV.push(ed[k][0], 0, ed[k][0], splitTopY(ed[k][0]) - DT.splitter.y0);
      if (k < ed.length - 1) { const o = k * 2; I.push(o, o + 2, o + 1, o + 1, o + 2, o + 3); }
    }
    const lip = makeGeo(P, N, UV, I); fixWinding(lip);
    // diffuser side seal: the roof now runs below the shell's lower (F) edge behind the rear arch, so a vertical satin
    // strip at the roof's outer edge closes the slot between them (tucked 4 mm up into the shell)
    const SP = [], SN = [], SUV = [], SI = [];
    for (const z of Zs) {
      if (z < 1.80) continue;
      const hw = hwAt(z), y0 = diffRoof(z) - 0.004, y1 = Math.max(y0 + 0.001, fy.F(z) + 0.004), k = SP.length / 3;
      SP.push(hw, y0, z, hw, y1, z); SN.push(1, 0, 0, 1, 0, 0); SUV.push(z, 0, z, y1 - y0);
      if (k) SI.push(k - 2, k, k - 1, k - 1, k, k + 1);
    }
    const seal = makeGeo(SP, SN, SUV, SI); fixWinding(seal);
    // outboard side of the floor's nose (x = halfWidth, from the lip tip back to z −2.279): a strip up to the face's lower
    // edge closes the lip's end and the slot between floor and face there (the old end plate used to cover it)
    const xs = DT.splitter.halfWidth, za = ed[ed.length - 1][1], zb = -2.279, ys = fy.F(zN) + 0.0008;
    const side = makeGeo([xs, DT.splitter.y0, za, xs, ys, za, xs, DT.splitter.y0, zb, xs, ys, zb], [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0],
      [za, 0, za, ys - DT.splitter.y0, zb, 0, zb, ys - DT.splitter.y0], [0, 2, 1, 1, 2, 3]); fixWinding(side);
    return { floor: merge([g, side]), lip, diffuser: merge([gd, seal]) };
  }

  // ════════════════════════════ STAGE 2: details, lights, aero, badging ════════════════════════════
  // Everything below is generated procedurally; openings are real SDF cuts in the pooled skin (exact edges on the
  // analytic surface) with extruded recess walls / floors, so nothing ever looks into the void.
  const TAG_LAMP = 20, TAG_BOC = 21, TAG_FER = 22, TAG_PRESA = 23, TAG_WING = 24, TAG_AIRBOX = 25;
  const TAG_TLOOP = 30, TAG_TGRILLE = 31, TAG_TRING = 32;
  const DEG = PI / 180;

  // ── skin queries ──
  // upper chain (C … M): x grows with v. Solves the nose warp so the returned point lies at the requested z.
  function skinUpper(x, z) {
    let zn = z, e = null;
    for (let it = 0; it < 5; it++) {
      const zc = clamp(zn, zN, zT), sec = getSection(zc);
      let lo = 0, hi = V_A;
      if (secAt(sec, hi).x <= x) lo = hi;
      else for (let k = 0; k < 34; k++) { const m = (lo + hi) / 2; if (secAt(sec, m).x < x) lo = m; else hi = m; }
      e = bodyEval(zc, (lo + hi) / 2);
      const dz = z - e.p[2]; if (Math.abs(dz) < 2e-5) break; zn += dz;
    }
    return e;
  }
  // outer / lower chain (K … F): y falls with v. Fast (section curve only, stations quantised to 1 mm, no warp).
  function sideX(y, z) {
    const sec = getSection(Math.round(z * 1000) / 1000);
    let lo = V_K, hi = NSEG;
    if (secAt(sec, hi).y >= y) return secAt(sec, hi).x;
    for (let k = 0; k < 34; k++) { const m = (lo + hi) / 2; if (secAt(sec, m).y > y) lo = m; else hi = m; }
    return secAt(sec, (lo + hi) / 2).x;
  }
  // nearest ray hit on pooled triangles (Möller–Trumbore), interpolated normal
  function rayTris(pool, tris, o, d) {
    const P = pool.P, N = pool.N; let bt = Infinity, hit = null;
    for (let i = 0; i < tris.length; i += 3) {
      const ia = tris[i] * 3, ib = tris[i + 1] * 3, ic = tris[i + 2] * 3;
      const e1 = [P[ib] - P[ia], P[ib + 1] - P[ia + 1], P[ib + 2] - P[ia + 2]], e2 = [P[ic] - P[ia], P[ic + 1] - P[ia + 1], P[ic + 2] - P[ia + 2]];
      const pv = v3.cross(d, e2), det = v3.dot(e1, pv); if (Math.abs(det) < 1e-14) continue;
      const inv = 1 / det, tv = [o[0] - P[ia], o[1] - P[ia + 1], o[2] - P[ia + 2]];
      const u = v3.dot(tv, pv) * inv; if (u < -1e-7 || u > 1 + 1e-7) continue;
      const qv = v3.cross(tv, e1), w = v3.dot(d, qv) * inv; if (w < -1e-7 || u + w > 1 + 1e-7) continue;
      const t = v3.dot(e2, qv) * inv; if (t <= 0 || t >= bt) continue;
      bt = t; const b0 = 1 - u - w;
      hit = { p: [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t], n: v3.norm([N[ia] * b0 + N[ib] * u + N[ic] * w, N[ia + 1] * b0 + N[ib + 1] * u + N[ic + 1] * w, N[ia + 2] * b0 + N[ib + 2] * u + N[ic + 2] * w]) };
    }
    return hit;
  }
  // boundary walls whose inner vertex is p + vec(p, n) (generalised extrudeEdges); faces point into the opening
  function extrudeVec(pool, edges, vec, start = null) {
    const P = [], N = [], UV = [], I = [], vn = new Map();
    for (const [a, b] of edges) {
      const nm = v3.norm(v3.add(pool.n(a), pool.n(b)));
      const e = v3.norm(v3.cross(v3.sub(pool.p(b), pool.p(a)), nm));
      for (const i of [a, b]) vn.set(i, v3.add(vn.get(i) || [0, 0, 0], e));
    }
    for (const [a, b] of edges) {
      const base = P.length / 3;
      for (const i of [a, b]) {
        const p0 = pool.p(i), q = v3.add(p0, vec(p0, pool.n(i))), o = v3.norm(vn.get(i)), p = start ? v3.add(p0, start(p0)) : p0;
        P.push(p[0], p[1], p[2], q[0], q[1], q[2]); N.push(...o, ...o);
        UV.push(p[2] * 3 + p[0] * 3, 0, p[2] * 3 + p[0] * 3, v3.len(v3.sub(q, p)) * 3);
      }
      I.push(base, base + 3, base + 2, base, base + 1, base + 3);
    }
    const g = makeGeo(P, N, UV, I); fixWinding(g); return g;
  }
  // offset / reshaped copy of pooled triangles: fn(p, n, i) → { p, n }
  function offsetPool(pool, tris, fn, flip = false, extraFn = null) {
    const map = new Map(), P = [], N = [], UV = [], I = [], EX = extraFn ? [] : null;
    const vid = (i) => {
      let k = map.get(i); if (k !== undefined) return k;
      k = P.length / 3; const r = fn(pool.p(i), pool.n(i), i);
      P.push(r.p[0], r.p[1], r.p[2]); N.push(r.n[0], r.n[1], r.n[2]); UV.push(pool.UV[i * 2], pool.UV[i * 2 + 1]);
      if (EX) EX.push(extraFn(i)); map.set(i, k); return k;
    };
    for (let i = 0; i < tris.length; i += 3) { if (flip) I.push(vid(tris[i]), vid(tris[i + 2]), vid(tris[i + 1])); else I.push(vid(tris[i]), vid(tris[i + 1]), vid(tris[i + 2])); }
    return makeGeo(P, N, UV, I, EX ? { fritD: { array: EX, size: 1 } } : null);
  }
  // flat-shaded hexahedron from 8 corners (bit0 a, bit1 b, bit2 c); faces oriented away from the centroid
  function hexa(c, out) {
    const cen = [0, 0, 0]; for (const p of c) { cen[0] += p[0] / 8; cen[1] += p[1] / 8; cen[2] += p[2] / 8; }
    for (const f of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) {
      let q = f.map(k => c[k]);
      let n = v3.norm(v3.cross(v3.sub(q[1], q[0]), v3.sub(q[2], q[0])));
      const fc = v3.scale(v3.add(v3.add(q[0], q[1]), v3.add(q[2], q[3])), 0.25);
      if (v3.dot(n, v3.sub(fc, cen)) < 0) { q = [q[0], q[3], q[2], q[1]]; n = v3.scale(n, -1); }
      const base = out.P.length / 3;
      for (const p of q) { out.P.push(p[0], p[1], p[2]); out.N.push(n[0], n[1], n[2]); }
      out.UV.push(0, 0, 1, 0, 1, 1, 0, 1); out.I.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  const newOut = () => ({ P: [], N: [], UV: [], I: [] });
  const outGeo = (o) => makeGeo(o.P, o.N, o.UV, o.I);
  // Egg-crate (square cells, never hexagonal): webs of constant a and constant b in a local (a, b) frame, clipped to
  // inside(a, b); map(a, b, c) places a point (c = depth across the webs).
  function eggCrate({ a0, a1, b0, b1, cell, web, depth, inside, map, phaseA = 0, phaseB = 0, step = 0.0015, cOff = 0 }) {
    const out = newOut();
    const runs = (fixA, f, s0, s1) => {
      const res = []; let st = null, prev = s0;
      for (let s = s0; s <= s1 + 1e-9; s += step) {
        const ok = fixA ? inside(f, s) : inside(s, f);
        if (ok && st === null) st = s;
        if (!ok && st !== null) { if (prev - st > web * 0.8) res.push([st, prev]); st = null; }
        prev = s;
      }
      if (st !== null && prev - st > web * 0.8) res.push([st, prev]);
      return res;
    };
    const box = (aa0, aa1, bb0, bb1) => { const c = []; for (let k = 0; k < 8; k++) c.push(map(k & 1 ? aa1 : aa0, k & 2 ? bb1 : bb0, cOff + (k & 4 ? depth / 2 : -depth / 2))); hexa(c, out); };
    for (let k = Math.ceil((a0 - phaseA) / cell); phaseA + k * cell <= a1; k++) { const a = phaseA + k * cell; for (const [s, e] of runs(true, a, b0, b1)) box(a - web / 2, a + web / 2, s, e); }
    for (let k = Math.ceil((b0 - phaseB) / cell); phaseB + k * cell <= b1; k++) { const b = phaseB + k * cell; for (const [s, e] of runs(false, b, a0, a1)) box(s, e, b - web / 2, b + web / 2); }
    return outGeo(out);
  }
  // sweep a closed 2D section along a 3D spine: sec(i, t) → [[u, v], …] in the (side, up) frame of the spine
  function sweep(spine, secFn, nSec, upHint = [0, 1, 0], closeEnds = true) {
    const rows = spine.length, pts = [];
    for (let i = 0; i < rows; i++) {
      const p = spine[i], t = v3.norm(v3.sub(spine[Math.min(rows - 1, i + 1)], spine[Math.max(0, i - 1)]));
      let side = v3.cross(t, upHint); if (v3.len(side) < 1e-6) side = v3.cross(t, [1, 0, 0]); side = v3.norm(side);
      const up = v3.norm(v3.cross(side, t));
      const s = secFn(i, i / (rows - 1));
      for (let k = 0; k <= nSec; k++) { const q = s[k % nSec]; pts.push({ p: v3.add(p, v3.add(v3.scale(side, q[0]), v3.scale(up, q[1]))), uv: [i / (rows - 1), k / nSec] }); }
    }
    gridNormals(pts, rows, nSec + 1, (q, i) => v3.sub(q, spine[i]));
    // seam: average the duplicated column
    for (let i = 0; i < rows; i++) { const a = pts[i * (nSec + 1)], b = pts[i * (nSec + 1) + nSec]; const n = v3.norm(v3.add(a.n, b.n)); a.n = n; b.n = n; }
    const g = gridGeo(pts, rows, nSec + 1, false); fixWinding(g);
    if (!closeEnds) return g;
    const caps = [];
    for (const [i, sgn] of [[0, -1], [rows - 1, 1]]) {
      const P = [], N = [], UV = [], I = [];
      const t = v3.norm(v3.sub(spine[Math.min(rows - 1, i + 1)], spine[Math.max(0, i - 1)]));
      const cn = v3.scale(t, sgn); P.push(...spine[i]); N.push(...cn); UV.push(0, 0);
      const sc = secFn(i, i / (rows - 1)); // planar UVs from the section coordinates (carbon's tangent frame needs non-degenerate UVs)
      for (let k = 0; k <= nSec; k++) { const q = pts[i * (nSec + 1) + k].p, c2 = sc[k % nSec]; P.push(...q); N.push(...cn); UV.push(c2[0] * 25, c2[1] * 25); if (k < nSec) I.push(0, k + 1, k + 2); }
      const cg = makeGeo(P, N, UV, I); fixWinding(cg); caps.push(cg);
    }
    return merge([g, ...caps]);
  }
  const ellipseSec = (a, b, n = 12) => { const s = []; for (let k = 0; k < n; k++) { const t = 2 * PI * k / n; s.push([a * Math.cos(t), b * Math.sin(t)]); } return s; };
  // make every geometry in a list compatible (indexed / non-indexed, same attributes) and merge
  function mergeAny(list, keep = ['position', 'normal', 'uv']) {
    const l = list.filter(Boolean);
    const anyNon = l.some(g => !g.index);
    const prep = l.map(g => {
      let h = anyNon && g.index ? g.toNonIndexed() : g;
      for (const k of Object.keys(h.attributes)) if (!keep.includes(k)) h.deleteAttribute(k);
      if (!h.attributes.uv) h.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(h.attributes.position.count * 2), 2));
      return h;
    });
    return prep.length === 1 ? prep[0] : mergeGeometries(prep);
  }
  // Re-sample a Shape's outline so no edge is longer than `step`. Flat extrusions that xformGeo later conforms to the
  // curved skin need this: a long cap triangle only bends at its vertices, so its chord would sag through (or stand
  // off) the skin and through the thinner parts layered on top of it. Dense outline points → strip-like triangulation.
  function denseShape(sh, step, curveSegments = 6) {
    const src = sh.getPoints(curveSegments), pts = [];
    for (const p of src) if (!pts.length || p.distanceTo(pts[pts.length - 1]) > 1e-9) pts.push(p);
    if (pts.length > 2 && pts[0].distanceTo(pts[pts.length - 1]) < 1e-9) pts.pop();
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length], n = Math.max(1, Math.ceil(a.distanceTo(b) / step));
      for (let k = 0; k < n; k++) out.push(a.clone().lerp(b, k / n));
    }
    return new THREE.Shape(out);
  }
  // Longest-edge bisection until no edge exceeds maxLen (all float attributes interpolated): splits the long interior
  // diagonals earcut draws across a strip, so the cap faces bend with the skin as well as their outline does.
  function refineLong(g, maxLen) {
    const src = g.index ? g.toNonIndexed() : g, names = Object.keys(src.attributes), A = names.map(k => src.attributes[k]);
    const out = names.map(() => []), m2 = maxLen * maxLen, pi = names.indexOf('position');
    const vert = (i) => A.map(a => Array.from(a.array.subarray(i * a.itemSize, (i + 1) * a.itemSize)));
    const mid = (a, b) => a.map((arr, k) => arr.map((v, c) => (v + b[k][c]) / 2));
    const d2 = (a, b) => { const p = a[pi], q = b[pi]; return (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2; };
    const emit = (t, depth) => {
      const e = [d2(t[0], t[1]), d2(t[1], t[2]), d2(t[2], t[0])], k = e[0] >= e[1] && e[0] >= e[2] ? 0 : e[1] >= e[2] ? 1 : 2;
      if (e[k] > m2 && depth < 16) { const a = t[k], b = t[(k + 1) % 3], c = t[(k + 2) % 3], m = mid(a, b); emit([a, m, c], depth + 1); emit([m, b, c], depth + 1); return; }
      for (const v of t) v.forEach((vals, n) => out[n].push(...vals));
    };
    for (let i = 0; i < src.attributes.position.count; i += 3) emit([vert(i), vert(i + 1), vert(i + 2)], 0);
    const r = new THREE.BufferGeometry();
    names.forEach((k, n) => r.setAttribute(k, new THREE.Float32BufferAttribute(out[n], A[n].itemSize)));
    return r;
  }
  // Extrude a densified outline, drop the zero-area triangles earcut makes from collinear outline points (their vertex
  // normals are zero, and once xformGeo bends them onto the skin they would rasterise with NaN shading), then split
  // whatever long diagonals remain so no edge exceeds `step`.
  function extrudeDense(sh, step, opts) {
    const g0 = new THREE.ExtrudeGeometry(denseShape(sh, step), opts), g = g0.index ? g0.toNonIndexed() : g0;
    const names = Object.keys(g.attributes), P = g.attributes.position.array, keep = [];
    for (let t = 0; t < P.length / 9; t++) {
      const o = t * 9, e1 = [P[o + 3] - P[o], P[o + 4] - P[o + 1], P[o + 5] - P[o + 2]], e2 = [P[o + 6] - P[o], P[o + 7] - P[o + 1], P[o + 8] - P[o + 2]];
      if (v3.len(v3.cross(e1, e2)) > 1e-13) keep.push(t);
    }
    const r = new THREE.BufferGeometry();
    for (const k of names) {
      const a = g.attributes[k], sz = a.itemSize, arr = new Float32Array(keep.length * 3 * sz);
      keep.forEach((t, i) => arr.set(a.array.subarray(t * 3 * sz, (t + 1) * 3 * sz), i * 3 * sz));
      r.setAttribute(k, new THREE.BufferAttribute(arr, sz));
    }
    return refineLong(r, step);
  }
  function xformGeo(g, fn) { // fn([x,y,z]) → [x,y,z]; normals by finite difference of fn
    const p = g.attributes.position, n = g.attributes.normal, h = 1e-4;
    for (let i = 0; i < p.count; i++) {
      const q = [p.getX(i), p.getY(i), p.getZ(i)], r = fn(q);
      if (n) {
        const nn = [n.getX(i), n.getY(i), n.getZ(i)];
        const r2 = fn(v3.add(q, v3.scale(nn, h)));
        const m = v3.norm(v3.sub(r2, r)); n.setXYZ(i, m[0], m[1], m[2]);
      }
      p.setXYZ(i, r[0], r[1], r[2]);
    }
    p.needsUpdate = true; if (n) n.needsUpdate = true;
    return g;
  }
  // lamp attributes: lampA = (function id, s along the element, emission weight, roughness), color = base albedo (linear)
  function lampAttr(g, fn, sFn = 0, wFn = 1, rough = 0.3, col = [0.03, 0.03, 0.03]) {
    const pos = g.attributes.position, uv = g.attributes.uv, n = pos.count;
    const A = new Float32Array(n * 4), C = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const p = [pos.getX(i), pos.getY(i), pos.getZ(i)], u = uv ? [uv.getX(i), uv.getY(i)] : [0, 0];
      A[i * 4] = fn; A[i * 4 + 1] = typeof sFn === 'function' ? sFn(p, u) : sFn; A[i * 4 + 2] = typeof wFn === 'function' ? wFn(p, u) : wFn; A[i * 4 + 3] = rough;
      C[i * 3] = col[0]; C[i * 3 + 1] = col[1]; C[i * 3 + 2] = col[2];
    }
    g.setAttribute('lampA', new THREE.BufferAttribute(A, 4)); g.setAttribute('color', new THREE.BufferAttribute(C, 3));
    if (!uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
    return g;
  }
  function remapLamp(g, map) { const A = g.attributes.lampA; for (let i = 0; i < A.count; i++) { const f = Math.round(A.getX(i)); if (map[f] !== undefined) A.setX(i, map[f]); } A.needsUpdate = true; return g; }
  const LAMP_KEYS = ['position', 'normal', 'uv', 'lampA', 'color'];
  function colAttr(g, colFn) { // per-vertex linear colour from position
    const pos = g.attributes.position, C = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) { const c = colFn([pos.getX(i), pos.getY(i), pos.getZ(i)], i); C[i * 3] = c[0]; C[i * 3 + 1] = c[1]; C[i * 3 + 2] = c[2]; }
    g.setAttribute('color', new THREE.BufferAttribute(C, 3)); return g;
  }
  const linC = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
  function mat4Basis(o, zAxis, upHint = [0, 1, 0]) { // frame with local +z along zAxis
    const z = v3.norm(zAxis); let x = v3.cross(upHint, z); if (v3.len(x) < 1e-6) x = [1, 0, 0]; x = v3.norm(x); const y = v3.cross(z, x);
    return new THREE.Matrix4().makeBasis(new THREE.Vector3(...x), new THREE.Vector3(...y), new THREE.Vector3(...z)).setPosition(o[0], o[1], o[2]);
  }

  // ════════════════ Fari a goccia — teardrop lamps on the pontoon noses (DESIGN §3.1) ════════════════
  const LAMP_TIP = [0.70, 0.555, -2.27], LAMP_TAIL = [0.80, 0.73, -1.92];
  const LAMP_S = [0.12, 0.25, 0.38, 0.51, 0.64, 0.77];
  const lampHW = (s) => (s <= 0 || s >= 1) ? 0 : 0.085 * Math.pow(Math.sin(PI * Math.pow(s, 0.82)), 0.5 + 0.5 * s);
  let LF = null; // lamp frame (needs the section cache → built per createBody)
  function lampFrame() {
    if (LF) return LF;
    const T = LAMP_TIP, dv = v3.sub(LAMP_TAIL, T), L = v3.len(dv), d = v3.scale(dv, 1 / L);
    const mid = v3.lerp(T, LAMP_TAIL, 0.45), n0 = skinUpper(mid[0], mid[2]).n;
    let l = v3.norm(v3.cross(d, n0)); if (l[0] < 0) l = v3.scale(l, -1);
    let nP = v3.norm(v3.cross(l, d)); if (v3.dot(nP, n0) < 0) nP = v3.scale(nP, -1);
    const poly = [], NS = 72;
    for (let i = 0; i <= NS; i++) { const s = Math.pow(i / NS, 1.3); poly.push([s * L, lampHW(s)]); }
    for (let i = NS - 1; i >= 1; i--) { const s = Math.pow(i / NS, 1.3); poly.push([s * L, -lampHW(s)]); }
    LF = { T, L, d, l, nP, poly };
    return LF;
  }
  function lampSDF(p) {
    if (p[1] < 0.42 || p[0] < 0.5 || p[2] > -1.80) return 1;
    const F = lampFrame(), q = v3.sub(p, F.T);
    if (v3.dot(q, F.nP) < -0.10) return 1;
    const u = v3.dot(q, F.d), w = v3.dot(q, F.l);
    if (u < -0.03 || u > F.L + 0.03 || Math.abs(w) > 0.12) return Math.max(-u, u - F.L, Math.abs(w) - 0.09, 0.02);
    return sdPoly(u, w, F.poly);
  }
  // skin point on the lamp region at lamp coordinates (s along tip→tail, w lateral (+ outboard))
  function lampSkin(pool, LT, s, w) {
    const F = lampFrame();
    const o = v3.add(v3.add(v3.add(F.T, v3.scale(F.d, s * F.L)), v3.scale(F.l, w)), v3.scale(F.nP, 0.25));
    return rayTris(pool, LT, o, v3.scale(F.nP, -1));
  }
  function buildLamp(shell) {
    const pool = shell.pool, LT = shell.lampT, F = lampFrame();
    const edgeD = fritDistances(pool, LT);
    const lens = offsetPool(pool, LT, (p, n) => ({ p: v3.add(p, v3.scale(n, 0.0025)), n }), false, (i) => edgeD(i));
    const bowl = offsetPool(pool, LT, (p, n, i) => { const e = edgeD(i); return { p: v3.sub(p, v3.scale(n, 0.004 + 0.050 * (1 - Math.exp(-e / 0.010)))), n }; });
    const isTag = (a, b) => pool.tag[a] === TAG_LAMP && pool.tag[b] === TAG_LAMP;
    const gasket = merge([
      extrudeVec(pool, boundaryEdges(shell.bodyT, isTag), (p, n) => v3.scale(n, -0.008)),
      extrudeVec(pool, boundaryEdges(LT), (p, n) => v3.scale(n, 0.0025)),
    ]);
    // six micro-projector cells along the centreline (cylinders 1-6 on the right lamp, tip first)
    const lampG = [], bezelG = [], aluG = [];
    const axis = v3.norm([0.035, -0.05, -1]);
    const cells = [];
    for (let k = 0; k < LAMP_S.length; k++) {
      const h = lampSkin(pool, LT, LAMP_S[k], 0); if (!h) continue;
      const c = v3.sub(h.p, v3.scale(h.n, 0.030));
      cells.push(c);
      const M = mat4Basis(c, axis);
      const house = new THREE.CylinderGeometry(0.0172, 0.0182, 0.034, 22, 1, true).rotateX(PI / 2).translate(0, 0, -0.004).applyMatrix4(M);
      const back = new THREE.CircleGeometry(0.0182, 22).rotateY(PI).translate(0, 0, -0.021).applyMatrix4(M);
      bezelG.push(house, back);
      const lensG = new THREE.SphereGeometry(0.0158, 16, 5, 0, 2 * PI, 0, PI / 2).rotateX(PI / 2).scale(1, 1, 0.38).translate(0, 0, 0.0122).applyMatrix4(M);
      lampG.push(lampAttr(lensG, 1 + k, 0, 1, 0.3, [0.03, 0.033, 0.038]));
      const inner = new THREE.RingGeometry(0.004, 0.0152, 22, 1).translate(0, 0, 0.0115).applyMatrix4(M); // reflector disc seen through the lens
      aluG.push(inner);
      aluG.push(new THREE.TorusGeometry(0.0168, 0.0014, 6, 26).translate(0, 0, 0.0128).applyMatrix4(M));
    }
    // Palpebra: 6 mm light guide along the outboard edge, s 0.10 → 0.85
    const pts = [];
    for (let i = 0; i <= 36; i++) {
      const s = lerp(0.10, 0.85, i / 36), h = lampSkin(pool, LT, s, Math.max(0, lampHW(s) - 0.0135));
      if (h) pts.push(new THREE.Vector3(...v3.sub(h.p, v3.scale(h.n, 0.0058))));
    }
    if (pts.length > 3) {
      const tube = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, false, 'centripetal'), 72, 0.003, 8, false);
      lampG.push(lampAttr(tube, 13, (p, u) => u[0], 1, 0.35, [0.30, 0.30, 0.30]));
      for (const e of [pts[0], pts[pts.length - 1]]) lampG.push(lampAttr(new THREE.SphereGeometry(0.003, 8, 6).translate(e.x, e.y, e.z), 13, e === pts[0] ? 0 : 1, 1, 0.35, [0.30, 0.30, 0.30]));
    }
    const centre = lampSkin(pool, LT, 0.45, 0);
    return { lens, bowl, gasket, lamp: mergeAny(lampG, LAMP_KEYS), bezel: mergeAny(bezelG), alu: mergeAny(aluG), cells, centre: centre ? centre.p : v3.lerp(LAMP_TIP, LAMP_TAIL, 0.45), normal: centre ? centre.n : [0.3, 0.9, -0.3] };
  }

  // ════════════════ Tre Bocche (S-duct exits), Tre Feritoie (arch vents), Presa laterale, wing recess ════════════════
  const BOC_ZC = -1.92, BOC_W = 0.06, BOC_L = 0.075, BOC_ZF = BOC_ZC - BOC_L / 2;
  const bocPoly = (xc) => { const p = [[xc - BOC_W, BOC_ZF], [xc + BOC_W, BOC_ZF]]; for (let k = 1; k < 24; k++) { const t = PI * k / 24; p.push([xc + BOC_W * Math.cos(t), BOC_ZF + BOC_L * Math.sin(t)]); } return roundPoly(p, (i) => (i < 2 ? 0.009 : 0)); };
  const BOC_POLYS = [bocPoly(0), bocPoly(0.19)];
  function bboccheSDF(p) {
    if (p[1] < 0.40 || p[1] > 0.66 || p[0] > 0.30 || p[2] < -2.02 || p[2] > -1.82) return 1;
    return Math.min(sdPoly(p[0], p[2], BOC_POLYS[0]), sdPoly(p[0], p[2], BOC_POLYS[1]));
  }
  const FER = [-1.16, -1.10, -1.04].map(zc => ({ a: [0.866, zc], b: [0.972, zc + 0.106 * Math.tan(12 * DEG)] }));
  function segD(px, pz, a, b) { const ex = b[0] - a[0], ez = b[1] - a[1], t = clamp(((px - a[0]) * ex + (pz - a[1]) * ez) / (ex * ex + ez * ez), 0, 1); return Math.hypot(px - a[0] - ex * t, pz - a[1] - ez * t); }
  function feritoieSDF(p) {
    if (p[1] < 0.66 || p[0] < 0.80 || p[2] < -1.25 || p[2] > -0.95) return 1;
    let d = 1; for (const s of FER) d = Math.min(d, segD(p[0], p[2], s.a, s.b) - 0.011); return d;
  }
  const PRESA_POLY = roundPoly([[0.556, 0.573], [0.878, 0.573], [0.887, 0.302], [0.705, 0.262], [0.612, 0.262]], (i) => [0.006, 0.02, 0.035, 0.06, 0.03][i]);
  const PRESA_K = Math.tan(25 * DEG);
  const xRad = (z) => 0.70 + (z - 0.55) * PRESA_K;          // radiator face plane, angled 25° to face forward
  function presaSDF(p) { if (p[0] < 0.80 || p[2] < 0.45 || p[2] > 0.95 || p[1] < 0.20 || p[1] > 0.62) return 1; return sdPoly(p[2], p[1], PRESA_POLY); }
  const GI = DT.galleriaIntake;
  const GI_POLY = roundPoly([[GI.x0 + 0.004, GI.z0], [GI.x1 - 0.004, GI.z0], [GI.x1 - 0.004, GI.z1], [GI.x0 + 0.004, GI.z1]], 0.022);
  function airboxSDF(p) { if (p[1] < 0.80 || p[1] > 0.95 || p[2] < 0.65 || p[2] > 1.02 || p[0] < 0.5 || p[0] > 0.8) return 1; return sdPoly(p[0], p[2], GI_POLY); }
  const WR = DT.wing.recess, WR_FLOOR = 0.868;
  const WR_POLY = roundPoly([[-WR.halfWidth, WR.z0], [WR.halfWidth, WR.z0], [WR.halfWidth, WR.z1], [-WR.halfWidth, WR.z1]], 0.035);
  function wingRecessSDF(p) { if (p[1] < 0.86 || p[2] < 1.90 || p[2] > 2.36) return 1; return sdPoly(p[0], p[2], WR_POLY); }

  // deck height with stations quantised to 5 mm (linear in between) — cheap for many scattered queries
  function deckY(x, z) { const h = 0.005, z0 = Math.floor(z / h) * h, t = (z - z0) / h; return lerp(bodyYAt(x, +z0.toFixed(4)), bodyYAt(x, +(z0 + h).toFixed(4)), t); }
  // recess walls + floors for the skin openings (satin black), vanes, Giallo hairline, radiator + egg-crates
  function buildOpenings(shell) {
    const pool = shell.pool, B = shell.bodyT;
    const tagE = (tag) => boundaryEdges(B, (a, b) => pool.tag[a] === tag && pool.tag[b] === tag);
    const dark = [], trim = [], grille = [], accent = [];
    // Tre Bocche: 40 mm deep, flat floor, two fore-aft vanes each
    dark.push(extrudeVec(pool, tagE(TAG_BOC), (p, n) => v3.scale(n, -0.040)));
    dark.push(offsetPool(pool, shell.bocT, (p, n) => ({ p: v3.sub(p, v3.scale(n, 0.040)), n })));
    const vo = newOut();
    for (const xv of [0.021, 0.169, 0.211]) {
      const xc = xv < 0.1 ? 0 : 0.19, dx = (xv - xc) / BOC_W;
      const za = BOC_ZF + 0.004, zb = BOC_ZF + BOC_L * Math.sqrt(Math.max(0, 1 - dx * dx)) - 0.004;
      const c = [];
      for (let k = 0; k < 8; k++) { const x = xv + (k & 1 ? 0.0015 : -0.0015), z = k & 2 ? zb : za; const ys = bodyYAt(x, z); c.push([x, k & 4 ? ys - 0.004 : ys - 0.038, z]); }
      hexa(c, vo);
    }
    trim.push(outGeo(vo));
    // 2 mm Giallo hairline on the leading lip of the centre port only
    { const P = [], N = [], UV = [], I = [], NXh = 14;
      for (let i = 0; i <= NXh; i++) { const x = 0.050 * i / NXh; for (const z of [BOC_ZF - 0.0036, BOC_ZF - 0.0014]) { const y = bodyYAt(x, z), gx = (bodyYAt(x + 0.004, z) - bodyYAt(Math.max(0, x - 0.004), z)) / (x + 0.004 - Math.max(0, x - 0.004)); P.push(x, y + 0.0004, z); N.push(...v3.norm([-gx, 1, -0.35])); UV.push(x, z); } if (i < NXh) { const o = i * 2; I.push(o, o + 1, o + 2, o + 1, o + 3, o + 2); } }
      const g = makeGeo(P, N, UV, I); fixWinding(g); accent.push(colAttr(g, () => linC('#f6c700'))); }
    // Tre Feritoie: 22 mm deep
    dark.push(extrudeVec(pool, tagE(TAG_FER), (p, n) => v3.scale(n, -0.022)));
    dark.push(offsetPool(pool, shell.ferT, (p, n) => ({ p: v3.sub(p, v3.scale(n, 0.022)), n })));
    // Presa laterale: walls straight inboard to the radiator face; radiator core + 38 mm egg-crate angled 25°
    dark.push(extrudeVec(pool, tagE(TAG_PRESA), (p) => [xRad(p[2]) - p[0] - 0.001, 0, 0]));
    { const cont = PRESA_POLY.map(q => new THREE.Vector2(q[0], q[1]));
      const tri = THREE.ShapeUtils.triangulateShape(cont, []);
      const nr = v3.norm([1, 0, -PRESA_K]);
      const P = [], N = [], UV = [], I = [];
      for (const q of PRESA_POLY) { P.push(xRad(q[0]) - 0.002, q[1], q[0]); N.push(...nr); UV.push(q[0] * 20, q[1] * 20); }
      for (const t of tri) I.push(t[0], t[1], t[2]);
      const core = makeGeo(P, N, UV, I); fixWinding(core); dark.push(core);
      grille.push(eggCrate({ a0: 0.55, a1: 0.90, b0: 0.25, b1: 0.59, cell: 0.038, web: 0.005, depth: 0.028, cOff: 0.013, phaseA: 0.56, phaseB: 0.262,
        inside: (a, b) => sdPoly(a, b, PRESA_POLY) < -0.006, map: (a, b, c) => [xRad(a) + c * nr[0], b, a + c * nr[2]] })); }
    // gallerie airbox intake: short walls, fine egg-crate just below the lip, floor ramping down toward the airbox
    dark.push(extrudeVec(pool, tagE(TAG_AIRBOX), (p) => [0, -0.075 - 0.05 * sstep(GI.z0, GI.z1, p[2]), 0]));
    { const P = [], N = [], UV = [], I = [], NX = 6, NZ = 12;
      for (let i = 0; i <= NZ; i++) for (let j = 0; j <= NX; j++) { const z = lerp(GI.z0 - 0.01, GI.z1 + 0.01, i / NZ), x = lerp(GI.x0 - 0.01, GI.x1 + 0.01, j / NX); P.push(x, deckY(x, z) - 0.075 - 0.05 * sstep(GI.z0, GI.z1, z), z); N.push(0, 1, 0); UV.push(x * 10, z * 10); if (i < NZ && j < NX) { const a = i * (NX + 1) + j, b = a + 1, c = a + NX + 1, d = c + 1; I.push(a, c, b, b, c, d); } }
      const fl = makeGeo(P, N, UV, I); fixWinding(fl); dark.push(fl); }
    grille.push(eggCrate({ a0: GI.x0, a1: GI.x1, b0: GI.z0, b1: GI.z1, cell: 0.022, web: 0.003, depth: 0.014, phaseA: GI.x0 + 0.011, phaseB: GI.z0 + 0.011,
      inside: (a, b) => sdPoly(a, b, GI_POLY) < -0.003, map: (a, b, c) => [a, deckY(a, b) - 0.012 + c, b] }));
    // wing recess: the top 16 mm of each wall is the painted panel return (so the shut gap reads as a thin shadow
    // line, as on a real deck lid), then satin-black walls to the floor + flat floor
    const wrE = tagE(TAG_WING), WR_LIP = 0.016;
    const paintW = [extrudeVec(pool, wrE, () => [0, -WR_LIP, 0])];
    dark.push(extrudeVec(pool, wrE, (p) => [0, WR_FLOOR - p[1], 0], () => [0, -WR_LIP, 0]));
    dark.push(offsetPool(pool, shell.wingT, (p) => ({ p: [p[0], WR_FLOOR, p[2]], n: [0, 1, 0] })));
    return { dark: merge(dark), trim: merge(trim), grille: merge(grille), accent: mergeAny(accent, ['position', 'normal', 'uv', 'color']), paint: merge(paintW) };
  }

  // ════════════════ Bocca: egg-crate, full-width active vanes, polished bar; Pontone inlet mesh ════════════════
  // No emblem: the mouth is pure function — two carbon vanes run the full width of the ellipse and one slim polished
  // bar (6 mm, flat-backed oval) lies between them like the single chrome bar of a 1960s endurance nose.
  function buildBocca() {
    const out = { grille: [], polished: [] };
    const zg = -2.262, ea = MOUTH.a * 0.975, eb = MOUTH.b * 0.965;
    out.grille.push(eggCrate({ a0: -0.52, a1: 0.52, b0: 0.12, b1: 0.29, cell: 0.038, web: 0.006, depth: 0.026, phaseA: 0.019, phaseB: MOUTH.cy + 0.019,
      inside: (a, b) => (a / ea) ** 2 + ((b - MOUTH.cy) / eb) ** 2 < 0.93, map: (a, b, c) => [a, b, zg + c] }));
    // Pontone inlet mesh (both sides), 30 mm behind the face
    const zi = zfFace(0.72) + 0.032;
    const pg = eggCrate({ a0: 0.62, a1: 0.82, b0: 0.14, b1: 0.32, cell: 0.030, web: 0.004, depth: 0.018, phaseA: 0.635, phaseB: 0.158,
      inside: (a, b) => sdInlet(a, b) < -0.007, map: (a, b, c) => [a, b, zi + c] });
    out.grille.push(withMirror(pg));
    // two active vanes, one piece each across the whole mouth, chord 0.07, pivot at mid-chord; the tips follow the
    // ellipse so each vane ends 8 mm short of the recess wall
    const vaneGeo = (xIn, xOut) => {
      const NC = 12, up = [], lo = [];
      for (let i = 0; i <= NC; i++) { const x = (1 - Math.cos(PI * i / NC)) / 2; const t = 0.6 * 0.07 * (0.2969 * Math.sqrt(x) - 0.1260 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1015 * x ** 4); up.push([x * 0.07 - 0.035, t + 0.0012 * Math.sin(PI * x)]); lo.push([x * 0.07 - 0.035, -t + 0.0012 * Math.sin(PI * x)]); }
      const ring = [...up, ...lo.slice(1, -1).reverse()];
      return sweep([[xIn, 0, 0], [0, 0, 0], [xOut, 0, 0]], () => ring, ring.length, [0, 1, 0]);
    };
    const vanes = [{ y: 0.182, x1: 0.44 }, { y: 0.230, x1: 0.395 }].map(v => ({ y: v.y, z: -2.312, geo: vaneGeo(-v.x1, v.x1).translate(0, v.y, -2.312) }));
    // polished bar: flattened oval section (6 × 4.2 mm), rounded ends, sitting just proud of the vanes' pivot plane
    const barSpine = []; for (let i = 0; i <= 24; i++) barSpine.push([-0.48 + 0.96 * i / 24, MOUTH.cy, -2.284]);
    const bar = sweep(barSpine, () => ellipseSec(0.0021, 0.0030, 14).map(([a, b]) => [a, b]), 14, [0, 1, 0]);
    out.polished.push(bar);
    return { grille: merge(out.grille), vanes, polished: mergeAny(out.polished) };
  }

  // ════════════════ Coda tronca: Kamm face with real cuts (griglia, two halo-ring apertures per side) ════════════════
  const tailZ = (x, y) => { const e = 1 - (x / 0.86) * (x / 0.86) - ((y - 0.648) / 0.292) * ((y - 0.648) / 0.292); const b = e > 0 ? e * e : 0; return zT - DT.kamm.concave * b; };
  function tailEval(q) {
    const x = q[0], y = q[1], h = 0.0015;
    const zx = (tailZ(x + h, y) - tailZ(Math.max(0, x - h), y)) / (x + h - Math.max(0, x - h)), zy = (tailZ(x, y + h) - tailZ(x, y - h)) / (2 * h);
    return { p: [x, y, tailZ(x, y)], n: v3.norm([x < 1e-6 ? 0 : -zx, -zy, 1]), uv: [x, y] };
  }
  const TGRILLE = { x: 0.42, y0: 0.385, y1: 0.575 };
  const TGRILLE_POLY = roundPoly([[-TGRILLE.x, TGRILLE.y0], [TGRILLE.x, TGRILLE.y0], [TGRILLE.x, TGRILLE.y1], [-TGRILLE.x, TGRILLE.y1]], (i) => (i < 2 ? 0.03 : 0.010));
  const RINGS = DT.rings;
  const ringFaceZ = (x) => tailZ(x, RINGS.y);
  function buildTail() {
    const loop = VGRID.map(v => bodyPoint(zT, v));
    const last = loop[loop.length - 1];
    const poly = loop.map(p => [p[0], p[1]]);
    for (let k = 1; k <= 12; k++) poly.push([lerp(last[0], -0.01, k / 12), last[1]]);
    poly.push([-0.01, loop[0][1]]);
    const pool = new Pool(tailEval);
    const X1 = 0.905, Y0 = 0.33, Y1 = 0.975, H = 0.0135;
    const NX = Math.ceil(X1 / H), NY = Math.ceil((Y1 - Y0) / H);
    for (let j = 0; j <= NY; j++) for (let i = 0; i <= NX; i++) { const e = tailEval([X1 * i / NX, Y0 + (Y1 - Y0) * j / NY]); pool.add(e.p, e.n, [e.p[0], e.p[1]], e.uv); }
    let T = [];
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const a = j * (NX + 1) + i, b = a + 1, c = a + NX + 1, d = c + 1; T.push(a, b, c, b, d, c); }
    T = split(pool, T, (p) => sdPoly(p[0], p[1], poly), 0, TAG_TLOOP, 'neg').neg;
    T = split(pool, T, (p) => sdPoly(p[0], p[1], TGRILLE_POLY), 0, TAG_TGRILLE, 'pos').pos;
    T = split(pool, T, (p) => Math.min(Math.hypot(p[0] - RINGS.x[0], p[1] - RINGS.y), Math.hypot(p[0] - RINGS.x[1], p[1] - RINGS.y)) - RINGS.R, 0, TAG_TRING, 'pos').pos;
    const loopS = new Map(); // position along the loop of the outline vertices, for weldSeam (as the nose)
    for (let i = 0; i < pool.count; i++) { // snap the outline onto the loft's tail station (watertight)
      if (pool.tag[i] !== TAG_TLOOP) continue;
      const x = pool.P[i * 3], y = pool.P[i * 3 + 1];
      let best = 1e9, bz = null, bs = 0;
      for (let k = 0; k < loop.length - 1; k++) {
        const a = loop[k], b = loop[k + 1], ex = b[0] - a[0], ey = b[1] - a[1];
        const t = clamp(((x - a[0]) * ex + (y - a[1]) * ey) / (ex * ex + ey * ey || 1e-12), 0, 1);
        const d = Math.hypot(x - a[0] - ex * t, y - a[1] - ey * t); if (d < best) { best = d; bz = a[2] + (b[2] - a[2]) * t; bs = k + t; }
      }
      if (bz !== null && best < 0.004) pool.P[i * 3 + 2] = bz;
      if (best < 0.0005) loopS.set(i, bs);
    }
    const face = () => { const g = poolGeo(pool, T); fixWinding(g); return g; }; // built after weldSeam
    const tagE = (tag) => boundaryEdges(T, (a, b) => pool.tag[a] === tag && pool.tag[b] === tag);
    const grilleWalls = extrudeVec(pool, tagE(TAG_TGRILLE), (p) => [0, 0, 2.06 - p[2]]);
    const cups = extrudeVec(pool, tagE(TAG_TRING), () => [0, 0, -0.030]);
    return { face, grilleWalls, cups, pool, T, loopS };
  }
  // halo rings (two per side), smoked grooved apertures (brake disc), reverse discs, rain light
  function buildRearLamps() {
    const lampR = [], dark = [];
    RINGS.x.forEach((xc, k) => {
      const fz = ringFaceZ(xc);
      const ring = new THREE.TorusGeometry(RINGS.R, 0.0052, 8, 64).translate(xc, RINGS.y, fz + 0.0085);
      lampR.push(lampAttr(ring, k === 0 ? 15 : 16, 0, 1, 0.16, [0.20, 0.006, 0.006]));
      // grooved reflector disc at the back of the 30 mm cup: concentric ripple via alternating ring normals
      const NR = 12, NA = 40, P = [], N = [], UV = [], I = [];
      const zb = fz - 0.030 + 0.0006;
      for (let r = 0; r <= NR; r++) {
        const rr = RINGS.R * r / NR, tilt = r === 0 || r === NR ? 0 : (r % 2 ? 0.45 : -0.45);
        for (let a = 0; a <= NA; a++) { const t = 2 * PI * a / NA, c = Math.cos(t), s = Math.sin(t); P.push(xc + rr * c, RINGS.y + rr * s, zb); N.push(...v3.norm([c * tilt, s * tilt, 1])); UV.push(rr / RINGS.R, a / NA); }
      }
      for (let r = 0; r < NR; r++) for (let a = 0; a < NA; a++) { const i0 = r * (NA + 1) + a, i1 = i0 + 1, i2 = i0 + NA + 1, i3 = i2 + 1; I.push(i0, i1, i2, i1, i3, i2); }
      const disc = makeGeo(P, N, UV, I); fixWinding(disc);
      lampR.push(lampAttr(disc, 19, 0, (p, u) => 1 - sstep(0.45, 1.0, u[0]), 0.42, [0.022, 0.012, 0.012]));
      if (k === 0) { // reverse: Ø 0.04 white disc in the inner rings
        const rv = new THREE.CircleGeometry(0.020, 32).translate(xc, RINGS.y, zb + 0.004);
        lampR.push(lampAttr(rv, 20, 0, (p) => 1 - sstep(0.012, 0.020, Math.hypot(p[0] - xc, p[1] - RINGS.y)), 0.35, [0.22, 0.22, 0.22]));
        const rw = new THREE.CylinderGeometry(0.0205, 0.0205, 0.004, 32, 1, true).rotateX(PI / 2).translate(xc, RINGS.y, zb + 0.002);
        dark.push(rw);
      }
    });
    // luce pioggia: motorsport-style rain light between the pipes (right half built, mirrored)
    const rain = new THREE.BoxGeometry(0.035, 0.028, 0.02).translate(0.0175, 0.52, 2.30);
    lampR.push(lampAttr(rain, 22, 0, (p) => (p[2] > 2.309 ? 1 : 0.2), 0.2, [0.16, 0.008, 0.008]));
    return { lamp: mergeAny(lampR, LAMP_KEYS), dark: mergeAny(dark) };
  }
  // scarichi: oval titanium tips 0.11 × 0.09, heat tint blue → gold at the lip (right tip; mirrored)
  function buildExhaust() {
    const E = DT.exhausts[1], ax = 0.055, ay = 0.045, t = 0.0025, NA = 44;
    const zTip = E.z, zc = zTip - t / 2, z0 = 2.245;
    const prof = []; // [inward offset d, z, profile normal (radial, z)]
    for (let k = 0; k <= 7; k++) prof.push([0, lerp(z0, zc, Math.pow(k / 7, 0.6)), [1, 0]]);
    for (let k = 1; k <= 6; k++) { const f = PI * k / 6; prof.push([t / 2 * (1 - Math.cos(f)), zc + t / 2 * Math.sin(f), [Math.cos(f), Math.sin(f)]]); }
    for (let k = 1; k <= 5; k++) prof.push([t, lerp(zc, 2.262, Math.pow(k / 5, 1.6)), [-1, 0]]);
    const tiC = linC('#8f9296'), blC = linC('#3a4f8f'), goC = linC('#b08a3e'), soot = linC('#16130f');
    const tint = (z) => { const u = sstep(2.285, zTip, z); if (u < 0.55) return v3.lerp(tiC, blC, u / 0.55); return v3.lerp(blC, goC, (u - 0.55) / 0.45); };
    const P = [], N = [], UV = [], C = [], I = [];
    prof.forEach(([d, z, pn], r) => {
      for (let a = 0; a <= NA; a++) {
        const th = 2 * PI * a / NA, c = Math.cos(th), s = Math.sin(th);
        const en = v3.norm([c / ax, s / ay, 0]);
        P.push(E.x + ax * c - en[0] * d, E.y + ay * s - en[1] * d, z);
        N.push(...v3.norm([en[0] * pn[0], en[1] * pn[0], pn[1]]));
        UV.push(a / NA, r / prof.length);
        C.push(...(pn[0] < -0.5 ? v3.lerp(soot, goC, 0.35 * sstep(zc - 0.02, zc, z)) : tint(z)));
      }
    });
    const cols = NA + 1;
    for (let r = 0; r < prof.length - 1; r++) for (let a = 0; a < NA; a++) { const i0 = r * cols + a, i1 = i0 + 1, i2 = i0 + cols, i3 = i2 + 1; I.push(i0, i2, i1, i1, i2, i3); }
    const g = makeGeo(P, N, UV, I, { color: { array: C, size: 3 } }); fixWinding(g);
    const cap = new THREE.CircleGeometry(1, 40).scale(ax - t, ay - t, 1).translate(E.x, E.y, 2.262);
    colAttr(cap, () => soot);
    return mergeAny([g, cap], ['position', 'normal', 'uv', 'color']);
  }
  function buildRearGrille() {
    const E = DT.exhausts[1];
    return eggCrate({ a0: -0.41, a1: 0.41, b0: 0.39, b1: 0.57, cell: 0.038, web: 0.006, depth: 0.030, phaseA: 0.019, phaseB: 0.391,
      inside: (a, b) => sdPoly(a, b, TGRILLE_POLY) < -0.0045
        && ((Math.abs(a) - E.x) / 0.063) ** 2 + ((b - E.y) / 0.053) ** 2 > 1
        && (Math.abs(a) > 0.041 || Math.abs(b - 0.52) > 0.020),
      map: (a, b, c) => [a, b, 2.29 + c] });
  }
  // Model designation glyphs — "5", "4", "1", "P" (+ space) as geometric block figures (Archivo Expanded 700 look,
  // built from straight strokes and quarter-round bowls; no font file, no logotype). Units of cap height, y up.
  function glyphShapes(ch, H, t = 0.22) { // t: stroke weight (units of cap height)
    const area = (pts) => { let a = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
    const orient = (pts, ccw) => ((area(pts) > 0) === ccw ? pts : pts.slice().reverse()); // outlines CCW, holes CW (ExtrudeGeometry pairs them)
    const S = (pts) => { const sh = new THREE.Shape(); orient(pts, true).forEach(([x, y], i) => (i ? sh.lineTo(x * H, y * H) : sh.moveTo(x * H, y * H))); sh.closePath(); return sh; };
    const arc = (out, cx, cy, r, a0, a1, n = 6) => { for (let k = 0; k <= n; k++) { const a = a0 + (a1 - a0) * k / n; out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } };
    const rr = (x0, y0, x1, y1, r, n = 5) => { // rounded-rect contour points (CCW)
      const p = []; const cs = [[x1 - r, y0 + r, -PI / 2], [x1 - r, y1 - r, 0], [x0 + r, y1 - r, PI / 2], [x0 + r, y0 + r, PI]];
      for (const [cx, cy, a0] of cs) for (let k = 0; k <= n; k++) { const a = a0 + (PI / 2) * k / n; p.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
      return p;
    };
    const hole = (pts) => { const h = new THREE.Path(); orient(pts, false).forEach(([x, y], i) => (i ? h.lineTo(x * H, y * H) : h.moveTo(x * H, y * H))); h.closePath(); return h; };
    if (ch === ' ') return { w: 0.30, shapes: [] };
    if (ch === '5') { // flat top bar, short stem, squared bowl with rounded right corners
      const w = 0.94, yT = 0.60 + 0.5 * (t - 0.22), r = 0.27, ri = Math.max(0.03, r - t); // bowl top rises with the weight (open counters)
      const p = [[0, 1], [w, 1], [w, 1 - t], [t, 1 - t], [t, yT]];
      arc(p, w - r, yT - r, r, PI / 2, 0); arc(p, w - r, r, r, 0, -PI / 2);
      p.push([0, 0], [0, t]);
      arc(p, w - t - ri, t + ri, ri, -PI / 2, 0, 4); arc(p, w - t - ri, yT - t - ri, ri, 0, PI / 2, 4);
      p.push([0, yT - t]);
      return { w, shapes: [S(p)] };
    }
    if (ch === '4') { // closed diagonal 4: stem at 80 % width, crossbar through, triangular counter
      const w = 1.02, xs1 = w * 0.80, xs0 = xs1 - t, yc = 0.22, tb = 0.95 * t, td = 1.05 * t;
      const sh = S([[xs0, 1], [xs1, 1], [xs1, yc + tb], [w, yc + tb], [w, yc], [xs1, yc], [xs1, 0], [xs0, 0], [xs0, yc], [0, yc], [0, yc + tb]]);
      const A = [0, yc + tb], d = [xs0 - A[0], 1 - A[1]], L = Math.hypot(d[0], d[1]), n = [d[1] / L, -d[0] / L];
      const xa = td * (n[0] - n[1] * d[0] / d[1]);
      const sT = (xs0 - n[0] * td) / d[0], yTop = A[1] + n[1] * td + sT * d[1];
      sh.holes.push(hole([[xa, yc + tb], [xs0, yc + tb], [xs0, yTop]]));
      return { w, shapes: [sh] };
    }
    if (ch === '1') { // stem + slanted flag
      const w = 0.56;
      return { w, shapes: [S([[w - t, 0], [w, 0], [w, 1], [w - t, 1], [0, 0.80], [0, 0.58], [w - t, 0.78]])] };
    }
    if (ch === 'P') {
      const w = 0.98, yb = 0.40, r = 0.26;
      const bowl = [[0, 0], [t, 0], [t, yb]];
      arc(bowl, w - r, yb + r, r, -PI / 2, 0, 5); arc(bowl, w - r, 1 - r, r, 0, PI / 2, 5);
      bowl.push([0, 1]);
      const sh = S(bowl);
      const ri = Math.max(0.03, r - t * 0.95);
      sh.holes.push(hole(rr(t, yb + t * 0.92, w - t * 1.05, 1 - t, ri)));
      return { w, shapes: [sh] };
    }
    return { w: 0.6, shapes: [] };
  }
  // lay a string out as extruded glyphs: local x along the text (centred), y up from the baseline, z out of the face
  function glyphRun(text, H, track, depth, bevel, weight) {
    const gl = [...text].map(c => glyphShapes(c, H, weight));
    const total = gl.reduce((a, g) => a + g.w, 0) + track * (gl.length - 1);
    let x = -total / 2; const geos = [];
    for (const g of gl) {
      for (const sh of g.shapes) {
        const eg = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel * 0.875, bevelSegments: 1, curveSegments: 3 });
        eg.translate(x * H, 0, 0); geos.push(eg);
      }
      x += g.w + track;
    }
    return { geo: mergeAny(geos), width: total * H };
  }
  // "541 P": widely spaced satin-aluminium figures on the Kamm face, where a maker's script would sit. 41 mm caps, a
  // heavier stroke and a 0.8 mm bevel whose edges catch the sky, so they still read from the chase camera.
  function buildLetters() {
    const H = 0.041, run = glyphRun('541 P', H, 0.86, 0.002, 0.0008, 0.24), g = run.geo;
    const y0 = 0.66 - H / 2;
    // pillowed faces: the flat front caps get normals crowned upward (≈ 14° at the foot → 25° at the top), as on a domed
    // badge letter, so from a camera above the tail they mirror the sky instead of the dark ground behind the car (and
    // stay clear of the mirror angle of a low sun behind that camera, which made them flare)
    { const p = g.attributes.position, n = g.attributes.normal;
      for (let i = 0; i < p.count; i++) if (n.getZ(i) > 0.95) { const m = v3.norm([0, 0.36 + 0.22 * (clamp(p.getY(i) / H, 0, 1) - 0.5), 1]); n.setXYZ(i, m[0], m[1], m[2]); } }
    xformGeo(g, ([px, py, pz]) => [px, y0 + py, tailZ(px, y0 + py) + 0.0009 + pz]);
    return { geo: g, width: run.width };
  }

  // ════════════════ carbon aero: diffuser strakes & fences, front-floor VGs, sill blades ════════════════
  function plate(x, thick, z0, z1, yBotFn, yTopFn, n = 40, toe = 0) { // vertical plate along z (optionally toed about y)
    const out = newOut();
    for (let i = 0; i < n; i++) {
      const za = lerp(z0, z1, i / n), zb = lerp(z0, z1, (i + 1) / n);
      const xa = x + toe * (za - z0), xb = x + toe * (zb - z0);
      const c = [];
      for (let k = 0; k < 8; k++) { const z = k & 2 ? zb : za, xx = (k & 2 ? xb : xa) + (k & 1 ? thick / 2 : -thick / 2); c.push([xx, k & 4 ? yTopFn(z) : yBotFn(z), z]); }
      hexa(c, out);
    }
    return outGeo(out);
  }
  function buildCarbonAero() {
    const g = [], dg = []; // dg: the diffuser (strakes, fences, exit lip) in satin race carbon
    const roof = (z) => diffRoof(z) - 0.0035;
    // diffuser: 4 strakes (x ±0.22, ±0.44), 8 mm, ending 7 cm ahead of the Kamm face. Their lower edge is a straight ramp
    // on the chase lens's sight line past the exit header's lower edge (slope 0.25: the Pista chase sits ~1.5 m up and
    // ~4.6-5 m behind the tail), never shallower than 10 mm under the roof, so from the chase camera they stay hidden
    // behind the header instead of showing as a row of teeth below it; from low rear views they read as fins that deepen
    // toward the front of the channel.
    const ZS1 = 2.32, ZH = 2.3855, HB = roof(ZH) - 0.0076, CH = 0.25;
    const sBot = (z) => Math.max(DT.floorY, Math.min(roof(z) - 0.010, HB - CH * (ZH - z)));
    for (const x of DT.diffuserStrakesX) dg.push(plate(x, 0.008, 1.50, ZS1, sBot, (z) => Math.max(sBot(z) + 0.001, roof(z)), 48));
    // outer fences: x 0.58 between the rear tubs, stepping out to 0.70 behind the tyres; lower edge on the floor line, raked
    // up from z 2.05 to y 0.18 at the exit; they run to the exit header. Ahead of the valances the edge is held on the chase
    // sight line past the valances' lower edge (y 0.18) so it never peeks out below them
    const ZF1 = 2.382, fBot = (z) => Math.min(0.18, Math.max(DT.floorY + 0.08 * sstep(2.05, ZF1, z), 0.18 - CH * (ZH - z)));
    dg.push(plate(0.58, 0.006, 1.46, 1.80, () => DT.floorY, (z) => Math.max(DT.floorY + 0.001, roof(z)), 14));
    dg.push(plate(0.70, 0.006, 1.80, ZF1, fBot, (z) => Math.max(fBot(z) + 0.031, roof(z)), 36));
    // exit header: satin panel fence to fence at the Kamm face, from the roof's exit up to the face's lower edge (y 0.36)
    { const o = newOut(), za = 2.379, zb = 2.3855, X1 = 0.703, yb = roof(zb) - 0.0076, yt = DT.kamm.yBottom + 0.006, c = [];
      for (let k = 0; k < 8; k++) c.push([k & 1 ? X1 : 0, k & 4 ? yt : yb, k & 2 ? zb : za]);
      hexa(c, o); dg.push(outGeo(o)); }
    // side valances outboard of the fences, between the rear tyres and the Kamm face (x 0.70 → 0.86…0.80, z 2.19 → 2.3855):
    // a satin block hanging from the shell's lower corner down to y 0.18, its top buried in the body, its outboard face
    // tapering in to the Kamm face's lower corner (x 0.80). The lower edge lines up with the fence ends, so seen from
    // above-behind the fences and valances frame the exit, and the open corner under the tail (where the chase camera saw
    // the tyres and the road) is closed.
    { const o = newOut(), yb = 0.18, yt = DT.kamm.yBottom + 0.01, c = [];
      for (let k = 0; k < 8; k++) {
        const top = k & 4, rear = k & 2, out = k & 1;
        const z = rear ? 2.3855 : top ? 2.19 : 2.23;
        c.push([out ? (rear ? 0.80 : 0.86) : 0.697, top ? yt : yb, z]);
      }
      hexa(c, o); dg.push(outGeo(o)); }
    { const c = []; for (let k = 0; k < 8; k++) { const x = k & 1 ? 0.70 : 0.58, z = k & 2 ? 1.803 : 1.797; c.push([x, k & 4 ? roof(1.80) : DT.floorY, z]); } const o = newOut(); hexa(c, o); dg.push(outGeo(o)); }
    // exit lip: 8 mm carbon trailing edge of the diffuser roof, z 2.330 … 2.382, spanning fence to fence just under the
    // Kamm face, so the exit reads as one framed opening (lip on top, fences at the sides)
    { const o = newOut(), NXl = 14, za = 2.330, zb = ZF1, X1 = 0.703;
      for (let i = 0; i < NXl; i++) {
        const xa = X1 * i / NXl, xb = X1 * (i + 1) / NXl, c = [];
        for (let k = 0; k < 8; k++) { const x = k & 1 ? xb : xa, z = k & 2 ? zb : za, yt = roof(z) + 0.0004; c.push([x, k & 4 ? yt : yt - 0.008, z]); }
        hexa(c, o);
      }
      dg.push(outGeo(o)); }
    // front-floor vortex generators: 3 per side, z −1.90 … −1.60, 30 mm tall, toed out 12°
    for (const x of [0.20, 0.32, 0.44]) g.push(plate(x, 0.003, -1.90, -1.60, (z) => DT.floorY - 0.004 - 0.026 * sstep(-1.90, -1.64, z), () => DT.floorY - 0.0005, 6, Math.tan(12 * DEG)));
    // sill blades (carbon), y 0.12 – 0.20 between the arches, sharp outer edge x ≈ 0.905
    { const SB = DT.sill, NZ = 72, up = [], lo = [];
      for (let i = 0; i <= NZ; i++) {
        const z = lerp(SB.z0 + 0.008, SB.z1 - 0.008, i / NZ);
        const taper = sstep(SB.z0, SB.z0 + 0.07, z) * (1 - sstep(SB.z1 - 0.07, SB.z1, z));
        const xt = sideX(SB.y1, z) + 0.0015, xm = sideX(0.148, z), xb = sideX(SB.y0, z) + 0.0015;
        const ex = lerp(xm + 0.003, Math.max(xm + 0.012, SB.xOuter + 0.006), taper);
        const e = [ex, 0.148, z];
        up.push({ p: [xt, SB.y1, z] }, { p: [lerp(xt, ex, 0.55) + 0.004 * taper, lerp(SB.y1, 0.148, 0.55), z] }, { p: e });
        const xf = sideX(0.1075, z) + 0.0012;
        lo.push({ p: e }, { p: [lerp(ex, xb, 0.5) + 0.002 * taper, lerp(0.148, SB.y0, 0.5), z] }, { p: [xb, SB.y0 - 0.002, z] }, { p: [xf, 0.1072, z] });
      }
      for (const arr of [up, lo]) { const nc = arr === up ? 3 : 4; gridNormals(arr, NZ + 1, nc, () => [1, arr === up ? 0.6 : -0.9, 0]); const gg = gridGeo(arr.map(q => ({ ...q, uv: [q.p[2] * 4, q.p[1] * 4] })), NZ + 1, nc, false); fixWinding(gg); g.push(gg); } }
    return { carbon: merge(g), diffuser: merge(dg) };
  }
  // spine rib (carbon) over the glass + deck, CHMSL face, tricolore band
  function buildSpine() {
    const z0 = 0.605, z1 = 1.965, NZ = 90, NA = 16, W = 0.020;
    const hgt = (z) => 0.025 + 0.030 * sstep(1.80, 1.955, z);
    const base = (z) => topLine(clamp(z, 0.62, 2.39)) + 0.0006 - 0.004 * (1 - sstep(z0, z0 + 0.03, z));
    const secPt = (z, k, off = 0) => { // superelliptic crown, vertical flanks
      const a = PI * k / NA, c = Math.cos(a), s = Math.sin(a);
      const x = (W + off) * Math.sign(c) * Math.pow(Math.abs(c), 0.35), y = base(z) - 0.002 + (hgt(z) + 0.002 + off) * Math.pow(s, 0.6);
      return [x, y, z];
    };
    const pts = [];
    for (let i = 0; i <= NZ; i++) { const z = lerp(z0, z1, i / NZ); for (let k = 0; k <= NA; k++) pts.push({ p: secPt(z, k), uv: [z * 6, k / NA * 0.3] }); }
    gridNormals(pts, NZ + 1, NA + 1, (p, i) => [p[0], p[1] - base(lerp(z0, z1, i / NZ)), 0]);
    const rib = gridGeo(pts, NZ + 1, NA + 1, false); fixWinding(rib);
    // rear face (carries the CHMSL)
    const P = [], N = [], UV = [], I = [];
    const cz = z1; P.push(0, base(cz) + hgt(cz) * 0.5, cz); N.push(0, 0, 1); UV.push(0, (base(cz) + hgt(cz) * 0.5) * 25);
    for (let k = 0; k <= NA; k++) { const q = secPt(cz, k); P.push(...q); N.push(0, 0, 1); UV.push(q[0] * 25, q[1] * 25); if (k < NA) I.push(0, k + 1, k + 2); }
    const endFace = makeGeo(P, N, UV, I); fixWinding(endFace);
    // CHMSL 30 × 35 mm
    const yc = base(cz) + 0.030;
    const ch = new THREE.PlaneGeometry(0.030, 0.035).translate(0, yc, cz + 0.0008);
    const chmsl = lampAttr(ch, 21, 0, 1, 0.2, [0.14, 0.006, 0.006]);
    // tricolore band z 1.88–1.91: green → white → red, front to rear (0.6 mm proud)
    const tp = [];
    const NB = 18;
    for (let i = 0; i <= NB; i++) { const z = lerp(1.88, 1.91, i / NB); for (let k = 0; k <= NA; k++) tp.push({ p: secPt(z, k, 0.0006), uv: [0, 0] }); }
    gridNormals(tp, NB + 1, NA + 1, (p, i) => [p[0], p[1] - base(lerp(1.88, 1.91, i / NB)), 0]);
    const band = gridGeo(tp, NB + 1, NA + 1, false); fixWinding(band);
    const TC = SPEC.palette.tricolore.map(linC);
    colAttr(band, (p) => (p[2] < 1.89 ? TC[0] : p[2] < 1.90 ? TC[1] : TC[2]));
    return { carbon: merge([rib, endFace]), chmsl, band, chmslPos: [0, yc, cz + 0.001] };
  }

  // ════════════════ Ala Mobile (active wing): flush flat-top inverted aerofoil, swan-neck arms, red TE hairline ════════════════
  function buildWing(deckY) {
    const Wd = DT.wing, c = Wd.chord, half = Wd.span / 2 - 0.006;
    const yt = (x) => 0.6 * c * (0.2969 * Math.sqrt(x) - 0.1260 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
    const yU = (x) => -0.35 * yt(x) * Math.pow(Math.max(0, 1 - x / 0.18), 2);
    const yL = (x) => -2 * yt(x) - 0.004 * x;
    const top = deckY - 0.0008, pivotY = top - yt(0.25), NC = 26, NS = 36;
    const spanX = []; for (let i = 0; i <= NS; i++) { const u = i / NS; spanX.push(-half + 2 * half * (0.5 - 0.5 * Math.cos(PI * u)) * 0.2 + 2 * half * u * 0.8); }
    const tipShrink = (X) => { const d = Math.abs(X) - (half - 0.024); return d > 0 ? 0.045 * Math.pow(d / 0.024, 2) : 0; };
    const P = (X, xf, upper) => { const sh = tipShrink(X), f = sh + xf * (1 - 2 * sh); const y = upper ? yU(f) : yL(f); return [X, top + y, Wd.le + f * c]; };
    const mkSurf = (upper) => {
      const pts = [];
      for (const X of spanX) for (let j = 0; j <= NC; j++) { const xf = (1 - Math.cos(PI * j / NC)) / 2; pts.push({ p: P(X, xf, upper), uv: [X * 4, xf * c * 4] }); }
      gridNormals(pts, NS + 1, NC + 1, () => [0, upper ? 1 : -1, 0]);
      const g = gridGeo(pts, NS + 1, NC + 1, false); fixWinding(g); return g;
    };
    const topG = mkSurf(true), botG = mkSurf(false);
    // end caps
    const caps = [];
    for (const X of [spanX[0], spanX[NS]]) {
      const Pc = [], Nc = [], Uc = [], Ic = [];
      for (let j = 0; j <= NC; j++) { const xf = (1 - Math.cos(PI * j / NC)) / 2; Pc.push(...P(X, xf, true), ...P(X, xf, false)); Nc.push(Math.sign(X), 0, 0, Math.sign(X), 0, 0); Uc.push(xf, 0, xf, 1); if (j < NC) { const o = j * 2; Ic.push(o, o + 1, o + 2, o + 1, o + 3, o + 2); } }
      const cg = makeGeo(Pc, Nc, Uc, Ic); fixWinding(cg); caps.push(cg);
    }
    // trailing-edge face: 4 mm "secondo orizzonte" hairline
    const Pt = [], Nt = [], Ut = [], It = [];
    spanX.forEach((X, i) => { Pt.push(...P(X, 1, true), ...P(X, 1, false)); Nt.push(0, 0, 1, 0, 0, 1); Ut.push(i / NS, 0, i / NS, 1); if (i < NS) { const o = i * 2; It.push(o, o + 1, o + 2, o + 1, o + 3, o + 2); } });
    const te = makeGeo(Pt, Nt, Ut, It); fixWinding(te);
    const hair = lampAttr(te, 23, 0, 1, 0.3, [0.12, 0.005, 0.005]);
    // swan-neck arms at x ±armsX (rise from below the recess floor; attach under the wing at the pivot)
    const arms = [];
    for (const sx of [1, -1]) {
      const X = sx * Wd.armsX;
      const sp = new THREE.CatmullRomCurve3([[X, pivotY + 0.004, Wd.pivotZ], [X, pivotY - 0.06, Wd.pivotZ + 0.016], [X, pivotY - 0.15, Wd.pivotZ + 0.006], [X, pivotY - 0.30, Wd.pivotZ - 0.012]].map(q => new THREE.Vector3(...q)));
      const spine = sp.getPoints(22).map(v => [v.x, v.y, v.z]);
      arms.push(sweep(spine, (i, t) => ellipseSec(0.023 - 0.004 * t, 0.0065, 14).map(([a, b]) => [b, a]), 14, [0, 0, 1]));
    }
    return { paint: topG, carbon: merge([botG, ...caps]), hair, arms: merge(arms), pivot: [0, pivotY, Wd.pivotZ] };
  }

  // ════════════════ mirrors (on the doors), flush door pull, door-aperture sill tread ════════════════
  function buildMirror() {
    const C = [1.03, 0.90, -0.62], zb = -0.566, zf = -0.700, NA = 60, NP = 15;
    // front-view teardrop: full, round inboard end; tapered, slightly drooped outboard tip (x ±1.10); flat-ish crown,
    // fuller belly — a sculpted aero pod rather than an ellipsoid
    const rim = (a) => {
      const ca = Math.cos(a), sa = Math.sin(a), k = Math.max(0, ca);
      const x = 0.07 * ca;
      let y = 0.0375 * (sa >= 0 ? Math.pow(sa, 0.78) : -Math.pow(-sa, 1.05));
      y *= 1 - 0.58 * Math.pow(k, 1.6);
      y -= 0.010 * (x / 0.07) * (x > 0 ? 1 : 0.35);
      return [x, y];
    };
    const shell = [];
    for (let i = 0; i <= NP; i++) {
      // plan / side: long, gently tapering fore-body ending in a small rounded nose (not a hemisphere); swept inboard
      const f = i / NP, r = Math.pow(1 - Math.pow(f, 2.1), 0.56), z = zb - (zb - zf) * f;
      const cx = C[0] - 0.016 * f * f, cy = C[1] - 0.004 * f;
      for (let a = 0; a <= NA; a++) { const q = rim(2 * PI * a / NA); shell.push({ p: [cx + q[0] * r, cy + q[1] * r, z], uv: [a / NA, f] }); }
    }
    gridNormals(shell, NP + 1, NA + 1, (p) => [(p[0] - C[0]) / 0.07, (p[1] - C[1]) / 0.0375, (p[2] - zb) / 0.1 - 0.2]);
    for (let a = 0; a <= NA; a++) shell[NP * (NA + 1) + a].n = [0, 0, -1];
    const head = gridGeo(shell, NP + 1, NA + 1, false); fixWinding(head);
    // rim band + inner lip (paint), glass (mirror)
    const band = [], rows = [[1, zb], [1, zb + 0.006], [0.93, zb + 0.006], [0.93, zb + 0.0025]];
    rows.forEach(([s, z]) => { for (let a = 0; a <= NA; a++) { const q = rim(2 * PI * a / NA); band.push({ p: [C[0] + q[0] * s, C[1] + q[1] * s, z], uv: [a / NA, z] }); } });
    gridNormals(band, rows.length, NA + 1, (p, i) => (i < 2 ? [p[0] - C[0], p[1] - C[1], 0] : i === 2 ? [0, 0, 1] : [C[0] - p[0], C[1] - p[1], 0]));
    const bandG = gridGeo(band, rows.length, NA + 1, false); fixWinding(bandG);
    const Pg = [C[0], C[1], zb + 0.0025], Ng = [0, 0, 1], Ug = [0.5, 0.5], Ig = [];
    for (let a = 0; a <= NA; a++) { const q = rim(2 * PI * a / NA); Pg.push(C[0] + q[0] * 0.93, C[1] + q[1] * 0.93, zb + 0.0025); Ng.push(0, 0, 1); Ug.push(0, 0); if (a < NA) Ig.push(0, a + 1, a + 2); }
    const glassG = makeGeo(Pg, Ng, Ug, Ig); fixWinding(glassG);
    // forward-swept carbon stalk from the door shoulder to the head
    const b = skinUpper(0.876, -0.515).p;
    const sp = new THREE.CatmullRomCurve3([[b[0] - 0.002, b[1] - 0.012, b[2] + 0.004], [b[0] + 0.004, b[1] + 0.012, b[2] - 0.006], [0.925, 0.846, -0.556], [0.968, 0.884, -0.598], [0.985, 0.893, -0.612]].map(q => new THREE.Vector3(...q)), false, 'centripetal');
    const spine = sp.getPoints(26).map(v => [v.x, v.y, v.z]);
    // slim carbon blade (aerofoil-like, chord along the flow), flaring only a little into the shoulder
    const stalk = sweep(spine, (i, t) => { const k = 1 + 0.45 * Math.pow(1 - t, 3); return ellipseSec(0.0042 * k, 0.019 * k, 16).map(([a, b]) => [a, b * (b > 0 ? 1.0 : 0.8)]); }, 16, [0, 0, 1]);
    return { paint: merge([head, bandG]), glass: glassG, carbon: stalk };
  }
  function buildDoorPull() { // flush pull tucked under the Linea di Cintura at z 0.25
    const P = [], N = [], UV = [], I = [], NU = 16, NV = 4;
    for (let i = 0; i <= NU; i++) {
      const u = i / NU * 2 - 1, z = 0.25 + 0.036 * u, hh = 0.0068 * Math.sqrt(Math.max(0, 1 - Math.pow(Math.abs(u), 6)));
      for (let j = 0; j <= NV; j++) { const y = 0.553 + hh * (j / NV * 2 - 1), x = sideX(y, z) + 0.0007; P.push(x, y, z); N.push(1, 0, 0); UV.push(u, j / NV); }
    }
    for (let i = 0; i < NU; i++) for (let j = 0; j < NV; j++) { const a = i * (NV + 1) + j, b = a + 1, c = a + NV + 1, d = c + 1; I.push(a, c, b, b, c, d); }
    const g = makeGeo(P, N, UV, I); fixWinding(g); return g;
  }

  // ════════════════ fender designation: "541" brushed-aluminium figures over a thin tricolore tab ════════════════
  // Where the front fender meets the door: small figures (22 mm cap height) conformed to the skin, and 4.5 mm below
  // them a 3 mm enamel tab (green · white · red, as read) in a hairline aluminium surround. Each side is built on its
  // own so the figures read left-to-right from outside (never mirrored text).
  const FENDER_BADGE = { cz: -0.935, cy: 0.668, H: 0.022, track: 0.50, tabH: 0.0030, tabGap: 0.0045, rim: 0.0006 };
  function buildFenderBadge(side) { // side +1 right, −1 left
    const B = FENDER_BADGE;
    // local (u along the text, v up, d out of the skin) → car-local, conformed to the flank; orientation-preserving on both sides
    // sideX() samples sections on a 1 mm z grid (a staircase of up to ~0.3 mm on this sloping flank): blend the two
    // neighbouring sections so the surround, the figures and the 0.15 mm-proud enamel all sit on one continuous surface
    const sx = (y, z) => { const k = Math.floor(z * 1000), t = z * 1000 - k; return lerp(sideX(y, k / 1000), sideX(y, (k + 1) / 1000), t); };
    const place = ([u, v, d]) => { const z = B.cz - side * u, y = B.cy + v; return [side * (sx(y, z) + d), y, z]; };
    const run = glyphRun('541', B.H, B.track, 0.0012, 0.00035);
    const figs = run.geo; figs.translate(0, -B.H / 2, 0.0008);
    xformGeo(figs, place);
    // tab: aluminium surround (rounded plate) + three enamel segments standing 0.25 mm proud of it
    const W = run.width, yT = -B.H / 2 - B.tabGap, yB = yT - B.tabH, R = B.tabH / 2 + B.rim;
    const rrShape = (x0, y0, x1, y1, r) => { const sh = new THREE.Shape(); sh.moveTo(x0 + r, y0); sh.lineTo(x1 - r, y0); sh.absarc(x1 - r, y0 + r, r, -PI / 2, 0); sh.lineTo(x1, y1 - r); sh.absarc(x1 - r, y1 - r, r, 0, PI / 2); sh.lineTo(x0 + r, y1); sh.absarc(x0 + r, y1 - r, r, PI / 2, PI); sh.lineTo(x0, y0 + r); sh.absarc(x0 + r, y0 + r, r, PI, 1.5 * PI); return sh; };
    // (outlines re-sampled to ≤ 6 mm edges before extruding, so the long cap faces follow the flank instead of cutting chords)
    const surround = extrudeDense(rrShape(-W / 2 - B.rim, yB - B.rim, W / 2 + B.rim, yT + B.rim, R), 0.006, { depth: 0.0006, bevelEnabled: true, bevelThickness: 0.0002, bevelSize: 0.00018, bevelSegments: 1 });
    surround.translate(0, 0, 0.0006);
    xformGeo(surround, place);
    const TC = SPEC.palette.tricolore.map(linC), seg = [];
    for (let k = 0; k < 3; k++) {
      const x0 = -W / 2 + W * k / 3 + (k ? 0.00015 : 0), x1 = -W / 2 + W * (k + 1) / 3 - (k < 2 ? 0.00015 : 0);
      const sh = new THREE.Shape();
      if (k === 0) { sh.moveTo(x1, yB); sh.lineTo(x1, yT); sh.lineTo(x0 + B.tabH / 2, yT); sh.absarc(x0 + B.tabH / 2, yB + B.tabH / 2, B.tabH / 2, PI / 2, 1.5 * PI); }
      else if (k === 2) { sh.moveTo(x0, yB); sh.lineTo(x1 - B.tabH / 2, yB); sh.absarc(x1 - B.tabH / 2, yB + B.tabH / 2, B.tabH / 2, -PI / 2, PI / 2); sh.lineTo(x0, yT); }
      else { sh.moveTo(x0, yB); sh.lineTo(x1, yB); sh.lineTo(x1, yT); sh.lineTo(x0, yT); }
      sh.closePath();
      const g = extrudeDense(sh, 0.006, { depth: 0.0003, bevelEnabled: false }).translate(0, 0, 0.00125);
      xformGeo(g, place);
      seg.push(colAttr(g, () => TC[k]));
    }
    return { alu: mergeAny([figs, surround]), enamel: mergeAny(seg, ['position', 'normal', 'uv', 'color']) };
  }

  // ════════════════ Linea di benvenuto (puddle line) + high-beam cones ════════════════
  function buildPuddle() {
    const c = document.createElement('canvas'); c.width = 64; c.height = 4; const x = c.getContext('2d');
    const gr = x.createLinearGradient(0, 0, 64, 0); gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.42, 'rgba(255,255,255,0.35)'); gr.addColorStop(0.5, 'rgba(255,255,255,1)'); gr.addColorStop(0.58, 'rgba(255,255,255,0.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = gr; x.fillRect(0, 0, 64, 4);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const len = zT - DT.crease.z0;
    const geo = (sx) => new THREE.PlaneGeometry(0.05, len).rotateX(-PI / 2).translate(sx * 1.25, 0.002, (zT + DT.crease.z0) / 2);
    const mat = new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(1.0, 0.95, 0.93), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: true, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    const m = new THREE.Mesh(mergeGeometries([geo(1), geo(-1)]), mat); m.name = 'body.puddle'; m.renderOrder = 2; m.userData.noAO = true; m.visible = false; m.raycast = () => { };
    return m;
  }
  function buildBeamCones(lampCentre) {
    const c = document.createElement('canvas'); c.width = 4; c.height = 128; const x = c.getContext('2d');
    const gr = x.createLinearGradient(0, 0, 0, 128); gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.75, 'rgba(255,255,255,0.35)'); gr.addColorStop(1, 'rgba(255,255,255,1)');
    x.fillStyle = gr; x.fillRect(0, 0, 4, 128);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const L = 7.0, geos = [];
    for (const sx of [1, -1]) {
      const g = new THREE.ConeGeometry(Math.tan(11 * DEG) * L, L, 24, 1, true).translate(0, -L / 2, 0).rotateX(PI / 2 - 1.5 * DEG);
      g.translate(sx * lampCentre[0], lampCentre[1] - 0.02, lampCentre[2] - 0.05); geos.push(g);
    }
    const mat = new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(1.0, 0.93, 0.85), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: true });
    const m = new THREE.Mesh(mergeGeometries(geos), mat); m.name = 'body.beamCones'; m.renderOrder = 20; m.userData.noAO = true; m.visible = false; m.castShadow = false; m.raycast = () => { };
    return m;
  }

  // ════════════════ lamp glow: one Points draw call, per-point size + HDR colour (bloom stand-in for saturated reds) ════════════════
  function buildGlow(points) { // points: [{ p:[x,y,z], size, d:[x,y,z] emitting axis }]
    const n = points.length, P = new Float32Array(n * 3), C = new Float32Array(n * 3), S = new Float32Array(n), Dd = new Float32Array(n * 3);
    points.forEach((q, i) => { P.set(q.p, i * 3); S[i] = q.size; Dd.set(v3.norm(q.d || [0, 0, 1]), i * 3); });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('color', new THREE.BufferAttribute(C, 3)); g.setAttribute('gsize', new THREE.BufferAttribute(S, 1)); g.setAttribute('gdir', new THREE.BufferAttribute(Dd, 3));
    // a lamp only flares toward viewers inside its emission lobe (seen edge-on, a lens shows no glare, so the sprite must not float beside the car)
    const mat = new THREE.ShaderMaterial({
      uniforms: { uH: { value: 900 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: 'attribute vec3 color; attribute float gsize; attribute vec3 gdir; uniform float uH; varying vec3 vC; void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); float fv = smoothstep(0.08, 0.55, dot(normalize(normalMatrix * gdir), normalize(-mv.xyz))); vC = color * fv; gl_Position = projectionMatrix * mv; gl_PointSize = (dot(vC, vec3(1.0)) > 0.0005) ? clamp(gsize * projectionMatrix[1][1] * uH * 0.5 / max(0.05, -mv.z), 0.0, 512.0) : 0.0; }',
      fragmentShader: 'varying vec3 vC; void main(){ vec2 q = gl_PointCoord * 2.0 - 1.0; float r2 = dot(q, q); if (r2 > 1.0) discard; float f = exp(-r2 * 5.5) - exp(-5.5); gl_FragColor = vec4(vC * f, 1.0); }',
    });
    const m = new THREE.Points(g, mat); m.name = 'body.lampGlow'; m.renderOrder = 30; m.frustumCulled = false; m.userData.noAO = true; m.raycast = () => { };
    const tmp = new THREE.Vector2();
    m.onBeforeRender = (r) => { const rt = r.getRenderTarget(); mat.uniforms.uH.value = rt ? rt.height : r.getDrawingBufferSize(tmp).y; };
    return m;
  }

  // ════════════════ Livrea Endurance '67 (DESIGN §9): Bianco Gesso roundels carrying an original race number ════════════════
  const LIVERY_NUMBER = '67';
  function roundelCanvas() {
    const S = 512, c = document.createElement('canvas'); c.width = c.height = S; const x = c.getContext('2d');
    x.clearRect(0, 0, S, S);
    x.beginPath(); x.arc(S / 2, S / 2, S / 2 - 8, 0, 2 * PI); x.fillStyle = '#eeece6'; x.fill(); // clear 5 px border: clamped edge texels stay transparent
    x.lineWidth = 5; x.strokeStyle = 'rgba(0,0,0,0.18)'; x.stroke();
    x.fillStyle = '#0b0b0b'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.font = `800 ${Math.round(S * 0.56)}px "Archivo", "Arial Black", "Helvetica Neue", Arial, sans-serif`;
    x.fillText(LIVERY_NUMBER, S / 2, S / 2 + S * 0.03);
    return c;
  }
  function subGeo(g, box) { // triangles touching an AABB [x0,y0,z0,x1,y1,z1] → small geometry (DecalGeometry allocates per vertex)
    const p = g.attributes.position, n = g.attributes.normal, idx = g.index, P = [], N = [];
    const cnt = idx ? idx.count : p.count, at = (k) => (idx ? idx.getX(k) : k);
    const inB = (i) => { const x = p.getX(i), y = p.getY(i), z = p.getZ(i); return x >= box[0] && x <= box[3] && y >= box[1] && y <= box[4] && z >= box[2] && z <= box[5]; };
    for (let k = 0; k < cnt; k += 3) {
      const a = at(k), b = at(k + 1), c = at(k + 2);
      if (!inB(a) && !inB(b) && !inB(c)) continue;
      for (const i of [a, b, c]) { P.push(p.getX(i), p.getY(i), p.getZ(i)); N.push(n.getX(i), n.getY(i), n.getZ(i)); }
    }
    const o = new THREE.BufferGeometry(); o.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); o.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    return o;
  }
  function decalOn(geo, centre, xAxis, yAxis, zAxis, size) { // projector basis in car-local space; returns car-local geometry
    const box = [centre[0] - size, centre[1] - size, centre[2] - size, centre[0] + size, centre[1] + size, centre[2] + size];
    const tmp = new THREE.Mesh(subGeo(geo, box)); tmp.updateMatrixWorld(true);
    const e = new THREE.Euler().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(...xAxis), new THREE.Vector3(...yAxis), new THREE.Vector3(...zAxis)));
    const d = new DecalGeometry(tmp, new THREE.Vector3(...centre), e, new THREE.Vector3(size, size, 0.25));
    tmp.geometry.dispose();
    return d;
  }

  // door sticker (see buildLivery): u = horizontal distance, v = blend of height and section arc length from the centre
  function stickerOnDoor(geo, sx, yc, zc, D, k) {
    const P = geo.attributes.position, N = geo.attributes.normal, I = geo.index, cnt = I ? I.count : P.count, at = (q) => (I ? I.getX(q) : q);
    const R = D / 2 + 0.03, uvOf = new Map();
    const arcTo = (y, z) => { const n = 12, h = (y - yc) / n; let sArc = 0, xp = sideX(yc, z); for (let i = 1; i <= n; i++) { const x = sideX(yc + h * i, z); sArc += Math.hypot(x - xp, h); xp = x; } return Math.sign(h) * sArc; };
    const uv = (i) => { let r = uvOf.get(i); if (r) return r; const y = P.getY(i), z = P.getZ(i); r = [-sx * (z - zc), Math.abs(y - yc) > 0.2 ? y - yc : (1 - k) * (y - yc) + k * arcTo(y, z)]; uvOf.set(i, r); return r; };
    const pos = [], nor = [], uvs = [];
    for (let t = 0; t < cnt; t += 3) {
      const ids = [at(t), at(t + 1), at(t + 2)];
      if (ids.some(i => N.getX(i) * sx < 0.3) || ids.every(i => Math.abs(P.getY(i) - yc) > R || Math.abs(P.getZ(i) - zc) > R)) continue;
      const q = ids.map(uv); if (q.every(([u, v]) => u * u + v * v > R * R)) continue;
      ids.forEach((i, j) => { const n = [N.getX(i), N.getY(i), N.getZ(i)]; pos.push(P.getX(i) + n[0] * 0.0004, P.getY(i) + n[1] * 0.0004, P.getZ(i) + n[2] * 0.0004); nor.push(...n); uvs.push(0.5 + q[j][0] / D, 0.5 + q[j][1] / D); });
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    return g;
  }

  // ════════════════ materials (stage 2) ════════════════
  const LAMP_NF = 24;
  function makeLampMaterial() {
    const U = {
      uLampA: { value: Array.from({ length: LAMP_NF }, () => new THREE.Vector4()) },
      uLampB: { value: Array.from({ length: LAMP_NF }, () => new THREE.Vector4()) },
      uLampW: { value: Array.from({ length: LAMP_NF }, () => new THREE.Vector4(0, 1, 0, 0)) },
      uLampC: { value: Array.from({ length: LAMP_NF }, () => new THREE.Vector2()) },
    };
    const m = new THREE.MeshPhysicalMaterial({ color: 0xffffff, vertexColors: true, metalness: 0, roughness: 0.25, clearcoat: 0.8, clearcoatRoughness: 0.06, envMapIntensity: 1.0 });
    m.userData.lampUniforms = U;
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 lampA;\nvarying vec4 vLampA;\nvarying vec3 vLampP;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLampA = lampA; vLampP = position;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
uniform vec4 uLampA[${LAMP_NF}];
uniform vec4 uLampB[${LAMP_NF}];
uniform vec4 uLampW[${LAMP_NF}];
uniform vec2 uLampC[${LAMP_NF}];
varying vec4 vLampA;
varying vec3 vLampP;
float fbWin(float s, float a, float b) {
  float len = b - a;
  if (len >= 0.999) return 1.0;
  if (len <= 0.0005) return 0.0;
  float d = fract(s - a);
  return smoothstep(0.0, 0.012, d) * (1.0 - smoothstep(len - 0.012, len, d));
}`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nif (vLampA.w > 0.0) roughnessFactor = vLampA.w;')
        .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= step(vLampA.w, 0.39);\n#endif')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  int li = int(vLampA.x + 0.5);
  if (li > 0 && li < ${LAMP_NF}) {
    vec4 LA = uLampA[li]; vec4 LB = uLampB[li]; vec4 LW = uLampW[li];
    float s = vLampA.y;
    if (LA.w > 0.5) { vec2 q = vLampP.xy - uLampC[li]; s = fract(atan(q.x, q.y) / 6.2831853 + 1.0); }
    totalEmissiveRadiance += vLampA.z * (LA.rgb * fbWin(s, LW.x, LW.y) + LB.rgb * fbWin(s, LW.z, LW.w));
  }
}`);
    };
    m.customProgramCacheKey = () => 'fbody-lamp-v2';
    return m;
  }

  function buildContactShadow() {
    const geo = new THREE.PlaneGeometry(2.8, 5.6).rotateX(-PI / 2);
    const mat = new THREE.MeshBasicMaterial({ map: contactShadowTex(), transparent: true, depthWrite: false, opacity: 0.92, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, toneMapped: false });
    const m = new THREE.Mesh(geo, mat); m.position.y = 0.003; m.renderOrder = 1; m.name = 'contactShadow';
    return m;
  }

  // ════════════════════════════ assembly ════════════════════════════
  function createBody({ renderer } = {}) {
    const tAll = performance.now();
    secCache = new Map(); LF = null;
    const group = new THREE.Group(); group.name = 'FBody';
    const parts = {};
    for (const k of ['shell', 'canopy', 'glass', 'arches', 'underbody', 'nose', 'tail', 'doors', 'lights', 'aero', 'details']) { parts[k] = new THREE.Group(); parts[k].name = 'body.' + k; group.add(parts[k]); }

    // materials
    let flakeTex = null; try { flakeTex = flakeNormalTex(renderer); } catch (e) { flakeTex = null; }
    const paint = makePaint(flakeTex);
    // greenhouse glass: IBL ×0.7 (the studio softbox read as solid white shapes at full strength), shade band 0.26 → 0.40 from the
    // beltline to the roof, far-side reflections damped
    // windscreen: reflections that climb steeply (the top softbox, a bright crescent across the raked screen) × ≈0.65
    const glass = makeGlass({ color: 0x0d1114, opacity: 0.26, ibl: 0.7, tint: [0.84, 1.08, 1.55], backSpec: 0.35, dirW: 'mix(1.0, 0.62, smoothstep(0.3, 0.75, reflectVec.y))' });
    // side (door) glass: its own roughness 0.07 (with the 256 environment cube, 0.02 samples the finest mip unfiltered:
    // the softbox edges magnify into hard texel ramps on the curved glass) and less IBL for reflections that point down
    // (the lit floor, seen in the tumblehomed glass from above and on the far door's inner face). The stair-stepped
    // contours reported across it were GTAO multiplied over the glass; FRender now multiplies AO in before see-through objects.
    const doorGlassMat = makeGlass({ color: 0x0d1114, opacity: 0.26, ibl: 0.7, tint: [0.84, 1.08, 1.55], backSpec: 0.35, rough: 0.07, dirW: 'mix(0.45, 1.0, smoothstep(-0.25, 0.1, reflectVec.y))' });
    const engineGlass = makeGlass({ color: 0x0a0d0c, opacity: 0.06, vents: true, fritW: 0.018, fritFade: 0.06, env: 1.0 });
    const lensGlass = makeGlass({ color: 0x0a0b0c, opacity: 0.035, fritW: 0.0032, fritFade: 0.0004, env: 1.4 });
    const carbon = makeCarbon(renderer);
    // satin race carbon for the diffuser: the tall strakes are seen at grazing angles, where the gloss show carbon
    // (clearcoat 0.6, roughness 0.35) reads as bright blades; the diffuser gets a matte, darker weave of its own.
    // specularIntensity < 1 stands in for the specular occlusion inside its deep channels (IBL has none).
    const diffuserMat = carbon.clone();
    diffuserMat.color.setHex(carbon.map ? 0x707074 : 0x0e0e10); diffuserMat.metalness = 0; diffuserMat.roughness = 0.7;
    diffuserMat.clearcoat = 0.1; diffuserMat.clearcoatRoughness = 0.45; diffuserMat.specularIntensity = 0.5; diffuserMat.anisotropy = 0.2; // IBL ×0.6: envK below
    // The engine-bay strip lights (FMech point lights, no shadows) sit ~1 m above the diffuser with the floor and the
    // tail in between; unshadowed, their grazing specular lit the strakes as warm blades. The diffuser can never see
    // the bay, so its material skips point lights (sun, spots and IBL still apply).
    diffuserMat.onBeforeCompile = (sh) => {
      envK(sh, 0.6);
      sh.fragmentShader = sh.fragmentShader.replace('#include <lights_fragment_begin>',
        THREE.ShaderChunk.lights_fragment_begin.replace('#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )', '#if 0'));
    };
    diffuserMat.customProgramCacheKey = () => 'fbody-diffuser-v1';
    const satinBlack = new THREE.MeshStandardMaterial({ color: 0x0b0b0b, roughness: 0.95, metalness: 0.0, side: THREE.DoubleSide });
    const blackTrim = new THREE.MeshPhysicalMaterial({ color: 0x050506, roughness: 0.22, metalness: 0.0, clearcoat: 1, clearcoatRoughness: 0.06 });
    const doorInner = new THREE.MeshPhysicalMaterial({ color: 0x121212, roughness: 0.85, metalness: 0.0, sheen: 0.6, sheenRoughness: 0.8, sheenColor: new THREE.Color(0x303030), side: THREE.DoubleSide });
    const lamp = makeLampMaterial();
    const bezel = new THREE.MeshPhysicalMaterial({ color: 0x1b1c1f, metalness: 0.9, roughness: 0.34, clearcoat: 0.4, clearcoatRoughness: 0.15, side: THREE.DoubleSide });
    const grille = new THREE.MeshStandardMaterial({ color: 0x161618, roughness: 0.48, metalness: 0.35 });
    const alu = new THREE.MeshPhysicalMaterial({ color: 0xd6d9de, metalness: 0.82, roughness: 0.36, anisotropy: 0.6, envMapIntensity: 2.0 });
    // tail "541 P": brighter satin alu (a little diffuse left in, so the figures still read grey in the dark studio)
    const lettersAlu = new THREE.MeshPhysicalMaterial({ color: 0xe2e5ea, metalness: 0.8, roughness: 0.34 });
    const polished = new THREE.MeshPhysicalMaterial({ color: 0xf2f3f5, metalness: 1, roughness: 0.16, envMapIntensity: 4.2 });
    const titanium = new THREE.MeshPhysicalMaterial({ color: 0xffffff, vertexColors: true, metalness: 1, roughness: 0.3, side: THREE.DoubleSide });
    const accent = new THREE.MeshPhysicalMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.05 });
    const mirrorMat = new THREE.MeshPhysicalMaterial({ color: 0xc4c8cd, metalness: 1, roughness: 0.03 });
    const materials = { paint, glass, doorGlass: doorGlassMat, engineGlass, lensGlass, carbon, diffuser: diffuserMat, letters: lettersAlu, blackTrim, satinBlack, tub: satinBlack, doorInner, lamp, bezel, grille, alu, polished, titanium, accent, mirror: mirrorMat };

    // geometry (stage 1)
    const shell = timed('shell', buildShell);
    const arches = timed('arches', () => ARCH.map(buildArch));
    const canopy = timed('canopy', buildCanopy);
    const eg = timed('engineGlass', buildEngineGlass);
    const bulk = timed('bulkhead', buildBulkhead);
    const nose = timed('nose', buildNose);
    const butt = timed('buttress', buildButtress);
    const tail = timed('tail', buildTail);
    const under = timed('underbody', buildUnderbody);
    // geometry (stage 2)
    const lampB = timed('lamps', () => buildLamp(shell));
    const open = timed('openings', () => buildOpenings(shell));
    const bocca = timed('bocca', buildBocca);
    const rearL = timed('rearLamps', buildRearLamps);
    const exh = timed('exhaust', buildExhaust);
    const rgr = timed('rearGrille', buildRearGrille);
    const letters = timed('letters', buildLetters);
    const aeroC = timed('carbonAero', buildCarbonAero);
    const spine = timed('spine', buildSpine);
    const deckY = bodyYAt(0.30, 2.13);
    const wingB = timed('wing', () => buildWing(deckY));
    const mirrorB = timed('mirror', buildMirror);
    const pull = buildDoorPull();
    const fenderBadges = timed('fenderBadges', () => [buildFenderBadge(1), buildFenderBadge(-1)]);

    const sp = shell.pool, cp = canopy.pool;
    const isDoorTag = (pool) => (a, b) => pool.tag[a] === TAG_DOOR && pool.tag[b] === TAG_DOOR;
    const jambBody = extrudeEdges(sp, boundaryEdges(shell.bodyT, isDoorTag(sp)), 0.05);
    const weld = timed('seamWeld', () => [
      weldSeam(sp, shell.bodyT, shell.Z[0], 0, nose.pool, nose.T, nose.loopS, (p) => faceEval([p[0], p[1]]).n),
      weldSeam(sp, shell.bodyT, shell.Z[shell.NI - 1], (shell.NI - 1) * shell.NJ, tail.pool, tail.T, tail.loopS, (p) => tailEval([p[0], p[1]]).n),
    ]);
    T_BUILD.seamWeldAdded = weld.map(w => w.addS + w.addF).join('/');
    const paintR = merge([
      poolGeo(sp, shell.bodyT), poolGeo(cp, canopy.fixT), arches[0].lip, arches[1].lip, nose.face(), tail.face(), jambBody, butt.paint, open.paint,
    ]);
    const trimR = merge([extrudeEdges(cp, boundaryEdges(canopy.fixT, isDoorTag(cp)), 0.025), eg.gasket, lampB.gasket, open.trim]);
    const wsFrit = fritDistances(cp, canopy.wsT, (a, b) => a[0] < 1e-4 && b[0] < 1e-4);
    const glassR = merge([poolGeo(cp, canopy.wsT, wsFrit), bulk]);
    const darkR = merge([arches[0].tub, arches[1].tub, arches[0].wall, arches[1].wall, nose.inlet, open.dark, tail.grilleWalls, tail.cups, rearL.dark]);

    const mk = (geo, mat, name, cast = true, recv = true) => { const m = new THREE.Mesh(geo, mat); m.name = name; m.castShadow = cast; m.receiveShadow = recv; return m; };
    const paintMesh = mk(withMirror(paintR), paint, 'body.paint'); parts.shell.add(paintMesh);
    const trimMesh = mk(withMirror(trimR), blackTrim, 'body.trim'); parts.details.add(trimMesh);
    const darkMesh = mk(merge([withMirror(darkR), nose.mouth]), satinBlack, 'body.tubs'); parts.arches.add(darkMesh);
    const underMesh = mk(merge([withMirror(merge([under.floor, butt.carbon, aeroC.carbon])), spine.carbon]), carbon, 'body.carbon'); parts.underbody.add(underMesh);
    // the splitter lip's 12 mm front face is in the satin carbon too: in gloss carbon its weave + clearcoat sparkled on a
    // 1-2 px band in the wide Atelier shots and read as a ragged lower edge of the chin against the floor reflection
    parts.underbody.add(mk(withMirror(merge([under.diffuser, aeroC.diffuser, under.lip])), diffuserMat, 'body.diffuser'));
    const glassMesh = mk(withMirror(glassR), glass, 'body.glass', false, false); glassMesh.renderOrder = 10; parts.glass.add(glassMesh);
    // same renderOrder as the canopy and door glass: three then sorts the three glass meshes back to front by their bounds'
    // centres, which are far apart in z. A fixed later order drew the engine glass (and its frit) over the side glass
    // in front views, as dark stair-stepped shapes across the softbox reflection behind the driver.
    const egMesh = mk(withMirror(eg.glass), engineGlass, 'body.engineGlass', false, false); egMesh.renderOrder = 10; parts.glass.add(egMesh);
    // lamps: right side built, left mirrored with its own function ids (cylinders 7-12, DRL L, rings L)
    const lampRight = mergeAny([lampB.lamp, rearL.lamp], LAMP_KEYS);
    const lampLeft = remapLamp(mirrorGeo(lampRight), { 1: 7, 2: 8, 3: 9, 4: 10, 5: 11, 6: 12, 13: 14, 15: 17, 16: 18 });
    const lampMesh = mk(mergeAny([lampRight, lampLeft, spine.chmsl], LAMP_KEYS), lamp, 'body.lamps', false, true); parts.lights.add(lampMesh); // stays in the AO pre-pass (else GTAO noise lands on the emitters)
    const lensMesh = mk(withMirror(lampB.lens), lensGlass, 'body.lampLens', false, false); lensMesh.renderOrder = 12; parts.lights.add(lensMesh);
    // projector rings live in the dark, chrome-free bezel (DESIGN §3.1) — as bright satin alu they caught the key light
    // and bloomed, so an unlit lamp read as switched on
    parts.lights.add(mk(withMirror(mergeAny([lampB.bowl, lampB.bezel, lampB.alu])), bezel, 'body.lampBezel', false, true));
    parts.details.add(mk(mergeAny([fenderBadges[0].alu, fenderBadges[1].alu]), alu, 'body.alu', true, true));
    parts.tail.add(mk(letters.geo, lettersAlu, 'body.letters', true, true));
    parts.nose.add(mk(bocca.polished, polished, 'body.boccaBar'));
    parts.details.add(mk(merge([withMirror(open.grille), bocca.grille, rgr]), grille, 'body.grilles'));
    parts.tail.add(mk(withMirror(exh), titanium, 'body.exhaust'));
    parts.details.add(mk(mergeAny([withMirror(open.accent), spine.band, fenderBadges[0].enamel, fenderBadges[1].enamel], ['position', 'normal', 'uv', 'color']), accent, 'body.accents', false, true));

    // Ala Mobile: lift group → pivot (quarter chord) → wing; arms ride on the lift group
    const wingLift = new THREE.Group(); wingLift.name = 'wing.lift';
    const wingPivot = new THREE.Group(); wingPivot.name = 'wing.pivot'; wingPivot.position.set(...wingB.pivot);
    const wingInner = new THREE.Group(); wingInner.position.set(-wingB.pivot[0], -wingB.pivot[1], -wingB.pivot[2]);
    wingLift.add(wingPivot); wingPivot.add(wingInner);
    wingInner.add(mk(wingB.paint, paint, 'wing.paint'), mk(wingB.carbon, carbon, 'wing.carbon'));
    const hairMesh = mk(wingB.hair, lamp, 'wing.hairline', false, false); wingInner.add(hairMesh);
    wingLift.add(mk(wingB.arms, carbon, 'wing.arms'));
    parts.aero.add(wingLift);
    // bocca vanes (setFrontFlaps)
    const vanes = bocca.vanes.map((v, i) => {
      const g = new THREE.Group(); g.name = 'vane.' + i; g.position.set(0, v.y, v.z);
      const inner = new THREE.Group(); inner.position.set(0, -v.y, -v.z); g.add(inner);
      inner.add(mk(v.geo, carbon, 'vane.carbon', false, true)); parts.aero.add(g); return g;
    });

    // ── doors (right built, left mirrored) + mirrors + flush pulls ──
    const doorSkin = shell.doorT;
    // return flange: painted along the real door cut only. Where the shell's door skin meets the canopy's door part (the
    // belt / sail line, a continuous surface) the 45 mm wall is internal; in paint it showed through the windscreen as a
    // red strip notched by the inner panels' 45 → 22 mm step, so that wall goes to the dark inner trim instead.
    const doorPaintGeo = merge([
      poolGeo(sp, doorSkin), poolGeo(cp, canopy.doorPaintT),
      extrudeEdges(sp, boundaryEdges(doorSkin, isDoorTag(sp)), 0.045), extrudeEdges(cp, boundaryEdges(canopy.doorPaintT, isDoorTag(cp)), 0.022),
      mirrorB.paint,
    ]);
    const di = timed('doorInner', buildDoorInner);
    const doorInnerGeo = merge([offsetGeo(di.pool, di.T, 0.045), offsetGeo(cp, canopy.doorPaintT, 0.022),
      extrudeEdges(sp, boundaryEdges(doorSkin, (a, b) => !isDoorTag(sp)(a, b)), 0.045)]);
    const dgFrit = fritDistances(cp, canopy.doorGlassT);
    const doorGlassGeo = poolGeo(cp, canopy.doorGlassT, dgFrit);
    const doorSealGeo = merge([extrudeEdges(cp, boundaryEdges(canopy.doorGlassT, isDoorTag(cp)), 0.018), pull]);
    const H = DT.door.hinge, axR = new THREE.Vector3(...DT.door.axisRight).normalize();
    const doors = [];
    for (const side of [1, -1]) {
      const pivot = new THREE.Group(); pivot.name = side > 0 ? 'door.R' : 'door.L';
      pivot.position.set(H[0] * side, H[1], H[2]);
      const inner = new THREE.Group(); inner.position.set(-H[0] * side, -H[1], -H[2]); pivot.add(inner);
      const g = (geo) => (side > 0 ? geo : mirrorGeo(geo));
      inner.add(mk(g(doorPaintGeo), paint, 'door.paint'));
      inner.add(mk(g(doorInnerGeo), doorInner, 'door.inner'));
      inner.add(mk(g(doorSealGeo), blackTrim, 'door.seal'));
      inner.add(mk(g(mirrorB.carbon), carbon, 'door.mirrorStalk'));
      inner.add(mk(g(mirrorB.glass), mirrorMat, 'door.mirrorGlass', false, true));
      const dg = mk(g(doorGlassGeo), doorGlassMat, 'door.glass', false, false); dg.renderOrder = 10; inner.add(dg);
      const axis = side > 0 ? axR.clone() : new THREE.Vector3(-axR.x, axR.y, axR.z);
      doors.push({ pivot, axis, sign: side > 0 ? 1 : -1, inner, paintGeo: inner.children[0].geometry });
      parts.doors.add(pivot);
    }

    // ── light extras: puddle line, high-beam cones, optional SpotLights (not attached until asked) ──
    const lc = lampB.centre;
    const puddle = buildPuddle(); parts.lights.add(puddle);
    const cones = buildBeamCones(lc); parts.lights.add(cones);
    const cellAxis = v3.norm([0.035, -0.05, -1]);
    const glowPts = [
      ...[[RINGS.x[0], 1], [RINGS.x[1], 1], [-RINGS.x[0], 1], [-RINGS.x[1], 1]].map(([x]) => ({ p: [x, RINGS.y, ringFaceZ(Math.abs(x)) + 0.03], size: 0.30, d: [0.18 * Math.sign(x), 0, 1] })),
      { p: [spine.chmslPos[0], spine.chmslPos[1], spine.chmslPos[2] + 0.02], size: 0.13, d: [0, 0.1, 1] },
      { p: [0, 0.52, 2.325], size: 0.17, d: [0, 0, 1] },
      ...lampB.cells.map(c => ({ p: v3.add(c, v3.scale(cellAxis, 0.02)), size: 0.075, d: [cellAxis[0] + 0.25, cellAxis[1], cellAxis[2]] })),
      ...lampB.cells.map(c => ({ p: v3.add([-c[0], c[1], c[2]], v3.scale([-cellAxis[0], cellAxis[1], cellAxis[2]], 0.02)), size: 0.075, d: [-cellAxis[0] - 0.25, cellAxis[1], cellAxis[2]] })),
    ];
    const glow = buildGlow(glowPts); parts.lights.add(glow);
    const glowC = glow.geometry.attributes.color;
    const spotGroup = new THREE.Group(); spotGroup.name = 'body.headlightSpots';
    const spots = [1, -1].map((sx) => {
      const s = new THREE.SpotLight(0xfff1e2, 0, 45, 22 * DEG, 0.6, 2); s.name = sx > 0 ? 'headlight.R' : 'headlight.L';
      s.castShadow = false; s.position.set(sx * lc[0], lc[1] - 0.02, lc[2] - 0.06); s.target.position.set(sx * (lc[0] + 0.35), 0.0, lc[2] - 20);
      spotGroup.add(s, s.target); return s;
    });
    const headlightSpots = { group: spotGroup, lights: spots, candela: 60, attached: false };

    const ctx = { materials, parts, bodyEval, bodyYAt, getSection, secAt, DT, split, extrudeEdges, poolGeo, withMirror, mk };
    void ctx;
    const contactShadow = buildContactShadow();

    // ════════════ state / API ════════════
    // doors
    const openRad = DT.door.openDeg * PI / 180;
    const doorState = { target: 0, set: 0, pos: 0, vel: 0 };
    function applyDoors() { for (const d of doors) d.pivot.quaternion.setFromAxisAngle(d.axis, d.sign * doorState.pos * openRad); }
    function setDoors(v, instant) {
      doorState.target = clamp(+v || 0, 0, 1);
      if (instant) { doorState.set = doorState.pos = doorState.target; doorState.vel = 0; applyDoors(); }
    }
    // paint
    let paintAnim = null;
    const paintSpec = { id: null };
    function resolvePaint(p) { if (typeof p === 'string') return SPEC.paints.find(q => q.id === p) || SPEC.paints[0]; return p || SPEC.paints[0]; }
    function applyFlake(flake) {
      const want = flake > 0 && flakeTex;
      if (!!paint.normalMap !== !!want) { paint.normalMap = want ? flakeTex : null; paint.needsUpdate = true; }
      if (want) paint.normalScale = new THREE.Vector2(0.04 + 0.08 * flake, 0.04 + 0.08 * flake);
    }
    function setPaint(p, instant) {
      const s = resolvePaint(p);
      paintSpec.id = s.id;
      const to = { color: hexLin(s.hex), metalness: s.metallic ?? 0, roughness: s.roughness ?? 0.3, cc: s.clearcoat ?? 1, flake: s.flake ?? 0 };
      applyFlake(to.flake);
      if (instant) { paint.color.copy(to.color); paint.metalness = to.metalness; paint.roughness = to.roughness; paint.clearcoat = to.cc; paintAnim = null; return; }
      paintAnim = { t: 0, dur: 0.65, from: { color: paint.color.clone(), metalness: paint.metalness, roughness: paint.roughness, cc: paint.clearcoat }, to };
    }

    // lights ("Dodici" signature, DESIGN §4)
    const LU = lamp.userData.lampUniforms;
    const lightState = { low: 0, high: 0, drl: 0, brake: 0, reverse: 0, indicatorL: 0, indicatorR: 0, tail: 0, rain: 0, puddle: 1 };
    const ls = { ...lightState };
    const lt = { t: 0, ind0: 0, indOn: false, wake: -1, crank: -1, crankDur: 0 };
    const FO = String(SPEC.engine.firingOrder || '1-7-5-11-3-9-6-12-2-8-4-10').split('-').map(Number);
    const C_CELL = [1.0, 0.92, 0.84], C_DRL = [1.0, 0.95, 0.93], C_RED = [1.0, 0.012, 0.006], C_AMB = [1.0, 0.45, 0.0];
    const LV = { cellLow: 8, cellHigh: 16, drl: 10, amber: 10, tail: 3.2, brakeRing: 5.8, brakeDisc: 3.4, chmsl: 9, hair: 9, reverse: 8, rain: 10 };
    const setA = (i, c, k, flag = 0) => LU.uLampA.value[i].set(c[0] * k, c[1] * k, c[2] * k, flag);
    const setB = (i, c, k) => LU.uLampB.value[i].set(c[0] * k, c[1] * k, c[2] * k, 0);
    const setW = (i, a0, a1, b0, b1) => LU.uLampW.value[i].set(a0, a1, b0, b1);
    [[15, RINGS.x[0]], [16, RINGS.x[1]], [17, -RINGS.x[0]], [18, -RINGS.x[1]]].forEach(([i, x]) => LU.uLampC.value[i].set(x, RINGS.y));
    const easeOut = (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
    function setLights(o) { if (!o) return; for (const k in o) if (k in lightState) lightState[k] = clamp(+o[k] || 0, 0, 1); }
    function wakeLights() { lt.wake = lt.t; lightState.low = Math.max(lightState.low, 1); lightState.drl = 1; lightState.tail = 1; ls.low = 1; ls.drl = 1; ls.tail = 1; }
    function crankLights(dur = 0.9) { lt.crank = lt.t; lt.crankDur = Math.max(0.1, +dur || 0.9); }
    let wingDeployShown = 0;
    function updateLamps(dt) {
      lt.t += dt;
      for (const k in ls) { const tg = lightState[k]; const r = 1 - Math.exp(-dt / (tg > ls[k] ? 0.03 : 0.06)); ls[k] += (tg - ls[k]) * r; }
      const wakeT = lt.wake >= 0 ? lt.t - lt.wake : Infinity;
      if (wakeT > 3) lt.wake = -1;
      const waking = isFinite(wakeT);
      // cells (cylinder = function id; firing order drives the wake-up)
      const base = Math.max(ls.low * LV.cellLow, ls.high * LV.cellHigh);
      let crankIdx = -1, crankPh = 0;
      if (lt.crank >= 0) { const ct = lt.t - lt.crank; if (ct < lt.crankDur) { crankIdx = Math.floor(ct / 0.05) % 12; crankPh = (ct / 0.05) % 1; } else lt.crank = -1; }
      for (let c = 1; c <= 12; c++) {
        const oi = FO.indexOf(c);
        const g = waking ? easeOut((wakeT - 0.06 * oi) / 0.12) : 1;
        let k = base * g;
        if (crankIdx >= 0 && FO[crankIdx] === c) k = Math.max(k, 6 * (1 - crankPh));
        setA(c, C_CELL, k); setW(c, 0, 1, 0, 0);
      }
      // indicators: 1.5 Hz; front sweep tip → tail in 350 ms; rear 90° arc chasing clockwise, 350 ms / rev
      const anyInd = lightState.indicatorL > 0.5 || lightState.indicatorR > 0.5;
      if (anyInd && !lt.indOn) lt.ind0 = lt.t;
      lt.indOn = anyInd;
      const ph = anyInd ? (lt.t - lt.ind0) % (1 / 1.5) : 1;
      const blinkOn = anyInd && ph < 0.42, sweepP = clamp(ph / 0.35, 0, 1), arc = (ph / 0.35) % 1;
      const drlDraw = waking ? clamp((wakeT - 0.35) / 0.40, 0, 1) : 1;
      for (const [fn, key] of [[13, 'indicatorR'], [14, 'indicatorL']]) {
        const on = lightState[key] > 0.5, bl = on && blinkOn;
        setA(fn, C_DRL, ls.drl * LV.drl * (on ? 0.1 : 1)); setB(fn, C_AMB, bl ? LV.amber * Math.max(0.2, lightState[key]) : 0);
        setW(fn, 1 - drlDraw, 1.0001, 0, bl ? sweepP : 0);
      }
      // rings: tail breathes in clockwise at wake (outer pair first), brake floods, amber arc on the outer rings
      for (const [fn, outer, key] of [[15, false, 'indicatorR'], [16, true, 'indicatorR'], [17, false, 'indicatorL'], [18, true, 'indicatorL']]) {
        const d = waking ? clamp((wakeT - (outer ? 0 : 0.12)) / 0.9, 0, 1) : 1;
        const tailK = ls.tail * LV.tail * easeOut(d), brakeK = ls.brake * LV.brakeRing;
        const level = Math.max(tailK, brakeK);
        setA(fn, C_RED, level, 1);
        const bl = outer && lightState[key] > 0.5 && blinkOn;
        setB(fn, C_AMB, bl ? LV.amber : 0);
        setW(fn, 0, brakeK >= tailK ? 1.0001 : Math.max(0.0006, d), arc, arc + 0.25);
      }
      setA(19, C_RED, ls.brake * LV.brakeDisc); setW(19, 0, 1.0001, 0, 0);
      setA(20, C_DRL, ls.reverse * LV.reverse); setW(20, 0, 1.0001, 0, 0);
      setA(21, C_RED, ls.brake * LV.chmsl); setW(21, 0, 1.0001, 0, 0);
      const rainOn = lightState.rain > 0.5 && ((lt.t * 4) % 1) < 0.5;
      setA(22, C_RED, rainOn ? LV.rain : ls.tail * 0.0); setW(22, 0, 1.0001, 0, 0);
      setA(23, C_RED, ls.brake * LV.hair * sstep(0.05, 0.15, wingDeployShown)); setW(23, 0, 1.0001, 0, 0);
      // glow sprites (HDR additive): rings (+ amber arc, + reverse on the inner ones), CHMSL, rain light, 12 cells
      const RS = [1.0, 0.035, 0.02];
      const setG = (i, c, k) => glowC.setXYZ(i, c[0] * k, c[1] * k, c[2] * k);
      [[15, false, 'indicatorR'], [16, true, 'indicatorR'], [17, false, 'indicatorL'], [18, true, 'indicatorL']].forEach(([fn, outer, key], i) => {
        const A = LU.uLampA.value[fn], amb = outer && lightState[key] > 0.5 && blinkOn ? 0.22 : 0, rev = outer ? 0 : 0.28 * ls.reverse;
        glowC.setXYZ(i, RS[0] * (0.035 * A.x + 0.30 * ls.brake) + C_AMB[0] * amb + rev, RS[1] * (0.035 * A.x + 0.30 * ls.brake) + C_AMB[1] * amb + rev * 0.95, RS[2] * (0.035 * A.x + 0.30 * ls.brake) + rev * 0.93);
      });
      setG(4, RS, 0.55 * ls.brake);
      setG(5, RS, rainOn ? 0.6 : 0);
      for (let c = 1; c <= 12; c++) setG(5 + c, C_CELL, 0.022 * LU.uLampA.value[c].x);
      glowC.needsUpdate = true;
      // cones, puddle, SpotLights
      cones.material.opacity = 0.05 * ls.high; cones.visible = ls.high > 0.01;
      const pud = sstep(0.02, 0.25, doorState.pos) * lightState.puddle;
      puddleK += (pud - puddleK) * (1 - Math.exp(-dt / 0.1));
      puddle.material.opacity = puddleK; puddle.visible = puddleK > 0.004;
      if (headlightSpots.attached) for (const s of spots) s.intensity = headlightSpots.candela * Math.max(0.7 * ls.low, ls.high);
    }
    let puddleK = 0;
    function attachHeadlightSpots(on = true) {
      headlightSpots.attached = !!on;
      if (on && !spotGroup.parent) group.add(spotGroup); else if (!on && spotGroup.parent) spotGroup.parent.remove(spotGroup);
      for (const s of spots) s.intensity = 0;
      return headlightSpots.attached;
    }

    // Ala Mobile + bocca vanes (DESIGN §5)
    const ws = { d: 0, a: 0, vd: 0, va: 0, td: 0, ta: 0 };
    const flap = { x: 0, v: 0, t: 0 };
    let selfT = -1;
    function applyAero() {
      const st = selfT >= 0 ? Math.sin(PI * clamp(selfT / 0.5, 0, 1)) : 0;
      const d = clamp(ws.d, 0, 1.06);
      wingDeployShown = d;
      wingLift.position.y = d * DT.wing.liftMax + 0.020 * st;
      wingPivot.rotation.x = -ws.a * sstep(0.30, 0.62, d) * DEG; // never pitches inside the recess
      for (const v of vanes) v.rotation.x = -(clamp(flap.x, -0.05, 1.05) * 30 + 10 * st) * DEG;
    }
    function setWing(o, instant) {
      if (typeof o === 'string') o = { mode: o };
      if (!o) return;
      let d = o.deploy, a = o.angleDeg;
      if (o.mode && DT.wing.modes[o.mode]) {
        const m = DT.wing.modes[o.mode], sm = SPEC.aero && SPEC.aero.modes && SPEC.aero.modes[o.mode];
        if (d === undefined) d = m.deploy; if (a === undefined) a = sm && isFinite(sm.wingDeg) ? sm.wingDeg : m.deg;
      }
      if (d === undefined && a !== undefined) d = a > 30 ? 1.0 : a > 0.5 ? 0.7 : 0;
      if (d !== undefined) ws.td = clamp(+d || 0, 0, 1);
      if (a !== undefined) ws.ta = clamp(+a || 0, -5, 65);
      if (instant) { ws.d = ws.td; ws.a = ws.ta; ws.vd = ws.va = 0; applyAero(); }
    }
    function setFrontFlaps(v, instant) { flap.t = clamp(+v || 0, 0, 1); if (instant) { flap.x = flap.t; flap.v = 0; applyAero(); } }
    function selfTest() { selfT = 0; }
    // Livrea Endurance '67: built lazily on first use (DecalGeometry against the car-local paint), toggled by visibility
    let livery = null, liveryOn = false;
    function buildLivery() {
      let tex = null; try { tex = new THREE.CanvasTexture(roundelCanvas()); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; } catch (e) { return null; }
      const mat = new THREE.MeshPhysicalMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.03 });
      const meshes = [];
      // door roundel Ø 0.22, applied like a vinyl sticker rather than a ±x planar projection (which stretched the half
      // below the Linea di Cintura into an egg with a sheared "67" in 3/4 views). The band between that crease (y 0.58)
      // and the shoulder crest is only 0.20 m tall at mid-door (crest y 0.775), rising to 0.22 m on the rear half
      // (0.80 at z 0.22): a bigger disc folds ≥ 4 cm over the crease and reads as a D in 3/4 views. So: Ø 0.22 centred
      // at z 0.22, its top 12 mm under the crest and only a 1.4 cm cap over the crease, clear of the door pull (z 0.25,
      // y 0.553). The vertical texture coordinate leans on height (k = 0.3) so the sides stay straight-up in 3D.
      for (const d of doors) {
        const g = stickerOnDoor(d.paintGeo, d.sign, 0.676, 0.22, 0.22, 0.3);
        const m = new THREE.Mesh(g, mat); m.name = 'livery.door'; m.renderOrder = 3; m.receiveShadow = true; d.inner.add(m); meshes.push(m);
      }
      const gb = decalOn(paintMesh.geometry, [0, 0.556, -1.70], [-1, 0, 0], [0, 0, 1], [0, 1, 0], 0.30); // valley bonnet, reads from the front
      const mb = new THREE.Mesh(gb, mat); mb.name = 'livery.bonnet'; mb.renderOrder = 3; mb.receiveShadow = true; parts.details.add(mb); meshes.push(mb);
      materials.livery = mat;
      return { meshes, mat, tex };
    }
    function setLivery(on) {
      liveryOn = !!on;
      if (liveryOn && !livery) { try { livery = buildLivery(); } catch (e) { livery = null; } }
      if (livery) for (const m of livery.meshes) m.visible = liveryOn;
      return liveryOn && !!livery;
    }
    function updateAero(dt) {
      const ab = ws.ta > 40 || ws.td > 0.95;
      const w = ab ? 21 : 14, z = ab ? 0.74 : 1.0, wf = 11;
      const n = Math.max(1, Math.ceil(dt / 0.004)), h = dt / n;
      for (let i = 0; i < n; i++) {
        ws.vd += (w * w * (ws.td - ws.d) - 2 * z * w * ws.vd) * h; ws.d += ws.vd * h;
        ws.va += (w * w * (ws.ta - ws.a) - 2 * z * w * ws.va) * h; ws.a += ws.va * h;
        flap.v += (wf * wf * (flap.t - flap.x) - 2 * wf * flap.v) * h; flap.x += flap.v * h;
      }
      if (ws.d < 0) { ws.d = 0; if (ws.vd < 0) ws.vd = 0; }
      if (selfT >= 0) { selfT += dt; if (selfT > 0.5) selfT = -1; }
      applyAero();
    }

    function update(dt) {
      dt = Math.min(0.1, Math.max(0, +dt || 0));
      // doors: eased set-point (≈1.6 s) followed by a stiff gas strut (≈2 % overshoot)
      const ds = doorState;
      if (ds.set !== ds.target) { const step = dt / 1.35; ds.set = ds.target > ds.set ? Math.min(ds.target, ds.set + step) : Math.max(ds.target, ds.set - step); }
      const tgt = ds.set * ds.set * (3 - 2 * ds.set);
      const w0 = 11, z0 = 0.52;
      const sub = Math.max(1, Math.ceil(dt / 0.004)), h = dt / sub;
      for (let i = 0; i < sub; i++) { const acc = w0 * w0 * (tgt - ds.pos) - 2 * z0 * w0 * ds.vel; ds.vel += acc * h; ds.pos += ds.vel * h; }
      if (Math.abs(ds.pos - ds.target) < 1e-4 && Math.abs(ds.vel) < 1e-4) { ds.pos = ds.target; ds.vel = 0; }
      if (ds.pos < 0) { ds.pos = 0; if (ds.vel < 0) ds.vel = 0; } // the seal stops the door; overshoot only at the top (gas strut)
      if (ds.pos > 1.04) { ds.pos = 1.04; ds.vel = 0; }
      applyDoors();
      if (paintAnim) {
        paintAnim.t += dt; const k = clamp(paintAnim.t / paintAnim.dur, 0, 1), e = k * k * (3 - 2 * k);
        paint.color.copy(paintAnim.from.color).lerp(paintAnim.to.color, e);
        paint.metalness = lerp(paintAnim.from.metalness, paintAnim.to.metalness, e);
        paint.roughness = lerp(paintAnim.from.roughness, paintAnim.to.roughness, e);
        paint.clearcoat = lerp(paintAnim.from.cc, paintAnim.to.cc, e);
        if (k >= 1) paintAnim = null;
      }
      updateAero(dt);
      updateLamps(dt);
    }
    setPaint('rosso-corsa', true);
    applyDoors(); applyAero(); updateLamps(0);

    const v3o = (p) => ({ x: +p[0].toFixed(4), y: +p[1].toFixed(4), z: +p[2].toFixed(4) });
    const anchors = {
      exhausts: DT.exhausts.map(e => ({ x: e.x, y: e.y, z: e.z })),
      cameraMounts: { hood: { x: 0, y: 0.83, z: -1.10 }, roof: { x: 0, y: 1.16, z: 0.10 }, bumper: { x: 0, y: 0.28, z: -2.45 } },
      lightPositions: {
        headlamps: [v3o([-lc[0], lc[1], lc[2]]), v3o(lc)],
        cells: lampB.cells.flatMap(c => [v3o([-c[0], c[1], c[2]]), v3o(c)]),
        rings: RINGS.x.flatMap(x => [{ x: -x, y: RINGS.y, z: +(ringFaceZ(x) + 0.0085).toFixed(4) }, { x, y: RINGS.y, z: +(ringFaceZ(x) + 0.0085).toFixed(4) }]),
        chmsl: v3o(spine.chmslPos), rain: { x: 0, y: 0.52, z: 2.31 },
      },
      doorHinges: [{ x: -H[0], y: H[1], z: H[2] }, { x: H[0], y: H[1], z: H[2] }],
      wingPivot: v3o(wingB.pivot), deckY: +deckY.toFixed(4),
    };
    // hotspots (DESIGN §11.4 ids so FUI's copy applies); position + outward normal, car-local
    const hs = (id, label, p, n, info) => ({ id, label, position: v3o(p), normal: v3o(v3.norm(n)), info });
    const hotspots = [
      hs('fari', 'Fari Dodici · twelve lights, one per cylinder', v3.add(lc, v3.scale(lampB.normal, 0.01)), lampB.normal, 'Six micro-projector cells per side under a flush teardrop lens; they wake in the V12 firing order. Palpebra DRL / indicator on the outboard edge.'),
      hs('bocca', 'Bocca · egg-crate mouth, active vanes', [0, 0.21, -2.36], [0, 0.1, -1], 'Square egg-crate cells behind two full-width active vanes that feed the S-duct, crossed by a single polished bar. No emblem: the mouth is pure function.'),
      hs('treBocche', 'Tre Bocche · S-duct exits', [0, bodyYAt(0.02, -1.92) + 0.01, -1.92], [0, 1, -0.15], 'Three D-shaped S-duct exits on the valley bonnet; a Giallo hairline marks the centre port.'),
      hs('presa', 'Presa laterale · radiator intake', [0.93, 0.42, 0.72], [1, 0, -0.2], 'Fed by the Taglio Laterale scallop; the radiator face inside is angled 25° into the flow.'),
      hs('vetrina', 'Vetrina del Dodici · 24 vents', [0, topLine(1.10) + 0.03, 1.10], [0, 1, 0.1], 'The V12 under glass pierced by 24 round vents, carbon spine rib with the tricolore band.'),
      hs('ala', 'Active wing', [0, deckY + 0.01, 2.13], [0, 1, 0.4], 'Flush at rest. LD / HD / AB (air-brake); a red trailing-edge hairline rises with it under braking.'),
      hs('anelli', 'Fanali ad Anello · halo tail-lamps', [0.60, 0.76, 2.395], [0, 0, 1], 'Two free-standing halo rings per side; under braking each smoked aperture fills with a soft red disc.'),
      hs('ruota', 'Stella 67 · forged centre-lock', [1.00, 0.35, 1.34], [1, 0, 0], 'Five twin-spoke forged wheel, carbon-ceramic brakes, monobloc calipers.'),
    ];
    const hotspotsAll = [...hotspots,
      hs('pontoni', 'Pontoni · pontoon fenders', [0.82, 0.845, -1.34], [0.2, 1, 0], 'Pontoon crests over a valley bonnet, in the spirit of the 1960s endurance prototypes.'),
      hs('feritoie', 'Tre Feritoie · arch vents', [0.93, 0.80, -1.10], [0.6, 0.8, 0], 'Three vertical gills relieve wheel-arch pressure.'),
      hs('taglio', 'Taglio Laterale · flank scallop', [0.86, 0.40, -0.60], [1, 0, 0], 'The cut-away behind the front wheel guides air to the side intake.'),
      hs('cintura', 'Linea di Cintura · beltline crease', [0.97, 0.58, 0.10], [1, 0, 0], 'One crease at y 0.58 wraps the car from nose to tail.'),
      hs('archi', 'Archi rampanti · flying buttresses, gallerie', [0.62, 1.00, 1.05], [0.3, 1, 0], 'Tunnels under the buttresses ram-feed the V12 airbox.'),
      hs('fondo', 'Fondo · diffuser, 5 channels', [0, 0.26, 2.30], [0, -0.4, 1], 'Flat floor, front vortex generators and a five-channel carbon diffuser.'),
      hs('abitacolo', 'Abitacolo · the cockpit', [-0.35, 0.95, -0.10], [-0.6, 0.8, 0], 'Seats fixed to the carbon tub; pedal box and wheel adjust.'),
    ];

    group.traverse(o => { if (o.isMesh) o.frustumCulled = true; });
    let tris = 0, verts = 0, meshes = 0;
    group.traverse(o => { if (o.isMesh) { meshes++; tris += o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3; verts += o.geometry.attributes.position.count; } });
    const buildMs = +(performance.now() - tAll).toFixed(1);
    const stats = { triangles: Math.round(tris), vertices: verts, meshes, buildMs, parts: { ...T_BUILD }, stations: shell.NI, sectionPts: shell.NJ, sectionsCached: secCache.size };
    secCache = new Map();

    return {
      group, parts, materials, contactShadow, anchors, hotspots, hotspotsAll, headlightSpots,
      setPaint, setLights, setDoors, setWing, setFrontFlaps, update,
      wakeLights, crankLights, selfTest, attachHeadlightSpots, setLivery, get livery() { return liveryOn; },
      get paintId() { return paintSpec.id; }, get doors() { return doorState.pos; },
      get lights() { return { ...lightState }; }, get wing() { return { deploy: ws.d, angleDeg: ws.a * sstep(0.30, 0.62, ws.d), lift: wingLift.position.y }; }, get frontFlaps() { return flap.x; },
      stats,
      dispose() {
        const seen = new Set();
        const kill = (o) => { if (o && !seen.has(o)) { seen.add(o); try { o.dispose(); } catch (e) { } } };
        group.traverse(o => { if (o.isMesh || o.isPoints) { kill(o.geometry); if (o.material && o.material.map) kill(o.material.map); kill(o.material); } });
        if (livery) { kill(livery.tex); kill(livery.mat); for (const m of livery.meshes) kill(m.geometry); }
        kill(contactShadow.geometry); kill(contactShadow.material.map); kill(contactShadow.material);
        for (const k in materials) { const m = materials[k]; if (!m) continue; for (const t of ['map', 'normalMap', 'anisotropyMap']) kill(m[t]); kill(m); }
        kill(flakeTex); for (const s of spots) { try { s.dispose(); } catch (e) { } }
      },
      debug: { DT, topLine, planHW, crestX, crestY, fx, fy, bodyPoint, bodyEval, getSection: (z) => getSection(z), secAt, featuresAt, VGRID, canopyH, railX, railY, stations, lightState, ls, LU, LV, ws, flap, wingLift, wingPivot, vanes, lampFrame: () => LF },
    };
  }

  return { createBody, DESIGN_TABLES, _dev: { getSection, secAt, bodyPoint, bodyEval, featuresAt, fx, fy, VGRID, stations, canopyPoint, canopyH, glyphShapes, glyphRun, FENDER_BADGE, lampHW } };
})();