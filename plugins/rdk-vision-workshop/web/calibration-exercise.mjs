const channels=['R','Gr','Gb','B'];
const channelAt=(x,y)=>2*(y%2)+x%2;

// Standard 24-patch ColorChecker Classic sRGB reference values (D65) for educational CCM preview.
const colorCheckerSrgb=[
  ['深肤色',115,82,68],['浅肤色',194,150,130],['蓝天',98,122,157],['叶绿',87,108,67],['蓝花',133,128,177],['蓝绿',103,189,170],
  ['橙色',214,126,44],['紫蓝',80,91,166],['中红',193,90,99],['紫色',94,60,108],['黄绿',157,188,64],['橙黄',224,163,46],
  ['蓝色',56,61,150],['绿色',70,148,73],['红色',175,54,60],['黄色',231,199,31],['品红',187,86,149],['青色',8,133,161],
  ['白 9.5',243,243,242],['中性 8',200,200,200],['中性 6.5',160,160,160],['中性 5',122,122,121],['中性 3.5',85,85,85],['黑 2',52,52,52],
];

const srgbToLinear=c=>{const v=c/255;return v<=0.04045?v/12.92:Math.pow((v+0.055)/1.055,2.4);};
const linearToSrgb=v=>{const c=Math.min(1,Math.max(0,v));const s=c<=0.0031308?12.92*c:1.055*Math.pow(c,1/2.4)-0.055;return Math.round(s*255);};
const toCssRgb=rgb=>'rgb('+rgb.map(linearToSrgb).join(',')+')';

export function decodeCcmMatrix(table) {
  const lut=table?.luts?.find(item=>item.name==='CALIBRATION_MT_ABSOLUTE_LS_D50_CCM');
  if(!lut||!Array.isArray(lut.value)||lut.value.length!==9) throw new Error('invalid_calibration_exercise');
  const vals=lut.value.map(code=>code>=32768?-(code-32768)/256:code/256);
  return [vals.slice(0,3),vals.slice(3,6),vals.slice(6,9)];
}

export function decodeAwbCurve(table) {
  const find=name=>table?.luts?.find(item=>item.name===name)?.value;
  const temps=find('CALIBRATION_COLOR_TEMP'),rgs=find('CALIBRATION_CT_RG_POS_CALC'),bgs=find('CALIBRATION_CT_BG_POS_CALC');
  if(!Array.isArray(temps)||!Array.isArray(rgs)||!Array.isArray(bgs)||!temps.length||temps.length!==rgs.length||temps.length!==bgs.length) {
    throw new Error('invalid_calibration_exercise');
  }
  const labels=['D65 日光','晴朗日光','D50 标准','冷白荧光','暖钨丝 A'];
  return temps.map((mired,index)=>{
    const kelvin=Math.round(1e6/mired);
    const rgRatio=rgs[index]/256, bgRatio=bgs[index]/256;
    return {
      label:labels[index]??(kelvin+' K'),
      kelvin,
      rgRatio,
      bgRatio,
      redGain:1/rgRatio,
      greenGain:1,
      blueGain:1/bgRatio,
    };
  });
}

function invert3x3(m) {
  const [[a,b,c],[d,e,f],[g,h,i]]=m;
  const A=e*i-f*h, B=-(d*i-f*g), C=d*h-e*g;
  const D=-(b*i-c*h), E=a*i-c*g, F=-(a*h-b*g);
  const G=b*f-c*e, H=-(a*f-c*d), I=a*e-b*d;
  const det=a*A+b*B+c*C;
  return [[A/det,D/det,G/det],[B/det,E/det,H/det],[C/det,F/det,I/det]];
}

function mul3(m,v) {
  return [
    m[0][0]*v[0]+m[0][1]*v[1]+m[0][2]*v[2],
    m[1][0]*v[0]+m[1][1]*v[1]+m[1][2]*v[2],
    m[2][0]*v[0]+m[2][1]*v[1]+m[2][2]*v[2],
  ];
}

