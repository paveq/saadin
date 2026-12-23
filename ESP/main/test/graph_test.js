// Host test for the data part of the heating graph page (graph.js): the log read from /graph.pb or a saved JSON log,
// and what is drawn from it
// Run with: make -C ESP test (needs node)
'use strict';
const G = require('../graph.js');

let failed = 0,
    passed = 0;
function check(name, cond) {
    if (cond) passed++;
    else {
        console.log('FAIL ' + name);
        failed++;
    }
}
function near(a, b, e) {
    return a != null && Math.abs(a - b) <= (e || 1e-9);
}
function nan(v) {
    // Not known, in a series
    return Number.isNaN(v);
}

const TABLE = '40:270,95:640,100q:1510,100:2470';
const COLS = [
    'room',
    'outdoor',
    'heatw',
    'power',
    'target',
    'effective',
    'setpoint',
    'demand',
    'smoothed',
    'integral',
    'kp',
    'ti',
    'liquid',
    'comp',
    'fan',
    'intake',
    'heatout',
    'deficit',
    'heattarget',
    'scale',
    'fanset',
    'quiet'
];
const AT = 1e12; // When the log was read (ms)
// A log of n samples, 15 s apart, the last one read as it was kept. f(i) gives the values of sample i, the rest are
// null.
function log(n, f, table) {
    const d = {
        interval: 15,
        table: table === undefined ? TABLE : table,
        ago: [],
        state: [],
        sub: [],
        states: ['off', 'idle', 'demand', 'cold', 'nosensor'],
        subs: ['', 'defrost', 'hold', 'rest']
    };
    COLS.forEach(c => {
        d[c] = [];
    });
    for (let i = 0; i < n; i++) {
        const v = Object.assign({ state: 'demand', sub: '' }, f(i));
        d.ago.push((n - 1 - i) * 15);
        d.state.push(d.states.indexOf(v.state));
        d.sub.push(d.subs.indexOf(v.sub));
        COLS.forEach(c => d[c].push(v[c] === undefined ? null : v[c]));
    }
    return d;
}
function prep(d, at, F) {
    // The series of a log as /graph.json gave it, read at time at (ms), or of the log held
    return G.prep(d.epoch === undefined ? G.fromJson(d, at) : d, F);
}

// Times, temperatures and the one room line
{
    const m = prep(
        log(3, i => ({ room: 2100 + i, smoothed: 2200 + i, outdoor: -550, liquid: 4000 })),
        AT,
        0
    );
    check('time of the last sample is when the log was read', m.t[2] == AT && m.t[0] == AT - 30000);
    check('room is the smoothed reading', near(m.room[1], 22.01));
    check('temperatures in degrees C', near(m.outdoor[0], -5.5) && near(m.liquid[0], 40));
    const f = prep(
        log(1, () => ({ smoothed: 2000, outdoor: -1000 })),
        AT,
        1
    );
    check('temperatures in degrees F', near(f.room[0], 68) && near(f.outdoor[0], 14));
    const r = prep(
        log(2, () => ({ room: 2150 })),
        AT,
        0
    );
    check('room is the raw reading in a log with no smoothed one', near(r.room[0], 21.5));
}

// The demand level, as the demand.table entry in use
{
    const m = prep(
        log(
            6,
            i =>
                [
                    { demand: 95, quiet: 1, scale: 300 },
                    { demand: 100, quiet: 1, scale: 300 },
                    { demand: 100, quiet: 0, scale: 250 },
                    { demand: 40, quiet: 1, state: 'idle', scale: 300 },
                    { demand: 100, quiet: 0, state: 'cold' },
                    { demand: 60, quiet: 1, scale: 300 }
                ][i]
        ),
        AT,
        0
    );
    check('level names', m.lev[0] == '95' && m.lev[1] == '100q' && m.lev[2] == '100');
    check('level watts from the table', m.levW[0] == 640 && m.levW[1] == 1510 && m.levW[2] == 2470);
    check(
        'level heat is the table watts times heat per watt',
        m.levH[0] == 1920 && m.levH[1] == 4530 && m.levH[2] == 6175
    );
    check('heating off is no watts and no level', m.lev[3] == null && m.levW[3] === 0 && m.levH[3] === 0);
    check('target control has no level', m.lev[4] == null && nan(m.levW[4]));
    check('a demand not in the table has no level', m.lev[5] == null && nan(m.levW[5]));
    check('levels in table order', m.levels.join() == '40,95,100q,100');
    const n = prep(
        log(1, () => ({ demand: 95, quiet: 1 }), null),
        AT,
        0
    );
    check('no table, no level', n.lev[0] == null && n.levels.length == 0);
}

// The PI parts: watts in demand control; in target control the integral column is the average room
{
    const m = prep(
        log(2, i => (i ? { state: 'cold', heatw: null, integral: 2350 } : { heatw: 1500, integral: 1200 })),
        AT,
        0
    );
    check('proportional is the heat request less the integral', m.prop[0] == 300 && m.integral[0] == 1200);
    check('no watts integral in target control', nan(m.integral[1]) && nan(m.prop[1]));
    check('average room in target control only', nan(m.avg[0]) && near(m.avg[1], 23.5));
}

// Target control: the setpoint it steps, and in the heat target column the setpoint its PI loop asks for
{
    const d = log(2, i =>
        i
            ? { state: 'cold', effective: 2250, setpoint: 2150, heattarget: 2187 }
            : { effective: 2250, setpoint: 3000, heattarget: 2600 }
    );
    const m = prep(d, AT, 0);
    check('setpoint of target control only', nan(m.coldset[0]) && near(m.coldset[1], 21.5));
    check('setpoint asked for in target control only', nan(m.asked[0]) && near(m.asked[1], 21.87));
    check('heat target in demand control only', m.heattarget[0] == 2600 && nan(m.heattarget[1]));
    const f = prep(d, AT, 1);
    check('setpoint asked for in Fahrenheit', near(f.asked[1], 71.366, 1e-6));
}

// Target control's PI parts: kp in the kp column in 0.01, the proportional kp x (effective target - average room), the
// integral the setpoint asked for less that
{
    const d = log(3, i =>
        i == 0
            ? { heatw: 1500, integral: 1200, kp: 900, ti: 90, effective: 2200 }
            : { state: 'cold', kp: 200, ti: 540, effective: 2200, integral: 2250 - i * 100, heattarget: 2290 }
    );
    const m = prep(d, AT, 0);
    check('cold proportional in degrees C', near(m.cprop[1], 1) && near(m.cprop[2], 3));
    check(
        'cold integral is the setpoint asked for less the proportional',
        near(m.cint[1], 21.9) && near(m.cint[2], 19.9)
    );
    check('cold PI parts in target control only', nan(m.cprop[0]) && nan(m.cint[0]));
    const f = prep(d, AT, 1);
    check('cold proportional in Fahrenheit is a difference', near(f.cprop[1], 1.8));
    check('cold integral in Fahrenheit is a temperature', near(f.cint[1], 71.42));
    check('cold parts add up to the setpoint asked for, in Fahrenheit', near(f.cint[2] + f.cprop[2], f.asked[2]));
    const o = prep(
        log(2, () => ({ state: 'cold', effective: 2200, integral: 2150, heattarget: 2290 })),
        AT,
        0
    );
    check('no cold PI parts in a log with no kp in target control', nan(o.cint[0]) && nan(o.cprop[0]));
    check('setpoint asked for still there with no kp', near(o.asked[0], 22.9));
}

