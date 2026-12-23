import { join } from 'node:path'
import { getAgentDir } from '@earendil-works/pi-coding-agent'
import { writeLog } from '../../core/log.js'
import { nodeFiles } from '../node-files.js'

/** @param {import('@earendil-works/pi-coding-agent').ExtensionAPI} pi */
export default function evercontext(pi) {
  pi.on('session_start', async () => {
    const dataDir = join(getAgentDir(), 'evercontext')
    await writeLog({ id: 'pi', now: Date.now, dataDir, files: nodeFiles }, { result: 'loaded' })
  })
}
