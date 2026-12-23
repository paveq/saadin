// Host unit test for the heating log (heatlog.c)
// Build and run with: make -C ESP test

#include <math.h>
#include <stdlib.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include "../heatctl.h"
#include "../heatlog.h"

static int failed = 0, passed = 0;

#define CHECK(name, cond)                         \
    do {                                          \
        if (cond)                                 \
            passed++;                             \
        else {                                    \
            printf("FAIL %s: %s\n", name, #cond); \
            failed++;                             \
        }                                         \
    } while (0)

#define I HEATLOG_INTERVAL // The tests split a sample in thirds
_Static_assert(I % 3 == 0 && I > 10, "HEATLOG_INTERVAL");

static heatlog_in_t in_none(void)
{
    heatlog_in_t in = {
        .room = NAN,
        .outdoor = NAN,
        .heatw = NAN,
        .power = NAN,
        .target = NAN,
        .effective = NAN,
        .setpoint = NAN,
        .demand = NAN,
        .smoothed = NAN,
        .liquid = NAN,
        .comp = NAN,
        .fan = NAN,
        .intake = NAN,
        .heatout = NAN,
        .integral = NAN,
        .deficit = NAN,
        .heattarget = NAN,
        .scale = NAN,
        .kp = NAN,
        .ti = NAN,
        .state = HEATCTL_OFF,
        .sub = HEATCTL_SUB_NONE,
        .fanset = HEATLOG_NONE8,
        .quiet = HEATLOG_NONE8,
    };
    return in;
}

static heatlog_in_t in_demand(void)
{
    heatlog_in_t in = {
        .room = 21,
        .outdoor = -5,
        .heatw = 400,
        .power = 410,
        .target = 21,
        .effective = 21.3,
        .setpoint = 30,
        .demand = 70,
        .smoothed = 21.1,
        .liquid = 35,
        .comp = 40,
        .fan = 750,
        .intake = 23.5,
        .heatout = 1700,
        .integral = 350,
        .deficit = 120,
        .heattarget = 700,
        .scale = 3,
        .kp = 300,
        .ti = 90,
        .state = HEATCTL_DEMAND,
        .sub = HEATCTL_SUB_NONE,
        .fanset = 3,
        .quiet = 1,
    };
    return in;
}

// A reader of the protobuf reply as a client has it, from heatlog.proto alone: each column of a block is the change
// from the sample before, less the interval for t, and a 0 is followed by how many more samples have none
// (the columns as HEATLOG_COLUMNS has them, which test_proto checks against heatlog.proto)
#define C(name) {#name, offsetof(heatlog_sample_t, name), sizeof(((heatlog_sample_t *)0)->name)}
static const struct {
    const char *name;
    size_t off, size;
} column[HEATLOG_FIELDS] = {HEATLOG_COLUMNS(C)};
#undef C

typedef struct {
    uint32_t version, interval, boot, begin, now, states, subs, blocks, samples;
    char table[64], state[8][16], sub[8][16];
    uint32_t seq[4096], n[4096]; // Of each block
    heatlog_sample_t s[16384];   // The samples of all the blocks, in order
    int bad;                     // Not as heatlog.proto has it
} reply_t;

static uint32_t varint(const uint8_t **p, const uint8_t *end, int *bad)
{ // A uint32 is the low 32 bits of a varint of up to 10 bytes
    uint64_t v = 0;
    for (int s = 0; s < 70 && *p < end; s += 7) {
        uint8_t c = *(*p)++;
        v |= (uint64_t)(c & 127) << s;
        if (c < 128)
            return v;
    }
    *bad = 1;
    return 0;
}

static void text(const uint8_t *p, uint32_t len, char *o, size_t size, int *bad)
{
    if (len >= size)
        *bad = 1;
    else {
        memcpy(o, p, len);
        o[len] = 0;
    }
}

static void decode_block(const uint8_t *p, const uint8_t *end, reply_t *r)
{
    uint32_t seq = 0, n = 0, got[HEATLOG_FIELDS] = {0}, room = sizeof(r->s) / sizeof(*r->s) - r->samples;
    heatlog_sample_t *s = &r->s[r->samples];
    while (p < end && !r->bad) {
        uint32_t key = varint(&p, end, &r->bad), f = (key >> 3) - 3;
        if (key == (1 << 3))
            seq = varint(&p, end, &r->bad);
        else if (key == (2 << 3))
            n = varint(&p, end, &r->bad);
        else if ((key & 7) == 2 && f < HEATLOG_FIELDS) {
            uint32_t len = varint(&p, end, &r->bad), prev = 0, step = f ? 0 : r->interval;
            const uint8_t *e = p + len;
            if (len > (uint32_t)(end - p)) {
                r->bad = 1;
                break;
            }
            while (p < e && !r->bad) {
                uint32_t z = varint(&p, e, &r->bad), run = 1;
                if (z)
                    prev += (z >> 1) ^ -(z & 1);
                else
                    run += varint(&p, e, &r->bad);
                for (; run-- && !r->bad; got[f]++) {
                    prev += step;
                    if (got[f] >= room) {
                        r->bad = 1;
                        break;
                    }
                    void *v = (char *)&s[got[f]] + column[f].off;
                    if (column[f].size == 4)
                        *(uint32_t *)v = prev;
                    else if (column[f].size == 2)
                        *(int16_t *)v = (int16_t)prev;
                    else
                        *(uint8_t *)v = (uint8_t)prev;
                }
            }
        } else
            r->bad = 1;
    }
    for (int f = 0; f < HEATLOG_FIELDS; f++)
        if (got[f] != n)
            r->bad = 1;
    if (!n || r->blocks == sizeof(r->seq) / sizeof(*r->seq))
        r->bad = 1;
    if (r->bad)
        return;
    r->seq[r->blocks] = seq;
    r->n[r->blocks++] = n;
    r->samples += n;
}

static void decode(const uint8_t *p, uint32_t len, reply_t *r)
{
    memset(r, 0, sizeof(*r));
    const uint8_t *end = p + len;
    while (p < end && !r->bad) {
        uint32_t key = varint(&p, end, &r->bad), num = key >> 3, v = 0, l = 0;
        if ((key & 7) == 0)
            v = varint(&p, end, &r->bad);
        else if ((key & 7) == 5 && end - p >= 4) {
            v = p[0] | p[1] << 8 | p[2] << 16 | (uint32_t)p[3] << 24; // Little endian
            p += 4;
        } else if ((key & 7) == 2 && (l = varint(&p, end, &r->bad)) <= (uint32_t)(end - p))
            p += l;
        else {
            r->bad = 1;
            break;
        }
        if (key == (1 << 3))
            r->version = v;
        else if (key == (2 << 3))
            r->interval = v;
        else if (key == (3 << 3 | 2))
            text(p - l, l, r->table, sizeof(r->table), &r->bad);
        else if (key == (4 << 3 | 5))
            r->boot = v;
        else if (key == (5 << 3))
            r->begin = v;
        else if (key == (6 << 3))
            r->now = v;
        else if (key == (7 << 3 | 2) && r->states < 8)
            text(p - l, l, r->state[r->states++], sizeof(*r->state), &r->bad);
        else if (key == (8 << 3 | 2) && r->subs < 8)
            text(p - l, l, r->sub[r->subs++], sizeof(*r->sub), &r->bad);
        else if (key == (9 << 3 | 2))
            decode_block(p - l, p, r);
        else
            r->bad = 1;
        (void)num;
    }
}

static uint8_t pb[1 << 20];

// A reply step by step, as web_graph_pb in Faikout.c sends it, at pb. between(arg) runs before each step but the first,
// as the control loop keeps samples while the log is let go between them. seen[] is heatlog_begin as each packed block
// was asked for, steps how many were asked for.
typedef struct {
    void (*between)(void *);
    void *arg;
    uint32_t seen[4096], steps;
    int big; // A block larger than heatlog_pb_most
} steps_t;

static uint32_t reply(const heatlog_t *l, uint32_t first, uint32_t now, steps_t *st)
{
    static heatlog_sample_t newest[1024];
    heatlog_reply_t r = {.sample = newest};
    uint32_t len = heatlog_reply_start(&r, l, first, pb, sizeof(pb), "100:1000", 0xC0FFEE42, now), b;
    st->steps = st->big = 0;
    while (r.seq < r.end) {
        if (st->between)
            st->between(st->arg);
        st->seen[st->steps++] = heatlog_begin(l);
        if (!(b = heatlog_reply_next(&r, l, pb + len, sizeof(pb) - len)) || b > sizeof(pb) - len)
            break;
        st->big |= b > heatlog_pb_most(l);
        len += b;
    }
    if (st->between)
        st->between(st->arg);
    if ((b = heatlog_reply_last(&r, pb + len, sizeof(pb) - len)) <= sizeof(pb) - len) {
        st->big |= b > heatlog_pb_most(l);
        len += b;
    }
    return len;
}

static uint32_t whole(const heatlog_t *l, uint32_t first, uint32_t now, int *big)
{ // The reply from the block of sample first on, with nothing kept while it is sent
    static steps_t st;
    uint32_t len = reply(l, first, now, &st);
    *big = st.big;
    return len;
}

static reply_t back; // The log as a client reads it

static uint32_t read_back(const heatlog_t *l, uint32_t first)
{ // How many samples a reply from the block of sample first on has, at back.s; 0 if not as heatlog.proto has it
    int big;
    decode(pb, whole(l, first, ~0u, &big), &back);
    return back.bad || big ? 0 : back.samples;
}

static void test_empty(void)
{
    heatlog_sample_t buf[16];
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 4);
    CHECK("empty has no samples", heatlog_end(&l) == 0 && !read_back(&l, 0) && !back.bad);
    heatlog_in_t in = in_demand();
    for (uint32_t now = 1; now <= I; now++)
        heatlog_add(&l, &in, now);
    CHECK("no sample before a full interval", heatlog_end(&l) == 0 && !read_back(&l, 0) && !back.bad);
    heatlog_init(&l, NULL, 0, 4);
    for (uint32_t now = 1; now <= 200; now++)
        heatlog_add(&l, &in, now);
    CHECK("no buffer logs nothing", heatlog_end(&l) == 0 && !read_back(&l, 0) && !back.bad);
}

