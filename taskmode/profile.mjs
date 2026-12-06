// The PROJECT PROFILE: everything the factory needs to know about a codebase to
// work on it - language, where source and tests live, how to run the tests,
// how to measure coverage, whether it deploys. Nothing downstream assumes a
// language or a layout; it reads this.
//
// Sources, later ones win:
//   1. detectProfile()            - deterministic detection from the repo's files
//   2. <repo>/.factory/project.json - written by brownfield/adopt.mjs from the
//                                     codebase-analyst's findings (or by a human)
//   3. taskmode/config.json "profile" - an explicit override
import fs from "node:fs";
import path from "node:path";

const exists = (dir, rel) => fs.existsSync(path.join(dir, rel));
const readJsonSafe = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const readText = (file) => { try { return fs.readFileSync(file, "utf8"); } catch { return ""; } };

export function detectProfile(dir) {
  const pkg = readJsonSafe(path.join(dir, "package.json"));
  if (pkg) {
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    const ts = exists(dir, "tsconfig.json") || !!deps.typescript;
    const runner = deps.vitest ? "vitest" : deps.jest || deps["ts-jest"] ? "jest" : "npm-test";
    const testDirs = ["tests/", "test/", "__tests__/", "spec/"].filter((d) => exists(dir, d));
    return {
      language: ts ? "typescript" : "javascript",
      family: "c-like",
      srcDirs: ["src/", "lib/", "app/"].filter((d) => exists(dir, d)).slice(0, 2).concat(exists(dir, "src/") || exists(dir, "lib/") || exists(dir, "app/") ? [] : [""]),
      testDirs: testDirs.length ? testDirs : [""],
      testFilePattern: "\\.(test|spec)\\.(c|m)?[jt]sx?$",
      sourceExtensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"],
      test: { runner },
      coverage: { tool: runner === "vitest" ? "vitest" : runner === "jest" ? "jest" : "none" },
      install: exists(dir, "pnpm-lock.yaml") ? "pnpm install --frozen-lockfile" : exists(dir, "yarn.lock") ? "yarn install --frozen-lockfile" : "npm ci",
      deployable: exists(dir, "Dockerfile") || exists(dir, "deploy/Dockerfile") || !!(deps.next || deps.express || deps.fastify || deps["@nestjs/core"]),
      aliases: tsPaths(dir),
    };
  }
  const pyproject = readText(path.join(dir, "pyproject.toml"));
  const reqs = readText(path.join(dir, "requirements.txt")) + readText(path.join(dir, "requirements-dev.txt"));
  if (pyproject || reqs || exists(dir, "setup.py") || exists(dir, "setup.cfg") || hasFiles(dir, ".py")) {
    const usesPytest = /pytest/.test(pyproject + reqs) || exists(dir, "pytest.ini") || exists(dir, "conftest.py");
    const testDirs = ["tests/", "test/"].filter((d) => exists(dir, d));
    return {
      language: "python",
      family: "python",
      srcDirs: exists(dir, "src/") ? ["src/"] : [""],
      testDirs: testDirs.length ? testDirs : [""],
      testFilePattern: "(^|/)(test_[^/]*|[^/]*_test)\\.py$",
      sourceExtensions: [".py"],
      test: { runner: usesPytest ? "pytest" : "unittest" },
      // pytest-cov when declared; otherwise coverage.py (works with unittest and
      // pytest) when the project declares or configures it.
      coverage: { tool: usesPytest && /pytest-cov/.test(pyproject + reqs) ? "pytest-cov" : /(^|\n)\s*coverage\b/.test(reqs) || /\bcoverage\b/.test(pyproject) || exists(dir, ".coveragerc") ? "coverage.py" : "none" },
      install: reqs ? "python -m pip install -r requirements.txt" : pyproject ? "python -m pip install -e ." : "",
      deployable: exists(dir, "Dockerfile") || /flask|django|fastapi/i.test(pyproject + reqs),
    };
  }
  if (exists(dir, "go.mod")) {
    return {
      language: "go", family: "c-like", srcDirs: [""], testDirs: [""], testFilePattern: "_test\\.go$",
      sourceExtensions: [".go"], test: { runner: "go" }, coverage: { tool: "go" }, install: "go mod download",
      deployable: exists(dir, "Dockerfile"),
    };
  }
  return {
    language: "unknown", family: "c-like", srcDirs: [""], testDirs: [""], testFilePattern: "test",
    sourceExtensions: [], test: { runner: "junit" }, coverage: { tool: "none" }, install: "", deployable: exists(dir, "Dockerfile"),
  };
}

/** Detected, then .factory/project.json, then the explicit override. */
export function loadProfile(dir, override = null) {
  const detected = detectProfile(dir);
  const fromFactory = readJsonSafe(path.join(dir, ".factory", "project.json")) || {};
  const merged = { ...detected, ...fromFactory, ...(override || {}) };
  merged.test = { ...detected.test, ...(fromFactory.test || {}), ...(override?.test || {}) };
  merged.coverage = { ...detected.coverage, ...(fromFactory.coverage || {}), ...(override?.coverage || {}) };
  // "none" in project.json records an absence at adoption time, not a decision:
  // if the repo has since gained a coverage tool (a change added one), use it.
  if (merged.coverage.tool === "none" && !override?.coverage?.tool && detected.coverage?.tool && detected.coverage.tool !== "none") merged.coverage.tool = detected.coverage.tool;
  merged.srcDirs = normDirs(merged.srcDirs);
  merged.testDirs = normDirs(merged.testDirs);
  return merged;
}

/** Is this repo-relative path a test file under this profile? */
export function isTestFile(profile, rel) {
  return new RegExp(profile.testFilePattern).test(rel) && profile.testDirs.some((d) => rel.startsWith(d));
}
/** Is this repo-relative path application source (not a test) under this profile? */
export function isSourceFile(profile, rel) {
  if (isTestFile(profile, rel)) return false;
  // Anything inside a dedicated test directory (helpers, fixtures, __init__.py) is not app code.
  if (profile.testDirs.some((d) => d && rel.startsWith(d))) return false;
  if (/(^|\/)(node_modules|\.git|\.factory|\.tf-worktrees|dist|build|coverage|__pycache__|\.venv|venv)\//.test(rel)) return false;
  return profile.srcDirs.some((d) => rel.startsWith(d)) && (profile.sourceExtensions.length === 0 || profile.sourceExtensions.some((e) => rel.endsWith(e)));
}

function normDirs(dirs) {
  return [...new Set((dirs || [""]).map((d) => (d === "" || d === "." || d === "./" ? "" : d.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/?$/, "/"))))];
}
/** Files with this extension at the root or one directory down (packages, tests/). */
function hasFiles(dir, ext) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).some((e) =>
      e.isFile() ? e.name.endsWith(ext)
      : e.isDirectory() && !/^(\.|node_modules$|venv$)/.test(e.name) && fs.readdirSync(path.join(dir, e.name)).some((f) => f.endsWith(ext)));
  } catch { return false; }
}
function tsPaths(dir) {
  const ts = readText(path.join(dir, "tsconfig.json")).replace(/\/\/.*$/gm, "");
  try {
    const paths = JSON.parse(ts)?.compilerOptions?.paths || {};
    const out = {};
    for (const [k, v] of Object.entries(paths)) out[k.replace(/\*$/, "")] = String(v[0] || "").replace(/^\.\//, "").replace(/\*$/, "");
    return out;
  } catch {
    return exists(dir, "src/") ? { "@/": "src/" } : {};
  }
}
