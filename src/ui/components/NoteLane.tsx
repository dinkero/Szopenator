/**
 * The note highway.
 *
 * Notes travel *towards the player* down a receding three-dimensional road and
 * cross a judgement line at the near edge. This is the app's substitute for
 * staff notation: horizontal position means pitch, distance down the road means
 * time, and the prescribed finger number rides on each slab.
 *
 * Rendered to a canvas, driven by `requestAnimationFrame`, and reading the
 * attempt clock directly rather than from React state. At sixteenth notes a
 * React re-render per frame would drop frames, and the feel rules require 60fps
 * with nothing blocking input.
 *
 * ## Why perspective, and what it costs
 *
 * A flat piano roll spends its pixels evenly across the look-ahead window, which
 * means the note two seconds away is drawn at exactly the same size and
 * brightness as the note about to be played. That is a *chart*. Every rhythm
 * game since Guitar Hero instead projects the lane so that near notes are large
 * and far notes are small, because the resulting non-linear pixel budget matches
 * where the player's attention has to be: almost all the resolution lands on the
 * last few hundred milliseconds, which is the only part they can still react to.
 *
 * The cost is that the far end of the road is compressed, so upcoming material
 * is legible as *shape and rhythm* before it is legible as individual notes.
 * That is the correct trade for this game — the player is reading a scale
 * contour, not sight-reading an unknown line.
 *
 * ## The projection
 *
 * One pinhole camera, expressed as a single depth scale:
 *
 *     scale(z) = 1 / (1 + PERSPECTIVE_STRENGTH * z)
 *
 * where `z` is time-to-play normalised by the look-ahead window: `z = 0` is the
 * judgement line, `z = 1` is the far end. Screen position is that scale applied
 * about the vanishing point. Because it is a genuine projective map, a straight
 * line in road space stays a straight line on screen — which is what lets the
 * rails, the lane separators and the beat rungs each be a single `lineTo`
 * instead of a tessellated curve.
 *
 * The horizon is *derived* from where the far end of the window should land on
 * screen, not hardcoded. A fixed horizon would make the amount of road actually
 * visible depend on the height of the well, so the drill would look different in
 * the Workshop than in a Battle.
 *
 * ## Two invariants worth stating
 *
 *  - **`scale(0) = 1`, exactly.** The road is precisely canvas-width at the
 *    judgement line, which is what keeps it registered with the 88-key diagram
 *    sitting flush beneath it. The horizontal mapping itself is shared with that
 *    diagram via `keyLayout`, so the two cannot drift apart.
 *  - **Static furniture is stroked; only notes are filled.** The road surface,
 *    the recessed black-key channels, the rungs and the rails are all strokes,
 *    so a `fill` in this canvas means "a note" — which is what the lane's tests
 *    are entitled to assume, and what makes the well's own drawing legible in a
 *    profile.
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
// the road brightening and a stem entering are one event rather than two
// systems that happen to agree.
import { comboIntensity, overdriveIntensity } from '../../audio/stems';
// Shared with the keyboard diagram. The single most important coupling on this
// screen: a block and the key it lands on must occupy the same column.
import { countWhiteKeys, keySpan } from './keyLayout';

export interface NoteLaneProps {
  readonly timeline: NoteTimeline;
  /** Returns the current attempt time in ms. Read every frame. */
  readonly elapsedMs: () => number;
  /** Resolved notes by timeline index, for colouring struck blocks. */
  readonly resolved: ReadonlyMap<number, TimingGrade>;
  readonly fromNote?: MidiNote;
  readonly toNote?: MidiNote;
  /** How far down the road the lane shows, in milliseconds. */
  readonly lookAheadMs?: number;
  readonly active: boolean;
  /**
   * The personal-best attempt, drawn as translucent ghost slabs beside the
   * expected notes. Already aligned to this timeline by the caller.
   *
   * Ghosts are the player's *past performance*, not notes being asked for, so
   * they are drawn in a different colour, at a lower opacity, as hollow outlines
   * offset to one side, and without finger numbers. A ghost that looked like a
   * target would make the road unreadable, and fingering is prescribed rather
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
 * Bar length in beats, for the accented rung.
 *
 * Every drill in the app is in four, and the timeline carries no time signature
 * to ask. Stated as a named constant rather than a bare `4` so that when a
 * metre other than 4/4 does arrive, the thing to change is findable.
 */
