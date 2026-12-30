# Motor de áudio: alterações, validação e limites

## Arquivos
- `src/audio/StageAudioEngine.ts` (alterado): integração dos módulos abaixo.
- Novos: `reverbFdn.ts`, `organDsp.ts`, `pianoDsp.ts`, `synthDsp.ts`, `biquadUtil.ts`, testes `*.test.ts`, `testSupport.ts`.
- `package.json`: script `test:audio` e devDependency `node-web-audio-api` (só para testes).
- `wxStageDsp.ts`: não alterado.

## O que mudou
- Piano (.npno): crossfade entre camadas de velocity; filtro de brilho por velocity; release por registro;
  ruído de key-off sintetizado (controle releaseNoise, antes sem efeito); ressonância simpática por 12 filtros comb;
  abertura estéreo para fontes mono.
- Órgão: drawbars em 3 dB/passo; foldback; leakage; key click separado; percussão de disparo único com 1' mudo;
  vibrato/chorus com profundidade realista; Leslie de dois rotores (crossover, doppler, AM, aceleração).
- Synth nativo (ns4p): LP24/HP24 de 24 dB/oitava; portamento (Mono/Legato); LFO (inclui S&H) e vibrato;
  legato sem retrigger com prioridade de última nota.
- Geral: voice stealing por prioridade; reverb com IR gerado por FDN de 8 linhas; drive com oversampling 4x no desktop;
  Q de lowpass/highpass corrigido (no Web Audio é em dB).

## Mudanças que você vai OUVIR em presets existentes
- Drawbars intermediários ficam mais baixos (lei real de 3 dB).
- LP24/HP24 ficam menos íngremes que antes (antes eram 3 seções, ~36 dB/oitava).
- Reverb, release do piano por registro e brilho por velocity soam diferentes.

## Validação
`npm run test:audio` (81 testes), `tsc --noEmit` e `vite build`. Os testes renderizam o código real em um
OfflineAudioContext do Node (`node-web-audio-api`), que NÃO é o motor do Chrome/WebView.
Caminhos mobile: testes de integração repetidos com userAgent Android (não é um aparelho).

## Não validado
- Escuta humana, hardware real, Electron, Android, iOS, latência e dropouts.
- Legato/voice stealing dentro da classe do engine (noteOn/noteOff): testados só o retune da voz e a função de prioridade.

## Não feito / limites
- Os formatos carregados não trazem amostras de release, key-off ou ressonância de pedal: são modelos algorítmicos.
- Nada aqui reproduz algoritmos do Nord Stage 4 (não são públicos).
- Piano SF2/SFZ e piano ns4p sintetizado não receberam as melhorias do caminho .npno.
- Compressor, chorus, flanger, phaser e EQ: sem revisão (só correção de Q onde indicado).
- MIDI: aftertouch, expression (CC11) e meio pedal não implementados (App.tsx não foi alterado).
- Modelagem analógica de filtro (ladder) e órgão com drawbars em tempo real em notas já tocando exigiriam AudioWorklet.
- Custo: o cenário órgão + Leslie + reverb renderizou ~1,4x mais lento que o original (medição offline).
- O IR do reverb é gerado na thread principal ao mudar o ajuste (~6 a 70 ms nesta máquina, já aquecida).
