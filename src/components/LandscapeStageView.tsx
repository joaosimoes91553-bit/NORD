import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FolderOpen,
  Monitor,
  OctagonX,
  Piano,
  RotateCcw,
  Save,
  Search,
  Sliders,
  Sparkles,
  Star,
  Volume2,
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

type FocusBay = 'all' | 'organ' | 'piano' | 'prog' | 'synth' | 'fx';

interface LandscapeStageViewProps {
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
const DRAWBAR_COLOR: Array<'brown' | 'white' | 'black'> = [
  'brown',
  'brown',
  'white',
  'white',
  'black',
  'white',
  'black',
  'black',
  'white',
];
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
const IS_BLACK = [false, true, false, true, false, false, true, false, true, false, true, false];

const ORGAN_PRESETS: Array<{ name: string; patch: Partial<OrganParams> }> = [
  { name: 'Gospel', patch: { model: 'B3', drawbars: [8, 8, 8, 0, 0, 0, 0, 0, 8], percussion: '3rd', percFast: true, rotarySpeed: 'Fast', rotaryEnabled: true, vibratoOn: true, vibratoMode: 'C3' } },
  { name: 'Jazz', patch: { model: 'B3', drawbars: [8, 8, 8, 0, 0, 0, 0, 0, 0], percussion: '3rd', percFast: true, percSoft: true, rotarySpeed: 'Slow', rotaryEnabled: true, vibratoOn: false } },
  { name: 'Warm', patch: { model: 'B3', drawbars: [8, 6, 8, 4, 2, 0, 0, 0, 0], percussion: '2nd', percFast: false, rotarySpeed: 'Slow', rotaryEnabled: true, vibratoOn: true, vibratoMode: 'C2' } },
  { name: 'Vox', patch: { model: 'Vox', drawbars: [0, 8, 8, 8, 4, 6, 4, 2, 4], percussion: 'Off', rotaryEnabled: false, vibratoOn: true, vibratoMode: 'V2' } },
  { name: 'Pipe', patch: { model: 'Pipe 1', drawbars: [8, 4, 8, 8, 6, 8, 4, 6, 8], percussion: 'Off', rotaryEnabled: false, vibratoOn: false } },
];

const SHORT_LAYER_LABEL: Record<LayerId, string> = {
  organA: 'ORG A',
  organB: 'ORG B',
  pianoA: 'PNO A',
  pianoB: 'PNO B',
  synthA: 'SYN A',
  synthB: 'SYN B',
  synthC: 'SYN C',
};

const cutoffToNorm = (hz: number) => Math.log(Math.max(80, Math.min(16000, hz)) / 80) / Math.log(16000 / 80);
const normToCutoff = (n: number) => Math.round(80 * Math.pow(16000 / 80, Math.max(0, Math.min(1, n))));

const SELECT_CLS =
  'h-7 px-1.5 bg-[#0C0F15] border border-[#2D3444] rounded text-[11px] font-mono text-zinc-100 focus:outline-none focus:border-[#C82934]';

/* ── LED Drawbar (Pointer Drag, Zero Bitmap) ──────────────────────────────── */
interface DrawbarProps {
  label: string;
  value: number;
  tone: 'brown' | 'white' | 'black';
  onChange: (val: number) => void;
}

const TouchLedDrawbar = React.memo<DrawbarProps>(({ label, value, tone, onChange }) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const updateFromClientY = useCallback(
    (clientY: number) => {
      const el = trackRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      const next = Math.round(ratio * 8);
      if (next !== value) onChange(next);
    },
    [onChange, value]
  );

  const barBg =
    tone === 'white'
      ? 'bg-zinc-100 border-zinc-400 text-zinc-900'
      : tone === 'brown'
        ? 'bg-[#6F3A22] border-[#9C5B3C] text-zinc-100'
        : 'bg-[#232730] border-[#454D5E] text-zinc-100';

  return (
    <div className="flex flex-col items-center gap-0.5 select-none min-w-0 flex-1">
      <span className="text-[9px] font-mono font-bold text-[#F3D399] leading-none tabular-nums">
        {value}
      </span>
      <div
        ref={trackRef}
        onPointerDown={(e) => {
          draggingRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          updateFromClientY(e.clientY);
        }}
        onPointerMove={(e) => {
          if (!draggingRef.current) return;
          updateFromClientY(e.clientY);
        }}
        onPointerUp={() => {
          draggingRef.current = false;
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
        }}
        style={{ touchAction: 'none' }}
        className="relative w-full max-w-[30px] h-[112px] sm:h-[132px] bg-[#080A0F] border border-[#2C3342] rounded-sm flex flex-col justify-between py-1 px-[2px] cursor-ns-resize"
      >
        {[0, 1, 2, 3, 4, 5, 6, 7].map((idx) => {
          const lit = idx < value;
          return (
            <div
              key={idx}
              className={`h-[9px] rounded-[1px] transition-colors ${
                lit
                  ? 'bg-[#E53935] shadow-[0_0_5px_rgba(229,57,53,0.7)]'
                  : 'bg-[#1A1F29]'
              }`}
            />
          );
        })}
        <div
          style={{ top: `calc(${(value / 8) * 100}% - 9px)` }}
          className={`pointer-events-none absolute left-0 right-0 h-[18px] rounded-[2px] border shadow-md flex items-center justify-center ${barBg}`}
        >
          <span className="w-3/5 h-[2px] bg-current opacity-40 rounded" />
        </div>
      </div>
      <span className="text-[8px] font-mono text-zinc-400 leading-none truncate">{label}</span>
    </div>
  );
});
TouchLedDrawbar.displayName = 'TouchLedDrawbar';

/* ── Compact Touch Parameter Slider ───────────────────────────────────────── */
interface SliderRowProps {
  label: string;
  valueLabel: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  accent?: 'red' | 'cyan' | 'amber' | 'emerald' | 'violet';
  onChange: (val: number) => void;
}

const SliderRow = React.memo<SliderRowProps>(
  ({ label, valueLabel, min, max, step = 0.01, value, accent = 'cyan', onChange }) => {
    const accentCls =
      accent === 'red'
        ? 'ls-slider-red'
        : accent === 'amber'
          ? 'ls-slider-amber'
          : accent === 'emerald'
            ? 'ls-slider-emerald'
            : accent === 'violet'
              ? 'ls-slider-violet'
              : 'ls-slider-cyan';
    return (
      <div className="min-w-0">
        <div className="flex items-center justify-between gap-1 text-[9px] font-mono uppercase tracking-wide">
          <span className="text-zinc-400 truncate">{label}</span>
          <span className="text-zinc-100 tabular-nums shrink-0">{valueLabel}</span>
        </div>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className={`ls-slider ${accentCls}`}
        />
      </div>
    );
  }
);
SliderRow.displayName = 'SliderRow';

/* ── Multi-Touch Landscape Piano Keybed + Pitch/Mod Strips ────────────────── */
interface KeybedProps {
  activeNotes: Set<number>;
  sustainDown: boolean;
  audioEngine: StageAudioEngine;
  onNoteOn: (midi: number, velocity?: number) => void;
  onNoteOff: (midi: number) => void;
  onToggleSustain: (down: boolean) => void;
}

