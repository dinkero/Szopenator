/**
 * @vitest-environment jsdom
 */

/**
 * Workshop screen: it renders, it comes back, and it promises no stakes.
 *
 * The properties asserted here are the ones the feature is *defined* by rather
 * than incidental facts about the current markup. Workshop exists because
 * practice needs a surface with nothing riding on it; a Workshop that started
 * advertising stars or streak days would be a different feature wearing the same
 * name, and the scope fence that keeps it out of the mastery and SRS data is only
 * meaningful if the copy agrees with it.
 *
 * Assertions are on accessible text and roles throughout, so a restyle that turns
 * a label into an icon fails here rather than silently making the room
 * unnavigable.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { createProfile } from '../../core/profile/profile';
import { useProfileStore } from '../../game/profileStore';
import { disposeServices } from '../../game/services';
import { Workshop } from './Workshop';

const NOW = '2026-03-10T12:00:00.000Z';

beforeEach(() => {
  // The lane is canvas; jsdom has no 2D context and the screen must not care.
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

/** The shelf element, which every shelf query is scoped to. */
function shelfElement(): HTMLElement {
  const element = document.querySelector<HTMLElement>('.workshop-shelf');
  if (element === null) throw new Error('the shelf did not render');
  return element;
}

/** Room cards currently on the shelf. */
function roomCards(): HTMLElement[] {
  return within(shelfElement()).getAllByRole('button');
}

/** The shelf's rendered text. */
function shelfText(): string {
  return shelfElement().textContent;
}

/** The tempo slider, typed, so its value can be read. */
function tempoSlider(): HTMLInputElement {
  return screen.getByRole<HTMLInputElement>('slider', { name: /tempo/i });
}

/** Everything currently on screen, as text. */
function bodyText(): string {
  return document.body.textContent;
}

/** Opens the first room card on the shelf and returns its accessible name. */
function openFirstRoom(): string {
  const card = roomCards()[0];
  if (card === undefined) throw new Error('the shelf offered no rooms');

  const name = card.textContent;
  act(() => {
    card.click();
  });
  return name;
}

