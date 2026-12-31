import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import {
  FACTORY_PROGRAMS,
  NATIVE_FACTORY_PROGRAM_IDS,
  cloneProgram,
  createEmptyProgram,
} from './data/factoryPrograms';
import { StageAudioEngine } from './audio/StageAudioEngine';
import {
  discoverNativeAsioDevices,
  ensureLocalAsioBridge,
  isAsioSinkId,
  isDesktopOrLocalRuntime,
  makeAsioSinkId,
  openNativeAsioControlPanel,
  pickPreferredAsioDevice,
  selectNativeAsioDevice,
  subscribeAsioBridgeReady,
  subscribeNativeAsioDeviceChanges,
} from './audio/asioBridge';
import {
  discoverNativeAndroidAudioDevices,
  ensureNativeAndroidMediaRouting,
  getNativeAndroidMidiStatus,
  hasNativeAndroidUsbMidi,
  isAndroidRuntime,
  isAndroidSinkId,
  makeAndroidSinkId,
  parseAndroidSinkDeviceId,
  sendNativeAndroidMidiOutput,
  startNativeDirectUsbStream,
  stopNativeDirectUsbStream,
  subscribeNativeAndroidAudioChanges,
  subscribeNativeAndroidMidiDevices,
  subscribeNativeAndroidMidiMessages,
} from './audio/androidAudioBridge';
import {
  ALL_LAYER_IDS,
  FxRackParams,
  LayerConfig,
  LayerId,
  MidiRoutingMode,
  OrganParams,
  PianoParams,
  SplitCrossfade,
  StageProgram,
  SynthParams,
  cloneFxRack,
  getLayerFx,
} from './types/synth';
import { ActiveModal, TopBar } from './components/TopBar';
import { BayFocusMode, NdMatrixPanel } from './components/NdMatrixPanel';
import { BottomBar, PanelViewPreset } from './components/BottomBar';
import { AudioMidiModal, MediaAudioDevice } from './components/AudioMidiModal';
import { Ns4ToolkitPanel } from './components/Ns4ToolkitPanel';
import { BankDrawerTab, ProgramBankGrid } from './components/ProgramBankGrid';
import { InternalLibraryBrowser } from './components/InternalLibraryBrowser';
import { SplitRouterPanel } from './components/SplitRouterPanel';
import { ChannelBanksPanel } from './components/ChannelBanksPanel';
import { SavePresetModal } from './components/SavePresetModal';
import {
  ParsedInstrumentPreset,
  createAudioFilePreset,
  parseNpnoFile,
  parseNsmpFile,
  parseSfzFile,
  parseSoundFontFile,
} from './audio/sampleFormats';
import {
  InternalLibraryEntry,
  LibraryCategoryId,
  NATIVE_ORGAN_LIBRARY_ENTRIES,
  discoverAutoLibrary,
  importFilesToInternalLibrary,
  indexFilesFromWebInput,
  linkInternalLibraryFolder,
  matchLibraryEntriesForNs4p,
  openDesktopLibraryFolder,
  pickAndImportElectronFiles,
  readInternalLibraryEntryFile,
  removeImportedLibraryEntry,
} from './audio/internalLibrary';
import {
  parseNs4pBytesToProgramAsync,
} from './utils/ns4Inspector';
import {
  ButtonStyleMode,
  PanelColorTheme,
  isValidPanelColorTheme,
} from './utils/nordThemePlate';
import {
  AudioDiagnostics,
  AudioSettings,
  DEFAULT_AUDIO_SETTINGS,
  DEFAULT_MIDI_MAPPINGS,
  MIDI_CONTROL_BY_ID,
  MidiControlBehavior,
  MidiEventLog,
  MidiMapping,
  MidiMessageType,
  formatMidiMappingBadge,
} from './types/midiAudio';
import {
  buildMidiMappingIndex,
  lookupMidiMappings,
  shouldProbeWindowsAsioBridge,
} from './utils/performanceHelpers';

const PROGRAMS_STORAGE_KEY = 'nd_stage4_programs_v4';
const FAVS_CLEARED_KEY = 'nd_stage4_favs_cleared_v1';
const NATIVE_PROGRAMS_CLEARED_KEY = 'nd_stage4_native_cleared_v1';
const ORGAN_DEFAULT_OFF_KEY = 'nd_stage4_organ_off_v1';
const AUDIO_CLEAN_MIGRATED_KEY = 'nd_stage4_audio_clean_v1';
const FULL_RANGE_ZONES_MIGRATED_KEY = 'nd_stage4_full_zones_v1';
const AUDIO_SETTINGS_KEY = 'nd_stage4_audio_settings_v1';
const MIDI_MAP_STORAGE_KEY = 'nd_stage4_midi_map_v1';