// Target control's integral in the heat deficit column, in 0.001: taken as it is, and the proportional is the setpoint
// asked for less it. The heat deficit itself is of demand control only.
{
    const d = log(4, i =>
        i == 0
            ? { heatw: 1500, integral: 1200, kp: 900, ti: 90, effective: 2200, deficit: -42 }
            : i == 3
              ? { state: 'cold', kp: 200, ti: 540, effective: 2200, integral: 2150, heattarget: 2290 }
              : {
                    state: 'cold',
                    kp: 200,
                    ti: 540,
                    effective: 2200,
                    integral: 2193,
                    heattarget: 2290,
                    deficit: 22718 + i
                }
    );
    const m = prep(d, AT, 0);
    check('cold integral from the heat deficit column', near(m.cint[1], 22.719) && near(m.cint[2], 22.72));
    check('cold proportional is the setpoint asked for less it', near(m.cprop[1], 0.181) && near(m.cprop[2], 0.18));
    check('cold PI parts worked out where the column has none', near(m.cprop[3], 1) && near(m.cint[3], 21.9));
    check('heat deficit in demand control only', m.deficit[0] == -42 && nan(m.deficit[1]) && nan(m.deficit[3]));
    const f = prep(d, AT, 1);
    check('cold integral from the column in Fahrenheit', near(f.cint[1], 72.8942));
    check('cold proportional from the column in Fahrenheit is a difference', near(f.cprop[1], 0.3258));
}

// Target control: the unit's own room less its setpoint, and no heat request, which is a placeholder there
{
    const d = log(2, i =>
        i ? { state: 'cold', intake: 2400, setpoint: 2150, heatw: 6000 } : { intake: 2300, setpoint: 3000, heatw: 1500 }
    );
    const m = prep(d, AT, 0);
    check('unit room less setpoint in target control only', nan(m.unitgap[0]) && near(m.unitgap[1], 2.5));
    check('unit room less setpoint in Fahrenheit is a difference', near(prep(d, AT, 1).unitgap[1], 4.5));
    check('heat request in demand control only', m.heatw[0] == 1500 && nan(m.heatw[1]));
    // A sample that ends not running has the means of what ran before it in it
    const o = prep(
        log(2, i => ({ state: i ? 'off' : 'idle', heatw: 900, heattarget: 950 })),
        AT,
        0
    );
    check('heat request and heat target with heating off', o.heatw[0] == 900 && o.heattarget[0] == 950);
    check('none of either while not running', nan(o.heatw[1]) && nan(o.heattarget[1]));
}

// Marks at a change of kp or ti: each control's own, none where the control changes
{
    const m = prep(
        log(8, i =>
            i < 2
                ? { kp: 900, ti: 90 }
                : i < 6
                  ? { state: 'cold', kp: i < 4 ? 200 : 150, ti: 540 }
                  : { kp: 900, ti: 90 }
        ),
        AT,
        0
    );
    check('kp in target control', m.tune(2) == 'kp 2 ℃/℃, ti 540 min' && m.tune(0) == 'kp 900 W/℃, ti 90 min');
    check(
        'one mark, where the target control kp changes',
        m.marks.length == 1 && m.marks[0].t == m.t[3] && m.marks[0].s == 'kp 1.5 ℃/℃, ti 540 min'
    );
    check('a mark knows its control', m.marks[0].mode == 'cold');
}

// The range shown: which controls ran in it
{
    const m = prep(
        log(4, i => ({ state: ['demand', 'idle', 'cold', 'cold'][i] })),
        AT,
        0
    );
    const a = G.modes(m, 0, 3),
        b = G.modes(m, 1, 3),
        c = G.modes(m, 0, 1);
    check('modes in the range', a.demand && a.cold && !b.demand && b.cold && c.demand && !c.cold);
}

// Average room less target in target control, in bins, defrosts left out
{
    const errs = [-0.12, -0.04, 0.01, 0.04, 0.06, 0.14, 0.16, 0.5];
    const m = prep(
        log(12, i =>
            i < 8
                ? { state: 'cold', effective: 2200, integral: Math.round(2200 + errs[i] * 100) }
                : i < 10
                  ? { state: 'cold', sub: 'defrost', effective: 2200, integral: 1900 }
                  : { effective: 2200, integral: 1000 }
        ),
        AT,
        0
    );
    const h = G.offTarget(m, 0, 11, 0.1);
    check('off target: target control out of a defrost only', h.n == 8);
    check('off target: bins centred on whole tenths', h.bins.map(b => Math.round(b.x * 10)).join() == '-1,0,1,2,3,4,5');
    check('off target: count in each bin', h.bins.map(b => b.n).join() == '1,3,2,1,0,0,1');
    check('off target: median', near(h.median, 0.05, 1e-6));
    check('off target: only the range asked for', G.offTarget(m, 0, 3, 0.1).n == 4);
    check('off target: none', G.offTarget(m, 10, 11, 0.1).n == 0);
    const f = G.offTarget(prep(m.d, AT, 1), 0, 11, 0.2);
    check('off target in Fahrenheit is a difference', near(f.median, 0.09, 1e-6));
}

// Target control's integral by outdoor temperature: one point per hour, from means over the hour
{
    // Three whole hours: read 15 s before an hour starts, so that the last sample ends the third
    const at = 277778 * 3600000 - 15000;
    const m = prep(
        log(720, i => {
            const h = Math.floor(i / 240);
            return h == 1 && i % 240 >= 100
                ? { kp: 900, ti: 90 }
                : {
                      state: 'cold',
                      kp: 200,
                      ti: 540,
                      effective: 2200,
                      integral: 2200,
                      heattarget: 2300 + h * 100 + (i % 2) * 20,
                      outdoor: -100 * h - (i % 2) * 50
                  };
        }),
        at,
        0
    );
    const p = G.integralByOutdoor(m, 0, 719);
    check('integral by outdoor: one point per hour with half an hour or more of target control', p.length == 2);
    check(
        'integral by outdoor: hourly means',
        p.length == 2 && near(p[1].integral, 25.1, 1e-6) && near(p[1].outdoor, -2.25, 1e-6)
    );
    check('integral by outdoor: only the range asked for', G.integralByOutdoor(m, 0, 479).length == 1);
    const o = prep(
        log(300, () => ({ state: 'cold', outdoor: 0, effective: 2200, integral: 2200, heattarget: 2300 })),
        at,
        0
    );
    check('integral by outdoor: none without kp', G.integralByOutdoor(o, 0, 299).length == 0);
}

