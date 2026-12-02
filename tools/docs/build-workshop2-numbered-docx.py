#!/usr/bin/env python3
"""Adapt the retained workshop reference without rewriting unrelated package parts."""
from pathlib import Path
from copy import deepcopy
from zipfile import ZipFile, ZIP_DEFLATED
from hashlib import sha256
from lxml import etree as E
from PIL import Image, ImageDraw, ImageFont
import re, json

ROOT = Path(__file__).resolve().parents[2]
TMP = Path('/Users/d-robotics/.codex/task-artifacts/workshop2-word-format')
REF = TMP/'reference.docx'
SRC = ROOT/'docs/workshop2-camera-course-numbered.md'
OUT = ROOT/'docs/相机 Bring-up 到 ISP 调优交付专场 课程方案 编号章节版.docx'
W='http://schemas.openxmlformats.org/wordprocessingml/2006/main'
R='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
NS={'w':W}
def el(tag, **attrs):
    x=E.Element('{'+W+'}'+tag)
    for k,v in attrs.items(): x.set('{'+W+'}'+k,str(v))
    return x
def xml(x): return E.tostring(x,encoding='UTF-8',xml_declaration=True,standalone=True)
with ZipFile(REF) as z: parts={n:z.read(n) for n in z.namelist()}
doc=E.fromstring(parts['word/document.xml']);body=doc.find('w:body',NS)
base=deepcopy(body.findall('w:p',NS)[1]); titlebase=deepcopy(body.findall('w:p',NS)[0])
headingbase=deepcopy(body.findall('w:p',NS)[3]); tablebase=deepcopy(body.find('w:tbl',NS))
sect=deepcopy(body.find('w:sectPr',NS))
for c in list(body): body.remove(c)

def para(text, role='body', cell=False):
    p=deepcopy(titlebase if role=='title' else headingbase if role in ('h2','h3') else base)
    for c in list(p):
        if c.tag!='{'+W+'}pPr': p.remove(c)
    pp=p.find('w:pPr',NS)
    for c in list(pp):
        if c.tag in ['{'+W+'}pStyle','{'+W+'}outlineLvl','{'+W+'}numPr']:pp.remove(c)
    if role in ('title','h2','h3'):
        pp.insert(0,el('pStyle',val={'title':'Title','h2':'CourseH2','h3':'CourseH3'}[role]))
        pp.append(el('keepNext'));pp.append(el('keepLines'))
    elif not cell:
        pp.append(el('keepLines'))
    if text.startswith(('1. 队友能说清','2. tuning 已在','3. 在本机下载','4. 手册填好','若最终确认 09:00')):
        pp.append(el('keepNext'))
    if text.startswith(('课程信息依据本次筹备汇总','现场必需步骤已包含','[NVIDIA DLI 课程形式参考]','[RDK X5 官方硬件文档]')):
        pp.append(el('keepNext'))
    if text in ('1.4 三小时体验路线','2 组织方筹备执行'):
        pp.append(el('pageBreakBefore'))
    if role=='h3': pp.find('w:spacing',NS).set('{'+W+'}before','240')
    # Deterministic line boxes avoid CJK fallback font metrics inflating the source's 1.2 auto spacing.
    spacing=pp.find('w:spacing',NS)
    spacing.set('{'+W+'}lineRule','exact')
    spacing.set('{'+W+'}line',str(624 if role=='title' else 400 if role=='h2' else 360 if role=='h3' else 300 if cell else 320))
    if cell:
        spacing.set('{'+W+'}before','60');spacing.set('{'+W+'}after','60')
    # A real numbered list is unnecessary for fixed course objectives; literal numbering avoids inherited restarts.
    rp=deepcopy((titlebase if role=='title' else headingbase if role in ('h2','h3') else base).find('w:r/w:rPr',NS))
    if role=='h3': rp.find('w:sz',NS).set('{'+W+'}val','28')
    for i,line in enumerate(text.split('\n')):
        r=el('r');r.append(deepcopy(rp))
        if i:r.append(el('br'))
        t=el('t');t.text=line;t.set('{http://www.w3.org/XML/1998/namespace}space','preserve');r.append(t);p.append(r)
    return p

