/**
 * Workshop room catalogue.
 *
 * A *room* is a shape to loop: a scale, a chord vocabulary, a progression, or a
 * timing figure. Rooms are content, not drills — nothing here registers a drill
 * id, and that is load-bearing rather than cautious. `cellId` is a strict
 * three-part `drillId:tonic:hand`, and `core/stats/keyProgress.parseCellCoordinates`
 * returns `null` for anything else, so a Workshop drill id would drop silently
 * out of every stats chart; writing cells at all would corrupt the rolling mean
 * the SRS scheduler ranks staleness on. So a room produces a `NoteTimeline` and
 * a label, and the progression system is never told it happened.
 *
 * Every note is *generated* from `core/theory` — `diatonicChords`,
 * `progressionInKey`, `buildChord`, `scaleNotes` — rather than transcribed. The
 * curriculum is the reason these rooms exist; it is not a runtime dependency.
 *
 * Spelling comes from a `KeyContext` in every case, so an Eb room reads `Eb` and
 * a blues room reads `Bb`. The Polish `H` cannot appear, because no name in this
 * file is written by hand.
 */

import { buildChord, chordSymbol, type ChordQuality } from '../core/theory/chord';
import { pitchClassOf, type MidiNote, type PitchClass } from '../core/theory/pitch';
import { keyContext, keyLabel, keyName, type KeyContext } from '../core/theory/scale';
import { diatonicChords, progressionInKey } from '../core/theory/romanNumeral';
import {
  buildChordTimeline,
  buildTimeline,
  scaleExercise,
  type NoteTimeline,
  type Subdivision,
} from '../core/exercise/timeline';
import { seededRandom } from './drills';

/**
 * What kind of material a room loops.
 *
 * Four kinds, matching the four things the player can choose to work on. This is
 * deliberately not a list of *drills*: Chord Quest, Inversion Ladder and Ear Echo
 * are separate, out-of-scope features, and a room that grew a timer or a score
 * would be one of them wearing this name.
 */
export type RoomKind = 'scale' | 'chords' | 'progression' | 'timing';

/**
 * Prefix and separator for every room id.
 *
 * Deliberately `/`, not `:`, and this is a correctness decision rather than a
 * cosmetic one. A colon-separated `scale:0:right` is *exactly* the shape
 * `parseCellCoordinates` accepts — three parts, a numeric middle, a hand on the
 * end — so it would parse cleanly as a mastery cell coordinate for a drill named
 * `scale` that does not exist. Nothing would throw; the room would simply have
 * acquired a cell address, and any future code that treated a room id as a cell
 * id would corrupt the SRS rolling mean without a single error anywhere.
 *
 * Using a separator the cell grammar cannot contain makes that structurally
 * impossible instead of merely unlikely, and a test sweeps every room to prove
 * it.
 */
export const ROOM_ID_PREFIX = 'room';
const ROOM_ID_SEPARATOR = '/';

export interface WorkshopRoom {
  /** Stable id, e.g. `room/chords/triads/0`. Never a mastery cell id — see above. */
  readonly id: string;
  readonly kind: RoomKind;
  /** Short display name, e.g. `Diatonic triads`. */
  readonly name: string;
  /** One line saying what the loop actually asks for. */
  readonly summary: string;
  readonly tonic: PitchClass;
  /** Key label for the header, e.g. `Eb major`. Spelled by `core/theory`. */
  readonly keyLabel: string;
  /** Suggested opening tempo. The player nudges from here. */
  readonly bpm: number;
  /**
   * Symbols or letter names, one per onset group, for the prompt strip.
   *
   * Chord symbols and letter names only. There is no staff notation anywhere in
   * this app, including here.
   */
  readonly prompts: readonly string[];
  /**
   * The material, as a plain `NoteTimeline`.
   *
   * The same type a scale drill produces, which is what lets a room ride the
   * ordinary drill session — lane, live scorer, `scoreAttempt`, recorder — with
   * nothing downstream able to tell which builder ran.
   *
   * Carries its own count-off of `ROOM_COUNT_OFF_BEATS`. See that constant: a
   * timeline supplied through `timelineOverride` never passes through the frozen
   * session's own builder, so the session's `countOffBeatsOverride` cannot reach
   * it and the room has to count itself in.
   */
  readonly timeline: NoteTimeline;
}

