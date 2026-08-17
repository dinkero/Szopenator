import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InputBus, type BusEvent } from './InputBus';

/** Controllable clock so timebase behaviour is deterministic. */
function makeClock(): { now: () => number; set: (value: number) => void } {
  let value = 0;
  return {
    now: () => value,
    set: (v: number) => {
      value = v;
    },
  };
}

describe('InputBus timebase', () => {
  let clock: ReturnType<typeof makeClock>;
  let bus: InputBus;
  let received: BusEvent[];

  beforeEach(() => {
    clock = makeClock();
    bus = new InputBus({ clock: clock.now });
    received = [];
    bus.subscribe((e) => received.push(e));
  });

  it('rebases event time to the attempt start', () => {
    clock.set(10_000);
    bus.startAttempt();

    clock.set(10_250);
    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'virtual');

    expect(received[0]?.event.time).toBe(250);
  });

  it('keeps the original wall clock alongside the rebased time', () => {
    clock.set(5_000);
    bus.startAttempt();
    clock.set(5_100);
    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'virtual');

    expect(received[0]?.wallClockMs).toBe(5_100);
    expect(received[0]?.event.time).toBe(100);
  });

  it('prefers an explicitly supplied wall-clock timestamp over the clock', () => {
    // Web MIDI's own timestamp is taken closer to the key press than the
    // handler can read, so it must win.
    clock.set(1_000);
    bus.startAttempt();
    clock.set(9_999);
    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'device', 1_120);

    expect(received[0]?.event.time).toBe(120);
  });

  it('accepts an explicit attempt start', () => {
    bus.startAttempt(2_000);
    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'device', 2_075);
    expect(received[0]?.event.time).toBe(75);
  });

  it('produces the first note at time zero when it lands on the start', () => {
    bus.startAttempt(1_000);
    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'device', 1_000);
    expect(received[0]?.event.time).toBe(0);
  });

  it('passes the clock through when no attempt is running', () => {
    // Menu keypresses still need to light up keys; nothing scores them.
    clock.set(777);
    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'virtual');
    expect(received[0]?.event.time).toBe(777);
  });

  it('stops rebasing after the attempt ends', () => {
    bus.startAttempt(1_000);
    expect(bus.isAttemptRunning()).toBe(true);
    bus.endAttempt();
    expect(bus.isAttemptRunning()).toBe(false);

    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'device', 1_500);
    expect(received[0]?.event.time).toBe(1_500);
  });

  it('overwrites any time the source put on the event', () => {
    // Sources must not be able to forge scoring timestamps.
    bus.startAttempt(0);
    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 999_999 }, 'virtual', 400);
    expect(received[0]?.event.time).toBe(400);
  });

  it('preserves velocity and note through rebasing', () => {
    bus.startAttempt(0);
    bus.publish({ kind: 'noteOn', note: 67, velocity: 33, time: 0 }, 'virtual', 10);
    const event = received[0]?.event;
    expect(event?.kind).toBe('noteOn');
    if (event?.kind === 'noteOn') {
      expect(event.note).toBe(67);
      expect(event.velocity).toBe(33);
    }
  });
});

describe('InputBus held-note tracking', () => {
  let bus: InputBus;

  beforeEach(() => {
    bus = new InputBus({ clock: () => 0 });
  });

  it('tracks held notes in ascending order', () => {
    bus.publish({ kind: 'noteOn', note: 64, velocity: 80, time: 0 }, 'virtual');
    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'virtual');
    expect(bus.heldNotes()).toEqual([60, 64]);
  });

  it('releases a note on note off', () => {
    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'virtual');
    bus.publish({ kind: 'noteOff', note: 60, time: 0 }, 'virtual');
    expect(bus.heldNotes()).toEqual([]);
  });

  it('ignores a note off for a note that was never held', () => {
    bus.publish({ kind: 'noteOff', note: 60, time: 0 }, 'virtual');
    expect(bus.heldNotes()).toEqual([]);
  });

  it('does not duplicate a repeated note on', () => {
    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'virtual');
    bus.publish({ kind: 'noteOn', note: 60, velocity: 90, time: 0 }, 'virtual');
    expect(bus.heldNotes()).toEqual([60]);
  });

  it('tracks sustain state', () => {
    expect(bus.isSustainDown()).toBe(false);
    bus.publish({ kind: 'sustain', down: true, time: 0 }, 'device');
    expect(bus.isSustainDown()).toBe(true);
    bus.publish({ kind: 'sustain', down: false, time: 0 }, 'device');
    expect(bus.isSustainDown()).toBe(false);
  });

  it('clears held notes when a new attempt starts', () => {
    // A key already down before the count-off is not a note played in the
    // attempt, so it must not survive into the scored window.
    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'virtual');
    bus.startAttempt(0);
    expect(bus.heldNotes()).toEqual([]);
  });

  it('does not synthesise note-offs for keys held across a start', () => {
    const received: BusEvent[] = [];
    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'virtual');
    bus.subscribe((e) => received.push(e));
    bus.startAttempt(0);
    expect(received).toEqual([]);
  });

  it('releaseAll emits a note off for every held note', () => {
    const received: BusEvent[] = [];
    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'device');
    bus.publish({ kind: 'noteOn', note: 64, velocity: 80, time: 0 }, 'device');
    bus.subscribe((e) => received.push(e));

    bus.releaseAll();

    expect(received.map((r) => r.event.kind)).toEqual(['noteOff', 'noteOff']);
    expect(bus.heldNotes()).toEqual([]);
  });

  it('releaseAll lifts a held sustain pedal', () => {
    const received: BusEvent[] = [];
    bus.publish({ kind: 'sustain', down: true, time: 0 }, 'device');
    bus.subscribe((e) => received.push(e));

    bus.releaseAll();

    expect(received.some((r) => r.event.kind === 'sustain')).toBe(true);
    expect(bus.isSustainDown()).toBe(false);
  });

  it('releaseAll on an idle bus emits nothing', () => {
    const received: BusEvent[] = [];
    bus.subscribe((e) => received.push(e));
    bus.releaseAll();
    expect(received).toEqual([]);
  });
});

