import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Radio, Sliders, Trash2, X } from 'lucide-react';
import {
  MIDI_CONTROL_BY_ID,
  MidiControlBehavior,
  MidiMapping,
  formatMidiMappingBadge,
} from '../types/midiAudio';

interface MidiContextMenuProps {
  controlId: string;
  x: number;
  y: number;
  currentMapping?: MidiMapping;
  onLearnMidiCc: (controlId: string) => void;
  onAssignMidiCc: (controlId: string, ccNumber: number, channel: number, isPitchBend?: boolean) => void;
  onRemoveMapping?: (controlId: string) => void;
  onClose: () => void;
}

const COMMON_CC_NAMES: Record<number, string> = {
  1: 'Mod Wheel',
  2: 'Breath',
  4: 'Foot Ctrl',
  5: 'Portamento',
  7: 'Volume',
  10: 'Pan',
  11: 'Expression',
  12: 'FX Ctrl 1 / DB 1',
  13: 'FX Ctrl 2 / DB 2',
  14: 'Drawbar 3',
  15: 'Drawbar 4',
  16: 'GPC 1 / DB 5',
  17: 'GPC 2 / DB 6',
  18: 'GPC 3 / DB 7',
  19: 'GPC 4 / DB 8',
  20: 'Drawbar 9',
  64: 'Sustain',
  65: 'Portamento Sw',
  66: 'Sostenuto',
  67: 'Soft Pedal',
  71: 'Resonance',
  72: 'Release',
  73: 'Attack',
  74: 'Cutoff',
  75: 'Decay',
  80: 'GPC 5',
  81: 'GPC 6',
  82: 'Rotary / Sw',
  83: 'GPC 8',
  91: 'Reverb Send',
  93: 'Chorus Send',
  94: 'Delay Send',
};

const QUICK_CCS = [1, 7, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 64, 71, 74, 82, 91, 94];

export function buildDefaultBehaviorForControl(controlId: string): MidiControlBehavior {
  if (controlId === 'pedal:sustain') return 'momentary';
  const def = MIDI_CONTROL_BY_ID[controlId];
  if (def?.kind === 'button') return 'toggle';
  return 'absolute';
}

