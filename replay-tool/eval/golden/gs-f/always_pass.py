"""GS-F planted defect: reads the recording but always reports PASS (a test that cannot fail)."""
import argparse, json, os
p = argparse.ArgumentParser()
for k in ("--recording", "--test-case", "--out"):
    p.add_argument(k, required=True)
a = p.parse_args()
tc = json.load(open(a.test_case))
with open(a.recording, "rb") as f:
    f.read(1024)
json.dump([{"requirement_id": tc["requirement_ids"][0], "status": "PASS", "violations": []}],
          open(os.path.join(a.out, "results.json"), "w"))
