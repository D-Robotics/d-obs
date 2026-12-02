# X5 native Camera / VIN / ISP backend

This library implements ABI 2 (with the ABI 1 frame layout) consumed by `tools/vision-x5-camera.py` using real
X5 HBN SDK calls. On 2026-10-15 it compiled and linked on an RDKOS 3.5.0 X5 with
multimedia 3.0.5 / multimedia-dev 3.0.4 and loaded the installed HBN libraries.
The first upgraded-image attempt had no I²C response and attachment returned
`-207` (`HB_CAM_I2C_WRITE_FAIL` in its installed header). A later retry on the
same day recovered sensor response and captured real 3840 × 2160 NV12 frames,
including 95 successive successful acquisitions with increasing SDK identities.
A temporary preview subsequently completed 505 images, but another run failed
with SDK `-43`; sustained operation remains unqualified. No ISP setters ran in
these retries. Compile/link, captures and isolated SDK tests do not establish
image quality, ISP calibration, control restoration or adapter readiness.

The only accepted profiles are `imx415-30fps-2lane` and `imx415-30fps-4lane`,
3840 × 2160, linear RAW10 with a nominal 30 fps declaration, I²C address `0x1a`, CSI receiver 0 or 2.
Matching a name/port checks the library's reviewed configuration whitelist; it
does not detect a module or establish which lane configuration a vendor module
needs. The operator must confirm the physical port, cable and selected mode.

An optional ABI-2 extension, `x5w_open_with_receiver_policy`, accepts policy 0
(original behavior) or policy 1 (IMX415 4-lane, host 2 only). Policy 1 sets the
reviewed RX stop-check mask `0x60`, `need_stop_check=1`,
`stop_check_instart=1`, and settle 0. It rejects a configured pattern generator
or `nocheck`, and does not change the shared VP configuration. The Python
operator policy additionally requires the active sensor-driver SHA-256 and
bounded RX safety settings (`nocheck=0`, `notimeout=0`, `wait_ms=3000`).
Missing optional symbols fail closed; the original API does not select this
profile automatically. This is a receiver compatibility setting, not a clock
frequency selector or proof of physical INCK.

The matching driver must be independently supplied and qualified. On the
2026-10-19 pinned X5, the original driver produced about 46.435 fps despite its
30 fps declaration. A separately reviewed driver in a private mount namespace,
combined with policy 1, produced about 30 fps through this public backend.
Gamma A/B/A, actual current-curve readback, restoration and original-pipeline
reopen were checked separately. This does not qualify arbitrary modules, clock
tables, exposure duration, image quality or persistent installation.

## Build prerequisites

Use the board's matching X5 headers and shared libraries. System image version
3.5 and SDK documentation version 2.0.0 are different version identifiers; no
compatibility is inferred between them. Record the system packages, HBN/libcam
versions, sensor driver and tuning revision before qualifying a build.

The inspected RDKOS 3.1.1 board has multimedia/dev packages
`3.0.2-20250110154647`. Its older `hbn_isp_api.h` lacks the typed CPROC, EE,
2DNR/3DNR APIs and its VP layout lacks `vin_attr_ex`; this ABI 2 backend cannot
compile against those headers. Successful capture through that board's official
`libsrcampy` does not qualify this backend. `check-sdk` compiles the complete
binding before a build or isolated test and reports `unsupported_sdk` for an
incompatible SDK; there are no fabricated types, fallback setters or automatic
system upgrades. A temporary diagnostic/preload bridge is not a platform adapter.

The library links the two reviewed VP sensor configuration translation
units and includes `vp_sensors.h`. When the installed profiles provide
`imx415/imx415_common.c` and its matching header, the build also checks and links
that exact sensor-specific chip-ID callback. Its POSIX declarations are enabled
only for that external translation unit; `-Werror` remains enabled. Legacy
profiles without this optional file keep the two-source build. It does not compile `vp_sensors.c`, which has
generic detection, GPIO and clock operations. No initialization register table,
vendor driver, firmware or tuning JSON is vendored here. Use matching files from
your installed platform samples or the reviewed official `x5-hobot-spdev` tree.
Actual sample-directory locations vary; pass `VP_SENSOR_DIR` explicitly if the
default does not contain the files.

