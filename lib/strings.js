/**
 * Every line the model or the user reads, keyed by UI language. User-supplied
 * handoff content is never translated. The tool texts hold no numbers that
 * change with the session: a changed tool declaration rewrites the cached prefix.
 *
 * @module pi-self-compact/strings
 */

export const STRINGS = {
  en: {
    judge: [
      'The session is quiet and its context is large. Decide whether this is a good point to compact it. Do not call tools; the user does not see this answer.',
      'Ask one thing: would the next step be done worse with only a good summary plus the files on disk than with the full context?',
      'COMPACT when a piece of work is closed, the task is finished, or the next step can start from a summary. These are not reasons to wait, because a summary carries them verbatim: a question or draft waits for the user; a background task runs and its result can be read on its own; little or nothing is left to do (the next message still pays for the whole context).',
      'WAIT when the next step needs detail that exists only in this conversation and a summary would lose: a debugging loop with a live hypothesis, a change applied halfway, a result about to be compared with many values just measured, a long text being revised turn by turn and not saved in a file.',
      'First line: exactly COMPACT or WAIT, then ": " and the reason in one short sentence. After COMPACT, add up to 15 lines for the summarizer: where the work stands, the next step, and the details it must keep verbatim. It sees only the first 2,000 characters of each tool result, so copy exact values from longer ones.',
    ].join('\n'),
    quietPreamble: 'This compaction runs while the session is quiet; there is no handoff. Write the summary so work can resume without the conversation: keep every instruction the user gave verbatim. Copy verbatim, never paraphrase: any question to the user that is still unanswered, with its options; every unsent draft in full; every running background task with its id and how it reports back; file paths, commands, error strings, numbers and IDs. End with the next step: the work in progress, or who or what it waits for. When nothing is left to do, state that the task is finished and the next turn waits for the user; do not invent follow-up work.',
    handoffPreamble: 'This compaction was requested by the model in the middle of a task, with the handoff below. Keep every standing order, decision, artifact path, pending item and next step in the summary (verbatim where possible); afterwards work resumes from the handoff.',
    quietNote: (recall, file) => `[self-compact] The context was compacted while the session was quiet. The summary is lossy: for an exact path, error string, value or command from before it, ${recall ? 'call self_compact_recall' : `search ${file ?? 'the session file'}`} instead of guessing.`,
    steer: (pct) => `[self-compact] Context ${pct}%. Call compact_now at the next safe step, once the current edit or command is complete; work resumes at next_step by itself. You judge the moment: first finish a step whose details a summary would lose (a debugging loop, a half-done edit, a comparison with values just measured). Open questions, running background tasks and unsent drafts are not reasons to wait: write them verbatim in pending.`,
    stale: '[self-compact] The queued compact_now expired (several tool calls followed, so the handoff no longer reflects the current state) and was dropped. To still compact, call compact_now again with the latest state.',
    failed: (reason) => `[self-compact] The queued compact_now could not run (${reason}) and was dropped. To still compact, call it again with the latest state.`,
    failedResume: (reason, next) => `[self-compact] compact_now did not run (${reason}). Nothing was compacted and the full context is still here. Do not call compact_now again until the next reminder; continue the task now.\nNext step: ${next}`,
    scheduled: (pct, file) => `compact_now: scheduled at ${pct}%.\nhandoff: ${file}\nEnd this turn now with one short line and call no more tools. The compaction runs once the agent is idle, then work resumes from next_step by itself.`,
    duplicate: (node) => `compact_now: a compaction is already scheduled (node "${node}"); nothing new was queued.`,
    denyBelow: (used, pct, floor, p) => `compact_now denied: context is ${used} (${pct}%), below ${floor}; a compaction would leave about ${p}, so it does not pay off yet. Keep working.`,
    denyNoUsage: 'compact_now denied: the context size is not known yet; try again after the next response.',
    denyMode: 'compact_now denied: a print or json run ends with its answer, so nothing could resume afterwards.',
    denyMissing: (fields) => `compact_now denied: missing required field(s) ${fields}. Call it again with the complete handoff.`,
    denyWrite: (msg) => `compact_now denied: the handoff file could not be written (${msg}). Nothing was scheduled.`,
    denyUserNotRequested: 'compact_now denied: user_requested counts only when the user\'s latest message asks to compact. Keep working.',
    description: [
      'Compact your own context in the middle of a long task, then resume at next_step. The call queues: Pi compacts after this turn ends and work continues by itself.',
      'Call it once the current edit or command is complete, before starting the next step. You judge the moment: ask whether the next step would be done worse with only a summary plus the files on disk. Open questions, running background tasks and unsent drafts are not reasons to wait: write them verbatim in pending. A debugging loop, a half-done edit, or numbers and text that exist only in the conversation are.',
      'A small context is refused. After "scheduled", end the turn with one line and call no more tools.',
    ].join('\n'),
    snippet: 'Compact your own context in the middle of a long task; work resumes automatically',
    params: {
      node: 'Where the work stands, in one sentence, e.g. "plan written -> start implementation".',
      next_step: 'The first concrete action after compaction, as an instruction to yourself.',
      objective: 'Goal of the whole task, one or two sentences.',
      standing_orders: 'The user\'s "don\'t/must" rules, permissions and preferences, verbatim.',
      decisions: 'Decisions taken, each with its reason.',
      artifacts: 'Files, branches, URLs and IDs produced, with paths.',
      pending: 'Verbatim: every open item (running tasks, drafts awaiting approval, questions with their options) and how it reports back.',
      done: 'Finished work worth naming.',
      drop: 'Threads explicitly dropped.',
      lessons: 'What failed and why, one line each, so it is not retried.',
      language: 'Language rules this session uses: {"chat": "<conversation language as the user set it>", "outputs": ["<one rule per channel: code, commit, PR, spec, outgoing text>"]}.',
      user_requested: 'True only when the user\'s latest message explicitly asked to compact now; the size check is then skipped.',
    },
    recallDescription: 'Search the raw session history (including messages already folded into compaction summaries) for exact paths, error strings, values or commands from before a compaction. Read-only; no network, no LLM call.',
    recallSnippet: 'Search raw session history (pre-compaction messages included) by keyword or entry id',
    recallGuidelines: ['Use self_compact_recall after a compaction when you need an exact path, error string, value or command from before the compaction instead of guessing or redoing work.'],
    recallParams: {
      query: 'Keyword (case-insensitive substring) or /regex/flags to search for.',
      entry_id: 'Read one entry in full by its session entry id (prefix match ok).',
      limit: 'Max matches to return (default 5, max 20).',
      offset: 'Skip this many matches (paging).',
    },
    recallEmpty: 'self_compact_recall: no matching entries in this session.',
    status: {
      measuring: 'measuring',
      toQuiet: (x) => `${x} to quiet line`,
      due: (pct) => `${pct}%, compacts when quiet`,
      pending: 'compact queued',
      compacting: 'compacting',
    },
    command: {
      description: 'Show self-compact status, or compact now without a prompt afterwards: /self-compact now',
      lines: (l) => `floor ${l.floor} · quiet ${l.quiet} · steer ${l.steer} · P ${l.p} · Pi compacts at ${l.limit}`,
      noUsage: 'context size not known yet',
      busy: 'the agent is busy or a compaction is pending; try again when it is idle',
      started: 'compacting',
      failed: (reason) => `compaction not run: ${reason}`,
      invalid: (keys) => `invalid selfCompact settings, defaults used: ${keys}`,
    },
  },
  zh: {
    judge: [
      '会话现在安静，上下文已经很大。请判断现在是不是压缩的合适节点。不要调用工具，用户看不到这条回答。',
      '只问一件事：下一步如果只靠一份好的摘要加磁盘上的文件来做，会不会比带着完整上下文做得更差？',
      '一块工作已收尾、任务已完成，或下一步能从摘要开始时，回答 COMPACT。以下都不是等待的理由，摘要会逐字带上：有问题或草稿在等用户；后台任务在跑，而它的结果可以单独看懂；没有或只剩一点工作（下一条消息仍要为整个上下文付费）。',
      '下一步要用到只存在于当前对话、摘要会丢的细节时，回答 WAIT：调试循环进行中、假设还没验证；改动只做到一半；马上要拿结果和刚量出的一批数值逐项对照；一份长文本正逐轮修改，又没有存成文件。',
      '第一行只写 COMPACT 或 WAIT，后面接「: 」和一句简短理由。回答 COMPACT 时，再给摘要器写最多 15 行：工作做到哪、下一步是什么、哪些细节必须逐字保留。摘要器只能看到每个工具结果的前 2,000 个字符，更长结果里的准确数值请直接抄出来。',
    ].join('\n'),
    quietPreamble: '这次压缩在会话安静时进行，没有交接单。请把摘要写到无需原始对话也能接着干：用户给过的每一条指令逐字保留。以下内容逐字照抄、不要转述：还没得到用户回答的问题及其选项；没发出的草稿全文；在跑的每个后台任务，带 ID 和回报方式；文件路径、命令、报错原文、数值和 ID。以下一步收尾：正在做什么，或在等谁、等什么。如果已经没有要做的事，就写明任务已完成、下一轮等用户发话，不要编造后续工作。',
    handoffPreamble: '这是模型在任务中途主动发起的压缩，交接单在下面。常驻指令、决定、产物路径、待处理事项和下一步都要保留在摘要里（尽量逐字）；压完会按交接单接着做。',
    quietNote: (recall, file) => `[self-compact] 上下文在会话安静时压缩过。摘要会丢细节：需要压缩前的路径、报错原文、数值或命令时，${recall ? '调用 self_compact_recall 查' : `到 ${file ?? '会话文件'} 里搜`}，不要猜。`,
    steer: (pct) => `[self-compact] 上下文 ${pct}%。当前这处编辑或这条命令完成后，在下一个安全步骤调用 compact_now；压完会自动按 next_step 接着做。时机由你判断：如果这一步要用到摘要会丢的细节（调试循环、做到一半的改动、和刚量出的数值对照），先把它做完。没答的问题、在跑的后台任务、没发的草稿都不是等待的理由：逐字写进 pending。`,
    stale: '[self-compact] 排队的 compact_now 已过期（之后又调用了多个工具，交接单不再反映当前状态），已丢弃。若仍要压缩，请用最新状态重新调用 compact_now。',
    failed: (reason) => `[self-compact] 排队的 compact_now 未能执行（${reason}），已丢弃。若仍要压缩，请用最新状态重新调用。`,
    failedResume: (reason, next) => `[self-compact] compact_now 未执行（${reason}）。上下文没有压缩，内容都还在。下次提醒之前不要再调用 compact_now，现在继续任务。\n下一步：${next}`,
    scheduled: (pct, file) => `compact_now：已排队（上下文 ${pct}%）。\n交接单：${file}\n现在用一行话收尾本轮，不要再调用任何工具。agent 空闲后压缩，并自动按 next_step 续接。`,
    duplicate: (node) => `compact_now：已有一个排队中的压缩（节点「${node}」），没有新排队。`,
    denyBelow: (used, pct, floor, p) => `compact_now 未执行：上下文 ${used}（${pct}%），低于 ${floor}；压缩后约剩 ${p}，现在压不划算，继续工作。`,
    denyNoUsage: 'compact_now 未执行：上下文大小暂不可知，下一次响应后再试。',
    denyMode: 'compact_now 未执行：print/json 运行答完就结束，压完没有机会续接。',
    denyMissing: (fields) => `compact_now 未执行：缺少必填字段 ${fields}。补全交接后重新调用。`,
    denyWrite: (msg) => `compact_now 未执行：交接单写入失败（${msg}），没有排队。`,
    denyUserNotRequested: 'compact_now 未执行：只有用户最新消息明确要求压缩时 user_requested 才有效。继续工作。',
    description: [
      '在长任务中途压缩你自己的上下文，然后按 next_step 接着做。调用只排队：本轮结束后 Pi 压缩，随后自动续接。',
      '当前这处编辑或这条命令完成后、开始下一步之前调用。时机由你判断：下一步如果只靠摘要加磁盘上的文件来做，会不会做得更差。没答的问题、在跑的后台任务、没发的草稿都不是等待的理由：逐字写进 pending。调试循环、做到一半的改动、只存在于对话里的数值或文本才是。',
      '上下文太小时会被拒绝。收到「已排队」后用一行话收尾本轮，不要再调用任何工具。',
    ].join('\n'),
    snippet: '在长任务中途压缩自己的上下文，压完自动接着做',
    params: {
      node: '工作做到哪，一句话，如"plan 已落盘 → 开始实现"。',
      next_step: '压缩后的第一步具体动作，写成给自己的指令。',
      objective: '整个任务的目标，一两句。',
      standing_orders: '用户的"不要/必须"、授权、偏好，原话。',
      decisions: '已定决定，每条带理由。',
      artifacts: '产物：文件、分支、URL、ID，带路径。',
      pending: '逐字写：每个未完成项（在跑的任务、待批准草稿、带选项的提问）及回报方式。',
      done: '值得一提的已完成工作。',
      drop: '明确丢弃的支线。',
      lessons: '试过不行的做法及原因，每条一行，免得重试。',
      language: '本会话在用的语言约定：{"chat": "<用户设定的对话语言>", "outputs": ["<每个渠道一条：代码、commit、PR、spec、对外文字>"]}。',
      user_requested: '只在用户最新消息明确要求现在压缩时填 true，此时不检查大小。',
    },
    recallDescription: '在会话原始历史（包括已折进压缩摘要的消息）里检索压缩前的精确路径、报错原文、数值或命令。只读；不联网、不调模型。',
    recallSnippet: '按关键词或 entry id 检索会话原始历史（含压缩前的消息）',
    recallGuidelines: ['压缩后需要压缩前的精确路径、报错原文、数值或命令时，用 self_compact_recall 查，不要猜，也不要重做。'],
    recallParams: {
      query: '关键词（大小写不敏感子串）或 /正则/flags。',
      entry_id: '按 session entry id 全量读一条（支持前缀）。',
      limit: '最多返回条数（默认 5，最大 20）。',
      offset: '跳过前面多少条（分页）。',
    },
    recallEmpty: 'self_compact_recall：本会话没有匹配的记录。',
    status: {
      measuring: '测量中',
      toQuiet: (x) => `距安静线 ${x}`,
      due: (pct) => `${pct}%，安静后压缩`,
      pending: '压缩已排队',
      compacting: '压缩中',
    },
    command: {
      description: '查看 self-compact 状态；/self-compact now 立即压缩，压完不发 prompt',
      lines: (l) => `下限 ${l.floor} · 安静线 ${l.quiet} · 提醒线 ${l.steer} · P ${l.p} · Pi 自动压缩点 ${l.limit}`,
      noUsage: '上下文大小暂不可知',
      busy: 'agent 正忙或已有压缩在排队，空闲后再试',
      started: '开始压缩',
      failed: (reason) => `压缩未执行：${reason}`,
      invalid: (keys) => `selfCompact 设置无效，已用默认值：${keys}`,
    },
  },
};

/**
 * Strings for one UI language.
 * @param {string} language - 'en' or 'zh'.
 * @returns {object} string table.
 */
export function strings(language) {
  return STRINGS[language === 'zh' ? 'zh' : 'en'];
}
