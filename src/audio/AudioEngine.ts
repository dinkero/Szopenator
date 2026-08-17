/**
 * Tone.js transport, master bus and latency reporting.
 *
 * **Hybrid is the default sound mode**, and it is the single most important
 * audio decision in the app: the piano voices the player's own notes
 * acoustically, at zero latency, while this engine supplies only the metronome,
 * backing layers, demos and SFX. Nothing the player presses is routed through
 * an output buffer, so no amount of system latency can make their own playing
 * feel mushy.
 *
 * The master chain is a light bus compressor into a limiter. Four adaptive
 * stems, a metronome and a burst of SFX can all land on the same beat at a
 * combo tier change; without a limiter that stacks straight into clipping, and
 * a crackle at the exact moment the game is congratulating you is the worst
 * possible time for one.
 *
 * Everything is created lazily on `start()`, because browsers require a user
 * gesture before an AudioContext may run. Constructing Tone nodes at module
 * load would produce a suspended context and silent first session.
 */

import * as Tone from 'tone';

export type SoundMode =
  /** The piano voices the player; the app supplies everything else. Default. */
  | 'hybrid'
  /** The app voices the player's notes too. Needs the Phase 2 calibration wizard. */
  | 'appVoiced';

export interface LatencyReport {
  /** Output buffer latency reported by the browser, in milliseconds. */
  readonly baseLatencyMs: number;
  /** Additional device/driver latency, in milliseconds. Often 0 on macOS. */
  readonly outputLatencyMs: number;
  /** The sum — what a note voiced by the app would cost. */
  readonly totalMs: number;
  readonly sampleRate: number;
  /** Plain-language verdict for the settings screen. */
  readonly verdict: string;
}

/**
 * Turns a latency figure into an honest, non-technical verdict.
 *
 * Exported and pure so it can be tested. The thresholds come from the plan's
 * calibration wizard: around 15 ms feels tight, around 50 ms does not.
 */
export function latencyVerdict(totalMs: number): string {
  if (totalMs <= 20) return `~${Math.round(totalMs)} ms — feels tight. App-voiced notes are fine.`;
  if (totalMs <= 35) {
    return `~${Math.round(totalMs)} ms — playable, but your piano's own sound will feel better.`;
  }
  return `~${Math.round(totalMs)} ms — keep your piano's audio on; that is what hybrid mode is for.`;
}

export class AudioEngine {
  private started = false;
  private soundMode: SoundMode = 'hybrid';

  /** Master input node. Every voice in the app connects here, never to the destination. */
  private masterBus: Tone.Gain | null = null;
  private compressor: Tone.Compressor | null = null;
  private limiter: Tone.Limiter | null = null;

  /** Separate sub-buses so music and effects can be balanced independently. */
  private musicBus: Tone.Gain | null = null;
  private sfxBus: Tone.Gain | null = null;

  /**
   * Boots the audio context and builds the master chain.
   *
   * Must be called from a user gesture. Idempotent, so every button in the app
   * can safely call it without tracking whether audio is already running.
   */
  async start(): Promise<void> {
    if (this.started) {
      // The context can be suspended again by the OS (sleep, audio device
      // change); resuming is cheap and prevents a silent session.
      if (Tone.getContext().state !== 'running') await Tone.start();
      return;
    }

    await Tone.start();

    // Bus compression first, then the limiter as the last thing before the
    // speakers. The compressor glues the stems together; the limiter is a
    // safety net that guarantees no overshoot.
    const limiter = new Tone.Limiter(-1).toDestination();
    const compressor = new Tone.Compressor({
      threshold: -18,
      ratio: 3,
      attack: 0.005,
      release: 0.12,
    }).connect(limiter);

    const masterBus = new Tone.Gain(0.9).connect(compressor);
    const musicBus = new Tone.Gain(0.7).connect(masterBus);
    const sfxBus = new Tone.Gain(0.85).connect(masterBus);

    this.limiter = limiter;
    this.compressor = compressor;
    this.masterBus = masterBus;
    this.musicBus = musicBus;
    this.sfxBus = sfxBus;

    this.started = true;
  }

