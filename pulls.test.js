import test from 'node:test';
import assert from 'node:assert/strict';
import { choosePull, readChecks } from './pulls.js';

const pull = (number, state, extra) => ({ number, url: `u${number}`, state, isDraft: false, isCrossRepository: false, ...extra });

test('the link goes to the pull request being worked on, not to an older or a foreign one', () => {
  assert.equal(choosePull([pull(3, 'CLOSED'), pull(2, 'OPEN')]).number, 2);
  assert.equal(choosePull([pull(9, 'OPEN', { isCrossRepository: true }), pull(1, 'MERGED')]).number, 1);
  assert.equal(choosePull([]), null);
});

const check = (name, conclusion, startedAt, workflowName = 'CI') => ({ name, conclusion, startedAt, workflowName });

test('a failure that was run again and passed no longer needs anyone', () => {
  assert.deepEqual(readChecks([check('rspec', 'SUCCESS', '2'), check('rspec', 'FAILURE', '1')]), { state: 'passed', failed: [], running: 0, total: 1 });
});

test('a failure is not hidden by a later skipped run, nor by the checks still running', () => {
  assert.deepEqual(readChecks([check('rspec', 'CANCELLED', '1'), check('rspec', 'SKIPPED', '2'), check('lint', '', '1')]), { state: 'failed', failed: ['rspec'], running: 1, total: 2 });
});

test('without checks that ran, it does not claim they passed', () => {
  assert.equal(readChecks([check('deploy', 'SKIPPED', '1')]).state, '');
});
