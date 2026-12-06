import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, input, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Pending, ProjectDetail, RunEvent, RunSummary, Store } from '../api';
import { DocViewer, Markdown, PROTOTYPE } from '../docs';
import { NgTemplateOutlet } from '@angular/common';
import { AgoPipe, RunStatusPill } from '../ui';
import { answerText, initialPick, parseQuestionnaire, QAnswer, QItem } from '../questionnaire';

interface Checkpoint { title: string; docs: string[]; link: string; gate?: boolean; prototype?: boolean }
const CHECKPOINTS: Record<string, Checkpoint> = {
  '1': { title: 'Checkpoint 1 of 5 · Requirements', docs: ['.factory/requirements.md', '.factory/interview.md'], link: 'requirements' },
  '2': { title: 'Checkpoint 2 of 5 · Tech direction', docs: ['.factory/analysis.md', '.factory/requirements.md'], link: 'tech_direction' },
  '3': { title: 'Checkpoint 3 of 5 · Product plan', docs: ['.factory/product-plan.md', '.factory/risk-register.md'], link: 'product_plan' },
  '4': { title: 'Checkpoint 4 of 5 · User stories', docs: ['.factory/stories.md', '.factory/product-plan.md'], link: 'jira_board_url' },
  '5': { title: 'Checkpoint 5 of 5 · Technical specification', docs: ['.factory/spec.md', '.factory/stories.md'], link: 'spec' },
  // An adopted (brownfield) project: the codebase-analyst's reconstruction, approved once.
  B: { title: 'Checkpoint B · Baseline of the adopted codebase', docs: ['.factory/analysis.md', '.factory/requirements.md', '.factory/spec.md', '.factory/knowledge-graph.md'], link: 'requirements' },
  review: {
    title: 'Human Review gate · planning package',
    docs: ['design/design-system.md', 'design/wireframes.md', 'design/user-flows.md', '.factory/spec.md', '.factory/product-plan.md', '.factory/risk-register.md', '.factory/requirements.md'],
    link: 'jira_board_url',
    gate: true,
    prototype: true,
  },
};

