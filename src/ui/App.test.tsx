/**
 * @vitest-environment jsdom
 */

/**
 * Smoke test for the whole screen tree.
 *
 * Renders the real `App` with the real stores and services, so a broken import,
 * a hook-order violation or a crash in any screen shows up here rather than as
 * a blank window in Electron. Deliberately not a UI-behaviour test: it asserts
 * that the app mounts, boots and navigates without throwing.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { App } from './App';
import { disposeServices, getServices } from '../game/services';
import { useProfileStore } from '../game/profileStore';
import { CURRENT_SCHEMA_VERSION, createProfile, type Profile } from '../core/profile/profile';

beforeEach(() => {
  // jsdom has no Web Audio, no Web MIDI and no canvas rendering context. The
  // app must degrade to a usable state rather than crash, which is exactly the
  // behaviour a machine with no piano attached needs anyway.
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));

  window.HTMLCanvasElement.prototype.getContext = () => null;
  window.ResizeObserver = class {
    observe(): void {
      /* no layout in jsdom */
    }
    unobserve(): void {
      /* no layout in jsdom */
    }
    disconnect(): void {
      /* no layout in jsdom */
    }
  };
});

afterEach(() => {
  cleanup();
  disposeServices();
  useProfileStore.setState({
    profile: createProfile(new Date().toISOString()),
    loaded: false,
    loadNotice: null,
    decayOnLoad: null,
  });
  // Both are installed per-test by the MIDI restore cases; leaving either in
  // place would give every later test a storage bridge or a Web MIDI stub it did
  // not ask for.
  Reflect.deleteProperty(window, 'szopenator');
  Reflect.deleteProperty(navigator, 'requestMIDIAccess');
  vi.unstubAllGlobals();
});

/** Installs a preload storage bridge serving one profile. */
function installStorage(profile: Profile): void {
  Object.defineProperty(window, 'szopenator', {
    configurable: true,
    writable: true,
    value: {
      storage: {
        readProfile: () => Promise.resolve(profile),
        writeProfile: () => Promise.resolve(true),
      },
    },
  });
}

/** Installs a stub Web MIDI implementation exposing one named port. */
function installMidiPort(id: string, name: string): void {
  const port = {
    id,
    name,
    manufacturer: 'Yamaha',
    state: 'connected',
    connection: 'closed',
    onmidimessage: null,
    open: () => Promise.resolve(),
  };

  Object.defineProperty(navigator, 'requestMIDIAccess', {
    configurable: true,
    writable: true,
    value: () =>
      Promise.resolve({
        onstatechange: null,
        inputs: {
          forEach: (callback: (input: MIDIInput) => void) => {
            callback(port as unknown as MIDIInput);
          },
        },
      }),
  });
}

