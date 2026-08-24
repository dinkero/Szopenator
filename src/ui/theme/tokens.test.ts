/**
 * The token rule, enforced mechanically.
 *
 * `components.css` has carried a header comment claiming "no raw hex colours"
 * since it was written, and it was untrue for the whole of that time: the
 * keyboard diagram hardcoded nine opaque hex values. A comment cannot fail, so
 * it did not, and the violation survived every review of the file.
 *
 * That matters beyond tidiness. Unlockable visual themes are a shipped feature,
 * and the 88-key diagram is the app's entire substitute for staff notation — a
 * hardcoded key colour means the second-most-looked-at surface in the game
 * silently refuses to reskin, and the unlock looks broken rather than absent.
 *
 * So the rule is a test now. It reads the stylesheets as text, which is crude,
 * and that is the point: it is the only check that runs without a browser and
 * cannot be satisfied by a component that merely happens not to render the
 * offending rule today.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const THEME_DIR = join(import.meta.dirname, '.');

/** Stylesheets that must resolve every colour through `theme.css`. */
const CONSUMER_SHEETS = ['components.css', 'progression.css', 'stats.css'];

function read(name: string): string {
  return readFileSync(join(THEME_DIR, name), 'utf8');
}

/**
 * Strips comments before matching.
 *
 * Every one of these files documents the rule by quoting an example of breaking
 * it, so a naive scan reports the prose explaining the ban as a violation of it.
 */
function withoutComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

describe('consumer stylesheets resolve colour through tokens', () => {
  it.each(CONSUMER_SHEETS)('%s declares no raw hex colours', (name) => {
    const matches = withoutComments(read(name)).match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    expect(matches).toEqual([]);
  });

  it.each(CONSUMER_SHEETS)('%s declares no bare rgb/rgba literals', (name) => {
    /*
     * A glow written `rgba(34, 231, 255, 0.3)` is a hardcoded colour wearing a
     * disguise: it survives a re-skin while everything around it changes, which
     * is worse than an obvious hex because the result is a theme that is subtly
     * wrong rather than visibly broken.
     *
     * `rgb(var(--token-rgb) / 0.3)` is the permitted form, so the match is for
     * a literal *number* immediately after the paren.
     */
    const matches = withoutComments(read(name)).match(/\brgba?\(\s*\d/g) ?? [];
    expect(matches).toEqual([]);
  });
});

describe('theme.css defines what the consumers reference', () => {
  const theme = read('theme.css');

  /** Custom properties declared anywhere in `theme.css`. */
  const declared = new Set(
    [...theme.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gim)].map((match) => match[1])
  );

  it.each(CONSUMER_SHEETS)('%s references no undefined token', (name) => {
    const used = new Set(
      [...withoutComments(read(name)).matchAll(/var\((--[a-z0-9-]+)/gi)].map((m) => m[1])
    );

    // A `var()` naming a property that does not exist resolves to `initial` and
    // renders as *something* — usually black, or an inherited value — so this
    // failure mode is invisible in a screenshot and obvious here.
    const missing = [...used].filter((token) => !declared.has(token));
    expect(missing).toEqual([]);
  });

  it('defines the keyboard diagram entirely in tokens', () => {
    // The specific violation this file was written for.
    for (const token of [
      '--key-white-top',
      '--key-white-bottom',
      '--key-black-top',
      '--key-black-bottom',
      '--key-edge',
      '--key-label',
      '--key-scale-white',
      '--key-scale-black',
      '--key-target',
      '--key-held',
    ]) {
      expect(declared.has(token)).toBe(true);
    }
  });

  it('carries a channel triple for every accent used with transparency', () => {
    // Without these there is no way to write a translucent accent that stays on
    // the token, which is what pushed `rgba()` literals into the sheets in the
    // first place.
    for (const token of [
      '--neon-cyan-rgb',
      '--neon-magenta-rgb',
      '--neon-lime-rgb',
      '--neon-amber-rgb',
      '--neon-violet-rgb',
      '--bad-rgb',
      '--void-rgb',
      '--tier-gold-rgb',
    ]) {
      expect(declared.has(token)).toBe(true);
    }
  });
});

describe('the arcade geometry is available to every screen', () => {
  const theme = read('theme.css');

  it('cuts corners rather than rounding them', () => {
    // Chamfers are the arcade-plate look and they are tokens so a panel, a
    // button and a results plate cut at the same angle instead of each picking
    // a number.
    expect(theme).toMatch(/--chamfer-sm:/);
    expect(theme).toMatch(/--chamfer-md:/);
    expect(theme).toMatch(/--chamfer-lg:/);
  });

  it('sizes its numerals from tokens', () => {
    // Numbers are the game's typography; a screen that picks its own size for a
    // score is a screen that will drift out of the ratio.
    for (const token of ['--numeral-sm', '--numeral-md', '--numeral-lg', '--numeral-xl']) {
      expect(theme).toContain(`${token}:`);
    }
  });

  it('sets the grade glyph at hero size', () => {
    // The aesthetic decision names ~140px explicitly for the results plate.
    const match = /--numeral-hero:\s*(\d+)px/.exec(theme);
    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBeGreaterThanOrEqual(120);
  });

  it('keeps the judgement pop inside the arcade ceiling', () => {
    // Past roughly 120 ms a punch-in stops reading as an impact and starts
    // reading as a transition, which is the thing it exists not to be.
    const match = /--judge-pop-ms:\s*(\d+)ms/.exec(theme);
    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBeLessThanOrEqual(120);
  });
});

describe('motion is opt-out', () => {
  it('honours prefers-reduced-motion', () => {
    // Every celebration is skippable, and nothing decorative moves if the OS
    // asked for stillness.
    expect(read('theme.css')).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  });

  it('animates nothing that forces layout on a per-frame path', () => {
    /*
     * `width`, `top`, `height` and `filter` in a keyframe block are the
     * classic frame-budget mistakes: each triggers layout or a full paint every
     * frame, and a hitch at sixteenth notes is felt by the player as a timing
     * error rather than seen as a stutter.
     *
     * Framer Motion's `width` animations on the results bars are deliberately
     * out of scope here — they run once, on a card, after the attempt is over.
     */
    for (const name of ['theme.css', ...CONSUMER_SHEETS]) {
      const blocks = withoutComments(read(name)).match(/@keyframes[^{]*\{[\s\S]*?\n\}/g) ?? [];
      for (const block of blocks) {
        expect(block).not.toMatch(/^\s*(width|height|top|left|filter)\s*:/m);
      }
    }
  });
});
