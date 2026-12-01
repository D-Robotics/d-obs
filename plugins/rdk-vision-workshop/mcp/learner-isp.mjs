import { isDeepStrictEqual } from 'node:util';

const fields=[
  ['exposureUs','曝光时间','曝光','us','exposure','manual_attr.exp_time'],
  ['gain','模拟增益','增益','×','exposure','manual_attr.again'],
  ['brightness','亮度','亮度','','cproc','manual_attr.bright'],
  ['contrast','对比度','对比度','','cproc','manual_attr.contrast'],
  ['saturation','饱和度','饱和度','','cproc','manual_attr.saturation'],
  ['hue','色调','色调','°','cproc','manual_attr.hue'],
  ['sharpness','锐度','锐度',''],
  ['whiteBalanceTemperature','白平衡 · 色温','白平衡','K'],
  ['redGain','白平衡 · 红通道增益','白平衡','×','awb','manual_attr.gain.rgain'],
  ['blueGain','白平衡 · 蓝通道增益','白平衡','×','awb','manual_attr.gain.bgain'],
];

const sharpness=[
  ['edgeAutoFirst','锐度 · AUTO（sharp_gain_0_0）','auto_attr.sharp_gain_0_0',0],
  ['edgeUp','锐度 · 上沿增益','manual_attr.enhancement_attr.sharp_gain.up',1],
  ['edgeDown','锐度 · 下沿增益','manual_attr.enhancement_attr.sharp_gain.down',1],
  ['edgeStrength','锐度 · 增强强度','manual_attr.enhancement_attr.strength',1],
];

const rangeIsValid=row=>[row?.value,row?.min,row?.max].every(Number.isFinite)&&
  row.min<row.max&&row.value>=row.min&&row.value<=row.max&&
  (row.step===undefined||Number.isFinite(row.step)&&row.step>0);

export function learnerOptions(config, controls, {nativeSharpness, rules=[]}={}) {
  const native=config.kind==='x5-hbn-isp-v2';
  const options=fields.flatMap(([id,label,group,unit,module,field])=>{
    const row=controls[id];
    if(!rangeIsValid(row)) return [];
    const location=native&&module?['modules',module,field]:['controls',id];
    const sdkValue=readValue(config,location);
    const scale=native&&id==='exposureUs'?1e6:1;
    const disabled=row.active===false?'manual_mode':row.writable!==true?'read_only':
      !Number.isFinite(sdkValue)||sdkValue*scale!==row.value?'snapshot_mismatch':undefined;
    return [{id,label,group,unit:unit||row.unit||'',location,scale,via:'control',
      value:row.value,min:row.min,max:row.max,step:row.step,
      precision:row.nativePrecision??(row.nativeName?.startsWith('hbn_isp_cproc_attr_t.manual_attr.')?'float32':undefined),
      linePeriod:row.nativeLinePeriodUs,fixedScale:row.nativeFixedScale,log2GainSteps:row.nativeLog2GainSteps, ...(disabled?{disabled}:{})}];
  });
  if(native&&!options.some(item=>item.id==='sharpness'&&!item.disabled)) {
    for(const [id,label,field,mode] of sharpness) {
      const location=['modules','edge_enhancement',field];
      const path='/'+location.join('/');
      const rule=rules.find(item=>item.path===path&&!item.transform);
      const row={...rule,value:readValue(config,location)};
      if(!rangeIsValid(row)) continue;
      options.push({id,label,group:'锐度',unit:'SDK',location,scale:1,via:'native',path,
        value:row.value,min:row.min,max:row.max,step:row.step,precision:rule.precision,
        ...(config.modules.edge_enhancement.mode!==mode?{disabled:'manual_mode'}:
          nativeSharpness!==true?{disabled:'native_service_missing'}:{})});
    }
  }
  return options;
}

export function publicLearnerOptions(options) {
  return options.map(({id,label,group,unit,value,min,max,step,linePeriod,fixedScale,log2GainSteps,disabled})=>
    ({id,label,group,unit,value,min,max,step,linePeriod,
      ...(fixedScale?{fixedScale}:{}),...(log2GainSteps?{log2GainSteps}:{}),disabled}));
}

export function readValue(config,location) {
  return location.reduce((value,key)=>value?.[key],config);
}

