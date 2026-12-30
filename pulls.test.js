import test from 'node:test';
import assert from 'node:assert/strict';
import { choosePull } from './pulls.js';

const pull = (number, state, extra) => ({ number, url: `u${number}`, state, isDraft: false, isCrossRepository: false, ...extra });

test('the link goes to the pull request being worked on, not to an older or a foreign one', () => {
  assert.equal(choosePull([pull(3, 'CLOSED'), pull(2, 'OPEN')]).number, 2);
  assert.equal(choosePull([pull(9, 'OPEN', { isCrossRepository: true }), pull(1, 'MERGED')]).number, 1);
  assert.equal(choosePull([]), null);
});
