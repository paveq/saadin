// Host unit test for the heating log (heatlog.c)
// Build and run with: make -C ESP test

#include <math.h>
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

static void test_empty(void)
{
    heatlog_sample_t buf[16], out[4];
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 4);
    CHECK("empty has no samples", heatlog_get(&l, out, 4) == 0);
    heatlog_in_t in = in_demand();
    for (uint32_t now = 1; now <= I; now++)
        heatlog_add(&l, &in, now);
    CHECK("no sample before a full interval", heatlog_get(&l, out, 4) == 0);
    heatlog_init(&l, NULL, 0, 4);
    for (uint32_t now = 1; now <= 200; now++)
        heatlog_add(&l, &in, now);
    CHECK("no buffer logs nothing", heatlog_get(&l, out, 4) == 0);
}

static void test_one(void)
{
    heatlog_sample_t buf[16], out[4];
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
    CHECK("one sample", heatlog_get(&l, out, 4) == 1);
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
    heatlog_sample_t buf[16], out[4];
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 4);
    heatlog_in_t in = in_none();
    for (uint32_t now = 1; now <= I + 1; now++) {
        in.room = now <= 10 ? 20.5 : NAN; // Mean of the known readings only
        heatlog_add(&l, &in, now);
    }
    CHECK("unknown one sample", heatlog_get(&l, out, 4) == 1);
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
    heatlog_sample_t buf[16], out[4];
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
    CHECK("defrost two samples", heatlog_get(&l, out, 4) == 2);
    CHECK("a defrost in the sample wins", out[0].sub == HEATCTL_SUB_DEFROST);
    CHECK("defrost does not carry over", out[1].sub == HEATCTL_SUB_HOLD);
}

static void test_tuning(void)
{
    heatlog_sample_t buf[16], out[4];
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
    CHECK("tuning two samples", heatlog_get(&l, out, 4) == 2);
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
    static heatlog_sample_t buf[32], out[64];
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 2);
    uint32_t now = 1;
    for (int s = 0; s <= 40; s++)
        feed(&l, &now, s); // Samples 0 to 39 are kept
    uint32_t begin = heatlog_begin(&l), held = heatlog_end(&l) - begin;
    CHECK("wrap: all kept are counted", heatlog_end(&l) == 40);
    CHECK("wrap: the oldest have gone, a block at a time", begin > 0 && begin % 2 == 0);
    CHECK("wrap: some blocks are held, and the newest samples", l.blocks >= 2 && held == l.blocks * 2 + l.count);
    CHECK("wrap: get gives what is held", heatlog_get(&l, out, 64) == held);
    int ok = 1;
    for (uint32_t i = 0; i < held; i++)
        ok &= fed(&out[i], begin + i);
    CHECK("wrap: oldest first, each as it was kept", ok);
    CHECK("wrap: max gives the newest", heatlog_get(&l, out, 3) == 3 && fed(&out[0], 37) && fed(&out[2], 39));
    CHECK("wrap: gone", heatlog_read(&l, begin - 1, out, 64) == 0);
    CHECK("wrap: read from the oldest", heatlog_read(&l, begin, out, 64) == held && fed(&out[0], begin));
    // A part that starts before the oldest held: what is held of it, and how many before that are gone
    uint32_t gone = 99;
    CHECK("wrap: enough gone to read from before it", begin >= 5);
    CHECK("wrap: from before the oldest, the ones held",
          heatlog_read_fields(&l, begin - 3, out, 64, ~0u, &gone) == held && gone == 3 && fed(&out[0], begin) &&
              fed(&out[held - 1], begin + held - 1));
    gone = 99;
    CHECK("wrap: from before the oldest, up to max", heatlog_read_fields(&l, begin - 3, out, 5, ~0u, &gone) == 2 &&
                                                         gone == 3 && fed(&out[0], begin) && fed(&out[1], begin + 1));
    gone = 99;
    CHECK("wrap: all of it gone", heatlog_read_fields(&l, begin - 5, out, 4, ~0u, &gone) == 0 && gone == 4);
    gone = 99;
    CHECK("wrap: none gone", heatlog_read_fields(&l, begin, out, 64, ~0u, &gone) == held && gone == 0);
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