describe('InputBus subscriptions', () => {
  it('fans out to every subscriber', () => {
    const bus = new InputBus({ clock: () => 0 });
    const a = vi.fn();
    const b = vi.fn();
    bus.subscribe(a);
    bus.subscribe(b);

    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'virtual');

    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('stops calling an unsubscribed listener', () => {
    const bus = new InputBus({ clock: () => 0 });
    const listener = vi.fn();
    const unsubscribe = bus.subscribe(listener);

    unsubscribe();
    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'virtual');

    expect(listener).not.toHaveBeenCalled();
  });

  it('survives a listener unsubscribing during dispatch', () => {
    // React effects tear down mid-frame; iterating the live set would throw or
    // skip a listener.
    const bus = new InputBus({ clock: () => 0 });
    const second = vi.fn();
    const unsubscribeFirst = bus.subscribe(() => {
      unsubscribeFirst();
    });
    bus.subscribe(second);

    expect(() => {
      bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'virtual');
    }).not.toThrow();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('reports the source of each event', () => {
    const bus = new InputBus({ clock: () => 0 });
    const sources: string[] = [];
    bus.subscribe((e) => sources.push(e.source));

    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'virtual');
    bus.publish({ kind: 'noteOn', note: 62, velocity: 80, time: 0 }, 'device');
    bus.publish({ kind: 'noteOn', note: 64, velocity: 80, time: 0 }, 'replay');

    expect(sources).toEqual(['virtual', 'device', 'replay']);
  });

  it('drops listeners on dispose', () => {
    const bus = new InputBus({ clock: () => 0 });
    const listener = vi.fn();
    bus.subscribe(listener);

    bus.dispose();
    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'virtual');

    expect(listener).not.toHaveBeenCalled();
  });
});

describe('InputBus raw monitor log', () => {
  it('records raw messages with rebased times', () => {
    const bus = new InputBus({ clock: () => 0 });
    bus.startAttempt(1_000);
    bus.publishRaw([0x90, 60, 100], 1_400, 'port-1', 'Note On C4 (60) vel 100 ch 1');

    const log = bus.recentRaw();
    expect(log).toHaveLength(1);
    expect(log[0]?.timeMs).toBe(400);
    expect(log[0]?.bytes).toEqual([0x90, 60, 100]);
    expect(log[0]?.portId).toBe('port-1');
  });

  it('assigns increasing ids for stable list keys', () => {
    const bus = new InputBus({ clock: () => 0 });
    bus.publishRaw([0x90, 60, 1], 0, 'p', 'a');
    bus.publishRaw([0x90, 61, 1], 0, 'p', 'b');

    const log = bus.recentRaw();
    expect(log[0]?.id).toBe(1);
    expect(log[1]?.id).toBe(2);
  });

  it('caps the log at its limit, keeping the newest', () => {
    const bus = new InputBus({ clock: () => 0, rawLogLimit: 3 });
    for (let i = 0; i < 6; i += 1) bus.publishRaw([0x90, 60 + i, 1], 0, 'p', `m${i}`);

    const log = bus.recentRaw();
    expect(log).toHaveLength(3);
    expect(log.map((m) => m.description)).toEqual(['m3', 'm4', 'm5']);
  });

  it('notifies raw subscribers', () => {
    const bus = new InputBus({ clock: () => 0 });
    const listener = vi.fn();
    bus.subscribeRaw(listener);

    bus.publishRaw([0x90, 60, 100], 0, 'p', 'd');

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('clears the log on request', () => {
    const bus = new InputBus({ clock: () => 0 });
    bus.publishRaw([0x90, 60, 1], 0, 'p', 'a');
    bus.clearRawLog();
    expect(bus.recentRaw()).toHaveLength(0);
  });

  it('copies the byte array so the caller cannot mutate the log', () => {
    const bus = new InputBus({ clock: () => 0 });
    const bytes = [0x90, 60, 100];
    bus.publishRaw(bytes, 0, 'p', 'd');
    bytes[1] = 99;
    expect(bus.recentRaw()[0]?.bytes).toEqual([0x90, 60, 100]);
  });
});
