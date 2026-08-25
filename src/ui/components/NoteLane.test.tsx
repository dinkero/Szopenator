/**
 * @vitest-environment jsdom
 */

/**
 * Note lane ghost rendering.
 *
 * jsdom has no canvas, so this cannot assert pixels. What it *can* assert is the
 * thing that would actually break the drill: that adding a ghost never throws,
 * never restarts the animation loop, and that the ghost is drawn as a distinct
 * shape from the notes being asked for.
 *
 * The 2D context is a recording stub, so the draw calls themselves are
 * inspectable — which is how "ghosts are drawn behind the expected notes" and
 * "ghosts carry no finger numbers" become testable rather than aspirational.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { buildTimeline, scaleExercise } from '../../core/exercise/timeline';
import { toGhostNotes } from '../../core/ghost/ghost';
import { noteOff, noteOn } from '../../core/scoring/events';
import type { TimingGrade } from '../../core/scoring/scoring';
import { NoteLane } from './NoteLane';

interface DrawCall {
  readonly op: string;
  readonly args: readonly unknown[];
}

let calls: DrawCall[] = [];

/** A 2D context that records what it was asked to draw. */
function makeRecordingContext(): CanvasRenderingContext2D {
  const record =
    (op: string) =>
    (...args: unknown[]): void => {
      calls.push({ op, args });
    };

  return {
    canvas: null,
    fillStyle: '',
    strokeStyle: '',
    globalAlpha: 1,
    lineWidth: 1,
    shadowBlur: 0,
    shadowColor: '',
    font: '',
    textAlign: '',
    textBaseline: '',
    setTransform: record('setTransform'),
    clearRect: record('clearRect'),
    beginPath: record('beginPath'),
    closePath: record('closePath'),
    moveTo: record('moveTo'),
    lineTo: record('lineTo'),
    arcTo: record('arcTo'),
    stroke: record('stroke'),
    fill: record('fill'),
    fillText: record('fillText'),
  } as unknown as CanvasRenderingContext2D;
}

const timeline = buildTimeline(
  scaleExercise({ startNote: 60, hand: 'right', bpm: 80, subdivision: 'quarter' })
);

/** A past attempt of the same scale, played slightly unevenly. */
function ghostAttempt(): ReturnType<typeof toGhostNotes> {
  const events = [];
  for (let i = 0; i < 8; i += 1) {
    const at = timeline.firstNoteMs + i * timeline.msPerNote + (i % 2 === 0 ? 12 : -9);
    events.push(noteOn(60 + i, at, 60 + i * 6));
    events.push(noteOff(60 + i, at + 300));
  }
  return toGhostNotes(events);
}

const noResolved = new Map<number, TimingGrade>();

