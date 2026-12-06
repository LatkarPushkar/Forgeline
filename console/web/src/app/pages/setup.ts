import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { InstallJob, Installable, ServiceInfo, ServicesReport, SetupField, SetupInfo, SetupLevel, SetupTest, Store, UpdateReport, UpdateState } from '../api';
import { AgoPipe } from '../ui';

type Integration = SetupInfo['integrations'][number];
type InstallItem = Installable & { id: string; name: string };

const STEP_ICON: Record<InstallJob['steps'][number]['state'], string> = { pending: '·', running: '…', done: '✓', skipped: '✓', failed: '✗' };

const STATE_LABEL: Record<Integration['state'], { label: string; tone: string }> = {
  ok: { label: 'Configured', tone: 'good' },
  inherited: { label: 'Using Jira credentials', tone: 'good' },
  defaults: { label: 'Using defaults', tone: 'good' },
  partial: { label: 'Incomplete', tone: 'warning' },
  missing: { label: 'Not configured', tone: 'muted' },
};
const LEVEL_LABEL: Record<SetupLevel, string> = { required: 'Required', recommended: 'Recommended', optional: 'Optional' };

/**
 * Everything the factory needs on this machine: tools, integrations and their settings,
 * what is missing, and Save / Test for each. Settings live in .claude/<id>/config.local.ps1.
 */
