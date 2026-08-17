/**
 * Computer-keyboard and mouse input, emitting the same `MidiEvent` stream as the
 * piano.
 *
 * This is not a convenience feature. The P-145 lives on a different machine, so
 * on the development Mac this is the *only* way to play a drill end to end. It
 * publishes to the same `InputBus` as `MidiEngine`, which means the scoring path,
 * the recorder and the archive are all exercised by the same code the real piano
 * will use.
 *
 * Layout: the two lower rows of a QWERTY keyboard map to two octaves, following
 * the tracker/DAW convention the player will already know from FL Studio.
 *
 *   Lower octave   Z X C V B N M   with S D   G H J   for the black keys
 *   Upper octave   Q W E R T Y U   with 2 3   5 6 7   for the black keys
 *
 * That gives a continuous two-octave span, which covers a two-octave scale run
 * without touching the octave shift mid-drill.
 */

import { PIANO_HIGHEST_NOTE, PIANO_LOWEST_NOTE, type MidiNote } from '../core/theory/pitch';
import type { InputBus } from './InputBus';

/**
 * Semitone offset above the layout's base note for each physical key.
 *
 * Keyed by `KeyboardEvent.code` rather than `key`, so the mapping is positional
 * and survives a non-US keyboard layout or a held modifier — on an AZERTY board
 * `KeyZ` is still the physically leftmost key of the bottom row.
 */
export const KEY_LAYOUT: Readonly<Record<string, number>> = {
  // Lower octave: white keys on the bottom row.
  KeyZ: 0, // C
  KeyS: 1, // C#
  KeyX: 2, // D
  KeyD: 3, // D#
  KeyC: 4, // E
  KeyV: 5, // F
  KeyG: 6, // F#
  KeyB: 7, // G
  KeyH: 8, // G#
  KeyN: 9, // A
  KeyJ: 10, // A#
  KeyM: 11, // B

  // Upper octave: white keys on the QWERTY row, continuing the span.
  KeyQ: 12,
  Digit2: 13,
  KeyW: 14,
  Digit3: 15,
  KeyE: 16,
  KeyR: 17,
  Digit5: 18,
  KeyT: 19,
  Digit6: 20,
  KeyY: 21,
  Digit7: 22,
  KeyU: 23,

  // One extra note so a two-octave run can reach its final tonic.
  KeyI: 24,
};

/** Keys that shift the layout an octave, and by how much. */
const OCTAVE_KEYS: Readonly<Record<string, number>> = {
  Minus: -1,
  Equal: 1,
  BracketLeft: -1,
  BracketRight: 1,
};

/** Default base note: C3, so the two-octave span covers C3–C5 around middle C. */
export const DEFAULT_BASE_NOTE: MidiNote = 48;

/**
 * Velocity for computer-keyboard notes.
 *
 * A keyboard has no velocity sensing. The value is fixed and *identical* for
 * every key, which has a consequence worth stating: velocity evenness will
 * always score perfectly when playing this way. That is honest — there is no
 * touch information to measure — and the inter-onset half of the evenness score
 * still responds to real playing.
 */
export const VIRTUAL_VELOCITY = 80;

/** Velocity for mouse clicks, matched to the keyboard so the two feel the same. */
export const CLICK_VELOCITY = 80;

export interface VirtualKeyboardState {
  readonly baseNote: MidiNote;
  /** Notes currently held via computer keys or the mouse. */
  readonly heldNotes: readonly MidiNote[];
  readonly sustainDown: boolean;
}

export type VirtualKeyboardListener = (state: VirtualKeyboardState) => void;

/** Lowest base note that keeps the whole span on the piano. */
const MIN_BASE_NOTE = PIANO_LOWEST_NOTE;
/** Highest base note that keeps the whole 25-note span on the piano. */
const MAX_BASE_NOTE = PIANO_HIGHEST_NOTE - 24;

