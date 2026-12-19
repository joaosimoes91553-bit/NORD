# WX Stage IV — reconstrução do caminho de áudio e DSP

Data: 19/12/2026  
Binário: `WX_Stage_IV_extracted.vst3`  
Tamanho: 196,850,688 bytes  
SHA-256: `b79dbd05b05e0d216fdfe5fa4ad6cf601114f03d1be8a8314f3d11e2acd1bcc5`

## Resultado principal

O caminho interno de áudio foi localizado. O plugin não é apenas um carregador de samples: há um processador JUCE com um renderer próprio, estruturas de voz, envelopes, LFO, filtros e processamento em blocos.

## 1. Caminho de processamento

| Endereço | Papel observado | Evidência |
|---|---|---|
| `0x1802C7E50` | callback compatível com `processBlock` | recebe buffer de áudio e buffer MIDI; processa eventos e transfere áudio interno para as saídas |
| `0x18001F6A0` | subdivisão externa do bloco | chama o renderer em blocos de até 256 amostras |
| `0x18001F720` | renderer principal | subdivide internamente em segmentos menores (até 32 amostras), coordena vozes, envelopes, modulação, mistura e filtro |
| `0x18001EFA0` | atualização/agendamento de estados de voz/evento | percorre estruturas de voz e filas internas; sem nome de símbolo recuperado |
| `0x180061D00` | filtro DSP | aplica três seções biquad em cascata |
| `0x18005F000` / `0x18005F980` | seleção/atualização de zonas | percorrem tabelas de 128 notas e calculam atributos relacionados a zona, pitch e velocity |
| `0x18005D960` | inicialização de nota/voz | seleciona slot de nota, inicializa estado e sementes de modulação |
| `0x1800633C0` | suporte de oscilador/voz e mistura | gera/atualiza tabela senoidal e dados por nota; sem semântica completa atribuída ainda |

O renderer usa seis ponteiros/buffers internos em offsets próximos de `0x2BF98` a `0x2C010`. A rotina de callback superior lê dados de buffers internos/ring buffer e os entrega ao host.

## 2. Estrutura de vozes e MIDI

A inicialização de nota em `0x18005D960`:
- valida o número de nota MIDI (`0..127`);
- trabalha com slots de voz indexados por nota;
- o registro base de cada nota tem stride `0xB0`;
- inicializa flags, estado de reprodução e valores de modulação pseudoaleatória;
- usa um gerador congruencial linear com constantes observadas no código.

A função `0x18005D8E0` soma flags de atividade em 128 slots, organizados em grupos. `0x18005DED0` trata mudança de estado de pedal/nota e `0x18005E0D0` limpa estados de voz em lote. A rotina de MIDI em torno de `0x18001A3B0` chama a inicialização de nota `0x18005D960`.

## 3. Envelope recuperado

As funções `0x180003070`, `0x180003290`, `0x1800032A0` e `0x1800032B0` formam um envelope de três tempos com os estados:

- `0`: off;
- `1`: attack;
- `2`: decay;
- `3`: hold/sustain;
- `4`: release.

O estado tem campos compatíveis com:

| Offset | Campo inferido |
|---|---|
| `+0x00` | estágio |
| `+0x08` | nível atual (double) |
| `+0x10` | incremento de attack |
| `+0x18` | multiplicador de decay |
| `+0x20` | multiplicador de release |
| `+0x28` | flag de hold após attack |

### Curvas exatas observadas

Com `SR` como sample rate e parâmetros normalizados entre 0 e 1:

\[
A = \max(1, 0.0005\,SR\,(1 + attack\cdot127/40.2)^8)
\]
\[
attackStep = 1/A
\]

\[
D = \max(1, 0.003\,SR\,(1 + decay\cdot127/54.1)^{7.958})
\]
\[
decayMultiplier = e^{-4.605170185988091/D}
\]

\[
R = \max(1, 0.003\,SR\,(1 + release\cdot127/54.1)^{7.958})
\]
\[
releaseMultiplier = e^{-4.605170185988091/R}
\]

`4.605170185988091` é `ln(100)`, portanto os multiplicadores exponenciais caem até aproximadamente -40 dB no tempo mapeado. O limiar de encerramento observado é `1e-5`. Se `decay >= 0.999`, o envelope passa de attack para hold em vez de decay.

O renderer atualiza três estruturas de envelope por voz. A configuração vem de três blocos de parâmetros internos, em offsets do processador `0x2C0A0`, `0x2C0B0` e `0x2C0C0`. A atribuição definitiva de cada bloco a amp/filter/mod ainda precisa ser cruzada com a tabela de IDs.

## 4. LFO e modulação

`0x180003350` contém acumulador de fase, wrap de fase e geração pseudoaleatória com LCG. Há seleção de modos por inteiro e múltiplos caminhos de forma de onda. A identificação exata do nome de cada modo ainda não foi fechada.

`0x180002FD0` combina uma base de parâmetro com três fontes de modulação e limita o resultado a uma faixa normalizada. Isso indica uma camada explícita de mod matrix, não apenas valores estáticos.

## 5. Filtro recuperado

`0x180061D00` configura três estruturas de coeficientes nos offsets `+0x38`, `+0x70` e `+0xA8`, depois processa as amostras em cascata. O estado por seção é compatível com biquad em forma direta transposta II:

\[
y=b_0x+z_1
\]
\[
z_1=b_1x-a_1y+z_2
\]
\[
z_2=b_2x-a_2y
\]

As rotinas de coeficientes `0x18000E610`, `0x18000E710` e `0x18000E7E0` usam seno/cosseno e limitam a frequência máxima a `0.45 * sampleRate`. A estrutura de três seções está confirmada; o mapeamento exato de cada variante para os modos de filtro ainda está em análise.

