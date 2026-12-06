import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Store } from '../api';

type Mode = 'new' | 'adopt' | 'change' | 'resume' | 'tasks';

// Must match SOURCE_RE in api/src/runs.ts (the server re-checks it).
const SOURCE_RE = /^(?:(?:[A-Za-z]:[\\/]|[\\/~.])[^"'`$;&|<>\r\n\t]{1,400}|(?:https:\/\/|git@|ssh:\/\/)[^\s"'`$;&|<>]{1,400})$/;

@Component({
  selector: 'fc-new-run',
  imports: [FormsModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>Start a run</h1>
    <form class="card form" (ngSubmit)="submit()">
      <fieldset class="segmented">
        <legend>What do you want to do?</legend>
        @for (m of modes; track m.id) {
          @if (!m.hidden || mode() === m.id) {
          <label [class.on]="mode() === m.id">
            <input type="radio" name="mode" [value]="m.id" [ngModel]="mode()" (ngModelChange)="mode.set($event)" [disabled]="needsProject(m.id) && !store.projects().length" />
            <strong>{{ m.label }}</strong>
            <span class="muted">{{ m.hint }}</span>
          </label>
          }
        }
      </fieldset>

      @if (mode() === 'adopt') {
        <label class="field">
          <span>Existing codebase</span>
          <input
            name="source"
            type="text"
            [ngModel]="source()"
            (ngModelChange)="source.set($event)"
            placeholder="C:\\code\\my-app  or  https://github.com/acme/my-app.git"
            autocomplete="off"
            spellcheck="false"
            required
          />
          <small class="muted">
            A local folder or a git URL. The factory works on a copy and never pushes to the original.          </small>
        </label>
      }

      @if (needsProject(mode())) {
        <label class="field">
          <span>Project</span>
          <select name="project" [ngModel]="project()" (ngModelChange)="project.set($event)" required>
            <option value="" disabled>Choose a project</option>
            @for (p of store.projects(); track p.name) {
              <option [value]="p.name">{{ p.name }} - {{ p.currentStage }}</option>
            }
          </select>
        </label>
      }

      @if (mode() !== 'resume') {
        <label class="field">
          <span>{{ textLabel() }}</span>
          <textarea
            name="text"
            rows="6"
            [ngModel]="text()"
            (ngModelChange)="text.set($event)"
            [placeholder]="placeholder()"
            [required]="!textOptional()"
          ></textarea>
          <small class="muted">{{ textHint() }}</small>
        </label>
      }

      <div class="callout">
        <strong>What happens next</strong>
        <ul>
          @if (mode() === 'adopt') {
            <li>The codebase-analyst reads the code, runs its tests and reconstructs the requirements, spec and test baseline.</li>
            <li>It stops at <b>Checkpoint B</b> so you can approve or correct that baseline before anything changes.</li>
          } @else if (mode() === 'tasks') {
            <li>The project is turned into coding tasks with requirements, a reference solution and hidden tests.</li>
            <li>A task is kept only if its tests fail before and pass after, three runs in a row, and the reviewer agent approves new features.</li>
            <li>You're asked before money is spent on generating tasks or scoring models.</li>
          }
          <li>The factory opens a Claude session on this machine and starts working. It uses your Claude usage.</li>
          <li>It stops at every approval checkpoint and asks here. Nothing is approved by silence.</li>
          <li>Stories are only built after you move them to In Development on the Jira board yourself.</li>
          <li>Tool calls that are not already allowed in the factory's settings will ask for your permission in the run.</li>
        </ul>
      </div>

      @if (error(); as e) {
        <p class="banner banner-critical" role="alert">{{ e }}</p>
      }
      <div class="actions">
        <button class="btn btn-primary" type="submit" [disabled]="!valid() || busy()">{{ busy() ? 'Starting…' : submitLabel() }}</button>
        <a class="btn" routerLink="/">Cancel</a>
      </div>
    </form>
  `,
})
export class NewRun {
  protected readonly store = inject(Store);
  private readonly router = inject(Router);
  private readonly params = inject(ActivatedRoute).snapshot.queryParamMap;

  protected readonly modes: { id: Mode; label: string; hint: string; hidden?: boolean }[] = [
    { id: 'new', label: 'New project', hint: 'Build something from an idea' },
    { id: 'adopt', label: 'Adopt existing repo', hint: 'Bring in a codebase the factory didn’t build' },
    { id: 'change', label: 'Change request', hint: 'Add scope to an existing project' },
    // Hidden from the picker: reached from a project's Resume build button (?mode=resume).
    { id: 'resume', label: 'Resume', hint: 'Continue an interrupted build', hidden: true },
    // 'Generate tasks' is hidden from this form. Task sets are still made with /factory tasks or
    // node taskmode/, and existing task sets stay on the Portfolio.
  ];
  protected readonly mode = signal<Mode>(this.modes.find((m) => m.id === this.params.get('mode'))?.id ?? 'new');
  protected readonly project = signal(this.params.get('project') ?? '');
  protected readonly source = signal('');
  protected readonly text = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected needsProject(m: Mode) {
    return m === 'change' || m === 'resume' || m === 'tasks';
  }
  protected readonly textOptional = computed(() => this.mode() === 'adopt' || this.mode() === 'tasks');
  protected readonly textLabel = computed(
    () => ({ new: 'Your idea', adopt: 'First change (optional)', change: 'What should change?', resume: '', tasks: 'Notes (optional)' })[this.mode()],
  );
  protected readonly placeholder = computed(
    () =>
      ({
        new: 'A booking app for a small dental clinic: patients pick a slot, staff manage the calendar...',
        adopt: 'Add CSV export to the results page...',
        change: 'Add CSV export to the results page...',
        resume: '',
        tasks: 'Focus on the unbuilt features; about 5 tasks...',
      })[this.mode()],
  );
  protected readonly textHint = computed(
    () =>
      ({
        new: 'A sentence or two is enough. The requirements researcher will interview you for the details.',
        adopt: 'Leave empty to only onboard the codebase. A change given here runs after you approve the baseline.',
        change: 'New stories are added to the same backlog; nothing is rebuilt from scratch.',
        resume: '',
        tasks: 'Anything the task generator should focus on. Leave empty for the defaults.',
      })[this.mode()],
  );

  protected readonly valid = computed(() => {
    const m = this.mode();
    const t = this.text().trim();
    if (m === 'adopt') return SOURCE_RE.test(this.source().trim()) && (t.length === 0 || t.length >= 10);
    if (this.needsProject(m) && !this.project()) return false;
    return m === 'resume' || m === 'tasks' || t.length >= 10;
  });
  protected readonly submitLabel = computed(
    () => ({ new: 'Start project', adopt: 'Adopt codebase', change: 'Start change request', resume: 'Resume build', tasks: 'Generate tasks' })[this.mode()],
  );

  protected async submit() {
    if (!this.valid() || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const m = this.mode();
      const run = await this.store.startRun({
        mode: m,
        text: this.text(),
        project: this.needsProject(m) ? this.project() || undefined : undefined,
        source: m === 'adopt' ? this.source().trim() : undefined,
      });
      await this.router.navigate(['/runs', run.id]);
    } catch (e) {
      this.error.set((e as Error).message);
      this.busy.set(false);
    }
  }
}
