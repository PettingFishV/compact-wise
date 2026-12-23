/** @typedef {import('./types.d.ts').Estimate} Estimate */
/** @typedef {import('./types.d.ts').Profile} Profile */

/** A compaction frees at least this much, so no line trips again right after one. */
export const MIN_GAIN = 25_000
/** Head of a session when nothing was measured. */
const DEFAULT_BASELINE = 65_000
/** A larger or later first request is a resumed conversation, not a head. */
const BASELINE_MAX = 150_000
const BASELINE_MAX_MESSAGES = 3
const SUMMARY_TOKENS = 5_000

const OUTLIER_FRACTION = 0.5
const OUTLIER_RESET = 3
const MIN_TRUSTED = 3

/**
 * Folds one post-compaction size into an estimate: EWMA 0.3, outliers 0.1, three outliers on one side start over.
 * @param {Estimate | undefined} est
 * @param {number} sample tokens
 * @returns {Estimate}
 */
export function learnP(est, sample) {
  if (!est) return { p: sample, n: 1 }
  const dev = sample - est.p
  if (Math.abs(dev) <= OUTLIER_FRACTION * est.p) return { p: Math.round(est.p + 0.3 * dev), n: est.n + 1 }
  const dir = dev > 0 ? 1 : -1
  const samples = est.out?.dir === dir ? [...est.out.samples, sample] : [sample]
  if (samples.length >= OUTLIER_RESET) {
    return { p: Math.round(samples.reduce((a, b) => a + b, 0) / samples.length), n: samples.length }
  }
  return { p: Math.round(est.p + 0.1 * dev), n: est.n + 1, out: { dir, samples } }
}

/**
 * This session's latest sample, else a trusted project or global estimate, else the guess.
 * @param {Profile} profile
 * @param {string} project
 * @param {number | undefined} sample
 * @param {number} guess
 */
export function pickP(profile, project, sample, guess) {
  if (sample !== undefined) return sample
  return [profile.byProject[project], profile.global].find((est) => est && est.n >= MIN_TRUSTED)?.p ?? guess
}

/**
 * The first request of a new conversation, which carries little more than the head; undefined for any other.
 * @param {{ tokens: number, messages?: number }} first
 */
export const baselineOf = ({ tokens, messages = 0 }) =>
  tokens <= BASELINE_MAX && messages <= BASELINE_MAX_MESSAGES ? tokens : undefined

/**
 * P before any sample.
 * @param {{ chars: number, kept: number } | undefined} head from `Session.head`
 * @param {number | undefined} baseline from `baselineOf`
 */
export const guessP = (head, baseline) =>
  head ? Math.round(head.chars / 4) + head.kept + SUMMARY_TOKENS : (baseline ?? DEFAULT_BASELINE) + MIN_GAIN

/** @param {any} e @returns {Estimate | undefined} */
function validEstimate(e) {
  if (!(Number.isFinite(e?.p) && e.p > 0 && Number.isFinite(e.n))) return undefined
  const { dir, samples } = e.out ?? {}
  const usable = (dir === 1 || dir === -1) && Array.isArray(samples) && samples.every(Number.isFinite)
  return { p: e.p, n: e.n, ...(usable ? { out: { dir, samples } } : {}) }
}

/**
 * Malformed parts read as absent.
 * @param {string | undefined} text
 * @returns {Profile}
 */
export function parseProfile(text) {
  // No prototype: a project may have any name.
  /** @type {Profile} */
  const profile = { byProject: Object.create(null) }
  let raw
  try {
    raw = JSON.parse(text ?? '')
  } catch {
    return profile
  }
  for (const [project, value] of Object.entries(raw?.byProject ?? {})) {
    const est = validEstimate(value)
    if (est) profile.byProject[project] = est
  }
  const global = validEstimate(raw?.global)
  if (global) profile.global = global
  return profile
}

/**
 * @param {Profile} profile changed in place
 * @param {string} project
 * @param {number} sample
 */
export function addSample(profile, project, sample) {
  profile.byProject[project] = learnP(profile.byProject[project], sample)
  profile.global = learnP(profile.global, sample)
}
