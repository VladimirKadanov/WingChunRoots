// The names of an "Authors" field and the keys they are looked up by (ADR 0104). Invented names (D20).
import { describe, expect, it } from 'vitest';

import { authorKeys, authorNames } from './bibliography-authors';

describe('the authors of a work (ADR 0104)', () => {
  it('splits the printed names and leaves out remarks in brackets', () => {
    expect(authorNames('Demo One, Demo Two (ed.) and Demo Three & Demo Four; Демо Пет')).toEqual(['Demo One', 'Demo Two', 'Demo Three', 'Demo Four', 'Демо Пет']);
    expect(authorNames('示例甲、示例乙')).toEqual(['示例甲', '示例乙']);
    expect(authorNames(' , ')).toEqual([]);
  });

  it('also reads "Family, Given" as one name', () => {
    expect(authorNames('Demo, Siu Ming')).toContain('Demo, Siu Ming');
    expect(authorKeys('Demo, Siu Ming')).toContain('demo siu ming');
  });

  it('reads several names with the family name first', () => {
    expect(authorNames('Demo, Siu Ming; Example, Ka Fai')).toEqual(expect.arrayContaining(['Demo, Siu Ming', 'Example, Ka Fai']));
    expect(authorNames('Demo, Siu Ming and Example, Ka Fai')).toEqual(expect.arrayContaining(['Demo, Siu Ming', 'Example, Ka Fai']));
    expect(authorNames('Demo, Siu Ming, Example Two & Demo Three')).not.toContain('Demo, Siu Ming');
  });

  it('looks a name up with the family name first or last', () => {
    expect(authorKeys('Siu-Míng Demo')).toEqual(['siu ming demo', 'demo siu ming', 'ming demo siu']);
    expect(authorKeys('示例甲')).toEqual([...new Set(authorKeys('示例甲'))]);
  });
});
