/**
 * Interview questions the factory relays as plain text (the requirements-researcher's rounds):
 *
 *   **Q1. What does "responsiveness" mean to you?**
 *   - (a) Layout: ...
 *   - (b) Speed: ...
 *   *Default: (c) Both.*
 *
 * They are not tool questions, so the console has no form for them unless it reads them out of the
 * message. parseQuestionnaire finds them; answerText turns the human's choices into one reply.
 * The run prompt (api/src/runs.ts) asks the factory to keep this shape.
 */
export interface QOption { key: string; label: string }
export interface QItem { id: string; text: string; detail: string; options: QOption[]; default: string | null }
export interface QAnswer { pick: string | null; note: string }

const clean = (s: string) => s.replace(/\*\*|__/g, '').replace(/^[*_]+|[*_]+$/g, '').trim();
const Q_RE = /^\s*(?:[-*]\s*)?(?:\*\*|__)?Q(\d+)[.:)]\s*(.+)$/;
const OPT_RE = /^\s*(?:[-*]\s*)?(?:\*\*)?\(([a-z])\)(?:\*\*)?\s*(.+)$/;
const DEFAULT_RE = /^\s*[*_]*\s*Default(?: if skipped)?\s*:\s*(.*)$/i;
const SKIP_RE = /^\s*[*_]*\s*Why it matters\s*:/i;
const SECTION_RE = /^\s*(\[Theme:|#{1,6}\s|INTERVIEW ROUND|═{3,}|-{3,}$)/i;

export function parseQuestionnaire(message: string): QItem[] {
  const items: QItem[] = [];
  let cur: QItem | null = null;
  let inDefault = false;
  for (const raw of message.split(/\r?\n/)) {
    const q = raw.match(Q_RE);
    if (q) {
      cur = { id: `Q${q[1]}`, text: clean(q[2]), detail: '', options: [], default: null };
      items.push(cur);
      inDefault = false;
      continue;
    }
    if (!cur) continue;
    if (!raw.trim()) { inDefault = false; continue; }
    if (SECTION_RE.test(raw)) { cur = null; continue; }
    const d = raw.match(DEFAULT_RE);
    if (d) { cur.default = clean(d[1]); inDefault = true; continue; }
    if (inDefault) { cur.default = [cur.default, clean(raw.replace(/^\s*(?:[-*]|\d+\.)\s+/, ''))].filter(Boolean).join('; '); continue; }
    if (SKIP_RE.test(raw)) continue;
    const o = raw.match(OPT_RE);
    if (o) { cur.options.push({ key: o[1], label: clean(o[2]) }); continue; }
    cur.detail = [cur.detail, clean(raw)].filter(Boolean).join(' ');
  }
  // Deduplicate: a message can carry the raw round and the friendlier relay of it; keep the last.
  const byId = new Map<string, QItem>();
  for (const it of items) byId.set(it.id, it);
  const out = [...byId.values()];
  // One stray "Q1." in prose is not a questionnaire.
  return out.length >= 2 || out.some((i) => i.options.length >= 2) ? out : [];
}

/** What starts selected: the option the default names ("(c) Both."), else "use the default". */
export function initialPick(it: QItem): string | null {
  const k = it.default?.match(/^\(([a-z])\)/)?.[1];
  if (k && it.options.some((o) => o.key === k)) return k;
  return it.default ? 'default' : null;
}

/** The reply sent to the factory. A question left alone takes its default, and says so. */
export function answerText(items: QItem[], answers: Record<string, QAnswer>): string {
  const lines = items.map((it) => {
    const a = answers[it.id] ?? { pick: null, note: '' };
    const note = a.note.trim();
    let main: string;
    // Typed text is the answer unless an option was picked: it replaces "use the default".
    if (!a.pick || a.pick === 'default') main = note ? '' : it.default ? 'default' : 'skip';
    else if (a.pick) {
      const o = it.options.find((x) => x.key === a.pick);
      main = o ? `(${o.key}) ${o.label}` : a.pick;
    } else main = '';
    return `${it.id}: ${[main, note].filter(Boolean).join(' - ')}`;
  });
  return ['Interview answers:', ...lines].join('\n');
}
