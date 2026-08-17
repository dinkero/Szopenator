/**
 * `core/profile` — the persisted player profile.
 *
 * Pure module: schema, migration, coercion and (de)serialisation only. The
 * actual disk access lives in `game/profileStore`, which talks to the preload
 * storage bridge.
 */

export * from './profile';
