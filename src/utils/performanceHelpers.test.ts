import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMidiMappingIndex,
  detectConstrainedRenderEnv,
  diffActiveNotes,
  lookupMidiMappings,
  shouldProbeWindowsAsioBridge,
} from './performanceHelpers.ts';
import type { MidiMapping } from '../types/midiAudio.ts';

test('detectConstrainedRenderEnv identifies software rendering and dual-core machines', () => {
  assert.equal(
    detectConstrainedRenderEnv({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      deviceMemory: 16,
      hardwareConcurrency: 4,
      webglSupported: false,
      webglRenderer: null,
    }),
    true
  );

  assert.equal(
    detectConstrainedRenderEnv({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      deviceMemory: 16,
      hardwareConcurrency: 8,
      webglSupported: true,
      webglRenderer: 'Apple Software Renderer',
    }),
    true
  );

  assert.equal(
    detectConstrainedRenderEnv({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      deviceMemory: 16,
      hardwareConcurrency: 12,
      webglSupported: true,
      webglRenderer: 'ANGLE (NVIDIA GeForce RTX 3060 Direct3D11)',
    }),
    false
  );
});

test('shouldProbeWindowsAsioBridge only probes on Windows desktops', () => {
  assert.equal(
    shouldProbeWindowsAsioBridge({ electronPlatform: 'win32', isAndroid: false, isDesktopOrLocal: true }),
    true
  );
  assert.equal(
    shouldProbeWindowsAsioBridge({ electronPlatform: 'darwin', isAndroid: false, isDesktopOrLocal: true }),
    false
  );
  assert.equal(
    shouldProbeWindowsAsioBridge({ navigatorPlatform: 'MacIntel', isAndroid: false, isDesktopOrLocal: true }),
    false
  );
  assert.equal(
    shouldProbeWindowsAsioBridge({ navigatorPlatform: 'Linux x86_64', isAndroid: false, isDesktopOrLocal: true }),
    false
  );
  assert.equal(
    shouldProbeWindowsAsioBridge({ navigatorPlatform: 'Win32', isAndroid: false, isDesktopOrLocal: true }),
    true
  );
});

test('buildMidiMappingIndex and lookupMidiMappings return exact matches in O(1)', () => {
  const mappings: MidiMapping[] = [
    { controlId: 'wheel:mod', msgType: 'cc', channel: 0, number: 1, min: 0, max: 1, invert: false, behavior: 'absolute' },
    { controlId: 'wheel:pitch', msgType: 'pb', channel: 1, number: 0, min: 0, max: 1, invert: false, behavior: 'absolute' },
    { controlId: 'pedal:sustain', msgType: 'cc', channel: 2, number: 64, min: 0, max: 1, invert: false, behavior: 'momentary' },
  ];
  const idx = buildMidiMappingIndex(mappings);

  // Unmapped NoteOn returns empty without allocating matches
  assert.equal(lookupMidiMappings(idx, 0x90, 60, 100, 1, false, false).length, 0);

  // CC1 matches when mod wheel enabled, filtered when disabled
  assert.equal(lookupMidiMappings(idx, 0xb0, 1, 80, 3, false, false).length, 1);
  assert.equal(lookupMidiMappings(idx, 0xb0, 1, 80, 3, true, false).length, 0);

  // Channel-specific CC64 only matches ch 2
  assert.equal(lookupMidiMappings(idx, 0xb0, 64, 127, 1, false, false).length, 0);
  assert.equal(lookupMidiMappings(idx, 0xb0, 64, 127, 2, false, false).length, 1);

  // Pitch bend respects channel & disable flag
  assert.equal(lookupMidiMappings(idx, 0xe0, 0, 64, 1, false, false).length, 1);
  assert.equal(lookupMidiMappings(idx, 0xe0, 0, 64, 1, false, true).length, 0);
});

test('diffActiveNotes computes added and removed keys accurately', () => {
  const prev = new Set([60, 64, 67]);
  const next = new Set([64, 67, 71]);
  const d = diffActiveNotes(prev, next);
  assert.equal(d.unchanged, false);
  assert.deepEqual(d.added, [71]);
  assert.deepEqual(d.removed, [60]);

  const same = diffActiveNotes(prev, new Set([60, 64, 67]));
  assert.equal(same.unchanged, true);
  assert.deepEqual(same.added, []);
  assert.deepEqual(same.removed, []);
});