static void test_one(void)
{
    heatlog_sample_t buf[16];
    const heatlog_sample_t *out = back.s; // As a reply has them
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 4);
    heatlog_in_t in = in_demand();
    for (uint32_t now = 1; now <= I; now++) { // A third of the sample, then the rest
        uint8_t first = now <= I / 3;
        in.room = first ? 20 : 23;
        in.power = first ? 400 : 550;
        in.liquid = first ? 30 : 4.5; // A defrost dip shows in the mean
        in.comp = first ? 40 : 61;
        in.fan = first ? 750 : 0; // The fan stops in a defrost
        in.intake = first ? 23.5 : 22;
        in.heatout = first ? 1700 : -100;
        in.heattarget = first ? 700 : 1000;
        in.target = now <= I - 5 ? 21 : 21.5;
        in.demand = now <= I - 5 ? 70 : 80;
        in.fanset = now <= I - 5 ? 3 : 5;
        in.quiet = now <= I - 5;
        heatlog_add(&l, &in, now);
    }
    in.room = 99; // Starts the next sample, not in this one
    heatlog_add(&l, &in, I + 1);
    CHECK("one sample", read_back(&l, 0) == 1);
    CHECK("sample time is its end", out[0].t == I + 1);
    CHECK("room is the mean", out[0].room == 2200);
    CHECK("power is the mean", out[0].power == 500);
    CHECK("heatw is the mean", out[0].heatw == 400);
    CHECK("liquid is the mean", out[0].liquid == 1300);
    CHECK("comp is the mean", out[0].comp == 54);
    CHECK("fan is the mean", out[0].fan == 250);
    CHECK("intake is the mean", out[0].intake == 2250);
    CHECK("heat output is the mean", out[0].heatout == 500);
    CHECK("heat target is the mean", out[0].heattarget == 900);
    CHECK("outdoor negative", out[0].outdoor == -500);
    CHECK("target is the last", out[0].target == 2150);
    CHECK("demand is the last", out[0].demand == 80);
    CHECK("fan setting is the last", out[0].fanset == 5);
    CHECK("quiet outdoor is the last", out[0].quiet == 0);
    CHECK("effective rounds", out[0].effective == 2130);
    CHECK("setpoint", out[0].setpoint == 3000);
    CHECK("state", out[0].state == HEATCTL_DEMAND && out[0].sub == HEATCTL_SUB_NONE);
}

