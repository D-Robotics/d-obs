#include <assert.h>
#include <errno.h>
#include <stdint.h>
#include <string.h>
#include <hbn_isp_api.h>
#define X5W_UNSUPPORTED (-95)
#ifndef X5W_MODULE_CONTROL_INITIALIZED_V0
#define X5W_MODULE_CONTROL_INITIALIZED_V0
#endif
#include "../x5_isp_module_control.inc.c"
static int behavior, calls, request_id = 9;
int32_t _isp_find_id_by_datatype(char *name)
{
    assert(!strcmp(name, "hbn_isp_module_ctrl_t")); return request_id;
}
int32_t hbn_isp_ctrl(hbn_vnode_handle_t node, void *data, int32_t id, int32_t type)
{
    (void)node;
    x5w_module_control_message *m = data;
    assert(id == 255 && type == 1 && m->req_id == 9);
    assert(m->req_size == 24 && m->payload_size == 8 && m->req_status == -1);
    assert(m->attr.version == HBN_ISP_MODULE_V0);
    ++calls;
    if (behavior == 1) return -12;
    m->req_status = behavior == 2 ? 1 : 0;
    if (behavior != 3 && !(behavior == 8 && calls == 2) && !(behavior == 9 && calls % 2 == 0))
        m->attr.module.u32Key = behavior == 4 ? 0xffff : behavior == 5 ? (uint32_t)calls : 0x3ffe;
    if (behavior == 6) m->payload_size = 0;
    if (behavior == 7) m->attr.version = HBN_ISP_MODULE_V1;
    return 0;
}
int main(void)
{
    hbn_isp_module_ctrl_t value = {0};
    assert(x5w_module_control_initialized_get(1, NULL) == -EINVAL);
    assert(x5w_module_control_initialized_get(1, &value) == 0);
    assert(calls == 2 && value.version == HBN_ISP_MODULE_V0 && value.module.u32Key == 0x3ffe);
    for (behavior = 1; behavior <= 7; ++behavior) {
        calls = 0;
        value.version = HBN_ISP_MODULE_V1; value.module.u32Key = 0x12345678;
        assert(x5w_module_control_initialized_get(1, &value) < 0);
        assert(value.version == HBN_ISP_MODULE_V1 && value.module.u32Key == 0x12345678);
        if (behavior == 3) assert(calls == 3); /* Permanent empty success stays bounded. */
    }
    behavior = 8; calls = 0;
    assert(x5w_module_control_initialized_get(1, &value) == 0);
    assert(calls == 4 && value.version == HBN_ISP_MODULE_V0 && value.module.u32Key == 0x3ffe);
    behavior = 9; calls = 0;
    assert(x5w_module_control_initialized_get(1, &value) == -EBADMSG);
    assert(calls == 6); /* Each first fill alone is insufficient. */
    request_id = 13;
    assert(x5w_module_control_initialized_get(1, &value) == -95);
    return 0;
}
