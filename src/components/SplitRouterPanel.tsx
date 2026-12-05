import React from 'react';
import { MidiRoutingMode, SplitCrossfade, StageProgram } from '../types/synth';
import { midiToNoteName } from '../audio/StageAudioEngine';

interface SplitRouterPanelProps {
  program: StageProgram;
  midiInputs: string[];
  selectedMidiInput: string;
  midiSupported: boolean;
  onSelectMidiInput: (name: string) => void;
  onChangeMidiRouting: (mode: MidiRoutingMode) => void;
  onChangeSplitPoint: (index: 0 | 1 | 2, midiNote: number) => void;
  onChangeCrossfade: (cf: SplitCrossfade) => void;
}

export const SplitRouterPanel: React.FC<SplitRouterPanelProps> = ({
  program,
  midiInputs,
  selectedMidiInput,
  midiSupported,
  onSelectMidiInput,
  onChangeMidiRouting,
  onChangeSplitPoint,
  onChangeCrossfade,
}) => {
  const [s1, s2, s3] = program.splitPoints;

  return (
    <div className="bg-[#14171D] border border-[#232833] rounded-lg p-5 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#232833] pb-4">
        <div>
          <h2 className="text-base font-semibold text-zinc-100">
            4-Zone Keybed Split Router & MIDI Architecture
          </h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            Configure KeybedSplitRouter crossfades or switch to 7-channel multitimbral routing
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-[#0D1015] border border-[#232833] rounded-md">
          <button
            type="button"
            onClick={() => onChangeMidiRouting('OmniSplit')}
            className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer transition-colors ${
              program.midiRouting === 'OmniSplit'
                ? 'bg-[#D92632] text-white'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            OmniSplit (4-Zone)
          </button>
          <button
            type="button"
            onClick={() => onChangeMidiRouting('MultitimbralPerLayer')}
            className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer transition-colors ${
              program.midiRouting === 'MultitimbralPerLayer'
                ? 'bg-[#D92632] text-white'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Multitimbral (Ch 1–7)
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Split Points & Crossfade */}
        <div className="lg:col-span-7 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {[
              { idx: 0 as const, label: 'Split Point 1 (Z1 | Z2)', min: 36, max: s2 - 2, val: s1 },
              { idx: 1 as const, label: 'Split Point 2 (Z2 | Z3)', min: s1 + 2, max: s3 - 2, val: s2 },
              { idx: 2 as const, label: 'Split Point 3 (Z3 | Z4)', min: s2 + 2, max: 96, val: s3 },
            ].map((sp) => (
              <div key={sp.idx} className="bg-[#0D1015] border border-[#232833] rounded-md p-3.5">
                <div className="flex items-center justify-between text-xs mb-2">
                  <span className="text-zinc-400">{sp.label}</span>
                  <span className="font-mono text-amber-400 font-semibold">
                    {midiToNoteName(sp.val)} ({sp.val})
                  </span>
                </div>
                <input
                  type="range"
                  aria-label={sp.label}
                  min={sp.min}
                  max={sp.max}
                  value={sp.val}
                  onChange={(e) => onChangeSplitPoint(sp.idx, parseInt(e.target.value, 10))}
                  className="stage-slider w-full"
                />
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 bg-[#0D1015] border border-[#232833] rounded-md p-3.5">
            <div>
              <div className="text-xs font-medium text-zinc-200">Split Crossfade Transition</div>
              <div className="text-xs text-zinc-400">
                Smooths gain roll-off across zone boundaries
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              {(['Off', 'Small', 'Large'] as const).map((cf) => (
                <button
                  key={cf}
                  type="button"
                  onClick={() => onChangeCrossfade(cf)}
                  className={`px-3 py-1.5 text-xs font-mono rounded cursor-pointer transition-colors ${
                    program.splitCrossfade === cf
                      ? 'bg-amber-500 text-zinc-950 font-semibold'
                      : 'bg-[#161A22] text-zinc-400 border border-[#252A34] hover:text-zinc-200'
                  }`}
                >
                  {cf === 'Off' ? 'Off' : cf === 'Small' ? 'Small ±3 st' : 'Large ±6 st'}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Web MIDI Hardware Input & Channel Map */}
        <div className="lg:col-span-5 bg-[#0D1015] border border-[#232833] rounded-md p-4 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-xs font-medium text-zinc-200">External Web MIDI Input</div>
              <div className="text-xs text-zinc-400">
                {midiSupported
                  ? midiInputs.length > 0
                    ? `${midiInputs.length} MIDI controller(s) detected`
                    : 'No USB/virtual MIDI controller connected'
                  : 'Web MIDI API unavailable in this browser'}
              </div>
            </div>
            {midiSupported && (
              <select
                aria-label="Select MIDI Input"
                value={selectedMidiInput}
                onChange={(e) => onSelectMidiInput(e.target.value)}
                className="bg-[#161A22] border border-[#2A303D] text-xs font-mono text-zinc-200 rounded px-2.5 py-1.5"
              >
                <option value="all">All Inputs</option>
                {midiInputs.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="border-t border-[#202530] pt-3">
            <div className="text-xs font-medium text-zinc-300 mb-2">
              Multitimbral Channel Mapping
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs font-mono text-zinc-400">
              <span>Ch 1 · Organ A</span>
              <span>Ch 5 · Synth A</span>
              <span>Ch 2 · Organ B</span>
              <span>Ch 6 · Synth B</span>
              <span>Ch 3 · Piano A</span>
              <span>Ch 7 · Synth C</span>
              <span>Ch 4 · Piano B</span>
              <span>Ch 8–16 · OmniSplit</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