static void test_unknown(void)
{
    heatlog_sample_t buf[16];
    const heatlog_sample_t *out = back.s; // As a reply has them
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 4);
    heatlog_in_t in = in_none();
    for (uint32_t now = 1; now <= I + 1; now++) {
        in.room = now <= 10 ? 20.5 : NAN; // Mean of the known readings only
        heatlog_add(&l, &in, now);
    }
    CHECK("unknown one sample", read_back(&l, 0) == 1);
    CHECK("partly known room", out[0].room == 2050);
    CHECK("unknown values",
          out[0].outdoor == HEATLOG_NONE && out[0].heatw == HEATLOG_NONE && out[0].power == HEATLOG_NONE &&
              out[0].target == HEATLOG_NONE && out[0].effective == HEATLOG_NONE && out[0].setpoint == HEATLOG_NONE &&
              out[0].demand == HEATLOG_NONE && out[0].smoothed == HEATLOG_NONE && out[0].integral == HEATLOG_NONE &&
              out[0].deficit == HEATLOG_NONE && out[0].heattarget == HEATLOG_NONE && out[0].scale == HEATLOG_NONE &&
              out[0].kp == HEATLOG_NONE && out[0].ti == HEATLOG_NONE && out[0].liquid == HEATLOG_NONE &&
              out[0].comp == HEATLOG_NONE && out[0].fan == HEATLOG_NONE && out[0].intake == HEATLOG_NONE &&
              out[0].heatout == HEATLOG_NONE);
    CHECK("unknown fan setting and quiet outdoor", out[0].fanset == HEATLOG_NONE8 && out[0].quiet == HEATLOG_NONE8);
    CHECK("off state", out[0].state == HEATCTL_OFF);
}

static void test_defrost(void)
{
    heatlog_sample_t buf[16];
    const heatlog_sample_t *out = back.s; // As a reply has them
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 4);
    heatlog_in_t in = in_demand();
    for (uint32_t now = 1; now <= I + 1; now++) {
        in.sub = (now >= 5 && now < 10) ? HEATCTL_SUB_DEFROST : now >= 10 ? HEATCTL_SUB_HOLD : HEATCTL_SUB_NONE;
        heatlog_add(&l, &in, now);
    }
    in.sub = HEATCTL_SUB_HOLD;
    for (uint32_t now = I + 2; now <= 2 * I + 1; now++)
        heatlog_add(&l, &in, now);
    CHECK("defrost two samples", read_back(&l, 0) == 2);
    CHECK("a defrost in the sample wins", out[0].sub == HEATCTL_SUB_DEFROST);
    CHECK("defrost does not carry over", out[1].sub == HEATCTL_SUB_HOLD);
}

static void test_tuning(void)
{
    heatlog_sample_t buf[16];
    const heatlog_sample_t *out = back.s; // As a reply has them
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 4);
    heatlog_in_t in = in_demand();
    uint32_t now = 1;
    for (int i = 0; i < HEATLOG_INTERVAL; i++, now++) {
        in.smoothed = i < I / 3 ? 21 : 21.3;
        in.integral = i < I - 5 ? 300 : 360.4;
        in.deficit = i < I - 5 ? 100 : -42.4;
        in.scale = i < I - 5 ? 3 : 2.876;
        in.kp = i < I - 5 ? 300 : 400;
        heatlog_add(&l, &in, now);
    }
    // Into COLD within the sample: integral the average room (°C), heat target the setpoint the PI loop asks for (°C),
    // kp in °C per °C, and in the heat deficit the PI loop's integral (°C), finer than the rest as it moves slowly
    in.integral = 24.25;
    in.deficit = 22.7184;
    in.scale = -1.2346;
    in.kp = 2;
    in.ti = 120;
    for (int i = 0; i < HEATLOG_INTERVAL; i++, now++) {
        in.state = i < 3 ? HEATCTL_DEMAND : HEATCTL_COLD;
        in.heattarget = i < 3 ? 3000 : i < I - 5 ? 24 : 23.756;
        heatlog_add(&l, &in, now);
    }
    heatlog_add(&l, &in, now);
    CHECK("tuning two samples", read_back(&l, 0) == 2);
    CHECK("smoothed room is the mean", out[0].smoothed == 2120);
    CHECK("integral is the last, in W", out[0].integral == 360);
    CHECK("heat deficit is the last, in Wh", out[0].deficit == -42);
    CHECK("heat per watt of the table is the last, in 0.01", out[0].scale == 288);
    CHECK("kp is the last", out[0].kp == 400);
    CHECK("ti in minutes", out[0].ti == 90);
    CHECK("cold integral in 0.01 °C", out[1].state == HEATCTL_COLD && out[1].integral == 2425);
    CHECK("cold kp in 0.01", out[1].kp == 200);
    CHECK("cold ti in minutes", out[1].ti == 120);
    CHECK("cold heat target is the setpoint asked for, the last, in 0.01 °C", out[1].heattarget == 2376);
    CHECK("cold heat deficit is the PI loop's integral, in 0.001 °C", out[1].deficit == 22718);
    CHECK("cold heat per watt is what cold.ff has moved the integral by, in 0.001 °C", out[1].scale == -1235);
}

// Sample number s of these has demand 40 + s % 50, a room that goes up and down, and ends at time 16 + 15 s
static void feed(heatlog_t *l, uint32_t *now, int s)
{
    heatlog_in_t in = in_demand();
    in.demand = 40 + s % 50;
    in.room = 20 + s % 7 * 0.25;
    for (int i = 0; i < I; i++)
        heatlog_add(l, &in, (*now)++); // The first of these ends sample s - 1
}

static int fed(const heatlog_sample_t *o, uint32_t s)
{ // Is o sample number s of feed
    return o->demand == (int)(40 + s % 50) && o->room == (int)(2000 + s % 7 * 25) && o->t == 16 + 15 * s &&
           o->outdoor == -500 && o->state == HEATCTL_DEMAND && o->fanset == 3;
}

