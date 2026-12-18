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
  NORD_SAMPLE_RATE,
  enqueueNpnoPrefetch,
  enqueuePriorityNpnoDecode,
  findNearestCachedNpnoStroke,
  getCachedNpnoStroke,
  getOrDecodeNpnoStroke,
  getOrDecodeNpnoStrokeAsync,
  markNpnoUserPlaying,
  pickNpnoStrokeForNote,
} from './nordNpnoDecoder';
import { isAsioSinkId, isDesktopOrLocalRuntime } from './asioBridge';
import {
  ensureNativeAndroidMediaRouting,
  isAndroidRuntime,
  isAndroidSinkId,
  parseAndroidSinkDeviceId,
} from './androidAudioBridge';

interface ActiveVoice {
  note: number;
  channel: number;
  layerId: LayerId;
  stop: (releaseNow?: boolean, atTime?: number) => void;
  setPitchBend?: (cents: number) => void;
  setModWheel?: (amt: number) => void;
  sustained: boolean;
  isStopped?: () => boolean;
}

const IS_MOBILE_AUDIO =
  typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const MAX_ACTIVE_VOICES = IS_MOBILE_AUDIO ? 20 : 52;
const MAX_RELEASING_VOICES = IS_MOBILE_AUDIO ? 8 : 28;
const MAX_ZONES_PER_NOTE = IS_MOBILE_AUDIO ? 2 : 3;
const FX_PARAM_TC = 0.008;
const FX_SWITCH_RAMP_SEC = 0.004;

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

function holdAndRampGainDown(param: AudioParam, now: number, relSec: number) {
  const withHold = param as AudioParam & { cancelAndHoldAtTime?: (t: number) => void };
  if (typeof withHold.cancelAndHoldAtTime === 'function') {
    try {
      withHold.cancelAndHoldAtTime(now);
    } catch {
      param.cancelScheduledValues(now);
      param.setValueAtTime(Math.max(0.0001, param.value), now);
    }
  } else {
    param.cancelScheduledValues(now);
    param.setValueAtTime(Math.max(0.0001, param.value), now);
  }
  param.exponentialRampToValueAtTime(0.0001, now + relSec);
}

const DRAWBAR_HARMONICS = [1, 3, 2, 4, 6, 8, 10, 12, 16];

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

  const samples = 1024;
  const buffer = new ArrayBuffer(samples * 4);
  const curve = new Float32Array(buffer);
  const k = (key / 100) * 28;
  if (k <= 0.01) {
    for (let i = 0; i < samples; i++) {
      curve[i] = (i * 2) / samples - 1;
    }
  } else {
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
    }
  }
  if (DRIVE_CURVE_CACHE.size > 128) {
    const oldest = DRIVE_CURVE_CACHE.keys().next().value;
    if (oldest !== undefined) DRIVE_CURVE_CACHE.delete(oldest);
  }
  DRIVE_CURVE_CACHE.set(key, curve);
  return curve;
}

let MASTER_TAPE_CURVE: Float32Array<ArrayBuffer> | null = null;

function getMasterTapeCurve(): Float32Array<ArrayBuffer> {
  if (MASTER_TAPE_CURVE) return MASTER_TAPE_CURVE;
  const samples = 2048;
  const buf = new ArrayBuffer(samples * 4);
  const curve = new Float32Array(buf);
  // 100% transparent linear up to 0.78 (-2.1 dBFS), soft ceiling at 0.94 (-0.54 dBFS)
  const knee = 0.78;
  const ceiling = 0.94;
  const head = ceiling - knee;
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    const ax = Math.abs(x);
    if (ax <= knee) {
      curve[i] = x;
    } else {
      const sign = x < 0 ? -1 : 1;
      const excess = (ax - knee) / (1 - knee);
      curve[i] = sign * (knee + head * Math.tanh(excess * 1.1));
    }
  }
  MASTER_TAPE_CURVE = curve;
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

  const baseDuration =
    type === 'Spring'
      ? 1.25
      : type === 'Booth'
        ? 0.78
        : type === 'Room'
          ? 1.18
          : type === 'Stage'
            ? 1.75
            : type === 'Hall'
              ? 2.7
              : 4.2;
  const preDelayMs =
    type === 'Booth'
      ? 6
      : type === 'Spring'
        ? 8
        : type === 'Room'
          ? 12
          : type === 'Stage'
            ? 18
            : type === 'Hall'
              ? 24
              : 32;
  const rawDuration = Math.max(0.4, baseDuration * (0.48 + size * 0.88));
  const duration = IS_MOBILE_AUDIO ? Math.min(1.25, rawDuration) : rawDuration;
  const length = Math.floor(ctx.sampleRate * duration);
  const preDelaySamples = Math.min(length - 1, Math.floor((ctx.sampleRate * preDelayMs) / 1000));
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  const toneDampOffset = tone === 'Dark' ? 0.28 : tone === 'Bright' ? -0.22 : 0;
  const effDamp = Math.max(0.05, Math.min(0.95, damp + toneDampOffset));
  const decayExp = 2.0 + effDamp * 2.4;

  // Deterministic pseudo-random helper so stereo IRs stay musical & balanced
  let seed = 0x13579bdf ^ (type.charCodeAt(0) * 997);
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    let lp1 = 0;
    let lp2 = 0;
    const lpCoeff = Math.max(0.06, 1 - effDamp * 0.78);
    // Smooth decorrelated stereo early reflections for studio width & clarity
    const tapCount = type === 'Spring' ? 5 : 9;
    for (let k = 0; k < tapCount; k++) {
      const frac = 0.008 + (k / tapCount) * (type === 'Booth' ? 0.032 : 0.055);
      const jitter = (ch === 0 ? 1 : -1) * (k % 2 === 0 ? 0.0021 : 0.0033);
      const tapPos = Math.floor(preDelaySamples + (frac + jitter) * ctx.sampleRate);
      if (tapPos > 0 && tapPos < length) {
        const tapAmp = (0.36 / Math.pow(1 + k * 0.42, 1.05)) * (k % 2 === 0 ? 1 : -0.82);
        data[tapPos] += tapAmp;
      }
    }
    // Dual-stage damped diffuse stereo tail (eliminates boxy white-noise grain)
    for (let i = preDelaySamples; i < length; i++) {
      const t = (i - preDelaySamples) / Math.max(1, length - preDelaySamples);
      const white = nextRand();
      lp1 = lp1 + lpCoeff * (white - lp1);
      lp2 = lp2 + Math.max(0.05, lpCoeff * (0.95 - t * 0.35)) * (lp1 - lp2);
      const fadeIn = Math.min(1, (i - preDelaySamples) / Math.max(1, ctx.sampleRate * 0.014));
      const env = fadeIn * Math.pow(1 - t, decayExp);
      // Slight harmonic spring ripple for Spring mode
      const springMod = type === 'Spring' ? 1 + 0.25 * Math.sin(i * 0.045 + ch * 1.4) : 1;
      data[i] += lp2 * env * 0.48 * springMod;
    }
  }

  if (ctxMap.size >= 8) {
    const oldestKey = ctxMap.keys().next().value;
    if (oldestKey !== undefined) ctxMap.delete(oldestKey);
  }
  ctxMap.set(sig, impulse);
  return impulse;
}

