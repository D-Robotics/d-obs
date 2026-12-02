#!/usr/bin/env python3
"""Stateful Gamma adapter contract fixture; no hardware qualification."""
import copy,ctypes,importlib.util,json,struct,tempfile,unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location('gamma_isp_fixture',Path(__file__).with_name('vision-x5-isp.test.py'));F=importlib.util.module_from_spec(spec);spec.loader.exec_module(F)
class Gamma(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);root=Path(self.temp.name);library=root/'factory.json';library.write_text('{"factory":true}')
  self.config={'token':'t'*24,'board':'RDK X5','sensorModel':'IMX415','sensorVendor':'Sony','sdkVersion':'fixture-sdk','cameraInterface':'MIPI CSI-2','cameraMode':'fixture','nativeLibrary':'/fixture.so','sensorConfig':'imx415-30fps-4lane','csiPort':2,'port':3217,'stateDir':str(root/'private'),'colorMatrix':'bt709','colorRange':'limited','blackLevel':0,'whiteLevel':1023,'discardFrames':1,'effectLibrary':str(library)}
  self.backend=F.Backend(self.config);lib=self.backend.lib;lib.names={**lib.names,6:'gamma'};lib.fields[6]=[('mode',0,0,1,0,1,1),('auto_attr.auto_level',4,5,1,float('nan'),float('nan'),0),('auto_attr.gain',8,2,20,float('nan'),float('nan'),0),('auto_attr.curve',88,3,1280,float('nan'),float('nan'),0),('manual_attr.curve',2656,3,64,float('nan'),float('nan'),0)]
  raw=bytearray(3044);raw[4]=2;struct.pack_into('=2f',raw,8,1,2);self.curve=[round(92+931*i/63) for i in range(64)]
  for i in range(2):struct.pack_into('=64H',raw,88+128*i,*self.curve)
  lib.state[6]=bytes(raw);lib.gamma_stale=False
  get=lib.get;normalize=lib.normalize
  def gamma_get(ctx,module,out,cap):
   code=get(ctx,module,out,cap)
   if code==0 and module==6:
    values=self.curve if lib.gamma_stale else struct.unpack_from('=64H',lib.state[6],88);ctypes.memmove(ctypes.addressof(out)+2656,struct.pack('=64H',*values),128)
   return code
  def gamma_normalize(module,data,n):
   if module==6 and struct.unpack_from('=i',ctypes.string_at(data,n))[0]==0:ctypes.memset(ctypes.addressof(data)+2648,0,n-2648);return 0
   return normalize(module,data,n)
  lib.x5w_module_get=F.Function(gamma_get);lib.x5w_module_normalize=F.Function(gamma_normalize)
 def start(self,enabled=True):
  if enabled:self.config['ispFieldPolicies']={'gamma.auto_attr.curve':{'min':0,'max':1023,'evidenceRef':'software-fixture/not-hardware-qualified'}}
  self.camera=F.camera.Camera(self.config,backend=self.backend,preflight=lambda:{'source':'fixture'});self.camera.execute('bringup',{});self.original=copy.deepcopy(self.backend.isp.read());return self.original
 def target(self):
  out=copy.deepcopy(self.original);values=out['modules']['gamma']['auto_attr.curve']
  for row in range(2):
   for i,v in enumerate(self.curve):values[row*64+i]=round(v-.8*(v-160)*(1-(v-160)/392)**2) if 160<v<552 else v
  return out
 def test_default_snapshot_exposes_full_auto_without_write_permission(self):
  self.start(False);self.assertEqual(len(self.original['modules']['gamma']['auto_attr.curve']),1280)
  with self.assertRaisesRegex(ValueError,'readonly'):self.backend.isp.prepare(self.target())
  self.assertEqual(self.backend.lib.writes,[])
 def test_opt_in_apply_fresh_response_and_restore(self):
  self.start();result=self.camera.apply_full(self.target());e=result['evidence']['streamVerification']['gammaCurrentCurve'];self.assertEqual(e['status'],'verified');self.assertEqual(e['activeIsoRows'],2);self.assertEqual(self.backend.lib.writes,[6]);self.camera.apply_full(self.original,True);self.assertEqual(self.backend.isp.read(),self.original);self.assertFalse(self.camera.unconfirmed)
 def test_current_curve_stale_even_when_full_table_matches_is_unconfirmed(self):
  self.start();self.backend.lib.gamma_stale=True
  with self.assertRaisesRegex(F.camera.NativeError,'current_curve_response_mismatch'):self.camera.apply_full(self.target())
  self.assertTrue(self.camera.unconfirmed);self.assertTrue(self.camera.cleanup_required)
 def test_endpoint_change_refused_before_write(self):
  self.start();t=self.target()
  for i in (0,64):t['modules']['gamma']['auto_attr.curve'][i]=91
  with self.assertRaisesRegex(ValueError,'endpoints'):self.backend.isp.prepare(t)
  self.assertEqual(self.backend.lib.writes,[])
 def test_nonmonotonic_refused_before_write(self):
  self.start();t=self.target();t['modules']['gamma']['auto_attr.curve'][3]=1
  with self.assertRaisesRegex(ValueError,'monotone'):self.backend.isp.prepare(t)
  self.assertEqual(self.backend.lib.writes,[])
 def test_inactive_curve_change_refused(self):
  self.start();t=self.target();t['modules']['gamma']['auto_attr.curve'][128]=1
  with self.assertRaisesRegex(ValueError,'only_active'):self.backend.isp.prepare(t)
 def test_different_iso_rows_not_claimed_qualified(self):
  self.start();t=self.target();t['modules']['gamma']['auto_attr.curve'][67]+=1
  with self.assertRaisesRegex(ValueError,'common_active'):self.backend.isp.prepare(t)
 def test_grid_cannot_be_changed_even_with_generic_policy(self):
  self.config['ispFieldPolicies']={'gamma.auto_attr.gain':{'min':0,'max':255,'evidenceRef':'fixture'}};self.start();self.backend.isp.modules['gamma']['fields'][2].update(editable=True,min=0,max=255);t=copy.deepcopy(self.original);t['modules']['gamma']['auto_attr.gain'][1]=3
  with self.assertRaisesRegex(ValueError,'active_grid_readonly'):self.backend.isp.prepare(t)
 def test_vendor_matrix_export_and_independent_reload_uses_full_typed_table(self):
  rows=[self.curve,self.curve]+[[0]*64 for _ in range(18)];Path(self.config['effectLibrary']).write_text(json.dumps({'tuning':{'AGC_2':{'tables':[{'hdr':False,'curve':rows}]}}}))
  self.start();isp=self.backend.isp;saved=isp.load_snapshot(self.original['snapshotId']);binding={'schema':F.isp_module.EXPORT_BINDING,**{key:self.config[key] for key in F.isp_module.EXPORT_PROFILE},'layoutHash':isp.layout,'templateSha256':saved['librarySha256'],'baselineModulesSha256':F.camera.digest(self.original['modules']),'evidenceRef':'software-fixture/not-hardware-qualified','mappings':[{'module':'gamma','field':'auto_attr.curve','jsonPointer':'/tuning/AGC_2/tables/0/curve','encoding':'integer','rounding':'nearest-even','min':0,'max':1023,'shape':[20,64],'order':list(range(1280))}]};self.config['effectLibraryExportBinding']=binding
  self.camera.apply_full(self.target());export=self.camera.execute('tuning_export',{})['vendorCandidate'];self.assertEqual(export['status'],'generated_requires_target_validation');doc=json.loads(__import__('base64').b64decode(export['contentBase64']));self.assertEqual(doc['tuning']['AGC_2']['tables'][0]['curve'][2:],rows[2:]);self.assertNotEqual(doc['tuning']['AGC_2']['tables'][0]['curve'][0],self.curve)
  self.camera.apply_full(self.original,True);load=self.backend.lib.tuning_load
  def scene(ctx,path):
   code=load(ctx,path);document=json.loads(Path(path.decode()).read_bytes());new=bytearray(self.backend.lib.state[6]);flat=sum(document['tuning']['AGC_2']['tables'][0]['curve'],[]);struct.pack_into('=1280H',new,88,*flat);self.backend.lib.state[6]=bytes(new);return code
  self.backend.lib.x5w_tuning_load.fn=scene
  result=self.camera.execute('tuning_load',{'artifactRole':'vendor_effect_library_candidate','sha256':export['sha256'],'contentBase64':export['contentBase64']});self.assertEqual(result['evidence']['vendorCandidateValidation']['status'],'target_reload_recorded');self.assertEqual(result['evidence']['streamVerification']['gammaCurrentCurve']['status'],'verified');self.assertEqual(result['evidence']['vendorCandidateValidation']['qualityVerification'],'unverified')
 def test_explicit_partial_scope_keeps_only_declared_modules_and_reports_partial(self):
  self.config['ispConfigurationModules']=['exposure','awb','cproc','gamma'];self.start();self.assertEqual(set(self.original['modules']),{'exposure','awb','cproc','gamma'});self.assertEqual(self.backend.isp.readback_scope(),'configured_public_modules_partial');self.assertIn('lsc',self.backend.isp.scope_evidence()['observedOnlyModules']);result=self.camera.apply_full(self.target());self.assertEqual(result['evidence']['configurationScope']['configurationModules'],['awb','cproc','exposure','gamma'])
 def test_changed_scope_cannot_reuse_existing_snapshot_identity(self):
  self.config['ispConfigurationModules']=['exposure','awb','cproc','gamma'];self.start();other={**self.config,'ispConfigurationModules':['exposure','awb','cproc','gamma','lsc']};isp=F.isp_module.Isp(self.backend,other,F.camera.NativeError,F.camera.digest)
  with self.assertRaisesRegex(ValueError,'snapshot_sdk_mismatch'):isp.read()
 def test_receiver_driver_binding_separates_snapshots_even_when_ISP_fields_match(self):
  self.start();other={**self.config,'receiverCompatibility':{'kind':'imx415-host2-stop-check-v1','driverSha256':'a'*64}}
  isp=F.isp_module.Isp(self.backend,other,F.camera.NativeError,F.camera.digest)
  self.assertNotEqual(isp.layout,self.backend.isp.layout)
  with self.assertRaisesRegex(ValueError,'snapshot_sdk_mismatch'):isp.read()
  changed=F.isp_module.Isp(self.backend,{**other,'receiverCompatibility':{'kind':'imx415-host2-stop-check-v1','driverSha256':'b'*64}},F.camera.NativeError,F.camera.digest)
  self.assertNotEqual(changed.layout,isp.layout)
 def test_explicit_scope_rejects_missing_core_duplicates_and_unsupported_module(self):
  Path(self.config['stateDir']).mkdir(mode=0o700)
  for names in [['gamma'],['exposure','awb','cproc','gamma','gamma'],['exposure','awb','cproc','not_compiled'],['exposure','awb','cproc','readonly_33']]:
   with self.subTest(names=names):
    config={**self.config,'ispConfigurationModules':names}
    with self.assertRaisesRegex(ValueError,'configuration_modules'):
     F.camera.validate_config(config);F.isp_module.Isp(self.backend,config,F.camera.NativeError,F.camera.digest)
  self.assertEqual(self.backend.lib.writes,[])
 def test_declared_band_actuator_stays_bound_to_original_snapshot_after_apply(self):
  self.config['gammaBandTransform']={'lower':160,'upper':552,'maxStrength':.95,'step':.05,'evidenceRef':'fixture/no-quality-grant'};self.start();original=next(r for r in self.backend.isp.baseline()['rules'] if 'transform' in r);self.assertEqual(original['transform']['sourceCurve'],self.curve);self.assertEqual(original['transform']['snapshotId'],self.original['snapshotId']);self.camera.apply_full(self.target());after=next(r for r in self.backend.isp.baseline()['rules'] if 'transform' in r);self.assertEqual(original,after);self.assertEqual(self.backend.isp.baseline()['config']['modules']['gamma']['auto_attr.curve'],self.target()['modules']['gamma']['auto_attr.curve'])
 def test_declared_band_policy_requires_explicit_curve_scope_and_bounded_grid(self):
  self.config['gammaBandTransform']={'lower':160,'upper':552,'maxStrength':.95,'step':.05,'evidenceRef':'fixture'}
  with self.assertRaisesRegex(ValueError,'gamma_band_transform_policy'):self.start(False)
  self.config['ispFieldPolicies']={'gamma.auto_attr.curve':{'min':0,'max':1023,'evidenceRef':'fixture'}};self.config['gammaBandTransform']['step']=.00001
  with self.assertRaisesRegex(ValueError,'gamma_band_transform_policy'):F.camera.validate_config(self.config)
 def test_bad_shape_or_fraction_never_writes(self):
  self.start()
  for value in ([0]*1279,[.5]*1280):
   t=copy.deepcopy(self.original);t['modules']['gamma']['auto_attr.curve']=value
   with self.assertRaises(ValueError):self.backend.isp.prepare(t)
  self.assertEqual(self.backend.lib.writes,[])
if __name__=='__main__':unittest.main(verbosity=2)
