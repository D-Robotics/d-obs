# 插件连接自检的成功条件修复

2026-11-02。证据：`.codex/artifacts/plugin-doctor-20261102/`。上一目标轮属于实际源码／SDK／网页进展；本轮继续修复连接验收误报，整体仍未完成。

## 缺陷与修复

原 `mcp/setup.mjs doctor` 只要求运行状态工具返回 content 数组，空数组、普通文本、错误业务契约或正文 ok:false 都可能得到 connected。缺少运行状态工具时原先返回 tools_available 并退出0，与文档成功退出码的承诺不一致。原测试甚至使用非JSON文本模拟成功。

现在通过实际 stdio 桥读取工具目录，再调用只读 runtime_status，要求成功的MCP结果、一段有效JSON、匹配 `rdk.vision-workshop.v1` 契约，以及模型启用布尔值、AI available/unavailable 声明和适配器数组。平台包装另须外层成功及2xx状态。

空／格式错误／失败／不匹配回执返回 `camera_setup_runtime_invalid` 或 `camera_setup_runtime_unavailable`；缺少工具返回 `camera_setup_runtime_tool_missing`，CLI退出1。输出只汇总契约、模型配置、AI能力声明和登记适配器数，不回显私有正文、路径、设备地址或凭据。

新增preview工具链，分别要求start、frame、stop；所有缺失链均给出缺少的工具名。`chainVerification=tool-directory-only` 表示只检查目录；hardware仍为unverified。未启用模型或未登记设备的正常平台仍可连接成功，汇总明确显示相应状态。

连接成功不能证明相机在线、物理RAW／ISP已资格、模型本轮推理成功或画质通过。未修改身份、权限、代理设置或SDK准入。

## 验证

| 检查 | 结果 |
|---|---|
| 新回归在改前执行 | 复现空内容等错误成功条件、缺少工具仍成功、preview链不存在；保留before-fix-tests.log。 |
| bridge/setup全套 | 52通过、0跳过；实际stdio+HTTP覆盖平台包装、直接契约、错误正文、CLI退出码及私有内容不回显。 |
| 相关打包门禁 | 6通过、0跳过；含移动安装、完整清单与公开提交包约束。 |
| 四个新候选ZIP | CRC和SHA全部通过，未发布。 |
| 源码与安装副本→实际平台 | 均connected、runtime=validated，50工具、8链目录齐备。模型配置已启用、AI声明available、适配器1、hardware=unverified；没有调用模型。 |
| 安装CLI→隔离故障服务 | 空回执／错误契约／缺少工具均退出1、stdout空、stderr为对应JSON诊断；私有测试配置字节不变。 |

实际平台自检只调用目录和runtime_status，没有相机写入或新增设备记录。保留19个实验、无活动AI；功能实验设备记录115条、历史原恢复实验138条。板端账本仍为restored、cleanupRequired=false，仅一个UID1000正常systemd owner。

安装77文件全部校验，仅同步mcp/bridge.mjs、mcp/setup.mjs、README.md、skills/rdk-camera-workshop/references/host-connection.md及清单；其余字节保持。候选中另一个SKILL文案差异仍未混入。当前安装清单SHA256：`c8b3983a64d7164b716c1227b1a89448f2254a0e6cc54f79271cf4da15880600`。

源码逐文件哈希、安装范围、真实与故障回执见validation-summary.json、installed-sync.json、installed-doctor.json、installed-negative.json。这是安装文件与新进程自检的验收；Qoder原生Agent认证／工具装配仍需单独通过。没有发布生产或市场，没有改变板端源码、效果库及标定绑定。
