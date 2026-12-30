/**
 * Synth engine helpers: portamento law, filter-section planning, LFO routing and voice-stealing priority.
 *
 * Notes on what is NOT re-implemented here: the oscillators of the native synth path are Web Audio OscillatorNodes,
 * which are already band-limited by the browser (PeriodicWave tables, no naive-waveform aliasing), and the filters
 * are BiquadFilterNodes with exact RBJ coefficients and sample-accurate AudioParam automation. Re-implementing them
 * in JavaScript would add risk without a quality gain. What was missing around them is implemented below.
 */

import type { SynthParams } from '../types/synth';
import { BUTTERWORTH4_Q_LINEAR, linearQToDb } from './biquadUtil';

// -------------------------------------------------------------------------------------------------
// Portamento
// -------------------------------------------------------------------------------------------------

/** Glide control (0..1) -> time in seconds: 0 = off, then exponential from ~20 ms to ~1.2 s. */
export function glideTimeSec(glide: number | undefined): number {
  const g = Math.max(0, Math.min(1, glide ?? 0));
  if (g < 0.005) return 0;
  return 0.02 * Math.pow(60, g);
}

// -------------------------------------------------------------------------------------------------
// Filter sections
// -------------------------------------------------------------------------------------------------

export interface FilterSectionPlan {
  type: 'lowpass' | 'highpass' | 'bandpass';
  /** Value for the BiquadFilterNode.Q AudioParam (dB for low/high-pass, linear for band-pass). */
  qParam: number;
}

/**
 * LP24 / HP24 are true 4th-order (24 dB/oct) filters made of two biquad sections using the 4th-order Butterworth
 * pole Q values (0.541 / 1.307); the user resonance raises the Q of the upper pole pair, like an analog filter.
 * LP12 / BP12 are one section. `resonance` is a LINEAR Q (the SynthParams range 0.5..18).
 */
export function planSynthFilter(filterType: SynthParams['filterType'] | undefined, resonance: number): FilterSectionPlan[] {
  const res = Math.max(0.5, Math.min(18, Number.isFinite(resonance) ? resonance : 1.2));
  switch (filterType) {
    case 'LP24':
      return [
        { type: 'lowpass', qParam: linearQToDb(BUTTERWORTH4_Q_LINEAR[0]) },
        { type: 'lowpass', qParam: linearQToDb(Math.max(BUTTERWORTH4_Q_LINEAR[1], res)) },
      ];
    case 'HP24':
      return [
        { type: 'highpass', qParam: linearQToDb(BUTTERWORTH4_Q_LINEAR[0]) },
        { type: 'highpass', qParam: linearQToDb(Math.max(BUTTERWORTH4_Q_LINEAR[1], res)) },
      ];
    case 'BP12':
      return [{ type: 'bandpass', qParam: res }];
    case 'LP12':
    default:
      return [{ type: 'lowpass', qParam: linearQToDb(Math.max(0.5, res)) }];
  }
}

// -------------------------------------------------------------------------------------------------
// LFO routing
// -------------------------------------------------------------------------------------------------

export interface LfoPlan {
  active: boolean;
  rateHz: number;
  /** Peak pitch deviation in cents. */
  pitchCents: number;
  /** Peak filter-cut-off deviation in cents (1200 = one octave). */
  filterCents: number;
  shape: 'sine' | 'triangle' | 'square' | 'sampleHold';
}

export const LFO_MAX_PITCH_CENTS = 100;
export const LFO_MAX_FILTER_CENTS = 2400;

export function planSynthLfo(syn: Pick<SynthParams, 'lfoWaveform' | 'lfoDest' | 'lfoRate' | 'lfoAmount'>): LfoPlan {
  const dest = syn.lfoDest ?? 'Off';
  const amount = Math.max(0, Math.min(1, syn.lfoAmount ?? 0));
  const rateHz = Math.max(0.05, Math.min(20, syn.lfoRate ?? 4));
  const toPitch = dest === 'Pitch' || dest === 'Both';
  const toFilter = dest === 'Filter' || dest === 'Both';
  const shape: LfoPlan['shape'] =
    syn.lfoWaveform === 'Triangle'
      ? 'triangle'
      : syn.lfoWaveform === 'Square'
        ? 'square'
        : syn.lfoWaveform === 'S&H'
          ? 'sampleHold'
          : 'sine';
  const active = dest !== 'Off' && amount > 0.001;
  return {
    active,
    rateHz,
    // squared law: fine control at low amounts
    pitchCents: toPitch ? LFO_MAX_PITCH_CENTS * amount * amount : 0,
    filterCents: toFilter ? LFO_MAX_FILTER_CENTS * amount * amount : 0,
    shape,
  };
}

