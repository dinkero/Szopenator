/**
 * The boss itself, drawn procedurally.
 *
 * Battle had a health bar, a phase list and a wall of instructional prose, and
 * no boss — vision confirmed the screen contained "only text, UI panels, and a
 * health bar". A fight against a progress meter is a form, not a fight. This is
 * the thing the player is hitting.
 *
 * ## Why it is generated rather than drawn
 *
 * A binary asset is not available: `index.html` sets `script-src 'self'` with no
 * remote anything, and a sprite sheet would also have to be redrawn for every
 * unlockable theme. A procedural boss reads its palette from the same tokens as
 * the rest of the app, so it reskins for free — and because the geometry is a
 * function of a seed, every boss in the roster looks like a different creature
 * without anyone drawing one.
 *
 * The seed is the boss name. `data/bosses` already guarantees a boss is a pure
 * function of its roster entry, so deriving the silhouette from the name keeps
 * that promise: Chrome Cadence is the same creature every time it is entered.
 *
 * ## What it reacts to, and why those three
 *
 * The three signals the fight already produces, rather than a fourth invented
 * for decoration:
 *
 *  - **Damage** — a strike lands and the core flinches, the plates scatter, the
 *    silhouette flashes to the grade colour. This is the feedback the screen was
 *    missing entirely: previously a clean chord moved a bar by a few pixels.
 *  - **Phase** — each phase rotates the plate ring further open and shifts the
 *    creature's colour toward the phase token, so "it changed" is visible before
 *    the phase name is read.
 *  - **Combo** — drives the same `--combo-intensity` curve the mix and the lane
 *    already escalate on, so a long clean run brightens the boss on exactly the
 *    beat a stem enters, rather than on a parallel signal of its own.
 *
 * ## Performance
 *
 * Canvas 2D, one rAF loop, and it obeys the same rules as `NoteLane` because it
 * is running beside it on the same screen. Every per-frame value lives in a ref;
 * nothing is lifted into React state. The plate ring is a fixed-size array
 * allocated once and mutated in place, and the debris pool is capped, for the
 * reason the lane's is: an allocation per hit means a GC hitch, and a hitch at
 * chord tempo is felt by the player as a timing error.
 *
 * Colours resolve through `themeColour()` at loop setup rather than per frame,
 * because reading a computed style forces a style recalculation.
 *
 * Purely decorative, so it is `aria-hidden`: every fact it depicts — name, HP,
 * phase state — is already text in `BossHealth`, which is what the component
 * tests assert on. A canvas cannot be read by a screen reader and must not be
 * the only carrier of anything.
 */

import { useEffect, useRef } from 'react';

export interface BossAvatarProps {
  /** Seeds the silhouette. The boss name, so a boss always looks like itself. */
  readonly seed: string;
  /** Boss HP remaining, 0–100. Drives damage state and colour. */
  readonly heldPercent: number;
  /** Index of the live phase. Escalates the form. */
  readonly phaseIndex: number;
  readonly phaseCount: number;
  /** Live combo, for the shared escalation curve. */
  readonly combo: number;
  /**
   * Identity of the most recently resolved strike, or `null` for none.
   *
   * An id rather than the `ResolvedStrike`, and an id rather than a counter. The
   * avatar needs to know *that* something landed and how hard; passing the
   * object would couple this component to `core/battle` for two numbers. An id
   * additionally makes the trigger idempotent without anyone having to hold
   * mutable state to produce it: the draw loop compares against the last id it
   * reacted to, so a re-render carrying the same strike is not a second hit, and
   * the screen never has to write a ref during render to derive it.
   */
  readonly strikeId: string | null;
  /** How hard the last strike landed, 0–1. Scales the flinch and the debris. */
  readonly strikePower: number;
  /** True when the last strike was a clean one, for the colour of the flash. */
  readonly strikeClean: boolean;
  /** Quiet, idle state before the fight starts. */
  readonly active: boolean;
}