def table(rows):
    n=len(rows[0]); widths=([2100,6180] if n==2 else [1650,3315,3315] if n==3 else [1320,1490,2900,2570])
    t=deepcopy(tablebase)
    for c in list(t):
        if c.tag=='{'+W+'}tr':t.remove(c)
    grid=t.find('w:tblGrid',NS)
    for c in list(grid):grid.remove(c)
    for w in widths:grid.append(el('gridCol',w=w))
    cellbase=tablebase.find('w:tr/w:tc',NS)
    for ri,row in enumerate(rows):
        tr=el('tr');pr=el('trPr');pr.append(el('cantSplit'))
        if ri==0:pr.append(el('tblHeader'))
        tr.append(pr)
        for ci,text in enumerate(row):
            tc=deepcopy(cellbase)
            for c in list(tc):
                if c.tag!='{'+W+'}tcPr':tc.remove(c)
            tc.find('w:tcPr/w:tcW',NS).set('{'+W+'}w',str(widths[ci]))
            p=para(text,cell=True)
            if ri==0:
                for rp in p.findall('w:r/w:rPr',NS):rp.append(el('b',val='true'))
            tc.append(p);tr.append(tc)
        t.append(tr)
    if rows[0][0]=='时段与时长':
        paragraphs=t.findall('.//w:p',NS)
        for paragraph in paragraphs[:-1]: paragraph.find('w:pPr',NS).append(el('keepNext'))
    body.append(t)
    # A small source-derived separator gives tables breathing room.
    p=para('');p.find('w:pPr/w:spacing',NS).set('{'+W+'}after','40');body.append(p)

fontfile='/Users/d-robotics/Library/Fonts/SourceHanSansCN-Regular.otf'
def diagram(name,labels,subtitles):
    im=Image.new('RGB',(1656,260),'white');d=ImageDraw.Draw(im)
    f=ImageFont.truetype(fontfile,28);s=ImageFont.truetype(fontfile,22)
    n=len(labels);gap=32;cw=(1616-(n-1)*gap)//n
    for i,(a,b) in enumerate(zip(labels,subtitles)):
        x=20+i*(cw+gap)
        d.rounded_rectangle((x,25,x+cw,224),radius=10,fill='#F7F8F9',outline='#DEE0E3',width=2)
        d.text((x+16,43),f'{i+1:02d}',font=s,fill='#6B7280')
        for y,txt,font in [(92,a,f),(148,b,s)]:
            box=d.textbbox((0,0),txt,font=font);d.text((x+(cw-box[2])/2,y),txt,font=font,fill='#202124')
        if i<n-1:
            xx=x+cw+5;d.line((xx,125,xx+21,125),fill='#6B7280',width=3);d.polygon([(xx+21,125),(xx+13,119),(xx+13,131)],fill='#6B7280')
    p=TMP/(name+'.png');im.save(p);return p

images=[diagram('course-flow',['找问题','点亮采图','AI 调参','复载验证','BPU 示例','打包带走'],['约定一个目标','保存原始基线','回读新图对照','原始或候选版','预置模型识别','手册恢复记录']),diagram('studio-flow',['学员对话','Studio 与插件','X5 相机执行','Studio 结果'],['说出当前任务','计划与工具编排','采流 ISP 与回读','图像 对照 下载'])]
image_descriptions=['三小时路线：找问题、点亮采图、AI 有限调参、复载验证、BPU 示例、打包与恢复','学员对话经 Studio 与插件调用 X5，结果回到 Studio']
links=[]
def picture(i):
    # Inline OOXML image, no external fetch or renderer-dependent diagram syntax.
    p=para('');spacing=p.find('w:pPr/w:spacing',NS)
    spacing.set('{'+W+'}lineRule','auto');spacing.set('{'+W+'}line','240')
    p.find('w:pPr',NS).append(el('keepNext'))
    r=el('r');p.append(r)
    drawing=E.fromstring(('''<w:drawing xmlns:w="'''+W+'''" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="'''+R+'''"> <wp:inline><wp:extent cx="5257800" cy="825500"/><wp:docPr id="'''+str(i+100)+'''" name="课程流程图" descr="'''+('找问题、点亮相机、规范采图、AI 调优、对照交付' if i==0 else '学员对话经 Studio 与插件调用 X5，结果回到 Studio')+'''"/><wp:cNvGraphicFramePr/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="流程图"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdCourseImage'''+str(i)+'''"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="5257800" cy="825500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>''').encode())
    w,h=Image.open(images[i]).size
    cx=5257800;cy=round(cx*h/w)
    if cy>3840480:cx=round(cx*3840480/cy);cy=3840480
    for node in drawing.iter():
        if node.tag.endswith('}extent') or node.tag.endswith('}ext'):
            node.set('cx',str(cx));node.set('cy',str(cy))
        if node.tag.endswith('}docPr'):node.set('descr',image_descriptions[i])
    r.append(drawing);body.append(p)

def linked_para(label,target):
    p=para('');link=el('hyperlink');rid=f'rIdCourseLink{len(links)}';link.set('{'+R+'}id',rid)
    r=el('r');rp=deepcopy(base.find('w:r/w:rPr',NS));rp.append(el('color',val='236B55'));rp.append(el('u',val='single'));r.append(rp)
    t=el('t');t.text=label;r.append(t);link.append(r);p.append(link);body.append(p);links.append((rid,target))

