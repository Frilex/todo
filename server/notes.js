// Converts between the editor's HTML (Tiptap) and simple Markdown for Claude.

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function inline(md) {
  let s = escapeHtml(md);
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+)~~/g, '<s>$1</s>');
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  return s;
}

// Markdown subset: headings, paragraphs, bullet/numbered lists, checklists, quotes, bold/italic/links.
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
  for (const raw of lines) {
    const line = raw.trimEnd();
    let m;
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
    } else if ((m = line.match(/^(#{1,3})\s+(.*)$/))) {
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
  let s = html;
  s = s.replace(/<li[^>]*data-checked="(true|false)"[^>]*>/g, (_, c) => `\n- [${c === 'true' ? 'x' : ' '}] `);
  s = s.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/g, (_, inner) => {
    let n = 0;
    return inner.replace(/<li[^>]*>/g, () => `\n${++n}. `);
  });
  s = s.replace(/<li[^>]*>/g, '\n- ');
  s = s.replace(/<h2[^>]*>/g, '\n\n## ').replace(/<h3[^>]*>/g, '\n\n### ');
  s = s.replace(/<blockquote[^>]*>/g, '\n> ');
  s = s.replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, '[$2]($1)');
  s = s.replace(/<\/?(strong|b)>/g, '**').replace(/<\/?(em|i)>/g, '*').replace(/<\/?s>/g, '~~');
  s = s.replace(/<br\s*\/?>/g, '\n');
  s = s.replace(/<\/p>\s*<p[^>]*>/g, '\n\n');
  s = s.replace(/<pre[^>]*>/g, '\n```\n').replace(/<\/pre>/g, '\n```\n');
  s = s.replace(/<[^>]+>/g, '');
  s = decode(s);
  return s.replace(/\n{3,}/g, '\n\n').replace(/^\s+|\s+$/g, '');
}