// Means: heat output over 2 hours, COP over 6 hours with the defrosts counted in
{
    const m = prep(
        log(400, i =>
            i >= 200 && i < 240
                ? { sub: 'defrost', heatout: 0, power: 900 }
                : i == 250
                  ? { heatout: 500, power: 50 }
                  : { heatout: 3000, power: 1000 }
        ),
        AT,
        0
    );
    check('no mean heat output before half an hour of samples', nan(m.hm[118]) && near(m.hm[119], 3000));
    check('mean heat output counts the defrost in', m.hm[239] < 3000 && near(m.hm[239], (3000 * 200) / 240));
    check('COP of a sample', near(m.cop[0], 3));
    check('no COP in a defrost or at next to no power', nan(m.cop[210]) && nan(m.cop[250]));
    check('no mean COP before half an hour', nan(m.cm[118]) && near(m.cm[119], 3));
    check('mean COP is all the heat over all the power', near(m.cm[239], (3000 * 200) / (1000 * 200 + 900 * 40)));
}

// Shading and the marks at a change of kp or ti
{
    const m = prep(
        log(8, i => ({
            sub: i == 2 || i == 3 ? 'defrost' : i == 4 ? 'hold' : '',
            state: i == 6 ? 'idle' : 'demand',
            kp: i < 5 ? 900 : 600,
            ti: 60
        })),
        AT,
        0
    );
    check('shaded runs', m.runs.map(r => r.v).join() == 'defrost,hold,idle');
    check('a run covers its samples', m.runs[0].a == m.t[1] && m.runs[0].b == m.t[3]);
    check('the overview has the same with no target control', m.ovRuns.map(r => r.v).join() == 'defrost,hold,idle');
    const c = prep(
        log(6, i => ({ state: i < 4 ? 'cold' : 'demand', sub: i == 1 ? 'defrost' : '' })),
        AT,
        0
    );
    check('target control is not shaded on the strips', c.runs.map(r => r.v).join() == 'defrost');
    check('target control is shaded on the overview', c.ovRuns.map(r => r.v).join() == 'cold,defrost,cold');
    check('up to where it ends', c.ovRuns[2].b == c.t[3]);
    check(
        'one mark, where kp changes',
        m.marks.length == 1 && m.marks[0].t == m.t[4] && m.marks[0].s == 'kp 600 W/℃, ti 60 min'
    );
}

// Power drawn at each level: steady running only
{
    const m = prep(
        log(120, i =>
            i < 60
                ? {
                      demand: 95,
                      quiet: 1,
                      power: i < 8 ? 100 : 600 + (i % 3) * 10,
                      sub: i >= 40 && i < 50 ? 'defrost' : ''
                  }
                : { demand: 100, quiet: 1, power: i < 68 ? 700 : 1400 }
        ),
        AT,
        0
    );
    const p = G.levelPower(m, 0, 119);
    check('a row for each level seen, in table order', p.map(r => r.key).join() == '95,100q');
    check('table watts beside it', p[0].table == 640 && p[1].table == 1510);
    check('median leaves out the two minutes after a change', p[0].median == 610 && p[1].median == 1400);
    check('and the defrost, and the two minutes after it', p[0].n == 60 - 8 - 10 - 8);
    check('spread', p[0].lo == 600 && p[0].hi == 620);
    check('only the range asked for', G.levelPower(m, 0, 59).length == 1);
}

// Defrosts: the COP of each cycle, and the room through each
{
    const m = prep(
        log(700, i => {
            const c = i % 280,
                def = i >= 100 && c >= 100 && c < 140;
            return {
                sub: def ? 'defrost' : '',
                heatout: def ? 0 : 3000,
                power: def ? 500 : 1000,
                outdoor: i < 380 ? -500 : -700,
                smoothed: 2200 - (def ? (c - 100) * 2 : c >= 140 && c < 180 ? (180 - c) * 2 : 0)
            };
        }),
        AT,
        0
    );
    const s = G.defrostStarts(m, 0, 699);
    check('defrost starts', s.join() == '100,380,660');
    check('only in the range', G.defrostStarts(m, 200, 500).join() == '380');
    const c = G.cycles(m, s);
    check('one cycle between each two defrosts', c.length == 2);
    check('cycle COP counts its defrost in', near(c[0].cop, (3000 * 240) / (1000 * 240 + 500 * 40)));
    check('cycle outdoor temperature', near(c[0].outdoor, -5) && near(c[1].outdoor, -7));
    check('cycle length in minutes, from one defrost start to the next', c[0].min == 70 && c[1].min == 70);
    const th = G.through(m, s, 10, 45);
    check(
        'a line for each defrost, from 10 minutes before to 45 after',
        th.lines.length == 3 && th.lines[0].length == 55 * 4 + 1
    );
    check('from where the room stood when the defrost began', th.lines[0][40] === 0 && near(th.lines[0][80], -0.8));
    check('nothing past the end of the log', th.lines[2][80] == null && near(th.lines[2][79], -0.78));
    check(
        'median and its lowest point',
        near(th.median[80], -0.8) && th.low.j == 80 && near(th.low.min, 10) && near(th.low.v, -0.8)
    );
}

// The line through the samples: every sample when they are few, the least and most of each pixel column when many
{
    const t = [],
        v = [],
        x = ms => ms / 1000,
        y = w => 100 - w;
    for (let i = 0; i < 6; i++) {
        t.push(i * 1000);
        v.push(i == 3 ? null : i * 10);
    }
    check('line', G.path(t, v, 0, x, y, 0, 5, 100) == 'M0.0,100.0L1.0,90.0L2.0,80.0M4.0,60.0L5.0,50.0');
    check(
        'stepped line holds each value back to the sample before',
        G.path(t, v, 1, x, y, 0, 2, 100) == 'M0.0,100.0V90.0H1.0V80.0H2.0'
    );
    check('part of it', G.path(t, v, 0, x, y, 1, 2, 100) == 'M1.0,90.0L2.0,80.0');
    const T = [],
        V = [];
    for (let i = 0; i < 10000; i++) {
        T.push(i * 10);
        V.push(i == 5000 ? 90 : i == 7000 ? null : 20);
    }
    const p = G.path(T, V, 0, x, y, 0, 9999, 100);
    check('many samples: a short path', p.length < 100 * 40);
    check('many samples: a spike of one sample is kept', p.indexOf('V10.0') > 0);
    check('many samples: a gap is kept', p.split('M').length == 3);
}

