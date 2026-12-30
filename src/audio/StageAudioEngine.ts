import {
  ALL_LAYER_IDS,
  FxRackParams,
  LayerConfig,
  LayerId,
  LayerZone,
  SplitCrossfade,
  StageProgram,
  getLayerFx,
} from '../types/synth';
import {
  AudioDiagnostics,
  AudioSettings,
  DEFAULT_AUDIO_SETTINGS,
  VelocityCurve,
} from '../types/midiAudio';
import { ChannelSampleLibrary } from './sampleLibrary';
import { SampleZoneSpec } from './sampleFormats';
import {
  computeVelocityLayerBlend,
  getKeyOffNoiseBuffer,
  keyOffBandForNote,
  keyOffNoiseLevel,
  pianoMonoSpreadPan,
  pianoReleaseSec,
  pianoVelocityCutoffHz,
  createStringResonanceBank,
  type ResonanceDamperState,
  type StringResonanceBank,
} from './pianoDsp';
import {
  glideTimeSec,
  pickVoiceToSteal,
  planSynthFilter,
  planSynthLfo,
  planSynthVibrato,
  renderSampleHoldSamples,
} from './synthDsp';
import {
  NORD_SAMPLE_RATE,
  enqueueNpnoPrefetch,
  enqueuePriorityNpnoDecode,
  findNearestCachedNpnoStroke,
  getCachedNpnoStroke,
  getOrDecodeNpnoStrokeAsync,
  markNpnoUserPlaying,
  pickNpnoStrokeForNote,
  type NpnoStrokeMeta,
} from './nordNpnoDecoder';
import { isAsioSinkId, isDesktopOrLocalRuntime } from './asioBridge';
import {
  ensureNativeAndroidMediaRouting,
  isAndroidRuntime,
  isAndroidSinkId,
  parseAndroidSinkDeviceId,
} from './androidAudioBridge';
import { wxClampCutoff } from './wxStageDsp';
import { BUTTERWORTH4_Q_LINEAR, BUTTERWORTH_Q_DB, linearQToDb } from './biquadUtil';
import { nominalPreDelaySec, nominalRt60, renderFdnImpulseResponse } from './reverbFdn';
import {
  OrganBus,
  PERCUSSION_DRAWBAR_TRIM,
  computeOrganHarmonics,
  createOrganBus,
  getKeyClickBuffer,
  keyClickLevel,
  percussionMutesOneFoot,
  planOrganPercussion,
} from './organDsp';
import {
  VOICE_ENGINE_HEADROOM,
  buildTanhDriveCurve,
  computeAmpDriveStaging,
  computeLayerLevelGain,
  computeMasterGainLinear,
  computeUnisonCompensation,
  computeVelocityGain,
  shapeVelocity,
} from './audioDynamics';

interface ActiveVoice {
  note: number;
  channel: number;
  layerId: LayerId;
  stop: (releaseNow?: boolean, atTime?: number, maxReleaseSec?: number) => void;
  setPitchBend?: (cents: number) => void;
  setModWheel?: (amt: number) => void;
  sustained: boolean;
  isStopped?: () => boolean;
  /** Expected release time in seconds (used for release-voice bookkeeping). */
  releaseSecEstimate?: number;
  /** Legato: re-pitch a sounding voice (with optional glide) without retriggering envelopes. */
  retune?: (midi: number, glideSec: number) => void;
  startedAtMs?: number;
  velocity?: number;
}

const IS_MOBILE_AUDIO =
  typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const MAX_ACTIVE_VOICES = IS_MOBILE_AUDIO ? 18 : 44;
const MAX_RELEASING_VOICES = IS_MOBILE_AUDIO ? 8 : 24;
const MAX_ZONES_PER_NOTE = IS_MOBILE_AUDIO ? 2 : 3;
const FX_PARAM_TC = 0.008;
const GAIN_SMOOTH_TC = 0.014;
const FX_SWITCH_RAMP_SEC = 0.004;

const FADED_NPNO_BUFFERS = new WeakSet<AudioBuffer>();

/** Ensures non-looped buffers end cleanly at zero, applying a longer musical taper if the tail is still audible. */
function ensureCleanNonLoopedTail(buffer: AudioBuffer, hasLoop: boolean) {
  if (hasLoop || FADED_NPNO_BUFFERS.has(buffer)) return;
  FADED_NPNO_BUFFERS.add(buffer);
  const len = buffer.length;
  if (len <= 256) return;

  // Measure RMS energy near the very end to detect truncated (abruptly ending) tails
  const probeCount = Math.min(2048, Math.floor(len * 0.1));
  let tailSumSq = 0;
  let totalSamples = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    const probeStart = len - probeCount;
    for (let i = probeStart; i < len; i++) {
      const s = data[i];
      tailSumSq += s * s;
    }
    totalSamples += probeCount;
  }
  const tailRms = totalSamples > 0 ? Math.sqrt(tailSumSq / totalSamples) : 0;

  // Already silent tail -> tiny anti-click zero taper; audible tail -> smooth fade-out up to ~240ms
  const maxAudibleFade = Math.min(Math.floor(buffer.sampleRate * 0.24), Math.floor(len * 0.35));
  const fadeSamples = tailRms > 0.004 ? Math.max(96, maxAudibleFade) : Math.min(96, Math.floor(len * 0.05));
  const start = len - fadeSamples;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < fadeSamples; i++) {
      const w = 0.5 * (1 + Math.cos((Math.PI * (i + 1)) / fadeSamples));
      data[start + i] *= w;
    }
    data[len - 1] = 0;
  }
}

const SMOOTHED_LOOP_BUFFERS = new WeakMap<AudioBuffer, string>();

/** Applies an equal-power crossfade at the sustain loop seam once per buffer to eliminate audible cuts/clicks. */
function ensureSmoothLoopSeam(
  buffer: AudioBuffer,
  loopStartSec: number,
  loopEndSec: number,
  forceBlend = false
) {
  const sr = buffer.sampleRate;
  const len = buffer.length;
  const startIdx = Math.max(0, Math.min(len - 1, Math.round(loopStartSec * sr)));
  const endIdx = Math.max(startIdx + 1, Math.min(len, Math.round(loopEndSec * sr)));
  const loopLen = endIdx - startIdx;
  if (loopLen < 1024 || startIdx < 64) return;
  const sig = `${startIdx}:${endIdx}:${forceBlend ? 'f' : 'n'}`;
  if (SMOOTHED_LOOP_BUFFERS.get(buffer) === sig) return;
  SMOOTHED_LOOP_BUFFERS.set(buffer, sig);

  if (!forceBlend) {
    let maxJump = 0;
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const data = buffer.getChannelData(ch);
      const jump = Math.abs(data[endIdx - 1] - data[startIdx]);
      if (jump > maxJump) maxJump = jump;
    }
    if (maxJump <= 0.02) return;
  }

  const maxXf = forceBlend ? 4096 : 1024;
  const xfLen = Math.min(maxXf, Math.floor(loopLen * 0.2), startIdx);
  if (xfLen < 32) return;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < xfLen; i++) {
      const t = (i + 1) / xfLen;
      const wOut = Math.cos(t * Math.PI * 0.5);
      const wIn = Math.sin(t * Math.PI * 0.5);
      const tailPos = endIdx - xfLen + i;
      const leadPos = startIdx - xfLen + i;
      data[tailPos] = data[tailPos] * wOut + data[leadPos] * wIn;
    }
  }
}

/** Measures RMS energy over a normalized time window [startRatio..endRatio] of an AudioBuffer. */
function measureBufferRegionRms(buffer: AudioBuffer, startRatio: number, endRatio: number): number {
  const len = buffer.length;
  const s = Math.max(0, Math.min(len - 1, Math.floor(len * startRatio)));
  const e = Math.max(s + 1, Math.min(len, Math.floor(len * endRatio)));
  const span = e - s;
  const step = Math.max(1, Math.floor(span / 256));
  const data = buffer.getChannelData(0);
  let sumSq = 0;
  let count = 0;
  for (let i = s; i < e; i += step) {
    const v = data[i];
    sumSq += v * v;
    count++;
  }
  return count > 0 ? Math.sqrt(sumSq / count) : 0;
}

/**
 * Configures seamless looping for sample/synth playback.
 * Sustaining buffers get a crossfaded interior loop (never restarting from the attack),
 * while decaying or one-shot buffers get a smooth non-looped tail taper so they never cut off dead.
 */
function configureSampleZoneLoop(src: AudioBufferSourceNode, buf: AudioBuffer, zone: SampleZoneSpec): boolean {
  const dur = buf.duration;
  if (dur <= 0.002) return false;

  if (zone.loopMode !== 'continuous' && zone.loopMode !== 'sustain') {
    ensureCleanNonLoopedTail(buf, false);
    return false;
  }

  const rawLoopStart =
    zone.loopStartSec ??
    (zone.loopStartFrames !== undefined ? zone.loopStartFrames / buf.sampleRate : undefined);
  const rawLoopEnd =
    zone.loopEndSec ??
    (zone.loopEndFrames !== undefined ? zone.loopEndFrames / buf.sampleRate : undefined);

  const hasUsableBounds =
    rawLoopStart !== undefined &&
    rawLoopEnd !== undefined &&
    rawLoopStart >= 0 &&
    rawLoopEnd > rawLoopStart + 0.002 &&
    rawLoopStart < dur - 0.008;

  if (hasUsableBounds && rawLoopStart !== undefined && rawLoopEnd !== undefined) {
    const clampedStart = rawLoopStart;
    const clampedEnd = Math.min(dur, rawLoopEnd);
    const isFullFileLoop =
      clampedStart <= 0.01 &&
      clampedEnd >= dur - 0.03 &&
      dur > 0.4;

    if (!isFullFileLoop && clampedEnd - clampedStart > 0.002) {
      ensureSmoothLoopSeam(buf, clampedStart, clampedEnd, false);
      src.loop = true;
      src.loopStart = clampedStart;
      src.loopEnd = clampedEnd;
      return true;
    }

    if (isFullFileLoop) {
      const bodyRms = measureBufferRegionRms(buf, 0.08, 0.48);
      const tailRms = measureBufferRegionRms(buf, 0.72, 0.96);
      if (tailRms >= bodyRms * 0.18 && tailRms > 0.005) {
        // Loop steady interior sustain body with a long equal-power crossfade instead of restarting attack
        const sStart = Math.max(0.08, dur * 0.30);
        const sEnd = Math.min(dur - 0.005, dur * 0.90);
        if (sEnd - sStart > 0.08) {
          ensureSmoothLoopSeam(buf, sStart, sEnd, true);
          src.loop = true;
          src.loopStart = sStart;
          src.loopEnd = sEnd;
          return true;
        }
      }
      // Decaying sample -> fade out gracefully rather than pumping the attack
      ensureCleanNonLoopedTail(buf, false);
      return false;
    }
  }

  // Missing or out-of-range loop points on a loop-enabled zone
  if (dur <= 0.08) {
    src.loop = true;
    src.loopStart = 0;
    src.loopEnd = dur;
    return true;
  }

  if (dur > 0.25) {
    const bodyRms = measureBufferRegionRms(buf, 0.08, 0.48);
    const tailRms = measureBufferRegionRms(buf, 0.72, 0.96);
    if (tailRms >= bodyRms * 0.18 && tailRms > 0.005) {
      const sStart = Math.max(0.08, dur * 0.30);
      const sEnd = Math.min(dur - 0.005, dur * 0.90);
      if (sEnd - sStart > 0.08) {
        ensureSmoothLoopSeam(buf, sStart, sEnd, true);
        src.loop = true;
        src.loopStart = sStart;
        src.loopEnd = sEnd;
        return true;
      }
    }
  }

  ensureCleanNonLoopedTail(buf, false);
  return false;
}

function snapParam(param: AudioParam, target: number, now: number, rampSec = FX_SWITCH_RAMP_SEC) {
  try {
    param.cancelScheduledValues(now);
    const cur = Number.isFinite(param.value) ? param.value : target;
    param.setValueAtTime(cur, now);
    param.linearRampToValueAtTime(target, now + rampSec);
  } catch {
    param.setTargetAtTime(target, now, FX_PARAM_TC);
  }
}

/** Smooth monotonic fade to exact 0.0 without cancelAndHoldAtTime (avoids WebKit/Android glitches). */
function rampReleaseGainToZero(
  param: AudioParam,
  now: number,
  relSec: number,
  startLevel: number
) {
  const safeRel = Math.max(0.025, relSec);
  const safeStart = Math.max(0.0001, Math.min(1, startLevel));
  try {
    param.cancelScheduledValues(now);
    param.setValueAtTime(safeStart, now);
    if (safeRel > 0.045) {
      param.exponentialRampToValueAtTime(0.001, now + safeRel * 0.82);
      param.linearRampToValueAtTime(0.0, now + safeRel);
    } else {
      param.linearRampToValueAtTime(0.0, now + safeRel);
    }
  } catch {
    try {
      param.setTargetAtTime(0, now, Math.max(0.008, safeRel / 5));
    } catch {
      // ignore
    }
  }
}


export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function midiToNoteName(midi: number): string {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const oct = Math.floor(midi / 12) - 1;
  return `${names[((midi % 12) + 12) % 12]}${oct}`;
}

export function computeZoneGain(
  midiNote: number,
  zone: LayerZone,
  splitPoints: [number, number, number],
  crossfade: SplitCrossfade
): number {
  if (zone === 'All') return 1;

  const [s1, s2, s3] = splitPoints;
  let minNote = 0;
  let maxNote = 127;

  switch (zone) {
    case 'Zone1':
      maxNote = s1 - 1;
      break;
    case 'Zone2':
      minNote = s1;
      maxNote = s2 - 1;
      break;
    case 'Zone3':
      minNote = s2;
      maxNote = s3 - 1;
      break;
    case 'Zone4':
      minNote = s3;
      break;
    case 'Zone1-2':
      maxNote = s2 - 1;
      break;
    case 'Zone2-3':
      minNote = s1;
      maxNote = s3 - 1;
      break;
    case 'Zone3-4':
      minNote = s2;
      break;
  }

  const fadeRadius = crossfade === 'Off' ? 0 : crossfade === 'Small' ? 3 : 6;

  if (midiNote >= minNote && midiNote <= maxNote) {
    return 1;
  }

  if (fadeRadius === 0) return 0;

  if (midiNote < minNote && minNote > 0) {
    const dist = minNote - midiNote;
    if (dist <= fadeRadius) return Math.max(0, 1 - dist / (fadeRadius + 1));
  }
  if (midiNote > maxNote && maxNote < 127) {
    const dist = midiNote - maxNote;
    if (dist <= fadeRadius) return Math.max(0, 1 - dist / (fadeRadius + 1));
  }
  return 0;
}

const DRIVE_CURVE_CACHE = new Map<number, Float32Array<ArrayBuffer>>();

function makeDriveCurve(amount: number): Float32Array<ArrayBuffer> {
  const key = Math.round(Math.max(0, Math.min(1, amount)) * 100);
  const cached = DRIVE_CURVE_CACHE.get(key);
  if (cached) return cached;

  const curve = buildTanhDriveCurve(key / 100, 1024);
  if (DRIVE_CURVE_CACHE.size > 128) {
    const oldest = DRIVE_CURVE_CACHE.keys().next().value;
    if (oldest !== undefined) DRIVE_CURVE_CACHE.delete(oldest);
  }
  DRIVE_CURVE_CACHE.set(key, curve);
  return curve;
}


const REVERB_IMPULSE_CACHE = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();

function getOrCreateReverbImpulse(
  ctx: BaseAudioContext,
  sig: string,
  type: FxRackParams['reverb']['type'],
  size: number,
  damp: number,
  tone: FxRackParams['reverb']['tone'] = 'Normal'
): AudioBuffer {
  let ctxMap = REVERB_IMPULSE_CACHE.get(ctx);
  if (!ctxMap) {
    ctxMap = new Map<string, AudioBuffer>();
    REVERB_IMPULSE_CACHE.set(ctx, ctxMap);
  }
  const existing = ctxMap.get(sig);
  if (existing) {
    ctxMap.delete(sig);
    ctxMap.set(sig, existing);
    return existing;
  }

  // The IR is rendered ONCE per setting on the main thread (cached below) by an 8-line Feedback Delay
  // Network with exact per-band RT60 (see reverbFdn.ts) - never inside the audio callback.
  const toneDampOffset = tone === 'Dark' ? 0.28 : tone === 'Bright' ? -0.22 : 0;
  const effDamp = Math.max(0.05, Math.min(0.95, damp + toneDampOffset));
  const rt60Target = nominalRt60(type) * (0.5 + Math.max(0.2, Math.min(1, size)));
  // Mobile uses a compact 0.28-0.44 s dense kernel (the shared mobile send recirculates it into a longer tail),
  // so on mobile the kernel itself must decay inside its own length.
  const lengthSec = IS_MOBILE_AUDIO
    ? Math.min(0.44, Math.max(0.28, rt60Target * 0.36))
    : Math.min(5.2, Math.max(0.4, rt60Target * 1.15));
  const rt60 = IS_MOBILE_AUDIO ? lengthSec * 0.85 : rt60Target;
  let seed = 0x13579bdf ^ (type.charCodeAt(0) * 997);
  seed = (seed ^ Math.round(size * 1000)) >>> 0;
  const [irL, irR] = renderFdnImpulseResponse({
    sampleRate: ctx.sampleRate,
    lengthSec,
    rt60Sec: rt60,
    hfRatio: Math.max(0.1, Math.min(1, 1 - effDamp * 0.88)),
    preDelaySec: nominalPreDelaySec(type),
    sizeScale: 0.55 + Math.max(0.2, Math.min(1, size)) * 0.9,
    kind: type,
    seed,
  });
  const impulse = ctx.createBuffer(2, irL.length, ctx.sampleRate);
  impulse.getChannelData(0).set(irL);
  impulse.getChannelData(1).set(irR);

  if (ctxMap.size >= 8) {
    const oldestKey = ctxMap.keys().next().value;
    if (oldestKey !== undefined) ctxMap.delete(oldestKey);
  }
  ctxMap.set(sig, impulse);
  return impulse;
}

const SAMPLE_HOLD_STEPS = 8;
const SAMPLE_HOLD_CACHE = new WeakMap<BaseAudioContext, AudioBuffer>();

/** Shared 1-second looping buffer of stepped random values used by the S&H LFO (rate set via playbackRate). */
function getSampleHoldBuffer(ctx: BaseAudioContext): AudioBuffer {
  const cached = SAMPLE_HOLD_CACHE.get(ctx);
  if (cached) return cached;
  const samples = renderSampleHoldSamples(ctx.sampleRate, SAMPLE_HOLD_STEPS);
  const buf = ctx.createBuffer(1, samples.length, ctx.sampleRate);
  buf.getChannelData(0).set(samples);
  SAMPLE_HOLD_CACHE.set(ctx, buf);
  return buf;
}

const ORGAN_WAVE_CACHE = new WeakMap<BaseAudioContext, Map<string, PeriodicWave>>();

interface LayerFxNodes {
  inputNode: GainNode;
  setLevel: (level: number) => void;
  update: (fx: FxRackParams, bpm: number, layerEnabled?: boolean, layer?: LayerConfig) => void;
  /** Pedal / held-key state that drives the piano sympathetic-resonance bank (no-op for non-piano layers). */
  setPianoDamperState: (state: ResonanceDamperState) => void;
  dispose: () => void;
}

