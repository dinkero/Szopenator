/**
 * The voice that sounds a ghost replay.
 *
 * Deliberately an interface with two implementations behind it. The plan calls
 * for the sampled piano to voice ghosts (item 21, §7), and this seam is what made
 * that a one-line substitution at the call site rather than a change to the
 * scheduler, the lane, or the drill screen. `SamplerGhostVoice` is that
 * substitution; `SynthGhostVoice` remains as the standalone voice the seam was
 * built with, and as the thing `GhostPlayer.test.ts` documents the contract
 * against.
 *
 * The contract is intentionally minimal — attack a pitch, release everything,
 * set a level — because that is all a sampler and a synth genuinely have in
 * common. Anything richer would leak the synth's shape into the interface and
 * make the sampler awkward to fit.
 *
 * All scheduling is done on the *audio* clock, in seconds, matching the
 * metronome. A ghost scheduled with `setTimeout` would jitter by tens of
 * milliseconds — the same order as the entire "perfect" timing window — and a
 * ghost that does not line up with the ghost blocks on screen is worse than
 * silence.
 */

import * as Tone from 'tone';
import type { AudioEngine } from './AudioEngine';
import type { SamplerBank } from './SamplerBank';

export interface GhostVoice {
  /**
   * Prepares the voice. Must be safe to call repeatedly and must not be called
   * before the AudioContext is running.
   */
  init(): void;

  /**
   * Sounds one note.
   *
   * @param note      MIDI note number.
   * @param velocity  0–127, as recorded. Implementations map it to level and,
   *                  for a sampler, to a velocity layer.
   * @param atTime    Audio-context time in seconds.
   * @param durationS Length in seconds.
   */
  play(note: number, velocity: number, atTime: number, durationS: number): void;

  /** Silences everything currently sounding. Used when replay is stopped early. */
  releaseAll(): void;

  /** Output level, 0–1. */
  setVolume(level: number): void;

  dispose(): void;
}

/**
 * Voice count for the ghost synth.
 *
 * A scale drill is monophonic, but a chord drill and an overlapping legato line
 * are not, and a polyphony ceiling that clips notes would misrepresent the very
 * performance being replayed. Eight is generous for one hand and still cheap.
 */
const MAX_POLYPHONY = 8;

/**
 * A simple Tone synth ghost voice.
 *
 * A soft triangle with a gentle attack and a long-ish release: deliberately
 * *unlike* both the metronome and the hit SFX, so a replay is never mistaken for
 * live feedback, and quiet enough to sit under the player if they choose to play
 * along with it.
 */
export class SynthGhostVoice implements GhostVoice {
  private readonly engine: AudioEngine;
  private synth: Tone.PolySynth | null = null;
  private output: Tone.Gain | null = null;
  private reverb: Tone.Reverb | null = null;
  private level = 0.8;

  constructor(engine: AudioEngine) {
    this.engine = engine;
  }

  init(): void {
    if (this.synth !== null) return;
    // Guarded rather than assumed: Tone builds its context lazily, so touching a
    // node before `AudioEngine.start()` would create one outside a user gesture
    // and throws outright where Web Audio is absent.
    if (!this.engine.isStarted()) return;

    const output = new Tone.Gain(this.level).connect(this.engine.getMusicBus());

    // A short, quiet reverb pushes the ghost visibly *behind* the player in the
    // stereo image, which is the audio equivalent of drawing it translucent.
    const reverb = new Tone.Reverb({ decay: 1.4, wet: 0.22 }).connect(output);

    const synth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'triangle' },
      envelope: { attack: 0.006, decay: 0.22, sustain: 0.22, release: 0.5 },
    }).connect(reverb);
    synth.maxPolyphony = MAX_POLYPHONY;
    synth.volume.value = -14;

    this.output = output;
    this.reverb = reverb;
    this.synth = synth;
  }

  play(note: number, velocity: number, atTime: number, durationS: number): void {
    this.init();
    const synth = this.synth;
    if (synth === null) return;

    try {
      synth.triggerAttackRelease(
        Tone.Frequency(note, 'midi').toFrequency(),
        Math.max(0.03, durationS),
        atTime,
        // Recorded velocity drives loudness, so an uneven ghost sounds uneven.
        // That is the point: evenness is what the player is comparing.
        Math.min(1, Math.max(0.05, velocity / 127))
      );
    } catch (error) {
      // A note scheduled a hair in the past throws in Tone. Losing one ghost
      // note is not worth interrupting a replay, let alone a practice session.
      console.warn('Could not sound a ghost note:', error);
    }
  }

  releaseAll(): void {
    this.synth?.releaseAll();
  }

  setVolume(level: number): void {
    this.level = Math.min(1, Math.max(0, level));
    this.output?.gain.rampTo(this.level, 0.05);
  }

  dispose(): void {
    this.synth?.dispose();
    this.reverb?.dispose();
    this.output?.dispose();
    this.synth = null;
    this.reverb = null;
    this.output = null;
  }
}

