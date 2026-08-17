/**
 * `core/stats` — aggregation for the calendar heatmap, the per-key progress
 * charts and the session history.
 *
 * Pure module: every function takes the player's local "today" as an argument
 * and touches no clock, no DOM and no storage. The stats screens hold no
 * aggregation logic of their own, which is what makes an off-by-one in a
 * calendar grid a unit-test failure rather than a bug someone notices on the
 * first of a month.
 */

export * from './days';
export * from './series';
export * from './chart';
export * from './heatmap';
export * from './keyProgress';
export * from './sessions';
export * from './overview';
