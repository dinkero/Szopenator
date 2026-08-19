/**
 * Ghost replay state for a drill screen.
 *
 * Loads the cell's personal-best attempt from the MIDI archive, places it on the
 * current drill's timeline, and owns the audible playback transport.
 *
 * Kept out of `useDrillSession` on purpose. Ghost replay is decoration around
 * the loop, not part of it: nothing here may fail an attempt, block input, or
 * touch the scorer. Separating them also keeps the drill hook — the most
 * timing-critical code in the app — unchanged.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GhostAttempt } from '../core/ghost/ghost';
import type { DrillRecord } from '../core/profile/profile';
import { GhostPlayer } from '../audio/GhostPlayer';
import { SamplerGhostVoice } from '../audio/GhostVoice';
import {
  describeGhostUnavailable,
  loadGhostForRecord,
  placeGhostOnTimeline,
  type GhostUnavailableReason,
} from './ghostArchive';
import { getServices } from './services';
import { useProfileStore } from './profileStore';

export interface GhostReplay {
  /** The ghost placed on this drill's timeline, or `null` when there is none. */
  readonly attempt: GhostAttempt | null;
  /** True while the archive is being read. */
  readonly loading: boolean;
  /** Honest, non-alarming explanation when there is no ghost. */
  readonly unavailable: string | null;
  /** Tempo the archived attempt was played at, which may differ from today's. */
  readonly recordedBpm: number | null;
  /** True while the ghost is sounding. */
  readonly playing: boolean;
  /** Whether ghost blocks are drawn in the lane. */
  readonly visible: boolean;

  setVisible: (visible: boolean) => void;
  /** Starts audible playback. Must be called from a user gesture. */
  play: () => Promise<void>;
  stop: () => void;
}

/**
 * Loads and controls the ghost for one mastery cell.
 *
 * @param cellId       Mastery cell whose personal best to load.
 * @param firstNoteMs  Where the drill's first note falls, so the ghost can be
 *                     aligned to it rather than to time zero.
 */
export function useGhostReplay(cellId: string, firstNoteMs: number): GhostReplay {
  const profile = useProfileStore((s) => s.profile);
  const services = getServices();

  /**
   * The outcome of one load, tagged with the request that produced it.
   *
   * Kept as a single object rather than four separate pieces of state for two
   * reasons: one `set` per load instead of four, so a slow disk cannot render a
   * half-updated panel; and `loading` becomes *derived* — the load is in flight
   * exactly while the stored key does not match the current one — which removes
   * the setState-in-effect that a separate loading flag would need.
   */
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly attempt: GhostAttempt | null;
    readonly reason: GhostUnavailableReason | null;
    readonly bpm: number | null;
  } | null>(null);

  const [playing, setPlaying] = useState(false);
  const [visible, setVisible] = useState(true);

  const playerRef = useRef<GhostPlayer | null>(null);

  const record = profile.records[cellId];

  // The archive link is the dependency, not the record object: the profile is
  // replaced on every XP award, so depending on the record itself would reload
  // the archive mid-drill. The filename is the only field that changes what is
  // loaded, and `undefined` distinguishes "never attempted" from "no recording".
  const archivedFile = record === undefined ? undefined : record.archivedFile;
  const requestKey = `${cellId}\u0000${archivedFile ?? ''}\u0000${String(archivedFile === undefined)}`;

  /* ---------------------------------------------------------------------- */
  /* Loading                                                                 */
  /* ---------------------------------------------------------------------- */

  useEffect(() => {
    let cancelled = false;

    const target =
      archivedFile === undefined ? undefined : { ...EMPTY_RECORD, cellId, archivedFile };

    void loadGhostForRecord(target)
      .then((result) => {
        // A screen the player has already left must not publish state.
        if (cancelled) return;
        setLoaded({
          key: requestKey,
          attempt: result.attempt,
          reason: result.reason,
          bpm: result.bpm,
        });

        if (result.warnings.length > 0) {
          console.warn('Ghost replay read a file with problems:', result.warnings);
        }
      })
      .catch((error: unknown) => {
        // `loadGhostForRecord` already swallows its own failures; this is the
        // belt-and-braces path, because a rejected promise here would surface as
        // an unhandled rejection on the drill screen.
        if (cancelled) return;
        console.warn('Could not load the ghost:', error);
        setLoaded({ key: requestKey, attempt: null, reason: 'error', bpm: null });
      });

    return () => {
      cancelled = true;
    };
  }, [cellId, archivedFile, requestKey]);

  // In flight exactly while the stored result belongs to a different request.
  const loading = loaded?.key !== requestKey;
  const raw = loading ? null : loaded.attempt;
  const reason = loading ? null : loaded.reason;
  const recordedBpm = loading ? null : loaded.bpm;

  /* ---------------------------------------------------------------------- */
  /* Placement                                                               */
  /* ---------------------------------------------------------------------- */

  // Aligned on the first note, not on time zero: the count-off length is a
  // setting, so a best recorded with four beats would sit a bar early against a
  // drill configured with two.
  const attempt = useMemo(
    () => (raw === null ? null : placeGhostOnTimeline(raw, firstNoteMs)),
    [raw, firstNoteMs]
  );

  /* ---------------------------------------------------------------------- */
  /* Playback                                                                */
  /* ---------------------------------------------------------------------- */

  /*
   * The ghost is voiced by the sampled piano, per plan item 21 and §7.
   *
   * This is the substitution `GhostVoice` was designed as an interface for: the
   * scheduler, the lane and the drill screen are untouched, and the seam is
   * honoured rather than widened — `SamplerGhostVoice` implements the same four
   * methods the synth did.
   *
   * The bank is the shared singleton, not a new one. It caches its samples once,
   * so a ghost sounds like the same piano as every demo and costs nothing when
   * the panel is never opened. It also means the voice must not dispose it, which
   * `SamplerGhostVoice.dispose` handles.
   *
   * Built lazily on first playback, so a screen where the player never presses
   * "Hear it" allocates nothing at all.
   */
  const getPlayer = useCallback((): GhostPlayer => {
    playerRef.current ??= new GhostPlayer(
      services.audio,
      new SamplerGhostVoice(services.sampler)
    );
    return playerRef.current;
  }, [services]);

  const stop = useCallback(() => {
    playerRef.current?.stop();
    setPlaying(false);
  }, []);

  const play = useCallback(async () => {
    if (attempt === null) return;

    // Must be awaited inside the click that asked for playback: browsers only
    // let an AudioContext resume from a user gesture.
    await services.audio.start();

    const started = getPlayer().start(attempt, {
      onEnded: () => {
        setPlaying(false);
      },
    });
    setPlaying(started);
  }, [attempt, services, getPlayer]);

  // Tear the voice down with the screen, or its nodes outlive every visit.
  useEffect(() => {
    return () => {
      playerRef.current?.dispose();
      playerRef.current = null;
    };
  }, []);

  return {
    attempt,
    loading,
    unavailable: reason === null ? null : describeGhostUnavailable(reason),
    recordedBpm,
    playing,
    visible,
    setVisible,
    play,
    stop,
  };
}

/**
 * Scoring fields the loader does not read.
 *
 * Only `archivedFile` decides which recording is fetched, so the rest are
 * placeholders rather than a second copy of the real record that could drift out
 * of sync with it.
 */
const EMPTY_RECORD = {
  cellId: '',
  bpm: 0,
  composite: 0,
  grade: 'D',
  evenness: 0,
  accuracy: 0,
  maxCombo: 0,
  achievedAt: '',
  archivedFile: null,
} as const satisfies DrillRecord;
