/**
 * Tests for the latency calibration statistics.
 *
 * These are deliberately adversarial. A wrong offset here does not throw and
 * does not look wrong; it silently re-grades every future attempt and
 * invalidates every stored personal best. So the cases that matter most are the
 * ones where the honest answer is "I cannot tell you".
 */

import { describe, expect, it } from 'vitest';
import { noteOn, noteOff, sustain, type MidiEvent } from '../scoring/events';
import {
  APP_VOICED_LATENCY_CEILING_MS,
  MAX_PLAUSIBLE_OFFSET_MS,
  MAX_TRUSTED_MAD_MS,
  MIN_ACCEPTED_TAPS,
  MIN_USABLE_TAPS,
  calibrationVerdict,
  matchTaps,
  measureLatencyFromEvents,
  measureLatencyFromTaps,
  median,
  medianAbsoluteDeviation,
  tapTestPlan,
} from './latency';

/** Eight bars of quarter notes at 80 bpm: the wizard's actual test. */
function standardPlan(): readonly number[] {
  return tapTestPlan({ bpm: 80, bars: 8 }).clickTimesMs;
}

/** Taps at a constant offset from every click. */
function tapsAt(clicks: readonly number[], offsetMs: number): number[] {
  return clicks.map((c) => c + offsetMs);
}

describe('median', () => {
  it('returns 0 for empty input', () => {
    expect(median([])).toBe(0);
  });

  it('takes the middle value of an odd-length list', () => {
    expect(median([5, 1, 3])).toBe(3);
  });

  it('averages the two middle values of an even-length list', () => {
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });

  it('does not mutate its input', () => {
    const values = [3, 1, 2];
    median(values);
    expect(values).toEqual([3, 1, 2]);
  });

  it('is unmoved by a single extreme value', () => {
    expect(median([10, 11, 12, 13, 10_000])).toBe(12);
  });
});

describe('medianAbsoluteDeviation', () => {
  it('is zero for identical values', () => {
    expect(medianAbsoluteDeviation([7, 7, 7, 7])).toBe(0);
  });

  it('returns 0 for empty input', () => {
    expect(medianAbsoluteDeviation([])).toBe(0);
  });

  it('barely moves when one value is wild', () => {
    const steady = [10, 11, 12, 13, 14];
    const withOutlier = [...steady, 900];
    // This is the whole reason the MAD is used instead of a standard deviation:
    // an outlier must not inflate the threshold that is meant to catch it.
    expect(medianAbsoluteDeviation(withOutlier)).toBeLessThan(
      medianAbsoluteDeviation(steady) * 3
    );
  });
});

describe('tapTestPlan', () => {
  it('produces bars × beats clicks', () => {
    const plan = tapTestPlan({ bpm: 80, bars: 8 });
    expect(plan.clickTimesMs).toHaveLength(32);
  });

  it('spaces clicks by one beat', () => {
    const plan = tapTestPlan({ bpm: 60, bars: 2 });
    expect(plan.clickTimesMs[1]! - plan.clickTimesMs[0]!).toBeCloseTo(1000, 6);
  });

  it('leaves an unmeasured count-in before the first measured click', () => {
    const plan = tapTestPlan({ bpm: 60, bars: 1 });
    // One bar of 4/4 at 60 bpm.
    expect(plan.firstClickMs).toBeCloseTo(4000, 6);
    expect(plan.clickTimesMs[0]).toBeCloseTo(4000, 6);
  });

  it('honours a custom count-in', () => {
    const plan = tapTestPlan({ bpm: 60, bars: 1, countInBeats: 2 });
    expect(plan.firstClickMs).toBeCloseTo(2000, 6);
  });

  it('does not drift over eight bars', () => {
    const plan = tapTestPlan({ bpm: 83, bars: 8 });
    const beat = 60_000 / 83;
    const last = plan.clickTimesMs.at(-1);
    // Computed from the index rather than accumulated, so the final click is as
    // accurate as the first.
    expect(last).toBeCloseTo(plan.firstClickMs + 31 * beat, 9);
  });

  it('rejects a non-positive tempo', () => {
    expect(() => tapTestPlan({ bpm: 0, bars: 8 })).toThrow(/bpm/);
  });

  it('rejects a fractional bar count', () => {
    expect(() => tapTestPlan({ bpm: 80, bars: 1.5 })).toThrow(/bars/);
  });
});

