"""GS-F planted defect: FAIL with no violations (breaks the verdict/violation invariant -> ERROR)."""
import argparse, json, os
p = argparse.ArgumentParser()
for k in ("--recording", "--test-case", "--out"):
    p.add_argument(k, required=True)
a = p.parse_args()
json.dump([{"requirement_id": "X", "status": "FAIL", "violations": []}], open(os.path.join(a.out, "results.json"), "w"))
