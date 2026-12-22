/**
 * Configuration: defaults and normalization.
 *
 * @module pi-self-compact/config
 */

export const DEFAULTS = Object.freeze({
  enabled: true,
  /** Ask the model and compact once the session is quiet. */
  quietCompact: true,
  quietAfterMin: 3,
  /** k tokens above P; null = the default scaled by the active model's cache-read price (gate.js). */
  quietGainK: null,
  steerGainK: null,
  strategy: 'summary',
  status: true,
  recall: true,
  dataDir: '',
});

const positive = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const flag = (v) => typeof v === 'boolean';
const VALID = {
  enabled: flag,
  quietCompact: flag,
  quietAfterMin: positive,
  quietGainK: positive,
  steerGainK: positive,
  strategy: (v) => v === 'summary' || v === 'handoff',
  status: flag,
  recall: flag,
  dataDir: (v) => typeof v === 'string',
};

/**
 * Merge user configuration over the defaults. Unknown keys are ignored; an invalid value keeps its default.
 * @param {Record<string, unknown>} [input] - settings-supplied configuration.
 * @returns {{config: Readonly<typeof DEFAULTS>, invalid: string[]}} configuration and the keys that were invalid.
 */
export function resolveConfig(input = {}) {
  const config = { ...DEFAULTS };
  const invalid = [];
  for (const [key, value] of Object.entries(input ?? {})) {
    if (!Object.hasOwn(VALID, key) || value === undefined || value === null) continue;
    if (VALID[key](value)) config[key] = value;
    else invalid.push(key);
  }
  return { config: Object.freeze(config), invalid };
}
