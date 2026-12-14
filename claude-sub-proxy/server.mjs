// Anthropic Messages API look-alike on 127.0.0.1, answered by the Claude Agent SDK (the logged-in Claude subscription).
// Lets an app that only speaks the Messages API (Toonflow's agent) run on Claude without an API key.
//
// A conversation lives in one running Claude Code process, so its history stays real messages and reads the prompt cache.
// Each request is one model call. When a reply calls tools, the caller's tools are offered as an in-process MCP server
// whose handlers wait: the tool_use blocks go back to the caller, which runs them, and its next request carries the
// results, which those handlers return. The same conversation then carries on.
//
// The API is stateless, so a request finds its process by comparing its messages with what that process has seen. When
// none fits (edited or resent message, compacted history, proxy restart), a new process starts with the history as a
// transcript. That costs a full cache write and nothing else.
//
// Codex models (`codex:<slug>`, on the ChatGPT plan Codex is signed in with, ~/.codex/auth.json) run the same way: Claude
// Code still runs the turn, but with ANTHROPIC_BASE_URL pointing back at this server, whose /codex-anthropic endpoint
// answers the Messages API by calling the Responses API of chatgpt.com/backend-api/codex (after yonyou-claude-web's codex.ts).
//
// Gemini models (`gemini:<slug>`, on the Google account Gemini CLI is signed in with, ~/.gemini/oauth_creds.json) also run
// through Claude Code, with ANTHROPIC_BASE_URL pointing to /gemini-anthropic, which translates Anthropic's Messages API to
// Google Code Assist's v1internal:streamGenerateContent endpoint.
//
// Antigravity models (`agy:<slug>`, on the Google AI Pro / Ultra plan the Antigravity CLI is signed in with) are not run by
// Claude Code but by `agy acp`, Google's own agent over the Agent Client Protocol. The caller's tools reach it as an MCP
// server over HTTP (/agy-mcp/<key>); agy's own tools are refused. See "Antigravity" below.
//
//   node server.mjs            (port 3470, or CLAUDE_PROXY_PORT)
//   Toonflow: protocol anthropic-messages, API URL http://127.0.0.1:3470, any API key. Claude, Codex, Gemini and
//   Antigravity models alike; each model a Toonflow chat can pick is listed under the provider in Settings → text models.
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

const PORT = Number(process.env.CLAUDE_PROXY_PORT || 3470);
// Built as one exe (bun build --compile, see build-exe.bat; the Toonflow desktop app carries one too) the code lives in
// Bun's virtual folder: logs go to CLAUDE_PROXY_HOME or next to the exe, and Claude Code (335 MB, not embedded) is
// CLAUDE_CODE_PATH, the SDK's copy in the node_modules beside the exe, or the Claude Code installed on this computer.
const COMPILED = /\$bunfs|~BUN|%7EBUN/i.test(import.meta.url); // Windows: file:///B:/%7EBUN/root/…
const BASE_DIR = process.env.CLAUDE_PROXY_HOME || (COMPILED ? dirname(process.execPath) : dirname(fileURLToPath(import.meta.url)));
try { fs.mkdirSync(BASE_DIR, { recursive: true }); } catch {}
function findClaudeCode() {
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const candidates = [
    join(dirname(process.execPath), 'node_modules', '@anthropic-ai', `claude-agent-sdk-${process.platform}-${process.arch}`, exe),
    join(os.homedir(), '.local', 'bin', exe), // where Claude Code's own installer puts it
    ...(process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean).map((d) => join(d, exe)),
  ];
  return candidates.find((p) => fs.existsSync(p));
}
let CLAUDE_EXE = process.env.CLAUDE_CODE_PATH || (COMPILED ? findClaudeCode() : undefined);
let CLAUDE_OPTIONS = CLAUDE_EXE ? { pathToClaudeCodeExecutable: CLAUDE_EXE } : {};
/** Claude Code installed after the proxy started (Toonflow's settings ask again): look once more. */
function refindClaudeCode() {
  if (!COMPILED || CLAUDE_EXE) return;
  CLAUDE_EXE = findClaudeCode();
  if (!CLAUDE_EXE) return;
  CLAUDE_OPTIONS = { pathToClaudeCodeExecutable: CLAUDE_EXE };
  claudeModels = null;
  log(`Claude Code：${CLAUDE_EXE}`);
}
const MCP_NAME = 'tf';
const PREFIX = `mcp__${MCP_NAME}__`;
// Used only when Claude Code cannot be asked for its list.
const MODELS = [
  ['claude-opus-5-5', 'Claude Opus 5.5'],
  ['claude-sonnet-5-5', 'Claude Sonnet 5.5'],
  ['claude-haiku-5-5', 'Claude Haiku 5.5'],
  ['claude-fable-5-1', 'Claude Fable 5.1'],
];
let claudeModels = null;

/** The models the subscription offers, as Claude Code reports them; aliases (opus, fable…) get their full id from the display name. */
async function listClaudeModels() {
  if (claudeModels) return claudeModels;
  const abortController = new AbortController();
  const q = query({ prompt: (async function* () { await new Promise(() => {}); })(), options: { ...CLAUDE_OPTIONS, settingSources: [], tools: [], persistSession: false, abortController } });
  try {
    const list = (await q.supportedModels()).filter((m) => m.value !== 'default').map((m) => [
      m.value.startsWith('claude-') ? m.value : `claude-${m.displayName.toLowerCase().replace(/[\s.]+/g, '-')}`,
      `Claude ${m.displayName}`,
    ]);
    claudeModels = [...new Map(list).entries()];
  } catch (err) {
    log(`! 读取 Claude 模型列表失败，使用内置列表：${err?.message || err}`);
    return MODELS;
  } finally {
    abortController.abort();
  }
  return claudeModels;
}
// Each kept conversation is one Claude Code process. An evicted or expired one just starts again from a transcript.
const MAX_SESSIONS = 4;
const SESSION_IDLE_MS = 60 * 60 * 1000;

const LOG_FILE = join(BASE_DIR, 'proxy.log');
const log = (...a) => {
  const line = [new Date().toISOString().slice(11, 19), ...a].join(' ');
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch {}
};
const hash = (text) => createHash('sha256').update(text).digest('hex');

function systemText(system) {
  if (!system) return '';
  if (typeof system === 'string') return system;
  return system.map((b) => (b.type === 'text' ? b.text : '')).join('\n\n');
}

/** Renders message blocks as text; images and PDFs are collected to attach to the one user message Claude Code gets. */
function render(blocks, attachments) {
  if (typeof blocks === 'string') return blocks;
  const out = [];
  for (const b of blocks || []) {
    if (b.type === 'text') out.push(b.text);
    else if (b.type === 'image' || b.type === 'document') {
      if (b.source?.type === 'base64') {
        attachments.push({ type: b.type, source: b.source });
        out.push(`[${b.type === 'image' ? '图片' : '文档'} #${attachments.length}，见附件]`);
      } else if (b.source?.type === 'url') out.push(`[${b.type}: ${b.source.url}]`);
      else out.push(`[${b.type}（无法转发的来源）]`);
    } else if (b.type === 'tool_use') out.push(`[调用工具 ${b.name}（id=${b.id}），参数：${JSON.stringify(b.input)}]`);
    else if (b.type === 'tool_result') {
      out.push(`[工具结果（id=${b.tool_use_id}）${b.is_error ? '，出错' : ''}：\n${render(b.content ?? '', attachments)}\n]`);
    }
    // thinking / redacted_thinking: not replayed.
  }
  return out.join('\n');
}

function buildPrompt(messages) {
  const attachments = [];
  const last = messages[messages.length - 1];
  const history = messages.slice(0, -1).map((m) => `【${m.role === 'user' ? 'user' : 'assistant'}】\n${render(m.content, attachments)}`);
  const latest = render(last?.content ?? '', attachments);
  const text = history.length
    ? `<conversation_history>\n${history.join('\n\n')}\n</conversation_history>\n\n<latest_${last?.role ?? 'user'}_turn>\n${latest}\n</latest_${last?.role ?? 'user'}_turn>`
    : latest;
  return { text, attachments };
}

const BRIDGE_NOTE = `\n\n---\n（运行说明：如果此前的对话以文字记录给出，它在 <conversation_history> 里；其中“[调用工具 …]”和“[工具结果 …]”是已经发生过的工具调用记录，只供参考。现在接着以 assistant 身份回复最新一轮。需要用工具时，直接使用提供给你的工具（名称带 ${PREFIX} 前缀，对应原工具名），不要用文字模仿调用记录。）`;

const blocksOf = (content) => (typeof content === 'string' ? [{ type: 'text', text: content }] : content || []);

/** What identifies a message when comparing a request with a session. Cache markers move between requests, and thinking is not kept. */
function signature(message) {
  const parts = blocksOf(message.content).flatMap((b) => {
    if (b.type === 'thinking' || b.type === 'redacted_thinking') return [];
    if (b.type === 'text') return b.text.trim() ? [b.text.trim()] : [];
    if (b.type === 'tool_use') return [`tool_use:${b.id}`];
    return [JSON.stringify(b, (key, value) => (key === 'cache_control' ? undefined : value))];
  });
  return hash(`${message.role}\n${parts.join('\n')}`);
}

/** A tool_result's content, as an MCP tool returns it. */
function mcpContent(content) {
  return blocksOf(content).map((b) => {
    if (b.type === 'image' && b.source?.type === 'base64') return { type: 'image', data: b.source.data, mimeType: b.source.media_type };
    return { type: 'text', text: b.type === 'text' ? b.text : render([b], []) };
  });
}

function toolServer(tools, session) {
  const mcp = new McpServer({ name: MCP_NAME, version: '1.0.0' }, { capabilities: { tools: {} } });
  mcp.server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((t) => ({ name: t.name, description: t.description || '', inputSchema: t.input_schema || { type: 'object', properties: {} },
      // Claude Code saves a larger result to a file and shows the model 2 KB, and this model has no tool to read files.
      _meta: { 'anthropic/maxResultSizeChars': 5000000 } })),
  }));
  // Claude Code runs a reply's tools one at a time, some before the reply has finished streaming. Each waits for the caller's result.
  mcp.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const id = request.params._meta?.['claudecode/toolUseId'];
    if (!id) return { content: [{ type: 'text', text: 'Tool call without an id' }], isError: true };
    return toolResult(session, id).promise;
  });
  return mcp;
}

function toolResult(session, id) {
  let entry = session.results.get(id);
  if (!entry) {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    entry = { promise, resolve };
    session.results.set(id, entry);
  }
  return entry;
}

function sse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// ACT: Toonflow drops a stream after 120 s without a byte (agent/runtime/requests.ts). While the model thinks or writes
// a long tool call nothing comes back, so a reply that was still being made was cut (seen 2026-11-28: agy:gemini-4-neon
// timed out 6 times, its replies discarded afterwards). An SSE comment every 15 s keeps the stream alive; SSE parsers
// skip comment lines, so the caller sees no extra event. Called right after an event-stream's writeHead.
const KEEPALIVE_MS = 15_000;
function keepAlive(res) {
  const timer = setInterval(() => {
    if (res.writableEnded || res.destroyed) return clearInterval(timer);
    res.write(': keepalive\n\n');
  }, KEEPALIVE_MS);
  timer.unref();
  const stop = () => clearInterval(timer);
  res.once('finish', stop);
  res.once('close', stop);
}

function apiError(res, status, message, type = 'api_error') {
  if (res.writableEnded || res.destroyed) return;
  if (!res.headersSent) {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ type: 'error', error: { type, message } }));
  } else {
    sse(res, 'error', { type: 'error', error: { type, message } });
    res.end();
  }
}

const sessions = new Set();

function closeSession(session) {
  if (session.closed) return;
  session.closed = true;
  sessions.delete(session);
  clearTimeout(session.idleTimer);
  session.settle();
  session.abortController.abort();
  session.wake?.();
  for (const entry of session.results.values()) entry.resolve({ content: [{ type: 'text', text: 'Session closed' }], isError: true });
}

function openSession(key, body, tools, keep, first) {
  const thinkingOn = body.thinking && body.thinking.type && body.thinking.type !== 'disabled';
  const effort = body.output_config?.effort;
  const session = {
    key, keep, history: [], queue: [], results: new Map(), awaiting: new Set(), turn: null, wake: null, closed: false,
    abortController: new AbortController(), idleTimer: undefined, settled: Promise.resolve(), settle: () => {}, usedAt: Date.now(),
  };
  async function* input() {
    while (!session.closed) {
      while (session.queue.length) yield session.queue.shift();
      await new Promise((r) => { session.wake = r; });
    }
  }
  session.queue.push(userMessage(first));
  const q = query({
    prompt: input(),
    options: {
      ...CLAUDE_OPTIONS,
      cwd: os.tmpdir(),
      model: body.model,
      systemPrompt: systemText(body.system) + BRIDGE_NOTE,
      tools: [],
      settingSources: [],
      strictMcpConfig: true,
      ...(tools.length && { mcpServers: { [MCP_NAME]: { type: 'sdk', name: MCP_NAME, instance: toolServer(tools, session) } } }),
      // Codex / Gemini models take their effort in the endpoint's address: Claude Code sends none for a model it does not know.
      ...(thinkingOn ? (effort && !isCodexModel(body.model) && !isGeminiModel(body.model) && { effort }) : { thinking: { type: 'disabled' } }),
      persistSession: false,
      includePartialMessages: true,
      abortController: session.abortController,
      // Results may be as large as the caller's tools make them; Claude Code's default limit would cut them off.
      // Codex / Gemini models: Claude Code runs the turn as usual, but sends its model calls back here.
      env: {
        ...(isCodexModel(body.model)
          ? codexEnv(body.model, thinkingOn ? effort : undefined)
          : isGeminiModel(body.model)
            ? geminiEnv(body.model, thinkingOn ? effort : undefined)
            : process.env),
        MAX_MCP_OUTPUT_TOKENS: '1000000',
      },
      canUseTool: async (_name, toolInput) => ({ behavior: 'allow', updatedInput: toolInput }),
      stderr: (d) => process.stderr.write(`[claude] ${d}`),
    },
  });
  sessions.add(session);
  for (const old of [...sessions].filter((s) => !s.turn && s !== session).sort((a, b) => a.usedAt - b.usedAt).slice(0, Math.max(0, sessions.size - MAX_SESSIONS))) closeSession(old);
  pump(session, q);
  return session;
}

const userMessage = (content) => ({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: '' });

/** Reads the process's messages for its whole life, passing each to the turn in progress. */
async function pump(session, q) {
  try {
    for await (const m of q) {
      if (session.closed) break;
      if (m.type === 'result') onResult(session, m);
      else if (m.type === 'stream_event' && !m.parent_tool_use_id) onStreamEvent(session, m.event);
    }
    failTurn(session, 502, 'Claude 没有返回回复');
  } catch (err) {
    failTurn(session, 500, String(err?.message || err));
  } finally {
    closeSession(session);
  }
}