describe('matchTaps', () => {
  it('attributes one tap to each click', () => {
    const clicks = [0, 1000, 2000];
    const { taps, unmatchedCount } = matchTaps(clicks, [20, 1020, 2020]);
    expect(taps).toHaveLength(3);
    expect(unmatchedCount).toBe(0);
    expect(taps.map((t) => t.deltaMs)).toEqual([20, 20, 20]);
  });

  it('reports a signed delta: negative early, positive late', () => {
    const { taps } = matchTaps([1000], [960]);
    expect(taps[0]!.deltaMs).toBe(-40);
    const { taps: late } = matchTaps([1000], [1040]);
    expect(late[0]!.deltaMs).toBe(40);
  });

  it('never lets one tap satisfy two clicks', () => {
    // A single tap between two clicks must not count for both.
    const { taps } = matchTaps([1000, 1100], [1050]);
    expect(taps).toHaveLength(1);
  });

  it('counts a double-tap as one measurement plus one unmatched extra', () => {
    const { taps, unmatchedCount } = matchTaps([1000], [1005, 1030]);
    expect(taps).toHaveLength(1);
    expect(taps[0]!.deltaMs).toBe(5);
    expect(unmatchedCount).toBe(1);
  });

  it('ignores taps outside the match window', () => {
    const { taps, unmatchedCount } = matchTaps([1000], [1400], { matchWindowMs: 250 });
    expect(taps).toHaveLength(0);
    expect(unmatchedCount).toBe(1);
  });

  it('takes the nearest candidate, not the first', () => {
    const { taps } = matchTaps([1000], [1100, 1010]);
    expect(taps[0]!.playedMs).toBe(1010);
  });

  it('records which click each tap belongs to', () => {
    const { taps } = matchTaps([0, 1000, 2000], [10, 2010]);
    expect(taps.map((t) => t.clickIndex)).toEqual([0, 2]);
  });
});

describe('measureLatencyFromTaps — the honest failures', () => {
  it('refuses to answer when the player tapped nothing', () => {
    const result = measureLatencyFromTaps(standardPlan(), []);
    // The critical assertion in this file: no taps must never become "0 ms".
    expect(result.offsetMs).toBeNull();
    expect(result.confidence).toBe('unusable');
    expect(result.problem).toBe('noTaps');
    expect(result.missedClickCount).toBe(32);
  });

  it('refuses when every tap missed the clicks entirely', () => {
    const clicks = standardPlan();
    // Halfway between every pair of clicks, which at 80 bpm is 375 ms out.
    const taps = clicks.map((c) => c + 375);
    const result = measureLatencyFromTaps(clicks, taps);
    expect(result.offsetMs).toBeNull();
    expect(result.problem).toBe('noMatchedTaps');
  });

  it('refuses when too few taps survive', () => {
    const clicks = standardPlan();
    const taps = tapsAt(clicks.slice(0, MIN_ACCEPTED_TAPS - 1), 18);
    const result = measureLatencyFromTaps(clicks, taps);
    expect(result.offsetMs).toBeNull();
    expect(result.problem).toBe('tooFewTaps');
  });

  it('refuses when the taps are wildly inconsistent', () => {
    const clicks = standardPlan();
    // Alternating hard early and hard late: a real average exists arithmetically
    // but means nothing.
    const taps = clicks.map((c, i) => c + (i % 2 === 0 ? -170 : 170));
    const result = measureLatencyFromTaps(clicks, taps);
    expect(result.offsetMs).toBeNull();
    expect(result.problem).toBe('inconsistent');
    expect(result.madMs).toBeGreaterThan(MAX_TRUSTED_MAD_MS);
  });

  it('refuses an offset too large to be real latency', () => {
    const clicks = tapTestPlan({ bpm: 40, bars: 8 }).clickTimesMs;
    // Consistently a quarter of a second late: consistent, but that is a player
    // tapping the wrong beat, not a cable.
    const taps = tapsAt(clicks, 240);
    const result = measureLatencyFromTaps(clicks, taps, { matchWindowMs: 400 });
    expect(result.offsetMs).toBeNull();
    expect(result.problem).toBe('implausible');
    expect(Math.abs(result.medianDeltaMs)).toBeGreaterThan(MAX_PLAUSIBLE_OFFSET_MS);
  });

  it('never reports a confidence above unusable without an offset', () => {
    const cases = [
      measureLatencyFromTaps(standardPlan(), []),
      measureLatencyFromTaps(standardPlan(), [0]),
      measureLatencyFromTaps(
        standardPlan(),
        standardPlan().map((c, i) => c + (i % 2 === 0 ? -170 : 170))
      ),
    ];
    for (const result of cases) {
      if (result.offsetMs === null) {
        expect(result.confidence).toBe('unusable');
        expect(result.problem).not.toBeNull();
      }
    }
  });

  it('throws when given no expected clicks at all', () => {
    // A caller error, not player data: there is no test to measure against.
    expect(() => measureLatencyFromTaps([], [100])).toThrow(/at least one expected click/);
  });
});

