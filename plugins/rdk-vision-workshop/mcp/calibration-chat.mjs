import { cameraIdPattern } from './steps.mjs';

const id=new RegExp(cameraIdPattern);
const mode=/^[A-Za-z0-9_-]{1,128}$/;
const engines=['ispstudio','ispcal-lsc','numpy'];
const idSchema={type:'string',pattern:cameraIdPattern};
const num=(min,max)=>({type:'number',minimum:min,maximum:max});
const blackLevelsSchema={type:'object',properties:{R:num(0,65534),Gr:num(0,65534),Gb:num(0,65534),B:num(0,65534)},
  required:['R','Gr','Gb','B'],additionalProperties:false};
const roiSchema={type:'object',properties:{
  x:{type:'integer',minimum:0,multipleOf:2},y:{type:'integer',minimum:0,multipleOf:2},
  width:{type:'integer',minimum:4,multipleOf:2},height:{type:'integer',minimum:4,multipleOf:2}},
  required:['x','y','width','height'],additionalProperties:false};
const schema=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});

export const calibrationStatusSchema=schema({
  action:{type:'string',enum:['overview','task','result','apply_plan']},
  experimentId:idSchema,taskId:idSchema,
});
export const calibrationActionSchema=schema({
  action:{type:'string',enum:['create_dark','create_lsc','create_awb','create_ccm','run']},
  experimentId:idSchema,taskId:idSchema,
  engine:{type:'string',enum:engines},
  sampleIds:{type:'array',items:idSchema,minItems:3,maxItems:32,uniqueItems:true},
  sensorMode:{type:'string',pattern:mode.source},
  darkConfirmed:{type:'boolean',const:true},
  illuminantId:{type:'string',pattern:mode.source},
  luxSamples:{type:'array',items:{type:'number',exclusiveMinimum:0},minItems:5,maxItems:256},
  blackLevels:blackLevelsSchema,
  grid:{type:'object',properties:{rows:{type:'integer',minimum:2,maximum:33},cols:{type:'integer',minimum:2,maximum:33}},
    required:['rows','cols'],additionalProperties:false},
  groups:{type:'array',minItems:2,maxItems:8,items:{type:'object',properties:{
    illuminantId:{type:'string',pattern:mode.source},
    colorTemperatureK:num(1000,25000),
    roi:roiSchema,
    sampleIds:{type:'array',items:idSchema,minItems:3,maxItems:16,uniqueItems:true}},
    required:['illuminantId','colorTemperatureK','roi','sampleIds'],additionalProperties:false}},
  assetId:idSchema,
},['action','experimentId']);

function fields(data,allowed) {
  if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).some(key=>!allowed.includes(key))) {
    throw new Error('camera_calibration_invalid');
  }
}
const validId=value=>typeof value==='string'&&id.test(value);
const validMode=value=>typeof value==='string'&&mode.test(value);
const validBlack=bl=>Boolean(bl&&typeof bl==='object'&&!Array.isArray(bl)&&
  ['R','Gr','Gb','B'].every(ch=>typeof bl[ch]==='number'&&Number.isFinite(bl[ch])&&bl[ch]>=0&&bl[ch]<=65534));
const validRoi=r=>Boolean(r&&typeof r==='object'&&!Array.isArray(r)&&
  Number.isInteger(r.x)&&r.x>=0&&r.x%2===0&&Number.isInteger(r.y)&&r.y>=0&&r.y%2===0&&
  Number.isInteger(r.width)&&r.width>=4&&r.width%2===0&&Number.isInteger(r.height)&&r.height>=4&&r.height%2===0);
const validSamples=(list,min=3,max=32)=>Array.isArray(list)&&list.length>=min&&list.length<=max&&
  list.every(validId)&&new Set(list).size===list.length;

export function pickCalibrationEngine(operation, requested, availableEngines=[]) {
  const ready=new Set((availableEngines??[]).filter(e=>e?.available).map(e=>e.id));
  if(requested!==undefined) {
    if(!engines.includes(requested)) throw new Error('camera_calibration_invalid');
    if(requested==='ispcal-lsc'&&operation!=='lsc') throw new Error('camera_calibration_invalid');
    return requested;
  }
  if(operation==='lsc') {
    if(ready.has('ispcal-lsc')) return 'ispcal-lsc';
    if(ready.has('ispstudio')) return 'ispstudio';
    return 'numpy';
  }
  return ready.has('ispstudio')?'ispstudio':'numpy';
}

export function validateCalibrationStatus(data) {
  fields(data,['action','experimentId','taskId']);
  const action=data.action===undefined?'overview':data.action;
  if(action==='overview') {
    if(data.taskId!==undefined||data.experimentId!==undefined&&!validId(data.experimentId)) {
      throw new Error('camera_calibration_invalid');
    }
  } else if(!['task','result','apply_plan'].includes(action)||!validId(data.taskId)||!validId(data.experimentId)) {
    throw new Error('camera_calibration_invalid');
  }
  return {...data,action};
}

