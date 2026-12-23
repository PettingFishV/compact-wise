import { isSentByOrca, withoutOrcaNotes } from '../orca-text.js'

/** Starts of whole messages that reach a session as a user's and that nobody typed. */
const INJECTED = new RegExp([
  /Caveat: /, /\[Request interrupted/, /This session is being continued from a previous conversation/,
  // Any plugin's prompt, ours included, and another session's. Resumed sessions have lines under our earlier names.
  /The \S+ plugin sent a message/, /Another Claude session sent a message/, /\[(?:compact-wise|evercontext)\]/, /\[self-compact/,
].map((r) => r.source).join('|'))

/** A pasted block's closing tag repeats its id; the other tags are the host's and its hooks'. */
const BLOCK = /<([a-z][\w-]*)(?:\s[^<>]*)?>[\s\S]*?<\/\1(?:\s[^<>]*)?>/gi
const HOST_TAG = /^(?:pasted_content|system-reminder|command-\w+|local-command-\w+|task-notification|teammate-message|cross-session-message|channel|user-prompt-submit-hook|bash-\w+|ide_\w+)$/i
const PASTED = /<pasted_content\b/i

/** More than one word, or Chinese: a request, not a setting such as a model's name. */
const REQUEST = /\S\s+\S|\p{Script=Han}/u

/**
 * A slash command as it was typed: the conversation and turn.start have it in tags. Other text is returned as it is.
 * @param {string} text
 */
export function asTyped(text) {
  const name = /^\s*<command-(?:name|message)>/.test(text) ? /<command-name>([^<]*)/.exec(text)?.[1].trim() : ''
  return name ? `${name} ${/<command-args>([\s\S]*)<\/command-args>/.exec(text)?.[1] ?? ''}`.trim() : text
}

/**
 * What a person typed in a user message.
 * @param {string} text
 * @returns {string | undefined} empty when they sent only pasted text or an image; undefined when no person wrote it
 */
export function typedText(text) {
  const line = asTyped(text)
  // The arguments of /compact may be our own instructions.
  if (line !== text && (/^\/compact(?!\S)/.test(line) || !REQUEST.test(line.replace(/^\S+/, '')))) return undefined
  const rest = line.replace(BLOCK, (block, tag) => (HOST_TAG.test(tag) ? '' : block)).trim()
  if (INJECTED.exec(rest)?.index === 0 || isSentByOrca(rest)) return undefined
  // Only the host's tags or Orca's notes: they speak for themselves.
  return withoutOrcaNotes(rest) || (line.trim() === '' || PASTED.test(line) ? '' : undefined)
}