describe('measureLatencyFromTaps — real measurements', () => {
  it('recovers a constant late offset exactly', () => {
    const clicks = standardPlan();
    const result = measureLatencyFromTaps(clicks, tapsAt(clicks, 32));
    expect(result.offsetMs).toBeCloseTo(32, 6);
    expect(result.confidence).toBe('high');
    expect(result.problem).toBeNull();
  });

  it('recovers a constant early offset as a negative number', () => {
    const clicks = standardPlan();
    const result = measureLatencyFromTaps(clicks, tapsAt(clicks, -24));
    // Signed, not absolute: the direction is the whole point.
    expect(result.offsetMs).toBeCloseTo(-24, 6);
    expect(result.allEarly).toBe(true);
    expect(result.allLate).toBe(false);
  });

  it('flags a run where every tap was late', () => {
    const clicks = standardPlan();
    const result = measureLatencyFromTaps(clicks, tapsAt(clicks, 30));
    expect(result.allLate).toBe(true);
    expect(result.allEarly).toBe(false);
  });

  it('reports neither all-early nor all-late for a mixed run', () => {
    const clicks = standardPlan();
    const taps = clicks.map((c, i) => c + (i % 2 === 0 ? -8 : 8));
    const result = measureLatencyFromTaps(clicks, taps);
    expect(result.allEarly).toBe(false);
    expect(result.allLate).toBe(false);
    expect(result.offsetMs).toBeCloseTo(0, 6);
  });

  it('takes the MEAN signed offset of the surviving taps', () => {
    const clicks = standardPlan();
    // Deterministic jitter around 20 ms: mean must be 20, not the median only.
    const taps = clicks.map((c, i) => c + 20 + (i % 4) - 1.5);
    const result = measureLatencyFromTaps(clicks, taps);
    expect(result.offsetMs).toBeCloseTo(20, 6);
  });

  it('rejects one wild tap and still measures the rest correctly', () => {
    const clicks = standardPlan();
    const taps = tapsAt(clicks, 25);
    // One sneeze, 200 ms late, inside the match window.
    taps[10] = clicks[10]! + 200;

    const result = measureLatencyFromTaps(clicks, taps);
    expect(result.rejectedTapCount).toBe(1);
    // Without rejection this mean would be about 30.5 ms.
    expect(result.offsetMs).toBeCloseTo(25, 6);
  });

  it('survives several outliers in both directions', () => {
    const clicks = standardPlan();
    const taps = tapsAt(clicks, 18);
    taps[3] = clicks[3]! + 180;
    taps[9] = clicks[9]! - 160;
    taps[20] = clicks[20]! + 175;

    const result = measureLatencyFromTaps(clicks, taps);
    expect(result.rejectedTapCount).toBe(3);
    expect(result.offsetMs).toBeCloseTo(18, 6);
    expect(result.confidence).toBe('high');
  });

  it('does not throw away good taps from an unusually steady player', () => {
    const clicks = standardPlan();
    // A MAD of ~1 ms; 3× that would reject a 5 ms deviation without the floor.
    const taps = clicks.map((c, i) => c + 15 + (i % 3 === 0 ? 5 : 0));
    const result = measureLatencyFromTaps(clicks, taps);
    expect(result.rejectedTapCount).toBe(0);
    expect(result.usedTapCount).toBe(32);
  });

  it('degrades to fair confidence on a short but consistent run', () => {
    const clicks = standardPlan();
    // Between the accepted minimum and the confident minimum.
    const taps = tapsAt(clicks.slice(0, MIN_ACCEPTED_TAPS + 2), 20);
    const result = measureLatencyFromTaps(clicks, taps);
    expect(result.offsetMs).toBeCloseTo(20, 6);
    expect(result.confidence).toBe('fair');
    expect(result.usedTapCount).toBeLessThan(MIN_USABLE_TAPS);
  });

  it('degrades to fair confidence on a loose but plausible run', () => {
    const clicks = standardPlan();
    // Spread wide enough to be untidy, tight enough to still mean something.
    const taps = clicks.map((c, i) => c + 20 + (i % 2 === 0 ? -32 : 32));
    const result = measureLatencyFromTaps(clicks, taps);
    expect(result.offsetMs).toBeCloseTo(20, 6);
    expect(result.confidence).toBe('fair');
  });

  it('counts clicks the player never tapped', () => {
    const clicks = standardPlan();
    // Dropped the last eight beats entirely.
    const result = measureLatencyFromTaps(clicks, tapsAt(clicks.slice(0, 24), 15));
    expect(result.missedClickCount).toBe(8);
    expect(result.usedTapCount).toBe(24);
    expect(result.offsetMs).toBeCloseTo(15, 6);
  });

  it('counts extra notes that belong to no click', () => {
    const clicks = standardPlan();
    const taps = [...tapsAt(clicks, 12), ...clicks.map((c) => c + 30)];
    const result = measureLatencyFromTaps(clicks, taps);
    // Every click is claimed by its nearest tap; the rest are unmatched.
    expect(result.unmatchedTapCount).toBe(32);
    expect(result.offsetMs).toBeCloseTo(12, 6);
  });

  it('is not fooled by a player who double-taps every click', () => {
    const clicks = standardPlan();
    const taps = clicks.flatMap((c) => [c + 20, c + 45]);
    const result = measureLatencyFromTaps(clicks, taps);
    // The nearer tap of each pair wins; the grace notes become unmatched.
    expect(result.offsetMs).toBeCloseTo(20, 6);
    expect(result.unmatchedTapCount).toBe(32);
  });

  it('handles a player who taps only once', () => {
    const result = measureLatencyFromTaps(standardPlan(), [standardPlan()[0]! + 10]);
    expect(result.offsetMs).toBeNull();
    expect(result.problem).toBe('tooFewTaps');
    expect(result.usedTapCount).toBe(1);
  });

  it('reports median, MAD and stdev for display', () => {
    const clicks = standardPlan();
    const result = measureLatencyFromTaps(clicks, tapsAt(clicks, 40));
    expect(result.medianDeltaMs).toBeCloseTo(40, 6);
    expect(result.madMs).toBeCloseTo(0, 6);
    expect(result.stdevMs).toBeCloseTo(0, 6);
  });

  it('keeps taps in click order in the returned list', () => {
    const clicks = standardPlan();
    const result = measureLatencyFromTaps(clicks, tapsAt(clicks, 10));
    const indices = result.taps.map((t) => t.clickIndex);
    expect(indices).toEqual([...indices].sort((a, b) => a - b));
  });

  it('marks rejected taps as excluded rather than dropping them', () => {
    const clicks = standardPlan();
    const taps = tapsAt(clicks, 20);
    taps[5] = clicks[5]! + 190;
    const result = measureLatencyFromTaps(clicks, taps);
    // The UI draws every tap, greying out the ones that did not count.
    expect(result.taps).toHaveLength(32);
    expect(result.taps.filter((t) => !t.included)).toHaveLength(1);
  });

  it('measures an offset of exactly zero as a real measurement', () => {
    const clicks = standardPlan();
    const result = measureLatencyFromTaps(clicks, tapsAt(clicks, 0));
    // Distinct from the noTaps case, which returns null.
    expect(result.offsetMs).toBe(0);
    expect(result.confidence).toBe('high');
  });
});