describe('Workshop', () => {
  it('names itself and offers a way back', () => {
    const onBack = vi.fn();
    render(<Workshop onBack={onBack} />);

    expect(screen.getByRole('heading', { name: 'Workshop' })).toBeDefined();

    screen.getByRole('button', { name: /back/i }).click();
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('promises no stakes rather than staying silent about them', () => {
    // The absence of stakes is the whole proposition. A player who cannot tell
    // whether a loop costs them their streak will not loop freely, which is
    // precisely the behaviour the room is built to encourage.
    render(<Workshop onBack={vi.fn()} />);

    expect(screen.getByText(/streak/i).textContent).toMatch(/nothing here touches/i);
  });

  it('never claims a Workshop loop earns a star or a personal best', () => {
    // Load-bearing: Workshop must not write mastery cells or records. `cellId` is
    // a strict `drillId:tonic:hand` and the stats layer returns null on anything
    // else, so a Workshop drill id would lose data silently — and writing cells
    // would corrupt the rolling mean the scheduler ranks staleness on. The copy
    // must not promise what the data layer is forbidden to deliver.
    render(<Workshop onBack={vi.fn()} />);

    const text = bodyText();
    expect(text).not.toMatch(/personal best/i);
    expect(text).not.toMatch(/\bstar\b/i);
  });

  it('uses no staff-notation vocabulary', () => {
    // The player cannot read notation. This holds on every screen, in every
    // tooltip, for the whole app.
    render(<Workshop onBack={vi.fn()} />);

    const text = bodyText();
    expect(text).not.toMatch(/\b(stave|staff|treble|bass clef|clef|sheet music)\b/i);
  });
});

describe('the shelf', () => {
  it('offers rooms to open', () => {
    render(<Workshop onBack={vi.fn()} />);
    expect(roomCards().length).toBeGreaterThan(0);
  });

  it('names every room kind as reachable text, not colour alone', () => {
    // The kind hairline on each card is colour. Colour is never the only carrier
    // of a distinction, so the label rides beside it.
    render(<Workshop onBack={vi.fn()} />);

    const filters = screen.getByRole('group', { name: /filter rooms/i });
    for (const label of ['Scales', 'Chords', 'Progressions', 'Timing']) {
      expect(within(filters).getByRole('button', { name: label })).toBeDefined();
    }
  });

  it('filters the shelf by kind', () => {
    render(<Workshop onBack={vi.fn()} />);

    const filters = screen.getByRole('group', { name: /filter rooms/i });
    act(() => {
      within(filters).getByRole('button', { name: 'Progressions' }).click();
    });

    const cards = roomCards();
    expect(cards.length).toBeGreaterThan(0);
    for (const card of cards) {
      expect(card.textContent).toMatch(/progressions/i);
    }
  });

  it('reports which filter is active through an accessible state', () => {
    render(<Workshop onBack={vi.fn()} />);
    const filters = screen.getByRole('group', { name: /filter rooms/i });

    expect(within(filters).getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe(
      'true'
    );

    act(() => {
      within(filters).getByRole('button', { name: 'Chords' }).click();
    });

    expect(
      within(filters).getByRole('button', { name: 'Chords' }).getAttribute('aria-pressed')
    ).toBe('true');
  });

  it('shows the same shelf on every render, because the draw is seeded', () => {
    // A room list that reshuffles while the player is looking at it is not a room
    // list.
    const { unmount } = render(<Workshop onBack={vi.fn()} />);
    const first = shelfText();
    unmount();

    render(<Workshop onBack={vi.fn()} />);
    expect(shelfText()).toBe(first);
  });

  it('spells every room name the international way', () => {
    // `Bb`, never `H`. Polish note naming would silently corrupt every chord
    // symbol on the shelf.
    render(<Workshop onBack={vi.fn()} />);
    expect(shelfText()).not.toMatch(/\bH\b/);
  });
});

describe('an open room', () => {
  it('opens a room and offers a way back to the shelf', () => {
    render(<Workshop onBack={vi.fn()} />);
    openFirstRoom();

    const back = screen.getByRole('button', { name: /all rooms/i });
    expect(back).toBeDefined();

    act(() => {
      back.click();
    });
    expect(screen.getByRole('heading', { name: 'Workshop' })).toBeDefined();
  });

  it('offers a start control rather than running unasked', () => {
    // `AudioEngine.start()` must be awaited inside a user gesture, so a room that
    // auto-started would either fail silently or create a context outside one.
    render(<Workshop onBack={vi.fn()} />);
    openFirstRoom();

    expect(screen.getByRole('button', { name: 'Start' })).toBeDefined();
  });

  it('shows the tempo and lets it be steered by name', () => {
    render(<Workshop onBack={vi.fn()} />);
    openFirstRoom();

    expect(screen.getByRole('slider', { name: /tempo in beats per minute/i })).toBeDefined();
    // Icon glyphs, so the accessible name is what makes them reachable.
    expect(screen.getByRole('button', { name: 'Faster' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Slower' })).toBeDefined();
  });

  it('nudges the tempo when asked', () => {
    render(<Workshop onBack={vi.fn()} />);
    openFirstRoom();

    const before = Number(tempoSlider().value);

    act(() => {
      screen.getByRole('button', { name: 'Faster' }).click();
    });

    expect(Number(tempoSlider().value)).toBe(before + 5);
  });

  it('coaches with a concrete tempo before a single pass', () => {
    render(<Workshop onBack={vi.fn()} />);
    openFirstRoom();

    const coaching = screen.getByLabelText(/coaching/i);
    expect(coaching.textContent).toMatch(/\d+ bpm/);
  });

  it('never shames on the room screen', () => {
    render(<Workshop onBack={vi.fn()} />);
    openFirstRoom();

    const text = bodyText();
    expect(text).not.toMatch(/\b(fail|failed|wrong|lose|lost|defeat|game over)\b/i);
  });

  it('says plainly that nothing is at stake, on the room screen too', () => {
    // The shelf says it; the room has to repeat it, because the player who is
    // about to play is the one who needs to know.
    render(<Workshop onBack={vi.fn()} />);
    openFirstRoom();

    expect(screen.getByText(/no star, no streak/i)).toBeDefined();
  });

  it('shows what to play as chord symbols or letter names', () => {
    render(<Workshop onBack={vi.fn()} />);
    openFirstRoom();

    const prompts = screen.getByLabelText(/what to play/i);
    expect(prompts.textContent.length).toBeGreaterThan(0);
    expect(prompts.textContent).not.toMatch(/\b(stave|staff|clef)\b/i);
  });

  it('reports the pass count before anything has been played', () => {
    render(<Workshop onBack={vi.fn()} />);
    openFirstRoom();

    const passes = screen.getByLabelText(/passes this session/i);
    expect(passes.textContent).toMatch(/0\s*passes/i);
  });

  it('keeps the evenness ribbon, because it is what is being trained', () => {
    render(<Workshop onBack={vi.fn()} />);
    openFirstRoom();

    expect(screen.getByLabelText(/evenness of touch/i)).toBeDefined();
  });

  it('survives having no canvas context', () => {
    // jsdom has none. The lane must degrade rather than throw, or this screen is
    // untestable and the packaged app is one GPU failure from a blank room.
    expect(() => {
      render(<Workshop onBack={vi.fn()} />);
      openFirstRoom();
    }).not.toThrow();
  });

  it('never claims to know which finger was used', () => {
    // MIDI carries pitch and velocity. Fingering is prescribed, never detected.
    render(<Workshop onBack={vi.fn()} />);
    openFirstRoom();

    const text = bodyText();
    expect(text).not.toMatch(/finger (accuracy|detected|tracking)|which finger/i);
  });
});
