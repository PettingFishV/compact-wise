/**
 * Module loader hook for tests: resolves the host-provided `typebox` package to the stub.
 */
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'typebox') {
    return { url: new URL('./typebox-stub.mjs', import.meta.url).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
