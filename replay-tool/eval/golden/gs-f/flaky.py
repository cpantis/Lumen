"""GS-F planted defect: verdict depends on the clock / randomness (not deterministic)."""
import argparse, json, os, random
p = argparse.ArgumentParser()
for k in ("--recording", "--test-case", "--out"):
    p.add_argument(k, required=True)
a = p.parse_args()
v = [] if random.random() < 0.5 else [{"topic": "/cam_down/depth", "t_start_s": 4.0, "t_end_s": 4.4, "message": "random"}]
json.dump([{"requirement_id": "X", "status": "FAIL" if v else "PASS", "violations": v}], open(os.path.join(a.out, "results.json"), "w"))
