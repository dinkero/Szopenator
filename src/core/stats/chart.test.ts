import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHART_BOX,
  areaPath,
  axisTicks,
  barGeometry,
  buildLineChart,
  horizontalBar,
  linePath,
  polylinePoints,
  seriesPoints,
} from './chart';

const RANGE = { min: 0, max: 100 };
const BOX = { width: 100, height: 40, padding: 2 };

describe('seriesPoints', () => {
  it('returns nothing for an empty series', () => {
    expect(seriesPoints([], RANGE, BOX)).toEqual([]);
  });

  it('centres a single point instead of pinning it to the left edge', () => {
    const points = seriesPoints([50], RANGE, BOX);
    expect(points).toHaveLength(1);
    expect(points[0]?.x).toBe(BOX.width / 2);
  });

  it('spans the padded width', () => {
    const points = seriesPoints([0, 50, 100], RANGE, BOX);
    expect(points[0]?.x).toBe(BOX.padding);
    expect(points.at(-1)?.x).toBe(BOX.width - BOX.padding);
  });

  it('inverts y so a high score sits at the top', () => {
    const points = seriesPoints([0, 100], RANGE, BOX);
    expect(points[0]?.y).toBeGreaterThan(points[1]?.y ?? 0);
    expect(points[1]?.y).toBe(BOX.padding);
    expect(points[0]?.y).toBe(BOX.height - BOX.padding);
  });

  it('keeps every point inside the box', () => {
    const points = seriesPoints([-50, 0, 55, 100, 500], RANGE, BOX);
    for (const point of points) {
      expect(point.x).toBeGreaterThanOrEqual(BOX.padding);
      expect(point.x).toBeLessThanOrEqual(BOX.width - BOX.padding);
      expect(point.y).toBeGreaterThanOrEqual(BOX.padding);
      expect(point.y).toBeLessThanOrEqual(BOX.height - BOX.padding);
    }
  });

  it('spaces points evenly', () => {
    const points = seriesPoints([1, 2, 3, 4, 5], RANGE, BOX);
    const gaps = points.slice(1).map((point, i) => point.x - (points[i]?.x ?? 0));
    for (const gap of gaps) expect(gap).toBeCloseTo(gaps[0] ?? 0, 10);
  });

  it('centres a flat series vertically rather than dividing by zero', () => {
    const points = seriesPoints([90, 90], { min: 90, max: 90 }, BOX);
    for (const point of points) expect(Number.isFinite(point.y)).toBe(true);
  });

  it('uses the default box when none is given', () => {
    const points = seriesPoints([0, 100], RANGE);
    expect(points.at(-1)?.x).toBe(DEFAULT_CHART_BOX.width - DEFAULT_CHART_BOX.padding);
  });
});

describe('polylinePoints', () => {
  it('is empty for no points', () => {
    expect(polylinePoints([])).toBe('');
  });

  it('formats as space-separated pairs', () => {
    expect(polylinePoints([{ x: 1, y: 2 }, { x: 3.456, y: 4 }])).toBe('1,2 3.46,4');
  });
});

describe('linePath', () => {
  it('is empty for no points', () => {
    expect(linePath([])).toBe('');
  });

  it('draws a visible dash for a single point', () => {
    // A zero-length path renders as nothing, and the player's one attempt must
    // be visible.
    const path = linePath([{ x: 50, y: 20 }]);
    expect(path).toContain('M');
    expect(path).toContain('L');
    expect(path).not.toBe('');
  });

  it('draws a move followed by line segments', () => {
    const path = linePath([
      { x: 0, y: 0 },
      { x: 10, y: 5 },
      { x: 20, y: 2 },
    ]);
    expect(path).toBe('M 0 0 L 10 5 L 20 2');
  });

  it('rounds coordinates to keep the path short', () => {
    expect(linePath([{ x: 1.23456, y: 2.98765 }, { x: 3, y: 4 }])).toBe('M 1.23 2.99 L 3 4');
  });
});

describe('areaPath', () => {
  it('is empty for no points', () => {
    expect(areaPath([], BOX)).toBe('');
  });

  it('closes along the baseline', () => {
    const path = areaPath(
      [
        { x: 2, y: 10 },
        { x: 98, y: 5 },
      ],
      BOX
    );
    expect(path.endsWith('Z')).toBe(true);
    expect(path).toContain(`L 98 ${BOX.height - BOX.padding}`);
    expect(path).toContain(`L 2 ${BOX.height - BOX.padding}`);
  });

  it('closes even for a single point', () => {
    expect(areaPath([{ x: 50, y: 10 }], BOX).endsWith('Z')).toBe(true);
  });
});

