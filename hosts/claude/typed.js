/** Starts of whole messages that reach a session as a user's and that nobody typed. */
const INJECTED = new RegExp([
  /Caveat: /, /\[Request interrupted/, /This session is being continued from a previous conversation/,
  // Any plugin's prompt, ours included, and another session's.
  /The \S+ plugin sent a message/, /Another Claude session sent a message/, /\[evercontext\]/, /\[self-compact/,
  // Orca types these into the terminal, so the host reports them as typed.
  /You are a worker started by Orca/, /You are working inside Orca/,
  /You have \d+ orchestration messages?\b/, /Please carry out this task from my Orca coordinator/,
].map((r) => r.source).join('|'))

/** Lines by which Orca marks a whole message as mail or an automation's; its notes may stand before them. */
const ORCA_SENT = new RegExp([
  /^\u{2500}{2,} From: /u, /^\[Agent mail\b/, /^\[Orca sent this automation run\b/,
  /^\[Orca: it is \S+, the time you were asked to act\b/, /^Orca: you were just created\b/,
].map((r) => r.source).join('|'), 'mu')

/** One line in brackets by which Orca introduces its notes; what a person wrote stands under them. */
const NOTE = /^\[(?:Orca\b|Your (?:SOUL\.md|MEMORY\.md|memory\/))/
const NOTE_LINES = new RegExp([
  new RegExp(`${NOTE.source}.*$`), /^(?:New|Changed|Added|Removed|Deleted):.*$/, /^If your owner's message answers one, .*$/,
  /^## First run\n+(?:- .*\n*)+/,
].map((r) => r.source).join('|'), 'gm')
const DATA_END = /^[\s\S]*^>>>$/m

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
  if (INJECTED.exec(rest)?.index === 0 || ORCA_SENT.test(rest)) return ''
  return NOTE.test(rest) ? rest.replace(DATA_END, '').replace(NOTE_LINES, '').trim() : rest
}
