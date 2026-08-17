/**
 * `core/progression` — XP, levels, streak, mastery stars and quest scheduling.
 *
 * Pure module: day keys are plain strings and randomness is injected, so a whole
 * month of practice can be simulated deterministically in a test.
 */

export * from './xp';
export * from './streak';
export * from './mastery';
export * from './skillTree';
