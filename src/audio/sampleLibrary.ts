import { LayerId } from '../types/synth';
import {
  ParsedInstrumentPreset,
  SampleZoneSpec,
  createAudioFilePreset,
  createNpnoPresetFromBuffer,
  parseNordLibraryFile,
  parseNpnoFile,
  parseNs4pFile,
  parseNsmpFile,
  parseSfzFile,
  parseSoundFontFile,
} from './sampleFormats';
import {
  deleteNpnoLayerFromIdb,
  loadAllNpnoFromIdb,
  prewarmNpnoAnchorStrokes,
  prewarmNpnoAnchorStrokesAsync,
  saveNpnoChannelRecordsToIdb,
  updateActiveNpnoInIdb,
} from './nordNpnoDecoder';

const IS_MOBILE_LIB =
  typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const MAX_DECODED_ZONE_BYTES = IS_MOBILE_LIB ? 96 * 1024 * 1024 : 512 * 1024 * 1024;
const MAX_PREWARM_ZONES = IS_MOBILE_LIB ? 18 : 72;
const MAX_PREWARM_BYTES = IS_MOBILE_LIB ? 32 * 1024 * 1024 : 220 * 1024 * 1024;
const MAX_IDB_NPNO_BYTES = IS_MOBILE_LIB ? 64 * 1024 * 1024 : 384 * 1024 * 1024;

export interface ChannelLibraryState {
  layerId: LayerId;
  folderName: string | null;
  presets: ParsedInstrumentPreset[];
  activePresetId: string | null;
  warnings: string[];
}

export class ChannelSampleLibrary {
  private channels = new Map<LayerId, ChannelLibraryState>();
  private decodedBuffers = new Map<SampleZoneSpec, { buffer: AudioBuffer; bytes: number }>();
  private decodedBytesTotal = 0;
  private listeners = new Set<() => void>();
  private idbRestorePromise: Promise<Map<LayerId, ParsedInstrumentPreset>> | null = null;

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit() {
    this.listeners.forEach((fn) => fn());
  }

  public getChannelState(layerId: LayerId): ChannelLibraryState {
    return (
      this.channels.get(layerId) ?? {
        layerId,
        folderName: null,
        presets: [],
        activePresetId: null,
        warnings: [],
      }
    );
  }

  public getActivePreset(layerId: LayerId): ParsedInstrumentPreset | null {
    const st = this.channels.get(layerId);
    if (!st || !st.activePresetId) return null;
    return st.presets.find((p) => p.id === st.activePresetId) ?? null;
  }

  public getResolvedBuffer(zone: SampleZoneSpec): AudioBuffer | null {
    const entry = this.decodedBuffers.get(zone);
    if (!entry) return null;
    // Refresh LRU order
    this.decodedBuffers.delete(zone);
    this.decodedBuffers.set(zone, entry);
    return entry.buffer;
  }

  private storeZoneBuffer(zone: SampleZoneSpec, buffer: AudioBuffer) {
    const prev = this.decodedBuffers.get(zone);
    if (prev) {
      this.decodedBytesTotal = Math.max(0, this.decodedBytesTotal - prev.bytes);
      this.decodedBuffers.delete(zone);
    }
    const bytes = Math.max(4096, buffer.length * buffer.numberOfChannels * 4);
    this.decodedBuffers.set(zone, { buffer, bytes });
    this.decodedBytesTotal += bytes;
    while (this.decodedBytesTotal > MAX_DECODED_ZONE_BYTES && this.decodedBuffers.size > 12) {
      const oldestKey = this.decodedBuffers.keys().next().value;
      if (!oldestKey) break;
      const oldestVal = this.decodedBuffers.get(oldestKey);
      this.decodedBuffers.delete(oldestKey);
      if (oldestVal) {
        this.decodedBytesTotal = Math.max(0, this.decodedBytesTotal - oldestVal.bytes);
      }
    }
  }

  public async resolveZoneBuffer(
    ctx: BaseAudioContext,
    zone: SampleZoneSpec
  ): Promise<AudioBuffer | null> {
    const cached = this.getResolvedBuffer(zone);
    if (cached) return cached;
    const buf = await zone.loadBuffer(ctx);
    if (buf) {
      this.storeZoneBuffer(zone, buf);
    }
    return buf;
  }

