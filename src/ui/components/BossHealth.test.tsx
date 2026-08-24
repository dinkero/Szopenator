/**
 * @vitest-environment jsdom
 */

/**
 * The boss health bar.
 *
 * Two things worth a test rather than a look. The first is that there is exactly
 * one health bar: the player has none, and a second meter would be asserting a
 * duel that the mechanics do not contain. The second is the phase-pip
 * vocabulary — a pip whose clock ran out reads "held", never "failed", and it is
 * reachable as text rather than only as a colour.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { BossPhase } from '../../core/battle/boss';
import type { PhaseProgress } from '../../core/battle/phase';
import { BossHealth } from './BossHealth';

afterEach(() => {
  cleanup();
});

function phase(index: number, name: string): BossPhase {
  return {
    index,
    name,
    kind: index === 0 ? 'singleChord' : 'progression',
    chords: [],
    strikes: 4,
    hp: 400,
    beatsPerChord: 2,
    demand: 'Land the shape.',
  };
}

function progress(index: number, outcome: PhaseProgress['outcome']): PhaseProgress {
  return {
    phaseIndex: index,
    hp: outcome === 'cleared' ? 0 : 400,
    strikesTaken: outcome === null ? 0 : 4,
    damageDealt: outcome === 'cleared' ? 400 : 0,
    cleanStrikes: outcome === 'cleared' ? 4 : 0,
    outcome,
    strikes: [],
  };
}

const PHASES = [phase(0, 'The Cmaj7'), phase(1, 'The ii-V-I'), phase(2, 'The turnaround')];

function renderBar(overrides: Partial<Parameters<typeof BossHealth>[0]> = {}) {
  return render(
    <BossHealth
      name="Chrome Cadence"
      heldPercent={62}
      phases={PHASES}
      phaseProgress={[progress(0, 'cleared'), progress(1, null), progress(2, null)]}
      activePhaseIndex={1}
      {...overrides}
    />
  );
}

describe('BossHealth', () => {
  it('names the boss', () => {
    renderBar();
    expect(screen.getByRole('heading', { name: 'Chrome Cadence' })).toBeDefined();
  });

  it('reports the HP remaining as a meter with an accessible value', () => {
    renderBar();

    const meter = screen.getByRole('meter', { name: /health remaining/i });
    expect(meter.getAttribute('aria-valuenow')).toBe('62');
    expect(meter.getAttribute('aria-valuemin')).toBe('0');
    expect(meter.getAttribute('aria-valuemax')).toBe('100');
  });

  it('shows the percentage as text, not only as a bar', () => {
    renderBar();
    expect(screen.getByText('62')).toBeDefined();
    expect(screen.getByText(/still standing/i)).toBeDefined();
  });

  it('shows exactly one health bar, because the player has no HP', () => {
    // The design decision, asserted as a shape. A second meter would be
    // describing a duel the mechanics do not contain.
    renderBar();
    expect(screen.getAllByRole('meter')).toHaveLength(1);
  });

  it('clamps a value above 100', () => {
    renderBar({ heldPercent: 140 });
    expect(screen.getByRole('meter').getAttribute('aria-valuenow')).toBe('100');
  });

  it('clamps a value below zero', () => {
    renderBar({ heldPercent: -20 });
    expect(screen.getByRole('meter').getAttribute('aria-valuenow')).toBe('0');
  });

  it('drives the bar with a transform, never a width', () => {
    // Width triggers layout, and this bar animates on a screen that is also
    // running a canvas lane at 60 fps.
    const { container } = renderBar();
    const fill = container.querySelector('.boss-hp-fill');

    expect(fill?.getAttribute('style')).toContain('scaleX');
    expect(fill?.getAttribute('style')).not.toContain('width');
  });
});

describe('phase pips', () => {
  it('names every phase', () => {
    renderBar();
    for (const p of PHASES) {
      expect(screen.getByText(p.name)).toBeDefined();
    }
  });

  it('marks a cleared phase as cleared', () => {
    renderBar();
    expect(screen.getByText('cleared')).toBeDefined();
  });

  it('marks the live phase as in progress', () => {
    renderBar();
    expect(screen.getByText('in progress')).toBeDefined();
  });

  it('marks a phase whose clock ran out as held, never as failed', () => {
    renderBar({
      phaseProgress: [progress(0, 'held'), progress(1, null), progress(2, null)],
      activePhaseIndex: 1,
    });

    expect(screen.getByText('held')).toBeDefined();
    expect(document.body.textContent).not.toMatch(
      /\b(fail|failed|failure|lose|loses|lost|defeat|defeated|game over|you died)\b/i
    );
  });

  it('carries pip state as text, not only as colour', () => {
    // A pip is a coloured shape. Anyone not reading colour still needs the
    // state, so it is a label rather than a class name alone.
    renderBar();
    expect(screen.getByText('still to come')).toBeDefined();
  });

  it('renders without phases rather than crashing', () => {
    renderBar({ phases: [], phaseProgress: [], activePhaseIndex: 0 });
    expect(screen.getByRole('meter')).toBeDefined();
  });

  it('uses no staff-notation vocabulary', () => {
    renderBar();
    expect(document.body.textContent).not.toMatch(
      /\b(stave|staff|treble|bass clef|clef|sheet music)\b/i
    );
  });
});
