// The MCP servers Claude Code knows, and logging in to them. All through its own commands.
import { claude, openInTerminal, shellQuote } from './terminal.js';

const CONNECTOR = 'claude.ai '; // Set up in the person's claude.ai account, not in this Mac.

// The command and the URL are left out: they can hold keys.
export function parseServers(text) {
  return [...text.matchAll(/^(.+?): .*?( \((?:HTTP|SSE)\))? - ([^\w\s]) (.+)$/gmu)].map(([, name, remote, mark, detail]) => {
    const connector = name.startsWith(CONNECTOR);
    const state = mark === '✔' ? 'connected' : /^Needs authentication/.test(detail) ? 'login' : mark === '✘' ? 'failed' : 'other';
    return { name, connector, state, detail: detail.slice(0, 200), canLogout: state === 'connected' && !connector && Boolean(remote) };
  });
}

let listing; // It checks every server, which takes about 10 seconds: two pages share one check.
export function listServers(cwd) {
  listing ??= claude(['mcp', 'list'], cwd, 60_000).then(({ stdout }) => parseServers(stdout)).finally(() => { listing = undefined; });
  return listing;
}

const NAME = /^[^-\p{C}][^\p{C}]*$/u; // Not an option.
const checked = (name) => { if (!NAME.test(name)) throw new Error('MCP inválido'); return name; };

// Both end in the browser. Only the ones set up in this Mac need a terminal to wait for the answer.
export const login = (name, cwd) => checked(name).startsWith(CONNECTOR)
  ? claude(['mcp', 'login', name], cwd)
  : openInTerminal(`cd ${shellQuote(cwd)} && claude mcp login ${shellQuote(name)}`);

export const logout = (name, cwd) => claude(['mcp', 'logout', checked(name)], cwd);