const LandscapeKeybed = React.memo<KeybedProps>(
  ({ activeNotes, sustainDown, audioEngine, onNoteOn, onNoteOff, onToggleSustain }) => {
    const [baseOctave, setBaseOctave] = useState(3);
    const [octaves, setOctaves] = useState<1 | 2 | 3>(2);
    const [velocity, setVelocity] = useState(0.85);
    const [pitchVal, setPitchVal] = useState(0); // -1..1
    const [modVal, setModVal] = useState(0); // 0..1

    const pointerNoteMapRef = useRef<Map<number, number>>(new Map());
    const pitchRef = useRef<HTMLDivElement | null>(null);
    const modRef = useRef<HTMLDivElement | null>(null);

    const startMidi = (baseOctave + 1) * 12;
    const endMidi = startMidi + octaves * 12;

    const { whites, blacks } = useMemo(() => {
      const ws: number[] = [];
      const bs: Array<{ midi: number; leftPct: number; widthPct: number }> = [];
      for (let m = startMidi; m <= endMidi; m++) {
        if (!IS_BLACK[m % 12]) ws.push(m);
      }
      const whiteCount = ws.length;
      let wIdx = 0;
      for (let m = startMidi; m <= endMidi; m++) {
        if (!IS_BLACK[m % 12]) {
          wIdx++;
        } else {
          bs.push({
            midi: m,
            leftPct: ((wIdx - 0.34) / whiteCount) * 100,
            widthPct: (0.68 / whiteCount) * 100,
          });
        }
      }
      return { whites: ws, blacks: bs };
    }, [startMidi, endMidi]);

    const releasePointer = useCallback(
      (pointerId: number) => {
        const prev = pointerNoteMapRef.current.get(pointerId);
        if (prev !== undefined) {
          pointerNoteMapRef.current.delete(pointerId);
          onNoteOff(prev);
        }
      },
      [onNoteOff]
    );

    const hitTestNote = useCallback((clientX: number, clientY: number): number | null => {
      const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
      const raw = el?.getAttribute('data-midi');
      if (!raw) return null;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? parsed : null;
    }, []);

    const handleKeyPointerDown = useCallback(
      (midi: number, e: React.PointerEvent) => {
        e.preventDefault();
        e.stopPropagation();
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        pointerNoteMapRef.current.set(e.pointerId, midi);
        onNoteOn(midi, Math.round(velocity * 127));
      },
      [onNoteOn, velocity]
    );

    const handleKeyPointerMove = useCallback(
      (e: React.PointerEvent) => {
        if (!pointerNoteMapRef.current.has(e.pointerId)) return;
        const nextMidi = hitTestNote(e.clientX, e.clientY);
        const prevMidi = pointerNoteMapRef.current.get(e.pointerId);
        if (nextMidi !== null && nextMidi !== prevMidi) {
          if (prevMidi !== undefined) onNoteOff(prevMidi);
          pointerNoteMapRef.current.set(e.pointerId, nextMidi);
          onNoteOn(nextMidi, Math.round(velocity * 127));
        }
      },
      [hitTestNote, onNoteOff, onNoteOn, velocity]
    );

    const handlePitchMove = useCallback(
      (clientY: number) => {
        const el = pitchRef.current;
        if (!el) return;
        const r = el.getBoundingClientRect();
        const v = Math.max(-1, Math.min(1, 1 - ((clientY - r.top) / r.height) * 2));
        setPitchVal(v);
        audioEngine.setPitchBend(v);
      },
      [audioEngine]
    );

    const handleModMove = useCallback(
      (clientY: number) => {
        const el = modRef.current;
        if (!el) return;
        const r = el.getBoundingClientRect();
        const v = Math.max(0, Math.min(1, 1 - (clientY - r.top) / r.height));
        setModVal(v);
        audioEngine.setModWheel(v);
      },
      [audioEngine]
    );

    return (
      <div className="shrink-0 bg-[#0A0C10] border-t-2 border-[#8F1922] px-1.5 py-1 flex items-stretch gap-1.5 ls-safe-x ls-safe-b select-none">
        {/* Left Pitch / Mod / Sustain Controls */}
        <div className="shrink-0 flex items-stretch gap-1">
          <div
            ref={pitchRef}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              handlePitchMove(e.clientY);
            }}
            onPointerMove={(e) => {
              if (e.buttons === 1 || e.pointerType === 'touch') {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  handlePitchMove(e.clientY);
                }
              }
            }}
            onPointerUp={() => {
              setPitchVal(0);
              audioEngine.setPitchBend(0);
            }}
            onPointerCancel={() => {
              setPitchVal(0);
              audioEngine.setPitchBend(0);
            }}
            style={{ touchAction: 'none' }}
            className="relative w-7 bg-[#14171F] border border-[#2C3342] rounded flex flex-col items-center justify-between py-0.5 cursor-ns-resize"
            title="Pitch Bend"
          >
            <span className="text-[7px] font-mono text-zinc-400">PB</span>
            <div className="w-full h-[1px] bg-zinc-600/60" />
            <div
              style={{ top: `${50 - pitchVal * 38}%` }}
              className="pointer-events-none absolute left-0.5 right-0.5 h-2.5 -translate-y-1/2 rounded-sm bg-[#D92632] border border-white/30"
            />
            <span className="text-[7px] font-mono text-zinc-500">0</span>
          </div>

          <div
            ref={modRef}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              handleModMove(e.clientY);
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                handleModMove(e.clientY);
              }
            }}
            style={{ touchAction: 'none' }}
            className="relative w-7 bg-[#14171F] border border-[#2C3342] rounded flex flex-col items-center justify-between py-0.5 cursor-ns-resize"
            title="Mod Wheel"
          >
            <span className="text-[7px] font-mono text-zinc-400">MW</span>
            <div
              style={{ bottom: `${4 + modVal * 72}%` }}
              className="pointer-events-none absolute left-0.5 right-0.5 h-2.5 rounded-sm bg-[#35E0E8] border border-white/40"
            />
            <span className="text-[7px] font-mono text-zinc-500">{Math.round(modVal * 99)}</span>
          </div>

          <div className="flex flex-col justify-between gap-1 w-[76px]">
            <button
              type="button"
              onClick={() => onToggleSustain(!sustainDown)}
              className={`flex-1 min-h-[26px] rounded border text-[9px] font-mono font-bold uppercase ${
                sustainDown
                  ? 'bg-[#C82934] border-[#FF7078] text-white'
                  : 'bg-[#171B24] border-[#2E3546] text-zinc-300'
              }`}
            >
              SUST {sustainDown ? 'ON' : ''}
            </button>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => setBaseOctave((o) => Math.max(1, o - 1))}
                className="flex-1 h-6 rounded border border-[#2E3546] bg-[#171B24] text-zinc-200 text-[10px] font-mono font-bold"
              >
                -
              </button>
              <span className="px-0.5 text-[9px] font-mono text-zinc-300">C{baseOctave}</span>
              <button
                type="button"
                onClick={() => setBaseOctave((o) => Math.min(6, o + 1))}
                className="flex-1 h-6 rounded border border-[#2E3546] bg-[#171B24] text-zinc-200 text-[10px] font-mono font-bold"
              >
                +
              </button>
            </div>
            <div className="flex items-center gap-0.5">
              {([1, 2, 3] as const).map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setOctaves(n)}
                  className={`flex-1 h-5 rounded border text-[8px] font-mono font-bold ${
                    octaves === n
                      ? 'bg-[#8F1922] border-[#C82934] text-white'
                      : 'bg-[#14171F] border-[#2B3240] text-zinc-400'
                  }`}
                >
                  {n}O
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1 px-0.5" title="Velocidade">
              <span className="text-[7px] font-mono text-zinc-500">V</span>
              <input
                type="range"
                min={0.2}
                max={1}
                step={0.05}
                value={velocity}
                onChange={(e) => setVelocity(Number(e.target.value))}
                className="w-full h-3 accent-[#C82934]"
              />
            </div>
          </div>
        </div>

        {/* Playable Multi-Touch Keys */}
        <div
          className="relative flex-1 min-w-0 h-[92px] sm:h-[112px] rounded-sm overflow-hidden bg-[#050608]"
          style={{ touchAction: 'none' }}
          onPointerMove={handleKeyPointerMove}
          onPointerUp={(e) => releasePointer(e.pointerId)}
          onPointerCancel={(e) => releasePointer(e.pointerId)}
        >
          <div className="flex h-full w-full">
            {whites.map((midi) => {
              const pressed = activeNotes.has(midi);
              const isC = midi % 12 === 0;
              return (
                <div
                  key={midi}
                  data-midi={midi}
                  onPointerDown={(e) => handleKeyPointerDown(midi, e)}
                  className={`flex-1 h-full border-r border-[#8A919E] last:border-r-0 flex flex-col justify-end items-center pb-1 transition-colors ${
                    pressed
                      ? 'bg-[#FFD5D8] shadow-[inset_0_-6px_12px_rgba(200,41,52,0.45)]'
                      : 'bg-gradient-to-b from-[#EDEAE2] to-[#FFFFFF]'
                  }`}
                >
                  {isC && (
                    <span className="pointer-events-none text-[8px] font-mono font-bold text-[#7A1820]">
                      C{Math.floor(midi / 12) - 1}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {blacks.map(({ midi, leftPct, widthPct }) => {
            const pressed = activeNotes.has(midi);
            return (
              <div
                key={midi}
                data-midi={midi}
                onPointerDown={(e) => handleKeyPointerDown(midi, e)}
                style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                className={`absolute top-0 h-[60%] rounded-b-sm border border-[#05070A] shadow-md transition-colors ${
                  pressed
                    ? 'bg-[#C82934]'
                    : 'bg-gradient-to-b from-[#2A2E38] via-[#15181F] to-[#0B0D12]'
                }`}
              />
            );
          })}
        </div>
      </div>
    );
  }
);
LandscapeKeybed.displayName = 'LandscapeKeybed';

/* ── Main Horizontal Nord Stage 4 Mobile/Tablet Workstation ───────────────── */
const LandscapeStageViewInner: React.FC<LandscapeStageViewProps> = ({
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
  const [focusBay, setFocusBay] = useState<FocusBay>('all');
  const [showKeys, setShowKeys] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerHeight >= 520 : false
  );
  const [isPortrait, setIsPortrait] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerHeight > window.innerWidth : false
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyFavs, setOnlyFavs] = useState(false);

  const tapTimesRef = useRef<number[]>([]);
  const deckScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const checkOrientation = () => {
      setIsPortrait(window.innerHeight > window.innerWidth);
    };
    checkOrientation();
    window.addEventListener('resize', checkOrientation);
    return () => window.removeEventListener('resize', checkOrientation);
  }, []);

  const handleTapTempo = useCallback(() => {
    const now = performance.now();
    const list = tapTimesRef.current.filter((t) => now - t < 2500);
    list.push(now);
    tapTimesRef.current = list;
    if (list.length >= 2) {
      let sum = 0;
      for (let i = 1; i < list.length; i++) sum += list[i] - list[i - 1];
      const avgMs = sum / (list.length - 1);
      const bpm = Math.max(40, Math.min(240, Math.round(60000 / avgMs)));
      onChangeBpm(bpm);
    }
  }, [onChangeBpm]);

  const handleStepProgram = useCallback(
    (dir: -1 | 1) => {
      if (programs.length === 0) return;
      const idx = programs.findIndex((p) => p.id === selectedProgramId);
      const next = idx < 0 ? 0 : (idx + dir + programs.length) % programs.length;
      onSelectProgram(programs[next].id);
    },
    [programs, selectedProgramId, onSelectProgram]
  );

  const filteredPrograms = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return programs.filter((p) => {
      if (onlyFavs && !p.favorite) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q)
      );
    });
  }, [programs, searchQuery, onlyFavs]);

  const organCfg = program.layers[activeOrganLayer];
  const pianoCfg = program.layers[activePianoLayer];
  const synthCfg = program.layers[activeSynthLayer];
  const organ = organCfg.organ;
  const piano = pianoCfg.piano;
  const synth = synthCfg.synth;
  const fx = getLayerFx(program, fxFocusLayer);

  const drawbars = organ?.drawbars ?? [0, 8, 8, 6, 5, 6, 7, 7, 4];

  const handleDrawbarChange = useCallback(
    (idx: number, val: number) => {
      const next = [...drawbars] as OrganParams['drawbars'];
      next[idx] = val;
      onUpdateOrgan(activeOrganLayer, { drawbars: next });
    },
    [activeOrganLayer, drawbars, onUpdateOrgan]
  );

  const bayVisible = (id: Exclude<FocusBay, 'all'>) => focusBay === 'all' || focusBay === id;
  const bayWidthCls = (defaultW: string) =>
    focusBay === 'all' ? `${defaultW} shrink-0` : 'w-full flex-1 min-w-0';

  const moduleJumpBtn = (id: FocusBay, label: string, dotColor?: string) => {
    const active = focusBay === id;
    return (
      <button
        key={id}
        type="button"
        onClick={() => {
          setFocusBay(id);
          if (deckScrollRef.current && id === 'all') {
            deckScrollRef.current.scrollTo({ left: 0, behavior: 'smooth' });
          }
        }}
        className={`h-7 px-2 rounded border text-[9px] font-mono font-bold uppercase tracking-wider flex items-center gap-1 whitespace-nowrap cursor-pointer ${
          active
            ? 'bg-[#9E1922] border-[#FF6B74] text-white'
            : 'bg-[#151820] border-[#2B3140] text-zinc-300'
        }`}
      >
        {dotColor && <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />}
        {label}
      </button>
    );
  };

  return (
    <div className="ls-root h-[100dvh] w-screen flex flex-col bg-[#0A0C10] text-[#EEF2F6] overflow-hidden">
      {/* Compact Horizontal Top Bar */}
      <header className="shrink-0 bg-[#0D0F14] border-b border-[#9E1922]/70 px-1.5 py-1 flex items-center justify-between gap-1.5 ls-safe-x overflow-x-auto ls-scroll">
        {/* Left: Brand + Horizontal Module Focus Tabs */}
        <div className="flex items-center gap-1 shrink-0">
          <div className="px-2 py-1 rounded bg-[#9E1922] text-white font-sans font-extrabold text-[10px] tracking-tight leading-none whitespace-nowrap">
            nord <span className="font-semibold opacity-90">stage 4</span>
          </div>
          {moduleJumpBtn('all', 'TODOS')}
          {moduleJumpBtn('organ', 'ORG', 'bg-amber-400')}
          {moduleJumpBtn('piano', 'PNO', 'bg-teal-400')}
          {moduleJumpBtn('prog', 'PROG', 'bg-cyan-300')}
          {moduleJumpBtn('synth', 'SYN', 'bg-violet-400')}
          {moduleJumpBtn('fx', 'FX', 'bg-sky-400')}
        </div>

        {/* Right: Audio, Load, MIDI, Splits, NS4B, Keybed, Classic PC, Panic */}
        <div className="flex items-center gap-1 shrink-0">
          {!audioActive && (
            <button
              type="button"
              onClick={onToggleAudio}
              className="h-7 px-2 rounded bg-emerald-600 border border-emerald-400 text-white text-[9px] font-mono font-bold flex items-center gap-1 whitespace-nowrap animate-pulse"
            >
              <Volume2 className="w-3 h-3" /> SOM
            </button>
          )}
          <button
            type="button"
            onClick={() => onToggleModal('sonido')}
            className="h-7 px-2 rounded bg-[#151820] border border-[#2D3444] text-zinc-200 text-[9px] font-mono font-bold flex items-center gap-1 whitespace-nowrap"
          >
            <FolderOpen className="w-3 h-3 text-amber-400" /> LOAD
          </button>
          <button
            type="button"
            onClick={() => onToggleModal('debug')}
            className="h-7 px-2 rounded bg-[#151820] border border-[#2D3444] text-zinc-200 text-[9px] font-mono font-bold flex items-center gap-1 whitespace-nowrap"
          >
            <Sliders className="w-3 h-3 text-cyan-300" />
            {midiInputsCount > 0 ? `MIDI ${midiInputsCount}` : 'ÁUDIO'}
          </button>
          <button
            type="button"
            onClick={() => onToggleModal('rendimiento')}
            className="h-7 px-2 rounded bg-[#151820] border border-[#2D3444] text-zinc-200 text-[9px] font-mono font-bold whitespace-nowrap"
          >
            SPLITS
          </button>
          <button
            type="button"
            onClick={() => onToggleModal('ns4b')}
            className="h-7 px-2 rounded bg-[#151820] border border-[#2D3444] text-zinc-200 text-[9px] font-mono font-bold whitespace-nowrap"
          >
            NS4B
          </button>
          <button
            type="button"
            onClick={() => setShowKeys((v) => !v)}
            className={`h-7 px-2 rounded border text-[9px] font-mono font-bold flex items-center gap-1 whitespace-nowrap ${
              showKeys
                ? 'bg-[#8F1922] border-[#FF6B74] text-white'
                : 'bg-[#151820] border-[#2D3444] text-zinc-200'
            }`}
          >
            <Piano className="w-3 h-3" /> TECLAS
          </button>
          <button
            type="button"
            onClick={onSwitchToClassic}
            title="Abrir painel clássico completo"
            className="h-7 px-2 rounded bg-[#151820] border border-[#2D3444] text-zinc-300 text-[9px] font-mono font-bold flex items-center gap-1 whitespace-nowrap"
          >
            <Monitor className="w-3 h-3" /> PC
          </button>
          <button
            type="button"
            onClick={onPanic}
            className="h-7 px-2 rounded bg-[#3A1419] border border-[#A8232E] text-[#FF8A92] text-[9px] font-mono font-bold flex items-center gap-1 whitespace-nowrap"
            aria-label="Parar todas as notas"
          >
            <OctagonX className="w-3 h-3" />
          </button>
        </div>
      </header>

      {/* Non-blocking Portrait Orientation Hint */}
      {isPortrait && (
        <div className="shrink-0 bg-[#2C1618] border-b border-[#8F1922]/60 px-2 py-1 text-center text-[10px] font-mono text-[#FFD0D4]">
          Gire o aparelho na horizontal para visualizar o painel completo lado a lado.
        </div>
      )}

      {/* Main Signature Crimson Horizontal Instrument Chassis */}
      <div
        ref={deckScrollRef}
        className="flex-1 min-h-0 ls-chassis-bg p-1.5 flex items-stretch gap-1.5 overflow-x-auto overflow-y-hidden ls-scroll ls-safe-x"
      >
        {/* ═══ BAY 1: ORGAN ═══ */}
        {bayVisible('organ') && (
          <section
            className={`${bayWidthCls(
              'w-[340px]'
            )} min-h-0 bg-[#15181F]/95 border border-[#0B0D12] rounded-md shadow-inner flex flex-col overflow-hidden`}
          >
            <div className="shrink-0 bg-[#0D1016] border-b border-amber-500/40 px-2 py-1 flex items-center justify-between gap-1">
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-mono font-bold tracking-widest text-amber-400">
                  ORGAN
                </span>
                {(['organA', 'organB'] as const).map((oid) => (
                  <button
                    key={oid}
                    type="button"
                    onClick={() => onSelectOrganLayer(oid)}
                    className={`h-6 px-2 rounded text-[9px] font-mono font-bold border ${
                      activeOrganLayer === oid
                        ? 'bg-amber-500 border-amber-300 text-black'
                        : 'bg-[#191D26] border-[#2E3444] text-zinc-300'
                    }`}
                  >
                    {oid === 'organA' ? 'A' : 'B'}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => onUpdateLayer(activeOrganLayer, { enabled: !organCfg.enabled })}
                className={`h-6 px-2 rounded text-[9px] font-mono font-bold border ${
                  organCfg.enabled
                    ? 'bg-emerald-600 border-emerald-400 text-white'
                    : 'bg-[#1D212C] border-[#343B4D] text-zinc-400'
                }`}
              >
                {organCfg.enabled ? 'ON' : 'OFF'}
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto ls-scroll p-2 space-y-2">
              {/* Top Row: Vol + Oct + Zone */}
              <div className="grid grid-cols-[1fr_auto_auto] gap-1.5 items-end">
                <SliderRow
                  label="Vol"
                  valueLabel={`${Math.round(organCfg.level * 100)}%`}
                  min={0}
                  max={1}
                  value={organCfg.level}
                  accent="amber"
                  onChange={(v) => onUpdateLayer(activeOrganLayer, { level: v })}
                />
                <div className="flex flex-col gap-0.5">
                  <span className="text-[8px] font-mono text-zinc-400 uppercase">Oct</span>
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateLayer(activeOrganLayer, { octave: Math.max(-2, organCfg.octave - 1) })
                      }
                      className="h-7 w-6 rounded bg-[#0C0F15] border border-[#2D3444] text-xs font-mono"
                    >
                      -
                    </button>
                    <span className="w-5 text-center text-[10px] font-mono">{organCfg.octave}</span>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateLayer(activeOrganLayer, { octave: Math.min(2, organCfg.octave + 1) })
                      }
                      className="h-7 w-6 rounded bg-[#0C0F15] border border-[#2D3444] text-xs font-mono"
                    >
                      +
                    </button>
                  </div>
                </div>
                <div className="flex flex-col gap-0.5">
                  <span className="text-[8px] font-mono text-zinc-400 uppercase">Zone</span>
                  <select
                    value={organCfg.zone}
                    onChange={(e) =>
                      onUpdateLayer(activeOrganLayer, { zone: e.target.value as LayerZone })
                    }
                    className={`${SELECT_CLS} w-[72px]`}
                  >
                    {ZONES.map((z) => (
                      <option key={z} value={z}>
                        {z}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* 9 Vertical Touch LED Drawbars */}
              <div className="bg-[#0D1016] border border-[#29303E] rounded p-1.5 flex items-stretch gap-1">
                {DRAWBAR_LABELS.map((lbl, idx) => (
                  <TouchLedDrawbar
                    key={lbl}
                    label={lbl}
                    value={drawbars[idx] ?? 0}
                    tone={DRAWBAR_COLOR[idx]}
                    onChange={(v) => handleDrawbarChange(idx, v)}
                  />
                ))}
              </div>

              {/* Quick Organ Presets */}
              <div className="flex flex-wrap gap-1">
                {ORGAN_PRESETS.map((pr) => (
                  <button
                    key={pr.name}
                    type="button"
                    onClick={() => onUpdateOrgan(activeOrganLayer, pr.patch)}
                    className="h-6 px-2 rounded bg-[#1B202B] border border-[#323A4D] text-[9px] font-mono font-semibold text-amber-200 active:bg-amber-500 active:text-black"
                  >
                    {pr.name}
                  </button>
                ))}
              </div>

              {/* Model / Percussion / Vibrato / Rotary */}
              <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono">
                <select
                  value={organ?.model ?? 'B3'}
                  onChange={(e) =>
                    onUpdateOrgan(activeOrganLayer, { model: e.target.value as OrganParams['model'] })
                  }
                  className={SELECT_CLS}
                >
                  {ORGAN_MODELS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>

                <select
                  value={organ?.percussion ?? 'Off'}
                  onChange={(e) =>
                    onUpdateOrgan(activeOrganLayer, {
                      percussion: e.target.value as OrganParams['percussion'],
                    })
                  }
                  className={SELECT_CLS}
                >
                  <option value="Off">Perc: Off</option>
                  <option value="2nd">Perc: 2nd</option>
                  <option value="3rd">Perc: 3rd</option>
                </select>

                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateOrgan(activeOrganLayer, { percFast: !organ?.percFast })
                    }
                    className={`flex-1 h-7 rounded border text-[9px] font-bold ${
                      organ?.percFast
                        ? 'bg-amber-500/90 border-amber-300 text-black'
                        : 'bg-[#12161E] border-[#2C3344] text-zinc-400'
                    }`}
                  >
                    FAST
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateOrgan(activeOrganLayer, { percSoft: !organ?.percSoft })
                    }
                    className={`flex-1 h-7 rounded border text-[9px] font-bold ${
                      organ?.percSoft
                        ? 'bg-amber-500/90 border-amber-300 text-black'
                        : 'bg-[#12161E] border-[#2C3344] text-zinc-400'
                    }`}
                  >
                    SOFT
                  </button>
                </div>

                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateOrgan(activeOrganLayer, { vibratoOn: !organ?.vibratoOn })
                    }
                    className={`px-2 h-7 rounded border text-[9px] font-bold ${
                      organ?.vibratoOn
                        ? 'bg-[#9E1922] border-[#FF6B74] text-white'
                        : 'bg-[#12161E] border-[#2C3344] text-zinc-400'
                    }`}
                  >
                    VIB
                  </button>
                  <select
                    value={organ?.vibratoMode ?? 'C3'}
                    onChange={(e) =>
                      onUpdateOrgan(activeOrganLayer, {
                        vibratoMode: e.target.value as OrganParams['vibratoMode'],
                      })
                    }
                    className={`${SELECT_CLS} flex-1 min-w-0`}
                  >
                    {VIB_MODES.map((vm) => (
                      <option key={vm} value={vm}>
                        {vm}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="col-span-2 flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateOrgan(activeOrganLayer, { rotaryEnabled: !(organ?.rotaryEnabled ?? true) })
                    }
                    className={`h-7 px-2 rounded border text-[9px] font-bold ${
                      organ?.rotaryEnabled !== false
                        ? 'bg-amber-600 border-amber-400 text-white'
                        : 'bg-[#12161E] border-[#2C3344] text-zinc-400'
                    }`}
                  >
                    ROTARY
                  </button>
                  {(['Stop', 'Slow', 'Fast'] as const).map((sp) => (
                    <button
                      key={sp}
                      type="button"
                      onClick={() =>
                        onUpdateOrgan(activeOrganLayer, {
                          rotarySpeed: sp,
                          rotaryEnabled: sp !== 'Stop',
                        })
                      }
                      className={`flex-1 h-7 rounded border text-[9px] font-bold uppercase ${
                        (organ?.rotarySpeed ?? 'Slow') === sp
                          ? 'bg-[#C82934] border-[#FF7B84] text-white'
                          : 'bg-[#12161E] border-[#2C3344] text-zinc-400'
                      }`}
                    >
                      {sp}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>
        )}

        {/* ═══ BAY 2: PIANO ═══ */}
        {bayVisible('piano') && (
          <section
            className={`${bayWidthCls(
              'w-[260px]'
            )} min-h-0 bg-[#15181F]/95 border border-[#0B0D12] rounded-md shadow-inner flex flex-col overflow-hidden`}
          >
            <div className="shrink-0 bg-[#0D1016] border-b border-teal-400/40 px-2 py-1 flex items-center justify-between gap-1">
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-mono font-bold tracking-widest text-teal-300">
                  PIANO
                </span>
                {(['pianoA', 'pianoB'] as const).map((pid) => (
                  <button
                    key={pid}
                    type="button"
                    onClick={() => onSelectPianoLayer(pid)}
                    className={`h-6 px-2 rounded text-[9px] font-mono font-bold border ${
                      activePianoLayer === pid
                        ? 'bg-teal-400 border-teal-200 text-black'
                        : 'bg-[#191D26] border-[#2E3444] text-zinc-300'
                    }`}
                  >
                    {pid === 'pianoA' ? 'A' : 'B'}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onToggleModal('sonido')}
                  className="h-6 px-1.5 rounded bg-[#1B212D] border border-[#323B4E] text-[9px] font-mono text-teal-200"
                >
                  SF2
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateLayer(activePianoLayer, { enabled: !pianoCfg.enabled })}
                  className={`h-6 px-2 rounded text-[9px] font-mono font-bold border ${
                    pianoCfg.enabled
                      ? 'bg-emerald-600 border-emerald-400 text-white'
                      : 'bg-[#1D212C] border-[#343B4D] text-zinc-400'
                  }`}
                >
                  {pianoCfg.enabled ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto ls-scroll p-2 space-y-2">
              {pianoCfg.customInstrument && (
                <div className="px-2 py-1 rounded bg-teal-950/60 border border-teal-500/40 text-[9px] font-mono text-teal-200 truncate">
                  {pianoCfg.customInstrument.presetName || pianoCfg.customInstrument.name}
                </div>
              )}

              <SliderRow
                label="Vol"
                valueLabel={`${Math.round(pianoCfg.level * 100)}%`}
                min={0}
                max={1}
                value={pianoCfg.level}
                accent="emerald"
                onChange={(v) => onUpdateLayer(activePianoLayer, { level: v })}
              />

              <div className="grid grid-cols-2 gap-1.5">
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateLayer(activePianoLayer, { octave: Math.max(-2, pianoCfg.octave - 1) })
                    }
                    className="h-7 flex-1 rounded bg-[#0C0F15] border border-[#2D3444] text-xs font-mono"
                  >
                    -
                  </button>
                  <span className="text-[9px] font-mono px-1 text-zinc-300">
                    O:{pianoCfg.octave}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateLayer(activePianoLayer, { octave: Math.min(2, pianoCfg.octave + 1) })
                    }
                    className="h-7 flex-1 rounded bg-[#0C0F15] border border-[#2D3444] text-xs font-mono"
                  >
                    +
                  </button>
                </div>
                <select
                  value={pianoCfg.zone}
                  onChange={(e) =>
                    onUpdateLayer(activePianoLayer, { zone: e.target.value as LayerZone })
                  }
                  className={SELECT_CLS}
                >
                  {ZONES.map((z) => (
                    <option key={z} value={z}>
                      {z}
                    </option>
                  ))}
                </select>
                <select
                  value={piano?.category ?? 'Grand'}
                  onChange={(e) =>
                    onUpdatePiano(activePianoLayer, { category: e.target.value as PianoCategory })
                  }
                  className={SELECT_CLS}
                >
                  {PIANO_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <select
                  value={piano?.model ?? 'Imperial Grand'}
                  onChange={(e) =>
                    onUpdatePiano(activePianoLayer, { model: e.target.value as PianoParams['model'] })
                  }
                  className={SELECT_CLS}
                >
                  {PIANO_MODELS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex gap-1">
                {(['Soft', 'Mid', 'Bright'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => onUpdatePiano(activePianoLayer, { timbre: t })}
                    className={`flex-1 h-7 rounded border text-[9px] font-mono font-bold ${
                      (piano?.timbre ?? 'Mid') === t
                        ? 'bg-teal-500 border-teal-200 text-black'
                        : 'bg-[#12161E] border-[#2C3344] text-zinc-400'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-x-2 gap-y-1">
                <SliderRow
                  label="Bright"
                  valueLabel={`${Math.round((piano?.brightness ?? 0.65) * 100)}%`}
                  min={0}
                  max={1}
                  value={piano?.brightness ?? 0.65}
                  accent="emerald"
                  onChange={(v) => onUpdatePiano(activePianoLayer, { brightness: v })}
                />
                <SliderRow
                  label="Decay"
                  valueLabel={`${(piano?.decay ?? 2.2).toFixed(1)}s`}
                  min={0.3}
                  max={4.5}
                  step={0.1}
                  value={piano?.decay ?? 2.2}
                  accent="emerald"
                  onChange={(v) => onUpdatePiano(activePianoLayer, { decay: v })}
                />
                <SliderRow
                  label="Str Res"
                  valueLabel={`${Math.round((piano?.stringResonance ?? 0.5) * 100)}%`}
                  min={0}
                  max={1}
                  value={piano?.stringResonance ?? 0.5}
                  accent="emerald"
                  onChange={(v) => onUpdatePiano(activePianoLayer, { stringResonance: v })}
                />
                <SliderRow
                  label="Rel Noise"
                  valueLabel={`${Math.round((piano?.releaseNoise ?? 0.3) * 100)}%`}
                  min={0}
                  max={1}
                  value={piano?.releaseNoise ?? 0.3}
                  accent="emerald"
                  onChange={(v) => onUpdatePiano(activePianoLayer, { releaseNoise: v })}
                />
              </div>

              <div className="grid grid-cols-3 gap-1 text-[9px] font-mono">
                <button
                  type="button"
                  onClick={() =>
                    onUpdatePiano(activePianoLayer, { softRelease: !piano?.softRelease })
                  }
                  className={`h-7 rounded border font-bold ${
                    piano?.softRelease
                      ? 'bg-[#9E1922] border-[#FF6B74] text-white'
                      : 'bg-[#12161E] border-[#2C3344] text-zinc-400'
                  }`}
                >
                  SOFT REL
                </button>
                <select
                  value={piano?.touch ?? 'Medium'}
                  onChange={(e) =>
                    onUpdatePiano(activePianoLayer, { touch: e.target.value as PianoParams['touch'] })
                  }
                  className={SELECT_CLS}
                >
                  <option value="Light">Light</option>
                  <option value="Medium">Med</option>
                  <option value="Heavy">Heavy</option>
                </select>
                <select
                  value={piano?.unison ?? 0}
                  onChange={(e) =>
                    onUpdatePiano(activePianoLayer, { unison: Number(e.target.value) })
                  }
                  className={SELECT_CLS}
                >
                  {[0, 1, 2, 3].map((u) => (
                    <option key={u} value={u}>
                      Uni {u}
                    </option>
                  ))}
                </select>
              </div>
              <SliderRow
                label="Dyn Comp"
                valueLabel={`${piano?.dynComp ?? 0}`}
                min={0}
                max={3}
                step={1}
                value={piano?.dynComp ?? 0}
                accent="emerald"
                onChange={(v) => onUpdatePiano(activePianoLayer, { dynComp: v })}
              />
            </div>
          </section>
        )}

        {/* ═══ BAY 3: PROGRAM OLED, MASTER & 7-LAYER MIXER ═══ */}
        {bayVisible('prog') && (
          <section
            className={`${bayWidthCls(
              'w-[300px]'
            )} min-h-0 bg-[#15181F]/95 border border-[#0B0D12] rounded-md shadow-inner flex flex-col overflow-hidden`}
          >
            <div className="shrink-0 bg-[#0D1016] border-b border-cyan-300/40 px-2 py-1 flex items-center justify-between gap-1">
              <span className="text-[10px] font-mono font-bold tracking-widest text-cyan-300">
                PROGRAM &amp; MASTER
              </span>
              <div className="flex items-center gap-1">
                {([1, 2] as const).map((sc) => (
                  <button
                    key={sc}
                    type="button"
                    onClick={() => onChangeScene(sc)}
                    className={`h-6 px-2 rounded text-[9px] font-mono font-bold border ${
                      program.scene === sc
                        ? 'bg-cyan-400 border-cyan-200 text-black'
                        : 'bg-[#191D26] border-[#2E3444] text-zinc-300'
                    }`}
                  >
                    S{sc === 1 ? 'I' : 'II'}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto ls-scroll p-2 space-y-2">
              {/* Recessed Hardware OLED Screen */}
              <div className="slate-oled rounded p-2 space-y-1.5">
                <div className="flex items-center justify-between gap-1">
                  <div className="min-w-0">
                    <div className="text-[9px] font-mono text-cyan-300/75 uppercase leading-none">
                      {program.id} · {program.category}
                    </div>
                    <div className="text-[14px] font-mono font-bold text-[#BFF6F2] truncate leading-tight mt-0.5">
                      {program.name}
                      {isDirty ? ' *' : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleStepProgram(-1)}
                      className="h-7 w-7 rounded bg-[#101722] border border-cyan-300/30 flex items-center justify-center text-cyan-200"
                      aria-label="Programa anterior"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleStepProgram(1)}
                      className="h-7 w-7 rounded bg-[#101722] border border-cyan-300/30 flex items-center justify-center text-cyan-200"
                      aria-label="Próximo programa"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Transpose + BPM + Tap */}
                <div className="flex items-center justify-between gap-1 pt-1 border-t border-cyan-300/15 text-[9px] font-mono">
                  <div className="flex items-center gap-1">
                    <span className="text-cyan-200/70">TR</span>
                    <button
                      type="button"
                      onClick={() => onChangeTranspose(Math.max(-12, transposeSemitones - 1))}
                      className="h-5 w-5 rounded bg-[#101722] border border-cyan-300/25"
                    >
                      -
                    </button>
                    <span className="w-6 text-center text-[#BFF6F2]">
                      {transposeSemitones > 0 ? `+${transposeSemitones}` : transposeSemitones}
                    </span>
                    <button
                      type="button"
                      onClick={() => onChangeTranspose(Math.min(12, transposeSemitones + 1))}
                      className="h-5 w-5 rounded bg-[#101722] border border-cyan-300/25"
                    >
                      +
                    </button>
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-[#BFF6F2]">{program.bpm} BPM</span>
                    <button
                      type="button"
                      onClick={handleTapTempo}
                      className="h-5 px-1.5 rounded bg-cyan-500/20 border border-cyan-300/40 text-cyan-200 font-bold"
                    >
                      TAP
                    </button>
                  </div>
                </div>
              </div>

              {/* Master Level + Quick Actions */}
              <SliderRow
                label="Master Level"
                valueLabel={`${Math.round(program.masterLevel * 100)}%`}
                min={0}
                max={1}
                value={program.masterLevel}
                accent="red"
                onChange={onChangeMasterLevel}
              />

              <div className="grid grid-cols-4 gap-1">
                <button
                  type="button"
                  onClick={onSaveCurrentToActiveSlot}
                  className="h-7 rounded bg-[#8F1922] border border-[#C82934] text-white text-[9px] font-mono font-bold flex items-center justify-center gap-0.5"
                >
                  <Save className="w-3 h-3" /> SAVE
                </button>
                <button
                  type="button"
                  onClick={onOpenSaveModal}
                  className="h-7 rounded bg-[#1B202C] border border-[#323A4D] text-zinc-200 text-[9px] font-mono font-bold"
                >
                  COMO
                </button>
                <button
                  type="button"
                  onClick={onUndoProgram}
                  className="h-7 rounded bg-[#1B202C] border border-[#323A4D] text-zinc-200 text-[9px] font-mono font-bold flex items-center justify-center gap-0.5"
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={onExportPatch}
                  className="h-7 rounded bg-[#1B202C] border border-[#323A4D] text-zinc-200 text-[9px] font-mono font-bold flex items-center justify-center gap-0.5"
                >
                  <Download className="w-3 h-3" />
                </button>
              </div>

              {/* 7-Layer Quick Mixer */}
              <div className="bg-[#0D1016] border border-[#29303E] rounded p-1.5 space-y-1">
                <div className="text-[8px] font-mono uppercase tracking-wider text-zinc-400">
                  Mixer 7 Camadas
                </div>
                {ALL_LAYER_IDS.map((lid) => {
                  const cfg = program.layers[lid];
                  return (
                    <div key={lid} className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onUpdateLayer(lid, { enabled: !cfg.enabled })}
                        className={`w-12 h-6 shrink-0 rounded border text-[8px] font-mono font-bold ${
                          cfg.enabled
                            ? 'bg-emerald-600/90 border-emerald-400 text-white'
                            : 'bg-[#171B24] border-[#2C3344] text-zinc-500'
                        }`}
                      >
                        {SHORT_LAYER_LABEL[lid]}
                      </button>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={cfg.level}
                        onChange={(e) => onUpdateLayer(lid, { level: Number(e.target.value) })}
                        className="ls-slider ls-slider-cyan flex-1 min-w-0 !h-5"
                      />
                      <span className="w-7 text-right text-[9px] font-mono text-zinc-300 tabular-nums">
                        {Math.round(cfg.level * 100)}
                      </span>
                    </div>
                  );
                })}
              </div>

              {/* Compact Searchable Program Bank */}
              <div className="bg-[#0D1016] border border-[#29303E] rounded p-1.5 space-y-1">
                <div className="flex items-center gap-1">
                  <div className="relative flex-1 min-w-0">
                    <Search className="w-3 h-3 text-zinc-500 absolute left-1.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Buscar programa..."
                      className="w-full h-6 pl-6 pr-1.5 rounded bg-[#141821] border border-[#2C3344] text-[10px] font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setOnlyFavs((v) => !v)}
                    className={`h-6 w-7 rounded border flex items-center justify-center ${
                      onlyFavs
                        ? 'bg-amber-500/20 border-amber-400 text-amber-300'
                        : 'bg-[#141821] border-[#2C3344] text-zinc-400'
                    }`}
                    aria-label="Filtrar favoritos"
                  >
                    <Star className={`w-3 h-3 ${onlyFavs ? 'fill-current' : ''}`} />
                  </button>
                </div>
                <div className="max-h-[120px] overflow-y-auto ls-scroll space-y-0.5">
                  {filteredPrograms.length === 0 ? (
                    <div className="text-[9px] font-mono text-zinc-500 py-2 text-center">
                      Nenhum programa encontrado.
                    </div>
                  ) : (
                    filteredPrograms.map((p) => {
                      const active = p.id === selectedProgramId;
                      return (
                        <div
                          key={p.id}
                          className={`flex items-center gap-1 rounded px-1.5 py-1 border ${
                            active
                              ? 'bg-[#8F1922]/55 border-[#FF6B74]/70 text-white'
                              : 'bg-[#141821] border-transparent text-zinc-300'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => onSelectProgram(p.id)}
                            className="flex-1 min-w-0 text-left text-[10px] font-mono truncate"
                          >
                            {p.name}
                          </button>
                          <button
                            type="button"
                            onClick={() => onToggleFavorite(p.id)}
                            className="p-0.5 text-amber-300/80"
                            aria-label="Favoritar"
                          >
                            <Star
                              className={`w-3 h-3 ${p.favorite ? 'fill-amber-400 text-amber-400' : 'opacity-40'}`}
                            />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </section>
        )}

        {/* ═══ BAY 4: SYNTH ═══ */}
        {bayVisible('synth') && (
          <section
            className={`${bayWidthCls(
              'w-[290px]'
            )} min-h-0 bg-[#15181F]/95 border border-[#0B0D12] rounded-md shadow-inner flex flex-col overflow-hidden`}
          >
            <div className="shrink-0 bg-[#0D1016] border-b border-violet-400/40 px-2 py-1 flex items-center justify-between gap-1">
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-mono font-bold tracking-widest text-violet-300">
                  SYNTH
                </span>
                {(['synthA', 'synthB', 'synthC'] as const).map((sid, idx) => (
                  <button
                    key={sid}
                    type="button"
                    onClick={() => onSelectSynthLayer(sid)}
                    className={`h-6 px-2 rounded text-[9px] font-mono font-bold border ${
                      activeSynthLayer === sid
                        ? 'bg-violet-400 border-violet-200 text-black'
                        : 'bg-[#191D26] border-[#2E3444] text-zinc-300'
                    }`}
                  >
                    {['A', 'B', 'C'][idx]}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onToggleModal('sonido')}
                  className="h-6 px-1.5 rounded bg-[#1B212D] border border-[#323B4E] text-[9px] font-mono text-violet-200"
                >
                  SF2
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateLayer(activeSynthLayer, { enabled: !synthCfg.enabled })}
                  className={`h-6 px-2 rounded text-[9px] font-mono font-bold border ${
                    synthCfg.enabled
                      ? 'bg-emerald-600 border-emerald-400 text-white'
                      : 'bg-[#1D212C] border-[#343B4D] text-zinc-400'
                  }`}
                >
                  {synthCfg.enabled ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto ls-scroll p-2 space-y-2">
              {synthCfg.customInstrument && (
                <div className="px-2 py-1 rounded bg-violet-950/60 border border-violet-500/40 text-[9px] font-mono text-violet-200 truncate">
                  {synthCfg.customInstrument.presetName || synthCfg.customInstrument.name}
                </div>
              )}

              <SliderRow
                label="Vol"
                valueLabel={`${Math.round(synthCfg.level * 100)}%`}
                min={0}
                max={1}
                value={synthCfg.level}
                accent="violet"
                onChange={(v) => onUpdateLayer(activeSynthLayer, { level: v })}
              />

              <div className="grid grid-cols-3 gap-1">
                <select
                  value={synth?.waveform ?? 'Saw'}
                  onChange={(e) =>
                    onUpdateSynth(activeSynthLayer, {
                      waveform: e.target.value as SynthParams['waveform'],
                    })
                  }
                  className={SELECT_CLS}
                >
                  {SYNTH_WAVES.map((w) => (
                    <option key={w} value={w}>
                      {w}
                    </option>
                  ))}
                </select>
                <select
                  value={synth?.voiceMode ?? 'Poly'}
                  onChange={(e) =>
                    onUpdateSynth(activeSynthLayer, {
                      voiceMode: e.target.value as SynthParams['voiceMode'],
                    })
                  }
                  className={SELECT_CLS}
                >
                  {VOICE_MODES.map((vm) => (
                    <option key={vm} value={vm}>
                      {vm}
                    </option>
                  ))}
                </select>
                <select
                  value={synth?.filterType ?? 'LP24'}
                  onChange={(e) =>
                    onUpdateSynth(activeSynthLayer, {
                      filterType: e.target.value as SynthParams['filterType'],
                    })
                  }
                  className={SELECT_CLS}
                >
                  {FILTER_TYPES.map((ft) => (
                    <option key={ft} value={ft}>
                      {ft}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateLayer(activeSynthLayer, { octave: Math.max(-2, synthCfg.octave - 1) })
                    }
                    className="h-7 flex-1 rounded bg-[#0C0F15] border border-[#2D3444] text-xs font-mono"
                  >
                    -
                  </button>
                  <span className="text-[9px] font-mono px-1 text-zinc-300">
                    O:{synthCfg.octave}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateLayer(activeSynthLayer, { octave: Math.min(2, synthCfg.octave + 1) })
                    }
                    className="h-7 flex-1 rounded bg-[#0C0F15] border border-[#2D3444] text-xs font-mono"
                  >
                    +
                  </button>
                </div>
                <select
                  value={synthCfg.zone}
                  onChange={(e) =>
                    onUpdateLayer(activeSynthLayer, { zone: e.target.value as LayerZone })
                  }
                  className={SELECT_CLS}
                >
                  {ZONES.map((z) => (
                    <option key={z} value={z}>
                      {z}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-x-2 gap-y-1">
                <SliderRow
                  label="Cutoff"
                  valueLabel={`${synth?.cutoff ?? 2400}Hz`}
                  min={0}
                  max={1}
                  value={cutoffToNorm(synth?.cutoff ?? 2400)}
                  accent="violet"
                  onChange={(v) => onUpdateSynth(activeSynthLayer, { cutoff: normToCutoff(v) })}
                />
                <SliderRow
                  label="Reso"
                  valueLabel={`${(synth?.resonance ?? 2).toFixed(1)}`}
                  min={0.5}
                  max={18}
                  step={0.1}
                  value={synth?.resonance ?? 2}
                  accent="violet"
                  onChange={(v) => onUpdateSynth(activeSynthLayer, { resonance: v })}
                />
                <SliderRow
                  label="Env Amt"
                  valueLabel={`${Math.round((synth?.envAmount ?? 0.35) * 100)}%`}
                  min={0}
                  max={1}
                  value={synth?.envAmount ?? 0.35}
                  accent="violet"
                  onChange={(v) => onUpdateSynth(activeSynthLayer, { envAmount: v })}
                />
                <SliderRow
                  label="Detune"
                  valueLabel={`${Math.round(synth?.detune ?? 8)}c`}
                  min={0}
                  max={50}
                  step={1}
                  value={synth?.detune ?? 8}
                  accent="violet"
                  onChange={(v) => onUpdateSynth(activeSynthLayer, { detune: v })}
                />
              </div>

              {/* ADSR */}
              <div className="bg-[#0D1016] border border-[#29303E] rounded p-1.5 grid grid-cols-2 gap-x-2 gap-y-0.5">
                <SliderRow
                  label="Atk"
                  valueLabel={`${(synth?.attack ?? 0.02).toFixed(2)}s`}
                  min={0.002}
                  max={2}
                  step={0.01}
                  value={synth?.attack ?? 0.02}
                  accent="violet"
                  onChange={(v) => onUpdateSynth(activeSynthLayer, { attack: v })}
                />
                <SliderRow
                  label="Dec"
                  valueLabel={`${(synth?.decay ?? 0.3).toFixed(2)}s`}
                  min={0.05}
                  max={3}
                  step={0.02}
                  value={synth?.decay ?? 0.3}
                  accent="violet"
                  onChange={(v) => onUpdateSynth(activeSynthLayer, { decay: v })}
                />
                <SliderRow
                  label="Sus"
                  valueLabel={`${Math.round((synth?.sustain ?? 0.7) * 100)}%`}
                  min={0}
                  max={1}
                  value={synth?.sustain ?? 0.7}
                  accent="violet"
                  onChange={(v) => onUpdateSynth(activeSynthLayer, { sustain: v })}
                />
                <SliderRow
                  label="Rel"
                  valueLabel={`${(synth?.release ?? 0.35).toFixed(2)}s`}
                  min={0.03}
                  max={4}
                  step={0.02}
                  value={synth?.release ?? 0.35}
                  accent="violet"
                  onChange={(v) => onUpdateSynth(activeSynthLayer, { release: v })}
                />
              </div>

              {/* LFO */}
              <div className="bg-[#0D1016] border border-[#29303E] rounded p-1.5 space-y-1">
                <div className="grid grid-cols-2 gap-1">
                  <select
                    value={synth?.lfoWaveform ?? 'Sine'}
                    onChange={(e) =>
                      onUpdateSynth(activeSynthLayer, {
                        lfoWaveform: e.target.value as SynthParams['lfoWaveform'],
                      })
                    }
                    className={SELECT_CLS}
                  >
                    {LFO_WAVES.map((w) => (
                      <option key={w} value={w}>
                        LFO: {w}
                      </option>
                    ))}
                  </select>
                  <select
                    value={synth?.lfoDest ?? 'Off'}
                    onChange={(e) =>
                      onUpdateSynth(activeSynthLayer, {
                        lfoDest: e.target.value as SynthParams['lfoDest'],
                      })
                    }
                    className={SELECT_CLS}
                  >
                    {LFO_DESTS.map((d) => (
                      <option key={d} value={d}>
                        Dest: {d}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-x-2">
                  <SliderRow
                    label="Rate"
                    valueLabel={`${(synth?.lfoRate ?? 3.5).toFixed(1)}Hz`}
                    min={0.1}
                    max={12}
                    step={0.1}
                    value={synth?.lfoRate ?? 3.5}
                    accent="violet"
                    onChange={(v) => onUpdateSynth(activeSynthLayer, { lfoRate: v })}
                  />
                  <SliderRow
                    label="LFO Amt"
                    valueLabel={`${Math.round((synth?.lfoAmount ?? 0.25) * 100)}%`}
                    min={0}
                    max={1}
                    value={synth?.lfoAmount ?? 0.25}
                    accent="violet"
                    onChange={(v) => onUpdateSynth(activeSynthLayer, { lfoAmount: v })}
                  />
                  <SliderRow
                    label="Glide"
                    valueLabel={`${Math.round((synth?.glide ?? 0) * 100)}%`}
                    min={0}
                    max={1}
                    value={synth?.glide ?? 0}
                    accent="violet"
                    onChange={(v) => onUpdateSynth(activeSynthLayer, { glide: v })}
                  />
                  <SliderRow
                    label="Vel Sens"
                    valueLabel={`${synth?.ampVelSens ?? 2}`}
                    min={0}
                    max={3}
                    step={1}
                    value={synth?.ampVelSens ?? 2}
                    accent="violet"
                    onChange={(v) => onUpdateSynth(activeSynthLayer, { ampVelSens: v })}
                  />
                </div>
              </div>
            </div>
          </section>
        )}

        {/* ═══ BAY 5: LAYER EFFECTS & MASTER COMP ═══ */}
        {bayVisible('fx') && (
          <section
            className={`${bayWidthCls(
              'w-[320px]'
            )} min-h-0 bg-[#15181F]/95 border border-[#0B0D12] rounded-md shadow-inner flex flex-col overflow-hidden`}
          >
            <div className="shrink-0 bg-[#0D1016] border-b border-sky-400/40 px-2 py-1 flex items-center justify-between gap-1">
              <div className="flex items-center gap-1 text-sky-300 text-[10px] font-mono font-bold tracking-widest">
                <Sparkles className="w-3 h-3" /> EFFECTS
              </div>
              <select
                value={fxFocusLayer}
                onChange={(e) => onSelectFxFocusLayer(e.target.value as LayerId)}
                className="h-6 px-1.5 bg-[#151A24] border border-sky-400/40 rounded text-[9px] font-mono text-sky-200"
              >
                {ALL_LAYER_IDS.map((lid) => (
                  <option key={lid} value={lid}>
                    {SHORT_LAYER_LABEL[lid]}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto ls-scroll p-2 space-y-1.5">
              {/* REVERB */}
              <div className="bg-[#0D1016] border border-[#29303E] rounded p-1.5 space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateFx(fxFocusLayer, 'reverb', { enabled: !fx.reverb.enabled })
                    }
                    className={`h-6 px-2 rounded border text-[9px] font-mono font-bold ${
                      fx.reverb.enabled
                        ? 'bg-sky-500 border-sky-300 text-black'
                        : 'bg-[#171B24] border-[#2C3344] text-zinc-400'
                    }`}
                  >
                    REVERB
                  </button>
                  <select
                    value={fx.reverb.type}
                    onChange={(e) =>
                      onUpdateFx(fxFocusLayer, 'reverb', { type: e.target.value as ReverbModel })
                    }
                    className={SELECT_CLS}
                  >
                    {REVERB_TYPES.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <SliderRow
                    label="Mix"
                    valueLabel={`${Math.round(fx.reverb.mix * 100)}%`}
                    min={0}
                    max={1}
                    value={fx.reverb.mix}
                    onChange={(v) => onUpdateFx(fxFocusLayer, 'reverb', { mix: v })}
                  />
                  <SliderRow
                    label="Size"
                    valueLabel={`${Math.round(fx.reverb.size * 100)}%`}
                    min={0.2}
                    max={1}
                    value={fx.reverb.size}
                    onChange={(v) => onUpdateFx(fxFocusLayer, 'reverb', { size: v })}
                  />
                  <SliderRow
                    label="Damp"
                    valueLabel={`${Math.round(fx.reverb.damp * 100)}%`}
                    min={0}
                    max={1}
                    value={fx.reverb.damp}
                    onChange={(v) => onUpdateFx(fxFocusLayer, 'reverb', { damp: v })}
                  />
                </div>
              </div>

              {/* DELAY */}
              <div className="bg-[#0D1016] border border-[#29303E] rounded p-1.5 space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateFx(fxFocusLayer, 'delay', { enabled: !fx.delay.enabled })
                    }
                    className={`h-6 px-2 rounded border text-[9px] font-mono font-bold ${
                      fx.delay.enabled
                        ? 'bg-sky-500 border-sky-300 text-black'
                        : 'bg-[#171B24] border-[#2C3344] text-zinc-400'
                    }`}
                  >
                    DELAY
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateFx(fxFocusLayer, 'delay', { pingPong: !fx.delay.pingPong })
                    }
                    className={`h-6 px-2 rounded border text-[9px] font-mono font-bold ${
                      fx.delay.pingPong
                        ? 'bg-amber-500 border-amber-300 text-black'
                        : 'bg-[#171B24] border-[#2C3344] text-zinc-400'
                    }`}
                  >
                    P-PONG
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <SliderRow
                    label="Mix"
                    valueLabel={`${Math.round(fx.delay.mix * 100)}%`}
                    min={0}
                    max={1}
                    value={fx.delay.mix}
                    onChange={(v) => onUpdateFx(fxFocusLayer, 'delay', { mix: v, enabled: v > 0.02 })}
                  />
                  <SliderRow
                    label="Time"
                    valueLabel={`${Math.round(fx.delay.timeMs)}ms`}
                    min={40}
                    max={1200}
                    step={5}
                    value={fx.delay.timeMs}
                    onChange={(v) => onUpdateFx(fxFocusLayer, 'delay', { timeMs: v, enabled: true })}
                  />
                  <SliderRow
                    label="Fdbk"
                    valueLabel={`${Math.round(fx.delay.feedback * 100)}%`}
                    min={0}
                    max={0.85}
                    value={fx.delay.feedback}
                    onChange={(v) => onUpdateFx(fxFocusLayer, 'delay', { feedback: v, enabled: true })}
                  />
                </div>
              </div>

              {/* MOD 1 & MOD 2 */}
              <div className="grid grid-cols-2 gap-1.5">
                <div className="bg-[#0D1016] border border-[#29303E] rounded p-1.5 space-y-1">
                  <div className="flex items-center justify-between gap-1">
                    <button
                      type="button"
                      onClick={() => onUpdateFx(fxFocusLayer, 'mod1', { enabled: !fx.mod1.enabled })}
                      className={`h-5 px-1.5 rounded border text-[8px] font-mono font-bold ${
                        fx.mod1.enabled
                          ? 'bg-sky-500 border-sky-300 text-black'
                          : 'bg-[#171B24] border-[#2C3344] text-zinc-400'
                      }`}
                    >
                      MOD1
                    </button>
                    <select
                      value={fx.mod1.type}
                      onChange={(e) =>
                        onUpdateFx(fxFocusLayer, 'mod1', { type: e.target.value as Mod1Type, enabled: true })
                      }
                      className="h-5 px-1 bg-[#0C0F15] border border-[#2D3444] rounded text-[9px] font-mono text-zinc-100"
                    >
                      {MOD1_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                  <SliderRow
                    label="Rate"
                    valueLabel={`${fx.mod1.rate.toFixed(1)}`}
                    min={0.1}
                    max={12}
                    step={0.1}
                    value={fx.mod1.rate}
                    onChange={(v) => onUpdateFx(fxFocusLayer, 'mod1', { rate: v, enabled: true })}
                  />
                  <SliderRow
                    label="Amt"
                    valueLabel={`${Math.round(fx.mod1.amount * 100)}%`}
                    min={0}
                    max={1}
                    value={fx.mod1.amount}
                    onChange={(v) => onUpdateFx(fxFocusLayer, 'mod1', { amount: v, enabled: v > 0.02 })}
                  />
                </div>

                <div className="bg-[#0D1016] border border-[#29303E] rounded p-1.5 space-y-1">
                  <div className="flex items-center justify-between gap-1">
                    <button
                      type="button"
                      onClick={() => onUpdateFx(fxFocusLayer, 'mod2', { enabled: !fx.mod2.enabled })}
                      className={`h-5 px-1.5 rounded border text-[8px] font-mono font-bold ${
                        fx.mod2.enabled
                          ? 'bg-sky-500 border-sky-300 text-black'
                          : 'bg-[#171B24] border-[#2C3344] text-zinc-400'
                      }`}
                    >
                      MOD2
                    </button>
                    <select
                      value={fx.mod2.type}
                      onChange={(e) =>
                        onUpdateFx(fxFocusLayer, 'mod2', { type: e.target.value as Mod2Type, enabled: true })
                      }
                      className="h-5 px-1 bg-[#0C0F15] border border-[#2D3444] rounded text-[9px] font-mono text-zinc-100"
                    >
                      {MOD2_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                  <SliderRow
                    label="Rate"
                    valueLabel={`${fx.mod2.rate.toFixed(1)}`}
                    min={0.1}
                    max={6}
                    step={0.1}
                    value={fx.mod2.rate}
                    onChange={(v) => onUpdateFx(fxFocusLayer, 'mod2', { rate: v, enabled: true })}
                  />
                  <SliderRow
                    label="Mix"
                    valueLabel={`${Math.round(fx.mod2.mix * 100)}%`}
                    min={0}
                    max={1}
                    value={fx.mod2.mix}
                    onChange={(v) => onUpdateFx(fxFocusLayer, 'mod2', { mix: v, depth: v, enabled: v > 0.02 })}
                  />
                </div>
              </div>

              {/* AMP / EQ */}
              <div className="bg-[#0D1016] border border-[#29303E] rounded p-1.5 space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateFx(fxFocusLayer, 'ampEq', { enabled: !fx.ampEq.enabled })
                    }
                    className={`h-6 px-2 rounded border text-[9px] font-mono font-bold ${
                      fx.ampEq.enabled
                        ? 'bg-amber-500 border-amber-300 text-black'
                        : 'bg-[#171B24] border-[#2C3344] text-zinc-400'
                    }`}
                  >
                    AMP / EQ
                  </button>
                  <select
                    value={fx.ampEq.model}
                    onChange={(e) =>
                      onUpdateFx(fxFocusLayer, 'ampEq', { model: e.target.value as AmpModel, enabled: true })
                    }
                    className={SELECT_CLS}
                  >
                    {AMP_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-x-2">
                  <SliderRow
                    label="Drive"
                    valueLabel={`${Math.round(fx.ampEq.drive * 100)}%`}
                    min={0}
                    max={1}
                    value={fx.ampEq.drive}
                    accent="amber"
                    onChange={(v) => onUpdateFx(fxFocusLayer, 'ampEq', { drive: v, enabled: true })}
                  />
                  <SliderRow
                    label="Bass"
                    valueLabel={`${fx.ampEq.bass.toFixed(0)}dB`}
                    min={-12}
                    max={12}
                    step={0.5}
                    value={fx.ampEq.bass}
                    accent="amber"
                    onChange={(v) => onUpdateFx(fxFocusLayer, 'ampEq', { bass: v, enabled: true })}
                  />
                  <SliderRow
                    label="Mid"
                    valueLabel={`${fx.ampEq.mid.toFixed(0)}dB`}
                    min={-12}
                    max={12}
                    step={0.5}
                    value={fx.ampEq.mid}
                    accent="amber"
                    onChange={(v) => onUpdateFx(fxFocusLayer, 'ampEq', { mid: v, enabled: true })}
                  />
                  <SliderRow
                    label="Treble"
                    valueLabel={`${fx.ampEq.treble.toFixed(0)}dB`}
                    min={-12}
                    max={12}
                    step={0.5}
                    value={fx.ampEq.treble}
                    accent="amber"
                    onChange={(v) => onUpdateFx(fxFocusLayer, 'ampEq', { treble: v, enabled: true })}
                  />
                </div>
              </div>

              {/* MASTER COMP */}
              <div className="bg-[#0D1016] border border-[#29303E] rounded p-1.5 grid grid-cols-2 gap-x-2">
                <SliderRow
                  label="Comp Thr"
                  valueLabel={`${program.masterCompThreshold}dB`}
                  min={-36}
                  max={0}
                  step={1}
                  value={program.masterCompThreshold}
                  accent="red"
                  onChange={(v) => onUpdateMasterComp({ masterCompThreshold: v })}
                />
                <SliderRow
                  label="Comp Rat"
                  valueLabel={`${program.masterCompRatio}:1`}
                  min={1}
                  max={12}
                  step={0.5}
                  value={program.masterCompRatio}
                  accent="red"
                  onChange={(v) => onUpdateMasterComp({ masterCompRatio: v })}
                />
              </div>
            </div>
          </section>
        )}
      </div>

      {/* Collapsible Multi-Touch Keybed + Pitch/Mod */}
      {showKeys && (
        <LandscapeKeybed
          activeNotes={activeNotes}
          sustainDown={sustainDown}
          audioEngine={audioEngine}
          onNoteOn={onNoteOn}
          onNoteOff={onNoteOff}
          onToggleSustain={onToggleSustain}
        />
      )}
    </div>
  );
};

export const LandscapeStageView = React.memo(LandscapeStageViewInner);
