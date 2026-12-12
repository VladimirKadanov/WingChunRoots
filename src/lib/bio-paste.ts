// Paste from Word or Google Docs into a biography (ADR 0097): the clipboard's HTML becomes the
// marks src/lib/bio-format.ts reads, so bold, italic, headings, lists, links and paragraph gaps
// survive a paste. Loaded only on a paste with HTML (bio-paste-handler.ts imports it lazily).
// The HTML is only read, never inserted: DOMParser builds an inert document (no scripts run, no
// images load) and only its text and a few tags and styles are used. Browser only.

type Out = { blocks: string[]; line: string };

const BLOCK = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'BLOCKQUOTE', 'TABLE', 'TR', 'PRE']);
const SKIP = new Set(['STYLE', 'SCRIPT', 'HEAD', 'TITLE', 'META', 'LINK', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'IMG', 'OBJECT', 'IFRAME']);

function styleOf(el: Element): string {
  return (el.getAttribute('style') ?? '').toLowerCase().replace(/\s+/g, '');
}

function isBold(el: Element): boolean {
  const style = styleOf(el);
  if (/font-weight:(normal|400|300|lighter)/.test(style)) return false;
  return el.tagName === 'B' || el.tagName === 'STRONG' || /font-weight:(bold|bolder|[6-9]00)/.test(style);
}

function isItalic(el: Element): boolean {
  const style = styleOf(el);
  if (/font-style:normal/.test(style)) return false;
  return el.tagName === 'I' || el.tagName === 'EM' || /font-style:italic/.test(style);
}

/** Word's list paragraphs: <p class="MsoListParagraph…" style="mso-list:l0 level1 lfo1">. */
function wordListKind(el: Element): 'ul' | 'ol' | null {
  if (!/mso-list:/i.test(el.getAttribute('style') ?? '') && !/MsoListParagraph/i.test(el.getAttribute('class') ?? '')) return null;
  const marker = el.querySelector('[style*="mso-list:Ignore" i], [style*="mso-list: Ignore" i]')?.textContent ?? '';
  return /^\s*[\dA-Za-z]{1,3}[.)]/.test(marker) ? 'ol' : 'ul';
}

function wrap(mark: string, text: string): string {
  // Keep the spaces outside the marks ("** word**" is not bold).
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
  return m[2] ? `${m[1]}${mark}${m[2]}${mark}${m[3]}` : text;
}

function inline(node: Node): string {
  if (node.nodeType === 3) return (node.nodeValue ?? '').replace(/[\s ]+/g, ' ');
  if (node.nodeType !== 1) return '';
  const el = node as Element;
  if (SKIP.has(el.tagName) || /mso-list:\s*ignore/i.test(el.getAttribute('style') ?? '')) return '';
  if (el.tagName === 'BR') return '\n';
  let text = Array.from(el.childNodes, inline).join('');
  if (el.tagName === 'A') {
    const href = el.getAttribute('href') ?? '';
    if (/^https?:\/\//i.test(href) && text.trim()) return `[${text.trim().replace(/[[\]]/g, '')}](${href.replace(/\s/g, '%20')})`;
    return text;
  }
  if (text.trim() === '' || text.includes('\n')) return text;
  const bold = isBold(el);
  const italic = isItalic(el);
  if (italic) text = wrap('*', text);
  if (bold) text = wrap('**', text);
  return text;
}

function clean(line: string): string {
  // Marks next to each other from split spans ("**a****b**") join up; one space at most.
  return line
    .replace(/\*\*\*\*/g, '')
    .replace(/[ \t]+/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .trim();
}

function block(el: Element, out: Out) {
  const flushLine = () => {
    const line = clean(out.line);
    if (line) out.blocks.push(line);
    out.line = '';
  };
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType !== 1) {
      out.line += inline(node);
      continue;
    }
    const child = node as Element;
    const tag = child.tagName;
    if (SKIP.has(tag)) continue;
    const heading = /^H([1-6])$/.exec(tag);
    if (heading) {
      flushLine();
      const text = clean(Array.from(child.childNodes, inline).join('')).replace(/\n/g, ' ').replace(/\*\*/g, '');
      if (text) out.blocks.push(`${Number(heading[1]) <= 2 ? '##' : '###'} ${text}`);
      continue;
    }
    if (tag === 'UL' || tag === 'OL') {
      flushLine();
      const items = Array.from(child.children)
        .filter((li) => li.tagName === 'LI')
        .map((li, i) => `${tag === 'OL' ? `${i + 1}.` : '-'} ${clean(Array.from(li.childNodes, inline).join('')).replace(/\n/g, ' ')}`);
      if (items.length > 0) out.blocks.push(items.join('\n'));
      continue;
    }
    const listKind = tag === 'P' ? wordListKind(child) : null;
    if (listKind) {
      flushLine();
      const text = clean(Array.from(child.childNodes, inline).join('')).replace(/\n/g, ' ');
      const last = out.blocks.at(-1);
      const marker = listKind === 'ol' ? `${(last?.match(/^\d+\./gm)?.length ?? 0) + 1}.` : '-';
      const item = `${marker} ${text}`;
      // Word's list paragraphs follow each other: one list, not a list per item.
      if (last && (listKind === 'ol' ? /^\d+\. /.test(last) : /^- /.test(last))) out.blocks[out.blocks.length - 1] = `${last}\n${item}`;
      else out.blocks.push(item);
      continue;
    }
    if (BLOCK.has(tag) || tag === 'LI' || tag === 'TD' || tag === 'TH') {
      flushLine();
      block(child, out);
      flushLine();
      continue;
    }
    // An inline element that holds blocks (Google Docs wraps everything in <b id="docs-internal-guid…">).
    if (child.querySelector('p, div, h1, h2, h3, h4, h5, h6, ul, ol, table')) {
      block(child, out);
      continue;
    }
    out.line += inline(child);
  }
  flushLine();
}

/** The clipboard's HTML as biography text with marks; null when it holds nothing to keep. */
export function htmlToBio(html: string): string | null {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out: Out = { blocks: [], line: '' };
  block(doc.body, out);
  const text = out.blocks.join('\n\n').trim();
  return text === '' ? null : text;
}

/** Puts a paste into the field: with marks when the HTML holds any text, else the plain text. */
export function pasteInto(field: HTMLTextAreaElement, html: string, plain: string) {
  const text = htmlToBio(html) ?? plain;
  field.focus();
  // insertText keeps the browser's undo and fires the input event; setRangeText where it is missing.
  if (!document.execCommand('insertText', false, text)) {
    field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
}
