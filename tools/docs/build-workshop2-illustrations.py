#!/usr/bin/env python3
"""Deterministic teaching diagrams; never modify evidence screenshots or frames."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import hashlib,json
ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'docs/assets/workshop2-course-illustrated';OUT.mkdir(parents=True,exist_ok=True)
FONT='/Users/d-robotics/Library/Fonts/SourceHanSansCN-Regular.otf'
INK='#202B32';MUTE='#596971';LINE='#CBD6DB';GREEN='#236B55';PALE='#F0F6F3';BLUE='#EFF4F8'
def font(n):return ImageFont.truetype(FONT,n)
def canvas(h):
    im=Image.new('RGB',(1800,h),'white');return im,ImageDraw.Draw(im)
def text(d,xy,t,n=32,fill=INK):d.text(xy,t,font=font(n),fill=fill)
def box(d,rect,title,sub,fill=PALE):
    d.rounded_rectangle(rect,16,fill=fill,outline=LINE,width=2)
    x,y,xx,yy=rect;text(d,(x+26,y+24),title,35)
    for i,t in enumerate(sub):text(d,(x+26,y+85+i*43),t,28,MUTE)
def arrow(d,a,b,label=None):
    d.line((*a,*b),fill=GREEN,width=5)
    x,y=b;dx=x-a[0];dy=y-a[1]
    if abs(dx)>=abs(dy):
        sign=1 if dx>=0 else -1;d.polygon([(x,y),(x-sign*17,y-10),(x-sign*17,y+10)],fill=GREEN)
    else:
        sign=1 if dy>=0 else -1;d.polygon([(x,y),(x-10,y-sign*17),(x+10,y-sign*17)],fill=GREEN)
    if label:text(d,((a[0]+b[0])/2-65,(a[1]+b[1])/2-48),label,24,MUTE)
def save(im,name):im.save(OUT/name)

im,d=canvas(750)
text(d,(30,20),'一组设备   固定连接 固定场景',42)
box(d,(30,120,520,365),'电脑与 RDK Studio',['自然语言发任务','看图、对照、下载'])
box(d,(660,120,1110,365),'RDK X5',['已验收系统与 SDK','实际采流、ISP、回读'])
box(d,(1250,120,1770,365),'指定 IMX415 模组',['模组、镜头与排线匹配','对准固定测试目标'])
arrow(d,(525,235),(650,235),'连接')
arrow(d,(1240,235),(1120,235),'MIPI')
box(d,(660,490,1110,660),'稳定供电',['按套件要求准备'],BLUE)
arrow(d,(885,480),(885,375))
d.rounded_rectangle((1250,445,1770,675),15,fill='#FBFAF5',outline=LINE,width=2)
text(d,(1275,467),'固定桌面测试场景',35)
for i,(a,b) in enumerate([('白纸','观察偏色'),('文字卡','观察笔画'),('小物件','辨认场景')]):
    x=1275+i*157;d.rectangle((x,535,x+135,605),outline=LINE,width=2);text(d,(x+9,550),a,25);text(d,(x+5,620),b,21,MUTE)
arrow(d,(1510,435),(1510,375),'取景')
text(d,(32,700),'教学关系示意：不表示实际端口位置、排线触点方向或电源规格。',25,MUTE)
save(im,'hardware-layout.png')

im,d=canvas(640)
text(d,(30,20),'采到的原始数据 与 用来看的图',42)
box(d,(30,115,520,480),'Bayer RAW 原文件',['保留原始字节','核对布局、位深、stride','记录来源与采集条件'])
for y in range(4):
    for x in range(6):d.rectangle((65+x*42,340+y*27,103+x*42,363+y*27),fill=['#D5E5D8','#AFC4DE','#E8C7C2','#D5E5D8'][(y%2)*2+x%2])
box(d,(660,115,1120,480),'处理与可视化',['SDK / ISP 真实处理','或 RAW 可视化渲染','两条路径分别标明'])
box(d,(1260,115,1770,480),'显示图与观察',['方便看画面、比较效果','当前看图模型用实际 ISP 图','不是 RAW 原始字节'])
arrow(d,(530,285),(650,285))
arrow(d,(1130,285),(1250,285))
text(d,(35,530),'关联说明：只有实际 SDK 证据能对应同一帧时，才称 RAW / ISP 同帧配对。',29)
text(d,(35,580),'彩色格子为概念示意，不指定本组相机的实际 Bayer 排列。',25,MUTE)
save(im,'raw-and-display.png')

im,d=canvas(720)
text(d,(30,20),'一轮调优   先存起点 再看变化',42)
box(d,(30,115,540,315),'① 保存起点',['完整原始状态、恢复版本','当前场景与实际新图'])
box(d,(645,115,1155,315),'② 模型选择操作',['实际图像、控制范围、历史','调整 / 保留 / 恢复 / 停止'])
box(d,(1260,115,1770,315),'③ 插件执行',['仅写入已支持字段','单次最多三个字段'])
arrow(d,(550,215),(635,215));arrow(d,(1165,215),(1250,215))
box(d,(1260,435,1770,635),'④ 验证变化',['独立 getter 回读','再采图，检查收益与退化'])
box(d,(645,435,1155,635),'⑤ 学员决定',['接受候选，或恢复原值','说清取舍并留下记录'])
box(d,(30,435,540,635),'⑥ 保存与交付',['复载、回读与终态图','文件、手册、恢复说明'])
arrow(d,(1515,325),(1515,425));arrow(d,(1250,535),(1165,535));arrow(d,(635,535),(550,535))
text(d,(35,675),'课堂建议最多两次调整；运行时须实际执行预算。图示不是固定调参序列。',26,MUTE)
save(im,'ai-adjust-cycle.png')

im,d=canvas(620)
text(d,(30,20),'带走的两件成果 与 配套证据',42)
box(d,(30,115,570,420),'01 可用 tuning',['原始与最终参数文件','版本、格式与适用范围','依赖、加载与恢复说明'])
box(d,(630,115,1170,420),'02 本组调优手册',['目标、环境、采图条件','每轮变化与选择理由','复现步骤与剩余问题'])
box(d,(1230,115,1770,420),'配套实验材料',['实际 A1 / B / A2 图与回读','BPU 新图、模型与参数','Run、文件哈希与终态'])
text(d,(35,475),'交接人核对：文件能打开 → 指定环境能加载 → 实际回读 → 新帧验证 → 知道如何恢复',29)
text(d,(35,548),'建议组织示意；实际文件名和格式以插件真实导出为准，不预填“通过”。',26,MUTE)
save(im,'delivery-package.png')

figures=[]
for name in ['hardware-layout.png','raw-and-display.png','ai-adjust-cycle.png','delivery-package.png']:
    p=OUT/name;figures.append({'file':p.name,'type':'teaching_diagram','sha256':hashlib.sha256(p.read_bytes()).hexdigest()})
(OUT/'manifest.json').write_text(json.dumps({'diagrams':figures,'evidenceImagesUnmodified':True,'sourceImages':['../workshop-handbook/studio-native-workspace.png','../workshop-handbook/wb-a1-b-a2.png','../workshop-handbook/gamma-a1-b-a2.png','studio-bpu-verified-1020.png']},ensure_ascii=False,indent=2))
print(json.dumps({'diagrams':len(figures),'directory':str(OUT)},ensure_ascii=False))
