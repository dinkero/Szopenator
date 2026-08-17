/**
 * Live, incremental scoring during an attempt.
 *
 * `scoreAttempt` grades a finished performance. This grades one *in progress*,
 * because the practice advice is explicit that autopilot practice "seals in"
 * errors — feedback has to arrive on the note, not on the results card.
 *
 * The hard constraint is that this runs on every note-on, inside the input
 * handler, on the frame the key was pressed. So matching is incremental: each
 * event is resolved against a small window of candidate notes rather than
 * re-scoring the whole timeline. A 3-octave sixteenth-note run stays O(1) per
 * event instead of O(n) per event.
 *
 * The end-of-attempt grade still comes from `scoreAttempt` over the full event
 * list. This module drives juice; that module remains the single source of
 * truth for scores, so live feedback can never disagree with the final card.
 *
 * Pure: no clock, no audio, no DOM. Timestamps arrive already rebased.
 */

import type { MidiNote } from '../theory/pitch';
import type { NoteTimeline, TimelineNote } from '../exercise/timeline';
import type { MidiEvent } from './events';
import { MATCH_WINDOW_MS, gradeTiming, type TimingGrade } from './scoring';

export interface LiveHit {
  readonly noteIndex: number;
  readonly note: MidiNote;
  readonly timing: TimingGrade;
  /** Signed error in ms: negative is early. `null` for a note that was missed. */
  readonly deltaMs: number | null;
  readonly velocity: number | null;
  readonly isCrossing: boolean;
  /** Combo *after* this note resolved. */
  readonly combo: number;
}

/** A played note that matched nothing expected. Costs combo, not accuracy. */
export interface LiveGhost {
  readonly note: MidiNote;
  readonly timeMs: number;
  readonly velocity: number;
}

export interface LiveState {
  readonly combo: number;
  readonly maxCombo: number;
  /** Notes resolved so far, hit or missed. */
  readonly resolved: number;
  readonly hitCount: number;
  readonly missCount: number;
  readonly ghostCount: number;
  /** Velocities of matched notes in play order — drives the evenness ribbon. */
  readonly velocities: readonly number[];
  readonly counts: Readonly<Record<TimingGrade, number>>;
}

export const INITIAL_LIVE_STATE: LiveState = {
  combo: 0,
  maxCombo: 0,
  resolved: 0,
  hitCount: 0,
  missCount: 0,
  ghostCount: 0,
  velocities: [],
  counts: { perfect: 0, great: 0, good: 0, miss: 0 },
};

/** What changed as a result of feeding in one event or one clock tick. */
export interface LiveUpdate {
  readonly state: LiveState;
  /** Notes that resolved on this update, in timeline order. */
  readonly hits: readonly LiveHit[];
  readonly ghosts: readonly LiveGhost[];
  /** True when the combo was reset by this update. */
  readonly comboBroken: boolean;
}

interface NoteSlot {
  readonly note: TimelineNote;
  matched: boolean;
  /** True once resolved either way, so a note is never counted twice. */
  resolved: boolean;
}

/**
 * Incremental matcher for one attempt.
 *
 * Deliberately stateful and mutable. It is fed from an event handler on the hot
 * path, and allocating a fresh immutable copy of the whole timeline per
 * keystroke would cost more than the matching does.
 */
export class LiveScorer {
  private readonly matchWindowMs: number;
  private readonly latencyMs: number;
  private readonly slots: NoteSlot[];

  /** Lowest index not yet resolved; the search window starts here. */
  private cursor = 0;

  private state: LiveState = INITIAL_LIVE_STATE;

  constructor(
    timeline: NoteTimeline,
    options: { inputLatencyOffsetMs?: number; matchWindowMs?: number } = {}
  ) {
    this.latencyMs = options.inputLatencyOffsetMs ?? 0;
    this.matchWindowMs = options.matchWindowMs ?? MATCH_WINDOW_MS;
    this.slots = timeline.notes.map((note) => ({ note, matched: false, resolved: false }));
  }

  getState(): LiveState {
    return this.state;
  }

  /** Expected notes not yet resolved, for the lane's still-live blocks. */
  pendingNotes(): readonly TimelineNote[] {
    return this.slots.filter((s) => !s.resolved).map((s) => s.note);
  }

