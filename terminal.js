// Talks to sessions: through their Terminal.app tab, or through a hidden
// terminal when they run in the background with no tab open.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

const run = promisify(execFile);
const ESC = '\x1b';
const paste = (text) => `${ESC}[200~${text}${ESC}[201~`; // Bracketed paste: line breaks don't submit.

// Claude Code's own live state for a session: status, waitingFor, sessionId.
export function liveState(pid) {
  try {
    return JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude', 'sessions', `${pid}.json`), 'utf8'));
  } catch { return null; }
}

// While Claude shows a permission or a question, Enter picks the highlighted
// option. Sending a prompt then could approve something nobody read.
export const canReceivePrompt = (state) => ['idle', 'busy', 'shell'].includes(state?.status);

// Escape codes inside the text would end the paste early and act as key presses.
export const cleanInput = (text) => text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').trim();

const script = (action) => `
on run argv
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        if tty of t is item 1 of argv then
          ${action}
        end if
      end repeat
    end repeat
  end tell
  return "missing"
end run`;

// "do script" types the text and always adds an Enter.
const TYPE = script('do script (item 2 of argv) in t\nreturn "ok"');
const TYPE_IF_UNCHANGED = script(`if (history of t) does not end with (item 3 of argv) then return "changed"
          do script (item 2 of argv) in t
          return "ok"`);
const READ = script('return "ok" & (history of t)');
const FOCUS = script(`set selected tab of w to t
          set index of w to 1
          activate
          return "ok"`);

// Where each session can be seen: its own tab, or for background ones the tab running "claude attach".
export async function openTabs() {
  const { stdout } = await run('ps', ['-axo', 'pid=,ppid=,tty=,command='], { maxBuffer: 16 * 1024 * 1024 });
  return parseTabs(stdout);
}

export function parseTabs(output) {
  const byPid = new Map();
  const byJob = new Map();
  const rows = output.split('\n').map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)).filter(Boolean);
  const commands = new Map(rows.map(([, pid, , , command]) => [pid, command]));
  for (const [, pid, parent, tty, command] of rows) {
    const [program, action, job] = command.split(/\s+/);
    if (path.basename(program) !== 'claude' || !tty.startsWith('ttys')) continue;
    if (action !== 'attach') byPid.set(pid, `/dev/${tty}`);
    else if (!commands.get(parent)?.startsWith('script ')) byJob.set(job, `/dev/${tty}`); // Not our hidden terminal.
  }
  return { of: (pid, job) => (job ? byJob.get(job) : byPid.get(String(pid))) ?? null };
}

const isBackground = (pid) => Boolean(liveState(pid)?.jobId);
const tabOf = async (pid) => (await openTabs()).of(pid, liveState(pid)?.jobId);

async function inTab(pid, source, ...args) {
  const tab = await tabOf(pid);
  if (!tab) throw new Error(isBackground(pid) ? 'Esta sesión no tiene una pestaña abierta' : 'Esa sesión ya no está abierta');
  const result = await run('osascript', ['-e', source, tab, ...args], { timeout: 10_000, maxBuffer: 64 * 1024 * 1024 });
  const output = result.stdout.replace(/\n$/, ''); // osascript adds one line break.
  if (output === 'missing') throw new Error('No encontré la pestaña de esa sesión en Terminal');
  return output;
}

const readScreen = async (pid) => (await inTab(pid, READ)).slice(2);

function assertReady(pid) {
  if (!canReceivePrompt(liveState(pid))) throw new Error('Claude está esperando una respuesta. Contestala primero');
}

// Attaches to a background session in a terminal nobody sees, types, and leaves.
// "script" provides that terminal; "cat" is there because it rejects Node's own pipes.
const HIDDEN = `cat | script -q /dev/null sh -c 'stty rows 50 cols 160; exec claude attach "$1"' sh "$1"`;