describe('buildLineChart', () => {
  it('reports empty for no data', () => {
    const chart = buildLineChart([]);
    expect(chart.empty).toBe(true);
    expect(chart.path).toBe('');
    expect(chart.points).toEqual([]);
  });

  it('builds a drawable chart from a single attempt', () => {
    const chart = buildLineChart([88]);
    expect(chart.empty).toBe(false);
    expect(chart.path).not.toBe('');
    expect(chart.range.max).toBeGreaterThan(chart.range.min);
  });

  it('pads a flat series so the line is not on an axis', () => {
    const chart = buildLineChart([90, 90, 90]);
    expect(chart.range.max).toBeGreaterThan(chart.range.min);
    for (const point of chart.points) {
      expect(point.y).toBeGreaterThan(chart.box.padding);
      expect(point.y).toBeLessThan(chart.box.height - chart.box.padding);
    }
  });

  it('honours a fixed range', () => {
    const chart = buildLineChart([50], { range: { min: 0, max: 100 } });
    expect(chart.range).toEqual({ min: 0, max: 100 });
  });

  it('honours a custom box', () => {
    const chart = buildLineChart([10, 90], { box: BOX });
    expect(chart.box).toBe(BOX);
    expect(chart.points.at(-1)?.x).toBe(BOX.width - BOX.padding);
  });
});

describe('horizontalBar', () => {
  it('is zero for a zero value', () => {
    expect(horizontalBar(0, RANGE, 100)).toBe(0);
  });

  it('fills the width at the top of the range', () => {
    expect(horizontalBar(100, RANGE, 100)).toBe(100);
  });

  it('scales in between', () => {
    expect(horizontalBar(50, RANGE, 100)).toBe(50);
  });

  it('keeps a sliver visible for a small non-zero value', () => {
    // A bar that rounds to nothing reads as "no data", not "a low score".
    expect(horizontalBar(0.0001, RANGE, 100)).toBeGreaterThan(0);
    expect(horizontalBar(20, { min: 20, max: 100 }, 100)).toBeGreaterThan(0);
  });

  it('never exceeds the available width', () => {
    expect(horizontalBar(500, RANGE, 100)).toBeLessThanOrEqual(100);
  });
});

describe('barGeometry', () => {
  it('returns nothing for no values', () => {
    expect(barGeometry([], RANGE, BOX)).toEqual([]);
  });

  it('emits one bar per value', () => {
    expect(barGeometry([10, 20, 30], RANGE, BOX)).toHaveLength(3);
  });

  it('lays bars out left to right without overlapping', () => {
    const bars = barGeometry([10, 20, 30, 40], RANGE, BOX);
    for (let i = 1; i < bars.length; i += 1) {
      const previous = bars[i - 1];
      const current = bars[i];
      expect(current?.x).toBeGreaterThanOrEqual((previous?.x ?? 0) + (previous?.width ?? 0));
    }
  });

  it('keeps every bar inside the box', () => {
    const bars = barGeometry([0, 55, 100], RANGE, BOX);
    for (const bar of bars) {
      expect(bar.x).toBeGreaterThanOrEqual(BOX.padding - 0.001);
      expect(bar.x + bar.width).toBeLessThanOrEqual(BOX.width - BOX.padding + 0.001);
      expect(bar.y).toBeGreaterThanOrEqual(BOX.padding - 0.001);
      expect(bar.y + bar.height).toBeLessThanOrEqual(BOX.height - BOX.padding + 0.001);
    }
  });

  it('grows upward from the baseline', () => {
    const bars = barGeometry([25, 100], RANGE, BOX);
    const baseline = BOX.height - BOX.padding;
    for (const bar of bars) expect(bar.y + bar.height).toBeCloseTo(baseline, 6);
    expect(bars[1]?.height).toBeGreaterThan(bars[0]?.height ?? 0);
  });

  it('gives a zero value no height but still a slot', () => {
    const bars = barGeometry([0, 100], RANGE, BOX);
    expect(bars[0]?.height).toBe(0);
    expect(bars[0]?.width).toBeGreaterThan(0);
  });

  it('handles twelve keys without bars vanishing', () => {
    const bars = barGeometry(Array.from({ length: 12 }, () => 80), RANGE, BOX);
    expect(bars).toHaveLength(12);
    for (const bar of bars) expect(bar.width).toBeGreaterThan(0);
  });
});

describe('axisTicks', () => {
  it('includes both bounds', () => {
    const ticks = axisTicks(RANGE, 3);
    expect(ticks[0]).toBe(0);
    expect(ticks.at(-1)).toBe(100);
  });

  it('spaces ticks evenly', () => {
    expect(axisTicks({ min: 0, max: 10 }, 3)).toEqual([0, 5, 10]);
  });

  it('never emits fewer than the two bounds', () => {
    expect(axisTicks(RANGE, 1)).toHaveLength(2);
    expect(axisTicks(RANGE, 0)).toHaveLength(2);
  });

  it('collapses to one tick for a zero-width range', () => {
    expect(axisTicks({ min: 90, max: 90 })).toEqual([90]);
  });
});
