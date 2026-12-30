import { BUTTERWORTH_Q_DB } from './biquadUtil';

/**
 * Piano engine building blocks for the sample-based piano path.
 *
 * Honest scope: the .npno / SF2 / SFZ sources loaded by this app carry sustained strokes and velocity layers but
 * NO recorded release, key-off or pedal-resonance samples. Those behaviours are therefore reproduced with
 * documented ALGORITHMIC models (damper-style release times, a synthesized key-off thump, and a tuned
 * comb-bank sympathetic-resonance model). They are plausible and musical, but they are not recordings of a
 * specific piano and they are not the Nord Stage 4 algorithm (which is not public).
 *
 * Real-time safety: nothing here runs on the audio thread. The resonance bank is a static Web Audio graph that is
 * only re-parameterised (AudioParam ramps) when the pedal or the held keys change.
 */

// -------------------------------------------------------------------------------------------------
// Velocity layers: smooth cross-fade instead of a hard switch
// -------------------------------------------------------------------------------------------------

export interface VelocityLayerLike {
  velMin: number;
  velMax: number;
}

export interface VelocityBlend {
  primary: number;
  secondary: number | null;
  primaryWeight: number;
  secondaryWeight: number;
}

/** Full width (in MIDI velocity units) of the cross-fade window around each layer boundary. */
export const VELOCITY_XFADE_WIDTH = 12;

/**
 * Chooses one or two velocity layers (indices into `layers`) and equal-power weights.
 * Inside a layer, away from boundaries, the result is a single layer with weight 1.
 * Around a boundary the two neighbouring layers are cross-faded with a smoothstep + equal-power law, so
 * the timbre changes continuously with velocity instead of jumping.
 */
export function computeVelocityLayerBlend(
  layers: readonly VelocityLayerLike[],
  velocity: number,
  xfadeWidth = VELOCITY_XFADE_WIDTH
): VelocityBlend | null {
  if (layers.length === 0) return null;
  const vel = Math.max(1, Math.min(127, velocity));
  const order = layers
    .map((l, i) => ({ i, c: (l.velMin + l.velMax) * 0.5 }))
    .sort((a, b) => a.c - b.c)
    .map((o) => o.i);

  // layer that contains the velocity (or nearest centre)
  let k = order.findIndex((idx) => vel >= layers[idx].velMin && vel <= layers[idx].velMax);
  if (k < 0) {
    let best = Infinity;
    order.forEach((idx, pos) => {
      const d = Math.abs(vel - (layers[idx].velMin + layers[idx].velMax) * 0.5);
      if (d < best) {
        best = d;
        k = pos;
      }
    });
  }
  const single: VelocityBlend = { primary: order[k], secondary: null, primaryWeight: 1, secondaryWeight: 0 };
  if (order.length === 1) return single;

  const widthOf = (idx: number) => Math.max(1, layers[idx].velMax - layers[idx].velMin + 1);
  const tryBoundary = (lowPos: number): VelocityBlend | null => {
    if (lowPos < 0 || lowPos + 1 >= order.length) return null;
    const lo = order[lowPos];
    const hi = order[lowPos + 1];
    const boundary = (layers[lo].velMax + layers[hi].velMin) * 0.5;
    const half = Math.min(xfadeWidth * 0.5, 0.45 * widthOf(lo), 0.45 * widthOf(hi));
    if (half < 0.5) return null;
    if (vel < boundary - half || vel > boundary + half) return null;
    const t = (vel - (boundary - half)) / (2 * half);
    const s = t * t * (3 - 2 * t);
    const wHi = Math.sin((s * Math.PI) / 2);
    const wLo = Math.cos((s * Math.PI) / 2);
    return wLo >= wHi
      ? { primary: lo, secondary: hi, primaryWeight: wLo, secondaryWeight: wHi }
      : { primary: hi, secondary: lo, primaryWeight: wHi, secondaryWeight: wLo };
  };

  return tryBoundary(k) ?? tryBoundary(k - 1) ?? single;
}

// -------------------------------------------------------------------------------------------------
// Velocity -> timbre
// -------------------------------------------------------------------------------------------------

/**
 * Low-pass cut-off (Hz) that darkens soft notes the way a softer hammer strike excites fewer partials.
 * `amount` (0..1) is how much of the full effect to apply: sources that already contain several recorded
 * velocity layers need only a little (they already carry the timbre), single-layer sources need all of it.
 * Returns >= 19000 when the filter can be skipped.
 */
export function pianoVelocityCutoffHz(
  velocityNorm: number,
  midiNote: number,
  brightness: number,
  amount: number
): number {
  const v = Math.max(0, Math.min(1, velocityNorm));
  const b = Math.max(0, Math.min(1, Number.isFinite(brightness) ? brightness : 0.7));
  const fullOpen = 20000;
  // pp ~ 1.8 kHz .. ff ~ 17.8 kHz at middle C; treble keeps proportionally more brightness
  const base = 1800 + Math.pow(v, 1.1) * 16000;
  const registerLift = 1 + Math.max(0, midiNote - 60) / 60;
  const full = Math.min(fullOpen, base * (0.8 + 0.4 * b) * registerLift);
  const a = Math.max(0, Math.min(1, amount));
  // geometric interpolation toward fully open keeps the change musical (equal ratios per step)
  return fullOpen * Math.pow(full / fullOpen, a);
}

