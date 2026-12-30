import test from 'node:test';
import assert from 'node:assert/strict';
import { toSuggestion } from './commands.js';

test('a plugin skill is shortened only if Claude Code accepts the short name, or the suggestion would not run', () => {
  assert.equal(toSuggestion({ name: 'my-plugin:start-issue', aliases: ['start-issue'] }).name, 'start-issue');
  assert.equal(toSuggestion({ name: 'my-plugin:opsx:apply' }).name, 'my-plugin:opsx:apply');
});
