import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Thread, branchOf, issueOf, lastBranch, listClosed, listSubagents, readThread } from './transcripts.js';

const user = (content, extra = {}) => ({ type: 'user', uuid: 'u', message: { content }, ...extra });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agent-dashboard-'));

test('only what the person wrote shows as their message, or cards would display harness noise as the last prompt', () => {
  const thread = new Thread();
  thread.add(user('arreglá el bug', { origin: { kind: 'human' } }));
  thread.add(user('<task-notification>x</task-notification>', { origin: { kind: 'task-notification' } }));
  thread.add(user('caveat', { isMeta: true }));
  thread.add(user('<local-command-stdout>ok</local-command-stdout>'));
  thread.add(user('[Request interrupted by user for tool use]'));
  thread.add({ type: 'attachment', uuid: 'q', attachment: { type: 'queued_command', prompt: 'y sumá tests', origin: { kind: 'human' } } });
  assert.deepEqual(thread.items.map((i) => i.text), ['arreglá el bug', 'y sumá tests']);
});

test('a line still being written is picked up once complete, so live threads never lose messages', () => {
  const file = path.join(tmp(), 's.jsonl');
  const line = JSON.stringify(user('añadí ñandúes'));
  fs.writeFileSync(file, line.slice(0, 50));
  assert.equal(readThread(file).items.length, 0);
  fs.appendFileSync(file, `${line.slice(50)}\n`);
  assert.deepEqual(readThread(file).items.map((i) => i.text), ['añadí ñandúes']);
});

test('an unfinished subagent that went silent is not reported as working', () => {
  const dir = tmp();
  const subagents = path.join(dir, 's', 'subagents');
  fs.mkdirSync(subagents, { recursive: true });
  for (const [id, finished] of [['done', true], ['open', false]]) {
    fs.writeFileSync(path.join(subagents, `agent-${id}.jsonl`), '');
    fs.writeFileSync(path.join(subagents, `agent-${id}.meta.json`), JSON.stringify({ finished }));
  }
  const statuses = (now) => Object.fromEntries(listSubagents(path.join(dir, 's.jsonl'), now).map((a) => [a.id, a.status]));
  assert.deepEqual(statuses(Date.now()), { done: 'finished', open: 'working' });
  assert.deepEqual(statuses(Date.now() + 3_600_000), { done: 'finished', open: 'quiet' });
});

test('the issue comes from the session name first, and project ids are not mistaken for issues', () => {
  const items = [{ role: 'user', text: 'seguí con P-ENG-3 y ENG-7' }];
  assert.equal(issueOf('ENG-12 x', items), 'ENG-12');
  assert.equal(issueOf('x', items), 'ENG-7');
});

test('a response split across lines is counted once, or consumption would look more than double', () => {
  const thread = new Thread();
  const usage = { input_tokens: 1, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 20 };
  for (const text of ['a', 'b']) thread.add({ type: 'assistant', uuid: text, message: { id: 'm1', usage, content: [{ type: 'text', text }] } });
  thread.add({ type: 'assistant', uuid: 'c', message: { id: 'm2', usage, content: [] } });
  assert.deepEqual(thread.tokens, { fresh: 242, cached: 10000 });
});

test('only closed conversations with something to resume are offered, from the folder they started in', () => {
  const root = tmp();
  const project = path.join(root, 'p');
  fs.mkdirSync(project);
  const write = (id, ...entries) => fs.writeFileSync(path.join(project, `${id}.jsonl`), entries.map((e) => JSON.stringify(e)).join('\n'));
  const start = { cwd: root, entrypoint: 'cli' };
  write('closed', start, { cwd: '/otra' }, { aiTitle: 'Viejo' }, { aiTitle: 'Nombre' }, { lastPrompt: 'hola' });
  write('open', start, { lastPrompt: 'hola' });
  write('empty', start);
  write('script', { cwd: root, entrypoint: 'sdk-cli' }, { lastPrompt: 'hola' });
  assert.deepEqual(listClosed(root, new Set(['open'])).map(({ id, name, cwd }) => ({ id, name, cwd })), [{ id: 'closed', name: 'Nombre', cwd: root }]);
});

test('a worktree is told apart from the main checkout, since the same branch name says nothing about where edits land', () => {
  const root = tmp();
  const main = path.join(root, 'app');
  const gitDir = path.join(main, '.git', 'worktrees', 'app-wt-1');
  fs.mkdirSync(gitDir, { recursive: true });
  fs.mkdirSync(path.join(root, 'app-wt-1', 'app'), { recursive: true });
  fs.writeFileSync(path.join(main, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(gitDir, 'HEAD'), 'ref: refs/heads/fix/x\n');
  fs.writeFileSync(path.join(root, 'app-wt-1', '.git'), `gitdir: ${gitDir}\n`);
  const thread = new Thread();
  for (const cwd of [root, main, path.join(root, 'app-wt-1'), root]) thread.add({ cwd });
  assert.equal(lastBranch(thread.folders).branch, 'fix/x', 'stepping out of the repo does not lose the work');
  assert.equal(lastBranch([root]), null);
  assert.deepEqual(branchOf(main), { root: main, repo: 'app', folder: 'app', worktree: false, branch: 'main' });
  assert.deepEqual(branchOf(path.join(root, 'app-wt-1', 'app')), { root: main, repo: 'app', folder: 'app-wt-1', worktree: true, branch: 'fix/x' });
});

test('the size of the conversation drops when compacted, or the advice to compact would never go away', () => {
  const thread = new Thread();
  const reply = (id, model, usage) => thread.add({ type: 'assistant', uuid: id, message: { id, model, usage, content: [] } });
  reply('a', 'claude-opus-5-6', { input_tokens: 1, cache_creation_input_tokens: 1000, cache_read_input_tokens: 299_000, output_tokens: 99 });
  assert.equal(thread.context, 300_100);
  reply('error', '<synthetic>', { input_tokens: 0, output_tokens: 0 });
  assert.equal(thread.context, 300_100, 'an API error does not empty the conversation');
  thread.add({ type: 'system', subtype: 'compact_boundary' });
  assert.equal(thread.context, 0);
  reply('b', 'claude-opus-5-6', { input_tokens: 1, cache_creation_input_tokens: 20_000, cache_read_input_tokens: 0, output_tokens: 9 });
  assert.equal(thread.context, 20_010);
});
