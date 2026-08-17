import { describe, expect, it } from 'vitest';
import { cellId, emptyCell, type MasteryCell } from '../core/progression/mastery';
import { TEMPO_LADDER } from '../core/exercise/timeline';
import {
  SCALE_RUNNER_ID,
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
