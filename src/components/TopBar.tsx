import React from 'react';
import { BayFocusMode } from './NdMatrixPanel';
import { LayerId, StageProgram } from '../types/synth';

export type ActiveModal =
  | 'none'
  | 'ns4b'
  | 'editar'
  | 'sonido'
  | 'rendimiento'
  | 'debug'
  | 'help';

interface TopBarProps {
  program: StageProgram;
  isDirty: boolean;
  activeOrganLayer: 'organA' | 'organB';
  activePianoLayer: 'pianoA' | 'pianoB';
  activeSynthLayer: 'synthA' | 'synthB' | 'synthC';
  fxFocusLayer: LayerId;
  transposeSemitones: number;
  bayFocus: BayFocusMode;
  showKeybed: boolean;
  showFavorites: boolean;
  activeModal: ActiveModal;
  audioActive: boolean;
  midiLearnActive: boolean;
  armedMidiControlLabel: string | null;
  mappedCount: number;
  midiInputsCount: number;
  paramHint: string | null;
  resonanceActive: boolean;
  onSelectOrganLayer: (id: 'organA' | 'organB') => void;
  onSelectPianoLayer: (id: 'pianoA' | 'pianoB') => void;
  onSelectSynthLayer: (id: 'synthA' | 'synthB' | 'synthC') => void;
  onSelectFxFocusLayer: (id: LayerId) => void;
  onToggleScene: () => void;
  onChangeTranspose: (next: number) => void;
  onToggleResonance: () => void;
  onToggleFavorites: () => void;
  onToggleFullWidth: () => void;
  onToggleModal: (modal: ActiveModal) => void;
  onToggleAudio: () => void;
  onCancelMidiLearn?: () => void;
  onPanic: () => void;
  onRenameProgram?: (newName: string) => void;
  onOpenSaveModal?: () => void;
}

const FX_LAYER_LABELS: Array<{ id: LayerId; label: string }> = [
  { id: 'organA', label: 'FX: Organ A' },
  { id: 'organB', label: 'FX: Organ B' },
  { id: 'pianoA', label: 'FX: Piano A' },
  { id: 'pianoB', label: 'FX: Piano B' },
  { id: 'synthA', label: 'FX: Synth A' },
  { id: 'synthB', label: 'FX: Synth B' },
  { id: 'synthC', label: 'FX: Synth C' },
];

