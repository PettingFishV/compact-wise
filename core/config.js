/** @typedef {import('./types.d.ts').Config} Config */

/** @type {Readonly<Config>} */
export const DEFAULTS = Object.freeze({
  enabled: true,
  quietCompact: true,
  quietAfterMin: 3,
  quietGainK: undefined,
  steerGainK: undefined,
  language: undefined,
})

/** @param {unknown} v */
const flag = (v) => (typeof v === 'boolean' ? v : undefined)
/** @param {unknown} v */
const positive = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined)
/** `zh`, `zh-CN`, `en_US`. @param {unknown} v @returns {import('./types.d.ts').Lang | undefined} */
const lang = (v) => {
  const tag = typeof v === 'string' ? /^(zh|en)(?![a-z])/.exec(v.trim().toLowerCase())?.[1] : undefined
  return tag === 'zh' || tag === 'en' ? tag : undefined
}

/** Each returns the usable value, or undefined for an invalid one. */
const PARSE = { enabled: flag, quietCompact: flag, quietAfterMin: positive, quietGainK: positive, steerGainK: positive, language: lang }

/**
 * The adapter's own settings with a value it cannot use.
 * @param {Record<string, unknown>} input
 * @param {Record<string, (value: unknown) => boolean>} isValid by key
 */
export const invalidKeys = (input, isValid) =>
  Object.keys(isValid).filter((key) => ![undefined, null, ''].includes(/** @type {any} */ (input[key])) && !isValid[key](input[key]))

/** @param {unknown} v */
export const isText = (v) => typeof v === 'string'

/**
 * An invalid value keeps its default and is reported. Unknown keys belong to the adapter (see invalidKeys) and are ignored.
 * @param {unknown} input
 * @returns {import('./types.d.ts').ResolvedConfig}
 */
export function resolveConfig(input) {
  const raw = /** @type {Record<string, unknown>} */ (typeof input === 'object' && input !== null ? input : {})
  /** @type {Record<string, unknown>} */
  const config = { ...DEFAULTS }
  /** @type {string[]} */
  const invalid = []
  for (const [key, parse] of Object.entries(PARSE)) {
    const value = raw[key]
    if (value === undefined || value === null || value === '') continue
    const parsed = parse(value)
    if (parsed === undefined) invalid.push(key)
    else config[key] = parsed
  }
  return { config: /** @type {Config} */ (/** @type {unknown} */ (config)), invalid }
}
