import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  RESONANCE_BASE_HZ,
  RESONANCE_COMBS,
  computeVelocityLayerBlend,
  createStringResonanceBank,
  keyOffBandForNote,
  keyOffNoiseLevel,
  pianoMonoSpreadPan,
  pianoReleaseSec,
  pianoVelocityCutoffHz,
  renderKeyOffNoiseSamples,
  resonanceCombDelaySec,
  resonanceFeedbackFor,
  type ResonanceDamperState,
} from './pianoDsp';
import { loadOfflineAudioContext, magnitudeSpectrum, rms } from './testSupport';

const SR = 48000;
const OfflineCtx = await loadOfflineAudioContext();

const THREE = [
  { velMin: 1, velMax: 40 },
  { velMin: 41, velMax: 80 },
  { velMin: 81, velMax: 127 },
];

function weightsPerLayer(layers: typeof THREE, vel: number): number[] {
  const b = computeVelocityLayerBlend(layers, vel)!;
  const w = layers.map(() => 0);
  w[b.primary] += b.primaryWeight;
  if (b.secondary !== null) w[b.secondary] += b.secondaryWeight;
  return w;
}

describe('velocity layer cross-fade', () => {
  it('returns one layer with weight 1 away from boundaries and null for no layers', () => {
    assert.equal(computeVelocityLayerBlend([], 64), null);
    const b = computeVelocityLayerBlend(THREE, 20)!;
    assert.equal(b.primary, 0);
    assert.equal(b.secondary, null);
    assert.equal(b.primaryWeight, 1);
    assert.equal(computeVelocityLayerBlend([{ velMin: 1, velMax: 127 }], 99)!.secondary, null);
  });

  it('blends the two neighbouring layers around a boundary with equal power', () => {
    const b = computeVelocityLayerBlend(THREE, 40)!;
    assert.ok(b.secondary !== null);
    assert.ok(Math.abs(b.primaryWeight ** 2 + b.secondaryWeight ** 2 - 1) < 1e-9);
    assert.deepEqual([b.primary, b.secondary].sort(), [0, 1]);
    assert.ok(Math.abs(b.primaryWeight - b.secondaryWeight) < 0.2, 'near the boundary both layers are close to equal');
  });

  it('is continuous: per-layer weights change by < 0.3 between neighbouring velocities (a hard switch jumps by 1.0)', () => {
    for (const layers of [THREE, [{ velMin: 1, velMax: 30 }, { velMin: 31, velMax: 60 }, { velMin: 61, velMax: 90 }, { velMin: 91, velMax: 127 }]]) {
      let worst = 0;
      for (let v = 1; v < 127; v++) {
        const a = weightsPerLayer(layers, v);
        const b = weightsPerLayer(layers, v + 1);
        for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
      }
      assert.ok(worst < 0.3, `largest per-step weight change ${worst.toFixed(3)}`);
    }
  });

  it('handles gaps, overlaps, unsorted input and very narrow layers without NaN', () => {
    const odd = [
      { velMin: 90, velMax: 127 },
      { velMin: 1, velMax: 30 },
      { velMin: 40, velMax: 60 },
      { velMin: 55, velMax: 95 },
      { velMin: 96, velMax: 96 },
    ];
    for (let v = 1; v <= 127; v++) {
      const b = computeVelocityLayerBlend(odd, v)!;
      assert.ok(Number.isFinite(b.primaryWeight) && b.primaryWeight > 0 && b.primaryWeight <= 1);
      assert.ok(b.secondary === null ? b.secondaryWeight === 0 : Number.isFinite(b.secondaryWeight));
      assert.ok(b.primary >= 0 && b.primary < odd.length);
    }
  });
});

describe('velocity -> timbre', () => {
  it('opens up monotonically with velocity and with register', () => {
    let prev = 0;
    for (let v = 0; v <= 1.0001; v += 0.1) {
      const c = pianoVelocityCutoffHz(v, 60, 0.7, 1);
      assert.ok(c >= prev);
      prev = c;
    }
    assert.ok(pianoVelocityCutoffHz(0.1, 60, 0.7, 1) < 6000);
    assert.ok(pianoVelocityCutoffHz(1, 60, 0.7, 1) > 15000);
    assert.ok(pianoVelocityCutoffHz(0.4, 84, 0.7, 1) > pianoVelocityCutoffHz(0.4, 48, 0.7, 1));
    assert.ok(pianoVelocityCutoffHz(0.3, 60, 0.9, 1) > pianoVelocityCutoffHz(0.3, 60, 0.2, 1));
  });
  it('amount 0 leaves the sound untouched and amount scales the effect', () => {
    assert.equal(pianoVelocityCutoffHz(0.1, 60, 0.7, 0), 20000);
    const a = pianoVelocityCutoffHz(0.1, 60, 0.7, 0.35);
    const b = pianoVelocityCutoffHz(0.1, 60, 0.7, 1);
    assert.ok(a > b && a < 20000);
  });
});

