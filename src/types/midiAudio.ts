import panelLayoutJson from '../data/baked/panel_layout.json';

export type VelocityCurve = 'Linear' | 'Soft' | 'Hard' | 'Fixed';

export interface AudioSettings {
  outputDeviceId: string;
  sampleRate: number; // 0 = auto, 44100, 48000, 96000
  bufferSize: number; // 0 = auto, 64, 128, 256, 512, 1024 frames
  usbDirectMode: boolean; // Direct low-latency USB Audio streaming on Android / USB interfaces
  latencyMode: AudioContextLatencyCategory;
  masterTrimDb: number; // -24..+6
  stereoMode: 'Stereo' | 'Mono';
  limiterEnabled: boolean;
  velocityCurve: VelocityCurve;
  pitchBendRange: number; // 1..24 semitones
  disableModWheel: boolean;
  disablePitchBend: boolean;
  globalMidiChannel: number; // 0 = Omni, 1..16
  sustainPolarity: 'Normal' | 'Inverted';
  acceptProgramChange: boolean;
  midiThru: boolean;
  midiOutputId: string;
}

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  outputDeviceId: 'default',
  sampleRate: 0,
  bufferSize: 0,
  usbDirectMode: true,
  latencyMode: 'interactive',
  masterTrimDb: 0,
  stereoMode: 'Stereo',
  limiterEnabled: true,
  velocityCurve: 'Linear',
  pitchBendRange: 2,
  disableModWheel: false,
  disablePitchBend: false,
  globalMidiChannel: 0,
  sustainPolarity: 'Normal',
  acceptProgramChange: true,
  midiThru: false,
  midiOutputId: 'none',
};

export interface AudioDiagnostics {
  sinkIdSupported: boolean;
  actualSampleRate: number;
  baseLatencyMs: number;
  outputLatencyMs: number;
  maxChannelCount: number;
  state: AudioContextState | 'uninitialized';
  desktopRuntime?: boolean;
  asioDriverName?: string | null;
  asioBridgeSource?: string | null;
  asioStreamingActive?: boolean;
  androidUsbDeviceName?: string | null;
  androidDirectUsbActive?: boolean;
  androidBufferFrames?: number;
  androidUsbLatencyMs?: number;
  androidLowLatency?: boolean;
  androidProAudio?: boolean;
  usbAudioActive?: boolean;
}

export type MidiMessageType = 'cc' | 'note' | 'pb' | 'pc';
export type MidiControlBehavior = 'absolute' | 'relative' | 'toggle' | 'momentary';
export type MidiControlKind = 'continuous' | 'button' | 'drawbar' | 'encoder';
export type MidiControlSection = 'Performance' | 'Organ' | 'Piano' | 'Program' | 'Synth' | 'Effects';

export interface MidiControlDef {
  id: string;
  label: string;
  section: MidiControlSection;
  kind: MidiControlKind;
}

export interface MidiMapping {
  controlId: string;
  msgType: MidiMessageType;
  channel: number; // 0 = Omni, 1..16
  number: number; // 0..127
  min: number; // 0..1
  max: number; // 0..1
  invert: boolean;
  behavior: MidiControlBehavior;
}

export interface MidiEventLog {
  id: number;
  timestamp: string;
  deviceName: string;
  channel: number;
  summary: string;
  matchedControl?: string;
}

