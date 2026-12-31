import React, { useMemo, useRef, useState } from 'react';
import { Upload, Download, Play, FileCode2, FolderArchive, Loader2, Search, CheckCircle2, AlertTriangle } from 'lucide-react';
import { BinaryInspectionResult, StageProgram } from '../types/synth';
import { inspectPresetOrBinaryFile, InspectProgress, REPO_REFERENCE_DATA } from '../utils/ns4Inspector';
import { renderDemoWav } from '../audio/StageAudioEngine';

interface Ns4ToolkitPanelProps {
  program: StageProgram;
  onImportPatch: (patch: StageProgram, refs?: string[]) => void;
  onImportBank?: (patches: StageProgram[]) => void;
}

export const Ns4ToolkitPanel: React.FC<Ns4ToolkitPanelProps> = ({
  program,
  onImportPatch,
  onImportBank,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [inspection, setInspection] = useState<BinaryInspectionResult | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [progress, setProgress] = useState<InspectProgress | null>(null);
  const [programSearch, setProgramSearch] = useState('');
  const [renderingWav, setRenderingWav] = useState(false);
  const [demoWavUrl, setDemoWavUrl] = useState<string | null>(null);
  const [bankImportedNotice, setBankImportedNotice] = useState<string | null>(null);

  const extractPatchRefs = (patch: StageProgram, extraStrings?: string[]): string[] => {
    const out = new Set<string>();
    if (patch.name?.trim().length >= 3) out.add(patch.name.trim());
    const descMatch = patch.description?.match(/refs:\s*([^)]+)/i);
    if (descMatch) {
      descMatch[1]
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length >= 3)
        .forEach((s) => out.add(s));
    }
    if (extraStrings) {
      for (const s of extraStrings) {
        const clean = s.replace(/\.(npno|nsmp4?|sf2|sf3|sfz)$/i, '').trim();
        if (clean.length >= 3 && !/^(CBIN|4n4p|ns4p|nsp4|s4pr)$/i.test(clean)) {
          out.add(clean);
        }
      }
    }
    return Array.from(out).slice(0, 24);
  };

  const handleFile = async (file: File) => {
    setInspectError(null);
    setBankImportedNotice(null);
    setProgramSearch('');
    setInspecting(true);
    setProgress({ phase: 'reading-header', message: `Abrindo ${file.name}...` });
    try {
      const result = await inspectPresetOrBinaryFile(file, (p) => setProgress(p));
      setInspection(result);
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : 'Falha ao inspecionar arquivo');
    } finally {
      setInspecting(false);
      setProgress(null);
    }
  };

  const filteredExtractedPrograms = useMemo(() => {
    const list = inspection?.extractedPrograms ?? [];
    const q = programSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
    );
  }, [inspection, programSearch]);

  const handleRenderDemo = async () => {
    setRenderingWav(true);
    try {
      if (demoWavUrl) URL.revokeObjectURL(demoWavUrl);
      const blob = await renderDemoWav(program);
      const url = URL.createObjectURL(blob);
      setDemoWavUrl(url);
    } finally {
      setRenderingWav(false);
    }
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(program, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${program.id.replace(':', '-')}_${program.name.toLowerCase().replace(/\s+/g, '_')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Binary / Preset Inspector (.ns4b ZIP streaming + .ns4p CBIN + .json) */}
        <div className="lg:col-span-7 bg-[#14171D] border border-[#232833] rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#232833] pb-3">
            <div>
              <h2 className="text-base font-semibold text-zinc-100">
                NS4 Backup (.ns4b) &amp; Preset Inspector
              </h2>
              <p className="text-xs text-zinc-400">
                Importe <span className="font-mono text-zinc-300">.ns4b</span> (Factory Restore), <span className="font-mono text-zinc-300">.ns4p</span>, <span className="font-mono text-zinc-300">.ns4</span> ou <span className="font-mono text-zinc-300">.json</span> via leitura por fatias sem carregar GBs de samples na RAM
              </p>
            </div>
            <button
              type="button"
              disabled={inspecting}
              onClick={() => fileInputRef.current?.click()}
              className="px-3.5 py-2 text-xs font-medium bg-[#D92632] text-white rounded hover:bg-[#BE1F2A] disabled:opacity-50 transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              {inspecting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Upload className="w-3.5 h-3.5" />
              )}
              <span>{inspecting ? 'Lendo arquivo...' : 'Select Local File'}</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept={
                typeof navigator !== 'undefined' &&
                (/Android/i.test(navigator.userAgent) ||
                  (typeof window !== 'undefined' &&
                    window.matchMedia?.('(pointer: coarse)').matches))
                  ? undefined
                  : '.ns4,.ns4p,.ns4b,.zip,.json,application/json'
              }
              className="hidden"
              onChange={(e) => {
                const input = e.currentTarget;
                const file = input.files?.[0];
                if (file) {
                  void handleFile(file).finally(() => {
                    input.value = '';
                  });
                }
              }}
            />
          </div>

          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const file = e.dataTransfer.files?.[0];
              if (file) void handleFile(file);
            }}
            className="border border-dashed border-[#303746] bg-[#0D1015] rounded-md p-5 text-center"
          >
            {inspecting && progress ? (
              <div className="space-y-2 py-5">
                <Loader2 className="w-6 h-6 text-[#FF6B74] mx-auto animate-spin" />
                <p className="text-sm font-medium text-zinc-200">{progress.message}</p>
                {progress.total && progress.total > 0 && (
                  <div className="max-w-xs mx-auto w-full bg-[#181C24] rounded-full h-1.5 overflow-hidden">
                    <div
                      className="bg-[#D92632] h-full transition-all"
                      style={{
                        width: `${Math.min(100, Math.round(((progress.current ?? 0) / progress.total) * 100))}%`,
                      }}
                    />
                  </div>
                )}
              </div>
            ) : !inspection ? (
              <div className="space-y-1.5 py-3">
                <FileCode2 className="w-6 h-6 text-zinc-500 mx-auto" />
                <p className="text-sm text-zinc-300">
                  Arraste <span className="font-mono text-zinc-200">Nord Stage 4 Factory Restore...ns4b</span> ou arquivos <span className="font-mono text-zinc-200">.ns4p</span> aqui
                </p>
                <p className="text-xs text-zinc-500">
                  Leitura direta via índice ZIP central (<span className="font-mono">File.slice</span>) — nada é enviado pela rede
                </p>
              </div>
            ) : (
              <div className="text-left space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <span className="text-zinc-500 block">File Name</span>
                    <span className="font-mono text-zinc-100 break-all">{inspection.fileName}</span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block">Detected Format</span>
                    <span className="text-amber-400 font-medium">{inspection.detectedFormat}</span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block">Size &amp; Shannon Entropy</span>
                    <span className="font-mono text-zinc-200">
                      {inspection.fileSize.toLocaleString()} bytes · {inspection.entropyBitsPerByte} bits/byte
                    </span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block">Magic Header</span>
                    <span className="font-mono text-sky-400">{inspection.magicHex}</span>
                  </div>
                  <div className="sm:col-span-2">
                    <span className="text-zinc-500 block">
                      SHA-256 Checksum{' '}
                      {inspection.sha256Scope === 'sampled-header-tail'
                        ? '(Cabeçalho 64 KB + Cauda 64 KB — leitura por fatias)'
                        : ''}
                    </span>
                    <span className="font-mono text-[11px] text-zinc-300 break-all">
                      {inspection.sha256}
                    </span>
                  </div>
                </div>

                {inspection.archiveSummary && (
                  <div className="bg-[#11151D] border border-[#283142] rounded p-3 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs text-zinc-100 font-semibold">
                        <FolderArchive className="w-4 h-4 text-[#FF6B74]" />
                        <span>
                          Conteúdo do Backup .ns4b ({inspection.archiveSummary.totalEntries} entradas no índice ZIP)
                        </span>
                      </div>
                      {inspection.extractedPrograms && inspection.extractedPrograms.length > 0 && onImportBank && (
                        <button
                          type="button"
                          onClick={() => {
                            onImportBank(inspection.extractedPrograms!);
                            setBankImportedNotice(
                              `${inspection.extractedPrograms!.length} programas importados para o banco Nord Stage 4.`
                            );
                          }}
                          className="px-3 py-1.5 text-xs font-semibold bg-[#D92632] hover:bg-[#BE1F2A] text-white rounded cursor-pointer"
                        >
                          Importar Todos ({inspection.extractedPrograms.length}) ao Banco
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px] font-mono">
                      <div className="bg-[#090B0E] border border-[#202530] rounded px-2.5 py-1.5">
                        <span className="text-zinc-500 block">Programs (.ns4p)</span>
                        <span className="text-emerald-400 font-bold">{inspection.archiveSummary.programCount}</span>
                      </div>
                      <div className="bg-[#090B0E] border border-[#202530] rounded px-2.5 py-1.5">
                        <span className="text-zinc-500 block">Synth (.ns4s)</span>
                        <span className="text-zinc-200">{inspection.archiveSummary.synthPresetCount}</span>
                      </div>
                      <div className="bg-[#090B0E] border border-[#202530] rounded px-2.5 py-1.5">
                        <span className="text-zinc-500 block">Organ (.ns4o)</span>
                        <span className="text-zinc-200">{inspection.archiveSummary.organPresetCount}</span>
                      </div>
                      <div className="bg-[#090B0E] border border-[#202530] rounded px-2.5 py-1.5">
                        <span className="text-zinc-500 block">Pianos (.npno)</span>
                        <span className="text-zinc-400">{inspection.archiveSummary.pianoSampleCount}</span>
                      </div>
                      <div className="bg-[#090B0E] border border-[#202530] rounded px-2.5 py-1.5">
                        <span className="text-zinc-500 block">Samples (.nsmp4)</span>
                        <span className="text-zinc-400">{inspection.archiveSummary.synthSampleCount}</span>
                      </div>
                    </div>

                    {bankImportedNotice && (
                      <div className="flex items-center gap-2 text-xs text-emerald-400 font-medium pt-1">
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        <span>{bankImportedNotice}</span>
                      </div>
                    )}
                  </div>
                )}

                {inspection.extractedPrograms && inspection.extractedPrograms.length > 0 ? (
                  <div className="bg-[#11141B] border border-[#282E3A] rounded p-3 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-zinc-200">
                        Programas .ns4p extraídos ({filteredExtractedPrograms.length})
                      </span>
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={programSearch}
                          onChange={(e) => setProgramSearch(e.target.value)}
                          placeholder="Filtrar programa..."
                          className="h-7 pl-7 pr-2.5 text-xs bg-[#090B0E] border border-[#252B37] rounded text-zinc-200 focus:outline-none focus:border-[#D92632]"
                        />
                      </div>
                    </div>

                    <div className="max-h-56 overflow-y-auto divide-y divide-[#1D222C] border border-[#1E232E] rounded bg-[#090B0E]">
                      {filteredExtractedPrograms.slice(0, 200).map((prog, idx) => (
                        <div
                          key={`${prog.id}-${idx}`}
                          className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs hover:bg-[#131720]"
                        >
                          <div className="min-w-0 flex items-center gap-2">
                            <span className="font-mono text-[11px] text-amber-400 shrink-0">{prog.id}</span>
                            <span className="text-zinc-100 font-medium truncate">{prog.name}</span>
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#181D27] text-zinc-400 shrink-0">
                              {prog.category}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => onImportPatch(prog, extractPatchRefs(prog))}
                            className="px-2.5 py-1 text-[11px] font-medium bg-[#8F1922] hover:bg-[#BE1F2A] text-white rounded shrink-0 cursor-pointer"
                          >
                            Carregar
                          </button>
                        </div>
                      ))}
                      {filteredExtractedPrograms.length > 200 && (
                        <div className="px-2.5 py-2 text-[11px] text-zinc-500 text-center">
                          Mostrando 200 de {filteredExtractedPrograms.length} programas — use o filtro ou clique em &quot;Importar Todos ao Banco&quot;.
                        </div>
                      )}
                    </div>
                  </div>
                ) : inspection.parsedPatch ? (
                  <div className="flex items-center justify-between bg-[#14171D] border border-[#2C3340] rounded p-3 gap-3">
                    <div className="text-xs text-zinc-200">
                      Patch detectado:{' '}
                      <span className="font-semibold text-amber-400">
                        {inspection.parsedPatch.id} · {inspection.parsedPatch.name}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onImportPatch(
                          inspection.parsedPatch!,
                          extractPatchRefs(inspection.parsedPatch!, inspection.extractedStrings)
                        )
                      }
                      className="px-3 py-1.5 text-xs font-medium bg-[#D92632] text-white rounded shrink-0 cursor-pointer"
                    >
                      Load Patch
                    </button>
                  </div>
                ) : null}

                <div>
                  <div className="text-xs font-medium text-zinc-400 mb-1.5">Hex Header (First 192 bytes)</div>
                  <pre className="bg-[#090B0E] border border-[#202530] rounded p-3 text-[11px] font-mono text-zinc-300 overflow-x-auto leading-relaxed">
                    {inspection.hexPreview.join('\n')}
                  </pre>
                </div>

                {inspection.extractedStrings.length > 0 && (
                  <div>
                    <div className="text-xs font-medium text-zinc-400 mb-1.5">
                      Extracted Strings / Archive Entries ({inspection.extractedStrings.length})
                    </div>
                    <div className="bg-[#090B0E] border border-[#202530] rounded p-2.5 max-h-28 overflow-y-auto flex flex-wrap gap-x-3 gap-y-1 text-[11px] font-mono text-zinc-400">
                      {inspection.extractedStrings.map((str, i) => (
                        <span key={`${str}-${i}`}>{str}</span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {inspectError && (
              <div className="mt-3 text-left bg-[#221215] border border-[#7F1D1D] rounded p-3 text-xs text-red-200 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{inspectError}</span>
              </div>
            )}
          </div>
        </div>

        {/* Offline WAV Render & Archive Manifest */}
        <div className="lg:col-span-5 space-y-6">
          <div className="bg-[#14171D] border border-[#232833] rounded-lg p-5 space-y-4">
            <div className="border-b border-[#232833] pb-3">
              <h2 className="text-base font-semibold text-zinc-100">
                Offline Audio Render &amp; Patch Export
              </h2>
              <p className="text-xs text-zinc-400">
                Replicates <span className="font-mono">ns4 render-demo</span> using Web Audio OfflineAudioContext at 48 kHz stereo
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={renderingWav}
                onClick={handleRenderDemo}
                className="px-4 py-2 text-xs font-semibold bg-[#D92632] text-white rounded hover:bg-[#BE1F2A] disabled:opacity-50 transition-colors flex items-center gap-2 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{renderingWav ? 'Rendering 48 kHz WAV...' : 'Render Demo WAV'}</span>
              </button>

              <button
                type="button"
                onClick={handleExportJson}
                className="px-4 py-2 text-xs font-medium bg-[#1B1F27] border border-[#2B313E] text-zinc-200 rounded hover:border-zinc-500 transition-colors flex items-center gap-2 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export JSON Patch</span>
              </button>
            </div>

            {demoWavUrl && (
              <div className="bg-[#0D1015] border border-[#252A34] rounded-md p-3 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-zinc-300">Rendered 48 kHz Stereo Demo ({program.id})</span>
                  <a
                    href={demoWavUrl}
                    download={`nord-stage4-${program.id.replace(':', '-')}-demo.wav`}
                    className="font-mono text-amber-400 hover:underline"
                  >
                    Download .WAV
                  </a>
                </div>
                <audio controls src={demoWavUrl} className="w-full h-8" />
              </div>
            )}
          </div>

          <div className="bg-[#14171D] border border-[#232833] rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between border-b border-[#232833] pb-2.5">
              <h3 className="text-sm font-semibold text-zinc-100">
                Imported Repository Context
              </h3>
              <span className="text-xs font-mono text-zinc-400">
                {REPO_REFERENCE_DATA.license}
              </span>
            </div>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Source repository <span className="font-mono text-zinc-300">rotozzi09/Nord</span> distributes compiled Windows x86_64 binaries ({REPO_REFERENCE_DATA.archiveVersion}). Because native <span className="font-mono">.exe</span> and <span className="font-mono">.clap</span> plugins cannot execute in a browser, Nord Stage 4 implements the 3-engine / 7-layer synthesis, 4-zone keybed split router, FX chain, and offline WAV/preset toolkit in TypeScript and Web Audio.
            </p>
            <div className="divide-y divide-[#202530] text-xs">
              {REPO_REFERENCE_DATA.binariesInArchive.map((b) => (
                <div key={b.name} className="py-1.5 flex items-center justify-between gap-2">
                  <span className="font-mono text-zinc-200">{b.name}</span>
                  <span className="text-zinc-400 truncate">{b.role}</span>
                  <span className="font-mono text-zinc-500 shrink-0">{b.size}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
