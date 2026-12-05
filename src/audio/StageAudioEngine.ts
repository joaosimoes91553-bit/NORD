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
  getOrDecodeNpnoStroke,
  pickNpnoStrokeForNote,
} from './nordNpnoDecoder';

interface ActiveVoice {
  note: number;
  channel: number;
  layerId: LayerId;
  stop: (releaseNow?: boolean, atTime?: number) => void;
  setPitchBend?: (cents: number) => void;
  setModWheel?: (amt: number) => void;
  sustained: boolean;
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

function makeDriveCurve(amount: number): Float32Array<ArrayBuffer> {
  const samples = 1024;
  const buffer = new ArrayBuffer(samples * 4);
  const curve = new Float32Array(buffer);
  const k = amount * 28;
  if (k <= 0.01) {
    for (let i = 0; i < samples; i++) {
      curve[i] = (i * 2) / samples - 1;
    }
    return curve;
  }
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  return curve;
}

function createReverbImpulse(
  ctx: BaseAudioContext,
  type: FxRackParams['reverb']['type'],
  size: number,
  damp: number,
  tone: FxRackParams['reverb']['tone'] = 'Normal'
): AudioBuffer {
  const baseDuration =
    type === 'Spring'
      ? 1.15
      : type === 'Booth'
        ? 0.72
        : type === 'Room'
          ? 1.05
          : type === 'Stage'
            ? 1.55
            : type === 'Hall'
              ? 2.4
              : 3.8;
  const duration = Math.max(0.35, baseDuration * (0.45 + size * 0.85));
  const length = Math.floor(ctx.sampleRate * duration);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  const toneDampOffset = tone === 'Dark' ? 0.28 : tone === 'Bright' ? -0.22 : 0;
  const effDamp = Math.max(0.05, Math.min(0.95, damp + toneDampOffset));
  const decayExp = 2.0 + effDamp * 2.8;

  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    let lp = 0;
    const lpCoeff = Math.max(0.08, 1 - effDamp * 0.82);
    for (let i = 0; i < length; i++) {
      const t = i / length;
      const white = Math.random() * 2 - 1;
      lp = lp + lpCoeff * (white - lp);
      const env = Math.pow(1 - t, decayExp);
      data[i] = lp * env * 0.42;
    }
  }
  return impulse;
}

interface LayerFxNodes {
  inputNode: GainNode;
  update: (fx: FxRackParams, bpm: number) => void;
  dispose: () => void;
}

