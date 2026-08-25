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
 * *survived*, *still standing*, *unfinished*. Every generated line comes from
 * `core/battle/diagnosis`, which is fenced by its own tests, so there is one
 * place for that vocabulary rather than a screen's worth of hand-written strings.
 *
 * ## Layout
 *
 * Arcade rules, in the order the plan sets them. The boss bar is fixed furniture
 * across the top with one huge tabular number in it. The lane is the focal
 * point, cropped to the chords in play so the blocks stay wide. The chord being
 * demanded is named *over* the lane in the display face, because a chord symbol
 * is the game's typography here in the way a combo counter is on the drill
 * screen. The keyboard diagram sits directly beneath the lane and shares its
 * range, so the mapping is instant.
 *
 * The lane is `NoteLane` — canvas, driven by rAF, reading the attempt clock
 * directly. No per-frame value is lifted into React state.
 */

import { useEffect, useMemo, useState } from 'react';

import { AnimatePresence, motion } from 'framer-motion';
import { clampToPiano } from '../../core/theory/pitch';
import { keyLabel } from '../../core/theory/scale';
import { useBattleSession } from '../../game/useBattleSession';
import { getServices } from '../../game/services';
import { BOSSES, bossFor, defaultBossEntry, type BossEntry } from '../../data/bosses';
import { Keyboard } from '../components/Keyboard';
import { NoteLane } from '../components/NoteLane';
import { BossAvatar } from '../components/BossAvatar';
import { BossHealth } from '../components/BossHealth';
import { ComboCounter, CountOff } from '../components/Hud';
import { MidiControls } from '../components/MidiPanel';
import '../theme/battle.css';

export interface BattleProps {
  readonly onBack: () => void;
}