function buildLayerFxChain(
  ctx: BaseAudioContext,
  destination: AudioNode,
  initialFx: FxRackParams,
  initialBpm: number,
  initialEnabled = true,
  initialLayer?: LayerConfig,
  sharedReverbSend?: AudioNode
): LayerFxNodes {
  const inputNode = ctx.createGain();
  inputNode.gain.value = 1.0;

  // Live per-layer channel fader GainNode so moving faders smoothly attenuates held/sustained audio in real time
  const layerLevelGain = ctx.createGain();
  layerLevelGain.gain.value = computeLayerLevelGain(initialLayer?.level ?? 0.8);
  inputNode.connect(layerLevelGain);

  // Stage anchors enable TRUE zero-CPU bypass per FX module (no idle feedback loops, biquads, or waveshapers running!)
  const stage1In = ctx.createGain();
  const stage2In = ctx.createGain();
  const stage3In = ctx.createGain();
  const stage4In = ctx.createGain();
  const stage5In = ctx.createGain();

  // 0a. Per-layer organ bus: scanner vibrato/chorus + two-rotor Leslie (doppler + AM + speed ramps).
  // Built lazily-wired: with vibrato off and rotary Stop it is a passthrough with its oscillators stopped.
  const organBus: OrganBus = createOrganBus(ctx);

  // 0b. Per-layer Piano Voicing Stage (soundboard body + presence/timbre + felt LP; bypassed completely on Organ/Synth!)
  const pianoBodyLow = ctx.createBiquadFilter();
  pianoBodyLow.type = 'lowshelf';
  pianoBodyLow.frequency.value = 185;
  pianoBodyLow.gain.value = 0;
  const pianoPresence = ctx.createBiquadFilter();
  pianoPresence.type = 'highshelf';
  pianoPresence.frequency.value = 3100;
  pianoPresence.gain.value = 0;
  const pianoWarmLp = ctx.createBiquadFilter();
  pianoWarmLp.type = 'lowpass';
  pianoWarmLp.frequency.value = 18000;
  pianoWarmLp.Q.value = BUTTERWORTH_Q_DB; // lowpass/highpass Q is in dB (see biquadUtil.ts)
  const pianoVoicingGain = ctx.createGain();
  pianoVoicingGain.gain.value = 1.0;
  pianoBodyLow.connect(pianoPresence);
  pianoPresence.connect(pianoWarmLp);
  pianoWarmLp.connect(pianoVoicingGain);

  // 0c. Piano sympathetic / damper resonance (tuned comb bank, built lazily and only wired while strings may ring)
  let resBank: StringResonanceBank | null = null;
  let resSend: GainNode | null = null;
  let resConnected = false;
  let resIdleTimer: number | null = null;
  let resAmount = 0;
  let resState: ResonanceDamperState = { pedalDown: false, heldPitchClasses: Array(12).fill(false) };

  // 1. Mod 1: Auto-Pan / Tremolo / RingMod / Wah / Pump (true bypassed when OFF)
  const mod1Pan = ctx.createStereoPanner();
  const mod1Gain = ctx.createGain();
  const mod1Filter = ctx.createBiquadFilter();
  mod1Filter.type = 'lowpass';
  mod1Filter.frequency.value = 16000;
  mod1Filter.Q.value = BUTTERWORTH_Q_DB;
  mod1Filter.connect(mod1Gain);
  mod1Gain.connect(mod1Pan);

  let mod1Lfo: OscillatorNode | null = null;
  const mod1PanDepth = ctx.createGain();
  const mod1TremDepth = ctx.createGain();
  const mod1WahDepth = ctx.createGain();
  mod1PanDepth.gain.value = 0;
  mod1TremDepth.gain.value = 0;
  mod1WahDepth.gain.value = 0;
  mod1PanDepth.connect(mod1Pan.pan);
  mod1TremDepth.connect(mod1Gain.gain);
  mod1WahDepth.connect(mod1Filter.frequency);

  const ensureMod1Lfo = () => {
    if (mod1Lfo) return mod1Lfo;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.connect(mod1PanDepth);
    osc.connect(mod1TremDepth);
    osc.connect(mod1WahDepth);
    osc.start();
    mod1Lfo = osc;
    return osc;
  };
  const stopMod1Lfo = () => {
    if (!mod1Lfo) return;
    try {
      mod1Lfo.stop();
      mod1Lfo.disconnect();
    } catch {
      // ignore
    }
    mod1Lfo = null;
  };

  // 2. Mod 2: Chorus / Flanger / Phaser (2-stage allpass) / Vibe / Ensemble / Spin (true bypassed when OFF -> 0 feedback delay CPU!)
  const mod2In = ctx.createGain();
  const mod2Dry = ctx.createGain();
  const mod2Wet = ctx.createGain();
  const mod2DelayL = ctx.createDelay(0.08);
  const mod2DelayR = ctx.createDelay(0.08);
  const mod2FbL = ctx.createGain();
  const mod2FbR = ctx.createGain();
  mod2FbL.gain.value = 0;
  mod2FbR.gain.value = 0;
  const mod2Merger = ctx.createChannelMerger(2);
  const mod2PhaserWet = ctx.createGain();
  mod2PhaserWet.gain.value = 0;
  const mod2Ap1 = ctx.createBiquadFilter();
  mod2Ap1.type = 'allpass';
  mod2Ap1.frequency.value = 720;
  mod2Ap1.Q.value = 2.6;
  const mod2Ap2 = ctx.createBiquadFilter();
  mod2Ap2.type = 'allpass';
  mod2Ap2.frequency.value = 1650;
  mod2Ap2.Q.value = 2.6;

  let mod2Lfo: OscillatorNode | null = null;
  const mod2LfoGainL = ctx.createGain();
  const mod2LfoGainR = ctx.createGain();
  const mod2PhaserDepth = ctx.createGain();
  mod2LfoGainL.gain.value = 0;
  mod2LfoGainR.gain.value = 0;
  mod2PhaserDepth.gain.value = 0;
  mod2LfoGainL.connect(mod2DelayL.delayTime);
  mod2LfoGainR.connect(mod2DelayR.delayTime);
  mod2PhaserDepth.connect(mod2Ap1.frequency);
  mod2PhaserDepth.connect(mod2Ap2.frequency);

  const ensureMod2Lfo = () => {
    if (mod2Lfo) return mod2Lfo;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.connect(mod2LfoGainL);
    osc.connect(mod2LfoGainR);
    osc.connect(mod2PhaserDepth);
    osc.start();
    mod2Lfo = osc;
    return osc;
  };
  const stopMod2Lfo = () => {
    if (!mod2Lfo) return;
    try {
      mod2Lfo.stop();
      mod2Lfo.disconnect();
    } catch {
      // ignore
    }
    mod2Lfo = null;
  };

  mod2In.connect(mod2Dry);
  mod2In.connect(mod2DelayL);
  mod2In.connect(mod2DelayR);
  mod2DelayL.connect(mod2FbL);
  mod2FbL.connect(mod2DelayL);
  mod2DelayR.connect(mod2FbR);
  mod2FbR.connect(mod2DelayR);
  mod2DelayL.connect(mod2Merger, 0, 0);
  mod2DelayR.connect(mod2Merger, 0, 1);
  mod2Merger.connect(mod2Wet);
  mod2In.connect(mod2Ap1);
  mod2Ap1.connect(mod2Ap2);
  mod2Ap2.connect(mod2PhaserWet);
  const mod2Out = ctx.createGain();
  mod2Dry.connect(mod2Out);
  mod2Wet.connect(mod2Out);
  mod2PhaserWet.connect(mod2Out);

  // 3. Amp Sim & 3-Band EQ (true bypassed when OFF -> 0 WaveShaper & 0 Biquad CPU!)
  const ampIn = ctx.createGain();
  const shaperBypassGain = ctx.createGain();
  shaperBypassGain.gain.value = 1.0;
  const shaperPreAtten = ctx.createGain();
  shaperPreAtten.gain.value = 0.42;
  const shaper = ctx.createWaveShaper();
  shaper.oversample = 'none';
  const shaperWetGain = ctx.createGain();
  shaperWetGain.gain.value = 0;
  const ampMakeup = ctx.createGain();
  ampMakeup.gain.value = 1.0;
  const ampToneFilter = ctx.createBiquadFilter();
  ampToneFilter.type = 'lowpass';
  ampToneFilter.frequency.value = 18000;
  ampToneFilter.Q.value = BUTTERWORTH_Q_DB;
  const ampToneFilter2 = ctx.createBiquadFilter();
  ampToneFilter2.type = 'lowpass';
  ampToneFilter2.frequency.value = 18000;
  ampToneFilter2.Q.value = BUTTERWORTH_Q_DB;
  // 3rd cascaded section aligns LP24/HP24 with wxstage::ThreeSectionFilter (3x RBJ biquad)
  const ampToneFilter3 = ctx.createBiquadFilter();
  ampToneFilter3.type = 'lowpass';
  ampToneFilter3.frequency.value = 18500;
  ampToneFilter3.Q.value = BUTTERWORTH_Q_DB;
  const eqBass = ctx.createBiquadFilter();
  eqBass.type = 'lowshelf';
  eqBass.frequency.value = 120;
  const eqMid = ctx.createBiquadFilter();
  eqMid.type = 'peaking';
  eqMid.frequency.value = 950;
  eqMid.Q.value = 0.9;
  const eqTreble = ctx.createBiquadFilter();
  eqTreble.type = 'highshelf';
  eqTreble.frequency.value = 3600;

  ampIn.connect(shaperBypassGain);
  shaperBypassGain.connect(ampMakeup);
  ampIn.connect(shaperPreAtten);
  shaperPreAtten.connect(shaper);
  shaper.connect(shaperWetGain);
  shaperWetGain.connect(ampMakeup);
  ampMakeup.connect(ampToneFilter);
  ampToneFilter.connect(ampToneFilter2);
  ampToneFilter2.connect(ampToneFilter3);
  ampToneFilter3.connect(eqBass);
  eqBass.connect(eqMid);
  eqMid.connect(eqTreble);

  // 4. Tempo Ping-Pong Delay (true bypassed when OFF -> 0 2-second feedback delay loop CPU!)
  const delayDry = ctx.createGain();
  const delayWet = ctx.createGain();
  const delayInL = ctx.createGain();
  const delayInR = ctx.createGain();
  const delayL = ctx.createDelay(2.0);
  const delayR = ctx.createDelay(2.0);
  const delayFbL = ctx.createGain();
  const delayFbR = ctx.createGain();
  const delayLpL = ctx.createBiquadFilter();
  const delayLpR = ctx.createBiquadFilter();
  const delayMerger = ctx.createChannelMerger(2);
  const delaySplitter = ctx.createChannelSplitter(2);
  delaySplitter.connect(delayInL, 0);
  delaySplitter.connect(delayInR, 1);
  delayInL.connect(delayL);
  delayInR.connect(delayR);
  delayL.connect(delayLpL);
  delayR.connect(delayLpR);
  delayLpL.connect(delayFbL);
  delayLpR.connect(delayFbR);
  delayFbL.connect(delayR);
  delayFbR.connect(delayL);
  delayLpL.connect(delayMerger, 0, 0);
  delayLpR.connect(delayMerger, 0, 1);
  delayMerger.connect(delayWet);

  // 5. Convolution Reverb (on mobile, uses shared hybrid 0.42s diffusion convolver + damped feedback tail)
  const revDry = ctx.createGain();
  const revWet = ctx.createGain();
  const convolver = sharedReverbSend ? null : ctx.createConvolver();
  revWet.gain.value = 0;

  // Dynamic bypass connection helpers (disconnect idle stages so WebAudio skips processing them entirely)
  const stageConnected = {
    s0: '' as '' | 'piano' | 'organ' | 'direct',
    m1: null as boolean | null,
    m2: null as boolean | null,
    amp: null as boolean | null,
    dly: null as boolean | null,
  };
  const stageIdleTimers: Record<'m1' | 'm2' | 'amp' | 'dly', number | null> = {
    m1: null,
    m2: null,
    amp: null,
    dly: null,
  };

  const clearStageTimer = (key: 'm1' | 'm2' | 'amp' | 'dly') => {
    const t = stageIdleTimers[key];
    if (t !== null) {
      window.clearTimeout(t);
      stageIdleTimers[key] = null;
    }
  };

  const wireStage0 = (mode: 'piano' | 'organ' | 'direct') => {
    if (stageConnected.s0 === mode) return;
    try {
      layerLevelGain.disconnect();
      pianoVoicingGain.disconnect();
      organBus.output.disconnect();
    } catch {
      // ignore
    }
    resConnected = false; // pianoVoicingGain.disconnect() above also dropped the resonance send
    stageConnected.s0 = mode;
    if (mode === 'piano') {
      layerLevelGain.connect(pianoBodyLow);
      pianoVoicingGain.connect(stage1In);
    } else if (mode === 'organ') {
      layerLevelGain.connect(organBus.input);
      organBus.output.connect(stage1In);
    } else {
      layerLevelGain.connect(stage1In);
    }
  };

  const wireToggleStage = (
    key: 'm1' | 'm2' | 'amp' | 'dly',
    enabled: boolean,
    anchorIn: AudioNode,
    anchorOut: AudioNode,
    branchIn: AudioNode,
    branchOut: AudioNode,
    onDisconnected?: () => void
  ) => {
    if (stageConnected[key] === enabled) return;
    clearStageTimer(key);
    stageConnected[key] = enabled;
    if (enabled) {
      try {
        anchorIn.disconnect(anchorOut);
      } catch {
        // ignore
      }
      try {
        anchorIn.connect(branchIn);
        branchOut.connect(anchorOut);
      } catch {
        // ignore
      }
    } else {
      try {
        anchorIn.connect(anchorOut);
      } catch {
        // ignore
      }
      // Disconnect heavy branch immediately if first init, else after tiny fade to avoid clicks
      const detach = () => {
        stageIdleTimers[key] = null;
        if (stageConnected[key] !== false) return;
        try {
          anchorIn.disconnect(branchIn);
          branchOut.disconnect(anchorOut);
        } catch {
          // ignore
        }
        onDisconnected?.();
      };
      if (anchorIn === stage1In || anchorIn === stage2In || anchorIn === stage3In || anchorIn === stage4In) {
        stageIdleTimers[key] = window.setTimeout(detach, 35);
      } else {
        detach();
      }
    }
  };

  // Initial direct path for stage 5 -> reverb dry/wet
  stage5In.connect(revDry);
  if (sharedReverbSend) {
    stage5In.connect(revWet);
  } else if (convolver) {
    stage5In.connect(convolver);
    convolver.connect(revWet);
  }

  let isOutputConnected = false;
  let disconnectTimer: number | null = null;
  let convConnected = Boolean(convolver);
  let convIdleTimer: number | null = null;
  let wasRevOn: boolean | null = null;

  const connectOutput = () => {
    if (disconnectTimer !== null) {
      window.clearTimeout(disconnectTimer);
      disconnectTimer = null;
    }
    if (isOutputConnected) return;
    isOutputConnected = true;
    try {
      revDry.connect(destination);
      if (sharedReverbSend) {
        revWet.connect(sharedReverbSend);
      } else if (convolver) {
        if (wasRevOn !== false) {
          convolver.connect(revWet);
          convConnected = true;
        }
        revWet.connect(destination);
      }
    } catch {
      // ignore
    }
  };
  const disconnectOutput = () => {
    if (!isOutputConnected) return;
    isOutputConnected = false;
    try {
      revDry.disconnect(destination);
    } catch {
      // ignore
    }
    try {
      if (sharedReverbSend) {
        revWet.disconnect(sharedReverbSend);
      } else if (convolver) {
        if (convConnected) {
          convolver.disconnect(revWet);
          convConnected = false;
        }
        revWet.disconnect(destination);
      }
    } catch {
      // ignore
    }
  };

  let lastRevSig = '';
  let lastUpdateSig = '';
  let wasOutputEnabled: boolean | null = null;
  let wasFxActive: boolean | null = null;
  let wasMod1On: boolean | null = null;
  let wasMod2On: boolean | null = null;
  let wasAmpOn: boolean | null = null;
  let wasDelayOn: boolean | null = null;

  const setConvolverConnected = (shouldConnect: boolean) => {
    if (!convolver || sharedReverbSend) return;
    if (shouldConnect) {
      if (convIdleTimer !== null) {
        window.clearTimeout(convIdleTimer);
        convIdleTimer = null;
      }
      if (!convConnected && isOutputConnected) {
        try {
          convolver.connect(revWet);
          convConnected = true;
        } catch {
          // ignore
        }
      }
    } else if (convConnected && convIdleTimer === null) {
      convIdleTimer = window.setTimeout(() => {
        convIdleTimer = null;
        if (wasRevOn === false && convConnected) {
          try {
            convolver.disconnect(revWet);
            convConnected = false;
          } catch {
            // ignore
          }
        }
      }, 220);
    }
  };

  const setResonanceWiring = (on: boolean) => {
    if (on === resConnected || !resBank) return;
    try {
      if (on) {
        if (!resSend) {
          resSend = ctx.createGain();
          resSend.gain.value = 1;
        }
        pianoVoicingGain.connect(resSend);
        resSend.connect(resBank.input);
        resBank.output.connect(stage1In);
      } else {
        if (resSend) {
          pianoVoicingGain.disconnect(resSend);
          resSend.disconnect();
        }
        resBank.output.disconnect(stage1In);
      }
      resConnected = on;
    } catch {
      // ignore
    }
  };

  const applyResonance = () => {
    const eligible = stageConnected.s0 === 'piano' && resAmount > 0.02;
    if (!eligible) {
      resBank?.setState({ pedalDown: false, heldPitchClasses: Array(12).fill(false) }, 0);
    } else {
      if (!resBank) resBank = createStringResonanceBank(ctx);
      resBank.setState(resState, resAmount);
    }
    const ringing = eligible && Boolean(resBank?.isRinging());
    if (ringing) {
      if (resIdleTimer !== null) {
        window.clearTimeout(resIdleTimer);
        resIdleTimer = null;
      }
      setResonanceWiring(true);
    } else if (resConnected && resIdleTimer === null) {
      // let the strings ring out (~RT60 of the comb bank) before removing it from the graph
      resIdleTimer = window.setTimeout(() => {
        resIdleTimer = null;
        if (!(stageConnected.s0 === 'piano' && resAmount > 0.02 && resBank?.isRinging())) {
          setResonanceWiring(false);
        }
      }, 3800);
    }
  };

  const setPianoDamperState = (state: ResonanceDamperState) => {
    resState = state;
    applyResonance();
  };

  const setLevel = (level: number) => {
    const now = ctx.currentTime;
    layerLevelGain.gain.setTargetAtTime(computeLayerLevelGain(level), now, GAIN_SMOOTH_TC);
  };

  const update = (fx: FxRackParams, bpm: number, layerEnabled = true, layer?: LayerConfig) => {
    const now = ctx.currentTime;
    if (layer?.level !== undefined) {
      layerLevelGain.gain.setTargetAtTime(computeLayerLevelGain(layer.level), now, GAIN_SMOOTH_TC);
    }

    const masterOn = fx.masterEnabled !== false;
    const active = layerEnabled && masterOn;
    const pnoCfg = layer?.engine === 'piano' ? layer.piano : undefined;
    const orgCfg = layer?.engine === 'organ' ? layer.organ : undefined;
    const pnoSig = pnoCfg
      ? `P:${pnoCfg.timbre}:${(pnoCfg.stringResonance ?? 0).toFixed(2)}:${pnoCfg.dynComp ?? 0}:${pnoCfg.softRelease ? 1 : 0}`
      : orgCfg
        ? `O:${orgCfg.vibratoOn ? orgCfg.vibratoMode ?? 'C3' : '0'}:${orgCfg.rotaryEnabled !== false ? orgCfg.rotarySpeed : 'Stop'}`
        : 'NP';

    wasOutputEnabled = layerEnabled;
    if (layerEnabled) {
      connectOutput();
    } else if (isOutputConnected && disconnectTimer === null) {
      disconnectTimer = window.setTimeout(() => {
        disconnectTimer = null;
        if (wasOutputEnabled === false) disconnectOutput();
      }, 1400);
    }

    if (!active && wasFxActive === false && lastUpdateSig === `BYPASS|${pnoSig}`) {
      return;
    }
    const updateSig = active
      ? `${pnoSig}|${bpm}|${fx.mod1.enabled ? 1 : 0}:${fx.mod1.type}:${fx.mod1.rate.toFixed(2)}:${fx.mod1.amount.toFixed(2)}:${fx.mod1.variation ? 1 : 0}|${fx.mod2.enabled ? 1 : 0}:${fx.mod2.type}:${fx.mod2.rate.toFixed(2)}:${fx.mod2.depth.toFixed(2)}:${fx.mod2.mix.toFixed(2)}:${fx.mod2.variation ? 1 : 0}|${fx.ampEq.enabled ? 1 : 0}:${fx.ampEq.model}:${fx.ampEq.drive.toFixed(2)}:${fx.ampEq.bass.toFixed(2)}:${fx.ampEq.mid.toFixed(2)}:${fx.ampEq.treble.toFixed(2)}:${fx.ampEq.midFreq ?? 950}:${fx.ampEq.variation ? 1 : 0}|${fx.delay.enabled ? 1 : 0}:${fx.delay.timeMs}:${fx.delay.sync ? 1 : 0}:${fx.delay.division}:${fx.delay.pingPong ? 1 : 0}:${fx.delay.feedback.toFixed(2)}:${fx.delay.mix.toFixed(2)}:${fx.delay.lpFilter}:${fx.delay.filterMode ?? 'LP'}|${fx.reverb.enabled ? 1 : 0}:${fx.reverb.type}:${fx.reverb.size.toFixed(2)}:${fx.reverb.damp.toFixed(2)}:${fx.reverb.mix.toFixed(2)}:${fx.reverb.tone ?? 'Normal'}:${fx.reverb.variation ? 1 : 0}`
      : `BYPASS|${pnoSig}`;
    if (updateSig === lastUpdateSig) {
      return;
    }
    lastUpdateSig = updateSig;
    wasFxActive = active;

    // 0. Stage 0: Piano voicing (Piano only), Shared Scanner/Rotary Bus (Organ only), or direct zero-CPU wire!
    if (pnoCfg) {
      wireStage0('piano');
      const bodyGain = pnoCfg.timbre === 'Soft' ? 0.3 : 0;
      const presenceGain =
        pnoCfg.timbre === 'Bright' ? 1.2 : pnoCfg.timbre === 'Soft' ? -3.0 : 0;
      const lpFreq =
        pnoCfg.timbre === 'Soft' ? 3600 : pnoCfg.timbre === 'Bright' ? 18500 : 16500;
      pianoBodyLow.gain.setTargetAtTime(bodyGain, now, FX_PARAM_TC);
      pianoPresence.gain.setTargetAtTime(presenceGain, now, FX_PARAM_TC);
      pianoWarmLp.frequency.setTargetAtTime(lpFreq, now, FX_PARAM_TC);
      pianoVoicingGain.gain.setTargetAtTime(1.0, now, FX_PARAM_TC);
      resAmount = layerEnabled ? pnoCfg.stringResonance ?? 0 : 0;
      applyResonance();
    } else if (orgCfg) {
      // Organ: scanner vibrato/chorus + Leslie live on the per-layer organ bus (see organDsp.ts)
      wireStage0('organ');
      organBus.update(layerEnabled ? orgCfg : undefined);
      resAmount = 0;
      applyResonance();
    } else {
      wireStage0('direct');
      resAmount = 0;
      applyResonance();
    }

    // 1. Mod 1 (TRUE bypassed when OFF -> 0 Biquads, 0 StereoPanners, 0 LFOs!)
    const mod1On = active && fx.mod1.enabled;
    const mod1Switched = mod1On !== wasMod1On;
    wasMod1On = mod1On;
    wireToggleStage('m1', mod1On, stage1In, stage2In, mod1Filter, mod1Pan, stopMod1Lfo);
    const setM1 = (p: AudioParam, v: number) =>
      mod1Switched ? snapParam(p, v, now) : p.setTargetAtTime(v, now, FX_PARAM_TC);
    const mod1RateMul = fx.mod1.variation ? 1.5 : 1.0;
    const mod1Freq = fx.mod1.type === 'RingMod' ? 18 + fx.mod1.rate * 14 : fx.mod1.rate * mod1RateMul;
    if (!mod1On) {
      stopMod1Lfo();
    } else if (fx.mod1.type === 'A-Pan') {
      ensureMod1Lfo().frequency.setTargetAtTime(mod1Freq, now, FX_PARAM_TC);
      setM1(mod1PanDepth.gain, fx.mod1.amount);
      setM1(mod1TremDepth.gain, 0);
      setM1(mod1WahDepth.gain, 0);
      setM1(mod1Gain.gain, 1);
      mod1Filter.type = 'lowpass';
      setM1(mod1Filter.frequency, 16000);
      setM1(mod1Filter.Q, BUTTERWORTH_Q_DB);
    } else if (fx.mod1.type === 'RingMod') {
      ensureMod1Lfo().frequency.setTargetAtTime(mod1Freq, now, FX_PARAM_TC);
      setM1(mod1PanDepth.gain, 0);
      setM1(mod1TremDepth.gain, fx.mod1.amount * 0.9);
      setM1(mod1WahDepth.gain, 0);
      setM1(mod1Gain.gain, Math.max(0.05, 1 - fx.mod1.amount * 0.85));
      mod1Filter.type = 'lowpass';
      setM1(mod1Filter.frequency, 16000);
      setM1(mod1Filter.Q, BUTTERWORTH_Q_DB);
    } else if (fx.mod1.type === 'A-Wah' || fx.mod1.type === 'Wah') {
      ensureMod1Lfo().frequency.setTargetAtTime(mod1Freq, now, FX_PARAM_TC);
      setM1(mod1PanDepth.gain, 0);
      setM1(mod1TremDepth.gain, 0);
      setM1(mod1Gain.gain, 1);
      mod1Filter.type = 'bandpass';
      setM1(mod1Filter.frequency, 650 + fx.mod1.amount * 950);
      setM1(mod1Filter.Q, fx.mod1.variation ? 4.8 : 3.2);
      setM1(mod1WahDepth.gain, fx.mod1.amount * 900);
    } else {
      ensureMod1Lfo().frequency.setTargetAtTime(mod1Freq, now, FX_PARAM_TC);
      setM1(mod1PanDepth.gain, 0);
      setM1(mod1WahDepth.gain, 0);
      mod1Filter.type = 'lowpass';
      setM1(mod1Filter.frequency, 16000);
      setM1(mod1Filter.Q, BUTTERWORTH_Q_DB);
      const depth = fx.mod1.type === 'Pump' ? fx.mod1.amount * 0.65 : fx.mod1.amount * 0.45;
      setM1(mod1TremDepth.gain, depth);
      setM1(mod1Gain.gain, 1 - depth);
    }

    // 2. Mod 2 (TRUE bypassed when OFF -> 0 feedback delay loops & 0 allpass Biquads!)
    const mod2On = active && fx.mod2.enabled;
    const mod2Switched = mod2On !== wasMod2On;
    wasMod2On = mod2On;
    wireToggleStage('m2', mod2On, stage2In, stage3In, mod2In, mod2Out, stopMod2Lfo);
    const setM2 = (p: AudioParam, v: number) =>
      mod2Switched ? snapParam(p, v, now) : p.setTargetAtTime(v, now, FX_PARAM_TC);
    if (!mod2On) {
      setM2(mod2FbL.gain, 0);
      setM2(mod2FbR.gain, 0);
      setM2(mod2Wet.gain, 0);
      setM2(mod2PhaserWet.gain, 0);
      stopMod2Lfo();
    } else {
      const m2Type = fx.mod2.type;
      const depthMul = fx.mod2.variation ? 1.4 : 1.0;
      ensureMod2Lfo().frequency.setTargetAtTime(fx.mod2.rate * (fx.mod2.variation ? 1.35 : 1), now, FX_PARAM_TC);
      if (m2Type === 'Phaser') {
        setM2(mod2Wet.gain, 0);
        setM2(mod2FbL.gain, 0);
        setM2(mod2FbR.gain, 0);
        setM2(mod2LfoGainL.gain, 0);
        setM2(mod2LfoGainR.gain, 0);
        setM2(mod2Ap1.Q, fx.mod2.variation ? 4.2 : 2.6);
        setM2(mod2Ap2.Q, fx.mod2.variation ? 4.2 : 2.6);
        setM2(mod2PhaserDepth.gain, 650 * fx.mod2.depth * depthMul);
        setM2(mod2Dry.gain, 1 - fx.mod2.mix * 0.42);
        setM2(mod2PhaserWet.gain, fx.mod2.mix * 0.92);
      } else {
        setM2(mod2PhaserWet.gain, 0);
        setM2(mod2PhaserDepth.gain, 0);
        const baseDelay =
          m2Type === 'Flanger'
            ? 0.0026
            : m2Type === 'Vibe'
              ? 0.0085
              : m2Type === 'Spin'
                ? 0.011
                : m2Type === 'Ensemble'
                  ? 0.019
                  : 0.0135;
        const depthSec = (m2Type === 'Flanger' ? 0.002 : m2Type === 'Ensemble' ? 0.007 : 0.0052) * fx.mod2.depth * depthMul;
        const fbAmt =
          m2Type === 'Flanger'
            ? Math.min(0.72, 0.48 + fx.mod2.depth * 0.22)
            : m2Type === 'Spin'
              ? 0.22
              : m2Type === 'Ensemble'
                ? 0.16
                : 0.08;
        mod2DelayL.delayTime.setTargetAtTime(baseDelay, now, FX_PARAM_TC);
        mod2DelayR.delayTime.setTargetAtTime(
          baseDelay + (m2Type === 'Vibe' ? 0 : m2Type === 'Spin' ? 0.006 : m2Type === 'Ensemble' ? 0.005 : 0.003),
          now,
          FX_PARAM_TC
        );
        setM2(mod2FbL.gain, fbAmt);
        setM2(mod2FbR.gain, fbAmt);
        setM2(mod2LfoGainL.gain, depthSec);
        setM2(mod2LfoGainR.gain, m2Type === 'Vibe' ? depthSec : -depthSec);
        const dryAmt = m2Type === 'Vibe' ? 0 : 1 - fx.mod2.mix * 0.45;
        setM2(mod2Dry.gain, dryAmt);
        setM2(mod2Wet.gain, m2Type === 'Vibe' ? 1 : fx.mod2.mix);
      }
    }

    // 3. Amp & EQ (TRUE bypassed when OFF -> 0 WaveShapers & 0 Biquads!)
    const ampOn = active && fx.ampEq.enabled;
    const ampSwitched = ampOn !== wasAmpOn;
    wasAmpOn = ampOn;
    wireToggleStage('amp', ampOn, stage3In, stage4In, ampIn, eqTreble);
    const setAmp = (p: AudioParam, v: number) =>
      ampSwitched ? snapParam(p, v, now) : p.setTargetAtTime(v, now, FX_PARAM_TC);
    if (ampOn) {
      // RBJ biquad equations match recovered WX Stage-IV routines 0x18000E710 (LP), 0x18000E7E0 (HP), 0x18000E610 (Peaking EQ)
      const safeMidHz = Math.max(20, wxClampCutoff(fx.ampEq.midFreq ?? 950, ctx.sampleRate));
      const safeMaxHz = Math.max(20, wxClampCutoff(18500, ctx.sampleRate));
      eqMid.frequency.setTargetAtTime(safeMidHz, now, FX_PARAM_TC);
      const m = fx.ampEq.model;
      const isFilterModel = m === 'LP24' || m === 'HP24';
      const driveStg = computeAmpDriveStaging(m, fx.ampEq.drive, Boolean(fx.ampEq.variation));
      const modelBass = m === 'Twin' ? 1.5 : m === 'Small' ? -1.0 : m === 'ToRotary' ? 1.2 : 0;
      const modelMid = m === 'Small' ? 2.2 : m === 'JC' ? -0.6 : m === 'ToRotary' ? 1.4 : 0;
      const modelTreb = m === 'JC' ? 1.6 : m === 'Twin' ? 1.2 : m === 'Small' ? -0.6 : m === 'ToRotary' ? -0.8 : 0;
      shaper.oversample = !IS_MOBILE_AUDIO && driveStg.driveActive ? '4x' : 'none';
      shaper.curve = makeDriveCurve(driveStg.totalDrive);
      setAmp(shaperPreAtten.gain, driveStg.preAtten);
      setAmp(shaperBypassGain.gain, driveStg.bypassGain);
      setAmp(shaperWetGain.gain, driveStg.wetGain);
      setAmp(ampMakeup.gain, driveStg.makeupGain);
      if (isFilterModel) {
        // LP24 / HP24: genuine 4th-order (24 dB/oct) filter built from two biquad sections whose Q values are
        // the 4th-order Butterworth pole pairs (0.541 / 1.307). The "mid" knob raises the resonance of the
        // upper pole pair. Third section is parked as a transparent 18.5 kHz low-pass.
        // NOTE: lowpass/highpass Q AudioParams are in dB, so the linear Q values are converted.
        const fType = m === 'HP24' ? 'highpass' : 'lowpass';
        const fFreq = safeMidHz;
        const resQ = Math.max(BUTTERWORTH4_Q_LINEAR[1], 1.1 + Math.max(0, fx.ampEq.mid) * 0.65);
        ampToneFilter.type = fType;
        ampToneFilter2.type = fType;
        ampToneFilter3.type = 'lowpass';
        setAmp(ampToneFilter.frequency, fFreq);
        setAmp(ampToneFilter2.frequency, fFreq);
        setAmp(ampToneFilter3.frequency, safeMaxHz);
        setAmp(ampToneFilter.Q, linearQToDb(BUTTERWORTH4_Q_LINEAR[0]));
        setAmp(ampToneFilter2.Q, linearQToDb(resQ));
        setAmp(ampToneFilter3.Q, BUTTERWORTH_Q_DB);
        setAmp(eqMid.gain, 0);
      } else {
        const cabCutoff = Math.max(20, wxClampCutoff(m === 'Small' ? 3800 : m === 'ToRotary' ? 5200 : 18500, ctx.sampleRate));
        ampToneFilter.type = 'lowpass';
        ampToneFilter2.type = 'lowpass';
        ampToneFilter3.type = 'lowpass';
        setAmp(ampToneFilter.frequency, cabCutoff);
        setAmp(ampToneFilter2.frequency, safeMaxHz);
        setAmp(ampToneFilter3.frequency, safeMaxHz);
        setAmp(ampToneFilter.Q, BUTTERWORTH_Q_DB);
        setAmp(ampToneFilter2.Q, BUTTERWORTH_Q_DB);
        setAmp(ampToneFilter3.Q, BUTTERWORTH_Q_DB);
        setAmp(eqMid.gain, fx.ampEq.mid + modelMid);
      }
      setAmp(eqBass.gain, fx.ampEq.bass + modelBass);
      setAmp(eqTreble.gain, fx.ampEq.treble + modelTreb);
    } else {
      shaper.oversample = 'none';
    }

    // 4. Delay (TRUE bypassed when OFF -> 0 2-second cross-fed feedback delay loops!)
    const delayOn = active && fx.delay.enabled && fx.delay.mix > 0.001;
    const delaySwitched = delayOn !== wasDelayOn;
    wasDelayOn = delayOn;
    wireToggleStage('dly', delayOn, stage4In, stage5In, delaySplitter, delayWet);
    if (delaySwitched) {
      if (delayOn) {
        try {
          stage4In.connect(delayDry);
          delayDry.connect(stage5In);
        } catch {
          // ignore
        }
      } else {
        try {
          stage4In.disconnect(delayDry);
          delayDry.disconnect(stage5In);
        } catch {
          // ignore
        }
      }
    }
    const setDly = (p: AudioParam, v: number) =>
      delaySwitched ? snapParam(p, v, now) : p.setTargetAtTime(v, now, FX_PARAM_TC);
    if (delayOn) {
      let delaySec = fx.delay.timeMs / 1000;
      if (fx.delay.sync) {
        const beatSec = 60 / Math.max(40, bpm);
        const mult =
          fx.delay.division === '1/4'
            ? 1
            : fx.delay.division === '1/8'
              ? 0.5
              : fx.delay.division === '3/16'
                ? 0.75
                : 0.25;
        delaySec = beatSec * mult;
      }
      delaySec = Math.max(0.02, Math.min(1.8, delaySec));
      delayL.delayTime.setTargetAtTime(delaySec, now, FX_PARAM_TC);
      delayR.delayTime.setTargetAtTime(fx.delay.pingPong ? delaySec * 0.75 : delaySec, now, FX_PARAM_TC);
      delayInL.gain.setTargetAtTime(1, now, FX_PARAM_TC);
      delayInR.gain.setTargetAtTime(fx.delay.pingPong ? 0 : 1, now, FX_PARAM_TC);
      const fMode = fx.delay.filterMode ?? 'LP';
      delayLpL.type = fMode === 'HP' ? 'highpass' : fMode === 'BP' ? 'bandpass' : 'lowpass';
      delayLpR.type = delayLpL.type;
      delayLpL.frequency.setTargetAtTime(fMode === 'Off' ? 16500 : fx.delay.lpFilter, now, FX_PARAM_TC);
      delayLpR.frequency.setTargetAtTime(fMode === 'Off' ? 16500 : fx.delay.lpFilter, now, FX_PARAM_TC);
      // bandpass Q is linear; lowpass/highpass Q is in dB -> Butterworth
      delayLpL.Q.setTargetAtTime(fMode === 'BP' ? 1.8 : BUTTERWORTH_Q_DB, now, FX_PARAM_TC);
      delayLpR.Q.setTargetAtTime(fMode === 'BP' ? 1.8 : BUTTERWORTH_Q_DB, now, FX_PARAM_TC);
      const safeFb = Math.min(0.84, fx.delay.feedback);
      setDly(delayFbL.gain, safeFb);
      setDly(delayFbR.gain, safeFb);
      setDly(delayDry.gain, 1);
      setDly(delayWet.gain, fx.delay.mix);
    } else {
      setDly(delayFbL.gain, 0);
      setDly(delayFbR.gain, 0);
      setDly(delayWet.gain, 0);
    }

    // 5. Reverb (KEEP ConvolverNode IR buffer cached when bypassed so OFF->ON is instantaneous with ZERO FFT rebuild stall!)
    const revOn = active && fx.reverb.enabled && fx.reverb.mix > 0.001;
    const revSwitched = revOn !== wasRevOn;
    wasRevOn = revOn;
    if (revOn) {
      if (convolver) {
        const revTone = fx.reverb.tone ?? 'Normal';
        const effSize = fx.reverb.variation ? Math.min(1, fx.reverb.size + 0.25) : fx.reverb.size;
        const effDamp = fx.reverb.variation ? Math.max(0.08, fx.reverb.damp - 0.15) : fx.reverb.damp;
        const revSig = `${fx.reverb.type}:${effSize.toFixed(2)}:${effDamp.toFixed(2)}:${revTone}`;
        if (revSig !== lastRevSig || !convolver.buffer) {
          lastRevSig = revSig;
          convolver.buffer = getOrCreateReverbImpulse(ctx, revSig, fx.reverb.type, effSize, effDamp, revTone);
        }
        setConvolverConnected(true);
      }
      if (revSwitched) {
        snapParam(revDry.gain, 1 - fx.reverb.mix * 0.3, now, FX_SWITCH_RAMP_SEC);
        snapParam(revWet.gain, fx.reverb.mix, now, FX_SWITCH_RAMP_SEC);
      } else {
        revDry.gain.setTargetAtTime(1 - fx.reverb.mix * 0.3, now, FX_PARAM_TC);
        revWet.gain.setTargetAtTime(fx.reverb.mix, now, FX_PARAM_TC);
      }
    } else {
      snapParam(revDry.gain, 1, now, FX_SWITCH_RAMP_SEC);
      snapParam(revWet.gain, 0, now, FX_SWITCH_RAMP_SEC);
      setConvolverConnected(false);
    }
  };

  update(initialFx, initialBpm, initialEnabled, initialLayer);

  return {
    inputNode,
    setLevel,
    update,
    setPianoDamperState,
    dispose: () => {
      clearStageTimer('m1');
      clearStageTimer('m2');
      clearStageTimer('amp');
      clearStageTimer('dly');
      if (disconnectTimer !== null) {
        window.clearTimeout(disconnectTimer);
        disconnectTimer = null;
      }
      if (convIdleTimer !== null) {
        window.clearTimeout(convIdleTimer);
        convIdleTimer = null;
      }
      try {
        organBus.dispose();
        if (resIdleTimer !== null) {
          window.clearTimeout(resIdleTimer);
          resIdleTimer = null;
        }
        resBank?.dispose();
        stopMod1Lfo();
        stopMod2Lfo();
        disconnectOutput();
        if (convolver) convolver.buffer = null;
        inputNode.disconnect();
        layerLevelGain.disconnect();
      } catch {
        // Ignore cleanup errors
      }
    },
  };
}

