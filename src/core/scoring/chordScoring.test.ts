/**
 * Chord scoring: monophonic parity first, then the adversarial cases.
 *
 * The problem this file exists to pin down, measured rather than assumed:
 *
 * | performance                              | ioiCV | evenness | composite |
 * |------------------------------------------|-------|----------|-----------|
 * | monophonic, perfectly even               | 0.00  | 100      | 100       |
 * | 4x4 chords, 7 ms roll, identical velocity| 1.97  | 0        | 80        |
 * | 4x4 chords, perfectly simultaneous       | 2.00  | 0        | 80        |
 *
 * A flawless chord performance scored *zero* on evenness, and got worse the
 * better it was played, because tighter chords mean smaller intra-chord IOIs.
 * With evenness weighted 0.2 the composite capped at 80 — a C — and gold mastery
 * needs evenness >= 85, so a chord drill could never gold. Not "wrecks the
 * metric": makes success unreachable.
 *
 * The fix regroups the signal instead of reweighting it. Reweighting per drill
 * was rejected because it makes composites non-comparable across drills, which
 * silently corrupts the mastery grid and the SRS scheduler's rolling mean.
 *
 * **Monophonic bit-parity is the load-bearing property**, and it is the first
 * describe block for that reason. If it ever fails, every stored personal best
 * and every mastery star has been silently revalued.
 */

import { describe, expect, it } from 'vitest';
import {
  CHORD_MATCH_WINDOW_MS,
  CHORD_SPREAD_TOLERANCE_MS,
  TIMING_WINDOWS,
  computeEvenness,
  computeEvennessGrouped,
  scoreAttempt,
  type EvennessSample,
} from './scoring';
import { noteOn, type MidiEvent } from './events';
import { buildTimeline, scaleExercise } from '../exercise/timeline';
import {
  FIXTURE_VELOCITY,
  arpeggiatedChordPerformance,
  chordPerformanceOctaveUp,
  chordPerformanceOmittingThird,
  chordPerformanceWithExtras,
  chordPerformanceWithHeldOver,
  chordPerformanceWithSustain,
  chordTimeline,
  commonToneProgression,
  emptyPerformance,
  fourCMajorTriads,
  iiVIinC,
  perfectChordPerformance,
  rolledChordPerformance,
} from '../testing/chordFixtures';

/** A monophonic scale timeline with no count-off, for parity comparisons. */
function scaleTimeline(bpm = 90) {
  return buildTimeline(
    scaleExercise({
      startNote: 60,
      hand: 'right',
      bpm,
      subdivision: 'eighth',
      countOffBeats: 0,
    })
  );
}

/** Plays a monophonic timeline with the given per-note deviations. */
function playScale(
  timeline: ReturnType<typeof scaleTimeline>,
  deviate: (index: number) => { deltaMs: number; velocity: number }
): MidiEvent[] {
  return timeline.notes.map((note) => {
    const { deltaMs, velocity } = deviate(note.index);
    return noteOn(note.note, note.timeMs + deltaMs, velocity);
  });
}

