/**
 * The falling-note piano-roll lane.
 *
 * Notes descend towards a hit line at the bottom, aligned horizontally with the
 * 88-key diagram beneath. This is the app's substitute for staff notation:
 * position means pitch, vertical distance means time, and the prescribed finger
 * number rides on each block.
 *
 * Rendered to a canvas, driven by `requestAnimationFrame`, and reading the
 * attempt clock directly rather than from React state. At sixteenth notes a
 * React re-render per frame would drop frames, and the feel rules require 60fps
 * with nothing blocking input.
 *
 * The fingering shown here is *prescribed*. MIDI cannot report which finger
 * pressed a key, so these numbers are guidance and are never scored.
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
}

/** Colours are read from CSS variables so the theme stays restylable. */
function themeColour(name: string, fallback: string): string {
  if (typeof getComputedStyle === 'undefined') return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value === '' ? fallback : value;
}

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

  useEffect(() => {
    elapsedRef.current = elapsedMs;
    resolvedRef.current = resolved;
    activeRef.current = active;
    ghostRef.current = ghost;
  }, [elapsedMs, resolved, active, ghost]);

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
    };

    // Resolved once per draw-loop setup, not per frame: reading a computed style
    // forces a style recalculation, which is not something to do 60 times a
    // second inside the note lane.
    const fingerFont = themeFont(600, 11);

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

    const draw = (): void => {
      const rect = canvas.getBoundingClientRect();
      const width = rect.width;
      const height = rect.height;

      context.clearRect(0, 0, width, height);

      const now = elapsedRef.current();
      const hitLineY = height - 26;

      // Beat gridlines, so the pulse is visible even before a note arrives.
      context.strokeStyle = colours.line;
      context.lineWidth = 1;
      const beatMs = timeline.msPerBeat;
      const firstBeat = Math.floor(now / beatMs) * beatMs;
      for (let t = firstBeat; t < now + lookAheadMs; t += beatMs) {
        const y = hitLineY - ((t - now) / lookAheadMs) * hitLineY;
        if (y < 0 || y > hitLineY) continue;
        context.globalAlpha = 0.25;
        context.beginPath();
        context.moveTo(0, y);
        context.lineTo(width, y);
        context.stroke();
      }
      context.globalAlpha = 1;

      // The hit line itself.
      context.strokeStyle = colours.perfect;
      context.lineWidth = 2;
      context.globalAlpha = 0.8;
      context.beginPath();
      context.moveTo(0, hitLineY);
      context.lineTo(width, hitLineY);
      context.stroke();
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

        context.globalAlpha = grade === undefined ? 0.92 : 0.55;
        context.fillStyle = colour;
        roundedRect(context, x + 1, y, Math.max(3, w - 2), noteHeight, 3);
        context.fill();

        // Glow on the block approaching the line, so the eye is drawn to what
        // is about to be played rather than to the whole column.
        if (grade === undefined && delta < 400 && delta > -200) {
          context.globalAlpha = 0.4;
          context.shadowBlur = 16;
          context.shadowColor = colour;
          context.fill();
          context.shadowBlur = 0;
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
