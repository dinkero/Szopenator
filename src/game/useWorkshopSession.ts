/**
 * The Workshop session: the drill loop, with the stakes taken out.
 *
 * This is a *wrapper*, not a second pipeline. `useDrillSession` is frozen for
 * this round and needed no change, because Wave 0 landed the three options a
 * practice surface actually requires: `timelineOverride` so a room's chord or
 * progression material rides the ordinary loop, `countOffBeatsOverride` so a
 * two-bar figure is not preceded by four beats of clicking every pass, and
 * `countsAttempts: false` so looping cannot spend the Daily Challenge's
 * clean-first bonus on runs that were never the daily.
 *
 * **The scope fence.** Workshop must not write mastery cells, personal bests or
 * the streak, and the way that is guaranteed here is worth stating plainly
 * because it is easy to get subtly wrong. `useDrillSession` writes to the cell
 * named by `instance.cellId` on every completed attempt — the attempt count and
 * the practice day unconditionally, the star and the rolling mean only when
 * `certifiesMastery(instance.drillId)` is true. So a Workshop room cannot simply
 * pass a plausible-looking instance: it would file practice under a real scale's
 * cell and, worse, a `drillId` this app does not know would default
 * `certifiesMastery` to false but still leave `parseCellCoordinates` deciding
 * whether the attempt appears in the stats layer at all.
 *
 * The instance handed down therefore points at a **real** cell coordinate for a
 * real drill, and the room's own material is supplied entirely through
 * `timelineOverride`. That keeps the cell id parseable — so nothing silently
 * vanishes from the stats charts — while `WORKSHOP_DRILL_ID` is not in the
 * catalogue, so `certifiesMastery` returns false and no star, no `bestBpm` and no
 * personal best is ever written. What the player gets credited with is what is
 * actually true: they practised, today, this many times.
 *
 * The one thing this hook adds on top is the loop state machine: pass composites
 * in, tempo suggestions out. That lives in `core/workshop/loop`, pure, so the
 * judgement about when to push a tempo is unit-tested rather than tangled up in
 * React.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  nudgeBpm,
  recordPass,
  startLoop,
  suggestNudge,
  withBpm,
  type NudgeDirection,
  type NudgeSuggestion,
  type WorkshopLoopState,
} from '../core/workshop/loop';
import { cellId } from '../core/progression/mastery';
import { keyContext, keyLabel } from '../core/theory/scale';
import { ROOM_COUNT_OFF_BEATS, findRoom, type WorkshopRoom } from '../data/workshop';
import type { DrillInstance } from '../data/drills';
import { useDrillSession, type DrillSession } from './useDrillSession';

/**
 * The drill id a Workshop attempt is attributed to.
 *
 * Deliberately **not** registered in `DRILLS`. `certifiesMastery` defaults to
 * `false` for an unknown id — the safe direction it was written to default in —
 * so this single fact is what stops a Workshop pass writing a star, a `bestBpm`
 * or a personal best, without this module having to re-derive that rule.
 *
 * It is still a well-formed three-part cell coordinate, which matters: an id the
 * stats layer cannot parse would drop the attempt out of every chart silently,
 * and "practice you did that the app forgot" is a worse outcome than a row in the
 * history that is honestly labelled practice.
 */
export const WORKSHOP_DRILL_ID = 'workshopRoom';

/**
 * Beats of count-off before a pass.
 *
 * Re-exported from the room catalogue rather than declared again here, because
 * the room is what actually bakes it into the timeline. `countOffBeatsOverride`
 * is still passed to the session below, but it is honoured only on the path that
 * derives a timeline from the instance — a `timelineOverride` bypasses it — so
 * two independent numbers would be a guarantee that they eventually disagreed.
 */
export const WORKSHOP_COUNT_OFF_BEATS = ROOM_COUNT_OFF_BEATS;

export interface WorkshopSession {
  readonly room: WorkshopRoom;
  /** The underlying drill session: phase, live state, timeline, transport. */
  readonly drill: DrillSession;
  readonly loop: WorkshopLoopState;
  readonly nudge: NudgeSuggestion;
  /** Tempo the room is set to. Changing it rebuilds the room's material. */
  readonly bpm: number;

  /** Starts a pass. Must be called from the click that begins it. */
  begin: () => Promise<void>;
  /** Runs it again with no idle overlay in between — the training-room loop. */
  again: () => Promise<void>;
  /** Moves the tempo one step and rebuilds the room there. */
  nudgeTempo: (direction: NudgeDirection) => void;
  /** Sets the tempo directly, for the slider. */
  setBpm: (bpm: number) => void;
  /** Stops the current pass and returns to the room's idle state. */
  stop: () => void;
}