describe('monophonic parity', () => {
  it('reduces exactly to the ungrouped measure when every group has one note', () => {
    // The whole safety argument in one assertion. Same numbers in, same numbers
    // out — not "close enough", identical.
    const velocities = [70, 82, 64, 91, 77, 88, 73];
    const onsets = [0, 250, 495, 760, 1000, 1260, 1490];

    const ungrouped = computeEvenness(velocities, onsets);
    const grouped = computeEvennessGrouped(
      velocities.map((velocity, i) => ({
        velocity,
        onsetMs: onsets[i] ?? 0,
        groupIndex: i,
      }))
    );

    expect(grouped.score).toBe(ungrouped.score);
    expect(grouped.velocityCV).toBe(ungrouped.velocityCV);
    expect(grouped.ioiCV).toBe(ungrouped.ioiCV);
  });

  it('holds over a wide sweep of random monophonic performances', () => {
    // One hand-picked example could pass by luck. This walks a deterministic
    // spread of velocity and timing noise, since the claim is about the formula
    // and not about one input.
    let seed = 12345;
    const next = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };

    for (let trial = 0; trial < 200; trial += 1) {
      const count = 3 + Math.floor(next() * 20);
      const velocities: number[] = [];
      const onsets: number[] = [];
      let time = 0;

      for (let i = 0; i < count; i += 1) {
        velocities.push(40 + next() * 80);
        time += 200 + next() * 120;
        onsets.push(time);
      }

      const ungrouped = computeEvenness(velocities, onsets);
      const grouped = computeEvennessGrouped(
        velocities.map((velocity, i) => ({ velocity, onsetMs: onsets[i] ?? 0, groupIndex: i }))
      );

      expect(grouped.score).toBe(ungrouped.score);
    }
  });

  it('scores a monophonic attempt identically whichever path it takes', () => {
    const timeline = scaleTimeline();
    expect(timeline.isPolyphonic).toBe(false);

    const events = playScale(timeline, (i) => ({
      deltaMs: ((i % 5) - 2) * 6,
      velocity: 72 + (i % 4) * 5,
    }));

    const result = scoreAttempt(timeline, events);
    const direct = computeEvenness(
      result.hits.filter((h) => h.deltaMs !== null).map((h) => h.velocity ?? 0),
      result.hits.filter((h) => h.deltaMs !== null).map((h) => h.playedTimeMs ?? 0)
    );

    expect(result.evenness.score).toBe(direct.score);
  });

  it('reports no attack spread for monophonic material', () => {
    // Zero because a spread is undefined for a single note, not because it was
    // measured and found to be zero. The grouped path excludes the attack term
    // entirely when no group holds more than one note — which is exactly what
    // makes parity hold.
    const timeline = scaleTimeline();
    const result = scoreAttempt(
      timeline,
      playScale(timeline, () => ({ deltaMs: 0, velocity: FIXTURE_VELOCITY }))
    );

    expect(result.evenness.attackSpreadMs).toBe(0);
    expect(result.evenness.meanBalanceCV).toBe(0);
  });

  it('still scores a flawless monophonic run at 100', () => {
    // At 60 bpm every inter-onset interval is exactly 1000 ms, so this is 100
    // with no float slack. At other tempos `firstNoteMs + index * msPerNote`
    // produces intervals that differ in the last bits of a double and evenness
    // lands a whisker under — which is pre-existing behaviour, unrelated to
    // grouping, and is why this asserts at a tempo that divides cleanly.
    const timeline = scaleTimeline(60);
    const result = scoreAttempt(
      timeline,
      playScale(timeline, () => ({ deltaMs: 0, velocity: FIXTURE_VELOCITY }))
    );

    expect(result.evenness.score).toBe(100);
    expect(result.composite).toBe(100);
    expect(result.grade).toBe('S');
  });

  it('is not disturbed by the tempos where float arithmetic is untidy', () => {
    // The guard for the above: untidy tempos must still be indistinguishable
    // between the two paths, even though neither reaches a clean 100.
    for (const bpm of [70, 90, 110]) {
      const timeline = scaleTimeline(bpm);
      const events = playScale(timeline, () => ({ deltaMs: 0, velocity: FIXTURE_VELOCITY }));
      const result = scoreAttempt(timeline, events);

      expect(result.evenness.score).toBeCloseTo(100, 6);
      expect(result.grade).toBe('S');
    }
  });
});