const ORGAN_WAVE_CACHE = new WeakMap<BaseAudioContext, Map<string, PeriodicWave>>();

interface LayerFxNodes {
  inputNode: GainNode;
  update: (fx: FxRackParams, bpm: number, layerEnabled?: boolean, layer?: LayerConfig) => void;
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

  // 0. Per-layer Piano Voicing Stage (soundboard body + presence/timbre + felt LP; bypassed on non-piano layers)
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
  pianoWarmLp.Q.value = 0.6;
  const pianoVoicingGain = ctx.createGain();
  pianoVoicingGain.gain.value = 1.0;

  // 1. Mod 1: Auto-Pan / Tremolo / RingMod / Wah / Pump (LFO created lazily only when enabled)
  const mod1Pan = ctx.createStereoPanner();
  const mod1Gain = ctx.createGain();
  const mod1Filter = ctx.createBiquadFilter();
  mod1Filter.type = 'lowpass';
  mod1Filter.frequency.value = 16000;
  mod1Filter.Q.value = 0.7;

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

  // 2. Mod 2: Chorus / Flanger / Phaser (2-stage allpass) / Vibe / Ensemble / Spin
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

  // 3. Amp Sim & 3-Band EQ (with true bypass around WaveShaper when drive is off so hot chords never hard-clip)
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
  const ampToneFilter2 = ctx.createBiquadFilter();
  ampToneFilter2.type = 'lowpass';
  ampToneFilter2.frequency.value = 18000;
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

  // 4. Tempo Ping-Pong Delay (true cross-fed L -> R -> L)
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

  // 5. Convolution Reverb (on mobile, uses shared master convolver to avoid 7x stereo FFT DSP spikes)
  const revDry = ctx.createGain();
  const revWet = ctx.createGain();
  const convolver = sharedReverbSend ? null : ctx.createConvolver();

  // Wire serial layer chain: input -> pianoVoicing -> mod1 -> mod2 -> shaper/makeup/eq -> delay -> reverb -> out
  inputNode.connect(pianoBodyLow);
  pianoBodyLow.connect(pianoPresence);
  pianoPresence.connect(pianoWarmLp);
  pianoWarmLp.connect(pianoVoicingGain);
  pianoVoicingGain.connect(mod1Filter);
  mod1Filter.connect(mod1Gain);
  mod1Gain.connect(mod1Pan);

  mod1Pan.connect(mod2Dry);
  mod1Pan.connect(mod2DelayL);
  mod1Pan.connect(mod2DelayR);
  mod2DelayL.connect(mod2FbL);
  mod2FbL.connect(mod2DelayL);
  mod2DelayR.connect(mod2FbR);
  mod2FbR.connect(mod2DelayR);
  mod2DelayL.connect(mod2Merger, 0, 0);
  mod2DelayR.connect(mod2Merger, 0, 1);
  mod2Merger.connect(mod2Wet);

  // True 2-stage allpass Phaser path
  mod1Pan.connect(mod2Ap1);
  mod2Ap1.connect(mod2Ap2);
  mod2Ap2.connect(mod2PhaserWet);

  mod2Dry.connect(shaperBypassGain);
  mod2Wet.connect(shaperBypassGain);
  mod2PhaserWet.connect(shaperBypassGain);
  shaperBypassGain.connect(ampMakeup);

  mod2Dry.connect(shaperPreAtten);
  mod2Wet.connect(shaperPreAtten);
  mod2PhaserWet.connect(shaperPreAtten);
  shaperPreAtten.connect(shaper);
  shaper.connect(shaperWetGain);
  shaperWetGain.connect(ampMakeup);

  ampMakeup.connect(ampToneFilter);
  ampToneFilter.connect(ampToneFilter2);
  ampToneFilter2.connect(eqBass);
  eqBass.connect(eqMid);
  eqMid.connect(eqTreble);

  eqTreble.connect(delayDry);
  eqTreble.connect(delaySplitter);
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

  delayDry.connect(revDry);
  delayWet.connect(revDry);
  if (sharedReverbSend) {
    delayDry.connect(revWet);
    delayWet.connect(revWet);
    revWet.connect(sharedReverbSend);
  } else if (convolver) {
    delayDry.connect(convolver);
    delayWet.connect(convolver);
    convolver.connect(revWet);
    revWet.connect(destination);
  }

  let isOutputConnected = false;
  let disconnectTimer: number | null = null;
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
  let wasRevOn: boolean | null = null;
  let convConnected = Boolean(convolver);
  let convIdleTimer: number | null = null;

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

