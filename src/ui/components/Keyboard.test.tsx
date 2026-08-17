/**
 * @vitest-environment jsdom
 */

import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PIANO_HIGHEST_NOTE, PIANO_LOWEST_NOTE } from '../../core/theory/pitch';
import { Keyboard } from './Keyboard';

describe('Keyboard geometry', () => {
  it('renders all 88 keys for the full piano range', () => {
    const { container } = render(<Keyboard />);
    expect(container.querySelectorAll('.key')).toHaveLength(88);
  });

  it('renders 52 white keys and 36 black keys', () => {
    // The standard 88-key split. A wrong count means the layout maths is off.
    const { container } = render(<Keyboard />);
    expect(container.querySelectorAll('.key-white')).toHaveLength(52);
    expect(container.querySelectorAll('.key-black')).toHaveLength(36);
  });

  it('starts at A0 and ends at C8', () => {
    const { container } = render(
      <Keyboard fromNote={PIANO_LOWEST_NOTE} toNote={PIANO_LOWEST_NOTE} />
    );
    // A0 is a white key, so a single-note range yields exactly one key.
    expect(container.querySelectorAll('.key')).toHaveLength(1);
    expect(PIANO_HIGHEST_NOTE - PIANO_LOWEST_NOTE + 1).toBe(88);
  });

  it('keeps every key inside the diagram horizontally', () => {
    const { container } = render(<Keyboard />);
    for (const key of container.querySelectorAll<HTMLElement>('.key')) {
      const left = Number.parseFloat(key.style.left);
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left).toBeLessThan(100);
    }
  });

  it('paints black keys after white keys so they sit on top', () => {
    const { container } = render(<Keyboard fromNote={60} toNote={72} />);
    const keys = [...container.querySelectorAll('.key')];
    const firstBlack = keys.findIndex((key) => key.classList.contains('key-black'));
    const lastWhite = keys.reduce(
      (last, key, index) => (key.classList.contains('key-white') ? index : last),
      -1
    );
    expect(firstBlack).toBeGreaterThan(lastWhite);
  });

  it('makes black keys narrower than white keys', () => {
    const { container } = render(<Keyboard fromNote={60} toNote={72} />);
    const white = container.querySelector<HTMLElement>('.key-white');
    const black = container.querySelector<HTMLElement>('.key-black');
    expect(Number.parseFloat(black?.style.width ?? '0')).toBeLessThan(
      Number.parseFloat(white?.style.width ?? '0')
    );
  });
});

describe('Keyboard state', () => {
  it('marks held notes', () => {
    const { container } = render(<Keyboard fromNote={60} toNote={72} heldNotes={[60, 64]} />);
    expect(container.querySelectorAll('.key-held')).toHaveLength(2);
  });

  it('marks target notes', () => {
    const { container } = render(<Keyboard fromNote={60} toNote={72} targetNotes={[67]} />);
    expect(container.querySelectorAll('.key-target')).toHaveLength(1);
  });

  it('tints scale notes', () => {
    const { container } = render(
      <Keyboard fromNote={60} toNote={72} scaleNotes={[60, 62, 64, 65, 67, 69, 71, 72]} />
    );
    expect(container.querySelectorAll('.key-in-scale')).toHaveLength(8);
  });
});

describe('Keyboard labels', () => {
  it('uses international note names, never the Polish H', () => {
    // B natural must read as B. H would corrupt every chord symbol downstream.
    render(<Keyboard fromNote={59} toNote={60} showLabels />);
    expect(screen.getByText('B')).toBeDefined();
    expect(screen.queryByText('H')).toBeNull();
  });

  it('spells black keys with flats when asked', () => {
    // The blues material spells black notes with flats: Bb, never A#.
    render(<Keyboard fromNote={69} toNote={71} spelling="flat" onPress={vi.fn()} />);
    expect(screen.getByLabelText('Bb4')).toBeDefined();
    expect(screen.queryByLabelText('A#4')).toBeNull();
  });

  it('spells black keys with sharps in a sharp key', () => {
    render(<Keyboard fromNote={69} toNote={71} spelling="sharp" onPress={vi.fn()} />);
    expect(screen.getByLabelText('A#4')).toBeDefined();
  });

  it('omits a black key whose anchor white key is out of range', () => {
    // Black keys are positioned relative to the white key below them, so a
    // range starting on a black key has nothing to anchor to.
    const { container } = render(<Keyboard fromNote={70} toNote={70} />);
    expect(container.querySelectorAll('.key-black')).toHaveLength(0);
  });

  it('labels only white keys, to keep the diagram legible', () => {
    const { container } = render(<Keyboard fromNote={60} toNote={72} showLabels />);
    const labels = container.querySelectorAll('.key-label');
    const whites = container.querySelectorAll('.key-white');
    expect(labels).toHaveLength(whites.length);
  });
});

describe('Keyboard interaction', () => {
  it('is not interactive without a press handler', () => {
    const { container } = render(<Keyboard fromNote={60} toNote={72} />);
    expect(container.querySelectorAll('[role="button"]')).toHaveLength(0);
  });

  it('exposes keys as buttons when interactive', () => {
    const onPress = vi.fn();
    const { container } = render(
      <Keyboard fromNote={60} toNote={72} onPress={onPress} />
    );
    expect(container.querySelectorAll('[role="button"]').length).toBeGreaterThan(0);
  });

  it('names interactive keys with letter and octave', () => {
    render(<Keyboard fromNote={60} toNote={60} onPress={vi.fn()} />);
    expect(screen.getByLabelText('C4')).toBeDefined();
  });
});
