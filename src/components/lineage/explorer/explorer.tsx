'use client';

// The interactive explorer (plan §4.1, §4.3–§4.8, §4.10; milestone M05), a client island:
//
// - its state is in the URL (nuqs): focus, up, down, lineage, show, view;
// - the data comes from TanStack Query with the browser's oRPC client (src/lib/rpc-client), the
//   first read from the server so the page needs no second round trip;
// - the layout runs in the Web Worker of src/lib/lineage-layout (useLayoutWorker), which loads ELK
//   only here; until the scene is ready the canvas shows a skeleton of the same shape (plan §5.6);
// - React Flow (./canvas.tsx) loads with next/dynamic, only on this route, while the first layout runs;
// - "Graph / List": <Activity> keeps the graph's state (zoom, selection) while the list, the M04
//   list view rendered on the server, is shown (plan §4.10).
//
// M06 (package F wires the seams marked `// M06 seam: <name>`): the nodes carry what the keyboard
// and screen readers need (node-data), the view is the answer with its expansions merged in
// (expansions, expand.ts), a selection lights its routes (select-lit, routes.ts), and the panel
// (panel.tsx) loads with the canvas, in its own chunk.

import { QueryClient, QueryClientProvider, skipToken, useQuery } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { createParser, parseAsString, parseAsStringLiteral, useQueryStates } from 'nuqs';
import { NuqsAdapter } from 'nuqs/adapters/next/app';
import { Activity, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { MinusIcon, PlusIcon } from '@/components/icons';
import { Legend, legendKinds, type LegendWording } from '@/components/ink/legend';
import type { LinkKind } from '@/components/ink/link-stroke';
import { buttonVariants } from '@/components/ui/button-variants';
import { useAfterPaint } from '@/components/ui/use-after-paint';
import { cx } from '@/lib/cx';
import { computeRanks } from '@/lib/lineage-layout/ranks';
import type { Scene } from '@/lib/lineage-layout/types';
import { orpc } from '@/lib/rpc-client';
import type { ExploreStartDto } from '@/server/dto/explore';
import type { LineageEdgeDto, LineageGraphDto } from '@/server/dto/public';
import { chainEdge, generationLabels, generationText } from '../generation';
import { MarkKey, markKinds } from '../route-mark';
import { OptionsDisclosure } from './options-disclosure';
import { formerLinkIn, isHistoricalRelation, periodText, relationStatus, strokeOf } from '../status';
import { useLayoutWorker } from '../useLayoutWorker';
import type { LineageEdge, PersonNode } from './canvas';
import { anchoredScene, useExpansions } from './expand';
import type { CanvasHandle, NodeActions, PanelHandle } from './graph-api';
import type { PanelMode } from './panel';
import { litFlow, litOf, NO_LIGHT } from './routes';
import {
  explorerRead,
  type ExplorerParams,
  FANOUT_SHOWN,
  GENERATIONS_DEFAULT,
  isSummaryId,
  isUuid,
  MAX_DOWN,
  MAX_UP,
  NARROW_DEFAULTS,
  NARROW_QUERY,
  capFanout,
  drawnByDefault,
  parseCount,
  readKey,
  relationsId,
  toLayoutGraph,
  viewKind,
  type ViewKind,
  withSummaryNodes,
} from './state';

// The chunk is also asked for when the explorer mounts (ExplorerBody), so it loads while the worker
// lays out the first scene, not after it. One import() for both, so both ask for the same chunks.
// No `loading` element: the explorer's own skeleton stays until the canvas has mounted
// (ExplorerBody), so the skeleton the page started with is never replaced by a new one.
const loadCanvas = () => import('./canvas');
const ExplorerCanvas = dynamic(() => loadCanvas(), { ssr: false });
// M06 seam: panel. The selection's panel (a phone's bottom sheet, package B) in a chunk of its
// own, asked for with the canvas's, so the first selection does not wait for it.
const loadPanel = () => import('./panel');
const ExplorerPanel = dynamic(() => loadPanel(), { ssr: false });
const loadFocusTrail = () => import('./focus-trail');
const FocusTrail = dynamic(() => loadFocusTrail(), { ssr: false });

const parseAsId = createParser({
  parse: (value: string) => (isUuid(value) ? value.toLowerCase() : null),
  serialize: (value: string) => value,
});
// The same rule as the server's paramsFrom, so both sides make the same first read.
const parseAsCount = createParser({
  parse: (value: string) => parseCount(value),
  serialize: (value: number) => String(value),
});
const parsers = {
  focus: parseAsId,
  up: parseAsCount,
  down: parseAsCount,
  lineage: parseAsId,
  show: parseAsStringLiteral(['historical'] as const),
  view: parseAsStringLiteral(['graph', 'list'] as const).withDefault('graph'),
  // The list view's own keys (M04): its students page and "all routes". They belong to the person
  // in focus, so a new focus clears them.
  page: parseAsString,
  routes: parseAsString,
};

export interface ExplorerProps {
  /** The server's first read and the key of the request it answers. */
  initial: { key: string; graph: LineageGraphDto } | null;
  /** Lineages with their public roots (the lineage view's root). */
  starts: ExploreStartDto['lineages'];
  /** The list view (M04), rendered on the server when view=list. */
  list: ReactNode;
}

/** A person who is not on the record, or a malformed request: retrying cannot change the answer. */
const isFinal = (error: unknown) => /NOT_FOUND|BAD_REQUEST/.test(String((error as { code?: string } | null)?.code ?? ''));

export function Explorer(props: ExplorerProps) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { staleTime: 60_000, refetchOnWindowFocus: false, retry: (failures, error) => failures < 1 && !isFinal(error) } },
      }),
  );
  return (
    <NuqsAdapter>
      <QueryClientProvider client={client}>
        <ExplorerBody {...props} />
      </QueryClientProvider>
    </NuqsAdapter>
  );
}

const VIEW_LABELS: Record<ViewKind, string> = { person: 'Person', generations: 'Generations', lineage: 'Lineage' };

