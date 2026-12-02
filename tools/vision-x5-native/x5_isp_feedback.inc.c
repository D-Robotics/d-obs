/* SPDX-License-Identifier: Apache-2.0
 * Independent DDR feedback graph, following the installed official
 * sample_isp/isp_feedback lifecycle. The dummy camera supplies ISP metadata;
 * it cannot produce scene pixels. Input is exclusively the supplied RAW bytes.
 * No vendor implementation or sensor register table is reproduced here.
 */
typedef struct x5w_feedback_state {
    x5w_replay_state common; /* dispatch/ownership header; kind == 2 */
    x5w_context *offline;
    uint32_t modules;
    void *original[27];
    hbn_isp_exposure_attr_t virtual_exposure;
    int virtual_exposure_ready;
    hbn_vnode_image_t source_output;
    int source_output_owned;
} x5w_feedback_state;

_Static_assert(sizeof(x5w_replay_mapping) == 32, "offline mapping ctypes ABI");
_Static_assert(offsetof(x5w_replay_mapping, capture_exposure_us) == 16, "offline mapping alignment");

static int x5w_feedback_modules(x5w_feedback_state *state, x5w_context *target, int apply)
{
    for (int pass = 0; pass < (apply ? 30 : 27); ++pass) {
        int module = pass;
        if (apply && pass < 27 && (pass == 0 || pass == 1 || pass == 3)) continue;
        if (pass >= 27) module = pass == 27 ? 0 : pass == 28 ? 1 : 3;
        /* Calibration/module-control setters may reset algorithm modes.
         * Apply those first, then lock AE/AWB/CPROC to the selected state. */
        if (!(state->modules & (UINT32_C(1) << module))) continue;
        /* The sensor exposure schedule cannot change an already captured RAW.
         * AE is required to be MANUAL here. Retain/verify this complete module
         * in the physical source; report its capture-only role in the mapping
         * instead of pretending the dummy driver's schedule is the real one. */
        if (target == state->offline && module == 17) continue;
        size_t size = x5w_module_size(module);
        const void *wanted = module == 0 && target == state->offline && state->virtual_exposure_ready ?
            &state->virtual_exposure : state->original[module];
        void *actual = calloc(1, size);
        if (!actual) return -ENOMEM;
        int ret = x5w_module_sdk_get(target->isp, module, actual);
        int equal = ret == 0 ? x5w_module_equal(module, wanted, actual) : ret;
        if (ret == 0 && equal != 1) {
            if (equal < 0) ret = equal;
            else if (!apply) ret = -EIO;
            else {
                /* Only private bytes from the real source getter are copied.
                 * Client patches have already passed the source admission. */
                ret = x5w_module_sdk_set(target->isp, module, wanted);
                /* Firmware may commit settings at the next processed frame.
                 * A separate getter pass after that frame is mandatory. */
            }
        }
        if (ret != 0 && module == 1) {
            const hbn_isp_awb_attr_t *w = wanted, *a = actual;
            fprintf(stderr, "x5w_feedback_awb_compare versions=%d,%d modes=%d,%d gains=%.9g,%.9g,%.9g,%.9g actual=%.9g,%.9g,%.9g,%.9g\n",
                (int)w->version, (int)a->version, (int)w->mode, (int)a->mode,
                w->manual_attr.gain.rgain, w->manual_attr.gain.grgain, w->manual_attr.gain.gbgain, w->manual_attr.gain.bgain,
                a->manual_attr.gain.rgain, a->manual_attr.gain.grgain, a->manual_attr.gain.gbgain, a->manual_attr.gain.bgain);
        }
        free(actual);
        if (ret != 0) {
            fprintf(stderr, "x5w_feedback_module_failed module=%d apply=%d code=%d\n", module, apply, ret);
            return ret;
        }
    }
    return 0;
}

