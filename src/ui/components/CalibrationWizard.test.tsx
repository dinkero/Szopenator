/**
 * @vitest-environment jsdom
 */

/**
 * Smoke test for the calibration wizard shell.
 *
 * The measurement itself is covered exhaustively in
 * `core/calibration/latency.test.ts`. What is asserted here is the thing only the
 * UI can get wrong: that the wizard mounts with no Web Audio and no Web MIDI, that
 * it never offers to store an offset the pure layer refused to certify, and that
 * it does not leak a running click when it closes.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { CalibrationWizard } from './CalibrationWizard';
import { disposeServices } from '../../game/services';

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});

afterEach(() => {
  cleanup();
  disposeServices();
  vi.unstubAllGlobals();
});

function renderWizard(overrides: { onApply?: (ms: number) => void } = {}) {
  const onApply = overrides.onApply ?? vi.fn();
  const onClose = vi.fn();
  render(
    <CalibrationWizard
      open
      onClose={onClose}
      onApply={onApply}
      currentOffsetMs={0}
    />
  );
  return { onApply, onClose };
}

describe('CalibrationWizard', () => {
  it('mounts with no Web Audio present', () => {
    expect(() => renderWizard()).not.toThrow();
  });

  it('renders nothing when closed', () => {
    const { container } = render(
      <CalibrationWizard
        open={false}
        onClose={vi.fn()}
        onApply={vi.fn()}
        currentOffsetMs={0}
      />
    );
    expect(container.firstChild).toBeNull();
  });

  it('opens on step 1 of 3', () => {
    renderWizard();
    expect(screen.getByText(/step 1 of 3/i)).toBeDefined();
  });

  it('offers the output-latency measurement first, per the plan', () => {
    renderWizard();
    expect(screen.getByText(/Measure output latency/i)).toBeDefined();
  });

  it('explains what step 1 measures before asking for any playing', () => {
    renderWizard();
    expect(screen.getByText(/no playing is needed yet/i)).toBeDefined();
    // The "output half only" caveat belongs with the figure itself, so it is not
    // on screen until a measurement exists to caveat. jsdom has no AudioContext,
    // so that path is exercised on real hardware rather than here.
    expect(screen.queryByText(/output half only/i)).toBeNull();
  });

  it('advances to the tap test', () => {
    renderWizard();
    act(() => {
      screen.getByText(/Skip to the tap test/i).click();
    });
    expect(screen.getByText(/step 2 of 3/i)).toBeDefined();
    expect(screen.getByText(/Start the tap test/i)).toBeDefined();
  });

  it('tells the player not to compensate for latency they can hear', () => {
    // Compensating is the one thing that would invalidate the measurement.
    renderWizard();
    act(() => {
      screen.getByText(/Skip to the tap test/i).click();
    });
    expect(screen.getByText(/do not try to compensate/i)).toBeDefined();
  });

  it('never offers to store an offset before anything is measured', () => {
    renderWizard();
    // The critical UI guarantee: no path to an unmeasured or uncertified offset.
    expect(screen.queryByText(/Use this offset/i)).toBeNull();
  });

  it('does not call onApply merely by opening and navigating', () => {
    const { onApply } = renderWizard();
    act(() => {
      screen.getByText(/Skip to the tap test/i).click();
    });
    expect(onApply).not.toHaveBeenCalled();
  });

  it('closes without throwing when audio never started', () => {
    const { onClose } = renderWizard();
    act(() => {
      screen.getByText('Close').click();
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('never mentions staff notation', () => {
    renderWizard();
    act(() => {
      screen.getByText(/Skip to the tap test/i).click();
    });
    expect(document.body.textContent).not.toMatch(/stave|staff|clef/i);
  });

  it('never uses the word "wrong" in its copy', () => {
    renderWizard();
    act(() => {
      screen.getByText(/Skip to the tap test/i).click();
    });
    expect(document.body.textContent).not.toMatch(/\bwrong\b/i);
  });
});
