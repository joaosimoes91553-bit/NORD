/**
 * Shared helpers for the offline DSP tests (FFT, envelope and instantaneous-frequency measurement,
 * optional OfflineAudioContext provider). Test-only: never imported by the runtime engine.
 */

export type OfflineCtxCtor = new (channels: number, length: number, sampleRate: number) => OfflineAudioContext;

/** Returns an OfflineAudioContext constructor when `node-web-audio-api` is installed, else null. */
export async function loadOfflineAudioContext(): Promise<OfflineCtxCtor | null> {
  try {
    const mod = (await import('node-web-audio-api')) as unknown as { OfflineAudioContext: OfflineCtxCtor };
    return mod.OfflineAudioContext;
  } catch {
    return null;
  }
}

/** In-place radix-2 FFT (length must be a power of two). */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k];
        const ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr;
        im[i + k + len / 2] = ui - vi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}

/** Magnitude spectrum (Hann-windowed) of the first power-of-two block of `x`; returns {mag, binHz}. */
export function magnitudeSpectrum(x: Float32Array | Float64Array, sampleRate: number, size = 16384, offset = 0) {
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
    re[i] = (x[offset + i] ?? 0) * w;
  }
  fft(re, im);
  const mag = new Float64Array(size / 2);
  for (let i = 0; i < size / 2; i++) mag[i] = Math.hypot(re[i], im[i]) / (size / 4);
  return { mag, binHz: sampleRate / size };
}

/** Amplitude of the spectral peak nearest `hz` (searching +-`tolBins`). */
export function peakAmplitudeAt(mag: Float64Array, binHz: number, hz: number, tolBins = 3): number {
  const c = Math.round(hz / binHz);
  let best = 0;
  for (let i = Math.max(1, c - tolBins); i <= Math.min(mag.length - 1, c + tolBins); i++) best = Math.max(best, mag[i]);
  return best;
}

/** Peak-envelope in `winSec` windows (sampled at 1/winSec Hz). */
export function peakEnvelope(x: Float32Array, sampleRate: number, winSec = 0.004): Float64Array {
  const win = Math.max(1, Math.floor(sampleRate * winSec));
  const n = Math.floor(x.length / win);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (let j = 0; j < win; j++) m = Math.max(m, Math.abs(x[i * win + j]));
    out[i] = m;
  }
  return out;
}

/** Dominant modulation frequency (Hz) of a signal sampled at `rate`, ignoring DC. */
export function dominantModulationHz(env: Float64Array, rate: number, minHz = 0.3, maxHz = 20): number {
  let size = 1;
  while (size * 2 <= env.length) size *= 2;
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  let mean = 0;
  for (let i = 0; i < size; i++) mean += env[i];
  mean /= size;
  for (let i = 0; i < size; i++) re[i] = (env[i] - mean) * (0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1))));
  fft(re, im);
  const binHz = rate / size;
  let bestBin = 0;
  let best = -1;
  for (let i = Math.max(1, Math.floor(minHz / binHz)); i < Math.min(size / 2, Math.ceil(maxHz / binHz)); i++) {
    const m = Math.hypot(re[i], im[i]);
    if (m > best) {
      best = m;
      bestBin = i;
    }
  }
  return bestBin * binHz;
}

/**
 * Instantaneous frequency (Hz) of a near-sinusoidal signal around `f0` using quadrature demodulation:
 * mix with e^{-j2*pi*f0*t}, smooth with a moving average spanning `smoothSec`, differentiate the phase.
 */
export function instantaneousFrequency(
  x: Float32Array,
  sampleRate: number,
  f0: number,
  smoothSec = 0.004
): Float64Array {
  const n = x.length;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const ph = (2 * Math.PI * f0 * i) / sampleRate;
    re[i] = x[i] * Math.cos(ph);
    im[i] = -x[i] * Math.sin(ph);
  }
  const w = Math.max(3, Math.floor(sampleRate * smoothSec));
  const sr = new Float64Array(n);
  const si = new Float64Array(n);
  let ar = 0;
  let ai = 0;
  for (let i = 0; i < n; i++) {
    ar += re[i];
    ai += im[i];
    if (i >= w) {
      ar -= re[i - w];
      ai -= im[i - w];
    }
    sr[i] = ar / w;
    si[i] = ai / w;
  }
  const out = new Float64Array(n);
  let prev = Math.atan2(si[w], sr[w]);
  for (let i = w + 1; i < n; i++) {
    const cur = Math.atan2(si[i], sr[i]);
    let d = cur - prev;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    out[i] = f0 + (d * sampleRate) / (2 * Math.PI);
    prev = cur;
  }
  return out;
}

export function rms(x: Float32Array | Float64Array, from = 0, to = x.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, to - from));
}

/**
 * Peak fractional frequency deviation (df/f0) of a tone that is frequency-modulated at `fmHz`.
 * Works on the unwrapped phase of the demodulated signal (robust against the HF noise that differentiating
 * would amplify): deviation = peak phase swing * fm / f0.
 */
export function fmDeviationFraction(
  x: Float32Array,
  sampleRate: number,
  f0: number,
  fmHz: number,
  skipSec = 1
): number {
  const n = x.length;
  const w = Math.max(3, Math.round((sampleRate / f0) * 6)); // 6 carrier cycles: nulls the 2*f0 image
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const ph = (2 * Math.PI * f0 * i) / sampleRate;
    re[i] = x[i] * Math.cos(ph);
    im[i] = -x[i] * Math.sin(ph);
  }
  const phase: number[] = [];
  let ar = 0;
  let ai = 0;
  let prev = 0;
  let unwrapped = 0;
  for (let i = 0; i < n; i++) {
    ar += re[i];
    ai += im[i];
    if (i >= w) {
      ar -= re[i - w];
      ai -= im[i - w];
    }
    if (i < w) continue;
    const cur = Math.atan2(ai, ar);
    if (phase.length === 0) {
      unwrapped = cur;
    } else {
      let d = cur - prev;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      unwrapped += d;
    }
    prev = cur;
    phase.push(unwrapped);
  }
  const start = Math.max(0, Math.floor(skipSec * sampleRate) - w);
  const seg = phase.slice(start);
  // remove the linear trend (a constant frequency offset) by least squares
  const m = seg.length;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < m; i++) {
    sx += i;
    sy += seg[i];
    sxx += i * i;
    sxy += i * seg[i];
  }
  const slope = (m * sxy - sx * sy) / (m * sxx - sx * sx);
  const icpt = (sy - slope * sx) / m;
  let ss = 0;
  for (let i = 0; i < m; i++) {
    const r = seg[i] - (icpt + slope * i);
    ss += r * r;
  }
  const phaseAmp = Math.sqrt((2 * ss) / m);
  return (phaseAmp * fmHz) / f0;
}

/** Amplitude of the sinusoid at exactly `hz` (Hann-windowed single-frequency DFT: no bin scalloping error). */
export function toneAmplitude(x: Float32Array, sampleRate: number, hz: number, fromSec: number, toSec: number): number {
  const a = Math.floor(fromSec * sampleRate);
  const b = Math.min(x.length, Math.floor(toSec * sampleRate));
  const n = b - a;
  let re = 0;
  let im = 0;
  let wsum = 0;
  for (let i = 0; i < n; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    const ph = (2 * Math.PI * hz * i) / sampleRate;
    re += x[a + i] * w * Math.cos(ph);
    im += x[a + i] * w * Math.sin(ph);
    wsum += w;
  }
  return (2 * Math.hypot(re, im)) / wsum;
}