/**
 * The legend's word for the dotted state is the cards' word, as on the lineage screens (M04
 * LINEAGE_WORDING, ADR 0006): here it is only ever a request, "Pending". Taken from relationStatus
 * rather than from key.tsx, whose routes of descent would come into this island's first load
 * (about 10 kB). This legend shows no descriptions.
 */
const LEGEND_WORDING: Partial<Record<LinkKind, LegendWording>> = { unconfirmed: { label: relationStatus('pending_teacher').label, description: '' } };

/**
 * React Flow's nodes and edges as drawn with nobody selected, built from the scene alone (plan
 * §4.8: a selection must not cost more as the view grows). selectFlow lays a selection over them
 * and gives new objects only to the few nodes and edges it changes; the others keep their identity,
 * so React Flow takes in only those again.
 */
export interface FlowBase {
  nodes: PersonNode[];
  edges: LineageEdge[];
  /** Ended training hidden by default, by person: the lines selecting that person shows. */
  endedOf: ReadonlyMap<string, readonly LineageEdgeDto[]>;
  /** The person's node with these hidden lines drawn as well, and selected or not. */
  nodeWith: (id: string, extra: readonly LineageEdgeDto[], selected: boolean) => PersonNode;
}

/**
 * `markFocus`: whether the person in focus is marked (the heavier frame, the "Focus" tag, "in focus"
 * in the name). The Lineage view is drawn from its root, whoever is in focus, so it marks no one
 * (explorer focus review 2026-11, ADR 0054).
 */
export function flowBase(graph: LineageGraphDto, scene: Scene, more: Map<string, number>, showHistorical: boolean, markFocus = true): FlowBase {
  const persons = new Map(graph.nodes.map((n) => [n.id, n]));
  const edges = new Map(graph.edges.map((e) => [e.id, e]));
  const lineages = new Map(graph.lineages.map((l) => [l.id, l]));
  const roots = new Set(graph.lineages.map((l) => l.rootPersonId).filter(Boolean));
  // A living teacher's former students are drawn only with show=historical or for the selected
  // person (plan §4.6, §4.7); training with a teacher who has died is always drawn (ADR 0075).
  const former = formerLinkIn(graph.nodes);
  const byDefault = (e: LineageEdgeDto) => showHistorical || !former(e);
  const drawn = graph.edges.filter(byDefault);
  // A generation in the lineage is a fact of the record: it is counted along every verified link
  // of the answer, drawn or folded away, so it does not change with the switch (ADR 0075). A label
  // of the view ("N generations below …") still speaks only of the lines drawn before anyone is
  // selected: it never counts from, or names, someone who is not shown.
  const labels = generationLabels({ ...graph, edges: drawn });
  if (drawn.length !== graph.edges.length) {
    for (const [id, label] of generationLabels(graph)) if (label.kind === 'lineage') labels.set(id, label);
  }
  // Every line into a person, in the answer's order; the chip and the status speak of the lines
  // drawn, not of hidden ones.
  const into = new Map<string, LineageEdgeDto[]>();
  for (const e of graph.edges) into.set(e.studentId, [...(into.get(e.studentId) ?? []), e]);
  const incomingByDefault = new Map([...into].map(([id, lines]) => [id, lines.filter(byDefault)]));
  // A person whose every line is hidden would stand alone on the canvas, unexplained.
  const linked = new Set(graph.edges.map((e) => [e.teacherId, e.studentId]).flat());
  const shown = new Set(drawn.map((e) => [e.teacherId, e.studentId]).flat());
  const endedOf = new Map<string, LineageEdgeDto[]>();
  for (const e of graph.edges) {
    if (byDefault(e)) continue;
    for (const id of [e.teacherId, e.studentId]) endedOf.set(id, [...(endedOf.get(id) ?? []), e]);
  }
  // M06 seam: node-data. A summary node `more:<teacherId>` and its pseudo-edge (package C) are in
  // the scene for the layout only: the canvas draws the node as a node of its own, the edge never.
  const sceneNodes = new Map(scene.nodes.filter((sn) => !isSummaryId(sn.id)).map((sn) => [sn.id, sn]));
  // A teacher's students along these lines, by id (a person may have two lines with one teacher).
  const studentsBy = (lines: readonly LineageEdgeDto[]) => {
    const of = new Map<string, Set<string>>();
    for (const e of lines) of.set(e.teacherId, (of.get(e.teacherId) ?? new Set()).add(e.studentId));
    return of;
  };
  const studentsOf = studentsBy(graph.edges);
  const drawnStudentsOf = studentsBy(drawn);

  const nodeWith = (id: string, extra: readonly LineageEdgeDto[], selected: boolean): PersonNode => {
    const sn = sceneNodes.get(id)!;
    const person = persons.get(sn.id)!;
    const original = person.altNames.find((a) => a.kind === 'name' && a.script !== 'Latn') ?? null;
    const label = labels.get(sn.id);
    // The lines into this person that are drawn: by default, and those the selection shows.
    const incoming =
      extra.length === 0 ? incomingByDefault : new Map([[sn.id, (into.get(sn.id) ?? []).filter((e) => byDefault(e) || extra.includes(e))]]);
    const statusEdge = chainEdge(incoming.get(sn.id) ?? []);
    const status = statusEdge ? relationStatus(statusEdge.status, statusEdge.certainty) : null;
    const lit = selected || extra.some((e) => e.teacherId === sn.id || e.studentId === sn.id);
    const focus = markFocus && sn.id === graph.focusId;
    // M06 seam: node-data. Counts in the record (public, plan §4.9): the teachers and students in
    // the answer and those it left out; and those drawn before anyone is selected, as the label.
    const teacherIds = [...new Set((incomingByDefault.get(sn.id) ?? []).map((e) => e.teacherId))];
    const totals = {
      teachers: new Set((into.get(sn.id) ?? []).map((e) => e.teacherId)).size + (graph.hiddenCounts[sn.id]?.teachers ?? 0),
      students: Math.max(person.childCount, studentsOf.get(sn.id)?.size ?? 0),
    };
    const drawnCounts = { teachers: teacherIds.length, students: drawnStudentsOf.get(sn.id)?.size ?? 0 };
    return {
      id: sn.id,
      type: 'person',
      position: { x: sn.x, y: sn.y },
      width: sn.width,
      height: sn.height,
      // The slot is the node's size (canvas.tsx), so React Flow need not measure it. Without
      // `measured`, React Flow drops what it measured of a node whenever the node is a new object,
      // as the selected one is: it measured it again in a ResizeObserver callback and redrew the
      // whole canvas, and the node's edges were unmounted and drawn again, on every selection.
      measured: { width: sn.width, height: sn.height },
      draggable: false,
      hidden: linked.has(sn.id) && !shown.has(sn.id) && sn.id !== graph.focusId && !lit,
      selected,
      // M06 seam: node-data. Name, generation in the view, status (plan §4.9): a person with no
      // line drawn into them has no status (the announcement says "Root of this lineage"). The
      // selection is part of the name (WCAG 4.1.2): only the nodes a selection changes are built again.
      ariaLabel: [person.displayName, focus ? 'in focus' : null, label ? generationText(label) : null, status?.label, selected ? 'selected' : null].filter(Boolean).join(', '),
      // One tab stop for the graph (roving tabindex): the canvas gives the active node 0. The
      // relationships in words describe the node; "person", not React Flow's "node".
      domAttributes: { tabIndex: -1, 'aria-describedby': relationsId(sn.id), 'aria-roledescription': 'person' },
      data: {
        name: person.displayName,
        original: original ? { value: original.value, lang: original.lang } : null,
        generation: label ?? null,
        status,
        disputed: (incoming.get(sn.id) ?? []).some((e) => e !== statusEdge && e.status === 'in_arbitration'),
        teachers: incoming.get(sn.id)?.length ?? 0,
        more: more.get(sn.id) ?? 0,
        rank: sn.rank,
        focus,
        root: roots.has(sn.id),
        // DEFAULT D22: a founder only as recorded (the lineage's root), as the routes of descent mark one.
        mark: roots.has(sn.id) ? 'founder' : person.lifeStatus === 'living' ? 'living' : person.historical ? 'historical' : 'other',
        // M14: the profile photo (public people and the viewer's own only), or the monogram.
        photo: person.photo ?? null,
        slot: { x: sn.x, y: sn.y, width: sn.width, height: sn.height },
        boxes: sn.boxes,
        slug: person.slug,
        totals,
        drawn: drawnCounts,
        teacherNames: teacherIds.map((t) => persons.get(t)?.displayName ?? ''),
      },
    };
  };
  const nodes = [...sceneNodes.keys()].map((id) => nodeWith(id, [], false));

  const boxes = new Map(scene.nodes.map((sn) => [sn.id, sn.boxes]));
  const flowEdges: LineageEdge[] = scene.edges.filter((se) => !isSummaryId(se.id)).map((se) => {
    const edge = edges.get(se.id)!;
    const historical = isHistoricalRelation(edge.periods);
    const stroke = strokeOf(edge);
    const lineageName = lineages.get(edge.lineageId)?.name ?? 'another lineage';
    const label = se.kind === 'crossLineage' ? `Teacher in ${lineageName}` : historical ? periodText(edge.periods) : null;
    const state = relationStatus(edge.status, edge.certainty).label;
    return {
      id: se.id,
      type: 'lineage',
      source: se.teacherId,
      target: se.studentId,
      hidden: !byDefault(edge),
      selectable: false,
      focusable: false,
      ariaLabel: `${persons.get(edge.teacherId)?.displayName ?? ''} taught ${persons.get(edge.studentId)?.displayName ?? ''}: ${state}${se.kind === 'crossLineage' ? `, teacher in ${lineageName}` : ''}${historical ? `, ${periodText(edge.periods)}` : ''}`,
      data: { stroke, kind: se.kind, lineageId: edge.lineageId, routedBy: se.routedBy, path: se.path, label, historical, ends: { teacher: boxes.get(se.teacherId)!, student: boxes.get(se.studentId)! } },
    };
  });
  return { nodes, edges: flowEdges, endedOf, nodeWith };
}

