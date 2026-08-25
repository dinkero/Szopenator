/**
 * Home screen: streak, Daily Challenge, quests, XP and level.
 *
 * The streak badge shows its decay warning *explicitly*. Forgiving decay only
 * works as a motivator if the player can see the cliff before they fall off it;
 * a streak that quietly shrinks is just a number going down.
 *
 * The Daily Challenge follows the chess.com model: one focused task, the same
 * for the whole day, streak-critical, with a bonus for a clean first attempt.
 */

import { useMemo } from 'react';
import { motion } from 'framer-motion';
import { levelProgress } from '../../core/progression/xp';
import {
  daysUntilDecay,
  isDailyChallengePending,
} from '../../core/progression/streak';
import { streakMultiplier } from '../../core/progression/xp';
import { summariseMastery } from '../../core/progression/mastery';
import { dailyChallenge, selectQuests, type DrillInstance } from '../../data/drills';
import { unlockedKeys } from '../../data/skillTree';
import { todayKey, useProfileStore } from '../../game/profileStore';
import { MidiControls } from '../components/MidiPanel';

export interface HomeProps {
  readonly onStartDrill: (instance: DrillInstance, isDaily: boolean) => void;
  readonly onOpenSettings: () => void;
  readonly onOpenSkillTree: () => void;
  readonly onOpenMasteryGrid: () => void;
  readonly onOpenStats: () => void;
  readonly onOpenWorkshop: () => void;
  readonly onOpenBattle: () => void;
}

export function Home({
  onStartDrill,
  onOpenSettings,
  onOpenSkillTree,
  onOpenMasteryGrid,
  onOpenStats,
  onOpenWorkshop,
  onOpenBattle,
}: HomeProps): React.JSX.Element {
  const profile = useProfileStore((s) => s.profile);
  const decayOnLoad = useProfileStore((s) => s.decayOnLoad);
  const loadNotice = useProfileStore((s) => s.loadNotice);
  const dismissNotice = useProfileStore((s) => s.dismissNotice);

  const today = todayKey();
  const level = levelProgress(profile.totalXp);
  const cells = useMemo(() => Object.values(profile.cells), [profile.cells]);

  /*
   * Keys the tree has opened, which is what makes unlocking a key branch
   * something the player can feel.
   *
   * `dailyChallenge` and `selectQuests` both default to `STARTER_KEYS`, so
   * omitting this — as this screen previously did — left the rotation stuck on
   * C, G and F however far the tree had been opened. The plan's whole "key
   * variety, otherwise you'll find yourself trapped" mechanism runs through
   * these two calls.
   *
   * Memoised on `unlockedNodeIds` because `unlockedKeys` returns a fresh array;
   * without that the daily and the quests would be recomputed on every render.
   * The daily is seeded by day, so recomputation would not change *what* it is —
   * see below — but the quest cards would churn their React keys for nothing.
   */
  const keys = useMemo(
    () => unlockedKeys(profile.unlockedNodeIds),
    [profile.unlockedNodeIds]
  );

  /*
   * Widening the pool cannot break an already-completed daily.
   *
   * `dailyChallenge` is a pure function of the day key and the key pool, and
   * nothing persists the instance it produced: the streak stores only
   * `lastCompletedDay`, and `isDailyChallengePending` compares that day to
   * today. So if the pool widens mid-day — the only way that happens is the tree
   * opening a branch, which requires finishing a drill — today's card may name a
   * different key, but the completed/pending state and the streak are untouched.
   * That is deliberately the safe direction: the alternative, persisting today's
   * generated instance, would add a migration and a stale-state failure mode to
   * protect a cosmetic label.
   */
  const daily = useMemo(() => dailyChallenge(today, keys), [today, keys]);
  const quests = useMemo(
    () => selectQuests(cells, { today, count: 2, unlockedKeys: keys }),
    [cells, today, keys]
  );

  const dailyPending = isDailyChallengePending(profile.streak, today);
  const daysLeft = daysUntilDecay(profile.streak, today);
  const mastery = summariseMastery(cells);

  return (
    <div className="screen home">
      <header className="home-header">
        <div className="home-marque">
          <h1 className="app-title">SZOPENATOR</h1>
          {/* Set as the cabinet's marquee subtitle rather than as body copy —
              on a real machine this line is silkscreened under the logo. */}
          <p className="home-tagline">Practice, but make it a game</p>
        </div>
        <div className="home-header-right">
          <MidiControls />
          {/*
           * The mode select.
           *
           * A single joined rail rather than five separate buttons with gaps:
           * these are the machine's modes, and a cabinet presents its modes as
           * one bank of switches. Settings stays outside the rail because it is
           * not a mode — it is the service panel.
           */}
          <nav className="home-nav" aria-label="Modes">
            <button type="button" onClick={onOpenSkillTree}>
              Skill tree
            </button>
            <button type="button" onClick={onOpenMasteryGrid}>
              Mastery
            </button>
            <button type="button" onClick={onOpenWorkshop}>
              Workshop
            </button>
            <button type="button" onClick={onOpenBattle}>
              Battle
            </button>
            <button type="button" onClick={onOpenStats}>
              Stats
            </button>
          </nav>
          <button type="button" className="ghost-button" onClick={onOpenSettings}>
            Settings
          </button>
        </div>
      </header>

      {loadNotice !== null && (
        <div className="notice">
          <span>{loadNotice}</span>
          <button type="button" className="ghost-button" onClick={dismissNotice}>
            Dismiss
          </button>
        </div>
      )}

      <section className="home-top">
        <StreakBadge
          current={profile.streak.current}
          longest={profile.streak.longest}
          daysUntilDecay={daysLeft}
          decayed={decayOnLoad?.decayed ?? 0}
          previous={decayOnLoad?.previous ?? 0}
          pending={dailyPending}
        />

        <div className="level-panel panel">
          <div className="level-row">
            <div className="level-badge">{level.level}</div>
            <div className="level-info">
              <div className="level-label">Level {level.level}</div>
              <div className="dim mono">
                {level.xpIntoLevel} / {level.xpForNextLevel} XP
              </div>
            </div>
          </div>
          <div className="xp-bar">
            <motion.div
              className="xp-bar-fill"
              initial={{ width: 0 }}
              animate={{ width: `${level.fraction * 100}%` }}
              transition={{ duration: 0.8, ease: 'easeOut' }}
            />
          </div>
          <div className="level-stats dim">
            {profile.totalAttempts} attempts · {mastery.gold} gold · {mastery.silver} silver ·{' '}
            {mastery.bronze} bronze
          </div>
        </div>
      </section>

      <section className="home-cards">
        <motion.div
          className={`daily-card panel ${dailyPending ? 'card-urgent' : 'card-done'}`}
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.05 }}
        >
          <header className="card-header">
            <h2>Daily Challenge</h2>
            <span className={`card-tag ${dailyPending ? 'tag-urgent' : 'tag-done'}`}>
              {dailyPending ? 'streak on the line' : 'done today'}
            </span>
          </header>

          <div className="card-title">{daily.instance.label}</div>
          <p className="dim">
            About three minutes. Complete it to advance your streak
            {dailyPending && ` — a clean first run pays ×${daily.cleanBonus} XP.`}
          </p>

          <button
            type="button"
            className="primary"
            onClick={() => {
              onStartDrill(daily.instance, true);
            }}
          >
            {dailyPending ? 'Start the challenge' : 'Run it again'}
          </button>
        </motion.div>

        {quests.map((quest, index) => (
          <motion.div
            key={quest.instance.cellId}
            className="quest-card panel"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1 + index * 0.05 }}
          >
            <header className="card-header">
              <h2>Quest {index + 1}</h2>
              <span className="card-tag">~3 min</span>
            </header>

            <div className="card-title">{quest.instance.label}</div>
            {/* Saying why a quest was chosen is most of what makes a
                recommendation feel intelligent rather than random. */}
            <p className="dim">{quest.reason}</p>

            <button
              type="button"
              onClick={() => {
                onStartDrill(quest.instance, false);
              }}
            >
              Start
            </button>
          </motion.div>
        ))}
      </section>
    </div>
  );
}