// The samples since the log held, added to it
{
    // A reply as the device gives it: n samples from number seq, the last kept ago s before it was read at at
    const reply = (n, seq, begin, ago, f, at) => {
        const d = log(n, f);
        d.ago = d.ago.map(a => a + ago);
        return G.fromJson(Object.assign(d, { boot: 7, begin: begin, seq: seq }), at);
    };
    const ages = m => Array.from(m.t, t => m.now - t).join(),
        list = a => Array.from(a).join();
    const d = reply(4, 100, 0, 5, i => ({ room: 2000 + i, demand: 40 }), AT);
    const at2 = AT + 27000; // Read 27 s later: two more samples, the last kept 2 s before
    const e = reply(2, 104, 0, 2, i => ({ room: 3000 + i, demand: 95 }), at2);
    e.table = '40:300';
    const m = G.merge(d, e, 0);
    check('merge: the new samples follow the ones held', list(m.room) == '2000,2001,2002,2003,3000,3001');
    check(
        'merge: every column grows',
        m.n == 6 && m.demand.length == 6 && m.state.length == 6 && m.sub.length == 6 && m.t.length == 6
    );
    check('merge: ages are as at the later read', ages(m) == '77,62,47,32,17,2');
    check('merge: the first sample keeps its number', m.seq == 100 && m.boot == 7);
    check('merge: the table is the later one', m.table == '40:300' && m.interval == 15 && m.states.length == 5);
    check('merge: the log held is not changed', d.room.length == 4 && d.n == 4 && ages(d) == '50,35,20,5');
    const p = G.prep(m, 0);
    check('merge: a sample held keeps its time', p.t[3] == AT - 5000 && p.t[5] == at2 - 2000);
    const none = G.merge(d, reply(0, 104, 0, 0, () => ({}), AT + 3000), 0);
    check('merge: no new samples', none.n == 4 && ages(none) == '53,38,23,8' && none.seq == 100);
    const s = G.merge(d, e, 50);
    check('merge: samples older than the span are left out', ages(s) == '47,32,17,2' && s.seq == 102);
    check('merge: in every column', list(s.room) == '2002,2003,3000,3001' && s.state.length == 4);
    e.begin = 103;
    const b = G.merge(d, e, 0);
    check('merge: samples the device no longer holds are left out', list(b.room) == '2003,3000,3001' && b.seq == 103);
    // since=104 answered from the start of the block that holds sample 104, which is 102
    const o = reply(4, 102, 0, 2, i => ({ room: [2002, 2003, 3000, 3001][i] }), at2);
    const c = G.merge(d, o, 0);
    check(
        'merge: of a reply that starts before the next sample, only what follows',
        list(c.room) == '2000,2001,2002,2003,3000,3001' && ages(c) == '77,62,47,32,17,2' && c.seq == 100
    );
    // span= answered from the start of the block that holds the first sample asked for: the log is longer than the
    // span, and stays so as it moves on
    const long = reply(10, 100, 0, 0, i => ({ room: 2000 + i }), AT);
    const l = G.merge(long, reply(1, 110, 0, 0, () => ({ room: 3000 }), AT + 15000), 60);
    check(
        'merge: older than the span, no more are left out than are added',
        l.n == 10 && l.seq == 101 && ages(l) == '135,120,105,90,75,60,45,30,15,0'
    );
}

// A log as /graph.json gave it, as the log held
{
    const j = Object.assign(
        log(3, i => ({ room: 2100 + i, fanset: i ? 3 : null, quiet: i == 1 ? 1 : null, sub: i == 2 ? 'defrost' : '' })),
        { boot: 7, begin: 90, seq: 100 }
    );
    const d = G.fromJson(j, AT);
    check(
        'from JSON: the head',
        d.interval == 15 &&
            d.table == TABLE &&
            d.boot == 7 &&
            d.begin == 90 &&
            d.seq == 100 &&
            d.n == 3 &&
            d.states.length == 5 &&
            d.subs.length == 4
    );
    check(
        'from JSON: typed columns, as decode gives them',
        G.COLUMNS.every(
            (c, k) => d[c] instanceof (k ? (k < 21 ? Int16Array : Uint8Array) : Uint32Array) && d[c].length == 3
        )
    );
    check(
        'from JSON: values, and not known as the log has it',
        d.room[2] == 2102 &&
            d.outdoor[0] == -32768 &&
            d.fanset[0] == 255 &&
            d.fanset[1] == 3 &&
            d.quiet[1] == 1 &&
            d.quiet[2] == 255 &&
            d.sub[2] == 1 &&
            d.state[0] == 2
    );
    check(
        'from JSON: the time of each sample',
        [0, 1, 2].every(i => d.epoch + d.t[i] * 1000 == AT - j.ago[i] * 1000)
    );
    const old = { interval: 15, ago: [30, 15, 0], room: [2000, null, 2002], state: [2, 2, 2], states: j.states };
    const o = G.fromJson(old, AT);
    check(
        'from JSON: a column an old log lacks is not known throughout',
        o.intake.every(v => v == -32768) && o.fanset.every(v => v == 255) && o.quiet.every(v => v == 255)
    );
    check('from JSON: no sub-state in a log with none', o.sub.every(v => v == 0) && o.subs.join() == '');
    check('from JSON: drawn as before', nan(prep(o, AT, 0).room[1]) && near(prep(o, AT, 0).room[2], 20.02));
    check('from JSON: no samples', G.fromJson({ interval: 15, ago: [] }, AT).n == 0);
}

// Series in the units shown, NaN for not known, for what is drawn straight from the log as well
{
    const m = prep(
        log(3, i => ({ room: 2100 + i, power: i ? 900 : null, heatout: 2500, comp: 40, fan: i == 1 ? null : 800 })),
        AT,
        0
    );
    check(
        'series are Float64Array',
        ['t', 'room', 'outdoor', 'levW', 'levH', 'power', 'heatout', 'comp', 'fan', 'cop', 'hm', 'cff'].every(
            c => m[c] instanceof Float64Array && m[c].length == 3
        )
    );
    check('not known is NaN', nan(m.power[0]) && nan(m.outdoor[1]) && nan(m.fan[1]) && nan(m.cop[0]));
    check(
        'power, heat output, compressor and fan as logged',
        m.power[1] == 900 && m.heatout[0] == 2500 && m.comp[2] == 40 && m.fan[2] == 800
    );
    const t = prep(
        log(2, i => ({ kp: 900, ti: i ? null : 0 })),
        AT,
        0
    );
    check('no integral with ti 0 or not known', t.tune(0) == 'kp 900 W/℃, no integral' && t.tune(1) == t.tune(0));
}