describe('grouped evenness', () => {
  it('gives a perfectly simultaneous chord performance full marks', () => {
    // The case that scored zero before. A chord performance cannot be better
    // than this, so anything less than 100 would mean the metric is unreachable.
    const { timeline } = chordTimeline(fourCMajorTriads());
    const result = scoreAttempt(timeline, perfectChordPerformance(timeline));

    expect(timeline.isPolyphonic).toBe(true);
    expect(result.evenness.score).toBe(100);
    expect(result.composite).toBe(100);
    expect(result.grade).toBe('S');
  });

  it('lets a chord drill reach gold mastery', () => {
    // Gold requires evenness >= 85. Under the ungrouped measure the ceiling was
    // 0, so this was structurally impossible.
    const { timeline } = chordTimeline(iiVIinC());
    const result = scoreAttempt(timeline, rolledChordPerformance(timeline, 8));

    expect(result.evenness.score).toBeGreaterThanOrEqual(85);
  });

  it('gets better as the chord gets tighter, not worse', () => {
    // The perverse gradient is the real bug: under the old measure, playing a
    // chord *more* precisely lowered the score, because tighter chords mean
    // smaller intra-chord intervals.
    const { timeline } = chordTimeline(fourCMajorTriads());

    const tight = scoreAttempt(timeline, rolledChordPerformance(timeline, 4));
    const loose = scoreAttempt(timeline, rolledChordPerformance(timeline, 30));
    const sloppy = scoreAttempt(timeline, rolledChordPerformance(timeline, 60));

    expect(tight.evenness.score).toBeGreaterThan(loose.evenness.score);
    expect(loose.evenness.score).toBeGreaterThan(sloppy.evenness.score);
  });

  it('treats a chord as one onset when measuring the pulse', () => {
    // `groupIoiCV` must see three beats, not nine notes. If a chord counted as
    // several onsets the pulse measure would read the intra-chord gaps as
    // wildly uneven beats, which is the original failure.
    const { timeline } = chordTimeline(iiVIinC());
    const result = scoreAttempt(timeline, perfectChordPerformance(timeline));

    expect(result.evenness.ioiCV).toBe(0);
  });

  it('reports attack spread in milliseconds', () => {
    const { timeline } = chordTimeline(fourCMajorTriads());
    const result = scoreAttempt(timeline, rolledChordPerformance(timeline, 20));

    // Reported as a real quantity a results card can show, not as an opaque
    // index: every chord in this fixture is spread over exactly 20 ms.
    expect(result.evenness.attackSpreadMs).toBeCloseTo(20, 5);
  });

  it('reads a spread inside the perfect window as tight', () => {
    // The tolerance sits between the perfect (35) and great (70) windows on
    // purpose, so a chord landing inside `perfect` reads as together.
    expect(CHORD_SPREAD_TOLERANCE_MS).toBeGreaterThan(TIMING_WINDOWS.perfect);
    expect(CHORD_SPREAD_TOLERANCE_MS).toBeLessThan(TIMING_WINDOWS.great);

    const { timeline } = chordTimeline(fourCMajorTriads());
    const result = scoreAttempt(timeline, rolledChordPerformance(timeline, 30));

    expect(result.evenness.score).toBeGreaterThan(70);
  });

  it('zeroes the attack term once the spread reaches the tolerance', () => {
    const samples: EvennessSample[] = [];
    for (let group = 0; group < 4; group += 1) {
      // Spread exactly at tolerance; steady pulse and identical velocities, so
      // the attack term is the only one contributing.
      samples.push({ velocity: 80, onsetMs: group * 1000, groupIndex: group });
      samples.push({
        velocity: 80,
        onsetMs: group * 1000 + CHORD_SPREAD_TOLERANCE_MS,
        groupIndex: group,
      });
    }

    const result = computeEvennessGrouped(samples);
    // Two terms at zero, one saturated: a third of the ceiling lost.
    expect(result.score).toBeCloseTo(100 * (2 / 3), 5);
  });

  it('never scores within-chord velocity balance', () => {
    // Voicing the melody note louder than the inner voices is correct technique.
    // Penalising it would teach the wrong thing, so it is computed and reported
    // and deliberately kept out of the score.
    const even: EvennessSample[] = [];
    const voiced: EvennessSample[] = [];

    for (let group = 0; group < 4; group += 1) {
      const at = group * 1000;
      even.push(
        { velocity: 80, onsetMs: at, groupIndex: group },
        { velocity: 80, onsetMs: at, groupIndex: group },
        { velocity: 80, onsetMs: at, groupIndex: group }
      );
      // Same mean, melody note brought out.
      voiced.push(
        { velocity: 65, onsetMs: at, groupIndex: group },
        { velocity: 75, onsetMs: at, groupIndex: group },
        { velocity: 100, onsetMs: at, groupIndex: group }
      );
    }

    const evenResult = computeEvennessGrouped(even);
    const voicedResult = computeEvennessGrouped(voiced);

    expect(voicedResult.score).toBe(evenResult.score);
    // Reported, though, so a card can describe it without calling it a fault.
    expect(voicedResult.meanBalanceCV).toBeGreaterThan(0);
    expect(evenResult.meanBalanceCV).toBe(0);
  });

  it('still penalises chords played at inconsistent weights', () => {
    // Between-chord dynamics *are* scored: "is every chord the same weight?" is
    // the chord equivalent of even touch, and it is the thing being trained.
    const { timeline } = chordTimeline(fourCMajorTriads());

    const steady = scoreAttempt(timeline, perfectChordPerformance(timeline));
    const lumpy = scoreAttempt(
      timeline,
      timeline.notes.map((note) =>
        noteOn(note.note, note.timeMs, note.groupIndex % 2 === 0 ? 45 : 110)
      )
    );

    expect(lumpy.evenness.score).toBeLessThan(steady.evenness.score);
  });

  it('treats fewer than two samples as perfect by convention', () => {
    expect(computeEvennessGrouped([]).score).toBe(100);
    expect(computeEvennessGrouped([{ velocity: 80, onsetMs: 0, groupIndex: 0 }]).score).toBe(100);
  });
});

