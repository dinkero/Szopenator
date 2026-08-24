/**
 * The Workshop loop state machine.
 *
 * What is worth pinning down here is not the arithmetic but the *judgement*: the
 * room must not push a player up a tempo on one lucky pass, must not push them
 * down for one scrappy one, and must never phrase either as failure.
 */

import { describe, expect, it } from 'vitest';
import {
  LOOP_HISTORY_LIMIT,
  NUDGE_DOWN_COMPOSITE,
  NUDGE_UP_COMPOSITE,
  PASSES_BEFORE_NUDGE,
  WORKSHOP_MAX_BPM,
  WORKSHOP_MIN_BPM,
  WORKSHOP_NUDGE_STEP,
  clampBpm,
  hasTrend,
  meanComposite,
  nudgeBpm,
  recordPass,
  startLoop,
  suggestNudge,
  withBpm,
  type WorkshopLoopState,
} from './loop';

/** Folds a run of composites into a fresh loop at a tempo. */
function after(bpm: number, composites: readonly number[]): WorkshopLoopState {
  return composites.reduce(recordPass, startLoop(bpm));
}

describe('startLoop', () => {
  it('opens with no passes and no history', () => {
    const state = startLoop(80);
    expect(state.bpm).toBe(80);
    expect(state.passes).toBe(0);
    expect(state.composites).toEqual([]);
    expect(state.bestComposite).toBeNull();
  });

  it('clamps an out-of-range opening tempo rather than refusing to open', () => {
    // A room that threw on a silly tempo would be a room that could not be
    // entered. Clamping is the recoverable answer.
    expect(startLoop(5).bpm).toBe(WORKSHOP_MIN_BPM);
    expect(startLoop(400).bpm).toBe(WORKSHOP_MAX_BPM);
  });
});

describe('clampBpm', () => {
  it('keeps tempos inside the room range', () => {
    expect(clampBpm(80)).toBe(80);
    expect(clampBpm(WORKSHOP_MIN_BPM - 10)).toBe(WORKSHOP_MIN_BPM);
    expect(clampBpm(WORKSHOP_MAX_BPM + 10)).toBe(WORKSHOP_MAX_BPM);
  });

  it('rounds, so a nudge never produces a fractional bpm', () => {
    expect(clampBpm(82.4)).toBe(82);
  });

  it('survives a non-finite tempo', () => {
    expect(clampBpm(Number.NaN)).toBe(WORKSHOP_MIN_BPM);
  });
});

describe('nudgeBpm', () => {
  it('moves by one step in each direction', () => {
    expect(nudgeBpm(80, 'up')).toBe(80 + WORKSHOP_NUDGE_STEP);
    expect(nudgeBpm(80, 'down')).toBe(80 - WORKSHOP_NUDGE_STEP);
  });

  it('holds without moving', () => {
    expect(nudgeBpm(80, 'hold')).toBe(80);
  });

  it('does not step past the ends of the range', () => {
    expect(nudgeBpm(WORKSHOP_MAX_BPM, 'up')).toBe(WORKSHOP_MAX_BPM);
    expect(nudgeBpm(WORKSHOP_MIN_BPM, 'down')).toBe(WORKSHOP_MIN_BPM);
  });

  it('steps off the ladder, because a practice room is not the ladder', () => {
    // `TEMPO_LADDER` is the certification axis and moves in tens. Workshop
    // certifies nothing, and the tempo at the edge of a player's ability is
    // routinely finer than a rung.
    expect(nudgeBpm(80, 'up')).toBe(85);
  });
});

describe('recordPass', () => {
  it('counts the pass and keeps its composite', () => {
    const state = recordPass(startLoop(80), 90);
    expect(state.passes).toBe(1);
    expect(state.composites).toEqual([90]);
  });

  it('tracks the best composite of the session', () => {
    const state = after(80, [70, 95, 88]);
    expect(state.bestComposite).toBe(95);
  });

  it('counts consecutive clean passes', () => {
    const state = after(80, [NUDGE_UP_COMPOSITE, NUDGE_UP_COMPOSITE + 3]);
    expect(state.cleanRun).toBe(2);
    expect(state.shakyRun).toBe(0);
  });

  it('breaks a clean run on a pass that is merely all right', () => {
    // Clean, scrappy, clean is not two clean passes in a row. Treating it as one
    // would push the tempo up on evidence that is not there.
    const state = after(80, [95, 80, 95]);
    expect(state.cleanRun).toBe(1);
  });

  it('counts consecutive shaky passes', () => {
    const state = after(80, [NUDGE_DOWN_COMPOSITE - 10, NUDGE_DOWN_COMPOSITE - 5]);
    expect(state.shakyRun).toBe(2);
    expect(state.cleanRun).toBe(0);
  });

  it('treats the middle band as neither clean nor shaky', () => {
    const state = after(80, [80, 80]);
    expect(state.cleanRun).toBe(0);
    expect(state.shakyRun).toBe(0);
  });

  it('caps the kept history', () => {
    const many = Array.from({ length: LOOP_HISTORY_LIMIT + 8 }, (_, i) => i);
    const state = after(80, many);
    expect(state.composites).toHaveLength(LOOP_HISTORY_LIMIT);
    // The newest are kept, not the oldest: the room is about the last few
    // minutes.
    expect(state.composites.at(-1)).toBe(many.at(-1));
    expect(state.passes).toBe(many.length);
  });

  it('does not mutate the state it was given', () => {
    const before = startLoop(80);
    recordPass(before, 95);
    expect(before.passes).toBe(0);
    expect(before.composites).toEqual([]);
  });
});