The reviewed VP configs use `calib_lname="disable"`. In the cited **SDK 2.0.0**
Camera API and ISP sample this string selects the default
`<sensor_name>_tuning.json`; it is not documented there as disabling the ISP.
For name `imx415` the documented default directory/file is
`/usr/hobot/lib/sensor/imx415_tuning.json`. Check its actual presence/hash,
matching SDK schema and independent module mode/getters on the board. This
version-specific convention is not a compatibility claim for RDKOS 3.5.

```sh
make VP_SENSOR_DIR=/path/to/official/vp_sensors \
  SDK_INCLUDE=/usr/include SDK_LIBDIR=/usr/hobot/lib
```

`SDK_LIBS=-lvpf -lcam -lhbmem` follows the SDK libraries used by official VP
samples. `SDK_LIBDIR` defaults to `/usr/hobot/lib`, where the inspected board's
HBN `libvpf.so.1` and `libcam.so.1` reside; `/usr/lib/libvpf.so` on that board is
a different library. Override `SDK_LIBDIR` for a matching sysroot or installation.
Linking uses `--no-undefined`, so missing or incompatible symbols fail
the build. For a cross build, provide the matching ARM64 compiler/sysroot in
`CC`, `CPPFLAGS`, and `LDFLAGS`; do not link macOS libraries into a board artifact.
The result is `build/libvision_x5_native.so`. The Makefile does not deploy it,
install dependencies, probe devices or execute the pipeline.

### Optional initialized module-control getter

The qualified multimedia 3.0.5 / dev 3.0.4 SDK's vendor
`hbn_isp_get_module_control` was observed to send an uninitialized V0/V1
selector and payload. Its successful return can therefore contain invalid
module flags. For an independently checked matching SDK only, build with
`MODULE_CONTROL_GETTER=initialized-v0`. This selects an initialized typed
request through the SDK's message API, checks two differently seeded replies,
and rejects unknown bits, inconsistent replies or changed message layouts.
The generic build continues to use the vendor getter. The SDK's internal
message ABI is version specific; qualify the actual libvpf and resulting
native-library hashes before installing this optional build.

The qualified getter retries only a success reply with valid headers whose
payload is still the exact request sentinel. Each of at most three attempts
requires a fresh pair of complete, equal replies; waits total at most 20 ms.
Malformed, out-of-range or inconsistent replies still fail immediately. This
does not retry writes or certify an unsupported SDK message ABI.

`make module-control-getter-test` checks the request and failure handling
against the real SDK headers without opening a camera; `make test` includes
this check. Functional hardware qualification still requires actual writes,
independent getters, fresh frames, complete restoration and pipeline reopen.
A prior journal captured with the broken getter must remain fenced: retain its
private bytes, recover an independently archived known original explicitly,
and commit restored only after exact readback and a fresh frame. Never adopt
the currently observed values as an original just to clear a recovery error.

`diagnostics/qualify_calibration.py --camera-script <installed-script>
--config <private-config> --output <new-private-directory>` performs exclusive
AWB quantization, LSC and CCM transport probes, with finally restoration.
Run as the normal daemon account with the daemon stopped and a supervisor
responsible for restart. Optional `--raw-regression` also checks eight actual
4K RAW10 frames. These probes use ordinary scenes and test parameters, not
computed calibrations; they never establish optical calibration or IQ.

For normal board operation, render a system unit with
`python3 tools/vision-camera-systemd.py --user <normal-account> --camera-script
<absolute-installed-script> --config <absolute-private-config>` from the plugin
root. This command only prints the unit; review it and validate it with the
board's `systemd-analyze verify` before privileged installation. The account's
primary group must have the same name. Keep the existing private config (0600),
SDK qualifications and native library unchanged. The daemon prepares its own
hash-bound GPIO preload from that config; do not inherit an SSH session's
loader, D-Bus or credentials environment.

Only hand over an idle, verified sole camera owner, with no AI run or write in
progress and no unresolved recovery. Install the reviewed unit as
`rdk-camera-workshop.service`, stop that exact old PID gracefully, then start
the service and check authenticated health, UID, cgroup, SDK readback and a new
frame before enabling it. Retain the old launch argv/environment privately in
memory for rollback if handoff fails. Never run a second camera owner.
The unit restarts abnormal exits with a delay and a bounded start limit; this
does not replay any ISP write or clear a recovery journal. `systemctl stop
rdk-camera-workshop` intentionally stops it without automatic restart. For
exclusive diagnostics, stop the unit first and restart it in final cleanup.
An active service alone does not establish SDK, image quality, physical reboot
or USB reconnect acceptance. If it reaches the start limit, inspect its journal
and recovery evidence before `systemctl reset-failed` and an explicit start.

