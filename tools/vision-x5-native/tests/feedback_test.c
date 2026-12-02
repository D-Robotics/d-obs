/* SPDX-License-Identifier: Apache-2.0
 * SDK-header-based isolated state-machine test. No camera or ISP is opened.
 * SDK graph construction/copying have separate backend tests and hardware
 * evidence; this shim models ownership, delayed initialization and readback.
 */
#define _POSIX_C_SOURCE 200809L
#include <assert.h>
#include <errno.h>
#include <math.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#include "hbn_api.h"
#include "hbn_isp_api.h"
#include "hb_camera_interface.h"
#include "hb_mem_mgr.h"
#include "vp_sensors.h"
#include "../x5_camera_backend.h"

#define X5W_MAGIC UINT32_C(0x58355731)
#define X5W_UNSUPPORTED (-95)
typedef struct x5w_context {
    uint32_t magic;
    pthread_mutex_t lock;
    camera_config_t camera_cfg;
    mipi_config_t mipi_cfg;
    vin_node_attr_t vin_attr;
    vin_attr_ex_t vin_extra;
    isp_attr_t isp_attr;
    isp_ichn_attr_t isp_input;
    hbn_vnode_handle_t isp, vin;
    camera_handle_t camera;
    hbn_vflow_handle_t flow;
    int mem_open, flow_open, isp_open, running, stop_required, attached, bound;
    void *replay_state;
} x5w_context;

