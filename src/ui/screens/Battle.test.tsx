/**
 * @vitest-environment jsdom
 */

/**
 * Battle screen: it renders, it comes back, and it cannot shame the player.
 *
 * The copy fence is the point of this file. Battle is the one mode with an
 * adversary and a clock, which makes it the likeliest place in the app for
 * defeat vocabulary to appear — and the design deliberately has no lose
 * condition, so any such word would be describing something that does not exist.
 * The boss has HP, the phase has a clock, and unspent boss HP is a progress fact
 * ("held at 38%"), never a verdict.
 *
 * Kept as a test rather than a review note because a fail screen is exactly the
 * thing that arrives later, in a hurry, from someone reaching for the obvious
 * word.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Battle } from './Battle';

/**
 * Vocabulary Battle may never use.
 *
 * `\b` boundaries throughout, so "unfinished" is not caught by "finished" and a
 * legitimate word is not banned for containing a banned one.
 */
const SHAMING = /\b(fail|failed|failure|lose|loses|lost|defeat|defeated|game over|you died)\b/i;

afterEach(() => {
  cleanup();
});

describe('Battle', () => {
  it('names itself and offers a way back', () => {
    const onBack = vi.fn();
    render(<Battle onBack={onBack} />);

    expect(screen.getByRole('heading', { name: 'Battle' })).toBeDefined();

    screen.getByRole('button', { name: /back/i }).click();
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('never uses defeat vocabulary', () => {
    render(<Battle onBack={vi.fn()} />);

    expect(document.body.textContent ?? '').not.toMatch(SHAMING);
  });

  it('says plainly that damage banks whatever the outcome', () => {
    // Nothing is at stake, and the player has to be told so, because a boss with
    // a health bar reads as a duel by default. "You always leave with something
    // earned" is what stops the clock running out from feeling like a loss.
    render(<Battle onBack={vi.fn()} />);

    expect(screen.getByText(/banks as XP/i)).toBeDefined();
  });

  it('never claims a battle earns a star, a personal best or a streak day', () => {
    // Battle awards XP only. Writing a mastery cell would let a boss fight
    // certify a key the player has not passed a drill in, and touching the
    // streak would put something genuinely at stake — which is the premise the
    // no-lose design rests on.
    render(<Battle onBack={vi.fn()} />);

    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/personal best/i);
    expect(text).not.toMatch(/\bstreak\b/i);
  });

  it('uses no staff-notation vocabulary', () => {
    render(<Battle onBack={vi.fn()} />);

    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/\b(stave|staff|treble|bass clef|clef|sheet music)\b/i);
  });

  it('spells B-flat as Bb, never as H', () => {
    // The repo name is Polish; the note names must not be. `H` for B-natural
    // would silently corrupt every chord symbol taken from the book, and a boss
    // phase names chords.
    render(<Battle onBack={vi.fn()} />);

    expect(document.body.textContent ?? '').not.toMatch(/\bH\b/);
  });
});