// From heatlog_stable on, what a reader takes stays held until the next block has been packed, however large that
// packs and however many of the oldest blocks make way for it; and it moves on only as a block is packed. Over logs of
// many sizes and block lengths, filled by blocks that pack to very different sizes, with a fixed seed.
static void test_stable(void)
{
    static uint64_t buf[4096]; // Aligned as malloc gives it
    static heatlog_sample_t ref[3000], out[3000];
    uint32_t x = 20261222, runs = 0, packs = 0, first = 0, many = 0, wraps = 0, slotted = 0;
    int held = 1, back = 0, early = 0, inside = 1;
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
        uint32_t now = 1, mode = 0, stable = heatlog_stable(&l), samples = run ? 3000 : 2000;
        CHECK("stable: empty log from 0", stable == 0);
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
            uint32_t end = heatlog_end(&l), now_stable = heatlog_stable(&l);
            if (end)
                heatlog_get(&l, &ref[end - 1], 1); // The newest is held as it is: never unpacked here
            inside &= now_stable >= heatlog_begin(&l) && now_stable <= end;
            back |= now_stable < stable;
            if (l.total - l.count == packed) {
                early |= now_stable != stable; // Not packed: the same, near a pack or not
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
            uint32_t n = end - stable;
            held &= heatlog_read(&l, stable, out, n) == n && !memcmp(out, ref + stable, n * sizeof(*out));
            stable = now_stable;
        }
    }
    CHECK("stable: logs of many sizes", runs >= 30);
    CHECK("stable: each held until the next block has been packed", held);
    CHECK("stable: never back", !back);
    CHECK("stable: moves only as a block is packed", !early);
    CHECK("stable: between the oldest held and the end", inside);
    CHECK("stable: blocks packed, the first eviction after start, two or more blocks making way for one, wraps to "
          "the start, and slots run out",
          packs > 5000 && first >= 30 && many > 200 && wraps > 1000 && slotted > 200);
}

// The packed samples come back as they were kept, whatever is in them
static void test_pack(void)
{
    static heatlog_sample_t buf[2048], ref[100], out[100];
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
            heatlog_get(&l, &ref[s - 1], 1); // The newest is held as it is: never unpacked here
    }
    CHECK("pack: all held", heatlog_begin(&l) == 0 && heatlog_end(&l) == 100 && l.blocks == 12 && l.count == 4);
    CHECK("pack: what went in is not all alike",
          ref[3].room != ref[4].room && ref[58].t + I != ref[59].t && ref[10].state != ref[40].state);
    memset(out, 0x55, sizeof(out));
    CHECK("pack: all read at once", heatlog_read(&l, 0, out, 100) == 100 && !memcmp(out, ref, sizeof(ref)));
    memset(out, 0x55, sizeof(out));
    CHECK("pack: from inside a block, over blocks",
          heatlog_read(&l, 5, out, 20) == 20 && !memcmp(out, ref + 5, 20 * sizeof(*ref)));
    CHECK("pack: over to the samples not packed yet",
          heatlog_read(&l, 90, out, 100) == 10 && !memcmp(out, ref + 90, 10 * sizeof(*ref)));
    CHECK("pack: one sample", heatlog_read(&l, 47, out, 1) == 1 && !memcmp(out, ref + 47, sizeof(*ref)));
    CHECK("pack: get", heatlog_get(&l, out, 30) == 30 && !memcmp(out, ref + 70, 30 * sizeof(*ref)));
    // A column at a time
    uint32_t t = heatlog_field(offsetof(heatlog_sample_t, t)), power = heatlog_field(offsetof(heatlog_sample_t, power)),
             quiet = heatlog_field(offsetof(heatlog_sample_t, quiet));
    CHECK("fields: each has a bit of its own", t && power && quiet && t != power && power != quiet && t != quiet);
    CHECK("fields: none between two", heatlog_field(1) == 0 && heatlog_field(sizeof(heatlog_sample_t)) == 0);
    memset(out, 0x55, sizeof(out));
    CHECK("fields: as many samples", heatlog_read_fields(&l, 3, out, 97, power | quiet, NULL) == 97);
    int ok = 1, left = 1;
    for (int i = 0; i < 97; i++) {
        ok &= out[i].power == ref[3 + i].power && out[i].quiet == ref[3 + i].quiet;
        left &= out[i].t == 0x55555555 && out[i].room == 0x5555 && out[i].state == 0x55;
    }
    CHECK("fields: the ones asked for", ok);
    CHECK("fields: the rest left as it was", left);
}

