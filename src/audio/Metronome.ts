/**
 * Sample-accurate metronome and count-off.
 *
 * Timing is scheduled against the audio clock, not `setTimeout`. A click driven
 * by a JavaScript timer drifts and jitters by tens of milliseconds under render
 * load — which is the same order as the entire "perfect" scoring window, so a
 * timer-driven click would make the player fight the game's own instability.
 *
 * The click is synthesised rather than sampled: two short filtered noise bursts,
 * one brighter for the downbeat. No asset to load, no first-play stall, and it
 * cuts through a piano in a room.
 */

import * as Tone from 'tone';
import type { AudioEngine } from './AudioEngine';

export interface CountOffOptions {
  readonly beats: number;
  readonly bpm: number;
  /** Audio-context time for beat 1. Defaults to a moment from now. */
  readonly startTime?: number;
  /** Called on each beat, for the on-screen count-off digits. */
  readonly onBeat?: (beat: number, isDownbeat: boolean) => void;
}

export class Metronome {
  private readonly engine: AudioEngine;

  private accentSynth: Tone.NoiseSynth | null = null;
  private beatSynth: Tone.NoiseSynth | null = null;
  private accentFilter: Tone.Filter | null = null;
  private beatFilter: Tone.Filter | null = null;

  private scheduledIds: number[] = [];
  private enabled = true;

  constructor(engine: AudioEngine) {
    this.engine = engine;
  }

  /** Builds the click voices. Requires a started `AudioEngine`. */
  init(): void {
    if (this.accentSynth !== null) return;

    const bus = this.engine.getMusicBus();

    // Downbeat: brighter and a touch longer, so bar starts are unmistakable.
    this.accentFilter = new Tone.Filter({ type: 'bandpass', frequency: 2400, Q: 1.4 }).connect(bus);
    this.accentSynth = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.035, sustain: 0, release: 0.01 },
    }).connect(this.accentFilter);

    this.beatFilter = new Tone.Filter({ type: 'bandpass', frequency: 1500, Q: 1.6 }).connect(bus);
    this.beatSynth = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.022, sustain: 0, release: 0.01 },
    }).connect(this.beatFilter);

    this.accentSynth.volume.value = -6;
    this.beatSynth.volume.value = -13;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Fires one click at an absolute audio-context time.
   *
   * Scheduling ahead on the audio clock is what makes the click sample-accurate;
   * passing a time in the past would make Tone throw, so times are floored to
   * `now`.
   */
  click(time: number, isDownbeat = false): void {
    if (!this.enabled) return;
    this.init();

    const synth = isDownbeat ? this.accentSynth : this.beatSynth;
    if (synth === null) return;

    synth.triggerAttackRelease(isDownbeat ? 0.035 : 0.022, Math.max(time, Tone.now()));
  }

  /**
   * Schedules a count-off and resolves when the first note is due.
   *
   * The resolved time is the audio-context time of the downbeat *after* the
   * count-off, which is the anchor the whole attempt is timed from: the falling
   * lane, the scorer and the recorder all measure from this instant, so they
   * cannot disagree about where beat one is.
   */
  scheduleCountOff(options: CountOffOptions): { firstNoteTime: number; cancel: () => void } {
    this.init();

    const secondsPerBeat = 60 / options.bpm;
    // A short lead-in so the first click is scheduled in the future rather than
    // racing the current audio quantum.
    const start = options.startTime ?? Tone.now() + 0.12;

    for (let beat = 0; beat < options.beats; beat += 1) {
      const time = start + beat * secondsPerBeat;
      const isDownbeat = beat === 0;

      this.click(time, isDownbeat);

      if (options.onBeat) {
        const callback = options.onBeat;
        // Tone.Draw keeps the on-screen digit in step with the click it
        // belongs to instead of with whenever React happens to render.
        Tone.getDraw().schedule(() => {
          callback(beat + 1, isDownbeat);
        }, time);
      }
    }

    return {
      firstNoteTime: start + options.beats * secondsPerBeat,
      cancel: () => {
        this.stop();
      },
    };
  }

  /**
   * Schedules clicks on every beat for the duration of a drill.
   *
   * Scheduled up front rather than by a repeating callback, so a slow frame
   * cannot delay a click.
   */
  scheduleBeats(startTime: number, bpm: number, beats: number, beatsPerBar = 4): void {
    this.init();
    const secondsPerBeat = 60 / bpm;

    for (let beat = 0; beat < beats; beat += 1) {
      this.click(startTime + beat * secondsPerBeat, beat % beatsPerBar === 0);
    }
  }

  /**
   * Cancels anything scheduled.
   *
   * Does nothing when audio never started. Tone's global context is created
   * lazily on first use, so touching the transport or the draw scheduler before
   * then would instantiate one outside a user gesture — and in an environment
   * with no Web Audio at all (tests, or a locked-down browser) it throws.
   */
  stop(): void {
    const ids = this.scheduledIds;
    this.scheduledIds = [];

    if (!this.engine.isStarted()) return;

    const transport = this.engine.getTransport();
    for (const id of ids) transport.clear(id);
    Tone.getDraw().cancel();
  }

  dispose(): void {
    this.stop();
    this.accentSynth?.dispose();
    this.beatSynth?.dispose();
    this.accentFilter?.dispose();
    this.beatFilter?.dispose();
    this.accentSynth = null;
    this.beatSynth = null;
    this.accentFilter = null;
    this.beatFilter = null;
  }
}
