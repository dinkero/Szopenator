/**
 * Battle: a seeded boss with phases, and no lose condition.
 *
 * The design call that shapes this whole screen: **the player has no HP.** The
 * boss has HP and the phase has a clock, so a fight ends when the clock runs
 * out, and unspent boss HP is reported as a progress fact — "held at 38%" — not
 * as a verdict. Damage dealt banks as XP either way, so the player always leaves
 * with something earned, and Battle never touches the streak, a mastery star or
 * a personal best. With nothing at stake, loss aversion has nothing to grip and
 * shame has nothing to attach to.
 *
 * The end screen is therefore a diagnosis card rather than a fail screen: it
 * names the phase that held and what specifically resisted, and its primary
 * action is a Workshop room preloaded with exactly that chord. A battle that
 * ends early *is* the spaced-repetition mechanism firing visibly.
 *
 * Copy fence, enforced by test: nothing on this screen may say fail, failed,
 * lose, lost, defeat, game over or you died. The permitted vocabulary is *held*,
 * *survived*, *still standing*, *unfinished*.
 *
 * This is the Wave 0 stub: routing, heading and a way back, so no feature agent
 * has to edit `App.tsx` or `Home.tsx` later.
 */

export interface BattleProps {
  readonly onBack: () => void;
}

export function Battle({ onBack }: BattleProps): React.JSX.Element {
  return (
    <div className="screen battle-screen">
      <header className="settings-header">
        <button type="button" className="ghost-button" onClick={onBack}>
          ← Back
        </button>
        <h1>Battle</h1>
      </header>

      <p className="dim">
        A boss with phases, and a clock. Each phase names the chord it is vulnerable to — play it
        clean and it takes damage, and stacking clean hits escalates the mix. Every point of damage
        banks as XP whether or not the boss is still standing at the end.
      </p>
    </div>
  );
}