interface EngineBusGraph {
  layerChains: Record<LayerId, LayerFxNodes>;
  analyserLeft: AnalyserNode;
  analyserRight: AnalyserNode;
  masterBusInput: GainNode;
  tapNode: AudioNode;
  setMasterLevel: (level: number) => void;
  setLayerLevel: (layerId: LayerId, level: number) => void;
  updateFx: (program: StageProgram, audioSettings?: AudioSettings) => void;
  dispose: () => void;
}

export function buildFxGraph(
  ctx: BaseAudioContext,
  destination: AudioNode,
  program: StageProgram,
  initialAudioSettings: AudioSettings = DEFAULT_AUDIO_SETTINGS
): EngineBusGraph {
  const isMobileGraph =
    IS_MOBILE_AUDIO && (typeof OfflineAudioContext === 'undefined' || !(ctx instanceof OfflineAudioContext));

  const compBusIn = ctx.createGain();
  const compressor = ctx.createDynamicsCompressor();
  compressor.knee.value = isMobileGraph ? 10 : 8;
  const masterGain = ctx.createGain();
  const trimGain = ctx.createGain();
  const stereoToMono = ctx.createGain();
  stereoToMono.channelCountMode = 'explicit';
  stereoToMono.channelInterpretation = 'speakers';
  // Lightweight 20 Hz DC blocker removes subsonic offset pops across Windows, macOS & Android
  const masterDcBlocker = ctx.createBiquadFilter();
  masterDcBlocker.type = 'highpass';
  masterDcBlocker.frequency.value = 20;
  masterDcBlocker.Q.value = BUTTERWORTH_Q_DB; // flat Butterworth (no +0.7 dB bump at 20 Hz)
  // Clean linear master output node (NO waveshaping saturation on the master bus!)
  const masterOutNode = ctx.createGain();
  masterOutNode.gain.value = 1.0;
  // Transparent emergency-only peak guard (8ms attack avoids low-frequency intermodulation fuzz; bypassed when disabled)
  const safetyLimiter = isMobileGraph ? null : ctx.createDynamicsCompressor();
  if (safetyLimiter) {
    safetyLimiter.threshold.value = -0.5;
    safetyLimiter.knee.value = 4.0;
    safetyLimiter.ratio.value = 6;
    safetyLimiter.attack.value = 0.008;
    safetyLimiter.release.value = 0.14;
  }

  const outSplitter = ctx.createChannelSplitter(2);
  const analyserLeft = ctx.createAnalyser();
  const analyserRight = ctx.createAnalyser();
  const fftSz = isMobileGraph ? 128 : 256;
  analyserLeft.fftSize = fftSz;
  analyserRight.fftSize = fftSz;

  const masterBusInput = ctx.createGain();
  masterBusInput.gain.value = 1.0;

  const compMakeup = ctx.createGain();
  compMakeup.gain.value = 1.0;

  // Wire Compressor lazily (TRUE bypassed when Compressor is OFF -> 0% DynamicsCompressor CPU!)
  let compConnected: boolean | null = null;
  const wireCompressor = (on: boolean) => {
    if (compConnected === on) return;
    compConnected = on;
    try {
      compBusIn.disconnect();
      compressor.disconnect();
      compMakeup.disconnect();
    } catch {
      // ignore
    }
    if (on) {
      compBusIn.connect(compressor);
      compressor.connect(compMakeup);
      compMakeup.connect(masterGain);
    } else {
      compBusIn.connect(masterGain);
    }
  };
  wireCompressor(false);

  let limiterConnected: boolean | null = null;
  const wireSafetyLimiter = (on: boolean) => {
    const wantLimiter = Boolean(on && safetyLimiter);
    if (limiterConnected === wantLimiter) return;
    limiterConnected = wantLimiter;
    try {
      masterDcBlocker.disconnect();
      safetyLimiter?.disconnect();
    } catch {
      // ignore
    }
    if (wantLimiter && safetyLimiter) {
      masterDcBlocker.connect(safetyLimiter);
      safetyLimiter.connect(masterOutNode);
    } else {
      masterDcBlocker.connect(masterOutNode);
    }
  };

  masterBusInput.connect(trimGain);
  masterGain.connect(trimGain);
  trimGain.connect(stereoToMono);
  stereoToMono.connect(masterDcBlocker);
  wireSafetyLimiter(initialAudioSettings.limiterEnabled);
  masterOutNode.connect(destination);
  masterOutNode.connect(outSplitter);
  outSplitter.connect(analyserLeft, 0);
  outSplitter.connect(analyserRight, 1);

  // Hybrid Mobile Reverb: compact 0.42s dense stereo ConvolverNode + warm damped tail feedback loop (~3x lower FFT CPU, full Hall/Cathedral sustain!)
  const useSharedMobileReverb = isMobileGraph;
  const sharedRevSend = useSharedMobileReverb ? ctx.createGain() : undefined;
  const sharedRevConvolver = useSharedMobileReverb ? ctx.createConvolver() : undefined;
  const sharedRevTailDelay = useSharedMobileReverb ? ctx.createDelay(0.45) : undefined;
  const sharedRevTailLp = useSharedMobileReverb ? ctx.createBiquadFilter() : undefined;
  const sharedRevTailFb = useSharedMobileReverb ? ctx.createGain() : undefined;
  let sharedRevConnected = false;
  let sharedRevIdleTimer: number | null = null;
  let sharedRevActive = false;
  if (sharedRevSend && sharedRevConvolver && sharedRevTailDelay && sharedRevTailLp && sharedRevTailFb) {
    sharedRevSend.gain.value = 0;
    sharedRevTailDelay.delayTime.value = 0.165;
    sharedRevTailLp.type = 'lowpass';
    sharedRevTailLp.frequency.value = 3800;
    sharedRevTailLp.Q.value = BUTTERWORTH_Q_DB;
    sharedRevTailFb.gain.value = 0;
    sharedRevSend.connect(sharedRevConvolver);
    sharedRevConvolver.connect(sharedRevTailDelay);
    sharedRevTailDelay.connect(sharedRevTailLp);
    sharedRevTailLp.connect(sharedRevTailFb);
  }
  const setSharedRevConnected = (on: boolean) => {
    if (!sharedRevConvolver) return;
    if (on) {
      if (sharedRevIdleTimer !== null) {
        window.clearTimeout(sharedRevIdleTimer);
        sharedRevIdleTimer = null;
      }
      if (!sharedRevConnected) {
        try {
          sharedRevTailFb?.connect(sharedRevConvolver);
          sharedRevConvolver.connect(compBusIn);
          sharedRevConnected = true;
        } catch {
          // ignore
        }
      }
    } else if (sharedRevConnected && sharedRevIdleTimer === null) {
      sharedRevIdleTimer = window.setTimeout(() => {
        sharedRevIdleTimer = null;
        if (!sharedRevActive && sharedRevConnected) {
          try {
            sharedRevTailFb?.disconnect(sharedRevConvolver);
            sharedRevConvolver.disconnect(compBusIn);
            sharedRevConnected = false;
          } catch {
            // ignore
          }
        }
      }, 220);
    }
  };
  let lastSharedRevSig = '';

  const layerChains = {} as Record<LayerId, LayerFxNodes>;
  for (const id of ALL_LAYER_IDS) {
    layerChains[id] = buildLayerFxChain(
      ctx,
      compBusIn,
      getLayerFx(program, id),
      program.bpm,
      program.layers[id]?.enabled !== false,
      program.layers[id],
      sharedRevSend
    );
  }

  let currentSettings = initialAudioSettings;

  const updateFx = (p: StageProgram, nextSettings?: AudioSettings) => {
    if (nextSettings) currentSettings = nextSettings;
    const now = ctx.currentTime;
    for (const id of ALL_LAYER_IDS) {
      layerChains[id].update(
        getLayerFx(p, id),
        p.bpm,
        p.layers[id]?.enabled !== false,
        p.layers[id]
      );
    }
    if (sharedRevConvolver && sharedRevSend && sharedRevTailDelay && sharedRevTailLp && sharedRevTailFb) {
      let chosenRev: FxRackParams['reverb'] | null = null;
      for (const id of ALL_LAYER_IDS) {
        const layerEnabled = p.layers[id]?.enabled !== false;
        const lfx = getLayerFx(p, id);
        if (layerEnabled && lfx.masterEnabled !== false && lfx.reverb.enabled && lfx.reverb.mix > 0.001) {
          chosenRev = lfx.reverb;
          break;
        }
      }
      if (chosenRev) {
        const revTone = chosenRev.tone ?? 'Normal';
        const effSize = chosenRev.variation ? Math.min(1, chosenRev.size + 0.25) : chosenRev.size;
        const effDamp = chosenRev.variation ? Math.max(0.08, chosenRev.damp - 0.15) : chosenRev.damp;
        const revSig = `${chosenRev.type}:${effSize.toFixed(2)}:${effDamp.toFixed(2)}:${revTone}`;
        if (revSig !== lastSharedRevSig || !sharedRevConvolver.buffer) {
          lastSharedRevSig = revSig;
          sharedRevConvolver.buffer = getOrCreateReverbImpulse(
            ctx,
            revSig,
            chosenRev.type,
            effSize,
            effDamp,
            revTone
          );
        }
        // Calibrate hybrid tail recirculation so 0.42s kernel blooms naturally into Room/Stage/Hall/Cathedral space
        const typeBaseFb =
          chosenRev.type === 'Booth'
            ? 0.12
            : chosenRev.type === 'Spring'
              ? 0.22
              : chosenRev.type === 'Room'
                ? 0.24
                : chosenRev.type === 'Stage'
                  ? 0.34
                  : chosenRev.type === 'Hall'
                    ? 0.44
                    : 0.52;
        const targetFb = Math.min(0.58, typeBaseFb + effSize * 0.16 - effDamp * 0.12);
        const lpFreq =
          revTone === 'Dark' ? 2300 : revTone === 'Bright' ? 6800 : 4200 - effDamp * 1400;
        const delayMs = chosenRev.type === 'Booth' ? 0.085 : chosenRev.type === 'Room' ? 0.12 : 0.165;
        sharedRevTailDelay.delayTime.setTargetAtTime(delayMs, now, FX_PARAM_TC);
        sharedRevTailLp.frequency.setTargetAtTime(Math.max(1600, lpFreq), now, FX_PARAM_TC);
        sharedRevTailFb.gain.setTargetAtTime(Math.max(0, targetFb), now, FX_PARAM_TC);
        if (!sharedRevActive) {
          sharedRevActive = true;
          setSharedRevConnected(true);
          snapParam(sharedRevSend.gain, 1.0, now, FX_SWITCH_RAMP_SEC);
        }
      } else if (sharedRevActive) {
        sharedRevActive = false;
        snapParam(sharedRevSend.gain, 0, now, FX_SWITCH_RAMP_SEC);
        snapParam(sharedRevTailFb.gain, 0, now, FX_SWITCH_RAMP_SEC);
        setSharedRevConnected(false);
      }
    }

    const anyLayerCompOn = ALL_LAYER_IDS.some((id) => Boolean(getLayerFx(p, id).comp?.enabled));
    const compOn = p.masterCompRatio > 1.12 || anyLayerCompOn;
    wireCompressor(compOn);
    if (compOn) {
      const anyCompFast = ALL_LAYER_IDS.some((id) => Boolean(getLayerFx(p, id).comp?.fast));
      compressor.attack.setTargetAtTime(
        isMobileGraph ? (anyCompFast ? 0.006 : 0.018) : anyCompFast ? 0.002 : 0.015,
        now,
        FX_PARAM_TC
      );
      compressor.threshold.setTargetAtTime(p.masterCompThreshold, now, FX_PARAM_TC);
      compressor.ratio.setTargetAtTime(Math.max(1.2, p.masterCompRatio), now, FX_PARAM_TC);
      const makeupDb = Math.min(
        1.2,
        Math.max(0, (p.masterCompRatio - 1.5) * 0.16)
      );
      compMakeup.gain.setTargetAtTime(Math.pow(10, makeupDb / 20), now, FX_PARAM_TC);
    }
    masterGain.gain.setTargetAtTime(computeMasterGainLinear(p.masterLevel), now, GAIN_SMOOTH_TC);

    const trimLinear = Math.pow(10, currentSettings.masterTrimDb / 20);
    trimGain.gain.setTargetAtTime(trimLinear, now, FX_PARAM_TC);
    stereoToMono.channelCount = currentSettings.stereoMode === 'Mono' ? 1 : 2;
    wireSafetyLimiter(currentSettings.limiterEnabled);
  };

  const setMasterLevel = (level: number) => {
    masterGain.gain.setTargetAtTime(computeMasterGainLinear(level), ctx.currentTime, GAIN_SMOOTH_TC);
  };

  const setLayerLevel = (layerId: LayerId, level: number) => {
    layerChains[layerId]?.setLevel(level);
  };

  updateFx(program, initialAudioSettings);

  return {
    layerChains,
    analyserLeft,
    analyserRight,
    masterBusInput,
    tapNode: masterOutNode,
    setMasterLevel,
    setLayerLevel,
    updateFx,
    dispose: () => {
      if (sharedRevIdleTimer !== null) {
        window.clearTimeout(sharedRevIdleTimer);
        sharedRevIdleTimer = null;
      }
      for (const id of ALL_LAYER_IDS) {
        layerChains[id].dispose();
      }
      try {
        if (sharedRevConvolver) sharedRevConvolver.buffer = null;
        sharedRevSend?.disconnect();
        sharedRevConvolver?.disconnect();
        sharedRevTailDelay?.disconnect();
        sharedRevTailLp?.disconnect();
        sharedRevTailFb?.disconnect();
        compBusIn.disconnect();
        compressor.disconnect();
        compMakeup.disconnect();
        masterGain.disconnect();
        trimGain.disconnect();
        stereoToMono.disconnect();
        masterDcBlocker.disconnect();
        safetyLimiter?.disconnect();
        masterOutNode.disconnect();
      } catch {
        // Ignore
      }
    },
  };
}

