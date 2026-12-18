import React, { useCallback, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { BayFocusMode } from './NdMatrixPanel';
import {
  ButtonStyleMode,
  PANEL_THEME_META,
  PANEL_THEME_ORDER,
  PanelColorTheme,
} from '../utils/nordThemePlate';
import { MidiMapping } from '../types/midiAudio';
import { MidiContextMenu, buildDefaultBehaviorForControl } from './MidiContextMenu';

export type PanelViewPreset = 'complete' | 'org_piano_oled' | 'synth_fx' | 'stacked_keys';

interface BottomBarProps {
  viewPreset: PanelViewPreset;
  bayFocus: BayFocusMode;
  buttonStyle: ButtonStyleMode;
  panelTheme: PanelColorTheme;
  zoomScale: number;
  midiLearnActive?: boolean;
  armedMidiControlId?: string | null;
  mappedControlIds?: Set<string>;
  midiMappings?: MidiMapping[];
  onArmMidiControl?: (controlId: string) => void;
  onUpsertMidiMapping?: (mapping: MidiMapping) => void;
  onRemoveMidiMapping?: (controlId: string) => void;
  onSelectViewPreset: (preset: PanelViewPreset) => void;
  onSelectBayFocus: (focus: BayFocusMode) => void;
  onStepModule: (dir: -1 | 1) => void;
  onChangeButtonStyle: (style: ButtonStyleMode) => void;
  onChangePanelTheme: (theme: PanelColorTheme) => void;
  onChangeZoom: (zoom: number) => void;
}

const ZONE_LABELS: Array<{ id: BayFocusMode; label: string }> = [
  { id: 'fit', label: 'AMPLIAR MÓDULO' },
  { id: 'org_pno_prg', label: 'ORGAN + PIANO + PROGRAM' },
  { id: 'syn_fx', label: 'SYNTH + LAYER EFFECT' },
  { id: 'org', label: 'ORGAN' },
  { id: 'pno_prg', label: 'PIANO+PROGRAM' },
  { id: 'syn', label: 'SYNTH' },
  { id: 'fx', label: 'LAYER EFFECTS' },
];

const DIRECT_MODULE_MIDI_BUTTONS: Array<{
  focus: Exclude<BayFocusMode, 'fit'>;
  ctrlId: string;
  short: string;
  label: string;
}> = [
  { focus: 'org', ctrlId: 'view:module-org', short: 'ORG', label: 'Ir para ORGAN' },
  { focus: 'pno_prg', ctrlId: 'view:module-pno', short: 'PNO+PRG', label: 'Ir para PIANO+PROGRAM' },
  { focus: 'syn', ctrlId: 'view:module-syn', short: 'SYN', label: 'Ir para SYNTH' },
  { focus: 'fx', ctrlId: 'view:module-fx', short: 'FX', label: 'Ir para LAYER EFFECTS' },
  { focus: 'org_pno_prg', ctrlId: 'view:module-org-pno-prg', short: 'ORG+PNO+PRG', label: 'Ir para ORGAN + PIANO + PROGRAM' },
  { focus: 'syn_fx', ctrlId: 'view:module-syn-fx', short: 'SYN+FX', label: 'Ir para SYNTH + LAYER EFFECT' },
];

const BottomBarInner: React.FC<BottomBarProps> = ({
  viewPreset,
  bayFocus,
  buttonStyle,
  panelTheme,
  zoomScale,
  midiLearnActive = false,
  armedMidiControlId = null,
  mappedControlIds,
  midiMappings = [],
  onArmMidiControl,
  onUpsertMidiMapping,
  onRemoveMidiMapping,
  onSelectViewPreset,
  onSelectBayFocus,
  onStepModule,
  onChangeButtonStyle,
  onChangePanelTheme,
  onChangeZoom,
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

  const openMidiMenu = useCallback(
    (controlId: string, e: React.MouseEvent) => {
      if (!onArmMidiControl && !onUpsertMidiMapping) return;
      e.preventDefault();
      e.stopPropagation();
      setContextMenu({ controlId, x: e.clientX, y: e.clientY });
    },
    [onArmMidiControl, onUpsertMidiMapping]
  );

  const handleAssignCc = useCallback(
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
  const midiStateClass = (ctrlId: string) => {
    const isArmed = armedMidiControlId === ctrlId;
    const isMapped = Boolean(mappedControlIds?.has(ctrlId));
    if (isArmed) {
      return 'ring-2 ring-[#FFB020] border-[#FFB020] bg-[#3A280A] text-[#FFD06B] shadow-[0_0_12px_rgba(255,176,32,0.55)] cursor-crosshair';
    }
    if (midiLearnActive && isMapped) {
      return 'ring-1 ring-emerald-400 border-emerald-400 bg-[#10261B] text-emerald-300 shadow-[0_0_10px_rgba(16,185,129,0.35)] cursor-crosshair';
    }
    if (midiLearnActive) {
      return 'border-dashed border-[#FFB020]/70 text-[#FFD06B] hover:border-[#FFB020] cursor-crosshair';
    }
    return '';
  };

  const pillBtn = (active: boolean, ctrlId?: string) => {
    const midiOverride = ctrlId ? midiStateClass(ctrlId) : '';
    return `h-8 px-4 text-[10px] font-sans font-bold tracking-wider uppercase rounded-[4px] border transition-colors whitespace-nowrap ${
      midiOverride
        ? midiOverride
        : active
          ? 'bg-[#8F1922] text-white border-[#C82934] shadow-[0_0_12px_rgba(158,25,34,0.35)] cursor-pointer'
          : 'bg-[#17181D] text-[#D0D4DC] border-[#2C2E38] hover:bg-[#22242C] hover:text-white cursor-pointer'
    }`;
  };

  const arrowBtnCls = (ctrlId: string) => {
    const midiOverride = midiStateClass(ctrlId);
    return `relative h-8 w-8 flex items-center justify-center rounded-[4px] border transition-colors shrink-0 ${
      midiOverride
        ? midiOverride
        : 'bg-[#17181D] text-[#E6E9EF] border-[#2C2E38] hover:bg-[#8F1922] hover:border-[#C82934] hover:text-white cursor-pointer'
    }`;
  };

  const selectCls =
    'h-8 px-3 bg-[#17181D] text-[#E6E9EF] text-[11px] font-sans font-semibold rounded-[4px] border border-[#2C2F39] hover:border-[#464A58] focus:outline-none focus:border-[#9A2029] cursor-pointer';

  const zoomValue = zoomScale === 1 ? 'fit' : String(zoomScale);
  const prevMapped = Boolean(mappedControlIds?.has('view:module-prev'));
  const nextMapped = Boolean(mappedControlIds?.has('view:module-next'));
  const fullMapped = Boolean(mappedControlIds?.has('view:module-full'));

  return (
    <footer className="ns4-bottombar safe-px safe-pb touch-scroll-x shrink-0 bg-[#0D0E12] border-t border-white/[0.06] px-4 py-2 flex items-center justify-between gap-4 overflow-x-auto select-none">
      {/* Left View Mode Switchers + Mappable Module Arrows */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onContextMenu={(e) => openMidiMenu('view:module-full', e)}
          onClick={() => {
            if (midiLearnActive && onArmMidiControl) {
              onArmMidiControl('view:module-full');
              return;
            }
            onSelectBayFocus('fit');
            onSelectViewPreset('complete');
          }}
          title={
            midiLearnActive
              ? 'MIDI Learn: Clique para mapear Painel Completo no controlador'
              : fullMapped
                ? 'Painel Completo (Mapeado MIDI · Clique direito para remapear)'
                : 'Mostrar painel completo (Clique direito para mapear MIDI)'
          }
          className={`relative ${pillBtn(viewPreset === 'complete' && bayFocus === 'fit', 'view:module-full')}`}
        >
          PANEL COMPLETO
          {fullMapped && !midiLearnActive && (
            <span
              className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-emerald-400 border border-[#0D0E12]"
              aria-hidden="true"
            />
          )}
        </button>

        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Módulo Anterior"
            onContextMenu={(e) => openMidiMenu('view:module-prev', e)}
            onClick={() => {
              if (midiLearnActive && onArmMidiControl) {
                onArmMidiControl('view:module-prev');
                return;
              }
              onStepModule(-1);
            }}
            title={
              midiLearnActive
                ? 'MIDI Learn: Clique para mapear seta Módulo Anterior (◀) no controlador'
                : prevMapped
                  ? 'Módulo Anterior ◀ (Mapeado MIDI · Clique direito para remapear)'
                  : 'Módulo Anterior (◀) · Clique direito para mapear MIDI'
            }
            className={arrowBtnCls('view:module-prev')}
          >
            <ChevronLeft className="w-4 h-4" />
            {prevMapped && !midiLearnActive && (
              <span
                className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-emerald-400 border border-[#0D0E12]"
                aria-hidden="true"
              />
            )}
          </button>

          <select
            aria-label="Ampliar Módulo do Painel"
            value={bayFocus}
            onChange={(e) => {
              const val = e.target.value as BayFocusMode;
              if (viewPreset === 'stacked_keys') onSelectViewPreset('complete');
              onSelectBayFocus(val);
            }}
            className={`${selectCls} min-w-[154px] ${
              bayFocus !== 'fit' ? 'border-[#C82934] bg-[#2D1418] text-white' : ''
            }`}
          >
            {ZONE_LABELS.map((z) => (
              <option key={z.id} value={z.id}>
                {z.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            aria-label="Próximo Módulo"
            onContextMenu={(e) => openMidiMenu('view:module-next', e)}
            onClick={() => {
              if (midiLearnActive && onArmMidiControl) {
                onArmMidiControl('view:module-next');
                return;
              }
              onStepModule(1);
            }}
            title={
              midiLearnActive
                ? 'MIDI Learn: Clique para mapear seta Próximo Módulo (▶) no controlador'
                : nextMapped
                  ? 'Próximo Módulo ▶ (Mapeado MIDI · Clique direito para remapear)'
                  : 'Próximo Módulo (▶) · Clique direito para mapear MIDI'
            }
            className={arrowBtnCls('view:module-next')}
          >
            <ChevronRight className="w-4 h-4" />
            {nextMapped && !midiLearnActive && (
              <span
                className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-emerald-400 border border-[#0D0E12]"
                aria-hidden="true"
              />
            )}
          </button>
        </div>

        {/* Direct module buttons visible in MIDI Learn mode for 1-click controller mapping */}
        {midiLearnActive && (
          <div className="flex items-center gap-1 pl-1 border-l border-white/10">
            {DIRECT_MODULE_MIDI_BUTTONS.map((m) => (
              <button
                key={m.ctrlId}
                type="button"
                onClick={() => onArmMidiControl?.(m.ctrlId)}
                title={`MIDI Learn: ${m.label}`}
                className={`h-8 px-2 text-[10px] font-mono font-bold rounded-[4px] border transition-colors whitespace-nowrap ${midiStateClass(
                  m.ctrlId
                )}`}
              >
                {m.short}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Right Theme, Button Style & Zoom Selector */}
      <div className="flex items-center gap-3 shrink-0">
        <select
          aria-label="Tema do Painel"
          value={panelTheme}
          onChange={(e) => onChangePanelTheme(e.target.value as PanelColorTheme)}
          className={`${selectCls} min-w-[152px]`}
        >
          {PANEL_THEME_ORDER.map((id) => (
            <option key={id} value={id}>
              {`Tema: ${PANEL_THEME_META[id].label}`}
            </option>
          ))}
        </select>

        <select
          aria-label="Estilo dos Botões"
          value={buttonStyle}
          onChange={(e) => onChangeButtonStyle(e.target.value as ButtonStyleMode)}
          className={`${selectCls} min-w-[132px]`}
        >
          <option value="nord">Botones: Nord</option>
          <option value="matrix">Botones: Matrix</option>
        </select>

        <div className="flex items-center gap-2">
          <span className="text-[10px] font-sans font-semibold tracking-[0.09em] text-[#8E94A0] uppercase">
            ZOOM
          </span>
          <select
            aria-label="Zoom do Painel"
            value={zoomValue}
            onChange={(e) => {
              const v = e.target.value;
              onChangeZoom(v === 'fit' ? 1 : Number(v));
            }}
            className={`${selectCls} min-w-[106px] uppercase tracking-wider text-[10px]`}
          >
            <option value="fit">AJUSTAR</option>
            <option value="0.8">80%</option>
            <option value="1.15">115%</option>
            <option value="1.35">135%</option>
            <option value="1.6">160%</option>
            <option value="2">200%</option>
          </select>
        </div>
      </div>

      {contextMenu && (
        <MidiContextMenu
          controlId={contextMenu.controlId}
          x={contextMenu.x}
          y={contextMenu.y}
          currentMapping={mappingByControlId.get(contextMenu.controlId)}
          onLearnMidiCc={(ctrlId) => onArmMidiControl?.(ctrlId)}
          onAssignMidiCc={handleAssignCc}
          onRemoveMapping={onRemoveMidiMapping}
          onClose={() => setContextMenu(null)}
        />
      )}
    </footer>
  );
};

export const BottomBar = React.memo(BottomBarInner);
