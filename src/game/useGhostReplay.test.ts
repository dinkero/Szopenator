/**
 * @vitest-environment jsdom
 */

/**
 * Ghost replay hook.
 *
 * The behaviour worth pinning down here is *when the archive is read*. The
 * profile object is replaced on every XP award, so a hook that depended on it
 * would re-read the disk repeatedly during a drill; but it must still pick up a
 * new recording the moment the player beats their best, or the ghost they chase
 * on the retry would be the old one.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createProfile, withRecord, type Profile } from '../core/profile/profile';
import { noteOff, noteOn } from '../core/scoring/events';
import { writeSmf } from '../midi/smf';
import { useProfileStore } from './profileStore';
import { useGhostReplay } from './useGhostReplay';
import { disposeServices, getServices } from './services';

const NOW = '2026-01-15T10:00:00.000Z';
const CELL = 'scaleRunner:0:right';

/** Reads for each requested filename, so reloads are observable. */
const reads: string[] = [];

function bytesFor(file: string): Uint8Array {
  // Distinct pitch per file, so the loaded ghost identifies its source.
  const note = file.startsWith('newer') ? 64 : 60;
  return writeSmf([noteOn(note, 1000, 90), noteOff(note, 1200)], { bpm: 100 });
}

function profileWith(archivedFile: string | null, composite = 90): Profile {
  return withRecord(createProfile(NOW), {
    cellId: CELL,
    bpm: 100,
    composite,
    grade: 'A',
    evenness: 85,
    accuracy: 100,
    maxCombo: 12,
    achievedAt: NOW,
    archivedFile,
  });
}

function setProfile(profile: Profile): void {
  useProfileStore.setState({ profile, loaded: true, loadNotice: null, decayOnLoad: null });
}

beforeEach(() => {
  reads.length = 0;

  Object.defineProperty(window, 'szopenator', {
    configurable: true,
    writable: true,
    value: {
      archive: {
        readRecording: (file: string) => {
          reads.push(file);
          return Promise.resolve(bytesFor(file));
        },
        listRecordings: () => Promise.resolve([]),
        saveRecording: () => Promise.reject(new Error('not used')),
      },
    },
  });
});

afterEach(() => {
  cleanup();
  // Mocks are restored *before* the services are torn down. A test that faked
  // `AudioEngine.isStarted` would otherwise send `dispose()` down the real
  // transport path in jsdom, where there is no Web Audio to stop.
  vi.restoreAllMocks();
  disposeServices();
  setProfile(createProfile(NOW));
  // The bridge is optional on `Window`, so removing the stub is legal and
  // returns the renderer to its real no-Electron state.
  delete window.szopenator;
});

describe('useGhostReplay', () => {
  it('loads the ghost named on the personal-best record', async () => {
    setProfile(profileWith('best.mid'));
    const { result } = renderHook(() => useGhostReplay(CELL, 2000));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(reads).toEqual(['best.mid']);
    expect(result.current.attempt?.notes.map((n) => n.note)).toEqual([60]);
  });

  it('aligns the ghost to the drill\'s first note rather than to time zero', async () => {
    // The count-off length is a setting, so the two attempts need not share an
    // origin. The archived note sits at 1000 ms; the drill's starts at 2000 ms.
    setProfile(profileWith('best.mid'));
    const { result } = renderHook(() => useGhostReplay(CELL, 2000));

    await waitFor(() => {
      expect(result.current.attempt).not.toBeNull();
    });

    expect(result.current.attempt?.notes[0]?.timeMs).toBe(2000);
  });

  it('reports the tempo the archived attempt was played at', async () => {
    setProfile(profileWith('best.mid'));
    const { result } = renderHook(() => useGhostReplay(CELL, 2000));

    await waitFor(() => {
      expect(result.current.recordedBpm).not.toBeNull();
    });
    expect(result.current.recordedBpm).toBeCloseTo(100, 2);
  });

  it('does not re-read the archive when XP changes but the recording does not', async () => {
    // The profile object is replaced on every award; re-reading the disk each
    // time would hammer it mid-drill.
    setProfile(profileWith('best.mid'));
    const { result, rerender } = renderHook(() => useGhostReplay(CELL, 2000));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
    expect(reads).toHaveLength(1);

    act(() => {
      setProfile({ ...profileWith('best.mid'), totalXp: 5000 });
    });
    rerender();

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
    expect(reads).toHaveLength(1);
  });

  it('reloads when a new best replaces the recording', async () => {
    // Otherwise the ghost chased on the retry would be the run just beaten.
    setProfile(profileWith('best.mid'));
    const { result, rerender } = renderHook(() => useGhostReplay(CELL, 2000));

    await waitFor(() => {
      expect(result.current.attempt?.notes[0]?.note).toBe(60);
    });

    act(() => {
      setProfile(profileWith('newer.mid', 99));
    });
    rerender();

    await waitFor(() => {
      expect(result.current.attempt?.notes[0]?.note).toBe(64);
    });
    expect(reads).toEqual(['best.mid', 'newer.mid']);
  });

  it('explains a cell with no personal best without reading the archive', async () => {
    setProfile(createProfile(NOW));
    const { result } = renderHook(() => useGhostReplay(CELL, 2000));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.attempt).toBeNull();
    expect(result.current.unavailable).toMatch(/No ghost yet/i);
    expect(reads).toEqual([]);
  });

  it('explains a best recorded before ghosts existed', async () => {
    // The schema-v1 case: a real best with no archive link.
    setProfile(profileWith(null));
    const { result } = renderHook(() => useGhostReplay(CELL, 2000));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.unavailable).toMatch(/before ghosts were recorded/i);
    expect(reads).toEqual([]);
  });

  it('starts with the ghost visible in the lane', async () => {
    setProfile(profileWith('best.mid'));
    const { result } = renderHook(() => useGhostReplay(CELL, 2000));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
    expect(result.current.visible).toBe(true);
  });

  it('lets the lane ghost be hidden without unloading it', async () => {
    setProfile(profileWith('best.mid'));
    const { result } = renderHook(() => useGhostReplay(CELL, 2000));

    await waitFor(() => {
      expect(result.current.attempt).not.toBeNull();
    });

    act(() => {
      result.current.setVisible(false);
    });

    expect(result.current.visible).toBe(false);
    // Still loaded, so re-showing it costs no disk read.
    expect(result.current.attempt).not.toBeNull();
    expect(reads).toHaveLength(1);
  });

  it('does not report itself playing where there is no Web Audio', async () => {
    // jsdom has no AudioContext, so playback cannot start — and must not claim
    // to have.
    setProfile(profileWith('best.mid'));
    const { result } = renderHook(() => useGhostReplay(CELL, 2000));

    await waitFor(() => {
      expect(result.current.attempt).not.toBeNull();
    });

    await act(async () => {
      await result.current.play().catch(() => undefined);
    });

    expect(result.current.playing).toBe(false);
  });
});