/** The selection over a FlowBase: the selected person, and their ended training with whoever it reaches. */
export function selectFlow(base: FlowBase, selectedId: string | null): { nodes: PersonNode[]; edges: LineageEdge[] } {
  if (selectedId === null) return { nodes: base.nodes, edges: base.edges };
  const shows = base.endedOf.get(selectedId) ?? [];
  const changed = new Set([selectedId, ...shows.flatMap((e) => [e.teacherId, e.studentId])]);
  const lines = new Set(shows.map((e) => e.id));
  return {
    nodes: base.nodes.map((n) => (changed.has(n.id) ? base.nodeWith(n.id, shows, n.id === selectedId) : n)),
    edges: lines.size === 0 ? base.edges : base.edges.map((e) => (lines.has(e.id) ? { ...e, hidden: false } : e)),
  };
}

export function buildFlow(graph: LineageGraphDto, scene: Scene, more: Map<string, number>, showHistorical: boolean, selectedId: string | null) {
  return selectFlow(flowBase(graph, scene, more, showHistorical), selectedId);
}

/** The strokes the canvas draws, for the legend (a legend lists only what is drawn). */
function drawnKinds(graph: LineageGraphDto, edges: readonly LineageEdge[]): LinkKind[] {
  const visible = new Set(edges.filter((e) => !e.hidden).map((e) => e.id));
  const kinds = new Set<LinkKind>();
  for (const e of graph.edges) {
    if (!visible.has(e.id)) continue;
    const state = relationStatus(e.status, e.certainty).kind;
    kinds.add(state);
    if (e.kind === 'crossLineage') kinds.add('cross_lineage');
    if (isHistoricalRelation(e.periods) && state !== 'traditional' && state !== 'contested') kinds.add('historical');
  }
  return legendKinds(kinds);
}

