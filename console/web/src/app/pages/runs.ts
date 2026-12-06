import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Store } from '../api';
import { AgoPipe, RunStatusPill } from '../ui';

@Component({
  selector: 'fc-runs',
  imports: [RouterLink, RunStatusPill, AgoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="page-links" aria-label="Go to">
      <a routerLink="/">← Portfolio</a>
    </nav>
    <h1>Runs</h1>
    <p class="muted lead">Every factory session started from this console. Open one to read the conversation and answer its questions.</p>
    @if (!store.runs().length) {
      <div class="card empty">
        <h2>No runs yet</h2>
        <p class="muted">Runs started from Claude Code in a terminal do not appear here; their projects still show on the <a routerLink="/">Portfolio</a>.</p>
        <a class="btn btn-primary" routerLink="/new">Start a run</a>
      </div>
    } @else {
      <div class="card flush">
        <table class="table">
          <thead>
            <tr><th>Run</th><th>Type</th><th>Status</th><th class="num">Agents</th><th class="num">Cost</th><th>Last activity</th></tr>
          </thead>
          <tbody>
            @for (r of store.runs(); track r.id) {
              <tr>
                <td><a [routerLink]="['/runs', r.id]">{{ r.title }}</a></td>
                <td>{{ modeLabel[r.mode] }}</td>
                <td><fc-run-status [status]="r.status" /></td>
                <td class="num">{{ r.agentsSpawned }}</td>
                <td class="num">{{ r.costUsd ? '$' + r.costUsd.toFixed(2) : '-' }}</td>
                <td class="muted">{{ r.updatedAt | ago }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
})
export class Runs {
  protected readonly store = inject(Store);
  protected readonly modeLabel = { new: 'New project', resume: 'Resume', change: 'Change request', adopt: 'Adopt existing repo', tasks: 'Generate tasks' };
}
