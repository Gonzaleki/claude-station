// Talks to sessions: through their Terminal.app tab, or through a hidden
// terminal when they run in the background with no tab open.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

const run = promisify(execFile);
import { renderScreen, styledLines } from './screen.js';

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

// A terminal nobody sees, attached to a background session to read its screen and type.
// "script" provides it; "cat" is there because it rejects Node's own pipes.
const [ROWS, COLUMNS] = [150, 110]; // Tall, so long requests fit whole.
// Linux's "script" takes the command as one text, so the job travels in the environment.
export const hiddenCommand = (platform) => (platform === 'linux'
  ? `cat | JOB="$1" SHELL=/bin/sh script -q -c 'stty rows ${ROWS} cols ${COLUMNS}; exec claude attach "$JOB"' /dev/null`
  : `cat | script -q /dev/null sh -c 'stty rows ${ROWS} cols ${COLUMNS}; exec claude attach "$1"' sh "$1"`);
const HIDDEN = hiddenCommand(process.platform);
const hidden = new Map(); // By pid. Attaching takes a second, so each one stays a while for the next step.

async function attached(pid) {
  let terminal = hidden.get(pid);
  if (!terminal) {
    terminal = attach(liveState(pid).jobId, () => { if (hidden.get(pid) === terminal) hidden.delete(pid); });
    hidden.set(pid, terminal);
  }
  terminal.keep();
  await terminal.ready;
  return terminal;
}

function attach(job, onExit) {
  const child = spawn('sh', ['-c', HIDDEN, 'sh', job], { stdio: ['pipe', 'pipe', 'ignore'], detached: true });
  let output = '';
  let ended = false;
  let timer;
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stdin.on('error', () => {}); // It ended early: the waits below report it.
  child.on('exit', () => { ended = true; clearTimeout(timer); onExit(); });
  const terminal = {
    screen: () => renderScreen(output, ROWS, COLUMNS),
    styled: () => styledLines(output, ROWS, COLUMNS),
    write: (text) => child.stdin.write(text),
    // The session itself keeps running.
    close: () => { onExit(); try { process.kill(-child.pid, 'SIGTERM'); } catch {} },
    keep: () => { clearTimeout(timer); timer = setTimeout(terminal.close, 15_000); },
    until: async (ready, error) => {
      for (const deadline = Date.now() + 8_000; !ready(); await sleep(50)) {
        if (Date.now() > deadline || ended) { terminal.close(); throw new Error(error); }
      }
    },
    // Until it stops drawing. While Claude works it never does, hence the limit.
    settle: async (pause = 200) => {
      for (let i = 0, size = -1; i < 8 && size !== output.length; i++) { size = output.length; await sleep(pause); }
    },
  };
  terminal.ready = terminal.until(() => output.includes(`${ESC}[?2004h`), 'No pude conectarme a la sesión').then(() => terminal.settle());
  return terminal;
}