// A full block of samples is packed, and the oldest blocks make way for it
static void test_wrap(void)
{
    static heatlog_sample_t buf[32];
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 2);
    uint32_t now = 1;
    for (int s = 0; s <= 40; s++)
        feed(&l, &now, s); // Samples 0 to 39 are kept
    uint32_t begin = heatlog_begin(&l), held = heatlog_end(&l) - begin;
    CHECK("wrap: all kept are counted", heatlog_end(&l) == 40);
    CHECK("wrap: the oldest have gone, a block at a time", begin > 0 && begin % 2 == 0);
    CHECK("wrap: some blocks are held, and the newest samples", l.blocks >= 2 && held == l.blocks * 2 + l.count);
    CHECK("wrap: a reply has what is held, from the oldest", read_back(&l, 0) == held && back.seq[0] == begin);
    int ok = 1;
    for (uint32_t i = 0; i < held; i++)
        ok &= fed(&back.s[i], begin + i);
    CHECK("wrap: oldest first, each as it was kept", ok);
}

static uint32_t rnd(uint32_t *x)
{
    *x = *x * 1103515245 + 12345;
    return *x >> 8;
}

static float big(uint32_t *x, float scale)
{ // A value anywhere on the scale of a field
    return ((int)(rnd(x) % 65000) - 32500) / scale;
}

// All that is held comes back as it was kept, however large each block packs and however many of the oldest blocks
// make way for it, and the oldest held moves on only as a block is packed, never back. Over logs of many sizes and
// block lengths, filled by blocks that pack to very different sizes, with a fixed seed.
static void test_many(void)
{
    static uint64_t buf[4096]; // Aligned as malloc gives it
    static heatlog_sample_t ref[3000];
    uint32_t x = 20261222, runs = 0, packs = 0, first = 0, many = 0, wraps = 0, slotted = 0;
    int held = 1, backward = 0, early = 0;
    for (int run = 0; run < 48; run++) {
        // The first a board without PSRAM, as Faikout.c has it, then ones made up
        uint32_t block = run ? 1 + rnd(&x) % 40 : 900 / HEATLOG_INTERVAL;
        uint32_t size = run ? block * sizeof(heatlog_sample_t) + rnd(&x) % 9000
                            : 5400 / HEATLOG_INTERVAL * sizeof(heatlog_sample_t);
        heatlog_t l;
        heatlog_init(&l, buf, size, block);
        if (!l.block)
            continue; // Too small for a block packed as large as it can be
        if (run % 5 == 4)
            l.slots = 2 + rnd(&x) % 4; // As if the buffer had slots for a few blocks only
        runs++;
        uint32_t now = 1, mode = 0, samples = run ? 3000 : 2000;
        CHECK("many: empty log from 0", heatlog_begin(&l) == 0 && heatlog_end(&l) == 0);
        for (uint32_t s = 0; s < samples; s++) {
            heatlog_in_t in = in_demand();
            if (s % block == 0)
                mode = rnd(&x) % 4; // How the samples of about a block change
            if (mode == 1) {        // Slowly
                in.room = 20 + s % 40 * 0.01f;
                in.outdoor = -5 + s % 100 * 0.01f;
                in.demand = 40 + s / 10 % 30;
            } else if (mode >= 2) { // All over the scale, and the time with gaps
                float *f[] = {&in.room,    &in.outdoor,    &in.heatw,    &in.power,  &in.smoothed,
                              &in.liquid,  &in.comp,       &in.fan,      &in.intake, &in.heatout,
                              &in.target,  &in.effective,  &in.setpoint, &in.demand, &in.integral,
                              &in.deficit, &in.heattarget, &in.scale,    &in.kp,     &in.ti};
                for (unsigned i = 0; i < sizeof(f) / sizeof(*f); i++)
                    *f[i] = big(&x, i < 2 ? 100 : 1);
                in.state = rnd(&x) % 5;
                in.sub = rnd(&x);
                in.fanset = rnd(&x);
                in.quiet = rnd(&x);
                if (mode == 3 && !(rnd(&x) % 4))
                    now += rnd(&x) % 100000;
            }
            uint32_t packed = l.total - l.count, blocks = l.blocks, head = l.head, begin = heatlog_begin(&l);
            for (int i = 0; i < I; i++)
                heatlog_add(&l, &in, now++);
            uint32_t end = heatlog_end(&l), now_begin = heatlog_begin(&l);
            if (end)
                ref[end - 1] = l.sample[l.count - 1]; // The newest is held as it is: never unpacked here
            backward |= now_begin < begin;
            if (l.total - l.count == packed) {
                early |= now_begin != begin; // Not packed: the same
                continue;
            }
            packs++;
            if (!begin && heatlog_begin(&l))
                first++; // The log is full for the first time
            if (blocks + 1 >= l.blocks + 3)
                many++; // Two or more blocks made way for one
            if (l.head < head)
                wraps++;
            if (blocks == l.slots)
                slotted++;
            uint32_t n = end - now_begin;
            held &= read_back(&l, now_begin) == n && !memcmp(back.s, ref + now_begin, n * sizeof(*ref));
        }
    }
    CHECK("many: logs of many sizes", runs >= 30);
    CHECK("many: all held comes back as it was kept", held);
    CHECK("many: the oldest held never back", !backward);
    CHECK("many: and it moves only as a block is packed", !early);
    CHECK("many: blocks packed, the first eviction after start, two or more blocks making way for one, wraps to "
          "the start, and slots run out",
          packs > 5000 && first >= 30 && many > 200 && wraps > 1000 && slotted > 200);
}

