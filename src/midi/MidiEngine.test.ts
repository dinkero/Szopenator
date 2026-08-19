/**
 * Device selection, hot-plug and the restored device preference.
 *
 * The engine itself is thin plumbing, but the preference logic is not: it has to
 * hold a choice that outlives the cable, arrive in either order relative to the
 * profile load, and never leave the app listening to a port that is not there.
 * All of that is testable with a stub `MIDIAccess`, which is the only reason it
 * can be verified at all — the P-145 is on a different machine.
 */

import { describe, expect, it } from 'vitest';
import { InputBus } from './InputBus';
import { MidiEngine, connectionLabel, preferredDeviceMissing } from './MidiEngine';

/** A stub input port. Only the fields `MidiEngine` touches are present. */
class StubInput {
  onmidimessage: ((event: MIDIMessageEvent) => void) | null = null;
  connection = 'closed';
  opened = 0;

  constructor(
    readonly id: string,
    readonly name: string,
    readonly manufacturer = 'Yamaha',
    readonly state = 'connected'
  ) {}

  open(): Promise<void> {
    this.opened += 1;
    this.connection = 'open';
    return Promise.resolve();
  }

  /** Fires a Note On as if the driver had delivered it. */
  send(note: number, timeStamp: number): void {
    this.onmidimessage?.({
      data: new Uint8Array([0x90, note, 100]),
      timeStamp,
    } as unknown as MIDIMessageEvent);
  }
}

/** A stub `MIDIAccess` whose port list can be changed to simulate hot-plug. */
class StubAccess {
  onstatechange: ((event: Event) => void) | null = null;
  private ports: StubInput[];

  constructor(ports: StubInput[]) {
    this.ports = ports;
  }

  readonly inputs = {
    forEach: (callback: (input: MIDIInput) => void): void => {
      for (const port of this.ports) callback(port as unknown as MIDIInput);
    },
  };

  /** Replaces the port list and fires the hot-plug notification, as Chromium does. */
  setPorts(ports: StubInput[]): void {
    this.ports = ports;
    this.onstatechange?.(new Event('statechange'));
  }
}

interface Harness {
  readonly bus: InputBus;
  readonly engine: MidiEngine;
  readonly access: StubAccess;
  readonly notes: number[];
}

const P145 = (): StubInput => new StubInput('p145-usb', 'Digital Piano');
const CONTROLLER = (): StubInput => new StubInput('mini-usb', 'Arturia MiniLab', 'Arturia');

async function harness(ports: StubInput[]): Promise<Harness> {
  const bus = new InputBus({ clock: () => 0 });
  const access = new StubAccess(ports);
  const notes: number[] = [];

  bus.subscribe(({ event }) => {
    if (event.kind === 'noteOn') notes.push(event.note);
  });

  const engine = new MidiEngine({ bus, requestAccess: () => Promise.resolve(access) });
  await engine.connect();

  return { bus, engine, access, notes };
}

describe('MidiEngine device selection', () => {
  it('listens to every input before the player has chosen', async () => {
    const piano = P145();
    const controller = CONTROLLER();
    const { engine, notes } = await harness([piano, controller]);

    expect(engine.getState().selectedDeviceId).toBeNull();
    expect(engine.getState().preferredDeviceId).toBeNull();

    piano.send(60, 1);
    controller.send(62, 2);
    expect(notes).toEqual([60, 62]);
  });

  it('narrows to one port once the player picks it', async () => {
    const piano = P145();
    const controller = CONTROLLER();
    const { engine, notes } = await harness([piano, controller]);

    engine.selectDevice('p145-usb');

    piano.send(60, 1);
    controller.send(62, 2);
    expect(notes).toEqual([60]);
  });

  it('records the choice as a preference distinct from what it is listening to', async () => {
    const { engine } = await harness([P145()]);
    engine.selectDevice('p145-usb');

    const state = engine.getState();
    expect(state.preferredDeviceId).toBe('p145-usb');
    expect(state.selectedDeviceId).toBe('p145-usb');
  });
});

describe('MidiEngine hot-plug', () => {
  it('falls back to all inputs when the chosen port disappears', async () => {
    const piano = P145();
    const controller = CONTROLLER();
    const { engine, access, notes } = await harness([piano, controller]);

    engine.selectDevice('p145-usb');
    access.setPorts([controller]);

    // Silence would look like a broken app. The remaining port is heard.
    expect(engine.getState().selectedDeviceId).toBeNull();
    controller.send(62, 3);
    expect(notes).toEqual([62]);
  });

  it('keeps the preference while the chosen port is unplugged', async () => {
    const piano = P145();
    const controller = CONTROLLER();
    const { engine, access } = await harness([piano, controller]);

    engine.selectDevice('p145-usb');
    access.setPorts([controller]);

    expect(engine.getState().preferredDeviceId).toBe('p145-usb');
    expect(preferredDeviceMissing(engine.getState())).toBe(true);
  });

  it('reclaims the chosen port when it is plugged back in', async () => {
    const piano = P145();
    const controller = CONTROLLER();
    const { engine, access, notes } = await harness([piano, controller]);

    engine.selectDevice('p145-usb');
    access.setPorts([controller]);
    access.setPorts([piano, controller]);

    expect(engine.getState().selectedDeviceId).toBe('p145-usb');

    piano.send(60, 4);
    controller.send(62, 5);
    expect(notes).toEqual([60]);
  });

  it('releases held notes when the chosen port vanishes', async () => {
    const piano = P145();
    const bus = new InputBus({ clock: () => 0 });
    const access = new StubAccess([piano]);
    const engine = new MidiEngine({ bus, requestAccess: () => Promise.resolve(access) });
    await engine.connect();

    engine.selectDevice('p145-usb');
    piano.send(60, 1);
    expect(bus.heldNotes()).toEqual([60]);

    access.setPorts([]);

    // Otherwise the key the player was holding when the cable came out stays
    // lit on the diagram forever.
    expect(bus.heldNotes()).toEqual([]);
  });

  it('attaches exactly one handler per port across repeated enumeration', async () => {
    const piano = P145();
    const { access, notes } = await harness([piano]);

    access.setPorts([piano]);
    access.setPorts([piano]);

    piano.send(60, 1);
    // A doubled handler would double every note the player plays.
    expect(notes).toEqual([60]);
  });
});