static int x5w_feedback_capture_metadata(x5w_feedback_state *state)
{
    hbn_isp_sensor_param_t sensor = {0};
    int ret = hbn_isp_get_sensor_attr(state->offline->isp, &sensor);
    if (ret != 0) return ret;
    if (!sensor.lines_per_second || !sensor.exp_time_min || sensor.exp_time_max < sensor.exp_time_min)
        return X5W_UNSUPPORTED;
    state->virtual_exposure = *(hbn_isp_exposure_attr_t *)state->original[0];
    float physical = state->virtual_exposure.manual_attr.exp_time;
    if (!isfinite(physical) || physical <= 0) return -ERANGE;
    /* Sensor exposure is already encoded in the input RAW. The metadata-only
     * driver has its own line range; never call its virtual integration time
     * the real capture exposure. Preserve gains/ISP settings, and report this
     * mapping separately from the unchanged source configuration. */
    double lines = round((double)physical * sensor.lines_per_second);
    if (lines < sensor.exp_time_min) lines = sensor.exp_time_min;
    if (lines > sensor.exp_time_max) lines = sensor.exp_time_max;
    float period = 1.0f / (float)sensor.lines_per_second;
    state->virtual_exposure.manual_attr.exp_time = period * (float)lines;
    state->virtual_exposure_ready = 1;
    return 0;
}

static int x5w_feedback_create(x5w_feedback_state *state)
{
    x5w_context *off = calloc(1, sizeof(*off));
    if (!off) return -ENOMEM;
    off->magic = X5W_MAGIC;
    int ret = pthread_mutex_init(&off->lock, NULL);
    if (ret != 0) { free(off); return -ret; }
    state->offline = off; /* Even a partially failed open remains owned. */
    ret = clone_config(off, selected_config("imx415-30fps-4lane"), 1);
    if (ret != 0) return ret;
    snprintf(off->camera_cfg.name, sizeof(off->camera_cfg.name), "dummy");
    off->camera_cfg.addr = 0xff;
    off->camera_cfg.gpio_enable_bit = off->camera_cfg.gpio_level_bit = 0;
    off->camera_cfg.sensor_param = "{\"tuning_data\":{\"enable\":1,\"bayer_start\":2,\"bayer_pattern\":0}}";
    snprintf(off->camera_cfg.calib_lname, sizeof(off->camera_cfg.calib_lname), "imx415_tuning.json");
    off->mipi_cfg.rx_enable = 0;
    off->vin_attr.cim_attr.mipi_rx = 1;
    off->vin_attr.cim_attr.cim_isp_flyby = 1;
    off->vin_attr.cim_attr.func.enable_frame_id = 0;
    off->vin_attr.cim_attr.func.time_stamp_en = 0;
    memset(&off->vin_attr.lpwm_attr, 0, sizeof(off->vin_attr.lpwm_attr));
    off->vin_extra.vin_attr_ex_mask = 0;
    ret = open_configured_pipeline(off, 1);
    if (ret != 0) return ret;
    ret = x5w_replay_stage_result("feedback_attach", hbn_camera_attach_to_vin(off->camera, off->vin));
    if (ret != 0) return ret;
    off->attached = 1;
    /* Deliberately no VIN->ISP bind. Real VIN remains stopped in the parent. */
    off->stop_required = 1;
    ret = x5w_replay_stage_result("feedback_start", hbn_vflow_start(off->flow));
    if (ret == 0) off->running = 1;
    return ret;
}

