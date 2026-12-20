import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Upload,
  X,
  AlertCircle,
  Music2,
} from 'lucide-react';
import { LayerId, StageProgram } from '../types/synth';
import {
  InternalLibraryEntry,
  LIBRARY_CATEGORY_TREE,
  LibraryCategoryId,
  formatLibraryBytes,
  getSectionSlots,
} from '../audio/internalLibrary';

interface InternalLibraryBrowserProps {
  program: StageProgram;
  entries: InternalLibraryEntry[];
  folderLabel: string | null;
  isScanning: boolean;
  loadingEntryId: string | null;
  errorMsg: string | null;
  onLinkFolder: () => Promise<'linked' | 'cancelled' | 'fallback-input'>;
  onWebFilesSelected: (files: FileList) => void;
  onRefreshLibrary: () => void;
  onSelectEntry: (entry: InternalLibraryEntry, targetSlot?: LayerId) => void;
  onUnloadSlot: (layerId: LayerId) => void;
  onOpenExternalImport: () => void;
  onClose: () => void;
}

const FORMAT_BADGE_LABELS: Record<InternalLibraryEntry['format'], string> = {
  npno: 'NPNO',
  nsmp: 'NSMP',
  nsmp3: 'NSMP3',
  nsmp4: 'NSMP4',
  ns4p: 'NS4P',
  sf2: 'SF2',
  sf3: 'SF3',
  sfz: 'SFZ',
  wav: 'WAV',
  ogg: 'OGG',
  flac: 'FLAC',
  mp3: 'MP3',
  aif: 'AIF',
  'organ-native': 'ORG',
};

const FORMAT_BADGE_STYLE: Record<InternalLibraryEntry['format'], string> = {
  npno: 'bg-[#12302B] text-[#45E0C7] border-[#215C52]',
  nsmp: 'bg-[#211E38] text-[#B7A6FF] border-[#3F386E]',
  nsmp3: 'bg-[#211E38] text-[#B7A6FF] border-[#3F386E]',
  nsmp4: 'bg-[#261D3D] text-[#C8B8FF] border-[#513D85]',
  ns4p: 'bg-[#36161B] text-[#FF8A93] border-[#782730]',
  sf2: 'bg-[#1B2635] text-[#7FB9FF] border-[#2F4666]',
  sf3: 'bg-[#1B2635] text-[#7FB9FF] border-[#2F4666]',
  sfz: 'bg-[#1B2635] text-[#7FB9FF] border-[#2F4666]',
  wav: 'bg-[#24262E] text-[#C8CDD8] border-[#3A3E4B]',
  ogg: 'bg-[#24262E] text-[#C8CDD8] border-[#3A3E4B]',
  flac: 'bg-[#24262E] text-[#C8CDD8] border-[#3A3E4B]',
  mp3: 'bg-[#24262E] text-[#C8CDD8] border-[#3A3E4B]',
  aif: 'bg-[#24262E] text-[#C8CDD8] border-[#3A3E4B]',
  'organ-native': 'bg-[#332412] text-[#F5B756] border-[#664620]',
};

const SECTION_META: Record<
  'piano' | 'organ' | 'synth',
  { label: string; accent: string; slots: [LayerId, LayerId] }
> = {
  piano: { label: 'PIANO', accent: '#2FD0B8', slots: ['pianoA', 'pianoB'] },
  organ: { label: 'ORGAN', accent: '#F0A63C', slots: ['organA', 'organB'] },
  synth: { label: 'SYNTH', accent: '#9A87FF', slots: ['synthA', 'synthB'] },
};

function getSlotLabel(program: StageProgram, layerId: LayerId): { name: string; format: string; occupied: boolean } {
  const layer = program.layers[layerId];
  if (!layer) return { name: 'Vazio', format: '', occupied: false };
  if (layer.customInstrument?.name) {
    return {
      name: layer.customInstrument.presetName || layer.customInstrument.name,
      format: (layer.customInstrument.format || '').toUpperCase(),
      occupied: true,
    };
  }
  if (layer.engine === 'organ' && layer.enabled && layer.organ) {
    return {
      name: `Organ ${layer.organ.model}`,
      format: 'ORG',
      occupied: true,
    };
  }
  return { name: 'Vazio', format: '', occupied: false };
}