export class VirtualKeyboard {
  private readonly bus: InputBus;
  private readonly listeners = new Set<VirtualKeyboardListener>();

  private baseNote: MidiNote;

  /** Physical key code -> the note it sounded, so release finds the right note. */
  private readonly keyToNote = new Map<string, MidiNote>();

  /** Notes held by the mouse, tracked separately from computer keys. */
  private readonly mouseNotes = new Set<MidiNote>();

  private sustainDown = false;

  /** The event target we are attached to, or `null` when detached. */
  private target: EventTarget | null = null;

  private readonly onKeyDown: (event: KeyboardEvent) => void;
  private readonly onKeyUp: (event: KeyboardEvent) => void;
  private readonly onBlur: () => void;

  constructor(options: { bus: InputBus; baseNote?: MidiNote }) {
    this.bus = options.bus;
    this.baseNote = options.baseNote ?? DEFAULT_BASE_NOTE;

    this.onKeyDown = (event) => {
      this.handleKeyDown(event);
    };
    this.onKeyUp = (event) => {
      this.handleKeyUp(event);
    };
    // Losing focus with keys down would strand them on; releasing everything is
    // the only safe response since no keyup will ever arrive.
    this.onBlur = () => {
      this.releaseAll();
    };
  }

  /**
   * Starts listening for computer-keyboard input.
   *
   * The target is injectable so tests can drive a stub instead of a real window.
   */
  attach(target: EventTarget = window): void {
    if (this.target !== null) return;
    this.target = target;
    target.addEventListener('keydown', this.onKeyDown as EventListener);
    target.addEventListener('keyup', this.onKeyUp as EventListener);
    target.addEventListener('blur', this.onBlur);
  }

  detach(): void {
    const target = this.target;
    if (target === null) return;
    this.releaseAll();
    target.removeEventListener('keydown', this.onKeyDown as EventListener);
    target.removeEventListener('keyup', this.onKeyUp as EventListener);
    target.removeEventListener('blur', this.onBlur);
    this.target = null;
  }

  getState(): VirtualKeyboardState {
    return {
      baseNote: this.baseNote,
      heldNotes: [...new Set([...this.keyToNote.values(), ...this.mouseNotes])].sort(
        (a, b) => a - b
      ),
      sustainDown: this.sustainDown,
    };
  }

  subscribe(listener: VirtualKeyboardListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => this.listeners.delete(listener);
  }

  private emitState(): void {
    const state = this.getState();
    for (const listener of [...this.listeners]) listener(state);
  }

  /** Note a physical key would sound at the current octave, or `null`. */
  noteForCode(code: string): MidiNote | null {
    const offset = KEY_LAYOUT[code];
    if (offset === undefined) return null;
    const note = this.baseNote + offset;
    return note >= 0 && note <= 127 ? note : null;
  }

  getBaseNote(): MidiNote {
    return this.baseNote;
  }

  /**
   * Shifts the layout by whole octaves.
   *
   * Held notes are released first: the key the player is holding would otherwise
   * never receive its note-off, because release looks up the note by key code
   * and the mapping would have moved underneath it.
   */
  shiftOctave(delta: number): void {
    const next = this.baseNote + delta * 12;
    const clamped = Math.min(MAX_BASE_NOTE, Math.max(MIN_BASE_NOTE, next));
    if (clamped === this.baseNote) return;

    this.releaseAll();
    this.baseNote = clamped;
    this.emitState();
  }

  setBaseNote(note: MidiNote): void {
    const clamped = Math.min(MAX_BASE_NOTE, Math.max(MIN_BASE_NOTE, note));
    if (clamped === this.baseNote) return;
    this.releaseAll();
    this.baseNote = clamped;
    this.emitState();
  }

  private handleKeyDown(event: KeyboardEvent): void {
    // Never steal keys the player is using to type or to drive the OS.
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isTextEntryTarget(event.target)) return;

