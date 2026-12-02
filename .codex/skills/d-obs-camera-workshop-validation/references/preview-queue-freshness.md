# NV12 慢消费者积压与成图新鲜度

预览时间戳递增但画面可能滞后、客户端慢读、或 CPU 成图阻塞时使用。
先保留已完成的恢复／停止和实际配置，不通过修改曝光或场景凑性能结果。

1. 区分时钟。当前 native 的 `sdkTimestampNs` 来自 `hbn_frame_info.tv` 的 SIF 硬件锁存值，
   不等于内核 raw monotonic `timestamps`，也不等于 host receipt。
   核对匹配头文件和官方 VIN 时间同步说明；无法证明同源时，禁止直接相减命名为显示延迟。
   不跨 pipeline 重启拼接原点。
2. 按 [daemon 服务管理](daemon-supervision.md) 独占 SDK：先无活动 AI、probe 空闲及恢复已确认，
   停止既有 unit，普通账号运行诊断，finally 启动同一 unit 并检查健康与唯一 owner。
   精简子进程 PATH 后用 `/usr/sbin/runuser` 的真实绝对路径，避免维护启动失败。
   不把私有配置／token／完整环境写到报告。
3. 用同一持续会话快速连续 get/release 建立基准，再停止消费者5秒，逐次保存 SDK 时间与
   host get 开始／返回的 monotonic 时刻。检查恢复后的前几次是否仍延续暂停前序列，何时跳至当前流。
   这能识别队列积压，不依赖已知的两个时钟绝对偏移；每个成功获取都必须释放。
4. 检查原生成图路径，包括 start 的既有流验证和 PNG 工作。当前 start 在已开流时也验证1帧，
   原 image 再取1帧，因此单次无新策略是2次出队，不能漏算启动验证。
   启动丢帧无法覆盖后续慢客户端或编码期间的队列。
5. 仅对已测的六缓冲 host2四lane IMX415 配置使用
   `previewQueueDrainProfile.kind=imx415-host2-nv12-six-buffer-discard-v1`。
   固定 discardFrames5，绑定 SDK／mode／sensorConfig／csiPort、native/libvpf/driver SHA及独立证据，
   要求 NV12 timestamp evidence；未知身份保持未资格。策略不是模型可写控制。
   不引入并发 SDK owner，不改变 RAW、BPU 或 ISP setter 路径。
6. 在同一 SDK 会话做 A1关闭／B启用／A2关闭／B2启用，每组在取图前暂停5秒，
   记录全部出队与最后成图的原始证据。预先固定门限，例如本次 B/B2 相对快速基准额外积压<1秒，
   A1/A2复现>3秒；最后成图取到的 timestamp 必须对应真实最后出队。
   保存策略哈希、完整4K PNG字节哈希，校验旧帧／控制变化仍会拒绝。
   不将相对基准的33／59毫秒写成端到端延迟或物理曝光认证。
7. 源码和策略在独占实机对照通过后才提升至正常服务。备份私有配置，核对只增加指定策略字段，
   原 SDK/native/driver/效果库和标定绑定保持可核对；失败回滚源码与配置，再启动同一 unit。
   显式原参数恢复、严格回读、实际预览／归档下载／停止复开／空闲异常恢复逐项验证。
8. 源码、安装副本、清单、MCP投影必须保留 `evidence.queueDrain` 的策略哈希和丢弃数。
   安装桥实际调用与 Qoder 原生 Agent 分开；连续观察注明采样间隔、持续时间、单消费者、重启和资源边界。
   真正满帧率／实时显示／长稳另验，不将黑图和噪声当可辨识场景或合格遮光暗场。

实机证据：`docs/preview-queue-freshness-validation-2026-11-02.md`。