export function validateCalibrationAction(data) {
  const action=data?.action;
  if(action==='create_dark') {
    fields(data,['action','experimentId','sampleIds','sensorMode','darkConfirmed','engine']);
    if(data.darkConfirmed!==true) throw new Error('vision_calibration_blocked_light_dark_capture_required');
    if(!validSamples(data.sampleIds)||!validMode(data.sensorMode)) throw new Error('camera_calibration_invalid');
    if(data.engine!==undefined&&!['ispstudio','numpy'].includes(data.engine)) throw new Error('camera_calibration_invalid');
  } else if(action==='create_lsc') {
    fields(data,['action','experimentId','sampleIds','sensorMode','illuminantId','luxSamples','blackLevels','grid','engine']);
    if(!validSamples(data.sampleIds)||!validMode(data.sensorMode)||!validMode(data.illuminantId)||
      !validBlack(data.blackLevels)||!Array.isArray(data.luxSamples)||data.luxSamples.length<5||data.luxSamples.length>256||
      data.luxSamples.some(v=>typeof v!=='number'||!Number.isFinite(v)||v<=0)||
      !data.grid||!Number.isInteger(data.grid.rows)||!Number.isInteger(data.grid.cols)||
      data.grid.rows<2||data.grid.rows>33||data.grid.cols<2||data.grid.cols>33) {
      throw new Error('camera_calibration_invalid');
    }
    if(data.engine!==undefined&&!engines.includes(data.engine)) throw new Error('camera_calibration_invalid');
  } else if(action==='create_awb') {
    fields(data,['action','experimentId','sensorMode','blackLevels','groups','engine']);
    if(!validMode(data.sensorMode)||!validBlack(data.blackLevels)||
      !Array.isArray(data.groups)||data.groups.length<2||data.groups.length>8) {
      throw new Error('camera_calibration_invalid');
    }
    const seenSamples=new Set(),seenLights=new Set();
    for(const g of data.groups) {
      if(!g||typeof g!=='object'||!validMode(g.illuminantId)||seenLights.has(g.illuminantId)||
        typeof g.colorTemperatureK!=='number'||!Number.isFinite(g.colorTemperatureK)||
        g.colorTemperatureK<1000||g.colorTemperatureK>25000||!validSamples(g.sampleIds,3,16)) {
        throw new Error('camera_calibration_invalid');
      }
      if(!validRoi(g.roi)) throw new Error('vision_calibration_roi_bounds_or_bayer_alignment_invalid');
      seenLights.add(g.illuminantId);
      for(const sid of g.sampleIds) {
        if(seenSamples.has(sid)) throw new Error('camera_calibration_invalid');
        seenSamples.add(sid);
      }
    }
    if(seenSamples.size>32) throw new Error('camera_calibration_invalid');
    if(data.engine!==undefined&&!['ispstudio','numpy'].includes(data.engine)) throw new Error('camera_calibration_invalid');
  } else if(action==='create_ccm') {
    fields(data,['action','experimentId','assetId','engine']);
    if(!validId(data.assetId)) throw new Error('camera_calibration_invalid');
    if(data.engine!==undefined&&!['ispstudio','numpy'].includes(data.engine)) throw new Error('camera_calibration_invalid');
  } else {
    fields(data,['action','experimentId','taskId']);
    if(action!=='run'||!validId(data.taskId)) throw new Error('camera_calibration_invalid');
  }
  if(!validId(data.experimentId)) throw new Error('camera_calibration_invalid');
  return data;
}

export function calibrationCaptureMetadata(sample) {
  const {exposureUs,gain}=sample?.metadata??{};
  if(Number.isFinite(exposureUs)&&exposureUs>=1&&exposureUs<=60_000_000&&
    Number.isFinite(gain)&&gain>=.0001&&gain<=65_536) return {exposureUs,analogGain:gain};
}

export function darkTaskInput(args,catalog) {
  const engine=pickCalibrationEngine('blc',args.engine,catalog.engines);
  const inputs=args.sampleIds.map(sampleId=>{
    const sample=catalog.samples.find(item=>item.id===sampleId);
    const metadata=calibrationCaptureMetadata(sample);
    if(!metadata) throw new Error('camera_calibration_sample_unavailable');
    return {sampleId,capture:{target:'lens_covered_dark',source:'recorded-camera-artifact',
      preprocessing:'sensor_raw_unprocessed',sensorMode:args.sensorMode,...metadata,lightBlocked:true}};
  });
  return {operation:'blc',engine,inputs};
}

export function lscTaskInput(args,catalog) {
  const engine=pickCalibrationEngine('lsc',args.engine,catalog.engines);
  const inputs=args.sampleIds.map(sampleId=>{
    const sample=catalog.samples.find(item=>item.id===sampleId);
    const metadata=calibrationCaptureMetadata(sample);
    if(!metadata) throw new Error('camera_calibration_sample_unavailable');
    return {sampleId,capture:{target:'neutral_uniform_flat_field',source:'recorded-camera-artifact',
      preprocessing:'sensor_raw_unprocessed',sensorMode:args.sensorMode,...metadata,
      illuminantId:args.illuminantId,
      illuminationUniformity:{method:'independent_meter_grid',luxSamples:args.luxSamples}}};
  });
  return {operation:'lsc',engine,inputs,options:{blackLevels:args.blackLevels,grid:args.grid}};
}