function buildLayerFxChain(
  ctx: BaseAudioContext,
  destination: AudioNode,
  initialFx: FxRackParams,
  initialBpm: number
): LayerFxNodes {
  const inputNode = ctx.createGain();
  inputNode.gain.value = 1.0;

  // 1. Mod 1: Auto-Pan / Tremolo / RingMod / Wah / Pump
  const mod1Pan = ctx.createStereoPanner();
  const mod1Gain = ctx.createGain();
  const mod1Filter = ctx.createBiquadFilter();
  mod1Filter.type = 'lowpass';
  mod1Filter.frequency.value = 16000;
  mod1Filter.Q.value = 0.7;

  const mod1Lfo = ctx.createOscillator();
  const mod1PanDepth = ctx.createGain();
  const mod1TremDepth = ctx.createGain();
  const mod1WahDepth = ctx.createGain();
  mod1Lfo.type = 'sine';
  mod1Lfo.connect(mod1PanDepth);
  mod1Lfo.connect(mod1TremDepth);
  mod1Lfo.connect(mod1WahDepth);
  mod1PanDepth.connect(mod1Pan.pan);
  mod1TremDepth.connect(mod1Gain.gain);
  mod1WahDepth.connect(mod1Filter.frequency);
  mod1Lfo.start();

  // 2. Mod 2: Phaser / Flanger / Chorus / Vibe / Ensemble / Spin
  const mod2Dry = ctx.createGain();
  const mod2Wet = ctx.createGain();
  const mod2DelayL = ctx.createDelay(0.08);
  const mod2DelayR = ctx.createDelay(0.08);
  const mod2Merger = ctx.createChannelMerger(2);
  const mod2Lfo = ctx.createOscillator();
  const mod2LfoGainL = ctx.createGain();
  const mod2LfoGainR = ctx.createGain();
  mod2Lfo.type = 'sine';
  mod2Lfo.connect(mod2LfoGainL);
  mod2Lfo.connect(mod2LfoGainR);
  mod2LfoGainL.connect(mod2DelayL.delayTime);
  mod2LfoGainR.connect(mod2DelayR.delayTime);
  mod2Lfo.start();

  // 3. Amp Sim & 3-Band EQ (incl. LP24 / HP24 filter models)
  const shaper = ctx.createWaveShaper();
  shaper.oversample = '2x';
  const ampToneFilter = ctx.createBiquadFilter();
  ampToneFilter.type = 'lowpass';
  ampToneFilter.frequency.value = 18000;
  const eqBass = ctx.createBiquadFilter();
  eqBass.type = 'lowshelf';
  eqBass.frequency.value = 100;
  const eqMid = ctx.createBiquadFilter();
  eqMid.type = 'peaking';
  eqMid.frequency.value = 950;
  eqMid.Q.value = 0.9;
  const eqTreble = ctx.createBiquadFilter();
  eqTreble.type = 'highshelf';
  eqTreble.frequency.value = 4000;

  // 4. Tempo Ping-Pong Delay
  const delayDry = ctx.createGain();
  const delayWet = ctx.createGain();
  const delayL = ctx.createDelay(2.0);
  const delayR = ctx.createDelay(2.0);
  const delayFbL = ctx.createGain();
  const delayFbR = ctx.createGain();
  const delayLpL = ctx.createBiquadFilter();
  const delayLpR = ctx.createBiquadFilter();
  const delayMerger = ctx.createChannelMerger(2);
  const delaySplitter = ctx.createChannelSplitter(2);

  // 5. Convolution Reverb
  const revDry = ctx.createGain();
  const revWet = ctx.createGain();
  const convolver = ctx.createConvolver();

  // Wire serial layer chain: input -> mod1Filter -> mod1Gain -> mod1Pan -> mod2 -> shaper/eq -> delay -> reverb -> out
  inputNode.connect(mod1Filter);
  mod1Filter.connect(mod1Gain);
  mod1Gain.connect(mod1Pan);

  mod1Pan.connect(mod2Dry);
  mod1Pan.connect(mod2DelayL);
  mod1Pan.connect(mod2DelayR);
  mod2DelayL.connect(mod2Merger, 0, 0);
  mod2DelayR.connect(mod2Merger, 0, 1);
  mod2Merger.connect(mod2Wet);

  mod2Dry.connect(shaper);
  mod2Wet.connect(shaper);

  shaper.connect(ampToneFilter);
  ampToneFilter.connect(eqBass);
  eqBass.connect(eqMid);
  eqMid.connect(eqTreble);

  eqTreble.connect(delayDry);
  eqTreble.connect(delaySplitter);
  delaySplitter.connect(delayL, 0);
  delaySplitter.connect(delayR, 1);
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
  delayDry.connect(convolver);
  delayWet.connect(convolver);
  convolver.connect(revWet);

  revDry.connect(destination);
  revWet.connect(destination);

  let lastRevSig = '';

  const update = (fx: FxRackParams, bpm: number) => {
    const now = ctx.currentTime;
    const masterOn = fx.masterEnabled !== false;

    // Mod 1
    const mod1RateMul = fx.mod1.variation ? 1.5 : 1.0;
    const mod1Freq = fx.mod1.type === 'RingMod' ? 18 + fx.mod1.rate * 14 : fx.mod1.rate * mod1RateMul;
    mod1Lfo.frequency.setTargetAtTime(mod1Freq, now, 0.02);
    if (!masterOn || !fx.mod1.enabled) {
      mod1PanDepth.gain.setTargetAtTime(0, now, 0.02);
      mod1TremDepth.gain.setTargetAtTime(0, now, 0.02);
      mod1WahDepth.gain.setTargetAtTime(0, now, 0.02);
      mod1Gain.gain.setTargetAtTime(1, now, 0.02);
      mod1Filter.type = 'lowpass';
      mod1Filter.frequency.setTargetAtTime(16000, now, 0.02);
      mod1Filter.Q.setTargetAtTime(0.7, now, 0.02);
    } else if (fx.mod1.type === 'A-Pan') {
      mod1PanDepth.gain.setTargetAtTime(fx.mod1.amount, now, 0.02);
      mod1TremDepth.gain.setTargetAtTime(0, now, 0.02);
      mod1WahDepth.gain.setTargetAtTime(0, now, 0.02);
      mod1Gain.gain.setTargetAtTime(1, now, 0.02);
      mod1Filter.frequency.setTargetAtTime(16000, now, 0.02);
    } else if (fx.mod1.type === 'RingMod') {
      mod1PanDepth.gain.setTargetAtTime(0, now, 0.02);
      mod1TremDepth.gain.setTargetAtTime(fx.mod1.amount * 0.9, now, 0.02);
      mod1WahDepth.gain.setTargetAtTime(0, now, 0.02);
      mod1Gain.gain.setTargetAtTime(Math.max(0.05, 1 - fx.mod1.amount * 0.85), now, 0.02);
      mod1Filter.frequency.setTargetAtTime(16000, now, 0.02);
    } else if (fx.mod1.type === 'A-Wah' || fx.mod1.type === 'Wah') {
      mod1PanDepth.gain.setTargetAtTime(0, now, 0.02);
      mod1TremDepth.gain.setTargetAtTime(0, now, 0.02);
      mod1Gain.gain.setTargetAtTime(1, now, 0.02);
      mod1Filter.type = 'bandpass';
      mod1Filter.frequency.setTargetAtTime(650 + fx.mod1.amount * 950, now, 0.02);
      mod1Filter.Q.setTargetAtTime(fx.mod1.variation ? 4.8 : 3.2, now, 0.02);
      mod1WahDepth.gain.setTargetAtTime(fx.mod1.amount * 900, now, 0.02);
    } else {
      // Tremolo or Pump
      mod1PanDepth.gain.setTargetAtTime(0, now, 0.02);
      mod1WahDepth.gain.setTargetAtTime(0, now, 0.02);
      mod1Filter.frequency.setTargetAtTime(16000, now, 0.02);
      const depth = fx.mod1.type === 'Pump' ? fx.mod1.amount * 0.65 : fx.mod1.amount * 0.45;
      mod1TremDepth.gain.setTargetAtTime(depth, now, 0.02);
      mod1Gain.gain.setTargetAtTime(1 - depth, now, 0.02);
    }

    // Mod 2
    mod2Lfo.frequency.setTargetAtTime(fx.mod2.rate * (fx.mod2.variation ? 1.35 : 1), now, 0.02);
    if (!masterOn || !fx.mod2.enabled) {
      mod2Dry.gain.setTargetAtTime(1, now, 0.02);
      mod2Wet.gain.setTargetAtTime(0, now, 0.02);
    } else {
      const baseDelay =
        fx.mod2.type === 'Flanger'
          ? 0.004
          : fx.mod2.type === 'Phaser'
            ? 0.007
            : fx.mod2.type === 'Vibe'
              ? 0.009
              : fx.mod2.type === 'Spin'
                ? 0.011
                : fx.mod2.type === 'Ensemble'
                  ? 0.017
                  : 0.013;
      const depthMul = fx.mod2.variation ? 1.35 : 1.0;
      const depthSec = (fx.mod2.type === 'Flanger' ? 0.0025 : 0.005) * fx.mod2.depth * depthMul;
      mod2DelayL.delayTime.setTargetAtTime(baseDelay, now, 0.02);
      mod2DelayR.delayTime.setTargetAtTime(
        baseDelay + (fx.mod2.type === 'Vibe' ? 0 : fx.mod2.type === 'Spin' ? 0.005 : 0.003),
        now,
        0.02
      );
      mod2LfoGainL.gain.setTargetAtTime(depthSec, now, 0.02);
      mod2LfoGainR.gain.setTargetAtTime(fx.mod2.type === 'Vibe' ? depthSec : -depthSec, now, 0.02);
      const dryAmt = fx.mod2.type === 'Vibe' ? 0 : 1 - fx.mod2.mix * 0.45;
      mod2Dry.gain.setTargetAtTime(dryAmt, now, 0.02);
      mod2Wet.gain.setTargetAtTime(fx.mod2.type === 'Vibe' ? 1 : fx.mod2.mix, now, 0.02);
    }

    // Amp & EQ
    eqMid.frequency.setTargetAtTime(fx.ampEq.midFreq ?? 950, now, 0.02);
    if (masterOn && fx.ampEq.enabled) {
      const m = fx.ampEq.model;
      const isFilterModel = m === 'LP24' || m === 'HP24';
      const varBoost = fx.ampEq.variation ? 0.16 : 0;
      const driveBoost = (m === 'Small' ? 0.14 : m === 'Twin' ? 0.06 : m === 'ToRotary' ? 0.1 : 0) + varBoost;
      const modelBass = m === 'Twin' ? 2.5 : m === 'Small' ? -1.5 : m === 'ToRotary' ? 1.5 : 0;
      const modelMid = m === 'Small' ? 3.5 : m === 'JC' ? -1.0 : m === 'ToRotary' ? 2.0 : 0;
      const modelTreb = m === 'JC' ? 3.0 : m === 'Twin' ? 2.0 : m === 'Small' ? -1.0 : m === 'ToRotary' ? -1.5 : 0;
      shaper.curve = makeDriveCurve(Math.min(1, fx.ampEq.drive + driveBoost));
      if (isFilterModel) {
        ampToneFilter.type = m === 'HP24' ? 'highpass' : 'lowpass';
        ampToneFilter.frequency.setTargetAtTime(fx.ampEq.midFreq ?? 950, now, 0.02);
        ampToneFilter.Q.setTargetAtTime(Math.max(0.7, 1 + Math.max(0, fx.ampEq.mid) * 0.6), now, 0.02);
        eqMid.gain.setTargetAtTime(0, now, 0.02);
      } else {
        ampToneFilter.type = 'lowpass';
        ampToneFilter.frequency.setTargetAtTime(
          m === 'Small' ? 3400 : m === 'ToRotary' ? 4800 : 18000,
          now,
          0.02
        );
        ampToneFilter.Q.setTargetAtTime(0.7, now, 0.02);
        eqMid.gain.setTargetAtTime(fx.ampEq.mid + modelMid, now, 0.02);
      }
      eqBass.gain.setTargetAtTime(fx.ampEq.bass + modelBass, now, 0.02);
      eqTreble.gain.setTargetAtTime(fx.ampEq.treble + modelTreb, now, 0.02);
    } else {
      shaper.curve = makeDriveCurve(0);
      ampToneFilter.type = 'lowpass';
      ampToneFilter.frequency.setTargetAtTime(18000, now, 0.02);
      eqBass.gain.setTargetAtTime(0, now, 0.02);
      eqMid.gain.setTargetAtTime(0, now, 0.02);
      eqTreble.gain.setTargetAtTime(0, now, 0.02);
    }

    // Delay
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
    delayL.delayTime.setTargetAtTime(delaySec, now, 0.02);
    delayR.delayTime.setTargetAtTime(fx.delay.pingPong ? delaySec * 0.75 : delaySec, now, 0.02);
    const fMode = fx.delay.filterMode ?? 'LP';
    delayLpL.type = fMode === 'HP' ? 'highpass' : fMode === 'BP' ? 'bandpass' : 'lowpass';
    delayLpR.type = delayLpL.type;
    delayLpL.frequency.setTargetAtTime(fMode === 'Off' ? 16000 : fx.delay.lpFilter, now, 0.02);
    delayLpR.frequency.setTargetAtTime(fMode === 'Off' ? 16000 : fx.delay.lpFilter, now, 0.02);

    if (masterOn && fx.delay.enabled) {
      delayFbL.gain.setTargetAtTime(fx.delay.feedback, now, 0.02);
      delayFbR.gain.setTargetAtTime(fx.delay.feedback, now, 0.02);
      delayDry.gain.setTargetAtTime(1, now, 0.02);
      delayWet.gain.setTargetAtTime(fx.delay.mix, now, 0.02);
    } else {
      delayFbL.gain.setTargetAtTime(0, now, 0.02);
      delayFbR.gain.setTargetAtTime(0, now, 0.02);
      delayDry.gain.setTargetAtTime(1, now, 0.02);
      delayWet.gain.setTargetAtTime(0, now, 0.02);
    }

    // Reverb
    const revTone = fx.reverb.tone ?? 'Normal';
    const effSize = fx.reverb.variation ? Math.min(1, fx.reverb.size + 0.25) : fx.reverb.size;
    const effDamp = fx.reverb.variation ? Math.max(0.08, fx.reverb.damp - 0.15) : fx.reverb.damp;
    const revSig = `${fx.reverb.type}:${effSize.toFixed(2)}:${effDamp.toFixed(2)}:${revTone}`;
    if (revSig !== lastRevSig) {
      lastRevSig = revSig;
      convolver.buffer = createReverbImpulse(ctx, fx.reverb.type, effSize, effDamp, revTone);
    }
    if (masterOn && fx.reverb.enabled) {
      revDry.gain.setTargetAtTime(1 - fx.reverb.mix * 0.3, now, 0.02);
      revWet.gain.setTargetAtTime(fx.reverb.mix, now, 0.02);
    } else {
      revDry.gain.setTargetAtTime(1, now, 0.02);
      revWet.gain.setTargetAtTime(0, now, 0.02);
    }
  };

  update(initialFx, initialBpm);

  return {
    inputNode,
    update,
    dispose: () => {
      try {
        mod1Lfo.stop();
        mod2Lfo.stop();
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
  const safetyLimiter = ctx.createDynamicsCompressor();
  safetyLimiter.threshold.value = -1.0;
  safetyLimiter.knee.value = 2.0;
  safetyLimiter.ratio.value = 20;
  safetyLimiter.attack.value = 0.001;
  safetyLimiter.release.value = 0.08;

  const outSplitter = ctx.createChannelSplitter(2);
  const analyserLeft = ctx.createAnalyser();
  const analyserRight = ctx.createAnalyser();
  analyserLeft.fftSize = 1024;
  analyserRight.fftSize = 1024;

  const masterBusInput = ctx.createGain();
  masterBusInput.gain.value = 1.0;

  compressor.connect(masterGain);
  masterBusInput.connect(trimGain);
  masterGain.connect(trimGain);
  trimGain.connect(stereoToMono);
  stereoToMono.connect(safetyLimiter);
  safetyLimiter.connect(destination);
  safetyLimiter.connect(outSplitter);
  outSplitter.connect(analyserLeft, 0);
  outSplitter.connect(analyserRight, 1);

  const layerChains = {} as Record<LayerId, LayerFxNodes>;
  for (const id of ALL_LAYER_IDS) {
    layerChains[id] = buildLayerFxChain(ctx, compressor, getLayerFx(program, id), program.bpm);
  }

  let currentSettings = initialAudioSettings;

  const updateFx = (p: StageProgram, nextSettings?: AudioSettings) => {
    if (nextSettings) currentSettings = nextSettings;
    const now = ctx.currentTime;
    for (const id of ALL_LAYER_IDS) {
      layerChains[id].update(getLayerFx(p, id), p.bpm);
    }
    const focusCompFast = Boolean(getLayerFx(p, 'synthA').comp?.fast);
    compressor.attack.setTargetAtTime(focusCompFast ? 0.002 : 0.015, now, 0.02);
    compressor.threshold.setTargetAtTime(p.masterCompThreshold, now, 0.02);
    compressor.ratio.setTargetAtTime(p.masterCompRatio, now, 0.02);
    masterGain.gain.setTargetAtTime(p.masterLevel, now, 0.02);

    const trimLinear = Math.pow(10, currentSettings.masterTrimDb / 20);
    trimGain.gain.setTargetAtTime(trimLinear, now, 0.02);
    stereoToMono.channelCount = currentSettings.stereoMode === 'Mono' ? 1 : 2;
    safetyLimiter.ratio.setTargetAtTime(currentSettings.limiterEnabled ? 20 : 1, now, 0.02);
    safetyLimiter.threshold.setTargetAtTime(currentSettings.limiterEnabled ? -1.0 : 0, now, 0.02);
  };

  updateFx(program, initialAudioSettings);

  return {
    layerChains,
    analyserLeft,
    analyserRight,
    masterBusInput,
    updateFx,
    dispose: () => {
      for (const id of ALL_LAYER_IDS) {
        layerChains[id].dispose();
      }
      try {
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
  if (exact.length > 0) return exact.slice(0, 3);

  const keyOnly = zones.filter((z) => midiNote >= z.loKey && midiNote <= z.hiKey);
  if (keyOnly.length > 0) return keyOnly.slice(0, 3);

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
  onDiagnostic?: (message: string) => void
): ActiveVoice | null {
  const effectiveGain = layer.level * zoneGain * (0.35 + (velocity / 127) * 0.65);
  if (effectiveGain <= 0.001) return null;

  const t0 = startTime ?? ctx.currentTime;
  const shiftedMidi = Math.max(12, Math.min(120, midiNote + layer.octave * 12));
  const freq = midiToFreq(shiftedMidi);

  const voiceGain = ctx.createGain();
  const panner = ctx.createStereoPanner();
  panner.pan.value = Math.max(-1, Math.min(1, layer.pan));
  voiceGain.connect(panner);
  panner.connect(destination);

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
        const region = getOrDecodeNpnoStroke(bank, pick.stroke.strokeIndex, ctx);
        if (region.buffer) {
          const src = ctx.createBufferSource();
          src.buffer = region.buffer;

          const initRate = Math.pow(2, (shiftedMidi - pick.rootMidi) / 12);
          src.playbackRate.setValueAtTime(initRate, t0);
          src.detune.value = pick.fineTuneCents;

          const hasLoop = pick.stroke.loopLenFrames > 0;
          const loopStartSec = pick.stroke.loopStartFrame / NORD_SAMPLE_RATE;
          const loopEndSec =
            (pick.stroke.loopStartFrame + pick.stroke.loopLenFrames) / NORD_SAMPLE_RATE;
          if (hasLoop && loopEndSec > loopStartSec) {
            src.loop = true;
            src.loopStart = loopStartSec;
            src.loopEnd = Math.min(region.buffer.duration, loopEndSec);
          }

          const velocityGain = 0.25 + (velocity / 127) * 0.75;
          const peakGain = Math.max(
            0.0001,
            velocityGain * layer.level * zoneGain * pick.stroke.gainLinear
          );

          voiceGain.gain.setValueAtTime(0.0001, t0);
          voiceGain.gain.linearRampToValueAtTime(peakGain, t0 + 0.002);
          voiceGain.gain.setValueAtTime(peakGain, t0 + 0.003);

          if (hasLoop && pick.stroke.decayDbPerSec > 0) {
            const loopStartAudioSec = Math.max(0.004, loopStartSec / initRate);
            const decayStart = t0 + loopStartAudioSec;
            const decayTime = Math.max(1.5, Math.min(24, 40 / pick.stroke.decayDbPerSec));
            voiceGain.gain.setValueAtTime(peakGain, decayStart);
            voiceGain.gain.exponentialRampToValueAtTime(
              Math.max(0.00001, peakGain * 0.01),
              decayStart + decayTime
            );
          }

          src.connect(voiceGain);
          src.start(t0);

          const npnoReleaseSec = layer.piano?.softRelease ? 0.38 : 0.22;
          let stoppedNpno = false;
          return {
            note: midiNote,
            channel,
            layerId: layer.id,
            sustained: false,
            setPitchBend: (cents: number) => {
              if (stoppedNpno) return;
              const now = ctx.currentTime;
              const rate = Math.pow(2, (shiftedMidi - pick.rootMidi + cents / 100) / 12);
              try {
                src.playbackRate.setTargetAtTime(rate, now, 0.012);
              } catch {
                // ignore
              }
            },
            setModWheel: () => {},
            stop: (immediate = false, atTime?: number) => {
              if (stoppedNpno) return;
              stoppedNpno = true;
              const now = atTime ?? ctx.currentTime;
              const rel = immediate ? 0.02 : npnoReleaseSec;
              try {
                voiceGain.gain.cancelScheduledValues(now);
                if (atTime === undefined) {
                  voiceGain.gain.setValueAtTime(Math.max(0.0001, voiceGain.gain.value), now);
                  voiceGain.gain.exponentialRampToValueAtTime(0.0001, now + rel);
                } else {
                  voiceGain.gain.setTargetAtTime(0.0001, now, Math.max(0.01, rel / 4));
                }
                src.stop(now + rel + 0.04);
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
      const peak = effectiveGain * 0.68;
      const att = Math.max(0.003, z0.attackSec);
      const dec = Math.max(0.03, z0.decaySec);
      const sust = Math.max(0.001, peak * z0.sustainLevel);

      voiceGain.gain.setValueAtTime(0.0001, t0);
      voiceGain.gain.linearRampToValueAtTime(peak, t0 + att);
      if (z0.sustainLevel < 0.99) {
        voiceGain.gain.exponentialRampToValueAtTime(sust, t0 + att + dec);
      }
      releaseSec = Math.max(0.04, z0.releaseSec);

      let cancelled = false;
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

          const zPan = ctx.createStereoPanner();
          zPan.pan.value = zone.pan;
          const zGain = ctx.createGain();
          zGain.gain.value = zone.gain / zones.length;

          src.connect(zGain);
          zGain.connect(zPan);
          zPan.connect(voiceGain);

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
              zone.loopMode === 'none' &&
              typeof performance !== 'undefined' &&
              performance.now() - requestedAt < 250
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

      let stoppedSample = false;
      return {
        note: midiNote,
        channel,
        layerId: layer.id,
        sustained: false,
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
          const rel = immediate ? 0.02 : releaseSec;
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
          const stopAt = now + rel + 0.04;
          stopCallbacks.forEach((cb) => cb(stopAt));
        },
      };
    }
  }

  if (layer.engine === 'organ' && layer.organ) {
    const org = layer.organ;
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

    const baseOrganFreq = org.model === 'B3 Bass' ? freq * 0.25 : freq * 0.5;
    const wave = ctx.createPeriodicWave(real, imag, { disableNormalization: false });
    const osc = ctx.createOscillator();
    osc.setPeriodicWave(wave);
    osc.frequency.setValueAtTime(baseOrganFreq, t0);

    const rotaryActive = org.rotaryEnabled !== false && org.rotarySpeed !== 'Stop';
    if (rotaryActive) {
      const rotLfo = ctx.createOscillator();
      const rotDepth = ctx.createGain();
      rotLfo.frequency.value = org.rotarySpeed === 'Fast' ? 6.4 : 0.85;
      rotDepth.gain.value = org.rotarySpeed === 'Fast' ? freq * 0.0055 : freq * 0.0022;
      rotLfo.connect(rotDepth);
      rotDepth.connect(osc.frequency);
      rotLfo.start(t0);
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

    const peak = effectiveGain * 0.34;
    voiceGain.gain.setValueAtTime(0.0001, t0);
    voiceGain.gain.linearRampToValueAtTime(peak * (1 + org.keyClick * 0.4), t0 + 0.004);
    voiceGain.gain.exponentialRampToValueAtTime(peak, t0 + 0.025);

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
      percOsc.connect(percGain);
      percGain.connect(panner);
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
  private program: StageProgram;
  private audioSettings: AudioSettings = DEFAULT_AUDIO_SETTINGS;
  private activeVoices: ActiveVoice[] = [];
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
    if (!this.ctx) {
      return {
        sinkIdSupported,
        actualSampleRate: this.audioSettings.sampleRate || 48000,
        baseLatencyMs: 0,
        outputLatencyMs: 0,
        maxChannelCount: 2,
        state: 'uninitialized',
      };
    }
    return {
      sinkIdSupported,
      actualSampleRate: this.ctx.sampleRate,
      baseLatencyMs: Number(((this.ctx.baseLatency ?? 0) * 1000).toFixed(1)),
      outputLatencyMs: Number(((this.ctx.outputLatency ?? 0) * 1000).toFixed(1)),
      maxChannelCount: this.ctx.destination.maxChannelCount || 2,
      state: this.ctx.state,
    };
  }

  private async applySinkId(deviceId: string) {
    if (!this.ctx || typeof this.ctx.setSinkId !== 'function') return;
    try {
      await this.ctx.setSinkId(deviceId === 'default' ? '' : deviceId);
    } catch {
      // Ignore unsupported sinkId / browser fallback
    }
  }

  public async ensureStarted(): Promise<boolean> {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const opts: AudioContextOptions = {
        latencyHint: this.audioSettings.latencyMode,
      };
      if (this.audioSettings.sampleRate > 0) {
        opts.sampleRate = this.audioSettings.sampleRate;
      }
      this.ctx = new AudioCtx(opts) as AudioContextWithSink;
      this.graph = buildFxGraph(this.ctx, this.ctx.destination, this.program, this.audioSettings);
      if (this.audioSettings.outputDeviceId && this.audioSettings.outputDeviceId !== 'default') {
        await this.applySinkId(this.audioSettings.outputDeviceId);
      }
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    this.sampleLibrary.prewarmLoadedNpnoBanks(this.ctx);
    void this.sampleLibrary.restorePersistedNpno(this.ctx);
    return this.ctx.state === 'running';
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
      this.graph?.dispose();
      try {
        await this.ctx?.close();
      } catch {
        // Ignore close errors
      }
      this.ctx = null;
      this.graph = null;
      await this.ensureStarted();
      return;
    }

    if (sinkChanged && this.ctx) {
      await this.applySinkId(next.outputDeviceId);
    }
    if (this.graph) {
      this.graph.updateFx(this.program, this.audioSettings);
    }
  }

  public async playTestTone(channel: 'stereo' | 'left' | 'right' = 'stereo'): Promise<void> {
    const running = await this.ensureStarted();
    if (!running || !this.ctx || !this.graph) return;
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
    g.gain.linearRampToValueAtTime(0.22, now + 0.02);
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

  public setSustain(down: boolean) {
    this.sustainPedal = down;
    if (this.pedMorphEnabled) {
      const amt = (this.modWheelMorphEnabled ? this.modWheelValue : 0) + (down ? 0.45 : 0);
      this.activeVoices.forEach((v) => v.setModWheel?.(Math.min(1, amt)));
    }
    if (!down) {
      this.activeVoices = this.activeVoices.filter((v) => {
        if (v.sustained && !this.heldNotes.has(v.note)) {
          v.stop(false);
          return false;
        }
        return true;
      });
    }
  }

  public noteOn(midiNote: number, velocity = 100, midiChannel = 1) {
    if (midiNote < 0 || midiNote > 127) return;
    const curvedVel = shapeVelocity(velocity, this.audioSettings.velocityCurve);
    if (this.ctx && this.ctx.state === 'running' && this.graph) {
      this.dispatchNoteOn(midiNote, curvedVel, midiChannel);
      return;
    }
    void this.ensureStarted().then((running) => {
      if (!running || !this.ctx || !this.graph) {
        this.emitDiagnostic('Áudio bloqueado pelo navegador: clique no painel ou em AUDIO / MIDI para ativar.');
        return;
      }
      this.dispatchNoteOn(midiNote, curvedVel, midiChannel);
    });
  }

  private dispatchNoteOn(midiNote: number, curvedVel: number, midiChannel: number) {
    if (!this.ctx || !this.graph) return;
    this.heldNotes.add(midiNote);

    if (this.activeVoices.length > 48) {
      const oldest = this.activeVoices.shift();
      oldest?.stop(true);
    }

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
        (msg) => this.emitDiagnostic(msg)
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
          ? getOrDecodeNpnoStroke(activePreset.npnoBank, pick.stroke.strokeIndex, this.ctx)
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
        }
      } else {
        nextVoices.push(v);
      }
    }
    this.activeVoices = nextVoices;
  }

  public panic() {
    this.heldNotes.clear();
    this.sustainPedal = false;
    this.activeVoices.forEach((v) => v.stop(true));
    this.activeVoices = [];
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
    const tmpR = new Float32Array(this.graph.analyserRight.fftSize);
    this.graph.analyserRight.getFloatTimeDomainData(tmpR as Float32Array<ArrayBuffer>);
    let peakR = 0;
    for (let i = 0; i < tmpR.length; i++) {
      const a = Math.abs(tmpR[i]);
      if (a > peakR) peakR = a;
    }
    return { peakL: Math.min(1, peakL), peakR: Math.min(1, peakR) };
  }

  public dispose() {
    this.panic();
    this.graph?.dispose();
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
