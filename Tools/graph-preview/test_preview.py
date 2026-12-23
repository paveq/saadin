#!/usr/bin/env python3
# /// script
# requires-python = ">=3.9"
# dependencies = ["protobuf>=7.35.1,<8"]  # As preview.py, for --pull
# ///
"""Test of preview.py: serves a log made up here, touches neither graph-logs/ nor the network beyond localhost.

Run with: uv run --script Tools/graph-preview/test_preview.py
Under python3 -I, without the protobuf package, the checks of --pull reading /graph.pb are skipped.
"""
import gzip
import http.server
import json
import os
import sys
import tempfile
import threading
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.dont_write_bytecode = True
import preview  # noqa: E402

failed = passed = 0


def check(name, cond):
    global failed, passed
    if cond:
        passed += 1
    else:
        print("FAIL " + name)
        failed += 1


def made_up(n=10, seq=100):
    # A log as /graph.json gives it: n samples 15 s apart, from sample number seq
    return {
        "interval": 15, "table": "95:640,100:2470", "boot": 7, "begin": seq, "seq": seq,
        "ago": [15 * (n - 1 - i) for i in range(n)],
        "room": [2100 + i for i in range(n)],
        "integral": [None] * n,
        "state": [3] * n, "sub": [0] * n, "fanset": [None] * n, "quiet": [None] * n,
        "states": ["off", "idle", "demand", "cold", "nosensor"],
        "subs": ["none", "defrost", "hold", "rest", "x", "y", "z", "w", "v", "u"],  # As long as the log
    }


# ---- what of the log a query asks for ----
log = made_up()
d = preview.part(log, {}, 0)
check("all of it without a query", d["room"] == log["room"] and d["seq"] == 100)
d = preview.part(log, {"span": "45"}, 0)
check("span keeps the last span seconds", d["room"] == log["room"][-3:] and d["ago"] == [30, 15, 0])
check("span moves seq to the first sample sent", d["seq"] == 107 and d["begin"] == 100)
check("span leaves the names alone", d["states"] == log["states"] and d["subs"] == log["subs"])
check("span longer than the log is all of it", preview.part(log, {"span": "9999"}, 0)["room"] == log["room"])
d = preview.part(log, {"since": "108"}, 0)
check("since sends from that sample on", d["seq"] == 108 and d["state"] == [3, 3])
d = preview.part(log, {"since": "110"}, 0)
check("since the end is nothing new", d["seq"] == 110 and d["ago"] == [] and d["fanset"] == [])
check("since past the end is the end", preview.part(log, {"since": "500"}, 0)["seq"] == 110)
check("since before the log is all of it", preview.part(log, {"since": "3"}, 0)["seq"] == 100)
d = preview.part(log, {}, 600)
check("ago counts on from when the log was pulled", d["ago"][-1] == 600 and d["ago"][0] == 735)
check("the saved log is not changed", log["ago"][-1] == 0 and len(log["room"]) == 10)
old = made_up()
del old["seq"], old["begin"], old["boot"]
check("a log without seq is sent whole", preview.part(old, {"since": "5"}, 0)["room"] == old["room"])

# ---- the server ----
src = tempfile.mkdtemp()
for name, text in (("d3.min.js", "var d3={};// no newline at the end"), ("protobuf.min.js", "var protobuf={};"),
                   ("graph.js", "var Graph=1;")):
    with open(os.path.join(src, name), "w") as f:
        f.write(text)
logfile = os.path.join(tempfile.mkdtemp(), "graph.json")
with open(logfile, "w") as f:
    json.dump(made_up(), f)
os.utime(logfile, None)
srv = preview.server(("127.0.0.1", 0), src, preview.saved(logfile))
srv.RequestHandlerClass.log_message = lambda *a: None
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = "http://127.0.0.1:%d" % srv.server_address[1]


def get(path, gz=False, at=None, raw=False):
    req = urllib.request.Request((at or base) + path, headers={"Accept-Encoding": "gzip"} if gz else {})
    with urllib.request.urlopen(req, timeout=5) as r:
        body = r.read()
        if r.headers.get("Content-Encoding") == "gzip":
            body = gzip.decompress(body)
        return r.headers.get("Content-Type"), r.headers.get("Cache-Control"), body if raw else body.decode()


t, cc, body = get("/graph")
check("page is html", t.startswith("text/html") and "<div id=graph></div>" in body and "/graph.js" in body)
check("page at / too", "<div id=graph></div>" in get("/")[2])
t, cc, body = get("/graph.js")
check("script is d3, protobuf.js then graph.js, a newline after each",
      body == "var d3={};// no newline at the end\nvar protobuf={};\nvar Graph=1;\n")
check("script is read again each time", cc == "no-store")
with open(os.path.join(src, "graph.js"), "w") as f:
    f.write("var Graph=2;")
check("an edit shows on reload", get("/graph.js")[2].endswith("var Graph=2;\n"))
t, cc, body = get("/graph.pb?span=30")
d = json.loads(body)
check("a saved log is sent as JSON where the page asks for /graph.pb", t == "application/json" and d["seq"] == 108)
check("log honours span", len(d["room"]) == 2)
check("log gzipped when asked", json.loads(get("/graph.pb", gz=True)[2])["seq"] == 100)
try:
    get("/settings")
    check("other paths are not found", False)
except urllib.error.HTTPError as e:
    check("other paths are not found", e.code == 404)
srv.shutdown()

