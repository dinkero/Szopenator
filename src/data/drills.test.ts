import { describe, expect, it } from 'vitest';
import { cellId, emptyCell, type MasteryCell } from '../core/progression/mastery';
import { TEMPO_LADDER } from '../core/exercise/timeline';
import type { PitchClass } from '../core/theory/pitch';
import type { Hand } from '../core/fingering/fingering';
import { CHUNK_DRILL_ID, chunkInstancesFor } from './chunkDrills';
import {
  BACK_OFF_COMPOSITE,
  DRILLS,
  SCALE_RUNNER_ID,
  certifiesMastery,
  findDrill,
  instanceFromChunk,
  STARTER_KEYS,
  allCells,
  dailyChallenge,
  describeInstance,
  makeInstance,
  parseCellId,
  rungIndexFor,
  seedCells,
  seededRandom,
  selectQuests,
  suggestTempoBackOff,
  suggestedBpm,
} from './drills';

describe('seededRandom', () => {
  it('is deterministic for the same seed', () => {
    // The Daily Challenge must be identical all day, across restarts.
    const a = seededRandom('2026-01-15');
    const b = seededRandom('2026-01-15');
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });

  it('differs between seeds', () => {
    const a = seededRandom('2026-01-15');
    const b = seededRandom('2026-01-16');
    expect(a()).not.toBe(b());
  });

  it('stays within [0, 1)', () => {
    const random = seededRandom('seed');
    for (let i = 0; i < 200; i += 1) {
      const value = random();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});

describe('dailyChallenge', () => {
  it('is the same challenge all day', () => {
    expect(dailyChallenge('2026-01-15')).toEqual(dailyChallenge('2026-01-15'));
  });

  it('changes from day to day', () => {
    const days = ['2026-01-13', '2026-01-14', '2026-01-15', '2026-01-16', '2026-01-17'];
    const labels = new Set(days.map((d) => dailyChallenge(d).instance.label));
    // Not necessarily all distinct, but it must not be a fixed daily.
    expect(labels.size).toBeGreaterThan(1);
  });

  it('stays within the unlocked keys', () => {
    for (const day of ['2026-01-15', '2026-02-02', '2026-03-30']) {
      const challenge = dailyChallenge(day, STARTER_KEYS);
      expect(STARTER_KEYS).toContain(challenge.instance.tonic);
    }
  });

  it('never demands a tempo above 100 bpm', () => {
    // The streak must never hinge on a tempo the player cannot yet reach.
    for (let i = 1; i <= 28; i += 1) {
      const day = `2026-01-${String(i).padStart(2, '0')}`;
      expect(dailyChallenge(day).instance.bpm).toBeLessThanOrEqual(100);
    }
  });

  it('offers a clean-attempt bonus', () => {
    expect(dailyChallenge('2026-01-15').cleanBonus).toBeGreaterThan(1);
  });

  it('respects a custom unlocked-key list', () => {
    const challenge = dailyChallenge('2026-01-15', [2]);
    expect(challenge.instance.tonic).toBe(2);
  });

  it('falls back to the starter keys for an empty unlock list', () => {
    expect(STARTER_KEYS).toContain(dailyChallenge('2026-01-15', []).instance.tonic);
  });
});

describe('describeInstance', () => {
  it('uses international note names', () => {
    // Bb is B flat. The Polish H must never appear.
    expect(describeInstance(10, 'right', 80, 'quarter')).toContain('Bb major');
    expect(describeInstance(11, 'right', 80, 'quarter')).toContain('B major');
    expect(describeInstance(11, 'right', 80, 'quarter')).not.toContain('H');
  });

  it('names the hand and tempo', () => {
    const label = describeInstance(0, 'left', 90, 'eighth');
    expect(label).toContain('C major');
    expect(label).toContain('left hand');
    expect(label).toContain('90 bpm');
  });
});

describe('makeInstance', () => {
  it('derives a mastery cell id matching the progression helper', () => {
    const instance = makeInstance({ tonic: 7, hand: 'right', bpm: 80, subdivision: 'quarter' });
    expect(instance.cellId).toBe(cellId(SCALE_RUNNER_ID, 7, 'right'));
  });

  it('normalises an out-of-range tonic', () => {
    expect(makeInstance({ tonic: 14, hand: 'right', bpm: 80, subdivision: 'quarter' }).tonic).toBe(
      2
    );
  });

  it('defaults to one octave', () => {
    expect(
      makeInstance({ tonic: 0, hand: 'right', bpm: 80, subdivision: 'quarter' }).octaves
    ).toBe(1);
  });
});

describe('suggestTempoBackOff', () => {
  const instance = makeInstance({ tonic: 0, hand: 'right', bpm: 90, subdivision: 'quarter' });

  it('offers the next rung down after a pass below C', () => {
    const offer = suggestTempoBackOff(instance, { composite: 61 });
    expect(offer).not.toBeNull();
    expect(offer?.instance.bpm).toBe(80);
    expect(offer?.instance.subdivision).toBe('quarter');
  });

  it('keeps the rest of the drill identical', () => {
    const three = makeInstance({
      tonic: 5,
      hand: 'left',
      bpm: 100,
      subdivision: 'eighth',
      octaves: 3,
    });
    const offer = suggestTempoBackOff(three, { composite: 40 });
    expect(offer?.instance.tonic).toBe(5);
    expect(offer?.instance.hand).toBe('left');
    expect(offer?.instance.octaves).toBe(3);
    expect(offer?.instance.drillId).toBe(three.drillId);
    expect(offer?.instance.cellId).toBe(three.cellId);
  });

  it('steps back a subdivision at the bottom tempo of a rung group', () => {
    // The ladder is subdivisions crossed with tempos, so 60 bpm eighths back
    // off to 120 bpm quarters, not to a slower eighth.
    const slowest = makeInstance({ tonic: 0, hand: 'right', bpm: 60, subdivision: 'eighth' });
    const offer = suggestTempoBackOff(slowest, { composite: 50 });
    expect(offer?.instance.subdivision).toBe('quarter');
    expect(offer?.instance.bpm).toBe(120);
    expect(offer?.message).toContain('quarter notes at 120 bpm');
  });

  it('offers nothing at exactly the C threshold', () => {
    expect(BACK_OFF_COMPOSITE).toBe(72);
    expect(suggestTempoBackOff(instance, { composite: 72 })).toBeNull();
  });

  it('offers nothing for a grade well above the threshold', () => {
    expect(suggestTempoBackOff(instance, { composite: 95 })).toBeNull();
  });

  it('offers nothing at the bottom of the ladder', () => {
    // 60 bpm whole notes is the easiest rung there is; there is nowhere to go.
    const bottom = makeInstance({ tonic: 0, hand: 'right', bpm: 60, subdivision: 'whole' });
    expect(suggestTempoBackOff(bottom, { composite: 12 })).toBeNull();
  });

  it('offers nothing for an off-ladder tempo', () => {
    const odd = makeInstance({ tonic: 0, hand: 'right', bpm: 83, subdivision: 'quarter' });
    expect(suggestTempoBackOff(odd, { composite: 30 })).toBeNull();
  });

  it('names the crossing when the crossing notes were the loose ones', () => {
    const offer = suggestTempoBackOff(instance, {
      composite: 55,
      hits: [
        { isCrossing: false, deltaMs: 5 },
        { isCrossing: true, deltaMs: -90 },
        { isCrossing: true, deltaMs: -70 },
      ],
    });
    expect(offer?.message).toBe('Back up to 80 bpm and nail the crossing.');
  });

  it('names the crossing when a crossing note was missed entirely', () => {
    const offer = suggestTempoBackOff(instance, {
      composite: 55,
      hits: [{ isCrossing: true, deltaMs: null }],
    });
    expect(offer?.message).toContain('crossing');
  });

  it('stays generic when the crossings were solid', () => {
    const offer = suggestTempoBackOff(instance, {
      composite: 55,
      hits: [
        { isCrossing: true, deltaMs: 4 },
        { isCrossing: false, deltaMs: 150 },
      ],
    });
    expect(offer?.message).toBe('Back up to 80 bpm and let every note land clean.');
  });

  it('names the concrete tempo in both the message and the action', () => {
    const offer = suggestTempoBackOff(instance, { composite: 20 });
    expect(offer?.message).toContain('80 bpm');
    expect(offer?.actionLabel).toContain('80 bpm');
  });

  it('never shames, whatever the result', () => {
    const cases = [
      { composite: 5 },
      { composite: 55, hits: [{ isCrossing: true, deltaMs: -120 }] },
      { composite: 71.9 },
    ];
    for (const result of cases) {
      const message = suggestTempoBackOff(instance, result)?.message.toLowerCase() ?? '';
      for (const banned of ['wrong', 'fail', 'bad', 'poor']) {
        expect(message).not.toContain(banned);
      }
    }
  });
});

describe('rungIndexFor', () => {
  it('finds the ladder position', () => {
    expect(rungIndexFor('whole', 60)).toBe(0);
    expect(rungIndexFor('sixteenth', 120)).toBe(34);
  });

  it('falls back to the bottom rung for an off-ladder tempo', () => {
    // An odd bpm is a reason to award less XP, not to break the results card.
    expect(rungIndexFor('quarter', 83)).toBe(0);
  });
});

describe('suggestedBpm', () => {
  it('starts new material at the bottom of the ladder', () => {
    expect(suggestedBpm(emptyCell('scaleRunner:0:right'))).toBe(TEMPO_LADDER[0]);
  });

  it('holds the tempo while a cell is still shaky', () => {
    const cell: MasteryCell = {
      ...emptyCell('scaleRunner:0:right'),
      attempts: 3,
      bestBpm: 80,
      meanComposite: 75,
    };
    expect(suggestedBpm(cell)).toBe(80);
  });

  it('pushes up a rung once the cell is solid', () => {
    // Practice belongs at the edge of ability, not comfortably below it.
    const cell: MasteryCell = {
      ...emptyCell('scaleRunner:0:right'),
      attempts: 5,
      bestBpm: 80,
      meanComposite: 95,
    };
    expect(suggestedBpm(cell)).toBe(90);
  });

  it('does not push past the top of the ladder', () => {
    const cell: MasteryCell = {
      ...emptyCell('scaleRunner:0:right'),
      attempts: 9,
      bestBpm: 120,
      meanComposite: 99,
    };
    expect(suggestedBpm(cell)).toBe(120);
  });
});

describe('selectQuests', () => {
  it('returns two quests by default', () => {
    expect(selectQuests(seedCells(), { today: '2026-01-15' })).toHaveLength(2);
  });

  it('works for a brand-new player with no cells at all', () => {
    expect(selectQuests([], { today: '2026-01-15' })).toHaveLength(2);
  });

  it('explains why each quest was chosen', () => {
    for (const quest of selectQuests(seedCells(), { today: '2026-01-15' })) {
      expect(quest.reason.length).toBeGreaterThan(0);
    }
  });

  it('describes untouched material as new ground', () => {
    const quests = selectQuests(seedCells(), { today: '2026-01-15' });
    expect(quests[0]?.reason).toContain('New ground');
  });

  it('is deterministic for a given day', () => {
    const a = selectQuests(seedCells(), { today: '2026-01-15' });
    const b = selectQuests(seedCells(), { today: '2026-01-15' });
    expect(a.map((q) => q.instance.cellId)).toEqual(b.map((q) => q.instance.cellId));
  });

  it('honours a requested count', () => {
    expect(selectQuests(seedCells(), { today: '2026-01-15', count: 3 })).toHaveLength(3);
  });

  it('uses coaching language, never blame', () => {
    const cells = seedCells().map((c) => ({ ...c, attempts: 4, meanComposite: 60 }));
    for (const quest of selectQuests(cells, { today: '2026-01-15' })) {
      expect(quest.reason.toLowerCase()).not.toContain('wrong');
      expect(quest.reason.toLowerCase()).not.toContain('bad');
    }
  });
});

describe('cell ids', () => {
  it('round-trips through parseCellId', () => {
    const id = cellId(SCALE_RUNNER_ID, 10, 'left');
    const parsed = parseCellId(id);
    expect(parsed.drillId).toBe(SCALE_RUNNER_ID);
    expect(parsed.tonic).toBe(10);
    expect(parsed.hand).toBe('left');
  });

  it('degrades safely for a malformed id', () => {
    const parsed = parseCellId('garbage');
    expect(parsed.tonic).toBe(0);
    expect(parsed.hand).toBe('right');
  });

  it('seeds both hands for each starter key', () => {
    expect(seedCells()).toHaveLength(STARTER_KEYS.length * 2);
  });

  it('covers all 12 keys and both hands in the full grid', () => {
    const cells = allCells();
    expect(cells).toHaveLength(24);
    expect(new Set(cells.map((c) => c.id)).size).toBe(24);
  });
});

describe('instanceFromChunk', () => {
  /*
   * The adapter that made the chunk modules reachable at all.
   *
   * `chunkDrills`, `chunkTimeline` and `fingering/chunks` were complete and
   * heavily tested but imported by nothing outside their own tests, because they
   * spoke `ChunkDrillInstance` while every screen, `App`'s screen state and
   * `useDrillSession` speak `DrillInstance`. Nothing was wrong with them; there
   * was simply no bridge.
   */
  const chunkOf = (tonic: PitchClass, hand: Hand) => {
    const [chunk] = chunkInstancesFor({ tonic, hand, bpm: 70, subdivision: 'quarter' });
    if (chunk === undefined) throw new Error('expected a crossing in this range');
    return chunk;
  };

  it('produces an instance the ordinary pipeline accepts', () => {
    const instance = instanceFromChunk(chunkOf(0, 'right'));
    expect(instance.drillId).toBe(CHUNK_DRILL_ID);
    expect(instance.tonic).toBe(0);
    expect(instance.hand).toBe('right');
    expect(instance.bpm).toBe(70);
    expect(instance.subdivision).toBe('quarter');
  });

  it('carries the chunk plan, which is what makes it a chunk', () => {
    const instance = instanceFromChunk(chunkOf(0, 'right'));
    expect(instance.chunk).toBeDefined();
    expect(instance.chunk?.degree).toBe(4);
    expect(instance.chunk?.repeats).toBeGreaterThan(1);
    expect(instance.chunk?.segment.notes.length).toBeGreaterThan(1);
  });

  it('leaves an ordinary scale instance with no chunk plan at all', () => {
    // Absent rather than undefined, so "not a chunk" stays distinguishable from
    // "a chunk whose plan went missing" under exactOptionalPropertyTypes.
    const scale = makeInstance({ tonic: 0, hand: 'right', bpm: 80, subdivision: 'quarter' });
    expect('chunk' in scale).toBe(false);
  });

  it('is attributed to the parent scale cell, never a cell of its own', () => {
    // Chunk work is practice *for* the scale. A cell of its own would inflate the
    // mastery grid with per-crossing entries the player never chose.
    const instance = instanceFromChunk(chunkOf(7, 'left'));
    expect(instance.cellId).toBe(cellId(SCALE_RUNNER_ID, 7, 'left'));
  });

  it('names the crossing in the label, in letter names', () => {
    const instance = instanceFromChunk(chunkOf(10, 'right'));
    expect(instance.label).toContain('Bb major');
    expect(instance.label).not.toContain('#');
    expect(instance.label).not.toMatch(/\bH\b/);
  });

  it('reports one octave whatever range the chunk was cut from', () => {
    // A chunk spans a handful of notes; claiming the parent run's octave count
    // would be a number nothing on the screen could justify.
    const [chunk] = chunkInstancesFor({
      tonic: 0,
      hand: 'right',
      bpm: 70,
      subdivision: 'quarter',
      octaves: 2,
    });
    expect(instanceFromChunk(chunk!).octaves).toBe(1);
  });
});

describe('certifiesMastery', () => {
  it('lets Scale Runner certify', () => {
    expect(certifiesMastery(SCALE_RUNNER_ID)).toBe(true);
  });

  it('does not let the chunk drill certify', () => {
    /*
     * A chunk is five or six notes looped at a deliberately slow tempo, so it
     * grades S almost by construction, and it shares the parent scale's cell. If
     * it certified, one easy pass would award the whole scale a bronze star and a
     * `bestBpm` it never earned — and the skill tree would then gate the player on
     * that fiction.
     */
    expect(certifiesMastery(CHUNK_DRILL_ID)).toBe(false);
  });

  it('defaults to withholding certification for an unknown drill', () => {
    // Silently awarding stars for a drill nobody has reviewed is the worse of the
    // two failure modes.
    expect(certifiesMastery('chordQuest')).toBe(false);
  });

  it('agrees with the catalogue entry', () => {
    for (const drill of DRILLS) {
      expect(certifiesMastery(drill.id)).toBe(drill.certifiesMastery);
    }
  });
});

describe('the drill catalogue', () => {
  it('lists the chunk drill, so it is no longer dead code', () => {
    expect(DRILLS.map((d) => d.id)).toContain(CHUNK_DRILL_ID);
  });

  it('gives every drill a name and a summary', () => {
    for (const drill of DRILLS) {
      expect(drill.name.length).toBeGreaterThan(0);
      expect(drill.summary.length).toBeGreaterThan(0);
    }
  });

  it('finds a drill by id and returns undefined for an unknown one', () => {
    expect(findDrill(SCALE_RUNNER_ID)?.name).toBe('Scale Runner');
    expect(findDrill('nope')).toBeUndefined();
  });
});
