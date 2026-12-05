import {
  ALL_LAYER_IDS,
  FxRackParams,
  LayerConfig,
  LayerId,
  StageProgram,
  cloneFxRack,
} from '../types/synth';

export const DEFAULT_FX: FxRackParams = {
  masterEnabled: true,
  mod1: { enabled: false, type: 'A-Pan', rate: 1.8, amount: 0.45, variation: false },
  mod2: { enabled: false, type: 'Chorus', rate: 0.75, depth: 0.42, mix: 0.28, variation: false },
  ampEq: { enabled: true, model: 'Twin', drive: 0.14, bass: 1.5, mid: 0, midFreq: 950, treble: 2.0 },
  delay: {
    enabled: false,
    sync: true,
    division: '3/16',
    timeMs: 375,
    feedback: 0.34,
    lpFilter: 4200,
    filterMode: 'LP',
    analog: false,
    pingPong: true,
    fbFx: 'Off',
    mix: 0.22,
  },
  reverb: {
    enabled: true,
    type: 'Stage',
    size: 0.65,
    damp: 0.38,
    tone: 'Normal',
    variation: false,
    mix: 0.24,
  },
  comp: { enabled: false, amount: 0.28, fast: false },
};

function mergeFx(base: FxRackParams, ov?: Partial<FxRackParams>): FxRackParams {
  if (!ov) return cloneFxRack(base);
  return {
    masterEnabled: ov.masterEnabled ?? base.masterEnabled ?? true,
    mod1: { ...base.mod1, ...ov.mod1 },
    mod2: { ...base.mod2, ...ov.mod2 },
    ampEq: { ...base.ampEq, ...ov.ampEq },
    delay: { ...base.delay, ...ov.delay },
    reverb: { ...base.reverb, ...ov.reverb },
    comp: { ...(base.comp ?? { enabled: false, amount: 0.28, fast: false }), ...ov.comp },
  };
}

function createBaseLayers(): Record<LayerId, LayerConfig> {
  return {
    organA: {
      id: 'organA',
      label: 'Organ A',
      shortLabel: 'ORG A',
      engine: 'organ',
      midiChannel: 1,
      enabled: true,
      level: 0.78,
      pan: -0.08,
      octave: 0,
      zone: 'All',
      outputBus: '1-2',
      organ: {
        model: 'B3',
        drawbars: [8, 8, 8, 4, 0, 0, 0, 0, 3],
        percussion: '3rd',
        percFast: true,
        percSoft: false,
        keyClick: 0.45,
        rotarySpeed: 'Slow',
        rotaryEnabled: true,
        vibratoMode: 'C3',
        vibratoOn: false,
      },
    },
    organB: {
      id: 'organB',
      label: 'Organ B',
      shortLabel: 'ORG B',
      engine: 'organ',
      midiChannel: 2,
      enabled: false,
      level: 0.65,
      pan: 0.12,
      octave: 1,
      zone: 'Zone3-4',
      outputBus: '1-2',
      organ: {
        model: 'Vox',
        drawbars: [0, 0, 8, 6, 4, 6, 0, 2, 0],
        percussion: 'Off',
        percFast: true,
        percSoft: false,
        keyClick: 0.25,
        rotarySpeed: 'Fast',
        rotaryEnabled: true,
        vibratoMode: 'V2',
        vibratoOn: true,
      },
    },
    pianoA: {
      id: 'pianoA',
      label: 'Piano A',
      shortLabel: 'PNO A',
      engine: 'piano',
      midiChannel: 3,
      enabled: false,
      level: 0.86,
      pan: 0,
      octave: 0,
      zone: 'All',
      outputBus: '1-2',
      piano: {
        model: 'White Grand',
        timbre: 'Mid',
        brightness: 0.68,
        stringResonance: 0.75,
        releaseNoise: 0.22,
        decay: 2.6,
        softRelease: false,
        unison: 0,
        touch: 'Medium',
        dynComp: 1,
      },
    },
    pianoB: {
      id: 'pianoB',
      label: 'Piano B',
      shortLabel: 'PNO B',
      engine: 'piano',
      midiChannel: 4,
      enabled: false,
      level: 0.78,
      pan: 0.06,
      octave: 0,
      zone: 'All',
      outputBus: '1-2',
      piano: {
        model: 'Rhodes EP',
        timbre: 'Bright',
        brightness: 0.72,
        stringResonance: 0.3,
        releaseNoise: 0.16,
        decay: 2.1,
        softRelease: true,
        unison: 1,
        touch: 'Medium',
        dynComp: 1,
      },
    },
    synthA: {
      id: 'synthA',
      label: 'Synth A',
      shortLabel: 'SYN A',
      engine: 'synth',
      midiChannel: 5,
      enabled: false,
      level: 0.75,
      pan: -0.14,
      octave: 0,
      zone: 'All',
      outputBus: '1-2',
      synth: {
        waveform: 'Supersaw',
        cutoff: 2400,
        resonance: 1.8,
        envAmount: 0.35,
        detune: 22,
        attack: 0.28,
        decay: 0.85,
        sustain: 0.72,
        release: 1.15,
        filterType: 'LP24',
        voiceMode: 'Poly',
        vibrato: 'Wheel',
        lfoWaveform: 'Sine',
        lfoDest: 'Off',
        lfoRate: 4.2,
        lfoAmount: 0.25,
        ampVelSens: 2,
      },
    },
    synthB: {
      id: 'synthB',
      label: 'Synth B',
      shortLabel: 'SYN B',
      engine: 'synth',
      midiChannel: 6,
      enabled: false,
      level: 0.72,
      pan: 0.18,
      octave: 0,
      zone: 'All',
      outputBus: '1-2',
      synth: {
        waveform: 'FM Bell',
        cutoff: 6800,
        resonance: 1.2,
        envAmount: 0.45,
        detune: 6,
        attack: 0.006,
        decay: 1.2,
        sustain: 0.18,
        release: 1.4,
        filterType: 'LP12',
        voiceMode: 'Poly',
        vibrato: 'Off',
        lfoWaveform: 'Sine',
        lfoDest: 'Off',
        lfoRate: 3.5,
        lfoAmount: 0.2,
        ampVelSens: 2,
      },
    },
    synthC: {
      id: 'synthC',
      label: 'Synth C',
      shortLabel: 'SYN C',
      engine: 'synth',
      midiChannel: 7,
      enabled: false,
      level: 0.75,
      pan: 0,
      octave: 0,
      zone: 'All',
      outputBus: '1-2',
      synth: {
        waveform: 'Saw',
        cutoff: 780,
        resonance: 4.2,
        envAmount: 0.65,
        detune: 12,
        attack: 0.008,
        decay: 0.45,
        sustain: 0.52,
        release: 0.28,
        filterType: 'LP24',
        voiceMode: 'Mono',
        vibrato: 'Off',
        lfoWaveform: 'Triangle',
        lfoDest: 'Off',
        lfoRate: 2.0,
        lfoAmount: 0.2,
        ampVelSens: 2,
      },
    },
  };
}

