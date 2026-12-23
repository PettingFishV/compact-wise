// @ts-nocheck -- uses host APIs that hosts/hosts.d.ts leaves out
const ROUNDS = 150
let ran = false

export const register = (on) => {
  on('turn.complete', async ($, e, next) => {
    if (ran) return next(e)
    ran = true
    const dir = await $.env.get('PROBE_DIR')
    const out = {}
    const timed = async (work) => {
      const start = await $.clock.now()
      const result = await work().catch((error) => ({ threw: String(error) }))
      return { ms: (await $.clock.now()) - start, result }
    }

    out.fork = await timed(() => $.model.fork({ prompt: 'PROBE-FAST' }))
    const stop = new AbortController()
    out.forkAborted = await timed(async () => {
      const reply = $.model.fork({ prompt: 'PROBE-SLOW' }, { signal: stop.signal })
      await $.clock.sleep(1500)
      stop.abort()
      return reply
    })
    out.forkAlreadyAborted = await timed(() => $.model.fork({ prompt: 'PROBE-NEVER' }, { signal: stop.signal }))

    // A reader outside polls each target except `alone` while it is replaced.
    const texts = ['a', 'b'].map((c) => c.repeat(400_000))
    const rename = async (to, text) => {
      await $.fs.write(`${to}.tmp`, text)
      await $.fs.rename(`${to}.tmp`, to)
    }
    const retried = async (to, text) => {
      await $.fs.write(`${to}.tmp`, text)
      for (let i = 1; ; i += 1) {
        try {
          return await $.fs.rename(`${to}.tmp`, to)
        } catch (error) {
          if (i === 10) throw error
          out.mostTries = Math.max(out.mostTries ?? 0, i + 1)
          await $.clock.sleep(10 * i)
        }
      }
    }
    for (const [name, replace] of Object.entries({ write: (to, text) => $.fs.write(to, text), rename, retried, alone: rename })) {
      const errors = {}
      await $.fs.write(`${dir}/${name}.txt`, texts[0])
      await $.fs.write(`${dir}/${name}.start`, '')
      for (let i = 0; i < ROUNDS; i += 1) {
        await replace(`${dir}/${name}.txt`, texts[i % 2]).catch((error) => {
          const key = String(error).split(dir).join('')
          errors[key] = (errors[key] ?? 0) + 1
        })
      }
      await $.fs.write(`${dir}/${name}.stop`, '')
      out[name] = { rounds: ROUNDS, errors }
    }
    await $.fs.write(`${dir}/out.json`, JSON.stringify(out))
    return next(e)
  })
}