function pickMatchingZones(
  zones: SampleZoneSpec[],
  midiNote: number,
  velocity: number
): SampleZoneSpec[] {
  const exact = zones.filter(
    (z) =>
      midiNote >= z.loKey &&
      midiNote <= z.hiKey &&
      velocity >= z.loVel &&
      velocity <= z.hiVel
  );
  if (exact.length > 0) return exact.slice(0, MAX_ZONES_PER_NOTE);

  const keyOnly = zones.filter((z) => midiNote >= z.loKey && midiNote <= z.hiKey);
  if (keyOnly.length > 0) {
    // Prefer closest velocity-layer midpoint (matches Bank::findNearestVelocityZone)
    const sorted = [...keyOnly].sort(
      (a, b) =>
        Math.abs(velocity - (a.loVel + a.hiVel) * 0.5) -
        Math.abs(velocity - (b.loVel + b.hiVel) * 0.5)
    );
    return sorted.slice(0, MAX_ZONES_PER_NOTE);
  }

  // Fallback to closest rootKey zone across full keybed
  let best = zones[0];
  let bestDist = Infinity;
  for (const z of zones) {
    const d = Math.abs(z.rootKey - midiNote);
    if (d < bestDist) {
      bestDist = d;
      best = z;
    }
  }
  return best ? [best] : [];
}