static int x5w_feedback_cleanup_locked(x5w_context *ctx, int restore_live)
{
    x5w_feedback_state *state = ctx->replay_state;
    if (!state) return 0;
    if (state->common.kind != 2) return -EINVAL;
    x5w_context *off = state->offline;
    int ret;
    if (state->source_output_owned) {
        ret = hbn_vnode_releaseframe(ctx->isp, 0, &state->source_output);
        if (ret != 0) return ret;
        state->source_output_owned = 0;
    }
    if (state->common.output_owned) {
        ret = x5w_replay_stage_result("feedback_release", hbn_vnode_releaseframe(off->isp, 0, &state->common.output));
        if (ret != 0) return ret;
        state->common.output_owned = 0;
    }
    if (off && off->stop_required) {
        ret = x5w_stop(off);
        if (ret != 0) return ret;
    }
    if (state->common.input_owned) {
        ret = x5w_replay_stage_result("feedback_free_input", hb_mem_free_buf(state->common.input.buffer.fd[0]));
        if (ret != 0) return ret;
        state->common.input_owned = 0;
    }
    if (off) {
        ret = x5w_close(off);
        if (ret != 0) return ret;
        state->offline = NULL;
    }
    if (state->common.flow_stop_required) {
        ret = x5w_replay_stage_result("feedback_source_stop", hbn_vflow_stop(ctx->flow));
        if (ret != 0) return ret;
        ctx->running = ctx->stop_required = 0;
        state->common.flow_stop_required = 0;
    }
    if (restore_live && state->common.resume_running) {
        if (!ctx->running) {
            state->common.flow_stop_required = ctx->stop_required = 1;
            ret = x5w_replay_stage_result("feedback_resume_source", hbn_vflow_start(ctx->flow));
            if (ret != 0) return ret;
            state->common.flow_stop_required = 0;
            ctx->running = 1;
        }
        /* Some SDK starts reset algorithm modes. Restore selected settings
         * from the original getters, then verify every selected module. */
        ret = x5w_feedback_modules(state, ctx, 1);
        if (ret != 0) return ret;
        for (int i = 0; i < 8; ++i) {
            ret = hbn_vnode_getframe(ctx->isp, 0, 2000, &state->source_output);
            if (ret != 0) return ret;
            state->source_output_owned = 1;
            ret = hbn_vnode_releaseframe(ctx->isp, 0, &state->source_output);
            if (ret != 0) return ret;
            state->source_output_owned = 0;
            ret = x5w_feedback_modules(state, ctx, 0);
            if (ret == 0) break;
            if (ret != -EIO) return ret;
        }
        if (ret != 0) return ret;
    }
    for (int module = 0; module < 27; ++module) free(state->original[module]);
    free(state);
    ctx->replay_state = NULL;
    return 0;
}

