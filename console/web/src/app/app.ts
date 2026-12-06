import { ChangeDetectionStrategy, Component, computed, effect, DestroyRef, ElementRef, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { projectHealth, RUN_STATUS, Store } from './api';

type PaletteItem = { kind: string; label: string; hint: string; link: string; params: Record<string, string> };
type Theme = 'dark' | 'light';
const THEME_KEY = 'factory-console-theme';

function savedTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

/** Workbench frame: title bar with breadcrumb, activity bar, content, status bar. */
@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)' },
  template: `
    <header class="titlebar">
      <a class="brand" routerLink="/">
        <!-- The Forgeline mark (docs/brand): five ink bars forming an F, the blue dot beside the middle bar. -->
        <svg class="brand-mark" viewBox="212 212 600 600" aria-hidden="true">
          <g class="brand-f">
            <rect x="244" y="215" width="537" height="92" rx="26" />
            <rect x="244" y="341" width="204" height="92" rx="26" />
            <rect x="244" y="466" width="383" height="92" rx="26" />
            <rect x="244" y="591" width="204" height="92" rx="26" />
            <rect x="244" y="717" width="204" height="92" rx="26" />
          </g>
          <circle class="brand-spark" cx="719" cy="511.5" r="51" />
        </svg>
        <span class="brand-name">Forgeline</span>
      </a>
      <nav class="crumbs" aria-label="Breadcrumb">
        @for (c of crumbs(); track c.link; let last = $last) {
          <span class="crumb-sep" aria-hidden="true">/</span>
          @if (last) {
            <span class="crumb-here" aria-current="page">{{ c.label }}</span>
          } @else {
            <a [routerLink]="c.link">{{ c.label }}</a>
          }
        }
      </nav>
      <button type="button" class="jump" (click)="openPalette()" aria-haspopup="dialog">
        <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14" /></svg>
        Go to project, run or action
        <kbd>Ctrl K</kbd>
      </button>
      <a class="btn btn-primary btn-small" routerLink="/new">+ New run</a>
    </header>

    @if (paletteOpen()) {
      <div class="scrim" (click)="paletteOpen.set(false)"></div>
      <div class="palette" role="dialog" aria-modal="true" aria-label="Go to">
        <input
          #paletteInput
          type="text"
          placeholder="Type a project, run or action…"
          aria-label="Search"
          [value]="query()"
          (input)="query.set($any($event.target).value); cursor.set(0)"
          (keydown.arrowdown)="move(1); $event.preventDefault()"
          (keydown.arrowup)="move(-1); $event.preventDefault()"
          (keydown.enter)="go(results()[cursor()])"
        />
        <ul role="listbox">
          @for (r of results(); track r.link + r.label; let i = $index) {
            <li role="option" [attr.aria-selected]="i === cursor()" [class.on]="i === cursor()" (mouseenter)="cursor.set(i)" (click)="go(r)">
              <span class="palette-kind">{{ r.kind }}</span>
              <span class="palette-label">{{ r.label }}</span>
              <span class="palette-hint">{{ r.hint }}</span>
            </li>
          } @empty {
            <li class="palette-empty">Nothing matches "{{ query() }}"</li>
          }
        </ul>
        <div class="palette-foot"><kbd>↑</kbd><kbd>↓</kbd> to move <kbd>Enter</kbd> to open <kbd>Esc</kbd> to close</div>
      </div>
    }

    <nav class="activitybar" aria-label="Main">
      <a routerLink="/" [class.active]="section() === 'portfolio'" title="Portfolio" aria-label="Portfolio">
        <svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="7" height="7" rx="1" /><rect x="13.5" y="3.5" width="7" height="7" rx="1" /><rect x="3.5" y="13.5" width="7" height="7" rx="1" /><rect x="13.5" y="13.5" width="7" height="7" rx="1" /></svg>
      </a>
      <a routerLink="/runs" routerLinkActive="active" title="Runs" aria-label="Runs">
        <svg viewBox="0 0 24 24"><path d="M7 4.5v15l12-7.5z" /></svg>
        @if (store.needsYou().length; as n) {
          <span class="badge" [attr.aria-label]="n + ' waiting for you'">{{ n }}</span>
        }
      </a>
      <a routerLink="/setup" routerLinkActive="active" title="Setup" aria-label="Setup">
        <!-- settings sliders: distinct from the sun of the theme button below -->
        <svg viewBox="0 0 24 24"><path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1" /><circle cx="15" cy="6" r="2" /><circle cx="9" cy="12" r="2" /><circle cx="17" cy="18" r="2" /></svg>
        @if (store.setupAttention(); as n) {
          <span class="badge" [attr.aria-label]="n + ' setup items need attention'">{{ n }}</span>
        }
      </a>
      <span class="spacer"></span>
      <button type="button" (click)="toggleTheme()" [title]="themeLabel()" [attr.aria-label]="themeLabel()">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4" /><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4" /></svg>
      </button>
    </nav>

    <main class="page">
      @if (store.serverStale(); as why) {
        <p class="banner banner-warning stale-banner" role="alert">
          <strong>Restart the Console server:</strong> {{ why }}, so some buttons will not work.
          Close the start.cmd window and run <code>console/start.cmd</code> again. A restart stops runs in progress, so wait until they are at a stop.
        </p>
      }
      <router-outlet />
    </main>

    <footer class="statusbar">
      <span class="status-item" [class.status-bad]="store.loaded() && !store.connected()" role="status">
        {{ store.connected() ? '● Live' : store.loaded() ? '✕ Server offline' : '○ Connecting' }}
      </span>
      <span class="status-item">{{ activeRuns() }} active runs</span>
      <a class="status-item" routerLink="/runs" [class.status-warn]="store.needsYou().length">{{ store.needsYou().length }} waiting for you</a>
      <span class="status-item">{{ openBugs() }} open bugs</span>
    </footer>
  `,
})
export class App {
  protected readonly store = inject(Store);
  private readonly router = inject(Router);