export default function App() {
  const [programs, setPrograms] = useState<StageProgram[]>(() => {
    const needsNativeClear = (() => {
      try {
        return !localStorage.getItem(NATIVE_PROGRAMS_CLEARED_KEY);
      } catch {
        return false;
      }
    })();
    const needsFavClear = (() => {
      try {
        return !localStorage.getItem(FAVS_CLEARED_KEY);
      } catch {
        return false;
      }
    })();
    const needsOrganDefaultOff = (() => {
      try {
        return !localStorage.getItem(ORGAN_DEFAULT_OFF_KEY);
      } catch {
        return false;
      }
    })();
    const needsAudioCleanMigration = (() => {
      try {
        return !localStorage.getItem(AUDIO_CLEAN_MIGRATED_KEY);
      } catch {
        return false;
      }
    })();
    const needsFullRangeZonesMigration = (() => {
      try {
        return !localStorage.getItem(FULL_RANGE_ZONES_MIGRATED_KEY);
      } catch {
        return false;
      }
    })();

    let loaded: StageProgram[] | null = null;
    try {
      const raw = localStorage.getItem(PROGRAMS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as StageProgram[];
        if (Array.isArray(parsed)) {
          loaded = parsed.map((p) => cloneProgram(p));
        }
      }
    } catch {
      // Ignore storage errors
    }

    let baseList = loaded ?? FACTORY_PROGRAMS.map((p) => cloneProgram(p));
    let changed = false;

    if (needsNativeClear) {
      baseList = baseList.filter((p) => !NATIVE_FACTORY_PROGRAM_IDS.has(p.id));
      changed = true;
    }

    if (needsFavClear) {
      baseList = baseList.map((p) => ({ ...p, favorite: false }));
      changed = true;
    }

    if (needsOrganDefaultOff) {
      baseList = baseList.map((p) => ({
        ...p,
        layers: {
          ...p.layers,
          organA: { ...p.layers.organA, enabled: false },
          organB: { ...p.layers.organB, enabled: false },
        },
      }));
      changed = true;
    }

    if (needsAudioCleanMigration) {
      const cleanFxRack = (fx: FxRackParams): FxRackParams => {
        const hasLegacyTwinDrive =
          fx.ampEq.enabled &&
          fx.ampEq.model === 'Twin' &&
          Math.abs((fx.ampEq.drive ?? 0) - 0.25) < 0.02;
        if (!hasLegacyTwinDrive) return fx;
        return {
          ...fx,
          ampEq: { ...fx.ampEq, enabled: false, drive: 0 },
        };
      };

      baseList = baseList.map((p) => {
        const hasLegacyComp = p.masterCompRatio >= 2.8 && p.masterCompThreshold <= -18;
        const nextLayers = { ...p.layers };
        for (const lid of ALL_LAYER_IDS) {
          const layer = nextLayers[lid];
          if (!layer) continue;
          const nextPiano =
            layer.piano && layer.piano.dynComp === 2
              ? { ...layer.piano, dynComp: 0 }
              : layer.piano;
          nextLayers[lid] = {
            ...layer,
            piano: nextPiano,
          };
        }
        let nextLayerFx = p.layerFx;
        if (p.layerFx) {
          const cleaned = { ...p.layerFx };
          for (const lid of ALL_LAYER_IDS) {
            if (cleaned[lid]) {
              cleaned[lid] = cleanFxRack(cleaned[lid]);
            }
          }
          nextLayerFx = cleaned;
        }
        return {
          ...p,
          masterLevel: p.masterLevel > 0.88 ? 0.78 : p.masterLevel,
          masterCompRatio: hasLegacyComp ? 1.0 : p.masterCompRatio,
          masterCompThreshold: hasLegacyComp ? -6 : p.masterCompThreshold,
          fx: cleanFxRack(p.fx),
          layerFx: nextLayerFx,
          layers: nextLayers,
        };
      });
      changed = true;
    }

    if (needsFullRangeZonesMigration) {
      baseList = baseList.map((p) => {
        const nextLayers = { ...p.layers };
        for (const lid of ALL_LAYER_IDS) {
          const layer = nextLayers[lid];
          if (!layer) continue;
          if (layer.zone !== 'All') {
            nextLayers[lid] = { ...layer, zone: 'All' };
          }
        }
        return { ...p, layers: nextLayers };
      });
      changed = true;
    }

    if (changed) {
      try {
        localStorage.setItem(PROGRAMS_STORAGE_KEY, JSON.stringify(baseList));
        localStorage.setItem(NATIVE_PROGRAMS_CLEARED_KEY, '1');
        localStorage.setItem(FAVS_CLEARED_KEY, '1');
        localStorage.setItem(ORGAN_DEFAULT_OFF_KEY, '1');
        localStorage.setItem(AUDIO_CLEAN_MIGRATED_KEY, '1');
        localStorage.setItem(FULL_RANGE_ZONES_MIGRATED_KEY, '1');
      } catch {
        // Ignore storage errors
      }
    }
    return baseList;
  });
  const [selectedProgramId, setSelectedProgramId] = useState<string>(
    () => programs[0]?.id ?? 'INIT'
  );
  const [program, setProgram] = useState<StageProgram>(() =>
    programs[0] ? cloneProgram(programs[0]) : createEmptyProgram()
  );

  const [activeOrganLayer, setActiveOrganLayer] = useState<'organA' | 'organB'>('organA');
  const [activePianoLayer, setActivePianoLayer] = useState<'pianoA' | 'pianoB'>('pianoA');
  const [activeSynthLayer, setActiveSynthLayer] = useState<'synthA' | 'synthB' | 'synthC'>('synthA');
  const [fxFocusLayer, setFxFocusLayer] = useState<LayerId>(() => {
    const initial = programs[0];
    if (initial) {
      const enabled = ALL_LAYER_IDS.find((lid) => initial.layers[lid]?.enabled);
      if (enabled) return enabled;
    }
    return 'pianoA';
  });
  const [transposeSemitones, setTransposeSemitones] = useState(0);

  const [viewPreset, setViewPreset] = useState<PanelViewPreset>('complete');
  const [bayFocus, setBayFocus] = useState<BayFocusMode>('fit');
  const [buttonStyle, setButtonStyle] = useState<ButtonStyleMode>('nord');
  const [panelTheme, setPanelTheme] = useState<PanelColorTheme>(() => {
    try {
      const saved = localStorage.getItem('en_stage_iv_panel_theme');
      if (isValidPanelColorTheme(saved)) return saved;
    } catch {
      // Ignore storage errors
    }
    return 'nord-red';
  });
  const handleChangePanelTheme = useCallback((next: PanelColorTheme) => {
    setPanelTheme(next);
    try {
      localStorage.setItem('en_stage_iv_panel_theme', next);
    } catch {
      // Ignore storage errors
    }
  }, []);
  const [showKeybed, setShowKeybed] = useState(false);
  const [showPresetGrid, setShowPresetGrid] = useState(() =>
    typeof window === 'undefined' ? true : window.innerHeight >= 580 && window.innerWidth >= 768
  );
  const [drawerTab, setDrawerTab] = useState<BankDrawerTab>('library');
  const [libraryEntries, setLibraryEntries] = useState<InternalLibraryEntry[]>(
    NATIVE_ORGAN_LIBRARY_ENTRIES
  );
  const [libraryFolderLabel, setLibraryFolderLabel] = useState<string | null>(null);
  const [libraryScanning, setLibraryScanning] = useState(false);
  const [libraryLoadingId, setLibraryLoadingId] = useState<string | null>(null);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [activeModal, setActiveModal] = useState<ActiveModal>('none');
  const [isSaveModalOpen, setIsSaveModalOpen] = useState(false);
  const [zoomScale, setZoomScale] = useState(1.0);
  const [textScale, setTextScale] = useState(1.0);
  const [paramHint, setParamHint] = useState<string | null>(null);
  const lastPanelHintTsRef = useRef(0);
  const pendingPanelHintRef = useRef<string | null>(null);
  const panelHintTimerRef = useRef<number | null>(null);

  const handlePanelParamHint = useCallback((hint: string | null) => {
    if (hint === null) {
      if (panelHintTimerRef.current !== null) {
        window.clearTimeout(panelHintTimerRef.current);
        panelHintTimerRef.current = null;
      }
      pendingPanelHintRef.current = null;
      lastPanelHintTsRef.current = 0;
      setParamHint(null);
      return;
    }
    const now = performance.now();
    if (now - lastPanelHintTsRef.current >= 90) {
      lastPanelHintTsRef.current = now;
      if (panelHintTimerRef.current !== null) {
        window.clearTimeout(panelHintTimerRef.current);
        panelHintTimerRef.current = null;
      }
      pendingPanelHintRef.current = null;
      setParamHint((prev) => (prev === hint ? prev : hint));
      return;
    }
    pendingPanelHintRef.current = hint;
    if (panelHintTimerRef.current === null) {
      panelHintTimerRef.current = window.setTimeout(() => {
        panelHintTimerRef.current = null;
        lastPanelHintTsRef.current = performance.now();
        const queued = pendingPanelHintRef.current;
        pendingPanelHintRef.current = null;
        if (queued !== null) {
          setParamHint((prev) => (prev === queued ? prev : queued));
        }
      }, 90);
    }
  }, []);

  const [audioActive, setAudioActive] = useState(false);
  const audioActiveRef = useRef(false);
  audioActiveRef.current = audioActive;

  const [midiSupported, setMidiSupported] = useState(false);
  const [midiBackend, setMidiBackend] = useState<string>('Web MIDI');
  const [midiInputs, setMidiInputs] = useState<string[]>([]);
  const [midiOutputs, setMidiOutputs] = useState<string[]>([]);
  const [selectedMidiInput, setSelectedMidiInput] = useState<string>('all');
  const [midiRefreshToken, setMidiRefreshToken] = useState(0);

  const [audioSettings, setAudioSettings] = useState<AudioSettings>(() => {
    try {
      const raw = localStorage.getItem(AUDIO_SETTINGS_KEY);
      if (raw) {
        return { ...DEFAULT_AUDIO_SETTINGS, ...(JSON.parse(raw) as Partial<AudioSettings>) };
      }
    } catch {
      // Ignore
    }
    return DEFAULT_AUDIO_SETTINGS;
  });
  const [audioOutputs, setAudioOutputs] = useState<MediaAudioDevice[]>([]);
  const [audioDiagnostics, setAudioDiagnostics] = useState<AudioDiagnostics>({
    sinkIdSupported: false,
    actualSampleRate: 48000,
    baseLatencyMs: 0,
    outputLatencyMs: 0,
    maxChannelCount: 2,
    state: 'uninitialized',
  });

  const [midiMappings, setMidiMappings] = useState<MidiMapping[]>(() => {
    try {
      const raw = localStorage.getItem(MIDI_MAP_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as MidiMapping[];
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Ignore
    }
    return DEFAULT_MIDI_MAPPINGS;
  });
  const [midiLearnActive, setMidiLearnActive] = useState(false);
  const [armedMidiControlId, setArmedMidiControlId] = useState<string | null>(null);
  const [midiLogs, setMidiLogs] = useState<MidiEventLog[]>([]);

  const midiExecutorRef = useRef<
    ((
      controlId: string,
      normalizedValue: number,
      isTrigger: boolean,
      deltaSteps?: number,
      behavior?: MidiControlBehavior
    ) => void) | null
  >(null);
  const midiOutPortsRef = useRef<Map<string, MIDIOutput>>(new Map());
  const logSeqRef = useRef(1);
  const midiLogBufRef = useRef<MidiEventLog[]>([]);
  const activeNotesRef = useRef<Set<number>>(new Set());
  const activeNotesRafRef = useRef<number | null>(null);
  const activeNoteListenersRef = useRef<Set<(notes: Set<number>) => void>>(new Set());
  const prevCcValRef = useRef<Record<string, number>>({});
  const prevViewTrigTimeRef = useRef<Record<string, number>>({});
  const singleShotLearnRef = useRef(false);

  const engineRef = useRef<StageAudioEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new StageAudioEngine(program, audioSettings);
  }
  const programRef = useRef(program);
  programRef.current = program;
  const programsRef = useRef(programs);
  programsRef.current = programs;
  const selectedProgramIdRef = useRef(selectedProgramId);
  selectedProgramIdRef.current = selectedProgramId;
  const activePianoLayerRef = useRef(activePianoLayer);
  activePianoLayerRef.current = activePianoLayer;
  const fxFocusLayerRef = useRef(fxFocusLayer);
  fxFocusLayerRef.current = fxFocusLayer;
  const bayFocusRef = useRef(bayFocus);
  bayFocusRef.current = bayFocus;
  const viewPresetRef = useRef(viewPreset);
  viewPresetRef.current = viewPreset;

  const asioMetaRef = useRef<{
    driverName: string | null;
    bridgeSource: string | null;
    streamingActive: boolean;
  }>({
    driverName: null,
    bridgeSource: null,
    streamingActive: false,
  });
  const androidUsbNameRef = useRef<string | null>(null);
  const androidAudioMetaRef = useRef<{
    directActive: boolean;
    bufferFrames: number;
    estLatencyMs: number;
    lowLatency: boolean;
    proAudio: boolean;
    activeDeviceId: number | null;
  }>({
    directActive: false,
    bufferFrames: 0,
    estLatencyMs: 0,
    lowLatency: false,
    proAudio: false,
    activeDeviceId: null,
  });
  const audioSettingsRef = useRef(audioSettings);
  audioSettingsRef.current = audioSettings;

  const refreshDiagnostics = useCallback(() => {
    if (engineRef.current) {
      const diag = engineRef.current.getDiagnostics();
      setAudioDiagnostics({
        ...diag,
        asioDriverName: asioMetaRef.current.driverName,
        asioBridgeSource: asioMetaRef.current.bridgeSource,
        asioStreamingActive: Boolean(diag.asioStreamingActive || asioMetaRef.current.streamingActive),
        androidUsbDeviceName: androidUsbNameRef.current,
        androidDirectUsbActive: Boolean(androidAudioMetaRef.current.directActive && diag.asioStreamingActive),
        androidBufferFrames: androidAudioMetaRef.current.bufferFrames || undefined,
        androidUsbLatencyMs: androidAudioMetaRef.current.estLatencyMs || undefined,
        androidLowLatency: androidAudioMetaRef.current.lowLatency,
        androidProAudio: androidAudioMetaRef.current.proAudio,
      });
      setAudioActive(engineRef.current.isRunning());
    }
  }, []);

  const syncAndroidDirectUsb = useCallback(
    async (deviceId: number | undefined, settings: AudioSettings, hasUsb: boolean) => {
      if (!isAndroidRuntime() || !hasUsb || settings.usbDirectMode === false) {
        if (androidAudioMetaRef.current.directActive) {
          androidAudioMetaRef.current.directActive = false;
          androidAudioMetaRef.current.estLatencyMs = 0;
          engineRef.current?.configureNativeDirectStream(false);
          await stopNativeDirectUsbStream();
          refreshDiagnostics();
        }
        return;
      }
      const res = await startNativeDirectUsbStream({
        deviceId,
        sampleRate: settings.sampleRate,
        bufferFrames: settings.bufferSize,
      });
      if (res.ok && res.wsUrl) {
        androidAudioMetaRef.current = {
          directActive: true,
          bufferFrames: res.bufferFrames ?? 128,
          estLatencyMs: res.estimatedLatencyMs ?? 0,
          lowLatency: Boolean(res.lowLatency),
          proAudio: Boolean(res.proAudio),
          activeDeviceId: res.deviceId ?? deviceId ?? null,
        };
        if (res.deviceName) {
          androidUsbNameRef.current = res.deviceName;
        }
        engineRef.current?.setUsbAudioActive(true);
        engineRef.current?.configureNativeDirectStream(
          true,
          res.wsUrl,
          'int16',
          res.bufferFrames ?? 128
        );
        window.setTimeout(refreshDiagnostics, 260);
      } else {
        androidAudioMetaRef.current.directActive = false;
        androidAudioMetaRef.current.estLatencyMs = 0;
        engineRef.current?.configureNativeDirectStream(false);
      }
      refreshDiagnostics();
    },
    [refreshDiagnostics]
  );

  const refreshAudioDevices = useCallback(async (requestPermission = false) => {
    const md = navigator.mediaDevices as (MediaDevices & {
      selectAudioOutput?: (options?: { deviceId?: string }) => Promise<MediaDeviceInfo>;
    }) | undefined;
    const isAndroid = isAndroidRuntime();

    const electronPlatform = (window as Window & { electronAPI?: { platform?: string } }).electronAPI
      ?.platform;
    const shouldProbeAsio = shouldProbeWindowsAsioBridge({
      electronPlatform,
      navigatorPlatform: typeof navigator !== 'undefined' ? navigator.platform : '',
      isAndroid,
      isDesktopOrLocal: isDesktopOrLocalRuntime(),
    });

    const androidPromise = isAndroid
      ? discoverNativeAndroidAudioDevices()
      : Promise.resolve({ available: false, devices: [], activeUsb: null, hardwareInfo: null });
    const asioPromise = shouldProbeAsio
      ? discoverNativeAsioDevices()
      : Promise.resolve({
          isDesktopOrLocal: false,
          bridgeAvailable: false,
          bridgeSource: null,
          devices: [],
          activeDeviceId: null,
          streamingAvailable: false,
        });

    let webOuts: MediaAudioDevice[] = [];

    if (md?.enumerateDevices) {
      try {
        // NEVER invoke getUserMedia on Android: it puts AudioManager into MODE_IN_COMMUNICATION and mutes/distorts USB interfaces
        if (requestPermission && !isAndroid && md.getUserMedia) {
          try {
            const stream = await md.getUserMedia({ audio: true });
            stream.getTracks().forEach((t) => t.stop());
          } catch {
            // Permission declined or unavailable; still attempt enumerateDevices
          }
        }
        const devs = await md.enumerateDevices();
        const seen = new Set<string>();
        let unnamedIdx = 1;
        for (const d of devs) {
          if (d.kind !== 'audiooutput') continue;
          if (!d.deviceId || d.deviceId === 'default' || seen.has(d.deviceId)) continue;
          seen.add(d.deviceId);
          const fallbackLabel =
            d.deviceId === 'communications'
              ? 'Comunicações Padrão do Sistema'
              : `Saída de Áudio #${unnamedIdx++}`;
          webOuts.push({
            deviceId: d.deviceId,
            label: d.label || fallbackLabel,
            driverType: isAndroid ? 'ANDROID' : 'WASAPI',
          });
        }
      } catch {
        // Ignore browser enumeration errors
      }
    }

    const [androidRes, asioRes] = await Promise.all([androidPromise, asioPromise]);

    const androidOuts: MediaAudioDevice[] = androidRes.devices.map((d) => ({
      deviceId: makeAndroidSinkId(d.id),
      label: d.name,
      driverType: d.isUsb ? 'USB_ANDROID' : 'ANDROID',
      verified: true,
    }));

    const asioOuts: MediaAudioDevice[] = asioRes.devices.map((d) => ({
      deviceId: makeAsioSinkId(d.id),
      label: d.name,
      driverType: 'ASIO',
      isAsio4All: d.isAsio4All,
      dllPath: d.dllPath,
      verified: d.verified,
    }));

    const combined = [...androidOuts, ...asioOuts, ...webOuts];
    setAudioOutputs(combined);

    const curOutputId = audioSettingsRef.current.outputDeviceId;

    // Android native USB Audio Interface auto-detection, USAGE_MEDIA routing & Direct Low-Latency AudioTrack stream
    if (isAndroid) {
      const usbDev = androidRes.activeUsb ?? androidRes.devices.find((d) => d.isUsb) ?? null;
      androidUsbNameRef.current = usbDev ? usbDev.name : null;
      if (androidRes.hardwareInfo) {
        androidAudioMetaRef.current.lowLatency = Boolean(androidRes.hardwareInfo.lowLatency);
        androidAudioMetaRef.current.proAudio = Boolean(androidRes.hardwareInfo.proAudio);
        if (!androidAudioMetaRef.current.directActive && androidRes.hardwareInfo.framesPerBuffer > 0) {
          androidAudioMetaRef.current.bufferFrames = androidRes.hardwareInfo.framesPerBuffer;
        }
      }
      engineRef.current?.setUsbAudioActive(Boolean(usbDev));

      if (androidRes.available) {
        const requestedId = parseAndroidSinkDeviceId(curOutputId);
        const stillExists =
          requestedId !== undefined && androidRes.devices.some((d) => d.id === requestedId);
        const targetAndroidDev =
          (stillExists ? androidRes.devices.find((d) => d.id === requestedId) : null) ??
          usbDev ??
          null;

        const routing = await ensureNativeAndroidMediaRouting(targetAndroidDev?.id);
        if (routing.isUsb && routing.activeDeviceName) {
          androidUsbNameRef.current = routing.activeDeviceName;
        }

        const isTargetUsb = Boolean(targetAndroidDev?.isUsb);
        if (usbDev && (curOutputId === 'default' || (isAndroidSinkId(curOutputId) && !stillExists))) {
          const autoSinkId = makeAndroidSinkId(usbDev.id);
          const next = { ...audioSettingsRef.current, outputDeviceId: autoSinkId };
          try {
            localStorage.setItem(AUDIO_SETTINGS_KEY, JSON.stringify(next));
          } catch {
            // Ignore
          }
          setAudioSettings(next);
          void engineRef.current?.updateAudioSettings(next);
          void syncAndroidDirectUsb(usbDev.id, next, true);
          setParamHint(`Placa de áudio USB ativa: ${usbDev.name}`);
        } else if (!usbDev && isAndroidSinkId(curOutputId) && !stillExists) {
          const next = { ...audioSettingsRef.current, outputDeviceId: 'default' };
          try {
            localStorage.setItem(AUDIO_SETTINGS_KEY, JSON.stringify(next));
          } catch {
            // Ignore
          }
          setAudioSettings(next);
          void syncAndroidDirectUsb(undefined, next, false);
          void engineRef.current?.updateAudioSettings(next);
        } else if (isTargetUsb && targetAndroidDev) {
          void syncAndroidDirectUsb(targetAndroidDev.id, audioSettingsRef.current, true);
        } else {
          void syncAndroidDirectUsb(undefined, audioSettingsRef.current, false);
        }
      }
    } else {
      const usbLikeWebOut = webOuts.some((d) =>
        /\b(usb|focusrite|scarlett|behringer|umc|steinberg|presonus|motu|audient|zoom|roland|yamaha|interface|dac)\b/i.test(
          d.label
        )
      );
      engineRef.current?.setUsbAudioActive(
        Boolean(usbLikeWebOut || asioRes.devices.length > 0)
      );
    }

    // Reset stale WebAudio device IDs (disconnected headphones/interfaces) back to system speakers
    if (
      curOutputId !== 'default' &&
      !isAsioSinkId(curOutputId) &&
      !isAndroidSinkId(curOutputId) &&
      webOuts.length > 0 &&
      !webOuts.some((d) => d.deviceId === curOutputId)
    ) {
      const next = { ...audioSettingsRef.current, outputDeviceId: 'default' };
      try {
        localStorage.setItem(AUDIO_SETTINGS_KEY, JSON.stringify(next));
      } catch {
        // Ignore
      }
      setAudioSettings(next);
      void engineRef.current?.updateAudioSettings(next);
    }

    const preferredAsio = pickPreferredAsioDevice(asioRes.devices);
    let activeAsio = asioRes.devices.find((d) => makeAsioSinkId(d.id) === curOutputId) ?? null;
    let streamingActive = false;

    // Auto-recognize and select ASIO4ALL / ASIO automatically outside web sandbox
    if (!isAndroid && !activeAsio && preferredAsio && (curOutputId === 'default' || isAsioSinkId(curOutputId))) {
      const autoSinkId = makeAsioSinkId(preferredAsio.id);
      activeAsio = preferredAsio;
      const selRes = await selectNativeAsioDevice(autoSinkId, {
        sampleRate: audioSettingsRef.current.sampleRate,
        latencyMode: audioSettingsRef.current.latencyMode,
      });
      streamingActive = Boolean(selRes.streamingActive);
      engineRef.current?.configureNativeAsioStream(streamingActive, selRes.wsUrl);
      if (selRes.ok || asioRes.bridgeAvailable) {
        setAudioSettings((prev) => {
          if (prev.outputDeviceId === autoSinkId) return prev;
          const next = { ...prev, outputDeviceId: autoSinkId };
          try {
            localStorage.setItem(AUDIO_SETTINGS_KEY, JSON.stringify(next));
          } catch {
            // Ignore
          }
          void engineRef.current?.updateAudioSettings(next);
          return next;
        });
      }
    } else if (!isAndroid && activeAsio && isAsioSinkId(curOutputId)) {
      const selRes = await selectNativeAsioDevice(curOutputId, {
        sampleRate: audioSettingsRef.current.sampleRate,
        latencyMode: audioSettingsRef.current.latencyMode,
      });
      streamingActive = Boolean(selRes.streamingActive);
      engineRef.current?.configureNativeAsioStream(streamingActive, selRes.wsUrl);
    } else {
      engineRef.current?.configureNativeAsioStream(false);
    }

    asioMetaRef.current = {
      driverName: activeAsio?.name ?? (asioOuts[0]?.label ?? null),
      bridgeSource: asioRes.bridgeSource,
      streamingActive,
    };
    refreshDiagnostics();
  }, [refreshDiagnostics, syncAndroidDirectUsb]);

  useEffect(() => {
    const isWinAsioEnv = shouldProbeWindowsAsioBridge({
      electronPlatform: (window as Window & { electronAPI?: { platform?: string } }).electronAPI
        ?.platform,
      navigatorPlatform: typeof navigator !== 'undefined' ? navigator.platform : '',
      isAndroid: isAndroidRuntime(),
      isDesktopOrLocal: isDesktopOrLocalRuntime(),
    });
    if (isWinAsioEnv) {
      void ensureLocalAsioBridge();
    }
    void refreshAudioDevices(false);
    refreshDiagnostics();
    const md = navigator.mediaDevices;
    const onDeviceChange = () => {
      void refreshAudioDevices(false);
    };
    if (md?.addEventListener) {
      md.addEventListener('devicechange', onDeviceChange);
    }
    const unsubNative = isWinAsioEnv ? subscribeNativeAsioDeviceChanges(onDeviceChange) : () => {};
    const unsubAsioReady = isWinAsioEnv ? subscribeAsioBridgeReady(onDeviceChange) : () => {};
    const unsubAndroid = subscribeNativeAndroidAudioChanges(() => {
      void refreshAudioDevices(false).then(() => {
        void engineRef.current?.ensureStarted();
      });
    });

    const retryTimers: number[] = [];
    if (isWinAsioEnv) {
      for (const delay of [700, 1800, 3500, 6000]) {
        retryTimers.push(
          window.setTimeout(() => {
            if (!asioMetaRef.current.bridgeSource) {
              void ensureLocalAsioBridge();
              void refreshAudioDevices(false);
            }
          }, delay)
        );
      }
    }

    return () => {
      for (const t of retryTimers) {
        window.clearTimeout(t);
      }
      if (md?.removeEventListener) {
        md.removeEventListener('devicechange', onDeviceChange);
      }
      unsubNative();
      unsubAsioReady();
      unsubAndroid();
    };
  }, [refreshAudioDevices, refreshDiagnostics]);

  useEffect(() => {
    engineRef.current?.updateProgram(program);
  }, [program]);

  useEffect(() => {
    const eng = engineRef.current;
    if (!eng) return;
    let lastShown = 0;
    let disposed = false;
    eng.setDiagnosticHandler((msg) => {
      const now = Date.now();
      if (now - lastShown > 900) {
        lastShown = now;
        setParamHint(msg);
      }
    });
    void eng.sampleLibrary.restorePersistedNpno(eng.getContext()).then((restored) => {
      if (disposed || restored.size === 0) return;
      setProgram((prev) => {
        const nextLayers = { ...prev.layers };
        let changed = false;
        restored.forEach((preset, layerId) => {
          nextLayers[layerId] = {
            ...nextLayers[layerId],
            customInstrument: {
              id: preset.id,
              name: preset.name,
              presetName: preset.presetName,
              format: preset.format,
              fileName: preset.fileName,
              zoneCount: preset.zones.length,
            },
          };
          changed = true;
        });
        return changed ? { ...prev, layers: nextLayers } : prev;
      });
    });
    return () => {
      disposed = true;
      eng.setDiagnosticHandler(null);
      eng.dispose();
    };
  }, []);

  const persistAudioSettings = useCallback((next: AudioSettings) => {
    try {
      localStorage.setItem(AUDIO_SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // Ignore
    }
  }, []);

  const persistMidiMappings = useCallback((next: MidiMapping[]) => {
    try {
      localStorage.setItem(MIDI_MAP_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore
    }
  }, []);

  const handleUpdateAudioSettings = useCallback(
    (patch: Partial<AudioSettings>) => {
      setAudioSettings((prev) => {
        const next = { ...prev, ...patch };
        persistAudioSettings(next);
        if (isAndroidSinkId(next.outputDeviceId)) {
          asioMetaRef.current.driverName = null;
          asioMetaRef.current.streamingActive = false;
          const androidDevId = parseAndroidSinkDeviceId(next.outputDeviceId);
          void ensureNativeAndroidMediaRouting(androidDevId).then((res) => {
            if (res.isUsb && res.activeDeviceName) {
              androidUsbNameRef.current = res.activeDeviceName;
            }
            const shouldReopenDirect =
              patch.outputDeviceId !== undefined ||
              patch.usbDirectMode !== undefined ||
              patch.bufferSize !== undefined ||
              patch.sampleRate !== undefined;
            if (shouldReopenDirect && (res.isUsb || Boolean(androidUsbNameRef.current))) {
              void syncAndroidDirectUsb(androidDevId, next, true);
            } else if (!res.isUsb && !androidUsbNameRef.current) {
              void syncAndroidDirectUsb(undefined, next, false);
            }
            refreshDiagnostics();
          });
        } else if (isAsioSinkId(next.outputDeviceId)) {
          void selectNativeAsioDevice(next.outputDeviceId, {
            sampleRate: next.sampleRate,
            latencyMode: next.latencyMode,
          }).then((res) => {
            asioMetaRef.current.driverName = res.deviceName ?? asioMetaRef.current.driverName;
            asioMetaRef.current.streamingActive = Boolean(res.streamingActive);
            engineRef.current?.configureNativeAsioStream(Boolean(res.streamingActive), res.wsUrl);
            refreshDiagnostics();
          });
        } else if (patch.outputDeviceId !== undefined) {
          asioMetaRef.current.driverName = null;
          asioMetaRef.current.streamingActive = false;
          void syncAndroidDirectUsb(undefined, next, false);
          engineRef.current?.configureNativeAsioStream(false);
        } else if (
          isAndroidRuntime() &&
          androidUsbNameRef.current &&
          (patch.usbDirectMode !== undefined ||
            patch.bufferSize !== undefined ||
            patch.sampleRate !== undefined)
        ) {
          void syncAndroidDirectUsb(
            androidAudioMetaRef.current.activeDeviceId ?? undefined,
            next,
            true
          );
        }
        if (patch.disableModWheel) {
          engineRef.current?.setModWheel(0);
          setParamHint('Modulation (CC 1) DESATIVADO');
        } else if (patch.disableModWheel === false) {
          setParamHint('Modulation (CC 1) ATIVO');
        }
        if (patch.disablePitchBend) {
          engineRef.current?.setPitchBend(0);
          setParamHint('Pitch Bend (PB) DESATIVADO');
        } else if (patch.disablePitchBend === false) {
          setParamHint('Pitch Bend (PB) ATIVO');
        }
        void engineRef.current?.updateAudioSettings(next).then(() => {
          refreshDiagnostics();
        });
        return next;
      });
    },
    [persistAudioSettings, refreshDiagnostics, syncAndroidDirectUsb]
  );

  const ensureAudio = useCallback(async () => {
    if (!engineRef.current) return;
    const running = await engineRef.current.ensureStarted();
    audioActiveRef.current = running;
    setAudioActive(running);
    refreshDiagnostics();
  }, [refreshDiagnostics]);
  const ensureAudioRef = useRef(ensureAudio);
  ensureAudioRef.current = ensureAudio;

  // Unlock AudioContext on the very first user click or key press anywhere in the app
  useEffect(() => {
    if (audioActive) return;
    let lastAttempt = 0;
    const unlock = () => {
      const now = Date.now();
      if (now - lastAttempt < 250) return;
      lastAttempt = now;
      void ensureAudio();
    };
    window.addEventListener('pointerdown', unlock, { capture: true, passive: true });
    window.addEventListener('keydown', unlock, { capture: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock, { capture: true });
      window.removeEventListener('keydown', unlock, { capture: true });
    };
  }, [audioActive, ensureAudio]);

  const subscribeActiveNotes = useCallback((listener: (notes: Set<number>) => void) => {
    activeNoteListenersRef.current.add(listener);
    listener(new Set(activeNotesRef.current));
    return () => {
      activeNoteListenersRef.current.delete(listener);
    };
  }, []);

  const scheduleActiveNotesFlush = useCallback(() => {
    if (activeNotesRafRef.current !== null) return;
    activeNotesRafRef.current = window.requestAnimationFrame(() => {
      activeNotesRafRef.current = null;
      const snap = new Set(activeNotesRef.current);
      activeNoteListenersRef.current.forEach((listener) => listener(snap));
    });
  }, []);

  useEffect(() => {
    return () => {
      if (activeNotesRafRef.current !== null) {
        window.cancelAnimationFrame(activeNotesRafRef.current);
        activeNotesRafRef.current = null;
      }
      if (panelHintTimerRef.current !== null) {
        window.clearTimeout(panelHintTimerRef.current);
        panelHintTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (activeModal === 'debug') {
      setMidiLogs([...midiLogBufRef.current]);
    }
  }, [activeModal]);

  const handleNoteOn = useCallback(
    (midi: number, velocity = 100, channel = 1) => {
      if (!audioActiveRef.current) {
        void ensureAudioRef.current();
      }
      engineRef.current?.noteOn(midi, velocity, channel);
      if (!activeNotesRef.current.has(midi)) {
        activeNotesRef.current.add(midi);
        scheduleActiveNotesFlush();
      }
    },
    [scheduleActiveNotesFlush]
  );

  const handleNoteOff = useCallback(
    (midi: number, channel?: number) => {
      engineRef.current?.noteOff(midi, channel);
      if (activeNotesRef.current.delete(midi)) {
        scheduleActiveNotesFlush();
      }
    },
    [scheduleActiveNotesFlush]
  );

  const handleToggleSustain = useCallback((down: boolean) => {
    engineRef.current?.setSustain(down);
  }, []);

  const handlePanic = useCallback(() => {
    engineRef.current?.panic();
    activeNotesRef.current.clear();
    if (activeNotesRafRef.current !== null) {
      window.cancelAnimationFrame(activeNotesRafRef.current);
      activeNotesRafRef.current = null;
    }
    const empty = new Set<number>();
    activeNoteListenersRef.current.forEach((listener) => listener(empty));
  }, []);

  const handleUpsertMidiMapping = useCallback(
    (mapping: MidiMapping) => {
      setMidiMappings((prev) => {
        const idx = prev.findIndex((m) => m.controlId === mapping.controlId);
        const next = idx >= 0 ? prev.map((m, i) => (i === idx ? mapping : m)) : [...prev, mapping];
        persistMidiMappings(next);
        return next;
      });
    },
    [persistMidiMappings]
  );

  const handleRemoveMidiMapping = useCallback(
    (controlId: string) => {
      setMidiMappings((prev) => {
        const next = prev.filter((m) => m.controlId !== controlId);
        persistMidiMappings(next);
        return next;
      });
    },
    [persistMidiMappings]
  );

  const handleArmMidiControl = useCallback(
    (controlId: string | null) => {
      if (controlId) {
        if (!midiLearnActive) {
          singleShotLearnRef.current = true;
        }
        setMidiLearnActive(true);
        setArmedMidiControlId(controlId);
        const label = MIDI_CONTROL_BY_ID[controlId]?.label ?? controlId;
        setParamHint(`MIDI LEARN: Mova o fader/knob no teclado para "${label}"`);
      } else {
        setArmedMidiControlId(null);
      }
    },
    [midiLearnActive]
  );

  const handleCancelMidiLearn = useCallback(() => {
    singleShotLearnRef.current = false;
    setArmedMidiControlId(null);
    setMidiLearnActive(false);
    setParamHint('MIDI LEARN cancelado');
  }, []);

  useEffect(() => {
    if (!armedMidiControlId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleCancelMidiLearn();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [armedMidiControlId, handleCancelMidiLearn]);

  const stepModuleFocus = useCallback((dir: -1 | 1) => {
    const order: BayFocusMode[] = ['org', 'pno_prg', 'syn', 'fx', 'org_pno_prg', 'syn_fx'];
    const labels: Record<BayFocusMode, string> = {
      fit: 'PANEL COMPLETO',
      org: 'ORGAN',
      pno_prg: 'PIANO+PROGRAM',
      syn: 'SYNTH',
      fx: 'LAYER EFFECTS',
      org_pno_prg: 'ORGAN + PIANO + PROGRAM',
      syn_fx: 'SYNTH + LAYER EFFECT',
    };
    const prev = bayFocusRef.current;
    let next: BayFocusMode;
    if (prev === 'fit') {
      next = dir > 0 ? order[0] : order[order.length - 1];
    } else {
      const idx = order.indexOf(prev);
      next = order[(idx + dir + order.length) % order.length];
    }
    setViewPreset((vp) => (vp === 'stacked_keys' ? 'complete' : vp));
    setZoomScale(1.0);
    setBayFocus(next);
    setParamHint(`MÓDULO: ${labels[next]}`);
  }, []);

  const toggleFullPanelView = useCallback(() => {
    const next: BayFocusMode = bayFocusRef.current === 'fit' ? 'org' : 'fit';
    setZoomScale(1.0);
    setViewPreset('complete');
    setBayFocus(next);
    setParamHint(next === 'fit' ? 'VISÃO: PANEL COMPLETO' : 'MÓDULO: ORGAN');
  }, []);

  const midiMappingIndex = useMemo(() => buildMidiMappingIndex(midiMappings), [midiMappings]);

  const midiStateRef = useRef({
    selectedMidiInput,
    audioSettings,
    midiMappings,
    midiMappingIndex,
    armedMidiControlId,
    programs,
    midiRouting: program.midiRouting,
    activeModal,
  });
  midiStateRef.current = {
    selectedMidiInput,
    audioSettings,
    midiMappings,
    midiMappingIndex,
    armedMidiControlId,
    programs,
    midiRouting: program.midiRouting,
    activeModal,
  };

  const midiHandlersRef = useRef({
    handleNoteOn,
    handleNoteOff,
    handleToggleSustain,
    handlePanic,
    handleUpsertMidiMapping,
    stepModuleFocus,
    toggleFullPanelView,
  });
  midiHandlersRef.current = {
    handleNoteOn,
    handleNoteOff,
    handleToggleSustain,
    handlePanic,
    handleUpsertMidiMapping,
    stepModuleFocus,
    toggleFullPanelView,
  };

  useEffect(() => {
    interface NativeMidiStatus {
      available: boolean;
      backend: string;
      inputs: string[];
      outputs: string[];
    }
    interface ElectronNativeMidiBridge {
      getStatus: () => Promise<NativeMidiStatus>;
      refreshPorts: () => Promise<NativeMidiStatus>;
      sendOutput: (portName: string, bytes: number[]) => void;
      onMessage: (cb: (payload: { deviceName: string; data: number[] }) => void) => () => void;
      onPortsChanged: (cb: (status: NativeMidiStatus) => void) => () => void;
    }

    let logFlushTimer: number | null = null;
    const pushLog = (
      deviceName: string,
      channel: number,
      summary: string,
      matchedControl?: string
    ) => {
      const isDebugOpen = midiStateRef.current.activeModal === 'debug';
      if (!isDebugOpen) {
        return;
      }
      const now = new Date();
      const timestamp = now.toTimeString().slice(0, 8);
      const nextBuf = [
        { id: logSeqRef.current++, timestamp, deviceName, channel, summary, matchedControl },
        ...midiLogBufRef.current.slice(0, 24),
      ];
      midiLogBufRef.current = nextBuf;
      if (logFlushTimer === null) {
        logFlushTimer = window.setTimeout(() => {
          logFlushTimer = null;
          if (midiStateRef.current.activeModal === 'debug') {
            setMidiLogs([...midiLogBufRef.current]);
          }
        }, 140);
      }
    };

    const processMidiMessage = (
      devName: string,
      data: ArrayLike<number>,
      sendThru: (bytes: number[], outId: string) => void
    ) => {
      const st = midiStateRef.current;
      const handlers = midiHandlersRef.current;
      if (st.selectedMidiInput !== 'all' && devName !== st.selectedMidiInput) return;
      if (!data || data.length < 2) return;

      if (st.audioSettings.midiThru && st.audioSettings.midiOutputId !== 'none') {
        try {
          sendThru(Array.from(data), st.audioSettings.midiOutputId);
        } catch {
          // Ignore send error
        }
      }

      const status = data[0] & 0xf0;
      const ch = (data[0] & 0x0f) + 1;
      const d1 = data[1];
      const d2 = data[2] ?? 0;

          // 1. MIDI LEARN CAPTURE
          if (st.armedMidiControlId) {
            let capturedType: MidiMessageType | null = null;
            let capturedNum = d1;
            if (status === 0xb0) {
              capturedType = 'cc';
              capturedNum = d1;
            } else if (status === 0x90 && d2 > 0) {
              capturedType = 'note';
              capturedNum = d1;
            } else if (status === 0xe0) {
              capturedType = 'pb';
              capturedNum = 0;
            } else if (status === 0xc0) {
              capturedType = 'pc';
              capturedNum = d1;
            }

            if (capturedType) {
              const targetId = st.armedMidiControlId;
              const ctrlDef = MIDI_CONTROL_BY_ID[targetId];
              const newMapping: MidiMapping = {
                controlId: targetId,
                msgType: capturedType,
                channel: 0, // Omni by default for smooth workflow; editable in modal
                number: capturedNum,
                min: 0,
                max: 1,
                invert: false,
                behavior:
                  targetId === 'pedal:sustain'
                    ? 'momentary'
                    : ctrlDef?.kind === 'button'
                      ? 'toggle'
                      : 'absolute',
              };
              handlers.handleUpsertMidiMapping(newMapping);
              setArmedMidiControlId(null);
              if (singleShotLearnRef.current) {
                singleShotLearnRef.current = false;
                setMidiLearnActive(false);
              }
              const badge = formatMidiMappingBadge(newMapping);
              setParamHint(`MAPEADO: ${ctrlDef?.label ?? targetId} -> ${badge}`);
              pushLog(devName, ch, `LEARN ${badge}`, ctrlDef?.label ?? targetId);
              return;
            }
          }

          // 2. AUTO-FILTER DISABLED MODULATION (CC 1) / PITCH BEND (0xE0)
          if (st.audioSettings.disableModWheel && status === 0xb0 && d1 === 1) {
            return;
          }
          if (st.audioSettings.disablePitchBend && status === 0xe0) {
            return;
          }

          // 3. O(1) LOOKUP OF CUSTOM MIDI MAPPINGS
          const matchedMappings = lookupMidiMappings(
            st.midiMappingIndex,
            status,
            d1,
            d2,
            ch,
            st.audioSettings.disableModWheel,
            st.audioSettings.disablePitchBend
          );

          if (matchedMappings.length > 0) {
            matchedMappings.forEach((m) => {
              let rawNorm = 0;
              let isTrigger = false;
              let deltaSteps = 0;

              if (m.msgType === 'cc') {
                rawNorm = d2 / 127;
                const key = `${ch}:${d1}`;
                const prev = prevCcValRef.current[key] ?? 0;
                prevCcValRef.current[key] = d2;
                const nowMs = performance.now();
                const lastViewTrig = prevViewTrigTimeRef.current[key] ?? 0;
                const repeatedHighPress =
                  m.controlId.startsWith('view:') && d2 === 127 && nowMs - lastViewTrig > 140;
                isTrigger = (d2 >= 64 && prev < 64) || repeatedHighPress;
                if (isTrigger && m.controlId.startsWith('view:')) {
                  prevViewTrigTimeRef.current[key] = nowMs;
                }
                if (m.behavior === 'relative') {
                  deltaSteps = d2 >= 64 ? -(128 - d2) : d2;
                }
              } else if (m.msgType === 'note') {
                rawNorm = d2 / 127;
                isTrigger = d2 > 0;
              } else if (m.msgType === 'pb') {
                const raw14 = (d2 << 7) | d1;
                rawNorm = Math.abs(raw14 - 8192) <= 164 ? 0.5 : raw14 / 16383;
                isTrigger = true;
              } else if (m.msgType === 'pc') {
                rawNorm = 1;
                isTrigger = true;
              }

              const directed = m.invert ? 1 - rawNorm : rawNorm;
              const scaled = m.min + directed * (m.max - m.min);

              if (m.controlId === 'pedal:sustain') {
                const rawDown = directed >= 0.5;
                const effectiveDown =
                  st.audioSettings.sustainPolarity === 'Inverted' ? !rawDown : rawDown;
                handlers.handleToggleSustain(effectiveDown);
              } else if (m.controlId === 'view:module-prev') {
                if (m.behavior === 'relative' && deltaSteps !== 0) {
                  handlers.stepModuleFocus(deltaSteps > 0 ? -1 : 1);
                } else if (isTrigger || m.msgType === 'note' || m.msgType === 'pc') {
                  handlers.stepModuleFocus(-1);
                }
              } else if (m.controlId === 'view:module-next') {
                if (m.behavior === 'relative' && deltaSteps !== 0) {
                  handlers.stepModuleFocus(deltaSteps > 0 ? 1 : -1);
                } else if (isTrigger || m.msgType === 'note' || m.msgType === 'pc') {
                  handlers.stepModuleFocus(1);
                }
              } else if (m.controlId === 'view:module-full') {
                if (isTrigger || m.msgType === 'note' || m.msgType === 'pc') {
                  handlers.toggleFullPanelView();
                }
              } else if (
                m.controlId === 'view:module-org' ||
                m.controlId === 'view:module-pno' ||
                m.controlId === 'view:module-syn' ||
                m.controlId === 'view:module-fx' ||
                m.controlId === 'view:module-org-pno-prg' ||
                m.controlId === 'view:module-syn-fx'
              ) {
                if (isTrigger || m.msgType === 'note' || m.msgType === 'pc') {
                  const targetMap: Record<string, BayFocusMode> = {
                    'view:module-org': 'org',
                    'view:module-pno': 'pno_prg',
                    'view:module-syn': 'syn',
                    'view:module-fx': 'fx',
                    'view:module-org-pno-prg': 'org_pno_prg',
                    'view:module-syn-fx': 'syn_fx',
                  };
                  const targetLabelMap: Record<string, string> = {
                    'view:module-org': 'ORGAN',
                    'view:module-pno': 'PIANO+PROGRAM',
                    'view:module-syn': 'SYNTH',
                    'view:module-fx': 'LAYER EFFECTS',
                    'view:module-org-pno-prg': 'ORGAN + PIANO + PROGRAM',
                    'view:module-syn-fx': 'SYNTH + LAYER EFFECT',
                  };
                  const targetBay = targetMap[m.controlId];
                  setViewPreset((vp) => (vp === 'stacked_keys' ? 'complete' : vp));
                  setZoomScale(1.0);
                  setBayFocus(targetBay);
                  setParamHint(`MÓDULO: ${targetLabelMap[m.controlId]}`);
                }
              } else {
                midiExecutorRef.current?.(
                  m.controlId,
                  scaled,
                  isTrigger,
                  deltaSteps,
                  m.behavior
                );
              }
            });

            if (st.activeModal === 'debug') {
              const firstName =
                MIDI_CONTROL_BY_ID[matchedMappings[0].controlId]?.label ??
                matchedMappings[0].controlId;
              const summary =
                status === 0xb0
                  ? `CC ${d1} = ${d2}`
                  : status === 0xe0
                    ? `PitchBend ${((d2 << 7) | d1) - 8192}`
                    : status === 0xc0
                      ? `PC #${d1}`
                      : `Note ${d1} (${d2})`;
              pushLog(devName, ch, summary, firstName);
            }

            // If mapped to NoteOn, do not double-trigger keybed note
            if (status === 0x90) return;
          }

          // 3. STANDARD NOTE / SUSTAIN / PROGRAM CHANGE PERFORMANCE HANDLING
          const chAccepted =
            st.midiRouting === 'MultitimbralPerLayer' ||
            st.audioSettings.globalMidiChannel === 0 ||
            st.audioSettings.globalMidiChannel === ch;

          if (!chAccepted) return;

          if (status === 0x90 && d2 > 0) {
            handlers.handleNoteOn(d1, d2, ch);
            if (st.activeModal === 'debug') {
              pushLog(devName, ch, `NoteOn ${d1} v=${d2}`);
            }
          } else if (status === 0x80 || (status === 0x90 && d2 === 0)) {
            handlers.handleNoteOff(d1, ch);
          } else if (status === 0xb0 && d1 === 64 && matchedMappings.length === 0) {
            const rawDown = d2 >= 64;
            const effectiveDown =
              st.audioSettings.sustainPolarity === 'Inverted' ? !rawDown : rawDown;
            handlers.handleToggleSustain(effectiveDown);
            if (st.activeModal === 'debug') {
              pushLog(devName, ch, `Sustain ${effectiveDown ? 'ON' : 'OFF'}`, 'Sustain Pedal');
            }
          } else if (
            status === 0xc0 &&
            st.audioSettings.acceptProgramChange &&
            matchedMappings.length === 0 &&
            st.programs.length > 0
          ) {
            const target = st.programs[d1 % st.programs.length];
            if (target) {
              handlers.handlePanic();
              setSelectedProgramId(target.id);
              setProgram(cloneProgram(target));
              setParamHint(`MIDI PC #${d1}: ${target.id} · ${target.name}`);
              if (st.activeModal === 'debug') {
                pushLog(devName, ch, `PC #${d1}`, target.name);
              }
            }
          } else if (status === 0xb0 && matchedMappings.length === 0 && st.activeModal === 'debug') {
            pushLog(devName, ch, `CC ${d1} = ${d2}`);
          }
    };

    let disposed = false;
    let midiAccess: MIDIAccess | null = null;
    let unsubNativeMsg: (() => void) | null = null;
    let unsubNativePorts: (() => void) | null = null;

    const startWebMidiFallback = () => {
      if (disposed) return;
      const nav = navigator as Navigator & {
        requestMIDIAccess?: () => Promise<MIDIAccess>;
      };
      if (!nav.requestMIDIAccess) {
        setMidiSupported(false);
        return;
      }
      setMidiSupported(true);
      setMidiBackend('Web MIDI');

      const bindPorts = () => {
        if (!midiAccess || disposed) return;
        const inNames: string[] = [];
        const outNames: string[] = [];
        midiOutPortsRef.current.clear();

        midiAccess.outputs.forEach((output) => {
          if (output.name) {
            outNames.push(output.name);
            midiOutPortsRef.current.set(output.name, output);
          }
        });

        midiAccess.inputs.forEach((input) => {
          if (input.name) inNames.push(input.name);
          input.onmidimessage = (event: MIDIMessageEvent) => {
            if (!event.data) return;
            processMidiMessage(input.name ?? 'MIDI In', event.data, (bytes, outId) => {
              midiOutPortsRef.current.get(outId)?.send(bytes);
            });
          };
        });
        setMidiInputs(inNames);
        setMidiOutputs(outNames);
      };

      nav
        .requestMIDIAccess()
        .then((access) => {
          if (disposed) return;
          midiAccess = access;
          bindPorts();
          access.onstatechange = bindPorts;
        })
        .catch(() => {
          if (!disposed) setMidiSupported(false);
        });
    };

    // Priority 1: REAL native OS MIDI (WinMM on Windows via Electron main process)
    // Priority 2: REAL native Android USB MIDI (MidiManager + direct UsbManager Class 1/3 driver)
    // Priority 3: Web MIDI API fallback (Chrome/Edge desktop & Android browser)
    const nativeMidi = (
      window as Window & { electronAPI?: { midi?: ElectronNativeMidiBridge } }
    ).electronAPI?.midi;

    const nativeRetryTimers: number[] = [];
    if (nativeMidi) {
      // Subscribe immediately before querying so hot-plug events during startup are never lost
      let sawNativeInputs = false;
      unsubNativePorts = nativeMidi.onPortsChanged((next) => {
        if (disposed || !next?.available) return;
        sawNativeInputs = next.inputs.length > 0;
        setMidiSupported(true);
        setMidiBackend(next.backend || 'WinMM Nativo');
        setMidiInputs(next.inputs);
        setMidiOutputs(next.outputs);
      });
      unsubNativeMsg = nativeMidi.onMessage((payload) => {
        if (disposed || !payload?.data) return;
        processMidiMessage(payload.deviceName, payload.data, (bytes, outId) => {
          nativeMidi.sendOutput(outId, bytes);
        });
      });

      const queryPorts = (forceRefresh: boolean) => {
        const req = forceRefresh ? nativeMidi.refreshPorts() : nativeMidi.getStatus();
        req
          .then((status) => {
            if (disposed) return;
            if (!status?.available) {
              unsubNativeMsg?.();
              unsubNativePorts?.();
              unsubNativeMsg = null;
              unsubNativePorts = null;
              startWebMidiFallback();
              return;
            }
            sawNativeInputs = status.inputs.length > 0;
            setMidiSupported(true);
            setMidiBackend(status.backend || 'WinMM Nativo');
            setMidiInputs(status.inputs);
            setMidiOutputs(status.outputs);
          })
          .catch(() => {
            if (forceRefresh) {
              startWebMidiFallback();
            }
          });
      };

      // Always force a fresh WinMM/CoreMIDI scan on mount rather than relying on cached startup status
      queryPorts(true);
      for (const delay of [800, 2200, 4500]) {
        nativeRetryTimers.push(
          window.setTimeout(() => {
            if (!disposed && !sawNativeInputs) {
              queryPorts(true);
            }
          }, delay)
        );
      }
    } else if (hasNativeAndroidUsbMidi()) {
      void getNativeAndroidMidiStatus(midiRefreshToken > 0)
        .then((status) => {
          if (disposed) return;
          if (!status?.available) {
            startWebMidiFallback();
            return;
          }
          setMidiSupported(true);
          setMidiBackend(status.backend || 'USB MIDI Nativo');
          setMidiInputs(status.inputs);
          setMidiOutputs(status.outputs);

          unsubNativePorts = subscribeNativeAndroidMidiDevices((next) => {
            if (disposed) return;
            setMidiBackend(next.backend || 'USB MIDI Nativo');
            setMidiInputs(next.inputs);
            setMidiOutputs(next.outputs);
            if (next.inputs.length > 0) {
              setParamHint(`Controlador MIDI USB conectado: ${next.inputs[0]}`);
            }
          });
          unsubNativeMsg = subscribeNativeAndroidMidiMessages((payload) => {
            if (disposed || !payload?.data) return;
            processMidiMessage(payload.deviceName, payload.data, (bytes, outId) => {
              void sendNativeAndroidMidiOutput(outId, bytes);
            });
          });
        })
        .catch(() => {
          startWebMidiFallback();
        });
    } else {
      startWebMidiFallback();
    }

    return () => {
      disposed = true;
      if (logFlushTimer !== null) {
        window.clearTimeout(logFlushTimer);
        logFlushTimer = null;
      }
      for (const t of nativeRetryTimers) {
        window.clearTimeout(t);
      }
      unsubNativeMsg?.();
      unsubNativePorts?.();
      if (midiAccess) {
        midiAccess.inputs.forEach((input) => {
          input.onmidimessage = null;
        });
      }
    };
  }, [midiRefreshToken]);

  const persistPrograms = useCallback((nextPrograms: StageProgram[]) => {
    try {
      localStorage.setItem(PROGRAMS_STORAGE_KEY, JSON.stringify(nextPrograms));
    } catch {
      // Ignore storage quota issues
    }
  }, []);

  const handleSelectProgram = useCallback(
    (id: string) => {
      const found = programsRef.current.find((p) => p.id === id);
      if (!found) return;
      handlePanic();
      setSelectedProgramId(id);
      const cloned = cloneProgram(found);
      if (!cloned.layers[fxFocusLayerRef.current]?.enabled) {
        const firstEnabled = ALL_LAYER_IDS.find((lid) => cloned.layers[lid]?.enabled);
        if (firstEnabled) {
          fxFocusLayerRef.current = firstEnabled;
          setFxFocusLayer(firstEnabled);
        }
      }
      setProgram(cloned);
      setParamHint(`${found.id} · ${found.name}`);
    },
    [handlePanic]
  );

  // Keep AudioContext warm on tab/app return across Windows, macOS Safari & Android
  useEffect(() => {
    const wakeAudio = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      engineRef.current?.resumeIfSuspended();
    };
    window.addEventListener('focus', wakeAudio);
    document.addEventListener('visibilitychange', wakeAudio);
    return () => {
      window.removeEventListener('focus', wakeAudio);
      document.removeEventListener('visibilitychange', wakeAudio);
    };
  }, []);

  const handleToggleFavorite = useCallback(
    (id: string) => {
      let updatedFavState = true;
      setPrograms((prev) => {
        const next = prev.map((p) => {
          if (p.id !== id) return p;
          updatedFavState = !(p.favorite === true);
          return { ...p, favorite: updatedFavState };
        });
        persistPrograms(next);
        return next;
      });
      if (programRef.current.id === id) {
        setProgram((prev) => ({ ...prev, favorite: updatedFavState }));
      }
      const target = programsRef.current.find((p) => p.id === id);
      if (target) {
        setParamHint(
          updatedFavState
            ? `★ ${target.name} adicionado aos Favoritos`
            : `☆ ${target.name} removido dos Favoritos`
        );
      }
    },
    [persistPrograms]
  );

  const handleClearAllFavorites = useCallback(() => {
    setPrograms((prev) => {
      const next = prev.map((p) => ({ ...p, favorite: false }));
      persistPrograms(next);
      return next;
    });
    setProgram((prev) => ({ ...prev, favorite: false }));
    setParamHint('Todos os favoritos foram removidos');
  }, [persistPrograms]);

  const handleSaveCurrentToActiveSlot = useCallback(() => {
    const slotId = selectedProgramIdRef.current;
    const curProg = programRef.current;
    const existsInBank = programsRef.current.some((p) => p.id === slotId);
    if (!existsInBank) {
      setIsSaveModalOpen(true);
      return;
    }
    const saved = cloneProgram(curProg);
    setPrograms((prev) => {
      const next = prev.map((p) => (p.id === slotId ? saved : p));
      persistPrograms(next);
      return next;
    });
    setParamHint(`SALVO NO SLOT · ${curProg.id} ${curProg.name}`);
  }, [persistPrograms]);

  const handleRenameProgram = useCallback(
    (newName: string, category?: string) => {
      const trimmed = newName.trim();
      if (!trimmed) return;
      setProgram((prev) => {
        const updated: StageProgram = {
          ...prev,
          name: trimmed,
          category: category ? category.trim() : prev.category,
        };
        setPrograms((all) => {
          const next = all.map((p) => (p.id === updated.id ? cloneProgram(updated) : p));
          persistPrograms(next);
          return next;
        });
        return updated;
      });
      setParamHint(`PRESET RENOMEADO · ${trimmed}`);
    },
    [persistPrograms]
  );

  const handleSavePresetModalSubmit = useCallback(
    (opts: { name: string; category: string; favorite: boolean; saveAsNew: boolean }) => {
      const trimmedName = opts.name.trim() || 'Preset Sem Nome';
      const trimmedCategory = opts.category.trim() || 'Performance';
      const existsInBank = programs.some((p) => p.id === selectedProgramId);

      if (opts.saveAsNew || !existsInBank) {
        const nextSlot = programs.length + 1;
        const newId = `PRG ${nextSlot}`;
        const newProg: StageProgram = {
          ...cloneProgram(program),
          id: newId,
          slotIndex: nextSlot,
          name: trimmedName,
          category: trimmedCategory,
          favorite: opts.favorite,
        };
        setPrograms((prev) => {
          const next = [...prev, newProg];
          persistPrograms(next);
          return next;
        });
        setSelectedProgramId(newId);
        setProgram(newProg);
        setParamHint(`NOVO PRESET SALVO · ${newId} ${trimmedName}`);
      } else {
        const updated: StageProgram = {
          ...cloneProgram(program),
          name: trimmedName,
          category: trimmedCategory,
          favorite: opts.favorite,
        };
        setProgram(updated);
        setPrograms((prev) => {
          const next = prev.map((p) =>
            p.id === selectedProgramId ? cloneProgram(updated) : p
          );
          persistPrograms(next);
          return next;
        });
        setParamHint(`PRESET SALVO NO SLOT · ${program.id} ${trimmedName}`);
      }
      setIsSaveModalOpen(false);
    },
    [program, programs, selectedProgramId, persistPrograms]
  );

  const handleUpdateLayer = useCallback((id: LayerId, patch: Partial<LayerConfig>) => {
    if (patch.level !== undefined) {
      engineRef.current?.setLayerLevel(id, patch.level);
    }
    setProgram((prev) => {
      const next: StageProgram = {
        ...prev,
        layers: {
          ...prev.layers,
          [id]: {
            ...prev.layers[id],
            ...patch,
          },
        },
      };
      programRef.current = next;
      if (patch.enabled !== undefined || patch.zone !== undefined || patch.octave !== undefined) {
        engineRef.current?.updateProgram(next);
      }
      return next;
    });
  }, []);

  const handleUpdateOrgan = useCallback((id: 'organA' | 'organB', patch: Partial<OrganParams>) => {
    setProgram((prev) => ({
      ...prev,
      layers: {
        ...prev.layers,
        [id]: {
          ...prev.layers[id],
          organ: {
            ...prev.layers[id].organ!,
            ...patch,
          },
        },
      },
    }));
  }, []);

  const handleUpdatePiano = useCallback((id: 'pianoA' | 'pianoB', patch: Partial<PianoParams>) => {
    setProgram((prev) => ({
      ...prev,
      layers: {
        ...prev.layers,
        [id]: {
          ...prev.layers[id],
          piano: {
            ...prev.layers[id].piano!,
            ...patch,
          },
        },
      },
    }));
  }, []);

  const handleUpdateSynth = useCallback((id: 'synthA' | 'synthB' | 'synthC', patch: Partial<SynthParams>) => {
    setProgram((prev) => ({
      ...prev,
      layers: {
        ...prev.layers,
        [id]: {
          ...prev.layers[id],
          synth: {
            ...prev.layers[id].synth!,
            ...patch,
          },
        },
      },
    }));
  }, []);

  const handleUpdateFx = useCallback(
    <K extends keyof FxRackParams>(
      layerId: LayerId,
      section: K,
      patch: Partial<FxRackParams[K]>
    ) => {
      const prev = programRef.current;
      const nextLayerFx: Record<LayerId, FxRackParams> = {} as Record<LayerId, FxRackParams>;
      ALL_LAYER_IDS.forEach((lid) => {
        nextLayerFx[lid] = cloneFxRack(getLayerFx(prev, lid));
      });

      let next: StageProgram;
      if (section === 'reverb') {
        const currentReverb = nextLayerFx[layerId].reverb;
        const updatedReverb = {
          ...currentReverb,
          ...(patch as Partial<FxRackParams['reverb']>),
        };
        ALL_LAYER_IDS.forEach((lid) => {
          nextLayerFx[lid] = {
            ...nextLayerFx[lid],
            reverb: { ...updatedReverb },
          };
        });
        next = {
          ...prev,
          layerFx: nextLayerFx,
          fx: {
            ...cloneFxRack(nextLayerFx[fxFocusLayerRef.current]),
            reverb: { ...updatedReverb },
          },
        };
      } else if (section === 'comp') {
        const currentComp = nextLayerFx[layerId].comp ?? { enabled: false, amount: 0, fast: false };
        const updatedComp = {
          ...currentComp,
          ...(patch as Partial<NonNullable<FxRackParams['comp']>>),
        };
        ALL_LAYER_IDS.forEach((lid) => {
          nextLayerFx[lid] = {
            ...nextLayerFx[lid],
            comp: { ...updatedComp },
          };
        });
        next = {
          ...prev,
          layerFx: nextLayerFx,
          fx: {
            ...cloneFxRack(nextLayerFx[fxFocusLayerRef.current]),
            comp: { ...updatedComp },
          },
        };
      } else {
        const patchObj = patch as Record<string, unknown>;
        const isExplicitDisable = patchObj.enabled === false;
        // Redirect edits away from muted layers so Bass/Mid/Treble/Drive/Freq/Rate always affect audible sound
        let effectiveLayerId: LayerId = layerId;
        if (!isExplicitDisable && !prev.layers[effectiveLayerId]?.enabled) {
          const firstEnabled = ALL_LAYER_IDS.find((lid) => prev.layers[lid]?.enabled);
          if (firstEnabled) {
            effectiveLayerId = firstEnabled;
            if (fxFocusLayerRef.current !== firstEnabled) {
              fxFocusLayerRef.current = firstEnabled;
              setFxFocusLayer(firstEnabled);
            }
          }
        }

        // Organ shares a single FX focus LED, so sync both organ layers when both are active
        const targetIds: LayerId[] =
          !isExplicitDisable &&
          (effectiveLayerId === 'organA' || effectiveLayerId === 'organB') &&
          prev.layers.organA?.enabled &&
          prev.layers.organB?.enabled
            ? ['organA', 'organB']
            : [effectiveLayerId];

        for (const tid of targetIds) {
          const targetRack = nextLayerFx[tid];
          const currentSection = targetRack[section] as Record<string, unknown> | undefined;
          const updatedSection = {
            ...(currentSection ?? {}),
            ...patchObj,
          } as FxRackParams[K];
          nextLayerFx[tid] = {
            ...targetRack,
            masterEnabled: isExplicitDisable ? targetRack.masterEnabled : true,
            [section]: updatedSection,
          };
        }

        next = {
          ...prev,
          layerFx: nextLayerFx,
          fx: cloneFxRack(nextLayerFx[fxFocusLayerRef.current]),
        };
      }

      // Push directly to audio engine with zero React render delay so FX OFF->ON feels instantaneous
      programRef.current = next;
      engineRef.current?.updateProgram(next);
      setProgram(next);
    },
    []
  );



  const handleExportPatch = useCallback(() => {
    const curProg = programRef.current;
    const blob = new Blob([JSON.stringify(curProg, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${curProg.id.replace(/[:\s]+/g, '-')}_${curProg.name.toLowerCase().replace(/\s+/g, '_')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  const libraryEntriesRef = useRef<InternalLibraryEntry[]>(libraryEntries);
  libraryEntriesRef.current = libraryEntries;
  const libraryFolderLabelRef = useRef<string | null>(libraryFolderLabel);
  libraryFolderLabelRef.current = libraryFolderLabel;

  const mergeWithNativeOrgans = useCallback((discovered: InternalLibraryEntry[]) => {
    const nativeIds = new Set(NATIVE_ORGAN_LIBRARY_ENTRIES.map((e) => e.id));
    const filtered = discovered.filter((e) => !nativeIds.has(e.id));
    return [...NATIVE_ORGAN_LIBRARY_ENTRIES, ...filtered];
  }, []);

  const handleRefreshLibrary = useCallback(async () => {
    setLibraryScanning(true);
    setLibraryError(null);
    try {
      const res = await discoverAutoLibrary();
      setLibraryEntries(mergeWithNativeOrgans(res.entries));
      setLibraryFolderLabel(res.folderLabel);
    } catch (err) {
      setLibraryError(err instanceof Error ? err.message : 'Erro ao atualizar biblioteca.');
    } finally {
      setLibraryScanning(false);
    }
  }, [mergeWithNativeOrgans]);

  useEffect(() => {
    void handleRefreshLibrary();
  }, [handleRefreshLibrary]);

  const handleLinkLibraryFolder = useCallback(async (): Promise<'linked' | 'cancelled' | 'fallback-input'> => {
    const win = window as Window & {
      electronAPI?: { library?: unknown };
      showDirectoryPicker?: unknown;
    };
    const hasNativePicker =
      Boolean(win.electronAPI?.library) || typeof win.showDirectoryPicker === 'function';
    if (!hasNativePicker) {
      return 'fallback-input';
    }
    setLibraryScanning(true);
    setLibraryError(null);
    try {
      const res = await linkInternalLibraryFolder();
      if (res === 'fallback-input') return 'fallback-input';
      if (!res) return 'cancelled';
      setLibraryEntries(mergeWithNativeOrgans(res.entries));
      setLibraryFolderLabel(res.folderLabel);
      setParamHint(`BIBLIOTECA · ${res.entries.length} arquivos indexados (${res.folderLabel ?? 'pasta'})`);
      return 'linked';
    } catch (err) {
      setLibraryError(err instanceof Error ? err.message : 'Falha ao vincular pasta.');
      return 'cancelled';
    } finally {
      setLibraryScanning(false);
    }
  }, [mergeWithNativeOrgans]);

  const handleWebLibraryFiles = useCallback(
    async (files: FileList) => {
      setLibraryScanning(true);
      setLibraryError(null);
      try {
        const res = await indexFilesFromWebInput(files);
        setLibraryEntries(mergeWithNativeOrgans(res.entries));
        setLibraryFolderLabel(res.folderLabel);
        setParamHint(
          res.importedCount > 0
            ? `BIBLIOTECA · ${res.importedCount} timbres salvos na memória do app`
            : `BIBLIOTECA · Nenhum arquivo de timbre compatível encontrado`
        );
      } catch (err) {
        setLibraryError(err instanceof Error ? err.message : 'Falha ao indexar pasta.');
      } finally {
        setLibraryScanning(false);
      }
    },
    [mergeWithNativeOrgans]
  );

  const handleImportLibraryFiles = useCallback(
    async (files: FileList | File[], targetCategory: LibraryCategoryId, targetSubcategory: string) => {
      setLibraryScanning(true);
      setLibraryError(null);
      try {
        const res = await importFilesToInternalLibrary(files, {
          targetCategory,
          targetSubcategory,
          autoClassify: false,
        });
        setLibraryEntries(mergeWithNativeOrgans(res.entries));
        setLibraryFolderLabel((prev) => prev ?? 'Memória Interna');
        if (res.importedCount > 0) {
          setParamHint(
            `BIBLIOTECA · ${res.importedCount} arquivo(s) salvo(s) em ${targetCategory} / ${targetSubcategory}`
          );
        } else if (res.skippedEmpty > 0) {
          setLibraryError('O arquivo selecionado está vazio (0 bytes). Importe o arquivo .npno/.nsmp original do seu PC/Mac.');
        } else {
          setLibraryError('Nenhum arquivo compatível (.npno, .nsmp, .ns4p, .sf2, .sf3, .sfz, .wav).');
        }
      } catch (err) {
        setLibraryError(err instanceof Error ? err.message : 'Falha ao importar timbres.');
      } finally {
        setLibraryScanning(false);
      }
    },
    [mergeWithNativeOrgans]
  );

  const handlePickDesktopLibraryFiles = useCallback(
    async (targetCategory: LibraryCategoryId, targetSubcategory: string) => {
      setLibraryScanning(true);
      setLibraryError(null);
      try {
        const res = await pickAndImportElectronFiles(targetCategory, targetSubcategory);
        if (!res) return;
        setLibraryEntries(mergeWithNativeOrgans(res.entries));
        setParamHint(
          `BIBLIOTECA · ${res.importedCount} arquivo(s) copiado(s) para ${targetCategory} / ${targetSubcategory}`
        );
      } catch (err) {
        setLibraryError(err instanceof Error ? err.message : 'Falha ao copiar arquivos.');
      } finally {
        setLibraryScanning(false);
      }
    },
    [mergeWithNativeOrgans]
  );

  const handleOpenDesktopLibraryFolder = useCallback(() => {
    void openDesktopLibraryFolder();
  }, []);

  const handleRemoveLibraryEntry = useCallback(
    async (entry: InternalLibraryEntry) => {
      setLibraryError(null);
      try {
        const updated = await removeImportedLibraryEntry(entry);
        setLibraryEntries(mergeWithNativeOrgans(updated));
        setParamHint(`BIBLIOTECA · "${entry.name}" removido`);
      } catch (err) {
        setLibraryError(err instanceof Error ? err.message : 'Erro ao remover timbre.');
      }
    },
    [mergeWithNativeOrgans]
  );

  const loadSampleEntryIntoSlot = useCallback(
    async (entry: InternalLibraryEntry, slot: LayerId) => {
      const eng = engineRef.current;
      if (!eng) return;
      await eng.ensureStarted().catch(() => false);
      const ctx = eng.getContext();
      const file = await readInternalLibraryEntryFile(entry);
      const lower = file.name.toLowerCase();
      const idPrefix = `lib-${slot}-${Date.now().toString(36)}`;
      let preset: ParsedInstrumentPreset | null = null;

      if (lower.endsWith('.npno')) {
        preset = await parseNpnoFile(file, idPrefix, ctx);
      } else if (
        lower.endsWith('.nsmp4') ||
        lower.endsWith('.nsmp3') ||
        lower.endsWith('.nsmp')
      ) {
        preset = await parseNsmpFile(file, idPrefix, ctx);
      } else if (lower.endsWith('.sf2') || lower.endsWith('.sf3')) {
        const list = await parseSoundFontFile(file, idPrefix);
        preset = list[0] ?? null;
      } else if (lower.endsWith('.sfz')) {
        const sfzText = await file.text();
        const folderMap = new Map<string, File>();
        const relDir = entry.relPath.includes('/')
          ? entry.relPath.slice(0, entry.relPath.lastIndexOf('/')).toLowerCase()
          : '';
        const referencedNames = Array.from(
          new Set(
            Array.from(sfzText.matchAll(/sample\s*=\s*([^\r\n]+)/gi)).map((m) =>
              m[1].trim().replace(/\\/g, '/').toLowerCase()
            )
          )
        );
        const candidates = libraryEntriesRef.current.filter(
          (e) =>
            e.source !== 'native-organ' &&
            /\.(wav|ogg|flac|mp3|aif|aiff)$/i.test(e.fileName) &&
            (e.relPath.toLowerCase().startsWith(relDir) ||
              referencedNames.some((r) => r.endsWith(e.fileName.toLowerCase())))
        );
        for (const cand of candidates) {
          const matchRef = referencedNames.some(
            (r) =>
              r === cand.fileName.toLowerCase() ||
              r.endsWith(`/${cand.fileName.toLowerCase()}`) ||
              cand.relPath.toLowerCase().endsWith(r)
          );
          if (!matchRef) continue;
          try {
            const sfFile = cand.file ?? (await readInternalLibraryEntryFile(cand));
            folderMap.set(cand.fileName.toLowerCase(), sfFile);
            folderMap.set(cand.relPath.replace(/\\/g, '/').toLowerCase(), sfFile);
          } catch {
            // Skip unreadable sibling
          }
        }
        preset = await parseSfzFile(file, folderMap, idPrefix);
      } else if (/\.(wav|ogg|flac|mp3|aif|aiff)$/i.test(lower)) {
        preset = createAudioFilePreset(file, idPrefix);
      }

      if (!preset) {
        throw new Error(`Não foi possível decodificar "${entry.fileName}".`);
      }

      eng.sampleLibrary.setPresetForChannel(slot, preset, ctx, libraryFolderLabelRef.current);
      handleUpdateLayer(slot, {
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
      if (slot === 'pianoA' || slot === 'pianoB') setActivePianoLayer(slot);
      else if (slot === 'organA' || slot === 'organB') setActiveOrganLayer(slot);
      else setActiveSynthLayer(slot);
    },
    [handleUpdateLayer]
  );

  const autoMatchNs4pSamples = useCallback(
    async (refs: string[]): Promise<{ piano: string | null; synth: string | null }> => {
      if (refs.length === 0 || libraryEntriesRef.current.length === 0) {
        return { piano: null, synth: null };
      }
      const { pianoEntry, synthEntry } = matchLibraryEntriesForNs4p(
        refs,
        libraryEntriesRef.current
      );
      let matchedPiano: string | null = null;
      let matchedSynth: string | null = null;
      const tasks: Promise<void>[] = [];
      if (pianoEntry) {
        tasks.push(
          loadSampleEntryIntoSlot(pianoEntry, 'pianoA')
            .then(() => {
              matchedPiano = pianoEntry.name;
            })
            .catch(() => undefined)
        );
      }
      if (synthEntry) {
        tasks.push(
          loadSampleEntryIntoSlot(synthEntry, 'synthA')
            .then(() => {
              matchedSynth = synthEntry.name;
            })
            .catch(() => undefined)
        );
      }
      if (tasks.length > 0) {
        await Promise.all(tasks);
      }
      return { piano: matchedPiano, synth: matchedSynth };
    },
    [loadSampleEntryIntoSlot]
  );

  const handleUnloadLibrarySlot = useCallback(
    (layerId: LayerId) => {
      engineRef.current?.sampleLibrary.clearChannel(layerId);
      handleUpdateLayer(layerId, { customInstrument: null, enabled: false });
      setParamHint(`${layerId.toUpperCase()} · Slot descarregado`);
    },
    [handleUpdateLayer]
  );

  const handleImportPatch = useCallback(
    (patch: StageProgram, refs?: string[]) => {
      handlePanic();
      ALL_LAYER_IDS.forEach((lid) => {
        engineRef.current?.sampleLibrary.clearChannel(lid);
      });
      const cloned = cloneProgram(patch);
      // Ensure every layer defaults to full 88-key range unless explicitly set
      for (const lid of ALL_LAYER_IDS) {
        if (!cloned.layers[lid].zone) {
          cloned.layers[lid].zone = 'All';
        }
      }
      setPrograms((prev) => {
        const exists = prev.some((p) => p.id === cloned.id);
        const next = exists ? prev.map((p) => (p.id === cloned.id ? cloned : p)) : [...prev, cloned];
        persistPrograms(next);
        return next;
      });
      programRef.current = cloned;
      engineRef.current?.updateProgram(cloned);
      setSelectedProgramId(cloned.id);
      setProgram(cloned);
      const firstEnabled = ALL_LAYER_IDS.find((lid) => cloned.layers[lid]?.enabled);
      if (firstEnabled) {
        fxFocusLayerRef.current = firstEnabled;
        setFxFocusLayer(firstEnabled);
        if (firstEnabled === 'organA' || firstEnabled === 'organB') setActiveOrganLayer(firstEnabled);
        else if (firstEnabled === 'pianoA' || firstEnabled === 'pianoB') setActivePianoLayer(firstEnabled);
        else setActiveSynthLayer(firstEnabled);
      }
      setActiveModal('none');
      setParamHint(`NS4P · ${cloned.name} carregado`);

      const inferredRefs =
        refs && refs.length > 0
          ? refs
          : cloned.layers.pianoA.customInstrument?.format === 'ns4p' ||
              cloned.layers.synthA.customInstrument?.format === 'ns4p'
            ? [cloned.name]
            : [];
      if (inferredRefs.length > 0) {
        void autoMatchNs4pSamples(inferredRefs).then((matched) => {
          const labels = [matched.piano, matched.synth].filter(Boolean);
          if (labels.length > 0) {
            setParamHint(`NS4P · ${cloned.name} (${labels.join(' + ')})`);
          }
        });
      }
    },
    [autoMatchNs4pSamples, handlePanic, persistPrograms]
  );

  const handleSelectLibraryEntry = useCallback(
    async (entry: InternalLibraryEntry, targetSlot?: LayerId) => {
      setLibraryError(null);
      if (entry.source === 'native-organ' && entry.organPreset) {
        const slot: 'organA' | 'organB' =
          targetSlot === 'organB' ? 'organB' : 'organA';
        engineRef.current?.sampleLibrary.clearChannel(slot);
        handleUpdateOrgan(slot, entry.organPreset);
        handleUpdateLayer(slot, { enabled: true, customInstrument: null });
        setActiveOrganLayer(slot);
        setParamHint(`${slot.toUpperCase()} · ${entry.name} (Motor Organ)`);
        return;
      }

      setLibraryLoadingId(entry.id);
      try {
        if (entry.format === 'ns4p') {
          const file = await readInternalLibraryEntryFile(entry);
          const bytes = new Uint8Array(await file.arrayBuffer());
          if (bytes.length === 0) {
            throw new Error(`O arquivo "${entry.fileName}" está vazio (0 bytes).`);
          }
          const { program: parsedProgram, refs } = await parseNs4pBytesToProgramAsync(
            bytes,
            file.name,
            0
          );
          handleImportPatch(parsedProgram, refs);
          return;
        }

        const slot: LayerId =
          targetSlot ??
          (entry.sectionEngine === 'piano'
            ? 'pianoA'
            : entry.sectionEngine === 'organ'
              ? 'organA'
              : 'synthA');
        await loadSampleEntryIntoSlot(entry, slot);
        setParamHint(`${slot.toUpperCase()} · ${entry.name} (${entry.format.toUpperCase()})`);
      } catch (err) {
        setLibraryError(
          err instanceof Error ? err.message : `Erro ao carregar "${entry.name}".`
        );
      } finally {
        setLibraryLoadingId(null);
      }
    },
    [handleImportPatch, handleUpdateLayer, handleUpdateOrgan, loadSampleEntryIntoSlot]
  );

  const handleImportBank = (patches: StageProgram[]) => {
    if (patches.length === 0) return;
    handlePanic();
    const clonedList = patches.map((p) => cloneProgram(p));
    setPrograms((prev) => {
      const byId = new Map<string, StageProgram>();
      prev.forEach((p) => byId.set(p.id, p));
      clonedList.forEach((p) => byId.set(p.id, p));
      const next = Array.from(byId.values());
      persistPrograms(next);
      return next;
    });
    const first = clonedList[0];
    setSelectedProgramId(first.id);
    setProgram(first);
  };

  const mappedControlIds = useMemo(
    () => new Set(midiMappings.map((m) => m.controlId)),
    [midiMappings]
  );
  const armedControlLabel = armedMidiControlId
    ? MIDI_CONTROL_BY_ID[armedMidiControlId]?.label ?? armedMidiControlId
    : null;
  const savedSlotProgram = useMemo(
    () => programs.find((p) => p.id === selectedProgramId),
    [programs, selectedProgramId]
  );
  const isDirty = useMemo(
    () =>
      savedSlotProgram ? JSON.stringify(program) !== JSON.stringify(savedSlotProgram) : false,
    [program, savedSlotProgram]
  );
  const activePianoCfg = program.layers[activePianoLayer];
  const resonanceActive = Boolean(activePianoCfg.piano?.softRelease);
  const activeOrganCfg = program.layers[activeOrganLayer];
  const activeSynthCfg = program.layers[activeSynthLayer];

  const handleToggleResonance = useCallback(() => {
    const layer = activePianoLayerRef.current;
    const cfg = programRef.current.layers[layer];
    const nextRes = !Boolean(cfg.piano?.softRelease);
    handleUpdatePiano(layer, {
      softRelease: nextRes,
      stringResonance: nextRes ? 0.82 : 0.25,
    });
    setParamHint(
      nextRes
        ? `${cfg.label} RESONANCIA: String Res + Soft Rel ON`
        : `${cfg.label} RESONANCIA: OFF`
    );
  }, [handleUpdatePiano]);

  const handleToggleScene = useCallback(() => {
    setProgram((p) => ({ ...p, scene: p.scene === 1 ? 2 : 1 }));
  }, []);

  const handleChangeScene = useCallback((scene: 1 | 2) => {
    setProgram((p) => ({ ...p, scene }));
  }, []);

  const handleChangeBpm = useCallback((bpm: number) => {
    setProgram((p) => ({ ...p, bpm }));
  }, []);

  const handleChangeMasterLevel = useCallback((masterLevel: number) => {
    engineRef.current?.setMasterLevel(masterLevel);
    setProgram((p) => ({ ...p, masterLevel }));
  }, []);

  const handleChangeCrossfade = useCallback((splitCrossfade: SplitCrossfade) => {
    setProgram((p) => ({ ...p, splitCrossfade }));
  }, []);

  const handleUpdateMasterComp = useCallback(
    (patch: { masterCompThreshold?: number; masterCompRatio?: number }) => {
      setProgram((p) => ({ ...p, ...patch }));
    },
    []
  );

  const handleTogglePresetGrid = useCallback(() => {
    setShowPresetGrid((v) => !v);
  }, []);

  const handleToggleKeybed = useCallback(() => {
    setShowKeybed((v) => !v);
  }, []);

  const handleToggleFullWidth = useCallback(() => {
    if (bayFocusRef.current !== 'fit' || viewPresetRef.current !== 'complete') {
      setBayFocus('fit');
      setViewPreset('complete');
      setZoomScale(1.0);
      setShowKeybed(false);
    } else {
      setShowKeybed((v) => !v);
    }
  }, []);

  const handleToggleModal = useCallback(
    (modal: ActiveModal) => {
      if (modal === 'debug') {
        refreshDiagnostics();
        void refreshAudioDevices(false);
      }
      setActiveModal(modal);
    },
    [refreshDiagnostics, refreshAudioDevices]
  );

  const handleToggleAudio = useCallback(() => {
    void ensureAudio();
  }, [ensureAudio]);

  const handleSelectBayFocus = useCallback((focus: BayFocusMode) => {
    setBayFocus(focus);
    setZoomScale(1.0);
  }, []);

  const handleChangeZoomFactor = useCallback((factor: number) => {
    setZoomScale((z) => Math.max(0.6, Math.min(2.4, Number((z * factor).toFixed(2)))));
  }, []);

  const handlePanelNoteOn = useCallback(
    (midi: number, vel?: number) => handleNoteOn(midi, vel, 1),
    [handleNoteOn]
  );

  const handlePanelNoteOff = useCallback(
    (midi: number) => handleNoteOff(midi, 1),
    [handleNoteOff]
  );

  const handleOpenSaveModal = useCallback(() => {
    setIsSaveModalOpen(true);
  }, []);

  const handleUndoProgram = useCallback(() => {
    const slotId = selectedProgramIdRef.current;
    if (programsRef.current.some((p) => p.id === slotId)) {
      handleSelectProgram(slotId);
    } else {
      handlePanic();
      setProgram(createEmptyProgram());
      setParamHint('INIT · Programa restaurado');
    }
  }, [handleSelectProgram, handlePanic]);

  const handleRegisterMidiExecutor = useCallback(
    (
      exec: (
        controlId: string,
        normalizedValue: number,
        isTrigger: boolean,
        deltaSteps?: number,
        behavior?: MidiControlBehavior
      ) => void
    ) => {
      midiExecutorRef.current = exec;
    },
    []
  );

  const handleOpenBankModal = useCallback(() => {
    setActiveModal('ns4b');
  }, []);

  const handleApplyNordHint = (layerId: LayerId, preset: ParsedInstrumentPreset) => {
    const hint = preset.nordFallbackHint;
    if (hint && (layerId === 'organA' || layerId === 'organB') && hint.organModel) {
      handleUpdateOrgan(layerId, { model: hint.organModel });
    }
    setParamHint(`${layerId.toUpperCase()}: ${preset.name} (${preset.format.toUpperCase()})`);
  };

  const handleOpenExternalImport = useCallback(() => {
    setActiveModal('sonido');
  }, []);

  const handleClosePresetGrid = useCallback(() => {
    setShowPresetGrid(false);
  }, []);

  const handleWebFilesSelectedCb = useCallback(
    (files: FileList) => {
      void handleWebLibraryFiles(files);
    },
    [handleWebLibraryFiles]
  );

  const handleImportFilesCb = useCallback(
    (files: FileList | File[], cat: LibraryCategoryId, sub: string) => {
      void handleImportLibraryFiles(files, cat, sub);
    },
    [handleImportLibraryFiles]
  );

  const handlePickDesktopFilesCb = useCallback(
    (cat: LibraryCategoryId, sub: string) => {
      void handlePickDesktopLibraryFiles(cat, sub);
    },
    [handlePickDesktopLibraryFiles]
  );

  const handleRemoveEntryCb = useCallback(
    (entry: InternalLibraryEntry) => {
      void handleRemoveLibraryEntry(entry);
    },
    [handleRemoveLibraryEntry]
  );

  const handleRefreshLibraryCb = useCallback(() => {
    void handleRefreshLibrary();
  }, [handleRefreshLibrary]);

  const handleSelectEntryCb = useCallback(
    (entry: InternalLibraryEntry, slot?: LayerId) => {
      void handleSelectLibraryEntry(entry, slot);
    },
    [handleSelectLibraryEntry]
  );

  const libraryBrowserNode = useMemo(
    () => (
      <InternalLibraryBrowser
        program={program}
        entries={libraryEntries}
        folderLabel={libraryFolderLabel}
        isScanning={libraryScanning}
        loadingEntryId={libraryLoadingId}
        errorMsg={libraryError}
        onLinkFolder={handleLinkLibraryFolder}
        onWebFilesSelected={handleWebFilesSelectedCb}
        onImportFiles={handleImportFilesCb}
        onPickDesktopFiles={handlePickDesktopFilesCb}
        onOpenDesktopFolder={handleOpenDesktopLibraryFolder}
        onRemoveEntry={handleRemoveEntryCb}
        onRefreshLibrary={handleRefreshLibraryCb}
        onSelectEntry={handleSelectEntryCb}
        onUnloadSlot={handleUnloadLibrarySlot}
        onOpenExternalImport={handleOpenExternalImport}
        onClose={handleClosePresetGrid}
      />
    ),
    [
      program,
      libraryEntries,
      libraryFolderLabel,
      libraryScanning,
      libraryLoadingId,
      libraryError,
      handleLinkLibraryFolder,
      handleWebFilesSelectedCb,
      handleImportFilesCb,
      handlePickDesktopFilesCb,
      handleOpenDesktopLibraryFolder,
      handleRemoveEntryCb,
      handleRefreshLibraryCb,
      handleSelectEntryCb,
      handleUnloadLibrarySlot,
      handleOpenExternalImport,
      handleClosePresetGrid,
    ]
  );

  return (
    <div className="h-[100dvh] w-screen flex flex-col bg-[#0D0F13] text-[#EEF2F6] overflow-hidden">
      <TopBar
        program={program}
        isDirty={isDirty}
        activeOrganLayer={activeOrganLayer}
        activePianoLayer={activePianoLayer}
        activeSynthLayer={activeSynthLayer}
        fxFocusLayer={fxFocusLayer}
        transposeSemitones={transposeSemitones}
        bayFocus={bayFocus}
        showKeybed={showKeybed}
        showFavorites={showPresetGrid}
        activeModal={activeModal}
        audioActive={audioActive}
        midiLearnActive={midiLearnActive}
        armedMidiControlLabel={armedControlLabel}
        mappedCount={midiMappings.length}
        midiInputsCount={midiInputs.length}
        paramHint={paramHint}
        resonanceActive={resonanceActive}
        onSelectOrganLayer={setActiveOrganLayer}
        onSelectPianoLayer={setActivePianoLayer}
        onSelectSynthLayer={setActiveSynthLayer}
        onSelectFxFocusLayer={setFxFocusLayer}
        onToggleScene={handleToggleScene}
        onChangeTranspose={setTransposeSemitones}
        onToggleResonance={handleToggleResonance}
        onToggleFavorites={handleTogglePresetGrid}
        onToggleFullWidth={handleToggleFullWidth}
        onToggleModal={handleToggleModal}
        onToggleAudio={handleToggleAudio}
        onCancelMidiLearn={handleCancelMidiLearn}
        onPanic={handlePanic}
      />

      <main className="flex-1 min-h-0 flex flex-col overflow-y-auto bg-[#0D0F13]">
        <NdMatrixPanel
          program={program}
          programs={programs}
          selectedProgramId={selectedProgramId}
          audioEngine={engineRef.current}
          audioActive={audioActive}
          viewPreset={viewPreset}
          showKeybed={showKeybed}
          buttonStyle={buttonStyle}
          zoomScale={zoomScale}
          textScale={textScale}
          panelTheme={panelTheme}
          bayFocus={bayFocus}
          activeOrganLayer={activeOrganLayer}
          activePianoLayer={activePianoLayer}
          activeSynthLayer={activeSynthLayer}
          fxFocusLayer={fxFocusLayer}
          transposeSemitones={transposeSemitones}
          subscribeActiveNotes={subscribeActiveNotes}
          onSelectOrganLayer={setActiveOrganLayer}
          onSelectPianoLayer={setActivePianoLayer}
          onSelectSynthLayer={setActiveSynthLayer}
          onSelectFxFocusLayer={setFxFocusLayer}
          onChangeTranspose={setTransposeSemitones}
          onSelectViewPreset={setViewPreset}
          onToggleKeybed={handleToggleKeybed}
          onSelectProgram={handleSelectProgram}
          onSelectBayFocus={handleSelectBayFocus}
          onStepModule={stepModuleFocus}
          onChangeZoomFactor={handleChangeZoomFactor}
          onParamHint={handlePanelParamHint}
          onPanic={handlePanic}
          onChangeScene={handleChangeScene}
          onChangeBpm={handleChangeBpm}
          onChangeMasterLevel={handleChangeMasterLevel}
          onChangeCrossfade={handleChangeCrossfade}
          onUpdateLayer={handleUpdateLayer}
          onUpdateOrgan={handleUpdateOrgan}
          onUpdatePiano={handleUpdatePiano}
          onUpdateSynth={handleUpdateSynth}
          onUpdateFx={handleUpdateFx}
          onUpdateMasterComp={handleUpdateMasterComp}
          onNoteOn={handlePanelNoteOn}
          onNoteOff={handlePanelNoteOff}
          onToggleSustain={handleToggleSustain}
          onExportPatch={handleExportPatch}
          onSaveToSlot={handleOpenSaveModal}
          onUndoProgram={handleUndoProgram}
          midiLearnActive={midiLearnActive}
          armedMidiControlId={armedMidiControlId}
          mappedControlIds={mappedControlIds}
          midiMappings={midiMappings}
          onArmMidiControl={handleArmMidiControl}
          onUpsertMidiMapping={handleUpsertMidiMapping}
          onRemoveMidiMapping={handleRemoveMidiMapping}
          onRegisterMidiExecutor={handleRegisterMidiExecutor}
        />

        <ProgramBankGrid
          programs={programs}
          selectedProgramId={selectedProgramId}
          expanded={showPresetGrid}
          showKeybed={showKeybed}
          drawerTab={drawerTab}
          onChangeDrawerTab={setDrawerTab}
          libraryBrowserNode={libraryBrowserNode}
          onToggleExpanded={handleTogglePresetGrid}
          onToggleKeybed={handleToggleKeybed}
          onSelectProgram={handleSelectProgram}
          onToggleFavorite={handleToggleFavorite}
          onClearFavorites={handleClearAllFavorites}
          onSaveCurrentToActiveSlot={handleSaveCurrentToActiveSlot}
          onOpenBankModal={handleOpenBankModal}
        />
      </main>

      <BottomBar
        viewPreset={viewPreset}
        bayFocus={bayFocus}
        buttonStyle={buttonStyle}
        panelTheme={panelTheme}
        zoomScale={zoomScale}
        midiLearnActive={midiLearnActive}
        armedMidiControlId={armedMidiControlId}
        mappedControlIds={mappedControlIds}
        midiMappings={midiMappings}
        onArmMidiControl={handleArmMidiControl}
        onUpsertMidiMapping={handleUpsertMidiMapping}
        onRemoveMidiMapping={handleRemoveMidiMapping}
        onSelectViewPreset={setViewPreset}
        onSelectBayFocus={handleSelectBayFocus}
        onStepModule={stepModuleFocus}
        onChangeButtonStyle={setButtonStyle}
        onChangePanelTheme={handleChangePanelTheme}
        onChangeZoom={setZoomScale}
      />

      {/* Modal Overlay for OPEN .NS4B / AUDIO & MIDI / ? HELP */}
      {activeModal !== 'none' && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-1.5 sm:p-4"
          onClick={() => setActiveModal('none')}
        >
          <div
            className="w-full max-w-5xl max-h-[94dvh] sm:max-h-[88vh] overflow-y-auto bg-[#16181F] border border-[#9E1922]/50 rounded-t-xl sm:rounded-lg shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-3 sm:px-5 py-3 border-b border-[#272A35] flex items-center justify-between gap-2 bg-[#101116] sticky top-0 z-10">
              <h2 className="text-xs sm:text-sm font-mono font-bold text-[#FF6B74] truncate">
                {activeModal === 'ns4b'
                  ? 'DETALLE DO PROGRAMA & TOOLKIT .NS4B'
                  : activeModal === 'sonido'
                    ? `LOAD · PASTAS & TIMBRES POR CANAL · ${program.name}`
                    : activeModal === 'editar'
                      ? `EDITAR MOTORES · ${program.name}`
                      : activeModal === 'rendimiento'
                        ? 'RENDIMIENTO, SPLITS & ROUTING MIDI'
                        : activeModal === 'debug'
                          ? 'CONFIGURAÇÃO DE PLACA DE ÁUDIO, MIDI & MAPEAMENTO'
                          : 'PANEL CONTROLS & SHORTCUTS'}
              </h2>
              <button
                type="button"
                onClick={() => setActiveModal('none')}
                className="p-1 text-zinc-400 hover:text-white cursor-pointer shrink-0"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 sm:p-5 space-y-5">
              {(activeModal === 'editar' || activeModal === 'sonido') && (
                <div className="space-y-4 text-xs">
                  {/* Modal Sub-Tabs: Per-Channel Sample/SoundFont Folders vs Engine Parameters */}
                  <div className="flex flex-wrap items-center gap-2 border-b border-[#252A36] pb-3">
                    <button
                      type="button"
                      onClick={() => setActiveModal('sonido')}
                      className={`px-3 py-1.5 rounded font-mono text-[11px] font-bold border cursor-pointer ${
                        activeModal === 'sonido'
                          ? 'bg-[#8F1922] border-[#C82934] text-white'
                          : 'bg-[#111319] border-[#2C313E] text-zinc-300 hover:text-white'
                      }`}
                    >
                      LOAD · PASTAS &amp; TIMBRES POR CANAL (.SF2 / .SF3 / .SFZ / .NPNO / .NSMP3 / .NSMP4)
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveModal('editar')}
                      className={`px-3 py-1.5 rounded font-mono text-[11px] font-bold border cursor-pointer ${
                        activeModal === 'editar'
                          ? 'bg-[#8F1922] border-[#C82934] text-white'
                          : 'bg-[#111319] border-[#2C313E] text-zinc-300 hover:text-white'
                      }`}
                    >
                      MOTORES &amp; PARÂMETROS (ORGAN / PIANO / SYNTH)
                    </button>
                  </div>

                  {activeModal === 'sonido' ? (
                    <ChannelBanksPanel
                      program={program}
                      audioEngine={engineRef.current}
                      onUpdateLayer={handleUpdateLayer}
                      onApplyNordHint={handleApplyNordHint}
                      onImportNs4pProgram={handleImportPatch}
                    />
                  ) : (
                    <>
                  {/* Organ Section Inspector */}
                  <div className="bg-[#101116] border border-[#272A35] rounded-md p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-[#FF6B74]">ORGAN SECTION</span>
                        {(['organA', 'organB'] as const).map((oid) => (
                          <button
                            key={oid}
                            type="button"
                            onClick={() => setActiveOrganLayer(oid)}
                            className={`px-2.5 py-1 rounded font-mono text-[11px] border cursor-pointer ${
                              activeOrganLayer === oid
                                ? 'bg-[#8F1922] border-[#C82934] text-white'
                                : 'bg-[#171920] border-[#2C2F3A] text-zinc-300'
                            }`}
                          >
                            {oid === 'organA' ? 'Layer A' : 'Layer B'}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateLayer(activeOrganLayer, {
                              enabled: !activeOrganCfg.enabled,
                            })
                          }
                          className={`px-2.5 py-1 rounded font-mono text-[11px] border cursor-pointer ${
                            activeOrganCfg.enabled
                              ? 'bg-emerald-700/80 border-emerald-500 text-white'
                              : 'bg-[#171920] border-[#2C2F3A] text-zinc-400'
                          }`}
                        >
                          {activeOrganCfg.enabled ? 'ATIVADO' : 'DESATIVADO'}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={activeOrganCfg.organ?.model ?? 'B3'}
                          onChange={(e) =>
                            handleUpdateOrgan(activeOrganLayer, {
                              model: e.target.value as OrganParams['model'],
                            })
                          }
                          className="h-7 px-2 bg-[#161820] border border-[#2E323D] rounded text-zinc-200 font-mono"
                        >
                          {(['B3', 'B3 Bass', 'Vox', 'Farfisa', 'Pipe 1', 'Pipe 2'] as const).map((m) => (
                            <option key={m} value={m}>
                              Modelo: {m}
                            </option>
                          ))}
                        </select>
                        <select
                          value={activeOrganCfg.organ?.rotarySpeed ?? 'Slow'}
                          onChange={(e) =>
                            handleUpdateOrgan(activeOrganLayer, {
                              rotarySpeed: e.target.value as OrganParams['rotarySpeed'],
                              rotaryEnabled: e.target.value !== 'Stop',
                            })
                          }
                          className="h-7 px-2 bg-[#161820] border border-[#2E323D] rounded text-zinc-200 font-mono"
                        >
                          <option value="Slow">Rotary: Slow</option>
                          <option value="Fast">Rotary: Fast</option>
                          <option value="Stop">Rotary: Stop</option>
                        </select>
                        <select
                          value={activeOrganCfg.organ?.percussion ?? '3rd'}
                          onChange={(e) =>
                            handleUpdateOrgan(activeOrganLayer, {
                              percussion: e.target.value as OrganParams['percussion'],
                            })
                          }
                          className="h-7 px-2 bg-[#161820] border border-[#2E323D] rounded text-zinc-200 font-mono"
                        >
                          <option value="Off">Perc: Off</option>
                          <option value="2nd">Perc: 2nd</option>
                          <option value="3rd">Perc: 3rd</option>
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateOrgan(activeOrganLayer, {
                              vibratoOn: !activeOrganCfg.organ?.vibratoOn,
                            })
                          }
                          className={`px-2.5 h-7 rounded font-mono border cursor-pointer ${
                            activeOrganCfg.organ?.vibratoOn
                              ? 'bg-[#8F1922] border-[#C82934] text-white'
                              : 'bg-[#161820] border-[#2E323D] text-zinc-400'
                          }`}
                        >
                          Vib {activeOrganCfg.organ?.vibratoMode ?? 'C3'}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-9 gap-2 pt-1">
                      {["16'", "5 1/3'", "8'", "4'", "2 2/3'", "2'", "1 3/5'", "1 1/3'", "1'"].map(
                        (label, dIdx) => {
                          const drawbars = activeOrganCfg.organ?.drawbars ?? [0, 8, 8, 6, 5, 6, 7, 7, 4];
                          const val = drawbars[dIdx] ?? 0;
                          return (
                            <div
                              key={label}
                              className="bg-[#161820] border border-[#262934] rounded p-2 flex flex-col items-center gap-1"
                            >
                              <span className="font-mono text-[10px] text-zinc-400">{label}</span>
                              <input
                                type="range"
                                min={0}
                                max={8}
                                step={1}
                                value={val}
                                onChange={(e) => {
                                  const next = [...drawbars] as OrganParams['drawbars'];
                                  next[dIdx] = Number(e.target.value);
                                  handleUpdateOrgan(activeOrganLayer, { drawbars: next });
                                }}
                                className="w-full accent-[#D92632] cursor-pointer"
                              />
                              <span className="font-mono text-[11px] font-bold text-white">{val}</span>
                            </div>
                          );
                        }
                      )}
                    </div>
                  </div>

                  {/* Piano + Synth Loaded Timbre Status */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="bg-[#101116] border border-[#272A35] rounded-md p-4 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-bold text-[#FF6B74]">PIANO ({activePianoCfg.label})</span>
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateLayer(activePianoLayer, { enabled: !activePianoCfg.enabled })
                          }
                          className={`px-2 py-0.5 rounded font-mono text-[11px] border cursor-pointer ${
                            activePianoCfg.enabled
                              ? 'bg-emerald-700/80 border-emerald-500 text-white'
                              : 'bg-[#171920] border-[#2C2F3A] text-zinc-400'
                          }`}
                        >
                          {activePianoCfg.enabled ? 'ON' : 'OFF'}
                        </button>
                      </div>
                      <div className="bg-[#0B0D12] border border-[#232834] rounded px-3 py-2 text-[11px] font-mono text-zinc-300 flex items-center justify-between gap-2">
                        <span className="truncate">
                          {activePianoCfg.customInstrument
                            ? `[${activePianoCfg.customInstrument.format.toUpperCase()}] ${activePianoCfg.customInstrument.name}`
                            : 'Sem timbre carregado (motor nativo removido)'}
                        </span>
                        <button
                          type="button"
                          onClick={() => setActiveModal('sonido')}
                          className="px-2 py-0.5 rounded bg-[#8F1922] hover:bg-[#B2222D] text-white text-[10px] shrink-0 cursor-pointer"
                        >
                          LOAD
                        </button>
                      </div>
                    </div>

                    <div className="bg-[#101116] border border-[#272A35] rounded-md p-4 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-bold text-[#FF6B74]">SYNTH ({activeSynthCfg.label})</span>
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateLayer(activeSynthLayer, { enabled: !activeSynthCfg.enabled })
                          }
                          className={`px-2 py-0.5 rounded font-mono text-[11px] border cursor-pointer ${
                            activeSynthCfg.enabled
                              ? 'bg-emerald-700/80 border-emerald-500 text-white'
                              : 'bg-[#171920] border-[#2C2F3A] text-zinc-400'
                          }`}
                        >
                          {activeSynthCfg.enabled ? 'ON' : 'OFF'}
                        </button>
                      </div>
                      <div className="bg-[#0B0D12] border border-[#232834] rounded px-3 py-2 text-[11px] font-mono text-zinc-300 flex items-center justify-between gap-2">
                        <span className="truncate">
                          {activeSynthCfg.customInstrument
                            ? `[${activeSynthCfg.customInstrument.format.toUpperCase()}] ${activeSynthCfg.customInstrument.name}`
                            : 'Sem timbre carregado (motor nativo removido)'}
                        </span>
                        <button
                          type="button"
                          onClick={() => setActiveModal('sonido')}
                          className="px-2 py-0.5 rounded bg-[#8F1922] hover:bg-[#B2222D] text-white text-[10px] shrink-0 cursor-pointer"
                        >
                          LOAD
                        </button>
                      </div>
                    </div>
                  </div>
                    </>
                  )}
                </div>
              )}

              {activeModal === 'rendimiento' && (
                <div className="space-y-4">
                  <SplitRouterPanel
                    program={program}
                    midiInputs={midiInputs}
                    selectedMidiInput={selectedMidiInput}
                    midiSupported={midiSupported}
                    onSelectMidiInput={setSelectedMidiInput}
                    onChangeMidiRouting={(midiRouting: MidiRoutingMode) =>
                      setProgram((p) => ({ ...p, midiRouting }))
                    }
                    onChangeSplitPoint={(idx, midiNote) =>
                      setProgram((p) => {
                        const next: [number, number, number] = [...p.splitPoints] as [
                          number,
                          number,
                          number,
                        ];
                        next[idx] = midiNote;
                        return { ...p, splitPoints: next };
                      })
                    }
                    onChangeCrossfade={(splitCrossfade: SplitCrossfade) =>
                      setProgram((p) => ({ ...p, splitCrossfade }))
                    }
                  />
                  <div className="bg-[#101116] border border-[#272A35] rounded-md p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setShowKeybed((v) => !v)}
                        className={`px-3 py-1.5 rounded font-mono border cursor-pointer ${
                          showKeybed
                            ? 'bg-[#8F1922] border-[#C82934] text-white'
                            : 'bg-[#171920] border-[#2C2F3A] text-zinc-300'
                        }`}
                      >
                        Teclado 88: {showKeybed ? 'VISÍVEL' : 'OCULTO'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setProgram((p) => ({ ...p, scene: p.scene === 1 ? 2 : 1 }))}
                        className="px-3 py-1.5 rounded font-mono border bg-[#171920] border-[#2C2F3A] text-zinc-200 cursor-pointer"
                      >
                        Layer Scene: {program.scene === 2 ? 'II' : 'I'}
                      </button>
                    </div>
                    <div className="flex items-center gap-2 font-mono text-zinc-300">
                      <span>Master Level:</span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.02}
                        value={program.masterLevel}
                        onChange={(e) => handleChangeMasterLevel(Number(e.target.value))}
                        className="accent-[#D92632]"
                      />
                      <span>{Math.round(program.masterLevel * 100)}%</span>
                    </div>
                  </div>
                </div>
              )}

              {activeModal === 'ns4b' && (
                <>
                  {programs.length > 0 ? (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {programs.slice(0, 16).map((p, idx) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            handleSelectProgram(p.id);
                            setActiveModal('none');
                          }}
                          className={`px-2.5 py-2 rounded border text-left text-xs font-mono transition-colors cursor-pointer ${
                            p.id === selectedProgramId
                              ? 'bg-[#6E171E] border-[#D6393F] text-white'
                              : 'bg-[#111318] border-[#292C36] text-zinc-300 hover:bg-[#1B1E26]'
                          }`}
                        >
                          <div className="text-[10px] text-zinc-400">{idx + 1} · {p.id}</div>
                          <div className="truncate font-semibold">{p.name}</div>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="bg-[#111318] border border-[#292C36] rounded-md px-4 py-3 text-xs font-mono text-zinc-400">
                      Nenhum timbre nativo no banco. Importe um arquivo <span className="text-zinc-200">.ns4b / .ns4p</span> abaixo ou salve seus próprios timbres.
                    </div>
                  )}
                  <Ns4ToolkitPanel
                    program={program}
                    onImportPatch={handleImportPatch}
                    onImportBank={handleImportBank}
                  />
                </>
              )}

              {activeModal === 'debug' && (
                <AudioMidiModal
                  program={program}
                  audioActive={audioActive}
                  audioSettings={audioSettings}
                  audioDiagnostics={audioDiagnostics}
                  audioOutputs={audioOutputs}
                  midiSupported={midiSupported}
                  midiBackend={midiBackend}
                  midiInputs={midiInputs}
                  midiOutputs={midiOutputs}
                  selectedMidiInput={selectedMidiInput}
                  midiMappings={midiMappings}
                  midiLearnActive={midiLearnActive}
                  armedControlId={armedMidiControlId}
                  midiLogs={midiLogs}
                  onStartAudio={() => {
                    void ensureAudio();
                  }}
                  onUpdateAudioSettings={handleUpdateAudioSettings}
                  onRefreshAudioDevices={(req) => {
                    void refreshAudioDevices(req);
                  }}
                  onOpenAsioControlPanel={
                    isAsioSinkId(audioSettings.outputDeviceId)
                      ? () => {
                          void openNativeAsioControlPanel(audioSettings.outputDeviceId).then((opened) => {
                            if (!opened) {
                              setParamHint('Não foi possível abrir o painel do ASIO4ALL automaticamente.');
                            }
                          });
                        }
                      : undefined
                  }
                  onPickOutputDevice={
                    typeof (navigator.mediaDevices as MediaDevices & { selectAudioOutput?: unknown })
                      ?.selectAudioOutput === 'function'
                      ? () => {
                          const md = navigator.mediaDevices as MediaDevices & {
                            selectAudioOutput?: () => Promise<MediaDeviceInfo>;
                          };
                          void md
                            .selectAudioOutput?.()
                            .then((dev) => {
                              if (dev?.deviceId) {
                                handleUpdateAudioSettings({ outputDeviceId: dev.deviceId });
                              }
                              return refreshAudioDevices(false);
                            })
                            .catch(() => {
                              // User cancelled or blocked
                            });
                        }
                      : undefined
                  }
                  onPlayTestTone={(ch) => {
                    void engineRef.current?.playTestTone(ch);
                  }}
                  onRefreshMidiDevices={() => setMidiRefreshToken((n) => n + 1)}
                  onSelectMidiInput={setSelectedMidiInput}
                  onChangeMidiRouting={(midiRouting: MidiRoutingMode) =>
                    setProgram((p) => ({ ...p, midiRouting }))
                  }
                  onChangeSplitPoint={(idx, midiNote) =>
                    setProgram((p) => {
                      const next: [number, number, number] = [...p.splitPoints] as [
                        number,
                        number,
                        number,
                      ];
                      next[idx] = midiNote;
                      return { ...p, splitPoints: next };
                    })
                  }
                  onChangeCrossfade={(splitCrossfade: SplitCrossfade) =>
                    setProgram((p) => ({ ...p, splitCrossfade }))
                  }
                  onToggleMidiLearn={() => {
                    setMidiLearnActive((prev) => {
                      singleShotLearnRef.current = false;
                      if (prev) setArmedMidiControlId(null);
                      return !prev;
                    });
                  }}
                  onArmControl={handleArmMidiControl}
                  onUpsertMapping={handleUpsertMidiMapping}
                  onRemoveMapping={handleRemoveMidiMapping}
                  onResetDefaultMappings={() => {
                    setMidiMappings(DEFAULT_MIDI_MAPPINGS);
                    persistMidiMappings(DEFAULT_MIDI_MAPPINGS);
                    setParamHint('Mapeamento MIDI restaurado para padrão EN Stage IV');
                  }}
                  onClearAllMappings={() => {
                    setMidiMappings([]);
                    persistMidiMappings([]);
                    setParamHint('Todos os mapeamentos MIDI foram limpos');
                  }}
                  onImportMappings={(imported) => {
                    setMidiMappings(imported);
                    persistMidiMappings(imported);
                    setParamHint(`${imported.length} mapeamentos MIDI importados`);
                  }}
                  onClearLogs={() => {
                    midiLogBufRef.current = [];
                    setMidiLogs([]);
                  }}
                />
              )}

              {activeModal === 'help' && (
                <div className="space-y-4 text-xs text-zinc-300 leading-relaxed font-sans">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="bg-[#101116] border border-[#272A35] rounded p-3.5 space-y-2">
                      <h3 className="font-mono font-bold text-[#FF6B74]">Controles & Atalhos</h3>
                      <p>
                        <strong className="text-white">Teclado do PC:</strong> <span className="font-mono">Z–M</span> (oitava grave), <span className="font-mono">Q–P</span> (oitava aguda), <span className="font-mono">Espaço</span> (pedal Sustain).
                      </p>
                      <p>
                        <strong className="text-white">Zoom por Módulo:</strong> Dê duplo clique em <span className="font-mono">ORGAN</span>, <span className="font-mono">PIANO</span>, <span className="font-mono">PROGRAM</span>, <span className="font-mono">SYNTH</span> ou <span className="font-mono">EFFECTS</span> (ou use <span className="font-mono">AMPLIAR MÓDULO</span>).
                      </p>
                      <p>
                        <strong className="text-white">Escala de Fonte OLED:</strong>
                      </p>
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setTextScale((t) => Math.max(0.85, Number((t - 0.05).toFixed(2))))}
                          className="px-2.5 py-1 bg-[#1D1F27] border border-[#323542] rounded text-white cursor-pointer"
                        >
                          A-
                        </button>
                        <span className="font-mono text-zinc-200">{Math.round(textScale * 100)}%</span>
                        <button
                          type="button"
                          onClick={() => setTextScale((t) => Math.min(1.25, Number((t + 0.05).toFixed(2))))}
                          className="px-2.5 py-1 bg-[#1D1F27] border border-[#323542] rounded text-white cursor-pointer"
                        >
                          A+
                        </button>
                      </div>
                    </div>

                    <div className="bg-[#101116] border border-[#272A35] rounded p-3.5 space-y-2">
                      <h3 className="font-mono font-bold text-[#FF6B74]">Arquitetura 7 Racks Independentes</h3>
                      <p>
                        Cada uma das 7 camadas (<span className="font-mono text-zinc-100">Organ A/B</span>, <span className="font-mono text-zinc-100">Piano A/B</span>, <span className="font-mono text-zinc-100">Synth A/B/C</span>) possui seu próprio rack independente de efeitos (<span className="font-mono text-zinc-100">MOD1</span>, <span className="font-mono text-zinc-100">MOD2</span>, <span className="font-mono text-zinc-100">AMP/EQ</span>, <span className="font-mono text-zinc-100">DELAY</span>, <span className="font-mono text-zinc-100">REVERB</span>).
                      </p>
                      <p>
                        Alterne o foco pelo seletor <span className="font-mono text-zinc-100">FX: ...</span> no topo ou pelos botões de foco no painel <span className="font-mono text-zinc-100">LAYER EFFECTS</span>.
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal para Renomear e Salvar Presets Completos */}
      <SavePresetModal
        isOpen={isSaveModalOpen}
        program={program}
        programsCount={programs.length}
        onClose={() => setIsSaveModalOpen(false)}
        onSave={handleSavePresetModalSubmit}
      />
    </div>
  );
}
