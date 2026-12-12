// Biography formatting (ADR 0097). A biography is stored as the plain text its writer typed; this
// reads a small set of marks from it for the public profile. Unlike src/lib/markdown.ts (our own
// legal texts), the input here is anyone's, so:
//   - nothing is ever passed through as HTML: the result is a tree of plain strings that React
//     escapes (no dangerouslySetInnerHTML anywhere);
//   - a link keeps its address only when it is https:// or http:// (never javascript:, data: or a
//     relative path); any other [text](address) stays as typed;
//   - a mark that does not close stays as typed, so ordinary text never loses a character.
//
// The marks:
//   blank line             a new paragraph
//   line break             a line break inside the paragraph
//   ## Heading / ### Sub   a heading (a single # is read as ##: the page has its own h1)
//   - item / * item        a bulleted list (one item per line)
//   1. item                a numbered list
//   **bold**  *italic* or _italic_  [text](https://address)

export type BioInline =
  | { kind: 'text'; text: string }
  | { kind: 'strong'; content: BioInline[] }
  | { kind: 'em'; content: BioInline[] }
  | { kind: 'link'; text: string; href: string };

export type BioLine = BioInline[];

export type BioBlock =
  | { kind: 'heading'; level: 2 | 3; content: BioInline[] }
  | { kind: 'paragraph'; lines: BioLine[] }
  | { kind: 'list'; ordered: boolean; items: BioInline[][] };

const HEADING = /^(#{1,3})\s+(.+?)\s*#*\s*$/;
const BULLET = /^\s{0,3}[-*•]\s+(.*)$/;
const NUMBERED = /^\s{0,3}\d{1,3}[.)]\s+(.*)$/;
// **bold**, then *italic* / _italic_ (not inside a word for _), then [text](address) (an address
// may hold one level of brackets, as in https://example.test/Foo_(bar)).
const INLINE = /\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*|\*(?=[^\s*])([^*]+?)(?<=\S)\*|(?<![\p{L}\p{N}])_(?=\S)([^_]+?)(?<=\S)_(?![\p{L}\p{N}])|\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/gu;

/** The address of a link, when it may be one: an absolute http(s) URL. */
export function safeHref(address: string): string | null {
  if (!/^https?:\/\//i.test(address)) return null;
  try {
    const url = new URL(address);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

function pushText(out: BioInline[], text: string) {
  if (text === '') return;
  const last = out.at(-1);
  if (last?.kind === 'text') last.text += text;
  else out.push({ kind: 'text', text });
}

export function parseBioInline(text: string, depth = 0): BioInline[] {
  const out: BioInline[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    pushText(out, text.slice(last, match.index));
    last = match.index + match[0].length;
    if (match[1] !== undefined) {
      out.push(depth < 2 ? { kind: 'strong', content: parseBioInline(match[1], depth + 1) } : { kind: 'strong', content: [{ kind: 'text', text: match[1] }] });
    } else if (match[2] !== undefined || match[3] !== undefined) {
      const inner = (match[2] ?? match[3])!;
      out.push(depth < 2 ? { kind: 'em', content: parseBioInline(inner, depth + 1) } : { kind: 'em', content: [{ kind: 'text', text: inner }] });
    } else {
      const href = safeHref(match[5]!);
      if (href) out.push({ kind: 'link', text: match[4]!, href });
      else pushText(out, match[0]);
    }
  }
  pushText(out, text.slice(last));
  return out;
}

export function parseBio(source: string): BioBlock[] {
  const blocks: BioBlock[] = [];
  // Mutable state in one object, so the narrowing of TypeScript does not go stale across flush().
  const open: { paragraph: string[]; list: { ordered: boolean; items: string[] } | null } = { paragraph: [], list: null };
  const flush = () => {
    if (open.paragraph.length > 0) blocks.push({ kind: 'paragraph', lines: open.paragraph.map((line) => parseBioInline(line)) });
    if (open.list) blocks.push({ kind: 'list', ordered: open.list.ordered, items: open.list.items.map((item) => parseBioInline(item)) });
    open.paragraph = [];
    open.list = null;
  };
  for (const raw of source.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    if (line.trim() === '') {
      flush();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: 'heading', level: heading[1]!.length === 3 ? 3 : 2, content: parseBioInline(heading[2]!) });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    const item = bullet ?? numbered;
    if (item) {
      const ordered = numbered !== null;
      if (open.paragraph.length > 0 || (open.list && open.list.ordered !== ordered)) flush();
      open.list ??= { ordered, items: [] };
      open.list.items.push(item[1]!.trim());
      continue;
    }
    if (open.list) {
      // A plain line straight after an item carries that item on.
      const items = open.list.items;
      items[items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    open.paragraph.push(line.trim());
  }
  flush();
  return blocks;
}

function inlineText(content: BioInline[]): string {
  return content.map((part) => (part.kind === 'text' || part.kind === 'link' ? part.text : inlineText(part.content))).join('');
}

/** The biography as plain words without its marks, for a short preview. */
export function bioPlainText(source: string): string {
  return parseBio(source)
    .map((block) =>
      block.kind === 'paragraph' ? block.lines.map(inlineText).join(' ') : block.kind === 'heading' ? inlineText(block.content) : block.items.map(inlineText).join('; '),
    )
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}
