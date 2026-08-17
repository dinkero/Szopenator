import { beforeEach, describe, expect, it } from 'vitest';
import type { MidiEvent } from '../core/scoring/events';
import { InputBus } from './InputBus';
import {
  DEFAULT_BASE_NOTE,
  KEY_LAYOUT,
  VIRTUAL_VELOCITY,
  VirtualKeyboard,
  keyLabelForNote,
} from './VirtualKeyboard';

/**
 * Minimal KeyboardEvent stand-in. The real class needs a DOM; the keyboard only
 * reads these fields, so a literal keeps these tests in the fast node
 * environment alongside the rest of the suite.
 */
function keyEvent(code: string, overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    code,
    repeat: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    target: null,
    preventDefault: () => undefined,
    ...overrides,
  } as unknown as KeyboardEvent;
}

/** Captures dispatched listeners so tests can fire synthetic key events. */
class StubTarget implements EventTarget {
  private readonly handlers = new Map<string, Set<EventListener>>();

  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (typeof listener !== 'function') return;
    const set = this.handlers.get(type) ?? new Set<EventListener>();
    set.add(listener);
    this.handlers.set(type, set);
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (typeof listener !== 'function') return;
    this.handlers.get(type)?.delete(listener);
  }

  dispatchEvent(): boolean {
    return true;
  }

  fire(type: string, event: unknown): void {
    for (const handler of this.handlers.get(type) ?? []) handler(event as Event);
  }

  handlerCount(type: string): number {
    return this.handlers.get(type)?.size ?? 0;
  }
}

describe('VirtualKeyboard layout', () => {
  it('maps the bottom row to a chromatic octave from the base note', () => {
    const bus = new InputBus({ clock: () => 0 });
    const keyboard = new VirtualKeyboard({ bus, baseNote: 60 });

    expect(keyboard.noteForCode('KeyZ')).toBe(60); // C
    expect(keyboard.noteForCode('KeyS')).toBe(61); // C#
    expect(keyboard.noteForCode('KeyX')).toBe(62); // D
    expect(keyboard.noteForCode('KeyM')).toBe(71); // B
  });

  it('continues the span into a second octave on the QWERTY row', () => {
    const bus = new InputBus({ clock: () => 0 });
    const keyboard = new VirtualKeyboard({ bus, baseNote: 60 });

    expect(keyboard.noteForCode('KeyQ')).toBe(72);
    expect(keyboard.noteForCode('KeyU')).toBe(83);
    // The extra key that lets a two-octave run reach its final tonic.
    expect(keyboard.noteForCode('KeyI')).toBe(84);
  });

  it('spans a continuous 25 semitones with no gaps', () => {
    // A two-octave scale run must be playable without shifting octaves.
    const offsets = [...new Set(Object.values(KEY_LAYOUT))].sort((a, b) => a - b);
    expect(offsets).toHaveLength(25);
    expect(offsets[0]).toBe(0);
    expect(offsets.at(-1)).toBe(24);
    offsets.forEach((offset, index) => {
      expect(offset).toBe(index);
    });
  });

  it('assigns each physical key a unique note', () => {
    const offsets = Object.values(KEY_LAYOUT);
    expect(new Set(offsets).size).toBe(offsets.length);
  });

  it('returns null for unmapped keys', () => {
    const bus = new InputBus({ clock: () => 0 });
    const keyboard = new VirtualKeyboard({ bus });
    expect(keyboard.noteForCode('KeyP')).toBeNull();
    expect(keyboard.noteForCode('Enter')).toBeNull();
  });

  it('defaults to a base octave that places the span around middle C', () => {
    const bus = new InputBus({ clock: () => 0 });
    const keyboard = new VirtualKeyboard({ bus });
    expect(keyboard.getBaseNote()).toBe(DEFAULT_BASE_NOTE);
    // C3 up to C5: middle C sits inside the playable span.
    expect(keyboard.noteForCode('KeyQ')).toBe(60);
  });
});

