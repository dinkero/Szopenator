/**
 * The single note-input funnel.
 *
 * Everything that can produce a note — the P-145 over USB, the computer
 * keyboard, the clickable on-screen keys, and later a replayed archive file —
 * publishes to one bus. The drill subscribes to the bus and never asks where an
 * event came from. That is what makes the whole game playable on a Mac with no
 * hardware attached, and it is why the virtual keyboard is a peer of the real
 * one rather than a special case bolted on.
 *
 * Timebase: the bus owns the attempt clock. Sources hand it a *wall-clock*
 * timestamp on `performance.now()`'s timeline, and the bus rebases it to
 * milliseconds since `startAttempt()`. `core/` therefore only ever sees plain
 * numbers measured from zero, exactly as `MidiEvent.time` is specified.
 *
 * Web MIDI supplies its own high-resolution `event.timeStamp` on the same
 * `performance.now()` origin. Using it instead of reading the clock in the
 * handler preserves the driver's timestamp through any event-loop jitter, which
 * is worth real accuracy at sixteenth notes.
 */

import type { MidiEvent } from '../core/scoring/events';
import type { RawMidiMessage } from './parse';

/** Where an event entered the app. Display and debugging only; never scored. */
export type InputSource = 'device' | 'virtual' | 'replay';

export interface BusEvent {
  readonly event: MidiEvent;
  readonly source: InputSource;
  /** The original un-rebased timestamp, for diagnostics. */
  readonly wallClockMs: number;
}

export type BusListener = (busEvent: BusEvent) => void;
export type RawListener = (message: RawMidiMessage) => void;

/**
 * Reads a monotonic clock in milliseconds.
 *
 * Injected so tests can drive time deterministically. `performance.now()` is
 * used at the call sites in the renderer; `core/` never sees this at all.
 */
export type Clock = () => number;

export class InputBus {
  private readonly listeners = new Set<BusListener>();
  private readonly rawListeners = new Set<RawListener>();
  private readonly clock: Clock;

  /** Wall-clock origin of the current attempt, or `null` when idle. */
  private attemptStartMs: number | null = null;

  /** Notes currently held down, for the keyboard diagram's lit keys. */
  private readonly held = new Set<number>();

  private sustainDown = false;
  private rawCounter = 0;

  /** Ring buffer of recent raw messages for the debug monitor. */
  private readonly rawLog: RawMidiMessage[] = [];
  private readonly rawLogLimit: number;

  constructor(options: { clock?: Clock; rawLogLimit?: number } = {}) {
    this.clock = options.clock ?? (() => performance.now());
    this.rawLogLimit = options.rawLogLimit ?? 200;
  }

  /**
   * Marks time zero for an attempt.
   *
   * Held notes are cleared but *not* synthesised as note-offs: a key already
   * down when the count-off begins is not a note the player played during the
   * attempt, and inventing an event for it would corrupt the first bar.
   */
  startAttempt(atMs?: number): void {
    this.attemptStartMs = atMs ?? this.clock();
    this.held.clear();
  }

  /** Ends the attempt. Events keep flowing; they are just timed from the clock again. */
  endAttempt(): void {
    this.attemptStartMs = null;
  }

  isAttemptRunning(): boolean {
    return this.attemptStartMs !== null;
  }

  /**
   * Rebases a wall-clock timestamp onto the attempt timeline.
   *
   * Outside an attempt the raw clock value is passed through: the on-screen
   * keyboard still needs to light up in a menu, and no scoring consumes those
   * timestamps.
   */
  private toAttemptTime(wallClockMs: number): number {
    if (this.attemptStartMs === null) return wallClockMs;
    return wallClockMs - this.attemptStartMs;
  }

  subscribe(listener: BusListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeRaw(listener: RawListener): () => void {
    this.rawListeners.add(listener);
    return () => this.rawListeners.delete(listener);
  }

  /** Notes currently held, for the keyboard diagram. */
  heldNotes(): readonly number[] {
    return [...this.held].sort((a, b) => a - b);
  }

  isSustainDown(): boolean {
    return this.sustainDown;
  }

  /** Recent raw messages, newest last. */
  recentRaw(): readonly RawMidiMessage[] {
    return this.rawLog;
  }

  clearRawLog(): void {
    this.rawLog.length = 0;
  }

  /**
   * Publishes a normalised event.
   *
   * `wallClockMs` defaults to the injected clock but should be supplied from
   * `MIDIMessageEvent.timeStamp` when one is available, so driver-level timing
   * survives event-loop jitter.
   */
  publish(event: MidiEvent, source: InputSource, wallClockMs?: number): void {
    const wall = wallClockMs ?? this.clock();
    const time = this.toAttemptTime(wall);

    // Held-note bookkeeping happens on the way through, so the UI never has to
    // reconstruct pedal or key state from the event stream itself.
    if (event.kind === 'noteOn') this.held.add(event.note);
    else if (event.kind === 'noteOff') this.held.delete(event.note);
    else this.sustainDown = event.down;

    const rebased: MidiEvent = { ...event, time };
    const busEvent: BusEvent = { event: rebased, source, wallClockMs: wall };

    // Iterating a copy so a listener that unsubscribes during dispatch (a React
    // effect cleaning up mid-frame) cannot corrupt the iteration.
    for (const listener of [...this.listeners]) listener(busEvent);
  }

  /** Records a raw message for the monitor and notifies raw subscribers. */
  publishRaw(bytes: readonly number[], wallClockMs: number, portId: string, description: string): void {
    this.rawCounter += 1;
    const message: RawMidiMessage = {
      id: this.rawCounter,
      bytes: [...bytes],
      timeMs: this.toAttemptTime(wallClockMs),
      description,
      portId,
    };

    this.rawLog.push(message);
    if (this.rawLog.length > this.rawLogLimit) {
      this.rawLog.splice(0, this.rawLog.length - this.rawLogLimit);
    }

    for (const listener of [...this.rawListeners]) listener(message);
  }

  /**
   * Releases every held note.
   *
   * Called when a device disconnects mid-phrase. Without it, the keys the
   * player was holding when the cable came out stay lit forever.
   */
  releaseAll(source: InputSource = 'device'): void {
    for (const note of [...this.held]) {
      this.publish({ kind: 'noteOff', note, time: 0 }, source);
    }
    if (this.sustainDown) {
      this.publish({ kind: 'sustain', down: false, time: 0 }, source);
    }
  }

  /** Drops all listeners and state. */
  dispose(): void {
    this.listeners.clear();
    this.rawListeners.clear();
    this.held.clear();
    this.rawLog.length = 0;
    this.attemptStartMs = null;
    this.sustainDown = false;
  }
}