// The packed samples come back as they were kept, whatever is in them
static void test_pack(void)
{
    static heatlog_sample_t buf[2048], ref[100];
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 8);
    uint32_t now = 1, x = 12345;
    for (int s = 0; s <= 100; s++) {
        heatlog_in_t in = in_demand();
        x = x * 1103515245 + 12345;
        uint32_t r = x >> 8;
        in.room = 21 + (int)(r % 200) * 0.01f - 1;
        in.outdoor = r % 5 ? -5 - s * 0.01f : NAN;        // Now and then not known
        in.power = r % 11 ? 500 + (int)(r % 300) : 40000; // or off the scale
        in.heatw = r % 13 ? 2000 : -40000;
        in.deficit = (int)(r % 60001) - 30000; // All over the scale
        in.state = s / 30 % 2 ? HEATCTL_COLD : HEATCTL_DEMAND;
        in.sub = r % 9 ? HEATCTL_SUB_NONE : HEATCTL_SUB_HOLD;
        in.fanset = s < 50 ? 3 : HEATLOG_NONE8;
        in.quiet = s / 10 % 2;
        if (s == 60)
            now += 1000; // A gap
        for (int i = 0; i < I; i++)
            heatlog_add(&l, &in, now++);
        if (s)
            ref[s - 1] = l.sample[l.count - 1]; // The newest is held as it is: never unpacked here
    }
    CHECK("pack: all held", heatlog_begin(&l) == 0 && heatlog_end(&l) == 100 && l.blocks == 12 && l.count == 4);
    CHECK("pack: what went in is not all alike",
          ref[3].room != ref[4].room && ref[58].t + I != ref[59].t && ref[10].state != ref[40].state);
    CHECK("pack: all as it was kept", read_back(&l, 0) == 100 && !memcmp(back.s, ref, sizeof(ref)));
}

// What changes little packs small, and the log holds as many blocks as it has bytes and slots for
static void test_room(void)
{
    static heatlog_sample_t buf[1024];
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 240);
    uint32_t now = 1;
    for (int s = 0; s <= 481; s++)
        feed(&l, &now, s);
    CHECK("room: two hours packed", l.blocks == 2 && l.count == 1);
    CHECK("room: an hour with two values on the move is under 4 bytes a sample", l.index[l.first].len < 960);
    CHECK("room: read after it",
          read_back(&l, 479) == 241 && back.seq[0] == 240 && fed(&back.s[239], 479) && fed(&back.s[240], 480));
    heatlog_init(&l, buf, sizeof(buf), 60);
    l.slots = 3; // As if the buffer had slots for three blocks only
    now = 1;
    for (int s = 0; s <= 600; s++)
        feed(&l, &now, s);
    CHECK("room: no more blocks than slots", l.blocks == 3 && heatlog_begin(&l) == 600 - 3 * 60 - l.count);
    CHECK("room: the oldest held",
          read_back(&l, 0) && back.seq[0] == heatlog_begin(&l) && fed(back.s, heatlog_begin(&l)));
    // Too small a buffer for a block as it is and one packed: no log
    heatlog_init(&l, buf, 4 * sizeof(heatlog_sample_t), 4);
    now = 1;
    for (int s = 0; s <= 3; s++)
        feed(&l, &now, s);
    CHECK("room: too small a buffer logs nothing", heatlog_end(&l) == 0 && !read_back(&l, 0) && !back.bad);
}

// A value that stays as it is for more than 128 samples: the run is a varint, so a packed field is a protobuf packed
// repeated uint32 as it is
static void test_run(void)
{
    static heatlog_sample_t buf[1024];
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 240);
    uint32_t now = 1;
    for (int s = 0; s <= 241; s++)
        feed(&l, &now, s);
    CHECK("run: a block packed", l.blocks == 1 && l.count == 1);
    const uint8_t *p = l.pack + l.index[l.first].off, *data = p;
    for (int f = 0; f < HEATLOG_FIELDS; f++)
        while (*data++ & 128)
            ; // The lengths of the fields
    // t: 16, a change of 1 from the interval, then 239 that go on by the interval: a 0 and 238 more
    static const uint8_t t[] = {2, 0, 128 | (238 & 127), 238 >> 7};
    CHECK("run: the length of t", p[0] == sizeof(t));
    CHECK("run: longer than 127 as a varint", !memcmp(data, t, sizeof(t)));
}

static void test_gap_and_clamp(void)
{
    heatlog_sample_t buf[16];
    const heatlog_sample_t *out = back.s; // As a reply has them
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 4);
    heatlog_in_t in = in_demand();
    in.power = 40000;
    in.heatw = -40000;
    heatlog_add(&l, &in, 100);
    heatlog_add(&l, &in, 400); // A gap ends the sample
    CHECK("gap one sample", read_back(&l, 0) == 1 && out[0].t == 400);
    CHECK("clamp high", out[0].power == INT16_MAX);
    CHECK("clamp low is not unknown", out[0].heatw == INT16_MIN + 1);
}

// Replies by sample number, as the web page asks for the samples since those it has while the log carries on
static void test_read(void)
{
    static heatlog_sample_t buf[32];
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 2);
    CHECK("read: empty", heatlog_begin(&l) == 0 && heatlog_end(&l) == 0 && !read_back(&l, 0) && !back.bad);
    uint32_t now = 1;
    for (int s = 0; s <= 2; s++)
        feed(&l, &now, s);
    CHECK("read: two held", heatlog_begin(&l) == 0 && heatlog_end(&l) == 2);
    CHECK("read: from the start", read_back(&l, 0) == 2 && fed(&back.s[0], 0) && fed(&back.s[1], 1));
    CHECK("read: from a number, its block", read_back(&l, 1) == 2 && back.seq[0] == 0 && fed(&back.s[1], 1));
    CHECK("read: not yet kept", !read_back(&l, 2) && !back.bad);
    for (int s = 3; s <= 5; s++)
        feed(&l, &now, s);
    CHECK("read: over a packed block and the rest",
          read_back(&l, 1) == 5 && fed(&back.s[0], 0) && fed(&back.s[1], 1) && fed(&back.s[4], 4));
}

static void test_heatout(void)
{
    // 518 m3/h warmed from 23.5 to 33.5 °C: 518 / 3600 m3/s x 1.2 kg/m3 x 1005 J/(kg K) x 10 K
    CHECK("heat output from air flow and rise", fabsf(heatlog_heatout(518, 33.5, 23.5) - 1735) < 2);
    CHECK("no air flow, no heat", heatlog_heatout(0, 33.5, 23.5) == 0);
    CHECK("a cold coil takes heat", heatlog_heatout(300, 10, 22) < 0);
    CHECK("unknown flow", isnan(heatlog_heatout(NAN, 33.5, 23.5)));
    CHECK("unknown out", isnan(heatlog_heatout(518, NAN, 23.5)));
    CHECK("unknown intake", isnan(heatlog_heatout(518, 33.5, NAN)));
}