  const update = (fx: FxRackParams, bpm: number, layerEnabled = true, layer?: LayerConfig) => {
    const masterOn = fx.masterEnabled !== false;
    const active = layerEnabled && masterOn;
    const pnoCfg = layer?.engine === 'piano' ? layer.piano : undefined;
    const pnoSig = pnoCfg
      ? `${pnoCfg.timbre}:${(pnoCfg.stringResonance ?? 0).toFixed(2)}:${pnoCfg.dynComp ?? 0}:${pnoCfg.softRelease ? 1 : 0}`
      : 'NP';

    // Track output routing purely by layerEnabled (never disconnect an active layer just because master FX is OFF)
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

    const now = ctx.currentTime;

    // 0. Piano voicing stage (balanced soundboard warmth & clarity without clipping chords)
    if (pnoCfg) {
      const resBoost = (pnoCfg.stringResonance ?? 0.3) * 0.9;
      const bodyGain = 0.9 + resBoost + (pnoCfg.timbre === 'Soft' ? 0.3 : 0);
      const presenceGain =
        pnoCfg.timbre === 'Bright' ? 2.0 : pnoCfg.timbre === 'Soft' ? -3.2 : 0.8;
      const lpFreq =
        pnoCfg.timbre === 'Soft' ? 3600 : pnoCfg.timbre === 'Bright' ? 18500 : 15500;
      const dynLift = 1 + (pnoCfg.dynComp ?? 0) * 0.04;
      pianoBodyLow.gain.setTargetAtTime(bodyGain, now, FX_PARAM_TC);
      pianoPresence.gain.setTargetAtTime(presenceGain, now, FX_PARAM_TC);
      pianoWarmLp.frequency.setTargetAtTime(lpFreq, now, FX_PARAM_TC);
      pianoVoicingGain.gain.setTargetAtTime(dynLift, now, FX_PARAM_TC);
    } else {
      pianoBodyLow.gain.setTargetAtTime(0, now, FX_PARAM_TC);
      pianoPresence.gain.setTargetAtTime(0, now, FX_PARAM_TC);
      pianoWarmLp.frequency.setTargetAtTime(18500, now, FX_PARAM_TC);
      pianoVoicingGain.gain.setTargetAtTime(1.0, now, FX_PARAM_TC);
    }

    // Mod 1 (instant 4ms switch on enable/disable)
    const mod1On = active && fx.mod1.enabled;
    const mod1Switched = mod1On !== wasMod1On;
    wasMod1On = mod1On;
    const setM1 = (p: AudioParam, v: number) =>
      mod1Switched ? snapParam(p, v, now) : p.setTargetAtTime(v, now, FX_PARAM_TC);
    const mod1RateMul = fx.mod1.variation ? 1.5 : 1.0;
    const mod1Freq = fx.mod1.type === 'RingMod' ? 18 + fx.mod1.rate * 14 : fx.mod1.rate * mod1RateMul;
    if (!mod1On) {
      setM1(mod1PanDepth.gain, 0);
      setM1(mod1TremDepth.gain, 0);
      setM1(mod1WahDepth.gain, 0);
      setM1(mod1Gain.gain, 1);
      mod1Filter.type = 'lowpass';
      setM1(mod1Filter.frequency, 16000);
      setM1(mod1Filter.Q, 0.7);
      stopMod1Lfo();
    } else if (fx.mod1.type === 'A-Pan') {
      ensureMod1Lfo().frequency.setTargetAtTime(mod1Freq, now, FX_PARAM_TC);
      setM1(mod1PanDepth.gain, fx.mod1.amount);
      setM1(mod1TremDepth.gain, 0);
      setM1(mod1WahDepth.gain, 0);
      setM1(mod1Gain.gain, 1);
      setM1(mod1Filter.frequency, 16000);
    } else if (fx.mod1.type === 'RingMod') {
      ensureMod1Lfo().frequency.setTargetAtTime(mod1Freq, now, FX_PARAM_TC);
      setM1(mod1PanDepth.gain, 0);
      setM1(mod1TremDepth.gain, fx.mod1.amount * 0.9);
      setM1(mod1WahDepth.gain, 0);
      setM1(mod1Gain.gain, Math.max(0.05, 1 - fx.mod1.amount * 0.85));
      setM1(mod1Filter.frequency, 16000);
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
      // Tremolo or Pump
      ensureMod1Lfo().frequency.setTargetAtTime(mod1Freq, now, FX_PARAM_TC);
      setM1(mod1PanDepth.gain, 0);
      setM1(mod1WahDepth.gain, 0);
      setM1(mod1Filter.frequency, 16000);
      const depth = fx.mod1.type === 'Pump' ? fx.mod1.amount * 0.65 : fx.mod1.amount * 0.45;
      setM1(mod1TremDepth.gain, depth);
      setM1(mod1Gain.gain, 1 - depth);
    }

    // Mod 2 (true Phaser allpass + Flanger feedback + lush Chorus/Ensemble/Vibe/Spin; instant 4ms switch)
    const mod2On = active && fx.mod2.enabled;
    const mod2Switched = mod2On !== wasMod2On;
    wasMod2On = mod2On;
    const setM2 = (p: AudioParam, v: number) =>
      mod2Switched ? snapParam(p, v, now) : p.setTargetAtTime(v, now, FX_PARAM_TC);
    if (!mod2On) {
      setM2(mod2Dry.gain, 1);
      setM2(mod2Wet.gain, 0);
      setM2(mod2PhaserWet.gain, 0);
      setM2(mod2FbL.gain, 0);
      setM2(mod2FbR.gain, 0);
      setM2(mod2LfoGainL.gain, 0);
      setM2(mod2LfoGainR.gain, 0);
      setM2(mod2PhaserDepth.gain, 0);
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

    // Amp & EQ (instant 4ms switch on enable/disable; true 24dB/oct cascaded LP24 / HP24)
    const ampOn = active && fx.ampEq.enabled;
    const ampSwitched = ampOn !== wasAmpOn;
    wasAmpOn = ampOn;
    const setAmp = (p: AudioParam, v: number) =>
      ampSwitched ? snapParam(p, v, now) : p.setTargetAtTime(v, now, FX_PARAM_TC);
    eqMid.frequency.setTargetAtTime(fx.ampEq.midFreq ?? 950, now, FX_PARAM_TC);
    if (ampOn) {
      const m = fx.ampEq.model;
      const isFilterModel = m === 'LP24' || m === 'HP24';
      const varBoost = fx.ampEq.variation ? 0.18 : 0;
      const driveBoost = (m === 'Small' ? 0.16 : m === 'Twin' ? 0.08 : m === 'ToRotary' ? 0.12 : 0) + varBoost;
      const totalDrive = Math.min(1, fx.ampEq.drive + driveBoost);
      const modelBass = m === 'Twin' ? 3.0 : m === 'Small' ? -1.5 : m === 'ToRotary' ? 2.0 : 0;
      const modelMid = m === 'Small' ? 3.8 : m === 'JC' ? -1.0 : m === 'ToRotary' ? 2.2 : 0;
      const modelTreb = m === 'JC' ? 3.2 : m === 'Twin' ? 2.4 : m === 'Small' ? -0.8 : m === 'ToRotary' ? -1.2 : 0;
      const driveActive = totalDrive > 0.01;
      shaper.oversample = !IS_MOBILE_AUDIO && driveActive ? '2x' : 'none';
      shaper.curve = makeDriveCurve(totalDrive);
      setAmp(shaperBypassGain.gain, driveActive ? 0 : 1);
      setAmp(shaperWetGain.gain, driveActive ? 2.1 : 0);
      setAmp(ampMakeup.gain, 1 + totalDrive * 0.2);
      if (isFilterModel) {
        const fType = m === 'HP24' ? 'highpass' : 'lowpass';
        const fFreq = fx.ampEq.midFreq ?? 950;
        const fQ = Math.max(0.7, 1.1 + Math.max(0, fx.ampEq.mid) * 0.65);
        ampToneFilter.type = fType;
        ampToneFilter2.type = fType;
        setAmp(ampToneFilter.frequency, fFreq);
        setAmp(ampToneFilter2.frequency, fFreq);
        setAmp(ampToneFilter.Q, fQ);
        setAmp(ampToneFilter2.Q, Math.max(0.7, fQ * 0.85));
        setAmp(eqMid.gain, 0);
      } else {
        const cabCutoff = m === 'Small' ? 3800 : m === 'ToRotary' ? 5200 : 18500;
        ampToneFilter.type = 'lowpass';
        ampToneFilter2.type = 'lowpass';
        setAmp(ampToneFilter.frequency, cabCutoff);
        setAmp(ampToneFilter2.frequency, 18500);
        setAmp(ampToneFilter.Q, 0.75);
        setAmp(ampToneFilter2.Q, 0.5);
        setAmp(eqMid.gain, fx.ampEq.mid + modelMid);
      }
      setAmp(eqBass.gain, fx.ampEq.bass + modelBass);
      setAmp(eqTreble.gain, fx.ampEq.treble + modelTreb);
    } else {
      shaper.oversample = 'none';
      setAmp(shaperBypassGain.gain, 1);
      setAmp(shaperWetGain.gain, 0);
      setAmp(ampMakeup.gain, 1.0);
      ampToneFilter.type = 'lowpass';
      ampToneFilter2.type = 'lowpass';
      setAmp(ampToneFilter.frequency, 18500);
      setAmp(ampToneFilter2.frequency, 18500);
      setAmp(eqBass.gain, 0);
      setAmp(eqMid.gain, 0);
      setAmp(eqTreble.gain, 0);
    }

    // Delay (true L->R->L cross-fed ping-pong; instant 4ms switch on enable/disable)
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
    delayLpL.Q.setTargetAtTime(fMode === 'BP' ? 1.8 : 0.75, now, FX_PARAM_TC);
    delayLpR.Q.setTargetAtTime(fMode === 'BP' ? 1.8 : 0.75, now, FX_PARAM_TC);

    const delayOn = active && fx.delay.enabled && fx.delay.mix > 0.001;
    const delaySwitched = delayOn !== wasDelayOn;
    wasDelayOn = delayOn;
    const setDly = (p: AudioParam, v: number) =>
      delaySwitched ? snapParam(p, v, now) : p.setTargetAtTime(v, now, FX_PARAM_TC);
    if (delayOn) {
      const safeFb = Math.min(0.84, fx.delay.feedback);
      setDly(delayFbL.gain, safeFb);
      setDly(delayFbR.gain, safeFb);
      setDly(delayDry.gain, 1);
      setDly(delayWet.gain, fx.delay.mix);
    } else {
      setDly(delayFbL.gain, 0);
      setDly(delayFbR.gain, 0);
      setDly(delayDry.gain, 1);
      setDly(delayWet.gain, 0);
    }

    // Reverb (KEEP ConvolverNode IR buffer cached when bypassed so OFF->ON is instantaneous with ZERO FFT rebuild stall!)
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
      // Mute immediately with 4ms click-free ramp; keep convolver.buffer cached & disconnect idle FFT after 220ms
      snapParam(revDry.gain, 1, now, FX_SWITCH_RAMP_SEC);
      snapParam(revWet.gain, 0, now, FX_SWITCH_RAMP_SEC);
      setConvolverConnected(false);
    }
  };

