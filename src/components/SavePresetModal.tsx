import React, { useState, useEffect } from 'react';
import { X, Save, Star, Layers, Check, Music } from 'lucide-react';
import { StageProgram } from '../types/synth';

interface SavePresetModalProps {
  isOpen: boolean;
  program: StageProgram;
  programsCount: number;
  onClose: () => void;
  onSave: (opts: {
    name: string;
    category: string;
    favorite: boolean;
    saveAsNew: boolean;
  }) => void;
}

const CATEGORIES = [
  'Performance',
  'Acoustic Piano',
  'Electric Piano',
  'Organ',
  'Synth',
  'Strings & Pad',
  'Lead',
  'Bass',
  'Worship',
  'Custom',
];

export const SavePresetModal: React.FC<SavePresetModalProps> = ({
  isOpen,
  program,
  programsCount,
  onClose,
  onSave,
}) => {
  const [name, setName] = useState(program.name);
  const [category, setCategory] = useState(program.category || 'Performance');
  const [favorite, setFavorite] = useState(program.favorite === true);
  const [saveAsNew, setSaveAsNew] = useState(false);

  useEffect(() => {
    if (isOpen) {
      const isInit = program.id === 'INIT' || programsCount === 0;
      setName(program.id === 'INIT' ? '' : program.name);
      setCategory(program.category || 'Performance');
      setFavorite(program.favorite === true);
      setSaveAsNew(isInit);
    }
  }, [isOpen, program, programsCount]);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const finalName = name.trim() || 'Preset Sem Nome';
    onSave({
      name: finalName,
      category,
      favorite,
      saveAsNew,
    });
  };

  const layers = program.layers;
  const activeLayers = [
    { label: 'Organ A', enabled: layers.organA.enabled, desc: layers.organA.organ?.model || 'B3' },
    { label: 'Organ B', enabled: layers.organB.enabled, desc: layers.organB.organ?.model || 'B3' },
    {
      label: 'Piano A',
      enabled: layers.pianoA.enabled,
      desc: layers.pianoA.customInstrument?.name || layers.pianoA.piano?.model || 'Grand Imperial',
    },
    {
      label: 'Piano B',
      enabled: layers.pianoB.enabled,
      desc: layers.pianoB.customInstrument?.name || layers.pianoB.piano?.model || 'Upright',
    },
    {
      label: 'Synth A',
      enabled: layers.synthA.enabled,
      desc: layers.synthA.customInstrument?.name || layers.synthA.synth?.waveform || 'Saw',
    },
    {
      label: 'Synth B',
      enabled: layers.synthB.enabled,
      desc: layers.synthB.customInstrument?.name || layers.synthB.synth?.waveform || 'Square',
    },
    {
      label: 'Synth C',
      enabled: layers.synthC.enabled,
      desc: layers.synthC.customInstrument?.name || layers.synthC.synth?.waveform || 'Supersaw',
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-[#14161C] border border-[#8F1A22]/60 rounded-lg shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 bg-[#0F1015] border-b border-[#252833] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Save className="w-4 h-4 text-[#FF707A]" />
            <span className="text-sm font-sans font-bold text-white tracking-wide uppercase">
              Salvar Preset / Renomear Programa
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-zinc-400 hover:text-white rounded hover:bg-white/5 cursor-pointer"
            aria-label="Fechar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* Preset Name Field */}
          <div>
            <label className="block text-[11px] font-sans font-semibold text-[#A8B2C4] uppercase tracking-wider mb-1.5">
              Nome do Preset (como aparecerá na tela OLED e banco):
            </label>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex: Worship Pad + Grand Piano"
              maxLength={32}
              className="w-full h-10 px-3 bg-[#1C1F28] text-white font-sans text-sm font-semibold rounded-[4px] border border-[#353A49] focus:outline-none focus:border-[#C42B36] focus:ring-1 focus:ring-[#C42B36] placeholder-zinc-500 transition-colors"
            />
            <span className="text-[10px] text-zinc-500 mt-1 block">
              Máximo de 32 caracteres. Visível no visor OLED central e na grade de favoritos.
            </span>
          </div>

          {/* Category & Favorite Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div>
              <label className="block text-[11px] font-sans font-semibold text-[#A8B2C4] uppercase tracking-wider mb-1.5">
                Categoria:
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full h-9 px-3 bg-[#1C1F28] text-zinc-200 text-xs font-sans font-medium rounded-[4px] border border-[#353A49] focus:outline-none focus:border-[#C42B36] cursor-pointer"
              >
                {CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-sans font-semibold text-[#A8B2C4] uppercase tracking-wider mb-1.5">
                Favoritos:
              </label>
              <button
                type="button"
                onClick={() => setFavorite((v) => !v)}
                className={`w-full h-9 px-3 rounded-[4px] border flex items-center justify-center gap-2 text-xs font-sans font-semibold transition-colors cursor-pointer ${
                  favorite
                    ? 'bg-[#2B2313] border-[#735216] text-[#FFD066]'
                    : 'bg-[#1C1F28] border-[#353A49] text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Star className={`w-3.5 h-3.5 ${favorite ? 'fill-[#FFD066]' : ''}`} />
                {favorite ? 'Marcado nos Favoritos' : 'Não favoritado'}
              </button>
            </div>
          </div>

          {/* Target Slot Option */}
          <div className="bg-[#101217] p-3 rounded-[5px] border border-[#222530] space-y-2">
            <span className="text-[11px] font-sans font-semibold text-[#A8B2C4] uppercase tracking-wider block">
              Destino do Salvamento:
            </span>
            <div className="flex flex-col sm:flex-row gap-2">
              <label
                className={`flex-1 flex items-center gap-2.5 p-2.5 rounded-[4px] border cursor-pointer transition-colors ${
                  !saveAsNew
                    ? 'bg-[#29171A] border-[#8F1A22] text-white'
                    : 'bg-[#181A22] border-[#292C38] text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <input
                  type="radio"
                  name="saveDestination"
                  checked={!saveAsNew}
                  onChange={() => setSaveAsNew(false)}
                  className="sr-only"
                />
                <span className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center ${
                  !saveAsNew ? 'border-[#C42B36] bg-[#C42B36]' : 'border-zinc-500'
                }`}>
                  {!saveAsNew && <Check className="w-2.5 h-2.5 text-white" />}
                </span>
                <span className="text-xs font-sans">
                  Atualizar Slot Ativo (<strong className="text-zinc-200">{program.id}</strong>)
                </span>
              </label>

              <label
                className={`flex-1 flex items-center gap-2.5 p-2.5 rounded-[4px] border cursor-pointer transition-colors ${
                  saveAsNew
                    ? 'bg-[#29171A] border-[#8F1A22] text-white'
                    : 'bg-[#181A22] border-[#292C38] text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <input
                  type="radio"
                  name="saveDestination"
                  checked={saveAsNew}
                  onChange={() => setSaveAsNew(true)}
                  className="sr-only"
                />
                <span className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center ${
                  saveAsNew ? 'border-[#C42B36] bg-[#C42B36]' : 'border-zinc-500'
                }`}>
                  {saveAsNew && <Check className="w-2.5 h-2.5 text-white" />}
                </span>
                <span className="text-xs font-sans">
                  Criar Novo Preset (Slot {programsCount + 1})
                </span>
              </label>
            </div>
          </div>

          {/* Active Channels Summary */}
          <div className="bg-[#0E1015] p-3 rounded-[5px] border border-[#1E212B]">
            <div className="flex items-center gap-1.5 text-[11px] font-sans font-semibold text-[#7D8699] uppercase tracking-wider mb-2">
              <Layers className="w-3.5 h-3.5 text-[#C42B36]" />
              <span>Canais Contemplados no Preset (Todos os 7 motores):</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[10px] font-mono">
              {activeLayers.map((lay) => (
                <div
                  key={lay.label}
                  className={`p-1.5 rounded border ${
                    lay.enabled
                      ? 'bg-[#1D212B] border-[#363B4D] text-[#DCE1EB]'
                      : 'bg-[#121319] border-[#1C1E26] text-zinc-500 opacity-60'
                  }`}
                >
                  <div className="font-bold flex items-center justify-between">
                    <span>{lay.label}</span>
                    <span className={`text-[9px] px-1 rounded ${
                      lay.enabled ? 'bg-[#8F1A22] text-white' : 'bg-zinc-800 text-zinc-500'
                    }`}>
                      {lay.enabled ? 'ON' : 'OFF'}
                    </span>
                  </div>
                  <div className="truncate text-[9px] text-zinc-400 mt-0.5">{lay.desc}</div>
                </div>
              ))}
            </div>
            <div className="mt-2 text-[10px] font-sans text-zinc-400 flex items-center gap-1">
              <Music className="w-3 h-3 text-[#FFB020]" />
              <span>Inclui também: Posições de Drawbar, Samples carregados (.npno / .sf2), Splits e Rack FX.</span>
            </div>
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 text-xs font-sans font-semibold text-zinc-300 hover:text-white bg-[#1C1F28] border border-[#2D313D] rounded-[4px] hover:bg-[#252936] cursor-pointer transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="h-9 px-5 text-xs font-sans font-bold tracking-wider uppercase text-white bg-[#8F1A22] border border-[#C42B36] rounded-[4px] hover:bg-[#A9202A] shadow-md shadow-[#8F1A22]/20 cursor-pointer transition-colors flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" />
              {saveAsNew ? 'Salvar Novo Preset' : 'Salvar Alterações'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
