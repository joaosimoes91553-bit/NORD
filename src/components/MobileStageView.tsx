import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  FolderOpen,
  LayoutGrid,
  Monitor,
  Music,
  Piano,
  RotateCcw,
  Save,
  Sliders,
  Sparkles,
  Star,
  Volume2,
  Waves,
  Download,
  OctagonX,
} from 'lucide-react';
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
  StageProgram,
  SynthParams,
  getLayerFx,
} from '../types/synth';
import { StageAudioEngine } from '../audio/StageAudioEngine';
import { ActiveModal } from './TopBar';

type MobileTab = 'prog' | 'organ' | 'piano' | 'synth' | 'fx' | 'keys';

interface MobileStageViewProps {
  program: StageProgram;
  programs: StageProgram[];
  selectedProgramId: string;
  isDirty: boolean;
  audioEngine: StageAudioEngine;
  audioActive: boolean;
  midiInputsCount: number;
  activeOrganLayer: 'organA' | 'organB';
  activePianoLayer: 'pianoA' | 'pianoB';
  activeSynthLayer: 'synthA' | 'synthB' | 'synthC';
  fxFocusLayer: LayerId;
  transposeSemitones: number;
  activeNotes: Set<number>;
  sustainDown: boolean;
  onSelectOrganLayer: (id: 'organA' | 'organB') => void;
  onSelectPianoLayer: (id: 'pianoA' | 'pianoB') => void;
  onSelectSynthLayer: (id: 'synthA' | 'synthB' | 'synthC') => void;
  onSelectFxFocusLayer: (id: LayerId) => void;
  onChangeTranspose: (next: number) => void;
  onSelectProgram: (id: string) => void;
  onToggleFavorite: (id: string) => void;
  onSaveCurrentToActiveSlot: () => void;
  onOpenSaveModal: () => void;
  onUndoProgram: () => void;
  onExportPatch: () => void;
  onChangeScene: (scene: 1 | 2) => void;
  onChangeBpm: (bpm: number) => void;
  onChangeMasterLevel: (level: number) => void;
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
  onToggleAudio: () => void;
  onToggleModal: (modal: ActiveModal) => void;
  onPanic: () => void;
  onSwitchToClassic: () => void;
}

const DRAWBAR_LABELS = ["16'", "5⅓'", "8'", "4'", "2⅔'", "2'", "1⅗'", "1⅓'", "1'"];
const DRAWBAR_WHITE = [false, false, true, true, false, true, false, false, true];
const ZONES: LayerZone[] = ['All', 'Zone1', 'Zone2', 'Zone3', 'Zone4', 'Zone1-2', 'Zone2-3', 'Zone3-4'];
const ORGAN_MODELS: OrganParams['model'][] = ['B3', 'B3 Bass', 'Vox', 'Farfisa', 'Pipe 1', 'Pipe 2'];
const VIB_MODES: NonNullable<OrganParams['vibratoMode']>[] = ['C1', 'V1', 'C2', 'V2', 'C3', 'V3'];
const PIANO_CATEGORIES: PianoCategory[] = ['Grand', 'Upright', 'Electric', 'Clav', 'Digital', 'Misc'];
const PIANO_MODELS: PianoParams['model'][] = [
  'Imperial Grand',
  'White Grand',
  'Studio Upright',
  'Rhodes EP',
  'Wurlitzer',
  'Clavinet',
  'Digital Piano',
];
const SYNTH_WAVES: SynthParams['waveform'][] = ['Saw', 'Supersaw', 'Square', 'Triangle', 'FM Bell'];
const FILTER_TYPES: NonNullable<SynthParams['filterType']>[] = ['LP24', 'LP12', 'BP12', 'HP24'];
const VOICE_MODES: NonNullable<SynthParams['voiceMode']>[] = ['Poly', 'Mono', 'Legato'];
const LFO_WAVES: NonNullable<SynthParams['lfoWaveform']>[] = ['Sine', 'Triangle', 'Square', 'S&H'];
const LFO_DESTS: NonNullable<SynthParams['lfoDest']>[] = ['Off', 'Filter', 'Pitch', 'Both'];
const MOD1_TYPES: Mod1Type[] = ['A-Pan', 'Tremolo', 'RingMod', 'A-Wah', 'Wah', 'Pump'];
const MOD2_TYPES: Mod2Type[] = ['Phaser', 'Flanger', 'Chorus', 'Vibe', 'Ensemble', 'Spin'];
const AMP_MODELS: AmpModel[] = ['Small', 'JC', 'Twin', 'ToRotary', 'LP24', 'HP24'];
const REVERB_TYPES: ReverbModel[] = ['Spring', 'Booth', 'Room', 'Stage', 'Hall', 'Cathedral'];
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const IS_BLACK = [false, true, false, true, false, false, true, false, true, false, true, false];

const ORGAN_PRESETS: Array<{ name: string; patch: Partial<OrganParams> }> = [
  { name: 'Gospel', patch: { model: 'B3', drawbars: [8, 8, 8, 0, 0, 0, 0, 0, 8], percussion: '3rd', percFast: true, rotarySpeed: 'Fast', rotaryEnabled: true, vibratoOn: true, vibratoMode: 'C3' } },
  { name: 'Jazz', patch: { model: 'B3', drawbars: [8, 8, 8, 0, 0, 0, 0, 0, 0], percussion: '3rd', percFast: true, percSoft: true, rotarySpeed: 'Slow', rotaryEnabled: true, vibratoOn: false } },
  { name: 'Warm', patch: { model: 'B3', drawbars: [0, 0, 8, 6, 4, 2, 0, 0, 0], percussion: 'Off', rotarySpeed: 'Slow', rotaryEnabled: true } },
  { name: 'Vox', patch: { model: 'Vox', drawbars: [4, 0, 8, 6, 0, 5, 0, 3, 4], percussion: 'Off', rotarySpeed: 'Stop', rotaryEnabled: false, vibratoOn: true, vibratoMode: 'V2' } },
  { name: 'Pipe', patch: { model: 'Pipe 1', drawbars: [8, 6, 8, 6, 4, 6, 4, 2, 6], percussion: 'Off', rotarySpeed: 'Stop', rotaryEnabled: false, vibratoOn: false } },
];