async function sendHidden(pid, text, images) {
  const terminal = spawn('sh', ['-c', HIDDEN, 'sh', liveState(pid).jobId], { stdio: ['pipe', 'pipe', 'ignore'], detached: true });
  let output = '';
  terminal.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  terminal.stdin.on('error', () => {}); // It ended early: the waits below report it.
  const until = async (ready, error) => {
    for (const deadline = Date.now() + 8_000; !ready(); await sleep(50)) {
      if (Date.now() > deadline || terminal.exitCode !== null) throw new Error(error);
    }
  };
  try {
    await until(() => output.includes(`${ESC}[?2004h`), 'No pude conectarme a la sesión');
    for (let size = -1; size !== output.length;) { size = output.length; await sleep(250); } // Finished drawing.
    for (const image of images) {
      assertReady(pid);
      output = '';
      terminal.stdin.write(`${paste(image)}${ESC}\r`);
      await until(() => /Image\P{L}{0,12}#/u.test(output), 'Claude no tomó la imagen. Abrí la pestaña: puede haber quedado texto sin enviar');
    }
    assertReady(pid);
    terminal.stdin.write(`${asTyped(text)}\r`);
    await sleep(800); // Leaving at once could drop the last keys.
  } finally {
    try { process.kill(-terminal.pid, 'SIGTERM'); } catch {} // The session itself keeps running.
  }
}

async function type(pid, text) {
  assertReady(pid);
  await inTab(pid, TYPE, text);
}

// Attachments sitting in the input box, which is the last "❯" on screen.
export const attachedImages = (screen) =>
  (screen.slice(screen.lastIndexOf('\n❯') + 1).match(/\[Image #\d+\]/g) ?? []).length;

// Claude attaches pasted image paths. Any other file goes as a path it can read.
export function splitFiles(text, files) {
  const images = files.filter((file) => /\.(png|jpe?g|gif|webp)$/i.test(file));
  const others = files.filter((file) => !images.includes(file));
  return { images, text: [text, others.length && `Archivos adjuntos:\n${others.join('\n')}`].filter(Boolean).join('\n\n') };
}

// Claude marks a long or many-lined paste as pasted content, which weighs less
// than the person's own words. Short pieces joined by Escape+Enter (a line
// break in the input) arrive as typed text.
export const asTyped = (text) => text.split('\n')
  .map((line) => (line.match(/.{1,200}/gsu) ?? []).map(paste).join(''))
  .join(`${ESC}\r`);

export async function sendPrompt(pid, raw, files = []) {
  const { images, text } = splitFiles(cleanInput(raw), files);
  if (!text && !images.length) throw new Error('El mensaje está vacío');
  if (isBackground(pid) && !(await tabOf(pid))) return sendHidden(pid, text, images);
  for (const image of images) {
    // Claude turns a pasted image path into an attachment, but takes a moment.
    // Escape before the Enter makes it a line break; submitting now would lose the image.
    const before = attachedImages(await readScreen(pid));
    await type(pid, paste(image) + ESC);
    const deadline = Date.now() + 8_000;
    while (attachedImages(await readScreen(pid)) <= before) {
      if (Date.now() > deadline) throw new Error('Claude no tomó la imagen. Revisá la pestaña: puede haber quedado texto sin enviar');
      await sleep(150);
    }
  }
  await type(pid, asTyped(text));
}

const shellQuote = (text) => `'${text.replaceAll("'", `'\\''`)}'`;

const openInTerminal = (command) => run('osascript', ['-e', `on run argv
  tell application "Terminal"
    do script (item 1 of argv)
    activate
  end tell
end run`, command], { timeout: 10_000 });

// By default Claude moves background sessions to a git worktree of their own
// before editing. These edit where they are told to, like the ones in a tab.
const BACKGROUND = ['--bg', '--settings', JSON.stringify({ worktree: { bgIsolation: 'none' } })];

// Closes the input: Claude waits 3 seconds for text there while it stays open.
function claude(args, cwd) {
  const running = run('claude', args, { cwd, timeout: 30_000 });
  running.child.stdin.end();
  return running;
}

// Returns the job id Claude prints, which is how the session is recognized once it is listed.
async function inBackground(args, cwd) {
  const { stdout } = await claude(args, cwd);
  const job = stdout.match(/\b[0-9a-f]{8}\b/)?.[0];
  if (!job) throw new Error('Claude no confirmó que la abrió');
  return job;
}

export const startSession = (cwd) => inBackground(BACKGROUND, cwd);

// One that already ran in the background is restarted: "--bg --resume" would continue a copy of it.
export function resumeSession({ cwd, id }) {
  const job = jobOf(id);
  return inBackground(job ? ['respawn', job] : [...BACKGROUND, '--resume', id], cwd);
}

function jobOf(sessionId) {
  const jobs = path.join(os.homedir(), '.claude', 'jobs');
  if (!fs.existsSync(jobs)) return undefined;
  return fs.readdirSync(jobs).find((job) => {
    try { return JSON.parse(fs.readFileSync(path.join(jobs, job, 'state.json'), 'utf8')).resumeSessionId === sessionId; }
    catch { return false; }
  });
}

// The conversation is kept, so it can be resumed later.
export async function stopSession(pid) {
  const job = liveState(pid)?.jobId;
  if (job) return claude(['stop', job]);
  if (!(await tabOf(pid))) throw new Error('Esa sesión ya no está abierta'); // Also makes sure the pid is Claude's.
  if (await startedBy(pid)) throw new Error('El panel corre dentro de esa sesión y se cerraría también. Cerrala desde su pestaña');
  process.kill(Number(pid), 'SIGTERM');
}

// Whether this server was started from that session.
async function startedBy(pid) {
  const { stdout } = await run('ps', ['-axo', 'pid=,ppid=']);
  const parents = new Map(stdout.trim().split('\n').map((line) => line.trim().split(/\s+/)));
  for (let id = String(process.pid); id; id = parents.get(id)) if (id === String(pid)) return true;
  return false;
}

export async function showTab(pid) {
  const job = liveState(pid)?.jobId;
  if (job && !(await tabOf(pid))) return openInTerminal(`claude attach ${shellQuote(job)}`);
  await inTab(pid, FOCUS);
}

const OPTION = /^\s*(❯)?\s*(\d+)\.\s+(.+?)\s*$/;

// Reads the menu Claude is showing. The options come from the screen because
// they change between requests: "No" is not always in the same position.
export function parseMenu(screen) {
  const lines = screen.split('\n').map((line) => line.trimEnd());
  const at = lines.findLastIndex((line) => line.match(OPTION)?.[1]);
  if (at < 0) return null;
  const selected = Number(lines[at].match(OPTION)[2]);

  let first = at;
  for (let expected = selected - 1; expected >= 1; expected--) {
    do first--; while (first >= 0 && Number(lines[first].match(OPTION)?.[2]) !== expected);
    if (first < 0) return null;
  }
  const options = [];
  for (const line of lines.slice(first)) {
    const match = line.match(OPTION);
    if (match && Number(match[2]) === options.length + 1) options.push(match[3]);
    else if (options.length && /^\s{5,}\S/.test(line)) options[options.length - 1] += ` ${line.trim()}`; // Wrapped label.
    else break;
  }
  const top = lines.slice(0, first).findLastIndex((line) => /^─{20,}/.test(line));
  const text = lines.slice(top + 1, first).filter((line) => !/^\s*[╌─]+$/.test(line)).map((line) => line.replace(/^ /, '')).join('\n').trim();
  // From the line that opens the request on. Above it, the running tool's mark blinks.
  const block = screen.split('\n').slice(top + 1).join('\n');
  return { text, options, selected, block };
}

const isPermission = (pid) => {
  const state = liveState(pid);
  return state?.status === 'waiting' && state.waitingFor === 'permission prompt';
};

export async function readPermission(pid) {
  const menu = isPermission(pid) && await tabOf(pid) ? parseMenu(await readScreen(pid)) : null;
  return menu && { text: menu.text, options: menu.options, selected: menu.selected };
}

// `seen` is the menu the person had in front of them. If the terminal shows
// anything else, nothing is sent: the same key could approve another request.
export async function answerPermission(pid, option, seen) {
  const changed = new Error('El pedido cambió. Leelo de nuevo antes de responder');
  if (!isPermission(pid)) throw changed;
  const { block, ...menu } = parseMenu(await readScreen(pid)) ?? {};
  if (!block || JSON.stringify(menu) !== JSON.stringify(seen) || !menu.options[option - 1]) throw changed;
  const steps = option - menu.selected;
  const keys = `${ESC}[${steps < 0 ? 'A' : 'B'}`.repeat(Math.abs(steps));
  // Checked again inside the script, right before typing. The Enter it adds is the only confirmation.
  if (await inTab(pid, TYPE_IF_UNCHANGED, keys, block) !== 'ok') throw changed;
}
