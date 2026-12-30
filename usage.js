// How much of the plan is used, and who is logged in. Both come from Claude Code itself.
import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);
const CACHE_MS = 2 * 60_000;
const HOUR = 3_600_000;
let cached;

// Claude waits for text while its input stays open.
async function claude(...args) {
  const running = run('claude', args, { cwd: os.tmpdir(), timeout: 30_000 });
  running.child.stdin.end();
  return JSON.parse((await running).stdout);
}

// "Jan 1, 2027 at 10am", in this Mac's time zone.
function parseReset(text, now) {
  const [, month, day, year, hour, minute = 0, half] = text.match(/^(\w{3}) (\d+)(?:, (\d{4}))? at (\d+)(?::(\d+))?(am|pm)/) ?? [];
  if (!month) return null;
  const at = new Date(`${month} ${day}, ${year ?? new Date(now).getFullYear()}`);
  at.setHours((hour % 12) + (half === 'pm' ? 12 : 0), minute);
  return at.getTime() || null;
}

export function parseUsage(text, now = Date.now()) {
  return [...text.matchAll(/^Current (session|week)(?: \((.+?)\))?: (\d+)% used.*?(?:resets (.+))?$/gm)].map(([, period, scope, used, reset = '']) => {
    const resetsAt = parseReset(reset, now);
    const length = period === 'session' ? 5 * HOUR : 7 * 24 * HOUR;
    return {
      name: period === 'session' ? 'Sesión actual' : `Semana (${scope === 'all models' ? 'todos' : scope})`,
      used: Number(used),
      resetsAt,
      elapsed: resetsAt && Math.min(100, Math.max(0, 100 - (resetsAt - now) / length * 100)),
    };
  });
}

// "/usage" is answered without calling a model, so it costs no tokens. It runs without the
// person's settings and MCP servers: their hooks have nothing to do here.
async function read() {
  const account = await claude('auth', 'status');
  const usage = await claude('-p', '/usage', '--output-format', 'json', '--no-session-persistence', '--setting-sources=', '--strict-mcp-config');
  return { limits: parseUsage(usage.result ?? ''), user: account.email ?? '', organization: account.orgName ?? '' };
}

// What the person has to do before Claude Code can work here, if that is why it failed.
export function setupNeeded({ code, stdout }) {
  if (code === 'ENOENT') return 'install';
  try { return JSON.parse(stdout).loggedIn === false ? 'login' : undefined; } // "auth status" exits with an error then.
  catch { return undefined; }
}

export function readUsage() {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.usage;
  const usage = read().catch((error) => {
    const setup = setupNeeded(error);
    if (!setup) throw error;
    cached = undefined; // It should be noticed as soon as it is done.
    return { setup };
  });
  cached = { at: Date.now(), usage };
  usage.catch(() => { cached = undefined; });
  return usage;
}