  /**
   * Feeds one input event.
   *
   * Only note-ons matter: sustain affects release rather than attack, and
   * note-offs carry no onset information. Both are ignored here exactly as the
   * final scorer ignores them, so live and final results agree.
   */
  handleEvent(event: MidiEvent): LiveUpdate {
    if (event.kind !== 'noteOn') return this.noChange();

    // Latency correction applied once, on the way in, matching `matchEvents`.
    const time = event.time - this.latencyMs;

    // Notes whose window closed before this event are misses. Resolving them
    // first means a late note cannot claim a slot the player already skipped.
    const expired = this.expireBefore(time);

    const slot = this.findSlot(event.note, time);

    if (slot === null) {
      // Nothing expected here: a ghost. It costs combo but not accuracy, so
      // spraying notes is penalised without inflating the miss count.
      const ghost: LiveGhost = { note: event.note, timeMs: time, velocity: event.velocity };
      const broken = this.state.combo > 0;

      this.state = {
        ...this.state,
        combo: 0,
        ghostCount: this.state.ghostCount + 1,
      };

      return {
        state: this.state,
        hits: expired,
        ghosts: [ghost],
        comboBroken: broken || expired.length > 0,
      };
    }

    slot.matched = true;
    slot.resolved = true;

    const delta = time - slot.note.timeMs;
    const timing = gradeTiming(Math.abs(delta));

    const combo = timing === 'miss' ? 0 : this.state.combo + 1;
    const counts = { ...this.state.counts, [timing]: this.state.counts[timing] + 1 };

    this.state = {
      combo,
      maxCombo: Math.max(this.state.maxCombo, combo),
      resolved: this.state.resolved + 1,
      hitCount: timing === 'miss' ? this.state.hitCount : this.state.hitCount + 1,
      missCount: timing === 'miss' ? this.state.missCount + 1 : this.state.missCount,
      ghostCount: this.state.ghostCount,
      velocities: [...this.state.velocities, event.velocity],
      counts,
    };

    this.advanceCursor();

    const hit: LiveHit = {
      noteIndex: slot.note.index,
      note: slot.note.note,
      timing,
      deltaMs: delta,
      velocity: event.velocity,
      isCrossing: slot.note.isCrossing,
      combo: this.state.combo,
    };

    return {
      state: this.state,
      hits: [...expired, hit],
      ghosts: [],
      comboBroken: expired.length > 0 || timing === 'miss',
    };
  }

  /**
   * Resolves notes whose window has closed as of `nowMs`.
   *
   * Called from the render loop as well as from `handleEvent`, so a missed note
   * turns red the moment it becomes unplayable rather than when the next note
   * happens to arrive. Without this, a player who stops halfway sees the lane
   * freeze rather than register misses.
   */
  tick(nowMs: number): LiveUpdate {
    const expired = this.expireBefore(nowMs);
    if (expired.length === 0) return this.noChange();

    return { state: this.state, hits: expired, ghosts: [], comboBroken: true };
  }

  /**
   * Marks every still-unresolved note as missed.
   *
   * Used when an attempt is abandoned, so the live counters agree with what the
   * final scorer will independently conclude about the same event list.
   */
  finish(): LiveUpdate {
    const missed: LiveHit[] = [];

    for (const slot of this.slots) {
      if (slot.resolved) continue;
      missed.push(this.resolveAsMiss(slot));
    }

    this.cursor = this.slots.length;
    return {
      state: this.state,
      hits: missed,
      ghosts: [],
      comboBroken: missed.length > 0,
    };
  }

  /** Resolves as misses every note whose match window closed before `timeMs`. */
  private expireBefore(timeMs: number): LiveHit[] {
    const expired: LiveHit[] = [];

    for (let i = this.cursor; i < this.slots.length; i += 1) {
      const slot = this.slots[i];
      if (slot === undefined) break;
      if (slot.resolved) continue;

      // Notes are in time order, so the first one still in its window ends the
      // scan — everything after it is even further in the future.
      if (slot.note.timeMs + this.matchWindowMs >= timeMs) break;

      expired.push(this.resolveAsMiss(slot));
    }

    this.advanceCursor();
    return expired;
  }

  private resolveAsMiss(slot: NoteSlot): LiveHit {
    slot.resolved = true;

    this.state = {
      ...this.state,
      combo: 0,
      resolved: this.state.resolved + 1,
      missCount: this.state.missCount + 1,
      counts: { ...this.state.counts, miss: this.state.counts.miss + 1 },
    };

    return {
      noteIndex: slot.note.index,
      note: slot.note.note,
      timing: 'miss',
      deltaMs: null,
      velocity: null,
      isCrossing: slot.note.isCrossing,
      combo: 0,
    };
  }

  /**
   * Finds the best unresolved slot for a played pitch.
   *
   * Scans only forward from the cursor and stops once notes are beyond the
   * match window, which is what keeps this O(1) in practice: the window spans a
   * handful of notes even at sixteenths.
   */
  private findSlot(note: MidiNote, timeMs: number): NoteSlot | null {
    let best: NoteSlot | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;

    for (let i = this.cursor; i < this.slots.length; i += 1) {
      const slot = this.slots[i];
      if (slot === undefined) break;

      const distance = slot.note.timeMs - timeMs;
      // Everything from here on is too far in the future to match.
      if (distance > this.matchWindowMs) break;
      if (slot.resolved) continue;
      // Pitch must match exactly. An octave error is a genuinely wrong note,
      // not a near miss, and reading it as a hit would be dishonest.
      if (slot.note.note !== note) continue;

      const absolute = Math.abs(distance);
      if (absolute <= this.matchWindowMs && absolute < bestDistance) {
        bestDistance = absolute;
        best = slot;
      }
    }

    return best;
  }

  private advanceCursor(): void {
    while (this.cursor < this.slots.length && (this.slots[this.cursor]?.resolved ?? false)) {
      this.cursor += 1;
    }
  }

  private noChange(): LiveUpdate {
    return { state: this.state, hits: [], ghosts: [], comboBroken: false };
  }
}

/**
 * Running accuracy, for the live HUD.
 *
 * Reported over notes *resolved so far* rather than over the whole timeline, so
 * the number means "how are you doing" rather than starting at 0% and slowly
 * climbing, which would read as failure for the entire first half of a run.
 */
export function liveAccuracy(state: LiveState): number {
  if (state.resolved === 0) return 100;
  return (state.hitCount / state.resolved) * 100;
}
