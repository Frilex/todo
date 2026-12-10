// Converts between the editor's HTML (Tiptap) and simple Markdown for Claude.

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function inline(md) {
  // Code spans first, so their content is not touched by the other rules.
  const codes = [];
  let s = md.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, _ticks, c) => {
    codes.push(`<code>${escapeHtml(c.length > 1 && c.startsWith(' ') && c.endsWith(' ') ? c.slice(1, -1) : c)}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = escapeHtml(s);
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+)~~/g, '<s>$1</s>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[+i]);
}

// Markdown subset: headings, paragraphs, bullet/numbered lists, checklists, quotes, fenced code blocks,
// bold/italic/strike/inline code/links.
export function markdownToHtml(md) {
  if (!md || !md.trim()) return '';
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let list = null; // 'ul' | 'ol' | 'task'
  const closeList = () => {
    if (list) out.push(list === 'ol' ? '</ol>' : '</ul>');
    list = null;
  };
  const openList = (kind) => {
    if (list === kind) return;
    closeList();
    out.push(kind === 'ol' ? '<ol>' : kind === 'task' ? '<ul data-type="taskList">' : '<ul>');
    list = kind;
  };
  let fence = null; // { marker, lang, lines } while inside a fenced code block
  const closeFence = () => {
    const cls = fence.lang ? ` class="language-${escapeHtml(fence.lang)}"` : '';
    out.push(`<pre><code${cls}>${escapeHtml(fence.lines.join('\n'))}</code></pre>`);
    fence = null;
  };
  for (const raw of lines) {
    let m;
    if (fence) {
      // Inside a code block every line is kept verbatim, including indentation and blank lines.
      const end = raw.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
      if (end && end[1][0] === fence.marker[0] && end[1].length >= fence.marker.length) closeFence();
      else fence.lines.push(fence.indent ? raw.replace(new RegExp(`^ {0,${fence.indent}}`), '') : raw);
      continue;
    }
    if ((m = raw.match(/^( {0,3})(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/))) {
      closeList();
      fence = { marker: m[2], lang: m[3], indent: m[1].length, lines: [] };
      continue;
    }
    const line = raw.trimEnd();
    if ((m = line.match(/^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/))) {
      openList('task');
      const checked = m[1].toLowerCase() === 'x';
      out.push(`<li data-type="taskItem" data-checked="${checked}"><p>${inline(m[2])}</p></li>`);
    } else if ((m = line.match(/^\s*[-*]\s+(.*)$/))) {
      openList('ul');
      out.push(`<li><p>${inline(m[1])}</p></li>`);
    } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      openList('ol');
      out.push(`<li><p>${inline(m[1])}</p></li>`);
    } else if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      closeList();
      const level = m[1].length === 1 ? 2 : 3;
      out.push(`<h${level}>${inline(m[2])}</h${level}>`);
    } else if ((m = line.match(/^>\s?(.*)$/))) {
      closeList();
      out.push(`<blockquote><p>${inline(m[1])}</p></blockquote>`);
    } else if (!line.trim()) {
      closeList();
    } else {
      closeList();
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  if (fence) closeFence(); // unterminated fence: keep the rest as code
  closeList();
  return out.join('');
}

const decode = (s) =>
  s
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

export function htmlToMarkdown(html) {
  if (!html) return '';
  // Pull code blocks and inline code out first: their content must survive verbatim.
  const keep = [];
  const stash = (text) => `\u0000${keep.push(text) - 1}\u0000`;
  let s = html.replace(/<pre[^>]*>\s*(?:<code([^>]*)>)?([\s\S]*?)(?:<\/code>)?\s*<\/pre>/g, (_, attrs = '', body) => {
    const lang = (attrs.match(/class="[^"]*language-([\w+#.-]+)/) || [])[1] || '';
    const code = decode(body.replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '')).replace(/\n$/, '');
    const ticks = '`'.repeat(Math.max(3, ...[...code.matchAll(/`{3,}/g)].map((x) => x[0].length + 1)));
    return `\n\n${stash(`${ticks}${lang}\n${code}\n${ticks}`)}\n\n`;
  });
  s = s.replace(/<code[^>]*>([\s\S]*?)<\/code>/g, (_, body) => {
    const code = decode(body.replace(/<[^>]+>/g, ''));
    const ticks = '`'.repeat((Math.max(0, ...[...code.matchAll(/`+/g)].map((x) => x[0].length)) || 0) + 1);
    const pad = code.startsWith('`') || code.endsWith('`') ? ' ' : '';
    return stash(`${ticks}${pad}${code}${pad}${ticks}`);
  });
  s = s.replace(/<li[^>]*data-checked="(true|false)"[^>]*>/g, (_, c) => `\n- [${c === 'true' ? 'x' : ' '}] `);
  s = s.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/g, (_, inner) => {
    let n = 0;
    return inner.replace(/<li[^>]*>/g, () => `\n${++n}. `);
  });
  s = s.replace(/<li[^>]*>/g, '\n- ');
  s = s.replace(/<h[12][^>]*>/g, '\n\n## ').replace(/<h[3-6][^>]*>/g, '\n\n### ');
  s = s.replace(/<\/h[1-6]>/g, '\n\n');
  s = s.replace(/<blockquote[^>]*>/g, '\n> ');
  s = s.replace(/<hr\s*\/?>/g, '\n\n---\n\n');
  s = s.replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, '[$2]($1)');
  s = s.replace(/<\/?(strong|b)>/g, '**').replace(/<\/?(em|i)>/g, '*').replace(/<\/?s>/g, '~~');
  s = s.replace(/<br\s*\/?>/g, '\n');
  s = s.replace(/<\/p>\s*<p[^>]*>/g, '\n\n');
  s = s.replace(/<\/(ul|ol|blockquote)>/g, '\n\n');
  s = s.replace(/<[^>]+>/g, '');
  s = decode(s);
  s = s.replace(/[ \t]*\n[ \t]*\n\s*/g, '\n\n').replace(/^\s+|\s+$/g, '');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[+i]);
}
