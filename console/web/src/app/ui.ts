import { ChangeDetectionStrategy, Component, computed, effect, input, output, Pipe, PipeTransform, signal } from '@angular/core';
import { EnvAccess, RUN_STATUS, RunStatus, Stage, timeAgo } from './api';

@Pipe({ name: 'ago' })
export class AgoPipe implements PipeTransform {
  transform = timeAgo;
}

@Component({
  selector: 'fc-run-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span class="pill" [class]="'pill tone-' + meta().tone"><span aria-hidden="true">{{ meta().icon }}</span> {{ label() || meta().label }}</span>`,
})
export class RunStatusPill {
  readonly status = input.required<RunStatus>();
  readonly label = input<string>('');
  readonly meta = computed(() => RUN_STATUS[this.status()]);
}

/** A number that counts up to its value when it first appears or changes. */
@Component({
  selector: 'fc-count',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `{{ shown() }}`,
})
export class CountUp {
  readonly value = input.required<number>();
  protected readonly shown = signal(0);
  constructor() {
    effect((onCleanup) => {
      const to = this.value();
      if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return this.shown.set(to);
      const from = 0, start = performance.now(), ms = 600;
      let raf = requestAnimationFrame(function tick(this: void, now: number) {
        const t = Math.min(1, (now - start) / ms);
        set(Math.round(from + (to - from) * (1 - Math.pow(1 - t, 3))));
        if (t < 1) raf = requestAnimationFrame(tick);
      });
      const set = (n: number) => this.shown.set(n);
      onCleanup(() => cancelAnimationFrame(raf));
    });
  }
}

/** What each pipeline stage is, who does it, and where its output lives. */
export const STAGE_INFO: Record<string, { who: string; what: string; doc?: string; link?: string }> = {
  // an adopted (brownfield) project
  import: { who: 'Orchestrator (brownfield/adopt.mjs)', what: 'Imports a copy of the existing codebase into output/. The original is never written to or pushed; its remote is renamed to upstream. Builds the knowledge graph of the code.', doc: '.factory/knowledge-graph.md' },
  analysis: { who: 'Codebase Analyst', what: 'Reads the code and reconstructs what a greenfield build would have written: tech direction, requirements traced to code and tests, a baseline spec, unbuilt features, and a test baseline from actually running the suite.', doc: '.factory/analysis.md' },
  baseline: { who: 'You (Checkpoint B)', what: 'You approve the reconstructed baseline: requirements, analysis, spec and the project profile. From then on the project is an ordinary factory project.', doc: '.factory/requirements.md', link: 'requirements' },
  changes: { who: 'Story Writer, Spec Writer, Developer, Reviewer, QA, Product Manager', what: 'Each change request is planned, waits for your authorization, then is built through the integration gate (baseline regression, red-before-green, changed-line coverage), code review, QA and PM acceptance. Your moves are under Change requests below.' },
  requirements: { who: 'Requirements Researcher', what: 'Interviews you in up to three rounds, then writes the requirements document: epics, functional and non-functional requirements, scope and assumptions.', doc: '.factory/requirements.md', link: 'requirements' },
  direction: { who: 'Idea Analyzer', what: 'Chooses the tech stack and project direction for this idea. The stack is never forced.', doc: '.factory/analysis.md', link: 'tech_direction' },
  risk: { who: 'Risk Analyzer', what: 'Builds the scored risk register: business, technical, delivery, security, operational and compliance risks, each with a response and an owner.', doc: '.factory/risk-register.md', link: 'risk_register' },
  plan: { who: 'Product Manager', what: 'Sets feature priorities (P0/P1/P2), the feature-flag plan and the Release 1 cut line.', doc: '.factory/product-plan.md', link: 'product_plan' },
  stories: { who: 'Story Writer', what: 'Writes user stories with acceptance criteria under the requirement epics, then syncs them to Jira.', doc: '.factory/stories.md', link: 'jira_board_url' },
  spec: { who: 'Spec Writer', what: 'Produces the full technical specification: architecture, data model, API contracts. No code is written before this is approved.', doc: '.factory/spec.md', link: 'spec' },
  bootstrap: { who: 'Project Bootstrapper', what: 'Creates the folder structure, configuration files and the git repository.' },
  design: { who: 'UX Designer', what: 'Designs the product before it is built: design system, wireframes, user flows and a rendered visual prototype.', doc: 'design/design-system.md', link: 'design_preview_url' },
  review: { who: 'You', what: 'The factory stops. You review the whole planning package and move each story you authorize to In Development, in the console or on the Jira board. Nothing is built otherwise.', link: 'jira_board_url' },
  foundation: { who: 'Developer, Observability Builder, CI/CD Deployer', what: 'One developer builds the schema core, sign-in and app shell. Health checks and metrics are added and the first deploy goes to dev, then through every gate to prod.', link: 'bitbucket_url' },
  waves: { who: 'Coordinator with developer and QA pools, Reviewer, Product Manager', what: 'Repeating waves of parallel slices. Each is built once, code-reviewed, verified in QA, accepted in UAT and promoted to prod.', link: 'jira_board_url' },
  hardening: { who: 'Security Scanner, Implementation Validator', what: 'Secrets, static analysis, dependency and license scans plus a live scan of the running app, then the full test suite against the spec. Findings enter a bounded fix loop.', link: 'security_report' },
  docs: { who: 'Technical Writer', what: 'Writes the end-user guide and the in-app help, with real screenshots of the deployed product.', link: 'user_guide' },
  publish: { who: 'Bitbucket Publisher', what: 'Pushes the full history to the private repository with CI enabled.', link: 'bitbucket_url' },
  done: { who: 'Retrospective', what: 'Build report and retrospective. Approved lessons are fed back to the agents for the next project.' },
};

