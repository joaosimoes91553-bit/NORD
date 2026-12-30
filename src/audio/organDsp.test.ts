import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ROTARY,
  PERCUSSION_DRAWBAR_TRIM,
  computeOrganHarmonics,
  createOrganBus,
  drawbarGain,
  keyClickLevel,
  percussionMutesOneFoot,
  planOrganPercussion,
  renderKeyClickSamples,
  rotaryDopplerDelaySec,
  rotorTargetHz,
  scannerDepthSec,
} from './organDsp';
import {
  dominantModulationHz,
  fmDeviationFraction,
  loadOfflineAudioContext,
  magnitudeSpectrum,
  peakEnvelope,
  rms,
} from './testSupport';
import type { OrganParams } from '../types/synth';

const SR = 48000;
const OfflineCtx = await loadOfflineAudioContext();

function organ(over: Partial<OrganParams> = {}): OrganParams {
  return {
    model: 'B3',
    drawbars: [8, 8, 8, 0, 0, 0, 0, 0, 0],
    percussion: 'Off',
    percFast: true,
    keyClick: 0.5,
    rotarySpeed: 'Stop',
    ...over,
  };
}

describe('measurement tool self-check', () => {
  it('fmDeviationFraction recovers a known 1 % FM within 3 %', () => {
    const n = SR * 3;
    const x = new Float32Array(n);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const f = 1000 * (1 + 0.01 * Math.cos((2 * Math.PI * 6.85 * i) / SR));
      ph += (2 * Math.PI * f) / SR;
      x[i] = Math.sin(ph);
    }
    const dev = fmDeviationFraction(x, SR, 1000, 6.85, 1);
    assert.ok(Math.abs(dev - 0.01) / 0.01 < 0.03, `measured ${(dev * 100).toFixed(3)} %`);
  });
});

describe('drawbar law', () => {
  it('uses ~3 dB per step (8 = 0 dB, 5 = -9 dB, 0 = silent)', () => {
    assert.equal(drawbarGain(8), 1);
    assert.ok(Math.abs(20 * Math.log10(drawbarGain(5)) + 9) < 1e-9);
    assert.ok(Math.abs(20 * Math.log10(drawbarGain(1)) + 21) < 1e-9);
    assert.equal(drawbarGain(0), 0);
    assert.equal(drawbarGain(99), 1);
  });
});

describe('computeOrganHarmonics', () => {
  it('maps drawbars to the correct harmonics with the dB law preserved between them', () => {
    // 16' at 8, 8' at 5 -> ratio of amplitudes must be -9 dB, everything else (leakage) tiny
    const t = computeOrganHarmonics(organ({ drawbars: [8, 0, 5, 0, 0, 0, 0, 0, 0] }), 261.63);
    const ratioDb = 20 * Math.log10(t.amps[2] / t.amps[1]);
    assert.ok(Math.abs(ratioDb + 9) < 1e-3, `ratio ${ratioDb}`);
    assert.ok(t.amps[3] < t.amps[1] * 0.01, 'unselected harmonics only carry leakage');
  });

  it('keeps leakage far below the selected drawbars', () => {
    const t = computeOrganHarmonics(organ({ drawbars: [8, 8, 8, 8, 8, 8, 8, 8, 8] }), 130.81);
    // all harmonics selected -> no leakage terms
    for (const h of [1, 2, 3, 4, 6, 8, 10, 12, 16]) assert.ok(t.amps[h] > 0.2);
    const t2 = computeOrganHarmonics(organ({ drawbars: [0, 0, 8, 0, 0, 0, 0, 0, 0] }), 130.81);
    const leak = t2.amps[16];
    assert.ok(leak > 0 && 20 * Math.log10(leak / t2.amps[2]) < -45, 'leak well below -45 dB');
  });

  it('folds the highest harmonics down an octave above the generator limit', () => {
    // key near C8 (4186 Hz): 1' drawbar = 8x base(2093) = 16744 Hz -> fold to 8372 -> fold to 4186 (h=2)
    const hi = computeOrganHarmonics(organ({ drawbars: [0, 0, 0, 0, 0, 0, 0, 0, 8] }), 4186);
    assert.ok(hi.amps[16] < 0.01, 'only leakage remains at the original 16th harmonic');
    assert.ok(hi.amps[2] > 0.95, 'energy is moved down to the 2nd harmonic (4186 Hz), not lost');
  });

  it('mutes the 1-foot drawbar while percussion is active and the table is deterministic', () => {
    const a = computeOrganHarmonics(organ({ drawbars: [8, 8, 8, 8, 8, 8, 8, 8, 8], percussion: '2nd' }), 261.63, { mute1Foot: true });
    const b = computeOrganHarmonics(organ({ drawbars: [8, 8, 8, 8, 8, 8, 8, 8, 8], percussion: '2nd' }), 261.63, { mute1Foot: true });
    assert.ok(a.amps[16] < a.amps[8] * 0.05, 'only leakage left at the 1-foot harmonic');
    assert.equal(a.signature, b.signature);
    assert.equal(percussionMutesOneFoot({ percussion: '2nd' }), true);
    assert.equal(percussionMutesOneFoot({ percussion: 'Off' }), false);
    assert.ok(PERCUSSION_DRAWBAR_TRIM < 1 && PERCUSSION_DRAWBAR_TRIM > 0.5);
  });

  it('keeps overall level bounded when all drawbars are pulled', () => {
    const t = computeOrganHarmonics(organ({ drawbars: [8, 8, 8, 8, 8, 8, 8, 8, 8] }), 261.63);
    let sumSq = 0;
    for (let h = 1; h <= 16; h++) sumSq += t.amps[h] * t.amps[h];
    assert.ok(Math.sqrt(sumSq) <= 1.0001);
  });
});

