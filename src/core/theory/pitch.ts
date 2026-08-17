/**
 * Pitch and MIDI note-number conversion.
 *
 * MIDI note numbers follow the Scientific Pitch Notation convention used by the
 * MIDI spec and by every DAW the player is likely to open: note 60 is C4
 * (middle C), and note 21 is A0 (the lowest key of an 88-key piano).
 *
 * Everything in this module is pure arithmetic on plain numbers. There is no
 * clock, no I/O, and no notion of "now".
 */

/** A MIDI note number, 0–127. */
export type MidiNote = number;

/** A pitch class, 0 (C) through 11 (B). */
export type PitchClass = number;

/** Lowest key of an 88-key piano: A0. */
export const PIANO_LOWEST_NOTE: MidiNote = 21;

/** Highest key of an 88-key piano: C8. */
export const PIANO_HIGHEST_NOTE: MidiNote = 108;

/** Middle C. The reference point for every octave label in the UI. */
export const MIDDLE_C: MidiNote = 60;

export const SEMITONES_PER_OCTAVE = 12;

/**
 * How a black note (or an enharmonic white note) should be named.
 *
 * There is deliberately no single canonical pitch-class -> name map in this
 * codebase. The blues material spells black notes with flats (`Bb`, `Eb`),
 * while sharp keys need sharps (`F#`, `C#`). A function that returns a note
 * name without being told which spelling to use is a bug, so callers must
 * always pass one of these.
 */
export type Spelling = 'sharp' | 'flat';

/** Letter names of the seven natural notes, in ascending order from C. */
export type Letter = 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B';

export const LETTERS: readonly Letter[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];

/** Semitone offset of each natural letter above C. */
export const LETTER_SEMITONES: Readonly<Record<Letter, number>> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] as const;

/**
 * True for the five pitch classes that fall on black keys.
 * Used by the keyboard diagram and by the falling-note lane geometry.
 */
export function isBlackKey(note: MidiNote): boolean {
  return [1, 3, 6, 8, 10].includes(pitchClassOf(note));
}

/** Pitch class of a MIDI note, 0–11. Octave-agnostic. */
export function pitchClassOf(note: MidiNote): PitchClass {
  return ((note % SEMITONES_PER_OCTAVE) + SEMITONES_PER_OCTAVE) % SEMITONES_PER_OCTAVE;
}

/**
 * Scientific-pitch octave number. C4 is middle C, so the octave boundary sits
 * between B and C, not between A and B.
 */
export function octaveOf(note: MidiNote): number {
  return Math.floor(note / SEMITONES_PER_OCTAVE) - 1;
}

/**
 * Name of a pitch class in the requested spelling, without an octave number.
 *
 * Note for anyone extending this: `B` always means B-natural and `Bb` always
 * means B-flat. The Polish convention (`H` for B-natural, `B` for B-flat) must
 * never appear here — it would silently corrupt every chord symbol in the
 * curriculum.
 */
export function pitchClassName(pitchClass: PitchClass, spelling: Spelling): string {
  const index = ((pitchClass % SEMITONES_PER_OCTAVE) + SEMITONES_PER_OCTAVE) % SEMITONES_PER_OCTAVE;
  const table = spelling === 'flat' ? FLAT_NAMES : SHARP_NAMES;
  const name = table[index];
  if (name === undefined) throw new Error(`Unreachable pitch class: ${pitchClass}`);
  return name;
}

/** Note name with octave, e.g. `Eb4`. */
export function noteName(note: MidiNote, spelling: Spelling): string {
  return `${pitchClassName(pitchClassOf(note), spelling)}${octaveOf(note)}`;
}

/**
 * Parses a note name into a MIDI number. Accepts any number of `#`/`b`
 * accidentals, ASCII or Unicode (`♯`/`♭`), and an optional octave which
 * defaults to 4. Returns `null` for unparseable input rather than throwing,
 * because this also backs user-facing input fields.
 *
 * Deliberately rejects `H` so a Polish note name fails loudly instead of
 * being silently misread.
 */
export function parseNoteName(input: string): MidiNote | null {
  const match = /^\s*([A-Ga-g])([#b♯♭x]*)\s*(-?\d+)?\s*$/.exec(input);
  if (!match) return null;

  const [, rawLetter, accidentals, rawOctave] = match;
  if (rawLetter === undefined) return null;

  const letter = rawLetter.toUpperCase() as Letter;
  const base = LETTER_SEMITONES[letter];

  let offset = 0;
  for (const char of accidentals ?? '') {
    if (char === '#' || char === '♯') offset += 1;
    else if (char === 'b' || char === '♭') offset -= 1;
    else if (char === 'x') offset += 2; // double sharp
  }

  const octave = rawOctave === undefined ? 4 : Number.parseInt(rawOctave, 10);
  const note = (octave + 1) * SEMITONES_PER_OCTAVE + base + offset;

  return note >= 0 && note <= 127 ? note : null;
}

/** Builds a MIDI note from a letter, accidental offset and octave. */
export function toMidiNote(letter: Letter, accidentalOffset: number, octave: number): MidiNote {
  return (octave + 1) * SEMITONES_PER_OCTAVE + LETTER_SEMITONES[letter] + accidentalOffset;
}

/** True when two notes share a pitch class, ignoring octave. */
export function isSamePitchClass(a: MidiNote, b: MidiNote): boolean {
  return pitchClassOf(a) === pitchClassOf(b);
}

/** Signed semitone distance from `a` to `b`. */
export function semitonesBetween(a: MidiNote, b: MidiNote): number {
  return b - a;
}

/** Clamps a note into the 88-key piano range. */
export function clampToPiano(note: MidiNote): MidiNote {
  return Math.min(PIANO_HIGHEST_NOTE, Math.max(PIANO_LOWEST_NOTE, note));
}

/** True when the note exists on an 88-key piano. */
export function isOnPiano(note: MidiNote): boolean {
  return note >= PIANO_LOWEST_NOTE && note <= PIANO_HIGHEST_NOTE;
}

/**
 * Transposes a note by whole octaves so it lands at or above `floor`.
 * Used when a generated exercise needs to sit in a comfortable register.
 */
export function transposeIntoRange(note: MidiNote, floor: MidiNote, ceiling: MidiNote): MidiNote {
  if (floor > ceiling) throw new Error('floor must not exceed ceiling');
  let result = note;
  while (result < floor) result += SEMITONES_PER_OCTAVE;
  while (result > ceiling) result -= SEMITONES_PER_OCTAVE;
  return result;
}
