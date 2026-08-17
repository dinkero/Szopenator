/**
 * Ghost replay controls for the drill HUD.
 *
 * Two switches and an honest sentence. When there is no ghost — which is the
 * normal state until the player sets a best — the panel says why in one line
 * rather than showing dead buttons.
 *
 * The copy rules apply here as much as anywhere: not having a ghost is not a
 * failure, and being slower than your own past self must read as a target, never
 * as a verdict.
 */

import type { GhostReplay } from '../../game/useGhostReplay';

export interface GhostControlsProps {
  readonly ghost: GhostReplay;
  /** Tempo of the drill about to be played, for the mismatch note. */
  readonly drillBpm: number;
  /** True while an attempt is running, when playback would fight the metronome. */
  readonly disabled: boolean;
}

export function GhostControls({ ghost, drillBpm, disabled }: GhostControlsProps): React.JSX.Element {
  return (
    <section className="ghost-panel panel">
      <h3>Your ghost</h3>

      {ghost.loading ? (
        <p className="dim ghost-note-line">Looking for your best run…</p>
      ) : ghost.attempt === null ? (
        <p className="dim ghost-note-line">{ghost.unavailable}</p>
      ) : (
        <>
          <label className="ghost-toggle">
            <input
              type="checkbox"
              checked={ghost.visible}
              onChange={(event) => {
                ghost.setVisible(event.target.checked);
              }}
            />
            Show in the lane
          </label>

          <button
            type="button"
            className="ghost-play"
            disabled={disabled}
            onClick={() => {
              if (ghost.playing) ghost.stop();
              else void ghost.play();
            }}
          >
            {ghost.playing ? 'Stop' : 'Hear it'}
          </button>

          {/* The ghost is never stretched to today's tempo — that would invent
              timings the player never played — so a mismatch is stated instead
              of hidden. */}
          {ghost.recordedBpm !== null && Math.round(ghost.recordedBpm) !== drillBpm && (
            <p className="dim ghost-note-line">
              Recorded at {Math.round(ghost.recordedBpm)} bpm, so it will not line up with today&apos;s{' '}
              {drillBpm}. Played back at its own speed.
            </p>
          )}

          <p className="dim ghost-note-line">
            {/* MIDI cannot report which finger pressed a key, so a replay cannot
                either. Said plainly, because the lane shows finger numbers on
                the notes right next to it. */}
            Your past run, in outline. It shows pitch, timing and touch — never fingering.
          </p>
        </>
      )}
    </section>
  );
}
