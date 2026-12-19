/**
 * Reusable DSP building blocks ported from the wxstage sampler core:
 * - RecoveredAdsr curve equations (-40 dB decay/release time mapping)
 * - ThreeSectionFilter (3 cascaded transposed direct-form II biquad sections)
 * - 4-point Catmull-Rom cubic interpolation for sample playback/resampling
 */

export type WxAdsrStage = 'off' | 'attack' | 'decay' | 'hold' | 'release';

const NEG_40DB_LN = -4.605170185988091; // ln(0.01)
const ENV_FLOOR = 1.0e-5; // -100 dB

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Exact attack duration in seconds: 0.0005 * (1 + attack * 127 / 40.2)^8 */
export function wxAttackDurationSec(attackNorm: number): number {
  const a = clamp01(attackNorm);
  const base = 1.0 + (a * 127.0) / 40.2;
  return 0.0005 * Math.pow(base, 8.0);
}

/** Exact time in seconds to reach -40 dB for decay/release: 0.003 * (1 + value * 127 / 54.1)^7.958 */
export function wxDecayReleaseSec(valueNorm: number): number {
  const v = clamp01(valueNorm);
  const base = 1.0 + (v * 127.0) / 54.1;
  return 0.003 * Math.pow(base, 7.958);
}

/** Per-sample exponential multiplier reaching -40 dB over wxDecayReleaseSec(valueNorm). */
export function wxDecayReleaseMultiplier(valueNorm: number, sampleRate: number): number {
  const sr = Math.max(1.0, sampleRate);
  const samples = Math.max(1.0, sr * wxDecayReleaseSec(valueNorm));
  return Math.exp(NEG_40DB_LN / samples);
}

export function wxIsHoldDecay(decayNorm: number): boolean {
  return decayNorm >= 0.999;
}

export class WxRecoveredAdsr {
  private stage: WxAdsrStage = 'off';
  private level = 0;
  private attackStep = 1;
  private decayMultiplier = 0;
  private releaseMultiplier = 0;
  private holdAfterAttack = false;

  public configure(attack: number, decay: number, release: number, sampleRate: number): void {
    const sr = Math.max(1.0, sampleRate);
    const attackSamples = Math.max(1.0, sr * wxAttackDurationSec(attack));
    this.attackStep = 1.0 / attackSamples;
    this.decayMultiplier = wxDecayReleaseMultiplier(decay, sr);
    this.releaseMultiplier = wxDecayReleaseMultiplier(release, sr);
    this.holdAfterAttack = wxIsHoldDecay(decay);
  }

  public noteOn(): void {
    this.level = 0;
    this.stage = 'attack';
  }

  public noteOff(): void {
    if (this.stage !== 'off') {
      this.stage = 'release';
    }
  }

  public nextSample(): number {
    switch (this.stage) {
      case 'attack':
        this.level += this.attackStep;
        if (this.level >= 1.0) {
          this.level = 1.0;
          this.stage = this.holdAfterAttack ? 'hold' : 'decay';
        }
        break;
      case 'decay':
        this.level *= this.decayMultiplier;
        if (this.level <= ENV_FLOOR) {
          this.level = 0;
          this.stage = 'off';
        }
        break;
      case 'release':
        this.level *= this.releaseMultiplier;
        if (this.level <= ENV_FLOOR) {
          this.level = 0;
          this.stage = 'off';
        }
        break;
      case 'hold':
      case 'off':
        break;
    }
    return this.level;
  }

  public getLevel(): number {
    return this.level;
  }

  public getStage(): WxAdsrStage {
    return this.stage;
  }

  public isActive(): boolean {
    return this.stage !== 'off';
  }
}

export interface WxBiquadCoefficients {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/** Transposed direct-form II biquad section matching wxstage::BiquadSection. */
export class WxBiquadSection {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private z1 = 0;
  private z2 = 0;

  public setCoefficients(c: WxBiquadCoefficients): void {
    this.b0 = c.b0;
    this.b1 = c.b1;
    this.b2 = c.b2;
    this.a1 = c.a1;
    this.a2 = c.a2;
  }

  public reset(): void {
    this.z1 = 0;
    this.z2 = 0;
  }

