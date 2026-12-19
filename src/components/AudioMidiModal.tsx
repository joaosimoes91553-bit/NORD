import React, { useMemo, useRef, useState } from 'react';
import {
  Activity,
  AudioLines,
  Download,
  RefreshCw,
  Search,
  Sliders,
  Trash2,
  Upload,
  Usb,
  Volume2,
  X,
} from 'lucide-react';
import { MidiRoutingMode, SplitCrossfade, StageProgram } from '../types/synth';
import {
  ALL_MIDI_CONTROLS,
  AudioDiagnostics,
  AudioSettings,
  MIDI_CONTROL_BY_ID,
  MidiControlBehavior,
  MidiControlSection,
  MidiEventLog,
  MidiMapping,
  MidiMessageType,
  VelocityCurve,
  formatMidiMappingBadge,
} from '../types/midiAudio';
import { SplitRouterPanel } from './SplitRouterPanel';

export interface MediaAudioDevice {
  deviceId: string;
  label: string;
  driverType?: 'WASAPI' | 'ASIO' | 'USB_ANDROID' | 'ANDROID';
  isAsio4All?: boolean;
  dllPath?: string;
  verified?: boolean;
}

interface AudioMidiModalProps {
  program: StageProgram;
  audioActive: boolean;
  audioSettings: AudioSettings;
  audioDiagnostics: AudioDiagnostics;
  audioOutputs: MediaAudioDevice[];
  midiSupported: boolean;
  midiBackend?: string;
  midiInputs: string[];
  midiOutputs: string[];
  selectedMidiInput: string;
  midiMappings: MidiMapping[];
  midiLearnActive: boolean;
  armedControlId: string | null;
  midiLogs: MidiEventLog[];
  onStartAudio: () => void;
  onUpdateAudioSettings: (patch: Partial<AudioSettings>) => void;
  onRefreshAudioDevices: (requestPermission?: boolean) => void;
  onPickOutputDevice?: () => void;
  onOpenAsioControlPanel?: () => void;
  onPlayTestTone: (channel?: 'stereo' | 'left' | 'right') => void;
  onRefreshMidiDevices: () => void;
  onSelectMidiInput: (name: string) => void;
  onChangeMidiRouting: (mode: MidiRoutingMode) => void;
  onChangeSplitPoint: (index: 0 | 1 | 2, midiNote: number) => void;
  onChangeCrossfade: (cf: SplitCrossfade) => void;
  onToggleMidiLearn: () => void;
  onArmControl: (controlId: string | null) => void;
  onUpsertMapping: (mapping: MidiMapping) => void;
  onRemoveMapping: (controlId: string) => void;
  onResetDefaultMappings: () => void;
  onClearAllMappings: () => void;
  onImportMappings: (imported: MidiMapping[]) => void;
  onClearLogs: () => void;
}

type ModalTab = 'audio' | 'midi-map' | 'routing';

const SECTIONS: Array<'Todas' | MidiControlSection> = [
  'Todas',
  'Performance',
  'Organ',
  'Piano',
  'Program',
  'Synth',
  'Effects',
];

