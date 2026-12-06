import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Portfolio, projectHealth, ProjectSummary, RunSummary, Store } from '../api';
import { AgoPipe, CountUp, RunStatusPill, StageTrack } from '../ui';

const ENVS = ['dev', 'qa', 'uat', 'prod'];

@Component({
  selector: 'fc-dashboard',
  imports: [RouterLink, StageTrack, RunStatusPill, CountUp, AgoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (store.loadError(); as err) {
      <p class="banner banner-critical" role="alert">Could not reach the console server: {{ err }}</p>
    }

    @if (store.needsYou().length) {
      <section class="card attention" aria-labelledby="needs-you">
        <h2 id="needs-you">Waiting for you</h2>
        <ul class="rows">
          @for (r of store.needsYou(); track r.id) {
            <li>
              <a class="row" [routerLink]="['/runs', r.id]">
                <span class="row-main">
                  <strong>{{ r.title }}</strong>
                  <span class="muted clamp-1">{{ r.pending.length ? r.pending[0].tool + ': ' + r.pending[0].summary : lastLine(r) }}</span>
                </span>
                <fc-run-status [status]="r.status" />
                <span class="muted nowrap">{{ r.updatedAt | ago }}</span>
              </a>
            </li>
          }
        </ul>
      </section>
    }

    <section aria-labelledby="summary-h">
      <div class="page-title-row">
        <h1 id="summary-h">Portfolio</h1>
        <a class="page-title-link" routerLink="/runs">All runs{{ store.runs().length ? ' (' + store.runs().length + ')' : '' }} →</a>
      </div>
      <dl class="tiles">
        <div class="tile"><dt>In progress</dt><dd><fc-count [value]="totals().inProgress" /></dd></div>
        <div class="tile"><dt>Waiting for you</dt><dd [class.warn]="store.needsYou().length"><fc-count [value]="store.needsYou().length" /></dd></div>
        <div class="tile"><dt>Live in prod</dt><dd><fc-count [value]="totals().inProd" /></dd></div>
        <div class="tile"><dt>Open bugs</dt><dd [class.bad]="totals().bugs"><fc-count [value]="totals().bugs" /></dd></div>
        <div class="tile"><dt>Active runs</dt><dd><a class="tile-link" routerLink="/runs" title="Open the runs list"><fc-count [value]="totals().activeRuns" /> <small>→</small></a></dd></div>
      </dl>
    </section>

    @if (store.loaded() && !store.projects().length && !store.loadError()) {
      <div class="card empty">
        <h2>No projects yet</h2>
        <p class="muted">Describe an idea and the factory will interview you, plan it, and build it.</p>
        <a class="btn btn-primary" routerLink="/new">Start the first project</a>
      </div>
    }

    @if (store.projects().length > 1) {
      <div class="filters" role="group" aria-label="Filter projects">
        @for (f of filters; track f.id) {
          <button type="button" class="chip" [class.on]="filter() === f.id" [attr.aria-pressed]="filter() === f.id" (click)="filter.set(f.id)">
            {{ f.label }} <span class="count">{{ counts()[f.id] }}</span>
          </button>
        }
      </div>
    }

    <div class="grid">
      @for (p of shown(); track p.name) {
        <article class="card project-card" [style.--i]="$index">
          <header>
            <h2><a [routerLink]="['/projects', p.name]">{{ p.name }}</a></h2>
            @if (p.key) {
              <span class="tag">{{ p.key }}</span>
            }
            @if (p.origin === 'brownfield') {
              <span class="tag" title="An existing codebase the factory adopted">adopted</span>
            }
            <span class="spacer"></span>
            @let h = health(p);
            @if (h.run) {
              <a [routerLink]="['/runs', h.run.id]" [class]="'pill tone-' + h.tone"><span aria-hidden="true">{{ h.icon }}</span> {{ h.label }}</a>
            } @else {
              <span [class]="'pill tone-' + h.tone"><span aria-hidden="true">{{ h.icon }}</span> {{ h.label }}</span>
            }
          </header>
          <p class="muted clamp-2">{{ p.type || p.idea }}</p>

          <div class="stage-line">
            <strong>{{ p.currentStage }}</strong>
            <span class="muted">{{ p.progressPct }}%</span>
          </div>
          <fc-stage-track [stages]="p.stages" />

          <dl class="facts">
            <div><dt>Stories</dt><dd>{{ p.counts.stories || '-' }}</dd></div>
            <div>
              <dt>Bugs</dt>
              <dd [class.bad]="p.openBugs.length">{{ p.openBugs.length }}</dd>
            </div>
            <div><dt>Waves</dt><dd>{{ p.waves.length }}</dd></div>
            <div>
              <dt>Reached</dt>
              <dd class="envs">
                @for (e of envs; track e) {
                  <span class="env" [class.env-on]="p.environments.includes(e)" [title]="e + (p.environments.includes(e) ? ': deployed' : ': not yet')">{{ e }}</span>
                }
              </dd>
            </div>
          </dl>
          <p class="next"><span class="next-label">Next</span> {{ health(p).next }}</p>
          <footer class="muted card-foot">
            <span>Updated {{ p.updatedAt | ago }}</span>
            <span class="spacer"></span>
            <a [routerLink]="['/projects', p.name, 'board']">Board</a>
            <a [routerLink]="['/projects', p.name, 'graph']">Graph</a>
          </footer>
        </article>
      }
    </div>

    @if (portfolio(); as pf) {
      <section class="card" aria-labelledby="delivered-h">
        <div class="stage-line">
          <h2 id="delivered-h">Delivered</h2>
          <span class="muted small">{{ pf.deliveries.length }} {{ pf.deliveries.length === 1 ? 'delivery' : 'deliveries' }}</span>
        </div>
        @if (pf.deliveries.length) {
          <ol class="log" aria-label="Deliveries, newest first">
            @for (d of pf.deliveries; track d.link + d.title) {
              <li class="log-row">
                <time class="log-ts" [attr.datetime]="d.at" [title]="d.at | ago">{{ stamp(d.at) }}</time>
                <span [class]="'log-kind log-kind-' + d.kind">{{ kindLabel[d.kind] }}</span>
                <span class="log-proj">{{ d.project }}</span>
                <span class="log-main">
                  <a [routerLink]="d.link">{{ d.title }}</a>
                  @if (d.detail) {<span class="log-detail">{{ d.detail }}</span>}
                </span>
              </li>
            }
          </ol>
        } @else {
          <p class="muted">Nothing delivered yet. Finished builds, delivered change requests and validated task sets show up here.</p>
        }
      </section>

      @if (pf.taskSets.length) {
        <section aria-labelledby="tasksets-h">
          <h2 id="tasksets-h" class="section-h">Task sets</h2>
          <div class="grid">
            @for (t of pf.taskSets; track t.name) {
              <article class="card project-card taskset-card">
                <header>
                  <h2><a class="card-stretch" [routerLink]="['/tasks', t.name]">{{ t.name }}</a></h2>
                  <span class="spacer"></span>
                  <span [class]="'pill tone-' + (t.valid === t.tasks && t.tasks ? 'good' : 'warning')">{{ t.valid }}/{{ t.tasks }} validated</span>
                </header>
                <p class="muted clamp-2">Coding tasks generated from {{ t.repo }}: {{ typeSummary(t.types) }}.</p>
                <div class="meter" [attr.aria-label]="t.valid + ' of ' + t.tasks + ' validated'">
                  <span class="meter-label">validated</span>
                  <span class="meter-track"><span class="meter-fill" [style.width.%]="t.tasks ? (t.valid / t.tasks) * 100 : 0"></span></span>
                  <span class="meter-val">{{ t.valid }}/{{ t.tasks }}</span>
                </div>
                @for (s of t.solvers; track s.model) {
                  <div class="meter" [attr.aria-label]="s.model + ' solved ' + s.resolved + ' of ' + s.attempted">
                    <span class="meter-label">{{ s.model }}</span>
                    <span class="meter-track"><span class="meter-fill meter-fill-info" [style.width.%]="s.attempted ? (s.resolved / s.attempted) * 100 : 0"></span></span>
                    <span class="meter-val">{{ s.resolved }}/{{ s.attempted }} · \${{ s.costUsd.toFixed(2) }}</span>
                  </div>
                }
                @if (!t.solvers.length) {<p class="muted small">Not solved by any model yet.</p>}
                <footer class="muted card-foot">
                  <span>Updated {{ t.updatedAt | ago }}</span>
                  <span class="spacer"></span>
                  @if (t.hasReport) {<a [routerLink]="['/tasks', t.name]">Report</a>}
                </footer>
              </article>
            }
          </div>
        </section>
      }
    }
  `,
})
export class Dashboard {
  protected readonly store = inject(Store);
  protected readonly envs = ENVS;
  protected readonly portfolio = signal<Portfolio | null>(null);
  protected readonly kindLabel = { build: 'Build', change: 'Change', tasks: 'Tasks' } as const;

  constructor() {
    // Re-read whenever a state file changes, like the project cards above.
    effect(() => {
      this.store.projectsVersion();
      untracked(() => this.store.portfolio().then((p) => this.portfolio.set(p), () => {}));
    });
  }

  /** A log timestamp: 2026-12-05 10:17, in local time. */
  protected stamp(iso: string): string {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '----------';
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  protected typeSummary(types: Record<string, number>): string {
    return Object.entries(types).map(([t, n]) => `${n} ${t}`).join(', ') || 'none';
  }

  protected readonly totals = computed(() => {
    const ps = this.store.projects();
    return {
      inProgress: ps.filter((p) => !p.finished).length,
      inProd: ps.filter((p) => p.environments.includes('prod')).length,
      bugs: ps.reduce((n, p) => n + p.openBugs.length, 0),
      activeRuns: this.store.runs().filter((r) => r.status === 'running' || r.status === 'working' || r.status === 'needs_input').length,
    };
  });

  protected readonly filters = [
    { id: 'all', label: 'All' },
    { id: 'attention', label: 'Needs attention' },
    { id: 'progress', label: 'In progress' },
    { id: 'delivered', label: 'Delivered' },
  ] as const;
  protected readonly filter = signal<'all' | 'attention' | 'progress' | 'delivered'>('all');
  private matches(p: ProjectSummary, f: string): boolean {
    if (f === 'delivered') return p.finished;
    if (f === 'progress') return !p.finished;
    if (f === 'attention') return ['warning', 'critical'].includes(this.health(p).tone);
    return true;
  }
  protected readonly counts = computed(() => {
    const ps = this.store.projects();
    const n = (f: string) => ps.filter((p) => this.matches(p, f)).length;
    return { all: ps.length, attention: n('attention'), progress: n('progress'), delivered: n('delivered') };
  });
  protected readonly shown = computed(() => this.store.projects().filter((p) => this.matches(p, this.filter())));

  protected health = (p: ProjectSummary) => projectHealth(p, this.store.runs());

  protected lastLine(r: RunSummary): string {
    const lines = r.lastMessage.trim().split('\n').filter((l) => l.trim());
    return (lines.at(-1) ?? 'The factory has finished its turn').replace(/[*_#>`]/g, '');
  }
}
