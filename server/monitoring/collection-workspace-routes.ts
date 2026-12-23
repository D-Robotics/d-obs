import { type Router, type Request, type RequestHandler, type Response } from 'express';
import { z, ZodError } from 'zod';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { CollectionWorkspaceService, CollectionWorkspaceError, COLLECTION_WORKSPACE_CONTRACT } from './collection-workspace-service.js';
import { createCollectionDrivers, archiveCollectionRun } from './collection-workspace-adapters.js';
import { getConfiguredSshLogCollector, requireSshLogAccess, sessionOwner } from './ssh-log-routes.js';
import { getConfiguredRdkLogCaptureService } from './rdk-log-routes.js';
import { getConfiguredDataCenterService } from './data-center-routes.js';
import { requireOpsMutationGuard, requireObservabilityAccess, resolveOpsActor } from './observability-route-kit.js';
import { listDevices, createDeviceCommand, listDeviceCommands, DEVICE_ID_PATTERN } from './device-registry.js';
import { collectionTelemetryDiagnostics } from './collection-telemetry-health.js';
import { listIngestTokens } from '../observability/ingest-token-store.js';
import { recordOpsConfigurationAudit } from './observability-store.js';
import { getCloudBridgeConfig, updateCloudBridgeConfig, CloudBridgeConfigError } from './collection-log-bridge-config.js';
import { registerPlatformOperations } from './platform-operations.js';
import { COLLECTION_WORKSPACE_API as API, COLLECTION_WORKSPACE_OPERATIONS } from './collection-workspace-operations.js';

