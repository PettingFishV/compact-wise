import { MIN_GAIN } from './learn.js'

/** @typedef {import('./types.d.ts').Usage} Usage */
/** @typedef {{ p: number, floor: number, quiet: number, steer: number }} Lines */

const K = 1_000
/** compact_now is refused below P + this. */
const FLOOR_GAIN = 35 * K
const QUIET_GAIN = 70 * K
const STEER_GAIN = 130 * K
/** Quiet and steer act before the host compacts by itself, and before a price jump. */
const CAP_FRACTION = 0.8
/** After an answer other than COMPACT, the next question waits for this much growth. */
export const REASK_GAIN = 10 * K
/** Steer lines repeat after growth by this share of the limit. */
const STEER_STEP = 0.05

// Carrying G extra tokens costs ratio * G per call and a compaction costs a roughly fixed amount, so
// the cheapest G moves with 1 / sqrt(ratio). The gains above are set at this ratio.
const REF_RATIO = 0.05
const SCALE_MIN = 0.5
const SCALE_MAX = 1.5

/**
 * Cache-read price / input price, for hosts that report no price. `jumpAt`: above this prompt size
 * every token of the request costs more; hosts do not report it, so it applies with a host price too.
 * A model at 0.05 without a jump behaves like an unknown one and needs no row.
 * The first match wins: a longer id goes before its prefix.
 * Read on 2026-12-23 from the public price pages of Anthropic, OpenAI, DeepSeek, z.ai and NanoGPT.
 * @type {readonly { id: string, ratio: number, jumpAt?: number }[]}
 */
const MODELS = [
  { id: 'claude-fable-5-2', ratio: 0.025 },
  { id: 'claude-haiku-5-5', ratio: 0.1, jumpAt: 100 * K },
  { id: 'gpt-6-3-astra', ratio: 0.05, jumpAt: 272 * K },
  { id: 'gpt-6-2-astra', ratio: 0.05, jumpAt: 272 * K },
  { id: 'gpt-6-2-sol', ratio: 0.05, jumpAt: 272 * K },
  { id: 'gpt-6-1-terra', ratio: 0.05, jumpAt: 272 * K },
  { id: 'gpt-6-luna', ratio: 0.1, jumpAt: 272 * K },
  { id: 'deepseek-v4-1-flash-1214-uncensored', ratio: 0.0667 },
  { id: 'deepseek-v4-1-flash', ratio: 0.02 },
  { id: 'deepseek-v4-flash', ratio: 0.02 },
  { id: 'deepseek-flash', ratio: 0.02 },
  { id: 'deepseek-v4-pro', ratio: 0.0333 },
  { id: 'glm-5-3', ratio: 0.1857 },
]

/** @param {string | undefined} model id as the host names it: provider prefixes, dots and suffixes vary */
function known(model) {
  const name = (model ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-')
  return MODELS.find(({ id }) => `-${name}-`.includes(`-${id}-`))
}

/**
 * Factor for the default gains.
 * @param {Pick<Usage, 'price' | 'model'>} usage
 */
export function gainScale({ price, model }) {
  const own = price && price.input > 0 && price.cacheRead > 0 ? price.cacheRead / price.input : undefined
  const ratio = own ?? known(model)?.ratio ?? REF_RATIO
  return Math.min(SCALE_MAX, Math.max(SCALE_MIN, Math.sqrt(REF_RATIO / ratio)))
}

/**
 * floor: compact_now is refused below it. quiet: the model is asked after a turn. steer: one line asks
 * for compact_now during a turn. No line is below P + 25k, and the floor never refuses what steer asks for.
 * @param {number} p size right after a compaction
 * @param {Pick<Usage, 'limit' | 'price' | 'model'>} usage
 * @param {Pick<import('./types.d.ts').Config, 'quietGainK' | 'steerGainK'>} config a configured gain is not scaled
 * @returns {Lines}
 */
export function linesFor(p, usage, config) {
  const scale = gainScale(usage)
  const cap = CAP_FRACTION * Math.min(usage.limit, known(usage.model)?.jumpAt ?? Infinity)
  /** @param {number | undefined} ownK @param {number} base */
  const line = (ownK, base) => {
    const gain = ownK === undefined ? base * scale : ownK * K
    return Math.round(Math.max(p + MIN_GAIN, Math.min(p + gain, cap)))
  }
  const steer = line(config.steerGainK, STEER_GAIN)
  return { p, floor: Math.min(p + FLOOR_GAIN, steer), quiet: line(config.quietGainK, QUIET_GAIN), steer }
}

/**
 * @param {number} tokens at or above the steer line
 * @param {number | undefined} last tokens at the previous steer line
 * @param {number} limit
 */
export const steerDue = (tokens, last, limit) => last === undefined || tokens >= last + STEER_STEP * limit
