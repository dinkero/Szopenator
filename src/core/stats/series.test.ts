import { describe, expect, it } from 'vitest';
import {
  MIN_TREND_SAMPLES,
  TREND_DEAD_ZONE,
  downsample,
  extent,
  mean,
  normalise,
  paddedExtent,
  rollingMean,
  standardDeviation,
  trendOf,
} from './series';

describe('mean', () => {
  it('is null for an empty list', () => {
    expect(mean([])).toBeNull();
  });

  it('averages a list', () => {
    expect(mean([90])).toBe(90);
    expect(mean([80, 90, 100])).toBe(90);
  });

  it('handles negative values', () => {
    expect(mean([-10, 10])).toBe(0);
  });
});

describe('standardDeviation', () => {
  it('is null for an empty list', () => {
    expect(standardDeviation([])).toBeNull();
  });

  it('is zero for identical values', () => {
    expect(standardDeviation([88, 88, 88])).toBe(0);
  });

  it('measures spread', () => {
    expect(standardDeviation([2, 4, 4, 4, 5, 5, 7, 9])).toBe(2);
  });
});

describe('rollingMean', () => {
  it('returns nothing for no input', () => {
    expect(rollingMean([], 3)).toEqual([]);
  });

  it('emits one point per input', () => {
    expect(rollingMean([1, 2, 3, 4, 5], 3)).toHaveLength(5);
  });

  it('averages over whatever is available at the start', () => {
    // Dropping early points would leave a new player's chart empty.
    expect(rollingMean([10, 20, 30], 3)).toEqual([10, 15, 20]);
  });

  it('slides a full window once it has one', () => {
    expect(rollingMean([10, 20, 30, 40], 2)).toEqual([10, 15, 25, 35]);
  });

  it('is the identity for a window of one', () => {
    expect(rollingMean([5, 9, 2], 1)).toEqual([5, 9, 2]);
  });

  it('treats a non-positive window as one', () => {
    expect(rollingMean([5, 9], 0)).toEqual([5, 9]);
    expect(rollingMean([5, 9], -4)).toEqual([5, 9]);
  });

  it('smooths towards the overall mean with a large window', () => {
    const smoothed = rollingMean([100, 0, 100, 0], 4);
    expect(smoothed.at(-1)).toBe(50);
  });
});

describe('extent', () => {
  it('is null for an empty list', () => {
    expect(extent([])).toBeNull();
  });

  it('finds the bounds', () => {
    expect(extent([50, 90, 70])).toEqual({ min: 50, max: 90 });
  });

  it('collapses for a single value', () => {
    expect(extent([42])).toEqual({ min: 42, max: 42 });
  });
});

describe('paddedExtent', () => {
  it('falls back to the full scale for no data', () => {
    expect(paddedExtent([])).toEqual({ min: 0, max: 100 });
  });

  it('widens a single point so it is drawable', () => {
    const range = paddedExtent([88]);
    expect(range.max).toBeGreaterThan(range.min);
    expect(range.min).toBeLessThan(88);
    expect(range.max).toBeGreaterThan(88);
  });

  it('widens a run of identical scores', () => {
    const range = paddedExtent([90, 90, 90]);
    expect(range.max - range.min).toBeGreaterThan(0);
  });

  it('leaves a wide extent alone', () => {
    expect(paddedExtent([40, 95])).toEqual({ min: 40, max: 95 });
  });

  it('never pads past the given floor and ceiling', () => {
    expect(paddedExtent([100]).max).toBeLessThanOrEqual(100);
    expect(paddedExtent([0]).min).toBeGreaterThanOrEqual(0);
  });
});

describe('trendOf', () => {
  it('claims nothing from too few samples', () => {
    for (let count = 0; count < MIN_TREND_SAMPLES; count += 1) {
      const result = trendOf(Array.from({ length: count }, (_, i) => i * 20));
      expect(result.confident).toBe(false);
      expect(result.trend).toBe('flat');
      expect(result.change).toBe(0);
    }
  });

  it('detects improvement', () => {
    const result = trendOf([60, 65, 85, 90]);
    expect(result.trend).toBe('up');
    expect(result.confident).toBe(true);
    expect(result.change).toBeGreaterThan(0);
  });

  it('detects decline', () => {
    const result = trendOf([90, 88, 70, 65]);
    expect(result.trend).toBe('down');
    expect(result.change).toBeLessThan(0);
  });

  it('treats ordinary variance as flat', () => {
    // Composite moves a point or two on identical playing.
    const result = trendOf([88, 89, 88.5, 89.2]);
    expect(result.trend).toBe('flat');
    expect(result.confident).toBe(true);
    expect(Math.abs(result.change)).toBeLessThan(TREND_DEAD_ZONE);
  });

  it('is flat for a perfectly steady series', () => {
    expect(trendOf([90, 90, 90, 90, 90]).trend).toBe('flat');
  });

  it('ignores the middle of an odd-length series', () => {
    // Halves are taken from each end, so a spike in the middle cannot swing it.
    expect(trendOf([60, 60, 100, 90, 90]).trend).toBe('up');
  });
});

describe('downsample', () => {
  it('passes a short series through untouched', () => {
    expect(downsample([1, 2, 3], 10)).toEqual([1, 2, 3]);
  });

  it('returns a copy rather than the original array', () => {
    const input = [1, 2, 3];
    expect(downsample(input, 10)).not.toBe(input);
  });

  it('reduces a long series to the limit', () => {
    const long = Array.from({ length: 600 }, (_, i) => i);
    expect(downsample(long, 40)).toHaveLength(40);
  });

  it('preserves the overall shape', () => {
    const rising = Array.from({ length: 100 }, (_, i) => i);
    const reduced = downsample(rising, 10);

    expect(reduced[0]).toBeLessThan(reduced.at(-1) ?? 0);
    for (let i = 1; i < reduced.length; i += 1) {
      expect(reduced[i] ?? 0).toBeGreaterThan(reduced[i - 1] ?? 0);
    }
  });

  it('averages rather than sampling', () => {
    expect(downsample([0, 10, 0, 10], 2)).toEqual([5, 5]);
  });

  it('handles an empty series', () => {
    expect(downsample([], 10)).toEqual([]);
  });

  it('treats a non-positive limit as one', () => {
    expect(downsample([1, 2, 3, 4], 0)).toHaveLength(1);
  });
});

describe('normalise', () => {
  it('maps the bounds to 0 and 1', () => {
    expect(normalise(0, { min: 0, max: 100 })).toBe(0);
    expect(normalise(100, { min: 0, max: 100 })).toBe(1);
    expect(normalise(50, { min: 0, max: 100 })).toBe(0.5);
  });

  it('clamps outside the extent', () => {
    expect(normalise(-20, { min: 0, max: 100 })).toBe(0);
    expect(normalise(200, { min: 0, max: 100 })).toBe(1);
  });

  it('centres a zero-width extent instead of dividing by zero', () => {
    expect(normalise(90, { min: 90, max: 90 })).toBe(0.5);
    expect(Number.isFinite(normalise(90, { min: 90, max: 90 }))).toBe(true);
  });
});
