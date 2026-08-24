/**
 * Workshop: free practice, no stakes.
 *
 * A *practice surface*, deliberately not a scored drill. Nothing here writes a
 * mastery star, a personal best or a streak day — the scope fence in the round
 * plan is load-bearing rather than cautious. `cellId` is a strict three-part
 * `drillId:tonic:hand` and `core/stats/keyProgress.parseCellCoordinates` returns
 * `null` on anything else, so registering a Workshop drill id would lose data
 * silently in the stats layer; and writing cells would corrupt the rolling mean
 * the SRS scheduler ranks on. The player gets a room to loop in, and the
 * progression system is not told about it.
 *
 * This is the Wave 0 stub: routing, heading and a way back, so no feature agent
 * has to edit `App.tsx` or `Home.tsx` later. The room catalogue, the loop state
 * machine and the session wrapper land on top of this file.
 */

export interface WorkshopProps {
  readonly onBack: () => void;
}

export function Workshop({ onBack }: WorkshopProps): React.JSX.Element {
  return (
    <div className="screen workshop-screen">
      <header className="settings-header">
        <button type="button" className="ghost-button" onClick={onBack}>
          ← Back
        </button>
        <h1>Workshop</h1>
      </header>

      <p className="dim">
        A room to loop in. Pick a shape, play it as many times as you like, nudge the tempo when it
        starts to feel easy. Nothing here touches your streak or your stars — this is practice, and
        it is meant to be repeated.
      </p>
    </div>
  );
}
