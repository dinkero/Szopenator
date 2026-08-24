/**
 * Seeded boss generation.
 *
 * A boss is a name, a pool of HP, and an ordered list of phases. Each phase
 * names the chord or progression the boss is vulnerable to and carries its own
 * clock. The fight ends when the phases run out of time, not when the player
 * runs out of anything — there is no player HP and no lose condition, only
 * "the boss held".
 *
 * ## Seeding, and why it is per purpose
 *
 * `seededRandom` (`data/drills`) closes over a single int32 and yields 100 000
 * distinct outputs per draw. That is ample for one boss, but every draw advances
 * the *same* hash, so two concerns sharing a generator become correlated: pick a
 * key from a stream and then pick a tempo from the same stream, and the tempo is
 * a deterministic function of the key. Every draw sequence here is therefore
 * seeded for its own purpose — `${seed}:phase2:quality` and not `${seed}` — so
 * that changing how many chords a phase draws cannot silently shift the HP of
 * the phase after it.
 *
 * The generator arrives as an argument rather than being imported, because
 * `data/` is a sibling layer and `src/core/` may not reach into it. That is the
 * same discipline that keeps the clock out of core, and it has a second benefit:
 * a test can inject a counting generator and prove that the streams really are
 * independent.
 *
 * ## What a boss may not do
 *
 * Nothing here awards a mastery star, writes a personal best or touches the
 * streak. Battle awards XP only. A boss is content, not a certification.
 *
 * Pure: no clock, no I/O, no randomness of its own.
 */

import { buildChord, chordSymbol, type ChordQuality, type ChordSpec } from '../theory/chord';
import type { MidiNote, PitchClass } from '../theory/pitch';
import { pitchClassOf } from '../theory/pitch';
import { keyContext, type KeyContext } from '../theory/scale';
import { diatonicChord, progressionInKey } from '../theory/romanNumeral';
import { STRIKE_BASE_DAMAGE } from './damage';

/**
 * A deterministic 0–1 source, seeded from a string.
 *
 * Structurally identical to what `seededRandom` returns. Declared here rather
 * than imported so `core/` keeps its purity rule; `data/bosses` supplies the
 * real thing.
 */
export type SeededSource = (seed: string) => () => number;

/**
 * One chord a phase demands.
 *
 * Carries both the abstract `ChordSpec` — which `matchChordAttempt` grades
 * against, and which is octave-agnostic on purpose — and a concrete voicing for
 * the lane to draw and the player to aim at. Two representations because they
 * answer different questions: "did you play this chord?" must ignore register,
 * while "where on the keyboard?" cannot.
 */
export interface PhaseChord {
  readonly spec: ChordSpec;
  /** Display symbol, e.g. `Dm7`. Letter names only — never staff notation. */
  readonly symbol: string;
  /** Sounding notes of the suggested voicing, ascending. */
  readonly notes: readonly MidiNote[];
  /**
   * Roman numeral in the boss's key, e.g. `ii7`, or `null` for a chord that is
   * not diatomic to it.
   *
   * Shown beside the symbol because the numeral is how the curriculum teaches
   * transposition: a player who learns "the ii–V–I phase" has learned something
   * that moves to another key, while one who learns "the Dm7 phase" has not.
   */
  readonly numeral: string | null;
}

/** How a phase asks for its chords. */
export type PhaseKind =
  /** One chord, repeated. The vocabulary drill. */
  | 'singleChord'
  /** A short progression, in order. The one a memorised shape cannot clear. */
  | 'progression';

export interface BossPhase {
  /** Stable within a fight, 0-based. */
  readonly index: number;
  /** Short display name, e.g. `The ii-V-I`. */
  readonly name: string;
  readonly kind: PhaseKind;
  /** The chords, in play order. Repeated to fill the phase's strikes. */
  readonly chords: readonly PhaseChord[];
  /** How many strikes the phase asks for before its clock runs out. */
  readonly strikes: number;
  /** HP this phase holds. Draining it clears the phase early. */
  readonly hp: number;
  /** Beats each chord is held, which sets the phase's clock with `bpm`. */
  readonly beatsPerChord: number;
  /**
   * One line naming what this phase is training.
   *
   * Coaching register: describes the demand, never the player. Read before the
   * phase starts and repeated on the diagnosis card if this is the phase that
   * held.
   */
  readonly demand: string;
}

export interface Boss {
  /** The seed this boss was generated from. Same seed, same boss. */
  readonly seed: string;
  readonly name: string;
  /** The key the fight is in. Supplies the spelling for every chord symbol. */
  readonly key: KeyContext;
  readonly bpm: number;
  readonly phases: readonly BossPhase[];
  /** Sum of every phase's HP. The denominator for "held at 38%". */
  readonly totalHp: number;
}