function failTurn(session, status, message, type) {
  const turn = session.turn;
  if (!turn) return;
  session.turn = null;
  if (!session.abortController.signal.aborted) log(`! ${message}`);
  apiError(turn.res, status, message, type);
  turn.resolve();
}

function onResult(session, m) {
  const turn = session.turn;
  // The result of the turn already answered; the next turn may have begun, waiting in `settled`.
  if (session.resultDue || !turn) {
    session.resultDue = false;
    session.settle();
    if (m.subtype !== 'success') closeSession(session);
    return;
  }
  // A turn still open at a result ended without a complete reply, so the process and the caller no longer agree.
  if (turn.msg.content.length) {
    log('! 回复没有正常结束，已补齐。');
    for (const idx of [...turn.open].sort((a, b) => a - b)) turn.emit('content_block_stop', { type: 'content_block_stop', index: idx });
    turn.msg.stop_reason = turn.msg.content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn';
    turn.emit('message_delta', { type: 'message_delta', delta: { stop_reason: turn.msg.stop_reason, stop_sequence: null }, usage: { output_tokens: turn.msg.usage.output_tokens || 0 } });
    turn.emit('message_stop', { type: 'message_stop' });
    finishTurn(session, turn);
    closeSession(session);
    return;
  }
  // Ended without a streamed reply: an error (not logged in, limit reached…).
  const errText = m.subtype === 'success' ? (m.result || 'Empty response') : (m.errors?.join('\n') || m.subtype);
  failTurn(session, m.subtype === 'success' ? 502 : 529, String(errText), 'overloaded_error');
  closeSession(session);
}

function onStreamEvent(session, e) {
  const turn = session.turn;
  if (!turn) {
    // Claude Code called the model on its own, so the caller would never see that reply.
    if (e.type === 'message_start') { log('! 进程自行发起了模型调用，关闭此会话。'); closeSession(session); }
    return;
  }
  const { msg, map, partialJson, open, emit } = turn;
  if (e.type === 'message_start') {
    if (turn.stream && !turn.res.headersSent) { turn.res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' }); keepAlive(turn.res); }
    msg.usage = { ...msg.usage, ...(e.message?.usage || {}) };
    emit('message_start', { type: 'message_start', message: { ...msg, content: [], usage: msg.usage } });
  } else if (e.type === 'content_block_start') {
    if (e.content_block.type === 'thinking' || e.content_block.type === 'redacted_thinking') return;
    const idx = turn.next++;
    map.set(e.index, idx);
    const block = { ...e.content_block };
    if (block.type === 'tool_use' && block.name?.startsWith(PREFIX)) block.name = block.name.slice(PREFIX.length);
    msg.content[idx] = block.type === 'tool_use' ? { ...block, input: {} } : block;
    open.add(idx);
    emit('content_block_start', { type: 'content_block_start', index: idx, content_block: block });
  } else if (e.type === 'content_block_delta') {
    const idx = map.get(e.index);
    if (idx === undefined) return;
    if (e.delta.type === 'text_delta') msg.content[idx].text = (msg.content[idx].text || '') + e.delta.text;
    if (e.delta.type === 'input_json_delta') partialJson.set(idx, (partialJson.get(idx) || '') + e.delta.partial_json);
    emit('content_block_delta', { type: 'content_block_delta', index: idx, delta: e.delta });
  } else if (e.type === 'content_block_stop') {
    const idx = map.get(e.index);
    if (idx === undefined) return;
    if (partialJson.has(idx)) { try { msg.content[idx].input = JSON.parse(partialJson.get(idx) || '{}'); } catch { msg.content[idx].input = {}; } }
    open.delete(idx);
    emit('content_block_stop', { type: 'content_block_stop', index: idx });
  } else if (e.type === 'message_delta') {
    msg.stop_reason = e.delta?.stop_reason ?? null;
    msg.usage = { ...msg.usage, ...(e.usage || {}) };
    emit('message_delta', { type: 'message_delta', delta: e.delta, usage: e.usage });
  } else if (e.type === 'message_stop') {
    emit('message_stop', { type: 'message_stop' });
    finishTurn(session, turn);
  }
}

/** Ends the response. The process stays, either waiting in its tool handlers or for the next user message. */
function finishTurn(session, turn) {
  const { msg, res, stream } = turn;
  session.turn = null;
  session.usedAt = Date.now();
  // The caller leaves a reply with no content out of its history.
  if (msg.content.some((b) => b.type !== 'text' || b.text?.trim())) session.history.push(signature(msg));
  const called = msg.content.filter((b) => b.type === 'tool_use');
  session.awaiting = new Set(called.map((b) => b.id));
  if (msg.stop_reason !== 'tool_use') {
    // Claude Code still sends this turn's result; the next message goes in after it.
    session.resultDue = true;
    session.settled = new Promise((r) => { session.settle = r; });
  }
  log(`← ${msg.stop_reason} ${((Date.now() - turn.started) / 1000).toFixed(1)}s cacheRead=${msg.usage.cache_read_input_tokens ?? 0} cacheWrite=${msg.usage.cache_creation_input_tokens ?? 0}${called.length ? ` tools: ${called.map((b) => b.name).join(', ')}` : ''}`);
  if (stream) res.end();
  else {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(msg));
  }
  turn.resolve();
  if (!session.keep) { closeSession(session); return; }
  clearTimeout(session.idleTimer);
  session.idleTimer = setTimeout(() => { log('会话闲置超时，已关闭。'); closeSession(session); }, SESSION_IDLE_MS);
  session.idleTimer.unref();
}

/** The new messages of a request, if it carries on this session; otherwise undefined. */
function continuation(session, signatures, messages) {
  const { history, awaiting } = session;
  if (session.turn || signatures.length <= history.length || !history.every((h, i) => h === signatures[i])) return undefined;
  const added = messages.slice(history.length);
  if (added.some((m) => m.role !== 'user')) return undefined;
  const blocks = added.flatMap((m) => blocksOf(m.content));
  const results = blocks.filter((b) => b.type === 'tool_result');
  // Every waiting tool must be answered, and nothing else: anything less would leave the process stuck or out of step.
  if (results.length !== awaiting.size || !results.every((b) => awaiting.has(b.tool_use_id))) return undefined;
  return { results, rest: blocks.filter((b) => b.type !== 'tool_result') };
}