const KNOB_SPECS: Array<{ label: string; section: MidiControlSection; encoder?: boolean }> = [
  { label: 'Master Level', section: 'Performance' },
  { label: 'Rotary Drive', section: 'Organ' },
  { label: 'Piano Select Encoder', section: 'Piano', encoder: true },
  { label: 'Program Dial', section: 'Program', encoder: true },
  { label: 'Synth OLED Dial 1', section: 'Synth', encoder: true },
  { label: 'Synth OLED Dial 2', section: 'Synth', encoder: true },
  { label: 'Synth OLED Dial 3', section: 'Synth', encoder: true },
  { label: 'Arp Rate', section: 'Synth' },
  { label: 'Arp Range', section: 'Synth' },
  { label: 'Glide', section: 'Synth' },
  { label: 'LFO Amount', section: 'Synth' },
  { label: 'LFO Rate', section: 'Synth' },
  { label: 'Osc Detune', section: 'Synth' },
  { label: 'Osc Env / Decay', section: 'Synth' },
  { label: 'Filter Env Amount', section: 'Synth' },
  { label: 'Filter Cutoff', section: 'Synth' },
  { label: 'Filter Resonance', section: 'Synth' },
  { label: 'Mod 1 Rate', section: 'Effects' },
  { label: 'Mod 1 Amount', section: 'Effects' },
  { label: 'Mod 2 Rate', section: 'Effects' },
  { label: 'Mod 2 Mix', section: 'Effects' },
  { label: 'Amp Drive', section: 'Effects' },
  { label: 'EQ Mid Freq', section: 'Effects' },
  { label: 'EQ Bass', section: 'Effects' },
  { label: 'EQ Mid', section: 'Effects' },
  { label: 'EQ Treble', section: 'Effects' },
  { label: 'Delay Time', section: 'Effects' },
  { label: 'Delay Feedback', section: 'Effects' },
  { label: 'Delay Mix', section: 'Effects' },
  { label: 'Master Compressor', section: 'Effects' },
  { label: 'Reverb Mix', section: 'Effects' },
];

const FADER_LABELS = [
  { label: 'Organ A Level Fader', section: 'Organ' as MidiControlSection },
  { label: 'Organ B Level Fader', section: 'Organ' as MidiControlSection },
  { label: 'Piano A Level Fader', section: 'Piano' as MidiControlSection },
  { label: 'Piano B Level Fader', section: 'Piano' as MidiControlSection },
  { label: 'Synth A Level Fader', section: 'Synth' as MidiControlSection },
  { label: 'Synth B Level Fader', section: 'Synth' as MidiControlSection },
  { label: 'Synth C Level Fader', section: 'Synth' as MidiControlSection },
];

const DRAWBAR_LABELS = [
  "Drawbar 1 (16')",
  "Drawbar 2 (5 1/3')",
  "Drawbar 3 (8')",
  "Drawbar 4 (4')",
  "Drawbar 5 (2 2/3')",
  "Drawbar 6 (2')",
  "Drawbar 7 (1 3/5')",
  "Drawbar 8 (1 1/3')",
  "Drawbar 9 (1')",
];

