#include <assert.h>
#include <stdlib.h>
#include "../x5_factory_profiles.c"
int main(void)
{
    assert(x5w_factory_profiles_abi_version() == 1);
    assert(x5w_factory_dpcc_size() == sizeof(hbn_isp_dpcc_attr_t));
    _Alignas(hbn_isp_dpcc_attr_t) unsigned char raw[sizeof(hbn_isp_dpcc_attr_t)]; memset(raw, 0xa5, sizeof(raw));
    assert(x5w_factory_dpcc_init_auto(raw, sizeof(raw)-1) == -EINVAL && raw[0] == 0xa5);
    assert(x5w_factory_dpcc_init_auto(NULL, sizeof(raw)) == -EINVAL);
    assert(x5w_factory_dpcc_init_auto(raw, sizeof(raw)) == 0);
    hbn_isp_dpcc_attr_t *attr = (void *)raw;
    assert(attr->mode == HBN_ISP_MODE_AUTO);
    assert(attr->manual_attr.bpt_enable == 0 && attr->auto_attr.auto_level == 0);
    unsigned char used[sizeof(raw)]; memset(used, 0, sizeof(used));
    for (size_t i = 0; i < x5w_factory_dpcc_field_count(); ++i) {
        char name[100]; size_t offset, count; int type;
        assert(x5w_factory_dpcc_field(i, name, sizeof(name), &offset, &type, &count) == 0);
        size_t scalar = type == 2 ? sizeof(float32_t) : type == 3 ? sizeof(uint16_t) : sizeof(uint8_t);
        assert(offset >= sizeof(attr->mode) && count && offset+count*scalar <= sizeof(raw));
        for (size_t byte=offset; byte<offset+count*scalar; ++byte) { assert(!used[byte]); used[byte]=1; }
        assert(x5w_factory_dpcc_field(i, name, 1, &offset, &type, &count) == -ENOSPC);
    }
    char name[100]; size_t offset, count; int type;
    assert(x5w_factory_dpcc_field(100, name, sizeof(name), &offset, &type, &count) == -EINVAL);
    return 0;
}