export function triggerLayerVoice(
  ctx: BaseAudioContext,
  destination: AudioNode,
  layer: LayerConfig,
  midiNote: number,
  velocity: number,
  zoneGain: number,
  channel: number,
  startTime?: number,
  _modWheelAmount = 0,
  _prevLayerFreq?: number,
  sampleLibrary?: ChannelSampleLibrary,
  onDiagnostic?: (message: string) => void,
  activeVoiceCount = 0,
  isRapidGlissando = false,
  isMultiLayer = false,
  otherKeysHeld = 0
): ActiveVoice | null {
  const polyHeadroom = 1 / Math.sqrt(1 + Math.max(0, activeVoiceCount - 1) * 0.25);
  const velGain = computeVelocityGain(velocity, layer);
  // Layer channel fader gain is applied live on layerLevelGain inside buildLayerFxChain (real-time fading on active notes!)
  const effectiveGain = zoneGain * velGain * polyHeadroom;
  if (effectiveGain <= 0.0005) return null;

  const t0 = Math.max(ctx.currentTime, startTime ?? ctx.currentTime);
  const shiftedMidi = Math.max(12, Math.min(120, midiNote + layer.octave * 12));
  const freq = midiToFreq(shiftedMidi);

  // Separate ADR envelope (voiceGain) from release gate (releaseGain, starts at 1.0) so note-off never fights active ramps
  const voiceGain = ctx.createGain();
  const releaseGain = ctx.createGain();
  releaseGain.gain.value = 1.0;
  const customPreset = sampleLibrary?.getActivePreset(layer.id);
  // Mono piano sources get a keyboard-position stereo spread (stereo samples already carry their own image)
  const monoSpread =
    layer.engine === 'piano' && customPreset?.npnoBank?.index.channels === 1
      ? pianoMonoSpreadPan(shiftedMidi)
      : 0;
  const panVal = Math.max(-1, Math.min(1, layer.pan + monoSpread));
  const panner = Math.abs(panVal) > 0.01 ? ctx.createStereoPanner() : null;
  voiceGain.connect(releaseGain);
  if (panner) {
    panner.pan.value = panVal;
    releaseGain.connect(panner);
    panner.connect(destination);
  } else {
    releaseGain.connect(destination);
  }

  let releaseStartedAt = 0;
  let releaseStartVal = 1.0;
  let releasePlannedSec = 0.2;
  let releaseActive = false;
  const triggerReleaseFade = (now: number, relSec: number) => {
    let startLvl = 1.0;
    if (releaseActive) {
      const elapsed = Math.max(0, now - releaseStartedAt);
      const est = Math.pow(0.001, elapsed / Math.max(0.02, releasePlannedSec)) * releaseStartVal;
      const curVal = Number.isFinite(releaseGain.gain.value) ? releaseGain.gain.value : est;
      startLvl = Math.max(0.0001, Math.min(releaseStartVal, curVal, est));
    }
    releaseActive = true;
    releaseStartedAt = now;
    releaseStartVal = startLvl;
    releasePlannedSec = relSec;
    rampReleaseGainToZero(releaseGain.gain, now, relSec, startLvl);
  };

  const extraNodes: AudioNode[] = [];
  const cleanupVoiceNodes = () => {
    try {
      voiceGain.disconnect();
      releaseGain.disconnect();
      panner?.disconnect();
    } catch {
      // ignore
    }
    for (const n of extraNodes) {
      try {
        n.disconnect();
      } catch {
        // ignore
      }
    }
  };
  /** Inserts a per-voice low-pass between the voice envelope and the release gate (skipped when ~fully open). */
  const insertVelocityTimbre = (cutoffHz: number) => {
    if (cutoffHz >= 16500) return;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = wxClampCutoff(cutoffHz, ctx.sampleRate);
    lp.Q.value = BUTTERWORTH_Q_DB;
    voiceGain.disconnect();
    voiceGain.connect(lp);
    lp.connect(releaseGain);
    extraNodes.push(lp);
  };

  const stopCallbacks: Array<(tStop: number) => void> = [];
  const bendTargets: Array<{ param: AudioParam; baseDetune: number }> = [];
  let modWheelHandler: ((amt: number) => void) | undefined;
  let retuneVoice: ((midi: number, glideSec: number) => void) | undefined;
  let releaseExtraCb: ((atTime: number) => void) | undefined;
  let releaseSec = 0.2;

  if (customPreset && customPreset.isPlayableSample && customPreset.npnoBank && sampleLibrary) {
    const bank = customPreset.npnoBank;
    const pick = pickNpnoStrokeForNote(bank.index, shiftedMidi, velocity);
    if (pick) {
      try {
        // Off-main-thread Worker decode on ALL platforms (Windows, macOS & Android) prevents chord freezes!
        const exactCached = getCachedNpnoStroke(bank, pick.stroke.strokeIndex, ctx);
        const fallbackHit = !exactCached?.buffer
          ? findNearestCachedNpnoStroke(bank, shiftedMidi, velocity, ctx)
          : null;
        if (!exactCached?.buffer) {
          enqueuePriorityNpnoDecode(bank, pick.stroke.strokeIndex, ctx);
        }

        const chosenRegion = exactCached?.buffer ? exactCached : fallbackHit?.region ?? null;
        const chosenRootMidi = fallbackHit && !exactCached?.buffer ? fallbackHit.rootMidi : pick.rootMidi;
        const chosenFineTune =
          fallbackHit && !exactCached?.buffer ? fallbackHit.fineTuneCents : pick.fineTuneCents;

        // Velocity layers: cross-fade the two neighbouring recorded layers near a boundary instead of hard-switching
        // (only when the second layer is already decoded, so a blend never adds latency or decode load).
        const rootStrokes = bank.index.strokesByRoot.get(pick.rootMidi) ?? [];
        const blend = computeVelocityLayerBlend(rootStrokes, velocity);
        let secStroke: NpnoStrokeMeta | null = null;
        let secBuffer: AudioBuffer | null = null;
        let linP = 1;
        let linS = 0;
        if (
          exactCached?.buffer &&
          blend &&
          blend.secondary !== null &&
          rootStrokes[blend.primary]?.strokeIndex === pick.stroke.strokeIndex &&
          !isRapidGlissando
        ) {
          const cand = rootStrokes[blend.secondary];
          const candRegion = cand ? getCachedNpnoStroke(bank, cand.strokeIndex, ctx) : null;
          if (cand && candRegion?.buffer) {
            secStroke = cand;
            secBuffer = candRegion.buffer;
            const sum = blend.primaryWeight + blend.secondaryWeight;
            linP = blend.primaryWeight / sum;
            linS = blend.secondaryWeight / sum;
          } else if (cand && activeVoiceCount < 8) {
            // warm the neighbouring layer in the background so the next nearby velocity can cross-fade
            if (bank.isStreamed) enqueueNpnoPrefetch(bank, cand.strokeIndex, ctx);
            else void getOrDecodeNpnoStrokeAsync(bank, cand.strokeIndex, ctx).catch(() => undefined);
          }
        }

        // Calibrated clean headroom + equal-energy unison compensation keep forte notes/chords 100% undistorted
        const npnoMakeup = VOICE_ENGINE_HEADROOM.npno;
        const strokeGainP = Math.min(1.4, pick.stroke.gainLinear) * linP;
        const strokeGainS = secStroke ? Math.min(1.4, secStroke.gainLinear) * linS : 0;
        const unisonLvl = layer.piano?.unison ?? 0;
        const allowUnison =
          unisonLvl > 0 &&
          !isRapidGlissando &&
          (!IS_MOBILE_AUDIO || (!isMultiLayer && activeVoiceCount < 4));
        const uniComp = computeUnisonCompensation(allowUnison ? unisonLvl : 0);
        // stroke level (and its decay envelope) lives on a per-source gain; voiceGain carries attack/level only
        const peakGain = Math.max(0.0001, effectiveGain * npnoMakeup * uniComp.dryScale);
        const initRate = Math.pow(2, (shiftedMidi - chosenRootMidi) / 12);
        const hasLoop = pick.stroke.loopLenFrames > 0;
        const resTailBoost = 1 + (layer.piano?.stringResonance ?? 0.3) * 0.55;
        // Damper-style release: bass dampers fall slowly, treble dampers quickly (register-dependent)
        const npnoReleaseSec =
          IS_MOBILE_AUDIO && isRapidGlissando
            ? 0.14
            : pianoReleaseSec(shiftedMidi, Boolean(layer.piano?.softRelease), IS_MOBILE_AUDIO);

        // Hammer-hardness timbre: soft notes are darker. Sources that already hold several recorded velocity
        // layers need only a little of it (the recordings carry the timbre).
        if (layer.engine === 'piano' && (!IS_MOBILE_AUDIO || activeVoiceCount < 6)) {
          const layersInRoot = rootStrokes.length;
          const timbreAmount = layersInRoot >= 3 ? 0.3 : layersInRoot === 2 ? 0.5 : 1;
          insertVelocityTimbre(
            pianoVelocityCutoffHz(velocity / 127, shiftedMidi, layer.piano?.brightness ?? 0.7, timbreAmount)
          );
        }

        let stoppedNpno = false;
        let stoppedAtMs = 0;
        let endedNaturally = false;
        let cancelledStream = false;
        let graceVoice = false;
        let remainingSources = 0;
        let activeSrc: AudioBufferSourceNode | null = null;
        let activeUniSrc: AudioBufferSourceNode | null = null;
        let activeSecSrc: AudioBufferSourceNode | null = null;

        const makeStrokeSource = (
          buf: AudioBuffer,
          stroke: NpnoStrokeMeta,
          when: number,
          allowLoop: boolean
        ): AudioBufferSourceNode => {
          const strokeHasLoop = stroke.loopLenFrames > 0;
          ensureCleanNonLoopedTail(buf, strokeHasLoop);
          const s = ctx.createBufferSource();
          s.buffer = buf;
          s.playbackRate.setValueAtTime(initRate, when);
          s.detune.value = chosenFineTune;
          const ls = stroke.loopStartFrame / NORD_SAMPLE_RATE;
          const le = (stroke.loopStartFrame + stroke.loopLenFrames) / NORD_SAMPLE_RATE;
          if (allowLoop && strokeHasLoop && le > ls && ls < buf.duration - 0.005) {
            s.loop = true;
            s.loopStart = ls;
            s.loopEnd = Math.min(buf.duration, le);
          }
          return s;
        };

        const scheduleStrokeDecay = (
          g: GainNode,
          stroke: NpnoStrokeMeta,
          level: number,
          safeWhen: number
        ) => {
          g.gain.setValueAtTime(level, safeWhen);
          if (stroke.loopLenFrames > 0 && stroke.decayDbPerSec > 0 && level > 0.0002) {
            const loopStartSec = stroke.loopStartFrame / NORD_SAMPLE_RATE;
            const loopStartAudioSec = Math.max(0.005, loopStartSec / initRate);
            const decayStart = safeWhen + loopStartAudioSec;
            const regFactor = Math.max(0.55, Math.min(1.65, 1.35 - ((shiftedMidi - 36) / 60) * 0.7));
            const rawDecay = 42 / stroke.decayDbPerSec;
            const decayTime = Math.max(2.2 * regFactor, Math.min(28, rawDecay * regFactor * resTailBoost));
            g.gain.setValueAtTime(level, decayStart);
            g.gain.exponentialRampToValueAtTime(Math.max(0.00001, level * 0.008), decayStart + decayTime);
          }
        };

        const onSourceEnded = (nodes: AudioNode[]) => () => {
          for (const n of nodes) {
            try {
              n.disconnect();
            } catch {
              // ignore
            }
          }
          remainingSources = Math.max(0, remainingSources - 1);
          if (remainingSources === 0 && (stoppedNpno || endedNaturally || graceVoice)) {
            endedNaturally = true;
            cleanupVoiceNodes();
          }
        };

        const startNpnoFromBuffer = (buffer: AudioBuffer, when: number, shortGrace = false) => {
          if (stoppedNpno && !shortGrace) return;
          if (shortGrace) graceVoice = true;
          const safeWhen = Math.max(ctx.currentTime, when);

          voiceGain.gain.cancelScheduledValues(safeWhen);
          voiceGain.gain.setValueAtTime(0.0001, safeWhen);
          voiceGain.gain.linearRampToValueAtTime(peakGain, safeWhen + (shortGrace ? 0.008 : 0.003));

          // primary stroke -> its own gain (level + decay) -> voiceGain
          const src = makeStrokeSource(buffer, pick.stroke, safeWhen, !shortGrace);
          const primaryGain = ctx.createGain();
          primaryGain.connect(voiceGain);
          extraNodes.push(primaryGain);

          if (shortGrace) {
            primaryGain.gain.setValueAtTime(strokeGainP, safeWhen);
            const shortDur = Math.min(0.18, npnoReleaseSec);
            triggerReleaseFade(safeWhen + 0.012, shortDur);
            src.stop(safeWhen + 0.012 + shortDur + 0.025);
          } else {
            voiceGain.gain.setValueAtTime(peakGain, safeWhen + 0.004);
            scheduleStrokeDecay(primaryGain, pick.stroke, strokeGainP, safeWhen);

            // Studio Piano Unison stereo shimmer (skipped on mobile multi-layer, rapid glissando, or >=4 active voices)
            if (allowUnison) {
              const uniSrc = makeStrokeSource(buffer, pick.stroke, safeWhen, true);
              const detuneSpread = unisonLvl === 1 ? 5.5 : unisonLvl === 2 ? 9.5 : 14;
              uniSrc.detune.value = chosenFineTune + (midiNote % 2 === 0 ? detuneSpread : -detuneSpread);
              const uniGain = ctx.createGain();
              uniGain.gain.value = uniComp.wetGain / Math.max(0.0001, uniComp.dryScale);
              const uniPan = ctx.createStereoPanner();
              uniPan.pan.value = midiNote % 2 === 0 ? 0.28 : -0.28;
              uniSrc.connect(uniGain);
              uniGain.connect(uniPan);
              uniPan.connect(primaryGain);
              remainingSources++;
              uniSrc.onended = onSourceEnded([uniSrc, uniGain, uniPan]);
              uniSrc.start(safeWhen);
              activeUniSrc = uniSrc;
            }

            // Cross-faded neighbouring velocity layer
            if (secStroke && secBuffer && strokeGainS > 0.0002) {
              const secSrc = makeStrokeSource(secBuffer, secStroke, safeWhen, true);
              const secGain = ctx.createGain();
              secGain.connect(voiceGain);
              extraNodes.push(secGain);
              scheduleStrokeDecay(secGain, secStroke, strokeGainS, safeWhen);
              secSrc.connect(secGain);
              remainingSources++;
              secSrc.onended = onSourceEnded([secSrc]);
              secSrc.start(safeWhen);
              activeSecSrc = secSrc;
            }
          }

          remainingSources++;
          src.onended = onSourceEnded([src]);
          src.connect(primaryGain);
          src.start(safeWhen);
          activeSrc = src;

          // Serialized 1-at-a-time prefetch of neighboring note (skipped during chords/rapid glissandos)
          if (bank.isStreamed && !shortGrace && !isRapidGlissando && activeVoiceCount < 8) {
            const adj = pickNpnoStrokeForNote(bank.index, shiftedMidi + 1, velocity);
            if (adj && adj.stroke.strokeIndex !== pick.stroke.strokeIndex) {
              enqueueNpnoPrefetch(bank, adj.stroke.strokeIndex, ctx);
            }
          }
        };

        if (chosenRegion?.buffer) {
          startNpnoFromBuffer(chosenRegion.buffer, t0);
        } else {
          // Always decode off-main-thread on Windows, macOS & Android to avoid chord freezes
          const requestedAt = typeof performance !== 'undefined' ? performance.now() : 0;
          void getOrDecodeNpnoStrokeAsync(bank, pick.stroke.strokeIndex, ctx)
            .then((asyncReg) => {
              if (!asyncReg?.buffer) return;
              if (!stoppedNpno && !cancelledStream) {
                startNpnoFromBuffer(asyncReg.buffer, Math.max(t0, ctx.currentTime));
              } else if (
                !isRapidGlissando &&
                typeof performance !== 'undefined' &&
                performance.now() - requestedAt < 120 &&
                (stoppedAtMs === 0 || performance.now() - stoppedAtMs < 80)
              ) {
                startNpnoFromBuffer(asyncReg.buffer, ctx.currentTime, true);
              }
            })
            .catch((err) => {
              onDiagnostic?.(
                err instanceof Error ? `Erro .NPNO: ${err.message}` : `Falha ao carregar stroke.`
              );
            });
        }

        // Key-off noise: the sources carry no recorded key-off, so a short synthesized damper thump is used
        // (level follows the piano "release noise" control; skipped for mass pedal releases and stolen voices).
        const keyOffLevel =
          layer.engine === 'piano'
            ? peakGain * keyOffNoiseLevel(layer.piano?.releaseNoise ?? 0, velocity / 127)
            : 0;
        const playKeyOff = (when: number) => {
          if (keyOffLevel <= 0.0003) return;
          try {
            const src = ctx.createBufferSource();
            src.buffer = getKeyOffNoiseBuffer(ctx, keyOffBandForNote(shiftedMidi));
            const g = ctx.createGain();
            g.gain.value = keyOffLevel;
            src.connect(g);
            g.connect(panner ?? destination);
            src.onended = () => {
              try {
                src.disconnect();
                g.disconnect();
              } catch {
                // ignore
              }
            };
            src.start(Math.max(ctx.currentTime, when));
          } catch {
            // ignore
          }
        };

        return {
          note: midiNote,
          channel,
          layerId: layer.id,
          sustained: false,
          releaseSecEstimate: npnoReleaseSec,
          isStopped: () => stoppedNpno || endedNaturally,
          setPitchBend: (cents: number) => {
            if (stoppedNpno || endedNaturally) return;
            const now = ctx.currentTime;
            const rate = Math.pow(2, (shiftedMidi - chosenRootMidi + cents / 100) / 12);
            try {
              activeSrc?.playbackRate.setTargetAtTime(rate, now, 0.012);
              activeUniSrc?.playbackRate.setTargetAtTime(rate, now, 0.012);
              activeSecSrc?.playbackRate.setTargetAtTime(rate, now, 0.012);
            } catch {
              // ignore
            }
          },
          setModWheel: () => {},
          stop: (immediate = false, atTime?: number, maxReleaseSec?: number) => {
            if (stoppedNpno && !immediate) return;
            stoppedNpno = true;
            cancelledStream = true;
            if (stoppedAtMs === 0 && typeof performance !== 'undefined') {
              stoppedAtMs = performance.now();
            }
            const now = Math.max(ctx.currentTime, atTime ?? ctx.currentTime);
            const baseRel = immediate ? 0.032 : npnoReleaseSec;
            const rel = maxReleaseSec !== undefined ? Math.min(baseRel, Math.max(0.032, maxReleaseSec)) : baseRel;
            triggerReleaseFade(now, rel);
            const stopAt = now + rel + 0.025;
            try {
              activeSrc?.stop(stopAt);
              activeUniSrc?.stop(stopAt);
              activeSecSrc?.stop(stopAt);
            } catch {
              // ignore
            }
            if (!immediate && maxReleaseSec === undefined && !graceVoice && now - t0 > 0.06) {
              playKeyOff(now);
            }
          },
        };
      } catch (err) {
        onDiagnostic?.(
          err instanceof Error
            ? `Erro .NPNO: ${err.message}`
            : `Falha ao decodificar stroke de "${customPreset.name}".`
        );
      }
    }
  }

  if (customPreset && customPreset.isPlayableSample && customPreset.zones.length > 0 && sampleLibrary) {
    const zones = pickMatchingZones(customPreset.zones, shiftedMidi, velocity);
    if (zones.length > 0) {
      const z0 = zones[0];
      // Clean headroom calibrated with .NPNO piano so forte chords stay completely linear
      const peak = effectiveGain * VOICE_ENGINE_HEADROOM.sample;
      const att = Math.max(0.003, z0.attackSec);
      const dec = Math.max(0.03, z0.decaySec);
      const sust = Math.max(0.001, peak * z0.sustainLevel);

      voiceGain.gain.setValueAtTime(0.0001, t0);
      voiceGain.gain.linearRampToValueAtTime(peak, t0 + att);
      if (z0.sustainLevel < 0.99) {
        voiceGain.gain.exponentialRampToValueAtTime(sust, t0 + att + dec);
      }
      releaseSec =
        IS_MOBILE_AUDIO && isRapidGlissando
          ? Math.min(0.14, Math.max(0.04, z0.releaseSec))
          : Math.max(0.04, z0.releaseSec);

      let cancelled = false;
      let stoppedSample = false;
      let endedNaturally = false;
      let remainingSources = 0;
      const startZoneSource = (zone: SampleZoneSpec, buf: AudioBuffer) => {
        if (cancelled) return;
        try {
          const src = ctx.createBufferSource();
          src.buffer = buf;
          const semitones = shiftedMidi - zone.rootKey + zone.tuneCents / 100;
          src.playbackRate.setValueAtTime(Math.pow(2, semitones / 12), Math.max(t0, ctx.currentTime));

          configureSampleZoneLoop(src, buf, zone);

          // RMS scaling prevents stereo L+R SF2/SF3 zone pairs from dropping by -6 dB
          const gainVal = zone.gain / Math.sqrt(Math.max(1, zones.length));
          const zGain = Math.abs(gainVal - 1) > 0.01 ? ctx.createGain() : null;
          if (zGain) zGain.gain.value = gainVal;
          const zPan = Math.abs(zone.pan) > 0.01 ? ctx.createStereoPanner() : null;
          if (zPan) zPan.pan.value = zone.pan;

          let tail: AudioNode = src;
          if (zGain) {
            tail.connect(zGain);
            tail = zGain;
          }
          if (zPan) {
            tail.connect(zPan);
            tail = zPan;
          }
          tail.connect(voiceGain);

          remainingSources++;
          src.onended = () => {
            try {
              src.disconnect();
              zGain?.disconnect();
              zPan?.disconnect();
            } catch {
              // ignore
            }
            remainingSources = Math.max(0, remainingSources - 1);
            if (remainingSources === 0) {
              endedNaturally = true;
              cleanupVoiceNodes();
            }
          };

          src.start(Math.max(t0, ctx.currentTime));
          bendTargets.push({ param: src.detune, baseDetune: 0 });
          stopCallbacks.push((tStop) => {
            try {
              src.stop(tStop);
            } catch {
              // ignore
            }
          });
        } catch {
          // ignore buffer source errors
        }
      };

      zones.forEach((zone) => {
        const cached = sampleLibrary.getResolvedBuffer(zone);
        if (cached) {
          startZoneSource(zone, cached);
        } else {
          const requestedAt = typeof performance !== 'undefined' ? performance.now() : 0;
          void sampleLibrary.resolveZoneBuffer(ctx, zone).then((buf) => {
            if (!buf) {
              onDiagnostic?.(
                `Falha ao decodificar amostra de "${customPreset.name}" (${customPreset.format.toUpperCase()}).`
              );
              return;
            }
            if (!cancelled) {
              startZoneSource(zone, buf);
              return;
            }
            if (
              !isRapidGlissando &&
              zone.loopMode === 'none' &&
              typeof performance !== 'undefined' &&
              performance.now() - requestedAt < 140
            ) {
              cancelled = false;
              startZoneSource(zone, buf);
              const tNow = ctx.currentTime;
              try {
                voiceGain.gain.cancelScheduledValues(tNow);
                voiceGain.gain.setValueAtTime(0.0001, tNow);
                voiceGain.gain.linearRampToValueAtTime(peak, tNow + 0.008);
              } catch {
                // ignore
              }
              const graceRel = Math.min(0.18, releaseSec);
              triggerReleaseFade(tNow + 0.012, graceRel);
              stopCallbacks.forEach((cb) => cb(tNow + 0.012 + graceRel + 0.025));
              cancelled = true;
            }
          });
        }
      });

      return {
        note: midiNote,
        channel,
        layerId: layer.id,
        sustained: false,
        isStopped: () => stoppedSample || endedNaturally,
        setPitchBend: (cents: number) => {
          if (stoppedSample || endedNaturally) return;
          const now = ctx.currentTime;
          bendTargets.forEach((t) => {
            try {
              t.param.setTargetAtTime(t.baseDetune + cents, now, 0.012);
            } catch {
              // ignore
            }
          });
        },
        setModWheel: () => {},
        stop: (immediate = false, atTime?: number, maxReleaseSec?: number) => {
          if (stoppedSample && !immediate) return;
          stoppedSample = true;
          cancelled = true;
          const now = Math.max(ctx.currentTime, atTime ?? ctx.currentTime);
          const baseRel = immediate ? 0.032 : releaseSec;
          const rel = maxReleaseSec !== undefined ? Math.min(baseRel, Math.max(0.032, maxReleaseSec)) : baseRel;
          triggerReleaseFade(now, rel);
          const stopAt = now + rel + 0.025;
          stopCallbacks.forEach((cb) => cb(stopAt));
        },
      };
    }
  }

  if (layer.engine === 'organ' && layer.organ) {
    const org = layer.organ;
    // Harmonic table for THIS note: 3 dB/step drawbar law, model voicing, tonewheel fold-back and leakage.
    // PeriodicWaves are cached by table signature, so notes that share a table share one wave.
    const percOn = percussionMutesOneFoot(org);
    const baseOrganFreq = org.model === 'B3 Bass' ? freq * 0.25 : freq * 0.5;
    const table = computeOrganHarmonics(org, baseOrganFreq * 2, { mute1Foot: percOn });
    let waveCtxMap = ORGAN_WAVE_CACHE.get(ctx);
    if (!waveCtxMap) {
      waveCtxMap = new Map<string, PeriodicWave>();
      ORGAN_WAVE_CACHE.set(ctx, waveCtxMap);
    }
    let wave = waveCtxMap.get(table.signature);
    if (!wave) {
      const real = new Float32Array(17);
      const imag = new Float32Array(17);
      let total = 0;
      for (let h = 1; h <= 16; h++) {
        imag[h] = table.amps[h];
        total += table.amps[h];
      }
      if (total < 0.05) imag[2] = 0.2;
      // disableNormalization: the relative level between drawbars (and the overall level) is set by the table
      wave = ctx.createPeriodicWave(real, imag, { disableNormalization: true });
      if (waveCtxMap.size >= 64) {
        const oldestKey = waveCtxMap.keys().next().value;
        if (oldestKey !== undefined) waveCtxMap.delete(oldestKey);
      }
      waveCtxMap.set(table.signature, wave);
    }

    // Single cached PeriodicWave oscillator per Organ key; scanner vibrato / Leslie run on the shared layer bus.
    const osc = ctx.createOscillator();
    osc.setPeriodicWave(wave);
    osc.frequency.setValueAtTime(baseOrganFreq, t0);

    const velNorm = Math.max(0, Math.min(1, velocity / 127));
    const perc = planOrganPercussion(org, otherKeysHeld);
    const drawbarTrim = percOn ? PERCUSSION_DRAWBAR_TRIM : 1;
    const peak = effectiveGain * VOICE_ENGINE_HEADROOM.organ * drawbarTrim;
    // Short click-free attack (the audible key click is a separate band-limited transient, see below)
    voiceGain.gain.setValueAtTime(0.0001, t0);
    voiceGain.gain.linearRampToValueAtTime(peak, t0 + 0.003);

    osc.onended = () => {
      try {
        osc.disconnect();
      } catch {
        // ignore
      }
      cleanupVoiceNodes();
    };
    osc.connect(voiceGain);
    osc.start(t0);
    bendTargets.push({ param: osc.detune, baseDetune: 0 });
    stopCallbacks.push((tStop) => {
      try {
        osc.stop(tStop);
      } catch {
        // ignore
      }
    });

    // Key click: contact transient on key-down and a softer one on key-up (routed after the release fade
    // so it is not attenuated by it; it self-terminates after ~6 ms).
    const clickLevel = peak * keyClickLevel(org.keyClick ?? 0, velNorm);
    const clickTarget: AudioNode = panner ?? destination;
    const playClick = (when: number, level: number) => {
      if (level <= 0.0005) return;
      try {
        const src = ctx.createBufferSource();
        src.buffer = getKeyClickBuffer(ctx);
        const cg = ctx.createGain();
        cg.gain.value = level;
        src.connect(cg);
        cg.connect(clickTarget);
        src.onended = () => {
          try {
            src.disconnect();
            cg.disconnect();
          } catch {
            // ignore
          }
        };
        src.start(Math.max(ctx.currentTime, when));
      } catch {
        // ignore
      }
    };
    playClick(t0, clickLevel);
    releaseExtraCb = (atTime: number) => playClick(atTime, clickLevel * 0.35);

    // Percussion: single-trigger (only when no other key is held), 2nd or 3rd harmonic, FAST/SLOW, SOFT/NORMAL.
    const allowOrganPerc = perc.enabled && (!IS_MOBILE_AUDIO || (!isRapidGlissando && activeVoiceCount < 14));
    if (allowOrganPerc) {
      const percOsc = ctx.createOscillator();
      const percGain = ctx.createGain();
      percOsc.type = 'sine';
      percOsc.frequency.setValueAtTime(freq * perc.harmonicMultiplier, t0);
      const percLevel = peak * 0.55 * perc.levelRatio;
      percGain.gain.setValueAtTime(0.0001, t0);
      percGain.gain.linearRampToValueAtTime(percLevel, t0 + 0.002);
      percGain.gain.exponentialRampToValueAtTime(0.0001, t0 + perc.decaySec);
      percOsc.onended = () => {
        try {
          percOsc.disconnect();
          percGain.disconnect();
        } catch {
          // ignore
        }
      };
      percOsc.connect(percGain);
      // Route percussion through releaseGain so early key release fades smoothly with zero pop
      percGain.connect(releaseGain);
      percOsc.start(t0);
      percOsc.stop(t0 + perc.decaySec + 0.02);
    }

    releaseSec = 0.036;
  } else if (
    layer.customInstrument?.format === 'ns4p' &&
    layer.engine === 'synth' &&
    layer.synth
  ) {
    const syn = layer.synth;
    // Filter: LP12 / BP12 = one biquad section, LP24 / HP24 = two sections with 4th-order Butterworth pole Q.
    // (lowpass/highpass Q AudioParams are in dB; planSynthFilter already converts the linear resonance.)
    const filterPlan = planSynthFilter(syn.filterType, syn.resonance || 1.2);
    const filters = filterPlan.map((plan) => {
      const f = ctx.createBiquadFilter();
      f.type = plan.type;
      f.Q.value = plan.qParam;
      return f;
    });
    for (let i = 0; i < filters.length - 1; i++) filters[i].connect(filters[i + 1]);
    const filterIn = filters[0];
    filters[filters.length - 1].connect(voiceGain);
    extraNodes.push(...filters);
    const setAllFilters = (fn: (f: BiquadFilterNode) => void) => filters.forEach(fn);

    const baseCutoff = wxClampCutoff(Math.max(120, Math.min(16000, syn.cutoff || 2800)), ctx.sampleRate);
    const envPeakCut = wxClampCutoff(
      Math.min(18000, baseCutoff + (syn.envAmount ?? 0.3) * 6500 * (0.35 + (velocity / 127) * 0.65)),
      ctx.sampleRate
    );
    const att = Math.max(0.004, syn.attack ?? 0.04);
    const dec = Math.max(0.04, syn.decay ?? 0.5);
    const sustLvl = Math.max(0.02, Math.min(1, syn.sustain ?? 0.7));
    setAllFilters((f) => {
      f.frequency.setValueAtTime(Math.max(100, baseCutoff * 0.65), t0);
      f.frequency.linearRampToValueAtTime(envPeakCut, t0 + att);
      f.frequency.exponentialRampToValueAtTime(Math.max(120, baseCutoff), t0 + att + dec);
    });

    const oscSpecs: Array<{ type: OscillatorType; detune: number; ratio: number; gain: number }> =
      syn.waveform === 'FM Bell'
        ? [
            { type: 'sine', detune: 0, ratio: 1, gain: 0.72 },
            { type: 'triangle', detune: 3, ratio: 2, gain: 0.28 },
          ]
        : syn.waveform === 'Square'
          ? [
              { type: 'square', detune: -(syn.detune ?? 6) * 0.5, ratio: 1, gain: 0.42 },
              { type: 'sawtooth', detune: (syn.detune ?? 6) * 0.5, ratio: 1, gain: 0.28 },
            ]
          : syn.waveform === 'Saw'
            ? [
                { type: 'sawtooth', detune: -(syn.detune ?? 8) * 0.5, ratio: 1, gain: 0.45 },
                { type: 'triangle', detune: (syn.detune ?? 8) * 0.5, ratio: 0.5, gain: 0.25 },
              ]
            : [
                { type: 'sawtooth', detune: -(syn.detune ?? 14), ratio: 1, gain: 0.34 },
                { type: 'sawtooth', detune: 0, ratio: 1, gain: 0.36 },
                { type: 'sawtooth', detune: syn.detune ?? 14, ratio: 1, gain: 0.34 },
              ];

    const peak = effectiveGain * VOICE_ENGINE_HEADROOM.ns4pSynth;
    voiceGain.gain.setValueAtTime(0.0001, t0);
    voiceGain.gain.linearRampToValueAtTime(peak, t0 + att);
    voiceGain.gain.exponentialRampToValueAtTime(Math.max(0.0005, peak * sustLvl), t0 + att + dec);

    // Portamento (Mono / Legato): exponential pitch ramp (= linear in semitones) from the previous note.
    const glideSec = syn.voiceMode === 'Mono' || syn.voiceMode === 'Legato' ? glideTimeSec(syn.glide) : 0;
    const glideFrom = glideSec > 0 && _prevLayerFreq && _prevLayerFreq > 0 ? _prevLayerFreq : 0;

    // Modulation LFO (pitch and/or filter) and vibrato, shared by all oscillators of this voice.
    const lfoPlan = planSynthLfo(syn);
    const vibPlan = planSynthVibrato(syn.vibrato);
    let lfoPitchGain: GainNode | null = null;
    let vibGain: GainNode | null = null;
    const modSources: AudioScheduledSourceNode[] = [];
    if (lfoPlan.active) {
      let lfoSrc: AudioScheduledSourceNode;
      if (lfoPlan.shape === 'sampleHold') {
        const shBuf = getSampleHoldBuffer(ctx);
        const bs = ctx.createBufferSource();
        bs.buffer = shBuf;
        bs.loop = true;
        bs.playbackRate.value = lfoPlan.rateHz / SAMPLE_HOLD_STEPS;
        lfoSrc = bs;
      } else {
        const o = ctx.createOscillator();
        o.type = lfoPlan.shape;
        o.frequency.value = lfoPlan.rateHz;
        lfoSrc = o;
      }
      if (lfoPlan.pitchCents > 0) {
        lfoPitchGain = ctx.createGain();
        lfoPitchGain.gain.value = lfoPlan.pitchCents;
        lfoSrc.connect(lfoPitchGain);
        extraNodes.push(lfoPitchGain);
      }
      if (lfoPlan.filterCents > 0) {
        const lfoFilterGain = ctx.createGain();
        lfoFilterGain.gain.value = lfoPlan.filterCents;
        lfoSrc.connect(lfoFilterGain);
        setAllFilters((f) => lfoFilterGain.connect(f.detune));
        extraNodes.push(lfoFilterGain);
      }
      lfoSrc.start(t0);
      modSources.push(lfoSrc);
    }
    if (vibPlan.active) {
      const vib = ctx.createOscillator();
      vib.type = 'sine';
      vib.frequency.value = vibPlan.rateHz;
      vibGain = ctx.createGain();
      if (vibPlan.wheelControlled) {
        vibGain.gain.setValueAtTime(vibPlan.depthCents * Math.max(0, Math.min(1, _modWheelAmount)), t0);
      } else {
        vibGain.gain.setValueAtTime(0, t0);
        vibGain.gain.setValueAtTime(0, t0 + vibPlan.delaySec);
        vibGain.gain.linearRampToValueAtTime(vibPlan.depthCents, t0 + vibPlan.delaySec + vibPlan.fadeSec);
      }
      vib.connect(vibGain);
      vib.start(t0);
      modSources.push(vib);
      extraNodes.push(vibGain);
    }

    const synthOscs: Array<{ osc: OscillatorNode; ratio: number }> = [];
    let activeOscs = 0;
    oscSpecs.forEach((spec) => {
      const osc = ctx.createOscillator();
      osc.type = spec.type;
      if (glideFrom > 0) {
        osc.frequency.setValueAtTime(glideFrom * spec.ratio, t0);
        osc.frequency.exponentialRampToValueAtTime(freq * spec.ratio, t0 + glideSec);
      } else {
        osc.frequency.setValueAtTime(freq * spec.ratio, t0);
      }
      // tiny static per-oscillator drift (+-1.5 cents) so stacked oscillators never phase-lock like a digital copy
      const drift = (Math.random() - 0.5) * 3;
      osc.detune.setValueAtTime(spec.detune + drift, t0);
      lfoPitchGain?.connect(osc.detune);
      vibGain?.connect(osc.detune);
      const oGain = ctx.createGain();
      oGain.gain.value = spec.gain;
      osc.connect(oGain);
      oGain.connect(filterIn);
      activeOscs++;
      osc.onended = () => {
        try {
          osc.disconnect();
          oGain.disconnect();
        } catch {
          // ignore
        }
        activeOscs = Math.max(0, activeOscs - 1);
        if (activeOscs === 0) {
          for (const m of modSources) {
            try {
              m.stop();
              m.disconnect();
            } catch {
              // ignore
            }
          }
          try {
            filterIn.disconnect();
          } catch {
            // ignore
          }
          cleanupVoiceNodes();
        }
      };
      osc.start(t0);
      synthOscs.push({ osc, ratio: spec.ratio });
      bendTargets.push({ param: osc.detune, baseDetune: spec.detune + drift });
      stopCallbacks.push((tStop) => {
        try {
          osc.stop(tStop);
        } catch {
          // ignore
        }
      });
    });

    modWheelHandler = (amt: number) => {
      const now = ctx.currentTime;
      setAllFilters((f) =>
        f.frequency.setTargetAtTime(wxClampCutoff(baseCutoff + amt * 4800, ctx.sampleRate), now, 0.02)
      );
      if (vibGain && vibPlan.wheelControlled) {
        vibGain.gain.setTargetAtTime(vibPlan.depthCents * Math.max(0, Math.min(1, amt)), now, 0.03);
      }
    };
    // Legato: re-pitch the sounding voice (optionally gliding) without retriggering its envelopes
    retuneVoice = (newMidi: number, glide: number) => {
      const now = ctx.currentTime;
      const target = midiToFreq(Math.max(12, Math.min(120, newMidi + layer.octave * 12)));
      for (const { osc, ratio } of synthOscs) {
        try {
          const cur = Math.max(1, osc.frequency.value);
          osc.frequency.cancelScheduledValues(now);
          osc.frequency.setValueAtTime(cur, now);
          if (glide > 0.002) osc.frequency.exponentialRampToValueAtTime(target * ratio, now + glide);
          else osc.frequency.setValueAtTime(target * ratio, now);
        } catch {
          // ignore
        }
      }
    };
    releaseSec = Math.max(0.08, Math.min(4.0, syn.release ?? 0.55));
  } else if (
    layer.customInstrument?.format === 'ns4p' &&
    layer.engine === 'piano' &&
    layer.piano
  ) {
    const pno = layer.piano;
    const isEp = pno.model === 'Rhodes EP' || pno.model === 'Wurlitzer' || pno.model === 'Digital Piano';
    const isClav = pno.model === 'Clavinet';
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    const velBright = 0.4 + (velocity / 127) * 0.6;
    const startCut = wxClampCutoff(
      (isClav ? 5800 : isEp ? 3400 : 4600) * (0.55 + (pno.brightness ?? 0.7) * 0.75) * velBright,
      ctx.sampleRate
    );
    const tailCut = wxClampCutoff(isEp ? 950 : isClav ? 1200 : 880, ctx.sampleRate);
    lp.frequency.setValueAtTime(startCut, t0);
    lp.frequency.exponentialRampToValueAtTime(tailCut, t0 + (isClav ? 0.45 : 1.4));
    lp.Q.value = isClav ? 2.2 : 0.7;
    lp.connect(voiceGain);

    const harmonics: Array<{ type: OscillatorType; ratio: number; gain: number; decay: number }> = isEp
      ? [
          { type: 'sine', ratio: 1, gain: 0.72, decay: pno.decay ?? 2.6 },
          { type: 'triangle', ratio: 2, gain: 0.24, decay: (pno.decay ?? 2.6) * 0.6 },
          { type: 'sine', ratio: 4, gain: 0.14, decay: 0.45 },
        ]
      : isClav
        ? [
            { type: 'sawtooth', ratio: 1, gain: 0.48, decay: 0.9 },
            { type: 'square', ratio: 2, gain: 0.22, decay: 0.55 },
          ]
        : [
            { type: 'triangle', ratio: 1, gain: 0.68, decay: pno.decay ?? 3.2 },
            { type: 'sine', ratio: 2, gain: 0.26, decay: (pno.decay ?? 3.2) * 0.7 },
            { type: 'sawtooth', ratio: 3, gain: 0.08, decay: 0.65 },
          ];

    const peak = effectiveGain * VOICE_ENGINE_HEADROOM.ns4pPiano;
    const bodyDecay = Math.max(0.8, Math.min(8, pno.decay ?? 2.8));
    voiceGain.gain.setValueAtTime(0.0001, t0);
    voiceGain.gain.linearRampToValueAtTime(peak, t0 + 0.004);
    voiceGain.gain.exponentialRampToValueAtTime(Math.max(0.0005, peak * 0.08), t0 + bodyDecay);

    let activeOscs = 0;
    harmonics.forEach((h) => {
      const osc = ctx.createOscillator();
      osc.type = h.type;
      osc.frequency.setValueAtTime(freq * h.ratio, t0);
      const oGain = ctx.createGain();
      oGain.gain.setValueAtTime(h.gain, t0);
      oGain.gain.exponentialRampToValueAtTime(0.0005, t0 + Math.max(0.25, h.decay));
      osc.connect(oGain);
      oGain.connect(lp);
      activeOscs++;
      osc.onended = () => {
        try {
          osc.disconnect();
          oGain.disconnect();
        } catch {
          // ignore
        }
        activeOscs = Math.max(0, activeOscs - 1);
        if (activeOscs === 0) {
          try {
            lp.disconnect();
          } catch {
            // ignore
          }
          cleanupVoiceNodes();
        }
      };
      osc.start(t0);
      bendTargets.push({ param: osc.detune, baseDetune: 0 });
      stopCallbacks.push((tStop) => {
        try {
          osc.stop(tStop);
        } catch {
          // ignore
        }
      });
    });

    releaseSec = pno.softRelease ? 0.65 : 0.24;
  } else {
    // Somente Organ (e programas .ns4p sem sample vinculado) usam síntese nativa; demais Piano/Synth usam amostras carregadas em LOAD / Biblioteca.
    cleanupVoiceNodes();
    return null;
  }

  let stopped = false;
  return {
    note: midiNote,
    channel,
    layerId: layer.id,
    sustained: false,
    isStopped: () => stopped,
    setPitchBend: (cents: number) => {
      if (stopped) return;
      const now = ctx.currentTime;
      bendTargets.forEach((t) => {
        try {
          t.param.setTargetAtTime(t.baseDetune + cents, now, 0.012);
        } catch {
          // ignore
        }
      });
    },
    setModWheel: (amt: number) => {
      if (stopped) return;
      modWheelHandler?.(amt);
    },
    retune: retuneVoice
      ? (midi: number, glideSec: number) => {
          if (stopped) return;
          retuneVoice?.(midi, glideSec);
        }
      : undefined,
    stop: (immediate = false, atTime?: number, maxReleaseSec?: number) => {
      if (stopped && !immediate) return;
      stopped = true;
      const now = Math.max(ctx.currentTime, atTime ?? ctx.currentTime);
      const baseRel = immediate ? 0.03 : releaseSec;
      const rel = maxReleaseSec !== undefined ? Math.min(baseRel, Math.max(0.03, maxReleaseSec)) : baseRel;
      if (!immediate) {
        releaseExtraCb?.(now);
      }
      triggerReleaseFade(now, rel);
      const stopAt = now + rel + 0.025;
      stopCallbacks.forEach((cb) => cb(stopAt));
    },
  };
}

