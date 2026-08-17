/**
 * @vitest-environment jsdom
 */

/**
 * Stats screen smoke tests.
 *
 * The two failure modes this screen actually has are both covered here:
 *
 *  - **No preload bridge.** Under plain `vite` and in tests `window.szopenator`
 *    is undefined, so `archive.listRecordings()` does not exist. The screen must
 *    render without it rather than throw.
 *  - **No history.** A brand-new profile must produce an inviting screen, not an
 *    empty one and not a crash on a division by zero.
 *
 * It also guards the two hard content rules that a chart is most likely to break:
 * no staff-notation language, and no Polish `H` for B natural.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { Stats } from './Stats';
import { useProfileStore } from '../../game/profileStore';
import {
  createProfile,
  withAttemptLogEntry,
  withPracticeDay,
  type AttemptLogEntry,
  type Profile,
} from '../../core/profile/profile';
import { todayKey } from '../../game/profileStore';
import { addDays } from '../../core/stats';

const NOW = '2026-08-17T19:00:00.000Z';

function setProfile(profile: Profile): void {
  useProfileStore.setState({ profile, loaded: true, loadNotice: null, decayOnLoad: null });
}

function entry(overrides: Partial<AttemptLogEntry> = {}): AttemptLogEntry {
  const day = todayKey();
  return {
    at: `${day}T19:00:00.000Z`,
    day,
    cellId: 'scaleRunner:0:right',
    bpm: 90,
    composite: 85,
    grade: 'B',
    evenness: 80,
    accuracy: 95,
    xp: 210,
    ...overrides,
  };
}

/** A profile with attempts on consecutive days ending today. */
function profileWithHistory(count: number): Profile {
  let profile = createProfile(NOW);
  const today = todayKey();

  for (let i = count - 1; i >= 0; i -= 1) {
    const day = addDays(today, -i);
    profile = withPracticeDay(profile, day);
    profile = withAttemptLogEntry(
      profile,
      entry({ day, at: `${day}T19:00:00.000Z`, composite: 60 + i })
    );
  }

  return { ...profile, totalAttempts: count, totalXp: 4200 };
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});

afterEach(() => {
  cleanup();
  setProfile(createProfile(NOW));
  vi.unstubAllGlobals();
});

