import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { HumanMove, ItemHistory, Store, Story } from './api';
import { Markdown } from './docs';

export const ATTENTION = 'attention';
/** View id for every Bug not in Done. */
export const BUGS = 'bugs';
/** View id for every item waiting for a human move (docs/decisions/0004). */
export const MOVES = 'moves';
/** View id for every item sent back for rework at least once (docs/decisions/0007). */
export const CAME_BACK = 'came-back';

type Result = { key: string; ok: boolean; message: string };

/**
 * Every item on the board in one list: what needs attention, each column's items, and the moves
 * the factory leaves to a human (authorize, unpark, pull from the backlog, and any move of a
 * manual item). A move happens only on an explicit click and a confirmation, and the server
 * decides each item's move from a fresh read of the board, refusing anything not waiting for one.
 */
@Component({
  selector: 'fc-story-review',
  imports: [Markdown],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error(); as e) {
      <p class="muted">{{ e }}</p>
    } @else if (!loaded()) {
      <p class="muted">Reading the board…</p>
    } @else if (!items().length) {
      <p class="muted">Nothing on the board yet. Stories are created after Checkpoint 4.</p>
    } @else {
      <div class="filters" role="group" aria-label="Filter work items" [class.filters-searching]="searching()">
        @for (f of views(); track f.id) {
          <button
            type="button"
            class="chip"
            [class.on]="filter() === f.id"
            [class.chip-warn]="(f.id === attention || f.id === movesView) && f.count > 0"
            [class.chip-bad]="f.id === bugs && f.count > 0"
            [attr.aria-pressed]="filter() === f.id"
            (click)="filter.set(f.id)"
          >
            {{ f.label }} <span class="count">{{ f.count }}</span>
          </button>
        }
        <span class="spacer"></span>
        <label class="search">
          <span class="sr-only">Search work items</span>
          <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14" /></svg>
          <input
            id="work-item-search"
            type="search"
            placeholder="Search key, story number, title or text"
            [value]="query()"
            (input)="query.set($any($event.target).value)"
            (keydown.escape)="query.set('')"
          />
        </label>
        <button type="button" class="btn btn-small" (click)="expandAll()" [disabled]="!shown().length">{{ allOpen() ? 'Collapse all' : 'Expand all' }}</button>
        <button type="button" class="btn btn-small" (click)="load(true)" [disabled]="busy()">{{ busy() ? 'Loading…' : 'Refresh' }}</button>
      </div>

      @if (pickable().length) {
        <div class="authz" [class.authz-confirm]="confirming()">
          @if (confirming()) {
            <div class="authz-plan">
              <strong>Make {{ picked().length }} {{ picked().length === 1 ? 'move' : 'moves' }}?</strong>
              <ul>
                @for (g of plan(); track g.move.id) {
                  <li>{{ g.move.label }}: {{ g.keys.join(', ') }} → <strong>{{ g.move.to }}</strong></li>
                }
              </ul>
              <span class="muted small">Moves into In Development are built by the factory in its next wave.</span>
            </div>
            <span class="spacer"></span>
            <button type="button" class="btn btn-primary" (click)="submit()" [disabled]="busy()">{{ busy() ? 'Moving…' : 'Yes, move them' }}</button>
            <button type="button" class="btn" (click)="confirming.set(false)" [disabled]="busy()">Cancel</button>
          } @else {
            <label class="authz-all">
              <input type="checkbox" [checked]="allPicked()" [indeterminate]="picked().length > 0 && !allPicked()" (change)="pickAll()" />
              Select all {{ pickable().length }} waiting for you
            </label>
            <span class="muted">{{ picked().length ? picked().length + ' selected' : 'Tick the items to move. Each one goes where the factory expects a human to put it.' }}</span>
            <span class="spacer"></span>
            <button type="button" class="btn btn-primary" (click)="confirming.set(true)" [disabled]="!picked().length">Move selected…</button>
          }
        </div>
      }
      @if (results().length) {
        <ul class="authz-results" role="status">
          @for (r of results(); track r.key) {
            <li [class.bad]="!r.ok"><span aria-hidden="true">{{ r.ok ? '✓' : '✕' }}</span> <code>{{ r.key }}</code> {{ r.message }}</li>
          }
        </ul>
      }

      @if (shown().length) {
        <ul class="stories">
          @for (s of shown(); track s.key) {
            <li class="story" [class.open]="isOpen(s.key)" [class.picked]="isPicked(s.key)">
              @if (canPick(s)) {
                <input class="story-pick" type="checkbox" [checked]="isPicked(s.key)" (change)="pick(s.key)" [attr.aria-label]="'Select ' + s.key + ' to move'" [disabled]="confirming()" />
              } @else if (pickable().length) {
                <span class="story-pick" aria-hidden="true"></span>
              }
              <button type="button" class="story-head" (click)="toggle(s.key)" [attr.aria-expanded]="isOpen(s.key)">
                <span class="story-caret" aria-hidden="true">▸</span>
                <code>{{ s.key }}</code>
                @if (s.type !== 'Story') {
                  <span class="tag" [class.tag-bug]="s.type === 'Bug'">{{ s.type }}</span>
                }
                @if (s.manual) {
                  <span class="tag tag-manual" title="Human-owned: the factory never moves or works it">Manual</span>
                }
                @if (s.cameBack) {
                  <span class="tag tag-back" title="Sent back for rework at least once. Open it for the reasons and the status timeline.">Came back</span>
                }
                @if (s.priority) {
                  <span class="tag">{{ s.priority }}</span>
                }
                @if (num(s.summary); as n) {
                  <span class="tag tag-num" title="Story number in the planning documents">{{ n }}</span>
                }
                <span class="story-title">{{ title(s.summary) }}</span>
                @if (s.flag) {
                  <span class="tag" title="Ships behind this feature flag">{{ s.flag }}</span>
                }
                @if (filter() === attention || filter() === bugs || filter() === movesView || searching()) {
                  <span class="pill" [class.tone-warning]="!!s.move" [class.tone-critical]="s.type === 'Bug' || s.status === 'Parked'">{{ s.status }}</span>
                }
                @if (moveOf(s); as m) {
                  <span class="move-hint" [title]="m.label">→ {{ m.to }}</span>
                }
                @if (s.move === 'manual') {
                  <span class="move-hint" title="A manual item: you choose where it goes">→ your choice</span>
                }
              </button>
              @if (isOpen(s.key)) {
                <div class="story-body">
                  @if (histories()[s.key]; as h) {
                    @if (h.rejections.length) {
                      <div class="rework">
                        <strong>Came back {{ h.rejections.length }} {{ h.rejections.length === 1 ? 'time' : 'times' }}</strong>
                        <span class="muted small">Rework is picked up within seconds, so the board never shows it. From Jira's history.</span>
                        <ol>
                          @for (r of h.rejections.slice().reverse(); track r.at) {
                            <li>
                              <span class="rework-when">{{ when(r.at) }}</span>
                              <span class="muted">from {{ r.from }}{{ r.by ? ' · ' + r.by : '' }}</span>
                              @if (r.reason) {
                                <span class="rework-why">{{ r.reason }}</span>
                              }
                            </li>
                          }
                        </ol>
                      </div>
                    }
                    <details class="timeline" [open]="h.rejections.length > 0">
                      <summary>Status history ({{ h.statuses.length }} {{ h.statuses.length === 1 ? 'move' : 'moves' }})</summary>
                      <ol>
                        @for (t of h.statuses; track $index) {
                          <li [class.timeline-back]="isRejection(t, h)"><span class="rework-when">{{ when(t.at) }}</span> {{ t.from }} → <strong>{{ t.to }}</strong></li>
                        }
                      </ol>
                    </details>
                  } @else if (historyLoading().has(s.key)) {
                    <p class="muted small">Reading the history from Jira…</p>
                  } @else if (!s.cameBack) {
                    <p><button type="button" class="btn btn-small" (click)="loadHistory(s.key)">Show status history</button></p>
                  }
                  @if (s.manual && s.move) {
                    <div class="manual-move">
                      <label [for]="'to-' + s.key">Move this manual item to</label>
                      @if (transitions()[s.key]; as ts) {
                        <select [id]="'to-' + s.key" [value]="manualTo()[s.key] ?? ''" (change)="setManualTo(s.key, $any($event.target).value)">
                          <option value="" disabled>Choose a status</option>
                          @for (t of ts; track t.to) {
                            <option [value]="t.to">{{ t.to }}</option>
                          }
                        </select>
                        @if (confirmManual() === s.key) {
                          <button type="button" class="btn btn-small btn-primary" (click)="submitManual(s)" [disabled]="busy()">{{ busy() ? 'Moving…' : 'Yes, move to ' + manualTo()[s.key] }}</button>
                          <button type="button" class="btn btn-small" (click)="confirmManual.set(null)">Cancel</button>
                        } @else {
                          <button type="button" class="btn btn-small" (click)="confirmManual.set(s.key)" [disabled]="!manualTo()[s.key]">Move…</button>
                        }
                      } @else {
                        <span class="muted small">Reading the moves Jira allows…</span>
                      }
                    </div>
                  }
                  @if (s.body) {
                    <fc-markdown [src]="clean(s.body)" />
                  } @else if (s.type === 'Story') {
                    <p class="muted">The approved text for this story is not in the project folder. Open it in Jira to read it.</p>
                  } @else {
                    <p class="muted">{{ s.type }} in {{ s.status }}. Its description and history are on the Jira card.</p>
                  }
                  @if (jiraBase(); as base) {
                    <p><a [href]="base + '/browse/' + s.key" target="_blank" rel="noopener">Open {{ s.key }} in Jira ↗</a></p>
                  }
                </div>
              }
            </li>
          }
        </ul>
      } @else {
        <p class="muted">{{ emptyMessage() }}</p>
      }
    }
  `,
})
export class StoryReview {
  readonly project = input.required<string>();
  /** Jira site origin, for per-item links */
  readonly jiraBase = input<string | null>(null);
  /** the view shown: MOVES, ATTENTION, BUGS or a board status. Two-way, so a board chart can drive it. */
  readonly filter = model('');
  /** fires after a move, so the host can re-read the board */
  readonly changed = output<void>();

  private readonly store = inject(Store);
  protected readonly attention = ATTENTION;
  protected readonly bugs = BUGS;
  protected readonly movesView = MOVES;
  private isOpenBug = (s: Story) => s.type === 'Bug' && s.status.toLowerCase() !== 'done';
  protected readonly items = signal<Story[]>([]);
  private readonly moveTable = signal<HumanMove[]>([]);
  protected readonly loaded = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  private readonly opened = signal<ReadonlySet<string>>(new Set());

  protected readonly views = computed(() => {
    const counts = new Map<string, number>();
    for (const s of this.items()) counts.set(s.status, (counts.get(s.status) ?? 0) + 1);
    return [
      { id: MOVES, label: 'Your moves', count: this.items().filter((s) => !!s.move).length },
      { id: ATTENTION, label: 'Needs attention', count: this.items().filter((s) => s.attention).length },
      { id: BUGS, label: 'Open bugs', count: this.items().filter(this.isOpenBug).length },
      { id: CAME_BACK, label: 'Came back', count: this.items().filter((s) => s.cameBack).length },
      ...[...counts].map(([status, count]) => ({ id: status, label: status, count })),
    ];
  });
  /**
   * Search runs across every item on the board, not just the selected view, so an item can be
   * found without knowing which column it is in. The whole text in the box is one phrase, matched
   * in the key, type, status, priority, flag, title (including "Story 5") or the approved text.
   *
   * The phrase must start where a word or number starts, and may end anywhere: "15" finds
   * CHUB-15, Story 15 and Story 150, but not CHUB-115, Story 1 or Story 5; "story 5" finds
   * Story 5, 50 and 55 but not Story 15. Results appear while a word is still being typed.
   */
  protected readonly query = signal('');
  protected readonly searching = computed(() => this.query().trim().length > 0);
  private readonly phrase = computed(() => {
    const q = this.query().trim();
    if (!q) return null;
    const body = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp(`(?<![a-z0-9])${body}`, 'i');
  });
  protected readonly shown = computed(() => {
    const re = this.phrase();
    if (re) {
      // Exact key or story-number hits first, then title hits, then hits in the other fields.
      const rank = (s: Story) => (re.test(s.key) || re.test(this.num(s.summary) ?? '') ? 0 : re.test(s.summary) ? 1 : 2);
      return this.items()
        .filter((s) => [s.key, s.type, s.status, s.priority, s.flag, s.summary, s.body].some((f) => !!f && re.test(f)))
        .map((s, i) => ({ s, i, r: rank(s) }))
        .sort((a, b) => a.r - b.r || a.i - b.i)
        .map(({ s }) => s);
    }
    const f = this.filter();
    return this.items().filter((s) =>
      f === MOVES ? !!s.move : f === ATTENTION ? s.attention : f === BUGS ? this.isOpenBug(s) : f === CAME_BACK ? s.cameBack : s.status === f,
    );
  });
  protected readonly allOpen = computed(() => this.shown().length > 0 && this.shown().every((s) => this.opened().has(s.key)));
  protected readonly emptyMessage = computed(() => {
    if (this.searching()) return `No work item matches "${this.query().trim()}".`;
    const f = this.filter();
    if (f === MOVES) return 'Nothing is waiting for you to move.';
    if (f === BUGS) return 'No open bugs.';
    if (f === ATTENTION) return 'Nothing needs your attention right now.';
    if (f === CAME_BACK) return 'Nothing has been sent back for rework.';
    return 'Nothing in this column.';
  });

  constructor() {
    effect(() => {
      this.project();
      untracked(() => void this.load(false));
    });
    // A view chosen from outside (a board row) may not exist; fall back to the default.
    effect(() => {
      const f = this.filter(), views = this.views();
      if (this.loaded() && !views.some((v) => v.id === f)) untracked(() => this.filter.set(this.defaultView()));
    });
    // A story that came back shows its rework rounds when opened; read its history once.
    effect(() => {
      const open = this.opened();
      untracked(() => {
        for (const s of this.items()) if (s.cameBack && open.has(s.key)) void this.loadHistory(s.key);
      });
    });
    // Manual items need the moves Jira allows; read them when a manual item is opened.
    effect(() => {
      const open = this.opened();
      untracked(() => {
        for (const s of this.items()) if (s.manual && s.move && open.has(s.key) && !this.transitions()[s.key]) void this.loadTransitions(s.key);
      });
    });
  }

  private defaultView(): string {
    const items = this.items();
    if (items.some((s) => !!s.move)) return MOVES;
    if (items.some((s) => s.attention)) return ATTENTION;
    return items[0]?.status ?? ATTENTION;
  }

  protected async load(refresh: boolean) {
    this.busy.set(true);
    try {
      const res = await this.store.stories(this.project(), refresh);
      this.items.set(res.stories);
      this.moveTable.set(res.moves);
      this.transitions.set({});
      if (refresh) this.histories.set({});
      // drop selections that are no longer waiting
      this.picked.update((cur) => cur.filter((k) => res.stories.some((s) => s.key === k && this.canPick(s))));
      this.error.set(null);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
      this.loaded.set(true);
    }
  }

  // ---- human moves ----
  protected readonly picked = signal<string[]>([]);
  protected readonly confirming = signal(false);
  protected readonly results = signal<Result[]>([]);
  protected moveOf = (s: Story) => this.moveTable().find((m) => m.id === s.move) ?? null;
  /** Ticked moves: authorize, unpark and pull. A manual item is moved on its own, to a status chosen for it. */
  protected canPick = (s: Story) => !!s.move && s.move !== 'manual';
  protected readonly pickable = computed(() => this.shown().filter(this.canPick));
  protected readonly allPicked = computed(() => this.pickable().length > 0 && this.pickable().every((s) => this.picked().includes(s.key)));
  protected readonly plan = computed(() =>
    this.moveTable()
      .map((move) => ({ move, keys: this.picked().filter((k) => this.items().find((s) => s.key === k)?.move === move.id) }))
      .filter((g) => g.keys.length),
  );
  protected isPicked = (key: string) => this.picked().includes(key);
  protected pick(key: string) {
    this.picked.update((cur) => (cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]));
  }
  protected pickAll() {
    this.picked.set(this.allPicked() ? [] : this.pickable().map((s) => s.key));
  }
  protected async submit() {
    const keys = this.picked();
    if (!keys.length || this.busy()) return;
    await this.send(keys);
    this.picked.set([]);
    this.confirming.set(false);
  }

  // ---- rework and status history (docs/decisions/0007) ----
  protected readonly histories = signal<Record<string, ItemHistory>>({});
  protected readonly historyLoading = signal<ReadonlySet<string>>(new Set());
  protected async loadHistory(key: string) {
    if (this.histories()[key] || this.historyLoading().has(key)) return;
    this.historyLoading.update((s) => new Set(s).add(key));
    try {
      const h = await this.store.history(this.project(), key);
      this.histories.update((all) => ({ ...all, [key]: h }));
    } catch (e) {
      this.results.set([{ key, ok: false, message: `History: ${(e as Error).message}` }]);
    } finally {
      this.historyLoading.update((s) => {
        const next = new Set(s);
        next.delete(key);
        return next;
      });
    }
  }
  /** Only rejections are marked; a move into Return to Development at the Human Review gate is a human's own. */
  protected isRejection = (t: { at: string; to: string }, h: ItemHistory) =>
    t.to === 'Return to Development' && h.rejections.some((r) => r.at === t.at);
  /** "15 Oct, 08:19" in the viewer's time zone */
  protected when = (at: string) => {
    const d = new Date(at.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
    return isNaN(d.getTime()) ? at : d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  };

  // ---- manual items ----
  protected readonly transitions = signal<Record<string, { name: string; to: string }[]>>({});
  protected readonly manualTo = signal<Partial<Record<string, string>>>({});
  protected readonly confirmManual = signal<string | null>(null);
  private async loadTransitions(key: string) {
    try {
      const res = await this.store.transitions(this.project(), key);
      this.transitions.update((t) => ({ ...t, [key]: res.transitions }));
    } catch (e) {
      this.results.set([{ key, ok: false, message: (e as Error).message }]);
    }
  }
  protected setManualTo(key: string, to: string) {
    this.manualTo.update((m) => ({ ...m, [key]: to }));
  }
  protected async submitManual(s: Story) {
    const to = this.manualTo()[s.key];
    if (!to || this.busy()) return;
    await this.send([s.key], to);
    this.confirmManual.set(null);
  }

  private async send(keys: string[], to?: string) {
    this.busy.set(true);
    try {
      const res = await this.store.move(this.project(), keys, to);
      this.results.set(res.results);
      this.error.set(null);
    } catch (e) {
      this.results.set([{ key: keys.join(', '), ok: false, message: (e as Error).message }]);
    } finally {
      this.busy.set(false);
    }
    await this.load(true);
    this.changed.emit();
  }

  protected isOpen = (key: string) => this.opened().has(key);
  protected toggle(key: string) {
    this.opened.update((cur) => {
      const next = new Set(cur);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  }
  protected expandAll() {
    const keys = this.shown().map((s) => s.key);
    this.opened.update((cur) => {
      const next = new Set(cur);
      const all = keys.every((k) => next.has(k));
      keys.forEach((k) => (all ? next.delete(k) : next.add(k)));
      return next;
    });
  }
  /** "Story 5: Role-Based App Shell": the planning number and the title, shown apart from the Jira key */
  private static readonly NUM = /^\s*Story\s+(\d+)\s*:\s*/i;
  protected num = (summary: string) => {
    const m = summary.match(StoryReview.NUM);
    return m ? `Story ${m[1]}` : null;
  };
  protected title = (summary: string) => summary.replace(StoryReview.NUM, '');

  /** "- [ ] criterion" renders as a form checkbox, which the sanitizer strips; show a plain list instead. */
  protected clean = (body: string) => body.replace(/^(\s*[-*])\s+\[[ xX]\]\s+/gm, '$1 ');
}
