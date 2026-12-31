import test from 'node:test';
import assert from 'node:assert/strict';
import { markdown, plain } from './markdown.js';

test('a table is drawn as one, with the marks inside its cells', () => {
  assert.equal(markdown('| | Sí |\n|---|:-:|\n| **a** | `x \\| y` |\n| sola |'),
    '<div class="table"><table><thead><tr><th></th><th>Sí</th></tr></thead><tbody><tr><td><b>a</b></td><td><code>x | y</code></td></tr><tr><td>sola</td><td></td></tr></tbody></table></div>');
});

test('text with a bar is not a table', () => {
  assert.equal(markdown('ls | wc\n\na | b'), '<p>ls | wc</p><p>a | b</p>');
});

test('lists nest, and keep their numbers when code splits them', () => {
  assert.equal(markdown('1. uno\n   - a\n   - b\n\n2. dos'), '<ol><li value="1"><p>uno</p><ul><li><p>a</p></li><li><p>b</p></li></ul></li><li value="2"><p>dos</p></li></ol>');
  assert.match(markdown('1. uno\n```\nx\n```\n2. dos'), /<\/div><ol><li value="2">/);
});

test('code is shown as is, even while it is still being written', () => {
  assert.match(markdown('- a\n  ```js\n  if (x) {\n    **y**\n  }\n  ```'), /<pre>if \(x\) \{\n  \*\*y\*\*\n\}<\/pre>/);
  assert.match(markdown('```\n| a |'), /<pre>\| a \|<\/pre>/);
});

test('titles, quotes, rules, links and emphasis', () => {
  assert.equal(markdown('## Hola `x`\n> cita\n\n---\n*uno* ~~dos~~ [doc](https://a.b/?c=1&d) [f](/t/a.js)'),
    '<h4>Hola <code>x</code></h4><blockquote><p>cita</p></blockquote><hr><p><em>uno</em> <s>dos</s> <a href="https://a.b/?c=1&#38;d" target="_blank" rel="noreferrer">doc</a> <span title="/t/a.js">f</span></p>');
  assert.equal(markdown('2 * 3 * 4, src/*.js y lib/*.js, snake_case_name'), '<p>2 * 3 * 4, src/*.js y lib/*.js, snake_case_name</p>');
});

test('nothing in a message becomes a tag of the page', () => {
  const bad = '<img src=x onerror=alert(1)>';
  for (const text of [bad, `**${bad}**`, `\`${bad}\``, `# ${bad}`, `- ${bad}`, `> ${bad}`, `| ${bad} |\n|---|\n| ${bad} |`, `\`\`\`${bad}\n${bad}`, `[${bad}](https://x)`]) assert.doesNotMatch(markdown(text), /<img/);
  assert.doesNotMatch(markdown('[a](javascript:alert)'), /href/);
  assert.doesNotMatch(markdown('[a](https://x"onclick="y)'), /"onclick/);
});

test('cards show the text without marks', () => {
  assert.equal(plain('## T\n| a | **b** |\n|---|---|\n| 1 | 2 |\n- [x](/y)'), 'T\na · b\n1 · 2\n• x');
});
