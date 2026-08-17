/**
 * The piano voice: sampled if a sample set is installed, synthesised if not.
 *
 * Used for demos, ear training, ghost replay and app-voiced mode. **The drill
 * loop must never depend on this and startup must never block on it.** Hybrid is
 * the default sound mode precisely because the piano voices the player's own
 * notes at zero latency; this bank exists for the sounds the app itself makes,
 * plus the optional app-voiced path a player may choose after calibrating.
 *
 * ## Three rules this class is built around
 *
 * **1. Loading is lazy and never blocks.** `load()` is fire-and-forget: it
 * returns a promise for callers that want to await it, but every playback method
 * works immediately, voicing notes on the synth while samples are still in
 * flight. A player who hits Start half a second after opening the app gets sound,
 * not silence and not a stall.
 *
 * **2. A missing sample set is a soft, explained degradation.** There are no
 * samples in this repository — see `assets/piano/README.md` — so the synth path
 * is the *normal* path today, not an error branch. Absent samples produce one
 * calm console line for the developer and one calm status line in settings. They
 * never produce an error the player sees, never a dialog, and never a thrown
 * exception.
 *
 * **3. It survives with no Web Audio at all.** Every method is guarded on
 * `AudioEngine.isStarted()`, because Tone creates its global AudioContext on
 * first use: touching a node before a user gesture would instantiate a context
 * outside one, and in jsdom it throws outright. `src/ui/App.test.tsx` mounts the
 * whole tree with no Web Audio, and this class must not be the thing that breaks
 * it.
 */

import * as Tone from 'tone';
import type { MidiNote } from '../core/theory/pitch';
import type { AudioEngine } from './AudioEngine';
import {
  assessPack,
  defaultManifest,
  manifestUrls,
  type PackAssessment,
  type SamplePackManifest,
  type VoiceSource,
} from './samplePack';

/** Default release for a voiced note when no duration is given, in seconds. */
const DEFAULT_NOTE_SECONDS = 0.9;

/**
 * How long to wait for samples before giving up, in milliseconds.
 *
 * A stalled request must not leave the bank in `loading` forever, because the
 * settings screen reports that state to the player. Generous, since decoding
 * thirty files on a cold cache is not instant.
 */
const LOAD_TIMEOUT_MS = 15_000;

export type VoiceListener = (source: VoiceSource) => void;

export interface SamplerBankOptions {
  readonly engine: AudioEngine;
  /** Override for tests or for an alternative sound pack. */
  readonly manifest?: SamplePackManifest;
}

export class SamplerBank {
  private readonly engine: AudioEngine;
  private readonly manifest: SamplePackManifest;

  private sampler: Tone.Sampler | null = null;
  private synth: Tone.PolySynth<Tone.FMSynth> | null = null;
  private output: Tone.Gain | null = null;
  private reverb: Tone.Reverb | null = null;

  private source: VoiceSource = 'idle';
  private assessment: PackAssessment | null = null;
  private loadPromise: Promise<VoiceSource> | null = null;

  private readonly listeners = new Set<VoiceListener>();

  /** Notes currently sounding, so a stuck note can always be released. */
  private readonly sounding = new Set<MidiNote>();

  constructor(options: SamplerBankOptions) {
    this.engine = options.engine;
    this.manifest = options.manifest ?? defaultManifest();
  }

  /* ---------------------------------------------------------------------- */
  /* State                                                                  */
  /* ---------------------------------------------------------------------- */

  /** What is actually voicing notes right now. */
  voiceSource(): VoiceSource {
    return this.source;
  }

  /** Developer-facing detail about the installed pack, or `null` before a load. */
  packAssessment(): PackAssessment | null {
    return this.assessment;
  }

  /** True once *something* can voice a note, sampled or synthesised. */
  isReady(): boolean {
    return this.sampler !== null || this.synth !== null;
  }

  subscribe(listener: VoiceListener): () => void {
    this.listeners.add(listener);
    listener(this.source);
    return () => this.listeners.delete(listener);
  }

  private setSource(source: VoiceSource): void {
    if (this.source === source) return;
    this.source = source;
    // Copied before iteration so a listener unsubscribing during dispatch — a
    // React effect cleaning up mid-frame — cannot corrupt the loop.
    for (const listener of [...this.listeners]) listener(source);
  }

  /* ---------------------------------------------------------------------- */
  /* Building voices                                                        */
  /* ---------------------------------------------------------------------- */

  /**
   * Builds the synthesised fallback voice.
   *
   * FM with a fast percussive envelope: not a convincing grand, but recognisably
   * a struck string rather than an organ, which is what matters for a demo or a
   * ghost replay. Deliberately cheap to construct so it is always available
   * immediately, with no asset to wait for.
   */
  private ensureSynth(): Tone.PolySynth<Tone.FMSynth> | null {
    if (this.synth !== null) return this.synth;
    if (!this.engine.isStarted()) return null;

    const output = this.ensureOutput();
    if (output === null) return null;

    const synth = new Tone.PolySynth(Tone.FMSynth, {
      harmonicity: 3,
      modulationIndex: 9,
      oscillator: { type: 'sine' },
      // Long decay, no sustain: a piano key does not hold its level while held.
      envelope: { attack: 0.002, decay: 1.6, sustain: 0.02, release: 0.9 },
      modulation: { type: 'triangle' },
      modulationEnvelope: { attack: 0.002, decay: 0.28, sustain: 0, release: 0.2 },
    });
    synth.maxPolyphony = 24;
    synth.volume.value = -12;
    synth.connect(output);

    this.synth = synth;
    return synth;
  }

