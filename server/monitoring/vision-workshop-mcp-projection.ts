import { createHash } from 'node:crypto';
import { visionDeviceFailureReceipt } from './vision-workshop-device.js';

type RecordValue = Record<string, any>;
const record = (v: unknown): v is RecordValue => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const pick = (v: RecordValue, keys: string[]) => Object.fromEntries(keys.filter(k => v[k] !== undefined).map(k => [k, v[k]]));
const reference = (v: unknown) => ({ sha256: hash(v), ...record(v) ? { fields: Object.keys(v), ...pick(v, ['kind', 'layoutHash']) } : {} });
function text(value: unknown, max = 400): unknown {
  return typeof value !== 'string' || value.length <= max ? value : { excerpt: value.slice(0, max), characters: value.length, sha256: hash(value), abbreviated: true };
}
function assessment(v: unknown) {
  if (!record(v)) return v;
  return { ...v, ...Object.fromEntries(['issue', 'reason'].filter(k => k in v).map(k => [k, text(v[k])])) };
}
function evidence(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(evidence);
  if (!record(v)) return v;
  return Object.fromEntries(Object.entries(v).map(([key, value]) => {
    if (['samples', 'settleSamples', 'observations', 'config', 'modules', 'controls'].includes(key) && value && typeof value === 'object') {
      return [key + 'Ref', { ...reference(value), ...Array.isArray(value) ? { count: value.length } : {} }];
    }
    return [key, evidence(value)];
  }));
}
function frame(v: RecordValue) {
  const result = { ...v }; delete result.contentBase64;
  if (result.controls) { result.controlsRef = reference(result.controls); delete result.controls; }
  if (result.statistics) { result.statisticsRef = reference(result.statistics); delete result.statistics; }
  if (record(result.evidence)) result.evidence = evidence(result.evidence);
  return result;
}
function sdk(v: RecordValue) {
  const result = frame(v);
  for (const k of ['config', 'observations', 'tuning']) if (result[k]) { result[k + 'Ref'] = reference(result[k]); delete result[k]; }
  if (record(v.baseline)) result.baseline = { configRef: reference(v.baseline.config), ruleCount: v.baseline.rules?.length ?? 0,
    rules: (v.baseline.rules ?? []).slice(0, 8), rulesOmitted: Math.max(0, (v.baseline.rules?.length ?? 0) - 8) };
  if (record(result.evidence)) result.evidence = evidence(result.evidence);
  if (record(result.vendorCandidate)) { const candidate = { ...result.vendorCandidate }; delete candidate.contentBase64; result.vendorCandidate = evidence(candidate); }
  return result;
}
function compactCalibrationEvidence(v: RecordValue) {
  const result = pick(v, ['operation', 'outputSha256', 'inputProfileSha256', 'inputProfileVerification', 'sdkProfileVerification', 'readback',
    'hardwareVerification', 'qualityVerification', 'fullFieldReadbackAvailable', 'lscGeometryVerification', 'lscGeometryProfileSha256',
    'lscPipelineMask', 'lscPipelineValue', 'hardwareMeshInterpolation', 'processingProfileSha256', 'processingProfileVerification', 'ccmModeProfileSha256', 'ccmModeVerification']);
  if (v.binding !== undefined) result.binding = text(v.binding, 300);
  if (record(v.ccmCoefficientEncoding)) {
    const c = v.ccmCoefficientEncoding;
    const encoding = pick(c, ['kind', 'fractionBits', 'matrixOrder', 'profileSha256', 'maximumAbsoluteError', 'verification', 'qualityVerification']);
    for (const [key, count] of [['requestedMatrix', 9], ['encodedMatrix', 9], ['encodedRowSums', 3], ['requestedRowSums', 3], ['targetRowSums', 3], ['rowSumCorrectionsCodes', 9]] as const) {
      if (Array.isArray(c[key]) && c[key].length === count && c[key].every((value: unknown) => typeof value === 'number' && Number.isFinite(value))) encoding[key] = c[key];
    }
    result.ccmCoefficientEncoding = { ...encoding, completeEncodingRef: reference(c) };
  }
  if (record(v.gainNormalization)) {
    result.gainNormalization = { ...pick(v.gainNormalization, ['kind', 'commonExposureScale', 'brightnessVerification']),
      ...(record(v.gainNormalization.normalizedGains) ? { normalizedGains: pick(v.gainNormalization.normalizedGains, ['redGain', 'greenGain', 'blueGain']) } : {}) };
  }
  if (record(v.pipelinePreparation)) {
    const p = v.pipelinePreparation;
    result.pipelinePreparation = { ...pick(p, ['kind', 'profileSha256', 'codecSha256', 'codecLayoutSha256', 'archiveSha256', 'factoryTableSha256', 'tableIndex', 'targetFlags', 'autoProfileApplied', 'autoMode', 'status', 'autoProfileNormalizedSha256']),
      ...(record(p.autoProfileNewFrame) ? { autoProfileNewFrame: pick(p.autoProfileNewFrame, ['status', 'source', 'sdkTimestampNs', 'timestampSource']) } : {}), completePreparationRef: reference(p) };
  }
  for (const [key, fields] of Object.entries({ lscInputBlackLevels: ['R', 'Gr', 'Gb', 'B'], requestedGains: ['redGain', 'greenGain', 'blueGain'],
    encodedGainFields: ['manual_attr.gain.rgain', 'manual_attr.gain.grgain', 'manual_attr.gain.gbgain', 'manual_attr.gain.bgain'] })) {
    if (record(v[key])) result[key] = pick(v[key], fields);
  }
  result.completeCalibrationEvidenceRef = reference(v);
  return result;
}
function compactSdk(v: RecordValue) {
  const facts = record(v.facts) ? v.facts : {};
  const probeFacts = Object.fromEntries(['nativeSdkAvailable', 'streaming', 'cleanupRequired', 'rawReplay', 'hardwareVerified'].filter(key => typeof facts[key] === 'boolean').map(key => [key, facts[key]]));
  if (facts.streaming === null) probeFacts.streaming = null;
  if (['idle', 'unconfirmed'].includes(facts.writeOutcome)) probeFacts.writeOutcome = facts.writeOutcome;
  if (Array.isArray(facts.calibrationBindings) && facts.calibrationBindings.length <= 4 && new Set(facts.calibrationBindings).size === facts.calibrationBindings.length && facts.calibrationBindings.every((item: unknown) => typeof item === 'string' && ['blc', 'lsc', 'ccm', 'awb'].includes(item))) probeFacts.calibrationBindings = facts.calibrationBindings;
  const prep = record(facts.calibrationPreparations) && facts.calibrationPreparations.lsc;
  if (record(prep) && prep.schema === 'rdk.calibration-preparation-declaration.v1' && prep.kind === 'dpcc-auto-factory-then-bypass-ge-dpcc'
      && prep.qualification === 'declared-not-qualified' && typeof prep.profileSha256 === 'string' && /^[a-f0-9]{64}$/.test(prep.profileSha256)) {
    probeFacts.calibrationPreparations = { lsc: pick(prep, ['schema', 'kind', 'profileSha256', 'qualification']) };
  }
  const stream = (s: unknown) => record(s) ? { ...pick(s, ['status', 'source', 'frameId', 'sdkTimestampNs', 'timestampSource', 'frameIdentityPolicy', 'frameIdQualification']), completeStreamRef: reference(s) } : s;
  const vendor = (s: unknown) => record(s) ? { ...pick(s, ['status', 'sha256', 'candidateSha256', 'bindingHash', 'sourceReadbackHash', 'actualReloadReadbackHash', 'actualReloadModulesSha256', 'validationScope', 'source', 'sessionBoundary', 'exportSessionId', 'reloadSessionId', 'freshSessionObserved', 'qualityVerification', 'unexposedLibraryFieldsReadback']),
    ...record(s.modeQualifications) ? { modeQualifications: Object.fromEntries(Object.entries(pick(s.modeQualifications, ['exposure', 'awb', 'hdr_exposure'])).map(([key, value]) => [key, text(value, 80)])) } : {},
    ...s.streamVerification ? { streamVerification: stream(s.streamVerification) } : {}, completeValidationRef: reference(s) } : s;
  const ev = record(v.evidence) ? v.evidence : {};
  return { ...pick(v, ['passed', 'running', 'appliedHash', 'readbackHash', 'tuningHash', 'sha256', 'format', 'artifactRole', 'independentlyDeployable', 'archivedLibraryRole', 'filename', 'mimeType']),
    ...record(v.facts) ? { facts: { ...probeFacts, completeFactsRef: reference(facts) } } : {},
    completeSdkReceiptRef: reference(v), ...v.config ? { configRef: reference(v.config) } : {},
    ...record(v.calibrationEvidence) ? { calibrationEvidence: compactCalibrationEvidence(v.calibrationEvidence) } : {},
    ...record(v.baseline) ? { baseline: { configRef: reference(v.baseline.config), ruleCount: v.baseline.rules?.length ?? 0, completeRulesRef: reference(v.baseline.rules ?? []) } } : {},
    evidence: { ...pick(ev, ['sdkCall', 'readback', 'moduleReadback', 'readbackScope', 'fullEffectLibrary', 'unexposedLibraryFieldsReadback', 'hardwareAcceptance']),
      completeEvidenceRef: reference(ev), ...ev.streamVerification ? { streamVerification: stream(ev.streamVerification) } : {},
      ...ev.vendorCandidateValidation ? { vendorCandidateValidation: vendor(ev.vendorCandidateValidation) } : {} },
    ...record(v.vendorCandidate) ? { vendorCandidate: { ...pick(v.vendorCandidate, ['status', 'sha256', 'artifactRole', 'bindingHash', 'sourceReadbackHash', 'sourceModulesSha256', 'templateSha256', 'baselineModulesSha256', 'reason', 'targetValidation', 'coverageScope', 'hardwareVerification', 'qualityVerification']), completeVendorRef: reference(v.vendorCandidate), ...v.vendorCandidate.reloadValidation ? { reloadValidationRef: reference(v.vendorCandidate.reloadValidation) } : {} } } : {} };
}
function operation(v: RecordValue) {
  const result = pick(v, ['id', 'operation', 'operationId', 'jobId', 'status', 'createdAt']);
  if (v.error !== undefined) result.error = text(v.error);
  const receipt = v.receipt ?? v.evidence?.result;
  if (record(receipt)) result.receipt = {
    ...pick(receipt, ['source', 'passed', 'appliedHash', 'readbackHash', 'sha256', 'tuningHash', 'frameId']),
    ...(v.status === 'failed' && record(v.receipt) ? visionDeviceFailureReceipt(v.receipt) : {}),
    sha256OfCompleteReceipt: hash(receipt),
  };
  if (v.status === 'failed' && record(v.evidence)) result.evidence = visionDeviceFailureReceipt(v.evidence);
  return result;
}
function snapshot(v: unknown) {
  if (!record(v)) return v;
  return { ...pick(v, ['hash', 'frameId', 'frameHash', 'iteration']), ...v.tuning ? { tuningRef: reference(v.tuning) } : {},
    ...v.controls ? { controlsRef: reference(v.controls) } : {}, ...v.assessment ? { assessment: assessment(v.assessment) } : {}, ...v.reason ? { reason: text(v.reason) } : {} };
}
function run(v: RecordValue) {
  const result = { ...v };
  for (const k of ['goal', 'error', 'restorationError', 'stopReason']) if (k in result) result[k] = text(result[k]);
  for (const k of ['original', 'best']) if (k in result) result[k] = snapshot(result[k]);
  if (record(result.final)) result.final = { ...frame(result.final), reason: text(result.final.reason), ...result.final.imageError ? { imageError: text(result.final.imageError) } : {} };
  result.iterations = (v.iterations ?? []).map((i: RecordValue) => ({ ...pick(i, ['index', 'source', 'model', 'modelInput', 'tool', 'action', 'requestedValues', 'requestedPatches', 'blockedRepeatedAdjustments', 'readbackHash', 'createdAt', 'validationWarnings']),
    notes: text(i.notes, 240), assessment: assessment(i.assessment), before: pick(i.before ?? {}, ['frameId', 'frameHash', 'tuningHash']), ...i.after ? { after: pick(i.after, ['frameId', 'frameHash', 'tuningHash']) } : {} }));
  result.operationCount = v.operations?.length ?? 0; result.operations = (v.operations ?? []).slice(-12).map(operation);
  result.operationsOmitted = Math.max(0, result.operationCount - result.operations.length);
  return result;
}
function experiment(v: RecordValue) {
  const result: RecordValue = { ...v, goal: text(v.goal) };
  if (record(v.baseline)) result.baseline = { ...pick(v.baseline, ['id', 'hash', 'createdAt']), tuningRef: reference(v.baseline.tuning), ruleCount: v.baseline.rules?.length ?? 0 };
  result.recordCounts = {};
  for (const k of ['baselineHistory', 'samples', 'candidates', 'processedImages', 'cameraFrames', 'evaluations', 'comparisons', 'deviceRuns', 'aiDebugRuns', 'vendorArtifacts', 'archivedEffectLibraries']) {
    if (!Array.isArray(v[k])) continue;
    result.recordCounts[k] = v[k].length;
    result[k] = v[k].slice(-6).map((item: RecordValue) => k === 'deviceRuns' ? operation(item) : k === 'aiDebugRuns' ? pick(item, ['id', 'status', 'maxRounds', 'adjustmentCount', 'goalSatisfied', 'stopReason', 'restorationError', 'createdAt', 'updatedAt'])
      : { ...pick(item, ['id', 'hash', 'filename', 'mimeType', 'byteLength', 'width', 'height', 'tuningHash', 'createdAt', 'capturedAt', 'source', 'verification']), ...item.tuning ? { tuningRef: reference(item.tuning) } : {} });
  }
  return result;
}

