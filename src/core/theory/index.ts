/**
 * `core/theory` — the correctness foundation.
 *
 * Everything here is pure: no DOM, no audio, no Electron, no I/O, no clock.
 * All drill content in the app is generated from these rules rather than
 * transcribed from any source, so this module has to be right.
 */

export * from './pitch';
export * from './interval';
export * from './scale';
export * from './chord';
export * from './romanNumeral';