async function handleMessages(res, body) {
  const stream = body.stream === true;
  const tools = Array.isArray(body.tools) ? body.tools.filter((t) => t && t.name && !t.type?.startsWith?.('web_')) : [];
  const messages = body.messages || [];
  const signatures = messages.map(signature);
  const key = hash(JSON.stringify([body.model, systemText(body.system), tools, body.thinking?.type, body.output_config?.effort]));

  let session;
  let next;
  for (const candidate of sessions) {
    if (candidate.key !== key) continue;
    next = continuation(candidate, signatures, messages);
    if (next) { session = candidate; break; }
  }
  let first;
  if (!session) {
    const { text, attachments } = buildPrompt(messages);
    first = [{ type: 'text', text }, ...attachments];
  }
  log(`→ ${body.model} msgs=${messages.length} tools=${tools.length} stream=${stream} ${session ? '续接会话' : '新建会话'}`);

  await new Promise((resolve) => {
    const turn = {
      res, stream, resolve, started: Date.now(), map: new Map(), next: 0, partialJson: new Map(), open: new Set(),
      msg: { id: `msg_${randomUUID().replace(/-/g, '')}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } },
      emit: (event, data) => { if (stream) sse(res, event, data); },
    };
    // Tool-less and non-streaming requests are one-off calls (titles, summaries), not a conversation to keep.
    const target = session ?? openSession(key, body, tools, stream && tools.length > 0, first);
    target.turn = turn;
    clearTimeout(target.idleTimer);
    target.usedAt = Date.now();
    target.history = signatures;
    // The caller went away mid-reply: what the process has generated is now unknown to it.
    res.on('close', () => { if (target.turn === turn) { target.turn = null; closeSession(target); resolve(); } });
    if (!session) return;
    target.settled.then(() => {
      if (target.closed) return failTurn(target, 502, '会话已关闭');
      target.awaiting = new Set();
      for (const r of next.results) toolResult(target, r.tool_use_id).resolve({ content: mcpContent(r.content ?? ''), isError: !!r.is_error });
      if (next.rest.length) {
        target.queue.push(userMessage(next.rest.map(({ cache_control, ...b }) => b)));
        target.wake?.();
      }
    });
  });
}

// --- Codex, on the ChatGPT plan, run by Claude Code -----------------------------------------------------------------
// A session whose model is `codex:<slug>` starts Claude Code with codexEnv: its model calls come to /codex-anthropic, which
// answers Anthropic's Messages API with the Responses API of ChatGPT's Codex backend. Login, refresh and the mapping
// follow yonyou-claude-web's server/codex.ts (itself after CLIProxyAPI's Claude ↔ Codex translator, MIT).

const CODEX_PREFIX = 'codex:';
const CODEX_SIG = 'codex:';
const CODEX_TOKEN = randomUUID(); // what Claude Code presents to /codex-anthropic; new at every start
const CODEX_BASE = 'https://chatgpt.com/backend-api/codex';
const CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'; // the Codex CLI's, used when auth.json does not name one
const CODEX_CLIENT_VERSION = '0.165.0';
const CODEX_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];
const codexAuthFile = () => join(process.env.CODEX_HOME || join(os.homedir(), '.codex'), 'auth.json');

function isCodexModel(model) { return typeof model === 'string' && model.startsWith(CODEX_PREFIX); }
const codexSlug = (model) => (isCodexModel(model) ? model.slice(CODEX_PREFIX.length) : String(model ?? ''));

/** The environment of a Claude Code process whose model is Codex: every model call, its aliases included, comes here. */
function codexEnv(model, effort) {
  const env = { ...process.env };
  for (const k of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_MODEL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']) delete env[k];
  return {
    ...env,
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}/codex-anthropic/${CODEX_EFFORTS.includes(effort) ? effort : 'default'}`,
    ANTHROPIC_AUTH_TOKEN: CODEX_TOKEN,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    ANTHROPIC_SMALL_FAST_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
}

class CodexError extends Error {
  constructor(status, message, type) {
    super(message);
    this.status = status;
    this.type = type ?? (status === 400 ? 'invalid_request_error' : status === 401 ? 'authentication_error' : status === 403 ? 'permission_error'
      : status === 404 ? 'not_found_error' : status === 429 ? 'rate_limit_error' : status >= 500 ? 'overloaded_error' : 'api_error');
  }
}

// --- The login

function readCodexAuth() {
  try { return JSON.parse(fs.readFileSync(codexAuthFile(), 'utf8')); } catch { return null; }
}

const jwtExpiry = (jwt) => { try { return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()).exp ?? 0; } catch { return 0; } };

let codexRefreshing = null;

async function refreshCodex(auth) {
  const t = auth.tokens;
  const res = await fetch('https://auth.openai.com/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: t.oauth_provenance?.client_id || CODEX_CLIENT_ID, grant_type: 'refresh_token', refresh_token: t.refresh_token, scope: 'openid profile email' }),
  });
  if (!res.ok) throw new CodexError(401, `Codex 登录刷新失败（${res.status}），请在 Codex 里重新登录。`);
  const fresh = await res.json();
  // The refresh token rotates, so the new tokens go back to Codex's own file, or Codex would be signed out. Read it again
  // just before writing: Codex may have refreshed it meanwhile, and only the tokens are ours to change.
  const now = readCodexAuth() ?? auth;
  now.tokens = { ...now.tokens, access_token: fresh.access_token, ...(fresh.id_token && { id_token: fresh.id_token }), ...(fresh.refresh_token && { refresh_token: fresh.refresh_token }) };
  now.last_refresh = new Date().toISOString();
  const tmp = `${codexAuthFile()}.proxy-${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(now, null, 2));
  fs.renameSync(tmp, codexAuthFile());
  log('Codex 登录已刷新。');
  return { access: fresh.access_token, account: now.tokens.account_id };
}

/** A usable access token, refreshed when it has under five minutes left (or `force`, after a 401). */
async function codexLogin(force = false) {
  const auth = readCodexAuth();
  const t = auth?.tokens;
  if (!t?.access_token) throw new CodexError(401, 'Codex 未登录：请在 Codex 应用或 `codex login` 里用 ChatGPT 账号登录。');
  if (!force && jwtExpiry(t.access_token) - Date.now() / 1000 > 300) return { access: t.access_token, account: t.account_id };
  if (!t.refresh_token) throw new CodexError(401, 'Codex 登录已过期，请在 Codex 里重新登录。');
  codexRefreshing ??= refreshCodex(auth).finally(() => { codexRefreshing = null; });
  return codexRefreshing;
}

const codexHeaders = (login, extra = {}) => ({
  Authorization: `Bearer ${login.access}`,
  ...(login.account && { 'chatgpt-account-id': login.account }),
  originator: 'codex_cli_rs',
  'User-Agent': `codex_cli_rs/${CODEX_CLIENT_VERSION} (Windows; x86_64) toonflow-sub-proxy`,
  ...extra,
});

/** Calls Codex, signing in again once if the token was refused. */
async function codexFetch(url, init) {
  let res = await fetch(url, { ...init, headers: codexHeaders(await codexLogin(), init.headers) });
  if (res.status === 401) {
    await res.body?.cancel();
    res = await fetch(url, { ...init, headers: codexHeaders(await codexLogin(true), init.headers) });
  }
  if (res.ok) return res;
  const raw = await res.text().catch(() => '');
  let message = raw.slice(0, 2000) || res.statusText;
  try {
    const j = JSON.parse(raw);
    message = j.error?.message ?? j.detail?.message ?? (typeof j.detail === 'string' ? j.detail : null) ?? message;
    if (j.error?.resets_in_seconds) message += `（${Math.ceil(j.error.resets_in_seconds / 60)} 分钟后恢复）`;
  } catch {}
  throw new CodexError(res.status, `Codex ${res.status}：${message}`);
}

// --- The models

let codexModelCache = null;

/** Codex's model list for this login (kept an hour); empty when Codex is not signed in or cannot be reached. */
async function codexModelList() {
  if (codexModelCache && Date.now() - codexModelCache.at < 3600_000) return codexModelCache.list;
  if (!readCodexAuth()?.tokens?.access_token) return [];
  try {
    const res = await codexFetch(`${CODEX_BASE}/models?client_version=${CODEX_CLIENT_VERSION}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
    const list = ((await res.json()).models ?? []).filter((m) => m.visibility !== 'hide');
    codexModelCache = { at: Date.now(), list };
    return list;
  } catch (err) {
    log(`! 读取 Codex 模型列表失败：${err?.message || err}`);
    return [];
  }
}

// --- Anthropic request → Responses

/** Responses' function names are `[a-zA-Z0-9_-]{1,64}`; the same long name maps the same way every time. */
function toCodexName(name) {
  if (/^[\w-]{1,64}$/.test(name)) return name;
  const clean = name.replace(/[^\w-]/g, '_') || '_';
  return clean.length <= 64 ? clean : `${clean.slice(0, 55)}_${createHash('sha1').update(name).digest('hex').slice(0, 8)}`;
}

const callId = (id) => (/^[\w-]{1,64}$/.test(id) ? id : `call_${createHash('sha1').update(id).digest('hex').slice(0, 24)}`);

/** A tool's schema as Codex takes it: no `$schema` / `$id`, no lookaround in patterns (the tool still checks its input when it runs). */
function codexSchema(schema) {
  if (Array.isArray(schema)) return schema.map(codexSchema);
  if (!schema || typeof schema !== 'object') return schema;
  return Object.fromEntries(Object.entries(schema)
    .filter(([key, value]) => key !== '$schema' && key !== '$id' && !(key === 'pattern' && typeof value === 'string' && /\(\?<?[=!]/.test(value)))
    .map(([key, value]) => [key, codexSchema(value)]));
}
function codexParameters(schema) {
  const s = schema && typeof schema === 'object' ? codexSchema(schema) : {};
  if (!s.type) s.type = 'object';
  if ((s.type === 'object' || (Array.isArray(s.type) && s.type.includes('object'))) && !s.properties) s.properties = {};
  return s;
}

function mediaPart(b) {
  const src = b.source;
  if (src?.type === 'base64' && b.type === 'image') return { type: 'input_image', image_url: `data:${src.media_type || 'image/png'};base64,${src.data}` };
  if (src?.type === 'url' && b.type === 'image') return { type: 'input_image', image_url: src.url };
  if (src?.type === 'base64' && src.media_type === 'application/pdf') return { type: 'input_file', filename: 'document.pdf', file_data: `data:application/pdf;base64,${src.data}` };
  if (src?.type === 'text') return { type: 'input_text', text: src.data };
  return null;
}

function toResponses(req, effort, cacheKey) {
  const slug = codexSlug(req.model);
  const names = new Map(); // Codex's name of a tool → Claude Code's
  const input = [];
  // Claude Code's billing marker is not an instruction.
  const system = (typeof req.system === 'string' ? [req.system] : Array.isArray(req.system) ? req.system.map((b) => b.text ?? '') : [])
    .filter((t) => t && !t.startsWith('x-anthropic-billing-header'));
  if (system.length) input.push({ type: 'message', role: 'developer', content: system.map((text) => ({ type: 'input_text', text })) });

  for (const m of req.messages ?? []) {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    let parts = [];
    const flush = (phase) => {
      if (parts.length) input.push({ type: 'message', role, content: parts, ...(phase && { phase }) });
      parts = [];
    };
    for (const b of blocksOf(m.content)) {
      if (b.type === 'text') {
        if (b.text) parts.push({ type: role === 'assistant' ? 'output_text' : 'input_text', text: b.text });
      } else if (b.type === 'image' || b.type === 'document') {
        const p = role === 'user' && mediaPart(b);
        if (p) parts.push(p);
      } else if (b.type === 'thinking') {
        // Codex's own encrypted reasoning, for the model that wrote it; anyone else's (a Claude turn's) is left out.
        const sig = typeof b.signature === 'string' ? b.signature : '';
        const at = sig.indexOf(':', CODEX_SIG.length);
        if (role === 'assistant' && sig.startsWith(CODEX_SIG) && at > 0 && sig.slice(CODEX_SIG.length, at) === slug) {
          flush();
          input.push({ type: 'reasoning', summary: [], content: null, encrypted_content: sig.slice(at + 1) });
        }
      } else if (b.type === 'tool_use') {
        flush('commentary'); // what the model wrote before a call is its preamble, as Codex marks it
        input.push({ type: 'function_call', call_id: callId(b.id), name: toCodexName(b.name), arguments: JSON.stringify(b.input ?? {}) });
      } else if (b.type === 'tool_result') {
        flush();
        const content = blocksOf(b.content);
        const media = content.filter((c) => c.type !== 'text').map(mediaPart).filter(Boolean);
        const text = content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
        input.push({ type: 'function_call_output', call_id: callId(b.tool_use_id), output: media.length ? [...(text ? [{ type: 'input_text', text }] : []), ...media] : text || (b.is_error ? 'Error' : '') });
      }
    }
    flush();
  }

  const tools = [];
  for (const t of req.tools ?? []) {
    if (typeof t.type === 'string' && t.type.startsWith('web_search_')) { tools.push({ type: 'web_search' }); continue; }
    // Other Anthropic server tools have no Codex counterpart; the placeholder only keeps Anthropic's deferred loading on.
    if (!t.input_schema || t.name === 'DeferredToolPlaceholder') continue;
    const name = toCodexName(t.name);
    names.set(name, t.name);
    tools.push({ type: 'function', name, description: t.description ?? '', parameters: codexParameters(t.input_schema), strict: false });
  }
  const tc = req.tool_choice;
  const toolChoice = !tc || tc.type === 'auto' ? 'auto' : tc.type === 'any' ? 'required' : tc.type === 'none' ? 'none'
    : tc.type === 'tool' && tools.some((t) => t.name === toCodexName(tc.name)) ? { type: 'function', name: toCodexName(tc.name) } : 'auto';

  return {
    slug,
    names,
    body: {
      model: slug,
      instructions: '',
      input,
      ...(tools.length && { tools, tool_choice: toolChoice }),
      parallel_tool_calls: !tc?.disable_parallel_tool_use,
      reasoning: { ...(effort && { effort }), summary: 'auto' },
      include: ['reasoning.encrypted_content'], // store:false keeps nothing, so the reasoning comes back to be sent again
      store: false,
      stream: true,
      ...(cacheKey && { prompt_cache_key: cacheKey }),
    },
  };
}

// --- Responses events → Anthropic message and events

const codexUsage = (u) => {
  const cached = u?.input_tokens_details?.cached_tokens ?? 0;
  return { input_tokens: Math.max(0, (u?.input_tokens ?? 0) - cached), cache_read_input_tokens: cached, cache_creation_input_tokens: 0, output_tokens: u?.output_tokens ?? 0 };
};

/** Builds the Anthropic message from the Responses stream's events as they arrive, sending each step as a stream event. */
function translator(names, slug, send) {
  const content = [];
  let open = null; // the thinking, text or tool_use block being written
  const calls = new Map(); // output item id → its tool_use block
  const texted = new Set(); // message items whose text came as deltas
  let calledTool = false;
  let stop = null;
  let error = null;

  const index = (block) => content.indexOf(block);
  const close = () => {
    if (open) send('content_block_stop', { type: 'content_block_stop', index: index(open) });
    open = null;
  };
  const start = (block) => {
    close();
    content.push(block);
    send('content_block_start', { type: 'content_block_start', index: content.length - 1, content_block: { ...block } });
    open = block;
  };
  const delta = (block, d) => send('content_block_delta', { type: 'content_block_delta', index: index(block), delta: d });
  const thinking = (t) => {
    if (open?.type !== 'thinking') start({ type: 'thinking', thinking: '', signature: '' });
    open.thinking += t;
    delta(open, { type: 'thinking_delta', thinking: t });
  };
  const text = (t) => {
    if (open?.type !== 'text') start({ type: 'text', text: '' });
    open.text += t;
    delta(open, { type: 'text_delta', text: t });
  };
  const args = (call, json) => {
    call.args = true;
    call.json += json;
    delta(call.block, { type: 'input_json_delta', partial_json: json });
  };

  return {
    content,
    get error() { return error; },
    get stop() { return stop; },
    event(e) {
      switch (e.type) {
        case 'response.output_item.added': {
          const item = e.item ?? {};
          if (item.type === 'function_call') {
            const block = { type: 'tool_use', id: callId(item.call_id || `call_${randomUUID().replace(/-/g, '')}`), name: names.get(item.name) ?? item.name ?? '', input: {} };
            start(block);
            calls.set(item.id, { block, args: false, json: '' });
            calledTool = true;
          } else close();
          break;
        }
        case 'response.reasoning_summary_part.added':
          if (open?.type === 'thinking' && open.thinking) thinking('\n\n');
          break;
        case 'response.reasoning_summary_text.delta':
        case 'response.reasoning_text.delta':
          if (e.delta) thinking(e.delta);
          break;
        case 'response.output_text.delta':
          if (e.delta) { texted.add(e.item_id); text(e.delta); }
          break;
        case 'response.function_call_arguments.delta': {
          const call = calls.get(e.item_id);
          if (call && e.delta) args(call, e.delta);
          break;
        }
        case 'response.output_item.done': {
          const item = e.item ?? {};
          if (item.type === 'reasoning') {
            // The thinking block (empty when no summary came) carries the encrypted reasoning back next time.
            if (open?.type !== 'thinking') start({ type: 'thinking', thinking: '', signature: '' });
            if (item.encrypted_content) {
              open.signature = `${CODEX_SIG}${slug}:${item.encrypted_content}`;
              delta(open, { type: 'signature_delta', signature: open.signature });
            }
            close();
          } else if (item.type === 'message') {
            if (!texted.has(item.id)) {
              const all = (item.content ?? []).filter((c) => c.type === 'output_text').map((c) => c.text).join('');
              if (all) text(all);
            }
            close();
          } else if (item.type === 'function_call') {
            const call = calls.get(item.id);
            if (call) {
              if (!call.args) args(call, item.arguments || '{}');
              try { call.block.input = JSON.parse(call.json || '{}'); } catch { call.block.input = {}; }
              if (open === call.block) close();
            }
          }
          break;
        }
        case 'response.completed':
        case 'response.incomplete': {
          close();
          const r = e.response ?? {};
          const why = r.incomplete_details?.reason;
          const reason = calledTool ? 'tool_use' : why === 'max_output_tokens' ? 'max_tokens' : why === 'content_filter' ? 'refusal' : 'end_turn';
          stop = { reason, usage: codexUsage(r.usage) };
          send('message_delta', { type: 'message_delta', delta: { stop_reason: reason, stop_sequence: null }, usage: stop.usage });
          send('message_stop', { type: 'message_stop' });
          break;
        }
        case 'response.failed':
        case 'error': {
          const err = e.response?.error ?? e.error ?? e;
          error = { type: err.code === 'rate_limit_exceeded' || err.type === 'usage_limit_reached' ? 'rate_limit_error' : 'api_error', message: `Codex：${err.message || err.code || '请求失败'}` };
          break;
        }
      }
    },
  };
}

/** Each `data:` line of a server-sent event stream, parsed. */
async function* sseEvents(res) {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, '');
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try { yield JSON.parse(data); } catch {}
    }
  }
}

// --- The endpoint Claude Code calls