describe('VirtualKeyboard note events', () => {
  let bus: InputBus;
  let keyboard: VirtualKeyboard;
  let target: StubTarget;
  let events: MidiEvent[];

  beforeEach(() => {
    bus = new InputBus({ clock: () => 0 });
    events = [];
    bus.subscribe((e) => events.push(e.event));
    keyboard = new VirtualKeyboard({ bus, baseNote: 60 });
    target = new StubTarget();
    keyboard.attach(target);
  });

  it('publishes a note on for a mapped keydown', () => {
    target.fire('keydown', keyEvent('KeyZ'));
    expect(events).toEqual([
      { kind: 'noteOn', note: 60, velocity: VIRTUAL_VELOCITY, time: 0 },
    ]);
  });

  it('publishes a note off for the matching keyup', () => {
    target.fire('keydown', keyEvent('KeyZ'));
    target.fire('keyup', keyEvent('KeyZ'));
    expect(events.map((e) => e.kind)).toEqual(['noteOn', 'noteOff']);
  });

  it('marks its events as coming from the virtual source', () => {
    const sources: string[] = [];
    bus.subscribe((e) => sources.push(e.source));
    target.fire('keydown', keyEvent('KeyZ'));
    expect(sources).toEqual(['virtual']);
  });

  it('ignores auto-repeat so a held key is one note, not a stream', () => {
    // Auto-repeat would read downstream as hammering one key, which the matcher
    // turns into ghosts and which destroys the combo.
    target.fire('keydown', keyEvent('KeyZ'));
    target.fire('keydown', keyEvent('KeyZ', { repeat: true }));
    target.fire('keydown', keyEvent('KeyZ', { repeat: true }));

    expect(events.filter((e) => e.kind === 'noteOn')).toHaveLength(1);
  });

  it('ignores a duplicate keydown even without the repeat flag', () => {
    target.fire('keydown', keyEvent('KeyZ'));
    target.fire('keydown', keyEvent('KeyZ'));
    expect(events.filter((e) => e.kind === 'noteOn')).toHaveLength(1);
  });

  it('ignores an unmatched keyup', () => {
    target.fire('keyup', keyEvent('KeyZ'));
    expect(events).toEqual([]);
  });

  it('plays chords from simultaneously held keys', () => {
    target.fire('keydown', keyEvent('KeyZ')); // C
    target.fire('keydown', keyEvent('KeyC')); // E
    target.fire('keydown', keyEvent('KeyB')); // G

    expect(events.map((e) => (e.kind === 'noteOn' ? e.note : null))).toEqual([60, 64, 67]);
    expect(keyboard.getState().heldNotes).toEqual([60, 64, 67]);
  });

  it('leaves modified keystrokes to the OS', () => {
    target.fire('keydown', keyEvent('KeyZ', { metaKey: true }));
    target.fire('keydown', keyEvent('KeyZ', { ctrlKey: true }));
    target.fire('keydown', keyEvent('KeyZ', { altKey: true }));
    expect(events).toEqual([]);
  });

  it('releases every held note on blur', () => {
    // No keyup ever arrives for a key held when focus is lost.
    target.fire('keydown', keyEvent('KeyZ'));
    target.fire('keydown', keyEvent('KeyC'));
    target.fire('blur', {});

    expect(events.filter((e) => e.kind === 'noteOff')).toHaveLength(2);
    expect(keyboard.getState().heldNotes).toEqual([]);
  });
});

describe('VirtualKeyboard sustain', () => {
  let bus: InputBus;
  let keyboard: VirtualKeyboard;
  let target: StubTarget;
  let events: MidiEvent[];

  beforeEach(() => {
    bus = new InputBus({ clock: () => 0 });
    events = [];
    bus.subscribe((e) => events.push(e.event));
    keyboard = new VirtualKeyboard({ bus });
    target = new StubTarget();
    keyboard.attach(target);
  });

  it('maps space to the sustain pedal', () => {
    target.fire('keydown', keyEvent('Space'));
    expect(events).toEqual([{ kind: 'sustain', down: true, time: 0 }]);

    target.fire('keyup', keyEvent('Space'));
    expect(events[1]).toEqual({ kind: 'sustain', down: false, time: 0 });
  });

  it('does not re-trigger sustain on auto-repeat', () => {
    target.fire('keydown', keyEvent('Space'));
    target.fire('keydown', keyEvent('Space', { repeat: true }));
    expect(events).toHaveLength(1);
  });

  it('reports pedal state', () => {
    target.fire('keydown', keyEvent('Space'));
    expect(keyboard.getState().sustainDown).toBe(true);
    target.fire('keyup', keyEvent('Space'));
    expect(keyboard.getState().sustainDown).toBe(false);
  });
});

describe('VirtualKeyboard octave shifting', () => {
  let bus: InputBus;
  let keyboard: VirtualKeyboard;
  let target: StubTarget;
  let events: MidiEvent[];

  beforeEach(() => {
    bus = new InputBus({ clock: () => 0 });
    events = [];
    bus.subscribe((e) => events.push(e.event));
    keyboard = new VirtualKeyboard({ bus, baseNote: 60 });
    target = new StubTarget();
    keyboard.attach(target);
  });

  it('shifts the layout by an octave', () => {
    keyboard.shiftOctave(1);
    expect(keyboard.noteForCode('KeyZ')).toBe(72);
    keyboard.shiftOctave(-2);
    expect(keyboard.noteForCode('KeyZ')).toBe(48);
  });

  it('shifts from the bracket and minus/equal keys', () => {
    target.fire('keydown', keyEvent('Equal'));
    expect(keyboard.getBaseNote()).toBe(72);
    target.fire('keydown', keyEvent('Minus'));
    expect(keyboard.getBaseNote()).toBe(60);
    target.fire('keydown', keyEvent('BracketRight'));
    expect(keyboard.getBaseNote()).toBe(72);
  });

  it('releases held notes before shifting', () => {
    // Release looks the note up by key code, so a note held across a shift
    // would otherwise never receive its note-off.
    target.fire('keydown', keyEvent('KeyZ'));
    events.length = 0;

    keyboard.shiftOctave(1);

    expect(events).toEqual([{ kind: 'noteOff', note: 60, time: 0 }]);
    expect(keyboard.getState().heldNotes).toEqual([]);
  });

  it('clamps the span to the 88-key piano', () => {
    keyboard.shiftOctave(-10);
    expect(keyboard.getBaseNote()).toBeGreaterThanOrEqual(21);
    keyboard.shiftOctave(20);
    // The whole 25-note span has to stay on the keyboard, not just the base.
    expect(keyboard.getBaseNote() + 24).toBeLessThanOrEqual(108);
  });

  it('does nothing when a shift would not move the base', () => {
    keyboard.shiftOctave(-10);
    const base = keyboard.getBaseNote();
    events.length = 0;
    keyboard.shiftOctave(-1);
    expect(keyboard.getBaseNote()).toBe(base);
    expect(events).toEqual([]);
  });
});

