import test from 'node:test';
import assert from 'node:assert/strict';
import { login, parseServers } from './mcp.js';

const LIST = `Checking MCP server health…

claude.ai Slack: https://mcp.slack.com/mcp - ✔ Connected
claude.ai Asana: https://mcp.asana.com/sse - ✘ Failed to connect — HTTP 410: Error - gone
plugin:tools:disker: https://x.social/mcp?key=secret (HTTP) - ! Needs authentication
figma: https://mcp.figma.com/mcp (HTTP) - ✔ Connected
files: npx -y files --token secret - ✔ Connected
`;

test('each server offers only what works for it: Claude Code cannot log out of a claude.ai connector or a local command', () => {
  assert.deepEqual(parseServers(LIST).map(({ name, connector, state, canLogout }) => [name, connector, state, canLogout]), [
    ['claude.ai Slack', true, 'connected', false],
    ['claude.ai Asana', true, 'failed', false],
    ['plugin:tools:disker', false, 'login', false],
    ['figma', false, 'connected', true],
    ['files', false, 'connected', false],
  ]);
});

test('keys in a URL or a command never reach the page', () => {
  assert.doesNotMatch(JSON.stringify(parseServers(LIST)), /secret/);
});

test('a name cannot be read as an option of the command', () => {
  assert.throws(() => login('--help', '/'), /inválido/);
});