describe('percussion plan', () => {
  it('triggers only on the first key of a phrase and follows FAST/SLOW/SOFT', () => {
    assert.equal(planOrganPercussion({ percussion: '2nd', percFast: true }, 0).enabled, true);
    assert.equal(planOrganPercussion({ percussion: '2nd', percFast: true }, 1).enabled, false);
    assert.equal(planOrganPercussion({ percussion: 'Off', percFast: true }, 0).enabled, false);
    const fast = planOrganPercussion({ percussion: '3rd', percFast: true, percSoft: false }, 0);
    const slow = planOrganPercussion({ percussion: '3rd', percFast: false, percSoft: true }, 0);
    assert.equal(fast.harmonicMultiplier, 3);
    assert.ok(slow.decaySec > fast.decaySec);
    assert.ok(slow.levelRatio < fast.levelRatio);
  });
});

describe('key click', () => {
  it('is a short, finite, band-limited transient that ends at zero', () => {
    const c = renderKeyClickSamples(SR);
    assert.ok(c.length >= 200 && c.length <= 400);
    assert.equal(c[c.length - 1], 0);
    let pk = 0;
    for (const v of c) {
      assert.ok(Number.isFinite(v));
      pk = Math.max(pk, Math.abs(v));
    }
    assert.ok(Math.abs(pk - 1) < 1e-6);
    const pad = new Float32Array(2048);
    pad.set(c);
    const { mag, binHz } = magnitudeSpectrum(pad, SR, 2048);
    let num = 0;
    let den = 0;
    for (let i = 1; i < mag.length; i++) {
      num += mag[i] * i * binHz;
      den += mag[i];
    }
    const centroid = num / den;
    assert.ok(centroid > 1500 && centroid < 7000, `spectral centroid ${centroid.toFixed(0)} Hz`);
  });

  it('scales with the user amount and velocity, never exceeding half the key level', () => {
    assert.equal(keyClickLevel(0, 1), 0);
    assert.ok(keyClickLevel(1, 1) <= 0.5);
    assert.ok(keyClickLevel(0.5, 1) < keyClickLevel(1, 1));
    assert.ok(keyClickLevel(1, 0.2) < keyClickLevel(1, 1));
  });
});

