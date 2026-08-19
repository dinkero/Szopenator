/**
 * @vitest-environment jsdom
 */

/**
 * The device picker, and specifically that picking a device is remembered.
 *
 * The engine's own preference logic is covered in `midi/MidiEngine.test.ts`. What
 * this file proves is the half that lives in the UI: choosing a port writes it to
 * the profile, so the choice survives a restart, and the radio buttons reflect the
 * player's choice rather than whatever the engine happens to be listening to
 * while their piano is unplugged.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MidiPanel } from './MidiPanel';
import { disposeServices, getServices } from '../../game/services';
import { useProfileStore } from '../../game/profileStore';
import { createProfile } from '../../core/profile/profile';

/** A stub input port, matching the fields `MidiEngine` reads. */
class StubInput {
  onmidimessage: ((event: MIDIMessageEvent) => void) | null = null;
  connection = 'closed';

  constructor(
    readonly id: string,
    readonly name: string,
    readonly manufacturer = 'Yamaha',
    readonly state = 'connected'
  ) {}

  open(): Promise<void> {
    this.connection = 'open';
    return Promise.resolve();
  }
}

class StubAccess {
  onstatechange: ((event: Event) => void) | null = null;

  constructor(private ports: StubInput[]) {}

  readonly inputs = {
    forEach: (callback: (input: MIDIInput) => void): void => {
      for (const port of this.ports) callback(port as unknown as MIDIInput);
    },
  };

  setPorts(ports: StubInput[]): void {
    this.ports = ports;
    this.onstatechange?.(new Event('statechange'));
  }
}

/** Installs a stub Web MIDI implementation and connects the real engine. */
async function connectWithPorts(ports: StubInput[]): Promise<StubAccess> {
  const access = new StubAccess(ports);
  Object.defineProperty(navigator, 'requestMIDIAccess', {
    configurable: true,
    writable: true,
    value: () => Promise.resolve(access),
  });

  await act(async () => {
    await getServices().midi.connect();
  });

  return access;
}

/**
 * The radio for one option in the picker.
 *
 * Scoped to `.device-option` rather than matched by text, because the connection
 * status line above the picker also renders the selected device's name.
 */
function optionRadio(container: HTMLElement, label: string): HTMLInputElement {
  for (const option of container.querySelectorAll<HTMLElement>('.device-option')) {
    if (option.textContent.includes(label)) {
      const input = option.querySelector<HTMLInputElement>('input');
      if (input !== null) return input;
    }
  }
  throw new Error(`no picker option for ${label}`);
}

afterEach(() => {
  cleanup();
  disposeServices();
  useProfileStore.setState({
    profile: createProfile(new Date().toISOString()),
    loaded: false,
    loadNotice: null,
    decayOnLoad: null,
  });
});

describe('MidiPanel device picker', () => {
  it('has no stored preference for a fresh player', () => {
    expect(useProfileStore.getState().profile.settings.preferredMidiDeviceId).toBeNull();
  });

  it('writes the chosen device to the profile', async () => {
    await connectWithPorts([
      new StubInput('p145-usb', 'Digital Piano'),
      new StubInput('mini-usb', 'Arturia MiniLab', 'Arturia'),
    ]);

    const { container } = render(<MidiPanel open onClose={() => undefined} />);

    await act(async () => {
      optionRadio(container, 'Digital Piano').click();
      await Promise.resolve();
    });

    // The whole point: next launch reads this back instead of asking again.
    expect(useProfileStore.getState().profile.settings.preferredMidiDeviceId).toBe('p145-usb');
    expect(getServices().midi.getState().selectedDeviceId).toBe('p145-usb');
  });

  it('writes null when the player goes back to all inputs', async () => {
    await connectWithPorts([new StubInput('p145-usb', 'Digital Piano')]);
    const { container } = render(<MidiPanel open onClose={() => undefined} />);

    await act(async () => {
      optionRadio(container, 'Digital Piano').click();
      await Promise.resolve();
    });
    await act(async () => {
      optionRadio(container, 'All inputs').click();
      await Promise.resolve();
    });

    // `null` is a real choice — "listen to everything" — and not the absence of
    // one, so it has to be stored rather than left as a stale device id.
    expect(useProfileStore.getState().profile.settings.preferredMidiDeviceId).toBeNull();
  });

  it('still shows the chosen device as chosen while it is unplugged', async () => {
    const piano = new StubInput('p145-usb', 'Digital Piano');
    const controller = new StubInput('mini-usb', 'Arturia MiniLab', 'Arturia');
    const access = await connectWithPorts([piano, controller]);

    const { container } = render(<MidiPanel open onClose={() => undefined} />);

    await act(async () => {
      optionRadio(container, 'Digital Piano').click();
      await Promise.resolve();
    });

    await act(async () => {
      access.setPorts([controller]);
      await Promise.resolve();
    });

    // The engine has fallen back to all inputs so the app keeps working, but
    // "All inputs" must not be shown as the player's pick.
    expect(optionRadio(container, 'All inputs').checked).toBe(false);
    expect(screen.getByText(/not plugged in right now/i)).toBeDefined();
  });

  it('explains the fallback without blaming the player', async () => {
    const piano = new StubInput('p145-usb', 'Digital Piano');
    const access = await connectWithPorts([piano]);
    const { container } = render(<MidiPanel open onClose={() => undefined} />);

    await act(async () => {
      optionRadio(container, 'Digital Piano').click();
      await Promise.resolve();
    });
    await act(async () => {
      access.setPorts([]);
      await Promise.resolve();
    });

    const text = document.body.textContent;
    expect(text).not.toMatch(/error|failed|wrong/i);
    expect(text).toMatch(/on-screen keyboard/i);
  });
});