static hbn_isp_exposure_attr_t source_ae, offline_ae;
static hbn_isp_awb_attr_t source_awb, offline_awb;
static hbn_isp_cproc_attr_t source_cp, offline_cp;
static hbn_isp_exposure_table_t source_table, offline_table;
static uint32_t source_control, offline_control;
static int source_running, offline_running, graphs, frames_owned, source_frames_owned;
static int sends, offline_gets, binds, source_starts, source_stops, reset_source_modes;
static int ignore_awb, corrupt_id, corrupt_time, drift_processing;
static unsigned char *allocation;
static hbn_vnode_image_t submitted;
static const char *failure;
static int failures_left;
static int fail(const char *stage) {
    if (failure && !strcmp(failure, stage) && failures_left > 0) { --failures_left; return -777; }
    return 0;
}
static x5w_context *context(void *p) { return p && ((x5w_context *)p)->magic == X5W_MAGIC ? p : NULL; }
static int bayer_get(x5w_context *ctx, uint32_t *out) { assert(ctx); *out = X5W_GBRG; return 0; }
static size_t module_size(int id) {
    switch (id) {
    case 0: return sizeof(source_ae);
    case 1: return sizeof(source_awb);
    case 2: return sizeof(source_control);
    case 3: return sizeof(source_cp);
    case 17: return sizeof(source_table);
    default: return 0;
    }
}
size_t x5w_module_size(int id) { return module_size(id); }
static void *module_data(int node, int id) {
    assert(node == 102 || node == 202);
    int source = node == 102;
    switch (id) {
    case 0: return source ? (void *)&source_ae : &offline_ae;
    case 1: return source ? (void *)&source_awb : &offline_awb;
    case 2: return source ? (void *)&source_control : &offline_control;
    case 3: return source ? (void *)&source_cp : &offline_cp;
    case 17: return source ? (void *)&source_table : &offline_table;
    default: assert(0); return NULL;
    }
}
static int x5w_module_sdk_get(hbn_vnode_handle_t node, int id, void *out) {
    int ret = fail(node == 102 ? "source_module_get" : "offline_module_get");
    if (!ret) memcpy(out, module_data(node, id), module_size(id));
    return ret;
}
static int x5w_module_sdk_set(hbn_vnode_handle_t node, int id, const void *value) {
    int ret = fail("module_set"); if (ret) return ret;
    if (node == 202 && id == 1 && ignore_awb) return 0;
    memcpy(module_data(node, id), value, module_size(id));
    if (node == 202 && id == 2) offline_awb.mode = HBN_ISP_MODE_AUTO;
    return 0;
}
static int x5w_module_equal(int id, const void *a, const void *b) { return memcmp(a, b, module_size(id)) == 0; }
int32_t hbn_isp_get_exposure_attr(hbn_vnode_handle_t node, hbn_isp_exposure_attr_t *out) { return x5w_module_sdk_get(node, 0, out); }
int32_t hbn_isp_get_awb_attr(hbn_vnode_handle_t node, hbn_isp_awb_attr_t *out) { return x5w_module_sdk_get(node, 1, out); }
int32_t hbn_isp_get_sensor_attr(hbn_vnode_handle_t node, hbn_isp_sensor_param_t *out) {
    assert(node == 202); int ret = fail("sensor_metadata");
    if (!ret) *out = (hbn_isp_sensor_param_t){ .lines_per_second = 33750, .exp_time_min = 1, .exp_time_max = 377 };
    return ret;
}
static const vp_sensor_config_t *selected_config(const char *name) {
    static vp_sensor_config_t cfg; assert(!strcmp(name, "imx415-30fps-4lane")); return &cfg;
}
static int clone_config(x5w_context *ctx, const vp_sensor_config_t *cfg, int port) {
    assert(cfg && port == 1);
    ctx->camera_cfg.width = 3840; ctx->camera_cfg.height = 2160; ctx->camera_cfg.format = 0x2b;
    return 0;
}
static int open_configured_pipeline(x5w_context *ctx, int port) {
    assert(port == 1 && !strcmp(ctx->camera_cfg.name, "dummy") && ctx->camera_cfg.addr == 0xff);
    assert(!ctx->mipi_cfg.rx_enable && !ctx->camera_cfg.gpio_enable_bit && !ctx->vin_extra.vin_attr_ex_mask);
    assert(ctx->vin_attr.cim_attr.cim_isp_flyby == 1 && !ctx->vin_attr.cim_attr.func.enable_frame_id);
    assert(strstr(ctx->camera_cfg.sensor_param, "\"bayer_start\":2"));
    ++graphs; ctx->flow = 203; ctx->isp = 202; ctx->vin = 201; ctx->camera = 204;
    ctx->mem_open = ctx->flow_open = ctx->isp_open = 1;
    return fail("create");
}
hobot_status hbn_camera_attach_to_vin(camera_handle_t camera, hbn_vnode_handle_t vin) {
    assert(camera == 204 && vin == 201 && graphs == 1 && !source_running); return fail("attach");
}
hobot_status hbn_vflow_start(hbn_vflow_handle_t flow) {
    if (flow == 203) { offline_running = 1; return fail("offline_start"); }
    assert(flow == 103 && graphs == 0 && !allocation && !frames_owned); ++source_starts;
    source_running = 1;
    if (reset_source_modes) { source_ae.mode = source_awb.mode = HBN_ISP_MODE_AUTO; source_cp.manual_attr.bright = 99; }
    return fail("source_start");
}
hobot_status hbn_vflow_stop(hbn_vflow_handle_t flow) {
    if (flow == 203) { int ret = fail("offline_stop"); if (!ret) offline_running = 0; return ret; }
    assert(flow == 103); ++source_stops; int ret = fail("source_stop"); if (!ret) source_running = 0; return ret;
}
int x5w_stop(void *p) {
    x5w_context *ctx = p; assert(ctx->flow == 203); int ret = hbn_vflow_stop(ctx->flow);
    if (!ret) ctx->stop_required = ctx->running = 0;
    return ret;
}
int x5w_close(void *p) {
    x5w_context *ctx = p; assert(ctx->flow == 203 && !offline_running && !allocation && !frames_owned);
    int ret = fail("close"); if (ret) return ret;
    --graphs; pthread_mutex_destroy(&ctx->lock); free(ctx); return 0;
}
int32_t hbn_camera_switch_scence(int64_t flow, int64_t node, const char *file) {
    assert(flow == 203 && node == 202 && file && offline_running && !source_running); return fail("library");
}
int32_t hb_mem_alloc_graph_buf(int32_t w, int32_t h, int32_t fmt, int64_t flags,
    int32_t stride, int32_t vstride, hb_mem_graphic_buf_t *out) {
    (void)flags; assert(w == 3840 && h == 2160 && fmt == MEM_PIX_FMT_RAW10 && !allocation);
    int ret = fail("allocate"); if (ret) return ret;
    allocation = malloc((size_t)stride * vstride); assert(allocation);
    *out = (hb_mem_graphic_buf_t){ .width = w, .height = h, .format = fmt, .plane_cnt = 1,
        .stride = stride, .vstride = vstride, .fd = {17}, .size = {(uint64_t)stride * vstride}, .virt_addr = {allocation} };
    return 0;
}
int32_t hb_mem_free_buf(int32_t fd) {
    assert(fd == 17 && allocation && !offline_running && !frames_owned);
    int ret = fail("free"); if (!ret) { free(allocation); allocation = NULL; } return ret;
}
int32_t hb_mem_flush_buf_with_vaddr(uint64_t address, uint64_t size) { assert(address && size); return fail("flush"); }
hobot_status hbn_vnode_sendframe(hbn_vnode_handle_t node, uint32_t channel, hbn_vnode_image_t *image) {
    assert(node == 202 && !channel && offline_running && !source_running && allocation && !frames_owned);
    submitted = *image; ++sends; return fail("send");
}
hobot_status hbn_vnode_getframe(hbn_vnode_handle_t node, uint32_t channel, uint32_t timeout, hbn_vnode_image_t *out) {
    assert(!channel && timeout);
    if (node == 102) {
        assert(source_running && !source_frames_owned); int ret = fail("source_frame");
        if (!ret) { *out = (hbn_vnode_image_t){0}; source_frames_owned = 1; } return ret;
    }
    assert(node == 202 && offline_running && !source_running && allocation && !frames_owned);
    int ret = fail("offline_frame"); if (ret) return ret;
    ++offline_gets; frames_owned = 1; *out = submitted;
    if (offline_gets == 1) offline_awb.mode = HBN_ISP_MODE_AUTO; /* cold firmware init */
    if (drift_processing && offline_gets == 3) offline_cp.manual_attr.bright += 1;
    if (corrupt_id) --out->info.frame_id;
    if (corrupt_time) ++out->info.tv.tv_usec;
    return 0;
}
hobot_status hbn_vnode_releaseframe(hbn_vnode_handle_t node, uint32_t channel, hbn_vnode_image_t *image) {
    assert(!channel && image);
    if (node == 102) { assert(source_frames_owned); int ret = fail("source_release"); if (!ret) source_frames_owned = 0; return ret; }
    assert(node == 202 && frames_owned); int ret = fail("offline_release"); if (!ret) frames_owned = 0; return ret;
}
/* Legacy replay is linked but must not be used by the new graph. */
hobot_status hbn_vflow_bind_vnode(hbn_vflow_handle_t f, hbn_vnode_handle_t a, uint32_t b, hbn_vnode_handle_t c, uint32_t d) {
    (void)f; (void)a; (void)b; (void)c; (void)d; ++binds; return -ENOSYS;
}
hobot_status hbn_vflow_unbind_vnode(hbn_vflow_handle_t f, hbn_vnode_handle_t a, uint32_t b, hbn_vnode_handle_t c, uint32_t d) {
    (void)f; (void)a; (void)b; (void)c; (void)d; ++binds; return -ENOSYS;
}
hobot_status hbn_vnode_start(hbn_vnode_handle_t n) { (void)n; assert(0); return -ENOSYS; }
hobot_status hbn_vnode_stop(hbn_vnode_handle_t n) { (void)n; assert(0); return -ENOSYS; }
static int copy_frame(x5w_context *ctx, int raw, const hbn_vnode_image_t *frame, unsigned char *out, size_t cap, x5w_frame_info *info) {
    assert(ctx->isp == 202 && !raw && cap >= 12); memset(out, 128, 12);
    *info = (x5w_frame_info){ .width = 2, .height = 2, .stride_y = 2, .stride_uv = 2,
        .size_y = 4, .size_uv = 2, .packing = X5W_NV12, .frame_id = frame->info.frame_id,
        .timestamp_ns = (uint64_t)frame->info.tv.tv_sec * UINT64_C(1000000000) + (uint64_t)frame->info.tv.tv_usec * 1000 };
    return 0; /* Real plane/shape copying is covered by backend_test. */
}
static int x5w_feedback_cleanup_locked(x5w_context *, int);
#define X5W_HAS_OFFLINE_FEEDBACK 1
#include "../x5_isp_replay.inc.c"
#include "../x5_isp_feedback.inc.c"

