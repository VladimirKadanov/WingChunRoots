// Draws the two lineage trees of the coming soon page (wide: root on the left; tall: root on top)
// with the app's own brush (src/design/ink.ts) and seals, and writes them between the
// `tree` markers of site/index.html. No names and no real people: only ink.
//
//   node deploy/coming-soon/build-tree.mts      (from the repository root)
import { readFileSync, writeFileSync } from 'node:fs';
import { inkShapes, type Point } from '../../src/design/ink.ts';

const root = new URL('../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

/** The vertical 詠春根 seal of the brand mark, and the verified chop, taken from their components. */
const stackSource = /const STACK = ([\s\S]*?);\n/.exec(read('src/components/brand/brand-mark.tsx'))?.[1] ?? '';
const stack = [...stackSource.matchAll(/'([^']+)'/g)].map((m) => m[1]).join('');
const chopSource = /small \? \(\s*(<g[\s\S]*?<\/g>)/.exec(read('src/components/ink/seal.tsx'))?.[1] ?? '';
const chop = chopSource.replaceAll('fill="var(--verified)"', 'class="jade"').replaceAll('fill="var(--on-verified)"', 'class="on-jade"').replace(/\s*\n\s*/g, '');
if (!stack || !chop) throw new Error('the brand mark or the verified seal moved: update build-tree.mts');

interface Tree {
  name: 'wide' | 'tall';
  width: number;
  height: number;
  /** Position of each generation along the growth axis; the last one is where the open ends leave. */
  along: number[];
  /** Parent index of every person, generation by generation (generation 1 hangs from the root). */
  parents: number[][];
  margin: number;
  brush: number;
  radius: number;
  seal: number;
  lit: number;
}

const jitter = [0.12, -0.2, 0.16, -0.08, 0.22, -0.14, 0.05, -0.22, 0.18, -0.05, 0.1, -0.16, 0.2, -0.1];

function draw(t: Tree): string {
  const across = t.name === 'wide' ? t.height : t.width;
  const at = (along: number, side: number): Point => (t.name === 'wide' ? [along, side] : [side, along]);
  const side = (gen: number, i: number, count: number) => {
    if (gen === 0) return across / 2;
    const step = (across - 2 * t.margin) / count;
    return t.margin + step * (i + 0.5 + (jitter[(i * 3 + gen) % jitter.length] ?? 0) * 0.8);
  };
  const brush = (a: number, sa: number, b: number, sb: number, w0: number, w1: number) => {
    const mid = (a + b) / 2;
    const shape = inkShapes([at(a, sa), at(mid, sa), at(mid, sb), at(b, sb)], 'verified', { w0, w1, n: 18 });
    if (shape.kind !== 'fill') throw new Error('expected a filled stroke');
    return shape.d;
  };
  const gens = t.parents.length;
  const lit = new Set<string>();
  for (let gen = gens, i = t.lit; gen > 0; gen -= 1) {
    lit.add(`${gen}-${i}`);
    i = t.parents[gen - 1]?.[i] ?? 0;
  }
  let ends = '';
  let pencil = '';
  let links = '';
  let people = '';
  t.parents.forEach((row, index) => {
    const gen = index + 1;
    const from = t.along[index] ?? 0;
    const to = t.along[gen] ?? 0;
    row.forEach((parent, i) => {
      const id = `${gen}-${i}`;
      const s0 = side(index, parent, t.parents[index - 1]?.length ?? 1);
      const s1 = side(gen, i, row.length);
      const thin = t.brush * (1 - index * 0.17);
      const [cx, cy] = at((from + to) / 2, (s0 + s1) / 2);
      const size = t.radius * 2.9;
      const on = lit.has(id) ? ' class="on"' : '';
      // Every pencil line lies under every inked one, so a neighbour never crosses the traced line.
      pencil += brush(from, s0, to, s1, thin, thin * 0.4);
      links +=
        `<g data-id="${id}" data-parent="${index}-${parent}" data-gen="${gen}"${on}>` +
        `<path class="ink" d="${brush(from, s0, to, s1, thin * 1.9, thin * 0.95)}"/>` +
        `<use class="chop" href="#chop" x="${Math.round(cx - size / 2)}" y="${Math.round(cy - size / 2)}" width="${size}" height="${size}"/></g>\n`;
      const [x, y] = at(to, s1);
      const r = Math.round(t.radius * (1 - index * 0.13) * 10) / 10;
      people += `<g data-person="${id}"${on}><circle class="touch" cx="${x}" cy="${Math.round(y)}" r="22"/><circle class="person" cx="${x}" cy="${Math.round(y)}" r="${r}"/></g>\n`;
      if (gen === gens) {
        const far = t.along[gens + 1] ?? 0;
        const spread = (across / row.length) * 0.3;
        for (const d of i % 3 === 1 ? [0] : [-spread, spread]) ends += brush(to, s1, far, s1 + d, thin * 0.5, thin * 0.2);
      }
    });
  });
  const [rx, ry] = at(t.along[0] ?? 0, across / 2);
  const w = (t.seal * 28) / 64;
  const top = t.name === 'wide' ? ry - t.seal / 2 : ry - t.seal;
  return (
    `<svg class="tree ${t.name}" viewBox="0 0 ${t.width} ${t.height}" preserveAspectRatio="xMaxYMid" aria-hidden="true" focusable="false">\n` +
    `<path class="ends" d="${ends}"/>\n<path class="pencil" d="${pencil}"/>\n${links}${people}` +
    `<svg x="${rx - w / 2}" y="${top}" width="${w}" height="${t.seal}" viewBox="0 0 28 64"><path class="seal" d="M2.4 2.1L25.7 2.7 25.3 61.8 2.1 61.4Z"/><path class="on-seal" d="${stack}"/></svg>\n</svg>\n`
  );
}

const wide = draw({
  name: 'wide', width: 900, height: 860, along: [44, 225, 410, 590, 750, 905],
  parents: [[0, 0, 0], [0, 0, 1, 1, 2, 2], [0, 0, 1, 2, 2, 3, 4, 4, 5], [0, 1, 1, 2, 3, 3, 4, 5, 6, 6, 7, 8, 8]],
  margin: 24, brush: 6.4, radius: 9, seal: 128, lit: 5,
});
const tall = draw({
  name: 'tall', width: 390, height: 470, along: [92, 180, 268, 356, 474],
  parents: [[0, 0, 0], [0, 0, 1, 2, 2], [0, 1, 1, 2, 3, 3, 4]],
  margin: 8, brush: 5, radius: 7.5, seal: 88, lit: 3,
});

const file = new URL('site/index.html', import.meta.url);
const page = readFileSync(file, 'utf8');
const next = page.replace(
  /<!-- tree -->[\s\S]*<!-- \/tree -->/,
  () => `<!-- tree -->\n<svg width="0" height="0" aria-hidden="true" focusable="false"><symbol id="chop" viewBox="0 0 24 24">${chop}</symbol></svg>\n${wide}${tall}<!-- /tree -->`,
);
if (next === page && !page.includes('<svg class="tree')) throw new Error('no tree markers in site/index.html');
writeFileSync(file, next);