async function sendHidden(pid, text, images) {
  const terminal = await attached(pid);
  for (const image of images) {
    assertReady(pid);
    // Read from the drawn screen: Claude can move the cursor in the middle of "[Image #1]".
    const before = attachedImages(terminal.screen());
    terminal.write(`${paste(image)}${ESC}\r`);
    await terminal.until(() => attachedImages(terminal.screen()) > before, 'Claude no tomó la imagen. Abrí la pestaña: puede haber quedado texto sin enviar');
  }
  assertReady(pid);
  terminal.write(`${asTyped(text)}\r`);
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

export const shellQuote = (text) => `'${text.replaceAll("'", `'\\''`)}'`;

export const openInTerminal = (command) => run('osascript', ['-e', `on run argv
  tell application "Terminal"
    do script (item 1 of argv)
    activate
  end tell
end run`, command], { timeout: 10_000 });

// By default Claude moves background sessions to a git worktree of their own
// before editing. These edit where they are told to, like the ones in a tab.
const BACKGROUND = ['--bg', '--settings', JSON.stringify({ worktree: { bgIsolation: 'none' } })];

// Closes the input: Claude waits 3 seconds for text there while it stays open.
export function claude(args, cwd, timeout = 30_000) {
  const running = run('claude', args, { cwd, timeout });
  running.child.stdin.end();
  return running;
}

// Returns the job id Claude prints, which is how the session is recognized once it is listed.
async function inBackground(args, cwd) {
  const { stdout } = await claude(args, cwd).catch((error) => {
    // Only the person can decide to trust a folder.
    if (/not trusted/.test(error.stderr)) throw new Error(`Claude todavía no tiene permiso para trabajar en ${cwd}. Corré "claude" en esa carpeta una vez, aceptá el aviso y volvé a intentar`);
    throw new Error(error.stderr?.trim() || error.message);
  });
  const job = stdout.match(/\b[0-9a-f]{8}\b/)?.[0];
  if (!job) throw new Error('Claude no confirmó que la abrió');
  return job;
}

// After "--", or a message that starts with a dash would be read as an option.
export function startSession(cwd, raw = '') {
  const prompt = cleanInput(raw);
  return inBackground(prompt ? [...BACKGROUND, '--', prompt] : BACKGROUND, cwd);
}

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
  hidden.get(pid)?.close(); // Two terminals of different sizes would fight over the layout.
  if (job && !(await tabOf(pid))) return openInTerminal(`claude attach ${shellQuote(job)}`);
  await inTab(pid, FOCUS);
}

// An option, or the button that closes a list where several can be marked.
const OPTION = /^\s*(❯)?\s*(\d+)\.\s+(.+?)\s*$/;
const BUTTON = /^\s+(❯)?\s{4,}(Next|Submit)$/;
const FREE_TEXT = /^(\[.\] )?(Type something else|Tell Claude what to change)/;

// Reads the menu Claude is showing: a permission, a question or a plan. The options come from
// the screen because they change between requests: "No" is not always in the same position.
export function parseMenu(screen) {
  const lines = screen.split('\n').map((line) => line.trimEnd());
  const at = lines.findLastIndex((line) => (line.match(OPTION) ?? line.match(BUTTON))?.[1]);
  if (at < 0) return null;

  let first = at;
  while (first >= 0 && !OPTION.test(lines[first])) first--;
  for (let expected = Number(lines[first]?.match(OPTION)[2]) - 1; expected >= 1; expected--) {
    do first--; while (first >= 0 && Number(lines[first].match(OPTION)?.[2]) !== expected);
  }
  if (first < 0) return null;

  const options = [];
  let selected;
  let end = first;
  for (; end < lines.length; end++) {
    const option = lines[end].match(OPTION);
    const button = options.length && lines[end].match(BUTTON);
    if (option && Number(option[2]) === options.length + 1) options.push(option[3]);
    else if (button) options.push(button[2]);
    else if (options.length && /^\s{5,}\S/.test(lines[end])) { options[options.length - 1] += `\n${lines[end].trim()}`; continue; } // Its description, or a wrapped label.
    else break;
    if (end === at) selected = options.length;
  }
  // Every menu says how to leave it. Without that line, this is a list someone wrote.
  if (!selected || !/\besc\s+to\s+cancel\b/.test(lines.slice(end).join('\n'))) return null;

  const top = lines.slice(0, first).findLastIndex((line) => /^[─▔]{20,}/.test(line));
  const text = lines.slice(top + 1, first).filter((line) => !/^\s*[╌─]+$/.test(line)).map((line) => line.replace(/^ {1,2}/, '')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  // From the line that opens the request on. Above it, the running tool's mark blinks.
  const block = screen.split('\n').slice(top + 1).join('\n');
  return { text, options, selected, writable: options.findIndex((option) => FREE_TEXT.test(option)) + 1, block };
}

const isWaiting = (pid) => liveState(pid)?.status === 'waiting';

// What the session shows, and how to type there only if it still shows that.
async function view(pid) {
  if (await tabOf(pid)) {
    return { screen: await readScreen(pid), type: async (keys, block) => await inTab(pid, TYPE_IF_UNCHANGED, keys, block) === 'ok' };
  }
  if (!isBackground(pid)) throw new Error('Esa sesión ya no está abierta');
  const terminal = await attached(pid);
  return {
    screen: terminal.screen(),
    type: (keys, block) => {
      if (!isWaiting(pid) || parseMenu(terminal.screen())?.block !== block) return false;
      terminal.write(`${keys}\r`);
      return true;
    },
  };
}

const withoutBlock = ({ block, ...menu }) => menu;

export async function readMenu(pid) {
  if (!isWaiting(pid)) return null;
  const menu = parseMenu((await view(pid)).screen);
  return menu && withoutBlock(menu);
}

// `seen` is the menu the person had in front of them. If the terminal shows
// anything else, nothing is sent: the same key could approve another request.
// Returns the next menu, if there is one: a question can have several steps.
export async function answerMenu(pid, option, seen, raw = '') {
  const changed = new Error('El pedido cambió. Leelo de nuevo antes de responder');
  if (!isWaiting(pid)) throw changed;
  const { screen, type: typeIfUnchanged } = await view(pid);
  const menu = parseMenu(screen);
  if (!menu || JSON.stringify(withoutBlock(menu)) !== JSON.stringify(seen) || !menu.options[option - 1]) throw changed;
  const text = cleanInput(raw).replace(/\s*\n\s*/g, ' ');
  if (Boolean(text) !== (option === menu.writable)) throw new Error('Escribí una respuesta');
  const steps = option - menu.selected;
  // The Enter added at the end is the only confirmation.
  const keys = `${ESC}[${steps < 0 ? 'A' : 'B'}`.repeat(Math.abs(steps)) + asTyped(text);
  if (!(await typeIfUnchanged(keys, menu.block))) throw changed;
  await sleep(500);
  return readMenu(pid);
}

// Claude's own panels, like /config: each has its own keys, so they are shown as they are.
// Only for sessions with no tab: Terminal.app adds an Enter to anything typed from here.
const KEYS = { ArrowUp: `${ESC}[A`, ArrowDown: `${ESC}[B`, ArrowRight: `${ESC}[C`, ArrowLeft: `${ESC}[D`, Enter: '\r', Escape: ESC, Tab: '\t', Backspace: '\x7f' };
const showsPanel = (pid) => {
  const state = liveState(pid);
  return state?.status === 'waiting' && state.waitingFor === 'dialog open';
};

export async function readPanel(pid) {
  if (!showsPanel(pid) || !isBackground(pid) || await tabOf(pid)) return null;
  return panelLines(await attached(pid));
}

function panelLines(terminal) {
  const lines = terminal.styled();
  const text = (line) => line.map((run) => run.text).join('');
  const top = lines.findLastIndex((line) => /^▔{20,}/.test(text(line))); // Above it is the conversation.
  const bottom = lines.findLastIndex((line) => text(line).trim());
  return lines.slice(top + 1, bottom + 1);
}

// Never while Claude asks for permission: a loose Enter there would approve it.
export async function pressKeys(pid, keys) {
  if (!keys.every((key) => Object.hasOwn(KEYS, key) || /^[^\p{C}]$/u.test(key))) throw new Error('Tecla inválida');
  if (await tabOf(pid)) throw new Error('Esta sesión tiene una pestaña abierta. Usala ahí');
  if (!isBackground(pid)) throw new Error('Esa sesión ya no está abierta');
  const terminal = await attached(pid);
  // Apart, as if typed by hand: together they would look like a paste.
  for (const key of keys) {
    if (!showsPanel(pid)) return null;
    terminal.write(KEYS[key] ?? key);
    await sleep(Object.hasOwn(KEYS, key) ? 80 : 15);
  }
  await terminal.settle(60);
  return showsPanel(pid) ? panelLines(terminal) : null;
}