export interface WorkshopSessionOptions {
  /** Overrides the opening tempo. Defaults to the room's own suggestion. */
  readonly bpm?: number;
}

/**
 * Runs one Workshop room.
 *
 * Keyed to a room id rather than to a room object so a tempo change can rebuild
 * the material without the caller having to hold two copies of it. `findRoom` is
 * pure and cheap — it regenerates from `core/theory` — so rebuilding on a tempo
 * change costs nothing worth optimising.
 */
export function useWorkshopSession(
  roomId: string,
  options: WorkshopSessionOptions = {}
): WorkshopSession | null {
  const openingBpm = options.bpm;

  const [loop, setLoop] = useState<WorkshopLoopState>(() =>
    startLoop(openingBpm ?? findRoom(roomId)?.bpm ?? 80)
  );

  // Rebuilt at the loop's current tempo, so nudging the tempo re-lays the
  // material rather than playing the old one faster. `findRoom` is a pure
  // regeneration from `core/theory`, so this is cheap enough to derive.
  const room = useMemo(() => findRoom(roomId, loop.bpm), [roomId, loop.bpm]);

  /*
   * The instance a Workshop pass is attributed to.
   *
   * Every field is true of the material actually played except `drillId`, which
   * is the deliberate marker that this pass certifies nothing. The tonic and hand
   * are real, so the cell id parses and the practice shows up in the stats layer
   * as what it was.
   */
  const instance = useMemo<DrillInstance>(() => {
    const tonic = room?.tonic ?? 0;
    const key = keyContext(tonic, 'major');

    return {
      drillId: WORKSHOP_DRILL_ID,
      tonic,
      hand: 'right',
      bpm: loop.bpm,
      subdivision: 'quarter',
      octaves: 1,
      scaleType: 'major',
      cellId: cellId(WORKSHOP_DRILL_ID, tonic, 'right'),
      label: `Workshop · ${room?.name ?? keyLabel(key)} · ${loop.bpm} bpm`,
    };
  }, [room, loop.bpm]);

  const drill = useDrillSession(instance, {
    timelineOverride: room?.timeline ?? null,
    // Belt and braces: honoured on the derive-from-instance path, ignored on the
    // override path the room actually uses. Passed anyway so a room that ever
    // stops supplying its own timeline still counts in the same way.
    countOffBeatsOverride: WORKSHOP_COUNT_OFF_BEATS,
    // The whole reason this option exists. A room looped eleven times must not
    // read as eleven attempts at the day's challenge.
    countsAttempts: false,
  });

  /*
   * Folding a finished pass into the loop.
   *
   * Keyed on the outcome *object*, in an effect. Both halves of that matter:
   *
   *  - **The object, not a boolean.** Every completed pass produces a fresh
   *    outcome, so "have I already counted this one?" is answered by identity and
   *    needs no reset step that could get out of step with the pass counter.
   *  - **In an effect, never during render.** React 19 can discard a render, and
   *    a ref mutated in one publishes state that was never committed — the
   *    failure mode `AGENTS.md` calls out by name. Under StrictMode's double
   *    invocation, folding during render would count a single pass twice and
   *    silently nudge the tempo on evidence of one run.
   */
  const foldedOutcomeRef = useRef<object | null>(null);
  const outcome = drill.outcome;

  useEffect(() => {
    if (outcome === null || foldedOutcomeRef.current === outcome) return;
    foldedOutcomeRef.current = outcome;
    setLoop((current) => recordPass(current, outcome.result.composite));
  }, [outcome]);

  const nudge = useMemo(() => suggestNudge(loop), [loop]);

  const drillStart = drill.start;
  const drillRestart = drill.restart;
  const drillAbandon = drill.abandon;

  const begin = useCallback(async () => {
    await drillStart();
  }, [drillStart]);

  const again = useCallback(async () => {
    // `restart` rather than `retry`: retry passes through `idle`, which is where
    // the "Ready?" overlay lives, and being asked to confirm every pass is the
    // exact ceremony a practice room exists to remove.
    await drillRestart();
  }, [drillRestart]);

  const setBpm = useCallback((bpm: number) => {
    setLoop((current) => withBpm(current, bpm));
  }, []);

  const nudgeTempo = useCallback((direction: NudgeDirection) => {
    setLoop((current) => withBpm(current, nudgeBpm(current.bpm, direction)));
  }, []);

  const stop = useCallback(() => {
    drillAbandon();
  }, [drillAbandon]);

  if (room === null) return null;

  return {
    room,
    drill,
    loop,
    nudge,
    bpm: loop.bpm,
    begin,
    again,
    nudgeTempo,
    setBpm,
    stop,
  };
}