beforeEach(() => {
  calls = [];

  // Spied rather than assigned: `getContext` is a heavily overloaded signature
  // covering webgl and bitmaprenderer, and only the 2d path matters here.
  vi.spyOn(window.HTMLCanvasElement.prototype, 'getContext').mockImplementation(() =>
    makeRecordingContext()
  );
  window.HTMLCanvasElement.prototype.getBoundingClientRect = () =>
    ({ width: 900, height: 400, top: 0, left: 0, right: 900, bottom: 400, x: 0, y: 0 }) as DOMRect;

  window.ResizeObserver = class {
    observe(): void {
      /* no layout in jsdom */
    }
    unobserve(): void {
      /* no layout in jsdom */
    }
    disconnect(): void {
      /* no layout in jsdom */
    }
  };

  // Each mounted lane draws exactly one frame, synchronously.
  //
  // Keyed on the callback identity rather than a global counter: `draw`
  // re-schedules itself, so a counter would either recurse forever or starve a
  // second lane rendered in the same test. Each mount closes over a fresh
  // `draw`, so a seen-set gives precisely one frame per lane.
  const drawn = new WeakSet<FrameRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    if (!drawn.has(callback)) {
      drawn.add(callback);
      callback(0);
    }
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('NoteLane without a ghost', () => {
  it('renders a canvas', () => {
    const { container } = render(
      <NoteLane timeline={timeline} elapsedMs={() => 0} resolved={noResolved} active />
    );
    expect(container.querySelector('canvas.note-lane')).not.toBeNull();
  });

  it('draws the expected notes once they are inside the look-ahead window', () => {
    render(
      <NoteLane timeline={timeline} elapsedMs={() => timeline.firstNoteMs} resolved={noResolved} active />
    );
    expect(calls.filter((c) => c.op === 'fill').length).toBeGreaterThan(0);
  });

  it('draws no note blocks before anything is within the look-ahead window', () => {
    // A four-beat count-off at 80 bpm is 3000 ms, past the 2600 ms window, so
    // the lane correctly shows only gridlines at time zero.
    render(<NoteLane timeline={timeline} elapsedMs={() => 0} resolved={noResolved} active />);
    expect(calls.filter((c) => c.op === 'fill')).toHaveLength(0);
  });

  it('survives a missing 2D context', () => {
    // A machine with no canvas acceleration, and jsdom itself.
    vi.spyOn(window.HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null);
    expect(() =>
      render(<NoteLane timeline={timeline} elapsedMs={() => 0} resolved={noResolved} active />)
    ).not.toThrow();
  });
});

/**
 * The well, and why these are worth pinning.
 *
 * The lane is a canvas, so nothing here can assert that it *looks* right — that
 * is what the screenshots are for. What the recording context can prove is the
 * two things a restyle of the playfield would break silently: that the static
 * furniture still gets drawn when there is nothing to play, and that the
 * escalation is actually wired to the combo rather than being a token nobody
 * reads.
 */
describe('the playfield well', () => {
  it('draws its furniture before any note is in the window', () => {
    // At time zero the count-off has not finished, so there is nothing to play.
    // The well is still a well: key columns, grid, judgement line, brackets.
    render(<NoteLane timeline={timeline} elapsedMs={() => 0} resolved={noResolved} active />);
    expect(calls.filter((c) => c.op === 'stroke').length).toBeGreaterThan(0);
    // And still no note blocks, which the existing case above also pins.
    expect(calls.filter((c) => c.op === 'fill')).toHaveLength(0);
  });

  it('escalates what it draws as the combo climbs', () => {
    /*
     * The judgement line's bloom is scaled by `comboIntensity`, so a lane at a
     * high combo genuinely paints differently from a cold one. Asserted through
     * `shadowBlur` because that is the property carrying it — a test that only
     * checked the call *count* would pass against a lane that ignored the combo
     * entirely.
     */
    const blurs: number[] = [];

    for (const combo of [0, 100]) {
      calls = [];
      const context = makeRecordingContext();
      const seen: number[] = [];
      // Sample the blur at each stroke, since the value is mutated between them.
      Object.defineProperty(context, 'shadowBlur', {
        get: () => seen.at(-1) ?? 0,
        set: (value: number) => {
          seen.push(value);
        },
      });
      vi.spyOn(window.HTMLCanvasElement.prototype, 'getContext').mockImplementation(
        () => context
      );

      render(
        <NoteLane
          timeline={timeline}
          elapsedMs={() => timeline.firstNoteMs}
          resolved={noResolved}
          active
          combo={combo}
        />
      );

      blurs.push(Math.max(...seen, 0));
      cleanup();
    }

    expect(blurs[1]).toBeGreaterThan(blurs[0] ?? 0);
  });

  it('treats a missing combo as a calm lane rather than a broken one', () => {
    // The prop is optional so a caller with no notion of a combo — a preview, a
    // test — gets a lane that draws, not one that throws on `undefined`.
    expect(() =>
      render(
        <NoteLane
          timeline={timeline}
          elapsedMs={() => timeline.firstNoteMs}
          resolved={noResolved}
          active
        />
      )
    ).not.toThrow();
  });

  it('sparks a resolved note once, not once per frame', () => {
    /*
     * The pool is fixed and capped, and the guard against re-emitting is a set
     * of note indices owned by the draw loop. Without it every frame would emit
     * a fresh burst for every already-resolved note, the pool would saturate
     * instantly, and the allocation-free design would be pointless.
     *
     * Two frames of the same resolved state must therefore not keep growing the
     * work. Frames are driven manually here rather than by the one-shot stub.
     */
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });

    const resolved = new Map<number, TimingGrade>([[0, 'perfect']]);
    render(
      <NoteLane
        timeline={timeline}
        elapsedMs={() => timeline.firstNoteMs}
        resolved={resolved}
        active
      />
    );

    frames.shift()?.(0);
    const first = calls.length;
    calls = [];
    frames.shift()?.(16);
    const second = calls.length;

    // The second frame draws the same scene plus decaying sparks, never a
    // second burst — so it cannot cost dramatically more than the first.
    expect(second).toBeLessThanOrEqual(first * 1.5);
  });
});

