/**
 * @vitest-environment jsdom
 */

/**
 * The live HUD.
 *
 * Most of a restyle is not testable and should not be faked into looking
 * testable — whether the combo counter is *big enough* is a question for a
 * screenshot. What is asserted here is the part of the visual layer that is real
 * behaviour and would fail silently:
 *
 *  - the judgement punches in again for a repeated grade, which is the entire
 *    difference between an arcade judgement and a label that happens to update
 *  - `--combo-overdrive` is actually written, because Wave 0 shipped both halves
 *    of that channel with nothing connecting them
 *  - the judgement copy coaches rather than shames, which is hard rule 7 and
 *    exactly the kind of thing a visual pass quietly breaks by reaching for the
 *    obvious word
 */

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { OVERDRIVE_MAX_COMBO, OVERDRIVE_START_COMBO } from '../../audio/stems';
import { ComboCounter, Judgement, LiveStats, StemIndicator } from './Hud';
import { INITIAL_LIVE_STATE } from '../../core/scoring/live';

afterEach(() => {
  cleanup();
  document.documentElement.style.removeProperty('--combo-overdrive');
});

function overdriveVar(): string {
  return document.documentElement.style.getPropertyValue('--combo-overdrive');
}

describe('the combo counter drives overdrive', () => {
  it('leaves overdrive at zero below the top stem tier', () => {
    // There are four stems and four tiers; `--combo-intensity` is still climbing
    // here and overdrive must not start early or the two channels overlap.
    render(<ComboCounter combo={50} maxCombo={50} />);
    expect(Number(overdriveVar())).toBe(0);
  });

  it('starts overdrive exactly where the last stem enters', () => {
    render(<ComboCounter combo={OVERDRIVE_START_COMBO} maxCombo={OVERDRIVE_START_COMBO} />);
    expect(Number(overdriveVar())).toBe(0);
  });

  it('reaches full overdrive at the top of the curve', () => {
    render(<ComboCounter combo={OVERDRIVE_MAX_COMBO} maxCombo={OVERDRIVE_MAX_COMBO} />);
    expect(Number(overdriveVar())).toBe(1);
  });

  it('climbs between the two', () => {
    const middle = (OVERDRIVE_START_COMBO + OVERDRIVE_MAX_COMBO) / 2;
    render(<ComboCounter combo={middle} maxCombo={middle} />);
    expect(Number(overdriveVar())).toBeCloseTo(0.5, 2);
  });

  it('publishes to the document, not to itself', () => {
    // The consumer is the fixed full-screen background, which is not a
    // descendant of the HUD. Setting it locally would be invisible.
    const { container } = render(<ComboCounter combo={250} maxCombo={250} />);
    expect(container.firstElementChild?.getAttribute('style') ?? '').not.toContain(
      '--combo-overdrive'
    );
    expect(Number(overdriveVar())).toBe(1);
  });
});

describe('the combo counter as furniture', () => {
  it('shows the count and its caption even at zero', () => {
    // Permanently on screen: the counter is an instrument, not a notification
    // that appears once there is something to report.
    const { container } = render(<ComboCounter combo={0} maxCombo={0} />);
    expect(container.querySelector('.combo-value')?.textContent).toBe('0');
    expect(container.querySelector('.combo-caption')?.textContent).toBe('combo');
  });

  it('carries the tier on the readout so the colour can escalate', () => {
    const { container } = render(<ComboCounter combo={30} maxCombo={30} />);
    // 30 is past hat (10) and bass (25), short of arp (50).
    expect(container.querySelector('.combo-readout')?.className).toContain('tier-2');
  });
});