static unsigned char *raw;
static char library_file[] = "/tmp/x5feedback-test-XXXXXX";
static const uint32_t mask = 15 | (UINT32_C(1) << 17);
static x5w_context fixture(void) {
    assert(!graphs && !allocation && !frames_owned && !source_frames_owned);
    source_running = 1; offline_running = sends = offline_gets = binds = source_starts = source_stops = 0;
    reset_source_modes = ignore_awb = corrupt_id = corrupt_time = drift_processing = 0;
    failure = NULL; failures_left = 0;
    source_ae = (hbn_isp_exposure_attr_t){ .mode = HBN_ISP_MODE_MANUAL, .manual_attr = { .exp_time = 0.03f, .again = 1, .dgain = 1, .ispgain = 1 } };
    source_awb = (hbn_isp_awb_attr_t){ .mode = HBN_ISP_MODE_MANUAL, .manual_attr = { .gain = { .rgain = 2, .grgain = 1, .gbgain = 1, .bgain = 2 } } };
    source_cp = (hbn_isp_cproc_attr_t){ .mode = HBN_ISP_MODE_MANUAL, .manual_attr = { .contrast = 1, .saturation = 1 } };
    memset(&offline_ae, 0, sizeof(offline_ae)); memset(&offline_awb, 0, sizeof(offline_awb)); memset(&offline_cp, 0, sizeof(offline_cp));
    memset(&source_table, 0, sizeof(source_table)); memset(&offline_table, 0xa5, sizeof(offline_table));
    source_control = 1; offline_control = 0;
    x5w_context ctx = { .magic = X5W_MAGIC, .isp = 102, .vin = 101, .flow = 103,
        .mem_open = 1, .isp_open = 1, .flow_open = 1, .running = 1, .stop_required = 1, .bound = 1 };
    strcpy(ctx.camera_cfg.name, "imx415"); ctx.camera_cfg.width = 3840; ctx.camera_cfg.height = 2160; ctx.camera_cfg.format = 0x2b;
    ctx.mipi_cfg.rx_attr.lane = 4; ctx.vin_attr.cim_attr.mipi_rx = 2;
    return ctx;
}
static int replay(x5w_context *ctx, x5w_frame_info *info, x5w_replay_mapping *mapping) {
    unsigned char out[12];
    return x5w_replay_offline(ctx, raw, 16588800, 3840, 2160, 10, X5W_GBRG, 7680,
        library_file, mask, out, sizeof(out), info, mapping);
}
static void finished(x5w_context *ctx) {
    assert(!ctx->replay_state && ctx->running && source_running && !graphs && !allocation && !frames_owned && !source_frames_owned);
    assert(source_ae.mode == HBN_ISP_MODE_MANUAL && source_awb.mode == HBN_ISP_MODE_MANUAL && source_cp.manual_attr.bright == 0);
    assert(binds == 0);
    pthread_mutex_destroy(&ctx->lock);
}
int main(void) {
    raw = calloc(1, 16588800); assert(raw);
    int fd = mkstemp(library_file); assert(fd >= 0 && write(fd, "{}", 2) == 2); close(fd);
    x5w_context ctx = fixture(); assert(!pthread_mutex_init(&ctx.lock, NULL));
    x5w_frame_info info = {0}; x5w_replay_mapping mapping = {0};
    reset_source_modes = 1;
    assert(replay(&ctx, &info, &mapping) == 0);
    assert(sends == 3 && offline_gets == 3 && source_starts == 1 && source_stops == 1 && info.frame_id >= UINT32_C(0x80000000));
    assert(mapping.version == 1 && mapping.module_mask == mask && mapping.capture_metadata_modules == (UINT32_C(1) << 17));
    assert(mapping.capture_exposure_us == (double)0.03f * 1000000.0 && mapping.virtual_exposure_us < mapping.capture_exposure_us);
    finished(&ctx);
    const char *stages[] = {"source_module_get", "source_stop", "create", "attach", "offline_start", "library", "sensor_metadata",
        "module_set", "allocate", "flush", "send", "offline_frame", "offline_release", "offline_stop", "free", "close", "source_start", "source_frame", "source_release"};
    for (size_t i = 0; i < sizeof(stages)/sizeof(stages[0]); ++i) {
        ctx = fixture(); assert(!pthread_mutex_init(&ctx.lock, NULL)); failure = stages[i]; failures_left = 1;
        assert(replay(&ctx, &info, &mapping) != 0 && info.size_y == 0 && mapping.version == 0);
        if (ctx.replay_state) {
            assert(replay(&ctx, &info, &mapping) == -EBUSY);
            assert(x5w_replay_cleanup(&ctx) == 0);
        }
        finished(&ctx);
    }
    for (int i = 0; i < 4; ++i) {
        ctx = fixture(); assert(!pthread_mutex_init(&ctx.lock, NULL));
        ignore_awb = i == 0; corrupt_id = i == 1; corrupt_time = i == 2; drift_processing = i == 3;
        assert(replay(&ctx, &info, &mapping) != 0 && info.size_y == 0 && mapping.version == 0);
        finished(&ctx);
    }
    ctx = fixture(); assert(!pthread_mutex_init(&ctx.lock, NULL)); raw[1] = 4;
    assert(replay(&ctx, &info, &mapping) == -EBADMSG && source_stops == 0); raw[1] = 0;
    finished(&ctx);
    unlink(library_file); free(raw);
    puts("X5 offline feedback SDK shim: independent graph, delayed init, capture metadata, strict readback and retained failure cleanup PASS (no hardware)");
    return 0;
}