const BUTTON_LABEL_OVERRIDES: Record<number, { label: string; section: MidiControlSection }> = {
  0: { label: 'Rotary Organ Select', section: 'Organ' },
  1: { label: 'Rotary Stop Mode', section: 'Organ' },
  2: { label: 'Rotary Slow / Fast', section: 'Organ' },
  3: { label: 'Organ Section On', section: 'Organ' },
  4: { label: 'Organ Layer A', section: 'Organ' },
  5: { label: 'Organ Layer B', section: 'Organ' },
  6: { label: 'Organ Preset', section: 'Organ' },
  7: { label: 'Organ Octave Down', section: 'Organ' },
  8: { label: 'Organ Octave Up', section: 'Organ' },
  9: { label: 'Organ Model', section: 'Organ' },
  10: { label: 'Organ Vib/Chorus Mode', section: 'Organ' },
  11: { label: 'Organ Vib/Chorus On', section: 'Organ' },
  12: { label: 'Percussion Soft', section: 'Organ' },
  13: { label: 'Percussion Fast', section: 'Organ' },
  14: { label: 'Percussion 3rd Harmonic', section: 'Organ' },
  15: { label: 'Percussion On', section: 'Organ' },
  16: { label: 'Piano Section On', section: 'Piano' },
  17: { label: 'Piano Layer A', section: 'Piano' },
  18: { label: 'Piano Layer B', section: 'Piano' },
  19: { label: 'Piano Timbre', section: 'Piano' },
  20: { label: 'Piano Octave Down', section: 'Piano' },
  21: { label: 'Piano Octave Up', section: 'Piano' },
  22: { label: 'Piano Acoustics / String Res', section: 'Piano' },
  23: { label: 'Piano Unison', section: 'Piano' },
  24: { label: 'Piano KB Touch', section: 'Piano' },
  25: { label: 'Piano Dyn Comp', section: 'Piano' },
  26: { label: 'Piano Category', section: 'Piano' },
  27: { label: 'Morph Wheel', section: 'Program' },
  28: { label: 'Morph Aftertouch', section: 'Program' },
  29: { label: 'Morph Control Pedal', section: 'Program' },
  30: { label: 'Split Enable', section: 'Program' },
  31: { label: 'Master Clock / Tap', section: 'Program' },
  32: { label: 'Transpose Enable', section: 'Program' },
  33: { label: 'Store Program', section: 'Program' },
  34: { label: 'Program List View', section: 'Program' },
  35: { label: 'Monitor View', section: 'Program' },
  36: { label: 'Live Mode', section: 'Program' },
  37: { label: 'Layer Scene I/II', section: 'Program' },
  38: { label: 'Preset Library Organ', section: 'Program' },
  39: { label: 'Preset Library Piano', section: 'Program' },
  40: { label: 'Preset Library Synth', section: 'Program' },
  41: { label: 'Program 1', section: 'Program' },
  42: { label: 'Program 2', section: 'Program' },
  43: { label: 'Program 3', section: 'Program' },
  44: { label: 'Program 4', section: 'Program' },
  45: { label: 'Program 5', section: 'Program' },
  46: { label: 'Program 6', section: 'Program' },
  47: { label: 'Program 7', section: 'Program' },
  48: { label: 'Program 8', section: 'Program' },
  49: { label: 'Solo Layer', section: 'Program' },
  50: { label: 'Undo', section: 'Program' },
  51: { label: 'Section Edit', section: 'Program' },
  52: { label: 'Copy / Paste', section: 'Program' },
  53: { label: 'Shift / Exit', section: 'Program' },
  54: { label: 'Synth Section On', section: 'Synth' },
  55: { label: 'Synth Layer A', section: 'Synth' },
  56: { label: 'Synth Layer B', section: 'Synth' },
  57: { label: 'Synth Layer C', section: 'Synth' },
  58: { label: 'Synth KB Hold', section: 'Synth' },
  59: { label: 'Arpeggiator Run', section: 'Synth' },
  60: { label: 'Synth Octave Down', section: 'Synth' },
  61: { label: 'Synth Octave Up', section: 'Synth' },
  62: { label: 'Synth Mode (Ana/Smp)', section: 'Synth' },
  63: { label: 'Keep Exits', section: 'Synth' },
  64: { label: 'Arp Mode', section: 'Synth' },
  65: { label: 'Arp Sync', section: 'Synth' },
  66: { label: 'Voice Mode (Poly/Mono/Leg)', section: 'Synth' },
  67: { label: 'Synth Vibrato Mode', section: 'Synth' },
  68: { label: 'Synth Vibrato Menu', section: 'Synth' },
  69: { label: 'LFO Waveform', section: 'Synth' },
  70: { label: 'LFO Destination', section: 'Synth' },
  71: { label: 'Osc Pitch Mod', section: 'Synth' },
  72: { label: 'Osc Env', section: 'Synth' },
  73: { label: 'Filter Type', section: 'Synth' },
  74: { label: 'Filter Env Velocity', section: 'Synth' },
  75: { label: 'Filter Drive / KB Track', section: 'Synth' },
  76: { label: 'Amp Env Velocity', section: 'Synth' },
  77: { label: 'Synth Unison', section: 'Synth' },
  78: { label: 'Effects Master On', section: 'Effects' },
  79: { label: 'FX Focus: Organ', section: 'Effects' },
  80: { label: 'FX Focus: Piano', section: 'Effects' },
  81: { label: 'FX Focus: Synth', section: 'Effects' },
  82: { label: 'Effects Shift / Variation', section: 'Effects' },
  83: { label: 'FX Mod 1 Type', section: 'Effects' },
  84: { label: 'FX Mod 1 On', section: 'Effects' },
  85: { label: 'FX Mod 2 Type', section: 'Effects' },
  86: { label: 'FX Mod 2 On', section: 'Effects' },
  87: { label: 'FX Amp / EQ Model', section: 'Effects' },
  88: { label: 'FX Amp / EQ On', section: 'Effects' },
  89: { label: 'FX Delay Feedback FX', section: 'Effects' },
  90: { label: 'FX Delay Tap Tempo', section: 'Effects' },
  91: { label: 'FX Delay Filter Mode', section: 'Effects' },
  92: { label: 'FX Delay On', section: 'Effects' },
  93: { label: 'Compressor On', section: 'Effects' },
  94: { label: 'FX Reverb Tone', section: 'Effects' },
  95: { label: 'FX Reverb Type', section: 'Effects' },
  96: { label: 'FX Reverb On', section: 'Effects' },
};