interface StreakBadgeProps {
  readonly current: number;
  readonly longest: number;
  readonly daysUntilDecay: number;
  readonly decayed: number;
  readonly previous: number;
  readonly pending: boolean;
}

/**
 * The streak badge and its decay warning.
 *
 * Three states, in priority order: decay just happened (show the exact loss),
 * decay is imminent (warn), or the streak is safe. Loss is stated plainly and
 * without drama — the point is to be felt, not to punish.
 */
function StreakBadge({
  current,
  longest,
  daysUntilDecay: daysLeft,
  decayed,
  previous,
  pending,
}: StreakBadgeProps): React.JSX.Element {
  const multiplier = streakMultiplier(current);

  return (
    <div className="streak-panel panel">
      <div className="streak-main">
        {/*
          A streak of zero is not an achievement to announce.
          At full weight this was the loudest thing on the home screen — a huge
          amber zero outshouting the cyan "start the challenge" button, so the
          eye landed on an empty state instead of on the primary action. It
          keeps its size, because the layout must not jump when the first day
          lands, and loses its glow and colour until there is a streak to show.
        */}
        <motion.div
          className={current === 0 ? 'streak-number streak-number-zero' : 'streak-number'}
          initial={{ scale: 0.8, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ type: 'spring', stiffness: 300, damping: 20 }}
        >
          {current}
        </motion.div>
        <div className="streak-meta">
          <div className="streak-label">day streak</div>
          <div className="dim mono">×{multiplier.toFixed(2)} XP</div>
          {longest > current && <div className="dim">best {longest}</div>}
        </div>
      </div>

      {decayed > 0 && (
        <motion.div
          className="streak-warning decayed"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
        >
          Missed a day: {previous} → {current}. Pick it back up today.
        </motion.div>
      )}

      {decayed === 0 && pending && daysLeft <= 1 && current > 0 && (
        <div className="streak-warning imminent">
          Play today or this streak starts slipping tomorrow.
        </div>
      )}

      {decayed === 0 && !pending && (
        <div className="streak-warning safe">Locked in for today. Nice.</div>
      )}

      {current === 0 && decayed === 0 && (
        <div className="streak-warning dim">
          Finish today&apos;s challenge to start a streak.
        </div>
      )}
    </div>
  );
}