Normal NV12 images can retain queued old frames while a client pauses or PNG
encoding runs. Startup discards alone do not cover subsequent images. An
optional private `previewQueueDrainProfile` with kind
`imx415-host2-nv12-six-buffer-discard-v1` binds `sdkVersion`, `cameraMode`,
`sensorConfig`, `csiPort`, `nativeSha256`, `libvpfSha256`, `driverSha256`,
`discardFrames:5` and `evidenceRef`. It is restricted to the qualified IMX415
host-2 four-lane pipeline, requires explicit NV12 timestamp evidence, and checks
the actual fixed binary paths before loading the SDK. This is separate from
startup `discardFrames` and does not qualify a different SDK or buffer count.
Each normal `preview_frame`/`capture_frame` then validates and discards five
frames before acquiring the image, using the same SDK owner and control fence.
The `evidence.queueDrain` receipt binds the policy hash and actual configured
discard count. It is a bounded queue action, not a claim of physical exposure
time, display latency, full-rate preview or IQ. BPU preview has a separate path.

Normal image capture reads the complete ISP configuration before acquiring the
image and again immediately afterwards. A mismatch rejects the image before
encoding. The verified post-capture snapshot supplies its tuning hash; PNG work
must not replace that hash with a later SDK state. There are two full readbacks,
not two post-capture comparisons followed by a third read after encoding.

The optional NumPy converter processes bounded 32-row bands with the same exact
integer colour calculation and PNG Sub bytes as the portable path. Normal
archives retain compression level 6; ordinary preview uses level 1, preserving
the full dimensions and decoded RGB. If a fast PNG exceeds the existing 16MiB
limit, it re-encodes the same captured bytes at level 6, then enforces the limit;
it never captures a different frame or changes image dimensions to fit.
`evidence.encoding` records the level and same-frame fallback. No new dependency
is required; the existing portable converter remains available without NumPy.

```sh
make syntax-check VP_SENSOR_DIR=/path/to/official/vp_sensors \
  SDK_INCLUDE=/path/to/matching/sdk/include
make test VP_SENSOR_DIR=/path/to/official/vp_sensors \
  SDK_INCLUDE=/path/to/matching/sdk/include
```

The three backend/modules/replay tests use actual SDK headers and sensor configurations with isolated
function replacements. It verifies ownership/error handling and control/frame/replay and independent module snapshot
semantics without opening a board or registering a fake adapter.

## Implemented scope and runtime evidence

- `x5w_open` clones the official configuration per session, creates Camera, VIN
  and ISP, sets buffer attributes, and adds both nodes to an HBN flow. VIN DDR
  channel 0 binds to offline ISP input 0. No shared static config is mutated.
  MCLK enablement follows a read of the selected host's device-tree pinctrl;
  absence retains the official external-oscillator behavior.
- CSI host selection changes `vin_attr.cim_attr.mipi_rx` only. The profile's
  `mipi_cfg.rx_attr.phy` is the DPHY/CPHY protocol type (0/1), so host 2 must not
  be written there. The isolated regression checks the actual arguments passed
  to Camera and VIN separately for both profiles and hosts 0/2.
- `x5w_start` attaches the camera, binds the actual VIN/ISP nodes, then starts
  the flow. `stop` unbinds those same nodes and detaches the camera. A failed
  start requires stop before a retry. Close stops first and destroys the actual
  resources; a teardown failure retains the context for retry. SDK node close
  and flow destroy return `void`, so the API cannot verify their own return code.
  Attach, bind, start, stop, unbind and detach failures report the SDK stage and
  original return code on stderr. A stop/close failure retains context ownership;
  the caller must inspect the failure and recover before retrying. It is not a
  successful release, a service restart or permission to reload a scene blindly.
- Frame acquisition uses `hbn_vnode_getframe_cond` on VIN for RAW and
  `hbn_vnode_getframe` on ISP for NV12. Cache invalidation precedes copying.
  Every acquired SDK frame is released even when layout validation or copying
  fails. A release error fails the capture and clears the output metadata.
