/**
 * pi-self-compact: the extension decides when to ask, the model decides whether
 * to compact.
 *
 * Quiet line: once the session has been quiet for a few minutes, a private
 * request asks the model whether this is a good point; on COMPACT, Pi compacts
 * and nothing is submitted. Steer line: during a long turn one line asks for
 * compact_now, which compacts after the turn and resumes the work.
 *
 * Pi keeps owning compaction: its threshold and overflow compactions are never
 * blocked, delayed or changed.
 *
 * @module pi-self-compact
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Type } from 'typebox';
import { resolveConfig } from '../lib/config.js';
import { REASK_GAIN, STEER_STEP, estimateP, fmtTokens, linesFor, pickP } from '../lib/gate.js';
import {
  buildContinuation, buildQuietInstructions, capIntent, dominantLang, labels, langLine, mergeLanguage, normalizeHandoff,
  renderHandoff, writeHandoff,
} from '../lib/handoff.js';
import { askModel, sentTranscript } from '../lib/judge.js';
import { addPSample, loadProfile, updateProfile } from '../lib/profile.js';
import { searchRecall, textOf } from '../lib/recall.js';
import { strings } from '../lib/strings.js';

export const name = 'self-compact';

const COMPACT_TOOL = 'compact_now';
const RECALL_TOOL = 'self_compact_recall';
/** A queued request goes stale once more than this many other tool calls follow it. */
export const STALE_AFTER_CALLS = 3;
const RECENT_USER_MESSAGES = 5;
const LOG_ROTATE_BYTES = 2_000_000;
const TIMING = Object.freeze({ settleMs: 50, retryMs: 2_000, maxRetries: 3, quietRetryMs: 30_000 });
// Pi's defaults (settings-defaults.js): getSettings() returns only what the user set.
const PI_RESERVE_TOKENS = 16_384;
const PI_KEEP_RECENT_TOKENS = 20_000;
/** Outcomes a retry cannot change. */
const FINAL = /nothing to compact|already compacted|cancelled|stale after session|no model/i;

