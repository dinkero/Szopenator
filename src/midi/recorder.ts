/**
 * Attempt recorder: captures the event stream and archives it as a `.mid`.
 *
 * The archive exists because the practice material's central advice for evenness
 * is to record yourself and listen back. Doing it automatically for every
 * attempt means the player never has to remember to hit record, and it gives
 * Phase 2's ghost replay a corpus to work from.
 *
 * Capture is deliberately dumb: it stores the events exactly as the bus
 * published them, with no filtering. The same array is handed to the scorer, so
 * the archived file and the score can never describe different performances.
 */

import type { MidiEvent } from '../core/scoring/events';
import type { Grade } from '../core/scoring/scoring';
import type { InputBus } from './InputBus';
import { closeDanglingNotes, writeSmf } from './smf';

export interface RecordingMetadata {
  readonly drillId: string;
  readonly bpm: number;
  readonly composite: number;
  readonly grade: Grade;
  /** Human-readable drill label, written into the file as its track name. */
  readonly label?: string;
}

export interface SavedRecording {
  readonly file: string;
  readonly drillId: string;
  readonly savedAt: string;
  readonly bpm: number;
  readonly composite: number;
  readonly grade: string;
}

export class AttemptRecorder {
  private readonly bus: InputBus;
  private events: MidiEvent[] = [];
  private unsubscribe: (() => void) | null = null;

  constructor(bus: InputBus) {
    this.bus = bus;
  }

  /**
   * Starts capturing.
   *
   * Subscribes to the bus rather than being fed by the drill loop, so nothing
   * the player plays can be missed by a render that arrives late.
   */
  start(): void {
    this.stop();
    this.events = [];
    this.unsubscribe = this.bus.subscribe((busEvent) => {
      this.events.push(busEvent.event);
    });
  }

  /** Stops capturing. The captured events remain available. */
  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  isRecording(): boolean {
    return this.unsubscribe !== null;
  }

  /** The captured events, in arrival order. */
  captured(): readonly MidiEvent[] {
    return this.events;
  }

  clear(): void {
    this.events = [];
  }

  /** Encodes the capture as Standard MIDI File bytes. */
  toSmf(metadata: RecordingMetadata, endTimeMs?: number): Uint8Array {
    const lastTime = this.events.reduce((max, e) => Math.max(max, e.time), 0);
    const end = endTimeMs ?? lastTime;

    const description = `Szopenator ${metadata.drillId} — ${metadata.bpm} bpm — grade ${metadata.grade} — ${metadata.composite.toFixed(1)}`;

    return writeSmf(closeDanglingNotes(this.events, end), {
      bpm: metadata.bpm,
      trackName: metadata.label ?? metadata.drillId,
      description,
    });
  }

  /**
   * Archives the attempt through the preload storage bridge.
   *
   * Returns `null` when the bridge is absent (a plain `vite` renderer or a test)
   * or when the write fails. Archiving is a background nicety: a disk error must
   * never interrupt a practice session or swallow the results card, so failures
   * are reported rather than thrown.
   */
  async save(
    metadata: RecordingMetadata,
    endTimeMs?: number
  ): Promise<SavedRecording | null> {
    const archive = window.szopenator?.archive;
    if (archive === undefined) return null;

    // An attempt with no notes is not worth a file.
    if (this.events.length === 0) return null;

    try {
      const bytes = this.toSmf(metadata, endTimeMs);
      return await archive.saveRecording({
        drillId: metadata.drillId,
        bpm: metadata.bpm,
        composite: metadata.composite,
        grade: metadata.grade,
        bytes,
      });
    } catch (error) {
      console.warn('Could not archive this attempt:', error);
      return null;
    }
  }

  dispose(): void {
    this.stop();
    this.events = [];
  }
}
