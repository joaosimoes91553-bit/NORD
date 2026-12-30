/**
 * Organ engine building blocks (tonewheel-style additive voice, scanner vibrato/chorus, rotary speaker).
 *
 * Everything here is a generic, documented organ model. It is NOT a measured reproduction of any
 * particular Hammond, Vox, Farfisa or Nord instrument. Constants that are approximations are marked.
 *
 * Real-time safety: the voice math (harmonic tables, click buffers) runs when a note is triggered or a
 * setting changes and is cached; the rotary/vibrato effects are static Web Audio graphs driven by
 * AudioParam automation, so no JavaScript runs on the audio thread while sound is playing.
 */

import type { OrganParams } from '../types/synth';
import { BUTTERWORTH_Q_DB } from './biquadUtil';

/** Harmonic number (relative to the 16' fundamental) of each of the nine drawbars. */
export const DRAWBAR_HARMONICS = [1, 3, 2, 4, 6, 8, 10, 12, 16] as const;

/** Hammond-style drawbars are marked 0..8 and attenuate in ~3 dB steps (8 = full level). */
export const DRAWBAR_DB_PER_STEP = 3;

export function drawbarGain(position: number): number {
  const p = Math.max(0, Math.min(8, Math.round(position)));
  if (p <= 0) return 0;
  return Math.pow(10, (-DRAWBAR_DB_PER_STEP * (8 - p)) / 20);
}

/**
 * Highest tonewheel frequency of a tonewheel generator is ~7 kHz; harmonics that would exceed it are
 * folded down an octave (this is how real tonewheel organs keep the top octaves from going silent).
 * The lowest wheel is ~32 Hz, so the 16' component of the lowest keys is folded up.
 */
export const TONEWHEEL_TOP_HZ = 7040;
export const TONEWHEEL_BOTTOM_HZ = 32.0;

export interface OrganHarmonicTable {
  /** Amplitude per harmonic index (index 1..16 used, 0 unused). */
  amps: Float32Array;
  /** Stable key used for PeriodicWave caching. */
  signature: string;
}

const MODEL_VOICING: Record<OrganParams['model'], (idx: number) => number> = {
  B3: () => 1,
  'B3 Bass': (idx) => (idx <= 2 ? 1.4 : 1),
  Vox: (idx) => (idx >= 4 ? 1.25 : 1),
  Farfisa: (idx) => (idx >= 3 ? 1.35 : 1),
  Pipe: (idx) => (idx === 0 ? 1.3 : 1),
  'Pipe 1': (idx) => (idx === 0 ? 1.3 : 1),
  'Pipe 2': (idx) => (idx === 0 ? 1.3 : 1),
};

/** Crosstalk between tonewheel generators (approximation: about -52 dB per active neighbour). */
export const TONEWHEEL_LEAKAGE = 0.0025;

/**
 * Builds the harmonic table for a note: drawbar levels on a 3 dB/step law, model voicing, octave
 * fold-back at the generator limits, optional 1' mute while percussion is active (as on real organs),
 * and tonewheel leakage.
 */
export function computeOrganHarmonics(
  org: Pick<OrganParams, 'model' | 'drawbars'>,
  noteFreqHz: number,
  options: { mute1Foot?: boolean } = {}
): OrganHarmonicTable {
  const amps = new Float32Array(17);
  const baseHz = noteFreqHz * 0.5; // 16' fundamental
  const voicing = MODEL_VOICING[org.model] ?? MODEL_VOICING.B3;
  let leakSource = 0;
  org.drawbars.forEach((level, idx) => {
    if (options.mute1Foot && idx === 8) return;
    let gain = drawbarGain(level);
    if (gain <= 0) return;
    gain *= voicing(idx);
    let h = DRAWBAR_HARMONICS[idx];
    let f = baseHz * h;
    // fold-back at the top of the generator
    let guard = 0;
    while (f > TONEWHEEL_TOP_HZ && guard++ < 4 && h % 2 === 0) {
      h /= 2;
      f /= 2;
    }
    // fold-up for the lowest wheel (only meaningful for the 16' drawbar)
    guard = 0;
    while (f < TONEWHEEL_BOTTOM_HZ && guard++ < 2) {
      h *= 2;
      f *= 2;
    }
    if (h > 16 || !Number.isInteger(h)) return;
    amps[h] += gain;
    leakSource += gain;
  });
  // leakage: every other tonewheel "bleeds" a little into harmonics that drawbars did not select
  if (leakSource > 0) {
    for (const h of DRAWBAR_HARMONICS) {
      if (amps[h] === 0) amps[h] += leakSource * TONEWHEEL_LEAKAGE;
    }
  }
  // keep the overall loudness predictable when many drawbars are pulled (RMS-style compensation)
  let sumSq = 0;
  for (let h = 1; h <= 16; h++) sumSq += amps[h] * amps[h];
  const norm = sumSq > 0 ? 1 / Math.max(1, Math.sqrt(sumSq)) : 1;
  for (let h = 1; h <= 16; h++) amps[h] *= norm;

  const signature = `${org.model}|${Array.from(amps)
    .map((a) => a.toFixed(4))
    .join(',')}`;
  return { amps, signature };
}