int x5w_replay_offline(void *opaque, const unsigned char *raw, size_t n,
    int width, int height, int bitdepth, int bayer, int stride,
    const char *library_json, uint32_t modules,
    unsigned char *out, size_t cap, x5w_frame_info *info, x5w_replay_mapping *mapping)
{
    x5w_context *ctx = context(opaque);
    if (!ctx || !raw || !out || !info || !mapping) return -EINVAL;
    memset(info, 0, sizeof(*info));
    memset(mapping, 0, sizeof(*mapping));
    /* The reviewed binding is IMX415 linear RAW10, GBRG, with an inactive
     * physical host-2 source and metadata-only dummy host 1. */
    if (width != 3840 || height != 2160 || bitdepth != 10 || bayer != X5W_GBRG ||
        stride < width * 2 || stride % 2 || (uint64_t)stride * height > X5W_REPLAY_MAX_BYTES ||
        n != (size_t)stride * height || ctx->camera_cfg.width != (uint32_t)width ||
        ctx->camera_cfg.height != (uint32_t)height || ctx->vin_attr.cim_attr.mipi_rx != 2 ||
        ctx->camera_cfg.format != 0x2b || strcmp(ctx->camera_cfg.name, "imx415") ||
        ctx->mipi_cfg.rx_attr.lane != 4 || ctx->isp_input.tpg_en || ctx->mipi_cfg.rx_attr.ppi_pg)
        return X5W_UNSUPPORTED;
    if (!library_json || library_json[0] != '/' || strlen(library_json) > 100 ||
        !modules || (modules & ~UINT32_C(0x7ffffff)) || (modules & 11) != 11)
        return -EINVAL;
    struct stat library;
    if (stat(library_json, &library) != 0) return -errno;
    if (!S_ISREG(library.st_mode) || library.st_size <= 0 || library.st_size > 16 * 1024 * 1024)
        return -EINVAL;
    for (int y = 0; y < height; ++y) {
        const unsigned char *row = raw + (size_t)y * stride;
        for (int x = 0; x < width; ++x)
            if ((unsigned)row[2 * x] + ((unsigned)row[2 * x + 1] << 8) > 1023) return -EBADMSG;
    }
    pthread_mutex_lock(&ctx->lock);
    int ret = 0;
    if (ctx->replay_state || !ctx->running || !ctx->flow_open || !ctx->isp_open || !ctx->mem_open) {
        ret = -EBUSY; goto done;
    }
    uint32_t source_bayer;
    ret = bayer_get(ctx, &source_bayer);
    /* This optional API is itself restricted to the operator-bound IMX415
     * driver/profile. That reviewed driver's declaration supplies GBRG when
     * the public sensor-info getter is unavailable, never overriding a
     * conflicting actual declaration. Python verifies the exact binary hash. */
    if (ret == X5W_UNSUPPORTED) { source_bayer = X5W_GBRG; ret = 0; }
    if (ret != 0) goto done;
    if (source_bayer != (uint32_t)bayer) { ret = -EINVAL; goto done; }
    ret = x5w_replay_manual(ctx->isp);
    if (ret != 0) goto done;
    x5w_feedback_state *state = calloc(1, sizeof(*state));
    if (!state) { ret = -ENOMEM; goto done; }
    state->common.kind = 2;
    ctx->replay_state = state;
    for (int module = 0; module < 27; ++module) {
        if (!(modules & (UINT32_C(1) << module))) continue;
        state->original[module] = calloc(1, x5w_module_size(module));
        if (!state->original[module]) { ret = -ENOMEM; goto cleanup; }
        ret = x5w_module_sdk_get(ctx->isp, module, state->original[module]);
        if (ret != 0) goto cleanup;
    }
    state->modules = modules;
    state->common.resume_running = 1;
    state->common.flow_stop_required = ctx->stop_required = 1;
    ret = x5w_replay_stage_result("feedback_pause_source", hbn_vflow_stop(ctx->flow));
    if (ret != 0) goto cleanup;
    state->common.flow_stop_required = ctx->stop_required = ctx->running = 0;
    ret = x5w_feedback_create(state);
    if (ret != 0) goto cleanup;
    x5w_context *off = state->offline;
    ret = x5w_replay_stage_result("feedback_load_library", hbn_camera_switch_scence(off->flow, off->isp, library_json));
    if (ret != 0) goto cleanup;
    for (unsigned i = 0; i < MAX_GRAPHIC_BUF_COMP; ++i) state->common.input.buffer.fd[i] = -1;
    ret = hb_mem_alloc_graph_buf(width, height, MEM_PIX_FMT_RAW10,
        HB_MEM_USAGE_CPU_READ_OFTEN | HB_MEM_USAGE_CPU_WRITE_OFTEN | HB_MEM_USAGE_HW_ISP |
        HB_MEM_USAGE_CACHED | HB_MEM_USAGE_GRAPHIC_CONTIGUOUS_BUF,
        stride, height, &state->common.input.buffer);
    if (ret != 0) {
        if (state->common.input.buffer.fd[0] >= 0) state->common.input_owned = 1;
        goto cleanup;
    }
    state->common.input_owned = 1;
    hb_mem_graphic_buf_t *buffer = &state->common.input.buffer;
    uint64_t bytes = buffer->stride > 0 ? (uint64_t)buffer->stride * height : 0;
    if (buffer->plane_cnt != 1 || buffer->format != MEM_PIX_FMT_RAW10 || buffer->width != width ||
        buffer->height != height || buffer->vstride < height || buffer->stride < width * 2 ||
        buffer->fd[0] < 0 || !buffer->virt_addr[0] || bytes > X5W_REPLAY_MAX_BYTES || buffer->size[0] < bytes) {
        ret = -EBADMSG; goto cleanup;
    }
    memset(buffer->virt_addr[0], 0, bytes);
    for (int y = 0; y < height; ++y)
        memcpy(buffer->virt_addr[0] + (size_t)y * buffer->stride, raw + (size_t)y * stride, (size_t)width * 2);
    ret = hb_mem_flush_buf_with_vaddr((uint64_t)(uintptr_t)buffer->virt_addr[0], bytes);
    if (ret != 0) goto cleanup;
    for (int prime = 2; prime >= 0; --prime) {
        uint32_t id;
        ret = x5w_replay_id(&id);
        if (ret != 0) goto cleanup;
        state->common.input.info.frame_id = id;
        if (gettimeofday(&state->common.input.info.tv, NULL) != 0) { ret = -errno; goto cleanup; }
        state->common.input.info.timestamps = (uint64_t)state->common.input.info.tv.tv_sec * UINT64_C(1000000000) +
            (uint64_t)state->common.input.info.tv.tv_usec * 1000;
        ret = x5w_replay_stage_result("feedback_submit", hbn_vnode_sendframe(off->isp, 0, &state->common.input));
        if (ret != 0) goto cleanup;
        ret = x5w_replay_stage_result("feedback_output", hbn_vnode_getframe(off->isp, 0, 5000, &state->common.output));
        if (ret != 0) goto cleanup;
        state->common.output_owned = 1;
        if (state->common.output.info.frame_id != id ||
            state->common.output.info.tv.tv_sec != state->common.input.info.tv.tv_sec ||
            state->common.output.info.tv.tv_usec != state->common.input.info.tv.tv_usec) {
            ret = -ESTALE; goto cleanup;
        }
        /* First initialize the loaded library with real RAW. The SDK's cold
         * AWB initialization otherwise overwrites a pre-first-frame manual
         * mode. Then transfer settings, process a second warmup, and require
         * all getters to match before submitting the reported output. */
        if (prime < 2) {
            ret = x5w_feedback_modules(state, off, 0);
            if (ret == 0) ret = x5w_replay_manual(off->isp);
            if (ret != 0) goto cleanup;
        }
        if (prime) {
            ret = hbn_vnode_releaseframe(off->isp, 0, &state->common.output);
            if (ret != 0) goto cleanup;
            state->common.output_owned = 0;
        }
        if (prime == 2) {
            ret = x5w_replay_stage_result("feedback_capture_metadata", x5w_feedback_capture_metadata(state));
            if (ret == 0) ret = x5w_feedback_modules(state, off, 1);
            if (ret != 0) goto cleanup;
        }
    }
    ret = copy_frame(off, 0, &state->common.output, out, cap, info);
    if (ret == 0) ret = x5w_feedback_modules(state, off, 0);
    if (ret == 0) {
        hbn_isp_exposure_attr_t actual = {0};
        ret = hbn_isp_get_exposure_attr(off->isp, &actual);
        if (ret == 0 && x5w_module_equal(0, &state->virtual_exposure, &actual) != 1) ret = -EIO;
        if (ret == 0) *mapping = (x5w_replay_mapping){
            .version = 1, .module_mask = modules, .capture_metadata_fields = 1,
            .capture_metadata_modules = modules & (UINT32_C(1) << 17),
            .capture_exposure_us = (double)((hbn_isp_exposure_attr_t *)state->original[0])->manual_attr.exp_time * 1000000.0,
            .virtual_exposure_us = (double)actual.manual_attr.exp_time * 1000000.0 };
    }
cleanup: {
        int restored = x5w_feedback_cleanup_locked(ctx, 1);
        if (restored != 0) ret = restored;
        if (ret != 0) { memset(info, 0, sizeof(*info)); memset(mapping, 0, sizeof(*mapping)); }
    }
done:
    pthread_mutex_unlock(&ctx->lock);
    return ret;
}
