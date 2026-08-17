/**
 * Sound effects: hit, combo tier, break, level up, unlock.
 *
 * All synthesised in-app with Tone.js — no samples to load, so a hit can never
 * be late because an asset had not finished decoding. The feel rule is that
 * every hit gets an audio response within one frame, and the only reliable way
 * to guarantee that is for the voice to already exist.
 *
 * The palette is deliberately cyberpunk: FM stabs, filtered noise sweeps and sub
 * hits, rather than the marimba-and-chime vocabulary of a typical rhythm game.
 *
 * A note on hybrid mode: none of these voice the player's *notes*. The piano
 * does that acoustically. These are game feedback layered on top, which is why
 * they can be a few milliseconds late without the playing feeling mushy.
 */

import * as Tone from 'tone';
import type { AudioEngine } from './AudioEngine';
import type { TimingGrade } from '../core/scoring/scoring';

/** Pitch offsets that let the hit stab rise with the combo, in semitones. */
const HIT_STEPS = [0, 2, 4, 7, 9, 12] as const;

export class Sfx {
  private readonly engine: AudioEngine;

  private hitSynth: Tone.FMSynth | null = null;
  private noiseSynth: Tone.NoiseSynth | null = null;
  private subSynth: Tone.MembraneSynth | null = null;
  private sweepFilter: Tone.Filter | null = null;
  private chordSynth: Tone.PolySynth | null = null;

  private enabled = true;

  constructor(engine: AudioEngine) {
    this.engine = engine;
  }

