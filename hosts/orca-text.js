// What Orca types into a session, for every host: they all report it as the user's.

/** Marks of a message no person wrote: mail, an automation run, an event, a worker's start. Orca's notes may stand before them. */
const SENT = new RegExp([
  /^[ \t]*\[Agent mail\b/, /(?:^|\])\u{2500}{2,} From: /u,
  /^\[Orca sent this automation run\b/, /^\[Orca: it is \S+, the time you were asked to act\b/, /^Orca: you were just created\b/,
].map((r) => r.source).join('|'), 'mu')
/** The same, only at the start. */
const SENT_FIRST = new RegExp(`^\\s*(?:${[
  /\[Orca (?:event|rules update)\b/, /You are a worker started by Orca\b/, /You are working inside Orca\b/,
  /You have \d+ orchestration messages?\b/, /Please carry out this task from my Orca coordinator\b/,
].map((r) => r.source).join('|')})`)

/** Orca's lines around a message. One that ends in a colon has only its data below it; others can close some lines later. */
const NOTE = /^[ \t]*\[(?:Orca: |Your (?:SOUL\.md|MEMORY\.md|memory\/) )(?:.*:[ \t]*$|[\s\S]*?\][ \t]*$)/gm
/** What Orca puts under or inside a note, in the order it is removed. */
const UNDER_NOTE = [
  /^<<<[ \t]*\n[\s\S]*?^>>>[ \t]*$/gm,
  // The file's whole text follows, and only the next note ends it.
  /^\[Your SOUL\.md [\s\S]*?\][ \t]*$[\s\S]*?(?=^\[(?:Orca: |Your ))/gm,
  /^## First run[ \t]*\n(?:[ \t]*(?:[-*]|\d+\.)[ \t].*(?:\n|$)|[ \t]*\n)*/gm,
  /^(?:Added|Removed):[ \t]*$|^(?:New|Changed|Deleted): .*$|^If your owner's message answers one, .*$/gm,
]

/** @param {string} text */
export const isSentByOrca = (text) => SENT.test(text) || SENT_FIRST.test(text)

/** The message as typed, without Orca's notes around it. @param {string} text */
export const withoutOrcaNotes = (text) =>
  (text.search(NOTE) === -1 ? text : [...UNDER_NOTE, NOTE].reduce((rest, part) => rest.replace(part, ''), text).trim())
