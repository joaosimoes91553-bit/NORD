import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  VOICE_ENGINE_HEADROOM,
  buildTanhDriveCurve,
  computeAmpDriveStaging,
  computeLayerLevelGain,
  computeMasterGainLinear,
  computeUnisonCompensation,
  computeVelocityGain,
  shapeVelocity,
} from './audioDynamics';
import { LayerConfig } from '../types/synth';

function makeLayer(overrides: Partial<LayerConfig>): LayerConfig {
  return {
    id: 'pianoA',
    label: 'Piano A',
    shortLabel: 'PNO A',
    engine: 'piano',
    midiChannel: 1,
    enabled: true,
    level: 0.86,
    pan: 0,
    octave: 0,
    zone: 'All',
    outputBus: '1-2',
    piano: {
      model: 'White Grand',
      timbre: 'Mid',
      brightness: 0.7,
      stringResonance: 0.5,
      releaseNoise: 0.2,
      decay: 2.5,
      softRelease: false,
      unison: 0,
      touch: 'Medium',
      dynComp: 0,
    },
    ...overrides,
  };
}

describe('audioDynamics - master & fader gain tapers', () => {
  it('progressively attenuates Master Level across 100% -> 50% -> 18% -> 0%', () => {
    assert.equal(computeMasterGainLinear(0), 0);
    assert.equal(computeMasterGainLinear(0.005), 0);

    const steps = [0.1, 0.18, 0.35, 0.5, 0.75, 1.0].map(computeMasterGainLinear);
    for (let i = 1; i < steps.length; i++) {
      assert.ok(steps[i] > steps[i - 1], `Expected monotonic increase at step ${i}`);
    }

    const g18 = computeMasterGainLinear(0.18);
    const g50 = computeMasterGainLinear(0.5);
    const g100 = computeMasterGainLinear(1.0);
    const db18vs100 = 20 * Math.log10(g18 / g100);
    const db50vs100 = 20 * Math.log10(g50 / g100);

    assert.ok(db18vs100 <= -20, `18% Master must be >= 20 dB quieter than 100%, got ${db18vs100.toFixed(1)} dB`);
    assert.ok(db50vs100 <= -8, `50% Master must be >= 8 dB quieter than 100%, got ${db50vs100.toFixed(1)} dB`);
    assert.equal(g100, 1.0, `100% Master should reach unity, got ${g100}`);
  });

  it('progressively attenuates channel faders across 100% -> 50% -> 18% -> 0%', () => {
    assert.equal(computeLayerLevelGain(0), 0);
    const g18 = computeLayerLevelGain(0.18);
    const g50 = computeLayerLevelGain(0.5);
    const g86 = computeLayerLevelGain(0.86);
    const g100 = computeLayerLevelGain(1);

    assert.ok(g18 > 0 && g18 < 0.1, `18% fader should be deeply attenuated, got ${g18}`);
    assert.ok(g50 > g18 * 3 && g50 < 0.45);
    assert.ok(g86 > 0.75 && g100 === 1);
  });

  it('keeps forte (vel 127) single notes healthy and multi-note chords below hard clipping', () => {
    const piano = makeLayer({ level: 0.86, piano: { ...makeLayer({}).piano!, unison: 3 } });
    const vel127 = computeVelocityGain(127, piano);
    const uni = computeUnisonCompensation(3);
    const defaultNotePeak =
      vel127 *
      VOICE_ENGINE_HEADROOM.npno *
      1.0 *
      (uni.dryScale + uni.wetGain) *
      computeLayerLevelGain(0.86) *
      computeMasterGainLinear(0.78);
    assert.ok(
      defaultNotePeak >= 0.3 && defaultNotePeak <= 0.75,
      `Default forte note peak ${defaultNotePeak.toFixed(3)} out of punchy clean range`
    );

    // 4-note dense forte chord with polyHeadroom = 1 / sqrt(1 + 3 * 0.25)
    const polyHeadroom = 1 / Math.sqrt(1 + 3 * 0.25);
    const chordRmsEstimate = defaultNotePeak * polyHeadroom * Math.sqrt(4);
    assert.ok(chordRmsEstimate < 0.95, `4-note forte chord sum ${chordRmsEstimate.toFixed(3)} risks limiter fuzz`);
  });
});

