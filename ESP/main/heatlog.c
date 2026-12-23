// Saadin heating log (heatlog), see heatlog.h
#include <math.h>
#include <stddef.h>
#include <string.h>
#include "heatctl.h"
#include "heatlog.h"

static int16_t scaled(float v, float scale)
{ // v * scale, rounded and clamped, HEATLOG_NONE if not known
    if (isnan(v))
        return HEATLOG_NONE;
    float r = roundf(v * scale);
    if (r > INT16_MAX)
        return INT16_MAX;
    if (r <= HEATLOG_NONE)
        return HEATLOG_NONE + 1;
    return (int16_t)r;
}

// The fields of a sample, in the order they are packed. Packed, a field is the change of its value from the sample
// before (from 0 for the first), less step, as a zigzag varint; a change of nothing is a 0 and then a varint, how many
// more samples have none. So a packed field is a protobuf packed repeated uint32 as it is (see heatlog.proto). A block
// is the length of each packed field, as varints, and then the fields.
#define F(name, step) {offsetof(heatlog_sample_t, name), sizeof(((heatlog_sample_t *)0)->name), step}
static const struct {
    uint8_t off, size, step;
} field[HEATLOG_FIELDS] = {
    F(t, HEATLOG_INTERVAL), // The time goes on by the interval
    F(room, 0),
    F(outdoor, 0),
    F(heatw, 0),
    F(power, 0),
    F(smoothed, 0),
    F(liquid, 0),
    F(comp, 0),
    F(fan, 0),
    F(intake, 0),
    F(heatout, 0),
    F(target, 0),
    F(effective, 0),
    F(setpoint, 0),
    F(demand, 0),
    F(integral, 0),
    F(deficit, 0),
    F(heattarget, 0),
    F(scale, 0),
    F(kp, 0),
    F(ti, 0),
    F(state, 0),
    F(sub, 0),
    F(fanset, 0),
    F(quiet, 0),
};
#undef F

static uint32_t load(const heatlog_sample_t *s, int f)
{
    const void *p = (const char *)s + field[f].off;
    return field[f].size == 4   ? *(const uint32_t *)p
           : field[f].size == 2 ? (uint32_t)*(const int16_t *)p
                                : *(const uint8_t *)p;
}

static void store(heatlog_sample_t *s, int f, uint32_t v)
{
    void *p = (char *)s + field[f].off;
    if (field[f].size == 4)
        *(uint32_t *)p = v;
    else if (field[f].size == 2)
        *(int16_t *)p = (int16_t)v;
    else
        *(uint8_t *)p = (uint8_t)v;
}

static uint32_t put(uint8_t *o, uint32_t z)
{ // z as a varint at o, or only its length if o is NULL
    uint32_t n = 0;
    for (; z >= 128; z >>= 7, n++)
        if (o)
            o[n] = 128 | (z & 127);
    if (o)
        o[n] = z;
    return n + 1;
}

static uint32_t get(const uint8_t **p)
{
    uint32_t z = 0;
    for (int s = 0;; s += 7) {
        uint8_t c = *(*p)++;
        z |= (uint32_t)(c & 127) << s;
        if (c < 128)
            return z;
    }
}

static uint32_t pack_field(const heatlog_sample_t *s, uint32_t n, int f, uint8_t *o)
{ // Field f of n samples packed at o, or only how long that is if o is NULL
    uint32_t len = 0, prev = 0, i = 0;
    while (i < n) {
        uint32_t v = load(&s[i++], f), d = v - prev - field[f].step;
        prev = v;
        if (d) {
            len += put(o ? o + len : NULL, (d << 1) ^ (uint32_t)((int32_t)d >> 31));
            continue;
        }
        uint32_t run = 0; // More samples with no change
        while (i < n && load(&s[i], f) == prev + field[f].step) {
            prev += field[f].step;
            run++;
            i++;
        }
        if (o)
            o[len] = 0;
        len += 1 + put(o ? o + len + 1 : NULL, run);
    }
    return len;
}

static void unpack_field(const uint8_t *p, uint32_t n, int f, uint32_t from, uint32_t count, heatlog_sample_t *out)
{ // Field f of samples from to from + count - 1, of the n packed at p, to out
    uint32_t prev = 0, i = 0;
    while (i < n && i < from + count) {
        uint32_t z = get(&p), run = 1;
        if (z)
            prev += ((z >> 1) ^ -(z & 1)) + field[f].step;
        else
            run += get(&p);
        for (; run--; i++) {
            if (!z)
                prev += field[f].step;
            if (i >= from && i < from + count)
                store(&out[i - from], f, prev);
        }
    }
}

