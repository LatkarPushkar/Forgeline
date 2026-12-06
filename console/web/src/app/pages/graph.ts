import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { GraphEdge, GraphNode, GraphResponse, KnowledgeGraph, Store } from '../api';
import { AgoPipe } from '../ui';

type View = 'files' | 'folders';
interface VNode { id: string; label: string; short: string; kind: string; group: string; loc?: number; r: number; x: number; y: number; vx: number; vy: number; weight: number }
interface VLink { s: number; t: number; type: string; w: number }

const W = 1000;
const H = 700;

/** Stable pseudo-random numbers from a string, so the same graph always lays out the same way. */
function seeded(id: string) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}
/** Force-directed layout, computed up front (no animation): repulsion, springs, and a pull to each group's centre. */
function layout(nodes: VNode[], links: VLink[]) {
  const groups = [...new Set(nodes.map((n) => n.group))];
  const centre = new Map(groups.map((g, i) => {
    const a = (i / Math.max(1, groups.length)) * Math.PI * 2;
    const rad = groups.length > 1 ? Math.min(W, H) * 0.38 : 0;
    return [g, { x: W / 2 + Math.cos(a) * rad, y: H / 2 + Math.sin(a) * rad }];
  }));
  for (const n of nodes) {
    const rnd = seeded(n.id);
    const c = centre.get(n.group)!;
    n.x = c.x + (rnd() - 0.5) * 120;
    n.y = c.y + (rnd() - 0.5) * 120;
  }
  const N = nodes.length;
  const iterations = N > 1500 ? 120 : N > 600 ? 200 : 320;
  const cell = 70;
  for (let it = 0; it < iterations; it++) {
    const alpha = 1 - it / iterations;
    // Repulsion: exact for small graphs, a spatial grid for large ones.
    if (N <= 600) {
      for (let i = 0; i < N; i++)
        for (let j = i + 1; j < N; j++) repel(nodes[i], nodes[j], alpha);
    } else {
      const grid = new Map<string, number[]>();
      nodes.forEach((n, i) => {
        const k = `${Math.floor(n.x / cell)},${Math.floor(n.y / cell)}`;
        (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
      });
      nodes.forEach((n, i) => {
        const cx = Math.floor(n.x / cell), cy = Math.floor(n.y / cell);
        for (let dx = -1; dx <= 1; dx++)
          for (let dy = -1; dy <= 1; dy++)
            for (const j of grid.get(`${cx + dx},${cy + dy}`) ?? []) if (j > i) repel(n, nodes[j], alpha);
      });
    }
    for (const l of links) {
      const a = nodes[l.s], b = nodes[l.t];
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1;
      const f = ((d - (40 + a.r + b.r)) * 0.02 * alpha) / Math.max(1, Math.sqrt(Math.min(a.weight, b.weight)));
      a.vx += (dx / d) * f; a.vy += (dy / d) * f;
      b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
    }
    for (const n of nodes) {
      const c = centre.get(n.group)!;
      n.vx += (c.x - n.x) * 0.02 * (0.4 + alpha) + (W / 2 - n.x) * 0.0006;
      n.vy += (c.y - n.y) * 0.02 * (0.4 + alpha) + (H / 2 - n.y) * 0.0006;
      n.x += Math.max(-20, Math.min(20, n.vx));
      n.y += Math.max(-20, Math.min(20, n.vy));
      n.vx *= 0.55; n.vy *= 0.55;
    }
  }
}
function repel(a: VNode, b: VNode, alpha: number) {
  let dx = a.x - b.x, dy = a.y - b.y;
  let d2 = dx * dx + dy * dy;
  if (d2 < 0.01) { dx = 0.1; dy = 0.1; d2 = 0.02; }
  const min = a.r + b.r + 6;
  const f = (900 * (0.3 + alpha)) / d2 + (d2 < min * min ? 0.5 : 0);
  const d = Math.sqrt(d2);
  a.vx += (dx / d) * f; a.vy += (dy / d) * f;
  b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
}

@Component({
  selector: 'fc-graph',
  imports: [RouterLink, AgoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(window:pointerup)': 'endDrag()', '(window:pointermove)': 'onMove($event)' },
  template: `
    <div class="page-title-row">
      <h1><span class="tech-eyebrow">graph://{{ name() }}</span>Knowledge graph</h1>
      <span class="spacer"></span>
      <a class="btn btn-small" [routerLink]="['/projects', name()]">Project</a>
      <a class="btn btn-small" [routerLink]="['/projects', name(), 'board']">Kanban board</a>
      <button class="btn btn-small" [class.btn-primary]="!data()?.built || stale()" type="button" (click)="build()" [disabled]="building()">
        {{ building() ? 'Building…' : data()?.built ? 'Rebuild' : 'Build the graph' }}
      </button>
    </div>

    @if (error(); as e) {
      <p class="banner banner-critical" role="alert">{{ e }}</p>
    }

    @if (data(); as d) {
      @if (!d.built) {
        <div class="card empty">
          <h2>No knowledge graph yet</h2>
          <p class="muted">The graph maps the project's files, how they import each other, which tests cover them, the routes they serve and the requirements they trace to. It is built from the code alone, with no model calls, in a few seconds.</p>
          <button class="btn btn-primary" type="button" (click)="build()" [disabled]="building()">{{ building() ? 'Building…' : 'Build the graph' }}</button>
        </div>
      } @else if (d.graph; as g) {
        <p class="muted small">
          {{ g.profile.language }} · tests via {{ g.profile.runner || 'unknown' }} · built {{ d.builtAt | ago }} from commit <span class="tag">{{ d.commit || '?' }}</span>
          @if (stale()) {
            <span class="warn"> · the project is now at <span class="tag">{{ d.head }}</span>: rebuild to see the latest code</span>
          }
        </p>
        <dl class="tiles">
          <div class="tile"><dt>Source files</dt><dd>{{ g.insights.stats['sourceFiles'] ?? 0 }}</dd></div>
          <div class="tile"><dt>Test files</dt><dd>{{ g.insights.stats['testFiles'] ?? 0 }}</dd></div>
          <div class="tile"><dt>With a direct test</dt><dd [class.warn]="(g.insights.stats['testedSourceFiles'] ?? 0) < (g.insights.stats['sourceFiles'] ?? 0)">{{ g.insights.stats['testedSourceFiles'] ?? 0 }}<small class="muted"> / {{ g.insights.stats['sourceFiles'] ?? 0 }}</small></dd></div>
          <div class="tile"><dt>Import links</dt><dd>{{ g.insights.stats['importEdges'] ?? 0 }}</dd></div>
          <div class="tile"><dt>Routes</dt><dd>{{ g.insights.stats['routes'] ?? 0 }}</dd></div>
          <div class="tile"><dt>Requirements</dt><dd>{{ g.insights.stats['requirements'] ?? 0 }}</dd></div>
          <div class="tile"><dt>Import cycles</dt><dd [class.bad]="g.insights.cycles.length">{{ g.insights.cycles.length }}</dd></div>
        </dl>

        <div class="filters graph-tools" role="group" aria-label="Graph view">
          <button type="button" class="chip" [class.on]="view() === 'files'" [attr.aria-pressed]="view() === 'files'" (click)="setView('files')">Files</button>
          <button type="button" class="chip" [class.on]="view() === 'folders'" [attr.aria-pressed]="view() === 'folders'" (click)="setView('folders')">Folders</button>
          @if (view() === 'files') {
            <label class="chip"><input type="checkbox" [checked]="showTests()" (change)="showTests.set($any($event.target).checked)" /> Tests</label>
            @if (counts()['route']) {<label class="chip"><input type="checkbox" [checked]="showRoutes()" (change)="showRoutes.set($any($event.target).checked)" /> Routes</label>}
            @if (counts()['requirement']) {<label class="chip"><input type="checkbox" [checked]="showReqs()" (change)="showReqs.set($any($event.target).checked)" /> Requirements</label>}
          }
          <label class="chip"><input type="checkbox" [checked]="showLabels()" (change)="showLabels.set($any($event.target).checked)" /> Labels</label>
          <input class="board-search" type="search" placeholder="Find a file, route or requirement" aria-label="Find in the graph" [value]="query()" (input)="query.set($any($event.target).value)" (keydown.enter)="selectFirstMatch()" />
          <span class="spacer"></span>
          <button type="button" class="btn btn-small" (click)="zoomBy(1.25)" aria-label="Zoom in">+</button>
          <button type="button" class="btn btn-small" (click)="zoomBy(0.8)" aria-label="Zoom out">−</button>
          <button type="button" class="btn btn-small" (click)="fit()">Fit</button>
        </div>

        <div class="graph-layout">
          <div class="graph-canvas card flush">
            <svg #svg [attr.viewBox]="'0 0 ' + W + ' ' + H" role="img" [attr.aria-label]="'Knowledge graph of ' + g.repo + ': ' + vnodes().length + ' nodes and ' + vlinks().length + ' links'"
              (wheel)="onWheel($event)" (pointerdown)="startPan($event)">
              <defs>
                <filter id="kg-glow" x="-50%" y="-50%" width="200%" height="200%">
                  <feGaussianBlur stdDeviation="2.4" result="b" />
                  <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
                </filter>
              </defs>
              <g [attr.transform]="transform()">
                <g class="kg-edges">
                  @for (l of vlinks(); track $index) {
                    @let a = vnodes()[l.s];
                    @let b = vnodes()[l.t];
                    <line [attr.x1]="a.x" [attr.y1]="a.y" [attr.x2]="b.x" [attr.y2]="b.y" [attr.stroke]="color(a)"
                      [class]="'kg-edge kg-edge-' + l.type" [class.kg-dim]="dimEdge(l)" [class.kg-hot]="hotEdge(l)"
                      [attr.stroke-width]="view() === 'folders' ? 0.6 + Math.min(4, l.w / 2) : 0.7" />
                  }
                </g>
                @if (view() === 'files') {
                  @for (c of clusters(); track c.group) {
                    <text class="kg-cluster" [attr.x]="c.x" [attr.y]="c.y" [attr.fill]="c.color" [class.kg-dim]="!!selected()">{{ c.label }}</text>
                  }
                }
                <g filter="url(#kg-glow)">
                  @for (n of vnodes(); track n.id; let i = $index) {
                    <g class="kg-node" [class.kg-dim]="dimNode(n)" [class.kg-sel]="selected() === n.id" [class.kg-match]="matches().has(n.id)"
                      (pointerdown)="startDrag($event, i)" (click)="select(n.id); $event.stopPropagation()">
                      <title>{{ n.label }}</title>
                      @if (n.kind === 'test') {
                        <circle class="kg-hollow" [attr.cx]="n.x" [attr.cy]="n.y" [attr.r]="n.r" [style.stroke]="color(n)" />
                      } @else {
                        <circle [attr.cx]="n.x" [attr.cy]="n.y" [attr.r]="n.r" [attr.fill]="color(n)" />
                      }
                    </g>
                  }
                </g>
                @for (n of vnodes(); track n.id) {
                  @if (labelled(n)) {
                    <text class="kg-label" [class.kg-dim]="dimNode(n)" [attr.x]="n.x + n.r + 3" [attr.y]="n.y + 3">{{ n.short }}</text>
                  } @else if (n.r >= 8 && n.loc) {
                    <text class="kg-datum" [class.kg-dim]="dimNode(n)" [attr.x]="n.x + n.r + 2" [attr.y]="n.y - n.r">{{ n.loc }}</text>
                  }
                }
              </g>
            </svg>
            <div class="hud-block" aria-hidden="true">
              <p class="hud-title">{{ g.repo }} <span>// knowledge graph</span></p>
              <p>SRC {{ g.insights.stats['sourceFiles'] ?? 0 }} · TEST {{ g.insights.stats['testFiles'] ?? 0 }} · LOC {{ g.insights.stats['sourceLoc'] ?? 0 }}</p>
              <p>IMP {{ g.insights.stats['importEdges'] ?? 0 }} · RTE {{ g.insights.stats['routes'] ?? 0 }} · REQ {{ g.insights.stats['requirements'] ?? 0 }}</p>
              <p>COV {{ g.insights.stats['testedSourceFiles'] ?? 0 }}/{{ g.insights.stats['sourceFiles'] ?? 0 }} · CYC {{ g.insights.cycles.length }} · SYM {{ g.insights.stats['symbols'] ?? 0 }}</p>
              <p class="hud-dim">{{ view() === 'files' ? 'FILES' : 'FOLDERS' }} · N {{ vnodes().length }} · E {{ vlinks().length }} · Z {{ (zoom() * 100).toFixed(0) }}%</p>
            </div>
            <div class="hud-tag" aria-hidden="true">{{ g.profile.language }} · {{ g.profile.runner || '?' }} · &#64;{{ d.commit || '?' }}</div>
            @if (selected(); as sel) {
              <div class="hud hud-bl" aria-hidden="true"><span>SEL</span><b>{{ labelOf(sel) }}</b></div>
            }
            <p class="kg-legend muted small">
              @if (view() === 'files') {
                <span>colour = cluster (folder, tests, routes, requirements)</span>
                <span>size = lines of code</span>
                <span>○ hollow = test file</span>
                <span>line = import / test / serves / implements, coloured by its source</span>
              } @else {
                <span>circle = folder (size = files) · line width = import links between folders</span>
              }
              <span>scroll: zoom · drag: pan or move · click: inspect</span>
            </p>
          </div>

          <aside class="graph-side">
            @if (detail(); as dt) {
              <section class="card">
                <div class="stage-line">
                  <h2 class="kg-title">{{ dt.title }}</h2>
                  <button type="button" class="btn btn-small" (click)="select(null)" aria-label="Close details">×</button>
                </div>
                @if (dt.facts.length) {
                  <dl class="spec">
                    @for (f of dt.facts; track f[0]) {<div><dt>{{ f[0] }}</dt><dd>{{ f[1] }}</dd></div>}
                  </dl>
                }
                @for (s of dt.sections; track s.label) {
                  <h3 class="kg-h">{{ s.label }} <span class="count">{{ s.ids.length || s.text.length }}</span></h3>
                  @if (s.ids.length) {
                    <ul class="kg-chips">
                      @for (id of s.ids.slice(0, 80); track id) {
                        <li><button type="button" class="kg-chip" (click)="select(id)" [title]="labelOf(id)">{{ labelOf(id) }}</button></li>
                      }
                    </ul>
                  } @else if (s.text.length) {
                    <ul class="kg-list">
                      @for (t of s.text; track t) {<li class="mono small">{{ t }}</li>}
                    </ul>
                  } @else {
                    <p class="muted small">none</p>
                  }
                }
              </section>
            } @else {
              <section class="card">
                <h2 class="kg-title">Most depended on</h2>
                <ul class="kg-chips">
                  @for (h of g.insights.hubs; track h.file) {<li><button type="button" class="kg-chip" (click)="select('file:' + h.file)">{{ h.file }}</button></li>}
                </ul>
                <h2 class="kg-title">Changed most often</h2>
                <ul class="kg-chips">
                  @for (h of g.insights.hotspots; track h.file) {<li><button type="button" class="kg-chip" (click)="select('file:' + h.file)">{{ h.file }}</button></li>}
                </ul>
                <h2 class="kg-title warn">No direct test <span class="count">{{ g.insights.untested.length }}</span></h2>
                @if (g.insights.untested.length) {
                  <ul class="kg-chips">
                    @for (h of g.insights.untested.slice(0, 40); track h.file) {<li><button type="button" class="kg-chip" (click)="select('file:' + h.file)">{{ h.file }}</button></li>}
                  </ul>
                } @else {
                  <p class="muted small">Every source file has a direct test.</p>
                }
                @if (g.insights.cycles.length) {
                  <h2 class="kg-title bad">Import cycles</h2>
                  @for (c of g.insights.cycles.slice(0, 6); track $index) {
                    <p class="mono small">{{ c.join(' → ') }}</p>
                  }
                }
              </section>
            }
          </aside>
        </div>
      }
    } @else if (!error()) {
      <p class="muted">Reading the graph…</p>
    }
  `,
})
export class Graph {
  readonly name = input.required<string>();
  private readonly store = inject(Store);
  protected readonly W = W;
  protected readonly H = H;
  protected readonly Math = Math;
  private readonly svg = viewChild<ElementRef<SVGSVGElement>>('svg');

  protected readonly data = signal<GraphResponse | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly building = signal(false);
  protected readonly view = signal<View>('files');
  protected readonly showTests = signal(true);
  protected readonly showRoutes = signal(true);
  protected readonly showReqs = signal(false);
  protected readonly showLabels = signal(false);
  protected readonly query = signal('');
  protected readonly selected = signal<string | null>(null);
  protected readonly zoom = signal(1);
  protected readonly pan = signal({ x: 0, y: 0 });
  /** bumped when a node is dragged, so the template redraws its edges */
  private readonly moved = signal(0);

  constructor() {
    effect(() => {
      const n = this.name();
      this.data.set(null);
      this.selected.set(null);
      this.store.graph(n).then((d) => this.data.set(d), (e) => this.error.set(e instanceof Error ? e.message : String(e)));
    });
    // A new layout starts fitted.
    effect(() => {
      this.laid();
      queueMicrotask(() => this.fit());
    });
  }

  protected readonly stale = computed(() => {
    const d = this.data();
    return !!(d?.built && d.commit && d.head && !d.head.startsWith(d.commit) && !d.commit.startsWith(d.head));
  });

  private readonly graph = computed<KnowledgeGraph | null>(() => this.data()?.graph ?? null);
  private readonly byId = computed(() => new Map((this.graph()?.nodes ?? []).map((n) => [n.id, n])));
  private readonly out = computed(() => index(this.graph()?.edges ?? [], 'from'));
  private readonly inn = computed(() => index(this.graph()?.edges ?? [], 'to'));
  protected readonly counts = computed(() => {
    const c: Record<string, number> = {};
    for (const n of this.graph()?.nodes ?? []) c[n.type] = (c[n.type] ?? 0) + 1;
    return c;
  });

  /** The nodes and links on screen, laid out. */
  private readonly laid = computed(() => {
    const g = this.graph();
    if (!g) return { nodes: [] as VNode[], links: [] as VLink[] };
    return this.view() === 'folders' ? foldersView(g) : filesView(g, { tests: this.showTests(), routes: this.showRoutes(), reqs: this.showReqs() });
  });
  // A new array on every drag step: a signal holding the same array would not tell the template.
  protected readonly vnodes = computed(() => {
    this.moved();
    return [...this.laid().nodes];
  });
  protected readonly vlinks = computed(() => this.laid().links);

  /** The selected node and everything one link away from it. */
  private readonly near = computed(() => {
    const s = this.selected();
    if (!s) return null;
    const set = new Set([s]);
    const nodes = this.laid().nodes;
    for (const l of this.laid().links) {
      if (nodes[l.s].id === s) set.add(nodes[l.t].id);
      if (nodes[l.t].id === s) set.add(nodes[l.s].id);
    }
    return set;
  });
  protected readonly matches = computed(() => {
    const q = this.query().trim().toLowerCase();
    if (q.length < 2) return new Set<string>();
    return new Set(this.laid().nodes.filter((n) => n.label.toLowerCase().includes(q)).map((n) => n.id));
  });
  protected dimNode(n: VNode) {
    const near = this.near();
    if (near) return !near.has(n.id);
    const m = this.matches();
    return m.size > 0 && !m.has(n.id);
  }
  protected dimEdge(l: VLink) {
    const near = this.near();
    if (!near) return this.matches().size > 0;
    const nodes = this.laid().nodes;
    return !(nodes[l.s].id === this.selected() || nodes[l.t].id === this.selected());
  }
  protected hotEdge(l: VLink) {
    const s = this.selected();
    const nodes = this.laid().nodes;
    return !!s && (nodes[l.s].id === s || nodes[l.t].id === s);
  }
  protected labelled(n: VNode) {
    if (this.showLabels() || this.view() === 'folders') return true;
    if (this.near()?.has(n.id) || this.matches().has(n.id)) return true;
    return this.zoom() >= 1.8 || n.r >= 11;
  }
  /** Each cluster gets the next colour along a spectrum (yellow, orange, red, magenta, violet, blue, cyan, green), in layout order, so neighbouring clusters shade into each other. */
  private readonly groupColor = computed(() => {
    const groups = [...new Set(this.laid().nodes.map((n) => n.group))];
    const m = new Map<string, string>();
    groups.forEach((g, i) => {
      const t = groups.length > 1 ? i / (groups.length - 1) : 0;
      const h = (52 - t * 290 + 360) % 360;
      m.set(g, `hsl(${h.toFixed(0)} 95% 60%)`);
    });
    return m;
  });
  protected color(n: VNode) {
    return this.groupColor().get(n.group) ?? '#8ab4ff';
  }
  /** One label per cluster, above its nodes: "LIB/DB · 9". */
  protected readonly clusters = computed(() => {
    const by = new Map<string, VNode[]>();
    for (const n of this.vnodes()) (by.get(n.group) ?? by.set(n.group, []).get(n.group)!).push(n);
    return [...by].filter(([, ns]) => ns.length >= 2).map(([group, ns]) => {
      const x = ns.reduce((s, n) => s + n.x, 0) / ns.length;
      const top = Math.min(...ns.map((n) => n.y - n.r));
      return { group, x: x - 20, y: top - 10, color: this.color(ns[0]), label: `${group === 'route' ? 'routes' : group === 'requirement' ? 'requirements' : group}`.toUpperCase() + ` · ${ns.length}` };
    });
  });
  /** Stop an edge at the target circle's rim so its arrowhead shows. */
  protected edgeEnd(a: VNode, b: VNode) {
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1;
    return { x: b.x - (dx / d) * (b.r + 1.5), y: b.y - (dy / d) * (b.r + 1.5) };
  }

  protected labelOf(id: string): string {
    const n = this.byId().get(id);
    if (!n) return id.replace(/^area:/, '');
    return nodeLabel(n);
  }

  protected setView(v: View) {
    this.view.set(v);
    this.selected.set(null);
  }
  protected select(id: string | null) {
    if (id && this.view() === 'folders' && id.startsWith('file:')) this.view.set('files');
    if (id?.startsWith('requirement:') || id?.startsWith('epic:')) this.showReqs.set(true);
    if (id?.startsWith('file:') && this.byId().get(id)?.kind === 'test') this.showTests.set(true);
    this.selected.set(id);
  }
  protected selectFirstMatch() {
    const first = [...this.matches()][0];
    if (first) this.select(first);
  }

  /** What the details panel shows for the selected node. */
  protected readonly detail = computed(() => {
    const id = this.selected();
    if (!id) return null;
    const rel = (t: string, dir: 'out' | 'in') => ((dir === 'out' ? this.out() : this.inn()).get(id) ?? []).filter((e) => e.type === t).map((e) => (dir === 'out' ? e.to : e.from));
    if (id.startsWith('area:')) {
      const files = rel('contains', 'out');
      return { title: id.slice(5), facts: [['type', 'folder'], ['files', String(files.length)]], sections: [{ label: 'Files', ids: files, text: [] as string[] }] };
    }
    const n = this.byId().get(id);
    if (!n) return null;
    const S = (label: string, ids: string[], text: string[] = []) => ({ label, ids, text });
    if (n.type === 'file') {
      const syms = rel('defines', 'out').map((s) => this.byId().get(s)).filter((s): s is GraphNode => !!s);
      const sections = [
        S('Imports', rel('imports', 'out')),
        S('Imported by', rel('imports', 'in')),
        n.kind === 'test' ? S('Tests', rel('tests', 'out')) : S('Tested by', rel('tests', 'in')),
        S('Routes served', rel('serves', 'out')),
        S('Requirements', [...rel('implements', 'out'), ...rel('verifies', 'out')]),
        S('Exported symbols', [], syms.map((s) => `${s.kind} ${s.name}  :${s.line}`)),
      ];
      // Everything that imports it, directly or not: what a change to this file can break.
      const seen = new Set([id]);
      const q = [id];
      while (q.length) for (const d of (this.inn().get(q.shift()!) ?? []).filter((e) => e.type === 'imports').map((e) => e.from)) if (!seen.has(d)) { seen.add(d); q.push(d); }
      seen.delete(id);
      const dependents = [...seen];
      sections.push(S(`If it changes: ${dependents.filter((d) => this.byId().get(d)?.kind !== 'test').length} files and ${dependents.filter((d) => this.byId().get(d)?.kind === 'test').length} tests affected`, dependents));
      return { title: n.path ?? id, facts: [['type', n.kind ?? 'file'], ['lines', String(n.loc ?? 0)], ['commits', String(n.churn ?? 0)], ['folder', n.area ?? '-'], ['fan-in', String(rel('imports', 'in').length)], ['fan-out', String(rel('imports', 'out').length)]], sections };
    }
    if (n.type === 'route') return { title: `${n.method} ${n.path}`, facts: [['type', 'route'], ['method', n.method ?? '-']], sections: [S('Served by', rel('serves', 'in'))] };
    if (n.type === 'requirement')
      return { title: `${n.key} ${n.title ?? ''}`, facts: [['type', 'requirement'], ['implemented', String(rel('implements', 'in').length)], ['verified', String(rel('verifies', 'in').length)]], sections: [S('Implemented in', rel('implements', 'in')), S('Verified by', rel('verifies', 'in')), S('Epic', rel('contains', 'in'))] };
    if (n.type === 'epic') return { title: `${n.key} ${n.title ?? ''}`, facts: [['type', 'epic']], sections: [S('Requirements', rel('contains', 'out'))] };
    if (n.type === 'feature') return { title: n.name ?? id, facts: [['type', 'unbuilt feature']], sections: [S('Stub files', rel('stub', 'out'))] };
    return { title: nodeLabel(n), facts: [['type', n.type]], sections: [] };
  });

  protected async build() {
    this.building.set(true);
    this.error.set(null);
    try {
      this.data.set(await this.store.buildGraph(this.name()));
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.building.set(false);
    }
  }

  // ---- zoom, pan, drag -----------------------------------------------------
  protected readonly transform = computed(() => `translate(${this.pan().x} ${this.pan().y}) scale(${this.zoom()})`);
  private drag: { kind: 'pan' | 'node'; i: number; sx: number; sy: number; px: number; py: number; moved: boolean } | null = null;

  /** Screen pixels to viewBox units. */
  private ratio() {
    const r = this.svg()?.nativeElement.getBoundingClientRect();
    return r && r.width ? W / r.width : 1;
  }
  protected zoomBy(f: number, cx = W / 2, cy = H / 2) {
    const z = Math.max(0.15, Math.min(8, this.zoom() * f));
    const k = z / this.zoom();
    const p = this.pan();
    this.pan.set({ x: cx - (cx - p.x) * k, y: cy - (cy - p.y) * k });
    this.zoom.set(z);
  }
  protected onWheel(e: WheelEvent) {
    e.preventDefault();
    const r = this.svg()!.nativeElement.getBoundingClientRect();
    const k = this.ratio();
    this.zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, (e.clientX - r.left) * k, (e.clientY - r.top) * k);
  }
  protected fit() {
    const ns = this.laid().nodes;
    if (!ns.length) return;
    const xs = ns.map((n) => n.x), ys = ns.map((n) => n.y);
    const minX = Math.min(...xs) - 30, maxX = Math.max(...xs) + 90, minY = Math.min(...ys) - 30, maxY = Math.max(...ys) + 30;
    const z = Math.max(0.15, Math.min(2.5, Math.min(W / (maxX - minX), H / (maxY - minY))));
    this.zoom.set(z);
    this.pan.set({ x: (W - (maxX - minX) * z) / 2 - minX * z, y: (H - (maxY - minY) * z) / 2 - minY * z });
  }
  protected startPan(e: PointerEvent) {
    if (this.drag) return;
    this.drag = { kind: 'pan', i: -1, sx: e.clientX, sy: e.clientY, px: this.pan().x, py: this.pan().y, moved: false };
  }
  protected startDrag(e: PointerEvent, i: number) {
    e.stopPropagation();
    const n = this.laid().nodes[i];
    this.drag = { kind: 'node', i, sx: e.clientX, sy: e.clientY, px: n.x, py: n.y, moved: false };
  }
  protected onMove(e: PointerEvent) {
    const d = this.drag;
    if (!d) return;
    const k = this.ratio();
    const dx = (e.clientX - d.sx) * k, dy = (e.clientY - d.sy) * k;
    if (Math.abs(dx) + Math.abs(dy) > 2) d.moved = true;
    if (d.kind === 'pan') this.pan.set({ x: d.px + dx, y: d.py + dy });
    else {
      const n = this.laid().nodes[d.i];
      n.x = d.px + dx / this.zoom();
      n.y = d.py + dy / this.zoom();
      this.moved.update((v) => v + 1);
    }
  }
  protected endDrag() {
    // A click on the background (no drag) clears the selection.
    if (this.drag?.kind === 'pan' && !this.drag.moved) this.selected.set(null);
    this.drag = null;
  }
}

function index(edges: GraphEdge[], by: 'from' | 'to') {
  const m = new Map<string, GraphEdge[]>();
  for (const e of edges) (m.get(e[by]) ?? m.set(e[by], []).get(e[by])!).push(e);
  return m;
}

function nodeLabel(n: GraphNode): string {
  if (n.type === 'file') return n.path ?? n.id;
  if (n.type === 'route') return `${n.method} ${n.path}`;
  if (n.type === 'requirement' || n.type === 'epic') return `${n.key} ${n.title ?? ''}`.trim();
  return n.name ?? n.id;
}

function filesView(g: KnowledgeGraph, show: { tests: boolean; routes: boolean; reqs: boolean }) {
  const keep = (n: GraphNode) =>
    (n.type === 'file' && (n.kind !== 'test' || show.tests)) ||
    (n.type === 'route' && show.routes) ||
    (n.type === 'requirement' && show.reqs) ||
    n.type === 'feature';
  const nodes: VNode[] = g.nodes.filter(keep).map((n) => {
    const label = nodeLabel(n);
    const kind = n.type === 'file' ? (n.kind === 'test' ? 'test' : 'source') : n.type;
    const short = n.type === 'file' ? label.split('/').pop()! : n.type === 'requirement' ? n.key ?? label : label;
    const r = n.type === 'file' ? Math.max(4, Math.min(18, 3 + Math.sqrt(n.loc ?? 1) * 0.9)) : 5;
    const group = n.type === 'file' ? (n.kind === 'test' ? 'tests' : n.area ?? '(root)') : n.type;
    return { id: n.id, label, short, kind, group, loc: n.type === 'file' ? n.loc : undefined, r, x: 0, y: 0, vx: 0, vy: 0, weight: 1 };
  });
  const at = new Map(nodes.map((n, i) => [n.id, i]));
  const links: VLink[] = [];
  const seen = new Set<string>();
  for (const e of g.edges) {
    if (!['imports', 'tests', 'serves', 'implements', 'verifies', 'stub'].includes(e.type)) continue;
    const s = at.get(e.from), t = at.get(e.to);
    if (s === undefined || t === undefined) continue;
    // A test's import of its subject is the same link as "tests": draw it once.
    const k = `${s}>${t}`;
    if (seen.has(k)) continue;
    seen.add(k);
    links.push({ s, t, type: e.type === 'imports' && nodes[s].kind === 'test' ? 'tests' : e.type, w: 1 });
  }
  for (const l of links) { nodes[l.s].weight++; nodes[l.t].weight++; }
  layout(nodes, links);
  return { nodes, links };
}

function foldersView(g: KnowledgeGraph) {
  const files = g.nodes.filter((n) => n.type === 'file' && n.kind !== 'test');
  const area = new Map(files.map((n) => [n.id, n.area ?? '(root)']));
  const size = new Map<string, number>();
  for (const a of area.values()) size.set(a, (size.get(a) ?? 0) + 1);
  const names = [...size.keys()];
  const nodes: VNode[] = names.map((a) => ({
    id: `area:${a}`, label: `${a} (${size.get(a)} files)`, short: a, kind: 'area', group: a,
    r: 6 + Math.sqrt(size.get(a)!) * 3, x: 0, y: 0, vx: 0, vy: 0, weight: 1,
  }));
  const at = new Map(names.map((a, i) => [a, i]));
  const w = new Map<string, number>();
  for (const e of g.edges) {
    if (e.type !== 'imports' || !area.has(e.from) || !area.has(e.to)) continue;
    const a = area.get(e.from)!, b = area.get(e.to)!;
    if (a !== b) w.set(`${a}|${b}`, (w.get(`${a}|${b}`) ?? 0) + 1);
  }
  const links: VLink[] = [...w].map(([k, n]) => {
    const [a, b] = k.split('|');
    return { s: at.get(a)!, t: at.get(b)!, type: 'imports', w: n };
  });
  // Folders all share one group, so the layout spreads them evenly rather than clustering.
  for (const n of nodes) n.group = 'all';
  layout(nodes, links);
  for (const n of nodes) n.group = n.short;
  return { nodes, links };
}
