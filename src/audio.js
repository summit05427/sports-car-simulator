import { SPEC } from './spec.js';

// ════════════════════════════════ audio.js (FAudio) ════════════════════════════════
// FAudio — procedural WebAudio sound design for the naturally-aspirated 65° V12 hybrid.
//
// Engine voice: an AudioWorklet (inline Blob URL) that runs a crank-angle clock and synthesises every
// gas-dynamic event of the 12-cylinder cycle sample-accurately:
//   · exhaust blowdown at EVO (≈128° ATDC-firing) → per-bank primaries (digital waveguides, gas-temperature
//     dependent speed of sound) → merged tailpipe waveguide → bypass-valve silencer (main thread)
//   · intake back-flow pulse at IVC + turbulent induction howl → variable-length intake runners (waveguide)
//     + airbox Helmholtz resonance
//   · valvetrain seating ticks, DI injector ticks, cam-drive gear whine, starter ring-gear mesh
//   · overrun pops/crackles, ignition-cut upshift "crack", fuel-cut limiter stutter
// Pulses are smooth analytic kernels evaluated at the exact (fractional-sample) event time, so the
// output is effectively band-limited up to the 9,600 rpm limiter (firing frequency 960 Hz).
// Firing order and all engine numbers come from SPEC.engine. Everything is procedural — no samples.
//
// Around it (main thread): DCT gear whine, front e-axle motor whine, 4 independent tyre-squeal voices,
// tyre roll / kerb / gravel, wind, cockpit vs exterior listener, procedural convolution reverb
// (studio / track / tunnel), glue compressor + brick-wall limiter + soft clip.
export const FAudio = (() => {
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const fin = (x, d = 0) => (typeof x === 'number' && isFinite(x) ? x : d);
  const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const spec = () => (typeof SPEC !== 'undefined' && SPEC) || {};
  const eng = () => spec().engine || {};

  function parseFiringOrder() {
    const s = eng().firingOrder;
    const fo = typeof s === 'string' ? s.split(/[^0-9]+/).map(Number).filter((n) => n >= 1 && n <= 12) : [];
    return fo.length === 12 && new Set(fo).size === 12 ? fo : [1, 7, 5, 11, 3, 9, 6, 12, 2, 8, 4, 10];
  }
  function mulberry(seed) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  // ════════════════════════════ AudioWorklet source (stringified; runs in AudioWorkletGlobalScope) ════════════════════════════
  function fv12Worklet() {
    const EXH = 0, INT = 1, TICK = 2, POP = 3, CLACK = 4;
    const MAXP = 384, DL = 8192, DM = DL - 1;
    const D2R = Math.PI / 180, TWO_PI = Math.PI * 2;
    const clampw = (x, a, b) => (x < a ? a : x > b ? b : x);
    function bpc(f, Q, fs, o) { // RBJ band-pass, 0 dB peak; o = [b0, b2, a1, a2]
      const w = TWO_PI * Math.min(f, fs * 0.45) / fs, al = Math.sin(w) / (2 * Q), a0 = 1 + al;
      o[0] = al / a0; o[1] = -al / a0; o[2] = -2 * Math.cos(w) / a0; o[3] = (1 - al) / a0; return o;
    }
    class FV12 extends AudioWorkletProcessor {
      static get parameterDescriptors() {
        return [
          { name: 'rpm', defaultValue: 0, minValue: 0, maxValue: 14000, automationRate: 'a-rate' },
          { name: 'load', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
          { name: 'combustion', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
          { name: 'starter', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
          { name: 'cut', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
          { name: 'limiter', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
          { name: 'pops', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
          { name: 'crack', defaultValue: 0, minValue: 0, maxValue: 1e9, automationRate: 'k-rate' },
          { name: 'clack', defaultValue: 0, minValue: 0, maxValue: 1e9, automationRate: 'k-rate' },
          { name: 'doppler', defaultValue: 1, minValue: 0.5, maxValue: 2, automationRate: 'k-rate' },
        ];
      }
      constructor(options) {
        super();
        const o = (options && options.processorOptions) || {};
        const fs = (this.fs = sampleRate);
        this.rs = ((o.seed >>> 0) || 0x2545f491) | 0; // event RNG
        this.ns = (this.rs ^ 0x5bd1e995) | 1;        // audio-noise RNG
        this.jitter = o.noJitter ? 0 : 1;
        this.noise = o.noNoise ? 0 : 1;
        const M = (this.mix = Object.assign({ flow: 42, disp: 42, sharp: 0.22, rasp: 0.42, intake: 70, intakeSharp: 0.3, howl: 0.10, tick: 0.9, gear: 0.0022, block: 0.02, pop: 0.7, out0: 1.4, out1: 1.2, out2: 2.4, out3: 0.55,
          LA: 0.80, LB: 0.805, LT: 2.35, RA: -0.42, RT: -0.30 }, o.mix || {}));
        this.M = M;
        const FO = Array.isArray(o.firingOrder) && o.firingOrder.length === 12 ? o.firingOrder : [1, 7, 5, 11, 3, 9, 6, 12, 2, 8, 4, 10];
        // per-cylinder manufacturing/flow trims (fixed) — the source of the half-order "texture"
        this.aTrim = new Float32Array(13); this.wTrim = new Float32Array(13); this.tOff = new Float32Array(13);
        for (let c = 1; c <= 12; c++) { this.aTrim[c] = 1 + 0.05 * this.gauss(); this.wTrim[c] = 1 + 0.05 * this.gauss(); this.tOff[c] = 0.35 * this.gauss(); }
        // ── crank-angle event table over one 720° cycle (4-stroke); cylinder in firing slot k fires at 60·k ──
        const ev = [];
        for (let k = 0; k < 12; k++) {
          const cyl = FO[k], bank = cyl <= 6 ? 0 : 1, base = 60 * k + this.tOff[cyl];
          ev.push([base + 128, EXH, cyl, bank, 1]);    // exhaust valve opens: blowdown pulse
          ev.push([base + 600, INT, cyl, bank, 1]);    // intake valve closes: back-flow pulse + induction noise
          ev.push([base + 376, TICK, cyl, bank, 1]);   // exhaust valves seat
          ev.push([base + 604, TICK, cyl, bank, 0.7]); // intake valves seat
          ev.push([base + 420, TICK, cyl, bank, 0.22]); // direct-injector tick
        }
        for (const e of ev) e[0] = ((e[0] % 720) + 720) % 720;
        ev.sort((a, b) => a[0] - b[0]);
        this.NE = ev.length;
        this.evA = new Float64Array(ev.map((e) => e[0])); this.evK = new Uint8Array(ev.map((e) => e[1]));
        this.evC = new Uint8Array(ev.map((e) => e[2])); this.evB = new Uint8Array(ev.map((e) => e[3])); this.evG = new Float32Array(ev.map((e) => e[4]));
        this.ptr = 0; this.base = 0; this.theta = 0; this.nextA = this.evA[0];
        // ── pulse pool (structure of arrays) ──
        this.n = 0;
        const F = () => new Float64Array(MAXP);
        this.pk = new Uint8Array(MAXP); this.pb = new Uint8Array(MAXP);
        this.pu = F(); this.pdu = F(); this.pe = F(); this.pme = F(); this.pv = F(); this.pdv = F(); this.pev = F(); this.pmv = F();
        this.pA = F(); this.pB = F(); this.pN = F(); this.pph = F(); this.pdph = F(); this.pth = F(); this.pmth = F(); this.pch = F();
        this.fields = [this.pk, this.pb, this.pu, this.pdu, this.pe, this.pme, this.pv, this.pdv, this.pev, this.pmv, this.pA, this.pB, this.pN, this.pph, this.pdph, this.pth, this.pmth, this.pch];
        // ── waveguides: bank A/B primaries+collectors, merged tail pipe, intake runner ──
        // Equal-length 6-into-1 primaries (LA ≈ LB): with the banks firing alternately, any bank-to-bank transfer
        // difference leaves the order-3 family (3, 9, 15 …) un-cancelled. At 0.78 / 0.91 m it sat within 0–10 dB of
        // order 6 and the note was heard an octave low (V6-like); at 0.800 / 0.805 m it is ≈ −25 dB (texture only).
        this.dA = new Float32Array(DL); this.dB = new Float32Array(DL); this.dT = new Float32Array(DL); this.dI = new Float32Array(DL);
        this.w = 0;
        this.LA = M.LA; this.LB = M.LB; this.LT = M.LT;
        this.Li = 0.41; this.heat = 0.25; this.wA = 0; this.wB = 0; this.wAmp = 0;
        this.lpA = 0; this.lpB = 0; this.lpT = 0; this.lpI = 0;
        this.kLA = 1 - Math.exp(-TWO_PI * 5200 / fs); this.kLT = 1 - Math.exp(-TWO_PI * 3800 / fs); this.kLI = 1 - Math.exp(-TWO_PI * 6500 / fs);
        // ── filters ──
        this.kHP = Math.exp(-TWO_PI * 900 / fs); this.hA = 0; this.hB = 0; this.hxA = 0; this.hxB = 0;   // rasp noise band: HP 900 Hz …
        this.kR = 1 - Math.exp(-TWO_PI * 5200 / fs); this.rA1 = this.rA2 = this.rB1 = this.rB2 = 0;       // … + 2-pole LP 5.2 kHz
        this.kHPp = Math.exp(-TWO_PI * 140 / fs); this.hP = 0; this.hxP = 0;                        // pop noise high-pass
        this.cI = bpc(2000, 1.1, fs, [0, 0, 0, 0]); this.sI = [0, 0, 0, 0];                          // induction howl
        this.cH = bpc(92, 2.2, fs, [0, 0, 0, 0]); this.sH = [0, 0, 0, 0];                            // airbox Helmholtz
        this.cT1 = bpc(5300, 6, fs, [0, 0, 0, 0]); this.sT1 = [0, 0, 0, 0];                          // valvetrain ring modes
        this.cT2 = bpc(8100, 8, fs, [0, 0, 0, 0]); this.sT2 = [0, 0, 0, 0];
        this.cT3 = bpc(2900, 3, fs, [0, 0, 0, 0]); this.sT3 = [0, 0, 0, 0];
        this.cBk = bpc(1350, 1.6, fs, [0, 0, 0, 0]); this.sBk = [0, 0, 0, 0];                        // block radiation
        this.cSt = bpc(2600, 1.4, fs, [0, 0, 0, 0]); this.sSt = [0, 0, 0, 0];                        // starter brushes
        this.cCl = bpc(1700, 1.2, fs, [0, 0, 0, 0]); this.sCl = [0, 0, 0, 0];                        // relay / solenoid clack
        this.dcR = 1 - TWO_PI * 18 / fs; this.dc = new Float64Array(8);
        // ── misc state ──
        this.lastCrack = 0; this.lastClack = 0; this.limCut = false; this.limT = 0; this.cutLatch = 0;
        this.quiet = 0; this.sat = o.noSat ? 0 : 1;
        this.port.onmessage = (e) => { const d = e.data || {}; if (d.type === 'reset') this.reset(); };
      }
      rnd() { let s = this.rs; s ^= s << 13; s ^= s >>> 17; s ^= s << 5; this.rs = s; return (s >>> 0) / 4294967296; }
      gauss() { return (this.rnd() + this.rnd() + this.rnd() + this.rnd() - 2) * 1.7320508; }
      reset() {
        this.n = 0; this.dA.fill(0); this.dB.fill(0); this.dT.fill(0); this.dI.fill(0);
        this.lpA = this.lpB = this.lpT = this.lpI = 0; this.hA = this.hB = this.hxA = this.hxB = this.hP = this.hxP = 0; this.rA1 = this.rA2 = this.rB1 = this.rB2 = 0;
        for (const s of [this.sI, this.sH, this.sT1, this.sT2, this.sT3, this.sBk, this.sSt, this.sCl]) s.fill(0);
        this.dc.fill(0);
      }
      alloc() { if (this.n >= MAXP) return -1; return this.n++; }
      kill(j) { const L = --this.n; if (j !== L) for (const f of this.fields) f[j] = f[L]; }
      // gas pulse (exhaust blowdown / intake back-flow). off = samples elapsed since onset at the current sample
      // A/Wsamp: blowdown (time-scaled); B/tauS: EVO shock front; N: turbulent rasp; C/Wd: piston displacement (crank-scaled)
      spawnGas(kind, bank, off, A, Wsamp, B, tauS, N, C, Wd) {
        const j = this.alloc(); if (j < 0) return;
        const du = 1 / Math.max(2, Wsamp), dv = 1 / Math.max(0.6, tauS * this.fs);
        this.pk[j] = kind; this.pb[j] = bank;
        this.pu[j] = off * du; this.pdu[j] = du; this.pe[j] = Math.exp(-3 * off * du); this.pme[j] = Math.exp(-3 * du);
        this.pv[j] = off * dv; this.pdv[j] = dv; this.pev[j] = Math.exp(-off * dv); this.pmv[j] = Math.exp(-dv);
        this.pA[j] = A; this.pB[j] = B; this.pN[j] = N;
        if (C > 0 && Wd > 2) { const dw = 1 / Wd; this.pph[j] = off * dw; this.pdph[j] = dw; this.pth[j] = Math.exp(-3 * off * dw); this.pmth[j] = Math.exp(-3 * dw); this.pch[j] = C; }
        else { this.pph[j] = 99; this.pch[j] = 0; }
      }
      spawnTick(off, T, tauS, ch) {
        const j = this.alloc(); if (j < 0) return;
        const dv = 1 / (tauS * this.fs);
        this.pk[j] = TICK; this.pv[j] = off * dv; this.pdv[j] = dv; this.pev[j] = Math.exp(-off * dv); this.pmv[j] = Math.exp(-dv);
        this.pA[j] = T; this.pch[j] = ch;
      }
      // pop/crack/clack: delay in samples (≥0); P amplitude; tauN noise decay (s); fTh thump Hz; tauTh s; thAmp relative
      spawnPop(kind, bank, delay, P, tauN, fTh, tauTh, thAmp) {
        const j = this.alloc(); if (j < 0) return;
        const fs = this.fs;
        this.pk[j] = kind; this.pb[j] = bank; this.pu[j] = -Math.max(0, Math.round(delay));
        this.pev[j] = 1; this.pmv[j] = Math.exp(-1 / (tauN * fs));
        this.pe[j] = 1; this.pme[j] = Math.exp(-1 / (0.00012 * fs)); // attack
        this.pph[j] = 0; this.pdph[j] = TWO_PI * fTh / fs; this.pth[j] = 1; this.pmth[j] = Math.exp(-1 / (tauTh * fs));
        this.pA[j] = P; this.pB[j] = P * thAmp;
      }
      spawnCrack() { // ignition-cut upshift: late-burning charge detonates in the hot primaries
        const fs = this.fs, b = this.rnd() < 0.5 ? 0 : 1;
        this.spawnPop(POP, b, 0, 1.8, 0.0014 + 0.0008 * this.rnd(), 85 + 25 * this.rnd(), 0.012, 0.35);
        this.spawnPop(POP, 1 - b, (0.007 + 0.006 * this.rnd()) * fs, 1.0, 0.0011, 105 + 25 * this.rnd(), 0.009, 0.3);
        const k = 3 + ((this.rnd() * 4) | 0);
        for (let i = 0; i < k; i++) this.spawnPop(POP, (this.rnd() * 2) | 0, (0.012 + 0.05 * this.rnd()) * fs, 0.08 + 0.18 * this.rnd() ** 2, 0.0006 + 0.0012 * this.rnd(), 140, 0.006, 0.3);
      }
      fireEvent(idx, off, rpm, load, comb, cut, pops) {
        const kind = this.evK[idx], cyl = this.evC[idx], bank = this.evB[idx], fs = this.fs, M = this.M;
        const rpmN = rpm / 9600, jit = this.jitter;
        const firedP = comb >= 0.999 ? 1 : comb;
        if (kind === EXH) {
          const fuelCut = load < 0.02 && rpm > 1300; // DFCO: deceleration fuel cut-off on overrun
          const limSkip = this.limCut && this.rnd() < 0.8; // soft cut: cylinder-selective fuel cut, not all 12 at once
          const fired = !limSkip && !fuelCut && this.rnd() < firedP;
          const retard = fired && cut;
          const lo = load;
          // cycle-to-cycle combustion variability (COV of IMEP): high at idle / light load
          const cov = (0.022 + 0.07 * (1 - lo) * (1 - Math.min(1, rpmN * 1.8))) * jit;
          const aT = this.aTrim[cyl];
          let A, B, tauS, Wt, N, C;
          const wT = this.wTrim[cyl], Wdisp = (125 * wT / (6 * Math.max(60, rpm))) * fs;
          if (fired) {
            const rS = Math.pow(Math.min(1.05, rpmN), 1.2);
            // blowdown: cylinder pressure at EVO ∝ load; its duration is gas-dynamic (≈ constant in time)
            A = aT * (0.3 + 0.7 * lo) * (1 + cov * this.gauss() + 0.035 * this.wAmp) * (retard ? 0.42 : 1);
            Wt = (0.00085 + 0.0007 * (1 - lo)) * wT;
            B = aT * (0.08 + 0.92 * Math.pow(lo, 1.25)) * (0.35 + 0.65 * rS) * (1 + 1.5 * cov * this.gauss()) * (retard ? 0.7 : 1);
            tauS = 0.866 * (0.00011 - 0.00006 * lo) * (retard ? 0.8 : 1) * (1 + 0.15 * jit * this.gauss());
            N = (0.03 + 0.97 * Math.pow(lo, 1.5)) * (0.12 + 0.88 * rS) * (retard ? 1.3 : 1) * (1 + 0.3 * jit * this.gauss());
            C = aT * (0.3 + 0.7 * lo) * Math.min(1.05, rpmN) * M.disp / M.flow;
          } else { // motoring (fuel cut / cranking): the cylinder just pumps air
            A = 0.13 * aT; Wt = 0.0016 * wT; B = 0.035 * (0.4 + 0.6 * Math.min(1, rpmN)); tauS = 0.00016; N = 0.045 * Math.min(1, rpmN); C = 0.25 * Math.min(1.05, rpmN) * M.disp / M.flow;
          }
          Wt = Math.min(Wt, Wdisp * 0.8 / fs);
          this.spawnGas(EXH, bank, off, A, Wt * fs, B, Math.max(2.6 / fs, tauS), N, C, Wdisp);
          // exhaust after-fire
          if (retard && this.rnd() < 0.5) this.spawnPop(POP, bank, (0.001 + 0.004 * this.rnd()) * fs, 0.12 + 0.45 * this.rnd() ** 2, 0.0005 + 0.0012 * this.rnd(), 95 + 60 * this.rnd(), 0.006, 0.2);
          else if (!fired && pops > 0.001 && comb > 0.5 && !this.limCut && this.rnd() < pops * 0.014) {
            const r = this.rnd(), big = r * r * r * r; // heavy-tailed: mostly crackle, the odd bang
            this.spawnPop(POP, bank, (0.0015 + 0.006 * this.rnd()) * fs, 0.06 + 0.94 * big, 0.0004 + 0.0016 * this.rnd() + 0.004 * big, 70 + 60 * this.rnd(), 0.005 + 0.012 * big, 0.08 + 0.5 * big);
          } else if (this.limCut && comb > 0.5 && this.rnd() < 0.05) this.spawnPop(POP, bank, 0.003 * fs, 0.15 * this.rnd(), 0.001, 110, 0.01, 0.5);
        } else if (kind === INT) {
          if (rpm < 30) return;
          const lo = load;
          const A = this.aTrim[cyl] * (0.16 + 0.84 * lo) * (1 + 0.04 * jit * this.gauss());
          const B = (0.05 + 0.3 * lo) * (0.4 + 0.6 * Math.min(1, rpmN));
          const N = (0.04 + 0.96 * lo) * rpmN * rpmN * (1 + 0.3 * jit * this.gauss());
          const Wsamp = (150 / (6 * Math.max(60, rpm))) * fs;
          this.spawnGas(INT, bank, off, A, Wsamp, B, 0.00028, N, 0, 0);
        } else { // valvetrain / injector ticks
          if (rpm < 30) return;
          const T = this.evG[idx] * 0.028 * (0.55 + 0.45 * Math.min(1, rpmN * 1.3)) * (1 + 0.35 * jit * this.gauss());
          this.spawnTick(off, T, 0.00011 + 0.00008 * this.rnd(), 0);
        }
      }
      process(inputs, outputs, P) {
        const out = outputs[0];
        if (!out || !out[0]) return true;
        const o0 = out[0], o1 = out[1] || out[0], o2 = out[2] || out[0], o3 = out[3] || out[0], N = o0.length, fs = this.fs, M = this.M;
        const rpmA = P.rpm, rpmK = rpmA.length === 1, rpm0 = rpmA[0];
        const load = clampw(P.load[0], 0, 1), comb = P.combustion[0], starter = P.starter[0], cut = P.cut[0] > 0.5;
        const pops = P.pops[0], dop = P.doppler[0] || 1;
        const crack = P.crack[0], clack = P.clack[0];
        if (crack !== this.lastCrack) { if (crack > this.lastCrack) this.spawnCrack(); this.lastCrack = crack; }
        if (clack !== this.lastClack) {
          const big = clack - Math.floor(clack) > 0.25; // fractional part encodes "heavy" clack
          if (clack > this.lastClack) this.spawnPop(CLACK, 0, 0, big ? 0.9 : 0.35, big ? 0.004 : 0.0016, big ? 55 : 190, big ? 0.05 : 0.008, big ? 1.2 : 0.4);
          this.lastClack = clack;
        }
        // quiet-skip when the engine is off and everything has decayed
        if (rpm0 < 1 && starter < 0.001 && this.n === 0) {
          if (++this.quiet > 400) { o0.fill(0); if (o1 !== o0) o1.fill(0); if (o2 !== o0) o2.fill(0); if (o3 !== o0) o3.fill(0); return true; }
        } else this.quiet = 0;
        // ── limiter: fuel-cut stutter (≈20 Hz "brap") ──
        const bdt = N / fs;
        if (P.limiter[0] > 0.5) {
          this.limT -= bdt;
          if (this.limT <= 0) { this.limCut = !this.limCut; this.limT = this.limCut ? 0.016 + 0.012 * this.rnd() : 0.026 + 0.022 * this.rnd(); }
        } else { this.limCut = false; this.limT = 0; }
        // ── thermal state → speed of sound in the exhaust (EGT ≈ 350 °C idle … 900 °C at WOT) ──
        const rpmNb = Math.min(1.1, rpm0 / 9600);
        const ht = comb > 0.5 ? 0.12 + 0.88 * load * Math.pow(rpmNb, 0.7) : 0.05;
        this.heat += (ht - this.heat) * Math.min(1, bdt / 1.8);
        const cEx = 20.05 * Math.sqrt(630 + 540 * this.heat);
        // slow Ornstein–Uhlenbeck wander: gas-temperature turbulence in each pipe, combustion drift
        const sq = Math.sqrt(bdt) * this.jitter;
        this.wA += -this.wA * bdt / 0.35 + 0.9 * sq * this.gauss(); this.wB += -this.wB * bdt / 0.35 + 0.9 * sq * this.gauss();
        this.wAmp += -this.wAmp * bdt / 0.25 + 1.2 * sq * this.gauss();
        const DA = clampw(2 * this.LA / cEx * fs / dop * (1 + 0.006 * this.wA), 2, DL - 4), DB = clampw(2 * this.LB / cEx * fs / dop * (1 + 0.006 * this.wB), 2, DL - 4), DT = clampw(2 * this.LT / cEx * fs / dop * (1 + 0.004 * (this.wA - this.wB)), 2, DL - 4);
        // variable-length intake runners: long below 6,800 rpm, short above 7,800 rpm
        const LiT = 0.41 - 0.11 * Math.min(1, Math.max(0, (rpm0 - 6800) / 1000));
        this.Li += (LiT - this.Li) * Math.min(1, bdt / 0.12);
        const DI = clampw(2 * this.Li / 352 * fs / dop, 2, DL - 4);
        bpc(900 + 0.23 * rpm0, 1.1, fs, this.cI);
        // ── per-sample synthesis ──
        const pk = this.pk, pb = this.pb, pu = this.pu, pdu = this.pdu, pe = this.pe, pme = this.pme, pv = this.pv, pdv = this.pdv, pev = this.pev, pmv = this.pmv;
        const pA = this.pA, pB = this.pB, pN = this.pN, pph = this.pph, pdph = this.pdph, pth = this.pth, pmth = this.pmth, pch = this.pch;
        const dA = this.dA, dB = this.dB, dT = this.dT, dI = this.dI;
        const cI = this.cI, sI = this.sI, cH = this.cH, sH = this.sH, cT1 = this.cT1, sT1 = this.sT1, cT2 = this.cT2, sT2 = this.sT2, cT3 = this.cT3, sT3 = this.sT3;
        const cBk = this.cBk, sBk = this.sBk, cSt = this.cSt, sSt = this.sSt, cCl = this.cCl, sCl = this.sCl, dc = this.dc, dcR = this.dcR;
        const kHP = this.kHP, kHPp = this.kHPp, kLA = this.kLA, kLT = this.kLT, kLI = this.kLI, nz = this.noise, jit = this.jitter;
        const RA = M.RA, RT = M.RT, RI = -0.68, sat = this.sat;
        let theta = this.theta, nextA = this.nextA, base = this.base, ptr = this.ptr, w = this.w, ns = this.ns;
        let lpA = this.lpA, lpB = this.lpB, lpT = this.lpT, lpI = this.lpI, hA = this.hA, hB = this.hB, hxA = this.hxA, hxB = this.hxB, hP = this.hP, hxP = this.hxP;
        let rA1 = this.rA1, rA2 = this.rA2, rB1 = this.rB1, rB2 = this.rB2; const kR = this.kR;
        const evA = this.evA, NE = this.NE;
        let peakChk = 0;
        for (let i = 0; i < N; i++) {
          const rpm = rpmK ? rpm0 : rpmA[i];
          let rpmE = rpm * dop;
          if (starter > 0.001) rpmE *= 1 + 0.22 * starter * Math.sin(6 * theta * D2R); // compression strokes load the starter
          const dT_ = rpmE * 6 / fs; // crank degrees per sample
          if (dT_ > 0) {
            const thN = theta + dT_;
            let guard = 0;
            while (thN >= nextA && guard++ < 64) {
              let fr = (nextA - theta) / dT_; fr = fr < 0 ? 0 : fr > 1 ? 1 : fr;
              this.fireEvent(ptr, 1 - fr, rpm, load, comb, cut, pops);
              ptr++; if (ptr >= NE) { ptr = 0; base += 720; }
              nextA = base + evA[ptr] + (jit ? 0.12 * this.gauss() : 0);
            }
            theta = thN;
            if (theta >= 720) { theta -= 720; base -= 720; nextA -= 720; }
          }
          // noise sources (xorshift32)
          ns ^= ns << 13; ns ^= ns >>> 17; ns ^= ns << 5; const w1 = ns * 4.656612873e-10 * nz;
          ns ^= ns << 13; ns ^= ns >>> 17; ns ^= ns << 5; const w2 = ns * 4.656612873e-10 * nz;
          ns ^= ns << 13; ns ^= ns >>> 17; ns ^= ns << 5; const w3 = ns * 4.656612873e-10 * nz;
          ns ^= ns << 13; ns ^= ns >>> 17; ns ^= ns << 5; const w4 = ns * 4.656612873e-10 * nz;
          // ── evaluate live pulses ──
          let exA = 0, exB = 0, shA = 0, shB = 0, nA = 0, nB = 0, inF = 0, inS = 0, nI = 0, tk = 0, pNs = 0, pTs = 0, injA = 0, injB = 0, cN = 0, cT = 0;
          for (let j = 0; j < this.n; j++) {
            const kind = pk[j];
            if (kind <= INT) {
              const u = pu[j], e = pe[j], du = pdu[j];
              let fl = pA[j] * (2 * u - 3 * u * u) * e * du;
              let alive = u < 6.5;
              const wv = pph[j];
              if (wv < 6.5) { const ew = pth[j], dw = pdph[j]; fl += pch[j] * (2 * wv - 3 * wv * wv) * ew * dw; pph[j] = wv + dw; pth[j] = ew * pmth[j]; alive = true; }
              const v = pv[j];
              let sh = 0;
              if (v < 24) { const ev = pev[j], v2 = v * v; sh = pB[j] * 0.36 * (4 * v2 * v - v2 * v2) * ev; pv[j] = v + pdv[j]; pev[j] = ev * pmv[j]; }
              const ne = pN[j] * 6 * u * e;
              if (kind === EXH) { if (pb[j] === 0) { exA += fl; shA += sh; nA += ne; } else { exB += fl; shB += sh; nB += ne; } }
              else { inF -= fl; inS += sh; nI += ne; }
              const un = u + du; pu[j] = un; pe[j] = e * pme[j];
              if (!alive && v >= 24) { this.kill(j); j--; }
            } else if (kind === TICK) {
              const ev = pev[j]; tk += pA[j] * ev; pev[j] = ev * pmv[j];
              const v = pv[j] + pdv[j]; pv[j] = v; if (v > 12) { this.kill(j); j--; }
            } else {
              const c = pu[j];
              if (c < 0) { pu[j] = c + 1; continue; }
              pu[j] = c + 1;
              const ev = pev[j], ea = pe[j];
              const env = pA[j] * ev * (1 - ea);
              pev[j] = ev * pmv[j]; pe[j] = ea * pme[j];
              const th = pB[j] * Math.sin(pph[j]) * pth[j];
              pph[j] += pdph[j]; pdph[j] *= 0.99997; pth[j] *= pmth[j];
              if (kind === POP) { const inj = env * w4 * 1.6 + th; if (pb[j] === 0) injA += inj; else injB += inj; pNs += env; pTs += th; }
              else { cN += env; cT += th; }
              if (ev < 2e-4 && pth[j] < 2e-4) { this.kill(j); j--; }
            }
          }
          // ── exhaust: per-bank excitation → primaries/collector waveguides ──
          hA = kHP * (hA + w1 - hxA); hxA = w1; rA1 += kR * (hA - rA1); rA2 += kR * (rA1 - rA2);
          hB = kHP * (hB + w2 - hxB); hxB = w2; rB1 += kR * (hB - rB1); rB2 += kR * (rB1 - rB2);
          let xA = exA * M.flow + shA * M.sharp + rA2 * nA * M.rasp + injA * M.pop * 0.5;
          let xB = exB * M.flow + shB * M.sharp + rB2 * nB * M.rasp + injB * M.pop * 0.5;
          if (sat) { xA = xA - 0.16 * xA * Math.abs(xA) * (xA > 0 ? 1 : 0.5); xB = xB - 0.16 * xB * Math.abs(xB) * (xB > 0 ? 1 : 0.5); }
          let rp = w - DA, i0 = Math.floor(rp), f = rp - i0;
          let r = dA[i0 & DM]; r += (dA[(i0 + 1) & DM] - r) * f;
          lpA += kLA * (r - lpA); const yA = xA + RA * lpA; dA[w & DM] = yA;
          rp = w - DB; i0 = Math.floor(rp); f = rp - i0;
          r = dB[i0 & DM]; r += (dB[(i0 + 1) & DM] - r) * f;
          lpB += kLA * (r - lpB); const yB = xB + RA * lpB; dB[w & DM] = yB;
          const xm = yA + yB;
          rp = w - DT; i0 = Math.floor(rp); f = rp - i0;
          r = dT[i0 & DM]; r += (dT[(i0 + 1) & DM] - r) * f;
          lpT += kLT * (r - lpT); const yT = xm + RT * lpT; dT[w & DM] = yT;
          // ── intake: back-flow pulses + induction howl → runner waveguide + airbox Helmholtz ──
          let x = w3; let y = cI[0] * x + cI[1] * sI[1] - cI[2] * sI[2] - cI[3] * sI[3]; sI[1] = sI[0]; sI[0] = x; sI[3] = sI[2]; sI[2] = y;
          const xi = inF * M.intake + inS * M.intakeSharp + y * nI * M.howl;
          rp = w - DI; i0 = Math.floor(rp); f = rp - i0;
          r = dI[i0 & DM]; r += (dI[(i0 + 1) & DM] - r) * f;
          lpI += kLI * (r - lpI); const yI = xi + RI * lpI; dI[w & DM] = yI;
          x = xi; y = cH[0] * x + cH[1] * sH[1] - cH[2] * sH[2] - cH[3] * sH[3]; sH[1] = sH[0]; sH[0] = x; sH[3] = sH[2]; sH[2] = y;
          const intake = yI + 2.2 * y;
          // ── mechanical: valvetrain ring, cam-drive whine, block radiation, starter, relays ──
          x = w4 * tk;
          let t1 = cT1[0] * x + cT1[1] * sT1[1] - cT1[2] * sT1[2] - cT1[3] * sT1[3]; sT1[1] = sT1[0]; sT1[0] = x; sT1[3] = sT1[2]; sT1[2] = t1;
          let t2 = cT2[0] * x + cT2[1] * sT2[1] - cT2[2] * sT2[2] - cT2[3] * sT2[3]; sT2[1] = sT2[0]; sT2[0] = x; sT2[3] = sT2[2]; sT2[2] = t2;
          let t3 = cT3[0] * x + cT3[1] * sT3[1] - cT3[2] * sT3[2] - cT3[3] * sT3[3]; sT3[1] = sT3[0]; sT3[0] = x; sT3[3] = sT3[2]; sT3[2] = t3;
          const thr = theta * D2R;
          const rN = rpm / 9600;
          let mech = (t1 + 0.7 * t2 + 0.5 * t3) * M.tick;
          if (rpm > 30) mech += M.gear * rN * (0.4 + 0.6 * load) * (Math.sin(26 * thr) + 0.35 * Math.sin(52 * thr + 0.7));
          x = w1 * (nA + nB); y = cBk[0] * x + cBk[1] * sBk[1] - cBk[2] * sBk[2] - cBk[3] * sBk[3]; sBk[1] = sBk[0]; sBk[0] = x; sBk[3] = sBk[2]; sBk[2] = y;
          mech += y * M.block;
          if (starter > 0.001) { // 132-tooth ring gear mesh + commutator + brushes
            const ph = 132 * thr;
            mech += starter * (0.026 * Math.sin(ph) + 0.012 * Math.sin(2 * ph + 0.4) + 0.006 * Math.sin(3 * ph + 1.1) + 0.007 * Math.sin(ph * 0.5 * 11 / 12));
            x = w2 * starter; y = cSt[0] * x + cSt[1] * sSt[1] - cSt[2] * sSt[2] - cSt[3] * sSt[3]; sSt[1] = sSt[0]; sSt[0] = x; sSt[3] = sSt[2]; sSt[2] = y;
            mech += y * 0.035 * (0.6 + 0.4 * Math.sin(6 * thr));
          }
          x = w3 * cN; y = cCl[0] * x + cCl[1] * sCl[1] - cCl[2] * sCl[2] - cCl[3] * sCl[3]; sCl[1] = sCl[0]; sCl[0] = x; sCl[3] = sCl[2]; sCl[2] = y;
          mech += y * 1.6 + cT * 0.5;
          // ── pops (direct radiation from the tailpipes) ──
          hP = kHPp * (hP + w4 * pNs - hxP); hxP = w4 * pNs;
          const pop = hP * 1.5 + pTs * 0.7;
          // ── outputs with DC blockers ──
          let s0 = yT * M.out0, s1 = intake * M.out1, s2 = mech * M.out2, s3 = pop * M.out3 * M.pop;
          let d;
          d = s0 - dc[0] + dcR * dc[1]; dc[0] = s0; dc[1] = d; o0[i] = d;
          d = s1 - dc[2] + dcR * dc[3]; dc[2] = s1; dc[3] = d; o1[i] = d;
          d = s2 - dc[4] + dcR * dc[5]; dc[4] = s2; dc[5] = d; o2[i] = d;
          d = s3 - dc[6] + dcR * dc[7]; dc[6] = s3; dc[7] = d; o3[i] = d;
          peakChk += Math.abs(o0[i]) + Math.abs(o1[i]);
          w++;
        }
        this.theta = theta; this.nextA = nextA; this.base = base; this.ptr = ptr; this.w = w & 0x3fffffff; this.ns = ns;
        this.rA1 = rA1; this.rA2 = rA2; this.rB1 = rB1; this.rB2 = rB2;
        this.lpA = lpA; this.lpB = lpB; this.lpT = lpT; this.lpI = lpI; this.hA = hA; this.hB = hB; this.hxA = hxA; this.hxB = hxB; this.hP = hP; this.hxP = hxP;
        if (!(peakChk < 1e7)) { // NaN / blow-up guard: silence and rebuild state
          this.reset(); o0.fill(0); o1.fill(0); o2.fill(0); o3.fill(0);
        }
        return true;
      }
    }
    registerProcessor('fv12-engine', FV12);
  }

  // ════════════════════════════ worklet loading ════════════════════════════
  const workletLoads = new WeakMap(); // ctx -> Promise
  function loadWorklet(ctx) {
    if (workletLoads.has(ctx)) return workletLoads.get(ctx);
    const src = '(' + fv12Worklet.toString() + ')();\n';
    const p = (async () => {
      const urls = [];
      try { urls.push(URL.createObjectURL(new Blob([src], { type: 'application/javascript' }))); } catch (e) { /* no Blob URL */ }
      urls.push('data:application/javascript;charset=utf-8,' + encodeURIComponent(src));
      let err = null;
      for (const u of urls) {
        try { await ctx.audioWorklet.addModule(u); return true; } catch (e) { err = e; }
      }
      throw err || new Error('addModule failed');
    })();
    workletLoads.set(ctx, p);
    return p;
  }

  // ════════════════════════════ procedural buffers ════════════════════════════
  // The graph's buffers are synthesised as plain Float32Arrays (no AudioContext needed), so the work can run before
  // the user gesture in idle slices (prepare()); on the gesture init() only copies them into AudioBuffers.
  const chans = (n, len) => Array.from({ length: n }, () => new Float32Array(Math.max(1, len)));
  function toBuffer(ctx, ch) {
    const b = ctx.createBuffer(ch.length, ch[0].length, ctx.sampleRate);
    for (let c = 0; c < ch.length; c++) b.copyToChannel(ch[c], c);
    return b;
  }
  function noiseData(fs, sec, seed) {
    const len = Math.max(1, Math.floor(sec * fs)), ch = chans(2, len), r = mulberry(seed);
    for (const d of ch) for (let i = 0; i < len; i++) d[i] = r() * 2 - 1;
    return ch;
  }
  function crunchData(fs, seed) { // gravel: sparse stone impacts
    const len = Math.floor(fs * 1.5), ch = chans(2, len), r = mulberry(seed);
    for (const d of ch) {
      for (let i = 0; i < len; i++) {
        if (r() < 0.0035) { const a = (r() * 2 - 1) * (0.2 + r() * r()), tau = 8 + r() * 60; for (let k = 0; k < 400 && i + k < len; k++) d[i + k] += a * Math.exp(-k / tau) * (r() * 2 - 1); }
      }
    }
    return ch;
  }
  function clickData(fs) { // paddle-shifter click: sharp tick + short mechanical thunk
    const len = Math.floor(fs * 0.06), ch = chans(1, len), d = ch[0], r = mulberry(99);
    for (let i = 0; i < len; i++) {
      const t = i / fs;
      d[i] = (r() * 2 - 1) * Math.exp(-t / 0.0007) * 0.9 + Math.sin(2 * Math.PI * 3150 * t) * Math.exp(-t / 0.0035) * 0.35 + Math.sin(2 * Math.PI * 170 * t) * Math.exp(-t / 0.012) * 0.45;
    }
    return ch;
  }
  function makePop(ctx, seed, dur, tau, fth) { // fallback-path exhaust pop
    const fs = ctx.sampleRate, len = Math.floor(fs * dur), b = ctx.createBuffer(1, len, fs), d = b.getChannelData(0), r = mulberry(seed);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / fs, n = r() * 2 - 1; lp += 0.35 * (n - lp);
      d[i] = (n - lp * 0.6) * Math.exp(-t / tau) * (1 - Math.exp(-t / 0.00015)) + Math.sin(2 * Math.PI * fth * t * (1 - t * 2)) * Math.exp(-t / 0.02) * 0.8;
    }
    return b;
  }

  // Active-aero actuator: electro-hydraulic gear pump spin-up whine + fluid hiss, then a soft carbon end-stop clunk.
  // kind 'wing' (LD↔HD, 0.35 s travel), 'ab' (air-brake snap, 0.25 s, harder), 'twitch' (start-up self-test: up & back).
  function actuatorData(fs, kind) {
    const r = mulberry(kind.length * 31 + 7);
    const moves = kind === 'twitch' ? [[0, 0.2, 0.45], [0.26, 0.2, 0.4]] : kind === 'ab' ? [[0, 0.25, 1.0]] : [[0, 0.35, 0.7]];
    const len = Math.floor(fs * (moves[moves.length - 1][0] + moves[moves.length - 1][1] + 0.12)), ch = chans(1, len), d = ch[0];
    let bp1 = 0, bp2 = 0; const fc = 2 * Math.sin(Math.PI * 2600 / fs), q = 0.35; // hiss: state-variable band-pass ≈ 2.6 kHz
    for (const [t0, dur, amp] of moves) {
      const i0 = Math.floor(t0 * fs), n = Math.floor((dur + 0.1) * fs);
      let ph = 0;
      for (let k = 0; k < n && i0 + k < len; k++) {
        const t = k / fs;
        const env = Math.min(1, t / 0.025) * (t < dur ? 1 : Math.exp(-(t - dur) / 0.02));
        const load = t < dur ? 1 - 0.18 * Math.min(1, t / dur) : 0.7; // pump slows a little as the ram builds pressure
        const spin = 1 - Math.exp(-t / 0.05), f = (58 + 50 * spin) * load * (kind === 'ab' ? 1.12 : 1);
        ph += 2 * Math.PI * f / fs;
        const whine = Math.sin(9 * ph) * 0.5 + Math.sin(18 * ph + 0.7) * 0.2 + Math.sin(27 * ph + 1.9) * 0.08 + Math.sin(ph) * 0.35 + Math.sin(2 * ph + 0.3) * 0.2; // 9-tooth gear-pump mesh (≈ 0.5–1 kHz) + motor shaft hum
        const nz = r() * 2 - 1; bp1 += fc * bp2; const hp = nz - bp1 - q * bp2; bp2 += fc * hp;
        d[i0 + k] += amp * env * (0.06 * whine + 0.03 * bp2 * (0.6 + 0.4 * spin));
      }
      const ic = i0 + Math.floor(dur * fs); // end-stop: low thump + short carbon tick
      for (let k = 0; k < Math.floor(0.09 * fs) && ic + k < len; k++) {
        const t = k / fs;
        d[ic + k] += amp * (0.16 * Math.sin(2 * Math.PI * 92 * t) * Math.exp(-t / 0.016) + 0.07 * Math.sin(2 * Math.PI * 1650 * t) * Math.exp(-t / 0.004) + 0.05 * (r() * 2 - 1) * Math.exp(-t / 0.0012));
      }
    }
    return ch;
  }

  // Procedural impulse responses. Three bands (low/mid/high) with independent RT60, discrete early
  // reflections, pre-delay and density build-up; stereo-decorrelated. Lengths stop where the slowest band is
  // ≈ 45–65 dB down (a raised-cosine fade hides the cut): convolution cost is proportional to IR length.
  const IRS = {
    studio: { len: 1.5, rt: [1.55, 1.25, 0.7], pre: 0.012, build: 0.03, diffuse: 1.0, early: [[0.0045, 0.55], [0.013, 0.42], [0.021, 0.33], [0.029, 0.3], [0.041, 0.24], [0.052, 0.2], [0.067, 0.16]], wet: 0.16 },
    track: { len: 1.2, rt: [1.1, 0.85, 0.45], pre: 0.006, build: 0.09, diffuse: 0.28, early: [[0.0032, 0.62], [0.096, 0.2], [0.142, 0.14], [0.231, 0.12], [0.318, 0.08], [0.47, 0.05]], wet: 0.09 },
    tunnel: { len: 2.5, rt: [3.4, 2.7, 1.4], pre: 0.018, build: 0.05, diffuse: 1.1, early: [[0.009, 0.5], [0.036, 0.46], [0.072, 0.38], [0.108, 0.3], [0.144, 0.24], [0.18, 0.19], [0.216, 0.15], [0.252, 0.12]], wet: 0.3 },
  };
  function irData(kind, fs) {
    const P = IRS[kind] || IRS.studio, len = Math.floor(P.len * fs), ch = chans(2, len);
    const aL = 1 - Math.exp(-2 * Math.PI * 280 / fs), aH = 1 - Math.exp(-2 * Math.PI * 3800 / fs);
    const mL = Math.exp(-6.9078 / (P.rt[0] * fs)), mM = Math.exp(-6.9078 / (P.rt[1] * fs)), mH = Math.exp(-6.9078 / (P.rt[2] * fs));
    for (let c = 0; c < 2; c++) {
      const d = ch[c], r = mulberry(1234 + c * 77 + kind.length * 13);
      let l = 0, h = 0, eL = 1, eM = 1, eH = 1;
      const i0 = Math.floor(P.pre * fs), ib = Math.max(1, P.build * fs);
      for (let i = 0; i < len; i++) {
        const n = r() * 2 - 1; l += aL * (n - l); h += aH * (n - h);
        const low = l, high = n - h, mid = h - l;
        eL *= mL; eM *= mM; eH *= mH;
        if (i < i0) continue;
        const on = Math.min(1, (i - i0) / ib);
        d[i] = (low * 1.9 * eL + mid * eM + high * 0.8 * eH) * on * on * P.diffuse;
      }
      for (const [t, g] of P.early) {
        const idx = Math.floor((t * (1 + (c ? 0.035 : -0.02)) + (r() - 0.5) * 0.0015) * fs), sg = r() < 0.5 ? -1 : 1;
        for (let k = 0; k < 24 && idx + k < len; k++) d[idx + k] += sg * g * 3.2 * Math.exp(-k / (3 + t * 60)) * (k === 0 ? 1 : (r() * 2 - 1) * 0.6);
      }
    }
    const nf = Math.floor(Math.min(0.35, 0.2 * P.len) * fs), f0 = len - nf; // tail fade
    for (const d of ch) for (let i = Math.max(0, f0); i < len; i++) d[i] *= 0.5 + 0.5 * Math.cos(Math.PI * (i - f0) / nf);
    let e = 0; for (const d of ch) for (let i = 0; i < len; i++) e += d[i] * d[i];
    const k = 1 / Math.sqrt(e / 2 + 1e-12);
    for (const d of ch) for (let i = 0; i < len; i++) d[i] *= k;
    return ch;
  }

  // ── precompute cache: sampleRate → { key: Float32Array[] } ──
  // prepare() fills it in idle slices before the gesture, at the usual hardware rate; a context running at another
  // rate (or an OfflineAudioContext) gets its missing entries generated on demand.
  const PREP_FS = 48000;
  const GEN = {
    'ir:studio': (fs) => irData('studio', fs), noise: (fs) => noiseData(fs, 3.1, 777), crunch: (fs) => crunchData(fs, 31), click: (fs) => clickData(fs),
    'act:wing': (fs) => actuatorData(fs, 'wing'), 'act:ab': (fs) => actuatorData(fs, 'ab'), 'act:twitch': (fs) => actuatorData(fs, 'twitch'),
    'ir:track': (fs) => irData('track', fs), 'ir:tunnel': (fs) => irData('tunnel', fs),
  };
  const prepCache = new Map(), prepRuns = new Map();
  function prepData(fs, key) {
    let m = prepCache.get(fs); if (!m) prepCache.set(fs, (m = {}));
    return m[key] || (m[key] = GEN[key](fs));
  }
  const bufFor = (ctx, key) => toBuffer(ctx, prepData(ctx.sampleRate, key));
  function prepare(fs) { // resolves once every buffer for `fs` exists; one buffer (≈ 1–6 ms) per idle slice
    fs = fs > 0 ? fs : PREP_FS;
    if (prepRuns.has(fs)) return prepRuns.get(fs);
    const p = new Promise((res) => {
      const ric = typeof requestIdleCallback === 'function';
      const next = () => (ric ? requestIdleCallback(step, { timeout: 600 }) : setTimeout(step, 30));
      function step(dl) {
        const m = prepCache.get(fs) || {}, key = Object.keys(GEN).find((k) => !m[k]);
        if (!key) { res(true); return; }
        if (dl && !dl.didTimeout && dl.timeRemaining() < 6) { next(); return; }
        prepData(fs, key); next();
      }
      next();
    });
    prepRuns.set(fs, p);
    return p;
  }

  // ════════════════════════════ engine voices ════════════════════════════
  class WorkletVoice {
    constructor(ctx, o) {
      this.kind = 'worklet';
      this.node = new AudioWorkletNode(ctx, 'fv12-engine', {
        numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [4],
        processorOptions: { seed: o.seed || 0x51f15e, firingOrder: parseFiringOrder(), noNoise: !!o.noNoise, noJitter: !!o.noJitter, noSat: !!o.noSat, mix: o.mix || null },
      });
      this.split = ctx.createChannelSplitter(4);
      this.node.connect(this.split);
      this.p = {}; this.node.parameters.forEach((v, k) => { this.p[k] = v; });
      this.crackN = 0; this.clackN = 0;
    }
    connect(d) { for (let i = 0; i < 4; i++) this.split.connect(d[i], i); }
    set(v, now) {
      const p = this.p;
      p.rpm.setTargetAtTime(v.rpm, now, v.rpmTau);
      p.load.setTargetAtTime(v.load, now, 0.02);
      p.combustion.setValueAtTime(v.combustion, now);
      p.starter.setTargetAtTime(v.starter, now, 0.02);
      p.limiter.setValueAtTime(v.limiter ? 1 : 0, now);
      p.pops.setTargetAtTime(v.pops, now, 0.04);
      p.doppler.setTargetAtTime(v.doppler, now, 0.06);
    }
    cut(t, dur) { this.p.cut.setValueAtTime(1, t); this.p.cut.setValueAtTime(0, t + dur); }
    crack(t) { this.p.crack.setValueAtTime(++this.crackN, t); }
    clack(t, heavy) { this.clackN = Math.floor(this.clackN) + 1 + (heavy ? 0.5 : 0); this.p.clack.setValueAtTime(this.clackN, t); }
    dispose() { try { this.node.disconnect(); this.node.port.postMessage({ type: 'reset' }); } catch (e) { /* ignore */ } }
  }

  // Fallback when AudioWorklet is unavailable: band-limited PeriodicWave oscillators tuned to the V12's
  // order spectrum + firing-rate amplitude-modulated noise, buffer-based pops.
  class FallbackVoice {
    constructor(ctx, o, noiseBuf) {
      this.kind = 'fallback'; this.ctx = ctx;
      this.out = [0, 1, 2, 3].map(() => ctx.createGain());
      const wave = (amps) => { const re = new Float32Array(amps.length + 1), im = new Float32Array(amps.length + 1); amps.forEach((a, i) => { im[i + 1] = a; }); return ctx.createPeriodicWave(re, im); };
      const ex = [], inW = [], h3 = [];
      for (let k = 1; k <= 48; k++) {
        ex.push(Math.pow(k, -0.62) * (1 + 0.9 * Math.exp(-((k - 2) ** 2) / 1.5) + 0.5 * Math.exp(-((k - 4) ** 2) / 3)) * (k % 2 ? 1 : 0.8));
        inW.push(Math.pow(k, -1.1));
        h3.push(k % 2 ? Math.pow(k, -1.2) : 0);
      }
      const osc = (w, dest, g) => { const s = ctx.createOscillator(); s.setPeriodicWave(w); s.frequency.value = 50; const gn = ctx.createGain(); gn.gain.value = g; s.connect(gn); gn.connect(dest); s.start(); return { s, g: gn }; };
      this.ex = osc(wave(ex), this.out[0], 0);
      this.ex3 = osc(wave(h3), this.out[0], 0);
      this.exH = osc(wave([1, 0.5, 0.25]), this.out[0], 0);
      this.inO = osc(wave(inW), this.out[1], 0);
      const nz = (lp, hp) => { const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true; s.loopStart = Math.random(); s.start(0, Math.random() * 2); let n = s; if (hp) { const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = hp; f.Q.value = 0.7; n.connect(f); n = f; } return n; };
      this.raspG = ctx.createGain(); this.raspG.gain.value = 0; nz(0, 2600).connect(this.raspG); this.raspG.connect(this.out[0]);
      this.am = ctx.createGain(); this.am.gain.value = 0; this.ex.s.connect(this.am); this.am.connect(this.raspG.gain);
      this.mechG = ctx.createGain(); this.mechG.gain.value = 0; nz(0, 5500).connect(this.mechG); this.mechG.connect(this.out[2]);
      this.st = ctx.createOscillator(); this.st.type = 'sawtooth'; this.stG = ctx.createGain(); this.stG.gain.value = 0; const stLP = ctx.createBiquadFilter(); stLP.frequency.value = 1800; this.st.connect(stLP); stLP.connect(this.stG); this.stG.connect(this.out[2]); this.st.start();
      this.pops = [makePop(ctx, 1, 0.08, 0.004, 90), makePop(ctx, 2, 0.06, 0.0018, 120), makePop(ctx, 3, 0.1, 0.006, 70), makePop(ctx, 4, 0.05, 0.001, 150)];
      this.clk = bufFor(ctx, 'click');
      this.popAcc = 0; this.limT = 0; this.r = mulberry(o.seed || 5);
    }
    connect(d) { this.out.forEach((o, i) => o.connect(d[i])); }
    set(v, now, dt) {
      const f = Math.max(0.01, v.rpm / 10) * v.doppler, rN = v.rpm / 9600, L = v.load, on = v.combustion;
      let lim = 1;
      if (v.limiter) { this.limT -= dt; if (this.limT <= 0) this.limT = 0.05; lim = this.limT > 0.03 ? 0.25 : 1; }
      const amp = (on ? (0.04 + 0.35 * L) * (0.15 + 0.85 * rN) + 0.02 : 0.015 * rN) * lim;
      const tc = v.rpmTau;
      this.ex.s.frequency.setTargetAtTime(f, now, tc); this.ex3.s.frequency.setTargetAtTime(f / 2, now, tc); this.exH.s.frequency.setTargetAtTime(f / 12, now, tc);
      this.inO.s.frequency.setTargetAtTime(f, now, tc);
      this.ex.g.gain.setTargetAtTime(v.rpm > 20 ? amp : 0, now, 0.02);
      this.ex3.g.gain.setTargetAtTime(v.rpm > 20 ? amp * 0.25 : 0, now, 0.02);
      this.exH.g.gain.setTargetAtTime(v.rpm > 20 ? amp * (0.12 + 0.2 * (1 - rN)) : 0, now, 0.02);
      this.inO.g.gain.setTargetAtTime(v.rpm > 20 ? (0.02 + 0.2 * L) * rN * rN : 0, now, 0.02);
      this.raspG.gain.setTargetAtTime(on ? 0.05 * L * rN : 0, now, 0.02);
      this.am.gain.setTargetAtTime(on ? 0.12 * L * rN : 0, now, 0.02);
      this.mechG.gain.setTargetAtTime(v.rpm > 20 ? 0.006 + 0.01 * rN : 0, now, 0.05);
      this.st.frequency.setTargetAtTime(Math.max(1, v.rpm) / 60 * 132, now, 0.02);
      this.stG.gain.setTargetAtTime(v.starter * 0.05, now, 0.02);
      if (v.pops > 0.01 && on) {
        this.popAcc += v.pops * 14 * dt;
        while (this.popAcc > this.r() * 2) { this.popAcc -= 1; this.pop(now + this.r() * dt, 0.15 + 0.8 * this.r() ** 3); }
      }
    }
    pop(t, a) {
      const s = this.ctx.createBufferSource(); s.buffer = this.pops[(this.r() * this.pops.length) | 0]; s.playbackRate.value = 0.85 + 0.3 * this.r();
      const g = this.ctx.createGain(); g.gain.value = a; s.connect(g); g.connect(this.out[3]); s.start(Math.max(this.ctx.currentTime, t)); s.onended = () => { try { g.disconnect(); } catch (e) { /* */ } };
    }
    cut(t, dur) { this.ex.g.gain.setValueAtTime(0.02, t); }
    crack(t) { this.pop(t, 1); this.pop(t + 0.009, 0.6); }
    clack(t, heavy) {
      const s = this.ctx.createBufferSource(); s.buffer = this.clk; s.playbackRate.value = heavy ? 0.4 : 1;
      const g = this.ctx.createGain(); g.gain.value = heavy ? 0.5 : 0.25; s.connect(g); g.connect(this.out[2]); s.start(Math.max(this.ctx.currentTime, t));
    }
    dispose() { try { this.out.forEach((o) => o.disconnect()); } catch (e) { /* */ } }
  }

  // ════════════════════════════ public factory ════════════════════════════
  function createAudio(createOpts) {
    const E0 = eng();
    const IDLE = fin(E0.idleRpm, 1000), LIMIT = fin(E0.limiterRpm, 9600), REDLINE = fin(E0.redlineRpm, 9500);
    const GB = spec().gearbox || {}, RATIOS = Array.isArray(GB.ratios) ? GB.ratios : [4.35, 2.95, 2.18, 1.72, 1.42, 1.22, 1.08, 0.94];
    const FINAL = fin(GB.final, 3.2), RREV = fin(GB.reverse, 3.9);
    const TF = (spec().tires && spec().tires.front) || {}, RF = fin(TF.radius, 0.35);
    const HY = spec().hybrid || {}, MRATIO = fin(HY.motorRatio, 11), ECUT = fin(HY.eAxleCutoffKmh, 240);
    const FRIC = Array.isArray(E0.frictionNm) ? E0.frictionNm : [18, 0.0045], FR0 = fin(FRIC[0], 18), FR1 = fin(FRIC[1], 0.0045), INERTIA = Math.max(0.05, fin(E0.inertia, 0.22));
    // overrun pop / crackle intensity per drive mode (Selettore position)
    const MODE_POPS = { WET: 0.2, SPORT: 0.55, RACE: 1, 'CT OFF': 1.1, 'ESC OFF': 1.2 };
    const GEAR_TEETH = [0, 13, 17, 20, 23, 26, 28, 30, 32];

    const st = {
      ctx: null, offline: false, ready: false, initP: null, voice: null, N: null,
      enabled: true, volume: 0.8, env: 'studio', listener: { mode: 'exterior', distance: 6, radialVelocity: 0 },
      wantEngine: false, pendingStart: null, autoStart: true, suspendTimer: 0, opts: Object.assign({}, createOpts || {}), tunnelKmh: 0,
    };
    const E = { state: 'off', tCrank: 0, tCatch: 0, runT: -100, flare: null, blip: null, rpm: 0, load: 0, electric: false, stopRpm: 0, eMode: false,
      lastThr: 0, liftT: -100, popBump: 0, shiftBlipUntil: -1, lastGear: null, lastShiftT: -100, hunt: 0, valve: 0, rnd: mulberry(4242),
      phyRun: null, phyCrank: false, extCrank: false, lastAero: null, lastActT: -100, launchWas: false };
    const T = { wob: [0, 0, 0, 0], time: 0 };

    // ───────────── graph ─────────────
    function buildGraph() {
      const ctx = st.ctx, N = (st.N = {});
      const G = (v = 1) => { const g = ctx.createGain(); g.gain.value = v; return g; };
      const BQ = (type, f, Q = 0.707, gain = 0) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = Q; b.gain.value = gain; return b; };
      const chain = (...n) => { for (let i = 0; i < n.length - 1; i++) n[i].connect(n[i + 1]); return n[n.length - 1]; };
      // master: glue compressor → brick-wall limiter → soft clip (ceiling −0.3 dBFS) → volume → enable
      N.master = G(0.5);
      N.comp = ctx.createDynamicsCompressor();
      N.comp.threshold.value = -18; N.comp.knee.value = 10; N.comp.ratio.value = 2.2; N.comp.attack.value = 0.01; N.comp.release.value = 0.25; // note: Chrome adds ≈ +5.9 dB auto make-up
      N.makeup = G(1.0);
      N.lim = ctx.createDynamicsCompressor();
      N.lim.threshold.value = -2; N.lim.knee.value = 0; N.lim.ratio.value = 20; N.lim.attack.value = 0.001; N.lim.release.value = 0.08;
      N.clip = ctx.createWaveShaper();
      { const n = 2048, c = new Float32Array(n), ceil = 0.966; for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; const ax = Math.abs(x); c[i] = Math.sign(x) * (ax < 0.7 ? ax : 0.7 + (ceil - 0.7) * Math.tanh((ax - 0.7) / (ceil - 0.7))); } N.clip.curve = c; N.clip.oversample = '4x'; }
      N.vol = G(st.volume); N.enable = G(st.enabled ? 1 : 0);
      chain(N.master, N.comp, N.makeup, N.lim, N.clip, N.vol, N.enable, ctx.destination);
      try { N.an = ctx.createAnalyser(); N.an.fftSize = 2048; N.enable.connect(N.an); } catch (e) { N.an = null; }
      // car busses (listener cross-fade), distance, air absorption, reverb send
      N.extBus = G(1); N.cockBus = G(1);
      N.extG = G(1); N.cockG = G(0);
      N.carBus = G(1); N.dist = G(1); N.air = BQ('lowpass', 20000, 0.5);
      N.extBus.connect(N.extG); N.cockBus.connect(N.cockG); N.extG.connect(N.carBus); N.cockG.connect(N.carBus);
      chain(N.carBus, N.dist, N.air);
      N.dry = G(1); N.air.connect(N.dry); N.dry.connect(N.master);
      // one convolver per room, built once; only the active room's convolver is fed (setEnvironment re-routes the send)
      N.send = G(IRS[st.env].wet); N.air.connect(N.send);
      N.conv = {}; N.wet = {}; N.fed = {}; N.unfeedT = {};
      for (const k of Object.keys(IRS)) {
        const c = ctx.createConvolver(); c.normalize = false;
        N.wet[k] = G(k === st.env ? 1 : 0); c.connect(N.wet[k]); N.wet[k].connect(N.master); N.conv[k] = c;
      }
      loadRoom(st.env); N.send.connect(N.conv[st.env]); N.fed[st.env] = true;
      // ── engine channels: 0 exhaust, 1 intake, 2 mechanical, 3 pops ──
      N.ch = [G(1), G(1), G(1), G(1)];
      // perceptual level compensation (idle would otherwise sit ~25 dB under WOT, as in real life)
      N.engComp = G(1);
      N.exSum = G(1); N.ch[0].connect(N.engComp); N.engComp.connect(N.exSum);
      chain(N.ch[3], BQ('peaking', 1150, 0.75, 4.5), BQ('highshelf', 4500, 0.7, -3), N.exSum); // pops: 600–1,800 Hz body
      // silencer with bypass valves: closed = through the absorptive box, open = straight through
      N.vClosed = G(0.8); N.vOpen = G(0);
      chain(N.exSum, BQ('lowpass', 1150, 0.55), BQ('peaking', 105, 1.0, 4), N.vClosed); // absorptive box + its ≈105 Hz Helmholtz boom
      N.exSum.connect(N.vOpen);
      N.exEQin = G(1); N.vClosed.connect(N.exEQin); N.vOpen.connect(N.exEQin);
      N.exPost = chain(N.exEQin, BQ('highpass', 30, 0.7), BQ('peaking', 125, 0.8, 2), BQ('peaking', 520, 1.2, -2), BQ('peaking', 1900, 1.0, 2.2), BQ('peaking', 3700, 1.4, 3), BQ('highshelf', 7500, 0.7, 1), G(1));
      N.exExt = G(1); N.exPost.connect(N.exExt); N.exExt.connect(N.extBus);
      N.exCock = G(0.5); chain(N.exPost, BQ('lowpass', 2500, 0.6), BQ('lowshelf', 130, 0.7, 5), BQ('peaking', 55, 1.3, 5), N.exCock); N.exCock.connect(N.cockBus);
      N.inPost = chain(N.ch[1], BQ('peaking', 1250, 1.0, 2), BQ('lowpass', 11000, 0.7), G(1));
      N.inExt = G(0.32); N.inCock = G(0.9); N.inPost.connect(N.inExt); chain(N.inPost, BQ('lowpass', 5200, 0.6), BQ('lowshelf', 180, 0.7, 3), N.inCock); N.inExt.connect(N.extBus); N.inCock.connect(N.cockBus);
      N.mePost = chain(N.ch[2], BQ('highpass', 120, 0.7), G(1));
      N.meExt = G(0.5); N.meCock = G(0.35); N.mePost.connect(N.meExt); N.mePost.connect(N.meCock); N.meExt.connect(N.extBus); N.meCock.connect(N.cockBus);
      // ── noise sources ──
      const nb = (N.noiseBuf = bufFor(ctx, 'noise'));
      const noiseSrc = (rate = 1, off = 0) => { const s = ctx.createBufferSource(); s.buffer = nb; s.loop = true; s.playbackRate.value = rate; s.start(0, off); return s; };
      // ── tyres: 4 independent squeal voices (stick-slip tonal band + harmonic), panned by side ──
      N.tyBus = G(1);
      N.tyres = [0, 1, 2, 3].map((w) => {
        const src = noiseSrc(1, 0.37 * w + 0.11);
        const b1 = BQ('bandpass', 900, 9), b2 = BQ('bandpass', 900, 5), h1 = BQ('bandpass', 1900, 10);
        const g = G(0), gh = G(0.35), pan = ctx.createStereoPanner ? ctx.createStereoPanner() : G(1);
        if (pan.pan) pan.pan.value = w % 2 === 0 ? -0.55 : 0.55;
        src.connect(b1); b1.connect(b2); b2.connect(g); src.connect(h1); h1.connect(gh); gh.connect(g); g.connect(pan); pan.connect(N.tyBus);
        return { b1, b2, h1, g };
      });
      N.tyExt = G(1); N.tyCock = G(0.6);
      N.tyBus.connect(N.tyExt); N.tyExt.connect(N.extBus); chain(N.tyBus, BQ('lowpass', 2600, 0.7), N.tyCock); N.tyCock.connect(N.cockBus);
      // ── tyre roll, kerb rumble, gravel, grass ──
      N.rollLP = BQ('lowpass', 400, 0.6); N.rollG = G(0);
      chain(noiseSrc(0.5, 1.3), N.rollLP, N.rollG);
      N.kerbLP = BQ('lowpass', 260, 0.9); N.kerbAM = G(0); N.kerbG = G(0);
      chain(noiseSrc(0.7, 2.1), N.kerbLP, N.kerbAM, N.kerbG);
      N.kerbOsc = ctx.createOscillator(); N.kerbOsc.type = 'square'; N.kerbOsc.frequency.value = 20; N.kerbDepth = G(0.5); N.kerbOsc.connect(N.kerbDepth); N.kerbDepth.connect(N.kerbAM.gain); N.kerbOsc.start();
      N.kerbAM.gain.value = 0.5;
      N.gravel = ctx.createBufferSource(); N.gravel.buffer = bufFor(ctx, 'crunch'); N.gravel.loop = true; N.gravel.start();
      N.gravelG = G(0); chain(N.gravel, BQ('highpass', 700, 0.7), N.gravelG);
      N.grassG = G(0); chain(noiseSrc(0.35, 0.4), BQ('lowpass', 900, 0.5), N.grassG);
      N.roadBus = G(1);
      for (const n of [N.rollG, N.kerbG, N.gravelG, N.grassG]) n.connect(N.roadBus);
      N.roadExt = G(0.55); N.roadCock = G(1.1);
      N.roadBus.connect(N.roadExt); N.roadExt.connect(N.extBus);
      chain(N.roadBus, BQ('lowshelf', 120, 0.7, 5), BQ('lowpass', 1800, 0.6), N.roadCock); N.roadCock.connect(N.cockBus);
      // ── wind & air-brake buffeting ──
      N.windBP = BQ('bandpass', 600, 0.55); N.windHS = BQ('highshelf', 3000, 0.7, -4); N.windG = G(0);
      chain(noiseSrc(1, 0.9), N.windBP, N.windHS, N.windG);
      N.buffG = G(0); chain(noiseSrc(0.25, 2.7), BQ('lowpass', 110, 0.8), N.buffG);
      N.windBus = G(1); N.windG.connect(N.windBus); N.buffG.connect(N.windBus);
      N.windExt = G(0.8); N.windCock = G(0.45);
      N.windBus.connect(N.windExt); N.windExt.connect(N.extBus); chain(N.windBus, BQ('lowpass', 750, 0.6), N.windCock); N.windCock.connect(N.cockBus);
      // ── tonal whines: DCT gear mesh + final drive, front e-axle motors (order 8 & 24) + inverter ──
      const oscG = (type, dest) => { const o = ctx.createOscillator(); o.type = type; o.frequency.value = 100; const g = G(0); o.connect(g); g.connect(dest); o.start(); return { o, g }; };
      N.whBus = G(1);
      N.gearW = oscG('sine', N.whBus); N.gearW2 = oscG('sine', N.whBus); N.fdW = oscG('sine', N.whBus);
      N.em1 = oscG('sine', N.whBus); N.em2 = oscG('triangle', N.whBus); N.em3 = oscG('sine', N.whBus);
      N.whExt = G(0.5); N.whCock = G(1);
      N.whBus.connect(N.whExt); N.whExt.connect(N.extBus); N.whBus.connect(N.whCock); N.whCock.connect(N.cockBus);
      // ── fuel-pump prime hum (key-on) and paddle clicks ──
      N.pump = ctx.createOscillator(); N.pump.type = 'sawtooth'; N.pump.frequency.value = 176; N.pumpG = G(0);
      chain(N.pump, BQ('lowpass', 900, 0.8), N.pumpG); N.pump.start(); N.pumpG.connect(N.cockBus); N.pumpG.connect(N.extBus);
      N.clickBuf = bufFor(ctx, 'click'); N.clickG = G(0.5); N.clickG.connect(N.cockBus);
      // ── active-aero actuators (hydraulic hum + carbon clunk) ──
      N.act = { wing: bufFor(ctx, 'act:wing'), ab: bufFor(ctx, 'act:ab'), twitch: bufFor(ctx, 'act:twitch') };
      N.actBus = G(1); N.actExt = G(1.8); N.actCock = G(2.4);
      N.actBus.connect(N.actExt); N.actExt.connect(N.extBus); chain(N.actBus, BQ('lowpass', 3000, 0.7), N.actCock); N.actCock.connect(N.cockBus);
      // ── launch / structure-borne boom (cockpit sub-bass while launch control holds the revs) ──
      N.boom = ctx.createOscillator(); N.boom.frequency.value = 46; N.boomG = G(0);
      N.boom2 = ctx.createOscillator(); N.boom2.frequency.value = 71; N.boom2G = G(0.35);
      N.boom.connect(N.boomG); N.boom2.connect(N.boom2G); N.boom2G.connect(N.boomG); N.boom.start(); N.boom2.start();
      N.boomExt = G(0.3); N.boomCock = G(1); N.boomG.connect(N.boomExt); N.boomExt.connect(N.extBus); N.boomG.connect(N.boomCock); N.boomCock.connect(N.cockBus);
      // ── Galleria del Vento: fan blade-pass drone, duct roar, rolling-road belt hiss (setWindTunnel) ──
      {
        const re = new Float32Array(8), im = new Float32Array(8); [0, 1, 0.55, 0.32, 0.2, 0.12, 0.07, 0.04].forEach((a, i) => { im[i] = a; });
        N.fan = ctx.createOscillator(); N.fan.setPeriodicWave(ctx.createPeriodicWave(re, im)); N.fan.frequency.value = 20;
        N.fanG = G(0); N.fanAM = G(1); N.fanLFO = ctx.createOscillator(); N.fanLFO.frequency.value = 0.37; N.fanLFOd = G(0.25);
        N.fanLFO.connect(N.fanLFOd); N.fanLFOd.connect(N.fanAM.gain); N.fanLFO.start();
        chain(N.fan, BQ('lowpass', 700, 0.7), N.fanAM, N.fanG); N.fan.start();
        N.ductLP = BQ('lowpass', 300, 0.6); N.ductG = G(0); chain(noiseSrc(0.6, 0.2), N.ductLP, N.ductG);
        N.beltG = G(0); chain(noiseSrc(1, 1.7), BQ('bandpass', 3800, 0.9), N.beltG);
        N.tunBus = G(1); for (const n of [N.fanG, N.ductG, N.beltG]) n.connect(N.tunBus);
        N.tunExt = G(1); N.tunCock = G(0.4); N.tunBus.connect(N.tunExt); N.tunExt.connect(N.extBus); chain(N.tunBus, BQ('lowpass', 900, 0.7), N.tunCock); N.tunCock.connect(N.cockBus);
      }
      applyListener(true); applyEnabled(true);
      if (st.tunnelKmh > 0) api.setWindTunnel(st.tunnelKmh);
    }

    function attachVoice(voice) {
      st.voice = voice;
      voice.connect(st.N.ch);
      const tap = st.opts.tap; // diagnostics: route one internal node straight to the output
      if (tap) {
        const N = st.N, src = { ch0: N.ch[0], ch1: N.ch[1], ch2: N.ch[2], ch3: N.ch[3], eng: N.engComp, exin: N.exEQin, ex: N.exPost, car: N.carBus }[tap];
        if (src) { N.enable.disconnect(); const g = st.ctx.createGain(); src.connect(g); g.connect(st.ctx.destination); }
      }
      st.ready = true;
      if (st.pendingStart) { const o = st.pendingStart; st.pendingStart = null; api.startEngine(o); }
    }

    // a room's impulse response goes into its convolver exactly once (the assignment builds the FFT partitions on the main thread)
    function loadRoom(k) { const c = st.N.conv[k]; if (!c.buffer) c.buffer = bufFor(st.ctx, 'ir:' + k); }
    // resolve in the task after the browser's next frame, so each heavy step lands in a frame of its own
    const afterFrame = () => new Promise((r) => {
      if (typeof requestAnimationFrame !== 'function' || (typeof document !== 'undefined' && document.hidden)) setTimeout(r, 0);
      else requestAnimationFrame(() => setTimeout(r, 0));
    });

    // context → graph → voice. `live`: yield a frame between the heavy steps and load the other rooms' convolvers one
    // per frame afterwards, so no later setEnvironment() does main-thread work.
    async function setup(ctx, o, live) {
      let wl = null;
      try {
        st.ctx = ctx;
        st.offline = typeof OfflineAudioContext !== 'undefined' && ctx instanceof OfflineAudioContext;
        if (!st.offline && ctx.state === 'suspended' && st.enabled) ctx.resume().catch(() => {});
        if (!st.offline && typeof document !== 'undefined') {
          document.addEventListener('visibilitychange', () => {
            if (!st.ctx || st.ctx.state === 'closed') return;
            if (document.hidden) st.ctx.suspend().catch(() => {});
            else if (st.enabled) st.ctx.resume().catch(() => {});
          });
          // safety net for an autoplay policy that did not let the context start: the next gesture resumes it
          const unlock = () => {
            if (ctx.state === 'running' || ctx.state === 'closed') { for (const ev of ['pointerdown', 'keydown']) document.removeEventListener(ev, unlock, true); }
            else if (st.enabled && !document.hidden) ctx.resume().catch(() => {});
          };
          for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, unlock, true);
        }
        if (!o.forceFallback && ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
          wl = loadWorklet(ctx).then(() => true, (e) => { console.info('[FAudio] AudioWorklet unavailable, using oscillator fallback:', e && e.message); return false; });
        }
        if (live) await afterFrame();
        buildGraph();
        if (live) api.setEnabled(st.enabled); // setEnabled() before the context existed only stored the flag
      } catch (e) {
        console.info('[FAudio] audio unavailable:', e && e.message);
        return false;
      }
      if (live) (async () => { for (const k of Object.keys(IRS)) { await afterFrame(); try { loadRoom(k); } catch (e) { /* loaded on first use */ } } })();
      let voice = null;
      if (wl && (await wl)) {
        try { voice = new WorkletVoice(ctx, o); }
        catch (e) { console.info('[FAudio] AudioWorklet unavailable, using oscillator fallback:', e && e.message); voice = null; }
      }
      if (!voice) voice = new FallbackVoice(ctx, o, st.N.noiseBuf);
      attachVoice(voice);
      return true;
    }

    // ───────────── helpers ─────────────
    const now = () => (st.ctx ? st.ctx.currentTime : 0);
    const setT = (param, v, tc = 0.05, t = now()) => { if (param && isFinite(v)) param.setTargetAtTime(v, t, tc); };

    function applyListener(instant) {
      const N = st.N; if (!N) return;
      const L = st.listener, cock = L.mode === 'cockpit', tc = instant ? 0.001 : 0.12;
      setT(N.extG.gain, cock ? 0 : 1, tc); setT(N.cockG.gain, cock ? 1 : 0, tc);
      const d = Math.max(0.5, fin(L.distance, 6));
      setT(N.dist.gain, cock ? 1 : clamp(6 / Math.max(2.5, d), 0.02, 1.6), tc);
      setT(N.air.frequency, cock ? 20000 : clamp(20000 / (1 + d / 90), 2500, 20000), tc);
      setT(N.send.gain, IRS[st.env].wet * (cock ? 0.35 : clamp(1 + d / 45, 1, 3)), tc);
    }
    function applyEnabled(instant) {
      const N = st.N; if (!N) return;
      setT(N.enable.gain, st.enabled ? 1 : 0, instant ? 0.001 : 0.06);
      setT(N.vol.gain, st.volume, instant ? 0.001 : 0.05);
    }
    function paddleClick(t) {
      const ctx = st.ctx, s = ctx.createBufferSource(); s.buffer = st.N.clickBuf; s.playbackRate.value = 0.95 + 0.1 * E.rnd();
      s.connect(st.N.clickG); s.start(Math.max(ctx.currentTime, t));
    }
    function playActuator(kind, t) {
      const N = st.N, buf = N && N.act && N.act[kind]; if (!buf) return;
      const ctx = st.ctx, src = ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = 0.97 + 0.06 * E.rnd();
      const g = ctx.createGain(); g.gain.value = 1; src.connect(g); g.connect(N.actBus);
      src.onended = () => { try { g.disconnect(); } catch (e) { /* */ } };
      src.start(Math.max(ctx.currentTime, t));
    }
    function idleTarget(t) { const cold = Math.exp(-Math.max(0, t - E.runT) / 9); return IDLE * (1 + 0.12 * cold); }

    // ───────────── public API ─────────────
    const api = {
      // precompute every procedural buffer (no AudioContext needed) in idle slices; createAudio() already starts it
      prepare() { return prepare(st.ctx ? st.ctx.sampleRate : PREP_FS); },
      init(o) {
        o = Object.assign(st.opts, o || {});
        if (st.initP) { // repeated call (e.g. another user gesture): make sure we are running
          if (st.ctx && !st.offline && st.ctx.state === 'suspended' && st.enabled) st.ctx.resume().catch(() => {});
          return st.initP;
        }
        if (o.context) return (st.initP = setup(o.context, o, false)); // given context (tests, offline): set up synchronously
        const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
        if (!AC) { st.initP = Promise.resolve(false); return st.initP; }
        // A live context is created once the click's own frame has rendered (the first context in a browser session
        // costs ≈ 40 ms). It may still start there: the page has sticky user activation, and WebKit forwards the
        // gesture to short timers, so the wait polls with timers rather than requestAnimationFrame.
        let framed = typeof requestAnimationFrame !== 'function' || (typeof document !== 'undefined' && document.hidden);
        if (!framed) requestAnimationFrame(() => { framed = true; });
        st.initP = new Promise((res) => {
          const open = (n) => {
            if (!framed && n < 12) { setTimeout(open, 4, n + 1); return; }
            let ctx = null;
            try { try { ctx = new AC({ latencyHint: 'interactive' }); } catch (e) { ctx = new AC(); } }
            catch (e) { console.info('[FAudio] audio unavailable:', e && e.message); res(false); return; }
            res(setup(ctx, o, true));
          };
          setTimeout(open, 0, 0);
        });
        return st.initP;
      },
      setEnabled(b) {
        st.enabled = !!b;
        if (!st.ctx) return;
        applyEnabled(false);
        clearTimeout(st.suspendTimer);
        if (st.offline) return;
        if (st.enabled) { if (st.ctx.state === 'suspended') st.ctx.resume().catch(() => {}); }
        else st.suspendTimer = setTimeout(() => { if (!st.enabled && st.ctx.state === 'running') st.ctx.suspend().catch(() => {}); }, 300);
      },
      setVolume(v) { st.volume = clamp(fin(v, 0.8), 0, 1); applyEnabled(false); },
      setListener(o) {
        if (!o) return;
        if (o.mode === 'cockpit' || o.mode === 'exterior') st.listener.mode = o.mode;
        if (o.distance !== undefined) st.listener.distance = clamp(fin(o.distance, 6), 0, 2000);
        if (o.radialVelocity !== undefined) st.listener.radialVelocity = clamp(fin(o.radialVelocity, 0), -150, 150);
        applyListener(false);
      },
      setEnvironment(name) {
        if (!IRS[name]) return;
        const prev = st.env; st.env = name;
        const N = st.N; if (!N || prev === name) return;
        // no buffer (re)assignment once the room is loaded: re-route the send and cross-fade the wet gains; the previous
        // room's convolver stops being fed after its fade (an unfed convolver rings out, then idles)
        try { loadRoom(name); } catch (e) { return; }
        clearTimeout(N.unfeedT[name]);
        if (!N.fed[name]) { N.send.connect(N.conv[name]); N.fed[name] = true; }
        setT(N.wet[name].gain, 1, 0.25); setT(N.wet[prev].gain, 0, 0.25);
        clearTimeout(N.unfeedT[prev]);
        N.unfeedT[prev] = setTimeout(() => { if (st.env !== prev && N.fed[prev]) { N.fed[prev] = false; try { N.send.disconnect(N.conv[prev]); } catch (e) { /* */ } } }, 1500);
        applyListener(false);
      },
      // Galleria del Vento ambience: fan blade-pass drone, duct roar, rolling-road hiss; the car's own wind and
      // tyre-roll noise follow the tunnel speed too. 0 = off. (Extra to the ARCH contract.)
      setWindTunnel(kmh) {
        st.tunnelKmh = clamp(fin(kmh, 0), 0, 400);
        const N = st.N; if (!N) return;
        const t = now(), v = st.tunnelKmh / 350, bpf = 13 * (520 * v) / 60; // 13-blade fan, ≈ 520 rpm at 350 km/h
        setT(N.fan.frequency, Math.max(4, bpf), 1.6, t);             // big fan: slow spin-up
        setT(N.fanG.gain, 0.12 * Math.pow(clamp(v, 0, 1.15), 1.6), 1.2, t);
        setT(N.ductLP.frequency, 180 + 5 * st.tunnelKmh, 1.2, t);
        setT(N.ductG.gain, 0.16 * Math.pow(clamp(v, 0, 1.15), 2), 1.2, t);
        setT(N.beltG.gain, 0.02 * Math.pow(clamp(v, 0, 1.15), 1.5), 1.2, t);
        // the car's own wind & tyre-roll on the rolling road (update() refines these every frame when it is called)
        const k = st.tunnelKmh;
        setT(N.windBP.frequency, 260 + 7.5 * k, 1.2, t); setT(N.windG.gain, 0.34 * 0.5 * Math.pow(k / 300, 2) * 0.92, 1.2, t);
        setT(N.rollLP.frequency, 220 + 6.5 * k, 1.2, t); setT(N.rollG.gain, (k > 0 ? 0.1 : 0) * Math.pow(clamp(k / 150, 0, 2.3), 1.1), 1.2, t);
      },
      // one-shot actuator sound: 'wing' | 'ab' | 'twitch' (also played automatically on state.aero.mode changes)
      actuate(kind) { if (st.ready && st.N) playActuator(kind === 'ab' || kind === 'twitch' ? kind : 'wing', now()); },
      startEngine(o) {
        o = o || {};
        st.wantEngine = true;
        if (!st.ready) { st.pendingStart = o; return; }
        if (E.state === 'running' || E.state === 'priming' || E.state === 'cranking') return;
        const t = now(), v = st.voice;
        E.flare = null; E.blip = null;
        if (o.instant) { E.state = 'running'; E.runT = t - 30; E.rpm = IDLE; return; }
        if (o.electric || E.state === 'stopping') { // e-axle / hot restart: spun up by the motor-generator, no starter whirr
          E.state = 'cranking'; E.electric = true; E.extCrank = false; E.tCrank = t; E.tCatch = t + 0.2 + 0.06 * E.rnd();
          return;
        }
        E.state = 'priming'; E.electric = false; E.extCrank = false; E.tCrank = t + 0.42; E.tCatch = E.tCrank + 0.62 + 0.28 * E.rnd();
        v.clack(t, false); v.clack(E.tCrank, false);
        if (o.selfTest !== false) playActuator('twitch', t + 0.6); // Ala Mobile / bocca vanes self-test (DESIGN §11.2)
        const pg = st.N.pumpG.gain; pg.cancelScheduledValues(t); pg.setValueAtTime(0, t); pg.linearRampToValueAtTime(0.012, t + 0.05); pg.setValueAtTime(0.012, t + 0.38); pg.linearRampToValueAtTime(0.004, t + 0.5); pg.setTargetAtTime(0, E.tCatch + 0.2, 0.3);
      },
      stopEngine(o) {
        o = o || {};
        if (!o.keepWanted) st.wantEngine = false;
        st.pendingStart = null;
        if (!st.ready || E.state === 'off' || E.state === 'stopping') return;
        const t = now();
        if (E.state === 'priming') { E.state = 'off'; E.rpm = 0; st.N.pumpG.gain.setTargetAtTime(0, t, 0.02); return; }
        E.state = 'stopping'; E.stopRpm = Math.max(E.rpm, 200); E.flare = null; E.blip = null;
        if (!o.silent) st.voice.clack(t + 0.02, false);
        st.N.pumpG.gain.setTargetAtTime(0, t, 0.05);
      },
      blip(rpm) {
        if (!st.ready) return;
        if (E.state === 'off' || E.state === 'stopping') { api.startEngine(); return; }
        if (E.state !== 'running') return;
        const t = now();
        const peak = clamp(fin(rpm, 6200 + 1600 * E.rnd()), IDLE + 500, REDLINE);
        E.blip = { t0: t, from: Math.max(E.rpm, IDLE), peak, rise: 0.1 + (peak - IDLE) / 30000 };
      },
      update(dt, s) {
        if (!st.ready || !st.ctx || st.ctx.state === 'closed') return;
        dt = clamp(fin(dt, 1 / 60), 0, 0.1);
        s = s || {};
        const t = now(), N = st.N, v = st.voice;
        T.time += dt;
        const kmh = Math.abs(fin(s.speedKmh, fin(s.speed, 0) * 3.6)), mps = kmh / 3.6;
        const thr = clamp(fin(s.throttle, 0), 0, 1);
        const dm = s.driveMode || 'SPORT'; // Selettore position (WET / SPORT / RACE / CT OFF / ESC OFF)
        const hy = s.hybridMode || 'HYBRID';
        // ── engine on/off policy: eDRIVE, physics-reported state, auto-start ──
        const eOnly = hy === 'eDRIVE';
        if (eOnly && !E.eMode) { E.eMode = true; if (E.state !== 'off' && E.state !== 'stopping') api.stopEngine({ keepWanted: true, silent: true }); }
        else if (!eOnly && E.eMode) { E.eMode = false; if (st.wantEngine && E.state === 'off') api.startEngine({ electric: true }); }
        // physics coupling is EDGE-triggered: a constant engineRunning=true (idling showroom car) must not start the
        // engine before the Accensione ritual; only physics-side transitions (starter, eDRIVE, fuel cut) are followed.
        const phyRun = typeof s.engineRunning === 'boolean' ? s.engineRunning : null, phyCrank = s.cranking === true;
        if (phyCrank && !E.phyCrank && !eOnly && (E.state === 'off' || E.state === 'stopping' || E.state === 'priming')) {
          E.state = 'cranking'; E.electric = false; E.extCrank = true; E.tCrank = t; E.tCatch = t + 2.5; E.flare = null; E.blip = null; // catch when physics fires
          st.wantEngine = true; v.clack(t, false);
        }
        if (!phyCrank && E.phyCrank && E.extCrank && E.state === 'cranking' && phyRun !== true) api.stopEngine({ silent: true }); // crank aborted
        if (phyRun !== null && E.phyRun !== null && phyRun !== E.phyRun) {
          if (!phyRun && !phyCrank && (E.state === 'running' || E.state === 'cranking')) api.stopEngine({ keepWanted: true, silent: true });
          else if (phyRun && E.state === 'cranking' && E.extCrank) E.tCatch = t;
          else if (phyRun && (E.state === 'off' || E.state === 'stopping') && !eOnly) api.startEngine({ electric: true });
        }
        E.phyRun = phyRun; E.phyCrank = phyCrank;
        const inGear = fin(s.gear, 0) !== 0;
        if (E.state === 'off' && !eOnly && st.autoStart && (thr > 0.05 || (kmh > 3 && inGear))) api.startEngine(kmh > 3 || phyRun === true ? { electric: true, selfTest: false } : { selfTest: false });
        // ── rpm / load / combustion / starter command ──
        const sRpm = fin(s.rpm, 0);
        let rpm = 0, load = 0, comb = 0, starter = 0, rpmTau = 0.012;
        if (E.state === 'priming') { if (t >= E.tCrank) E.state = 'cranking'; }
        if (E.state === 'cranking') {
          const tc = t - E.tCrank;
          if (E.electric) { rpm = 300 + 3000 * tc; starter = 0; }
          else { rpm = 150 + 95 * sstep(0, 0.2, tc) + 10 * Math.sin(tc * 11); starter = 1; if (E.extCrank && sRpm > 60 && sRpm < 700) rpm = sRpm; }
          rpmTau = 0.03;
          if (t >= E.tCatch) {
            E.state = 'running'; E.runT = t;
            E.flare = { t0: t, from: rpm, peak: E.electric ? 2300 + 300 * E.rnd() : 2750 + 300 * E.rnd(), top: 0, electric: E.electric };
          }
        }
        if (E.state === 'running') {
          const idleT = idleTarget(t);
          let base = sRpm > 350 ? sRpm : idleT;
          const nearIdle = Math.abs(base - IDLE) < 160 && thr < 0.04;
          if (nearIdle) { // idle-speed controller hunting (slightly more when cold)
            base = Math.max(base, idleT);
            const cold = Math.exp(-(t - E.runT) / 9);
            base += (9 + 26 * cold) * Math.sin(2 * Math.PI * 0.55 * t) + (5 + 8 * cold) * Math.sin(2 * Math.PI * 1.37 * t + 1.3);
          }
          rpm = base; comb = 1;
          load = thr * (s.tcActive ? 0.72 : 1);
          if (s.shifting) load *= 0.9;
          if (s.launchActive && kmh < 3) load = Math.min(load, 0.55); // ECU holds the launch revs at part throttle
          if (E.flare) {
            const f = E.flare, tf = t - f.t0;
            let fr;
            if (tf < 0.3) { fr = f.from + (f.peak - f.from) * (1 - Math.exp(-tf / 0.075)); f.top = fr; }
            else fr = idleT + (f.top - idleT) * Math.exp(-(tf - 0.3) / 0.5);
            rpm = Math.max(rpm, fr);
            comb = f.electric ? (tf < 0.03 ? 0.6 : 1) : tf < 0.05 ? 0.4 : tf < 0.14 ? 0.85 : 1;
            starter = f.electric ? 0 : Math.max(0, 1 - tf / 0.09);
            load = Math.max(load, tf < 0.18 ? 0.88 : 0.1 + 0.62 * Math.exp(-(tf - 0.18) / 0.2));
            rpmTau = 0.02;
            if (tf > 0.4 && fr - idleT < 4) E.flare = null;
          }
          if (E.blip) {
            const b = E.blip, tb = t - b.t0, idleB = idleT;
            let br, bl;
            if (tb < b.rise) { br = b.from + (b.peak - b.from) * Math.pow(sstep(0, b.rise, tb), 0.85); bl = 1; }
            else { br = idleB + (b.peak - idleB) * Math.exp(-(tb - b.rise) / 0.3); bl = 0; if (!b.fell) { b.fell = true; E.liftT = t; } }
            if (br > rpm) { rpm = br; load = bl; }
            if (tb > b.rise && br - idleB < 5) E.blip = null;
          }
          load = Math.max(load, 0.11 * clamp(1 - (rpm - IDLE) / 900, 0, 1)); // idle air/fuel keeps the engine alive
          if (t < E.shiftBlipUntil) load = Math.max(load, 0.72);
          rpm = Math.min(rpm, LIMIT + 60);
        }
        if (E.state === 'stopping') {
          E.stopRpm -= ((FR0 + 30 + FR1 * E.stopRpm) / INERTIA) * (30 / Math.PI) * dt; // SPEC friction + closed-throttle pumping over crank inertia
          rpm = Math.max(0, E.stopRpm); rpmTau = 0.03;
          if (E.stopRpm <= 25) { E.state = 'off'; rpm = 0; v.clack(t, true); }
        }
        if (E.state === 'off' || E.state === 'priming') { rpm = 0; comb = 0; starter = 0; load = 0; }
        // ── overrun, pops, limiter, shifts ──
        const lifting = E.state === 'running' && !(E.blip && t - E.blip.t0 < E.blip.rise);
        if (E.lastThr >= 0.06 && thr < 0.06) E.liftT = t;
        E.lastThr = thr;
        E.popBump *= Math.exp(-dt / 0.45);
        const modeP = MODE_POPS[dm] !== undefined ? MODE_POPS[dm] : 0.8;
        let pops = 0;
        if (lifting && load < 0.06 && rpm > 2300) pops = modeP * (0.25 + 0.75 * sstep(2300, 7000, rpm)) * (0.2 + 0.8 * Math.exp(-(t - E.liftT) / 1.4));
        pops = clamp(pops + E.popBump * modeP, 0, 1);
        const launch = !!s.launchActive && kmh < 3 && thr > 0.7;
        // launch control holds the revs with the throttle (a steady roar + light crackle), not with the fuel-cut limiter
        const limiter = E.state === 'running' && (s.limiter === true || (rpm >= LIMIT - 50 && thr > 0.85));
        if (launch) pops = Math.max(pops, 0.2 * modeP);
        let gear = fin(s.gear, E.lastGear === null ? 1 : E.lastGear);
        let sev = fin(s.shiftEvent, 0);
        if (!sev && E.lastGear !== null && gear !== E.lastGear && gear > 0 && E.lastGear > 0) sev = gear > E.lastGear ? 1 : -1;
        E.lastGear = gear;
        if (sev && t - E.lastShiftT > 0.06 && E.state === 'running') {
          E.lastShiftT = t;
          paddleClick(t);
          if (sev > 0) {
            if (load > 0.45 && rpm > 3800) { // ignition-cut upshift: retarded spark, late burn → crack
              const cd = dm === 'WET' ? 0.05 : dm === 'SPORT' ? 0.045 : 0.036;
              v.cut(t, cd); v.crack(t + cd * 0.6);
            }
          } else { // rev-matched downshift: throttle blip + crackle
            E.shiftBlipUntil = t + 0.1; E.popBump = Math.max(E.popBump, 0.55);
          }
        }
        // ── doppler ──
        const cock = st.listener.mode === 'cockpit';
        const dop = cock ? 1 : clamp(343 / (343 + st.listener.radialVelocity), 0.7, 1.45);
        E.rpm = rpm; E.load = load;
        { // exhaust level law: low-load lift (idle presence) + steeper WOT rise with rpm (≈ +11 dB from 3,000 to 9,000)
          const lift = (1 - sstep(900, 3500, rpm)) * (3.5 + 7 * (1 - load)) * (E.state === 'running' || E.state === 'stopping' ? 1 : 0.45), slope = -5 * (1 - sstep(3000, 9000, rpm)) * load;
          const bark = E.flare ? 10 * Math.exp(-Math.max(0, t - E.flare.t0) / 0.5) : 0; // cold-start flare: the wake-up roar
          setT(N.engComp.gain, Math.pow(10, (lift + slope + bark) / 20), 0.03, t);
        }
        v.set({ rpm, load, combustion: comb, starter, limiter, pops, doppler: dop, rpmTau }, t, dt);
        // ── bypass valves: open with rpm/load, always open in RACE and beyond, open to let pops out ──
        const race = dm === 'RACE' || dm === 'CT OFF' || dm === 'ESC OFF';
        let valve = Math.max(sstep(race ? 2400 : 3000, race ? 3200 : 4000, rpm), thr > 0.7 ? sstep(1700, 2500, rpm) : 0, race ? 0.35 : 0, pops > 0.2 ? 0.7 : 0);
        if (dm === 'WET') valve *= 0.75;
        if (E.flare) valve = Math.max(valve, 0.9 * Math.exp(-Math.max(0, t - E.flare.t0) / 1.2)); // valves open for the start-up flare
        E.valve = valve;
        setT(N.vOpen.gain, valve * 1.0, 0.08, t); setT(N.vClosed.gain, (1 - valve) * 0.8, 0.08, t);
        // ── DCT gear whine + final drive (cockpit mostly) ──
        const running = E.state === 'running' && rpm > 300;
        const spdF = clamp(kmh / 60, 0, 1);
        if (gear >= 1 && gear <= 8 && running) {
          const z = GEAR_TEETH[gear] || 20, ratio = RATIOS[gear - 1] || 1.5;
          setT(N.gearW.o.frequency, rpm / 60 * z * dop, 0.015, t); setT(N.gearW2.o.frequency, rpm / 60 * z * 2 * dop, 0.015, t);
          setT(N.fdW.o.frequency, rpm / 60 / ratio * 11 * dop, 0.015, t);
          const gl = (0.25 + 0.75 * load) * spdF;
          setT(N.gearW.g.gain, 0.0035 * gl, 0.05, t); setT(N.gearW2.g.gain, 0.0012 * gl, 0.05, t); setT(N.fdW.g.gain, 0.0025 * gl, 0.05, t);
        } else if (gear === -1 && running) { // straight-cut reverse idler: the classic reverse whine
          setT(N.gearW.o.frequency, rpm / 60 * 17 * dop, 0.015, t); setT(N.gearW2.o.frequency, rpm / 60 * 34 * dop, 0.015, t);
          setT(N.fdW.o.frequency, rpm / 60 / RREV * 11 * dop, 0.015, t);
          const gl = clamp(kmh / 12, 0.2, 1) * (0.5 + 0.5 * load);
          setT(N.gearW.g.gain, 0.012 * gl, 0.05, t); setT(N.gearW2.g.gain, 0.004 * gl, 0.05, t); setT(N.fdW.g.gain, 0.003 * gl, 0.05, t);
        } else { setT(N.gearW.g.gain, 0, 0.05, t); setT(N.gearW2.g.gain, 0, 0.05, t); setT(N.fdW.g.gain, 0, 0.05, t); }
        // ── front e-axle: motor speed ∝ road speed; electrical order 8, slot harmonic 24, inverter band ──
        const motorHz = mps / (2 * Math.PI * RF) * MRATIO; // motor rev/s
        const mkw = Math.abs(fin(s.motorPowerKw, 0));
        const eCut = 1 - sstep(ECUT - 15, ECUT + 5, kmh);
        const eLvl = (eOnly ? 2 : 0.4) * eCut * clamp(mps / 1.5, 0, 1) * (0.25 + clamp(mkw / 150, 0, 1.2)) * (E.state === 'running' ? 0.6 : 1);
        setT(N.em1.o.frequency, Math.max(20, motorHz * 8) * dop, 0.02, t); setT(N.em2.o.frequency, Math.max(20, motorHz * 24) * dop, 0.02, t); setT(N.em3.o.frequency, Math.max(20, motorHz * 4) * dop, 0.02, t);
        setT(N.em1.g.gain, 0.03 * eLvl, 0.05, t); setT(N.em2.g.gain, 0.008 * eLvl * clamp(1.4 - motorHz * 24 / 6000, 0.1, 1), 0.05, t); setT(N.em3.g.gain, 0.014 * eLvl, 0.05, t);
        // ── tyres ──
        const wheels = Array.isArray(s.wheels) ? s.wheels : [];
        let onKerb = 0, onGravel = 0, onGrass = 0, grounded = 0;
        for (let w = 0; w < 4; w++) {
          const wh = wheels[w] || {}, ty = N.tyres[w];
          const g = wh.grounded !== false;
          if (g) grounded++;
          const surf = wh.surface || 'asphalt';
          if (g && surf === 'kerb') onKerb++; if (g && surf === 'gravel') onGravel++; if (g && surf === 'grass') onGrass++;
          const sk = clamp(fin(wh.skid, 0), 0, 1);
          const sf = surf === 'grass' || surf === 'gravel' ? 0.03 : surf === 'kerb' ? 0.8 : surf === 'concrete' ? 1.15 : 1;
          const ld = clamp(fin(wh.load, 4000) / 4000, 0.3, 1.8);
          T.wob[w] += (E.rnd() - 0.5) * 60 * Math.sqrt(dt * 60); T.wob[w] *= 0.96;
          const f1 = clamp(680 + 460 * sk + 80 * Math.sqrt(ld) + T.wob[w] + 40 * Math.sin(T.time * (5.3 + w * 1.7)), 300, 3000);
          setT(ty.b1.frequency, f1, 0.03, t); setT(ty.b2.frequency, f1, 0.03, t); setT(ty.h1.frequency, f1 * 2.07, 0.03, t);
          const a = g ? Math.pow(sk, 1.3) * clamp(mps / 5, 0, 1) * sf * (0.7 + 0.3 * ld) * 1.3 : 0;
          setT(ty.g.gain, a, 0.035, t);
        }
        const gnd = grounded / 4, tun = st.tunnelKmh, rollK = Math.max(kmh, tun); // Galleria: tyres turn on the rolling road
        setT(N.rollLP.frequency, 220 + 6.5 * rollK, 0.1, t);
        setT(N.rollG.gain, Math.max(gnd, tun > 0 ? 1 : 0) * 0.1 * Math.pow(clamp(rollK / 150, 0, 2.3), 1.1), 0.08, t);
        setT(N.kerbOsc.frequency, clamp(mps / 0.9, 1, 120), 0.05, t);
        setT(N.kerbG.gain, (onKerb / 4) * clamp(kmh / 60, 0, 1.5) * 0.45, 0.03, t);
        setT(N.gravelG.gain, (onGravel / 4) * clamp(kmh / 50, 0, 1.5) * 0.9, 0.05, t);
        setT(N.gravel.playbackRate, clamp(mps / 12, 0.3, 3), 0.1, t);
        setT(N.grassG.gain, (onGrass / 4) * clamp(kmh / 60, 0, 1.5) * 0.25, 0.05, t);
        // ── wind / air brake ──
        const am = (s.aero && s.aero.mode) || 'LD';
        const af = am === 'AB' ? 1.5 : am === 'HD' ? 1.12 : 0.92, wk = Math.max(kmh, tun);
        const q = Math.max(Math.pow(kmh / 300, 2), 0.5 * Math.pow(tun / 300, 2)); // tunnel: listener sits in the control room
        setT(N.windBP.frequency, 260 + 7.5 * wk, 0.1, t);
        setT(N.windG.gain, 0.34 * q * af, 0.1, t);
        setT(N.buffG.gain, (am === 'AB' ? 0.5 : 0.08) * q, 0.08, t);
        // active aero: hydraulic hum + carbon clunk on every mode change (AB = faster, harder snap)
        if (s.aero && s.aero.mode) {
          if (E.lastAero && am !== E.lastAero && t - E.lastActT > 0.12) { playActuator(am === 'AB' ? 'ab' : 'wing', t); E.lastActT = t; }
          E.lastAero = am;
        }
        // launch control: structure-borne boom while the revs are held, released with the car
        const armed = !!s.launchActive && kmh < 3 && E.state === 'running';
        if (E.launchWas && !armed && E.state === 'running' && thr > 0.5) { // launch: clutch bite → driveline wind-up thump
          const bg = N.boomG.gain; bg.cancelScheduledValues(t); bg.setValueAtTime(0.09, t); bg.setTargetAtTime(0, t + 0.05, 0.22);
          N.boom.frequency.cancelScheduledValues(t); N.boom.frequency.setValueAtTime(52, t); N.boom.frequency.setTargetAtTime(34, t, 0.25);
        } else if (armed || !E.launchWas) setT(N.boomG.gain, armed ? 0.05 * clamp(thr, 0, 1) : 0, armed ? 0.15 : 0.35, t);
        if (armed) { setT(N.boom.frequency, 38 + rpm / 600, 0.1, t); setT(N.boom2.frequency, 60 + rpm / 400, 0.1, t); }
        E.launchWas = armed;
      },
      // ── extras (not required by the contract) ──
      get engineState() { return E.state; },
      get rpm() { return E.rpm; },
      get load() { return E.load; },
      get ready() { return st.ready; },
      get context() { return st.ctx; },
      setAutoStart(b) { st.autoStart = !!b; },
      meter() {
        const an = st.N && st.N.an; if (!an) return { rms: 0, peak: 0 };
        const a = new Float32Array(an.fftSize); an.getFloatTimeDomainData(a);
        let s2 = 0, pk = 0; for (let i = 0; i < a.length; i++) { const x = a[i]; s2 += x * x; if (Math.abs(x) > pk) pk = Math.abs(x); }
        return { rms: Math.sqrt(s2 / a.length), peak: pk };
      },
      debug() {
        return { ctx: st.ctx ? st.ctx.state : 'none', sampleRate: st.ctx ? st.ctx.sampleRate : 0, voice: st.voice ? st.voice.kind : 'none', engine: E.state, rpm: Math.round(E.rpm), load: +E.load.toFixed(2), valve: +E.valve.toFixed(2), env: st.env, listener: Object.assign({}, st.listener), enabled: st.enabled, volume: st.volume };
      },
    };
    if (typeof window !== 'undefined') prepare(PREP_FS);
    return api;
  }

  return { createAudio, prepare, IR_PRESETS: Object.keys(IRS) };
})();
