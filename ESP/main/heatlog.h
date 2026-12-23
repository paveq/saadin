// Saadin heating log (heatlog): one sample every 15 s for the graph page, see Manuals/Heating.md
// Pure logic, no ESP-IDF calls, so it also builds as a host unit test (see test/heatlog_test.c)
#pragma once

#include <stddef.h>
#include <stdint.h>

#define HEATLOG_INTERVAL 15    // Seconds per sample
#define HEATLOG_NONE INT16_MIN // Value not known
#define HEATLOG_NONE8 255      // fanset or quiet not known

typedef struct {      // Inputs, about once a second, NAN if not known
    float room;       // Room temperature, raw sensor reading (°C), mean over the sample
    float outdoor;    // Outdoor temperature (°C), mean
    float heatw;      // Heat request (W), mean
    float power;      // Power consumption (W), mean
    float smoothed;   // Room temperature as the controller sees it, smoothed (°C), mean
    float liquid;     // Liquid temperature (°C), mean
    float comp;       // Compressor frequency (Hz), mean
    float fan;        // Indoor fan speed as the unit reports it (rpm), mean
    float intake;     // Unit's own room (intake air) temperature (°C), mean
    float heatout;    // Estimated heat output (W), mean, see heatlog_heatout
    float target;     // Target, auto.t (°C), last in the sample
    float effective;  // Effective target, with the curve (°C), last
    float setpoint;   // Unit setpoint (°C), last
    float demand;     // Unit demand (%), last
    float integral;   // PI integral, last: W, or the average room (°C) in COLD
    float deficit;    // Heat deficit (Wh), last; in COLD the PI loop's integral (°C of setpoint)
    float heattarget; // Heat target (W), mean; in COLD the setpoint the PI loop asks for (°C), last
    float scale;      // Heat taken per watt of the demand table (W per W), last; in COLD what cold.ff has moved the
                      // PI loop's integral by (°C of setpoint)
    float kp;         // PI gain in use, last: W per °C; in COLD cold.kp, °C of setpoint per °C
    float ti;         // PI integral time in use (min), last; in COLD cold.ti
    uint8_t state;    // heatctl_state_t, last
    uint8_t sub;      // heatctl_sub_t, last, but a defrost anywhere in the sample wins
    uint8_t fanset;   // Fan setting, last: 0 auto, 1-5, 6 quiet (as daikin.fan), HEATLOG_NONE8 if not known
    uint8_t quiet;    // Quiet outdoor, last: 0 or 1, HEATLOG_NONE8 if not known
} heatlog_in_t;

typedef struct { // One sample, temperatures in 0.01 °C, HEATLOG_NONE if not known
    uint32_t t;  // Time the sample ended (s, as given to heatlog_add)
    int16_t room;
    int16_t outdoor;
    int16_t heatw; // W
    int16_t power; // W
    int16_t smoothed;
    int16_t liquid;
    int16_t comp; // Hz
    int16_t fan;  // rpm
    int16_t intake;
    int16_t heatout; // W
    int16_t target;
    int16_t effective;
    int16_t setpoint;
    int16_t demand;     // %
    int16_t integral;   // W, or 0.01 °C in COLD
    int16_t deficit;    // Wh, or in COLD the PI loop's integral in 0.001 °C
    int16_t heattarget; // W, or 0.01 °C in COLD
    int16_t scale;      // 0.01 W per W, or in COLD what cold.ff has moved the integral by in 0.001 °C
    int16_t kp;         // W per °C, or 0.01 °C of setpoint per °C in COLD
    int16_t ti;         // min
    uint8_t state;
    uint8_t sub;
    uint8_t fanset;
    uint8_t quiet;
} heatlog_sample_t;

#define HEATLOG_MEANS 11 // room, outdoor, heatw, power, smoothed, liquid, comp, fan, intake, heatout, heattarget

#define HEATLOG_FIELDS 25 // t and the 24 values of a sample

typedef struct {  // A block of samples, packed
    uint32_t off; // Where it is in the packed bytes
    uint32_t len;
} heatlog_block_t;