const LAYER_META: Record<LayerId, { label: string; short: string; accent: string }> = {
  organA: { label: 'Organ A', short: 'ORG A', accent: '#F0A63C' },
  organB: { label: 'Organ B', short: 'ORG B', accent: '#F0A63C' },
  pianoA: { label: 'Piano A', short: 'PNO A', accent: '#2FD0B8' },
  pianoB: { label: 'Piano B', short: 'PNO B', accent: '#2FD0B8' },
  synthA: { label: 'Synth A', short: 'SYN A', accent: '#9A87FF' },
  synthB: { label: 'Synth B', short: 'SYN B', accent: '#9A87FF' },
  synthC: { label: 'Synth C', short: 'SYN C', accent: '#9A87FF' },
};

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function midiToNoteName(midi: number): string {
  return `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
}

interface TouchSliderRowProps {
  label: string;
  valueText: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  onChange: (val: number) => void;
}

const TouchSliderRow: React.FC<TouchSliderRowProps> = ({
  label,
  valueText,
  min,
  max,
  step = 0.01,
  value,
  onChange,
}) => (
  <div className="flex flex-col gap-0.5">
    <div className="flex items-center justify-between text-[11px]">
      <span className="font-sans font-medium text-zinc-300">{label}</span>
      <span className="font-mono text-zinc-100 tabular-nums">{valueText}</span>
    </div>
    <input
      type="range"
      className="touch-slider"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  </div>
);

interface TouchKeybedProps {
  startMidi: number;
  octaves: number;
  activeNotes: Set<number>;
  velocity: number;
  heightClass?: string;
  onNoteOn: (midi: number, velocity?: number) => void;
  onNoteOff: (midi: number) => void;
}

const TouchKeybed: React.FC<TouchKeybedProps> = ({
  startMidi,
  octaves,
  activeNotes,
  velocity,
  heightClass = 'h-48 sm:h-56',
  onNoteOn,
  onNoteOff,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pointerNotesRef = useRef<Map<number, number>>(new Map());

  const { whiteKeys, blackKeys } = useMemo(() => {
    const whites: Array<{ midi: number; index: number }> = [];
    const blacks: Array<{ midi: number; whiteLeftIdx: number }> = [];
    const total = octaves * 12 + 1;
    let wCount = 0;
    for (let i = 0; i < total; i++) {
      const midi = startMidi + i;
      if (midi > 108) break;
      if (IS_BLACK[midi % 12]) {
        blacks.push({ midi, whiteLeftIdx: wCount - 1 });
      } else {
        whites.push({ midi, index: wCount });
        wCount += 1;
      }
    }
    return { whiteKeys: whites, blackKeys: blacks };
  }, [startMidi, octaves]);

  const hitTestMidi = useCallback(
    (clientX: number, clientY: number): number | null => {
      const el = containerRef.current;
      if (!el || whiteKeys.length === 0) return null;
      const rect = el.getBoundingClientRect();
      const rx = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 0.9999);
      const ry = clamp((clientY - rect.top) / Math.max(1, rect.height), 0, 1);
      const whiteW = 1 / whiteKeys.length;

      if (ry < 0.61) {
        const blackHalf = whiteW * 0.32;
        for (const bk of blackKeys) {
          const center = (bk.whiteLeftIdx + 1) * whiteW;
          if (Math.abs(rx - center) <= blackHalf) {
            return bk.midi;
          }
        }
      }
      const wIdx = Math.min(whiteKeys.length - 1, Math.floor(rx / whiteW));
      return whiteKeys[wIdx]?.midi ?? null;
    },
    [whiteKeys, blackKeys]
  );

  const releasePointer = useCallback(
    (pointerId: number) => {
      const held = pointerNotesRef.current.get(pointerId);
      if (held !== undefined) {
        pointerNotesRef.current.delete(pointerId);
        onNoteOff(held);
      }
    },
    [onNoteOff]
  );

  const handlePointer = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const midi = hitTestMidi(e.clientX, e.clientY);
      if (midi === null) return;
      const prev = pointerNotesRef.current.get(e.pointerId);
      if (prev === midi) return;
      if (prev !== undefined) {
        onNoteOff(prev);
      }
      pointerNotesRef.current.set(e.pointerId, midi);
      onNoteOn(midi, velocity);
    },
    [hitTestMidi, onNoteOff, onNoteOn, velocity]
  );

  const whiteWidthPct = 100 / Math.max(1, whiteKeys.length);

  return (
    <div
      ref={containerRef}
      role="application"
      aria-label="Teclado multi-toque"
      className={`relative w-full ${heightClass} select-none rounded-lg overflow-hidden border border-white/15 bg-[#090B0F]`}
      style={{ touchAction: 'none' }}
      onPointerDown={(e) => {
        e.preventDefault();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Ignore unsupported capture
        }
        handlePointer(e);
      }}
      onPointerMove={(e) => {
        if (!pointerNotesRef.current.has(e.pointerId)) return;
        handlePointer(e);
      }}
      onPointerUp={(e) => {
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {
          // Ignore
        }
        releasePointer(e.pointerId);
      }}
      onPointerCancel={(e) => releasePointer(e.pointerId)}
      onLostPointerCapture={(e) => releasePointer(e.pointerId)}
    >
      {/* White keys */}
      <div className="absolute inset-0 flex">
        {whiteKeys.map((wk) => {
          const pressed = activeNotes.has(wk.midi);
          const isC = wk.midi % 12 === 0;
          return (
            <div
              key={wk.midi}
              className={`relative flex-1 h-full border-r border-zinc-400/70 last:border-r-0 flex items-end justify-center pb-2 ${
                pressed
                  ? 'bg-[#D92632]/25 shadow-[inset_0_0_12px_rgba(217,38,50,0.45)]'
                  : 'bg-[#F4F1E8]'
              }`}
            >
              {isC && (
                <span
                  className={`text-[10px] font-mono font-bold ${
                    pressed ? 'text-[#8F1922]' : 'text-zinc-500'
                  }`}
                >
                  {midiToNoteName(wk.midi)}
                </span>
              )}
            </div>
          );
        })}
      </div>

      {/* Black keys */}
      {blackKeys.map((bk) => {
        const pressed = activeNotes.has(bk.midi);
        const leftPct = (bk.whiteLeftIdx + 1) * whiteWidthPct - whiteWidthPct * 0.31;
        const wPct = whiteWidthPct * 0.62;
        return (
          <div
            key={bk.midi}
            style={{ left: `${leftPct}%`, width: `${wPct}%`, height: '60%' }}
            className={`absolute top-0 rounded-b-md border border-black shadow-[0_3px_6px_rgba(0,0,0,0.65)] pointer-events-none ${
              pressed ? 'bg-[#B61F2B]' : 'bg-[#191C22]'
            }`}
          />
        );
      })}
    </div>
  );
};

