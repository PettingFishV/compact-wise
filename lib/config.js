/**
 * Configuration defaults and normalization for pi-self-compact.
 *
 * Every size tier derives from P, the learned post-compact size, through a
 * break-even formula (see gate.js). The knobs below are call counts and price
 * ratios, not window percentages.
 *
 * @module pi-self-compact/config
 */

export const DEFAULTS = Object.freeze({
  enabled: true,
  floorCalls: 20,
  nodeCalls: 10,
  workCalls: 8,
  floorPct: 0,
  urgentK: 350,
  summaryK: 10,
  cacheReadRatio: 0.1,
  outputRatio: 1.5,
  nudgeStepPct: 0.05,
  autoNodes: true,
  turnEndCheck: true,
  userRequested: true,
  strategy: 'summary',
  hardBlock: true,
  prune: true,
  pruneKeepRecent: 4,
  pruneMinChars: 4000,
  status: true,
  recall: true,
  hotWindow: 20,
  refInlineK: 2,
  skillBudgetK: 6,
  continuation: true,
  debounceMs: 1500,
  retryDelayMs: 2000,
  maxRetries: 5,
  idlePollMs: 250,
  maxIdlePolls: 30,
  maxIdleWaitMs: 180_000,
  rereadWindowMs: 1_800_000,
  dataDir: '',
});

const FRACTIONS = ['floorPct', 'nudgeStepPct', 'cacheReadRatio'];
const POSITIVE = ['urgentK', 'summaryK', 'outputRatio', 'refInlineK', 'skillBudgetK'];
const NON_NEGATIVE_INT = ['debounceMs', 'retryDelayMs', 'maxRetries', 'idlePollMs', 'maxIdlePolls', 'maxIdleWaitMs', 'rereadWindowMs', 'hotWindow', 'pruneKeepRecent', 'pruneMinChars'];
const CALLS = ['floorCalls', 'nodeCalls', 'workCalls'];
const FLAGS = ['enabled', 'continuation', 'autoNodes', 'turnEndCheck', 'userRequested', 'hardBlock', 'prune', 'status', 'recall'];
const STRATEGIES = ['summary', 'handoff'];

/**
 * Merge user configuration over the defaults and validate it.
 * @param {Record<string, unknown>} [input] - settings-supplied configuration.
 * @returns {Readonly<object>} frozen, fully populated configuration.
 * @throws {TypeError} on a value that would make the gate behave unpredictably.
 */
export function resolveConfig(input = {}) {
  const config = { ...DEFAULTS };
  for (const [key, value] of Object.entries(input ?? {})) {
    if (!(key in DEFAULTS)) continue;
    if (value === undefined || value === null) continue;
    config[key] = value;
  }
  const fail = (key, what) => {
    throw new TypeError(`pi-self-compact: ${key} must be ${what} (got ${JSON.stringify(config[key])})`);
  };
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  for (const key of FRACTIONS) if (!isNum(config[key]) || config[key] < 0 || config[key] > 1) fail(key, 'a fraction between 0 and 1');
  for (const key of POSITIVE) if (!isNum(config[key]) || config[key] < 0) fail(key, 'a non-negative number');
  for (const key of NON_NEGATIVE_INT) if (!Number.isInteger(config[key]) || config[key] < 0) fail(key, 'a non-negative integer');
  for (const key of CALLS) if (!Number.isInteger(config[key]) || config[key] < 2) fail(key, 'an integer of at least 2');
  for (const key of FLAGS) if (typeof config[key] !== 'boolean') fail(key, 'a boolean');
  if (!STRATEGIES.includes(config.strategy)) fail('strategy', `one of ${STRATEGIES.join(', ')}`);
  if (config.cacheReadRatio <= 0) fail('cacheReadRatio', 'greater than 0');
  if (config.nudgeStepPct <= 0) config.nudgeStepPct = DEFAULTS.nudgeStepPct;
  config.urgentK = Math.max(50, config.urgentK);
  return Object.freeze(config);
}