// The outdoor temperature drawn is the controller's: averaged over half an hour, and held through a defrost and the
// hold after it, when the unit's reading jumps
{
    const m = prep(
        log(480, i => ({
            state: 'cold',
            outdoor: i >= 120 && i < 160 ? -200 : -500,
            sub: i >= 120 && i < 140 ? 'defrost' : i >= 140 && i < 160 ? 'hold' : ''
        })),
        AT,
        0
    );
    check('outdoor: starts at the reading', m.outs[0] == -5);
    check('outdoor: held through a defrost and its hold', m.outs[139] == -5 && m.outs[159] == -5 && m.outs[479] == -5);
    check('outdoor: the reading is kept beside it', m.outdoor[130] == -2);
    const s = prep(
        log(480, i => ({ outdoor: i < 120 ? 0 : -1000 })),
        AT,
        0
    );
    check(
        'outdoor: averaged over half an hour',
        s.outs[119] == 0 && near(s.outs[239], -10 * (1 - Math.pow(1 - 15 / 1815, 120)), 1e-9) && s.outs[479] < -9.4
    );
    const g = prep(
        log(40, i => (i < 5 || (i >= 20 && i < 30) ? {} : { outdoor: i < 20 ? -300 : -900 })),
        AT,
        0
    );
    check('outdoor: none before the first reading', nan(g.outs[4]) && g.outs[5] == -3);
    check('outdoor: held while there is no reading', g.outs[25] == -3 && g.outs[30] < -3);
    check('outdoor in Fahrenheit', prep(m.d, AT, 1).outs[0] == 23);
}

// Target control with cold.ff: the scale column has what the feed-forward has moved the integral by, in 0.001
{
    const m = prep(
        log(4, i => ({ state: i < 3 ? 'cold' : 'demand', scale: i < 3 ? -1500 + i * 250 : 300 })),
        AT,
        0
    );
    check(
        'feed-forward: the scale column in target control',
        near(m.cff[0], -1.5) && near(m.cff[2], -1) && nan(m.cff[3])
    );
    check('feed-forward: no heat per watt in target control', nan(m.scale[0]) && near(m.scale[3], 3));
    check('feed-forward in Fahrenheit is a difference', near(prep(m.d, AT, 1).cff[0], -2.7));
    const z = prep(
        log(4, () => ({ state: 'cold', scale: 0 })),
        AT,
        0
    );
    check(
        'feed-forward: none drawn when it has moved nothing',
        z.cff.every(nan)
    );
}

// The integral in two parts: what the feed-forward has moved it by, and the rest, which is what the room error alone
// has made of it
{
    const d = log(4, i =>
        i < 3
            ? { state: 'cold', heattarget: 2260, deficit: 22500, scale: i == 1 ? 0 : -1500 + i * 250 }
            : { deficit: -42, scale: 300 }
    );
    const m = prep(d, AT, 0);
    check('integral from the room: the integral less the feed-forward', near(m.croom[0], 24) && near(m.croom[2], 23.5));
    check('integral from the room: the integral where the feed-forward has moved nothing', near(m.croom[1], 22.5));
    check('integral from the room: in target control only', nan(m.croom[3]));
    const f = prep(d, AT, 1);
    check('integral from the room in Fahrenheit is a temperature', near(f.croom[0], 75.2));
    check('the parts of the integral add up to it in Fahrenheit', near(f.croom[0] + f.cff[0], f.cint[0]));
    const z = prep(
        log(3, () => ({ state: 'cold', heattarget: 2260, deficit: 22500, scale: 0 })),
        AT,
        0
    );
    check(
        'integral from the room: all of the integral with no feed-forward',
        nan(z.cff[0]) && near(z.croom[0], 22.5)
    );
}

// A line drawn as its change since the left edge of the range shown starts from its first value there
{
    check('base: the first value in the range', G.base([null, 3, 5, 7], 0, 3) == 3 && G.base([1, 3, 5], 1, 2) == 3);
    check('base: nothing to take off when the range has no value', G.base([1, null, null], 1, 2) == 0);
}

// The outdoor temperature beside the setpoint: the controller's, in target control only
{
    const m = prep(
        log(4, i => ({ state: i < 2 ? 'cold' : 'demand', outdoor: -500 })),
        AT,
        0
    );
    check('outdoor of target control only', m.couts[0] == -5 && m.couts[1] == -5 && nan(m.couts[2]));
    check('outdoor of the room strip in both', m.outs[3] == -5);
}

// The effective target is drawn only where the log has it away from the target
{
    const same = prep(
        log(3, i => (i ? { target: 2250, effective: 2250 } : { state: 'off', target: 2250 })),
        AT,
        0
    );
    check(
        'effective target: not drawn when it is the target throughout',
        same.effshow.every(nan)
    );
    check('effective target: still there for what is worked out from it', near(same.effective[1], 22.5));
    const curve = prep(
        log(3, i => ({ target: 2250, effective: i == 2 ? 2300 : 2250 })),
        AT,
        0
    );
    check(
        'effective target: all of it drawn when the curve has moved it',
        near(curve.effshow[0], 22.5) && near(curve.effshow[2], 23)
    );
}

// What the unit was told beside the setpoint: quiet outdoor in target control, and the fan setting
{
    const m = prep(
        log(8, i => ({
            state: i < 6 ? 'cold' : 'demand',
            quiet: i < 2 || i > 5 ? 1 : i == 4 ? null : 0,
            fanset: i < 3 ? 0 : i < 5 ? 3 : i < 7 ? 6 : null
        })),
        AT,
        0
    );
    check('quiet outdoor: runs of on and off', m.quietRuns.map(r => r.v).join() == 'on,off,off');
    check('quiet outdoor: a run covers its samples', m.quietRuns[1].a == m.t[1] && m.quietRuns[1].b == m.t[3]);
    check('quiet outdoor: in target control only, where it is known', m.quietRuns[2].b == m.t[5]);
    check('fan setting: runs by name', m.fanRuns.map(r => r.v).join() == 'auto,3,quiet');
    check('fan setting: in demand control too, where it is known', m.fanRuns[2].b == m.t[6]);
    check('fan names', G.FAN.join() == 'auto,1,2,3,4,5,quiet');
}