/** Keys a room can be opened in: all twelve, in circle-of-fifths order. */
export const ROOM_KEYS: readonly PitchClass[] = [0, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10, 5];

/** Where rooms are voiced. Middle C's octave, matching the drill screen. */
const ROOM_BASE_NOTE: MidiNote = 60;

/** Opening tempo for a room, before the player nudges it. */
const DEFAULT_ROOM_BPM = 80;

/**
 * Beats of count-off a room carries.
 *
 * A room has to bake this in, and the reason is a genuine seam in the frozen
 * session hook rather than a preference: `useDrillSession` applies
 * `countOffBeatsOverride` inside the builder it uses to derive a timeline from an
 * instance, so a caller supplying `timelineOverride` bypasses that path entirely
 * and the override silently does nothing. The room owns its material, so the room
 * owns its count-off.
 *
 * Two beats rather than the drill screen's four. Four beats of clicking between
 * passes of a two-bar figure is most of the elapsed time, and that ratio is what
 * makes a practice loop feel ceremonial instead of immediate.
 */
export const ROOM_COUNT_OFF_BEATS = 2;

/** Beats each chord or progression step lasts. One bar of 4/4 per chord. */
const BEATS_PER_CHORD = 4;

/** Beats each step of the faster chord-vocabulary loop lasts. */
const BEATS_PER_TRIAD = 2;

/**
 * The progressions a room can loop.
 *
 * Written as Roman numerals and resolved per key by `progressionInKey`, which is
 * exactly how the curriculum teaches transposition: learn the shape once, play it
 * in twelve keys. Hard-coding concrete symbols would make each of these twelve
 * separate facts to get wrong.
 */
export const ROOM_PROGRESSIONS: readonly {
  readonly id: string;
  readonly name: string;
  readonly numerals: readonly string[];
  readonly summary: string;
}[] = [
  {
    id: 'ii-V-I',
    name: 'ii–V–I',
    numerals: ['ii7', 'V7', 'Imaj7'],
    summary: 'The turnaround everything else is built on. Land each chord together.',
  },
  {
    id: 'I-vi-IV-V',
    name: 'I–vi–IV–V',
    numerals: ['I', 'vi', 'IV', 'V'],
    summary: 'Four bars that have carried a thousand songs. Keep the pulse dead level.',
  },
  {
    id: 'I-IV-V',
    name: 'I–IV–V',
    numerals: ['I', 'IV', 'V'],
    summary: 'Three chords, twelve keys. The whole point is that it transposes.',
  },
  {
    id: 'vi-IV-I-V',
    name: 'vi–IV–I–V',
    numerals: ['vi', 'IV', 'I', 'V'],
    summary: 'Starts on the minor and leans home. Watch the weight of the top note.',
  },
];

/**
 * A scale room: the shape, up and back down, looped.
 *
 * The plainest room in the building, and the one most likely to be what a player
 * actually wants: the drill screen's scale at a tempo they chose, with no grade
 * card between passes.
 */
export function scaleRoom(options: {
  tonic: PitchClass;
  hand?: 'right' | 'left';
  bpm?: number;
  subdivision?: Subdivision;
  octaves?: number;
  countOffBeats?: number;
}): WorkshopRoom {
  const tonic = pitchClassOf(options.tonic);
  const key = keyContext(tonic, 'major');
  const hand = options.hand ?? 'right';
  const bpm = options.bpm ?? DEFAULT_ROOM_BPM;
  const subdivision = options.subdivision ?? 'quarter';

  const timeline = buildTimeline(
    scaleExercise({
      startNote: ROOM_BASE_NOTE + tonic,
      hand,
      bpm,
      subdivision,
      octaves: options.octaves ?? 1,
      direction: 'upDown',
      countOffBeats: options.countOffBeats ?? ROOM_COUNT_OFF_BEATS,
    })
  );

  return {
    id: roomId('scale', tonic, hand),
    kind: 'scale',
    name: `${keyName(key)} major scale`,
    // Worded to avoid the substring "back": the shelf renders each room as a
    // button, and a summary containing it makes the screen's own "← Back"
    // control ambiguous to an accessible-name query — which is exactly how a
    // screen reader user would find it too.
    summary: 'Up the scale and down again. Even touch, steady pulse, no card at the end.',
    tonic,
    keyLabel: keyLabel(key),
    bpm,
    prompts: [keyLabel(key)],
    timeline,
  };
}

