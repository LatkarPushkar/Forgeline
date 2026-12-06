"""Computes the Harbor reward from pytest's JUnit XML and the task's FAIL_TO_PASS / PASS_TO_PASS lists.

  any PASS_TO_PASS test fails      -> 0.0
  otherwise                        -> passing FAIL_TO_PASS / all FAIL_TO_PASS   (1.0 when all pass)

A skipped regression test is not a failure (some tests skip by platform). A feature test that is
missing from the results (for example its file failed to import) counts as not passing.
"""
import json
import sys
import xml.etree.ElementTree as ET


def results(junit_path):
    out = {}
    try:
        root = ET.parse(junit_path).getroot()
    except (OSError, ET.ParseError):
        return out
    for tc in root.iter("testcase"):
        file = (tc.get("file") or "").replace("\\", "/")
        cls, name = tc.get("classname") or "", tc.get("name") or ""
        module = file[:-3].replace("/", ".") if file.endswith(".py") else ""
        parts = [file] if file else [cls]
        if module and cls.startswith(module + "."):
            parts.append(cls[len(module) + 1:])
        kids = {c.tag for c in tc}
        out["::".join(parts + [name])] = ("failed" if kids & {"failure", "error"}
                                          else "skipped" if "skipped" in kids else "passed")
    return out


def main(junit, f2p_path, p2p_path, reward_path):
    res = results(junit)
    f2p = json.load(open(f2p_path))
    p2p = json.load(open(p2p_path))
    regressions = [t for t in p2p if res.get(t) == "failed"]
    passing = [t for t in f2p if res.get(t) == "passed"]
    if regressions:
        reward = 0.0
    else:
        reward = round(len(passing) / len(f2p), 4) if f2p else 0.0
    with open(reward_path, "w") as fh:
        fh.write(f"{reward}\n")
    summary = {"reward": reward, "fail_to_pass_passing": len(passing), "fail_to_pass_total": len(f2p),
               "pass_to_pass_failing": len(regressions), "pass_to_pass_total": len(p2p),
               "first_regressions": regressions[:10],
               "feature_tests_not_passing": [t for t in f2p if res.get(t) != "passed"][:10]}
    with open(reward_path.rsplit("/", 1)[0] + "/grade.json", "w") as fh:
        json.dump(summary, fh, indent=2)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main(*sys.argv[1:5])