export const InternalLibraryBrowser: React.FC<InternalLibraryBrowserProps> = ({
  program,
  entries,
  folderLabel,
  isScanning,
  loadingEntryId,
  errorMsg,
  onLinkFolder,
  onWebFilesSelected,
  onRefreshLibrary,
  onSelectEntry,
  onUnloadSlot,
  onOpenExternalImport,
  onClose,
}) => {
  const [expandedCats, setExpandedCats] = useState<Record<LibraryCategoryId, boolean>>({
    PIANO: true,
    'OUTROS INSTRUMENTOS': true,
    SYNTH: true,
  });
  const [selectedSubcategoryId, setSelectedSubcategoryId] = useState<string>('PIANO/Grand');
  const [searchQuery, setSearchQuery] = useState('');
  const [replacePending, setReplacePending] = useState<{
    entry: InternalLibraryEntry;
    section: 'piano' | 'organ' | 'synth';
    slotA: LayerId;
    slotB: LayerId;
  } | null>(null);

  const webFolderInputRef = useRef<HTMLInputElement | null>(null);

  const countsBySubcategory = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of entries) {
      map.set(e.subcategoryId, (map.get(e.subcategoryId) ?? 0) + 1);
    }
    return map;
  }, [entries]);

  const countsByCategory = useMemo(() => {
    const map = new Map<LibraryCategoryId, number>();
    for (const e of entries) {
      map.set(e.category, (map.get(e.category) ?? 0) + 1);
    }
    return map;
  }, [entries]);

  const selectedSubDef = useMemo(() => {
    for (const cat of LIBRARY_CATEGORY_TREE) {
      const found = cat.subcategories.find((s) => s.id === selectedSubcategoryId);
      if (found) return found;
    }
    return LIBRARY_CATEGORY_TREE[0].subcategories[3]; // PIANO/Grand
  }, [selectedSubcategoryId]);

  const activeSection: 'piano' | 'organ' | 'synth' =
    selectedSubDef.sectionEngine === 'organ'
      ? 'organ'
      : selectedSubDef.sectionEngine === 'piano'
        ? 'piano'
        : 'synth';

  const trimmedQuery = searchQuery.trim().toLowerCase();

  const visibleEntries = useMemo(() => {
    const base = trimmedQuery
      ? entries.filter(
          (e) =>
            e.name.toLowerCase().includes(trimmedQuery) ||
            e.fileName.toLowerCase().includes(trimmedQuery) ||
            e.subcategory.toLowerCase().includes(trimmedQuery) ||
            e.category.toLowerCase().includes(trimmedQuery) ||
            e.format.toLowerCase().includes(trimmedQuery)
        )
      : entries.filter((e) => e.subcategoryId === selectedSubDef.id);

    return [...base].sort((a, b) => {
      if (a.source === 'native-organ' && b.source !== 'native-organ') return -1;
      if (b.source === 'native-organ' && a.source !== 'native-organ') return 1;
      return a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' });
    });
  }, [entries, trimmedQuery, selectedSubDef.id]);

  const sampleFileCount = useMemo(
    () => entries.filter((e) => e.source !== 'native-organ').length,
    [entries]
  );

  const getLoadedBadges = (entry: InternalLibraryEntry): LayerId[] => {
    if (entry.format === 'ns4p') return [];
    const sec: 'piano' | 'organ' | 'synth' =
      entry.sectionEngine === 'organ'
        ? 'organ'
        : entry.sectionEngine === 'piano'
          ? 'piano'
          : 'synth';
    const [slotA, slotB] = getSectionSlots(sec);
    const out: LayerId[] = [];
    for (const sid of [slotA, slotB]) {
      const layer = program.layers[sid];
      if (!layer) continue;
      if (entry.source === 'native-organ' && entry.organPreset) {
        if (
          layer.enabled &&
          !layer.customInstrument &&
          layer.organ?.model === entry.organPreset.model &&
          layer.organ.drawbars.join(',') === entry.organPreset.drawbars.join(',')
        ) {
          out.push(sid);
        }
      } else if (
        layer.customInstrument &&
        (layer.customInstrument.fileName === entry.fileName ||
          layer.customInstrument.name === entry.name)
      ) {
        out.push(sid);
      }
    }
    return out;
  };

  const handleCardClick = (entry: InternalLibraryEntry) => {
    if (loadingEntryId) return;

    if (entry.format === 'ns4p') {
      setReplacePending(null);
      onSelectEntry(entry);
      return;
    }

    const section: 'piano' | 'organ' | 'synth' =
      entry.sectionEngine === 'organ'
        ? 'organ'
        : entry.sectionEngine === 'piano'
          ? 'piano'
          : 'synth';
    const [slotA, slotB] = getSectionSlots(section);
    const statusA = getSlotLabel(program, slotA);
    const statusB = getSlotLabel(program, slotB);

    const loadedIn = getLoadedBadges(entry);
    if (loadedIn.length > 0) {
      setReplacePending(null);
      onSelectEntry(entry, loadedIn[0]);
      return;
    }

    if (!statusA.occupied) {
      setReplacePending(null);
      onSelectEntry(entry, slotA);
      return;
    }
    if (!statusB.occupied) {
      setReplacePending(null);
      onSelectEntry(entry, slotB);
      return;
    }

    setReplacePending({ entry, section, slotA, slotB });
  };

  const handleLinkClick = async () => {
    const result = await onLinkFolder();
    if (result === 'fallback-input') {
      webFolderInputRef.current?.click();
    }
  };

  const sectionMeta = SECTION_META[activeSection];
  const slotAStatus = getSlotLabel(program, sectionMeta.slots[0]);
  const slotBStatus = getSlotLabel(program, sectionMeta.slots[1]);
  const synthCLayer = activeSection === 'synth' ? program.layers.synthC : null;
  const synthCExternalActive =
    synthCLayer && (synthCLayer.enabled || Boolean(synthCLayer.customInstrument));

  return (
    <div className="mt-2 rounded-[5px] border border-[#2B2F3B] bg-[#111319] overflow-hidden shadow-[0_12px_32px_rgba(0,0,0,0.45)]">
      {/* Hidden Web folder picker fallback */}
      <input
        ref={webFolderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onWebFilesSelected(e.target.files);
          }
          e.target.value = '';
        }}
      />

      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#161922] border-b border-[#262A35]">
        <div className="flex items-center gap-2 min-w-0 flex-1 max-w-md">
          <div className="relative flex-1 min-w-[160px]">
            <Search className="w-3.5 h-3.5 text-[#7A8190] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar timbre, categoria ou formato..."
              className="w-full h-7 pl-8 pr-7 bg-[#0E1015] border border-[#2D313E] rounded-[4px] text-[11px] font-sans text-[#EAEEF5] placeholder:text-[#666D7B] focus:outline-none focus:border-[#C42B36]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Limpar busca"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#7A8190] hover:text-white cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          {folderLabel && (
            <span
              title={`Pasta vinculada: ${folderLabel}`}
              className="hidden md:inline-flex items-center gap-1 px-2 h-7 rounded-[4px] bg-[#0E1015] border border-[#272B37] text-[10px] font-mono text-[#98A0B0] truncate max-w-[180px]"
            >
              <FolderOpen className="w-3 h-3 text-[#F0A63C] shrink-0" />
              <span className="truncate">{folderLabel}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={isScanning}
            onClick={() => void handleLinkClick()}
            title="Vincular pasta local da biblioteca (.npno, .nsmp, .ns4p, .sf2, .sf3, .sfz, .wav)"
            className="h-7 px-2.5 rounded-[4px] bg-[#1F232F] hover:bg-[#2A3040] border border-[#353B4C] text-[#EAEFF7] text-[11px] font-sans font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[#F0A63C]" />
            <span>{isScanning ? 'Indexando...' : 'Vincular Pasta'}</span>
          </button>

          <button
            type="button"
            disabled={isScanning}
            onClick={onRefreshLibrary}
            title="Atualizar biblioteca interna"
            aria-label="Atualizar biblioteca interna"
            className="h-7 w-7 rounded-[4px] bg-[#191C25] hover:bg-[#252936] border border-[#2E3240] text-[#B8C0CF] hover:text-white flex items-center justify-center cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
          </button>

          <button
            type="button"
            onClick={onOpenExternalImport}
            title="Abrir importação externa de arquivos avulsos (LOAD)"
            className="h-7 px-2.5 rounded-[4px] bg-[#191C25] hover:bg-[#252936] border border-[#2E3240] text-[#C8D0DF] hover:text-white text-[11px] font-sans font-medium flex items-center gap-1.5 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Importar Externo</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            title="Fechar biblioteca e voltar ao teclado"
            aria-label="Fechar biblioteca"
            className="h-7 w-7 rounded-[4px] bg-[#24161A] hover:bg-[#3A1E24] border border-[#59262E] text-[#F29BA3] hover:text-white flex items-center justify-center cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Main Split Body */}
      <div className="flex flex-col md:flex-row h-[300px] sm:h-[318px] min-h-0">
        {/* Left Category Tree */}
        <aside className="w-full md:w-[228px] shrink-0 bg-[#0E1015] border-b md:border-b-0 md:border-r border-[#242833] overflow-y-auto max-h-[120px] md:max-h-none p-2 space-y-1.5">
          {LIBRARY_CATEGORY_TREE.map((cat) => {
            const isOpen = expandedCats[cat.id];
            const catCount = countsByCategory.get(cat.id) ?? 0;
            return (
              <div key={cat.id} className="space-y-0.5">
                <button
                  type="button"
                  onClick={() =>
                    setExpandedCats((prev) => ({ ...prev, [cat.id]: !prev[cat.id] }))
                  }
                  className="w-full px-2 py-1 rounded-[4px] flex items-center justify-between gap-1.5 text-left hover:bg-[#191D26] cursor-pointer"
                >
                  <span className="flex items-center gap-1.5 min-w-0">
                    {isOpen ? (
                      <ChevronDown className="w-3 h-3 text-[#7D8595] shrink-0" />
                    ) : (
                      <ChevronRight className="w-3 h-3 text-[#7D8595] shrink-0" />
                    )}
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: cat.accent }}
                    />
                    <span className="text-[10px] font-mono font-bold tracking-wider text-[#DDE2EC] truncate">
                      {cat.label}
                    </span>
                  </span>
                  <span className="text-[10px] font-mono text-[#6F7787] tabular-nums shrink-0">
                    {catCount}
                  </span>
                </button>

                {isOpen && (
                  <div className="pl-3 space-y-0.5">
                    {cat.subcategories.map((sub) => {
                      const active = !trimmedQuery && selectedSubcategoryId === sub.id;
                      const count = countsBySubcategory.get(sub.id) ?? 0;
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          onClick={() => {
                            setSearchQuery('');
                            setReplacePending(null);
                            setSelectedSubcategoryId(sub.id);
                          }}
                          className={`w-full px-2 py-1 rounded-[4px] flex items-center justify-between gap-2 text-left text-[11px] font-sans transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#8F1820]/90 text-white font-semibold border border-[#C42B36]/80'
                              : 'text-[#B2B9C7] hover:bg-[#1A1E28] hover:text-white border border-transparent'
                          }`}
                        >
                          <span className="truncate">{sub.label}</span>
                          <span
                            className={`text-[10px] font-mono tabular-nums shrink-0 ${
                              active
                                ? 'text-white/90'
                                : count > 0
                                  ? 'text-[#8F99AC]'
                                  : 'text-[#4C5361]'
                            }`}
                          >
                            {count}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </aside>

        {/* Right Browser Area */}
        <div className="flex-1 min-w-0 flex flex-col bg-[#12151C] overflow-hidden">
          {/* Active Section 2-Slot Bar */}
          <div className="shrink-0 px-3 py-2 bg-[#161923] border-b border-[#242834] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Layers className="w-3.5 h-3.5 shrink-0" style={{ color: sectionMeta.accent }} />
              <span className="text-[10px] font-mono font-bold tracking-wider text-[#DCE1EB] uppercase">
                {trimmedQuery
                  ? `BUSCA: "${searchQuery.trim()}"`
                  : `${selectedSubDef.category} / ${selectedSubDef.label}`}
              </span>
              <span className="text-[10px] font-mono text-[#6F7889]">
                · Máx. 2 timbres em {sectionMeta.label}
              </span>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              {[
                { label: 'SLOT A', id: sectionMeta.slots[0], status: slotAStatus },
                { label: 'SLOT B', id: sectionMeta.slots[1], status: slotBStatus },
              ].map((slot) => (
                <div
                  key={slot.id}
                  className={`h-6 pl-2 pr-1 rounded-[4px] border flex items-center gap-1.5 text-[10px] font-mono max-w-[205px] ${
                    slot.status.occupied
                      ? 'bg-[#1D222E] border-[#384052] text-[#F1F4F9]'
                      : 'bg-[#101218] border-[#242833] text-[#666E7D]'
                  }`}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{
                      backgroundColor: slot.status.occupied ? sectionMeta.accent : '#3E4452',
                    }}
                  />
                  <span className="font-bold text-[#9DA6B8] shrink-0">
                    {slot.label.replace('SLOT ', '')}:
                  </span>
                  <span className="truncate font-sans font-medium">
                    {slot.status.name}
                  </span>
                  {slot.status.occupied && (
                    <button
                      type="button"
                      onClick={() => onUnloadSlot(slot.id)}
                      title={`Descarregar ${slot.label}`}
                      aria-label={`Descarregar ${slot.label}`}
                      className="ml-0.5 p-0.5 rounded hover:bg-[#3A1E24] text-[#8E96A8] hover:text-[#FF9AA2] cursor-pointer shrink-0"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              ))}
              {synthCExternalActive && (
                <span className="text-[9px] font-mono text-[#7C8496]" title="Slot C carregado externamente via LOAD">
                  +C ext.
                </span>
              )}
            </div>
          </div>

          {/* Error Banner */}
          {errorMsg && (
            <div className="shrink-0 mx-3 mt-2 px-2.5 py-1.5 rounded-[4px] bg-[#2B1418] border border-[#6E2630] text-[#FFA3AA] text-[11px] font-sans flex items-center gap-2">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{errorMsg}</span>
            </div>
          )}

          {/* Replace Slot A / Slot B Prompt (enforces max 2 timbres per section) */}
          {replacePending && (
            <div className="shrink-0 mx-3 mt-2 px-3 py-2 rounded-[4px] bg-[#24161B] border border-[#A62D38] flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-sans text-[#F7E8EA] min-w-0">
                <strong className="text-[#FF8A93]">
                  {SECTION_META[replacePending.section].label} cheio (2/2):
                </strong>{' '}
                substituir qual timbre por <strong className="text-white">{replacePending.entry.name}</strong>?
              </div>
              <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const target = replacePending;
                    setReplacePending(null);
                    onSelectEntry(target.entry, target.slotA);
                  }}
                  className="h-6 px-2.5 rounded-[3px] bg-[#8F1820] hover:bg-[#AD2029] border border-[#C42B36] text-white text-[10px] font-mono font-bold cursor-pointer max-w-[190px] truncate"
                >
                  Substituir A: {getSlotLabel(program, replacePending.slotA).name}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = replacePending;
                    setReplacePending(null);
                    onSelectEntry(target.entry, target.slotB);
                  }}
                  className="h-6 px-2.5 rounded-[3px] bg-[#8F1820] hover:bg-[#AD2029] border border-[#C42B36] text-white text-[10px] font-mono font-bold cursor-pointer max-w-[190px] truncate"
                >
                  Substituir B: {getSlotLabel(program, replacePending.slotB).name}
                </button>
                <button
                  type="button"
                  onClick={() => setReplacePending(null)}
                  className="h-6 px-2 rounded-[3px] bg-[#1A1D25] hover:bg-[#272B36] border border-[#363B4B] text-[#C8D0DF] text-[10px] font-mono cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}

          {/* Scrollable Instrument Grid */}
          <div className="flex-1 min-h-0 overflow-y-auto p-3">
            {visibleEntries.length === 0 ? (
              <div className="h-full min-h-[160px] flex flex-col items-center justify-center text-center px-4">
                <Music2 className="w-7 h-7 text-[#4B5263] mb-2" />
                <p className="text-[12px] font-sans font-semibold text-[#D6DCE6]">
                  {trimmedQuery
                    ? 'Nenhum timbre encontrado para esta busca'
                    : sampleFileCount === 0
                      ? 'Nenhuma pasta de samples vinculada ainda'
                      : `Nenhum arquivo em ${selectedSubDef.category} / ${selectedSubDef.label}`}
                </p>
                <p className="mt-1 text-[11px] font-sans text-[#7D8596] max-w-md">
                  {trimmedQuery
                    ? 'Tente outro nome ou limpe a busca para navegar pelas categorias.'
                    : 'Vincule uma pasta com seus arquivos .npno, .nsmp, .nsmp3, .nsmp4, .ns4p, .sf2, .sf3, .sfz ou .wav para carregamento automático ao clicar.'}
                </p>
                <div className="mt-3 flex items-center gap-2 flex-wrap justify-center">
                  <button
                    type="button"
                    onClick={() => void handleLinkClick()}
                    className="h-7 px-3 rounded-[4px] bg-[#8F1820] hover:bg-[#A8202A] border border-[#C42B36] text-white text-[11px] font-sans font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    Vincular Pasta
                  </button>
                  <button
                    type="button"
                    onClick={onOpenExternalImport}
                    className="h-7 px-3 rounded-[4px] bg-[#1C202B] hover:bg-[#262C3A] border border-[#323849] text-[#D8DEE9] text-[11px] font-sans font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Importar Externo (LOAD)
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2">
                {visibleEntries.map((entry) => {
                  const isLoading = loadingEntryId === entry.id;
                  const loadedBadges = getLoadedBadges(entry);
                  const isLoaded = loadedBadges.length > 0;
                  const sizeLabel = formatLibraryBytes(entry.size);
                  const badgeStyle = FORMAT_BADGE_STYLE[entry.format];
                  const badgeText = FORMAT_BADGE_LABELS[entry.format];

                  return (
                    <button
                      key={entry.id}
                      type="button"
                      disabled={Boolean(loadingEntryId && !isLoading)}
                      onClick={() => handleCardClick(entry)}
                      className={`group text-left rounded-[5px] border px-2.5 py-2 transition-all cursor-pointer disabled:opacity-60 ${
                        isLoaded
                          ? 'bg-[#251A1F] border-[#B8323B] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                          : 'bg-[#181B24] border-[#282D3A] hover:bg-[#212532] hover:border-[#41495E]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[12px] font-sans font-semibold text-[#F0F3F8] group-hover:text-white leading-snug line-clamp-2 min-w-0">
                          {entry.name}
                        </span>
                        {isLoading ? (
                          <Loader2 className="w-3.5 h-3.5 text-[#FF8A93] animate-spin shrink-0 mt-0.5" />
                        ) : (
                          loadedBadges.length > 0 && (
                            <span className="flex items-center gap-0.5 shrink-0">
                              {loadedBadges.map((sid) => (
                                <span
                                  key={sid}
                                  className="px-1.5 py-0.5 rounded-[3px] bg-[#8F1820] text-white text-[9px] font-mono font-bold leading-none"
                                >
                                  {sid.endsWith('A') ? 'A' : 'B'}
                                </span>
                              ))}
                            </span>
                          )
                        )}
                      </div>

                      <div className="mt-1.5 flex items-center justify-between gap-2">
                        <span
                          className={`px-1.5 py-0.5 rounded-[3px] border text-[9px] font-mono font-bold tracking-wide leading-none ${badgeStyle}`}
                        >
                          {badgeText}
                        </span>
                        <span className="text-[10px] font-mono text-[#7C8598] truncate">
                          {trimmedQuery
                            ? entry.subcategory
                            : sizeLabel || (entry.source === 'native-organ' ? 'Motor interno' : '')}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