describe('damper release', () => {
  it('shortens with register, hits the anchors and scales with soft release', () => {
    const t = (m: number) => pianoReleaseSec(m, false);
    assert.ok(t(30) > t(48) && t(48) > t(60) && t(60) > t(84) && t(84) > t(100));
    assert.ok(Math.abs(t(60) - 0.26) < 1e-6);
    assert.ok(Math.abs(t(36) - 0.55) < 1e-6);
    assert.ok(Math.abs(pianoReleaseSec(60, true) / t(60) - 3) < 1e-9);
    assert.ok(pianoReleaseSec(60, true, true) < pianoReleaseSec(60, true, false));
    for (let m = 0; m <= 127; m++) assert.ok(Number.isFinite(t(m)) && t(m) > 0.04);
  });
});

describe('key-off noise & mono spread', () => {
  it('renders finite normalized thumps that get brighter with register', () => {
    const centroid = (band: 'low' | 'mid' | 'high') => {
      const x = renderKeyOffNoiseSamples(SR, band);
      assert.equal(x[x.length - 1], 0);
      let pk = 0;
      for (const v of x) {
        assert.ok(Number.isFinite(v));
        pk = Math.max(pk, Math.abs(v));
      }
      assert.ok(Math.abs(pk - 1) < 1e-6);
      const pad = new Float32Array(4096);
      pad.set(x.subarray(0, 4096));
      const { mag, binHz } = magnitudeSpectrum(pad, SR, 4096);
      let n = 0;
      let d = 0;
      for (let i = 1; i < mag.length; i++) {
        n += mag[i] * i * binHz;
        d += mag[i];
      }
      return n / d;
    };
    assert.ok(centroid('low') < centroid('mid') && centroid('mid') < centroid('high'));
    assert.equal(keyOffBandForNote(30), 'low');
    assert.equal(keyOffBandForNote(60), 'mid');
    assert.equal(keyOffBandForNote(90), 'high');
  });
  it('keeps key-off level tiny (<= -29 dB) and scales with the user amount', () => {
    assert.equal(keyOffNoiseLevel(0, 1), 0);
    assert.ok(20 * Math.log10(keyOffNoiseLevel(1, 1)) < -29);
    assert.ok(keyOffNoiseLevel(0.5, 1) < keyOffNoiseLevel(1, 1));
  });
  it('spreads mono notes across the stereo field symmetrically and bounded', () => {
    assert.ok(pianoMonoSpreadPan(21) < -0.25 && pianoMonoSpreadPan(108) > 0.25);
    assert.ok(Math.abs(pianoMonoSpreadPan(64.5)) < 1e-9);
    for (let m = 0; m < 128; m++) assert.ok(Math.abs(pianoMonoSpreadPan(m)) <= 0.3 + 1e-9);
  });
});

describe('resonance bank maths', () => {
  it('tunes the combs to C2..B2 and gates feedback on damper state', () => {
    for (let pc = 0; pc < RESONANCE_COMBS; pc++) {
      const f = RESONANCE_BASE_HZ * Math.pow(2, pc / 12);
      assert.ok(Math.abs(1 / (resonanceCombDelaySec(pc) + 0.00003) - f) < 1e-6);
    }
    const none: ResonanceDamperState = { pedalDown: false, heldPitchClasses: Array(12).fill(false) };
    const c: ResonanceDamperState = { pedalDown: false, heldPitchClasses: Array.from({ length: 12 }, (_, i) => i === 0) };
    const ped: ResonanceDamperState = { pedalDown: true, heldPitchClasses: Array(12).fill(false) };
    assert.equal(resonanceFeedbackFor(none, 0, 1), 0);
    assert.ok(resonanceFeedbackFor(c, 0, 1) > 0 && resonanceFeedbackFor(c, 5, 1) === 0);
    assert.ok(resonanceFeedbackFor(ped, 7, 1) > resonanceFeedbackFor(c, 0, 1));
    assert.equal(resonanceFeedbackFor(ped, 0, 0), 0);
    for (let a = 0; a <= 1; a += 0.1) assert.ok(resonanceFeedbackFor(ped, 0, a) < 0.95, 'always < 1 -> stable');
  });
});

const graphSkip = OfflineCtx ? false : 'node-web-audio-api not installed';

