/**
 * pi-self-compact — agent-initiated compaction for Pi Coding Agent.
 *
 * The model calls `compact_now(handoff)` at a task node. The gate refuses the
 * call below the break-even floor, the handoff is written to disk, and Pi's
 * own compaction engine runs when the agent is idle (ctx.compact with the
 * handoff as custom instructions). A continuation prompt then resumes work
 * from the handoff. Node flags, a turn-end self-check and a block-start hint
 * supply the trigger; the model keeps the judgment.
 *
 * Pi keeps owning compaction; automatic threshold compaction stays armed as
 * the safety net.
 *
 * @module pi-self-compact
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Type } from 'typebox';
import { resolveConfig } from '../lib/config.js';
import { evaluate, k, nudgeLevel, pickP, thresholds } from '../lib/gate.js';
import {
  buildContinuation, capIntent, chatClass, dominantLang, endsWithQuestion, labels, langLine, mergeLanguage,
  normalizeHandoff, parseSkipReason, renderHandoff, writeHandoff,
} from '../lib/handoff.js';
import { addPSample, loadProfile, updateProfile } from '../lib/profile.js';
import { strings } from '../lib/strings.js';
import { ASK_TOOL, MISS_WINDOW, detectNode, noteSkillPath, pathKey, tierSkills, touchedPaths } from '../lib/triggers.js';

export const name = 'self-compact';

/** Window assumed for the tool description, which is rendered before any request. */
const REF_WINDOW = 1_000_000;
/** A queued request goes stale once more than this many other tool calls follow it. */
export const STALE_AFTER_CALLS = 3;
/** A main turn with at least this many tool calls did a block of work. */
export const WORK_TURN_MIN_CALLS = 2;
/** One self-check per trigger per this many points of growth. */
export const CHECK_STEP_PCT = 5;
/** Real user turns that carry the language line after a compaction. */
export const LANG_REINFORCE_TURNS = 3;
/** A first measurement above this is a resumed session, not a baseline. */
const BASELINE_MAX = 150_000;
/** The baseline reading must come from this early in the session. */
const BASELINE_STEPS = 3;
const RECENT_USER_MESSAGES = 5;
const LOG_ROTATE_BYTES = 2_000_000;
const COMPACT_TOOL = 'compact_now';

/** Agent config directory (matches Pi's PI_CODING_AGENT_DIR / --agent-dir). */
export function agentDir() {
  return process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent');
}

/** Whether this process is a pi-subagents child (subagents never compact). */
export function isSubagent() {
  return process.env.PI_SUBAGENT_CHILD === '1';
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

const round = (fraction) => Math.round(fraction * 1000) / 10;
const delay = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n');
}

function contentChars(content) {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  let n = 0;
  for (const b of content) {
    if (!b) continue;
    if (typeof b.text === 'string') n += b.text.length;
    if (typeof b.thinking === 'string') n += b.thinking.length;
    if (b.type === 'toolCall' || b.type === 'tool_use') n += JSON.stringify(b.arguments ?? b.input ?? '').length;
  }
  return n;
}

/** Rough fallback size when getContextUsage() has no answered sample yet (right after compaction). */
function estimateProjectionTokens(ctx) {
  try {
    const projection = ctx.sessionManager.buildSessionProjection();
    const messages = projection?.messages ?? [];
    let chars = 0;
    for (const msg of messages) {
      if (!msg) continue;
      chars += contentChars(msg.content);
      if (typeof msg.summary === 'string') chars += msg.summary.length;
      if (typeof msg.content === 'string') chars += msg.content.length;
    }
    return Math.round(chars / 4) + messages.length * 4;
  } catch {
    return 0;
  }
}

/**
 * Current context measurement.
 * @param {object} ctx - extension context.
 * @returns {{used: number, window: number, pct: number}} measurement.
 * @throws {Error} when the routed model reports no usable window.
 */
export function measureContext(ctx) {
  const usage = typeof ctx.getContextUsage === 'function' ? ctx.getContextUsage() : undefined;
  const window = Number(usage?.contextWindow ?? ctx.model?.contextWindow ?? 0);
  if (!Number.isFinite(window) || window <= 0) {
    throw new Error('the routed model did not report a context window');
  }
  let used = Number(usage?.tokens);
  if (usage?.tokens == null || !Number.isFinite(used) || used <= 0) {
    const est = estimateProjectionTokens(ctx);
    used = est > 0 ? est : 0;
  }
  return { used, window, pct: used / window };
}

function safeMeasure(ctx) {
  try {
    return measureContext(ctx);
  } catch {
    return null;
  }
}

/** Text the person typed, oldest first, read from the session tree. */
function realUserTexts(ctx) {
  let branch = [];
  try {
    branch = ctx.sessionManager.getBranch();
  } catch {
    return [];
  }
  const out = [];
  for (const entry of branch) {
    if (entry?.type !== 'message' || entry.message?.role !== 'user') continue;
    const text = textOf(entry.message.content).trim();
    if (text) out.push(text);
  }
  return out;
}

