// Turns what a program sent to its terminal into what a person would see.
// Covers the few cursor movements and styles Claude Code uses.
const SEQUENCE = /\x1b\[([0-9;?<>=]*)[ -/]*([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Z0-9]|\x1b[^[\]()]|[\s\S]/gu;

const BASIC = ['#3b3b44', '#f0897f', '#7fce9b', '#f5b13d', '#6fb1f3', '#c79bf0', '#6fd3d9', '#d6d6dc'];
const BRIGHT = ['#7d7f8a', '#ff9d94', '#97e6b3', '#ffc861', '#8cc4ff', '#d9b4ff', '#8ae6ec', '#ffffff'];

function paletteColor(n) {
  if (n < 16) return n < 8 ? BASIC[n] : BRIGHT[n - 8];
  if (n >= 232) return `rgb(${Array(3).fill(8 + (n - 232) * 10)})`;
  const level = (i) => i && 55 + i * 40;
  return `rgb(${[Math.floor((n - 16) / 36), Math.floor((n - 16) / 6) % 6, (n - 16) % 6].map(level)})`;
}

// Returns a new style, so cells already drawn keep theirs.
function applyStyle(style, codes) {
  let next = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    if (code === 0) next = {};
    else if (code === 1) next.bold = true;
    else if (code === 2) next.dim = true;
    else if (code === 7) next.inverse = true;
    else if (code === 22) { delete next.bold; delete next.dim; }
    else if (code === 27) delete next.inverse;
    else if (code === 39) delete next.color;
    else if (code === 49) delete next.background;
    else if (code === 38 || code === 48) {
      const key = code === 38 ? 'color' : 'background';
      if (codes[i + 1] === 2) { next[key] = `rgb(${codes.slice(i + 2, i + 5)})`; i += 4; }
      else { next[key] = paletteColor(codes[i + 2]); i += 2; }
    } else if (code >= 30 && code <= 37) next.color = BASIC[code - 30];
    else if (code >= 40 && code <= 47) next.background = BASIC[code - 40];
    else if (code >= 90 && code <= 97) next.color = BRIGHT[code - 90];
    else if (code >= 100 && code <= 107) next.background = BRIGHT[code - 100];
  }
  return next;
}

export const renderScreen = (output, rows, columns) =>
  drawScreen(output, rows, columns).map((line) => Array.from(line, (cell) => cell?.text ?? ' ').join('').trimEnd()).join('\n');

// Lines made of runs of text that share a style.
export const styledLines = (output, rows, columns) => drawScreen(output, rows, columns).map((line) => {
  const runs = [];
  for (const { text, style } of Array.from(line, (cell) => cell ?? { text: ' ', style: {} })) {
    if (runs.at(-1)?.style === style) runs.at(-1).text += text;
    else runs.push({ text, style });
  }
  return runs;
});

function drawScreen(output, rows, columns) {
  let lines = Array.from({ length: rows }, () => []);
  let [row, column] = [0, 0];
  let style = {};
  const clear = (line, from, to) => { for (let i = from; i < to; i++) lines[line][i] = { text: ' ', style }; };
  const moves = {
    A: (n) => { row -= n || 1; }, B: (n) => { row += n || 1; }, C: (n) => { column += n || 1; }, D: (n) => { column -= n || 1; },
    G: (n) => { column = (n || 1) - 1; }, d: (n) => { row = (n || 1) - 1; },
    H: (n, m) => { row = (n || 1) - 1; column = (m || 1) - 1; },
    K: (n) => clear(row, n ? 0 : column, n === 1 ? column + 1 : columns),
    J: (n) => {
      if (n >= 2) { lines = lines.map(() => []); return; }
      clear(row, n ? 0 : column, n ? column + 1 : columns);
      lines.forEach((_, i) => { if (n ? i < row : i > row) lines[i] = []; });
    },
  };
  moves.m = (...codes) => { style = applyStyle(style, codes); };
  for (const [text, parameters, action] of output.matchAll(SEQUENCE)) {
    if (action) {
      if (!/[?<>=]/.test(parameters)) moves[action]?.(...parameters.split(';').map(Number));
      row = Math.min(rows - 1, Math.max(0, row));
      column = Math.min(columns - 1, Math.max(0, column));
    } else if (text === '\r') column = 0;
    else if (text === '\b') column = Math.max(0, column - 1);
    else if (text === '\n') {
      if (row < rows - 1) row++;
      else { lines.shift(); lines.push([]); }
    } else if (text >= ' ' && text[0] !== '\x1b' && column < columns) {
      lines[row][column++] = { text, style };
      if (/\p{Emoji_Presentation}/u.test(text)) lines[row][column++] = { text: '', style };
    }
  }
  return lines;
}