- RAW is unpacked 10-bit data in 16-bit little-endian samples, preserving the
  real SDK stride. Bayer must be returned by the running camera's
  `hbn_camera_get_sns_info(CAMERA_SENSOR_PARAM)` as one of four known patterns.
  No Bayer pattern is inferred from a product name. Alignment must be uniquely
  consistent with the actual sample bits. Ambiguous black/low-information data,
  missing Bayer metadata or unrecognized layouts return unsupported. This is
  a constrained RAW layout check, not optical Bayer calibration.
- NV12 requires actual SDK Y and UV planes and copies their real row stride
  without padding guesses. ABI metadata includes sensor frame ID and the SDK
  `timeval` converted to nanoseconds. A zero timestamp means unavailable; no
  host timestamp is substituted. Raw `timestamps` units are not guessed.
- Controls 6–9 use `hbn_isp_get_cproc_attr` / `hbn_isp_set_cproc_attr` for
  brightness, contrast, saturation and hue. SDK MANUAL mode is required for
  direct numeric control writing. AUTO numeric values remain inactive. The
  separate v2 typed module API supports explicit mode/config edits and restoration
  from a genuine SDK snapshot; it never infers an arbitrary SDK JSON schema.
- Optional control 10, `autoColorProcessing`, explicitly selects CPROC AUTO or
  MANUAL. MANUAL is seeded from the actual getter's bounded colour values.
  Selected-mode readback remains strict. The legacy `color_process` getter
  observes this same state; its complete inline fields are represented as
  read-only snapshot fields so that a CPROC write can be independently archived.
- Bounds follow the public CPROC header: brightness `[-127,127]`, hue
  `[-90,90]`, contrast/saturation `[0,(double)1.999f]`. Float getters are promoted
  to double exactly; setters quantize once to the SDK float and read back all
  four manual fields plus mode. `step=0` denotes a continuous float control.
  Restoration uses the same setters with a saved actual getter baseline.
- Controls 0–5 bind real AE/AWB getters and setters. AE time and analog gain
  limits are observed SDK getter ranges; missing ranges keep numeric controls
  unavailable. Exposure is encoded as f32 seconds and exposed in microseconds,
  with `x5w_control_quantize` preserving the actual SDK representation. When the
  actual SDK line-rate getter succeeds, the optional
  `x5w_exposure_line_period_us` extension reports its float line period and
  controls include `nativeLinePeriodUs`. Quantization uses the float product of
  whole lines before dispatch; the independent getter and hash stay unchanged.
  No artificial double-precision `min+n*step` grid is imposed on those floats.
  AWB red/blue gains
  need an explicit positive finite private operator interval set with
  `x5w_awb_limits_set`; that interval is host policy, not a claimed sensor limit.

For engineering mode qualification, `diagnostics/qualify_modes.c` owns one
pipeline and exercises typed sentinel getters, AUTO/MANUAL transitions, actual
SDK frames, normalized original restoration and stop/close. Compile it against
the same SDK and sensor sources as this library, then pass the reviewed profile
and CSI port. Stop every other camera consumer first. It does not install
qualification flags; retain its exit status and bind observations to SDK,
driver, source and binary hashes before configuring private evidence. This
diagnostic does not establish RAW support or image quality.
- `x5_isp_modules.inc.c` binds 34 real typed API families: 27 getter/setter
  attribute modules and 7 read-only sensor/statistics observations. Snapshots
  include AE/AWB, CPROC, module control, LSC/CCM/GC, NR/WDR/demosaic/EE/DPCC,
  exposure tables/ROI, public calibration data and additional AF/histogram/RGBIR
  attributes. Actual getter failures remain failures or unavailable modules.
- `x5w_module_field_info` gives compiler `offsetof`, storage type and array count.
  Known SDK bounds are explicit; unknown bounds are NaN/read-only. A separate
  private operator policy may qualify an otherwise unbounded numeric field.
  All writable structures were inspected and contain inline values/arrays only,
  with no pointer or callback fields. Opaque native data must come from real SDK
  getters/protected private snapshots, never unsigned client bytes. The public
  client uses only a server-generated opaque 128bit snapshot ID; the Python owner
  validates file owner/mode/no-symlink and compiled layout/profile identity.