/**
 * A chord-vocabulary room: the seven diatonic triads of a key, in degree order.
 *
 * `diatonicChords` supplies both the qualities and the symbols, so the room can
 * never label a chord something other than what it voiced.
 */
export function diatonicTriadRoom(options: {
  tonic: PitchClass;
  bpm?: number;
  withSeventh?: boolean;
  countOffBeats?: number;
}): WorkshopRoom {
  const tonic = pitchClassOf(options.tonic);
  const key = keyContext(tonic, 'major');
  const bpm = options.bpm ?? DEFAULT_ROOM_BPM;
  const withSeventh = options.withSeventh ?? false;

  const chords = diatonicChords(key, withSeventh).map((chord) =>
    voice(chord.root, chord.quality, key)
  );

  const built = buildChordTimeline({
    chords,
    bpm,
    beatsPerChord: BEATS_PER_TRIAD,
    countOffBeats: options.countOffBeats ?? ROOM_COUNT_OFF_BEATS,
  });

  return {
    id: roomId('chords', withSeventh ? 'sevenths' : 'triads', tonic),
    kind: 'chords',
    name: withSeventh ? `${keyName(key)} diatonic sevenths` : `${keyName(key)} diatonic triads`,
    summary: withSeventh
      ? 'All seven, in order. The seventh is the tone that names each one.'
      : 'All seven, in order. Every chord the same weight, every chord together.',
    tonic,
    keyLabel: keyLabel(key),
    bpm,
    prompts: built.symbols,
    timeline: built.timeline,
  };
}

/**
 * A progression room: one Roman-numeral shape resolved into a key.
 *
 * Resolved rather than transcribed, so the same room in Ab is the same room. This
 * is the transposition drill the curriculum describes, minus the drill.
 */
export function progressionRoom(options: {
  tonic: PitchClass;
  progressionId: string;
  bpm?: number;
  countOffBeats?: number;
}): WorkshopRoom {
  const tonic = pitchClassOf(options.tonic);
  const key = keyContext(tonic, 'major');
  const bpm = options.bpm ?? DEFAULT_ROOM_BPM;

  const progression = ROOM_PROGRESSIONS.find((p) => p.id === options.progressionId);
  if (progression === undefined) {
    throw new Error(`Unknown Workshop progression: "${options.progressionId}"`);
  }

  const chords = progressionInKey(key, progression.numerals).map((chord) =>
    voice(chord.root, chord.quality, key)
  );

  const built = buildChordTimeline({
    chords,
    bpm,
    beatsPerChord: BEATS_PER_CHORD,
    countOffBeats: options.countOffBeats ?? ROOM_COUNT_OFF_BEATS,
  });

  return {
    id: roomId('progression', progression.id, tonic),
    kind: 'progression',
    name: `${progression.name} in ${keyName(key)}`,
    summary: progression.summary,
    tonic,
    keyLabel: keyLabel(key),
    bpm,
    prompts: built.symbols,
    timeline: built.timeline,
  };
}

/**
 * A timing room: one note, repeated, and nothing to hide behind.
 *
 * The narrowest room and the most honest one. With a single pitch there is no
 * pitch accuracy to be pleased about, so the whole score is timing and evenness
 * — which is precisely the skill the material calls central and the one a
 * full-scale run lets you gloss over.
 */