const BEATS_PER_BAR = 4;

/** How far the judgement line sits off the floor of the well, in pixels. */
const JUDGE_LINE_INSET_PX = 34;

/** Half-height of the machined bracket at each end of the judgement line. */
const JUDGE_BRACKET_PX = 9;

/** How far a key-boundary tick rises above the judgement line, in pixels. */
const JUDGE_TICK_PX = 7;

/*
 * Depth falloff.
 *
 * The far end of the look-ahead window is drawn at `1 / (1 + k)` of full width,
 * so this number *is* the strength of the illusion. At 2.4 the horizon is 29% of
 * canvas width, which is enough taper to read unmistakably as a road while
 * leaving the far notes wide enough to tell a black key from a white one.
 *
 * Pushed much past 3 the road stops being informative — upcoming notes collapse
 * into a smear at the vanishing point — and much under 1.5 it reads as a
 * slightly trapezoidal chart rather than as perspective.
 */
const PERSPECTIVE_STRENGTH = 2.4;

/** Where the far end of the look-ahead sits, as a fraction of well height. */
const ROAD_TOP_FRACTION = 0.06;

/**
 * How far *past* the judgement line the road is drawn, in look-ahead units.
 *
 * Notes do not vanish the instant they are due — they continue under the camera,
 * growing, and leave the bottom of the frame. That overshoot is most of what
 * makes the lane feel like motion through space rather than a queue being
 * consumed. Kept small and hard-clamped: at `z = -1 / PERSPECTIVE_STRENGTH` the
 * projection passes through the camera plane and the scale goes to infinity.
 */
const ROAD_OVERSHOOT = 0.075;

/** Depth bands used to taper a stroked channel. Six is smooth at this scale. */
const CHANNEL_BANDS = 6;

/** Where the lane separators step down in brightness. See the separator pass. */
const LANE_SPLIT_Z = 0.34;

/**
 * The prescribed finger numeral, in pixels at the judgement line.
 *
 * Sized against the slab it rides rather than inherited from the flat lane. At
 * the line a white-key note is roughly 84px wide and 120px tall, and the old
 * 11px numeral — chosen when a block was a thin horizontal bar — was a speck
 * floating in the middle of it. This is the number the player's *hand* acts on,
 * so it is set at a size that can be read in peripheral vision.
 */
const FINGER_BASE_PX = 17;

/**
 * Smallest finger numeral worth drawing, in pixels.
 *
 * Below this the glyph is not small, it is *illegible* — a smear of a few lit
 * pixels that the eye still stops on. Since the number is guidance for a note
 * that is still a second away and not yet actionable, drawing nothing is
 * strictly better than drawing mush: the numeral appears once the note is close
 * enough to carry it, then grows with the slab. With the base size above this
 * gates numerals to roughly the nearest quarter of the road.
 */
const FINGER_MIN_PX = 11;

/** Slab thickness at the judgement line, in pixels, before depth scaling. */
const NOTE_RISER_PX = 9;

/** Height of a note's lit leading face, in look-ahead units. */
const NOTE_EDGE_Z = 0.012;

/*
 * How long a slab is allowed to be, in look-ahead units.
 *
 * This is the one number the flat lane did not need, and it is not a cosmetic
 * cap. Under perspective the near end of the road is enormously magnified: a
 * quarter note at 80bpm is 26% of the look-ahead window, which drew as a slab
 * covering *half the height of the well* by the time it reached the line. One
 * note filling half the playfield is not a note, it is a wall — it hides the
 * road behind it, and it invites the player to aim at its middle, which is a
 * late hit.
 *
 * Every rhythm game solves this the same way and for the same reason: the note
 * is a compact gem whose length carries no information, because the thing being
 * scored is the *onset*. Duration here is already only a legibility hint —
 * `buildTimeline` sets it to 90% of the gap between onsets, so it encodes the
 * tempo and nothing about the music.
 *
 * Capped rather than fixed, so a genuinely short note at a fast tempo still
 * draws shorter than the cap and the run keeps its rhythmic texture.
 */
const NOTE_MAX_Z = 0.085;