static void fill(heatlog_t *l, uint32_t *now, uint32_t *x, uint32_t s, heatlog_sample_t *ref)
{ // Sample s: values that stay as they are for a while, then change all over the scale, now and then not known
    heatlog_in_t in = in_demand();
    if (s / 150 % 3 == 2) {
        float *f[] = {&in.room,     &in.outdoor, &in.heatw,      &in.power,  &in.smoothed,  &in.liquid,   &in.comp,
                      &in.fan,      &in.intake,  &in.heatout,    &in.target, &in.effective, &in.setpoint, &in.demand,
                      &in.integral, &in.deficit, &in.heattarget, &in.scale,  &in.kp,        &in.ti};
        for (unsigned i = 0; i < sizeof(f) / sizeof(*f); i++)
            *f[i] = rnd(x) % 7 ? big(x, i < 2 ? 100 : 1) : NAN;
        in.state = rnd(x) % 5;
        in.sub = rnd(x) % 4;
        in.fanset = rnd(x) % 3 ? rnd(x) % 7 : HEATLOG_NONE8;
        in.quiet = rnd(x) % 3 ? rnd(x) % 2 : HEATLOG_NONE8;
        if (!(rnd(x) % 50))
            *now += rnd(x) % 100000; // A gap
    }
    for (int i = 0; i < I; i++)
        heatlog_add(l, &in, (*now)++);
    if (s)
        ref[s - 1] = l->sample[l->count - 1]; // The newest is held as it is: never unpacked here
}

typedef struct { // Samples kept by fill, as the control loop keeps them
    heatlog_t *l;
    uint32_t now, x, s, most; // s the next fill, which keeps sample s - 1; most kept at each step of a reply
    heatlog_sample_t *ref;    // Each sample kept, by its number
    uint32_t cap;             // Room in ref
} feed_t;

static void keep_one(feed_t *f)
{
    if (f->s <= f->cap)
        fill(f->l, &f->now, &f->x, f->s++, f->ref);
}

static void more(void *arg)
{ // Up to most samples kept
    feed_t *f = arg;
    for (uint32_t n = rnd(&f->x) % (f->most + 1); n--;)
        keep_one(f);
}

// The log as protobuf, read back as a client reads it, is the samples as they were kept
static void test_pb(void)
{
    static uint64_t buf[8192];
    static heatlog_sample_t ref[1000];
    static reply_t r;
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 8);
    uint32_t now = 1, x = 20261223;
    for (uint32_t s = 0; s <= 100; s++)
        fill(&l, &now, &x, s, ref);
    CHECK("pb: all held", heatlog_begin(&l) == 0 && heatlog_end(&l) == 100 && l.blocks == 12 && l.count == 4);
    int big;
    decode(pb, whole(&l, 0, now, &big), &r);
    CHECK("pb: a reply as heatlog.proto has it", !r.bad);
    CHECK("pb: no block larger than the most", !big);
    CHECK("pb: the head", r.version == 1 && r.interval == HEATLOG_INTERVAL && !strcmp(r.table, "100:1000") &&
                              r.boot == 0xC0FFEE42 && r.begin == 0 && r.now == now);
    CHECK("pb: the names of the states", r.states == HEATCTL_NOSENSOR + 1 && !strcmp(r.state[HEATCTL_OFF], "off") &&
                                             !strcmp(r.state[HEATCTL_COLD], "cold"));
    CHECK("pb: the names of the sub-states", r.subs == HEATCTL_SUB_REST + 1 && !strcmp(r.sub[HEATCTL_SUB_NONE], "") &&
                                                 !strcmp(r.sub[HEATCTL_SUB_DEFROST], "defrost"));
    CHECK("pb: the blocks packed, and the samples not packed yet as a block",
          r.blocks == 13 && r.seq[0] == 0 && r.seq[12] == 96 && r.n[0] == 8 && r.n[12] == 4);
    CHECK("pb: all of it as it was kept", r.samples == 100 && !memcmp(r.s, ref, 100 * sizeof(*ref)));
    // A reply from inside the log starts at the block that holds its first sample
    decode(pb, whole(&l, 21, now, &big), &r);
    CHECK("pb: from inside a block, all of that block and on", !r.bad && r.blocks == 11 && r.seq[0] == 16 &&
                                                                   r.n[0] == 8 && r.samples == 84 &&
                                                                   !memcmp(r.s, ref + 16, 84 * sizeof(*ref)));
    decode(pb, whole(&l, 98, now, &big), &r);
    CHECK("pb: from inside the samples not packed yet, all of them",
          !r.bad && r.blocks == 1 && r.seq[0] == 96 && r.n[0] == 4 && !memcmp(r.s, ref + 96, 4 * sizeof(*ref)));
    decode(pb, whole(&l, 100, now, &big), &r);
    CHECK("pb: none not yet kept", !r.bad && r.blocks == 0 && r.version == 1);
    static heatlog_sample_t newest[8];
    heatlog_reply_t p = {.sample = newest};
    memset(pb, 0x55, 64);
    CHECK("pb: nothing written if the head does not fit, and nothing to send",
          heatlog_reply_start(&p, &l, 0, pb, 10, "100:1000", 1, 2) > 10 && pb[0] == 0x55 && pb[9] == 0x55 &&
              p.seq == p.end && !p.count && !heatlog_reply_next(&p, &l, pb, sizeof(pb)) &&
              !heatlog_reply_last(&p, pb, sizeof(pb)));
    uint32_t len = heatlog_reply_start(&p, &l, 0, pb, sizeof(pb), "100:1000", 1, 2);
    memset(pb + len, 0x55, 64);
    CHECK("pb: nor a block, and it is still to send",
          heatlog_reply_next(&p, &l, pb + len, 10) > 10 && pb[len] == 0x55 && pb[len + 9] == 0x55 && p.seq == 0 &&
              heatlog_reply_last(&p, pb + len, 10) > 10 && pb[len] == 0x55 && p.count == 4);
    // The first sample asked for
    CHECK("pb: all", heatlog_first(&l, ~0u, 0) == 0);
    CHECK("pb: the last span seconds", heatlog_first(&l, 10 * HEATLOG_INTERVAL, 0) == 90);
    CHECK("pb: a span longer than the log", heatlog_first(&l, 1000 * HEATLOG_INTERVAL, 0) == 0);
    CHECK("pb: since", heatlog_first(&l, ~0u, 42) == 42 && heatlog_first(&l, 10 * HEATLOG_INTERVAL, 95) == 95 &&
                           heatlog_first(&l, 10 * HEATLOG_INTERVAL, 42) == 90);
    CHECK("pb: since after the end", heatlog_first(&l, ~0u, 200) == 100);
    decode(pb, whole(&l, heatlog_first(&l, 10 * HEATLOG_INTERVAL, 0), now, &big), &r);
    CHECK("pb: a reply of the last span seconds",
          !r.bad && r.blocks == 2 && r.seq[0] == 88 && r.samples == 12 && !memcmp(r.s, ref + 88, 12 * sizeof(*ref)));
    heatlog_init(&l, NULL, 0, 8);
    decode(pb, whole(&l, 0, now, &big), &r);
    CHECK("pb: no log, the head alone", !r.bad && r.blocks == 0 && r.version == 1 && r.states);
}