describe('scanner depth / rotary constants', () => {
  it('V1 < V2 < V3 and V3 is about 1 % pitch deviation at 6.85 Hz', () => {
    const d1 = scannerDepthSec('V1');
    const d2 = scannerDepthSec('V2');
    const d3 = scannerDepthSec('V3');
    assert.ok(d1 < d2 && d2 < d3);
    assert.ok(Math.abs(2 * Math.PI * 6.85 * d3 - 0.01) < 1e-9);
    assert.equal(scannerDepthSec('C3'), d3);
  });
  it('rotor speeds and doppler are physically plausible', () => {
    assert.equal(rotorTargetHz('horn', 'Stop'), 0);
    assert.ok(rotorTargetHz('horn', 'Fast') > rotorTargetHz('horn', 'Slow') * 5);
    assert.ok(DEFAULT_ROTARY.drumAccelTc > DEFAULT_ROTARY.hornAccelTc);
    assert.ok(rotaryDopplerDelaySec(0.17) > 0.0004 && rotaryDopplerDelaySec(0.17) < 0.0006);
  });
});

const graphSkip = OfflineCtx ? false : 'node-web-audio-api not installed';

describe('organ bus (offline Web Audio render)', { skip: graphSkip }, () => {
  async function render(
    org: OrganParams,
    toneHz: number,
    seconds: number,
    prepare?: (bus: ReturnType<typeof createOrganBus>, ctx: OfflineAudioContext) => void
  ) {
    const ctx = new OfflineCtx!(2, Math.floor(SR * seconds), SR);
    const bus = createOrganBus(ctx);
    bus.update(org);
    prepare?.(bus, ctx);
    const osc = ctx.createOscillator();
    osc.frequency.value = toneHz;
    const g = ctx.createGain();
    g.gain.value = 0.5;
    osc.connect(g);
    g.connect(bus.input);
    bus.output.connect(ctx.destination);
    osc.start();
    const buf = await ctx.startRendering();
    return { l: buf.getChannelData(0).slice(), r: buf.getChannelData(1).slice() };
  }

  it('rotary Fast modulates the horn band at ~6.7 Hz and Slow at ~0.83 Hz', async () => {
    const fast = await render(organ({ rotarySpeed: 'Fast', rotaryEnabled: true }), 2500, 6);
    const slow = await render(organ({ rotarySpeed: 'Slow', rotaryEnabled: true }), 2500, 9);
    const fastEnv = peakEnvelope(fast.l.subarray(SR * 2), SR, 0.004);
    const slowEnv = peakEnvelope(slow.l.subarray(SR * 3), SR, 0.004);
    const fHz = dominantModulationHz(fastEnv, 250, 2, 15);
    const sHz = dominantModulationHz(slowEnv, 250, 0.3, 3);
    assert.ok(Math.abs(fHz - 6.7) < 0.7, `Fast modulation ${fHz.toFixed(2)} Hz`);
    assert.ok(Math.abs(sHz - 0.83) < 0.25, `Slow modulation ${sHz.toFixed(2)} Hz`);
  });

  it('rotary produces amplitude modulation of the expected depth and a moving stereo image', async () => {
    const out = await render(organ({ rotarySpeed: 'Fast', rotaryEnabled: true }), 2500, 6);
    const el = peakEnvelope(out.l.subarray(SR * 2), SR, 0.004);
    const er = peakEnvelope(out.r.subarray(SR * 2), SR, 0.004);
    const max = Math.max(...el);
    const min = Math.min(...el);
    const depthDb = 20 * Math.log10(max / Math.max(1e-6, min));
    assert.ok(depthDb > 1.5 && depthDb < 12, `AM depth ${depthDb.toFixed(1)} dB`);
    // L and R envelopes ~90 degrees apart -> low zero-lag correlation of the AC components
    const mean = (a: Float64Array) => a.reduce((s, v) => s + v, 0) / a.length;
    const ml = mean(el);
    const mr = mean(er);
    let num = 0, dl = 0, dr = 0;
    for (let i = 0; i < el.length; i++) {
      num += (el[i] - ml) * (er[i] - mr);
      dl += (el[i] - ml) ** 2;
      dr += (er[i] - mr) ** 2;
    }
    const corr = num / Math.sqrt(dl * dr);
    assert.ok(Math.abs(corr) < 0.45, `L/R envelope correlation ${corr.toFixed(2)}`);
  });

  it('rotor accelerates smoothly (no instant jump) when going Slow -> Fast', async () => {
    const ctx = new OfflineCtx!(2, SR * 8, SR);
    const bus = createOrganBus(ctx);
    bus.update(organ({ rotarySpeed: 'Slow', rotaryEnabled: true }));
    const osc = ctx.createOscillator();
    osc.frequency.value = 2500;
    const g = ctx.createGain();
    g.gain.value = 0.5;
    osc.connect(g);
    g.connect(bus.input);
    bus.output.connect(ctx.destination);
    osc.start();
    // switch to Fast at t = 3 s
    ctx.suspend(3).then(() => {
      bus.update(organ({ rotarySpeed: 'Fast', rotaryEnabled: true }));
      return ctx.resume();
    });
    const buf = await ctx.startRendering();
    const l = buf.getChannelData(0).slice();
    const before = dominantModulationHz(peakEnvelope(l.subarray(SR * 1.5, SR * 3), SR, 0.004), 250, 0.3, 15);
    const early = dominantModulationHz(peakEnvelope(l.subarray(Math.floor(SR * 3.02), Math.floor(SR * 3.9)), SR, 0.004), 250, 0.3, 15);
    const late = dominantModulationHz(peakEnvelope(l.subarray(SR * 6, SR * 8), SR, 0.004), 250, 0.3, 15);
    assert.ok(before < 2, `before ${before.toFixed(2)}`);
    assert.ok(late > 5.5, `after ${late.toFixed(2)}`);
    assert.ok(early > before - 0.3 && early < late + 0.5, `during acceleration ${early.toFixed(2)}`);
  });

  it('stays finite, bounded and does not add DC or large gain', async () => {
    const out = await render(organ({ rotarySpeed: 'Fast', rotaryEnabled: true, vibratoOn: true, vibratoMode: 'C3' }), 700, 4);
    // input amplitude is 0.5: worst case = chorus comb (+3 dB, two coherent 0.707 branches) x rotary (~+1 dB after trim) = about +4 dB
    let pk = 0;
    for (let i = 0; i < out.l.length; i++) {
      assert.ok(Number.isFinite(out.l[i]) && Number.isFinite(out.r[i]));
      pk = Math.max(pk, Math.abs(out.l[i]), Math.abs(out.r[i]));
    }
    assert.ok(pk < 0.82, `peak ${pk}`);
    let dc = 0;
    for (let i = SR; i < out.l.length; i++) dc += out.l[i];
    assert.ok(Math.abs(dc / (out.l.length - SR)) < 0.01);
  });

  it('with rotary Stop and vibrato off the bus is a transparent passthrough (<0.1 dB)', async () => {
    const out = await render(organ({ rotarySpeed: 'Stop', rotaryEnabled: false, vibratoOn: false }), 1000, 1.5);
    const g = rms(out.l, SR * 0.5, SR * 1.4) / (0.5 / Math.SQRT2);
    assert.ok(Math.abs(20 * Math.log10(g)) < 0.1, `gain ${(20 * Math.log10(g)).toFixed(3)} dB`);
  });

  it('scanner vibrato V3 deviates pitch by ~1 % (V1 by ~0.3 %)', async () => {
    const dev = async (mode: NonNullable<OrganParams['vibratoMode']>) => {
      const out = await render(organ({ vibratoOn: true, vibratoMode: mode, rotaryEnabled: false, rotarySpeed: 'Stop' }), 1000, 3);
      return fmDeviationFraction(out.l, SR, 1000, 6.85, 1);
    };
    const v3 = await dev('V3');
    const v1 = await dev('V1');
    assert.ok(Math.abs(v3 - 0.01) < 0.0012, `V3 deviation ${(v3 * 100).toFixed(2)} %`);
    assert.ok(Math.abs(v1 - 0.003) < 0.0005, `V1 deviation ${(v1 * 100).toFixed(2)} %`);
  });

  it('chorus (C3) keeps a dry component while vibrato (V3) is fully scanned', async () => {
    const c3 = await render(organ({ vibratoOn: true, vibratoMode: 'C3', rotaryEnabled: false, rotarySpeed: 'Stop' }), 1000, 2);
    const { mag, binHz } = magnitudeSpectrum(c3.l, SR, 16384, SR);
    // chorus = dry + modulated copy -> amplitude comb-like ripple, so spectral peak stays close to the input line
    const peakIdx = Math.round(1000 / binHz);
    let m = 0;
    for (let i = peakIdx - 3; i <= peakIdx + 3; i++) m = Math.max(m, mag[i]);
    assert.ok(m > 0.1, `fundamental present ${m.toFixed(3)}`);
  });
});