/** The console asks the factory to name the checkpoint it stops at (see api/src/runs.ts consoleNote). */
function detectCheckpoint(message: string): Checkpoint | null {
  // Checkpoint B first: its message also mentions the Human Review gate that comes later.
  if (/checkpoints*B/i.test(message)) return CHECKPOINTS['B'];
  if (/human review gate/i.test(message)) return CHECKPOINTS['review'];
  const n = message.match(/(?:checkpoint|approval)\s*#?\s*([1-5])\b/i)?.[1];
  return n ? CHECKPOINTS[n] : null;
}

@Component({
  selector: 'fc-run',
  imports: [RouterLink, FormsModule, NgTemplateOutlet, RunStatusPill, AgoPipe, Markdown, DocViewer],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="page-links" aria-label="Go to">
      <a routerLink="/">← Portfolio</a>
      <a routerLink="/runs">All runs</a>
      @if (run()?.project; as p) {
        <a [routerLink]="['/projects', p]">Project: {{ p }}</a>
      }
    </nav>
    @if (error(); as e) {
      <p class="banner banner-critical" role="alert">{{ e }}</p>
    }
    @if (run(); as r) {
      <header class="page-head">
        <div>
          <h1>{{ r.title }}</h1>
          <p class="muted">
            {{ r.mode === 'change' ? 'Change request' : r.mode === 'resume' ? 'Resume' : r.mode === 'adopt' ? 'Adopt existing repo' : r.mode === 'tasks' ? 'Generate tasks' : 'New project' }}
            · started {{ r.createdAt | ago }} · {{ r.agentsSpawned }} agents spawned
            @if (r.costUsd) {
              · {{ '$' + r.costUsd.toFixed(2) }}
            }
            @if (r.project) {
              · <a [routerLink]="['/projects', r.project]">project page</a>
            }
          </p>
        </div>
        <span class="spacer"></span>
        <fc-run-status [status]="r.status" />
        @if (isLive()) {
          <button class="btn btn-danger" type="button" (click)="stop()">Stop run</button>
        }
      </header>

      <label class="toggle">
        <input type="checkbox" [ngModel]="showActivity()" (ngModelChange)="showActivity.set($event)" />
        Show tool and subagent activity ({{ activityCount() }})
      </label>

      <ol class="transcript" #log aria-live="polite">
        @for (e of visible(); track e.seq) {
          <li [class]="'msg msg-' + e.kind" [class.msg-sub]="e.sub">
            <span class="msg-who">{{ who(e) }}</span>
            @if (e.kind === 'factory') {
              <fc-markdown [src]="e.text" />
            } @else {
              <div class="msg-text">{{ e.text }}</div>
            }
          </li>
        } @empty {
          <li class="muted">Starting the session…</li>
        }
        @if (r.status === 'running' || r.status === 'working') {
          <li class="live" role="status">
            <div class="live-head">
              <span class="live-dots" aria-hidden="true"><i></i><i></i><i></i></span>
              <strong>{{ r.status === 'running' ? 'The factory is working' : 'Working in the background' }}</strong>
              @if (r.background) {
                <span class="live-count"><span class="led led-good" aria-hidden="true"></span>{{ r.background }} {{ r.background === 1 ? 'agent or task' : 'agents or tasks' }} running</span>
              }
            </div>
            <div class="live-bar" aria-hidden="true"><span></span></div>
            @if (lastActivity(); as a) {
              <p class="live-now"><span class="live-label">{{ a.kind === 'agent' ? 'Agent' : a.sub ? 'Subagent' : 'Now' }}</span><span class="live-text">{{ a.text }}</span></p>
            }
            @if (r.status === 'working') {
              <p class="muted small live-note">It will continue by itself. Nothing is needed from you.</p>
            }
          </li>
        }
      </ol>

      @for (p of r.pending; track p.id) {
        <section class="card decision" [attr.aria-label]="p.kind === 'question' ? 'Question from the factory' : 'Permission request'">
          @if (p.kind === 'question') {
            <h2>The factory is asking</h2>
            @for (q of p.questions ?? []; track q.question) {
              <fieldset class="question">
                <legend>{{ q.question }}</legend>
                @for (o of q.options; track o.label) {
                  <label class="option">
                    <input
                      [type]="q.multiSelect ? 'checkbox' : 'radio'"
                      [name]="p.id + q.question"
                      [checked]="isPicked(p.id, q.question, o.label)"
                      (change)="pick(p.id, q.question, o.label, !!q.multiSelect)"
                    />
                    <span><strong>{{ o.label }}</strong> <span class="muted">{{ o.description }}</span></span>
                  </label>
                }
                <input class="other" type="text" placeholder="Or type your own answer" [ngModel]="other(p.id, q.question)" (ngModelChange)="setOther(p.id, q.question, $event)" [name]="'other' + p.id + q.question" />
              </fieldset>
            }
            <div class="actions">
              <button class="btn btn-primary" type="button" (click)="answer(p)" [disabled]="busy()">Send answer</button>
            </div>
          } @else {
            <h2>Allow {{ p.tool }}?</h2>
            <pre class="code">{{ p.summary }}</pre>
            <div class="actions">
              <button class="btn btn-primary" type="button" (click)="decide(p, 'allow')" [disabled]="busy()">Allow once</button>
              <button class="btn" type="button" (click)="decide(p, 'allow_always')" [disabled]="busy()">Always allow {{ p.tool }} in this run</button>
              <button class="btn btn-danger" type="button" (click)="decide(p, 'deny')" [disabled]="busy()">Deny</button>
            </div>
          }
        </section>
      }

      @if (checkpoint(); as c) {
        <section class="card review" aria-labelledby="review-h">
          <header class="review-head">
            <h2 id="review-h">{{ c.title }}</h2>
            <span class="pill tone-warning"><span aria-hidden="true">●</span> Waiting for your decision</span>
            <span class="spacer"></span>
            @if (reviewLink(); as url) {
              <a class="btn btn-small" [href]="url" target="_blank" rel="noopener">{{ c.gate ? 'Open the Jira board ↗' : 'Open in Confluence ↗' }}</a>
            }
          </header>
          <div class="review-grid">
            <div class="review-doc">
              @if (detail(); as d) {
                @if (reviewDocs().length || (c.prototype && d.hasPrototype)) {
                  <fc-doc-viewer [project]="d.name" [docs]="reviewDocs()" [prototype]="!!c.prototype && d.hasPrototype" [(open)]="reviewOpen" />
                } @else {
                  <p class="muted">This document is not saved in the project folder yet. Read it in the factory's message, or open it in Confluence.</p>
                }
              } @else {
                <p class="muted">The project folder does not exist yet, so there is no document to show here. The factory's message has the details.</p>
              }
            </div>
            <aside class="review-side">
              <h3>The factory asks</h3>
              <fc-markdown class="review-ask" [src]="r.lastMessage" />
              @if (c.gate) {
                <p class="callout">Only you can authorize a build, and stories move only on the board: in <strong>Work items</strong> or by dragging them in Jira. The factory sees the moves and carries on by itself a few minutes after your last one. Nothing to send here.</p>
                @if (r.project) {
                  <a class="btn btn-primary" [routerLink]="['/projects', r.project]">Make your moves in Work items →</a>
                }
              } @else {
                <button class="btn btn-primary" type="button" (click)="quickReply('yes')" [disabled]="busy()">Approve and continue</button>
                <p class="muted small">Edited the page in Confluence? Approve here; the factory re-reads it and builds from your version.</p>
              }
              <label for="changes">{{ c.gate ? 'Or tell the factory what to change' : 'Request changes' }}</label>
              <textarea id="changes" name="changes" rows="4" [ngModel]="draft()" (ngModelChange)="draft.set($event)" placeholder="Describe what should change. Ctrl+Enter to send." (keydown.control.enter)="send()"></textarea>
              <button class="btn" type="button" (click)="send()" [disabled]="!draft().trim() || busy()">Send changes</button>
            </aside>
          </div>
          @if (c.gate) {
            <ng-container *ngTemplateOutlet="waitingMoves" />
          }
        </section>
      } @else if (canReply()) {
        @if (r.status === 'waiting' && r.waitingFor === 'move') {
          <section class="card move-wait" aria-label="Waiting for a story move">
            <p class="callout">The factory is waiting for a story move. Make it in <strong>Work items</strong> or on the Jira board; the factory sees it and carries on by itself a few minutes after your last move. No reply is needed.</p>
            @if (r.project) {
              <a class="btn btn-primary" [routerLink]="['/projects', r.project]">Make your moves in Work items →</a>
            }
            <ng-container *ngTemplateOutlet="waitingMoves" />
          </section>
        }
        @if (questionnaire().length) {
          <section class="card decision questionnaire" aria-labelledby="iq-h">
            <h2 id="iq-h">Answer the factory's questions</h2>
            <p class="muted small">Pick an option, keep the default, or write your own answer. A question you leave alone takes its default.</p>
            @for (q of questionnaire(); track q.id) {
              <fieldset class="question">
                <legend><span class="q-id">{{ q.id }}</span> {{ q.text }}</legend>
                @if (q.detail) {
                  <p class="muted small q-detail">{{ q.detail }}</p>
                }
                @for (o of q.options; track o.key) {
                  <label class="option">
                    <input type="radio" [name]="'iq-' + q.id" [checked]="qPick(q) === o.key" (change)="setQ(q.id, { pick: o.key })" />
                    <span><strong>({{ o.key }})</strong> {{ o.label }}</span>
                  </label>
                }
                @if (q.default) {
                  <label class="option">
                    <input type="radio" [name]="'iq-' + q.id" [checked]="qPick(q) === 'default'" (change)="setQ(q.id, { pick: 'default' })" />
                    <span><strong>Use the default</strong> <span class="muted">{{ q.default }}</span></span>
                  </label>
                }
                <textarea
                  class="other"
                  rows="2"
                  [attr.aria-label]="'Your answer to ' + q.id"
                  [placeholder]="q.options.length || q.default ? 'Or write your own answer, or add a note' : 'Your answer'"
                  [value]="qNote(q.id)"
                  (input)="setQ(q.id, { note: $any($event.target).value })"
                ></textarea>
              </fieldset>
            }
            <div class="actions">
              <button class="btn btn-primary" type="button" (click)="sendAnswers()" [disabled]="busy()">Send answers</button>
              <button class="btn" type="button" (click)="quickReply('defaults')" [disabled]="busy()">Accept all defaults</button>
            </div>
          </section>
        }
        <form class="card reply" (ngSubmit)="send()">
          <label for="reply">{{ replyLabel() }}</label>
          <textarea id="reply" name="reply" rows="3" [ngModel]="draft()" (ngModelChange)="draft.set($event)" (keydown.control.enter)="send()" placeholder="Type your answer. Ctrl+Enter to send."></textarea>
          <div class="actions">
            <button class="btn btn-primary" type="submit" [disabled]="!draft().trim() || busy()">Send</button>
            @if (r.status === 'waiting') {
              @for (q of quick; track q) {
                <button class="btn" type="button" (click)="draft.set(q); send()" [disabled]="busy()">{{ q }}</button>
              }
            }
          </div>
        </form>
      }
    } @else if (!error()) {
      <p class="muted">Loading…</p>
    }

    <!-- What is waiting for a move, read-only: moves are made in Work items or on the Jira board (decision 0009). -->
    <ng-template #waitingMoves>
      @if (waitingItems(); as items) {
        @if (items.length) {
          <h3 class="review-sub">Waiting for your move ({{ items.length }})</h3>
          <ul class="waiting-list">
            @for (s of items.slice(0, 12); track s.key) {
              <li><code>{{ s.key }}</code> {{ s.summary }} <span class="muted">· {{ s.status }} → {{ s.to }}</span></li>
            }
            @if (items.length > 12) {
              <li class="muted">and {{ items.length - 12 }} more in Work items</li>
            }
          </ul>
        } @else {
          <p class="muted small">Nothing on the board is waiting for a move right now.</p>
        }
      }
    </ng-template>
  `,
})
export class RunView {
  readonly id = input.required<string>();
  private readonly store = inject(Store);
  private readonly log = viewChild<ElementRef<HTMLElement>>('log');

  private readonly events = signal<RunEvent[]>([]);
  private readonly loadedRun = signal<RunSummary | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly showActivity = signal(false);
  protected readonly draft = signal('');
  protected readonly busy = signal(false);
  private readonly picks = signal<Record<string, string[]>>({});
  private readonly others = signal<Record<string, string>>({});
  protected readonly quick = ['yes', 'continue'];

  /** The live summary from the event stream wins over the one fetched on load. */
  protected readonly run = computed(() => this.store.runs().find((r) => r.id === this.id()) ?? this.loadedRun());
  protected readonly isLive = computed(() => ['running', 'needs_input', 'waiting', 'working', 'idle'].includes(this.run()?.status ?? ''));
  protected readonly canReply = computed(() => {
    const r = this.run();
    return !!r && !r.pending.length && r.status !== 'running' && r.status !== 'needs_input' && !!r.sessionId;
  });
  protected readonly replyLabel = computed(() => {
    switch (this.run()?.status) {
      case 'waiting':
        return 'Your reply';
      case 'working':
        return 'Nothing is needed from you. A message sent now starts a new turn straight away, while the background work carries on.';
      case 'idle':
        return 'The factory paused without asking anything. Send a message to continue.';
      default:
        return 'This session is not running. Send a message to reopen it and continue.';
    }
  });
  // ---- checkpoint review ----
  protected readonly detail = signal<ProjectDetail | null>(null);

  // ---- waiting for a move (decision 0009): shown read-only, moved in Work items or Jira ----
  protected readonly waitingItems = signal<{ key: string; summary: string; status: string; to: string }[] | null>(null);
  private readonly waitsForMove = computed(() => {
    const r = this.run();
    return !!r?.project && r.status === 'waiting' && (r.waitingFor === 'move' || !!this.checkpoint()?.gate) ? r.project : null;
  });
  private readonly loadWaiting = effect(() => {
    const project = this.waitsForMove();
    untracked(() => {
      this.waitingItems.set(null);
      if (!project) return;
      this.store.stories(project).then(
        (res) => {
          const to = new Map(res.moves.map((m) => [m.id as string, m.to]));
          this.waitingItems.set(
            res.stories.filter((s) => s.move && s.move !== 'manual').map((s) => ({ key: s.key, summary: s.summary, status: s.status, to: to.get(s.move!) ?? '' })),
          );
        },
        () => this.waitingItems.set([]),
      );
    });
  });
  protected readonly reviewOpen = signal<string | null>(null);
  protected readonly checkpoint = computed(() => {
    const r = this.run();
    if (!r || r.status !== 'waiting' || r.pending.length) return null;
    return detectCheckpoint(r.lastMessage);
  });
  protected readonly reviewDocs = computed(() => {
    const c = this.checkpoint(), d = this.detail();
    if (!c || !d) return [];
    return c.docs.map((path) => d.docs.find((x) => x.path === path)).filter((x) => x !== undefined);
  });
  protected readonly reviewLink = computed(() => {
    const id = this.checkpoint()?.link;
    return this.detail()?.links.find((l) => l.id === id)?.url ?? null;
  });
  protected readonly jiraOrigin = computed(() => {
    const url = this.detail()?.links.find((l) => l.id === 'jira_board_url')?.url;
    return url ? new URL(url).origin : null;
  });
  // ---- interview questions relayed as text (questionnaire.ts) ----
  protected readonly questionnaire = computed<QItem[]>(() => {
    const r = this.run();
    if (!r || r.status !== 'waiting' || r.waitingFor === 'move' || r.pending.length) return [];
    return parseQuestionnaire(r.lastMessage);
  });
  /** Answers belong to the message they answer; a new message starts a clean form. */
  private readonly qAnswers = signal<{ msg: string; a: Record<string, Partial<QAnswer>> }>({ msg: '', a: {} });
  private qOf(id: string): Partial<QAnswer> {
    const s = this.qAnswers();
    return s.msg === this.run()?.lastMessage ? (s.a[id] ?? {}) : {};
  }
  protected qPick = (q: QItem) => { const a = this.qOf(q.id); return a.pick !== undefined ? a.pick : initialPick(q); };
  protected qNote = (id: string) => this.qOf(id).note ?? '';
  protected setQ(id: string, patch: Partial<QAnswer>) {
    const msg = this.run()?.lastMessage ?? '';
    this.qAnswers.update((s) => {
      const a = s.msg === msg ? s.a : {};
      return { msg, a: { ...a, [id]: { ...a[id], ...patch } } };
    });
  }
  protected sendAnswers() {
    const qs = this.questionnaire();
    const answers: Record<string, QAnswer> = {};
    for (const q of qs) answers[q.id] = { pick: this.qPick(q), note: this.qNote(q.id) };
    this.quickReply(answerText(qs, answers));
  }

  protected quickReply(text: string) {
    this.draft.set(text);
    this.send();
  }

  private readonly isActivity = (e: RunEvent) => e.kind === 'tool' || e.kind === 'agent' || !!e.sub;
  protected readonly activityCount = computed(() => this.events().filter(this.isActivity).length);
  protected readonly visible = computed(() => (this.showActivity() ? this.events() : this.events().filter((e) => !this.isActivity(e))));

  // ---- live activity: what the factory did last ----
  protected readonly lastActivity = computed(() => {
    const all = this.events();
    for (let i = all.length - 1; i >= 0; i--) {
      const e = all[i];
      if (this.isActivity(e) || e.kind === 'factory') {
        const line = e.text.replace(/\s+/g, ' ').trim();
        return { kind: e.kind, sub: !!e.sub, at: e.at, text: line.length > 160 ? line.slice(0, 157) + '…' : line };
      }
    }
    return null;
  });
  constructor() {
    effect(() => {
      const id = this.id();
      untracked(() => void this.load(id));
    });
    this.store.runEvents.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(({ runId, event }) => {
      if (runId !== this.id()) return;
      this.events.update((all) => (all.some((e) => e.seq === event.seq) ? all : [...all, event]));
    });
    // When the factory stops at a checkpoint, load that project's documents and open the first one.
    effect(() => {
      const c = this.checkpoint(), name = this.run()?.project;
      this.store.projectsVersion();
      if (!c || !name) return untracked(() => this.detail.set(null));
      untracked(() =>
        this.store.project(name).then(
          (d) => {
            this.detail.set(d);
            const first = c.prototype && d.hasPrototype ? PROTOTYPE : c.docs.find((p) => d.docs.some((x) => x.path === p));
            if (!this.reviewOpen() || !c.docs.includes(this.reviewOpen()!)) this.reviewOpen.set(first ?? null);
          },
          () => this.detail.set(null),
        ),
      );
    });
    // Keep the newest message in view while the reader is already at the bottom.
    effect(() => {
      this.visible();
      const el = this.log()?.nativeElement;
      if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 240) queueMicrotask(() => (el.scrollTop = el.scrollHeight));
    });
  }

  private async load(id: string) {
    this.events.set([]);
    try {
      const { events, ...summary } = await this.store.run(id);
      this.loadedRun.set({ ...summary, eventCount: events.length });
      this.events.update((live) => [...events, ...live.filter((e) => e.seq > (events.at(-1)?.seq ?? 0))]);
      this.error.set(null);
      queueMicrotask(() => {
        const el = this.log()?.nativeElement;
        if (el) el.scrollTop = el.scrollHeight;
      });
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  protected who(e: RunEvent): string {
    if (e.kind === 'you') return 'You';
    if (e.kind === 'factory') return e.sub ? 'Subagent' : 'Factory';
    if (e.kind === 'agent') return 'Spawned agent';
    if (e.kind === 'tool') return e.sub ? 'Subagent tool' : 'Tool';
    return e.kind === 'error' ? 'Error' : 'Console';
  }

  private async act(fn: () => Promise<unknown>) {
    this.busy.set(true);
    try {
      await fn();
      this.error.set(null);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected send() {
    const text = this.draft().trim();
    if (!text || this.busy()) return;
    void this.act(async () => {
      await this.store.reply(this.id(), text);
      this.draft.set('');
    });
  }

  protected stop() {
    if (confirm('Stop this run? Agents that are mid-task will be cut off. You can reopen the session later.')) void this.act(() => this.store.stop(this.id()));
  }

  protected decide(p: Pending, decision: 'allow' | 'allow_always' | 'deny') {
    void this.act(() => this.store.resolve(this.id(), p.id, { decision }));
  }

  private key = (pid: string, q: string) => `${pid}::${q}`;
  protected isPicked = (pid: string, q: string, label: string) => (this.picks()[this.key(pid, q)] ?? []).includes(label);
  protected other = (pid: string, q: string) => this.others()[this.key(pid, q)] ?? '';
  protected setOther = (pid: string, q: string, v: string) => this.others.update((o) => ({ ...o, [this.key(pid, q)]: v }));
  protected pick(pid: string, q: string, label: string, multi: boolean) {
    const k = this.key(pid, q);
    this.picks.update((all) => {
      const cur = all[k] ?? [];
      return { ...all, [k]: multi ? (cur.includes(label) ? cur.filter((l) => l !== label) : [...cur, label]) : [label] };
    });
  }

  protected answer(p: Pending) {
    const answers: Record<string, string> = {};
    for (const q of p.questions ?? []) {
      const typed = this.other(p.id, q.question).trim();
      const chosen = this.picks()[this.key(p.id, q.question)] ?? [];
      const value = [...chosen, ...(typed ? [typed] : [])].join(', ');
      if (!value) return this.error.set(`Answer "${q.question}" first.`);
      answers[q.question] = value;
    }
    void this.act(() => this.store.resolve(this.id(), p.id, { answers }));
  }
}
