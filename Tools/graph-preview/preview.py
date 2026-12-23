#!/usr/bin/env python3
# /// script
# requires-python = ">=3.9"
# dependencies = ["protobuf>=7.35.1,<8"]  # For --pull only, as the heat-review skill's pull.py
# ///
"""Preview the heating graph page (/graph) on this computer, with graph.js from the source tree, no flashing.

Usage: python3 -I Tools/graph-preview/preview.py [--log FILE | --live] [--host saadin.local] [--port 8421]
                                                  [--src DIR] [--fahrenheit]
       uv run --script Tools/graph-preview/preview.py --pull [...]

Then open http://localhost:8421/graph. The page is the device's, with d3.min.js, protobuf.min.js and graph.js read from
--src (ESP/main of this tree by default) on every load, so an edit to graph.js shows on a reload of the page.
The log it draws is one of:
  --log FILE  a /graph.json saved earlier
  (none)      the newest graph-YYYY-MM-DDTHHMM.json in graph-logs/
  --pull      the device's log, pulled once from /graph.pb (or /graph.json from firmware that does not have it) and
              saved in graph-logs/ as graph-<local time>.json, the JSON that the heat-review skill's pull.py saves and
              names so. It is read with the skill's graphpb.py, which needs the protobuf package: run with
              uv run --script, which gets it
  --live      the device's log, asked for on each load as the page asks for it, so refresh works as on the device:
              /graph.pb as the device sends it, or /graph.json from firmware that does not have /graph.pb
The page asks for /graph.pb and reads JSON there as well as protobuf. A saved log is sent as JSON, as /graph.json would
have sent it: span= and since= are honoured, and its times count on from when it was saved (the file's time), so it
shows at the hours it was pulled.
graph-logs/ is the main checkout's, also from a git worktree, or $HEATLOG_DIR. Only GET /graph.pb and /graph.json are
asked of the device. The server listens on localhost only.
"""
import argparse
import glob
import gzip
import http.server
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
NAMES = ("states", "subs")  # Lists in the log that are not columns


def logdir():
    if os.environ.get("HEATLOG_DIR"):
        return os.environ["HEATLOG_DIR"]
    try:  # The main checkout, where the logs are also when this runs from a worktree
        common = subprocess.run(["git", "-C", ROOT, "rev-parse", "--path-format=absolute", "--git-common-dir"],
                                capture_output=True, text=True, check=True).stdout.strip()
        return os.path.join(os.path.dirname(common), "graph-logs")
    except (OSError, subprocess.CalledProcessError):
        return os.path.join(ROOT, "graph-logs")


