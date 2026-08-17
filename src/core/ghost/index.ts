/**
 * `core/ghost` — a past attempt as drawable, playable note spans.
 *
 * Pure module. It knows nothing about canvases, Tone.js or the MIDI archive: it
 * turns a `MidiEvent[]` into note spans and leaves rendering and voicing to the
 * layers above.
 */

export * from './ghost';
