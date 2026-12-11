import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { projectVisionMcpPayload } from './vision-workshop-mcp-projection.js';
const sha=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const root='/api/ops/observability/vision-workshop/experiments/owned';
test('large calibration tables preserve source identity, layout and qualification without returning partial coefficients',()=>{
 const values=Object.fromEntries(['R','Gr','Gb','B'].map(channel=>[channel,Array.from({length:33},(_,y)=>Array.from({length:33},(_,x)=>1+(x+y)/100))]));
 const inputs=Array.from({length:32},(_,i)=>({artifactId:'raw-'+i,sha256:sha(i),kind:'raw-sample',metadata:{bitDepth:10,bayer:'GBRG',packing:'unpacked16le',width:3840,height:2160,stride:7680},capture:{source:'synthetic-fixture',preprocessing:'sensor_raw_unprocessed'}}));
 const profile={schema:'rdk.calibration-input-profile.v1',inputs};
 const parameters={method:'actual-source-kernel',values,grid:{rows:33,cols:33,xCentersNormalized:Array(33).fill(1)},statistics:{huge:Array(40000).fill(2)},constraints:['Match SDK geometry.']};
 const original={ok:true,result:{schema:'rdk.x5-calibration-result.v1',operation:'lsc',status:'computed',hardwareVerification:'unverified',qualityVerification:'unverified',outputSha256:'a'.repeat(64),inputProfile:profile,inputArtifacts:inputs.map(v=>({artifactId:v.artifactId,sha256:v.sha256,bytes:16588800})),parameters}};
 const before=JSON.stringify(original);const url=root+'/calibration/tasks/task/result';
 const result=projectVisionMcpPayload(original,'GET /experiments/:id/calibration/tasks/:taskId/result',url) as any;
 assert.equal(JSON.stringify(original),before);assert.ok(JSON.stringify(result,null,2).length<11000);
 assert.equal(result.projection,'bounded_calibration_mcp_receipt');assert.equal(result.completeRecordUrl,url);assert.equal(result.sourcePayloadSha256,sha(original));assert.equal(result.coefficientsIncluded,false);
 assert.equal(result.result.outputSha256,original.result.outputSha256);assert.equal(result.result.hardwareVerification,'unverified');assert.equal(result.result.qualityVerification,'unverified');
 assert.equal(result.result.parameters.values,undefined);assert.equal(result.result.parameters.valuesRef.sha256,sha(values));assert.equal(result.result.parameters.valuesRef.numericElements,4356);assert.deepEqual(result.result.parameters.valuesRef.channelShapes.R,[33,33]);
 assert.equal(result.result.inputProfile.completeProfileRef.sha256,sha(profile));assert.equal(result.result.inputProfile.inputs.count,32);assert.equal(result.result.inputProfile.inputs.omitted,30);assert.equal(result.result.inputProfile.inputs.items[0].capture.source,'synthetic-fixture');
 assert.equal(result.result.inputArtifacts.count,32);assert.equal(result.result.inputArtifacts.omitted,28);
 const plan={ok:true,plan:{taskId:'task',operation:'lsc',status:'sdk_mapping_required',mappingAvailability:'unavailable',writesDevice:false,hardwareVerification:'unverified',qualityVerification:'unverified',runtimeMapping:{status:'unavailable',reason:'saved_sdk_binding_missing',probeRunId:'actual-probe'},lineage:{inputs,calibrationOutputSha256:original.result.outputSha256,resultFileSha256:'b'.repeat(64)},calibration:{format:'sdk-neutral-calibration-values-v1',method:parameters.method,values,parameters,inputProfile:profile,inputProfileVerification:'matched-owned-task-inputs'},prerequisites:['Match SDK geometry.']}};
 const projected=projectVisionMcpPayload(plan,'GET /experiments/:id/calibration/tasks/:taskId/apply-plan',url.replace('/result','/apply-plan')) as any;
 assert.ok(JSON.stringify(projected,null,2).length<14000);assert.deepEqual(projected.plan.runtimeMapping,plan.plan.runtimeMapping);assert.equal(projected.plan.writesDevice,false);assert.equal(projected.plan.calibration.inputProfileVerification,'matched-owned-task-inputs');assert.equal(projected.plan.lineage.calibrationOutputSha256,original.result.outputSha256);assert.equal(projected.plan.calibration.values,undefined);assert.equal(projected.plan.calibration.valuesRef.sha256,sha(values));
});
test('small calibration results keep their complete coefficients and legacy missing profiles stay missing',()=>{
 const original={ok:true,result:{operation:'blc',outputSha256:'a'.repeat(64),parameters:{values:{R:54,Gr:58,Gb:62,B:66}},hardwareVerification:'unverified',qualityVerification:'unverified'}};
 assert.deepEqual(projectVisionMcpPayload(original,'GET /experiments/:id/calibration/tasks/:taskId/result',root),original);
});
test('large actual-apply receipts retain calibration domain checks and unverified boundaries after SDK table projection',()=>{
 const pipelinePreparation={kind:'dpcc-auto-factory-then-bypass-ge-dpcc',profileSha256:'e'.repeat(64),autoProfileApplied:true,targetFlags:16334,status:'verified_with_final_sdk_readback_and_new_frame',autoProfileNewFrame:{status:'verified',source:'x5-hbn-sdk',sdkTimestampNs:'1234000'},privateTable:Array(1000).fill(4)};
 const gainNormalization={kind:'x5-hbn-awb-minimum-unity-v1',commonExposureScale:1.25,normalizedGains:{redGain:1,greenGain:1.25,blueGain:2.5},brightnessVerification:'unverified',privatePath:'/not-projected'};
 const ccmCoefficientEncoding={kind:'x5-hbn-ccm-s0507-nearest-away-v1',fractionBits:7,matrixOrder:'row-major',profileSha256:'c'.repeat(64),requestedMatrix:[1.12890625,-.06640625,-.0625,0,1,0,0,0,1],encodedMatrix:[1.1328125,-.0703125,-.0625,0,1,0,0,0,1],encodedRowSums:[1,1,1],requestedRowSums:[1,1,1],targetRowSums:[1,1,1],rowSumCorrectionsCodes:[0,0,0,0,0,0,1,0,0],maximumAbsoluteError:.00390625,qualityVerification:'unverified',privateTable:Array(1000).fill(4)};
 const calibrationEvidence={ccmCoefficientEncoding,gainNormalization,ccmModeProfileSha256:'e'.repeat(64),ccmModeVerification:'matched_sdk_manual_zero_profile',processingProfileSha256:'f'.repeat(64),processingProfileVerification:'matched_declared_sdk_processing_state',pipelinePreparation,binding:'source-mesh-diagnostic',operation:'lsc',outputSha256:'a'.repeat(64),inputProfileSha256:'b'.repeat(64),inputProfileVerification:'matched_declared_input_profile',sdkProfileVerification:'matched_sdk_native_and_archived_library_identity',lscGeometryVerification:'matched_declared_sdk_snapshot_geometry',lscGeometryProfileSha256:'c'.repeat(64),lscInputBlackLevels:{R:50,Gr:50,Gb:50,B:50},lscPipelineMask:16,lscPipelineValue:0,hardwareMeshInterpolation:'unverified',hardwareVerification:'unverified',qualityVerification:'unverified',readback:'independent_sdk_module_get',largeTable:Array(10000).fill(3)};
 const sdk={config:{modules:{lsc:{matrix:Array(4356).fill(1024)}}},readbackHash:'d'.repeat(64),calibrationEvidence};
 const original={ok:true,result:sdk};const before=JSON.stringify(original);
 const projected=projectVisionMcpPayload(original,'POST /experiments/:id/device/calibration_apply',root) as any;
 assert.ok(projected.result.completeSdkReceiptRef);assert.ok(JSON.stringify(projected,null,2).length<11000);assert.equal(JSON.stringify(original),before);
 const evidence=projected.result.calibrationEvidence;
 for(const key of ['operation','outputSha256','inputProfileVerification','sdkProfileVerification','lscGeometryVerification','lscGeometryProfileSha256','processingProfileSha256','processingProfileVerification','ccmModeProfileSha256','ccmModeVerification','hardwareMeshInterpolation','hardwareVerification','qualityVerification']) assert.equal(evidence[key],calibrationEvidence[key as keyof typeof calibrationEvidence],key);
 assert.deepEqual(evidence.ccmCoefficientEncoding.rowSumCorrectionsCodes,ccmCoefficientEncoding.rowSumCorrectionsCodes);assert.deepEqual(evidence.ccmCoefficientEncoding.targetRowSums,[1,1,1]);assert.deepEqual(evidence.ccmCoefficientEncoding.encodedMatrix,ccmCoefficientEncoding.encodedMatrix);assert.equal(evidence.ccmCoefficientEncoding.qualityVerification,'unverified');assert.equal(evidence.ccmCoefficientEncoding.privateTable,undefined);assert.equal(evidence.ccmCoefficientEncoding.completeEncodingRef.sha256,sha(ccmCoefficientEncoding));assert.equal(evidence.gainNormalization.commonExposureScale,1.25);assert.equal(evidence.gainNormalization.brightnessVerification,'unverified');assert.equal(evidence.gainNormalization.privatePath,undefined);assert.deepEqual(evidence.gainNormalization.normalizedGains,gainNormalization.normalizedGains);assert.deepEqual(evidence.lscInputBlackLevels,calibrationEvidence.lscInputBlackLevels);assert.equal(evidence.lscPipelineMask,16);assert.equal(evidence.lscPipelineValue,0);
 assert.equal(evidence.pipelinePreparation.profileSha256,pipelinePreparation.profileSha256);assert.equal(evidence.pipelinePreparation.autoProfileApplied,true);assert.equal(evidence.pipelinePreparation.privateTable,undefined);assert.equal(evidence.pipelinePreparation.autoProfileNewFrame.sdkTimestampNs,'1234000');assert.equal(evidence.pipelinePreparation.completePreparationRef.sha256,sha(pipelinePreparation));assert.equal(evidence.largeTable,undefined);assert.equal(evidence.completeCalibrationEvidenceRef.sha256,sha(calibrationEvidence));assert.equal(projected.result.readbackHash,sdk.readbackHash);
});
test('compact probe retains binding declarations and recovery state without copying the full environment',()=>{
 const calibrationPreparations={lsc:{schema:'rdk.calibration-preparation-declaration.v1',kind:'dpcc-auto-factory-then-bypass-ge-dpcc',profileSha256:'e'.repeat(64),qualification:'declared-not-qualified',privatePath:'/must-not-copy'}};
 const facts={calibrationPreparations,nativeSdkAvailable:true,streaming:false,cleanupRequired:true,writeOutcome:'unconfirmed',rawReplay:true,hardwareVerified:false,calibrationBindings:['awb'],environment:{details:'SDK environment '.repeat(10000)}};
 const data={ok:true,result:{facts},deviceRun:{id:'probe-1',operation:'probe',status:'completed',evidence:{result:{facts}}}};
 const before=JSON.stringify(data);const result=projectVisionMcpPayload(data,'POST /experiments/:id/device/probe',root) as any;
 assert.ok(result.result.completeSdkReceiptRef);assert.ok(JSON.stringify(result,null,2).length<11000);assert.equal(JSON.stringify(data),before);
 assert.deepEqual(result.result.facts.calibrationBindings,['awb']);assert.equal(result.result.facts.cleanupRequired,true);assert.equal(result.result.facts.writeOutcome,'unconfirmed');assert.equal(result.result.facts.streaming,false);
 assert.equal(result.result.facts.calibrationPreparations.lsc.profileSha256,calibrationPreparations.lsc.profileSha256);assert.equal(result.result.facts.calibrationPreparations.lsc.qualification,'declared-not-qualified');assert.equal(result.result.facts.calibrationPreparations.lsc.privatePath,undefined);assert.equal(result.result.facts.environment,undefined);assert.equal(result.result.facts.completeFactsRef.sha256,sha(facts));
});
test('native SDK export metadata survives model projection without large tables or repeated receipts',()=>{
 const config={kind:'x5-hbn-isp-v2',modules:{gamma:{curve:Array.from({length:10000},(_,i)=>i)}}};
 const data={ok:true,result:{config,observations:{large:'READ_ONLY'.repeat(30000)},readbackHash:sha(config),vendorCandidate:{status:'generated_requires_target_validation',sha256:'a'.repeat(64)},baseline:{config,rules:[{path:'/gamma',min:0,max:1}]}},deviceRun:{id:'run',operation:'tuning_export',status:'completed',evidence:{result:{config}}},vendorArtifact:{id:'saved',sha256:'a'.repeat(64),downloadUrl:root+'/vendor-artifacts/saved/download'}};
 const before=JSON.stringify(data);const result=projectVisionMcpPayload(data,'POST /experiments/:id/device/tuning_export',root) as any;
 assert.ok(JSON.stringify(result).length<11000);assert.equal(JSON.stringify(data),before);
 assert.equal(result.vendorArtifact.id,'saved');assert.equal(result.result.readbackHash,sha(config));assert.equal(result.result.configRef.sha256,sha(config));assert.equal(result.result.config,undefined);assert.equal(result.deviceRun.status,'completed');assert.equal(result.result.vendorCandidate.status,'generated_requires_target_validation');
 assert.equal(result.sourcePayloadSha256,sha(data));assert.equal(result.persistedRecordUrl,root);
});
test('AI status projection preserves exact failure/restoration and image identities across long histories',()=>{
 const tuning={curve:Array(10000).fill(10)};const assessment={improved:false,sceneUsable:true,goalSatisfied:false,reason:'Actual model explanation '.repeat(100),regressions:['detail']};
 const snap={hash:sha(tuning),tuning,controls:{gain:1},frameId:'original-frame',frameHash:'a'.repeat(64),assessment};
 const run={id:'owned-run',status:'failed',error:'actual_failure',restorationError:'actual_restore_mismatch',cancelRequested:true,goalSatisfied:false,original:snap,best:snap,final:{restored:false,streamVerification:'failed',visualVerification:'unverified',imageError:'actual_frame_error',frameId:'last-frame',hash:'b'.repeat(64),controls:{gain:1}},iterations:Array.from({length:6},(_,index)=>({index,source:'model',action:'adjust',requestedPatches:[{path:'/gamma',value:.5}],notes:'Model text '.repeat(100),assessment,before:{frameId:'a'+index,tuningHash:'b'.repeat(64),controls:tuning},after:{frameId:'b'+index,tuningHash:'c'.repeat(64)}})),operations:Array.from({length:30},(_,i)=>({operationId:'op'+i,status:i===29?'failed':'completed',error:i===29?'actual_sdk_error':undefined,receipt:{config:tuning}}))};
 const result=projectVisionMcpPayload({ok:true,run},'GET /experiments/:id/ai-debug/runs/:runId',root) as any;
 assert.ok(JSON.stringify(result,null,2).length<16000);
 assert.equal(result.run.status,'failed');assert.equal(result.run.cancelRequested,true);assert.equal(result.run.goalSatisfied,false);assert.equal(result.run.restorationError,'actual_restore_mismatch');assert.equal(result.run.final.restored,false);assert.equal(result.run.final.frameId,'last-frame');assert.equal(result.run.final.imageError,'actual_frame_error');assert.equal(result.run.original.hash,snap.hash);
 assert.equal(result.run.operationCount,30);assert.equal(result.run.operationsOmitted,18);assert.equal(result.run.operations.at(-1).error,'actual_sdk_error');assert.equal(result.run.iterations[0].requestedPatches[0].value,.5);
});
test('small responses and unrelated operations retain their established shape',()=>{
 const data={ok:true,result:{passed:false,checks:[{passed:false}]}};assert.equal(projectVisionMcpPayload(data,'POST /experiments/:id/device/bringup',root),data);
 const unrelated={payload:'large'.repeat(10000)};assert.equal(projectVisionMcpPayload(unrelated,'GET /unrelated',root),unrelated);
});
test('large experiment histories retain failed device diagnostics for the next recovery decision', () => {
  const data = {
    ok: true,
    experiment: {
      id: 'owned',
      baseline: { tuning: { curve: Array(10000).fill(2) } },
      deviceRuns: [{
        id: 'failed-run', operation: 'apply_tuning', status: 'failed',
        evidence: { code: 'vision_device_execution_failed', operation: 'apply_tuning', outcome: 'unconfirmed',
          adapterCode: 'camera_stream_start_failed', sdkCode: -36, note: '/private/adapter-path' },
      }],
    },
  };
  const result = projectVisionMcpPayload(data, 'GET /experiments/:id', root) as any;
  assert.deepEqual(result.experiment.deviceRuns[0].evidence, {
    code: 'vision_device_execution_failed', operation: 'apply_tuning', outcome: 'unconfirmed',
    adapterCode: 'camera_stream_start_failed', sdkCode: -36,
  });
  assert.doesNotMatch(JSON.stringify(result), /private\/adapter-path/);
});
test('AI run list uses the same bounded receipts as single-run status without changing stored runs',()=>{
 const tuning={kind:'x5-hbn-isp-v2',modules:{gamma:{curve:Array(10000).fill(12)}}};
 const data={ok:true,runs:[{id:'actual-run',status:'failed',error:'actual_error',restorationError:'actual_restore_error',original:{hash:sha(tuning),tuning},iterations:[],operations:[{operationId:'capture_frame',status:'completed',receipt:{config:tuning}}]}]};
 const before=JSON.stringify(data);
 const result=projectVisionMcpPayload(data,'GET /experiments/:id/ai-debug/runs',root) as any;
 assert.ok(JSON.stringify(result,null,2).length<11000);
 assert.equal(JSON.stringify(data),before);assert.equal(result.runs[0].id,'actual-run');
 assert.equal(result.runs[0].restorationError,'actual_restore_error');
 assert.equal(result.runs[0].original.tuningRef.sha256,sha(tuning));assert.equal(result.runs[0].original.tuning,undefined);
 assert.equal(result.runs[0].operations[0].status,'completed');
});
test('vendor reload keeps verified SDK stream identity while repeated settling diagnostics fit the model budget',()=>{
 const samples=Array.from({length:6},()=>({values:{gamma:Array(2000).fill(3),gain:1.5},hostElapsedSeconds:2.6}));
 const stream={status:'verified',source:'x5-hbn-sdk',frameId:'0',sdkTimestampNs:'123456789000',timestampSource:'hbn_frame_info.tv_timeval',settling:{status:'observed',samples}};
 const validation={status:'target_reload_recorded',candidateSha256:'a'.repeat(64),freshSessionObserved:false,modeQualifications:{awb:'qualification_required'},streamVerification:stream};
 const data={ok:true,result:{readbackHash:'b'.repeat(64),evidence:{sdkCall:'hbn_camera_switch_scence',streamVerification:stream,vendorCandidateValidation:validation},vendorCandidate:{status:'generated_requires_target_validation',reloadValidation:validation}},vendorArtifact:{id:'saved-artifact'}};
 const result=projectVisionMcpPayload(data,'POST /experiments/:id/device/tuning_load',root) as any;
 assert.ok(JSON.stringify(result,null,2).length<12000);
 assert.equal(result.result.evidence.streamVerification.status,'verified');assert.equal(result.result.evidence.streamVerification.sdkTimestampNs,stream.sdkTimestampNs);
 assert.equal(result.result.evidence.streamVerification.settling.samplesRef.count,6);
 assert.equal(result.result.vendorCandidate.reloadValidation.streamVerification.settling.samplesRef.count,6);
 assert.equal(result.result.evidence.vendorCandidateValidation.modeQualifications.awb,'qualification_required');
 assert.equal(result.result.evidence.vendorCandidateValidation.freshSessionObserved,false);
});
test('repeated reload scope metadata cannot truncate actual success, session or restore facts',()=>{
 const stream={status:'verified',sdkTimestampNs:'1234000',timestampSource:'hbn_frame_info.tv_timeval',scope:'scope '.repeat(900)};
 const validation={status:'target_reload_recorded',candidateSha256:'a'.repeat(64),freshSessionObserved:false,qualityVerification:'unverified',streamVerification:stream,scope:'scope '.repeat(900)};
 const sdk={readbackHash:'b'.repeat(64),vendorCandidate:{status:'generated_requires_target_validation',reloadValidation:validation},evidence:{hardwareAcceptance:'unverified',unexposedLibraryFieldsReadback:false,streamVerification:stream,vendorCandidateValidation:validation}};
 const before=JSON.stringify(sdk);const result=projectVisionMcpPayload({ok:true,result:sdk},'POST /experiments/:id/device/tuning_load',root) as any;
 assert.ok(JSON.stringify(result,null,2).length<11000);assert.equal(JSON.stringify(sdk),before);
 assert.equal(result.result.readbackHash,sdk.readbackHash);assert.equal(result.result.completeSdkReceiptRef.sha256,sha(sdk));
 assert.equal(result.result.evidence.streamVerification.sdkTimestampNs,'1234000');
 assert.equal(result.result.evidence.vendorCandidateValidation.freshSessionObserved,false);
 assert.equal(result.result.evidence.vendorCandidateValidation.qualityVerification,'unverified');
});
test('compact vendor receipts retain independent module identity and the actual SDK session qualification',()=>{
 const validation={status:'target_reload_recorded',candidateSha256:'a'.repeat(64),bindingHash:'b'.repeat(64),sourceReadbackHash:'c'.repeat(64),actualReloadReadbackHash:'d'.repeat(64),actualReloadModulesSha256:'e'.repeat(64),source:'x5-hbn-sdk',sessionBoundary:'native_sdk_pipeline_open',exportSessionId:'1'.repeat(32),reloadSessionId:'2'.repeat(32),freshSessionObserved:true,modeQualifications:{exposure:'private_evidence_configured',awb:'qualification_required'},scope:'repeated scope '.repeat(3000)};
 const candidate={status:'generated_requires_target_validation',sha256:validation.candidateSha256,bindingHash:validation.bindingHash,sourceReadbackHash:validation.sourceReadbackHash,sourceModulesSha256:validation.actualReloadModulesSha256,templateSha256:'f'.repeat(64),baselineModulesSha256:'0'.repeat(64),coverageScope:'all_modified_normalized_sdk_readable_configuration_fields',reloadValidation:validation};
 const data={ok:true,result:{readbackHash:validation.actualReloadReadbackHash,vendorCandidate:candidate,evidence:{vendorCandidateValidation:validation}},vendorArtifact:{id:'owned-artifact'}};
 const before=JSON.stringify(data);const result=projectVisionMcpPayload(data,'POST /experiments/:id/device/tuning_load',root) as any;
 assert.ok(result.result.completeSdkReceiptRef,'fixture must exercise compactSdk, not only the first projection');
 assert.ok(JSON.stringify(result,null,2).length<11000);assert.equal(JSON.stringify(data),before);
 const observed=result.result.evidence.vendorCandidateValidation;
 for(const key of ['actualReloadModulesSha256','sessionBoundary','source','exportSessionId','reloadSessionId','freshSessionObserved'])assert.equal(observed[key],validation[key as keyof typeof validation],key);
 assert.deepEqual(observed.modeQualifications,validation.modeQualifications);
 assert.equal(result.result.vendorCandidate.sourceModulesSha256,candidate.sourceModulesSha256);
 assert.equal(result.result.vendorCandidate.bindingHash,candidate.bindingHash);assert.equal(result.vendorArtifact.id,'owned-artifact');
});


test('unsaved recovery projection keeps checked device state without inventing a saved record', () => {
 const value = { ok:false,error:'vision_recovery_recording_failed',operation:'restore_tuning',recovery:{status:'readback_verified',experimentId:'owned',jobId:'job'},recording:{status:'unconfirmed',error:'vision_storage_full'},retrySdkOperation:false,result:{appliedHash:'a'.repeat(64),readbackHash:'a'.repeat(64),observations:Array(30000).fill(1)} };
 const result=projectVisionMcpPayload(value,'POST /experiments/:id/device/restore_tuning',root) as any;
 assert.equal(result.receiptPersisted,'unconfirmed');assert.equal(result.persistedRecordUrl,undefined);
 assert.equal(result.recovery.status,'readback_verified');assert.equal(result.recording.error,'vision_storage_full');
 assert.equal(result.result.readbackHash,value.result.readbackHash);assert.equal(result.sourcePayloadSha256,sha(value));
 assert.ok(JSON.stringify(result).length<2000);assert.equal(result.retrySdkOperation,false);
});