  /** Shared output chain, so both voices share level and space. */
  private ensureOutput(): Tone.Gain | null {
    if (this.output !== null) return this.output;
    if (!this.engine.isStarted()) return null;

    // Music bus rather than the SFX bus: this is an instrument, and it should sit
    // under the same volume control as the backing.
    const bus = this.engine.getMusicBus();
    const reverb = new Tone.Reverb({ decay: 1.6, wet: 0.16 }).connect(bus);
    const output = new Tone.Gain(0.9).connect(reverb);

    this.reverb = reverb;
    this.output = output;
    return output;
  }

  /* ---------------------------------------------------------------------- */
  /* Loading                                                                */
  /* ---------------------------------------------------------------------- */

  /**
   * Loads the sample set if it is there, and settles on a voice either way.
   *
   * Idempotent and safe to call from anywhere, including repeatedly. Resolves to
   * the voice actually in use rather than to a success flag, because "loaded the
   * synth instead" is a legitimate outcome and callers should be able to see it
   * without treating it as a failure.
   *
   * Never rejects. There is no error path here worth propagating: the worst case
   * is the synth, which is already built.
   */
  async load(): Promise<VoiceSource> {
    if (this.source === 'sampled' || this.source === 'synth') return this.source;
    if (this.loadPromise !== null) return this.loadPromise;

    this.loadPromise = this.performLoad();
    const result = await this.loadPromise;
    this.loadPromise = null;
    return result;
  }

  private async performLoad(): Promise<VoiceSource> {
    // Without an audio context there is nothing to load into. Not an error: the
    // caller may simply not have started audio yet, and playback methods will
    // build what they need when it does.
    if (!this.engine.isStarted()) return 'idle';

    // The synth first, always. It costs a millisecond and it guarantees that
    // anything asking for a note during the fetch gets sound instead of silence.
    this.ensureSynth();
    this.setSource('loading');

    const output = this.ensureOutput();
    if (output === null) {
      this.setSource('synth');
      return 'synth';
    }

    const urls = manifestUrls(this.manifest);
    const loaded = await this.tryLoadSampler(urls, output);

    if (loaded === null) {
      // No samples present. This is the expected state in a fresh checkout.
      this.assessment = assessPack(this.manifest, []);
      console.warn(`[SamplerBank] ${this.assessment.explanation}`);
      this.setSource('synth');
      return 'synth';
    }

    // Tone loads a Sampler's buffers as a set: reaching here means the pack is
    // present and decodable, so every requested name is accounted for.
    this.assessment = assessPack(this.manifest, this.manifest.noteNames);

    if (!this.assessment.usable) {
      console.warn(`[SamplerBank] ${this.assessment.explanation}`);
      loaded.dispose();
      this.setSource('synth');
      return 'synth';
    }

    this.sampler = loaded;
    this.setSource('sampled');
    return 'sampled';
  }

  /**
   * Attempts to build a loaded `Tone.Sampler`, or returns `null`.
   *
   * Tone reports a missing buffer by rejecting `Tone.loaded()` or by never
   * resolving, depending on the failure, so both are handled: a rejection and a
   * timeout both mean "no usable pack", and neither is allowed to escape as an
   * exception.
   */
  private async tryLoadSampler(
    urls: Record<string, string>,
    output: Tone.Gain
  ): Promise<Tone.Sampler | null> {
    // Held outside the promise so a rejected or timed-out load can still be
    // disposed; a half-built Sampler still owns decoded buffers.
    const built = await new Promise<Tone.Sampler | null>((resolve) => {
      let settled = false;

      const settle = (value: Tone.Sampler | null): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      // A stalled request must not leave the bank reporting `loading` forever.
      const timer = setTimeout(() => {
        settle(null);
      }, LOAD_TIMEOUT_MS);

      const candidate = new Tone.Sampler({
        urls,
        release: 1.1,
        curve: 'exponential',
        onload: () => {
          clearTimeout(timer);
          settle(candidate);
        },
        // A 404 for every sample is the normal state of a checkout with no sample
        // set, so this resolves rather than rejecting: the caller turns it into
        // one calm line, never an error the player sees.
        onerror: () => {
          clearTimeout(timer);
          candidate.dispose();
          settle(null);
        },
      });
    });

    if (built === null) return null;

    built.volume.value = -6;
    built.connect(output);
    return built;
  }

  /**
   * Kicks off loading without awaiting it.
   *
   * For callers that want samples warmed up but must not be delayed — opening
   * the settings screen, or entering a drill in app-voiced mode.
   */
  preload(): void {
    void this.load();
  }