describe('VirtualKeyboard mouse input', () => {
  let bus: InputBus;
  let keyboard: VirtualKeyboard;
  let events: MidiEvent[];

  beforeEach(() => {
    bus = new InputBus({ clock: () => 0 });
    events = [];
    bus.subscribe((e) => events.push(e.event));
    keyboard = new VirtualKeyboard({ bus, baseNote: 60 });
  });

  it('publishes note on and off for a click', () => {
    keyboard.pressNote(64);
    keyboard.releaseNoteFromMouse(64);
    expect(events).toEqual([
      { kind: 'noteOn', note: 64, velocity: 80, time: 0 },
      { kind: 'noteOff', note: 64, time: 0 },
    ]);
  });

  it('ignores a repeated press of an already-held key', () => {
    keyboard.pressNote(64);
    keyboard.pressNote(64);
    expect(events.filter((e) => e.kind === 'noteOn')).toHaveLength(1);
  });

  it('ignores a release for a key it never pressed', () => {
    keyboard.releaseNoteFromMouse(64);
    expect(events).toEqual([]);
  });

  it('does not cut a note short when both mouse and key hold it', () => {
    // Releasing one input while the other still holds the pitch must not
    // produce a note-off.
    const target = new StubTarget();
    keyboard.attach(target);

    target.fire('keydown', keyEvent('KeyZ')); // note 60
    keyboard.pressNote(60);
    events.length = 0;

    keyboard.releaseNoteFromMouse(60);
    expect(events.filter((e) => e.kind === 'noteOff')).toHaveLength(0);

    target.fire('keyup', keyEvent('KeyZ'));
    expect(events.filter((e) => e.kind === 'noteOff')).toHaveLength(1);
  });

  it('merges mouse and key notes in the held list without duplicates', () => {
    const target = new StubTarget();
    keyboard.attach(target);
    target.fire('keydown', keyEvent('KeyZ'));
    keyboard.pressNote(60);
    expect(keyboard.getState().heldNotes).toEqual([60]);
  });
});

describe('VirtualKeyboard lifecycle', () => {
  it('attaches its handlers once', () => {
    const bus = new InputBus({ clock: () => 0 });
    const keyboard = new VirtualKeyboard({ bus });
    const target = new StubTarget();

    keyboard.attach(target);
    keyboard.attach(target);

    expect(target.handlerCount('keydown')).toBe(1);
  });

  it('stops producing events after detach', () => {
    const bus = new InputBus({ clock: () => 0 });
    const events: MidiEvent[] = [];
    bus.subscribe((e) => events.push(e.event));
    const keyboard = new VirtualKeyboard({ bus, baseNote: 60 });
    const target = new StubTarget();

    keyboard.attach(target);
    keyboard.detach();
    target.fire('keydown', keyEvent('KeyZ'));

    expect(events).toEqual([]);
  });

  it('notifies subscribers of state changes', () => {
    const bus = new InputBus({ clock: () => 0 });
    const keyboard = new VirtualKeyboard({ bus, baseNote: 60 });
    const states: number[][] = [];
    keyboard.subscribe((state) => states.push([...state.heldNotes]));

    keyboard.pressNote(60);

    // Subscribing emits the current state immediately, then the change.
    expect(states[0]).toEqual([]);
    expect(states.at(-1)).toEqual([60]);
  });
});

describe('keyLabelForNote', () => {
  it('names the physical key that sounds a note', () => {
    expect(keyLabelForNote(60, 60)).toBe('Z');
    expect(keyLabelForNote(61, 60)).toBe('S');
    expect(keyLabelForNote(72, 60)).toBe('Q');
    expect(keyLabelForNote(73, 60)).toBe('2');
  });

  it('returns null for notes outside the mapped span', () => {
    expect(keyLabelForNote(59, 60)).toBeNull();
    expect(keyLabelForNote(85, 60)).toBeNull();
  });
});