function calibrationInputs(v: unknown, limit: number) {
  if (!Array.isArray(v)) return v;
  return { count: v.length, items: v.slice(0, limit), omitted: Math.max(0, v.length - limit), completeInputsRef: reference(v) };
}
function calibrationProfile(v: unknown) {
  if (!record(v)) return v;
  return { schema: v.schema, inputs: calibrationInputs(v.inputs, 2), completeProfileRef: reference(v) };
}
/** Describe a complete numeric table without returning an incomplete table as coefficients. */
function calibrationValues(v: unknown) {
  let count = 0, min = Infinity, max = -Infinity;
  const visit = (value: unknown): void => {
    if (typeof value === 'number' && Number.isFinite(value)) { count++; min = Math.min(min, value); max = Math.max(max, value); }
    else if (Array.isArray(value)) value.forEach(visit);
    else if (record(value)) Object.values(value).forEach(visit);
  };
  const shape = (value: unknown): number[] | undefined => {
    if (typeof value === 'number') return [];
    if (!Array.isArray(value)) return undefined;
    if (!value.length) return [0];
    const first = shape(value[0]);
    if (!first || !value.every(item => JSON.stringify(shape(item)) === JSON.stringify(first))) return undefined;
    return [value.length, ...first];
  };
  visit(v);
  return { sha256: hash(v), numericElements: count, ...(count ? { min, max } : {}),
    ...(Array.isArray(v) ? { shape: shape(v) } : {}),
    ...(record(v) ? { fields: Object.keys(v), channelShapes: Object.fromEntries(Object.entries(v).filter(([, value]) => Array.isArray(value)).map(([key, value]) => [key, shape(value)])) } : {}) };
}
function calibrationParameters(v: unknown) {
  if (!record(v)) return v;
  return { ...pick(v, ['method', 'screeningMethod', 'constraints', 'blackLevels']),
    ...(v.values !== undefined ? { valuesRef: calibrationValues(v.values) } : {}),
    ...(record(v.grid) ? { grid: pick(v.grid, ['rows', 'cols']), completeGridRef: reference(v.grid) } : {}),
    ...(v.statistics ? { statisticsRef: reference(v.statistics) } : {}), completeParametersRef: reference(v) };
}
function calibration(value: RecordValue, completeRecordUrl: string): unknown {
  const result: RecordValue = { ...value, projection: 'bounded_calibration_mcp_receipt', completeRecordUrl,
    sourcePayloadSha256: hash(value), coefficientsIncluded: false,
    coefficientRetrieval: 'Read the complete authenticated REST record, or apply the owned taskId directly; hash summaries are not calibration coefficients.' };
  if (record(value.result)) {
    const v = value.result;
    result.result = { ...pick(v, ['schema', 'datasetId', 'operation', 'executor', 'format', 'status', 'algorithm', 'hardwareVerification', 'qualityVerification', 'taskManifestSha256', 'outputSha256', 'provenanceLimitation']),
      inputArtifacts: calibrationInputs(v.inputArtifacts, 4),
      ...(v.inputProfile !== undefined ? { inputProfile: calibrationProfile(v.inputProfile) } : {}),
      parameters: calibrationParameters(v.parameters), completeResultRef: reference(v) };
  }
  if (record(value.plan)) {
    const v = value.plan;
    const c = record(v.calibration) ? v.calibration : {};
    result.plan = { ...pick(v, ['contract', 'taskId', 'experimentId', 'operation', 'status', 'mappingAvailability', 'writesDevice', 'hardwareVerification', 'qualityVerification', 'runtimeMapping', 'target', 'prerequisites']),
      ...(record(v.lineage) ? { lineage: { ...pick(v.lineage, ['submittedManifestSha256', 'algorithmManifestSha256', 'resultFileSha256', 'calibrationOutputSha256', 'algorithm']), inputs: calibrationInputs(v.lineage.inputs, 2), completeLineageRef: reference(v.lineage) } } : {}),
      calibration: { ...pick(c, ['format', 'method', 'inputProfileVerification']), valuesRef: calibrationValues(c.values), parameters: calibrationParameters(c.parameters), inputProfile: calibrationProfile(c.inputProfile) },
      completePlanRef: reference(v) };
  }
  return result;
}