/**
 * The perspective projection.
 *
 * The lane is a receding road rather than a flat piano roll, and that is a
 * claim about *geometry* — which means the recording context can prove it,
 * where a screenshot can only suggest it. A vision model asked whether these
 * quads taper reported confidently that they did not; the coordinates say
 * otherwise, and the coordinates are right. That disagreement is the argument
 * for pinning it here.
 *
 * Each note is drawn as a four-corner quad through `moveTo`/`lineTo`, wound far
 * edge first, so the corners are recoverable from the call log.
 */
describe('the perspective projection', () => {
  /** Quads that look like a note body: four corners, non-degenerate. */
  function quads(): { x: number; y: number }[][] {
    const shapes: { x: number; y: number }[][] = [];
    let current: { x: number; y: number }[] | null = null;

    for (const call of calls) {
      if (call.op === 'moveTo') {
        current = [{ x: call.args[0] as number, y: call.args[1] as number }];
        continue;
      }
      if (call.op === 'lineTo' && current !== null) {
        current.push({ x: call.args[0] as number, y: call.args[1] as number });
        continue;
      }
      if (call.op === 'closePath' && current !== null) {
        if (current.length === 4) shapes.push(current);
        current = null;
      }
    }
    return shapes;
  }

  it('draws note quads whose far edge is narrower than their near edge', () => {
    /*
     * The single geometric claim that separates a road from a chart. A flat
     * lane draws axis-aligned rectangles, where the two horizontal edges are
     * exactly equal; under perspective the edge further from the camera must be
     * strictly shorter, because it is further away.
     *
     * Asserted over the widest note available rather than all of them: a note
     * clipped by the near plane can be short enough that the difference is
     * below float noise, and that is not a failure.
     */
    render(
      <NoteLane
        timeline={timeline}
        elapsedMs={() => timeline.firstNoteMs}
        resolved={noResolved}
        active
      />
    );

    const tapers = quads()
      .map((q) => {
        const far = Math.abs((q[1]?.x ?? 0) - (q[0]?.x ?? 0));
        const near = Math.abs((q[2]?.x ?? 0) - (q[3]?.x ?? 0));
        return near - far;
      })
      .filter((d) => Number.isFinite(d));

    expect(tapers.length).toBeGreaterThan(0);
    // At least one quad tapers appreciably. Sub-pixel would mean the projection
    // had been flattened back into a rectangle.
    expect(Math.max(...tapers)).toBeGreaterThan(1);
  });

  it('draws nearer notes larger than more distant ones', () => {
    /*
     * Depth has to be carried by size, not only by position, or the road is
     * just a trapezoid drawn behind a flat chart. Compared across two frames of
     * the *same* note rather than between two different notes, so key width
     * cannot confound the result.
     */
    const widthAt = (elapsed: number): number => {
      calls = [];
      render(
        <NoteLane
          timeline={timeline}
          elapsedMs={() => elapsed}
          resolved={noResolved}
          active
        />
      );
      const widths = quads().map((q) => Math.abs((q[2]?.x ?? 0) - (q[3]?.x ?? 0)));
      cleanup();
      return Math.max(0, ...widths);
    };

    // The first note, seen early in its approach and again as it arrives.
    const far = widthAt(timeline.firstNoteMs - 2000);
    const near = widthAt(timeline.firstNoteMs);

    expect(far).toBeGreaterThan(0);
    expect(near).toBeGreaterThan(far);
  });

  it('keeps the judgement line the full width of the well', () => {
    /*
     * `scale(0) = 1` exactly. The judgement line is the one row where the road
     * is unprojected, which is what keeps it registered with the keyboard
     * diagram sitting flush beneath it. If the projection ever gained a scale
     * factor at z=0, the lane and the diagram would silently stop agreeing
     * about which key a note lands on.
     */
    render(<NoteLane timeline={timeline} elapsedMs={() => 0} resolved={noResolved} active />);

    // The canvas is stubbed at 900px wide; the line spans it corner to corner.
    const spans = calls.filter(
      (c) => c.op === 'lineTo' && c.args[0] === 900
    );
    expect(spans.length).toBeGreaterThan(0);
  });

  it('caps a long note so it cannot become a wall', () => {
    /*
     * Under perspective the near field is hugely magnified, so an uncapped
     * quarter note drew as a slab covering half the well — hiding the road
     * behind it and inviting the player to aim at its middle, which is a late
     * hit. The cap is a playability constraint, not a style choice.
     */
    render(
      <NoteLane
        timeline={timeline}
        elapsedMs={() => timeline.firstNoteMs}
        resolved={noResolved}
        active
      />
    );

    // Canvas is stubbed 400px tall.
    const heights = quads().map((q) => Math.abs((q[2]?.y ?? 0) - (q[1]?.y ?? 0)));
    expect(heights.length).toBeGreaterThan(0);
    expect(Math.max(...heights)).toBeLessThan(400 * 0.5);
  });
});