export interface OrganPercussionPlan {
  enabled: boolean;
  harmonicMultiplier: number; // relative to the played note (8')
  decaySec: number;
  levelRatio: number; // relative to the key level
}

/**
 * Hammond-style percussion: triggers only on the first key of a legato phrase (no other key held),
 * 2nd (4') or 3rd (2-2/3') harmonic, FAST ~0.2 s / SLOW ~0.6 s decay, SOFT ~ -6 dB vs NORMAL.
 * (Decay times and level ratios are typical values, not measured from a specific unit.)
 */
export function planOrganPercussion(
  org: Pick<OrganParams, 'percussion' | 'percFast' | 'percSoft'>,
  otherKeysHeld: number
): OrganPercussionPlan {
  const on = org.percussion !== 'Off';
  const triggered = on && otherKeysHeld <= 0;
  return {
    enabled: triggered,
    harmonicMultiplier: org.percussion === '3rd' ? 3 : 2,
    decaySec: org.percFast ? 0.2 : 0.6,
    levelRatio: org.percSoft ? 0.5 : 1.0,
  };
}

/** True when the 1' drawbar must be silenced because percussion is selected (real-organ behaviour). */
export function percussionMutesOneFoot(org: Pick<OrganParams, 'percussion'>): boolean {
  return org.percussion !== 'Off';
}

/** Volume trim applied when percussion is on (real organs drop the drawbar level ~ -3 dB). */
export const PERCUSSION_DRAWBAR_TRIM = 0.7;

// -------------------------------------------------------------------------------------------------
// Key click
// -------------------------------------------------------------------------------------------------

const KEY_CLICK_CACHE = new WeakMap<BaseAudioContext, AudioBuffer>();

/**
 * A short (~6 ms), band-limited noise transient (energy centred in the ~1-5 kHz region) shaped with a fast
 * exponential decay. Deterministic so every key click has the same character.
 */
export function renderKeyClickSamples(sampleRate: number): Float32Array {
  const len = Math.max(32, Math.floor(sampleRate * 0.006));
  const out = new Float32Array(len);
  let seed = 0x2468ace1;
  let lpA = 0;
  let lpB = 0;
  let lpC = 0;
  const alpha = 1 - Math.exp((-2 * Math.PI * 4200) / sampleRate); // ~4.2 kHz, 3 poles (18 dB/oct)
  const hpR = Math.exp((-2 * Math.PI * 900) / sampleRate); // ~0.9 kHz high-pass
  let hx1 = 0;
  let hy1 = 0;
  for (let i = 0; i < len; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const white = (seed / 0xffffffff) * 2 - 1;
    lpA += alpha * (white - lpA);
    lpB += alpha * (lpA - lpB);
    lpC += alpha * (lpB - lpC);
    const hp = hpR * (hy1 + lpC - hx1);
    hx1 = lpC;
    hy1 = hp;
    const env = Math.exp((-i / len) * 6.5);
    const fadeIn = Math.min(1, (i + 1) / 6);
    out[i] = hp * env * fadeIn;
  }
  let pk = 1e-9;
  for (let i = 0; i < len; i++) pk = Math.max(pk, Math.abs(out[i]));
  for (let i = 0; i < len; i++) out[i] /= pk;
  out[len - 1] = 0;
  return out;
}

export function getKeyClickBuffer(ctx: BaseAudioContext): AudioBuffer {
  const cached = KEY_CLICK_CACHE.get(ctx);
  if (cached) return cached;
  const samples = renderKeyClickSamples(ctx.sampleRate);
  const buf = ctx.createBuffer(1, samples.length, ctx.sampleRate);
  buf.getChannelData(0).set(samples);
  KEY_CLICK_CACHE.set(ctx, buf);
  return buf;
}

/** Key-click loudness relative to the voice peak (0..1 user amount). */
export function keyClickLevel(keyClick: number, velocityNorm: number): number {
  const k = Math.max(0, Math.min(1, keyClick));
  return k * k * 0.5 * (0.7 + 0.3 * Math.max(0, Math.min(1, velocityNorm)));
}