static uint32_t worst(uint32_t block)
{ // The most bytes a block can pack to: each sample a change as large as the field can make (2 bytes or more)
    // A run takes no more: 1 + r samples are a 0 and r as a varint, 2 bytes for one sample and fewer a sample for more
    uint32_t len = 0;
    for (int f = 0; f < HEATLOG_FIELDS; f++) {
        uint32_t flen = block * put(NULL, field[f].size == 4 ? ~0u : (2u << (8 * field[f].size)) - 1);
        len += put(NULL, flen) + flen;
    }
    return len;
}

static int clash(const heatlog_t *l, uint32_t k, uint32_t pos, uint32_t len)
{ // Is any block held, but for the oldest k, in the bytes from pos on
    for (uint32_t i = k; i < l->blocks; i++) {
        const heatlog_block_t *b = &l->index[(l->first + i) % l->slots];
        if (b->off < pos + len && pos < b->off + b->len)
            return 1;
    }
    return 0;
}

static uint32_t where(const heatlog_t *l, uint32_t len)
{ // Where a block of len bytes packed next goes: in one piece
    return l->head + len <= l->size ? l->head : 0;
}

static uint32_t evict(const heatlog_t *l, uint32_t len)
{ // How many of the oldest blocks make way for a block of len bytes packed next. A shorter block never takes more.
    uint32_t pos = where(l, len), k = 0;
    while (k < l->blocks && (l->blocks - k == l->slots || clash(l, k, pos, len)))
        k++;
    return k;
}

static void pack(heatlog_t *l)
{ // Pack the samples not packed yet as a block. The oldest blocks make way for it.
    uint32_t flen[HEATLOG_FIELDS], len = 0, n = l->count;
    for (int f = 0; f < HEATLOG_FIELDS; f++) {
        flen[f] = pack_field(l->sample, n, f, NULL);
        len += put(NULL, flen[f]) + flen[f];
    }
    l->count = 0;
    if (len > l->size) { // No room for it at all: with it gone nothing older can stay (heatlog_init leaves room)
        l->blocks = 0;
        return;
    }
    uint32_t pos = where(l, len), k = evict(l, len);
    l->first = (l->first + k) % l->slots;
    l->blocks -= k;
    heatlog_block_t *b = &l->index[(l->first + l->blocks++) % l->slots];
    b->off = pos;
    b->len = len;
    l->head = pos + len;
    uint8_t *o = l->pack + pos;
    for (int f = 0; f < HEATLOG_FIELDS; f++)
        o += put(o, flen[f]);
    for (int f = 0; f < HEATLOG_FIELDS; f++)
        o += pack_field(l->sample, n, f, o);
}

static void reset(heatlog_t *l, uint32_t now)
{ // Start building a sample
    l->start = now;
    memset(l->sum, 0, sizeof(l->sum));
    memset(l->num, 0, sizeof(l->num));
    l->defrost = 0;
}

static void keep(heatlog_t *l, uint32_t now)
{ // Keep the sample built so far
    float mean[HEATLOG_MEANS];
    for (int i = 0; i < HEATLOG_MEANS; i++)
        mean[i] = l->num[i] ? l->sum[i] / l->num[i] : NAN;
    float pi = l->last.state == HEATCTL_COLD ? 100 : 1; // In COLD the integral is the average room, kp °C per °C: finer
    heatlog_sample_t s = {
        .t = now,
        .room = scaled(mean[0], 100),
        .outdoor = scaled(mean[1], 100),
        .heatw = scaled(mean[2], 1),
        .power = scaled(mean[3], 1),
        .smoothed = scaled(mean[4], 100),
        .liquid = scaled(mean[5], 100),
        .comp = scaled(mean[6], 1),
        .fan = scaled(mean[7], 1),
        .intake = scaled(mean[8], 100),
        .heatout = scaled(mean[9], 1),
        .target = scaled(l->last.target, 100),
        .effective = scaled(l->last.effective, 100),
        .setpoint = scaled(l->last.setpoint, 100),
        .demand = scaled(l->last.demand, 1),
        .integral = scaled(l->last.integral, pi),
        // In COLD the PI loop's integral, which moves by hundredths in an hour: in 0.001 °C, up to 32.767
        .deficit = scaled(l->last.deficit, l->last.state == HEATCTL_COLD ? 1000 : 1),
        // In COLD a setpoint (°C), the last: a mean could take in watts from before COLD
        .heattarget = l->last.state == HEATCTL_COLD ? scaled(l->last.heattarget, pi) : scaled(mean[10], 1),
        // In COLD what cold.ff has moved the integral by, in 0.001 °C as the integral is
        .scale = scaled(l->last.scale, l->last.state == HEATCTL_COLD ? 1000 : 100),
        .kp = scaled(l->last.kp, pi),
        .ti = scaled(l->last.ti, 1),
        .state = l->last.state,
        .sub = l->defrost ? HEATCTL_SUB_DEFROST : l->last.sub,
        .fanset = l->last.fanset,
        .quiet = l->last.quiet,
    };
    if (l->count == l->block)
        pack(l); // The newest block stays as it is until the next sample
    l->sample[l->count++] = s;
    l->total++;
}

