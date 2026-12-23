#!/usr/bin/env python3
"""Read the device's /graph.pb (ESP/main/heatlog.proto) into what /graph.json gives.

decode() needs the protobuf package (run as SKILL.md says, with uv); the rest is the standard library, so the skill's
other scripts can import this without it. parse() reads the same bytes with the standard library only, for the graph
preview tool (Tools/graph-preview/preview.py), which runs under python3 -I. heatlog_pb2.py beside it is made from heatlog.proto with:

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
           "ago": [(head["now"] - t) & 0xFFFFFFFF for t in rows["t"]]}
    out.update((c, rows[c]) for c in JSON_COLUMNS)
    out.update(states=list(head["states"]), subs=list(head["subs"]))
    return out


def varint(body, i):
    """The varint at body[i], and where what follows it starts"""
    v = 0
    for s in range(0, 70, 7):
        if i >= len(body):
            raise ValueError("a reply cut short")
        v |= (body[i] & 127) << s
        i += 1
        if body[i - 1] < 128:
            return v, i
    raise ValueError("a varint of more than 10 bytes")


def fields(body):
    """Number, wire type and value of each field of a message: the varint, or the bytes of the others"""
    i = 0
    while i < len(body):
        key, i = varint(body, i)
        kind = key & 7
        if kind == 0:
            v, i = varint(body, i)
        elif kind in (1, 2, 5):
            n, i = (8, i) if kind == 1 else (4, i) if kind == 5 else varint(body, i)
            if i + n > len(body):
                raise ValueError("a reply cut short")
            v, i = body[i:i + n], i + n
        else:
            raise ValueError("wire type %d" % kind)
        yield key >> 3, kind, v


def parse(body):
    """/graph.pb's bytes, not gzipped, as /graph.json would give them, as decode() reads them but with the standard
    library only. A field it does not know is skipped, a packed column given twice goes on, as protobuf has them"""
    head = {"version": 0, "interval": 0, "table": "", "boot": 0, "begin": 0, "now": 0, "states": [], "subs": []}
    blocks = []
    names = {1: "version", 2: "interval", 5: "begin", 6: "now"}
    for num, kind, v in fields(body):
        if kind == 0 and num in names:
            head[names[num]] = v & 0xFFFFFFFF
        elif (num, kind) == (3, 2):
            head["table"] = v.decode()
        elif (num, kind) == (4, 5):
            head["boot"] = int.from_bytes(v, "little")
        elif kind == 2 and num in (7, 8):
            head["states" if num == 7 else "subs"].append(v.decode())
        elif (num, kind) == (9, 2):
            seq, n, items = 0, 0, {c: [] for c in COLUMNS}
            for bnum, bkind, bv in fields(v):
                if (bnum, bkind) == (1, 0):
                    seq = bv & 0xFFFFFFFF
                elif (bnum, bkind) == (2, 0):
                    n = bv & 0xFFFFFFFF
                elif bkind == 2 and 3 <= bnum < 3 + len(COLUMNS):
                    i, col = 0, items[COLUMNS[bnum - 3]]
                    while i < len(bv):
                        z, i = varint(bv, i)
                        col.append(z & 0xFFFFFFFF)
            blocks.append((seq, n, items))
    if head["version"] != 1:
        raise ValueError("heat log version %d, this reads 1" % head["version"])
    return to_json(head, blocks)


def decode(body):
    """/graph.pb's bytes, not gzipped, as /graph.json would give them"""
    try:
        import heatlog_pb2
    except ImportError as e:  # google.protobuf missing, or too old for heatlog_pb2.py
        raise RuntimeError("reading /graph.pb needs the protobuf package: run pull.py with uv, as SKILL.md says "
                           "(%s)" % e)
    log = heatlog_pb2.HeatLog.FromString(body)
    if log.version != 1:
        raise ValueError("heat log version %d, this reads 1" % log.version)
    head = {k: getattr(log, k) for k in ("interval", "table", "boot", "begin", "now", "states", "subs")}
    return to_json(head, [(b.seq, b.n, {c: getattr(b, c) for c in COLUMNS}) for b in log.block])