describe('measureLatencyFromEvents', () => {
  it('measures from a MidiEvent stream', () => {
    const clicks = standardPlan();
    const events: MidiEvent[] = clicks.map((c) => noteOn(60, c + 22));
    const result = measureLatencyFromEvents(clicks, events);
    expect(result.offsetMs).toBeCloseTo(22, 6);
  });

  it('ignores note-offs and sustain events', () => {
    const clicks = standardPlan();
    const events: MidiEvent[] = [
      ...clicks.map((c) => noteOn(60, c + 15)),
      // A pedal held through the test and releases everywhere must not register
      // as taps; only onsets carry timing.
      ...clicks.map((c) => noteOff(60, c + 100)),
      sustain(true, 0),
      sustain(false, clicks.at(-1)! + 500),
    ];
    const result = measureLatencyFromEvents(clicks, events);
    expect(result.offsetMs).toBeCloseTo(15, 6);
    expect(result.unmatchedTapCount).toBe(0);
  });

  it('does not care which pitch was tapped', () => {
    const clicks = standardPlan();
    // A player wandering up the keyboard is still tapping quarter notes.
    const events: MidiEvent[] = clicks.map((c, i) => noteOn(48 + i, c + 18));
    const result = measureLatencyFromEvents(clicks, events);
    expect(result.offsetMs).toBeCloseTo(18, 6);
  });

  it('treats an empty event stream as no taps', () => {
    const result = measureLatencyFromEvents(standardPlan(), []);
    expect(result.problem).toBe('noTaps');
  });

  it('treats a stream of only sustain events as no taps', () => {
    const result = measureLatencyFromEvents(standardPlan(), [sustain(true, 10)]);
    expect(result.problem).toBe('noTaps');
  });
});