export function checkedLearnerValue(option, expected, requested) {
  if(!option||option.disabled) throw new Error('camera_learner_control_unavailable');
  if(expected!==option.value) throw new Error('camera_learner_control_changed');
  const {min,max,step,precision,linePeriod,fixedScale,log2GainSteps}=option;
  const aligned=value=>!step||Math.abs((value-min)/step-Math.round((value-min)/step))<1e-6;
  if(!Number.isFinite(requested)||requested<min||requested>max||!aligned(requested)) {
    throw new Error('camera_learner_value_out_of_range');
  }
  let normalized;
  if(Number.isFinite(linePeriod)&&linePeriod>0) {
    const lineSec=Math.fround(linePeriod/1e6);
    const lines=Math.round(requested/linePeriod);
    normalized=Math.fround(lineSec*lines)*1e6;
    if(normalized>max) normalized=Math.fround(lineSec*(lines-1))*1e6;
    if(normalized<min) normalized=Math.fround(lineSec*(lines+1))*1e6;
  } else if(Number.isSafeInteger(fixedScale)&&fixedScale>=1) {
    const idx=Math.round(requested*fixedScale);
    normalized=Math.fround(idx/fixedScale);
    if(normalized>max) normalized=Math.fround((idx-1)/fixedScale);
    if(normalized<min) normalized=Math.fround((idx+1)/fixedScale);
  } else if(Number.isSafeInteger(log2GainSteps)&&log2GainSteps>=1&&requested>0) {
    const idx=Math.round(Math.log2(requested)*log2GainSteps);
    normalized=Math.fround(Math.pow(2,idx/log2GainSteps));
    if(normalized>max) normalized=Math.fround(Math.pow(2,(idx-1)/log2GainSteps));
    if(normalized<min) normalized=Math.fround(Math.pow(2,(idx+1)/log2GainSteps));
  } else {
    normalized=precision==='seconds-float32-us'?Math.fround(requested/1e6)*1e6
      :precision==='float32'?Math.fround(requested):requested;
  }
  if(normalized<min||normalized>max||!aligned(normalized)) throw new Error('camera_learner_value_out_of_range');
  if(normalized===option.value) throw new Error('camera_learner_value_unchanged');
  return normalized;
}

export function singleFieldMatches(before, after, option, value) {
  const expected=structuredClone(before);
  const field=option.location.at(-1);
  readValue(expected,option.location.slice(0,-1))[field]=value/option.scale;
  return isDeepStrictEqual(expected,after);
}

export const MULTI_TUNE_FIELDS = Object.freeze([
  'exposureUs', 'gain', 'redGain', 'blueGain',
  'brightness', 'contrast', 'saturation', 'hue',
]);

/**
 * Safely clamp & quantize any requested numeric value to the exact hardware grid
 * (sensor line period, Q3.5 log2 gain, Q2.10 AWB fixed scale, float32 CPROC step).
 */
export function quantizeControlToHardware(row, requested) {
  if (!row || !Number.isFinite(requested) || !Number.isFinite(row.min) || !Number.isFinite(row.max)) {
    throw new Error('camera_learner_control_unavailable');
  }
  const clamped = Math.min(row.max, Math.max(row.min, requested));
  const { min, max, step, nativePrecision: precision, nativeLinePeriodUs: linePeriod,
    nativeFixedScale: fixedScale, nativeLog2GainSteps: log2GainSteps } = row;
  let normalized = clamped;
  if (Number.isFinite(linePeriod) && linePeriod > 0) {
    const lineSec = Math.fround(linePeriod / 1e6);
    const lines = Math.round(clamped / linePeriod);
    normalized = Math.fround(lineSec * lines) * 1e6;
    if (normalized > max) normalized = Math.fround(lineSec * (lines - 1)) * 1e6;
    if (normalized < min) normalized = Math.fround(lineSec * (lines + 1)) * 1e6;
  } else if (Number.isSafeInteger(fixedScale) && fixedScale >= 1) {
    const idx = Math.round(clamped * fixedScale);
    normalized = Math.fround(idx / fixedScale);
    if (normalized > max) normalized = Math.fround((idx - 1) / fixedScale);
    if (normalized < min) normalized = Math.fround((idx + 1) / fixedScale);
  } else if (Number.isSafeInteger(log2GainSteps) && log2GainSteps >= 1 && clamped > 0) {
    const idx = Math.round(Math.log2(clamped) * log2GainSteps);
    normalized = Math.fround(Math.pow(2, idx / log2GainSteps));
    if (normalized > max) normalized = Math.fround(Math.pow(2, (idx - 1) / log2GainSteps));
    if (normalized < min) normalized = Math.fround(Math.pow(2, (idx + 1) / log2GainSteps));
  } else if (Number.isFinite(step) && step > 0) {
    const steps = Math.round((clamped - min) / step);
    normalized = min + steps * step;
    if (precision === 'float32' || row.nativeName?.startsWith('hbn_isp_cproc_attr_t.manual_attr.')) {
      normalized = Math.fround(normalized);
    } else {
      normalized = Number(normalized.toFixed(6));
    }
  } else if (precision === 'float32' || row.nativeName?.startsWith('hbn_isp_cproc_attr_t.manual_attr.')) {
    normalized = Math.fround(clamped);
  }
  return Math.min(max, Math.max(min, normalized));
}