const TopBarInner: React.FC<TopBarProps> = ({
  program,
  isDirty,
  activeOrganLayer,
  activePianoLayer,
  activeSynthLayer,
  fxFocusLayer,
  transposeSemitones,
  bayFocus,
  showKeybed,
  showFavorites,
  activeModal,
  midiLearnActive,
  armedMidiControlLabel,
  mappedCount,
  midiInputsCount,
  paramHint,
  resonanceActive,
  onSelectOrganLayer,
  onSelectPianoLayer,
  onSelectSynthLayer,
  onSelectFxFocusLayer,
  onToggleScene,
  onChangeTranspose,
  onToggleResonance,
  onToggleFavorites,
  onToggleFullWidth,
  onToggleModal,
  onCancelMidiLearn,
  onPanic,
}) => {
  const pillCls = (active = false) =>
    `ns4-topbar-btn h-7 px-3 text-[10px] font-sans font-bold tracking-wider uppercase rounded-[4px] border transition-colors whitespace-nowrap cursor-pointer ${
      active
        ? 'bg-[#8F1922] text-white border-[#C82934]'
        : 'bg-[#14161B] text-[#DCE1EA] border-white/12 hover:bg-[#1E2129] hover:text-white hover:border-white/25'
    }`;

  const selectCls =
    'ns4-topbar-select h-6 px-2.5 bg-[#15171D] text-[#E6E9EF] text-[11px] font-sans font-medium rounded-[4px] border border-white/12 hover:border-white/25 focus:outline-none focus:border-[#9A2029] cursor-pointer';

  const row2BtnCls = (active = false) =>
    `ns4-topbar-btn h-6 px-2.5 text-[10px] font-sans font-bold tracking-wider uppercase rounded-[4px] border transition-colors whitespace-nowrap cursor-pointer ${
      active
        ? 'bg-[#2A2022] text-[#FF8C94] border-[#8E2A32]'
        : 'bg-[#15171D] text-[#D0D5DE] border-white/12 hover:bg-[#1E2129] hover:text-white'
    }`;

  return (
    <header className="ns4-topbar safe-px relative z-30 shrink-0 bg-[#0D0F13] border-b border-white/[0.08] px-4 py-1.5 flex flex-col gap-1.5 select-none">
      {/* Row 1: nord stage 4 + Program Name + Primary Actions */}
      <div className="touch-scroll-x flex items-center justify-between gap-3 overflow-x-auto">
        <div className="flex items-center gap-3 sm:gap-5 shrink-0 min-w-0">
          <div className="flex flex-col leading-none shrink-0">
            <div className="text-[19px] sm:text-[22px] tracking-tight text-white flex items-baseline gap-1.5 font-sans whitespace-nowrap">
              <span className="font-extrabold">EN</span>
              <span className="font-light text-zinc-200">Stage IV</span>
            </div>
          </div>

          <div className="flex items-center gap-3 min-w-0">
            <span className="text-[12px] sm:text-[13px] font-sans font-semibold text-[#79BDF2] truncate max-w-[140px] sm:max-w-[260px]">
              {program.name}
              {isDirty ? ' *' : ''}
            </span>

            {(armedMidiControlLabel || midiLearnActive || paramHint) && (
              <span
                className={`inline-flex items-center gap-1.5 text-[10px] font-mono truncate max-w-[360px] px-2 py-0.5 rounded ${
                  armedMidiControlLabel
                    ? 'bg-[#33220B] border border-[#FFB020]/70 text-[#FFD06B]'
                    : midiLearnActive
                      ? 'bg-[#211A0A] text-[#FFB020]'
                      : 'text-[#8F98A6]'
                }`}
              >
                <span className="truncate">
                  {armedMidiControlLabel
                    ? `MIDI LEARN: Mova o fader/knob no teclado -> ${armedMidiControlLabel}`
                    : midiLearnActive
                      ? `MIDI LEARN (${mappedCount}) · Clique no controle desejado`
                      : paramHint}
                </span>
                {armedMidiControlLabel && onCancelMidiLearn && (
                  <button
                    type="button"
                    onClick={onCancelMidiLearn}
                    className="ml-1 px-1 rounded bg-[#4D330E] hover:bg-[#6E4915] text-[#FFD06B] text-[9px] font-bold cursor-pointer shrink-0"
                    title="Cancelar MIDI Learn (Esc)"
                  >
                    ESC
                  </button>
                )}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onToggleFavorites}
            className={`h-7 px-3 text-[10px] font-sans font-bold tracking-wider uppercase rounded-[4px] border transition-colors whitespace-nowrap cursor-pointer ${
              showFavorites
                ? 'bg-[#1B1D24] text-white border-white/25'
                : 'bg-[#14161B] text-[#DCE1EA] border-white/12 hover:bg-[#1E2129] hover:text-white hover:border-white/25'
            }`}
          >
            PRESETS
          </button>
          <button
            type="button"
            onClick={() => onToggleModal(activeModal === 'editar' ? 'none' : 'editar')}
            className={pillCls(activeModal === 'editar')}
          >
            EDITAR
          </button>
          <button
            type="button"
            onClick={() => onToggleModal(activeModal === 'debug' ? 'none' : 'debug')}
            className={pillCls(activeModal === 'debug')}
          >
            {`AUDIO / MIDI${midiInputsCount > 0 ? ` (${midiInputsCount})` : ''}`}
          </button>
          <button
            type="button"
            onClick={() => onToggleModal(activeModal === 'rendimiento' ? 'none' : 'rendimiento')}
            className={pillCls(activeModal === 'rendimiento')}
          >
            RENDIMIENTO
          </button>
          <button
            type="button"
            onClick={onToggleFullWidth}
            className={pillCls(!showKeybed && bayFocus !== 'fit')}
            title="Alternar teclado 88 / largura total"
          >
            ANCHO COMPLETO
          </button>
          <button
            type="button"
            onClick={onPanic}
            className="ns4-topbar-btn h-7 px-3 text-[10px] font-sans font-bold tracking-wider uppercase rounded-[4px] border bg-[#14161B] text-[#F2B8BE] border-white/12 hover:bg-[#4B161C] hover:text-white hover:border-[#B82A34] transition-colors whitespace-nowrap cursor-pointer"
          >
            PANIC
          </button>
        </div>
      </div>

      {/* Row 2: EDIT FOCUS selectors + LAYER SCENE + TRANSPOSE + LOAD / RESONANCIA / DETALLE */}
      <div className="touch-scroll-x flex items-center justify-between gap-3 overflow-x-auto pt-0.5">
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[10px] font-sans font-semibold tracking-[0.08em] text-[#7D8593] uppercase mr-1">
            EDIT FOCUS
          </span>

          <select
            aria-label="Organ Focus Layer"
            value={activeOrganLayer}
            onChange={(e) => onSelectOrganLayer(e.target.value as 'organA' | 'organB')}
            className={`${selectCls} min-w-[92px]`}
          >
            <option value="organA">Organ A</option>
            <option value="organB">Organ B</option>
          </select>

          <select
            aria-label="Piano Focus Layer"
            value={activePianoLayer}
            onChange={(e) => onSelectPianoLayer(e.target.value as 'pianoA' | 'pianoB')}
            className={`${selectCls} min-w-[92px]`}
          >
            <option value="pianoA">Piano A</option>
            <option value="pianoB">Piano B</option>
          </select>

          <select
            aria-label="Synth Focus Layer"
            value={activeSynthLayer}
            onChange={(e) => onSelectSynthLayer(e.target.value as 'synthA' | 'synthB' | 'synthC')}
            className={`${selectCls} min-w-[92px]`}
          >
            <option value="synthA">Synth A</option>
            <option value="synthB">Synth B</option>
            <option value="synthC">Synth C</option>
          </select>

          <select
            aria-label="FX Focus Layer"
            value={fxFocusLayer}
            onChange={(e) => onSelectFxFocusLayer(e.target.value as LayerId)}
            className={`${selectCls} min-w-[116px]`}
          >
            {FX_LAYER_LABELS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={onToggleScene}
            className="ml-2 text-[10px] font-mono text-[#8A92A0] hover:text-white tracking-wider uppercase cursor-pointer whitespace-nowrap"
            title="Alternar Layer Scene I / II"
          >
            LAYER SCENE {program.scene === 2 ? 'II' : 'I'} / {program.scene === 2 ? 'I' : 'II'} / I
          </button>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center gap-1 mr-1">
            <span className="text-[10px] font-sans font-semibold tracking-wider text-[#7D8593] uppercase mr-1">
              TRANSPOSE
            </span>
            <span className="w-6 h-6 flex items-center justify-center bg-[#15171D] border border-white/12 rounded-[3px] text-[11px] font-mono text-white tabular-nums">
              {transposeSemitones > 0 ? `+${transposeSemitones}` : transposeSemitones}
            </span>
            <button
              type="button"
              onClick={() => onChangeTranspose(Math.max(-12, transposeSemitones - 1))}
              className="w-5 h-6 flex items-center justify-center bg-[#15171D] border border-white/12 rounded-[3px] text-[11px] font-mono text-zinc-300 hover:text-white hover:bg-[#1E2129] cursor-pointer"
              aria-label="Transpose Down"
            >
              -
            </button>
            <button
              type="button"
              onClick={() => onChangeTranspose(Math.min(12, transposeSemitones + 1))}
              className="w-5 h-6 flex items-center justify-center bg-[#15171D] border border-white/12 rounded-[3px] text-[11px] font-mono text-zinc-300 hover:text-white hover:bg-[#1E2129] cursor-pointer"
              aria-label="Transpose Up"
            >
              +
            </button>
          </div>

          <button
            type="button"
            onClick={() => onToggleModal(activeModal === 'sonido' ? 'none' : 'sonido')}
            className={row2BtnCls(activeModal === 'sonido')}
          >
            LOAD
          </button>
          <button
            type="button"
            onClick={onToggleResonance}
            className={row2BtnCls(resonanceActive)}
          >
            RESONANCIA
          </button>
          <button
            type="button"
            onClick={() => onToggleModal(activeModal === 'ns4b' ? 'none' : 'ns4b')}
            className={row2BtnCls(activeModal === 'ns4b')}
          >
            DETALLE
          </button>
        </div>
      </div>
    </header>
  );
};

export const TopBar = React.memo(TopBarInner);
