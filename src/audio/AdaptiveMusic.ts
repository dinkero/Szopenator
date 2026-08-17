/**
 * Combo-driven adaptive music.
 *
 * Four stems layer in as the combo climbs — hat at 10, bass at 25, arp at 50,
 * pad at 100 — and breaking the combo cuts the added stems on the next beat
 * with a filtered downsweep. That last detail is the point of the whole system:
 * loss is *heard* as the mix collapsing rather than as a number resetting, which
 * is a far more physical signal, especially for a player who thinks like a
 * producer.
 *
 * Stems are generated, never sampled. They follow the drill's key and tempo, so
 * the backing is always in the key being practised instead of clashing with it.
 *
 * The decision logic lives in `./stems` and is unit tested; this class only
 * turns those decisions into gain ramps and note events.
 */

import * as Tone from 'tone';
import { pitchClassOf, type PitchClass } from '../core/theory/pitch';
import type { AudioEngine } from './AudioEngine';
import { STEM_ORDER, activeStems, stemTransition, type StemName } from './stems';

/** How long a stem takes to fade in when its tier is reached. */
const FADE_IN_SECONDS = 0.35;

/** How long the cut takes when the combo breaks. Fast, but not a click. */
const CUT_SECONDS = 0.12;

interface Stem {
  readonly gain: Tone.Gain;
  /** Target gain when this stem is fully in. */
  readonly level: number;
  dispose: () => void;
}

export class AdaptiveMusic {
  private readonly engine: AudioEngine;

  private stems = new Map<StemName, Stem>();
  private masterFilter: Tone.Filter | null = null;
  private busGain: Tone.Gain | null = null;

  private loops: Tone.Loop[] = [];
  private currentCombo = 0;
  private tonic: PitchClass = 0;
  private running = false;
  private enabled = true;