// The range shown in figures
{
    const d = log(480, i => {
        const def = (i >= 100 && i < 140) || (i >= 300 && i < 320);
        return {
            state: 'cold',
            sub: def ? 'defrost' : '',
            power: 1000,
            heatout: def ? 0 : 3000,
            outdoor: i < 240 ? -400 : -600,
            smoothed: 2250 + (i % 2) * 20,
            effective: 2200
        };
    });
    const m = prep(d, AT, 0);
    const f = G.figures(m, 0, 479);
    check('figures: hours', near(f.hours, 2));
    check('figures: electricity and heat in kWh', near(f.kwh, 2) && near(f.heat, 5.25));
    check('figures: COP counts the defrosts in', near(f.cop, 2.625));
    check('figures: defrosts and their share of the time', f.defrosts == 2 && near(f.defrost, 0.125));
    check(
        'figures: room less the effective target',
        near(f.room.mean, 0.6) && near(f.room.lo, 0.5) && near(f.room.hi, 0.7)
    );
    check('figures: outdoor is the one drawn', f.outdoor.hi == -4 && f.outdoor.lo < -4 && f.outdoor.lo > -6);
    const h = G.figures(m, 0, 239);
    check('figures: only the range asked for', near(h.hours, 1) && h.defrosts == 1 && near(h.outdoor.mean, -4));
    check(
        'figures: room less target in Fahrenheit is a difference',
        near(G.figures(prep(d, AT, 1), 0, 479).room.mean, 1.08)
    );
    const n = G.figures(
        prep(
            log(4, () => ({})),
            AT,
            0
        ),
        0,
        3
    );
    check('figures: none of what the log has not', n.kwh == null && n.heat == null && n.cop == null);
    check('figures: no outdoor or room either', n.outdoor == null && n.room == null && n.defrosts == 0);
    const p = G.figures(
        prep(
            log(4, i => ({ power: i ? 400 : null, heatout: 1200 })),
            AT,
            0
        ),
        0,
        3
    );
    check('figures: COP from the samples with both', near(p.cop, 3) && near(p.kwh, 0.005) && near(p.heat, 0.02));
}

// The line through the hours of integral by outdoor temperature: its slope is what cold.ff should be
{
    const pts = [];
    for (let i = 0; i < 24; i++) {
        const o = -10 + i * 0.5;
        pts.push({ outdoor: o, integral: 23 - 0.15 * o + (i % 2 ? 0.01 : -0.01) });
    }
    const f = G.integralSlope(pts, 3);
    check('slope: least squares over the hours', f && near(f.slope, -0.15, 0.002) && f.n == 24);
    check(
        'slope: the line over the range of the hours',
        f && f.lo == -10 && f.hi == 1.5 && near(f.a - f.b, 0.15 * 11.5, 0.02)
    );
    check('slope: none with fewer than 12 hours', G.integralSlope(pts.slice(0, 11), 3) == null);
    check('slope: none over a narrow range of outdoor temperature', G.integralSlope(pts.slice(0, 12), 6) == null);
    check('slope: none without hours', G.integralSlope([], 3) == null);
}

// Not known is NaN as well as null, to all that reads the series
{
    check('known', G.known(0) && G.known(-1.5) && !G.known(null) && !G.known(undefined) && !G.known(NaN));
    check('base: NaN is not known', G.base([NaN, 3, 5], 0, 2) == 3 && G.base([1, NaN, NaN], 1, 2) == 0);
    const t = [0, 1000, 2000, 3000, 4000, 5000],
        x = ms => ms / 1000,
        y = w => 100 - w;
    check(
        'path: NaN breaks the line as null does',
        G.path(t, [0, 10, 20, NaN, 40, 50], 0, x, y, 0, 5, 100) ==
            G.path(t, [0, 10, 20, null, 40, 50], 0, x, y, 0, 5, 100)
    );
    const T = [],
        V = [];
    for (let i = 0; i < 10000; i++) {
        T.push(i * 10);
        V.push(i == 7000 ? NaN : i == 5000 ? 90 : 20);
    }
    check('path: NaN breaks the line of many samples', G.path(T, V, 0, x, y, 0, 9999, 100).split('M').length == 3);
    // Demand control and target control by turns, defrosts, and a value not known here and there in each column
    const rich = i => {
        const h = Math.floor(i / 240),
            cold = h % 2 == 1,
            c = i % 280,
            def = i > 100 && c >= 100 && c < 130;
        return {
            state: cold ? 'cold' : i % 97 == 0 ? 'idle' : 'demand',
            sub: def ? 'defrost' : c >= 130 && c < 140 ? 'hold' : '',
            demand: cold ? 100 : [40, 95, 100][h % 3],
            quiet: i % 5 ? h % 2 : null,
            power: i % 17 ? (def ? 500 : 900 + (i % 7) * 10) : null,
            heatout: i % 19 ? (def ? 0 : 2800 + (i % 11) * 10) : null,
            outdoor: i % 23 ? -500 - h * 30 : null,
            smoothed: i % 29 ? 2150 + (i % 13) : null,
            target: 2200,
            effective: i % 31 ? 2200 : null,
            integral: cold ? 2190 + (i % 9) : 1200,
            heattarget: cold ? 2300 + (i % 5) : 2500,
            kp: cold ? 200 : 900,
            ti: cold ? 540 : 90,
            deficit: cold ? (i % 37 ? 22500 + (i % 50) : null) : -40,
            scale: cold ? -1000 + (i % 100) : 300,
            heatw: 1500,
            intake: 2300,
            setpoint: 2150,
            liquid: 4000,
            fan: 900,
            comp: 50,
            fanset: i % 3
        };
    };
    function conv(m, f) {
        // m with f applied to each value of every series, and of every column of its log that is a plain list
        const map = (a, c) =>
            (Array.isArray(a) || a instanceof Float64Array) &&
            ['state', 'sub', 'lev', 'states', 'subs', 'levels'].indexOf(c) < 0
                ? Array.from(a, f)
                : a;
        const o = {},
            d = {};
        Object.keys(m).forEach(c => (o[c] = map(m[c], c)));
        Object.keys(m.d).forEach(c => (d[c] = map(m.d[c], c)));
        o.d = d;
        return o;
    }
    function sums(m) {
        // All that the range shown is summed up in, with NaN told from null
        const k = m.k - 1,
            s = G.defrostStarts(m, 0, k);
        return JSON.stringify(
            [
                G.levelPower(m, 0, k),
                G.offTarget(m, 0, k, 0.1),
                G.integralByOutdoor(m, 0, k),
                G.figures(m, 0, k),
                G.cycles(m, s),
                G.through(m, s, 10, 45),
                s
            ],
            (c, v) => (typeof v == 'number' && v !== v ? 'NaN' : v)
        );
    }
    const at = 277778 * 3600000 - 15000;
    [0, 1].forEach(F => {
        const m = prep(log(2400, rich), at, F),
            want = sums(m);
        check(
            'the log has all that is summed up',
            /"defrosts":9/.test(want) && /"key":"95"/.test(want) && /"integral":/.test(want) && /"cop":2\.8/.test(want)
        );
        check('summed up with NaN for not known, ' + F, sums(conv(m, v => (v == null ? NaN : v))) == want);
        check('summed up with null for not known, ' + F, sums(conv(m, v => (v !== v ? null : v))) == want);
    });
}

