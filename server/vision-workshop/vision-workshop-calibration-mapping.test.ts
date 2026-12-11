import test from 'node:test';
import assert from 'node:assert/strict';
import { visionCalibrationMapping, visionCalibrationApplyOptions, VISION_CALIBRATION_KINDS } from './vision-workshop-calibration-mapping.js';
import type { VisionDeviceProfile } from './vision-workshop-device.js';
import type { VisionExperiment, VisionDeviceRun } from './vision-workshop-service.js';

const profile: VisionDeviceProfile = {id:'fixture',label:'binding-declaration-only',board:'Fixture board',sensorModel:'Fixture sensor',sdkVersion:'fixture-sdk',operations:['probe','calibration_apply']};
function experiment(...runs: VisionDeviceRun[]): VisionExperiment {
  return {targetId:profile.id,board:profile.board,sensorModel:profile.sensorModel,sdkVersion:profile.sdkVersion,deviceRuns:runs} as VisionExperiment;
}
function probe(bindings?: unknown, extra: Partial<VisionDeviceRun> = {}): VisionDeviceRun {
  return {id:'probe-1',adapterId:profile.id,board:profile.board,sensorModel:profile.sensorModel,sdkVersion:profile.sdkVersion,
    operation:'probe',status:'completed',createdAt:'2026-11-01T13:00:00Z',evidence:{result:{facts:{nativeSdkAvailable:true,...(bindings === undefined ? {} : {calibrationBindings:bindings})}}},...extra} as VisionDeviceRun;
}
test('adapter declaration never implies all four private SDK bindings exist',()=>{
  for(const kind of VISION_CALIBRATION_KINDS){
    assert.equal(visionCalibrationMapping(experiment(),profile,kind).status,'unknown');
    const missing=visionCalibrationMapping(experiment(probe([])),profile,kind);
    assert.equal(missing.status,'unavailable');assert.equal(missing.reason,'saved_sdk_binding_missing');assert.equal(missing.probeRunId,'probe-1');
  }
  const scoped=experiment(probe(['awb']));
  assert.equal(visionCalibrationMapping(scoped,profile,'awb').status,'declared');
  assert.equal(visionCalibrationMapping(scoped,profile,'ccm').status,'unavailable');
  assert.equal(visionCalibrationMapping(experiment(probe([])),{...profile,operations:['probe']},'blc').reason,'saved_sdk_binding_missing');
});
test('missing legacy or malformed binding facts remain unknown rather than an empty or qualified mapping',()=>{
  for(const bindings of [undefined,null,{},'all',['awb','awb'],['bogus'],['awb',null]]){
    const result=visionCalibrationMapping(experiment(probe(bindings)),profile,'awb');assert.equal(result.status,'unknown');
  }
});
test('failed or changed-profile latest probes supersede older declarations without reusing them',()=>{
  for(const newer of [probe([],{id:'failed',status:'failed'}),probe(['awb'],{id:'changed-sdk',sdkVersion:'other-sdk'})]){
    const result=visionCalibrationMapping(experiment(probe(['awb']),newer),profile,'awb');
    assert.equal(result.status,'unknown');assert.equal(result.probeRunId,newer.id);
  }
  assert.equal(visionCalibrationMapping(experiment(probe(['awb'],{adapterId:'other-target'})),profile,'awb').status,'unknown');
});
test('identity, operation declaration and native availability still limit mapping evidence',()=>{
  const x=experiment(probe(['awb']));
  assert.equal(visionCalibrationMapping(x,undefined,'awb').status,'unavailable');
  assert.equal(visionCalibrationMapping({...x,sdkVersion:'other-sdk'},profile,'awb').status,'unavailable');
  assert.equal(visionCalibrationMapping(x,{...profile,operations:['probe']},'awb').status,'unavailable');
  x.deviceRuns[0].evidence={result:{facts:{nativeSdkAvailable:false,calibrationBindings:['awb']}}};
  assert.equal(visionCalibrationMapping(x,profile,'awb').reason,'native_sdk_runtime_unavailable');
});

test('processing preparation follows only a current matching declaration and preserves explicit stale preconditions',()=>{
  const declaration={schema:'rdk.calibration-preparation-declaration.v1',kind:'dpcc-auto-factory-then-bypass-ge-dpcc',profileSha256:'a'.repeat(64),qualification:'declared-not-qualified'};
  const run=probe(['lsc']); (run.evidence.result as any).facts.calibrationPreparations={lsc:declaration};
  const x=experiment(run); assert.equal(visionCalibrationMapping(x,profile,'lsc').preparation?.profileSha256,declaration.profileSha256);
  assert.deepEqual(visionCalibrationApplyOptions(x,profile,'lsc'),{pipelinePreparationSha256:declaration.profileSha256});
  assert.deepEqual(visionCalibrationApplyOptions(x,profile,'lsc',{pipelinePreparationSha256:'b'.repeat(64)}),{pipelinePreparationSha256:'b'.repeat(64)});
  assert.deepEqual(visionCalibrationApplyOptions(x,profile,'awb',{illuminantId:'day'}),{illuminantId:'day'});
  for(const bad of [{...declaration,profileSha256:'bad'},{...declaration,qualification:'qualified'}]){
    (run.evidence.result as any).facts.calibrationPreparations={lsc:bad};assert.deepEqual(visionCalibrationApplyOptions(x,profile,'lsc'),{});
  }
  (run.evidence.result as any).facts.calibrationPreparations={lsc:declaration};
  assert.deepEqual(visionCalibrationApplyOptions(experiment(run,probe([],{id:'failed',status:'failed'})),profile,'lsc'),{});
  assert.deepEqual(visionCalibrationApplyOptions({...x,sdkVersion:'other'},profile,'lsc'),{});
});
