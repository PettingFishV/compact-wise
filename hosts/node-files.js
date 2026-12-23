import { appendFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'

/** @type {Pick<import('../core/types.d.ts').Files, 'append'>} */
export const nodeFiles = {
  async append(path, line) {
    await mkdir(dirname(path), { recursive: true })
    await appendFile(path, `${line}\n`, 'utf8')
  },
}
