// The slash commands Claude Code offers in a folder: built-in, skills and plugins.
import { spawn } from 'node:child_process';

const CACHE_MS = 5 * 60_000;
const cache = new Map();

// Asks a separate Claude process to start and list them. It never gets a prompt, so it uses no tokens.
function ask(cwd) {
  return new Promise((resolve, reject) => {
    const claude = spawn('claude', ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence'], { cwd, stdio: ['pipe', 'pipe', 'ignore'] });
    const finish = (settle, value) => { clearTimeout(timer); claude.kill(); settle(value); };
    const timer = setTimeout(() => finish(reject, new Error('Claude no respondió la lista de comandos')), 20_000);
    claude.on('error', (error) => finish(reject, error));
    claude.on('exit', () => finish(reject, new Error('No pude leer la lista de comandos')));
    claude.stdin.on('error', () => {}); // Reported by "exit".
    let output = '';
    claude.stdout.setEncoding('utf8').on('data', (chunk) => {
      output += chunk;
      const lines = output.split('\n');
      output = lines.pop();
      for (const line of lines) {
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message.type === 'control_response') finish(resolve, message.response.response?.commands ?? []);
      }
    });
    claude.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: 'commands', request: { subtype: 'initialize' } })}\n`);
  });
}

// "my-plugin:start-issue" is offered as "start-issue" only when Claude Code accepts that short form.
export function toSuggestion({ name, description = '', argumentHint = '', aliases = [] }) {
  const short = name.slice(name.lastIndexOf(':') + 1);
  const useShort = short !== name && aliases.includes(short);
  return {
    name: useShort ? short : name,
    from: useShort ? name.slice(0, name.lastIndexOf(':')) : '',
    aliases: aliases.filter((alias) => alias !== short),
    hint: argumentHint,
    description: description.replace(/^\([\w-]+\) /, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').slice(0, 200),
  };
}

export function listCommands(cwd) {
  const cached = cache.get(cwd);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.commands;
  const commands = ask(cwd).then((list) => list.filter(({ name }) => !name.startsWith('__')).map(toSuggestion));
  cache.set(cwd, { at: Date.now(), commands });
  commands.catch(() => cache.delete(cwd));
  return commands;
}