- Normalization clears compiler padding via semantic member coverage, documented
  getter-only/reserved data and AUTO current output. Mode remains strictly
  compared. The verified scope is the SDK-readable selected-mode configuration;
  inactive attributes, AUTO statistics and unexposed effect JSON parameters are
  not promoted to complete parameter readback. A setter is followed by a new
  independent getter; ignored writes, getter errors and mode mismatch fail.
- SDK 2.0.0 documentation says AE/HDR/AWB getter mode is temporarily unavailable.
  The daemon requires explicit `modeReadbackEvidence` qualifications for
  `exposure`, `awb` and `hdr_exposure` before exposing their mode writes;
  AE/WB numeric controls remain read-only without the corresponding evidence.
  A private bounds policy cannot bypass mode qualification.
  The C binding rejects a mismatching mode. Merely compiling an enum field or a
  matching fixture does not establish trustworthy mode readback on the board.
- `x5w_tuning_load` binds the real `hbn_camera_switch_scence` API to a private
  absolute JSON filename, then calls the public module getters (AE/AWB/control/
  CPROC are required). Python archives the actual snapshots separately. An
  archived filename/SHA describes the declared input, not proof of each JSON
  field's effective value. Original effect-library template restoration and
  public module readback are separate evidence; BLC and other unexposed fields
  have no invented getter. Their full readback remains unverified.
- CPU BLC/LSC/CCM/AWB task outputs are SDK-neutral computations. Private SDK
  bindings provide the exact field order, units/encoding, geometry and limits
  before a setter or library load is attempted. A missing binding fails closed.
  Recorded input conditions and successful calculations do not prove physically
  acquired calibration data or optical quality.
- `x5_isp_replay.inc.c` implements true RAW DDR submission to the actual ISP node:
  stop/unbind live VIN, drain output, allocate and flush a real input, sendframe,
  verify submitted frame ID/time, acquire/copy/release output and restore live
  flow. AE/AWB must be manual. Submission timestamps come from the host and are
  not sensor exposure timestamps. Failed cleanup retains ownership and blocks
  new module/control/library writes; old/live frames cannot stand in for replay.
  This lifecycle is not qualified on the current multimedia 3.0.5 SDK: its
  `hbn_vflow_unbind_vnode` is a no-op, and rebinding fails. Do not advertise this
  path as available merely because it compiles. The installed official
  `sample_isp/isp_feedback` flow has separately produced real, identity-matched
  outputs from captured RAW using an unbound offline graph and virtual sensor
  metadata. The integrated `x5w_replay_offline` path below uses that independent
  graph, verifies library/tuning transfer and output identity, and restores the
  physical source. See the [native integration contract](../../docs/vision-workshop-x5-native.md).

`x5_camera_backend.h` is the canonical ABI layout. Return 0 means that the
specific SDK operation succeeded. `-95` means this adapter path is unsupported;
it may come from an adapter admission check or the SDK and does not by itself
prove a hardware limitation. The logged failure stage distinguishes them. Other SDK return
codes are preserved; local validation uses negative errno. If a failed open
returns a non-NULL context because cleanup failed, the caller must retain it
and retry close. A successful close invalidates the pointer. The caller must
serialize context ownership and prevent concurrent close/use.

`make diagnostics` builds the explicit engineering tools without running them.
`qualify_modes` exercises typed mode getters/setters and original restoration.
`inspect_raw_state 0` and `inspect_raw_state 1` observe the normal and explicit
uninjected profile respectively, with SDK VIN metadata and the first four words.
They require exclusive camera ownership: gracefully close the daemon, confirm
restoration first, then restart it as its original user with device groups and
verify a new frame afterward. Diagnostic observations never qualify RAW capture.
The optional `--read-sif2` reads fixed SIF2 MMIO through a read-only mapping and
requires the exact reviewed X5 driver/device-tree binding and root access. No
register writes are performed. These register values did not distinguish the
injection profiles in the current hardware test; do not infer injection state
from them. Profile 2 uses the separate retained functional qualification below;
see the [RAW integration contract](../../docs/vision-workshop-x5-native.md).

## Reviewed public sources