export function timingRoom(options: {
  tonic: PitchClass;
  bpm?: number;
  subdivision?: Subdivision;
  beats?: number;
  countOffBeats?: number;
}): WorkshopRoom {
  const tonic = pitchClassOf(options.tonic);
  const key = keyContext(tonic, 'major');
  const bpm = options.bpm ?? DEFAULT_ROOM_BPM;
  const subdivision = options.subdivision ?? 'eighth';
  const beats = options.beats ?? 8;

  const note = ROOM_BASE_NOTE + tonic;
  const chords = Array.from({ length: beats }, () => ({
    notes: [note],
    symbol: keyName(key),
  }));

  const built = buildChordTimeline({
    chords,
    bpm,
    beatsPerChord: beatsPerSubdivision(subdivision),
    countOffBeats: options.countOffBeats ?? ROOM_COUNT_OFF_BEATS,
  });

  return {
    id: roomId('timing', tonic, subdivision),
    kind: 'timing',
    name: `${keyName(key)} pulse`,
    summary: 'One note, over and over. Nothing to hide behind but the pulse itself.',
    tonic,
    keyLabel: keyLabel(key),
    bpm,
    prompts: built.symbols,
    timeline: built.timeline,
  };
}

/**
 * Every room available in a key, in the order the screen offers them.
 *
 * Ordered scale → chords → progression → timing: broadest first, narrowest last,
 * which is the order a practice session naturally narrows in.
 */
export function roomsForKey(tonic: PitchClass, bpm = DEFAULT_ROOM_BPM): WorkshopRoom[] {
  const key = pitchClassOf(tonic);

  return [
    scaleRoom({ tonic: key, bpm }),
    diatonicTriadRoom({ tonic: key, bpm }),
    diatonicTriadRoom({ tonic: key, bpm, withSeventh: true }),
    ...ROOM_PROGRESSIONS.map((p) => progressionRoom({ tonic: key, progressionId: p.id, bpm })),
    timingRoom({ tonic: key, bpm }),
  ];
}

/**
 * A seeded handful of rooms, for the screen's opening suggestions.
 *
 * Seeded rather than random so that reopening the Workshop on the same day shows
 * the same shelf: a room that reshuffles under the player every time they glance
 * away is not a room, it is a slot machine.
 *
 * Each draw sequence is seeded *per purpose* — `${seed}:rooms` here — because
 * `seededRandom` closes over a single mutable int32, so two draws sharing a seed
 * would silently correlate. That is a documented limitation of the generator, not
 * a hypothetical.
 */
export function suggestedRooms(options: {
  seed: string;
  count?: number;
  keys?: readonly PitchClass[];
  bpm?: number;
}): WorkshopRoom[] {
  const count = options.count ?? 4;
  const keys = options.keys !== undefined && options.keys.length > 0 ? options.keys : ROOM_KEYS;
  const bpm = options.bpm ?? DEFAULT_ROOM_BPM;

  if (count <= 0) return [];

  const pickKey = seededRandom(`${options.seed}:rooms:keys`);
  const pickKind = seededRandom(`${options.seed}:rooms:kinds`);
  const pickProgression = seededRandom(`${options.seed}:rooms:progressions`);

  const rooms: WorkshopRoom[] = [];
  const seen = new Set<string>();

  // Bounded rather than `while (rooms.length < count)`: with a small key set and
  // a small kind set the draw can genuinely run out of distinct rooms, and a loop
  // that waited for one would hang the render.
  const attempts = count * 12;

  for (let i = 0; i < attempts && rooms.length < count; i += 1) {
    const tonic = keys[Math.floor(pickKey() * keys.length)] ?? 0;
    const kind = ROOM_KINDS[Math.floor(pickKind() * ROOM_KINDS.length)] ?? 'scale';

    const room =
      kind === 'scale'
        ? scaleRoom({ tonic, bpm })
        : kind === 'chords'
          ? diatonicTriadRoom({ tonic, bpm })
          : kind === 'timing'
            ? timingRoom({ tonic, bpm })
            : progressionRoom({
                tonic,
                bpm,
                progressionId:
                  ROOM_PROGRESSIONS[Math.floor(pickProgression() * ROOM_PROGRESSIONS.length)]?.id ??
                  'ii-V-I',
              });

    if (seen.has(room.id)) continue;
    seen.add(room.id);
    rooms.push(room);
  }

  return rooms;
}