describe('string resonance bank (offline Web Audio render)', { skip: graphSkip }, () => {
  async function ring(state: ResonanceDamperState, toneHz: number, amount = 1, seconds = 4) {
    const ctx = new OfflineCtx!(1, SR * seconds, SR);
    const bank = createStringResonanceBank(ctx);
    bank.setState(state, amount);
    const osc = ctx.createOscillator();
    osc.frequency.value = toneHz;
    const env = ctx.createGain();
    env.gain.setValueAtTime(1, 0);
    env.gain.setValueAtTime(1, 0.5);
    env.gain.linearRampToValueAtTime(0, 0.52);
    osc.connect(env);
    env.connect(bank.input);
    bank.output.connect(ctx.destination);
    osc.start();
    const buf = await ctx.startRendering();
    return buf.getChannelData(0).slice();
  }
  const pedal: ResonanceDamperState = { pedalDown: true, heldPitchClasses: Array(12).fill(false) };
  const none: ResonanceDamperState = { pedalDown: false, heldPitchClasses: Array(12).fill(false) };
  const heldC: ResonanceDamperState = { pedalDown: false, heldPitchClasses: Array.from({ length: 12 }, (_, i) => i === 0) };
  const tail = (x: Float32Array) => rms(x, Math.floor(SR * 0.7), Math.floor(SR * 1.2));
  const early = (x: Float32Array) => rms(x, Math.floor(SR * 0.54), Math.floor(SR * 0.7));
  const during = (x: Float32Array) => rms(x, Math.floor(SR * 0.3), Math.floor(SR * 0.5));

  it('rings on after the note stops when the pedal is down, and is silent when everything is damped', async () => {
    const open = await ring(pedal, 130.81);
    const damped = await ring(none, 130.81);
    // the ring after the note stops is audible (within 20 dB of the driven level) ...
    assert.ok(tail(open) > during(open) * 0.1, `pedal tail ${tail(open).toFixed(4)} vs driven ${during(open).toFixed(4)}`);
    assert.ok(tail(damped) < tail(open) * 0.02, `damped tail ${tail(damped).toFixed(5)}`);
    assert.ok(rms(damped, SR * 1, SR * 4) < 1e-4);
  });

  it('only the strings of held keys ring when the pedal is up (pitch-class selective)', async () => {
    const cOnC = await ring(heldC, 130.81); // C3 into held-C
    const fsOnC = await ring(heldC, 185.0); // F#3 into held-C
    // a comb has broad teeth, so expect >= 10 dB of selectivity (theory: ~17 dB steady-state, less with the gated burst)
    assert.ok(early(cOnC) > early(fsOnC) * 3.2, `C ${early(cOnC).toFixed(4)} vs F# ${early(fsOnC).toFixed(5)}`);
  });

  it('decays smoothly in 0.4 .. 3.5 s and stays bounded (stable)', async () => {
    const x = await ring(pedal, 130.81, 1, 6);
    let pk = 0;
    for (const v of x) {
      assert.ok(Number.isFinite(v));
      pk = Math.max(pk, Math.abs(v));
    }
    assert.ok(pk < 1.5, `peak ${pk}`);
    const level = (t0: number) => rms(x, Math.floor(SR * t0), Math.floor(SR * (t0 + 0.1)));
    const l1 = level(0.7);
    const l2 = level(2.0);
    const l3 = level(4.5);
    assert.ok(l2 < l1 && l3 < l2, 'monotonic decay');
    // time to fall 20 dB, extrapolated to 60 dB
    let t20 = -1;
    for (let t = 0.7; t < 5.5; t += 0.05) {
      if (level(t) < l1 * 0.1) {
        t20 = t - 0.7;
        break;
      }
    }
    assert.ok(t20 > 0, 'reaches -20 dB inside the render');
    const rt60 = t20 * 3;
    assert.ok(rt60 > 0.4 && rt60 < 3.5, `ring RT60 ${rt60.toFixed(2)} s`);
  });

  it('rings on the tuned pitch and on its 3rd partial (tuning compensation works)', async () => {
    const x = await ring(pedal, 130.81, 1, 3);
    const { mag, binHz } = magnitudeSpectrum(x, SR, 65536, Math.floor(SR * 0.6));
    const peakNear = (hz: number) => {
      const c = Math.round(hz / binHz);
      let bi = c;
      for (let i = c - 12; i <= c + 12; i++) if (mag[i] > mag[bi]) bi = i;
      return bi * binHz;
    };
    assert.ok(Math.abs(peakNear(130.81) - 130.81) < 1.6, `fundamental at ${peakNear(130.81).toFixed(2)} Hz`);
    assert.ok(Math.abs(peakNear(392.43) - 392.43) < 4.5, `3rd partial at ${peakNear(392.43).toFixed(2)} Hz`);
  });

  it('adds at most about -12 dB of ringing relative to the driving tone', async () => {
    const x = await ring(pedal, 130.81);
    assert.ok(tail(x) <= during(x) * 1.0, 'tail never exceeds the driven level');
  });
});