@Component({
  selector: 'fc-setup',
  imports: [AgoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page-title-row">
      <h1><span class="tech-eyebrow">setup://this-machine</span>Setup</h1>
      <span class="spacer"></span>
      <button class="btn btn-small" type="button" (click)="load()" [disabled]="loading()">{{ loading() ? 'Checking…' : 'Check again' }}</button>
    </div>
    <p class="muted small">
      What the factory needs on this machine, and what is missing. Settings are saved to each integration's
      <code>config.local.ps1</code> under <code>.claude/</code>, which is never committed. Optional integrations can also be
      skipped per run by replying with their skip phrase at the pre-flight.
    </p>

    @if (error(); as e) {
      <p class="banner banner-critical" role="alert">{{ e }}</p>
    }

    @if (info(); as s) {
      <dl class="readout" aria-label="Setup summary">
        <div><dt>Required tools missing</dt><dd [class.bad]="summary().reqMissing">{{ summary().reqMissing }}</dd></div>
        <div><dt>Recommended not set up</dt><dd [class.warn]="summary().recMissing">{{ summary().recMissing }}</dd></div>
        <div><dt>Integrations configured</dt><dd class="good">{{ summary().configured }}<small>/ {{ s.integrations.length }}</small></dd></div>
        <div><dt>Optional not set up</dt><dd>{{ summary().optMissing }}</dd></div>
        <div><dt>Checked</dt><dd class="readout-src">{{ s.checkedAt | ago }}</dd></div>
      </dl>

      @if (summary().needs.length) {
        <section class="card attention" aria-labelledby="needs-h">
          <h2 id="needs-h">Needs attention</h2>
          <ul class="setup-needs">
            @for (n of summary().needs; track n.name) {
              <li>
                <span [class]="'tag tag-' + n.level">{{ levelLabel[n.level] }}</span> <strong>{{ n.name }}</strong> <span class="muted">{{ n.why }}</span>
                @if (n.item; as it) {
                  <button class="btn btn-primary btn-small setup-install-btn" type="button" (click)="install(it)" [disabled]="!!installing()">Install</button>
                }
              </li>
            }
          </ul>
        </section>
      }

      @if (job(); as j) {
        <section class="card setup-job" [class.setup-job-bad]="j.state === 'failed'" aria-labelledby="job-h" aria-live="polite">
          <header class="setup-head">
            <h2 id="job-h">
              @if (j.state === 'running') {<span class="live-dots" aria-hidden="true"><i></i><i></i><i></i></span>}
              {{ jobTitle(j) }} {{ nameOf(j.id) }}
            </h2>
            <span class="spacer"></span>
            @if (j.state !== 'running') {<button class="btn btn-small" type="button" (click)="job.set(null)">Close</button>}
          </header>
          <ul class="setup-steps">
            @for (st of j.steps; track $index) {
              <li [class]="'step-' + st.state"><span class="step-icon" aria-hidden="true">{{ stepIcon[st.state] }}</span> {{ st.label }}@if (st.detail) {<span class="muted"> - {{ st.detail }}</span>}</li>
            }
          </ul>
          @if (j.state === 'running') {<p class="muted small">Windows may ask you to allow the installer; answer that prompt on your desktop.</p>}
          @if (j.note && j.state !== 'running') {<p class="small">{{ j.note }}</p>}
          @if (j.log.length) {
            <details [open]="j.state === 'failed'">
              <summary class="small">Output ({{ j.log.length }} lines)</summary>
              <pre class="code setup-out" [class.setup-out-bad]="j.state === 'failed'">{{ logText(j) }}</pre>
            </details>
          }
        </section>
      }

      <div class="setup-section-row">
        <h2 class="section-h">Prerequisites</h2>
        <span class="spacer"></span>
        <span class="muted small">
          @if (updatesChecking()) {<span class="live-dots" aria-hidden="true"><i></i><i></i><i></i></span> Checking for updates…} @else if (updatesError(); as err) {<span class="bad">Update check {{ err }}</span>} @else if (updates()?.checkedAt; as at) {Updates checked {{ at | ago }}} @else {Updates not checked}
        </span>
        <button class="link-btn small" type="button" (click)="loadUpdates(true)" [disabled]="updatesChecking() || !!installing()">Check for updates</button>
      </div>
      <section class="card">
        <table class="setup-table">
          <thead><tr><th>Tool</th><th>Status</th><th>Needed for</th><th>Install</th></tr></thead>
          <tbody>
            @for (p of s.prereqs; track p.id) {
              <tr [class.setup-row-bad]="!p.found && p.level === 'required'">
                <td><strong>{{ p.name }}</strong> <span [class]="'tag tag-' + p.level">{{ levelLabel[p.level] }}</span></td>
                <td>
                  <span class="led" [class.led-good]="p.found" [class.led-bad]="!p.found && p.level === 'required'" aria-hidden="true"></span>
                  @if (p.found) {<code class="setup-ver">{{ p.version }}</code>} @else {<span [class.bad]="p.level === 'required'">Not found</span>}
                </td>
                <td class="muted">{{ p.neededFor }}</td>
                <td class="setup-install-cell">
                  @if (!p.found && p.installable) {
                    <button class="btn btn-primary btn-small" type="button" (click)="install(p)" [disabled]="!!installing()">{{ installing() === p.id ? 'Installing…' : 'Install' }}</button>
                  } @else if (p.found && p.updatable) {
                    @switch (upd(p.id)?.status) {
                      @case ('available') {
                        <button class="btn btn-small" type="button" (click)="install(p, 'update')" [disabled]="!!installing()">{{ installing() === p.id ? 'Updating…' : 'Update' }}</button>
                        @if (upd(p.id)?.latest; as v) {<span class="muted small setup-upd-ver">to {{ v }}</span>}
                      }
                      @case ('current') {<span class="good small">✓ Up to date</span>}
                      @case ('unmanaged') {<span class="muted small" title="winget did not install it, so it cannot update it. Update it the way you installed it.">Installed outside winget</span>}
                      @default {
                        @if (updatesChecking()) {
                          <span class="muted small">Checking…</span>
                        } @else if (updatesError() || upd(p.id)?.status === 'unknown') {
                          <!-- the check failed or could not tell: offer it anyway; winget says if there is nothing to do -->
                          <button class="btn btn-small" type="button" (click)="install(p, 'update')" [disabled]="!!installing()">{{ installing() === p.id ? 'Updating…' : 'Update' }}</button>
                          <span class="muted small setup-upd-ver" title="Could not ask winget or npm whether a newer version exists">not checked</span>
                        }
                      }
                    }
                  } @else if (!p.installable) {
                    <span class="muted small">{{ p.install }}</span>
                  }
                  @if (!p.found && p.installable) {<code class="setup-cmd">{{ p.install }}</code>}
                </td>
              </tr>
            }
          </tbody>
        </table>
      </section>

      <div class="setup-section-row">
        <h2 class="section-h">Services</h2>
        <span class="spacer"></span>
        <span class="muted small">
          @if (servicesChecking()) {<span class="live-dots" aria-hidden="true"><i></i><i></i><i></i></span> Checking services…} @else if (servicesError(); as err) {<span class="bad">Service check {{ err }}</span>} @else if (services()?.checkedAt; as at) {Checked {{ at | ago }}}
        </span>
        <button class="link-btn small" type="button" (click)="loadServices(true)" [disabled]="servicesChecking()">Check again</button>
      </div>
      <p class="muted small">What has to be running while the factory works. The cluster states come from <code>cicd.ps1</code>.</p>
      <div class="setup-grid">
        @for (v of services()?.services ?? []; track v.id) {
          <article class="card setup-card">
            <header class="setup-head">
              <h3>{{ v.name }}</h3>
              <span [class]="'tag tag-' + v.level">{{ levelLabel[v.level] }}</span>
              <span class="spacer"></span>
              <span [class]="'pill tone-' + serviceTone(v)">{{ servicesChecking() ? 'Checking…' : serviceLabel[v.state] }}</span>
            </header>
            <p class="muted small">{{ v.purpose }}</p>
            <p class="small"><span class="led" [class.led-good]="v.state === 'up'" [class.led-bad]="v.state === 'down' && v.level !== 'optional'" aria-hidden="true"></span> {{ v.detail }}</p>
            @if (v.state !== 'up' && (!v.installable || !v.startable) && v.howToStart) {<p class="small setup-howto">{{ v.howToStart }}</p>}
            <div class="setup-actions">
              @if (v.state !== 'up' && v.installable && v.startable) {
                <button class="btn btn-primary btn-small" type="button" (click)="install(v)" [disabled]="!!installing() || servicesChecking()">{{ installing() === v.id ? 'Starting…' : v.installVerb }}</button>
              }
              @if (v.url) {<a class="btn btn-small" [href]="v.url" target="_blank" rel="noopener">Open</a>}
              <span class="muted small">Details: <code>{{ v.docs }}</code></span>
            </div>
          </article>
        } @empty {
          <p class="muted small">{{ servicesChecking() ? 'Checking the Docker engine, the cluster, the gateway, Unleash and Penpot… (up to a minute)' : 'No answer yet.' }}</p>
        }
      </div>

      <h2 class="section-h">Integrations</h2>
      <div class="setup-grid">
        @for (it of s.integrations; track it.id) {
          <article class="card setup-card" [class.setup-open]="open() === it.id">
            <header class="setup-head">
              <h3>{{ it.name }}</h3>
              <span [class]="'tag tag-' + it.level">{{ levelLabel[it.level] }}</span>
              <span class="spacer"></span>
              <span [class]="'pill tone-' + stateLabel[it.state].tone">{{ stateLabel[it.state].label }}</span>
            </header>
            <p class="muted small">{{ it.purpose }}</p>
            @if (it.missing.length && it.state !== 'inherited') {
              <p class="small setup-missing">Missing: {{ it.missing.join(', ') }}</p>
            }
            @if (it.skip && it.state !== 'ok' && it.state !== 'inherited' && it.state !== 'defaults') {
              <p class="muted small">Not using it? Reply <code>{{ it.skip }}</code> at the pre-flight.</p>
            }
            @if (it.lastTest; as t) {
              <p class="small"><span [class]="'pill tone-' + verdictTone(t)">Test {{ verdictLabel(t) }}</span> <span class="muted">{{ t.at | ago }}</span></p>
            }
            <div class="setup-actions">
              <button class="btn btn-small" type="button" (click)="toggle(it.id)" [attr.aria-expanded]="open() === it.id">{{ open() === it.id ? 'Close' : 'Configure' }}</button>
              @if (it.testable) {
                <button class="btn btn-small" type="button" (click)="test(it.id)" [disabled]="busy() === it.id">{{ busy() === it.id ? 'Testing…' : 'Test' }}</button>
              }
            </div>

            @if (open() === it.id) {
              <form class="setup-form" (submit)="$event.preventDefault(); save(it)">
                @for (f of it.fields; track f.key) {
                  <label class="field">
                    <span>{{ f.label }} @if (f.required) {<span class="req" aria-label="required">*</span>} <code class="muted setup-key">{{ f.key }}</code></span>
                    <input
                      [type]="f.secret ? 'password' : 'text'"
                      autocomplete="off"
                      [value]="draftOf(it.id, f)"
                      [placeholder]="f.secret && f.set ? (f.display + ' (leave empty to keep)') : (f.placeholder ?? '')"
                      (input)="setDraft(it.id, f.key, $any($event.target).value)"
                    />
                    @if (f.hint) {<small class="muted">{{ f.hint }}</small>}
                    @if (f.set && !f.required) {
                      <button type="button" class="link-btn small" (click)="clear(it, f)">Remove this setting</button>
                    }
                  </label>
                }
                @if (it.testNote) {<p class="muted small">{{ it.testNote }}</p>}
                <p class="muted small">Saved to <code>{{ it.file }}</code>. Details: <code>{{ it.docs }}</code></p>
                <div class="setup-actions">
                  <button class="btn btn-primary btn-small" type="submit" [disabled]="busy() === it.id || !dirty(it.id)">Save</button>
                  @if (it.testable) {
                    <button class="btn btn-small" type="button" (click)="saveAndTest(it)" [disabled]="busy() === it.id">{{ dirty(it.id) ? 'Save and test' : 'Test' }}</button>
                  }
                  @if (saved() === it.id) {<span class="good small" role="status">Saved</span>}
                </div>
              </form>
            }
            @if (output()[it.id]; as t) {
              <pre class="code setup-out" [class.setup-out-bad]="t.verdict === 'fail'">{{ t.output || '(no output)' }}</pre>
            }
          </article>
        }
      </div>

      <h2 class="section-h">Tooling</h2>
      <div class="setup-grid">
        @for (t of s.tools; track t.id) {
          <article class="card setup-card">
            <header class="setup-head">
              <h3>{{ t.name }}</h3>
              <span [class]="'tag tag-' + t.level">{{ levelLabel[t.level] }}</span>
              <span class="spacer"></span>
              @if (t.present !== null) {
                <span [class]="'pill tone-' + (t.present ? 'good' : 'muted')">{{ t.kind === 'server' ? (t.present ? 'Running' : 'Not running') : t.present ? 'Installed' : 'Not installed' }}</span>
              } @else if (t.lastTest; as r) {
                <span [class]="'pill tone-' + verdictTone(r)">{{ verdictLabel(r) }}</span>
              } @else {
                <span class="pill tone-muted">Not checked</span>
              }
            </header>
            <p class="muted small">{{ t.purpose }}</p>
            @if (t.present === false || t.lastTest?.verdict === 'fail' || t.lastTest?.verdict === 'warn') {
              <p class="small">{{ t.installVerb }}: <code class="setup-cmd">{{ t.install }}</code></p>
            }
            <div class="setup-actions">
              @if (t.installable && t.present !== true && t.lastTest?.verdict !== 'pass') {
                <button class="btn btn-primary btn-small" type="button" (click)="install(t)" [disabled]="!!installing()">{{ installing() === t.id ? (t.installVerb === 'Start' ? 'Starting…' : 'Installing…') : t.installVerb }}</button>
              } @else if (t.updatable && upd(t.id)?.status === 'available') {
                <button class="btn btn-small" type="button" (click)="install(t, 'update')" [disabled]="!!installing()">{{ installing() === t.id ? 'Updating…' : 'Update' }}</button>
              }
              @if (t.kind === 'server' && t.present && t.url) {
                <a class="btn btn-small" [href]="t.url" target="_blank" rel="noopener">Open</a>
              }
              @if (t.testable) {
                <button class="btn btn-small" type="button" (click)="test(t.id)" [disabled]="busy() === t.id">{{ busy() === t.id ? 'Checking…' : 'Check' }}</button>
              } @else if (t.kind === 'server') {
                <button class="btn btn-small" type="button" (click)="load()" [disabled]="loading()">{{ loading() ? 'Checking…' : 'Check' }}</button>
              }
              <span class="muted small">Details: <code>{{ t.docs }}</code></span>
            </div>
            @if (output()[t.id]; as r) {
              <pre class="code setup-out" [class.setup-out-bad]="r.verdict === 'fail'">{{ r.output || '(no output)' }}</pre>
            }
          </article>
        }
      </div>
    } @else if (!error()) {
      <p class="muted">Checking this machine…</p>
    }
  `,
})
export class Setup {
  private readonly store = inject(Store);
  protected readonly stateLabel = STATE_LABEL;
  protected readonly levelLabel = LEVEL_LABEL;

  protected readonly info = signal<SetupInfo | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly loading = signal(false);
  protected readonly open = signal<string | null>(null);
  protected readonly busy = signal<string | null>(null);
  protected readonly saved = signal<string | null>(null);
  /** typed but not yet saved, per integration: key -> value (null = remove) */
  private readonly drafts = signal<Record<string, Record<string, string | null>>>({});
  protected readonly output = signal<Record<string, SetupTest>>({});

  protected readonly stepIcon = STEP_ICON;
  /** the install being shown (running, or finished and not yet closed) */
  protected readonly job = signal<InstallJob | null>(null);
  /** which installed tools have a newer version (slow: winget asks per package, so loaded after the page) */
  protected readonly updates = signal<UpdateReport | null>(null);
  protected readonly updatesChecking = signal(false);
  protected readonly updatesError = signal<string | null>(null);
  /** what has to be running (slow: asks cicd.ps1, so loaded after the page) */
  protected readonly services = signal<ServicesReport | null>(null);
  protected readonly servicesChecking = signal(false);
  protected readonly servicesError = signal<string | null>(null);
  protected readonly serviceLabel: Record<ServiceInfo['state'], string> = { up: 'Running', down: 'Not running', unknown: 'Unknown' };
  protected serviceTone = (v: ServiceInfo) =>
    this.servicesChecking() ? 'muted' : v.state === 'up' ? 'good' : v.state === 'down' && v.level !== 'optional' ? 'warning' : 'muted';

  protected async loadServices(refresh = false) {
    this.servicesChecking.set(true);
    this.servicesError.set(null);
    try {
      this.services.set(await this.store.setupServices(refresh));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.servicesError.set(msg === 'Not found' ? 'needs a Console restart' : `failed: ${msg}`);
      void this.store.checkServer();
    } finally {
      this.servicesChecking.set(false);
    }
  }
  protected upd = (id: string): UpdateState | undefined => this.updates()?.items[id];

  /** refresh: ask winget/npm now (the button). Otherwise only fetch the last answer the server has. */
  protected async loadUpdates(refresh = false) {
    if (refresh) this.updatesChecking.set(true);
    this.updatesError.set(null);
    try {
      this.updates.set(await this.store.setupUpdates(refresh));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.updatesError.set(msg === 'Not found' ? 'needs a Console restart' : `failed: ${msg}`);
      void this.store.checkServer();
    } finally {
      this.updatesChecking.set(false);
    }
  }
  protected readonly installing = computed(() => (this.job()?.state === 'running' ? this.job()!.id : null));
  private poll: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.poll && clearTimeout(this.poll));
    void this.loadUpdates();
    void this.loadServices();
    void this.load().then(() => {
      // An install started before this page was opened is still running on the server: follow it.
      const s = this.info();
      const running = s && [...s.prereqs, ...s.tools, ...(this.services()?.services ?? [])].find((x) => x.installJob?.state === 'running');
      if (running) { this.job.set(running.installJob); this.follow(running.id); }
    });
  }

  protected logText = (j: InstallJob) => j.log.join('\n');

  protected nameOf(id: string) {
    const s = this.info();
    return (s && [...s.prereqs, ...s.tools, ...(this.services()?.services ?? [])].find((x) => x.id === id)?.name) ?? id;
  }

  protected jobTitle(j: InstallJob) {
    const s = this.info();
    const start = j.mode === 'install' && [...(s?.tools ?? []), ...(this.services()?.services ?? [])].find((t) => t.id === j.id)?.installVerb === 'Start';
    const [ing, ed, word] = j.mode === 'update' ? ['Updating', 'Updated', 'Update'] : start ? ['Starting', 'Started', 'Start'] : ['Installing', 'Installed', 'Install'];
    if (j.state === 'running') return ing;
    if (j.state === 'done') return ed;
    return `${word} finished with errors:`;
  }

  protected async install(it: InstallItem, mode: 'install' | 'update' = 'install') {
    const upd = mode === 'update';
    const steps = (upd ? it.updateSteps : it.installSteps).map((x) => `  - ${x}`).join('\n');
    const ok = confirm(
      `${upd ? 'Update' : it.installVerb} ${it.name}?\n\nThis runs on this machine:\n${steps}\n\n` +
        (upd
          ? `If it is already the latest version, nothing changes. Updating a tool a run is using (Node.js, Docker, Claude Code) can interrupt that run. `
          : `Steps already done are skipped. `) +
        (steps.includes('winget') ? `winget accepts the package's license agreement, and Windows may ask you to allow the installer.` : ''),
    );
    if (!ok) return;
    this.error.set(null);
    try {
      this.job.set(await this.store.installSetup(it.id, mode));
      this.follow(it.id);
    } catch (e) {
      this.error.set(`${it.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private follow(id: string) {
    if (this.poll) clearTimeout(this.poll);
    this.poll = setTimeout(async () => {
      try {
        const j = await this.store.installStatus(id);
        if (j) this.job.set(j);
        if (j?.state === 'running') return this.follow(id);
        await this.load();
        void this.loadUpdates();
        void this.loadServices(true);
      } catch {
        this.follow(id);
      }
    }, 1200);
  }

  protected async load() {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.info.set(await this.store.setup());
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // A Console server started before Setup existed has no /api/setup route.
      this.error.set(
        msg === 'Not found'
          ? 'The Console server is running older code that has no Setup yet. Restart it (close the start.cmd window, then run console/start.cmd again) to load this page. Restarting stops any run in progress, so wait until runs are at a stop.'
          : msg,
      );
    } finally {
      this.loading.set(false);
    }
  }

  protected readonly summary = computed(() => {
    const s = this.info();
    if (!s) return { reqMissing: 0, recMissing: 0, optMissing: 0, configured: 0, needs: [] as { name: string; level: SetupLevel; why: string; item?: InstallItem }[] };
    const needs: { name: string; level: SetupLevel; why: string; item?: InstallItem }[] = [];
    for (const p of s.prereqs) if (!p.found && p.level !== 'optional') needs.push({ name: p.name, level: p.level, why: p.installable ? 'not found.' : `not found. ${p.install}`, item: p.installable ? p : undefined });
    for (const i of s.integrations) {
      if (i.level === 'optional' || i.state === 'ok' || i.state === 'inherited' || i.state === 'defaults') continue;
      needs.push({ name: i.name, level: i.level, why: i.state === 'partial' ? `missing ${i.missing.join(', ')}` : 'not configured' });
    }
    const notSet = (i: SetupInfo['integrations'][number]) => i.state === 'missing' || i.state === 'partial';
    return {
      reqMissing: s.prereqs.filter((p) => p.level === 'required' && !p.found).length,
      recMissing:
        s.prereqs.filter((p) => p.level === 'recommended' && !p.found).length + s.integrations.filter((i) => i.level === 'recommended' && notSet(i)).length,
      optMissing: s.integrations.filter((i) => i.level === 'optional' && notSet(i)).length,
      configured: s.integrations.filter((i) => i.state === 'ok' || i.state === 'inherited' || i.state === 'defaults').length,
      needs,
    };
  });

  protected toggle(id: string) {
    this.open.set(this.open() === id ? null : id);
    this.saved.set(null);
  }
  protected draftOf(id: string, f: SetupField): string {
    const d = this.drafts()[id];
    if (d && f.key in d) return d[f.key] ?? '';
    return f.secret ? '' : (f.value ?? '');
  }
  protected setDraft(id: string, key: string, value: string) {
    this.saved.set(null);
    this.drafts.update((all) => ({ ...all, [id]: { ...all[id], [key]: value } }));
  }
  protected dirty(id: string) {
    const d = this.drafts()[id];
    const it = this.info()?.integrations.find((i) => i.id === id);
    if (!d || !it) return false;
    return Object.entries(d).some(([k, v]) => {
      const f = it.fields.find((x) => x.key === k);
      if (!f) return false;
      if (v === null) return true;
      return f.secret ? v.trim() !== '' : v.trim() !== (f.value ?? '');
    });
  }
  protected clear(it: Integration, f: SetupField) {
    if (!confirm(`Remove ${f.label} (${f.key}) from ${it.file}?`)) return;
    this.drafts.update((all) => ({ ...all, [it.id]: { ...all[it.id], [f.key]: null } }));
    void this.save(it);
  }

  /** Only what changed is sent; an empty secret box keeps the saved secret. */
  protected async save(it: Integration): Promise<boolean> {
    const d = this.drafts()[it.id] ?? {};
    const values: Record<string, string | null> = {};
    for (const [k, v] of Object.entries(d)) {
      const f = it.fields.find((x) => x.key === k);
      if (!f) continue;
      if (v === null) values[k] = null;
      else if (f.secret) { if (v.trim()) values[k] = v; }
      else if (v.trim() !== (f.value ?? '')) values[k] = v;
    }
    if (!Object.keys(values).length) return true;
    this.busy.set(it.id);
    this.error.set(null);
    try {
      await this.store.saveSetup(it.id, values);
      this.drafts.update((all) => ({ ...all, [it.id]: {} }));
      this.saved.set(it.id);
      await this.load();
      return true;
    } catch (e) {
      this.error.set(`${it.name}: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    } finally {
      this.busy.set(null);
    }
  }
  protected async saveAndTest(it: Integration) {
    if (await this.save(it)) await this.test(it.id);
  }

  protected async test(id: string) {
    this.busy.set(id);
    this.error.set(null);
    try {
      const r = await this.store.testSetup(id);
      this.output.update((o) => ({ ...o, [id]: r }));
      await this.load();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set(null);
    }
  }
  protected verdictTone = (t: SetupTest) => (t.verdict === 'pass' ? 'good' : t.verdict === 'warn' ? 'warning' : 'critical');
  protected verdictLabel = (t: SetupTest) => (t.verdict === 'pass' ? 'passed' : t.verdict === 'warn' ? 'passed with warnings' : 'failed');
}
