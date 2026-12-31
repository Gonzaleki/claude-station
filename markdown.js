// Draws the markdown Claude uses in its answers. Runs in the page.
// Every piece of text is escaped when it is written: transcripts can hold anything.
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const INLINE = /(`+)(.+?)\1(?!`)|\*\*(?=\S)(.+?)\*\*|~~(?=\S)(.+?)~~|(?<![^\s(])\*(?=[^\s*])([^*\n]*(?<=\S))\*(?![\w*])|\[([^\]\n]+)\]\(([^\s()]+)\)/;

function inline(text) {
  let html = '';
  for (let match; (match = text.match(INLINE)); text = text.slice(match.index + match[0].length)) {
    const [, , code, bold, struck, italic, label, target] = match;
    html += esc(text.slice(0, match.index));
    if (code) html += `<code>${esc(code.replace(/^ (.+) $/, '$1'))}</code>`;
    else if (bold) html += `<b>${inline(bold)}</b>`;
    else if (struck) html += `<s>${inline(struck)}</s>`;
    else if (italic) html += `<em>${inline(italic)}</em>`;
    else if (/^https?:\/\//i.test(target)) html += `<a href="${esc(target)}" target="_blank" rel="noreferrer">${inline(label)}</a>`;
    else html += `<span title="${esc(target)}">${inline(label)}</span>`; // A file: the page can't open it.
  }
  return html + esc(text);
}

const FENCE = /^\s*(`{3,}|~{3,})[^`]*$/;
const HEADING = /^ {0,3}#{1,6}\s+(.+?)\s*#*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const ITEM = /^(\s*)(?:[-*+]|(\d{1,9})[.)])\s+(\S.*)$/;
const QUOTE = /^ {0,3}> ?/;
const DIVIDER = /^(?=.*\|)(?=.*-)[ \t:|-]+$/;

const indentOf = (line) => line.search(/\S|$/);
const cells = (row) => row.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll('\\|', '|'));
const isTable = (lines, i) => lines[i].includes('|') && DIVIDER.test(lines[i + 1] ?? '') && cells(lines[i]).length === cells(lines[i + 1]).length;
const startsBlock = (lines, i) => [FENCE, HEADING, RULE, ITEM, QUOTE].some((block) => block.test(lines[i])) || isTable(lines, i);

// Code inside a list comes indented, and would be copied that way.
function dedent(lines) {
  const indent = Math.min(...lines.filter((line) => line.trim()).map(indentOf));
  return lines.map((line) => line.slice(indent));
}

// No spaces between tags: the page shows line breaks as they come.
function blocks(lines) {
  let html = '';
  for (let i = 0; i < lines.length;) {
    // Takes lines while they belong to the block.
    const take = (belongs) => { const from = i; while (i < lines.length && belongs(lines[i])) i++; return lines.slice(from, i); };
    const line = lines[i];
    if (!line.trim()) i++;
    else if (FENCE.test(line)) {
      const mark = line.match(FENCE)[1];
      i++;
      const code = take((next) => !(next.trim().startsWith(mark) && !next.trim().replaceAll(mark[0], '')));
      i++;
      html += `<div class="code"><pre>${esc(dedent(code).join('\n').trimEnd())}</pre><button class="copy">Copiar</button></div>`;
    } else if (HEADING.test(line)) { html += `<h4>${inline(line.match(HEADING)[1])}</h4>`; i++; }
    else if (RULE.test(line)) { html += '<hr>'; i++; }
    else if (isTable(lines, i)) {
      const head = cells(line);
      i += 2;
      const rows = take((next) => next.trim() && next.includes('|')).map(cells);
      // Rows may bring fewer or more cells than the header.
      html += `<div class="table"><table><thead><tr>${head.map((cell) => `<th>${inline(cell)}</th>`).join('')}</tr></thead><tbody>${
        rows.map((row) => `<tr>${head.map((_, n) => `<td>${inline(row[n] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    } else if (QUOTE.test(line)) html += `<blockquote>${blocks(take((next) => QUOTE.test(next)).map((next) => next.replace(QUOTE, '')))}</blockquote>`;
    else if (ITEM.test(line)) {
      const base = indentOf(line);
      const ordered = Boolean(line.match(ITEM)[2]);
      let items = '';
      for (let item; i < lines.length && (item = lines[i].match(ITEM)) && !RULE.test(lines[i]) && Boolean(item[2]) === ordered && indentOf(lines[i]) >= base;) {
        const own = indentOf(lines[i]);
        i++;
        const inside = take((next) => !next.trim() || indentOf(next) > own);
        // Keeps the number Claude wrote: code or text between items splits the list.
        items += `<li${ordered ? ` value="${Number(item[2])}"` : ''}>${blocks([item[3], ...dedent(inside)])}</li>`;
      }
      html += ordered ? `<ol>${items}</ol>` : `<ul>${items}</ul>`;
    } else {
      const from = i++;
      while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) i++;
      html += `<p>${inline(lines.slice(from, i).join('\n').trimEnd())}</p>`;
    }
  }
  return html;
}

export const markdown = (text) => blocks(text.replace(/\r\n?/g, '\n').split('\n'));

// The same text without its marks, for the cards.
export const plain = (text) => text
  .split('\n').filter((line) => !DIVIDER.test(line)).join('\n')
  .replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (row) => cells(row).filter(Boolean).join(' · '))
  .replace(/\[([^\]\n]+)\]\([^\s()]+\)/g, '$1')
  .replace(/^(\s*)[-*+] /gm, '$1• ')
  .replace(/\*\*|`|^#{1,6} /gm, '');
