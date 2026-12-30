import test from 'node:test';
import assert from 'node:assert/strict';
import { renderScreen, styledLines } from './screen.js';

test('what was drawn over is gone, or an old option could be answered', () => {
  const drawn = '\x1b[2J\x1b[H\x1b[1mTítulo\x1b[m\r\n❯ 1. Sí\r\n  2. No\x1b[2;1H  1. Sí\x1b[3;1H❯\x1b[4;3Hviejo\x1b[4;1H\x1b[K';
  assert.equal(renderScreen(drawn, 5, 40), 'Título\n  1. Sí\n❯ 2. No\n\n');
});

test('the screen scrolls when it is full, so the last lines stay readable', () => {
  assert.equal(renderScreen('a\r\nb\r\nc', 2, 10), 'b\nc');
});

test('styles stay with the text they were drawn with, or the marked option could not be told apart', () => {
  const [line] = styledLines('a\x1b[7mb\x1b[27;38;5;196mc\x1b[0md', 1, 10);
  assert.deepEqual(line, [
    { text: 'a', style: {} }, { text: 'b', style: { inverse: true } },
    { text: 'c', style: { color: 'rgb(255,0,0)' } }, { text: 'd', style: {} },
  ]);
});