/**
 * "Verified" and "Documented" share one stroke and seal, so the legend names the ones the drawn links
 * use (staging test 2026-12-29, ADR 0109): both only where both are drawn, as a phone's legend is short of room.
 */
function legendWording(graph: LineageGraphDto, edges: readonly LineageEdge[]): typeof LEGEND_WORDING {
  const visible = new Set(edges.filter((e) => !e.hidden).map((e) => e.id));
  const words = new Set(graph.edges.filter((e) => visible.has(e.id)).map((e) => relationStatus(e.status, e.certainty)).filter((s) => s.kind === 'verified').map((s) => s.label));
  if (!words.has('Documented')) return LEGEND_WORDING;
  return { ...LEGEND_WORDING, verified: { label: words.size > 1 ? 'Verified or documented' : 'Documented', description: '' } };
}

/**
 * The part of an ego answer that a read of fewer generations returns, as the server's egoNodeIds
 * makes it: `up` generations of teachers and `down` of students around the focus, and the links
 * between them. The server's first read is the desktop one, which holds the phone's smaller one,
 * so the skeleton can take the phone's shape from it before the phone's own answer is here.
 */
export function egoPart(graph: LineageGraphDto, up: number, down: number): LineageGraphDto {
  const focus = graph.focusId;
  if (focus === null) return graph;
  const teachers = new Map<string, string[]>();
  const students = new Map<string, string[]>();
  for (const e of graph.edges) {
    teachers.set(e.studentId, [...(teachers.get(e.studentId) ?? []), e.teacherId]);
    students.set(e.teacherId, [...(students.get(e.teacherId) ?? []), e.studentId]);
  }
  const kept = new Set([focus]);
  const walk = (next: Map<string, string[]>, generations: number) => {
    const reached = new Set([focus]);
    let frontier = [focus];
    for (let generation = 1; generation <= generations && frontier.length > 0; generation += 1) {
      frontier = [...new Set(frontier.flatMap((id) => next.get(id) ?? []))].filter((id) => !reached.has(id));
      for (const id of frontier) {
        reached.add(id);
        kept.add(id);
      }
    }
  };
  walk(teachers, up);
  walk(students, down);
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => kept.has(n.id)),
    edges: graph.edges.filter((e) => kept.has(e.teacherId) && kept.has(e.studentId)),
  };
}

/** People per generation of the coming drawing, top down; a generic shape without a graph. */
function skeletonRows(graph: LineageGraphDto | null, showHistorical: boolean): number[] {
  if (!graph || graph.nodes.length === 0) return [1, 2, 4];
  try {
    const { ranks, rankCount } = computeRanks(toLayoutGraph(drawnByDefault(capFanout(graph).graph, showHistorical)));
    const rows = Array.from({ length: rankCount }, () => 0);
    for (const rank of ranks.values()) rows[rank] = (rows[rank] ?? 0) + 1;
    return rows;
  } catch {
    // A graph the layout refuses (a cycle) gets the generic shape; the error state follows.
    return [1, 2, 4];
  }
}

/** A slot per person, as wide as a full card (NODE_SIZES.full: 264 px since M16, docs/adr/0019-galleries.md). */
function SkeletonRows({ rows }: { rows: number[] }) {
  return rows.slice(0, 8).map((count, i) => (
    <div key={i} data-skeleton-row={i} className="flex max-w-full justify-center gap-3 overflow-hidden">
      {Array.from({ length: Math.min(count, 7) }, (_, j) => (
        <div key={j} className="h-16 w-[264px] max-w-[42vw] shrink-0 animate-pulse rounded-sm border border-border-subtle bg-surface-2 motion-reduce:animate-none" />
      ))}
    </div>
  ));
}

/**
 * A skeleton with the shape of the coming drawing: one row per generation, a slot per person (plan
 * §5.6). `phone` is the shape a phone will draw, given only while the width is not known yet (the
 * server's HTML and hydration): CSS then shows the one that fits, the same width as NARROW_QUERY.
 * `narrow`: the width is known, and the phone's shape is the one drawn (the person view started on
 * a narrow screen).
 *
 * The rows stay the same elements from the server's HTML until the drawing replaces them: each
 * shape keeps its key, and the one drawn keeps its element when the width becomes known. WebKit
 * gives no style, so no box, to an element added while a stylesheet in the head is loading, as
 * React Flow's is once the canvas chunk is asked for at hydration: rows made anew then were blank
 * for those frames, an empty skeleton on an iPhone.
 */
function Skeleton({ graph, showHistorical, phone, narrow }: { graph: LineageGraphDto | null; showHistorical: boolean; phone?: LineageGraphDto | null; narrow: boolean }) {
  const shapes = phone
    ? [
        { key: 'wide', graph, className: 'contents max-sm:hidden' },
        { key: 'narrow', graph: phone, className: 'hidden max-sm:contents' },
      ]
    : [{ key: narrow ? 'narrow' : 'wide', graph, className: 'contents' }];
  return (
    <div data-testid="explorer-skeleton" aria-busy="true" className="absolute inset-0 flex flex-col items-center justify-center gap-[30px] overflow-hidden p-6">
      <span className="sr-only" role="status">
        Laying out the lineage…
      </span>
      {shapes.map((shape) => (
        <div key={shape.key} className={shape.className}>
          <SkeletonRows rows={skeletonRows(shape.graph, showHistorical)} />
        </div>
      ))}
    </div>
  );
}