  /* ---------------------------------------------------------------------- */
  /* Playback                                                               */
  /* ---------------------------------------------------------------------- */

  /**
   * The voice to play right now.
   *
   * Prefers the sampler, falls back to the synth, and builds the synth on demand
   * so the very first note of a session is never dropped waiting for a load.
   */
  private voice(): Tone.Sampler | Tone.PolySynth<Tone.FMSynth> | null {
    if (!this.engine.isStarted()) return null;
    if (this.sampler !== null) return this.sampler;
    return this.ensureSynth();
  }

  /**
   * Voices a note immediately and holds it until `releaseNote`.
   *
   * This is the app-voiced path for live playing, so it does exactly one thing:
   * trigger now. No scheduling, no lookahead, no awaiting a load — anything that
   * delays this is felt directly as latency by a player who has chosen to let the
   * app make their sound.
   */
  attack(note: MidiNote, velocity = 80, time?: number): void {
    const voice = this.voice();
    if (voice === null) return;

    this.sounding.add(note);
    voice.triggerAttack(
      Tone.Frequency(note, 'midi').toFrequency(),
      time ?? Tone.now(),
      normaliseVelocity(velocity)
    );
  }

  /** Releases a held note. Silently ignores a note that is not sounding. */
  releaseNote(note: MidiNote, time?: number): void {
    if (!this.sounding.delete(note)) return;

    const voice = this.voice();
    if (voice === null) return;
    voice.triggerRelease(Tone.Frequency(note, 'midi').toFrequency(), time ?? Tone.now());
  }

  /** Plays a note of a fixed length. For demos, ghosts and ear training. */
  playNote(note: MidiNote, durationSeconds = DEFAULT_NOTE_SECONDS, velocity = 80, time?: number): void {
    const voice = this.voice();
    if (voice === null) return;

    voice.triggerAttackRelease(
      Tone.Frequency(note, 'midi').toFrequency(),
      durationSeconds,
      time ?? Tone.now(),
      normaliseVelocity(velocity)
    );
  }

  /** Plays several notes at once, for a chord demo. */
  playChord(
    notes: readonly MidiNote[],
    durationSeconds = DEFAULT_NOTE_SECONDS,
    velocity = 80,
    time?: number
  ): void {
    if (notes.length === 0) return;
    const voice = this.voice();
    if (voice === null) return;

    voice.triggerAttackRelease(
      notes.map((n) => Tone.Frequency(n, 'midi').toFrequency()),
      durationSeconds,
      time ?? Tone.now(),
      normaliseVelocity(velocity)
    );
  }

  /**
   * Plays a sequence of timed notes, for a demo or a ghost replay.
   *
   * Times are milliseconds from now, matching the timeline the rest of the app
   * uses, and are scheduled on the audio clock rather than with timers so a
   * ghost stays in step with the lane it is drawn in.
   */
  playSequence(
    notes: readonly { note: MidiNote; timeMs: number; durationMs?: number; velocity?: number }[],
    startTime?: number
  ): void {
    const voice = this.voice();
    if (voice === null) return;

    const base = startTime ?? Tone.now() + 0.05;
    for (const item of notes) {
      voice.triggerAttackRelease(
        Tone.Frequency(item.note, 'midi').toFrequency(),
        (item.durationMs ?? DEFAULT_NOTE_SECONDS * 1000) / 1000,
        base + item.timeMs / 1000,
        normaliseVelocity(item.velocity ?? 80)
      );
    }
  }

  /**
   * Releases everything.
   *
   * Called when app-voiced mode is switched off mid-phrase or a device
   * disconnects. Without it, whatever was held when the mode changed would drone
   * until the app closed.
   */
  releaseAll(): void {
    const notes = [...this.sounding];
    this.sounding.clear();
    if (!this.engine.isStarted()) return;

    const voice = this.voice();
    if (voice === null) return;

    if (voice instanceof Tone.Sampler) {
      voice.releaseAll(Tone.now());
      return;
    }
    for (const note of notes) {
      voice.triggerRelease(Tone.Frequency(note, 'midi').toFrequency(), Tone.now());
    }
  }

  setVolume(gain: number): void {
    this.output?.gain.rampTo(Math.min(1, Math.max(0, gain)), 0.05);
  }

  /** Tears everything down. Safe when audio never started. */
  dispose(): void {
    this.sounding.clear();
    this.sampler?.dispose();
    this.synth?.dispose();
    this.output?.dispose();
    this.reverb?.dispose();

    this.sampler = null;
    this.synth = null;
    this.output = null;
    this.reverb = null;
    this.loadPromise = null;
    this.assessment = null;
    this.setSource('idle');
    this.listeners.clear();
  }
}

/**
 * MIDI velocity (0–127) to Tone's normalised gain (0–1).
 *
 * Floored just above zero: a velocity-0 note-on is a note-off by convention and
 * the MIDI layer converts it before events reach here, so a zero arriving at this
 * point is a bug elsewhere. Voicing it inaudibly is friendlier than throwing.
 */
function normaliseVelocity(velocity: number): number {
  return Math.min(1, Math.max(0.01, velocity / 127));
}
