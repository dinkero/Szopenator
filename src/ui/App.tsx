/**
 * App shell and screen routing.
 *
 * Routing is a small union in state rather than a router library. There are
 * three screens in Phase 1 and no URLs to speak of in a desktop app, so a
 * router would add a dependency and an abstraction for nothing.
 */

import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useProfileStore } from '../game/profileStore';
import { getServices } from '../game/services';
import type { DrillInstance } from '../data/drills';
import { Home } from './screens/Home';
import { ScaleRunner } from './screens/ScaleRunner';
import { Settings } from './screens/Settings';
import { SkillTreeScreen } from './screens/SkillTree';
import { MasteryGridScreen } from './screens/MasteryGrid';
import { Stats } from './screens/Stats';
import { Workshop } from './screens/Workshop';
import { Battle } from './screens/Battle';

type Screen =
  | { readonly name: 'home' }
  | { readonly name: 'settings' }
  | { readonly name: 'skillTree' }
  | { readonly name: 'mastery' }
  | { readonly name: 'stats' }
  /* Practice surface and boss fight. Both are routed from here rather than from
     inside a feature screen so that adding either one never required editing
     this file twice — the stubs land with the route, and the features grow into
     them without touching the shell again. */
  | { readonly name: 'workshop' }
  | { readonly name: 'battle' }
  | {
      readonly name: 'drill';
      readonly instance: DrillInstance;
      readonly isDaily: boolean;
      /**
       * Set when this drill was entered by taking the tempo back-off rather than
       * from a card, and carries the attempts already spent on the way here.
       *
       * One field rather than two flags, because "this is a continuation" is a
       * single fact with two consequences: the run starts immediately, and the
       * clean-first-attempt bonus stays spent. Splitting them would allow the
       * nonsense state of an auto-started run that thinks it is a first attempt.
       */
      readonly continuedFrom: { readonly attempts: number } | null;
    };

/**
 * Makes whichever `.screen` is mounted reachable from the keyboard, and marks it
 * when it has content below the fold.
 *
 * Two measured defects, one cause. `.screen` is the app's scroll container, and
 * an `overflow: auto` element is not focusable in Chromium: with focus on
 * `body`, PageDown, End and the arrow keys scrolled a long screen by exactly
 * zero pixels. On Skill tree, which overflows by 1,783px, everything past the
 * first viewport was therefore mouse-wheel-only. Second, macOS Chromium draws
 * overlay scrollbars, so `scrollbar-gutter` reserves nothing and there is no
 * standing indication that the screen continues — which is how Settings came to
 * have buttons nobody knew were there.
 *
 * Done centrally rather than by adding `tabIndex` to ten hand-written screen
 * roots, because a per-screen attribute is exactly what a newly added screen
 * omits. Driven by observers rather than by an effect keyed on the route: with
 * `AnimatePresence mode="wait"` the outgoing screen is still mounted when the
 * route changes, so a query at that moment measures the wrong element, or
 * nothing at all. Content also grows after mount — fonts land, panels expand —
 * so a single measurement would go stale.
 */
function useScrollableScreens(): void {
  useEffect(() => {
    const main = document.querySelector<HTMLElement>('.app-main');
    if (main === null) return;

    // jsdom reports every dimension as 0, so the condition below is never true
    // there and the app is left exactly as the component tests expect it.
    const sync = (element: HTMLElement): void => {
      const scrolls = element.scrollHeight > element.clientHeight + 1;
      element.classList.toggle('screen-scrolls', scrolls);
      if (scrolls) {
        element.setAttribute('tabindex', '0');
        // Named, so a screen reader announces a purpose rather than landing the
        // user on an anonymous group.
        element.setAttribute('role', 'region');
        element.setAttribute('aria-label', 'Screen content, scrollable');
      } else {
        element.removeAttribute('tabindex');
        element.removeAttribute('role');
        element.removeAttribute('aria-label');
      }
    };

    const sizes =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver((entries) => {
            for (const entry of entries) sync(entry.target as HTMLElement);
          });

    const scan = (): void => {
      const element = main.querySelector<HTMLElement>('.screen');
      if (element === null) return;
      sync(element);
      sizes?.observe(element);
    };

    scan();

    // Catches the screen swap itself, which is what an effect cannot see.
    const mounts = new MutationObserver(scan);
    mounts.observe(main, { childList: true, subtree: true });

    return () => {
      mounts.disconnect();
      sizes?.disconnect();
    };
  }, []);
}

