import React, { useEffect, useRef, useState } from 'react';
import { FolderOpen, FileAudio2, Trash2, Volume2, AlertCircle, CheckCircle2, Play } from 'lucide-react';
import { LayerConfig, LayerId, LayerZone, StageProgram } from '../types/synth';
import { StageAudioEngine } from '../audio/StageAudioEngine';
import { ChannelLibraryState } from '../audio/sampleLibrary';
import { ParsedInstrumentPreset } from '../audio/sampleFormats';

const CHANNEL_ZONES: LayerZone[] = [
  'All',
  'Zone1',
  'Zone2',
  'Zone3',
  'Zone4',
  'Zone1-2',
  'Zone2-3',
  'Zone3-4',
];

interface ChannelBanksPanelProps {
  program: StageProgram;
  audioEngine: StageAudioEngine;
  onUpdateLayer: (id: LayerId, patch: Partial<LayerConfig>) => void;
  onApplyNordHint: (layerId: LayerId, preset: ParsedInstrumentPreset) => void;
  onImportNs4pProgram?: (program: StageProgram, refs?: string[]) => void;
}

interface ChannelMeta {
  id: LayerId;
  module: 'ORGAN' | 'PIANO' | 'SYNTH';
  channelName: string;
  suggestion: string;
  accent: string;
}

const CHANNEL_GROUPS: Array<{ title: string; subtitle: string; items: ChannelMeta[] }> = [
  {
    title: 'MÓDULO DE ORGAN',
    subtitle: 'Canais A e B independentes · .sf2, .sf3, .sfz, .npno',
    items: [
      { id: 'organA', module: 'ORGAN', channelName: 'Canal A', suggestion: 'B3 / Organ Principal', accent: '#F0A63C' },
      { id: 'organB', module: 'ORGAN', channelName: 'Canal B', suggestion: 'Vox / Farfisa / Pipe', accent: '#F0A63C' },
    ],
  },
  {
    title: 'MÓDULO DE PIANO',
    subtitle: 'Canal A (ex. Pianos Acústicos) e Canal B (ex. Pianos Elétricos & Outros)',
    items: [
      { id: 'pianoA', module: 'PIANO', channelName: 'Canal A', suggestion: 'Pianos Acústicos', accent: '#2FD0B8' },
      { id: 'pianoB', module: 'PIANO', channelName: 'Canal B', suggestion: 'Pianos Elétricos / Outros', accent: '#2FD0B8' },
    ],
  },
  {
    title: 'MÓDULO DE SYNTH',
    subtitle: '3 Canais independentes: A (Synth), B (Strings) e C (Lead)',
    items: [
      { id: 'synthA', module: 'SYNTH', channelName: 'Canal A', suggestion: 'Synth / Pads', accent: '#9A87FF' },
      { id: 'synthB', module: 'SYNTH', channelName: 'Canal B', suggestion: 'Strings / Orquestra', accent: '#9A87FF' },
      { id: 'synthC', module: 'SYNTH', channelName: 'Canal C', suggestion: 'Lead / Solo', accent: '#9A87FF' },
    ],
  },
];

const ACCEPTED_EXTENSIONS =
  '.sf2,.sf3,.sfz,.npno,.nsmp4,.nsmp3,.nsmp,.ns4p,.ns4,.wav,.ogg,.flac,.mp3,.aif,.aiff';

const isAndroidOrTouchPicker = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  if (/Android/i.test(navigator.userAgent)) return true;
  if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches) {
    return true;
  }
  return false;
};

