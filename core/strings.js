// Every text a person or a model reads. Text a person wrote is never translated.
// The tool texts hold nothing that changes with the session: a changed tool rewrites the cached prefix.

/** Not every host tells the size after a compaction. @param {string} from @param {number | undefined} before @param {number | undefined} after */
const change = (from, before, after) => {
  if (before === undefined) return ''
  return after === undefined ? `${from} ${before}%` : `${before}% -> ${after}%`
}

const en = {
  judge: {
    rules: [
      'The session is quiet and its context is large. Decide whether this is a good point to compact it. Answer in text and call no tools; the user does not see this exchange.',
      'Ask one thing: would the next step go worse with only a good summary plus the files on disk than with the full context?',
      'COMPACT when a piece of work is closed, the task is finished, or the next step can start from a summary. These are not reasons to wait, because they are carried over verbatim: a question or draft waits for the user; a background job runs and its result can be read on its own; little or nothing is left to do (the next message still pays for the whole context).',
      'WAIT when the next step needs detail that exists only in this context and a summary would lose: a debugging loop with a live hypothesis, a change applied halfway, a result about to be compared with many values just measured, a long text being revised turn by turn and not saved in a file.',
      'First line: exactly COMPACT or WAIT, then ": " and the reason in one short sentence.',
    ],
    notesForSummarizer: 'After COMPACT, add up to 15 lines for the summarizer: where the work stands, the next step, and the details it must keep verbatim.',
    notesForSelf: 'After COMPACT, add up to 15 lines of notes to yourself, handed back to you verbatim after the compaction: where the work stands, the next step, and the exact paths, numbers, IDs, error strings and user rules a summary could blur.',
    /** @param {number} n */
    truncated: (n) => `The summarizer sees only the first ${n} characters of each tool result, so copy exact values from longer ones.`,
  },
  tool: {
    description: [
      'Compact your own context in the middle of a long task, then resume at next_step. The call queues: the compaction runs after this turn ends, and work continues by itself.',
      'Call it once the current edit or command is complete, before starting the next step. You judge the moment: first finish a step whose details a summary would lose (a debugging loop, a half-done edit, a comparison with values just measured). Open questions, running background jobs and unsent drafts are not reasons to wait: write them verbatim in pending.',
      'Fill in every field that applies; only node and next_step are required. A small context is refused. After "Queued", end the turn with one line and call no more tools.',
    ].join('\n'),
    node: 'Where the work stands, in one sentence, e.g. "plan written -> start implementation".',
    next_step: 'The first concrete action after the compaction, as an instruction to yourself.',
    objective: 'Goal of the whole task, one or two sentences.',
    standing_orders: 'The user\'s "don\'t/must" rules, permissions and preferences, verbatim.',
    decisions: 'Decisions taken, each with its reason.',
    artifacts: 'Files, branches, links and IDs produced, with paths.',
    pending: 'Verbatim: every open item (questions to the user with their options, unsent drafts, running jobs with their ids, awaited replies) and how it reports back.',
    done: 'What is finished, briefly.',
    drop: 'Threads explicitly dropped.',
    lessons: 'What failed and why, one line each, so it is not retried.',
    language: 'Language rules this session uses, not global defaults. chat: the conversation language as the user set it; leave it out when unsure. outputs: one rule per channel (code, commits, PRs, specs, outgoing text), in the user\'s words.',
    user_requested: 'True only when the user\'s latest message explicitly asked to compact. It lets a small context through. Never set it on your own judgment.',
  },

  handoffPreamble: 'This compaction was started by the model in the middle of a task. Write the summary from the handoff below: keep "Standing orders" verbatim, never paraphrase; list every "Pending" item with how it reports back; end the summary with "Next step". Copy exactly, never paraphrase: file paths with line numbers, function signatures and load-bearing code lines, error strings, numbers and IDs, the original request and how the goal changed since. Drop: logs whose result is already stated, repeated reads of the same file, the step-by-step path to a conclusion, and dead ends (keep the lesson of each in one line).',
  quietPreamble: 'The model did not request this compaction, so there is no handoff. Write the summary so work can resume without the conversation: keep every instruction the user gave verbatim. Copy verbatim, never paraphrase: any question to the user that is still unanswered, with all its options; every unsent draft in full; every running background job with its id and how it reports back; file paths, commands, error strings, numbers and IDs. List the open items. End with "Next step": the work in progress, or who or what it waits for. When nothing is left to do, state plainly that the task is finished and the next turn waits for the user; do not invent follow-up work.',
  /** @param {string} chat empty when unknown */
  writeIn: (chat) => `${chat && `Write the summary in this language: ${chat}. `}The summary's first section is "Language rules", copying each rule verbatim.`,
  /** @param {string} file */
  handoffFile: (file) => `The full handoff is in ${file} (readable after the compaction).`,
  carriedOver: 'Carried over from the previous handoff of this session (check against the conversation; drop what is finished):',

  /** @param {string} node */
  handoffTitle: (node) => `# Handoff: ${node}`,
  colon: ': ',
  node: 'Node',
  language: 'Language rules',
  objective: 'Objective',
  intent: 'Original request',
  standing: "Standing orders (user's words)",
  decisions: 'Decisions',
  artifacts: 'Artifacts',
  pending: 'Pending',
  done: 'Done',
  next: 'Next step',
  lessons: 'Lessons from dead ends',
  dropped: 'Dropped threads',
  recent: 'Recent user messages',
  judgeNotes: 'Notes from the model for this summary',
  lastAnswer: 'Last answer (verbatim)',

  chat: 'Chat: ',
  separator: ' | ',
  languageName: { zh: 'Chinese', en: 'English' },
  /** @param {string} line */
  rulesApply: (line) => `[compact-wise] Language rules still apply: ${line}`,

  /** @param {number} before @param {number | undefined} after @param {string} file */
  compacted: (before, after, file) => `[compact-wise] Context compacted (${change('from', before, after)}). Handoff: ${file}`,
  /** @param {number} n */
  more: (n) => `- (${n} more in the handoff file)`,
  resume: 'Continue with the next step now. If a turn after the compaction, such as one that answered mail, already did the next step, do not do it again: go on from there. The summary is lossy: read the handoff for details, do not guess or redo the work.',
  /** @param {string} reason @param {string} next @param {string} file */
  failedResume: (reason, next, file) => `[compact-wise] compact_now did not run (${reason}). Nothing was compacted and the full context is still here. Do not call compact_now again until the next reminder; continue the task now.\nNext step: ${next}\nHandoff: ${file}`,
  interjected: 'The user wrote after this handoff was made. Where their message differs from it, follow the user.',
  /** @param {string} reason */
  failedNote: (reason) => `[compact-wise] The queued compact_now could not run (${reason}) and was dropped. To still compact, call it again with the latest state.`,
  /** @param {string | undefined} file */
  compactedNote: (file) => `[compact-wise] The context was compacted since the last message.${file ? ` Last handoff: ${file}.` : ''}`,
  /** For a prompt typed while it ran. @param {string | undefined} file */
  compactingNote: (file) => `[compact-wise] A compaction was running when this message was sent. If it succeeded, the conversation above is now a summary; if not, it is unchanged.${file ? ` Last handoff: ${file}.` : ''}`,
  ownNotes: 'Your notes from just before it, verbatim:',
  stale: '[compact-wise] The queued compact_now expired (several tool calls followed, so the handoff no longer reflects the current state) and was dropped. To still compact, call compact_now again with the latest state.',
  /** @param {number} pct */
  steer: (pct) => `[compact-wise] Context ${pct}%. Call compact_now as soon as the current edit or command is complete, before starting the next step; work resumes at next_step by itself. You judge the moment: first finish a step whose details a summary would lose (a debugging loop, a comparison with values just measured). Open questions, running background jobs and unsent drafts are not reasons to wait: write them verbatim in pending. The only reasons to continue are a half-applied change, or a task that ends within a few calls.`,

  /** @param {number} pct @param {string} file */
  queued: (pct, file) => `Queued at ${pct}%. Handoff: ${file}\nEnd the turn now with one line and call no more tools. The compaction runs after the turn, then work resumes at next_step by itself.`,
  deny: {
    inactive: 'compact_now is not available here: only the main interactive session compacts, and only while the plugin is on. Keep working.',
    busy: 'A compaction is already running; keep working.',
    /** @param {string} fields */
    missing: (fields) => `The handoff lacks required fields: ${fields}. Call again with the complete handoff.`,
    noUsage: 'The context size is not known yet; try again after the next response.',
    /** @param {{ used: string, pct: number, floor: string, p: string }} o */
    below: ({ used, pct, floor, p }) => `Context is ${used} (${pct}%), below ${floor}; a compaction would leave about ${p}, so it does not pay off yet. Keep working. If the user's latest message asked to compact, call again with user_requested: true.`,
    declined: 'The user did not confirm a compaction this early; keep working.',
    interrupted: 'The turn ended before the compaction was queued; nothing was queued.',
    /** @param {string} reason */
    write: (reason) => `The handoff file could not be written (${reason}); nothing was queued.`,
    /** @param {string} reason */
    error: (reason) => `compact_now failed (${reason}); nothing was queued. Keep working.`,
  },
  /** @param {number} pct @param {string} p */
  confirm: (pct, p) => `Context is ${pct}% and a compaction would leave about ${p}, so it saves little now. Compact anyway?`,
  yes: 'Compact',
  no: 'Keep working',
  /** @param {string} file one JSON object per line */
  history: (file) => `Text from before a compaction is in the transcript: search ${file} with grep, do not read it whole.`,
  stopReason: 'The turn ends for the queued compact_now; work resumes after it.',

  status: {
    measuring: 'measuring',
    /** @param {string} left */
    toQuiet: (left) => `${left} to quiet line`,
    /** @param {number} pct */
    due: (pct) => `${pct}%, compacts when quiet`,
    /** @param {string} node */
    queued: (node) => `compact queued: ${node}`,
    compacting: 'compacting',
  },
  /** @param {number | undefined} before @param {number | undefined} after */
  toastDone: (before, after) => `compacted ${change('from', before, after)}`.trim(),
  /** @param {string} reason */
  toastFailed: (reason) => `compaction not run: ${reason}`,
  toastStopped: 'the work could not be resumed by itself; send any message to go on',
  /** @param {string} keys */
  invalidConfig: (keys) => `invalid settings, defaults used: ${keys}`,
  command: {
    description: 'Context size and compaction lines; "now" compacts at once',
    off: 'CompactWise is off in this session',
    busy: 'busy or already compacting; try again when the session is idle',
    noUsage: 'context size not known yet',
    /** @param {{ used: string, of: string, pct: number, floor: string, quiet: string, steer: string, p: string, limit: string }} o */
    lines: (o) => `${o.used} / ${o.of} (${o.pct}%)\nfloor ${o.floor}, quiet ${o.quiet}, steer ${o.steer}, after a compaction ${o.p}, host compacts at ${o.limit}`,
  },
}

