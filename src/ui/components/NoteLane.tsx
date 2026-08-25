/**
 * The falling-note piano-roll lane.
 *
 * Notes descend towards a judgement line at the bottom, aligned horizontally
 * with the 88-key diagram beneath. This is the app's substitute for staff
 * notation: position means pitch, vertical distance means time, and the
 * prescribed finger number rides on each block.
 *
 * Rendered to a canvas, driven by `requestAnimationFrame`, and reading the
 * attempt clock directly rather than from React state. At sixteenth notes a
 * React re-render per frame would drop frames, and the feel rules require 60fps
 * with nothing blocking input.
 *
 * Visually this is a *hard-edged vertical well*, per the primary arcade
 * reference. Concretely that means:
 *
 *  - **Blocks are rectangles.** Rounded note blocks were the single strongest
 *    "themed web app" tell in the playfield. A cabinet draws hard quads with a
 *    lit leading edge, and the leading edge is doing real work: it is the exact
 *    pixel row the player is aiming at the judgement line with.
 *  - **The judgement line is the brightest thing on the screen**, by a margin,
 *    and it is a *bar* with bloom rather than a hairline. Everything else in the
 *    well is dimmer than it on purpose.
 *  - **Bar lines outrank beat lines.** A grid of identical lines carries no
 *    pulse; a brighter line every four beats is what makes the metre visible
 *    before a note arrives.
 *
 * The fingering shown here is *prescribed*. MIDI cannot report which finger
 * pressed a key, so these numbers are guidance and are never scored — and the
 * ghost pass deliberately draws none at all.
 */

import { useEffect, useRef } from 'react';
import {
  PIANO_HIGHEST_NOTE,
  PIANO_LOWEST_NOTE,
  isBlackKey,
  type MidiNote,
} from '../../core/theory/pitch';
import type { NoteTimeline } from '../../core/exercise/timeline';
import type { GhostAttempt } from '../../core/ghost/ghost';
import type { TimingGrade } from '../../core/scoring/scoring';
// Read, never edited. The lane escalates on the *same* curve the mix does, so
// the well brightening and a stem entering are one event rather than two
// systems that happen to agree.
import { comboIntensity, overdriveIntensity } from '../../audio/stems';

export interface NoteLaneProps {
  readonly timeline: NoteTimeline;
  /** Returns the current attempt time in ms. Read every frame. */
  readonly elapsedMs: () => number;
  /** Resolved notes by timeline index, for colouring struck blocks. */
  readonly resolved: ReadonlyMap<number, TimingGrade>;
  readonly fromNote?: MidiNote;
  readonly toNote?: MidiNote;
  /** How far ahead the lane shows, in milliseconds. */
  readonly lookAheadMs?: number;
  readonly active: boolean;
  /**
   * The personal-best attempt, drawn as translucent ghost blocks behind the
   * expected notes. Already aligned to this timeline by the caller.
   *
   * Ghosts are the player's *past performance*, not notes being asked for, so
   * they are drawn in a different colour, at a lower opacity, as hollow outlines
   * offset to one side, and without finger numbers. A ghost that looked like a
   * target would make the lane unreadable, and fingering is prescribed rather
   * than detected — a replay cannot reveal which finger was used.
   */
  readonly ghost?: GhostAttempt | null;
  /**
   * Current combo, for escalation inside the playfield.
   *
   * A plain number rather than a live signal, and read *from a ref* by the draw
   * loop: the lane must never re-render per frame, but it also must not be the
   * one part of the screen that stops responding when the player is 80 notes
   * into a clean run. Combo changes at most once per note, so a prop is cheap.
   *
   * Optional and defaulted, so callers with no notion of a combo — the tests,
   * any future preview — get a calm lane rather than a broken one.
   */
  readonly combo?: number;
}

/** Colours are read from CSS variables so the theme stays restylable. */
function themeColour(name: string, fallback: string): string {
  if (typeof getComputedStyle === 'undefined') return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value === '' ? fallback : value;
}

/**
 * Bar length in beats, for the accented gridline.
 *
 * Every drill in the app is in four, and the timeline carries no time signature
 * to ask. Stated as a named constant rather than a bare `4` so that when a
 * metre other than 4/4 does arrive, the thing to change is findable.
 */