## 6. Leitor de arquivos Nord

O dispatcher `0x180053DA0` valida o envelope `CBIN` e lê o tipo no offset `0x08`:
- `nsmp` → parser `0x180063920`;
- `npno` → parser `0x180054290`.

O parser `.npno` localiza o corpo `CNSP`, lê campos big-endian, usa mapa MIDI de 128 notas e registros de zona com stride `0x76` no arquivo / `0x70` na estrutura interna.

O parser `.nsmp` reconhece layouts com cabeçalho `NSMP` em offsets `+0x18` ou `+0x2C` e percorre estruturas/chunks.

### Decoder de frame recuperado: `0x180056140`

A rotina de inicialização `0x1800560A0` prepara o estado do leitor a partir do objeto de sample e do registro de zona. A rotina `0x180056140` foi seguida até os dois caminhos de leitura:

- **PCM16 direto:** lê amostras estéreo intercaladas de 16 bits com sinal e as expande para inteiros de 32 bits.
- **Predição diferencial comprimida:** lê blocos, extrai resíduos com sinal de um bitstream e reconstrói cada canal usando quatro amostras históricas.

O cabeçalho do bloco é o segundo byte do bloco:
- `bitWidth = header & 0x1F`;
- `predictorOrder = header >> 5`;
- valores de cabeçalho `>= 0xA0`, ordem zero ou largura zero são rejeitados.

O bloco avança em passos de `blockWords * 2` bytes; o payload começa dois bytes depois do início do bloco. O decoder lê palavras de 16 bits em big-endian e consome os bits menos significativos primeiro. Cada resíduo é sign-extended a partir de `bitWidth` bits.

A tabela de predição em `0x18BA38630` contém:

| Ordem | Coeficientes |
|---:|---|
| 1 | `1, 0, 0, 0` |
| 2 | `2, -1, 0, 0` |
| 3 | `3, -3, 1, 0` |
| 4 | `4, -6, 4, -1` |

Para cada canal, o valor reconstruído é a soma do resíduo com o produto escalar dos quatro valores históricos pelos coeficientes. O histórico é deslocado a cada frame. O cálculo de capacidade do bloco observado é `floor((blockWords*16 - 16)/(channels*bitWidth)) - 64` frames.

A configuração do leitor é montada a partir destes campos observados:
- objeto de sample: canais em `+0xA8`, palavras por bloco em `+0xAC`, ponteiro/limite de dados comprimidos em `+0x18`/`+0x20`, base PCM em `+0x1E0`;
- registro de zona: offset base comprimido em `+0x00`, frames em `+0x0C`, número de blocos em `+0x10`, históricos L/R em `+0x14`/`+0x24`, offset inicial PCM em `+0x60`.

O renderer converte os inteiros do decoder usando o fator `1/16384` e chama o decoder dentro do caminho de playback (`0x18001FF82`). A rotina de interpolação usa quatro pontos por canal e os coeficientes `-2.5`, `-0.5` e `1.5`, compatíveis com interpolação cúbica Catmull–Rom.

O decoder foi implementado em `NordSampleFrameReader` e testado com casos sintéticos de PCM16 estéreo e de bloco preditivo comprimido. **O que falta agora é conectar os campos reais extraídos do parser `.npno`/`.nsmp` a `NordSampleStreamConfig` e validar com um arquivo Nord real.**

## 7. Código C++ inicial

`WXStageRecoveredCore.hpp` é um núcleo independente e compilável que implementa:
- envelope com curvas e estados recuperados;
- leitor de frame Nord para PCM16 e predição diferencial comprimida;
- conversão para float com escala `1/16384`;
- interpolação cúbica de quatro pontos compatível com o renderer;
- reprodução de zonas PCM, loop, velocity e três layers A/B/C;
- estrutura de três biquads (coeficientes provisórios; o mapeamento exato das três variantes ainda está em análise).

**Limites do código atual:** ainda não abre um `.npno` ou `.nsmp` sozinho. É necessário extrair do parser os ponteiros, offsets, contagens, canais, tamanho de bloco e históricos iniciais para montar `NordSampleStreamConfig`. O filtro e o restante da síntese ainda não são uma reprodução integral do DSP original.

## 8. Próximas tarefas técnicas

1. Mapear a construção do objeto de sample pelo parser `.nsmp` e preencher automaticamente `NordSampleStreamConfig`.
2. Validar o decoder contra samples reais embutidos no VST3 e ajustar os campos de bloco/offset se necessário.
3. Conectar o parser `.npno`/`.nsmp` ao leitor e ao `SampleVoice` sem pré-decodificar bibliotecas inteiras.
4. Cruzar os IDs `synthASound.*`, `synthBSound.*`, `synthCSound.*` com os três blocos de envelope e os parâmetros do filtro.
5. Identificar os modos de LFO e o mapeamento de `voicePrio`/`arpRun` para o scheduler.

## 9. Arquivos auxiliares

- `WX_Stage_IV_DSP_routines.asm`: disassembly das rotinas relevantes de renderer, envelope, filtro, voz e callback.
- `WX_Stage_IV_sample_decoder_and_interpolator.asm`: inicialização do leitor, decoder e interpolação de quatro pontos.
- `WX_Stage_IV_CBIN_dispatch.asm`: dispatcher de arquivos Nord.
- `WX_Stage_IV_NPNO_parser.asm`: parser de piano.
- `WX_Stage_IV_NSMP_parser.asm`: parser de samples.
- `WXStageRecoveredCore.hpp`: núcleo C++ inicial, testado com compilação C++20.
- `WXStageRecoveredCore_tests.cpp`: testes sintéticos do caminho PCM16 e do decoder preditivo.