/*
 * How far past the line a struck note stays visible, in look-ahead units.
 *
 * A note that sails on under the camera at full brightness is the largest and
 * nearest thing on screen at exactly the moment the player needs to be reading
 * the *next* one. It fades over this distance instead — still enough travel to
 * read as an object leaving the frame, not so much that it competes.
 */
const NOTE_EXIT_Z = 0.05;

/**
 * How much of a note's colour the distance haze takes at the far end.
 *
 * Aerial perspective is the other half of the depth cue, and the cheaper half:
 * size alone reads as "small note", size plus fade reads as "distant note".
 */
const FOG_STRENGTH = 0.62;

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
 * Visible notes, deepest first, reused between frames.
 *
 * The road has to be painted back to front or a near slab will be overdrawn by
 * the distant one behind it, and the timeline is stored near-first. Rather than
 * allocate a reversed copy every frame — a per-frame allocation is exactly the
 * GC hitch the particle pool exists to avoid — indices are collected into this
 * fixed buffer and walked backwards. It only ever grows.
 */
const MAX_VISIBLE_NOTES = 512;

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
      rail: themeColour('--lane-rail', '#22e7ff'),
      horizon: themeColour('--lane-horizon', '#5f6ea8'),
      recess: themeColour('--lane-recess', '#02030a'),
    };

    /*
     * The display family, resolved once per draw-loop setup.
     *
     * Reading a computed style forces a style recalculation, which is not
     * something to do 60 times a second inside the note lane. The *size* now
     * varies per note with depth, so only the family can be hoisted; the
     * shorthand itself is rebuilt below, and only when the rounded size changes.
     */
    const displayFamily = themeColour('--font-display', 'system-ui, sans-serif');
    let appliedFontSize = -1;

    const applyFingerFont = (sizePx: number): void => {
      const size = Math.round(sizePx);
      if (size === appliedFontSize) return;
      appliedFontSize = size;
      context.font = `700 ${size}px ${displayFamily}`;
    };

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

    const whiteKeyCount = Math.max(1, countWhiteKeys(fromNote, toNote));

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

    /** Depth-sorted scratch buffer. See `MAX_VISIBLE_NOTES`. */
    const visible = new Int32Array(MAX_VISIBLE_NOTES);

    const emitSparks = (x: number, y: number, colour: string, count: number): void => {
      let emitted = 0;
      const nowMs = performance.now();

      for (const spark of sparks) {
        if (emitted >= count) break;
        if (spark.bornMs >= 0 && nowMs - spark.bornMs < spark.lifeMs) continue;

        // Fanned upward from the judgement line: a hit throws debris back up the
        // road, against the direction the notes are travelling, so the burst
        // reads as an impact rather than as more approaching notes.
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
      // own bloom and for notes to fly past it; it is furniture, at a fixed
      // offset, exactly as on a cabinet.
      const hitLineY = height - JUDGE_LINE_INSET_PX;
      const roadTopY = height * ROAD_TOP_FRACTION;
      const centreX = width / 2;

      /*
       * The camera.
       *
       * `horizonY` is solved for rather than chosen, so that `z = 1` lands at
       * `roadTopY` whatever the well's height is. Substituting `z = 1` into the
       * projection below and rearranging gives this line; it usually resolves
       * to a point above the top of the canvas, which is correct — the player
       * sees a stretch of road, not the vanishing point itself.
       */
      const horizonY =
        (roadTopY * (1 + PERSPECTIVE_STRENGTH) - hitLineY) / PERSPECTIVE_STRENGTH;

      /** Depth scale. 1 at the judgement line, shrinking with distance. */
      const scaleAt = (z: number): number => 1 / (1 + PERSPECTIVE_STRENGTH * z);

      const yAt = (z: number): number => horizonY + (hitLineY - horizonY) * scaleAt(z);

      /** `u` is a fraction across the key range: 0 at the lowest key, 1 above the highest. */
      const xAt = (u: number, z: number): number => centreX + (u - 0.5) * width * scaleAt(z);

      /** Aerial perspective: distant things lose contrast as well as size. */
      const fogAt = (z: number): number => 1 - FOG_STRENGTH * Math.min(1, Math.max(0, z));

      const clampZ = (z: number): number => Math.max(-ROAD_OVERSHOOT, z);

      const farY = yAt(1);

      /*
       * The road surface: recessed channels under the black keys.
       *
       * The road is divided into the same columns as the diagram beneath it, so
       * that a note's horizontal position carries meaning before there is a
       * second note to compare it against. The black-key columns are darker,
       * which is what makes the column pattern legible as a *keyboard* rather
       * than as arbitrary stripes.
       *
       * Drawn as tapered strokes rather than filled trapezoids. That is not
       * incidental: it keeps the whole static frame on `stroke`, so `fill` in
       * this canvas means "a note". A stroke has one width along its length, so
       * each channel is walked in a handful of depth bands with the width
       * recomputed per band — the taper is gradual enough that six bands are
       * indistinguishable from a continuous edge.
       */
      context.strokeStyle = colours.recess;
      context.lineCap = 'butt';

      for (let note = fromNote; note <= toNote; note += 1) {
        if (!isBlackKey(note)) continue;
        const span = keySpan(note, fromNote, whiteKeyCount);
        const centreU = span.left + span.width / 2;

        for (let band = 0; band < CHANNEL_BANDS; band += 1) {
          const zA = clampZ((band / CHANNEL_BANDS) * (1 + ROAD_OVERSHOOT) - ROAD_OVERSHOOT);
          const zB = clampZ(((band + 1) / CHANNEL_BANDS) * (1 + ROAD_OVERSHOOT) - ROAD_OVERSHOOT);
          const mid = (zA + zB) / 2;

          context.lineWidth = span.width * width * scaleAt(mid);
          context.globalAlpha = 0.8 * fogAt(mid);
          context.beginPath();
          context.moveTo(xAt(centreU, zA), yAt(zA));
          context.lineTo(xAt(centreU, zB), yAt(zB));
          context.stroke();
        }
      }

      /*
       * Lane separators.
       *
       * One hairline per white-key boundary, running the length of the road.
       * These are the strongest single cue in the whole image: a bundle of lines
       * converging on a common point is read as depth pre-attentively, before
       * any note has been drawn. Each is a straight line in road space and the
       * projection is projective, so each is still a straight line on screen and
       * costs exactly one segment.
       */
      context.strokeStyle = colours.line;
      context.lineWidth = 1;
      for (let i = 1; i < whiteKeyCount; i += 1) {
        const u = i / whiteKeyCount;
        /*
         * Drawn in two segments, brighter near the player.
         *
         * A single constant-alpha line the length of the road is wrong in both
         * halves at once: bright enough to separate the compressed far columns
         * means a cage of lines over the near ones, and dim enough for the near
         * field means the far columns blend into one dark mass and a distant
         * note cannot be assigned to a key. Splitting at the midpoint and
         * lighting the near half is the whole fix, and it costs one extra
         * segment per boundary.
         *
         * It is also the physically honest choice: this is the same aerial
         * perspective the notes are subject to, and the near field is where the
         * player has to resolve a specific column anyway.
         */
        const xNear = xAt(u, -ROAD_OVERSHOOT);
        const yNear = yAt(-ROAD_OVERSHOOT);
        const xMid = xAt(u, LANE_SPLIT_Z);
        const yMid = yAt(LANE_SPLIT_Z);

        context.globalAlpha = 0.3;
        context.beginPath();
        context.moveTo(xNear, yNear);
        context.lineTo(xMid, yMid);
        context.stroke();

        context.globalAlpha = 0.14;
        context.beginPath();
        context.moveTo(xMid, yMid);
        context.lineTo(xAt(u, 1), farY);
        context.stroke();
      }

      /*
       * The rails.
       *
       * The two outer edges of the road, lit. They frame the playfield the way a
       * cabinet's bezel frames a screen, and — because they are the pair of lines
       * whose convergence is most visible — they are what fixes the vanishing
       * point in the player's eye. Without them the columns read as a fan rather
       * than as a surface.
       */
      context.strokeStyle = colours.rail;
      context.shadowColor = colours.rail;
      context.shadowBlur = 8 + 10 * intensity;
      context.lineWidth = 2;
      context.globalAlpha = 0.5 + 0.3 * intensity;
      for (const u of [0, 1]) {
        context.beginPath();
        context.moveTo(xAt(u, -ROAD_OVERSHOOT), yAt(-ROAD_OVERSHOOT));
        context.lineTo(xAt(u, 1), farY);
        context.stroke();
      }
      context.shadowBlur = 0;

      /*
       * The rhythmic grid, as rungs laid across the road.
       *
       * Beats and bars are drawn at different weights on purpose. A grid of
       * identical lines is wallpaper; an accented line every four beats is a
       * *metre*, and it lets the player find the downbeat before a note has
       * arrived — which is the whole reason the grid is visible during the
       * count-off at all.
       *
       * In perspective these do a second job the flat lane could not: because
       * their spacing compresses with distance and expands as they approach,
       * the rungs sweeping towards the camera *are* the speed readout. A player
       * can see the tempo without counting anything.
       */
      const beatMs = timeline.msPerBeat;
      const barMs = beatMs * BEATS_PER_BAR;
      const firstBeat = Math.floor(now / beatMs) * beatMs;

      for (let t = firstBeat; t < now + lookAheadMs; t += beatMs) {
        const z = (t - now) / lookAheadMs;
        if (z > 1 || z < -ROAD_OVERSHOOT) continue;

        // A bar line is a beat that lands on a multiple of the bar length.
        // Rounded before the modulo because `t` accumulates float error over a
        // long run, and a downbeat that drifts into dimness halfway through an
        // attempt is worse than no accent at all.
        const isBar = Math.abs(Math.round(t / barMs) * barMs - t) < 1;
        const fog = fogAt(z);
        const y = yAt(z);

        context.strokeStyle = isBar ? colours.judge : colours.line;
        context.lineWidth = (isBar ? 1.8 : 1) * Math.max(0.4, scaleAt(z));
        context.globalAlpha = (isBar ? 0.3 : 0.15) * fog;
        context.beginPath();
        context.moveTo(xAt(0, z), y);
        context.lineTo(xAt(1, z), y);
        context.stroke();
      }

      /*
       * The horizon.
       *
       * A dim bar across the far end of the road, so material enters the
       * playfield *out of* something rather than fading in from nowhere. It also
       * gives the eye a resting edge at the top, which stops the converging
       * columns reading as a funnel.
       */
      context.strokeStyle = colours.horizon;
      context.lineWidth = 1;
      context.globalAlpha = 0.4;
      context.beginPath();
      context.moveTo(xAt(0, 1), farY);
      context.lineTo(xAt(1, 1), farY);
      context.stroke();

      /*
       * The judgement line.
       *
       * The brightest thing in the app, and drawn in three passes so it is: a
       * wide soft bloom, a mid-weight body, then a hard one-pixel core. A single
       * hairline reads as a divider; this reads as something emitting light,
       * which is what makes the eye rest on it rather than on the notes.
       *
       * It sits at `z = 0`, where the projection is identity, so it spans the
       * full width of the well and registers exactly with the keyboard diagram
       * beneath — the one row of the road where pitch can be read off directly.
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

      /*
       * Lit key-boundary ticks at the judgement line.
       *
       * The lane separators answer "which column is this note in?" all the way
       * down the road, but the question is only ever *settled* at the line — and
       * a receding hairline is at its weakest exactly there, because near the
       * camera it runs almost parallel to the eye's path along the row. These
       * are short bright marks straddling the line: the road's own tick marks,
       * in the same family as the gutter brackets.
       *
       * Drawn after the judgement line rather than with the other furniture, or
       * the line's 8px bloom pass would paint straight over them.
       *
       * This is the row where the highway hands off to the keyboard diagram
       * beneath, so it is worth spending contrast on: the ticks fall on the same
       * boundaries as the white keys below, which makes the handoff visible
       * rather than merely implied.
       */
      context.strokeStyle = colours.rail;
      context.lineWidth = 1.5;
      context.globalAlpha = 0.34 + 0.2 * intensity;
      for (let i = 1; i < whiteKeyCount; i += 1) {
        const x = xAt(i / whiteKeyCount, 0);
        context.beginPath();
        context.moveTo(x, hitLineY - JUDGE_TICK_PX);
        context.lineTo(x, hitLineY + JUDGE_TICK_PX * 0.5);
        context.stroke();
      }

      context.globalAlpha = 1;

      // Ghost notes first, so they sit *behind* the notes being asked for.
      //
      // Deliberately drawn as narrow hollow outlines offset to the right of the
      // key, in the ghost colour, at low opacity, with no finger numbers. A
      // ghost is what the player did last time, not a target: if it read like a
      // note to play, the road would be unreadable and the drill unfair.
      const ghostAttempt = ghostRef.current;
      if (ghostAttempt !== null) {
        context.lineWidth = 1.5;

        for (const note of ghostAttempt.notes) {
          const zNear = (note.timeMs - now) / lookAheadMs;
          if (zNear > 1) break;

          // Capped exactly as the expected notes are, so a ghost of a held note
          // cannot become a wall the road disappears behind. A recorded release
          // is genuinely variable, which makes the cap matter more here than for
          // the timeline's own uniform durations.
          const zFar = zNear + Math.min(NOTE_MAX_Z, note.durationMs / lookAheadMs);
          // Overlap rather than onset culling, or a long ghost would vanish
          // while its slab was still on the road.
          if (zFar < -ROAD_OVERSHOOT) continue;

          const near = clampZ(zNear);
          const far = Math.min(1, clampZ(zFar));

          const span = keySpan(note.note, fromNote, whiteKeyCount);
          // Offset to the right within the column and narrowed, so a ghost and
          // the note it is being compared against are legible side by side
          // rather than stacked.
          const uLeft = span.left + span.width * 0.56;
          const uRight = span.left + span.width * 0.98;

          // Recorded velocity drives opacity: an uneven past performance looks
          // uneven, which is the whole point of comparing against it.
          const weight = Math.min(1, Math.max(0.25, note.velocity / 110));
          const fog = fogAt(near);

          slab(context, xAt, yAt, uLeft, uRight, near, far);

          context.globalAlpha = 0.18 * weight * fog;
          context.fillStyle = colours.ghost;
          context.fill();

          context.globalAlpha = 0.5 * weight * fog;
          context.strokeStyle = colours.ghost;
          context.stroke();
        }

        context.globalAlpha = 1;
      }

      /*
       * Notes, painted back to front.
       *
       * Collected first, drawn in reverse, because the timeline runs near-first
       * and a road drawn in that order would let a distant slab overpaint the
       * one in front of it. Only notes inside the window are collected, so a
       * long run costs the same per frame as a short one.
       */
      /** A note's length on the road, capped so it stays a gem. See `NOTE_MAX_Z`. */
      const lengthZ = (durationMs: number): number =>
        Math.min(NOTE_MAX_Z, durationMs / lookAheadMs);

      let visibleCount = 0;
      for (let i = 0; i < timeline.notes.length; i += 1) {
        const note = timeline.notes[i];
        if (note === undefined) continue;
        const zNear = (note.timeMs - now) / lookAheadMs;
        if (zNear > 1) break;
        if (zNear + lengthZ(note.durationMs) < -ROAD_OVERSHOOT) continue;
        if (visibleCount >= MAX_VISIBLE_NOTES) break;
        visible[visibleCount] = i;
        visibleCount += 1;
      }

      for (let slot = visibleCount - 1; slot >= 0; slot -= 1) {
        const note = timeline.notes[visible[slot] ?? 0];
        if (note === undefined) continue;

        const zRaw = (note.timeMs - now) / lookAheadMs;
        const zNear = clampZ(zRaw);
        const zFar = Math.min(1, clampZ(zRaw + lengthZ(note.durationMs)));

        // Fade out as the note passes under the camera, so a departing slab
        // never outshines the one the player has to read next.
        const exit =
          zRaw >= 0 ? 1 : Math.max(0, 1 - Math.min(1, -zRaw / NOTE_EXIT_Z));
        if (exit <= 0) continue;

        const grade = resolvedRef.current.get(note.index);
        const colour =
          grade === undefined
            ? note.isCrossing
              ? colours.crossing
              : colours.pending
            : colours[grade];

        const span = keySpan(note.note, fromNote, whiteKeyCount);
        // A hair of inset on each side, so adjacent notes in a run read as
        // separate slabs rather than as one continuous ribbon.
        const inset = span.width * 0.06;
        const uLeft = span.left + inset;
        const uRight = span.left + span.width - inset;

        const nearScale = scaleAt(zNear);
        // Distance haze and the exit fade are the same channel as far as every
        // alpha below is concerned, so they are combined once here.
        const fog = fogAt(zNear) * exit;

        /*
         * A missed note is drawn hollow, not dim.
         *
         * Filled at low alpha it came out as a muddy dark-red slab sitting on
         * the hit line, which reads as a rendering fault rather than as a state
         * — it was described in review as looking like a z-index bug. The
         * problem is that "dim fill" is also what a *pending* slab looks like,
         * so the two states differed only in hue.
         *
         * An outline is unambiguous at a glance and carries the right tone: the
         * note is still there, it simply was not struck. It also keeps a missed
         * slab from competing with the live ones for brightness, which matters
         * because the player is aiming past it at the next note.
         */
        const missed = grade === 'miss';

        /*
         * The riser: the slab's front face.
         *
         * A flat quad lying on the road is a decal — correct in projection and
         * completely weightless. Extruding a few pixels of vertical face at the
         * leading edge is what makes the note read as an *object* travelling on
         * the surface, and it costs one more quad. The face is scaled by depth
         * like everything else, so it emerges as the note approaches rather than
         * being a constant border.
         *
         * Drawn before the top face so the top overlaps it, which hides the seam.
         */
        const riser = NOTE_RISER_PX * nearScale;
        const nearY = yAt(zNear);
        const nearLeftX = xAt(uLeft, zNear);
        const nearRightX = xAt(uRight, zNear);

        if (!missed && riser > 0.6) {
          context.beginPath();
          context.moveTo(nearLeftX, nearY);
          context.lineTo(nearRightX, nearY);
          context.lineTo(nearRightX, nearY + riser);
          context.lineTo(nearLeftX, nearY + riser);
          context.closePath();
          context.fillStyle = colour;
          context.globalAlpha = 0.9 * fog;
          context.fill();
        }

        // The top face.
        slab(context, xAt, yAt, uLeft, uRight, zNear, zFar);
        context.fillStyle = colour;

        if (missed) {
          // A dark fill *plus* a bright border, rather than a thin outline
          // alone. The first version of this was a 1.5px stroke at half alpha,
          // which solved the muddy slab by making the state nearly invisible —
          // a worse trade, since a missed note is information the player needs
          // in peripheral vision. The fill knocks the slab back so it cannot
          // be mistaken for a live target; the border keeps it legible.
          context.globalAlpha = 0.28 * fog;
          context.fill();
          // Stroked with a glow, because a plain 2px line on a narrow black-key
          // slab still read as a hairline against the bright hit line beside
          // it. The bloom is what makes the marker findable in peripheral
          // vision; the weight alone was not enough.
          context.globalAlpha = fog;
          context.strokeStyle = colour;
          context.lineWidth = 2.5 * Math.max(0.5, nearScale);
          context.shadowBlur = 10;
          context.shadowColor = colour;
          context.stroke();
          context.shadowBlur = 0;
        } else {
          context.globalAlpha = (grade === undefined ? 0.62 : 0.34) * fog;
          context.fill();
        }

        /*
         * The lit leading face.
         *
         * The last few milliseconds of the slab, at full strength. This is the
         * part the player actually aims: a uniformly-filled slab invites you to
         * aim at its middle, and aiming at the middle of a long slab is a late
         * hit. Measured in *time* rather than pixels so it stays the same
         * musical length however the perspective has stretched the note.
         */
        const edgeFar = Math.min(zFar, zNear + NOTE_EDGE_Z);
        // The lit edge is the aiming mark, so a missed slab does not get one:
        // there is nothing left to aim at, and lighting it would make the miss
        // the brightest thing near the line.
        slab(context, xAt, yAt, uLeft, uRight, zNear, edgeFar);
        context.globalAlpha = (missed ? 0.55 : grade === undefined ? 1 : 0.6) * fog;
        context.fill();

        // Glow on the slab approaching the line, so the eye is drawn to what is
        // about to be played rather than to the whole road. Scales with the
        // combo: a clean run visibly heats up the playfield.
        const deltaMs = note.timeMs - now;
        if (grade === undefined && deltaMs < 400 && deltaMs > -200) {
          context.globalAlpha = 0.5 * exit;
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
            (xAt(uLeft, 0) + xAt(uRight, 0)) / 2,
            hitLineY,
            colour,
            grade === 'perfect' ? SPARKS_PERFECT : SPARKS_HIT
          );
        }

        /*
         * The prescribed finger number, sized by depth.
         *
         * A fixed-size numeral on a receding slab is the one thing that would
         * break the illusion outright — it would sit on the road like a sticker
         * on the glass. It scales with the note, which also means it simply
         * stops being drawn when the note is too far away to carry it, and the
         * far end of the road stays clean.
         */
        const faceWidth = nearRightX - nearLeftX;
        const faceHeight = nearY - yAt(zFar);
        /*
         * Scaled with depth, but floored at the legibility limit.
         *
         * Two failure modes to avoid, and they pull in opposite directions. A
         * numeral that scales all the way down becomes pixel mush at the far end
         * — visual noise sitting exactly where the player is trying to read the
         * shape of what is coming. But suppressing it until the note is *close*
         * is worse, and is a pedagogical regression rather than a cosmetic one:
         * fingering has to be read early enough to shape the hand before the
         * note arrives, so a numeral that appears 600ms out is nearly useless.
         *
         * So the size is clamped rather than the draw being gated on depth: the
         * glyph stops shrinking at the floor and keeps being drawn as long as
         * the slab can physically carry it. The far end then self-regulates —
         * a distant black-key slab is narrower than the floored glyph needs and
         * silently drops its number, while the wider white-key slabs keep
         * theirs.
         */
        const rawFontSize = FINGER_BASE_PX * nearScale;
        const fontSize = Math.max(FINGER_MIN_PX, rawFontSize);

        if (
          note.finger !== null &&
          faceWidth > fontSize * 1.25 &&
          faceHeight > fontSize * 1.15
        ) {
          // Faded with distance so a far numeral is present but quiet, rather
          // than popping on at a threshold or shouting from the horizon.
          const appear = Math.min(1, 0.45 + 0.55 * (rawFontSize / FINGER_BASE_PX));
          context.globalAlpha = fog * appear;
          context.fillStyle = colours.text;
          applyFingerFont(fontSize);
          context.textAlign = 'center';
          context.textBaseline = 'middle';
          // Set slightly forward of the slab's midpoint: in perspective the near
          // half of a quad occupies most of its screen area, so the true centre
          // reads as sitting too far back.
          const zLabel = zNear + (zFar - zNear) * 0.35;
          context.fillText(
            String(note.finger),
            (xAt(uLeft, zLabel) + xAt(uRight, zLabel)) / 2,
            yAt(zLabel)
          );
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
        const sx = spark.x + spark.vx * age;
        // Gravity, so the debris arcs instead of travelling in a straight line.
        // A straight line reads as a laser; an arc reads as a spark.
        const sy = spark.y + spark.vy * age + SPARK_GRAVITY * age * age;
        context.beginPath();
        context.moveTo(sx, sy);
        context.lineTo(sx + SPARK_SIZE_PX, sy);
        context.lineTo(sx + SPARK_SIZE_PX, sy + SPARK_SIZE_PX);
        context.lineTo(sx, sy + SPARK_SIZE_PX);
        context.closePath();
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

/**
 * A quad lying on the road between two depths, as a path.
 *
 * Deliberately a path rather than a fill call. Two reasons, both practical: the
 * caller can fill it more than once — flat, then again with a shadow — without
 * restating the geometry, and every filled thing in this canvas goes through
 * `beginPath`/`fill`, which keeps the draw calls uniform for the recording
 * context the lane's tests inspect.
 *
 * Corners are wound far-left, far-right, near-right, near-left, so the two ends
 * are separate edges rather than a bowtie.
 */
function slab(
  context: CanvasRenderingContext2D,
  xAt: (u: number, z: number) => number,
  yAt: (z: number) => number,
  uLeft: number,
  uRight: number,
  zNear: number,
  zFar: number
): void {
  const farY = yAt(zFar);
  const nearY = yAt(zNear);

  context.beginPath();
  context.moveTo(xAt(uLeft, zFar), farY);
  context.lineTo(xAt(uRight, zFar), farY);
  context.lineTo(xAt(uRight, zNear), nearY);
  context.lineTo(xAt(uLeft, zNear), nearY);
  context.closePath();
}
