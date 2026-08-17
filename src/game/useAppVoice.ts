/**
 * App-voiced mode: the app plays the player's own notes.
 *
 * Subscribes to the `InputBus` and voices every note through the sampler. That is
 * the whole feature, and it is deliberately tiny — the bus already funnels the
 * real piano and the virtual keyboard into one stream, so this works identically
 * for both without knowing which is which.
 *
 * ## Why hybrid stays the default
 *
 * This path is *optional and off by default*, and that is not timidity. Routing a
 * keypress through an output buffer costs whatever the system's round trip is;
 * hybrid mode has the piano voice itself acoustically, so no amount of system
 * latency can make the player's own playing feel mushy. The plan chose hybrid for
 * that reason and nothing here changes it.
 *
 * So this hook does nothing at all unless `soundMode` is `appVoiced`. When
 * inactive it holds no subscription, builds no voice and triggers no load — the
 * zero-latency default path must not pay for a feature it does not use.
 *
 * The one thing this hook must never do is delay a note. It calls `attack()`
 * synchronously in the bus handler, with no awaiting and no scheduling: the
 * sampler voices on whatever it has ready, synth or samples. A player who chose
 * this mode has accepted the buffer cost; they have not accepted the app adding
 * to it.
 */

import { useEffect } from 'react';
import type { SoundMode } from '../audio/AudioEngine';
import { getServices } from './services';

export interface AppVoiceOptions {
  readonly soundMode: SoundMode;
  /**
   * Set false to hold the voice silent without unmounting — used while a results
   * card is up, so a player noodling afterwards is not competing with the
   * celebration.
   */
  readonly enabled?: boolean;
}

/**
 * Voices the player's notes when app-voiced mode is on.
 *
 * Returns nothing: the effect is entirely in the audio, and any state the UI
 * needs about the voice comes from `SamplerBank.subscribe` instead.
 */
export function useAppVoice({ soundMode, enabled = true }: AppVoiceOptions): void {
  const services = getServices();

  useEffect(() => {
    if (soundMode !== 'appVoiced' || !enabled) return;

    const { bus, sampler, audio } = services;

    // Warm the samples up, but never block on them. A note played during the
    // fetch is voiced by the synth rather than swallowed.
    sampler.preload();

    const unsubscribe = bus.subscribe(({ event }) => {
      // Guarded here rather than at subscribe time: audio may start after this
      // effect ran, and re-subscribing on every state change would risk dropping
      // a note in the gap.
      if (!audio.isStarted()) return;

      switch (event.kind) {
        case 'noteOn':
          sampler.attack(event.note, event.velocity);
          break;
        case 'noteOff':
          sampler.releaseNote(event.note);
          break;
        case 'sustain':
          // Pedal handling is deliberately absent rather than approximated.
          // Faking sustain by suppressing note-offs would leave notes hanging
          // whenever a pedal-up event is missed — and the P-145 is on another
          // machine, so this cannot be verified on hardware yet. Releases stay
          // honest until it can be.
          break;
      }
    });

    return () => {
      unsubscribe();
      // Anything held when the mode changes or the screen unmounts would
      // otherwise drone until the app closed.
      sampler.releaseAll();
    };
  }, [services, soundMode, enabled]);
}
