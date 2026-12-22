import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const signaturePrefix = 'codex:';
const slugOf = model => model.replace(/^codex:/, '');

/** Responses' function names are `[a-zA-Z0-9_-]{1,64}`; the same long name maps the same way every time. */
function toCodexName(name) {
  if (/^[\w-]{1,64}$/.test(name)) return name;
  const clean = name.replace(/[^\w-]/g, '_') || '_';
  return clean.length <= 64 ? clean : `${clean.slice(0, 55)}_${createHash('sha1').update(name).digest('hex').slice(0, 8)}`;
}

export const callId = (id) => (/^[\w-]{1,64}$/.test(id) ? id : `call_${createHash('sha1').update(id).digest('hex').slice(0, 24)}`);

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

// Toonflow's watchVideo leaves its audio as a line `[toonflow-audio:<mp3 path>]` in the tool result (tool results only
// carry text and images on the way here). Codex hears it as input_audio. Only mp3 files in a toonflowWatch folder are read.
const audioMarker = /\[toonflow-audio:([^\]\r\n]*toonflowWatch[\\/][\w-]+\.mp3)\]/g;
function markedAudio(text) {
  return [...text.matchAll(audioMarker)].flatMap(([, file]) => {
    try { return [{ type: 'input_audio', audio_url: `data:audio/mpeg;base64,${readFileSync(file).toString('base64')}` }]; } catch { return []; }
  });
}

// Claude Code's billing marker is not an instruction.
const systemText = (system, slug) =>
  (typeof system === 'string' ? [system] : Array.isArray(system) ? system.map((b) => b.text ?? '') : [])
    .filter((t) => t && !t.startsWith('x-anthropic-billing-header'))
    // Only replace the SDK's standalone identity. Never rewrite role prompts, project rules or skill text.
    .map((t) => t === "You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK."
      ? `You are Codex (${slug}) running inside the Claude Agent SDK. Claude Code is your tool and session host.` : t);

export function toResponses(req, effort, cacheKey) {
  const slug = slugOf(String(req.model ?? ''));
  const names = new Map(); // Codex's name of a tool → Claude Code's
  const input = [];

  // A tool ToolSearch loaded comes in req.tools marked `defer_loading`, from the next request on. Codex's prompt cache
  // starts with `tools`, so adding it there billed the whole conversation again (cached 0 on the next call, measured
  // 2026-12-14). It goes where it was loaded instead: an `additional_tools` item after ToolSearch's result, as Codex's
  // own tool search injects loaded tools at the end. `tools` stays the same all conversation.
  const tools = [];
  const loaded = new Map(); // Claude Code's name → its function, not placed yet
  for (const t of req.tools ?? []) {
    if (t.name === 'DeferredToolPlaceholder') continue;
    if (typeof t.type === 'string' && t.type.startsWith('web_search_')) { tools.push({ type: 'web_search' }); continue; }
    if (!t.input_schema) continue; // other Anthropic server tools have no Codex counterpart
    const name = toCodexName(t.name);
    names.set(name, t.name);
    const description = t.name === 'ToolSearch'
      ? 'Find deferred tools by keyword or "select:original_name,another_name". The result lists matches and their callable names; the tools it loads follow it.'
      : t.description ?? '';
    const fn = { type: 'function', name, description, parameters: codexParameters(t.input_schema), strict: false };
    if (t.defer_loading) loaded.set(t.name, fn);
    else tools.push(fn);
  }
  const place = (refs) => {
    const fns = refs.flatMap((r) => { const fn = loaded.get(r); loaded.delete(r); return fn ? [fn] : []; });
    return fns.length ? [{ type: 'additional_tools', role: 'developer', tools: fns }] : [];
  };

  const system = systemText(req.system, slug);
  if (system.length) input.push({ type: 'message', role: 'developer', content: system.map((text) => ({ type: 'input_text', text })) });

  for (const m of req.messages ?? []) {
    // Recent CLI versions interleave environment, available skills, deferred tools and reminders with the chat.
    const role = m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'developer' : 'user';
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content ?? [];
    let parts = [];
    const flush = (phase) => {
      if (parts.length) input.push({ type: 'message', role, content: parts, ...(phase && { phase }) });
      parts = [];
    };
    for (const b of blocks) {
      switch (b.type) {
        case 'text':
          if (b.text) parts.push({ type: role === 'assistant' ? 'output_text' : 'input_text', text: b.text });
          break;
        case 'image':
        case 'document': {
          const p = role === 'user' && mediaPart(b);
          if (p) parts.push(p);
          break;
        }
        case 'thinking': {
          // Codex's own reasoning, for the model that wrote it; anyone else's (a Claude turn's) is left out.
          const sig = typeof b.signature === 'string' ? b.signature : '';
          const at = sig.indexOf(':', signaturePrefix.length);
          if (role === 'assistant' && sig.startsWith(signaturePrefix) && at > 0 && sig.slice(signaturePrefix.length, at) === slug) {
            flush();
            input.push({ type: 'reasoning', summary: [], content: null, encrypted_content: sig.slice(at + 1) });
          }
          break;
        }
        case 'tool_use':
          flush('commentary'); // what the model wrote before a call is its preamble, as Codex marks it
          input.push({ type: 'function_call', call_id: callId(b.id), name: toCodexName(b.name), arguments: JSON.stringify(b.input ?? {}) });
          break;
        case 'tool_result': {
          flush();
          const content = typeof b.content === 'string' ? [{ type: 'text', text: b.content }] : b.content ?? [];
          // The CLI adds the matched schemas to req.tools on the next request. Keep the original
          // search name and its callable alias together even for long plugin tool names.
          const refs = content.filter((c) => c.type === 'tool_reference' && typeof c.tool_name === 'string').map((c) => c.tool_name);
          const text = content.flatMap((c) => {
            if (c.type === 'text') return [c.text];
            if (c.type !== 'tool_reference' || typeof c.tool_name !== 'string') return [];
            const name = toCodexName(c.tool_name);
            return [name === c.tool_name ? name : `${c.tool_name} -> ${name}`];
          }).join('\n');
          const media = [...content.filter((c) => c.type !== 'text').map(mediaPart).filter(Boolean), ...markedAudio(text)];
          input.push({
            type: 'function_call_output',
            call_id: callId(b.tool_use_id),
            output: media.length ? [...(text ? [{ type: 'input_text', text }] : []), ...media] : text || (b.is_error ? 'Error' : ''),
          }, ...place(refs));
          break;
        }
      }
    }
    flush();
  }
  // Loaded by a search no longer in the history (compacted, or a resumed branch): after the system message, which
  // changes then anyway.
  input.splice(system.length ? 1 : 0, 0, ...place([...loaded.keys()]));

  const tc = req.tool_choice;
  const toolChoice = !tc || tc.type === 'auto' ? 'auto' : tc.type === 'any' ? 'required' : tc.type === 'none' ? 'none'
    : tc.type === 'tool' ? (names.has(toCodexName(tc.name)) ? { type: 'function', name: toCodexName(tc.name) } : tools.some(t => t.type === 'web_search') ? { type: 'web_search' } : 'auto') : 'auto';

  return {
    slug,
    names,
    body: {
      model: slug,
      instructions: '',
      input,
      ...(tools.length && { tools }),
      ...((tools.length || names.size) && { tool_choice: toolChoice }),
      parallel_tool_calls: !tc?.disable_parallel_tool_use,
      reasoning: { ...(effort && { effort }), summary: 'auto' },
      include: ['reasoning.encrypted_content'],
      store: false,
      stream: true,
      ...(cacheKey && { prompt_cache_key: cacheKey }),
    },
  };
}

