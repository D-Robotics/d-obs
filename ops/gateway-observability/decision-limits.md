# 自动路由的决策时限与 GLM 输出上限

适用基线为 `v0.4.14-short-20261230-1454`。生成器核对自动路由、智谱请求适配和输出预算三个源文件的 SHA-256，也核对每个替换点。版本不匹配时先重新核对发布源码。生成器只创建新目录，不修改基线，不执行部署。

## 本地验证

在本目录运行以下命令。`BASE` 指向已解包的基线模块目录，测试仅使用合成流和本机回环 HTTP 服务。无需生产配置或凭据。

```sh
set -eu
: "${BASE:?请指定解包后的基线目录}"
out=$(mktemp -d)
node instrument-decision-limits.mjs "$BASE" "$out/patch" > "$out/manifest.json"
mkdir "$out/candidate"
cp "$BASE"/*.mjs "$out/candidate/"
cp "$out/patch"/*.mjs "$out/candidate/"
node --check "$out/candidate/gateway-auto-routing.mjs"
node verify-decision-limits.mjs "$out/candidate"
```

补丁目录中的两个模块应配套使用。保留清单用于核对文件版本。回退时使用原始发布包中的路由模块。

## 验收边界

- 智谱官方地址上的 GLM-5.3-Flash 使用 `max_tokens`，两个预算同时存在时取较小值。决策请求要求关闭思考时，按该模型支持的模式启用低强度思考。其他模型和第三方同名模型不做该转换。
- Studio 在派发修正请求时发送剩余毫秒数 `X-RDK-Decision-Timeout-Ms`。只接受单个正整数字段，上限为网关派发窗口 60000 毫秒。只有 `turn_decision` 工具的旧客户端请求也保留整轮时限。排队、首个推理片段后的持续输出和下游背压均不能续期。普通回答仍使用原有首输出与空闲超时。
- 下游关闭或决策到期都取消上游请求和流读取，失败时不补发成功结束帧，不重放已提交的请求。仅凭客户端超时不能确认中间代理已经断开，网关需自行计时。
- 对上游上报的输出用量执行二次校验。超限时保留有效的总用量记录，拒绝成功结果。用量可能只在末帧到达，不能据此提前逐个计数或证明供应商内部已停止推理。回环测试核验的是网关一侧的连接关闭。