/**
 * Builds a room id.
 *
 * One function, so every id in the file shares the prefix and the separator that
 * keep room ids out of the mastery-cell grammar. Constructing them inline at four
 * call sites is how the `scale:0:right` collision happened in the first place.
 */
function roomId(...parts: readonly (string | number)[]): string {
  return [ROOM_ID_PREFIX, ...parts].join(ROOM_ID_SEPARATOR);
}

/** Looks a room up by id, rebuilding it at a tempo. Returns `null` if unknown. */
export function findRoom(id: string, bpm = DEFAULT_ROOM_BPM): WorkshopRoom | null {
  const parts = id.split(ROOM_ID_SEPARATOR);
  if (parts[0] !== ROOM_ID_PREFIX) return null;

  const kind = parts[1];

  if (kind === 'scale') {
    const tonic = Number.parseInt(parts[2] ?? '', 10);
    const hand = parts[3] === 'left' ? 'left' : 'right';
    if (!Number.isInteger(tonic)) return null;
    return scaleRoom({ tonic: pitchClassOf(tonic), hand, bpm });
  }

  if (kind === 'chords') {
    const tonic = Number.parseInt(parts[3] ?? '', 10);
    if (!Number.isInteger(tonic)) return null;
    return diatonicTriadRoom({
      tonic: pitchClassOf(tonic),
      bpm,
      withSeventh: parts[2] === 'sevenths',
    });
  }

  if (kind === 'progression') {
    const tonic = Number.parseInt(parts[3] ?? '', 10);
    const progressionId = parts[2] ?? '';
    if (!Number.isInteger(tonic)) return null;
    if (!ROOM_PROGRESSIONS.some((p) => p.id === progressionId)) return null;
    return progressionRoom({ tonic: pitchClassOf(tonic), progressionId, bpm });
  }

  if (kind === 'timing') {
    const tonic = Number.parseInt(parts[2] ?? '', 10);
    if (!Number.isInteger(tonic)) return null;
    return timingRoom({ tonic: pitchClassOf(tonic), bpm });
  }

  return null;
}

/** Human label for a room kind, for the filter chips. */
export function roomKindLabel(kind: RoomKind): string {
  const labels: Readonly<Record<RoomKind, string>> = {
    scale: 'Scales',
    chords: 'Chords',
    progression: 'Progressions',
    timing: 'Timing',
  };
  return labels[kind];
}

/** Every room kind, in the order the filter chips show them. */
export const ROOM_KINDS: readonly RoomKind[] = ['scale', 'chords', 'progression', 'timing'];

/**
 * Voices a chord for a room.
 *
 * Placed in the octave above middle C so a whole progression sits under one hand
 * without straying off the cropped lane. `buildChord` owns the voicing and
 * `chordSymbol` owns the name, both taking the key's spelling, so a room in Eb
 * writes `Bb` rather than `A#` without this function knowing anything about
 * enharmonics.
 */
function voice(
  root: PitchClass,
  quality: ChordQuality,
  key: KeyContext
): { readonly notes: readonly MidiNote[]; readonly symbol: string } {
  const chord = buildChord(ROOM_BASE_NOTE + pitchClassOf(root), {
    quality,
    inversion: 0,
    spelling: key.spelling,
  });

  return {
    notes: chord.notes,
    symbol: chordSymbol({ root: pitchClassOf(root), quality, inversion: 0, spelling: key.spelling }),
  };
}

/** Beats one note of a subdivision occupies, for the timing room. */
function beatsPerSubdivision(subdivision: Subdivision): number {
  const beats: Readonly<Record<Subdivision, number>> = {
    whole: 4,
    half: 2,
    quarter: 1,
    eighth: 0.5,
    sixteenth: 0.25,
  };
  return beats[subdivision];
}
