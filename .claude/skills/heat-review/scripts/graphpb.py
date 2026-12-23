#!/usr/bin/env python3
"""Read the device's /graph.pb (ESP/main/heatlog.proto) into what /graph.json gives.

decode() needs the protobuf package (run as SKILL.md says, with uv); the rest is the standard library, so the skill's
other scripts can import this without it. The graph preview tool (Tools/graph-preview/preview.py) reads the reply of
its --pull with decode() too. heatlog_pb2.py beside it is made from heatlog.proto with:

    uv run --no-project --with grpcio-tools==1.86.1 python -m grpc_tools.protoc -I ESP/main \
        --python_out=.claude/skills/heat-review/scripts ESP/main/heatlog.proto

and wants protobuf 7.35.1 or later, under 8, as pull.py asks for.
"""

# The columns of a Block, in the order of heatlog.proto. t is a uint32, the next 20 int16, the last 4 uint8
COLUMNS = ("t", "room", "outdoor", "heatw", "power", "smoothed", "liquid", "comp", "fan", "intake", "heatout", "target",
           "effective", "setpoint", "demand", "integral", "deficit", "heattarget", "scale", "kp", "ti", "state", "sub",
           "fanset", "quiet")
INT16 = COLUMNS[1:21]
NONE16, NONE8 = -32768, 255  # Not known: an int16 column, and fanset or quiet
# The keys of /graph.json, in its order
JSON_COLUMNS = ("room", "outdoor", "heatw", "power", "target", "effective", "setpoint", "demand", "smoothed", "integral",
                "deficit", "heattarget", "scale", "kp", "ti", "liquid", "comp", "fan", "intake", "heatout", "state",
                "sub", "fanset", "quiet")


def unrun(items, n, step=0):
    """The n values of a packed column: an item not 0 is a zigzag change from the value before (from 0), plus step;
    a 0 and r are 1 + r values that each go on by step. 32 bits, wrapping"""
    out, prev, i = [], 0, 0
    while i < len(items):
        z, run = items[i], 1
        i += 1
        if z:
            prev += (z >> 1) ^ -(z & 1)
        else:
            if i == len(items):
                raise ValueError("a run with no length")
            run += items[i]
            i += 1
        for _ in range(run):
            prev = (prev + step) & 0xFFFFFFFF
            out.append(prev)
    if len(out) != n:
        raise ValueError("a column of %d values in a block of %d" % (len(out), n))
    return out


def value(col, v):
    """A column's value as /graph.json has it: signed, None for not known"""
    if col in INT16:
        v = (v & 0xFFFF) - 0x10000 if v & 0x8000 else v & 0xFFFF
        return None if v == NONE16 else v
    if col == "t":
        return v
    v &= 0xFF
    return None if v == NONE8 and col in ("fanset", "quiet") else v


def to_json(head, blocks):
    """What /graph.json gives, from the head ({interval, table, boot, begin, now, states, subs}) and the blocks, each
    (seq, n, {column: packed items}), oldest first. A block that starts before the end of the one before it gives
    only its samples after that. A gap, where blocks went from the device while it sent, leaves out all before it"""
    seq, rows = None, {c: [] for c in COLUMNS}
    for first, n, items in blocks:
        cols = {c: unrun(items[c], n, head["interval"] if c == "t" else 0) for c in COLUMNS}
        if seq is not None and first > seq + len(rows["t"]):
            seq, rows = None, {c: [] for c in COLUMNS}
        skip = 0 if seq is None else seq + len(rows["t"]) - first
        if seq is None:
            seq = first
        for c in COLUMNS:
            rows[c] += [value(c, v) for v in cols[c][max(skip, 0):]]
    out = {"interval": head["interval"], "table": head["table"], "boot": head["boot"], "begin": head["begin"],
           "seq": head["begin"] if seq is None else seq,
           "ago": [head["now"] - t for t in rows["t"]]}  # The device sends none later than now: else a negative age
    out.update((c, rows[c]) for c in JSON_COLUMNS)
    out.update(states=list(head["states"]), subs=list(head["subs"]))
    return out


def decode(body):
    """/graph.pb's bytes, not gzipped, as /graph.json would give them"""
    try:
        import heatlog_pb2
    except ImportError as e:  # google.protobuf missing, or too old for heatlog_pb2.py
        raise RuntimeError("reading /graph.pb needs the protobuf package: run the script with uv run --script "
                           "(%s)" % e)
    log = heatlog_pb2.HeatLog.FromString(body)
    if log.version != 1:
        raise ValueError("heat log version %d, this reads 1" % log.version)
    head = {k: getattr(log, k) for k in ("interval", "table", "boot", "begin", "now", "states", "subs")}
    return to_json(head, [(b.seq, b.n, {c: getattr(b, c) for c in COLUMNS}) for b in log.block])
