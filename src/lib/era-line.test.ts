import { describe, expect, it } from 'vitest';

import { eraLine } from './era-line';

describe('eraLine', () => {
  it('puts the years first, then the era as the archive words it', () => {
    expect(eraLine(1820, 1890, null)).toBe('1820–1890');
    expect(eraLine(1820, null, null)).toBe('b. 1820');
    expect(eraLine(null, 1890, 'active 1850s')).toBe('d. 1890 · active 1850s');
    expect(eraLine(null, null, 'active 1850s')).toBe('active 1850s');
    expect(eraLine(null, null, null)).toBeNull();
  });
});
