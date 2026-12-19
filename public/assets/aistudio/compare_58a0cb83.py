#!/usr/bin/env python3
"""Compara a saída do sx_npnodump (C++) com a do decodificador TypeScript de referência.
Uso:  python3 compare.py <dir_ts> <dir_cpp>
Gerar as saídas:
  C++ : ./sx_npnodump arquivo.npno out_cpp
  TS  : esbuild src/engine/nordNpnoDecoder.ts --bundle --platform=node --format=cjs --outfile=dec.cjs
        (com um stub de ../utils/ns4Inspector)  e  node dump_ts.cjs arquivo.npno out_ts
"""
import glob, json, math, os, sys

ts_dir, cpp_dir = sys.argv[1], sys.argv[2]
ok = True

def cmp(a, b, path):
    global ok
    if isinstance(a, dict):
        for k in a:
            if k not in b: print('faltando em C++:', path + '.' + k); ok = False
            else: cmp(a[k], b[k], path + '.' + k)
    elif isinstance(a, list):
        if len(a) != len(b): print('tamanho diferente', path, len(a), len(b)); ok = False; return
        for i, (x, y) in enumerate(zip(a, b)): cmp(x, y, f'{path}[{i}]')
    elif isinstance(a, float) or isinstance(b, float):
        if not math.isclose(a, b, rel_tol=1e-6, abs_tol=1e-5): print('difere', path, a, b); ok = False
    elif a != b:
        print('difere', path, a, b); ok = False

cmp(json.load(open(os.path.join(ts_dir, 'index.json'))), json.load(open(os.path.join(cpp_dir, 'index.json'))), 'index')
n = 0
for f in sorted(glob.glob(os.path.join(ts_dir, '*.f32'))):
    g = os.path.join(cpp_dir, os.path.basename(f))
    if not os.path.exists(g) or open(f, 'rb').read() != open(g, 'rb').read():
        print('PCM difere:', os.path.basename(f)); ok = False
    n += 1
print(f'{n} arquivos PCM comparados ->', 'IDÊNTICO' if ok else 'COM DIFERENÇAS')
sys.exit(0 if ok else 1)
