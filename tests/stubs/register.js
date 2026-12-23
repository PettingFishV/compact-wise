// Host packages exist only inside a host; tests get stand-ins.
import { registerHooks } from 'node:module'

const STUBS = new Map([['@earendil-works/pi-coding-agent', new URL('./pi-coding-agent.js', import.meta.url).href]])

registerHooks({
  resolve(specifier, context, next) {
    const url = STUBS.get(specifier)
    return url ? { url, shortCircuit: true } : next(specifier, context)
  },
})
