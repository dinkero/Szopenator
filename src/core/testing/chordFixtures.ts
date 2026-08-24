/**
 * Shared fixtures for chord timelines and chord performances.
 *
 * Three agents are about to write tests against polyphonic material, and the
 * adversarial cases that matter — a rolled chord, an octave error, a note held
 * over from the previous chord — are fiddly to construct by hand and easy to
 * construct *slightly differently*. Three subtly different ideas of "a rolled
 * chord" would mean three tests that pass while disagreeing about what the
 * scorer promises.
 *
 * So the performances live here, named, once. `perfect` is the reference every
 * other case is a deviation from.
 *
 * Not a test file: it exports fixtures and no assertions, so it is imported
 * rather than run.
 *
 * Pure, like everything under `core/`: these are plain event lists on a
 * millisecond axis starting at zero. No clock is read.
 */

import { buildChord, chordSymbol, type ChordQuality, type ChordSpec } from '../theory/chord';
import type { MidiNote, PitchClass } from '../theory/pitch';
import { pitchClassOf } from '../theory/pitch';
import { noteOn, noteOff, sustain, type MidiEvent } from '../scoring/events';
import {
  buildChordTimeline,
  type ChordTimeline,
  type NoteTimeline,
} from '../exercise/timeline';

/** Tempo the fixtures use. 80 bpm puts one chord per beat 750 ms apart. */
export const FIXTURE_BPM = 80;

/** Beats each fixture chord lasts. */
export const FIXTURE_BEATS_PER_CHORD = 1;

/** Velocity a "perfectly even" fixture performance uses throughout. */
export const FIXTURE_VELOCITY = 80;

/**
 * A ii–V–I in C, voiced from middle C: Dm7, G7, Cmaj7.
 *
 * The canonical progression of the material, and the one a battle phase is most
 * likely to demand. Spelled with flats, matching the book's convention for the
 * blues and jazz vocabulary.
 */
export function iiVIinC(): { readonly notes: readonly MidiNote[]; readonly symbol: string }[] {
  const specs: readonly { root: MidiNote; quality: ChordQuality }[] = [
    { root: 62, quality: 'minor7' },
    { root: 67, quality: 'dominant7' },
    { root: 60, quality: 'major7' },
  ];

  return specs.map(({ root, quality }) => {
    const chord = buildChord(root, { quality, inversion: 0, spelling: 'flat' });
    return { notes: chord.notes, symbol: chord.symbol };
  });
}

/** Four root-position C major triads — the simplest polyphonic fixture. */
export function fourCMajorTriads(): {
  readonly notes: readonly MidiNote[];
  readonly symbol: string;
}[] {
  const chord = buildChord(60, { quality: 'major', inversion: 0, spelling: 'sharp' });
  return Array.from({ length: 4 }, () => ({ notes: chord.notes, symbol: chord.symbol }));
}

/** A chord timeline over the given chords, with no count-off. */
export function chordTimeline(
  chords: readonly { readonly notes: readonly MidiNote[]; readonly symbol: string }[],
  countOffBeats = 0
): ChordTimeline {
  return buildChordTimeline({
    chords,
    bpm: FIXTURE_BPM,
    beatsPerChord: FIXTURE_BEATS_PER_CHORD,
    countOffBeats,
  });
}

/** A `ChordSpec` for a root pitch class and quality, spelled with flats. */
export function spec(root: PitchClass, quality: ChordQuality, bass?: PitchClass): ChordSpec {
  return {
    root: pitchClassOf(root),
    quality,
    inversion: 0,
    spelling: 'flat',
    ...(bass === undefined ? {} : { bass }),
  };
}

/** The display symbol for a spec, so tests never hand-write one. */
export function symbolFor(target: ChordSpec): string {
  return chordSymbol(target);
}

export interface PerformanceOptions {
  /** Added to every onset. Positive is late. */
  readonly offsetMs?: number;
  /** Velocity for every note. */
  readonly velocity?: number;
  /** Emit note-offs as well as note-ons. */
  readonly withReleases?: boolean;
}