// -------------------------------------------------------------------------------------------------
// Scanner vibrato / chorus
// -------------------------------------------------------------------------------------------------

export const SCANNER_RATE_HZ = 6.85; // approximate scanner frequency

/** Peak delay deviation (seconds) for V1/V2/V3 (approximate: ~0.3 % / 0.6 % / 1.0 % pitch deviation at 6.85 Hz). */
export function scannerDepthSec(mode: NonNullable<OrganParams['vibratoMode']>): number {
  const level = mode.endsWith('3') ? 3 : mode.endsWith('2') ? 2 : 1;
  const pitchDev = level === 3 ? 0.01 : level === 2 ? 0.006 : 0.003;
  return pitchDev / (2 * Math.PI * SCANNER_RATE_HZ);
}

// -------------------------------------------------------------------------------------------------
// Rotary speaker (Leslie-style)
// -------------------------------------------------------------------------------------------------

export interface RotarySpec {
  crossoverHz: number;
  hornSlowHz: number;
  hornFastHz: number;
  drumSlowHz: number;
  drumFastHz: number;
  hornAccelTc: number; // seconds (time constant of speed change)
  drumAccelTc: number;
  hornRadiusM: number;
  drumRadiusM: number;
  hornAmDepth: number;
  drumAmDepth: number;
}

/** Typical two-rotor cabinet values (approximate; real cabinets differ). */
export const DEFAULT_ROTARY: RotarySpec = {
  crossoverHz: 800,
  hornSlowHz: 0.83,
  hornFastHz: 6.7,
  drumSlowHz: 0.67,
  drumFastHz: 5.9,
  hornAccelTc: 0.35,
  drumAccelTc: 1.4,
  hornRadiusM: 0.17,
  drumRadiusM: 0.2,
  hornAmDepth: 0.45,
  drumAmDepth: 0.28,
};

const SPEED_OF_SOUND = 343;
export const ROTARY_OUTPUT_TRIM = 0.8;

/** Peak doppler delay deviation in seconds for a rotor radius. */
export function rotaryDopplerDelaySec(radiusM: number): number {
  return radiusM / SPEED_OF_SOUND;
}

export function rotorTargetHz(rotor: 'horn' | 'drum', speed: OrganParams['rotarySpeed'], spec = DEFAULT_ROTARY): number {
  if (rotor === 'horn') return speed === 'Fast' ? spec.hornFastHz : speed === 'Slow' ? spec.hornSlowHz : 0;
  return speed === 'Fast' ? spec.drumFastHz : speed === 'Slow' ? spec.drumSlowHz : 0;
}

export interface OrganBus {
  input: AudioNode;
  output: AudioNode;
  /** Applies vibrato/chorus and rotary settings. Safe to call repeatedly. */
  update: (org: OrganParams | undefined) => void;
  /** Peak rotor speeds currently targeted, exposed for diagnostics/tests. */
  getRotorTargets: () => { hornHz: number; drumHz: number };
  dispose: () => void;
}

interface LfoPair {
  sin: OscillatorNode;
  cos: OscillatorNode;
}

function makeCosineWave(ctx: BaseAudioContext): PeriodicWave {
  return ctx.createPeriodicWave(new Float32Array([0, 1]), new Float32Array([0, 0]), {
    disableNormalization: true,
  });
}

/**
 * Builds the per-layer organ effects bus:
 *   input -> scanner vibrato/chorus -> rotary speaker -> output
 * Each section is a complete passthrough when disabled and its oscillators are stopped (no idle CPU).
 */