  public async prewarmPreset(
    ctx: BaseAudioContext,
    preset: ParsedInstrumentPreset
  ): Promise<void> {
    if (!preset.isPlayableSample) return;
    if (preset.npnoBank) {
      if (preset.npnoBank.isStreamed) {
        await prewarmNpnoAnchorStrokesAsync(preset.npnoBank, ctx);
      } else {
        prewarmNpnoAnchorStrokes(preset.npnoBank, ctx);
      }
      return;
    }
    if (preset.zones.length === 0) return;
    const orderedZones = [...preset.zones].sort(
      (a, b) => Math.abs(a.rootKey - 60) - Math.abs(b.rootKey - 60)
    );
    const limitedZones = orderedZones.slice(0, MAX_PREWARM_ZONES);
    const batchSize = IS_MOBILE_LIB ? 2 : 8;
    let warmedBytes = 0;
    for (let i = 0; i < limitedZones.length; i += batchSize) {
      if (warmedBytes >= MAX_PREWARM_BYTES) break;
      const slice = limitedZones.slice(i, i + batchSize);
      const res = await Promise.all(slice.map((z) => this.resolveZoneBuffer(ctx, z)));
      for (const b of res) {
        if (b) warmedBytes += b.length * b.numberOfChannels * 4;
      }
      if (IS_MOBILE_LIB && i + batchSize < limitedZones.length) {
        await new Promise((r) => setTimeout(r, 12));
      }
    }
  }

  public prewarmLoadedNpnoBanks(ctx: BaseAudioContext) {
    for (const st of this.channels.values()) {
      const active = st.presets.find((p) => p.id === st.activePresetId);
      if (active?.npnoBank) {
        prewarmNpnoAnchorStrokes(active.npnoBank, ctx);
      }
    }
  }

  public async restorePersistedNpno(
    ctx?: BaseAudioContext | null
  ): Promise<Map<LayerId, ParsedInstrumentPreset>> {
    if (!this.idbRestorePromise) {
      this.idbRestorePromise = (async () => {
        const restoredActive = new Map<LayerId, ParsedInstrumentPreset>();
        const rows = await loadAllNpnoFromIdb();
        if (rows.length === 0) return restoredActive;

        const grouped = new Map<LayerId, typeof rows>();
        for (const r of rows) {
          const lid = r.layerId as LayerId;
          const bucket = grouped.get(lid);
          if (bucket) bucket.push(r);
          else grouped.set(lid, [r]);
        }

        for (const [layerId, list] of grouped.entries()) {
          if (this.channels.has(layerId)) continue;
          const presets: ParsedInstrumentPreset[] = [];
          let activeId: string | null = null;
          let folderName: string | null = null;
          for (const rec of list) {
            try {
              const p = createNpnoPresetFromBuffer(rec.buffer, rec.fileName, rec.layerId, ctx);
              p.id = rec.presetId;
              presets.push(p);
              if (rec.active || !activeId) activeId = p.id;
              if (!folderName && rec.folderName) folderName = rec.folderName;
            } catch {
              // Ignora registro corrompido
            }
          }
          if (presets.length > 0) {
            this.channels.set(layerId, {
              layerId,
              folderName,
              presets,
              activePresetId: activeId,
              warnings: [],
            });
            const act = presets.find((p) => p.id === activeId) ?? presets[0];
            if (act) restoredActive.set(layerId, act);
          }
        }

        if (restoredActive.size > 0) {
          this.emit();
        }
        return restoredActive;
      })();
    }

    const res = await this.idbRestorePromise;
    if (ctx) {
      this.prewarmLoadedNpnoBanks(ctx);
    }
    return res;
  }

  public selectPreset(
    layerId: LayerId,
    presetId: string,
    ctx?: BaseAudioContext | null
  ): ParsedInstrumentPreset | null {
    const st = this.getChannelState(layerId);
    const target = st.presets.find((p) => p.id === presetId) ?? null;
    if (!target) return null;
    this.channels.set(layerId, {
      ...st,
      activePresetId: target.id,
    });
    if (target.npnoBank) {
      void updateActiveNpnoInIdb(layerId, target.id);
    }
    if (ctx) {
      void this.prewarmPreset(ctx, target);
    }
    this.emit();
    return target;
  }

  public setPresetForChannel(
    layerId: LayerId,
    preset: ParsedInstrumentPreset,
    ctx?: BaseAudioContext | null,
    folderName?: string | null
  ) {
    const prev = this.getChannelState(layerId);
    const exists = prev.presets.some((p) => p.id === preset.id);
    const nextPresets = exists
      ? prev.presets.map((p) => (p.id === preset.id ? preset : p))
      : [preset];
    this.channels.set(layerId, {
      layerId,
      folderName: folderName ?? prev.folderName,
      presets: nextPresets,
      activePresetId: preset.id,
      warnings: [],
    });
    if (ctx && preset.isPlayableSample && !preset.ns4pProgram) {
      void this.prewarmPreset(ctx, preset);
    }
    this.emit();
  }

  public clearChannel(layerId: LayerId) {
    this.channels.delete(layerId);
    void deleteNpnoLayerFromIdb(layerId);
    this.emit();
  }