lines=SRC.read_text().splitlines();i=0
while i<len(lines):
    line=lines[i].strip()
    if not line:i+=1;continue
    if line.startswith('|'):
        rows=[]
        while i<len(lines) and lines[i].startswith('|'):
            cells=[x.strip() for x in lines[i].strip().strip('|').split('|')]
            if not all(re.fullmatch(r':?-+:?',x) for x in cells): rows.append(cells)
            i+=1
        table(rows);continue
    if line=='【课程路线图】':picture(0)
    elif line=='【Studio 操作路径图】':picture(1)
    elif re.fullmatch(r'!\[(.+)\]\((.+)\)',line):
        m=re.fullmatch(r'!\[(.+)\]\((.+)\)',line);path=(SRC.parent/m[2]).resolve();assert path.is_file(),path
        images.append(path);image_descriptions.append(m[1]);picture(len(images)-1)
    elif re.fullmatch(r'- \[(.+)\]\((.+)\)',line):
        m=re.fullmatch(r'- \[(.+)\]\((.+)\)',line);linked_para(m[1],m[2])
    elif line.startswith('# '):body.append(para('相机 Bring-up 到 ISP 调优\n交付专场课程方案','title'))
    elif line.startswith('#### '):body.append(para(line[5:],'h3'))
    elif line.startswith('### '):body.append(para(line[4:],'h3'))
    elif line.startswith('## '):body.append(para(line[3:],'h2'))
    else:
        p=para(line[2:] if line.startswith('- ') else line)
        if re.match(r'^图 \d',line):
            p.find('w:pPr/w:spacing',NS).set('{'+W+'}line','260')
            for rp in p.findall('w:r/w:rPr',NS):
                rp.find('w:sz',NS).set('{'+W+'}val','18');rp.append(el('color',val='596971'))
        body.append(p)
    i+=1
body.append(sect);parts['word/document.xml']=xml(doc)
# Retain every unrelated part exactly; add semantic heading styles to source's empty styles part.
styles=E.fromstring(parts['word/styles.xml'])
for sid,level,size in [('Title',None,52),('CourseH2',0,32),('CourseH3',1,28)]:
    s=el('style',type='paragraph',styleId=sid);s.append(el('name',val=sid))
    pp=el('pPr');pp.append(el('keepNext'))
    if level is not None:pp.append(el('outlineLvl',val=level))
    s.append(pp);rp=el('rPr');rp.append(el('b'));rp.append(el('sz',val=size));s.append(rp);styles.append(s)
parts['word/styles.xml']=xml(styles)
header=E.fromstring(parts['word/header1.xml'])
for pict in header.findall('.//w:pict',NS):pict.getparent().remove(pict)
parts['word/header1.xml']=xml(header)
rels=E.fromstring(parts['word/_rels/document.xml.rels'])
for i,p in enumerate(images):
    rel=E.SubElement(rels,'{http://schemas.openxmlformats.org/package/2006/relationships}Relationship',Id=f'rIdCourseImage{i}',Type=R+'/image',Target=f'media/course-{i}.png');parts[f'word/media/course-{i}.png']=p.read_bytes()
for rid,target in links:E.SubElement(rels,'{http://schemas.openxmlformats.org/package/2006/relationships}Relationship',Id=rid,Type=R+'/hyperlink',Target=target,TargetMode='External')
parts['word/_rels/document.xml.rels']=xml(rels)
ct=E.fromstring(parts['[Content_Types].xml']);E.SubElement(ct,'{http://schemas.openxmlformats.org/package/2006/content-types}Default',Extension='png',ContentType='image/png');parts['[Content_Types].xml']=xml(ct)
with ZipFile(OUT,'w',ZIP_DEFLATED) as z:
    for n,data in parts.items():z.writestr(n,data)
original=json.loads((TMP/'reference-inventory.json').read_text());editable={'word/document.xml','word/styles.xml','word/header1.xml','word/_rels/document.xml.rels','[Content_Types].xml'}
assert all(sha256(parts[n]).hexdigest()==h for n,h in original.items() if n not in editable)
assert E.tostring(sect)==E.tostring(E.fromstring(parts['word/document.xml']).find('w:body/w:sectPr',NS))
assert sha256(REF.read_bytes()).hexdigest()==sha256(Path('/Users/d-robotics/Downloads/机器鸭 AI Native 实战 Workshop 课程方案.docx').read_bytes()).hexdigest()
assert len(doc.findall('.//w:drawing',NS))==len(images)==10
assert 'MicroDuck' not in ''.join(doc.itertext()) and 'flowchart LR' not in ''.join(doc.itertext())
print(json.dumps({'output':str(OUT),'bytes':OUT.stat().st_size,'tables':len(body.findall('w:tbl',NS)),'images':len(images),'links':len(links),'preservedParts':[n for n in original if n not in editable]},ensure_ascii=False))