describe('calibrationVerdict', () => {
  it('recommends hybrid whenever nothing could be measured', () => {
    const result = measureLatencyFromTaps(standardPlan(), []);
    const verdict = calibrationVerdict(result);
    expect(verdict.canStore).toBe(false);
    expect(verdict.recommended).toBe('hybrid');
  });

  it('explains each failure without blaming the player', () => {
    const clicks = standardPlan();
    const problems = [
      measureLatencyFromTaps(clicks, []),
      measureLatencyFromTaps(clicks, tapsAt(clicks.slice(0, 3), 20)),
      measureLatencyFromTaps(clicks, clicks.map((c) => c + 375)),
      measureLatencyFromTaps(
        clicks,
        clicks.map((c, i) => c + (i % 2 === 0 ? -170 : 170))
      ),
    ];

    for (const result of problems) {
      const verdict = calibrationVerdict(result);
      expect(verdict.headline.length).toBeGreaterThan(0);
      expect(verdict.detail.length).toBeGreaterThan(0);
      // Copy rules: coaching, never shaming, never the word "wrong".
      expect(verdict.detail).not.toMatch(/\bwrong\b/i);
      expect(verdict.headline).not.toMatch(/\bwrong\b/i);
      expect(verdict.detail).not.toMatch(/\bfail(ed|ure)?\b/i);
      // Every failure says the stored setting is safe.
      expect(verdict.detail).toMatch(/untouched|not been changed|Nothing has been changed/i);
    }
  });

  it('allows app-voiced mode only when the round trip is genuinely tight', () => {
    const clicks = standardPlan();
    const tight = measureLatencyFromTaps(clicks, tapsAt(clicks, 8));
    expect(calibrationVerdict(tight, 6).recommended).toBe('appVoiced');
  });

  it('recommends hybrid when the output buffer pushes the round trip up', () => {
    const clicks = standardPlan();
    const result = measureLatencyFromTaps(clicks, tapsAt(clicks, 10));
    // The same input offset with a heavy output buffer is no longer tight.
    expect(calibrationVerdict(result, 60).recommended).toBe('hybrid');
    expect(calibrationVerdict(result, 60).canStore).toBe(true);
  });

  it('recommends hybrid for a large but genuine offset', () => {
    const clicks = standardPlan();
    const result = measureLatencyFromTaps(clicks, tapsAt(clicks, 48));
    const verdict = calibrationVerdict(result);
    expect(verdict.canStore).toBe(true);
    expect(verdict.recommended).toBe('hybrid');
    expect(verdict.detail).toMatch(/piano/i);
  });

  it('quotes the measured figure in the headline', () => {
    const clicks = standardPlan();
    const result = measureLatencyFromTaps(clicks, tapsAt(clicks, 37));
    expect(calibrationVerdict(result).headline).toContain('37');
  });

  it('treats the ceiling as the boundary between the two recommendations', () => {
    const clicks = standardPlan();
    const atCeiling = measureLatencyFromTaps(clicks, tapsAt(clicks, APP_VOICED_LATENCY_CEILING_MS));
    expect(calibrationVerdict(atCeiling, 0).recommended).toBe('appVoiced');

    const overCeiling = measureLatencyFromTaps(
      clicks,
      tapsAt(clicks, APP_VOICED_LATENCY_CEILING_MS + 5)
    );
    expect(calibrationVerdict(overCeiling, 0).recommended).toBe('hybrid');
  });

  it('hedges its language on a fair-confidence measurement', () => {
    const clicks = standardPlan();
    const result = measureLatencyFromTaps(clicks, tapsAt(clicks.slice(0, 8), 20));
    expect(result.confidence).toBe('fair');
    expect(calibrationVerdict(result).detail).toMatch(/roughly/i);
  });

  it('never mentions staff notation', () => {
    const clicks = standardPlan();
    const verdicts = [
      calibrationVerdict(measureLatencyFromTaps(clicks, tapsAt(clicks, 10))),
      calibrationVerdict(measureLatencyFromTaps(clicks, [])),
    ];
    for (const verdict of verdicts) {
      const text = `${verdict.headline} ${verdict.detail}`;
      expect(text).not.toMatch(/stave|staff|clef/i);
    }
  });
});