  protected readonly theme = signal<Theme>(savedTheme());
  protected readonly themeLabel = computed(() => `Switch to ${this.theme() === 'dark' ? 'light' : 'dark'} theme`);
  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map((e) => (e as NavigationEnd).urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );
  private readonly segments = computed(() => this.url().split('?')[0].split('/').filter(Boolean).map(decodeURIComponent));
  protected readonly section = computed(() => (this.segments()[0] === 'runs' ? 'runs' : this.segments()[0] === 'new' ? 'new' : 'portfolio'));

  protected readonly activeRuns = computed(() => this.store.runs().filter((r) => r.status === 'running' || r.status === 'working' || r.status === 'needs_input').length);
  protected readonly openBugs = computed(() => this.store.projects().reduce((n, p) => n + p.openBugs.length, 0));

  protected readonly crumbs = computed(() => {
    const [kind, id, sub] = this.segments();
    const out = [{ label: 'Portfolio', link: '/' }];
    if (kind === 'projects' && id) out.push({ label: id, link: `/projects/${id}` });
    if (kind === 'projects' && id && sub === 'board') out.push({ label: 'Kanban board', link: `/projects/${id}/board` });
    if (kind === 'projects' && id && sub === 'graph') out.push({ label: 'Knowledge graph', link: `/projects/${id}/graph` });
    if (kind === 'tasks' && id) out.push({ label: `Task set ${id}`, link: `/tasks/${id}` });
    if (kind === 'runs') {
      out.push({ label: 'Runs', link: '/runs' });
      if (id) out.push({ label: this.store.runs().find((r) => r.id === id)?.title ?? 'Run', link: `/runs/${id}` });
    }
    if (kind === 'new') out.push({ label: 'Start a run', link: '/new' });
    if (kind === 'setup') out.push({ label: 'Setup', link: '/setup' });
    return out;
  });

  constructor() {
    // The Setup badge: how many required tools or recommended integrations are missing.
    void this.store.setup().catch(() => {});
    void this.store.checkServer();
    const serverCheck = setInterval(() => void this.store.checkServer(), 60_000);
    inject(DestroyRef).onDestroy(() => clearInterval(serverCheck));
    effect(() => {
      document.documentElement.dataset['theme'] = this.theme();
      try {
        localStorage.setItem(THEME_KEY, this.theme());
      } catch {
        /* storage blocked: the choice just does not persist */
      }
    });
  }

  // ---- command palette (Ctrl+K) ----
  protected readonly paletteOpen = signal(false);
  protected readonly query = signal('');
  protected readonly cursor = signal(0);
  private readonly paletteInput = viewChild<ElementRef<HTMLInputElement>>('paletteInput');
  private readonly focusPalette = effect(() => this.paletteInput()?.nativeElement.focus());

  protected readonly results = computed(() => {
    const runs = this.store.runs();
    const items: PaletteItem[] = [
      { kind: 'Action', label: 'Start a new project', hint: 'Build from an idea', link: '/new', params: {} },
      { kind: 'Action', label: 'Setup', hint: 'Tools and integrations: what is missing', link: '/setup', params: {} },
      { kind: 'Action', label: 'Portfolio', hint: 'All projects', link: '/', params: {} },
      { kind: 'Action', label: 'Runs', hint: 'Every console session', link: '/runs', params: {} },
      ...this.store.projects().flatMap((p): PaletteItem[] => [
        { kind: 'Project', label: p.name, hint: `${projectHealth(p, runs).label} · ${p.currentStage}`, link: `/projects/${p.name}`, params: {} },
        { kind: 'Board', label: `${p.name} Kanban board`, hint: 'Work items by column', link: `/projects/${p.name}/board`, params: {} },
        { kind: 'Graph', label: `${p.name} knowledge graph`, hint: 'Files, imports, tests, requirements', link: `/projects/${p.name}/graph`, params: {} },
        ...(p.finished ? [] : [{ kind: 'Action', label: `Resume ${p.name}`, hint: 'Continue the build', link: '/new', params: { mode: 'resume', project: p.name } }]),
        { kind: 'Action', label: `Change request for ${p.name}`, hint: 'Add scope', link: '/new', params: { mode: 'change', project: p.name } },
      ]),
      ...runs.slice(0, 20).map((r) => ({ kind: 'Run', label: r.title, hint: RUN_STATUS[r.status].label, link: `/runs/${r.id}`, params: {} })),
    ];
    const q = this.query().trim().toLowerCase();
    return (q ? items.filter((i) => `${i.kind} ${i.label} ${i.hint}`.toLowerCase().includes(q)) : items).slice(0, 12);
  });

  protected openPalette() {
    this.query.set('');
    this.cursor.set(0);
    this.paletteOpen.set(true);
  }
  protected move(by: number) {
    const n = this.results().length;
    if (n) this.cursor.update((c) => (c + by + n) % n);
  }
  protected go(r: { link: string; params: Record<string, string> } | undefined) {
    if (!r) return;
    this.paletteOpen.set(false);
    void this.router.navigate([r.link], { queryParams: r.params });
  }
  protected onKey(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      this.paletteOpen() ? this.paletteOpen.set(false) : this.openPalette();
    } else if (e.key === 'Escape' && this.paletteOpen()) {
      this.paletteOpen.set(false);
    }
  }

  protected toggleTheme() {
    this.theme.update((t) => (t === 'dark' ? 'light' : 'dark'));
  }
}
