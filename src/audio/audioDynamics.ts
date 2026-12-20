import { FxRackParams, LayerConfig } from '../types/synth';
import { VelocityCurve } from '../types/midiAudio';

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Clean linear voice engine headroom multipliers before layer/master buses.
 * Leaves comfortable headroom above single forte (vel 127) notes so chords stay
 * undistorted while delivering full, punchy studio output loudness.
 */
export const VOICE_ENGINE_HEADROOM = {
  npno: 0.62,
  sample: 0.65,
  organ: 0.42,
  ns4pSynth: 0.55,
  ns4pPiano: 0.65,
} as const;

export function computeUnisonCompensation(unisonLevel: number): {
  dryScale: number;
  wetGain: number;
} {
  if (!Number.isFinite(unisonLevel) || unisonLevel <= 0) {
    return { dryScale: 1, wetGain: 0 };
  }
  const clamped = Math.max(0, Math.min(3, unisonLevel));
  const uniMix = 0.2 + clamped * 0.07;
  const dryScale = 1 / Math.sqrt(1 + uniMix * uniMix);
  return { dryScale, wetGain: uniMix * dryScale };
}

/**
 * Musical audio-taper curve for Master Level (0..1 -> linear gain).
 * Ensures 0% is true silence, 18% is ~-23 dB quieter than 100%,
 * default 78% sits warmly at -3.3 dB, and 100% reaches full unity (0 dBFS ceiling).
 */
export function computeMasterGainLinear(masterLevel: number): number {
  const safe = clamp01(masterLevel);
  if (safe <= 0.005) return 0;
  return Math.pow(safe, 1.55);
}

/**
 * Musical audio-taper fader curve for per-layer channel volume (0..1 -> linear gain).
 * Ensures 0% is true silence, 18% is ~-21.6 dB quieter than 100%, and 100% is unity.
 */
export function computeLayerLevelGain(level: number): number {
  const safe = clamp01(level);
  if (safe <= 0.005) return 0;
  return Math.pow(safe, 1.45);
}

/**
 * Applies the global MIDI/keyboard velocity curve (Linear, Soft, Hard, Fixed)
 * while clamping output cleanly within MIDI 1..127.
 */
export function shapeVelocity(vel: number, curve: VelocityCurve): number {
  const safeVel = Number.isFinite(vel) ? vel : 100;
  const norm = Math.max(1 / 127, Math.min(1, safeVel / 127));
  if (curve === 'Fixed') return 100;
  if (curve === 'Soft') return Math.max(1, Math.min(127, Math.round(Math.pow(norm, 0.65) * 127)));
  if (curve === 'Hard') return Math.max(1, Math.min(127, Math.round(Math.pow(norm, 1.45) * 127)));
  return Math.max(1, Math.min(127, Math.round(norm * 127)));
}

/**
 * Wide-dynamic musical velocity response per engine & layer configuration:
 * - Piano: honors Heavy/Medium/Light KB Touch + optional dynComp (0..3) without flattening soft playing.
 * - Synth: honors ampVelSens (0 = off, 1 = mild, 2 = medium, 3 = wide dynamic).
 * - Organ: preserves authentic tonewheel organ body with subtle key-weight nuance.
 */
export function computeVelocityGain(velocity: number, layer: LayerConfig): number {
  const vNorm = Math.max(1 / 127, clamp01(velocity / 127));

  if (layer.engine === 'organ') {
    return 0.84 + vNorm * 0.16;
  }

  if (layer.engine === 'synth') {
    const sens = Math.max(0, Math.min(3, Math.round(layer.synth?.ampVelSens ?? 2)));
    if (sens === 0) return 1.0;
    if (sens === 1) return 0.48 + 0.52 * Math.pow(vNorm, 0.9);
    if (sens === 3) return 0.06 + 0.94 * Math.pow(vNorm, 1.5);
    return 0.16 + 0.84 * Math.pow(vNorm, 1.2);
  }

  // Piano engine (or generic acoustic/electric keyboard layers)
  const touch = layer.piano?.touch ?? 'Medium';
  let baseGain: number;
  if (touch === 'Light') {
    baseGain = 0.18 + 0.82 * Math.pow(vNorm, 0.8);
  } else if (touch === 'Heavy') {
    baseGain = 0.05 + 0.95 * Math.pow(vNorm, 1.6);
  } else {
    baseGain = 0.09 + 0.91 * Math.pow(vNorm, 1.2);
  }

  // dynComp (0..3) gently lifts pianissimo floor without pushing forte past 1.0
  const dynCompLevel = Math.max(0, Math.min(3, layer.piano?.dynComp ?? 0));
  if (dynCompLevel > 0) {
    const blend = (dynCompLevel / 3) * 0.35;
    baseGain = baseGain * (1 - blend) + Math.sqrt(baseGain) * blend;
  }
  return baseGain;
}

export interface AmpDriveStaging {
  driveActive: boolean;
  totalDrive: number;
  bypassGain: number;
  preAtten: number;
  wetGain: number;
  makeupGain: number;
}

/**
 * Unity-compensated Amp/EQ overdrive gain staging:
 * - Clean when drive == 0 and variation == false (zero hidden Twin +13dB overdrive boost!)
 * - Soft-saturated harmonic warmth when drive > 0 while preserving overall loudness & headroom.
 */
export function computeAmpDriveStaging(
  model: FxRackParams['ampEq']['model'],
  userDrive: number,
  variation: boolean
): AmpDriveStaging {
  const cleanDrive = clamp01(userDrive);
  if (cleanDrive <= 0.01 && !variation) {
    return {
      driveActive: false,
      totalDrive: 0,
      bypassGain: 1,
      preAtten: 1,
      wetGain: 0,
      makeupGain: 1,
    };
  }

  const modelOffset =
    model === 'Small' ? 0.08 : model === 'ToRotary' ? 0.06 : 0;
  const varOffset = variation ? 0.14 : 0;
  const totalDrive = clamp01(cleanDrive + modelOffset + varOffset);

  if (totalDrive <= 0.01) {
    return {
      driveActive: false,
      totalDrive: 0,
      bypassGain: 1,
      preAtten: 1,
      wetGain: 0,
      makeupGain: 1,
    };
  }

  const g = 0.65 + totalDrive * 3.8;
  const slope0 = g / Math.tanh(g);
  const preAtten = 0.72 + totalDrive * 0.38;
  const dryMix = (1 - totalDrive) * 0.35;
  const wetGain = (1 - dryMix) / (preAtten * Math.sqrt(slope0));

  return {
    driveActive: true,
    totalDrive,
    bypassGain: dryMix,
    preAtten,
    wetGain,
    makeupGain: 1.0,
  };
}

/**
 * Soft-clipping tube saturation curve (`tanh(g * x) / tanh(g)`) normalized to [-1, +1].
 */
export function buildTanhDriveCurve(totalDrive: number, samples = 1024): Float32Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(samples * 4);
  const curve = new Float32Array(buffer);
  const safeDrive = clamp01(totalDrive);
  if (safeDrive <= 0.01) {
    for (let i = 0; i < samples; i++) {
      curve[i] = (i * 2) / (samples - 1) - 1;
    }
    return curve;
  }

  const g = 0.65 + safeDrive * 3.8;
  const invTanhG = 1 / Math.tanh(g);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    curve[i] = Math.tanh(g * x) * invTanhG;
  }
  return curve;
}