describe('App', () => {
  it('mounts without throwing', () => {
    expect(() => render(<App />)).not.toThrow();
  });

  it('shows the title while booting', () => {
    render(<App />);
    expect(screen.getAllByText('SZOPENATOR').length).toBeGreaterThan(0);
  });

  it('reaches the home screen once the profile has loaded', async () => {
    render(<App />);
    // With no preload bridge present the profile load resolves to a fresh
    // profile rather than hanging or failing.
    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });
  });

  it('renders the daily challenge and two quests', async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });
    expect(screen.getByText('Quest 1')).toBeDefined();
    expect(screen.getByText('Quest 2')).toBeDefined();
  });

  it('shows a level and an XP total for a new player', async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Level 1')).toBeDefined();
    });
  });

  it('prompts a new player to start a streak', async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText(/start a streak/i)).toBeDefined();
    });
  });

  it('navigates into a drill and back out', async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });

    await act(async () => {
      screen.getByText('Start the challenge').click();
      await Promise.resolve();
    });

    // The drill screen offers its start prompt rather than crashing on the
    // missing AudioContext.
    await waitFor(() => {
      expect(screen.getByText('Ready?')).toBeDefined();
    });

    await act(async () => {
      screen.getByText('← Back').click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });
  });

  it('opens settings and shows the profile schema version', async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Settings')).toBeDefined();
    });

    await act(async () => {
      screen.getByText('Settings').click();
      await Promise.resolve();
    });

    // Asserted against the constant rather than a literal: the point is that
    // the screen reports the version it is actually running, not that the
    // version is any particular number.
    await waitFor(() => {
      expect(screen.getByText(new RegExp(`Schema v${CURRENT_SCHEMA_VERSION}`))).toBeDefined();
    });
  });

  it('defaults the sound source to hybrid', async () => {
    // The piano voices the player's own notes at zero latency. A regression
    // here would silently route playing through an output buffer.
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Settings')).toBeDefined();
    });

    await act(async () => {
      screen.getByText('Settings').click();
      await Promise.resolve();
    });

    await waitFor(() => {
      const select = screen.getByDisplayValue(/my piano makes the sound/i);
      expect(select).toBeDefined();
    });
  });

  it('shows the ghost panel on the drill screen with no archive available', async () => {
    // No preload bridge means no MIDI archive, which is the normal state under
    // plain `vite` and in this test. The panel must explain itself rather than
    // show dead controls or crash.
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });

    await act(async () => {
      screen.getByText('Start the challenge').click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('Your ghost')).toBeDefined();
    });

    // A cell with no personal best yet, which is the honest first-run message.
    await waitFor(() => {
      expect(screen.getByText(/No ghost yet/i)).toBeDefined();
    });
  });

  it('never claims a ghost can reveal fingering', async () => {
    // Fingering is prescribed, never detected. A replayed attempt cannot show
    // which finger was used, and the UI must not imply otherwise.
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });

    await act(async () => {
      screen.getByText('Start the challenge').click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('Your ghost')).toBeDefined();
    });

    const text = document.body.textContent;
    expect(text).not.toMatch(/finger(ing)? (you|used|detected)/i);
  });

  it('navigates into the skill tree and back out', async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });

    await act(async () => {
      screen.getByText('Skill tree').click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('Foundation')).toBeDefined();
    });

    await act(async () => {
      screen.getByText('← Back').click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });
  });

  it('navigates into the mastery grid and back out', async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });

    await act(async () => {
      screen.getByText('Mastery').click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('Mastery grid')).toBeDefined();
    });

    await act(async () => {
      screen.getByText('← Back').click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });
  });

  it('starts a drill straight from a mastery grid cell', async () => {
    // One tap from a cell into the exact drill that fills it (plan §6).
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });

    await act(async () => {
      screen.getByText('Mastery').click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('Mastery grid')).toBeDefined();
    });

    await act(async () => {
      screen.getByRole('button', { name: /Start G major, right hand/ }).click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('Ready?')).toBeDefined();
    });
  });

  it('carries the daily flag into the drill screen', async () => {
    // The defect this guards: `isDaily` was dropped at the `ScaleRunner` prop
    // boundary, so the session never learned the attempt was the daily and the
    // streak could not advance. The marker is the visible proof the flag arrived.
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });

    await act(async () => {
      screen.getByText('Start the challenge').click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText(/Daily Challenge · builds your streak/)).toBeDefined();
    });
  });

  it('does not mark a quest drill as the daily', async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Quest 1')).toBeDefined();
    });

    // The first quest's own Start button, not the challenge's.
    const questCard = screen.getByText('Quest 1').closest('.quest-card');
    const start = questCard?.querySelector('button');
    if (start === null || start === undefined) throw new Error('quest card has no start button');

    await act(async () => {
      start.click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('Ready?')).toBeDefined();
    });
    expect(screen.queryByText(/builds your streak/)).toBeNull();
  });

  it('never threatens the player with the streak on the drill screen', async () => {
    // Failure states coach; they never shame. The marker states what completing
    // the run earns, and says nothing about what missing it would cost.
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });

    await act(async () => {
      screen.getByText('Start the challenge').click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('Ready?')).toBeDefined();
    });

    const text = document.body.textContent;
    expect(text).not.toMatch(/lose your streak|streak will (be )?(lost|reset)|don't fail/i);
  });

  it('walks a player from the skill tree into the chunk drill', async () => {
    /*
     * The bar for "playable" is a player reaching it, not a unit test calling it.
     * The chunk modules were complete and tested but imported by nothing outside
     * their own tests, so this walks the real route: home → skill tree → the
     * chunk node → a drill screen showing the crossing rather than a scale.
     */
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });

    await act(async () => {
      screen.getByText('Skill tree').click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('Chunk drills')).toBeDefined();
    });

    const node = screen.getByText('Chunk drills').closest('.tree-node');
    const start = node?.querySelector<HTMLButtonElement>('.tree-start');
    if (start === null || start === undefined) {
      throw new Error('the chunk node has no start button, so it is not reachable');
    }

    await act(async () => {
      start.click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('Ready?')).toBeDefined();
    });

    // The drill screen reports the crossing, not an octave count, which is the
    // visible proof the chunk plan survived the whole route.
    expect(screen.getByText(/Thumb under on degree|Finger over on degree/)).toBeDefined();
    // And it says up front that this one is practice.
    expect(screen.getByText(/no star at stake/)).toBeDefined();
  });

  it('never offers a ghost on the chunk drill', async () => {
    // Ghosts load from the cell's personal best, which a chunk never writes — so
    // a ghost panel here would replay the parent scale over a five-note loop.
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });

    await act(async () => {
      screen.getByText('Skill tree').click();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByText('Chunk drills')).toBeDefined();
    });

    const start = screen
      .getByText('Chunk drills')
      .closest('.tree-node')
      ?.querySelector<HTMLButtonElement>('.tree-start');

    await act(async () => {
      start?.click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('Ready?')).toBeDefined();
    });
    expect(screen.queryByText('Your ghost')).toBeNull();
  });

  it('never claims the chunk drill can see which finger crossed', async () => {
    // The chunk drill is the one screen whose entire subject is a thumb-under, so
    // it is the likeliest place to overclaim. MIDI carries pitch and velocity.
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });

    await act(async () => {
      screen.getByText('Skill tree').click();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByText('Chunk drills')).toBeDefined();
    });

    const start = screen
      .getByText('Chunk drills')
      .closest('.tree-node')
      ?.querySelector<HTMLButtonElement>('.tree-start');

    await act(async () => {
      start?.click();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByText('Ready?')).toBeDefined();
    });

    const text = document.body.textContent;
    expect(text).not.toMatch(/finger(ing)? (you|used|detected)/i);
    expect(text).not.toMatch(/we (saw|detected)/i);
    // And the copy still coaches rather than shames.
    expect(text).not.toMatch(/\bwrong\b|you failed/i);
  });

  it('restores the stored MIDI device choice on boot', async () => {
    /*
     * The gap this closes: the picker only ever mutated engine state, so a player
     * who chose their P-145 among several ports re-chose it on every launch. Boot
     * now re-applies the stored id, and it must do so without depending on
     * whether the profile or the MIDI permission resolved first.
     */
    installMidiPort('p145-usb', 'Digital Piano');
    installStorage({
      ...createProfile(new Date().toISOString()),
      settings: {
        ...createProfile(new Date().toISOString()).settings,
        preferredMidiDeviceId: 'p145-usb',
      },
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });

    await waitFor(() => {
      expect(getServices().midi.getState().selectedDeviceId).toBe('p145-usb');
    });
  });

  it('falls back to all inputs when the stored device is not attached', async () => {
    // The choice is kept, but nothing may leave the app listening to a port that
    // is not there — that is silence, and silence reads as a broken app.
    installMidiPort('mini-usb', 'Arturia MiniLab');
    installStorage({
      ...createProfile(new Date().toISOString()),
      settings: {
        ...createProfile(new Date().toISOString()).settings,
        preferredMidiDeviceId: 'p145-usb',
      },
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });

    await waitFor(() => {
      const state = getServices().midi.getState();
      expect(state.preferredDeviceId).toBe('p145-usb');
      expect(state.selectedDeviceId).toBeNull();
    });
  });

  it('never renders staff-notation language anywhere on the home screen', async () => {
    // No staff notation in v1, on any screen, in any tooltip.
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });

    const text = document.body.textContent;
    expect(text).not.toMatch(/stave|staff notation|treble clef|bass clef/i);
  });

  it('never uses the Polish H for B natural', async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Daily Challenge')).toBeDefined();
    });

    const text = document.body.textContent;
    // `H major` / `H minor` would mean B natural in the Polish convention.
    expect(text).not.toMatch(/\bH\s+(major|minor)\b/);
  });
});
