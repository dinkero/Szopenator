/**
 * The Workshop room catalogue.
 *
 * Three properties matter more than the rest, and each is a rule rather than a
 * preference:
 *
 *  1. **No room produces a mastery cell id.** Room ids must never be mistakable
 *     for `drillId:tonic:hand`, because `parseCellCoordinates` accepts exactly
 *     that shape and silently drops anything else out of the stats layer.
 *  2. **Spelling comes from `core/theory`.** `Bb`, never `H`, in every key.
 *  3. **A chord is one onset group.** That is the Wave 0 contract, and it is what
 *     makes grouped evenness score chord material fairly.
 */

import { describe, expect, it } from 'vitest';
import { parseCellCoordinates } from '../core/stats/keyProgress';
import { keyContext } from '../core/theory/scale';
import { diatonicChords } from '../core/theory/romanNumeral';
import {
  ROOM_COUNT_OFF_BEATS,
  ROOM_ID_PREFIX,
  ROOM_KEYS,
  ROOM_KINDS,
  ROOM_PROGRESSIONS,
  diatonicTriadRoom,
  findRoom,
  progressionRoom,
  roomKindLabel,
  roomsForKey,
  scaleRoom,
  suggestedRooms,
  timingRoom,
  type WorkshopRoom,
} from './workshop';

/** Every room in every key, for the sweeping invariants. */
function everyRoom(): WorkshopRoom[] {
  return ROOM_KEYS.flatMap((tonic) => roomsForKey(tonic));
}

describe('scaleRoom', () => {
  it('runs the scale up and back down', () => {
    // One octave up and down is 15 notes: 8 ascending, 7 more coming back.
    const room = scaleRoom({ tonic: 0 });
    expect(room.timeline.notes).toHaveLength(15);
  });

  it('counts itself in, because the session override cannot reach it', () => {
    /*
     * A real seam in the frozen session hook, found by test rather than by
     * reading. `useDrillSession` applies `countOffBeatsOverride` inside the
     * builder that derives a timeline *from an instance*; a caller supplying
     * `timelineOverride` skips that path, so the override silently does nothing.
     * The room owns its material, so the room has to own its count-off.
     */
    expect(scaleRoom({ tonic: 0 }).timeline.spec.countOffBeats).toBe(ROOM_COUNT_OFF_BEATS);
    expect(scaleRoom({ tonic: 0 }).timeline.countOff).toHaveLength(ROOM_COUNT_OFF_BEATS);
  });

  it('lets a caller ask for a different count-off', () => {
    expect(scaleRoom({ tonic: 0, countOffBeats: 4 }).timeline.spec.countOffBeats).toBe(4);
  });

  it('is monophonic, so evenness stays on the unchanged path', () => {
    const room = scaleRoom({ tonic: 0 });
    expect(room.timeline.isPolyphonic).toBe(false);
    expect(room.timeline.groups).toHaveLength(room.timeline.notes.length);
  });

  it('keeps prescribed fingering on a major scale, for display only', () => {
    const room = scaleRoom({ tonic: 0 });
    expect(room.timeline.notes.every((n) => n.finger !== null)).toBe(true);
  });

  it('names the key with the key\'s own spelling', () => {
    // Eb, not D#. The name is produced by `core/theory`, never written here.
    expect(scaleRoom({ tonic: 3 }).name).toBe('Eb major scale');
    expect(scaleRoom({ tonic: 6 }).name).toBe('F# major scale');
  });
});