// shapeVelocity is imported from ./audioDynamics

type AudioContextWithSink = AudioContext & {
  setSinkId?: (sinkId: string) => Promise<void>;
  baseLatency?: number;
  outputLatency?: number;
};

export class StageAudioEngine {
  private ctx: AudioContextWithSink | null = null;
  private graph: EngineBusGraph | null = null;
  private speakerOutGain: GainNode | null = null;
  private startPromise: Promise<boolean> | null = null;
  private wsPcm: WebSocket | null = null;
  private pcmTapNode: ScriptProcessorNode | null = null;
  private pcmWorkletNode: AudioWorkletNode | null = null;
  private pcmTapSilenceGain: GainNode | null = null;
  private nativeAsioStreamDesired = false;
  private nativeAsioWsUrl: string | undefined;
  private nativePcmFormat: 'float32' | 'int16' = 'float32';
  private nativeStreamBufferFrames = 0;
  private nativeAsioStreamingOpen = false;
  private usbAudioActive = false;
  private workletLoadedContexts = new WeakSet<AudioContext>();
  private program: StageProgram;
  private audioSettings: AudioSettings = DEFAULT_AUDIO_SETTINGS;
  private activeVoices: ActiveVoice[] = [];
  private releasingVoices: Array<{
    voice: ActiveVoice;
    expiresAtMs: number;
    note: number;
    layerId: LayerId;
  }> = [];
  private lastNoteOnMs = 0;
  private rapidSweepCount = 0;
  private sustainPedal = false;
  private heldNotes = new Set<number>();
  private lastDamperSig = '';
  private pitchBendCents = 0;
  private modWheelValue = 0.32;
  private modWheelMorphEnabled = true;
  private atMorphEnabled = false;
  private pedMorphEnabled = false;
  private splitEnabled = true;
  private lastLayerFreq: Partial<Record<LayerId, number>> = {};
  private diagnosticHandler: ((message: string) => void) | null = null;
  private meterRightBuf = new Float32Array(256);
  public readonly sampleLibrary = new ChannelSampleLibrary();

  constructor(initialProgram: StageProgram, initialSettings: AudioSettings = DEFAULT_AUDIO_SETTINGS) {
    this.program = initialProgram;
    this.audioSettings = initialSettings;
  }

  public setDiagnosticHandler(handler: ((message: string) => void) | null) {
    this.diagnosticHandler = handler;
  }

  private emitDiagnostic(message: string) {
    this.diagnosticHandler?.(message);
  }

  public getContext(): AudioContext | null {
    return this.ctx;
  }

  public isRunning(): boolean {
    return this.ctx !== null && this.ctx.state === 'running';
  }