// What changes little packs small, and the log holds as many blocks as it has bytes and slots for
static void test_room(void)
{
    static heatlog_sample_t buf[1024], out[4];
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 240);
    uint32_t now = 1;
    for (int s = 0; s <= 481; s++)
        feed(&l, &now, s);
    CHECK("room: two hours packed", l.blocks == 2 && l.count == 1);
    CHECK("room: an hour with two values on the move is under 4 bytes a sample", l.index[l.first].len < 960);
    CHECK("room: read after it", heatlog_read(&l, 479, out, 4) == 2 && fed(&out[0], 479) && fed(&out[1], 480));
    heatlog_init(&l, buf, sizeof(buf), 60);
    l.slots = 3; // As if the buffer had slots for three blocks only
    now = 1;
    for (int s = 0; s <= 600; s++)
        feed(&l, &now, s);
    CHECK("room: no more blocks than slots", l.blocks == 3 && heatlog_begin(&l) == 600 - 3 * 60 - l.count);
    CHECK("room: the oldest held", heatlog_read(&l, heatlog_begin(&l), out, 1) == 1 && fed(&out[0], heatlog_begin(&l)));
    // Too small a buffer for a block as it is and one packed: no log
    heatlog_init(&l, buf, 4 * sizeof(heatlog_sample_t), 4);
    now = 1;
    for (int s = 0; s <= 3; s++)
        feed(&l, &now, s);
    CHECK("room: too small a buffer logs nothing", heatlog_end(&l) == 0 && heatlog_get(&l, out, 4) == 0);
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
    heatlog_sample_t buf[16], out[4];
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 4);
    heatlog_in_t in = in_demand();
    in.power = 40000;
    in.heatw = -40000;
    heatlog_add(&l, &in, 100);
    heatlog_add(&l, &in, 400); // A gap ends the sample
    CHECK("gap one sample", heatlog_get(&l, out, 4) == 1 && out[0].t == 400);
    CHECK("clamp high", out[0].power == INT16_MAX);
    CHECK("clamp low is not unknown", out[0].heatw == INT16_MIN + 1);
}

// Reading by sample number, as the web page does while the log carries on
static void test_read(void)
{
    static heatlog_sample_t buf[32], out[64];
    heatlog_t l;
    heatlog_init(&l, buf, sizeof(buf), 2);
    CHECK("read: empty", heatlog_begin(&l) == 0 && heatlog_end(&l) == 0 && heatlog_read(&l, 0, out, 5) == 0);
    uint32_t now = 1;
    for (int s = 0; s <= 2; s++)
        feed(&l, &now, s);
    CHECK("read: two held", heatlog_begin(&l) == 0 && heatlog_end(&l) == 2);
    CHECK("read: from the start", heatlog_read(&l, 0, out, 5) == 2 && fed(&out[0], 0) && fed(&out[1], 1));
    CHECK("read: from a number", heatlog_read(&l, 1, out, 5) == 1 && fed(&out[0], 1));
    CHECK("read: up to max", heatlog_read(&l, 0, out, 1) == 1 && fed(&out[0], 0));
    CHECK("read: not yet kept", heatlog_read(&l, 2, out, 5) == 0);
    for (int s = 3; s <= 5; s++)
        feed(&l, &now, s);
    CHECK("read: over a packed block and the rest",
          heatlog_read(&l, 1, out, 5) == 4 && fed(&out[0], 1) && fed(&out[1], 2) && fed(&out[3], 4));
    CHECK("read: the same samples as get", heatlog_get(&l, out, 64) == 5 && fed(&out[0], 0) && fed(&out[4], 4));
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

int main(void)
{
    test_heatout();
    test_read();
    test_empty();
    test_one();
    test_unknown();
    test_defrost();
    test_tuning();
    test_wrap();
    test_stable();
    test_pack();
    test_room();
    test_run();
    test_gap_and_clamp();
    printf("%d passed, %d failed\n", passed, failed);
    return failed ? 1 : 0;
}