let configured:CollectionWorkspaceService|undefined;
export function getConfiguredCollectionWorkspaceService(){return configured??=new CollectionWorkspaceService({stateDir:process.env.RDK_COLLECTION_WORKSPACE_STATE_DIR||join(process.env.RDK_DATA_CENTER_STATE_DIR||join(homedir(),'.local','state','d-obs','data-center'),'collection-workspace'),drivers:createCollectionDrivers(),archive:archiveCollectionRun});}
export async function disposeConfiguredCollectionWorkspaceService(){const service=configured;configured=undefined;await service?.dispose();}
const identity:RequestHandler=(req,res,next)=>{if(sessionOwner(req)==='ops-admin'){res.status(403).json({ok:false,error:'collection_identity_required'});return;}if(req.header('x-rdk-ops-read-only')==='1')res.setHeader('x-rdk-ops-read-only','1');next();};
const writable:RequestHandler=(req,res,next)=>{if(req.header('x-rdk-ops-read-only')==='1')res.status(403).json({ok:false,error:'platform_read_only_operation_denied'});else next();};
function failure(res:Response,error:unknown){console.error('[collection-workspace] request failed:',error);const e=error as {status?:number;code?:string};if(error instanceof CollectionWorkspaceError || error instanceof CloudBridgeConfigError){res.status(e.status??400).json({ok:false,error:e.code});return;}if(error instanceof ZodError){res.status(400).json({ok:false,error:'collection_invalid_request'});return;}res.status(e.status===404?404:503).json({ok:false,error:e.status===404?'collection_upstream_not_found':'collection_unavailable'});}
export async function collectionCatalog(owner:string,service=getConfiguredCollectionWorkspaceService()){
  const modules=(await service.modules(owner)).map(m=>({...m,id:m.moduleId,fields:m.configSchema.fields}));
  const ssh=getConfiguredSshLogCollector(),rdk=getConfiguredRdkLogCaptureService();
  const groups=rdk.list(owner);const groupedIds=new Set(groups.flatMap(g=>g.sessions.map(s=>s.id)));const managedIds=new Set((await service.listRuns(owner)).map(r=>r.moduleId+':'+r.upstreamId));
  const legacyJobs=[...ssh.list(owner).filter(s=>!groupedIds.has(s.id)&&!managedIds.has('ssh-logs:'+s.id)).map(s=>({moduleId:'ssh-logs',upstreamId:s.id,label:s.targetLabel+' · '+s.sourceLabel,state:s.state,source:'edge',recordCount:s.recordCount,byteCount:s.byteCount,configRecorded:false,config:{targetId:s.targetId,sourceId:s.sourceId,lines:200,durationSeconds:300,follow:true}})),...groups.filter(g=>!managedIds.has('rdk-logs:'+g.id)).map(g=>({moduleId:'rdk-logs',upstreamId:g.id,label:g.profileId+' · '+g.targetId,state:g.state,source:'edge',recordCount:g.sessions.reduce((n,s)=>n+s.recordCount,0),byteCount:g.sessions.reduce((n,s)=>n+s.byteCount,0),configRecorded:false,config:{targetId:g.targetId,profileId:g.profileId,sourceIds:g.sources.map(s=>s.id),question:g.question,lines:200,durationSeconds:300}}))];
  const sources:Array<Record<string,unknown>>=ssh.listTargets().map(t=>({id:'ssh:'+t.id,moduleId:'ssh-logs',label:t.label,source:'edge',state:'configured',detail:t.sources.length+' 个已配置日志来源',links:[{label:'原始日志工作台',view:'devices/logs'}]}));
  const receivers:Array<Record<string,unknown>>=[];
  const passive=(moduleId:string,label:string,description:string,available=true,reason?:string)=>modules.push({moduleId,id:moduleId,version:'1.0.0',mode:'receiver',label,description,available,reason,canStart:false,canStop:false,targets:[],configSchema:{fields:[]},fields:[]});
  const cloud=await getCloudBridgeConfig();receivers.push({id:'cloud-log-bridge',source:'cloud',label:'云端日志采集桥',...cloud,fields:[{key:'pollMs',label:'轮询间隔（毫秒）',type:'number',min:1000,max:60000},{key:'flushMs',label:'发送间隔（毫秒）',type:'number',min:1000,max:60000},{key:'batch',label:'每批条数',type:'number',min:1,max:512},{key:'queueLimit',label:'队列上限',type:'number',min:512,max:20000}],links:[{label:'查看日志',view:'signals/logs'}]});passive('cloud-log-bridge','云端日志桥','复用当前 journald / Docker / 文件采集，版本化设置轮询、发送批次与队列。',cloud.state!=='unavailable',cloud.state==='unavailable'?'云日志采集桥尚未连接配置回执':undefined);
  sources.push({id:'cloud-log-bridge',moduleId:'cloud-log-bridge',label:'云端服务日志',source:'cloud',state:cloud.state,detail:'使用现有服务端来源配置；应用状态以采集进程回执为准',links:[{label:'查看采集日志',view:'signals/logs'}]});
  const [diagnostics, tokens] = await Promise.all([collectionTelemetryDiagnostics(), listIngestTokens().catch(() => null)]);
  const active = tokens?.filter(token => token.status === 'active');
  const otlpLinks = [
    { label: '查看链路', view: 'traces' }, { label: '查询日志', view: 'signals/logs' },
    { label: '查询指标', view: 'signals/metrics' }, { label: '配置接入凭据', view: 'signals/tokens' },
  ];
  receivers.push({
    id: 'otlp', source: 'cloud', label: 'OTLP 遥测接收',
    state: active ? active.length ? 'configured' : 'unregistered' : 'unknown',
    detail: active ? active.length + ' 个有效登记凭据' : '登记凭据清单当前无法读取',
    diagnostics, links: otlpLinks,
  });
  sources.push(...(active ?? []).map(token => ({
    id: 'otlp:' + token.tokenId, moduleId: 'otlp', label: token.displayName || token.subjectType,
    source: 'cloud', state: token.lastSeenAt ? 'authenticated' : 'configured',
    evidenceLabel: '最近鉴权回执', evidenceAt: token.lastSeenAt,
    detail: '授权接入身份 · 鉴权回执独立于数据接收和落库',
    links: [{ label: '配置接入凭据', view: 'signals/tokens' }],
  })));
  passive('otlp', 'OTLP 遥测', '持续接收 traces / metrics / logs；凭据归账与原来的遥测隔离规则保持一致。');
  const deviceLinks = [{ label: '查看设备与下发结果', view: 'devices/list' }];
  try {
    const devices = await listDevices();
    const commands = await Promise.allSettled(devices.slice(0, 20).map(async device =>
      (await listDeviceCommands(device.deviceId, 3)).filter(command => command.type === 'set-interval')
        .map(({ id, deviceId, type, payload, status, createdAt, doneAt }) => ({ id, deviceId, type, payload, status, createdAt, doneAt })),
    ));
    const activeDevices = devices.filter(device => device.status === 'active');
    const online = activeDevices.filter(device => device.online).length;
    receivers.push({
      id: 'device-heartbeat', source: 'edge', label: '设备心跳与板级指标',
      state: activeDevices.length ? 'configured' : devices.length ? 'disabled' : 'unreported',
      detail: devices.length + ' 台已登记设备 · ' + online + ' 台在线；设备确认后采集间隔才生效',
      commands: commands.flatMap(result => result.status === 'fulfilled' ? result.value : []),
      partial: devices.length > 20, receiptReadErrors: commands.filter(result => result.status === 'rejected').length,
      devices: devices.map(d => ({ deviceId: d.deviceId, label: d.displayName || d.deviceId, online: d.online, lastSeenAt: d.lastSeenAt })),
      fields: activeDevices.length ? [
        { key:'deviceId', label:'设备', type:'select', options: activeDevices.map(d => ({ value:d.deviceId, label:d.displayName || d.deviceId })) },
        { key:'intervalSec',label:'采集间隔（秒）',type:'number',min:5,max:3600,default:30 },
      ] : [],
      links: deviceLinks,
    });
    sources.push(...devices.map(d => ({
      id: 'device:' + d.deviceId, moduleId: 'device-heartbeat', label: d.displayName || d.deviceId,
      source: 'edge', state: d.status === 'disabled' ? 'disabled' : d.online ? 'online' : d.lastSeenAt ? 'offline' : 'unreported',
      evidenceLabel: '最近心跳', evidenceAt: d.lastSeenAt,
      detail: [d.model, d.firmware && '固件 ' + d.firmware, d.agentVersion && '采集端 ' + d.agentVersion].filter(Boolean).join(' · '),
      links: deviceLinks,
    })));
  } catch {
    receivers.push({ id: 'device-heartbeat', source: 'edge', label: '设备心跳与板级指标', state: 'unknown',
      detail: '设备存储当前不可读取', links: deviceLinks });
  }
  passive('device-heartbeat', '设备心跳', '接收板端 CPU、内存、温度等指标，支持 set-interval 下发与设备确认。');
  const fileLinks = [{ label: '配置文件接收任务', view: 'data/tasks' }];
  try {
    const tasks = await getConfiguredDataCenterService().listTasks(owner);
    receivers.push({ id:'file-upload', source:'mixed', label:'文件接收任务', state:'available',
      detail: tasks.length + ' 个当前账号接收任务', tasks, links: fileLinks });
  } catch {
    receivers.push({ id:'file-upload', source:'mixed', label:'文件接收任务', state:'unknown',
      detail: '文件接收任务暂时无法读取', links: fileLinks });
  }
  passive('file-upload', '文件接收', '按任务配置目标、文件类别、预期数量和独立上报凭据；只统计实际文件到达。');
  receivers.push({id:'external-probe',source:'cloud',label:'外部探针 / 业务拨测',state:'configured',detail:'复用平台已有固定检查项和拨测配置，执行回执在原检查结果中查看',links:[{label:'配置业务拨测',view:'platform/probing'},{label:'平台检查结果',view:'overview'}]});passive('external-probe','探针与业务拨测','使用现有调度与检查项目，保留固定作用域与真实拨测回执。');
  modules.push({id:'vision',moduleId:'vision',version:'1.0.0',mode:'import',label:'视觉实验',description:'从真实 RAW、处理结果与实验回执导入数据资产，复用已配置的视觉 SDK。',available:true,canStart:false,canStop:false,targets:[],configSchema:{fields:[]},fields:[]});receivers.push({id:'vision',source:'edge',label:'视觉实验与 RAW',state:'available',detail:'在数据资产页选择本账号真实实验导入；设备采集能力由 Workshop 配置决定',links:[{label:'导入视觉实验',view:'data/assets'}]});
  return {modules,sources,legacyJobs,receivers};
}
export function registerCollectionWorkspaceRoutes(router:Router,options:{getService?:()=>CollectionWorkspaceService;catalog?:(owner:string,service:CollectionWorkspaceService)=>Promise<object>}={}){
  const service=options.getService??getConfiguredCollectionWorkspaceService;
  const wrap=(fn:(req:Request,res:Response)=>unknown):RequestHandler=>async(req,res)=>{try{await fn(req,res);}catch(e){failure(res,e);}};
  const reply=(res:Response,data:object,status=200)=>res.status(status).json({ok:true,contract:COLLECTION_WORKSPACE_CONTRACT,...data});
  const get=(path:string,fn:(req:Request,res:Response)=>unknown)=>router.get(API+path,requireSshLogAccess,identity,wrap(fn));
  const post=(path:string,fn:(req:Request,res:Response)=>unknown,db=false)=>router.post(API+path,requireSshLogAccess,identity,requireOpsMutationGuard,writable,...(db?[requireObservabilityAccess]:[]),wrap(fn));
  get('/catalog',async(req,res)=>reply(res,{...(await(options.catalog??collectionCatalog)(sessionOwner(req),service())),readOnly:req.header('x-rdk-ops-read-only')==='1'}));
  get('/pipelines',async(req,res)=>reply(res,{pipelines:await service().listPipelines(sessionOwner(req))}));
  post('/pipelines',async(req,res)=>reply(res,{pipeline:await service().savePipeline(sessionOwner(req),req.body)},201));
  post('/pipelines/:id/runs',async(req,res)=>{const b=z.object({version:z.number().int().min(1).optional()}).strict().parse(req.body??{});reply(res,{run:await service().startRun(sessionOwner(req),String(req.params.id),b.version)},201);});
  get('/runs',async(req,res)=>reply(res,{runs:await service().listRuns(sessionOwner(req))}));
  get('/runs/:id',async(req,res)=>reply(res,{run:await service().getRun(sessionOwner(req),String(req.params.id))}));
  post('/runs/adopt',async(req,res)=>reply(res,{run:await service().adoptRun(sessionOwner(req),req.body)},201));
  post('/runs/:id/stop',async(req,res)=>{z.object({}).strict().parse(req.body??{});reply(res,{run:await service().stopRun(sessionOwner(req),String(req.params.id))});});
  post('/runs/:id/finalize',async(req,res)=>{z.object({}).strict().parse(req.body??{});reply(res,{run:await service().finalizeRun(sessionOwner(req),String(req.params.id))});});
  post('/receivers/cloud-log-bridge/config',async(req,res)=>reply(res,{receiver:await updateCloudBridgeConfig(req.body,sessionOwner(req))}));
  post('/receivers/device-heartbeat/config',async(req,res)=>{const b=z.object({deviceId:z.string().regex(DEVICE_ID_PATTERN),intervalSec:z.number().int().min(5).max(3600)}).strict().parse(req.body);const known=(await listDevices()).find(d=>d.deviceId===b.deviceId&&d.status!=='disabled');if(!known){res.status(404).json({ok:false,error:'collection_device_not_found'});return;}const command=await createDeviceCommand({deviceId:b.deviceId,type:'set-interval',payload:{intervalSeconds:b.intervalSec},createdBy:resolveOpsActor(req)});await recordOpsConfigurationAudit({actor:resolveOpsActor(req),action:'device_command_issue',summary:'统一采集工作区下发设备采集间隔'});reply(res,{command},201);},true);
  post('/receivers/device-heartbeat/:deviceId/commands',async(req,res)=>{const deviceId=z.string().regex(DEVICE_ID_PATTERN).parse(req.params.deviceId);const b=z.object({type:z.enum(['ping','set-interval','update-agent','capture-burst','snapshot','restart-service']),payload:z.record(z.string(),z.unknown()).optional()}).strict().parse(req.body);const known=(await listDevices()).find(d=>d.deviceId===deviceId&&d.status!=='disabled');if(!known){res.status(404).json({ok:false,error:'collection_device_not_found'});return;}let command;try{command=await createDeviceCommand({deviceId,type:b.type,payload:b.payload??{},createdBy:resolveOpsActor(req)});}catch(error){if(error instanceof Error&&(error.message==='invalid_command_type'||error.message==='invalid_command_payload')){res.status(400).json({ok:false,error:error.message});return;}throw error;}await recordOpsConfigurationAudit({actor:resolveOpsActor(req),action:'device_command_issue',summary:'统一采集工作区下发设备命令 '+b.type});reply(res,{command},201);},true);
  get('/receivers/device-heartbeat/:deviceId/commands',async(req,res)=>{const deviceId=z.string().regex(DEVICE_ID_PATTERN).parse(req.params.deviceId);reply(res,{commands:await listDeviceCommands(deviceId)});});
  registerPlatformOperations(router,COLLECTION_WORKSPACE_OPERATIONS);
}