function createBaseLayerFx(baseFx: FxRackParams): Record<LayerId, FxRackParams> {
  return {
    organA: mergeFx(baseFx, {
      ampEq: { enabled: true, model: 'Twin', drive: 0.34, bass: 2, mid: 2.5, treble: 1 },
      reverb: { enabled: true, type: 'Spring', size: 0.48, damp: 0.42, mix: 0.2 },
    }),
    organB: mergeFx(baseFx, {
      ampEq: { enabled: true, model: 'Twin', drive: 0.26, bass: 1, mid: 2, treble: 2 },
      reverb: { enabled: true, type: 'Stage', size: 0.52, damp: 0.38, mix: 0.22 },
    }),
    pianoA: mergeFx(baseFx, {
      mod2: { enabled: false, type: 'Chorus', rate: 0.6, depth: 0.35, mix: 0.2 },
      ampEq: { enabled: true, model: 'Twin', drive: 0.06, bass: 1.0, mid: 0, treble: 1.5 },
      reverb: { enabled: true, type: 'Hall', size: 0.72, damp: 0.32, mix: 0.26 },
    }),
    pianoB: mergeFx(baseFx, {
      mod1: { enabled: true, type: 'A-Pan', rate: 2.2, amount: 0.48 },
      mod2: { enabled: true, type: 'Chorus', rate: 0.7, depth: 0.45, mix: 0.32 },
      ampEq: { enabled: true, model: 'JC', drive: 0.12, bass: 1.5, mid: 0.5, treble: 2.0 },
      reverb: { enabled: true, type: 'Stage', size: 0.58, damp: 0.4, mix: 0.24 },
    }),
    synthA: mergeFx(baseFx, {
      mod2: { enabled: true, type: 'Ensemble', rate: 0.85, depth: 0.55, mix: 0.34 },
      delay: {
        enabled: true,
        sync: true,
        division: '3/16',
        timeMs: 375,
        feedback: 0.36,
        lpFilter: 4400,
        pingPong: true,
        mix: 0.24,
      },
      reverb: { enabled: true, type: 'Hall', size: 0.78, damp: 0.3, mix: 0.3 },
    }),
    synthB: mergeFx(baseFx, {
      mod2: { enabled: true, type: 'Chorus', rate: 0.9, depth: 0.5, mix: 0.38 },
      delay: {
        enabled: true,
        sync: true,
        division: '1/8',
        timeMs: 250,
        feedback: 0.42,
        lpFilter: 5200,
        pingPong: true,
        mix: 0.28,
      },
      reverb: { enabled: true, type: 'Cathedral', size: 0.86, damp: 0.28, mix: 0.34 },
    }),
    synthC: mergeFx(baseFx, {
      mod2: { enabled: false, type: 'Chorus', rate: 0.5, depth: 0.2, mix: 0.1 },
      ampEq: { enabled: true, model: 'LP24', drive: 0.18, bass: 3, mid: 0, treble: -2 },
      delay: {
        enabled: false,
        sync: true,
        division: '1/8',
        timeMs: 240,
        feedback: 0.2,
        lpFilter: 2400,
        pingPong: false,
        mix: 0.12,
      },
      reverb: { enabled: true, type: 'Booth', size: 0.38, damp: 0.55, mix: 0.14 },
    }),
  };
}