void heatlog_init(heatlog_t *l, void *buf, uint32_t size, uint32_t block)
{
    memset(l, 0, sizeof(*l));
    uint32_t raw = block * sizeof(heatlog_sample_t);
    if (!buf || !block || size <= raw)
        return;
    // A slot for each block the rest could hold at 2 bytes a sample, which is less than a block of samples that
    // all change takes, but not so many that a block packed as large as it can be has no room
    uint32_t slots = (size - raw) / (block * 2 + sizeof(heatlog_block_t)), most = worst(block);
    if (size - raw < most + sizeof(heatlog_block_t))
        return;
    if (slots > (size - raw - most) / sizeof(heatlog_block_t))
        slots = (size - raw - most) / sizeof(heatlog_block_t);
    if (!slots)
        return;
    l->sample = buf;
    l->index = (void *)((char *)buf + raw);
    l->slots = slots;
    l->pack = (uint8_t *)(l->index + slots);
    l->size = size - raw - slots * sizeof(heatlog_block_t);
    l->block = block;
}

void heatlog_add(heatlog_t *l, const heatlog_in_t *in, uint32_t now)
{
    if (!l->block)
        return;
    if (!l->start)
        reset(l, now);
    else if (now - l->start >= HEATLOG_INTERVAL) {
        keep(l, now);
        reset(l, now);
    }
    const float v[HEATLOG_MEANS] = {in->room, in->outdoor, in->heatw,  in->power,   in->smoothed,  in->liquid,
                                    in->comp, in->fan,     in->intake, in->heatout, in->heattarget};
    for (int i = 0; i < HEATLOG_MEANS; i++)
        if (!isnan(v[i])) {
            l->sum[i] += v[i];
            l->num[i]++;
        }
    if (in->sub == HEATCTL_SUB_DEFROST)
        l->defrost = 1;
    l->last = *in;
}

uint32_t heatlog_begin(const heatlog_t *l)
{
    return l->total - l->blocks * l->block - l->count;
}

uint32_t heatlog_end(const heatlog_t *l)
{
    return l->total;
}

uint32_t heatlog_read(const heatlog_t *l, uint32_t seq, heatlog_sample_t *out, uint32_t max)
{
    uint32_t begin = heatlog_begin(l), c = 0;
    if (seq < begin || seq >= l->total)
        return 0;
    while (c < max && seq + c < l->total) {
        uint32_t at = seq + c - begin, k = at / l->block, from = at % l->block; // Sample from of block k
        uint32_t n = k < l->blocks ? l->block : l->count;
        uint32_t take = n - from < max - c ? n - from : max - c;
        if (k < l->blocks) {
            const uint8_t *p = l->pack + l->index[(l->first + k) % l->slots].off, *data = p;
            uint32_t flen[HEATLOG_FIELDS];
            for (int f = 0; f < HEATLOG_FIELDS; f++)
                flen[f] = get(&data);
            for (int f = 0; f < HEATLOG_FIELDS; data += flen[f++])
                unpack_field(data, n, f, from, take, out + c);
        } else
            memcpy(out + c, l->sample + from, take * sizeof(*out));
        c += take;
    }
    return c;
}

float heatlog_heatout(float flow, float out, float intake)
{ // Air: 1.2 kg/m3 x 1005 J/(kg K), flow per hour
    return flow * (out - intake) * 1.2f * 1005 / 3600;
}

uint32_t heatlog_get(const heatlog_t *l, heatlog_sample_t *out, uint32_t max)
{
    uint32_t c = l->total - heatlog_begin(l); // The newest max, oldest first
    return heatlog_read(l, l->total - (c < max ? c : max), out, max);
}

// The log as protobuf (heatlog.proto). A field is a key, its number and wire type, then a varint, or the length of what
// follows and that. Each of these writes at o, or only gives the length if o is NULL.
#define AT(o, n) ((o) ? (o) + (n) : NULL)

static uint32_t pb_uint(uint8_t *o, uint32_t num, uint32_t v)
{
    uint32_t n = put(o, num << 3);
    return n + put(AT(o, n), v);
}

static uint32_t pb_len(uint8_t *o, uint32_t num, uint32_t len)
{ // The key and length of field num, with len bytes to follow
    uint32_t n = put(o, num << 3 | 2);
    return n + put(AT(o, n), len);
}

static uint32_t pb_text(uint8_t *o, uint32_t num, const char *s)
{
    uint32_t len = strlen(s), n = pb_len(o, num, len);
    if (o)
        memcpy(o + n, s, len);
    return n + len;
}

