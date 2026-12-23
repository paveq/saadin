// Saadin heating graph page (/graph), drawn with d3 from /graph.pb, see Manuals/Heating.md
// Served after d3 and protobuf.js in /graph.js (see CMakeLists.txt). The first part works out what to draw. It uses no
// page and no d3, so it also runs as a host test under node (see test/graph_test.js).
var Graph = (function () {
    'use strict';
    // The columns of a Block of /graph.pb, by field number from 3 on as heatlog.proto has them: t (uint32), 20 values
    // that are int16 in the log, then 4 that are uint8
    var COLUMNS = [
        't',
        'room',
        'outdoor',
        'heatw',
        'power',
        'smoothed',
        'liquid',
        'comp',
        'fan',
        'intake',
        'heatout',
        'target',
        'effective',
        'setpoint',
        'demand',
        'integral',
        'deficit',
        'heattarget',
        'scale',
        'kp',
        'ti',
        'state',
        'sub',
        'fanset',
        'quiet'
    ];
    var NONE = -32768, // An int16 value not known
        NONE8 = 255; // fanset or quiet not known
    var pb = typeof protobuf != 'undefined' ? protobuf : require('./protobuf.min.js'); // Served before this, or node
    var SHADED = { defrost: 1, hold: 1, rest: 1, idle: 1, nosensor: 1 }; // Sub-states, then states
    var FAN = ['auto', '1', '2', '3', '4', '5', 'quiet']; // The fan setting by its number

    function known(v) {
        // Whether v is a value: null or NaN is not known
        return v != null && v === v;
    }

    function runmean(num, den, win, min) {
        // Mean of num over the last win samples, or sum(num)/sum(den). NaN with fewer than min samples
        var k = num.length,
            ps = new Float64Array(k + 1),
            pd = new Float64Array(k + 1),
            pn = new Float64Array(k + 1),
            out = new Float64Array(k),
            i;
        for (i = 0; i < k; i++) {
            var o = known(num[i]) && (!den || known(den[i]));
            ps[i + 1] = ps[i] + (o ? num[i] : 0);
            pd[i + 1] = pd[i] + (o && den ? den[i] : 0);
            pn[i + 1] = pn[i] + (o ? 1 : 0);
        }
        for (i = 0; i < k; i++) {
            var j = Math.max(0, i + 1 - win),
                c = pn[i + 1] - pn[j],
                e = pd[i + 1] - pd[j];
            out[i] = c < min ? NaN : !den ? (ps[i + 1] - ps[j]) / c : e > 0 ? (ps[i + 1] - ps[j]) / e : NaN;
        }
        return out;
    }

    function quantile(sorted, p) {
        var h = (sorted.length - 1) * p,
            i = Math.floor(h);
        return i + 1 < sorted.length ? sorted[i] + (sorted[i + 1] - sorted[i]) * (h - i) : sorted[i];
    }

    function column(j, n) {
        // Column j of COLUMNS for n samples, as the log holds it
        return j ? new (j < 21 ? Int16Array : Uint8Array)(n) : new Uint32Array(n);
    }

    function unpack(r, end, out, at, skip, n, step) {
        // The n samples of a column of a block, read from r up to end, to out from at on but for the first skip. Each
        // item not 0 is a zigzag change from the value before (from 0), plus step; a 0 and k are 1 + k samples that
        // each go on by step. 32 bits, wrapping, and out takes the low bits.
        var prev = 0,
            i = 0,
            z,
            run;
        while (r.pos < end) {
            z = r.uint32();
            run = 1;
            if (z) prev = (prev + ((z >>> 1) ^ -(z & 1))) | 0;
            else run += r.uint32();
            if (i + run > n) throw new Error('a column of more samples than its block');
            for (; run--; i++) {
                prev = (prev + step) | 0;
                if (i >= skip) out[at + i - skip] = prev;
            }
        }
        if (r.pos != end || i != n) throw new Error('a column of ' + i + ' samples in a block of ' + n);
    }

    function decode(buf, at) {
        // /graph.pb's bytes (ArrayBuffer or Uint8Array, not gzipped), read at time at (ms), as the log held: the head,
        // seq (the number of its first sample), n samples, each column a typed array of COLUMNS in the units of the
        // device's log, and epoch, so that sample i ended at epoch + t[i] * 1000 ms. As graphpb.py reads it: a block
        // that starts before the end of the one before gives only its samples after that, and at a gap, where blocks
        // went from the device while it sent, all before it is left out. A field it does not know is skipped, so a
        // newer firmware can add one. Anything else not as heatlog.proto has it throws, a reply cut short among them.
        var r = pb.Reader.create(buf instanceof Uint8Array ? buf : new Uint8Array(buf)),
            d = { version: 0, interval: 0, table: '', boot: 0, begin: 0, now: 0, states: [], subs: [] },
            blocks = [],
            seq = null,
            n = 0,
            tag,
            len;
        function skip() {
            r.skipType(tag & 7, 0, tag >>> 3);
        }
        while (r.pos < r.len) {
            tag = r.uint32(); // Field number and wire type: one of another type is one it does not know
            if (tag == 8) d.version = r.uint32();
            else if (tag == 16) d.interval = r.uint32();
            else if (tag == 26) d.table = r.string();
            else if (tag == 37) d.boot = r.fixed32();
            else if (tag == 40) d.begin = r.uint32();
            else if (tag == 48) d.now = r.uint32();
            else if (tag == 58) d.states.push(r.string());
            else if (tag == 66) d.subs.push(r.string());
            else if (tag == 74) {
                len = r.uint32();
                blocks.push({ pos: r.pos, end: r.pos + len, seq: 0, n: 0 });
                r.skip(len);
            } else skip();
        }
        if (d.version != 1 || !d.interval) throw new Error('heat log version ' + d.version + ', this reads 1');
        var keep = [];
        blocks.forEach(function (b) {
            // Which blocks are kept, from which of their samples, and where those go
            r.pos = b.pos;
            while (r.pos < b.end) {
                tag = r.uint32();
                if (tag == 8) b.seq = r.uint32();
                else if (tag == 16) b.n = r.uint32();
                else skip();
            }
            if (r.pos != b.end) throw new Error('a block longer than it says');
            if (keep.length && b.seq > seq + n) keep = []; // A gap
            if (!keep.length) {
                seq = b.seq;
                n = 0;
            }
            b.skip = seq + n - b.seq;
            b.at = n;
            n += Math.max(0, b.n - b.skip);
            keep.push(b);
        });
        COLUMNS.forEach(function (c, j) {
            d[c] = column(j, n);
        });
        keep.forEach(function (b) {
            var seen = 0,
                j;
            r.pos = b.pos;
            while (r.pos < b.end) {
                tag = r.uint32();
                j = (tag >>> 3) - 3;
                if ((tag & 7) != 2 || j < 0 || j >= COLUMNS.length) {
                    skip();
                    continue;
                }
                if (seen & (1 << j)) throw new Error('column ' + COLUMNS[j] + ' twice in a block');
                seen |= 1 << j;
                len = r.uint32();
                if (r.pos + len > b.end) throw new Error('a column longer than its block');
                unpack(r, r.pos + len, d[COLUMNS[j]], b.at, b.skip, b.n, j ? 0 : d.interval);
            }
            if (b.n && seen != (1 << COLUMNS.length) - 1) throw new Error('a block with a column left out');
        });
        d.seq = seq == null ? d.begin : seq;
        d.n = n;
        d.epoch = at - d.now * 1000;
        return d;
    }

    function fromJson(j, at) {
        // A log as /graph.json gave it (a saved log, or preview.py's), read at time at (ms), as the log held, as
        // decode() gives it. It has the age of each sample only: its t counts in seconds since 1970, so that the
        // replies of one saved log line up as the device's do. A column it lacks, as a log of older firmware may, is
        // not known throughout, and with no sub column there is no sub-state.
        var ago = j.ago || [],
            n = ago.length,
            now = Math.round(at / 1000),
            d = {
                interval: j.interval || 15,
                table: j.table || '',
                boot: j.boot,
                begin: j.begin != null ? j.begin : j.seq || 0,
                now: now,
                states: j.states || ['off'],
                subs: (j.sub && j.subs) || [''],
                seq: j.seq || 0,
                n: n,
                epoch: at - now * 1000
            };
        COLUMNS.forEach(function (c, k) {
            var a = (d[c] = column(k, n)),
                v = j[c] || [],
                none = k < 21 ? NONE : k >= 23 ? NONE8 : 0;
            for (var i = 0; i < n; i++) a[i] = k ? (v[i] != null ? v[i] : none) : now - Math.round(ago[i]);
        });
        return d;
    }

    function read(buf, at) {
        // A reply of /graph.pb, or a log as /graph.json gave it, told by its first byte, read at time at (ms), as the
        // log held
        var u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf),
            i = 0;
        while (i < u8.length && (u8[i] == 32 || u8[i] == 9 || u8[i] == 10 || u8[i] == 13)) i++; // White space of JSON
        return u8[i] == 123 ? fromJson(JSON.parse(new TextDecoder().decode(u8)), at) : decode(u8, at);
    }

    function latest(get) {
        // get(url, init), fetch as it is, that aborts the one before if that has not ended, as only the latest is
        // wanted: the device then stops sending it. abort() aborts the one going.
        var ctl = null;
        function f(url) {
            if (ctl) ctl.abort();
            ctl = new AbortController();
            return get(url, { signal: ctl.signal });
        }
        f.abort = function () {
            if (ctl) ctl.abort();
        };
        return f;
    }

    function merge(d, e, span) {
        // The log held d and the reply e of the samples since: one log, in which a sample held keeps its time. Of e
        // only the samples after the last one held are taken, as a reply may start at the start of the block that holds
        // the first sample asked for. Samples the device no longer holds are left out, and samples older than span (s,
        // 0 for any age), but no more of those than are added, so that a log longer than the span, as a reply to span=
        // that starts early at its block is, keeps its length as it moves on.
        var drop = Math.min(d.n, Math.max(0, e.begin - d.seq)),
            skip = Math.min(e.n, Math.max(0, d.seq + d.n - e.seq)),
            most = Math.min(d.n, drop + e.n - skip),
            o = {},
            c;
        while (span && drop < most && e.now - d.t[drop] > span) drop++;
        for (c in e) o[c] = e[c];
        COLUMNS.forEach(function (c) {
            var a = (o[c] = new e[c].constructor(d.n - drop + e.n - skip));
            a.set(d[c].subarray(drop, d.n));
            a.set(e[c].subarray(skip, e.n), d.n - drop);
        });
        o.seq = d.seq + drop;
        o.n = d.n - drop + e.n - skip;
        o.epoch = d.epoch;
        return o;
    }

    function prep(d, F) {
        // The log d as series in the units shown (F for Fahrenheit): each a Float64Array, NaN for not known
        var k = d.n,
            m = { d: d, k: k, iv: d.interval * 1000 },
            per = 3600 / d.interval,
            i;
        function series(f) {
            // f(i) for each sample
            var o = new Float64Array(k);
            for (var i = 0; i < k; i++) o[i] = f(i);
            return o;
        }
        function raw(a, ok) {
            // A column of the log as it is, where ok(i) if ok is given
            return function (i) {
                return a[i] == NONE || (ok && !ok(i)) ? NaN : a[i];
            };
        }
        function held(a) {
            // Whether column a has a value anywhere
            for (var i = 0; i < k; i++) if (a[i] != NONE) return true;
            return false;
        }
        m.t = series(function (i) {
            return d.epoch + d.t[i] * 1000;
        });
        var st = (m.st = function (i) {
            return d.states[d.state[i]];
        });
        var sb = (m.sb = function (i) {
            return d.subs[d.sub[i]] || '';
        });
        function cold(i) {
            return st(i) == 'cold';
        }
        function notCold(i) {
            return !cold(i);
        }
        function notNone(i) {
            // Something of demand control: not in target control, and running, as a sample that ends not running still
            // has the mean of what ran before it
            return !cold(i) && st(i) != 'off';
        }
        function tc(f) {
            return series(function (i) {
                var v = f(i);
                return F ? v * 0.018 + 32 : v / 100;
            });
        }
        function td(f) {
            // A difference of temperatures: no offset in Fahrenheit
            return series(function (i) {
                var v = f(i);
                return F ? v * 0.018 : v / 100;
            });
        }
        function at(a) {
            return function (i) {
                return a[i];
            };
        }
        // Demand level: the demand.table entry in use, by its name there ("95", "100q", "100")
        var tab = (m.tab = {});
        m.levels = [];
        (d.table || '').split(',').forEach(function (e) {
            var p = e.split(':');
            if (p.length != 2) return;
            tab[p[0]] = +p[1];
            m.levels.push(p[0]);
        });
        m.lev = [];
        for (i = 0; i < k; i++) {
            var v = d.demand[i],
                q = d.quiet[i],
                key = v != 100 ? String(v) : q == NONE8 ? null : q ? '100q' : '100';
            m.lev.push(v != NONE && st(i) == 'demand' && key != null && key in tab ? key : null);
        }
        m.levW = series(function (i) {
            return m.lev[i] != null ? tab[m.lev[i]] : st(i) == 'idle' ? 0 : NaN;
        });
        m.levH = series(function (i) {
            var w = m.levW[i];
            return w === 0 ? 0 : !known(w) || d.scale[i] == NONE ? NaN : Math.round((w * d.scale[i]) / 100);
        });
        m.room = tc(raw(held(d.smoothed) ? d.smoothed : d.room));
        m.target = tc(raw(d.target));
        m.effective = tc(raw(d.effective));
        // Drawn only when it is away from the target somewhere, as the curve makes it
        var away = false;
        for (i = 0; i < k && !away; i++)
            away = d.effective[i] != NONE && d.target[i] != NONE && d.effective[i] != d.target[i];
        m.effshow = away ? m.effective : new Float64Array(k).fill(NaN);
        m.setpoint = tc(raw(d.setpoint));
        m.outdoor = tc(raw(d.outdoor));
        // The outdoor temperature as the controller has it, which is what its rules act on: averaged over half an hour
        // (HEATCTL_OUTDOOR_SMOOTH) and held through a defrost and the hold after it, when the unit's reading jumps
        var so = NaN;
        m.outs = tc(function (i) {
            var v = d.outdoor[i];
            if (v != NONE && sb(i) != 'defrost' && sb(i) != 'hold') {
                var dt = i ? d.t[i] - d.t[i - 1] : 0;
                so = known(so) ? so + ((v - so) * dt) / (1800 + dt) : v;
            }
            return so;
        });
        // Beside the setpoint of target control, which it moves
        m.couts = series(function (i) {
            return cold(i) ? m.outs[i] : NaN;
        });
        m.liquid = tc(raw(d.liquid));
        m.intake = tc(raw(d.intake));
        // The integral is watts of heat in demand control, the average room in target control
        m.avg = tc(raw(d.integral, cold));
        // The heat target is watts in demand control; in target control it is the setpoint the PI loop asks for, which
        // the setpoint follows in steps of 0.5
        m.heattarget = series(raw(d.heattarget, notNone));
        m.asked = tc(raw(d.heattarget, cold));
        m.coldset = tc(raw(d.setpoint, cold));
        m.integral = series(raw(d.integral, notCold));
        m.heatw = series(raw(d.heatw, notNone)); // In target control a placeholder, the heat of the top level
        var heatw = raw(d.heatw);
        m.prop = series(function (i) {
            return heatw(i) - m.integral[i];
        });
        // Target control's PI loop: its integral is in the heat deficit column there, in 0.001, and the proportional
        // is the setpoint asked for less it. A log from before that has none there: then the proportional is kp (in
        // 0.01 there) times the effective target less the average room, and the integral the setpoint asked for less
        // that, to 0.02 or so. None in a log with no kp in target control.
        var ci = series(function (i) {
            return cold(i) && d.deficit[i] != NONE ? d.deficit[i] / 10 : NaN;
        });
        var u = raw(d.heattarget),
            cp = series(function (i) {
                var v = d.kp[i],
                    e = d.effective[i],
                    a = d.integral[i];
                if (known(ci[i])) return u(i) - ci[i];
                return !cold(i) || v == NONE || e == NONE || a == NONE ? NaN : (v / 100) * (e - a);
            });
        m.cprop = td(at(cp));
        m.cint = tc(function (i) {
            return known(ci[i]) ? ci[i] : u(i) - cp[i];
        });
        m.deficit = series(raw(d.deficit, notCold));
        // What cold.ff has moved the integral by is in the scale column in target control, in 0.001. Not drawn while
        // it has moved nothing, as with cold.ff 0.
        var cf = series(function (i) {
            return cold(i) && d.scale[i] != NONE ? d.scale[i] / 10 : NaN;
        });
        m.cff = cf.some(function (v) {
            return v;
        })
            ? td(at(cf))
            : cf.fill(NaN);
        // The integral less it is what the room error alone has made of the integral: all of it with cold.ff 0
        m.croom = series(function (i) {
            return m.cint[i] - (m.cff[i] || 0);
        });
        // The unit's own room less its setpoint, in target control: what the unit's thermostat acts on
        m.unitgap = td(function (i) {
            return !cold(i) || d.intake[i] == NONE || d.setpoint[i] == NONE ? NaN : d.intake[i] - d.setpoint[i];
        });
        // As logged: drawn as they are, and what the heat output and the COP are worked out from
        m.power = series(raw(d.power));
        m.heatout = series(raw(d.heatout));
        m.comp = series(raw(d.comp));
        m.fan = series(raw(d.fan));
        m.hm = runmean(m.heatout, null, 2 * per, per / 2);
        m.cop = series(function (i) {
            var p = m.power[i];
            return !known(p) || p < 100 || sb(i) == 'defrost' ? NaN : m.heatout[i] / p;
        });
        m.cm = runmean(m.heatout, m.power, 6 * per, per / 2);
        m.scale = series(function (i) {
            return d.scale[i] == NONE || cold(i) ? NaN : d.scale[i] / 100;
        });
        function runs(f) {
            // Runs of samples with the same f(i), from the start of the first sample to the end of the last
            var out = [],
                cur = null;
            for (var i = 0; i < k; i++) {
                var v = f(i);
                if (cur && cur.v === v) cur.b = m.t[i];
                else {
                    cur = v == null ? null : { a: m.t[i] - m.iv, b: m.t[i], v: v };
                    if (cur) out.push(cur);
                }
            }
            return out;
        }
        m.runs = runs(function (i) {
            return SHADED[sb(i)] ? sb(i) : SHADED[st(i)] ? st(i) : null;
        });
        // The overview also has where target control ran, which the strips leave unshaded
        m.ovRuns = runs(function (i) {
            return SHADED[sb(i)] ? sb(i) : SHADED[st(i)] || cold(i) ? st(i) : null;
        });
        m.levRuns = runs(function (i) {
            return m.lev[i];
        });
        // Quiet outdoor in target control (in demand control it is in the name of the level), and the fan setting
        m.quietRuns = runs(function (i) {
            return !cold(i) || d.quiet[i] == NONE8 ? null : d.quiet[i] ? 'on' : 'off';
        });
        m.fanRuns = runs(function (i) {
            return d.fanset[i] == NONE8 ? null : FAN[d.fanset[i]];
        });
        m.tune = function (i) {
            var v = d.kp[i],
                ti = d.ti[i];
            if (v == NONE) return '';
            return (
                'kp ' +
                (cold(i) ? v / 100 + ' ℃/℃' : v + ' W/℃') + // In target control ℃ of setpoint per ℃, in 0.01
                (ti && ti != NONE ? ', ti ' + ti + ' min' : ', no integral')
            );
        };
        m.marks = []; // Changes of kp or ti, in demand control and in target control, each against its own
        var last = {};
        for (i = 0; i < k; i++) {
            var tu = m.tune(i),
                mode = st(i);
            if (!tu) continue;
            if (last[mode] && last[mode] != tu) m.marks.push({ t: m.t[i] - m.iv, s: tu, mode: mode });
            last[mode] = tu;
        }
        return m;
    }

    function levelPower(m, i0, i1) {
        // Power drawn at each demand level in samples i0 to i1: steady running only, two minutes into a level
        var d = m.d,
            by = {},
            settle = Math.round(120 / d.interval),
            i,
            j;
        for (i = i0; i <= i1; i++) {
            var lv = m.lev[i],
                ok = lv != null && known(m.power[i]);
            for (j = 0; ok && j <= settle; j++) ok = i - j >= 0 && m.lev[i - j] === lv && m.sb(i - j) == '';
            if (ok) (by[lv] = by[lv] || []).push(m.power[i]);
        }
        return m.levels
            .filter(function (key) {
                return by[key] && by[key].length >= settle;
            })
            .map(function (key) {
                var s = by[key].sort(function (a, b) {
                    return a - b;
                });
                return {
                    key: key,
                    table: m.tab[key],
                    n: s.length,
                    median: quantile(s, 0.5),
                    lo: quantile(s, 0.1),
                    hi: quantile(s, 0.9)
                };
            });
    }

    function modes(m, i0, i1) {
        // Whether demand control and target control ran in samples i0 to i1
        var o = { demand: false, cold: false };
        for (var i = i0; i <= i1; i++) if (m.st(i) in o) o[m.st(i)] = true;
        return o;
    }

    function offTarget(m, i0, i1, bin) {
        // The average room less the effective target in target control, out of a defrost, in samples i0 to i1: how
        // many in each bin, centred on whole bins, and the median
        var v = [],
            by = {},
            i;
        for (i = i0; i <= i1; i++)
            if (m.st(i) == 'cold' && m.sb(i) != 'defrost' && known(m.avg[i]) && known(m.effective[i]))
                v.push(m.avg[i] - m.effective[i]);
        v.sort(function (a, b) {
            return a - b;
        });
        v.forEach(function (e) {
            var j = Math.round(e / bin);
            by[j] = (by[j] || 0) + 1;
        });
        var bins = [];
        if (v.length)
            for (i = Math.round(v[0] / bin); i <= Math.round(v[v.length - 1] / bin); i++)
                bins.push({ x: i * bin, n: by[i] || 0 });
        return { n: v.length, bins: bins, median: v.length ? quantile(v, 0.5) : null };
    }

    function integralByOutdoor(m, i0, i1) {
        // Target control's integral and the outdoor temperature, each the mean over an hour of the clock, for every
        // hour in samples i0 to i1 with half an hour or more of both in target control
        var out = [],
            cur = null,
            need = 1800 / m.d.interval;
        function done() {
            if (cur && cur.n >= need) out.push({ t: cur.h * 36e5, integral: cur.si / cur.n, outdoor: cur.so / cur.n });
        }
        for (var i = i0; i <= i1; i++) {
            var h = Math.floor(m.t[i] / 36e5);
            if (!cur || cur.h != h) {
                done();
                cur = { h: h, n: 0, si: 0, so: 0 };
            }
            if (m.st(i) == 'cold' && known(m.cint[i]) && known(m.outdoor[i])) {
                cur.n++;
                cur.si += m.cint[i];
                cur.so += m.outdoor[i];
            }
        }
        done();
        return out;
    }

    function integralSlope(pts, span) {
        // The least-squares line through the points of integralByOutdoor: its slope is how much the setpoint that holds
        // the room changes per degree outdoors, which is what cold.ff is. The integral runs behind a change of
        // weather by what cold.ff does not give at once, so the slope lies between cold.ff and what the house asks
        // for. null with fewer than 12 hours, or with less than span between the coldest and the mildest of them.
        var n = pts.length,
            sx = 0,
            sy = 0,
            sxx = 0,
            sxy = 0,
            lo = Infinity,
            hi = -Infinity;
        pts.forEach(function (p) {
            sx += p.outdoor;
            sy += p.integral;
            sxx += p.outdoor * p.outdoor;
            sxy += p.outdoor * p.integral;
            lo = Math.min(lo, p.outdoor);
            hi = Math.max(hi, p.outdoor);
        });
        if (n < 12 || hi - lo < span) return null;
        var slope = (n * sxy - sx * sy) / (n * sxx - sx * sx),
            at = (sy - slope * sx) / n;
        return { slope: slope, n: n, lo: lo, hi: hi, a: at + slope * lo, b: at + slope * hi };
    }

    function defrostStarts(m, i0, i1) {
        var out = [];
        for (var i = Math.max(1, i0); i <= i1; i++) if (m.sb(i) == 'defrost' && m.sb(i - 1) != 'defrost') out.push(i);
        return out;
    }

    function figures(m, i0, i1) {
        // Samples i0 to i1 in figures: how long they are (h), the electricity drawn and the heat given (kWh), the COP
        // with the defrosts counted in, the defrosts and their share of the time, and the mean, the least and the
        // most of the outdoor temperature drawn and of the room less the effective target. null for what the log has
        // none of.
        var d = m.d,
            h = d.interval / 3600,
            n = i1 - i0 + 1,
            sh = 0, // Heat output and power where the log has both
            sp = 0,
            def = 0;
        function stat() {
            return { s: 0, n: 0, lo: Infinity, hi: -Infinity };
        }
        function add(o, v) {
            o.s += v;
            o.n++;
            if (v < o.lo) o.lo = v;
            if (v > o.hi) o.hi = v;
        }
        function end(o) {
            return o.n ? { mean: o.s / o.n, lo: o.lo, hi: o.hi } : null;
        }
        var power = stat(),
            heat = stat(),
            out = stat(),
            room = stat();
        for (var i = i0; i <= i1; i++) {
            var p = m.power[i],
                q = m.heatout[i];
            if (known(p)) add(power, p);
            if (known(q)) add(heat, q);
            if (known(p) && known(q)) {
                sh += q;
                sp += p;
            }
            if (m.sb(i) == 'defrost') def++;
            if (known(m.outs[i])) add(out, m.outs[i]);
            if (known(m.room[i]) && known(m.effective[i])) add(room, m.room[i] - m.effective[i]);
        }
        return {
            hours: n * h,
            kwh: power.n ? (power.s * h) / 1000 : null,
            heat: heat.n ? (heat.s * h) / 1000 : null,
            cop: sp > 0 ? sh / sp : null,
            defrosts: defrostStarts(m, i0, i1).length,
            defrost: n > 0 ? def / n : 0,
            outdoor: end(out),
            room: end(room)
        };
    }

    function cycles(m, starts) {
        // COP, outdoor temperature and length (minutes) of each defrost cycle, from one defrost start to the next, the
        // defrost counted in
        var d = m.d,
            out = [];
        for (var j = 0; j + 1 < starts.length; j++) {
            var sh = 0,
                sp = 0,
                so = 0,
                n = 0,
                no = 0;
            for (var i = starts[j]; i < starts[j + 1]; i++) {
                if (known(m.heatout[i]) && known(m.power[i])) {
                    sh += m.heatout[i];
                    sp += m.power[i];
                    n++;
                }
                if (known(m.outdoor[i])) {
                    so += m.outdoor[i];
                    no++;
                }
            }
            if (n > (starts[j + 1] - starts[j]) / 2 && sp > 0 && no)
                out.push({ outdoor: so / no, cop: sh / sp, min: ((starts[j + 1] - starts[j]) * d.interval) / 60 });
        }
        return out;
    }

    function through(m, starts, before, after) {
        // Room temperature through each defrost, from where it stood when the defrost began: before to after (minutes)
        var per = 60 / m.d.interval,
            a0 = -before * per,
            a1 = after * per,
            lines = [],
            j;
        starts.forEach(function (s) {
            if (!known(m.room[s])) return;
            var ln = [];
            for (j = a0; j <= a1; j++) {
                var v = s + j >= 0 && s + j < m.k ? m.room[s + j] : null;
                ln.push(known(v) ? v - m.room[s] : null);
            }
            lines.push(ln);
        });
        var median = [],
            low = null;
        for (j = 0; j <= a1 - a0; j++) {
            var v = lines
                .map(function (l) {
                    return l[j];
                })
                .filter(function (v) {
                    return v != null;
                });
            v.sort(function (a, b) {
                return a - b;
            });
            median.push(v.length ? quantile(v, 0.5) : null);
            if (v.length && (!low || median[j] < low.v)) low = { j: j, min: (a0 + j) / per, v: median[j] };
        }
        return { per: per, a0: a0, lines: lines, median: median, low: low };
    }

    function base(v, i0, i1) {
        // The first value from i0 to i1, for a line drawn as its change since the left edge. 0 with none there.
        for (var i = i0; i <= i1; i++) if (known(v[i])) return v[i];
        return 0;
    }

    function path(t, v, step, x, y, i0, i1, width) {
        // SVG path through samples i0 to i1, x(t) and y(v) in pixels, broken where a value is not known. A stepped line
        // holds each value back to the sample before. With more than two samples a pixel it draws the least and most of
        // each pixel column.
        var o = '',
            pen = false,
            i,
            px,
            py;
        if (i1 - i0 < 2 * width) {
            for (i = i0; i <= i1; i++) {
                if (!known(v[i])) {
                    pen = false;
                    continue;
                }
                px = x(t[i]).toFixed(1);
                py = y(v[i]).toFixed(1);
                o += !pen ? 'M' + px + ',' + py : step ? 'V' + py + 'H' + px : 'L' + px + ',' + py;
                pen = true;
            }
            return o;
        }
        var b = null,
            f,
            la,
            mn,
            mx;
        function flush() {
            if (b == null) return;
            var yf = y(f).toFixed(1);
            o += !pen ? 'M' + b + ',' + yf : step ? 'V' + yf + 'H' + b : 'L' + b + ',' + yf;
            if (mn != mx) o += 'V' + y(mn).toFixed(1) + 'V' + y(mx).toFixed(1) + 'V' + y(la).toFixed(1);
            pen = true;
            b = null;
        }
        for (i = i0; i <= i1; i++) {
            if (!known(v[i])) {
                flush();
                pen = false;
                continue;
            }
            px = Math.round(x(t[i]));
            if (px !== b) {
                flush();
                b = px;
                f = mn = mx = v[i];
            }
            la = v[i];
            if (la < mn) mn = la;
            if (la > mx) mx = la;
        }
        flush();
        return o;
    }

    return {
        COLUMNS: COLUMNS,
        NONE: NONE,
        NONE8: NONE8,
        FAN: FAN,
        known: known,
        decode: decode,
        fromJson: fromJson,
        read: read,
        latest: latest,
        merge: merge,
        prep: prep,
        levelPower: levelPower,
        modes: modes,
        offTarget: offTarget,
        integralByOutdoor: integralByOutdoor,
        integralSlope: integralSlope,
        defrostStarts: defrostStarts,
        figures: figures,
        cycles: cycles,
        through: through,
        base: base,
        path: path
    };
})();
if (typeof module != 'undefined') module.exports = Graph;