const BEATS_PER_BAR = 4;

/** How far the judgement line sits off the floor of the well, in pixels. */
const JUDGE_LINE_INSET_PX = 30;

/** Half-height of the machined bracket at each end of the judgement line. */
const JUDGE_BRACKET_PX = 9;

/** Height of a note block's lit leading edge — the part the player aims. */
const NOTE_EDGE_PX = 4;

/*
 * Particle budget.
 *
 * Hard ceiling, allocated once. 96 is roughly four simultaneous perfect bursts
 * before the pool saturates, which at sixteenth notes is more overlap than the
 * drill can actually produce; past that, bursts are dropped rather than queued.
 * Dropping juice is always the correct response to load here — a dropped frame
 * is felt by the player as a timing error, and a dropped spark is not felt at
 * all.
 */
const SPARK_POOL_SIZE = 96;
const SPARKS_PERFECT = 10;
const SPARKS_HIT = 5;
const SPARK_SIZE_PX = 3;

/** Downward acceleration, in px/ms². Tuned so a spark arcs within its lifetime. */
const SPARK_GRAVITY = 0.00035;

/**
 * The canvas `font` shorthand for the display face, at a given weight and size.
 *
 * Canvas text does not inherit anything, so a hardcoded family here bypasses
 * `--font-display` entirely and the one place the player reads a number *inside*
 * the playfield renders in a different typeface from every number around it.
 * Read from the token for the same reason the colours are.
 */
function themeFont(weight: number, sizePx: number): string {
  const family = themeColour('--font-display', 'system-ui, sans-serif');
  return `${weight} ${sizePx}px ${family}`;
}

