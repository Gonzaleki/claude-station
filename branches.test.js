import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { countChanges, listFolders, parseStatus, readBranches } from './branches.js';

test('two worktrees editing the same file are told so before merging, even if one has not committed yet', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branches-')));
  const root = path.join(dir, 'app');
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe' });
  const write = (tree, file, text) => fs.writeFileSync(path.join(dir, tree, file), text);
  fs.mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  for (const file of ['shared', 'other']) write('app', file, 'x');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'first');
  git(root, 'worktree', 'add', '-q', '-b', 'a', path.join(dir, 'wt-a'));
  git(root, 'worktree', 'add', '-q', '-b', 'b', path.join(dir, 'wt-b'));
  write('wt-a', 'shared', 'a');
  git(path.join(dir, 'wt-a'), 'commit', '-qam', 'a');
  write('wt-b', 'shared', 'b');
  write('app', 'other', 'main moved');
  git(root, 'commit', '-qam', 'second');

  const { main, worktrees } = await readBranches(root);
  assert.equal(main, 'main');
  assert.deepEqual(worktrees.map(({ folder, principal, branch, ahead, behind, uncommitted, shared }) => ({ folder, principal, branch, ahead, behind, uncommitted, shared })), [
    { folder: 'app', principal: true, branch: 'main', ahead: 0, behind: 0, uncommitted: 0, shared: [] },
    { folder: 'wt-a', principal: false, branch: 'a', ahead: 1, behind: 1, uncommitted: 0, shared: [{ file: 'shared', with: ['wt-b'] }] },
    { folder: 'wt-b', principal: false, branch: 'b', ahead: 0, behind: 1, uncommitted: 1, shared: [{ file: 'shared', with: ['wt-a'] }] },
  ]);

  // A new session can start in any of them, and is told which ones hold unfinished work.
  fs.mkdirSync(path.join(dir, 'notes'));
  assert.deepEqual((await countChanges(await listFolders(dir))).map(({ repo, folder, uncommitted }) => [repo, folder, uncommitted]),
    [['', path.basename(dir), undefined], ['app', 'app', 0], ['app', 'wt-a', 0], ['app', 'wt-b', 1]]);
  fs.rmSync(dir, { recursive: true });
});

test('a renamed file counts as one change', () => {
  assert.deepEqual(parseStatus('R  new\0old\0?? notes\0'), [{ file: 'new', untracked: false }, { file: 'notes', untracked: true }]);
});
