/**
 * Settings: audio, input, latency and profile export/import.
 *
 * Export/import writes and reads the versioned profile JSON through
 * `core/profile`, so an imported file is migrated and repaired on the way in
 * rather than trusted. The import path is the only place a player can hand the
 * app arbitrary text, and it must never be able to corrupt a working profile.
 */

import { useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { exportProfile, importProfile } from '../../core/profile/profile';
import { useProfileStore } from '../../game/profileStore';
import { getServices } from '../../game/services';
import { latencyVerdict } from '../../audio/AudioEngine';

export interface SettingsProps {
  readonly onBack: () => void;
}

export function Settings({ onBack }: SettingsProps): React.JSX.Element {
  const profile = useProfileStore((s) => s.profile);
  const updateSettings = useProfileStore((s) => s.updateSettings);
  const replaceProfile = useProfileStore((s) => s.replaceProfile);

  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [latency, setLatency] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const settings = profile.settings;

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

      <section className="panel settings-section">
        <h2>Sound</h2>
        <p className="dim">
          Hybrid is the default and the recommendation: your piano voices your own notes with
          zero latency, and Szopenator supplies the click, the backing and the effects.
        </p>

        <label className="setting-row">
          <span>Sound source</span>
          <select
            value={settings.soundMode}
            onChange={(event) => {
              updateSettings({
                soundMode: event.target.value === 'appVoiced' ? 'appVoiced' : 'hybrid',
              });
            }}
          >
            <option value="hybrid">Hybrid — my piano makes the sound</option>
            <option value="appVoiced">Szopenator voices my notes</option>
          </select>
        </label>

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

      <section className="panel settings-section">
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
          Subtracted from every note before scoring. {latencyVerdict(settings.inputLatencyOffsetMs)}{' '}
          The guided calibration wizard arrives in the next phase.
        </p>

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

      <section className="panel settings-section">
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