/**
 * Chord qualities a boss may demand.
 *
 * Deliberately the seventh-chord vocabulary plus the plain triads, and nothing
 * exotic. A boss is a test of chords the player is being taught, so drawing a
 * `minor9` for a beginner would produce a phase that is unclearable rather than
 * hard — and an unclearable phase is not a challenge, it is a wall.
 */
const BOSS_QUALITIES: readonly ChordQuality[] = [
  'major',
  'minor',
  'major7',
  'minor7',
  'dominant7',
  'major6',
  'sus4',
];

/**
 * Progressions a boss may demand, as Roman numerals.
 *
 * Numerals rather than concrete chords, so the same phase transposes into
 * whichever key the boss was seeded into — which is the curriculum's whole
 * approach to harmony and the reason `progressionInKey` exists.
 */
const BOSS_PROGRESSIONS: readonly { readonly name: string; readonly numerals: readonly string[] }[] =
  [
    { name: 'The ii-V-I', numerals: ['ii7', 'V7', 'Imaj7'] },
    { name: 'The turnaround', numerals: ['I', 'vi7', 'ii7', 'V7'] },
    { name: 'The plagal run', numerals: ['I', 'IV', 'I', 'V7'] },
    { name: 'The descent', numerals: ['Imaj7', 'V7', 'vi7', 'IV'] },
  ];

/** Tempos a boss may be set at. Bounded well below the ladder's ceiling. */
const BOSS_TEMPOS: readonly number[] = [70, 80, 90, 100];

/** Keys a boss may be fought in, when the caller does not name one. */
const BOSS_KEYS: readonly PitchClass[] = [0, 7, 5, 2, 10];

/** Register the voicings are placed in: comfortably around middle C. */
const VOICING_ROOT_FLOOR: MidiNote = 55;

/**
 * Picks one item from a list using a seeded draw.
 *
 * `Math.floor(r * length)` with `r` strictly below 1, so the index is always in
 * range without needing a clamp.
 */
function pick<T>(items: readonly T[], draw: () => number, fallback: T): T {
  if (items.length === 0) return fallback;
  return items[Math.floor(draw() * items.length) % items.length] ?? fallback;
}

/**
 * Places a chord root in a comfortable register.
 *
 * Voicings are built upward from here, so a boss in Bb does not put its chords
 * two octaves below the drill screen's range.
 */
function rootNoteFor(pitchClass: PitchClass): MidiNote {
  const pc = pitchClassOf(pitchClass);
  let note = VOICING_ROOT_FLOOR + ((pc - (VOICING_ROOT_FLOOR % 12) + 12) % 12);
  while (note < VOICING_ROOT_FLOOR) note += 12;
  return note;
}

/** Builds a `PhaseChord` from a root pitch class and a quality. */
function phaseChord(
  root: PitchClass,
  quality: ChordQuality,
  key: KeyContext,
  numeral: string | null
): PhaseChord {
  const chord = buildChord(rootNoteFor(root), {
    quality,
    inversion: 0,
    // The key's own spelling, never a guess. This is what makes a boss in F
    // print `Bb` rather than `A#`, and there is no context-free correct answer.
    spelling: key.spelling,
  });

  const spec: ChordSpec = {
    root: pitchClassOf(root),
    quality,
    inversion: 0,
    spelling: key.spelling,
  };

  return {
    spec,
    symbol: chordSymbol(spec),
    notes: chord.notes,
    numeral,
  };
}

/** Boss name fragments. Adversarial, never abusive: a boss taunts a skill. */
const NAME_FIRST: readonly string[] = [
  'Chrome',
  'Neon',
  'Static',
  'Midnight',
  'Voltage',
  'Cinder',
  'Halcyon',
  'Obsidian',
];

const NAME_SECOND: readonly string[] = [
  'Cadence',
  'Voicing',
  'Turnaround',
  'Resolution',
  'Interval',
  'Chorus',
  'Refrain',
  'Coda',
];

export interface BossOptions {
  /** Forces the key, e.g. to fight a boss in a key the player is learning. */
  readonly key?: PitchClass;
  /**
   * How many phases the fight has. Defaults to 3.
   *
   * Three is the smallest number that makes the design claim true: a fight with
   * one phase can be cleared by one memorised shape, two reads as a shape and an
   * exception, and three establishes that the demand genuinely rotates.
   */
  readonly phaseCount?: number;
}

export const DEFAULT_PHASE_COUNT = 3;

