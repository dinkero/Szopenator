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

type Screen =
  | { readonly name: 'home' }
  | { readonly name: 'settings' }
  | { readonly name: 'skillTree' }
  | { readonly name: 'mastery' }
  | { readonly name: 'stats' }
  | { readonly name: 'drill'; readonly instance: DrillInstance; readonly isDaily: boolean };

export function App(): React.JSX.Element {
  const [screen, setScreen] = useState<Screen>({ name: 'home' });
  const load = useProfileStore((s) => s.load);
  const loaded = useProfileStore((s) => s.loaded);

  useEffect(() => {
    void load();
  }, [load]);

  // Connect to MIDI on boot. Failure is not fatal — the virtual keyboard keeps
  // the app fully playable — so the result is only used to update the chip.
  useEffect(() => {
    void getServices().midi.connect();
  }, []);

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
                    setScreen({ name: 'drill', instance, isDaily });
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
                />
              </motion.div>
            )}

            {screen.name === 'drill' && (
              <motion.div
                key={`drill-${screen.instance.cellId}-${screen.instance.bpm}`}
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
                    setScreen({ name: 'drill', instance, isDaily: false });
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
                    setScreen({ name: 'drill', instance, isDaily: false });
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
