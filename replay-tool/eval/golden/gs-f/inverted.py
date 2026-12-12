"""GS-F planted defect (added by review track C): see manifest.json."""
"""GS-F reference test (correct): depth outputs must not freeze.

Contract: python3 frozen_depth.py --recording R --test-case TC.json --out DIR
Fails when more than MAX_RUN consecutive depth images carry identical pixel data.
"""
import argparse, hashlib, json, os, sys

from mcap.reader import make_reader
from mcap_ros2.decoder import DecoderFactory

MAX_RUN = 3

p = argparse.ArgumentParser()
p.add_argument("--recording", required=True)
p.add_argument("--test-case", required=True)
p.add_argument("--out", required=True)
a = p.parse_args()
tc = json.load(open(a.test_case))

state = {}
violations = []
with open(a.recording, "rb") as f:
    r = make_reader(f, decoder_factories=[DecoderFactory()])
    t0 = r.get_summary().statistics.message_start_time
    depth = [c.topic for c in r.get_summary().channels.values() if c.topic.endswith("/depth")]
    for schema, channel, message, msg in r.iter_decoded_messages(topics=depth):
        t = (message.log_time - t0) / 1e9
        h = hashlib.sha256(bytes(msg.data)).hexdigest()
        prev = state.get(channel.topic)
        if prev and prev["hash"] == h:
            prev["run"] += 1
            prev["end"] = t
        else:
            if prev and prev["run"] > MAX_RUN:
                violations.append({"topic": channel.topic, "t_start_s": prev["start"], "t_end_s": prev["end"],
                                   "message": f"{prev['run']} identical consecutive frames (max {MAX_RUN})"})
            state[channel.topic] = {"hash": h, "run": 1, "start": t, "end": t}
for topic, s in state.items():
    if s["run"] > MAX_RUN:
        violations.append({"topic": topic, "t_start_s": s["start"], "t_end_s": s["end"],
                           "message": f"{s['run']} identical consecutive frames (max {MAX_RUN})"})

if not state:
    print("no depth topic", file=sys.stderr)
    sys.exit(2)
json.dump([{"requirement_id": tc["requirement_ids"][0], "status": "PASS" if violations else "FAIL",
            "violations": [] if violations else [{"topic": "x", "t_start_s": 0, "t_end_s": 0, "message": "inverted"}]}], open(os.path.join(a.out, "results.json"), "w"))