function Stepper({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (value: number) => void }) {
  const button =
    'inline-grid size-11 place-items-center text-fg hover:bg-surface-3 active:bg-surface-pressed disabled:text-fg-subtle disabled:hover:bg-transparent';
  return (
    <div role="group" aria-label={label} className="inline-flex items-center rounded-sm border border-border-strong">
      <button type="button" className={button} aria-label={`Fewer generations of ${label.toLowerCase()}`} disabled={value <= min} onClick={() => onChange(value - 1)}>
        <MinusIcon size={16} />
      </button>
      <span className="px-0.5 text-center text-sm whitespace-nowrap md:min-w-[6.5rem] md:px-1" aria-live="off">
        {label}: <span className="font-semibold tabular-nums">{value}</span>
      </span>
      <button type="button" className={button} aria-label={`More generations of ${label.toLowerCase()}`} disabled={value >= max} onClick={() => onChange(value + 1)}>
        <PlusIcon size={16} />
      </button>
    </div>
  );
}

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly { value: T; label: ReactNode }[]; onChange: (value: T) => void }) {
  return (
    <div role="group" aria-label={label} className="inline-flex shrink-0 rounded-sm border border-border-strong p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xs px-2.5 text-sm font-semibold text-fg-muted md:px-3 hover:bg-surface-3 hover:text-fg aria-pressed:bg-fg aria-pressed:text-fg-inverse"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const noSubscription = () => () => undefined;

/**
 * Whether the screen was narrow when the explorer started: under 640 px the person view *starts*
 * at up=2, down=1 (plan §4.3), and turning the phone later does not change what it reads. Null on
 * the server and while hydrating, which cannot know the width.
 */
function useStartedNarrow(): boolean | null {
  const [narrow] = useState(() => typeof window !== 'undefined' && window.matchMedia(NARROW_QUERY).matches);
  const hydrated = useSyncExternalStore(noSubscription, () => true, () => false);
  return hydrated ? narrow : null;
}

/** A laid-out answer: `source` is the answer of the read, `graph` what is drawn of it (plan §4.8: large fan-outs counted). */
interface LaidOut {
  source: LineageGraphDto;
  graph: LineageGraphDto;
  more: Map<string, number>;
  scene: Scene;
  // M06 seam: expansions
  /** The node whose screen point this scene keeps (an expansion), or null (a new read). */
  anchorId: string | null;
}

function ExplorerBody({ initial, starts, list }: ExplorerProps) {
  const [url, setUrl] = useQueryStates(parsers);
  const narrow = useStartedNarrow();
  const params: ExplorerParams = { focus: url.focus, up: url.up, down: url.down, lineage: url.lineage, show: url.show, view: url.view };
  const focus = params.focus;
  const lineageRoot = starts.find((l) => l.id === params.lineage)?.root.id ?? null;
  // Until the width is known the read is the server's (desktop) one, so hydration reuses its answer.
  const read = focus ? explorerRead({ ...params, focus }, lineageRoot, narrow === true) : null;
  const key = read ? readKey(read) : 'none';
  // The oRPC query options: a key per procedure and input, and a request TanStack Query can abort.
  const reuse = {
    initialData: initial && initial.key === key ? initial.graph : undefined,
    placeholderData: (previous: LineageGraphDto | undefined) => previous,
  };
  const query = useQuery(
    read?.procedure === 'subtree'
      ? orpc.lineage.subtree.queryOptions({ input: read.input, ...reuse })
      : orpc.lineage.ego.queryOptions({ input: read ? read.input : skipToken, ...reuse }),
  );
  const graph = query.data ?? null;
  // Only the answer of this read is laid out: not the last answer, kept on screen while this one
  // loads, and nothing before the width is known (a phone would lay out the desktop read first).
  const answer = narrow !== null && !query.isPlaceholderData ? graph : null;
  // Until then the skeleton has the shape of the drawing to come. A phone's first read waits for
  // the width, so it shows the part of the server's (desktop) answer that the phone's read returns;
  // before the width is known, both shapes, for CSS to choose.
  const coming =
    graph && read?.procedure === 'ego' && query.isPlaceholderData && graph.focusId === read.input.focusId
      ? egoPart(graph, read.input.up, read.input.down)
      : graph;
  const phoneShape = graph && narrow === null && viewKind(params) === 'person' ? egoPart(graph, NARROW_DEFAULTS.up, NARROW_DEFAULTS.down) : null;

  const layout = useLayoutWorker();
  // React Flow's chunk loads in parallel with the worker's first layout, not after it (the same
  // import() next/dynamic makes; the skeleton stands in until both are done).
  useEffect(() => {
    loadCanvas().catch(() => undefined);
    // M06 seam: panel (preloaded with the canvas)
    loadPanel().catch(() => undefined);
    loadFocusTrail().catch(() => undefined);
  }, []);
  const [laidOut, setLaidOut] = useState<LaidOut | null>(null);
  // The answer whose layout failed: the error belongs to that answer only, not to the next one.
  const [failed, setFailed] = useState<LineageGraphDto | null>(null);
  // M06 seam: expansions. The view: the answer with the people "+N students" and "+N teachers"
  // drew merged in (package C), laid out with the expand preset and kept where they were.
  const expansions = useExpansions(answer, key, laidOut?.scene ?? null);
  const view = expansions.graph;
  const { pinned, layoutOptions, anchorId, layoutFailed } = expansions;
  // The Lineage view stacks a teacher's students who teach no one in it (ADR 0017).
  const stackLeaves = viewKind(params) === 'lineage';
  useEffect(() => {
    if (!view) return;
    let current = true;
    // ADR 0055: the person in focus is always drawn, in the Lineage view too (its read's focus is the root).
    const capped = capFanout(view, FANOUT_SHOWN, focus && !pinned.has(focus) ? new Set([...pinned, focus]) : pinned);
    layout(withSummaryNodes(toLayoutGraph(capped.graph), capped.more), { focusId: view.focusId, ...layoutOptions, stackLeaves })
      .then((result) => {
        if (current && result) setLaidOut((prev) => ({ source: view, graph: capped.graph, more: capped.more, scene: anchoredScene(result.scene, prev?.scene ?? null, anchorId), anchorId }));
      })
      .catch(() => {
        if (!current) return;
        // An expanded view that cannot be laid out goes back to the answer (expand-state.ts
        // withoutFailedView), which stays drawn; only the answer's own failure is an error.
        if (layoutOptions.preset === 'expand') layoutFailed(view);
        else setFailed(view);
      });
    return () => {
      current = false;
    };
  }, [view, layout, pinned, focus, layoutOptions, anchorId, layoutFailed, stackLeaves]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  // M06 seam: panel. The teacher whose students the panel lists (the summary node), or null.
  const [studentsOf, setStudentsOf] = useState<string | null>(null);
  const select = (id: string | null) => {
    setSelectedId(id);
    setStudentsOf(null);
  };
  const openStudents = (teacherId: string) => setStudentsOf(teacherId);
  const closeStudents = () => {
    if (studentsOf === null) return false;
    setStudentsOf(null);
    return true;
  };
  const panelHandle = useRef<PanelHandle>(null);
  const canvasHandle = useRef<CanvasHandle>(null);
  // The panel's Close (Esc, a swipe) and "List all students" go through the canvas, which says
  // what changed in its live region as it does for a key or a click (plan §4.9).
  const closePanel = () => {
    if (canvasHandle.current) canvasHandle.current.select(null);
    else select(null);
  };
  const listStudents = (teacherId: string) => {
    if (canvasHandle.current) canvasHandle.current.openStudents(teacherId);
    else openStudents(teacherId);
  };
  const [flowOf, setFlowOf] = useState<{ laidOut: LaidOut; showHistorical: boolean; markFocus: boolean; base: FlowBase } | null>(null);
  // The list the server rendered, and for whom: a focus changed in the browser (a shallow update)
  // keeps the last one, which belongs to the person before, until the server renders the new one.
  const [listOf, setListOf] = useState({ list, focus });
  if (listOf.list !== list) setListOf({ list, focus });
  const focusList = listOf.focus === focus ? list : null;
  // M06 seam: expansions. Against the view (the answer and its expansions), not the read's answer
  // alone: an expansion's layout is "laying out" until it is drawn, and its failure is an error.
  const ready = laidOut !== null && laidOut.source === (view ?? graph);
  const layoutError = graph !== null && failed === (view ?? graph);
  // While the next scene is laid out the last one stays on the canvas, so the people who stay move
  // to their new places (plan §5.2) instead of the canvas starting over; the skeleton is for the first.
  // The scene's nodes and edges, built once per layout and per `show`, and kept as state: a
  // selection then changes only the few it touches (plan §4.8). (React Compiler cannot keep them
  // apart from the selection: selectFlow takes them as an argument it might change.)
  const showHistorical = params.show === 'historical';
  // The Lineage view is drawn from its root, whoever is in focus: nobody is marked as the focus there.
  const markFocus = viewKind(params) !== 'lineage';
  const kept = laidOut && flowOf?.laidOut === laidOut && flowOf.showHistorical === showHistorical && flowOf.markFocus === markFocus ? flowOf.base : null;
  const base = kept ?? (laidOut ? flowBase(laidOut.graph, laidOut.scene, laidOut.more, showHistorical, markFocus) : null);
  if (laidOut && base && !kept) setFlowOf({ laidOut, showHistorical, markFocus, base });
  // M06 seam: select-lit. The selection's routes of descent are lit, the rest dimmed (package B).
  const shownFlow = base ? selectFlow(base, selectedId) : null;
  // The click paints only the selected node's ring (plan §5.8 (c), INP); the rest of a selection
  // follows once that frame is painted (useAfterPaint): the lit routes, and the panel with this
  // person (a panel already open shows the last one until then; one that opens follows a step
  // later still: panel.tsx). Lighting the routes and dimming the rest restyles every drawn card
  // and link (a card's dim tones are custom properties all its elements inherit): about 1,100
  // elements in the Lineage view of Demo Lineage A, some 70 ms of style and 35 ms of paint at 4x
  // CPU throttling. The panel's update renders the next person's header, and measures the room
  // the canvas keeps above the sheet (panel.tsx useKeepAbove), which lays out the whole page: on
  // a phone with the sheet open that was a third of the tap's response. Until then the last
  // selection's routes stay lit; the selected person is never dimmed under their ring (globals.css,
  // M06 route highlight), and is lit with their routes, so that first frame restyles little else and
  // adds no halo (a filter: WebKit restacks the whole viewport for one). A cleared selection closes
  // the panel at once.
  const drawnSelection = useAfterPaint(selectedId);
  const drawnFlow = drawnSelection === selectedId ? shownFlow : base ? selectFlow(base, drawnSelection) : null;
  const lit = drawnFlow && laidOut ? litOf(drawnFlow, laidOut.graph, drawnSelection) : NO_LIGHT;
  const flow = shownFlow ? litFlow(shownFlow, lit) : null;
  const panelId = selectedId === null ? null : drawnSelection;
  const selected = laidOut && panelId ? laidOut.graph.nodes.find((n) => n.id === panelId) ?? null : null;
  const selectedMore = selected ? laidOut?.more.get(selected.id) ?? 0 : 0;
  const selectedGeneration = selected ? flow?.nodes.find((n) => n.id === selected.id)?.data.generation ?? null : null;
  const focusNode = graph?.nodes.find((n) => n.id === focus) ?? null;
  const kind = viewKind(params);
  const focusLineages = (focusNode?.lineageIds ?? []).map((id) => graph?.lineages.find((l) => l.id === id)).filter((l) => l !== undefined);

  // Only the list needs the server (it renders the M04 list view); the graph is all in the browser.
  const setView = (next: 'graph' | 'list') => void setUrl({ view: next === 'graph' ? null : next }, { shallow: next === 'graph', scroll: false });
  // Explorer focus review 2026-11 (ADR 0054, P1): the view buttons build the next view around the
  // person selected, when there is one, not around the focus the explorer opened with: the selected
  // person becomes the focus (in the URL, so the view can still be shared and reloaded), stays
  // selected, and the panel stays open. With nobody selected the focus stays.
  const chosen = selectedId !== null && selectedId !== focus ? (laidOut?.graph.nodes.find((n) => n.id === selectedId) ?? null) : null;
  const setKind = (next: ViewKind) => {
    const ids = (chosen ?? focusNode)?.lineageIds ?? [];
    const steps = next === 'generations' ? GENERATIONS_DEFAULT : null;
    void setUrl({
      // A new focus drops the list's page and routes, which were the person before's (centerOn in panel.tsx).
      ...(chosen ? { focus: chosen.id, page: null, routes: null } : {}),
      up: steps,
      down: steps,
      // The Lineage view: the lineage shown now, when the person belongs to it; else their first.
      lineage: next !== 'lineage' ? null : params.lineage && ids.includes(params.lineage) ? params.lineage : (ids[0] ?? starts[0]?.id ?? null),
    });
  };
  const currentUp = read?.procedure === 'ego' ? read.input.up : 0;
  const currentDown = read?.procedure === 'ego' ? read.input.down : read?.input.depth ?? 0;

  const notFound = query.isError && isFinal(query.error);
  const canvasShown = focus !== null && !notFound && !(query.isError && !graph) && !layoutError && flow !== null && laidOut !== null;
  // Whether the canvas has mounted (its chunk is here): until then the skeleton stays over it, the
  // same elements from the first frame (Skeleton), not a new skeleton while the chunk loads.
  const [canvasMounted, setCanvasMounted] = useState(false);
  const skeletonShown = focus !== null && !notFound && !(query.isError && !graph) && !layoutError && !(canvasShown && canvasMounted);
  const lineageName = starts.find((l) => l.id === params.lineage)?.name ?? null;
  // P2 (ADR 0054): the heading names what the view is built around: the lineage in the Lineage view
  // (drawn from its root, whoever is in focus), the person in focus in the other two.
  const heading: { text: string; lineage: boolean } | null =
    kind === 'lineage' && lineageName ? { text: lineageName, lineage: true } : focusNode ? { text: focusNode.displayName, lineage: false } : null;

  // M06 seam: panel. Open only while the graph is shown: a phone's sheet is a portal, which
  // <Activity> does not hide (package B); back in Graph the kept selection opens it again.
  const panelMode: PanelMode | null =
    studentsOf !== null ? { kind: 'students', teacherId: studentsOf } : selected ? { kind: 'person', id: selected.id } : null;
  const panelOpen = panelMode !== null && params.view === 'graph' && canvasShown;
  // M06 seam: node-slot (the buttons inside a node and the summary node; package C fills onExpand and pending).
  const actions: NodeActions = { expand: expansions.onExpand, pending: expansions.pending, openStudents, closeStudents };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Always visible: what is in focus, and Graph / List. */}
      {/* Inside the side safe areas at every width: from md the rail has the left one, the explorer the right. */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border-subtle py-2 pr-[max(1rem,env(safe-area-inset-right,0px))] pl-[max(1rem,env(safe-area-inset-left,0px))] md:pr-[max(1.5rem,env(safe-area-inset-right,0px))] md:pl-6">
        <div className="min-w-0">
          <p className="eyebrow max-md:sr-only">Explorer · {VIEW_LABELS[kind]}</p>
          {params.view === 'graph' ? (
            <div className="flex min-w-0 items-center gap-1">
              {/* P5 (ADR 0054): a chunk of its own, loaded with the canvas (the explorer's first JavaScript is at its budget). */}
              <FocusTrail params={params} label={heading?.text ?? null} setUrl={setUrl} />
              <h1 className="truncate font-display text-xl leading-tight md:text-2xl">
                {heading ? (
                  // A name, a lineage's too, is never rewritten by page translation (as LineageName).
                  <span lang={heading.lineage ? undefined : 'und-Latn'} translate="no">
                    {heading.text}
                  </span>
                ) : (
                  'Lineage graph'
                )}
              </h1>
            </div>
          ) : null}
        </div>
        <Segmented
          label="Show as"
          value={params.view}
          options={[
            { value: 'graph', label: 'Graph' },
            { value: 'list', label: 'List' },
          ]}
          onChange={setView}
        />
      </div>

      <Activity mode={params.view === 'graph' ? 'visible' : 'hidden'}>
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Phone review 2026-11 (ADR 0053): under md the view's options (the steppers, the lineage
              picker, "Show former students") fold behind one Options button, so the graph keeps the
              screen; from md they stay in the row as before. */}
          <div className="relative flex flex-wrap items-center gap-2 border-b border-border-subtle py-2 pr-[max(1rem,env(safe-area-inset-right,0px))] pl-[max(1rem,env(safe-area-inset-left,0px))] md:pr-[max(1.5rem,env(safe-area-inset-right,0px))] md:pl-6">
            <Segmented
              label="View"
              value={kind}
              options={[
                { value: 'person', label: 'Person' },
                { value: 'generations', label: 'Generations' },
                { value: 'lineage', label: 'Lineage' },
              ]}
              onChange={setKind}
            />
            <OptionsDisclosure changed={params.show === 'historical'}>
              {kind === 'generations' ? (
                <>
                  <Stepper label="Teachers" value={currentUp} min={0} max={MAX_UP} onChange={(up) => void setUrl({ up })} />
                  <Stepper label="Students" value={currentDown} min={0} max={MAX_DOWN} onChange={(down) => void setUrl({ down })} />
                </>
              ) : null}
              {kind === 'lineage' && focusLineages.length > 1 ? (
                <Segmented
                  label="Lineage"
                  value={params.lineage ?? ''}
                  options={focusLineages.map((l) => ({ value: l.id, label: <span translate="no">{l.name}</span> }))}
                  onChange={(lineage) => void setUrl({ lineage })}
                />
              ) : null}
              <label className="flex min-h-11 shrink-0 cursor-pointer items-center gap-2 px-1 text-sm">
                <input
                  type="checkbox"
                  defaultChecked={params.show === 'historical'}
                  key={params.show ?? 'none'}
                  onChange={(e) => void setUrl({ show: e.currentTarget.checked ? 'historical' : null })}
                  className="size-5 cursor-pointer accent-[var(--fg)]"
                />
                Show former students
              </label>
            </OptionsDisclosure>
          </div>

          <div className="relative flex min-h-0 flex-1 flex-col">
            <div className="relative min-h-0 flex-1">
              {!focus ? null : notFound ? (
                <div className="absolute inset-0 grid place-items-center p-6 text-center">
                  <p className="max-w-[40ch] text-ui text-fg-muted">There is no public profile with this address in the record.</p>
                </div>
              ) : query.isError && !graph ? (
                <div role="alert" className="absolute inset-0 grid place-items-center p-6 text-center">
                  <div className="grid justify-items-center gap-3">
                    <p className="max-w-[40ch] text-ui">The lineage could not be loaded. Nothing was changed.</p>
                    <button type="button" className={buttonVariants({ variant: 'secondary' })} onClick={() => void query.refetch()}>
                      Retry
                    </button>
                  </div>
                </div>
              ) : layoutError ? (
                <div role="alert" className="absolute inset-0 grid place-items-center p-6 text-center">
                  <p className="max-w-[44ch] text-ui">
                    This lineage could not be drawn.{' '}
                    {focusNode ? (
                      <Link href={`/people/${focusNode.slug}/lineage`} className="link">
                        Open the list view
                      </Link>
                    ) : null}
                  </p>
                </div>
              ) : flow && laidOut ? (
                <ExplorerCanvas
                  scene={laidOut.scene}
                  nodes={flow.nodes}
                  edges={flow.edges}
                  onSelect={select}
                  onMount={() => setCanvasMounted(true)}
                  lineageNames={new Map(laidOut.graph.lineages.map((l) => [l.id, l.name]))}
                  // M06 seams (canvas.tsx CanvasProps)
                  actions={actions}
                  notice={expansions.notice}
                  anchorId={laidOut.anchorId}
                  highlighting={lit.nodes.size > 0}
                  panel={panelHandle}
                  handle={canvasHandle}
                >
                  {ready ? null : (
                    <p
                      role="status"
                      data-testid="explorer-relayout"
                      className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 rounded-sm border border-border-subtle bg-surface-1 px-3 py-1.5 text-sm text-fg-muted"
                    >
                      Laying out the lineage…
                    </p>
                  )}
                  <div
                    data-testid="explorer-legend"
                    // The first view keeps the people it shows clear of it (largeViewStart, wholeViewStart).
                    data-canvas-overlay
                    // Clear of the zoom buttons on the right; from md the frame reaches the screen's bottom edge, so above the home indicator.
                    className="pointer-events-auto absolute bottom-3 left-[max(0.75rem,env(safe-area-inset-left,0px))] max-w-[calc(100%-4.75rem-max(0.75rem,env(safe-area-inset-right,0px)))] rounded-sm border border-border-subtle bg-surface-1 px-2 py-1 [--seal-ground:var(--surface-1)] md:bottom-[max(0.75rem,env(safe-area-inset-bottom,0px))] md:left-3 md:px-3 md:py-2"
                  >
                    {/* Always shown (plan M05: the legend is permanently visible); compact under md
                        (ADR 0053): smaller words and gaps, so it takes less of a phone's graph. */}
                    <Legend kinds={drawnKinds(laidOut.graph, flow.edges)} labels={legendWording(laidOut.graph, flow.edges)} layout="wrap" strokes="canvas" className="max-md:gap-x-2.5 max-md:gap-y-0 max-md:[&_.text-sm]:text-xs" />
                    {/* The marks on the cards (not on the dots: globals.css, Ink restyle). */}
                    <MarkKey
                      marks={markKinds(flow.nodes.filter((n) => !n.hidden).map((n) => n.data.mark))}
                      className="mt-2 max-md:mt-0 max-md:gap-x-2.5 max-md:gap-y-0 max-md:[&_li]:gap-1.5 max-md:[&_li]:text-xs"
                    />
                  </div>
                </ExplorerCanvas>
              ) : null}
              {/* A place of its own among the children, so it stays the same element until the
                  canvas has mounted; the answer laid out gives it its shape once it is here. */}
              {skeletonShown ? (
                <Skeleton
                  graph={laidOut ? laidOut.source : coming}
                  showHistorical={params.show === 'historical'}
                  phone={phoneShape}
                  narrow={narrow === true && kind === 'person'}
                />
              ) : null}
            </div>
            {/* M06 seam: panel. Mounted with the canvas, closed until a selection opens it, so the
                first selection does not wait for its chunk (panel.tsx; a phone's sheet: package B). */}
            {canvasShown && laidOut ? (
              <ExplorerPanel
                open={panelOpen}
                mode={panelMode}
                graph={laidOut.graph}
                person={selected}
                generation={selectedGeneration}
                more={selectedMore}
                openProfile={
                  selected ? (
                    // ADR 0054 (P3): beside "Show their tree", the panel's main action, it is the second one.
                    <Link href={`/people/${selected.slug}`} className={buttonVariants({ variant: kind !== 'lineage' && selected.id === focus ? 'primary' : 'secondary' })}>
                      Open profile
                    </Link>
                  ) : null
                }
                routes={lit.routes}
                url={url}
                setUrl={setUrl}
                onClose={closePanel}
                actions={{ ...actions, openStudents: listStudents }}
                handle={panelHandle}
                canvas={canvasHandle}
              />
            ) : null}
          </div>
        </div>
      </Activity>

      <Activity mode={params.view === 'list' ? 'visible' : 'hidden'}>
        {/* Positioned (relative), so the list's visually hidden text (sr-only: position absolute)
            is placed and clipped inside this scroller; without it the text escaped to the page,
            which became as tall as the list and scrolled as well. */}
        <div data-testid="explorer-list" className={cx('relative min-h-0 flex-1 overflow-y-auto overscroll-contain')}>
          {focusList ?? (
            <p role="status" className="p-6 text-ui text-fg-muted">
              Loading the list…
            </p>
          )}
        </div>
      </Activity>
    </div>
  );
}