export function Battle({ onBack }: BattleProps): React.JSX.Element {
  const [entry, setEntry] = useState<BossEntry>(() => defaultBossEntry());

  // Derived, not stored: a boss is a pure function of its roster entry, so the
  // same entry always yields the same fight. That is what makes a boss a place
  // the player can return to rather than a fresh roll each time.
  const boss = useMemo(() => bossFor(entry), [entry]);

  const session = useBattleSession(boss);
  const services = getServices();

  // The computer keyboard is the primary input on the development Mac, so it is
  // attached for the whole screen rather than only while a phase is running.
  useEffect(() => {
    services.keyboard.attach();
    return () => {
      services.keyboard.detach();
    };
  }, [services]);

  // Crop the lane and diagram to the chords in play, so blocks stay wide enough
  // to read. Every phase of a fight sits in one register, so this is stable.
  const range = useMemo(() => {
    const notes = boss.phases.flatMap((phase) => phase.chords.flatMap((chord) => chord.notes));
    const low = notes.length > 0 ? Math.min(...notes) : 55;
    const high = notes.length > 0 ? Math.max(...notes) : 79;
    return { from: clampToPiano(low - 4), to: clampToPiano(high + 4) };
  }, [boss]);

  const chordNotes = useMemo(() => session.demandedChord?.notes ?? [], [session.demandedChord]);

  const isRunning = session.stage === 'fighting';
  const { diagnosis } = session;

  /*
   * Strike signal for the boss avatar.
   *
   * Purely derived — no state, no ref written during render, no effect. The
   * avatar is handed an *identity* for the current strike and works out for
   * itself whether it has already reacted to it, which is the only formulation
   * that satisfies all three constraints at once: React may discard a render, so
   * a ref written there would flinch for a hit that never committed; a
   * `setState` in an effect is a cascading render on the frame a chord lands,
   * which is the worst possible frame to spend; and passing the `ResolvedStrike`
   * itself would couple a decoration to `core/battle`.
   *
   * A silent strike is the player playing nothing, and yields no id: the boss
   * should be conspicuously unmoved by silence rather than flinching at it.
   */
  const { lastStrike } = session;
  const strikeId =
    lastStrike === null || lastStrike.silent
      ? null
      : `${session.progress.activePhaseIndex}:${lastStrike.index}`;

  // Normalised against the phase's own HP rather than an absolute, so a heavy
  // hit reads as heavy on a short phase too.
  const strikePower =
    lastStrike === null
      ? 0
      : Math.min(1, lastStrike.damage.amount / Math.max(1, (session.phase?.hp ?? 400) / 3));

  return (
    <div className="screen battle-screen">
      <header className="battle-header">
        <div className="battle-header-left">
          <button type="button" className="ghost-button" onClick={onBack}>
            ← Back
          </button>
          <h1>Battle</h1>
          <p className="battle-key dim">
            {keyLabel(boss.key)} · {boss.bpm} bpm · {boss.phases.length} phases
          </p>
        </div>

        <div className="battle-header-right">
          {/* Says plainly, before a note is played, that nothing is at stake.
              A boss with a health bar reads as a duel by default, and the
              player deserves to know the terms up front rather than after. */}
          <span className="card-tag">Damage banks as XP · no star at stake</span>
          <MidiControls />
          {isRunning && (
            <button type="button" onClick={session.leave}>
              Stop
            </button>
          )}
        </div>
      </header>

      <BossHealth
        name={boss.name}
        heldPercent={session.heldPercent}
        phases={boss.phases}
        phaseProgress={session.progress.phases}
        activePhaseIndex={session.progress.activePhaseIndex}
      />

      <div className="battle-stage">
        {/*
          The boss, and the thing being asked of the player, in the same column.
          Previously the screen had no boss at all and the demanded chord sat in
          a low-contrast side panel while instructional prose held the centre —
          which is backwards: the demand is the only thing on screen the player
          must read *while* playing.
        */}
        <aside className="battle-hud">
          <div className="boss-portrait">
            <BossAvatar
              seed={boss.name}
              heldPercent={session.heldPercent}
              phaseIndex={session.progress.activePhaseIndex}
              phaseCount={boss.phases.length}
              combo={session.combo}
              strikeId={strikeId}
              strikePower={strikePower}
              strikeClean={lastStrike?.damage.clean ?? true}
              active={isRunning}
            />
          </div>

          <div className="battle-demand">
            <h3>This phase wants</h3>
            {session.demandedChord === null ? (
              <p className="dim">Nothing right now.</p>
            ) : (
              <>
                {/* Chord symbol and Roman numeral. Letter names only — never
                    staff notation, at any size, for any reason. */}
                <p className="demand-symbol">{session.demandedChord.symbol}</p>
                {session.demandedChord.numeral !== null && (
                  <p className="demand-numeral dim">{session.demandedChord.numeral}</p>
                )}
              </>
            )}
            {session.phase !== null && <p className="demand-note dim">{session.phase.demand}</p>}
          </div>

          <ComboCounter combo={session.combo} maxCombo={session.combo} />

          {/* No finger numbers anywhere on this screen. The fingering tables
              cover major scales, not chord voicings, and inventing numbers for
              a chord would be exactly the overclaim hard rule 4 forbids. */}
          <p className="battle-fingering dim">
            No finger numbers on chords — there is no single prescribed voicing, so use the shape
            that lets you land every tone together.
          </p>
        </aside>

        <div className="lane-column">
          <div className="lane-frame">
            <NoteLane
              timeline={session.timeline}
              elapsedMs={session.elapsedMs}
              resolved={EMPTY_RESOLVED}
              fromNote={range.from}
              toNote={range.to}
              active={isRunning}
            />

            <AnimatePresence>
              {session.drillPhase === 'countOff' && session.stage === 'fighting' && (
                <CountOff
                  beat={session.countOffBeat}
                  totalBeats={session.timeline.spec.countOffBeats}
                />
              )}
            </AnimatePresence>

            {session.stage === 'ready' && (
              <div className="lane-overlay">
                <motion.div
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="start-prompt battle-prompt"
                >
                  {/*
                    Deliberately not the boss's name again.
                    It is already the heading of the health bar directly above
                    this overlay and the label of the selected roster button
                    below it — three times on one screen, which reads as three
                    different things rather than as emphasis. The overlay's job
                    is to say what this screen is *for*, and the roster says
                    which fight is currently chosen.
                  */}
                  <h2>Choose your opponent</h2>
                  {/* Three short clauses rather than a paragraph. The rules had
                      been a five-line block holding the centre of the screen,
                      which is a manual, not a game — and it was competing with
                      the one thing that matters here, which is picking a fight
                      and starting it. */}
                  <ul className="battle-rules">
                    <li>Each phase names a chord it is open to.</li>
                    <li>Clean hits stack — every one lands harder.</li>
                    <li>Damage you deal is yours to keep.</li>
                  </ul>

                  <ul className="boss-roster">
                    {BOSSES.map((option) => (
                      <li key={option.id}>
                        <button
                          type="button"
                          className={
                            option.id === entry.id ? 'roster-choice chosen' : 'roster-choice'
                          }
                          onClick={() => {
                            setEntry(option);
                          }}
                        >
                          <span className="roster-name">{bossFor(option).name}</span>
                          <span className="roster-summary dim">{option.summary}</span>
                        </button>
                      </li>
                    ))}
                  </ul>

                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      void session.start();
                    }}
                  >
                    Begin
                  </button>
                </motion.div>
              </div>
            )}

            {session.stage === 'phaseBreak' && (
              <div className="lane-overlay">
                <motion.div
                  initial={{ opacity: 0, scale: 0.96 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className="start-prompt phase-break"
                >
                  <h2>{session.phase?.name ?? 'Next phase'}</h2>
                  {/* The demand changes between phases, and saying so is the
                      whole point: one memorised shape cannot clear a fight. */}
                  <p className="dim">{session.phase?.demand ?? 'The demand changes.'}</p>
                </motion.div>
              </div>
            )}
          </div>

          <Keyboard
            fromNote={range.from}
            toNote={range.to}
            heldNotes={session.heldNotes}
            targetNotes={isRunning ? chordNotes : []}
            spelling={boss.key.spelling}
            showLabels
            height={104}
            onPress={(note) => {
              services.keyboard.pressNote(note);
            }}
            onRelease={(note) => {
              services.keyboard.releaseNoteFromMouse(note);
            }}
          />
        </div>
      </div>

      <AnimatePresence>
        {session.stage === 'diagnosis' && diagnosis !== null && (
          <div className="results-backdrop">
            <motion.section
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              className="diagnosis-card"
              aria-label="Battle result"
            >
              {/* Headline and detail both come from `core/battle/diagnosis`,
                  which is copy-fenced by its own tests. Nothing is composed
                  here, so there is exactly one place the wrong word could be
                  written and exactly one place it is tested. */}
              <h2 className="diagnosis-headline">{diagnosis.headline}</h2>

              <p className="diagnosis-figure">
                <span className="diagnosis-value">{diagnosis.heldPercent}</span>
                <span className="diagnosis-unit">%</span>
                <span className="diagnosis-caption">still standing</span>
              </p>

              <p className="diagnosis-detail">{diagnosis.detail}</p>

              <dl className="diagnosis-stats">
                <div>
                  <dt>Damage dealt</dt>
                  <dd>{diagnosis.damageDealt}</dd>
                </div>
                <div>
                  <dt>XP banked</dt>
                  <dd>{session.xpEarned}</dd>
                </div>
              </dl>

              {diagnosis.practiceLabel !== null && (
                <div className="diagnosis-practice">
                  {/*
                    The primary action is a drill, not a retry.
                    A lost battle *is* the spaced-repetition mechanism firing:
                    it hands the player the exact chord that resisted. Retrying
                    the fight is what a player does instead of fixing that, so
                    it is offered second.

                    Wave 2 routes this into a Workshop room preloaded with the
                    chord; until that cross-link lands, the button names the
                    chord and stays honest about what it will do.
                  */}
                  <p className="dim">The route back in is the chord itself, slowly.</p>
                  <button type="button" className="primary" disabled>
                    {diagnosis.practiceLabel}
                  </button>
                </div>
              )}

              <div className="button-row">
                <button
                  type="button"
                  className={diagnosis.practiceLabel === null ? 'primary' : ''}
                  onClick={() => {
                    void session.start();
                  }}
                >
                  Take it on again
                </button>
                <button type="button" onClick={onBack}>
                  Leave
                </button>
              </div>
            </motion.section>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

/**
 * The lane's resolved map, which a battle deliberately leaves empty.
 *
 * `NoteLane` colours struck blocks from per-note timing grades. A battle is not
 * scored per note — it is scored per *chord*, as a strike — so feeding it a
 * per-note grade map would show the player a judgement the fight never made.
 * Hoisted to module scope so it is a stable reference and cannot restart the
 * draw loop on a re-render.
 */
const EMPTY_RESOLVED = new Map<number, never>();
