/**
 * The Workshop loop: how a practice room decides what to say between passes.
 *
 * A training room is not a drill. There is no grade card, no star, no streak —
 * only a shape, a tempo, and the question the player actually has after a pass:
 * *should I go faster, slower, or round again?* This module is that question,
 * answered from the run of composites alone.
 *
 * Two decisions shaped it:
 *
 *  1. **The nudge is a suggestion, never an action.** Auto-changing the tempo
 *     underneath a player mid-loop would take away the one control the room is
 *     built around. `suggestNudge` returns a direction and a sentence; the caller
 *     decides, and the player can always ignore it.
 *  2. **It takes more than one pass to move.** A single lucky run at a tempo the
 *     player cannot hold is exactly how a practice session climbs into material
 *     it then drills mistakes into. Two consecutive passes is the bar — enough to
 *     be a pattern, few enough that the room still feels responsive.
 *
 * Off-ladder tempos are allowed on purpose. `TEMPO_LADDER` is the *certification*
 * axis — mastery stars and the difficulty multiplier are defined on its rungs —
 * and Workshop certifies nothing. Snapping a practice loop to 60/70/80 would mean
 * the player who needs 85 to get a crossing clean has nowhere to stand.
 *
 * Pure, like everything under `core/`: no clock, no randomness, no I/O. Every
 * function is total and returns a new state rather than mutating one.
 */

/** Slowest a room will go. Below this the pulse stops being a pulse. */
export const WORKSHOP_MIN_BPM = 40;

/** Fastest a room will go, a little above the ladder's top rung of 120. */
export const WORKSHOP_MAX_BPM = 160;

/**
 * How much one nudge moves the tempo.
 *
 * 5 bpm rather than the ladder's 10, because the whole point of a practice room
 * is to find the tempo at the edge of what the player can hold — and that edge
 * is routinely finer than a 10 bpm step. Two nudges make a ladder rung.
 */
export const WORKSHOP_NUDGE_STEP = 5;

/**
 * Composite at or above which a pass counts as clean.
 *
 * Grade A. The same bar the Daily Challenge's clean-first bonus uses and the
 * same one silver mastery asks for, so the player is not asked to learn a third
 * private threshold for the same idea.
 */
export const NUDGE_UP_COMPOSITE = 92;

/**
 * Composite below which a pass counts as shaky.
 *
 * Grade C — the figure `BACK_OFF_COMPOSITE` already uses for the drill screen's
 * tempo back-off, and the point below which the practice guidance is explicit
 * that you should back up rather than keep going.
 */
export const NUDGE_DOWN_COMPOSITE = 72;

/** Consecutive passes in one direction before the room says anything about tempo. */
export const PASSES_BEFORE_NUDGE = 2;

/**
 * How many pass composites to keep.
 *
 * Enough to draw a short trend strip and to mean something, few enough that a
 * long session's early fumbling does not drag the average forever. The room is
 * about the last few minutes, not the last hour.
 */
export const LOOP_HISTORY_LIMIT = 12;

export type NudgeDirection = 'up' | 'down' | 'hold';

export interface WorkshopLoopState {
  /** Tempo the room is currently set to. */
  readonly bpm: number;
  /** Passes completed at any tempo since the room was opened. */
  readonly passes: number;
  /** Composites of recent passes, oldest first, capped at `LOOP_HISTORY_LIMIT`. */
  readonly composites: readonly number[];
  /** Consecutive passes at or above `NUDGE_UP_COMPOSITE`, at the current tempo. */
  readonly cleanRun: number;
  /** Consecutive passes below `NUDGE_DOWN_COMPOSITE`, at the current tempo. */
  readonly shakyRun: number;
  /** Best composite seen in this room, or `null` before the first pass. */
  readonly bestComposite: number | null;
}

/** A room freshly opened at a tempo. */
export function startLoop(bpm: number): WorkshopLoopState {
  return {
    bpm: clampBpm(bpm),
    passes: 0,
    composites: [],
    cleanRun: 0,
    shakyRun: 0,
    bestComposite: null,
  };
}

/** Keeps a tempo inside the room's range. */
export function clampBpm(bpm: number): number {
  if (!Number.isFinite(bpm)) return WORKSHOP_MIN_BPM;
  return Math.min(WORKSHOP_MAX_BPM, Math.max(WORKSHOP_MIN_BPM, Math.round(bpm)));
}

/**
 * The tempo one nudge away, clamped.
 *
 * `hold` returns the tempo unchanged rather than throwing, so a caller can pass a
 * suggestion straight through without branching on it.
 */
export function nudgeBpm(bpm: number, direction: NudgeDirection): number {
  if (direction === 'hold') return clampBpm(bpm);
  const step = direction === 'up' ? WORKSHOP_NUDGE_STEP : -WORKSHOP_NUDGE_STEP;
  return clampBpm(clampBpm(bpm) + step);
}

/**
 * Folds a finished pass into the loop state.
 *
 * The two runs are mutually exclusive and both reset on a pass in the middle
 * band: a clean pass, a scrappy one, then another clean one is not two clean
 * passes in a row, and treating it as one would push the tempo up on evidence
 * that is not there.
 */