const stateWord = (s: Stage['state']) => (s === 'done' ? 'complete' : s === 'current' ? 'in progress' : 'not started');

/** Compact progress strip for cards: one segment per pipeline stage. */
@Component({
  selector: 'fc-stage-track',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ol class="track" [attr.aria-label]="'Pipeline progress: ' + summary()">
      @for (s of stages(); track s.id; let i = $index) {
        <li [class]="'seg seg-' + s.state" [style.--i]="i" [title]="s.label + ' - ' + word(s.state)"></li>
      }
    </ol>
  `,
})
export class StageTrack {
  readonly stages = input.required<Stage[]>();
  readonly summary = computed(() => {
    const st = this.stages();
    return `${st.filter((s) => s.state === 'done').length} of ${st.length} stages complete`;
  });
  word = stateWord;
}

const BROWNFIELD_PHASES: { label: string; ids: string[] }[] = [
  { label: 'Adopt', ids: ['import', 'analysis', 'baseline'] },
  { label: 'Change', ids: ['changes'] },
];
const PHASES: { label: string; ids: string[] }[] = [
  { label: 'Plan', ids: ['requirements', 'direction', 'risk', 'plan', 'stories', 'spec'] },
  { label: 'Design', ids: ['bootstrap', 'design', 'review'] },
  { label: 'Build', ids: ['foundation', 'waves'] },
  { label: 'Harden', ids: ['hardening', 'docs'] },
  { label: 'Ship', ids: ['publish', 'done'] },
];
// Stages where the factory stops for a human.
const HUMAN_GATES = new Set(['requirements', 'direction', 'plan', 'stories', 'spec', 'review', 'baseline']);

/** Pipeline diagram: the 15 stages as connected nodes, grouped into five phases. */
@Component({
  selector: 'fc-pipeline',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="pipe" role="list" [attr.aria-label]="'Pipeline: ' + summary()">
      @for (ph of phases(); track ph.label) {
        <div class="pipe-phase" [class]="'pipe-phase phase-' + ph.state" [style.flex-grow]="ph.stages.length">
          <div class="pipe-phase-label">{{ ph.label }}</div>
          <div class="pipe-nodes">
            @for (s of ph.stages; track s.id) {
              <button type="button" class="pipe-node" [class]="'pipe-node node-' + s.state" [class.node-selected]="selected() === s.id" role="listitem" [attr.aria-current]="s.state === 'current' ? 'step' : null" [attr.aria-pressed]="selected() === s.id" [title]="s.label + ' - ' + word(s.state) + (s.gate ? ' (human approval)' : '')" (click)="select.emit(s.id)">
                <span class="pipe-dot" aria-hidden="true">{{ s.state === 'done' ? '✓' : s.n }}</span>
                <span class="pipe-label">{{ soft(s.label) }}</span>
                @if (s.gate) {
                  <span class="pipe-gate" aria-hidden="true">approval</span>
                }
                <span class="sr-only">{{ word(s.state) }}</span>
              </button>
            }
          </div>
        </div>
      }
    </div>
  `,
})
export class PipelineDiagram {
  readonly stages = input.required<Stage[]>();
  readonly selected = input<string | null>(null);
  readonly select = output<string>();
  readonly summary = computed(() => {
    const st = this.stages();
    return `${st.filter((s) => s.state === 'done').length} of ${st.length} stages complete`;
  });
  readonly phases = computed(() => {
    const all = this.stages();
    return (all.some((s) => s.id === 'import') ? BROWNFIELD_PHASES : PHASES).map((ph) => {
      const stages = all
        .map((s, i) => ({ ...s, n: i + 1, gate: HUMAN_GATES.has(s.id) }))
        .filter((s) => ph.ids.includes(s.id));
      const state = stages.every((s) => s.state === 'done') ? 'done' : stages.some((s) => s.state !== 'todo') ? 'current' : 'todo';
      return { label: ph.label, stages, state };
    });
  });
  word = stateWord;
  /** Soft hyphens in the long stage names, so a narrow column breaks them as "Require-ments", never mid-letter. */
  soft = (label: string) => label.replace(/^(Require)(ments)/, '$1­$2').replace(/^(Specifi)(cation)/, '$1­$2').replace(/^(Boot)(strap)/, '$1­$2').replace(/^(Founda)(tion)/, '$1­$2').replace(/(valid)(ation)/, '$1­$2');
}

