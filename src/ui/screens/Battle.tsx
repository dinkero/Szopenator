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

  const chordNotes = useMemo(
    () => session.demandedChord?.notes ?? [],
    [session.demandedChord]
  );

  const isRunning = session.stage === 'fighting';
  const { diagnosis } = session;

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
        <aside className="battle-hud">
          <ComboCounter combo={session.combo} maxCombo={session.combo} />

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
                  <h2>{boss.name}</h2>
                  <p className="dim">
                    Each phase names a chord it is vulnerable to. Land it clean and it takes damage;
                    stack clean hits and every hit lands harder. When a phase runs out of clock the
                    fight moves on, and whatever damage you dealt is yours to keep.
                  </p>

                  <ul className="boss-roster">
                    {BOSSES.map((option) => (
                      <li key={option.id}>
                        <button
                          type="button"
                          className={option.id === entry.id ? 'roster-choice chosen' : 'roster-choice'}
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