async function codexMessages(req, res, body, asked) {
  const slug = codexSlug(body.model);
  const effort = CODEX_EFFORTS.includes(asked) ? asked : (await codexModelList()).find((m) => m.slug === slug)?.default_reasoning_level;
  // One cache key per Claude Code session, so Codex's prompt cache carries over from call to call.
  const session = String(req.headers['x-claude-code-session-id'] ?? '') || (typeof body.metadata?.user_id === 'string' ? body.metadata.user_id : '');
  const cacheKey = session ? hash(session).slice(0, 32) : undefined;
  const c = toResponses(body, effort, cacheKey);
  // The last request as sent, to replay when a Codex turn misbehaves. Local only; overwritten each time.
  fs.writeFile(join(BASE_DIR, 'codex-last-request.json'), JSON.stringify(c.body, null, 2), () => {});
  log(`  ↳ codex ${slug} effort=${effort ?? '-'} items=${c.body.input.length} tools=${c.body.tools?.length ?? 0}`);

  const abort = new AbortController();
  res.on('close', () => { if (!res.writableEnded) abort.abort(); });
  // An error before the first byte keeps its HTTP status, so Claude Code retries a 429 or a 5xx as it would Anthropic's.
  const upstream = await codexFetch(`${CODEX_BASE}/responses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...(cacheKey && { session_id: cacheKey }) },
    body: JSON.stringify(c.body),
    signal: abort.signal,
  });
  const message = { id: `msg_${randomUUID().replace(/-/g, '')}`, type: 'message', role: 'assistant', model: body.model, stop_sequence: null };

  if (!body.stream) {
    const t = translator(c.names, c.slug, () => {});
    for await (const e of sseEvents(upstream)) t.event(e);
    if (t.error) throw new CodexError(t.error.type === 'rate_limit_error' ? 429 : 500, t.error.message, t.error.type);
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ...message, content: t.content, stop_reason: t.stop?.reason ?? 'end_turn', usage: t.stop?.usage ?? codexUsage() }));
  }

  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  keepAlive(res);
  // ACT: Codex reports usage only at the end; message_start carries zeros and message_delta the real numbers.
  sse(res, 'message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null, usage: codexUsage() } });
  const t = translator(c.names, c.slug, (event, data) => sse(res, event, data));
  try {
    for await (const e of sseEvents(upstream)) {
      t.event(e);
      if (t.error || t.stop) break;
    }
    if (t.error) sse(res, 'error', { type: 'error', error: t.error });
    else if (!t.stop) sse(res, 'error', { type: 'error', error: { type: 'api_error', message: 'Codex：回复没有完整返回' } });
  } catch (err) {
    if (!abort.signal.aborted) sse(res, 'error', { type: 'error', error: { type: 'api_error', message: `Codex：${err?.message || err}` } });
  }
  res.end();
}

// --- Gemini, on the Google account Gemini CLI is signed in with, run by Claude Code ---------------------------------
// A session whose model is `gemini:<slug>` starts Claude Code with geminiEnv: its model calls come to /gemini-anthropic,
// which answers Anthropic's Messages API with Google Code Assist's v1internal:streamGenerateContent endpoint.

const GEMINI_PREFIX = 'gemini:';
const GEMINI_SIG = 'gemini:';
const GEMINI_TOKEN = randomUUID(); // what Claude Code presents to /gemini-anthropic; new at every start
const GEMINI_BASE = 'https://cloudcode-pa.googleapis.com';
// Installed-app OAuth client from @google/gemini-cli (overridable via env or oauth_creds.json).
const GEMINI_CLIENT_ID = '681255809395-oo8ft2oprdrnp9e3aqf6av3hmdib135j.apps.googleusercontent.com';
const GEMINI_CLIENT_SECRET = ['GOCSPX', '4uHgMPm', '1o7Sk', 'geV6Cu5clXFsxl'].join('-');
const GEMINI_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high'];
const GEMINI_DEFAULT_MODELS = [
  ['gemini-3.1-pro-preview', 'Gemini 3.1 Pro Preview'],
  ['gemini-3-flash-preview', 'Gemini 3 Flash Preview'],
  ['gemini-2.5-pro', 'Gemini 2.5 Pro'],
  ['gemini-2.5-flash', 'Gemini 2.5 Flash'],
  ['gemini-2.5-flash-lite', 'Gemini 2.5 Flash Lite'],
];
const geminiAuthFile = () => process.env.GEMINI_OAUTH_CREDS || join(process.env.GEMINI_CLI_HOME || os.homedir(), '.gemini', 'oauth_creds.json');

function isGeminiModel(model) { return typeof model === 'string' && model.startsWith(GEMINI_PREFIX); }
const geminiSlug = (model) => (isGeminiModel(model) ? model.slice(GEMINI_PREFIX.length) : String(model ?? ''));

function geminiMajorVersion(slug) {
  const m = /^gemini(?:-live)?-(\d+)/i.exec(slug);
  return m ? Number.parseInt(m[1], 10) : undefined;
}

/** The environment of a Claude Code process whose model is Gemini: every model call, its aliases included, comes here. */
function geminiEnv(model, effort) {
  const env = { ...process.env };
  for (const k of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_MODEL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']) delete env[k];
  return {
    ...env,
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}/gemini-anthropic/${GEMINI_EFFORTS.includes(effort) ? effort : 'default'}`,
    ANTHROPIC_AUTH_TOKEN: GEMINI_TOKEN,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    ANTHROPIC_SMALL_FAST_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
}

class GeminiError extends Error {
  constructor(status, message, type) {
    super(message);
    this.status = status;
    this.type = type ?? (status === 400 ? 'invalid_request_error' : status === 401 ? 'authentication_error' : status === 403 ? 'permission_error'
      : status === 404 ? 'not_found_error' : status === 429 ? 'rate_limit_error' : status >= 500 ? 'overloaded_error' : 'api_error');
  }
}

// --- Gemini OAuth login & Code Assist project

function readGeminiAuth() {
  try { return JSON.parse(fs.readFileSync(geminiAuthFile(), 'utf8')); } catch { return null; }
}

let geminiRefreshing = null;
let geminiProjectCache = null;

async function refreshGemini(creds) {
  const clientId = process.env.GEMINI_OAUTH_CLIENT_ID || creds.client_id || GEMINI_CLIENT_ID;
  const clientSecret = process.env.GEMINI_OAUTH_CLIENT_SECRET || creds.client_secret || GEMINI_CLIENT_SECRET;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: creds.refresh_token,
      grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) throw new GeminiError(401, `Gemini 登录刷新失败（${res.status}），请在 Gemini CLI 中重新登录。`);
  const fresh = await res.json();
  const now = readGeminiAuth() ?? creds;
  const expiryDate = Date.now() + Number(fresh.expires_in || 3600) * 1000;
  const updated = {
    ...now,
    access_token: fresh.access_token,
    expiry_date: expiryDate,
    ...(fresh.id_token && { id_token: fresh.id_token }),
    ...(fresh.refresh_token && { refresh_token: fresh.refresh_token }),
    ...(fresh.scope && { scope: fresh.scope }),
    ...(fresh.token_type && { token_type: fresh.token_type }),
  };
  const file = geminiAuthFile();
  const tmp = `${file}.proxy-${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(updated, null, 2));
  fs.renameSync(tmp, file);
  log('Gemini 登录已刷新。');
  return { access: fresh.access_token };
}

/** A usable Google OAuth access token, refreshed when it has under five minutes left (or `force`, after a 401). */
async function geminiLogin(force = false) {
  const creds = readGeminiAuth();
  if (!creds?.access_token && !creds?.refresh_token) {
    throw new GeminiError(401, 'Gemini 未登录：请先运行 `gemini`（@google/gemini-cli）并用 Google 账号登录。');
  }
  if (!force && creds.access_token && Number(creds.expiry_date || 0) - Date.now() > 300_000) {
    return { access: creds.access_token };
  }
  if (!creds.refresh_token) throw new GeminiError(401, 'Gemini 登录已过期，请在 Gemini CLI 中重新登录。');
  geminiRefreshing ??= refreshGemini(creds).finally(() => { geminiRefreshing = null; });
  return geminiRefreshing;
}

const geminiHeaders = (login, extra = {}) => ({
  Authorization: `Bearer ${login.access}`,
  'User-Agent': 'GeminiCLI/0.34.0 (Windows; x86_64) toonflow-sub-proxy',
  'X-Goog-Api-Client': 'gl-node/22.0.0',
  ...extra,
});

async function geminiFetch(url, init) {
  let res = await fetch(url, { ...init, headers: geminiHeaders(await geminiLogin(), init.headers) });
  if (res.status === 401) {
    await res.body?.cancel();
    geminiProjectCache = null;
    res = await fetch(url, { ...init, headers: geminiHeaders(await geminiLogin(true), init.headers) });
  }
  if (res.ok) return res;
  const raw = await res.text().catch(() => '');
  let message = raw.slice(0, 2000) || res.statusText;
  try {
    const j = JSON.parse(raw);
    const err = Array.isArray(j) ? j[0]?.error : j.error;
    message = err?.message ?? message;
  } catch {}
  throw new GeminiError(res.status, `Gemini ${res.status}：${message}`);
}

const GEMINI_CLIENT_METADATA = {
  ideType: 'IDE_UNSPECIFIED',
  platform: 'PLATFORM_UNSPECIFIED',
  pluginType: 'GEMINI',
};

function extractProjectId(value) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (value && typeof value === 'object' && typeof value.id === 'string' && value.id.trim()) return value.id.trim();
  return '';
}

async function resolveGeminiProject() {
  const fromEnv = (process.env.GOOGLE_CLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT_ID || '').trim();
  if (fromEnv) return fromEnv;
  if (geminiProjectCache) return geminiProjectCache;

  const loadRes = await geminiFetch(`${GEMINI_BASE}/v1internal:loadCodeAssist`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ metadata: GEMINI_CLIENT_METADATA }),
    signal: AbortSignal.timeout(15_000),
  });
  const loaded = await loadRes.json();
  let project = extractProjectId(loaded.cloudaicompanionProject);

  if (!project && Array.isArray(loaded.allowedTiers) && loaded.allowedTiers.length) {
    const tier = loaded.allowedTiers.find((t) => t.isDefault) || loaded.allowedTiers[0];
    const tierId = tier?.id || 'free-tier';
    for (let i = 0; i < 10 && !project; i++) {
      const obRes = await geminiFetch(`${GEMINI_BASE}/v1internal:onboardUser`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ tierId, metadata: GEMINI_CLIENT_METADATA }),
        signal: AbortSignal.timeout(15_000),
      });
      const op = await obRes.json();
      project = extractProjectId(op.response?.cloudaicompanionProject);
      if (project || op.done) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  if (!project) throw new GeminiError(403, '无法获取 Gemini Code Assist 项目 ID，请确认已在 Gemini CLI 完成初始化或设置 GOOGLE_CLOUD_PROJECT。');
  geminiProjectCache = project;
  return project;
}

/**
 * Whether Gemini can really answer: signed in is not enough, Gemini CLI must also have set up its Code Assist project.
 * Success is kept; a failure is asked again after five minutes.
 */
let geminiCheck = null;
async function geminiReady() {
  if (!fs.existsSync(geminiAuthFile())) return { loggedIn: false, ready: false };
  if (geminiCheck && (geminiCheck.ready || Date.now() - geminiCheck.at < 300_000)) return geminiCheck;
  try {
    await Promise.race([resolveGeminiProject(), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 8000))]);
    geminiCheck = { at: Date.now(), loggedIn: true, ready: true };
  } catch (err) {
    geminiCheck = { at: Date.now(), loggedIn: true, ready: false, problem: String(err?.message || err) };
  }
  return geminiCheck;
}

// --- Gemini models

let geminiModelCache = null;

function formatGeminiDisplayName(id) {
  const preset = GEMINI_DEFAULT_MODELS.find(([m]) => m === id);
  if (preset) return preset[1];
  return id.split('-').map((p) => (p ? p[0].toUpperCase() + p.slice(1) : p)).join(' ');
}

/** Gemini models for this login (kept an hour); empty when Gemini CLI is not signed in. */
async function geminiModelList() {
  if (geminiModelCache && Date.now() - geminiModelCache.at < 3600_000) return geminiModelCache.list;
  const creds = readGeminiAuth();
  if (!creds?.access_token && !creds?.refresh_token) return [];
  const merged = new Map(GEMINI_DEFAULT_MODELS);
  try {
    const project = await resolveGeminiProject();
    const res = await geminiFetch(`${GEMINI_BASE}/v1internal:retrieveUserQuota`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ project }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json();
    for (const b of data.buckets ?? []) {
      const id = typeof b.modelId === 'string' ? b.modelId.trim() : '';
      if (!id || !id.startsWith('gemini-') || /image|tts|embedding|aqa/i.test(id)) continue;
      if (!merged.has(id)) merged.set(id, formatGeminiDisplayName(id));
    }
  } catch (err) {
    log(`! 读取 Gemini 配额模型列表失败，使用内置列表：${err?.message || err}`);
  }
  const list = [...merged.entries()];
  geminiModelCache = { at: Date.now(), list };
  return list;
}

// --- Anthropic request → Gemini Code Assist

const GEMINI_SCHEMA_META = new Set(['$schema', '$id', '$anchor', '$dynamicAnchor', '$vocabulary', '$comment', '$defs', 'definitions']);
const GEMINI_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function isValidGeminiSig(sig) {
  return typeof sig === 'string' && sig.length > 0 && sig.length % 4 === 0 && GEMINI_BASE64_RE.test(sig);
}

/** Gemini function names must start with a letter or underscore and stay within 64 chars. */
function toGeminiName(name) {
  if (/^[a-zA-Z_][\w.-]{0,63}$/.test(name)) return name;
  let clean = name.replace(/[^\w.-]/g, '_');
  if (!/^[a-zA-Z_]/.test(clean)) clean = `_${clean}`;
  return clean.length <= 64 ? clean : `${clean.slice(0, 55)}_${createHash('sha1').update(name).digest('hex').slice(0, 8)}`;
}

function geminiSchema(schema) {
  if (Array.isArray(schema)) return schema.map(geminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([key]) => !GEMINI_SCHEMA_META.has(key))
      .map(([key, value]) => [key, geminiSchema(value)]),
  );
}

function geminiParameters(schema) {
  const s = schema && typeof schema === 'object' ? geminiSchema(schema) : {};
  if (!s.type && !s.anyOf && !s.oneOf) s.type = 'object';
  if (s.type === 'object' && !s.properties) s.properties = {};
  return s;
}

function geminiInlinePart(b) {
  const src = b.source;
  if (src?.type === 'base64' && (b.type === 'image' || b.type === 'document')) {
    return { inlineData: { mimeType: src.media_type || (b.type === 'image' ? 'image/png' : 'application/pdf'), data: src.data } };
  }
  if (src?.type === 'text') return { text: src.data };
  return null;
}

// ACT: In-memory cache of functionCall thoughtSignatures by tool_use id (capped at 2000 entries),
// because Anthropic tool_use blocks carry no signature field.
const geminiSignatures = new Map();
function rememberGeminiSig(id, sig) {
  if (!id || !isValidGeminiSig(sig)) return;
  geminiSignatures.set(id, sig);
  if (geminiSignatures.size > 2000) geminiSignatures.delete(geminiSignatures.keys().next().value);
}

function buildGeminiThinkingConfig(slug, effort, thinkingBody) {
  const major = geminiMajorVersion(slug);
  const disabled = thinkingBody?.type === 'disabled' || effort === 'none';
  if (major !== undefined && major >= 3) {
    const isPro = /pro/i.test(slug);
    if (disabled) return isPro ? { thinkingLevel: 'LOW', includeThoughts: false } : { thinkingLevel: 'MINIMAL', includeThoughts: false };
    const map = { minimal: isPro ? 'LOW' : 'MINIMAL', low: 'LOW', medium: isPro ? 'HIGH' : 'MEDIUM', high: 'HIGH' };
    const thinkingLevel = map[effort];
    return { ...(thinkingLevel && { thinkingLevel }), includeThoughts: true };
  }
  // Gemini 2.5 series uses thinkingBudget.
  if (disabled) return /pro/i.test(slug) ? { thinkingBudget: 128, includeThoughts: false } : { thinkingBudget: 0, includeThoughts: false };
  const budgetMap = { minimal: 1024, low: 2048, medium: 8192, high: 24576 };
  const budget = budgetMap[effort] ?? (typeof thinkingBody?.budget_tokens === 'number' ? thinkingBody.budget_tokens : undefined);
  return { ...(budget !== undefined && { thinkingBudget: budget }), includeThoughts: true };
}

function toGeminiRequest(req, slug, effort, project) {
  const names = new Map(); // Gemini tool name → Claude Code's original name
  const callNames = new Map(); // tool_use id → Gemini tool name (needed for functionResponse.name)
  const major = geminiMajorVersion(slug);
  const isV3Plus = major !== undefined && major >= 3;

  const systemLines = (typeof req.system === 'string' ? [req.system] : Array.isArray(req.system) ? req.system.map((b) => b.text ?? '') : [])
    .filter((t) => t && !t.startsWith('x-anthropic-billing-header'));

  const contents = [];
  const pushContent = (role, parts) => {
    if (!parts.length) return;
    const prev = contents[contents.length - 1];
    if (prev && prev.role === role) prev.parts.push(...parts);
    else contents.push({ role, parts });
  };

  for (const m of req.messages ?? []) {
    const role = m.role === 'assistant' ? 'model' : 'user';
    const parts = [];
    const trailingUserParts = [];
    let pendingThoughtSig = null;

    for (const b of blocksOf(m.content)) {
      if (b.type === 'text') {
        if (b.text) parts.push({ text: b.text });
      } else if (b.type === 'image' || b.type === 'document') {
        const p = geminiInlinePart(b);
        if (p) parts.push(p);
      } else if (b.type === 'thinking' && role === 'model') {
        const sig = typeof b.signature === 'string' ? b.signature : '';
        const at = sig.indexOf(':', GEMINI_SIG.length);
        if (sig.startsWith(GEMINI_SIG) && at > 0 && sig.slice(GEMINI_SIG.length, at) === slug) {
          const rawSig = sig.slice(at + 1);
          if (isValidGeminiSig(rawSig)) {
            pendingThoughtSig = rawSig;
            parts.push({ thought: true, text: b.thinking || '', thoughtSignature: rawSig });
          }
        }
      } else if (b.type === 'tool_use' && role === 'model') {
        const gName = toGeminiName(b.name);
        const cid = callId(b.id);
        callNames.set(b.id, gName);
        const sig = geminiSignatures.get(b.id) ?? geminiSignatures.get(cid) ?? pendingThoughtSig;
        pendingThoughtSig = null;
        parts.push({
          functionCall: {
            name: gName,
            args: b.input && typeof b.input === 'object' ? b.input : {},
            ...(isV3Plus && { id: cid }),
          },
          ...(sig && { thoughtSignature: sig }),
        });
      } else if (b.type === 'tool_result' && role === 'user') {
        const content = blocksOf(b.content);
        const text = content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
        const media = content.filter((c) => c.type !== 'text').map(geminiInlinePart).filter(Boolean);
        const cid = callId(b.tool_use_id);
        const gName = callNames.get(b.tool_use_id) ?? 'unknown_tool';
        const value = text || (media.length ? '(see attached media)' : (b.is_error ? 'Error' : ''));
        parts.push({
          functionResponse: {
            name: gName,
            response: b.is_error ? { error: value } : { output: value },
            ...(isV3Plus && { id: cid }),
            ...(isV3Plus && media.length && { parts: media }),
          },
        });
        if (!isV3Plus && media.length) trailingUserParts.push(...media);
      }
    }
    pushContent(role, parts);
    if (trailingUserParts.length) pushContent('user', trailingUserParts);
  }

  const functionDeclarations = [];
  for (const t of req.tools ?? []) {
    if (!t || !t.input_schema || t.name === 'DeferredToolPlaceholder' || t.type?.startsWith?.('web_')) continue;
    const gName = toGeminiName(t.name);
    names.set(gName, t.name);
    functionDeclarations.push({
      name: gName,
      description: t.description ?? '',
      parametersJsonSchema: geminiParameters(t.input_schema),
    });
  }

  let toolConfig;
  if (functionDeclarations.length && req.tool_choice) {
    const tc = req.tool_choice;
    if (tc.type === 'none') toolConfig = { functionCallingConfig: { mode: 'NONE' } };
    else if (tc.type === 'any') toolConfig = { functionCallingConfig: { mode: 'ANY' } };
    else if (tc.type === 'tool' && tc.name) {
      const gName = toGeminiName(tc.name);
      if (names.has(gName)) toolConfig = { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: [gName] } };
    } else toolConfig = { functionCallingConfig: { mode: 'AUTO' } };
  }

  const generationConfig = {
    ...(typeof req.max_tokens === 'number' && { maxOutputTokens: req.max_tokens }),
    ...(typeof req.temperature === 'number' && { temperature: req.temperature }),
    ...(typeof req.top_p === 'number' && { topP: req.top_p }),
    ...(typeof req.top_k === 'number' && { topK: req.top_k }),
    ...(Array.isArray(req.stop_sequences) && req.stop_sequences.length && { stopSequences: req.stop_sequences }),
    thinkingConfig: buildGeminiThinkingConfig(slug, effort, req.thinking),
  };

  return {
    slug,
    names,
    body: {
      model: slug,
      project,
      user_prompt_id: randomUUID(),
      request: {
        contents,
        ...(systemLines.length && { systemInstruction: { role: 'user', parts: systemLines.map((text) => ({ text })) } }),
        ...(functionDeclarations.length && { tools: [{ functionDeclarations }] }),
        ...(toolConfig && { toolConfig }),
        generationConfig,
      },
    },
  };
}

// --- Gemini SSE events → Anthropic message and events

const geminiUsage = (u) => {
  const cached = u?.cachedContentTokenCount ?? 0;
  return {
    input_tokens: Math.max(0, (u?.promptTokenCount ?? 0) - cached),
    cache_read_input_tokens: cached,
    cache_creation_input_tokens: 0,
    output_tokens: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0),
  };
};

function geminiTranslator(names, slug, send) {
  const content = [];
  let open = null;
  let calledTool = false;
  let finishReason = null;
  let usage = geminiUsage();
  let error = null;

  const index = (block) => content.indexOf(block);
  const close = () => {
    if (open) send('content_block_stop', { type: 'content_block_stop', index: index(open) });
    open = null;
  };
  const start = (block) => {
    close();
    content.push(block);
    send('content_block_start', { type: 'content_block_start', index: content.length - 1, content_block: { ...block } });
    open = block;
  };
  const delta = (block, d) => send('content_block_delta', { type: 'content_block_delta', index: index(block), delta: d });

  return {
    content,
    get error() { return error; },
    chunk(raw) {
      if (raw?.error) {
        error = { type: raw.error.code === 429 ? 'rate_limit_error' : 'api_error', message: `Gemini：${raw.error.message || '请求失败'}` };
        return;
      }
      const res = raw?.response ?? raw;
      if (res?.usageMetadata) usage = geminiUsage(res.usageMetadata);
      const cand = res?.candidates?.[0];
      if (!cand) return;
      if (cand.finishReason) finishReason = cand.finishReason;

      for (const part of cand.content?.parts ?? []) {
        if (part.thought === true) {
          if (open?.type !== 'thinking') start({ type: 'thinking', thinking: '', signature: '' });
          if (part.text) {
            open.thinking += part.text;
            delta(open, { type: 'thinking_delta', thinking: part.text });
          }
          if (isValidGeminiSig(part.thoughtSignature)) {
            open.signature = `${GEMINI_SIG}${slug}:${part.thoughtSignature}`;
            delta(open, { type: 'signature_delta', signature: open.signature });
          }
        } else if (part.functionCall) {
          const fc = part.functionCall;
          const id = callId(fc.id || `call_${randomUUID().replace(/-/g, '')}`);
          const name = names.get(fc.name) ?? fc.name ?? '';
          const argsObj = fc.args && typeof fc.args === 'object' ? fc.args : {};
          if (isValidGeminiSig(part.thoughtSignature)) rememberGeminiSig(id, part.thoughtSignature);
          const block = { type: 'tool_use', id, name, input: argsObj };
          start({ type: 'tool_use', id, name, input: {} });
          content[content.length - 1] = block;
          open = block;
          delta(block, { type: 'input_json_delta', partial_json: JSON.stringify(argsObj) });
          close();
          calledTool = true;
        } else if (typeof part.text === 'string' && part.text.length > 0) {
          if (open?.type !== 'text') start({ type: 'text', text: '' });
          open.text += part.text;
          delta(open, { type: 'text_delta', text: part.text });
        }
      }
    },
    finish() {
      close();
      const reason = calledTool ? 'tool_use'
        : finishReason === 'MAX_TOKENS' ? 'max_tokens'
          : ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'].includes(finishReason) ? 'refusal'
            : 'end_turn';
      send('message_delta', { type: 'message_delta', delta: { stop_reason: reason, stop_sequence: null }, usage });
      send('message_stop', { type: 'message_stop' });
      return { reason, usage };
    },
  };
}

// --- The /gemini-anthropic endpoint Claude Code calls

async function geminiMessages(req, res, body, asked) {
  const slug = geminiSlug(body.model);
  const effort = GEMINI_EFFORTS.includes(asked) ? asked : undefined;
  const project = await resolveGeminiProject();
  const g = toGeminiRequest(body, slug, effort, project);
  fs.writeFile(join(BASE_DIR, 'gemini-last-request.json'), JSON.stringify(g.body, null, 2), () => {});
  log(`  ↳ gemini ${slug} effort=${effort ?? '-'} contents=${g.body.request.contents.length} tools=${g.body.request.tools?.[0]?.functionDeclarations?.length ?? 0}`);

  const abort = new AbortController();
  res.on('close', () => { if (!res.writableEnded) abort.abort(); });
  const upstream = await geminiFetch(`${GEMINI_BASE}/v1internal:streamGenerateContent?alt=sse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(g.body),
    signal: abort.signal,
  });
  const message = { id: `msg_${randomUUID().replace(/-/g, '')}`, type: 'message', role: 'assistant', model: body.model, stop_sequence: null };

  if (!body.stream) {
    const t = geminiTranslator(g.names, g.slug, () => {});
    for await (const e of sseEvents(upstream)) {
      t.chunk(e);
      if (t.error) break;
    }
    if (t.error) throw new GeminiError(t.error.type === 'rate_limit_error' ? 429 : 500, t.error.message, t.error.type);
    const stop = t.finish();
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ...message, content: t.content, stop_reason: stop.reason, usage: stop.usage }));
  }

  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  keepAlive(res);
  sse(res, 'message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null, usage: geminiUsage() } });
  const t = geminiTranslator(g.names, g.slug, (event, data) => sse(res, event, data));
  try {
    for await (const e of sseEvents(upstream)) {
      t.chunk(e);
      if (t.error) break;
    }
    if (t.error) sse(res, 'error', { type: 'error', error: t.error });
    else t.finish();
  } catch (err) {
    if (!abort.signal.aborted) sse(res, 'error', { type: 'error', error: { type: 'api_error', message: `Gemini：${err?.message || err}` } });
  }
  res.end();
}

