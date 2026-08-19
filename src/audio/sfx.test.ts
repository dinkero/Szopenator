/**
 * @vitest-environment jsdom
 */

/**
 * The sound-effects engine's guard rails.
 *
 * jsdom has no Web Audio, which is exactly the environment that matters: `Sfx` is
 * called from the input handler on every single note, so if it can throw it takes
 * the whole drill down with it — and `App.test.tsx` mounts the real screen tree
 * with no AudioContext at all.
 *
 * The *sounds* themselves cannot be asserted without ears, so what is pinned down
 * here is the contract every call site relies on and none of them re-checks: the
 * two gates (`sfxEnabled` and a started engine), the fact that nothing throws or
 * blocks, and that no voice is built before a user gesture could have created a
 * context.
 */

import { describe, expect, it, vi } from 'vitest';
import { AudioEngine } from './AudioEngine';
import { Sfx } from './sfx';

/** A real engine, deliberately never started: `start()` needs a user gesture. */
function sfx(): Sfx {
  return new Sfx(new AudioEngine());
}

/** Every public sound, so a new one cannot be added without meeting the contract. */
function fireEverything(effects: Sfx): void {
  effects.hit('perfect', 12);
  effects.hit('great', 0);
  effects.hit('good', 40);
  effects.hit('miss', 3);
  effects.miss();
  effects.comboTier(1);
  effects.comboTier(4);
  effects.comboBreak();
  effects.levelUp();
  effects.unlock();
  effects.personalBest();
  effects.confirm();
}

describe('Sfx with no Web Audio', () => {
  it('constructs without touching the audio context', () => {
    // Tone builds its global context on first use, so merely constructing must
    // not reach for a node — the singleton set is created at import time.
    expect(() => sfx()).not.toThrow();
  });

  it('swallows every sound silently', () => {
    // The input handler calls `hit` on every note. A throw here would abort the
    // bus dispatch and take the scorer and the recorder with it.
    const effects = sfx();
    expect(() => {
      fireEverything(effects);
    }).not.toThrow();
  });

  it('builds no voices before audio has started', () => {
    /*
     * `init()` is only reached through `ready()`, which checks the engine first.
     * Constructing a Tone node here would instantiate an AudioContext outside a
     * user gesture — suspended in a browser, and thrown outright in jsdom.
     */
    const engine = new AudioEngine();
    const started = vi.spyOn(engine, 'isStarted');
    const effects = new Sfx(engine);

    effects.hit('perfect');
    effects.comboTier(2);

    expect(started).toHaveBeenCalled();
    expect(engine.isStarted()).toBe(false);
  });

  it('never reaches the sfx bus while audio is stopped', () => {
    // `getSfxBus()` throws by design when `start()` has not been awaited, so the
    // guard has to run before it, not after.
    const engine = new AudioEngine();
    const bus = vi.spyOn(engine, 'getSfxBus');
    const effects = new Sfx(engine);

    fireEverything(effects);

    expect(bus).not.toHaveBeenCalled();
  });

  it('disposes cleanly when nothing was ever built', () => {
    // The crash-on-teardown case `App.test.tsx` exists to catch.
    const effects = sfx();
    expect(() => {
      effects.dispose();
    }).not.toThrow();
  });

  it('tolerates being disposed twice', () => {
    const effects = sfx();
    effects.dispose();
    expect(() => {
      effects.dispose();
    }).not.toThrow();
  });

  it('is inert after disposal', () => {
    const effects = sfx();
    effects.dispose();
    expect(() => {
      fireEverything(effects);
    }).not.toThrow();
  });
});

describe('Sfx honours the enabled flag', () => {
  it('checks the flag before the engine, so a disabled Sfx costs nothing', () => {
    /*
     * The gate that lets every call site stay simple. `useDrillSession` and the
     * skill tree both call these methods unconditionally on the same tick as the
     * event that caused them, which is the feel rule — audio response within one
     * frame, nothing blocking input — and that is only safe because the check is
     * a boolean read in here rather than a branch at each caller.
     */
    const engine = new AudioEngine();
    const started = vi.spyOn(engine, 'isStarted');
    const effects = new Sfx(engine);

    effects.setEnabled(false);
    fireEverything(effects);

    expect(started).not.toHaveBeenCalled();
  });

  it('can be re-enabled', () => {
    const engine = new AudioEngine();
    const started = vi.spyOn(engine, 'isStarted');
    const effects = new Sfx(engine);

    effects.setEnabled(false);
    effects.hit('perfect');
    expect(started).not.toHaveBeenCalled();

    effects.setEnabled(true);
    effects.hit('perfect');
    expect(started).toHaveBeenCalled();
  });

  it('starts enabled, so a fresh profile hears the game', () => {
    const engine = new AudioEngine();
    const started = vi.spyOn(engine, 'isStarted');
    new Sfx(engine).hit('perfect');
    expect(started).toHaveBeenCalled();
  });
});

describe('Sfx accepts the values its callers actually pass', () => {
  it('takes any combo tier index without checking it', () => {
    // `tierForCombo` returns 0–4 today, but the pitch mapping must not become a
    // constraint on the stem table: adding a fifth stem should change the sound,
    // not break it.
    const effects = sfx();
    expect(() => {
      for (let tier = 0; tier <= 8; tier += 1) effects.comboTier(tier);
    }).not.toThrow();
  });

  it('takes any combo value on a hit', () => {
    const effects = sfx();
    expect(() => {
      for (const combo of [0, 1, 9, 10, 250, 10_000]) effects.hit('perfect', combo);
    }).not.toThrow();
  });

  it('takes a hit with no combo at all', () => {
    expect(() => {
      sfx().hit('great');
    }).not.toThrow();
  });
});