/**
 * Ghost replay voiced by the shared piano bank.
 *
 * This is what the plan asks for: the sampled piano, not a synth, playing back
 * the player's own best attempt. It is a thin adapter rather than a second
 * instrument, and every line of it exists to keep it that way.
 *
 * ## Why it borrows the bank rather than owning one
 *
 * `SamplerBank` is a singleton in `game/services` and already fetches, decodes
 * and caches its samples once. A second bank built here would fetch the whole set
 * again for a feature the player may never open, and would then hold twenty
 * megabytes of decoded buffers for the lifetime of the app. Borrowing means the
 * ghost sounds identical to the demo and the app-voiced path — which is correct,
 * because it *is* the same piano — and costs nothing when unused.
 *
 * The consequence is that `dispose()` must not dispose the bank. The bank
 * outlives every drill screen, and tearing it down when a ghost panel unmounts
 * would silence app-voiced mode and every later demo. `GhostPlayer.dispose()`
 * calls straight through to here, so this is not hypothetical.
 *
 * ## Why it cannot block or throw
 *
 * There are no sample assets in this repository — `assets/piano/README.md` is the
 * only file there and there is no `public/` directory — so the bank's synthesised
 * fallback is the *normal* voice on this machine and in every test, not an error
 * branch. `preload()` is fire-and-forget and `playNote` voices on whatever is
 * ready, so a ghost started half a second after the app opened sounds on the
 * synth rather than waiting for a fetch that will 404 anyway. Nothing here awaits
 * a load, and `SamplerBank` swallows its own failures.
 */
export class SamplerGhostVoice implements GhostVoice {
  private readonly sampler: SamplerBank;

  constructor(sampler: SamplerBank) {
    this.sampler = sampler;
  }

  init(): void {
    /*
     * Warms the samples, and deliberately does not wait for them.
     *
     * `preload` is fire-and-forget by contract, and `SamplerBank` builds its
     * synthesised voice *before* it starts fetching, so the first ghost note
     * always has something to sound on. Blocking a replay on a network round trip
     * would be the wrong trade even if samples were installed.
     */
    this.sampler.preload();
  }

  play(note: number, velocity: number, atTime: number, durationS: number): void {
    try {
      // Straight to the bank's scheduled path. Velocity is passed through as
      // recorded, so an uneven past performance sounds uneven — which is the
      // entire point of hearing your own ghost.
      this.sampler.playNote(note, Math.max(0.03, durationS), velocity, atTime);
    } catch (error) {
      // A note scheduled a hair in the past throws in Tone. Losing one ghost note
      // is not worth interrupting a replay, let alone a practice session.
      console.warn('Could not sound a ghost note:', error);
    }
  }

  releaseAll(): void {
    this.sampler.releaseAll();
  }

  setVolume(level: number): void {
    this.sampler.setVolume(Math.min(1, Math.max(0, level)));
  }

  dispose(): void {
    /*
     * Releases, but does not dispose.
     *
     * The bank is a shared singleton that outlives this voice by design. Disposing
     * it here — which `GhostPlayer.dispose()` would do on every drill-screen
     * unmount — would tear down the piano used by app-voiced mode, demos and every
     * subsequent ghost, and the next one would have to refetch the whole sample
     * set. Cutting the tail is the whole of what this voice owns.
     */
    this.sampler.releaseAll();
  }
}