export function recordPass(state: WorkshopLoopState, composite: number): WorkshopLoopState {
  const clean = composite >= NUDGE_UP_COMPOSITE;
  const shaky = composite < NUDGE_DOWN_COMPOSITE;

  return {
    bpm: state.bpm,
    passes: state.passes + 1,
    composites: [...state.composites, composite].slice(-LOOP_HISTORY_LIMIT),
    cleanRun: clean ? state.cleanRun + 1 : 0,
    shakyRun: shaky ? state.shakyRun + 1 : 0,
    bestComposite:
      state.bestComposite === null ? composite : Math.max(state.bestComposite, composite),
  };
}

/**
 * Moves the room to a new tempo.
 *
 * Both runs reset, and that is the load-bearing part. Evidence about how well
 * the player holds 80 bpm says nothing about 85, so carrying a clean run across
 * a change would let two passes at a comfortable tempo nudge them twice. The
 * history and the best are kept: they describe the session, not the tempo.
 */
export function withBpm(state: WorkshopLoopState, bpm: number): WorkshopLoopState {
  const next = clampBpm(bpm);
  if (next === state.bpm) return state;

  return { ...state, bpm: next, cleanRun: 0, shakyRun: 0 };
}

export interface NudgeSuggestion {
  readonly direction: NudgeDirection;
  /** The tempo being suggested, or `null` when the suggestion is to hold. */
  readonly targetBpm: number | null;
  /**
   * One line of coaching, naming the concrete tempo.
   *
   * Copy rules apply here as everywhere: encouraging, specific, challenge-framed.
   * A shaky run is never described as failure — it is a tempo that is fighting
   * the player, which is a fact about the tempo and a thing they can change.
   */
  readonly message: string;
}

/**
 * What the room suggests after the passes so far.
 *
 * Total: every state has an answer, including the state before the first pass.
 * The ceiling and floor are handled explicitly rather than by letting `nudgeBpm`
 * clamp into a no-op suggestion, because "go to 160" when you are already at 160
 * is a button that does nothing and reads as a bug.
 */
export function suggestNudge(state: WorkshopLoopState): NudgeSuggestion {
  if (state.passes === 0) {
    return {
      direction: 'hold',
      targetBpm: null,
      message: `Run it once at ${state.bpm} bpm and see where you are.`,
    };
  }

  if (state.cleanRun >= PASSES_BEFORE_NUDGE) {
    if (state.bpm >= WORKSHOP_MAX_BPM) {
      return {
        direction: 'hold',
        targetBpm: null,
        message: `Clean at ${state.bpm} bpm, which is as fast as this room goes. Try it in another key.`,
      };
    }
    const target = nudgeBpm(state.bpm, 'up');
    return {
      direction: 'up',
      targetBpm: target,
      message: `${passCount(state.cleanRun)} clean at ${state.bpm} bpm. Take it to ${target} and see if it holds.`,
    };
  }

  if (state.shakyRun >= PASSES_BEFORE_NUDGE) {
    if (state.bpm <= WORKSHOP_MIN_BPM) {
      return {
        direction: 'hold',
        targetBpm: null,
        message: `${state.bpm} bpm is as slow as this room goes. Play it hands-free a few times, then loop again.`,
      };
    }
    const target = nudgeBpm(state.bpm, 'down');
    return {
      direction: 'down',
      targetBpm: target,
      message: `This one is fighting you at ${state.bpm} bpm. Back up to ${target} and let every note land clean.`,
    };
  }

  const latest = state.composites.at(-1) ?? 0;
  if (latest >= NUDGE_UP_COMPOSITE) {
    return {
      direction: 'hold',
      targetBpm: null,
      message: `Clean. One more like that at ${state.bpm} bpm and it is worth pushing the tempo.`,
    };
  }
  if (latest < NUDGE_DOWN_COMPOSITE) {
    return {
      direction: 'hold',
      targetBpm: null,
      message: `Round again at ${state.bpm} bpm. The shape is still settling.`,
    };
  }

  return {
    direction: 'hold',
    targetBpm: null,
    message: `Solid at ${state.bpm} bpm. Keep looping and tighten it up.`,
  };
}

/** Mean of the kept composites, or `null` before the first pass. */
export function meanComposite(state: WorkshopLoopState): number | null {
  if (state.composites.length === 0) return null;
  return state.composites.reduce((sum, c) => sum + c, 0) / state.composites.length;
}

/**
 * Whether the room has enough passes to say anything about a trend.
 *
 * Surfaced so the screen can show the strip only once it means something, rather
 * than drawing a one-point "trend" that is really just the last pass again.
 */
export function hasTrend(state: WorkshopLoopState): boolean {
  return state.composites.length >= 3;
}

/** `one pass` / `two passes`, for the nudge copy. */
function passCount(n: number): string {
  if (n === 2) return 'Two passes';
  if (n === 3) return 'Three passes';
  return `${n} passes`;
}