describe('the judgement punches in', () => {
  it('renders nothing before a note has resolved', () => {
    const { container } = render(<Judgement grade={null} deltaMs={null} sequence={0} />);
    expect(container.querySelector('.judgement')).toBeNull();
  });

  it('announces the grade in one short word', () => {
    const { container } = render(<Judgement grade="perfect" deltaMs={-4} sequence={1} />);
    const word = container.querySelector('.judgement-word')?.textContent ?? '';
    expect(word).toBe('PERFECT');
    // One word, because it has to be read in peripheral vision inside a
    // sixteenth note.
    expect(word.trim().split(/\s+/)).toHaveLength(1);
  });

  it('restarts the animation for a repeated grade', () => {
    /*
     * The defect this guards, and the whole reason `sequence` exists: two
     * consecutive PERFECTs render identical markup, so a component keyed on the
     * grade alone would leave the first word sitting on screen and the second
     * hit would produce no visible response at all. Arcade judgement is punched
     * in per event, not per distinct value.
     */
    const { container, rerender } = render(<Judgement grade="perfect" deltaMs={-4} sequence={1} />);
    const first = container.querySelector('.judgement-word');
    expect(first?.className).toContain('judgement-live');

    rerender(<Judgement grade="perfect" deltaMs={2} sequence={2} />);

    // Same element, re-triggered, rather than a new one — restarting the CSS
    // animation in place is what keeps this off React's reconciliation path.
    expect(container.querySelector('.judgement-word')).toBe(first);
    expect(first?.className).toContain('judgement-live');
  });

  it('reports the signed error, which is the part that teaches', () => {
    // "GREAT" says you were inside a window. "-38 ms" says you were rushing,
    // and only one of those is actionable.
    const { container } = render(<Judgement grade="great" deltaMs={-38} sequence={3} />);
    expect(container.querySelector('.judgement-delta')?.textContent).toContain('38 ms');
    expect(container.querySelector('.judgement-delta')?.className).toContain('delta-early');
  });

  it('marks a late note as late rather than early', () => {
    const { container } = render(<Judgement grade="good" deltaMs={64} sequence={4} />);
    expect(container.querySelector('.judgement-delta')?.className).toContain('delta-late');
  });

  it('omits the error for a note that was never played', () => {
    // A missed note has no timing to report, and inventing one would be a lie
    // about a note the player never struck.
    const { container } = render(<Judgement grade="miss" deltaMs={null} sequence={5} />);
    expect(container.querySelector('.judgement-delta')).toBeNull();
  });

  it('coaches rather than shames on a missed note', () => {
    /*
     * Hard rule 7. The obvious word for this state is "MISS", and it is a
     * verdict — it names the player's failure and implies no fix. "LATE" names
     * what happened to the note and points straight at the correction, which is
     * the same reason the drill screen never says "wrong".
     */
    const { container } = render(<Judgement grade="miss" deltaMs={null} sequence={6} />);
    const text = container.textContent;
    expect(text).not.toMatch(/\bmiss(ed)?\b|\bwrong\b|\bfail(ed)?\b|\bbad\b/i);
    expect(text).toContain('LATE');
  });

  it('is hidden from assistive technology', () => {
    /*
     * Deliberate, not an oversight. This restates at several hits per second
     * information the accuracy and note counters beside it already carry
     * accessibly; announcing it would make the drill screen unusable with a
     * screen reader rather than more usable.
     */
    const { container } = render(<Judgement grade="perfect" deltaMs={0} sequence={7} />);
    expect(container.querySelector('.judgement')?.getAttribute('aria-hidden')).toBe('true');
  });
});

describe('the stem indicator', () => {
  it('lights one slot per earned layer', () => {
    const { container } = render(<StemIndicator combo={60} />);
    // hat (10), bass (25) and arp (50) are in; pad (100) is not.
    expect(container.querySelectorAll('.stem-on')).toHaveLength(3);
    expect(container.querySelectorAll('.stem-pip')).toHaveLength(4);
  });

  it('shows every slot at zero combo, all dark', () => {
    // The unlit slots are what make the lit ones read as progress.
    const { container } = render(<StemIndicator combo={0} />);
    expect(container.querySelectorAll('.stem-pip')).toHaveLength(4);
    expect(container.querySelectorAll('.stem-on')).toHaveLength(0);
  });

  it('keeps an accessible name now that it is styled as bare LEDs', () => {
    const { container } = render(<StemIndicator combo={0} />);
    expect(container.querySelector('.stem-indicator')?.getAttribute('aria-label')).toBeTruthy();
  });
});

describe('live counters stay readable', () => {
  it('splits the note count so the denominator can recede', () => {
    // "12/34" has to read as one value, not as two numbers competing.
    const { container } = render(<LiveStats live={INITIAL_LIVE_STATE} totalNotes={34} />);
    expect(container.querySelector('.stat-of')?.textContent).toBe('/34');
  });

  it('labels every counter', () => {
    const { container } = render(<LiveStats live={INITIAL_LIVE_STATE} totalNotes={34} />);
    const labels = [...container.querySelectorAll('.stat-label')].map((n) => n.textContent);
    expect(labels).toEqual(['accuracy', 'notes', 'perfect']);
  });
});
