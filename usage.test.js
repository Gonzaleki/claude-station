import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUsage, setupNeeded } from './usage.js';

// Captured from Claude Code 2.1.358.
const USAGE = `You are currently using your subscription to power your Claude Code usage

Current session: 11% used · 3h 10m of 5h · resets Dec 30 at 2:40pm (America/Buenos_Aires)
Current week (all models): 4% used · day 6 of 7 · resets Jan 1, 2027 at 10am (America/Buenos_Aires)
Current week (Fable): 0% used · resets Jan 1, 2027 at 10am (America/Buenos_Aires)

Last 24h · 751 requests · 9 sessions
  83%  Start fresh when you switch tasks · run /clear`;

test('each limit keeps its own usage and reset, or the footer would show room that is not there', () => {
  const limits = parseUsage(USAGE, new Date(2026, 11, 30, 12, 40).getTime());
  assert.deepEqual(limits.map(({ name, used, resetsAt }) => [name, used, resetsAt]), [
    ['Sesión actual', 11, new Date(2026, 11, 30, 14, 40).getTime()],
    ['Semana (todos)', 4, new Date(2027, 0, 1, 10).getTime()],
    ['Semana (Fable)', 0, new Date(2027, 0, 1, 10).getTime()],
  ]);
  assert.equal(limits[0].elapsed, 60, '3 of the 5 hours have gone by');
});

test('a first-time user is told what is missing, and nobody is sent to log in over an unrelated failure', () => {
  assert.equal(setupNeeded({ code: 'ENOENT' }), 'install');
  assert.equal(setupNeeded({ code: 1, stdout: '{ "loggedIn": false, "authMethod": "none" }' }), 'login');
  assert.equal(setupNeeded({ killed: true, code: null, stdout: '' }), undefined, 'a timeout');
  assert.equal(setupNeeded({ code: 1, stdout: '{ "is_error": true, "result": "Overloaded" }' }), undefined);
});
