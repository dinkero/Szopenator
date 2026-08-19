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
   *
   * This is the *effective* selection, which is not the same thing as the
   * player's choice: see `preferredDeviceId`.
   */
  readonly selectedDeviceId: string | null;
  /**
   * The port the player asked for, whether or not it is currently plugged in.
   *
   * Kept separately from `selectedDeviceId` because the two answer different
   * questions. "Which port am I listening to right now" has to fall back to all
   * inputs when the chosen piano is absent, or the app would sit in silence
   * looking broken. "Which port does this player want" must survive that
   * absence, otherwise unplugging the P-145 for one session would quietly erase
   * a choice the player made deliberately — and the profile would then persist
   * the erasure.
   */
  readonly preferredDeviceId: string | null;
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
    preferredDeviceId: null,
    error: null,
  };

  /**
   * Whether the player has picked a device in *this* session.
   *
   * The stored preference arrives asynchronously — the profile is read over the
   * preload bridge while the app is already running — so it can land after a
   * player has opened the MIDI panel and chosen a port by hand. Restoring on top
   * of that would overrule a choice made a second ago with one made last week.
   */
  private explicitChoice = false;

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
   *
   * This is the player's own choice, so it wins over any preference restored
   * from the profile afterwards.
   */
  selectDevice(deviceId: string | null): void {
    this.explicitChoice = true;
    this.setPreference(deviceId);
  }

  /**
   * Re-applies a device preference loaded from the profile.
   *
   * Separate from `selectDevice` in two ways that both matter. It does not count
   * as an in-session choice, so a player who opened the picker before the
   * profile finished loading keeps what they just picked. And a preferred port
   * that is not currently enumerated is *remembered rather than applied*: the
   * engine keeps listening to every input so the app still works with whatever
   * is plugged in, and `refreshDevices` will latch onto the preferred port the
   * moment hot-plug makes it appear.
   */
  restorePreferredDevice(deviceId: string | null): void {
    if (this.explicitChoice) return;
    // `null` is a legitimate stored value meaning "all inputs", and it is also
    // the default, so restoring it is a no-op either way.
    if (deviceId === null && this.state.preferredDeviceId === null) return;
    this.setPreference(deviceId);
  }

  /** Records a preference and recomputes what we are actually listening to. */
  private setPreference(deviceId: string | null): void {
    if (deviceId === this.state.preferredDeviceId) return;

    const selectedDeviceId = this.resolveSelection(deviceId, this.state.devices);
    const changed = selectedDeviceId !== this.state.selectedDeviceId;

    if (changed) this.bus.releaseAll();
    this.setState({ preferredDeviceId: deviceId, selectedDeviceId });
    if (changed) this.attachHandlers();
  }

  /**
   * The port to listen to given a preference and the ports that exist.
   *
   * A preference for a port that is not present resolves to "all inputs" rather
   * than to itself. Listening to a port that is not there is indistinguishable
   * from a broken app, and the preference itself is not lost — it is stored on
   * `preferredDeviceId` and reapplied here on every enumeration.
   */
  private resolveSelection(
    preferred: string | null,
    devices: readonly MidiDeviceInfo[]
  ): string | null {
    if (preferred === null) return null;
    return devices.some((d) => d.id === preferred) ? preferred : null;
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

    // Resolved from the *preference*, not from the previous effective
    // selection. That is what makes hot-plug and the restored preference pull in
    // the same direction: unplugging the chosen piano falls back to all inputs,
    // and plugging it back in — or plugging it in for the first time this
    // session, after the profile restored the preference — reclaims it, without
    // either path having to know the other exists.
    const selectedDeviceId = this.resolveSelection(this.state.preferredDeviceId, devices);

    if (selectedDeviceId !== this.state.selectedDeviceId) {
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
 * True when the player's preferred port is not currently enumerated.
 *
 * The engine falls back to all inputs in that case, which keeps the app working
 * but is worth saying out loud: a player who chose their P-145 and is now seeing
 * "3 MIDI inputs" should be told the piano is simply not plugged in, not left to
 * assume the app forgot.
 */
export function preferredDeviceMissing(state: MidiEngineState): boolean {
  return (
    state.preferredDeviceId !== null &&
    !state.devices.some((d) => d.id === state.preferredDeviceId)
  );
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
