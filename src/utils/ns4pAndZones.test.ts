import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { ALL_LAYER_IDS } from '../types/synth';
import { createEmptyProgram } from '../data/factoryPrograms';
import {
  extractNs4pSampleReferences,
  parseNs4pBytesToProgram,
  parseNs4pBytesToProgramAsync,
} from './ns4Inspector';
import {
  InternalLibraryEntry,
  matchLibraryEntriesForNs4p,
} from '../audio/internalLibrary';

function encodeUtf16Le(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out[i * 2] = code & 0xff;
    out[i * 2 + 1] = (code >> 8) & 0xff;
  }
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

test('createEmptyProgram sets all 7 layers to full 88-key zone All', () => {
  const prog = createEmptyProgram();
  for (const lid of ALL_LAYER_IDS) {
    assert.equal(prog.layers[lid].zone, 'All', `expected ${lid}.zone to be 'All'`);
  }
});

test('parseNs4pBytesToProgram sets all 7 layers to All even for multi-engine CBIN programs', () => {
  const enc = new TextEncoder();
  const payload = concatBytes(
    enc.encode('CBIN'),
    new Uint8Array([0x00, 0x01, 0x00, 0x00]),
    enc.encode('4n4p\0'),
    enc.encode('White Grand Lrg\0'),
    enc.encode('Hammond B3 Gospel\0'),
    enc.encode('Warm Pad Strings\0')
  );
  const prog = parseNs4pBytesToProgram(payload, 'A11 Worship Split.ns4p', 0);

  assert.equal(prog.id, 'A:11');
  assert.equal(prog.name, 'Worship Split');
  assert.equal(prog.layers.pianoA.enabled, true);
  assert.equal(prog.layers.organA.enabled, true);
  assert.equal(prog.layers.synthA.enabled, true);
  assert.equal(prog.masterCompRatio, 1.0);
  for (const lid of ALL_LAYER_IDS) {
    assert.equal(prog.layers[lid].zone, 'All', `expected ${lid}.zone to be 'All'`);
  }
});

test('parseNs4pBytesToProgram extracts UTF-16LE sample names and embedded generic filename title', () => {
  const enc = new TextEncoder();
  const payload = concatBytes(
    enc.encode('CBIN'),
    new Uint8Array([0x00, 0x01, 0x00, 0x00]),
    encodeUtf16Le('Royal Grand Concert'),
    new Uint8Array([0x00, 0x00]),
    encodeUtf16Le('Imperial Grand.npno'),
    new Uint8Array([0x00, 0x00])
  );
  const prog = parseNs4pBytesToProgram(payload, 'program.ns4p', 0);
  assert.equal(prog.name, 'Royal Grand Concert');
  assert.equal(prog.layers.pianoA.enabled, true);
  assert.equal(prog.layers.pianoA.piano?.model, 'Imperial Grand');

  const refs = extractNs4pSampleReferences(payload, 'A21 program.ns4p');
  assert.ok(refs.some((r) => /imperial grand/i.test(r)));
  assert.ok(refs.some((r) => /royal grand concert/i.test(r)));
});

test('parseNs4pBytesToProgramAsync decompresses embedded zlib payload strings', async () => {
  const enc = new TextEncoder();
  const compressed = deflateSync(Buffer.from('Studio Upright.npno\0Cathedral Pipe Organ\0Warm Pad.nsmp4\0'));
  const payload = concatBytes(
    enc.encode('CBIN'),
    new Uint8Array([0x00, 0x01, 0x00, 0x00]),
    new Uint8Array(compressed)
  );
  const { program, refs } = await parseNs4pBytesToProgramAsync(payload, 'patch.ns4p', 0);
  assert.equal(program.layers.pianoA.enabled, true);
  assert.equal(program.layers.pianoA.piano?.model, 'Studio Upright');
  assert.equal(program.layers.organA.enabled, true);
  assert.equal(program.layers.organA.organ?.model, 'Pipe 1');
  assert.equal(program.layers.synthA.enabled, true);
  assert.ok(refs.some((r) => /studio upright/i.test(r)));
  assert.ok(refs.some((r) => /warm pad/i.test(r)));
});

test('matchLibraryEntriesForNs4p matches compact Nord sample names and strips size/version suffixes', () => {
  const entries: InternalLibraryEntry[] = [
    {
      id: 'p1',
      name: 'WhiteGrand Lrg',
      fileName: 'WhiteGrand_Lrg_5_3.npno',
      relPath: 'PIANO/Grand/WhiteGrand_Lrg_5_3.npno',
      format: 'npno',
      category: 'PIANO',
      subcategory: 'Grand',
      subcategoryId: 'PIANO/Grand',
      sectionEngine: 'piano',
      size: 1024,
      source: 'bundled',
    },
    {
      id: 's1',
      name: 'WarmPad',
      fileName: 'WarmPad_Sml_4_1.nsmp4',
      relPath: 'SYNTH/Pads/WarmPad_Sml_4_1.nsmp4',
      format: 'nsmp4',
      category: 'SYNTH',
      subcategory: 'Pads',
      subcategoryId: 'SYNTH/Pads',
      sectionEngine: 'synth',
      size: 1024,
      source: 'bundled',
    },
  ];
  const matched = matchLibraryEntriesForNs4p(['White Grand', 'Warm Pad'], entries);
  assert.equal(matched.pianoEntry?.id, 'p1');
  assert.equal(matched.synthEntry?.id, 's1');
});