/**
 * A flawless performance of a chord timeline.
 *
 * Every note of every chord lands exactly on its expected onset with identical
 * velocity. This is the reference case, and the one that exposed why the
 * ungrouped evenness measure could not describe chords: it is as good as a chord
 * performance can possibly be, and the ungrouped measure scores it zero.
 */
export function perfectChordPerformance(
  timeline: NoteTimeline,
  options: PerformanceOptions = {}
): MidiEvent[] {
  const offset = options.offsetMs ?? 0;
  const velocity = options.velocity ?? FIXTURE_VELOCITY;

  const events: MidiEvent[] = [];
  for (const note of timeline.notes) {
    events.push(noteOn(note.note, note.timeMs + offset, velocity));
    if (options.withReleases === true) {
      events.push(noteOff(note.note, note.timeMs + offset + note.durationMs));
    }
  }
  return sorted(events);
}

/**
 * A rolled chord: the notes of each group arrive spread over `spreadMs`.
 *
 * Ascending from the lowest note, which is how a roll is actually played. Every
 * note still lands within the chord match window, so this is a *timing* case and
 * not an accuracy one — the point is that the notes are all there and the
 * simultaneity is not.
 */
export function rolledChordPerformance(
  timeline: NoteTimeline,
  spreadMs: number,
  options: PerformanceOptions = {}
): MidiEvent[] {
  const offset = options.offsetMs ?? 0;
  const velocity = options.velocity ?? FIXTURE_VELOCITY;

  const events: MidiEvent[] = [];
  for (const group of timeline.groups) {
    // Divided by the gaps, not by the notes, so `spreadMs` is the distance
    // between the first and last note rather than something slightly larger.
    const gaps = Math.max(1, group.notes.length - 1);
    const step = spreadMs / gaps;
    group.notes.forEach((note, i) => {
      events.push(noteOn(note, group.timeMs + offset + i * step, velocity));
    });
  }
  return sorted(events);
}

/**
 * A chord played as an arpeggio: the notes spread across the whole chord's
 * duration rather than landing together.
 *
 * Distinct from a roll, and it has to be scored differently: a roll is a chord
 * played imprecisely, while an arpeggio is a different musical gesture whose
 * later notes fall outside the match window entirely and are genuinely late.
 */
export function arpeggiatedChordPerformance(
  timeline: NoteTimeline,
  options: PerformanceOptions = {}
): MidiEvent[] {
  const offset = options.offsetMs ?? 0;
  const velocity = options.velocity ?? FIXTURE_VELOCITY;
  const chordMs = timeline.msPerNote;

  const events: MidiEvent[] = [];
  for (const group of timeline.groups) {
    const step = chordMs / Math.max(1, group.notes.length);
    group.notes.forEach((note, i) => {
      events.push(noteOn(note, group.timeMs + offset + i * step, velocity));
    });
  }
  return sorted(events);
}

/**
 * A performance with one extra note added to every chord.
 *
 * `semitonesAboveTop` puts it above the voicing, where a stray finger lands.
 * Extra notes cost combo and show as ghosts; they must not reduce accuracy,
 * which counts expected notes found.
 */
export function chordPerformanceWithExtras(
  timeline: NoteTimeline,
  semitonesAboveTop = 2,
  options: PerformanceOptions = {}
): MidiEvent[] {
  const offset = options.offsetMs ?? 0;
  const velocity = options.velocity ?? FIXTURE_VELOCITY;

  const events = perfectChordPerformance(timeline, options);
  for (const group of timeline.groups) {
    const top = Math.max(...group.notes);
    events.push(noteOn(top + semitonesAboveTop, group.timeMs + offset, velocity));
  }
  return sorted(events);
}

/**
 * A performance with one chord tone left out of every chord.
 *
 * Omits the second-lowest note, which for a root-position voicing is the third
 * — the tone that carries the chord's quality, and the most consequential one to
 * drop.
 */
export function chordPerformanceOmittingThird(
  timeline: NoteTimeline,
  options: PerformanceOptions = {}
): MidiEvent[] {
  const offset = options.offsetMs ?? 0;
  const velocity = options.velocity ?? FIXTURE_VELOCITY;

  const events: MidiEvent[] = [];
  for (const group of timeline.groups) {
    group.notes.forEach((note, i) => {
      if (i === 1) return;
      events.push(noteOn(note, group.timeMs + offset, velocity));
    });
  }
  return sorted(events);
}