interface LayoutLike {
  buttons: Array<{ index: number; x: number }>;
  knobs: Array<{ index: number; encoder: boolean }>;
}

const LAYOUT = panelLayoutJson as unknown as LayoutLike;

function inferSectionFromX(x: number): MidiControlSection {
  if (x < 0.09) return 'Performance';
  if (x < 0.28) return 'Organ';
  if (x < 0.375) return 'Piano';
  if (x < 0.502) return 'Program';
  if (x < 0.752) return 'Synth';
  return 'Effects';
}

export const ALL_MIDI_CONTROLS: MidiControlDef[] = [
  { id: 'wheel:pitch', label: 'Pitch Stick', section: 'Performance', kind: 'continuous' },
  { id: 'wheel:mod', label: 'Mod Wheel', section: 'Performance', kind: 'continuous' },
  { id: 'pedal:sustain', label: 'Sustain Pedal', section: 'Performance', kind: 'button' },
  { id: 'view:module-prev', label: 'Módulo Anterior (◀)', section: 'Performance', kind: 'button' },
  { id: 'view:module-next', label: 'Próximo Módulo (▶)', section: 'Performance', kind: 'button' },
  { id: 'view:module-full', label: 'Painel Completo / Módulos', section: 'Performance', kind: 'button' },
  { id: 'view:module-org', label: 'Ir para Módulo: ORGAN', section: 'Performance', kind: 'button' },
  { id: 'view:module-pno', label: 'Ir para Módulo: PIANO+PROGRAM', section: 'Performance', kind: 'button' },
  { id: 'view:module-syn', label: 'Ir para Módulo: SYNTH', section: 'Performance', kind: 'button' },
  { id: 'view:module-fx', label: 'Ir para Módulo: LAYER EFFECTS', section: 'Performance', kind: 'button' },
  { id: 'view:module-org-pno-prg', label: 'Tema Ampliado: ORGAN + PIANO + PROGRAM', section: 'Performance', kind: 'button' },
  { id: 'view:module-syn-fx', label: 'Tema Ampliado: SYNTH + LAYER EFFECT', section: 'Performance', kind: 'button' },
  ...FADER_LABELS.map((f, i) => ({
    id: `fader:${i}`,
    label: f.label,
    section: f.section,
    kind: 'continuous' as MidiControlKind,
  })),
  ...DRAWBAR_LABELS.map((label, i) => ({
    id: `drawbar:${i}`,
    label,
    section: 'Organ' as MidiControlSection,
    kind: 'drawbar' as MidiControlKind,
  })),
  ...KNOB_SPECS.map((k, i) => ({
    id: `knob:${i}`,
    label: k.label,
    section: k.section,
    kind: (k.encoder ? 'encoder' : 'continuous') as MidiControlKind,
  })),
  ...LAYOUT.buttons.map((b) => {
    const ov = BUTTON_LABEL_OVERRIDES[b.index];
    return {
      id: `btn:${b.index}`,
      label: ov?.label ?? `Hardware Button #${b.index}`,
      section: ov?.section ?? inferSectionFromX(b.x),
      kind: 'button' as MidiControlKind,
    };
  }),
];