describe('NoteLane with a ghost', () => {
  it('renders without throwing', () => {
    expect(() =>
      render(
        <NoteLane
          timeline={timeline}
          elapsedMs={() => timeline.firstNoteMs}
          resolved={noResolved}
          active
          ghost={ghostAttempt()}
        />
      )
    ).not.toThrow();
  });

  it('draws strictly more than the drill alone does', () => {
    render(<NoteLane timeline={timeline} elapsedMs={() => timeline.firstNoteMs} resolved={noResolved} active />);
    const withoutGhost = calls.length;

    calls = [];
    render(
      <NoteLane
        timeline={timeline}
        elapsedMs={() => timeline.firstNoteMs}
        resolved={noResolved}
        active
        ghost={ghostAttempt()}
      />
    );

    expect(calls.length).toBeGreaterThan(withoutGhost);
  });

  it('outlines ghost blocks as well as filling them', () => {
    // Hollow outlines are what make a ghost readable as a past performance
    // rather than as a note to play.
    render(<NoteLane timeline={timeline} elapsedMs={() => timeline.firstNoteMs} resolved={noResolved} active />);
    const strokesWithout = calls.filter((c) => c.op === 'stroke').length;

    calls = [];
    render(
      <NoteLane
        timeline={timeline}
        elapsedMs={() => timeline.firstNoteMs}
        resolved={noResolved}
        active
        ghost={ghostAttempt()}
      />
    );

    expect(calls.filter((c) => c.op === 'stroke').length).toBeGreaterThan(strokesWithout);
  });

  it('never draws a finger number for a ghost note', () => {
    // MIDI cannot report which finger pressed a key, so a replay cannot reveal
    // fingering. The ghost pass must add no text at all.
    render(<NoteLane timeline={timeline} elapsedMs={() => timeline.firstNoteMs} resolved={noResolved} active />);
    const textWithout = calls.filter((c) => c.op === 'fillText').length;

    calls = [];
    render(
      <NoteLane
        timeline={timeline}
        elapsedMs={() => timeline.firstNoteMs}
        resolved={noResolved}
        active
        ghost={ghostAttempt()}
      />
    );

    expect(calls.filter((c) => c.op === 'fillText')).toHaveLength(textWithout);
  });

  it('handles an empty ghost', () => {
    expect(() =>
      render(
        <NoteLane
          timeline={timeline}
          elapsedMs={() => 0}
          resolved={noResolved}
          active
          ghost={toGhostNotes([])}
        />
      )
    ).not.toThrow();
  });

  it('handles a ghost far outside the visible window', () => {
    // Culling must not depend on the ghost overlapping the drill at all.
    const distant = toGhostNotes([noteOn(60, 900_000), noteOff(60, 900_200)]);
    expect(() =>
      render(
        <NoteLane
          timeline={timeline}
          elapsedMs={() => 0}
          resolved={noResolved}
          active
          ghost={distant}
        />
      )
    ).not.toThrow();
  });

  it('handles a ghost with notes outside the drawn key range', () => {
    // A best set in a different octave must not draw off-canvas or throw.
    const outOfRange = toGhostNotes([noteOn(24, 0), noteOff(24, 200), noteOn(104, 300), noteOff(104, 500)]);
    expect(() =>
      render(
        <NoteLane
          timeline={timeline}
          elapsedMs={() => 0}
          resolved={noResolved}
          active
          ghost={outOfRange}
          fromNote={60}
          toNote={72}
        />
      )
    ).not.toThrow();
  });

  it('handles a very long ghost note spanning the whole lane', () => {
    const held = toGhostNotes([noteOn(60, 0)], { endMs: 60_000 });
    expect(() =>
      render(
        <NoteLane
          timeline={timeline}
          elapsedMs={() => 30_000}
          resolved={noResolved}
          active
          ghost={held}
        />
      )
    ).not.toThrow();
  });
});