describe('Stats screen', () => {
  it('renders for a brand-new profile without throwing', () => {
    setProfile(createProfile(NOW));
    expect(() => render(<Stats onBack={() => undefined} />)).not.toThrow();
  });

  it('invites a new player rather than showing an empty screen', () => {
    setProfile(createProfile(NOW));
    render(<Stats onBack={() => undefined} />);

    expect(screen.getByText(/play one drill/i)).toBeDefined();
  });

  it('renders every section for a new player', () => {
    setProfile(createProfile(NOW));
    render(<Stats onBack={() => undefined} />);

    expect(screen.getByText('Practice calendar')).toBeDefined();
    expect(screen.getByText('Progress by key')).toBeDefined();
    expect(screen.getByText('Session history')).toBeDefined();
  });

  it('survives the preload bridge being absent', () => {
    // No window.szopenator at all: this is plain vite and every test run.
    expect(window.szopenator).toBeUndefined();
    setProfile(profileWithHistory(3));

    expect(() => render(<Stats onBack={() => undefined} />)).not.toThrow();
    expect(screen.getByText('Session history')).toBeDefined();
  });

  it('reads the archive when the bridge is present', async () => {
    const listRecordings = vi.fn().mockResolvedValue([
      {
        file: 'today.mid',
        drillId: 'scaleRunner',
        savedAt: `${todayKey()}T19:00:02.000Z`,
        bpm: 90,
        composite: 85,
        grade: 'B',
      },
    ]);

    vi.stubGlobal('szopenator', { archive: { listRecordings } });
    setProfile(profileWithHistory(1));

    await act(async () => {
      render(<Stats onBack={() => undefined} />);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(listRecordings).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(screen.getByText('.mid saved')).toBeDefined();
    });
  });

  it('survives the archive read failing', async () => {
    const listRecordings = vi.fn().mockRejectedValue(new Error('disk gone'));
    vi.stubGlobal('szopenator', { archive: { listRecordings } });
    setProfile(profileWithHistory(2));

    await act(async () => {
      render(<Stats onBack={() => undefined} />);
      await Promise.resolve();
    });

    // The screen is still worth showing without the .mid pairing.
    expect(screen.getByText('Session history')).toBeDefined();
  });

  it('shows all 12 keys, including untouched ones', () => {
    setProfile(profileWithHistory(1));
    render(<Stats onBack={() => undefined} />);

    // Untouched keys are the point: the gaps are what drive key variety.
    expect(screen.getAllByText('New ground').length).toBeGreaterThan(0);
    expect(screen.getByText('Bb')).toBeDefined();
    expect(screen.getByText('F#')).toBeDefined();
  });

  it('never spells a black key the wrong way round', () => {
    setProfile(profileWithHistory(1));
    render(<Stats onBack={() => undefined} />);

    const text = document.body.textContent;
    expect(text).toContain('Bb');
    // A# and D# would contradict the key-signature spelling for those keys.
    expect(text).not.toMatch(/\bA#\b/);
    expect(text).not.toMatch(/\bD#\b/);
  });

  it('never uses the Polish H for B natural', () => {
    setProfile(profileWithHistory(4));
    render(<Stats onBack={() => undefined} />);

    const text = document.body.textContent;
    expect(text).not.toMatch(/\bH\s+(major|minor)\b/);
    // Nor as a bare key label in the per-key table.
    expect(screen.queryByText('H')).toBeNull();
  });

  it('never uses staff-notation language', () => {
    setProfile(profileWithHistory(4));
    render(<Stats onBack={() => undefined} />);

    const text = document.body.textContent;
    expect(text).not.toMatch(/stave|staff notation|treble clef|bass clef|crotchet|quaver/i);
  });

  it('states that fingering is never scored', () => {
    setProfile(profileWithHistory(2));
    render(<Stats onBack={() => undefined} />);

    expect(screen.getByText(/cannot see which finger/i)).toBeDefined();
  });

  it('shows session history once there are attempts', () => {
    setProfile(profileWithHistory(3));
    render(<Stats onBack={() => undefined} />);

    // The newest session is expanded, so its attempt detail is visible.
    expect(screen.getAllByText(/C major · RH/).length).toBeGreaterThan(0);
  });

  it('reports the lifetime attempt count', () => {
    setProfile({ ...profileWithHistory(3), totalAttempts: 412 });
    render(<Stats onBack={() => undefined} />);

    expect(screen.getByText('412')).toBeDefined();
  });

  it('switches the calendar window without crashing', async () => {
    setProfile(profileWithHistory(5));
    render(<Stats onBack={() => undefined} />);

    await act(async () => {
      screen.getByText('Year').click();
      await Promise.resolve();
    });

    expect(screen.getByText('Practice calendar')).toBeDefined();
  });

  it('filters the per-key charts by hand', async () => {
    let profile = createProfile(NOW);
    profile = withAttemptLogEntry(profile, entry({ cellId: 'scaleRunner:0:left' }));
    setProfile({ ...profile, totalAttempts: 1 });

    render(<Stats onBack={() => undefined} />);

    await act(async () => {
      screen.getByText('Right').click();
      await Promise.resolve();
    });

    // With no right-hand attempts every key reads as new ground.
    expect(screen.getAllByText('New ground')).toHaveLength(12);
  });

  it('calls back when leaving', async () => {
    const onBack = vi.fn();
    setProfile(createProfile(NOW));
    render(<Stats onBack={onBack} />);

    await act(async () => {
      screen.getByText('← Back').click();
      await Promise.resolve();
    });

    expect(onBack).toHaveBeenCalled();
  });

  it('handles a profile whose days and cell ids are malformed', () => {
    let profile = createProfile(NOW);
    profile = withAttemptLogEntry(profile, entry({ cellId: 'nonsense' }));
    profile = { ...profile, practiceDays: ['2026-02-30', 'whenever'], totalAttempts: 1 };
    setProfile(profile);

    expect(() => render(<Stats onBack={() => undefined} />)).not.toThrow();
  });
});
