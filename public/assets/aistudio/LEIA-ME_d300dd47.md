# Motor de áudio — arquivos em TXT

Este pacote contém todos os 7 arquivos TypeScript recebidos, convertidos para arquivos de texto `.txt`.
O conteúdo de cada arquivo foi preservado; somente a extensão foi acrescentada.

## Como implementar

Antes de integrar o motor ao projeto, renomeie cada arquivo removendo o sufixo `.txt`, para que ele volte a ter a extensão `.ts`.

Exemplos:
- `organDsp.ts.txt` → `organDsp.ts`
- `biquadUtil.ts.txt` → `biquadUtil.ts`
- `pianoDsp.test.ts.txt` → `pianoDsp.test.ts`

Faça isso com todos os arquivos, mantendo os nomes-base e a estrutura de pastas esperada pelo projeto.

## Arquivos incluídos

- `organDsp.test.ts.txt`
- `biquadUtil.ts.txt`
- `pianoDsp.test.ts.txt`
- `organDsp.ts.txt`
- `pianoDsp.ts.txt`
- `reverbFdn.test.ts.txt`
- `StageAudioEngine.ts.txt`

**Observação:** os arquivos `.test.ts` são testes. Mantenha-os como arquivos de teste e não os trate como módulos principais do motor, a menos que o projeto peça isso.
