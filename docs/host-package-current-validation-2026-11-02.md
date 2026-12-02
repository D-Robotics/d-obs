# 当前宿主候选包的一致性与验证状态

2026-11-02。证据：`.codex/artifacts/host-package-current-20261102/`。
本轮只生成未发布候选，没有替换Qoder／WorkBuddy安装，没有更改账号或代理设置。

## 修复的问题

旧候选ZIP尚缺后续补入已安装SKILL的9行基线／RAW前置要求。
同时构建器把每次新构建自动标为hostInstallation=verified（WorkBuddy为verified_local_import），
依据却是2026-10-26的历史构建，不能证明当前候选字节已安装或完成原生Agent调用。

现在新候选默认hostInstallation=unverified、nativeAgent=unverified、hardware=unverified；
历史安装说明单列historicalHostInstallation，明确appliesToCurrentArtifact=false。
构建新字节不会自动获得旧的验证结论。新增断言在改前失败，改后通过；原来的版本投影、移动安装、目录与工具检查均保留。

## 当前四个候选

Qoder及WorkBuddy各有marketplace ZIP和单plugin ZIP，版本仍为未发布的1.3.0-preview.1候选。
四个文件均验证外层SHA-256、ZIP CRC、目录唯一／无逃逸、每插件77项清单、逐文件字节／SHA及私有信息扫描。
均保留写入前tuning_get、独立baselineId、AUTO／MANUAL恢复区别、RAW曝光／增益匹配与不重试未知写入的要求。
原已安装77文件全部不变。

新Qoder候选相较当前安装副本只在DISTRIBUTION.json及SKILL.md不同。
SKILL采用当前源码的ISPStudio依赖／engine说明措辞，与安装副本只有一段已明确核对的说明差异；
其它正文逐字相同，包括上述9行恢复要求。首次验证脚本误要求新SKILL字节必须等于曾手动修订的安装副本，
因此失败；first-candidate-verifier-failure.json保留该脚本假设问题。
最终验证只允许该已核对的段落转换，任何其它意外正文差异仍会拒绝，没有回退当前源码或改变运行逻辑。

四个候选的文件名、字节、SHA及逐项结果见package-build.json和candidate-verification.json；构建路径为本证据目录下candidates/。
没有覆盖旧候选，也没有发布到市场或生产下载入口。

## 门禁与真实服务

- 主机包聚焦测试通过，typecheck通过。
- 官方Node22.23.4下12项相机插件打包测试全部通过，含版本、中文／空格移动目录、自包含引用和CRC。
  源码完整性绑定package-source-pins.json，运行期间未变。
- 新Qoder与WorkBuddy候选各运行真实doctor，均connected、runtime=validated、50工具及八条链目录齐备；
  hardware=unverified，chainVerification=tool-directory-only，只读取当前本机平台运行能力。
- 服务端同一冻结源码Node25／Node22各1917项通过、25项PG条件跳过、0失败；独立PG94项通过，25项条件用例全部补齐。
  见experiment-index-20261102中的当前完整门禁记录。

候选CLI／stdio协议通过不是宿主原生Agent调用通过。Qoder原生认证／工具调用、真实相机、标定素材与画质、生产业务等门禁仍未完成，整体尚未交付。
