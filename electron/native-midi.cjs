'use strict';

/**
 * Real native OS MIDI engine for Electron (WinMM on Windows via @julusian/midi).
 * Runs in the Electron main process, completely bypassing Chromium's Web MIDI layer.
 */

const POLL_INTERVAL_MS = 2500;

function loadMidiLib() {
  try {
    return require('@julusian/midi');
  } catch {
    return null;
  }
}

function makeUniquePortNames(rawNames) {
  const counts = new Map();
  return rawNames.map((raw) => {
    const base = String(raw || 'MIDI Port').trim() || 'MIDI Port';
    const seen = (counts.get(base) || 0) + 1;
    counts.set(base, seen);
    return seen === 1 ? base : `${base} #${seen}`;
  });
}

function createNativeMidiService({ onMessage, onPortsChanged }) {
  const midiLib = loadMidiLib();
  if (!midiLib) {
    return {
      available: false,
      backend: 'unavailable',
      getStatus: () => ({ available: false, backend: 'unavailable', inputs: [], outputs: [] }),
      refreshPorts: () => ({ available: false, backend: 'unavailable', inputs: [], outputs: [] }),
      sendOutput: () => false,
      dispose: () => {},
    };
  }

  let probeIn = null;
  let probeOut = null;
  const openInputs = new Map(); // uniqueName -> { portIndex, input }
  let openOutput = null; // { name, output } | null
  let currentInputNames = [];
  let currentOutputNames = [];
  let pollTimer = null;
  let disposed = false;

  const backend =
    process.platform === 'win32'
      ? 'WinMM Nativo'
      : process.platform === 'darwin'
        ? 'CoreMIDI Nativo'
        : 'ALSA Nativo';

  function ensureProbes() {
    if (!probeIn) probeIn = new midiLib.Input();
    if (!probeOut) probeOut = new midiLib.Output();
  }

  function listRawNames(portObj) {
    const names = [];
    const count = portObj.getPortCount();
    for (let i = 0; i < count; i++) {
      try {
        names.push(portObj.getPortName(i));
      } catch {
        names.push(`MIDI Port ${i + 1}`);
      }
    }
    return names;
  }

  function closeInputEntry(entry) {
    try {
      entry.input.closePort();
    } catch {
      // Ignore close error
    }
  }

  function closeOutput() {
    if (openOutput) {
      try {
        openOutput.output.closePort();
      } catch {
        // Ignore close error
      }
      openOutput = null;
    }
  }

  function openAllInputs(inputNames) {
    const targetSet = new Set(inputNames);

    // Close removed ports
    for (const [name, entry] of openInputs.entries()) {
      if (!targetSet.has(name)) {
        closeInputEntry(entry);
        openInputs.delete(name);
      }
    }

    // Open newly connected ports
    for (let i = 0; i < inputNames.length; i++) {
      const name = inputNames[i];
      const existing = openInputs.get(name);
      if (existing && existing.portIndex === i) continue;
      if (existing) {
        closeInputEntry(existing);
        openInputs.delete(name);
      }

      try {
        const input = new midiLib.Input();
        // Ignore SysEx, timing clock, and active sensing to avoid IPC flood on low-end laptops
        input.ignoreTypes(true, true, true);
        input.on('message', (_deltaTime, message) => {
          if (disposed || !Array.isArray(message) || message.length < 2) return;
          onMessage(name, message);
        });
        input.openPort(i);
        openInputs.set(name, { portIndex: i, input });
      } catch {
        // Device may be exclusively held by another Windows WinMM app
      }
    }
  }

  function arraysEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function refreshPorts(forceEmit = false) {
    if (disposed) {
      return { available: false, backend, inputs: [], outputs: [] };
    }
    try {
      ensureProbes();
      const nextInputs = makeUniquePortNames(listRawNames(probeIn));
      const nextOutputs = makeUniquePortNames(listRawNames(probeOut));
      const changed =
        !arraysEqual(nextInputs, currentInputNames) ||
        !arraysEqual(nextOutputs, currentOutputNames);

      currentInputNames = nextInputs;
      currentOutputNames = nextOutputs;

      if (changed || forceEmit) {
        openAllInputs(nextInputs);
        if (openOutput && !nextOutputs.includes(openOutput.name)) {
          closeOutput();
        }
        onPortsChanged({
          available: true,
          backend,
          inputs: nextInputs,
          outputs: nextOutputs,
        });
      }
    } catch {
      // Keep previous list on transient WinMM query failure
    }

    return {
      available: true,
      backend,
      inputs: currentInputNames,
      outputs: currentOutputNames,
    };
  }

  function sendOutput(portName, bytes) {
    if (disposed || !portName || portName === 'none' || !Array.isArray(bytes) || bytes.length < 1) {
      return false;
    }
    try {
      const idx = currentOutputNames.indexOf(portName);
      if (idx < 0) return false;

      if (!openOutput || openOutput.name !== portName) {
        closeOutput();
        const out = new midiLib.Output();
        out.openPort(idx);
        openOutput = { name: portName, output: out };
      }

      openOutput.output.sendMessage(bytes);
      return true;
    } catch {
      closeOutput();
      return false;
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    for (const entry of openInputs.values()) {
      closeInputEntry(entry);
    }
    openInputs.clear();
    closeOutput();
    if (probeIn) {
      try {
        probeIn.closePort();
      } catch {
        // Ignore
      }
      probeIn = null;
    }
    if (probeOut) {
      try {
        probeOut.closePort();
      } catch {
        // Ignore
      }
      probeOut = null;
    }
  }

  // Initial scan + hot-plug watch
  refreshPorts(false);
  pollTimer = setInterval(() => {
    refreshPorts(false);
  }, POLL_INTERVAL_MS);

  return {
    available: true,
    backend,
    getStatus: () => ({
      available: true,
      backend,
      inputs: currentInputNames,
      outputs: currentOutputNames,
    }),
    refreshPorts: () => refreshPorts(true),
    sendOutput,
    dispose,
  };
}

module.exports = { createNativeMidiService };