  public getDiagnostics(): AudioDiagnostics {
    const AudioCtx =
      typeof window !== 'undefined'
        ? (window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)
        : undefined;
    const sinkIdSupported = Boolean(
      AudioCtx && 'setSinkId' in AudioCtx.prototype
    );
    const desktopRuntime = isDesktopOrLocalRuntime();
    if (!this.ctx) {
      return {
        sinkIdSupported,
        actualSampleRate: this.audioSettings.sampleRate || 48000,
        baseLatencyMs: 0,
        outputLatencyMs: 0,
        maxChannelCount: 2,
        state: 'uninitialized',
        desktopRuntime,
        asioStreamingActive: this.nativeAsioStreamingOpen,
        usbAudioActive: this.usbAudioActive,
      };
    }
    return {
      sinkIdSupported,
      actualSampleRate: this.ctx.sampleRate,
      baseLatencyMs: Number(((this.ctx.baseLatency ?? 0) * 1000).toFixed(1)),
      outputLatencyMs: Number(((this.ctx.outputLatency ?? 0) * 1000).toFixed(1)),
      maxChannelCount: this.ctx.destination.maxChannelCount || 2,
      state: this.ctx.state,
      desktopRuntime,
      asioStreamingActive: this.nativeAsioStreamingOpen,
      usbAudioActive: this.usbAudioActive,
    };
  }

  public setUsbAudioActive(active: boolean) {
    this.usbAudioActive = active;
  }

  private setSpeakerOutputGain(value: number) {
    if (!this.ctx || !this.speakerOutGain) return;
    const now = this.ctx.currentTime;
    try {
      this.speakerOutGain.gain.cancelScheduledValues(now);
      this.speakerOutGain.gain.setTargetAtTime(value, now, 0.01);
    } catch {
      this.speakerOutGain.gain.value = value;
    }
  }

  private stopNativeAsioStream() {
    this.nativeAsioStreamingOpen = false;
    if (this.pcmWorkletNode) {
      this.pcmWorkletNode.port.onmessage = null;
      try {
        this.graph?.tapNode.disconnect(this.pcmWorkletNode);
      } catch {
        // Ignore
      }
      try {
        this.pcmWorkletNode.disconnect();
      } catch {
        // Ignore
      }
      this.pcmWorkletNode = null;
    }
    if (this.pcmTapNode) {
      this.pcmTapNode.onaudioprocess = null;
      try {
        this.graph?.tapNode.disconnect(this.pcmTapNode);
      } catch {
        // Ignore
      }
      try {
        this.pcmTapNode.disconnect();
      } catch {
        // Ignore
      }
      this.pcmTapNode = null;
    }
    if (this.pcmTapSilenceGain) {
      try {
        this.pcmTapSilenceGain.disconnect();
      } catch {
        // Ignore
      }
      this.pcmTapSilenceGain = null;
    }
    if (this.wsPcm) {
      const ws = this.wsPcm;
      this.wsPcm = null;
      ws.onopen = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        // Ignore
      }
    }
    this.setSpeakerOutputGain(1);
  }

  private async ensurePcmWorkletLoaded(ctx: AudioContext): Promise<boolean> {
    if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined' || typeof Blob === 'undefined') {
      return false;
    }
    if (this.workletLoadedContexts.has(ctx)) return true;
    const processorCode = `
class EnStagePcmTapProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.format = opts.format === 'int16' ? 'int16' : 'float32';
    this.chunkFrames = Math.max(128, Math.min(1024, opts.chunkFrames || 128));
    this.writePos = 0;
    this.f32Buf = new Float32Array(this.chunkFrames * 2);
    this.i16Buf = new Int16Array(this.chunkFrames * 2);
    this.port.onmessage = (e) => {
      if (e.data && e.data.format) {
        this.format = e.data.format === 'int16' ? 'int16' : 'float32';
      }
      if (e.data && typeof e.data.chunkFrames === 'number') {
        const next = Math.max(128, Math.min(1024, e.data.chunkFrames | 0));
        if (next !== this.chunkFrames) {
          this.chunkFrames = next;
          this.writePos = 0;
          this.f32Buf = new Float32Array(next * 2);
          this.i16Buf = new Int16Array(next * 2);
        }
      }
    };
  }
  process(inputs) {
    const inp = inputs[0];
    if (!inp || inp.length === 0) return true;
    const inL = inp[0];
    const inR = inp.length > 1 ? inp[1] : inL;
    const frames = inL.length;
    if (this.format === 'int16') {
      let wp = this.writePos;
      for (let i = 0; i < frames; i++) {
        const l = Math.max(-1, Math.min(1, inL[i]));
        const r = Math.max(-1, Math.min(1, inR[i]));
        this.i16Buf[wp++] = l < 0 ? (l * 32768) | 0 : (l * 32767) | 0;
        this.i16Buf[wp++] = r < 0 ? (r * 32768) | 0 : (r * 32767) | 0;
        if (wp >= this.i16Buf.length) {
          const copy = this.i16Buf.slice(0);
          this.port.postMessage(copy.buffer, [copy.buffer]);
          wp = 0;
        }
      }
      this.writePos = wp;
    } else {
      let wp = this.writePos;
      for (let i = 0; i < frames; i++) {
        this.f32Buf[wp++] = inL[i];
        this.f32Buf[wp++] = inR[i];
        if (wp >= this.f32Buf.length) {
          const copy = this.f32Buf.slice(0);
          this.port.postMessage(copy.buffer, [copy.buffer]);
          wp = 0;
        }
      }
      this.writePos = wp;
    }
    return true;
  }
}
registerProcessor('enstage-pcm-tap', EnStagePcmTapProcessor);
`;
    const blob = new Blob([processorCode], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    try {
      await ctx.audioWorklet.addModule(url);
      this.workletLoadedContexts.add(ctx);
      return true;
    } catch {
      return false;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  private connectNativeAsioWs() {
    if (
      !this.nativeAsioStreamDesired ||
      !this.nativeAsioWsUrl ||
      !this.ctx ||
      !this.graph ||
      typeof WebSocket === 'undefined'
    ) {
      this.stopNativeAsioStream();
      return;
    }
    if (this.wsPcm && (this.wsPcm.readyState === WebSocket.OPEN || this.wsPcm.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const fmt = this.nativePcmFormat;
    const reqChunk =
      this.nativeStreamBufferFrames > 0
        ? Math.max(128, Math.min(512, this.nativeStreamBufferFrames))
        : this.audioSettings.bufferSize > 0
          ? Math.max(128, Math.min(512, this.audioSettings.bufferSize))
          : 128;
    try {
      const ws = new WebSocket(this.nativeAsioWsUrl);
      ws.binaryType = 'arraybuffer';
      this.wsPcm = ws;

      ws.onopen = async () => {
        if (this.wsPcm !== ws || !this.ctx || !this.graph) {
          ws.close();
          return;
        }
        const ctx = this.ctx;
        const graph = this.graph;
        const silence = ctx.createGain();
        silence.gain.value = 0;

        // Prefer zero-stall AudioWorkletNode; fall back to ScriptProcessorNode(256) if unavailable
        const hasWorklet = await this.ensurePcmWorkletLoaded(ctx);
        if (this.wsPcm !== ws || !this.ctx || !this.graph) {
          try {
            silence.disconnect();
          } catch {
            // Ignore
          }
          return;
        }
        if (hasWorklet) {
          try {
            const node = new AudioWorkletNode(ctx, 'enstage-pcm-tap', {
              numberOfInputs: 1,
              numberOfOutputs: 1,
              outputChannelCount: [2],
              processorOptions: { format: fmt, chunkFrames: reqChunk },
            });
            node.port.onmessage = (ev: MessageEvent<ArrayBuffer>) => {
              if (ws.readyState !== WebSocket.OPEN || !ev.data) return;
              // Guard against socket backpressure creating latency drift
              if (ws.bufferedAmount > 16384) return;
              try {
                ws.send(ev.data);
              } catch {
                // Ignore transient socket backpressure
              }
            };
            graph.tapNode.connect(node);
            node.connect(silence);
            silence.connect(ctx.destination);
            this.pcmWorkletNode = node;
            this.pcmTapSilenceGain = silence;
            this.nativeAsioStreamingOpen = true;
            this.setSpeakerOutputGain(0);
            return;
          } catch {
            // Fall through to ScriptProcessor fallback
          }
        }

        try {
          const spSize = reqChunk <= 256 ? 256 : 512;
          const tap = ctx.createScriptProcessor(spSize, 2, 2);
          let f32Buf = new Float32Array(spSize * 2);
          let i16Buf = new Int16Array(spSize * 2);

          tap.onaudioprocess = (ev) => {
            if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 16384) return;
            const inL = ev.inputBuffer.getChannelData(0);
            const inR = ev.inputBuffer.numberOfChannels > 1 ? ev.inputBuffer.getChannelData(1) : inL;
            const frames = inL.length;
            try {
              if (fmt === 'int16') {
                if (i16Buf.length !== frames * 2) i16Buf = new Int16Array(frames * 2);
                for (let i = 0; i < frames; i++) {
                  const l = Math.max(-1, Math.min(1, inL[i]));
                  const r = Math.max(-1, Math.min(1, inR[i]));
                  i16Buf[i * 2] = l < 0 ? (l * 32768) | 0 : (l * 32767) | 0;
                  i16Buf[i * 2 + 1] = r < 0 ? (r * 32768) | 0 : (r * 32767) | 0;
                }
                ws.send(i16Buf.buffer.slice(0, frames * 4));
              } else {
                if (f32Buf.length !== frames * 2) f32Buf = new Float32Array(frames * 2);
                for (let i = 0; i < frames; i++) {
                  f32Buf[i * 2] = inL[i];
                  f32Buf[i * 2 + 1] = inR[i];
                }
                ws.send(f32Buf.buffer.slice(0, frames * 8));
              }
            } catch {
              // Ignore transient socket backpressure
            }
          };

          graph.tapNode.connect(tap);
          tap.connect(silence);
          silence.connect(ctx.destination);
          this.pcmTapNode = tap;
          this.pcmTapSilenceGain = silence;
          this.nativeAsioStreamingOpen = true;
          this.setSpeakerOutputGain(0);
        } catch {
          this.stopNativeAsioStream();
        }
      };

      const restoreSpeakers = () => {
        if (this.wsPcm === ws) {
          this.stopNativeAsioStream();
        }
      };
      ws.onclose = restoreSpeakers;
      ws.onerror = restoreSpeakers;
    } catch {
      this.stopNativeAsioStream();
    }
  }

  public configureNativeDirectStream(
    active: boolean,
    wsUrl?: string,
    format: 'float32' | 'int16' = 'float32',
    bufferFrames = 0
  ) {
    this.nativeAsioStreamDesired = active && Boolean(wsUrl);
    this.nativeAsioWsUrl = wsUrl;
    this.nativePcmFormat = format;
    this.nativeStreamBufferFrames = bufferFrames;
    if (!this.nativeAsioStreamDesired) {
      this.stopNativeAsioStream();
      return;
    }
    this.stopNativeAsioStream();
    this.nativeAsioStreamDesired = true;
    this.nativeAsioWsUrl = wsUrl;
    this.nativePcmFormat = format;
    this.nativeStreamBufferFrames = bufferFrames;
    if (this.ctx && this.graph) {
      this.connectNativeAsioWs();
    }
  }

  public configureNativeAsioStream(active: boolean, wsUrl?: string) {
    this.configureNativeDirectStream(active, wsUrl, 'float32', 0);
  }

  private async applySinkId(deviceId: string) {
    if (isAndroidSinkId(deviceId)) {
      await ensureNativeAndroidMediaRouting(parseAndroidSinkDeviceId(deviceId));
      return;
    }
    if (!this.ctx || typeof this.ctx.setSinkId !== 'function') return;
    if (isAsioSinkId(deviceId)) {
      return;
    }
    const targetSink = !deviceId || deviceId === 'default' ? '' : deviceId;
    try {
      await this.ctx.setSinkId(targetSink);
    } catch {
      if (targetSink !== '') {
        try {
          await this.ctx.setSinkId('');
        } catch {
          // Ignore fallback failure
        }
        this.emitDiagnostic('Falha ao direcionar para a saída selecionada; usando saída padrão do sistema.');
      }
    }
  }

  public async ensureStarted(): Promise<boolean> {
    if (this.ctx && this.ctx.state === 'running' && this.graph) {
      return true;
    }
    if (this.startPromise) {
      return this.startPromise;
    }

    this.startPromise = (async () => {
      const isAndroid = isAndroidRuntime();
      if (!this.ctx) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const targetSr = this.audioSettings.sampleRate || 48000;
        const explicitLatency =
          this.audioSettings.bufferSize > 0
            ? Math.max(0.0025, this.audioSettings.bufferSize / targetSr)
            : null;
        const usingUsbInterface =
          this.usbAudioActive || isAndroidSinkId(this.audioSettings.outputDeviceId);
        const computedLatency: AudioContextLatencyCategory | number =
          explicitLatency !== null
            ? explicitLatency
            : isAndroid && this.audioSettings.latencyMode === 'interactive'
              ? usingUsbInterface
                ? 0.006
                : 0.028
              : this.audioSettings.latencyMode;
        const opts: AudioContextOptions = {
          latencyHint: computedLatency,
        };
        if (this.audioSettings.sampleRate > 0) {
          opts.sampleRate = this.audioSettings.sampleRate;
        }
        try {
          this.ctx = new AudioCtx(opts) as AudioContextWithSink;
        } catch {
          this.ctx = new AudioCtx() as AudioContextWithSink;
        }
        this.speakerOutGain = this.ctx.createGain();
        this.speakerOutGain.gain.value = 1.0;
        this.speakerOutGain.connect(this.ctx.destination);
        this.graph = buildFxGraph(this.ctx, this.speakerOutGain, this.program, this.audioSettings);
      }

      // Invoke resume() synchronously BEFORE any await so Chromium transient user activation is preserved
      const resumePromise =
        this.ctx.state === 'suspended' ? this.ctx.resume().catch(() => undefined) : Promise.resolve();
      await resumePromise;

      // Run native routing / sink / prewarm asynchronously so resumed noteOn fires with zero delay!
      if (isAndroid) {
        void ensureNativeAndroidMediaRouting(parseAndroidSinkDeviceId(this.audioSettings.outputDeviceId));
      } else if (
        this.audioSettings.outputDeviceId &&
        this.audioSettings.outputDeviceId !== 'default' &&
        !isAsioSinkId(this.audioSettings.outputDeviceId)
      ) {
        void this.applySinkId(this.audioSettings.outputDeviceId);
      }

      if (this.nativeAsioStreamDesired && this.nativeAsioWsUrl) {
        this.connectNativeAsioWs();
      } else {
        this.setSpeakerOutputGain(1);
      }

      this.sampleLibrary.prewarmLoadedNpnoBanks(this.ctx);
      void this.sampleLibrary.restorePersistedNpno(this.ctx);
      return this.ctx.state === 'running';
    })().finally(() => {
      this.startPromise = null;
    });

    return this.startPromise;
  }

  public async updateAudioSettings(next: AudioSettings): Promise<void> {
    const needsRebuild =
      this.ctx !== null &&
      (next.sampleRate !== this.audioSettings.sampleRate ||
        next.latencyMode !== this.audioSettings.latencyMode ||
        (next.bufferSize ?? 0) !== (this.audioSettings.bufferSize ?? 0));
    const sinkChanged = next.outputDeviceId !== this.audioSettings.outputDeviceId;
    this.audioSettings = next;

    if (needsRebuild) {
      this.panic();
      this.stopNativeAsioStream();
      this.graph?.dispose();
      this.graph = null;
      this.speakerOutGain?.disconnect();
      this.speakerOutGain = null;
      this.startPromise = null;
      try {
        await this.ctx?.close();
      } catch {
        // Ignore close errors
      }
      this.ctx = null;
      await this.ensureStarted();
      return;
    }

    if (sinkChanged && this.ctx) {
      if (isAsioSinkId(next.outputDeviceId)) {
        await this.applySinkId('default');
      } else {
        await this.applySinkId(next.outputDeviceId);
      }
    }
    if (this.graph) {
      this.graph.updateFx(this.program, this.audioSettings);
    }
  }

  public async playTestTone(channel: 'stereo' | 'left' | 'right' = 'stereo'): Promise<void> {
    const running = await this.ensureStarted();
    if (!running || !this.ctx || !this.graph) {
      this.emitDiagnostic('Áudio bloqueado pelo navegador: clique no painel ou em Ativar Áudio.');
      return;
    }
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    const pan = this.ctx.createStereoPanner();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(440, now);
    osc.frequency.setValueAtTime(554.37, now + 0.18);
    osc.frequency.setValueAtTime(659.25, now + 0.36);
    pan.pan.value = channel === 'left' ? -1 : channel === 'right' ? 1 : 0;
    const masterScalar = Math.max(0.03, computeMasterGainLinear(this.program.masterLevel));
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.18 * masterScalar, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.65);
    osc.connect(g);
    g.connect(pan);
    pan.connect(this.graph.masterBusInput);
    osc.start(now);
    osc.stop(now + 0.68);
  }

  public updateProgram(program: StageProgram) {
    this.program = program;
    if (this.graph) {
      this.graph.updateFx(program, this.audioSettings);
      this.syncDamperState(true);
    }
  }

  public setMasterLevel(level: number) {
    this.program = { ...this.program, masterLevel: level };
    this.graph?.setMasterLevel(level);
  }

  public setLayerLevel(layerId: LayerId, level: number) {
    const existing = this.program.layers[layerId];
    if (existing) {
      this.program = {
        ...this.program,
        layers: {
          ...this.program.layers,
          [layerId]: { ...existing, level },
        },
      };
    }
    this.graph?.setLayerLevel(layerId, level);
  }

  public setPitchBend(normalized: number) {
    const safe = Number.isFinite(normalized) ? normalized : 0;
    const clamped = Math.max(-1, Math.min(1, safe));
    const deadzoned = Math.abs(clamped) < 0.02 ? 0 : clamped;
    this.pitchBendCents = this.audioSettings.disablePitchBend
      ? 0
      : deadzoned * (this.audioSettings.pitchBendRange || 2) * 100;
    this.activeVoices.forEach((v) => {
      const layerCfg = this.program.layers[v.layerId];
      const allowBend = layerCfg?.pitchStickEnabled ?? (layerCfg?.engine === 'synth');
      v.setPitchBend?.(allowBend ? this.pitchBendCents : 0);
    });
  }

  public setModWheel(normalized: number) {
    this.modWheelValue = Math.max(0, Math.min(1, normalized));
    const amt = this.modWheelMorphEnabled ? this.modWheelValue : 0;
    this.activeVoices.forEach((v) => v.setModWheel?.(amt));
  }

  public setModMorphEnabled(enabled: boolean) {
    this.modWheelMorphEnabled = enabled;
    const amt = enabled ? this.modWheelValue : 0;
    this.activeVoices.forEach((v) => v.setModWheel?.(amt));
  }

  public setAtMorphEnabled(enabled: boolean) {
    this.atMorphEnabled = enabled;
  }

  public setPedMorphEnabled(enabled: boolean) {
    this.pedMorphEnabled = enabled;
  }

  public setSplitEnabled(enabled: boolean) {
    this.splitEnabled = enabled;
  }

  private pruneReleasingVoices(nowMs: number) {
    if (this.releasingVoices.length === 0) return;
    this.releasingVoices = this.releasingVoices.filter(
      (rv) => nowMs < rv.expiresAtMs && !rv.voice.isStopped?.()
    );
  }

  /**
   * Pushes pedal + held-key state to every piano layer's sympathetic-resonance bank. Strings ring
   * sympathetically only while their damper is lifted (sustain pedal down, or the key of that pitch class held).
   */
  private syncDamperState(force = false) {
    if (!this.graph) return;
    const pcs: boolean[] = new Array(12).fill(false);
    this.heldNotes.forEach((n) => {
      pcs[((n % 12) + 12) % 12] = true;
    });
    const sig = `${this.sustainPedal ? 1 : 0}|${pcs.map((b) => (b ? 1 : 0)).join('')}`;
    if (!force && sig === this.lastDamperSig) return;
    this.lastDamperSig = sig;
    for (const id of ALL_LAYER_IDS) {
      const layer = this.program.layers[id];
      if (layer?.engine !== 'piano') continue;
      this.graph.layerChains[id]?.setPianoDamperState({
        pedalDown: this.sustainPedal && layer.sustainEnabled !== false,
        heldPitchClasses: pcs,
      });
    }
  }

  public resumeIfSuspended() {
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => undefined);
    }
  }

  public setSustain(down: boolean) {
    this.sustainPedal = down;
    this.syncDamperState();
    // Wake suspended AudioContext immediately on pedal down so the next key press sounds with zero delay
    if (down && this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => undefined);
    }
    if (this.pedMorphEnabled) {
      const amt = (this.modWheelMorphEnabled ? this.modWheelValue : 0) + (down ? 0.45 : 0);
      this.activeVoices.forEach((v) => v.setModWheel?.(Math.min(1, amt)));
    }
    if (!down) {
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      this.pruneReleasingVoices(nowMs);
      let sustainedCount = 0;
      for (const v of this.activeVoices) {
        if (v.sustained && !this.heldNotes.has(v.note)) sustainedCount++;
      }
      // Cap mass-release tails when lifting sustain on big chords so new notes start cleanly
      const massCapSec = sustainedCount > 4 ? (IS_MOBILE_AUDIO ? 0.28 : 0.42) : undefined;
      this.activeVoices = this.activeVoices.filter((v) => {
        if (v.sustained && !this.heldNotes.has(v.note)) {
          const layerCfg = this.program.layers[v.layerId];
          const baseRelMs =
            v.releaseSecEstimate !== undefined
              ? Math.round(v.releaseSecEstimate * 1000)
              : layerCfg?.piano?.softRelease
                ? IS_MOBILE_AUDIO
                  ? 520
                  : 780
                : 240;
          const actualRelMs =
            massCapSec !== undefined ? Math.min(baseRelMs, Math.round(massCapSec * 1000)) : baseRelMs;
          v.stop(false, undefined, massCapSec);
          this.releasingVoices.push({
            voice: v,
            expiresAtMs: nowMs + actualRelMs + 40,
            note: v.note,
            layerId: v.layerId,
          });
          return false;
        }
        return true;
      });
      while (this.releasingVoices.length > MAX_RELEASING_VOICES) {
        const oldest = this.releasingVoices.shift();
        oldest?.voice.stop(true);
      }
    }
  }

  public noteOn(midiNote: number, velocity = 100, midiChannel = 1) {
    if (midiNote < 0 || midiNote > 127) return;
    const curvedVel = shapeVelocity(velocity, this.audioSettings.velocityCurve);
    this.heldNotes.add(midiNote);
    if (this.ctx && this.ctx.state === 'running' && this.graph) {
      this.dispatchNoteOn(midiNote, curvedVel, midiChannel);
      return;
    }
    void this.ensureStarted().then((running) => {
      if (!running || !this.ctx || !this.graph) {
        this.emitDiagnostic('Áudio bloqueado pelo navegador: clique no painel ou em AUDIO / MIDI para ativar.');
        return;
      }
      const stillHeld = this.heldNotes.has(midiNote);
      this.dispatchNoteOn(midiNote, curvedVel, midiChannel);
      if (!stillHeld && !this.sustainPedal) {
        window.setTimeout(() => {
          if (!this.heldNotes.has(midiNote)) {
            this.noteOff(midiNote, midiChannel);
          }
        }, 160);
      }
    });
  }

  private dispatchNoteOn(midiNote: number, curvedVel: number, midiChannel: number) {
    if (!this.ctx || !this.graph) return;
    this.heldNotes.add(midiNote);
    this.syncDamperState();
    markNpnoUserPlaying();

    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const dtMs = nowMs - this.lastNoteOnMs;
    this.lastNoteOnMs = nowMs;
    if (dtMs > 0 && dtMs < 50) {
      this.rapidSweepCount = Math.min(20, this.rapidSweepCount + 1);
    } else if (dtMs >= 95) {
      this.rapidSweepCount = 0;
    }
    const isRapidGlissando = this.rapidSweepCount >= 2;

    if (this.activeVoices.length > 0) {
      this.activeVoices = this.activeVoices.filter((v) => !v.isStopped?.());
    }
    this.pruneReleasingVoices(nowMs);

    // Stop duplicate releasing voices for the exact same note to keep glissando & trills crystal-clear
    if (this.releasingVoices.length > 0) {
      this.releasingVoices = this.releasingVoices.filter((rv) => {
        if (rv.note === midiNote) {
          rv.voice.stop(true);
          return false;
        }
        return true;
      });
    }

    while (this.releasingVoices.length > MAX_RELEASING_VOICES) {
      const oldestRel = this.releasingVoices.shift();
      oldestRel?.voice.stop(true);
    }

    while (this.activeVoices.length + this.releasingVoices.length >= MAX_ACTIVE_VOICES) {
      if (this.releasingVoices.length > 0) {
        const oldestRel = this.releasingVoices.shift();
        oldestRel?.voice.stop(true);
        continue;
      }
      // Priority stealing: pedal-held voices first, then quiet/old voices in the middle of the sounding range
      // (bass line and top melody note are protected, very young voices are spared).
      const stealIdx = Math.max(
        0,
        pickVoiceToSteal(
          this.activeVoices.map((v) => ({
            note: v.note,
            sustained: v.sustained,
            velocity: v.velocity ?? 64,
            startedAtMs: v.startedAtMs ?? 0,
          })),
          midiNote,
          nowMs
        )
      );
      const [stolen] = this.activeVoices.splice(stealIdx, 1);
      stolen?.stop(true);
    }

    const totalPolyLoad = this.activeVoices.length + Math.round(this.releasingVoices.length * 0.65);

    const targetLayers = this.resolveLayersForNote(midiNote, midiChannel);
    const baseWheelAmt = this.modWheelMorphEnabled ? this.modWheelValue : 0;
    const atBoost = this.atMorphEnabled && curvedVel > 94 ? ((curvedVel - 94) / 33) * 0.45 : 0;
    const pedBoost = this.pedMorphEnabled && this.sustainPedal ? 0.35 : 0;
    const wheelAmt = Math.min(1, baseWheelAmt + atBoost + pedBoost);

    let spawnedVoices = 0;

    for (const { layer, zoneGain } of targetLayers) {
      // True legato: a note played while another key of this layer is still held re-pitches the sounding voice
      // (with portamento if Glide > 0) instead of retriggering the envelopes.
      if (layer.engine === 'synth' && layer.synth?.voiceMode === 'Legato') {
        const sounding = this.activeVoices.find(
          (v) =>
            v.layerId === layer.id &&
            v.retune !== undefined &&
            !v.sustained &&
            !v.isStopped?.() &&
            v.note !== midiNote &&
            this.heldNotes.has(v.note)
        );
        if (sounding?.retune) {
          const shifted = Math.max(12, Math.min(120, midiNote + layer.octave * 12));
          this.lastLayerFreq[layer.id] = midiToFreq(shifted);
          sounding.retune(midiNote, glideTimeSec(layer.synth.glide));
          sounding.note = midiNote;
          spawnedVoices++;
          continue;
        }
      }
      if (
        layer.engine === 'synth' &&
        (layer.synth?.voiceMode === 'Mono' || layer.synth?.voiceMode === 'Legato')
      ) {
        this.activeVoices = this.activeVoices.filter((v) => {
          if (v.layerId === layer.id) {
            v.stop(true);
            return false;
          }
          return true;
        });
      }

      const layerDest = this.graph.layerChains[layer.id].inputNode;
      const prevFreq = this.lastLayerFreq[layer.id];
      const shiftedMidi = Math.max(12, Math.min(120, midiNote + layer.octave * 12));
      this.lastLayerFreq[layer.id] = midiToFreq(shiftedMidi);

      const voice = triggerLayerVoice(
        this.ctx,
        layerDest,
        layer,
        midiNote,
        curvedVel,
        zoneGain,
        midiChannel,
        undefined,
        wheelAmt,
        prevFreq,
        this.sampleLibrary,
        (msg) => this.emitDiagnostic(msg),
        totalPolyLoad,
        isRapidGlissando,
        targetLayers.length > 1,
        Math.max(0, this.heldNotes.size - 1)
      );
      if (voice) {
        spawnedVoices++;
        voice.startedAtMs = nowMs;
        voice.velocity = curvedVel;
        const allowBend =
          !this.audioSettings.disablePitchBend &&
          (layer.pitchStickEnabled ?? (layer.engine === 'synth'));
        if (allowBend && Math.abs(this.pitchBendCents) > 0.5) {
          voice.setPitchBend?.(this.pitchBendCents);
        }
        this.activeVoices.push(voice);
      }
    }

    if (spawnedVoices === 0) {
      this.reportSilentNoteReason(midiNote, targetLayers);
    }
  }

  private reportSilentNoteReason(
    midiNote: number,
    targetLayers: Array<{ layer: LayerConfig; zoneGain: number }>
  ) {
    const enabledNonOrgan = ALL_LAYER_IDS.map((id) => this.program.layers[id]).filter(
      (l) => l.enabled && l.engine !== 'organ'
    );
    for (const layer of enabledNonOrgan) {
      const activePreset = this.sampleLibrary.getActivePreset(layer.id);
      if (activePreset && !activePreset.isPlayableSample) {
        const fmt = activePreset.format.toUpperCase();
        if (fmt === 'SFZ') {
          this.emitDiagnostic(
            `${layer.label}: .SFZ "${activePreset.name}" sem arquivos .WAV/.OGG na pasta (0 zonas).`
          );
        } else {
          this.emitDiagnostic(
            `${layer.label}: .${fmt} carrega apenas metadados (sem áudio PCM). Carregue .NPNO, .SF2, .SF3, .SFZ ou .WAV em LOAD.`
          );
        }
        return;
      }
      if (!activePreset && layer.customInstrument) {
        this.emitDiagnostic(
          `${layer.label}: selecione novamente a pasta de "${layer.customInstrument.name}" em LOAD para tocar.`
        );
        return;
      }
    }

    const anyEnabledLayer = ALL_LAYER_IDS.some((id) => this.program.layers[id].enabled);
    if (anyEnabledLayer && targetLayers.length === 0) {
      this.emitDiagnostic(
        `Nota ${midiToNoteName(midiNote)} fora da zona de split dos canais ativos.`
      );
      return;
    }

    if (this.program.masterLevel <= 0.02) {
      this.emitDiagnostic('Master Level está zerado (0%).');
      return;
    }

    this.emitDiagnostic(
      'Sem áudio nos canais ativos: carregue .NPNO/.SF2/.SF3/.SFZ/.WAV em LOAD ou ative o Organ.'
    );
  }

  public async playChannelPreview(
    layerId: LayerId,
    midiNote = 60
  ): Promise<{ ok: boolean; reason?: string }> {
    const running = await this.ensureStarted();
    if (!running || !this.ctx || !this.graph) {
      return { ok: false, reason: 'AudioContext bloqueado pelo navegador.' };
    }
    const layer = this.program.layers[layerId];
    if (!layer) return { ok: false, reason: 'Canal inválido.' };
    if (layer.level <= 0.01) {
      return { ok: false, reason: `${layer.label}: volume do canal está em 0%.` };
    }

    const activePreset = this.sampleLibrary.getActivePreset(layerId);
    if (layer.engine !== 'organ') {
      if (!activePreset) {
        if (layer.customInstrument) {
          return {
            ok: false,
            reason: `Referência salva (${layer.customInstrument.name}) — selecione a pasta novamente nesta sessão.`,
          };
        }
        return {
          ok: false,
          reason: `${layer.label} está vazio. Carregue .NPNO, .SF2, .SF3, .SFZ (+ .WAV) ou .WAV.`,
        };
      }
      if (!activePreset.isPlayableSample || activePreset.zones.length === 0) {
        const fmt = activePreset.format.toUpperCase();
        return {
          ok: false,
          reason:
            activePreset.nsmpBank && !activePreset.isPlayableSample
              ? activePreset.nsmpBank.index.codecNote
              : fmt === 'SFZ'
                ? `.SFZ sem amostras .WAV/.OGG carregadas junto na mesma pasta.`
                : `.${fmt} carrega apenas metadados (sem áudio PCM). Use .NPNO, .SF2, .SF3, .SFZ (+ .WAV) ou .WAV.`,
        };
      }

      const shiftedMidi = Math.max(12, Math.min(120, midiNote + layer.octave * 12));
      if (activePreset.npnoBank) {
        const pick = pickNpnoStrokeForNote(activePreset.npnoBank.index, shiftedMidi, 104);
        const region = pick
          ? await getOrDecodeNpnoStrokeAsync(activePreset.npnoBank, pick.stroke.strokeIndex, this.ctx)
          : null;
        if (!region?.buffer) {
          return {
            ok: false,
            reason: `Não foi possível decodificar o áudio .NPNO de "${activePreset.name}".`,
          };
        }
      } else {
        const zones = pickMatchingZones(activePreset.zones, shiftedMidi, 100);
        const buffers = await Promise.all(
          zones.map((z) => this.sampleLibrary.resolveZoneBuffer(this.ctx!, z))
        );
        if (!buffers.some(Boolean)) {
          return {
            ok: false,
            reason: activePreset.nsmpBank
              ? activePreset.nsmpBank.index.codecNote
              : `Não foi possível decodificar o áudio de "${activePreset.name}" (${activePreset.format.toUpperCase()}).`,
          };
        }
      }
    }

    const previewLayer: LayerConfig = { ...layer, enabled: true, level: Math.max(0.35, layer.level) };
    this.graph.layerChains[layerId].update(
      getLayerFx(this.program, layerId),
      this.program.bpm,
      true,
      previewLayer
    );
    const voice = triggerLayerVoice(
      this.ctx,
      this.graph.layerChains[layerId].inputNode,
      previewLayer,
      midiNote,
      104,
      1,
      1,
      this.ctx.currentTime + 0.005,
      0,
      undefined,
      this.sampleLibrary
    );
    if (!voice) {
      this.graph?.layerChains[layerId].setLevel(this.program.layers[layerId]?.level ?? layer.level);
      return { ok: false, reason: `Nenhuma voz gerada para ${layer.label}.` };
    }
    this.activeVoices.push(voice);
    window.setTimeout(() => {
      voice.stop(false);
      this.activeVoices = this.activeVoices.filter((v) => v !== voice);
      this.graph?.layerChains[layerId].setLevel(this.program.layers[layerId]?.level ?? layer.level);
    }, 520);
    return { ok: true };
  }

  public noteOff(midiNote: number, midiChannel?: number) {
    this.heldNotes.delete(midiNote);
    this.syncDamperState();
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.pruneReleasingVoices(nowMs);
    const nextVoices: ActiveVoice[] = [];
    for (const v of this.activeVoices) {
      const chMatch = midiChannel === undefined || v.channel === midiChannel;
      if (v.note === midiNote && chMatch) {
        const layerCfg = this.program.layers[v.layerId];
        const allowSustain = layerCfg?.sustainEnabled !== false;
        // Legato last-note priority: releasing the sounding note while an earlier key is still held jumps back to it
        if (layerCfg?.engine === 'synth' && layerCfg.synth?.voiceMode === 'Legato' && v.retune) {
          const held = Array.from(this.heldNotes);
          let fallback: number | undefined;
          for (let i = held.length - 1; i >= 0; i--) {
            const n = held[i];
            if (
              this.resolveLayersForNote(n, v.channel).some((t) => t.layer.id === v.layerId)
            ) {
              fallback = n;
              break;
            }
          }
          if (fallback !== undefined) {
            const shifted = Math.max(12, Math.min(120, fallback + layerCfg.octave * 12));
            this.lastLayerFreq[v.layerId] = midiToFreq(shifted);
            v.retune(fallback, glideTimeSec(layerCfg.synth.glide));
            v.note = fallback;
            nextVoices.push(v);
            continue;
          }
        }
        if (this.sustainPedal && allowSustain) {
          v.sustained = true;
          nextVoices.push(v);
        } else {
          v.stop(false);
          const estRelMs =
            v.releaseSecEstimate !== undefined
              ? Math.round(v.releaseSecEstimate * 1000) + 40
              : layerCfg?.piano?.softRelease
                ? IS_MOBILE_AUDIO
                  ? 540
                  : 800
                : 280;
          this.releasingVoices.push({
            voice: v,
            expiresAtMs: nowMs + estRelMs,
            note: v.note,
            layerId: v.layerId,
          });
        }
      } else {
        nextVoices.push(v);
      }
    }
    while (this.releasingVoices.length > MAX_RELEASING_VOICES) {
      const oldestRel = this.releasingVoices.shift();
      oldestRel?.voice.stop(true);
    }
    this.activeVoices = nextVoices;
  }

  public panic() {
    this.heldNotes.clear();
    this.sustainPedal = false;
    this.syncDamperState();
    this.pitchBendCents = 0;
    this.rapidSweepCount = 0;
    this.activeVoices.forEach((v) => v.stop(true));
    this.activeVoices = [];
    this.releasingVoices.forEach((rv) => rv.voice.stop(true));
    this.releasingVoices = [];
  }

  private resolveLayersForNote(
    midiNote: number,
    midiChannel: number
  ): Array<{ layer: LayerConfig; zoneGain: number }> {
    const res: Array<{ layer: LayerConfig; zoneGain: number }> = [];

    if (this.program.midiRouting === 'MultitimbralPerLayer' && midiChannel >= 1 && midiChannel <= 7) {
      const id = ALL_LAYER_IDS[midiChannel - 1];
      const layer = this.program.layers[id];
      if (layer && layer.enabled) {
        res.push({ layer, zoneGain: 1 });
      }
      return res;
    }

    for (const id of ALL_LAYER_IDS) {
      const layer = this.program.layers[id];
      if (!layer || !layer.enabled) continue;
      const zoneGain = this.splitEnabled
        ? computeZoneGain(
            midiNote,
            layer.zone,
            this.program.splitPoints,
            this.program.splitCrossfade
          )
        : 1;
      if (zoneGain > 0.01) {
        res.push({ layer, zoneGain });
      }
    }
    return res;
  }

  public getMeterData(waveformBuf: Float32Array): { peakL: number; peakR: number } {
    if (!this.graph) {
      waveformBuf.fill(0);
      return { peakL: 0, peakR: 0 };
    }
    this.graph.analyserLeft.getFloatTimeDomainData(waveformBuf as Float32Array<ArrayBuffer>);
    let peakL = 0;
    for (let i = 0; i < waveformBuf.length; i++) {
      const a = Math.abs(waveformBuf[i]);
      if (a > peakL) peakL = a;
    }
    const needLen = this.graph.analyserRight.fftSize;
    if (this.meterRightBuf.length !== needLen) {
      this.meterRightBuf = new Float32Array(needLen);
    }
    this.graph.analyserRight.getFloatTimeDomainData(this.meterRightBuf as Float32Array<ArrayBuffer>);
    let peakR = 0;
    for (let i = 0; i < this.meterRightBuf.length; i++) {
      const a = Math.abs(this.meterRightBuf[i]);
      if (a > peakR) peakR = a;
    }
    return { peakL: Math.min(1, peakL), peakR: Math.min(1, peakR) };
  }

  public dispose() {
    this.panic();
    this.stopNativeAsioStream();
    this.graph?.dispose();
    this.graph = null;
    try {
      this.speakerOutGain?.disconnect();
    } catch {
      // Ignore
    }
    this.speakerOutGain = null;
    this.startPromise = null;
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}