describe('MidiEngine restored preference', () => {
  it('applies a stored device id after connecting', async () => {
    const piano = P145();
    const controller = CONTROLLER();
    const { engine, notes } = await harness([piano, controller]);

    engine.restorePreferredDevice('p145-usb');

    expect(engine.getState().selectedDeviceId).toBe('p145-usb');
    piano.send(60, 1);
    controller.send(62, 2);
    expect(notes).toEqual([60]);
  });

  it('applies a stored device id that arrives before enumeration', async () => {
    // The profile read and the MIDI permission request race, and the profile can
    // easily win. Restoring first must not be lost.
    const piano = P145();
    const bus = new InputBus({ clock: () => 0 });
    const access = new StubAccess([piano]);
    const engine = new MidiEngine({ bus, requestAccess: () => Promise.resolve(access) });

    engine.restorePreferredDevice('p145-usb');
    await engine.connect();

    expect(engine.getState().selectedDeviceId).toBe('p145-usb');
  });

  it('stays on all inputs when the stored device is not attached', async () => {
    const controller = CONTROLLER();
    const { engine, notes } = await harness([controller]);

    engine.restorePreferredDevice('p145-usb');

    // Listening to a port that is not there is silence, which is worse than
    // listening to the wrong one.
    expect(engine.getState().selectedDeviceId).toBeNull();
    controller.send(62, 1);
    expect(notes).toEqual([62]);
  });

  it('latches onto a stored device that is plugged in later', async () => {
    const piano = P145();
    const controller = CONTROLLER();
    const { engine, access } = await harness([controller]);

    engine.restorePreferredDevice('p145-usb');
    access.setPorts([controller, piano]);

    expect(engine.getState().selectedDeviceId).toBe('p145-usb');
  });

  it('treats a stored null as all inputs rather than as no choice', async () => {
    const { engine } = await harness([P145(), CONTROLLER()]);

    engine.restorePreferredDevice(null);

    expect(engine.getState().preferredDeviceId).toBeNull();
    expect(engine.getState().selectedDeviceId).toBeNull();
  });

  it('never overrules a choice the player made in this session', async () => {
    // The stored preference can land after the player has already opened the
    // panel and picked a port. Last week must not beat one second ago.
    const piano = P145();
    const controller = CONTROLLER();
    const { engine } = await harness([piano, controller]);

    engine.selectDevice('mini-usb');
    engine.restorePreferredDevice('p145-usb');

    expect(engine.getState().preferredDeviceId).toBe('mini-usb');
    expect(engine.getState().selectedDeviceId).toBe('mini-usb');
  });

  it('leaves the virtual keyboard working when the stored device is missing', async () => {
    const bus = new InputBus({ clock: () => 0 });
    const access = new StubAccess([]);
    const notes: number[] = [];
    bus.subscribe(({ event }) => {
      if (event.kind === 'noteOn') notes.push(event.note);
    });

    const engine = new MidiEngine({ bus, requestAccess: () => Promise.resolve(access) });
    await engine.connect();
    engine.restorePreferredDevice('p145-usb');

    // Nothing about a stored device preference may gate the bus itself; on this
    // Mac the virtual keyboard is the only input there is.
    bus.publish({ kind: 'noteOn', note: 60, velocity: 80, time: 0 }, 'virtual');
    expect(notes).toEqual([60]);
    expect(engine.getState().status).toBe('noDevices');
  });
});

describe('connectionLabel', () => {
  it('names the port actually being listened to', async () => {
    const { engine } = await harness([P145(), CONTROLLER()]);
    engine.selectDevice('p145-usb');
    expect(connectionLabel(engine.getState())).toBe('Digital Piano');
  });

  it('reports the port count while listening to everything', async () => {
    const { engine } = await harness([P145(), CONTROLLER()]);
    expect(connectionLabel(engine.getState())).toBe('2 MIDI inputs');
  });

  it('does not claim a missing preferred port is connected', async () => {
    const { engine } = await harness([CONTROLLER()]);
    engine.restorePreferredDevice('p145-usb');
    expect(connectionLabel(engine.getState())).not.toBe('Digital Piano');
  });
});