static uint32_t head(const heatlog_t *l, uint8_t *o, const char *table, uint32_t boot, uint32_t now)
{
    uint32_t n = pb_uint(o, 1, 1); // version
    n += pb_uint(AT(o, n), 2, HEATLOG_INTERVAL);
    n += pb_text(AT(o, n), 3, table);
    n += put(AT(o, n), 4 << 3 | 5); // boot, fixed32: 4 bytes, little endian
    for (int i = 0; i < 4; i++, n++)
        if (o)
            o[n] = boot >> (8 * i);
    n += pb_uint(AT(o, n), 5, heatlog_begin(l));
    n += pb_uint(AT(o, n), 6, now);
    for (int i = 0; i <= HEATCTL_NOSENSOR; i++)
        n += pb_text(AT(o, n), 7, heatctl_state_name(i));
    for (int i = 0; i <= HEATCTL_SUB_REST; i++)
        n += pb_text(AT(o, n), 8, heatctl_sub_name(i));
    return n;
}

static uint32_t block(const uint8_t *data, const heatlog_sample_t *s, uint32_t seq, uint32_t n, uint8_t *o)
{ // n samples from number seq as a Block message: a packed block's fields as they are at data, or if data is NULL the
    // samples at s, packed here
    uint32_t flen[HEATLOG_FIELDS], len = pb_uint(o, 1, seq);
    len += pb_uint(AT(o, len), 2, n);
    for (int f = 0; f < HEATLOG_FIELDS; f++)
        flen[f] = data ? get(&data) : pack_field(s, n, f, NULL);
    for (int f = 0; f < HEATLOG_FIELDS; f++) {
        len += pb_len(AT(o, len), f + 3, flen[f]);
        if (o && data)
            memcpy(o + len, data, flen[f]);
        else if (o)
            pack_field(s, n, f, o + len);
        if (data)
            data += flen[f];
        len += flen[f];
    }
    return len;
}

static uint32_t block_field(const uint8_t *data, const heatlog_sample_t *s, uint32_t seq, uint32_t n, uint8_t *o,
                            uint32_t max)
{ // That as a block field of HeatLog, written at o if it fits in max
    uint32_t msg = block(data, s, seq, n, NULL), len = pb_len(NULL, 9, msg) + msg;
    if (len <= max)
        block(data, s, seq, n, o + pb_len(o, 9, msg));
    return len;
}

uint32_t heatlog_reply_start(heatlog_reply_t *r, const heatlog_t *l, uint32_t first, uint8_t *o, uint32_t max,
                             const char *table, uint32_t boot, uint32_t now)
{
    uint32_t len = head(l, NULL, table, boot, now);
    r->seq = r->end = r->count = 0;
    if (len > max)
        return len; // Nothing to send
    head(l, o, table, boot, now);
    r->end = l->total - l->count; // A packed block changes no more: those up to here are sent from the log
    r->seq = first < r->end ? first : r->end;
    r->count = first < l->total ? l->count : 0; // Those not packed yet change as samples are kept: copied as they are
    memcpy(r->sample, l->sample, r->count * sizeof(*r->sample));
    return len;
}

uint32_t heatlog_reply_next(heatlog_reply_t *r, const heatlog_t *l, uint8_t *o, uint32_t max)
{
    uint32_t begin = heatlog_begin(l);
    if (r->seq < begin)
        r->seq = begin; // Gone: the oldest held
    if (r->seq >= r->end)
        return 0; // Not a block packed after the start, nor the samples kept since
    uint32_t k = (r->seq - begin) / l->block, first = begin + k * l->block;
    uint32_t len = block_field(l->pack + l->index[(l->first + k) % l->slots].off, NULL, first, l->block, o, max);
    if (len <= max)
        r->seq = first + l->block;
    return len;
}

uint32_t heatlog_reply_last(heatlog_reply_t *r, uint8_t *o, uint32_t max)
{
    uint32_t len = r->count ? block_field(NULL, r->sample, r->end, r->count, o, max) : 0;
    if (len <= max)
        r->count = 0;
    return len;
}

uint32_t heatlog_pb_most(const heatlog_t *l)
{ // A block packed as large as it can be, a key of 2 bytes for each field, seq and n, and its own key and length
    return worst(l->block) + 2 * HEATLOG_FIELDS + 2 * pb_uint(NULL, 2, ~0u) + pb_len(NULL, 9, ~0u);
}

uint32_t heatlog_first(const heatlog_t *l, uint32_t span, uint32_t since)
{ // The span a whole number of samples back from the end, since no further than the end
    uint32_t begin = heatlog_begin(l), end = l->total;
    span /= HEATLOG_INTERVAL;
    if (span < end - begin)
        begin = end - span;
    if (since > end)
        since = end;
    return since > begin ? since : begin;
}
