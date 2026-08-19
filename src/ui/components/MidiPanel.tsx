/**
 * MIDI connection chip, device picker and raw message monitor.
 *
 * The chip is persistent: "is my piano actually connected" is the first question
 * on every session, and hunting through a settings screen to answer it is
 * friction at exactly the wrong moment.
 *
 * The raw monitor is a debug tool, but a deliberately shipped one. When the P-145
 * is finally attached on the Windows machine, the fastest way to diagnose a
 * device that enumerates but sends nothing — or sends on an unexpected channel —
 * is to watch the bytes.
 */

import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  connectionLabel,
  isConnectionHealthy,
  preferredDeviceMissing,
  type MidiEngineState,
} from '../../midi/MidiEngine';
import { formatMidiBytes, type RawMidiMessage } from '../../midi/parse';
import { getServices } from '../../game/services';
import { useProfileStore } from '../../game/profileStore';

export interface MidiChipProps {
  readonly onOpenPanel: () => void;
}

export function MidiChip({ onOpenPanel }: MidiChipProps): React.JSX.Element {
  const [state, setState] = useState<MidiEngineState | null>(null);

  useEffect(() => {
    return getServices().midi.subscribe(setState);
  }, []);

  const healthy = state !== null && isConnectionHealthy(state);
  const label = state === null ? 'MIDI not started' : connectionLabel(state);

  return (
    <button
      type="button"
      className={`midi-chip ${healthy ? 'chip-ok' : 'chip-idle'}`}
      onClick={onOpenPanel}
      title="MIDI devices and monitor"
    >
      <span className={`chip-dot ${healthy ? 'dot-ok' : 'dot-idle'}`} />
      <span className="chip-label">{label}</span>
    </button>
  );
}

export interface MidiPanelProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

export function MidiPanel({ open, onClose }: MidiPanelProps): React.JSX.Element | null {
  const services = getServices();
  const updateSettings = useProfileStore((s) => s.updateSettings);
  const [state, setState] = useState<MidiEngineState | null>(null);
  const [messages, setMessages] = useState<readonly RawMidiMessage[]>([]);
  const [monitoring, setMonitoring] = useState(false);

  /*
   * Picking a device does two things, and both are needed.
   *
   * `selectDevice` retargets the live port handlers so the change is audible on
   * the very next note. The profile write is what makes it survive a restart —
   * without it the player re-picks their piano every single session, which is
   * exactly the friction the persistent chip exists to remove.
   */
  const chooseDevice = (deviceId: string | null): void => {
    services.midi.selectDevice(deviceId);
    updateSettings({ preferredMidiDeviceId: deviceId });
  };

  useEffect(() => {
    return services.midi.subscribe(setState);
  }, [services]);

  useEffect(() => {
    if (!open || !monitoring) return;

    // Polled on an interval rather than re-rendering per message: a glissando
    // produces hundreds of events in a few hundred milliseconds, and a render
    // per event would stall the UI at exactly the moment being diagnosed.
    const poll = setInterval(() => {
      setMessages([...services.bus.recentRaw()]);
    }, 120);

    return () => {
      clearInterval(poll);
    };
  }, [open, monitoring, services]);

  if (!open) return null;

  const devices = state?.devices ?? [];

  return (
    <motion.div
      className="midi-panel-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={onClose}
    >
      <motion.div
        className="midi-panel panel"
        initial={{ y: 24, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 24, opacity: 0 }}
        onClick={(event) => {
          event.stopPropagation();
        }}
      >
        <header className="panel-header">
          <h2>MIDI</h2>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </header>

        <section className="midi-section">
          <div className="midi-status">
            {state === null ? 'Not started' : connectionLabel(state)}
          </div>
          {state?.error !== null && state?.error !== undefined && (
            <p className="midi-error">{state.error}</p>
          )}
          <button
            type="button"
            onClick={() => {
              void services.midi.connect();
            }}
          >
            {state === null || state.status === 'idle' ? 'Connect' : 'Rescan'}
          </button>
        </section>

        <section className="midi-section">
          <h3>Input device</h3>
          {state !== null && preferredDeviceMissing(state) && (
            // The choice is remembered, not lost. Saying so is the difference
            // between "my piano is unplugged" and "this app forgot my piano".
            <p className="dim">
              Your usual input is not plugged in right now, so everything is being listened to.
              Your choice is remembered and will be picked up again as soon as it appears.
            </p>
          )}
          {devices.length === 0 ? (
            <p className="dim">
              No MIDI inputs found. The on-screen keyboard below plays everything, so you can
              practise without hardware.
            </p>
          ) : (
            <div className="device-list">
              <label className="device-option">
                <input
                  type="radio"
                  name="midi-device"
                  /* Checked against the *preference*, not the effective
                     selection: while a chosen piano is unplugged the engine
                     listens to everything, and showing "All inputs" as the
                     player's pick would make the next render lie about a choice
                     that is still being held for them. */
                  checked={state?.preferredDeviceId === null}
                  onChange={() => {
                    chooseDevice(null);
                  }}
                />
                <span>All inputs</span>
              </label>
              {devices.map((device) => (
                <label key={device.id} className="device-option">
                  <input
                    type="radio"
                    name="midi-device"
                    checked={state?.preferredDeviceId === device.id}
                    onChange={() => {
                      chooseDevice(device.id);
                    }}
                  />
                  <span>
                    {device.name}
                    {device.manufacturer !== '' && (
                      <span className="dim"> · {device.manufacturer}</span>
                    )}
                  </span>
                  <span className={`device-state ${device.state}`}>{device.state}</span>
                </label>
              ))}
            </div>
          )}
        </section>

        <section className="midi-section">
          <header className="section-header">
            <h3>Raw monitor</h3>
            <div className="monitor-controls">
              <button
                type="button"
                onClick={() => {
                  setMonitoring((value) => !value);
                }}
              >
                {monitoring ? 'Stop' : 'Start'}
              </button>
              <button
                type="button"
                onClick={() => {
                  services.bus.clearRawLog();
                  setMessages([]);
                }}
              >
                Clear
              </button>
            </div>
          </header>

          <div className="monitor-log mono">
            {messages.length === 0 ? (
              <div className="dim">
                {monitoring ? 'Waiting for MIDI…' : 'Monitor stopped.'}
              </div>
            ) : (
              // Newest first: the interesting message is the one that just
              // arrived, not the one 200 events ago.
              [...messages].reverse().map((message) => (
                <div key={message.id} className="monitor-row">
                  <span className="monitor-time">{message.timeMs.toFixed(0)}</span>
                  <span className="monitor-bytes">{formatMidiBytes(message.bytes)}</span>
                  <span className="monitor-text">{message.description}</span>
                </div>
              ))
            )}
          </div>
        </section>
      </motion.div>
    </motion.div>
  );
}

/** Convenience wrapper so screens can drop in the chip and its panel together. */
export function MidiControls(): React.JSX.Element {
  const [open, setOpen] = useState(false);

  return (
    <>
      <MidiChip
        onOpenPanel={() => {
          setOpen(true);
        }}
      />
      <AnimatePresence>
        {open && (
          <MidiPanel
            open={open}
            onClose={() => {
              setOpen(false);
            }}
          />
        )}
      </AnimatePresence>
    </>
  );
}
