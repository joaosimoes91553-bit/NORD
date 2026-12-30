import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  nominalPreDelaySec,
  nominalRt60,
  renderFdnImpulseResponse,
  solveOnePoleDamping,
  type FdnReverbKind,
} from './reverbFdn';

const SR = 48000;

/** Schroeder backward integration -> energy decay curve in dB. */
function edcDb(x: Float32Array): Float64Array {
  const out = new Float64Array(x.length);
  let acc = 0;
  for (let i = x.length - 1; i >= 0; i--) {
    acc += x[i] * x[i];
    out[i] = acc;
  }
  const total = out[0] || 1e-30;
  for (let i = 0; i < out.length; i++) out[i] = 10 * Math.log10(Math.max(1e-30, out[i] / total));
  return out;
}

/** RT60 extrapolated from the -5..-25 dB slope (T20). */
function rt60FromEdc(edc: Float64Array, sr: number): number {
  let i5 = -1;
  let i25 = -1;
  for (let i = 0; i < edc.length; i++) {
    if (i5 < 0 && edc[i] <= -5) i5 = i;
    if (i25 < 0 && edc[i] <= -25) {
      i25 = i;
      break;
    }
  }
  assert.ok(i5 >= 0 && i25 > i5, 'EDC must cross -5 and -25 dB');
  return (3 * (i25 - i5)) / sr;
}

/** Simple RBJ biquad band-pass applied offline for per-band checks. */
function bandpass(x: Float32Array, fc: number, q: number, sr: number): Float32Array {
  const w = (2 * Math.PI * fc) / sr;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const b2 = -alpha / a0;
  const a1 = (-2 * Math.cos(w)) / a0;
  const a2 = (1 - alpha) / a0;
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}

describe('solveOnePoleDamping', () => {
  it('hits the requested magnitude at the reference frequency', () => {
    const omega = (2 * Math.PI * 4000) / SR;
    for (const ratio of [0.95, 0.7, 0.4, 0.15]) {
      const d = solveOnePoleDamping(ratio, omega);
      const mag = (1 - d) / Math.hypot(1 - d * Math.cos(omega), d * Math.sin(omega));
      assert.ok(Math.abs(mag - ratio) < 1e-6, `ratio ${ratio}: got ${mag}`);
      assert.ok(d >= 0 && d < 1);
    }
  });
  it('returns zero damping when no HF loss is requested', () => {
    assert.equal(solveOnePoleDamping(1, 0.5), 0);
  });
});

