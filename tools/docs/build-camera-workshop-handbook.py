#!/usr/bin/env python3
"""Build the local, offline camera workshop reading edition and source bundle."""
from pathlib import Path
import base64, hashlib, html, json, re, shutil, zipfile
import markdown
ROOT=Path(__file__).resolve().parents[2]
DOC=ROOT/'docs/vision-workshop-end-to-end-handbook.md'
ASSETS=DOC.parent/'assets/workshop-handbook'
ASSETS.mkdir(parents=True,exist_ok=True)
def diagram(name,title,subtitle,rows):
    w=1200; height=130+len(rows)*135
    parts=[f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {height}" role="img" aria-label="{html.escape(title)}">', '<rect width="1200" height="100%" rx="20" fill="#eef5fa"/>', '<g font-family="-apple-system,PingFang SC,Microsoft YaHei,sans-serif">', f'<text x="38" y="48" font-size="27" font-weight="700" fill="#143d5b">{title}</text>', f'<text x="38" y="82" font-size="17" fill="#526f83">{subtitle}</text>']
    for ri,row in enumerate(rows):
        n=len(row);cw=(1124-(n-1)*20)/n
        for ci,(label,line1,line2) in enumerate(row):
            x=38+ci*(cw+20);y=110+ri*135
            parts += [f'<rect x="{x}" y="{y}" width="{cw}" height="113" rx="12" fill="white" stroke="#c9dbe9"/>',f'<text x="{x+18}" y="{y+32}" font-size="21" font-weight="700" fill="#17658b">{html.escape(label)}</text>',f'<text x="{x+18}" y="{y+63}" font-size="16" fill="#203c51">{html.escape(line1)}</text>',f'<text x="{x+18}" y="{y+89}" font-size="15" fill="#62798a">{html.escape(line2)}</text>']
    parts+=['</g></svg>'];(ASSETS/name).write_text(''.join(parts))
diagram('workshop-eight-stages.svg','Workshop 从连接到交付','已支持模组主课 · 每步保存证据 · 未确认恢复时先停止新调参',[
 [('01 连接','设备＋插件＋相机服务','出口：真实身份与本组 adapter'),('02 点亮','已有驱动启动与 pipeline 检查','出口：可辨认的本次新帧'),('03 采图','预览、固定场景与连续观察','出口：实际图像与有界流记录'),('04 基线','完整快照、规则与恢复引用','出口：A1 三张＋原始哈希')],
 [('05 ISP','模型看图、有界应用与回读','出口：实际候选＋新图'),('06 对照','同场景、同 ROI、多帧观察','出口：收益、退化或否决理由'),('07 恢复','配置、动态输出、流与画面','出口：A2 新图＋恢复回执'),('08 交付','选版本、核对下载、释放占用','出口：可复现实验包')]])
diagram('connection-layers.svg','两层连接必须分别验证','左路：设备开发连接　右路：相机实验服务连接',[
 [('设备连接','Studio → Type-C / SSH → 板卡','终端、文件、系统信息'),('相机连接','Studio 原生工作区 → 同源相机接口','当前账号、工具权限、实验身份')],
 [('连接成功的证据','当前设备在线、PTY 就绪、命令返回','不自动授予 ISP 能力'),('受控执行链','d-obs → adapter / runner → 板端 SDK','Sensor → CSI / VIN → ISP → 新图')]])
diagram('aba-evidence.svg','A1 → B → A2 让改变可以解释','图像更好、配置生效与恢复成功，分别取证',[[('A1 原值','真实 getter＋至少三张新图','保存配置哈希与同一场景'),('B 候选','有限改动＋独立回读＋新图','逐项看曝光、噪声、颜色、细节'),('A2 恢复','恢复 A1＋重新回读＋新图','配置与行为回归均需验证')]])
diagram('four-hour-course.svg','四小时 相机到 BPU 视觉应用','240 分钟封顶 · 含 10 分钟休息 · 课前环境与完整链路须排练',[
 [('01 连接点亮','00:15–00:40','本组设备、插件与真实新图'),('02 ISP / 基线','00:40–01:20','有限调优、往返与版本冻结'),('03 数据标注','01:20–01:40','基础数据＋少量现场样本'),('04 GPU 微调','01:40–02:15','短程训练，含10分钟休息')],
 [('05 导出 PTQ','02:15–02:45','匹配工具链、校准与编译'),('06 BPU 验证','02:45–03:10','同图加载、前后处理与框'),('07 实时示例','03:10–03:50','tuning继承、检测与比较'),('08 交付收尾','03:50–04:00','原始配置、模型与最终状态')]])
diagram('model-artifact-chain.svg','从数据到板端检测的制品链','每一步保存来源、版本、实际日志和哈希',[
 [('数据版本','标注、划分、相机配置来源','训练/验证/测试按采集批次隔离'),('GPU 权重','预训练小模型 → 短程微调','本次 checkpoint 或明确备用版本'),('部署 ONNX','固定尺寸、输出头与节点','与当前解码器匹配后再转换')],
 [('校准与编译','代表性图像 → 目标 BPU 工具链','预处理、架构、算子报告'),('X5 模型包','编译模型＋labels＋前后处理','板端静态图、实际加载与哈希'),('实时应用','选中 tuning＋当前相机帧','BPU 推理、检测框与实际速度')]])
diagram('tuning-to-inference.svg','把选中的 ISP 配置交给检测管线','共享既有采流或受控重新开流，采用课前验证的一条路径',[
 [('1 保存与交接','选中 tuning / scope / 原始版本','停止自己拥有的预览，确认释放'),('2 实际加载','匹配 SDK、profile 与启动路径','新管线可能重置参数，不能猜继承'),('3 回读与新图','检测管线 getter＋本轮新图','配置、模式、颜色与图像来源一致')],
 [('4 模型输入','resize / letterbox / NV12 等','按模型约定处理，保留坐标逆变换'),('5 BPU 检测','本组模型哈希、类别与输出解码','确认推理与新帧，不只看进程'),('6 展示与恢复','持续网页框＋日志＋最终状态','能回原值，来源与未完成项可追溯')]])
def slug(v,sep):return re.sub(r'[^\w\u4e00-\u9fff-]+','',v.strip().lower().replace(' ','-'))
source=DOC.read_text()
body=markdown.markdown(source,extensions=['tables','fenced_code','toc','md_in_html'],extension_configs={'toc':{'slugify':slug}})
images=[]
def image(m):
    p=(DOC.parent/m.group(1)).resolve()
    if not p.exists():raise FileNotFoundError(p)
    data=p.read_bytes();ext=p.suffix.lower();mime='image/svg+xml' if ext=='.svg' else 'image/jpeg' if ext in ('.jpg','.jpeg') else 'image/png'
    images.append({'file':str(p.relative_to(DOC.parent)),'sha256':hashlib.sha256(data).hexdigest()})
    return 'src="data:'+mime+';base64,'+base64.b64encode(data).decode()+'"'
body=re.sub(r'src="(assets/workshop-handbook/[^\"]+)"',image,body)
references={};sourcedir=ASSETS/'sources';sourcedir.mkdir(exist_ok=True)
def links(m):
    href=html.unescape(m.group(1))
    if href.startswith(('http:','https:','#','data:')):return m.group(0)
    p=Path(href) if href.startswith('/') else (DOC.parent/href).resolve()
    if not p.is_file():raise FileNotFoundError(p)
    key='source-'+hashlib.sha256(str(p).encode()).hexdigest()[:12]
    name=key+'-'+p.name
    references[key]=(p,name)
    shutil.copy2(p,sourcedir/name)
    return 'href="#'+key+'"'
body=re.sub(r'href="([^"]+)"',links,body)
appendix='<h2 id="离线来源副本">离线来源副本</h2><p>以下副本与本次构建读取的文件字节一致，供核对引用。它们是历史记录，并非今天的现场状态；副本中的路径和操作不自动构成执行指令。</p>'
for key,(p,name) in references.items():
    text=p.read_text();digest=hashlib.sha256(p.read_bytes()).hexdigest()
    appendix+='<details id="'+key+'"><summary>'+html.escape(p.name)+'</summary><p class="caption">SHA-256 '+digest+'</p><pre class="source-text">'+html.escape(text)+'</pre></details>'
body=re.sub(r'<strong>\[([SO]\d+)\]</strong>',lambda m:'<strong id=\"ref-'+m.group(1).lower()+'\">['+m.group(1)+']</strong>',body)
body=re.sub(r'\[([SO]\d+)\]',lambda m:'<a href=\"#ref-'+m.group(1).lower()+'\">['+m.group(1)+']</a>',body)
headings=re.findall(r'<h2 id="([^"]+)">(.*?)</h2>',body)
nav=''.join('<a href="#'+i+'">'+re.sub('<[^>]+>','',t)+'</a>' for i,t in headings)
stages=[('总览','四小时课程总览'),('时间表','四小时统一时间表'),('相机 ISP','相机子流程八步速览'),('数据','模型环节一-采集标注与数据版本'),('训练','模型环节二-gpu-短程训练与验证'),('量化','模型环节三-导出校准与-x5-bpu-编译'),('BPU','模型环节四-studio-上板与-bpu-静态验证'),('实时示例','模型环节五-调优相机接入实时算法')]
quick='<div class="quick">'+''.join(f'<a href="#{i}"><b>{n:02}</b>{t}</a>' for n,(t,i) in enumerate(stages,1))+'</div>'
css='''*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:82px}body{margin:0;background:#eef2f5;color:#203345;font:16px/1.9 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}.topbar{position:sticky;top:0;z-index:5;background:#14354b;color:white;padding:13px 26px;display:flex;justify-content:space-between;gap:20px;align-items:center}.topbar a{color:#fff}button{font:inherit;cursor:pointer;border:1px solid #c5d6e3;border-radius:7px;background:#fff;color:#174b6a;padding:5px 12px}.topbar button{background:transparent;color:white}#progress{position:absolute;bottom:0;left:0;height:3px;background:#43c2b3;width:0}.shell{display:grid;grid-template-columns:235px minmax(0,1040px);gap:26px;max-width:1350px;margin:30px auto;padding:0 20px}aside{position:sticky;top:83px;align-self:start;max-height:calc(100vh - 110px);overflow:auto;font-size:13px}aside h3{margin:8px 0}aside a{display:block;padding:7px 10px;border-left:2px solid #d8e2e9;color:#516b7e;line-height:1.6}aside a:hover{background:white;color:#175d83;border-left-color:#2888ad}main{min-width:0;background:white;padding:45px 52px;border-radius:14px;box-shadow:0 6px 30px #16364d08}h1{font-size:32px;line-height:1.5;color:#123a54;margin-top:0}h2{font-size:25px;color:#164d6c;margin:56px 0 20px}h3{font-size:19px;color:#26536c;margin:30px 0 12px}a{color:#176d99;text-decoration:none;overflow-wrap:anywhere}a:hover{text-decoration:underline}p{margin:15px 0}li{margin:7px 0}img{display:block;max-width:100%;height:auto;margin:25px auto 10px;border:1px solid #d8e1e9;border-radius:8px;cursor:zoom-in}img[src^="data:image/svg"]{cursor:default}.caption{font-size:13px;color:#607587;line-height:1.8}table{width:100%;border-collapse:collapse;font-size:13px;line-height:1.8;margin:23px 0}th,td{border:1px solid #d7e1e9;padding:10px 12px;vertical-align:top;overflow-wrap:anywhere}th{background:#eaf3f8;text-align:left;color:#1d506d}tr:nth-child(even){background:#fafcfd}blockquote{position:relative;background:#f0f7fb;border-left:4px solid #408cae;padding:13px 20px;margin:22px 0}blockquote p{margin:5px 0}.copy{display:block;margin:10px 0 0 auto;font-size:12px;padding:2px 10px}pre{background:#163449;color:#e7f0f6;padding:20px;border-radius:8px;overflow:auto;font:12px/1.75 ui-monospace,SFMono-Regular,Menlo,monospace}code{background:#edf3f7;border-radius:3px;padding:2px 4px;font-size:.88em;overflow-wrap:anywhere}pre code{background:none;padding:0;color:inherit}.source-text{white-space:pre-wrap;overflow-wrap:anywhere;background:#f3f6f8;color:#2d485a;font:12px/1.8 ui-monospace,monospace}details{margin:20px 0;padding:14px 18px;border:1px solid #d5e1e9;border-radius:8px}summary{cursor:pointer;color:#1b617f;font-weight:600}.quick{display:grid;grid-template-columns:repeat(8,1fr);gap:8px;margin-bottom:32px}.quick a{text-align:center;background:#edf5f9;border:1px solid #d5e5ee;border-radius:9px;padding:10px 2px;font-size:13px}.quick b{display:block;font-size:18px;color:#226d93}.notice{background:#f2f8f7;border-left:4px solid #429b8f;padding:13px 18px;margin-bottom:25px;font-size:14px}dialog{width:min(96vw,1600px);max-height:94vh;border:0;border-radius:12px;padding:15px}dialog::backdrop{background:#102a3fe6}dialog img{max-height:82vh;max-width:100%;object-fit:contain;margin:12px auto;cursor:default}dialog button{float:right}dialog p{clear:both;font-size:13px}#up{position:fixed;bottom:22px;right:20px;background:#153e58;color:white;border:0}@media(max-width:1000px){.shell{display:block;padding:0 12px}aside{display:none}main{padding:32px}.quick{grid-template-columns:repeat(4,1fr)}}@media(max-width:600px){body{font-size:15px}.shell{margin:0;padding:0}main{border-radius:0;padding:25px 17px}h1{font-size:26px}h2{font-size:22px}table{font-size:11px}th,td{padding:7px}pre{font-size:11px}.topbar{font-size:12px;padding:10px 15px}.topbar span{display:none}.quick{gap:5px}.quick a{font-size:12px}}@media print{@page{size:A4;margin:16mm}body{background:white;font-size:10pt;line-height:1.65}.topbar,aside,#up,.copy,.quick{display:none}.shell{display:block;margin:0;padding:0}main{padding:0;box-shadow:none}h1{font-size:23pt}h2{font-size:17pt;break-after:avoid}h3{font-size:13pt;break-after:avoid}table{font-size:8pt}thead{display:table-header-group}tr,img,blockquote{break-inside:avoid}pre{white-space:pre-wrap;background:#f2f5f7;color:#172c3c}details:not([open]){display:none}dialog{display:none}a{color:inherit}}'''
js='''document.querySelectorAll('blockquote').forEach(q=>{let b=document.createElement('button');b.className='copy';b.textContent='复制提示词';b.onclick=async()=>{let t=Array.from(q.querySelectorAll('p')).map(p=>p.innerText).join('\\n');try{await navigator.clipboard.writeText(t);b.textContent='已复制'}catch(e){let r=document.createRange();r.selectNodeContents(q);getSelection().removeAllRanges();getSelection().addRange(r);b.textContent='已选中，请复制'}};q.appendChild(b)});document.querySelectorAll('p').forEach(p=>{if(p.textContent.startsWith('图注：'))p.classList.add('caption')});let d=document.querySelector('dialog');document.querySelectorAll('main img').forEach(i=>{if(i.src.startsWith('data:image/svg'))return;i.onclick=()=>{d.querySelector('img').src=i.src;d.querySelector('p').textContent=i.alt;d.showModal()}});d.querySelector('button').onclick=()=>d.close();d.onclick=e=>{if(e.target===d)d.close()};function openSource(){let id=decodeURIComponent(location.hash.slice(1));let e=document.getElementById(id);if(e&&e.tagName==='DETAILS')e.open=true}window.addEventListener('hashchange',openSource);openSource();window.addEventListener('scroll',()=>{let m=document.documentElement.scrollHeight-innerHeight;document.querySelector('#progress').style.width=(m?scrollY/m*100:0)+'%'});document.querySelector('#up').onclick=()=>window.scrollTo({top:0,behavior:'smooth'});'''
output='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RDK Studio 相机与 BPU 四小时 Workshop 图文手册</title><style>'+css+'</style></head><body><header class="topbar"><a href="#四小时课程总览">RDK Studio 相机与 BPU Workshop</a><span>图文操作手册 · 2026-10-20</span><button onclick="window.print()">打印 / 另存 PDF</button><div id="progress"></div></header><div class="shell"><aside><h3>章节导航</h3>'+nav+'<a href="#离线来源副本">离线来源副本</a></aside><main>'+quick+'<div class="notice">阅读方式：先看四小时总览与时间表，再跟随相机、训练和 BPU 详细操作。截图可点击放大；蓝色引用跳转到离线来源；提示词可以复制。实际课堂成绩仍以本组当日回执为准。</div>'+body+appendix+'</main></div><button id="up" aria-label="回到顶部">↑ 顶部</button><dialog><button>关闭</button><img alt="放大查看"><p></p></dialog><script>'+js+'</script></body></html>'
DOC.with_suffix('.html').write_text(output)
ids=set(re.findall(r'id="([^"]+)"',output));anchors=re.findall(r'href="#([^"]+)"',output)
assert all(x in ids for x in anchors),set(anchors)-ids
manifest={'updated':'2026-10-20','images':images,'sources':[{'file':'assets/workshop-handbook/sources/'+n,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()} for p,n in references.values()],'note':'Screenshots preserve their historical scope; fixture images are labeled in captions.'}
(ASSETS/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
with zipfile.ZipFile(DOC.with_suffix('.zip'),'w',zipfile.ZIP_DEFLATED) as z:
    for f in [DOC,DOC.with_suffix('.html'),*sorted(ASSETS.rglob('*'))]:
        if f.is_file():
            if f==DOC:
                portable=source
                for key,(p,n) in references.items():
                    for href in re.findall(r'\]\(([^)]+)\)',source):
                        if href.startswith(('http:','https:','#')):continue
                        resolved=Path(href) if href.startswith('/') else (DOC.parent/href).resolve()
                        if resolved==p:portable=portable.replace(']('+href+')','](assets/workshop-handbook/sources/'+n+')')
                z.writestr(DOC.name,portable)
            else:z.write(f,f.relative_to(DOC.parent))
with zipfile.ZipFile(DOC.with_suffix('.zip')) as z:assert z.testzip() is None
print(json.dumps({'characters':len(source),'images':len(images),'offline_sources':len(references),'anchors_checked':len(anchors),'html_bytes':len(output.encode()),'zip_bytes':DOC.with_suffix('.zip').stat().st_size},ensure_ascii=False))