// A log that has made way for its oldest blocks, with values that stay as they are for more than 128 samples. With
// HEATLOG_PB_OUT set to a directory, the reply is written there as reply.pb, and as reply.json the JSON that
// /graph.json gave and pull.py saves for the same samples, for the tests of the page's and the Python decoder
static void test_pb_wrap(void)
{
    static uint64_t buf[4096];
    static heatlog_sample_t ref[3000];
    static reply_t r;
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 240);
    uint32_t now = 1, x = 1223, samples = 0;
    while (samples < sizeof(ref) / sizeof(*ref) && heatlog_begin(&l) < 2 * l.block)
        fill(&l, &now, &x, samples++, ref);
    uint32_t begin = heatlog_begin(&l), end = heatlog_end(&l);
    CHECK("pb wrap: the oldest blocks have gone", begin >= 2 * l.block && l.count);
    int big;
    decode(pb, whole(&l, 0, now, &big), &r);
    CHECK("pb wrap: a reply as heatlog.proto has it", !r.bad && !big);
    CHECK("pb wrap: from the oldest held", r.begin == begin && r.seq[0] == begin);
    CHECK("pb wrap: all held as it was kept",
          r.samples == end - begin && !memcmp(r.s, ref + begin, r.samples * sizeof(*ref)));
    decode(pb, whole(&l, begin - 3, now, &big), &r);
    CHECK("pb wrap: from a block that has gone, the oldest held",
          !r.bad && r.seq[0] == begin && r.samples == end - begin &&
              !memcmp(r.s, ref + begin, r.samples * sizeof(*ref)));
    // A value that stays as it is for more than 128 samples of a block
    uint32_t runs = 0;
    for (uint32_t i = begin + 1, same = 0; i < end; i++) {
        same = i % l.block && ref[i].outdoor == ref[i - 1].outdoor ? same + 1 : 0;
        runs += same == 128;
    }
    CHECK("pb wrap: runs of more than 128", runs);
    const char *dir = getenv("HEATLOG_PB_OUT");
    if (!dir)
        return;
    // As web_graph_pb sends it, with samples kept while it is sent, which are not in it
    static steps_t st;
    feed_t fd = {.l = &l, .now = now, .x = x, .s = samples, .most = 1, .ref = ref, .cap = sizeof(ref) / sizeof(*ref)};
    st.between = more;
    st.arg = &fd;
    uint32_t count = l.count, len = reply(&l, 0, now, &st);
    CHECK("pb wrap: samples kept while it was sent, none packed",
          heatlog_end(&l) > end && heatlog_end(&l) - end < l.block - count && heatlog_begin(&l) == begin);
    char path[512];
    snprintf(path, sizeof(path), "%s/reply.pb", dir);
    FILE *f = fopen(path, "wb");
    CHECK("pb wrap: reply.pb written", f && fwrite(pb, 1, len, f) == len && !fclose(f));
    snprintf(path, sizeof(path), "%s/reply.json", dir);
    f = fopen(path, "w");
    CHECK("pb wrap: reply.json opened", f);
    if (!f)
        return;
    fprintf(f, "{\"interval\":%d,\"table\":\"100:1000\",\"boot\":%u,\"begin\":%u,\"seq\":%u,\"ago\":[", I, 0xC0FFEE42,
            begin, begin);
    for (uint32_t i = begin; i < end; i++)
        fprintf(f, "%s%u", i > begin ? "," : "", now - ref[i].t);
    for (int c = 1; c < HEATLOG_FIELDS; c++) {
        fprintf(f, "],\"%s\":[", column[c].name);
        for (uint32_t i = begin; i < end; i++) {
            const void *v = (const char *)&ref[i] + column[c].off;
            int n = column[c].size == 2 ? *(const int16_t *)v : *(const uint8_t *)v;
            if (column[c].size == 2 ? n == HEATLOG_NONE : c >= 23 && n == HEATLOG_NONE8) // fanset and quiet
                fprintf(f, "%snull", i > begin ? "," : "");
            else
                fprintf(f, "%s%d", i > begin ? "," : "", n);
        }
    }
    fprintf(f, "],\"states\":[");
    for (int i = 0; i <= HEATCTL_NOSENSOR; i++)
        fprintf(f, "%s\"%s\"", i ? "," : "", heatctl_state_name(i));
    fprintf(f, "],\"subs\":[");
    for (int i = 0; i <= HEATCTL_SUB_REST; i++)
        fprintf(f, "%s\"%s\"", i ? "," : "", heatctl_sub_name(i));
    fprintf(f, "]}\n");
    CHECK("pb wrap: reply.json written", !fclose(f));
}