// The newest samples are held as they are, up to a block of them. A full block is packed and kept in a ring of
// bytes, where the oldest blocks make way for it. Packed, each value is the change from the sample before, and a
// value that stays as it is takes two bytes, three if it stays for more than 128 samples: about 6 to 9 bytes a sample
// in place of 48.
typedef struct {
    heatlog_sample_t *sample; // The newest samples, not packed yet
    uint32_t block;           // Samples in a block, 0 for no log
    uint32_t count;           // Samples not packed yet
    heatlog_block_t *index;   // Ring of the blocks packed, oldest at first
    uint32_t slots;           // Size of that ring
    uint32_t first;
    uint32_t blocks;          // Blocks held
    uint8_t *pack;            // Packed bytes: each block in one piece
    uint32_t size;            // Size of that
    uint32_t head;            // Where the next block goes
    uint32_t total;           // Samples kept since the start
    uint32_t start;           // When the sample being built started, 0 for none yet
    float sum[HEATLOG_MEANS]; // Sample being built
    uint32_t num[HEATLOG_MEANS];
    heatlog_in_t last;
    uint8_t defrost; // A defrost in the sample being built
} heatlog_t;

// Start an empty log in buf (aligned as malloc gives it), size bytes, packing block samples together.
// buf holds a block of samples as they are, and the rest of it the packed ones. buf may be NULL, or too small for
// that and one sample packed: then nothing is logged.
void heatlog_init(heatlog_t *l, void *buf, uint32_t size, uint32_t block);

// Add the inputs at now (s, must not go backwards, not 0). Call it about once a second. A sample is kept every
// HEATLOG_INTERVAL seconds.
void heatlog_add(heatlog_t *l, const heatlog_in_t *in, uint32_t now);

// Samples are numbered from 0 as they are kept. These read by number, so a reader can take the log a part at a time
// while samples are still added: begin is the oldest sample still held, end the next to be kept.
uint32_t heatlog_begin(const heatlog_t *l);
uint32_t heatlog_end(const heatlog_t *l);

// The oldest sample that is still held when the next block has been packed, however large that block packs and
// however many of the oldest blocks make way for it. A reader that takes the log a part at a time over some while
// starts here. It moves on only when a block is packed, and never back. It hides from such a reader the blocks that a
// block packed as large as it can be would take the place of.
uint32_t heatlog_stable(const heatlog_t *l);

// Copy up to max samples from number seq on. Returns the number copied, 0 if seq is no longer held or not yet kept.
uint32_t heatlog_read(const heatlog_t *l, uint32_t seq, heatlog_sample_t *out, uint32_t max);

// Copy the samples numbered seq to seq + max - 1 that are held, only the fields in the mask: the rest of out is left
// as it is, so a reader that takes the log a column at a time unpacks only that column. Returns the number copied.
// Those before begin are no longer held: *gone (if gone is not NULL) is how many of them were asked for, and out[0]
// is sample seq + *gone. heatlog_field gives the mask of the field at an offset in heatlog_sample_t, 0 if there is
// none there.
uint32_t heatlog_read_fields(const heatlog_t *l, uint32_t seq, heatlog_sample_t *out, uint32_t max, uint32_t fields,
                             uint32_t *gone);
uint32_t heatlog_field(size_t offset);

// Estimated heat output (W): the air flow (m3/h) times the temperature rise from intake to out (°C) times the heat
// capacity of air. NAN if any is not known.
float heatlog_heatout(float flow, float out, float intake);

// Copy up to max samples, oldest first, the newest if there are more. Returns the number copied.
uint32_t heatlog_get(const heatlog_t *l, heatlog_sample_t *out, uint32_t max);

// The log as protobuf, the HeatLog message of heatlog.proto: heatlog_pb_head, then heatlog_pb_block for each block.
// Each writes at o and returns how many bytes that takes, and writes nothing if that is more than max.

// The fields of HeatLog before its blocks. begin is heatlog_begin, table the demand table in use, boot tells this run
// of the device from the one before a restart, now the time (s, as given to heatlog_add) the reply is made.
uint32_t heatlog_pb_head(const heatlog_t *l, uint8_t *o, uint32_t max, const char *table, uint32_t boot, uint32_t now);

// The block that holds sample seq, as a block field of HeatLog, or the oldest block held if seq is no longer held.
// The samples not packed yet are packed here, as a block of their own. *next is the number of the sample after it.
// 0 if seq is not yet kept.
uint32_t heatlog_pb_block(const heatlog_t *l, uint32_t seq, uint8_t *o, uint32_t max, uint32_t *next);

// The most bytes heatlog_pb_block takes for a block of this log
uint32_t heatlog_pb_most(const heatlog_t *l);

// The first sample of a reply that asks for the last span seconds (~0 for all) and the samples from number since on
uint32_t heatlog_first(const heatlog_t *l, uint32_t span, uint32_t since);