/** @type {typeof en} */
const zh = {
  judge: {
    rules: [
      '会话现在安静，上下文已经很大。请判断现在是不是压缩的合适节点。用文字回答，不要调用工具；用户看不到这次问答。',
      '只问一件事：下一步如果只靠一份好的摘要加磁盘上的文件来做，会不会比带着完整上下文做得差？',
      '一块工作已收尾、任务已完成，或下一步能从摘要开始时，回答 COMPACT。以下都不是等待的理由，它们会逐字带过去：有问题或草稿在等用户；后台任务在跑，而它的结果可以单独看懂；没有或只剩一点工作（下一条消息仍要为整个上下文付费）。',
      '下一步要用到只存在于当前上下文、摘要会丢的细节时，回答 WAIT：调试循环进行中、假设还没验证；改动只做到一半；马上要拿结果和刚量出的一批数值逐项对照；一份长文本正逐轮修改，又没有存成文件。',
      '第一行只写 COMPACT 或 WAIT，接 ": " 和一句话理由。',
    ],
    notesForSummarizer: '回答 COMPACT 时，再给写摘要的人最多 15 行：做到哪了、下一步是什么、哪些细节必须逐字保留。',
    notesForSelf: '回答 COMPACT 时，再给自己写最多 15 行备忘，压缩后会原样交还给你：做到哪了、下一步是什么，以及摘要可能写糊的路径、数值、ID、报错原文和用户规则。',
    truncated: (n) => `写摘要的人只能看到每个工具结果的前 ${n} 个字符，更长结果里的准确数值请直接抄出来。`,
  },
  tool: {
    description: [
      '在长任务中途压缩你自己的上下文，然后按 next_step 接着做。调用只排队：本轮结束后压缩，随后自动续接。',
      '当前这处编辑或这条命令一完成就调用，再开始下一步。时机由你判断：如果这一步要用到摘要会丢的细节（调试循环、做到一半的改动、和刚量出的数值对照），先把它做完。没答的问题、在跑的后台任务、没发的草稿都不是等待的理由：逐字写进 pending。',
      '适用的字段都要填；必填的只有 node 和 next_step。上下文还小时会被拒绝。收到「已排队」后用一行话收尾本轮，不要再调用任何工具。',
    ].join('\n'),
    node: '做到哪了，一句话，如"plan 已落盘 → 开始实现"。',
    next_step: '压缩后的第一步具体动作，写成给自己的指令。',
    objective: '整个任务的目标，一两句。',
    standing_orders: '用户的"不要/必须"、授权、偏好，原话。',
    decisions: '已定决定，每条带理由。',
    artifacts: '产物：文件、分支、链接、ID，带路径。',
    pending: '逐字写：每个未完成项（等用户回答的问题及选项、没发的草稿、在跑的任务及 ID、等外部回复的事）和它如何回报。',
    done: '已完成的事，简述。',
    drop: '明确丢弃的支线。',
    lessons: '试过不行的做法及原因，每条一行，免得重试。',
    language: '本会话实际在用的语言约定，不是全局默认。chat：用户设定的对话语言，不确定就不填。outputs：每个渠道（代码、commit、PR、spec、对外文字）一条，用用户的原话。',
    user_requested: '仅当用户最新一条消息明确要求压缩时填 true，上下文小也能压。不要凭自己的判断填。',
  },

  handoffPreamble: '这是模型在任务中途主动发起的压缩，请按下面的交接单写摘要：「常驻指令」逐字保留，不要转述；「待处理」每一项都要列出，写明各自如何回报；摘要以「下一步」收尾。以下内容原样照抄、不要转述：带行号的文件路径、函数签名和关键代码行、报错原文、数值和 ID、用户最初的需求及之后目标的变化。可以丢掉：结论已写明的日志、同一文件的重复读取、得出结论的逐步过程、走不通的路（每条留一行教训）。',
  quietPreamble: '这次压缩不是模型发起的，没有交接单。请把摘要写到无需原始对话也能接着干：用户给过的每一条指令逐字保留。以下内容逐字照抄、不要转述：还没得到用户回答的问题及其全部选项；没发出的草稿全文；在跑的每个后台任务，带 ID 和回报方式；文件路径、命令、报错原文、数值和 ID。列出未完成事项。以「下一步」收尾：正在做什么，或在等谁、等什么。如果已经没有要做的事，就直说任务已完成、下一轮等用户发话，不要编造后续工作。',
  writeIn: (chat) => `${chat && `用这种语言写摘要：${chat}。`}摘要的第一节是「语言约定」，各条规则原样照抄。`,
  handoffFile: (file) => `完整交接单在 ${file}（压缩后可回读）。`,
  carriedOver: '以下沿用本会话上一份交接单（请对照对话核实，已完成的可丢）：',

  handoffTitle: (node) => `# 节点交接：${node}`,
  colon: '：',
  node: '节点',
  language: '语言约定',
  objective: '目标',
  intent: '用户最初的需求',
  standing: '常驻指令（用户原话）',
  decisions: '已定决定',
  artifacts: '产物',
  pending: '待处理',
  done: '已完成',
  next: '下一步',
  lessons: '走不通的路及教训',
  dropped: '丢弃的支线',
  recent: '用户最近原话',
  judgeNotes: '模型给这份摘要的说明',
  lastAnswer: '最近一条回答（逐字）',

  chat: '对话：',
  separator: '｜',
  languageName: { zh: '中文', en: '英文' },
  rulesApply: (line) => `[compact-wise] 语言约定仍然有效：${line}`,

  compacted: (before, after, file) => `[compact-wise] 上下文已压缩（${change('压缩前', before, after)}）。交接单：${file}`,
  more: (n) => `- （另有 ${n} 条见交接单）`,
  resume: '现在按下一步继续。如果压缩后的某一轮（例如处理邮件的那轮）已经做完下一步，不要再做一次，接着往下做。摘要会丢细节：需要时回读交接单，不要猜，也不要重做。',
  failedResume: (reason, next, file) => `[compact-wise] compact_now 未执行（${reason}）。上下文没有压缩，内容都还在。下次提醒之前不要再调用 compact_now，现在继续任务。\n下一步：${next}\n交接单：${file}`,
  interjected: '交接单写好之后用户又发过消息。两者不一致时，以用户的消息为准。',
  failedNote: (reason) => `[compact-wise] 排队的 compact_now 未能执行（${reason}），已丢弃。若仍要压缩，请用最新状态重新调用。`,
  compactedNote: (file) => `[compact-wise] 上一条消息之后压缩过上下文。${file ? `上一份交接单：${file}。` : ''}`,
  compactingNote: (file) => `[compact-wise] 发这条消息时正在压缩上下文。成功的话，上面的对话已经换成摘要；没成功的话，对话原样不变。${file ? `上一份交接单：${file}。` : ''}`,
  ownNotes: '你在压缩前写给自己的备忘，原文：',
  stale: '[compact-wise] 排队的 compact_now 已过期（之后又调用了多个工具，交接单不再反映当前状态），已丢弃。若仍要压缩，请用最新状态重新调用 compact_now。',
  steer: (pct) => `[compact-wise] 上下文 ${pct}%。当前这处编辑或这条命令一完成，就调用 compact_now，再开始下一步；压完会自动按 next_step 接着做。时机由你判断：如果这一步要用到摘要会丢的细节（调试循环、和刚量出的数值对照），先把它做完。没答的问题、在跑的后台任务、没发的草稿都不是等待的理由：逐字写进 pending。只有改动做到一半，或任务再有几次调用就结束时，才继续。`,

  queued: (pct, file) => `已排队（上下文 ${pct}%）。交接单：${file}\n现在用一行话收尾本轮，不要再调用任何工具。本轮结束后压缩，并自动按 next_step 续接。`,
  deny: {
    inactive: '这里不能用 compact_now：只有交互式主会话压缩，而且插件要开着。继续工作。',
    busy: '已有一次压缩正在进行，继续工作。',
    missing: (fields) => `交接单缺少必填字段：${fields}。补全后重新调用。`,
    noUsage: '上下文大小暂不可知，下一次响应后再试。',
    below: ({ used, pct, floor, p }) => `上下文 ${used}（${pct}%），低于 ${floor}；压缩后约剩 ${p}，现在压不划算，继续工作。若用户最新消息明确要求压缩，带 user_requested: true 重新调用。`,
    declined: '用户没有确认这么早压缩，继续工作。',
    interrupted: '本轮在排队之前就结束了，没有排队。',
    write: (reason) => `交接单写入失败（${reason}），没有排队。`,
    error: (reason) => `compact_now 出错（${reason}），没有排队。继续工作。`,
  },
  confirm: (pct, p) => `当前上下文 ${pct}%，压缩后约剩 ${p}，现在省不了多少。仍要压缩吗？`,
  yes: '压缩',
  no: '继续工作',
  history: (file) => `压缩前的原文在 transcript 里：用 grep 搜 ${file}，不要整份读。`,
  stopReason: '本轮为已排队的 compact_now 结束，压缩后自动续接。',

  status: {
    measuring: '测量中',
    toQuiet: (left) => `距安静线 ${left}`,
    due: (pct) => `${pct}%，安静后压缩`,
    queued: (node) => `压缩已排队：${node}`,
    compacting: '压缩中',
  },
  toastDone: (before, after) => `已压缩 ${change('压缩前', before, after)}`.trim(),
  toastFailed: (reason) => `压缩未执行：${reason}`,
  toastStopped: '没能自动续接，发一条消息即可继续',
  invalidConfig: (keys) => `设置无效，已用默认值：${keys}`,
  command: {
    description: '查看上下文大小和各条压缩线；加 now 立即压缩',
    off: '本会话没有启用 CompactWise',
    busy: '正忙或已在压缩，空闲后再试',
    noUsage: '上下文大小暂不可知',
    lines: (o) => `${o.used} / ${o.of}（${o.pct}%）\n下限 ${o.floor}，安静线 ${o.quiet}，提醒线 ${o.steer}，压缩后约 ${o.p}，宿主在 ${o.limit} 自动压缩`,
  },
}

const STRINGS = { en, zh }

/** @param {import('./types.d.ts').Lang | undefined} lang */
export const strings = (lang) => STRINGS[lang ?? 'en']
