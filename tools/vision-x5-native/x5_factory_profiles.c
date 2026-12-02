/* SPDX-License-Identifier: Apache-2.0
 * Pure request codec compiled with the matched SDK. No SDK/device calls.
 * Returned bytes are request construction, never a claimed hardware getter.
 */
#include <errno.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <hbn_isp_api.h>

typedef struct { const char *name; size_t offset; int type; size_t count; } factory_field;
#define FIELD(name, type, scalar) {#name, offsetof(hbn_isp_dpcc_attr_t, name), type, sizeof(((hbn_isp_dpcc_attr_t *)0)->name) / sizeof(scalar)}
static const factory_field dpcc_fields[] = {
    FIELD(auto_attr.auto_level, 5, uint8_t),
    FIELD(auto_attr.gains, 2, float32_t),
    FIELD(auto_attr.line_mad_fac, 5, uint8_t),
    FIELD(auto_attr.line_thresh, 5, uint8_t),
    FIELD(auto_attr.methods_set, 3, uint16_t),
    FIELD(auto_attr.out_mode, 5, uint8_t),
    FIELD(auto_attr.pg_fac, 5, uint8_t),
    FIELD(auto_attr.rg_fac, 5, uint8_t),
    FIELD(auto_attr.rnd_offs, 5, uint8_t),
    FIELD(auto_attr.rnd_thresh, 5, uint8_t),
    FIELD(auto_attr.ro_limits, 5, uint8_t),
    FIELD(auto_attr.set_use, 5, uint8_t),
};
#undef FIELD

uint32_t x5w_factory_profiles_abi_version(void) { return 1; }
size_t x5w_factory_dpcc_size(void) { return sizeof(hbn_isp_dpcc_attr_t); }
size_t x5w_factory_dpcc_field_count(void) { return sizeof(dpcc_fields) / sizeof(dpcc_fields[0]); }
int x5w_factory_dpcc_init_auto(void *out, size_t cap)
{
    if (!out || cap != sizeof(hbn_isp_dpcc_attr_t)) return -EINVAL;
    hbn_isp_dpcc_attr_t attr = {0};
    attr.mode = HBN_ISP_MODE_AUTO;
    memcpy(out, &attr, sizeof(attr));
    return 0;
}
int x5w_factory_dpcc_field(size_t index, char *name, size_t cap,
                          size_t *offset, int *type, size_t *count)
{
    if (index >= x5w_factory_dpcc_field_count() || !name || !offset || !type || !count) return -EINVAL;
    const factory_field *field = &dpcc_fields[index];
    if (cap <= strlen(field->name)) return -ENOSPC;
    memcpy(name, field->name, strlen(field->name) + 1);
    *offset = field->offset; *type = field->type; *count = field->count;
    return 0;
}
