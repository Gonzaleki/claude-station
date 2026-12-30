// Reads the transcripts Claude Code writes under ~/.claude/projects.
// That format is internal to Claude Code and can change between versions, so
// everything that depends on it lives in this file.
import fs from 'node:fs';
import path from 'node:path';

const MAX_TEXT = 20_000;
const MAX_TOOL_RESULT = 4_000;
const SUBAGENT_QUIET_MS = 10 * 60_000;

const clip = (text, max) =>
  text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} caracteres más)` : text;

const textOf = (content) => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
};

function cleanPrompt(raw) {
  const text = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<\/?pasted_content[^>]*>/g, '').trim();
  const command = text.match(/<command-name>\s*(\S+?)\s*<\/command-name>/);
  if (command) {
    const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1].trim();
    return [command[1], args].filter(Boolean).join(' ');
  }
  // Harness output (local commands, task notifications), not something a person typed.
  if (/^(<(local-command|bash-|task-notification)|\[Request interrupted)/.test(text)) return '';
  return text;
}

function toolSummary(input = {}) {
  const value = input.description ?? input.file_path ?? input.command ?? input.pattern ??
    input.query ?? input.skill ?? input.url ?? input.questions?.[0]?.question ?? '';
  return String(value).split('\n')[0].slice(0, 160);
}

// What the tool ran or wrote, as code rather than as raw JSON.
function toolCode(name, input) {
  if (name === 'Bash') return input.command ?? '';
  if (name === 'Write') return input.content ?? '';
  if (name === 'Edit') {
    const mark = (text, sign) => (text ?? '').split('\n').map((line) => sign + line).join('\n');
    return `${mark(input.old_string, '-')}\n${mark(input.new_string, '+')}`;
  }
  return JSON.stringify(input, null, 2);
}

export class Thread {
  constructor() {
    this.items = [];
    this.tools = new Map();
    this.folders = []; // Where it has been, the latest first.
    this.model = '';
    this.title = '';
    this.named = false; // By the person: it wins over the generated title.
    this.usage = new Map();
    this.context = 0; // Tokens the conversation takes now. Unlike `tokens`, it shrinks when compacted.
  }

  push(role, text, entry, suffix = '') {
    if (text) this.items.push({ id: entry.uuid + suffix, role, text: clip(text, MAX_TEXT), at: entry.timestamp });
  }

  add(entry) {
    if (entry.cwd && entry.cwd !== this.folders[0]) this.folders = [entry.cwd, ...this.folders.filter((folder) => folder !== entry.cwd)];
    if (entry.aiTitle && !this.named) this.title = entry.aiTitle;
    if (entry.customTitle) { this.title = entry.customTitle; this.named = true; }
    if (entry.subtype === 'compact_boundary') this.context = 0; // Unknown until the next response.
    if (entry.type === 'user') return this.addUser(entry);
    if (entry.type === 'assistant') return this.addAssistant(entry);
    // Prompts typed while Claude was working are stored as attachments.
    const queued = entry.type === 'attachment' && entry.attachment;
    if (queued?.type === 'queued_command' && queued.origin?.kind === 'human') {
      this.push('user', cleanPrompt(textOf(queued.prompt)), entry);
    }
  }

  addUser(entry) {
    const { content } = entry.message;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block.type !== 'tool_result') continue;
        const tool = this.tools.get(block.tool_use_id);
        if (!tool) continue;
        tool.done = true;
        tool.error = Boolean(block.is_error);
        tool.result = clip(textOf(block.content), MAX_TOOL_RESULT);
      }
    }
    const fromHarness = entry.isMeta || entry.isCompactSummary || (entry.origin && entry.origin.kind !== 'human');
    if (!fromHarness) this.push('user', cleanPrompt(textOf(content)), entry);
  }

  // `fresh` is what was sent for the first time or written by Claude. `cached` is
  // the conversation read again on every call: far larger, and much cheaper.
  get tokens() {
    const total = { fresh: 0, cached: 0 };
    for (const usage of this.usage.values()) {
      total.fresh += (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.output_tokens ?? 0);
      total.cached += usage.cache_read_input_tokens ?? 0;
    }
    return total;
  }

  addAssistant(entry) {
    // One response takes several lines, each repeating its usage: keep one per response.
    const { usage } = entry.message;
    if (usage) this.usage.set(entry.message.id, usage);
    // Messages Claude Code writes itself, such as API errors, come with zeros.
    if (usage && entry.message.model !== '<synthetic>') {
      this.context = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.output_tokens ?? 0);
    }
    if (entry.message.model !== '<synthetic>') this.model = entry.message.model ?? '';
    entry.message.content.forEach((block, i) => {
      if (block.type === 'text') this.push('assistant', block.text.trim(), entry, `:${i}`);
      if (block.type !== 'tool_use') return;
      // Subagents deliver their final report through this tool, so show it as a message.
      if (block.name === 'SubagentHandback') {
        const report = Object.values(block.input).filter((v) => typeof v === 'string').join('\n\n');
        return this.push('assistant', report, entry, `:${i}`);
      }
      const tool = {
        id: block.id, role: 'tool', name: block.name, at: entry.timestamp, done: false, error: false,
        summary: toolSummary(block.input), code: clip(toolCode(block.name, block.input), MAX_TOOL_RESULT), result: '',
      };
      this.tools.set(block.id, tool);
      this.items.push(tool);
    });
  }
}

const cache = new Map();

// Transcripts reach 25 MB and only grow, so each call parses just the new lines.
export function readThread(file) {
  const { size } = fs.statSync(file);
  let state = cache.get(file);
  if (!state || size < state.offset) {
    state = { offset: 0, thread: new Thread() };
    cache.set(file, state);
  }
  if (size > state.offset) {
    const buffer = Buffer.alloc(size - state.offset);
    const fd = fs.openSync(file, 'r');
    let read;
    try { read = fs.readSync(fd, buffer, 0, buffer.length, state.offset); } finally { fs.closeSync(fd); }
    // The last line may still be being written: leave it for the next call.
    const end = buffer.subarray(0, read).lastIndexOf(0x0a) + 1;
    for (const line of buffer.toString('utf8', 0, end).split('\n')) {
      if (!line) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      state.thread.add(entry);
    }
    state.offset += end;
  }
  return state.thread;
}

// Sessions start outside any repo, move between worktrees and go back out between
// commands, so the branch is read from the last folder that is in a repo.
export function lastBranch(folders) {
  for (const folder of folders) {
    const branch = branchOf(folder);
    if (branch) return branch;
  }
  return null;
}

export function branchOf(cwd) {
  for (let dir = cwd; dir && dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const git = path.join(dir, '.git');
    if (!fs.existsSync(git)) continue;
    try {
      const gitDir = fs.statSync(git).isDirectory() ? git
        : path.resolve(dir, fs.readFileSync(git, 'utf8').replace('gitdir:', '').trim());
      const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
      const worktree = path.basename(path.dirname(gitDir)) === 'worktrees';
      // A worktree's git folder is <repo>/.git/worktrees/<name>.
      const root = worktree ? path.resolve(gitDir, '../../..') : dir;
      return { root, repo: path.basename(root), folder: path.basename(dir), worktree, branch: head.replace('ref: refs/heads/', '').slice(0, head.startsWith('ref:') ? undefined : 8) };
    } catch { return null; }
  }
  return null;
}

// Not taken from the branch: sessions sharing a folder would show each other's issue.
export function issueOf(name, items) {
  const find = (text) => text?.match(/(?<!P-)\bENG-\d+/i)?.[0].toUpperCase();
  const mention = items.findLast((item) => item.role === 'user' && find(item.text));
  return find(name) ?? find(mention?.text) ?? '';
}

function readPart(file, start, length) {
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    return buffer.toString('utf8', 0, fs.readSync(fd, buffer, 0, length, start));
  } finally { fs.closeSync(fd); }
}

const parseLines = (text) => text.split('\n').flatMap((line) => {
  try { return [JSON.parse(line)]; } catch { return []; } // Includes lines cut by reading a part.
});

// Name, folder and last prompt without parsing the whole file: the folder it
// started in is at the top (resuming only works from there), the rest at the end.
function summary(file, size) {
  const start = parseLines(readPart(file, 0, 64 * 1024)).find((entry) => entry.cwd);
  const end = parseLines(readPart(file, Math.max(0, size - 256 * 1024), 256 * 1024));
  const last = (key) => end.findLast((entry) => entry[key])?.[key];
  return { cwd: start?.cwd, interactive: start?.entrypoint === 'cli', name: last('customTitle') ?? last('aiTitle'), prompt: last('lastPrompt') };
}

export function listClosed(root, skip, max = 20) {
  const files = fs.readdirSync(root).flatMap((project) => {
    const dir = path.join(root, project);
    if (!fs.statSync(dir).isDirectory()) return [];
    return fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl') && !skip.has(name.slice(0, -6))).map((name) => {
      const { mtimeMs, size } = fs.statSync(path.join(dir, name));
      return { id: name.slice(0, -6), file: path.join(dir, name), lastActivity: mtimeMs, size };
    });
  }).sort((a, b) => b.lastActivity - a.lastActivity);
  const closed = [];
  for (const { id, file, lastActivity, size } of files) {
    if (closed.length === max) break;
    const { cwd, interactive, name, prompt } = summary(file, size);
    // Without a prompt there is nothing to resume.
    if (interactive && prompt && fs.existsSync(cwd)) closed.push({ id, cwd, name: name ?? prompt.slice(0, 80), prompt: prompt.slice(0, 200), lastActivity });
  }
  return closed;
}

export function findTranscript(root, sessionId) {
  for (const project of fs.readdirSync(root)) {
    const file = path.join(root, project, `${sessionId}.jsonl`);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

const subagentDir = (transcript) => path.join(transcript.replace(/\.jsonl$/, ''), 'subagents');

export const subagentTranscript = (transcript, agentId) =>
  path.join(subagentDir(transcript), `agent-${agentId}.jsonl`);

export function listSubagents(transcript, now = Date.now()) {
  const dir = subagentDir(transcript);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((name) => /^agent-.+\.jsonl$/.test(name))
    .map((name) => {
      const file = path.join(dir, name);
      let meta = {};
      try { meta = JSON.parse(fs.readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')); } catch {}
      const { mtimeMs, birthtimeMs } = fs.statSync(file);
      // Without `finished` it may be working or may have been cut off. After a
      // while with no writes we can't tell which, so it is reported as "quiet".
      const status = meta.finished ? 'finished' : now - mtimeMs < SUBAGENT_QUIET_MS ? 'working' : 'quiet';
      return {
        id: name.slice('agent-'.length, -'.jsonl'.length),
        name: meta.description ?? meta.name ?? 'Subagente',
        type: meta.agentType ?? '', tokens: readThread(file).tokens, status, startedAt: birthtimeMs, lastActivity: mtimeMs,
      };
    })
    .sort((a, b) => (a.status === 'finished') - (b.status === 'finished') || b.startedAt - a.startedAt);
}
