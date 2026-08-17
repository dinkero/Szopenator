/**
 * Per-key progress across the 12 keys.
 *
 * A row per key: name, mastery tier, a score bar, and a sparkline of that key's
 * attempts over time. Keys the player has never touched are shown as empty rows
 * rather than hidden — the key-variety goal is only visible if the gaps are
 * visible too, and an empty row is an invitation to fill it.
 *
 * Key names come from `core/stats/keyProgress`, which derives them from a
 * `KeyContext`. That is what makes this read `Bb` and `F#` rather than `A#` and
 * `Gb`, and why the Polish `H` cannot appear. There is no notation on any axis:
 * the labels are letter names and plain numbers.
 */

import { horizontalBar, type KeyProgress, type Trend } from '../../core/stats';
import { Sparkline } from './Sparkline';

export interface KeyProgressChartProps {
  readonly keys: readonly KeyProgress[];
  readonly onSelectKey?: (tonic: number) => void;
}

const SCORE_RANGE = { min: 0, max: 100 };
const SPARK_BOX = { width: 100, height: 24, padding: 2 };

const TREND_GLYPH: Readonly<Record<Trend, string>> = {
  up: '▲',
  flat: '–',
  down: '▼',
};

export function KeyProgressChart({
  keys,
  onSelectKey,
}: KeyProgressChartProps): React.JSX.Element {
  return (
    <div className="key-progress">
      <div className="key-progress-head dim">
        <span>Key</span>
        <span>Mean score</span>
        <span>Over time</span>
        <span className="key-progress-numeric">Best</span>
        <span className="key-progress-numeric">Top bpm</span>
      </div>

      {keys.map((key) => (
        <KeyRow key={key.tonic} progress={key} onSelect={onSelectKey} />
      ))}
    </div>
  );
}

interface KeyRowProps {
  readonly progress: KeyProgress;
  /** Explicitly `| undefined`: `exactOptionalPropertyTypes` is on. */
  readonly onSelect: ((tonic: number) => void) | undefined;
}

function KeyRow({ progress, onSelect }: KeyRowProps): React.JSX.Element {
  const untouched = progress.attempts === 0 && progress.tier === 'none';
  const mean = progress.meanComposite;
  const barWidth = mean === null ? 0 : horizontalBar(mean, SCORE_RANGE, 100);

  const classes = ['key-progress-row', untouched ? 'key-untouched' : '']
    .filter(Boolean)
    .join(' ');

  const content = (
    <>
      <span className="key-progress-name">
        <span className="mono">{progress.keyName}</span>
        <span className={`tier-dot tier-${progress.tier}`} aria-hidden="true" />
      </span>

      <span className="key-progress-bar">
        <span className="key-bar-track">
          <span className="key-bar-fill" style={{ width: `${barWidth}%` }} />
        </span>
        <span className="key-bar-value mono dim">{mean === null ? '—' : mean.toFixed(0)}</span>
      </span>

      <span className="key-progress-spark">
        {progress.attempts === 0 ? (
          <span className="dim key-progress-hint">
            {progress.tier === 'none' ? 'New ground' : 'Played before this log'}
          </span>
        ) : (
          <Sparkline
            values={progress.series}
            smoothed={progress.smoothed}
            box={SPARK_BOX}
            ariaLabel={`${progress.keyName} major, ${progress.attempts} attempts`}
          />
        )}
      </span>

      <span className="key-progress-numeric mono">
        {progress.bestComposite === null ? '—' : progress.bestComposite.toFixed(0)}
      </span>

      <span className="key-progress-numeric mono">
        {progress.bestBpm ?? '—'}
        {progress.trendConfident && (
          <span className={`trend trend-${progress.trend}`} title={trendTitle(progress)}>
            {TREND_GLYPH[progress.trend]}
          </span>
        )}
      </span>
    </>
  );

  if (onSelect === undefined) {
    return <div className={classes}>{content}</div>;
  }

  return (
    <button
      type="button"
      className={`${classes} key-progress-clickable`}
      onClick={() => {
        onSelect(progress.tonic);
      }}
    >
      {content}
    </button>
  );
}

/**
 * Trend tooltip.
 *
 * A decline is described as movement off a best, never as a failure, and the
 * wording points at a next action. Nothing here claims to know anything about
 * fingering — MIDI cannot see which finger played a key.
 */
function trendTitle(progress: KeyProgress): string {
  const change = Math.abs(progress.trendChange).toFixed(1);

  switch (progress.trend) {
    case 'up':
      return `${progress.keyName} major is up ${change} points on your earlier runs. Try the next tempo rung.`;
    case 'down':
      return `${progress.keyName} major is ${change} points off your earlier runs. Back up a rung and let the touch even out.`;
    case 'flat':
      return `${progress.keyName} major is holding steady. Push the tempo when it feels easy.`;
  }
}
