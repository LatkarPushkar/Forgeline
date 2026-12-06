"""Run Python's built-in unittest and write per-test results as JSON.

Used by the factory's "unittest" test adapter (taskmode/lib.mjs), so projects
that only use the standard library need nothing installed.

    python unittest_json.py <out.json> <start-dirs, comma separated> [test files...]

Each result: {"file": "tests/test_cart.py", "name": "CartTests.test_total", "status": "passed|failed|skipped"}.
A test module that cannot even be imported is reported as one failed entry
named "<file failed to load>", so a broken import is never mistaken for a pass.
"""
import json
import os
import sys
import unittest


def module_to_file(module: str) -> str:
    return module.replace(".", "/") + ".py"


def file_to_module(path: str) -> str:
    rel = os.path.relpath(path).replace("\\", "/")
    return rel[:-3].replace("/", ".") if rel.endswith(".py") else rel.replace("/", ".")


class Collect(unittest.TestResult):
    def __init__(self):
        super().__init__()
        self.rows = []

    def _row(self, test, status):
        tid = test.id()
        if tid.startswith("unittest.loader._FailedTest."):
            module = tid[len("unittest.loader._FailedTest."):]
            self.rows.append({"file": module_to_file(module), "name": "<file failed to load>", "status": "failed"})
            return
        parts = tid.split(".")
        # module.Class.method -> file + "Class.method"
        for cut in range(len(parts) - 1, 0, -1):
            candidate = module_to_file(".".join(parts[:cut]))
            if os.path.exists(candidate):
                self.rows.append({"file": candidate, "name": ".".join(parts[cut:]), "status": status})
                return
        self.rows.append({"file": module_to_file(".".join(parts[:-2])), "name": ".".join(parts[-2:]), "status": status})

    def addSuccess(self, test):
        self._row(test, "passed")

    def addFailure(self, test, err):
        self._row(test, "failed")

    def addError(self, test, err):
        self._row(test, "failed")

    def addSkip(self, test, reason):
        self._row(test, "skipped")

    def addExpectedFailure(self, test, err):
        self._row(test, "passed")

    def addUnexpectedSuccess(self, test):
        self._row(test, "failed")


def main():
    out, starts, files = sys.argv[1], [s for s in sys.argv[2].split(",") if s], sys.argv[3:]
    sys.path.insert(0, os.getcwd())
    loader = unittest.TestLoader()
    suite = unittest.TestSuite()
    if files:
        for f in files:
            suite.addTests(loader.loadTestsFromName(file_to_module(f)))
    else:
        for start in starts or ["."]:
            suite.addTests(loader.discover(start or ".", pattern="test*.py", top_level_dir=os.getcwd()))
    result = Collect()
    suite.run(result)
    with open(out, "w", encoding="utf-8") as fh:
        json.dump({"tests": result.rows}, fh)


if __name__ == "__main__":
    main()
