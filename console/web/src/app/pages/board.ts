import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Kanban, KanbanCard, ProjectDetail, Store } from '../api';
import { AgoPipe } from '../ui';

/** Columns that hold work the factory has stopped on until a human acts. */
const HUMAN_COLUMNS = new Set(['Human Review', 'Parked']);

/**
 * The project's Kanban board: every work item in the factory workflow's columns.
 * Read-only - moves are made where they always are (Your moves, Change requests,
 * or the Jira board).
 */
@Component({
  selector: 'fc-board',
  imports: [RouterLink, AgoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page-title-row">
      <h1><span class="tech-eyebrow">board://{{ name() }}</span>Kanban board</h1>
      <span class="spacer"></span>
      <a class="btn btn-small" [routerLink]="['/projects', name()]">Project</a>
      <a class="btn btn-small" [routerLink]="['/projects', name(), 'graph']">Knowledge graph</a>
      <button class="btn btn-small" type="button" (click)="load(true)" [disabled]="busy()">{{ busy() ? 'Reading…' : 'Refresh' }}</button>
    </div>

    @if (error(); as e) {
      <p class="banner banner-critical" role="alert">{{ e }}</p>
    }

    @if (kanban(); as k) {
      @if (total()) {
        <dl class="readout" aria-label="Board totals">
          <div><dt>Items</dt><dd>{{ total() }}</dd></div>
          <div><dt>In flight</dt><dd>{{ stats().inFlight }}</dd></div>
          <div><dt>Waiting on you</dt><dd [class.warn]="stats().human">{{ stats().human }}</dd></div>
          <div><dt>Done</dt><dd class="good">{{ stats().done }}<small>{{ stats().donePct }}%</small></dd></div>
          <div><dt>Open bugs</dt><dd [class.bad]="stats().bugs">{{ stats().bugs }}</dd></div>
          <div><dt>Came back</dt><dd [class.warn]="stats().back">{{ stats().back }}</dd></div>
          <div><dt>Source</dt><dd class="readout-src"><span class="led" [class.led-good]="k.source !== 'none'"></span>{{ k.source === 'jira' ? 'jira:' + k.jiraKey : k.source === 'changes' ? 'local:changes' : 'none' }}</dd></div>
          <div class="readout-bar" aria-hidden="true">
            @for (c of k.columns; track c.status) {
              @if (c.cards.length) {
                <span [class]="'seg seg-' + segTone(c.status)" [style.flex-grow]="c.cards.length" [title]="c.status + ': ' + c.cards.length"></span>
              }
            }
          </div>
        </dl>
      }
      <p class="muted small board-source">
        @if (k.source === 'jira') {
          From Jira project <span class="tag">{{ k.jiraKey }}</span>, read {{ k.fetchedAt | ago }}. Bugs first, then by priority.
        } @else if (k.source === 'changes') {
          Change requests of this adopted project, placed by the gates each one has passed.
        }
        @if (k.source === 'changes') {
          Moves are made under <a [routerLink]="['/projects', name()]" fragment="changes-h">Change requests</a> on the project page.
        } @else {
          Moves are made under <a [routerLink]="['/projects', name()]" fragment="stories-h">Your moves</a> on the project page, or on the Jira board.
        }
      </p>
      @if (k.message) {
        <p class="banner banner-info">{{ k.message }}</p>
      }

      @if (total()) {
        <div class="filters" role="group" aria-label="Filter cards">
          <input class="board-search" type="search" placeholder="Filter by key, title or label" aria-label="Filter cards" [value]="query()" (input)="query.set($any($event.target).value)" />
          @for (t of types(); track t.id) {
            <button type="button" class="chip" [class.on]="type() === t.id" [attr.aria-pressed]="type() === t.id" (click)="type.set(t.id)">
              {{ t.label }} <span class="count">{{ t.count }}</span>
            </button>
          }
          <label class="chip"><input type="checkbox" [checked]="hideEmpty()" (change)="hideEmpty.set($any($event.target).checked)" /> Hide empty columns</label>
        </div>
      }

      <div class="kanban" role="list" aria-label="Board columns">
        @for (c of columns(); track c.status) {
          <section class="kcol" role="listitem" [class.kcol-empty]="!c.cards.length" [class.kcol-human]="human.has(c.status)" [class.kcol-done]="c.status === 'Done'" [attr.aria-label]="c.status + ', ' + c.cards.length + ' cards'">
            <header class="kcol-head">
              <span class="kcol-idx">{{ pad(colIndex(c.status)) }}</span>
              <h2>{{ c.status }}</h2>
              <span class="kcol-n">{{ c.cards.length }}</span>
              <span class="kcol-share" aria-hidden="true"><span [style.width.%]="total() ? (c.cards.length / total()) * 100 : 0"></span></span>
            </header>
            <ul class="kcards">
              @for (card of c.cards; track card.key) {
                <li class="kcard" [class.kcard-bug]="card.type === 'Bug'">
                  <div class="kcard-top">
                    @if (jiraUrl(card); as url) {
                      <a class="kcard-key" [href]="url" target="_blank" rel="noopener" [title]="'Open ' + card.key + ' in Jira'">{{ card.key }}</a>
                    } @else {
                      <span class="kcard-key">{{ card.key }}</span>
                    }
                    <span class="tag" [class.tag-bug]="card.type === 'Bug'">{{ card.type }}</span>
                    @if (card.priority && card.priority !== 'Medium') {
                      <span class="tag" [class.tag-back]="card.priority === 'Highest' || card.priority === 'High'">{{ card.priority }}</span>
                    }
                    @if (card.cameBack) {
                      <span class="tag tag-back" title="Sent back for rework at least once">↺ came back</span>
                    }
                  </div>
                  <p class="kcard-title">{{ card.title }}</p>
                  @if (card.labels.length) {
                    <p class="kcard-labels">
                      @for (l of card.labels; track l) {<span class="tag">{{ l }}</span>}
                    </p>
                  }
                  @if (card.note) {
                    <p class="kcard-note" [class.warn]="human.has(c.status)">{{ card.note }}</p>
                  }
                </li>
              } @empty {
                <li class="kcard-none">— empty —</li>
              }
            </ul>
          </section>
        }
      </div>
    } @else if (!error()) {
      <p class="muted">Reading the board…</p>
    }
  `,
})
export class Board {
  readonly name = input.required<string>();
  private readonly store = inject(Store);
  protected readonly human = HUMAN_COLUMNS;

  protected readonly kanban = signal<Kanban | null>(null);
  protected readonly project = signal<ProjectDetail | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly query = signal('');
  protected readonly type = signal<'all' | 'Story' | 'Bug' | 'other'>('all');
  protected readonly hideEmpty = signal(false);

  constructor() {
    effect(() => {
      const n = this.name();
      this.kanban.set(null);
      this.store.project(n).then((p) => this.project.set(p), () => {});
      void this.load(false);
    });
  }

  protected async load(refresh: boolean) {
    this.busy.set(true);
    this.error.set(null);
    try {
      this.kanban.set(await this.store.kanban(this.name(), refresh));
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected pad = (n: number) => String(n).padStart(2, '0');
  protected colIndex = (status: string) => (this.kanban()?.columns.findIndex((c) => c.status === status) ?? -1) + 1;
  protected segTone(status: string) {
    if (status === 'Done') return 'done';
    if (HUMAN_COLUMNS.has(status)) return 'human';
    if (status === 'Return to Development') return 'back';
    if (status === 'To Do' || status === 'Ready for Development') return 'todo';
    return 'flight';
  }
  protected readonly stats = computed(() => {
    const cols = this.kanban()?.columns ?? [];
    const n = (f: (s: string) => boolean) => cols.filter((c) => f(c.status)).reduce((x, c) => x + c.cards.length, 0);
    const cards = cols.flatMap((c) => c.cards.map((card) => ({ card, status: c.status })));
    const done = n((s) => s === 'Done');
    const total = cards.length;
    return {
      done,
      donePct: total ? Math.round((done / total) * 100) : 0,
      human: n((s) => HUMAN_COLUMNS.has(s)),
      inFlight: n((s) => this.segTone(s) === 'flight' || s === 'Return to Development'),
      bugs: cards.filter((x) => x.card.type === 'Bug' && x.status !== 'Done').length,
      back: cards.filter((x) => x.card.cameBack).length,
    };
  });

  protected readonly total = computed(() => this.kanban()?.columns.reduce((n, c) => n + c.cards.length, 0) ?? 0);

  protected readonly types = computed(() => {
    const cards = this.kanban()?.columns.flatMap((c) => c.cards) ?? [];
    const n = (f: (c: KanbanCard) => boolean) => cards.filter(f).length;
    const out: { id: 'all' | 'Story' | 'Bug' | 'other'; label: string; count: number }[] = [{ id: 'all', label: 'All', count: cards.length }];
    if (n((c) => c.type === 'Story')) out.push({ id: 'Story', label: 'Stories', count: n((c) => c.type === 'Story') });
    if (n((c) => c.type === 'Bug')) out.push({ id: 'Bug', label: 'Bugs', count: n((c) => c.type === 'Bug') });
    if (n((c) => c.type !== 'Story' && c.type !== 'Bug') && out.length > 1) out.push({ id: 'other', label: 'Other', count: n((c) => c.type !== 'Story' && c.type !== 'Bug') });
    return out;
  });

  protected readonly columns = computed(() => {
    const k = this.kanban();
    if (!k) return [];
    const q = this.query().trim().toLowerCase();
    const t = this.type();
    const keep = (c: KanbanCard) =>
      (t === 'all' || (t === 'other' ? c.type !== 'Story' && c.type !== 'Bug' : c.type === t)) &&
      (!q || `${c.key} ${c.title} ${c.labels.join(' ')} ${c.note ?? ''}`.toLowerCase().includes(q));
    const cols = k.columns.map((c) => ({ status: c.status, cards: c.cards.filter(keep) }));
    return this.hideEmpty() ? cols.filter((c) => c.cards.length) : cols;
  });

  protected jiraUrl(card: KanbanCard): string | null {
    if (this.kanban()?.source !== 'jira') return null;
    const board = this.project()?.links.find((l) => l.id === 'jira_board_url')?.url;
    return board ? `${new URL(board).origin}/browse/${card.key}` : null;
  }
}