export function awbTaskInput(args,catalog) {
  const engine=pickCalibrationEngine('awb',args.engine,catalog.engines);
  const inputs=[];
  for(const group of args.groups) {
    for(const sampleId of group.sampleIds) {
      const sample=catalog.samples.find(item=>item.id===sampleId);
      const metadata=calibrationCaptureMetadata(sample);
      if(!metadata) throw new Error('camera_calibration_sample_unavailable');
      inputs.push({sampleId,capture:{target:'neutral_gray_card',source:'recorded-camera-artifact',
        preprocessing:'sensor_raw_unprocessed',sensorMode:args.sensorMode,...metadata,
        illuminantId:group.illuminantId,colorTemperatureK:group.colorTemperatureK,roi:group.roi}});
    }
  }
  return {operation:'awb',engine,inputs,options:{blackLevels:args.blackLevels}};
}

export function ccmTaskInput(args,catalog) {
  const engine=pickCalibrationEngine('ccm',args.engine,catalog.engines);
  const asset=catalog.assets?.find(item=>item.id===args.assetId);
  if(!asset) throw new Error('camera_calibration_sample_unavailable');
  return {operation:'ccm',engine,inputs:[{artifactId:asset.id}]};
}

export function matchingDarkTask(task,input) {
  if(task.engine!==input.engine||task.operation!==input.operation||
    JSON.stringify(task.options??{})!==JSON.stringify(input.options??{})||
    task.inputs?.length!==input.inputs.length) return false;
  return input.inputs.every(item=>task.inputs.some(stored=>
    stored.artifactId===(item.sampleId??item.artifactId)&&
    JSON.stringify(stored.capture??null)===JSON.stringify(item.capture??null)));
}

export function summarizeCalibrationTask(task) {
  const {id,operation,status,engine,engineSourceSha256,result,error,attempt,inputs}=task;
  return {id,operation,status,engine,engineSourceSha256,attempt,inputCount:inputs?.length,result,error};
}

export function summarizeCalibration(action,data,experimentId) {
  if(action==='overview') {
    const {engines,tasks,assets,samples,frames}=data;
    return {engines,counts:{tasks:tasks.length,measurementAssets:assets.length,rawSamples:samples.length,frames:frames.length},
      tasks:tasks.slice(-16).reverse().map(summarizeCalibrationTask),
      rawSamples:samples.slice(-32).reverse().map(sample=>({id:sample.id,scene:sample.metadata?.scene,source:sample.source,
        sha256:sample.hash,...calibrationCaptureMetadata(sample)})),
      measurementAssets:assets.slice(-16).reverse().map(({id,kind,sha256})=>({id,kind,sha256}))};
  }
  if(action==='task') return {task:summarizeCalibrationTask(data.task),pendingRequest:data.pendingRequest};
  if(action==='result') {
    const {operation,executor,format,algorithm,hardwareVerification,qualityVerification,outputSha256,
      taskManifestSha256,inputArtifacts,parameters}=data.result;
    return {result:{operation,executor,format,algorithm,hardwareVerification,qualityVerification,outputSha256,
      taskManifestSha256,inputArtifacts,method:parameters.method,
      ...(['blc','ccm','awb'].includes(operation)?{values:parameters.values}:{fullParameters:'workbench_download'})}};
  }
  const {taskId,operation,status,mappingAvailability,runtimeMapping,hardwareVerification,qualityVerification,
    writesDevice,prerequisites}=data.plan;
  const awbIlluminants=Array.isArray(data.plan?.availableIlluminantIds)?data.plan.availableIlluminantIds
    :Array.isArray(data.plan?.illuminantIds)?data.plan.illuminantIds:undefined;
  const nextDeviceTool=runtimeMapping?.status==='declared'&&experimentId&&taskId
    ?{tool:'vision_calibration_apply',
      arguments:{experimentId,taskId,...(operation==='awb'?{options:{illuminantId:awbIlluminants?.[0]??'<光源ID>'}}:{})},
      ...(awbIlluminants?.length?{availableIlluminantIds:awbIlluminants}:{}),
      note:operation==='awb'
        ?'AWB 标定含多光源结果，需先核对 result 中的 illuminantId，经学员明确确认后带 options:{illuminantId} 由相机插件 vision_calibration_apply 执行上板并拍验证帧。'
        :'需经学员明确确认后由相机插件设备写工具执行上板并拍验证帧。'}
    :undefined;
  return {plan:{taskId,operation,status,mappingAvailability,runtimeMapping,hardwareVerification,qualityVerification,
    writesDevice,prerequisites,...(nextDeviceTool?{nextDeviceTool}:{})}};
}