describe('withBpm', () => {
  it('moves the room and resets both runs', () => {
    // Load-bearing. Evidence about 80 bpm says nothing about 85, so a clean run
    // that survived a tempo change would let two comfortable passes nudge twice.
    const state = withBpm(after(80, [95, 95]), 85);
    expect(state.bpm).toBe(85);
    expect(state.cleanRun).toBe(0);
    expect(state.shakyRun).toBe(0);
  });

  it('keeps the session history and the best across a tempo change', () => {
    const state = withBpm(after(80, [95, 95]), 85);
    expect(state.composites).toEqual([95, 95]);
    expect(state.bestComposite).toBe(95);
    expect(state.passes).toBe(2);
  });

  it('is a no-op at the same tempo, runs included', () => {
    const before = after(80, [95, 95]);
    expect(withBpm(before, 80)).toBe(before);
  });

  it('clamps rather than accepting an out-of-range tempo', () => {
    expect(withBpm(startLoop(80), 500).bpm).toBe(WORKSHOP_MAX_BPM);
  });
});

describe('suggestNudge', () => {
  it('asks for a first pass before saying anything about tempo', () => {
    const suggestion = suggestNudge(startLoop(80));
    expect(suggestion.direction).toBe('hold');
    expect(suggestion.targetBpm).toBeNull();
    expect(suggestion.message).toMatch(/80 bpm/);
  });

  it('holds after a single clean pass', () => {
    // One pass is not a pattern. This is the guard against climbing into
    // material the player cannot hold on the back of one lucky run.
    const suggestion = suggestNudge(after(80, [98]));
    expect(suggestion.direction).toBe('hold');
  });

  it('suggests a step up after two clean passes', () => {
    const suggestion = suggestNudge(after(80, [95, 95]));
    expect(suggestion.direction).toBe('up');
    expect(suggestion.targetBpm).toBe(85);
    expect(suggestion.message).toMatch(/85/);
  });

  it('holds after a single shaky pass', () => {
    const suggestion = suggestNudge(after(80, [50]));
    expect(suggestion.direction).toBe('hold');
  });

  it('suggests a step down after two shaky passes', () => {
    const suggestion = suggestNudge(after(80, [50, 55]));
    expect(suggestion.direction).toBe('down');
    expect(suggestion.targetBpm).toBe(75);
  });

  it('needs exactly PASSES_BEFORE_NUDGE in a row, not more', () => {
    const composites = Array.from({ length: PASSES_BEFORE_NUDGE }, () => 96);
    expect(suggestNudge(after(80, composites)).direction).toBe('up');
  });

  it('offers no step up at the top of the range', () => {
    // A button that suggests the tempo you are already at reads as a bug.
    const suggestion = suggestNudge(after(WORKSHOP_MAX_BPM, [95, 95]));
    expect(suggestion.direction).toBe('hold');
    expect(suggestion.targetBpm).toBeNull();
    expect(suggestion.message).toMatch(/another key/i);
  });

  it('offers no step down at the bottom of the range', () => {
    const suggestion = suggestNudge(after(WORKSHOP_MIN_BPM, [40, 40]));
    expect(suggestion.direction).toBe('hold');
    expect(suggestion.targetBpm).toBeNull();
  });

  it('never shames, at any point in a bad run', () => {
    // The copy fence. A practice room with nothing at stake has no excuse
    // whatsoever for the vocabulary of failure.
    const runs: number[][] = [[], [20], [20, 20], [20, 20, 20, 20], [95, 20], [20, 95]];

    for (const run of runs) {
      const { message } = suggestNudge(after(80, run));
      expect(message).not.toMatch(/\b(fail|failed|wrong|bad|poor|sloppy|lose|lost)\b/i);
      expect(message.length).toBeGreaterThan(0);
    }
  });

  it('names a concrete tempo in every suggestion', () => {
    // "Try it slower" is advice; "back up to 75" is something you can act on.
    for (const run of [[], [95], [95, 95], [50, 50], [80]]) {
      expect(suggestNudge(after(80, run)).message).toMatch(/\d+ bpm|\b\d{2,3}\b/);
    }
  });

  it('uses no staff-notation vocabulary', () => {
    for (const run of [[], [95, 95], [50, 50]]) {
      expect(suggestNudge(after(80, run)).message).not.toMatch(
        /\b(stave|staff|treble|clef|sheet music)\b/i
      );
    }
  });
});

describe('meanComposite', () => {
  it('is null before the first pass', () => {
    expect(meanComposite(startLoop(80))).toBeNull();
  });

  it('averages the kept passes', () => {
    expect(meanComposite(after(80, [80, 90, 100]))).toBe(90);
  });
});

describe('hasTrend', () => {
  it('is false until there is enough to draw', () => {
    // A one-point "trend" is the last pass wearing a chart.
    expect(hasTrend(after(80, [90]))).toBe(false);
    expect(hasTrend(after(80, [90, 90]))).toBe(false);
  });

  it('is true once three passes are in', () => {
    expect(hasTrend(after(80, [90, 90, 90]))).toBe(true);
  });
});

describe('the loop machine is pure', () => {
  it('produces the same result for the same inputs', () => {
    const run = [95, 60, 88, 92];
    expect(after(80, run)).toEqual(after(80, run));
  });
});
