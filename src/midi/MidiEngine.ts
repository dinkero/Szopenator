/**
 * Web MIDI access, device enumeration and hot-plug.
 *
 * Chromium implements Web MIDI natively, so there is no native module to build
 * and nothing to sign — the entire reason the plan picked Electron over a
 * native shell. `electron/main.ts` auto-allows the `midi` permission; SysEx is
 * never requested because a class-compliant piano needs only Note On/Off and
 * CC64, and asking for SysEx would trigger a scarier permission prompt for no
 * benefit.
 *
 * All this class does is plumbing: byte decoding lives in `./parse`, timebase
 * and fan-out live in `./InputBus`. Both are testable without a browser, which
 * leaves this file small enough to verify by reading.
 */

import type { InputBus } from './InputBus';
import { describeMidiMessage, parseMidiMessage } from './parse';

export type MidiStatus =
  /** Before `connect()` has been called. */
  | 'idle'
  /** `requestMIDIAccess` is in flight. */
  | 'requesting'
  /** Access granted, at least one input present. */
  | 'connected'
  /** Access granted but no input ports exist. */
  | 'noDevices'
  /** Permission denied by the user or the session. */
  | 'denied'
  /** The browser has no Web MIDI at all. */
  | 'unsupported'
  | 'error';

export interface MidiDeviceInfo {
  readonly id: string;
  readonly name: string;
  readonly manufacturer: string;
  /** `connected` or `disconnected`, straight from the port. */
  readonly state: string;
  /** `open`, `closed` or `pending`. */
  readonly connection: string;
}

export interface MidiEngineState {
  readonly status: MidiStatus;
  readonly devices: readonly MidiDeviceInfo[];
  /**
   * Port the engine is listening to, or `null` for "all inputs".
   *
   * Defaulting to all inputs matters: a piano can enumerate several ports and
   * only one of them carries keys, so listening to everything means the app
   * works before the player has touched the picker.
   */
  readonly selectedDeviceId: string | null;
  /** Set when `status` is `error` or `denied`. */
  readonly error: string | null;
}

export type MidiStateListener = (state: MidiEngineState) => void;

/** Narrow view of the bits of `MIDIAccess` this engine uses. */
interface MidiAccessLike {
  readonly inputs: {
    forEach(callback: (input: MIDIInput) => void): void;
  };
  onstatechange: ((event: Event) => void) | null;
}

export interface MidiEngineOptions {
  readonly bus: InputBus;
  /**
   * Injected `requestMIDIAccess`, for tests and for the case where Web MIDI is
   * absent. Defaults to `navigator.requestMIDIAccess`.
   */
  readonly requestAccess?: (options: { sysex: boolean }) => Promise<MidiAccessLike>;
}

export class MidiEngine {
  private readonly bus: InputBus;
  private readonly requestAccess: ((options: { sysex: boolean }) => Promise<MidiAccessLike>) | null;
  private readonly listeners = new Set<MidiStateListener>();

  private access: MidiAccessLike | null = null;

  /** Inputs we have attached a handler to, so detach is exact. */
  private readonly attached = new Map<string, MIDIInput>();

  private state: MidiEngineState = {
    status: 'idle',
    devices: [],
    selectedDeviceId: null,
    error: null,
  };

  constructor(options: MidiEngineOptions) {
    this.bus = options.bus;

    if (options.requestAccess) {
      this.requestAccess = options.requestAccess;
    } else if (typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator) {
      // Bound explicitly: calling a detached `requestMIDIAccess` throws an
      // illegal-invocation error.
      this.requestAccess = (opts) =>
        navigator.requestMIDIAccess(opts) as unknown as Promise<MidiAccessLike>;
    } else {
      this.requestAccess = null;
    }
  }

  getState(): MidiEngineState {
    return this.state;
  }

