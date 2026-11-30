import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

function readImage(name,label) {
  const bytes=readFileSync(new URL('../web/isp-example/'+name+'.png',import.meta.url));
  return {bytes,sha256:createHash('sha256').update(bytes).digest('hex'),label};
}

export function ispExample(args) {
  if(Object.keys(args).some(key=>key!=='gamma')) throw new Error('invalid_arguments');
  const {gamma=1}=args;
  const index=Math.round(gamma*20);
  if(typeof gamma!=='number'||!Number.isFinite(gamma)||index<11||index>29||
      Math.abs(gamma-index/20)>1e-9) throw new Error('isp_example_gamma_out_of_range');
  // Individual frames are lossless exports of the course deck's Gamma canvas.
  const baseline=readImage('gamma-20','课堂合成测试卡 · Gamma 1.00');
  const images=[baseline];
  const caption='Gamma 1.00 → '+(index/20).toFixed(2);
  const preview=index===20?baseline:readImage('compare-'+index,'课堂合成测试卡 · '+caption);
  if(index!==20) images.push(readImage('gamma-'+index,'课堂合成测试卡 · Gamma '+(index/20).toFixed(2)));
  return {status:{source:'synthetic_course_chart',parameter:'gamma',baseline:1,gamma:index/20,
    range:{min:0.55,max:1.45,step:0.05},deviceUsed:false,
    observation:'比较暗部笔画、背景细纹和亮部阶梯。'},images,preview};
}