// -------------------------------------------------------------------------------------------------
// Damper-style release
// -------------------------------------------------------------------------------------------------

/**
 * Release time (seconds) when a key is let go: bass dampers are heavy and slow, treble dampers are light, and
 * the very top strings have no damper at all.
 * midi 36 -> ~0.55 s, 60 -> ~0.26 s, 84 -> ~0.12 s, 96+ -> ~0.07 s (log-linear between anchors).
 */
export function pianoReleaseSec(midiNote: number, softRelease: boolean, mobile = false): number {
  const anchors: Array<[number, number]> = [
    [21, 0.7],
    [36, 0.55],
    [60, 0.26],
    [84, 0.12],
    [96, 0.07],
    [108, 0.06],
  ];
  const m = Math.max(anchors[0][0], Math.min(anchors[anchors.length - 1][0], midiNote));
  let t = anchors[anchors.length - 1][1];
  for (let i = 0; i < anchors.length - 1; i++) {
    const [m0, t0] = anchors[i];
    const [m1, t1] = anchors[i + 1];
    if (m >= m0 && m <= m1) {
      const f = (m - m0) / (m1 - m0);
      t = Math.exp(Math.log(t0) + (Math.log(t1) - Math.log(t0)) * f);
      break;
    }
  }
  if (softRelease) t *= mobile ? 2.0 : 3.0;
  return t;
}

// -------------------------------------------------------------------------------------------------
// Stereo placement for mono sources
// -------------------------------------------------------------------------------------------------

/** Keyboard-position pan for MONO piano sources (stereo samples already carry their own image). */
export function pianoMonoSpreadPan(midiNote: number, width = 0.3): number {
  const x = (Math.max(21, Math.min(108, midiNote)) - 64.5) / 43.5; // -1 .. +1 across the keyboard
  return Math.max(-1, Math.min(1, x * width));
}

// -------------------------------------------------------------------------------------------------
// Key-off noise (damper thump)
// -------------------------------------------------------------------------------------------------

export type KeyOffBand = 'low' | 'mid' | 'high';

export function keyOffBandForNote(midiNote: number): KeyOffBand {
  return midiNote < 48 ? 'low' : midiNote < 78 ? 'mid' : 'high';
}

/** ~40 ms low-passed noise thump; heavier/lower for bass dampers, lighter/brighter for treble. */
export function renderKeyOffNoiseSamples(sampleRate: number, band: KeyOffBand): Float32Array {
  const cutoff = band === 'low' ? 700 : band === 'mid' ? 1600 : 3200;
  const decaySec = band === 'low' ? 0.05 : band === 'mid' ? 0.035 : 0.022;
  const len = Math.floor(sampleRate * decaySec * 2.2);
  const out = new Float32Array(len);
  let seed = band === 'low' ? 0x1234567 : band === 'mid' ? 0x2345678 : 0x3456789;
  const alpha = 1 - Math.exp((-2 * Math.PI * cutoff) / sampleRate);
  let a = 0;
  let b = 0;
  for (let i = 0; i < len; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const white = (seed / 0xffffffff) * 2 - 1;
    a += alpha * (white - a);
    b += alpha * (a - b);
    const t = i / sampleRate;
    const env = Math.exp(-t / (decaySec * 0.5)) * Math.min(1, (i + 1) / Math.max(4, sampleRate * 0.0015));
    out[i] = b * env;
  }
  let pk = 1e-9;
  for (let i = 0; i < len; i++) pk = Math.max(pk, Math.abs(out[i]));
  for (let i = 0; i < len; i++) out[i] /= pk;
  out[len - 1] = 0;
  return out;
}

const KEYOFF_CACHE = new WeakMap<BaseAudioContext, Partial<Record<KeyOffBand, AudioBuffer>>>();

export function getKeyOffNoiseBuffer(ctx: BaseAudioContext, band: KeyOffBand): AudioBuffer {
  let map = KEYOFF_CACHE.get(ctx);
  if (!map) {
    map = {};
    KEYOFF_CACHE.set(ctx, map);
  }
  const hit = map[band];
  if (hit) return hit;
  const samples = renderKeyOffNoiseSamples(ctx.sampleRate, band);
  const buf = ctx.createBuffer(1, samples.length, ctx.sampleRate);
  buf.getChannelData(0).set(samples);
  map[band] = buf;
  return buf;
}

/** Key-off thump level relative to the voice peak: max ~ -30 dB at releaseNoise = 1, louder for hard hits. */
export function keyOffNoiseLevel(releaseNoise: number, velocityNorm: number): number {
  const r = Math.max(0, Math.min(1, releaseNoise));
  const v = Math.max(0, Math.min(1, velocityNorm));
  return r * 0.032 * (0.5 + 0.5 * v);
}