describe('useGhostReplay voices the ghost with the sampled piano', () => {
  /*
   * Plan item 21 and §7: the sampled piano voices ghost replay. The hook
   * previously hard-coded `new SynthGhostVoice(...)`, so `SamplerBank.playNote`
   * — 464 lines of tested, working code — was called by no non-test file at all.
   *
   * What matters is *which* bank it uses. The shared singleton caches its samples
   * once and is the same piano app-voiced mode and demos use; a private bank would
   * refetch the whole set per drill screen and hold a second set of decoded
   * buffers for a panel the player may never open.
   */
  it('plays through the shared sampler rather than a private one', async () => {
    setProfile(profileWith('best.mid'));

    const services = getServices();

    /*
     * The audio engine is faked as running, and the bank's two entry points are
     * stubbed. jsdom has no AudioContext at all, so without this the scheduler
     * refuses to start and the wiring is unobservable — and with a *partially*
     * faked engine, `SamplerBank` would reach `getMusicBus()` and throw. Stubbing
     * at the bank boundary keeps the assertion on the thing under test: which
     * object the hook hands its notes to.
     */
    vi.spyOn(services.audio, 'isStarted').mockReturnValue(true);
    vi.spyOn(services.audio, 'now').mockReturnValue(100);
    vi.spyOn(services.audio, 'start').mockResolvedValue(undefined);
    vi.spyOn(services.sampler, 'preload').mockImplementation(() => undefined);
    vi.spyOn(services.sampler, 'releaseAll').mockImplementation(() => undefined);
    const playNote = vi.spyOn(services.sampler, 'playNote').mockImplementation(() => undefined);

    const { result } = renderHook(() => useGhostReplay(CELL, 2000));
    await waitFor(() => {
      expect(result.current.attempt).not.toBeNull();
    });

    await act(async () => {
      await result.current.play();
    });

    expect(playNote).toHaveBeenCalled();
    // The archived pitch, sounded by the piano bank rather than by a synth.
    expect(playNote.mock.calls[0]?.[0]).toBe(60);

    // Stopped explicitly, so the scheduler's interval does not outlive the test.
    act(() => {
      result.current.stop();
    });
  });

  it('does not disturb the shared sampler when the screen unmounts', async () => {
    /*
     * `GhostPlayer.dispose()` calls straight through to the voice's `dispose`, so
     * a voice that owned the bank would tear the piano down on every drill-screen
     * unmount — silencing app-voiced mode and forcing a refetch on the next ghost.
     */
    setProfile(profileWith('best.mid'));

    const services = getServices();
    const dispose = vi.spyOn(services.sampler, 'dispose');

    const { result, unmount } = renderHook(() => useGhostReplay(CELL, 2000));
    await waitFor(() => {
      expect(result.current.attempt).not.toBeNull();
    });

    unmount();

    expect(dispose).not.toHaveBeenCalled();
  });

  it('never leaves the panel waiting on a sample fetch', async () => {
    /*
     * There are no sample assets in this repository, so every request 404s, and
     * the bank's synthesised fallback is the normal voice. The ghost must load and
     * the panel must settle regardless — `loading` reflects the *archive* read
     * only, and nothing about the piano voice may gate it.
     *
     * `play()` still cannot succeed here, because jsdom has no AudioContext for
     * `AudioEngine.start()` to resume. That is asserted above; what matters here
     * is that the panel is fully usable up to the point of the missing context.
     */
    setProfile(profileWith('best.mid'));
    const { result } = renderHook(() => useGhostReplay(CELL, 2000));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.attempt).not.toBeNull();
    expect(result.current.unavailable).toBeNull();
    // And the sampler has not been asked to load anything yet: the voice is built
    // lazily on first playback, so a panel the player never uses costs nothing.
    expect(getServices().sampler.voiceSource()).toBe('idle');
  });
});
