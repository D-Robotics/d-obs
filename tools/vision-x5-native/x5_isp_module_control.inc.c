/* SPDX-License-Identifier: Apache-2.0
 * Optional, explicit initialized-V0 getter for the qualified X5 SDK.
 * The observed libvpf getter sends an uninitialized request payload, including
 * its version selector. Use the same SDK message API with a defined selector;
 * never fabricate flags or mask unverified bits out of an actual reply.
 * Enabled only by X5W_MODULE_CONTROL_INITIALIZED_V0 at an explicit SDK build.
 */
#ifdef X5W_MODULE_CONTROL_INITIALIZED_V0
#include <stdio.h>
#include <poll.h>
extern int32_t _isp_find_id_by_datatype(char *name);
extern int32_t hbn_isp_ctrl(hbn_vnode_handle_t node, void *data, int32_t id, int32_t type);
typedef struct {
    int32_t req_id;
    uint32_t req_size;
    int32_t req_status;
    uint32_t payload_size;
    hbn_isp_module_ctrl_t attr;
} x5w_module_control_message;
_Static_assert(sizeof(hbn_isp_module_ctrl_t) == 8, "Qualified V0 payload is 8 bytes");
_Static_assert(sizeof(x5w_module_control_message) == 24, "Qualified request is 24 bytes");

static int x5w_module_control_initialized_get(hbn_vnode_handle_t node, hbn_isp_module_ctrl_t *out)
{
    if (!out) return -EINVAL;
    const uint32_t sentinels[2] = {UINT32_C(0xa5a5a5a5), UINT32_C(0x5a5a5a5a)};
    int32_t req_id = _isp_find_id_by_datatype("hbn_isp_module_ctrl_t");
    if (req_id < 0 || req_id >= 13) return X5W_UNSUPPORTED;
    /* Cold offline nodes sometimes acknowledge a GET without filling its
     * payload. Requalify a complete pair, bounded to three attempts. Never
     * retry a write or accept the unfilled payload as configuration. */
    for (int attempt = 0; attempt < 3; ++attempt) {
        uint32_t masks[2] = {0};
        int unfilled = 0;
        for (int i = 0; i < 2; ++i) {
            x5w_module_control_message message = {0};
            message.req_id = req_id;
            message.req_size = sizeof(message);
            message.req_status = -1;
            message.payload_size = sizeof(message.attr);
            message.attr.version = HBN_ISP_MODULE_V0;
            message.attr.module.u32Key = sentinels[i];
            /* Observed SDK ctrl_id_request_msg=255, HB_ISP_GET_CTRL=1. */
            int ret = hbn_isp_ctrl(node, &message, 255, 1);
            if (ret < 0) return ret;
            int header_valid = message.req_status == 0 && message.req_id == req_id && message.req_size == sizeof(message) &&
                message.payload_size == sizeof(message.attr) && message.attr.version == HBN_ISP_MODULE_V0;
            if (header_valid && message.attr.module.u32Key == sentinels[i]) {
                fprintf(stderr, "x5w_module_control_reply_unfilled attempt=%d pass=%d\n", attempt, i);
                unfilled = 1;
                break;
            }
            if (!header_valid ||
                message.attr.module.u32Key > UINT32_C(0x3fff)) {
                /* Numeric protocol evidence only; preserve the strict rejection. */
                fprintf(stderr, "x5w_module_control_reply_invalid pass=%d status=%d request=%d expected_request=%d request_size=%u payload_size=%u version=%d mask=0x%08x\n",
                    i, message.req_status, message.req_id, req_id, (unsigned)message.req_size,
                    (unsigned)message.payload_size, (int)message.attr.version, (unsigned)message.attr.module.u32Key);
                return -EBADMSG;
            }
            masks[i] = message.attr.module.u32Key;
        }
        if (unfilled) {
            if (attempt == 2) return -EBADMSG;
            if (poll(NULL, 0, 10) < 0) return -errno;
            continue;
        }
        if (masks[0] != masks[1]) {
            fprintf(stderr, "x5w_module_control_reply_unstable first_mask=0x%08x second_mask=0x%08x\n",
                (unsigned)masks[0], (unsigned)masks[1]);
            return -EBADMSG;
        }
        memset(out, 0, sizeof(*out));
        out->version = HBN_ISP_MODULE_V0;
        out->module.u32Key = masks[0];
        return 0;
    }
    return -EBADMSG;
}
#define X5W_MODULE_CONTROL_GET x5w_module_control_initialized_get
#else
#define X5W_MODULE_CONTROL_GET hbn_isp_get_module_control
#endif