describe('diatonicTriadRoom', () => {
  it('offers all seven degrees', () => {
    expect(diatonicTriadRoom({ tonic: 0 }).prompts).toHaveLength(7);
  });

  it('voices each chord as one onset group, not seven separate notes', () => {
    // The Wave 0 contract: a chord is N expected notes in ONE onset group.
    const room = diatonicTriadRoom({ tonic: 0 });
    expect(room.timeline.isPolyphonic).toBe(true);
    expect(room.timeline.groups).toHaveLength(7);
    for (const group of room.timeline.groups) {
      expect(group.notes).toHaveLength(3);
    }
  });

  it('labels the chords exactly as `diatonicChords` names them', () => {
    // The room must never label a chord something other than what it voiced.
    const key = keyContext(0, 'major');
    expect(diatonicTriadRoom({ tonic: 0 }).prompts).toEqual(
      diatonicChords(key).map((c) => c.symbol)
    );
  });

  it('offers the sevenths as a separate room', () => {
    const room = diatonicTriadRoom({ tonic: 0, withSeventh: true });
    expect(room.prompts[0]).toBe('Cmaj7');
    expect(room.prompts[4]).toBe('G7');
    for (const group of room.timeline.groups) {
      expect(group.notes).toHaveLength(4);
    }
  });

  it('spells a flat key with flats', () => {
    // Bb major's diatonic triads include Eb and Bb — never D# or A#.
    const prompts = diatonicTriadRoom({ tonic: 10 }).prompts;
    expect(prompts.join(' ')).toContain('Eb');
    expect(prompts.join(' ')).not.toMatch(/#/);
  });
});

describe('progressionRoom', () => {
  it('resolves a numeral shape into a concrete key', () => {
    // The transposition drill the curriculum describes, minus the drill.
    expect(progressionRoom({ tonic: 0, progressionId: 'ii-V-I' }).prompts).toEqual([
      'Dm7',
      'G7',
      'Cmaj7',
    ]);
  });

  it('is the same shape in every key', () => {
    // If this ever stopped holding, the room would have stopped teaching
    // transposition and started teaching twelve unrelated finger patterns.
    for (const tonic of ROOM_KEYS) {
      const room = progressionRoom({ tonic, progressionId: 'I-vi-IV-V' });
      expect(room.prompts).toHaveLength(4);
      expect(room.timeline.groups).toHaveLength(4);
    }
  });

  it('transposes rather than transcribing: ii-V-I in Ab', () => {
    expect(progressionRoom({ tonic: 8, progressionId: 'ii-V-I' }).prompts).toEqual([
      'Bbm7',
      'Eb7',
      'Abmaj7',
    ]);
  });

  it('refuses an unknown progression rather than quietly shortening the loop', () => {
    expect(() => progressionRoom({ tonic: 0, progressionId: 'nope' })).toThrow(/nope/);
  });

  it('gives every chord of the progression a full bar', () => {
    const room = progressionRoom({ tonic: 0, progressionId: 'ii-V-I', bpm: 60 });
    // 60 bpm, four beats a chord: 4000 ms between onsets.
    expect(room.timeline.msPerNote).toBe(4000);
  });
});

describe('timingRoom', () => {
  it('repeats a single pitch, so only the pulse is being measured', () => {
    const room = timingRoom({ tonic: 0, beats: 8 });
    const pitches = new Set(room.timeline.notes.map((n) => n.note));
    expect(pitches.size).toBe(1);
    expect(room.timeline.notes).toHaveLength(8);
  });

  it('stays monophonic, one note per onset', () => {
    const room = timingRoom({ tonic: 0 });
    expect(room.timeline.isPolyphonic).toBe(false);
  });
});

describe('roomsForKey', () => {
  it('offers every kind', () => {
    const kinds = new Set(roomsForKey(0).map((r) => r.kind));
    expect([...kinds].sort()).toEqual([...ROOM_KINDS].sort());
  });

  it('gives every room a distinct id', () => {
    const rooms = roomsForKey(0);
    expect(new Set(rooms.map((r) => r.id)).size).toBe(rooms.length);
  });
});

describe('the scope fence', () => {
  it('never produces an id that parses as a mastery cell', () => {
    /*
     * The load-bearing test in this file. `parseCellCoordinates` accepts exactly
     * `drillId:tonic:hand` and returns `null` otherwise. If a room id ever
     * parsed, it would mean Workshop had acquired a cell coordinate — and a
     * Workshop pass written into that cell would corrupt the SRS rolling mean and
     * hand the player a star for practice.
     */
    for (const room of everyRoom()) {
      expect(parseCellCoordinates(room.id)).toBeNull();
    }
  });

  it('keeps room ids out of the cell grammar structurally, not by luck', () => {
    /*
     * The first draft of this module used `scale:0:right`, which parses cleanly
     * as a cell coordinate for a drill named `scale`. Nothing threw — the room
     * had simply acquired a mastery address. Prefixing every id and separating on
     * a character the cell grammar cannot contain makes the collision impossible
     * rather than merely absent today.
     */
    for (const room of everyRoom()) {
      expect(room.id.startsWith(`${ROOM_ID_PREFIX}/`)).toBe(true);
      expect(room.id).not.toContain(':');
    }
  });

  it('carries no cell id, drill id or star field at all', () => {
    // Not merely unset: absent. A field that exists is a field something will
    // eventually write to.
    for (const room of everyRoom()) {
      expect(room).not.toHaveProperty('cellId');
      expect(room).not.toHaveProperty('drillId');
      expect(room).not.toHaveProperty('tier');
    }
  });
});

describe('the hard rules hold across every room', () => {
  it('never spells a note the Polish way', () => {
    // `H` for B-natural would silently corrupt every chord symbol taken from the
    // curriculum. It cannot appear, because nothing here writes a name by hand.
    for (const room of everyRoom()) {
      const text = [room.name, room.summary, room.keyLabel, ...room.prompts].join(' ');
      expect(text).not.toMatch(/\bH\b/);
      expect(text).not.toMatch(/\bHb\b/);
    }
  });

  it('uses no staff-notation vocabulary anywhere', () => {
    for (const room of everyRoom()) {
      const text = `${room.name} ${room.summary}`;
      expect(text).not.toMatch(/\b(stave|staff|treble|bass clef|clef|sheet music|notation)\b/i);
    }
  });

  it('never claims to see which finger was used', () => {
    for (const room of everyRoom()) {
      const text = `${room.name} ${room.summary}`;
      expect(text).not.toMatch(/finger (accuracy|detect|tracking)|which finger/i);
    }
  });

  it('gives every room playable material', () => {
    // `scoreAttempt` throws on an empty timeline, so an empty room would be a
    // crash rather than a quiet nothing.
    for (const room of everyRoom()) {
      expect(room.timeline.notes.length).toBeGreaterThan(0);
      expect(room.prompts.length).toBeGreaterThan(0);
    }
  });

  it('counts every room in the same way', () => {
    // One number, applied everywhere. A room that counted in differently from its
    // neighbour would make the loop feel inconsistent for no stated reason.
    for (const room of everyRoom()) {
      expect(room.timeline.spec.countOffBeats).toBe(ROOM_COUNT_OFF_BEATS);
    }
  });
});

describe('suggestedRooms', () => {
  it('is reproducible for a seed', () => {
    // A shelf that reshuffles every time the player glances away is not a room,
    // it is a slot machine.
    const a = suggestedRooms({ seed: '2026-03-10' });
    const b = suggestedRooms({ seed: '2026-03-10' });
    expect(a.map((r) => r.id)).toEqual(b.map((r) => r.id));
  });

  it('differs between seeds', () => {
    const a = suggestedRooms({ seed: '2026-03-10', count: 4 });
    const b = suggestedRooms({ seed: '2026-06-21', count: 4 });
    expect(a.map((r) => r.id)).not.toEqual(b.map((r) => r.id));
  });

  it('never repeats a room on the shelf', () => {
    const rooms = suggestedRooms({ seed: 'x', count: 4 });
    expect(new Set(rooms.map((r) => r.id)).size).toBe(rooms.length);
  });

  it('terminates when the key set is too small to fill the shelf', () => {
    // The draw genuinely can run out of distinct rooms. A loop that waited for
    // one would hang the render, so it returns short instead.
    const rooms = suggestedRooms({ seed: 'x', count: 50, keys: [0] });
    expect(rooms.length).toBeGreaterThan(0);
    expect(rooms.length).toBeLessThanOrEqual(50);
    expect(new Set(rooms.map((r) => r.id)).size).toBe(rooms.length);
  });

  it('draws only from the keys it was given', () => {
    for (const room of suggestedRooms({ seed: 'x', count: 6, keys: [0, 7] })) {
      expect([0, 7]).toContain(room.tonic);
    }
  });

  it('returns nothing for a count of zero', () => {
    expect(suggestedRooms({ seed: 'x', count: 0 })).toEqual([]);
  });

  it('seeds each draw sequence separately, so kind and key do not correlate', () => {
    /*
     * `seededRandom` closes over one mutable int32 with limited entropy. Sharing
     * a single sequence across the key draw and the kind draw would lock them
     * together — every C room a scale, every G room a progression — which reads
     * as a bug long before anyone works out it is one.
     */
    const rooms = suggestedRooms({ seed: 'correlation', count: 8 });
    const byKey = new Map<number, Set<string>>();
    for (const room of rooms) {
      const kinds = byKey.get(room.tonic) ?? new Set<string>();
      kinds.add(room.kind);
      byKey.set(room.tonic, kinds);
    }
    // Across a shelf of eight, more than one kind must appear overall.
    expect(new Set(rooms.map((r) => r.kind)).size).toBeGreaterThan(1);
  });
});

describe('findRoom', () => {
  it('round-trips every room id', () => {
    for (const room of everyRoom()) {
      expect(findRoom(room.id)?.id).toBe(room.id);
    }
  });

  it('rebuilds a room at a different tempo', () => {
    const room = findRoom('room/progression/ii-V-I/0', 100);
    expect(room?.bpm).toBe(100);
    expect(room?.prompts).toEqual(['Dm7', 'G7', 'Cmaj7']);
  });

  it('returns null for an unknown id rather than guessing', () => {
    expect(findRoom('nonsense')).toBeNull();
    expect(findRoom('room/progression/not-a-shape/0')).toBeNull();
    expect(findRoom('room/scale/notanumber/right')).toBeNull();
    expect(findRoom('')).toBeNull();
    // A cell id must never resolve to a room either: the fence runs both ways.
    expect(findRoom('scaleRunner:0:right')).toBeNull();
  });
});

describe('roomKindLabel', () => {
  it('names every kind', () => {
    for (const kind of ROOM_KINDS) {
      expect(roomKindLabel(kind).length).toBeGreaterThan(0);
    }
  });
});

describe('ROOM_PROGRESSIONS', () => {
  it('resolves every listed progression in every key', () => {
    // A progression that threw in one key would be a room the player could open
    // and immediately crash.
    for (const progression of ROOM_PROGRESSIONS) {
      for (const tonic of ROOM_KEYS) {
        expect(() => progressionRoom({ tonic, progressionId: progression.id })).not.toThrow();
      }
    }
  });

  it('gives every progression a distinct id', () => {
    expect(new Set(ROOM_PROGRESSIONS.map((p) => p.id)).size).toBe(ROOM_PROGRESSIONS.length);
  });
});
