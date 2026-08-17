/**
 * A small SVG line chart.
 *
 * Hand-rolled deliberately: a charting library would add hundreds of kilobytes
 * to a renderer bundle that already warns, to draw a path this file draws in
 * twenty lines. All the geometry comes from `core/stats/chart`, so the awkward
 * cases — one point, a flat series, no data — are covered by unit tests rather
 * than discovered on screen.
 */

import { buildLineChart, type ChartBox } from '../../core/stats';

export interface SparklineProps {
  readonly values: readonly number[];
  /** Optional smoothed series, drawn over the raw line. */
  readonly smoothed?: readonly number[];
  readonly box?: ChartBox;
  /** Fill the area under the line. */
  readonly filled?: boolean;
  readonly ariaLabel?: string;
  readonly className?: string;
  /** Shown in place of the chart when there is nothing to draw. */
  readonly emptyMessage?: string;
}

export function Sparkline({
  values,
  smoothed,
  box,
  filled = true,
  ariaLabel,
  className,
  emptyMessage = 'No attempts logged here yet.',
}: SparklineProps): React.JSX.Element {
  const chart = buildLineChart(values, box === undefined ? {} : { box });

  if (chart.empty) {
    return <p className="dim sparkline-empty">{emptyMessage}</p>;
  }

  // The smoothed line shares the raw line's scale, or the two would disagree
  // about where the same score sits.
  const smoothChart =
    smoothed === undefined || smoothed.length === 0
      ? null
      : buildLineChart(smoothed, { range: chart.range, box: chart.box });

  return (
    <svg
      className={['sparkline', className].filter(Boolean).join(' ')}
      viewBox={`0 0 ${chart.box.width} ${chart.box.height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={ariaLabel ?? `${values.length} attempts`}
    >
      {filled && <path className="sparkline-area" d={chart.areaPath} />}
      <path className="sparkline-line" d={chart.path} />
      {smoothChart !== null && <path className="sparkline-trend" d={smoothChart.path} />}
      {/* A single attempt gets a dot as well as its dash, so it reads as a data
          point rather than as a stray tick. */}
      {chart.points.length === 1 && chart.points[0] !== undefined && (
        <circle className="sparkline-dot" cx={chart.points[0].x} cy={chart.points[0].y} r={1.6} />
      )}
    </svg>
  );
}
