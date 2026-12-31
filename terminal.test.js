import test from 'node:test';
import assert from 'node:assert/strict';
import { asTyped, attachedImages, canReceivePrompt, cleanInput, hiddenCommand, parseMenu, parseTabs, splitFiles } from './terminal.js';
import { renderScreen } from './screen.js';

// Captured from Claude Code 2.1.358.
const PERMISSION = String.raw`⏺ Bash(touch /tmp/x/b.txt)
  ⎿  Waiting…
────────────────────────────────────────────────────────────────────────────────
 Bash command
 Create empty file b.txt in the scratchpad directory
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 touch /tmp/x/b.txt
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and always allow access to
      /tmp/x from this project
   3. Yes, and switch to auto mode · auto mode handles these prompts for you
   4. No
 tab to amend · ctrl+x r to report unwanted prompt · esc to cancel
─────────────────────────────────────────────────────────────────── prueba-dos ─`;

test('no prompt is sent while Claude waits on a permission, because Enter would approve it', () => {
  assert.equal(canReceivePrompt({ status: 'waiting' }), false);
  assert.equal(canReceivePrompt(null), false, 'unknown state must not be treated as safe');
  assert.equal(canReceivePrompt({ status: 'idle' }), true);
});

test('escape codes are removed so pasted text cannot press keys in the terminal', () => {
  assert.equal(cleanInput('hola\x1b[201~\r\nñandú\x03\t!'), 'hola[201~\nñandú\t!');
});

test('every option is read with its own label, because "No" moves and a wrong position approves', () => {
  const menu = parseMenu(PERMISSION);
  assert.equal(menu.selected, 1);
  assert.deepEqual(menu.options, [
    'Yes',
    'Yes, and always allow access to\n/tmp/x from this project',
    'Yes, and switch to auto mode · auto mode handles these prompts for you',
    'No',
  ]);
  assert.match(menu.text, /^Bash command[\s\S]*touch \/tmp\/x\/b\.txt[\s\S]*Do you want to proceed\?$/);
});

test('the highlighted option is respected, since the keys sent are relative to it', () => {
  const moved = PERMISSION.replace('❯ 1. Yes', '  1. Yes').replace('  4. No', '❯ 4. No');
  assert.equal(parseMenu(moved).selected, 4);
  assert.deepEqual(parseMenu(moved).options, parseMenu(PERMISSION).options);
});

test('a numbered list inside the command is not mistaken for the options', () => {
  const tricky = PERMISSION.replace(' touch /tmp/x/b.txt', ' echo "\n 1. Yes\n 2. borrar todo"');
  assert.equal(parseMenu(tricky).options.length, 4);
  assert.match(parseMenu(tricky).text, /borrar todo/);
});

test('the blinking mark above a request does not count as a change, but another command does', () => {
  const { block } = parseMenu(PERMISSION);
  assert.equal(parseMenu(PERMISSION.replace('⏺ Bash', '  Bash')).block, block);
  assert.notEqual(parseMenu(PERMISSION.replace(' touch /tmp/x/b.txt', ' touch /tmp/x/c.txt')).block, block);
});

// Captured from Claude Code 2.1.358.
const QUESTION = `
────────────────────────────────────────────────────────────────────────────────
  Ask · Frutas

  ¿Qué frutas querés?

    1. [✔] Manzana
           Dulce
    2. [ ] Pera
    3. [ ] Type something else
  ❯    Submit

  ↑/↓ to navigate · enter to confirm · esc to cancel
────────────────────────────────────────────────────────────────────────────────`;

test('the button that sends a question is one more position, or the arrows would land on another option', () => {
  const menu = parseMenu(QUESTION);
  assert.deepEqual(menu.options, ['[✔] Manzana\nDulce', '[ ] Pera', '[ ] Type something else', 'Submit']);
  assert.equal(menu.selected, 4);
  assert.equal(menu.writable, 3, 'this one takes text, so pressing it alone answers nothing');
});

test('a list in the conversation is not a menu, because its Enter would send whatever is in the input box', () => {
  assert.equal(parseMenu('❯ 1. Arreglá el bug\n  2. Sumá tests\n\n⏺ Listo\n'), null);
});

test('without a menu there is nothing to answer', () => {
  assert.equal(parseMenu('⏺ Listo\n\n❯ \n'), null);
});

test('only images in the input box count, not those from earlier messages', () => {
  assert.equal(attachedImages('❯ [Image #1] hola\n⏺ Rojo\n────\n❯ [Image #2]\n  [Image #3]\n'), 2);
});

test('an image counts even when Claude moves the cursor while writing its mark', () => {
  assert.equal(attachedImages(renderScreen('hola\r\n❯ \x1b[K\r\x1b[2C[Image\x1b[10G#1]\r\n  \x1b[2;13H', 5, 40)), 1);
});

test('files Claude cannot attach still reach it, as paths in the prompt', () => {
  assert.deepEqual(splitFiles('mirá', ['/t/a.PNG', '/t/informe final.pdf']), {
    images: ['/t/a.PNG'], text: 'mirá\n\nArchivos adjuntos:\n/t/informe final.pdf',
  });
});

test('long prompts go in short pieces and lose nothing, or Claude would treat them as pasted text', () => {
  const text = `${'ñandú 🙂 '.repeat(90)}\n\n- fin`;
  const sent = asTyped(text);
  const pieces = [...sent.matchAll(/\x1b\[200~([\s\S]*?)\x1b\[201~/g)].map((m) => m[1]);
  assert.ok(pieces.every((piece) => [...piece].length <= 200 && !piece.includes('\n')));
  assert.equal(sent.replaceAll('\x1b\r', '\n').replace(/\x1b\[20[01]~/g, ''), text);
});

test('a background session has a tab only while someone is attached to it, not when the dashboard writes to it', () => {
  const tabs = parseTabs(`
    10     1 ttys001 claude --name x
    20     1 ??      claude --bg-worker
    30     5 ttys002 claude attach job1
    40     1 ??      script -q /dev/null sh -c stty
    41    40 ttys003 claude attach job2`);
  assert.equal(tabs.of(10), '/dev/ttys001');
  assert.equal(tabs.of(20, 'job1'), '/dev/ttys002');
  assert.equal(tabs.of(20, 'job2'), null);
});

test('the Mac keeps its own hidden terminal command, since its "script" does not take the Linux options', () => {
  assert.equal(hiddenCommand('darwin'), `cat | script -q /dev/null sh -c 'stty rows 150 cols 110; exec claude attach "$1"' sh "$1"`);
  assert.match(hiddenCommand('linux'), /script -q -c '.*' \/dev\/null$/);
});