  subscribe(listener: MidiStateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private setState(patch: Partial<MidiEngineState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener(this.state);
  }

  /**
   * Requests MIDI access and starts listening.
   *
   * Safe to call more than once; a second call re-enumerates rather than
   * stacking another permission request. Failure is never fatal — the virtual
   * keyboard keeps the app fully playable, so this reports status and returns
   * instead of throwing at the UI.
   */
  async connect(): Promise<MidiEngineState> {
    if (this.requestAccess === null) {
      this.setState({
        status: 'unsupported',
        error: 'This build has no Web MIDI. The on-screen keyboard still works.',
      });
      return this.state;
    }

    if (this.access !== null) {
      this.refreshDevices();
      return this.state;
    }

    this.setState({ status: 'requesting', error: null });

    try {
      // sysex: false by design — see the module comment.
      const access = await this.requestAccess({ sysex: false });
      this.access = access;

      access.onstatechange = () => {
        // A port appearing or vanishing changes which handlers should be
        // attached, so re-run attachment wholesale rather than diffing.
        this.refreshDevices();
      };

      this.refreshDevices();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const denied = /denied|not allowed|permission/i.test(message);
      this.setState({
        status: denied ? 'denied' : 'error',
        error: denied
          ? 'MIDI access was blocked. The on-screen keyboard still works.'
          : `MIDI could not start: ${message}`,
      });
    }

    return this.state;
  }

  /**
   * Chooses which input to listen to. `null` means every input.
   *
   * Any notes held on the previously selected device are released, otherwise
   * switching devices mid-phrase leaves keys stuck lit on the diagram.
   */
  selectDevice(deviceId: string | null): void {
    if (deviceId === this.state.selectedDeviceId) return;
    this.bus.releaseAll();
    this.setState({ selectedDeviceId: deviceId });
    this.attachHandlers();
  }

  /** Re-reads the port list and reattaches handlers. */
  refreshDevices(): void {
    const access = this.access;
    if (access === null) return;

    const devices: MidiDeviceInfo[] = [];
    access.inputs.forEach((input) => {
      devices.push({
        id: input.id,
        // A nameless port is legal but useless in a picker.
        name: input.name ?? 'Unnamed MIDI input',
        manufacturer: input.manufacturer ?? '',
        state: input.state,
        connection: input.connection,
      });
    });

    devices.sort((a, b) => a.name.localeCompare(b.name));

    // If the selected device unplugged, fall back to listening to everything
    // rather than going silent and looking broken.
    const stillPresent =
      this.state.selectedDeviceId !== null &&
      devices.some((d) => d.id === this.state.selectedDeviceId);
    const selectedDeviceId = stillPresent ? this.state.selectedDeviceId : null;

    if (!stillPresent && this.state.selectedDeviceId !== null) {
      this.bus.releaseAll();
    }

    this.setState({
      devices,
      selectedDeviceId,
      status: devices.length === 0 ? 'noDevices' : 'connected',
      error: null,
    });

    this.attachHandlers();
  }

  /**
   * Attaches a message handler to every port we should be listening to.
   *
   * Handlers are tracked in a map and detached before reattaching, so hot-plug
   * churn cannot leave two handlers on one port and double every note.
   */
  private attachHandlers(): void {
    const access = this.access;
    if (access === null) return;

    for (const [, input] of this.attached) input.onmidimessage = null;
    this.attached.clear();

    const wanted = this.state.selectedDeviceId;

    access.inputs.forEach((input) => {
      if (wanted !== null && input.id !== wanted) return;

      input.onmidimessage = (event: MIDIMessageEvent) => {
        this.handleMessage(event, input.id);
      };
      this.attached.set(input.id, input);

      // Ports can enumerate as `closed`; opening is what starts delivery.
      if (input.connection !== 'open') void input.open();
    });
  }

  private handleMessage(event: MIDIMessageEvent, portId: string): void {
    const data = event.data;
    if (data === null) return;

    const bytes = Array.from(data);

    // Prefer the driver's timestamp. It shares an origin with
    // `performance.now()` and is taken closer to the physical key press than
    // anything this handler could read, which is worth real accuracy at speed.
    const wallClockMs = Number.isFinite(event.timeStamp) && event.timeStamp > 0
      ? event.timeStamp
      : performance.now();

    this.bus.publishRaw(bytes, wallClockMs, portId, describeMidiMessage(bytes));

    const parsed = parseMidiMessage(bytes, wallClockMs);
    if (parsed === null) return;

    this.bus.publish(parsed, 'device', wallClockMs);
  }

  /** Detaches every handler. The bus and its subscribers are left alone. */
  dispose(): void {
    for (const [, input] of this.attached) input.onmidimessage = null;
    this.attached.clear();
    if (this.access !== null) this.access.onstatechange = null;
    this.access = null;
    this.listeners.clear();
  }
}

/** Player-facing summary of the connection state, for the chip. */
export function connectionLabel(state: MidiEngineState): string {
  switch (state.status) {
    case 'idle':
      return 'MIDI not started';
    case 'requesting':
      return 'Looking for your piano…';
    case 'connected': {
      if (state.selectedDeviceId !== null) {
        const device = state.devices.find((d) => d.id === state.selectedDeviceId);
        if (device) return device.name;
      }
      const count = state.devices.length;
      return count === 1 ? (state.devices[0]?.name ?? 'MIDI ready') : `${count} MIDI inputs`;
    }
    case 'noDevices':
      return 'No piano detected';
    case 'denied':
      return 'MIDI blocked';
    case 'unsupported':
      return 'MIDI unavailable';
    case 'error':
      return 'MIDI error';
  }
}

/**
 * Whether the chip should read as healthy.
 *
 * `noDevices` is deliberately not an error: on this Mac there is no piano
 * attached and the virtual keyboard is the intended input, so painting it red
 * would be crying wolf.
 */
export function isConnectionHealthy(state: MidiEngineState): boolean {
  return state.status === 'connected';
}