export const AudioMidiModal: React.FC<AudioMidiModalProps> = ({
  program,
  audioActive,
  audioSettings,
  audioDiagnostics,
  audioOutputs,
  midiSupported,
  midiBackend = 'Web MIDI',
  midiInputs,
  midiOutputs,
  selectedMidiInput,
  midiMappings,
  midiLearnActive,
  armedControlId,
  midiLogs,
  onStartAudio,
  onUpdateAudioSettings,
  onRefreshAudioDevices,
  onPickOutputDevice,
  onOpenAsioControlPanel,
  onPlayTestTone,
  onRefreshMidiDevices,
  onSelectMidiInput,
  onChangeMidiRouting,
  onChangeSplitPoint,
  onChangeCrossfade,
  onToggleMidiLearn,
  onArmControl,
  onUpsertMapping,
  onRemoveMapping,
  onResetDefaultMappings,
  onClearAllMappings,
  onImportMappings,
  onClearLogs,
}) => {
  const [tab, setTab] = useState<ModalTab>('audio');
  const [search, setSearch] = useState('');
  const [sectionFilter, setSectionFilter] = useState<'Todas' | MidiControlSection>('Todas');
  const [onlyMapped, setOnlyMapped] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const mappingByControlId = useMemo(
    () => new Map(midiMappings.map((m) => [m.controlId, m])),
    [midiMappings]
  );

  const filteredControls = useMemo(() => {
    const q = search.trim().toLowerCase();
    return ALL_MIDI_CONTROLS.filter((c) => {
      if (sectionFilter !== 'Todas' && c.section !== sectionFilter) return false;
      if (onlyMapped && !mappingByControlId.has(c.id)) return false;
      if (!q) return true;
      return (
        c.label.toLowerCase().includes(q) ||
        c.id.toLowerCase().includes(q) ||
        c.section.toLowerCase().includes(q)
      );
    });
  }, [search, sectionFilter, onlyMapped, mappingByControlId]);

  const handleExportMappings = () => {
    const blob = new Blob([JSON.stringify(midiMappings, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'nord-stage4-midi-map.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text()) as MidiMapping[];
      if (Array.isArray(parsed)) {
        onImportMappings(parsed.filter((m) => Boolean(m && typeof m.controlId === 'string')));
      }
    } catch {
      // Ignore invalid JSON file
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div className="space-y-4 text-xs text-zinc-200">
      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#272A35] pb-3">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setTab('audio')}
            className={`px-3 py-1.5 rounded font-mono text-[11px] flex items-center gap-1.5 border cursor-pointer ${
              tab === 'audio'
                ? 'bg-[#8F1922] border-[#D6393F] text-white'
                : 'bg-[#101116] border-[#292C36] text-zinc-300 hover:bg-[#1B1E26]'
            }`}
          >
            <AudioLines className="w-3.5 h-3.5" />
            Placa de Áudio & Driver
          </button>

          <button
            type="button"
            onClick={() => setTab('midi-map')}
            className={`px-3 py-1.5 rounded font-mono text-[11px] flex items-center gap-1.5 border cursor-pointer ${
              tab === 'midi-map'
                ? 'bg-[#8F1922] border-[#D6393F] text-white'
                : 'bg-[#101116] border-[#292C36] text-zinc-300 hover:bg-[#1B1E26]'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            Mapeamento MIDI ({midiMappings.length}/{ALL_MIDI_CONTROLS.length})
          </button>

          <button
            type="button"
            onClick={() => setTab('routing')}
            className={`px-3 py-1.5 rounded font-mono text-[11px] flex items-center gap-1.5 border cursor-pointer ${
              tab === 'routing'
                ? 'bg-[#8F1922] border-[#D6393F] text-white'
                : 'bg-[#101116] border-[#292C36] text-zinc-300 hover:bg-[#1B1E26]'
            }`}
          >
            <Usb className="w-3.5 h-3.5" />
            Portas MIDI, Splits & Monitor
          </button>
        </div>

        <div className="flex items-center gap-2 font-mono text-[11px]">
          <span
            className={`px-2 py-0.5 rounded border ${
              audioActive
                ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-300'
                : 'bg-zinc-900 border-zinc-700 text-zinc-400'
            }`}
          >
            Áudio: {audioActive ? `${audioDiagnostics.actualSampleRate} Hz` : 'Standby'}
          </span>
          <span
            className={`px-2 py-0.5 rounded border ${
              midiBackend.includes('Nativo')
                ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-300'
                : 'bg-zinc-900 border-zinc-700 text-zinc-300'
            }`}
          >
            MIDI ({midiBackend}): {midiInputs.length}
          </span>
        </div>
      </div>

      {/* TAB 1: AUDIO INTERFACE & LATENCY */}
      {tab === 'audio' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-7 bg-[#101116] border border-[#272A35] rounded-md p-4 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-mono font-bold text-[#FF6B74] flex items-center gap-2">
                <Volume2 className="w-4 h-4" />
                DISPOSITIVO DE SAÍDA (PLACA DE ÁUDIO)
              </h3>
              <div className="flex items-center gap-1.5">
                {!audioActive && (
                  <button
                    type="button"
                    onClick={onStartAudio}
                    className="px-2.5 py-1 rounded bg-[#8F1922] border border-[#D6393F] text-white font-mono text-[11px] cursor-pointer"
                  >
                    Ativar Áudio
                  </button>
                )}
                {onOpenAsioControlPanel && audioSettings.outputDeviceId.startsWith('asio:') && (
                  <button
                    type="button"
                    onClick={onOpenAsioControlPanel}
                    className="px-2.5 py-1 rounded bg-[#231910] border border-[#C98B2E]/60 text-[#FFD06B] hover:bg-[#312214] font-mono text-[11px] cursor-pointer"
                    title="Abrir painel de configuração do driver ASIO"
                  >
                    Painel ASIO
                  </button>
                )}
                {onPickOutputDevice && (
                  <button
                    type="button"
                    onClick={onPickOutputDevice}
                    className="px-2.5 py-1 rounded bg-[#181B23] border border-[#2E323F] text-zinc-200 hover:bg-[#222631] font-mono text-[11px] cursor-pointer"
                    title="Abrir seletor de saída de áudio do navegador"
                  >
                    Escolher Saída
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onRefreshAudioDevices(true)}
                  className="px-2.5 py-1 rounded bg-[#181B23] border border-[#2E323F] text-zinc-200 hover:bg-[#222631] font-mono text-[11px] flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  Detectar Placas
                </button>
              </div>
            </div>

            <div className="space-y-3">
              <label className="flex flex-col gap-1">
                <span className="text-zinc-400">
                  Saída de Áudio (
                  {audioDiagnostics.androidUsbDeviceName
                    ? `USB Áudio Android ativo: ${audioDiagnostics.androidUsbDeviceName}`
                    : audioDiagnostics.asioDriverName
                      ? audioDiagnostics.asioStreamingActive
                        ? `ASIO direto ativo: ${audioDiagnostics.asioDriverName}`
                        : `ASIO detectado: ${audioDiagnostics.asioDriverName} · Alto-falantes WASAPI`
                      : audioDiagnostics.sinkIdSupported
                        ? 'setSinkId ativo'
                        : 'Padrão do sistema'}
                  )
                </span>
                <select
                  value={
                    audioOutputs.some((d) => d.deviceId === audioSettings.outputDeviceId)
                      ? audioSettings.outputDeviceId
                      : 'default'
                  }
                  onChange={(e) => onUpdateAudioSettings({ outputDeviceId: e.target.value })}
                  className="h-8 px-2.5 bg-[#161820] border border-[#2F3340] rounded text-zinc-100 font-mono"
                >
                  <option value="default">
                    {audioDiagnostics.androidUsbDeviceName
                      ? `Padrão Automático Android (USB: ${audioDiagnostics.androidUsbDeviceName})`
                      : 'Saída Padrão do Sistema (USB / Alto-falantes)'}
                  </option>
                  {audioOutputs.map((dev) => (
                    <option key={dev.deviceId} value={dev.deviceId}>
                      {dev.driverType === 'ASIO'
                        ? `[ASIO] ${dev.label}`
                        : dev.driverType === 'USB_ANDROID'
                          ? `[USB ÁUDIO] ${dev.label}`
                          : dev.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="bg-[#151820] border border-[#252834] rounded px-3 py-2 text-[11px] text-zinc-300 leading-relaxed space-y-1">
                {audioDiagnostics.state === 'suspended' && (
                  <p className="text-rose-300">
                    AudioContext suspenso pelo sistema/navegador — clique em <strong className="text-white">Ativar Áudio</strong> acima para liberar o som.
                  </p>
                )}
                {audioDiagnostics.androidUsbDeviceName ? (
                  <p className="text-emerald-300">
                    Placa de áudio USB reconhecida automaticamente:{' '}
                    <strong className="text-white">{audioDiagnostics.androidUsbDeviceName}</strong>{' '}
                    {audioDiagnostics.androidDirectUsbActive ? (
                      <>
                        · <strong className="text-white">Modo USB Direto ativo</strong>
                        {audioDiagnostics.androidBufferFrames
                          ? ` (${audioDiagnostics.androidBufferFrames} samples`
                          : ''}
                        {audioDiagnostics.androidUsbLatencyMs
                          ? ` / ~${audioDiagnostics.androidUsbLatencyMs} ms)`
                          : audioDiagnostics.androidBufferFrames
                            ? ')'
                            : ''}
                      </>
                    ) : (
                      <>
                        (roteamento nativo Android <span className="font-mono text-white">USAGE_MEDIA</span> ativo).
                      </>
                    )}
                  </p>
                ) : audioDiagnostics.asioDriverName ? (
                  audioDiagnostics.asioStreamingActive ? (
                    <p className="text-emerald-300">
                      Streaming PCM ASIO direto ativo para{' '}
                      <strong className="text-white">{audioDiagnostics.asioDriverName}</strong>.
                    </p>
                  ) : (
                    <p className="text-emerald-300">
                      Driver <strong className="text-white">{audioDiagnostics.asioDriverName}</strong> reconhecido. Sem o módulo nativo <span className="font-mono text-white">naudiodon</span> instalado, o áudio permanece roteado pelos <strong className="text-white">alto-falantes padrão (WASAPI)</strong> para não silenciar a saída.
                    </p>
                  )
                ) : audioDiagnostics.desktopRuntime ? (
                  <p className="text-amber-300">
                    Modo desktop/local ativo: execute <span className="font-mono text-white">npm run asio:bridge</span> no Windows (ou conecte o host Electron/Tauri) para detectar o <strong className="text-white">ASIO4ALL</strong> automaticamente no registro.
                  </p>
                ) : (
                  <>
                    {audioOutputs.length === 0 && (
                      <p className="text-amber-300">
                        Nenhuma placa adicional listada ainda — toque em <strong className="text-white">Detectar Placas</strong> para atualizar as saídas de áudio.
                      </p>
                    )}
                    <p className="text-zinc-400">
                      <strong className="text-zinc-200">Placa USB / MIDI OTG:</strong> no Android (APK), interfaces de áudio e controladores MIDI USB são reconhecidos automaticamente ao conectar o cabo OTG, com driver de baixa latência direto. No PC desktop, o <span className="font-mono text-zinc-200">ASIO4ALL</span> é detectado automaticamente.
                    </p>
                  </>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <label className="flex flex-col gap-1">
                  <span className="text-zinc-400">Taxa de Amostragem</span>
                  <select
                    value={audioSettings.sampleRate}
                    onChange={(e) => onUpdateAudioSettings({ sampleRate: Number(e.target.value) })}
                    className="h-8 px-2.5 bg-[#161820] border border-[#2F3340] rounded text-zinc-100 font-mono"
                  >
                    <option value={0}>Auto (Hardware)</option>
                    <option value={44100}>44.1 kHz</option>
                    <option value={48000}>48.0 kHz</option>
                    <option value={96000}>96.0 kHz</option>
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-zinc-400">Tamanho do Buffer</span>
                  <select
                    value={audioSettings.bufferSize ?? 0}
                    onChange={(e) => onUpdateAudioSettings({ bufferSize: Number(e.target.value) })}
                    className="h-8 px-2.5 bg-[#161820] border border-[#2F3340] rounded text-zinc-100 font-mono"
                  >
                    <option value={0}>Auto (Baixa Latência)</option>
                    <option value={64}>64 samples (~1.3 ms)</option>
                    <option value={128}>128 samples (~2.7 ms)</option>
                    <option value={256}>256 samples (~5.3 ms)</option>
                    <option value={512}>512 samples (~10.7 ms)</option>
                    <option value={1024}>1024 samples (~21.3 ms)</option>
                  </select>
                </label>

                <label className="flex flex-col gap-1 col-span-2 sm:col-span-1">
                  <span className="text-zinc-400">Modo de Latência</span>
                  <select
                    value={audioSettings.latencyMode}
                    onChange={(e) =>
                      onUpdateAudioSettings({
                        latencyMode: e.target.value as AudioContextLatencyCategory,
                      })
                    }
                    className="h-8 px-2.5 bg-[#161820] border border-[#2F3340] rounded text-zinc-100 font-mono"
                  >
                    <option value="interactive">Interactive (Ultra-Baixa)</option>
                    <option value="balanced">Balanced (Estável)</option>
                    <option value="playback">Playback (Buffer Alto)</option>
                  </select>
                </label>
              </div>

              <div className="flex items-center justify-between gap-2 bg-[#151820] border border-[#252834] rounded px-3 py-2">
                <div className="space-y-0.5">
                  <div className="font-mono text-[11px] text-zinc-200 font-semibold">
                    Driver USB Direto (Baixa Latência)
                  </div>
                  <div className="text-[10px] text-zinc-400">
                    Envia o áudio em PCM direto para a placa USB com prioridade máxima, reduzindo a latência no Android.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateAudioSettings({ usbDirectMode: audioSettings.usbDirectMode === false })
                  }
                  className={`h-8 px-3 shrink-0 rounded border font-mono text-[11px] font-bold cursor-pointer ${
                    audioSettings.usbDirectMode !== false
                      ? 'bg-[#6E171E] border-[#C82934] text-white'
                      : 'bg-[#161820] border-[#2F3340] text-zinc-400'
                  }`}
                >
                  {audioSettings.usbDirectMode !== false ? 'ATIVO' : 'OFF'}
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1">
                  <span className="text-zinc-400">
                    Master Trim ({audioSettings.masterTrimDb > 0 ? `+${audioSettings.masterTrimDb}` : audioSettings.masterTrimDb} dB)
                  </span>
                  <input
                    type="range"
                    min={-24}
                    max={6}
                    step={0.5}
                    value={audioSettings.masterTrimDb}
                    onChange={(e) => onUpdateAudioSettings({ masterTrimDb: Number(e.target.value) })}
                    className="accent-[#D92632] cursor-pointer"
                  />
                </label>

                <div className="flex items-end gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateAudioSettings({
                        stereoMode: audioSettings.stereoMode === 'Stereo' ? 'Mono' : 'Stereo',
                      })
                    }
                    className="flex-1 h-8 rounded bg-[#161820] border border-[#2F3340] font-mono text-zinc-100 hover:bg-[#20232D] cursor-pointer"
                  >
                    Modo: {audioSettings.stereoMode}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateAudioSettings({ limiterEnabled: !audioSettings.limiterEnabled })
                    }
                    className={`flex-1 h-8 rounded border font-mono cursor-pointer ${
                      audioSettings.limiterEnabled
                        ? 'bg-[#6E171E] border-[#C82934] text-white'
                        : 'bg-[#161820] border-[#2F3340] text-zinc-400'
                    }`}
                  >
                    Limiter: {audioSettings.limiterEnabled ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="lg:col-span-5 bg-[#101116] border border-[#272A35] rounded-md p-4 space-y-4">
            <h3 className="font-mono font-bold text-[#FF6B74]">EXPRESSÃO & TESTE DE SAÍDA</h3>

            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1">
                <span className="text-zinc-400">Curva de Velocity</span>
                <select
                  value={audioSettings.velocityCurve}
                  onChange={(e) =>
                    onUpdateAudioSettings({ velocityCurve: e.target.value as VelocityCurve })
                  }
                  className="h-8 px-2.5 bg-[#161820] border border-[#2F3340] rounded text-zinc-100 font-mono"
                >
                  <option value="Linear">Linear</option>
                  <option value="Soft">Soft</option>
                  <option value="Hard">Hard</option>
                  <option value="Fixed">Fixed (100)</option>
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-zinc-400">Pitch Bend (±{audioSettings.pitchBendRange} st)</span>
                <input
                  type="range"
                  min={1}
                  max={24}
                  step={1}
                  value={audioSettings.pitchBendRange}
                  onChange={(e) =>
                    onUpdateAudioSettings({ pitchBendRange: Number(e.target.value) })
                  }
                  className="accent-[#D92632] cursor-pointer mt-2"
                />
              </label>
            </div>

            <div className="bg-[#151820] border border-[#252834] rounded p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono text-zinc-300">Controles do Controlador MIDI</span>
                <span className="text-[9px] font-mono text-zinc-500">Detecção automática</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateAudioSettings({ disableModWheel: !audioSettings.disableModWheel })
                  }
                  className={`h-8 px-2 rounded border font-mono text-[10px] font-bold tracking-wide cursor-pointer transition-colors ${
                    audioSettings.disableModWheel
                      ? 'bg-[#6E171E] border-[#E53E49] text-white'
                      : 'bg-[#1D202A] border-[#323645] text-zinc-100 hover:border-[#4A5066]'
                  }`}
                >
                  Modulation (CC 1): {audioSettings.disableModWheel ? 'DESATIVADO' : 'ATIVO'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateAudioSettings({ disablePitchBend: !audioSettings.disablePitchBend })
                  }
                  className={`h-8 px-2 rounded border font-mono text-[10px] font-bold tracking-wide cursor-pointer transition-colors ${
                    audioSettings.disablePitchBend
                      ? 'bg-[#6E171E] border-[#E53E49] text-white'
                      : 'bg-[#1D202A] border-[#323645] text-zinc-100 hover:border-[#4A5066]'
                  }`}
                >
                  Pitch Bend (PB): {audioSettings.disablePitchBend ? 'DESATIVADO' : 'ATIVO'}
                </button>
              </div>
              <p className="text-[10px] text-zinc-500 leading-snug">
                Ignora automaticamente o CC 1 (Modulation), o Pitch Bend e qualquer mapeamento ligado às rodas, zerando o valor na hora.
              </p>
            </div>

            <div className="bg-[#151820] border border-[#252834] rounded p-3 space-y-2">
              <div className="text-[11px] font-mono text-zinc-400">Teste de Sinal na Placa</div>
              <div className="grid grid-cols-3 gap-2">
                {(['stereo', 'left', 'right'] as const).map((ch) => (
                  <button
                    key={ch}
                    type="button"
                    onClick={() => onPlayTestTone(ch)}
                    className="h-7 rounded bg-[#1D202A] border border-[#323645] hover:border-[#D6393F] text-zinc-100 font-mono uppercase text-[10px] cursor-pointer"
                  >
                    {ch === 'stereo' ? 'Estéreo L+R' : ch === 'left' ? 'Canal L' : 'Canal R'}
                  </button>
                ))}
              </div>
            </div>

            <div className="bg-[#151820] border border-[#252834] rounded p-3 grid grid-cols-2 gap-y-1.5 text-[11px] font-mono">
              <span className="text-zinc-400">Estado AudioContext:</span>
              <span className="text-zinc-100 text-right">{audioDiagnostics.state}</span>
              <span className="text-zinc-400">Sample Rate Real:</span>
              <span className="text-zinc-100 text-right">{audioDiagnostics.actualSampleRate} Hz</span>
              <span className="text-zinc-400">Latência Base / Saída:</span>
              <span className="text-zinc-100 text-right">
                {audioDiagnostics.baseLatencyMs} / {audioDiagnostics.outputLatencyMs} ms
              </span>
              {audioDiagnostics.androidDirectUsbActive ? (
                <>
                  <span className="text-zinc-400">Stream USB Direto:</span>
                  <span className="text-emerald-300 text-right">
                    {audioDiagnostics.androidBufferFrames ?? 0} smp (~{audioDiagnostics.androidUsbLatencyMs ?? 0} ms)
                  </span>
                </>
              ) : audioDiagnostics.androidLowLatency || audioDiagnostics.androidProAudio ? (
                <>
                  <span className="text-zinc-400">Recursos Android:</span>
                  <span className="text-emerald-300 text-right">
                    {[
                      audioDiagnostics.androidProAudio ? 'Pro Audio' : null,
                      audioDiagnostics.androidLowLatency ? 'Low Latency' : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </>
              ) : null}
              <span className="text-zinc-400">Canais Máx.:</span>
              <span className="text-zinc-100 text-right">{audioDiagnostics.maxChannelCount} ch</span>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: 147 MIDI LEARN MAPPING TABLE */}
      {tab === 'midi-map' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-[#101116] border border-[#272A35] rounded-md p-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onToggleMidiLearn}
                className={`px-3 h-8 rounded font-mono font-bold border cursor-pointer ${
                  midiLearnActive
                    ? 'bg-[#33220B] border-[#FFB020] text-[#FFB020]'
                    : 'bg-[#171A22] border-[#2E323E] text-zinc-200 hover:text-white'
                }`}
              >
                {midiLearnActive ? 'MIDI LEARN ATIVO' : 'ATIVAR MIDI LEARN'}
              </button>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Buscar controle (drawbar, cutoff...)"
                  className="h-8 pl-8 pr-2.5 w-60 bg-[#161820] border border-[#2E323D] rounded text-zinc-100 placeholder:text-zinc-500"
                />
              </div>

              <select
                value={sectionFilter}
                onChange={(e) =>
                  setSectionFilter(e.target.value as 'Todas' | MidiControlSection)
                }
                className="h-8 px-2.5 bg-[#161820] border border-[#2E323D] rounded text-zinc-200 font-mono"
              >
                {SECTIONS.map((s) => (
                  <option key={s} value={s}>
                    Seção: {s}
                  </option>
                ))}
              </select>

              <label className="flex items-center gap-1.5 text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyMapped}
                  onChange={(e) => setOnlyMapped(e.target.checked)}
                  className="accent-[#D92632]"
                />
                <span>Só mapeados</span>
              </label>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onResetDefaultMappings}
                className="h-8 px-2.5 rounded bg-[#161820] border border-[#2E323D] text-zinc-200 hover:bg-[#20232D] font-mono cursor-pointer"
              >
                Padrão Nord
              </button>
              <button
                type="button"
                onClick={onClearAllMappings}
                className="h-8 px-2.5 rounded bg-[#161820] border border-[#2E323D] text-rose-300 hover:bg-[#2A151A] font-mono cursor-pointer"
              >
                Limpar
              </button>
              <button
                type="button"
                onClick={handleExportMappings}
                className="h-8 px-2.5 rounded bg-[#161820] border border-[#2E323D] text-zinc-200 hover:bg-[#20232D] font-mono flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3 h-3" />
                Exportar
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="h-8 px-2.5 rounded bg-[#161820] border border-[#2E323D] text-zinc-200 hover:bg-[#20232D] font-mono flex items-center gap-1 cursor-pointer"
              >
                <Upload className="w-3 h-3" />
                Importar
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleImportFile}
                className="hidden"
              />
            </div>
          </div>

          <div className="max-h-[340px] overflow-y-auto border border-[#272A35] rounded-md bg-[#101116] divide-y divide-[#1E212B]">
            {filteredControls.map((ctrl) => {
              const m = mappingByControlId.get(ctrl.id);
              const isArmed = armedControlId === ctrl.id;
              return (
                <div
                  key={ctrl.id}
                  className={`px-3 py-2 flex flex-wrap items-center justify-between gap-2 ${
                    isArmed ? 'bg-[#2C1E0B]' : 'hover:bg-[#151821]'
                  }`}
                >
                  <div className="min-w-[210px]">
                    <div className="font-mono font-semibold text-zinc-100">{ctrl.label}</div>
                    <div className="text-[10px] font-mono text-zinc-500">
                      {ctrl.section} · {ctrl.id}
                    </div>
                  </div>

                  {m ? (
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                      <select
                        value={m.msgType}
                        onChange={(e) =>
                          onUpsertMapping({ ...m, msgType: e.target.value as MidiMessageType })
                        }
                        className="h-7 px-1.5 bg-[#181B23] border border-[#2F3340] rounded text-zinc-200"
                      >
                        <option value="cc">CC</option>
                        <option value="note">Note</option>
                        <option value="pb">PitchBend</option>
                        <option value="pc">PC</option>
                      </select>
                      <input
                        type="number"
                        min={0}
                        max={127}
                        value={m.number}
                        disabled={m.msgType === 'pb'}
                        onChange={(e) =>
                          onUpsertMapping({
                            ...m,
                            number: Math.max(0, Math.min(127, Number(e.target.value) || 0)),
                          })
                        }
                        className="h-7 w-14 px-1.5 bg-[#181B23] border border-[#2F3340] rounded text-zinc-100"
                        title="Número CC/Note"
                      />
                      <select
                        value={m.channel}
                        onChange={(e) =>
                          onUpsertMapping({ ...m, channel: Number(e.target.value) })
                        }
                        className="h-7 px-1.5 bg-[#181B23] border border-[#2F3340] rounded text-zinc-200"
                      >
                        <option value={0}>Omni</option>
                        {Array.from({ length: 16 }, (_, i) => i + 1).map((ch) => (
                          <option key={ch} value={ch}>
                            Ch {ch}
                          </option>
                        ))}
                      </select>
                      <select
                        value={m.behavior}
                        onChange={(e) =>
                          onUpsertMapping({
                            ...m,
                            behavior: e.target.value as MidiControlBehavior,
                          })
                        }
                        className="h-7 px-1.5 bg-[#181B23] border border-[#2F3340] rounded text-zinc-200"
                      >
                        <option value="absolute">Absoluto</option>
                        <option value="relative">Relativo</option>
                        <option value="toggle">Toggle</option>
                        <option value="momentary">Momentâneo</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => onUpsertMapping({ ...m, invert: !m.invert })}
                        className={`h-7 px-2 rounded border cursor-pointer ${
                          m.invert
                            ? 'bg-[#6E171E] border-[#C82934] text-white'
                            : 'bg-[#181B23] border-[#2F3340] text-zinc-400'
                        }`}
                      >
                        Inv
                      </button>
                      <span className="px-2 text-[10px] text-cyan-300">
                        {formatMidiMappingBadge(m)}
                      </span>
                    </div>
                  ) : (
                    <span className="text-[11px] font-mono text-zinc-500">Não mapeado</span>
                  )}

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onArmControl(isArmed ? null : ctrl.id)}
                      className={`h-7 px-2.5 rounded font-mono text-[11px] border cursor-pointer ${
                        isArmed
                          ? 'bg-[#FFB020] text-zinc-950 border-[#FFB020] font-bold'
                          : 'bg-[#181B23] border-[#2F3340] text-zinc-200 hover:border-[#FFB020]'
                      }`}
                    >
                      {isArmed ? 'Aguardando MIDI...' : 'Aprender'}
                    </button>
                    {m && (
                      <button
                        type="button"
                        onClick={() => onRemoveMapping(ctrl.id)}
                        className="h-7 w-7 flex items-center justify-center rounded bg-[#181B23] border border-[#2F3340] text-rose-400 hover:bg-[#2A151A] cursor-pointer"
                        title="Remover mapeamento"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 3: MIDI PORTS, SPLITS & EVENT LOG */}
      {tab === 'routing' && (
        <div className="space-y-4">
          <div className="bg-[#101116] border border-[#272A35] rounded-md p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-mono font-bold text-[#FF6B74]">PORTAS MIDI & HARDWARE</h3>
              <button
                type="button"
                onClick={onRefreshMidiDevices}
                className="px-2.5 py-1 rounded bg-[#181B23] border border-[#2E323F] text-zinc-200 hover:bg-[#222631] font-mono text-[11px] flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                Atualizar Portas
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <label className="flex flex-col gap-1">
                <span className="text-zinc-400">Canal Global</span>
                <select
                  value={audioSettings.globalMidiChannel}
                  onChange={(e) =>
                    onUpdateAudioSettings({ globalMidiChannel: Number(e.target.value) })
                  }
                  className="h-8 px-2 bg-[#161820] border border-[#2F3340] rounded text-zinc-100 font-mono"
                >
                  <option value={0}>Omni (Todos 1–16)</option>
                  {Array.from({ length: 16 }, (_, i) => i + 1).map((ch) => (
                    <option key={ch} value={ch}>
                      Canal {ch}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-zinc-400">Polaridade Sustain</span>
                <select
                  value={audioSettings.sustainPolarity}
                  onChange={(e) =>
                    onUpdateAudioSettings({
                      sustainPolarity: e.target.value as 'Normal' | 'Inverted',
                    })
                  }
                  className="h-8 px-2 bg-[#161820] border border-[#2F3340] rounded text-zinc-100 font-mono"
                >
                  <option value="Normal">Normal (CC64 ≥ 64)</option>
                  <option value="Inverted">Invertido</option>
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-zinc-400">Saída MIDI Thru</span>
                <select
                  value={audioSettings.midiOutputId}
                  onChange={(e) => onUpdateAudioSettings({ midiOutputId: e.target.value })}
                  className="h-8 px-2 bg-[#161820] border border-[#2F3340] rounded text-zinc-100 font-mono"
                >
                  <option value="none">Desativado</option>
                  {midiOutputs.map((out) => (
                    <option key={out} value={out}>
                      {out}
                    </option>
                  ))}
                </select>
              </label>

              <div className="flex items-end gap-2">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateAudioSettings({
                      acceptProgramChange: !audioSettings.acceptProgramChange,
                    })
                  }
                  className={`flex-1 h-8 rounded border font-mono text-[11px] cursor-pointer ${
                    audioSettings.acceptProgramChange
                      ? 'bg-[#6E171E] border-[#C82934] text-white'
                      : 'bg-[#161820] border-[#2F3340] text-zinc-400'
                  }`}
                >
                  PC: {audioSettings.acceptProgramChange ? 'ON' : 'OFF'}
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateAudioSettings({ midiThru: !audioSettings.midiThru })}
                  className={`flex-1 h-8 rounded border font-mono text-[11px] cursor-pointer ${
                    audioSettings.midiThru
                      ? 'bg-[#6E171E] border-[#C82934] text-white'
                      : 'bg-[#161820] border-[#2F3340] text-zinc-400'
                  }`}
                >
                  Thru: {audioSettings.midiThru ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>
          </div>

          <SplitRouterPanel
            program={program}
            midiInputs={midiInputs}
            selectedMidiInput={selectedMidiInput}
            midiSupported={midiSupported}
            onSelectMidiInput={onSelectMidiInput}
            onChangeMidiRouting={onChangeMidiRouting}
            onChangeSplitPoint={onChangeSplitPoint}
            onChangeCrossfade={onChangeCrossfade}
          />

          <div className="bg-[#101116] border border-[#272A35] rounded-md p-4 space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="font-mono font-bold text-[#FF6B74] flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5" />
                MONITOR DE EVENTOS MIDI
              </h3>
              <button
                type="button"
                onClick={onClearLogs}
                className="px-2 py-1 rounded bg-[#181B23] border border-[#2E323F] text-zinc-300 hover:text-white font-mono text-[10px] flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                Limpar Log
              </button>
            </div>
            <div className="max-h-36 overflow-y-auto font-mono text-[11px] bg-[#0B0C10] border border-[#1E212B] rounded p-2 space-y-1">
              {midiLogs.length === 0 ? (
                <div className="text-zinc-500">Nenhum evento MIDI recebido ainda...</div>
              ) : (
                midiLogs.map((log) => (
                  <div key={log.id} className="flex items-center justify-between gap-2 text-zinc-300">
                    <span>
                      <span className="text-zinc-500">{log.timestamp}</span> [{log.deviceName} · Ch{log.channel}]{' '}
                      <span className="text-white">{log.summary}</span>
                    </span>
                    {log.matchedControl && (
                      <span className="text-amber-300">→ {MIDI_CONTROL_BY_ID[log.matchedControl]?.label ?? log.matchedControl}</span>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
