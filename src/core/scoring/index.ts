/**
 * `core/scoring` — event matching, timing windows, evenness, grading.
 *
 * Consumes a plain `MidiEvent[]`, so synthetic streams, the virtual keyboard and
 * a real piano are all scored by exactly the same code path.
 */

export * from './events';
export * from './scoring';
export * from './live';