describe('FDN reverb impulse response', () => {
  it('reaches the requested broadband RT60 within 20% (Hall-like)', () => {
    const [l] = renderFdnImpulseResponse({
      sampleRate: SR, lengthSec: 4.0, rt60Sec: 2.0, hfRatio: 1, preDelaySec: 0.02, sizeScale: 1, kind: 'Hall',
    });
    const rt = rt60FromEdc(edcDb(l), SR);
    assert.ok(Math.abs(rt - 2.0) / 2.0 < 0.2, `measured RT60 ${rt.toFixed(3)} s`);
  });

  it('reaches the requested RT60 for a short room too', () => {
    const [l] = renderFdnImpulseResponse({
      sampleRate: SR, lengthSec: 1.4, rt60Sec: 0.6, hfRatio: 1, preDelaySec: 0.01, sizeScale: 1, kind: 'Room',
    });
    const rt = rt60FromEdc(edcDb(l), SR);
    assert.ok(Math.abs(rt - 0.6) / 0.6 < 0.25, `measured RT60 ${rt.toFixed(3)} s`);
  });

  it('decays faster in the highs than in the lows when hfRatio < 1', () => {
    const [l] = renderFdnImpulseResponse({
      sampleRate: SR, lengthSec: 3.5, rt60Sec: 2.2, hfRatio: 0.35, preDelaySec: 0.02, sizeScale: 1, kind: 'Hall',
    });
    const lo = rt60FromEdc(edcDb(bandpass(l, 300, 1.2, SR)), SR);
    const hi = rt60FromEdc(edcDb(bandpass(l, 6000, 1.2, SR)), SR);
    assert.ok(hi < lo * 0.75, `RT60 @6k ${hi.toFixed(2)} s should be well below @300 ${lo.toFixed(2)} s`);
  });

  it('is finite, bounded, DC-free, ends at exactly zero and is deterministic', () => {
    const params = {
      sampleRate: SR, lengthSec: 2.0, rt60Sec: 1.5, hfRatio: 0.5, preDelaySec: 0.01, sizeScale: 1, kind: 'Stage' as FdnReverbKind,
    };
    const [l, r] = renderFdnImpulseResponse(params);
    const [l2] = renderFdnImpulseResponse(params);
    let sum = 0;
    let pk = 0;
    for (let i = 0; i < l.length; i++) {
      assert.ok(Number.isFinite(l[i]) && Number.isFinite(r[i]));
      sum += l[i];
      pk = Math.max(pk, Math.abs(l[i]), Math.abs(r[i]));
      assert.equal(l[i], l2[i]);
    }
    assert.ok(pk <= 0.9001, `peak ${pk}`);
    assert.ok(Math.abs(sum) / l.length < 1e-4, 'no DC');
    assert.equal(l[l.length - 1], 0);
    assert.equal(r[r.length - 1], 0);
  });

  it('keeps the stereo channels decorrelated yet energy-balanced', () => {
    const [l, r] = renderFdnImpulseResponse({
      sampleRate: SR, lengthSec: 2.5, rt60Sec: 1.8, hfRatio: 0.6, preDelaySec: 0.02, sizeScale: 1, kind: 'Hall',
    });
    let ll = 0, rr = 0, lr = 0;
    for (let i = 0; i < l.length; i++) {
      ll += l[i] * l[i];
      rr += r[i] * r[i];
      lr += l[i] * r[i];
    }
    const corr = Math.abs(lr) / Math.sqrt(ll * rr);
    assert.ok(corr < 0.35, `inter-channel correlation ${corr.toFixed(3)}`);
    assert.ok(Math.abs(10 * Math.log10(ll / rr)) < 0.5, 'channel energies within 0.5 dB');
  });

  it('builds a smooth, dense tail (no isolated echoes) after the first 80 ms', () => {
    const [l] = renderFdnImpulseResponse({
      sampleRate: SR, lengthSec: 2.0, rt60Sec: 1.4, hfRatio: 0.6, preDelaySec: 0.01, sizeScale: 1, kind: 'Room',
    });
    // 5 ms RMS windows from 80 ms on must not jump by more than ~12 dB between neighbours
    const win = Math.floor(0.005 * SR);
    let prev = Number.NaN;
    let worst = 0;
    for (let s = Math.floor(0.08 * SR); s + win < Math.floor(1.2 * SR); s += win) {
      let e = 0;
      for (let i = s; i < s + win; i++) e += l[i] * l[i];
      const db = 10 * Math.log10(e / win + 1e-20);
      if (Number.isFinite(prev)) worst = Math.max(worst, Math.abs(db - prev));
      prev = db;
    }
    assert.ok(worst < 12, `largest window-to-window level jump ${worst.toFixed(1)} dB`);
  });

  it('works at 44.1 kHz and 96 kHz', () => {
    for (const sr of [44100, 96000]) {
      const [l] = renderFdnImpulseResponse({
        sampleRate: sr, lengthSec: 1.5, rt60Sec: 0.9, hfRatio: 0.7, preDelaySec: 0.01, sizeScale: 1, kind: 'Room',
      });
      const rt = rt60FromEdc(edcDb(l), sr);
      assert.ok(Math.abs(rt - 0.9) / 0.9 < 0.3, `${sr} Hz: RT60 ${rt.toFixed(3)}`);
    }
  });

  it('exposes monotonic nominal RT60 ordering Booth < Room < Stage < Hall < Cathedral', () => {
    const order: FdnReverbKind[] = ['Booth', 'Room', 'Stage', 'Hall', 'Cathedral'];
    for (let i = 1; i < order.length; i++) {
      assert.ok(nominalRt60(order[i]) > nominalRt60(order[i - 1]));
      assert.ok(nominalPreDelaySec(order[i]) >= nominalPreDelaySec(order[i - 1]));
    }
  });
});
