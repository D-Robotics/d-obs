import { cameraIdPattern } from './steps.mjs';

const id=new RegExp(cameraIdPattern);
const mode=/^[A-Za-z0-9_-]{1,128}$/;
const idSchema={type:'string',pattern:cameraIdPattern};
const schema=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});

export const calibrationStatusSchema=schema({
  action:{type:'string',enum:['overview','task','result','apply_plan']},
  experimentId:idSchema,taskId:idSchema,
});
export const calibrationActionSchema=schema({
  action:{type:'string',enum:['create_dark','run']},experimentId:idSchema,taskId:idSchema,
  sampleIds:{type:'array',items:idSchema,minItems:3,maxItems:32,uniqueItems:true},
  sensorMode:{type:'string',pattern:mode.source},darkConfirmed:{type:'boolean',const:true},
},['action','experimentId']);

function fields(data,allowed) {
  if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).some(key=>!allowed.includes(key))) {
    throw new Error('camera_calibration_invalid');
  }
}
const validId=value=>typeof value==='string'&&id.test(value);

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
  if(data?.action==='create_dark') {
    fields(data,['action','experimentId','sampleIds','sensorMode','darkConfirmed']);
    if(data.darkConfirmed!==true) throw new Error('vision_calibration_blocked_light_dark_capture_required');
    if(!Array.isArray(data.sampleIds)||data.sampleIds.length<3||data.sampleIds.length>32||
      !data.sampleIds.every(validId)||new Set(data.sampleIds).size!==data.sampleIds.length||
      typeof data.sensorMode!=='string'||!mode.test(data.sensorMode)) {
      throw new Error('camera_calibration_invalid');
    }
  } else {
    fields(data,['action','experimentId','taskId']);
    if(data.action!=='run'||!validId(data.taskId)) throw new Error('camera_calibration_invalid');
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
  const inputs=args.sampleIds.map(sampleId=>{
    const sample=catalog.samples.find(item=>item.id===sampleId);
    const metadata=calibrationCaptureMetadata(sample);
    if(!metadata) throw new Error('camera_calibration_sample_unavailable');
    return {sampleId,capture:{target:'lens_covered_dark',source:'recorded-camera-artifact',
      preprocessing:'sensor_raw_unprocessed',sensorMode:args.sensorMode,...metadata,lightBlocked:true}};
  });
  return {operation:'blc',engine:'ispstudio',inputs};
}

export function matchingDarkTask(task,input) {
  if(task.engine!==input.engine||task.operation!==input.operation||
    Object.keys(task.options??{}).length||task.inputs?.length!==input.inputs.length) return false;
  return input.inputs.every(({sampleId,capture})=>task.inputs.some(stored=>stored.artifactId===sampleId&&
    Object.entries(capture).every(([key,value])=>stored.capture?.[key]===value)));
}

export function summarizeCalibrationTask(task) {
  const {id,operation,status,engine,engineSourceSha256,result,error,attempt,inputs}=task;
  return {id,operation,status,engine,engineSourceSha256,attempt,inputCount:inputs?.length,result,error};
}

export function summarizeCalibration(action,data) {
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
      ...(['blc','ccm'].includes(operation)?{values:parameters.values}:{fullParameters:'workbench_download'})}};
  }
  const {taskId,operation,status,mappingAvailability,runtimeMapping,hardwareVerification,qualityVerification,
    writesDevice,prerequisites}=data.plan;
  return {plan:{taskId,operation,status,mappingAvailability,runtimeMapping,hardwareVerification,qualityVerification,
    writesDevice,prerequisites}};
}
