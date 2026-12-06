import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Board, ChangeList, ChangeMoveId, EnvAccessState, GraphResponse, ProjectDetail, projectHealth, splitStatus, Store } from '../api';
import { DocViewer, PROTOTYPE } from '../docs';
import { StoryReview } from '../stories';
import { AgoPipe, CountUp, PipelineDiagram, PromotionDiagram, RunStatusPill, STAGE_INFO } from '../ui';

const ENVS = ['dev', 'qa', 'uat', 'prod'];

@Component({
  selector: 'fc-project',
  imports: [RouterLink, PipelineDiagram, PromotionDiagram, RunStatusPill, CountUp, AgoPipe, DocViewer, StoryReview],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <a class="back" routerLink="/">← Projects</a>
    @if (error(); as e) {
      <p class="banner banner-critical" role="alert">{{ e }}</p>
    }
    @if (p(); as p) {
      <header class="page-head">
        <div>
          <h1>
            {{ p.name }}
            @if (p.key) {
              <span class="tag">{{ p.key }}</span>
            }
          </h1>
          <p class="muted">{{ p.type }}</p>
        </div>
        <span class="spacer"></span>
        <a class="btn" [routerLink]="['/projects', p.name, 'board']">Kanban board</a>
        <a class="btn" [routerLink]="['/projects', p.name, 'graph']">Knowledge graph</a>
        @if (!p.finished && p.origin !== 'brownfield') {
          <a class="btn" routerLink="/new" [queryParams]="{ mode: 'resume', project: p.name }">Resume build</a>
        }
        <a class="btn" routerLink="/new" [queryParams]="{ mode: 'change', project: p.name }">Change request</a>
      </header>

      @if (openBugs().length) {
        <button type="button" class="bug-banner" (click)="column.set('bugs'); jump('stories-h')">
          <span class="bug-banner-icon" aria-hidden="true">!</span>
          <span class="bug-banner-text">
            <strong>{{ openBugs().length }} open {{ openBugs().length === 1 ? 'bug' : 'bugs' }}.</strong>
            Bugs are fixed before any new work starts.
            <span class="bug-banner-keys">{{ bugKeys() }}</span>
          </span>
          <span class="bug-banner-go">Show bugs →</span>
        </button>
      }

      <section class="card">
        <div class="stage-line">
          <h2>{{ p.finished ? 'Build complete' : 'Now: ' + p.currentStage }}</h2>
          <span class="muted">{{ p.progressPct }}% of pipeline · updated {{ p.updatedAt | ago }}</span>
        </div>
        <fc-pipeline [stages]="p.stages" [selected]="stageId()" (select)="toggleStage($event)" />
        @if (stage(); as s) {
          <div class="stage-detail">
            <div class="stage-detail-head">
              <strong>{{ s.label }}</strong>
              <span [class]="'pill tone-' + (s.state === 'done' ? 'good' : s.state === 'current' ? 'info' : 'muted')">{{ s.state === 'done' ? '✓ Complete' : s.state === 'current' ? '▶ In progress' : '○ Not started' }}</span>
              <span class="spacer"></span>
              <button type="button" class="btn btn-small" (click)="stageId.set(null)">Close</button>
            </div>
            <p>{{ s.info.what }}</p>
            <p class="muted small">Done by: {{ s.info.who }}</p>
            <div class="actions">
              @if (s.id === 'design' && p.hasPrototype) {
                <button type="button" class="btn btn-small btn-primary" (click)="showDoc(prototype); jump('docs-h')">View the visual prototype</button>
              }
              @if (s.doc) {
                <button type="button" class="btn btn-small" (click)="showDoc(s.doc); jump('docs-h')">Read the document</button>
              }
              @if (s.url) {
                <a class="btn btn-small" [href]="s.url" target="_blank" rel="noopener">Open in its home ↗</a>
              }
            </div>
          </div>
        } @else {
          <p class="hint">Select a stage to see what it does, who does it and its output.</p>
        }
        @let st = status();
        <div class="brief">
          <div [class]="'brief-item brief-' + health().tone">
            <span class="brief-label"><span aria-hidden="true">{{ health().icon }}</span> {{ health().label }}</span>
            <p>{{ health().next }}</p>
          </div>
          @if (st.now) {
            <div class="brief-item"><span class="brief-label">Happening now</span><p>{{ st.now }}</p></div>
          }
          @if (st.next) {
            <div class="brief-item"><span class="brief-label">Planned next</span><p>{{ st.next }}</p></div>
          }
        </div>
        @if (st.history) {
          <details class="log">
            <summary>Status log from the orchestrator</summary>
            <p>{{ st.history }}</p>
          </details>
        }
        <ul class="chips" aria-label="Approval checkpoints">
          @for (a of p.approvals; track a.id) {
            <li class="pill" [class.tone-good]="a.approved" [class.tone-muted]="!a.approved">
              <span aria-hidden="true">{{ a.approved ? '✓' : '○' }}</span> {{ a.label }} {{ a.approved ? 'approved' : 'not approved' }}
            </li>
          }
        </ul>
      </section>

      <dl class="tiles">
        <button type="button" class="tile tile-btn" (click)="jump('board-h')"><dt>Stories</dt><dd>@if (p.counts.stories) {<fc-count [value]="p.counts.stories" />} @else {-}</dd></button>

        <button type="button" class="tile tile-btn" (click)="column.set('bugs'); jump('stories-h')"><dt>Open bugs</dt><dd [class.bad]="openBugs().length"><fc-count [value]="openBugs().length" /></dd></button>
        <button type="button" class="tile tile-btn" (click)="jump(p.waves.length ? 'waves-h' : 'env-h')"><dt>Waves</dt><dd><fc-count [value]="p.waves.length" /></dd></button>
        <div class="tile">
          <dt>Developer pool</dt>
          <dd>{{ p.poolSize ?? '-' }}@if (p.poolSizePending !== null && p.poolSizePending !== p.poolSize) {<small class="muted"> → {{ p.poolSizePending }} next wave</small>}</dd>
        </div>
        @if (quality(); as q) {
          <div class="tile"><dt>Unit tests</dt><dd>@if (q.unit !== null) {<fc-count [value]="q.unit" />} @else {-}@if (q.coverage !== null) {<small class="muted"> {{ q.coverage }}% coverage</small>}</dd></div>
          <div class="tile"><dt>End-to-end tests</dt><dd>@if (q.e2e !== null) {<fc-count [value]="q.e2e" />} @else {-}</dd></div>
        }
        <div class="tile">
          <dt>Retro flags</dt>
          <dd>{{ p.retro?.flags ?? '-' }}@if (p.retro) {<small class="muted"> cycle {{ p.retro.cycle }}</small>}</dd>
        </div>
      </dl>

      <section class="card" aria-labelledby="env-h">
          <h2 id="env-h">Promotion path</h2>
          <fc-promotion [reached]="p.environments" [access]="envAccess()?.environments ?? null" [opening]="envBusy()" (openDirect)="openEnv($event)" />
          @if (envAccess(); as a) {
            <div class="env-links">
              @if (a.gateway.up) {
                <span class="muted small">Fixed links on: <code>http://&lt;env&gt;.{{ p.name }}.localhost:{{ a.gateway.port }}</code>, safe to bookmark.</span>
                @if (needsFixed()) {
                  <button type="button" class="btn btn-small" (click)="setUpFixed()" [disabled]="!!envBusy()">{{ envBusy() === 'fixed' ? 'Adding…' : 'Add fixed links for ' + p.name }}</button>
                }
              } @else {
                <span class="muted small">Fixed links are off, so Open starts a direct tunnel to that environment.</span>
                <button type="button" class="btn btn-small" (click)="setUpFixed()" [disabled]="!!envBusy()">{{ envBusy() === 'fixed' ? 'Setting up… (the first time takes a few minutes)' : 'Set up fixed links' }}</button>
              }
              @if (directOpen().length) {
                <span class="muted small">Direct tunnels:
                  @for (d of directOpen(); track d.env) {
                    <a [href]="d.direct!.url" target="_blank" rel="noopener"><code>{{ d.env }}</code></a>
                  }
                </span>
                <button type="button" class="btn btn-small" (click)="closeDirect()" [disabled]="!!envBusy()">{{ envBusy() === 'close' ? 'Closing…' : 'Close direct tunnels' }}</button>
              }
            </div>
          }
          @if (envError(); as e) {
            <p class="env-error small" role="alert">{{ e }}</p>
          }
          <p class="muted small">One build is promoted through each gate, never rebuilt. From the promotion record in the project's state file, not a live cluster check.</p>
        </section>

      <div class="two-col">
        

        <section class="card" aria-labelledby="board-h">
          <div class="stage-line">
            <h2 id="board-h">Jira board</h2>
            <button class="btn btn-small" type="button" (click)="loadBoard(true)" [disabled]="boardBusy()">{{ boardBusy() ? 'Loading…' : 'Refresh' }}</button>
          </div>
          @if (board(); as b) {
            <table class="bars">
              <caption class="muted small">Stories per column · {{ b.totals.storiesDone }} of {{ b.totals.stories }} done · read {{ b.fetchedAt | ago }}</caption>
              <tbody>
                @for (c of b.columns; track c.status) {
                  <tr class="bar-row" [class.on]="column() === c.status" tabindex="0" role="button" [attr.aria-pressed]="column() === c.status" [title]="c.status + ': ' + c.stories + ' stories, ' + c.bugs + ' bugs, ' + c.other + ' other issues. Select to list them below.'" (click)="toggleColumn(c.status)" (keydown.enter)="toggleColumn(c.status)" (keydown.space)="toggleColumn(c.status); $event.preventDefault()">
                    <th scope="row">{{ c.status }}</th>
                    <td class="bar-cell"><span class="bar" [class.bar-done]="c.status === 'Done'" [style.width.%]="barWidth(c.stories)"></span><span class="bar-val">{{ c.stories }}</span></td>
                    <td class="muted small nowrap">{{ c.bugs ? c.bugs + ' bug' + (c.bugs === 1 ? '' : 's') : '' }}</td>
                  </tr>
                }
              </tbody>
            </table>
          } @else if (boardError()) {
            <p class="muted">{{ boardError() }}</p>
          } @else {
            <p class="muted">Reading the board…</p>
          }
        </section>

        <section class="card" aria-labelledby="links-h">
          <h2 id="links-h">Links</h2>
          @if (p.links.length) {
            <ul class="link-grid">
              @for (l of p.links; track l.id) {
                <li><a [href]="l.url" target="_blank" rel="noopener">{{ l.label }} ↗</a></li>
              }
            </ul>
          } @else {
            <p class="muted">Nothing published yet.</p>
          }
        </section>

        <section class="card" aria-labelledby="graph-h">
          <div class="stage-line">
            <h2 id="graph-h">Knowledge graph</h2>
            <a class="btn btn-small" [routerLink]="['/projects', p.name, 'graph']">{{ graph()?.built ? 'Explore' : 'Build and explore' }}</a>
          </div>
          @if (graph(); as g) {
            @if (g.built && g.graph; as kg) {
              <p class="muted small">
                {{ kg.insights.stats['sourceFiles'] ?? 0 }} source files · {{ kg.insights.stats['testFiles'] ?? 0 }} test files ·
                {{ kg.insights.stats['importEdges'] ?? 0 }} import links ·
                {{ kg.insights.stats['testedSourceFiles'] ?? 0 }}/{{ kg.insights.stats['sourceFiles'] ?? 0 }} with a direct test
                @if (kg.insights.stats['requirements']) { · {{ kg.insights.stats['requirements'] }} requirements traced }
                · built {{ g.builtAt | ago }}
              </p>
            } @else {
              <p class="muted">Not built yet. The graph maps files, imports, tests, routes and requirements from the code alone, in seconds.</p>
            }
          }
        </section>

        <section class="card" aria-labelledby="kanban-h">
          <div class="stage-line">
            <h2 id="kanban-h">Kanban board</h2>
            <a class="btn btn-small" [routerLink]="['/projects', p.name, 'board']">Open board</a>
          </div>
          <p class="muted small">Every {{ p.key ? 'story, bug and task' : 'change request' }} in the factory workflow's columns, from To Do to Done.</p>
        </section>
      </div>

      @if (p.key) {
        <section class="card" aria-labelledby="stories-h">
          <div class="stage-line">
            <h2 id="stories-h">Work items</h2>
            <span class="muted small">Review stories, see what needs attention, and make the moves only you can make</span>
          </div>
          <fc-story-review [project]="p.name" [jiraBase]="jiraBase()" [(filter)]="column" (changed)="loadBoard(true)" />
        </section>
      }

      @if (changeList(); as cl) {
        @if (cl.brownfield) {
          <section class="card" aria-labelledby="changes-h">
            <div class="stage-line">
              <h2 id="changes-h">Change requests</h2>
              <span class="muted small">Your moves for this adopted project. Each one records your decision, and the factory carries on from it.</span>
            </div>
            @if (cl.baselineMove) {
              <div class="change-row">
                <span class="row-main"><strong>Checkpoint B</strong> · read the reconstructed requirements, analysis and spec first</span>
                <button type="button" class="btn btn-small btn-primary" (click)="changeMove(cl.baselineMove)" [disabled]="!!changeBusy()">{{ changeBusy() === 'baseline' ? 'Recording…' : 'Approve the baseline' }}</button>
              </div>
            }
            @if (cl.changes.length) {
              <ul class="rows">
                @for (c of cl.changes; track c.id) {
                  <li class="change-row">
                    <span class="row-main">
                      <strong>{{ c.id }}</strong> {{ c.request }}
                      <span class="pill tone-muted">{{ changeStatus(c.status) }}</span>
                      @if (c.reworkRounds) {<span class="muted small"> · {{ c.reworkRounds }} extra rework {{ c.reworkRounds === 1 ? 'round' : 'rounds' }}</span>}
                      @if (c.parkedReason) {<br /><span class="muted small">Parked: {{ c.parkedReason }}</span>}
                    </span>
                    @for (d of c.docs; track d) {
                      <button type="button" class="btn btn-small" (click)="showDoc(d); jump('docs-h')">{{ docLabel(d) }}</button>
                    }
                    @if (c.move; as m) {
                      <button type="button" class="btn btn-small btn-primary" (click)="changeMove(m, c.id)" [disabled]="!!changeBusy()">{{ changeBusy() === c.id ? 'Recording…' : moveLabel(m) }}</button>
                    }
                  </li>
                }
              </ul>
            } @else if (!cl.baselineMove) {
              <p class="muted">No change requests yet. Start one with Change request above.</p>
            }
            @if (changeNote(); as n) {
              <p class="small" role="status">{{ n }}</p>
            }
          </section>
        }
      }

      @if (p.waves.length) {
        <section class="card flush" aria-labelledby="waves-h">
          <h2 id="waves-h" class="pad">Waves</h2>
          <div class="scroll-x">
            <table class="table">
              <thead><tr><th>Wave</th><th>Slices</th><th>Gate</th><th>Review</th><th>QA</th><th>Promoted to</th><th>Parked</th></tr></thead>
              <tbody>
                @for (w of p.waves; track $index) {
                  <tr>
                    <td>{{ w['n'] ?? $index }}</td>
                    <td>{{ w['slices'] }}</td>
                    <td>{{ w['gate'] ?? '-' }}</td>
                    <td>{{ w['review'] ?? '-' }}</td>
                    <td>{{ w['qa'] ?? '-' }}</td>
                    <td>{{ list(w['promoted']) }}</td>
                    <td>{{ list(w['parked']) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </section>
      }


      <section class="card" aria-labelledby="runs-h">
          <h2 id="runs-h">Runs from this console</h2>
          @if (runs().length) {
            <ul class="rows">
              @for (r of runs(); track r.id) {
                <li>
                  <a class="row" [routerLink]="['/runs', r.id]">
                    <span class="row-main"><strong>{{ r.mode === 'change' ? 'Change request' : r.mode === 'resume' ? 'Resume' : r.mode === 'adopt' ? 'Adoption' : r.mode === 'tasks' ? 'Task generation' : 'Initial build' }}</strong></span>
                    <fc-run-status [status]="r.status" />
                    <span class="muted nowrap">{{ r.updatedAt | ago }}</span>
                  </a>
                </li>
              }
            </ul>
          } @else {
            <p class="muted">None. This project was driven from Claude Code directly.</p>
          }
        </section>

      <section class="card" aria-labelledby="docs-h">
        <h2 id="docs-h">Design and documents</h2>
        @if (p.docs.length || p.hasPrototype) {
          <fc-doc-viewer [project]="p.name" [docs]="p.docs" [prototype]="p.hasPrototype" [(open)]="openDoc" />
        } @else {
          <p class="muted">No documents written yet.</p>
        }
      </section>

      @if (p.commits.length) {
        <section class="card" aria-labelledby="commits-h">
          <h2 id="commits-h">Recent commits</h2>
          <ul class="plain commits">
            @for (c of p.commits; track c.sha) {
              <li><code>{{ c.sha }}</code> <span>{{ c.subject }}</span> <span class="muted nowrap">{{ c.date | ago }}</span></li>
            }
          </ul>
        </section>
      }

      @if (p.notes.length) {
        <section class="card" aria-labelledby="notes-h">
          <h2 id="notes-h">Orchestrator notes</h2>
          <ul class="plain">
            @for (n of p.notes; track $index) {
              <li>{{ n }}</li>
            }
          </ul>
        </section>
      }
    } @else if (!error()) {
      <p class="muted">Loading…</p>
    }
  `,
})
export class Project {
  readonly name = input.required<string>();
  protected readonly store = inject(Store);
  protected readonly envs = ENVS;

  protected readonly p = signal<ProjectDetail | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly board = signal<Board | null>(null);
  protected readonly boardError = signal<string | null>(null);
  protected readonly boardBusy = signal(false);
  protected readonly graph = signal<GraphResponse | null>(null);
  protected readonly openDoc = signal<string | null>(null);
  protected readonly prototype = PROTOTYPE;

  protected readonly runs = computed(() => this.store.runs().filter((r) => r.project === this.name()));
  private readonly maxStories = computed(() => Math.max(1, ...(this.board()?.columns.map((c) => c.stories) ?? [1])));

  constructor() {
    // Reload whenever the route changes or the orchestrator rewrites a state file.
    effect(() => {
      const name = this.name();
      this.store.projectsVersion();
      untracked(() => void this.load(name));
    });
    effect(() => {
      this.name();
      untracked(() => {
        this.board.set(null);
        this.openDoc.set(null);
        this.column.set('');
        this.stageId.set(null);
        this.envAccess.set(null);
        this.envError.set(null);
        this.graph.set(null);
        void this.loadBoard(false);
        void this.loadEnvs();
        this.store.graph(this.name()).then((g) => this.graph.set(g), () => {});
      });
    });
  }

  // ---- environment links (docs/decisions/0005-environment-links-in-the-console.md) ----
  protected readonly envAccess = signal<EnvAccessState | null>(null);
  /** what is in progress: 'fixed', 'close', or the environment whose tunnel is starting */
  protected readonly envBusy = signal<string | null>(null);
  protected readonly envError = signal<string | null>(null);
  protected readonly directOpen = computed(() => this.envAccess()?.environments.filter((e) => e.direct?.live) ?? []);
  protected readonly needsFixed = computed(() => !!this.envAccess()?.environments.some((e) => e.reached && !e.fixed.live));

  private async loadEnvs() {
    try {
      this.envAccess.set(await this.store.environments(this.name()));
    } catch (e) {
      this.envError.set((e as Error).message);
    }
  }
  protected async openEnv(env: string) {
    // Open the tab now, while the click still counts as the user's; point it at the app once the tunnel is up.
    const tab = window.open('', '_blank');
    this.envBusy.set(env);
    this.envError.set(null);
    try {
      const { url } = await this.store.openEnv(this.name(), env);
      if (tab) tab.location.href = url;
      else window.open(url, '_blank');
    } catch (e) {
      tab?.close();
      this.envError.set(`${env.toUpperCase()}: ${(e as Error).message}`);
    } finally {
      this.envBusy.set(null);
      void this.loadEnvs();
    }
  }
  protected async setUpFixed() {
    await this.envAction('fixed', () => this.store.setUpFixedLinks(this.name()));
  }
  protected async closeDirect() {
    await this.envAction('close', () => this.store.closeEnvs(this.name()));
  }
  private async envAction(what: string, call: () => Promise<EnvAccessState>) {
    this.envBusy.set(what);
    this.envError.set(null);
    try {
      this.envAccess.set(await call());
    } catch (e) {
      this.envError.set((e as Error).message);
    } finally {
      this.envBusy.set(null);
    }
  }

  // ---- change requests of an adopted project run without Jira (brownfield/change.mjs) ----
  protected readonly changeList = signal<ChangeList | null>(null);
  protected readonly changeBusy = signal<string | null>(null);
  protected readonly changeNote = signal<string | null>(null);
  private static readonly MOVE_LABELS: Record<ChangeMoveId, string> = {
    'approve-baseline': 'Approve the baseline',
    authorize: 'Authorize for build',
    rework: 'Allow one more rework round',
    deliver: 'Resume delivery',
  };
  protected moveLabel = (m: ChangeMoveId) => Project.MOVE_LABELS[m];
  protected docLabel = (path: string) => {
    const f = path.split('/').pop() ?? path;
    return f === 'stories.md' ? 'Stories' : f === 'spec-delta.md' ? 'Delta spec' : f.replace(/^review-(\d+)\.md$/, 'Review $1');
  };
  protected changeStatus = (s: string) =>
    ({ 'human-review': 'Human Review', 'in-development': 'In Development', parked: 'Parked', done: 'Done' })[s] ?? s;
  protected async changeMove(move: ChangeMoveId, id?: string) {
    this.changeBusy.set(id ?? 'baseline');
    this.changeNote.set(null);
    try {
      this.changeNote.set((await this.store.moveChange(this.name(), move, id)).message);
    } catch (e) {
      this.changeNote.set((e as Error).message);
    } finally {
      this.changeBusy.set(null);
      void this.loadChanges(this.name());
    }
  }
  private async loadChanges(name: string) {
    try {
      this.changeList.set(await this.store.changes(name));
    } catch {
      this.changeList.set(null);
    }
  }

  private async load(name: string) {
    void this.loadChanges(name);
    try {
      this.p.set(await this.store.project(name));
      this.error.set(null);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  protected async loadBoard(refresh: boolean) {
    this.boardBusy.set(true);
    try {
      this.board.set(await this.store.board(this.name(), refresh));
      this.boardError.set(null);
    } catch (e) {
      this.boardError.set((e as Error).message);
    } finally {
      this.boardBusy.set(false);
    }
  }

  protected showDoc(path: string) {
    this.openDoc.set(path);
  }

  protected readonly stageId = signal<string | null>(null);
  protected readonly stage = computed(() => {
    const p = this.p(), id = this.stageId();
    const s = p?.stages.find((x) => x.id === id);
    if (!p || !s) return null;
    const info = STAGE_INFO[s.id];
    return {
      ...s,
      info,
      doc: info.doc && p.docs.some((d) => d.path === info.doc) ? info.doc : null,
      url: p.links.find((l) => l.id === info.link)?.url ?? null,
    };
  });
  /** the status shown in the work-items panel; a board row click sets it */
  protected readonly column = signal('');
  /**
   * Open bugs, live from the Jira board: any Bug not in Done. Until the board has loaded (or if
   * Jira is unreachable) this falls back to the open_bugs the orchestrator recorded in state.json.
   */
  protected readonly openBugs = computed(() => {
    const b = this.board();
    if (b) return b.issues.filter((i) => i.type === 'Bug' && i.status.toLowerCase() !== 'done').map((i) => ({ key: i.key, summary: i.summary }));
    return this.p()?.openBugs ?? [];
  });
  protected readonly bugKeys = computed(() => {
    const keys = this.openBugs().map((b) => b.key);
    return keys.length > 6 ? `${keys.slice(0, 6).join(', ')} and ${keys.length - 6} more` : keys.join(', ');
  });
  protected toggleStage = (id: string) => this.stageId.update((cur) => (cur === id ? null : id));
  protected toggleColumn(status: string) {
    this.column.set(status);
    this.jump('stories-h');
  }
  protected jump(id: string) {
    setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  protected readonly health = computed(() => projectHealth(this.p()!, this.store.runs()));
  protected readonly status = computed(() => splitStatus(this.p()?.phaseNote ?? ''));
  /** test numbers from the most recent wave that recorded any */
  protected readonly quality = computed(() => {
    const w = [...(this.p()?.waves ?? [])].reverse().find((x) => x['unit_tests'] != null || x['e2e_tests'] != null);
    if (!w) return null;
    const num = (v: unknown) => (typeof v === 'number' ? v : null);
    return { unit: num(w['unit_tests']), e2e: num(w['e2e_tests']), coverage: num(w['coverage_lines_pct']) };
  });

  protected barWidth = (n: number) => (n / this.maxStories()) * 100;
  protected list = (v: unknown) => (Array.isArray(v) && v.length ? v.join(', ') : '-');

  protected readonly jiraBase = computed(() => {
    const board = this.p()?.links.find((l) => l.id === 'jira_board_url')?.url;
    return board ? new URL(board).origin : null;
  });

  protected issueUrl(key: string): string | null {
    const board = this.p()?.links.find((l) => l.id === 'jira_board_url')?.url;
    return board ? `${new URL(board).origin}/browse/${key}` : null;
  }
}