export function createOrganBus(ctx: BaseAudioContext, spec: RotarySpec = DEFAULT_ROTARY): OrganBus {
  const input = ctx.createGain();
  const output = ctx.createGain();

  // ---------------- scanner vibrato / chorus ----------------
  const scanIn = ctx.createGain();
  const scanDry = ctx.createGain();
  const scanWet = ctx.createGain();
  const scanDelay = ctx.createDelay(0.02);
  const scanDepth = ctx.createGain();
  const scanOut = ctx.createGain();
  const SCAN_BASE_DELAY = 0.0035;
  scanDelay.delayTime.value = SCAN_BASE_DELAY;
  scanDepth.gain.value = 0;
  scanDry.gain.value = 1;
  scanWet.gain.value = 0;
  scanIn.connect(scanDry);
  scanIn.connect(scanDelay);
  scanDelay.connect(scanWet);
  scanDry.connect(scanOut);
  scanWet.connect(scanOut);
  scanDepth.connect(scanDelay.delayTime);
  let scanLfo: OscillatorNode | null = null;
  const stopScanLfo = () => {
    if (!scanLfo) return;
    try {
      scanLfo.stop();
      scanLfo.disconnect();
    } catch {
      // ignore
    }
    scanLfo = null;
  };
  const ensureScanLfo = () => {
    if (scanLfo) return scanLfo;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = SCANNER_RATE_HZ;
    osc.connect(scanDepth);
    osc.start();
    scanLfo = osc;
    return osc;
  };

  // ---------------- rotary speaker ----------------
  const rotIn = ctx.createGain();
  // Two coherent virtual mics can sum to ~+1.6 dB on one channel at low frequencies; the trim keeps worst-case rotary gain near +1 dB.
  const rotOut = ctx.createGain();
  rotOut.gain.value = ROTARY_OUTPUT_TRIM;
  // 4th-order Linkwitz-Riley crossover (two cascaded 2nd-order Butterworth sections per branch) sums flat.
  const makeLR = (type: 'lowpass' | 'highpass') => {
    const a = ctx.createBiquadFilter();
    const b = ctx.createBiquadFilter();
    for (const f of [a, b]) {
      f.type = type;
      f.frequency.value = spec.crossoverHz;
      f.Q.value = BUTTERWORTH_Q_DB; // Butterworth sections (lowpass/highpass Q is in dB) -> exact LR4 sum
    }
    a.connect(b);
    return { first: a, last: b };
  };
  const lowBand = makeLR('lowpass');
  const highBand = makeLR('highpass');
  rotIn.connect(lowBand.first);
  rotIn.connect(highBand.first);

  interface Rotor {
    lfo: LfoPair | null;
    dopplerL: DelayNode;
    dopplerR: DelayNode;
    dopplerDepthL: GainNode;
    dopplerDepthR: GainNode;
    amL: GainNode;
    amR: GainNode;
    amDepthL: GainNode;
    amDepthR: GainNode;
    cosShape: PeriodicWave;
  }
  const cosWave = makeCosineWave(ctx);

  const buildRotor = (source: AudioNode, radiusM: number, amDepth: number): Rotor => {
    const dopplerPeak = rotaryDopplerDelaySec(radiusM) * 0.5;
    const baseDelay = dopplerPeak + 0.0004;
    const mkMic = (pan: number) => {
      const delay = ctx.createDelay(0.02);
      delay.delayTime.value = baseDelay;
      const dDepth = ctx.createGain();
      dDepth.gain.value = dopplerPeak;
      const am = ctx.createGain();
      am.gain.value = 1 - amDepth * 0.5; // mean level; the LFO swings it by +-amDepth/2
      // Negative depth: the signal is loudest when the rotor is closest to the mic (minimum delay).
      const aDepth = ctx.createGain();
      aDepth.gain.value = -amDepth * 0.5;
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      dDepth.connect(delay.delayTime);
      aDepth.connect(am.gain);
      source.connect(delay);
      delay.connect(am);
      am.connect(panner);
      panner.connect(rotOut);
      return { delay, dDepth, am, aDepth };
    };
    // two virtual microphones 90 degrees apart (one cos, one sin LFO), panned left / right ->
    // the rotation is heard as a moving stereo image as well as doppler + amplitude modulation.
    const micL = mkMic(-0.85);
    const micR = mkMic(0.85);
    return {
      lfo: null,
      dopplerL: micL.delay,
      dopplerR: micR.delay,
      dopplerDepthL: micL.dDepth,
      dopplerDepthR: micR.dDepth,
      amL: micL.am,
      amR: micR.am,
      amDepthL: micL.aDepth,
      amDepthR: micR.aDepth,
      cosShape: cosWave,
    };
  };
  const horn = buildRotor(highBand.last, spec.hornRadiusM, spec.hornAmDepth);
  const drum = buildRotor(lowBand.last, spec.drumRadiusM, spec.drumAmDepth);

  const ensureRotorLfo = (r: Rotor): LfoPair => {
    if (r.lfo) return r.lfo;
    const s = ctx.createOscillator();
    s.type = 'sine';
    const c = ctx.createOscillator();
    c.setPeriodicWave(r.cosShape);
    s.frequency.value = 0.01;
    c.frequency.value = 0.01;
    // mic L follows cos, mic R follows sin (90 degrees apart); both modulate delay and amplitude
    c.connect(r.dopplerDepthL);
    c.connect(r.amDepthL);
    s.connect(r.dopplerDepthR);
    s.connect(r.amDepthR);
    s.start();
    c.start();
    r.lfo = { sin: s, cos: c };
    return r.lfo;
  };
  const stopRotorLfo = (r: Rotor) => {
    if (!r.lfo) return;
    for (const o of [r.lfo.sin, r.lfo.cos]) {
      try {
        o.stop();
        o.disconnect();
      } catch {
        // ignore
      }
    }
    r.lfo = null;
  };
  const setRotorSpeed = (r: Rotor, hz: number, tc: number) => {
    const lfo = ensureRotorLfo(r);
    const now = ctx.currentTime;
    for (const o of [lfo.sin, lfo.cos]) {
      try {
        o.frequency.cancelScheduledValues(now);
        o.frequency.setValueAtTime(Math.max(0.01, o.frequency.value), now);
        // exponential-looking acceleration / deceleration like a heavy rotor
        o.frequency.setTargetAtTime(Math.max(0.01, hz), now, tc);
      } catch {
        // ignore
      }
    }
  };

  // ---------------- wiring state ----------------
  let scanOn = false;
  let rotOn = false;
  let hornHz = 0;
  let drumHz = 0;
  let lastCompleteWiring = '';
  let rotDetachTimer: ReturnType<typeof setTimeout> | null = null;

  const wire = (scan: boolean, rot: boolean) => {
    const sig = `${scan ? 1 : 0}${rot ? 1 : 0}`;
    if (sig === lastCompleteWiring) return;
    lastCompleteWiring = sig;
    try {
      input.disconnect();
      scanOut.disconnect();
      rotOut.disconnect();
    } catch {
      // ignore
    }
    let tail: AudioNode = input;
    if (scan) {
      tail.connect(scanIn);
      tail = scanOut;
    }
    if (rot) {
      tail.connect(rotIn);
      tail = rotOut;
    }
    tail.connect(output);
  };

  const update = (org: OrganParams | undefined) => {
    const now = ctx.currentTime;
    const vibOn = Boolean(org?.vibratoOn);
    const speed = org && org.rotaryEnabled !== false ? org.rotarySpeed : 'Stop';
    const rotaryOn = speed !== 'Stop';

    // scanner vibrato / chorus
    if (vibOn && org) {
      const mode = org.vibratoMode ?? 'C3';
      const isChorus = mode.startsWith('C');
      const depth = scannerDepthSec(mode);
      ensureScanLfo();
      scanDepth.gain.setTargetAtTime(depth, now, 0.015);
      scanDelay.delayTime.setTargetAtTime(SCAN_BASE_DELAY, now, 0.015);
      // vibrato: 100 % scanned signal; chorus: dry + scanned (the classic "C" sound)
      scanDry.gain.setTargetAtTime(isChorus ? 0.707 : 0, now, 0.015);
      scanWet.gain.setTargetAtTime(isChorus ? 0.707 : 1, now, 0.015);
    } else {
      stopScanLfo();
      scanDry.gain.setTargetAtTime(1, now, 0.015);
      scanWet.gain.setTargetAtTime(0, now, 0.015);
    }
    scanOn = vibOn;

    // rotary speaker
    if (rotaryOn) {
      if (rotDetachTimer !== null) {
        clearTimeout(rotDetachTimer);
        rotDetachTimer = null;
      }
      hornHz = rotorTargetHz('horn', speed, spec);
      drumHz = rotorTargetHz('drum', speed, spec);
      setRotorSpeed(horn, hornHz, spec.hornAccelTc);
      setRotorSpeed(drum, drumHz, spec.drumAccelTc);
      rotOn = true;
    } else if (rotOn) {
      // "Stop": the rotors coast down before the effect is bypassed (no abrupt cut)
      setRotorSpeed(horn, 0.01, spec.hornAccelTc);
      setRotorSpeed(drum, 0.01, spec.drumAccelTc);
      hornHz = 0;
      drumHz = 0;
      rotDetachTimer = setTimeout(() => {
        rotDetachTimer = null;
        stopRotorLfo(horn);
        stopRotorLfo(drum);
        rotOn = false;
        wire(scanOn, false);
      }, 3200);
    }
    wire(scanOn, rotOn || rotaryOn);
  };

  wire(false, false);

  return {
    input,
    output,
    update,
    getRotorTargets: () => ({ hornHz, drumHz }),
    dispose: () => {
      if (rotDetachTimer !== null) clearTimeout(rotDetachTimer);
      stopScanLfo();
      stopRotorLfo(horn);
      stopRotorLfo(drum);
      try {
        input.disconnect();
        output.disconnect();
        scanOut.disconnect();
        rotOut.disconnect();
      } catch {
        // ignore
      }
    },
  };
}