/** Full native REST responses stay intact; this changes only model-facing text. */
export function projectVisionMcpPayload(value: unknown, operationId: string, persistedRecordUrl: string): unknown {
  if (record(value) && value.error === 'vision_recovery_recording_failed') {
    // This response cannot prove whether a receipt was persisted. A hash
    // identifies the returned evidence; it does not make unsaved data retrievable.
    return { ...pick(value, ['ok', 'error', 'operation', 'recovery', 'recording', 'retrySdkOperation']),
      projection: 'unconfirmed_recovery_receipt', sourcePayloadSha256: hash(value), receiptPersisted: 'unconfirmed',
      ...(record(value.result) ? { result: { ...pick(value.result, ['running', 'appliedHash', 'readbackHash', 'tuningHash', 'format']),
        ...(record(value.result.evidence) ? { evidence: pick(value.result.evidence, ['readback', 'moduleReadback', 'readbackScope', 'fullEffectLibrary', 'hardwareAcceptance']) } : {}) } } : {}) };
  }

  if (record(value) && /\/calibration\/tasks\/:taskId\/(?:result|apply-plan)$/.test(operationId) && JSON.stringify(value, null, 2).length >= 11000) {
    return calibration(value, persistedRecordUrl);
  }
  if (record(value) && /\/knowledge\/:knowledgeId$/.test(operationId) && record(value.knowledge) && !value.section) {
    const k = value.knowledge;
    return { ...value, projection: 'knowledge-section-index', persistedRecordUrl, sourcePayloadSha256: hash(value), knowledge: {
      ...pick(k, ['id', 'title', 'version', 'reviewDate', 'summary', 'target', 'verification', 'limitations', 'openItems']),
      referenceAdmission: { scope: 'knowledge_reference_only_not_device_eligibility', record: k.admission },
      teamExperience: { ...pick(k.teamExperience ?? {}, ['reportedOn', 'provenance']), topicCount: k.teamExperience?.entries?.length ?? 0 },
      sections: Object.keys(k).filter(key => !['id', 'title', 'version', 'reviewDate', 'summary', 'target', 'keywords', 'verification'].includes(key)),
      completeKnowledgeRef: reference(k), detailTool: 'vision_camera_knowledge_get', detailArgument: 'section',
    } };
  }
  if (!record(value) || JSON.stringify(value, null, 2).length < 11000 || !/(?:\/device\/|\/ai-debug|\/delivery-target$|\/experiments\/:id$)/.test(operationId)) return value;
  const result: RecordValue = { ...value, projection: 'bounded_mcp_receipt', persistedRecordUrl, sourcePayloadSha256: hash(value) };
  if (record(value.result)) result.result = sdk(value.result);
  if (record(value.asset)) result.asset = frame(value.asset);
  if (record(value.deviceRun)) result.deviceRun = operation(value.deviceRun);
  if (record(value.run)) result.run = run(value.run);
  if (Array.isArray(value.runs)) result.runs = value.runs.map((item: unknown) => record(item) ? run(item) : item);
  if (record(value.experiment)) result.experiment = experiment(value.experiment);
  // Repeated validation/scope metadata can exceed the model budget even after
  // array projection. Preserve its exact identity and decisive SDK facts.
  if (JSON.stringify(result, null, 2).length > 13000 && record(value.result)) result.result = compactSdk(value.result);
  // Very verbose model prose or a long operation history still cannot hide
  // restoration/errors or artifact IDs behind a transport's string truncation.
  if (JSON.stringify(result, null, 2).length > 14000 && record(result.run)) {
    result.run = { ...result.run, iterations: result.run.iterations.map((i: RecordValue) => pick(i, ['index', 'source', 'model', 'action', 'requestedValues', 'requestedPatches', 'readbackHash', 'before', 'after', 'createdAt'])), assessmentsInCompleteRecord: true };
  }
  return result;
}
