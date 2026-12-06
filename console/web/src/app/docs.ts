import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, input, model, SecurityContext, signal, untracked, viewChild } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { marked } from 'marked';
import { Store } from './api';

let diagramSeq = 0;

/** Replace ```mermaid code blocks inside `root` with rendered diagrams. The library loads on first use. */
async function renderMermaid(root: HTMLElement) {
  const blocks = [...root.querySelectorAll<HTMLElement>('code.language-mermaid')];
  if (!blocks.length) return;
  const { default: mermaid } = await import('mermaid');
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: document.documentElement.dataset['theme'] === 'light' ? 'default' : 'dark',
  });
  for (const code of blocks) {
    const pre = code.closest('pre') ?? code;
    if (!pre.isConnected) continue; // the document was swapped while the library loaded
    try {
      const { svg } = await mermaid.render(`fc-diagram-${++diagramSeq}`, code.textContent ?? '');
      const figure = document.createElement('div');
      figure.className = 'diagram';
      figure.innerHTML = svg;
      pre.replaceWith(figure);
    } catch {
      // Leave the source visible; mermaid drops an error node in <body> that we do not want.
      document.getElementById(`dfc-diagram-${diagramSeq}`)?.remove();
      pre.classList.add('diagram-failed');
      pre.title = 'This diagram could not be rendered; showing its source.';
    }
  }
}

/** GitHub-style heading anchor: "Data Model (v2)" -> "data-model-v2". */
const slug = (text: string) => text.trim().toLowerCase().replace(/[^\w\s-]/g, '').replace(/\s+/g, '-');

/** Markdown rendered through Angular's HTML sanitizer, with Mermaid blocks drawn as diagrams. */
@Component({
  selector: 'fc-markdown',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'prose' },
  template: '',
})
export class Markdown {
  readonly src = input<string | null>('');
  constructor() {
    const el = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const sanitizer = inject(DomSanitizer);
    // Links inside a document: "#section" would send the whole console to its home page, and any
    // other link would replace the console. Scroll to in-document targets; open the rest in a new tab.
    el.addEventListener('click', (e) => {
      const a = (e.target as HTMLElement).closest?.('a[href]');
      if (!a || !el.contains(a)) return;
      const href = a.getAttribute('href') ?? '';
      if (href.startsWith('#')) {
        e.preventDefault();
        const id = decodeURIComponent(href.slice(1)).toLowerCase();
        const target = [...el.querySelectorAll('h1,h2,h3,h4,h5,h6')].find((h) => slug(h.textContent ?? '') === id);
        target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener');
      }
    });
    effect(() => {
      const html = marked.parse(this.src() ?? '', { async: false, gfm: true }) as string;
      el.innerHTML = sanitizer.sanitize(SecurityContext.HTML, html) ?? '';
      void renderMermaid(el);
    });
  }
}

const WIDTHS = [
  { id: 'desktop', label: 'Desktop', px: null },
  { id: 'tablet', label: 'Tablet', px: 768 },
  { id: 'phone', label: 'Phone', px: 390 },
] as const;

/** The UX designer's rendered prototype, framed in a sandbox with no access to the console or network. */
@Component({
  selector: 'fc-prototype',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.proto-full]': 'full()', '(document:keydown.escape)': 'resize(() => full.set(false))' },
  template: `
    <div class="proto-bar">
      <div class="seg-group" role="group" aria-label="Preview width">
        @for (w of widths; track w.id) {
          <button type="button" [class.on]="width() === w.id" [attr.aria-pressed]="width() === w.id" (click)="resize(() => width.set(w.id))">{{ w.label }}</button>
        }
      </div>
      <span class="muted small">Rendered from the binding design documents. Approve the look before any UI is built.</span>
      <span class="spacer"></span>
      <button type="button" class="btn btn-small" (click)="restart()" title="Reload the prototype and return to its top">↺ Back to start</button>
      @if (full()) {
        <button type="button" class="btn btn-small btn-primary" (click)="resize(() => full.set(false))">✕ Close full size <kbd>Esc</kbd></button>
      } @else {
        <button type="button" class="btn btn-small" (click)="resize(() => full.set(true))">⤢ Full size</button>
      }
    </div>
    <div class="proto-stage">
      @if (html(); as doc) {
        <iframe #frame class="proto" [srcdoc]="doc" [style.max-width.px]="px()" sandbox="allow-scripts" title="Visual prototype"></iframe>
      } @else {
        <p class="muted proto-wait">{{ error() ?? 'Loading the prototype…' }}</p>
      }
    </div>
  `,
})
export class Prototype {
  readonly project = input.required<string>();
  private readonly sanitizer = inject(DomSanitizer);
  protected readonly widths = WIDTHS;
  protected readonly width = signal<(typeof WIDTHS)[number]['id']>('desktop');
  protected readonly px = computed(() => WIDTHS.find((w) => w.id === this.width())!.px);
  /** fills the window, with its own close button, instead of opening a page there is no way back from */
  protected readonly full = signal(false);
  protected readonly html = signal<SafeHtml | null>(null);
  private doc: SafeHtml | null = null;
  private readonly frame = viewChild<ElementRef<HTMLIFrameElement>>('frame');
  private ready: (() => void) | null = null;