function lastAssistantText(ctx) {
  let branch = [];
  try {
    branch = ctx.sessionManager.getBranch();
  } catch {
    return '';
  }
  for (let i = branch.length - 1; i >= 0; i -= 1) {
    const entry = branch[i];
    if (entry?.type !== 'message' || entry.message?.role !== 'assistant') continue;
    const text = textOf(entry.message.content);
    if (text.trim() !== '') return text;
  }
  return '';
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

function readRef(ref, dir, maxChars, budget) {
  if (!dir) return undefined;
  try {
    const size = fs.statSync(ref).size;
    if (size > maxChars || size > budget) return undefined;
    const real = fs.realpathSync(ref);
    const root = fs.realpathSync(dir);
    if (!keyOf(real).startsWith(`${keyOf(root)}/`)) return undefined;
    return fs.readFileSync(real, 'utf8');
  } catch {
    return undefined;
  }
}

const keyOf = (p) => {
  const slashed = p.replace(/\\/g, '/');
  return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
};

function fence(text) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  const marks = '`'.repeat(Math.max(3, longest + 1));
  return `${marks}\n${text.trimEnd()}\n${marks}`;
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

function safeStringify(value) {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

function resultText(text) {
  return { content: [{ type: 'text', text: String(text) }], details: { text: String(text) } };
}

/** Compact token label: 999 / 620k / 1.2M. */
export function fmtTokens(n) {
  const v = Math.max(0, Math.round(Number(n) || 0));
  if (v < 1000) return String(v);
  if (v < 1_000_000) return `${Math.round(v / 1000)}k`;
  return `${(v / 1_000_000).toFixed(1)}M`;
}

/**
 * Raw session records for self_compact_recall, oldest first. Includes messages
 * that were already folded into compaction summaries.
 * @param {object[]} entries - ctx.sessionManager.getEntries().
 * @returns {{id: string, ts: string, role: string, text: string}[]} records.
 */
export function collectRecallRecords(entries) {
  const out = [];
  for (const e of entries ?? []) {
    if (!e) continue;
    if (e.type === 'message' && e.message) {
      if (e.message.role === 'system') continue;
      const text = textOf(e.message.content).trim();
      if (!text) continue;
      const role = e.message.role === 'toolResult' ? `toolResult:${e.message.toolName ?? ''}` : e.message.role;
      out.push({ id: e.id, ts: e.timestamp, role, text });
    } else if (e.type === 'compaction' && typeof e.summary === 'string') {
      out.push({ id: e.id, ts: e.timestamp, role: 'compaction-summary', text: e.summary });
    } else if (e.type === 'branch_summary' && typeof e.summary === 'string') {
      out.push({ id: e.id, ts: e.timestamp, role: 'branch-summary', text: e.summary });
    } else if (e.type === 'custom_message' && typeof e.customType === 'string' && !e.customType.startsWith('self-compact')) {
      const text = textOf(e.content).trim();
      if (text) out.push({ id: e.id, ts: e.timestamp, role: `custom:${e.customType}`, text });
    }
  }
  return out;
}

/**
 * Search raw session records for the recall tool.
 * @param {object[]} entries - session entries.
 * @param {{query?: string, entry_id?: string, limit?: number, offset?: number}} args - tool args.
 * @param {object} S - strings table.
 * @returns {string} tool result text.
 */
export function searchRecall(entries, args = {}, S) {
  const records = collectRecallRecords(entries);
  const entryId = typeof args.entry_id === 'string' ? args.entry_id.trim() : '';
  if (entryId) {
    const hit = records.find((r) => r.id === entryId) ?? records.find((r) => String(r.id).startsWith(entryId));
    if (!hit) return S.recallEmpty;
    const body = hit.text.length > 6000 ? `${hit.text.slice(0, 6000)}\n… truncated (${hit.text.length} chars total)` : hit.text;
    return `[${hit.role} · entry ${hit.id} · ${hit.ts}]\n${body}`;
  }
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const limit = Math.min(20, Math.max(1, Number.isInteger(args.limit) ? args.limit : 5));
  const offset = Math.max(0, Number.isInteger(args.offset) ? args.offset : 0);
  let regex = null;
  let needle = '';
  if (query) {
    const m = /^\/(.+)\/([a-z]*)$/.exec(query);
    if (m) {
      try {
        regex = new RegExp(m[1], m[2].replace(/g/g, '').includes('i') ? m[2].replace(/g/g, '') : `${m[2].replace(/g/g, '')}i`);
      } catch {
        regex = null;
      }
    }
    needle = query.toLowerCase();
  }
  const matches = records.filter((r) => {
    if (!query) return true;
    return regex ? regex.test(r.text) : r.text.toLowerCase().includes(needle);
  });
  if (matches.length === 0) return S.recallEmpty;
  const page = matches.slice(offset, offset + limit);
  if (page.length === 0) return `${S.recallEmpty} (${matches.length} matches, offset ${offset})`;
  const lines = [`self_compact_recall: ${matches.length} match(es), showing ${offset + 1}-${offset + page.length}:`];
  for (const r of page) {
    let snippet;
    if (!query) {
      snippet = r.text.replace(/\s+/g, ' ').slice(0, 160);
    } else {
      let pos = 0;
      if (regex) {
        const hit = regex.exec(r.text);
        pos = hit?.index ?? 0;
      } else {
        const idx = r.text.toLowerCase().indexOf(needle);
        pos = idx >= 0 ? idx : 0;
      }
      const from = Math.max(0, pos - 160);
      snippet = `${from > 0 ? '…' : ''}${r.text.slice(from, from + 360).replace(/\s+/g, ' ')}${from + 360 < r.text.length ? '…' : ''}`;
    }
    lines.push(`- [${r.role} · entry ${r.id} · ${r.ts}] ${snippet}`);
  }
  return lines.join('\n');
}

/**
 * Replace large old tool results with a short stub (transient, in the request only).
 * @param {object[]} messages - event.messages.
 * @param {object} config - resolved configuration.
 * @param {{keys?: Set<string>, extend?: boolean}} [options] - keys remembers stubbed results so they stay
 *   stubbed on later requests; extend=false re-applies those only.
 * @returns {{messages: object[], pruned: number, chars: number}} result.
 */
export function pruneToolResults(messages, config, { keys = new Set(), extend = true } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const resultIdx = [];
  for (let i = 0; i < list.length; i += 1) if (list[i]?.role === 'toolResult') resultIdx.push(i);
  if (resultIdx.length <= config.pruneKeepRecent && keys.size === 0) return { messages: list, pruned: 0, chars: 0 };
  const recent = new Set(resultIdx.slice(-config.pruneKeepRecent));
  let pruned = 0;
  let chars = 0;
  let changed = false;
  const next = list.map((msg, i) => {
    if (msg?.role !== 'toolResult' || msg.isError === true) return msg;
    const key = String(msg.toolCallId ?? `#${i}`);
    if (!keys.has(key) && (!extend || recent.has(i))) return msg;
    const text = textOf(msg.content);
    if (text.length < config.pruneMinChars) return msg;
    keys.add(key);
    pruned += 1;
    chars += text.length;
    changed = true;
    const head = text.slice(0, 160).replace(/\s+/g, ' ');
    return {
      ...msg,
      content: [{ type: 'text', text: `[self-compact pruned] ${msg.toolName ?? 'tool'} output omitted (${text.length} chars; original kept in the session — call self_compact_recall if you need it). Head: ${head}…` }],
    };
  });
  return { messages: changed ? next : list, pruned, chars };
}

/**
 * Extension entry. Pi calls this with its ExtensionAPI on load and on /reload.
 * @param {object} pi - ExtensionAPI.
 */
export function apply(pi) {
  /** Per-session runtime (config, profile, strings, paths). */
  const runtimes = new Map();
  /** Sessions with a request waiting for the agent to go idle. */
  const queued = new Map();
  /** Post-compaction "did the model have to re-read the handoff?" watches. */
  const watches = new Map();
  /** Per-session trigger, language and skill state. */
  const sessions = new Map();

  function stateOf(id) {
    let st = sessions.get(id);
    if (!st) {
      st = {
        baseline: undefined,
        sessionP: undefined,
        lastNudged: undefined,
        heavyNoted: false,
        reqs: 0,
        turnOpen: false,
        turnSignal: undefined,
        nodeNudged: false,
        compactCalled: false,
        turnToolCalls: 0,
        lastTool: undefined,
        lines: [],
        checkedAt: new Map(),
        idleSinceCheck: false,
        awaitingCheck: false,
        checkTurn: false,
        checkTimer: undefined,
        lang: undefined,
        langTurns: 0,
        driftExpect: undefined,
        driftChecks: 0,
        driftLogged: false,
        windowSeen: undefined,
        catalog: new Map(),
        skills: new Map(),
        post: undefined,
        lastCompactionFromTokens: undefined,
        lastPruneCount: 0,
        prunedKeys: new Set(),
        hardBlocked: false,
        lastStatus: undefined,
        runFirstCall: false,
        runIsHuman: false,
      };
      sessions.set(id, st);
    }
    return st;
  }

  function createRuntime(ctx) {
    const cwd = ctx.sessionManager.getCwd() || process.cwd();
    const rawConfig = loadConfig(cwd);
    const config = resolveConfig(rawConfig);
    const language = String(rawConfig?.language ?? 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en';
    const S = strings(language);
    const dataDir = config.dataDir || path.join(agentDir(), 'self-compact');
    const rt = {
      sessionId: ctx.sessionManager.getSessionId(),
      cwd,
      config,
      language,
      S,
      dataDir,
      logFile: path.join(dataDir, 'log.jsonl'),
      profileFile: path.join(dataDir, 'profile.json'),
      handoffDir: path.join(dataDir, 'handoff'),
      profile: null,
      renderedWindow: 0,
    };
    rt.profile = loadProfile(rt.profileFile);
    rt.log = (entry) => appendLog(rt.logFile, entry);
    return rt;
  }

  function runtimeFor(ctx) {
    try {
      const id = ctx.sessionManager.getSessionId();
      let rt = runtimes.get(id);
      if (!rt) {
        rt = createRuntime(ctx);
        runtimes.set(id, rt);
      }
      return rt;
    } catch {
      return undefined;
    }
  }

  const projectOf = (ctx) => ctx.sessionManager.getCwd() || process.cwd();

  function tiersFor(ctx, rt, st, window) {
    return thresholds(pickP(rt.profile, projectOf(ctx), st.sessionP, st.baseline), window, rt.config);
  }

  /** Gate for the autonomous triggers: open, interactive host, main session, nothing queued. */
  function triggerGate(ctx, rt, st, id, { selfCheck = false } = {}) {
    void selfCheck;
    const config = rt.config;
    if (!config.autoNodes || !config.enabled || isSubagent()) return undefined;
    // Print/json one-shot runs get the tool but no autonomous triggers.
    if (ctx.mode !== 'tui' && ctx.mode !== 'rpc') return undefined;
    if (queued.has(id)) return undefined;
    let m;
    try {
      m = measureContext(ctx);
    } catch {
      return undefined;
    }
    const t = tiersFor(ctx, rt, st, m.window);
    if (m.used < t.floor) return undefined;
    return { m, t, pct: round(m.pct) };
  }

  // ---- queue lifecycle ----

  function finish(id, rt, request, entry) {
    if (queued.get(id) === request) queued.delete(id);
    if (request.timer) {
      clearTimeout(request.timer);
      request.timer = undefined;
    }
    rt?.log?.({ session: id, node: request.handoff?.node, ...entry });
  }

  function finalizeWatch(id, watch, rt) {
    if (!watch || watches.get(id) !== watch) return;
    watches.delete(id);
    if (watch.calls === 0) return;
    rt?.log?.({ session: id, node: watch.node, result: 'reread-rate', calls: watch.calls, rereads: watch.rereads });
  }

  function armWatch(id, request) {
    const rt = runtimes.get(id);
    finalizeWatch(id, watches.get(id), rt);
    watches.set(id, {
      node: request.handoff.node,
      file: request.file,
      marker: path.basename(request.file),
      until: Date.now() + (rt?.config.rereadWindowMs ?? 1_800_000),
      calls: 0,
      rereads: 0,
      firstHit: false,
    });
  }

  function observeReread(id, rt, toolName, args) {
    const watch = watches.get(id);
    if (!watch) return;
    if (Date.now() > watch.until) {
      finalizeWatch(id, watch, rt);
      return;
    }
    watch.calls += 1;
    const text = safeStringify(args);
    if (text.includes(watch.marker) || text.includes(watch.file) || text.includes(watch.file.replace(/\\/g, '\\\\'))) {
      watch.rereads += 1;
      if (!watch.firstHit) {
        watch.firstHit = true;
        rt.log({ session: id, node: watch.node, result: 'reread', tool: toolName });
      }
    }
  }

  /** Fold the measured post-compact size into the session and the profile. */
  function learnSample(ctx, rt, st, id, used) {
    if (!(used > 0)) return;
    st.sessionP = used;
    const project = projectOf(ctx);
    const saved = updateProfile(rt.profileFile, (p) => addPSample(p, project, used));
    if (saved) rt.profile = saved;
    rt.log({ session: id, result: 'p-sample', pSample: used, p: rt.profile?.byProject?.[project]?.p ?? used });
  }

  /** Count this compaction for every loaded skill and snapshot refs for miss learning. */
  function noteSkillCompaction(rt, st, inlined) {
    if (st.skills.size === 0) return;
    const saved = updateProfile(rt.profileFile, (p) => {
      for (const use of st.skills.values()) {
        const prior = p.skills[use.name] ?? { compactions: 0, refMisses: 0 };
        p.skills[use.name] = { compactions: prior.compactions + 1, refMisses: prior.refMisses };
      }
    });
    if (saved) rt.profile = saved;
    const refs = new Map();
    for (const use of st.skills.values()) refs.set(use.name, new Set(use.refs.map((r) => keyOf(r))));
    st.post = { at: st.reqs, refs, inlined: new Set([...inlined].map((r) => keyOf(r))) };
  }

  /** Skill working set for the continuation: hot skills with inlined or listed refs, done skills. */
  function renderSkills(rt, st, handoff) {
    const { hot, done } = tierSkills(st.skills.values(), {
      keep: handoff.keep_skills,
      drop: handoff.drop_skills,
      now: st.reqs,
      priors: rt.profile.skills,
      hotWindow: rt.config.hotWindow,
    });
    if (hot.length === 0 && done.length === 0) return { text: undefined, inlined: [], log: undefined };
    const t = labels(rt.language);
    const lines = [t.skillSet];
    const inlined = [];
    let budget = rt.config.skillBudgetK * 4000;
    let inlinedChars = 0;
    let listed = 0;
    for (const use of hot) {
      lines.push(t.skillHot(use.name, use.dir ? `${use.dir.replace(/\\/g, '/')}/SKILL.md` : undefined));
      for (const ref of use.refs) {
        const body = readRef(ref, use.dir, rt.config.refInlineK * 4000, budget);
        if (body === undefined) {
          lines.push(t.skillRef(ref));
          listed += 1;
          continue;
        }
        budget -= body.length;
        inlinedChars += body.length;
        inlined.push(ref);
        lines.push(`  - ${ref}:`, fence(body));
      }
    }
    for (const use of done) lines.push(t.skillDone(use.name));
    return {
      text: lines.join('\n'),
      inlined,
      log: { hot: hot.map((u) => u.name), done: done.map((u) => u.name), inlinedK: Math.round(inlinedChars / 4000), listed },
    };
  }

  function countCompactions(ctx) {
    try {
      return (ctx.sessionManager.getBranch() || []).filter((e) => e?.type === 'compaction').length;
    } catch {
      return 0;
    }
  }

  /** Footer status: compaction count + distance to the floor / pending / just-compacted. */
  function updateStatus(ctx, rt, st) {
    if (!rt?.config?.status) return;
    try {
      if (typeof ctx.ui?.setStatus !== 'function') return;
      const S = rt.S;
      const state = st ?? stateOf(rt.sessionId);
      const usage = typeof ctx.getContextUsage === 'function' ? ctx.getContextUsage() : undefined;
      const window = Number(usage?.contextWindow ?? ctx.model?.contextWindow ?? 0);
      const count = countCompactions(ctx);
      const prefix = count > 0 ? `${count}× · ` : '';
      let label;
      if (!rt.config.enabled) label = S.status.off;
      else if (!(window > 0)) label = S.status.measuring;
      else {
        const t = tiersFor(ctx, rt, state, window);
        const rawTokens = usage?.tokens;
        const pending = queued.get(rt.sessionId);
        if (pending && !pending.fulfilled) label = S.status.pending(round(pending.pct));
        else if (rawTokens == null && state.lastCompactionFromTokens != null) label = S.status.compactedFrom(fmtTokens(state.lastCompactionFromTokens));
        else if (rawTokens == null) label = S.status.measuring;
        else if (rawTokens >= t.floor) label = S.status.due(round(rawTokens / window));
        else label = S.status.toCompact(fmtTokens(t.floor - rawTokens));
        if (rawTokens != null) state.lastCompactionFromTokens = undefined;
      }
      const text = `🗜️ ${prefix}${label}`;
      if (state.lastStatus === text) return;
      state.lastStatus = text;
      ctx.ui.setStatus('self-compact', text);
    } catch {
      // Status is cosmetic.
    }
  }

  function buildRecallTool(rt) {
    const S = rt.S;
    const p = S.recallParams;
    return {
      name: 'self_compact_recall',
      label: 'Self-compact recall',
      description: S.recallDescription,
      promptSnippet: S.recallSnippet,
      promptGuidelines: S.recallGuidelines,
      parameters: Type.Object({
        query: Type.Optional(Type.String({ description: p.query })),
        entry_id: Type.Optional(Type.String({ description: p.entry_id })),
        limit: Type.Optional(Type.Number({ description: p.limit })),
        offset: Type.Optional(Type.Number({ description: p.offset })),
      }),
      async execute(_toolCallId, args, _signal, _onUpdate, tctx) {
        const activeRt = runtimeFor(tctx) ?? rt;
        try {
          const entries = tctx.sessionManager.getEntries();
          return resultText(searchRecall(entries, args ?? {}, activeRt.S));
        } catch (error) {
          return resultText(`self_compact_recall failed: ${error.message}`);
        }
      },
    };
  }

  function submitContinuation(rt, request, beforePct, afterPct, skills) {
    const text = buildContinuation(request.handoff, {
      beforePct,
      afterPct,
      file: request.file,
      dropped: request.dropped ?? 0,
      language: rt.language,
      skills,
    });
    try {
      pi.sendMessage(
        { customType: 'self-compact-continuation', content: text, display: false },
        { deliverAs: 'followUp', triggerTurn: true },
      );
      rt.log({ session: request.sessionId, node: request.handoff.node, result: 'continued' });
      armWatch(request.sessionId, request);
    } catch (error) {
      // The compaction itself succeeded; a failed continuation is not a failed compaction.
      rt.log({ session: request.sessionId, node: request.handoff.node, result: 'continued:failed', reason: String(error?.message ?? error).slice(0, 200) });
    }
  }

  const COMPACTION_INSTRUCTIONS_HEAD = 'This compaction was requested by the model at a task node with the handoff below. Keep every standing order, decision, artifact path, pending item and next step in the summary (verbatim where possible); afterwards work resumes from the handoff.';

  async function runCompaction(ctx, rt, request) {
    const id = request.sessionId;
    const st = stateOf(id);
    const started = Date.now();
    let attempt = 0;
    for (;;) {
      if (queued.get(id) !== request) return;
      attempt += 1;
      try {
        // Another compaction (auto or /compact) may have run between the request
        // and this idle boundary; a context that already shrank that far is stale.
        const pre = safeMeasure(ctx);
        if (pre && request.tokens - pre.used >= 25_000) {
          finish(id, rt, request, {
            result: 'preempted',
            beforePct: round(request.pct),
            afterPct: round(pre.pct),
            dropped: request.tokens - pre.used,
          });
          return;
        }
        const result = await new Promise((resolve, reject) => {
          ctx.compact({
            customInstructions: request.instructions,
            onComplete: resolve,
            onError: reject,
          });
        });
        if (!result || typeof result.summary !== 'string') {
          finish(id, rt, request, { result: 'skipped:no-range', reason: 'No compactable history yet.', durationMs: Date.now() - started });
          return;
        }
        const window = request.window || pre?.window || 0;
        let afterUsed = Number(result.estimatedTokensAfter);
        if (!Number.isFinite(afterUsed) || afterUsed <= 0) {
          const after = safeMeasure(ctx);
          afterUsed = after ? after.used : 0;
        }
        const afterPct = window > 0 ? round(afterUsed / window) : 0;
        const beforeTokens = Number(result.tokensBefore) || request.tokens;
        const dropped = Math.max(0, Math.round(beforeTokens - afterUsed));
        request.dropped = dropped;
        const skills = renderSkills(rt, st, request.handoff);
        finish(id, rt, request, {
          result: 'done',
          beforePct: round(request.pct),
          afterPct,
          dropped,
          durationMs: Date.now() - started,
          langSource: request.langSource,
          ...(skills.log ? { skills: skills.log } : {}),
        });
        if (afterUsed > 0) learnSample(ctx, rt, st, id, afterUsed);
        noteSkillCompaction(rt, st, skills.inlined);
        st.lastNudged = undefined;
        st.checkedAt.clear();
        st.lastCompactionFromTokens = beforeTokens;
        st.lastPruneCount = 0;
        st.prunedKeys = new Set();
        st.hardBlocked = false;
        if (request.handoff.language) {
          st.langTurns = LANG_REINFORCE_TURNS;
          st.driftExpect = chatClass(request.handoff.language.chat);
          st.driftChecks = 0;
          st.driftLogged = false;
        }
        if (rt.config.continuation && !request.userSpoke) {
          submitContinuation(rt, request, round(request.pct), afterPct, skills.text);
        }
        updateStatus(ctx, rt, st);
        return;
      } catch (error) {
        const message = String(error?.message ?? error);
        if (/nothing to compact|already compacted/i.test(message)) {
          finish(id, rt, request, { result: 'skipped:no-range', reason: message.slice(0, 200), durationMs: Date.now() - started });
          return;
        }
        if (/compaction cancelled/i.test(message)) {
          finish(id, rt, request, { result: 'aborted:cancelled', reason: message.slice(0, 200), durationMs: Date.now() - started });
          return;
        }
        if (/stale after session|inactive context|disposed/i.test(message)) {
          finish(id, rt, request, { result: 'abandoned:context-disposed', reason: message.slice(0, 200) });
          return;
        }
        const code = error?.code ?? error?.name ?? 'error';
        if (attempt > rt.config.maxRetries) {
          finish(id, rt, request, { result: `failed:${code}`, reason: message.slice(0, 400), durationMs: Date.now() - started });
          return;
        }
        rt.log({ session: id, node: request.handoff.node, result: `retry:${code}`, reason: message.slice(0, 200) });
        await delay(rt.config.retryDelayMs);
      }
    }
  }

  function armAfterIdle(ctx, rt, request) {
    if (request.fulfilled) return;
    const id = request.sessionId;
    const waitMs = Number(rt.config.maxIdleWaitMs) > 0
      ? Number(rt.config.maxIdleWaitMs)
      : Math.max(1, Number(rt.config.maxIdlePolls)) * Math.max(1, Number(rt.config.idlePollMs));
    const startedAt = Date.now();
    const tickMs = Math.max(10, Number(rt.config.idlePollMs) || 0);
    let polls = 0;
    let announced = false;
    const isIdle = () => {
      try {
        return ctx.isIdle() === true;
      } catch {
        return false;
      }
    };
    const attempt = () => {
      if (request.fulfilled || queued.get(id) !== request) return;
      if (!isIdle()) {
        if (Date.now() - startedAt >= waitMs) {
          finish(id, rt, request, { result: 'abandoned:agent-busy', waitedMs: Date.now() - startedAt });
          return;
        }
        polls += 1;
        if (!announced && Number(rt.config.maxIdlePolls) > 0 && polls > Number(rt.config.maxIdlePolls)) {
          announced = true;
          rt.log({ session: id, node: request.handoff.node, result: 'waiting:agent-busy' });
        }
        request.timer = setTimeout(attempt, tickMs);
        request.timer.unref?.();
        return;
      }
      request.fulfilled = true;
      void runCompaction(ctx, rt, request);
    };
    request.trigger = () => {
      if (request.fulfilled) return;
      if (request.timer) {
        clearTimeout(request.timer);
        request.timer = undefined;
      }
      attempt();
    };
    request.timer = setTimeout(attempt, rt.config.debounceMs);
    request.timer.unref?.();
  }

  // ---- the tool ----

  function buildTool(rt, window) {
    const S = rt.S;
    const p = S.params;
    const description = S.description(thresholds(pickP(rt.profile, projectOfFor(rt), undefined, undefined), window, rt.config));
    return {
      name: COMPACT_TOOL,
      label: 'Compact now',
      description,
      promptSnippet: 'Compact your own context at a task node with a structured handoff; work resumes automatically',
      promptGuidelines: [
        'Use compact_now at a clean task node when the context is past the break-even line; supply next_step and standing_orders, then end the turn with one short line and no more tools.',
      ],
      parameters: Type.Object({
        node: Type.String({ description: p.node }),
        next_step: Type.String({ description: p.next_step }),
        objective: Type.Optional(Type.String({ description: p.objective })),
        standing_orders: Type.Optional(Type.Array(Type.String(), { description: p.standing_orders })),
        decisions: Type.Optional(Type.Array(Type.String(), { description: p.decisions })),
        artifacts: Type.Optional(Type.Array(Type.String(), { description: p.artifacts })),
        pending: Type.Optional(Type.Array(Type.String(), { description: p.pending })),
        done: Type.Optional(Type.Array(Type.String(), { description: p.done })),
        drop: Type.Optional(Type.Array(Type.String(), { description: p.drop })),
        lessons: Type.Optional(Type.Array(Type.String(), { description: p.lessons })),
        language: Type.Optional(Type.Object({
          chat: Type.Optional(Type.String()),
          outputs: Type.Optional(Type.Array(Type.String())),
        }, { description: p.language })),
        keep_skills: Type.Optional(Type.Array(Type.String(), { description: p.keep_skills })),
        drop_skills: Type.Optional(Type.Array(Type.String(), { description: p.drop_skills })),
        cold_next: Type.Optional(Type.Boolean({ description: p.cold_next })),
        user_requested: Type.Optional(Type.Boolean({ description: p.user_requested })),
      }),
      async execute(_toolCallId, args, _signal, _onUpdate, tctx) {
        const activeRt = runtimeFor(tctx) ?? rt;
        if (isSubagent()) return resultText(activeRt.S.denySub);
        if (!tctx?.sessionManager) return resultText(`${COMPACT_TOOL}: no live session on this call; compaction ignored.`);
        const id = tctx.sessionManager.getSessionId();
        const st = stateOf(id);
        st.compactCalled = true;

        const existing = queued.get(id);
        if (existing) return resultText(activeRt.S.duplicate(existing.handoff.node));
        finalizeWatch(id, watches.get(id), activeRt);

        const { handoff, missing } = normalizeHandoff(args ?? {});
        if (missing.length > 0) return resultText(activeRt.S.denyMissing(missing.join(', ')));

        let m;
        try {
          m = measureContext(tctx);
        } catch (error) {
          return resultText(`${COMPACT_TOOL} denied: ${error.message}.`);
        }
        const t = tiersFor(tctx, activeRt, st, m.window);
        if (m.window > 0 && m.window !== activeRt.renderedWindow) st.windowSeen = m.window;
        const cold = args?.cold_next === true;
        const userTexts = realUserTexts(tctx);
        const recent = userTexts.slice(-RECENT_USER_MESSAGES);
        let decision = evaluate(m, t, activeRt.config.enabled, activeRt.language, { cold });
        let userGate = false;
        // The hard block told the model to compact, so the floor must not refuse it.
        if (!decision.ok && st.hardBlocked && decision.reason !== 'disabled') {
          decision = { ok: true };
          activeRt.log({ session: id, node: handoff.node, pct: round(m.pct), result: 'gate:hard-block' });
        }
        if (!decision.ok && !cold && decision.reason === 'below-floor' && args?.user_requested === true) {
          if (activeRt.config.userRequested && userAskedToCompact(recent.at(-1) ?? '')) {
            userGate = true;
            decision = { ok: true };
            activeRt.log({ session: id, node: handoff.node, pct: round(m.pct), result: 'gate:user' });
          } else {
            activeRt.log({ session: id, node: handoff.node, pct: round(m.pct), result: 'denied:user-not-requested', userRequested: true });
            return resultText(activeRt.S.denyUserNotRequested);
          }
        }
        if (!decision.ok) {
          activeRt.log({
            session: id,
            node: handoff.node,
            pct: round(m.pct),
            result: `denied:${decision.reason}`,
            ...(cold ? { cold: true } : {}),
            ...(args?.user_requested === true ? { userRequested: true } : {}),
          });
          return resultText(decision.detail);
        }

        const merged = mergeLanguage(st.lang, handoff.language, dominantLang(recent.join(' ')), activeRt.language);
        const { source: langSource, ...rules } = merged;
        handoff.language = rules.chat || rules.outputs.length > 0 ? rules : undefined;
        st.lang = handoff.language;

        let file;
        let body;
        try {
          body = renderHandoff(handoff, {
            sessionId: id,
            now: new Date().toISOString(),
            language: activeRt.language,
            intent: capIntent(userTexts[0]),
            recent,
            skills: [...st.skills.keys()],
          });
          file = writeHandoff(body, handoff.node, activeRt.handoffDir);
        } catch (error) {
          return resultText(activeRt.S.denyWrite(error.message));
        }

        const request = {
          sessionId: id,
          handoff,
          file,
          body,
          strategy: activeRt.config.strategy,
          instructions: `${COMPACTION_INSTRUCTIONS_HEAD}\n\n${body}`,
          queuedAt: Date.now(),
          pct: m.pct,
          tokens: m.used,
          window: m.window,
          callsSince: 0,
          langSource,
          userSpoke: false,
          fulfilled: false,
          ...(cold ? { cold: true } : {}),
          ...(userGate ? { userRequested: true } : {}),
        };
        queued.set(id, request);
        activeRt.log({
          session: id,
          node: handoff.node,
          pct: round(m.pct),
          result: 'queued',
          file,
          langSource,
          ...(cold ? { cold: true } : {}),
          ...(userGate ? { userRequested: true } : {}),
        });
        armAfterIdle(tctx, activeRt, request);
        return resultText(activeRt.S.scheduled(round(m.pct), Math.round(m.used), file));
      },
    };
  }

  // The template-rendered description uses the project P; capture the last cwd per runtime.
  const projectOfFor = (rt) => rt.cwd;

  function refreshTool(rt, window) {
    if (!(window > 0) || window === rt.renderedWindow) return;
    try {
      rt.renderedWindow = window;
      pi.registerTool(buildTool(rt, window));
      rt.log({ session: rt.sessionId, result: 'tool-describe', window });
    } catch {
      // A description refresh must never break a step.
    }
  }

  // Manual command: `/self-compact` shows status, `/self-compact now [node]` queues a
  // compaction without depending on the model picking the tool.
  pi.registerCommand('self-compact', {
    description: 'Show self-compact status, or queue a compaction now: /self-compact now [node]',
    handler: async (args, ctx) => {
      const notify = (text, level) => {
        try {
          if (typeof ctx.ui?.notify === 'function') ctx.ui.notify(text, level ?? 'info');
        } catch {
          // Notify is cosmetic.
        }
      };
      try {
        const rt = runtimeFor(ctx);
        if (!rt) return;
        const id = ctx.sessionManager.getSessionId();
        const st = stateOf(id);
        const words = String(args ?? '').trim();
        if (!/^now\b/i.test(words)) {
          let m = null;
          try {
            m = measureContext(ctx);
          } catch {
            m = null;
          }
          const t = m ? tiersFor(ctx, rt, st, m.window) : null;
          const pending = queued.get(id);
          notify([
            `self-compact: ${m ? `${round(m.pct)}% (${fmtTokens(m.used)} / ${fmtTokens(m.window)})` : 'measure unavailable'}`,
            t ? `floor ${fmtTokens(t.floor)} · node ${fmtTokens(t.node)} · urgent ${fmtTokens(t.urgent)} · P ${fmtTokens(t.p)}` : '',
            pending ? `pending: node "${pending.handoff.node}" (${pending.fulfilled ? 'compacting' : 'queued'})` : 'no pending compaction',
            'usage: /self-compact now [node]',
          ].filter(Boolean).join('\n'));
          return;
        }
        const rest = words.replace(/^now\b/i, '').trim();
        const res = queueFromArgs(ctx, rt, st, id, {
          node: rest || 'manual compact',
          next_step: 'Continue the unfinished work from the conversation and the handoff file.',
        });
        if (!res.ok) {
          notify(`self-compact: ${res.reason === 'pending' ? 'a compaction is already pending' : res.reason}`, 'warning');
          return;
        }
        notify(`self-compact: queued (${round(res.request.pct)}%). It runs when the agent is idle, then continues automatically.`);
      } catch (error) {
        notify(`self-compact: ${error?.message ?? error}`, 'error');
      }
    },
  });

  /** Queue a compaction from explicit handoff args (manual command or trigger file). */
  function queueFromArgs(ctx, rt, st, id, rawArgs) {
    if (queued.get(id)) return { ok: false, reason: 'pending' };
    let m;
    try {
      m = measureContext(ctx);
    } catch (error) {
      return { ok: false, reason: error.message };
    }
    const { handoff, missing } = normalizeHandoff(rawArgs);
    if (missing.length > 0) return { ok: false, reason: `missing ${missing.join(', ')}` };
    const userTexts = realUserTexts(ctx);
    const recent = userTexts.slice(-RECENT_USER_MESSAGES);
    st.compactCalled = true;
    const merged = mergeLanguage(st.lang, handoff.language, dominantLang(recent.join(' ')), rt.language);
    const { source: langSource, ...rules } = merged;
    handoff.language = rules.chat || rules.outputs.length > 0 ? rules : undefined;
    st.lang = handoff.language;
    let file;
    let body;
    try {
      body = renderHandoff(handoff, {
        sessionId: id,
        now: new Date().toISOString(),
        language: rt.language,
        intent: capIntent(userTexts[0]),
        recent,
        skills: [...st.skills.keys()],
      });
      file = writeHandoff(body, handoff.node, rt.handoffDir);
    } catch (error) {
      return { ok: false, reason: `handoff write failed: ${error.message}` };
    }
    const request = {
      sessionId: id,
      handoff,
      file,
      body,
      strategy: rt.config.strategy,
      instructions: `${COMPACTION_INSTRUCTIONS_HEAD}\n\n${body}`,
      queuedAt: Date.now(),
      pct: m.pct,
      tokens: m.used,
      window: m.window,
      callsSince: 0,
      langSource,
      userSpoke: false,
      fulfilled: false,
      userRequested: true,
    };
    queued.set(id, request);
    rt.log({ session: id, node: handoff.node, pct: round(m.pct), result: 'queued', file, langSource, manual: true });
    armAfterIdle(ctx, rt, request);
    return { ok: true, request };
  }

  /** `<dataDir>/trigger.json`: a model with only file tools can start a compaction by writing it. */
  function checkTriggerFile(ctx, rt, st, id) {
    try {
      if (isSubagent() || !rt.config.enabled) return;
      const trig = path.join(rt.dataDir, 'trigger.json');
      if (!fs.existsSync(trig)) return;
      let raw = {};
      try {
        raw = JSON.parse(fs.readFileSync(trig, 'utf8'));
      } catch {
        raw = {};
      }
      try {
        fs.rmSync(trig, { force: true });
      } catch {
        // Best effort.
      }
      const args = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
      if (!args.node) args.node = '对话触发';
      if (!args.next_step) args.next_step = 'Continue the unfinished work from the conversation and the handoff file.';
      const res = queueFromArgs(ctx, rt, st, id, args);
      rt.log({ session: id, result: res.ok ? 'trigger' : 'trigger-failed', ...(res.ok ? { node: res.request.handoff.node } : { reason: res.reason }) });
    } catch {
      // Trigger polling is best effort.
    }
  }

  // Make sure the extension tools are in the active set declared to the model.
  function ensureToolsActive(rt) {
    try {
      if (typeof pi.getActiveTools !== 'function' || typeof pi.setActiveTools !== 'function') return [];
      const wanted = [COMPACT_TOOL, ...(rt.config.recall ? ['self_compact_recall'] : [])];
      const active = pi.getActiveTools() ?? [];
      const missing = wanted.filter((name) => !active.includes(name));
      if (missing.length > 0) pi.setActiveTools([...active, ...missing]);
      return pi.getActiveTools() ?? [...active, ...missing];
    } catch {
      return [];
    }
  }

  // ---- events ----

  pi.on('session_start', async (_event, ctx) => {
    try {
      const id = ctx.sessionManager.getSessionId();
      const rt = createRuntime(ctx);
      runtimes.set(id, rt);
      const window = Number(ctx.model?.contextWindow) > 0 ? Number(ctx.model.contextWindow) : REF_WINDOW;
      rt.renderedWindow = 0;
      pi.registerTool(buildTool(rt, window));
      rt.renderedWindow = window;
      if (rt.config.recall) pi.registerTool(buildRecallTool(rt));
      // A /reload into an already-bound session can leave newly registered
      // extension tools out of the active set; add them explicitly.
      const activeTools = ensureToolsActive(rt);
      rt.log({
        session: id,
        result: 'armed',
        enabled: rt.config.enabled,
        autoNodes: rt.config.autoNodes,
        strategy: rt.config.strategy,
        P: pickP(rt.profile, rt.cwd),
        window,
        mode: ctx.mode,
        activeTools,
      });
      updateStatus(ctx, rt, stateOf(id));
    } catch {
      // Never let startup logging break the session.
    }
  });

  pi.on('model_select', (event, ctx) => {
    try {
      const rt = runtimeFor(ctx);
      if (!rt) return;
      updateStatus(ctx, rt);
      const w = Number(event.model?.contextWindow);
      if (!(w > 0) || w === rt.renderedWindow) return;
      if (ctx.isIdle()) {
        refreshTool(rt, w);
        if (rt.config.recall) pi.registerTool(buildRecallTool(rt));
      } else {
        stateOf(ctx.sessionManager.getSessionId()).windowSeen = w;
      }
    } catch {
      // Ignore.
    }
  });

  pi.on('session_before_compact', async (event, ctx) => {
    try {
      const rt = runtimeFor(ctx);
      if (!rt) return undefined;
      const id = rt.sessionId;
      const request = queued.get(id);
      // Only our own handoff strategy: answer with the handoff document as the summary.
      if (!request || !request.fulfilled || request.strategy !== 'handoff') return undefined;
      if (event.reason !== 'manual' || event.willRetry) return undefined;
      const prep = event.preparation;
      if (!prep?.firstKeptEntryId) return undefined;
      request.handoffUsedAsSummary = true;
      rt.log({ session: id, node: request.handoff.node, result: 'handoff-summary', tokensBefore: prep.tokensBefore });
      return {
        compaction: {
          summary: `${request.body}\n\n_(self-compact handoff-only summary: written from the model's handoff; no summarizer call was made.)_`,
          firstKeptEntryId: prep.firstKeptEntryId,
          tokensBefore: prep.tokensBefore,
          details: { selfCompact: { strategy: 'handoff', node: request.handoff.node, file: request.file } },
        },
      };
    } catch {
      return undefined;
    }
  });

  pi.on('session_compact', (event, ctx) => {
    try {
      const rt = runtimeFor(ctx);
      if (!rt) return;
      rt.log({
        session: rt.sessionId,
        result: 'host-compact',
        reason: event.reason,
        fromExtension: event.fromExtension === true,
        tokensBefore: event.compactionEntry?.tokensBefore,
      });
      const st = stateOf(rt.sessionId);
      st.prunedKeys = new Set();
      st.hardBlocked = false;
    } catch {
      // Ignore.
    }
  });

  pi.on('session_compact_failed', (event, ctx) => {
    try {
      const rt = runtimeFor(ctx);
      if (!rt) return;
      rt.log({ session: rt.sessionId, result: 'host-compact-failed', reason: event.reason, aborted: event.aborted === true, errorMessage: event.errorMessage });
    } catch {
      // Ignore.
    }
  });

  pi.on('before_agent_start', async (event, ctx) => {
    try {
      if (isSubagent()) return;
      const rt = runtimeFor(ctx);
      if (!rt) return;
      const id = ctx.sessionManager.getSessionId();
      const st = stateOf(id);
      // Re-assert the active tool set before the run's request is built.
      const active = ensureToolsActive(rt);
      const sig = `${active.length}:${active.includes(COMPACT_TOOL) ? 1 : 0}`;
      if (st.activeSig !== sig) {
        st.activeSig = sig;
        rt.log({ session: id, result: 'run-tools', activeCount: active.length, hasCompact: active.includes(COMPACT_TOOL) });
      }
      // A human prompt cancels a pending self-check timer and drops the continuation.
      const isCheckPrompt = event.messageType === 'custom' && event.message?.customType === 'self-compact-check';
      if (event.messageType === 'user') {
        const request = queued.get(id);
        if (request && !request.fulfilled) request.userSpoke = true;
        if (st.checkTimer) {
          clearTimeout(st.checkTimer);
          st.checkTimer = undefined;
        }
        st.awaitingCheck = false;
      }
      st.turnOpen = true;
      st.turnSignal = undefined;
      st.nodeNudged = false;
      st.compactCalled = false;
      st.turnToolCalls = 0;
      st.lastTool = undefined;
      st.checkTurn = isCheckPrompt && st.awaitingCheck;
      if (isCheckPrompt) st.awaitingCheck = false;
      st.runFirstCall = true;
      st.runIsHuman = event.messageType === 'user';
      // Register the directories of every loaded skill; a skill joins the working
      // set only once a tool call touches its directory.
      const skills = event.systemPromptOptions?.skills;
      if (Array.isArray(skills)) {
        const cwd = projectOf(ctx);
        const home = os.homedir();
        for (const skill of skills) {
          if (!skill?.name || !skill.baseDir) continue;
          const dir = path.resolve(skill.baseDir);
          st.catalog.set(skill.name, { name: skill.name, dir, dirKey: pathKey(dir, cwd, home) });
        }
      }
    } catch {
      // Bookkeeping never breaks a run.
    }
  });

  pi.on('context', async (event, ctx) => {
    try {
      if (isSubagent()) return;
      const rt = runtimeFor(ctx);
      if (!rt) return;
      const id = ctx.sessionManager.getSessionId();
      const st = stateOf(id);
      const S = rt.S;
      st.reqs += 1;
      const lines = [];
      if (st.runFirstCall) {
        st.runFirstCall = false;
        if (st.runIsHuman) {
          if (st.langTurns > 0) {
            st.langTurns -= 1;
            const line = langLine(st.lang, rt.language);
            if (line) lines.push(labels(rt.language).reinforce(line));
          }
          const g = triggerGate(ctx, rt, st, id);
          if (g) lines.push(S.blockStart(g.pct));
        }
      }
      lines.push(...st.lines.splice(0));
      let measured;
      if (!queued.has(id)) {
        try {
          const m = measureContext(ctx);
          if (m.window > 0 && m.window !== rt.renderedWindow) st.windowSeen = m.window;
          // Step 1 often reads 0 (no usage sample yet): judge the first non-zero reading once.
          if (st.baseline === undefined && m.used > 0) {
            st.baseline = st.reqs <= BASELINE_STEPS && m.used <= BASELINE_MAX ? m.used : null;
          }
          const t = tiersFor(ctx, rt, st, m.window);
          measured = { m, t };
          if (t.heavy && !st.heavyNoted && m.used >= t.floor) {
            st.heavyNoted = true;
            lines.push(S.heavy(k(t.p)));
          }
          const level = nudgeLevel(m.used, st.lastNudged, t, rt.config.nudgeStepPct * m.window);
          if (level !== 'none' && !lines.some((l) => l.includes(COMPACT_TOOL))) {
            st.lastNudged = m.used;
            lines.push(level === 'urgent' ? S.nudgeUrgent(round(m.pct)) : S.nudgeSoft(round(m.pct)));
          }
        } catch {
          // No window: no nudge.
        }
      }
      // Prune large old tool outputs once the context is past the node tier (request-only, the session keeps everything).
      let messages = event.messages;
      let prunedInfo;
      // Stubbed results stay stubbed until a compaction: dropping back under the tier must not restore them,
      // or usage flips between the pruned and the full size on every other request.
      const extend = Boolean(measured && measured.m.used >= measured.t.node);
      if (rt.config.prune && (extend || st.prunedKeys.size > 0)) {
        const res = pruneToolResults(event.messages, rt.config, { keys: st.prunedKeys, extend });
        if (res.pruned > 0) {
          messages = res.messages;
          prunedInfo = res;
        }
      }
      const pruned = prunedInfo ? prunedInfo.pruned : 0;
      if (pruned !== st.lastPruneCount) {
        if (prunedInfo) rt.log({ session: id, result: 'prune', count: prunedInfo.pruned, chars: prunedInfo.chars });
        st.lastPruneCount = pruned;
      }
      updateStatus(ctx, rt, st);
      if (lines.length === 0 && pruned === 0) return;
      const out = [...messages];
      if (lines.length > 0) {
        out.push({
          role: 'custom',
          customType: 'self-compact',
          content: [{ type: 'text', text: lines.join('\n\n') }],
          display: false,
          timestamp: Date.now(),
        });
      }
      return { messages: out };
    } catch {
      // A nudge must never break a step.
      return undefined;
    }
  });

  pi.on('tool_call', async (event, ctx) => {
    try {
      if (event.toolName === COMPACT_TOOL || event.parentToolCallId) return undefined;
      if (isSubagent()) return undefined;
      const rt = runtimeFor(ctx);
      if (!rt) return undefined;
      const config = rt.config;
      if (!config.hardBlock || !config.enabled) return undefined;
      if (ctx.mode !== 'tui' && ctx.mode !== 'rpc') return undefined;
      const id = rt.sessionId;
      const request = queued.get(id);
      if (request && !request.fulfilled) return { block: true, reason: rt.S.hardBlockPending };
      const st = stateOf(id);
      let m;
      try {
        m = measureContext(ctx);
      } catch {
        return undefined;
      }
      const t = tiersFor(ctx, rt, st, m.window);
      if (m.used < t.urgent) {
        st.hardBlocked = false;
        return undefined;
      }
      st.hardBlocked = true;
      rt.log({ session: id, result: 'hard-block', tool: event.toolName, pct: round(m.pct) });
      return { block: true, reason: rt.S.hardBlock(round(m.pct)) };
    } catch {
      return undefined;
    }
  });

  pi.on('tool_result', async (event, ctx) => {
    try {
      const rt = runtimeFor(ctx);
      if (!rt) return;
      const id = rt.sessionId;
      const toolName = String(event.toolName ?? '');
      const args = event.input ?? null;
      observeReread(id, rt, toolName, args);
      if (isSubagent() || toolName === COMPACT_TOOL) return;
      const st = stateOf(id);
      checkTriggerFile(ctx, rt, st, id);
      st.lastTool = toolName;
      st.turnToolCalls += 1;
      // Calls inside a check turn, or outside any turn, are not new work.
      if (st.turnOpen && !st.checkTurn) st.idleSinceCheck = false;
      const request = queued.get(id);
      if (request && !request.fulfilled) {
        request.callsSince += 1;
        if (request.callsSince > STALE_AFTER_CALLS) {
          finish(id, rt, request, { result: 'stale' });
          st.lines.push(rt.S.stale);
        }
      }
      if (!event.isError) trackSkills(ctx, rt, st, toolName, args);
      onNodeSignal(ctx, rt, st, id, toolName, args, { isError: event.isError === true });
    } catch {
      // Observation never breaks a call.
    }
  });

  function trackSkills(ctx, rt, st, toolName, args) {
    const cwd = projectOf(ctx);
    const home = os.homedir();
    for (const touched of touchedPaths(toolName, args)) {
      const key = pathKey(touched.path, cwd, home);
      if (!key) continue;
      let owner;
      for (const entry of st.catalog.values()) {
        if (key === entry.dirKey || key.startsWith(`${entry.dirKey}/`)) {
          if (!owner || entry.dirKey.length > owner.dirKey.length) owner = entry;
        }
      }
      if (!owner) continue;
      if (!st.skills.has(owner.name)) {
        st.skills.set(owner.name, { name: owner.name, dir: owner.dir, dirKey: owner.dirKey, lastUse: st.reqs, refs: [] });
      }
      const abs = path.resolve(cwd, touched.path).replace(/\\/g, '/');
      noteSkillPath(st.skills, key, abs, touched.file, st.reqs);
      if (toolName === 'read') learnRefRead(rt, st, key);
    }
  }

  function learnRefRead(rt, st, key) {
    const post = st.post;
    if (!post || st.reqs - post.at > MISS_WINDOW) return;
    for (const [skill, refs] of post.refs) {
      if (!refs.has(key)) continue;
      refs.delete(key);
      if (post.inlined.has(key)) {
        rt.log({ session: rt.sessionId, result: 'skill-ref-reread', skill });
        continue;
      }
      const saved = updateProfile(rt.profileFile, (prof) => {
        const prior = prof.skills[skill] ?? { compactions: 0, refMisses: 0 };
        prof.skills[skill] = { compactions: prior.compactions, refMisses: prior.refMisses + 1 };
      });
      if (saved) rt.profile = saved;
      rt.log({ session: rt.sessionId, result: 'skill-ref-miss', skill });
    }
  }

  function onNodeSignal(ctx, rt, st, id, toolName, args, result) {
    if (!rt.config.autoNodes) return;
    const sig = detectNode(toolName, args, result);
    if (!sig) return;
    const cur = st.turnSignal;
    if (!cur || sig.strength === 'strong' || cur.strength === 'weak') st.turnSignal = sig;
    if (st.nodeNudged) return;
    const g = triggerGate(ctx, rt, st, id);
    if (!g || (sig.strength === 'weak' && g.m.used < g.t.node)) return;
    st.nodeNudged = true;
    rt.log({ session: id, result: 'node-nudge', kind: sig.kind, pct: g.pct });
    st.lines.push(rt.S.nodeNudge(sig.kind, g.pct));
  }

  pi.on('agent_settled', async (_event, ctx) => {
    try {
      if (isSubagent()) return;
      const rt = runtimeFor(ctx);
      if (!rt) return;
      const id = rt.sessionId;
      const st = stateOf(id);
      const request = queued.get(id);
      request?.trigger?.();
      updateStatus(ctx, rt, st);
      // Re-registering during a step breaks that step's captured tool snapshot;
      // the settled boundary is safe and the next turn's capture sees the new text.
      if (st.windowSeen !== undefined) {
        const seen = st.windowSeen;
        st.windowSeen = undefined;
        refreshTool(rt, seen);
      }
      if (!st.turnOpen) return;
      st.turnOpen = false;
      onTurnEnd(ctx, rt, st, id);
    } catch {
      // Never let a settle listener break the agent.
    }
  });

  function onTurnEnd(ctx, rt, st, id) {
    const answer = lastAssistantText(ctx);
    if (st.driftExpect && !st.checkTurn && answer.trim() !== '' && !st.driftLogged) {
      const expected = st.driftExpect;
      st.driftChecks += 1;
      const got = dominantLang(answer);
      if (got && got !== expected) {
        st.driftLogged = true;
        rt.log({ session: id, result: 'lang-drift', expected, got, nth: st.driftChecks });
      }
      if (st.driftChecks >= LANG_REINFORCE_TURNS) st.driftExpect = undefined;
    }
    if (st.checkTurn) {
      st.checkTurn = false;
      if (st.compactCalled) rt.log({ session: id, result: 'self-check:compacted' });
      else {
        const reason = parseSkipReason(answer);
        rt.log({ session: id, result: 'self-check:declined', ...(reason ? { reason } : {}) });
        // A decline covers the size-only triggers too; only a new node or +5 points asks again.
        const g = triggerGate(ctx, rt, st, id);
        if (g) for (const key of ['work', 'pct']) st.checkedAt.set(key, g.pct);
      }
    }
    scheduleSelfCheck(ctx, rt, st, id);
  }

  function scheduleSelfCheck(ctx, rt, st, id) {
    const config = rt.config;
    if (!config.turnEndCheck || st.compactCalled || st.idleSinceCheck) return;
    if (st.lastTool === ASK_TOOL) return;
    const g = triggerGate(ctx, rt, st, id, { selfCheck: true });
    if (!g) return;
    // Below the node tier a plain-text question to the user defers the check without spending its step.
    if (g.m.used < g.t.node && endsWithQuestion(lastAssistantText(ctx))) return;
    const sig = st.turnSignal;
    let key;
    let reason;
    if (sig && (sig.strength === 'strong' || g.m.used >= g.t.node)) {
      key = sig.kind;
      reason = rt.S.reasonNode(sig.kind);
    } else if (st.turnToolCalls >= WORK_TURN_MIN_CALLS && g.m.used >= g.t.work) {
      key = 'work';
      reason = rt.S.reasonWork;
    } else if (g.m.used >= g.t.node) {
      key = 'pct';
      reason = rt.S.reasonLong;
    } else return;
    const prev = st.checkedAt.get(key);
    if (prev !== undefined && g.pct >= prev && g.pct < prev + CHECK_STEP_PCT) return;
    st.checkedAt.set(key, g.pct);
    st.idleSinceCheck = true;
    if (st.checkTimer) clearTimeout(st.checkTimer);
    st.checkTimer = setTimeout(() => {
      st.checkTimer = undefined;
      try {
        if (!ctx.isIdle()) return;
        const again = triggerGate(ctx, rt, st, id, { selfCheck: true });
        if (!again) return;
        st.awaitingCheck = true;
        rt.log({ session: id, result: 'self-check', ...(key === 'pct' ? {} : { kind: key }), pct: again.pct });
        pi.sendMessage(
          { customType: 'self-compact-check', content: rt.S.selfCheck(reason, again.pct), display: false },
          { deliverAs: 'followUp', triggerTurn: true },
        );
      } catch {
        // The self-check is best effort.
      }
    }, config.debounceMs);
    st.checkTimer.unref?.();
  }

  // Register at load time so a /reload activates the tools in the already-bound
  // session (tools registered only inside session_start are not picked up there).
  // session_start re-registers them afterwards to refresh the description/config.
  try {
    const bootstrap = {
      sessionId: '',
      cwd: '',
      config: resolveConfig({}),
      language: 'en',
      S: strings('en'),
      dataDir: path.join(agentDir(), 'self-compact'),
      logFile: '',
      profileFile: '',
      handoffDir: '',
      profile: { byProject: {}, skills: {} },
      renderedWindow: REF_WINDOW,
    };
    pi.registerTool(buildTool(bootstrap, REF_WINDOW));
    if (bootstrap.config.recall) pi.registerTool(buildRecallTool(bootstrap));
  } catch {
    // Hosts without load-time registration simply register in session_start.
  }

  return { queued, watches, sessions, runtimes };
}

export default apply;