/** Colours are read from CSS variables so the theme stays restylable. */
function themeColour(name: string, fallback: string): string {
  if (typeof getComputedStyle === 'undefined') return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value === '' ? fallback : value;
}

/**
 * A deterministic 0–1 source from a string.
 *
 * Small on purpose: this seeds a silhouette, not a fight. `data/drills` owns the
 * app's real seeded generator, but `ui/` importing it to pick a polygon would
 * couple a decoration to the curriculum's random stream — and advancing that
 * stream from a draw loop is exactly the kind of coupling that makes a "cosmetic"
 * change alter which drill a player is given.
 */
function seededUnit(seed: string): () => number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return () => {
    hash = Math.imul(hash ^ (hash >>> 15), 2246822507);
    hash = Math.imul(hash ^ (hash >>> 13), 3266489909);
    return ((hash ^= hash >>> 16) >>> 0) / 4294967296;
  };
}

/** Armour plates orbiting the core. Fixed count: the pool is never resized. */
const PLATE_COUNT = 9;

/**
 * Debris ceiling.
 *
 * Sized like the lane's spark pool and for the same reason — past the cap,
 * particles are dropped rather than queued. A dropped shard is not felt; a
 * dropped frame is felt as a timing error.
 */
const DEBRIS_POOL = 48;

interface Plate {
  /** Angle around the core, radians. */
  angle: number;
  /** Distance from the core, in units of core radius. */
  radius: number;
  /** Angular half-width. */
  spread: number;
  /** Per-plate drift, so the ring never rotates as one rigid object. */
  drift: number;
  /** 0 = seated, 1 = blown fully outward. Decays back after a hit. */
  displaced: number;
}

interface Shard {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Remaining lifetime in ms; <= 0 means dead and reusable. */
  life: number;
  size: number;
  spin: number;
  angle: number;
}