// --- Antigravity (agy), on the Google AI Pro / Ultra plan --------------------------------------------------------------
// A model `agy:<slug>` is not run by Claude Code: Google's own CLI runs it, through its Agent Client Protocol server
// (`agy acp`, JSON-RPC over stdio). One such process serves every agy conversation; each conversation is one ACP session,
// matched to requests the way Claude sessions are (signatures of the messages seen).
//
// The caller's tools reach agy as an MCP server over HTTP, served here at /agy-mcp/<key>. agy asks before every tool
// (session/request_permission): one of the caller's is allowed and goes back to the caller at once as a tool_use, while
// agy's call into /agy-mcp waits for the result the caller's next request carries. agy's own tools (commands, files,
// browser) are refused: the caller's agent is the one that acts. (Tried 2026-11-23: a tool held 150 s is no problem.)
// A model listed once per effort (`gemini-4-neon-high`) shows once; the request's effort picks the variant.

const AGY_PREFIX = 'agy:';
const AGY_EAGER_BUDGET_CHARS = 45000; // always-loaded tools stay under this, the largest go lazy (see agyToolServer)
const AGY_MCP_PREFIX = `mcp_${MCP_NAME}_`; // how agy names the caller's tools in its permission requests
const AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const AGY_DEFAULT_LEVEL = ['high', 'xhigh', 'medium', 'max', 'low'];
const AGY_LEVEL = /\s*\((low|medium|high|xhigh|max)\)\s*$/i;
const AGY_WORKDIR = join(os.tmpdir(), 'toonflow-agy'); // an empty folder: agy works nowhere real
// agy's own tools cannot be taken away for a session's MCP tools to stay: a custom agent with `tools: []` or
// `excludeDefaultComponents` no longer sees the session's MCP servers (only the global ones), and a `permissions.deny`
// in --settings was not applied (tried 2026-11-24). So they stay, are refused when asked for, and a turn that a refusal
// ended with nothing said is prompted once more (AGY_NUDGES): refused, agy stops rather than trying something else.
const AGY_NUDGES = 2;
const AGY_NOTE = `\n\n---\n（运行说明：你在 Antigravity 里运行，但替 Toonflow 工作。能用的工具只有名为 ${MCP_NAME} 的 MCP 服务器提供的工具（对应原工具名）；Antigravity 自带的命令行（run_command）、读写文件、grep、搜索、浏览器、子代理等工具在这里都不可用，调用会被拒绝，不要用（例外：工具结果里的图片被存成“Resource offloaded to file:///…”时，可以用查看文件工具打开那个图片文件看图；${MCP_NAME} 里标为按需加载（lazy-loaded）的工具，先用查看文件工具读它在 mcp 目录下的 <工具名>.json 看参数，再用 call_mcp_tool 调用）；要查找或读取 Toonflow 里的东西，用 ${MCP_NAME} 的工具。如果此前的对话以文字记录给出，它在 <conversation_history> 里，其中“[调用工具 …]”和“[工具结果 …]”只是已经发生过的记录：需要用工具时直接调用工具，不要用文字模仿。）`;

// ACT: agy does not show the model an image in an MCP tool result above ~8 KB (a real video frame is 20–50 KB): it saves
// it as brain/<session>/.system_generated/steps/<n>/media_<k>.<ext> and the model reads only "[Resource offloaded to
// file:///…]". Opening that file with agy's own file viewer needs no permission (tried 2026-11-29), but AGY_NOTE forbids
// agy's file tools, so the model said it could not see the picture. Each image result tells it this one viewer is allowed.
const AGY_IMAGE_NOTE = '\n（看图说明：上面的图片如果显示为“Resource offloaded to file:///…”，说明 Antigravity 把图片存成了文件。请用你自带的查看文件工具（view_file）逐个打开这些 file:/// 路径来看图——只限这些被存出来的图片文件，这是允许的；看过实际画面后再回答，不要只凭文字推测。）';

function isAgyModel(model) { return typeof model === 'string' && model.startsWith(AGY_PREFIX); }

/** agy.exe: AGY_PATH, PATH, the user PATH in the registry (the installer adds its folder there), the installer's folder. */
function findAgy() {
  const exe = process.platform === 'win32' ? 'agy.exe' : 'agy';
  if (process.env.AGY_PATH && fs.existsSync(process.env.AGY_PATH)) return process.env.AGY_PATH;
  const dirs = (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':');
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', 'Path'], { encoding: 'utf8', windowsHide: true });
      const value = /Path\s+REG_(?:EXPAND_)?SZ\s+(.*)/i.exec(out)?.[1] ?? '';
      dirs.push(...value.split(';').map((d) => d.replace(/%([^%]+)%/g, (_, v) => process.env[v] ?? '')));
    } catch {}
    if (process.env.LOCALAPPDATA) dirs.push(join(process.env.LOCALAPPDATA, 'agy', 'bin'));
  } else dirs.push(join(os.homedir(), '.local', 'bin'));
  for (const d of dirs) if (d && fs.existsSync(join(d, exe))) return join(d, exe);
  return null;
}
let agyBin;
// Not found is not remembered: Antigravity installed while the proxy runs is picked up on the next call.
const agyPath = () => agyBin || (agyBin = findAgy());

let agyModelCache = null;

/** `agy models`, one row per model (its effort variants folded in); empty when agy is missing or not signed in. */
async function agyModelList() {
  if (agyModelCache && Date.now() - agyModelCache.at < 3600_000) return agyModelCache.list;
  const bin = agyPath();
  if (!bin) return [];
  const out = await new Promise((resolve) => {
    const child = spawn(bin, ['models'], { windowsHide: true });
    let text = '';
    child.stdout.on('data', (d) => (text += d));
    child.on('error', () => resolve(''));
    child.on('close', () => resolve(text));
    setTimeout(() => child.kill(), 30_000).unref();
  });
  const found = new Map();
  for (const line of out.split(/\r?\n/)) {
    const [slug, name] = line.split('\t').map((p) => p?.trim() ?? '');
    if (!slug || !name) continue;
    const level = AGY_LEVEL.exec(name)?.[1]?.toLowerCase();
    const suffixed = !!level && slug.toLowerCase().endsWith(`-${level}`);
    const base = suffixed ? slug.slice(0, -level.length - 1) : slug;
    const entry = found.get(base) ?? { name: suffixed ? name.replace(AGY_LEVEL, '') : name, levels: [] };
    if (suffixed && !entry.levels.includes(level)) entry.levels.push(level);
    found.set(base, entry);
  }
  const list = [...found].map(([slug, m]) => ({ slug, name: m.name, levels: m.levels }));
  if (list.length) agyModelCache = { at: Date.now(), list };
  else log('! 读取 Antigravity 模型列表失败：agy 没装或没登录（运行一次 agy 登录）。');
  return list;
}

/** The slug agy runs: the variant the effort names, else the first of high, xhigh, medium… the model has. */
async function agySlug(model, effort) {
  const slug = model.slice(AGY_PREFIX.length);
  const levels = (await agyModelList()).find((m) => m.slug === slug)?.levels;
  if (!levels?.length) return slug;
  return `${slug}-${AGY_EFFORTS.includes(effort) && levels.includes(effort) ? effort : AGY_DEFAULT_LEVEL.find((l) => levels.includes(l)) ?? levels[0]}`;
}