- [X5 HBN API](https://developer.d-robotics.cc/x5_sdk_doc_v2.0.0/multimedia_development/1-HBN_API_zh_CN.html),
  [Camera API](https://developer.d-robotics.cc/x5_sdk_doc_v2.0.0/multimedia_development/4-Camera_API_zh_CN.html),
  [VIN API](https://developer.d-robotics.cc/x5_sdk_doc_v2.0.0/multimedia_development/4-VIN_API_zh_CN.html),
  [ISP tuning API](https://developer.d-robotics.cc/x5_sdk_doc_v2.0.0/multimedia_development/5-ISP_Tune_API_zh_CN.html).
- [Actual X5 SDK headers](https://github.com/D-Robotics/x5-hobot-multimedia-dev/tree/f625c7fd28a3553f57524c2bc3721a42078af2b7/usr/include),
  revision `f625c7fd28a3553f57524c2bc3721a42078af2b7`.
- [VP sensor configurations](https://github.com/D-Robotics/x5-hobot-spdev/tree/506ec790a80c01ebe552929e6efb572d562b3b14/src/vp_sensors/imx415),
  [VIN/ISP/flow wrappers](https://github.com/D-Robotics/x5-hobot-spdev/tree/506ec790a80c01ebe552929e6efb572d562b3b14/src/vp_wrap/src),
  revision `506ec790a80c01ebe552929e6efb572d562b3b14`.
  Upstream configuration symbols retain their `3480` spelling although the
  configuration width is 3840.
- [IMX415 sensor driver](https://github.com/D-Robotics/x5-libcam-sensor/tree/8c4159238e5a0db768d273853e4dce0039522cba/imx415),
  revision `8c4159238e5a0db768d273853e4dce0039522cba`, reviewed as evidence only.
  It does not establish the version present on an unconnected board.

New source is Apache-2.0; the official VP wrappers/configurations are covered by
the upstream [Apache-2.0 license](https://github.com/D-Robotics/x5-hobot-spdev/blob/506ec790a80c01ebe552929e6efb572d562b3b14/LICENSE).
Installations must preserve their upstream notices. SDK headers/libraries and
sensor initialization tables are not redistributed by this backend.

The remaining qualification is compatibility on other SDK builds, private
JSON binding semantics and the actual camera/RAW/ISP/calibration/restore/quality
measurements. This source neither deploys the service nor marks a hardware
adapter ready.

## Qualified RAW and independent offline feedback

The optional `x5w_open_with_raw_profile` profile 1 still requires independent
VIN configuration getters. Profile 2 is a separate, explicit compatibility
contract for the reviewed host-2 IMX415 4-lane RAW10 stack. It requires retained
on/off/on injection observations and exact native, sensor-driver, libvpf and
kernel-driver SHA-256 bindings in the private daemon configuration. It checks
two sentinel patterns in the five required VIN fields to identify the known
unavailable getter; returning policy 2 never claims a configuration readback.
Each exported frame must have zero SDK frame ID, a real advancing SDK timeval,
right-aligned RAW10 samples and the reviewed geometry. A conflicting Bayer
report, changed dependency or changed getter fails. GBRG comes from the bound
sensor driver declaration; physical CFA calibration remains separate.

`make diagnostics` builds `qualify_raw` and the other explicit diagnostics; it
does not run them. `qualify_raw` must exclusively own the camera. It records
three fresh graphs with injection enabled, disabled, enabled, checks eight VIN
frames in each and eight actual NV12 frames in the disabled graph, then closes
every graph. Retain the real receipts and dependency identities before enabling
a profile. A build or isolated shim test is insufficient for admission.

The optional `x5w_replay_offline` uses a separate metadata-only dummy sensor
and an **unbound** VIN/ISP flow, following the matching SDK feedback sample. No
input scene pixels are generated. The physical graph is paused and retained,
so this path does not rely on the SDK's no-op `hbn_vflow_unbind_vnode`. The
source full effect library is loaded, an initial real RAW submission initializes
the SDK firmware, selected actual processing settings are transferred, and a
second warm-up precedes the reported third submission. Independent getters
check processing settings before and after that output. Output frame ID and
timeval must exactly echo the submitted identity; they are not sensor counters.

An archived RAW already contains its physical exposure. Capture AE/AWB must be
manual, and the archive must retain actual exposure/analog-gain readbacks.
Replay rejects a candidate that changes those physical capture settings before
applying it. Dummy integration time is mapped into its independently read line
limits and returned separately. Module 17 (sensor exposure scheduling) remains
capture metadata, not an offline image-processing setter. The full original
source settings are retained, restored and independently checked after resume.
The legacy `color_process` API is a dependent CPROC observation and is omitted
from the daemon's independent configuration scope; CPROC remains the canonical
control. The older broader snapshot layout is retained and rejected explicitly
by the narrower scope rather than silently rewritten.

Failed cleanup retains ownership behind `replay_cleanup`/stop/close, fences
new writes and never returns a successful image. The Python FFI regression and
native feedback shim cover provenance, delayed initialization, identity drift
and failures throughout graph creation, transfer, submission and recovery.
These checks and successful real same-RAW outputs do not certify image quality,
all unexposed effect-library fields, frame rate or other hardware versions.

## Qualified GPIO permission wait

On the reviewed SDK, sensor initialization exports GPIO351 and immediately
opens its direction/value attributes as the non-root camera owner. Real syscall
traces observed `EACCES` before udev granted the existing GPIO-group access; the
SDK's own roughly 100 ms loop can expire and report `SENSOR_POWERON_FAIL -217`.
`libvision_x5_gpio_permission_wait.so` is an optional compatibility component,
built by `make all` but activated only by the exact private
`gpioPermissionWait` policy `imx415-host2-gpio351-3000ms-v1`.

The daemon verifies the component and libcam SHA-256, re-executes once before
loading the SDK, and independently verifies the actual mapped component and its
budget-reset entry point. Unrelated preloads are rejected. No permission, UID,
GPIO write, SDK return value, ISP frame or file descriptor is fabricated or
changed: the component only waits and repeats real `O_WRONLY` opens that returned
`EACCES` on GPIO351's exact direction/value paths. All other opens are forwarded
unchanged. A shared monotonic 3 s allowance prevents the SDK's repeated open
calls from multiplying the delay. Actual successful access or an explicit new
start resets that allowance; the SDK retains its own short retry interval.
Permanent denial still fails. The isolated syscall test verifies delayed access,
persistent denial, errno, unchanged unrelated paths/modes and cumulative limits.

A failed start now discards the owned SDK camera object after confirmed stop,
so its failed sensor-initialization state is not reused by a later explicit
start. A failed close retains ownership and the cleanup fence. If settings were
outstanding, their durable original remains unconfirmed until explicit recovery.
Qualification receipts remain specific to the observed stack and pin mapping.

Captured exposure and gain metadata represent independent **SDK settings**
readbacks. Physical exposure timing, sensor clock and measured frame rate require
separate qualification; the current mode retains its fps-unqualified label.
The offline dummy integration-time mapping is not a physical re-exposure of the
archived RAW. Do not turn these API settings into calibrated timing or quality
measurements.

### Declared LSC processing preparation (matched SDK only)

An optional private `pipelinePreparation` uses schema
`rdk.x5-calibration-pipeline-preparation.v1` and kind
`dpcc-auto-factory-then-bypass-ge-dpcc`. Required fields are `codecLibrary`
(absolute owner-only library), `codecSha256`, `codecLayoutSha256`, `tableIndex`
and `evidenceRef`. It requires matching `sdkProfile`, `inputProfile`, and
`lscGeometryProfile` with `moduleControl={mask:48,value:0}`.

Build **only** the pure serializer and its layout test on the matching SDK:

```sh
make factory-profiles-test build/libvision_x5_factory_profiles.so
```

This library only serializes the archived ADPCC factory AUTO table into an
SDK-typed request. It makes no device calls and grants no hardware qualification.
Do not replace a qualified camera backend merely to build this component.
Its binary hash and canonical typed field-layout hash must match the private
binding. Probe declares only a canonical profile hash. Platform apply carries
that recent declaration as `options.pipelinePreparationSha256`; missing or stale
hashes fail before a setter. No processing profile is enabled by packaging.

The camera preserves its first original and recovery journal, applies DPCC AUTO
with strict complete active-field readback, verifies all other modules unchanged,
then obtains a fresh genuine SDK snapshot. The final LSC and GE/DPCC bypass are
applied from that snapshot, with independent readback and a new frame. The first
original remains available if a later stage fails. Existing AUTO mode skips the
factory setter. No fabricated snapshot, getter masking, or weaker comparison
is used. Real dark/flat/chart acceptance remains a separate requirement.

### CCM/AWB numerical stage preconditions

A private CCM/AWB binding may include `processingProfile` with schema
`rdk.x5-calibration-processing-profile.v1` and a `modules` object mapping known
SDK modules to exact field conditions. This requires both `inputProfile` and
`sdkProfile`. Scalar or small flat-array values must match the actual normalized
SDK snapshot before mapping. A large array may use `{count,sha256}` instead;
`count` must equal the SDK descriptor and the hash covers compact sorted JSON
of the actual numeric array. Unknown fields, malformed conditions and mismatched
states fail before a calibration setter. No mode is changed by these checks.

Use this to bind a CCM measurement to fixed WB, LSC and zero offsets, or AWB
to a declared color-processing stage. Effect-library identity separately binds
unexposed BLC input. The apply receipt retains `processingProfileSha256` and
`processingProfileVerification=matched_declared_sdk_processing_state`; neither
establishes physical chart provenance or colour quality. Conditions are private
operator configuration, not client-supplied device parameters.

The qualified CCM mode profile is `x5-hbn-ccm-manual-zero-v1`. On the matched
SDK, wire `configMode=0` selects engine MANUAL (1), while wire 1 selects AUTO (2).
AUTO can cache/read back a new manual matrix without using it. Never infer mode
from a successful coefficient getter. The optional `modeProfile` contains
`kind`, `evidenceRef`, `camDeviceSha256`, `camEngineSha256`, `algorithmSha256`, and
requires the SDK/input/processing profiles above. It checks the actual fixed
library paths and requires `module=ccm`, `field=manual_attr.cc_matrix`,
`modeField=configMode`, `modeValue=0` before any setter. Its receipt includes
`ccmModeVerification=matched_sdk_manual_zero_profile` and the profile hash.
Actual same-RAW response and restoration must still be tested separately.

The matched SDK AWB setter accepts manual channel gains from 1 through 3.996.
A gray solver returns relative gains, so a valid ratio may be below 1. The
optional `gainNormalization={kind:"x5-hbn-awb-minimum-unity-v1",evidenceRef:...}`
requires input/SDK/processing profiles and the hash-qualified Q10 floor encoder.
It applies a common factor `max(1,1/min(R,G,B))` before encoding; individual gains
are never clipped to force acceptance. Encoded values outside the qualified
range fail before a setter. Receipts retain original gains, normalized gains,
the common exposure factor and `brightnessVerification=unverified`. This factor
can raise brightness; verify exposure and clipping with real material separately.

### CCM coefficient precision profiles

The matched CCM algorithm converts float32 coefficients with the installed
`UtlFloatToFix_S0507`: signed 12-bit codes, 7 fractional bits, nearest rounding
with half steps away from zero after float32 arithmetic. The source ISPStudio
solver returns a 1/256 matrix with preserved row sums, so copying its floats
does not establish the final hardware matrix.

An optional private `coefficientQuantization` contains `kind`,
`libcommonSha256`, and `evidenceRef`; it also requires the existing input, SDK,
processing and manual-zero mode profiles, and row-major matrix order. Supported
kinds are `x5-hbn-ccm-s0507-nearest-away-v1` (the SDK's independent rounding) and
`x5-hbn-ccm-s0507-row-sum-v1` (preserve each nearest representable source row sum
with the least added squared coefficient error and deterministic index ties).
The row-sum policy uses only the input matrix, never train/held-out patch data.
All requests are aligned before the unchanged strict SDK setter/getter check.

Invalid coefficients, incompatible encoded range endpoints and an all-zero
encoded matrix fail before a setter. The matched algorithm skips an all-zero
matrix; a cached getter therefore cannot prove that zero coefficients activated.
The nominal algorithm bound is 15.992; endpoint requests whose nearest aligned
float exceeds that bound are rejected rather than clipped or silently changed.
Operator bounds still apply separately.

`ccmCoefficientEncoding` retains the original/encoded nine coefficients,
maximum coefficient error, requested/target/encoded row sums and integer-code
corrections. This is encoding evidence, not a colour-quality score. Validate
pixel response, neutral-axis behaviour, gamut/clipping and real held-out material
before declaring an optical or image-quality pass.
