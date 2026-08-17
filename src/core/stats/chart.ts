/**
 * Chart geometry for hand-rolled SVG.
 *
 * No charting library: the renderer bundle already warns at ~1.7 MB, and a line
 * and a bar are a handful of coordinates. Keeping the geometry here rather than
 * in the components means the awkward parts — a single data point, a flat
 * series, an empty series — are unit tested rather than eyeballed.
 *
 * Everything works in a normalised viewBox space supplied by the caller, so the
 * components stay free of layout arithmetic and the SVG scales with its panel.
 */

import { normalise, paddedExtent, type Extent } from './series';

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface ChartBox {
  readonly width: number;
  readonly height: number;
  /** Inner padding, so a stroke at the extremes is not clipped by the viewBox. */
  readonly padding: number;
}

export const DEFAULT_CHART_BOX: ChartBox = { width: 100, height: 32, padding: 2 };

/**
 * Maps a series to points inside the box.
 *
 * A single point is placed in the horizontal centre rather than at x=0, where it
 * would look like a truncated chart. `y` is inverted because SVG's origin is top
 * left while a score of 100 belongs at the top.
 */
export function seriesPoints(
  values: readonly number[],
  range: Extent,
  box: ChartBox = DEFAULT_CHART_BOX
): Point[] {
  if (values.length === 0) return [];

  const left = box.padding;
  const right = box.width - box.padding;
  const top = box.padding;
  const bottom = box.height - box.padding;
  const span = right - left;

  return values.map((value, index) => {
    const t = values.length === 1 ? 0.5 : index / (values.length - 1);
    return {
      x: left + t * span,
      y: bottom - normalise(value, range) * (bottom - top),
    };
  });
}

/** Rounds to two decimals so path strings stay short and stable across renders. */
function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** SVG `points` attribute for a polyline. Empty string for no data. */
export function polylinePoints(points: readonly Point[]): string {
  return points.map((point) => `${round(point.x)},${round(point.y)}`).join(' ');
}

/**
 * SVG path for a line chart.
 *
 * A single point is emitted as a short horizontal dash rather than a zero-length
 * path, which most renderers draw as nothing at all — the player's one attempt
 * must be visible.
 */
export function linePath(points: readonly Point[]): string {
  const first = points[0];
  if (first === undefined) return '';

  if (points.length === 1) {
    return `M ${round(first.x - 1)} ${round(first.y)} L ${round(first.x + 1)} ${round(first.y)}`;
  }

  const rest = points.slice(1).map((point) => `L ${round(point.x)} ${round(point.y)}`);
  return `M ${round(first.x)} ${round(first.y)} ${rest.join(' ')}`;
}

/** Path for a filled area under a line, closed along the baseline. */
export function areaPath(points: readonly Point[], box: ChartBox = DEFAULT_CHART_BOX): string {
  const first = points[0];
  const last = points.at(-1);
  if (first === undefined || last === undefined) return '';

  const baseline = box.height - box.padding;
  const line = linePath(points);
  if (line === '') return '';

  return `${line} L ${round(last.x)} ${round(baseline)} L ${round(first.x)} ${round(baseline)} Z`;
}

export interface LineChart {
  readonly points: readonly Point[];
  readonly path: string;
  readonly areaPath: string;
  readonly range: Extent;
  readonly box: ChartBox;
  /** True when there is nothing to draw, so the component can show a prompt. */
  readonly empty: boolean;
}

export interface LineChartOptions {
  readonly box?: ChartBox;
  /** Fixed scale. Omit to pad the series' own extent. */
  readonly range?: Extent;
  readonly floor?: number;
  readonly ceiling?: number;
}

/** Builds everything a line chart component needs from a series. */
export function buildLineChart(
  values: readonly number[],
  options: LineChartOptions = {}
): LineChart {
  const box = options.box ?? DEFAULT_CHART_BOX;
  const range =
    options.range ?? paddedExtent(values, 5, options.floor ?? 0, options.ceiling ?? 100);
  const points = seriesPoints(values, range, box);

  return {
    points,
    path: linePath(points),
    areaPath: areaPath(points, box),
    range,
    box,
    empty: points.length === 0,
  };
}

export interface BarGeometry {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly value: number;
}

/**
 * Lays out a horizontal bar within a fixed width.
 *
 * Any non-zero value gets at least a sliver of width. A bar that rounds to zero
 * pixels reads as "no data", which is a different and misleading statement from
 * "a low score".
 */
export function horizontalBar(
  value: number,
  range: Extent,
  width: number,
  minVisible = 1
): number {
  if (value <= range.min) return value > 0 ? Math.min(minVisible, width) : 0;
  const fraction = normalise(value, range);
  return Math.max(fraction * width, value > 0 ? Math.min(minVisible, width) : 0);
}

/** Evenly spaced vertical bars across the box, for a per-key bar chart. */
export function barGeometry(
  values: readonly number[],
  range: Extent,
  box: ChartBox = DEFAULT_CHART_BOX,
  gapRatio = 0.25
): BarGeometry[] {
  if (values.length === 0) return [];

  const left = box.padding;
  const usable = box.width - box.padding * 2;
  const slot = usable / values.length;
  const width = Math.max(0.5, slot * (1 - gapRatio));
  const top = box.padding;
  const bottom = box.height - box.padding;

  return values.map((value, index) => {
    const height = normalise(value, range) * (bottom - top);
    return {
      x: left + index * slot + (slot - width) / 2,
      y: bottom - height,
      width,
      height,
      value,
    };
  });
}

/**
 * Tick values for an axis, always including both bounds.
 *
 * Axis labels are plain numbers — composite score and bpm. There is no musical
 * notation on any axis, per the no-staff-notation rule.
 */
export function axisTicks(range: Extent, count = 3): number[] {
  const steps = Math.max(2, Math.floor(count));
  if (range.max <= range.min) return [range.min];

  const ticks: number[] = [];
  for (let i = 0; i < steps; i += 1) {
    ticks.push(range.min + ((range.max - range.min) * i) / (steps - 1));
  }
  return ticks;
}
