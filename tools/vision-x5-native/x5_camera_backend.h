/* SPDX-License-Identifier: Apache-2.0 */
#ifndef VISION_X5_CAMERA_BACKEND_H
#define VISION_X5_CAMERA_BACKEND_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ABI 1/2: these fixed-width fields are also consumed by Python ctypes. */
typedef struct x5w_frame_info {
    uint32_t width, height, stride_y, stride_uv, size_y, size_uv;
    uint32_t bit_depth, bayer, packing, alignment;
    uint64_t timestamp_ns, frame_id;
} x5w_frame_info;

enum x5w_bayer { X5W_RGGB, X5W_BGGR, X5W_GRBG, X5W_GBRG };
enum x5w_packing { X5W_RAW16, X5W_MIPI_RAW10, X5W_MIPI_RAW12, X5W_NV12 };
enum x5w_alignment { X5W_RIGHT, X5W_LEFT };
enum x5w_control {
    X5W_AUTO_EXPOSURE, X5W_EXPOSURE_US, X5W_GAIN, X5W_AUTO_WHITE_BALANCE,
    X5W_RED_GAIN, X5W_BLUE_GAIN, X5W_BRIGHTNESS, X5W_CONTRAST,
    X5W_SATURATION, X5W_HUE,
    X5W_AUTO_COLOR_PROCESSING /* Appended: existing ABI control IDs stay fixed. */
};

/* 0 succeeds; -95 is an unsupported capability. Other errors retain the SDK
 * return code or use negative errno. No return value implies hardware readiness.
 * A non-NULL context returned on a failed open still needs x5w_close: teardown
 * may itself have failed and must remain retryable. Callers serialize ownership
 * and must not reuse a context after a successful close. */
uint32_t x5w_abi_version(void);
int x5w_config_supported(const char *sensor_config_name, int csi_port);
int x5w_open(const char *sensor_config_name, int csi_port, void **ctx);
/* Optional ABI-2 extension. Policy 1 is a separately qualified IMX415 4-lane
 * host-2 LP11 stop-check compatibility profile. It never selects a clock table
 * or loads a sensor library; the operator must bind and verify that separately.
 * Policy 0 preserves the original open behavior. No arbitrary register writes. */
int x5w_open_with_receiver_policy(const char *sensor_config_name, int csi_port,
                                 int receiver_policy, void **ctx);
/* Optional ABI-2 RAW profile: 1 = reviewed IMX415 host-2 linear RAW10,
 * uninjected photosites, SDK timestamp identity, driver-declared GBRG. The
 * caller must bind the exact driver/native bytes and retain that provenance.
 * A different SDK-reported Bayer pattern is an error, never overridden.
 * Profile 2 additionally requires independently retained on/off/on capture
 * evidence and hash-bound native/sensor/libvpf/kernel dependencies. It requires
 * the qualified untouched VIN getter stub and checks zero frame-ID, actual
 * timestamp and right-aligned RAW10 on every frame. raw_profile_get returns 2
 * for this external qualification, not a VIN configuration readback. */
int x5w_open_with_raw_profile(const char *sensor_config_name, int csi_port,
                            int receiver_policy, int raw_profile, void **ctx);
int x5w_raw_profile_get(void *ctx);
int x5w_start(void *ctx);
int x5w_stop(void *ctx);
int x5w_close(void *ctx);
int x5w_frame(void *ctx, int raw, unsigned char *buffer, size_t cap,
              x5w_frame_info *info);
int x5w_control_get(void *ctx, int key, double *value, double *min, double *max,
                    double *step, int *writable, int *active);
int x5w_control_set(void *ctx, int key, double value);

/* ABI 2 adds compiler-described ISP modules and true SDK RAW replay. */
size_t x5w_module_size(int module);
const char *x5w_module_name(int module);
int x5w_module_writable(int module);
int x5w_module_get(void *ctx, int module, void *out, size_t cap);
int x5w_module_set(void *ctx, int module, const void *data, size_t n);
int x5w_module_normalize(int module, void *data, size_t n);
int x5w_module_field_count(int module);
int x5w_module_field_info(int module, int index, char *name, size_t namecap,
    size_t *offset, int *type, size_t *count, double *min, double *max, int *editable);
int x5w_awb_limits_set(void *ctx, double min, double max);
int x5w_control_quantize(void *ctx, int key, double input, double *out);
/* Optional ABI-2 extension: actual SDK line period, in microseconds. */
int x5w_exposure_line_period_us(void *ctx, double *out);
int x5w_tuning_load(void *ctx, const char *absolute_private_json);
int x5w_replay(void *ctx, const unsigned char *raw, size_t n,
    int width, int height, int bit_depth, int bayer, int stride,
    unsigned char *out, size_t cap, x5w_frame_info *info);
int x5w_replay_cleanup(void *ctx);
typedef struct x5w_replay_mapping {
    uint32_t version, module_mask, capture_metadata_fields, capture_metadata_modules;
    double capture_exposure_us, virtual_exposure_us;
} x5w_replay_mapping;

/* Optional ABI-2 extension for the qualified X5/IMX415 offline feedback graph.
 * library_json is a private daemon-created file containing its bound complete
 * source effect library. module_mask selects actual readable configuration
 * modules 0..26, including exposure/AWB/CPROC. Processing settings are transferred
 * and checked with independent getters before and after the reported output.
 * Capture exposure is already encoded in RAW: its virtual driver line-time
 * mapping is returned separately, never presented as the real capture exposure.
 * The physical VIN
 * graph is paused and retained; no unbind/rebind or test-pattern source is used.
 * Failed cleanup retains all ownership behind x5w_replay_cleanup/stop/close. */
int x5w_replay_offline(void *ctx, const unsigned char *raw, size_t n,
    int width, int height, int bit_depth, int bayer, int stride,
    const char *library_json, uint32_t module_mask,
    unsigned char *out, size_t cap, x5w_frame_info *info, x5w_replay_mapping *mapping);

#ifdef __cplusplus
}
#endif
#endif
