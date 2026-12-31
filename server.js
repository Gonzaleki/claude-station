import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Thread, findTranscript, issueOf, lastBranch, listClosed, listSubagents, readThread, subagentTranscript } from './transcripts.js';
import { countChanges, fetchMain, listFolders, readBranches } from './branches.js';
import { listCommands } from './commands.js';
import { listServers, login, logout } from './mcp.js';
import { pullOf } from './pulls.js';
import { readUsage } from './usage.js';
import { answerMenu, liveState, openTabs, pressKeys, readMenu, readPanel, resumeSession, sendPrompt, showTab, startSession, stopSession } from './terminal.js';

const PORT = Number(process.env.PORT ?? 4747);
const PROJECTS = path.join(os.homedir(), '.claude', 'projects');
const UPLOADS = path.join(os.tmpdir(), 'agent-dashboard');
// New sessions start in the folder that holds this one, next to the repos.
const START_DIR = process.env.START_DIR ?? path.dirname(import.meta.dirname);
const PAGE = new URL('./index.html', import.meta.url);
const MARKDOWN = new URL('./markdown.js', import.meta.url);
const FONTS = new URL('./fonts/', import.meta.url);
const run = promisify(execFile);

const openSessions = async () => JSON.parse((await run('claude', ['agents', '--json'], { timeout: 10_000 })).stdout);

const closedSessions = async (without = [], max = 20) =>
  listClosed(PROJECTS, new Set([...without, ...(await openSessions()).filter((session) => session.pid).map((session) => session.sessionId)]), max);

// Only what the list offers: a session open twice would write one conversation from two places.
async function resume(id) {
  const session = (await closedSessions([], Infinity)).find((closed) => closed.id === id);
  if (!session) throw new Error('Esa sesión ya está abierta o no la encontré');
  return resumeSession(session);
}

async function sessions() {
  const [open, tabs] = await Promise.all([openSessions(), openTabs()]);
  // Claude processes started by programs, this one included, are listed for the second they last.
  return open.filter((session) => session.pid && !liveState(session.pid)?.entrypoint?.startsWith('sdk')).map((session) => {
    const file = findTranscript(PROJECTS, session.sessionId);
    const { items, context, folders, model, tokens, title } = file ? readThread(file) : new Thread();
    const subagents = file ? listSubagents(file) : [];
    const last = (role) => items.findLast((item) => item.role === role)?.text.slice(0, 1200) ?? '';
    const git = lastBranch([...folders, session.cwd]);
    // Background sessions nobody named carry their id as a name.
    const name = (session.name !== session.id && session.name) || title || 'Nueva sesión';
    const issue = issueOf(name, items);
    return {
      // The session id changes on /clear; the process does not.
      key: String(session.pid),
      background: session.kind === 'background',
      job: session.id,
      hasTab: Boolean(tabs.of(session.pid, session.kind === 'background' && session.id)),
      topic: name.replace(new RegExp(`^${issue || '$^'}[\\s:·-]*`, 'i'), '') || name,
      issue,
      branch: git?.branch ?? '',
      root: git?.root ?? '',
      repo: git?.repo ?? '',
      folder: git?.folder ?? '',
      worktree: git?.worktree ?? false,
      pull: git && pullOf(git.root, git.branch),
      model: model.replace(/^claude-(\w)(\w*)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/, (_, a, b, major, minor) => `${a.toUpperCase()}${b} ${[major, minor].filter(Boolean).join('.')}`),
      // The CLI says "busy" for a finished turn that left a process running; the
      // state file says "shell". That session is free for a new prompt.
      status: liveState(session.pid)?.status ?? session.status ?? session.state ?? 'unknown',
      waitingFor: session.waitingFor ?? '',
      startedAt: session.startedAt,
      lastActivity: file ? fs.statSync(file).mtimeMs : session.startedAt,
      prompt: last('user'),
      reply: last('assistant'),
      tool: items.findLast((item) => item.role === 'tool' && !item.done) ?? null,
      tokens: [tokens, ...subagents.map((agent) => agent.tokens)].reduce((a, b) => ({ fresh: a.fresh + b.fresh, cached: a.cached + b.cached })),
      context,
      subagents,
      id: session.sessionId,
    };
  }).sort((a, b) => a.startedAt - b.startedAt);
}

// Those with an open session, like the tabs.
const openRepos = async () => [...new Set((await sessions()).map((session) => session.root).filter(Boolean))];