export function App(): React.JSX.Element {
  const [screen, setScreen] = useState<Screen>({ name: 'home' });
  const load = useProfileStore((s) => s.load);
  const loaded = useProfileStore((s) => s.loaded);
  const preferredMidiDeviceId = useProfileStore((s) => s.profile.settings.preferredMidiDeviceId);

  useEffect(() => {
    void load();
  }, [load]);

  // Connect to MIDI on boot. Failure is not fatal — the virtual keyboard keeps
  // the app fully playable — so the result is only used to update the chip.
  useEffect(() => {
    void getServices().midi.connect();
  }, []);

  /*
   * Re-apply the stored device choice once the profile is on hand.
   *
   * Deliberately not chained onto `connect()`: the two arrive in either order.
   * The profile is read over the preload bridge and MIDI access is a permission
   * request, so whichever resolves second must still produce the right result.
   * `restorePreferredDevice` records the preference and `refreshDevices`
   * re-resolves it against the live port list on every enumeration, so this
   * effect is safe before enumeration, after it, and after a hot-plug — and it
   * yields to a choice the player has already made by hand this session.
   */
  useEffect(() => {
    if (!loaded) return;
    getServices().midi.restorePreferredDevice(preferredMidiDeviceId);
  }, [loaded, preferredMidiDeviceId]);

  useScrollableScreens();

  return (
    <>
      <div className="bg-grid" />
      <main className="app-main">
        {!loaded ? (
          <div className="boot-screen">
            <motion.h1
              className="app-title"
              initial={{ opacity: 0.2 }}
              animate={{ opacity: 1 }}
              transition={{ repeat: Infinity, repeatType: 'reverse', duration: 0.9 }}
            >
              SZOPENATOR
            </motion.h1>
          </div>
        ) : (
          <AnimatePresence mode="wait">
            {screen.name === 'home' && (
              <motion.div
                key="home"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.18 }}
                className="screen-wrapper"
              >
                <Home
                  onStartDrill={(instance, isDaily) => {
                    setScreen({ name: 'drill', instance, isDaily, continuedFrom: null });
                  }}
                  onOpenSettings={() => {
                    setScreen({ name: 'settings' });
                  }}
                  onOpenSkillTree={() => {
                    setScreen({ name: 'skillTree' });
                  }}
                  onOpenMasteryGrid={() => {
                    setScreen({ name: 'mastery' });
                  }}
                  onOpenStats={() => {
                    setScreen({ name: 'stats' });
                  }}
                  onOpenWorkshop={() => {
                    setScreen({ name: 'workshop' });
                  }}
                  onOpenBattle={() => {
                    setScreen({ name: 'battle' });
                  }}
                />
              </motion.div>
            )}

            {screen.name === 'drill' && (
              <motion.div
                /* The key identifies the *rung*, not just the drill, and it is
                   load-bearing rather than cosmetic: `useDrillSession` derives
                   its timeline and seeds its attempt counter at mount, so a
                   changed instance must produce a new mount. Without the
                   subdivision and bpm in here, taking the tempo back-off would
                   leave the old session sitting in `results` behind a timeline it
                   no longer matches. */
                key={`drill-${screen.instance.cellId}-${screen.instance.subdivision}-${screen.instance.bpm}`}
                initial={{ opacity: 0, scale: 0.99 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.99 }}
                transition={{ duration: 0.18 }}
                className="screen-wrapper"
              >
                {/* `isDaily` decides whether finishing this run advances the
                    streak, so it must survive the whole way from the card that
                    started the drill down into the session. */}
                <ScaleRunner
                  instance={screen.instance}
                  isDaily={screen.isDaily}
                  priorAttempts={screen.continuedFrom?.attempts ?? 0}
                  autoStart={screen.continuedFrom !== null}
                  /* The active instance lives here, in one place. The tempo
                     back-off replaces it rather than the drill screen holding a
                     local override, so the screen state, the `motion.div` key,
                     the session and the results card can never disagree about
                     which rung the player is on — and the finished session is
                     torn down instead of lingering behind a stale timeline.

                     `isDaily` is deliberately preserved: a backed-off run is
                     still the day's daily attempt. The curriculum's own advice is
                     to back up and review slower tempos, and withdrawing streak
                     credit for following it would punish the right choice. The
                     attempt count travels with the swap, so the clean-first
                     bonus is still spent — descending the ladder must not be a
                     cheaper way to farm it than retrying. */
                  onChangeInstance={(instance, attemptsSoFar) => {
                    setScreen({
                      name: 'drill',
                      instance,
                      isDaily: screen.isDaily,
                      continuedFrom: { attempts: attemptsSoFar },
                    });
                  }}
                  onExit={() => {
                    setScreen({ name: 'home' });
                  }}
                />
              </motion.div>
            )}

            {screen.name === 'skillTree' && (
              <motion.div
                key="skillTree"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.18 }}
                className="screen-wrapper"
              >
                <SkillTreeScreen
                  onBack={() => {
                    setScreen({ name: 'home' });
                  }}
                  onStartDrill={(instance) => {
                    setScreen({ name: 'drill', instance, isDaily: false, continuedFrom: null });
                  }}
                  onOpenMasteryGrid={() => {
                    setScreen({ name: 'mastery' });
                  }}
                />
              </motion.div>
            )}

            {screen.name === 'mastery' && (
              <motion.div
                key="mastery"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.18 }}
                className="screen-wrapper"
              >
                <MasteryGridScreen
                  onBack={() => {
                    setScreen({ name: 'home' });
                  }}
                  onStartDrill={(instance) => {
                    setScreen({ name: 'drill', instance, isDaily: false, continuedFrom: null });
                  }}
                />
              </motion.div>
            )}

            {screen.name === 'stats' && (
              <motion.div
                key="stats"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.18 }}
                className="screen-wrapper"
              >
                <Stats
                  onBack={() => {
                    setScreen({ name: 'home' });
                  }}
                />
              </motion.div>
            )}

            {screen.name === 'workshop' && (
              <motion.div
                key="workshop"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.18 }}
                className="screen-wrapper"
              >
                <Workshop
                  onBack={() => {
                    setScreen({ name: 'home' });
                  }}
                />
              </motion.div>
            )}

            {screen.name === 'battle' && (
              <motion.div
                key="battle"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.18 }}
                className="screen-wrapper"
              >
                <Battle
                  onBack={() => {
                    setScreen({ name: 'home' });
                  }}
                />
              </motion.div>
            )}

            {screen.name === 'settings' && (
              <motion.div
                key="settings"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.18 }}
                className="screen-wrapper"
              >
                <Settings
                  onBack={() => {
                    setScreen({ name: 'home' });
                  }}
                />
              </motion.div>
            )}
          </AnimatePresence>
        )}
      </main>
    </>
  );
}
