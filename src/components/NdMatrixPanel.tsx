import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import panelLayoutJson from '../data/baked/panel_layout.json';
import panelSpritesJson from '../data/baked/panel_sprites.json';
import panelSpritesNordJson from '../data/baked/panel_sprites_nord.json';
import {
  ALL_LAYER_IDS,
  AmpModel,
  FxRackParams,
  LayerConfig,
  LayerId,
  LayerZone,
  Mod1Type,
  Mod2Type,
  OrganParams,
  PianoCategory,
  PianoParams,
  ReverbModel,
  SplitCrossfade,
  StageProgram,
  SynthParams,
  getLayerFx,
} from '../types/synth';
import { StageAudioEngine } from '../audio/StageAudioEngine';
import { ParsedInstrumentPreset } from '../audio/sampleFormats';
import {
  ButtonStyleMode,
  PANEL_THEME_META,
  PanelColorTheme,
} from '../utils/nordThemePlate';
import { PanelViewPreset } from './BottomBar';
import { MIDI_CONTROL_BY_ID, MidiControlBehavior, MidiMapping } from '../types/midiAudio';
import { MidiContextMenu, buildDefaultBehaviorForControl } from './MidiContextMenu';
import { detectConstrainedRenderEnv, diffActiveNotes } from '../utils/performanceHelpers';

export type BayFocusMode = 'fit' | 'org' | 'pno_prg' | 'syn' | 'fx' | 'org_pno_prg' | 'syn_fx';
export type PanelLayoutMode = 'wide' | 'stacked';

interface BakedRect {
  x: number;
  y: number;
  w: number;
  h: number;
  px: [number, number, number, number];
}

interface BakedKnob extends BakedRect {
  index: number;
  encoder: boolean;
  default_value: number;
}

interface BakedButton extends BakedRect {
  index: number;
  variant: 'black' | 'grey' | 'red' | 'accent';
  vertical: boolean;
  toggle_led?: string | null;
  toggle_pair?: string | null;
  cycle_leds?: string | null;
  allow_off?: boolean;
  cycle_3?: string | null;
  prog_btn?: number | null;
  split_btn?: boolean;
  fx_focus?: string | null;
  cycle_btn?: string | null;
}

interface BakedLed extends BakedRect {
  index: number;
  id?: string | null;
  on: boolean;
  color: string;
  prog_led?: number | null;
  split: boolean;
}

interface BakedTri extends BakedRect {
  index: number;
  group: string;
  tri_idx: number;
  count: number;
  dir: 'left' | 'right' | 'up' | 'down';
  on: boolean;
}

interface BakedKey extends BakedRect {
  midi: number;
  black: boolean;
}

interface BakedPanelLayout {
  chassis_px: { width: number; height: number };
  bays: Record<string, BakedRect>;
  knobs: BakedKnob[];
  buttons: BakedButton[];
  faders: Array<BakedRect & { index: number }>;
  fader_ladders: BakedRect[][];
  drawbars: Array<BakedRect & { index: number }>;
  drawbar_ladders: BakedRect[][];
  leds: BakedLed[];
  tris: BakedTri[];
  oleds: Record<string, BakedRect>;
  wheels: Record<string, BakedRect>;
  keys: BakedKey[];
}

interface SpriteEntry {
  px: [number, number, number, number];
}

interface PanelSpritesManifest {
  atlas_px: [number, number];
  sprites: Record<string, SpriteEntry>;
}

const LAYOUT = panelLayoutJson as unknown as BakedPanelLayout;
const SPRITES = panelSpritesJson as unknown as PanelSpritesManifest;
const SPRITES_NORD = panelSpritesNordJson as unknown as PanelSpritesManifest;

const SORTED_FADER_LADDERS = LAYOUT.fader_ladders.map((rawSegs) =>
  [...rawSegs].sort((a, b) => b.y + b.h * 0.5 - (a.y + a.h * 0.5))
);
const SORTED_DRAWBAR_LADDERS = LAYOUT.drawbar_ladders.map((rawSegs) =>
  [...rawSegs].sort((a, b) => a.y + a.h * 0.5 - (a.y + a.h * 0.5))
);

// Precomputed O(log N) / O(1) keybed lookup structures for ultra-low-latency mobile touch glissando
const BLACK_KEYS_SORTED: BakedKey[] = LAYOUT.keys
  .filter((k) => k.black)
  .sort((a, b) => a.x - b.x);
const WHITE_KEYS_SORTED: BakedKey[] = LAYOUT.keys
  .filter((k) => !k.black)
  .sort((a, b) => a.x - b.x);
const LED_INDEX_BY_ID = new Map<string, number>();
LAYOUT.leds.forEach((l) => {
  if (l.id) LED_INDEX_BY_ID.set(l.id, l.index);
});
const KNOB_BY_INDEX = new Map<number, BakedKnob>();
LAYOUT.knobs.forEach((k) => KNOB_BY_INDEX.set(k.index, k));
const BUTTON_BY_INDEX = new Map<number, BakedButton>();
LAYOUT.buttons.forEach((b) => BUTTON_BY_INDEX.set(b.index, b));

const KEY_BY_MIDI = new Map<number, BakedKey>();
const WHITE_OVERLAPPING_BLACKS = new Map<number, BakedKey[]>();
LAYOUT.keys.forEach((k) => KEY_BY_MIDI.set(k.midi, k));
WHITE_KEYS_SORTED.forEach((w) => {
  const overlapping = BLACK_KEYS_SORTED.filter(
    (b) => b.x < w.x + w.w && b.x + b.w > w.x && b.y < w.y + w.h && b.y + b.h > w.y
  );
  if (overlapping.length > 0) WHITE_OVERLAPPING_BLACKS.set(w.midi, overlapping);
});

const CHASSIS_W = LAYOUT.chassis_px.width; // 2632
const CHASSIS_H = LAYOUT.chassis_px.height; // 650

const SPLIT_X_PX = 1323;
const DECK_TOP_PX = 12;
const DECK_BOTTOM_PX = 405;
const DECK_CROP_X = 148;
const DECK_CROP_R = 2608;
const STACK_W = 1323;
const ROW1_H = 405;
const STACK_DIV_H = 4;
const ROW2_SRC_TOP = 15;
const ROW2_H = DECK_BOTTOM_PX - ROW2_SRC_TOP; // 390
const ROW2_TOP = ROW1_H + STACK_DIV_H; // 409
const ROW2_LEFT_CHEEK = 14;
const KEY_TOP = ROW2_TOP + ROW2_H + STACK_DIV_H; // 803
const KEY_SRC_H = CHASSIS_H - DECK_BOTTOM_PX; // 245
const KEY_H = 152;
const STACK_H = KEY_TOP + KEY_H; // 955

const RUNTIME_ASSET_BUST = 'v4';
const FLANK_RED_TEXTURE_URL = '/assets/aistudio/Nord_Stage_6_-_Name-Nord_Stage_6_de770c86.PNG';
const SPRITES_NORD_URL = `/assets/baked/panel_sprites_nord.png?v=${RUNTIME_ASSET_BUST}`;
const SPRITES_SLATE_URL = `/assets/baked/panel_sprites_2x.png?v=${RUNTIME_ASSET_BUST}`;

const ORGAN_KB_ZONE_LEDS = [16, 17, 18, 19];
const PIANO_KB_ZONE_LEDS = [37, 38, 39, 40];
const SYNTH_KB_ZONE_LEDS = [92, 93, 94, 95];
const SPLIT_COUNT_LEDS = [53, 54, 55];
const KEYBED_SPLIT_LEDS = [187, 188, 189, 190, 191, 192, 193, 194, 195, 196];
const PROG_SLOT_LEDS = [68, 69, 70, 71, 72, 73, 74, 75];
const SPLIT_ANCHORS = [36, 41, 48, 53, 60, 65, 72, 77, 84, 89];

const ZONES: LayerZone[] = ['All', 'Zone1', 'Zone2', 'Zone3', 'Zone4', 'Zone1-2', 'Zone2-3', 'Zone3-4'];
const DRAWBAR_WHITE = [false, false, true, true, false, true, false, false, true];

const KEYBOARD_MAP: Record<string, number> = {
  z: 0, s: 1, x: 2, d: 3, c: 4, v: 5, g: 6, b: 7, h: 8, n: 9, j: 10, m: 11,
  q: 12, '2': 13, w: 14, '3': 15, e: 16, r: 17, '5': 18, t: 19, '6': 20, y: 21, '7': 22, u: 23,
  i: 24, '9': 25, o: 26, '0': 27, p: 28,
};

const MODULE_CROPS: Record<Exclude<BayFocusMode, 'fit'>, { leftPx: number; rightPx: number }> = {
  org: { leftPx: 165, rightPx: 745 },
  pno_prg: { leftPx: 745, rightPx: 1323 },
  syn: { leftPx: 1323, rightPx: 1985 },
  fx: { leftPx: 1985, rightPx: 2571 },
  org_pno_prg: { leftPx: 165, rightPx: 1323 },
  syn_fx: { leftPx: 1323, rightPx: 2571 },
};

const BAY_META: Array<{ focus: Exclude<BayFocusMode, 'fit'>; key: string; label: string; color: string }> = [
  { focus: 'org', key: 'bay-organ', label: 'ORGAN', color: '#F0A63C' },
  { focus: 'pno_prg', key: 'bay-piano', label: 'PIANO+PROGRAM', color: '#2FD0B8' },
  { focus: 'pno_prg', key: 'bay-program', label: 'PIANO+PROGRAM', color: '#35E0E8' },
  { focus: 'syn', key: 'bay-synth', label: 'SYNTH', color: '#9A87FF' },
  { focus: 'fx', key: 'bay-fx', label: 'LAYER EFFECTS', color: '#4CB0FF' },
];

const KNOB_LABELS = [
  'Master Level',
  'Rotary Drive',
  'Piano Select Encoder',
  'Program Dial',
  'Synth OLED Dial 1',
  'Synth OLED Dial 2',
  'Synth OLED Dial 3',
  'Arp Rate',
  'Arp Range',
  'Glide',
  'LFO Amount',
  'LFO Rate',
  'Osc Detune',
  'Osc Env / Decay',
  'Filter Env Amount',
  'Filter Cutoff',
  'Filter Resonance',
  'Mod 1 Rate',
  'Mod 1 Amount',
  'Mod 2 Rate',
  'Mod 2 Mix',
  'Amp Drive',
  'EQ Mid Freq',
  'EQ Bass',
  'EQ Mid',
  'EQ Treble',
  'Delay Time',
  'Delay Feedback',
  'Delay Mix',
  'Master Compressor',
  'Reverb Mix',
];

const ORGAN_MODELS_CYCLE: OrganParams['model'][] = ['Farfisa', 'Vox', 'B3', 'Pipe 1', 'Pipe 2', 'B3 Bass'];
const PNO_CATEGORY_CYCLE: PianoCategory[] = ['Electric', 'Upright', 'Grand', 'Clav', 'Digital', 'Misc'];
const PNO_CATEGORY_DEFAULT_MODEL: Record<PianoCategory, PianoParams['model']> = {
  Electric: 'Rhodes EP',
  Upright: 'Studio Upright',
  Grand: 'White Grand',
  Clav: 'Clavinet',
  Digital: 'Digital Piano',
  Misc: 'Digital Piano',
};

function inferPianoCategoryFromModel(model?: PianoParams['model']): PianoCategory {
  if (model === 'Rhodes EP' || model === 'Wurlitzer') return 'Electric';
  if (model === 'Studio Upright') return 'Upright';
  if (model === 'Imperial Grand' || model === 'White Grand') return 'Grand';
  if (model === 'Clavinet') return 'Clav';
  if (model === 'Digital Piano') return 'Digital';
  return 'Grand';
}

function inferPianoCategoryFromPreset(
  preset?: { name?: string; presetName?: string; fileName?: string; bankLabel?: string } | null
): PianoCategory | null {
  if (!preset) return null;
  const text = [preset.name, preset.presetName, preset.fileName, preset.bankLabel]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  if (!text) return null;
  if (/\b(ep|e-piano|epiano|rhodes|wurli|wurlitzer|electric|suitcase|sparkletop|dyno|tine|mark\s?[iv12]+|mk\s?[iv12]+)\b/.test(text)) {
    return 'Electric';
  }
  if (/\b(upright|bambino|amber|blue\s*swede|mellow\s*upright|black\s*upright|saloon|honky|rain)\b/.test(text)) {
    return 'Upright';
  }
  if (/\b(grand|imperial|white|velvet|royal|lady|silver|italian|concert|studio\s*grand|bosen|steinway|fazioli|yamaha\s*c\d*)\b/.test(text)) {
    return 'Grand';
  }
  if (/\b(clav|clavinet|harpsi|harpsichord|spinet)\b/.test(text)) {
    return 'Clav';
  }
  if (/\b(digital|dx\d*|fm\b|m1\b|cp\s?70|cp\s?80|digi)\b/.test(text)) {
    return 'Digital';
  }
  if (/\b(misc|marimba|vibra|celesta|accordion|layered)\b/.test(text)) {
    return 'Misc';
  }
  return null;
}

function resolvePianoCategoryIndex(layer: LayerConfig): number {
  const explicit = layer.piano?.category;
  if (explicit) {
    const idx = PNO_CATEGORY_CYCLE.indexOf(explicit);
    if (idx >= 0) return idx;
  }
  const fromPreset = inferPianoCategoryFromPreset(layer.customInstrument);
  if (fromPreset) {
    return PNO_CATEGORY_CYCLE.indexOf(fromPreset);
  }
  return PNO_CATEGORY_CYCLE.indexOf(inferPianoCategoryFromModel(layer.piano?.model));
}

const MOD1_CYCLE: Mod1Type[] = ['RingMod', 'Tremolo', 'A-Pan', 'A-Wah', 'Wah', 'Pump'];
const MOD2_CYCLE: Mod2Type[] = ['Chorus', 'Flanger', 'Phaser', 'Vibe', 'Ensemble', 'Spin'];
const AMP_CYCLE: AmpModel[] = ['Small', 'JC', 'Twin', 'ToRotary', 'LP24', 'HP24'];
const REVERB_CYCLE: ReverbModel[] = ['Room', 'Booth', 'Spring', 'Stage', 'Hall', 'Cathedral'];
const ORG_VIB_MODES: NonNullable<OrganParams['vibratoMode']>[] = ['C2', 'V3', 'C3', 'V2', 'C1', 'V1'];

const ORG_DRAWBAR_PRESETS: Array<{ name: string; bars: OrganParams['drawbars']; perc?: OrganParams['percussion'] }> = [
  { name: 'GOSPEL 888000008', bars: [8, 8, 8, 0, 0, 0, 0, 0, 8], perc: '3rd' },
  { name: 'JAZZ 888000000', bars: [8, 8, 8, 0, 0, 0, 0, 0, 0], perc: '3rd' },
  { name: 'FULL 888888888', bars: [8, 8, 8, 8, 8, 8, 8, 8, 8], perc: 'Off' },
  { name: 'SQUAB 808000008', bars: [8, 0, 8, 0, 0, 0, 0, 0, 8], perc: '2nd' },
  { name: 'WARM 008642000', bars: [0, 0, 8, 6, 4, 2, 0, 0, 0], perc: 'Off' },
];

const ORG_LIB_PRESETS: Array<{ name: string; patch: Partial<OrganParams> }> = [
  { name: 'B3 Gospel', patch: { model: 'B3', drawbars: [8, 8, 8, 0, 0, 0, 0, 0, 8], percussion: '3rd', percFast: true, rotarySpeed: 'Fast', rotaryEnabled: true, vibratoOn: true, vibratoMode: 'C3' } },
  { name: 'B3 Jazz Quartet', patch: { model: 'B3', drawbars: [8, 8, 8, 0, 0, 0, 0, 0, 0], percussion: '3rd', percFast: true, percSoft: true, rotarySpeed: 'Slow', rotaryEnabled: true, vibratoOn: false } },
  { name: 'Vox Continental', patch: { model: 'Vox', drawbars: [4, 0, 8, 6, 0, 5, 0, 3, 4], percussion: 'Off', rotarySpeed: 'Stop', rotaryEnabled: false, vibratoOn: true, vibratoMode: 'V2' } },
  { name: 'Farfisa Compact', patch: { model: 'Farfisa', drawbars: [0, 0, 8, 8, 6, 6, 0, 4, 2], percussion: '2nd', percFast: true, rotarySpeed: 'Slow', rotaryEnabled: true, vibratoOn: true, vibratoMode: 'V3' } },
  { name: 'Cathedral Pipe', patch: { model: 'Pipe 1', drawbars: [8, 6, 8, 6, 4, 6, 4, 2, 6], percussion: 'Off', rotarySpeed: 'Stop', rotaryEnabled: false, vibratoOn: false } },
];

interface NdMatrixPanelProps {
  program: StageProgram;
  programs: StageProgram[];
  selectedProgramId: string;
  audioEngine: StageAudioEngine;
  audioActive: boolean;
  viewPreset: PanelViewPreset;
  showKeybed: boolean;
  buttonStyle: ButtonStyleMode;
  zoomScale: number;
  textScale: number;
  panelTheme: PanelColorTheme;
  bayFocus: BayFocusMode;
  activeOrganLayer: 'organA' | 'organB';
  activePianoLayer: 'pianoA' | 'pianoB';
  activeSynthLayer: 'synthA' | 'synthB' | 'synthC';
  fxFocusLayer: LayerId;
  transposeSemitones: number;
  activeNotes?: Set<number>;
  subscribeActiveNotes?: (listener: (notes: Set<number>) => void) => () => void;
  onSelectOrganLayer: (id: 'organA' | 'organB') => void;
  onSelectPianoLayer: (id: 'pianoA' | 'pianoB') => void;
  onSelectSynthLayer: (id: 'synthA' | 'synthB' | 'synthC') => void;
  onSelectFxFocusLayer: (id: LayerId) => void;
  onChangeTranspose: (next: number) => void;
  onSelectViewPreset: (preset: PanelViewPreset) => void;
  onToggleKeybed: () => void;
  onSelectProgram: (id: string) => void;
  onSelectBayFocus: (focus: BayFocusMode) => void;
  onStepModule?: (dir: -1 | 1) => void;
  onChangeZoomFactor: (factor: number) => void;
  onParamHint: (hint: string | null) => void;
  onPanic: () => void;
  onChangeScene: (scene: 1 | 2) => void;
  onChangeBpm: (bpm: number) => void;
  onChangeMasterLevel: (level: number) => void;
  onChangeCrossfade: (cf: SplitCrossfade) => void;
  onUpdateLayer: (id: LayerId, patch: Partial<LayerConfig>) => void;
  onUpdateOrgan: (id: 'organA' | 'organB', patch: Partial<OrganParams>) => void;
  onUpdatePiano: (id: 'pianoA' | 'pianoB', patch: Partial<PianoParams>) => void;
  onUpdateSynth: (id: 'synthA' | 'synthB' | 'synthC', patch: Partial<SynthParams>) => void;
  onUpdateFx: <K extends keyof FxRackParams>(
    layerId: LayerId,
    section: K,
    patch: Partial<FxRackParams[K]>
  ) => void;
  onUpdateMasterComp: (patch: { masterCompThreshold?: number; masterCompRatio?: number }) => void;
  onNoteOn: (midi: number, velocity?: number) => void;
  onNoteOff: (midi: number) => void;
  onToggleSustain: (down: boolean) => void;
  onExportPatch: () => void;
  onSaveToSlot?: () => void;
  onUndoProgram?: () => void;
  midiLearnActive?: boolean;
  armedMidiControlId?: string | null;
  mappedControlIds?: Set<string>;
  midiMappings?: MidiMapping[];
  onArmMidiControl?: (controlId: string) => void;
  onUpsertMidiMapping?: (mapping: MidiMapping) => void;
  onRemoveMidiMapping?: (controlId: string) => void;
  onRegisterMidiExecutor?: (
    executor: (
      controlId: string,
      normalizedValue: number,
      isTrigger: boolean,
      deltaSteps?: number,
      behavior?: MidiControlBehavior
    ) => void
  ) => void;
}

interface MappedBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

function projectLogicalRect(
  nx: number,
  ny: number,
  nw: number,
  nh: number,
  stacked: boolean
): MappedBox {
  const px = nx * CHASSIS_W;
  const py = ny * CHASSIS_H;
  const pw = nw * CHASSIS_W;
  const ph = nh * CHASSIS_H;

  if (!stacked) {
    return { left: px, top: py, width: pw, height: ph };
  }

  const cy = py + ph * 0.5;
  if (cy >= DECK_BOTTOM_PX) {
    const kx = STACK_W / CHASSIS_W;
    const ky = KEY_H / KEY_SRC_H;
    return {
      left: px * kx,
      top: KEY_TOP + (py - DECK_BOTTOM_PX) * ky,
      width: pw * kx,
      height: ph * ky,
    };
  }

  const cx = px + pw * 0.5;
  if (cx < SPLIT_X_PX) {
    return { left: px, top: py, width: pw, height: ph };
  }

  return {
    left: ROW2_LEFT_CHEEK + (px - SPLIT_X_PX),
    top: ROW2_TOP + (py - ROW2_SRC_TOP),
    width: pw,
    height: ph,
  };
}

function spriteBgStyle(
  spritesUrl: string,
  manifest: PanelSpritesManifest,
  name: string,
  targetW: number,
  targetH: number
): React.CSSProperties {
  const entry = manifest.sprites[name];
  if (!entry) return {};
  const [atlasW, atlasH] = manifest.atlas_px;
  const [sx, sy, sw, sh] = entry.px;
  const kx = targetW / sw;
  const ky = targetH / sh;
  return {
    backgroundImage: `url(${spritesUrl})`,
    backgroundRepeat: 'no-repeat',
    backgroundSize: `${atlasW * kx}px ${atlasH * ky}px`,
    backgroundPosition: `${-sx * kx}px ${-sy * ky}px`,
  };
}

function zoneLits(zone: LayerZone): [boolean, boolean, boolean, boolean] {
  return [
    zone === 'All' || zone === 'Zone1' || zone === 'Zone1-2',
    zone === 'All' || zone === 'Zone2' || zone === 'Zone1-2' || zone === 'Zone2-3',
    zone === 'All' || zone === 'Zone3' || zone === 'Zone2-3' || zone === 'Zone3-4',
    zone === 'All' || zone === 'Zone4' || zone === 'Zone3-4',
  ];
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function filterCurvePath(cutoff: number, resonance: number): string {
  const normCut = clamp(Math.log(Math.max(80, cutoff) / 80) / Math.log(16000 / 80), 0.08, 0.92);
  const resBump = clamp((resonance - 0.5) / 17.5, 0, 1) * 11;
  const cx = 14 + normCut * 84;
  const peakY = 26 - resBump;
  return `M 10 26 L ${Math.max(12, cx - 12)} 26 Q ${cx} ${peakY} ${Math.min(114, cx + 10)} 36 L 118 42`;
}

interface KeybedOverlaysLayerProps {
  showKeysNow: boolean;
  activeNotes?: Set<number>;
  subscribeActiveNotes?: (listener: (notes: Set<number>) => void) => () => void;
  midiLedRef: React.RefObject<HTMLDivElement | null>;
  midiLedColorRef: React.MutableRefObject<string>;
  mapRect: (nx: number, ny: number, nw: number, nh: number, s: number) => MappedBox;
  scale: number;
  accentHex: string;
  isLowMemOrTouch: boolean;
}

const EMPTY_NOTES = new Set<number>();

interface BlackKeySlotRefs {
  wrap: HTMLDivElement;
  lip: HTMLDivElement;
  face: HTMLDivElement;
  overlapCount: number;
  pressed: boolean;
}

const KeybedOverlaysLayer = React.memo<KeybedOverlaysLayerProps>(
  ({
    showKeysNow,
    activeNotes,
    subscribeActiveNotes,
    midiLedRef,
    midiLedColorRef,
    mapRect,
    scale,
    accentHex,
    isLowMemOrTouch,
  }) => {
    const whiteSlotsRef = useRef<Map<number, HTMLDivElement>>(new Map());
    const blackSlotsRef = useRef<Map<number, BlackKeySlotRefs>>(new Map());
    const prevNotesRef = useRef<Set<number>>(new Set());
    const latestNotesRef = useRef<Set<number>>(activeNotes ?? EMPTY_NOTES);

    const shiftY = Math.max(1.5, 2 * scale);

    const syncBlackSlot = useCallback(
      (midi: number) => {
        const slot = blackSlotsRef.current.get(midi);
        if (!slot) return;
        if (slot.pressed) {
          slot.wrap.style.display = 'block';
          slot.wrap.setAttribute('data-pressed-midi', String(midi));
          slot.lip.style.display = 'block';
          slot.face.style.transform = `translate3d(0, ${shiftY}px, 0)`;
          slot.face.style.background =
            'linear-gradient(180deg, #1E242E 0%, #10141C 65%, #07090D 100%)';
          slot.face.style.boxShadow = `0 0 0 1px ${accentHex}`;
        } else if (slot.overlapCount > 0) {
          slot.wrap.style.display = 'block';
          slot.wrap.removeAttribute('data-pressed-midi');
          slot.lip.style.display = 'none';
          slot.face.style.transform = '';
          slot.face.style.background =
            'linear-gradient(180deg, #272B35 0%, #14171D 60%, #090B0F 100%)';
          slot.face.style.boxShadow = isLowMemOrTouch ? '' : '1.5px 2px 3px rgba(0,0,0,0.45)';
        } else {
          slot.wrap.style.display = 'none';
          slot.wrap.removeAttribute('data-pressed-midi');
        }
      },
      [shiftY, accentHex, isLowMemOrTouch]
    );

    const applyNotesDiff = useCallback(
      (nextNotes: Set<number>) => {
        latestNotesRef.current = nextNotes;
        const ledEl = midiLedRef.current;
        if (ledEl) {
          const on = nextNotes.size > 0;
          const col = midiLedColorRef.current || accentHex;
          ledEl.style.background = on
            ? `radial-gradient(circle at 35% 35%, #ffffff 0%, ${col} 42%, ${col} 100%)`
            : '#2B2226';
          ledEl.style.boxShadow =
            on && !isLowMemOrTouch ? `0 0 6px ${col}, 0 0 2px ${col}` : '';
        }

        if (!showKeysNow) {
          prevNotesRef.current = new Set(nextNotes);
          return;
        }

        const { added, removed, unchanged } = diffActiveNotes(prevNotesRef.current, nextNotes);
        if (unchanged) return;

        const dirtyBlacks = new Set<number>();

        for (let i = 0; i < removed.length; i++) {
          const midi = removed[i];
          const k = KEY_BY_MIDI.get(midi);
          if (!k) continue;
          if (k.black) {
            const slot = blackSlotsRef.current.get(midi);
            if (slot) {
              slot.pressed = false;
              dirtyBlacks.add(midi);
            }
          } else {
            const wEl = whiteSlotsRef.current.get(midi);
            if (wEl) wEl.style.display = 'none';
            const adj = WHITE_OVERLAPPING_BLACKS.get(midi);
            if (adj) {
              for (let j = 0; j < adj.length; j++) {
                const bk = adj[j];
                const slot = blackSlotsRef.current.get(bk.midi);
                if (slot && slot.overlapCount > 0) {
                  slot.overlapCount -= 1;
                  dirtyBlacks.add(bk.midi);
                }
              }
            }
          }
        }

        for (let i = 0; i < added.length; i++) {
          const midi = added[i];
          const k = KEY_BY_MIDI.get(midi);
          if (!k) continue;
          if (k.black) {
            const slot = blackSlotsRef.current.get(midi);
            if (slot) {
              slot.pressed = true;
              dirtyBlacks.add(midi);
            }
          } else {
            const wEl = whiteSlotsRef.current.get(midi);
            if (wEl) wEl.style.display = 'block';
            const adj = WHITE_OVERLAPPING_BLACKS.get(midi);
            if (adj) {
              for (let j = 0; j < adj.length; j++) {
                const bk = adj[j];
                const slot = blackSlotsRef.current.get(bk.midi);
                if (slot) {
                  slot.overlapCount += 1;
                  dirtyBlacks.add(bk.midi);
                }
              }
            }
          }
        }

        dirtyBlacks.forEach((midi) => syncBlackSlot(midi));
        prevNotesRef.current = new Set(nextNotes);
      },
      [showKeysNow, midiLedRef, midiLedColorRef, accentHex, isLowMemOrTouch, syncBlackSlot]
    );

    useEffect(() => {
      if (activeNotes) {
        applyNotesDiff(activeNotes);
      }
    }, [activeNotes, applyNotesDiff]);

    useEffect(() => {
      // Re-sync already-held notes if keybed geometry/theme mounts or changes
      prevNotesRef.current = new Set();
      blackSlotsRef.current.forEach((slot) => {
        slot.overlapCount = 0;
        slot.pressed = false;
        slot.wrap.style.display = 'none';
      });
      whiteSlotsRef.current.forEach((el) => {
        el.style.display = 'none';
      });
      if (latestNotesRef.current.size > 0) {
        applyNotesDiff(latestNotesRef.current);
      }
    }, [showKeysNow, scale, accentHex, isLowMemOrTouch, applyNotesDiff]);

    useEffect(() => {
      if (!subscribeActiveNotes) return;
      return subscribeActiveNotes((notes) => {
        applyNotesDiff(notes);
      });
    }, [subscribeActiveNotes, applyNotesDiff]);

    const keyOverlayData = useMemo(() => {
      if (!showKeysNow) return null;
      const whiteBoxes = WHITE_KEYS_SORTED.map((k) => ({
        key: k,
        box: mapRect(k.x, k.y, k.w, k.h, scale),
      }));
      const blackBoxes = BLACK_KEYS_SORTED.map((k) => ({
        key: k,
        box: mapRect(k.x, k.y, k.w, k.h, scale),
      }));
      return { whiteBoxes, blackBoxes };
    }, [showKeysNow, mapRect, scale]);

    if (!showKeysNow || !keyOverlayData) {
      return null;
    }

    return (
      <div
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          contain: 'layout style paint',
        }}
      >
        <div>
          {keyOverlayData.whiteBoxes.map(({ key: k, box }) => (
            <div
              key={`pw-${k.midi}`}
              data-pressed-midi={k.midi}
              ref={(el) => {
                if (el) whiteSlotsRef.current.set(k.midi, el);
                else whiteSlotsRef.current.delete(k.midi);
              }}
              style={{
                position: 'absolute',
                left: box.left,
                top: box.top,
                width: box.width,
                height: box.height + shiftY,
                display: 'none',
                pointerEvents: 'none',
              }}
            >
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  width: box.width,
                  height: shiftY + 1,
                  background: '#587A7C',
                  pointerEvents: 'none',
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: shiftY,
                  width: box.width,
                  height: box.height,
                  background:
                    'linear-gradient(180deg, #a9d6d6 0%, #c5e8e5 20%, #d3efe9 88%, #acd3d1 100%)',
                  borderRight: '1px solid #9d957f',
                  borderBottom: '1px solid #8fb4b2',
                  boxShadow: isLowMemOrTouch
                    ? undefined
                    : 'inset 0 3px 3px rgba(0,0,0,0.16), inset 1.5px 0 2px rgba(0,0,0,0.12)',
                  pointerEvents: 'none',
                }}
              />
            </div>
          ))}
        </div>

        <div>
          {keyOverlayData.blackBoxes.map(({ key: k, box }) => (
            <div
              key={`bk-${k.midi}`}
              ref={(el) => {
                if (el) {
                  const lip = el.firstElementChild as HTMLDivElement | null;
                  const face = el.lastElementChild as HTMLDivElement | null;
                  if (lip && face) {
                    blackSlotsRef.current.set(k.midi, {
                      wrap: el,
                      lip,
                      face,
                      overlapCount: 0,
                      pressed: false,
                    });
                  }
                } else {
                  blackSlotsRef.current.delete(k.midi);
                }
              }}
              style={{
                position: 'absolute',
                left: box.left,
                top: box.top,
                width: box.width,
                height: box.height + shiftY,
                display: 'none',
                pointerEvents: 'none',
              }}
            >
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  width: box.width,
                  height: shiftY + 1,
                  background: '#070A10',
                  display: 'none',
                  pointerEvents: 'none',
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  width: box.width,
                  height: box.height,
                  background: 'linear-gradient(180deg, #272B35 0%, #14171D 60%, #090B0F 100%)',
                  pointerEvents: 'none',
                }}
              />
            </div>
          ))}
        </div>
      </div>
    );
  }
);
KeybedOverlaysLayer.displayName = 'KeybedOverlaysLayer';