/** Agent config directory (matches Pi's PI_CODING_AGENT_DIR / --agent-dir). */
export function agentDir() {
  return process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent');
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * Configuration: `<agentDir>/settings.json#selfCompact` with `<cwd>/.pi/settings.json#selfCompact` on top.
 * @param {string} cwd - project directory.
 * @param {string} [dir] - agent directory.
 * @returns {object} raw configuration object (validated later by resolveConfig).
 */
export function loadConfig(cwd, dir = agentDir()) {
  const globalCfg = readJson(path.join(dir, 'settings.json'))?.selfCompact;
  const projectCfg = cwd ? readJson(path.join(cwd, '.pi', 'settings.json'))?.selfCompact : undefined;
  return { ...(globalCfg ?? {}), ...(projectCfg ?? {}) };
}

const percent = (tokens, window) => Math.round((tokens / window) * 1000) / 10;
const errText = (error) => String(error?.message ?? error).slice(0, 200);
const resultText = (text, extra) => ({ content: [{ type: 'text', text }], details: { text }, ...extra });

/** Text the person typed, oldest first, from the session tree (compacted messages included). */
function userTexts(ctx) {
  return ctx.sessionManager.getBranch()
    .filter((e) => e.type === 'message' && e.message?.role === 'user')
    .map((e) => textOf(e.message.content).trim())
    .filter(Boolean);
}

/**
 * Whether the latest user message explicitly asks for a compaction.
 * @param {string} text - latest real user message.
 * @returns {boolean} true when user_requested may pass the gate.
 */
export function userAskedToCompact(text) {
  const value = String(text ?? '').trim();
  if (!value) return false;
  // Negation or a question must be about the compaction itself: a request like
  // "压缩上下文，不要调用其他工具" still asks to compact.
  const negated = /(?:不要|别|先别|不用|不需要|无需|暂时别)\s*(?:再|先|马上|急着)?\s*(?:压缩|compact)|(?:\bdon'?t|\bdo\s+not|\bnever|\bno\s+need\s+to)\s+(?:\w+\s+){0,2}(?:compact|compress)\b/i.test(value);
  const questioning = /(?:为什么|为何|怎么|是否|要不要|不该)[^。.!?\n]{0,12}(?:压缩|compact)|\b(?:why|when|how|did|does|should|would)\b[^.!?\n]{0,30}\bcompact\b/i.test(value);
  if (negated || questioning) return false;
  return /(^|[\s/])compact\b|\bcompact(\s+now)?\b|压缩|精简.{0,6}上下文|清空.{0,6}上下文/i.test(value);
}

/**
 * Append one JSON line, rotating past ~2 MB; logging is best-effort.
 * @param {string} file - log path.
 * @param {object} entry - record.
 */
function appendLog(file, entry) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size > LOG_ROTATE_BYTES) fs.renameSync(file, file.replace(/\.jsonl$/, '.1.jsonl'));
    } catch {
      // No log yet.
    }
    fs.appendFileSync(file, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`, 'utf8');
  } catch {
    // Logging is best-effort by design.
  }
}

function createRuntime(cwd) {
  const raw = loadConfig(cwd);
  const { config, invalid } = resolveConfig(raw);
  const language = String(raw.language ?? 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en';
  const dataDir = config.dataDir || path.join(agentDir(), 'self-compact');
  const profileFile = path.join(dataDir, 'profile.json');
  return {
    cwd, config, invalid, language, dataDir, profileFile,
    S: strings(language),
    profile: loadProfile(profileFile),
  };
}

const freshState = () => ({
  /** Moves on every sign of activity; a verdict or timer from an older value is void. */
  seq: 0,
  timer: undefined,
  asking: undefined,
  pending: undefined,
  compacting: false,
  /** The last request as sent, plus its answer: the prefix of the private question. */
  sent: undefined,
  last: undefined,
  hidden: [],
  waitedAt: undefined,
  steeredAt: undefined,
  sampleNext: false,
  sessionP: undefined,
  rules: undefined,
  quietNote: false,
  notes: [],
  handoff: undefined,
});

/**
 * Extension entry. Pi calls this with its ExtensionAPI on load and on /reload.
 * @param {object} pi - ExtensionAPI.
 * @param {Partial<typeof TIMING>} [timing] - delays, for tests.
 */
export function apply(pi, timing = {}) {
  // Subagents (pi-subagents) are short-lived and never compact.
  if (process.env.PI_SUBAGENT_CHILD === '1') return;
  const T = { ...TIMING, ...timing };
  let rt = createRuntime(process.cwd());
  let s = freshState();
  let sessionId = '';

  const log = (entry) => appendLog(path.join(rt.dataDir, 'log.jsonl'), { session: sessionId, ...entry });
  const interactive = (ctx) => ctx.mode === 'tui' || ctx.mode === 'rpc';

  /** A failing observer must never break Pi's turn. */
  const on = (event, handler) => pi.on(event, async (e, ctx) => {
    if (!rt.config.enabled && event !== 'session_start') return undefined;
    try {
      return await handler(e, ctx);
    } catch (error) {
      log({ result: 'error', event, reason: errText(error) });
      return undefined;
    }
  });

  // ---- sizes ----

  function compactionSettings(model) {
    const c = pi.getSettings()?.compaction ?? {};
    const own = c.modelOverrides?.[`${model?.provider}/${model?.id}`] ?? {};
    return {
      reserve: own.reserveTokens ?? c.reserveTokens ?? PI_RESERVE_TOKENS,
      keepRecent: own.keepRecentTokens ?? c.keepRecentTokens ?? PI_KEEP_RECENT_TOKENS,
    };
  }

  function headChars(ctx) {
    const active = new Set(pi.getActiveTools());
    const tools = pi.getAllTools().filter((t) => active.has(t.name));
    return ctx.getSystemPrompt().length + JSON.stringify(tools.map((t) => [t.name, t.description, t.parameters])).length;
  }

  /** Current size and lines; undefined while Pi does not know the size (before a response, right after a compaction). */
  function measure(ctx) {
    const usage = ctx.getContextUsage();
    if (!usage || usage.tokens === null || !(usage.contextWindow > 0)) return undefined;
    const { reserve, keepRecent } = compactionSettings(ctx.model);
    const p = pickP(rt.profile, rt.cwd, s.sessionP, estimateP(headChars(ctx), keepRecent));
    // A virtual model has no prices of its own; the last answer names the model that ran.
    const cost = (s.last ? ctx.modelRegistry.find(s.last.provider, s.last.model) : undefined)?.cost ?? ctx.model?.cost;
    const lines = linesFor({ p, limit: usage.contextWindow - reserve, cost, config: rt.config });
    return { tokens: usage.tokens, window: usage.contextWindow, pct: percent(usage.tokens, usage.contextWindow), lines };
  }

  function updateStatus(ctx) {
    if (!rt.config.status) return;
    const t = rt.S.status;
    const count = ctx.sessionManager.getBranch().filter((e) => e.type === 'compaction').length;
    let label;
    if (s.compacting) label = t.compacting;
    else if (s.pending) label = t.pending;
    else {
      const m = measure(ctx);
      if (!m) label = t.measuring;
      else label = m.tokens >= m.lines.quiet ? t.due(m.pct) : t.toQuiet(fmtTokens(m.lines.quiet - m.tokens));
    }
    ctx.ui.setStatus('self-compact', `🗜️ ${count > 0 ? `${count}× · ` : ''}${label}`);
  }

  // ---- one compaction ----

  /** Resolves to a failure reason, or undefined after a success. */
  async function compactOnce(ctx, customInstructions) {
    s.compacting = true;
    updateStatus(ctx);
    try {
      await new Promise((resolve, reject) => { ctx.compact({ customInstructions, onComplete: resolve, onError: reject }); });
      return undefined;
    } catch (error) {
      return errText(error);
    } finally {
      s.compacting = false;
    }
  }

  function learnRules(given, recent) {
    const { source, ...rules } = mergeLanguage(s.rules, given, dominantLang(recent.join(' ')), rt.language);
    s.rules = rules.chat || rules.outputs.length > 0 ? rules : undefined;
    return source;
  }

  // ---- quiet compaction ----

  /** Any activity: stop the timer and the question, and void a verdict still on its way. */
  function cancelQuiet() {
    s.seq += 1;
    clearTimeout(s.timer);
    s.timer = undefined;
    s.asking?.abort();
    s.asking = undefined;
  }

  function later(ms, fn) {
    clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      s.timer = undefined;
      fn().catch((error) => log({ result: 'error', reason: errText(error) }));
    }, ms);
    s.timer.unref?.();
  }

  function armQuiet(ctx) {
    if (!rt.config.quietCompact || !interactive(ctx) || s.pending || s.compacting || !s.last) return;
    const m = measure(ctx);
    if (!m || m.tokens < m.lines.quiet) return;
    if (s.waitedAt !== undefined && m.tokens < s.waitedAt + REASK_GAIN) return;
    later(rt.config.quietAfterMin * 60_000, () => runQuiet(ctx, { trigger: 'quiet' }));
  }

  /** Ask the model in a request the conversation never sees. Undefined: no usable verdict, so nothing is compacted. */
  async function judge(ctx, m) {
    const { last } = s;
    const model = ctx.modelRegistry.find(last.provider, last.model) ?? ctx.model;
    const asking = new AbortController();
    s.asking = asking;
    const r = await askModel({
      registry: ctx.modelRegistry,
      model,
      transcript: [...sentTranscript(last.sent, { prompt: last.prompt, hidden: last.hidden }), ...last.tail],
      question: rt.S.judge,
      reasoning: last.thinkingLevel ?? ctx.thinkingLevel,
      sessionId,
      settings: pi.getSettings(),
      signal: asking.signal,
    });
    const isVoid = asking.signal.aborted;
    if (s.asking === asking) s.asking = undefined;
    const usage = r.message?.usage;
    if (usage?.totalTokens > 0) {
      // Numbers only: the footer and /session count the cost, the text stays out of the session.
      pi.appendUsage({ kind: 'self-compact-judge', provider: r.message.provider, model: r.message.responseModel ?? r.message.model, usage });
    }
    let result = 'judge:failed';
    if (isVoid) result = 'judge:void';
    else if (r.verdict) result = r.verdict.compact ? 'judge:compact' : 'judge:wait';
    log({
      result, tokens: m.tokens, reason: r.verdict?.reason ?? r.error,
      ...(usage ? { input: usage.input, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, output: usage.output, cost: usage.cost?.total } : {}),
    });
    if (isVoid) return undefined;
    // An answer without a verdict would not improve at the same size either.
    if (r.answered && !r.verdict?.compact) s.waitedAt = m.tokens;
    return r.verdict;
  }

  /**
   * Compact with no prompt before or after.
   * @returns {Promise<string | undefined>} failure reason of the compaction itself.
   */
  async function runQuiet(ctx, { trigger, notes, isRetry = false }) {
    const { seq } = s;
    const free = () => seq === s.seq && !s.pending && !s.compacting && ctx.isIdle() && !ctx.hasPendingMessages();
    if (!free()) return undefined;
    const m = measure(ctx);
    let judged = notes;
    if (trigger === 'quiet') {
      if (!m || m.tokens < m.lines.quiet) return undefined;
      if (!isRetry) {
        const verdict = await judge(ctx, m);
        if (!verdict?.compact || !free()) return undefined;
        judged = verdict.notes;
      }
    }
    const texts = userTexts(ctx);
    const recent = texts.slice(-RECENT_USER_MESSAGES);
    learnRules(undefined, recent);
    const instructions = buildQuietInstructions(rt.S.quietPreamble, {
      language: rt.language, rules: s.rules, notes: judged, prev: s.handoff, intent: capIntent(texts[0]), recent: recent.map(capIntent),
    });
    // Set first: a prompt typed meanwhile starts right after the compaction.
    s.quietNote = true;
    const failure = await compactOnce(ctx, instructions);
    log({ result: failure ? 'quiet:failed' : 'quiet', trigger, tokens: m?.tokens, ...(failure ? { reason: failure } : {}) });
    if (failure) {
      s.quietNote = false;
      // Final at this size: another question would end the same way until the context has grown.
      if (trigger === 'quiet' && FINAL.test(failure)) s.waitedAt = m.tokens;
      if (trigger === 'quiet' && !isRetry && seq === s.seq && !FINAL.test(failure)) {
        later(T.quietRetryMs, () => runQuiet(ctx, { trigger, notes: judged, isRetry: true }));
      }
    }
    updateStatus(ctx);
    return failure;
  }

  // ---- compact_now ----

  function dropPending(p, entry) {
    if (s.pending !== p) return;
    s.pending = undefined;
    log({ node: p.handoff.node, ...entry });
  }

  /** Runs the queued compact_now once the agent is idle, then resumes the work. */
  async function runPending(ctx) {
    const p = s.pending;
    // Busy: the next agent_settled comes back here.
    if (!p || s.compacting || !ctx.isIdle()) return;
    // Pi compacted since the request (threshold or /compact): only the work still has to resume.
    let failure;
    if (!p.preempted) {
      p.running = true;
      failure = await compactOnce(ctx, `${rt.S.handoffPreamble}\n\n${p.body}`);
      p.running = false;
    }
    if (failure) {
      if (!FINAL.test(failure) && p.retries < T.maxRetries) {
        p.retries += 1;
        log({ result: 'retry', node: p.handoff.node, reason: failure });
        later(T.retryMs, () => runPending(ctx));
        return;
      }
      dropPending(p, { result: 'failed', reason: failure });
      updateStatus(ctx);
      if (/cancelled/i.test(failure)) return;
      if (p.userSpoke) {
        s.notes.push(rt.S.failed(failure));
        return;
      }
      // compact_now ended the turn, so without this the task stops halfway.
      pi.sendMessage(
        { customType: 'self-compact-resume', content: rt.S.failedResume(failure, p.handoff.next_step), display: false },
        { deliverAs: 'followUp', triggerTurn: true },
      );
      log({ result: 'resumed', node: p.handoff.node });
      return;
    }
    dropPending(p, { result: p.preempted ? 'preempted' : 'done', tokens: p.tokens });
    updateStatus(ctx);
    if (p.userSpoke) return;
    pi.sendMessage(
      {
        customType: 'self-compact-continuation',
        content: buildContinuation(p.handoff, { beforePct: p.beforePct, file: p.file, language: rt.language, recall: rt.config.recall }),
        display: false,
      },
      { deliverAs: 'followUp', triggerTurn: true },
    );
    log({ result: 'continued', node: p.handoff.node });
  }

  async function executeCompact(args, ctx) {
    const { S } = rt;
    const deny = (tag, text, extra) => {
      log({ result: `denied:${tag}`, node: args?.node, ...extra });
      return resultText(text);
    };
    if (!interactive(ctx)) return deny('mode', S.denyMode);
    if (s.pending) return deny('duplicate', S.duplicate(s.pending.handoff.node));
    const { handoff, missing } = normalizeHandoff(args ?? {});
    if (missing.length > 0) return deny('invalid', S.denyMissing(missing.join(', ')));
    const m = measure(ctx);
    if (!m) return deny('no-usage', S.denyNoUsage);
    const texts = userTexts(ctx);
    const recent = texts.slice(-RECENT_USER_MESSAGES);
    if (m.tokens < m.lines.floor) {
      const at = { tokens: m.tokens, floor: m.lines.floor };
      if (args.user_requested !== true) {
        return deny('below-floor', S.denyBelow(fmtTokens(m.tokens), m.pct, fmtTokens(m.lines.floor), fmtTokens(m.lines.p)), at);
      }
      if (!userAskedToCompact(recent.at(-1))) return deny('user-not-requested', S.denyUserNotRequested, at);
    }
    const langSource = learnRules(handoff.language, recent);
    handoff.language = s.rules;
    let file;
    let body;
    try {
      body = renderHandoff(handoff, { sessionId, now: new Date().toISOString(), language: rt.language, intent: capIntent(texts[0]), recent });
      file = writeHandoff(body, handoff.node, path.join(rt.dataDir, 'handoff'));
    } catch (error) {
      return deny('write-failed', S.denyWrite(errText(error)));
    }
    s.handoff = handoff;
    s.pending = { handoff, file, body, tokens: m.tokens, beforePct: m.pct, callsSince: 0, retries: 0, userSpoke: false, preempted: false, running: false };
    log({ result: 'queued', node: handoff.node, tokens: m.tokens, file, langSource });
    updateStatus(ctx);
    // Alone in its batch, the call ends the turn: no extra request just to say so.
    return resultText(S.scheduled(m.pct, file), { terminate: true });
  }

  function registerTools() {
    const { S } = rt;
    const p = S.params;
    const list = (description) => Type.Optional(Type.Array(Type.String(), { description }));
    pi.registerTool({
      name: COMPACT_TOOL,
      label: 'Compact now',
      description: S.description,
      promptSnippet: S.snippet,
      parameters: Type.Object({
        node: Type.String({ description: p.node }),
        next_step: Type.String({ description: p.next_step }),
        objective: Type.Optional(Type.String({ description: p.objective })),
        standing_orders: list(p.standing_orders),
        decisions: list(p.decisions),
        artifacts: list(p.artifacts),
        pending: list(p.pending),
        done: list(p.done),
        drop: list(p.drop),
        lessons: list(p.lessons),
        language: Type.Optional(Type.Object({
          chat: Type.Optional(Type.String()),
          outputs: Type.Optional(Type.Array(Type.String())),
        }, { description: p.language })),
        user_requested: Type.Optional(Type.Boolean({ description: p.user_requested })),
      }),
      execute: (_id, args, _signal, _onUpdate, ctx) => executeCompact(args, ctx),
    });
    if (!rt.config.recall) return;
    const r = S.recallParams;
    pi.registerTool({
      name: RECALL_TOOL,
      label: 'Self-compact recall',
      description: S.recallDescription,
      promptSnippet: S.recallSnippet,
      promptGuidelines: S.recallGuidelines,
      parameters: Type.Object({
        query: Type.Optional(Type.String({ description: r.query })),
        entry_id: Type.Optional(Type.String({ description: r.entry_id })),
        limit: Type.Optional(Type.Number({ description: r.limit })),
        offset: Type.Optional(Type.Number({ description: r.offset })),
      }),
      execute: async (_id, args, _signal, _onUpdate, ctx) => resultText(searchRecall(ctx.sessionManager.getEntries(), args ?? {}, S)),
    });
  }

  // ---- events ----

  on('session_start', (_event, ctx) => {
    cancelQuiet();
    s = { ...freshState(), seq: s.seq };
    sessionId = ctx.sessionManager.getSessionId();
    rt = createRuntime(ctx.sessionManager.getCwd() || process.cwd());
    const active = pi.getActiveTools();
    const own = [COMPACT_TOOL, RECALL_TOOL];
    if (!rt.config.enabled) {
      if (active.some((tool) => own.includes(tool))) pi.setActiveTools(active.filter((tool) => !own.includes(tool)));
      return;
    }
    registerTools();
    // After /reload into a bound session, newly registered tools can be missing from the active set.
    const missing = own.filter((tool) => !active.includes(tool) && (tool !== RECALL_TOOL || rt.config.recall));
    if (missing.length > 0) pi.setActiveTools([...pi.getActiveTools(), ...missing.filter((tool) => !pi.getActiveTools().includes(tool))]);
    if (rt.invalid.length > 0) ctx.ui.notify(`self-compact: ${rt.S.command.invalid(rt.invalid.join(', '))}`, 'warning');
    log({ result: 'armed', mode: ctx.mode, window: ctx.model?.contextWindow, strategy: rt.config.strategy, ...(rt.invalid.length > 0 ? { invalid: rt.invalid } : {}) });
    updateStatus(ctx);
  });

  on('session_shutdown', () => cancelQuiet());

  on('input', () => {
    cancelQuiet();
    if (s.pending) s.pending.userSpoke = true;
  });

  on('user_bash', (_event, ctx) => {
    if (s.pending) return;
    cancelQuiet();
    armQuiet(ctx);
  });

  on('before_agent_start', (event, ctx) => {
    cancelQuiet();
    s.hidden = [...(event.systemPromptOptions?.hiddenTools ?? [])];
    if (event.messageType !== 'user') return undefined;
    const lines = s.notes.splice(0);
    if (s.quietNote) {
      const rules = langLine(s.rules, rt.language);
      const note = rt.S.quietNote(rt.config.recall, ctx.sessionManager.getSessionFile());
      lines.push(rules ? `${note} ${labels(rt.language).reinforce(rules)}` : note);
    }
    s.quietNote = false;
    if (lines.length === 0) return undefined;
    return { message: { customType: 'self-compact-note', content: lines.join('\n'), display: false } };
  });

  on('agent_start', () => cancelQuiet());

  on('context_with_system', (event, ctx) => {
    s.sent = { sent: event.messages.slice(), prompt: ctx.getSystemPrompt(), hidden: s.hidden };
  });

  on('turn_end', (event, ctx) => {
    const { message } = event;
    if (message.role !== 'assistant') return;
    const failed = message.stopReason === 'error' || message.stopReason === 'aborted';
    const { provider, model, thinkingLevel, usage } = message;
    s.last = failed || !s.sent ? undefined : { ...s.sent, tail: [message, ...event.toolResults], provider, model, thinkingLevel };
    const size = (usage?.input ?? 0) + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0);
    if (s.sampleNext && !failed && size > 0) {
      s.sampleNext = false;
      s.sessionP = size;
      rt.profile = updateProfile(rt.profileFile, (profile) => addPSample(profile, rt.cwd, size)) ?? rt.profile;
      log({ result: 'p-sample', pSample: size, p: rt.profile.byProject[rt.cwd]?.p });
    }
    updateStatus(ctx);
  });

  on('tool_result', (event, ctx) => {
    // Nested calls (codemode) return into a script, not to the model.
    if (event.parentToolCallId || event.toolName === COMPACT_TOOL) return undefined;
    const lines = s.notes.splice(0);
    if (s.pending) {
      s.pending.callsSince += 1;
      if (s.pending.callsSince > STALE_AFTER_CALLS) {
        dropPending(s.pending, { result: 'stale' });
        lines.push(rt.S.stale);
      }
    } else if (interactive(ctx)) {
      const m = measure(ctx);
      if (m && m.tokens < m.lines.steer) s.steeredAt = undefined;
      else if (m && (s.steeredAt === undefined || m.tokens >= s.steeredAt + STEER_STEP * m.lines.limit)) {
        s.steeredAt = m.tokens;
        lines.push(rt.S.steer(m.pct));
        log({ result: 'steer', tokens: m.tokens });
      }
    }
    if (lines.length === 0) return undefined;
    // In the result itself, so the line stays put and the cached prefix with it.
    return {
      content: [...event.content, { type: 'text', text: lines.join('\n') }],
      ...(event.structuredContent === undefined ? {} : { structuredContent: event.structuredContent }),
    };
  });

  on('agent_settled', (event, ctx) => {
    updateStatus(ctx);
    if (s.pending) {
      // Esc: the next step is the user's.
      if (event.aborted) dropPending(s.pending, { result: 'aborted' });
      else later(T.settleMs, () => runPending(ctx));
      return;
    }
    if (!event.aborted) armQuiet(ctx);
  });

  // Another model or branch has another cache: the next question waits for its first turn.
  const forgetLast = () => {
    cancelQuiet();
    s.last = undefined;
  };
  on('model_select', (_event, ctx) => {
    forgetLast();
    updateStatus(ctx);
  });
  on('session_tree', forgetLast);

  on('session_before_compact', (event) => {
    if (!s.compacting) cancelQuiet();
    const p = s.pending;
    const prep = event.preparation;
    // strategy=handoff: the handoff is the summary, no summarizer call.
    if (!p?.running || rt.config.strategy !== 'handoff') return undefined;
    log({ result: 'handoff-summary', node: p.handoff.node, tokensBefore: prep.tokensBefore });
    return {
      compaction: {
        summary: p.body,
        firstKeptEntryId: prep.firstKeptEntryId,
        tokensBefore: prep.tokensBefore,
        details: { selfCompact: { strategy: 'handoff', node: p.handoff.node, file: p.file } },
      },
    };
  });

  on('session_compact', (event, ctx) => {
    if (!s.compacting) cancelQuiet();
    if (s.pending && !s.pending.running) s.pending.preempted = true;
    Object.assign(s, { last: undefined, waitedAt: undefined, steeredAt: undefined, sampleNext: true });
    log({ result: 'host-compact', reason: event.reason, tokensBefore: event.compactionEntry?.tokensBefore });
    updateStatus(ctx);
  });

  pi.registerCommand('self-compact', {
    description: rt.S.command.description,
    handler: async (args, ctx) => {
      if (!rt.config.enabled) return;
      const t = rt.S.command;
      const notify = (text, level = 'info') => ctx.ui.notify(`self-compact: ${text}`, level);
      const m = measure(ctx);
      if (!/^now\b/i.test(String(args ?? '').trim())) {
        notify(m
          ? `${fmtTokens(m.tokens)} / ${fmtTokens(m.window)} (${m.pct}%)\n${t.lines(Object.fromEntries(Object.entries(m.lines).map(([key, v]) => [key, fmtTokens(v)])))}`
          : t.noUsage);
        return;
      }
      if (!ctx.isIdle() || s.pending || s.compacting) {
        notify(t.busy, 'warning');
        return;
      }
      cancelQuiet();
      notify(t.started);
      const failure = await runQuiet(ctx, { trigger: 'command' });
      if (failure) notify(t.failed(failure), 'warning');
    },
  });

  // Also at load time, so /reload activates the tools in the session that is already bound.
  if (rt.config.enabled) registerTools();
}

export default apply;