const MobileStageViewInner: React.FC<MobileStageViewProps> = ({
  program,
  programs,
  selectedProgramId,
  isDirty,
  audioEngine,
  audioActive,
  midiInputsCount,
  activeOrganLayer,
  activePianoLayer,
  activeSynthLayer,
  fxFocusLayer,
  transposeSemitones,
  activeNotes,
  sustainDown,
  onSelectOrganLayer,
  onSelectPianoLayer,
  onSelectSynthLayer,
  onSelectFxFocusLayer,
  onChangeTranspose,
  onSelectProgram,
  onToggleFavorite,
  onSaveCurrentToActiveSlot,
  onOpenSaveModal,
  onUndoProgram,
  onExportPatch,
  onChangeScene,
  onChangeBpm,
  onChangeMasterLevel,
  onUpdateLayer,
  onUpdateOrgan,
  onUpdatePiano,
  onUpdateSynth,
  onUpdateFx,
  onUpdateMasterComp,
  onNoteOn,
  onNoteOff,
  onToggleSustain,
  onToggleAudio,
  onToggleModal,
  onPanic,
  onSwitchToClassic,
}) => {
  const [tab, setTab] = useState<MobileTab>('keys');
  const [showTabletKeys, setShowTabletKeys] = useState(false);
  const [keyStartMidi, setKeyStartMidi] = useState(48); // C3
  const [keyOctaves, setKeyOctaves] = useState(2);
  const [touchVelocity, setTouchVelocity] = useState(104);
  const [pitchBend, setPitchBend] = useState(0);
  const [modWheel, setModWheel] = useState(0);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [progSearch, setProgSearch] = useState('');
  const tapTimesRef = useRef<number[]>([]);
  const dlyTapTimesRef = useRef<number[]>([]);

  const orgLayer = program.layers[activeOrganLayer];
  const pnoLayer = program.layers[activePianoLayer];
  const synLayer = program.layers[activeSynthLayer];
  const fxRack = useMemo(() => getLayerFx(program, fxFocusLayer), [program, fxFocusLayer]);
  const orgParams = orgLayer.organ;
  const pnoParams = pnoLayer.piano;
  const synParams = synLayer.synth;

  const filteredPrograms = useMemo(() => {
    const q = progSearch.trim().toLowerCase();
    return programs.filter((p) => {
      if (onlyFavorites && !p.favorite) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
      );
    });
  }, [programs, onlyFavorites, progSearch]);

  const handleTapTempo = useCallback(
    (target: 'bpm' | 'delay') => {
      const now = performance.now();
      const ref = target === 'bpm' ? tapTimesRef : dlyTapTimesRef;
      ref.current = [...ref.current.filter((t) => now - t < 2400), now].slice(-5);
      if (ref.current.length >= 2) {
        const diffs: number[] = [];
        for (let i = 1; i < ref.current.length; i++) {
          diffs.push(ref.current[i] - ref.current[i - 1]);
        }
        const avgMs = diffs.reduce((a, b) => a + b, 0) / diffs.length;
        if (target === 'bpm') {
          onChangeBpm(clamp(Math.round(60000 / Math.max(250, avgMs)), 60, 200));
        } else {
          onUpdateFx(fxFocusLayer, 'delay', { timeMs: clamp(Math.round(avgMs), 40, 1200) });
        }
      }
    },
    [onChangeBpm, onUpdateFx, fxFocusLayer]
  );

  const handleDrawbarDrag = useCallback(
    (idx: number, clientY: number, el: HTMLDivElement) => {
      if (!orgParams) return;
      const rect = el.getBoundingClientRect();
      const norm = clamp((clientY - rect.top) / Math.max(1, rect.height), 0, 1);
      const step = Math.round(norm * 8);
      if (orgParams.drawbars[idx] === step) return;
      const next = [...orgParams.drawbars] as OrganParams['drawbars'];
      next[idx] = step;
      onUpdateOrgan(activeOrganLayer, { drawbars: next });
    },
    [orgParams, activeOrganLayer, onUpdateOrgan]
  );

  const segBtn = (active: boolean) =>
    `min-h-[40px] px-3 rounded-lg text-[12px] font-sans font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
      active
        ? 'bg-[#8F1922] text-white border-[#C82934]'
        : 'bg-[#171B24] text-zinc-200 border-white/10 active:bg-[#232938]'
    }`;

  const cardCls = 'rounded-xl bg-[#14171F] border border-white/10 p-3.5 space-y-3';

  return (
    <div className="h-[100dvh] w-full flex flex-col bg-[#0D0F13] text-[#EEF2F6] overflow-hidden select-none">
      {/* Compact Sticky Top Header (<= 50px) */}
      <header className="shrink-0 pt-safe bg-[#0D0F13] border-b border-white/10 px-3 py-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[15px] tracking-tight font-sans text-white whitespace-nowrap shrink-0">
            <strong className="font-extrabold">nord</strong>{' '}
            <span className="font-light text-zinc-300">stage 4</span>
          </span>
          <span className="text-zinc-600" aria-hidden="true">·</span>
          <span className="text-[12px] font-sans font-semibold text-[#79BDF2] truncate">
            {program.name}
            {isDirty ? ' *' : ''}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!audioActive && (
            <button
              type="button"
              onClick={onToggleAudio}
              className="min-h-[36px] px-2.5 rounded-md bg-emerald-900/60 border border-emerald-500/50 text-emerald-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <Volume2 className="w-3.5 h-3.5" />
              Som
            </button>
          )}
          <button
            type="button"
            onClick={() => onToggleModal('debug')}
            className="min-h-[36px] px-2.5 rounded-md bg-[#161A23] border border-white/12 text-zinc-200 text-[11px] font-semibold cursor-pointer whitespace-nowrap"
            aria-label="Configurações de Áudio e MIDI"
          >
            {midiInputsCount > 0 ? `MIDI (${midiInputsCount})` : 'Áudio'}
          </button>
          <button
            type="button"
            onClick={onSwitchToClassic}
            className="min-h-[36px] px-2 rounded-md bg-[#161A23] border border-white/12 text-zinc-300 text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap"
            title="Alternar para o painel clássico completo"
          >
            <Monitor className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Clássico</span>
          </button>
          <button
            type="button"
            onClick={onPanic}
            className="min-h-[36px] px-2.5 rounded-md bg-[#4B161C] border border-[#B82A34] text-rose-100 text-[11px] font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap"
            aria-label="Panic - Parar todas as notas"
          >
            <OctagonX className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Stop</span>
          </button>
        </div>
      </header>

      {/* Scrollable Workspace Content */}
      <main className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3 overscroll-contain">
        {/* PROG / MIXER / PRESETS */}
        {tab === 'prog' && (
          <div className="max-w-4xl mx-auto space-y-3">
            {/* Master & Scene Controls */}
            <section className={cardCls}>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <div className="text-[11px] font-mono text-zinc-400">{program.id}</div>
                  <div className="text-[16px] font-sans font-bold text-white">{program.name}</div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onChangeScene(program.scene === 1 ? 2 : 1)}
                    className={segBtn(program.scene === 2)}
                  >
                    Scene {program.scene === 2 ? 'II' : 'I'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleModal('sonido')}
                    className="min-h-[40px] px-3 rounded-lg bg-[#1A202D] border border-white/15 text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <FolderOpen className="w-4 h-4 text-[#79BDF2]" />
                    Load
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <TouchSliderRow
                  label="Master Level"
                  valueText={`${Math.round(program.masterLevel * 100)}%`}
                  min={0}
                  max={1}
                  value={program.masterLevel}
                  onChange={onChangeMasterLevel}
                />
                <div className="flex items-center justify-between gap-2 bg-[#0F1219] border border-white/10 rounded-lg px-3 py-2">
                  <div>
                    <div className="text-[11px] text-zinc-400">Transpose</div>
                    <div className="text-[15px] font-mono font-bold text-white tabular-nums">
                      {transposeSemitones > 0 ? `+${transposeSemitones}` : transposeSemitones} st
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onChangeTranspose(clamp(transposeSemitones - 1, -12, 12))}
                      className="w-11 h-11 rounded-lg bg-[#1A1E28] border border-white/15 text-white text-lg font-bold cursor-pointer"
                    >
                      −
                    </button>
                    <button
                      type="button"
                      onClick={() => onChangeTranspose(0)}
                      className="px-2.5 h-11 rounded-lg bg-[#1A1E28] border border-white/10 text-zinc-300 text-xs font-mono cursor-pointer"
                    >
                      0
                    </button>
                    <button
                      type="button"
                      onClick={() => onChangeTranspose(clamp(transposeSemitones + 1, -12, 12))}
                      className="w-11 h-11 rounded-lg bg-[#1A1E28] border border-white/15 text-white text-lg font-bold cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div className="flex-1">
                  <TouchSliderRow
                    label="Master Clock BPM"
                    valueText={`${program.bpm} BPM`}
                    min={60}
                    max={200}
                    step={1}
                    value={program.bpm}
                    onChange={onChangeBpm}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => handleTapTempo('bpm')}
                  className="min-h-[44px] px-4 mt-4 rounded-lg bg-[#1F2533] border border-white/15 text-white text-xs font-bold cursor-pointer"
                >
                  Tap
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                <button
                  type="button"
                  onClick={onSaveCurrentToActiveSlot}
                  className="min-h-[44px] px-3 rounded-lg bg-[#8F1922] border border-[#C82934] text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  Salvar
                </button>
                <button
                  type="button"
                  onClick={onOpenSaveModal}
                  className="min-h-[44px] px-3 rounded-lg bg-[#1A1F2B] border border-white/12 text-zinc-100 text-xs font-semibold cursor-pointer"
                >
                  Salvar como...
                </button>
                <button
                  type="button"
                  onClick={onUndoProgram}
                  className="min-h-[44px] px-3 rounded-lg bg-[#1A1F2B] border border-white/12 text-zinc-100 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Desfazer
                </button>
                <button
                  type="button"
                  onClick={onExportPatch}
                  className="min-h-[44px] px-3 rounded-lg bg-[#1A1F2B] border border-white/12 text-zinc-100 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Exportar
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onToggleModal('rendimiento')}
                  className="min-h-[42px] px-3 rounded-lg bg-[#141923] border border-white/10 text-zinc-200 text-xs font-semibold cursor-pointer"
                >
                  Splits & Roteamento MIDI
                </button>
                <button
                  type="button"
                  onClick={() => onToggleModal('ns4b')}
                  className="min-h-[42px] px-3 rounded-lg bg-[#141923] border border-white/10 text-zinc-200 text-xs font-semibold cursor-pointer"
                >
                  Toolkit / Bancos .NS4B
                </button>
              </div>
            </section>

            {/* Quick 7-Layer Mixer */}
            <section className={cardCls}>
              <h2 className="text-xs font-sans font-bold tracking-wider uppercase text-zinc-400">
                Mixer de Camadas (7 Layers)
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {ALL_LAYER_IDS.map((id) => {
                  const cfg = program.layers[id];
                  const meta = LAYER_META[id];
                  return (
                    <div
                      key={id}
                      className={`rounded-lg border px-3 py-2 flex items-center gap-3 ${
                        cfg.enabled
                          ? 'bg-[#191D27] border-white/18'
                          : 'bg-[#10131A] border-white/5 opacity-70'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onUpdateLayer(id, { enabled: !cfg.enabled })}
                        className={`min-w-[66px] min-h-[40px] px-2 rounded-md text-[11px] font-mono font-bold border cursor-pointer ${
                          cfg.enabled
                            ? 'bg-[#8F1922] border-[#C82934] text-white'
                            : 'bg-[#171A22] border-white/10 text-zinc-400'
                        }`}
                      >
                        {meta.short}
                      </button>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-zinc-300 truncate">{cfg.zone}</span>
                          <span className="font-mono text-zinc-100 tabular-nums">
                            {Math.round(cfg.level * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          className="touch-slider"
                          min={0}
                          max={1}
                          step={0.01}
                          value={cfg.level}
                          onChange={(e) => onUpdateLayer(id, { level: Number(e.target.value) })}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Programs / Presets Bank */}
            <section className={cardCls}>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-sans font-bold tracking-wider uppercase text-zinc-400">
                  Programas & Favoritos ({filteredPrograms.length})
                </h2>
                <button
                  type="button"
                  onClick={() => setOnlyFavorites((v) => !v)}
                  className={segBtn(onlyFavorites)}
                >
                  <span className="flex items-center gap-1">
                    <Star className="w-3.5 h-3.5" />
                    Favoritos
                  </span>
                </button>
              </div>
              <input
                type="search"
                value={progSearch}
                onChange={(e) => setProgSearch(e.target.value)}
                placeholder="Buscar programa ou categoria..."
                className="w-full h-11 px-3 rounded-lg bg-[#0F1218] border border-white/12 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#C82934]"
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[300px] overflow-y-auto">
                {filteredPrograms.map((p) => {
                  const selected = p.id === selectedProgramId;
                  return (
                    <div
                      key={p.id}
                      className={`flex items-center gap-2 rounded-lg border px-3 py-2 ${
                        selected
                          ? 'bg-[#2C1317] border-[#C82934]'
                          : 'bg-[#10131A] border-white/8'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectProgram(p.id)}
                        className="flex-1 min-w-0 text-left min-h-[40px] cursor-pointer"
                      >
                        <div className="text-[11px] font-mono text-zinc-400">
                          {p.id} · {p.category}
                        </div>
                        <div className="text-[13px] font-sans font-semibold text-white truncate">
                          {p.name}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleFavorite(p.id)}
                        aria-label="Favoritar programa"
                        className="w-10 h-10 rounded-lg flex items-center justify-center text-zinc-400 hover:text-amber-300 cursor-pointer"
                      >
                        <Star
                          className={`w-4 h-4 ${p.favorite ? 'fill-amber-400 text-amber-400' : ''}`}
                        />
                      </button>
                    </div>
                  );
                })}
                {filteredPrograms.length === 0 && (
                  <p className="text-xs text-zinc-400 py-4 text-center col-span-full">
                    Nenhum programa encontrado.
                  </p>
                )}
              </div>
            </section>
          </div>
        )}

        {/* ORGAN ENGINE */}
        {tab === 'organ' && orgParams && (
          <div className="max-w-4xl mx-auto space-y-3">
            <section className={cardCls}>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  {(['organA', 'organB'] as const).map((id) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onSelectOrganLayer(id)}
                      className={segBtn(activeOrganLayer === id)}
                    >
                      {id === 'organA' ? 'Organ A' : 'Organ B'}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => onUpdateLayer(activeOrganLayer, { enabled: !orgLayer.enabled })}
                  className={segBtn(orgLayer.enabled)}
                >
                  {orgLayer.enabled ? 'Ativado' : 'Desativado'}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <TouchSliderRow
                  label="Volume"
                  valueText={`${Math.round(orgLayer.level * 100)}%`}
                  min={0}
                  max={1}
                  value={orgLayer.level}
                  onChange={(level) => onUpdateLayer(activeOrganLayer, { level })}
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-zinc-300">Oitava</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onUpdateLayer(activeOrganLayer, { octave: clamp(orgLayer.octave - 1, -2, 2) })}
                      className="w-10 h-10 rounded-lg bg-[#191D27] border border-white/15 text-white font-bold cursor-pointer"
                    >
                      −
                    </button>
                    <span className="w-8 text-center font-mono text-sm text-white tabular-nums">
                      {orgLayer.octave > 0 ? `+${orgLayer.octave}` : orgLayer.octave}
                    </span>
                    <button
                      type="button"
                      onClick={() => onUpdateLayer(activeOrganLayer, { octave: clamp(orgLayer.octave + 1, -2, 2) })}
                      className="w-10 h-10 rounded-lg bg-[#191D27] border border-white/15 text-white font-bold cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>
                <select
                  aria-label="Zona Organ"
                  value={orgLayer.zone}
                  onChange={(e) => onUpdateLayer(activeOrganLayer, { zone: e.target.value as LayerZone })}
                  className="h-10 px-3 rounded-lg bg-[#0F1218] border border-white/12 text-sm text-white"
                >
                  {ZONES.map((z) => (
                    <option key={z} value={z}>
                      Zona: {z}
                    </option>
                  ))}
                </select>
              </div>
            </section>

            {/* 9 Real Touch Drawbars */}
            <section className={cardCls}>
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-sans font-bold tracking-wider uppercase text-zinc-400">
                  Drawbars (Arraste para baixo/cima)
                </h2>
                <span className="text-xs font-mono text-amber-300 tabular-nums">
                  {orgParams.drawbars.join('')}
                </span>
              </div>
              <div className="grid grid-cols-9 gap-1.5 sm:gap-2.5 pt-1">
                {orgParams.drawbars.map((val, idx) => {
                  const pct = (val / 8) * 100;
                  const isWhite = DRAWBAR_WHITE[idx];
                  return (
                    <div key={idx} className="flex flex-col items-center gap-1.5">
                      <span className="text-[10px] font-mono text-zinc-400">{DRAWBAR_LABELS[idx]}</span>
                      <div
                        className="relative w-full h-44 sm:h-52 rounded-md bg-[#0B0E14] border border-white/12 overflow-hidden"
                        style={{ touchAction: 'none' }}
                        onPointerDown={(e) => {
                          try {
                            e.currentTarget.setPointerCapture(e.pointerId);
                          } catch {
                            // Ignore
                          }
                          handleDrawbarDrag(idx, e.clientY, e.currentTarget);
                        }}
                        onPointerMove={(e) => {
                          if (e.buttons === 0 && e.pointerType === 'mouse') return;
                          handleDrawbarDrag(idx, e.clientY, e.currentTarget);
                        }}
                      >
                        <div
                          style={{ height: `${pct}%` }}
                          className={`absolute top-0 left-0 right-0 transition-[height] duration-75 ${
                            isWhite
                              ? 'bg-gradient-to-b from-[#ECE7DA] to-[#BDB5A2]'
                              : idx <= 1
                                ? 'bg-gradient-to-b from-[#8A442C] to-[#592919]'
                                : 'bg-gradient-to-b from-[#3A404D] to-[#1D2028]'
                          }`}
                        />
                        <div
                          style={{ top: `calc(${pct}% - 10px)` }}
                          className="absolute left-0.5 right-0.5 h-5 rounded-sm bg-[#D92632] border border-white/40 pointer-events-none"
                        />
                      </div>
                      <span className="text-xs font-mono font-bold text-white tabular-nums">{val}</span>
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-wrap gap-1.5 pt-1">
                {ORGAN_PRESETS.map((pr) => (
                  <button
                    key={pr.name}
                    type="button"
                    onClick={() => onUpdateOrgan(activeOrganLayer, pr.patch)}
                    className="min-h-[38px] px-3 rounded-lg bg-[#1B202C] border border-white/12 text-xs font-semibold text-zinc-100 cursor-pointer"
                  >
                    {pr.name}
                  </button>
                ))}
              </div>
            </section>

            {/* Organ Model, Percussion, Vibrato, Rotary */}
            <section className={cardCls}>
              <div className="space-y-2">
                <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">Modelo</div>
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                  {ORGAN_MODELS.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => onUpdateOrgan(activeOrganLayer, { model: m })}
                      className={segBtn(orgParams.model === m)}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                <div className="space-y-1.5">
                  <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">Percussão</div>
                  <div className="flex gap-1.5">
                    {(['Off', '2nd', '3rd'] as const).map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => onUpdateOrgan(activeOrganLayer, { percussion: p })}
                        className={`flex-1 ${segBtn(orgParams.percussion === p)}`}
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => onUpdateOrgan(activeOrganLayer, { percFast: !orgParams.percFast })}
                      className={`flex-1 ${segBtn(orgParams.percFast)}`}
                    >
                      Fast
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdateOrgan(activeOrganLayer, { percSoft: !orgParams.percSoft })}
                      className={`flex-1 ${segBtn(Boolean(orgParams.percSoft))}`}
                    >
                      Soft
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">Vibrato / Chorus</span>
                    <button
                      type="button"
                      onClick={() => onUpdateOrgan(activeOrganLayer, { vibratoOn: !orgParams.vibratoOn })}
                      className="text-xs font-mono text-[#79BDF2] cursor-pointer"
                    >
                      {orgParams.vibratoOn ? 'ON' : 'OFF'}
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {VIB_MODES.map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => onUpdateOrgan(activeOrganLayer, { vibratoMode: v, vibratoOn: true })}
                        className={segBtn((orgParams.vibratoMode ?? 'C3') === v && Boolean(orgParams.vibratoOn))}
                      >
                        {v}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">Rotary Speaker</span>
                    <button
                      type="button"
                      onClick={() => onUpdateOrgan(activeOrganLayer, { rotaryEnabled: !(orgParams.rotaryEnabled ?? true) })}
                      className="text-xs font-mono text-[#79BDF2] cursor-pointer"
                    >
                      {(orgParams.rotaryEnabled ?? true) ? 'ON' : 'OFF'}
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(['Stop', 'Slow', 'Fast'] as const).map((spd) => (
                      <button
                        key={spd}
                        type="button"
                        onClick={() => onUpdateOrgan(activeOrganLayer, { rotarySpeed: spd, rotaryEnabled: true })}
                        className={segBtn(orgParams.rotarySpeed === spd && (orgParams.rotaryEnabled ?? true))}
                      >
                        {spd}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}

        {/* PIANO ENGINE */}
        {tab === 'piano' && pnoParams && (
          <div className="max-w-4xl mx-auto space-y-3">
            <section className={cardCls}>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  {(['pianoA', 'pianoB'] as const).map((id) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onSelectPianoLayer(id)}
                      className={segBtn(activePianoLayer === id)}
                    >
                      {id === 'pianoA' ? 'Piano A' : 'Piano B'}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onToggleModal('sonido')}
                    className="min-h-[40px] px-3 rounded-lg bg-[#1A202D] border border-white/15 text-xs font-semibold text-white cursor-pointer"
                  >
                    Samples
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateLayer(activePianoLayer, { enabled: !pnoLayer.enabled })}
                    className={segBtn(pnoLayer.enabled)}
                  >
                    {pnoLayer.enabled ? 'Ativado' : 'Desativado'}
                  </button>
                </div>
              </div>

              {pnoLayer.customInstrument && (
                <div className="text-xs font-mono text-emerald-300 truncate">
                  Sample ativo: {pnoLayer.customInstrument.name} ({pnoLayer.customInstrument.format.toUpperCase()})
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <TouchSliderRow
                  label="Volume"
                  valueText={`${Math.round(pnoLayer.level * 100)}%`}
                  min={0}
                  max={1}
                  value={pnoLayer.level}
                  onChange={(level) => onUpdateLayer(activePianoLayer, { level })}
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-zinc-300">Oitava</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onUpdateLayer(activePianoLayer, { octave: clamp(pnoLayer.octave - 1, -2, 2) })}
                      className="w-10 h-10 rounded-lg bg-[#191D27] border border-white/15 text-white font-bold cursor-pointer"
                    >
                      −
                    </button>
                    <span className="w-8 text-center font-mono text-sm text-white tabular-nums">
                      {pnoLayer.octave > 0 ? `+${pnoLayer.octave}` : pnoLayer.octave}
                    </span>
                    <button
                      type="button"
                      onClick={() => onUpdateLayer(activePianoLayer, { octave: clamp(pnoLayer.octave + 1, -2, 2) })}
                      className="w-10 h-10 rounded-lg bg-[#191D27] border border-white/15 text-white font-bold cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>
                <select
                  aria-label="Zona Piano"
                  value={pnoLayer.zone}
                  onChange={(e) => onUpdateLayer(activePianoLayer, { zone: e.target.value as LayerZone })}
                  className="h-10 px-3 rounded-lg bg-[#0F1218] border border-white/12 text-sm text-white"
                >
                  {ZONES.map((z) => (
                    <option key={z} value={z}>
                      Zona: {z}
                    </option>
                  ))}
                </select>
              </div>
            </section>

            <section className={cardCls}>
              <div className="space-y-2">
                <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">Categoria</div>
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                  {PIANO_CATEGORIES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => onUpdatePiano(activePianoLayer, { category: c })}
                      className={segBtn((pnoParams.category ?? 'Grand') === c)}
                    >
                      {c}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">Modelo</span>
                  <select
                    value={pnoParams.model}
                    onChange={(e) => onUpdatePiano(activePianoLayer, { model: e.target.value as PianoParams['model'] })}
                    className="h-11 px-3 rounded-lg bg-[#0F1218] border border-white/12 text-sm text-white"
                  >
                    {PIANO_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="space-y-1">
                  <span className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">Timbre</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(['Soft', 'Mid', 'Bright'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => onUpdatePiano(activePianoLayer, { timbre: t })}
                        className={segBtn(pnoParams.timbre === t)}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <TouchSliderRow
                  label="Brilho (Brightness)"
                  valueText={`${Math.round(pnoParams.brightness * 100)}%`}
                  min={0}
                  max={1}
                  value={pnoParams.brightness}
                  onChange={(brightness) => onUpdatePiano(activePianoLayer, { brightness })}
                />
                <TouchSliderRow
                  label="Decay"
                  valueText={`${pnoParams.decay.toFixed(2)}s`}
                  min={0.3}
                  max={4.5}
                  step={0.05}
                  value={pnoParams.decay}
                  onChange={(decay) => onUpdatePiano(activePianoLayer, { decay })}
                />
                <TouchSliderRow
                  label="String Resonance"
                  valueText={`${Math.round(pnoParams.stringResonance * 100)}%`}
                  min={0}
                  max={1}
                  value={pnoParams.stringResonance}
                  onChange={(stringResonance) => onUpdatePiano(activePianoLayer, { stringResonance })}
                />
                <TouchSliderRow
                  label="Release Noise"
                  valueText={`${Math.round(pnoParams.releaseNoise * 100)}%`}
                  min={0}
                  max={1}
                  value={pnoParams.releaseNoise}
                  onChange={(releaseNoise) => onUpdatePiano(activePianoLayer, { releaseNoise })}
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <button
                  type="button"
                  onClick={() => onUpdatePiano(activePianoLayer, { softRelease: !pnoParams.softRelease })}
                  className={segBtn(Boolean(pnoParams.softRelease))}
                >
                  Soft Rel: {pnoParams.softRelease ? 'ON' : 'OFF'}
                </button>
                <button
                  type="button"
                  onClick={() => onUpdatePiano(activePianoLayer, { unison: ((pnoParams.unison ?? 0) + 1) % 4 })}
                  className={segBtn((pnoParams.unison ?? 0) > 0)}
                >
                  Unison: {pnoParams.unison ?? 0}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const order: Array<'Light' | 'Medium' | 'Heavy'> = ['Light', 'Medium', 'Heavy'];
                    const next = order[(order.indexOf(pnoParams.touch ?? 'Medium') + 1) % order.length];
                    onUpdatePiano(activePianoLayer, { touch: next });
                  }}
                  className={segBtn(true)}
                >
                  Touch: {pnoParams.touch ?? 'Medium'}
                </button>
                <button
                  type="button"
                  onClick={() => onUpdatePiano(activePianoLayer, { dynComp: ((pnoParams.dynComp ?? 0) + 1) % 4 })}
                  className={segBtn((pnoParams.dynComp ?? 0) > 0)}
                >
                  Dyn Comp: {pnoParams.dynComp ?? 0}
                </button>
              </div>
            </section>
          </div>
        )}

        {/* SYNTH ENGINE */}
        {tab === 'synth' && synParams && (
          <div className="max-w-4xl mx-auto space-y-3">
            <section className={cardCls}>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5">
                  {(['synthA', 'synthB', 'synthC'] as const).map((id) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onSelectSynthLayer(id)}
                      className={segBtn(activeSynthLayer === id)}
                    >
                      {id === 'synthA' ? 'Synth A' : id === 'synthB' ? 'Synth B' : 'Synth C'}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onToggleModal('sonido')}
                    className="min-h-[40px] px-3 rounded-lg bg-[#1A202D] border border-white/15 text-xs font-semibold text-white cursor-pointer"
                  >
                    Samples
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateLayer(activeSynthLayer, { enabled: !synLayer.enabled })}
                    className={segBtn(synLayer.enabled)}
                  >
                    {synLayer.enabled ? 'Ativado' : 'Desativado'}
                  </button>
                </div>
              </div>

              {synLayer.customInstrument && (
                <div className="text-xs font-mono text-emerald-300 truncate">
                  Sample ativo: {synLayer.customInstrument.name} ({synLayer.customInstrument.format.toUpperCase()})
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <TouchSliderRow
                  label="Volume"
                  valueText={`${Math.round(synLayer.level * 100)}%`}
                  min={0}
                  max={1}
                  value={synLayer.level}
                  onChange={(level) => onUpdateLayer(activeSynthLayer, { level })}
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-zinc-300">Oitava</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onUpdateLayer(activeSynthLayer, { octave: clamp(synLayer.octave - 1, -2, 2) })}
                      className="w-10 h-10 rounded-lg bg-[#191D27] border border-white/15 text-white font-bold cursor-pointer"
                    >
                      −
                    </button>
                    <span className="w-8 text-center font-mono text-sm text-white tabular-nums">
                      {synLayer.octave > 0 ? `+${synLayer.octave}` : synLayer.octave}
                    </span>
                    <button
                      type="button"
                      onClick={() => onUpdateLayer(activeSynthLayer, { octave: clamp(synLayer.octave + 1, -2, 2) })}
                      className="w-10 h-10 rounded-lg bg-[#191D27] border border-white/15 text-white font-bold cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>
                <select
                  aria-label="Zona Synth"
                  value={synLayer.zone}
                  onChange={(e) => onUpdateLayer(activeSynthLayer, { zone: e.target.value as LayerZone })}
                  className="h-10 px-3 rounded-lg bg-[#0F1218] border border-white/12 text-sm text-white"
                >
                  {ZONES.map((z) => (
                    <option key={z} value={z}>
                      Zona: {z}
                    </option>
                  ))}
                </select>
              </div>
            </section>

            {/* Osc & Filter */}
            <section className={cardCls}>
              <div className="space-y-2">
                <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">Oscilador</div>
                <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
                  {SYNTH_WAVES.map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => onUpdateSynth(activeSynthLayer, { waveform: w })}
                      className={segBtn(synParams.waveform === w)}
                    >
                      {w}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">Modo Voz</div>
                  <div className="grid grid-cols-3 gap-1">
                    {VOICE_MODES.map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => onUpdateSynth(activeSynthLayer, { voiceMode: v })}
                        className={segBtn((synParams.voiceMode ?? 'Poly') === v)}
                      >
                        {v}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">Filtro</div>
                  <div className="grid grid-cols-4 gap-1">
                    {FILTER_TYPES.map((ft) => (
                      <button
                        key={ft}
                        type="button"
                        onClick={() => onUpdateSynth(activeSynthLayer, { filterType: ft })}
                        className={segBtn((synParams.filterType ?? 'LP24') === ft)}
                      >
                        {ft}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <TouchSliderRow
                  label="Cutoff"
                  valueText={`${Math.round(synParams.cutoff)} Hz`}
                  min={0}
                  max={1}
                  step={0.005}
                  value={clamp(Math.log(Math.max(80, synParams.cutoff) / 80) / Math.log(16000 / 80), 0, 1)}
                  onChange={(v) => onUpdateSynth(activeSynthLayer, { cutoff: Math.round(80 * Math.pow(16000 / 80, v)) })}
                />
                <TouchSliderRow
                  label="Resonance"
                  valueText={synParams.resonance.toFixed(1)}
                  min={0.5}
                  max={18}
                  step={0.1}
                  value={synParams.resonance}
                  onChange={(resonance) => onUpdateSynth(activeSynthLayer, { resonance })}
                />
                <TouchSliderRow
                  label="Filter Env Amt"
                  valueText={`${Math.round(synParams.envAmount * 100)}%`}
                  min={0}
                  max={1}
                  value={synParams.envAmount}
                  onChange={(envAmount) => onUpdateSynth(activeSynthLayer, { envAmount })}
                />
                <TouchSliderRow
                  label="Detune / Glide"
                  valueText={`${Math.round(synParams.detune)} ct`}
                  min={0}
                  max={50}
                  step={1}
                  value={synParams.detune}
                  onChange={(detune) => onUpdateSynth(activeSynthLayer, { detune })}
                />
                <TouchSliderRow
                  label="Portamento (Glide)"
                  valueText={`${Math.round((synParams.glide ?? 0) * 100)}%`}
                  min={0}
                  max={1}
                  value={synParams.glide ?? 0}
                  onChange={(glide) => onUpdateSynth(activeSynthLayer, { glide })}
                />
                <TouchSliderRow
                  label="Velocity Sens"
                  valueText={`${synParams.ampVelSens ?? 2}/3`}
                  min={0}
                  max={3}
                  step={1}
                  value={synParams.ampVelSens ?? 2}
                  onChange={(ampVelSens) => onUpdateSynth(activeSynthLayer, { ampVelSens })}
                />
              </div>
            </section>

            {/* Amp ADSR & LFO */}
            <section className={cardCls}>
              <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">Envelope AMP (ADSR)</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <TouchSliderRow
                  label="Attack"
                  valueText={`${(synParams.attack * 1000).toFixed(0)} ms`}
                  min={0.002}
                  max={2}
                  step={0.005}
                  value={synParams.attack}
                  onChange={(attack) => onUpdateSynth(activeSynthLayer, { attack })}
                />
                <TouchSliderRow
                  label="Decay"
                  valueText={`${synParams.decay.toFixed(2)} s`}
                  min={0.05}
                  max={3}
                  step={0.01}
                  value={synParams.decay}
                  onChange={(decay) => onUpdateSynth(activeSynthLayer, { decay })}
                />
                <TouchSliderRow
                  label="Sustain"
                  valueText={`${Math.round(synParams.sustain * 100)}%`}
                  min={0}
                  max={1}
                  value={synParams.sustain}
                  onChange={(sustain) => onUpdateSynth(activeSynthLayer, { sustain })}
                />
                <TouchSliderRow
                  label="Release"
                  valueText={`${synParams.release.toFixed(2)} s`}
                  min={0.03}
                  max={4}
                  step={0.01}
                  value={synParams.release}
                  onChange={(release) => onUpdateSynth(activeSynthLayer, { release })}
                />
              </div>

              <div className="border-t border-white/10 pt-3 space-y-2">
                <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">LFO</div>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    aria-label="LFO Waveform"
                    value={synParams.lfoWaveform ?? 'Triangle'}
                    onChange={(e) =>
                      onUpdateSynth(activeSynthLayer, {
                        lfoWaveform: e.target.value as SynthParams['lfoWaveform'],
                      })
                    }
                    className="h-10 px-3 rounded-lg bg-[#0F1218] border border-white/12 text-sm text-white"
                  >
                    {LFO_WAVES.map((w) => (
                      <option key={w} value={w}>
                        Wave: {w}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="LFO Destination"
                    value={synParams.lfoDest ?? 'Filter'}
                    onChange={(e) =>
                      onUpdateSynth(activeSynthLayer, {
                        lfoDest: e.target.value as SynthParams['lfoDest'],
                      })
                    }
                    className="h-10 px-3 rounded-lg bg-[#0F1218] border border-white/12 text-sm text-white"
                  >
                    {LFO_DESTS.map((d) => (
                      <option key={d} value={d}>
                        Dest: {d}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <TouchSliderRow
                    label="LFO Rate"
                    valueText={`${(synParams.lfoRate ?? 4.2).toFixed(1)} Hz`}
                    min={0.1}
                    max={12}
                    step={0.1}
                    value={synParams.lfoRate ?? 4.2}
                    onChange={(lfoRate) => onUpdateSynth(activeSynthLayer, { lfoRate })}
                  />
                  <TouchSliderRow
                    label="LFO Amount"
                    valueText={`${Math.round((synParams.lfoAmount ?? 0.35) * 100)}%`}
                    min={0}
                    max={1}
                    value={synParams.lfoAmount ?? 0.35}
                    onChange={(lfoAmount) => onUpdateSynth(activeSynthLayer, { lfoAmount })}
                  />
                </div>
              </div>
            </section>
          </div>
        )}

        {/* FX ENGINE */}
        {tab === 'fx' && (
          <div className="max-w-4xl mx-auto space-y-3">
            <section className={cardCls}>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <select
                  aria-label="Layer FX Focus"
                  value={fxFocusLayer}
                  onChange={(e) => onSelectFxFocusLayer(e.target.value as LayerId)}
                  className="h-11 px-3 rounded-lg bg-[#0F1218] border border-white/15 text-sm font-semibold text-white"
                >
                  {ALL_LAYER_IDS.map((id) => (
                    <option key={id} value={id}>
                      FX: {LAYER_META[id].label} {program.layers[id].enabled ? '●' : ''}
                    </option>
                  ))}
                </select>
                <div className="text-[11px] font-mono text-zinc-400">
                  Reverb é global para todas as 7 camadas
                </div>
              </div>
            </section>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {/* Reverb Global */}
              <section className={cardCls}>
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-white">Reverb (Global)</h3>
                  <button
                    type="button"
                    onClick={() => onUpdateFx(fxFocusLayer, 'reverb', { enabled: !fxRack.reverb.enabled })}
                    className={segBtn(fxRack.reverb.enabled)}
                  >
                    {fxRack.reverb.enabled ? 'ON' : 'OFF'}
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {REVERB_TYPES.map((rt) => (
                    <button
                      key={rt}
                      type="button"
                      onClick={() => onUpdateFx(fxFocusLayer, 'reverb', { type: rt })}
                      className={segBtn(fxRack.reverb.type === rt)}
                    >
                      {rt}
                    </button>
                  ))}
                </div>
                <TouchSliderRow
                  label="Mix"
                  valueText={`${Math.round(fxRack.reverb.mix * 100)}%`}
                  min={0}
                  max={1}
                  value={fxRack.reverb.mix}
                  onChange={(mix) => onUpdateFx(fxFocusLayer, 'reverb', { mix })}
                />
                <TouchSliderRow
                  label="Size"
                  valueText={`${Math.round(fxRack.reverb.size * 100)}%`}
                  min={0.2}
                  max={1}
                  value={fxRack.reverb.size}
                  onChange={(size) => onUpdateFx(fxFocusLayer, 'reverb', { size })}
                />
                <TouchSliderRow
                  label="Damp"
                  valueText={`${Math.round(fxRack.reverb.damp * 100)}%`}
                  min={0}
                  max={1}
                  value={fxRack.reverb.damp}
                  onChange={(damp) => onUpdateFx(fxFocusLayer, 'reverb', { damp })}
                />
              </section>

              {/* Delay */}
              <section className={cardCls}>
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-white">Delay</h3>
                  <button
                    type="button"
                    onClick={() => onUpdateFx(fxFocusLayer, 'delay', { enabled: !fxRack.delay.enabled })}
                    className={segBtn(fxRack.delay.enabled)}
                  >
                    {fxRack.delay.enabled ? 'ON' : 'OFF'}
                  </button>
                </div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => onUpdateFx(fxFocusLayer, 'delay', { pingPong: !fxRack.delay.pingPong })}
                    className={`flex-1 ${segBtn(fxRack.delay.pingPong)}`}
                  >
                    Ping-Pong
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTapTempo('delay')}
                    className="flex-1 min-h-[40px] rounded-lg bg-[#1C2230] border border-white/15 text-white text-xs font-bold cursor-pointer"
                  >
                    Tap Tempo
                  </button>
                </div>
                <TouchSliderRow
                  label="Mix"
                  valueText={`${Math.round(fxRack.delay.mix * 100)}%`}
                  min={0}
                  max={1}
                  value={fxRack.delay.mix}
                  onChange={(mix) => onUpdateFx(fxFocusLayer, 'delay', { mix, enabled: mix > 0.02 })}
                />
                <TouchSliderRow
                  label="Time"
                  valueText={`${Math.round(fxRack.delay.timeMs)} ms`}
                  min={40}
                  max={1200}
                  step={5}
                  value={fxRack.delay.timeMs}
                  onChange={(timeMs) => onUpdateFx(fxFocusLayer, 'delay', { timeMs, enabled: true })}
                />
                <TouchSliderRow
                  label="Feedback"
                  valueText={`${Math.round(fxRack.delay.feedback * 100)}%`}
                  min={0}
                  max={0.85}
                  value={fxRack.delay.feedback}
                  onChange={(feedback) => onUpdateFx(fxFocusLayer, 'delay', { feedback, enabled: true })}
                />
              </section>

              {/* Mod 1 */}
              <section className={cardCls}>
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-white">Mod 1</h3>
                  <button
                    type="button"
                    onClick={() => onUpdateFx(fxFocusLayer, 'mod1', { enabled: !fxRack.mod1.enabled })}
                    className={segBtn(fxRack.mod1.enabled)}
                  >
                    {fxRack.mod1.enabled ? 'ON' : 'OFF'}
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {MOD1_TYPES.map((mt) => (
                    <button
                      key={mt}
                      type="button"
                      onClick={() => onUpdateFx(fxFocusLayer, 'mod1', { type: mt, enabled: true })}
                      className={segBtn(fxRack.mod1.type === mt)}
                    >
                      {mt}
                    </button>
                  ))}
                </div>
                <TouchSliderRow
                  label="Rate"
                  valueText={`${fxRack.mod1.rate.toFixed(1)} Hz`}
                  min={0.1}
                  max={12}
                  step={0.1}
                  value={fxRack.mod1.rate}
                  onChange={(rate) => onUpdateFx(fxFocusLayer, 'mod1', { rate, enabled: true })}
                />
                <TouchSliderRow
                  label="Amount"
                  valueText={`${Math.round(fxRack.mod1.amount * 100)}%`}
                  min={0}
                  max={1}
                  value={fxRack.mod1.amount}
                  onChange={(amount) => onUpdateFx(fxFocusLayer, 'mod1', { amount, enabled: amount > 0.02 })}
                />
              </section>

              {/* Mod 2 */}
              <section className={cardCls}>
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-white">Mod 2</h3>
                  <button
                    type="button"
                    onClick={() => onUpdateFx(fxFocusLayer, 'mod2', { enabled: !fxRack.mod2.enabled })}
                    className={segBtn(fxRack.mod2.enabled)}
                  >
                    {fxRack.mod2.enabled ? 'ON' : 'OFF'}
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {MOD2_TYPES.map((mt) => (
                    <button
                      key={mt}
                      type="button"
                      onClick={() => onUpdateFx(fxFocusLayer, 'mod2', { type: mt, enabled: true })}
                      className={segBtn(fxRack.mod2.type === mt)}
                    >
                      {mt}
                    </button>
                  ))}
                </div>
                <TouchSliderRow
                  label="Rate"
                  valueText={`${fxRack.mod2.rate.toFixed(1)} Hz`}
                  min={0.1}
                  max={6}
                  step={0.1}
                  value={fxRack.mod2.rate}
                  onChange={(rate) => onUpdateFx(fxFocusLayer, 'mod2', { rate, enabled: true })}
                />
                <TouchSliderRow
                  label="Mix"
                  valueText={`${Math.round(fxRack.mod2.mix * 100)}%`}
                  min={0}
                  max={1}
                  value={fxRack.mod2.mix}
                  onChange={(mix) => onUpdateFx(fxFocusLayer, 'mod2', { mix, depth: mix, enabled: mix > 0.02 })}
                />
              </section>

              {/* Amp & EQ */}
              <section className={cardCls}>
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-white">Amp & EQ</h3>
                  <button
                    type="button"
                    onClick={() => onUpdateFx(fxFocusLayer, 'ampEq', { enabled: !fxRack.ampEq.enabled })}
                    className={segBtn(fxRack.ampEq.enabled)}
                  >
                    {fxRack.ampEq.enabled ? 'ON' : 'OFF'}
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {AMP_MODELS.map((am) => (
                    <button
                      key={am}
                      type="button"
                      onClick={() => onUpdateFx(fxFocusLayer, 'ampEq', { model: am, enabled: true })}
                      className={segBtn(fxRack.ampEq.model === am)}
                    >
                      {am}
                    </button>
                  ))}
                </div>
                <TouchSliderRow
                  label="Drive"
                  valueText={`${Math.round(fxRack.ampEq.drive * 100)}%`}
                  min={0}
                  max={1}
                  value={fxRack.ampEq.drive}
                  onChange={(drive) => onUpdateFx(fxFocusLayer, 'ampEq', { drive, enabled: true })}
                />
                <TouchSliderRow
                  label="Bass"
                  valueText={`${fxRack.ampEq.bass > 0 ? '+' : ''}${fxRack.ampEq.bass.toFixed(1)} dB`}
                  min={-12}
                  max={12}
                  step={0.5}
                  value={fxRack.ampEq.bass}
                  onChange={(bass) => onUpdateFx(fxFocusLayer, 'ampEq', { bass, enabled: true })}
                />
                <TouchSliderRow
                  label="Mid"
                  valueText={`${fxRack.ampEq.mid > 0 ? '+' : ''}${fxRack.ampEq.mid.toFixed(1)} dB`}
                  min={-12}
                  max={12}
                  step={0.5}
                  value={fxRack.ampEq.mid}
                  onChange={(mid) => onUpdateFx(fxFocusLayer, 'ampEq', { mid, enabled: true })}
                />
                <TouchSliderRow
                  label="Treble"
                  valueText={`${fxRack.ampEq.treble > 0 ? '+' : ''}${fxRack.ampEq.treble.toFixed(1)} dB`}
                  min={-12}
                  max={12}
                  step={0.5}
                  value={fxRack.ampEq.treble}
                  onChange={(treble) => onUpdateFx(fxFocusLayer, 'ampEq', { treble, enabled: true })}
                />
              </section>

              {/* Master Compressor */}
              <section className={cardCls}>
                <h3 className="text-xs font-bold uppercase tracking-wider text-white">Master Compressor</h3>
                <TouchSliderRow
                  label="Threshold"
                  valueText={`${program.masterCompThreshold} dB`}
                  min={-36}
                  max={0}
                  step={1}
                  value={program.masterCompThreshold}
                  onChange={(masterCompThreshold) => onUpdateMasterComp({ masterCompThreshold })}
                />
                <TouchSliderRow
                  label="Ratio"
                  valueText={`${program.masterCompRatio}:1`}
                  min={1}
                  max={12}
                  step={0.5}
                  value={program.masterCompRatio}
                  onChange={(masterCompRatio) => onUpdateMasterComp({ masterCompRatio })}
                />
              </section>
            </div>
          </div>
        )}

        {/* FULL PLAYABLE MULTI-TOUCH KEYBOARD TAB */}
        {tab === 'keys' && (
          <div className="h-full min-h-[380px] flex flex-col justify-between gap-2.5 max-w-6xl mx-auto">
            {/* Layer Quick-Toggle Strip */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {ALL_LAYER_IDS.map((id) => {
                const cfg = program.layers[id];
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onUpdateLayer(id, { enabled: !cfg.enabled })}
                    className={`min-h-[40px] px-3 rounded-lg text-[11px] font-mono font-bold border whitespace-nowrap shrink-0 cursor-pointer ${
                      cfg.enabled
                        ? 'bg-[#8F1922] border-[#C82934] text-white'
                        : 'bg-[#14171F] border-white/10 text-zinc-400'
                    }`}
                  >
                    {LAYER_META[id].short}
                  </button>
                );
              })}
            </div>

            {/* Pitch, Mod, Sustain, Octave, Span Controls */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
              <div className="md:col-span-5 grid grid-cols-2 gap-2">
                <div className={cardCls}>
                  <div className="flex justify-between text-[11px] text-zinc-400">
                    <span>Pitch</span>
                    <span className="font-mono text-white tabular-nums">{Math.round(pitchBend * 100)}%</span>
                  </div>
                  <div
                    className="relative h-10 rounded-lg bg-[#0B0E14] border border-white/12 flex items-center"
                    style={{ touchAction: 'none' }}
                    onPointerDown={(e) => {
                      try {
                        e.currentTarget.setPointerCapture(e.pointerId);
                      } catch {
                        // Ignore
                      }
                      const rect = e.currentTarget.getBoundingClientRect();
                      const v = clamp(((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1, -1, 1);
                      setPitchBend(v);
                      audioEngine.setPitchBend(v);
                    }}
                    onPointerMove={(e) => {
                      if (e.buttons === 0 && e.pointerType === 'mouse') return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      const v = clamp(((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1, -1, 1);
                      setPitchBend(v);
                      audioEngine.setPitchBend(v);
                    }}
                    onPointerUp={() => {
                      setPitchBend(0);
                      audioEngine.setPitchBend(0);
                    }}
                    onPointerCancel={() => {
                      setPitchBend(0);
                      audioEngine.setPitchBend(0);
                    }}
                  >
                    <div className="absolute left-1/2 top-1 bottom-1 w-px bg-white/25" />
                    <div
                      style={{ left: `calc(${(pitchBend + 1) * 50}% - 10px)` }}
                      className="absolute w-5 h-7 rounded bg-[#D92632] border border-white/50 pointer-events-none"
                    />
                  </div>
                </div>

                <div className={cardCls}>
                  <div className="flex justify-between text-[11px] text-zinc-400">
                    <span>Mod</span>
                    <span className="font-mono text-white tabular-nums">{Math.round(modWheel * 100)}%</span>
                  </div>
                  <div
                    className="relative h-10 rounded-lg bg-[#0B0E14] border border-white/12 flex items-center"
                    style={{ touchAction: 'none' }}
                    onPointerDown={(e) => {
                      try {
                        e.currentTarget.setPointerCapture(e.pointerId);
                      } catch {
                        // Ignore
                      }
                      const rect = e.currentTarget.getBoundingClientRect();
                      const v = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
                      setModWheel(v);
                      audioEngine.setModWheel(v);
                    }}
                    onPointerMove={(e) => {
                      if (e.buttons === 0 && e.pointerType === 'mouse') return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      const v = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
                      setModWheel(v);
                      audioEngine.setModWheel(v);
                    }}
                  >
                    <div
                      style={{ width: `${modWheel * 100}%` }}
                      className="h-full rounded-l-lg bg-[#79BDF2]/35 pointer-events-none"
                    />
                    <div
                      style={{ left: `calc(${modWheel * 100}% - 10px)` }}
                      className="absolute w-5 h-7 rounded bg-[#79BDF2] border border-white/50 pointer-events-none"
                    />
                  </div>
                </div>
              </div>

              <div className="md:col-span-7 flex flex-wrap items-center gap-2 justify-between bg-[#14171F] border border-white/10 rounded-xl p-2.5">
                <button
                  type="button"
                  onClick={() => onToggleSustain(!sustainDown)}
                  className={`min-h-[44px] px-4 rounded-lg text-xs font-bold border cursor-pointer ${
                    sustainDown
                      ? 'bg-[#8F1922] border-[#C82934] text-white'
                      : 'bg-[#1B202B] border-white/15 text-zinc-200'
                  }`}
                >
                  Sustain: {sustainDown ? 'ON' : 'OFF'}
                </button>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setKeyStartMidi((m) => clamp(m - 12, 24, 72))}
                    className="w-11 h-11 rounded-lg bg-[#1B202B] border border-white/15 text-white font-bold cursor-pointer"
                    aria-label="Oitava abaixo"
                  >
                    −
                  </button>
                  <span className="w-12 text-center font-mono text-xs font-bold text-white tabular-nums">
                    {midiToNoteName(keyStartMidi)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setKeyStartMidi((m) => clamp(m + 12, 24, 72))}
                    className="w-11 h-11 rounded-lg bg-[#1B202B] border border-white/15 text-white font-bold cursor-pointer"
                    aria-label="Oitava acima"
                  >
                    +
                  </button>
                </div>

                <div className="flex items-center gap-1">
                  {[1, 2, 3].map((oct) => (
                    <button
                      key={oct}
                      type="button"
                      onClick={() => setKeyOctaves(oct)}
                      className={`min-h-[44px] px-2.5 rounded-lg text-xs font-mono font-bold border cursor-pointer ${
                        keyOctaves === oct
                          ? 'bg-[#8F1922] border-[#C82934] text-white'
                          : 'bg-[#1B202B] border-white/12 text-zinc-300'
                      }`}
                    >
                      {oct}O
                    </button>
                  ))}
                </div>

                <div className="w-full sm:w-36 flex items-center gap-2">
                  <span className="text-[10px] font-mono text-zinc-400">VEL</span>
                  <input
                    type="range"
                    className="touch-slider"
                    min={24}
                    max={127}
                    step={1}
                    value={touchVelocity}
                    onChange={(e) => setTouchVelocity(Number(e.target.value))}
                  />
                  <span className="text-[11px] font-mono text-white w-7 text-right tabular-nums">
                    {touchVelocity}
                  </span>
                </div>
              </div>
            </div>

            {/* Playable Multi-Touch Keybed */}
            <div className="flex-1 flex flex-col justify-end pb-1">
              <TouchKeybed
                startMidi={keyStartMidi}
                octaves={keyOctaves}
                activeNotes={activeNotes}
                velocity={touchVelocity}
                heightClass="h-[220px] sm:h-[260px] md:h-[300px]"
                onNoteOn={onNoteOn}
                onNoteOff={onNoteOff}
              />
            </div>
          </div>
        )}
      </main>

      {/* Tablet Docked Quick-Play Mini-Keyboard Toggle */}
      {tab !== 'keys' && (
        <div className="hidden md:block shrink-0 border-t border-white/10 bg-[#0F1218] px-3 py-1.5">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowTabletKeys((v) => !v)}
              className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200 hover:text-white cursor-pointer"
            >
              {showTabletKeys ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
              Teclado Rápido ({midiToNoteName(keyStartMidi)} · 2 Oitavas)
            </button>
            {showTabletKeys && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onToggleSustain(!sustainDown)}
                  className={`px-2.5 py-1 rounded text-[11px] font-mono border cursor-pointer ${
                    sustainDown ? 'bg-[#8F1922] border-[#C82934] text-white' : 'bg-[#1A1F2B] border-white/12 text-zinc-300'
                  }`}
                >
                  SUS {sustainDown ? 'ON' : 'OFF'}
                </button>
                <button
                  type="button"
                  onClick={() => setKeyStartMidi((m) => clamp(m - 12, 24, 72))}
                  className="px-2.5 py-1 rounded bg-[#1A1F2B] border border-white/12 text-xs text-white cursor-pointer"
                >
                  −Oct
                </button>
                <button
                  type="button"
                  onClick={() => setKeyStartMidi((m) => clamp(m + 12, 24, 72))}
                  className="px-2.5 py-1 rounded bg-[#1A1F2B] border border-white/12 text-xs text-white cursor-pointer"
                >
                  +Oct
                </button>
              </div>
            )}
          </div>
          {showTabletKeys && (
            <div className="pt-2">
              <TouchKeybed
                startMidi={keyStartMidi}
                octaves={2}
                activeNotes={activeNotes}
                velocity={touchVelocity}
                heightClass="h-28"
                onNoteOn={onNoteOn}
                onNoteOff={onNoteOff}
              />
            </div>
          )}
        </div>
      )}

      {/* Fixed Bottom Thumb Navigation Bar */}
      <nav
        aria-label="Seções do Sintetizador"
        className="shrink-0 pb-safe bg-[#0D0F13]/95 border-t border-white/10 grid grid-cols-6"
      >
        {(
          [
            { id: 'prog', label: 'Prog', icon: LayoutGrid },
            { id: 'organ', label: 'Organ', icon: Sliders },
            { id: 'piano', label: 'Piano', icon: Piano },
            { id: 'synth', label: 'Synth', icon: Waves },
            { id: 'fx', label: 'FX', icon: Sparkles },
            { id: 'keys', label: 'Teclas', icon: Music },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`min-h-[54px] flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                active ? 'text-[#FF6B74] bg-[#1B1215]' : 'text-zinc-400 active:bg-white/5'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span className="text-[10px] font-sans font-semibold tracking-tight leading-none">
                {item.label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
};

export const MobileStageView = React.memo(MobileStageViewInner);