export const ChannelBanksPanel: React.FC<ChannelBanksPanelProps> = ({
  program,
  audioEngine,
  onUpdateLayer,
  onApplyNordHint,
  onImportNs4pProgram,
}) => {
  const [, setVersion] = useState(0);
  const [loadingLayer, setLoadingLayer] = useState<LayerId | null>(null);
  const [previewMsg, setPreviewMsg] = useState<Partial<Record<LayerId, { ok: boolean; text: string }>>>({});
  const fileInputsRef = useRef<Partial<Record<LayerId, HTMLInputElement | null>>>({});
  const folderInputsRef = useRef<Partial<Record<LayerId, HTMLInputElement | null>>>({});

  useEffect(() => {
    return audioEngine.sampleLibrary.subscribe(() => setVersion((v) => v + 1));
  }, [audioEngine]);

  const syncActivePresetToLayer = (layerId: LayerId, preset: ParsedInstrumentPreset | null) => {
    if (!preset) {
      onUpdateLayer(layerId, { customInstrument: null });
      return;
    }
    if (preset.ns4pProgram && onImportNs4pProgram) {
      onImportNs4pProgram(preset.ns4pProgram, preset.ns4pRefs);
      return;
    }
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
    if (!preset.isPlayableSample && preset.nordFallbackHint) {
      onApplyNordHint(layerId, preset);
    }
  };

  const handleLoadFiles = async (layerId: LayerId, fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setLoadingLayer(layerId);
    try {
      await audioEngine.ensureStarted().catch(() => false);
      const ctx = audioEngine.getContext();
      const st = await audioEngine.sampleLibrary.loadFilesForChannel(layerId, files, ctx, false);
      const active =
        st.presets.find((p) => p.id === st.activePresetId) ?? st.presets[0] ?? null;
      syncActivePresetToLayer(layerId, active);
    } finally {
      setLoadingLayer(null);
    }
  };

  const handleSelectPreset = async (layerId: LayerId, presetId: string) => {
    await audioEngine.ensureStarted().catch(() => false);
    const ctx = audioEngine.getContext();
    const chosen = audioEngine.sampleLibrary.selectPreset(layerId, presetId, ctx);
    syncActivePresetToLayer(layerId, chosen);
  };

  const handleClear = (layerId: LayerId) => {
    audioEngine.sampleLibrary.clearChannel(layerId);
    onUpdateLayer(layerId, { customInstrument: null });
    setPreviewMsg((prev) => ({ ...prev, [layerId]: undefined }));
  };

  const handleTestChannel = async (layerId: LayerId) => {
    const res = await audioEngine.playChannelPreview(layerId, 60);
    setPreviewMsg((prev) => ({
      ...prev,
      [layerId]: res.ok
        ? { ok: true, text: 'Nota Dó 4 reproduzida com sucesso neste canal!' }
        : { ok: false, text: res.reason ?? 'Sem áudio neste canal.' },
    }));
  };

  const renderChannelCard = (meta: ChannelMeta) => {
    const layer = program.layers[meta.id];
    const libState: ChannelLibraryState = audioEngine.sampleLibrary.getChannelState(meta.id);
    const activePreset =
      libState.presets.find((p) => p.id === libState.activePresetId) ?? null;
    const isLoading = loadingLayer === meta.id;

    return (
      <div
        key={meta.id}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (e.dataTransfer.files?.length) {
            void handleLoadFiles(meta.id, e.dataTransfer.files);
          }
        }}
        className="bg-[#0F1218] border border-[#262B38] rounded-md p-3.5 space-y-3"
      >
        {/* Top Row: Channel Identity + ON/OFF + Volume Fader */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className="px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase tracking-wider text-zinc-950 shrink-0"
              style={{ backgroundColor: meta.accent }}
            >
              {meta.module} {meta.channelName.replace('Canal ', '')}
            </span>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-zinc-100 truncate">
                {meta.channelName} · <span className="text-zinc-400 font-normal">{meta.suggestion}</span>
              </div>
              {libState.folderName && (
                <div className="text-[10px] font-mono text-zinc-500 truncate">
                  Pasta: {libState.folderName}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <select
              aria-label={`Zona ${meta.module} ${meta.channelName}`}
              value={layer.zone}
              onChange={(e) => onUpdateLayer(meta.id, { zone: e.target.value as LayerZone })}
              className="h-7 px-1.5 bg-[#151821] border border-[#2C3140] rounded text-[10px] font-mono text-zinc-200 focus:outline-none focus:border-[#D92632] cursor-pointer"
              title="Zona de Split deste canal (All = 88 teclas)"
            >
              {CHANNEL_ZONES.map((z) => (
                <option key={z} value={z}>
                  {z === 'All' ? 'Zona: All' : z}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1.5 text-[11px] font-mono text-zinc-300">
              <Volume2 className="w-3.5 h-3.5 text-zinc-400" />
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={layer.level}
                aria-label={`Volume ${meta.module} ${meta.channelName}`}
                onChange={(e) => onUpdateLayer(meta.id, { level: Number(e.target.value) })}
                className="w-20 accent-[#D92632] cursor-pointer"
              />
              <span className="w-8 text-right tabular-nums">{Math.round(layer.level * 100)}%</span>
            </div>

            <button
              type="button"
              onClick={() => onUpdateLayer(meta.id, { enabled: !layer.enabled })}
              className={`px-2.5 py-1 rounded text-[11px] font-mono font-bold border cursor-pointer ${
                layer.enabled
                  ? 'bg-emerald-700/80 border-emerald-500 text-white'
                  : 'bg-[#171920] border-[#2C2F3A] text-zinc-400'
              }`}
            >
              {layer.enabled ? 'ON' : 'OFF'}
            </button>
          </div>
        </div>

        {/* Folder & File Loaders */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isLoading}
            onClick={() => {
              void audioEngine.ensureStarted().catch(() => false);
              if (isAndroidOrTouchPicker()) {
                fileInputsRef.current[meta.id]?.click();
              } else {
                folderInputsRef.current[meta.id]?.click();
              }
            }}
            className="h-7 px-2.5 text-[11px] font-medium bg-[#1C212C] hover:bg-[#272E3D] border border-[#323A4B] text-zinc-100 rounded flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <FolderOpen className="w-3.5 h-3.5 text-amber-400" />
            <span>{isLoading ? 'Carregando...' : 'Carregar Pasta'}</span>
          </button>

          <button
            type="button"
            disabled={isLoading}
            onClick={() => {
              void audioEngine.ensureStarted().catch(() => false);
              fileInputsRef.current[meta.id]?.click();
            }}
            className="h-7 px-2.5 text-[11px] font-medium bg-[#191C24] hover:bg-[#232834] border border-[#2E3442] text-zinc-200 rounded flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <FileAudio2 className="w-3.5 h-3.5 text-sky-400" />
            <span>Carregar Arquivo(s)</span>
          </button>

          <button
            type="button"
            onClick={() => void handleTestChannel(meta.id)}
            title="Testar saída de áudio deste canal tocando Dó 4"
            className="h-7 px-2.5 text-[11px] font-mono font-semibold bg-[#13221C] hover:bg-[#193026] border border-emerald-700/70 text-emerald-300 rounded flex items-center gap-1 cursor-pointer"
          >
            <Play className="w-3 h-3 fill-current" />
            <span>Testar</span>
          </button>

          {libState.presets.length > 0 && (
            <button
              type="button"
              onClick={() => handleClear(meta.id)}
              title={meta.module === 'ORGAN' ? 'Voltar ao Organ nativo B3/Vox/Farfisa' : 'Limpar timbres carregados deste canal'}
              className="h-7 px-2 text-[11px] font-mono bg-[#1A1416] hover:bg-[#2D181C] border border-[#47252B] text-rose-300 rounded flex items-center gap-1 cursor-pointer ml-auto"
            >
              <Trash2 className="w-3 h-3" />
              <span>Limpar</span>
            </button>
          )}

          {/* Hidden Folder Picker */}
          <input
            ref={(el) => {
              folderInputsRef.current[meta.id] = el;
            }}
            type="file"
            multiple
            {...({
              webkitdirectory: '',
              directory: '',
            } as React.InputHTMLAttributes<HTMLInputElement>)}
            className="hidden"
            onChange={(e) => {
              const input = e.currentTarget;
              if (input.files?.length) {
                void handleLoadFiles(meta.id, input.files).finally(() => {
                  input.value = '';
                });
              }
            }}
          />

          {/* Hidden Multi-File Picker */}
          <input
            ref={(el) => {
              fileInputsRef.current[meta.id] = el;
            }}
            type="file"
            multiple
            accept={isAndroidOrTouchPicker() ? undefined : ACCEPTED_EXTENSIONS}
            className="hidden"
            onChange={(e) => {
              const input = e.currentTarget;
              if (input.files?.length) {
                void handleLoadFiles(meta.id, input.files).finally(() => {
                  input.value = '';
                });
              }
            }}
          />
        </div>

        {/* Preset / Timbre Selector or Empty Drop Hint */}
        {libState.presets.length > 0 ? (
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <select
                value={libState.activePresetId ?? ''}
                onChange={(e) => void handleSelectPreset(meta.id, e.target.value)}
                aria-label={`Timbre carregado em ${meta.module} ${meta.channelName}`}
                className="flex-1 h-8 px-2.5 bg-[#090B0E] border border-[#2C3342] rounded text-xs font-mono text-zinc-100 focus:outline-none focus:border-[#D92632] cursor-pointer"
              >
                {libState.presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    [{p.format.toUpperCase()}] {p.presetName}
                    {p.isPlayableSample
                      ? ` (${p.zones.length} zonas)`
                      : p.nsmpBank
                        ? ` (${p.nsmpBank.index.audioChunkCount > 0 ? `${p.nsmpBank.index.audioChunkCount} amostras` : `${p.zones.length} zonas`} · sem decoder)`
                        : ' (Mapeado)'}
                  </option>
                ))}
              </select>
            </div>

            {activePreset && (
              <>
                <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                  <span
                    className={`flex items-center gap-1.5 truncate ${
                      activePreset.isPlayableSample ? 'text-emerald-400' : 'text-rose-300'
                    }`}
                  >
                    {activePreset.isPlayableSample ? (
                      <CheckCircle2 className="w-3 h-3 shrink-0" />
                    ) : (
                      <AlertCircle className="w-3 h-3 shrink-0" />
                    )}
                    <span className="truncate">
                      {activePreset.npnoBank
                        ? `Nord Piano v${activePreset.npnoBank.index.libraryVersion} (${activePreset.npnoBank.index.channels === 2 ? 'Estéreo' : 'Mono'} · 35002 Hz · ${activePreset.zones.length} strokes · ${activePreset.npnoBank.isStreamed ? `${Math.round(activePreset.npnoBank.fileSizeBytes / (1024 * 1024))} MB Streaming` : 'IndexedDB'})`
                        : activePreset.isPlayableSample && activePreset.nsmpBank
                          ? `Nord Sample ${activePreset.nsmpBank.index.layout} (${activePreset.nsmpBank.index.channels === 2 ? 'Estéreo' : 'Mono'} · ${activePreset.nsmpBank.index.sampleRate} Hz · ${activePreset.zones.length} zonas · Decoder 0x18006B0D0)`
                          : activePreset.isPlayableSample
                            ? `Áudio multi-sample ativo no módulo · ${activePreset.fileName} (${activePreset.zones.length} zonas)`
                            : activePreset.nsmpBank
                              ? `Contêiner ${activePreset.nsmpBank.index.layout} reconhecido (${activePreset.nsmpBank.index.channels === 2 ? 'Estéreo' : 'Mono'} · ${activePreset.nsmpBank.index.sampleRate} Hz · ${activePreset.nsmpBank.index.audioChunkCount} amostras${activePreset.nsmpBank.index.totalCompressedBlocks > 0 ? ` · ${activePreset.nsmpBank.index.totalCompressedBlocks} blocos` : ''})`
                              : meta.module === 'ORGAN'
                                ? `Metadados ${activePreset.format.toUpperCase()} + motor nativo Organ · ${activePreset.fileName}`
                                : `SEM ÁUDIO PCM · ${activePreset.format.toUpperCase()} proprietário Nord`}
                    </span>
                  </span>
                  <span className="text-zinc-500 shrink-0">{libState.presets.length} timbres</span>
                </div>

                {!activePreset.isPlayableSample && meta.module !== 'ORGAN' && (
                  <div className="text-[10px] leading-relaxed text-amber-200 bg-[#2A1518] border border-[#7A2A35] rounded px-2.5 py-2">
                    <span className="font-bold text-rose-300">
                      {activePreset.nsmpBank ? 'CONTÊINER RECONHECIDO (CALIBRAÇÃO DO PREDITOR):' : 'SEM ÁUDIO PCM:'}
                    </span>{' '}
                    {activePreset.nsmpBank ? (
                      <>
                        {activePreset.nsmpBank.index.codecNote} Para áudio garantido agora, use{' '}
                        <span className="font-mono text-emerald-300">.NPNO (v4/v5/v6), .SF2, .SF3, .SFZ (pasta com .WAV/.OGG) ou .WAV/.OGG/.FLAC</span>.
                      </>
                    ) : (
                      <>
                        Arquivos <span className="font-mono">.NSMP / .NSMP3 / .NSMP4</span> aguardam calibração do preditor. Para áudio real neste canal, carregue{' '}
                        <span className="font-mono text-emerald-300">.NPNO (v4/v5/v6), .SF2, .SF3, .SFZ (pasta com .WAV/.OGG) ou .WAV/.OGG/.FLAC</span>.
                      </>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="text-[11px] text-zinc-500 bg-[#0A0C10] border border-dashed border-[#222734] rounded px-2.5 py-2">
            {layer.customInstrument ? (
              <span className="text-amber-300 font-mono">
                Ref. salva: [{layer.customInstrument.format.toUpperCase()}] {layer.customInstrument.name} — selecione a pasta/arquivo novamente nesta sessão para tocar o áudio.
              </span>
            ) : meta.module === 'ORGAN' ? (
              <span>
                Motor nativo Organ ativo (<span className="font-mono text-amber-300">B3 / Vox / Farfisa / Pipe</span>) · Opcional: carregue{' '}
                <span className="font-mono text-zinc-400">.sf2, .sf3, .sfz, .npno, .nsmp3, .nsmp4</span>
              </span>
            ) : (
              <span>
                Canal vazio (sons nativos removidos) · Arraste ou carregue pasta com{' '}
                <span className="font-mono text-zinc-400">.sf2, .sf3, .sfz, .wav, .npno, .nsmp3, .nsmp4</span>
              </span>
            )}
          </div>
        )}

        {previewMsg[meta.id] && (
          <div
            className={`text-[10px] font-mono rounded px-2.5 py-1.5 border ${
              previewMsg[meta.id]?.ok
                ? 'bg-[#0F241B] border-emerald-700/60 text-emerald-300'
                : 'bg-[#2A1518] border-[#7A2A35] text-rose-200'
            }`}
          >
            {previewMsg[meta.id]?.text}
          </div>
        )}

        {libState.warnings.length > 0 && (
          <div className="text-[11px] text-amber-300 bg-[#241B0D] border border-[#593E14] rounded px-2.5 py-1.5 flex items-start gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
            <span>{libState.warnings[0]}</span>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      <div className="bg-[#0B0E14] border border-[#242B3A] rounded-md px-3.5 py-2.5 text-[11px] text-zinc-300 flex flex-wrap items-center justify-between gap-2">
        <span>
          Cada canal (<span className="font-mono text-amber-300">Organ A/B</span>,{' '}
          <span className="font-mono text-teal-300">Piano A/B</span>,{' '}
          <span className="font-mono text-violet-300">Synth A/B/C</span>) possui pasta, volume e navegação própria direto nos encoders e OLEDs do painel. Somente <span className="font-mono text-amber-300">Organ</span> mantém som nativo.
        </span>
        <span className="font-mono text-[10px] text-zinc-400">
          Sem limite de tamanho · .NPNO (v4/v5/v6) · .NSMP/.NSMP3/.NSMP4 (decoder 0x18006B0D0) · .SF2 · .SF3 · .SFZ · .WAV/.OGG/.FLAC
        </span>
      </div>

      {CHANNEL_GROUPS.map((group) => (
        <div key={group.title} className="bg-[#101116] border border-[#272A35] rounded-md p-4 space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[#222632] pb-2">
            <h3 className="text-xs font-mono font-bold text-[#FF6B74]">{group.title}</h3>
            <span className="text-[11px] text-zinc-400">{group.subtitle}</span>
          </div>
          <div className={`grid grid-cols-1 ${group.items.length === 3 ? 'lg:grid-cols-3' : 'md:grid-cols-2'} gap-3`}>
            {group.items.map(renderChannelCard)}
          </div>
        </div>
      ))}
    </div>
  );
};
