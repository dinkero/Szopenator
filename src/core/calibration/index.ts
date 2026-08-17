/**
 * `core/calibration` — the statistics behind the latency wizard.
 *
 * Pure module. The wizard UI is a thin shell over `measureLatencyFromEvents`:
 * it plays a click, collects onsets, and hands plain numbers to this layer. All
 * of the judgement about whether a measurement can be trusted lives here, where
 * it can be tested adversarially without an audio context.
 */

export * from './latency';