# ---- --live: the device's log as it sends it ----
asked = []


class Device(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        asked.append(self.path)
        if self.path.startswith("/graph.pb") and not old_firmware:
            body, kind = b"\x08\x01\x10\x0f", "application/x-protobuf"
        elif self.path.startswith("/graph.json"):
            body, kind = b'{"ago":[]}', "application/json"
        else:
            self.send_error(404)
            return
        z = gzip.compress(body)
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(z)))
        self.end_headers()
        self.wfile.write(z)

    def log_message(self, *a):
        pass


old_firmware = False
dev = http.server.HTTPServer(("127.0.0.1", 0), Device)
threading.Thread(target=dev.serve_forever, daemon=True).start()
srv = preview.server(("127.0.0.1", 0), src, preview.live("127.0.0.1:%d" % dev.server_address[1]))
srv.RequestHandlerClass.log_message = lambda *a: None
threading.Thread(target=srv.serve_forever, daemon=True).start()
at = "http://127.0.0.1:%d" % srv.server_address[1]
t, cc, body = get("/graph.pb?since=5", at=at, raw=True)
check("live: the device's /graph.pb as it is", body == b"\x08\x01\x10\x0f" and t == "application/x-protobuf")
check("live: asked with the same query", asked == ["/graph.pb?since=5"])
old_firmware = True
del asked[:]
t, cc, body = get("/graph.pb?span=60", at=at)
check("live: /graph.json from firmware without /graph.pb", body == '{"ago":[]}' and t == "application/json")
check("live: asked for that with the same query", asked == ["/graph.pb?span=60", "/graph.json?span=60"])
srv.shutdown()
dev.shutdown()


# ---- --pull: the device's log saved in graph-logs/ as the heat-review skill's pull.py saves it ----
COLUMNS = ("t", "room", "outdoor", "heatw", "power", "smoothed", "liquid", "comp", "fan", "intake", "heatout", "target",
           "effective", "setpoint", "demand", "integral", "deficit", "heattarget", "scale", "kp", "ti", "state", "sub",
           "fanset", "quiet")


def pb(log, now=5000):
    """A reply of /graph.pb as heatlog.c writes it, for a log as /graph.json gives it: one block, each value packed as
    its change from the one before"""
    def var(v):
        out = bytearray()
        while v >= 128:
            out.append(v & 127 | 128)
            v >>= 7
        return bytes(out + bytes([v]))

    def field(num, v):
        return var(num << 3) + var(v) if isinstance(v, int) else var(num << 3 | 2) + var(len(v)) + v

    def column(c, j):
        vals = [now - a for a in log["ago"]] if c == "t" else log.get(c) or [None] * len(log["ago"])
        vals = [(-32768 if j < 21 else 255) if v is None else v for v in vals]
        items, prev = [], 0
        for v in vals:
            d = (v - prev - (15 if c == "t" else 0)) & 0xFFFFFFFF
            prev = v
            d -= (d >> 31) << 32
            items += [((d << 1) ^ (d >> 31)) & 0xFFFFFFFF] if d else [0, 0]
        return field(3 + j, b"".join(var(z) for z in items))
    out = field(1, 1) + field(2, 15) + field(3, log["table"].encode()) + var(37) + (7).to_bytes(4, "little")
    out += field(5, log["begin"]) + field(6, now)
    out += b"".join(field(7, x.encode()) for x in log["states"]) + b"".join(field(8, x.encode()) for x in log["subs"])
    block = field(1, log["seq"]) + field(2, len(log["ago"])) + b"".join(column(c, j) for j, c in enumerate(COLUMNS))
    return out + field(9, block)


log = made_up()
log["subs"] = log["subs"][:4]
old_firmware = False
body_pb = pb(log)


class Pulled(Device):
    def do_GET(self):
        asked.append(self.path)
        if self.path == "/graph.pb" and not old_firmware:
            body, kind = body_pb, "application/x-protobuf"
        elif self.path == "/graph.json":
            body, kind = json.dumps(log).encode(), "application/json"
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


dev = http.server.HTTPServer(("127.0.0.1", 0), Pulled)
threading.Thread(target=dev.serve_forever, daemon=True).start()
host = "127.0.0.1:%d" % dev.server_address[1]
os.environ["HEATLOG_DIR"] = tempfile.mkdtemp()
del asked[:]
try:
    import google.protobuf  # noqa: F401
except ImportError:
    print("Skipped the checks of --pull reading /graph.pb: they need the protobuf package, run with uv run --script")
else:
    path, n = preview.pull(host)
    with open(path) as f:
        saved = json.load(f)
    check("pull: /graph.pb, saved in graph-logs/", asked == ["/graph.pb"] and n == 10 and
          os.path.dirname(path) == os.environ["HEATLOG_DIR"] and os.path.basename(path).startswith("graph-"))
    check("pull: saved as /graph.json gave it", all(saved[k] == log[k] for k in log) and saved["ago"] == log["ago"])
    check("pull: every column, not known as null", saved["outdoor"] == [None] * 10 and saved["fanset"] == [None] * 10)
old_firmware = True
del asked[:]
path, n = preview.pull(host)
with open(path) as f:
    check("pull: /graph.json from firmware that does not have /graph.pb",
          asked == ["/graph.pb", "/graph.json"] and json.load(f) == log)
dev.shutdown()

print("%d passed, %d failed" % (passed, failed))
sys.exit(1 if failed else 0)
