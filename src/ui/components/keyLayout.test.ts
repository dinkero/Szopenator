/**
 * Key geometry shared by the note highway and the 88-key diagram.
 *
 * These are pinned because the two surfaces used to compute this separately and
 * *disagreed*: the diagram placed a black key off-centre within its white-key
 * slot, matching a real instrument, while the lane centred it on the boundary
 * between two whites. Both were defensible alone; the pair meant a falling block
 * did not sit above the key it named, which quietly undermines the app's entire
 * substitute for staff notation.
 *
 * The regression is invisible in a screenshot — a few pixels of drift on a black
 * key reads as a rendering nicety rather than as a lie — so it has to be caught
 * here.
 */

import { describe, expect, it } from 'vitest';
import { PIANO_HIGHEST_NOTE, PIANO_LOWEST_NOTE, isBlackKey } from '../../core/theory/pitch';
import { countWhiteKeys, hasWhiteAnchor, keySpan, whiteKeysBefore } from './keyLayout';

describe('countWhiteKeys', () => {
  it('counts the 52 white keys of an 88-key piano', () => {
    expect(countWhiteKeys(PIANO_LOWEST_NOTE, PIANO_HIGHEST_NOTE)).toBe(52);
  });

  it('counts seven white keys in an octave', () => {
    expect(countWhiteKeys(60, 71)).toBe(7);
  });

  it('counts a single white key', () => {
    expect(countWhiteKeys(60, 60)).toBe(1);
  });

  it('counts no white keys in a lone black key', () => {
    expect(countWhiteKeys(61, 61)).toBe(0);
  });
});

describe('whiteKeysBefore', () => {
  it('is zero at the start of the range', () => {
    expect(whiteKeysBefore(60, 60)).toBe(0);
  });

  it('counts the whites below a target', () => {
    // C D E F G below A.
    expect(whiteKeysBefore(60, 69)).toBe(5);
  });

  it('does not count the target itself', () => {
    expect(whiteKeysBefore(60, 62)).toBe(1);
  });
});

describe('keySpan', () => {
  const from = 60;
  const to = 71;
  const whiteCount = countWhiteKeys(from, to);

  it('tiles the white keys edge to edge with no gaps or overlap', () => {
    let expectedLeft = 0;
    for (let note = from; note <= to; note += 1) {
      if (isBlackKey(note)) continue;
      const span = keySpan(note, from, whiteCount);
      expect(span.left).toBeCloseTo(expectedLeft, 10);
      expectedLeft += span.width;
    }
    // The whites exactly fill the diagram.
    expect(expectedLeft).toBeCloseTo(1, 10);
  });

  it('gives every white key the same width', () => {
    const widths = new Set<number>();
    for (let note = from; note <= to; note += 1) {
      if (!isBlackKey(note)) widths.add(keySpan(note, from, whiteCount).width);
    }
    expect(widths.size).toBe(1);
  });

  it('makes black keys narrower than white keys', () => {
    const white = keySpan(60, from, whiteCount).width;
    const black = keySpan(61, from, whiteCount).width;
    expect(black).toBeLessThan(white);
  });

  it('keeps every key inside the diagram', () => {
    const wide = countWhiteKeys(PIANO_LOWEST_NOTE, PIANO_HIGHEST_NOTE);
    for (let note = PIANO_LOWEST_NOTE; note <= PIANO_HIGHEST_NOTE; note += 1) {
      const span = keySpan(note, PIANO_LOWEST_NOTE, wide);
      expect(span.left).toBeGreaterThanOrEqual(0);
      expect(span.left + span.width).toBeLessThanOrEqual(1.000001);
    }
  });

  /**
   * The invariant the whole shared module exists for.
   *
   * A black key must overlap the boundary between the white key below it and
   * the one above, because that is where it sits on the instrument. Centred on
   * the boundary would be wrong; entirely inside one white key would be worse.
   */
  it('straddles the boundary between its neighbouring white keys', () => {
    for (let note = from; note <= to; note += 1) {
      if (!isBlackKey(note)) continue;
      const black = keySpan(note, from, whiteCount);
      const below = keySpan(note - 1, from, whiteCount);
      const boundary = below.left + below.width;

      expect(black.left).toBeLessThan(boundary);
      expect(black.left + black.width).toBeGreaterThan(boundary);
    }
  });

  it('places black keys off-centre, as on a real instrument', () => {
    // C# sits closer to C than D# does to D, so the two must not share an
    // offset within their slots. A single shared offset would be the "evenly
    // spaced black keys" layout that looks wrong immediately.
    const cSharp = keySpan(61, from, whiteCount);
    const dSharp = keySpan(63, from, whiteCount);
    const c = keySpan(60, from, whiteCount);
    const d = keySpan(62, from, whiteCount);

    const cSharpOffset = (cSharp.left - c.left) / c.width;
    const dSharpOffset = (dSharp.left - d.left) / d.width;

    expect(cSharpOffset).toBeLessThan(dSharpOffset);
  });

  it('orders keys left to right by pitch', () => {
    let previous = -1;
    for (let note = from; note <= to; note += 1) {
      const centre = keySpan(note, from, whiteCount).left;
      expect(centre).toBeGreaterThan(previous);
      previous = centre;
    }
  });

  it('survives a degenerate range with no white keys', () => {
    expect(() => keySpan(61, 61, 0)).not.toThrow();
  });
});

describe('hasWhiteAnchor', () => {
  it('accepts every white key', () => {
    expect(hasWhiteAnchor(60, 60)).toBe(true);
  });

  it('accepts a black key whose white neighbour is in range', () => {
    expect(hasWhiteAnchor(61, 60)).toBe(true);
  });

  it('rejects a black key at the very start of the range', () => {
    // Nothing to hang off: the diagram omits it rather than drawing it floating.
    expect(hasWhiteAnchor(61, 61)).toBe(false);
  });
});