  init(): void {
    if (this.hitSynth !== null) return;
    const bus = this.engine.getSfxBus();

    // Short FM stab: the per-note hit. Kept very short so a sixteenth-note run
    // does not turn into a wash of overlapping tails.
    this.hitSynth = new Tone.FMSynth({
      harmonicity: 2.5,
      modulationIndex: 6,
      oscillator: { type: 'sine' },
      envelope: { attack: 0.001, decay: 0.06, sustain: 0, release: 0.03 },
      modulation: { type: 'square' },
      modulationEnvelope: { attack: 0.001, decay: 0.04, sustain: 0, release: 0.01 },
    }).connect(bus);
    this.hitSynth.volume.value = -16;

    // Filtered noise, used for sweeps: tier-up rises, combo break falls.
    this.sweepFilter = new Tone.Filter({ type: 'bandpass', frequency: 800, Q: 2.5 }).connect(bus);
    this.noiseSynth = new Tone.NoiseSynth({
      noise: { type: 'pink' },
      envelope: { attack: 0.01, decay: 0.4, sustain: 0, release: 0.1 },
    }).connect(this.sweepFilter);
    this.noiseSynth.volume.value = -20;

    // Sub hit for weight on tier changes and level ups.
    this.subSynth = new Tone.MembraneSynth({
      pitchDecay: 0.05,
      octaves: 4,
      envelope: { attack: 0.001, decay: 0.35, sustain: 0, release: 0.1 },
    }).connect(bus);
    this.subSynth.volume.value = -14;

    // Polyphonic voice for the celebratory chords.
    this.chordSynth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'fatsawtooth', count: 2, spread: 24 },
      envelope: { attack: 0.01, decay: 0.3, sustain: 0.25, release: 0.8 },
    }).connect(bus);
    this.chordSynth.volume.value = -22;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  private ready(): boolean {
    if (!this.enabled) return false;
    if (!this.engine.isStarted()) return false;
    this.init();
    return true;
  }

  /**
   * Per-note hit.
   *
   * Pitch rises with the combo so a long clean run audibly climbs, and the
   * timing grade sets the brightness — a `good` hit is duller than a `perfect`
   * one, giving immediate feedback without a word of text.
   */
  hit(timing: TimingGrade, combo = 0): void {
    if (!this.ready()) return;
    const synth = this.hitSynth;
    if (synth === null || timing === 'miss') return;

    const step = HIT_STEPS[Math.min(HIT_STEPS.length - 1, Math.floor(combo / 8))] ?? 0;
    const base = timing === 'perfect' ? 72 : timing === 'great' ? 67 : 60;

    synth.volume.value = timing === 'perfect' ? -14 : timing === 'great' ? -17 : -21;
    synth.triggerAttackRelease(Tone.Frequency(base + step, 'midi').toFrequency(), 0.04);
  }

  /** A note the player missed. Deliberately soft: feedback, not punishment. */
  miss(): void {
    if (!this.ready()) return;
    const noise = this.noiseSynth;
    const filter = this.sweepFilter;
    if (noise === null || filter === null) return;

    filter.frequency.cancelScheduledValues(Tone.now());
    filter.frequency.setValueAtTime(500, Tone.now());
    noise.volume.value = -28;
    noise.triggerAttackRelease(0.06);
  }

  /** Combo tier reached: a rising sweep plus a sub hit for weight. */
  comboTier(tier: number): void {
    if (!this.ready()) return;
    const noise = this.noiseSynth;
    const filter = this.sweepFilter;
    if (noise === null || filter === null) return;

    const now = Tone.now();
    filter.frequency.cancelScheduledValues(now);
    filter.frequency.setValueAtTime(400, now);
    filter.frequency.exponentialRampToValueAtTime(4500, now + 0.35);

    noise.volume.value = -18;
    noise.triggerAttackRelease(0.35, now);

    this.subSynth?.triggerAttackRelease(
      Tone.Frequency(36 + tier * 2, 'midi').toFrequency(),
      0.2,
      now
    );
  }

  /**
   * Combo broken: a filtered downsweep.
   *
   * The plan calls for a physical, mixer-brain-satisfying loss signal rather
   * than sound simply stopping. A falling filter sweep is exactly the gesture an
   * FL Studio user reads instantly as "the drop just got pulled".
   */
  comboBreak(): void {
    if (!this.ready()) return;
    const noise = this.noiseSynth;
    const filter = this.sweepFilter;
    if (noise === null || filter === null) return;

    const now = Tone.now();
    filter.frequency.cancelScheduledValues(now);
    filter.frequency.setValueAtTime(3200, now);
    filter.frequency.exponentialRampToValueAtTime(180, now + 0.5);

    noise.volume.value = -19;
    noise.triggerAttackRelease(0.5, now);
  }

  /** Level up: a bright major triad with a sub underneath. */
  levelUp(): void {
    if (!this.ready()) return;
    const now = Tone.now();
    this.chordSynth?.triggerAttackRelease(['C5', 'E5', 'G5', 'C6'], 0.9, now);
    this.subSynth?.triggerAttackRelease('C2', 0.4, now);
  }

  /** Unlock: a rising two-note figure, shorter than the level-up fanfare. */
  unlock(): void {
    if (!this.ready()) return;
    const now = Tone.now();
    this.chordSynth?.triggerAttackRelease(['G4', 'D5'], 0.25, now);
    this.chordSynth?.triggerAttackRelease(['C5', 'G5'], 0.5, now + 0.12);
  }

  /** New personal best: the biggest sound in the game. */
  personalBest(): void {
    if (!this.ready()) return;
    const now = Tone.now();
    this.chordSynth?.triggerAttackRelease(['C5', 'E5', 'G5'], 0.4, now);
    this.chordSynth?.triggerAttackRelease(['D5', 'F#5', 'A5'], 0.4, now + 0.16);
    this.chordSynth?.triggerAttackRelease(['E5', 'G#5', 'B5', 'E6'], 1.2, now + 0.32);
    this.subSynth?.triggerAttackRelease('C2', 0.5, now);
  }

  /** Count-off / UI confirm blip. */
  confirm(): void {
    if (!this.ready()) return;
    this.hitSynth?.triggerAttackRelease(Tone.Frequency(76, 'midi').toFrequency(), 0.05);
  }

  dispose(): void {
    this.hitSynth?.dispose();
    this.noiseSynth?.dispose();
    this.subSynth?.dispose();
    this.sweepFilter?.dispose();
    this.chordSynth?.dispose();
    this.hitSynth = null;
    this.noiseSynth = null;
    this.subSynth = null;
    this.sweepFilter = null;
    this.chordSynth = null;
  }
}
