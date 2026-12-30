// How far each worktree of a repo is from its main branch. Only reads, except fetchMain.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { branchOf } from './transcripts.js';

const run = promisify(execFile);
// Rewritten by tools in every worktree, so sharing them says nothing.
const GENERATED = new Set(['app/javascript/locales.json']);

// Without optional locks: "status" would otherwise lock the index while a session is committing.
async function git(dir, ...args) {
  const { stdout } = await run('git', ['--no-optional-locks', '-C', dir, ...args], {
    timeout: 30_000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return stdout;
}
const attempt = (...args) => git(...args).then((out) => out.trim(), () => '');

// The remote one if there is any: the local main is usually behind.
async function mainOf(root) {
  const head = await attempt(root, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD');
  for (const ref of [head, 'origin/main', 'origin/master', 'main', 'master']) {
    if (ref && await attempt(root, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`)) return { ref, name: ref.replace(/^origin\//, ''), remote: ref.startsWith('origin/') };
  }
  throw new Error('no encontré su branch principal');
}

export function parseStatus(output) {
  const parts = output.split('\0').filter(Boolean);
  const changes = [];
  for (let i = 0; i < parts.length; i++) {
    changes.push({ file: parts[i].slice(3), untracked: parts[i].startsWith('??') });
    if (/^(R|C|.R|.C)/.test(parts[i])) i++; // Followed by the name it had.
  }
  return changes;
}

// The main checkout comes first.
async function listWorktrees(root) {
  const list = await git(root, 'worktree', 'list', '--porcelain');
  return list.trim().split('\n\n').map((block) => Object.fromEntries(block.split('\n').map((line) => [line.split(' ')[0], line.slice(line.indexOf(' ') + 1)])))
    .filter((tree) => tree.HEAD && !('prunable' in tree))
    .map((tree) => ({ path: tree.worktree, branch: tree.branch?.replace('refs/heads/', '') ?? tree.HEAD.slice(0, 8) }));
}

// Where a session can start: this folder, and every worktree of the repos in it.
export async function listFolders(dir) {
  const inside = fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name));
  const roots = [...new Set([dir, ...inside].map((folder) => branchOf(folder)?.root).filter(Boolean))];
  const trees = await Promise.all(roots.map((root) => listWorktrees(root).then(
    (list) => list.map((tree) => ({ ...tree, repo: path.basename(root), folder: path.basename(tree.path) })), () => [])));
  return [{ path: dir, repo: '', folder: path.basename(dir), branch: '' }, ...trees.flat().filter((tree) => tree.path !== dir)];
}

// Apart from the list: with many large worktrees it takes seconds.
export const countChanges = (folders) => Promise.all(folders.map(async (folder) => folder.repo
  ? { ...folder, uncommitted: await git(folder.path, 'status', '--porcelain', '-z').then((out) => parseStatus(out).length, () => undefined) }
  : folder));

async function readWorktree(dir, branch, main) {
  const [counts, status, committed, base] = await Promise.all([
    git(dir, 'rev-list', '--left-right', '--count', `${main.ref}...HEAD`),
    git(dir, 'status', '--porcelain', '-z'),
    git(dir, 'diff', '--name-only', '-z', `${main.ref}...HEAD`),
    git(dir, 'merge-base', main.ref, 'HEAD').then((commit) => git(dir, 'log', '-1', '--format=%ct', commit.trim())),
  ]);
  const [behind, ahead] = counts.trim().split(/\s+/).map(Number);
  const changes = parseStatus(status);
  const files = new Set([...committed.split('\0'), ...changes.filter((c) => !c.untracked).map((c) => c.file)].filter((file) => file && !GENERATED.has(file)));
  return { folder: path.basename(dir), branch, ahead, behind, base: base.trim() * 1000, uncommitted: changes.length, files };
}

// Each worktree keeps the date of its own fetches, but they all update the same main.
function lastFetch(root) {
  const gitDir = path.join(root, '.git');
  const worktrees = path.join(gitDir, 'worktrees');
  const dirs = [gitDir, ...(fs.existsSync(worktrees) ? fs.readdirSync(worktrees).map((name) => path.join(worktrees, name)) : [])];
  return Math.max(0, ...dirs.map((dir) => fs.statSync(path.join(dir, 'FETCH_HEAD'), { throwIfNoEntry: false })?.mtimeMs ?? 0));
}

export async function readBranches(root) {
  const repo = path.basename(root);
  try {
    const main = await mainOf(root);
    const [found, date] = await Promise.all([listWorktrees(root), git(root, 'log', '-1', '--format=%ct', main.ref)]);
    const trees = await Promise.all(found.map(async (tree) => ({
      ...await readWorktree(tree.path, tree.branch, main),
      principal: tree === found[0],
    })));
    const worktrees = trees.map(({ files, ...tree }) => ({
      ...tree,
      shared: [...files].map((file) => ({ file, with: trees.filter((other) => other.folder !== tree.folder && other.files.has(file)).map((other) => other.folder) })).filter((s) => s.with.length),
    }));
    return { root, repo, main: main.name, date: date.trim() * 1000, fetched: main.remote ? lastFetch(root) : null, worktrees };
  } catch (error) {
    return { root, repo, error: error.stderr?.trim() || error.message };
  }
}

// Only moves origin/main: no branch or file of the person changes.
export async function fetchMain(root) {
  const main = await mainOf(root);
  if (!main.remote) throw new Error('Ese repo no tiene un remoto');
  await git(root, 'fetch', '--quiet', 'origin', main.name);
}
