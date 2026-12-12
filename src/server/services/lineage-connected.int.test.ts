// Connected lineages (owner feedback 2026-12-12, docs/adr/0096-connected-lineages.md): lineages
// that share people, never links, are one family. lineage.subtree with scope 'connected' draws it
// whole from any of its lineages: everyone above the root, in any lineage, and everyone below them.
// Only fictional names (CLAUDE.md §7).

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { startAuthTestDatabase, stopAuthTestDatabase } from '../auth/test-support';
import type { TestDatabase } from '../db/testing';
import { addArchiveLink, createArchiveLineage, createArchiveRecord } from './archive-editor';
import { lineageSubtree, subtreeInput } from './lineage';
import { key, meta, staff } from './relationships.test-support';

vi.mock('next/cache', () => ({
  cacheTag: () => undefined,
  cacheLife: () => undefined,
  revalidateTag: () => undefined,
  updateTag: () => undefined,
}));

let testDb: TestDatabase | undefined;

beforeAll(async () => {
  testDb = await startAuthTestDatabase();
});

afterAll(async () => {
  await stopAuthTestDatabase(testDb);
});

describe('lineage.subtree, scope connected (ADR 0096)', () => {
  it('draws three lineages that share people as one family, from any of them', async () => {
    const archivist = await staff('connected-archivist', 'archivist');
    const tag = `Demo Kin ${Math.random().toString(36).replace(/[^a-z]/g, '').slice(0, 6)}`;
    const make = (name: string) => createArchiveRecord(archivist.principal, { primaryName: `${tag} ${name}`, lifeStatus: 'deceased', reason: 'A fictional register.', showPublicly: true }, meta);
    const [top, middle, hub, leafOne, leafTwo, side] = await Promise.all(['Top', 'Middle', 'Hub', 'Leaf One', 'Leaf Two', 'Side'].map(make));
    const line = (name: string) => createArchiveLineage(archivist.principal, { name: `${tag} ${name}`, rootSlug: null, reason: 'A fictional lineage for the tests.' }, meta);
    const elder = await line('Elder Line');
    const branch = await line('Branch Line');
    const offshoot = await line('Offshoot Line');
    const link = (lineageId: string, teacher: { slug: string }, student: { slug: string }) =>
      addArchiveLink(archivist.principal, { lineageId, teacherSlug: teacher.slug, studentSlug: student.slug, source: 'A fictional chronicle.', idempotencyKey: key() }, meta);
    // Elder: Top → Middle → Hub. Branch (root Hub): Hub → both leaves. Offshoot (root Middle): Middle → Side.
    await link(elder.id, top!, middle!);
    await link(elder.id, middle!, hub!);
    await link(branch.id, hub!, leafOne!);
    await link(branch.id, hub!, leafTwo!);
    await link(offshoot.id, middle!, side!);

    const everyone = [top, middle, hub, leafOne, leafTwo, side].map((p) => p!.id).sort();
    const idsOf = (graph: { nodes: { id: string }[] }) => graph.nodes.map((n) => n.id).sort();

    // One lineage, as before: only the branch's own links below its root.
    const alone = await lineageSubtree(null, subtreeInput.parse({ rootId: hub!.id, lineageId: branch.id }), meta);
    expect(idsOf(alone)).toEqual([hub, leafOne, leafTwo].map((p) => p!.id).sort());

    // Connected, from each lineage's root: the same family of six, with the links of all three lineages.
    for (const [root, lineageId] of [
      [hub!, branch.id],
      [middle!, offshoot.id],
      [top!, elder.id],
    ] as const) {
      const graph = await lineageSubtree(null, subtreeInput.parse({ rootId: root.id, lineageId, scope: 'connected', depth: 32 }), meta);
      expect(idsOf(graph), `from ${root.slug}`).toEqual(everyone);
      expect(graph.edges).toHaveLength(5);
      expect(graph.lineages.map((l) => l.id).sort()).toEqual([elder.id, branch.id, offshoot.id].sort());
      expect(graph.focusId).toBe(root.id);
    }

    // The depth counts generations below the root; everyone above the root always comes.
    const shallow = await lineageSubtree(null, subtreeInput.parse({ rootId: middle!.id, scope: 'connected', depth: 1 }), meta);
    expect(idsOf(shallow)).toEqual([top, middle, hub, side].map((p) => p!.id).sort());
    expect(shallow.hiddenCounts[hub!.id]?.students).toBe(2);
  });

  it('keeps the one-lineage depth limit, and allows every recorded generation when connected', () => {
    const rootId = '00000000-0000-7000-8000-000000000001';
    expect(subtreeInput.safeParse({ rootId, depth: 7 }).success).toBe(false);
    expect(subtreeInput.safeParse({ rootId, depth: 7, scope: 'connected' }).success).toBe(true);
    expect(subtreeInput.safeParse({ rootId, depth: 33, scope: 'connected' }).success).toBe(false);
    expect(subtreeInput.safeParse({ rootId, scope: 'everything' }).success).toBe(false);
  });
});