  public process(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

/** Clamps filter cutoff frequency to [0, 0.45 * sampleRate] matching WX Stage-IV biquad routines. */
export function wxClampCutoff(frequencyHz: number, sampleRate: number): number {
  const sr = Math.max(1.0, sampleRate);
  const maxHz = 0.45 * sr;
  if (!Number.isFinite(frequencyHz) || frequencyHz <= 0) return 0;
  return frequencyHz > maxHz ? maxHz : frequencyHz;
}

/** RBJ low-pass coefficients recovered from WX Stage-IV routine 0x18000E710. */
export function wxLowPassCoeffs(
  frequencyHz: number,
  q: number,
  sampleRate: number
): WxBiquadCoefficients {
  const sr = Math.max(1.0, sampleRate);
  const w = (2.0 * Math.PI * wxClampCutoff(frequencyHz, sr)) / sr;
  const c = Math.cos(w);
  const s = Math.sin(w);
  const alpha = s / (2.0 * Math.max(1.0e-12, q));
  const inv = 1.0 / (1.0 + alpha);
  const b0 = 0.5 * (1.0 - c) * inv;
  return {
    b0,
    b1: (1.0 - c) * inv,
    b2: b0,
    a1: -2.0 * c * inv,
    a2: (1.0 - alpha) * inv,
  };
}

/** RBJ high-pass coefficients recovered from WX Stage-IV routine 0x18000E7E0. */
export function wxHighPassCoeffs(
  frequencyHz: number,
  q: number,
  sampleRate: number
): WxBiquadCoefficients {
  const sr = Math.max(1.0, sampleRate);
  const w = (2.0 * Math.PI * wxClampCutoff(frequencyHz, sr)) / sr;
  const c = Math.cos(w);
  const s = Math.sin(w);
  const alpha = s / (2.0 * Math.max(1.0e-12, q));
  const inv = 1.0 / (1.0 + alpha);
  const b0 = 0.5 * (1.0 + c) * inv;
  return {
    b0,
    b1: -(1.0 + c) * inv,
    b2: b0,
    a1: -2.0 * c * inv,
    a2: (1.0 - alpha) * inv,
  };
}

/** RBJ constant-skirt band-pass coefficients recovered from WX Stage-IV routine 0x18000E8C0. */
export function wxBandPassCoeffs(
  frequencyHz: number,
  q: number,
  sampleRate: number
): WxBiquadCoefficients {
  const sr = Math.max(1.0, sampleRate);
  const w = (2.0 * Math.PI * wxClampCutoff(frequencyHz, sr)) / sr;
  const c = Math.cos(w);
  const s = Math.sin(w);
  const alpha = s / (2.0 * Math.max(1.0e-12, q));
  const inv = 1.0 / (1.0 + alpha);
  return {
    b0: alpha * inv,
    b1: 0,
    b2: -alpha * inv,
    a1: -2.0 * c * inv,
    a2: (1.0 - alpha) * inv,
  };
}

/** RBJ peaking EQ coefficients recovered from WX Stage-IV routine 0x18000E610. */
export function wxPeakingEqCoeffs(
  frequencyHz: number,
  q: number,
  gainDb: number,
  sampleRate: number
): WxBiquadCoefficients {
  const sr = Math.max(1.0, sampleRate);
  const w = (2.0 * Math.PI * wxClampCutoff(frequencyHz, sr)) / sr;
  const c = Math.cos(w);
  const s = Math.sin(w);
  const A = Math.pow(10.0, gainDb / 40.0);
  const alpha = s / (2.0 * Math.max(1.0e-12, q));
  const inv = 1.0 / (1.0 + alpha / A);
  return {
    b0: (1.0 + alpha * A) * inv,
    b1: -2.0 * c * inv,
    b2: (1.0 - alpha * A) * inv,
    a1: -2.0 * c * inv,
    a2: (1.0 - alpha / A) * inv,
  };
}

/** Three-stage LP -> HP -> Peaking EQ chain matching WX Stage-IV initializer 0x180061D00. */
export class WxRecoveredFilterStages {
  public readonly low = new WxBiquadSection();
  public readonly high = new WxBiquadSection();
  public readonly peak = new WxBiquadSection();

  public configure(
    lowHz: number,
    lowQ: number,
    highHz: number,
    highQ: number,
    peakHz: number,
    peakQ: number,
    peakGainDb: number,
    sampleRate: number
  ): void {
    this.low.setCoefficients(wxLowPassCoeffs(lowHz, lowQ, sampleRate));
    this.high.setCoefficients(wxHighPassCoeffs(highHz, highQ, sampleRate));
    this.peak.setCoefficients(wxPeakingEqCoeffs(peakHz, peakQ, peakGainDb, sampleRate));
  }

  public reset(): void {
    this.low.reset();
    this.high.reset();
    this.peak.reset();
  }

  public process(x: number): number {
    return this.peak.process(this.high.process(this.low.process(x)));
  }
}

/** Three cascaded lowpass biquad sections (36 dB/oct) matching wxstage::ThreeSectionFilter. */
export class WxThreeSectionFilter {
  private readonly sections: [WxBiquadSection, WxBiquadSection, WxBiquadSection] = [
    new WxBiquadSection(),
    new WxBiquadSection(),
    new WxBiquadSection(),
  ];

  public setLowPass(
    cutoffHz: number,
    sampleRate: number,
    q1 = Math.SQRT1_2,
    q2 = Math.SQRT1_2,
    q3 = Math.SQRT1_2
  ): void {
    const f = Math.max(1.0, wxClampCutoff(cutoffHz, sampleRate));
    const qs: [number, number, number] = [q1, q2, q3];
    for (let i = 0; i < 3; i++) {
      this.sections[i].setCoefficients(wxLowPassCoeffs(f, Math.max(0.05, qs[i]), sampleRate));
    }
  }

  public reset(): void {
    this.sections[0].reset();
    this.sections[1].reset();
    this.sections[2].reset();
  }

  public process(x: number): number {
    let y = this.sections[0].process(x);
    y = this.sections[1].process(y);
    return this.sections[2].process(y);
  }
}

export type WxLfoShape = 'triangle' | 'randomSmooth' | 'sawUp' | 'square' | 'sawDown';

/** LFO phase accumulator and 32-bit LCG random core recovered from WX Stage-IV routine 0x180003350. */
export class WxRecoveredLfo {
  private phase = 0;
  private randomTarget = 0;
  private randomCurrent = 0;
  private rng = 0x12345678 >>> 0;

  constructor(seed = 0x12345678) {
    this.rng = seed >>> 0;
  }

  private static wrap01(p: number): number {
    if (!Number.isFinite(p)) return 0;
    const w = p - Math.floor(p);
    return w < 0 ? w + 1 : w;
  }

  private static randomFromState(state: number): number {
    // Exact binary scaling: (state >>> 8) * 2^-24 * 2 - 1
    return ((state >>> 8) * (1.0 / 16777216.0)) * 2.0 - 1.0;
  }

  private advanceRng(): number {
    this.rng = (Math.imul(this.rng, 1664525) + 1013904223) >>> 0;
    return WxRecoveredLfo.randomFromState(this.rng);
  }

  public reset(phase = 0, seed = 0x12345678): void {
    this.phase = WxRecoveredLfo.wrap01(phase);
    this.rng = seed >>> 0;
    this.randomTarget = this.advanceRng();
    this.randomCurrent = this.randomTarget;
  }

  public next(shape: WxLfoShape, phaseDelta: number, randomSlewRate = 1.0): number {
    if (Number.isFinite(phaseDelta) && phaseDelta > 0) {
      const p = this.phase + phaseDelta;
      if (p >= 1.0) {
        this.phase = WxRecoveredLfo.wrap01(p);
        this.randomTarget = this.advanceRng();
      } else {
        this.phase = p;
      }
    }

    switch (shape) {
      case 'triangle':
        return 1.0 - 4.0 * Math.abs(this.phase - 0.5);
      case 'randomSmooth': {
        const rate = Math.max(0.001, Math.abs(randomSlewRate));
        const rawAmount = (Math.max(0, Number.isFinite(phaseDelta) ? phaseDelta : 0) * rate) / 0.25;
        const amount = clamp01(rawAmount);
        this.randomCurrent += (this.randomTarget - this.randomCurrent) * amount;
        return this.randomCurrent;
      }
      case 'sawUp':
        return 2.0 * this.phase - 1.0;
      case 'square':
        return this.phase < 0.5 ? -1.0 : 1.0;
      case 'sawDown':
        return 1.0 - 2.0 * this.phase;
    }
  }

  public getPhase(): number {
    return this.phase;
  }

  public getRandomTarget(): number {
    return this.randomTarget;
  }
}

/** Normalized base + three bipolar modulation sources, clamped, matching WX Stage-IV routine 0x180002FD0. */
export function wxCombineModulation(
  base: number,
  source1: number,
  depth1: number,
  source2: number,
  depth2: number,
  source3: number,
  depth3: number,
  minimum = 0.0,
  maximum = 1.0
): number {
  const value = base + source1 * depth1 + source2 * depth2 + source3 * depth3;
  return value < minimum ? minimum : value > maximum ? maximum : value;
}

/** 4-point Catmull-Rom cubic interpolation matching wxstage::SampleVoice::next. */
export function cubicCatmullRom(
  x0: number,
  x1: number,
  x2: number,
  x3: number,
  frac: number
): number {
  const c0 = x1;
  const c1 = 0.5 * (x2 - x0);
  const c2 = x0 - 2.5 * x1 + 2.0 * x2 - 0.5 * x3;
  const c3 = -0.5 * x0 + 1.5 * x1 - 1.5 * x2 + 0.5 * x3;
  return ((c3 * frac + c2) * frac + c1) * frac + c0;
}

/** Resamples a mono Float32Array using 4-point Catmull-Rom cubic interpolation. */
export function resampleChannelCatmullRom(
  src: Float32Array,
  srcRate: number,
  dstRate: number
): Float32Array {
  const n = src.length;
  if (n < 2 || srcRate <= 0 || dstRate <= 0 || srcRate === dstRate) {
    return src;
  }
  const ratio = srcRate / dstRate;
  const outLen = Math.max(1, Math.round(n / ratio));
  const out = new Float32Array(outLen);
  const last = n - 1;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i1 = Math.min(last, pos | 0);
    const i0 = i1 > 0 ? i1 - 1 : i1;
    const i2 = i1 < last ? i1 + 1 : last;
    const i3 = i1 + 2 <= last ? i1 + 2 : last;
    out[i] = cubicCatmullRom(src[i0], src[i1], src[i2], src[i3], pos - i1);
  }
  return out;
}