export function effectiveWindow(model) {
  const percent = model?.effective_context_window_percent ?? 100;
  if (!Number.isFinite(model?.context_window) || !Number.isFinite(percent) || percent <= 0 || percent > 100) return;
  const size = Math.floor(model.context_window * percent / 100);
  return Number.isSafeInteger(size) && size > 0 ? size : undefined;
}

export function codexSdkEnv(source, window) {
  const env = { ...source };
  // Never forward the host SDK's account or ask it to replace the local proxy token.
  const inherited = /^(ANTHROPIC_|CLAUDECODE$|CLAUDE_CODE_(OAUTH|SDK_HAS_HOST|ACCOUNT|ORGANIZATION|USER_EMAIL|ENTRYPOINT|CHILD_SESSION|MESSAGING|HOST_|SESSION_ID|USE_|MAX_CONTEXT_TOKENS$))/i;
  for (const key of Object.keys(env)) if (inherited.test(key)) delete env[key];
  if (window) env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = String(window);
  // This bridge returns each SDK tool call to Toonflow. Only Toonflow owns discovery;
  // a hidden SDK ToolSearch round would be forwarded as an unknown canvas tool.
  env.ENABLE_TOOL_SEARCH = 'false';
  return env;
}

export function codexCacheKey(session, body) {
  if (!session) return;
  const first = JSON.stringify(body.messages?.[0]?.content ?? '').slice(0, 8000);
  return createHash('sha256').update(session).update('\0').update(first).digest('hex').slice(0, 32);
}

// Use UTF-8 bytes consistently for both estimates and completed requests.
let tokensPerByte = 0.2;
const sent = new Map();
export function calibrateUsage(bytes, key, usage) {
  if (!bytes || !Number.isSafeInteger(usage?.input_tokens) || usage.input_tokens <= 0) return;
  tokensPerByte = usage.input_tokens / bytes;
  if (!key) return;
  sent.delete(key);
  sent.set(key, { bytes, tokens: usage.input_tokens });
  if (sent.size > 200) sent.delete(sent.keys().next().value);
}

export function estimateUsage(bytes, key) {
  const last = key && sent.get(key);
  const tokens = last ? last.tokens + Math.max(0, Math.round((bytes - last.bytes) * last.tokens / last.bytes)) : Math.round(bytes * tokensPerByte);
  // The SDK may ignore zero-valued updates, so never predict a cache hit.
  return codexUsage({ input_tokens: tokens });
}

export function codexCountTokens(body) {
  return estimateUsage(Buffer.byteLength(JSON.stringify(body ?? {}))).input_tokens;
}

// `input_tokens` counts the cached and the newly cached (`cache_write_tokens`) ones too; Anthropic's counts them apart.
export const codexUsage = (u) => {
  const cached = u?.input_tokens_details?.cached_tokens ?? 0;
  const written = u?.input_tokens_details?.cache_write_tokens ?? 0;
  return { input_tokens: Math.max(0, (u?.input_tokens ?? 0) - cached - written), cache_read_input_tokens: cached, cache_creation_input_tokens: written, output_tokens: u?.output_tokens ?? 0 };
};