describe('adversarial chord cases', () => {
  it('scores a flawless ii-V-I at S', () => {
    const { timeline } = chordTimeline(iiVIinC());
    const result = scoreAttempt(timeline, perfectChordPerformance(timeline));

    expect(result.accuracy).toBe(100);
    expect(result.grade).toBe('S');
    expect(result.ghostCount).toBe(0);
  });

  it('counts extra notes as ghosts without hurting accuracy', () => {
    // Same division of labour as the monophonic path: accuracy is "did you find
    // the notes", extra notes cost combo and show up as ghosts.
    const { timeline } = chordTimeline(fourCMajorTriads());
    const result = scoreAttempt(timeline, chordPerformanceWithExtras(timeline));

    expect(result.accuracy).toBe(100);
    expect(result.ghostCount).toBe(4);
  });

  it('reads an octave error as a wrong note, not a near miss', () => {
    // Pitch must match exactly. Matching by pitch class would tell the player
    // they played something they did not.
    const { timeline } = chordTimeline(fourCMajorTriads());
    const result = scoreAttempt(timeline, chordPerformanceOctaveUp(timeline));

    expect(result.accuracy).toBe(0);
    expect(result.counts.miss).toBe(timeline.notes.length);
    expect(result.ghostCount).toBe(timeline.notes.length);
  });

  it('marks an omitted third as missing without disturbing the other tones', () => {
    const { timeline } = chordTimeline(fourCMajorTriads());
    const result = scoreAttempt(timeline, chordPerformanceOmittingThird(timeline));

    // Four triads, one tone dropped from each: eight of twelve found.
    expect(result.counts.miss).toBe(4);
    expect(result.accuracy).toBeCloseTo((8 / 12) * 100, 5);
    expect(result.ghostCount).toBe(0);
  });

  it('accepts a doubled root without inventing an expectation for it', () => {
    // A doubled root is a voicing choice, not a mistake — but the timeline asked
    // for three notes, so the fourth is honestly an extra.
    const { timeline } = chordTimeline(fourCMajorTriads());
    const events = perfectChordPerformance(timeline);
    for (const group of timeline.groups) {
      events.push(noteOn(Math.min(...group.notes) + 12, group.timeMs, FIXTURE_VELOCITY));
    }

    const result = scoreAttempt(timeline, events);
    expect(result.accuracy).toBe(100);
    expect(result.ghostCount).toBe(4);
  });

  it('is completely unaffected by the sustain pedal', () => {
    // The pedal blurs release, not attack, and onset matching is all the scorer
    // does. Any difference here would mean the pedal could buy or cost a grade.
    const { timeline } = chordTimeline(iiVIinC());

    const dry = scoreAttempt(timeline, perfectChordPerformance(timeline));
    const pedalled = scoreAttempt(timeline, chordPerformanceWithSustain(timeline));

    expect(pedalled.composite).toBe(dry.composite);
    expect(pedalled.evenness.score).toBe(dry.evenness.score);
    expect(pedalled.ghostCount).toBe(dry.ghostCount);
  });

  it('reads a note held over from the previous chord as a missed attack', () => {
    // Honest rather than generous: the scorer grades attacks, and a held note
    // has no attack. The pitch is sounding, but the player did not play it.
    //
    // Uses a progression with common tones, because a root-position ii-V-I
    // shares nothing between its first two chords and there would be nothing to
    // hold — the fixture would assert on an ordinary clean performance.
    const { timeline } = chordTimeline(commonToneProgression());
    const { events, heldCount } = chordPerformanceWithHeldOver(timeline);

    expect(heldCount).toBeGreaterThan(0);

    const result = scoreAttempt(timeline, events);

    expect(result.counts.miss).toBe(heldCount);
    expect(result.accuracy).toBeLessThan(100);
    // No ghosts: nothing extra was played, something was simply not re-struck.
    expect(result.ghostCount).toBe(0);
  });

  it('separates a rolled chord from an arpeggiated one', () => {
    const { timeline } = chordTimeline(fourCMajorTriads());

    // A roll is a chord played imprecisely: every note still inside the window.
    const rolled = scoreAttempt(timeline, rolledChordPerformance(timeline, 40), {
      matchWindowMs: CHORD_MATCH_WINDOW_MS,
    });
    // An arpeggio is a different gesture entirely: at one chord per beat its
    // later notes land a third of a beat apart, far outside any chord window.
    const arpeggiated = scoreAttempt(timeline, arpeggiatedChordPerformance(timeline), {
      matchWindowMs: CHORD_MATCH_WINDOW_MS,
    });

    expect(rolled.accuracy).toBe(100);
    expect(arpeggiated.composite).toBeLessThan(rolled.composite);

    /*
     * The mechanism is accuracy, not evenness — and that is worth stating,
     * because the intuitive expectation is the opposite.
     *
     * Only the first note of each chord matches; the rest miss and become
     * ghosts. Evenness is measured over *matched* notes, and the notes that
     * survive are one per chord, evenly spaced, so evenness stays high. It is
     * describing what was played and matched, honestly, and it is not the
     * measure that should be catching this: a player arpeggiating a chord chart
     * has an accuracy problem, and the accuracy number says so.
     */
    expect(arpeggiated.accuracy).toBeCloseTo((4 / 12) * 100, 5);
    expect(arpeggiated.ghostCount).toBe(8);
  });

  it('lets the wider chord window claim a rolled chord as one gesture', () => {
    // A roll spread past the default 180 ms window would otherwise read as
    // separate late notes rather than one chord played loosely.
    const { timeline } = chordTimeline(fourCMajorTriads());
    const events = rolledChordPerformance(timeline, 190, { offsetMs: 0 });

    const wide = scoreAttempt(timeline, events, { matchWindowMs: CHORD_MATCH_WINDOW_MS });
    expect(CHORD_MATCH_WINDOW_MS).toBeGreaterThan(180);
    expect(wide.accuracy).toBe(100);
  });

  it('scores silence as a complete miss rather than throwing', () => {
    // The player did not play. That is an answer, and a diagnosis card needs a
    // result to describe rather than an exception to handle.
    const { timeline } = chordTimeline(iiVIinC());
    const result = scoreAttempt(timeline, emptyPerformance());

    expect(result.accuracy).toBe(0);
    expect(result.grade).toBe('D');
    expect(result.counts.miss).toBe(timeline.notes.length);
    expect(result.maxCombo).toBe(0);
  });

  it('applies the latency offset to chords exactly as to single notes', () => {
    // Threaded from day one, and a chord path that ignored it would re-tune
    // every timing window for one drill type.
    const { timeline } = chordTimeline(fourCMajorTriads());
    const late = perfectChordPerformance(timeline, { offsetMs: 40 });

    const uncorrected = scoreAttempt(timeline, late);
    const corrected = scoreAttempt(timeline, late, { inputLatencyOffsetMs: 40 });

    expect(corrected.timingScore).toBeGreaterThan(uncorrected.timingScore);
    expect(corrected.composite).toBe(100);
  });
});