/**
 * A performance where every chord is voiced an octave too high.
 *
 * An octave error is a genuinely wrong note, not a near miss: the matcher
 * compares exact pitch, not pitch class. This fixture exists to keep that honest
 * reading pinned — a chord drill that started matching by pitch class would tell
 * a player they had played something they had not.
 */
export function chordPerformanceOctaveUp(
  timeline: NoteTimeline,
  options: PerformanceOptions = {}
): MidiEvent[] {
  const offset = options.offsetMs ?? 0;
  const velocity = options.velocity ?? FIXTURE_VELOCITY;

  return sorted(
    timeline.notes.map((note) => noteOn(note.note + 12, note.timeMs + offset, velocity))
  );
}

/**
 * A performance where common tones are held rather than re-struck.
 *
 * The commonest real chord-progression habit, and the interesting case for a
 * scorer that grades attacks: the held pitch is still sounding, but there is no
 * note-on for it in the following chord, so the expected note is genuinely
 * missed. That is the honest reading — a held note has no attack — and it is
 * worth pinning, because "the note is audible, so count it" is a tempting and
 * wrong generosity.
 *
 * Holds *common tones* specifically, not simply the top note. Holding a note the
 * next chord does not contain would produce no skip at all in a progression like
 * Dm7-G7 (which shares nothing), and the fixture would silently assert nothing.
 *
 * Returns the events plus the count of notes actually held, so a test can assert
 * against what the fixture really did rather than against an assumed number.
 */
export function chordPerformanceWithHeldOver(
  timeline: NoteTimeline,
  options: PerformanceOptions = {}
): { readonly events: MidiEvent[]; readonly heldCount: number } {
  const offset = options.offsetMs ?? 0;
  const velocity = options.velocity ?? FIXTURE_VELOCITY;

  const events: MidiEvent[] = [];
  let previous: readonly MidiNote[] = [];
  let heldCount = 0;

  for (const group of timeline.groups) {
    for (const note of group.notes) {
      if (previous.includes(note)) {
        heldCount += 1;
        continue;
      }
      events.push(noteOn(note, group.timeMs + offset, velocity));
    }
    previous = group.notes;
  }

  return { events: sorted(events), heldCount };
}

/**
 * A progression with common tones between every adjacent pair.
 *
 * G7 -> Cmaj7 shares G and B; Cmaj7 -> Am7 shares C, E and G. Needed because the
 * held-note case is only exercised when there is something to hold, and the
 * plain ii-V-I in root position shares nothing between its first two chords.
 */
export function commonToneProgression(): {
  readonly notes: readonly MidiNote[];
  readonly symbol: string;
}[] {
  const specs: readonly { root: MidiNote; quality: ChordQuality }[] = [
    { root: 67, quality: 'dominant7' },
    { root: 60, quality: 'major7' },
    { root: 57, quality: 'minor7' },
    { root: 60, quality: 'major7' },
  ];

  return specs.map(({ root, quality }) => {
    const chord = buildChord(root, { quality, inversion: 0, spelling: 'flat' });
    return { notes: chord.notes, symbol: chord.symbol };
  });
}

/**
 * A perfect performance with the sustain pedal down throughout.
 *
 * Sustain blurs release, not attack, so the pedal must make no difference to any
 * score at all. That is the assertion; this fixture is how it gets made.
 */
export function chordPerformanceWithSustain(
  timeline: NoteTimeline,
  options: PerformanceOptions = {}
): MidiEvent[] {
  const events = perfectChordPerformance(timeline, options);
  const last = events.at(-1);
  return sorted([
    sustain(true, -1),
    ...events,
    sustain(false, (last?.time ?? 0) + 1),
  ]);
}

/** No input at all: the player did not play. A legitimate case, not an error. */
export function emptyPerformance(): MidiEvent[] {
  return [];
}

/** Events in time order, which is what every consumer expects. */
function sorted(events: readonly MidiEvent[]): MidiEvent[] {
  return [...events].sort((a, b) => a.time - b.time);
}