  update(initialFx, initialBpm, initialEnabled, initialLayer);

  return {
    inputNode,
    update,
    dispose: () => {
      if (disconnectTimer !== null) {
        window.clearTimeout(disconnectTimer);
        disconnectTimer = null;
      }
      if (convIdleTimer !== null) {
        window.clearTimeout(convIdleTimer);
        convIdleTimer = null;
      }
      try {
        stopMod1Lfo();
        stopMod2Lfo();
        disconnectOutput();
        if (convolver) convolver.buffer = null;
        inputNode.disconnect();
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
  updateFx: (program: StageProgram, audioSettings?: AudioSettings) => void;
  dispose: () => void;
}

function buildFxGraph(
  ctx: BaseAudioContext,
  destination: AudioNode,
  program: StageProgram,
  initialAudioSettings: AudioSettings = DEFAULT_AUDIO_SETTINGS
): EngineBusGraph {
  const compressor = ctx.createDynamicsCompressor();
  const masterGain = ctx.createGain();
  const trimGain = ctx.createGain();
  const stereoToMono = ctx.createGain();
  stereoToMono.channelCountMode = 'explicit';
  stereoToMono.channelInterpretation = 'speakers';
  const masterTapeShaper = ctx.createWaveShaper();
  masterTapeShaper.curve = getMasterTapeCurve();
  masterTapeShaper.oversample = 'none';
  const safetyLimiter = ctx.createDynamicsCompressor();
  safetyLimiter.threshold.value = -5.5;
  safetyLimiter.knee.value = 6.0;
  safetyLimiter.ratio.value = 20;
  safetyLimiter.attack.value = 0.001;
  safetyLimiter.release.value = 0.12;

  const outSplitter = ctx.createChannelSplitter(2);
  const analyserLeft = ctx.createAnalyser();
  const analyserRight = ctx.createAnalyser();
  analyserLeft.fftSize = 256;
  analyserRight.fftSize = 256;

  const masterBusInput = ctx.createGain();
  masterBusInput.gain.value = 1.0;

  const compMakeup = ctx.createGain();
  compMakeup.gain.value = 1.0;

  compressor.connect(compMakeup);
  compMakeup.connect(masterGain);
  masterBusInput.connect(trimGain);
  masterGain.connect(trimGain);
  trimGain.connect(stereoToMono);
  // Safety limiter runs BEFORE final soft-clip guard so chords compress cleanly instead of square-clipping
  stereoToMono.connect(safetyLimiter);
  safetyLimiter.connect(masterTapeShaper);
  masterTapeShaper.connect(destination);
  masterTapeShaper.connect(outSplitter);
  outSplitter.connect(analyserLeft, 0);
  outSplitter.connect(analyserRight, 1);

  const useSharedMobileReverb =
    IS_MOBILE_AUDIO && (typeof OfflineAudioContext === 'undefined' || !(ctx instanceof OfflineAudioContext));
  const sharedRevSend = useSharedMobileReverb ? ctx.createGain() : undefined;
  const sharedRevConvolver = useSharedMobileReverb ? ctx.createConvolver() : undefined;
  let sharedRevConnected = false;
  let sharedRevIdleTimer: number | null = null;
  let sharedRevActive = false;
  if (sharedRevSend && sharedRevConvolver) {
    sharedRevSend.gain.value = 0;
    sharedRevSend.connect(sharedRevConvolver);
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
          sharedRevConvolver.connect(compressor);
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
            sharedRevConvolver.disconnect(compressor);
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
      compressor,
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
    if (sharedRevConvolver && sharedRevSend) {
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
        if (!sharedRevActive) {
          sharedRevActive = true;
          setSharedRevConnected(true);
          snapParam(sharedRevSend.gain, 1.0, now, FX_SWITCH_RAMP_SEC);
        }
      } else if (sharedRevActive) {
        // Keep sharedRevConvolver.buffer cached so re-enabling Reverb is instantaneous with zero FFT stall!
        sharedRevActive = false;
        snapParam(sharedRevSend.gain, 0, now, FX_SWITCH_RAMP_SEC);
        setSharedRevConnected(false);
      }
    }
    const anyCompFast = ALL_LAYER_IDS.some((id) => Boolean(getLayerFx(p, id).comp?.fast));
    compressor.attack.setTargetAtTime(anyCompFast ? 0.002 : 0.015, now, FX_PARAM_TC);
    compressor.threshold.setTargetAtTime(p.masterCompThreshold, now, FX_PARAM_TC);
    compressor.ratio.setTargetAtTime(p.masterCompRatio, now, FX_PARAM_TC);
    const compOn = p.masterCompRatio > 1.2;
    const makeupDb = compOn
      ? Math.min(1.8, Math.max(0.2, (-p.masterCompThreshold - 4) * 0.08 + (p.masterCompRatio - 1) * 0.14))
      : 0;
    compMakeup.gain.setTargetAtTime(Math.pow(10, makeupDb / 20), now, FX_PARAM_TC);
    masterGain.gain.setTargetAtTime(p.masterLevel * 0.58, now, FX_PARAM_TC);

    const trimLinear = Math.pow(10, currentSettings.masterTrimDb / 20);
    trimGain.gain.setTargetAtTime(trimLinear, now, FX_PARAM_TC);
    stereoToMono.channelCount = currentSettings.stereoMode === 'Mono' ? 1 : 2;
    safetyLimiter.ratio.setTargetAtTime(currentSettings.limiterEnabled ? 20 : 1, now, FX_PARAM_TC);
    safetyLimiter.threshold.setTargetAtTime(currentSettings.limiterEnabled ? -5.5 : 0, now, FX_PARAM_TC);
  };

  updateFx(program, initialAudioSettings);

  return {
    layerChains,
    analyserLeft,
    analyserRight,
    masterBusInput,
    tapNode: safetyLimiter,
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
        masterGain.disconnect();
        trimGain.disconnect();
        stereoToMono.disconnect();
        safetyLimiter.disconnect();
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
  if (keyOnly.length > 0) return keyOnly.slice(0, MAX_ZONES_PER_NOTE);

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

function triggerLayerVoice(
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
  isRapidGlissando = false
): ActiveVoice | null {
  const polyHeadroom = 1 / Math.sqrt(1 + Math.max(0, activeVoiceCount - 1) * 0.22);
  const effectiveGain = layer.level * zoneGain * (0.35 + (velocity / 127) * 0.65) * polyHeadroom;
  if (effectiveGain <= 0.001) return null;

  const t0 = startTime ?? ctx.currentTime;
  const shiftedMidi = Math.max(12, Math.min(120, midiNote + layer.octave * 12));
  const freq = midiToFreq(shiftedMidi);

  const voiceGain = ctx.createGain();
  const panVal = Math.max(-1, Math.min(1, layer.pan));
  const panner = Math.abs(panVal) > 0.01 ? ctx.createStereoPanner() : null;
  if (panner) {
    panner.pan.value = panVal;
    voiceGain.connect(panner);
    panner.connect(destination);
  } else {
    voiceGain.connect(destination);
  }
  const voiceOut: AudioNode = panner ?? voiceGain;

  const stopCallbacks: Array<(tStop: number) => void> = [];
  const bendTargets: Array<{ param: AudioParam; baseDetune: number }> = [];
  let modWheelHandler: ((amt: number) => void) | undefined;
  let releaseExtraCb: ((atTime: number) => void) | undefined;
  let releaseSec = 0.2;

  const customPreset = sampleLibrary?.getActivePreset(layer.id);
  if (customPreset && customPreset.isPlayableSample && customPreset.npnoBank && sampleLibrary) {
    const bank = customPreset.npnoBank;
    const pick = pickNpnoStrokeForNote(bank.index, shiftedMidi, velocity);
    if (pick) {
      try {
        const exactCached = getCachedNpnoStroke(bank, pick.stroke.strokeIndex, ctx);
        const syncRegion = exactCached
          ? exactCached
          : IS_MOBILE_AUDIO
            ? null
            : getOrDecodeNpnoStroke(bank, pick.stroke.strokeIndex, ctx);
        const fallbackHit =
          !syncRegion?.buffer && IS_MOBILE_AUDIO
            ? findNearestCachedNpnoStroke(bank, shiftedMidi, velocity, ctx)
            : null;
        if (!syncRegion?.buffer && IS_MOBILE_AUDIO) {
          enqueuePriorityNpnoDecode(bank, pick.stroke.strokeIndex, ctx);
        }

        const chosenRegion = syncRegion?.buffer ? syncRegion : fallbackHit?.region ?? null;
        const chosenRootMidi = fallbackHit && !syncRegion?.buffer ? fallbackHit.rootMidi : pick.rootMidi;
        const chosenFineTune =
          fallbackHit && !syncRegion?.buffer ? fallbackHit.fineTuneCents : pick.fineTuneCents;

        const pno = layer.piano;
        const vNorm = Math.max(0.01, Math.min(1, velocity / 127));
        const velocityGain =
          pno?.touch === 'Light'
            ? 0.64 + Math.pow(vNorm, 0.72) * 0.38
            : pno?.touch === 'Heavy'
              ? 0.42 + Math.pow(vNorm, 1.1) * 0.62
              : 0.54 + Math.pow(vNorm, 0.85) * 0.48;
        // Calibrated studio gain + polyphony headroom prevents clipping on chords & mobile speakers
        const npnoMakeup = 0.68;
        const clampedStrokeGain = Math.min(2.2, pick.stroke.gainLinear);
        const npnoHeadroom = 1 / Math.sqrt(1 + Math.max(0, activeVoiceCount - 1) * 0.22);
        const peakGain = Math.max(
          0.0001,
          velocityGain * layer.level * zoneGain * clampedStrokeGain * npnoMakeup * npnoHeadroom
        );
        const initRate = Math.pow(2, (shiftedMidi - chosenRootMidi) / 12);
        const hasLoop = pick.stroke.loopLenFrames > 0;
        const loopStartSec = pick.stroke.loopStartFrame / NORD_SAMPLE_RATE;
        const loopEndSec =
          (pick.stroke.loopStartFrame + pick.stroke.loopLenFrames) / NORD_SAMPLE_RATE;
        const resTailBoost = 1 + (pno?.stringResonance ?? 0.3) * 0.55;
        const npnoReleaseSec =
          IS_MOBILE_AUDIO && isRapidGlissando
            ? 0.14
            : pno?.softRelease
              ? IS_MOBILE_AUDIO
                ? 0.52
                : 0.78
              : 0.24;

        let stoppedNpno = false;
        let endedNaturally = false;
        let cancelledStream = false;
        let activeSrc: AudioBufferSourceNode | null = null;
        let activeUniSrc: AudioBufferSourceNode | null = null;

        const startNpnoFromBuffer = (buffer: AudioBuffer, when: number, shortGrace = false) => {
          if (stoppedNpno && !shortGrace) return;
          const src = ctx.createBufferSource();
          src.buffer = buffer;
          src.playbackRate.setValueAtTime(initRate, when);
          src.detune.value = chosenFineTune;

          if (!shortGrace && hasLoop && loopEndSec > loopStartSec) {
            src.loop = true;
            src.loopStart = loopStartSec;
            src.loopEnd = Math.min(buffer.duration, loopEndSec);
          }

          voiceGain.gain.setValueAtTime(0.0001, when);
          voiceGain.gain.linearRampToValueAtTime(peakGain, when + 0.002);

          if (shortGrace) {
            const shortDur = Math.min(0.2, npnoReleaseSec);
            voiceGain.gain.exponentialRampToValueAtTime(0.0001, when + shortDur);
            src.stop(when + shortDur + 0.03);
          } else {
            voiceGain.gain.setValueAtTime(peakGain, when + 0.003);
            if (hasLoop && pick.stroke.decayDbPerSec > 0) {
              const loopStartAudioSec = Math.max(0.004, loopStartSec / initRate);
              const decayStart = when + loopStartAudioSec;
              const regFactor = Math.max(0.55, Math.min(1.65, 1.35 - ((shiftedMidi - 36) / 60) * 0.7));
              const rawDecay = 42 / pick.stroke.decayDbPerSec;
              const decayTime = Math.max(
                2.2 * regFactor,
                Math.min(28, rawDecay * regFactor * resTailBoost)
              );
              voiceGain.gain.setValueAtTime(peakGain, decayStart);
              voiceGain.gain.exponentialRampToValueAtTime(
                Math.max(0.00001, peakGain * 0.008),
                decayStart + decayTime
              );
            }

            // Studio Piano Unison stereo shimmer (skipped on mobile rapid glissando or >=4 active voices to prevent underruns)
            const unisonLvl = pno?.unison ?? 0;
            if (unisonLvl > 0 && !isRapidGlissando && (!IS_MOBILE_AUDIO || activeVoiceCount < 4)) {
              const uniSrc = ctx.createBufferSource();
              uniSrc.buffer = buffer;
              uniSrc.playbackRate.setValueAtTime(initRate, when);
              const detuneSpread = unisonLvl === 1 ? 5.5 : unisonLvl === 2 ? 9.5 : 14;
              uniSrc.detune.value = chosenFineTune + (midiNote % 2 === 0 ? detuneSpread : -detuneSpread);
              if (hasLoop && loopEndSec > loopStartSec) {
                uniSrc.loop = true;
                uniSrc.loopStart = loopStartSec;
                uniSrc.loopEnd = Math.min(buffer.duration, loopEndSec);
              }
              const uniGain = ctx.createGain();
              uniGain.gain.value = 0.22 + unisonLvl * 0.08;
              const uniPan = ctx.createStereoPanner();
              uniPan.pan.value = midiNote % 2 === 0 ? 0.28 : -0.28;
              uniSrc.connect(uniGain);
              uniGain.connect(uniPan);
              uniPan.connect(voiceGain);
              uniSrc.onended = () => {
                try {
                  uniSrc.disconnect();
                  uniGain.disconnect();
                  uniPan.disconnect();
                } catch {
                  // ignore
                }
              };
              uniSrc.start(when);
              activeUniSrc = uniSrc;
            }
          }

          src.onended = () => {
            endedNaturally = true;
            try {
              src.disconnect();
              voiceGain.disconnect();
              panner?.disconnect();
            } catch {
              // ignore
            }
          };
          src.connect(voiceGain);
          src.start(when);
          activeSrc = src;

          // Serialized 1-at-a-time prefetch of neighboring note (skipped during rapid glissandos)
          if (bank.isStreamed && !shortGrace && !isRapidGlissando) {
            const adj = pickNpnoStrokeForNote(bank.index, shiftedMidi + 1, velocity);
            if (adj && adj.stroke.strokeIndex !== pick.stroke.strokeIndex) {
              enqueueNpnoPrefetch(bank, adj.stroke.strokeIndex, ctx);
            }
          }
        };

        if (chosenRegion?.buffer) {
          startNpnoFromBuffer(chosenRegion.buffer, t0);
        } else if (bank.isStreamed || IS_MOBILE_AUDIO) {
          // Off-main-thread Worker decode avoids UI freezes & audio underruns during rapid glissandos
          const requestedAt = typeof performance !== 'undefined' ? performance.now() : 0;
          void getOrDecodeNpnoStrokeAsync(bank, pick.stroke.strokeIndex, ctx)
            .then((asyncReg) => {
              if (!asyncReg?.buffer) return;
              if (!stoppedNpno && !cancelledStream) {
                startNpnoFromBuffer(asyncReg.buffer, Math.max(t0, ctx.currentTime));
              } else if (
                !isRapidGlissando &&
                typeof performance !== 'undefined' &&
                performance.now() - requestedAt < 140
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

        if (chosenRegion?.buffer || bank.isStreamed || IS_MOBILE_AUDIO) {
          return {
            note: midiNote,
            channel,
            layerId: layer.id,
            sustained: false,
            isStopped: () => stoppedNpno || endedNaturally,
            setPitchBend: (cents: number) => {
              if (stoppedNpno || endedNaturally) return;
              const now = ctx.currentTime;
              const rate = Math.pow(2, (shiftedMidi - chosenRootMidi + cents / 100) / 12);
              try {
                activeSrc?.playbackRate.setTargetAtTime(rate, now, 0.012);
                activeUniSrc?.playbackRate.setTargetAtTime(rate, now, 0.012);
              } catch {
                // ignore
              }
            },
            setModWheel: () => {},
            stop: (immediate = false, atTime?: number) => {
              if (stoppedNpno && !immediate) return;
              stoppedNpno = true;
              cancelledStream = true;
              const now = atTime ?? ctx.currentTime;
              const rel = immediate ? 0.025 : npnoReleaseSec;
              try {
                if (atTime === undefined) {
                  holdAndRampGainDown(voiceGain.gain, now, rel);
                } else {
                  voiceGain.gain.cancelScheduledValues(now);
                  voiceGain.gain.setTargetAtTime(0.0001, now, Math.max(0.01, rel / 4));
                }
                activeSrc?.stop(now + rel + 0.03);
                activeUniSrc?.stop(now + rel + 0.03);
              } catch {
                // ignore
              }
            },
          };
        }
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
      const peak = effectiveGain * 0.44;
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
      let remainingSources = 0;
      const startZoneSource = (zone: SampleZoneSpec, buf: AudioBuffer) => {
        if (cancelled) return;
        try {
          const src = ctx.createBufferSource();
          src.buffer = buf;
          const semitones = shiftedMidi - zone.rootKey + zone.tuneCents / 100;
          src.playbackRate.setValueAtTime(Math.pow(2, semitones / 12), Math.max(t0, ctx.currentTime));

          if (zone.loopMode === 'continuous' || zone.loopMode === 'sustain') {
            if (
              zone.loopStartSec !== undefined &&
              zone.loopEndSec !== undefined &&
              zone.loopEndSec > zone.loopStartSec &&
              zone.loopEndSec <= buf.duration
            ) {
              src.loop = true;
              src.loopStart = zone.loopStartSec;
              src.loopEnd = zone.loopEndSec;
            } else if (zone.loopMode === 'continuous' && buf.duration > 0.05) {
              src.loop = true;
              src.loopStart = 0;
              src.loopEnd = buf.duration;
            }
          }

          const gainVal = zone.gain / zones.length;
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
            if (remainingSources === 0 && (stoppedSample || cancelled)) {
              try {
                voiceGain.disconnect();
                panner?.disconnect();
              } catch {
                // ignore
              }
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
              performance.now() - requestedAt < 180
            ) {
              cancelled = false;
              startZoneSource(zone, buf);
              const tNow = ctx.currentTime;
              try {
                voiceGain.gain.cancelScheduledValues(tNow);
                voiceGain.gain.setValueAtTime(0.0001, tNow);
                voiceGain.gain.linearRampToValueAtTime(peak, tNow + 0.004);
                voiceGain.gain.exponentialRampToValueAtTime(0.0001, tNow + Math.min(0.22, releaseSec));
              } catch {
                // ignore
              }
              stopCallbacks.forEach((cb) => cb(tNow + Math.min(0.25, releaseSec + 0.03)));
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
        isStopped: () => stoppedSample,
        setPitchBend: (cents: number) => {
          if (stoppedSample) return;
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
        stop: (immediate = false, atTime?: number) => {
          if (stoppedSample) return;
          stoppedSample = true;
          cancelled = true;
          const now = atTime ?? ctx.currentTime;
          const rel = immediate ? 0.045 : releaseSec;
          try {
            if (atTime === undefined) {
              holdAndRampGainDown(voiceGain.gain, now, rel);
            } else {
              voiceGain.gain.cancelScheduledValues(now);
              voiceGain.gain.setTargetAtTime(0.0001, now, Math.max(0.01, rel / 4));
            }
          } catch {
            // ignore
          }
          const stopAt = now + rel + 0.04;
          stopCallbacks.forEach((cb) => cb(stopAt));
        },
      };
    }
  }

  if (layer.engine === 'organ' && layer.organ) {
    const org = layer.organ;
    const waveKey = `${org.model}:${org.drawbars.join(',')}`;
    let waveCtxMap = ORGAN_WAVE_CACHE.get(ctx);
    if (!waveCtxMap) {
      waveCtxMap = new Map<string, PeriodicWave>();
      ORGAN_WAVE_CACHE.set(ctx, waveCtxMap);
    }
    let wave = waveCtxMap.get(waveKey);
    if (!wave) {
      const real = new Float32Array(17);
      const imag = new Float32Array(17);
      let totalWeight = 0;
      org.drawbars.forEach((level, idx) => {
        const h = DRAWBAR_HARMONICS[idx];
        const amp = level / 8;
        const modelWeight =
          org.model === 'Vox' && idx >= 4
            ? 1.25
            : org.model === 'Farfisa' && idx >= 3
              ? 1.35
              : (org.model === 'Pipe' || org.model === 'Pipe 1' || org.model === 'Pipe 2') && idx === 0
                ? 1.3
                : org.model === 'B3 Bass' && idx <= 2
                  ? 1.4
                  : 1;
        imag[h] += amp * modelWeight;
        totalWeight += amp;
      });
      if (totalWeight < 0.05) imag[2] = 0.2;
      wave = ctx.createPeriodicWave(real, imag, { disableNormalization: false });
      if (waveCtxMap.size >= 32) {
        const oldestKey = waveCtxMap.keys().next().value;
        if (oldestKey !== undefined) waveCtxMap.delete(oldestKey);
      }
      waveCtxMap.set(waveKey, wave);
    }

    const baseOrganFreq = org.model === 'B3 Bass' ? freq * 0.25 : freq * 0.5;
    const osc = ctx.createOscillator();
    osc.setPeriodicWave(wave);
    osc.frequency.setValueAtTime(baseOrganFreq, t0);

    const extraOrganNodes: AudioNode[] = [];
    const rotaryActive = org.rotaryEnabled !== false && org.rotarySpeed !== 'Stop';
    if (rotaryActive) {
      const rotLfo = ctx.createOscillator();
      const rotDepth = ctx.createGain();
      rotLfo.frequency.value = org.rotarySpeed === 'Fast' ? 6.4 : 0.85;
      rotDepth.gain.value = org.rotarySpeed === 'Fast' ? freq * 0.0055 : freq * 0.0022;
      rotLfo.connect(rotDepth);
      rotDepth.connect(osc.frequency);
      rotLfo.start(t0);
      extraOrganNodes.push(rotLfo, rotDepth);
      stopCallbacks.push((tStop) => {
        try {
          rotLfo.stop(tStop);
        } catch {
          // ignore
        }
      });
    }

    if (org.vibratoOn) {
      const mode = org.vibratoMode ?? 'C3';
      const depthIdx = mode.includes('3') ? 1.0 : mode.includes('2') ? 0.65 : 0.38;
      const isChorus = mode.startsWith('C');
      const vibLfo = ctx.createOscillator();
      const vibDepth = ctx.createGain();
      vibLfo.type = 'sine';
      vibLfo.frequency.value = 6.9;
      vibDepth.gain.value = freq * 0.0038 * depthIdx;
      vibLfo.connect(vibDepth);
      vibDepth.connect(osc.frequency);
      vibLfo.start(t0);
      extraOrganNodes.push(vibLfo, vibDepth);
      stopCallbacks.push((tStop) => {
        try {
          vibLfo.stop(tStop);
        } catch {
          // ignore
        }
      });

      if (isChorus) {
        const dryOsc = ctx.createOscillator();
        const dryGain = ctx.createGain();
        dryOsc.setPeriodicWave(wave);
        dryOsc.frequency.setValueAtTime(baseOrganFreq, t0);
        dryGain.gain.value = 0.55;
        dryOsc.connect(dryGain);
        dryGain.connect(voiceGain);
        dryOsc.start(t0);
        extraOrganNodes.push(dryOsc, dryGain);
        bendTargets.push({ param: dryOsc.detune, baseDetune: 0 });
        stopCallbacks.push((tStop) => {
          try {
            dryOsc.stop(tStop);
          } catch {
            // ignore
          }
        });
      }
    }

    const peak = effectiveGain * 0.24;
    voiceGain.gain.setValueAtTime(0.0001, t0);
    voiceGain.gain.linearRampToValueAtTime(peak * (1 + org.keyClick * 0.4), t0 + 0.004);
    voiceGain.gain.exponentialRampToValueAtTime(peak, t0 + 0.025);

    osc.onended = () => {
      try {
        osc.disconnect();
        for (const n of extraOrganNodes) {
          n.disconnect();
        }
        voiceGain.disconnect();
        panner?.disconnect();
      } catch {
        // ignore
      }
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

    if (org.percussion !== 'Off') {
      const percOsc = ctx.createOscillator();
      const percGain = ctx.createGain();
      percOsc.type = 'sine';
      percOsc.frequency.setValueAtTime(freq * (org.percussion === '2nd' ? 2 : 3), t0);
      const percDecay = org.percFast ? 0.14 : 0.38;
      const percLevel = peak * (org.percSoft ? 0.22 : 0.48);
      percGain.gain.setValueAtTime(percLevel, t0);
      percGain.gain.exponentialRampToValueAtTime(0.0001, t0 + percDecay);
      percOsc.onended = () => {
        try {
          percOsc.disconnect();
          percGain.disconnect();
        } catch {
          // ignore
        }
      };
      percOsc.connect(percGain);
      percGain.connect(voiceOut);
      percOsc.start(t0);
      percOsc.stop(t0 + percDecay + 0.02);
    }

    releaseSec = 0.04;
  } else {
    // Somente Organ usa síntese nativa; Piano e Synth tocam exclusivamente via timbres carregados em LOAD (.sf2, .sf3, .sfz, áudio).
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
    stop: (immediate = false, atTime?: number) => {
      if (stopped) return;
      stopped = true;
      const now = atTime ?? ctx.currentTime;
      const rel = immediate ? 0.02 : releaseSec;
      if (!immediate) {
        releaseExtraCb?.(now);
      }
      try {
        voiceGain.gain.cancelScheduledValues(now);
        if (atTime === undefined) {
          voiceGain.gain.setValueAtTime(Math.max(0.0001, voiceGain.gain.value), now);
          voiceGain.gain.exponentialRampToValueAtTime(0.0001, now + rel);
        } else {
          voiceGain.gain.setTargetAtTime(0.0001, now, Math.max(0.01, rel / 4));
        }
      } catch {
        // ignore
      }
      const stopAt = now + rel + 0.03;
      stopCallbacks.forEach((cb) => cb(stopAt));
    },
  };
}

function shapeVelocity(vel: number, curve: VelocityCurve): number {
  const norm = Math.max(0.01, Math.min(1, vel / 127));
  if (curve === 'Fixed') return 100;
  if (curve === 'Soft') return Math.round(Math.pow(norm, 0.65) * 127);
  if (curve === 'Hard') return Math.round(Math.pow(norm, 1.45) * 127);
  return vel;
}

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
  private pcmTapSilenceGain: GainNode | null = null;
  private nativeAsioStreamDesired = false;
  private nativeAsioWsUrl: string | undefined;
  private nativeAsioStreamingOpen = false;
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
    };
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
    try {
      const ws = new WebSocket(this.nativeAsioWsUrl);
      ws.binaryType = 'arraybuffer';
      this.wsPcm = ws;

      ws.onopen = () => {
        if (this.wsPcm !== ws || !this.ctx || !this.graph) {
          ws.close();
          return;
        }
        try {
          const tap = this.ctx.createScriptProcessor(512, 2, 2);
          const silence = this.ctx.createGain();
          silence.gain.value = 0;
          let interleaveBuf = new Float32Array(512 * 2);

          tap.onaudioprocess = (ev) => {
            if (ws.readyState !== WebSocket.OPEN) return;
            const inL = ev.inputBuffer.getChannelData(0);
            const inR = ev.inputBuffer.numberOfChannels > 1 ? ev.inputBuffer.getChannelData(1) : inL;
            const frames = inL.length;
            if (interleaveBuf.length !== frames * 2) {
              interleaveBuf = new Float32Array(frames * 2);
            }
            for (let i = 0; i < frames; i++) {
              interleaveBuf[i * 2] = inL[i];
              interleaveBuf[i * 2 + 1] = inR[i];
            }
            try {
              ws.send(interleaveBuf.buffer.slice(0, frames * 2 * 4));
            } catch {
              // Ignore transient socket backpressure
            }
          };

          this.graph.tapNode.connect(tap);
          tap.connect(silence);
          silence.connect(this.ctx.destination);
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

  public configureNativeAsioStream(active: boolean, wsUrl?: string) {
    this.nativeAsioStreamDesired = active && Boolean(wsUrl);
    this.nativeAsioWsUrl = wsUrl;
    if (!this.nativeAsioStreamDesired) {
      this.stopNativeAsioStream();
      return;
    }
    this.stopNativeAsioStream();
    this.nativeAsioStreamDesired = true;
    this.nativeAsioWsUrl = wsUrl;
    if (this.ctx && this.graph) {
      this.connectNativeAsioWs();
    }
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
        const opts: AudioContextOptions = {
          latencyHint:
            isAndroid && this.audioSettings.latencyMode === 'interactive'
              ? 0.024
              : this.audioSettings.latencyMode,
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

      if (isAndroid) {
        await ensureNativeAndroidMediaRouting(parseAndroidSinkDeviceId(this.audioSettings.outputDeviceId));
      } else if (
        this.audioSettings.outputDeviceId &&
        this.audioSettings.outputDeviceId !== 'default' &&
        !isAsioSinkId(this.audioSettings.outputDeviceId)
      ) {
        await this.applySinkId(this.audioSettings.outputDeviceId);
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
        next.latencyMode !== this.audioSettings.latencyMode);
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
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.24, now + 0.02);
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
    }
  }

  public setPitchBend(normalized: number) {
    const clamped = Math.max(-1, Math.min(1, normalized));
    this.pitchBendCents = clamped * (this.audioSettings.pitchBendRange || 2) * 100;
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

  public setSustain(down: boolean) {
    this.sustainPedal = down;
    if (this.pedMorphEnabled) {
      const amt = (this.modWheelMorphEnabled ? this.modWheelValue : 0) + (down ? 0.45 : 0);
      this.activeVoices.forEach((v) => v.setModWheel?.(Math.min(1, amt)));
    }
    if (!down) {
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      this.pruneReleasingVoices(nowMs);
      this.activeVoices = this.activeVoices.filter((v) => {
        if (v.sustained && !this.heldNotes.has(v.note)) {
          v.stop(false);
          this.releasingVoices.push({
            voice: v,
            expiresAtMs: nowMs + 320,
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
      let stealIdx = this.activeVoices.findIndex((v) => v.note === midiNote && v.sustained);
      if (stealIdx < 0) stealIdx = this.activeVoices.findIndex((v) => v.sustained);
      if (stealIdx < 0) stealIdx = 0;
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
        isRapidGlissando
      );
      if (voice) {
        spawnedVoices++;
        const allowBend = layer.pitchStickEnabled ?? (layer.engine === 'synth');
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
            fmt === 'SFZ'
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
            reason: `Não foi possível decodificar o áudio de "${activePreset.name}" (${activePreset.format.toUpperCase()}).`,
          };
        }
      }
    }

    this.graph.layerChains[layerId].update(
      getLayerFx(this.program, layerId),
      this.program.bpm,
      true
    );
    const previewLayer: LayerConfig = { ...layer, enabled: true, level: Math.max(0.35, layer.level) };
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
      return { ok: false, reason: `Nenhuma voz gerada para ${layer.label}.` };
    }
    this.activeVoices.push(voice);
    window.setTimeout(() => {
      voice.stop(false);
      this.activeVoices = this.activeVoices.filter((v) => v !== voice);
    }, 520);
    return { ok: true };
  }

  public noteOff(midiNote: number, midiChannel?: number) {
    this.heldNotes.delete(midiNote);
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.pruneReleasingVoices(nowMs);
    const nextVoices: ActiveVoice[] = [];
    for (const v of this.activeVoices) {
      const chMatch = midiChannel === undefined || v.channel === midiChannel;
      if (v.note === midiNote && chMatch) {
        const layerCfg = this.program.layers[v.layerId];
        const allowSustain = layerCfg?.sustainEnabled !== false;
        if (this.sustainPedal && allowSustain) {
          v.sustained = true;
          nextVoices.push(v);
        } else {
          v.stop(false);
          const estRelMs = layerCfg?.piano?.softRelease ? (IS_MOBILE_AUDIO ? 540 : 800) : 280;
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