// The page: the page gives an empty <div id=graph> and F (1 for Fahrenheit)
if (typeof document != 'undefined' && typeof d3 != 'undefined')
    (function () {
        'use strict';
        var F = +window.F || 0,
            U = F ? '℉' : '℃',
            known = Graph.known;
        var C = {
            red: '#e34948',
            blue: '#2a78d6',
            orange: '#eb6834',
            aqua: '#1baf7a',
            yellow: '#eda100',
            green: '#008300',
            violet: '#6250d6',
            ink: '#0b0b0b',
            ink2: '#52514e',
            muted: '#898781',
            grid: '#e1e0d9',
            axis: '#c3c2b7'
        };
        var RAMP = [
            '#cde2fb',
            '#b7d3f6',
            '#9ec5f4',
            '#86b6ef',
            '#6da7ec',
            '#5598e7',
            '#3987e5',
            '#2a78d6',
            '#256abf',
            '#1c5cab',
            '#184f95',
            '#104281',
            '#0d366b'
        ]; // Level lane, lighter to darker for more watts
        var SHADE = {
            defrost: ['#bdf', 'Defrost'],
            hold: ['#cfc', 'Hold after a defrost'],
            rest: ['#fcc', 'Rest after a defrost loop'],
            idle: ['#e4e4e4', 'Heating off'],
            cold: ['#dcf', 'Target control'],
            nosensor: ['#fe9', 'No room reading']
        };
        var STATE = {
            off: 'Not running',
            idle: 'Heating off',
            demand: 'Demand control',
            cold: 'Target control',
            nosensor: 'No room reading'
        };
        var SUB = { defrost: 'defrosting', hold: 'hold after a defrost', rest: 'rest after a defrost loop' };
        var FONT = 'sans-serif',
            L = 46,
            R = 12,
            MINSPAN = 6e5, // Plot margins (px), least range shown (ms)
            LOAD = 43200; // Least of the log loaded (s), and the range shown unless another is chosen
        var Q = new URLSearchParams(location.search),
            RF = +Q.get('refresh') || 0,
            SP = Q.get('span') == 'all' ? 0 : +Q.get('span') || LOAD;
        var M,
            W,
            pw,
            dom,
            T0,
            T1,
            I0,
            I1,
            H = null,
            OFF = {},
            strips = [],
            plots = [],
            raf = 0,
            anT = 0,
            rfT = 0,
            rzT = 0;
        var D, // The device's log as loaded so far, the span (s) asked for, 0 for all, and the fetch of it
            LS,
            ldN = 0,
            get = Graph.latest(function (url, init) {
                return fetch(url, init);
            });
        var xFull,
            zoom,
            brush,
            ovB,
            lanes = [],
            saved = false;
        if (RF < 0) RF = 0;
        if (RF && RF < 5) RF = 5;

        var root = d3.select('#graph');
        root.append('style').text(
            [
                '#graph{max-width:1000px;font-size:14px}',
                '#graph h2{font-size:15px;margin:0}',
                '#graph h3{font-size:13px;margin:0}',
                '#graph .keys{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12px;margin:6px 0}',
                '#graph .keys i{display:inline-block;width:14px;height:10px;border:1px solid #0002;margin-right:5px}',
                '#graph .bar{position:sticky;top:0;z-index:2;background:#fff;border-radius:6px;padding:5px 10px}',
                '#graph .bar{margin:6px 0;font-size:13px;box-shadow:0 1px 3px #0004;min-height:18px}',
                '#graph .bar{font-variant-numeric:tabular-nums}',
                '#graph .g{background:#fff;border-radius:6px;padding:8px 0 4px;margin-bottom:10px}',
                '#graph .gh{padding:0 12px 2px;display:flex;flex-wrap:wrap;gap:2px 10px;align-items:baseline}',
                '#graph .gh span{color:#52514e;font-size:12px}',
                '#graph .hd{display:flex;flex-wrap:wrap;gap:1px 12px;align-items:center;padding:4px 12px 0 46px}',
                '#graph .hd{font-size:12px;min-height:22px}',
                '#graph .un{color:#52514e;font-weight:bold}',
                '#graph .hint{color:#898781}',
                '#graph .li{font:inherit;color:#52514e;background:none;border:0;box-shadow:none;min-height:0}',
                '#graph .li{padding:1px 0}',
                '#graph .li{display:inline-flex;align-items:center;gap:5px;cursor:pointer}',
                '#graph .li[disabled]{cursor:default}',
                '#graph .li[aria-pressed=false]{opacity:.45;text-decoration:line-through}',
                '#graph .li b{color:#000;font-variant-numeric:tabular-nums;min-width:3ch}',
                '#graph svg{display:block}',
                '#graph svg.plot{touch-action:pan-y;cursor:crosshair}',
                '#graph .an{display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr))}',
                '#graph .an{gap:6px 14px;padding:4px 12px}',
                '#graph .an p{font-size:12px;color:#52514e;margin:1px 0 2px}',
                '#graph .an svg{width:100%;height:auto}',
                '#graph .fig{display:flex;flex-wrap:wrap;gap:8px 26px;padding:4px 12px 8px}',
                '#graph .fig span{display:block;font-size:12px;color:#52514e}',
                '#graph .fig b{display:block;font-size:18px;font-variant-numeric:tabular-nums}',
                '#graph #zb button[aria-pressed=true]{font-weight:bold}'
            ].join('')
        );
        var msg = root.append('p').text('Loading…');
        var ctl = root.append('p'),
            zb = ctl.append('span').attr('id', 'zb').attr('hidden', true);
        zb.append('span').text('Show ');
        [
            [0, 'All'],
            [1209600, '2 weeks'],
            [604800, '1 week'],
            [259200, '3 days'],
            [86400, '1 day'],
            [43200, '12 h'],
            [10800, '3 h']
        ].forEach(function (b) {
            zb.append('button').attr('data-s', b[0]).text(b[1]);
            zb.append('span').text(' ');
        });
        ctl.append('span').text(' Refresh ');
        var rf = ctl.append('select');
        [
            [0, 'Off'],
            [15, '15 s'],
            [30, '30 s'],
            [60, '1 min'],
            [300, '5 min']
        ].forEach(function (o) {
            rf.append('option').attr('value', o[0]).text(o[1]);
        });
        if (RF && [15, 30, 60, 300].indexOf(RF) < 0)
            rf.append('option')
                .attr('value', RF)
                .text(RF + ' s');
        rf.property('value', RF).on('change', function () {
            RF = +this.value;
            address();
            clearTimeout(rfT);
            if (RF && !saved) rfT = setTimeout(load, RF * 1000);
        });
        ctl.append('span').text(' Saved log ');
        ctl.append('input')
            .attr('type', 'file')
            .attr('accept', '.json,.pb,application/json,application/x-protobuf')
            .on('change', function () {
                var f = this.files[0];
                if (!f) return;
                get.abort();
                f.arrayBuffer()
                    .then(function (buf) {
                        var d = Graph.read(buf, f.lastModified);
                        saved = true; // A saved log stays until the page is loaded again
                        clearTimeout(rfT);
                        show(d);
                    })
                    .catch(function (e) {
                        msg.text('Could not read the log: ' + e);
                    });
            });
        function key(to, k) {
            var s = to.append('span');
            s.append('i').style('background', SHADE[k][0]);
            s.append('span').text(SHADE[k][1]);
        }
        var keys = root.append('div').attr('class', 'keys');
        Object.keys(SHADE).forEach(function (k) {
            if (k != 'cold') key(keys, k); // Shaded on the log loaded only, and its key is there
        });
        var bar = root.append('div').attr('class', 'bar');
        var ovS = root.append('section').attr('class', 'g'),
            ovH = ovS.append('div').attr('class', 'hd');
        ovH.append('span').attr('class', 'un').text('Log loaded, room temperature');
        ovH.append('span').attr('class', 'hint').text('drag across it to choose the range shown below');
        key(ovH.append('span').attr('class', 'keys').style('margin', 0), 'cold');
        var ov = ovS.append('svg').attr('font-family', FONT);
        var charts = root.append('div');
        var anS = root.append('section').attr('class', 'g'),
            anH = anS.append('div').attr('class', 'gh');
        anH.append('h2').text('The range shown, summed up');
        anH.append('span').text('These follow the range chosen above.');
        var fg = anS.append('div').attr('class', 'fig'),
            an = anS.append('div').attr('class', 'an');
        root.append('p').text(
            [
                'One sample every 15 s, kept until a restart.',
                'Every strip has one scale and all share the time axis, so a defrost lines up down the page.',
                'Move the pointer over a strip, or tap it, and every legend shows its value at that moment.',
                'Click a legend entry to show or hide it.',
                'Drag to pan, ctrl+scroll or pinch to zoom, double-click for all that is loaded.',
                'The last 12 hours are loaded at first. All, or a longer range, loads that much of the log.',
                'Refresh adds the new samples at the chosen interval and keeps the range shown.',
                'A dashed line marks a change of kp or ti, in demand control or in target control.',
                'In target control a PI loop asks for a setpoint: kp times the effective target less the average',
                'room, the proportional, plus the integral, which adds up the effective target less the room itself.',
                'The setpoint the unit is given follows it in steps of 0.5 ℃, and the unit’s own thermostat then works',
                'on its own room reading less that setpoint.',
                'The integral is drawn in two parts, each as its change since the left edge of the range shown: what',
                'the room has made of it, and what cold.ff has moved it by with the outdoor temperature.',
                'Quiet outdoor and the fan setting have a band of their own when they change in the log loaded.',
                'Heat request and its integral are watts of heat.',
                'Heat target is the heat request and the making up, over some hours, for what defrosts cost.',
                'Heat deficit is the heat target less the heat given so far: demand steps up to make it up.',
                'The demand level line is the heat the controller takes the level in use to give.',
                'Beside the power it is the level’s watts in demand.table.',
                'Heat output and COP are estimates from the fan speed, the unit’s own room reading and the liquid',
                'temperature.',
                'The 2 h mean heat output and the 6 h mean COP count the defrosts in.',
                'Saved log shows a log saved earlier in place of the device’s log: a /graph.pb, or the JSON the',
                'heat-review skill saves.'
            ].join(' ')
        );

        function address() {
            // Keep the refresh and the range chosen with the buttons in the address, for a reload or a bookmark
            var sp = SP == LOAD ? '' : 'span=' + (SP || 'all'),
                q = (RF ? 'refresh=' + RF : '') + (RF && sp ? '&' : '') + sp;
            history.replaceState(null, '', location.pathname + (q ? '?' + q : ''));
        }

        // ---- which strips, in which groups ----
        function S(name, v, c, o) {
            return Object.assign({ name: name, v: v, c: c, w: 2 }, o || {});
        }
        function laneOn(ln) {
            // One that says little while it stays as it is has a band only when it changes in the log
            return ln.runs.some(function (r) {
                return !ln.vary || r.v != ln.runs[0].v;
            });
        }
        function groupsFor(m) {
            var dem = any({ v: m.heatw }), // Demand control, or heating off, somewhere in the log
                ws = m.levels.map(function (k) {
                    return m.tab[k];
                }),
                w0 = d3.min(ws),
                w1 = d3.max(ws),
                quiet = {
                    unit: 'Quiet outdoor',
                    hint: 'in target control, darker where it is off',
                    runs: m.quietRuns,
                    vary: 1,
                    ix: function (v) {
                        return v == 'on' ? 3 : 9;
                    }
                };
            var g = [
                {
                    title: 'Room',
                    sub: 'Is the room at the target, and what the weather is doing.',
                    strips: [
                        {
                            unit: U,
                            h: 220,
                            dp: 2,
                            series: [
                                S('Room', m.room, C.red),
                                S('Target', m.target, C.blue, { step: 1 }),
                                S('Effective target', m.effshow, C.blue, { step: 1, dash: '5 4', w: 1.5 }),
                                S('Average room', m.avg, C.violet)
                            ]
                        },
                        { unit: 'Outdoor, ' + U, h: 96, dp: 1, one: 1, series: [S('Outdoor', m.outs, C.blue)] }
                    ]
                },
                {
                    title: 'Setpoint wanted and given',
                    sub:
                        'Target control. The setpoint given follows the setpoint asked for in steps of 0.5 ℃. ' +
                        'Change is since the left edge.',
                    strips: [
                        {
                            unit: 'Setpoint, ' + U,
                            h: 150,
                            dp: 2,
                            marks: 'cold',
                            series: [
                                S('Setpoint asked for', m.asked, C.orange),
                                S('Setpoint', m.coldset, C.ink, { step: 1, w: 1.5 })
                            ]
                        },
                        {
                            // What the setpoint asked for is made of. The integral's two parts have no zero of their
                            // own, so they are drawn as the change since the left edge.
                            unit: 'Setpoint parts, ' + U,
                            h: 150,
                            dp: 2,
                            zero: 1,
                            series: [
                                S('Proportional', m.cprop, C.muted),
                                S('Integral from the room, change', m.croom, C.green, { base: 1 }),
                                S('Feed-forward, change', m.cff, C.orange, { base: 1 })
                            ]
                        },
                        { unit: 'Outdoor, ' + U, h: 96, dp: 1, one: 1, series: [S('Outdoor', m.couts, C.blue)] },
                        {
                            unit: 'Unit room less setpoint, ' + U,
                            h: 96,
                            dp: 1,
                            one: 1,
                            zero: 1,
                            series: [S('Unit room less setpoint', m.unitgap, C.orange)]
                        }
                    ]
                },
                {
                    title: dem ? 'Heat wanted and given' : 'Heat given',
                    sub: dem
                        ? 'Watts of heat. The demand level line is what the controller takes the level in use to give.'
                        : 'Watts of heat, an estimate from the readings of the air side.',
                    strips: [
                        {
                            unit: 'W of heat',
                            h: 240,
                            dp: 0,
                            marks: 'demand',
                            series: [
                                S('Heat target', m.heattarget, C.violet),
                                S('Heat request', m.heatw, C.orange),
                                S('Integral', m.integral, C.orange, { dash: '5 4', w: 1.5 }),
                                S('Demand level', m.levH, C.ink, { step: 1, w: 1.5 }),
                                S('Heat output', m.heatout, C.aqua, { w: 1, alpha: 0.6 }),
                                S('Heat output, 2 h mean', m.hm, C.aqua),
                                S('Proportional', m.prop, C.muted, { w: 1.5, off: 1 })
                            ]
                        },
                        {
                            unit: 'Heat deficit, Wh',
                            h: 96,
                            dp: 0,
                            one: 1,
                            zero: 1,
                            wash: 1,
                            series: [S('Heat deficit', m.deficit, C.violet)]
                        }
                    ]
                },
                {
                    title: 'Compressor side',
                    sub: dem || laneOn(quiet) ? 'What the unit was told and what it drew.' : 'What the unit drew.',
                    lanes: [
                        {
                            unit: 'Demand level',
                            hint: 'darker for more watts in demand.table',
                            runs: m.levRuns,
                            ix: function (v) {
                                return w1 > w0 ? Math.round(((m.tab[v] - w0) * (RAMP.length - 1)) / (w1 - w0)) : 6;
                            }
                        },
                        quiet
                    ],
                    strips: [
                        {
                            unit: 'W of electricity',
                            h: 150,
                            dp: 0,
                            zero: 1,
                            series: [
                                S('Power', m.power, C.red),
                                S('demand.table for the level', m.levW, C.ink, { step: 1, w: 1.5 })
                            ]
                        },
                        {
                            unit: 'Compressor, Hz',
                            h: 96,
                            dp: 0,
                            one: 1,
                            zero: 1,
                            series: [S('Compressor', m.comp, C.ink2)]
                        }
                    ]
                },
                {
                    title: 'Air side',
                    sub: 'The three readings the heat output estimate is made from.',
                    lanes: [
                        {
                            unit: 'Fan setting',
                            hint: 'darker for faster',
                            runs: m.fanRuns,
                            vary: 1,
                            ix: function (v) {
                                return v == 'auto' ? -1 : v == 'quiet' ? 1 : 1 + 2 * v;
                            }
                        }
                    ],
                    strips: [
                        { unit: 'Liquid, ' + U, h: 150, dp: 1, one: 1, series: [S('Liquid', m.liquid, C.violet)] },
                        { unit: 'Unit room, ' + U, h: 96, dp: 1, one: 1, series: [S('Unit room', m.intake, C.orange)] },
                        { unit: 'Fan, rpm', h: 96, dp: 0, one: 1, zero: 1, series: [S('Fan', m.fan, C.green)] }
                    ]
                },
                {
                    title: 'Efficiency',
                    sub: 'Heat output divided by power. The 6 h mean counts the defrosts in.',
                    strips: [
                        {
                            unit: 'COP',
                            h: 130,
                            dp: 2,
                            zero: 1,
                            series: [
                                S('COP', m.cop, C.blue, { w: 1, alpha: 0.5 }),
                                S('COP, 6 h mean', m.cm, C.blue),
                                S('Heat per watt of the demand table', m.scale, C.orange, { step: 1, w: 1.5, off: 1 })
                            ]
                        }
                    ]
                }
            ];
            function any(se) {
                return se.v.some(known);
            }
            return g.filter(function (gr) {
                // Only what the log has, the time axis under the last strip of each group
                gr.strips = gr.strips.filter(function (s) {
                    s.series = s.series.filter(any);
                    s.series.forEach(function (se) {
                        se.key = s.unit + '/' + se.name;
                        if (se.key in OFF) se.off = OFF[se.key];
                    });
                    return s.series.length;
                });
                if (gr.strips.length) gr.strips[gr.strips.length - 1].x = 1;
                return gr.strips.length;
            });
        }

        // ---- drawing ----
        function px(t) {
            return L + ((t - dom[0]) * pw) / (dom[1] - dom[0]);
        }
        function first(t, v) {
            // First sample at or after time v
            var lo = 0,
                hi = t.length;
            while (lo < hi) {
                var m = (lo + hi) >> 1;
                if (t[m] < v) lo = m + 1;
                else hi = m;
            }
            return lo;
        }
        function timeFmt(v, sec) {
            var o = { hour: '2-digit', minute: '2-digit' };
            if (sec) o.second = '2-digit';
            if (sec || dom[1] - dom[0] > 864e5) o.weekday = 'short';
            return new Date(v).toLocaleString([], o);
        }
        function num(v, dp) {
            return !known(v)
                ? '–'
                : v
                      .toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })
                      .replace(/,/g, ' ');
        }
        function bands(g, top, h, runs) {
            // Shading of the states
            var r = runs.filter(function (r) {
                    return r.b > dom[0] && r.a < dom[1];
                }),
                s = g.selectAll('rect').data(r);
            s.exit().remove();
            s.enter()
                .append('rect')
                .merge(s)
                .attr('x', function (r) {
                    return Math.max(L, px(r.a));
                })
                .attr('y', top)
                .attr('height', h)
                .attr('width', function (r) {
                    return Math.max(1, Math.min(L + pw, px(r.b)) - Math.max(L, px(r.a)));
                })
                .attr('fill', function (r) {
                    return SHADE[r.v][0];
                });
        }
        function makeStrip(parent, cfg) {
            var s = { cfg: cfg, T: 6, B: cfg.x ? 20 : 6 },
                hd = parent.append('div').attr('class', 'hd');
            hd.append('span').attr('class', 'un').text(cfg.unit);
            cfg.series.forEach(function (se) {
                var b = hd.append('button').attr('class', 'li').attr('type', 'button').attr('aria-pressed', !se.off);
                b.append('svg')
                    .attr('width', 22)
                    .attr('height', 10)
                    .append('line')
                    .attr('x1', 1)
                    .attr('x2', 21)
                    .attr('y1', 5)
                    .attr('y2', 5)
                    .attr('stroke', se.c)
                    .attr('stroke-width', se.lo ? 10 : se.w >= 2 ? 3 : 2)
                    .attr('stroke-dasharray', se.dash || null)
                    .attr('opacity', se.lo ? 0.2 : se.alpha || 1);
                if (!cfg.one) b.append('span').text(se.name);
                se.val = b.append('b');
                if (cfg.one) b.attr('disabled', true).attr('aria-pressed', null);
                else
                    b.on('click', function () {
                        OFF[se.key] = se.off = !se.off;
                        b.attr('aria-pressed', !se.off);
                        drawStrip(s);
                        hover();
                    });
            });
            s.svg = parent.append('svg').attr('class', 'plot').attr('font-family', FONT);
            s.clip = s.svg
                .append('clipPath')
                .attr('id', 'gc' + strips.length)
                .append('rect');
            s.gB = s.svg.append('g');
            s.gY = s.svg.append('g');
            s.gX = s.svg.append('g');
            s.gL = s.svg.append('g').attr('clip-path', 'url(#gc' + strips.length + ')');
            s.gM = s.svg.append('g');
            s.cross = s.svg.append('line').attr('stroke', C.muted).attr('display', 'none');
            s.gD = s.svg.append('g');
            strips.push(s);
            plots.push(s.svg.node());
        }
        function drawStrip(s) {
            var cfg = s.cfg,
                h = cfg.h,
                top = s.T,
                bot = h - s.B,
                lo = Infinity,
                hi = -Infinity;
            var vis = cfg.series.filter(function (se) {
                return !se.off;
            });
            cfg.series.forEach(function (se) {
                se.b = se.base ? Graph.base(se.v, I0, I1) : 0; // Drawn as the change since the left edge
            });
            vis.forEach(function (se) {
                // The scale fits what is in the range shown
                for (var i = I0; i <= I1; i++) {
                    var v = se.v[i];
                    if (known(v)) {
                        v -= se.b;
                        if (v < lo) lo = v;
                        if (v > hi) hi = v;
                    }
                    v = se.lo ? se.lo[i] : null;
                    if (known(v) && v < lo) lo = v;
                }
            });
            if (lo == Infinity) {
                lo = 0;
                hi = 1;
            }
            if (cfg.zero) {
                lo = Math.min(lo, 0);
                hi = Math.max(hi, 0);
            }
            if (lo == hi) {
                lo -= 1;
                hi += 1;
            }
            var pad = (hi - lo) * 0.04,
                n = Math.max(3, Math.round((bot - top) / 42));
            var y = (s.y = d3
                .scaleLinear()
                .domain([lo >= 0 && lo - pad < 0 ? 0 : lo - pad, hi + pad])
                .range([bot, top])
                .nice(n));
            s.svg.attr('width', W).attr('height', h);
            s.clip
                .attr('x', L)
                .attr('y', top)
                .attr('width', pw)
                .attr('height', bot - top);
            bands(s.gB, top, bot - top, M.runs);
            var ty = s.gY.selectAll('g').data(y.ticks(n));
            ty.exit().remove();
            var te = ty.enter().append('g');
            te.append('line');
            te.append('text');
            ty = te.merge(ty).attr('transform', function (v) {
                return 'translate(0,' + (Math.round(y(v)) + 0.5) + ')';
            });
            ty.select('line')
                .attr('x1', L)
                .attr('x2', L + pw)
                .attr('stroke', function (v) {
                    return v == 0 && lo < 0 ? C.axis : C.grid;
                });
            ty.select('text')
                .attr('x', L - 6)
                .attr('dy', '.32em')
                .attr('text-anchor', 'end')
                .attr('font-size', 11)
                .attr('fill', C.muted)
                .text(function (v) {
                    return v.toLocaleString('en-US').replace(/,/g, ' ');
                });
            var xs = d3
                .scaleTime()
                .domain(dom)
                .range([L, L + pw]);
            var tx = s.gX.selectAll('g').data(xs.ticks(Math.max(2, Math.floor(pw / 95))));
            tx.exit().remove();
            te = tx.enter().append('g');
            te.append('line');
            te.append('text');
            tx = te.merge(tx).attr('transform', function (v) {
                return 'translate(' + (Math.round(xs(v)) + 0.5) + ',0)';
            });
            tx.select('line').attr('y1', top).attr('y2', bot).attr('stroke', C.grid);
            tx.select('text')
                .attr('y', bot + 14)
                .attr('text-anchor', 'middle')
                .attr('font-size', 11)
                .attr('fill', C.muted)
                .text(function (v) {
                    return cfg.x ? timeFmt(v) : '';
                });
            var ln = s.gL.selectAll('path.ln').data(vis, function (se) {
                return se.name;
            });
            ln.exit().remove();
            ln.enter()
                .append('path')
                .attr('class', 'ln')
                .attr('fill', 'none')
                .attr('stroke-linejoin', 'round')
                .merge(ln)
                .order()
                .attr('stroke', function (se) {
                    return se.lo ? 'none' : se.c;
                })
                .attr('fill', function (se) {
                    return se.lo ? se.c : 'none'; // A band from lo to v
                })
                .attr('stroke-width', function (se) {
                    return se.w;
                })
                .attr('stroke-dasharray', function (se) {
                    return se.dash || null;
                })
                .attr('opacity', function (se) {
                    return se.lo ? 0.15 : se.alpha || 1;
                })
                .attr('d', function (se) {
                    if (!se.lo)
                        return Graph.path(
                            M.t,
                            se.v,
                            se.step,
                            px,
                            function (v) {
                                return y(v - se.b);
                            },
                            I0,
                            I1,
                            pw
                        );
                    var area = d3
                        .area()
                        .defined(function (i) {
                            return known(se.v[i]) && known(se.lo[i]);
                        })
                        .x(function (i) {
                            return px(M.t[i]);
                        })
                        .y0(function (i) {
                            return y(se.lo[i]);
                        })
                        .y1(function (i) {
                            return y(se.v[i]);
                        });
                    return area(d3.range(I0, I1 + 1, Math.max(1, Math.ceil((I1 - I0 + 1) / pw))));
                });
            var wash = s.gL.selectAll('path.z').data(cfg.wash && vis.length ? [vis[0]] : []); // From zero to the line
            wash.exit().remove();
            wash.enter()
                .insert('path', ':first-child')
                .attr('class', 'z')
                .attr('stroke', 'none')
                .attr('opacity', 0.12)
                .merge(wash)
                .attr('fill', function (se) {
                    return se.c;
                })
                .attr('d', function (se) {
                    var area = d3
                        .area()
                        .defined(function (i) {
                            return known(se.v[i]);
                        })
                        .x(function (i) {
                            return px(M.t[i]);
                        })
                        .y0(y(0))
                        .y1(function (i) {
                            return y(se.v[i]);
                        });
                    return area(d3.range(I0, I1 + 1, Math.max(1, Math.ceil((I1 - I0 + 1) / pw))));
                });
            var mk = s.gM.selectAll('g').data(
                M.marks.filter(function (k) {
                    return k.t > dom[0] && k.t < dom[1];
                })
            );
            mk.exit().remove();
            te = mk.enter().append('g');
            te.append('line');
            te.append('text');
            mk = te.merge(mk).attr('transform', function (k) {
                return 'translate(' + px(k.t) + ',0)';
            });
            mk.select('line').attr('y1', top).attr('y2', bot).attr('stroke', C.ink2).attr('stroke-dasharray', '3 3');
            mk.select('text')
                .attr('x', 4)
                .attr('y', top + 11)
                .attr('font-size', 11)
                .attr('fill', C.ink2)
                .text(function (k) {
                    return cfg.marks == k.mode ? k.s : '';
                });
        }
        function drawLane(ln) {
            // What the unit was told as a band: the demand level, darker for more watts in demand.table, quiet outdoor
            // or the fan setting. Named where the name fits, and grey where it has no place on the ramp.
            var h = 24,
                r = ln.cfg.runs.filter(function (r) {
                    return r.b > dom[0] && r.a < dom[1];
                });
            ln.svg.attr('width', W).attr('height', h);
            var g = ln.svg.selectAll('g').data(r);
            g.exit().remove();
            var e = g.enter().append('g');
            e.append('rect');
            e.append('text');
            g = e.merge(g);
            function x0(r) {
                return Math.max(L, px(r.a));
            }
            function wd(r) {
                return Math.max(1, Math.min(L + pw, px(r.b)) - x0(r) - 1);
            }
            function ix(r) {
                return ln.cfg.ix(r.v);
            }
            g.select('rect')
                .attr('x', x0)
                .attr('y', 3)
                .attr('height', h - 6)
                .attr('width', wd)
                .attr('fill', function (r) {
                    return ix(r) < 0 ? C.grid : RAMP[ix(r)];
                });
            g.select('text')
                .attr('x', function (r) {
                    return x0(r) + wd(r) / 2;
                })
                .attr('y', h / 2)
                .attr('dy', '.34em')
                .attr('text-anchor', 'middle')
                .attr('font-size', 11)
                .attr('fill', function (r) {
                    return ix(r) >= 6 ? '#fff' : C.ink;
                })
                .text(function (r) {
                    return wd(r) > r.v.length * 7 + 8 ? r.v : '';
                });
        }
        function drawAll() {
            I0 = Math.max(0, first(M.t, dom[0]) - 1);
            I1 = Math.min(M.k - 1, first(M.t, dom[1]));
            strips.forEach(drawStrip);
            lanes.forEach(drawLane);
            hover();
            zb.selectAll('button').attr('aria-pressed', function () {
                var s = +this.dataset.s * 1000;
                return s ? Math.abs(dom[1] - dom[0] - s) < 1000 && dom[1] == T1 : dom[0] == T0 && dom[1] == T1;
            });
            clearTimeout(anT);
            anT = setTimeout(summary, 200);
        }
        function hover() {
            // A line down every strip and the values at that sample in every legend. The latest shown while not
            // hovering.
            var i = H == null ? I1 : H,
                x = px(M.t[i]),
                d = M.d,
                on = H != null && x >= L - 0.5 && x <= L + pw + 0.5;
            strips.forEach(function (s) {
                s.cross
                    .attr('display', on ? null : 'none')
                    .attr('x1', x)
                    .attr('x2', x)
                    .attr('y1', s.T)
                    .attr('y2', s.cfg.h - s.B);
                var vis = s.cfg.series.filter(function (se) {
                    return !se.off && !se.lo && known(se.v[i]);
                });
                var c = s.gD.selectAll('circle').data(on ? vis : []);
                c.exit().remove();
                c.enter()
                    .append('circle')
                    .attr('r', 3.5)
                    .attr('stroke', '#fff')
                    .attr('stroke-width', 1.5)
                    .merge(c)
                    .attr('cx', x)
                    .attr('cy', function (se) {
                        return s.y(se.v[i] - se.b);
                    })
                    .attr('fill', function (se) {
                        return se.c;
                    });
                s.cfg.series.forEach(function (se) {
                    var t = num(se.v[i], s.cfg.dp);
                    if (se.lo && known(se.v[i])) t = num(se.lo[i], s.cfg.dp) + '–' + t; // A band
                    if (se.base && known(se.v[i])) t = signed(se.v[i] - se.b, s.cfg.dp);
                    se.val.text(se.off ? '' : t);
                });
            });
            var parts = [STATE[M.st(i)] || M.st(i)];
            if (SUB[M.sb(i)]) parts.push(SUB[M.sb(i)]);
            if (M.lev[i] != null) parts.push('demand ' + M.lev[i]);
            else if (d.demand[i] != Graph.NONE && M.st(i) != 'off')
                parts.push('demand ' + d.demand[i] + (d.quiet[i] == 1 ? ', quiet outdoor' : ''));
            if (d.fanset[i] != Graph.NONE8) parts.push('fan ' + Graph.FAN[d.fanset[i]]);
            if (M.tune(i)) parts.push(M.tune(i));
            bar.text('');
            bar.append('b').text((H == null ? 'Latest shown, ' : '') + timeFmt(M.t[i], 1));
            bar.append('span').text('  ·  ' + parts.join('  ·  '));
        }
        function schedule() {
            if (!raf)
                raf = requestAnimationFrame(function () {
                    raf = 0;
                    drawAll();
                });
        }
        function setDom(a, b, from) {
            // Show from a to b (ms), kept within the log and at least MINSPAN, on every strip and the overview
            if (b - a < MINSPAN) {
                var c = (a + b) / 2;
                a = c - MINSPAN / 2;
                b = c + MINSPAN / 2;
            }
            if (a < T0) {
                b += T0 - a;
                a = T0;
            }
            if (b > T1) {
                a -= b - T1;
                b = T1;
            }
            dom = [Math.max(T0, a), b];
            var k = (T1 - T0) / (dom[1] - dom[0]),
                t = d3.zoomIdentity.translate(L - k * xFull(dom[0]), 0).scale(k);
            plots.forEach(function (n) {
                n.__zoom = t;
            }); // d3.zoom keeps its state there
            if (from != 'brush') ovB.call(brush.move, [xFull(dom[0]), xFull(dom[1])]);
            schedule();
        }
        function layout() {
            // Sizes, the overview and the zoom, for the width there is
            W = Math.max(320, charts.node().clientWidth || 1000);
            pw = W - L - R;
            xFull = d3
                .scaleLinear()
                .domain([T0, T1])
                .range([L, L + pw]);
            var h = 56,
                keep = dom;
            ov.attr('width', W).attr('height', h).selectAll('*').remove();
            dom = [T0, T1];
            bands(ov.append('g'), 4, h - 22, M.ovRuns);
            var lo = d3.min(M.room),
                hi = d3.max(M.room);
            var y = d3
                .scaleLinear()
                .domain(lo == null || lo == hi ? [0, 1] : [lo, hi])
                .range([h - 21, 7]);
            ov.append('path')
                .attr('fill', 'none')
                .attr('stroke', C.red)
                .attr('stroke-width', 1.5)
                .attr('d', Graph.path(M.t, M.room, 0, px, y, 0, M.k - 1, pw));
            var xs = d3
                .scaleTime()
                .domain(dom)
                .range([L, L + pw]);
            ov.append('g')
                .selectAll('text')
                .data(xs.ticks(Math.max(2, Math.floor(pw / 95))))
                .enter()
                .append('text')
                .attr('x', function (v) {
                    return xs(v);
                })
                .attr('y', h - 5)
                .attr('text-anchor', 'middle')
                .attr('font-size', 11)
                .attr('fill', C.muted)
                .text(function (v) {
                    return timeFmt(v);
                });
            dom = keep;
            brush = d3
                .brushX()
                .extent([
                    [L, 2],
                    [L + pw, h - 18]
                ])
                .on('brush end', function (e) {
                    if (!e.sourceEvent) return;
                    if (e.selection) setDom(xFull.invert(e.selection[0]), xFull.invert(e.selection[1]), 'brush');
                    else if (e.type == 'end') setDom(T0, T1);
                });
            ovB = ov.append('g').call(brush);
            ovB.select('.selection').attr('fill', C.blue).attr('fill-opacity', 0.15).attr('stroke', C.blue);
            zoom = d3
                .zoom()
                .scaleExtent([1, Math.max(1, (T1 - T0) / MINSPAN)])
                .extent([
                    [L, 0],
                    [L + pw, 100]
                ])
                .translateExtent([
                    [L, 0],
                    [L + pw, 100]
                ]) // Only x is used
                .filter(function (e) {
                    return !e.button && (e.type != 'wheel' || e.ctrlKey || e.metaKey) && e.type != 'dblclick';
                })
                .on('zoom', function (e) {
                    if (!e.sourceEvent) return;
                    var node = this,
                        x = e.transform.rescaleX(xFull);
                    dom = [Math.max(T0, x.invert(L)), Math.min(T1, x.invert(L + pw))];
                    plots.forEach(function (n) {
                        if (n !== node) n.__zoom = e.transform;
                    });
                    ovB.call(brush.move, [xFull(dom[0]), xFull(dom[1])]);
                    schedule();
                });
            strips.forEach(function (s) {
                s.svg
                    .call(zoom)
                    .on('dblclick', function () {
                        setDom(T0, T1);
                    })
                    .on('pointermove pointerdown', function (e) {
                        var t = dom[0] + ((d3.pointer(e, this)[0] - L) * (dom[1] - dom[0])) / pw,
                            i = Math.min(M.k - 1, first(M.t, t));
                        if (i !== H) {
                            H = i;
                            hover();
                        }
                    })
                    .on('pointerleave', function (e) {
                        if (e.pointerType != 'mouse') return; // A tap stays until the next one
                        H = null;
                        hover();
                    });
            });
            setDom(dom[0], dom[1]);
        }

        // ---- the range shown, summed up ----
        var PW = 320,
            PH = 215,
            PL = 40,
            PR = 10,
            PT = 12,
            PB = 34;
        function panel(title, sub) {
            var p = an.append('div');
            p.append('h3').text(title);
            p.append('p').text(sub);
            return p
                .append('svg')
                .attr('viewBox', '0 0 ' + PW + ' ' + PH)
                .attr('font-family', FONT);
        }
        function axes(svg, x, y, xl, yl, xt) {
            var g = svg.append('g');
            y.ticks(5).forEach(function (v) {
                g.append('line')
                    .attr('x1', PL)
                    .attr('x2', PW - PR)
                    .attr('y1', y(v))
                    .attr('y2', y(v))
                    .attr('stroke', v == 0 ? C.axis : C.grid);
                g.append('text')
                    .attr('x', PL - 5)
                    .attr('y', y(v))
                    .attr('dy', '.32em')
                    .attr('text-anchor', 'end')
                    .attr('font-size', 11)
                    .attr('fill', C.muted)
                    .text(v);
            });
            xt.forEach(function (v) {
                g.append('text')
                    .attr('x', x(v))
                    .attr('y', PH - PB + 14)
                    .attr('text-anchor', 'middle')
                    .attr('font-size', 11)
                    .attr('fill', C.muted)
                    .text(v);
            });
            g.append('text')
                .attr('x', (PL + PW - PR) / 2)
                .attr('y', PH - 4)
                .attr('text-anchor', 'middle')
                .attr('font-size', 11)
                .attr('fill', C.ink2)
                .text(xl);
            g.append('text').attr('x', 2).attr('y', 9).attr('font-size', 11).attr('fill', C.ink2).text(yl);
        }
        function empty(svg, s) {
            svg.append('text')
                .attr('x', PW / 2)
                .attr('y', PH / 2)
                .attr('text-anchor', 'middle')
                .attr('font-size', 12)
                .attr('fill', C.muted)
                .text(s);
        }
        function dot(svg, x, y, c) {
            svg.append('circle')
                .attr('cx', x)
                .attr('cy', y)
                .attr('r', 4.5)
                .attr('fill', c || C.blue)
                .attr('stroke', '#fff')
                .attr('stroke-width', 2);
        }
        function signed(v, dp) {
            return (v < 0 ? '−' : '+') + num(Math.abs(v), dp);
        }
        function figures() {
            // The range in figures, each with its name above and a note below. None for what the log has none of.
            var f = Graph.figures(M, I0, I1);
            fg.selectAll('*').remove();
            [
                ['Electricity', f.kwh, num(f.kwh, 1) + ' kWh', 'in ' + num(f.hours, 1) + ' h'],
                ['Heat given', f.heat, num(f.heat, 1) + ' kWh', 'an estimate'],
                ['COP', f.cop, num(f.cop, 2), 'the defrosts counted in'],
                ['Defrosts', f.defrosts, f.defrosts, num(f.defrost * 100, 0) + ' % of the time'],
                [
                    'Outdoor, mean',
                    f.outdoor,
                    f.outdoor && num(f.outdoor.mean, 1) + ' ' + U,
                    f.outdoor && 'from ' + num(f.outdoor.lo, 1) + ' to ' + num(f.outdoor.hi, 1)
                ],
                [
                    'Room less target, mean',
                    f.room,
                    f.room && signed(f.room.mean, 2) + ' ' + U,
                    f.room && 'from ' + signed(f.room.lo, 2) + ' to ' + signed(f.room.hi, 2)
                ]
            ].forEach(function (t) {
                if (t[1] == null) return;
                var e = fg.append('div');
                e.append('span').text(t[0]);
                e.append('b').text(String(t[2]).replace(/-/g, '−'));
                e.append('span').text(t[3].replace(/-/g, '−'));
            });
        }
        function byOutdoor(svg, pts, yl, val, lo, cap) {
            // A dot for each defrost cycle of pts, val of it by its outdoor temperature, on a scale from lo or from a
            // little under the least, and to cap at most: a dot above that is drawn at the top
            var ex = d3.extent(pts, function (p) {
                    return p.outdoor;
                }),
                ey = d3.extent(pts, val);
            var x = d3
                .scaleLinear()
                .domain([ex[0] - 0.5, ex[1] + 0.5])
                .nice(5)
                .range([PL, PW - PR]);
            var y = d3
                .scaleLinear()
                .domain([lo != null ? lo : Math.max(0, ey[0] - 0.3), Math.min(ey[1] + 0.3, cap || Infinity)])
                .nice(5)
                .range([PH - PB, PT])
                .clamp(true);
            axes(svg, x, y, 'Outdoor, ' + U, yl, x.ticks(5));
            pts.forEach(function (p) {
                dot(svg, x(p.outdoor), y(val(p)));
            });
        }
        function summary() {
            an.selectAll('*').remove();
            figures();
            var md = Graph.modes(M, I0, I1); // The panels of a control only if it ran in the range
            if (md.demand) levelPanel();
            if (md.cold) coldPanels();
            var starts = Graph.defrostStarts(M, I0, I1),
                pts = Graph.cycles(M, starts);
            var svg = panel(
                'COP by outdoor temperature',
                'Each dot is one defrost cycle, from one defrost to the next, the defrost counted in.'
            );
            if (pts.length < 2) empty(svg, 'Needs at least three defrosts in the range');
            else
                byOutdoor(svg, pts, 'COP', function (p) {
                    return p.cop;
                });
            svg = panel(
                'Time between defrosts by outdoor temperature',
                'Each dot is one defrost cycle: the minutes from the start of one defrost to the start of the next. ' +
                    'One of more than three times the median is drawn at the top.'
            );
            if (pts.length < 2) empty(svg, 'Needs at least three defrosts in the range');
            else {
                var mins = function (p) {
                    return p.min;
                };
                byOutdoor(svg, pts, 'Minutes', mins, 0, 3 * d3.median(pts, mins));
            }
            svg = panel(
                'Room temperature through a defrost',
                'Each thin line is one defrost, the heavy line the median. From 10 minutes before to 45 after.'
            );
            var th = Graph.through(M, starts, 10, 45);
            if (!th.lines.length) empty(svg, 'No defrost in this range');
            else {
                var lo = d3.min(th.lines, function (l) {
                        return d3.min(l);
                    }),
                    hi = d3.max(th.lines, function (l) {
                        return d3.max(l);
                    });
                var x3 = d3
                    .scaleLinear()
                    .domain([-10, 45])
                    .range([PL, PW - PR]);
                var y3 = d3
                    .scaleLinear()
                    .domain([lo - 0.05, hi + 0.05])
                    .nice(5)
                    .range([PH - PB, PT]);
                var gen = d3
                    .line()
                    .defined(known)
                    .x(function (v, j) {
                        return x3((th.a0 + j) / th.per);
                    })
                    .y(function (v) {
                        return y3(v);
                    });
                axes(
                    svg,
                    x3,
                    y3,
                    'Minutes from the start of the defrost',
                    U + ' from where it stood',
                    [-10, 0, 10, 20, 30, 40]
                );
                svg.append('line')
                    .attr('x1', x3(0))
                    .attr('x2', x3(0))
                    .attr('y1', PT)
                    .attr('y2', PH - PB)
                    .attr('stroke', C.axis);
                th.lines.forEach(function (l) {
                    svg.append('path')
                        .attr('d', gen(l))
                        .attr('fill', 'none')
                        .attr('stroke', C.blue)
                        .attr('opacity', 0.3);
                });
                svg.append('path')
                    .attr('d', gen(th.median))
                    .attr('fill', 'none')
                    .attr('stroke', C.blue)
                    .attr('stroke-width', 2.5);
                if (th.low && th.low.v < 0) {
                    dot(svg, x3(th.low.min), y3(th.low.v));
                    svg.append('text')
                        .attr('x', x3(th.low.min) + 8)
                        .attr('y', y3(th.low.v) + 13)
                        .attr('font-size', 11)
                        .attr('fill', C.ink)
                        .text(
                            th.low.v.toFixed(2).replace('-', '−') +
                                ' ' +
                                U +
                                ' after ' +
                                Math.round(th.low.min) +
                                ' min'
                        );
                }
            }
        }
        function levelPanel() {
            var svg = panel(
                'Power at each demand level',
                'Dot: median power drawn. Bar: 10th to 90th percentile. Black line: demand.table. ' +
                    'Numbers: median / table.'
            );
            var lv = Graph.levelPower(M, I0, I1);
            if (!lv.length) empty(svg, 'No steady demand level in this range');
            else {
                var x = d3
                    .scaleBand()
                    .domain(
                        lv.map(function (r) {
                            return r.key;
                        })
                    )
                    .range([PL, PW - PR])
                    .padding(0.25);
                var y = d3
                        .scaleLinear()
                        .domain([
                            0,
                            d3.max(lv, function (r) {
                                return Math.max(r.hi, r.table);
                            }) * 1.15
                        ])
                        .nice(5)
                        .range([PH - PB, PT]),
                    tw = Math.min(46, x.bandwidth());
                axes(
                    svg,
                    function (k) {
                        return x(k) + x.bandwidth() / 2;
                    },
                    y,
                    'Demand level',
                    'W of electricity',
                    x.domain()
                );
                lv.forEach(function (r) {
                    var cx = x(r.key) + x.bandwidth() / 2;
                    svg.append('line')
                        .attr('x1', cx)
                        .attr('x2', cx)
                        .attr('y1', y(r.lo))
                        .attr('y2', y(r.hi))
                        .attr('stroke', RAMP[3])
                        .attr('stroke-width', 4)
                        .attr('stroke-linecap', 'round');
                    svg.append('line')
                        .attr('x1', cx - tw / 2)
                        .attr('x2', cx + tw / 2)
                        .attr('y1', y(r.table))
                        .attr('y2', y(r.table))
                        .attr('stroke', C.ink)
                        .attr('stroke-width', 2);
                    dot(svg, cx, y(r.median));
                    svg.append('text')
                        .attr('x', cx)
                        .attr('y', y(Math.max(r.hi, r.table)) - 7)
                        .attr('text-anchor', 'middle')
                        .attr('font-size', 11)
                        .attr('fill', C.ink)
                        .text(Math.round(r.median) + ' / ' + r.table);
                });
            }
        }
        function coldPanels() {
            // Target control: how far off the target the average room was, and where the integral settled
            var bin = F ? 0.2 : 0.1,
                h = Graph.offTarget(M, I0, I1, bin),
                svg = panel(
                    'Average room less target',
                    'Target control, defrosts left out: the share of the time in bins of ' + bin + ' ' + U +
                        '. Black line: the median.'
                );
            if (!h.n) empty(svg, 'No average room in target control in this range');
            else {
                var b0 = h.bins[0].x,
                    b1 = h.bins[h.bins.length - 1].x;
                var x = d3
                    .scaleLinear()
                    .domain([Math.min(b0, 0) - bin, Math.max(b1, 0) + bin])
                    .range([PL, PW - PR]);
                var y = d3
                    .scaleLinear()
                    .domain([
                        0,
                        (d3.max(h.bins, function (b) {
                            return b.n;
                        }) *
                            115) /
                            h.n
                    ])
                    .nice(5)
                    .range([PH - PB, PT]);
                axes(svg, x, y, 'Average room less target, ' + U, '% of the time', x.ticks(5));
                h.bins.forEach(function (b) {
                    svg.append('rect')
                        .attr('x', x(b.x - bin / 2) + 0.5)
                        .attr('width', Math.max(1, x(bin) - x(0) - 1))
                        .attr('y', y((b.n * 100) / h.n))
                        .attr('height', y(0) - y((b.n * 100) / h.n))
                        .attr('fill', RAMP[5]);
                });
                svg.append('line')
                    .attr('x1', x(0))
                    .attr('x2', x(0))
                    .attr('y1', PT)
                    .attr('y2', PH - PB)
                    .attr('stroke', C.axis);
                svg.append('line')
                    .attr('x1', x(h.median))
                    .attr('x2', x(h.median))
                    .attr('y1', PT)
                    .attr('y2', PH - PB)
                    .attr('stroke', C.ink)
                    .attr('stroke-width', 2);
                svg.append('text')
                    .attr('x', x(h.median) + 5)
                    .attr('y', PT + 10)
                    .attr('font-size', 11)
                    .attr('fill', C.ink)
                    .text('median ' + (h.median < 0 ? '−' : '+') + Math.abs(h.median).toFixed(2) + ' ' + U);
            }
            var pts = Graph.integralByOutdoor(M, I0, I1);
            svg = panel(
                'Integral by outdoor temperature',
                'Target control: each dot is one hour, the means over it, later hours darker and joined in order. ' +
                    'Where the setpoint settles for the weather. The slope of the black line is a figure for ' +
                    'cold.ff: above cold.ff, raise it; below, lower it.'
            );
            if (!pts.length) empty(svg, 'No hour of target control with its integral in this range');
            else {
                var ex = d3.extent(pts, function (p) {
                        return p.outdoor;
                    }),
                    ey = d3.extent(pts, function (p) {
                        return p.integral;
                    });
                var x2 = d3
                    .scaleLinear()
                    .domain([ex[0] - 0.5, ex[1] + 0.5])
                    .nice(5)
                    .range([PL, PW - PR]);
                var y2 = d3
                    .scaleLinear()
                    .domain([ey[0] - 0.3, ey[1] + 0.3])
                    .nice(5)
                    .range([PH - PB, PT]);
                axes(svg, x2, y2, 'Outdoor, ' + U, 'Integral, ' + U, x2.ticks(5));
                // The integral runs behind the weather, which shows as a loop: the hours are joined in order, where
                // one follows the other
                var join = '';
                pts.forEach(function (p, j) {
                    join +=
                        (j && p.t - pts[j - 1].t == 36e5 ? 'L' : 'M') +
                        x2(p.outdoor).toFixed(1) +
                        ',' +
                        y2(p.integral).toFixed(1);
                });
                svg.append('path').attr('d', join).attr('fill', 'none').attr('stroke', C.muted).attr('opacity', 0.7);
                var fit = Graph.integralSlope(pts, F ? 5.4 : 3); // Over 3 ℃ of weather or more
                if (fit) {
                    svg.append('line')
                        .attr('x1', x2(fit.lo))
                        .attr('x2', x2(fit.hi))
                        .attr('y1', y2(fit.a))
                        .attr('y2', y2(fit.b))
                        .attr('stroke', C.ink)
                        .attr('stroke-width', 2);
                    svg.append('text')
                        .attr('x', PW - PR - 4)
                        .attr('y', PT + 10)
                        .attr('text-anchor', 'end')
                        .attr('font-size', 11)
                        .attr('fill', C.ink)
                        .text(
                            (fit.slope > 0 ? '−' : '') +
                                Math.abs(fit.slope).toFixed(2) +
                                (' ' + U + ' per ' + U + ' colder')
                        );
                }
                pts.forEach(function (p, j) {
                    dot(
                        svg,
                        x2(p.outdoor),
                        y2(p.integral),
                        RAMP[3 + Math.round((9 * j) / Math.max(1, pts.length - 1))]
                    );
                });
            }
        }

        // ---- the page ----
        function show(d) {
            // Draw the log d. After a refresh the range shown stays, following the latest sample if it did.
            if (!d.n) {
                msg.text('No samples yet, the first comes after 15 s.');
                return;
            }
            var was = M && { dom: dom, all: dom[0] == T0 && dom[1] == T1, latest: dom[1] == T1 },
                all = saved || whole();
            M = Graph.prep(d, F);
            T0 = M.t[0] - M.iv;
            T1 = M.t[M.k - 1];
            if (!was || was.all || saved) dom = SP && !was && SP * 1000 < T1 - T0 ? [T1 - SP * 1000, T1] : [T0, T1];
            else dom = was.latest ? [T1 - (was.dom[1] - was.dom[0]), T1] : was.dom;
            H = null;
            strips = [];
            plots = [];
            lanes = [];
            msg.text(
                (saved ? 'Saved log, last ' : 'Last ') +
                    (d.now - d.t[0] >= 172800 // The age of the oldest sample, when the log was read
                        ? Math.round((d.now - d.t[0]) / 8640) / 10 + ' days'
                        : Math.round((d.now - d.t[0]) / 360) / 10 + ' hours') +
                    ', to ' +
                    new Date(T1).toLocaleString()
            );
            charts.selectAll('*').remove();
            groupsFor(M).forEach(function (g) {
                var sec = charts.append('section').attr('class', 'g'),
                    gh = sec.append('div').attr('class', 'gh');
                gh.append('h2').text(g.title);
                gh.append('span').text(g.sub);
                (g.lanes || []).forEach(function (ln) {
                    if (!laneOn(ln)) return;
                    var lh = sec.append('div').attr('class', 'hd');
                    lh.append('span').attr('class', 'un').text(ln.unit);
                    lh.append('span').attr('class', 'hint').text(ln.hint);
                    lanes.push({ cfg: ln, svg: sec.append('svg').attr('font-family', FONT) });
                });
                g.strips.forEach(function (s) {
                    makeStrip(sec, s);
                });
            });
            zb.attr('hidden', null)
                .selectAll('button')
                .each(function () {
                    var s = +this.dataset.s;
                    this.hidden = s > 0 && all && s * 1000 >= T1 - T0;
                    this.onclick = function () {
                        SP = s;
                        address();
                        if (all || (s && s <= LS)) setDom(s ? T1 - s * 1000 : T0, T1);
                        else load(); // More of the log than is loaded
                    };
                });
            layout();
        }
        function whole() {
            // All the device holds is loaded
            return !LS || D.seq <= D.begin;
        }
        function load() {
            // Load as much of the log as the range chosen needs, or just the samples since the last one loaded if
            // that much is loaded already
            var id = ++ldN,
                want = SP ? Math.max(SP, LOAD) : 0,
                next = D && (whole() || (want && want <= LS)) ? D.seq + D.n : null;
            clearTimeout(rfT);
            // The fetch before this, if it has not ended, is aborted
            get('/graph.pb' + (next != null ? '?since=' + next : want ? '?span=' + want : ''))
                .then(function (r) {
                    if (!r.ok) throw new Error(r.status + ' ' + r.statusText);
                    return r.arrayBuffer();
                })
                .then(function (buf) {
                    if (saved || id != ldN) return;
                    var d = Graph.read(buf, Date.now()); // JSON too, as preview.py sends a saved log
                    if (next == null) {
                        LS = want;
                        M = null; // Show the range chosen
                    } else if (d.boot != D.boot || d.seq > next) {
                        D = null; // The device restarted, or no longer holds the next sample: load it all again
                        return load();
                    } else d = Graph.merge(D, d, LS);
                    D = d;
                    show(d);
                })
                .catch(function (e) {
                    if (!M && e.name != 'AbortError') msg.text('Could not load the log: ' + e);
                })
                .finally(function () {
                    if (RF && !saved && id == ldN) {
                        clearTimeout(rfT);
                        rfT = setTimeout(load, RF * 1000);
                    }
                });
        }
        function resized() {
            clearTimeout(rzT);
            rzT = setTimeout(function () {
                if (M && Math.max(320, charts.node().clientWidth || 1000) != W) layout();
            }, 150);
        }
        if (window.ResizeObserver) new ResizeObserver(resized).observe(charts.node());
        else window.addEventListener('resize', resized);
        load();
    })();