  /**
   * Change the frame's size while keeping the same part of the prototype in view. The prototype
   * (see readPrototype in the API) notes what it is showing when told 'before', and scrolls back
   * to it when told 'after'; the frame's width animates, so 'after' is repeated as it settles.
   */
  protected resize(apply: () => void) {
    const win = this.frame()?.nativeElement.contentWindow;
    if (!win) return apply();
    const go = () => {
      this.ready = null;
      apply();
      for (const ms of [0, 120, 340, 600]) setTimeout(() => win.postMessage('fc-proto:after', '*'), ms);
    };
    this.ready = go;
    win.postMessage('fc-proto:before', '*');
    setTimeout(() => this.ready === go && go(), 200); // a prototype that never answers still resizes
  }

  /** Rebuild the frame from the original document: back to the top, whatever was clicked inside. */
  protected restart() {
    this.html.set(null);
    setTimeout(() => this.html.set(this.doc));
  }
  protected readonly error = signal<string | null>(null);

  constructor() {
    const store = inject(Store);
    const onMessage = (e: MessageEvent) => {
      if (e.source === this.frame()?.nativeElement.contentWindow && e.data === 'fc-proto:ready') this.ready?.();
    };
    window.addEventListener('message', onMessage);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('message', onMessage));
    effect(() => {
      const name = this.project();
      untracked(() => {
        this.html.set(null);
        this.error.set(null);
        // Agent-written HTML is trusted only as far as the frame goes: sandboxed (opaque origin, scripts
        // only) and carrying the no-network content policy the API injects into the page.
        store.prototype(name).then(
          (doc) => {
            if (this.project() !== name) return;
            this.doc = this.sanitizer.bypassSecurityTrustHtml(doc);
            this.html.set(this.doc);
          },
          (e: Error) => this.project() === name && this.error.set(e.message),
        );
      });
    });
  }
}

export const PROTOTYPE = '__prototype__';

/** Tabbed reader for a project's documents, with the visual prototype as the first tab when there is one. */
@Component({
  selector: 'fc-doc-viewer',
  imports: [Markdown, Prototype],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="doc-tabs" role="tablist">
      @if (prototype()) {
        <button type="button" role="tab" class="tab" [class.on]="open() === proto" [attr.aria-selected]="open() === proto" (click)="open.set(proto)">▶ Live prototype</button>
      }
      @for (d of docs(); track d.path) {
        <button type="button" role="tab" class="tab" [class.on]="open() === d.path" [attr.aria-selected]="open() === d.path" (click)="open.set(d.path)">{{ d.title }}</button>
      }
    </div>
    @if (open() === proto) {
      <fc-prototype [project]="project()" />
    } @else if (open()) {
      @if (error(); as e) {
        <p class="muted pad-top">{{ e }}</p>
      } @else {
        <fc-markdown class="doc" [src]="text()" />
      }
    } @else {
      <p class="muted pad-top">Choose a document to read it here.</p>
    }
  `,
})
export class DocViewer {
  readonly project = input.required<string>();
  readonly docs = input.required<{ path: string; title: string }[]>();
  readonly prototype = input(false);
  /** path of the open document, or PROTOTYPE */
  readonly open = model<string | null>(null);

  private readonly store = inject(Store);
  protected readonly proto = PROTOTYPE;
  protected readonly text = signal('');
  protected readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      const path = this.open(), project = this.project();
      if (!path || path === PROTOTYPE) return;
      untracked(() => {
        this.text.set('Loading…');
        this.error.set(null);
        this.store.doc(project, path).then(
          (t) => this.open() === path && this.text.set(t),
          (e: Error) => this.open() === path && this.error.set(e.message),
        );
      });
    });
  }
}