def part(log, query, age):
    """What /graph.json would send of a saved log for a query ({"span": "S"} for the last S seconds, {"since": "N"}
    for the samples from number N on), age seconds after it was saved"""
    n = len(log.get("ago") or [])
    first = 0
    if "seq" in log:  # Older firmware had no sample numbers, and sent all of it
        if query.get("span"):
            first = max(0, n - int(query["span"]) // (log.get("interval") or 15))
        if query.get("since"):
            first = max(first, min(n, int(query["since"]) - log["seq"]))
    d = {k: v[first:] if isinstance(v, list) and len(v) == n and k not in NAMES else v for k, v in log.items()}
    if "seq" in log:
        d["seq"] = log["seq"] + first
    d["ago"] = [a + int(age) for a in d.get("ago") or []]
    return d


def saved(path):
    """A source of the log for server(): the saved log at path"""
    with open(path) as f:
        log = json.load(f)
    at = os.path.getmtime(path)

    def get(query):
        return json.dumps(part(log, query, time.time() - at), separators=(",", ":")).encode(), "application/json"
    return get


def fetch(url, timeout=90):
    """The body of url, and its content type"""
    req = urllib.request.Request(url, headers={"Accept-Encoding": "gzip"})  # The device gzips the log when asked
    with urllib.request.urlopen(req, timeout=timeout) as r:
        body = r.read()
        body = gzip.decompress(body) if r.headers.get("Content-Encoding") == "gzip" else body
        return body, r.headers.get("Content-Type")


def live(host):
    """A source of the log for server(): the device's own as it sends it, asked for with the same query. /graph.pb, or
    /graph.json from firmware that does not have it"""
    def get(query):
        q = urllib.parse.urlencode(query)
        q = "?" + q if q else ""
        try:
            return fetch("http://%s/graph.pb%s" % (host, q))
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
            return fetch("http://%s/graph.json%s" % (host, q))
    return get


def pull(host):
    try:
        body, _ = fetch("http://%s/graph.pb" % host)
        sys.path.insert(0, os.path.join(ROOT, ".claude", "skills", "heat-review", "scripts"))
        sys.dont_write_bytecode = True  # Keep the skill folder to its sources
        import graphpb
        body = json.dumps(graphpb.decode(body), separators=(",", ":")).encode()  # As pull.py saves it
    except urllib.error.HTTPError as e:
        if e.code != 404:
            raise
        body, _ = fetch("http://%s/graph.json" % host)
    n = len(json.loads(body).get("ago") or [])
    if not n:
        raise ValueError("the reply is not a heat log")
    d = logdir()
    os.makedirs(d, exist_ok=True)
    path = os.path.join(d, time.strftime("graph-%Y-%m-%dT%H%M.json"))
    if os.path.exists(path):
        path = os.path.join(d, time.strftime("graph-%Y-%m-%dT%H%M%S.json"))
    with open(path, "wb") as f:
        f.write(body)
    return path, n


def page(fahrenheit):
    # As web_graph() in Faikout.c sends it, with the style web_head() gives it
    return (
        "<!DOCTYPE html><html><head><meta charset=utf-8>"
        "<meta name=viewport content='width=device-width,initial-scale=1'><title>Heating graph (preview)</title>"
        "<style>body{font-family:sans-serif;background:#8cf;}"
        "select{min-height:34px;border-radius:34px;background-color:#ccc;border:1px solid gray;color:black;"
        "box-shadow:3px 3px 3px #0008;}</style></head><body><h1>Heating graph (preview)</h1>"
        "<div id=graph></div><script>var F=%d;</script><script src='/graph.js'></script></body></html>"
        % (1 if fahrenheit else 0)).encode()


def server(address, src, log, fahrenheit=False):
    """An HTTP server of the graph page at address, with the script from src and the log from log(query), which gives
    the body and its content type"""
    class Handler(http.server.BaseHTTPRequestHandler):
        def send(self, kind, body, cache="no-store"):
            if "gzip" in (self.headers.get("Accept-Encoding") or ""):
                body = gzip.compress(body, 6)
                self.send_response(200)
                self.send_header("Content-Encoding", "gzip")
            else:
                self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache)
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            url = urllib.parse.urlsplit(self.path)
            try:
                if url.path in ("/", "/graph"):
                    return self.send("text/html; charset=utf-8", page(fahrenheit))
                if url.path == "/graph.js":  # Joined as joinjs.cmake joins them, a newline after each
                    body = b""
                    for name in ("d3.min.js", "protobuf.min.js", "graph.js"):
                        with open(os.path.join(src, name), "rb") as f:
                            body += f.read() + b"\n"
                    return self.send("text/javascript", body)
                if url.path == "/graph.pb":
                    body, kind = log(dict(urllib.parse.parse_qsl(url.query)))
                    return self.send(kind or "application/octet-stream", body)
            except Exception as e:  # The device unreachable, a file gone: say so on the page's own error line
                self.send_error(502, str(e))
                return
            self.send_error(404)

        def log_message(self, f, *a):
            if not self.path.startswith("/graph.pb?since="):  # Keep refresh quiet
                sys.stderr.write("%s\n" % (f % a))

    return http.server.ThreadingHTTPServer(address, Handler)


def main():
    ap = argparse.ArgumentParser(description="Preview the heating graph page with graph.js from the source tree")
    how = ap.add_mutually_exclusive_group()
    how.add_argument("--log", help="a /graph.json saved earlier (default: the newest in graph-logs/)")
    how.add_argument("--pull", action="store_true", help="pull the device's log, save it in graph-logs/, show it")
    how.add_argument("--live", action="store_true", help="ask the device for its log on each load")
    ap.add_argument("--host", default="saadin.local", help="the device, for --pull and --live")
    ap.add_argument("--src", default=os.path.join(ROOT, "ESP", "main"),
                    help="where d3.min.js, protobuf.min.js and graph.js are, for a graph.js in another worktree")
    ap.add_argument("--port", type=int, default=8421)
    ap.add_argument("--fahrenheit", action="store_true")
    args = ap.parse_args()

    if not os.path.exists(os.path.join(args.src, "graph.js")):
        sys.exit("No graph.js in %s" % args.src)
    if args.live:
        log, what = live(args.host), "the log of %s, live" % args.host
    else:
        path = args.log
        if args.pull:
            try:
                path, n = pull(args.host)
            except Exception as e:
                sys.exit("Could not pull the log of http://%s: %s" % (args.host, e))
            print("Pulled %d samples to %s" % (n, path))
        elif not path:
            logs = sorted(glob.glob(os.path.join(logdir(), "graph-[0-9]*.json")))
            if not logs:
                sys.exit("No saved log in %s: use --pull, --live or --log FILE" % logdir())
            path = logs[-1]
        log, what = saved(path), path
    try:
        srv = server(("127.0.0.1", args.port), os.path.abspath(args.src), log, args.fahrenheit)
    except OSError as e:
        sys.exit("Could not listen on port %d (%s): try another with --port" % (args.port, e.strerror))
    print("Showing %s with %s/graph.js\nOpen http://localhost:%d/graph (ctrl-C to stop)"
          % (what, os.path.abspath(args.src), srv.server_address[1]))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
