import { isSentByOrca, withoutOrcaNotes } from '../orca-text.js'

/** Starts of whole messages that reach a session as a user's and that nobody typed. */
const INJECTED = new RegExp([
  /Caveat: /, /\[Request interrupted/, /This session is being continued from a previous conversation/,
  // Any plugin's prompt, ours included, and another session's.
  /The \S+ plugin sent a message/, /Another Claude session sent a message/, /\[evercontext\]/, /\[self-compact/,
].map((r) => r.source).join('|'))

/** A pasted block's closing tag repeats its id; the other tags are the host's and its hooks'. */
const BLOCK = /<([a-z][\w-]*)(?:\s[^<>]*)?>[\s\S]*?<\/\1(?:\s[^<>]*)?>/gi
const HOST_TAG = /^(?:pasted_content|system-reminder|command-\w+|local-command-\w+|task-notification|teammate-message|cross-session-message|channel|user-prompt-submit-hook|bash-\w+|ide_\w+)$/i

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
 * What a person typed in a user message; empty when nobody did.
 * @param {string} text
 */
export function typedText(text) {
  const line = asTyped(text)
  // The arguments of /compact may be our own instructions.
  if (line !== text && (/^\/compact\b/.test(line) || !REQUEST.test(line.replace(/^\S+/, '')))) return ''
  const rest = line.replace(BLOCK, (block, tag) => (HOST_TAG.test(tag) ? '' : block)).trim()
  return INJECTED.exec(rest)?.index === 0 || isSentByOrca(rest) ? '' : withoutOrcaNotes(rest)
}