// Only the latest fetch of the log is wanted: one that has not ended when another starts is aborted, so the device
// stops sending it
{
    const asked = [];
    const get = G.latest((url, init) => {
        asked.push([url, init.signal]);
        return new Promise(() => {});
    });
    get('/graph.pb?span=43200');
    get('/graph.pb');
    check(
        'latest: a new fetch aborts the one before',
        asked.length == 2 && asked[0][1].aborted && !asked[1][1].aborted && asked[1][0] == '/graph.pb'
    );
    get.abort();
    check('latest: abort() aborts the one going', asked[1][1].aborted);
    const done = G.latest(() => Promise.resolve('reply'));
    done('/graph.pb').then(v => check('latest: the reply as it is', v == 'reply'));
}

// ---- /graph.pb ----
const fs = require('fs'),
    path = require('path'),
    pb = require('../protobuf.min.js');
const NONE = -32768,
    NONE8 = 255;
const STATES = ['off', 'idle', 'demand', 'cold', 'nosensor'],
    SUBS = ['', 'defrost', 'hold', 'rest'];
// The columns of a Block in heatlog.proto, from field 3 on: t, 20 int16, 4 uint8
const PB = [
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
// The value of column c in sample number s: a value that changes, one that stays for hundreds of samples, values not
// known, and the ends of int16
function val(c, s) {
    const j = PB.indexOf(c);
    if (c == 't') return 1000 + 15 * s + (s >= 50 ? 2 : 0);
    if (c == 'room') return 2000 + (s % 13);
    if (c == 'outdoor') return -500;
    if (c == 'heatw') return s % 4 ? 1000 + s : NONE;
    if (c == 'ti') return s % 2 ? 32767 : -32767;
    if (c == 'state') return s % 5;
    if (c == 'sub') return s % 4;
    if (c == 'fanset') return s % 8 == 7 ? NONE8 : s % 7;
    if (c == 'quiet') return s % 3 == 2 ? NONE8 : s % 2;
    return s % 50 < 20 ? NONE : j * 10;
}
function packed(v, step) {
    // A column as heatlog.c packs it: each value the change from the one before (from 0) less step, zigzag, and a 0
    // and how many more for a value that goes on by step only
    const items = [];
    let prev = 0,
        i = 0;
    while (i < v.length) {
        const w = v[i++] >>> 0,
            d = (w - prev - step) | 0;
        prev = w;
        if (d) {
            items.push(((d << 1) ^ (d >> 31)) >>> 0);
            continue;
        }
        let run = 0;
        while (i < v.length && v[i] >>> 0 == (prev + step) >>> 0) {
            prev = (prev + step) >>> 0;
            run++;
            i++;
        }
        items.push(0, run);
    }
    return items;
}
// A block of n samples from number seq, each column as heatlog.c packs it. o.col changes the items of a column,
// o.extra(w) writes more fields after the columns
function blk(seq, n, o) {
    return Object.assign({ seq: seq, n: n }, o || {});
}
function encode(head, blocks, extra) {
    // A reply as heatlog.c writes it: the head, then each block. extra(w) writes more fields after the head
    const w = pb.Writer.create(),
        h = Object.assign({ version: 1, interval: 15, table: TABLE, boot: 0xc0ffee42, begin: 100, now: 99999 }, head);
    w.uint32(8).uint32(h.version);
    w.uint32(16).uint32(h.interval);
    w.uint32(26).string(h.table);
    w.uint32(37).fixed32(h.boot);
    w.uint32(40).uint32(h.begin);
    w.uint32(48).uint32(h.now);
    STATES.forEach(s => w.uint32(58).string(s));
    SUBS.forEach(s => w.uint32(66).string(s));
    if (extra) extra(w);
    blocks.forEach(b => {
        w.uint32(74).fork();
        w.uint32(8).uint32(b.seq);
        w.uint32(16).uint32(b.n);
        PB.forEach((c, j) => {
            const v = [];
            for (let s = b.seq; s < b.seq + b.n; s++) v.push(val(c, s));
            const items = b.col && b.col[c] ? b.col[c](packed(v, j ? 0 : 15)) : packed(v, j ? 0 : 15);
            if (!items) return; // Left out
            w.uint32(((3 + j) << 3) | 2).fork();
            items.forEach(z => w.uint32(z));
            w.ldelim();
        });
        if (b.extra) b.extra(w);
        w.ldelim();
    });
    return w.finish();
}
function holds(d, seq, n) {
    // Whether the log d holds samples seq to seq + n - 1 as val() made them, and nothing more
    if (d.seq != seq || d.n != n) return false;
    return PB.every(c => {
        if (d[c].length != n) return false;
        for (let i = 0; i < n; i++)
            if (d[c][i] != (c == 't' ? val(c, seq + i) >>> 0 : val(c, seq + i))) return false;
        return true;
    });
}
function fails(f) {
    try {
        f();
        return false;
    } catch (e) {
        return e instanceof Error;
    }
}

// The reply read into the log held
{
    const two = G.decode(encode({}, [blk(100, 240), blk(340, 240)]), AT);
    check(
        'decode: the head',
        two.interval == 15 &&
            two.table == TABLE &&
            two.boot == 0xc0ffee42 &&
            two.begin == 100 &&
            two.now == 99999 &&
            two.states.join() == STATES.join() &&
            two.subs.join() == SUBS.join()
    );
    check('decode: full blocks, joined', holds(two, 100, 480));
    check(
        'decode: typed columns',
        two.t instanceof Uint32Array &&
            two.room instanceof Int16Array &&
            two.ti instanceof Int16Array &&
            two.state instanceof Uint8Array &&
            two.quiet instanceof Uint8Array
    );
    check(
        'decode: not known as the log has it',
        two.heatw[0] == NONE && two.fanset[3] == NONE8 && two.quiet[1] == NONE8
    );
    check('decode: the ends of int16', two.ti[0] == -32767 && two.ti[1] == 32767);
    check('decode: a sample was now - t before it arrived', two.epoch == AT - 99999000);
    const part = G.decode(encode({}, [blk(100, 240), blk(340, 7)]), AT);
    check('decode: a partial last block', holds(part, 100, 247));
    // The reply to since=345 starts at the start of the block that holds sample 345
    const since = G.decode(encode({}, [blk(340, 7)]), AT);
    check('decode: a reply that starts before the first sample asked for keeps it all', holds(since, 340, 7));
    const gap = G.decode(encode({}, [blk(100, 240), blk(580, 240), blk(820, 3)]), AT);
    check('decode: at a gap between blocks, all before it is left out', holds(gap, 580, 243));
    const over = G.decode(encode({}, [blk(100, 240), blk(300, 240)]), AT);
    check('decode: a block that starts before the end of the one before gives the rest', holds(over, 100, 440));
    const none = G.decode(encode({ begin: 5000 }, []), AT);
    check('decode: no blocks', none.n == 0 && none.seq == 5000 && none.room.length == 0 && none.t.length == 0);
    // The device sends no sample later than now. One that did would be a little after the reply arrived, no more
    const late = G.decode(encode({ begin: 96, now: val('t', 104) - 3 }, [blk(100, 5)]), AT);
    check(
        'decode: a sample later than now is that much after the reply arrived',
        holds(late, 100, 5) && late.epoch + late.t[4] * 1000 == AT + 3000
    );
    const held = G.decode(encode({ begin: 96, now: val('t', 104) - 18 }, [blk(96, 4)]), AT - 15000),
        joined = G.merge(held, late, 600);
    check(
        'merge: and so in the log held',
        joined.n == 9 && joined.seq == 96 && joined.epoch + joined.t[8] * 1000 == AT + 3000
    );
}

// Runs: a value that stays for more than 127 samples has a run of two bytes
{
    const items = packed(
        Array.from({ length: 240 }, (_, i) => val('outdoor', i)),
        0
    );
    check('a run longer than 127 is in the reply', items.length == 3 && items[2] == 238);
    const d = G.decode(encode({}, [blk(0, 240)]), AT);
    check('decode: a run longer than 127', d.outdoor.every(v => v == -500) && holds(d, 0, 240));
}

// The log is read by its first byte, JSON or protobuf
{
    const j = log(2, i => ({ room: 2000 + i }));
    check('read: JSON', G.read(new TextEncoder().encode(' \n' + JSON.stringify(j)), AT).room[1] == 2001);
    const buf = new Uint8Array(encode({}, [blk(100, 5)])).buffer;
    check('read: protobuf, from an ArrayBuffer', holds(G.read(buf, AT), 100, 5));
}

// What a newer firmware may add is skipped
{
    const more = encode(
        {},
        [
            blk(100, 30, {
                extra: w => {
                    w.uint32((40 << 3) | 2).fork();
                    [1, 2, 300].forEach(z => w.uint32(z));
                    w.ldelim();
                    w.uint32(41 << 3).uint32(7);
                }
            })
        ],
        w => {
            w.uint32(15 << 3).uint32(12345);
            w.uint32((16 << 3) | 2).string('later');
            w.uint32((17 << 3) | 1).fixed64(1);
            w.uint32((18 << 3) | 5).fixed32(1);
        }
    );
    const d = G.decode(more, AT);
    check('decode: fields it does not know are skipped', holds(d, 100, 30) && d.table == TABLE);
}

// A reply that is not as heatlog.proto has it fails, and does not hang
{
    const good = encode({}, [blk(100, 240), blk(340, 10)]);
    let ok = true;
    for (let len = 0; len < good.length; len++) {
        // Cut short anywhere: it fails, or it is the head and the whole blocks before the cut
        let d = null;
        try {
            d = G.decode(good.subarray(0, len), AT);
        } catch (e) {
            if (!(e instanceof Error)) ok = false;
            continue;
        }
        if (!(d.n == 0 || holds(d, 100, 240))) ok = false;
    }
    check('decode: a reply cut short fails, or is the whole blocks before the cut', ok);
    check('decode: cut in the last block', fails(() => G.decode(good.subarray(0, good.length - 3), AT)));
    check('decode: another version', fails(() => G.decode(encode({ version: 2 }, [blk(100, 2)]), AT)));
    check(
        'decode: a column of more samples than its block',
        fails(() => G.decode(encode({}, [blk(100, 5, { col: { room: z => z.concat([2]) } })]), AT))
    );
    check(
        'decode: a column of fewer',
        fails(() => G.decode(encode({}, [blk(100, 5, { col: { kp: z => z.slice(0, -2) } })]), AT))
    );
    check(
        'decode: a run past the end of its block, however long',
        fails(() => G.decode(encode({}, [blk(100, 5, { col: { power: () => [0, 0xffffffff] } })]), AT))
    );
    check(
        'decode: a column left out',
        fails(() => G.decode(encode({}, [blk(100, 5, { col: { sub: () => null } })]), AT))
    );
    check(
        'decode: a run with no length',
        fails(() => G.decode(encode({}, [blk(100, 1, { col: { fan: () => [0] } })]), AT))
    );
    check(
        'decode: a column twice in a block',
        fails(() =>
            G.decode(
                encode({}, [
                    blk(100, 1, {
                        extra: w => {
                            w.uint32((22 << 3) | 2).fork();
                            w.uint32(4);
                            w.ldelim();
                        }
                    })
                ]),
                AT
            )
        )
    );
    check('decode: not a reply at all', fails(() => G.decode(new TextEncoder().encode('<html>404</html>'), AT)));
}

// The page's columns are those of heatlog.proto
{
    const proto = fs.readFileSync(path.join(__dirname, '..', 'heatlog.proto'), 'utf8'),
        block = proto.slice(proto.indexOf('message Block'));
    const cols = Array.from(block.matchAll(/repeated uint32 (\w+) = (\d+);/g), m => m[1] + '=' + m[2]);
    check('columns as heatlog.proto numbers them', cols.join() == G.COLUMNS.map((c, j) => c + '=' + (3 + j)).join());
    check('the test writes them so too', PB.join() == G.COLUMNS.join());
    check('seq and n first', /uint32 seq = 1;/.test(block) && /uint32 n = 2;/.test(block));
}

// The reply of heatlog.c's own encoder, and what /graph.json gave for the same samples: make -C ESP test has
// heatlog_test write both to HEATLOG_PB_OUT
{
    const dir = process.env.HEATLOG_PB_OUT;
    if (!dir) console.log('Skipped the reply of heatlog.c: HEATLOG_PB_OUT is not set (make -C ESP test sets it)');
    else {
        const body = fs.readFileSync(path.join(dir, 'reply.pb')),
            want = JSON.parse(fs.readFileSync(path.join(dir, 'reply.json'), 'utf8'));
        const got = G.decode(new Uint8Array(body), AT),
            json = G.fromJson(want, AT),
            times = d => Array.from(d.t, t => d.epoch + t * 1000).join();
        const bad = ['interval', 'table', 'boot', 'begin', 'seq', 'n', 'states', 'subs']
            .concat(G.COLUMNS.slice(1))
            .filter(c => String(got[c]) != String(json[c]) || got[c].constructor != json[c].constructor);
        if (times(got) != times(json)) bad.push('t');
        check('the reply of heatlog.c reads as /graph.json gave it ' + bad.join(), !bad.length);
        check('the reply of heatlog.c has many samples', want.ago.length > 480 && got.n == want.ago.length);
    }
}

setImmediate(() => {
    // After the checks that wait for a promise
    console.log(passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
});
