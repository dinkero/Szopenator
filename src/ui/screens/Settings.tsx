/**
 * Settings: audio, input, latency and profile export/import.
 *
 * Export/import writes and reads the versioned profile JSON through
 * `core/profile`, so an imported file is migrated and repaired on the way in
 * rather than trusted. The import path is the only place a player can hand the
 * app arbitrary text, and it must never be able to corrupt a working profile.
 */

import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { exportProfile, importProfile } from '../../core/profile/profile';
import { APP_VOICED_LATENCY_CEILING_MS } from '../../core/calibration/latency';
import { useProfileStore } from '../../game/profileStore';
import { getServices } from '../../game/services';
import { latencyVerdict } from '../../audio/AudioEngine';
import { voiceStatusLine, type VoiceSource } from '../../audio/samplePack';
import { CalibrationWizard } from '../components/CalibrationWizard';

export interface SettingsProps {
  readonly onBack: () => void;
}

export function Settings({ onBack }: SettingsProps): React.JSX.Element {
  const profile = useProfileStore((s) => s.profile);
  const updateSettings = useProfileStore((s) => s.updateSettings);
  const replaceProfile = useProfileStore((s) => s.replaceProfile);

  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [latency, setLatency] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [voice, setVoice] = useState<VoiceSource>('idle');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const settings = profile.settings;

  // The piano voice reports its own state, so the screen can be honest about
  // whether a real sample set is installed without probing the disk itself.
  useEffect(() => {
    return getServices().sampler.subscribe(setVoice);
  }, []);

  // How mushy app-voiced mode would actually feel: the calibrated input offset
  // plus whatever the output buffer costs. Used to recommend, never to forbid.
  const measuredRoundTripMs = Math.abs(settings.inputLatencyOffsetMs);
  const appVoicedAdvisable = measuredRoundTripMs <= APP_VOICED_LATENCY_CEILING_MS;

  const handleExport = (): void => {
    const blob = new Blob([exportProfile(profile)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);

    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `szopenator-profile-${new Date().toISOString().slice(0, 10)}.json`;
    anchor.click();

    // Revoking immediately would race the download in some builds.
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);

    setMessage({ text: 'Profile exported.', ok: true });
  };

  const handleImport = async (file: File): Promise<void> => {
    const text = await file.text();
    const result = importProfile(text, new Date().toISOString());

    if (result.profile === null) {
      setMessage({ text: result.error ?? 'That profile could not be imported.', ok: false });
      return;
    }

    await replaceProfile(result.profile);
    setMessage({ text: 'Profile imported. Your progress has been replaced.', ok: true });
  };

  const measureLatency = async (): Promise<void> => {
    const { audio } = getServices();
    await audio.start();
    const report = audio.latency();
    setLatency(
      `${report.totalMs.toFixed(1)} ms output latency at ${report.sampleRate} Hz. ${report.verdict}`
    );
  };

  return (
    <motion.div
      className="screen settings"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
    >
      <header className="settings-header">
        <button type="button" className="ghost-button" onClick={onBack}>
          ← Back
        </button>
        <h1>Settings</h1>
      </header>

      {message !== null && (
        <div className={`notice ${message.ok ? '' : 'notice-bad'}`}>{message.text}</div>
      )}

      {/*
       * Two columns, because one column did not fit.
       *
       * Stacked, these three panels ran 1,293px tall in a 900px viewport, so the
       * last two — including Export and Import — sat below the fold behind a
       * scrollbar Chromium draws as an overlay and therefore does not show until
       * the pointer is already moving. The right half of the screen was empty
       * the whole time. Filling it brings every control above the fold at
       * 1440x900, which is a better fix than making the scroll more discoverable
       * because the best scroll affordance is not needing to scroll.
       *
       * Placement is by class rather than `nth-child` so the columns survive a
       * panel being added, and so DOM order stays the reading and tab order.
       */}
      <div className="settings-grid">
        <section className="panel settings-section settings-sound">
          <h2>Sound</h2>
          <p className="dim">
            Hybrid is the default and the recommendation: your piano voices your own notes with zero
            latency, and Szopenator supplies the click, the backing and the effects.
          </p>

          <label className="setting-row">
            <span>Sound source</span>
            <select
              value={settings.soundMode}
              onChange={(event) => {
                const soundMode = event.target.value === 'appVoiced' ? 'appVoiced' : 'hybrid';
                updateSettings({ soundMode });
                // Warm the piano voice up when switching in, so the first note of
                // the next drill is not the one that triggers the load.
                if (soundMode === 'appVoiced') getServices().sampler.preload();
              }}
            >
              <option value="hybrid">Hybrid — my piano makes the sound</option>
              <option value="appVoiced">Szopenator voices my notes</option>
            </select>
          </label>

          {settings.soundMode === 'appVoiced' && (
            <>
              <p className="dim">Piano voice: {voiceStatusLine(voice)}</p>
              {!appVoicedAdvisable && (
                // Honest rather than permissive: the player keeps the choice, but
                // is told plainly that their measured latency will feel mushy.
                <div className="notice">
                  Your measured offset is {settings.inputLatencyOffsetMs} ms. At that figure your
                  own playing will feel a step behind your fingers — hybrid will feel better, and
                  your scores are corrected either way.
                </div>
              )}
            </>
          )}

          <Toggle
            label="Metronome"
            checked={settings.metronomeEnabled}
            onChange={(metronomeEnabled) => {
              updateSettings({ metronomeEnabled });
            }}
          />
          <Toggle
            label="Adaptive music layers"
            checked={settings.adaptiveMusicEnabled}
            onChange={(adaptiveMusicEnabled) => {
              updateSettings({ adaptiveMusicEnabled });
            }}
          />
          <Toggle
            label="Sound effects"
            checked={settings.sfxEnabled}
            onChange={(sfxEnabled) => {
              updateSettings({ sfxEnabled });
            }}
          />

          <label className="setting-row">
            <span>Master volume</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={settings.masterVolume}
              onChange={(event) => {
                updateSettings({ masterVolume: Number(event.target.value) });
              }}
            />
          </label>
        </section>

        <section className="panel settings-section settings-timing">
          <h2>Timing</h2>
          <label className="setting-row">
            <span>Input latency offset</span>
            <div className="setting-inline">
              <input
                type="range"
                min={-100}
                max={200}
                step={1}
                value={settings.inputLatencyOffsetMs}
                onChange={(event) => {
                  updateSettings({ inputLatencyOffsetMs: Number(event.target.value) });
                }}
              />
              <span className="mono">{settings.inputLatencyOffsetMs} ms</span>
            </div>
          </label>
          <p className="dim">
            Subtracted from every note before scoring.{' '}
            {latencyVerdict(settings.inputLatencyOffsetMs)} Measure it rather than guessing — the
            wizard plays a click and works it out from your playing.
          </p>

          <div className="button-row">
            <button
              type="button"
              className="primary"
              onClick={() => {
                setWizardOpen(true);
              }}
            >
              Calibrate latency
            </button>
          </div>

          <label className="setting-row">
            <span>Count-off beats</span>
            <input
              type="number"
              min={0}
              max={8}
              value={settings.countOffBeats}
              onChange={(event) => {
                updateSettings({ countOffBeats: Number(event.target.value) });
              }}
            />
          </label>

          <button
            type="button"
            onClick={() => {
              void measureLatency();
            }}
          >
            Measure output latency
          </button>
          {latency !== null && <p className="dim mono">{latency}</p>}
        </section>

        <section className="panel settings-section settings-profile">
          <h2>Profile</h2>
          <p className="dim">
            Your profile lives on this machine. Export it to move it, or to keep a backup before
            trying something drastic.
          </p>
          <div className="button-row">
            <button type="button" onClick={handleExport}>
              Export profile
            </button>
            <button
              type="button"
              onClick={() => {
                fileInputRef.current?.click();
              }}
            >
              Import profile
            </button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file !== undefined) void handleImport(file);
              // Reset so re-picking the same file fires a change event again.
              event.target.value = '';
            }}
          />
          <p className="dim mono">
            Schema v{profile.schemaVersion} · {profile.totalAttempts} attempts ·{' '}
            {profile.practiceDays.length} practice days
          </p>
        </section>
      </div>

      <AnimatePresence>
        {wizardOpen && (
          <CalibrationWizard
            open={wizardOpen}
            currentOffsetMs={settings.inputLatencyOffsetMs}
            onClose={() => {
              setWizardOpen(false);
            }}
            onApply={(offsetMs) => {
              updateSettings({ inputLatencyOffsetMs: offsetMs });
            }}
            onRecommendSoundMode={(mode) => {
              // Advice, not action. Switching the player's sound source out from
              // under them because a measurement came back tight would be a
              // surprise, and hybrid is the default for good reasons.
              setMessage({
                text:
                  mode === 'appVoiced'
                    ? 'Your latency is low enough that Szopenator could voice your notes, if you would rather it did.'
                    : 'Keep your piano voicing your own notes — that path has no latency at all.',
                ok: true,
              });
            }}
          />
        )}
      </AnimatePresence>
    </motion.div>
  );
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}): React.JSX.Element {
  return (
    <label className="setting-row">
      <span>{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
    </label>
  );
}
