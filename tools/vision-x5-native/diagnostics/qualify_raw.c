/* Exclusive engineering qualification. No image synthesis or register access.
 * Produces on/off/on injection evidence; admission additionally needs exact
 * SDK/kernel/sensor/native hashes, Bayer provenance and retained receipts. */
#define _POSIX_C_SOURCE 200809L
#include "../x5_camera_backend.c"
static unsigned char *pixels;
static int observe(x5w_context *ctx, int policy, int index, uint64_t *last)
{
    hbn_vnode_image_t frame = {0};
    int ret = hbn_vnode_getframe_cond(ctx->vin, 0, 2000, 0, &frame);
    if (ret) return ret;
    const hb_mem_graphic_buf_t *b = &frame.buffer;
    uint64_t ns = (uint64_t)frame.info.tv.tv_sec * UINT64_C(1000000000) +
        (uint64_t)frame.info.tv.tv_usec * 1000;
    int valid = b->format == MEM_PIX_FMT_RAW10 && b->plane_cnt == 1 &&
        b->width == 3840 && b->height == 2160 && b->stride == 7680 &&
        b->virt_addr[0] && b->size[0] >= 16588800 && frame.info.tv.tv_sec >= 0 &&
        frame.info.tv.tv_usec >= 0 && frame.info.tv.tv_usec < 1000000 && ns > *last;
    if (!valid) ret = -EBADMSG;
    else ret = hb_mem_invalidate_buf_with_vaddr((uint64_t)(uintptr_t)b->virt_addr[0], 16588800);
    unsigned first = 0;
    if (!ret) {
        first = b->virt_addr[0][0] | ((unsigned)b->virt_addr[0][1] << 8);
        if (policy == 0) {
            if (first != frame.info.frame_id) ret = -EBADMSG;
        } else {
            x5w_frame_info info = {0};
            ret = copy_frame(ctx, 1, &frame, pixels, 64 * 1024 * 1024, &info);
            if (!ret && (info.alignment != X5W_RIGHT || info.frame_id != 0 || info.timestamp_ns != ns)) ret = -EBADMSG;
        }
    }
    printf("{\"phase\":\"raw-frame\",\"policy\":%d,\"index\":%d,\"sdkCode\":%d,"
           "\"frameId\":%llu,\"sdkTimestampNs\":%llu,\"firstWord\":%u}\n",
           policy, index, ret, (unsigned long long)frame.info.frame_id, (unsigned long long)ns, first);
    if (!ret) *last = ns;
    int released = hbn_vnode_releaseframe(ctx->vin, 0, &frame);
    return released ? released : ret;
}
int main(void)
{
    setbuf(stdout, NULL);
    pixels = malloc(64 * 1024 * 1024);
    if (!pixels) return 2;
    int failed = 0;
    for (int phase = 0; phase < 3 && !failed; ++phase) {
        int policy = phase == 1 ? 2 : 0;
        void *opaque = NULL;
        int ret = x5w_open_with_raw_profile("imx415-30fps-4lane", 2, 1, policy, &opaque);
        printf("{\"phase\":\"open\",\"sequence\":%d,\"policy\":%d,\"sdkCode\":%d}\n",phase,policy,ret);
        if (ret) failed = 1;
        if (!failed) {
            ret = x5w_start(opaque);
            printf("{\"phase\":\"start\",\"sdkCode\":%d}\n",ret);
            if (ret) failed = 1;
        }
        if (!failed && policy == 2) {
            ret = x5w_raw_profile_get(opaque);
            printf("{\"phase\":\"getter-qualification\",\"actualPolicy\":%d,\"configurationReadback\":false}\n",ret);
            if (ret != 2) failed = 1;
        }
        uint64_t last = 0;
        for (int i = 0; i < 8 && !failed; ++i) if (observe(opaque, policy, i, &last)) failed = 1;
        if (policy == 2) {
            last = 0;
            for (int i = 0; i < 8 && !failed; ++i) {
                x5w_frame_info info = {0};
                ret = x5w_frame(opaque, 0, pixels, 64 * 1024 * 1024, &info);
                if (!ret && (info.timestamp_ns <= last || info.packing != X5W_NV12 ||
                    info.width != 3840 || info.height != 2160)) ret = -EBADMSG;
                printf("{\"phase\":\"nv12-frame\",\"index\":%d,\"sdkCode\":%d,\"frameId\":%llu,\"sdkTimestampNs\":%llu}\n",
                    i,ret,(unsigned long long)info.frame_id,(unsigned long long)info.timestamp_ns);
                if (ret) failed = 1;
                else last = info.timestamp_ns;
            }
        }
        if (opaque) {
            int stop = x5w_stop(opaque), closed = x5w_close(opaque);
            printf("{\"phase\":\"cleanup\",\"stopCode\":%d,\"closeCode\":%d}\n",stop,closed);
            if (stop || closed) failed = 1;
        }
    }
    free(pixels);
    return failed ? 1 : 0;
}