// --- The ACP process

const AGY_CRED_TARGET = 'gemini:antigravity';
const AGY_ACCOUNT_CACHE_MS = (() => {
  const n = Number(process.env.AGY_ACCOUNT_CACHE_MS);
  return Number.isFinite(n) && n >= 0 ? n : 3000;
})();
const AGY_IDLE_MS = (() => {
  const n = Number(process.env.AGY_IDLE_MS);
  return Number.isFinite(n) && n > 0 ? n : 5 * 60 * 1000;
})();

// Read-only lookup of agy's active Google account from Windows Credential Manager (never writes).
const AGY_CRED_READ_PS = `
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class AgyCredRead {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredRead(string target, uint type, uint flags, out IntPtr credPtr);
  [DllImport("advapi32.dll")]
  public static extern void CredFree(IntPtr credPtr);
  public static byte[] Read(string target) {
    IntPtr ptr;
    if (!CredRead(target, 1, 0, out ptr)) return null;
    try {
      var c = Marshal.PtrToStructure<CREDENTIAL>(ptr);
      var bytes = new byte[c.CredentialBlobSize];
      if (c.CredentialBlobSize > 0) Marshal.Copy(c.CredentialBlob, bytes, 0, (int)c.CredentialBlobSize);
      return bytes;
    } finally { CredFree(ptr); }
  }
}
"@
$bytes = [AgyCredRead]::Read("${AGY_CRED_TARGET}")
if ($null -eq $bytes -or $bytes.Length -eq 0) { Write-Output ""; exit 0 }
try {
  $obj = [System.Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
  if ($obj.id_token_email) { Write-Output ([string]$obj.id_token_email) }
} catch {}
`;
const AGY_CRED_READ_ENCODED = Buffer.from(AGY_CRED_READ_PS, 'utf16le').toString('base64');

let agyAccountCache = null; // { at, email } — lowercased email, or null when no entry/email
let agyAccountInflight = null;

/** Reads the active agy email from CredMan (lowercased), null when absent, or undefined on failure/non-Windows. */
async function readAgyAccount(force = false) {
  if (process.platform !== 'win32') return undefined;
  if (!force && agyAccountCache && Date.now() - agyAccountCache.at < AGY_ACCOUNT_CACHE_MS) return agyAccountCache.email;
  if (agyAccountInflight) return agyAccountInflight;
  agyAccountInflight = new Promise((resolve) => {
    const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', AGY_CRED_READ_ENCODED], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out = [];
    const timer = setTimeout(() => child.kill(), 10_000);
    timer.unref();
    child.stdout.on('data', (d) => out.push(d));
    child.on('error', () => { clearTimeout(timer); resolve(undefined); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return resolve(undefined);
      const email = Buffer.concat(out).toString('utf8').trim().toLowerCase() || null;
      agyAccountCache = { at: Date.now(), email };
      resolve(email);
    });
    child.stdin.end();
  }).finally(() => { agyAccountInflight = null; });
  return agyAccountInflight;
}

let acp = null; // { child, account, closed, stopping, gone, finishGone, request, respond, fail }
let acpIdleTimer = null;
let acpLock = Promise.resolve();
let agyActiveRequests = 0;
const agyIdleWaiters = [];
const agySessionsById = new Map(); // ACP session id → session

function withAcpLock(fn) {
  const next = acpLock.then(fn, fn);
  acpLock = next.catch(() => {});
  return next;
}

function clearAcpIdle() {
  if (acpIdleTimer) { clearTimeout(acpIdleTimer); acpIdleTimer = null; }
}

function scheduleAcpIdle() {
  clearAcpIdle();
  if (!acp || agyActiveRequests > 0) return;
  acpIdleTimer = setTimeout(() => {
    acpIdleTimer = null;
    if (!acp || agyActiveRequests > 0) return;
    const target = acp;
    log(`agy idle for ${Math.round(AGY_IDLE_MS / 1000)}s, stopping process`);
    withAcpLock(() => (acp === target && agyActiveRequests === 0 ? stopAcp(target, 'agy stopped after idle timeout') : undefined));
  }, AGY_IDLE_MS);
  acpIdleTimer.unref();
}

function waitAgyRequestsIdle(timeoutMs = 120_000) {
  if (agyActiveRequests === 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onIdle = () => { clearTimeout(timer); resolve(true); };
    const timer = setTimeout(() => {
      const i = agyIdleWaiters.indexOf(onIdle);
      if (i >= 0) agyIdleWaiters.splice(i, 1);
      resolve(false);
    }, timeoutMs);
    timer.unref();
    agyIdleWaiters.push(onIdle);
  });
}

function startAcp(account) {
  const bin = agyPath();
  if (!bin) throw new Error('没有找到 Antigravity CLI（agy）：先安装并运行一次 agy 登录，或设置 AGY_PATH。');
  fs.mkdirSync(AGY_WORKDIR, { recursive: true });
  fs.rmSync(join(AGY_WORKDIR, '.agents'), { recursive: true, force: true }); // a custom agent tried before (see AGY_NUDGES)
  const child = spawn(bin, ['acp'], { cwd: AGY_WORKDIR, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  let nextId = 0;
  let resolveClosed;
  const closed = new Promise((r) => { resolveClosed = r; });
  const write = (m) => { if (!child.stdin.destroyed) child.stdin.write(`${JSON.stringify(m)}\n`); };
  const self = {
    child,
    account,
    closed,
    stopping: false,
    gone: false,
    request: (method, params) => new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      write({ jsonrpc: '2.0', id, method, params });
    }),
    respond: (id, result) => write({ jsonrpc: '2.0', id, result }),
    fail: (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } }),
  };
  child.stderr.on('data', (d) => process.stderr.write(`[agy] ${d}`));
  createInterface({ input: child.stdout }).on('line', (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m.id != null && !m.method) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p?.reject(new Error(m.error.message || JSON.stringify(m.error)));
      else p?.resolve(m.result);
      return;
    }
    const session = agySessionsById.get(m.params?.sessionId);
    if (m.method === 'session/update') return session && onAgyUpdate(session, m.params.update);
    if (m.method === 'session/request_permission') return onAgyPermission(self, session, m.id, m.params);
    if (m.id != null) self.fail(m.id, -32601, `Not supported: ${m.method}`);
  });
  const finishGone = (why) => {
    if (self.gone) return;
    self.gone = true;
    resolveClosed();
    if (acp === self) { acp = null; clearAcpIdle(); }
    for (const p of pending.values()) p.reject(new Error(why));
    pending.clear();
    for (const s of [...agySessions]) {
      if (s.client !== self) continue;
      failAgyTurn(s, 502, why);
      closeAgySession(s, true);
    }
  };
  self.finishGone = finishGone;
  child.on('error', (e) => finishGone(`agy 启动失败：${e.message}`));
  child.on('close', (code) => finishGone(`agy 进程已退出（${code}）`));
  return self;
}

async function stopAcp(target, why) {
  if (!target || target.gone) return;
  clearAcpIdle();
  target.stopping = true;
  if (acp === target) acp = null;
  for (const s of [...agySessions]) {
    if (s.client !== target) continue;
    failAgyTurn(s, 502, why);
    closeAgySession(s, true);
  }
  try { target.child.stdin.end(); } catch {}
  let waitTimer;
  const exited = await Promise.race([
    target.closed.then(() => true),
    new Promise((r) => { waitTimer = setTimeout(() => r(false), 1500); waitTimer.unref(); }),
  ]);
  clearTimeout(waitTimer);
  if (!exited && !target.gone) {
    try { target.child.kill(); } catch {}
    let killTimer;
    await Promise.race([
      target.closed,
      new Promise((r) => { killTimer = setTimeout(r, 2000); killTimer.unref(); }),
    ]);
    clearTimeout(killTimer);
  }
  target.finishGone(why);
}

/** Acquires the active ACP client, restarting it if CredMan switched accounts, and holds an active-request lease. */
function acquireAgyClient() {
  return withAcpLock(async () => {
    const current = await readAgyAccount();
    if (acp) {
      if (acp.account === undefined && current !== undefined) acp.account = current;
      else if (current !== undefined && acp.account !== undefined && current !== acp.account) {
        log(`agy account changed (${acp.account ?? 'none'} -> ${current ?? 'none'}), restarting agy`);
        if (agyActiveRequests > 0) await waitAgyRequestsIdle();
        if (acp) await stopAcp(acp, 'agy restarted after account switch');
        agyModelCache = null;
      }
    }
    if (!acp) {
      const account = current !== undefined ? current : await readAgyAccount();
      const mine = startAcp(account);
      acp = mine;
      log(`agy started (${account ?? 'unknown account'}, pid=${mine.child.pid})`);
      try {
        await mine.request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
        await sweepAgyArchives(mine).catch((e) => log(`! 清理 agy 旧存档失败：${e.message}`));
      } catch (e) {
        await stopAcp(mine, e.message);
        throw e;
      }
    }
    clearAcpIdle();
    agyActiveRequests++;
    return acp;
  });
}

function releaseAgyClient() {
  agyActiveRequests = Math.max(0, agyActiveRequests - 1);
  if (agyActiveRequests === 0) {
    while (agyIdleWaiters.length) agyIdleWaiters.shift()();
    scheduleAcpIdle();
  }
}

process.on('exit', () => { try { acp?.child?.kill(); } catch {} });

// --- Resuming after a restart, and keeping agy's archives in check
// agy keeps every session on disk (~/.gemini/antigravity-cli: conversations/<id>.db, brain/<id>/, annotations/<id>.pbtxt;
// seen 2026-11-28: 160 sessions, 343 MB in five days) and `session/resume` brings one back in a new agy process, without
// replaying it (tried 2026-11-28). So each kept conversation is noted in agy-sessions.json: its key, its agy session, the
// number of messages it has seen and one hash over their signatures, a few hundred bytes whatever its length. A request
// no open session fits is first tried against those notes; only when none fits does a new session get the transcript.
// Notes last AGY_KEEP_DAYS and at most AGY_KEEP; a session that loses its note, and every one-off call, has its archive
// deleted. agy's own conversation_summaries.db is left alone (agy's database, shared with agy used by hand): it keeps a
// small row per deleted session. Only sessions this proxy made are ever deleted (its notes, or cwd = AGY_WORKDIR).
//   claude-sub-proxy.exe --agy-resume <session id>   the next new agy conversation resumes that session instead,
//   taking everything before the request's last user message as already said (once; for a session from before notes).

const AGY_STATE_FILE = join(BASE_DIR, 'agy-sessions.json');
const AGY_DATA_DIR = process.env.AGY_DATA_DIR || join(os.homedir(), '.gemini', 'antigravity-cli');
const AGY_KEEP = 20;
const AGY_KEEP_DAYS = 7;
const AGY_KEEP_MS = AGY_KEEP_DAYS * 24 * 3600_000;
const prefixDigest = (signatures, count) => hash(signatures.slice(0, count).join('\n'));

function readAgyState() {
  try {
    const s = JSON.parse(fs.readFileSync(AGY_STATE_FILE, 'utf8'));
    return { sessions: Array.isArray(s.sessions) ? s.sessions : [], trash: Array.isArray(s.trash) ? s.trash : [], pin: s.pin ?? null };
  } catch { return { sessions: [], trash: [], pin: null }; }
}

