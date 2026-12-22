/**
 * Module loader hook for tests: resolves the host-provided packages to stubs.
 */
const STUBS = {
  typebox: './typebox-stub.mjs',
  '@earendil-works/pi-ai': './pi-stub.mjs',
  '@earendil-works/pi-coding-agent': './pi-stub.mjs',
};

export async function resolve(specifier, context, nextResolve) {
  const stub = STUBS[specifier];
  return stub ? { url: new URL(stub, import.meta.url).href, shortCircuit: true } : nextResolve(specifier, context);
}
