/**
 * Practice calendar heatmap.
 *
 * A column per week, a row per weekday, exactly as `core/stats/heatmap` lays it
 * out — the component does no date arithmetic of its own, which is why the
 * first-of-the-month alignment is a unit-tested property rather than something
 * to eyeball on the 1st.
 *
 * Rendered as one SVG rather than several hundred divs: a year of squares is
 * 371 nodes, and a single SVG keeps layout cost off the main thread on a screen
 * that shares the app with a 60 fps drill.
 */

import { weekdayInitials, type Heatmap, type HeatmapCell } from '../../core/stats';

export interface CalendarHeatmapProps {
  readonly heatmap: Heatmap;
  /** Cell size in SVG units. Squares scale with the panel via the viewBox. */
  readonly cellSize?: number;
  readonly onSelectDay?: (day: string) => void;
}

const GAP = 2;
const LABEL_WIDTH = 16;
const MONTH_LABEL_HEIGHT = 12;

export function CalendarHeatmap({
  heatmap,
  cellSize = 11,
  onSelectDay,
}: CalendarHeatmapProps): React.JSX.Element {
  const step = cellSize + GAP;
  const width = LABEL_WIDTH + heatmap.weeks.length * step;
  const height = MONTH_LABEL_HEIGHT + 7 * step;
  const initials = weekdayInitials(heatmap.weekStartsOn);

  if (heatmap.weeks.length === 0) {
    return (
      <p className="dim heatmap-empty">
        The calendar is ready as soon as there is a day to put on it.
      </p>
    );
  }

  return (
    <div className="heatmap">
      <svg
        className="heatmap-svg"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`Practice calendar, ${heatmap.practisedDayCount} days practised`}
      >
        {heatmap.monthLabels.map((label) => (
          <text
            key={label.monthKey}
            className="heatmap-month"
            x={LABEL_WIDTH + label.weekIndex * step}
            y={MONTH_LABEL_HEIGHT - 3}
          >
            {label.label}
          </text>
        ))}

        {/* Only alternate rows are labelled: seven initials at this size is noise. */}
        {initials.map((initial, row) =>
          row % 2 === 0 ? (
            <text
              key={`${initial}-${row}`}
              className="heatmap-weekday"
              x={0}
              y={MONTH_LABEL_HEIGHT + row * step + cellSize * 0.8}
            >
              {initial}
            </text>
          ) : null
        )}

        {heatmap.weeks.map((week, weekIndex) =>
          week.days.map((cell, row) => (
            <HeatCell
              key={cell.day}
              cell={cell}
              x={LABEL_WIDTH + weekIndex * step}
              y={MONTH_LABEL_HEIGHT + row * step}
              size={cellSize}
              onSelect={onSelectDay}
            />
          ))
        )}
      </svg>

      <Legend />
    </div>
  );
}

interface HeatCellProps {
  readonly cell: HeatmapCell;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  /** Explicitly `| undefined`: `exactOptionalPropertyTypes` is on. */
  readonly onSelect: ((day: string) => void) | undefined;
}

function HeatCell({ cell, x, y, size, onSelect }: HeatCellProps): React.JSX.Element | null {
  // Padding and future days are drawn as nothing at all rather than as
  // zero-practice squares, which would read as days the player missed.
  if (!cell.inRange) return null;

  const classes = [
    'heatmap-cell',
    `heat-${cell.level}`,
    cell.isToday ? 'heatmap-today' : '',
    onSelect !== undefined ? 'heatmap-cell-interactive' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <rect
      className={classes}
      x={x}
      y={y}
      width={size}
      height={size}
      rx={2}
      onClick={
        onSelect === undefined
          ? undefined
          : () => {
              onSelect(cell.day);
            }
      }
    >
      <title>{describeCell(cell)}</title>
    </rect>
  );
}

/** Tooltip text. Letter names and plain counts only — no notation anywhere. */
function describeCell(cell: HeatmapCell): string {
  if (cell.attempts === 0) return `${cell.day} — no practice logged`;
  if (cell.attempts === 1) return `${cell.day} — 1 attempt`;
  return `${cell.day} — ${cell.attempts} attempts`;
}

function Legend(): React.JSX.Element {
  return (
    <div className="heatmap-legend dim">
      <span>quieter</span>
      {[0, 1, 2, 3, 4].map((level) => (
        <span key={level} className={`heatmap-swatch heat-${level}`} />
      ))}
      <span>busier</span>
    </div>
  );
}