/** Strikes a phase asks for. More in later phases, so the fight escalates. */
function strikesForPhase(index: number): number {
  return 4 + index * 2;
}

/**
 * Generates a boss from a seed.
 *
 * Deterministic in the strongest sense the definition of done asks for: the same
 * seed yields identical phases, identical chords and identical HP, and this is
 * asserted rather than assumed. Every draw sequence is seeded for its own
 * purpose, so adding a draw to phase 1 cannot shift what phase 2 rolls.
 */
export function generateBoss(
  seed: string,
  random: SeededSource,
  options: BossOptions = {}
): Boss {
  const phaseCount = Math.max(1, Math.floor(options.phaseCount ?? DEFAULT_PHASE_COUNT));

  const keyDraw = random(`${seed}:key`);
  const tonic = options.key ?? pick(BOSS_KEYS, keyDraw, 0);
  const key = keyContext(tonic, 'major');

  const bpm = pick(BOSS_TEMPOS, random(`${seed}:bpm`), 80);

  const nameDraw = random(`${seed}:name`);
  const name = `${pick(NAME_FIRST, nameDraw, 'Chrome')} ${pick(NAME_SECOND, nameDraw, 'Cadence')}`;

  const phases = Array.from({ length: phaseCount }, (_, index) =>
    generatePhase(seed, index, key, random)
  );

  return {
    seed,
    name,
    key,
    bpm,
    phases,
    totalHp: phases.reduce((sum, phase) => sum + phase.hp, 0),
  };
}

/**
 * One phase.
 *
 * The first phase is always a single chord and the rest are progressions. That
 * is a teaching decision rather than a random one: the opening phase establishes
 * a shape, and every phase after it changes the demand, which is precisely the
 * property that stops one memorised voicing from clearing a whole fight.
 */
function generatePhase(
  seed: string,
  index: number,
  key: KeyContext,
  random: SeededSource
): BossPhase {
  const strikes = strikesForPhase(index);

  /*
   * HP is derived from the strikes rather than drawn.
   *
   * A phase must be clearable by playing it well, and only by playing it well.
   * Setting HP to the damage of a clean run at tier zero means the phase falls
   * exactly when the player lands every chord it asked for — earlier if they
   * hold a combo, later if the chords arrive spread. Drawing HP randomly would
   * make some phases arithmetically impossible and others free, and the player
   * would have no way to tell which they were in.
   */
  const hp = strikes * STRIKE_BASE_DAMAGE;

  if (index === 0) {
    const quality = pick(BOSS_QUALITIES, random(`${seed}:phase${index}:quality`), 'major7');
    const degree = 1 + Math.floor(random(`${seed}:phase${index}:degree`)() * 7);
    const diatonic = diatonicChord(key, degree, false);
    const chord = phaseChord(diatonic.root, quality, key, diatonic.numeral);

    return {
      index,
      name: `The ${chord.symbol}`,
      kind: 'singleChord',
      chords: [chord],
      strikes,
      hp,
      beatsPerChord: 2,
      demand: `One shape, landed clean and landed together, ${strikes} times.`,
    };
  }

  const progression = pick(
    BOSS_PROGRESSIONS,
    random(`${seed}:phase${index}:progression`),
    BOSS_PROGRESSIONS[0] ?? { name: 'The ii-V-I', numerals: ['ii7', 'V7', 'Imaj7'] }
  );

  const chords = progressionInKey(key, progression.numerals).map((chord) =>
    phaseChord(chord.root, chord.quality, key, chord.numeral)
  );

  return {
    index,
    name: progression.name,
    kind: 'progression',
    chords,
    strikes,
    hp,
    beatsPerChord: 2,
    demand: `${chords.map((c) => c.symbol).join(' → ')} in order, ${strikes} chords in all.`,
  };
}

/**
 * The chord a phase demands at a given strike.
 *
 * The progression cycles, so a phase asking for eight strikes of a three-chord
 * progression runs it twice and a bit — which is how the material is actually
 * practised, and it means `strikes` and the progression length need not divide.
 */
export function chordForStrike(phase: BossPhase, strikeIndex: number): PhaseChord | null {
  if (phase.chords.length === 0) return null;
  const index = ((strikeIndex % phase.chords.length) + phase.chords.length) % phase.chords.length;
  return phase.chords[index] ?? null;
}

/** Every chord a phase will ask for, in order, one entry per strike. */
export function phaseChordSequence(phase: BossPhase): readonly PhaseChord[] {
  return Array.from({ length: phase.strikes }, (_, i) => chordForStrike(phase, i)).filter(
    (chord): chord is PhaseChord => chord !== null
  );
}