describe('audioDynamics - velocity sensitivity', () => {
  it('gives real wide dynamic range on Piano Medium/Heavy touch', () => {
    const pianoMed = makeLayer({ piano: { ...makeLayer({}).piano!, touch: 'Medium', dynComp: 0 } });
    const pianoHeavy = makeLayer({ piano: { ...makeLayer({}).piano!, touch: 'Heavy', dynComp: 0 } });

    const medSoft = computeVelocityGain(16, pianoMed);
    const medLoud = computeVelocityGain(127, pianoMed);
    const heavySoft = computeVelocityGain(16, pianoHeavy);
    const heavyLoud = computeVelocityGain(127, pianoHeavy);

    // At least 14 dB difference between vel=16 and vel=127 on Medium
    const medDbSpan = 20 * Math.log10(medLoud / medSoft);
    const heavyDbSpan = 20 * Math.log10(heavyLoud / heavySoft);
    assert.ok(medDbSpan >= 14, `Expected >= 14 dB Medium velocity span, got ${medDbSpan.toFixed(1)} dB`);
    assert.ok(heavyDbSpan > medDbSpan, `Heavy span (${heavyDbSpan.toFixed(1)}dB) should exceed Medium`);
    assert.ok(Math.abs(medLoud - 1) < 1e-6);
  });

  it('honors Synth ampVelSens 0..3', () => {
    const synOff = makeLayer({
      engine: 'synth',
      synth: {
        waveform: 'Saw',
        cutoff: 2400,
        resonance: 1.5,
        envAmount: 0.3,
        detune: 10,
        attack: 0.01,
        decay: 0.5,
        sustain: 0.7,
        release: 0.4,
        ampVelSens: 0,
      },
    });
    const synMax = makeLayer({
      engine: 'synth',
      synth: { ...synOff.synth!, ampVelSens: 3 },
    });

    assert.equal(computeVelocityGain(10, synOff), 1);
    assert.equal(computeVelocityGain(127, synOff), 1);
    assert.ok(computeVelocityGain(20, synMax) < 0.15);
    assert.equal(computeVelocityGain(127, synMax), 1);
  });

  it('keeps MIDI velocity curve mapping within 1..127', () => {
    assert.equal(shapeVelocity(100, 'Linear'), 100);
    assert.equal(shapeVelocity(64, 'Fixed'), 100);
    assert.ok(shapeVelocity(64, 'Soft') > 64);
    assert.ok(shapeVelocity(64, 'Hard') < 64);
    assert.equal(shapeVelocity(0, 'Linear'), 1);
  });
});

describe('audioDynamics - unity-compensated amp drive', () => {
  it('bypasses waveshaper cleanly when drive is 0 even on Twin model', () => {
    const st = computeAmpDriveStaging('Twin', 0, false);
    assert.equal(st.driveActive, false);
    assert.equal(st.bypassGain, 1);
    assert.equal(st.wetGain, 0);
  });

  it('never blows up small-signal gain by +13..25 dB when drive > 0', () => {
    for (const drv of [0.06, 0.14, 0.35, 0.75, 1.0]) {
      const st = computeAmpDriveStaging('Twin', drv, false);
      assert.equal(st.driveActive, true);
      const curve = buildTanhDriveCurve(st.totalDrive, 1025);
      // Sample around small-mid input x = 0.1 (after preAtten, normalized to [-1,1])
      const x = 0.1;
      const inShaper = Math.max(-1, Math.min(1, x * st.preAtten));
      const idx = Math.round(((inShaper + 1) * 0.5) * (curve.length - 1));
      const out = (x * st.bypassGain + curve[idx] * st.wetGain) * st.makeupGain;
      const smallSignalRatio = out / x;
      assert.ok(
        smallSignalRatio <= 2.35,
        `Drive ${drv} produced excessive boost ${smallSignalRatio.toFixed(2)}x`
      );
      // Peak x = 1.0 must stay bounded (never blow past +1.1 ceiling)
      const peakIdx = Math.round(((Math.min(1, 1.0 * st.preAtten) + 1) * 0.5) * (curve.length - 1));
      const peakOut = (1.0 * st.bypassGain + curve[peakIdx] * st.wetGain) * st.makeupGain;
      assert.ok(peakOut <= 1.12, `Drive ${drv} peak output ${peakOut.toFixed(2)} exceeds safe headroom`);
    }
  });
});