function thread(params) {
  const session = params.get('session') ?? '';
  const agent = params.get('agent');
  const limit = Math.min(Number(params.get('limit')) || 100, 5000);
  if (!/^[\w-]+$/.test(session) || (agent && !/^[\w-]+$/.test(agent))) return null;
  const main = findTranscript(PROJECTS, session);
  const file = main && agent ? subagentTranscript(main, agent) : main;
  if (!file || !fs.existsSync(file)) return null;
  const { items } = readThread(file);
  const messages = items.filter((item) => item.role !== 'tool');
  const tools = items.filter((item) => item.role === 'tool');
  return { messages: messages.slice(-limit), tools: tools.slice(-limit), more: messages.length > limit || tools.length > limit };
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 25 * 1024 * 1024) throw new Error('El archivo supera el máximo de 25 MB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// The browser doesn't reveal where a file lives, so Claude reads this copy.
function saveFile(encodedName, data) {
  const name = path.basename(decodeURIComponent(encodedName ?? '')).replace(/[\x00-\x1f\x7f-\x9f]/g, '_').replace(/^\.+/, '') || 'archivo';
  const id = randomUUID();
  fs.mkdirSync(path.join(UPLOADS, id), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(UPLOADS, id, name), data, { mode: 0o600 });
  return `${id}/${name}`;
}

function uploadedPath(name) {
  if (!/^[0-9a-f-]{36}\/[^/]+$/.test(name)) throw new Error('Adjunto inválido');
  return path.join(UPLOADS, name);
}

const server = http.createServer(async (req, res) => {
  const json = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  // Transcripts can hold secrets. Checking Host stops other websites from
  // reaching this server through DNS rebinding.
  if (![`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(req.headers.host)) return json(403, { error: 'Host no permitido' });
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (req.method === 'POST') {
      // A prompt can run commands on this Mac: only this page may send one.
      if (req.headers.origin !== url.origin) return json(403, { error: 'Origen no permitido' });
      const data = await readBody(req);
      if (url.pathname === '/api/file') return json(200, { name: saveFile(req.headers['x-filename'], data) });
      if (url.pathname === '/api/new') {
        const { folder = START_DIR, prompt = '' } = JSON.parse(data);
        if (!(await listFolders(START_DIR)).some(({ path }) => path === folder)) return json(400, { error: 'Esa carpeta ya no está' });
        return json(200, { job: await startSession(folder, String(prompt)) });
      }
      if (url.pathname === '/api/resume') {
        return json(200, { job: await resume(JSON.parse(data).id) });
      }
      if (url.pathname === '/api/fetch') {
        const { root } = JSON.parse(data);
        if (!(await openRepos()).includes(root)) return json(400, { error: 'Repo inválido' });
        await fetchMain(root);
        return json(200, await readBranches(root));
      }
      if (['/api/mcp/login', '/api/mcp/logout'].includes(url.pathname)) {
        await (url.pathname.endsWith('login') ? login : logout)(String(JSON.parse(data).name), START_DIR);
        return json(200, { ok: true });
      }
      const { pid, text = '', files = [], option, seen, keys = [] } = JSON.parse(data);
      if (!/^\d+$/.test(pid)) return json(400, { error: 'Sesión inválida' });
      if (url.pathname === '/api/prompt') await sendPrompt(pid, String(text), files.map(uploadedPath));
      else if (url.pathname === '/api/keys') return json(200, await pressKeys(pid, keys.map(String)));
      else if (url.pathname === '/api/answer') return json(200, await answerMenu(pid, option, seen, text));
      else if (url.pathname === '/api/focus') await showTab(pid);
      else if (url.pathname === '/api/stop') await stopSession(pid);
      else return json(404, { error: 'No existe' });
      return json(200, { ok: true });
    }
    if (req.method !== 'GET') return json(405, { error: 'Método no permitido' });
    if (url.pathname === '/api/sessions') return json(200, await sessions());
    if (url.pathname === '/api/branches') return json(200, await Promise.all((await openRepos()).map(readBranches)));
    if (url.pathname === '/api/folders') {
      const folders = await listFolders(START_DIR);
      return json(200, url.searchParams.has('changes') ? await countChanges(folders) : folders);
    }
    if (url.pathname === '/api/mcp') return json(200, await listServers(START_DIR));
    if (url.pathname === '/api/usage') return json(200, await readUsage());
    if (url.pathname === '/api/closed') return json(200, await closedSessions(url.searchParams.get('without')?.split(',')));
    if (['/api/menu', '/api/panel', '/api/commands'].includes(url.pathname)) {
      const pid = url.searchParams.get('pid') ?? '';
      const state = /^\d+$/.test(pid) && liveState(pid);
      if (!state) return json(400, { error: 'Sesión inválida' });
      if (url.pathname === '/api/panel') return json(200, await readPanel(pid));
      return json(200, url.pathname === '/api/menu' ? await readMenu(pid) : await listCommands(state.cwd));
    }
    if (url.pathname === '/api/thread') {
      const body = thread(url.searchParams);
      return body ? json(200, body) : json(404, { error: 'No encontré esa conversación' });
    }
    const font = url.pathname.match(/^\/fonts\/([a-z]+\.woff2)$/)?.[1];
    if (font && fs.existsSync(new URL(font, FONTS))) {
      res.writeHead(200, { 'content-type': 'font/woff2', 'cache-control': 'max-age=604800' });
      return res.end(fs.readFileSync(new URL(font, FONTS)));
    }
    if (url.pathname === '/markdown.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(MARKDOWN));
    }
    if (url.pathname !== '/') return json(404, { error: 'No existe' });
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src blob: data:; font-src 'self'; frame-ancestors 'none'",
    });
    res.end(fs.readFileSync(PAGE));
  } catch (error) {
    console.error(error);
    json(500, { error: error.message });
  }
});

server.listen(PORT, '127.0.0.1', () => console.log(`Agent dashboard: http://localhost:${PORT}`));