export interface VibratoPlan {
  active: boolean;
  rateHz: number;
  /** Depth in cents when fully engaged (for 'Wheel' this is the depth at wheel = 1). */
  depthCents: number;
  /** Seconds before the vibrato starts fading in ('Delay' mode). */
  delaySec: number;
  fadeSec: number;
  wheelControlled: boolean;
}

export function planSynthVibrato(vibrato: SynthParams['vibrato'] | undefined): VibratoPlan {
  switch (vibrato) {
    case 'On':
      return { active: true, rateHz: 5.4, depthCents: 18, delaySec: 0, fadeSec: 0.05, wheelControlled: false };
    case 'Delay':
      return { active: true, rateHz: 5.4, depthCents: 20, delaySec: 0.35, fadeSec: 0.6, wheelControlled: false };
    case 'Wheel':
      return { active: true, rateHz: 5.4, depthCents: 40, delaySec: 0, fadeSec: 0.05, wheelControlled: true };
    default:
      return { active: false, rateHz: 5.4, depthCents: 0, delaySec: 0, fadeSec: 0, wheelControlled: false };
  }
}

/** One cycle of stepped random values for the S&H LFO (deterministic). Stored as a looping 1-second buffer. */
export function renderSampleHoldSamples(sampleRate: number, steps = 8): Float32Array {
  const len = Math.max(steps, Math.floor(sampleRate));
  const out = new Float32Array(len);
  let seed = 0x6d2b79f5;
  const values: number[] = [];
  for (let i = 0; i < steps; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    values.push((seed / 0xffffffff) * 2 - 1);
  }
  // avoid a jump at the loop point being identical to the first value
  const per = len / steps;
  for (let i = 0; i < len; i++) out[i] = values[Math.min(steps - 1, Math.floor(i / per))];
  return out;
}

// -------------------------------------------------------------------------------------------------
// Voice stealing
// -------------------------------------------------------------------------------------------------

export interface StealCandidate {
  note: number;
  /** Key physically released but the voice is still sounding because of the sustain pedal. */
  sustained: boolean;
  velocity: number;
  startedAtMs: number;
}

/**
 * Chooses which active voice to steal. Priority (steal first -> last):
 *   1. a pedal-held voice of the SAME note (it is being re-struck anyway)
 *   2. pedal-held voices, oldest/quietest first
 *   3. held voices in the middle of the sounding range, quietest then oldest
 *      (the lowest and highest sounding notes - bass line and melody - are protected)
 *   4. whatever is oldest
 * A voice younger than `minAgeMs` is only stolen when nothing else is available, so rapid trills never kill
 * the notes that were just played.
 */
export function pickVoiceToSteal(
  voices: readonly StealCandidate[],
  incomingNote: number,
  nowMs: number,
  minAgeMs = 60
): number {
  if (voices.length === 0) return -1;
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of voices) {
    lo = Math.min(lo, v.note);
    hi = Math.max(hi, v.note);
  }
  const score = (v: StealCandidate): number => {
    const age = Math.max(0, nowMs - v.startedAtMs);
    const young = age < minAgeMs;
    let s = 0;
    if (v.sustained && v.note === incomingNote) s = 0;
    else if (v.sustained) s = 100 - Math.min(40, age / 100) + v.velocity * 0.1;
    else {
      const protectedEdge = v.note === lo || v.note === hi;
      s = 1000 + (protectedEdge ? 1000 : 0) + v.velocity * 2 - Math.min(400, age / 10);
    }
    if (young) s += 100000;
    return s;
  };
  let best = 0;
  let bestScore = Infinity;
  voices.forEach((v, i) => {
    const sc = score(v);
    if (sc < bestScore) {
      bestScore = sc;
      best = i;
    }
  });
  return best;
}