function buildProgram(
  partial: Omit<StageProgram, 'layers' | 'fx' | 'layerFx'> & {
    layerOverrides?: Partial<Record<LayerId, Partial<LayerConfig>>>;
    fxOverrides?: Partial<FxRackParams>;
    layerFxOverrides?: Partial<Record<LayerId, Partial<FxRackParams>>>;
  }
): StageProgram {
  const layers = createBaseLayers();
  if (partial.layerOverrides) {
    for (const key of Object.keys(partial.layerOverrides) as LayerId[]) {
      const ov = partial.layerOverrides[key];
      if (!ov) continue;
      const isOrgan = key === 'organA' || key === 'organB';
      const nextSynth = ov.synth
        ? { ...layers[key].synth!, ...ov.synth, sampleName: undefined }
        : layers[key].synth;
      layers[key] = {
        ...layers[key],
        ...ov,
        // Somente Organ permanece ativo por padrão; Piano e Synth aguardam timbres carregados em LOAD
        enabled: isOrgan ? (ov.enabled ?? layers[key].enabled) : false,
        organ: ov.organ ? { ...layers[key].organ!, ...ov.organ } : layers[key].organ,
        piano: ov.piano ? { ...layers[key].piano!, ...ov.piano } : layers[key].piano,
        synth: nextSynth,
      };
    }
  }

  const fx = mergeFx(DEFAULT_FX, partial.fxOverrides);
  const layerFx = createBaseLayerFx(fx);
  if (partial.layerFxOverrides) {
    for (const id of ALL_LAYER_IDS) {
      const ov = partial.layerFxOverrides[id];
      if (ov) {
        layerFx[id] = mergeFx(layerFx[id], ov);
      }
    }
  }

  return {
    id: partial.id,
    slotIndex: partial.slotIndex,
    favorite: partial.favorite ?? false,
    name: partial.name,
    category: partial.category,
    description: partial.description,
    bpm: partial.bpm,
    scene: partial.scene,
    midiRouting: partial.midiRouting,
    splitPoints: partial.splitPoints,
    splitCrossfade: partial.splitCrossfade,
    masterLevel: partial.masterLevel,
    masterCompThreshold: partial.masterCompThreshold,
    masterCompRatio: partial.masterCompRatio,
    layers,
    fx,
    layerFx,
  };
}

export const NATIVE_FACTORY_PROGRAM_IDS = new Set<string>([
  'FAV 1',
  'FAV 2',
  'FAV 3',
  'FAV 4',
  'FAV 5',
  'FAV 6',
  'FAV 7',
  'FAV 8',
  'FAV 9',
  'FAV 10',
  'FAV 11',
  'A:14',
  'A:32',
  'B:11',
  'B:14',
]);

export function createEmptyProgram(): StageProgram {
  return buildProgram({
    id: 'INIT',
    slotIndex: 0,
    favorite: false,
    name: 'Init Program',
    category: 'Performance',
    description: 'Programa inicial limpo sem timbres nativos.',
    bpm: 120,
    scene: 1,
    midiRouting: 'OmniSplit',
    splitPoints: [48, 60, 72],
    splitCrossfade: 'Small',
    masterLevel: 0.85,
    masterCompThreshold: -14,
    masterCompRatio: 2.5,
  });
}

export const FACTORY_PROGRAMS: StageProgram[] = [];

export function cloneProgram(program: StageProgram): StageProgram {
  return JSON.parse(JSON.stringify(program)) as StageProgram;
}