export function BossAvatar({
  seed,
  heldPercent,
  phaseIndex,
  phaseCount,
  combo,
  strikeId,
  strikePower,
  strikeClean,
  active,
}: BossAvatarProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Every value the loop reads lives in a ref. Synced in an effect rather than
  // during render, because React can discard a render and mutating a ref there
  // would publish state that was never committed.
  const state = useRef({
    heldPercent,
    phaseIndex,
    phaseCount,
    combo,
    strikeId,
    strikePower,
    strikeClean,
    active,
  });

  useEffect(() => {
    state.current = {
      heldPercent,
      phaseIndex,
      phaseCount,
      combo,
      strikeId,
      strikePower,
      strikeClean,
      active,
    };
  }, [heldPercent, phaseIndex, phaseCount, combo, strikeId, strikePower, strikeClean, active]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;

    // jsdom returns null here, and `App.test.tsx` mounts the real screen tree
    // with no canvas support. Bailing out leaves an empty element rather than
    // throwing, which is the same contract `NoteLane` keeps.
    const context = canvas.getContext('2d');
    if (context === null) return;

    const colours = {
      core: themeColour('--boss-hp', '#ff2ea6'),
      shell: themeColour('--neon-violet', '#a86bff'),
      live: themeColour('--phase-live', '#22e7ff'),
      clean: themeColour('--grade-perfect', '#22e7ff'),
      graze: themeColour('--phase-held', '#ffb62e'),
      well: themeColour('--bg-well', '#02030a'),
      line: themeColour('--line-strong', 'rgba(140,160,210,0.3)'),
    };

    const random = seededUnit(seed);

    // Allocated once, mutated in place, never resized.
    const plates: Plate[] = Array.from({ length: PLATE_COUNT }, (_, index) => ({
      angle: (index / PLATE_COUNT) * Math.PI * 2 + random() * 0.4,
      radius: 1.5 + random() * 0.5,
      spread: 0.16 + random() * 0.16,
      drift: (random() - 0.5) * 0.0004,
      displaced: 0,
    }));

    const debris: Shard[] = Array.from({ length: DEBRIS_POOL }, () => ({
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      life: 0,
      size: 0,
      spin: 0,
      angle: 0,
    }));

    // The core silhouette: a closed blob whose vertex radii are seeded, so each
    // boss has a different outline rather than every boss being a circle.
    const VERTICES = 11;
    const outline = Array.from({ length: VERTICES }, () => 0.78 + random() * 0.34);

    let frame = 0;
    let last = performance.now();
    /** Decaying impact energy, 0–1. Drives flinch, flash and shake. */
    let impact = 0;
    let seenStrike = state.current.strikeId;
    let flashClean = true;
    let spin = 0;
    let pulse = 0;

    const resize = (): void => {
      const ratio = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.floor(rect.width * ratio));
      canvas.height = Math.max(1, Math.floor(rect.height * ratio));
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);

    /** Wakes `count` dead shards. Never allocates; over budget, simply drops. */
    const burst = (cx: number, cy: number, power: number): void => {
      let woken = 0;
      const wanted = Math.round(6 + power * 10);
      for (const shard of debris) {
        if (woken >= wanted) break;
        if (shard.life > 0) continue;

        const angle = Math.random() * Math.PI * 2;
        const speed = 0.06 + Math.random() * 0.16 * (0.5 + power);
        shard.x = cx;
        shard.y = cy;
        shard.vx = Math.cos(angle) * speed;
        shard.vy = Math.sin(angle) * speed;
        shard.life = 420 + Math.random() * 380;
        shard.size = 2 + Math.random() * 4;
        shard.angle = Math.random() * Math.PI;
        shard.spin = (Math.random() - 0.5) * 0.01;
        woken += 1;
      }
    };

    const draw = (now: number): void => {
      const deltaMs = Math.min(48, now - last);
      last = now;

      const current = state.current;
      const rect = canvas.getBoundingClientRect();
      const width = rect.width;
      const height = rect.height;

      context.clearRect(0, 0, width, height);
      if (width < 8 || height < 8) {
        frame = requestAnimationFrame(draw);
        return;
      }

      // A new strike arrived since the last frame.
      if (current.strikeId !== null && current.strikeId !== seenStrike) {
        seenStrike = current.strikeId;
        impact = Math.min(1, impact + 0.5 + current.strikePower * 0.5);
        flashClean = current.strikeClean;
        for (const plate of plates) {
          plate.displaced = Math.min(1, plate.displaced + 0.5 + current.strikePower * 0.5);
        }
        burst(width / 2, height / 2, current.strikePower);
      }

      // Exponential decay, framerate-independent so the flinch lasts the same
      // wall-clock time on a 60Hz and a 144Hz display.
      impact *= Math.exp(-deltaMs / 130);

      /*
       * The same escalation curve the mix and the lane use.
       *
       * Recomputed from the combo rather than read from the CSS variable,
       * because reading a computed style every frame forces a style
       * recalculation — the exact cost this component is written to avoid.
       * The tiers are the plan's: 10 / 25 / 50 / 100.
       */
      const intensity = Math.min(1, current.combo / 100);

      const held = Math.min(100, Math.max(0, current.heldPercent)) / 100;
      // Wounded bosses are agitated: the ring spins faster and the core beats
      // harder as HP falls, so the fight visibly escalates without a number.
      const rage = 1 - held;

      spin += deltaMs * (0.00012 + rage * 0.00028 + intensity * 0.0002);
      pulse += deltaMs * (0.0022 + rage * 0.0026);

      const cx = width / 2;
      const cy = height / 2;
      const base = Math.min(width, height) * 0.5;
      // The core shrinks as HP drains — the boss is visibly being worn down,
      // which is the one thing the bar alone could never show at a glance.
      const coreRadius = base * (0.3 + held * 0.14);

      context.save();

      // Flinch: the whole creature recoils. On a wrapper transform this would
      // be a CSS shake, but everything here is one canvas, so it is a translate
      // — and it never moves the lane or the hit line, which are separate
      // elements the player is aiming at.
      if (impact > 0.002) {
        const shake = impact * 7;
        context.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
      }

      /* ---- glow field ------------------------------------------------- */

      const auraColour = flashClean ? colours.clean : colours.graze;
      const aura = context.createRadialGradient(cx, cy, coreRadius * 0.2, cx, cy, base * 1.05);
      aura.addColorStop(
        0,
        withAlpha(impact > 0.02 ? auraColour : colours.core, 0.34 + impact * 0.4)
      );
      aura.addColorStop(0.55, withAlpha(colours.shell, 0.14 + intensity * 0.12));
      aura.addColorStop(1, withAlpha(colours.well, 0));
      context.fillStyle = aura;
      context.beginPath();
      context.arc(cx, cy, base * 1.05, 0, Math.PI * 2);
      context.fill();

      /* ---- armour ring ------------------------------------------------ */

      /*
       * Each phase opens the ring further.
       *
       * The plates are the boss's guard, and a fight that is one phase from over
       * should not look like a fight that has just begun. Escalating the gap
       * makes phase progress legible from across the room, before the phase name
       * is read — which is the arcade rule the screen was breaking by carrying
       * phase state only as small text.
       */
      const phaseOpen =
        current.phaseCount > 1 ? current.phaseIndex / Math.max(1, current.phaseCount - 1) : 0;

      for (const plate of plates) {
        plate.angle += plate.drift * deltaMs;
        plate.displaced *= Math.exp(-deltaMs / 240);

        const distance =
          coreRadius * (plate.radius + phaseOpen * 0.5 + plate.displaced * 0.55 + impact * 0.2);
        const angle = plate.angle + spin;

        context.save();
        context.translate(cx + Math.cos(angle) * distance, cy + Math.sin(angle) * distance);
        context.rotate(angle + Math.PI / 2);

        const plateWidth = coreRadius * plate.spread * 2.4;
        const plateHeight = coreRadius * (0.2 + intensity * 0.05);

        // A cut quad, matching the chamfered plates the rest of the UI is built
        // from, rather than a rounded pill.
        context.beginPath();
        context.moveTo(-plateWidth / 2, -plateHeight / 2);
        context.lineTo(plateWidth / 2, -plateHeight / 2);
        context.lineTo(plateWidth / 2, plateHeight / 2 - plateHeight * 0.4);
        context.lineTo(plateWidth / 2 - plateHeight * 0.5, plateHeight / 2);
        context.lineTo(-plateWidth / 2, plateHeight / 2);
        context.closePath();

        context.fillStyle = withAlpha(colours.shell, 0.5 + plate.displaced * 0.4);
        context.fill();
        context.strokeStyle = withAlpha(
          plate.displaced > 0.05 ? auraColour : colours.live,
          0.35 + plate.displaced * 0.6 + intensity * 0.2
        );
        context.lineWidth = 1.5;
        context.stroke();
        context.restore();
      }

      /* ---- core ------------------------------------------------------- */

      const beat = Math.sin(pulse) * 0.5 + 0.5;
      const radius = coreRadius * (0.94 + beat * 0.06 + impact * 0.12);

      context.beginPath();
      for (let index = 0; index <= VERTICES; index += 1) {
        const vertex = index % VERTICES;
        const angle = (vertex / VERTICES) * Math.PI * 2 + spin * 0.4;
        // The outline wobbles with the beat so the creature reads as breathing
        // rather than as a spinning polygon.
        // `?? 1` for the index signature rather than because it can miss:
        // `vertex` is always in range by construction.
        const wobble = (outline[vertex] ?? 1) + Math.sin(pulse * 0.7 + vertex) * 0.03 * (1 + rage);
        const x = cx + Math.cos(angle) * radius * wobble;
        const y = cy + Math.sin(angle) * radius * wobble;
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      }
      context.closePath();

      const body = context.createLinearGradient(cx, cy - radius, cx, cy + radius);
      body.addColorStop(0, withAlpha(colours.core, 0.95));
      body.addColorStop(1, withAlpha(colours.shell, 0.72));
      context.fillStyle = body;
      context.fill();

      // Struck: the silhouette flashes to the grade colour for as long as the
      // impact energy lasts.
      if (impact > 0.02) {
        context.fillStyle = withAlpha(auraColour, impact * 0.6);
        context.fill();
      }

      context.strokeStyle = withAlpha(colours.clean, 0.4 + intensity * 0.4 + impact * 0.4);
      context.lineWidth = 2;
      context.stroke();

      /* ---- eye -------------------------------------------------------- */

      /*
       * One eye, and it narrows as the boss is worn down.
       *
       * The cheapest way to make a shape read as a creature rather than as a
       * loading spinner, which is what the ring alone looked like. It closes to
       * a slit at low HP, so "nearly beaten" is legible without reading the
       * number.
       */
      const eyeOpen = 0.28 + held * 0.5 - impact * 0.22;
      context.save();
      context.translate(cx, cy);
      context.scale(1, Math.max(0.08, eyeOpen));
      context.beginPath();
      context.arc(0, 0, radius * 0.34, 0, Math.PI * 2);
      context.fillStyle = withAlpha(colours.well, 0.92);
      context.fill();
      context.strokeStyle = withAlpha(auraColour, 0.7 + impact * 0.3);
      context.lineWidth = 2;
      context.stroke();
      context.restore();

      // The pupil tracks the beat, and blazes on a hit.
      context.beginPath();
      context.arc(cx, cy, radius * (0.1 + beat * 0.02 + impact * 0.06), 0, Math.PI * 2);
      context.fillStyle = withAlpha(impact > 0.02 ? auraColour : colours.live, 0.9);
      context.fill();

      /* ---- debris ----------------------------------------------------- */

      for (const shard of debris) {
        if (shard.life <= 0) continue;
        shard.life -= deltaMs;
        shard.x += shard.vx * deltaMs;
        shard.y += shard.vy * deltaMs;
        // Slight drag rather than gravity: this is a creature in a void, not a
        // fountain, so shards coast outward and fade.
        shard.vx *= 0.992;
        shard.vy *= 0.992;
        shard.angle += shard.spin * deltaMs;

        const alpha = Math.max(0, Math.min(1, shard.life / 500));
        context.save();
        context.translate(shard.x, shard.y);
        context.rotate(shard.angle);
        context.fillStyle = withAlpha(auraColour, alpha * 0.9);
        context.fillRect(-shard.size / 2, -shard.size / 2, shard.size, shard.size);
        context.restore();
      }

      context.restore();

      frame = requestAnimationFrame(draw);
    };

    frame = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
    // Re-created only when the creature itself changes identity. Every live
    // value arrives through the ref, so a hit never restarts the loop.
  }, [seed]);

  return <canvas ref={canvasRef} className="boss-avatar" aria-hidden="true" />;
}

/**
 * Applies an alpha to a token colour.
 *
 * Tokens resolve to hex or to `rgb()`, and canvas has no equivalent of CSS's
 * relative colour syntax, so this is the one place a colour is taken apart.
 * `color-mix()` is not usable here because the canvas context needs a concrete
 * string. It never invents a colour — the input always comes from a token.
 */
function withAlpha(colour: string, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, alpha));

  if (colour.startsWith('#')) {
    const hex = colour.slice(1);
    const full =
      hex.length === 3
        ? hex
            .split('')
            .map((char) => char + char)
            .join('')
        : hex;
    const value = Number.parseInt(full.slice(0, 6), 16);
    if (Number.isNaN(value)) return colour;
    const r = (value >> 16) & 255;
    const g = (value >> 8) & 255;
    const b = value & 255;
    return `rgba(${r}, ${g}, ${b}, ${clamped})`;
  }

  // `rgb(a b c)` or `rgb(a, b, c)` — take the three channels and re-emit.
  const numbers = colour.match(/[\d.]+/g);
  if (numbers !== null && numbers.length >= 3) {
    return `rgba(${numbers[0]}, ${numbers[1]}, ${numbers[2]}, ${clamped})`;
  }

  return colour;
}
