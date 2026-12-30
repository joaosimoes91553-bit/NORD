import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  glideTimeSec,
  pickVoiceToSteal,
  planSynthFilter,
  planSynthLfo,
  planSynthVibrato,
  renderSampleHoldSamples,
} from './synthDsp';
import { BUTTERWORTH4_Q_LINEAR, linearQToDb } from './biquadUtil';

describe('synthDsp - glideTimeSec', () => {
  it('returns 0 when glide is off and increases monotonically up to 1.2s', () => {
    assert.equal(glideTimeSec(undefined), 0);
    assert.equal(glideTimeSec(0), 0);
    assert.equal(glideTimeSec(0.004), 0);
    const low = glideTimeSec(0.2);
    const mid = glideTimeSec(0.5);
    const high = glideTimeSec(1);
    assert.ok(low > 0.002 && low < mid && mid < high);
    assert.ok(Math.abs(high - 1.2) < 1e-6);
  });
});

describe('synthDsp - pickVoiceToSteal', () => {
  it('prioritizes sustained same-note and sustained voices while protecting fresh notes, bass, and top melody', () => {
    const now = 2000;
    const voices = [
      { note: 36, sustained: false, velocity: 100, startedAtMs: 500 }, // bass
      { note: 60, sustained: false, velocity: 90, startedAtMs: 1980 }, // very young (<60 ms)
      { note: 64, sustained: true, velocity: 70, startedAtMs: 800 }, // pedal-held middle
      { note: 84, sustained: false, velocity: 110, startedAtMs: 400 }, // top melody
    ];
    assert.equal(pickVoiceToSteal(voices, 72, now), 2);
    assert.equal(pickVoiceToSteal(voices, 64, now), 2); // sustained same-note stolen first
    assert.equal(pickVoiceToSteal([], 60, now), -1);
  });
});

describe('synthDsp - planSynthFilter', () => {
  it('builds 1 section for LP12/BP12 and 2 Butterworth sections for LP24/HP24', () => {
    const lp12 = planSynthFilter('LP12', 2);
    assert.equal(lp12.length, 1);
    assert.equal(lp12[0].type, 'lowpass');
    assert.ok(Math.abs(lp12[0].qParam - linearQToDb(2)) < 1e-9);

    const bp12 = planSynthFilter('BP12', 3.5);
    assert.equal(bp12.length, 1);
    assert.equal(bp12[0].type, 'bandpass');
    assert.equal(bp12[0].qParam, 3.5);

    const lp24 = planSynthFilter('LP24', 1.2);
    assert.equal(lp24.length, 2);
    assert.equal(lp24[0].type, 'lowpass');
    assert.ok(Math.abs(lp24[0].qParam - linearQToDb(BUTTERWORTH4_Q_LINEAR[0])) < 1e-9);

    const hp24 = planSynthFilter('HP24', 6);
    assert.equal(hp24.length, 2);
    assert.equal(hp24[0].type, 'highpass');
    assert.ok(hp24[1].qParam > hp24[0].qParam);
  });
});

describe('synthDsp - LFO, vibrato, and sample-and-hold buffer', () => {
  it('plans LFO targets and S&H waveform', () => {
    const off = planSynthLfo({ lfoDest: 'Off', lfoAmount: 1, lfoRate: 4, lfoWaveform: 'Sine' });
    assert.equal(off.active, false);

    const both = planSynthLfo({ lfoDest: 'Both', lfoAmount: 0.5, lfoRate: 5, lfoWaveform: 'S&H' });
    assert.equal(both.active, true);
    assert.equal(both.shape, 'sampleHold');
    assert.equal(both.rateHz, 5);
    assert.ok(both.pitchCents > 0 && both.filterCents > 0);
  });

  it('plans Off, Wheel, Delay, and On vibrato modes', () => {
    assert.equal(planSynthVibrato('Off').active, false);
    const wheel = planSynthVibrato('Wheel');
    assert.equal(wheel.active, true);
    assert.equal(wheel.wheelControlled, true);
    const delay = planSynthVibrato('Delay');
    assert.equal(delay.active, true);
    assert.ok(delay.delaySec > 0 && delay.fadeSec > 0);
  });

  it('renders deterministic stepped S&H samples bounded in [-1, 1]', () => {
    const a = renderSampleHoldSamples(48000, 8);
    const b = renderSampleHoldSamples(48000, 8);
    assert.equal(a.length, 48000);
    assert.deepEqual(a, b);
    for (const v of a) {
      assert.ok(Number.isFinite(v) && v >= -1.0001 && v <= 1.0001);
    }
  });
});