/**
 * Translate real X5 frame telemetry + natural-language goal + live sensor controls
 * into safe, hardware-quantized multi-parameter X5 register targets.
 */
export function planHardwareIspFromFrame(metrics, controls, goalText = '') {
  const goal = String(goalText || '').trim();
  const proposed = {};
  const rationale = [];
  const autoModeSwitches = [];

  const wantBrighter = /亮|暗|黑|提亮|救暗|看不清|brighter|dark|lift/i.test(goal);
  const wantDarker = /压暗|太亮|过曝|压高光|防过曝|darker|overexpos/i.test(goal);
  const wantCooler = /去黄|冷一点|偏黄|偏暖|中性白|白平衡|cooler|yellow|warm cast|wb/i.test(goal);
  const wantWarmer = /暖一点|偏蓝|偏冷|warmer|blue cast/i.test(goal);
  const wantDehaze = /去雾|去灰|通透|反差|对比|dehaze|contrast/i.test(goal);
  const wantVivid = /鲜艳|饱和|生动|vivid|saturat/i.test(goal);
  const wantNatural = /自然|淡一点|别太艳|natural/i.test(goal);

  // 1. Exposure & Analog Gain
  const expRow = controls?.exposureUs;
  const gainRow = controls?.gain;
  if (expRow && Number.isFinite(expRow.value) && expRow.min < expRow.max) {
    if (metrics.meanLuma < 88 || wantBrighter) {
      const factor = metrics.meanLuma < 65 ? 2.1 : metrics.meanLuma < 88 ? 1.55 : 1.35;
      const targetExp = quantizeControlToHardware(expRow, expRow.value * factor);
      if (Math.abs(targetExp - expRow.value) > 100) {
        proposed.exposureUs = targetExp;
        rationale.push(`画面均亮 ${metrics.meanLuma} 偏暗，将曝光时间由 ${(expRow.value / 1000).toFixed(1)} ms 提升至 ${(targetExp / 1000).toFixed(1)} ms`);
        if (controls.autoExposure?.value === true) autoModeSwitches.push('autoExposure -> false');
      } else if (gainRow && Number.isFinite(gainRow.value) && gainRow.max > gainRow.value) {
        const targetGain = quantizeControlToHardware(gainRow, Math.min(gainRow.max, gainRow.value * 1.6));
        if (Math.abs(targetGain - gainRow.value) > 0.05) {
          proposed.gain = targetGain;
          rationale.push(`曝光时间已接近上限，小幅提高模拟增益 ${gainRow.value.toFixed(2)}× → ${targetGain.toFixed(2)}×`);
          if (controls.autoExposure?.value === true) autoModeSwitches.push('autoExposure -> false');
        }
      }
    } else if (metrics.meanLuma > 180 || metrics.clipPct > 8 || wantDarker) {
      const factor = metrics.clipPct > 12 ? 0.55 : 0.72;
      const targetExp = quantizeControlToHardware(expRow, expRow.value * factor);
      if (Math.abs(targetExp - expRow.value) > 100) {
        proposed.exposureUs = targetExp;
        rationale.push(`画面偏亮/高光裁切 ${metrics.clipPct}%，将曝光时间由 ${(expRow.value / 1000).toFixed(1)} ms 回调至 ${(targetExp / 1000).toFixed(1)} ms`);
        if (controls.autoExposure?.value === true) autoModeSwitches.push('autoExposure -> false');
      }
    }
  }

  // 2. Hardware AWB (redGain / blueGain)
  const rRow = controls?.redGain;
  const bRow = controls?.blueGain;
  const wbDiff = metrics.wbCastIndex ?? 0;
  if (rRow && bRow && Number.isFinite(rRow.value) && Number.isFinite(bRow.value)) {
    if (wbDiff > 20 || (wantCooler && wbDiff > 6)) {
      const ratio = Math.min(1.65, Math.max(1.12, 1 + (wbDiff / 180)));
      const nextR = quantizeControlToHardware(rRow, rRow.value / Math.sqrt(ratio));
      const nextB = quantizeControlToHardware(bRow, bRow.value * ratio);
      if (Math.abs(nextR - rRow.value) > 0.02) proposed.redGain = nextR;
      if (Math.abs(nextB - bRow.value) > 0.02) proposed.blueGain = nextB;
      if (proposed.redGain !== undefined || proposed.blueGain !== undefined) {
        rationale.push(`检测到偏暖黄（R-B=${wbDiff}），调整 AWB 增益 R:${rRow.value.toFixed(2)}→${(proposed.redGain ?? rRow.value).toFixed(2)}、B:${bRow.value.toFixed(2)}→${(proposed.blueGain ?? bRow.value).toFixed(2)}`);
        if (controls.autoWhiteBalance?.value === true) autoModeSwitches.push('autoWhiteBalance -> false');
      }
    } else if (wbDiff < -20 || (wantWarmer && wbDiff < -6)) {
      const ratio = Math.min(1.65, Math.max(1.12, 1 + (Math.abs(wbDiff) / 180)));
      const nextR = quantizeControlToHardware(rRow, rRow.value * ratio);
      const nextB = quantizeControlToHardware(bRow, bRow.value / Math.sqrt(ratio));
      if (Math.abs(nextR - rRow.value) > 0.02) proposed.redGain = nextR;
      if (Math.abs(nextB - bRow.value) > 0.02) proposed.blueGain = nextB;
      if (proposed.redGain !== undefined || proposed.blueGain !== undefined) {
        rationale.push(`检测到偏冷蓝（R-B=${wbDiff}），调整 AWB 增益 R:${rRow.value.toFixed(2)}→${(proposed.redGain ?? rRow.value).toFixed(2)}、B:${bRow.value.toFixed(2)}→${(proposed.blueGain ?? bRow.value).toFixed(2)}`);
        if (controls.autoWhiteBalance?.value === true) autoModeSwitches.push('autoWhiteBalance -> false');
      }
    }
  }

  // 3. Hardware CPROC (contrast / saturation / brightness)
  const cRow = controls?.contrast;
  const sRow = controls?.saturation;
  const brRow = controls?.brightness;
  if (cRow && Number.isFinite(cRow.value) && (metrics.hazeScore >= 0.42 || wantDehaze || metrics.contrastStd < 38)) {
    const nextC = quantizeControlToHardware(cRow, Math.min(cRow.max, Math.max(cRow.value + 0.18, 1.18)));
    if (Math.abs(nextC - cRow.value) > 0.02) {
      proposed.contrast = nextC;
      rationale.push(`画面反差偏平（标准差 ${metrics.contrastStd}），提升硬件对比度至 ${nextC.toFixed(2)}`);
    }
    if (brRow && Number.isFinite(brRow.value) && metrics.p05Luma > 34) {
      const nextBr = quantizeControlToHardware(brRow, brRow.value - 8);
      if (Math.abs(nextBr - brRow.value) >= 1) {
        proposed.brightness = nextBr;
        rationale.push(`黑位偏高（P05=${metrics.p05Luma}），下压硬件亮度至 ${nextBr}`);
      }
    }
  }
  if (sRow && Number.isFinite(sRow.value)) {
    if (wantVivid || (metrics.meanSat < 22 && !wantNatural)) {
      const nextS = quantizeControlToHardware(sRow, Math.min(sRow.max, Math.max(sRow.value + 0.20, 1.22)));
      if (Math.abs(nextS - sRow.value) > 0.02) {
        proposed.saturation = nextS;
        rationale.push(`色彩偏淡（饱和度 ${metrics.meanSat}），提升硬件饱和度至 ${nextS.toFixed(2)}`);
      }
    } else if (wantNatural && sRow.value > 1.05) {
      const nextS = quantizeControlToHardware(sRow, Math.max(sRow.min, sRow.value - 0.15));
      if (Math.abs(nextS - sRow.value) > 0.02) {
        proposed.saturation = nextS;
        rationale.push(`按自然色彩偏好回调硬件饱和度至 ${nextS.toFixed(2)}`);
      }
    }
  }

  if (Object.keys(proposed).length === 0 && cRow && Number.isFinite(cRow.value)) {
    const nextC = quantizeControlToHardware(cRow, Math.min(cRow.max, cRow.value + 0.1));
    if (Math.abs(nextC - cRow.value) > 0.01) {
      proposed.contrast = nextC;
      rationale.push(`当前画面基线已较均衡，建议轻度增强对比度至 ${nextC.toFixed(2)} 提升通透感`);
    }
  }

  return {
    proposedValues: proposed,
    autoModeSwitches,
    rationale,
  };
}