export function NoteLane({
  timeline,
  elapsedMs,
  resolved,
  fromNote = PIANO_LOWEST_NOTE,
  toNote = PIANO_HIGHEST_NOTE,
  lookAheadMs = 2600,
  active,
  ghost = null,
  combo = 0,
}: NoteLaneProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Held in refs so the animation loop always sees current values without being
  // torn down and restarted on every render. Synced in an effect rather than
  // during render: a render can be discarded under concurrent rendering, and
  // mutating a ref there would publish state that was never committed.
  const elapsedRef = useRef(elapsedMs);
  const resolvedRef = useRef(resolved);
  const activeRef = useRef(active);
  // The ghost rides a ref too, so toggling it on or off never restarts the draw
  // loop mid-attempt.
  const ghostRef = useRef(ghost);
  const comboRef = useRef(combo);

  useEffect(() => {
    elapsedRef.current = elapsedMs;
    resolvedRef.current = resolved;
    activeRef.current = active;
    ghostRef.current = ghost;
    comboRef.current = combo;
  }, [elapsedMs, resolved, active, ghost, combo]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;

    const context = canvas.getContext('2d');
    if (context === null) return;

    const colours = {
      perfect: themeColour('--grade-perfect', '#22e7ff'),
      great: themeColour('--grade-great', '#9cff2e'),
      good: themeColour('--grade-good', '#ffb62e'),
      miss: themeColour('--grade-miss', '#ff4d5e'),
      pending: themeColour('--neon-violet', '#a86bff'),
      crossing: themeColour('--neon-magenta', '#ff2ea6'),
      line: themeColour('--line-strong', 'rgba(140,160,210,0.3)'),
      text: themeColour('--text-bright', '#f2f6ff'),
      ghost: themeColour('--grade-ghost', '#a86bff'),
      // The judgement line is its own token, kept apart from `--grade-perfect`
      // so the line the player aims at and the colour a perfect note turns can
      // be tuned independently. They happen to coincide today.
      judge: themeColour('--judge-line', '#22e7ff'),
      well: themeColour('--bg-well', '#02030a'),
    };

    // Resolved once per draw-loop setup, not per frame: reading a computed style
    // forces a style recalculation, which is not something to do 60 times a
    // second inside the note lane.
    const fingerFont = themeFont(700, 11);

    let frame = 0;

    const resize = (): void => {
      // Match the backing store to the device pixel ratio, or the lane is
      // visibly soft on a Retina display.
      const ratio = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.floor(rect.width * ratio));
      canvas.height = Math.max(1, Math.floor(rect.height * ratio));
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);

    /** Maps a note to its horizontal centre, matching the keyboard diagram. */
    const whiteKeyCount = countWhiteKeys(fromNote, toNote);

    const xForNote = (note: MidiNote, width: number): { x: number; w: number } => {
      const whiteWidth = width / Math.max(1, whiteKeyCount);
      const index = whiteKeysBefore(fromNote, note);

      if (!isBlackKey(note)) {
        return { x: index * whiteWidth, w: whiteWidth };
      }
      // Black keys sit over the gap, narrower, matching the diagram.
      return { x: (index - 0.29) * whiteWidth, w: whiteWidth * 0.58 };
    };

    /*
     * The spark pool.
     *
     * Allocated once, here, and never grown. A hit at sixteenth notes that
     * allocates is a GC hitch, and a GC hitch inside the drill is felt by the
     * player as a timing error rather than seen as a stutter — which makes it a
     * correctness problem, not a performance nicety.
     *
     * Dead sparks are recycled by scanning for the first expired slot; when the
     * pool is full, the burst is simply dropped. Dropping juice under load is
     * the right failure mode, because the alternative is dropping frames.
     */
    const sparks = Array.from({ length: SPARK_POOL_SIZE }, () => ({
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      bornMs: -1,
      lifeMs: 0,
      colour: colours.perfect,
    }));

    /*
     * Which note indices have already thrown a spark.
     *
     * The lane learns about a hit by diffing the resolved map it is already
     * given, rather than by having hits pushed into React state and back down —
     * which would be a re-render per note on the one component that must not
     * re-render per frame. The set is owned by the draw loop and dies with it.
     */
    const sparked = new Set<number>();

    const emitSparks = (x: number, y: number, colour: string, count: number): void => {
      let emitted = 0;
      const nowMs = performance.now();

      for (const spark of sparks) {
        if (emitted >= count) break;
        if (spark.bornMs >= 0 && nowMs - spark.bornMs < spark.lifeMs) continue;

        // Fanned upward from the judgement line: a hit throws debris back up the
        // well, against the direction the notes are travelling, so the burst
        // reads as an impact rather than as more falling notes.
        const spread = (emitted / Math.max(1, count)) * Math.PI - Math.PI / 2;
        spark.x = x;
        spark.y = y;
        spark.vx = Math.sin(spread) * 0.09;
        spark.vy = -Math.abs(Math.cos(spread)) * 0.13 - 0.03;
        spark.bornMs = nowMs;
        spark.lifeMs = 260 + emitted * 12;
        spark.colour = colour;
        emitted += 1;
      }
    };

    const draw = (): void => {
      const rect = canvas.getBoundingClientRect();
      const width = rect.width;
      const height = rect.height;

      context.clearRect(0, 0, width, height);

      const now = elapsedRef.current();
      const currentCombo = comboRef.current;
      const intensity = comboIntensity(currentCombo);
      const overdrive = overdriveIntensity(currentCombo);

      // The judgement line sits high enough off the floor to leave room for its
      // own bloom; it is furniture, at a fixed offset, exactly as on a cabinet.
      const hitLineY = height - JUDGE_LINE_INSET_PX;

      /*
       * Key columns.
       *
       * The well is divided into the same lanes as the diagram beneath it, with
       * the black-key lanes recessed. Without this the playfield is an
       * undifferentiated dark rectangle and a note's horizontal position carries
       * no meaning until it is next to another note.
       *
       * Drawn as wide vertical strokes rather than filled rectangles. That is
       * not incidental: it keeps the whole static frame — columns, grid, line —
       * on `stroke`, so `fill` in this canvas means "a note", which is what the
       * lane's tests are entitled to assume.
       */
      const whiteWidth = width / Math.max(1, whiteKeyCount);
      context.strokeStyle = colours.well;
      context.globalAlpha = 0.75;
      for (let note = fromNote; note <= toNote; note += 1) {
        if (!isBlackKey(note)) continue;
        const { x, w } = xForNote(note, width);
        context.lineWidth = w;
        context.beginPath();
        context.moveTo(x + w / 2, 0);
        context.lineTo(x + w / 2, hitLineY);
        context.stroke();
      }

      // Hairline separators between the white lanes.
      context.strokeStyle = colours.line;
      context.lineWidth = 1;
      context.globalAlpha = 0.16;
      for (let i = 1; i < whiteKeyCount; i += 1) {
        context.beginPath();
        context.moveTo(i * whiteWidth, 0);
        context.lineTo(i * whiteWidth, hitLineY);
        context.stroke();
      }

      /*
       * The rhythmic grid.
       *
       * Beats and bars are drawn at different weights on purpose. A grid of
       * identical lines is wallpaper; an accented line every four beats is a
       * *metre*, and it lets the player find the downbeat before a note has
       * arrived — which is the whole reason the grid is visible during the
       * count-off at all.
       */
      const beatMs = timeline.msPerBeat;
      const barMs = beatMs * BEATS_PER_BAR;
      const firstBeat = Math.floor(now / beatMs) * beatMs;

      for (let t = firstBeat; t < now + lookAheadMs; t += beatMs) {
        const y = hitLineY - ((t - now) / lookAheadMs) * hitLineY;
        if (y < 0 || y > hitLineY) continue;

        // A bar line is a beat that lands on a multiple of the bar length.
        // Rounded before the modulo because `t` accumulates float error over a
        // long run, and a downbeat that drifts into dimness halfway through an
        // attempt is worse than no accent at all.
        const isBar = Math.abs(Math.round(t / barMs) * barMs - t) < 1;

        context.strokeStyle = isBar ? colours.judge : colours.line;
        context.lineWidth = isBar ? 1.5 : 1;
        context.globalAlpha = isBar ? 0.22 : 0.13;
        context.beginPath();
        context.moveTo(0, y);
        context.lineTo(width, y);
        context.stroke();
      }

      /*
       * The judgement line.
       *
       * The brightest thing in the app, and drawn in three passes so it is: a
       * wide soft bloom, a mid-weight body, then a hard one-pixel core. A single
       * hairline reads as a divider; this reads as something emitting light,
       * which is what makes the eye rest on it rather than on the notes.
       *
       * Bloom scales with the combo through both channels, so the line the
       * player is aiming at is also the thing that shows them how well they are
       * doing — no separate indicator to look away at.
       */
      const bloom = 10 + 14 * intensity + 16 * overdrive;

      context.strokeStyle = colours.judge;
      context.shadowColor = colours.judge;

      context.shadowBlur = bloom;
      context.globalAlpha = 0.28 + 0.22 * intensity;
      context.lineWidth = 8;
      context.beginPath();
      context.moveTo(0, hitLineY);
      context.lineTo(width, hitLineY);
      context.stroke();

      context.globalAlpha = 0.85;
      context.lineWidth = 2.5;
      context.beginPath();
      context.moveTo(0, hitLineY);
      context.lineTo(width, hitLineY);
      context.stroke();

      context.shadowBlur = 0;
      context.strokeStyle = colours.text;
      context.globalAlpha = 0.9;
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(0, hitLineY);
      context.lineTo(width, hitLineY);
      context.stroke();

      /*
       * Gutter brackets at both ends of the line.
       *
       * Small, and worth the four strokes: they turn the line from a graph axis
       * into a piece of machined furniture bolted to the sides of the well. This
       * is most of the difference between "chart" and "cabinet".
       */
      context.strokeStyle = colours.judge;
      context.lineWidth = 3;
      context.globalAlpha = 0.9;
      for (const [x, direction] of [
        [0, 1],
        [width, -1],
      ] as const) {
        context.beginPath();
        context.moveTo(x, hitLineY - JUDGE_BRACKET_PX);
        context.lineTo(x + direction * JUDGE_BRACKET_PX * 0.6, hitLineY);
        context.lineTo(x, hitLineY + JUDGE_BRACKET_PX);
        context.stroke();
      }

      context.globalAlpha = 1;

      // Ghost notes first, so they sit *behind* the notes being asked for.
      //
      // Deliberately drawn as narrow hollow outlines offset to the right of the
      // key, in the ghost colour, at low opacity, with no finger numbers. A
      // ghost is what the player did last time, not a target: if it read like a
      // note to play, the lane would be unreadable and the drill unfair.
      const ghostAttempt = ghostRef.current;
      if (ghostAttempt !== null) {
        context.lineWidth = 1.5;

        for (const note of ghostAttempt.notes) {
          const delta = note.timeMs - now;
          if (delta > lookAheadMs) break;

          const noteHeight = Math.max(6, (note.durationMs / lookAheadMs) * hitLineY);
          const y = hitLineY - (delta / lookAheadMs) * hitLineY - noteHeight;
          // Overlap rather than onset culling, or a long ghost would vanish
          // while its block was still on screen.
          if (y > height || y + noteHeight < 0) continue;

          const { x, w } = xForNote(note.note, width);
          // Offset to the right and narrowed, so a ghost and the note it is
          // being compared against are legible side by side rather than stacked.
          const ghostWidth = Math.max(3, w * 0.42);
          const ghostX = x + w - ghostWidth - 1;

          // Recorded velocity drives opacity: an uneven past performance looks
          // uneven, which is the whole point of comparing against it.
          const weight = Math.min(1, Math.max(0.25, note.velocity / 110));

          context.globalAlpha = 0.16 * weight;
          context.fillStyle = colours.ghost;
          roundedRect(context, ghostX, y, ghostWidth, noteHeight, 2);
          context.fill();

          context.globalAlpha = 0.5 * weight;
          context.strokeStyle = colours.ghost;
          roundedRect(context, ghostX, y, ghostWidth, noteHeight, 2);
          context.stroke();
        }

        context.globalAlpha = 1;
      }

      // Notes. Only those inside the window are drawn, so a long run costs the
      // same per frame as a short one.
      for (const note of timeline.notes) {
        const delta = note.timeMs - now;
        if (delta > lookAheadMs) break;

        const noteHeight = Math.max(8, (note.durationMs / lookAheadMs) * hitLineY);
        const y = hitLineY - (delta / lookAheadMs) * hitLineY - noteHeight;
        if (y > height) continue;

        const grade = resolvedRef.current.get(note.index);
        const colour =
          grade === undefined
            ? note.isCrossing
              ? colours.crossing
              : colours.pending
            : colours[grade];

        const { x, w } = xForNote(note.note, width);
        const blockX = x + 1;
        const blockW = Math.max(3, w - 2);

        /*
         * The block body: a hard rectangle, deliberately not a rounded one.
         *
         * Rounded corners were the loudest "themed web app" tell inside the
         * playfield, and they also cost information — a rounded leading edge is
         * literally a fuzzier answer to "where exactly does this note meet the
         * line?", which is the only question the block exists to answer.
         */
        /*
         * A missed note is drawn hollow, not dim.
         *
         * Filled at low alpha it came out as a muddy dark-red slab sitting on
         * the hit line, which reads as a rendering fault rather than as a state
         * — it was described in review as looking like a z-index bug. The
         * problem is that "dim fill" is also what a *pending* block looks like,
         * so the two states differed only in hue.
         *
         * An outline is unambiguous at a glance and carries the right tone: the
         * note is still there, it simply was not struck. It also keeps a missed
         * block from competing with the live ones for brightness, which matters
         * because the player is aiming past it at the next note.
         */
        const missed = grade === 'miss';

        context.fillStyle = colour;
        hardRect(context, blockX, y, blockW, noteHeight);

        if (missed) {
          // A dark fill *plus* a bright border, rather than a thin outline
          // alone. The first version of this was a 1.5px stroke at half alpha,
          // which solved the muddy slab by making the state nearly invisible —
          // a worse trade, since a missed note is information the player needs
          // in peripheral vision. The fill knocks the block back so it cannot
          // be mistaken for a live target; the border keeps it legible.
          context.globalAlpha = 0.28;
          context.fill();
          // Stroked with a glow, because a plain 2px line on a narrow black-key
          // block still read as a hairline against the bright hit line beside
          // it. The bloom is what makes the marker findable in peripheral
          // vision; the weight alone was not enough.
          context.globalAlpha = 1;
          context.strokeStyle = colour;
          context.lineWidth = 3;
          context.shadowBlur = 10;
          context.shadowColor = colour;
          context.stroke();
          context.shadowBlur = 0;
        } else {
          context.globalAlpha = grade === undefined ? 0.62 : 0.34;
          context.fill();
        }

        /*
         * The lit leading edge.
         *
         * The bottom few pixels of the block, at full strength. This is the part
         * the player actually aims: a uniformly-filled block invites you to aim
         * at its middle, and aiming at the middle of a long block is a late hit.
         */
        const edgeHeight = Math.min(NOTE_EDGE_PX, noteHeight);
        // The lit edge is the aiming mark, so a missed block does not get one:
        // there is nothing left to aim at, and lighting it would make the miss
        // the brightest thing near the line.
        context.globalAlpha = missed ? 0.55 : grade === undefined ? 1 : 0.6;
        hardRect(context, blockX, y + noteHeight - edgeHeight, blockW, edgeHeight);
        context.fill();

        // Glow on the block approaching the line, so the eye is drawn to what
        // is about to be played rather than to the whole column. Scales with the
        // combo: a clean run visibly heats up the well.
        if (grade === undefined && delta < 400 && delta > -200) {
          context.globalAlpha = 0.5;
          context.shadowBlur = 14 + 10 * intensity;
          context.shadowColor = colour;
          context.fill();
          context.shadowBlur = 0;
        }

        /*
         * A hit throws sparks off the judgement line.
         *
         * Fired from the resolved map rather than from an event, so this stays a
         * pure function of state the lane already has. `sparked` makes it happen
         * once per note; a retry rebuilds the whole draw loop and with it the
         * set, so a second attempt sparks again as it should.
         */
        if (grade !== undefined && grade !== 'miss' && !sparked.has(note.index)) {
          sparked.add(note.index);
          emitSparks(
            blockX + blockW / 2,
            hitLineY,
            colour,
            grade === 'perfect' ? SPARKS_PERFECT : SPARKS_HIT
          );
        }

        // The prescribed finger number, if the block is tall and wide enough to
        // carry it legibly.
        if (note.finger !== null && w > 13 && noteHeight > 13) {
          context.globalAlpha = 1;
          context.fillStyle = colours.text;
          context.font = fingerFont;
          context.textAlign = 'center';
          context.textBaseline = 'middle';
          context.fillText(String(note.finger), x + w / 2, y + noteHeight / 2);
        }
      }

      /*
       * The spark pass.
       *
       * Runs last so debris sits over the notes, and drawn as small squares
       * rather than circles — at four pixels the two are the same picture, and
       * a square costs three fewer trig calls per particle per frame.
       */
      const sparkNow = performance.now();
      for (const spark of sparks) {
        if (spark.bornMs < 0) continue;
        const age = sparkNow - spark.bornMs;
        if (age >= spark.lifeMs) continue;

        const life = age / spark.lifeMs;
        context.globalAlpha = (1 - life) * 0.9;
        context.fillStyle = spark.colour;
        hardRect(
          context,
          spark.x + spark.vx * age,
          // Gravity, so the debris arcs instead of travelling in a straight
          // line. A straight line reads as a laser; an arc reads as a spark.
          spark.y + spark.vy * age + SPARK_GRAVITY * age * age,
          SPARK_SIZE_PX,
          SPARK_SIZE_PX
        );
        context.fill();
      }

      context.globalAlpha = 1;
      frame = requestAnimationFrame(draw);
    };

    frame = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [timeline, fromNote, toNote, lookAheadMs]);

  return <canvas ref={canvasRef} className="note-lane" aria-hidden="true" />;
}

function countWhiteKeys(from: MidiNote, to: MidiNote): number {
  let count = 0;
  for (let note = from; note <= to; note += 1) {
    if (!isBlackKey(note)) count += 1;
  }
  return count;
}

function whiteKeysBefore(from: MidiNote, target: MidiNote): number {
  let count = 0;
  for (let note = from; note < target; note += 1) {
    if (!isBlackKey(note)) count += 1;
  }
  return count;
}

/**
 * A hard-cornered rectangle as a path.
 *
 * Deliberately a path rather than `fillRect`. Two reasons, both practical:
 * the caller can fill it twice — once flat, once with a shadow — without
 * restating the geometry, and every filled thing in this canvas goes through
 * `beginPath`/`fill`, which keeps the draw calls uniform for the recording
 * context the lane's tests inspect.
 */
function hardRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number
): void {
  context.beginPath();
  context.moveTo(x, y);
  context.lineTo(x + width, y);
  context.lineTo(x + width, y + height);
  context.lineTo(x, y + height);
  context.closePath();
}

function roundedRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}