function writeAgyState(state) {
  const tmp = `${AGY_STATE_FILE}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(state, null, 1)); fs.renameSync(tmp, AGY_STATE_FILE); } catch (e) { log(`! 写 agy-sessions.json 失败：${e.message}`); }
}

const agyOpen = (acpId) => [...agySessions].some((s) => s.acpId === acpId && !s.closed);

/** Deletes one session's archive; false when a file is still held (agy has it open), to be tried again later. */
function deleteAgyArchive(acpId) {
  if (!/^[\w-]+$/.test(acpId ?? '')) return true;
  const paths = [join(AGY_DATA_DIR, 'conversations', `${acpId}.db`), join(AGY_DATA_DIR, 'conversations', `${acpId}.db-wal`), join(AGY_DATA_DIR, 'conversations', `${acpId}.db-shm`), join(AGY_DATA_DIR, 'brain', acpId), join(AGY_DATA_DIR, 'annotations', `${acpId}.pbtxt`)];
  let ok = true;
  for (const p of paths) {
    try { fs.rmSync(p, { recursive: true, force: true }); } catch { ok = false; }
  }
  return ok;
}

/** Drops expired and surplus notes; their sessions, and the trash, are deleted when no open session holds them. */
function pruneAgyState(state) {
  const now = Date.now();
  const fresh = state.sessions.filter((r) => now - r.savedAt < AGY_KEEP_MS).sort((a, b) => b.savedAt - a.savedAt);
  const kept = fresh.slice(0, AGY_KEEP);
  const keptIds = new Set(kept.map((r) => r.acpId));
  const dropped = state.sessions.map((r) => r.acpId).filter((id) => !keptIds.has(id));
  const trash = [];
  for (const id of new Set([...state.trash, ...dropped])) {
    if (keptIds.has(id)) continue;
    if (agyOpen(id) || !deleteAgyArchive(id)) trash.push(id);
    else log(`  ↳ 已删除 agy 旧存档 ${id}`);
  }
  return { sessions: kept, trash, pin: state.pin };
}

/** Notes where a kept conversation stands after a reply that ended its turn. */
function noteAgySession(session) {
  if (!session.keep || !session.acpId) return;
  const state = readAgyState();
  state.sessions = state.sessions.filter((r) => r.acpId !== session.acpId);
  state.sessions.push({ key: session.key, acpId: session.acpId, mcpKey: session.mcpKey, count: session.history.length, digest: prefixDigest(session.history, session.history.length), savedAt: Date.now() });
  writeAgyState(pruneAgyState(state));
}

/** A one-off call's session: closed, then its archive goes (or waits in the trash while agy still holds it). */
function discardAgyArchive(acpId) {
  if (!acpId) return;
  const state = readAgyState();
  state.trash = [...new Set([...state.trash, acpId])];
  setTimeout(() => writeAgyState(pruneAgyState(readAgyState())), 2000).unref();
  writeAgyState(state);
}

/** Once per agy process, before it opens any session: the trash, expired notes, and this proxy's sessions nobody notes. */
async function sweepAgyArchives(client) {
  const state = pruneAgyState(readAgyState());
  const noted = new Set(state.sessions.map((r) => r.acpId));
  if (state.pin?.acpId) noted.add(state.pin.acpId);
  let cursor;
  let removed = 0;
  for (let page = 0; page < 50; page++) {
    const r = await client.request('session/list', cursor ? { cursor } : {});
    for (const s of r?.sessions ?? []) {
      if (!/[\\/]toonflow-agy[\\/]?$/i.test(s.cwd ?? '') || noted.has(s.sessionId)) continue;
      // A session agy dates 0001-01-01 is as old as its file.
      let updated = Date.parse(s.updatedAt ?? '');
      if (!(updated > 0)) { try { updated = fs.statSync(join(AGY_DATA_DIR, 'conversations', `${s.sessionId}.db`)).mtimeMs; } catch { continue; } }
      if (Date.now() - updated < AGY_KEEP_MS) continue;
      if (deleteAgyArchive(s.sessionId)) removed++;
    }
    cursor = r?.nextCursor;
    if (!cursor) break;
  }
  writeAgyState(state);
  if (removed) log(`  ↳ 已删除 ${removed} 个超过 ${AGY_KEEP_DAYS} 天、没有记录的 agy 旧存档`);
}

/** A noted (or pinned) session this request carries on, as { record, count }; undefined when there is none. */
function findAgyResume(key, signatures, messages, tools, stream) {
  if (!stream || !tools.length) return undefined;
  const state = readAgyState();
  const fits = (count) => count > 0 && count < signatures.length && !!continuation({ history: signatures.slice(0, count), awaiting: new Set(), turn: null }, signatures, messages);
  const record = state.sessions
    .filter((r) => r.key === key && !agyOpen(r.acpId) && r.count < signatures.length && r.digest === prefixDigest(signatures, r.count) && fits(r.count))
    .sort((a, b) => b.count - a.count)[0];
  if (record) return { record, count: record.count };
  if (state.pin?.acpId && !agyOpen(state.pin.acpId)) {
    const pin = state.pin;
    state.pin = null;
    writeAgyState(state);
    // Everything before the trailing user messages counts as said; a tool result among them would leave agy waiting.
    let count = messages.length;
    while (count > 0 && messages[count - 1].role === 'user') count--;
    if (fits(count)) return { record: { key, acpId: pin.acpId, mcpKey: pin.mcpKey ?? randomUUID() }, count, pinned: true };
    log(`! 指定接回的 agy 会话 ${pin.acpId} 对不上这个请求（最新一条不是普通的用户消息），已作废。`);
  }
  return undefined;
}

/** Brings a noted session back in this agy process, at the same MCP address; throws when agy cannot. */
async function resumeAgySession({ record, count }, body, tools, signatures, client) {
  const effort = body.thinking?.type === 'disabled' ? 'low' : body.output_config?.effort;
  const session = {
    client, key: record.key, keep: true, tools, acpId: record.acpId, mcpKey: record.mcpKey, slug: await agySlug(body.model, effort), history: signatures.slice(0, count), results: new Map(), awaiting: new Set(), calls: [],
    turn: null, prompting: false, closed: false, idleTimer: undefined, usedAt: Date.now(),
  };
  agyByKey.set(session.mcpKey, session);
  agySessions.add(session);
  agySessionsById.set(session.acpId, session);
  try {
    await client.request('session/resume', {
      sessionId: session.acpId,
      cwd: AGY_WORKDIR,
      mcpServers: [{ type: 'http', name: MCP_NAME, url: `http://127.0.0.1:${PORT}/agy-mcp/${session.mcpKey}`, headers: [] }],
      _meta: { antigravity: { systemPrompt: { append: systemText(body.system) + AGY_NOTE } } },
    });
    await client.request('session/set_model', { sessionId: session.acpId, modelId: session.slug });
  } catch (e) {
    // Not closed through closeAgySession: that would send session/close for a session agy never resumed.
    session.closed = true;
    agySessions.delete(session);
    agySessionsById.delete(session.acpId);
    agyByKey.delete(session.mcpKey);
    throw e;
  }
  for (const old of [...agySessions].filter((s) => !s.turn && s !== session).sort((a, b) => a.usedAt - b.usedAt).slice(0, Math.max(0, agySessions.size - MAX_SESSIONS))) closeAgySession(old);
  return session;
}

if (process.argv.includes('--agy-resume')) {
  const acpId = process.argv[process.argv.indexOf('--agy-resume') + 1];
  if (!/^[\w-]{8,}$/.test(acpId ?? '')) { console.error('用法：claude-sub-proxy.exe --agy-resume <agy 会话 id>'); process.exit(1); }
  const state = readAgyState();
  state.pin = { acpId };
  state.sessions = state.sessions.filter((r) => r.acpId !== acpId);
  state.trash = state.trash.filter((id) => id !== acpId);
  writeAgyState(state);
  console.log(`下一个新的 agy 对话会接回会话 ${acpId}。`);
}

// --- Sessions

const agySessions = new Set();
const agyByKey = new Map(); // the /agy-mcp/<key> a session's tools are served at → session

function closeAgySession(session, quiet = false) {
  if (session.closed) return;
  session.closed = true;
  agySessions.delete(session);
  agySessionsById.delete(session.acpId);
  agyByKey.delete(session.mcpKey);
  clearTimeout(session.idleTimer);
  const client = session.client;
  if (!quiet && client && !client.stopping && !client.gone) {
    if (session.prompting) client.request('session/cancel', { sessionId: session.acpId }).catch(() => {});
    // Its MCP server goes with it (agy keeps one per session, renaming the next `tf` while the last is open).
    if (session.acpId) client.request('session/close', { sessionId: session.acpId }).catch(() => {});
  }
  for (const entry of session.results.values()) entry.resolve({ content: [{ type: 'text', text: 'Session closed' }], isError: true });
}

/** Ends the open response with an error. */
function failAgyTurn(session, status, message, type) {
  const turn = session.turn;
  if (!turn) return;
  session.turn = null;
  clearTimeout(turn.finishTimer);
  log(`! ${message}`);
  apiError(turn.res, status, message, type);
  turn.resolve();
}

// agy keeps only about the first 190 KB of a prompt and drops the rest as `<truncated N bytes>`, split into blocks or not
// (seen 2026-12-12: a 118-message transcript, ~860 KB, lost its latest user turn). A transcript past this goes into the
// system prompt, and the prompt carries only the latest turn.
const AGY_PROMPT_BYTES = 150 * 1024;

/** A new session's opening: { history } for the system prompt ('' when it fits the prompt), { text, attachments }. */
function agyOpening(messages) {
  const whole = buildPrompt(messages);
  if (messages.length < 2 || Buffer.byteLength(whole.text) <= AGY_PROMPT_BYTES) return { history: '', ...whole };
  const attachments = [];
  const last = messages[messages.length - 1];
  const history = messages.slice(0, -1).map((m) => `【${m.role === 'user' ? 'user' : 'assistant'}】\n${render(m.content, attachments)}`);
  const latest = render(last.content ?? '', attachments);
  return {
    history: `<conversation_history>\n${history.join('\n\n')}\n</conversation_history>`,
    text: `<latest_${last.role}_turn>\n${latest}\n</latest_${last.role}_turn>`,
    attachments,
  };
}

/** ACP prompt content: the text, and images as they came (a PDF only by name: agy takes no documents). */
function acpPrompt(text, attachments) {
  const out = [{ type: 'text', text }];
  for (const a of attachments) {
    if (a.type === 'image' && a.source?.type === 'base64') out.push({ type: 'image', data: a.source.data, mimeType: a.source.media_type });
  }
  return out;
}

async function openAgySession(key, body, tools, keep, client, history = '') {
  const effort = body.thinking?.type === 'disabled' ? 'low' : body.output_config?.effort;
  const session = {
    client, key, keep, tools, acpId: null, mcpKey: randomUUID(), slug: await agySlug(body.model, effort), history: [], results: new Map(), awaiting: new Set(), calls: [],
    turn: null, prompting: false, closed: false, idleTimer: undefined, usedAt: Date.now(),
  };
  // agy connects to the tools while session/new is still running: a key it cannot use yet, it gives up on.
  agyByKey.set(session.mcpKey, session);
  agySessions.add(session);
  try {
    const created = await client.request('session/new', {
      cwd: AGY_WORKDIR,
      mcpServers: tools.length ? [{ type: 'http', name: MCP_NAME, url: `http://127.0.0.1:${PORT}/agy-mcp/${session.mcpKey}`, headers: [] }] : [],
      _meta: { antigravity: { systemPrompt: { append: systemText(body.system) + AGY_NOTE + (history ? `\n\n${history}` : '') } } },
    });
    session.acpId = created.sessionId;
    agySessionsById.set(session.acpId, session);
  } catch (e) {
    closeAgySession(session);
    throw new Error(`Antigravity 会话没能建立：${e.message}`);
  }
  const slug = session.slug;
  try {
    await client.request('session/set_model', { sessionId: session.acpId, modelId: slug });
  } catch (e) {
    closeAgySession(session);
    throw new Error(`Antigravity 不认识模型 ${slug}：${e.message}`);
  }
  for (const old of [...agySessions].filter((s) => !s.turn && s !== session).sort((a, b) => a.usedAt - b.usedAt).slice(0, Math.max(0, agySessions.size - MAX_SESSIONS))) closeAgySession(old);
  return session;
}

/** Sends one prompt; agy's reply streams in as session/update until the request returns. */
function agyPrompt(session, content) {
  session.prompting = true;
  session.client.request('session/prompt', { sessionId: session.acpId, prompt: content }).then(
    (r) => { session.prompting = false; onAgyDone(session, r); },
    (e) => { session.prompting = false; failAgyTurn(session, 502, `Antigravity：${e.message}`); closeAgySession(session); },
  );
}

// --- One response