export function darkFrameMeans({width,height,bayer,bitDepth,codes}) {
  if(width!==8||height!==8||bayer!=='RGGB'||bitDepth!==12||
      !Array.isArray(codes)||codes.length!==width*height||
      codes.some(code=>!Number.isInteger(code)||code<0||code>4095)) {
    throw new Error('invalid_calibration_exercise');
  }
  const sums=[0,0,0,0];
  for(let y=0;y<height;y++) {
    for(let x=0;x<width;x++) sums[channelAt(x,y)]+=codes[y*width+x];
  }
  return Object.fromEntries(channels.map((name,index)=>[name,sums[index]/16]));
}

export function setupCalibrationExercise({$,element,openWorkbench}) {
  const panel=$('calibration-demo');
  const status=$('calibration-demo-status');
  const retry=$('calibration-demo-retry');
  const result=$('calibration-demo-result');
  const slider=$('calibration-demo-slider');
  const image=$('calibration-demo-split');
  const regions=$('calibration-demo-regions');
  const regionLayer=$('calibration-demo-region-layer');
  const heat=$('calibration-demo-heat');
  const heatLegend=$('calibration-demo-heat-legend');
  const heatBefore=$('calibration-demo-heat-before');
  const heatAfter=$('calibration-demo-heat-after');
  let loading=false;

  // False colour makes a flat field's falloff visible at a glance; both pictures share one range.
  const HEAT_STOPS=[[20,50,120],[0,150,220],[40,190,90],[240,210,50],[220,60,50]];
  const heatColour=value=>{
    const t=Math.max(0,Math.min(1,value))*(HEAT_STOPS.length-1);
    const index=Math.min(HEAT_STOPS.length-2,Math.floor(t));
    const mix=t-index;
    return HEAT_STOPS[index].map((channel,i)=>Math.round(channel+(HEAT_STOPS[index+1][i]-channel)*mix));
  };
  const luminanceOf=image=>{
    const canvas=document.createElement('canvas');canvas.width=image.naturalWidth||image.width;canvas.height=image.naturalHeight||image.height;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
    const lum=new Float32Array(canvas.width*canvas.height);
    for(let i=0;i<lum.length;i++) lum[i]=0.2126*data[4*i]+0.7152*data[4*i+1]+0.0722*data[4*i+2];
    return {width:canvas.width,height:canvas.height,lum};
  };
  const drawHeat=(target,pixels,low,high)=>{
    target.width=pixels.width;target.height=pixels.height;
    const ctx=target.getContext('2d');const img=ctx.createImageData(pixels.width,pixels.height);
    for(let i=0;i<pixels.lum.length;i++) {
      const [r,g,b]=heatColour((pixels.lum[i]-low)/Math.max(1e-6,high-low));
      img.data[4*i]=r;img.data[4*i+1]=g;img.data[4*i+2]=b;img.data[4*i+3]=255;
    }
    ctx.putImageData(img,0,0);
  };
  const bandProfile=(pixels,axis)=>{
    const band=Math.max(1,Math.round((axis==='x'?pixels.height:pixels.width)*0.08));
    const start=Math.floor((axis==='x'?pixels.height:pixels.width)/2-band/2);
    const length=axis==='x'?pixels.width:pixels.height;const out=new Float32Array(length);
    for(let k=0;k<length;k++) {
      let sum=0;
      for(let b=0;b<band;b++) {
        const other=start+b;
        sum+=axis==='x'?pixels.lum[other*pixels.width+k]:pixels.lum[k*pixels.width+other];
      }
      out[k]=sum/band;
    }
    return out;
  };
  const drawProfile=(canvas,series,low,high)=>{
    const ctx=canvas.getContext('2d');const w=canvas.width,h=canvas.height;
    ctx.clearRect(0,0,w,h);
    ctx.strokeStyle='#e3e9f2';ctx.lineWidth=1;
    for(let i=1;i<4;i++) {ctx.beginPath();ctx.moveTo(0,h*i/4);ctx.lineTo(w,h*i/4);ctx.stroke();}
    const colour={before:'#8a97a8',after:'#1f8a4c'};
    for(const phase of ['before','after']) {
      const values=series[phase];if(!values||!values.length) continue;
      ctx.strokeStyle=colour[phase];ctx.lineWidth=2;ctx.beginPath();
      values.forEach((value,index)=>{
        const x=index/(values.length-1)*w;
        const y=h-4-Math.max(0,Math.min(1,(value-low)/Math.max(1e-6,high-low)))*(h-8);
        if(index===0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
      });
      ctx.stroke();
    }
  };
  const renderFlatVisuals=(beforeImage,afterImage)=>{
    const before=luminanceOf(beforeImage);const after=luminanceOf(afterImage);
    let low=Infinity;let high=-Infinity;
    for(const value of before.lum) {if(value<low) low=value;if(value>high) high=value;}
    for(const value of after.lum) {if(value<low) low=value;if(value>high) high=value;}
    drawHeat(heatBefore,before,low,high);drawHeat(heatAfter,after,low,high);
    for(const [axis,id] of [['x','calibration-demo-profile-x'],['y','calibration-demo-profile-y']]) {
      drawProfile($(id),{before:bandProfile(before,axis),after:bandProfile(after,axis)},low,high);
    }
  };
  const renderSummary=(record,exercise)=>{
    const box=$('calibration-demo-summary');if(!box) return;
    const card=(title,value,note)=>{const node=document.createElement('div');node.innerHTML='<small></small><strong></strong><span></span>';node.querySelector('small').textContent=title;node.querySelector('strong').textContent=value;node.querySelector('span').textContent=note;return node;};
    const percent=value=>new Intl.NumberFormat('zh-CN',{style:'percent',minimumFractionDigits:1,maximumFractionDigits:1}).format(value);
    const means=darkFrameMeans(exercise.darkCrop);
    const ccm=record.metrics.ccm_max_abs_error;
    box.replaceChildren(
      card('镜头阴影（四角 / 中心）',percent(exercise.flatCornerToCentre.before)+' → '+percent(exercise.flatCornerToCentre.after),'合成平场，同一张 RAW'),
      card('黑电平','R '+Math.round(means.R)+' · Gr '+Math.round(means.Gr)+' · Gb '+Math.round(means.Gb)+' · B '+Math.round(means.B)+' DN','暗场 8×8 逐通道均值'),
      card('色彩矩阵','ΔE00 '+record.metrics.de00.toFixed(2)+' · 最大误差 '+ccm.toFixed(3),'24 色卡，D50 3×3'),
      card('参数规模',record.metrics.parameter_count+' 项 · '+(record.modules?record.modules.length+' 个模块':''),'ISP Calibration Tool · '+record.commit.slice(0,7)),
    );
  };

  function updateSplit() {
    const before=Number(slider.value);
    image.style.setProperty('--split',before+'%');
    image.classList.toggle('hide-before-label',before<23);
    image.classList.toggle('hide-after-label',before>77);
    slider.setAttribute('aria-valuetext','校正前 '+before+'%，校正后 '+(100-before)+'%');
  }
  function placeSplit(event) {
    const bounds=image.getBoundingClientRect();
    slider.value=String(Math.round(100*(event.clientX-bounds.left)/bounds.width));
    updateSplit();
  }
  image.addEventListener('pointerdown',event=>{
    if(!event.isPrimary||event.button!==0) return;
    image.setPointerCapture(event.pointerId);
    if(event.pointerType==='mouse') slider.focus({preventScroll:true});
    placeSplit(event);
  });
  image.addEventListener('pointermove',event=>{
    if(image.hasPointerCapture(event.pointerId)) placeSplit(event);
  });
  slider.oninput=updateSplit;
  heat.onclick=()=>{
    const on=image.classList.toggle('show-heat');
    heat.setAttribute('aria-pressed',String(on));
    heatLegend.hidden=!on;
  };
  updateSplit();
  regions.onclick=()=>{
    const show=regionLayer.hidden;
    regionLayer.hidden=!show;
    regions.setAttribute('aria-pressed',String(show));
    regions.textContent=show?'隐藏取样区':'显示取样区';
  };
  $('calibration-demo-open-live').onclick=openWorkbench;

  function renderDarkExercise(darkCrop,table) {
    const original=Object.fromEntries(table.luts.map(lut=>[lut.name,lut.value]));
    const calculated=$('calibration-demo-calculated');
    const output=$('calibration-demo-values');
    const bayer=$('calibration-demo-bayer');
    const tiles=darkCrop.codes.map((_,index)=>{
      const channel=channels[channelAt(index%darkCrop.width,Math.floor(index/darkCrop.width))];
      const cell=element('i','','bayer-'+channel.toLowerCase());
      cell.title=channel+' · '+darkCrop.codes[index]+' DN';
      return cell;
    });
    bayer.replaceChildren(...tiles);
    const cells=channels.map(channel=>{
      const card=element('div','','dark-value bayer-'+channel.toLowerCase());
      const value=element('strong','—');
      card.append(element('span',channel),value);
      return [card,value];
    });
    output.replaceChildren(...cells.map(([card])=>card));
    const compute=(manual=false)=>{
      try {
        const values=Object.entries(darkFrameMeans(darkCrop));
        const matches=values.every(([channel,value])=>
          original['CALIBRATION_BLACK_LEVEL_'+channel.toUpperCase()]?.[1]===value);
        values.forEach(([,value],index)=>{cells[index][1].textContent=value+' DN';});
        calculated.textContent=(manual?'已重新在浏览器实算：':'浏览器实算均值：')+
          values.map(([channel,value])=>channel+' '+value).join(' · ')+' DN · '+
          (matches?'与上游标定表一致。':'与上游标定表有差异，请核对计算记录。');
      } catch {
        calculated.textContent='示例样本无法计算，请重新打开工作台。';
      }
    };
    $('calibration-demo-calculate').onclick=()=>compute(true);
    compute(false);
  }

  function renderCcmExercise(table,record) {
    const grid=$('calibration-demo-ccm-grid');
    const matrixBox=$('calibration-demo-ccm-matrix');
    const sliderCcm=$('calibration-demo-ccm-strength');
    const strengthOut=$('calibration-demo-ccm-strength-val');
    const metric=$('calibration-demo-ccm-metric');
    if(!grid||!matrixBox||!sliderCcm) return;
    const ccm=decodeCcmMatrix(table);
    const inv=invert3x3(ccm);
    const de00=record?.metrics?.de00;
    const maxErr=record?.metrics?.ccm_max_abs_error;
    if(metric) metric.textContent=Number.isFinite(de00)?'ΔE00 '+de00.toFixed(2)+(Number.isFinite(maxErr)?' · 最大残差 '+maxErr.toFixed(4):''):'已标定';
    const rawPatches=colorCheckerSrgb.map(([name,r,g,b])=>({
      name,
      raw:mul3(inv,[srgbToLinear(r),srgbToLinear(g),srgbToLinear(b)]),
    }));
    const patches=rawPatches.map(item=>{
      const tile=element('div','','ccm-patch');
      tile.title=item.name;
      tile.style.setProperty('--before',toCssRgb(item.raw));
      return tile;
    });
    grid.replaceChildren(...patches);
    const tbl=element('table','','calibration-table calibration-matrix');
    const head=tbl.createTHead().insertRow();
    for(const h of ['输出/输入','R','G','B']) { const th=element('th',h); th.scope='col'; head.append(th); }
    const tbody=tbl.createTBody();
    const cellRefs=[];
    ['R','G','B'].forEach((ch,r)=>{
      const tr=tbody.insertRow();
      const th=element('th',ch); th.scope='row'; tr.append(th);
      const rowCells=[];
      for(let c=0;c<3;c++) { const td=element('td'); tr.append(td); rowCells.push(td); }
      cellRefs.push(rowCells);
    });
    matrixBox.replaceChildren(tbl);
    const update=()=>{
      const t=Number(sliderCcm.value)/100;
      if(strengthOut) strengthOut.textContent=Math.round(t*100)+'%';
      const blended=ccm.map((row,r)=>row.map((val,c)=>(r===c?1:0)+t*(val-(r===c?1:0))));
      blended.forEach((row,r)=>row.forEach((val,c)=>{cellRefs[r][c].textContent=(val>=0?'+':'')+val.toFixed(3);}));
      rawPatches.forEach((item,index)=>{
        patches[index].style.setProperty('--after',toCssRgb(mul3(blended,item.raw)));
      });
    };
    sliderCcm.oninput=update;
    update();
  }

  function renderAwbExercise(table) {
    const tabs=$('calibration-demo-awb-lights');
    const before=$('calibration-demo-awb-before');
    const after=$('calibration-demo-awb-after');
    const gainsBox=$('calibration-demo-awb-gains');
    const caption=$('calibration-demo-awb-caption');
    if(!tabs||!before||!after||!gainsBox) return;
    const points=decodeAwbCurve(table);
    let active=points.length-1;
    const render=()=>{
      const p=points[active];
      for(const btn of tabs.querySelectorAll('button')) {
        const selected=Number(btn.dataset.index)===active;
        btn.className='button '+(selected?'primary':'ghost');
        btn.setAttribute('aria-pressed',String(selected));
      }
      const base=0.34;
      const raw=[base*p.rgRatio,base,base*p.bgRatio];
      const maxRaw=Math.max(0.01,...raw);
      const scale=0.62/maxRaw;
      before.style.backgroundColor=toCssRgb(raw.map(v=>v*scale));
      after.style.backgroundColor=toCssRgb([0.36,0.36,0.36]);
      gainsBox.replaceChildren();
      const maxGain=Math.max(2,p.redGain,p.greenGain,p.blueGain);
      for(const [ch,val,key] of [['R',p.redGain,'R'],['G',p.greenGain,'Gr'],['B',p.blueGain,'B']]) {
        const row=element('div','','calibration-channel-row');
        const meter=element('span','','calibration-channel-meter');
        const bar=element('span'); bar.dataset.channel=key; bar.style.width=(val/maxGain*100)+'%';
        meter.append(bar);
        row.append(element('dt',ch),meter,element('dd',val.toFixed(2)+'×','calibration-numeric'));
        gainsBox.append(row);
      }
      if(caption) caption.textContent=p.label+'（'+p.kelvin+' K）：未校正 R/G = '+p.rgRatio.toFixed(2)+'，B/G = '+p.bgRatio.toFixed(2)+'；乘以增益后三通道回归 1.00 : 1.00 : 1.00 中性灰。';
    };
    tabs.replaceChildren(...points.map((point,index)=>{
      const btn=element('button',point.kelvin+' K','button ghost');
      btn.type='button'; btn.dataset.index=String(index);
      btn.onclick=()=>{active=index;render();};
      return btn;
    }));
    render();
  }

  async function load() {
    if(loading||!result.hidden) return;
    loading=true;
    status.hidden=false;
    status.textContent='正在读取示例…';
    retry.hidden=true;
    try {
      const data=Promise.all(['result.json','exercise.json','static-calibrations.json'].map(async name=>{
        const response=await fetch('/calibration-demo/'+name,{signal:AbortSignal.timeout(10000)});
        if(!response.ok) throw new Error('calibration_demo_unavailable');
        return response.json();
      }));
      const previews=Promise.all(['before','after'].map(async phase=>{
        const preview=$('calibration-demo-'+phase);
        preview.src='/calibration-demo/flat-'+phase+'.png';
        await preview.decode();
      }));
      const [[record,exercise,table]]=await Promise.all([data,previews]);
      if(exercise.commit!==record.commit) throw new Error('invalid_calibration_exercise');
      const percent=new Intl.NumberFormat('zh-CN',{style:'percent',minimumFractionDigits:1,maximumFractionDigits:1});
      for(const [phase,label] of [['before','校正前'],['after','校正后']]) {
        const ratio=exercise.flatCornerToCentre[phase];
        $('calibration-demo-'+phase+'-label').textContent=label+' · '+percent.format(ratio);
        $('calibration-demo-'+phase+'-bar').style.setProperty('--brightness',Math.min(1,ratio)*100+'%');
      }
      renderSummary(record,exercise);
      renderFlatVisuals($('calibration-demo-before'),$('calibration-demo-after'));
      renderDarkExercise(exercise.darkCrop,table);
      renderCcmExercise(table,record);
      renderAwbExercise(table);
      $('calibration-demo-source').textContent='ISP Calibration Tool · '+record.commit.slice(0,7)+
        ' · 导出 '+record.metrics.parameter_count+' 项参数。两张图使用相同的显示曲线。';
      status.hidden=true;
      result.hidden=false;
    } catch {
      status.textContent='示例暂时无法读取。';
      retry.hidden=false;
    } finally {
      loading=false;
    }
  }
  retry.onclick=load;
  panel.addEventListener('toggle',()=>{if(panel.open) void load();});
  if(panel.open) void load();
}
