# 当前 RAW 回放前置检查与实机复验

2026-11-02。证据目录：`.codex/artifacts/camera-current-qualification-20261102/`。
本轮使用真实X5／IMX415和已安装相机插件，未用合成RAW替代本节实采字节。
限于当前镜像、SDK和哈希绑定的functional-gbrg-v2配置；不证明物理CFA、完整配置getter、曝光物理时序或画质。

## 真实断点与平台修改

板端相机仍为sunrise的systemd进程PID3160177，NRestarts0。本轮未重启板卡或daemon，未修改板端脚本、native或私有绑定。
平台19个实验无活动AI任务。VIN配置getter仍为空实现，但已配置的限定功能资格支持真实RAW及离线反馈回放。
“getter为空”不能等同“完全无法采RAW／回放”；物理资格与画质仍需另验。

已安装桥在AUTO状态实际采到两张4K RAW，SDK时间戳递增，回执继续注明
`vinConfigurationReadback=unavailable_qualified_stub`、`physicalCfaCalibration=unverified`。
直接回放却失败于 `raw_replay_capture_metadata_required`：AUTO采集没有有效手动曝光／增益记录。
另一次只固定AE、未固定AWB的实机请求失败于 `raw_replay_manual_modes_required`。
平台原来将可预判的条件交给SDK，随后笼统记录为执行失败和unconfirmed。

现在对x5-hbn-isp-v2，在SDK前使用不可变RAW元数据与所选基线／候选检查：

- exposureUs和gain须为有限正数，不能给旧RAW补造采集参数；
- AE和AWB均须手动；
- 曝光／增益须与RAW记录精确一致，不加容差放宽原生检查。

缺条件返回409、明确修正说明和 `phase=raw_replay_preflight, writeOutcome=not_attempted`。
无SDK调用、不新增含糊设备记录。其它相机／格式维持原路径，SDK检查继续保留；MCP描述同步注明前置条件。
真实AUTO RAW、AE手动／AWB自动的RAW分别被当前服务拒绝，实验全部记录前后一致。
已安装桥实际返回isError、中文原因与not_attempted，见两个actual-*-preflight和installed-preflight-rejection JSON。

## 当前手动模式真实成功链

复用有足够历史额度的实验 `77f81fca-59e6-40b6-aca9-fa3541754695`：

1. probe确认停止、无待清理或未确认写入，实际bringup。
2. **调用tuning_get保存当前SDK基线**，保留新baselineId和hash用于本轮恢复。
3. 读取控制范围，切换手动AE、设置SDK支持且量化的曝光／增益，切换手动AWB，再读实际SDK基线。
4. 新采现场RAW，核对记录曝光／增益与手动基线精确一致。
5. 已安装插件实际调用vision_isp_process_raw，由板端ISP输出4K PNG。
6. 按第2步的新baselineId恢复，readbackHash与本轮原hash一致；停止并probe确认空闲、无cleanupRequired或未知写入。

| 身份 | 回执 |
|---|---|
| 新RAW样本 | `d987850d-e0b9-493c-929c-929b7686b6d9`，16,588,800字节 |
| RAW SHA256 | `aae2ee945f261e6a32a4a05411250dea4b38a41cecacad6daa927d17e7bb1caf` |
| 手动基线／独立读回 | `bd1c7b8c19b5cc1389a80a7b725267190bedc4955caa094f34bcea509170a14c` |
| PNG | `d2c5dc20-cb3f-43b5-8e46-2efcdce644d1`，8,540,033字节，3840×2160 |
| PNG SHA256 | `3f70caff4fbb20e811def04c3f12799d111a294e7d18bb02aa85c06a3e7cc7c9` |
| 本轮写前基线／恢复读回 | `aa1ed037b628d6e0589ecc00d99c0c61302739979fabcb7630bafc35be80e9c7` |

恢复后另经鉴权下载接口流式重算RAW／PNG哈希和字节数、检查PNG签名及尺寸，全部匹配。
`current-manual-raw-replay.png` 是天花板和灯具，没有测试卡；没有生成AI画质候选或宣称ΔE通过。
SDK回放身份是提交frameId／timeval的严格回显，不是Sensor帧计数资格。
回执区分约10000.000708us的captureExposureUs与约10014.814325us的virtualExposureUs；
前者仅为SDK设置，非独立物理曝光测量，也未再次施加于已采RAW。

## 失败与恢复留证

脚本初版未展开HTTP data包装，一次只读probe解析失败，未据此重放写入。
AUTO和AWB的真实SDK失败各自保留，未改为成功。

手动脚本初版误用实验已有基线作为本轮设备原状态。bringup不承诺替换旧基线，这是验收脚本的错误。
错误恢复后，板端持久日志仍保留首次实际写入前的original，outcome为confirmed。
停止后续试写，使用该持久original经同一daemon严格restore_tuning，原hash／独立读回均为
`bb02b4bce9c3211875b594aaa33f1d4c0db19e2ec6514c1fc7e65424112dbe18`；日志确认restored、停止、无cleanupRequired。
改正为先tuning_get保存新基线后，才执行上面的成功链。
见first-manual-attempt-progress、first-manual-attempt-stale-experiment-baseline、durable-original-recovery及manual-replay-check JSON。
未用旧实验值猜测或重建本轮原配置。

最终板端再次restored，原AE／AWB均AUTO，owner和脚本哈希不变，calibrationBindings仍为空。
无遗留开流、未知写入或新增诊断绑定。

## 门禁、运行服务及宿主

- 五种前置拒绝和一种精确匹配通过路径有HTTP回归：拒绝不执行SDK、不新增设备记录、不修改原样本。
- 33个vision-workshop测试文件 **484通过、0失败、0跳过**；实际ISPStudio源码集成配置启用，不是全平台全量CI。
- typecheck及目标diff检查通过，测试源码哈希未变化，见final-source-tests.json。
- 两次本机工作台重载前后19个实验逐项一致，私有入口未变，匿名／错误凭据仍403。未发布生产或市场，未改已安装插件包字节。
- Qoder原生任务2026-11-02 07:51重试两项只读调用，界面“这轮回复失败”，无工具回执。
  未改代理、账号或凭据；已安装桥成功不等于Qoder Agent成功。失败截图／正文已保存，侧栏恢复。

仍缺真实暗／平场、独立照度、灰卡／色卡、物理CFA与RAW完整时序资格、真实AI候选和画质、Qoder原生Agent、
生产SSO／其它业务及物理断连／重启／长稳。整体目标保持进行中。
