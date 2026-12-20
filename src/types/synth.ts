export type LayerId =
  | 'organA'
  | 'organB'
  | 'pianoA'
  | 'pianoB'
  | 'synthA'
  | 'synthB'
  | 'synthC';

export const ALL_LAYER_IDS: LayerId[] = [
  'organA',
  'organB',
  'pianoA',
  'pianoB',
  'synthA',
  'synthB',
  'synthC',
];

export type EngineType = 'organ' | 'piano' | 'synth';

export type MidiRoutingMode = 'OmniSplit' | 'MultitimbralPerLayer';

export type SplitCrossfade = 'Off' | 'Small' | 'Large';

export type LayerZone =
  | 'All'
  | 'Zone1'
  | 'Zone2'
  | 'Zone3'
  | 'Zone4'
  | 'Zone1-2'
  | 'Zone2-3'
  | 'Zone3-4';

export type OutputBus = '1-2' | '3-4';

export interface OrganParams {
  model: 'B3' | 'B3 Bass' | 'Vox' | 'Farfisa' | 'Pipe 1' | 'Pipe 2' | 'Pipe';
  drawbars: [number, number, number, number, number, number, number, number, number];
  percussion: 'Off' | '2nd' | '3rd';
  percFast: boolean;
  percSoft?: boolean;
  keyClick: number; // 0..1
  rotarySpeed: 'Stop' | 'Slow' | 'Fast';
  rotaryEnabled?: boolean;
  vibratoMode?: 'C1' | 'V1' | 'C2' | 'V2' | 'C3' | 'V3';
  vibratoOn?: boolean;
}

export type PianoCategory = 'Electric' | 'Upright' | 'Grand' | 'Clav' | 'Digital' | 'Misc';

export interface PianoParams {
  category?: PianoCategory;
  model:
    | 'Imperial Grand'
    | 'White Grand'
    | 'Studio Upright'
    | 'Rhodes EP'
    | 'Wurlitzer'
    | 'Clavinet'
    | 'Digital Piano';
  timbre: 'Soft' | 'Mid' | 'Bright';
  brightness: number; // 0..1
  stringResonance: number; // 0..1
  releaseNoise: number; // 0..1
  decay: number; // 0.3..4.5 sec
  softRelease?: boolean;
  unison?: number; // 0..3
  touch?: 'Light' | 'Medium' | 'Heavy';
  dynComp?: number; // 0..3
}

export interface SynthParams {
  waveform: 'Saw' | 'Supersaw' | 'Square' | 'Triangle' | 'FM Bell';
  sampleName?: string;
  cutoff: number; // 80..16000 Hz
  resonance: number; // 0.5..18
  envAmount: number; // 0..1
  detune: number; // 0..50 cents
  attack: number; // 0.002..2.0 s
  decay: number; // 0.05..3.0 s
  sustain: number; // 0..1
  release: number; // 0.03..4.0 s
  filterType?: 'LP24' | 'LP12' | 'BP12' | 'HP24';
  voiceMode?: 'Poly' | 'Mono' | 'Legato';
  vibrato?: 'Off' | 'Wheel' | 'Delay' | 'On';
  lfoWaveform?: 'Sine' | 'Triangle' | 'Square' | 'S&H';
  lfoDest?: 'Off' | 'Filter' | 'Pitch' | 'Both';
  lfoRate?: number; // 0.1..12 Hz
  lfoAmount?: number; // 0..1
  ampVelSens?: number; // 0..3
  glide?: number; // 0..1 portamento time
}

export interface LayerConfig {
  id: LayerId;
  label: string;
  shortLabel: string;
  engine: EngineType;
  midiChannel: number; // 1..7 in MultitimbralPerLayer
  enabled: boolean;
  level: number; // 0..1
  pan: number; // -1..1
  octave: number; // -2..2
  zone: LayerZone;
  outputBus: OutputBus;
  sustainEnabled?: boolean;
  pitchStickEnabled?: boolean;
  customInstrument?: {
    id: string;
    name: string;
    presetName?: string;
    format: 'sf2' | 'sf3' | 'sfz' | 'npno' | 'nsmp' | 'nsmp3' | 'nsmp4' | 'ns4p' | 'audio';
    fileName: string;
    zoneCount?: number;
  } | null;
  organ?: OrganParams;
  piano?: PianoParams;
  synth?: SynthParams;
}