function agyTurn(res, stream, model, resolve) {
  const turn = {
    res, stream, resolve, started: Date.now(), text: null, finishTimer: undefined,
    msg: { id: `msg_${randomUUID().replace(/-/g, '')}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } },
    emit: (event, data) => { if (stream) sse(res, event, data); },
  };
  if (stream) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    keepAlive(res);
    turn.emit('message_start', { type: 'message_start', message: { ...turn.msg } });
  }
  return turn;
}

function closeText(turn) {
  if (turn.text == null) return;
  turn.emit('content_block_stop', { type: 'content_block_stop', index: turn.text });
  turn.text = null;
}

function addToolUse(turn, id, name, input) {
  closeText(turn);
  const index = turn.msg.content.length;
  turn.msg.content.push({ type: 'tool_use', id, name, input });
  turn.emit('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input: {} } });
  turn.emit('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
  turn.emit('content_block_stop', { type: 'content_block_stop', index });
}

function finishAgyTurn(session, stopReason, usage) {
  const turn = session.turn;
  if (!turn) return;
  clearTimeout(turn.finishTimer);
  closeText(turn);
  const { msg, res, stream } = turn;
  msg.stop_reason = stopReason;
  if (usage) msg.usage = usage;
  if (session.contextUsed) msg.usage = { ...msg.usage, input_tokens: session.contextUsed };
  turn.emit('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: msg.usage });
  turn.emit('message_stop', { type: 'message_stop' });
  session.turn = null;
  session.usedAt = Date.now();
  if (msg.content.some((b) => b.type !== 'text' || b.text?.trim())) session.history.push(signature(msg));
  const called = msg.content.filter((b) => b.type === 'tool_use');
  session.awaiting = new Set(called.map((b) => b.id));
  log(`← agy ${stopReason} ${((Date.now() - turn.started) / 1000).toFixed(1)}s context=${session.contextUsed ?? 0}/${session.contextSize ?? '?'}${called.length ? ` tools: ${called.map((b) => b.name).join(', ')}` : ''}`);
  if (stream) res.end();
  else {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(msg));
  }
  turn.resolve();
  if (!session.keep) { closeAgySession(session); discardAgyArchive(session.acpId); return; }
  if (stopReason !== 'tool_use') noteAgySession(session);
  clearTimeout(session.idleTimer);
  session.idleTimer = setTimeout(() => { log('agy 会话闲置超时，已关闭。'); closeAgySession(session); }, SESSION_IDLE_MS);
  session.idleTimer.unref();
}

function onAgyUpdate(session, u) {
  const turn = session.turn;
  // ACP's usage_update: `used` is the context agy holds now, `size` its window (as yonyou-claude-web reads it). This,
  // not the per-prompt sum, is what the caller compacts by.
  if (u.sessionUpdate === 'usage_update') {
    if (typeof u.used === 'number' && u.used > 0) session.contextUsed = u.used;
    if (typeof u.size === 'number' && u.size > 0) session.contextSize = u.size;
    return;
  }
  if (u.sessionUpdate !== 'agent_message_chunk' || u.content?.type !== 'text' || !u.content.text) return;
  if (!turn) { log(`! agy 在没有请求时写了回复，已丢弃：${u.content.text.slice(0, 80)}`); return; }
  if (turn.text == null) {
    turn.text = turn.msg.content.length;
    turn.msg.content.push({ type: 'text', text: '' });
    turn.emit('content_block_start', { type: 'content_block_start', index: turn.text, content_block: { type: 'text', text: '' } });
  }
  turn.msg.content[turn.text].text += u.content.text;
  turn.emit('content_block_delta', { type: 'content_block_delta', index: turn.text, delta: { type: 'text_delta', text: u.content.text } });
}

/** agy wants a tool: one of the caller's is allowed and goes to the caller; its own are refused. */
function onAgyPermission(client, session, rpcId, params) {
  const call = params.toolCall ?? {};
  const name = String(call.name ?? '');
  const allow = params.options?.find((o) => o.kind === 'allow_once') ?? params.options?.find((o) => /allow/.test(o.kind));
  const deny = params.options?.find((o) => o.kind === 'reject_once') ?? params.options?.find((o) => /reject/.test(o.kind));
  const raw = call.rawInput ?? call.args ?? {};
  let tool = null;
  let args = raw;
  if (name === 'call_mcp_tool') {
    // The generic form: { ServerName, ToolName, Arguments }, the server named as agy names it (`tf`, or `tf_<hash>`).
    const server = String(raw.ServerName ?? raw.serverName ?? '');
    if (server === MCP_NAME || server.startsWith(`${MCP_NAME}_`)) tool = session?.tools.find((t) => t.name === (raw.ToolName ?? raw.toolName))?.name ?? null;
    args = raw.Arguments ?? raw.arguments ?? {};
    if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
  } else if (name.startsWith(AGY_MCP_PREFIX)) {
    // `mcp_tf_<tool>`, or `mcp_tf_<hash>_<tool>` when another conversation in the same agy process has a `tf` too.
    const rest = name.slice(AGY_MCP_PREFIX.length);
    tool = session?.tools.map((t) => t.name).filter((t) => rest === t || rest.endsWith(`_${t}`)).sort((a, b) => b.length - a.length)[0] ?? null;
  }
  if (!session || session.closed || !tool || !allow) {
    log(`  ↳ agy 想用 ${name || '未知工具'}，已拒绝`);
    if (session) session.refused = [...(session.refused ?? []), name || 'tool'];
    return client.respond(rpcId, { outcome: deny ? { outcome: 'selected', optionId: deny.optionId } : { outcome: 'cancelled' } });
  }
  const { toolSummary, ...input } = args;
  const id = `toolu_agy_${String(call.toolCallId ?? randomUUID()).replace(/[^\w-]/g, '')}`;
  session.calls.push({ id, name: tool, input });
  client.respond(rpcId, { outcome: { outcome: 'selected', optionId: allow.optionId } });
  // Calls made together are asked for one after another: the response waits a moment so they go back as one reply.
  if (session.turn) {
    addToolUse(session.turn, id, tool, input);
    clearTimeout(session.turn.finishTimer);
    session.turn.finishTimer = setTimeout(() => finishAgyTurn(session, 'tool_use'), 400);
  } else session.queued = [...(session.queued ?? []), { id, name: tool, input }];
}

function onAgyDone(session, r) {
  // ACT: agy reports usage once per prompt, summed over every model call it made while the caller ran tools (seen
  // 2026-11-24: 332k for a ~60k context). The caller reads usage as the size of its context and compacted after every
  // step, so the sum is only logged; the reply carries usage_update's context instead (finishAgyTurn).
  const u = r?.usage ?? {};
  const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  if (r?.usage) log(`  ↳ agy 本轮合计用量 input=${u.inputTokens ?? 0} cacheRead=${u.cachedReadTokens ?? 0} cacheWrite=${u.cachedWriteTokens ?? 0} output=${u.outputTokens ?? 0}（不回报给 Toonflow）`);
  if (!session.turn) return;
  if (session.turn.msg.content.some((b) => b.type === 'tool_use')) return; // the tool_use reply is on its way
  // Refused one of its own tools, agy ends the turn: told so, it carries on with Toonflow's, in the same reply.
  const said = session.turn.msg.content.some((b) => b.type === 'text' && b.text.trim());
  if (session.refused?.length && !said && (session.turn.nudges ?? 0) < AGY_NUDGES && r?.stopReason !== 'cancelled') {
    session.turn.nudges = (session.turn.nudges ?? 0) + 1;
    const names = [...new Set(session.refused)].join('、');
    session.refused = [];
    log(`  ↳ agy 因被拒绝的工具停下，提示它改用 ${MCP_NAME} 的工具（第 ${session.turn.nudges} 次）`);
    return agyPrompt(session, [{ type: 'text', text: `（${names} 在这里不可用，已被拒绝：没有命令行、读写文件、grep、浏览器等工具。请只用 ${MCP_NAME} 的工具继续完成上面的请求；如果它们做不到，直接说明。）` }]);
  }
  session.refused = [];
  const stop = r?.stopReason === 'max_tokens' ? 'max_tokens' : r?.stopReason === 'refusal' ? 'refusal' : 'end_turn';
  if (r?.stopReason === 'cancelled') return failAgyTurn(session, 499, 'Antigravity 回复已取消');
  finishAgyTurn(session, stop, usage);
}

// agy checks every tool's schema with Go's regexp (RE2) and refuses the whole turn over one `pattern` it cannot parse
// (Toonflow's sandbox tool has lookaheads: seen 2026-11-23). Such a pattern is left out; the caller still checks its input.
const NOT_RE2 = /\(\?<?[=!]|\(\?>|\\[1-9]|\\k<|[*+?}]\+/;

function re2Schema(schema) {
  if (Array.isArray(schema)) return schema.map(re2Schema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'pattern' && typeof v === 'string' && NOT_RE2.test(v)) continue;
    if (k === 'patternProperties' && v && typeof v === 'object') {
      const kept = Object.entries(v).filter(([p]) => !NOT_RE2.test(p));
      if (kept.length) out[k] = Object.fromEntries(kept.map(([p, s]) => [p, re2Schema(s)]));
      continue;
    }
    out[k] = re2Schema(v);
  }
  return out;
}

/** A tool call from agy into /agy-mcp: it waits for the caller's result to the tool_use it was sent as. */
function agyToolServer(session) {
  const mcp = new McpServer({ name: MCP_NAME, version: '1.0.0' }, { capabilities: { tools: {} } });
  // alwaysLoad: agy otherwise offers MCP tools on demand, through a discovery step the toonflow agent does not have
  // (excludeDefaultComponents), so it saw none of them.
  mcp.server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = session.tools.map((t) => {
      const inputSchema = re2Schema(t.input_schema || { type: 'object', properties: {} });
      return { name: t.name, description: t.description || '', inputSchema, size: JSON.stringify(inputSchema).length + (t.description?.length ?? 0) };
    });
    // ACT: always-loaded tools share agy's ~20k-token budget, and past it agy drops the largest from the prompt
    // (seen 2026-12-15: Toonflow's editVideo, a 31 KB schema next to 55 KB of other tools, never reached the model;
    // yonyou-claude-web's agyGateway.ts saw the same). So the largest stay lazy until the rest fit: agy lists them,
    // the model reads the schema file and calls them via call_mcp_tool.
    const lazy = new Set();
    let total = tools.reduce((n, t) => n + t.size, 0);
    for (const t of [...tools].sort((a, b) => b.size - a.size)) {
      if (total <= AGY_EAGER_BUDGET_CHARS) break;
      lazy.add(t.name);
      total -= t.size;
    }
    return {
      tools: tools.map(({ size, ...t }) => (lazy.has(t.name) ? t : { ...t, _meta: { 'antigravity/alwaysLoad': true } })),
    };
  });
  mcp.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const i = session.calls.findIndex((c) => c.name === name);
    if (i < 0) return { content: [{ type: 'text', text: `Tool ${name} was not approved` }], isError: true };
    const [call] = session.calls.splice(i, 1);
    return toolResult(session, call.id).promise;
  });
  return mcp;
}

async function serveAgyMcp(req, res, key) {
  if (process.env.AGY_DEBUG) log(`  · agy-mcp ${req.method} ${key.slice(0, 8)} ${agyByKey.has(key) ? "" : "(unknown)"}`);
  const session = agyByKey.get(key);
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST', 'content-type': 'application/json' });
    return res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null }));
  }
  readJson(req, res, async (body) => {
    if (!session) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'This conversation is over' }, id: null }));
    }
    const server = agyToolServer(session);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      if (!res.headersSent) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: e.message }, id: null })); }
    }
  });
}

async function handleAgyMessages(res, body) {
  const client = await acquireAgyClient();
  try {
    const stream = body.stream === true;
    const tools = Array.isArray(body.tools) ? body.tools.filter((t) => t && t.name && !t.type?.startsWith?.('web_')) : [];
    const messages = body.messages || [];
    const signatures = messages.map(signature);
    const key = hash(JSON.stringify(['agy', body.model, systemText(body.system), tools, body.thinking?.type, body.output_config?.effort]));
    let session;
    let next;
    for (const candidate of agySessions) {
      if (candidate.key !== key || candidate.client !== client) continue;
      next = continuation(candidate, signatures, messages);
      if (next) { session = candidate; break; }
    }
    let resumed = false;
    if (!session) {
      const found = findAgyResume(key, signatures, messages, tools, stream);
      if (found) {
        try {
          session = await resumeAgySession(found, body, tools, signatures, client);
          next = continuation(session, signatures, messages);
          resumed = true;
          log(`  ↳ 接回 agy 会话 ${found.record.acpId}（${found.pinned ? '手动指定' : '记录'}，前 ${found.count} 条已在会话里）`);
        } catch (e) {
          session = undefined;
          log(`! 接回 agy 会话 ${found.record.acpId} 失败，改为新建：${e.message}`);
        }
      }
    }
    log(`→ ${body.model} msgs=${messages.length} tools=${tools.length} stream=${stream} ${resumed ? '接回会话' : session ? '续接会话' : '新建会话'}`);
    // Tool-less and non-streaming requests are one-off calls (titles, summaries), not a conversation to keep.
    const opening = session ? undefined : agyOpening(messages);
    const target = session ?? await openAgySession(key, body, tools, stream && tools.length > 0, client, opening.history);
    if (!session) log(`  ↳ agy ${target.slug}${opening.history ? `（对话记录 ${Math.round(Buffer.byteLength(opening.history) / 1024)} KB，放进系统提示）` : ''}`);
    await new Promise((resolve) => {
      const turn = agyTurn(res, stream, body.model, resolve);
      target.turn = turn;
      target.refused = [];
      clearTimeout(target.idleTimer);
      target.usedAt = Date.now();
      target.history = signatures;
      res.on('close', () => { if (target.turn === turn) { target.turn = null; closeAgySession(target); resolve(); } });
      if (!session) return agyPrompt(target, acpPrompt(opening.text, opening.attachments));
      target.awaiting = new Set();
      const attachments = [];
      const extra = next.rest.length ? render(next.rest, attachments) : '';
      if (target.prompting) {
        // agy is waiting in its tool calls: each gets its result; text sent with them rides on the last one.
        next.results.forEach((r, i) => {
          const content = mcpContent(r.content ?? '');
          if (content.some((b) => b.type === 'image')) content.push({ type: 'text', text: AGY_IMAGE_NOTE });
          if (extra && i === next.results.length - 1) content.push({ type: 'text', text: `\n（用户同时说：${extra}）` });
          toolResult(target, r.tool_use_id).resolve({ content, isError: !!r.is_error });
          target.results.delete(r.tool_use_id);
        });
        // Calls agy made after the last reply went out are this reply.
        const queued = target.queued ?? [];
        target.queued = [];
        for (const c of queued) addToolUse(turn, c.id, c.name, c.input);
        if (queued.length) turn.finishTimer = setTimeout(() => finishAgyTurn(target, 'tool_use'), 400);
      } else {
        // A new message, or results agy stopped waiting for: one more prompt.
        const text = next.results.length ? `${render(next.results, attachments)}${extra ? `\n\n${extra}` : ''}` : extra;
        agyPrompt(target, acpPrompt(text, attachments));
      }
    });
  } finally {
    releaseAgyClient();
  }
}

function readJson(req, res, then) {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return apiError(res, 400, 'Invalid JSON', 'invalid_request_error'); }
    then(body);
  });
}

const server = http.createServer((req, res) => {
  const path = (req.url || '').split('?')[0].replace(/\/+$/, '');
  const codexRoute = /^\/codex-anthropic\/([\w-]+)\/v1\/messages(\/count_tokens)?$/.exec(path);
  if (codexRoute) {
    const token = req.headers['x-api-key'] || String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    if (token !== CODEX_TOKEN) return apiError(res, 401, 'Unknown token', 'authentication_error');
    return readJson(req, res, (body) => {
      // Claude Code asks for a count now and then (before compacting); an estimate answers without a call.
      if (codexRoute[2]) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ input_tokens: Math.ceil(JSON.stringify(body).length / 4) }));
      }
      codexMessages(req, res, body, codexRoute[1]).catch((err) => {
        if (err?.name !== 'AbortError') log(`! ${err?.message || err}`);
        apiError(res, err instanceof CodexError ? err.status : 500, String(err?.message || err), err instanceof CodexError ? err.type : 'api_error');
      });
    });
  }
  const agyMcp = /^\/agy-mcp\/([\w-]+)$/.exec(path);
  if (agyMcp) return serveAgyMcp(req, res, agyMcp[1]);
  const geminiRoute = /^\/gemini-anthropic\/([\w-]+)\/v1\/messages(\/count_tokens)?$/.exec(path);
  if (geminiRoute) {
    const token = req.headers['x-api-key'] || String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    if (token !== GEMINI_TOKEN) return apiError(res, 401, 'Unknown token', 'authentication_error');
    return readJson(req, res, (body) => {
      if (geminiRoute[2]) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ input_tokens: Math.ceil(JSON.stringify(body).length / 4) }));
      }
      geminiMessages(req, res, body, geminiRoute[1]).catch((err) => {
        if (err?.name !== 'AbortError') log(`! ${err?.message || err}`);
        apiError(res, err instanceof GeminiError ? err.status : 500, String(err?.message || err), err instanceof GeminiError ? err.type : 'api_error');
      });
    });
  }
  // What this computer can run, for Toonflow's settings: no model call, only which programs and sign-ins are there.
  if (req.method === 'GET' && path === '/status') {
    refindClaudeCode();
    geminiReady().then(({ loggedIn, ready, problem }) => {
      const claudeHome = process.env.CLAUDE_CONFIG_DIR || join(os.homedir(), '.claude');
      const status = {
        version: 1,
        claude: {
          installed: !COMPILED || !!CLAUDE_EXE,
          loggedIn: fs.existsSync(join(claudeHome, '.credentials.json')) || !!process.env.ANTHROPIC_API_KEY || !!process.env.CLAUDE_CODE_OAUTH_TOKEN,
        },
        codex: { loggedIn: fs.existsSync(codexAuthFile()) },
        gemini: { loggedIn, ready, ...(problem && { problem }) },
        agy: { installed: !!agyPath() },
      };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(status));
    });
    return;
  }
  if (req.method === 'GET' && path.endsWith('/models')) {
    Promise.all([listClaudeModels(), codexModelList(), geminiModelList(), agyModelList()]).then(([claude, codex, gemini, agy]) => {
      const models = [
        ...claude,
        ...codex.map((m) => [CODEX_PREFIX + m.slug, `Codex ${m.display_name ?? m.slug}`]),
        ...gemini.map(([id, name]) => [GEMINI_PREFIX + id, name]),
        ...agy.map((m) => [AGY_PREFIX + m.slug, `Antigravity ${m.name}`]),
      ];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: models.map(([id, display_name]) => ({ id, type: 'model', display_name, created_at: '2026-01-01T00:00:00Z' })), has_more: false, first_id: models[0]?.[0], last_id: models.at(-1)?.[0] }));
    });
    return;
  }
  if (req.method !== 'POST' || !/\/messages(\/count_tokens)?$/.test(path)) return apiError(res, 404, `Not found: ${req.method} ${path}`, 'not_found_error');
  readJson(req, res, (body) => {
    if (path.endsWith('/count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ input_tokens: Math.ceil(JSON.stringify(body).length / 3) }));
      return;
    }
    (isAgyModel(body.model) ? handleAgyMessages(res, body) : handleMessages(res, body)).catch((err) => apiError(res, 500, String(err?.message || err)));
  });
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`端口 ${PORT} 已被占用：可能已有一个代理在运行，先关掉那个窗口再试。`);
  else console.error(e);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  log(`Claude 订阅代理已启动：http://127.0.0.1:${PORT}（Anthropic Messages API）`);
  if (COMPILED) log(CLAUDE_EXE ? `Claude Code：${CLAUDE_EXE}` : '! 没有找到 Claude Code：Claude / Codex / Gemini 模型用不了（Antigravity 不受影响）。安装 Claude Code 并登录一次，或设置 CLAUDE_CODE_PATH。');
  log('在 Toonflow：设置 → 文本模型 → 添加，协议选 anthropic-messages，地址填上面这个，API Key 随便填（例如 local）。');
  log('Claude、Codex（ChatGPT 订阅，模型名 codex:…）和 Gemini（Gemini CLI 登录态，模型名 gemini:…）都在这一个供应商里，由 Claude Code 运行。');
  log('Antigravity（Google AI Pro/Ultra 订阅，模型名 agy:…）由 agy 自己运行，只用 Toonflow 的工具。');
});