const ENVS = [
  { id: 'dev', name: 'Dev', role: 'Built once per wave' },
  { id: 'qa', name: 'QA', role: 'Automated verification' },
  { id: 'uat', name: 'UAT', role: 'Product acceptance' },
  { id: 'prod', name: 'Prod', role: 'Live' },
];
const GATES = ['Code review', 'QA suite green', 'PM acceptance'];
const GATE_HELP = [
  'The reviewer agent must approve the pull request. Changes requested send it back to the developer.',
  'Every automated test must pass in the QA environment. A single red test blocks promotion.',
  'The product manager agent accepts the feature in UAT. A rejection sends it back to development.',
];

/** Promotion diagram: the same build artifact moving dev → qa → uat → prod through its three gates. */
@Component({
  selector: 'fc-promotion',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="promo" role="list" aria-label="Promotion path through environments">
      @for (e of envs(); track e.id; let i = $index) {
        @if (i > 0) {
          <div class="promo-gate" [class]="'promo-gate gate-' + e.gate" [title]="gateHelp[i - 1]" aria-hidden="true">
            <span class="promo-gate-label">{{ gates[i - 1] }}</span>
            <span class="promo-line"></span>
          </div>
        }
        <div class="promo-env" [class.reached]="e.reached" [class.frontier]="e.frontier" role="listitem">
          <strong>{{ e.name }}</strong>
          <span>{{ e.reached ? '✓ Deployed' : 'Not deployed' }}</span>
          <small>{{ e.role }}</small>
          @if (e.reached && e.access; as a) {
            @if (a.fixed.live) {
              <a class="promo-open" [href]="a.fixed.url" target="_blank" rel="noopener" [title]="'Open ' + e.name + ' at its fixed address'">Open ↗</a>
              <code class="promo-addr">{{ host(a.fixed.url) }}</code>
            } @else {
              <button type="button" class="promo-open" (click)="openDirect.emit(e.id)" [disabled]="!!opening()" [title]="'Open ' + e.name + ' through a direct tunnel'">
                {{ opening() === e.id ? 'Starting…' : 'Open ↗' }}
              </button>
            }
          }
        </div>
      }
    </div>
  `,
})
export class PromotionDiagram {
  readonly reached = input.required<string[]>();
  /** live links per environment (docs/decisions/0005); null hides the Open actions */
  readonly access = input<EnvAccess[] | null>(null);
  /** the environment whose direct tunnel is starting */
  readonly opening = input<string | null>(null);
  readonly openDirect = output<string>();
  protected host = (url: string) => url.replace(/^https?:\/\//, '');
  protected readonly gates = GATES;
  protected readonly gateHelp = GATE_HELP;
  readonly envs = computed(() => {
    const r = this.reached();
    return ENVS.map((e, i) => {
      const here = r.includes(e.id);
      const prev = i > 0 && r.includes(ENVS[i - 1].id);
      return {
        ...e,
        reached: here,
        access: this.access()?.find((a) => a.env === e.id) ?? null,
        // the furthest environment reached is where the artifact currently sits
        frontier: here && !(ENVS[i + 1] && r.includes(ENVS[i + 1].id)),
        gate: here ? 'passed' : prev ? 'active' : 'todo',
      };
    });
  });
}