export type Mod1Type = 'A-Pan' | 'Tremolo' | 'RingMod' | 'A-Wah' | 'Wah' | 'Pump';
export type Mod2Type = 'Phaser' | 'Flanger' | 'Chorus' | 'Vibe' | 'Ensemble' | 'Spin';
export type AmpModel = 'Small' | 'JC' | 'Twin' | 'ToRotary' | 'LP24' | 'HP24';
export type ReverbModel = 'Spring' | 'Booth' | 'Room' | 'Stage' | 'Hall' | 'Cathedral';

export interface FxRackParams {
  masterEnabled?: boolean;
  mod1: {
    enabled: boolean;
    type: Mod1Type;
    rate: number; // 0.1..12 Hz
    amount: number; // 0..1
    variation?: boolean;
  };
  mod2: {
    enabled: boolean;
    type: Mod2Type;
    rate: number; // 0.1..6 Hz
    depth: number; // 0..1
    mix: number; // 0..1
    variation?: boolean;
  };
  ampEq: {
    enabled: boolean;
    model: AmpModel;
    drive: number; // 0..1
    bass: number; // -12..12 dB
    mid: number; // -12..12 dB
    midFreq?: number; // 200..4000 Hz
    treble: number; // -12..12 dB
    variation?: boolean;
  };
  delay: {
    enabled: boolean;
    sync: boolean;
    division: '1/4' | '1/8' | '3/16' | '1/16';
    timeMs: number; // 40..1200
    feedback: number; // 0..0.85
    lpFilter: number; // 600..12000 Hz
    filterMode?: 'Off' | 'LP' | 'HP' | 'BP';
    analog?: boolean;
    pingPong: boolean;
    fbFx?: 'Off' | 'Ensemble' | 'Chorus' | 'Space';
    mix: number; // 0..1
  };
  reverb: {
    enabled: boolean;
    type: ReverbModel;
    size: number; // 0.2..1
    damp: number; // 0..1
    tone?: 'Normal' | 'Bright' | 'Dark';
    variation?: boolean;
    mix: number; // 0..1
  };
  comp?: {
    enabled: boolean;
    amount: number; // 0..1
    fast?: boolean;
  };
}

export interface StageProgram {
  id: string;
  slotIndex?: number; // 1..16 display slot in bank
  favorite?: boolean;
  name: string;
  category: string;
  description: string;
  bpm: number;
  scene: 1 | 2;
  midiRouting: MidiRoutingMode;
  splitPoints: [number, number, number]; // MIDI note numbers
  splitCrossfade: SplitCrossfade;
  masterLevel: number; // 0..1
  masterCompThreshold: number; // -36..0 dB
  masterCompRatio: number; // 1..12
  layers: Record<LayerId, LayerConfig>;
  fx: FxRackParams; // Default / fallback FX rack
  layerFx?: Record<LayerId, FxRackParams>; // 7 independent per-layer FX racks (effects-and-routing.md)
}

export interface Ns4ArchiveEntry {
  path: string;
  fileName: string;
  kind: 'program' | 'synth' | 'organ' | 'piano' | 'sample' | 'other';
  compressedSize: number;
  uncompressedSize: number;
  compressionMethod: number;
  localHeaderOffset: number;
}

export interface BinaryInspectionResult {
  fileName: string;
  fileSize: number;
  sha256: string;
  sha256Scope?: 'full' | 'sampled-header-tail';
  magicHex: string;
  detectedFormat: string;
  hexPreview: string[];
  extractedStrings: string[];
  entropyBitsPerByte: number;
  parsedPatch?: StageProgram | null;
  archiveEntries?: Ns4ArchiveEntry[];
  extractedPrograms?: StageProgram[];
  archiveSummary?: {
    totalEntries: number;
    programCount: number;
    synthPresetCount: number;
    organPresetCount: number;
    pianoSampleCount: number;
    synthSampleCount: number;
  };
}

export function cloneFxRack(fx: FxRackParams): FxRackParams {
  return JSON.parse(JSON.stringify(fx)) as FxRackParams;
}

export function getLayerFx(program: StageProgram, layerId: LayerId): FxRackParams {
  return program.layerFx?.[layerId] ?? program.fx;
}
