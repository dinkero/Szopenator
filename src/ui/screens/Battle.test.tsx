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
 *
 * The Wave-0 fences are kept verbatim and extended, never weakened: the screen
 * has grown from a stub into a whole fight, which is precisely when a guard
 * written against a stub stops being sufficient.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { createProfile } from '../../core/profile/profile';
import { useProfileStore } from '../../game/profileStore';
import { disposeServices } from '../../game/services';
import { Battle } from './Battle';

/**
 * Vocabulary Battle may never use.
 *
 * `\b` boundaries throughout, so "unfinished" is not caught by "finished" and a
 * legitimate word is not banned for containing a banned one.
 */
const SHAMING = /\b(fail|failed|failure|lose|loses|lost|defeat|defeated|game over|you died)\b/i;

const NOW = '2026-03-10T12:00:00.000Z';

beforeEach(() => {
  // The lane is a canvas, and jsdom has no 2D context. Returning null is the
  // path `NoteLane` already guards for.
  window.HTMLCanvasElement.prototype.getContext = () => null;
  useProfileStore.setState({
    profile: createProfile(NOW),
    loaded: true,
    loadNotice: null,
    decayOnLoad: null,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  disposeServices();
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

    expect(document.body.textContent).not.toMatch(SHAMING);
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

    const text = document.body.textContent;
    expect(text).not.toMatch(/personal best/i);
    expect(text).not.toMatch(/\bstreak\b/i);
  });

  it('uses no staff-notation vocabulary', () => {
    render(<Battle onBack={vi.fn()} />);

    const text = document.body.textContent;
    expect(text).not.toMatch(/\b(stave|staff|treble|bass clef|clef|sheet music)\b/i);
  });

  it('spells B-flat as Bb, never as H', () => {
    // The repo name is Polish; the note names must not be. `H` for B-natural
    // would silently corrupt every chord symbol taken from the book, and a boss
    // phase names chords.
    render(<Battle onBack={vi.fn()} />);

    expect(document.body.textContent).not.toMatch(/\bH\b/);
  });
});

describe('the fight, before it starts', () => {
  it('shows one health bar and no player health', () => {
    // The design decision, asserted as a shape rather than as copy: a second
    // meter would describe a duel the mechanics do not contain.
    render(<Battle onBack={vi.fn()} />);

    expect(screen.getAllByRole('meter')).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/your health|player hp|lives\b/i);
  });

  it('shows the boss at full HP before a note is played', () => {
    render(<Battle onBack={vi.fn()} />);

    expect(screen.getByRole('meter').getAttribute('aria-valuenow')).toBe('100');
    expect(screen.getByText(/still standing/i)).toBeDefined();
  });

  it('names every phase of the fight up front', () => {
    // A fight whose phases were hidden would make the rotating demand feel
    // arbitrary rather than structural.
    render(<Battle onBack={vi.fn()} />);

    expect(screen.getAllByText('still to come').length).toBeGreaterThan(0);
  });

  it('offers a way to begin', () => {
    render(<Battle onBack={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Begin' })).toBeDefined();
  });

  it('lets the player choose which boss to take on', () => {
    render(<Battle onBack={vi.fn()} />);

    // A roster entry always yields the same fight, so choosing one is choosing a
    // place to return to rather than rolling the dice.
    const roster = screen.getAllByRole('button', { name: /phases/i });
    expect(roster.length).toBeGreaterThan(1);
  });

  it('names the chord the opening phase wants', () => {
    render(<Battle onBack={vi.fn()} />);

    expect(screen.getByRole('heading', { name: /this phase wants/i })).toBeDefined();
  });

  it('says plainly that chords carry no prescribed fingering', () => {
    /*
     * Hard rule 4 cuts both ways. The fingering tables cover major scales, not
     * chord voicings, so a battle displays no finger numbers — and the screen has
     * to say why, rather than leaving the player looking at blank blocks and
     * wondering what broke. It must also never imply the app saw which finger
     * was used, because MIDI cannot report that.
     */
    render(<Battle onBack={vi.fn()} />);

    expect(screen.getByText(/no finger numbers on chords/i)).toBeDefined();
    expect(document.body.textContent).not.toMatch(
      /finger (accuracy|detected|tracking)|which finger you/i
    );
  });
});

describe('accessibility of the fight furniture', () => {
  it('gives the health meter an accessible name and range', () => {
    render(<Battle onBack={vi.fn()} />);

    const meter = screen.getByRole('meter');
    expect(meter.getAttribute('aria-label')).toMatch(/health remaining/i);
    expect(meter.getAttribute('aria-valuemin')).toBe('0');
    expect(meter.getAttribute('aria-valuemax')).toBe('100');
  });

  it('labels the phase list', () => {
    render(<Battle onBack={vi.fn()} />);
    expect(screen.getByRole('list', { name: 'Phases' })).toBeDefined();
  });

  it('carries phase state as text, not only as colour', () => {
    render(<Battle onBack={vi.fn()} />);
    expect(screen.getAllByText(/in progress|still to come/i).length).toBeGreaterThan(0);
  });
});
