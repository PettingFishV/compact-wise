/**
 * Size lines above P, the learned size of a context right after a compaction.
 *
 * Every request re-reads the context at the cache-read price, so carrying G
 * extra tokens costs r*G per call (r = cache read / input) and one compaction
 * costs a roughly fixed amount F. With g new tokens per call, the average cost
 * per call r*G/2 + F*g/G is lowest at G = sqrt(2*F*g/r): the best gain moves
 * with 1/sqrt(r). The defaults are set at r = 0.05 and scaled from there.
 *
 * @module pi-self-compact/gate
 */

const K = 1000;
/** No line sits closer than this to P: a compaction must free something. */
export const MIN_GAIN = 25 * K;
/** compact_now is refused below P + this. */
export const FLOOR_GAIN = 35 * K;
export const QUIET_GAIN = 70 * K;
export const STEER_GAIN = 130 * K;
/** Quiet and steer stay under this share of Pi's own auto-compaction limit. */
export const CAP_FRACTION = 0.8;
/** After a WAIT the model is asked again only once the context has grown by this much. */
export const REASK_GAIN = 10 * K;
/** Steer lines repeat after each further growth of this share of the limit. */
export const STEER_STEP = 0.05;
const REF_RATIO = 0.05;
const SCALE_MIN = 0.5;
const SCALE_MAX = 1.5;
/** Tokens a Pi summary usually takes. */
const SUMMARY_TOKENS = 5 * K;

/**
 * Factor for the default gains from the model's own prices.
 * @param {{input?: number, cacheRead?: number} | undefined} cost - Pi's model.cost ($ per million tokens).
 * @returns {number} 0.5 to 1.5; 1 when the model has no usable prices (local, free, or no cache price).
 */
export function gainScale(cost) {
  const ratio = Number(cost?.cacheRead) / Number(cost?.input);
  if (!Number.isFinite(ratio) || ratio <= 0) return 1;
  return Math.min(SCALE_MAX, Math.max(SCALE_MIN, Math.sqrt(REF_RATIO / ratio)));
}

/**
 * The three lines, in tokens.
 * @param {{p: number, limit: number, cost?: object, config: {quietGainK: number | null, steerGainK: number | null}}} o - inputs; limit is where Pi compacts by itself.
 * @returns {{p: number, limit: number, floor: number, quiet: number, steer: number}} lines.
 */
export function linesFor({ p, limit, cost, config }) {
  const scale = gainScale(cost);
  const gain = (configuredK, base) => (configuredK === null ? base * scale : configuredK * K);
  const line = (g) => Math.round(Math.max(Math.min(p + g, CAP_FRACTION * limit), p + MIN_GAIN));
  const steer = line(gain(config.steerGainK, STEER_GAIN));
  return { p, limit, floor: Math.min(p + FLOOR_GAIN, steer), quiet: line(gain(config.quietGainK, QUIET_GAIN)), steer };
}

const OUTLIER_FRACTION = 0.5;
const OUTLIER_RESET = 3;
const MIN_TRUSTED = 3;

/**
 * Fold one post-compact sample into an estimate: EWMA 0.3, outliers 0.1, three same-side outliers reset.
 * @param {{p: number, n: number, out?: {dir: number, samples: number[]}} | undefined} est - previous estimate.
 * @param {number} sample - measured post-compact tokens.
 * @returns {{p: number, n: number, out?: {dir: number, samples: number[]}}} new estimate.
 */
export function learnP(est, sample) {
  if (!est) return { p: sample, n: 1 };
  const dev = sample - est.p;
  if (Math.abs(dev) <= OUTLIER_FRACTION * est.p) return { p: Math.round(est.p + 0.3 * dev), n: est.n + 1 };
  const dir = dev > 0 ? 1 : -1;
  const samples = est.out?.dir === dir ? [...est.out.samples, sample] : [sample];
  if (samples.length >= OUTLIER_RESET) {
    return { p: Math.round(samples.reduce((a, b) => a + b, 0) / samples.length), n: samples.length };
  }
  return { p: Math.round(est.p + 0.1 * dev), n: est.n + 1, out: { dir, samples } };
}

/**
 * Post-compact size to plan with: this session's sample, the project's, the global, else the estimate.
 * @param {{byProject: Record<string, {p: number, n: number}>, global?: {p: number, n: number}}} profile - learned profile.
 * @param {string} project - project key (cwd).
 * @param {number | undefined} sessionSample - this session's latest sample.
 * @param {number} estimate - size from estimateP.
 * @returns {number} tokens.
 */
export function pickP(profile, project, sessionSample, estimate) {
  if (sessionSample !== undefined) return sessionSample;
  const proj = profile?.byProject?.[project];
  if (proj && proj.n >= MIN_TRUSTED) return proj.p;
  if (profile?.global && profile.global.n >= MIN_TRUSTED) return profile.global.p;
  return estimate;
}

/**
 * P before anything was measured: prompt and tools, the messages Pi keeps, and one summary.
 * @param {number} headChars - characters of the system prompt and tool declarations.
 * @param {number} keepRecentTokens - Pi's compaction.keepRecentTokens.
 * @returns {number} tokens.
 */
export function estimateP(headChars, keepRecentTokens) {
  return Math.round(headChars / 4) + keepRecentTokens + SUMMARY_TOKENS;
}

/** Compact token label: 999 / 620k / 1.2M. */
export function fmtTokens(n) {
  const v = Math.max(0, Math.round(Number(n) || 0));
  if (v < K) return String(v);
  if (v < K * K) return `${Math.round(v / K)}k`;
  return `${(v / (K * K)).toFixed(1)}M`;
}
