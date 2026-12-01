import { createCompareStage } from '/image-compare.mjs';

const demoRoot='/isp-demo/';
export async function renderIspDemo({$,element,button}) {
  const tabs=$('isp-demo-tabs'), panel=$('isp-demo-panel');
  try {
    const response=await fetch(demoRoot+'manifest.json');
    if(!response.ok) throw new Error();
    const {samples}=await response.json();
    const stage=createCompareStage({element,button,defaultMode:'split',showHistogram:true,showLoupe:true});
    const controls=samples.map(sample=>button(sample.title,()=>select(sample),'ghost'));
    tabs.replaceChildren(...controls);
    function select(sample) {
      for(const [index,control] of controls.entries()) {
        const selected=samples[index]===sample;
        control.setAttribute('aria-pressed',String(selected));
        control.className='button '+(selected?'primary':'ghost');
      }
      stage.setImages({
        beforeSrc:demoRoot+sample.before.image,
        afterSrc:demoRoot+sample.after.image,
        beforeLabel:'调前 · '+sample.before.value,
        afterLabel:'调后 · '+sample.after.value,
        beforeMeta:sample.before.field+' · 回读 '+sample.before.readbackHash.slice(0,12),
        afterMeta:sample.after.field+' · 回读 '+sample.after.readbackHash.slice(0,12),
        beforeAlt:sample.title+' · 调前实拍',
        afterAlt:sample.title+' · 调后实拍',
      });
      stage.setPosition(50);
      const source=element('div',sample.device+' · '+sample.date+' · '+sample.source,'isp-demo-source');
      const detail=element('a','下载实拍与参数索引','button plain');
      detail.href=demoRoot+'manifest.json';detail.download='讲师-ISP实拍回读索引.json';
      panel.replaceChildren(element('p',sample.context,'action-copy'),stage.root,
        element('p',sample.observation,'isp-demo-observation'),source,detail);
    }
    select(samples[0]);
  } catch {panel.replaceChildren(element('p','演示素材加载失败，请重新打开课堂工作台。','capture-error'));}
}
