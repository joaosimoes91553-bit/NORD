import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Library, Piano, Star } from 'lucide-react';
import { StageProgram } from '../types/synth';

export type BankDrawerTab = 'library' | 'programs';

interface ProgramBankGridProps {
  programs: StageProgram[];
  selectedProgramId: string;
  expanded: boolean;
  showKeybed: boolean;
  drawerTab?: BankDrawerTab;
  onChangeDrawerTab?: (tab: BankDrawerTab) => void;
  libraryBrowserNode?: React.ReactNode;
  onToggleExpanded: () => void;
  onToggleKeybed: () => void;
  onSelectProgram: (id: string) => void;
  onToggleFavorite: (id: string) => void;
  onClearFavorites?: () => void;
  onSaveCurrentToActiveSlot: () => void;
  onOpenBankModal: () => void;
}

type BankFilter = 'Favoritos' | 'Todos' | 'Acoustic' | 'Electric Piano' | 'Organ' | 'Synth' | 'Performance';

const ProgramBankGridInner: React.FC<ProgramBankGridProps> = ({
  programs,
  selectedProgramId,
  expanded,
  showKeybed,
  drawerTab = 'library',
  onChangeDrawerTab,
  libraryBrowserNode,
  onToggleExpanded,
  onToggleKeybed,
  onSelectProgram,
  onToggleFavorite,
  onClearFavorites,
  onSaveCurrentToActiveSlot,
  onOpenBankModal,
}) => {
  const [filter, setFilter] = useState<BankFilter>('Favoritos');
  const [bankPage, setBankPage] = useState<number>(0);

  const filtered = useMemo(() => {
    if (filter === 'Favoritos') {
      return programs.filter((p) => p.favorite === true);
    }
    if (filter === 'Todos') return programs;
    return programs.filter((p) => p.category.toLowerCase().includes(filter.toLowerCase()));
  }, [programs, filter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / 16));
  const safeBankPage = Math.min(bankPage, totalPages - 1);

  const slots = useMemo(() => {
    const start = safeBankPage * 16;
    const slice = filtered.slice(start, start + 16);
    const out: Array<{ slotNum: number; program: StageProgram | null }> = [];
    for (let i = 0; i < 16; i++) {
      out.push({ slotNum: start + i + 1, program: slice[i] ?? null });
    }
    return out;
  }, [filtered, safeBankPage]);

  const populatedCount = useMemo(
    () => slots.filter((s) => s.program !== null).length,
    [slots]
  );

  const activeProg = programs.find((p) => p.id === selectedProgramId);
  const activeSlotIdx = activeProg
    ? Math.max(
        1,
        slots.find((s) => s.program?.id === selectedProgramId)?.slotNum ??
          (activeProg.slotIndex || 1)
      )
    : 0;

  const isLibraryActive = Boolean(libraryBrowserNode) && drawerTab === 'library';

  return (
    <section className="safe-px shrink-0 bg-[#0D0F13] px-4 pt-1 pb-1.5 select-none">
      {/* Control Strip */}
      {!expanded ? (
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                onChangeDrawerTab?.('library');
                onToggleExpanded();
              }}
              aria-label="Abrir biblioteca interna de timbres"
              title="Biblioteca Interna de Timbres"
              className="h-5 px-1.5 flex items-center gap-1 rounded-[3px] bg-[#191B22] border border-white/12 text-zinc-200 hover:text-white hover:bg-[#232630] cursor-pointer"
            >
              <ChevronDown className="w-3.5 h-3.5" />
              <Library className="w-3 h-3 text-[#F0A63C]" />
            </button>
            <button
              type="button"
              onClick={onToggleKeybed}
              className={`h-5 px-2 flex items-center gap-1 text-[9px] font-sans font-bold tracking-wider uppercase rounded-[3px] border transition-colors cursor-pointer whitespace-nowrap ${
                showKeybed
                  ? 'bg-[#8F1820] text-white border-[#C42B36]'
                  : 'bg-[#191B22] text-[#C8CDD8] border-white/12 hover:bg-[#232630] hover:text-white'
              }`}
            >
              <Piano className="w-3 h-3" />
              TECLADO 88
            </button>
          </div>
          <span className="text-[10px] font-sans text-[#6D7583] truncate">
            {programs.length} presets | {activeProg ? `Programa carregado | ${activeProg.id}` : 'Banco vazio (Init Program)'} | Biblioteca interna ao lado de TECLADO 88.
          </span>
        </div>
      ) : (
        <div className="touch-scroll-x flex items-center justify-between gap-3 border-t border-[#20222A] pt-2 overflow-x-auto">
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleExpanded}
              aria-label="Recolher biblioteca e programas"
              title="Recolher"
              className="w-7 h-7 flex items-center justify-center rounded-[4px] bg-[#1C1D23] border border-[#2F323D] text-zinc-300 hover:text-white hover:bg-[#262831] cursor-pointer"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>

            {libraryBrowserNode && (
              <div className="flex items-center rounded-[4px] border border-[#2E313B] bg-[#14161D] p-0.5">
                <button
                  type="button"
                  onClick={() => onChangeDrawerTab?.('library')}
                  className={`h-7 px-2.5 flex items-center gap-1.5 text-[11px] font-sans font-bold tracking-wider uppercase rounded-[3px] transition-colors cursor-pointer ${
                    isLibraryActive
                      ? 'bg-[#8F1820] text-white'
                      : 'text-[#A6AEBE] hover:text-white'
                  }`}
                >
                  <Library className="w-3.5 h-3.5" />
                  BIBLIOTECA
                </button>
                <button
                  type="button"
                  onClick={() => onChangeDrawerTab?.('programs')}
                  className={`h-7 px-2.5 flex items-center gap-1.5 text-[11px] font-sans font-bold tracking-wider uppercase rounded-[3px] transition-colors cursor-pointer ${
                    !isLibraryActive
                      ? 'bg-[#8F1820] text-white'
                      : 'text-[#A6AEBE] hover:text-white'
                  }`}
                >
                  PROGRAMAS
                </button>
              </div>
            )}

            {!isLibraryActive && (
              <select
                aria-label="Filtro do Banco de Programas"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value as BankFilter);
                  setBankPage(0);
                }}
                className="h-8 min-w-[168px] px-3 bg-[#191A20] text-[#E6E9EF] text-[12px] font-sans font-medium rounded-[4px] border border-[#2E313B] focus:outline-none focus:border-[#9A2029] cursor-pointer"
              >
                <option value="Favoritos">Favoritos</option>
                <option value="Todos">Todos os Programas</option>
                <option value="Electric Piano">Electric Piano</option>
                <option value="Acoustic">Acoustic Piano</option>
                <option value="Organ">Organ</option>
                <option value="Synth">Synth</option>
                <option value="Performance">Performance</option>
              </select>
            )}

            <button
              type="button"
              onClick={onToggleKeybed}
              className={`h-8 px-3 flex items-center gap-1.5 text-[11px] font-sans font-semibold tracking-wider uppercase rounded-[4px] border transition-colors cursor-pointer whitespace-nowrap ${
                showKeybed
                  ? 'bg-[#8F1820] text-white border-[#C42B36]'
                  : 'bg-[#1A1B21] text-[#C8CDD8] border-[#2E313B] hover:bg-[#252730] hover:text-white'
              }`}
            >
              <Piano className="w-3.5 h-3.5" />
              TECLADO 88
            </button>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {!isLibraryActive && totalPages > 1 && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setBankPage((p) => (p - 1 + totalPages) % totalPages)}
                  className="h-8 px-2 text-[11px] font-mono text-zinc-300 bg-[#1B1C22] border border-[#2E313B] rounded-[4px] hover:bg-[#252730] cursor-pointer"
                  title="Página anterior"
                >
                  ‹
                </button>
                <span className="px-1.5 text-[11px] font-mono text-zinc-300 tabular-nums">
                  PÁG {safeBankPage + 1}/{totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setBankPage((p) => (p + 1) % totalPages)}
                  className="h-8 px-2 text-[11px] font-mono text-zinc-300 bg-[#1B1C22] border border-[#2E313B] rounded-[4px] hover:bg-[#252730] cursor-pointer"
                  title="Próxima página"
                >
                  ›
                </button>
              </div>
            )}
            {!isLibraryActive && filter === 'Favoritos' && filtered.length > 0 && onClearFavorites && (
              <button
                type="button"
                onClick={onClearFavorites}
                title="Remover todos os programas da aba Favoritos"
                className="h-8 px-3 text-[11px] font-sans font-semibold tracking-wider uppercase bg-[#221519] text-[#F29BA3] border border-[#5B252E] rounded-[4px] hover:bg-[#361B22] hover:text-white cursor-pointer"
              >
                LIMPAR FAVS
              </button>
            )}
            {!isLibraryActive && (
              <>
                <button
                  type="button"
                  onClick={onSaveCurrentToActiveSlot}
                  title="Salvar alterações atuais neste programa"
                  className="h-8 px-3 text-[11px] font-sans font-semibold tracking-wider uppercase bg-[#1C1D24] text-[#F0C869] border border-[#473B20] rounded-[4px] hover:bg-[#2A261B] hover:text-[#FFE08C] cursor-pointer"
                >
                  SALVAR NO SLOT
                </button>
                <button
                  type="button"
                  onClick={onOpenBankModal}
                  className="h-8 px-3.5 text-[11px] font-sans font-semibold tracking-wider uppercase bg-[#1C1D24] text-[#D8DCE3] border border-[#2F323D] rounded-[4px] hover:bg-[#262832] hover:text-white cursor-pointer"
                >
                  BANCOS...
                </button>
                <span className="text-[12px] font-mono text-[#9096A2] tabular-nums">
                  {populatedCount} / 16
                </span>
              </>
            )}
            {isLibraryActive && (
              <span className="text-[11px] font-mono text-[#7E8697] truncate hidden sm:inline">
                Até 2 timbres por seção · Clique para carregar
              </span>
            )}
          </div>
        </div>
      )}

      {/* Expanded Body: Internal Library Browser OR 4x4 Performance Slot Grid */}
      {expanded && isLibraryActive && libraryBrowserNode}
      {expanded && !isLibraryActive && (
        <>
          <div className="mt-2.5 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {slots.map(({ slotNum, program }) => {
              const isSelected = program?.id === selectedProgramId;
              const isEmpty = !program;
              return (
                <div
                  key={slotNum}
                  onClick={() => program && onSelectProgram(program.id)}
                  className={`h-[50px] px-2.5 rounded-[5px] border flex items-center gap-2.5 text-left transition-all ${
                    isEmpty
                      ? 'bg-[#16171C] border-[#23252D] text-[#5B606B] cursor-default'
                      : isSelected
                        ? 'bg-[#5A1D23] border-[#B8323B] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_0_14px_rgba(184,50,59,0.22)] cursor-pointer'
                        : 'bg-[#202127] border-[#2E303A] text-[#EAECEF] hover:bg-[#282A33] hover:border-[#434654] cursor-pointer'
                  }`}
                >
                  <span
                    className={`w-7 h-7 rounded-[4px] flex items-center justify-center text-[12px] font-mono font-bold shrink-0 ${
                      isEmpty
                        ? 'bg-[#121318] text-[#5B606B]'
                        : isSelected
                          ? 'bg-[#2B0E12] text-white border border-[#8E2A32]'
                          : 'bg-[#14151A] text-[#D4D8E0] border border-[#292B34]'
                    }`}
                  >
                    {slotNum}
                  </span>

                  <span
                    className={`flex-1 min-w-0 text-[13px] font-sans truncate ${
                      isEmpty ? 'font-normal text-[#686E7A]' : isSelected ? 'font-bold text-white' : 'font-semibold text-[#F0F2F6]'
                    }`}
                  >
                    {program ? program.name : 'Vazio'}
                  </span>

                  {program && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleFavorite(program.id);
                      }}
                      title={program.favorite === true ? 'Remover dos Favoritos' : 'Adicionar aos Favoritos'}
                      aria-label={program.favorite === true ? 'Remover dos Favoritos' : 'Adicionar aos Favoritos'}
                      className="p-1 rounded hover:bg-black/25 cursor-pointer shrink-0"
                    >
                      <Star
                        className={`w-3.5 h-3.5 ${
                          program.favorite === true
                            ? 'fill-[#F5B942] text-[#F5B942]'
                            : 'text-[#6A707C] hover:text-zinc-300'
                        }`}
                      />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <div className="mt-2 flex items-center justify-between text-[11px] font-sans text-[#7D8390]">
            <span>
              {programs.length} programas no banco · {activeProg ? `Programa ativo: ${activeSlotIdx} ${activeProg.name}` : 'Nenhum programa salvo'} · Teclado PC: Z-M / Q-P · Espaço: Sustain
            </span>
          </div>
        </>
      )}
    </section>
  );
};

export const ProgramBankGrid = React.memo(ProgramBankGridInner);