export async function renderDemoWav(program: StageProgram, durationSec = 4.2): Promise<Blob> {
  const sampleRate = 48000;
  const totalFrames = Math.floor(sampleRate * durationSec);
  const offline = new OfflineAudioContext(2, totalFrames, sampleRate);
  const graph = buildFxGraph(offline, offline.destination, program);

  const events: Array<{ time: number; dur: number; notes: number[]; vel: number }> = [
    { time: 0.08, dur: 1.0, notes: [48, 60, 64, 67, 71, 74], vel: 98 },
    { time: 1.15, dur: 0.9, notes: [41, 57, 60, 64, 69], vel: 92 },
    { time: 2.15, dur: 0.9, notes: [43, 59, 64, 67, 74], vel: 96 },
    { time: 3.1, dur: 0.95, notes: [48, 60, 64, 67, 71, 76], vel: 104 },
  ];

  for (const ev of events) {
    for (const note of ev.notes) {
      for (const id of ALL_LAYER_IDS) {
        const layer = program.layers[id];
        if (!layer || !layer.enabled) continue;
        const zoneGain = computeZoneGain(
          note,
          layer.zone,
          program.splitPoints,
          program.splitCrossfade
        );
        if (zoneGain <= 0.01) continue;
        const voice = triggerLayerVoice(
          offline,
          graph.layerChains[id].inputNode,
          layer,
          note,
          ev.vel,
          zoneGain,
          1,
          ev.time
        );
        if (voice) {
          voice.stop(false, ev.time + ev.dur);
        }
      }
    }
  }

  const rendered = await offline.startRendering();
  return encodeWav(rendered);
}

function encodeWav(buffer: AudioBuffer): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const length = buffer.length * numChannels * 2;
  const arrayBuffer = new ArrayBuffer(44 + length);
  const view = new DataView(arrayBuffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + length, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, length, true);

  const chData = [buffer.getChannelData(0), buffer.getChannelData(1)];
  let offset = 44;
  for (let i = 0; i < buffer.length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, chData[ch][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' });
}
