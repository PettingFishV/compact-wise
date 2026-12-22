/**
 * Minimal typebox stub for offline unit tests. Pi provides the real module at runtime.
 */
const schema = (extra = {}) => ({ type: 'stub', ...extra });

export const Type = {
  Object: (properties, options) => schema({ properties, options }),
  String: (options) => schema({ type: 'string', options }),
  Number: (options) => schema({ type: 'number', options }),
  Boolean: (options) => schema({ type: 'boolean', options }),
  Array: (items, options) => schema({ type: 'array', items, options }),
  Optional: (inner) => inner,
};
