/**
 * @vitest-environment jsdom
 */

/**
 * Workshop screen: it renders, it comes back, and it promises no stakes.
 *
 * Thin while the screen is a stub, but the two properties asserted here are the
 * ones the feature is defined by rather than incidental facts about the current
 * markup. Workshop exists because practice needs a surface with nothing riding
 * on it; a Workshop that started advertising stars or streak days would be a
 * different feature wearing the same name, and the scope fence that keeps it out
 * of the mastery and SRS data is only meaningful if the copy agrees with it.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Workshop } from './Workshop';

afterEach(() => {
  cleanup();
});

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

    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/personal best/i);
    expect(text).not.toMatch(/\bstar\b/i);
  });

  it('uses no staff-notation vocabulary', () => {
    // The player cannot read notation. This holds on every screen, in every
    // tooltip, for the whole app.
    render(<Workshop onBack={vi.fn()} />);

    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/\b(stave|staff|treble|bass clef|clef|sheet music)\b/i);
  });
});