// A reply is the log as it was when it started, however many samples are kept while it is sent and however many blocks
// are packed and make way meanwhile: no sample later than its now, all from the block of its first sample to the end
// then, each once and as it was kept, but for blocks that had gone by the time the reply came to them. Over logs of
// many sizes and block lengths, with a fixed seed.
static void test_reply(void)
{
    static uint64_t buf[4096]; // Aligned as malloc gives it
    static heatlog_sample_t ref[1 << 17];
    static reply_t r;
    static steps_t st;
    uint32_t x = 20261223, replies = 0, packs = 0, evictions = 0, gaps = 0, refreshes = 0;
    int bad = 0, head = 1, later = 0, after = 0, twice = 0, held = 0, whole = 1, exact = 1, big = 0;
    for (int run = 0; run < 48; run++) {
        // The first a board without PSRAM, as Faikout.c has it, then ones made up
        uint32_t block = run ? 1 + rnd(&x) % 40 : 900 / HEATLOG_INTERVAL;
        uint32_t size = run ? block * sizeof(heatlog_sample_t) + rnd(&x) % 9000
                            : 5400 / HEATLOG_INTERVAL * sizeof(heatlog_sample_t);
        heatlog_t l;
        heatlog_init(&l, buf, size, block);
        if (!l.block)
            continue; // Too small for a block packed as large as it can be
        if (run % 5 == 4)
            l.slots = 2 + rnd(&x) % 4; // As if the buffer had slots for a few blocks only
        feed_t f = {.l = &l, .now = 1, .x = rnd(&x), .ref = ref, .cap = sizeof(ref) / sizeof(*ref)};
        keep_one(&f); // Keeps nothing yet
        for (int k = 0; k < 12; k++) {
            for (uint32_t n = rnd(&x) % 400; n--;)
                keep_one(&f);
            uint32_t begin = heatlog_begin(&l), end = heatlog_end(&l), packed = end - l.count, now = f.now - 1;
            uint32_t span = rnd(&x) % 3 ? ~0u : rnd(&x) % ((end - begin + 2) * I), ask = rnd(&x) % 4;
            uint32_t since = ask == 1 ? rnd(&x) % (end + 3) : ask == 2 ? end - rnd(&x) % (l.count + 1) : 0; // A refresh
            uint32_t first = heatlog_first(&l, span, since);
            f.most = k % 3 == 0 ? 0 : k % 3 == 1 ? 2 : 2 * l.block; // None, a few, or enough to pack and make way
            st.between = more;
            st.arg = &f;
            decode(pb, reply(&l, first, now, &st), &r);
            replies++;
            packs += end - l.count != packed;
            evictions += heatlog_begin(&l) != begin;
            refreshes += first >= packed && first < end;
            big |= st.big;
            if (r.bad) {
                bad = 1;
                continue;
            }
            head &= r.now == now && r.begin == begin;
            uint32_t at = first < end ? begin + (first - begin) / l.block * l.block : end, i = 0; // The next due
            for (uint32_t b = 0; b < r.blocks; i += r.n[b], at = r.seq[b] + r.n[b], b++) {
                for (uint32_t j = 0; j < r.n[b]; j++)
                    later |= r.s[i + j].t > r.now;
                if (r.seq[b] < at)
                    twice = 1;
                else if (r.seq[b] > at) { // Skipped to the oldest held: those before had gone when it was asked for
                    held |= b >= st.steps || st.seen[b] < r.seq[b];
                    gaps++;
                }
                if (r.seq[b] + r.n[b] > end) {
                    after = 1; // Kept after the reply started
                    continue;
                }
                exact &= !memcmp(&r.s[i], &ref[r.seq[b]], r.n[b] * sizeof(*ref));
            }
            whole &= at == end && (first < end || !r.blocks);
        }
    }
    CHECK("reply: as heatlog.proto has it", !bad);
    CHECK("reply: the head as it was at the start", head);
    CHECK("reply: no sample later than its now", !later);
    CHECK("reply: no sample kept after it started", !after);
    CHECK("reply: no sample twice, oldest first", !twice);
    CHECK("reply: nothing left out that was held when the reply came to it", !held);
    CHECK("reply: to the end as it was at the start", whole);
    CHECK("reply: each sample as it was kept", exact);
    CHECK("reply: no block larger than the most", !big);
    CHECK("reply: blocks packed and made way for while replies were sent, blocks gone before the reply came to them, "
          "and refreshes",
          replies > 400 && packs > 50 && evictions > 20 && gaps > 5 && refreshes > 30);
    printf("reply: %u replies, %u with blocks packed while sent, %u with blocks made way for, %u gaps, %u refreshes\n",
           replies, packs, evictions, gaps, refreshes);
}

// The columns are those of heatlog.proto, as its Block numbers them from field 3 on
static void test_proto(void)
{
    char path[512], text[16384];
    const char *slash = strrchr(__FILE__, '/'); // As make -C ESP test builds and runs it, or pbtest.py
    snprintf(path, sizeof(path), "%.*s/../heatlog.proto", slash ? (int)(slash - __FILE__) : 1, slash ? __FILE__ : ".");
    FILE *f = fopen(path, "r");
    size_t len = f ? fread(text, 1, sizeof(text) - 1, f) : 0;
    if (f)
        fclose(f);
    text[len] = 0;
    const char *p = strstr(text, "message Block");
    CHECK("proto: heatlog.proto read", p);
    int n = 0, ok = 1, num;
    char name[32];
    for (; p && (p = strstr(p, "repeated uint32 ")); p++, n++)
        ok &= sscanf(p, "repeated uint32 %31s = %d;", name, &num) == 2 && n < HEATLOG_FIELDS &&
              !strcmp(name, column[n].name) && num == n + 3;
    CHECK("proto: the columns as heatlog.proto numbers them", ok && n == HEATLOG_FIELDS);
}

int main(void)
{
    test_proto();
    test_reply();
    test_heatout();
    test_read();
    test_empty();
    test_one();
    test_unknown();
    test_defrost();
    test_tuning();
    test_wrap();
    test_many();
    test_pack();
    test_room();
    test_run();
    test_pb();
    test_pb_wrap();
    test_gap_and_clamp();
    printf("%d passed, %d failed\n", passed, failed);
    return failed ? 1 : 0;
}