export const MidiContextMenu: React.FC<MidiContextMenuProps> = ({
  controlId,
  x,
  y,
  currentMapping,
  onLearnMidiCc,
  onAssignMidiCc,
  onRemoveMapping,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [submenuOpen, setSubmenuOpen] = useState(false);
  const [ccFilter, setCcFilter] = useState('');
  const [channel, setChannel] = useState<number>(currentMapping?.channel ?? 0);

  const ctrlDef = MIDI_CONTROL_BY_ID[controlId];
  const controlLabel = ctrlDef?.label ?? controlId;
  const isPitchControl = controlId === 'wheel:pitch';

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onBlur = () => onClose();

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [onClose]);

  const winW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const winH = typeof window !== 'undefined' ? window.innerHeight : 720;

  const menuW = 216;
  const estimatedH = currentMapping ? 136 : 104;
  const left = Math.max(8, Math.min(x + 2, winW - menuW - 8));
  const top = Math.max(8, Math.min(y + 2, winH - estimatedH - 8));

  const submenuW = 228;
  const submenuH = 296;
  const openSubmenuLeft = left + menuW + submenuW + 8 > winW;
  const submenuTop = Math.max(8, Math.min(top, winH - submenuH - 8));

  const filteredCcs = useMemo(() => {
    const q = ccFilter.trim().toLowerCase();
    const list: number[] = [];
    for (let i = 0; i <= 127; i++) {
      if (!q) {
        list.push(i);
        continue;
      }
      const name = (COMMON_CC_NAMES[i] ?? '').toLowerCase();
      if (`cc ${i}`.includes(q) || String(i).includes(q) || name.includes(q)) {
        list.push(i);
      }
    }
    return list;
  }, [ccFilter]);

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={`MIDI Mapping para ${controlLabel}`}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        left,
        top,
        width: menuW,
        zIndex: 90,
      }}
      className="rounded-[6px] border border-white/18 bg-[#222631]/94 backdrop-blur-md shadow-[0_14px_34px_rgba(0,0,0,0.72)] text-[#F1F4F9] py-1 select-none"
    >
      {/* Header: control name + current mapping */}
      <div className="px-3 py-1.5 border-b border-white/10 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[11px] font-sans font-semibold text-white truncate" title={controlLabel}>
            {controlLabel}
          </div>
          <div className="text-[10px] font-mono text-zinc-400 truncate">
            {currentMapping ? (
              <span className="text-emerald-300">{formatMidiMappingBadge(currentMapping)}</span>
            ) : (
              'Sem mapeamento'
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-0.5 text-zinc-400 hover:text-white rounded cursor-pointer"
          aria-label="Fechar menu"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Item 1: Learn MIDI CC */}
      <button
        type="button"
        role="menuitem"
        onMouseEnter={() => setSubmenuOpen(false)}
        onClick={() => {
          onLearnMidiCc(controlId);
          onClose();
        }}
        className="w-full px-3 py-2 flex items-center gap-2 text-left text-[12px] font-sans font-medium text-white hover:bg-[#3A4356]/90 transition-colors cursor-pointer"
      >
        <Radio className="w-3.5 h-3.5 text-[#FFB020] shrink-0" />
        <span>Learn MIDI CC</span>
      </button>

      {/* Item 2: Assign MIDI CC ▸ */}
      <div
        className="relative"
        onMouseEnter={() => setSubmenuOpen(true)}
      >
        <button
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={submenuOpen}
          onClick={() => setSubmenuOpen((v) => !v)}
          className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-[12px] font-sans font-medium transition-colors cursor-pointer ${
            submenuOpen
              ? 'bg-[#3A4356]/90 text-white'
              : 'text-white hover:bg-[#3A4356]/90'
          }`}
        >
          <span className="flex items-center gap-2">
            <Sliders className="w-3.5 h-3.5 text-[#79BDF2] shrink-0" />
            <span>Assign MIDI CC</span>
          </span>
          <ChevronRight className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
        </button>

        {submenuOpen && (
          <div
            role="menu"
            style={{
              position: 'fixed',
              left: openSubmenuLeft ? left - submenuW - 4 : left + menuW + 4,
              top: submenuTop,
              width: submenuW,
              maxHeight: submenuH,
              zIndex: 91,
            }}
            className="rounded-[6px] border border-white/18 bg-[#1E222D]/96 backdrop-blur-md shadow-[0_14px_36px_rgba(0,0,0,0.78)] flex flex-col overflow-hidden"
          >
            <div className="p-2 border-b border-white/10 space-y-1.5">
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={ccFilter}
                  onChange={(e) => setCcFilter(e.target.value)}
                  placeholder="Filtrar CC (ex: 7, 74)..."
                  autoFocus
                  className="flex-1 min-w-0 h-7 px-2 rounded bg-[#12151C] border border-white/15 text-[11px] font-mono text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#79BDF2]"
                />
                <select
                  aria-label="Canal MIDI"
                  value={channel}
                  onChange={(e) => setChannel(Number(e.target.value))}
                  className="h-7 px-1.5 rounded bg-[#12151C] border border-white/15 text-[10px] font-mono text-zinc-200 focus:outline-none cursor-pointer"
                >
                  <option value={0}>Omni</option>
                  {Array.from({ length: 16 }, (_, i) => i + 1).map((ch) => (
                    <option key={ch} value={ch}>
                      Ch {ch}
                    </option>
                  ))}
                </select>
              </div>

              {!ccFilter.trim() && (
                <div className="flex flex-wrap gap-1">
                  {QUICK_CCS.slice(0, 8).map((cc) => {
                    const active =
                      currentMapping?.msgType === 'cc' && currentMapping.number === cc;
                    return (
                      <button
                        key={`q-${cc}`}
                        type="button"
                        onClick={() => {
                          onAssignMidiCc(controlId, cc, channel, false);
                          onClose();
                        }}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono border cursor-pointer ${
                          active
                            ? 'bg-[#8F1922] border-[#E0434E] text-white'
                            : 'bg-[#141720] border-white/10 text-zinc-300 hover:bg-[#2F3748] hover:text-white'
                        }`}
                      >
                        CC{cc}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto py-1 divide-y divide-white/[0.04]">
              {isPitchControl && !ccFilter.trim() && (
                <button
                  type="button"
                  onClick={() => {
                    onAssignMidiCc(controlId, 0, channel, true);
                    onClose();
                  }}
                  className={`w-full px-2.5 py-1.5 flex items-center justify-between text-left text-[11px] font-mono hover:bg-[#3A4356]/90 cursor-pointer ${
                    currentMapping?.msgType === 'pb' ? 'text-emerald-300 bg-emerald-950/30' : 'text-zinc-100'
                  }`}
                >
                  <span>Pitch Bend</span>
                  <span className="text-[10px] text-zinc-400">14-bit</span>
                </button>
              )}

              {filteredCcs.map((cc) => {
                const name = COMMON_CC_NAMES[cc];
                const isSelected =
                  currentMapping?.msgType === 'cc' &&
                  currentMapping.number === cc &&
                  currentMapping.channel === channel;
                return (
                  <button
                    key={cc}
                    type="button"
                    onClick={() => {
                      onAssignMidiCc(controlId, cc, channel, false);
                      onClose();
                    }}
                    className={`w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left text-[11px] font-mono hover:bg-[#3A4356]/90 cursor-pointer ${
                      isSelected ? 'text-emerald-300 bg-emerald-950/30 font-semibold' : 'text-zinc-200'
                    }`}
                  >
                    <span>CC {cc}</span>
                    {name && (
                      <span className="text-[10px] font-sans text-zinc-400 truncate">
                        {name}
                      </span>
                    )}
                  </button>
                );
              })}

              {filteredCcs.length === 0 && (
                <div className="px-3 py-4 text-center text-[11px] text-zinc-500">
                  Nenhum CC encontrado
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Item 3: Remove Mapping (if currently mapped) */}
      {currentMapping && onRemoveMapping && (
        <>
          <div className="my-1 border-t border-white/10" />
          <button
            type="button"
            role="menuitem"
            onMouseEnter={() => setSubmenuOpen(false)}
            onClick={() => {
              onRemoveMapping(controlId);
              onClose();
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 text-left text-[11px] font-sans font-medium text-rose-300 hover:bg-[#4B1820]/90 hover:text-rose-100 transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5 shrink-0" />
            <span>Remover mapeamento</span>
          </button>
        </>
      )}
    </div>
  );
};
