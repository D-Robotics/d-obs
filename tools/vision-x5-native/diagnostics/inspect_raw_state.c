/* Engineering diagnostic only. No qualification, register writes or RAW export.
 * Run exclusively, on the reviewed X5/SIF2/IMX415 image. The optional MMIO view
 * uses O_RDONLY + PROT_READ; interpretation requires matching driver evidence.
 * SDK setters still configure the pipeline and cleanup must succeed. */
#define _POSIX_C_SOURCE 200809L
#include "../x5_camera_backend.c"
#include <fcntl.h>
#include <sys/mman.h>
#include <unistd.h>

static void *registers = MAP_FAILED;

static void register_state(const char *phase)
{
    if (registers == MAP_FAILED) return;
    const volatile uint32_t *words = registers;
    printf("{\"phase\":\"%s\",\"source\":\"readonly-sif2-mmio\","
           "\"rawQualified\":false,\"registers\":{\"0x18c\":%u,"
           "\"0x190\":%u,\"0x1bc\":%u}}\n",
           phase, words[0x18c / 4], words[0x190 / 4], words[0x1bc / 4]);
}

static void getter_state(x5w_context *ctx)
{
    vin_node_attr_t actual;
    memset(&actual, 0xa5, sizeof(actual));
    int ret = hbn_vnode_get_attr(ctx->vin, &actual);
    /* Inspect the required typed fields, not whether unrelated bytes changed. */
    printf("{\"phase\":\"vin-getter\",\"sdkCode\":%d,"
           "\"rawQualified\":false,\"enableFrameId\":%u,\"timestampEnabled\":%u,"
           "\"receiver\":%u,\"timestampMode\":%u,\"timestampSource\":%u}\n",
           ret, (unsigned)actual.cim_attr.func.enable_frame_id,
           (unsigned)actual.cim_attr.func.time_stamp_en, (unsigned)actual.cim_attr.mipi_rx,
           (unsigned)actual.cim_attr.func.time_stamp_mode, (unsigned)actual.cim_attr.func.ts_src);
}

static int inspect_frame(x5w_context *ctx, int index)
{
    hbn_vnode_image_t frame = {0};
    int ret = hbn_vnode_getframe_cond(ctx->vin, 0, 2000, 0, &frame);
    if (ret) {
        printf("{\"phase\":\"vin-frame\",\"index\":%d,\"sdkCode\":%d}\n", index, ret);
        return ret;
    }
    const hb_mem_graphic_buf_t *buf = &frame.buffer;
    size_t n = buf->stride > 0 && buf->height > 0 ? (size_t)buf->stride * buf->height : 0;
    int valid = buf->format == MEM_PIX_FMT_RAW10 && buf->plane_cnt == 1 &&
        buf->width == 3840 && buf->height == 2160 && buf->stride >= 7680 &&
        n && n <= 64 * 1024 * 1024 && buf->size[0] >= n && buf->virt_addr[0];
    if (!valid) ret = -EBADMSG;
    else ret = hb_mem_invalidate_buf_with_vaddr((uint64_t)(uintptr_t)buf->virt_addr[0], n);
    unsigned first[4] = {0};
    if (!ret) {
        const unsigned char *pixels = buf->virt_addr[0];
        for (int i = 0; i < 4; ++i) first[i] = pixels[2 * i] | ((unsigned)pixels[2 * i + 1] << 8);
    }
    printf("{\"phase\":\"vin-frame\",\"index\":%d,\"sdkCode\":%d,"
           "\"rawQualified\":false,\"width\":%d,\"height\":%d,\"stride\":%d,"
           "\"frameId\":%llu,\"sdkSeconds\":%lld,\"sdkMicroseconds\":%lld,"
           "\"firstWords\":[%u,%u,%u,%u]}\n", index, ret,
           buf->width, buf->height, buf->stride, (unsigned long long)frame.info.frame_id,
           (long long)frame.info.tv.tv_sec, (long long)frame.info.tv.tv_usec,
           first[0], first[1], first[2], first[3]);
    int released = hbn_vnode_releaseframe(ctx->vin, 0, &frame);
    return released ? released : ret;
}

int main(int argc, char **argv)
{
    if ((argc != 2 && argc != 3) || (strcmp(argv[1], "0") && strcmp(argv[1], "1")) ||
        (argc == 3 && strcmp(argv[2], "--read-sif2"))) {
        fprintf(stderr, "Usage: inspect_raw_state {0,1} [--read-sif2]\n");
        return 2;
    }
    setbuf(stdout, NULL);
    if (argc == 3) {
        int fd = open("/dev/mem", O_RDONLY | O_CLOEXEC);
        if (fd < 0) { perror("readonly devmem"); return 2; }
        registers = mmap(NULL, 4096, PROT_READ, MAP_SHARED, fd, 0x3d040000);
        close(fd);
        if (registers == MAP_FAILED) { perror("readonly sif2 mmap"); return 2; }
    }
    int profile = atoi(argv[1]), failed = 0;
    void *opaque = NULL;
    register_state("before-open");
    int ret = x5w_open_with_raw_profile("imx415-30fps-4lane", 2, 1, profile, &opaque);
    printf("{\"phase\":\"open\",\"requestedProfile\":%d,\"sdkCode\":%d,\"rawQualified\":false}\n", profile, ret);
    if (ret) { failed = 1; goto cleanup; }
    register_state("after-open");
    ret = x5w_start(opaque);
    printf("{\"phase\":\"start\",\"sdkCode\":%d}\n", ret);
    if (ret) { failed = 1; goto cleanup; }
    register_state("after-start");
    getter_state(context(opaque));
    for (int i = 0; i < 8; ++i) {
        if (inspect_frame(context(opaque), i)) { failed = 1; break; }
    }
    register_state("after-frames");
cleanup:
    if (opaque) {
        int stopped = x5w_stop(opaque);
        register_state("after-stop");
        int closed = x5w_close(opaque);
        printf("{\"phase\":\"cleanup\",\"stopCode\":%d,\"closeCode\":%d}\n", stopped, closed);
        if (stopped || closed) failed = 1;
        register_state("after-close");
    }
    if (registers != MAP_FAILED) munmap(registers, 4096);
    return failed ? 1 : 0;
}