  isStarted(): boolean {
    return this.started;
  }

  /** Bus for adaptive music and the metronome. */
  getMusicBus(): Tone.Gain {
    if (this.musicBus === null) throw new Error('AudioEngine.start() must be awaited first');
    return this.musicBus;
  }

  /** Bus for one-shot sound effects. */
  getSfxBus(): Tone.Gain {
    if (this.sfxBus === null) throw new Error('AudioEngine.start() must be awaited first');
    return this.sfxBus;
  }

  getTransport(): ReturnType<typeof Tone.getTransport> {
    return Tone.getTransport();
  }

  /** Audio-context time in seconds. Scheduling reference for sample-accurate events. */
  now(): number {
    return Tone.now();
  }

  setBpm(bpm: number): void {
    if (!this.started) return;
    Tone.getTransport().bpm.value = bpm;
  }

  getBpm(): number {
    if (!this.started) return 120;
    return Tone.getTransport().bpm.value;
  }

  /** Starts the transport clock. */
  startTransport(atTime?: number): void {
    if (!this.started) return;
    Tone.getTransport().start(atTime);
  }

  /**
   * Stops the transport and rewinds it, so the next attempt starts from bar 1.
   *
   * Guarded on `started`, like every transport method here: Tone creates its
   * global context lazily, so touching the transport before audio has started
   * would instantiate an AudioContext outside a user gesture — and throws
   * outright in an environment with no Web Audio.
   */
  stopTransport(): void {
    if (!this.started) return;
    const transport = Tone.getTransport();
    transport.stop();
    transport.cancel(0);
    transport.position = 0;
  }

  pauseTransport(): void {
    if (!this.started) return;
    Tone.getTransport().pause();
  }

  setMasterVolume(gain: number): void {
    if (this.masterBus === null) return;
    // Ramped rather than set, because an instant gain change on a running
    // signal is an audible click.
    this.masterBus.gain.rampTo(Math.min(1, Math.max(0, gain)), 0.05);
  }

  setMusicVolume(gain: number): void {
    this.musicBus?.gain.rampTo(Math.min(1, Math.max(0, gain)), 0.05);
  }

  setSfxVolume(gain: number): void {
    this.sfxBus?.gain.rampTo(Math.min(1, Math.max(0, gain)), 0.05);
  }

  getSoundMode(): SoundMode {
    return this.soundMode;
  }

  /**
   * Switches sound mode.
   *
   * Note that `appVoiced` is only honest once the calibration wizard has run
   * (Phase 2). Until then hybrid remains the default and the recommended mode.
   */
  setSoundMode(mode: SoundMode): void {
    this.soundMode = mode;
  }

  /**
   * Reports measured output latency.
   *
   * This is the *output* half only. The full round trip also includes USB-MIDI
   * input latency, which the browser cannot report and which the tap-along
   * calibration wizard measures directly. Scoring uses the calibrated
   * `inputLatencyOffsetMs`, never this figure.
   */
  latency(): LatencyReport {
    const context = Tone.getContext();
    const raw = context.rawContext as unknown as {
      baseLatency?: number;
      outputLatency?: number;
      sampleRate?: number;
    };

    // Both properties are optional in the spec and absent in some contexts.
    const baseLatencyMs = (raw.baseLatency ?? 0) * 1000;
    const outputLatencyMs = (raw.outputLatency ?? 0) * 1000;
    const totalMs = baseLatencyMs + outputLatencyMs;

    return {
      baseLatencyMs,
      outputLatencyMs,
      totalMs,
      sampleRate: raw.sampleRate ?? context.sampleRate,
      verdict: latencyVerdict(totalMs),
    };
  }

  /** Tears the whole chain down. Safe to call when audio never started. */
  dispose(): void {
    if (!this.started) return;
    this.stopTransport();
    this.sfxBus?.dispose();
    this.musicBus?.dispose();
    this.masterBus?.dispose();
    this.compressor?.dispose();
    this.limiter?.dispose();

    this.sfxBus = null;
    this.musicBus = null;
    this.masterBus = null;
    this.compressor = null;
    this.limiter = null;
    this.started = false;
  }
}
