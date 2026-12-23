import { isSentByOrca, withoutOrcaNotes } from './orca-text.js'

/** What hosts and clients put into a message: pasted text, reminders, attached files, an expanded skill. */
const INJECTED = /<(pasted_content|system-reminder|attached_files?|context|skill|file)\b[^<>]*>[\s\S]*?<\/\1>/gi

/**
 * What a person typed in a message that the host attributes to the user.
 * @param {string} text
 * @returns {string | undefined} empty when they sent only pasted text; undefined when no person wrote it
 */
export function typedText(text) {
  const own = text.replace(INJECTED, '')
  if (isSentByOrca(own)) return undefined
  const typed = withoutOrcaNotes(own)
  // Only notes: Orca speaks for itself.
  return typed === '' && own === text && text !== '' ? undefined : typed.trim()
}

/** For `Session.userTexts`. @param {string[]} messages oldest first */
export function typedTexts(messages) {
  const recent = messages.map(typedText).filter((text) => text !== undefined && text !== '')
  return { first: recent[0], recent: /** @type {string[]} */ (recent) }
}