// -------------------------------------------------------------------------------------------------
// Sympathetic / damper resonance (tuned comb bank)
// -------------------------------------------------------------------------------------------------

/** C2 (65.406 Hz) is the lowest comb; a comb tuned to f also resonates at 2f, 3f ... so it covers every octave. */
export const RESONANCE_BASE_HZ = 65.40639;
export const RESONANCE_COMBS = 12;
export const RESONANCE_MAX_FEEDBACK = 0.94;
/** Delay compensation (seconds) for the loop low-pass group delay so the comb teeth sit on the partials. */
const LOOP_FILTER_DELAY_SEC = 0.00003;

export function resonanceCombDelaySec(pitchClass: number): number {
  const f = RESONANCE_BASE_HZ * Math.pow(2, pitchClass / 12);
  return 1 / f - LOOP_FILTER_DELAY_SEC;
}

export interface ResonanceDamperState {
  pedalDown: boolean;
  /** One flag per pitch class (0 = C ... 11 = B): true when a key of that pitch class is physically held. */
  heldPitchClasses: boolean[];
}

/** Feedback gain per comb: strings are free to ring only when their damper is lifted (pedal, or key held). */
export function resonanceFeedbackFor(state: ResonanceDamperState, pitchClass: number, amount: number): number {
  const a = Math.max(0, Math.min(1, amount));
  if (a <= 0) return 0;
  const g = RESONANCE_MAX_FEEDBACK * (0.55 + 0.45 * a);
  if (state.pedalDown) return g;
  return state.heldPitchClasses[pitchClass] ? g * 0.82 : 0;
}

export interface StringResonanceBank {
  input: AudioNode;
  output: AudioNode;
  /** Applies pedal/held-key state and the user's string-resonance amount (0..1). */
  setState: (state: ResonanceDamperState, amount: number) => void;
  /** True when at least one comb is currently allowed to ring. */
  isRinging: () => boolean;
  dispose: () => void;
}

/**
 * Level of the resonance return. Measured on a sustained C3 note through the real engine this makes the ring after
 * note-off roughly 25-30 dB below the note at amount = 1; worst-case steady-state gain of one comb is +2.3 dB.
 */
export const RESONANCE_RETURN_GAIN = 0.3;

export function createStringResonanceBank(ctx: BaseAudioContext): StringResonanceBank {
  const input = ctx.createGain();
  const output = ctx.createGain();
  output.gain.value = RESONANCE_RETURN_GAIN;
  const combs: Array<{
    fb: GainNode;
    inGain: GainNode;
    outGain: GainNode;
    delay: DelayNode;
    lp: BiquadFilterNode;
    mix: GainNode;
  }> = [];
  for (let pc = 0; pc < RESONANCE_COMBS; pc++) {
    const delay = ctx.createDelay(0.03);
    delay.delayTime.value = resonanceCombDelaySec(pc);
    const mix = ctx.createGain();
    const inGain = ctx.createGain();
    inGain.gain.value = 1 - RESONANCE_MAX_FEEDBACK; // keeps the peak gain of each comb near unity
    const fb = ctx.createGain();
    fb.gain.value = 0;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 4200; // high partials die faster, like real string losses
    lp.Q.value = BUTTERWORTH_Q_DB; // lowpass Q is in dB: linear 0.707 (no resonant peak -> loop gain stays < 1)
    input.connect(inGain);
    inGain.connect(mix);
    mix.connect(delay);
    delay.connect(lp);
    lp.connect(fb);
    fb.connect(mix);
    // A damped string must be silent (not a plain 15 ms echo), so each comb has its own output gate.
    const outGain = ctx.createGain();
    outGain.gain.value = 0;
    delay.connect(outGain);
    outGain.connect(output);
    combs.push({ fb, inGain, outGain, delay, lp, mix });
  }
  let ringing = false;
  return {
    input,
    output,
    setState: (state, amount) => {
      const now = ctx.currentTime;
      let any = false;
      for (let pc = 0; pc < RESONANCE_COMBS; pc++) {
        const g = resonanceFeedbackFor(state, pc, amount);
        if (g > 0) any = true;
        // fast ramp down = damper falls on the string; slower ramp up = damper lifts
        combs[pc].fb.gain.setTargetAtTime(g, now, g > 0 ? 0.04 : 0.025);
        combs[pc].inGain.gain.setTargetAtTime(1 - Math.max(g, 0.5), now, 0.03);
        combs[pc].outGain.gain.setTargetAtTime(g > 0 ? 1 : 0, now, g > 0 ? 0.03 : 0.02);
      }
      ringing = any;
    },
    isRinging: () => ringing,
    dispose: () => {
      try {
        input.disconnect();
        output.disconnect();
        for (const c of combs) {
          c.fb.disconnect();
          c.inGain.disconnect();
          c.outGain.disconnect();
          c.delay.disconnect();
          c.lp.disconnect();
          c.mix.disconnect();
        }
      } catch {
        // ignore
      }
    },
  };
}
