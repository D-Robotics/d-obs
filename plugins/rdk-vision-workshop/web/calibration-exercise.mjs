const channels=['R','Gr','Gb','B'];
const channelAt=(x,y)=>2*(y%2)+x%2;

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
  let loading=false;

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
      renderDarkExercise(exercise.darkCrop,table);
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
