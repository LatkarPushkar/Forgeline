// A stand-in for Claude Code in brownfield/test/e2e.mjs: plays each factory
// agent deterministically, with no model calls. Selected with
// FACTORY_CLAUDE=brownfield/test/fake-claude.mjs; FAKE_SCENARIO picks what the
// developer and reviewer do. Prints Claude Code's --output-format json shape.
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const sp = argv.indexOf("--append-system-prompt-file");
const agent = sp >= 0 ? path.basename(argv[sp + 1], ".md") : "unknown";
const prompt = fs.readFileSync(0, "utf8");
const scenario = process.env.FAKE_SCENARIO || "good";
const counter = (name) => {
  const f = path.join(process.cwd(), ".factory", `fake-${name}.count`);
  const n = (fs.existsSync(f) ? Number(fs.readFileSync(f, "utf8")) : 0) + 1;
  fs.writeFileSync(f, String(n));
  return n;
};
const write = (rel, text) => { fs.mkdirSync(path.dirname(rel), { recursive: true }); fs.writeFileSync(rel, text); };

const MUL = `\n\ndef mul(a, b):\n    """Product of a and b."""\n    return a * b\n`;
const DIV = `\n\ndef div(a, b):\n    if b == 0:\n        raise ZeroDivisionError("b is zero")\n    q = a / b\n    if q < 0:\n        return -q\n    return q\n`;
const MUL_TESTS = `import unittest\n\nfrom calc.ops import mul\n\n\nclass MulTest(unittest.TestCase):\n    def test_mul(self):\n        self.assertEqual(mul(3, 4), 12)\n\n    def test_mul_zero(self):\n        self.assertEqual(mul(5, 0), 0)\n\n\nif __name__ == "__main__":\n    unittest.main()\n`;
// A test that passes without the change: red-before-green must catch it.
// (mul is imported inside each test: a file that cannot even load on the old
// code fails as a whole, which red-before-green cannot split per test.)
const NOT_RED_TESTS = `import unittest\n\n\nclass MulTest(unittest.TestCase):\n    def test_mul(self):\n        from calc.ops import mul\n        self.assertEqual(mul(3, 4), 12)\n\n    def test_add_still_works(self):\n        from calc.ops import add\n        self.assertEqual(add(1, 1), 2)\n\n\nif __name__ == "__main__":\n    unittest.main()\n`;

let result = "";
switch (agent) {
  case "story-writer":
    result = "### Story 1: Multiply two numbers\nAs a user I want mul(a, b).\n- AC1: mul(3, 4) returns 12\n- AC2: mul(x, 0) returns 0\nCovers: FR-1.1";
    break;
  case "spec-writer":
    result = "## Delta spec\nAdd mul(a, b) to calc/ops.py.\n\nSUPERSEDED TESTS\nnone\n\nOWNS FILES\n- calc/ops.py\n- tests/test_mul.py\n\nDEPLOY IMPACT\nnone\n\nBLAST RADIUS\ncalc/ops.py: tests/test_ops.py";
    break;
  case "developer": {
    const ops = fs.readFileSync("calc/ops.py", "utf8");
    if (!ops.includes("def mul(")) fs.appendFileSync("calc/ops.py", MUL);
    if (scenario === "uncovered" && !ops.includes("def div(")) fs.appendFileSync("calc/ops.py", DIV);
    write("tests/test_mul.py", scenario === "notred" ? NOT_RED_TESTS : MUL_TESTS);
    result = "Implemented mul with tests.";
    break;
  }
  case "reviewer": {
    const n = counter("reviewer");
    // review-reject: the first two reviews (the review and its one fix round) refuse; after that it approves.
    const approve = scenario !== "review-reject" || n > 2;
    result = `Review ${n}.\nVERDICT: ${approve ? "APPROVED" : "CHANGES_REQUESTED"}`;
    break;
  }
  case "qa":
    result = "All acceptance criteria verified.\nQA: PASS";
    break;
  case "product-manager":
    result = "Outcome delivered.\nUAT: APPROVED";
    break;
  default:
    result = `fake agent ${agent}: nothing to do`;
}
process.stdout.write(JSON.stringify({ type: "result", is_error: false, result, total_cost_usd: 0, num_turns: 1 }));
