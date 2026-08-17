/**
 * The 88-key piano diagram.
 *
 * This is the app's primary way of showing *where* a note is, because the player
 * cannot read staff notation. Every note reference in the UI resolves to a
 * position on this diagram plus a letter name — never a stave.
 *
 * Geometry: white keys tile edge to edge and black keys are absolutely
 * positioned over the gaps. Black keys are deliberately *not* centred on the
 * boundary between two whites — on a real piano they sit off-centre, and a
 * player looking between the screen and the keys needs the picture to match the
 * instrument.
 */

import { useMemo } from 'react';
import {
  PIANO_HIGHEST_NOTE,
  PIANO_LOWEST_NOTE,
  isBlackKey,
  octaveOf,
  pitchClassName,
  pitchClassOf,
  type MidiNote,
  type Spelling,
} from '../../core/theory/pitch';

/**
 * Horizontal offset of each black key within its white-key slot, as a fraction
 * of a white key's width. Taken from real keyboard proportions: the C# sits
 * closer to C than D# does to D.
 */
const BLACK_KEY_OFFSETS: Readonly<Record<number, number>> = {
  1: 0.62, // C#
  3: 0.78, // D#
  6: 0.6, // F#
  8: 0.72, // G#
  10: 0.84, // A#
};

export interface KeyboardProps {
  /** Lowest note drawn. Defaults to the full 88-key range. */
  readonly fromNote?: MidiNote;
  readonly toNote?: MidiNote;
  /** Notes currently held, drawn lit. */
  readonly heldNotes?: readonly MidiNote[];
  /** Notes to highlight as the target, e.g. the next note in the drill. */
  readonly targetNotes?: readonly MidiNote[];
  /** Notes belonging to the current scale, tinted faintly. */
  readonly scaleNotes?: readonly MidiNote[];
  readonly spelling?: Spelling;
  /** Draw letter names on the white keys. */
  readonly showLabels?: boolean;
  /** Mouse interaction, for the virtual keyboard. */
  readonly onPress?: (note: MidiNote) => void;
  readonly onRelease?: (note: MidiNote) => void;
  readonly height?: number;
}

interface KeyGeometry {
  readonly note: MidiNote;
  readonly isBlack: boolean;
  /** Left edge as a percentage of the whole diagram. */
  readonly left: number;
  readonly width: number;
}

/**
 * Lays the keyboard out.
 *
 * White keys are counted first so black keys can be positioned relative to
 * them; a naive "one slot per semitone" layout would produce a keyboard with
 * evenly spaced black keys, which looks wrong immediately.
 */
function layout(fromNote: MidiNote, toNote: MidiNote): {
  keys: KeyGeometry[];
  whiteCount: number;
} {
  const whites: MidiNote[] = [];
  for (let note = fromNote; note <= toNote; note += 1) {
    if (!isBlackKey(note)) whites.push(note);
  }

  const whiteCount = Math.max(1, whites.length);
  const whiteWidth = 100 / whiteCount;
  const whiteIndex = new Map<MidiNote, number>();
  whites.forEach((note, index) => whiteIndex.set(note, index));

  const keys: KeyGeometry[] = [];

  for (let note = fromNote; note <= toNote; note += 1) {
    if (!isBlackKey(note)) {
      const index = whiteIndex.get(note) ?? 0;
      keys.push({ note, isBlack: false, left: index * whiteWidth, width: whiteWidth });
      continue;
    }

    // A black key belongs to the white key below it.
    const anchor = whiteIndex.get(note - 1);
    if (anchor === undefined) continue;

    const offset = BLACK_KEY_OFFSETS[pitchClassOf(note)] ?? 0.7;
    keys.push({
      note,
      isBlack: true,
      left: (anchor + offset) * whiteWidth,
      width: whiteWidth * 0.58,
    });
  }

  // Black keys last so they paint over the white keys.
  keys.sort((a, b) => Number(a.isBlack) - Number(b.isBlack));

  return { keys, whiteCount };
}

export function Keyboard({
  fromNote = PIANO_LOWEST_NOTE,
  toNote = PIANO_HIGHEST_NOTE,
  heldNotes = [],
  targetNotes = [],
  scaleNotes = [],
  spelling = 'sharp',
  showLabels = false,
  onPress,
  onRelease,
  height = 96,
}: KeyboardProps): React.JSX.Element {
  const { keys } = useMemo(() => layout(fromNote, toNote), [fromNote, toNote]);

  const held = useMemo(() => new Set(heldNotes), [heldNotes]);
  const targets = useMemo(() => new Set(targetNotes), [targetNotes]);
  const inScale = useMemo(() => new Set(scaleNotes), [scaleNotes]);

  const interactive = onPress !== undefined;

  return (
    <div className="keyboard" style={{ height }} role="group" aria-label="Piano keyboard">
      {keys.map((key) => {
        const isHeld = held.has(key.note);
        const isTarget = targets.has(key.note);
        const isInScale = inScale.has(key.note);

        const classes = [
          'key',
          key.isBlack ? 'key-black' : 'key-white',
          isHeld ? 'key-held' : '',
          isTarget ? 'key-target' : '',
          isInScale ? 'key-in-scale' : '',
        ]
          .filter(Boolean)
          .join(' ');

        const name = `${pitchClassName(pitchClassOf(key.note), spelling)}${octaveOf(key.note)}`;

        return (
          <div
            key={key.note}
            className={classes}
            style={{ left: `${key.left}%`, width: `${key.width}%` }}
            // Pointer events rather than mouse events so the diagram works with
            // a trackpad, a mouse and a touchscreen identically.
            onPointerDown={
              interactive
                ? (event) => {
                    event.preventDefault();
                    onPress(key.note);
                  }
                : undefined
            }
            onPointerUp={
              interactive
                ? () => {
                    onRelease?.(key.note);
                  }
                : undefined
            }
            // Dragging off a key must release it, or the note sticks on.
            onPointerLeave={
              interactive
                ? () => {
                    if (held.has(key.note)) onRelease?.(key.note);
                  }
                : undefined
            }
            role={interactive ? 'button' : undefined}
            aria-label={interactive ? name : undefined}
          >
            {showLabels && !key.isBlack && (
              <span className="key-label">{pitchClassName(pitchClassOf(key.note), spelling)}</span>
            )}
          </div>
        );
      })}
    </div>
  );
}