    const octaveShift = OCTAVE_KEYS[event.code];
    if (octaveShift !== undefined) {
      event.preventDefault();
      this.shiftOctave(octaveShift);
      return;
    }

    // Space is the sustain pedal, mirroring the pedal on the real instrument.
    if (event.code === 'Space') {
      event.preventDefault();
      if (event.repeat) return;
      this.setSustain(true);
      return;
    }

    const note = this.noteForCode(event.code);
    if (note === null) return;

    event.preventDefault();

    // Auto-repeat would otherwise fire a stream of note-ons for one held key,
    // which reads downstream as hammering the same note and destroys the combo.
    if (event.repeat) return;
    if (this.keyToNote.has(event.code)) return;

    this.keyToNote.set(event.code, note);
    this.bus.publish({ kind: 'noteOn', note, velocity: VIRTUAL_VELOCITY, time: 0 }, 'virtual');
    this.emitState();
  }

  private handleKeyUp(event: KeyboardEvent): void {
    if (event.code === 'Space') {
      event.preventDefault();
      this.setSustain(false);
      return;
    }

    // Look the note up by key code rather than recomputing it, so a note still
    // releases correctly if the octave changed while it was held.
    const note = this.keyToNote.get(event.code);
    if (note === undefined) return;

    this.keyToNote.delete(event.code);
    this.releaseNote(note);
    this.emitState();
  }

  private setSustain(down: boolean): void {
    if (this.sustainDown === down) return;
    this.sustainDown = down;
    this.bus.publish({ kind: 'sustain', down, time: 0 }, 'virtual');
    this.emitState();
  }

  /** Presses a key from a mouse click on the on-screen keyboard. */
  pressNote(note: MidiNote, velocity = CLICK_VELOCITY): void {
    if (this.mouseNotes.has(note)) return;
    this.mouseNotes.add(note);
    this.bus.publish({ kind: 'noteOn', note, velocity, time: 0 }, 'virtual');
    this.emitState();
  }

  /** Releases a mouse-pressed key. */
  releaseNoteFromMouse(note: MidiNote): void {
    if (!this.mouseNotes.delete(note)) return;
    this.releaseNote(note);
    this.emitState();
  }

  /**
   * Emits a note-off unless the same pitch is still held by another input.
   *
   * Clicking a key that is also held on the computer keyboard must not cut the
   * note short, which is exactly what a naive note-off would do.
   */
  private releaseNote(note: MidiNote): void {
    const stillHeld =
      this.mouseNotes.has(note) || [...this.keyToNote.values()].includes(note);
    if (stillHeld) return;
    this.bus.publish({ kind: 'noteOff', note, time: 0 }, 'virtual');
  }

  /** Releases every held note and lifts the pedal. */
  releaseAll(): void {
    const notes = new Set([...this.keyToNote.values(), ...this.mouseNotes]);
    this.keyToNote.clear();
    this.mouseNotes.clear();

    for (const note of notes) {
      this.bus.publish({ kind: 'noteOff', note, time: 0 }, 'virtual');
    }
    if (this.sustainDown) {
      this.sustainDown = false;
      this.bus.publish({ kind: 'sustain', down: false, time: 0 }, 'virtual');
    }
    this.emitState();
  }

  dispose(): void {
    this.detach();
    this.listeners.clear();
  }
}

/**
 * True when a keystroke belongs to a text field.
 *
 * Without this, typing a profile name would play a tune and swallow the
 * characters.
 */
function isTextEntryTarget(target: EventTarget | null): boolean {
  if (target === null) return false;
  if (!(typeof HTMLElement !== 'undefined' && target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/** Physical key label for a note at a base octave, for the on-screen hints. */
export function keyLabelForNote(note: MidiNote, baseNote: MidiNote): string | null {
  const offset = note - baseNote;
  for (const [code, value] of Object.entries(KEY_LAYOUT)) {
    if (value !== offset) continue;
    return code.replace(/^Key/, '').replace(/^Digit/, '');
  }
  return null;
}
