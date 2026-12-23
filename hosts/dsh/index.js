import { homedir } from 'node:os'
import { join } from 'node:path'
import { writeLog } from '../../core/log.js'
import { nodeFiles } from '../node-files.js'

export const name = 'evercontext'

/**
 * @param {unknown} _ctx cordis context
 * @param {{ dataDir?: string }} [config] the row's config
 */
export function apply(_ctx, config = {}) {
  const dataDir = config.dataDir || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'evercontext')
  void writeLog({ id: 'dsh', now: Date.now, dataDir, files: nodeFiles }, { result: 'loaded' })
}