const NdMatrixPanelInner: React.FC<NdMatrixPanelProps> = ({
  program,
  programs,
  selectedProgramId,
  audioEngine,
  audioActive,
  viewPreset,
  showKeybed,
  buttonStyle,
  zoomScale,
  textScale,
  panelTheme,
  bayFocus,
  activeOrganLayer,
  activePianoLayer,
  activeSynthLayer,
  fxFocusLayer,
  transposeSemitones,
  onSelectOrganLayer,
  onSelectPianoLayer,
  onSelectSynthLayer,
  onSelectFxFocusLayer,
  onChangeTranspose,
  onSelectViewPreset,
  onSelectProgram,
  onSelectBayFocus,
  onStepModule,
  onChangeZoomFactor,
  onParamHint,
  onPanic,
  onChangeScene,
  onChangeBpm,
  onChangeMasterLevel,
  onChangeCrossfade,
  onUpdateLayer,
  onUpdateOrgan,
  onUpdatePiano,
  onUpdateSynth,
  onUpdateFx,
  onUpdateMasterComp,
  onNoteOn,
  onNoteOff,
  onToggleSustain,
  onExportPatch,
  onSaveToSlot,
  onUndoProgram,
  midiLearnActive = false,
  armedMidiControlId = null,
  mappedControlIds,
  midiMappings = [],
  onArmMidiControl,
  onUpsertMidiMapping,
  onRemoveMidiMapping,
  onRegisterMidiExecutor,
  activeNotes,
  subscribeActiveNotes,
}) => {
  const [contextMenu, setContextMenu] = useState<{
    controlId: string;
    x: number;
    y: number;
  } | null>(null);

  const mappingByControlId = useMemo(
    () => new Map(midiMappings.map((m) => [m.controlId, m])),
    [midiMappings]
  );

  const openMidiContextMenu = useCallback(
    (controlId: string, e: React.MouseEvent) => {
      if (!onArmMidiControl && !onUpsertMidiMapping) return;
      e.preventDefault();
      e.stopPropagation();
      setContextMenu({ controlId, x: e.clientX, y: e.clientY });
    },
    [onArmMidiControl, onUpsertMidiMapping]
  );

  const handleAssignMidiCc = useCallback(
    (controlId: string, ccNumber: number, channel: number, isPitchBend?: boolean) => {
      onUpsertMidiMapping?.({
        controlId,
        msgType: isPitchBend ? 'pb' : 'cc',
        channel,
        number: isPitchBend ? 0 : ccNumber,
        min: 0,
        max: 1,
        invert: false,
        behavior: buildDefaultBehaviorForControl(controlId),
      });
    },
    [onUpsertMidiMapping]
  );
  const stageRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const meterLineRef = useRef<SVGPolylineElement | null>(null);
  const midiLedRef = useRef<HTMLDivElement | null>(null);
  const midiLedColorRef = useRef<string>('#FF2D38');
  const keybedRectRef = useRef<DOMRect | null>(null);
  const isKeybedDraggingRef = useRef(false);

  const [stageSize, setStageSize] = useState({ width: 1360, height: 680 });
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const pointerHeldNotesRef = useRef<
    Map<number, { rawMidi: number; triggeredMidi: number; lastX: number; lastMs: number }>
  >(new Map());
  const [pressedBtn, setPressedBtn] = useState<number | null>(null);
  const [hoveredBay, setHoveredBay] = useState<Exclude<BayFocusMode, 'fit'> | null>(null);
  const pitchBendRef = useRef(0);
  const modWheelRef = useRef(0.32);
  const pitchCapRef = useRef<HTMLDivElement | null>(null);
  const modDotRef = useRef<HTMLDivElement | null>(null);
  const frameRectRef = useRef<DOMRect | null>(null);
  const [shiftLatch, setShiftLatch] = useState(false);
  const [splitOn, setSplitOn] = useState(true);
  const fxBackupRef = useRef<{
    mod1: boolean;
    mod2: boolean;
    ampEq: boolean;
    delay: boolean;
    reverb: boolean;
  } | null>(null);
  const [synthOledMode, setSynthOledMode] = useState<'osc' | 'flt' | 'env' | 'arp'>('osc');
  const [mainOledMode, setMainOledMode] = useState<'layers' | 'list' | 'monitor'>('layers');
  const [oledPopup, setOledPopup] = useState<{ label: string; value: string } | null>(null);
  const popupTimerRef = useRef<number | null>(null);

  const [modMorphOn, setModMorphOn] = useState(true);
  const [atMorphOn, setAtMorphOn] = useState(false);
  const [pedMorphOn, setPedMorphOn] = useState(false);
  const [savedTranspose, setSavedTranspose] = useState(2);
  const [liveMode, setLiveMode] = useState(false);
  const [secEditMode, setSecEditMode] = useState(false);
  const [kbHold, setKbHold] = useState(false);
  const [arpOn, setArpOn] = useState(false);
  const [arpSync, setArpSync] = useState(true);
  const [arpMode, setArpMode] = useState<'Up' | 'Down' | 'UpDown' | 'Random'>('Up');
  const [arpRange, setArpRange] = useState(1);
  const [arpDiv, setArpDiv] = useState<'1/8' | '1/16' | '1/4'>('1/8');

  const soloBackupRef = useRef<Record<LayerId, boolean> | null>(null);
  const fltCutoffBackupRef = useRef<Partial<Record<'synthA' | 'synthB' | 'synthC', number>>>({});
  const heldLatchNotesRef = useRef<Set<number>>(new Set());
  const arpInputNotesRef = useRef<Set<number>>(new Set());
  const arpStepRef = useRef(0);
  const arpLastPlayedRef = useRef<number | null>(null);
  const tapTimesRef = useRef<number[]>([]);
  const dlyTapTimesRef = useRef<number[]>([]);
  const orgPresetIdxRef = useRef(0);
  const plibOrgIdxRef = useRef(0);
  const [, setSampleLibVersion] = useState(0);
  useEffect(() => {
    return audioEngine.sampleLibrary.subscribe(() => setSampleLibVersion((v) => v + 1));
  }, [audioEngine]);

  const panStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({ active: false, startX: 0, startY: 0, origX: 0, origY: 0 });
  const pinchStateRef = useRef<{
    pointers: Map<number, { x: number; y: number }>;
    lastDist: number | null;
  }>({ pointers: new Map(), lastDist: null });
  const isLowMemOrTouch = useMemo(() => detectConstrainedRenderEnv(), []);

  const [knobVals, setKnobVals] = useState<number[]>(() =>
    LAYOUT.knobs.map((k) => k.default_value)
  );
  const [ledMap, setLedMap] = useState<Record<number, boolean>>(() => {
    const m: Record<number, boolean> = {};
    LAYOUT.leds.forEach((l) => {
      m[l.index] = l.on;
    });
    return m;
  });
  const [triMap, setTriMap] = useState<Record<number, boolean>>(() => {
    const m: Record<number, boolean> = {};
    LAYOUT.tris.forEach((t) => {
      m[t.index] = t.on;
    });
    return m;
  });

  const fxRack = useMemo(() => getLayerFx(program, fxFocusLayer), [program, fxFocusLayer]);
  const isIsolatedModule = bayFocus !== 'fit';
  const activeModuleCrop = isIsolatedModule ? MODULE_CROPS[bayFocus] : null;
  const isStacked = !isIsolatedModule && viewPreset === 'stacked_keys';
  const showKeysNow = !isIsolatedModule && (isStacked || showKeybed);
  const designW = isStacked ? STACK_W : CHASSIS_W;
  const designH = isStacked ? STACK_H : showKeysNow ? CHASSIS_H : DECK_BOTTOM_PX;

  const [nordAtlasPx, setNordAtlasPx] = useState<[number, number]>(SPRITES_NORD.atlas_px);

  const isNordStyle = buttonStyle === 'nord';
  const accentHex = isNordStyle ? '#FF2D38' : '#35E0E8';
  const greenHex = isNordStyle ? '#2CE67A' : '#3DE8A8';
  const themeMeta = PANEL_THEME_META[panelTheme] ?? PANEL_THEME_META['nord-red'];
  const activePlateUrl = isLowMemOrTouch ? themeMeta.plate1x : themeMeta.plate2x;
  const activeSpritesUrl = isNordStyle ? SPRITES_NORD_URL : SPRITES_SLATE_URL;

  useEffect(() => {
    if (!isNordStyle) return;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled || !img.naturalWidth || !img.naturalHeight) return;
      setNordAtlasPx((prev) =>
        prev[0] === img.naturalWidth && prev[1] === img.naturalHeight
          ? prev
          : [img.naturalWidth, img.naturalHeight]
      );
    };
    img.src = SPRITES_NORD_URL;
    return () => {
      cancelled = true;
    };
  }, [isNordStyle]);

  const activeSpritesManifest = useMemo<PanelSpritesManifest>(
    () =>
      isNordStyle
        ? { ...SPRITES_NORD, atlas_px: nordAtlasPx }
        : SPRITES,
    [isNordStyle, nordAtlasPx]
  );

  const [flankTileUrls, setFlankTileUrls] = useState<Partial<Record<PanelColorTheme, string>>>({});
  const flankAttemptedRef = useRef<Set<PanelColorTheme>>(new Set());

  useEffect(() => {
    if (!isIsolatedModule || isLowMemOrTouch || flankAttemptedRef.current.has(panelTheme)) return;
    flankAttemptedRef.current.add(panelTheme);
    let cancelled = false;

    if (!themeMeta.isTexturedRed) {
      // Non-red themes synthesize their matched metallic flank tile immediately without waiting on an image
      const sh = DECK_BOTTOM_PX - DECK_TOP_PX;
      const sw = 256;
      const canvas = document.createElement('canvas');
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const [s0, s1, s2] = themeMeta.flankStops;
        const grad = ctx.createLinearGradient(0, 0, 0, sh);
        grad.addColorStop(0, `rgb(${s0[0]}, ${s0[1]}, ${s0[2]})`);
        grad.addColorStop(
          0.06,
          `rgb(${Math.round((s0[0] + s1[0]) * 0.5)}, ${Math.round((s0[1] + s1[1]) * 0.5)}, ${Math.round((s0[2] + s1[2]) * 0.5)})`
        );
        grad.addColorStop(0.5, `rgb(${s1[0]}, ${s1[1]}, ${s1[2]})`);
        grad.addColorStop(
          0.94,
          `rgb(${Math.round((s1[0] + s2[0]) * 0.5)}, ${Math.round((s1[1] + s2[1]) * 0.5)}, ${Math.round((s1[2] + s2[2]) * 0.5)})`
        );
        grad.addColorStop(1, `rgb(${s2[0]}, ${s2[1]}, ${s2[2]})`);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, sw, sh);
        for (let i = 0; i < 6500; i++) {
          const rx = (Math.sin(i * 12.9898) * 43758.5453) % 1;
          const ry = (Math.sin(i * 78.233) * 43758.5453) % 1;
          const x = Math.abs(rx) * sw;
          const y = Math.abs(ry) * sh;
          ctx.fillStyle =
            i % 2 === 0
              ? themeMeta.isLightSurface
                ? 'rgba(0,0,0,0.025)'
                : 'rgba(255,255,255,0.026)'
              : 'rgba(0,0,0,0.036)';
          ctx.fillRect(x, y, 1.5, 1.5);
        }
        try {
          const dataUrl = canvas.toDataURL('image/png');
          if (!cancelled && dataUrl) {
            setFlankTileUrls((prev) =>
              prev[panelTheme] === dataUrl ? prev : { ...prev, [panelTheme]: dataUrl }
            );
          }
        } catch {
          // Ignore if canvas cannot be serialized
        }
      }
      return () => {
        cancelled = true;
      };
    }

    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      // Sample only the clean upper/left Nord textured red surface (excludes top-right UI icons & bottom-right logo)
      const sx = 16;
      const sy = 24;
      const sw = Math.min(880, Math.max(200, img.naturalWidth - 220));
      const sh = Math.min(380, Math.max(200, img.naturalHeight - 210));
      const deckH = DECK_BOTTOM_PX - DECK_TOP_PX; // 393
      const cw = sw * 2;
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = deckH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, deckH);
      ctx.save();
      ctx.translate(cw, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, deckH);
      ctx.restore();

      // Exact vertical RGB profile sampled from nord_red_panel.png bay borders so flank tone matches module 1:1
      const stops: Array<[number, number, number, number]> = [
        [12, 167, 47, 57],
        [15, 166, 45, 55],
        [25, 159, 37, 47],
        [40, 157, 35, 45],
        [100, 148, 31, 41],
        [200, 146, 30.5, 41],
        [300, 145, 30.5, 41],
        [395, 141, 29, 38],
        [405, 139, 29, 38],
      ];
      const targetAtY1x = (y1x: number): [number, number, number] => {
        for (let i = 0; i < stops.length - 1; i++) {
          const [y0, r0, g0, b0] = stops[i];
          const [y1, r1, g1, b1] = stops[i + 1];
          if (y1x <= y1 || i === stops.length - 2) {
            const t = clamp((y1x - y0) / Math.max(1, y1 - y0), 0, 1);
            return [r0 + (r1 - r0) * t, g0 + (g1 - g0) * t, b0 + (b1 - b0) * t];
          }
        }
        return [146, 30.5, 41];
      };

      try {
        const imgData = ctx.getImageData(0, 0, cw, deckH);
        const d = imgData.data;
        const grainScale = 0.88;
        for (let y = 0; y < deckH; y++) {
          let sumR = 0;
          let sumG = 0;
          let sumB = 0;
          const rowStart = y * cw * 4;
          for (let x = 0; x < sw; x++) {
            const p = rowStart + x * 4;
            sumR += d[p];
            sumG += d[p + 1];
            sumB += d[p + 2];
          }
          const avgR = sumR / sw;
          const avgG = sumG / sw;
          const avgB = sumB / sw;
          const [tR, tG, tB] = targetAtY1x(DECK_TOP_PX + y);

          for (let x = 0; x < cw; x++) {
            const p = rowStart + x * 4;
            d[p] = clamp(Math.round(tR + (d[p] - avgR) * grainScale), 0, 255);
            d[p + 1] = clamp(Math.round(tG + (d[p + 1] - avgG) * grainScale), 0, 255);
            d[p + 2] = clamp(Math.round(tB + (d[p + 2] - avgB) * grainScale), 0, 255);
          }
        }
        ctx.putImageData(imgData, 0, 0);
        const dataUrl = canvas.toDataURL('image/png');
        if (!cancelled && dataUrl) {
          setFlankTileUrls((prev) =>
            prev[panelTheme] === dataUrl ? prev : { ...prev, [panelTheme]: dataUrl }
          );
        }
      } catch {
        // Ignore if canvas cannot be serialized
      }
    };
    img.src = FLANK_RED_TEXTURE_URL;
    return () => {
      cancelled = true;
    };
  }, [isIsolatedModule, isLowMemOrTouch, panelTheme, themeMeta]);

  const activeFlankTileUrl = flankTileUrls[panelTheme] ?? null;

  const isControlVisible = useCallback(
    (nx: number, nw: number, ny?: number) => {
      if (!activeModuleCrop) return true;
      if (ny !== undefined && ny * CHASSIS_H >= DECK_BOTTOM_PX) return false;
      const cx = (nx + nw * 0.5) * CHASSIS_W;
      return cx >= activeModuleCrop.leftPx && cx <= activeModuleCrop.rightPx;
    },
    [activeModuleCrop]
  );

  const mapRect = useCallback(
    (nx: number, ny: number, nw: number, nh: number, s: number): MappedBox => {
      const box = projectLogicalRect(nx, ny, nw, nh, isStacked);
      return {
        left: box.left * s,
        top: box.top * s,
        width: box.width * s,
        height: box.height * s,
      };
    },
    [isStacked]
  );

  const showPopup = useCallback(
    (label: string, value: string) => {
      setOledPopup({ label, value });
      onParamHint(`${label}: ${value}`);
      if (popupTimerRef.current) window.clearTimeout(popupTimerRef.current);
      popupTimerRef.current = window.setTimeout(() => setOledPopup(null), 1600);
    },
    [onParamHint]
  );

  const applyLoadedPresetToLayer = useCallback(
    (layerId: LayerId, preset: ParsedInstrumentPreset, options?: { skipCategorySync?: boolean }) => {
      const ctx = audioEngine.getContext();
      audioEngine.sampleLibrary.selectPreset(layerId, preset.id, ctx);
      onUpdateLayer(layerId, {
        enabled: true,
        customInstrument: {
          id: preset.id,
          name: preset.name,
          presetName: preset.presetName,
          format: preset.format,
          fileName: preset.fileName,
          zoneCount: preset.zones.length,
        },
      });
      if (!options?.skipCategorySync && (layerId === 'pianoA' || layerId === 'pianoB')) {
        const detectedCat = inferPianoCategoryFromPreset(preset);
        if (detectedCat) {
          onUpdatePiano(layerId, {
            category: detectedCat,
            model: PNO_CATEGORY_DEFAULT_MODEL[detectedCat],
          });
        }
      }
      if (
        !preset.isPlayableSample &&
        preset.nordFallbackHint &&
        (layerId === 'organA' || layerId === 'organB') &&
        preset.nordFallbackHint.organModel
      ) {
        onUpdateOrgan(layerId, { model: preset.nordFallbackHint.organModel });
      }
    },
    [audioEngine, onUpdateLayer, onUpdateOrgan, onUpdatePiano]
  );

  const stepChannelPreset = useCallback(
    (layerId: LayerId, delta: number, popupTitle: string) => {
      const sectionSiblings: LayerId[] = layerId.startsWith('organ')
        ? ['organA', 'organB']
        : layerId.startsWith('piano')
          ? ['pianoA', 'pianoB']
          : ['synthA', 'synthB', 'synthC'];
      const ordered = [layerId, ...sectionSiblings.filter((id) => id !== layerId)];

      let targetLayerId = layerId;
      let lib = audioEngine.sampleLibrary.getChannelState(layerId);
      if (lib.presets.length === 0) {
        const siblingWithPresets = ordered.find(
          (id) =>
            program.layers[id].enabled &&
            audioEngine.sampleLibrary.getChannelState(id).presets.length > 0
        ) ?? ordered.find((id) => audioEngine.sampleLibrary.getChannelState(id).presets.length > 0);
        if (siblingWithPresets) {
          targetLayerId = siblingWithPresets;
          lib = audioEngine.sampleLibrary.getChannelState(siblingWithPresets);
        } else {
          const withMeta =
            ordered.find((id) => program.layers[id].enabled && program.layers[id].customInstrument) ??
            ordered.find((id) => program.layers[id].customInstrument);
          const metaPreset = withMeta ? program.layers[withMeta].customInstrument : null;
          if (metaPreset) {
            showPopup(popupTitle, `${metaPreset.name} [${metaPreset.format.toUpperCase()}]`);
            return true;
          }
          showPopup(popupTitle, 'VAZIO · USE LOAD');
          return false;
        }
      }
      const curIdx = Math.max(
        0,
        lib.presets.findIndex((p) => p.id === lib.activePresetId)
      );
      const dir = delta >= 0 ? 1 : -1;
      const next = lib.presets[(curIdx + dir + lib.presets.length) % lib.presets.length];
      if (next) {
        applyLoadedPresetToLayer(targetLayerId, next);
        showPopup(popupTitle, `${next.presetName} [${next.format.toUpperCase()}]`);
        return true;
      }
      return false;
    },
    [audioEngine, applyLoadedPresetToLayer, program.layers, showPopup]
  );

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    let rafId = 0;
    const commitSize = () => {
      rafId = 0;
      const nextW = Math.max(320, el.clientWidth - 16);
      const nextH = Math.max(260, el.clientHeight - 16);
      setStageSize((prev) =>
        Math.abs(prev.width - nextW) < 1 && Math.abs(prev.height - nextH) < 1
          ? prev
          : { width: nextW, height: nextH }
      );
    };
    const schedule = () => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(commitSize);
    };
    commitSize();
    const obs = new ResizeObserver(schedule);
    obs.observe(el);
    return () => {
      obs.disconnect();
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
    };
  }, []);

  // Reset drag pan offset & cached layout rects whenever view preset, scale, or bay focus resets
  useEffect(() => {
    setPanOffset((prev) => (prev.x === 0 && prev.y === 0 ? prev : { x: 0, y: 0 }));
    keybedRectRef.current = null;
    frameRectRef.current = null;
  }, [viewPreset, bayFocus, zoomScale, showKeybed, stageSize.width, stageSize.height]);

  // Unified Camera + Framing Math (guarantees centered individual bays without leakage)
  const camera = useMemo(() => {
    const availW = stageSize.width;
    const winH = typeof window !== 'undefined' ? window.innerHeight : 820;
    const isShortLandscape = winH < 520;
    const singleDeckMaxH = isShortLandscape
      ? Math.max(150, winH - 126)
      : Math.max(320, Math.min(540, winH - 120));
    const stackedMaxH = isShortLandscape
      ? Math.max(190, winH - 116)
      : Math.max(380, Math.min(600, winH - 120));

    if (isIsolatedModule && activeModuleCrop) {
      const cropL = activeModuleCrop.leftPx;
      const cropR = activeModuleCrop.rightPx;
      const modW = cropR - cropL;
      const modH = DECK_BOTTOM_PX - DECK_TOP_PX;
      const isolatedMaxH = isShortLandscape
        ? Math.max(160, winH - 126)
        : Math.max(360, Math.min(600, winH - 165));
      const padX = modW > 900 ? Math.min(148, availW * 0.14) : availW * 0.06;

      const baseScale = Math.min((availW - padX) / modW, (isolatedMaxH - 4) / modH);
      const s = clamp(baseScale * zoomScale, 0.3, 2.5);
      const frameW = availW;
      const frameH = Math.min(isolatedMaxH, Math.max(isShortLandscape ? 140 : 280, Math.round(modH * s)));
      const modCenterX = (cropL + modW * 0.5) * s;
      const modCenterY = (DECK_TOP_PX + modH * 0.5) * s;
      const canPanNow = zoomScale > 1.02;

      return {
        scale: s,
        frameW,
        frameH,
        offsetX: frameW * 0.5 - modCenterX + (canPanNow ? panOffset.x : 0),
        offsetY: frameH * 0.5 - modCenterY + (canPanNow ? panOffset.y : 0),
        canPan: canPanNow,
      };
    }

    if (isStacked) {
      const baseScale = Math.min((availW - 4) / STACK_W, (stackedMaxH - 4) / STACK_H);
      const s = clamp(baseScale * zoomScale, 0.08, 2.5);
      const naturalW = STACK_W * s;
      const naturalH = STACK_H * s;
      const frameW = Math.min(availW, Math.round(naturalW));
      const frameH = Math.min(stackedMaxH, Math.round(naturalH));
      return {
        scale: s,
        frameW,
        frameH,
        offsetX: (frameW - naturalW) * 0.5 + panOffset.x,
        offsetY: (frameH - naturalH) * 0.5 + panOffset.y,
        canPan: zoomScale > 1.02,
      };
    }

    const leftBase = showKeysNow ? 0 : DECK_CROP_X;
    const rightBase = showKeysNow ? CHASSIS_W : DECK_CROP_R;
    const cropX = viewPreset === 'synth_fx' ? SPLIT_X_PX : leftBase;
    const cropW =
      viewPreset === 'org_piano_oled'
        ? SPLIT_X_PX - leftBase
        : viewPreset === 'synth_fx'
          ? rightBase - SPLIT_X_PX
          : rightBase - leftBase;
    const cropY = showKeysNow ? 0 : DECK_TOP_PX;
    const cropH = showKeysNow ? CHASSIS_H : DECK_BOTTOM_PX - DECK_TOP_PX;

    const baseScale = Math.min((availW - 4) / cropW, (singleDeckMaxH - 4) / cropH);
    const s = clamp(baseScale * zoomScale, 0.08, 2.5);
    const naturalW = cropW * s;
    const naturalH = cropH * s;
    const frameW = Math.min(availW, Math.round(naturalW));
    const frameH = Math.min(singleDeckMaxH, Math.round(naturalH));

    return {
      scale: s,
      frameW,
      frameH,
      offsetX: -cropX * s + (frameW - naturalW) * 0.5 + panOffset.x,
      offsetY: -cropY * s + (frameH - naturalH) * 0.5 + panOffset.y,
      canPan: zoomScale > 1.02,
    };
  }, [stageSize, showKeysNow, isIsolatedModule, activeModuleCrop, isStacked, zoomScale, viewPreset, panOffset]);

  const scale = camera.scale;
  const fullPlateW = Math.round(CHASSIS_W * scale);
  const fullPlateH = Math.round(CHASSIS_H * scale);

  useEffect(() => {
    const org = program.layers[activeOrganLayer];
    const pno = program.layers[activePianoLayer];
    const syn = program.layers[activeSynthLayer];

    setKnobVals((prev) => {
      const next = [...prev];
      next[0] = program.masterLevel;
      const orgDrive = getLayerFx(program, activeOrganLayer).ampEq.drive;
      next[1] = clamp(orgDrive, 0, 1);
      if (syn.synth) {
        next[8] = clamp((arpRange - 1) / 3, 0, 1);
        next[9] = clamp(syn.synth.glide ?? 0, 0, 1);
        next[10] = clamp(syn.synth.lfoAmount ?? 0.35, 0, 1);
        next[11] = clamp(((syn.synth.lfoRate ?? 4.2) - 0.1) / 11.9, 0, 1);
        next[12] = clamp(syn.synth.detune / 50, 0, 1);
        next[13] = clamp((syn.synth.decay - 0.05) / 2.95, 0, 1);
        next[14] = clamp(syn.synth.envAmount, 0, 1);
        next[15] = clamp(Math.log(Math.max(80, syn.synth.cutoff) / 80) / Math.log(16000 / 80), 0, 1);
        next[16] = clamp((syn.synth.resonance - 0.5) / 17.5, 0, 1);
      }
      next[7] = clamp((program.bpm - 60) / 140, 0, 1);
      next[17] = clamp((fxRack.mod1.rate - 0.1) / 11.9, 0, 1);
      next[18] = clamp(fxRack.mod1.amount, 0, 1);
      next[19] = clamp((fxRack.mod2.rate - 0.1) / 5.9, 0, 1);
      next[20] = clamp(fxRack.mod2.mix, 0, 1);
      next[21] = clamp(fxRack.ampEq.drive, 0, 1);
      next[22] = clamp(((fxRack.ampEq.midFreq ?? 950) - 200) / 3800, 0, 1);
      next[23] = clamp((fxRack.ampEq.bass + 12) / 24, 0, 1);
      next[24] = clamp((fxRack.ampEq.mid + 12) / 24, 0, 1);
      next[25] = clamp((fxRack.ampEq.treble + 12) / 24, 0, 1);
      next[26] = clamp((fxRack.delay.timeMs - 40) / 1160, 0, 1);
      next[27] = clamp(fxRack.delay.feedback / 0.85, 0, 1);
      next[28] = clamp(fxRack.delay.mix, 0, 1);
      next[29] = clamp((-program.masterCompThreshold - 4) / 32, 0, 1);
      next[30] = clamp(fxRack.reverb.mix, 0, 1);
      let changed = next.length !== prev.length;
      if (!changed) {
        for (let i = 0; i < next.length; i++) {
          if (next[i] !== prev[i]) {
            changed = true;
            break;
          }
        }
      }
      return changed ? next : prev;
    });

    setTriMap((prev) => {
      const next = { ...prev };
      let changed = false;
      const setGroup = (group: string, targetIdx: number) => {
        LAYOUT.tris.forEach((t) => {
          if (t.group === group) {
            const val = t.tri_idx === targetIdx;
            if (next[t.index] !== val) {
              next[t.index] = val;
              changed = true;
            }
          }
        });
      };
      if (org.organ) {
        const orgIdx = ORGAN_MODELS_CYCLE.indexOf(
          org.organ.model === 'Pipe' ? 'Pipe 1' : org.organ.model
        );
        setGroup('org-model', orgIdx >= 0 ? orgIdx : 2);
        const vibIdx = ORG_VIB_MODES.indexOf(org.organ.vibratoMode ?? 'C3');
        setGroup('org-vib', vibIdx >= 0 ? vibIdx : 4);
      }
      setGroup('pno-cat', resolvePianoCategoryIndex(pno));
      const mod1Idx = MOD1_CYCLE.indexOf(fxRack.mod1.type);
      const mod2Idx = MOD2_CYCLE.indexOf(fxRack.mod2.type);
      const ampIdx = AMP_CYCLE.indexOf(fxRack.ampEq.model);
      const revIdx = REVERB_CYCLE.indexOf(fxRack.reverb.type);
      setGroup('fx-mod1', mod1Idx >= 0 ? mod1Idx : 0);
      setGroup('fx-mod2', mod2Idx >= 0 ? mod2Idx : 2);
      setGroup('fx-amp', ampIdx >= 0 ? ampIdx : 2);
      setGroup('fx-rev', revIdx >= 0 ? revIdx : 3);
      return changed ? next : prev;
    });
  }, [program, fxRack, activeOrganLayer, activePianoLayer, activeSynthLayer, arpRange]);

  useEffect(() => {
    const flatPts = '90,10 122,10';
    if (!audioActive || !meterLineRef.current) {
      meterLineRef.current?.setAttribute('points', flatPts);
      return;
    }

    let raf = 0;
    let lastDrawMs = 0;
    let wasFlat = false;
    const buf = new Float32Array(256);

    const minFrameMs = isLowMemOrTouch ? 66 : 38;
    const draw = (now: number) => {
      const poly = meterLineRef.current;
      if (!poly) return;
      raf = requestAnimationFrame(draw);
      if (typeof document !== 'undefined' && document.hidden) return;
      // Yield main-thread SVG mutations while sliding fingers across keys on mobile
      if (isLowMemOrTouch && isKeybedDraggingRef.current) return;
      if (now - lastDrawMs < minFrameMs) return; // ~15 fps mobile / ~26 fps desktop
      lastDrawMs = now;

      const { peakL, peakR } = audioEngine.getMeterData(buf);
      if (peakL < 0.002 && peakR < 0.002) {
        if (!wasFlat) {
          poly.setAttribute('points', flatPts);
          wasFlat = true;
        }
        return;
      }

      wasFlat = false;
      let pts = '';
      for (let i = 0; i < 24; i++) {
        const sample = buf[i * 10] || 0;
        const x = 90 + (i / 23) * 32;
        const y = 10 - clamp(sample * 8.5, -7, 7);
        pts += (i === 0 ? '' : ' ') + `${x.toFixed(1)},${y.toFixed(1)}`;
      }
      poly.setAttribute('points', pts);
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [audioEngine, audioActive, isLowMemOrTouch]);

  const triggerNoteWithPerformance = useCallback(
    (rawMidi: number, velocity = 96): boolean => {
      const midi = clamp(rawMidi + transposeSemitones, 0, 127);
      if (kbHold) {
        if (heldLatchNotesRef.current.has(midi)) {
          heldLatchNotesRef.current.delete(midi);
          arpInputNotesRef.current.delete(midi);
          onNoteOff(midi);
          return false;
        }
        heldLatchNotesRef.current.add(midi);
      }
      if (arpOn) {
        arpInputNotesRef.current.add(midi);
        void audioEngine.ensureStarted();
        return false;
      }
      onNoteOn(midi, velocity);
      return true;
    },
    [transposeSemitones, kbHold, arpOn, onNoteOn, onNoteOff, audioEngine]
  );

  const releaseNoteWithPerformance = useCallback(
    (rawMidi: number) => {
      const midi = clamp(rawMidi + transposeSemitones, 0, 127);
      if (kbHold && heldLatchNotesRef.current.has(midi)) {
        return;
      }
      if (arpOn) {
        arpInputNotesRef.current.delete(midi);
        return;
      }
      onNoteOff(midi);
    },
    [transposeSemitones, kbHold, arpOn, onNoteOff]
  );

  useEffect(() => {
    if (!arpOn) {
      if (arpLastPlayedRef.current !== null) {
        onNoteOff(arpLastPlayedRef.current);
        arpLastPlayedRef.current = null;
      }
      arpStepRef.current = 0;
      return;
    }

    const divMult = arpDiv === '1/4' ? 1 : arpDiv === '1/8' ? 0.5 : 0.25;
    const stepMs = clamp((60000 / Math.max(40, program.bpm)) * divMult, 55, 1200);

    const tick = () => {
      const baseNotes = new Set<number>([...arpInputNotesRef.current, ...heldLatchNotesRef.current]);
      const sortedBase = Array.from(baseNotes).sort((a, b) => a - b);
      if (sortedBase.length === 0) {
        if (arpLastPlayedRef.current !== null) {
          onNoteOff(arpLastPlayedRef.current);
          arpLastPlayedRef.current = null;
        }
        return;
      }

      const pool: number[] = [];
      for (let oct = 0; oct < arpRange; oct++) {
        for (const n of sortedBase) {
          const shifted = n + oct * 12;
          if (shifted <= 127) pool.push(shifted);
        }
      }
      if (pool.length === 0) return;

      let seq = pool;
      if (arpMode === 'Down') {
        seq = [...pool].reverse();
      } else if (arpMode === 'UpDown' && pool.length > 1) {
        seq = [...pool, ...pool.slice(1, -1).reverse()];
      }

      const targetNote =
        arpMode === 'Random'
          ? seq[Math.floor(Math.random() * seq.length)]
          : seq[arpStepRef.current % seq.length];

      arpStepRef.current = (arpStepRef.current + 1) % Math.max(1, seq.length);

      if (arpLastPlayedRef.current !== null) {
        onNoteOff(arpLastPlayedRef.current);
      }
      onNoteOn(targetNote, 98);
      arpLastPlayedRef.current = targetNote;
    };

    tick();
    const timer = window.setInterval(tick, stepMs);
    return () => {
      window.clearInterval(timer);
    };
  }, [arpOn, arpDiv, arpMode, arpRange, program.bpm, onNoteOn, onNoteOff]);

  const kbHandlersRef = useRef({
    triggerNoteWithPerformance,
    releaseNoteWithPerformance,
    onToggleSustain,
    onSelectBayFocus,
  });
  kbHandlersRef.current = {
    triggerNoteWithPerformance,
    releaseNoteWithPerformance,
    onToggleSustain,
    onSelectBayFocus,
  };

  useEffect(() => {
    const pressed = new Set<string>();
    const qwertyBase = 48;
    const onDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      const handlers = kbHandlersRef.current;
      if (e.key === 'Escape' || (e.altKey && e.key === '0')) { handlers.onSelectBayFocus('fit'); return; }
      if (e.altKey && e.key === '1') { handlers.onSelectBayFocus('org'); return; }
      if (e.altKey && e.key === '2') { handlers.onSelectBayFocus('pno_prg'); return; }
      if (e.altKey && e.key === '3') { handlers.onSelectBayFocus('syn'); return; }
      if (e.altKey && e.key === '4') { handlers.onSelectBayFocus('fx'); return; }
      if (e.altKey && e.key === '5') { handlers.onSelectBayFocus('org_pno_prg'); return; }
      if (e.altKey && e.key === '6') { handlers.onSelectBayFocus('syn_fx'); return; }

      if (e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat) handlers.onToggleSustain(true);
        return;
      }
      if (e.repeat) return;
      const k = e.key.toLowerCase();
      if (k in KEYBOARD_MAP && !pressed.has(k)) {
        pressed.add(k);
        handlers.triggerNoteWithPerformance(qwertyBase + KEYBOARD_MAP[k], 96);
      }
    };
    const onUp = (e: KeyboardEvent) => {
      const handlers = kbHandlersRef.current;
      if (e.code === 'Space') {
        handlers.onToggleSustain(false);
        return;
      }
      const k = e.key.toLowerCase();
      if (k in KEYBOARD_MAP && pressed.has(k)) {
        pressed.delete(k);
        handlers.releaseNoteWithPerformance(qwertyBase + KEYBOARD_MAP[k]);
      }
    };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      const handlers = kbHandlersRef.current;
      pressed.forEach((k) => handlers.releaseNoteWithPerformance(qwertyBase + KEYBOARD_MAP[k]));
    };
  }, []);

  const isLayerActive = useCallback(
    (id: LayerId) => program.layers[id].enabled,
    [program.layers]
  );

  const computedLeds = useMemo(() => {
    const m: Record<number, boolean> = { ...ledMap };
    const setById = (id: string, on: boolean) => {
      const idx = LED_INDEX_BY_ID.get(id);
      if (idx !== undefined) m[idx] = on;
    };

    const orgOn = isLayerActive('organA') || isLayerActive('organB');
    const pnoOn = isLayerActive('pianoA') || isLayerActive('pianoB');
    const synOn = isLayerActive('synthA') || isLayerActive('synthB') || isLayerActive('synthC');

    setById('org-on', orgOn);
    setById('org-a', isLayerActive('organA'));
    setById('org-b', isLayerActive('organB'));
    setById('org-fx-focus', fxFocusLayer === 'organA' || fxFocusLayer === 'organB');
    setById('pno-on', pnoOn);
    setById('pno-a', isLayerActive('pianoA'));
    setById('pno-b', isLayerActive('pianoB'));
    setById('pno-fx-focus', fxFocusLayer === 'pianoA' || fxFocusLayer === 'pianoB');
    setById('syn-on', synOn);
    setById('syn-a', isLayerActive('synthA'));
    setById('syn-b', isLayerActive('synthB'));
    setById('syn-c', isLayerActive('synthC'));
    setById(
      'syn-fx-focus',
      fxFocusLayer === 'synthA' || fxFocusLayer === 'synthB' || fxFocusLayer === 'synthC'
    );

    // SUSTPED / PSTICK LEDs below A / B buttons (Organ: 11/14, Piano: 30/33, Synth: 82/85)
    m[11] = program.layers[activeOrganLayer].sustainEnabled !== false;
    m[14] = Boolean(program.layers[activeOrganLayer].pitchStickEnabled);
    m[30] = program.layers[activePianoLayer].sustainEnabled !== false;
    m[33] = Boolean(program.layers[activePianoLayer].pitchStickEnabled);
    m[82] = program.layers[activeSynthLayer].sustainEnabled !== false;
    m[85] = program.layers[activeSynthLayer].pitchStickEnabled !== false;

    const orgP = program.layers[activeOrganLayer].organ;
    if (orgP) {
      const rotaryEnabled = orgP.rotaryEnabled !== false;
      setById('rotary-organ', rotaryEnabled);
      setById('rotary-on', rotaryEnabled);
      setById('rotary-stop', !rotaryEnabled || orgP.rotarySpeed === 'Stop');
      setById('rotary-slow', rotaryEnabled && orgP.rotarySpeed === 'Slow');
      setById('rotary-fast', rotaryEnabled && orgP.rotarySpeed === 'Fast');
      setById('org-vib-on', Boolean(orgP.vibratoOn));
      setById('perc-on', orgP.percussion !== 'Off');
      setById('perc-third', orgP.percussion === '3rd');
      setById('perc-fast', orgP.percFast);
      setById('perc-soft', Boolean(orgP.percSoft));
    }

    const pnoP = program.layers[activePianoLayer].piano;
    if (pnoP) {
      setById('pno-t-brt', pnoP.timbre === 'Bright');
      setById('pno-t-mid', pnoP.timbre === 'Mid');
      setById('pno-t-sft', pnoP.timbre === 'Soft');
      setById('pno-softrel', Boolean(pnoP.softRelease));
      setById('pno-strres', pnoP.stringResonance >= 0.75);
      setById('pno-pednoise', pnoP.releaseNoise >= 0.45);
      const uni = pnoP.unison ?? 0;
      setById('pno-uni-1', uni === 1 || uni === 3);
      setById('pno-uni-2', uni === 2 || uni === 3);
      const touch = pnoP.touch ?? 'Medium';
      setById('pno-touch-m', touch === 'Medium');
      setById('pno-touch-h', touch === 'Heavy');
      const comp = pnoP.dynComp ?? 0;
      setById('pno-comp-1', comp === 1 || comp === 3);
      setById('pno-comp-2', comp === 2 || comp === 3);
    }

    const synHasSample = Boolean(
      program.layers[activeSynthLayer].customInstrument ||
        audioEngine.sampleLibrary.getChannelState(activeSynthLayer).activePresetId
    );
    const synP = program.layers[activeSynthLayer].synth;
    if (synP) {
      setById('syn-mode-ana', false);
      setById('syn-mode-smp', synHasSample);
      setById('v-mono', synP.voiceMode === 'Mono');
      setById('v-leg', synP.voiceMode === 'Legato');
      setById('vib-whl', synP.vibrato === 'Wheel');
      setById('vib-dly', synP.vibrato === 'Delay');
      setById('vib-on', synP.vibrato === 'On');
      setById('vib-menu', (synP.vibrato ?? 'Off') !== 'Off');
      const lfoDest = synP.lfoDest ?? 'Off';
      setById('lfo-wf', lfoDest !== 'Off');
      setById('lfo-d1', lfoDest === 'Pitch' || lfoDest === 'Filter');
      setById('lfo-d2', lfoDest === 'Both' || lfoDest === 'Filter');
      const vel = synP.ampVelSens ?? 2;
      setById('amp-v1', vel === 1 || vel === 3);
      setById('amp-v2', vel === 2 || vel === 3);
      setById('amp-env-led', synthOledMode === 'env');
      const synUni = synP.detune >= 36 ? 3 : synP.detune >= 22 ? 2 : synP.detune >= 8 ? 1 : 0;
      setById('syn-uni-1', synUni === 1 || synUni === 3);
      setById('syn-uni-2', synUni === 2 || synUni === 3);
      setById('osc-p', synthOledMode === 'osc');
      setById('osc-e', synthOledMode === 'env');
      setById('flt-t', synthOledMode === 'flt');
      setById('flt-e', synthOledMode === 'flt' && synP.envAmount > 0.05);
      setById('flt-on', synP.cutoff < 12000);
    }

    setById('m-whl', modMorphOn);
    setById('m-at', atMorphOn);
    setById('m-ped', pedMorphOn);
    setById('transp-top-led', transposeSemitones !== 0);
    setById('transp-led', transposeSemitones !== 0);
    setById('live-led', liveMode);
    setById('secedit-led', secEditMode);
    m[76] = soloBackupRef.current !== null; // SOLO button LED
    setById('kb-hold', kbHold);
    setById('arp-run', arpOn);
    m[101] = arpSync; // ARP MST CLK LED
    m[102] = !arpOn; // ARP POLY LED
    setById('arp-mode', arpOn); // ARP LED
    m[105] = synthOledMode === 'arp'; // ARP MENU LED

    // Bind Layer Effects LEDs strictly to currently focused FX rack (1 of 7 layers)
    setById('mod1-on', fxRack.mod1.enabled);
    m[152] = Boolean(fxRack.mod1.variation);
    setById('mod2-on', fxRack.mod2.enabled);
    m[156] = Boolean(fxRack.mod2.variation);
    setById('amp-on', fxRack.ampEq.enabled);
    setById('amp-drive-on', fxRack.ampEq.drive > 0.05);
    m[160] = Boolean(fxRack.ampEq.variation);
    setById('dly-on', fxRack.delay.enabled);
    m[163] = Boolean(fxRack.delay.sync);
    m[167] = Boolean(fxRack.delay.pingPong && fxRack.delay.sync);
    setById('dly-ana', Boolean(fxRack.delay.analog) || fxRack.delay.lpFilter <= 3000);
    const dlyFMode = fxRack.delay.filterMode ?? 'LP';
    setById('dly-hp', dlyFMode === 'HP' || dlyFMode === 'BP');
    setById('dly-lp', dlyFMode === 'LP' || dlyFMode === 'BP');
    m[174] = Boolean(fxRack.delay.pingPong);
    setById('dly-fx1', fxRack.delay.pingPong && !fxRack.delay.sync);
    setById('dly-fx2', fxRack.delay.sync && fxRack.delay.pingPong);
    setById('dly-fx3', fxRack.delay.feedback >= 0.65);
    setById('rev-on', fxRack.reverb.enabled);
    m[183] = Boolean(fxRack.reverb.variation);
    setById('rev-brt', fxRack.reverb.tone === 'Bright' || fxRack.reverb.damp <= 0.25);
    setById('rev-drk', fxRack.reverb.tone === 'Dark' || fxRack.reverb.damp >= 0.65);
    const compActive = program.masterCompRatio > 1.2;
    setById('comp-on', compActive);
    m[177] = compActive;
    m[178] = Boolean(fxRack.comp?.fast);
    const anyFxOn =
      fxRack.mod1.enabled ||
      fxRack.mod2.enabled ||
      fxRack.ampEq.enabled ||
      fxRack.delay.enabled ||
      fxRack.reverb.enabled;
    setById('fx-master-on', anyFxOn);

    setById('fxf-org-a', fxFocusLayer === 'organA' || fxFocusLayer === 'organB');
    setById('fxf-pno-a', fxFocusLayer === 'pianoA');
    setById('fxf-pno-b', fxFocusLayer === 'pianoB');
    setById('fxf-syn-a', fxFocusLayer === 'synthA');
    setById('fxf-syn-b', fxFocusLayer === 'synthB');
    setById('fxf-syn-c', fxFocusLayer === 'synthC');

    setById('scene2-led', program.scene === 2);

    const progIdx = programs.findIndex((p) => p.id === selectedProgramId);
    PROG_SLOT_LEDS.forEach((li, i) => {
      m[li] = progIdx >= 0 && i === progIdx % 8;
    });

    SPLIT_COUNT_LEDS.forEach((li, i) => {
      m[li] = splitOn && i < 3;
    });
    KEYBED_SPLIT_LEDS.forEach((li, i) => {
      if (!splitOn) {
        m[li] = false;
        return;
      }
      const lit = program.splitPoints.some((sp) => {
        let bestIdx = 0;
        let bestDist = 999;
        SPLIT_ANCHORS.forEach((a, ai) => {
          const d = Math.abs(a - sp);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = ai;
          }
        });
        return bestIdx === i;
      });
      m[li] = lit;
    });

    const applyZone = (leds: number[], zone: LayerZone) => {
      const z = zoneLits(zone);
      leds.forEach((li, i) => {
        m[li] = splitOn ? z[i] : true;
      });
    };
    applyZone(ORGAN_KB_ZONE_LEDS, program.layers[activeOrganLayer].zone);
    applyZone(PIANO_KB_ZONE_LEDS, program.layers[activePianoLayer].zone);
    applyZone(SYNTH_KB_ZONE_LEDS, program.layers[activeSynthLayer].zone);

    return m;
  }, [
    ledMap,
    isLayerActive,
    program,
    fxRack,
    fxFocusLayer,
    activeOrganLayer,
    activePianoLayer,
    activeSynthLayer,
    programs,
    selectedProgramId,
    splitOn,
    synthOledMode,
    modMorphOn,
    atMorphOn,
    pedMorphOn,
    transposeSemitones,
    liveMode,
    secEditMode,
    kbHold,
    arpOn,
    arpSync,
    arpMode,
  ]);

  const applyKnob = useCallback(
    (idx: number, val: number, stepDelta: number) => {
      const syn = program.layers[activeSynthLayer].synth;
      const pno = program.layers[activePianoLayer].piano;

      switch (idx) {
        case 0:
          onChangeMasterLevel(val);
          showPopup('MASTER LVL', `${Math.round(val * 100)}%`);
          break;
        case 1:
          onUpdateFx(activeOrganLayer, 'ampEq', { drive: val, enabled: val > 0.04 });
          showPopup('ROTARY DRV', `${Math.round(val * 100)}%`);
          break;
        case 2: {
          if (Math.abs(stepDelta) >= 1) {
            stepChannelPreset(
              activePianoLayer,
              stepDelta > 0 ? 1 : -1,
              activePianoLayer === 'pianoA' ? 'PIANO A' : 'PIANO B'
            );
          }
          break;
        }
        case 3: {
          if (Math.abs(stepDelta) >= 1 && programs.length > 0) {
            const cur = Math.max(0, programs.findIndex((p) => p.id === selectedProgramId));
            const next = programs[(cur + (stepDelta > 0 ? 1 : -1) + programs.length) % programs.length];
            onSelectProgram(next.id);
            showPopup('PROGRAM', `${next.id} ${next.name}`);
          }
          break;
        }
        case 4:
          if (synthOledMode === 'flt') {
            if (Math.abs(stepDelta) >= 1) {
              const fTypes: NonNullable<SynthParams['filterType']>[] = ['LP24', 'LP12', 'BP12', 'HP24'];
              const cur = fTypes.indexOf(syn?.filterType ?? 'LP24');
              const nextFt = fTypes[(cur + (stepDelta > 0 ? 1 : -1) + fTypes.length) % fTypes.length];
              onUpdateSynth(activeSynthLayer, { filterType: nextFt });
              showPopup('FILTER TYPE', nextFt);
            }
          } else if (synthOledMode === 'env') {
            const nextDec = clamp((syn?.decay ?? 0.5) + stepDelta * 0.08, 0.05, 3.0);
            onUpdateSynth(activeSynthLayer, { decay: Number(nextDec.toFixed(2)) });
            showPopup('OSC DECAY', `${nextDec.toFixed(2)} s`);
          } else if (synthOledMode === 'arp') {
            if (Math.abs(stepDelta) >= 1) {
              const modes: Array<'Up' | 'Down' | 'UpDown' | 'Random'> = ['Up', 'Down', 'UpDown', 'Random'];
              const nextMode = modes[(modes.indexOf(arpMode) + (stepDelta > 0 ? 1 : -1) + modes.length) % modes.length];
              setArpMode(nextMode);
              showPopup('ARP PATTERN', nextMode);
            }
          } else if (Math.abs(stepDelta) >= 1) {
            stepChannelPreset(
              activeSynthLayer,
              stepDelta > 0 ? 1 : -1,
              activeSynthLayer === 'synthA'
                ? 'SYNTH A'
                : activeSynthLayer === 'synthB'
                  ? 'SYNTH B'
                  : 'SYNTH C'
            );
          }
          break;
        case 5: {
          if (synthOledMode === 'flt') {
            const curNorm = clamp(Math.log(Math.max(80, syn?.cutoff ?? 2400) / 80) / Math.log(16000 / 80), 0, 1);
            const nextNorm = clamp(curNorm + stepDelta * 0.06, 0, 1);
            const hz = Math.round(80 * Math.pow(16000 / 80, nextNorm));
            onUpdateSynth(activeSynthLayer, { cutoff: hz });
            showPopup('CUTOFF', `${hz} Hz`);
          } else if (synthOledMode === 'arp') {
            if (Math.abs(stepDelta) >= 1) {
              const nextRng = clamp(arpRange + (stepDelta > 0 ? 1 : -1), 1, 4);
              setArpRange(nextRng);
              showPopup('ARP RANGE', `${nextRng} OCT`);
            }
          } else {
            const nextAtk = clamp((syn?.attack ?? 0.05) + stepDelta * 0.04, 0.002, 2.0);
            onUpdateSynth(activeSynthLayer, { attack: nextAtk });
            showPopup('OSC ATTACK', `${Math.round(nextAtk * 1000)} ms`);
          }
          break;
        }
        case 6: {
          if (synthOledMode === 'flt') {
            const nextRes = Number(clamp((syn?.resonance ?? 1.8) + stepDelta * 0.8, 0.5, 18).toFixed(1));
            onUpdateSynth(activeSynthLayer, { resonance: nextRes });
            showPopup('RESONANCE', `${nextRes}`);
          } else if (synthOledMode === 'arp') {
            if (Math.abs(stepDelta) >= 1) {
              const divs: Array<'1/8' | '1/16' | '1/4'> = ['1/8', '1/16', '1/4'];
              const nextDiv = divs[(divs.indexOf(arpDiv) + (stepDelta > 0 ? 1 : -1) + divs.length) % divs.length];
              setArpDiv(nextDiv);
              showPopup('ARP DIV', nextDiv);
            }
          } else {
            const nextRel = clamp((syn?.release ?? 0.5) + stepDelta * 0.08, 0.03, 4.0);
            onUpdateSynth(activeSynthLayer, { release: nextRel });
            showPopup('AMP RELEASE', `${nextRel.toFixed(2)} s`);
          }
          break;
        }
        case 7:
          onChangeBpm(Math.round(60 + val * 140));
          showPopup('ARP RATE', `${Math.round(60 + val * 140)} BPM`);
          break;
        case 8: {
          const oct = 1 + Math.round(val * 3);
          setArpRange(oct);
          setSynthOledMode('arp');
          showPopup('ARP RANGE', `${oct} OCT`);
          break;
        }
        case 9:
          onUpdateSynth(activeSynthLayer, { glide: Number(val.toFixed(2)) });
          showPopup('GLIDE', val < 0.03 ? 'OFF' : `${Math.round(val * 100)}%`);
          break;
        case 10: {
          const amt = Number(val.toFixed(2));
          const patch: Partial<SynthParams> = { lfoAmount: amt };
          if ((syn?.lfoDest ?? 'Off') === 'Off' && amt > 0.05) {
            patch.lfoDest = 'Filter';
          }
          onUpdateSynth(activeSynthLayer, patch);
          showPopup('LFO AMT', `${Math.round(amt * 100)}%`);
          break;
        }
        case 11: {
          const rate = Number((0.1 + val * 11.9).toFixed(2));
          const patch: Partial<SynthParams> = { lfoRate: rate };
          if ((syn?.lfoDest ?? 'Off') === 'Off') {
            patch.lfoDest = 'Filter';
          }
          onUpdateSynth(activeSynthLayer, patch);
          showPopup('LFO RATE', `${rate.toFixed(1)} Hz`);
          break;
        }
        case 12:
          setSynthOledMode('osc');
          onUpdateSynth(activeSynthLayer, { detune: Math.round(val * 50) });
          showPopup('DETUNE', `${Math.round(val * 50)} ct`);
          break;
        case 13:
          setSynthOledMode('env');
          onUpdateSynth(activeSynthLayer, { decay: Number((0.05 + val * 2.95).toFixed(2)) });
          showPopup('OSC DECAY', `${(0.05 + val * 2.95).toFixed(2)} s`);
          break;
        case 14:
          setSynthOledMode('flt');
          onUpdateSynth(activeSynthLayer, { envAmount: Number(val.toFixed(2)) });
          showPopup('FLT ENV', `${Math.round(val * 100)}%`);
          break;
        case 15: {
          setSynthOledMode('flt');
          const hz = Math.round(80 * Math.pow(16000 / 80, val));
          onUpdateSynth(activeSynthLayer, { cutoff: hz });
          showPopup('CUTOFF', `${hz} Hz`);
          break;
        }
        case 16: {
          setSynthOledMode('flt');
          const res = Number((0.5 + val * 17.5).toFixed(1));
          onUpdateSynth(activeSynthLayer, { resonance: res });
          showPopup('RESONANCE', `${res}`);
          break;
        }
        case 17:
          onUpdateFx(fxFocusLayer, 'mod1', { rate: Number((0.1 + val * 11.9).toFixed(2)), enabled: true });
          showPopup('MOD1 RATE', `${(0.1 + val * 11.9).toFixed(1)} Hz`);
          break;
        case 18:
          onUpdateFx(fxFocusLayer, 'mod1', { amount: Number(val.toFixed(2)), enabled: val > 0.02 });
          showPopup('MOD1 AMT', `${Math.round(val * 100)}%`);
          break;
        case 19:
          onUpdateFx(fxFocusLayer, 'mod2', { rate: Number((0.1 + val * 5.9).toFixed(2)), enabled: true });
          showPopup('MOD2 RATE', `${(0.1 + val * 5.9).toFixed(1)} Hz`);
          break;
        case 20:
          onUpdateFx(fxFocusLayer, 'mod2', {
            mix: Number(val.toFixed(2)),
            depth: Number(val.toFixed(2)),
            enabled: val > 0.02,
          });
          showPopup('MOD2 MIX', `${Math.round(val * 100)}%`);
          break;
        case 21:
          onUpdateFx(fxFocusLayer, 'ampEq', { drive: Number(val.toFixed(2)), enabled: true });
          showPopup('AMP DRIVE', `${Math.round(val * 100)}%`);
          break;
        case 22: {
          const midFreq = Math.round(200 + val * 3800);
          onUpdateFx(fxFocusLayer, 'ampEq', { midFreq, enabled: true });
          showPopup('EQ MID FREQ', `${midFreq} Hz`);
          break;
        }
        case 23:
          onUpdateFx(fxFocusLayer, 'ampEq', { bass: Number((-12 + val * 24).toFixed(1)), enabled: true });
          showPopup('EQ BASS', `${(-12 + val * 24).toFixed(1)} dB`);
          break;
        case 24:
          onUpdateFx(fxFocusLayer, 'ampEq', { mid: Number((-12 + val * 24).toFixed(1)), enabled: true });
          showPopup('EQ MID', `${(-12 + val * 24).toFixed(1)} dB`);
          break;
        case 25:
          onUpdateFx(fxFocusLayer, 'ampEq', { treble: Number((-12 + val * 24).toFixed(1)), enabled: true });
          showPopup('EQ TREBLE', `${(-12 + val * 24).toFixed(1)} dB`);
          break;
        case 26: {
          const ms = Math.round(40 + val * 1160);
          onUpdateFx(fxFocusLayer, 'delay', { timeMs: ms, sync: false, enabled: true });
          showPopup('DLY TIME', `${ms} ms`);
          break;
        }
        case 27:
          onUpdateFx(fxFocusLayer, 'delay', { feedback: Number((val * 0.84).toFixed(2)), enabled: true });
          showPopup('DLY FDBK', `${Math.round(val * 84)}%`);
          break;
        case 28:
          onUpdateFx(fxFocusLayer, 'delay', { mix: Number(val.toFixed(2)), enabled: val > 0.02 });
          showPopup('DLY MIX', `${Math.round(val * 100)}%`);
          break;
        case 29: {
          const thr = Math.round(-4 - val * 32);
          const ratio = Number((1 + val * 6).toFixed(1));
          onUpdateMasterComp({
            masterCompThreshold: thr,
            masterCompRatio: ratio,
          });
          showPopup('MST COMP', val < 0.04 ? 'OFF' : `${Math.round(val * 100)}% (${thr}dB)`);
          break;
        }
        case 30:
          onUpdateFx(fxFocusLayer, 'reverb', { mix: Number(val.toFixed(2)), enabled: val > 0.02 });
          showPopup('REV MIX', `${Math.round(val * 100)}%`);
          break;
      }
    },
    [
      program,
      programs,
      selectedProgramId,
      activeOrganLayer,
      activeSynthLayer,
      activePianoLayer,
      fxFocusLayer,
      synthOledMode,
      arpMode,
      arpRange,
      arpDiv,
      onChangeMasterLevel,
      onUpdateFx,
      stepChannelPreset,
      onSelectProgram,
      onUpdateSynth,
      onChangeBpm,
      onUpdateMasterComp,
      showPopup,
    ]
  );

  const handleButtonClick = useCallback(
    (b: BakedButton, shiftKey: boolean) => {
      const shift = shiftKey || shiftLatch;
      const findLedIdx = (id: string) => LED_INDEX_BY_ID.get(id);
      const orgP = program.layers[activeOrganLayer].organ;
      const pnoP = program.layers[activePianoLayer].piano;
      const synP = program.layers[activeSynthLayer].synth;

      switch (b.index) {
        case 6: {
          if (shift) {
            const dst: 'organA' | 'organB' = activeOrganLayer === 'organA' ? 'organB' : 'organA';
            const srcBars = orgP?.drawbars ?? [0, 8, 8, 6, 5, 6, 7, 7, 4];
            onUpdateOrgan(dst, { drawbars: [...srcBars] as OrganParams['drawbars'] });
            setShiftLatch(false);
            showPopup('ORG SYNC', `${activeOrganLayer.toUpperCase()} -> ${dst.toUpperCase()}`);
            return;
          }
          const li = findLedIdx('org-preset');
          const wasPresetOn = li !== undefined ? Boolean(ledMap[li]) : false;
          if (!wasPresetOn) {
            const preset = ORG_DRAWBAR_PRESETS[orgPresetIdxRef.current];
            onUpdateOrgan(activeOrganLayer, {
              drawbars: [...preset.bars] as OrganParams['drawbars'],
              ...(preset.perc ? { percussion: preset.perc } : {}),
            });
            if (li !== undefined) setLedMap((m) => ({ ...m, [li]: true }));
            showPopup('ORG PRESET', preset.name);
          } else {
            orgPresetIdxRef.current = (orgPresetIdxRef.current + 1) % ORG_DRAWBAR_PRESETS.length;
            if (orgPresetIdxRef.current === 0) {
              if (li !== undefined) setLedMap((m) => ({ ...m, [li]: false }));
              showPopup('ORG PRESET', 'LIVE DRAWBARS');
            } else {
              const preset = ORG_DRAWBAR_PRESETS[orgPresetIdxRef.current];
              onUpdateOrgan(activeOrganLayer, {
                drawbars: [...preset.bars] as OrganParams['drawbars'],
                ...(preset.perc ? { percussion: preset.perc } : {}),
              });
              showPopup('ORG PRESET', preset.name);
            }
          }
          return;
        }
        case 7:
        case 8: {
          const up = b.index === 8;
          const layer = program.layers[activeOrganLayer];
          if (shift) {
            const idx = (ZONES.indexOf(layer.zone) + (up ? 1 : -1) + ZONES.length) % ZONES.length;
            onUpdateLayer(activeOrganLayer, { zone: ZONES[idx] });
            setShiftLatch(false);
            showPopup('ORG ZONE', ZONES[idx]);
          } else {
            const nextOct = clamp(layer.octave + (up ? 1 : -1), -2, 2);
            onUpdateLayer(activeOrganLayer, { octave: nextOct });
            showPopup('ORG OCT', `${nextOct >= 0 ? `+${nextOct}` : nextOct}`);
          }
          return;
        }
        case 20:
        case 21: {
          const up = b.index === 21;
          const layer = program.layers[activePianoLayer];
          if (shift) {
            const idx = (ZONES.indexOf(layer.zone) + (up ? 1 : -1) + ZONES.length) % ZONES.length;
            onUpdateLayer(activePianoLayer, { zone: ZONES[idx] });
            setShiftLatch(false);
            showPopup('PNO ZONE', ZONES[idx]);
          } else {
            const nextOct = clamp(layer.octave + (up ? 1 : -1), -2, 2);
            onUpdateLayer(activePianoLayer, { octave: nextOct });
            showPopup('PNO OCT', `${nextOct >= 0 ? `+${nextOct}` : nextOct}`);
          }
          return;
        }
        case 60:
        case 61: {
          const up = b.index === 61;
          const layer = program.layers[activeSynthLayer];
          if (shift) {
            const idx = (ZONES.indexOf(layer.zone) + (up ? 1 : -1) + ZONES.length) % ZONES.length;
            onUpdateLayer(activeSynthLayer, { zone: ZONES[idx] });
            setShiftLatch(false);
            showPopup('SYN ZONE', ZONES[idx]);
          } else {
            const nextOct = clamp(layer.octave + (up ? 1 : -1), -2, 2);
            onUpdateLayer(activeSynthLayer, { octave: nextOct });
            showPopup('SYN OCT', `${nextOct >= 0 ? `+${nextOct}` : nextOct}`);
          }
          return;
        }
        case 31: {
          const now = performance.now();
          const taps = tapTimesRef.current.filter((t) => now - t < 2000);
          taps.push(now);
          tapTimesRef.current = taps.slice(-4);
          let nextBpm = program.bpm;
          if (shift) {
            nextBpm = 120;
            setShiftLatch(false);
          } else if (taps.length >= 2) {
            const intervals: number[] = [];
            for (let i = 1; i < taps.length; i++) intervals.push(taps[i] - taps[i - 1]);
            const avg = intervals.reduce((a, c) => a + c, 0) / intervals.length;
            nextBpm = clamp(Math.round(60000 / Math.max(200, avg)), 40, 220);
          } else {
            const presets = [96, 110, 120, 128];
            const idx = presets.indexOf(program.bpm);
            nextBpm = presets[(idx + 1) % presets.length];
          }
          onChangeBpm(nextBpm);
          const ledIdx = findLedIdx('mst-clk-led');
          if (ledIdx !== undefined) {
            setLedMap((m) => ({ ...m, [ledIdx]: true }));
            window.setTimeout(() => setLedMap((m) => ({ ...m, [ledIdx]: false })), 180);
          }
          showPopup('MST CLK', `${nextBpm} BPM`);
          return;
        }
        case 32: {
          onPanic();
          if (shift) {
            const next = transposeSemitones >= 7 ? -5 : transposeSemitones + 1;
            onChangeTranspose(next);
            if (next !== 0) setSavedTranspose(next);
            setShiftLatch(false);
            showPopup('TRANSPOSE', `${next > 0 ? `+${next}` : next} ST`);
          } else if (transposeSemitones !== 0) {
            setSavedTranspose(transposeSemitones);
            onChangeTranspose(0);
            showPopup('TRANSPOSE', 'OFF (0 ST)');
          } else {
            const next = savedTranspose || 2;
            onChangeTranspose(next);
            showPopup('TRANSPOSE', `+${next} ST`);
          }
          return;
        }
        case 33: {
          const ledIdx = findLedIdx('store-led');
          if (ledIdx !== undefined) {
            setLedMap((m) => ({ ...m, [ledIdx]: true }));
            window.setTimeout(() => setLedMap((m) => ({ ...m, [ledIdx]: false })), 600);
          }
          if (shift) {
            onExportPatch();
            setShiftLatch(false);
            showPopup('EXPORT JSON', program.id);
          } else if (onSaveToSlot) {
            onSaveToSlot();
            showPopup('STORED SLOT', program.id);
          } else {
            onExportPatch();
            showPopup('STORED JSON', program.id);
          }
          return;
        }
        case 34:
        case 35: {
          if (programs.length === 0) {
            if (shift) setShiftLatch(false);
            showPopup('PROGRAM', 'BANCO VAZIO');
            return;
          }
          const cur = Math.max(0, programs.findIndex((p) => p.id === selectedProgramId));
          const step = (b.index === 35 ? 1 : -1) * (shift ? 4 : 1);
          const next = programs[((cur + step) % programs.length + programs.length) % programs.length];
          if (shift) setShiftLatch(false);
          if (next) {
            onSelectProgram(next.id);
            showPopup(shift ? 'BANK JUMP' : 'PROGRAM', `${next.id} ${next.name}`);
          }
          return;
        }
        case 38: {
          const orgLib = audioEngine.sampleLibrary.getChannelState(activeOrganLayer);
          if (orgLib.presets.length > 0) {
            stepChannelPreset(activeOrganLayer, 1, 'ORG LOAD');
          } else {
            plibOrgIdxRef.current = (plibOrgIdxRef.current + 1) % ORG_LIB_PRESETS.length;
            const p = ORG_LIB_PRESETS[plibOrgIdxRef.current];
            onUpdateLayer(activeOrganLayer, { enabled: true, customInstrument: null });
            onUpdateOrgan(activeOrganLayer, p.patch);
            showPopup('ORG LIB', p.name);
          }
          const li = findLedIdx('plib-org');
          if (li !== undefined) {
            setLedMap((m) => ({ ...m, [li]: true }));
            window.setTimeout(() => setLedMap((m) => ({ ...m, [li]: false })), 350);
          }
          return;
        }
        case 39: {
          stepChannelPreset(activePianoLayer, 1, 'PNO LOAD');
          const li = findLedIdx('plib-pno');
          if (li !== undefined) {
            setLedMap((m) => ({ ...m, [li]: true }));
            window.setTimeout(() => setLedMap((m) => ({ ...m, [li]: false })), 350);
          }
          return;
        }
        case 40: {
          stepChannelPreset(activeSynthLayer, 1, 'SYN LOAD');
          const li = findLedIdx('plib-syn');
          if (li !== undefined) {
            setLedMap((m) => ({ ...m, [li]: true }));
            window.setTimeout(() => setLedMap((m) => ({ ...m, [li]: false })), 350);
          }
          return;
        }
        case 49: {
          if (shift) {
            setShiftLatch(false);
            showPopup('PRESET INFO', program.category.toUpperCase());
            return;
          }
          const order: Array<'layers' | 'list' | 'monitor'> = ['layers', 'list', 'monitor'];
          const next = order[(order.indexOf(mainOledMode) + 1) % order.length];
          setMainOledMode(next);
          showPopup('PROG VIEW', next.toUpperCase());
          return;
        }
        case 50: {
          if (shift) {
            soloBackupRef.current = null;
            onUndoProgram?.();
            setShiftLatch(false);
            showPopup('UNDO', `${program.id} RESTORED`);
            return;
          }
          if (soloBackupRef.current) {
            const restore = soloBackupRef.current;
            soloBackupRef.current = null;
            ALL_LAYER_IDS.forEach((lid) => {
              onUpdateLayer(lid, { enabled: restore[lid] });
            });
            showPopup('SOLO', 'OFF');
          } else {
            const snapshot = {} as Record<LayerId, boolean>;
            ALL_LAYER_IDS.forEach((lid) => {
              snapshot[lid] = program.layers[lid].enabled;
            });
            soloBackupRef.current = snapshot;
            ALL_LAYER_IDS.forEach((lid) => {
              onUpdateLayer(lid, { enabled: lid === fxFocusLayer });
            });
            showPopup('SOLO', fxFocusLayer.toUpperCase());
          }
          return;
        }
        case 51: {
          if (shift) {
            onUpdateLayer(fxFocusLayer, { enabled: true, level: 0.78, octave: 0, zone: 'All' });
            if (fxFocusLayer.startsWith('organ')) {
              onUpdateOrgan(fxFocusLayer as 'organA' | 'organB', {
                model: 'B3',
                drawbars: [8, 8, 8, 0, 0, 0, 0, 0, 0],
                percussion: 'Off',
                vibratoOn: false,
              });
            } else if (fxFocusLayer.startsWith('piano')) {
              onUpdatePiano(fxFocusLayer as 'pianoA' | 'pianoB', {
                model: 'White Grand',
                timbre: 'Mid',
                brightness: 0.72,
                softRelease: false,
                unison: 0,
              });
            } else {
              onUpdateSynth(fxFocusLayer as 'synthA' | 'synthB' | 'synthC', {
                waveform: 'Saw',
                sampleName: undefined,
                cutoff: 4200,
                resonance: 1.5,
                envAmount: 0.45,
                detune: 12,
                attack: 0.01,
                decay: 0.5,
                sustain: 0.75,
                release: 0.35,
                glide: 0,
                voiceMode: 'Poly',
              });
            }
            setShiftLatch(false);
            showPopup('LAYER INIT', fxFocusLayer.toUpperCase());
            return;
          }
          const nextEdit = !secEditMode;
          setSecEditMode(nextEdit);
          showPopup('SEC EDIT', nextEdit ? 'FOCUSED' : 'ALL');
          return;
        }
        case 52: {
          if (shift) {
            if (fxFocusLayer.startsWith('organ')) {
              const dst: 'organA' | 'organB' = activeOrganLayer === 'organA' ? 'organB' : 'organA';
              const src = program.layers[activeOrganLayer];
              if (src.organ) {
                onUpdateLayer(dst, { enabled: true, level: src.level, zone: src.zone, octave: src.octave });
                onUpdateOrgan(dst, { ...src.organ, drawbars: [...src.organ.drawbars] as OrganParams['drawbars'] });
                onSelectOrganLayer(dst);
                showPopup('COPY -> PASTE', `${activeOrganLayer.toUpperCase()} -> ${dst.toUpperCase()}`);
              }
            } else if (fxFocusLayer.startsWith('piano')) {
              const dst: 'pianoA' | 'pianoB' = activePianoLayer === 'pianoA' ? 'pianoB' : 'pianoA';
              const src = program.layers[activePianoLayer];
              if (src.piano) {
                onUpdateLayer(dst, { enabled: true, level: src.level, zone: src.zone, octave: src.octave });
                onUpdatePiano(dst, { ...src.piano });
                onSelectPianoLayer(dst);
                showPopup('COPY -> PASTE', `${activePianoLayer.toUpperCase()} -> ${dst.toUpperCase()}`);
              }
            } else {
              const srcSyn = program.layers[activeSynthLayer];
              const dstSyn: 'synthA' | 'synthB' | 'synthC' =
                activeSynthLayer === 'synthA' ? 'synthB' : activeSynthLayer === 'synthB' ? 'synthC' : 'synthA';
              if (srcSyn.synth) {
                onUpdateLayer(dstSyn, { enabled: true, level: srcSyn.level, zone: srcSyn.zone, octave: srcSyn.octave });
                onUpdateSynth(dstSyn, { ...srcSyn.synth });
                onSelectSynthLayer(dstSyn);
                showPopup('COPY -> PASTE', `${activeSynthLayer.toUpperCase()} -> ${dstSyn.toUpperCase()}`);
              }
            }
            setShiftLatch(false);
            return;
          }
          const next = mainOledMode === 'monitor' ? 'layers' : 'monitor';
          setMainOledMode(next);
          showPopup('MONITOR', next === 'monitor' ? 'LAYER STATUS' : 'LAYERS');
          return;
        }
        case 53:
        case 82: {
          if (shiftKey || (shiftLatch && (mainOledMode !== 'layers' || synthOledMode !== 'osc' || oledPopup !== null))) {
            setShiftLatch(false);
            setOledPopup(null);
            setMainOledMode('layers');
            setSynthOledMode('osc');
            onParamHint(null);
            return;
          }
          const nextShift = !shiftLatch;
          setShiftLatch(nextShift);
          showPopup('SHIFT', nextShift ? 'ON' : 'OFF');
          return;
        }
        case 65: {
          if (shift) {
            const nextSync = !arpSync;
            setArpSync(nextSync);
            setShiftLatch(false);
            showPopup('ARP MST CLK', nextSync ? 'ON' : 'OFF');
            return;
          }
          if (synthOledMode === 'arp') {
            const divs: Array<'1/8' | '1/16' | '1/4'> = ['1/8', '1/16', '1/4'];
            const nextDiv = divs[(divs.indexOf(arpDiv) + 1) % divs.length];
            setArpDiv(nextDiv);
            showPopup('ARP DIV', `${nextDiv} (${arpMode})`);
          } else {
            setSynthOledMode('arp');
            showPopup('ARP MENU', `${arpMode} · ${arpDiv} · ${arpRange} OCT`);
          }
          return;
        }
        case 90: {
          if (shift) {
            const nextAna = !fxRack.delay.analog;
            onUpdateFx(fxFocusLayer, 'delay', {
              analog: nextAna,
              lpFilter: nextAna ? 2100 : 6400,
              enabled: true,
            });
            setShiftLatch(false);
            showPopup('DLY ANALOG', nextAna ? 'ON (2.1k)' : 'OFF (6.4k)');
            return;
          }
          const now = performance.now();
          const taps = dlyTapTimesRef.current.filter((t) => now - t < 2000);
          taps.push(now);
          dlyTapTimesRef.current = taps.slice(-4);
          let nextMs = fxRack.delay.timeMs;
          if (taps.length >= 2) {
            const intervals: number[] = [];
            for (let i = 1; i < taps.length; i++) intervals.push(taps[i] - taps[i - 1]);
            const avg = intervals.reduce((a, c) => a + c, 0) / intervals.length;
            nextMs = clamp(Math.round(avg), 40, 1200);
          } else {
            const stepMs = [250, 375, 500, 625];
            const idx = stepMs.findIndex((m) => Math.abs(m - fxRack.delay.timeMs) < 35);
            nextMs = stepMs[(idx + 1) % stepMs.length];
          }
          onUpdateFx(fxFocusLayer, 'delay', { timeMs: nextMs, sync: false, enabled: true });
          const tapLed = findLedIdx('dly-tap');
          if (tapLed !== undefined) {
            setLedMap((m) => ({ ...m, [tapLed]: true }));
            window.setTimeout(() => setLedMap((m) => ({ ...m, [tapLed]: false })), 180);
          }
          showPopup('DLY TAP', `${nextMs} ms`);
          return;
        }
      }

      if (b.toggle_led) {
        const id = b.toggle_led;
        const li = findLedIdx(id);
        const curOn = li !== undefined ? Boolean(computedLeds[li]) : false;
        const nextOn = !curOn;
        if (li !== undefined) setLedMap((m) => ({ ...m, [li]: nextOn }));

        switch (id) {
          case 'rotary-organ': {
            if (shift) {
              const micIdx = findLedIdx('rotary-mic');
              const nextMic = micIdx !== undefined ? !Boolean(ledMap[micIdx]) : true;
              if (micIdx !== undefined) setLedMap((m) => ({ ...m, [micIdx]: nextMic }));
              setShiftLatch(false);
              showPopup('ROTARY MIC', nextMic ? 'CLOSE MIC' : 'AMBIENT');
              return;
            }
            const nextEnabled = !(orgP?.rotaryEnabled !== false);
            onUpdateOrgan(activeOrganLayer, {
              rotaryEnabled: nextEnabled,
              rotarySpeed: nextEnabled && orgP?.rotarySpeed === 'Stop' ? 'Slow' : orgP?.rotarySpeed ?? 'Slow',
            });
            showPopup('ROTARY SPK', nextEnabled ? 'ON' : 'BYPASS');
            return;
          }
          case 'org-vib-on': {
            const nextVib = !(orgP?.vibratoOn);
            onUpdateOrgan(activeOrganLayer, { vibratoOn: nextVib });
            showPopup('VIB / CHORUS', nextVib ? (orgP?.vibratoMode ?? 'C3') : 'OFF');
            return;
          }
          case 'perc-soft': {
            if (shift) {
              const polyIdx = 24; // perc POLY LED
              const nextPoly = !Boolean(ledMap[polyIdx]);
              setLedMap((m) => ({ ...m, [polyIdx]: nextPoly }));
              setShiftLatch(false);
              showPopup('PERC MODE', nextPoly ? 'POLY' : 'SINGLE');
              return;
            }
            const nextSoft = !(orgP?.percSoft);
            onUpdateOrgan(activeOrganLayer, { percSoft: nextSoft });
            showPopup('PERC LEVEL', nextSoft ? 'SOFT' : 'NORMAL');
            return;
          }
          case 'm-whl': {
            if (shift) {
              setModMorphOn(false);
              setAtMorphOn(false);
              setPedMorphOn(false);
              audioEngine.setModMorphEnabled(false);
              audioEngine.setAtMorphEnabled(false);
              audioEngine.setPedMorphEnabled(false);
              setShiftLatch(false);
              showPopup('MORPH', 'CLEARED ALL');
              return;
            }
            const nextMorph = !modMorphOn;
            setModMorphOn(nextMorph);
            audioEngine.setModMorphEnabled(nextMorph);
            showPopup('WHEEL MORPH', nextMorph ? 'ASSIGNED' : 'OFF');
            return;
          }
          case 'm-at': {
            if (shift) {
              setModMorphOn(false);
              setAtMorphOn(false);
              setPedMorphOn(false);
              audioEngine.setModMorphEnabled(false);
              audioEngine.setAtMorphEnabled(false);
              audioEngine.setPedMorphEnabled(false);
              setShiftLatch(false);
              showPopup('MORPH', 'CLEARED ALL');
              return;
            }
            const nextAt = !atMorphOn;
            setAtMorphOn(nextAt);
            audioEngine.setAtMorphEnabled(nextAt);
            showPopup('AT MORPH', nextAt ? 'ACTIVE' : 'OFF');
            return;
          }
          case 'm-ped': {
            if (shift) {
              setModMorphOn(false);
              setAtMorphOn(false);
              setPedMorphOn(false);
              audioEngine.setModMorphEnabled(false);
              audioEngine.setAtMorphEnabled(false);
              audioEngine.setPedMorphEnabled(false);
              setShiftLatch(false);
              showPopup('MORPH', 'CLEARED ALL');
              return;
            }
            const nextPed = !pedMorphOn;
            setPedMorphOn(nextPed);
            audioEngine.setPedMorphEnabled(nextPed);
            showPopup('PEDAL MORPH', nextPed ? 'ACTIVE' : 'OFF');
            return;
          }
          case 'live-led': {
            const nextLive = !liveMode;
            setLiveMode(nextLive);
            showPopup('LIVE MODE', nextLive ? 'ON' : 'OFF');
            return;
          }
          case 'kb-hold': {
            const nextHold = !kbHold;
            setKbHold(nextHold);
            if (!nextHold) {
              heldLatchNotesRef.current.forEach((midi) => onNoteOff(midi));
              heldLatchNotesRef.current.clear();
              arpInputNotesRef.current.clear();
            }
            showPopup('KB HOLD', nextHold ? 'LATCHED' : 'OFF');
            return;
          }
          case 'arp-run': {
            const nextArp = !arpOn;
            setArpOn(nextArp);
            setSynthOledMode(nextArp ? 'arp' : 'osc');
            showPopup('ARPEGGIATOR', nextArp ? `RUN (${arpMode})` : 'STOP');
            return;
          }
          case 'arp-mode': {
            if (shift) {
              const modes: Array<'Up' | 'Down' | 'UpDown' | 'Random'> = ['Up', 'Down', 'UpDown', 'Random'];
              const nextMode = modes[(modes.indexOf(arpMode) + 1) % modes.length];
              setArpMode(nextMode);
              setSynthOledMode('arp');
              setShiftLatch(false);
              showPopup('ARP PATTERN', nextMode);
              return;
            }
            const nextArp = !arpOn;
            setArpOn(nextArp);
            setSynthOledMode(nextArp ? 'arp' : 'osc');
            showPopup('ARP / POLY', nextArp ? `ARP (${arpMode})` : 'POLY');
            return;
          }
          case 'vib-menu': {
            const rates = [3.6, 5.2, 7.2];
            const cur = synP?.lfoRate ?? 5.2;
            const nextRate = rates.find((r) => r > cur + 0.3) ?? rates[0];
            onUpdateSynth(activeSynthLayer, {
              lfoRate: nextRate,
              vibrato: (synP?.vibrato ?? 'Off') === 'Off' ? 'On' : synP?.vibrato,
            });
            showPopup('VIB RATE', `${nextRate.toFixed(1)} Hz`);
            return;
          }
          case 'lfo-wf': {
            const wfs: NonNullable<SynthParams['lfoWaveform']>[] = ['Sine', 'Triangle', 'Square', 'S&H'];
            const cur = wfs.indexOf(synP?.lfoWaveform ?? 'Sine');
            const nextWf = wfs[(cur + 1) % wfs.length];
            const patch: Partial<SynthParams> = { lfoWaveform: nextWf };
            if ((synP?.lfoDest ?? 'Off') === 'Off') patch.lfoDest = 'Filter';
            onUpdateSynth(activeSynthLayer, patch);
            showPopup('LFO WAVE', nextWf);
            return;
          }
          case 'osc-p': {
            setSynthOledMode('osc');
            const detunes = [0, 12, 24, 38];
            const cur = synP?.detune ?? 12;
            const nextDetune = detunes.find((d) => d > cur + 2) ?? detunes[0];
            onUpdateSynth(activeSynthLayer, { detune: nextDetune });
            showPopup('OSC DETUNE', `${nextDetune} ct`);
            return;
          }
          case 'osc-e': {
            setSynthOledMode('env');
            const curAtk = synP?.attack ?? 0.05;
            const preset =
              curAtk < 0.02
                ? { name: 'PUNCH', attack: 0.035, decay: 0.5, release: 0.38 }
                : curAtk < 0.15
                  ? { name: 'WARM PAD', attack: 0.42, decay: 1.4, release: 1.35 }
                  : { name: 'PLUCK', attack: 0.005, decay: 0.28, release: 0.2 };
            onUpdateSynth(activeSynthLayer, {
              attack: preset.attack,
              decay: preset.decay,
              release: preset.release,
            });
            showPopup('OSC ENV', preset.name);
            return;
          }
          case 'flt-t': {
            setSynthOledMode('flt');
            const fTypes: NonNullable<SynthParams['filterType']>[] = ['LP24', 'LP12', 'BP12', 'HP24'];
            const cur = fTypes.indexOf(synP?.filterType ?? 'LP24');
            const nextFt = fTypes[(cur + 1) % fTypes.length];
            onUpdateSynth(activeSynthLayer, { filterType: nextFt });
            showPopup('FILTER TYPE', nextFt);
            return;
          }
          case 'flt-e': {
            setSynthOledMode('flt');
            const envs = [0.25, 0.55, 0.88, 0.0];
            const cur = synP?.envAmount ?? 0.5;
            const foundIdx = envs.findIndex((e) => Math.abs(e - cur) < 0.12);
            const nextEnv = foundIdx >= 0 ? envs[(foundIdx + 1) % envs.length] : envs[0];
            onUpdateSynth(activeSynthLayer, { envAmount: nextEnv });
            showPopup('FLT ENV', `${Math.round(nextEnv * 100)}%`);
            return;
          }
          case 'flt-on': {
            setSynthOledMode('flt');
            const curCut = synP?.cutoff ?? 2400;
            if (curCut >= 12000) {
              const restored = fltCutoffBackupRef.current[activeSynthLayer] ?? 2100;
              onUpdateSynth(activeSynthLayer, { cutoff: restored });
              showPopup('FILTER ON', `${restored} Hz`);
            } else {
              fltCutoffBackupRef.current[activeSynthLayer] = curCut;
              onUpdateSynth(activeSynthLayer, { cutoff: 15500 });
              showPopup('FILTER', 'BYPASS (OPEN)');
            }
            return;
          }
          case 'org-on':
            onUpdateLayer('organA', { enabled: nextOn });
            onUpdateLayer('organB', { enabled: nextOn });
            if (nextOn && !program.layers[fxFocusLayer]?.enabled) {
              onSelectFxFocusLayer('organA');
            }
            showPopup('ORGAN', nextOn ? 'ON' : 'OFF');
            return;
          case 'org-a': {
            if (shift) {
              const nextSus = !(program.layers[activeOrganLayer].sustainEnabled !== false);
              onUpdateLayer(activeOrganLayer, { sustainEnabled: nextSus });
              setShiftLatch(false);
              showPopup('ORG SUSTPED', nextSus ? 'ON' : 'OFF');
              return;
            }
            const isFocused = activeOrganLayer === 'organA';
            const wasEnabled = program.layers.organA.enabled;
            onSelectOrganLayer('organA');
            if (!wasEnabled) {
              onUpdateLayer('organA', { enabled: true });
              if (!program.layers[fxFocusLayer]?.enabled) onSelectFxFocusLayer('organA');
              showPopup('ORGAN A', 'ON');
            } else if (!isFocused) {
              showPopup('ORGAN A', 'FOCUSED');
            } else {
              onUpdateLayer('organA', { enabled: false });
              showPopup('ORGAN A', 'OFF');
            }
            return;
          }
          case 'org-b': {
            if (shift) {
              const nextPs = !Boolean(program.layers[activeOrganLayer].pitchStickEnabled);
              onUpdateLayer(activeOrganLayer, { pitchStickEnabled: nextPs });
              setShiftLatch(false);
              showPopup('ORG PSTICK', nextPs ? 'ON' : 'OFF');
              return;
            }
            const isFocused = activeOrganLayer === 'organB';
            const wasEnabled = program.layers.organB.enabled;
            onSelectOrganLayer('organB');
            if (!wasEnabled) {
              onUpdateLayer('organB', { enabled: true });
              if (!program.layers[fxFocusLayer]?.enabled) onSelectFxFocusLayer('organB');
              showPopup('ORGAN B', 'ON');
            } else if (!isFocused) {
              showPopup('ORGAN B', 'FOCUSED');
            } else {
              onUpdateLayer('organB', { enabled: false });
              showPopup('ORGAN B', 'OFF');
            }
            return;
          }
          case 'pno-on':
            onUpdateLayer('pianoA', { enabled: nextOn });
            onUpdateLayer('pianoB', { enabled: nextOn });
            if (nextOn && !program.layers[fxFocusLayer]?.enabled) {
              onSelectFxFocusLayer('pianoA');
            }
            showPopup('PIANO', nextOn ? 'ON' : 'OFF');
            return;
          case 'pno-a': {
            if (shift) {
              const nextSus = !(program.layers[activePianoLayer].sustainEnabled !== false);
              onUpdateLayer(activePianoLayer, { sustainEnabled: nextSus });
              setShiftLatch(false);
              showPopup('PNO SUSTPED', nextSus ? 'ON' : 'OFF');
              return;
            }
            const isFocused = activePianoLayer === 'pianoA';
            const wasEnabled = program.layers.pianoA.enabled;
            onSelectPianoLayer('pianoA');
            if (!wasEnabled) {
              onUpdateLayer('pianoA', { enabled: true });
              if (!program.layers[fxFocusLayer]?.enabled) onSelectFxFocusLayer('pianoA');
              showPopup('PIANO A', 'ON');
            } else if (!isFocused) {
              showPopup('PIANO A', 'FOCUSED');
            } else {
              onUpdateLayer('pianoA', { enabled: false });
              showPopup('PIANO A', 'OFF');
            }
            return;
          }
          case 'pno-b': {
            if (shift) {
              const nextPs = !Boolean(program.layers[activePianoLayer].pitchStickEnabled);
              onUpdateLayer(activePianoLayer, { pitchStickEnabled: nextPs });
              setShiftLatch(false);
              showPopup('PNO PSTICK', nextPs ? 'ON' : 'OFF');
              return;
            }
            const isFocused = activePianoLayer === 'pianoB';
            const wasEnabled = program.layers.pianoB.enabled;
            onSelectPianoLayer('pianoB');
            if (!wasEnabled) {
              onUpdateLayer('pianoB', { enabled: true });
              if (!program.layers[fxFocusLayer]?.enabled) onSelectFxFocusLayer('pianoB');
              showPopup('PIANO B', 'ON');
            } else if (!isFocused) {
              showPopup('PIANO B', 'FOCUSED');
            } else {
              onUpdateLayer('pianoB', { enabled: false });
              showPopup('PIANO B', 'OFF');
            }
            return;
          }
          case 'syn-on':
            onUpdateLayer('synthA', { enabled: nextOn });
            onUpdateLayer('synthB', { enabled: nextOn });
            onUpdateLayer('synthC', { enabled: nextOn });
            if (nextOn && !program.layers[fxFocusLayer]?.enabled) {
              onSelectFxFocusLayer('synthA');
            }
            showPopup('SYNTH', nextOn ? 'ON' : 'OFF');
            return;
          case 'syn-a': {
            if (shift) {
              const nextSus = !(program.layers[activeSynthLayer].sustainEnabled !== false);
              onUpdateLayer(activeSynthLayer, { sustainEnabled: nextSus });
              setShiftLatch(false);
              showPopup('SYN SUSTPED', nextSus ? 'ON' : 'OFF');
              return;
            }
            const isFocused = activeSynthLayer === 'synthA';
            const wasEnabled = program.layers.synthA.enabled;
            onSelectSynthLayer('synthA');
            if (!wasEnabled) {
              onUpdateLayer('synthA', { enabled: true });
              if (!program.layers[fxFocusLayer]?.enabled) onSelectFxFocusLayer('synthA');
              showPopup('SYNTH A', 'ON');
            } else if (!isFocused) {
              showPopup('SYNTH A', 'FOCUSED');
            } else {
              onUpdateLayer('synthA', { enabled: false });
              showPopup('SYNTH A', 'OFF');
            }
            return;
          }
          case 'syn-b': {
            if (shift) {
              const nextPs = !(program.layers[activeSynthLayer].pitchStickEnabled !== false);
              onUpdateLayer(activeSynthLayer, { pitchStickEnabled: nextPs });
              setShiftLatch(false);
              showPopup('SYN PSTICK', nextPs ? 'ON' : 'OFF');
              return;
            }
            const isFocused = activeSynthLayer === 'synthB';
            const wasEnabled = program.layers.synthB.enabled;
            onSelectSynthLayer('synthB');
            if (!wasEnabled) {
              onUpdateLayer('synthB', { enabled: true });
              if (!program.layers[fxFocusLayer]?.enabled) onSelectFxFocusLayer('synthB');
              showPopup('SYNTH B', 'ON');
            } else if (!isFocused) {
              showPopup('SYNTH B', 'FOCUSED');
            } else {
              onUpdateLayer('synthB', { enabled: false });
              showPopup('SYNTH B', 'OFF');
            }
            return;
          }
          case 'syn-c': {
            const isFocused = activeSynthLayer === 'synthC';
            const wasEnabled = program.layers.synthC.enabled;
            onSelectSynthLayer('synthC');
            if (!wasEnabled) {
              onUpdateLayer('synthC', { enabled: true });
              if (!program.layers[fxFocusLayer]?.enabled) onSelectFxFocusLayer('synthC');
              showPopup('SYNTH C', 'ON');
            } else if (!isFocused) {
              showPopup('SYNTH C', 'FOCUSED');
            } else {
              onUpdateLayer('synthC', { enabled: false });
              showPopup('SYNTH C', 'OFF');
            }
            return;
          }
          case 'rotary-stop':
            onUpdateOrgan(activeOrganLayer, {
              rotaryEnabled: true,
              rotarySpeed: nextOn ? 'Stop' : 'Slow',
            });
            showPopup('ROTARY', nextOn ? 'STOP' : 'SLOW');
            return;
          case 'perc-on':
            onUpdateOrgan(activeOrganLayer, { percussion: nextOn ? '3rd' : 'Off' });
            showPopup('PERCUSSION', nextOn ? '3RD ON' : 'OFF');
            return;
          case 'perc-third':
            onUpdateOrgan(activeOrganLayer, { percussion: nextOn ? '3rd' : '2nd' });
            showPopup('PERC HARM', nextOn ? '3RD' : '2ND');
            return;
          case 'perc-fast':
            onUpdateOrgan(activeOrganLayer, { percFast: nextOn });
            showPopup('PERC DECAY', nextOn ? 'FAST' : 'SLOW');
            return;
          case 'store-led':
            if (onSaveToSlot) {
              onSaveToSlot();
              showPopup('STORED SLOT', program.id);
            } else {
              onExportPatch();
              showPopup('STORED JSON', program.id);
            }
            return;
          case 'scene2-led':
            onChangeScene(program.scene === 2 ? 1 : 2);
            showPopup('SCENE', program.scene === 2 ? 'I' : 'II');
            return;
          case 'syn-keep': {
            setSynthOledMode('osc');
            if (shift) {
              setShiftLatch(false);
            }
            stepChannelPreset(
              activeSynthLayer,
              1,
              activeSynthLayer === 'synthA'
                ? 'SYNTH A'
                : activeSynthLayer === 'synthB'
                  ? 'SYNTH B'
                  : 'SYNTH C'
            );
            return;
          }
          case 'fx-master-on': {
            const anyFxOn =
              fxRack.mod1.enabled ||
              fxRack.mod2.enabled ||
              fxRack.ampEq.enabled ||
              fxRack.delay.enabled ||
              fxRack.reverb.enabled;
            if (anyFxOn) {
              fxBackupRef.current = {
                mod1: fxRack.mod1.enabled,
                mod2: fxRack.mod2.enabled,
                ampEq: fxRack.ampEq.enabled,
                delay: fxRack.delay.enabled,
                reverb: fxRack.reverb.enabled,
              };
              onUpdateFx(fxFocusLayer, 'mod1', { enabled: false });
              onUpdateFx(fxFocusLayer, 'mod2', { enabled: false });
              onUpdateFx(fxFocusLayer, 'ampEq', { enabled: false });
              onUpdateFx(fxFocusLayer, 'delay', { enabled: false });
              onUpdateFx(fxFocusLayer, 'reverb', { enabled: false });
              showPopup('EFFECTS', `${fxFocusLayer.toUpperCase()} OFF`);
            } else {
              const restore = fxBackupRef.current;
              const hasAnyStored =
                restore &&
                (restore.mod1 || restore.mod2 || restore.ampEq || restore.delay || restore.reverb);
              if (hasAnyStored && restore) {
                onUpdateFx(fxFocusLayer, 'mod1', { enabled: restore.mod1 });
                onUpdateFx(fxFocusLayer, 'mod2', { enabled: restore.mod2 });
                onUpdateFx(fxFocusLayer, 'ampEq', { enabled: restore.ampEq });
                onUpdateFx(fxFocusLayer, 'delay', { enabled: restore.delay });
                onUpdateFx(fxFocusLayer, 'reverb', { enabled: restore.reverb });
              } else {
                onUpdateFx(fxFocusLayer, 'mod2', { enabled: true });
                onUpdateFx(fxFocusLayer, 'delay', { enabled: true });
                onUpdateFx(fxFocusLayer, 'reverb', { enabled: true });
              }
              showPopup('EFFECTS', `${fxFocusLayer.toUpperCase()} ON`);
            }
            return;
          }
          case 'mod1-on':
            onUpdateFx(fxFocusLayer, 'mod1', { enabled: !fxRack.mod1.enabled });
            showPopup('MOD 1', !fxRack.mod1.enabled ? 'ON' : 'OFF');
            return;
          case 'mod2-on':
            onUpdateFx(fxFocusLayer, 'mod2', { enabled: !fxRack.mod2.enabled });
            showPopup('MOD 2', !fxRack.mod2.enabled ? 'ON' : 'OFF');
            return;
          case 'amp-on':
            onUpdateFx(fxFocusLayer, 'ampEq', { enabled: !fxRack.ampEq.enabled });
            showPopup('AMP / EQ', !fxRack.ampEq.enabled ? 'ON' : 'OFF');
            return;
          case 'dly-on':
            onUpdateFx(fxFocusLayer, 'delay', { enabled: !fxRack.delay.enabled });
            showPopup('DELAY', !fxRack.delay.enabled ? 'ON' : 'OFF');
            return;
          case 'rev-on':
            onUpdateFx(fxFocusLayer, 'reverb', { enabled: !fxRack.reverb.enabled });
            showPopup('REVERB', !fxRack.reverb.enabled ? 'ON' : 'OFF');
            return;
          case 'comp-on':
            if (shift) {
              const nextFast = !fxRack.comp?.fast;
              onUpdateFx(fxFocusLayer, 'comp', { fast: nextFast, enabled: true });
              setShiftLatch(false);
              showPopup('COMP SPEED', nextFast ? 'FAST' : 'NORMAL');
              return;
            }
            onUpdateMasterComp({
              masterCompRatio: program.masterCompRatio > 1.2 ? 1.0 : 3.2,
              masterCompThreshold: program.masterCompRatio > 1.2 ? -4 : -16,
            });
            showPopup('MST COMP', program.masterCompRatio > 1.2 ? 'OFF' : 'ON (-16dB)');
            return;
        }
        return;
      }

      if (b.toggle_pair) {
        const [aId] = b.toggle_pair.split(',');
        if (aId === 'rotary-slow') {
          if (shift) {
            const morphIdx = findLedIdx('rotary-morph');
            const nextMorph = morphIdx !== undefined ? !Boolean(ledMap[morphIdx]) : true;
            if (morphIdx !== undefined) setLedMap((m) => ({ ...m, [morphIdx]: nextMorph }));
            setShiftLatch(false);
            showPopup('ROTARY MORPH', nextMorph ? 'ASSIGNED' : 'OFF');
            return;
          }
          const cur = orgP?.rotarySpeed ?? 'Slow';
          const nextSpeed = cur === 'Fast' ? 'Slow' : 'Fast';
          onUpdateOrgan(activeOrganLayer, { rotaryEnabled: true, rotarySpeed: nextSpeed });
          showPopup('ROTARY', nextSpeed.toUpperCase());
          return;
        }
        if (aId === 'syn-mode-ana') {
          setSynthOledMode('osc');
          stepChannelPreset(
            activeSynthLayer,
            1,
            activeSynthLayer === 'synthA'
              ? 'SYNTH A'
              : activeSynthLayer === 'synthB'
                ? 'SYNTH B'
                : 'SYNTH C'
          );
          return;
        }
        return;
      }

      if (b.cycle_leds) {
        if (b.cycle_leds === 'pno-t-brt,pno-t-mid,pno-t-sft') {
          const order: PianoParams['timbre'][] = ['Bright', 'Mid', 'Soft'];
          const cur = order.indexOf(pnoP?.timbre ?? 'Mid');
          const next = order[(cur + 1) % order.length];
          onUpdatePiano(activePianoLayer, { timbre: next });
          showPopup('PIANO TIMBRE', next);
          return;
        }
        if (b.cycle_leds === 'pno-softrel,pno-strres,pno-pednoise') {
          const curStep = pnoP?.softRelease
            ? 0
            : (pnoP?.stringResonance ?? 0) >= 0.75
              ? 1
              : (pnoP?.releaseNoise ?? 0) >= 0.65
                ? 2
                : -1;
          const nextStep = curStep === -1 ? 0 : curStep === 0 ? 1 : curStep === 1 ? 2 : -1;
          if (nextStep === 0) {
            onUpdatePiano(activePianoLayer, { softRelease: true, stringResonance: 0.45, releaseNoise: 0.25 });
            showPopup('PIANO ACOUSTIC', 'SOFT RELEASE');
          } else if (nextStep === 1) {
            onUpdatePiano(activePianoLayer, { softRelease: false, stringResonance: 0.9, releaseNoise: 0.25 });
            showPopup('PIANO ACOUSTIC', 'STRING RES');
          } else if (nextStep === 2) {
            onUpdatePiano(activePianoLayer, { softRelease: false, stringResonance: 0.55, releaseNoise: 0.8 });
            showPopup('PIANO ACOUSTIC', 'PEDAL NOISE');
          } else {
            onUpdatePiano(activePianoLayer, { softRelease: false, stringResonance: 0.3, releaseNoise: 0.15 });
            showPopup('PIANO ACOUSTIC', 'NATURAL');
          }
          return;
        }
        if (b.cycle_leds === 'v-mono,v-leg') {
          const order: NonNullable<SynthParams['voiceMode']>[] = ['Poly', 'Mono', 'Legato'];
          const cur = order.indexOf(synP?.voiceMode ?? 'Poly');
          const next = order[(cur + 1) % order.length];
          onUpdateSynth(activeSynthLayer, { voiceMode: next });
          showPopup('VOICE MODE', next.toUpperCase());
          return;
        }
        if (b.cycle_leds === 'vib-whl,vib-dly,vib-on') {
          const order: NonNullable<SynthParams['vibrato']>[] = ['Wheel', 'Delay', 'On', 'Off'];
          const cur = order.indexOf(synP?.vibrato ?? 'Off');
          const next = order[(cur + 1) % order.length];
          onUpdateSynth(activeSynthLayer, { vibrato: next });
          showPopup('SYN VIBRATO', next.toUpperCase());
          return;
        }
        if (b.cycle_leds === 'dly-fx1,dly-fx2,dly-fx3') {
          const dly = fxRack.delay;
          const curStep =
            dly.feedback >= 0.65 ? 2 : dly.sync && dly.pingPong ? 1 : dly.pingPong ? 0 : -1;
          const nextStep = curStep === -1 ? 0 : curStep === 0 ? 1 : curStep === 1 ? 2 : -1;
          if (nextStep === 0) {
            onUpdateFx(fxFocusLayer, 'delay', { enabled: true, pingPong: true, sync: false, feedback: 0.42 });
            showPopup('DLY FDBK FX', 'PING-PONG');
          } else if (nextStep === 1) {
            onUpdateFx(fxFocusLayer, 'delay', { enabled: true, pingPong: true, sync: true, feedback: 0.48 });
            showPopup('DLY FDBK FX', 'SYNC ECHO');
          } else if (nextStep === 2) {
            onUpdateFx(fxFocusLayer, 'delay', { enabled: true, pingPong: true, sync: true, feedback: 0.72 });
            showPopup('DLY FDBK FX', 'SPACE WASH');
          } else {
            onUpdateFx(fxFocusLayer, 'delay', { pingPong: false, sync: false, feedback: 0.32 });
            showPopup('DLY FDBK FX', 'CLEAN');
          }
          return;
        }
        if (b.cycle_leds === 'rev-brt,rev-drk') {
          const curDamp = fxRack.reverb.damp;
          if (curDamp > 0.25 && curDamp < 0.65) {
            onUpdateFx(fxFocusLayer, 'reverb', { damp: 0.12, tone: 'Bright', enabled: true });
            showPopup('REV TONE', 'BRIGHT');
          } else if (curDamp <= 0.25) {
            onUpdateFx(fxFocusLayer, 'reverb', { damp: 0.78, tone: 'Dark', enabled: true });
            showPopup('REV TONE', 'DARK');
          } else {
            onUpdateFx(fxFocusLayer, 'reverb', { damp: 0.42, tone: 'Normal', enabled: true });
            showPopup('REV TONE', 'NORMAL');
          }
          return;
        }
        return;
      }

      if (b.cycle_3) {
        if (b.cycle_3 === 'pno-uni-1,pno-uni-2') {
          const next = ((pnoP?.unison ?? 0) + 1) % 4;
          onUpdatePiano(activePianoLayer, { unison: next });
          showPopup('PNO UNISON', next === 0 ? 'OFF' : `LEVEL ${next}`);
          return;
        }
        if (b.cycle_3 === 'pno-touch-m,pno-touch-h') {
          const order: NonNullable<PianoParams['touch']>[] = ['Light', 'Medium', 'Heavy'];
          const cur = order.indexOf(pnoP?.touch ?? 'Medium');
          const next = order[(cur + 1) % order.length];
          onUpdatePiano(activePianoLayer, { touch: next });
          showPopup('KB TOUCH', next.toUpperCase());
          return;
        }
        if (b.cycle_3 === 'pno-comp-1,pno-comp-2') {
          const next = ((pnoP?.dynComp ?? 0) + 1) % 4;
          onUpdatePiano(activePianoLayer, { dynComp: next });
          showPopup('DYN COMP', next === 0 ? 'OFF' : `LEVEL ${next}`);
          return;
        }
        if (b.cycle_3 === 'lfo-d1,lfo-d2') {
          const order: NonNullable<SynthParams['lfoDest']>[] = ['Off', 'Filter', 'Pitch', 'Both'];
          const cur = order.indexOf(synP?.lfoDest ?? 'Off');
          const next = order[(cur + 1) % order.length];
          onUpdateSynth(activeSynthLayer, { lfoDest: next });
          showPopup('LFO DEST', next.toUpperCase());
          return;
        }
        if (b.cycle_3 === 'amp-v1,amp-v2') {
          const next = ((synP?.ampVelSens ?? 2) + 1) % 4;
          onUpdateSynth(activeSynthLayer, { ampVelSens: next });
          showPopup('AMP VEL', next === 0 ? 'FIXED' : `SENS ${next}`);
          return;
        }
        if (b.cycle_3 === 'syn-uni-1,syn-uni-2') {
          const curUni = (synP?.detune ?? 0) >= 36 ? 3 : (synP?.detune ?? 0) >= 22 ? 2 : (synP?.detune ?? 0) >= 8 ? 1 : 0;
          const nextUni = (curUni + 1) % 4;
          const detunes = [0, 14, 28, 45];
          const patch: Partial<SynthParams> = { detune: detunes[nextUni] };
          if (nextUni > 0 && synP?.waveform === 'Saw') patch.waveform = 'Supersaw';
          onUpdateSynth(activeSynthLayer, patch);
          showPopup('SYN UNISON', nextUni === 0 ? 'OFF' : `LEVEL ${nextUni}`);
          return;
        }
        if (b.cycle_3 === 'dly-hp,dly-lp') {
          if (shift) {
            const nextPp = !fxRack.delay.pingPong;
            onUpdateFx(fxFocusLayer, 'delay', { pingPong: nextPp, enabled: true });
            setShiftLatch(false);
            showPopup('DLY PING-PONG', nextPp ? 'ON' : 'OFF');
            return;
          }
          const curMode = fxRack.delay.filterMode ?? 'LP';
          if (curMode === 'Off') {
            onUpdateFx(fxFocusLayer, 'delay', { lpFilter: 6200, filterMode: 'HP', enabled: true });
            showPopup('DLY FILTER', 'HP / BRIGHT');
          } else if (curMode === 'HP') {
            onUpdateFx(fxFocusLayer, 'delay', { lpFilter: 1900, filterMode: 'LP', enabled: true });
            showPopup('DLY FILTER', 'LP WARM (1.9k)');
          } else if (curMode === 'LP') {
            onUpdateFx(fxFocusLayer, 'delay', { lpFilter: 1200, filterMode: 'BP', enabled: true });
            showPopup('DLY FILTER', 'BP LO-FI');
          } else {
            onUpdateFx(fxFocusLayer, 'delay', { lpFilter: 8200, filterMode: 'Off' });
            showPopup('DLY FILTER', 'FLAT');
          }
          return;
        }
        return;
      }

      if (b.prog_btn) {
        const target = programs[b.prog_btn - 1];
        if (target) {
          onSelectProgram(target.id);
          showPopup('PROGRAM', `${target.id} ${target.name}`);
        }
        return;
      }

      if (b.split_btn) {
        if (shift) {
          const cfs: SplitCrossfade[] = ['Off', 'Small', 'Large'];
          const nextCf = cfs[(cfs.indexOf(program.splitCrossfade) + 1) % cfs.length];
          onChangeCrossfade(nextCf);
          setShiftLatch(false);
          showPopup('CROSSFADE', nextCf.toUpperCase());
          return;
        }
        setSplitOn((prev) => {
          const next = !prev;
          audioEngine.setSplitEnabled(next);
          showPopup('SPLIT', next ? 'ON' : 'OFF');
          return next;
        });
        return;
      }

      if (b.fx_focus) {
        if (shift && b.fx_focus === 'organ') {
          ALL_LAYER_IDS.forEach((lid) => {
            onUpdateFx(lid, 'mod1', { enabled: false });
            onUpdateFx(lid, 'mod2', { enabled: false });
            onUpdateFx(lid, 'ampEq', { enabled: false });
            onUpdateFx(lid, 'delay', { enabled: false });
            onUpdateFx(lid, 'reverb', { enabled: false });
          });
          setShiftLatch(false);
          showPopup('ALL FX OFF', 'ALL 7 LAYERS');
          return;
        }
        let nextFocus: LayerId = fxFocusLayer;
        if (b.fx_focus === 'organ') {
          nextFocus = fxFocusLayer === 'organA' ? 'organB' : 'organA';
        } else if (b.fx_focus === 'piano') {
          nextFocus = fxFocusLayer === 'pianoA' ? 'pianoB' : 'pianoA';
        } else {
          nextFocus =
            fxFocusLayer === 'synthA'
              ? 'synthB'
              : fxFocusLayer === 'synthB'
                ? 'synthC'
                : 'synthA';
        }
        onSelectFxFocusLayer(nextFocus);
        showPopup('FX FOCUS', nextFocus.toUpperCase());
        return;
      }

      if (b.cycle_btn) {
        const group = b.cycle_btn;
        if (shift) {
          if (group === 'fx-mod1') {
            const nextVar = !fxRack.mod1.variation;
            onUpdateFx(fxFocusLayer, 'mod1', { variation: nextVar, enabled: true });
            setShiftLatch(false);
            showPopup('MOD1 VAR', nextVar ? 'ON' : 'OFF');
            return;
          }
          if (group === 'fx-mod2') {
            const nextVar = !fxRack.mod2.variation;
            onUpdateFx(fxFocusLayer, 'mod2', { variation: nextVar, enabled: true });
            setShiftLatch(false);
            showPopup('MOD2 VAR', nextVar ? 'WIDE' : 'STD');
            return;
          }
          if (group === 'fx-amp') {
            const nextVar = !fxRack.ampEq.variation;
            onUpdateFx(fxFocusLayer, 'ampEq', { variation: nextVar, enabled: true });
            setShiftLatch(false);
            showPopup('AMP VAR', nextVar ? 'BOOST' : 'STD');
            return;
          }
          if (group === 'fx-rev') {
            const nextVar = !fxRack.reverb.variation;
            onUpdateFx(fxFocusLayer, 'reverb', { variation: nextVar, enabled: true });
            setShiftLatch(false);
            showPopup('REV CHORALE', nextVar ? 'ON' : 'OFF');
            return;
          }
        }

        const groupTris = LAYOUT.tris
          .filter((t) => t.group === group)
          .sort((a, b2) => a.tri_idx - b2.tri_idx);
        const curIdx = groupTris.find((t) => triMap[t.index])?.tri_idx ?? 0;
        const effectiveNextIdx =
          group === 'pno-cat' && shift
            ? (curIdx + groupTris.length - 1) % Math.max(1, groupTris.length)
            : (curIdx + 1) % Math.max(1, groupTris.length);
        if (group === 'pno-cat' && shift) {
          setShiftLatch(false);
        }

        setTriMap((m) => {
          const copy = { ...m };
          groupTris.forEach((t) => {
            copy[t.index] = t.tri_idx === effectiveNextIdx;
          });
          return copy;
        });

        if (group === 'org-model') {
          const nextModel = ORGAN_MODELS_CYCLE[effectiveNextIdx % ORGAN_MODELS_CYCLE.length];
          onUpdateOrgan(activeOrganLayer, { model: nextModel });
          showPopup('ORG MODEL', nextModel);
        } else if (group === 'org-vib') {
          const nextVib = ORG_VIB_MODES[effectiveNextIdx % ORG_VIB_MODES.length];
          onUpdateOrgan(activeOrganLayer, { vibratoMode: nextVib, vibratoOn: true });
          showPopup('SCANNER VIB', nextVib);
        } else if (group === 'pno-cat') {
          const nextCat = PNO_CATEGORY_CYCLE[effectiveNextIdx % PNO_CATEGORY_CYCLE.length];
          const nextModel = PNO_CATEGORY_DEFAULT_MODEL[nextCat];
          onUpdatePiano(activePianoLayer, { category: nextCat, model: nextModel });
          const pnoLib = audioEngine.sampleLibrary.getChannelState(activePianoLayer);
          const matching = pnoLib.presets.filter(
            (p) => inferPianoCategoryFromPreset(p) === nextCat
          );
          if (matching.length > 0) {
            const curMatchIdx = matching.findIndex((p) => p.id === pnoLib.activePresetId);
            const picked = matching[(curMatchIdx + 1) % matching.length] ?? matching[0];
            applyLoadedPresetToLayer(activePianoLayer, picked, { skipCategorySync: true });
            showPopup(`PNO ${nextCat.toUpperCase()}`, picked.presetName);
          } else {
            showPopup('PIANO CAT', nextCat.toUpperCase());
          }
        } else if (group === 'fx-mod1') {
          const nextType = MOD1_CYCLE[effectiveNextIdx % MOD1_CYCLE.length];
          onUpdateFx(fxFocusLayer, 'mod1', { type: nextType, enabled: true });
          showPopup('MOD 1', nextType);
        } else if (group === 'fx-mod2') {
          const nextType = MOD2_CYCLE[effectiveNextIdx % MOD2_CYCLE.length];
          onUpdateFx(fxFocusLayer, 'mod2', { type: nextType, enabled: true });
          showPopup('MOD 2', nextType);
        } else if (group === 'fx-amp') {
          const nextAmp = AMP_CYCLE[effectiveNextIdx % AMP_CYCLE.length];
          onUpdateFx(fxFocusLayer, 'ampEq', { model: nextAmp, enabled: true });
          showPopup('AMP / EQ', nextAmp);
        } else if (group === 'fx-rev') {
          const nextRev = REVERB_CYCLE[effectiveNextIdx % REVERB_CYCLE.length];
          onUpdateFx(fxFocusLayer, 'reverb', { type: nextRev, enabled: true });
          showPopup('REVERB', nextRev);
        }
      }
    },
    [
      shiftLatch,
      program,
      programs,
      selectedProgramId,
      activeOrganLayer,
      activePianoLayer,
      activeSynthLayer,
      fxFocusLayer,
      fxRack,
      computedLeds,
      triMap,
      mainOledMode,
      synthOledMode,
      oledPopup,
      modMorphOn,
      atMorphOn,
      pedMorphOn,
      transposeSemitones,
      savedTranspose,
      liveMode,
      secEditMode,
      kbHold,
      arpOn,
      arpSync,
      arpMode,
      arpDiv,
      arpRange,
      audioEngine,
      onUpdateLayer,
      onSelectOrganLayer,
      onSelectPianoLayer,
      onSelectSynthLayer,
      onSelectFxFocusLayer,
      onChangeTranspose,
      onUpdateOrgan,
      onUpdatePiano,
      onUpdateSynth,
      onUpdateFx,
      onUpdateMasterComp,
      onChangeScene,
      onChangeBpm,
      onChangeCrossfade,
      onSelectProgram,
      onExportPatch,
      onSaveToSlot,
      onUndoProgram,
      onPanic,
      onParamHint,
      onNoteOff,
      applyLoadedPresetToLayer,
      stepChannelPreset,
      showPopup,
    ]
  );

  const midiEncoderAccumRef = useRef<Record<number, number>>({});
  const wheelBoxRef = useRef<{ scale: number; pitchW: number }>({ scale: 1, pitchW: 0 });

  const updatePitchVisual = useCallback((pb: number) => {
    pitchBendRef.current = pb;
    const capEl = pitchCapRef.current;
    if (capEl) {
      const { pitchW } = wheelBoxRef.current;
      const dx = 0.22 * pb * pitchW;
      const dy = -pitchW * 0.22 * pb * 0.17;
      capEl.style.transform = `translate3d(${dx}px, ${dy}px, 0) rotate(-10deg)`;
    }
  }, []);

  const updateModVisual = useCallback((mw: number) => {
    modWheelRef.current = mw;
    const dotEl = modDotRef.current;
    if (dotEl) {
      const s = wheelBoxRef.current.scale;
      const dy = -mw * 0.62 * 86 * s;
      dotEl.style.transform = `translate3d(0, ${dy}px, 0)`;
    }
  }, []);

  const midiExecDepsRef = useRef({
    audioEngine,
    onParamHint,
    onUpdateLayer,
    onUpdateOrgan,
    programLayers: program.layers,
    activeOrganLayer,
    knobVals,
    applyKnob,
    handleButtonClick,
    showPopup,
    updatePitchVisual,
    updateModVisual,
  });
  midiExecDepsRef.current = {
    audioEngine,
    onParamHint,
    onUpdateLayer,
    onUpdateOrgan,
    programLayers: program.layers,
    activeOrganLayer,
    knobVals,
    applyKnob,
    handleButtonClick,
    showPopup,
    updatePitchVisual,
    updateModVisual,
  };

  useEffect(() => {
    if (!onRegisterMidiExecutor) return;
    onRegisterMidiExecutor((controlId, normalizedValue, isTrigger, deltaSteps = 0, behavior = 'absolute') => {
      const d = midiExecDepsRef.current;
      const clampedVal = clamp(normalizedValue, 0, 1);

      if (controlId === 'wheel:pitch') {
        const pb = clampedVal * 2 - 1;
        d.updatePitchVisual(pb);
        d.audioEngine.setPitchBend(pb);
        d.onParamHint(`MIDI Pitch Stick: ${Math.round(pb * 100)}%`);
        return;
      }

      if (controlId === 'wheel:mod') {
        d.updateModVisual(clampedVal);
        d.audioEngine.setModWheel(clampedVal);
        d.onParamHint(`MIDI Mod Wheel: ${Math.round(clampedVal * 100)}%`);
        return;
      }

      if (controlId.startsWith('fader:')) {
        const idx = parseInt(controlId.slice(6), 10);
        const faderLayerIds: LayerId[] = ['organA', 'organB', 'pianoA', 'pianoB', 'synthA', 'synthB', 'synthC'];
        const targetLayer = faderLayerIds[idx];
        if (targetLayer) {
          d.onUpdateLayer(targetLayer, { level: Number(clampedVal.toFixed(2)) });
          d.showPopup(`${targetLayer.toUpperCase()} LVL`, `${Math.round(clampedVal * 100)}%`);
        }
        return;
      }

      if (controlId.startsWith('drawbar:')) {
        const idx = parseInt(controlId.slice(8), 10);
        if (idx >= 0 && idx < 9) {
          const nextStep = Math.round(clampedVal * 8);
          const curBars =
            d.programLayers[d.activeOrganLayer].organ?.drawbars ?? [8, 8, 8, 4, 0, 0, 0, 0, 3];
          const nextBars = [...curBars] as OrganParams['drawbars'];
          nextBars[idx] = nextStep;
          d.onUpdateOrgan(d.activeOrganLayer, { drawbars: nextBars });
          d.showPopup(`DRAWBAR #${idx + 1}`, `${nextStep}/8`);
        }
        return;
      }

      if (controlId.startsWith('knob:')) {
        const idx = parseInt(controlId.slice(5), 10);
        const k = KNOB_BY_INDEX.get(idx);
        if (!k) return;

        if (k.encoder) {
          let steps = deltaSteps;
          if (steps === 0 && behavior !== 'relative') {
            const prev = midiEncoderAccumRef.current[idx] ?? clampedVal;
            const diff = clampedVal - prev;
            if (Math.abs(diff) >= 0.04) {
              steps = diff > 0 ? 1 : -1;
              midiEncoderAccumRef.current[idx] = clampedVal;
            }
          }
          const nextKnobVal = clamp((d.knobVals[idx] ?? k.default_value) + steps * 0.06, 0, 1);
          setKnobVals((prev) => {
            const next = [...prev];
            next[idx] = nextKnobVal;
            return next;
          });
          if (steps !== 0 || isTrigger) {
            d.applyKnob(idx, nextKnobVal, steps !== 0 ? steps : 1);
          }
          return;
        }

        const nextVal =
          behavior === 'relative'
            ? clamp((d.knobVals[idx] ?? k.default_value) + deltaSteps * 0.03, 0, 1)
            : clampedVal;
        setKnobVals((prev) => {
          const next = [...prev];
          next[idx] = nextVal;
          return next;
        });
        d.applyKnob(idx, nextVal, 0);
        return;
      }

      if (controlId.startsWith('btn:')) {
        const idx = parseInt(controlId.slice(4), 10);
        const b = BUTTON_BY_INDEX.get(idx);
        if (!b) return;
        if (behavior === 'momentary' || isTrigger) {
          d.handleButtonClick(b, false);
        }
      }
    });
  }, [onRegisterMidiExecutor]);

  const keysNormBounds = useMemo(() => {
    let minX = 1, minY = 1, maxX = 0, maxY = 0;
    LAYOUT.keys.forEach((k) => {
      minX = Math.min(minX, k.x);
      minY = Math.min(minY, k.y);
      maxX = Math.max(maxX, k.x + k.w);
      maxY = Math.max(maxY, k.y + k.h);
    });
    return { minX, minY, normW: maxX - minX, normH: maxY - minY };
  }, []);

  const keysBbox = useMemo(
    () => mapRect(keysNormBounds.minX, keysNormBounds.minY, keysNormBounds.normW, keysNormBounds.normH, scale),
    [keysNormBounds, mapRect, scale]
  );

  useEffect(() => {
    keybedRectRef.current = null;
  }, [scale, stageSize.width, stageSize.height]);

  const hitTestKey = useCallback((nx: number, ny: number): BakedKey | null => {
    // Check black keys first via binary search on sorted X bounds
    let lo = 0;
    let hi = BLACK_KEYS_SORTED.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const k = BLACK_KEYS_SORTED[mid];
      if (nx < k.x) {
        hi = mid - 1;
      } else if (nx > k.x + k.w) {
        lo = mid + 1;
      } else {
        if (ny >= k.y && ny <= k.y + k.h) return k;
        break;
      }
    }
    // Check white keys via binary search on sorted X bounds
    lo = 0;
    hi = WHITE_KEYS_SORTED.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const k = WHITE_KEYS_SORTED[mid];
      if (nx < k.x) {
        hi = mid - 1;
      } else if (nx > k.x + k.w) {
        lo = mid + 1;
      } else {
        if (ny >= k.y && ny <= k.y + k.h) return k;
        break;
      }
    }
    return null;
  }, []);

  const releasePointerKey = useCallback(
    (pointerId?: number) => {
      const map = pointerHeldNotesRef.current;
      if (map.size === 0) {
        isKeybedDraggingRef.current = false;
        return;
      }
      const releaseEntry = (entry: { rawMidi: number; triggeredMidi: number }) => {
        if (kbHold && heldLatchNotesRef.current.has(entry.triggeredMidi)) {
          return;
        }
        if (arpOn) {
          arpInputNotesRef.current.delete(entry.triggeredMidi);
          return;
        }
        onNoteOff(entry.triggeredMidi);
      };

      if (pointerId !== undefined) {
        const entry = map.get(pointerId);
        if (!entry) return;
        map.delete(pointerId);
        releaseEntry(entry);
      } else {
        const entries = Array.from(map.values());
        map.clear();
        entries.forEach(releaseEntry);
      }
      isKeybedDraggingRef.current = map.size > 0;
    },
    [kbHold, arpOn, onNoteOff]
  );

  useEffect(() => {
    const onWindowBlur = () => releasePointerKey();
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [releasePointerKey]);

  const handleKeybedPointer = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, isDown: boolean) => {
      if (e.pointerType === 'mouse') {
        if (isDown && e.button !== 0) return;
        if (!isDown && (e.buttons & 1) === 0) {
          releasePointerKey(e.pointerId);
          return;
        }
      }
      if (isDown || !keybedRectRef.current) {
        keybedRectRef.current = e.currentTarget.getBoundingClientRect();
      }
      const rect = keybedRectRef.current;
      const prev = pointerHeldNotesRef.current.get(e.pointerId);
      const nx = keysNormBounds.minX + ((e.clientX - rect.left) / Math.max(1, rect.width)) * keysNormBounds.normW;
      let ny = keysNormBounds.minY + ((e.clientY - rect.top) / Math.max(1, rect.height)) * keysNormBounds.normH;
      if (!isDown && prev) {
        // Keep glissando latched even if finger drifts slightly above/below keybed while sliding horizontally
        ny = clamp(ny, keysNormBounds.minY + 0.002, keysNormBounds.minY + keysNormBounds.normH - 0.002);
      }
      const hit = hitTestKey(nx, ny);

      if (hit && (!prev || prev.rawMidi !== hit.midi)) {
        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        // Ultra-tight anti-jitter guard prevents double-trigger on key seams while staying instant on fast slides
        if (!isDown && prev && nowMs - prev.lastMs < 8 && Math.abs(e.clientX - prev.lastX) < 3.5) {
          return;
        }
        if (prev) {
          releasePointerKey(e.pointerId);
        }
        const t = clamp((ny - hit.y) / Math.max(0.001, hit.h), 0, 1);
        const vel = Math.round(28 + t * 99);
        const triggeredMidi = clamp(hit.midi + transposeSemitones, 0, 127);
        pointerHeldNotesRef.current.set(e.pointerId, {
          rawMidi: hit.midi,
          triggeredMidi,
          lastX: e.clientX,
          lastMs: nowMs,
        });
        isKeybedDraggingRef.current = true;
        triggerNoteWithPerformance(hit.midi, vel);
      } else if (!hit && prev && isDown) {
        releasePointerKey(e.pointerId);
      }
    },
    [keysNormBounds, hitTestKey, transposeSemitones, triggerNoteWithPerformance, releasePointerKey]
  );

  const findBayAtClientPoint = useCallback(
    (clientX: number, clientY: number): Exclude<BayFocusMode, 'fit'> | null => {
      if (isIsolatedModule) return null;
      const frame = frameRef.current;
      if (!frame) return null;
      const rect = frameRectRef.current ?? (frameRectRef.current = frame.getBoundingClientRect());
      const px = clientX - rect.left - camera.offsetX;
      const py = clientY - rect.top - camera.offsetY;
      if (!isStacked && py > DECK_BOTTOM_PX * scale) return null;
      const found = BAY_META.find((m) => {
        const b = LAYOUT.bays[m.key];
        if (!b) return false;
        const box = mapRect(b.x, b.y, b.w, b.h, scale);
        return px >= box.left && px <= box.left + box.width && py >= box.top && py <= box.top + box.height;
      });
      return found ? found.focus : null;
    },
    [isIsolatedModule, isStacked, mapRect, scale, camera.offsetX, camera.offsetY]
  );

  const handleFrameMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (isKeybedDraggingRef.current || isIsolatedModule) return;
      const next = findBayAtClientPoint(e.clientX, e.clientY);
      setHoveredBay((prev) => (prev === next ? prev : next));
    },
    [findBayAtClientPoint, isIsolatedModule]
  );

  const orgLayer = program.layers[activeOrganLayer];
  const pnoLayer = program.layers[activePianoLayer];
  const synLayer = program.layers[activeSynthLayer];

  const resolveSectionPreset = (preferred: LayerId, siblings: LayerId[]) => {
    const ordered = [preferred, ...siblings.filter((id) => id !== preferred)];
    const readPreset = (id: LayerId) => {
      const st = audioEngine.sampleLibrary.getChannelState(id);
      const active =
        st.presets.find((p) => p.id === st.activePresetId) ??
        (st.presets.length > 0 ? st.presets[0] : null);
      return {
        layerId: id,
        state: st,
        preset: active ?? program.layers[id].customInstrument ?? null,
      };
    };
    const pref = readPreset(preferred);
    if (pref.preset) return pref;
    for (const id of ordered) {
      if (id === preferred || !program.layers[id].enabled) continue;
      const cand = readPreset(id);
      if (cand.preset) return cand;
    }
    for (const id of ordered) {
      if (id === preferred) continue;
      const cand = readPreset(id);
      if (cand.preset) return cand;
    }
    return pref;
  };

  const orgDisplay = resolveSectionPreset(activeOrganLayer, ['organA', 'organB']);
  const pnoDisplay = resolveSectionPreset(activePianoLayer, ['pianoA', 'pianoB']);
  const synDisplay = resolveSectionPreset(activeSynthLayer, ['synthA', 'synthB', 'synthC']);

  const orgLoadedPreset = orgDisplay.preset;
  const pnoLoadedPreset = pnoDisplay.preset;
  const synLoadedPreset = synDisplay.preset;
  const synLibState = synDisplay.state;
  const synPresetCount = synLibState.presets.length;
  const synPresetIndex = synLoadedPreset
    ? Math.max(0, synLibState.presets.findIndex((p) => p.id === synLoadedPreset.id)) + 1
    : 0;

  const faderLevels = [
    program.layers.organA.level,
    program.layers.organB.level,
    program.layers.pianoA.level,
    program.layers.pianoB.level,
    program.layers.synthA.level,
    program.layers.synthB.level,
    program.layers.synthC.level,
  ];
  const faderLayers: LayerId[] = ['organA', 'organB', 'pianoA', 'pianoB', 'synthA', 'synthB', 'synthC'];
  const drawbarValues = orgLayer.organ?.drawbars ?? [8, 8, 8, 4, 0, 0, 0, 0, 3];

  const mainOled = LAYOUT.oleds.main;
  const synthOled = LAYOUT.oleds.synth;
  const rPitch = LAYOUT.wheels.pitch_stick;
  const rMod = LAYOUT.wheels.mod_wheel;

  const pitchBox = rPitch ? mapRect(rPitch.x, rPitch.y, rPitch.w, rPitch.h, scale) : null;
  const modBox = rMod ? mapRect(rMod.x, rMod.y, rMod.w, rMod.h, scale) : null;
  wheelBoxRef.current.scale = scale;
  wheelBoxRef.current.pitchW = pitchBox ? pitchBox.width : 0;

  const keyPlateW = !isStacked ? fullPlateW : STACK_W * scale;
  const keyPlateH = !isStacked ? fullPlateH : (CHASSIS_H / KEY_SRC_H) * KEY_H * scale;

  const knobsLayer = useMemo(
    () =>
      LAYOUT.knobs.map((k) => {
        if (!isControlVisible(k.x, k.w, k.y)) return null;
        const val = knobVals[k.index] ?? k.default_value;
        const angleDeg = k.encoder ? val * 360 : -135 + val * 270;
        const spriteName = k.encoder ? 'knob_encoder_cap' : 'knob_pot_cap';
        const spriteW = (k.encoder ? 54 : 56) * scale;
        const hitSize = (k.encoder ? 28 : 32) * scale;
        const box = mapRect(k.x, k.y, k.w, k.h, scale);
        const cx = box.left + box.width * 0.5;
        const cy = box.top + box.height * 0.5;
        const shadowR = (k.encoder ? 13 : 14) * scale;
        const dotRad = ((angleDeg - 90) * Math.PI) / 180;
        const label = KNOB_LABELS[k.index] ?? `Knob ${k.index}`;
        const ctrlId = `knob:${k.index}`;
        const isArmed = armedMidiControlId === ctrlId;
        const isMapped = Boolean(mappedControlIds?.has(ctrlId));

        return (
          <div
            key={k.index}
            className="nd-knob-hit"
            title={`${label} (${Math.round(val * 100)}%)`}
            onContextMenu={(e) => openMidiContextMenu(ctrlId, e)}
            onPointerEnter={() => {
              onParamHint(
                midiLearnActive
                  ? `MIDI LEARN: Clique em ${label}`
                  : `${label}: ${Math.round(val * 100)}%`
              );
            }}
            onPointerLeave={() => {
              onParamHint(null);
            }}
            onPointerDown={(e) => {
              if (e.button === 2) return;
              e.stopPropagation();
              if (midiLearnActive && onArmMidiControl) {
                onArmMidiControl(ctrlId);
                return;
              }
              const targetEl = e.currentTarget;
              try {
                targetEl.setPointerCapture(e.pointerId);
              } catch {
                // Ignore capture failures
              }
              let lastY = e.clientY;
              let acc = 0;
              let cur = knobVals[k.index] ?? k.default_value;
              const onMove = (me: PointerEvent) => {
                if (me.pointerId !== e.pointerId) return;
                const dy = (lastY - me.clientY) / scale;
                lastY = me.clientY;
                const delta = dy * 0.0065;
                cur = k.encoder ? cur + delta : clamp(cur + delta, 0, 1);
                setKnobVals((prev) => {
                  const next = [...prev];
                  next[k.index] = cur;
                  return next;
                });
                acc += delta * 6.5;
                const whole = Math.trunc(acc);
                acc -= whole;
                applyKnob(k.index, cur, whole);
              };
              const onUp = (ue: PointerEvent) => {
                if (ue.pointerId !== e.pointerId) return;
                window.removeEventListener('pointermove', onMove);
                window.removeEventListener('pointerup', onUp);
                window.removeEventListener('pointercancel', onUp);
              };
              window.addEventListener('pointermove', onMove);
              window.addEventListener('pointerup', onUp);
              window.addEventListener('pointercancel', onUp);
            }}
            onWheel={(e) => {
              if (e.ctrlKey || e.metaKey) return;
              e.preventDefault();
              e.stopPropagation();
              const delta = -Math.sign(e.deltaY) * 0.05;
              const nextVal = k.encoder ? val + delta : clamp(val + delta, 0, 1);
              setKnobVals((prev) => {
                const next = [...prev];
                next[k.index] = nextVal;
                return next;
              });
              applyKnob(k.index, nextVal, -Math.sign(e.deltaY));
            }}
            style={{
              position: 'absolute',
              left: cx - hitSize * 0.5,
              top: cy - hitSize * 0.5,
              width: hitSize,
              height: hitSize,
              cursor: midiLearnActive ? 'crosshair' : 'ns-resize',
              touchAction: 'none',
              borderRadius: '50%',
              outline: isArmed
                ? '2.5px solid #FFB020'
                : midiLearnActive && isMapped
                  ? '1.5px solid #35E0E8'
                  : undefined,
            }}
          >
            <div
              style={{
                position: 'absolute',
                left: hitSize * 0.5 - shadowR * 1.05,
                top: hitSize * 0.5 - shadowR + 2.6 * scale,
                width: shadowR * 2.1,
                height: shadowR * 2.05,
                borderRadius: '50%',
                background: 'rgba(0,0,0,0.44)',
                pointerEvents: 'none',
              }}
            />
            <div
              className="nd-knob-sprite"
              style={{
                position: 'absolute',
                left: hitSize * 0.5 - spriteW * 0.5,
                top: hitSize * 0.5 - spriteW * 0.5,
                width: spriteW,
                height: spriteW,
                transform: `rotate(${angleDeg}deg)`,
                pointerEvents: 'none',
                ...spriteBgStyle(activeSpritesUrl, activeSpritesManifest, spriteName, spriteW, spriteW),
              }}
            />
            {k.encoder && (
              <div
                style={{
                  position: 'absolute',
                  left: hitSize * 0.5 + Math.cos(dotRad) * 8 * scale - 1.6 * scale,
                  top: hitSize * 0.5 + Math.sin(dotRad) * 8 * scale - 1.6 * scale,
                  width: 3.2 * scale,
                  height: 3.2 * scale,
                  borderRadius: '50%',
                  background: isNordStyle ? '#F5F7FA' : 'rgba(53,224,232,0.9)',
                  boxShadow: `0 0 4px ${isNordStyle ? 'rgba(255,255,255,0.65)' : 'rgba(53,224,232,0.6)'}`,
                  pointerEvents: 'none',
                }}
              />
            )}
          </div>
        );
      }),
    [
      isControlVisible,
      knobVals,
      scale,
      mapRect,
      armedMidiControlId,
      mappedControlIds,
      midiLearnActive,
      onArmMidiControl,
      openMidiContextMenu,
      onParamHint,
      applyKnob,
      activeSpritesUrl,
      activeSpritesManifest,
      isNordStyle,
    ]
  );

  const buttonsLayer = useMemo(
    () =>
      LAYOUT.buttons.map((b) => {
        if (!isControlVisible(b.x, b.w, b.y)) return null;
        const box = mapRect(b.x, b.y, b.w, b.h, scale);
        const isDown = pressedBtn === b.index || ((b.index === 53 || b.index === 82) && shiftLatch);
        const ctrlId = `btn:${b.index}`;
        const isArmed = armedMidiControlId === ctrlId;
        const isMapped = Boolean(mappedControlIds?.has(ctrlId));
        const ctrlLabel = MIDI_CONTROL_BY_ID[ctrlId]?.label ?? `Panel button ${b.index}`;
        const spriteName =
          b.variant === 'grey'
            ? isDown ? 'btn_grey_down' : 'btn_grey_up'
            : b.variant === 'red' || b.variant === 'accent'
              ? isNordStyle
                ? isDown ? 'btn_red_down' : 'btn_red_up'
                : isDown ? 'btn_accent_down' : 'btn_accent_up'
              : isDown ? 'btn_black_down' : 'btn_black_up';

        return (
          <button
            key={b.index}
            type="button"
            className="nd-btn-hit"
            aria-label={ctrlLabel}
            title={midiLearnActive ? `MIDI Learn: ${ctrlLabel}` : ctrlLabel}
            onContextMenu={(e) => openMidiContextMenu(ctrlId, e)}
            onPointerEnter={() => {
              if (midiLearnActive) onParamHint(`MIDI LEARN: ${ctrlLabel}`);
            }}
            onPointerLeave={() => {
              if (midiLearnActive) onParamHint(null);
            }}
            onPointerDown={(e) => {
              if (e.button === 2) return;
              e.stopPropagation();
              setPressedBtn(b.index);
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (midiLearnActive && onArmMidiControl) {
                onArmMidiControl(ctrlId);
                return;
              }
              handleButtonClick(b, e.shiftKey);
            }}
            style={{
              position: 'absolute',
              left: box.left,
              top: box.top,
              width: box.width,
              height: box.height,
              background: 'transparent',
              border: 'none',
              padding: 0,
              cursor: midiLearnActive ? 'crosshair' : 'pointer',
              outline: isArmed
                ? '2px solid #FFB020'
                : midiLearnActive && isMapped
                  ? '1.5px solid #35E0E8'
                  : undefined,
              borderRadius: 2 * scale,
            }}
          >
            {b.vertical ? (
              <div
                className={isDown ? 'nd-btn-sprite is-down' : 'nd-btn-sprite'}
                style={{
                  position: 'absolute',
                  left: box.width * 0.5 - (box.height * 1.45) * 0.5,
                  top: box.height * 0.5 - (box.width * 1.75) * 0.5,
                  width: box.height * 1.45,
                  height: box.width * 1.75,
                  transform: 'rotate(90deg)',
                  pointerEvents: 'none',
                  ...spriteBgStyle(activeSpritesUrl, activeSpritesManifest, spriteName, box.height * 1.45, box.width * 1.75),
                }}
              />
            ) : (
              <div
                className={isDown ? 'nd-btn-sprite is-down' : 'nd-btn-sprite'}
                style={{
                  position: 'absolute',
                  left: -4 * scale,
                  top: -4 * scale,
                  width: box.width + 8 * scale,
                  height: box.height + 8 * scale,
                  pointerEvents: 'none',
                  ...spriteBgStyle(activeSpritesUrl, activeSpritesManifest, spriteName, box.width + 8 * scale, box.height + 8 * scale),
                }}
              />
            )}
          </button>
        );
      }),
    [
      isControlVisible,
      mapRect,
      scale,
      pressedBtn,
      shiftLatch,
      armedMidiControlId,
      mappedControlIds,
      isNordStyle,
      midiLearnActive,
      onArmMidiControl,
      openMidiContextMenu,
      onParamHint,
      handleButtonClick,
      activeSpritesUrl,
      activeSpritesManifest,
    ]
  );

  const ledsLayer = useMemo(
    () =>
      LAYOUT.leds.map((led) => {
        if (!isControlVisible(led.x, led.w, led.y)) return null;
        const box = mapRect(led.x, led.y, led.w, led.h, scale);
        const on = Boolean(computedLeds[led.index]);
        const radius = Math.max(1.8, Math.min(box.width, box.height) * 0.46);
        const isOrgBFxLed = led.id === 'fxf-org-a' && fxFocusLayer === 'organB';
        const col = isOrgBFxLed
          ? greenHex
          : isNordStyle && led.id === 'rotary-slow'
            ? accentHex
            : led.color === 'green'
              ? greenHex
              : led.color === 'amber'
                ? '#FFB020'
                : accentHex;
        if (led.id === 'midi-led') {
          midiLedColorRef.current = col;
        }
        const cx = box.left + box.width * 0.5;
        const cy = box.top + box.height * 0.5;

        return (
          <div
            key={led.index}
            ref={led.id === 'midi-led' ? midiLedRef : undefined}
            style={{
              position: 'absolute',
              left: cx - radius,
              top: cy - radius,
              width: radius * 2,
              height: radius * 2,
              borderRadius: '50%',
              background: on
                ? `radial-gradient(circle at 35% 35%, #ffffff 0%, ${col} 42%, ${col} 100%)`
                : '#2B2226',
              boxShadow:
                on && !isLowMemOrTouch
                  ? `0 0 ${radius * 2.5}px ${col}, 0 0 ${radius * 0.9}px ${col}`
                  : undefined,
              pointerEvents: 'none',
            }}
          />
        );
      }),
    [isControlVisible, mapRect, scale, computedLeds, fxFocusLayer, greenHex, isNordStyle, accentHex, isLowMemOrTouch]
  );

  const trisLayer = useMemo(() => {
    const polys: React.ReactNode[] = [];
    for (let i = 0; i < LAYOUT.tris.length; i++) {
      const t = LAYOUT.tris[i];
      if (!isControlVisible(t.x, t.w, t.y)) continue;
      const box = projectLogicalRect(t.x, t.y, t.w, t.h, isStacked);
      const on = Boolean(triMap[t.index]);
      const tw = Math.max(3, box.width);
      const th = Math.max(3, box.height);
      const x0 = box.left;
      const y0 = box.top;
      const pts =
        t.dir === 'left'
          ? `${x0},${y0 + th * 0.5} ${x0 + tw},${y0} ${x0 + tw},${y0 + th}`
          : t.dir === 'right'
            ? `${x0 + tw},${y0 + th * 0.5} ${x0},${y0} ${x0},${y0 + th}`
            : t.dir === 'up'
              ? `${x0 + tw * 0.5},${y0} ${x0},${y0 + th} ${x0 + tw},${y0 + th}`
              : `${x0 + tw * 0.5},${y0 + th} ${x0},${y0} ${x0 + tw},${y0}`;

      polys.push(
        <polygon key={t.index} points={pts} fill={on ? accentHex : '#2D2428'} />
      );
    }
    return (
      <svg
        viewBox={`0 0 ${designW} ${designH}`}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: designW * scale,
          height: designH * scale,
          pointerEvents: 'none',
          contain: 'layout style paint',
        }}
      >
        {polys}
      </svg>
    );
  }, [isControlVisible, isStacked, designW, designH, scale, triMap, accentHex]);

  return (
    <div
      ref={stageRef}
      onWheel={(e) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          onChangeZoomFactor(e.deltaY < 0 ? 1.12 : 1 / 1.12);
        }
      }}
      onPointerUp={(e) => {
        setPressedBtn(null);
        panStateRef.current.active = false;
        releasePointerKey(e.pointerId);
      }}
      onPointerCancel={(e) => {
        setPressedBtn(null);
        panStateRef.current.active = false;
        pinchStateRef.current.pointers.delete(e.pointerId);
        pinchStateRef.current.lastDist = null;
        releasePointerKey(e.pointerId);
      }}
      onPointerLeave={(e) => {
        setPressedBtn(null);
        setHoveredBay(null);
        panStateRef.current.active = false;
        if ((e.buttons & 1) === 0 && e.pointerType !== 'touch') {
          releasePointerKey();
        }
      }}
      className={`${isLowMemOrTouch ? 'nd-lowperf ' : ''}shrink-0 min-w-0 w-full flex items-center justify-center py-1 sm:py-2 px-1 sm:px-2 select-none overflow-hidden`}
      style={{
        background: '#0E1014',
      }}
    >
      {/* Clipped Viewport Frame (Exact Fit, Crop, or Centered Zoom + 2-finger pinch zoom) */}
      <div
        ref={frameRef}
        onMouseEnter={() => {
          frameRectRef.current = null;
        }}
        onMouseMove={handleFrameMouseMove}
        onPointerDown={(e) => {
          if (e.pointerType === 'touch') {
            const pmap = pinchStateRef.current.pointers;
            pmap.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (pmap.size === 2) {
              const pts = Array.from(pmap.values());
              pinchStateRef.current.lastDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
              panStateRef.current.active = false;
              return;
            }
          }
          if (!camera.canPan) return;
          panStateRef.current = {
            active: true,
            startX: e.clientX,
            startY: e.clientY,
            origX: panOffset.x,
            origY: panOffset.y,
          };
          const onMove = (me: PointerEvent) => {
            if (me.pointerType === 'touch' && pinchStateRef.current.pointers.size >= 2) return;
            if (!panStateRef.current.active) return;
            setPanOffset({
              x: panStateRef.current.origX + (me.clientX - panStateRef.current.startX),
              y: panStateRef.current.origY + (me.clientY - panStateRef.current.startY),
            });
          };
          const onUp = () => {
            panStateRef.current.active = false;
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
          window.addEventListener('pointercancel', onUp);
        }}
        onPointerMove={(e) => {
          if (e.pointerType !== 'touch') return;
          const pmap = pinchStateRef.current.pointers;
          if (!pmap.has(e.pointerId)) return;
          pmap.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (pmap.size === 2) {
            const pts = Array.from(pmap.values());
            const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
            const last = pinchStateRef.current.lastDist;
            if (last && last > 12 && Math.abs(dist - last) > 4) {
              onChangeZoomFactor(clamp(dist / last, 0.88, 1.14));
              pinchStateRef.current.lastDist = dist;
            }
          }
        }}
        onPointerUp={(e) => {
          if (e.pointerType !== 'touch') return;
          pinchStateRef.current.pointers.delete(e.pointerId);
          if (pinchStateRef.current.pointers.size < 2) {
            pinchStateRef.current.lastDist = null;
          }
        }}
        onDoubleClick={(e) => {
          const targetBay = findBayAtClientPoint(e.clientX, e.clientY) ?? hoveredBay;
          if (targetBay) {
            onSelectBayFocus(bayFocus === targetBay ? 'fit' : targetBay);
          }
        }}
        style={{
          width: camera.frameW,
          height: camera.frameH,
          position: 'relative',
          overflow: 'hidden',
          background: themeMeta.frameBg,
          borderRadius: Math.max(4, 8 * scale),
          boxShadow: '0 20px 55px rgba(0,0,0,0.85), 0 0 0 1px rgba(255,255,255,0.08)',
          cursor: camera.canPan ? 'grab' : 'default',
          touchAction: camera.canPan ? 'none' : 'pan-y',
        }}
      >
        {/* Seamless Textured Panel Flanks for AMPLIAR MÓDULO (color-matched to active chassis theme) */}
        {isIsolatedModule && (
          <div
            style={{
              position: 'absolute',
              left: 0,
              top: camera.offsetY + DECK_TOP_PX * scale,
              width: '100%',
              height: (DECK_BOTTOM_PX - DECK_TOP_PX) * scale,
              backgroundColor: themeMeta.flankBg,
              backgroundImage: activeFlankTileUrl
                ? `url(${activeFlankTileUrl})`
                : themeMeta.flankGrad,
              backgroundRepeat: activeFlankTileUrl ? 'repeat-x' : 'no-repeat',
              backgroundPosition: 'center center',
              backgroundSize: activeFlankTileUrl ? 'auto 100%' : '100% 100%',
              boxShadow: themeMeta.isTexturedRed
                ? undefined
                : 'inset 0 8px 14px rgba(4,8,14,0.32), inset 0 -6px 12px rgba(4,8,14,0.38)',
              pointerEvents: 'none',
            }}
          />
        )}

        {/* Logical Hardware Coordinate Plane Positioned by Camera Offset */}
        <div
          style={{
            position: 'absolute',
            left: camera.offsetX,
            top: camera.offsetY,
            width: designW * scale,
            height: designH * scale,
            contain: 'layout style',
          }}
        >
          {/* Base Plate(s): Isolated Module, Full Single Deck, or 2-Part Stacked + Keys */}
          {isIsolatedModule && activeModuleCrop ? (
            <div
              style={{
                position: 'absolute',
                left: activeModuleCrop.leftPx * scale,
                top: DECK_TOP_PX * scale,
                width: (activeModuleCrop.rightPx - activeModuleCrop.leftPx) * scale,
                height: (DECK_BOTTOM_PX - DECK_TOP_PX) * scale,
                overflow: 'hidden',
                pointerEvents: 'none',
              }}
            >
              <img
                src={activePlateUrl}
                alt="EN Stage IV Module"
                draggable={false}
                style={{
                  position: 'absolute',
                  left: -activeModuleCrop.leftPx * scale,
                  top: -DECK_TOP_PX * scale,
                  width: fullPlateW,
                  height: fullPlateH,
                  maxWidth: 'none',
                }}
              />
              {(bayFocus === 'fx' || bayFocus === 'syn_fx') && (
                <div
                  style={{
                    position: 'absolute',
                    left: (2476 - activeModuleCrop.leftPx) * scale,
                    top: 0,
                    width: 102 * scale,
                    height: 15 * scale,
                    backgroundImage: `url(${activePlateUrl})`,
                    backgroundRepeat: 'no-repeat',
                    backgroundSize: `${fullPlateW}px ${fullPlateH}px`,
                    backgroundPosition: `${-2290 * scale}px ${-DECK_TOP_PX * scale}px`,
                    pointerEvents: 'none',
                  }}
                />
              )}
            </div>
          ) : !isStacked ? (
            <div
              style={{
                position: 'absolute',
                left: 0,
                top: 0,
                width: fullPlateW,
                height: showKeysNow ? fullPlateH : Math.round(DECK_BOTTOM_PX * scale),
                overflow: 'hidden',
                pointerEvents: 'none',
              }}
            >
              <img
                src={activePlateUrl}
                alt="EN Stage IV Front Panel"
                draggable={false}
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  width: fullPlateW,
                  height: fullPlateH,
                  maxWidth: 'none',
                }}
              />
              {/* Cover top-right 'nd matrix 1' watermark seamlessly with adjacent panel texture */}
              <div
                style={{
                  position: 'absolute',
                  left: 2476 * scale,
                  top: 9 * scale,
                  width: 102 * scale,
                  height: 18 * scale,
                  backgroundImage: `url(${activePlateUrl})`,
                  backgroundRepeat: 'no-repeat',
                  backgroundSize: `${fullPlateW}px ${fullPlateH}px`,
                  backgroundPosition: `${-2290 * scale}px ${-9 * scale}px`,
                  pointerEvents: 'none',
                }}
              />
              {panelTheme !== 'slate' && (
                <div
                  style={{
                    position: 'absolute',
                    right: 12 * scale,
                    top: 300 * scale,
                    transform: 'rotate(-90deg)',
                    transformOrigin: 'right bottom',
                    color: themeMeta.isLightSurface
                      ? 'rgba(24,28,36,0.72)'
                      : 'rgba(255,255,255,0.78)',
                    fontSize: Math.max(5, 6.8 * scale),
                    fontFamily: 'Plus Jakarta Sans, sans-serif',
                    fontWeight: 700,
                    letterSpacing: '0.07em',
                    whiteSpace: 'nowrap',
                    pointerEvents: 'none',
                  }}
                >
                  EN STAGE IV · WORKSTATION
                </div>
              )}
            </div>
          ) : (
            <>
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  width: STACK_W * scale,
                  height: ROW1_H * scale,
                  overflow: 'hidden',
                  pointerEvents: 'none',
                }}
              >
                <img
                  src={activePlateUrl}
                  alt="Top Bays: Organ, Piano & Program"
                  draggable={false}
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    width: fullPlateW,
                    height: fullPlateH,
                    maxWidth: 'none',
                  }}
                />
              </div>

              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: ROW1_H * scale,
                  width: STACK_W * scale,
                  height: STACK_DIV_H * scale,
                  background: themeMeta.dividerGrad,
                  pointerEvents: 'none',
                }}
              />

              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: ROW2_TOP * scale,
                  width: ROW2_LEFT_CHEEK * scale,
                  height: ROW2_H * scale,
                  background: themeMeta.cheekGrad,
                  pointerEvents: 'none',
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  left: ROW2_LEFT_CHEEK * scale,
                  top: ROW2_TOP * scale,
                  width: (CHASSIS_W - SPLIT_X_PX) * scale,
                  height: ROW2_H * scale,
                  overflow: 'hidden',
                  pointerEvents: 'none',
                }}
              >
                <img
                  src={activePlateUrl}
                  alt="Bottom Bays: Synth & Layer Effects"
                  draggable={false}
                  style={{
                    position: 'absolute',
                    left: -SPLIT_X_PX * scale,
                    top: -ROW2_SRC_TOP * scale,
                    width: fullPlateW,
                    height: fullPlateH,
                    maxWidth: 'none',
                  }}
                />
                <div
                  style={{
                    position: 'absolute',
                    left: (2476 - SPLIT_X_PX) * scale,
                    top: 0,
                    width: 102 * scale,
                    height: 14 * scale,
                    backgroundImage: `url(${activePlateUrl})`,
                    backgroundRepeat: 'no-repeat',
                    backgroundSize: `${fullPlateW}px ${fullPlateH}px`,
                    backgroundPosition: `${-2290 * scale}px ${-ROW2_SRC_TOP * scale}px`,
                    pointerEvents: 'none',
                  }}
                />
              </div>

              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: (ROW2_TOP + ROW2_H) * scale,
                  width: STACK_W * scale,
                  height: STACK_DIV_H * scale,
                  background: themeMeta.dividerGrad,
                  pointerEvents: 'none',
                }}
              />

              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: KEY_TOP * scale,
                  width: STACK_W * scale,
                  height: KEY_H * scale,
                  overflow: 'hidden',
                  pointerEvents: 'none',
                }}
              >
                <img
                  src={activePlateUrl}
                  alt="88-Key Keyboard"
                  draggable={false}
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: -((DECK_BOTTOM_PX / KEY_SRC_H) * KEY_H) * scale,
                    width: keyPlateW,
                    height: keyPlateH,
                    maxWidth: 'none',
                  }}
                />
              </div>
            </>
          )}

          {/* Bay Hover Highlight */}
          {!isIsolatedModule && hoveredBay && (() => {
            const meta = BAY_META.find((m) => m.focus === hoveredBay);
            const b = meta ? LAYOUT.bays[meta.key] : undefined;
            if (!b || !meta) return null;
            const box = mapRect(b.x, b.y, b.w, b.h, scale);
            return (
              <div
                style={{
                  position: 'absolute',
                  left: box.left,
                  top: box.top,
                  width: box.width,
                  height: box.height,
                  border: `1.5px solid ${themeMeta.hoverBorder}`,
                  borderRadius: 4 * scale,
                  boxShadow: `inset 0 0 24px ${themeMeta.hoverGlow}`,
                  pointerEvents: 'none',
                }}
              />
            );
          })()}

          {/* 1. Pitch Stick (shown only when keybed / left cheek is visible in full mode) */}
          {showKeysNow && !isIsolatedModule && pitchBox && (() => {
            const isArmed = armedMidiControlId === 'wheel:pitch';
            const isMapped = Boolean(mappedControlIds?.has('wheel:pitch'));
            const initPb = pitchBendRef.current;
            const initDx = 0.22 * initPb * pitchBox.width;
            const initDy = -pitchBox.width * 0.22 * initPb * 0.17;
            return (
            <div
              title="Pitch Stick (drag left/right · Right-click MIDI Learn)"
              onContextMenu={(e) => openMidiContextMenu('wheel:pitch', e)}
              onPointerEnter={() => onParamHint(`Pitch Stick: ${Math.round(pitchBendRef.current * 200)} ct`)}
              onPointerLeave={() => onParamHint(null)}
              onPointerDown={(e) => {
                if (e.button === 2) return;
                e.stopPropagation();
                if (midiLearnActive && onArmMidiControl) {
                  onArmMidiControl('wheel:pitch');
                  return;
                }
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // Ignore
                }
                const startX = e.clientX;
                const onMove = (me: PointerEvent) => {
                  if (me.pointerId !== e.pointerId) return;
                  const dx = (me.clientX - startX) / scale;
                  const val = clamp(dx * 0.045, -1, 1);
                  updatePitchVisual(val);
                  audioEngine.setPitchBend(val);
                  onParamHint(`Pitch Stick: ${Math.round(val * 200)} ct`);
                };
                const onUp = (ue: PointerEvent) => {
                  if (ue.pointerId !== e.pointerId) return;
                  updatePitchVisual(0);
                  audioEngine.setPitchBend(0);
                  onParamHint(null);
                  window.removeEventListener('pointermove', onMove);
                  window.removeEventListener('pointerup', onUp);
                  window.removeEventListener('pointercancel', onUp);
                };
                window.addEventListener('pointermove', onMove);
                window.addEventListener('pointerup', onUp);
                window.addEventListener('pointercancel', onUp);
              }}
              style={{
                position: 'absolute',
                left: pitchBox.left,
                top: pitchBox.top,
                width: pitchBox.width,
                height: pitchBox.height,
                cursor: midiLearnActive ? 'crosshair' : 'ew-resize',
                touchAction: 'none',
                outline: isArmed
                  ? '2px solid #FFB020'
                  : midiLearnActive && isMapped
                    ? '1.5px solid #35E0E8'
                    : undefined,
                borderRadius: 4 * scale,
              }}
            >
              <div
                ref={pitchCapRef}
                style={{
                  position: 'absolute',
                  left: 0.5 * pitchBox.width - 31 * scale,
                  top: 0.5 * pitchBox.height - 25 * scale,
                  width: 62 * scale,
                  height: 50 * scale,
                  transform: `translate3d(${initDx}px, ${initDy}px, 0) rotate(-10deg)`,
                  pointerEvents: 'none',
                  ...spriteBgStyle(activeSpritesUrl, activeSpritesManifest, 'pitch_stick', 62 * scale, 50 * scale),
                }}
              />
            </div>
            );
          })()}

          {/* 2. Mod Wheel Drum */}
          {showKeysNow && !isIsolatedModule && modBox && (() => {
            const isArmed = armedMidiControlId === 'wheel:mod';
            const isMapped = Boolean(mappedControlIds?.has('wheel:mod'));
            const initMw = modWheelRef.current;
            const initDy = -initMw * 0.62 * 86 * scale;
            return (
            <div
              title={`Mod Wheel (Right-click MIDI Learn)`}
              onContextMenu={(e) => openMidiContextMenu('wheel:mod', e)}
              onPointerEnter={() => onParamHint(`Mod Wheel: ${Math.round(modWheelRef.current * 100)}%`)}
              onPointerLeave={() => onParamHint(null)}
              onPointerDown={(e) => {
                if (e.button === 2) return;
                e.stopPropagation();
                if (midiLearnActive && onArmMidiControl) {
                  onArmMidiControl('wheel:mod');
                  return;
                }
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // Ignore
                }
                let lastY = e.clientY;
                const rect = e.currentTarget.getBoundingClientRect();
                const clickVal = clamp(1 - (e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
                updateModVisual(clickVal);
                audioEngine.setModWheel(clickVal);
                onParamHint(`Mod Wheel: ${Math.round(clickVal * 100)}%`);
                const onMove = (me: PointerEvent) => {
                  if (me.pointerId !== e.pointerId) return;
                  const dy = (lastY - me.clientY) / scale;
                  lastY = me.clientY;
                  const next = clamp(modWheelRef.current + dy * 0.012, 0, 1);
                  updateModVisual(next);
                  audioEngine.setModWheel(next);
                  onParamHint(`Mod Wheel: ${Math.round(next * 100)}%`);
                };
                const onUp = (ue: PointerEvent) => {
                  if (ue.pointerId !== e.pointerId) return;
                  window.removeEventListener('pointermove', onMove);
                  window.removeEventListener('pointerup', onUp);
                  window.removeEventListener('pointercancel', onUp);
                };
                window.addEventListener('pointermove', onMove);
                window.addEventListener('pointerup', onUp);
                window.addEventListener('pointercancel', onUp);
              }}
              style={{
                position: 'absolute',
                left: modBox.left,
                top: modBox.top,
                width: modBox.width,
                height: modBox.height,
                cursor: midiLearnActive ? 'crosshair' : 'ns-resize',
                touchAction: 'none',
                outline: isArmed
                  ? '2px solid #FFB020'
                  : midiLearnActive && isMapped
                    ? '1.5px solid #35E0E8'
                    : undefined,
                borderRadius: 4 * scale,
              }}
            >
              <div
                style={{
                  position: 'absolute',
                  left: modBox.width * 0.5 - 21.5 * scale,
                  top: modBox.height * 0.5 - 57 * scale,
                  width: 43 * scale,
                  height: 114 * scale,
                  transform: 'rotate(-10deg)',
                  pointerEvents: 'none',
                  ...spriteBgStyle(activeSpritesUrl, activeSpritesManifest, 'mod_wheel_drum', 43 * scale, 114 * scale),
                }}
              >
                <div
                  ref={modDotRef}
                  style={{
                    position: 'absolute',
                    left: 16.5 * scale,
                    top: (57 + 0.24 * 86 - 5.5) * scale,
                    width: 10 * scale,
                    height: 11 * scale,
                    borderRadius: '50%',
                    background: 'rgba(30,40,58,0.85)',
                    boxShadow: 'inset 0 1px 2px rgba(255,255,255,0.4), 0 1px 1px rgba(255,255,255,0.22)',
                    transform: `translate3d(0, ${initDy}px, 0)`,
                  }}
                />
              </div>
            </div>
            );
          })()}

          {/* 3. All 31 Hardware Knobs & Encoders */}
          {knobsLayer}

          {/* 4. All 97 Hardware Buttons */}
          {buttonsLayer}

          {/* 5. 7 Layer Faders + 11-Segment Green LED Ladders */}
          {LAYOUT.faders.map((f, idx) => {
            if (!isControlVisible(f.x, f.w, f.y)) return null;
            const box = mapRect(f.x, f.y, f.w, f.h, scale);
            const val = faderLevels[idx] ?? 0.5;
            const cy = box.top + (0.1 + (1 - val) * 0.8) * box.height;
            const litSegs = Math.round(val * 11);
            const sortedSegs = SORTED_FADER_LADDERS[idx] ?? [];
            const ctrlId = `fader:${idx}`;
            const isArmed = armedMidiControlId === ctrlId;
            const isMapped = Boolean(mappedControlIds?.has(ctrlId));

            return (
              <React.Fragment key={idx}>
                {sortedSegs.map((s, segIdx) => {
                  const sb = mapRect(s.x, s.y, s.w, s.h, scale);
                  const on = segIdx < litSegs && val > 0.01;
                  return (
                    <div
                      key={segIdx}
                      style={{
                        position: 'absolute',
                        left: sb.left,
                        top: sb.top,
                        width: Math.max(1.5, sb.width),
                        height: Math.max(1.5, sb.height),
                        borderRadius: 0.8 * scale,
                        background: on ? greenHex : '#281E22',
                        boxShadow: on && !isLowMemOrTouch ? `0 0 ${4 * scale}px ${greenHex}B0` : undefined,
                        pointerEvents: 'none',
                      }}
                    />
                  );
                })}

                <div
                  title={`${faderLayers[idx].toUpperCase()} Level Fader`}
                  onContextMenu={(e) => openMidiContextMenu(ctrlId, e)}
                  onPointerDown={(e) => {
                    if (e.button === 2) return;
                    e.stopPropagation();
                    if (midiLearnActive && onArmMidiControl) {
                      onArmMidiControl(ctrlId);
                      return;
                    }
                    try {
                      e.currentTarget.setPointerCapture(e.pointerId);
                    } catch {
                      // Ignore
                    }
                    const elRect = e.currentTarget.getBoundingClientRect();
                    const updateFromY = (clientY: number) => {
                      const next = clamp(1 - (clientY - elRect.top) / Math.max(1, elRect.height), 0, 1);
                      onUpdateLayer(faderLayers[idx], { level: Number(next.toFixed(2)) });
                      onParamHint(`${faderLayers[idx].toUpperCase()} Level: ${Math.round(next * 100)}%`);
                    };
                    updateFromY(e.clientY);
                    const onMove = (me: PointerEvent) => {
                      if (me.pointerId !== e.pointerId) return;
                      updateFromY(me.clientY);
                    };
                    const onUp = (ue: PointerEvent) => {
                      if (ue.pointerId !== e.pointerId) return;
                      window.removeEventListener('pointermove', onMove);
                      window.removeEventListener('pointerup', onUp);
                      window.removeEventListener('pointercancel', onUp);
                    };
                    window.addEventListener('pointermove', onMove);
                    window.addEventListener('pointerup', onUp);
                    window.addEventListener('pointercancel', onUp);
                  }}
                  style={{
                    position: 'absolute',
                    left: box.left - 10 * scale,
                    top: box.top,
                    width: Math.max(24 * scale, box.width + 20 * scale),
                    height: box.height,
                    cursor: midiLearnActive ? 'crosshair' : 'ns-resize',
                    touchAction: 'none',
                    outline: isArmed
                      ? '2px solid #FFB020'
                      : midiLearnActive && isMapped
                        ? '1.5px solid #35E0E8'
                        : undefined,
                    borderRadius: 3 * scale,
                  }}
                >
                  <div
                    style={{
                      position: 'absolute',
                      left: '50%',
                      transform: 'translateX(-50%)',
                      top: cy - box.top - 22 * scale,
                      width: 50 * scale,
                      height: 44 * scale,
                      pointerEvents: 'none',
                      ...spriteBgStyle(
                        activeSpritesUrl,
                        activeSpritesManifest,
                        'fader_cap',
                        50 * scale,
                        44 * scale
                      ),
                    }}
                  />
                </div>
              </React.Fragment>
            );
          })}

          {/* 6. 9 Organ Drawbars + 8-LED Ladders */}
          {LAYOUT.drawbars.map((d, idx) => {
            if (!isControlVisible(d.x, d.w, d.y)) return null;
            const box = mapRect(d.x, d.y, d.w, d.h, scale);
            const step = drawbarValues[idx] ?? 0;
            const cy = box.top + (0.2 + (step / 8) * 0.56) * box.height;
            const spriteName = DRAWBAR_WHITE[idx] ? 'drawbar_white' : 'drawbar_black';
            const sortedSegs = SORTED_DRAWBAR_LADDERS[idx] ?? [];
            const ctrlId = `drawbar:${idx}`;
            const isArmed = armedMidiControlId === ctrlId;
            const isMapped = Boolean(mappedControlIds?.has(ctrlId));

            return (
              <React.Fragment key={idx}>
                {sortedSegs.map((s, segIdx) => {
                  const sb = mapRect(s.x, s.y, s.w, s.h, scale);
                  const on = segIdx < step;
                  return (
                    <div
                      key={segIdx}
                      style={{
                        position: 'absolute',
                        left: sb.left,
                        top: sb.top,
                        width: Math.max(1.5, sb.width),
                        height: Math.max(1.5, sb.height),
                        borderRadius: 0.8 * scale,
                        background: on ? accentHex : '#281E22',
                        boxShadow: on && !isLowMemOrTouch ? `0 0 ${4 * scale}px ${accentHex}B0` : undefined,
                        pointerEvents: 'none',
                      }}
                    />
                  );
                })}

                <div
                  title={`Organ Drawbar #${idx + 1} (${step}/8)`}
                  onContextMenu={(e) => openMidiContextMenu(ctrlId, e)}
                  onPointerDown={(e) => {
                    if (e.button === 2) return;
                    e.stopPropagation();
                    if (midiLearnActive && onArmMidiControl) {
                      onArmMidiControl(ctrlId);
                      return;
                    }
                    try {
                      e.currentTarget.setPointerCapture(e.pointerId);
                    } catch {
                      // Ignore
                    }
                    const elRect = e.currentTarget.getBoundingClientRect();
                    const updateFromY = (clientY: number) => {
                      const relY = clientY - elRect.top;
                      const n = clamp((relY - 0.2 * box.height) / (box.height * 0.56), 0, 1);
                      const nextStep = Math.round(n * 8);
                      const nextBars = [...drawbarValues] as OrganParams['drawbars'];
                      nextBars[idx] = nextStep;
                      onUpdateOrgan(activeOrganLayer, { drawbars: nextBars });
                      onParamHint(`Organ Drawbar #${idx + 1}: ${nextStep}/8`);
                    };
                    updateFromY(e.clientY);
                    const onMove = (me: PointerEvent) => {
                      if (me.pointerId !== e.pointerId) return;
                      updateFromY(me.clientY);
                    };
                    const onUp = (ue: PointerEvent) => {
                      if (ue.pointerId !== e.pointerId) return;
                      window.removeEventListener('pointermove', onMove);
                      window.removeEventListener('pointerup', onUp);
                      window.removeEventListener('pointercancel', onUp);
                    };
                    window.addEventListener('pointermove', onMove);
                    window.addEventListener('pointerup', onUp);
                    window.addEventListener('pointercancel', onUp);
                  }}
                  onWheel={(e) => {
                    if (e.ctrlKey || e.metaKey) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const dir = e.deltaY > 0 ? 1 : -1;
                    const nextStep = clamp(step + dir, 0, 8);
                    const nextBars = [...drawbarValues] as OrganParams['drawbars'];
                    nextBars[idx] = nextStep;
                    onUpdateOrgan(activeOrganLayer, { drawbars: nextBars });
                    onParamHint(`Organ Drawbar #${idx + 1}: ${nextStep}/8`);
                  }}
                  style={{
                    position: 'absolute',
                    left: box.left - 9 * scale,
                    top: box.top,
                    width: box.width + 18 * scale,
                    height: box.height,
                    cursor: midiLearnActive ? 'crosshair' : 'ns-resize',
                    touchAction: 'none',
                    outline: isArmed
                      ? '2px solid #FFB020'
                      : midiLearnActive && isMapped
                        ? '1.5px solid #35E0E8'
                        : undefined,
                    borderRadius: 3 * scale,
                  }}
                >
                  <div
                    style={{
                      position: 'absolute',
                      left: (box.width + 18 * scale) * 0.5 - 13 * scale,
                      top: cy - box.top - 31 * scale,
                      width: 26 * scale,
                      height: 62 * scale,
                      pointerEvents: 'none',
                      ...spriteBgStyle(activeSpritesUrl, activeSpritesManifest, spriteName, 26 * scale, 62 * scale),
                    }}
                  />
                </div>
              </React.Fragment>
            );
          })}

          {/* 7. All 197 Panel LEDs */}
          {ledsLayer}

          {/* 8. All 42 Triangular Matrix LEDs */}
          {trisLayer}

          {/* 9. Main Program OLED (128x64 Vector SVG) */}
          {mainOled && isControlVisible(mainOled.x, mainOled.w, mainOled.y) && (() => {
            const box = mapRect(mainOled.x, mainOled.y, mainOled.w, mainOled.h, scale);
            const badgeBg = isNordStyle ? '#E8ECEF' : '#96BEE6';
            const priText = isNordStyle ? '#FFFFFF' : '#D4E8FC';
            const secText = isNordStyle ? '#B8C8D8' : '#96BEE6';
            return (
              <div
                style={{
                  position: 'absolute',
                  left: box.left - 1.5 * scale,
                  top: box.top - 1.5 * scale,
                  width: box.width + 3 * scale,
                  height: box.height + 3 * scale,
                  background: '#08090B',
                  borderRadius: Math.max(2, 2.5 * scale),
                  padding: 1.5 * scale,
                  pointerEvents: 'none',
                  boxShadow: 'inset 0 1px 4px rgba(0,0,0,0.9)',
                }}
              >
                <svg
                  viewBox="0 0 128 64"
                  preserveAspectRatio="none"
                  style={{ width: '100%', height: '100%', display: 'block', background: '#05070B', borderRadius: 1 }}
                >
                  <text
                    x="4"
                    y={12.5}
                    fill={secText}
                    fontFamily="JetBrains Mono, monospace"
                    fontSize={9.6 * textScale}
                    fontWeight="700"
                  >
                    {program.id}
                  </text>
                  <text
                    x="4"
                    y={24.5}
                    fill={priText}
                    fontFamily="JetBrains Mono, monospace"
                    fontSize={9.2 * textScale}
                    fontWeight="700"
                  >
                    {program.name.slice(0, 18)}
                  </text>

                  <line x1="3" y1="28.5" x2="125" y2="28.5" stroke="#233242" strokeWidth="0.6" />

                  {oledPopup ? (
                    <g>
                      <rect x="4" y="33" width="120" height="26" rx="2" fill="#0E1722" stroke={badgeBg} strokeWidth="0.8" />
                      <text
                        x="10"
                        y="45"
                        fill={secText}
                        fontFamily="JetBrains Mono, monospace"
                        fontSize={6.8 * textScale}
                        fontWeight="700"
                      >
                        {oledPopup.label}
                      </text>
                      <text
                        x="10"
                        y="55"
                        fill="#FFFFFF"
                        fontFamily="JetBrains Mono, monospace"
                        fontSize={8.5 * textScale}
                        fontWeight="700"
                      >
                        {oledPopup.value.slice(0, 18)}
                      </text>
                    </g>
                  ) : mainOledMode === 'list' ? (
                    <g fontFamily="JetBrains Mono, monospace" fontSize={6.8 * textScale}>
                      {programs.length === 0 ? (
                        <text x="5" y="46" fill={secText}>
                          SEM PROGRAMAS SALVOS
                        </text>
                      ) : (
                        (() => {
                          const cur = Math.max(0, programs.findIndex((p) => p.id === selectedProgramId));
                          const start = clamp(cur - 1, 0, Math.max(0, programs.length - 3));
                          return programs.slice(start, start + 3).map((p, idx) => {
                            const sel = p.id === selectedProgramId;
                            const y = 38.5 + idx * 10;
                            return (
                              <g key={p.id}>
                                {sel && <rect x="3" y={y - 7.5} width="122" height="9.2" rx="1.2" fill="#2A161A" />}
                                <text x="5" y={y} fill={sel ? '#FFFFFF' : secText} fontWeight={sel ? '700' : '400'}>
                                  {p.id} {p.name.slice(0, 16)}
                                </text>
                              </g>
                            );
                          });
                        })()
                      )}
                    </g>
                  ) : mainOledMode === 'monitor' ? (
                    <g fontFamily="JetBrains Mono, monospace" fontSize={6.5 * textScale}>
                      <text x="4" y="38.5" fill={priText}>
                        BPM:{program.bpm} TR:{transposeSemitones > 0 ? `+${transposeSemitones}` : transposeSemitones} SC:{program.scene === 2 ? 'II' : 'I'}
                      </text>
                      <text x="4" y="48.5" fill={secText}>
                        FX[{fxFocusLayer.toUpperCase()}]: {fxRack.mod1.enabled ? 'M1 ' : ''}{fxRack.mod2.enabled ? 'M2 ' : ''}{fxRack.delay.enabled ? 'DLY ' : ''}{fxRack.reverb.enabled ? 'REV' : ''}
                      </text>
                      <text x="4" y="58.5" fill={secText}>
                        SPL:{splitOn ? 'ON' : 'OFF'} {arpOn ? `ARP:${arpMode}` : kbHold ? 'HOLD' : 'POLY'}
                      </text>
                    </g>
                  ) : (
                    <g fontFamily="JetBrains Mono, monospace" fontSize={7.1 * textScale}>
                      {(isLayerActive('organA') || isLayerActive('organB')) && (
                        <>
                          <rect x="4" y="32" width="7.5" height="7.5" rx="1" fill={badgeBg} />
                          <text x="5.5" y="38.2" fill="#05070B" fontSize="6.4" fontWeight="800">O</text>
                          <text x="15" y="38.2" fill={priText}>
                            {orgLoadedPreset
                              ? `[${orgLoadedPreset.format.toUpperCase()}] ${orgLoadedPreset.name}`.slice(0, 19)
                              : `${orgLayer.organ?.model ?? 'B3'} ${drawbarValues.join('')}`}
                          </text>
                        </>
                      )}

                      <rect
                        x="4"
                        y={isLayerActive('organA') || isLayerActive('organB') ? 42.5 : 35}
                        width="7.5"
                        height="7.5"
                        rx="1"
                        fill={isLayerActive('pianoA') || isLayerActive('pianoB') ? badgeBg : '#3C4652'}
                      />
                      <text
                        x="5.5"
                        y={isLayerActive('organA') || isLayerActive('organB') ? 48.7 : 41.2}
                        fill="#05070B"
                        fontSize="6.4"
                        fontWeight="800"
                      >
                        P
                      </text>
                      <text
                        x="15"
                        y={isLayerActive('organA') || isLayerActive('organB') ? 48.7 : 41.2}
                        fill={isLayerActive('pianoA') || isLayerActive('pianoB') ? priText : '#566473'}
                      >
                        {pnoLoadedPreset
                          ? `${pnoLoadedPreset.name.slice(0, 13)} ${pnoLoadedPreset.format.toUpperCase().slice(0, 4)}`
                          : 'VAZIO · USE LOAD'}
                      </text>

                      <rect
                        x="4"
                        y={isLayerActive('organA') || isLayerActive('organB') ? 53 : 47.5}
                        width="7.5"
                        height="7.5"
                        rx="1"
                        fill={isLayerActive('synthA') || isLayerActive('synthB') || isLayerActive('synthC') ? badgeBg : '#3C4652'}
                      />
                      <text
                        x="5.5"
                        y={isLayerActive('organA') || isLayerActive('organB') ? 59.2 : 53.7}
                        fill="#05070B"
                        fontSize="6.4"
                        fontWeight="800"
                      >
                        S
                      </text>
                      <text
                        x="15"
                        y={isLayerActive('organA') || isLayerActive('organB') ? 59.2 : 53.7}
                        fill={isLayerActive('synthA') || isLayerActive('synthB') || isLayerActive('synthC') ? priText : '#566473'}
                      >
                        {synLoadedPreset
                          ? `${synLoadedPreset.name.slice(0, 13)} ${synLoadedPreset.format.toUpperCase().slice(0, 4)}`
                          : 'VAZIO · USE LOAD'}
                      </text>
                    </g>
                  )}
                </svg>
              </div>
            );
          })()}

          {/* 10. Synth OLED (128x64 Vector SVG) */}
          {synthOled && isControlVisible(synthOled.x, synthOled.w, synthOled.y) && (() => {
            const box = mapRect(synthOled.x, synthOled.y, synthOled.w, synthOled.h, scale);
            const priText = isNordStyle ? '#FFFFFF' : '#D4E8FC';
            const secText = isNordStyle ? '#B8CEE4' : '#96BEE6';
            const headerTitle =
              synthOledMode === 'osc'
                ? synLoadedPreset
                  ? `${synLoadedPreset.format.toUpperCase()} ${synPresetCount > 0 ? `${synPresetIndex}/${synPresetCount}` : 'REF'}`
                  : 'SEM TIMBRE'
                : synthOledMode === 'flt'
                  ? `FILTER ${synLayer.synth?.filterType ?? 'LP24'}`
                  : synthOledMode === 'arp'
                    ? `ARP ${arpOn ? 'RUN' : 'RDY'}`
                    : 'AMP / OSC ENV';
            const synZoneCount = synLoadedPreset
              ? 'zones' in synLoadedPreset
                ? synLoadedPreset.zones.length
                : (synLoadedPreset.zoneCount ?? 0)
              : 0;
            const synIsPlayable = synLoadedPreset
              ? 'isPlayableSample' in synLoadedPreset
                ? synLoadedPreset.isPlayableSample
                : false
              : false;

            return (
              <div
                style={{
                  position: 'absolute',
                  left: box.left - 1.5 * scale,
                  top: box.top - 1.5 * scale,
                  width: box.width + 3 * scale,
                  height: box.height + 3 * scale,
                  background: '#08090B',
                  borderRadius: Math.max(2, 2.5 * scale),
                  padding: 1.5 * scale,
                  pointerEvents: 'none',
                  boxShadow: 'inset 0 1px 4px rgba(0,0,0,0.9)',
                }}
              >
                <svg
                  viewBox="0 0 128 64"
                  preserveAspectRatio="none"
                  style={{ width: '100%', height: '100%', display: 'block', background: '#05070B', borderRadius: 1 }}
                >
                  <text
                    x="4"
                    y="9.5"
                    fill={secText}
                    fontFamily="JetBrains Mono, monospace"
                    fontSize={7.2 * textScale}
                    fontWeight="700"
                  >
                    {headerTitle}
                  </text>
                  <text
                    x="124"
                    y="9.5"
                    textAnchor="end"
                    fill={accentHex}
                    fontFamily="JetBrains Mono, monospace"
                    fontSize={7.8 * textScale}
                    fontWeight="800"
                  >
                    {activeSynthLayer === 'synthA' ? 'A' : activeSynthLayer === 'synthB' ? 'B' : 'C'}
                  </text>
                  <line x1="3" y1="12.5" x2="125" y2="12.5" stroke="#2D465E" strokeWidth="0.7" />

                  {synthOledMode === 'flt' ? (
                    <>
                      <path
                        d={filterCurvePath(synLayer.synth?.cutoff ?? 2400, synLayer.synth?.resonance ?? 1.8)}
                        fill="none"
                        stroke={priText}
                        strokeWidth="1.6"
                        strokeLinecap="round"
                      />
                      <text x="122" y="24" textAnchor="end" fill={secText} fontFamily="JetBrains Mono, monospace" fontSize="6.8">
                        {Math.round(synLayer.synth?.cutoff ?? 2400)}Hz
                      </text>
                    </>
                  ) : synthOledMode === 'arp' ? (
                    <>
                      <text x="6" y="24" fill={priText} fontFamily="JetBrains Mono, monospace" fontSize={8.2 * textScale} fontWeight="700">
                        {arpMode.toUpperCase()} · {arpDiv}
                      </text>
                      <text x="6" y="36" fill={secText} fontFamily="JetBrains Mono, monospace" fontSize="6.8">
                        RANGE:{arpRange} OCT · {program.bpm} BPM
                      </text>
                    </>
                  ) : synthOledMode === 'env' ? (
                    <>
                      <path
                        d="M 10 41 L 28 20 L 58 29 L 86 29 L 116 41"
                        fill="none"
                        stroke={priText}
                        strokeWidth="1.6"
                        strokeLinejoin="round"
                      />
                      <text x="122" y="24" textAnchor="end" fill={secText} fontFamily="JetBrains Mono, monospace" fontSize="6.6">
                        R {(synLayer.synth?.release ?? 0.5).toFixed(2)}s
                      </text>
                    </>
                  ) : (
                    <>
                      <text
                        x="5"
                        y="23"
                        fill={priText}
                        fontFamily="JetBrains Mono, monospace"
                        fontSize={8.0 * textScale}
                        fontWeight="700"
                      >
                        {(synLoadedPreset ? synLoadedPreset.name : 'CARREGAR EM LOAD').slice(0, 18)}
                      </text>
                      <text
                        x="5"
                        y="35"
                        fill={secText}
                        fontFamily="JetBrains Mono, monospace"
                        fontSize="6.4"
                      >
                        {synLoadedPreset
                          ? `${synZoneCount} ZONAS · ${synIsPlayable ? 'AUDIO ATIVO' : 'METADADOS'}`
                          : `CANAL ${activeSynthLayer === 'synthA' ? 'A' : activeSynthLayer === 'synthB' ? 'B' : 'C'} · .SF2/.SF3/.SFZ`}
                      </text>
                    </>
                  )}

                  {[
                    {
                      x: 21,
                      val:
                        synthOledMode === 'arp'
                          ? arpMode.slice(0, 6)
                          : synthOledMode === 'flt'
                            ? (synLayer.synth?.filterType ?? 'LP24')
                            : synthOledMode === 'env'
                              ? `${(synLayer.synth?.decay ?? 0.5).toFixed(1)}s`
                              : synLoadedPreset
                                ? synLoadedPreset.format.toUpperCase().slice(0, 6)
                                : 'VAZIO',
                      lbl:
                        synthOledMode === 'arp'
                          ? 'MODE'
                          : synthOledMode === 'env'
                            ? 'DEC'
                            : 'FMT',
                      active: true,
                    },
                    {
                      x: 64,
                      val:
                        synthOledMode === 'arp'
                          ? `${arpRange} OCT`
                          : synthOledMode === 'flt'
                            ? `${Math.round(synLayer.synth?.cutoff ?? 2400)}`
                            : synthOledMode === 'env'
                              ? `${Math.round((synLayer.synth?.attack ?? 0.05) * 1000)}m`
                              : synPresetCount > 0
                                ? `${synPresetIndex}/${synPresetCount}`
                                : '--',
                      lbl: synthOledMode === 'arp' ? 'RNG' : synthOledMode === 'flt' ? 'FREQ' : synthOledMode === 'env' ? 'ATK' : 'BANK',
                      active: false,
                    },
                    {
                      x: 107,
                      val:
                        synthOledMode === 'arp'
                          ? arpDiv
                          : synthOledMode === 'flt'
                            ? `${(synLayer.synth?.resonance ?? 1.8).toFixed(1)}`
                            : synthOledMode === 'env'
                              ? `${(synLayer.synth?.release ?? 0.6).toFixed(1)}s`
                              : activeSynthLayer === 'synthA'
                                ? 'SYN A'
                                : activeSynthLayer === 'synthB'
                                  ? 'SYN B'
                                  : 'SYN C',
                      lbl: synthOledMode === 'arp' ? 'DIV' : synthOledMode === 'flt' ? 'RES' : synthOledMode === 'env' ? 'REL' : 'CANAL',
                      active: false,
                    },
                  ].map((t, i) => (
                    <g key={i}>
                      <text
                        x={t.x}
                        y="49.5"
                        textAnchor="middle"
                        fill={secText}
                        fontFamily="JetBrains Mono, monospace"
                        fontSize="6.4"
                      >
                        {t.val}
                      </text>
                      <rect
                        x={t.x - 16}
                        y="52"
                        width="32"
                        height="9.5"
                        rx="1.2"
                        fill={t.active ? secText : '#0D141D'}
                        stroke="#496B8C"
                        strokeWidth="0.6"
                      />
                      <text
                        x={t.x}
                        y="58.8"
                        textAnchor="middle"
                        fill={t.active ? '#05070B' : secText}
                        fontFamily="JetBrains Mono, monospace"
                        fontSize="6.5"
                        fontWeight="700"
                      >
                        {t.lbl}
                      </text>
                    </g>
                  ))}
                </svg>
              </div>
            );
          })()}

          {/* 11 & 12. Pressed White Key Overlays + Overlapping Black Keys (Isolated from main panel tree) */}
          <KeybedOverlaysLayer
            showKeysNow={showKeysNow}
            activeNotes={activeNotes}
            subscribeActiveNotes={subscribeActiveNotes}
            midiLedRef={midiLedRef}
            midiLedColorRef={midiLedColorRef}
            mapRect={mapRect}
            scale={scale}
            accentHex={accentHex}
            isLowMemOrTouch={isLowMemOrTouch}
          />

          {/* 13. Interactive 88-Key Keybed Hit Surface */}
          {showKeysNow && (
            <div
              aria-label="88-Key Interactive Keybed"
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (e.pointerType === 'mouse' && e.button !== 0) return;
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // Ignore if pointer capture is unavailable
                }
                handleKeybedPointer(e, true);
              }}
              onPointerMove={(e) => {
                e.stopPropagation();
                if (e.pointerType === 'mouse' && (e.buttons & 1) === 0) {
                  if (pointerHeldNotesRef.current.has(e.pointerId)) {
                    releasePointerKey(e.pointerId);
                  }
                  return;
                }
                if (!pointerHeldNotesRef.current.has(e.pointerId) && e.pointerType === 'touch') {
                  return;
                }
                handleKeybedPointer(e, false);
              }}
              onPointerUp={(e) => {
                e.stopPropagation();
                try {
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                } catch {
                  // Ignore
                }
                releasePointerKey(e.pointerId);
              }}
              onPointerCancel={(e) => {
                releasePointerKey(e.pointerId);
              }}
              onLostPointerCapture={(e) => {
                releasePointerKey(e.pointerId);
              }}
              style={{
                position: 'absolute',
                left: keysBbox.left,
                top: keysBbox.top,
                width: keysBbox.width,
                height: keysBbox.height,
                cursor: 'pointer',
                touchAction: 'none',
                zIndex: 12,
              }}
            />
          )}
        </div>

        {/* Tactile Flank Module-Switcher Arrows (mappable in MIDI Learn) */}
        {isIsolatedModule && onStepModule && (() => {
          const order: Array<Exclude<BayFocusMode, 'fit'>> = ['org', 'pno_prg', 'syn', 'fx', 'org_pno_prg', 'syn_fx'];
          const names: Record<Exclude<BayFocusMode, 'fit'>, string> = {
            org: 'ORGAN',
            pno_prg: 'PIANO+PRG',
            syn: 'SYNTH',
            fx: 'EFFECTS',
            org_pno_prg: 'ORG+PNO',
            syn_fx: 'SYN+FX',
          };
          const curIdx = Math.max(0, order.indexOf(bayFocus as Exclude<BayFocusMode, 'fit'>));
          const prevBay = order[(curIdx - 1 + order.length) % order.length];
          const nextBay = order[(curIdx + 1) % order.length];
          const flankMidY = camera.offsetY + ((DECK_TOP_PX + DECK_BOTTOM_PX) / 2) * scale;

          const renderFlankArrow = (dir: -1 | 1) => {
            const ctrlId = dir < 0 ? 'view:module-prev' : 'view:module-next';
            const isArmed = armedMidiControlId === ctrlId;
            const isMapped = Boolean(mappedControlIds?.has(ctrlId));
            const targetName = dir < 0 ? names[prevBay] : names[nextBay];
            const dirLabel = dir < 0 ? 'Módulo Anterior (◀)' : 'Próximo Módulo (▶)';

            return (
              <button
                key={ctrlId}
                type="button"
                aria-label={dirLabel}
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onContextMenu={(e) => openMidiContextMenu(ctrlId, e)}
                onClick={(e) => {
                  e.stopPropagation();
                  if (midiLearnActive && onArmMidiControl) {
                    onArmMidiControl(ctrlId);
                    return;
                  }
                  onStepModule(dir);
                }}
                title={
                  midiLearnActive
                    ? `MIDI Learn: Clique para mapear ${dirLabel}`
                    : `${dirLabel} · ${targetName}${isMapped ? ' (Mapeado MIDI · Clique direito para remapear)' : ' · Clique direito para mapear MIDI'}`
                }
                style={{
                  position: 'absolute',
                  top: flankMidY,
                  transform: 'translateY(-50%)',
                  ...(dir < 0 ? { left: 12 } : { right: 12 }),
                  zIndex: 25,
                }}
                className={`group flex flex-col items-center justify-center gap-1 px-2 py-3 rounded-md border backdrop-blur-sm transition-all select-none ${
                  isArmed
                    ? 'bg-[#3A280A]/95 border-[#FFB020] text-[#FFD06B] ring-2 ring-[#FFB020] shadow-[0_0_16px_rgba(255,176,32,0.55)] cursor-crosshair'
                    : midiLearnActive && isMapped
                      ? 'bg-[#10261B]/95 border-emerald-400 text-emerald-300 ring-1 ring-emerald-400 shadow-[0_0_12px_rgba(16,185,129,0.4)] cursor-crosshair'
                      : midiLearnActive
                        ? 'bg-[#14161D]/90 border-dashed border-[#FFB020]/75 text-[#FFD06B] cursor-crosshair'
                        : 'bg-[#0C0E13]/82 border-white/18 text-zinc-200 hover:bg-[#8F1922]/92 hover:border-[#E0434E] hover:text-white shadow-[0_8px_22px_rgba(0,0,0,0.55)] cursor-pointer'
                }`}
              >
                {dir < 0 ? <ChevronLeft className="w-5 h-5" /> : <ChevronRight className="w-5 h-5" />}
                <span className="text-[9px] font-mono font-bold tracking-wider uppercase leading-none opacity-85 group-hover:opacity-100">
                  {targetName}
                </span>
                {isMapped && !midiLearnActive && (
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-emerald-400"
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          };

          return (
            <>
              {renderFlankArrow(-1)}
              {renderFlankArrow(1)}
            </>
          );
        })()}
      </div>

      {contextMenu && (
        <MidiContextMenu
          controlId={contextMenu.controlId}
          x={contextMenu.x}
          y={contextMenu.y}
          currentMapping={mappingByControlId.get(contextMenu.controlId)}
          onLearnMidiCc={(ctrlId) => {
            const label = MIDI_CONTROL_BY_ID[ctrlId]?.label ?? ctrlId;
            showPopup('MIDI LEARN', label.slice(0, 18));
            onArmMidiControl?.(ctrlId);
          }}
          onAssignMidiCc={(ctrlId, cc, ch, isPb) => {
            handleAssignMidiCc(ctrlId, cc, ch, isPb);
            const label = MIDI_CONTROL_BY_ID[ctrlId]?.label ?? ctrlId;
            showPopup('MIDI CC', `${label.slice(0, 10)}->${isPb ? 'PB' : `CC${cc}`}`);
          }}
          onRemoveMapping={(ctrlId) => {
            onRemoveMidiMapping?.(ctrlId);
            const label = MIDI_CONTROL_BY_ID[ctrlId]?.label ?? ctrlId;
            showPopup('MIDI REMOVIDO', label.slice(0, 18));
          }}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
};

export const NdMatrixPanel = React.memo(NdMatrixPanelInner);

