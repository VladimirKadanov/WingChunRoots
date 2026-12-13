import { describe, expect, it } from 'vitest';

import { bioPlainText, parseBio, parseBioInline, safeHref } from './bio-format';

describe('parseBio', () => {
  it('keeps paragraphs and line breaks', () => {
    expect(parseBio('Demo Founder trained in a fictional hall.\nHe taught at night.\n\n\nA second paragraph.')).toEqual([
      {
        kind: 'paragraph',
        lines: [[{ kind: 'text', text: 'Demo Founder trained in a fictional hall.' }], [{ kind: 'text', text: 'He taught at night.' }]],
      },
      { kind: 'paragraph', lines: [[{ kind: 'text', text: 'A second paragraph.' }]] },
    ]);
  });

  it('reads headings, bulleted and numbered lists', () => {
    const blocks = parseBio('# Early years\nSome text.\n### Teachers\n- Demo Teacher One\n* Demo Teacher Two\n  carried on\n1. First form\n2) Second form');
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'paragraph', 'heading', 'list', 'list']);
    expect(blocks[0]).toEqual({ kind: 'heading', level: 2, content: [{ kind: 'text', text: 'Early years' }] });
    expect(blocks[2]).toMatchObject({ kind: 'heading', level: 3 });
    expect(blocks[3]).toEqual({
      kind: 'list',
      ordered: false,
      items: [[{ kind: 'text', text: 'Demo Teacher One' }], [{ kind: 'text', text: 'Demo Teacher Two carried on' }]],
    });
    expect(blocks[4]).toMatchObject({ kind: 'list', ordered: true, items: [[{ text: 'First form' }], [{ text: 'Second form' }]] });
  });

  it('does not read a hashtag or a year as a heading or a list', () => {
    expect(parseBio('#wingchun\n1950 was a long year.').map((b) => b.kind)).toEqual(['paragraph']);
  });

  it('accepts Windows line ends', () => {
    expect(parseBio('One\r\n\r\nTwo')).toHaveLength(2);
  });
});

describe('parseBioInline', () => {
  it('reads bold, italic (nested) and links', () => {
    expect(parseBioInline('A **bold *and italic* too** word, _italic_ and [a site](https://example.test/a?b=1).')).toEqual([
      { kind: 'text', text: 'A ' },
      { kind: 'strong', content: [{ kind: 'text', text: 'bold ' }, { kind: 'em', content: [{ kind: 'text', text: 'and italic' }] }, { kind: 'text', text: ' too' }] },
      { kind: 'text', text: ' word, ' },
      { kind: 'em', content: [{ kind: 'text', text: 'italic' }] },
      { kind: 'text', text: ' and ' },
      { kind: 'link', text: 'a site', href: 'https://example.test/a?b=1' },
      { kind: 'text', text: '.' },
    ]);
  });

  it('leaves marks that do not close, and underscores inside words, as typed', () => {
    for (const text of ['2 * 3 = 6', '**not closed', 'snake_case_name', 'a * b * c']) {
      expect(parseBioInline(text)).toEqual([{ kind: 'text', text }]);
    }
  });

  it('keeps brackets inside an address', () => {
    expect(parseBioInline('[Foo](https://example.test/wiki/Foo_(bar))')).toEqual([{ kind: 'link', text: 'Foo', href: 'https://example.test/wiki/Foo_(bar)' }]);
  });

  it('never keeps a link that is not http(s)', () => {
    for (const text of ['[x](javascript:alert(1))', '[x](data:text/html,hi)', '[x](/admin)', '[x](//evil.test)', '[x](JAVASCRIPT:alert(1))']) {
      expect(parseBioInline(text).every((part) => part.kind === 'text')).toBe(true);
    }
  });

  it('passes HTML through only as text', () => {
    expect(parseBioInline('<script>alert(1)</script>')).toEqual([{ kind: 'text', text: '<script>alert(1)</script>' }]);
  });
});

describe('safeHref', () => {
  it('keeps http and https addresses only', () => {
    expect(safeHref('https://example.test')).toBe('https://example.test/');
    expect(safeHref('HTTP://example.test/x')).toBe('http://example.test/x');
    expect(safeHref('mailto:a@example.test')).toBeNull();
    expect(safeHref('https://')).toBeNull();
  });
});

describe('bioPlainText', () => {
  it('drops the marks and joins the blocks', () => {
    expect(bioPlainText('## Early years\nA **fictional** life.\n\n- One\n- [Two](https://example.test)')).toBe('Early years A fictional life. One; Two');
  });
});
