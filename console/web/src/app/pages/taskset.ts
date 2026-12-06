import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Portfolio, Store } from '../api';
import { Markdown } from '../docs';
import { AgoPipe } from '../ui';

/** One task set made by task mode: its numbers and its report (evidence/REPORT.md). */
@Component({
  selector: 'fc-taskset',
  imports: [RouterLink, Markdown, AgoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page-title-row">
      <h1>Task set <span class="muted">· {{ name() }}</span></h1>
      <span class="spacer"></span>
      <a class="btn btn-small" routerLink="/">Portfolio</a>
      @if (set(); as t) {
        @if (isProject(t.repo)) {
          <a class="btn btn-small" [routerLink]="['/projects', t.repo]">Project {{ t.repo }}</a>
        }
      }
    </div>
    @if (set(); as t) {
      <p class="muted small">Coding tasks generated from <strong>{{ t.repo }}</strong>, updated {{ t.updatedAt | ago }}.</p>
      <dl class="tiles">
        <div class="tile"><dt>Tasks</dt><dd>{{ t.tasks }}</dd></div>
        <div class="tile"><dt>Validated</dt><dd [class.warn]="t.valid < t.tasks">{{ t.valid }}<small class="muted"> / {{ t.tasks }}</small></dd></div>
        @for (ty of typeList(); track ty[0]) {
          <div class="tile"><dt>{{ ty[0] }}</dt><dd>{{ ty[1] }}</dd></div>
        }
        @for (s of t.solvers; track s.model) {
          <div class="tile"><dt>{{ s.model }} solved</dt><dd>{{ s.resolved }}<small class="muted"> / {{ s.attempted }} · \${{ s.costUsd.toFixed(2) }}</small></dd></div>
        }
      </dl>
    }
    @if (error(); as e) {
      <p class="banner banner-info">{{ e }}</p>
    }
    @if (report(); as r) {
      <section class="card"><fc-markdown [src]="r" /></section>
    }
  `,
})
export class TaskSet {
  readonly name = input.required<string>();
  private readonly store = inject(Store);
  protected readonly portfolio = signal<Portfolio | null>(null);
  protected readonly report = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      const n = this.name();
      this.report.set(null);
      this.error.set(null);
      this.store.portfolio().then((p) => this.portfolio.set(p), () => {});
      this.store.taskReport(n).then((r) => this.report.set(r), (e) => this.error.set(e instanceof Error ? e.message : String(e)));
    });
  }

  protected readonly set = computed(() => this.portfolio()?.taskSets.find((t) => t.name === this.name()) ?? null);
  protected readonly typeList = computed(() => Object.entries(this.set()?.types ?? {}));
  protected isProject = (n: string) => this.store.projects().some((p) => p.name === n);
}
