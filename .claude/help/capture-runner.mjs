// Screenshot capture runner (invoked by screenshots.ps1). Reads env:
//   SHOT_BASEURL, SHOT_MANIFEST, SHOT_OUTDIR, SHOT_EMAIL, SHOT_PASSWORD,
//   CHROME_PATH. Uses the project's own playwright (run from project root).
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

// Load playwright from the PROJECT's node_modules (ESM resolves bare
// specifiers relative to THIS file, not cwd) - walk up from the output dir
// to the nearest node_modules/playwright.
function resolvePlaywright(startDir) {
  let dir = path.resolve(startDir);
  for (let i = 0; i < 8; i++) {
    if (existsSync(path.join(dir, "node_modules", "playwright"))) {
      return createRequire(path.join(dir, "package.json"))("playwright");
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("playwright not found in the project's node_modules");
}
const { chromium } = resolvePlaywright(process.env.SHOT_OUTDIR);

const baseUrl = process.env.SHOT_BASEURL.replace(/\/$/, "");
const outDir = process.env.SHOT_OUTDIR;
const email = process.env.SHOT_EMAIL || "";
const password = process.env.SHOT_PASSWORD || "";
const raw = JSON.parse(readFileSync(process.env.SHOT_MANIFEST, "utf8"));

// Optional leading {login:{...}} entry overrides selectors.
let login = { url: "/login", email: 'input[type="email"]', password: 'input[type="password"]', submit: 'button[type="submit"]' };
const shots = [];
for (const e of raw) {
  if (e.login) { login = { ...login, ...e.login }; continue; }
  shots.push(e);
}

const vp = { desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } };

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const ctx = await browser.newContext({ viewport: vp.desktop });
const page = await ctx.newPage();

let authed = false;
async function ensureAuth() {
  if (authed || !email || !password) return authed;
  await page.goto(baseUrl + login.url, { waitUntil: "networkidle" });
  await page.fill(login.email, email);
  await page.fill(login.password, password);
  await Promise.all([
    page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 }).catch(() => {}),
    page.click(login.submit),
  ]);
  await page.waitForTimeout(1000);
  authed = !page.url().includes("/login");
  return authed;
}

let ok = 0, skipped = 0;
for (const s of shots) {
  try {
    if (s.auth) {
      const a = await ensureAuth();
      if (!a) { console.log(`  SKIP ${s.name} (auth required but login failed/absent)`); skipped++; continue; }
    }
    await page.setViewportSize(vp[s.viewport] || vp.desktop);
    await page.goto(baseUrl + s.path, { waitUntil: "networkidle" });
    if (s.waitFor) { await page.waitForSelector(s.waitFor, { timeout: 8000 }).catch(() => {}); }
    await page.waitForTimeout(600);
    const file = path.join(outDir, `${s.name}.png`);
    await page.screenshot({ path: file, fullPage: s.fullPage !== false });
    console.log(`  OK   ${s.name} <- ${s.path}`);
    ok++;
  } catch (err) {
    console.log(`  FAIL ${s.name}: ${err.message}`);
    skipped++;
  }
}

await browser.close();
console.log(`Captured ${ok} screenshot(s), ${skipped} skipped.`);
process.exit(ok > 0 ? 0 : 1);