  public async loadFilesForChannel(
    layerId: LayerId,
    fileList: FileList | File[],
    ctx?: BaseAudioContext | null,
    append = false
  ): Promise<ChannelLibraryState> {
    const files = Array.from(fileList);
    if (files.length === 0) return this.getChannelState(layerId);

    // Infer folder name if loaded via webkitdirectory
    let folderName: string | null = null;
    const firstRel = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath;
    if (firstRel && firstRel.includes('/')) {
      folderName = firstRel.split('/')[0] || null;
    }

    // Build normalized lookup map for SFZ sample resolution inside folders
    const folderMap = new Map<string, File>();
    files.forEach((f) => {
      const rel = (
        (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name
      )
        .replace(/\\/g, '/')
        .toLowerCase();
      folderMap.set(rel, f);
      folderMap.set(f.name.toLowerCase(), f);
    });

    const warnings: string[] = [];
    const parsedPresets: ParsedInstrumentPreset[] = [];
    const hasSfzInBatch = files.some((f) => f.name.toLowerCase().endsWith('.sfz'));
    const ts = Date.now().toString(36);

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const lower = file.name.toLowerCase();
      const idPrefix = `${layerId}-${ts}-${i}`;

      try {
        if (lower.endsWith('.sf2') || lower.endsWith('.sf3')) {
          const sfPresets = await parseSoundFontFile(file, idPrefix);
          if (sfPresets.length === 0) {
            warnings.push(`${file.name}: nenhum preset válido encontrado.`);
          } else {
            parsedPresets.push(...sfPresets);
          }
        } else if (lower.endsWith('.sfz')) {
          const sfzPreset = await parseSfzFile(file, folderMap, idPrefix);
          if (sfzPreset) {
            if (sfzPreset.zones.length === 0) {
              warnings.push(
                `${file.name}: nenhuma zona de áudio encontrada na pasta selecionada (verifique se os .wav/.ogg estão na mesma pasta).`
              );
            }
            parsedPresets.push(sfzPreset);
          }
        } else if (lower.endsWith('.npno')) {
          const npnoPreset = await parseNpnoFile(file, idPrefix, ctx);
          parsedPresets.push(npnoPreset);
        } else if (
          lower.endsWith('.nsmp4') ||
          lower.endsWith('.nsmp3') ||
          lower.endsWith('.nsmp')
        ) {
          const nsmpPreset = await parseNsmpFile(file, idPrefix, ctx);
          parsedPresets.push(nsmpPreset);
        } else if (lower.endsWith('.ns4p') || lower.endsWith('.ns4')) {
          const ns4pPreset = await parseNs4pFile(file, idPrefix);
          parsedPresets.push(ns4pPreset);
        } else if (
          !hasSfzInBatch &&
          /\.(wav|ogg|flac|mp3|aif|aiff)$/i.test(lower)
        ) {
          // Only expose standalone audio files as presets if this batch isn't an SFZ sample folder
          parsedPresets.push(createAudioFilePreset(file, idPrefix));
        }
      } catch (err) {
        warnings.push(err instanceof Error ? err.message : `Erro ao ler ${file.name}`);
      }
    }

    if (parsedPresets.length === 0 && warnings.length === 0) {
      warnings.push(
        `Nenhum arquivo compatível encontrado (${files[0].name}). Use .npno, .nsmp/.nsmp3/.nsmp4, .sf2, .sf3, .sfz ou .wav/.ogg/.flac.`
      );
    }

    const prev = this.getChannelState(layerId);
    const mergedPresets = append ? [...prev.presets, ...parsedPresets] : parsedPresets;
    const activePreset =
      (append && prev.activePresetId
        ? mergedPresets.find((p) => p.id === prev.activePresetId)
        : undefined) ??
      mergedPresets.find((p) => p.isPlayableSample) ??
      mergedPresets[0] ??
      null;

    const effectiveFolder = folderName ?? (append ? prev.folderName : null);
    const nextState: ChannelLibraryState = {
      layerId,
      folderName: effectiveFolder,
      presets: mergedPresets,
      activePresetId: activePreset?.id ?? null,
      warnings,
    };

    this.channels.set(layerId, nextState);

    // Persist moderate-size .npno binaries in IndexedDB; stream oversized >128MB/384MB directly from disk without duplicating RAM
    const npnoToSave = mergedPresets
      .filter(
        (p) =>
          p.npnoBank?.fileBytes &&
          p.npnoBank.fileBytes.byteLength <= MAX_IDB_NPNO_BYTES
      )
      .map((p) => ({
        presetId: p.id,
        fileName: p.fileName,
        folderName: effectiveFolder,
        active: p.id === nextState.activePresetId,
        buffer: p.npnoBank!.fileBytes!.buffer as ArrayBuffer,
      }));
    void saveNpnoChannelRecordsToIdb(layerId, npnoToSave);

    if (ctx && activePreset) {
      void this.prewarmPreset(ctx, activePreset);
    }
    this.emit();
    return nextState;
  }
}