  constructor(engine: AudioEngine) {
    this.engine = engine;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.stop();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Builds the stems in a given key.
   *
   * The key is taken from the drill so the backing agrees with what the player
   * is practising — a C-major arp under an F-major scale would actively teach
   * the wrong ear.
   */
  init(tonic: PitchClass): void {
    this.dispose();
    this.tonic = pitchClassOf(tonic);

    const bus = this.engine.getMusicBus();

    // One filter across all stems. Sweeping this is what makes a combo break
    // sound like the mix being pulled rather than tracks simply muting.
    this.masterFilter = new Tone.Filter({ type: 'lowpass', frequency: 18_000, Q: 0.6 }).connect(
      bus
    );
    this.busGain = new Tone.Gain(1).connect(this.masterFilter);

    this.stems.set('hat', this.buildHat());
    this.stems.set('bass', this.buildBass());
    this.stems.set('arp', this.buildArp());
    this.stems.set('pad', this.buildPad());
  }

  private target(): Tone.Gain {
    if (this.busGain === null) throw new Error('AdaptiveMusic.init() must be called first');
    return this.busGain;
  }

  /** Closed hat: sixteenth-note filtered noise. The first thing to arrive. */
  private buildHat(): Stem {
    const gain = new Tone.Gain(0).connect(this.target());
    const filter = new Tone.Filter({ type: 'highpass', frequency: 7000 }).connect(gain);
    const synth = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.02, sustain: 0, release: 0.01 },
    }).connect(filter);
    synth.volume.value = -18;

    const loop = new Tone.Loop((time) => {
      synth.triggerAttackRelease(0.015, time);
    }, '16n');
    this.loops.push(loop);

    return {
      gain,
      level: 0.5,
      dispose: () => {
        loop.dispose();
        synth.dispose();
        filter.dispose();
        gain.dispose();
      },
    };
  }

  /** Bass: root and fifth on the beat, in the drill's key. */
  private buildBass(): Stem {
    const gain = new Tone.Gain(0).connect(this.target());
    const synth = new Tone.Synth({
      oscillator: { type: 'fmsquare', modulationType: 'sine', harmonicity: 0.5 },
      envelope: { attack: 0.005, decay: 0.18, sustain: 0.1, release: 0.15 },
    }).connect(gain);
    synth.volume.value = -12;

    // Root, root, fifth, root — a plain, unobtrusive pattern that supports the
    // scale without competing with it for attention.
    const degrees = [0, 0, 7, 0];
    let step = 0;

    const loop = new Tone.Loop((time) => {
      const degree = degrees[step % degrees.length] ?? 0;
      const midi = 36 + this.tonic + degree;
      synth.triggerAttackRelease(Tone.Frequency(midi, 'midi').toFrequency(), '8n', time);
      step += 1;
    }, '4n');
    this.loops.push(loop);

    return {
      gain,
      level: 0.55,
      dispose: () => {
        loop.dispose();
        synth.dispose();
        gain.dispose();
      },
    };
  }

  /** Arp: eighth-note triad figure, an octave above the bass. */
  private buildArp(): Stem {
    const gain = new Tone.Gain(0).connect(this.target());
    const delay = new Tone.FeedbackDelay({ delayTime: '8n', feedback: 0.28, wet: 0.25 }).connect(
      gain
    );
    const synth = new Tone.Synth({
      oscillator: { type: 'sawtooth' },
      envelope: { attack: 0.005, decay: 0.1, sustain: 0.05, release: 0.1 },
    }).connect(delay);
    synth.volume.value = -20;

    // Major triad plus the octave: unambiguously the key being practised.
    const degrees = [0, 4, 7, 12, 7, 4];
    let step = 0;

    const loop = new Tone.Loop((time) => {
      const degree = degrees[step % degrees.length] ?? 0;
      const midi = 60 + this.tonic + degree;
      synth.triggerAttackRelease(Tone.Frequency(midi, 'midi').toFrequency(), '16n', time);
      step += 1;
    }, '8n');
    this.loops.push(loop);

    return {
      gain,
      level: 0.4,
      dispose: () => {
        loop.dispose();
        synth.dispose();
        delay.dispose();
        gain.dispose();
      },
    };
  }

  /** Pad: sustained triad. Arrives only at a 100 combo, so it should feel like an event. */
  private buildPad(): Stem {
    const gain = new Tone.Gain(0).connect(this.target());
    const reverb = new Tone.Reverb({ decay: 4, wet: 0.4 }).connect(gain);
    const synth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'fatsawtooth', count: 3, spread: 40 },
      envelope: { attack: 0.8, decay: 0.4, sustain: 0.8, release: 2 },
    }).connect(reverb);
    synth.volume.value = -26;

    const loop = new Tone.Loop((time) => {
      const root = 48 + this.tonic;
      synth.triggerAttackRelease(
        [root, root + 4, root + 7, root + 12].map((m) =>
          Tone.Frequency(m, 'midi').toFrequency()
        ),
        '1m',
        time
      );
    }, '1m');
    this.loops.push(loop);

    return {
      gain,
      level: 0.35,
      dispose: () => {
        loop.dispose();
        synth.dispose();
        reverb.dispose();
        gain.dispose();
      },
    };
  }

  /** Starts every loop. Stems stay silent until their combo tier is reached. */
  start(startTime?: number): void {
    if (!this.enabled || this.stems.size === 0) return;
    this.running = true;
    this.currentCombo = 0;

    for (const loop of this.loops) loop.start(startTime ?? 0);
    for (const stem of this.stems.values()) stem.gain.gain.value = 0;

    this.masterFilter?.frequency.cancelScheduledValues(Tone.now());
    this.masterFilter?.frequency.setValueAtTime(18_000, Tone.now());
  }

  /**
   * Updates the layering for a new combo value.
   *
   * Called on every hit, so it must be cheap and must do nothing when the tier
   * has not changed — ramping a gain to its current value on every sixteenth
   * note would thrash the audio thread for no audible benefit.
   */
  setCombo(combo: number): void {
    if (!this.running) return;

    const transition = stemTransition(this.currentCombo, combo);
    this.currentCombo = combo;

    if (transition.enter.length === 0 && transition.exit.length === 0) return;

    for (const name of transition.enter) {
      const stem = this.stems.get(name);
      stem?.gain.gain.rampTo(stem.level, FADE_IN_SECONDS);
    }

    for (const name of transition.exit) {
      this.stems.get(name)?.gain.gain.rampTo(0, CUT_SECONDS);
    }

    if (transition.isBreak) this.downsweep();
  }

  /**
   * The loss signal: a fast filter sweep down and back.
   *
   * Applied across the whole music bus so the remaining layers audibly duck and
   * recover, which reads as the mix reacting rather than a sound effect being
   * played over the top.
   */
  private downsweep(): void {
    const filter = this.masterFilter;
    if (filter === null) return;

    const now = Tone.now();
    filter.frequency.cancelScheduledValues(now);
    filter.frequency.setValueAtTime(18_000, now);
    filter.frequency.exponentialRampToValueAtTime(400, now + 0.18);
    filter.frequency.exponentialRampToValueAtTime(18_000, now + 1.1);
  }

  /** Stems currently audible, for the HUD's layer indicator. */
  activeStemNames(): readonly StemName[] {
    return activeStems(this.currentCombo);
  }

  stop(): void {
    this.running = false;
    for (const loop of this.loops) loop.stop();
    for (const stem of this.stems.values()) stem.gain.gain.rampTo(0, CUT_SECONDS);
  }

  dispose(): void {
    this.stop();
    for (const loop of this.loops) loop.dispose();
    this.loops = [];

    for (const name of STEM_ORDER) this.stems.get(name)?.dispose();
    this.stems = new Map();

    this.masterFilter?.dispose();
    this.busGain?.dispose();
    this.masterFilter = null;
    this.busGain = null;
  }
}
