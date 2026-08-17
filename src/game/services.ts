/**
 * Long-lived engine instances.
 *
 * These are module singletons rather than React context because they own real
 * resources — an AudioContext, MIDI port handlers, a keydown listener — and
 * must survive React's StrictMode double-mounting in development. Recreating an
 * AudioContext on every remount leaks contexts until the browser refuses to
 * make more.
 *
 * They are created lazily so that importing this module has no side effects,
 * which keeps it safe to import from anywhere including tests.
 */

import { InputBus } from '../midi/InputBus';
import { MidiEngine } from '../midi/MidiEngine';
import { VirtualKeyboard } from '../midi/VirtualKeyboard';
import { AttemptRecorder } from '../midi/recorder';
import { AudioEngine } from '../audio/AudioEngine';
import { Metronome } from '../audio/Metronome';
import { Sfx } from '../audio/sfx';
import { AdaptiveMusic } from '../audio/AdaptiveMusic';
import { SamplerBank } from '../audio/SamplerBank';

export interface Services {
  readonly bus: InputBus;
  readonly midi: MidiEngine;
  readonly keyboard: VirtualKeyboard;
  readonly recorder: AttemptRecorder;
  readonly audio: AudioEngine;
  readonly metronome: Metronome;
  readonly sfx: Sfx;
  readonly music: AdaptiveMusic;
  /**
   * The piano voice, for demos, ghost replay and app-voiced mode.
   *
   * Constructed here but *not* loaded here: `SamplerBank` fetches its samples
   * lazily on first use and degrades to a synthesised voice when none are
   * installed, so having it in the singleton set costs nothing at startup and the
   * drill loop never waits on it.
   */
  readonly sampler: SamplerBank;
}

let services: Services | null = null;

export function getServices(): Services {
  if (services !== null) return services;

  const bus = new InputBus();
  const audio = new AudioEngine();

  services = {
    bus,
    midi: new MidiEngine({ bus }),
    keyboard: new VirtualKeyboard({ bus }),
    recorder: new AttemptRecorder(bus),
    audio,
    metronome: new Metronome(audio),
    sfx: new Sfx(audio),
    music: new AdaptiveMusic(audio),
    sampler: new SamplerBank({ engine: audio }),
  };

  return services;
}

/** Tears everything down. Used by tests; the app itself lives until exit. */
export function disposeServices(): void {
  if (services === null) return;
  services.sampler.dispose();
  services.music.dispose();
  services.sfx.dispose();
  services.metronome.dispose();
  services.audio.dispose();
  services.recorder.dispose();
  services.keyboard.dispose();
  services.midi.dispose();
  services.bus.dispose();
  services = null;
}
