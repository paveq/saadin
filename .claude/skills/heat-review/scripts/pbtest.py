#!/usr/bin/env python3
# /// script
# requires-python = ">=3.9"
# dependencies = ["protobuf>=7.35.1,<8"]  # As pull.py
# ///
"""Test of reading /graph.pb with the protobuf package, on a reply made by the firmware's own encoder.

Usage: uv run --script .claude/skills/heat-review/scripts/pbtest.py      (make -C ESP test runs it when uv is there)

Builds ESP/main/test/heatlog_test.c with gcc in a temporary directory and runs it, which writes there a reply of
heatlog.c's encoder and what /graph.json would give for the same samples. Then checks that the protobuf package reads
the reply as heatlog.proto has it, that graphpb.py makes /graph.json of it, and that pull.py takes it gzipped from a
server on this machine as the device sends it. Nothing from a device, graph-logs/ or the network is used.
"""
import gzip
import http.server
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
ESP = os.path.join(HERE, "..", "..", "..", "..", "ESP", "main")
sys.path.insert(0, HERE)
sys.dont_write_bytecode = True  # Keep the skill folder to its sources
import graphpb  # noqa: E402
import heatlog_pb2  # noqa: E402
import pull  # noqa: E402


def firmware_reply(d):
    exe = os.path.join(d, "heatlog_test")
    subprocess.run(["gcc", "-O", "-o", exe] + [os.path.join(ESP, f) for f in ("test/heatlog_test.c", "heatlog.c",
                                                                              "heatctl.c")] + ["-lm"], check=True)
    r = subprocess.run([exe], env=dict(os.environ, HEATLOG_PB_OUT=d), capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr
    with open(os.path.join(d, "reply.pb"), "rb") as f:
        body = f.read()
    with open(os.path.join(d, "reply.json")) as f:
        return body, json.load(f)


def test_protobuf_reads_the_reply(body, want):
    log = heatlog_pb2.HeatLog.FromString(body)
    # Written again by the package it is the same bytes: every field where heatlog.proto has it, nothing it does not
    # know, each varint as short as it can be
    assert log.SerializeToString() == body, "the protobuf package writes the reply otherwise"
    assert (log.version, log.interval, log.begin) == (1, want["interval"], want["begin"])
    assert sum(b.n for b in log.block) == len(want["ago"]) and log.block[0].n > 128


def test_reply_reads_as_graph_json(body, want):
    got = graphpb.decode(body)
    for k in want:
        assert got.get(k) == want[k], "%s: %s, /graph.json has %s" % (k, str(got.get(k))[:200], str(want[k])[:200])
    assert set(got) == set(want), set(got) ^ set(want)


def test_a_newer_field_is_skipped_and_a_cut_reply_is_not_read(body, want):
    assert graphpb.decode(body + b"\x78\x05\x82\x01\x02hi") == want  # Fields 15 and 16, which heatlog.proto has not
    for cut in (5, len(body) - 3):
        try:
            graphpb.decode(body[:cut])
            raise AssertionError("a reply cut at %d read" % cut)
        except AssertionError:
            raise
        except Exception:  # The protobuf package's DecodeError, or a column short of its block
            pass


def test_pull_takes_it_gzipped(body, want):
    asked = []

    class Device(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            asked.append((self.path, self.headers.get("Accept-Encoding")))
            if self.path != "/graph.pb":
                self.send_error(404)
                return
            z = gzip.compress(body)
            self.send_response(200)
            self.send_header("Content-Type", "application/x-protobuf")
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(z)))
            self.end_headers()
            self.wfile.write(z)

        def log_message(self, *args):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Device)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        raw, saved = pull.pull_log("127.0.0.1:%d" % server.server_port)
    finally:
        server.shutdown()
    assert asked == [("/graph.pb", "gzip")], asked
    assert raw == want and json.loads(saved) == want


def main():
    d = tempfile.mkdtemp(prefix="heat-review-pb-")
    failed = 0
    try:
        body, want = firmware_reply(d)
        tests = [(k, v) for k, v in sorted(globals().items()) if k.startswith("test_")]
        for name, fn in tests:
            try:
                fn(body, want)
                print("ok    %s" % name)
            except Exception as e:  # A failed assert, or the code under test falling over
                failed += 1
                print("FAIL  %s: %s: %s" % (name, type(e).__name__, str(e).strip()[-1500:]))
        print("\n%d tests, %d failed (a reply of %d samples, %d bytes)" % (len(tests), failed, len(want["ago"]),
                                                                          len(body)))
    finally:
        shutil.rmtree(d, ignore_errors=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
