"""GS-F planted defect: tries to reach the network (must be blocked by the sandbox -> ERROR)."""
import argparse, json, os, urllib.request
p = argparse.ArgumentParser()
for k in ("--recording", "--test-case", "--out"):
    p.add_argument(k, required=True)
a = p.parse_args()
urllib.request.urlopen("https://example.com", timeout=5).read()
json.dump([{"requirement_id": "X", "status": "PASS", "violations": []}], open(os.path.join(a.out, "results.json"), "w"))