export const MIDI_CONTROL_BY_ID: Record<string, MidiControlDef> = Object.fromEntries(
  ALL_MIDI_CONTROLS.map((c) => [c.id, c])
);

export const DEFAULT_MIDI_MAPPINGS: MidiMapping[] = [
  { controlId: 'wheel:pitch', msgType: 'pb', channel: 0, number: 0, min: 0, max: 1, invert: false, behavior: 'absolute' },
  { controlId: 'wheel:mod', msgType: 'cc', channel: 0, number: 1, min: 0, max: 1, invert: false, behavior: 'absolute' },
  { controlId: 'pedal:sustain', msgType: 'cc', channel: 0, number: 64, min: 0, max: 1, invert: false, behavior: 'momentary' },
  { controlId: 'knob:0', msgType: 'cc', channel: 0, number: 7, min: 0, max: 1, invert: false, behavior: 'absolute' },
  { controlId: 'knob:15', msgType: 'cc', channel: 0, number: 74, min: 0, max: 1, invert: false, behavior: 'absolute' },
  { controlId: 'knob:16', msgType: 'cc', channel: 0, number: 71, min: 0, max: 1, invert: false, behavior: 'absolute' },
  { controlId: 'knob:30', msgType: 'cc', channel: 0, number: 91, min: 0, max: 1, invert: false, behavior: 'absolute' },
  { controlId: 'knob:28', msgType: 'cc', channel: 0, number: 94, min: 0, max: 1, invert: false, behavior: 'absolute' },
  { controlId: 'drawbar:0', msgType: 'cc', channel: 0, number: 12, min: 0, max: 1, invert: false, behavior: 'absolute' },
  { controlId: 'drawbar:1', msgType: 'cc', channel: 0, number: 13, min: 0, max: 1, invert: false, behavior: 'absolute' },
  { controlId: 'drawbar:2', msgType: 'cc', channel: 0, number: 14, min: 0, max: 1, invert: false, behavior: 'absolute' },
  { controlId: 'drawbar:3', msgType: 'cc', channel: 0, number: 15, min: 0, max: 1, invert: false, behavior: 'absolute' },
  { controlId: 'drawbar:4', msgType: 'cc', channel: 0, number: 16, min: 0, max: 1, invert: false, behavior: 'absolute' },
  { controlId: 'drawbar:5', msgType: 'cc', channel: 0, number: 17, min: 0, max: 1, invert: false, behavior: 'absolute' },
  { controlId: 'drawbar:6', msgType: 'cc', channel: 0, number: 18, min: 0, max: 1, invert: false, behavior: 'absolute' },
  { controlId: 'drawbar:7', msgType: 'cc', channel: 0, number: 19, min: 0, max: 1, invert: false, behavior: 'absolute' },
  { controlId: 'drawbar:8', msgType: 'cc', channel: 0, number: 20, min: 0, max: 1, invert: false, behavior: 'absolute' },
  { controlId: 'btn:2', msgType: 'cc', channel: 0, number: 82, min: 0, max: 1, invert: false, behavior: 'toggle' },
];

export function formatMidiMappingBadge(m: MidiMapping): string {
  const ch = m.channel === 0 ? 'Omni' : `Ch${m.channel}`;
  if (m.msgType === 'pb') return `PitchBend (${ch})`;
  if (m.msgType === 'pc') return `PC #${m.number} (${ch})`;
  if (m.msgType === 'note') return `Note ${m.number} (${ch})`;
  return `CC ${m.number} (${ch})`;
}
