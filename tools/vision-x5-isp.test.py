#!/usr/bin/env python3
"""Stateful SDK protocol fixture: never a camera/ISP quality acceptance."""
import base64
import copy
import ctypes
import hashlib
import importlib.util
import json
import struct
import tempfile
import unittest
from unittest import mock
from pathlib import Path


def load(name):
    spec=importlib.util.spec_from_file_location(name.replace('-','_'),Path(__file__).with_name(name+'.py'))
    module=importlib.util.module_from_spec(spec); spec.loader.exec_module(module); return module

camera=load('vision-x5-camera'); isp_module=load('vision-x5-isp')

class Function:
    def __init__(self,fn): self.fn=fn
    def __call__(self,*args): return self.fn(*args)

class Lib:
    names={0:'exposure',1:'awb',3:'cproc',4:'lsc',5:'ccm'}
    def __init__(self):
        self.fields={
          0:[('mode',0,0,1,0,1,1),('manual_attr.exp_time',4,2,1,float('nan'),float('nan'),0),('manual_attr.again',8,2,1,float('nan'),float('nan'),0)],
          1:[('mode',0,0,1,0,1,1)]+[(f'manual_attr.gain.{k}',4+i*4,2,1,float('nan'),float('nan'),0) for i,k in enumerate(('rgain','grgain','gbgain','bgain'))],
          3:[('mode',0,0,1,0,1,1)]+[(f'manual_attr.{k}',4+i*4,2,1,a,b,1) for i,(k,a,b) in enumerate((('bright',-127,127),('contrast',0,ctypes.c_float(1.999).value),('saturation',0,ctypes.c_float(1.999).value),('hue',-90,90)))],
          4:[('mode',0,0,1,0,1,1),('manual_attr.matrix',4,3,24,1024,16383,1)],
          5:[('configMode',0,1,1,float('nan'),float('nan'),0),('manual_attr.cc_matrix',4,2,9,float('nan'),float('nan'),0)],
        }
        self.state={0:struct.pack('=iffI',1,.01,1,99),1:struct.pack('=iffff',1,1,1,1,1),3:struct.pack('=iffff',1,0,1,1,0),4:struct.pack('=i24H',1,*([1024]*24)),5:struct.pack('=I9f',1,1,0,0,0,1,0,0,0,1)}
        self.ignore=False;self.fail_module=None;self.gets=0;self.writes=[];self.loads=[]
        for name,method in {
          'module_size':self.size,'module_name':lambda i:self.names.get(i,'readonly_'+str(i)).encode(),
          'module_writable':lambda i:int(i in self.state),'module_get':self.get,'module_set':self.set,
          'module_normalize':self.normalize,'module_field_count':lambda i:len(self.fields.get(i,[])),
          'module_field_info':self.field,'tuning_load':self.tuning_load}.items(): setattr(self,'x5w_'+name,Function(method))
    def size(self,i): return len(self.state[i]) if i in self.state else 4
    def get(self,_ctx,i,out,cap):
        self.gets+=1
        if i not in self.state:return -95
        ctypes.memmove(out,self.state[i],len(self.state[i]));return 0
    def set(self,_ctx,i,data,n):
        self.writes.append(i)
        if i==self.fail_module:return -5
        if not self.ignore:self.state[i]=ctypes.string_at(data,n)
        return 0
    def normalize(self,i,data,n):
        if i in (0,1,3,4) and struct.unpack_from('=i',ctypes.string_at(data,n))[0]==0:
            # getter-only/inactive union data is cleared in the real C bridge.
            size=n-8 if i==0 else n-4
            ctypes.memset(ctypes.addressof(data)+4,0,size)
        return 0
    def field(self,i,index,name,cap,offset,kind,count,low,high,editable):
        key,a,b,c,d,e,f=self.fields[i][index]; name.value=key.encode()
        for pointer,value in ((offset,a),(kind,b),(count,c),(low,d),(high,e),(editable,f)):pointer._obj.value=value
        return 0
    def tuning_load(self,_ctx,path):
        blob=Path(path.decode()).read_bytes();self.loads.append(blob)
        row=json.loads(blob)
        if 'bright' in row:
            raw=bytearray(self.state[3]);struct.pack_into('=f',raw,4,row['bright']);self.state[3]=bytes(raw)
        return 0

class Backend:
    source='sdk-state-fixture';abi=2
    def __init__(self,config):self.config=config;self.lib=Lib();self.ctx=1;self.isp=None;self.id=0;self.cleanup_fails=False;self.replay_fails=False
    check=staticmethod(camera.NativeBackend.check)
    def start(self):
        if not self.isp:self.isp=isp_module.Isp(self,self.config,camera.NativeError,camera.digest)
    def stop(self): pass
    def close(self): pass
    def controls(self):
        mode,bright,contrast,sat,hue=struct.unpack('=iffff',self.lib.state[3])
        return {key:{'value':v,'min':a,'max':b,'writable':bool(mode),'active':bool(mode),'nativeName':'hbn_isp_cproc_attr_t.manual_attr.'+native} for key,v,native,a,b in (('brightness',bright,'bright',-127,127),('contrast',contrast,'contrast',0,ctypes.c_float(1.999).value),('saturation',sat,'saturation',0,ctypes.c_float(1.999).value),('hue',hue,'hue',-90,90))}
    def set_control(self,key,value):
        raw=bytearray(self.lib.state[3]);struct.pack_into('=f',raw,4+('brightness','contrast','saturation','hue').index(key)*4,value);self.lib.state[3]=bytes(raw)
    def frame(self,raw=False):
        self.id+=1
        return b'\x40'*4+b'\x80\x80',dict(width=2,height=2,stride_y=2,stride_uv=2,size_y=4,size_uv=2,bit_depth=8,bayer=0,packing=3,alignment=0,timestamp_ns=1000+self.id,frame_id=self.id)
    def replay(self,data,metadata):
        self.replay_calls=getattr(self,'replay_calls',0)+1
        if self.replay_fails:raise camera.NativeError('raw_replay_failed',-5)
        value=min(235,max(16,struct.unpack_from('=H',data)[0]//4+16))
        _old,info=self.frame();info.update(timestamp_ns=9000,frame_id=123)
        return bytes([value]*4)+b'\x80\x80',info
    def replay_cleanup(self):
        if self.cleanup_fails:raise camera.NativeError('raw_replay_cleanup_failed',-5)

class Tests(unittest.TestCase):
    def ccm_quantization_fixture(self):
        result,binding,read=self.ccm_processing_fixture();common=b'fixture-common-s0507'
        binding['coefficientQuantization']={'kind':'x5-hbn-ccm-s0507-nearest-away-v1','libcommonSha256':hashlib.sha256(common).hexdigest(),'evidenceRef':'fixture actual numerical codec oracle'}
        result['parameters']['values']=[[1.12890625,-.06640625,-.0625],[-.0347,1.0961,-.0614],[-.0659,-.0293,1.0952]]
        def with_common(path):return common if str(path)=='/usr/hobot/lib/libcommon.so' else read(path)
        return result,binding,with_common

    def test_ccm_quantization_preserves_source_matrix_and_strict_encoded_sdk_readback(self):
        result,binding,read=self.ccm_quantization_fixture();source=copy.deepcopy(result)
        with mock.patch.object(Path,'read_bytes',read):applied=self.camera.execute('calibration_apply',{'result':result,'options':{}})
        encoded=applied['calibrationEvidence']['ccmCoefficientEncoding']
        self.assertEqual(encoded['requestedMatrix'],[v for row in source['parameters']['values'] for v in row])
        self.assertEqual(encoded['encodedMatrix'][:3],[1.1328125,-.0703125,-.0625]);self.assertEqual(encoded['encodedRowSums'],[1.,1.,1.])
        self.assertEqual(encoded['encodedMatrix'],applied['baseline']['config']['modules']['ccm']['manual_attr.cc_matrix']);self.assertEqual(result,source)
        self.assertEqual(applied['appliedHash'],applied['readbackHash']);self.assertEqual(self.backend.lib.writes,[5])

    def test_ccm_row_sum_encoding_keeps_source_neutral_axis_without_using_measurement_patches(self):
        result,binding,read=self.ccm_quantization_fixture();result['parameters']['values']=[[289/256,-17/256,-16/256],[-9/256,281/256,-16/256],[-17/256,-7/256,280/256]]
        binding['coefficientQuantization']['kind']='x5-hbn-ccm-s0507-row-sum-v1'
        with mock.patch.object(Path,'read_bytes',read):applied=self.camera.execute('calibration_apply',{'result':result,'options':{}})
        encoded=applied['calibrationEvidence']['ccmCoefficientEncoding']
        self.assertEqual(encoded['requestedRowSums'],[1.,1.,1.]);self.assertEqual(encoded['targetRowSums'],[1.,1.,1.]);self.assertEqual(encoded['encodedRowSums'],[1.,1.,1.])
        self.assertEqual(encoded['encodedMatrix'][-3:],[-.0625,-.03125,1.09375]);self.assertEqual(encoded['rowSumCorrectionsCodes'],[0,0,0,0,0,0,1,0,0])
        self.assertEqual(encoded['maximumAbsoluteError'],1/256)

    def test_ccm_row_sum_unit_corrections_minimize_integer_error_instead_of_always_adjusting_diagonal(self):
        result,binding,read=self.ccm_quantization_fixture();binding['coefficientQuantization']['kind']='x5-hbn-ccm-s0507-row-sum-v1'
        result['parameters']['values']=[[1.1,-.05,-.05],[0,1,0],[0,0,1]]
        with mock.patch.object(Path,'read_bytes',read):applied=self.camera.execute('calibration_apply',{'result':result,'options':{}})
        encoded=applied['calibrationEvidence']['ccmCoefficientEncoding'];actual=encoded['encodedMatrix'][:3]
        candidates=[[i/128,j/128,(128-i-j)/128] for i in range(138,144) for j in range(-9,-3)]
        source=[ctypes.c_float(v).value for v in result['parameters']['values'][0]]
        cost=lambda row:sum((a-b)**2 for a,b in zip(row,source))
        self.assertAlmostEqual(cost(actual),min(map(cost,candidates)),places=15);self.assertEqual(sum(actual),1.)

    def test_ccm_row_sum_encoding_matches_an_independent_exhaustive_integer_neighborhood(self):
        import itertools, math, random
        _result,binding,read=self.ccm_quantization_fixture();binding['coefficientQuantization']['kind']='x5-hbn-ccm-s0507-row-sum-v1'
        rng=random.Random(47)
        with mock.patch.object(Path,'read_bytes',read):
            for _ in range(100):
                row=[ctypes.c_float(rng.uniform(-.5,1.5)).value for _ in range(3)]
                actual,evidence=self.backend.isp.calibration_ccm_coefficients(binding,row*3)
                scaled=[value*128 for value in row];source_sum=sum(scaled);target=math.trunc(abs(source_sum)+.5)*(-1 if source_sum<0 else 1)
                candidates=[codes for codes in itertools.product(*(range(math.floor(value)-1,math.floor(value)+3) for value in scaled)) if sum(codes)==target]
                cost=lambda codes:sum((a-b)**2 for a,b in zip(codes,scaled))
                self.assertAlmostEqual(cost([value*128 for value in actual[:3]]),min(map(cost,candidates)),places=10)
                self.assertEqual(sum(actual[:3]),target/128);self.assertEqual(evidence['ccmCoefficientEncoding']['targetRowSums'][0],target/128)

    def test_ccm_codec_reproduces_float32_half_steps_in_both_signs_and_rejects_invalid_endpoints(self):
        encode=isp_module.quantize_calibration_ccm_coefficient
        for value,wanted in [(0.,0.),(1.12890625,1.1328125),(-.06640625,-.0703125),(.00390625,.0078125),(-.00390625,-.0078125),(15.984375,15.984375),(-15.984375,-15.984375)]:self.assertEqual(encode(value),wanted)
        for value in (True,float('nan'),float('inf'),16.,-16.,15.992,-15.992,10**1000):
            with self.subTest(value=str(value)[:30]),self.assertRaisesRegex(ValueError,'calibration_ccm_'):encode(value)

    def test_ccm_all_zero_encoded_matrix_is_rejected_before_the_sdk_can_skip_its_update(self):
        result,binding,read=self.ccm_quantization_fixture();result['parameters']['values']=[[.001]*3 for _ in range(3)]
        with mock.patch.object(Path,'read_bytes',read):
            with self.assertRaisesRegex(ValueError,'calibration_ccm_zero_matrix_inactive') as caught:self.camera.execute('calibration_apply',{'result':result,'options':{}})
        self.assertTrue(caught.exception.calibration_mapping_prewrite);self.assertEqual(self.backend.lib.writes,[])

    def test_ccm_quantization_rejects_library_change_wrong_order_and_missing_profile_before_writes(self):
        result,binding,read=self.ccm_quantization_fixture();good=copy.deepcopy(binding)
        for change,code in [({'coefficientQuantization':{**good['coefficientQuantization'],'libcommonSha256':'0'*64}},'profile_mismatch'),({'matrixOrder':'column-major'},'profile_invalid')]:
            binding.update(change)
            with mock.patch.object(Path,'read_bytes',read):
                with self.assertRaisesRegex(ValueError,'calibration_ccm_quantization_'+code):self.camera.execute('calibration_apply',{'result':result,'options':{}})
            binding.clear();binding.update(copy.deepcopy(good))
        del binding['modeProfile']
        with mock.patch.object(Path,'read_bytes',read):
            with self.assertRaisesRegex(ValueError,'calibration_ccm_quantization_identity_required'):self.camera.execute('calibration_apply',{'result':result,'options':{}})
        self.assertEqual(self.backend.lib.writes,[])

    def awb_normalization_fixture(self, red=.8, blue=2.):
        _result,ccm,read=self.ccm_processing_fixture();binding=self.config['calibrationBindings']['awb']
        binding.update(sdkProfile=ccm['sdkProfile'],processingProfile=copy.deepcopy(ccm['processingProfile']),
            gainQuantization={'kind':'x5-hbn-awb-q10-floor-v1','sdkVersion':self.config['sdkVersion'],'libvpfSha256':ccm['sdkProfile']['libvpfSha256'],'evidenceRef':'fixture quantization'},
            gainNormalization={'kind':'x5-hbn-awb-minimum-unity-v1','evidenceRef':'fixture common scale, not brightness acceptance'})
        metadata=dict(width=2,height=2,bitDepth=12,bayer='RGGB',packing='unpacked16le',stride=4,blackLevel=0,whiteLevel=4095)
        capture=dict(source='synthetic-fixture',preprocessing='sensor_raw_unprocessed',sensorMode='fixture')
        binding['inputProfile']={'kind':'raw-sample','metadata':metadata,'capture':capture}
        result=self.result('awb',[{'illuminantId':'test-light','redGain':red,'greenGain':1.,'blueGain':blue}]);result['inputArtifacts']=[{'artifactId':'gray','sha256':'a'*64,'bytes':8}]
        result['inputProfile']={'schema':'rdk.calibration-input-profile.v1','inputs':[{'artifactId':'gray','sha256':'a'*64,'kind':'raw-sample','metadata':metadata,'capture':capture}]}
        return result,binding,read

    def test_awb_common_scale_preserves_relative_source_gains_and_reports_brightness_change(self):
        result,_binding,read=self.awb_normalization_fixture()
        with mock.patch.object(Path,'read_bytes',read):applied=self.camera.execute('calibration_apply',{'result':result,'options':{'illuminantId':'test-light'}})
        ev=applied['calibrationEvidence'];self.assertEqual(ev['requestedGains'],{'redGain':.8,'greenGain':1.,'blueGain':2.})
        self.assertEqual(ev['gainNormalization']['commonExposureScale'],1.25);self.assertEqual(ev['gainNormalization']['brightnessVerification'],'unverified')
        self.assertEqual(list(ev['encodedGainFields'].values()),[1.,1.25,1.25,2.5]);self.assertEqual(applied['appliedHash'],applied['readbackHash'])
        self.assertEqual(self.backend.lib.writes,[1])

    def test_awb_normalized_range_and_missing_identity_reject_before_setter(self):
        result,binding,read=self.awb_normalization_fixture(red=.2)
        with mock.patch.object(Path,'read_bytes',read):
            with self.assertRaisesRegex(ValueError,'calibration_awb_normalized_gain_range_invalid'):self.camera.execute('calibration_apply',{'result':result,'options':{'illuminantId':'test-light'}})
        del binding['processingProfile']
        with mock.patch.object(Path,'read_bytes',read):
            with self.assertRaisesRegex(ValueError,'calibration_awb_normalization_identity_required'):self.camera.execute('calibration_apply',{'result':result,'options':{'illuminantId':'test-light'}})
        self.assertEqual(self.backend.lib.writes,[])

    def ccm_processing_fixture(self):
        result=self.result('ccm',[[1.05,-.03,-.02],[-.01,1.04,-.03],[-.025,-.015,1.04]])
        measurement=dict(measurementSpace='camera-linear-rgb',preprocessing='fixture-fixed-unity-wb',referenceEncoding='linear-srgb',referenceWhitePoint='D65',imageWidth=128,imageHeight=32)
        binding=self.config['calibrationBindings']['ccm']
        binding['inputProfile']={'kind':'measurement','measurement':measurement}
        result['inputArtifacts']=[{'artifactId':'measurement','sha256':'1'*64,'bytes':500}]
        result['inputProfile']={'schema':'rdk.calibration-input-profile.v1','inputs':[{'artifactId':'measurement','sha256':'1'*64,'kind':'measurement','measurement':copy.deepcopy(measurement)}]}
        native,sdk=b'processing-fixture-native',b'processing-fixture-sdk'
        binding['sdkProfile']={'schema':'rdk.x5-calibration-sdk-profile.v1',**{key:self.config[key] for key in ('sdkVersion','sensorConfig','cameraMode','csiPort')},
            'nativeSha256':hashlib.sha256(native).hexdigest(),'libvpfSha256':hashlib.sha256(sdk).hexdigest(),'librarySha256':hashlib.sha256(self.library.read_bytes()).hexdigest()}
        binding['processingProfile']={'schema':'rdk.x5-calibration-processing-profile.v1','modules':{'awb':{'mode':1,'manual_attr.gain.rgain':1,'manual_attr.gain.grgain':1,'manual_attr.gain.gbgain':1,'manual_attr.gain.bgain':1},
            'lsc':{'mode':1,'manual_attr.matrix':{'count':24,'sha256':hashlib.sha256(json.dumps([1024]*24,separators=(',',':')).encode()).hexdigest()}}}}
        binding.update(modeValue=0,modeProfile={'kind':'x5-hbn-ccm-manual-zero-v1','evidenceRef':'fixture/source mode path',**{key:hashlib.sha256(b'fixture-mode-'+key.encode()).hexdigest() for key in ('camDeviceSha256','camEngineSha256','algorithmSha256')}})
        self.config['ispFieldPolicies']['ccm.configMode']['min']=0;self.backend.isp.modules['ccm']['fields'][0]['min']=0
        original=Path.read_bytes
        mode_paths={'/usr/hobot/lib/libcam_device.so':'camDeviceSha256','/usr/hobot/lib/libcam_engine.so':'camEngineSha256','/usr/hobot/lib/libccm.so':'algorithmSha256'}
        def read(path):return native if str(path)==self.config['nativeLibrary'] else sdk if str(path)=='/usr/hobot/lib/libvpf.so.1' else b'fixture-mode-'+mode_paths[str(path)].encode() if str(path) in mode_paths else original(path)
        return result,binding,read

    def test_ccm_processing_stage_checks_actual_wb_and_large_mesh_digest_before_apply(self):
        result,binding,read=self.ccm_processing_fixture()
        with mock.patch.object(Path,'read_bytes',read):applied=self.camera.execute('calibration_apply',{'result':result,'options':{}})
        ev=applied['calibrationEvidence'];self.assertEqual(ev['processingProfileVerification'],'matched_declared_sdk_processing_state')
        expected=hashlib.sha256(json.dumps(binding['processingProfile'],sort_keys=True,separators=(',',':')).encode()).hexdigest()
        self.assertEqual(ev['ccmModeVerification'],'matched_sdk_manual_zero_profile');self.assertEqual(applied['baseline']['config']['modules']['ccm']['configMode'],0);self.assertEqual(ev['processingProfileSha256'],expected);self.assertEqual(applied['appliedHash'],applied['readbackHash']);self.assertEqual(self.backend.lib.writes,[5])

    def test_ccm_auto_cache_cannot_pass_a_qualified_manual_mode_binding(self):
        result,binding,read=self.ccm_processing_fixture();binding['modeValue']=1
        with mock.patch.object(Path,'read_bytes',read):
            with self.assertRaisesRegex(ValueError,'calibration_ccm_mode_profile_invalid'):self.camera.execute('calibration_apply',{'result':result,'options':{}})
        self.assertEqual(self.backend.lib.writes,[])

    def test_ccm_mode_profile_rejects_changed_algorithm_library_before_setter(self):
        result,binding,read=self.ccm_processing_fixture();binding['modeProfile']['algorithmSha256']='0'*64
        with mock.patch.object(Path,'read_bytes',read):
            with self.assertRaisesRegex(ValueError,'calibration_ccm_mode_profile_mismatch'):self.camera.execute('calibration_apply',{'result':result,'options':{}})
        self.assertEqual(self.backend.lib.writes,[])

    def test_processing_mismatch_rejects_external_wb_or_mesh_change_before_setter_and_preserves_journal(self):
        result,_binding,read=self.ccm_processing_fixture();lib=self.backend.lib
        for module,offset,value,encoding in ((1,4,1.125,'f'),(4,4,1040,'H')):
            old=lib.state[module];changed=bytearray(old);struct.pack_into('='+encoding,changed,offset,value);lib.state[module]=bytes(changed)
            journal=self.camera.journal_file.read_bytes() if self.camera.journal_file.exists() else None
            try:
                with mock.patch.object(Path,'read_bytes',read):
                    with self.assertRaisesRegex(ValueError,'calibration_processing_state_mismatch') as caught:self.camera.execute('calibration_apply',{'result':result,'options':{}})
                self.assertTrue(caught.exception.calibration_mapping_prewrite);self.assertEqual(lib.writes,[]);self.assertFalse(self.camera.unconfirmed)
                self.assertEqual(self.camera.journal_file.read_bytes() if self.camera.journal_file.exists() else None,journal)
            finally:lib.state[module]=old

    def test_processing_profile_rejects_unknown_fields_bad_counts_boolean_or_unbound_identity(self):
        result,binding,read=self.ccm_processing_fixture();profile=copy.deepcopy(binding['processingProfile'])
        cases=[({'awb':{'invented':1}},'calibration_processing_field_unavailable'),({'lsc':{'manual_attr.matrix':{'count':23,'sha256':'a'*64}}},'calibration_processing_profile_invalid'),({'awb':{'mode':True}},'calibration_processing_profile_invalid')]
        for modules,code in cases:
            binding['processingProfile']={**profile,'modules':modules}
            with mock.patch.object(Path,'read_bytes',read):
                with self.assertRaisesRegex(ValueError,code):self.camera.execute('calibration_apply',{'result':result,'options':{}})
        binding['processingProfile']=profile;del binding['sdkProfile']
        with self.assertRaisesRegex(ValueError,'calibration_processing_identity_required'):self.camera.execute('calibration_apply',{'result':result,'options':{}})
        self.assertEqual(self.backend.lib.writes,[])

    def test_pipeline_precondition_rejects_absent_stale_or_removed_declarations_before_any_sdk_write(self):
        binding={'pipelinePreparation':{'schema':'rdk.x5-calibration-pipeline-preparation.v1','kind':'dpcc-auto-factory-then-bypass-ge-dpcc'}}
        isp=self.backend.isp
        for options,code in (({},'calibration_pipeline_probe_required'),({'pipelinePreparationSha256':'a'*64},'calibration_pipeline_profile_changed')):
            with self.assertRaisesRegex(ValueError,code):isp.calibration_pipeline_preparation(binding,{'operation':'lsc'},{},options)
        with self.assertRaisesRegex(ValueError,'calibration_pipeline_profile_changed'):
            isp.calibration_pipeline_preparation({}, {'operation':'lsc'}, {}, {'pipelinePreparationSha256':'a'*64})
        self.assertIsNone(isp.calibration_pipeline_preparation({}, {'operation':'lsc'}, {}, {}))
        self.assertEqual(self.backend.lib.writes,[])

    def test_pipeline_declaration_is_canonical_without_loading_codec_or_qualifying_hardware(self):
        profile={'kind':'dpcc-auto-factory-then-bypass-ge-dpcc','schema':'rdk.x5-calibration-pipeline-preparation.v1','codecLibrary':'/not-loaded'}
        self.camera.config['calibrationBindings']={'lsc':{'pipelinePreparation':profile}}
        first=self.camera.calibration_preparations()
        self.camera.config['calibrationBindings']['lsc']['pipelinePreparation']=dict(reversed(list(profile.items())))
        self.assertEqual(first,self.camera.calibration_preparations())
        self.assertEqual(first['lsc']['qualification'],'declared-not-qualified');self.assertEqual(self.backend.lib.writes,[])

    def pipeline_fixture(self):
        """Toy SDK with hidden AUTO bytes and the observed MANUAL/bypass conflict."""
        lib=self.backend.lib;lib.names={**lib.names,2:'module_control',12:'dpcc'}
        lib.fields[2]=[('version',0,0,1,0,0,0),('module.u32Key',4,1,1,0,16383,1)]
        lib.state[2]=struct.pack('=iI',0,16382)
        lib.fields[12]=[('mode',0,0,1,0,1,1),('manual_attr.fixture',4,1,1,float('nan'),float('nan'),0)]
        lib.state[12]=struct.pack('=iII',1,4,0)
        old_normalize=lib.x5w_module_normalize
        def normalize(module,data,size):
            if module!=12:return old_normalize(module,data,size)
            mode,manual,auto=struct.unpack('=iII',ctypes.string_at(data,size))
            if mode not in (0,1):return -95
            ctypes.memmove(data,struct.pack('=iII',mode,manual if mode else 0,auto if not mode else 0),size);return 0
        lib.x5w_module_normalize=Function(normalize)
        old_get=lib.x5w_module_get
        def get(ctx,module,out,cap):
            if module==12 and not struct.unpack('=iI',lib.state[2])[1]&32:
                mode,manual,auto=struct.unpack('=iII',lib.state[12]);ctypes.memmove(out,struct.pack('=iII',mode,17,auto),12);return 0
            return old_get(ctx,module,out,cap)
        lib.x5w_module_get=Function(get)
        self.backend.isp=isp_module.Isp(self.backend,self.config,camera.NativeError,camera.digest);self.backend.isp.current=None;self.backend.isp.snapshot()
        self.camera.execute('tuning_get',{});source=self.config_now();target=copy.deepcopy(source);target['modules']['lsc']['manual_attr.matrix']=[1536]*24
        plan={'profileSha256':'e'*64,'kind':'dpcc-auto-factory-then-bypass-ge-dpcc','dpccAuto':struct.pack('=iII',0,0,17),'sourceTuning':source,'targetFlags':16382 & ~48,'requiresAutoProfile':True,
            'codecSha256':'a'*64,'codecLayoutSha256':'b'*64,'archiveSha256':'c'*64,'factoryTableSha256':'d'*64,'tableIndex':0,'evidenceRef':'stateful SDK fixture only'}
        mapped={'tuning':target,'pipelinePreparation':plan,'evidence':{'operation':'lsc','qualityVerification':'unverified'}}
        self.backend.isp.map_calibration=lambda *_args:mapped
        result=self.result('lsc',{k:[[1,1],[1,1]] for k in ('R','Gr','Gb','B')},grid={'xCentersNormalized':[0,1],'yCentersNormalized':[0,1]})
        return source,result,mapped

    def test_pipeline_preparation_uses_fresh_sdk_snapshot_preserves_original_and_restores_hidden_auto_data(self):
        original,result,_=self.pipeline_fixture()
        applied=self.camera.execute('calibration_apply',{'result':result,'options':{}})
        evidence=applied['calibrationEvidence']['pipelinePreparation']
        self.assertEqual(evidence['status'],'verified_with_final_sdk_readback_and_new_frame');self.assertTrue(evidence['autoProfileApplied'])
        self.assertEqual(applied['appliedHash'],applied['readbackHash']);self.assertEqual(self.camera.original,original)
        self.assertEqual(self.backend.lib.writes,[12,2,4]);self.assertEqual(applied['baseline']['config']['modules']['dpcc']['mode'],0)
        saved=self.backend.isp.load_snapshot(applied['baseline']['config']['snapshotId'])
        self.assertEqual(struct.unpack('=iII',base64.b64decode(saved['modules']['dpcc'])),(0,0,17))
        self.assertFalse(self.camera.unconfirmed);self.assertTrue(self.camera.changed)
        restored=self.camera.execute('restore_tuning',{'tuning':original,'tuningHash':camera.digest(original)})
        self.assertEqual(restored['readbackHash'],camera.digest(original));self.assertFalse(self.camera.changed)

    def test_pipeline_preparation_failure_after_a_setter_keeps_original_and_unconfirmed_without_prewrite_marker(self):
        original,result,_=self.pipeline_fixture();self.backend.lib.fail_module=12
        with self.assertRaises(camera.NativeError) as rejected:self.camera.execute('calibration_apply',{'result':result,'options':{}})
        self.assertFalse(getattr(rejected.exception,'calibration_mapping_prewrite',False));self.assertEqual(self.backend.lib.writes,[12])
        self.assertEqual(self.camera.original,original);self.assertTrue(self.camera.unconfirmed)
        self.assertEqual(json.loads(self.camera.journal_file.read_text())['outcome'],'unconfirmed')

    def test_pipeline_already_auto_skips_factory_setter_and_preserves_first_original(self):
        original,result,mapped=self.pipeline_fixture()
        self.camera.execute('calibration_apply',{'result':result,'options':{}})
        mapped['pipelinePreparation']['sourceTuning']=self.config_now()
        mapped['pipelinePreparation']['requiresAutoProfile']=False
        mapped['tuning']=copy.deepcopy(self.config_now());mapped['tuning']['modules']['lsc']['manual_attr.matrix']=[1408]*24
        self.backend.lib.writes=[]
        actual=self.camera.execute('calibration_apply',{'result':result,'options':{}})
        self.assertEqual(self.backend.lib.writes,[4]);self.assertFalse(actual['calibrationEvidence']['pipelinePreparation']['autoProfileApplied'])
        self.assertEqual(self.camera.original,original)

    def test_final_lsc_failure_after_preparation_keeps_first_original_and_requires_explicit_recovery(self):
        original,result,_=self.pipeline_fixture();self.backend.lib.fail_module=4
        with self.assertRaises(camera.NativeError):self.camera.execute('calibration_apply',{'result':result,'options':{}})
        self.assertEqual(self.backend.lib.writes,[12,2,4]);self.assertEqual(self.camera.original,original);self.assertTrue(self.camera.unconfirmed)
        self.backend.lib.fail_module=None
        restored=self.camera.execute('restore_tuning',{'tuning':original,'tuningHash':camera.digest(original)})
        self.assertEqual(restored['readbackHash'],camera.digest(original));self.assertFalse(self.camera.unconfirmed)

    def test_pipeline_preparation_refuses_other_module_changes_instead_of_accepting_them_as_a_new_baseline(self):
        original,result,_=self.pipeline_fixture();old=self.backend.lib.x5w_module_set
        def set_and_change(ctx,module,data,size):
            code=old(ctx,module,data,size)
            if module==12:
                raw=bytearray(self.backend.lib.state[3]);struct.pack_into('=f',raw,4,1);self.backend.lib.state[3]=bytes(raw)
            return code
        self.backend.lib.x5w_module_set=Function(set_and_change)
        with self.assertRaisesRegex(camera.NativeError,'isp_pipeline_preparation_other_module_changed'):
            self.camera.execute('calibration_apply',{'result':result,'options':{}})
        self.assertEqual(self.backend.lib.writes,[12]);self.assertTrue(self.camera.unconfirmed);self.assertEqual(self.camera.original,original)

    def require_live_library_load(self):
        original_load = self.backend.lib.x5w_tuning_load
        def load(ctx, path):
            self.assertTrue(self.camera.running, 'scene switch must follow successful stream start')
            return original_load(ctx, path)
        self.backend.lib.x5w_tuning_load = Function(load)

    def test_explicit_recovery_after_daemon_crash_establishes_its_own_sdk_context(self):
        original=self.config_now()
        self.camera.execute('controls_set',{'values':{'brightness':1}})
        fresh_backend=Backend(self.config)
        restarted=camera.Camera(self.config,backend=fresh_backend,preflight=lambda:{})
        self.assertIsNone(fresh_backend.isp)
        self.assertTrue(restarted.unconfirmed)
        with self.assertRaisesRegex(ValueError,'write_unconfirmed'):
            restarted.execute('controls_set',{'values':{'brightness':2}})
        result=restarted.execute('restore_tuning',{'tuning':original,'tuningHash':camera.digest(original)})
        self.assertIsNotNone(fresh_backend.isp)
        self.assertEqual(result['readbackHash'],camera.digest(original))
        self.assertEqual(result['evidence']['streamVerification']['status'],'verified')
        self.assertFalse(restarted.changed)
        self.assertFalse(restarted.unconfirmed)

    def test_cold_recovery_start_failure_retains_original_and_unconfirmed_state(self):
        original=self.config_now()
        self.camera.execute('controls_set',{'values':{'brightness':1}})
        fresh_backend=Backend(self.config)
        fresh_backend.start=mock.Mock(side_effect=camera.NativeError('fixture_start_failed',-5))
        restarted=camera.Camera(self.config,backend=fresh_backend,preflight=lambda:{})
        with self.assertRaisesRegex(camera.NativeError,'fixture_start_failed'):
            restarted.execute('restore_tuning',{'tuning':original,'tuningHash':camera.digest(original)})
        self.assertTrue(restarted.unconfirmed)
        self.assertFalse(restarted.running)
        self.assertFalse(restarted.cleanup_required)  # The failed start was independently stopped.
        self.assertEqual(restarted.original,original)

    def test_library_restore_after_preview_stop_starts_before_scene_switch(self):
        original = self.config_now()
        self.camera.recovery_scope = 'library'
        self.camera.execute('preview_stop', {})
        self.require_live_library_load()
        result = self.camera.execute('restore_tuning', {'tuning': original, 'tuningHash': camera.digest(original)})
        self.assertEqual(result['readbackHash'], camera.digest(original))
        self.assertEqual(result['evidence']['streamVerification']['status'], 'verified')
        self.assertEqual(len(self.backend.lib.loads), 1)
        self.assertFalse(self.camera.unconfirmed)

    def test_library_import_after_preview_stop_starts_before_scene_switch(self):
        self.camera.execute('preview_stop', {})
        self.require_live_library_load()
        blob = self.library.read_bytes()
        result = self.camera.execute('tuning_load', {'contentBase64': base64.b64encode(blob).decode(), 'sha256': hashlib.sha256(blob).hexdigest()})
        self.assertEqual(result['evidence']['streamVerification']['status'], 'verified')
        self.assertEqual(len(self.backend.lib.loads), 1)

    def test_failed_restart_before_library_restore_never_calls_scene_switch(self):
        original = self.config_now()
        self.camera.recovery_scope = 'library'
        self.camera.execute('preview_stop', {})
        def failed_start():
            raise camera.NativeError('fixture_start_failed', -36)
        self.backend.start = failed_start
        with self.assertRaisesRegex(camera.NativeError, 'fixture_start_failed'):
            self.camera.execute('restore_tuning', {'tuning': original, 'tuningHash': camera.digest(original)})
        self.assertEqual(self.backend.lib.loads, [])
        self.assertFalse(self.camera.unconfirmed)

    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);root=Path(self.temp.name)
        self.library=root/'base.json';self.library.write_text('{"bright":0,"blc":[0,0,0,0]}')
        self.config={'token':'t'*24,'board':'RDK X5','sensorModel':'IMX415','sensorVendor':'Sony','sdkVersion':'fixture-sdk','cameraInterface':'MIPI CSI-2','cameraMode':'fixture','nativeLibrary':'/fixture.so','sensorConfig':'imx415-30fps-2lane','csiPort':0,'port':3217,'stateDir':str(root/'private'),'colorMatrix':'bt709','colorRange':'limited','blackLevel':0,'whiteLevel':1023,'discardFrames':1,'effectLibrary':str(self.library),
          'modeReadbackEvidence':{'awb':'fixture/mode-roundtrip-qualified'},'awbGainLimits':{'min':.5,'max':4,'evidenceRef':'fixture/operator-bounds'},'ispFieldPolicies':{'ccm.manual_attr.cc_matrix':{'min':-4,'max':4,'evidenceRef':'fixture/sdk-validation'},'ccm.configMode':{'min':1,'max':1,'evidenceRef':'fixture/manual-mode'}},
          'calibrationBindings':{'ccm':{'module':'ccm','field':'manual_attr.cc_matrix','matrixOrder':'row-major','modeField':'configMode','modeValue':1,'evidenceRef':'fixture/sdk-schema'},'lsc':{'module':'lsc','field':'manual_attr.matrix','xPositionsNormalized':[0,.5,1],'yPositionsNormalized':[0,1],'channelOrder':['R','Gr','Gb','B'],'unityCode':1024,'modeField':'mode','modeValue':1,'evidenceRef':'fixture/mesh-schema'},'awb':{'module':'awb','gainFields':{'manual_attr.gain.rgain':'redGain','manual_attr.gain.grgain':'greenGain','manual_attr.gain.gbgain':'greenGain','manual_attr.gain.bgain':'blueGain'},'modeField':'mode','modeValue':1,'evidenceRef':'fixture/wb-schema'},'blc':{'target':'effect-library','evidenceRef':'fixture/json-schema','mappings':[{'resultPath':[k],'jsonPointer':'/blc/'+str(i),'encoding':'integer','min':0,'max':1023} for i,k in enumerate(('R','Gr','Gb','B'))]}}}
        self.backend=Backend(self.config);self.camera=camera.Camera(self.config,backend=self.backend,preflight=lambda:{'source':'fixture'});self.camera.execute('bringup',{})
    def test_legacy_color_process_is_observed_without_replaying_its_stale_alias_after_cproc(self):
        lib=self.backend.lib
        lib.names={**lib.names,14:'color_process'}
        lib.fields[14]=[('mode',0,0,1,0,1,1),('manual_attr.contrast',4,2,1,0,2,0)]
        lib.state[14]=struct.pack('=if',1,1)
        old_set=lib.x5w_module_set
        def coupled(ctx,module,data,n):
            self.assertNotEqual(module,14,'dependent alias must never be written as independent configuration')
            result=old_set(ctx,module,data,n)
            if module==3:
                mode,bright,contrast,saturation,hue=struct.unpack('=iffff',lib.state[3])
                lib.state[14]=struct.pack('=if',mode,contrast)
            return result
        lib.x5w_module_set=Function(coupled)
        self.backend.isp.pointer.unlink()
        isp=isp_module.Isp(self.backend,self.config,camera.NativeError,camera.digest)
        self.backend.isp=isp
        baseline=isp.read();candidate=copy.deepcopy(baseline)
        self.assertNotIn('color_process',baseline['modules'])
        self.assertIn('color_process',isp.scope_evidence()['observedOnlyModules'])
        self.assertEqual(isp.scope_evidence()['dependentObservations']['color_process'],'dependent_cproc_observation')
        candidate['modules']['cproc']['manual_attr.contrast']=ctypes.c_float(1.02).value
        actual=isp.apply(candidate,intent='modules')
        self.assertEqual(actual,candidate)
        self.assertEqual(struct.unpack('=if',lib.state[14])[1],ctypes.c_float(1.02).value)
        self.assertNotIn(14,lib.writes)
        with self.assertRaisesRegex(ValueError,'invalid_isp_configuration_modules'):
            isp_module.Isp(self.backend,{**self.config,'ispConfigurationModules':['exposure','awb','cproc','color_process']},camera.NativeError,camera.digest)

    def config_now(self):return copy.deepcopy(self.backend.isp.read())
    def legacy_gamma_snapshot(self):
        isp=self.backend.isp
        saved=isp_module.private_json(isp.dir/(isp.current+'.json'))
        isp.modules['gamma']={'id':6,'size':8,'writable':True,'fields':[
            {'name':'manual_attr.curve','offset':0,'count':1,'type':3,'min':None,'max':None,'editable':False,'boundsSource':'sdk-header'},
            {'name':'auto_attr.auto_level','offset':2,'count':1,'type':5,'min':None,'max':None,'editable':False,'boundsSource':'sdk-header'},
            {'name':'auto_attr.gain','offset':4,'count':1,'type':2,'min':None,'max':None,'editable':False,'boundsSource':'sdk-header'},
            {'name':'auto_attr.curve','offset':2,'count':3,'type':3,'min':None,'max':None,'editable':False,'boundsSource':'sdk-header'},
        ]}
        isp.configuration_modules=sorted([*isp.configuration_modules,'gamma'])
        isp.layout=isp.layout_hash(isp.modules)
        added={'auto_attr.auto_level','auto_attr.gain','auto_attr.curve'}
        legacy_modules={name:{**module,'fields':[dict(field) for field in module['fields']]}
                        for name,module in isp.modules.items()}
        legacy_modules['gamma']['fields']=[field for field in legacy_modules['gamma']['fields'] if field['name'] not in added]
        snapshot_id=hashlib.sha256(b'fixture-legacy-gamma-snapshot').hexdigest()[:32]
        saved['layoutHash']=isp.layout_hash(legacy_modules)
        saved['modules']['gamma']=base64.b64encode(bytes(range(8))).decode()
        path=isp.dir/(snapshot_id+'.json');isp_module.atomic_json(path,saved)
        return snapshot_id,path,saved
    def result(self,op,values,**extra):return {'schema':'rdk.x5-calibration-result.v1','status':'computed','operation':op,'parameters':{'values':values,**extra},'outputSha256':'a'*64}
    def vendor_binding(self, mappings=None, template=None):
        isp=self.backend.isp
        if template is not None:
            self.library.write_text(json.dumps(template));isp.snapshot(self.library.read_bytes())
        current=isp.read();saved=isp.load_snapshot(current['snapshotId'])
        baseline={name:isp.values(isp.modules[name],isp.normalized(isp.modules[name],base64.b64decode(raw))) for name,raw in saved['modules'].items()}
        binding={'schema':isp_module.EXPORT_BINDING,**{key:self.config[key] for key in isp_module.EXPORT_PROFILE},'layoutHash':isp.layout,
            'templateSha256':saved['librarySha256'],'baselineModulesSha256':camera.digest(baseline),'evidenceRef':'software-fixture/explicit-template-schema-not-a-vendor-binding',
            'mappings':mappings or [{'module':'cproc','field':'manual_attr.bright','jsonPointer':'/bright','encoding':'float32','min':-127,'max':127}]}
        self.config['effectLibraryExportBinding']=binding;self.camera.config['effectLibraryExportBinding']=binding
        return binding
    def vendor_export(self):return self.camera.execute('tuning_export',{})['vendorCandidate']
    def vendor_inputs(self,candidate):return {'artifactRole':'vendor_effect_library_candidate','contentBase64':candidate['contentBase64'],'sha256':candidate['sha256']}

    def test_native_exposure_rule_retains_actual_sdk_line_period_only_for_seconds_exposure(self):
        self.config['modeReadbackEvidence']['exposure']='fixture/actual-mode-qualified'
        period=12.345679351710714
        original=self.backend.controls
        def controls():
            return {**original(),'exposureUs':{'value':10000,'min':98.76543481368572,'max':30000.001192092896,'writable':True,'active':True,'nativeLinePeriodUs':period},'gain':{'value':1,'min':1,'max':64,'writable':True,'active':True}}
        self.backend.controls=controls
        baseline=self.backend.isp.baseline()
        exposure=next(rule for rule in baseline['rules'] if rule['path']=='/modules/exposure/manual_attr.exp_time')
        self.assertEqual(exposure['nativeLinePeriodUs'],period)
        self.assertEqual(exposure['precision'],'float32')
        self.assertNotIn('step',exposure)
        self.assertTrue(all('nativeLinePeriodUs' not in rule for rule in baseline['rules'] if rule is not exposure))
        for invalid in (0,-1,float('nan'),float('inf'),True):
            bad=controls();bad['exposureUs']['nativeLinePeriodUs']=invalid
            self.backend.controls=lambda:bad
            with self.assertRaisesRegex(ValueError,'line_period_invalid'):self.backend.isp.baseline()
        self.assertEqual(self.backend.lib.writes,[])

    def test_vendor_export_without_binding_is_blocked_and_legacy_library_is_explicit_archive(self):
        self.camera.execute('controls_set',{'values':{'brightness':17}})
        result=self.camera.execute('tuning_export',{})
        self.assertEqual(result['vendorCandidate']['status'],'blocked');self.assertEqual(result['vendorCandidate']['reason'],'vendor_export_binding_required')
        self.assertNotIn('contentBase64',result['vendorCandidate']);self.assertFalse(result['independentlyDeployable'])
        self.assertEqual(result['archivedLibraryRole'],'previously_declared_input_not_current_module_export')
        self.assertEqual(json.loads(base64.b64decode(result['contentBase64']))['bright'],0)
        self.assertEqual(result['config']['modules']['cproc']['manual_attr.bright'],17)
        self.assertEqual(self.backend.lib.loads,[])

    def test_vendor_export_encodes_actual_module_change_and_keeps_template_unmapped_values(self):
        binding=self.vendor_binding();self.camera.execute('controls_set',{'values':{'brightness':17}})
        before=self.backend.lib.gets;result=self.camera.execute('tuning_export',{});candidate=result['vendorCandidate'];blob=base64.b64decode(candidate['contentBase64'])
        self.assertEqual(candidate['status'],'generated_requires_target_validation');self.assertGreater(self.backend.lib.gets,before)
        self.assertEqual(json.loads(blob),{'bright':17,'blc':[0,0,0,0]});self.assertEqual(candidate['sha256'],hashlib.sha256(blob).hexdigest());self.assertEqual(candidate['bytes'],len(blob))
        self.assertEqual(candidate['modifiedFields'],['cproc.manual_attr.bright']);self.assertEqual(candidate['bindingHash'],camera.digest(binding));self.assertEqual(candidate['sourceReadbackHash'],result['readbackHash'])
        self.assertEqual(candidate['hardwareVerification'],'unverified');self.assertEqual(candidate['qualityVerification'],'unverified')
        self.assertNotIn('snapshotId',candidate);self.assertNotIn('nativeBase64',json.dumps(candidate));self.assertNotIn(str(self.temp.name),json.dumps(candidate))
        self.assertEqual(base64.b64decode(result['contentBase64']),self.library.read_bytes());self.assertEqual(self.backend.lib.loads,[])

    def test_vendor_export_rejects_every_unmapped_modified_field_and_profile_binding_mismatch(self):
        binding=self.vendor_binding();self.camera.execute('controls_set',{'values':{'brightness':17,'contrast':1.5}})
        blocked=self.vendor_export();self.assertEqual(blocked['reason'],'vendor_export_unmapped_modified_field');self.assertNotIn('contentBase64',blocked)
        for key,value in (('sdkVersion','wrong-sdk'),('sensorConfig','imx415-30fps-4lane'),('cameraMode','wrong-mode'),('csiPort',2),('layoutHash','f'*64),('templateSha256','e'*64),('baselineModulesSha256','d'*64)):
            old=binding[key];binding[key]=value
            self.assertEqual(self.vendor_export()['status'],'blocked');binding[key]=old
        self.assertEqual(self.backend.lib.loads,[])

    def test_vendor_export_requires_explicit_array_shape_order_and_existing_numeric_targets(self):
        row={'module':'ccm','field':'manual_attr.cc_matrix','jsonPointer':'/matrix','encoding':'float32','min':-4,'max':4,'shape':[3,3],'order':[0,3,6,1,4,7,2,5,8]}
        self.vendor_binding([row],{'bright':0,'matrix':[[1,0,0],[0,1,0],[0,0,1]]})
        candidate=self.config_now();values=[1.25,.25,0,0,1,0,0,0,.75];candidate['modules']['ccm']['manual_attr.cc_matrix']=values
        self.camera.apply_full(candidate)
        artifact=self.vendor_export();self.assertEqual(json.loads(base64.b64decode(artifact['contentBase64']))['matrix'],[[1.25,0,0],[.25,1,0],[0,0,.75]])
        del row['shape'];del row['order'];self.assertEqual(self.vendor_export()['reason'],'vendor_export_array_layout_required')
        row.update(shape=[9],order=list(range(9)));self.assertEqual(self.vendor_export()['reason'],'vendor_export_target_shape_mismatch')
        row['jsonPointer']='/does-not-exist';self.assertEqual(self.vendor_export()['reason'],'vendor_export_existing_numeric_target_required')
        self.assertEqual(self.backend.lib.loads,[])

    def test_vendor_export_rejects_range_nonfinite_duplicate_and_overlapping_mapping(self):
        binding=self.vendor_binding();self.camera.execute('controls_set',{'values':{'brightness':17}})
        row=binding['mappings'][0];row['max']=10;self.assertEqual(self.vendor_export()['reason'],'vendor_export_out_of_range');row['max']=127
        row['scale']=1e308;self.assertEqual(self.vendor_export()['reason'],'vendor_export_nonfinite');row['scale']=1
        binding['mappings'].append(dict(row));self.assertEqual(self.vendor_export()['reason'],'vendor_export_mapping_overlap');binding['mappings'].pop()
        for value in (float('inf'),float('nan'),True,10**400):
            row['min']=value
            with self.assertRaises(ValueError):camera.validate_config(self.config)
        row['min']=-127;binding['evidenceRef']=''
        with self.assertRaises(ValueError):camera.validate_config(self.config)
        for blob in (b'{"bright":0,"bright":1}',b'{"bright":1e400}',b'{"bright":NaN}'):
            with self.assertRaises(ValueError):isp_module.Isp.vendor_document(blob)
        self.assertEqual(self.backend.lib.loads,[])

    def test_vendor_candidate_explicit_load_requires_owned_receipt_and_revalidates_binding_before_sdk(self):
        binding=self.vendor_binding();self.camera.execute('controls_set',{'values':{'brightness':17}});candidate=self.vendor_export();inputs=self.vendor_inputs(candidate)
        altered=json.loads(base64.b64decode(candidate['contentBase64']));altered['bright']=18;blob=json.dumps(altered).encode()
        tampered={**inputs,'contentBase64':base64.b64encode(blob).decode(),'sha256':hashlib.sha256(blob).hexdigest()}
        with self.assertRaisesRegex(ValueError,'receipt_required'):self.camera.execute('tuning_load',tampered)
        old=binding['evidenceRef'];binding['evidenceRef']='software-fixture/other-evidence'
        with self.assertRaisesRegex(ValueError,'binding_mismatch'):self.camera.execute('tuning_load',inputs)
        binding['evidenceRef']=old
        receipt=self.backend.isp.vendor_directory()/(candidate['sha256']+'.json');receipt.chmod(0o644)
        with self.assertRaisesRegex(ValueError,'private_snapshot_required'):self.camera.execute('tuning_load',inputs)
        self.assertEqual(self.backend.lib.loads,[]);self.assertFalse(self.camera.unconfirmed)

    def test_legacy_load_of_generated_bytes_does_not_gain_candidate_proof_without_role(self):
        self.vendor_binding();candidate=self.vendor_export()
        result=self.camera.execute('tuning_load',{'contentBase64':candidate['contentBase64'],'sha256':candidate['sha256']})
        self.assertNotIn('vendorCandidateValidation',result['evidence']);self.assertIsNone(self.backend.isp.vendor_last_load)
        self.assertFalse((self.backend.isp.vendor_directory()/(candidate['sha256']+'.reload.json')).exists())

    def test_vendor_candidate_reload_after_restore_compares_independent_getters_and_new_frame(self):
        original=self.config_now();self.vendor_binding();self.camera.execute('controls_set',{'values':{'brightness':17}});candidate=self.vendor_export()
        self.camera.apply_full(original,True);self.assertEqual(self.config_now()['modules']['cproc']['manual_attr.bright'],0)
        before=self.backend.lib.gets;result=self.camera.execute('tuning_load',self.vendor_inputs(candidate));receipt=result['evidence']['vendorCandidateValidation']
        self.assertEqual(json.loads(self.backend.lib.loads[-1])['bright'],17);self.assertGreater(self.backend.lib.gets,before)
        self.assertEqual(receipt['status'],'target_reload_recorded');self.assertEqual(receipt['candidateSha256'],candidate['sha256']);self.assertEqual(receipt['bindingHash'],candidate['bindingHash'])
        self.assertEqual(receipt['sourceReadbackHash'],candidate['sourceReadbackHash']);self.assertEqual(receipt['actualReloadReadbackHash'],result['readbackHash'])
        self.assertEqual(receipt['streamVerification']['status'],'verified');self.assertEqual(receipt['source'],'sdk-state-fixture');self.assertFalse(receipt['freshSessionObserved'])
        self.assertEqual(receipt['qualityVerification'],'unverified');self.assertFalse(receipt['unexposedLibraryFieldsReadback'])
        self.assertEqual(self.vendor_export()['targetValidation'],'target_reload_recorded')
        self.camera.apply_full(original,True);self.assertFalse(self.camera.unconfirmed);self.assertEqual(self.config_now()['modules']['cproc']['manual_attr.bright'],0)

    def test_vendor_candidate_ignored_load_or_bad_stream_never_records_validation(self):
        original=self.config_now();self.vendor_binding();self.camera.execute('controls_set',{'values':{'brightness':17}});candidate=self.vendor_export();self.camera.apply_full(original,True)
        self.backend.lib.x5w_tuning_load=Function(lambda *_args:0)
        with self.assertRaisesRegex(camera.NativeError,'readback_mismatch'):self.camera.execute('tuning_load',self.vendor_inputs(candidate))
        self.assertTrue(self.camera.unconfirmed);self.assertTrue(self.camera.cleanup_required)
        self.assertFalse((self.backend.isp.vendor_directory()/(candidate['sha256']+'.reload.json')).exists())

    def test_vendor_candidate_matching_sdk_readback_without_fresh_frame_is_not_recorded(self):
        original=self.config_now();self.vendor_binding();self.camera.execute('controls_set',{'values':{'brightness':17}});candidate=self.vendor_export();self.camera.apply_full(original,True)
        self.backend.frame=lambda *_args:(_ for _ in ()).throw(camera.NativeError('fixture_stream_broken_after_scene',-36))
        with self.assertRaisesRegex(camera.NativeError,'fixture_stream_broken'):self.camera.execute('tuning_load',self.vendor_inputs(candidate))
        self.assertEqual(struct.unpack_from('=f',self.backend.lib.state[3],4)[0],17)
        self.assertTrue(self.camera.unconfirmed);self.assertTrue(self.camera.cleanup_required)
        self.assertFalse((self.backend.isp.vendor_directory()/(candidate['sha256']+'.reload.json')).exists())

    def test_vendor_candidate_receipt_corruption_is_rejected_before_sdk(self):
        self.vendor_binding();candidate=self.vendor_export();receipt=self.backend.isp.vendor_directory()/(candidate['sha256']+'.json')
        record=json.loads(receipt.read_text());record.pop('exportSessionId');isp_module.atomic_json(receipt,record)
        with self.assertRaisesRegex(ValueError,'receipt_invalid'):self.camera.execute('tuning_load',self.vendor_inputs(candidate))
        self.assertEqual(self.backend.lib.loads,[])

    def test_vendor_export_covers_real_external_getter_changes_and_native_bounds(self):
        self.vendor_binding();raw=bytearray(self.backend.lib.state[3]);struct.pack_into('=f',raw,8,1.5);self.backend.lib.state[3]=bytes(raw)
        self.assertEqual(self.vendor_export()['reason'],'vendor_export_unmapped_modified_field')
        struct.pack_into('=f',raw,8,1);struct.pack_into('=f',raw,4,128);self.backend.lib.state[3]=bytes(raw)
        self.assertEqual(self.vendor_export()['reason'],'vendor_export_source_out_of_range')
        self.assertEqual(self.backend.lib.loads,[])

    def test_vendor_candidate_new_fixture_instance_does_not_fabricate_fresh_native_session(self):
        original=self.config_now();self.vendor_binding();self.camera.execute('controls_set',{'values':{'brightness':17}});candidate=self.vendor_export();old_session=self.backend.isp.session_id
        self.camera.apply_full(original,True);restarted=self.restart_camera()
        result=restarted.execute('tuning_load',self.vendor_inputs(candidate));receipt=result['evidence']['vendorCandidateValidation']
        self.assertNotEqual(receipt['reloadSessionId'],old_session);self.assertEqual(receipt['exportSessionId'],old_session)
        self.assertEqual(receipt['sessionBoundary'],'unqualified_backend_instance');self.assertFalse(receipt['freshSessionObserved'])
        self.assertEqual(receipt['hardwareVerification'],'unverified')

    def test_vendor_reload_receipt_cannot_be_fabricated_without_real_sdk_call(self):
        self.vendor_binding();candidate=self.vendor_export();blob=base64.b64decode(candidate['contentBase64'])
        with self.assertRaisesRegex(ValueError,'fresh_frame_required'):self.backend.isp.record_vendor_reload(blob,{'candidateSha256':candidate['sha256']},{'status':'verified'})
        self.assertEqual(self.backend.lib.loads,[])
    def test_capability_admission_does_not_advertise_unqualified_replay_or_unbound_calibration(self):
        self.assertNotIn('process_raw',self.camera.capabilities()['operations'])
        self.assertNotIn('capture_raw',self.camera.capabilities()['operations'])
        self.assertFalse(self.camera.capabilities()['rawReplay'])
        self.config['modeReadbackEvidence']['exposure']='fixture/qualified-exposure-readback'
        self.assertNotIn('process_raw',self.camera.capabilities()['operations'])
        self.camera.config['rawReplayProfile']={'kind':'explicit-isolated-sdk-fixture-not-hardware-admission'}
        self.assertIn('process_raw',self.camera.capabilities()['operations'])
        self.assertTrue(self.camera.capabilities()['rawReplay'])
        self.camera.config['calibrationBindings']={}
        self.assertNotIn('calibration_apply',self.camera.capabilities()['operations'])
        self.assertFalse(self.camera.capabilities()['hardwareVerified'])

    def test_actual_ae_ranges_intersect_private_policy_and_disjoint_bounds_never_write(self):
        isp=self.backend.isp
        self.config['modeReadbackEvidence']['exposure']='fixture/qualified-mode'
        isp.policies['exposure.manual_attr.exp_time']={'min':.005,'max':.02,'evidenceRef':'fixture/narrow-operator-policy'}
        original_controls=self.backend.controls
        self.backend.controls=lambda:{**original_controls(),'exposureUs':{'min':100,'max':100_000,'value':10_000,'writable':True,'active':True},'gain':{'min':1,'max':16,'value':1,'writable':True,'active':True}}
        baseline=isp.baseline()
        rule=next(row for row in baseline['rules'] if row['path']=='/modules/exposure/manual_attr.exp_time')
        self.assertEqual((rule['min'],rule['max']),(.005,.02))
        candidate=self.config_now();candidate['modules']['exposure']['manual_attr.exp_time']=ctypes.c_float(.001).value
        with self.assertRaisesRegex(ValueError,'out_of_range'):self.camera.apply_full(candidate)
        isp.policies['exposure.manual_attr.exp_time']['min']=1
        with self.assertRaisesRegex(ValueError,'range_disjoint'):isp.baseline()
        self.assertEqual(self.backend.lib.writes,[])

    def test_baseline_reanchors_live_readonly_getters_before_candidates(self):
        isp=self.backend.isp
        old=self.config_now()
        raw=bytearray(self.backend.lib.state[0]);struct.pack_into('=f',raw,4,.02);self.backend.lib.state[0]=bytes(raw)
        baseline=isp.baseline(refresh_snapshot=True);self.assertNotEqual(baseline['config']['snapshotId'],old['snapshotId'])
        saved=isp.load_snapshot(baseline['config']['snapshotId'])
        self.assertEqual(isp.values(isp.modules['exposure'],isp.normalized(isp.modules['exposure'],base64.b64decode(saved['modules']['exposure']))),baseline['config']['modules']['exposure'])
        candidate=copy.deepcopy(baseline['config']);candidate['modules']['cproc']['manual_attr.bright']=8.0
        result=self.camera.execute('apply_tuning',{'tuning':candidate,'tuningHash':camera.digest(candidate)})
        self.assertEqual(result['readbackHash'],camera.digest(candidate))

    def test_exact_journal_original_can_restore_unqualified_readonly_drift(self):
        anchor=self.config_now()
        raw=bytearray(self.backend.lib.state[0]);struct.pack_into('=f',raw,4,.02);self.backend.lib.state[0]=bytes(raw)
        original=self.config_now();self.assertEqual(original['snapshotId'],anchor['snapshotId'])
        self.camera.original=original;self.camera.changed=True;self.camera.unconfirmed=True;self.camera.recovery_scope='modules'
        forged=copy.deepcopy(original);forged['modules']['exposure']['manual_attr.exp_time']=.04
        before=list(self.backend.lib.writes)
        with self.assertRaisesRegex(ValueError,'isp_readonly_module_field'):
            self.camera.execute('restore_tuning',{'tuning':forged,'tuningHash':camera.digest(forged)})
        self.assertEqual(self.backend.lib.writes,before)
        raw=bytearray(self.backend.lib.state[0]);struct.pack_into('=f',raw,4,.03);self.backend.lib.state[0]=bytes(raw)
        result=self.camera.execute('restore_tuning',{'tuning':original,'tuningHash':camera.digest(original)})
        self.assertEqual(result['readbackHash'],camera.digest(original))
        self.assertAlmostEqual(struct.unpack_from('=f',self.backend.lib.state[0],4)[0],.02)
        self.assertFalse(self.camera.unconfirmed)

    def test_full_snapshot_get_is_independent_and_raw_structs_are_private(self):
        result=self.camera.execute('tuning_get',{});self.assertEqual(result['readbackHash'],camera.digest(result['config']));self.assertEqual(set(result['config']['modules']),{'exposure','awb','cproc','lsc','ccm'});self.assertNotIn('library',result['config']);self.assertGreater(self.backend.lib.gets,10)
    def test_readonly_sdk_observations_get_actual_bytes_outside_configuration_hash(self):
        before=self.config_now();self.backend.lib.state[2]=struct.pack('=I',42)
        result=self.camera.execute('tuning_get',{});row=result['observations']['readonly_2']
        self.assertEqual(row['status'],'observed');self.assertEqual(row['normalizedSha256'],hashlib.sha256(struct.pack('=I',42)).hexdigest());self.assertEqual(row['knownValues'],{})
        self.assertEqual(row['interpretation'],'sdk_diagnostic_bytes_not_image_quality_validation');self.assertNotIn('contentBase64',row)
        self.assertEqual(result['observations']['readonly_6']['status'],'unavailable');self.assertEqual(result['observations']['readonly_6']['sdkCode'],-95);self.assertEqual(result['readbackHash'],camera.digest(result['config']));self.assertEqual(result['config']['modules'],before['modules'])
        self.backend.lib.state[2]=struct.pack('=I',99)
        second=self.camera.execute('tuning_get',{});self.assertNotEqual(second['observations']['readonly_2']['normalizedSha256'],row['normalizedSha256']);self.assertEqual(second['readbackHash'],camera.digest(second['config']));self.assertEqual(second['config']['modules'],before['modules'])
    def test_full_apply_and_restore_compare_sdk_bytes_not_request_echo(self):
        original=self.config_now();candidate=copy.deepcopy(original);candidate['modules']['cproc']['manual_attr.contrast']=ctypes.c_float(1.3).value
        result=self.camera.execute('apply_tuning',{'tuning':candidate,'tuningHash':camera.digest(candidate)});self.assertEqual(result['readbackHash'],camera.digest(candidate));self.assertTrue(self.camera.changed)
        self.camera.execute('restore_tuning',{'tuning':original,'tuningHash':camera.digest(original)});self.assertFalse(self.camera.changed);self.assertEqual(self.backend.lib.loads,[])
    def test_ignored_sdk_write_is_unconfirmed_and_fences_new_writes(self):
        candidate=self.config_now();candidate['modules']['cproc']['manual_attr.bright']=20;self.backend.lib.ignore=True
        with self.assertRaisesRegex(camera.NativeError,'isp_module_readback_mismatch'):self.camera.execute('apply_tuning',{'tuning':candidate,'tuningHash':camera.digest(candidate)})
        self.assertTrue(self.camera.unconfirmed)
        with self.assertRaisesRegex(ValueError,'restore_required'):self.camera.execute('controls_set',{'values':{'brightness':2}})
    def test_partial_module_write_is_recoverable_after_restart(self):
        original=self.config_now();candidate=copy.deepcopy(original);candidate['modules']['awb']['manual_attr.gain.rgain']=2;candidate['modules']['cproc']['manual_attr.bright']=30;self.backend.lib.fail_module=3
        with self.assertRaises(camera.NativeError):self.camera.apply_full(candidate)
        self.assertEqual(struct.unpack_from('=f',self.backend.lib.state[1],4)[0],2)
        self.backend.lib.fail_module=None;restarted=camera.Camera(self.config,backend=self.backend,preflight=lambda:{})
        self.assertTrue(restarted.unconfirmed);restarted.apply_full(original,True);self.assertFalse(restarted.unconfirmed)
        self.assertEqual(self.backend.lib.loads,[])
        self.assertIsNone(restarted.recovery_scope)

    def restart_camera(self):
        # Reconstruct both objects from private files, rather than inheriting
        # the first daemon's in-memory snapshot pointer or recovery intent.
        self.backend.isp = isp_module.Isp(self.backend,self.config,camera.NativeError,camera.digest)
        return camera.Camera(self.config,backend=self.backend,preflight=lambda:{})

    def optional_module_fixture(self, disabled=True):
        config={**self.config,'stateDir':str(Path(self.temp.name)/('partial' if disabled else 'strict'))}
        names={13:'hdr_exposure',24:'autofocus',25:'rgbir'}
        if disabled:
            config['disabledIspModules']={name:{**{key:config[key] for key in ('sdkVersion','cameraMode','sensorConfig')},
                'observedSdkCode':-35,'evidenceRef':'fixture/linear-module-getter-failure'} for name in names.values()}
        backend=Backend(config)
        backend.lib.names={**backend.lib.names,**names}
        for module_id in names:
            backend.lib.state[module_id]=struct.pack('=i',1)
            backend.lib.fields[module_id]=[('mode',0,0,1,0,1,1)]
        getter=backend.lib.get
        def optional_get(ctx,module_id,out,size):
            return -35 if module_id in names else getter(ctx,module_id,out,size)
        backend.lib.x5w_module_get=Function(optional_get)
        instance=camera.Camera(config,backend=backend,preflight=lambda:{})
        return config,backend,instance

    def test_explicit_disabled_modules_keep_actual_error_and_partial_scope_without_writes(self):
        config,backend,instance=self.optional_module_fixture()
        instance.execute('bringup',{})
        exported=instance.execute('tuning_export',{})
        self.assertEqual(exported['excludedModules'],config['disabledIspModules'])
        self.assertEqual(exported['evidence']['moduleReadbackScope'],'configured_public_modules_partial')
        self.assertEqual(base64.b64decode(exported['contentBase64']),self.library.read_bytes())
        for name in config['disabledIspModules']:
            self.assertNotIn(name,exported['config']['modules'])
            row=exported['observations'][name]
            self.assertEqual((row['status'],row['sdkCode']),('unavailable',-35))
            self.assertTrue(row['excludedFromSnapshot'])
            self.assertEqual(row['exclusionEvidence']['observedSdkCode'],-35)
        candidate=copy.deepcopy(exported['config']);candidate['modules']['hdr_exposure']={'mode':1}
        with self.assertRaisesRegex(ValueError,'complete_isp_snapshot_required'):
            instance.apply_full(candidate)
        self.assertEqual(backend.lib.writes,[])
        self.assertEqual(backend.lib.loads,[])

    def test_get_control_fail_without_explicit_exclusion_still_fails_closed(self):
        _config,backend,instance=self.optional_module_fixture(False)
        with self.assertRaises(camera.NativeError) as failed: instance.execute('bringup',{})
        self.assertEqual(failed.exception.sdk_code,-35)
        self.assertEqual(str(failed.exception),'isp_module_readback_failed')
        self.assertEqual(backend.lib.writes,[])

    def test_disabled_configuration_cannot_restore_a_broader_old_snapshot(self):
        _config,backend,instance=self.optional_module_fixture()
        # An otherwise equal pipeline without exclusions has another layout.
        broad_config={**instance.config};broad_config.pop('disabledIspModules')
        broad=isp_module.Isp(backend,broad_config,camera.NativeError,camera.digest)
        instance.execute('bringup',{})
        candidate=copy.deepcopy(backend.isp.read());candidate['layoutHash']=broad.layout
        with self.assertRaisesRegex(ValueError,'unsupported_isp_tuning_format'):
            instance.apply_full(candidate,True)
        self.assertEqual(backend.lib.writes,[])

    def test_disabled_configuration_rejects_core_unknown_names_and_wrong_identity(self):
        config,backend,_instance=self.optional_module_fixture()
        row=next(iter(config['disabledIspModules'].values()))
        for disabled in ({'exposure':row},{'awb':row},{'cproc':row},
                         {'hdr_exposure':{**row,'sdkVersion':'another-sdk'}},
                         {'hdr_exposure':{**row,'sensorConfig':'imx415-30fps-4lane'}},
                         {'hdr_exposure':{**row,'cameraMode':'another-mode'}},
                         {'hdr_exposure':{**row,'observedSdkCode':False}},
                         {'hdr_exposure':{**row,'evidenceRef':''}},
                         {'hdr_exposure':{**row,'path':'/tmp/anything'}}):
            with self.assertRaisesRegex(ValueError,'invalid_disabled_isp_modules'):
                camera.validate_config({**config,'disabledIspModules':disabled})
        with self.assertRaisesRegex(ValueError,'invalid_disabled_isp_modules'):
            isp_module.Isp(backend,{**config,'disabledIspModules':{'not_a_real_module':row}},camera.NativeError,camera.digest)
        with self.assertRaisesRegex(ValueError,'invalid_inputs'):
            self.camera.execute('tuning_get',{'disabledIspModules':config['disabledIspModules']})

    def test_module_intent_is_durable_before_sdk_write_and_recovery_never_loads_scene(self):
        original=self.config_now();candidate=copy.deepcopy(original)
        candidate['modules']['cproc']['manual_attr.contrast']=ctypes.c_float(1.05).value
        setter=self.backend.lib.set
        def checked_write(*args):
            row=json.loads(self.camera.journal_file.read_text())
            self.assertEqual((row['outcome'],row['recoveryScope']),('pending','modules'))
            self.assertEqual(row['original'],original)
            return setter(*args)
        self.backend.lib.x5w_module_set=Function(checked_write)
        self.camera.apply_full(candidate)
        restored=self.camera.apply_full(original,True)
        self.assertEqual(restored['evidence']['writeIntent'],'modules')
        self.assertEqual(restored['evidence']['streamVerification']['status'],'verified')
        self.assertEqual(self.backend.lib.loads,[])
        self.assertIsNone(json.loads(self.camera.journal_file.read_text())['recoveryScope'])

    def test_failed_controls_write_recovers_complete_original_without_scene_after_restart(self):
        original=self.config_now();setter=self.backend.set_control
        def failed_write(*args):
            row=json.loads(self.camera.journal_file.read_text())
            self.assertEqual((row['outcome'],row['recoveryScope']),('pending','modules'))
            setter(*args)
            raise camera.NativeError('isp_write_failed',-5)
        self.backend.set_control=failed_write
        with self.assertRaisesRegex(camera.NativeError,'isp_write_failed'):
            self.camera.execute('controls_set',{'values':{'brightness':10}})
        self.backend.set_control=setter
        restarted=self.restart_camera()
        self.assertTrue(restarted.unconfirmed)
        self.assertEqual(restarted.recovery_scope,'modules')
        restarted.apply_full(original,True)
        self.assertEqual(self.backend.lib.loads,[])
        self.assertFalse(restarted.changed)

    def test_legacy_or_invalid_scope_recovery_loads_library_conservatively(self):
        original=self.config_now();candidate=copy.deepcopy(original)
        candidate['modules']['cproc']['manual_attr.bright']=20
        for scope in (None,'unrecognized'):
            self.camera.apply_full(candidate)
            row=json.loads(self.camera.journal_file.read_text())
            if scope is None: row.pop('recoveryScope')
            else: row['recoveryScope']=scope
            self.camera.journal_file.write_text(json.dumps(row))
            restarted=self.restart_camera()
            self.assertEqual(restarted.recovery_scope,'library')
            before=len(self.backend.lib.loads)
            restarted.apply_full(original,True)
            self.assertEqual(len(self.backend.lib.loads),before+1)
            self.assertEqual(self.backend.lib.loads[-1],self.library.read_bytes())
            self.camera=restarted

    def test_restarted_module_recovery_escalates_if_declared_library_changed(self):
        original=self.config_now();candidate=copy.deepcopy(original)
        candidate['modules']['cproc']['manual_attr.bright']=20
        self.camera.apply_full(candidate)
        original_library=self.library.read_bytes()
        self.library.write_bytes(b'{"bright":91}')
        restarted=self.restart_camera()
        restored=restarted.apply_full(original,True)
        self.assertEqual(restored['evidence']['writeIntent'],'library')
        self.assertEqual(self.backend.lib.loads,[original_library])

    def test_same_sha_library_load_and_mixed_module_writes_keep_library_scope_until_original(self):
        original=self.config_now();candidate=copy.deepcopy(original)
        candidate['modules']['cproc']['manual_attr.bright']=10
        self.camera.apply_full(candidate)
        blob=self.library.read_bytes();load=self.backend.lib.tuning_load
        def checked_load(*args):
            row=json.loads(self.camera.journal_file.read_text())
            self.assertEqual((row['outcome'],row['recoveryScope']),('pending','library'))
            return load(*args)
        self.backend.lib.x5w_tuning_load=Function(checked_load)
        self.camera.execute('tuning_load',{'contentBase64':base64.b64encode(blob).decode(),'sha256':hashlib.sha256(blob).hexdigest()})
        candidate=self.config_now();candidate['modules']['cproc']['manual_attr.bright']=30
        self.camera.apply_full(candidate)
        self.camera.execute('controls_set',{'values':{'brightness':31}})
        self.assertEqual(json.loads(self.camera.journal_file.read_text())['recoveryScope'],'library')
        restarted=self.restart_camera()
        self.assertEqual(restarted.recovery_scope,'library')
        restored=restarted.apply_full(original,True)
        self.assertEqual(restored['evidence']['writeIntent'],'library')
        self.assertEqual(self.backend.lib.loads,[blob,blob])
        self.assertIsNone(restarted.recovery_scope)

    def test_other_snapshot_recovery_does_not_clear_original_scope(self):
        original=self.config_now();candidate=copy.deepcopy(original)
        candidate['modules']['cproc']['manual_attr.bright']=20
        self.camera.apply_full(candidate)
        another,_missing=self.backend.isp.snapshot()
        self.camera.apply_full(another,True)
        row=json.loads(self.camera.journal_file.read_text())
        self.assertEqual((row['outcome'],row['recoveryScope']),('confirmed','modules'))
        self.assertEqual(row['original'],original)
        self.camera.apply_full(original,True)
        self.assertEqual(self.backend.lib.loads,[])
        self.assertFalse(self.camera.changed)

    def test_different_library_snapshot_apply_journals_library_before_scene(self):
        original=self.config_now();blob=b'{"bright":24}'
        self.camera.execute('tuning_load',{'contentBase64':base64.b64encode(blob).decode(),'sha256':hashlib.sha256(blob).hexdigest()})
        new_library=self.config_now()
        self.camera.apply_full(original,True)
        load=self.backend.lib.tuning_load
        def checked_load(*args):
            self.assertEqual(json.loads(self.camera.journal_file.read_text())['recoveryScope'],'library')
            return load(*args)
        self.backend.lib.x5w_tuning_load=Function(checked_load)
        result=self.camera.apply_full(new_library)
        self.assertEqual(result['evidence']['writeIntent'],'library')
        self.assertEqual(self.backend.lib.loads[-1],blob)

    def test_legacy_controls_restore_cannot_clear_library_recovery_scope(self):
        blob=b'{"bright":24}'
        self.camera.execute('tuning_load',{'contentBase64':base64.b64encode(blob).decode(),'sha256':hashlib.sha256(blob).hexdigest()})
        before=len(self.backend.lib.writes)
        with self.assertRaisesRegex(camera.NativeError,'isp_full_library_restore_required'):
            self.camera.set_values({'brightness':0,'contrast':1,'saturation':1,'hue':0},complete=True,recovering=True)
        self.assertEqual(len(self.backend.lib.writes),before)
        self.assertEqual(self.camera.recovery_scope,'library')
    def test_unknown_snapshot_wrong_layout_and_nonrepresentable_float_reject_before_write(self):
        for edit,code in ((lambda t:t.update(snapshotId='0'*32),'FileNotFound'),(lambda t:t.update(layoutHash='f'*64),'unsupported_isp_tuning_format'),(lambda t:t['modules']['cproc'].update({'manual_attr.contrast':1.3}),'quantization')):
            candidate=self.config_now();edit(candidate);before=len(self.backend.lib.writes)
            with self.assertRaises(Exception):self.camera.apply_full(candidate)
            self.assertEqual(len(self.backend.lib.writes),before)
    def test_snapshot_migrates_exact_legacy_gamma_observer_layout(self):
        snapshot_id,path,saved=self.legacy_gamma_snapshot();isp=self.backend.isp
        self.assertNotEqual(saved['layoutHash'],isp.layout)
        self.assertEqual(isp.legacy_gamma_observer_layout(),saved['layoutHash'])
        loaded=isp.load_snapshot(snapshot_id)
        self.assertEqual(loaded['layoutHash'],saved['layoutHash'])
        self.assertEqual(len(base64.b64decode(loaded['modules']['gamma'],validate=True)),isp.modules['gamma']['size'])
        self.assertTrue(path.exists())
    def test_legacy_gamma_snapshot_migration_rejects_raw_size_and_other_schema_drift(self):
        snapshot_id,path,saved=self.legacy_gamma_snapshot();isp=self.backend.isp
        truncated=copy.deepcopy(saved);truncated['modules']['gamma']=base64.b64encode(b'x').decode()
        isp_module.atomic_json(path,truncated)
        with self.assertRaisesRegex(ValueError,'isp_snapshot_sdk_mismatch'):isp.load_snapshot(snapshot_id)
        isp_module.atomic_json(path,saved)
        isp.modules['gamma']['fields'].append({'name':'manual_attr.extra','offset':0,'count':1,'type':3,'min':None,'max':None,'editable':False,'boundsSource':'sdk-header'})
        isp.layout=isp.layout_hash(isp.modules)
        with self.assertRaisesRegex(ValueError,'isp_snapshot_sdk_mismatch'):isp.load_snapshot(snapshot_id)
    def test_readonly_fields_and_unqualified_ae_mode_never_write(self):
        candidate=self.config_now();candidate['modules']['exposure']['mode']=0
        with self.assertRaisesRegex(ValueError,'readonly'):self.camera.apply_full(candidate)
        candidate=self.config_now();candidate['modules']['exposure']['manual_attr.again']=2
        with self.assertRaisesRegex(ValueError,'readonly'):self.camera.apply_full(candidate,True)
        self.assertEqual(self.backend.lib.writes,[])
    def test_unexposed_native_configuration_change_cannot_keep_same_hash(self):
        raw=bytearray(self.backend.lib.state[0]);struct.pack_into('=I',raw,12,77);self.backend.lib.state[0]=bytes(raw)
        with self.assertRaisesRegex(camera.NativeError,'unexposed_configuration_changed'):self.camera.execute('tuning_get',{})
    def test_effect_library_load_getter_export_and_complete_original_restore(self):
        original=self.config_now();blob=b'{"bright":24,"blc":[5,6,7,8]}'
        result=self.camera.execute('tuning_load',{'contentBase64':base64.b64encode(blob).decode(),'sha256':hashlib.sha256(blob).hexdigest()})
        self.assertEqual(result['config']['modules']['cproc']['manual_attr.bright'],24);self.assertEqual(base64.b64decode(result['contentBase64']),blob);self.assertFalse(result['evidence']['unexposedLibraryFieldsReadback'])
        self.camera.apply_full(original,True);self.assertEqual(self.backend.lib.loads[-1],self.library.read_bytes())

    def test_scene_sdk_success_and_matching_getters_do_not_confirm_a_broken_stream(self):
        original = self.config_now()
        blob = b'{"bright":24,"blc":[5,6,7,8]}'
        self.backend.frame = mock.Mock(side_effect=camera.NativeError('camera_stream_start_failed', -36))
        with self.assertRaisesRegex(camera.NativeError, 'camera_stream_start_failed'):
            self.camera.execute('tuning_load', {'contentBase64':base64.b64encode(blob).decode(), 'sha256':hashlib.sha256(blob).hexdigest()})
        # Scene SDK returned zero and its public getter changed, yet no new
        # frame exists. Preserve the baseline and fence every subsequent write.
        self.assertEqual(struct.unpack_from('=f', self.backend.lib.state[3], 4)[0], 24)
        journal = json.loads(self.camera.journal_file.read_text())
        self.assertEqual(journal['outcome'], 'unconfirmed')
        self.assertTrue(journal['cleanupRequired'])
        count = len(self.backend.lib.loads)
        with self.assertRaisesRegex(camera.NativeError, 'camera_stream_cleanup_required'):
            self.camera.apply_full(original, True)
        self.camera.close()
        self.assertEqual(len(self.backend.lib.loads), count)
        self.assertEqual(json.loads(self.camera.journal_file.read_text())['outcome'], 'unconfirmed')

    def test_full_recovery_checks_frame_before_persisting_restored(self):
        original = self.config_now()
        candidate = copy.deepcopy(original)
        candidate['modules']['cproc']['manual_attr.bright'] = 20
        self.camera.apply_full(candidate)
        self.backend.frame = mock.Mock(side_effect=camera.NativeError('camera_frame_stale'))
        with self.assertRaisesRegex(camera.NativeError, 'camera_frame_stale'):
            self.camera.apply_full(original, True)
        self.assertEqual(self.config_now(), original)
        self.assertTrue(self.camera.unconfirmed)
        self.assertTrue(self.camera.cleanup_required)
        self.assertEqual(json.loads(self.camera.journal_file.read_text())['outcome'], 'unconfirmed')

    def test_scene_sdk_start_error_is_fenced_before_shutdown_can_retry(self):
        original = self.config_now()
        switch = mock.Mock(return_value=-36)
        self.backend.lib.x5w_tuning_load = Function(switch)
        blob = b'{"bright":24}'
        with self.assertRaisesRegex(camera.NativeError, 'isp_effect_library_load_failed'):
            self.camera.execute('tuning_load', {'contentBase64':base64.b64encode(blob).decode(), 'sha256':hashlib.sha256(blob).hexdigest()})
        self.assertTrue(self.camera.cleanup_required)
        self.assertTrue(json.loads(self.camera.journal_file.read_text())['cleanupRequired'])
        self.camera.close()
        self.assertEqual(switch.call_count, 1)
        restarted = camera.Camera(self.config, backend=self.backend, preflight=lambda:{})
        restarted.execute('preview_stop', {})
        with self.assertRaisesRegex(camera.NativeError, 'isp_effect_library_load_failed'):
            restarted.apply_full(original, True)
        self.assertTrue(restarted.cleanup_required)
        restarted.close()
        self.assertEqual(switch.call_count, 2)

    def test_scene_restart_allows_new_id_epoch_but_requires_new_timestamp(self):
        previous = self.camera.last_frame[False]['timestamp_ns']
        load_library = self.backend.lib.tuning_load
        def switched(*args):
            result = load_library(*args)
            self.backend.id = 0
            return result
        self.backend.lib.x5w_tuning_load = Function(switched)
        frame = self.backend.frame
        def new_frame(raw=False):
            data, info = frame(raw)
            info['timestamp_ns'] = previous + info['frame_id']
            return data, info
        self.backend.frame = new_frame
        blob = b'{"bright":24}'
        inputs = {'contentBase64':base64.b64encode(blob).decode(), 'sha256':hashlib.sha256(blob).hexdigest()}
        result = self.camera.execute('tuning_load', inputs)
        self.assertEqual(result['evidence']['streamVerification']['status'], 'verified')
        floor = self.camera.last_frame[False]['timestamp_ns']
        self.backend.frame = lambda raw=False:(b'\x40'*4+b'\x80\x80', dict(width=2,height=2,stride_y=2,stride_uv=2,size_y=4,size_uv=2,bit_depth=8,bayer=0,packing=3,alignment=0,timestamp_ns=floor,frame_id=1))
        with self.assertRaisesRegex(camera.NativeError, 'camera_frame_stale'):
            self.camera.execute('tuning_load', inputs)
        self.assertTrue(self.camera.cleanup_required)
        self.assertTrue(self.camera.unconfirmed)

    def test_scene_success_then_restore_module_error_keeps_flow_cleanup_fence(self):
        original = self.config_now()
        blob=b'{"bright":24}'
        self.camera.execute('tuning_load',{'contentBase64':base64.b64encode(blob).decode(),'sha256':hashlib.sha256(blob).hexdigest()})
        candidate = copy.deepcopy(original)
        candidate['modules']['awb']['manual_attr.gain.rgain'] = 2
        self.camera.apply_full(candidate)
        self.backend.lib.fail_module = 1
        with self.assertRaisesRegex(camera.NativeError, 'isp_module_write_failed'):
            self.camera.apply_full(original, True)
        self.assertTrue(self.camera.cleanup_required)
        count = len(self.backend.lib.loads)
        self.camera.close()
        self.assertEqual(len(self.backend.lib.loads), count)
    def test_effect_invalid_hash_json_path_inputs_fail_before_sdk(self):
        for inputs in ({'contentBase64':'e30=','sha256':'f'*64},{'contentBase64':base64.b64encode(b'[]').decode(),'sha256':hashlib.sha256(b'[]').hexdigest()},{'path':'/etc/shadow'}):
            with self.assertRaises(ValueError):self.camera.execute('tuning_load',inputs)
        self.assertEqual(self.backend.lib.loads,[])
    def test_ccm_awb_lsc_calibration_maps_and_reads_real_fixture_sdk_fields(self):
        ccm=self.result('ccm',[[1.2,0,0],[0,1,0],[0,0,.9]])
        result=self.camera.execute('calibration_apply',{'result':ccm,'options':{}});self.assertEqual(result['evidence']['config']['modules']['ccm']['manual_attr.cc_matrix'][0],ctypes.c_float(1.2).value)
        wb=self.result('awb',[{'illuminantId':'day','redGain':1.7,'greenGain':1,'blueGain':1.2}])
        result=self.camera.execute('calibration_apply',{'result':wb,'options':{'illuminantId':'day'}});self.assertEqual(result['evidence']['config']['modules']['awb']['manual_attr.gain.rgain'],ctypes.c_float(1.7).value)
        lsc=self.result('lsc',{k:[[1,2],[2,3]] for k in ('R','Gr','Gb','B')},grid={'xCentersNormalized':[.25,.75],'yCentersNormalized':[.25,.75]})
        result=self.camera.execute('calibration_apply',{'result':lsc,'options':{}});self.assertEqual(result['evidence']['config']['modules']['lsc']['manual_attr.matrix'][:6],[1024,1536,2048,2048,2560,3072])

    def test_qualified_awb_quantization_matches_strict_independent_sdk_readback(self):
        sdk_bytes = b'explicit-sdk-quantization-fixture'
        policy = {'kind':'x5-hbn-awb-q10-floor-v1','sdkVersion':self.config['sdkVersion'],
                  'libvpfSha256':hashlib.sha256(sdk_bytes).hexdigest(),'evidenceRef':'fixture/q10-observations'}
        self.config['calibrationBindings']['awb']['gainQuantization'] = policy
        original_read = Path.read_bytes
        def read_bytes(path):
            return sdk_bytes if str(path)=='/usr/hobot/lib/libvpf.so.1' else original_read(path)
        raw_set = self.backend.lib.x5w_module_set.fn
        def sdk_quantizes(ctx, module, data, n):
            code = raw_set(ctx, module, data, n)
            if module == 1:
                actual = bytearray(self.backend.lib.state[1])
                for offset in (4,8,12,16):
                    value = struct.unpack_from('=f',actual,offset)[0]
                    struct.pack_into('=f',actual,offset,int(value*1024)/1024)
                self.backend.lib.state[1]=bytes(actual)
            return code
        self.backend.lib.x5w_module_set.fn=sdk_quantizes
        requested={'illuminantId':'day','redGain':1.500732421875,'greenGain':1.,'blueGain':2.004150390625}
        with mock.patch.object(Path,'read_bytes',read_bytes):
            result=self.camera.execute('calibration_apply',{'result':self.result('awb',[requested]),'options':{'illuminantId':'day'}})
        gains=result['evidence']['config']['modules']['awb']
        self.assertEqual(gains['manual_attr.gain.rgain'],1.5)
        self.assertEqual(gains['manual_attr.gain.bgain'],2.00390625)
        self.assertEqual(result['appliedHash'],result['readbackHash'])
        self.assertEqual(result['calibrationEvidence']['requestedGains']['redGain'],requested['redGain'])
        self.assertEqual(result['calibrationEvidence']['gainQuantization'],policy)
        self.assertEqual(result['calibrationEvidence']['qualityVerification'],'unverified')

    def auto_lsc_geometry_fixture(self):
        # Actual 4x33x33 descriptor shape; still a stateful SDK fixture.
        lib = self.backend.lib
        lib.fields[4] = [('mode',0,0,1,0,1,1),
            ('manual_attr.matrix',4,3,4356,1024,16383,1),
            ('manual_attr.x_size',8716,3,32,float('nan'),float('nan'),0),
            ('manual_attr.y_size',8780,3,16,float('nan'),float('nan'),0)]
        lib.state[4] = struct.pack('=i4404H',0,*([1024]*4356+[120]*32+[68,67]*8))
        self.backend.isp = isp_module.Isp(self.backend,self.config,camera.NativeError,camera.digest)
        self.backend.isp.current = None  # This fixture changes the native layout.
        self.backend.isp.snapshot()
        self.camera.execute('tuning_get',{})
        binding = self.config['calibrationBindings']['lsc']
        binding['xPositionsNormalized'] = [i/32 for i in range(33)]
        binding['yPositionsNormalized'] = [i/32 for i in range(33)]
        return self.result('lsc',{k:[[1,1],[1,1]] for k in ('R','Gr','Gb','B')},
            grid={'xCentersNormalized':[0,1],'yCentersNormalized':[0,1]})

    def test_lsc_auto_to_manual_preserves_private_geometry_with_strict_readback(self):
        source = self.auto_lsc_geometry_fixture()
        self.assertEqual(self.camera.configuration(self.camera.controls())['modules']['lsc']['manual_attr.x_size'],[0]*32)
        result = self.camera.execute('calibration_apply',{'result':source,'options':{}})
        lsc = result['evidence']['config']['modules']['lsc']
        self.assertEqual(lsc['mode'],1)
        self.assertEqual(lsc['manual_attr.x_size'],[120]*32)
        self.assertEqual(lsc['manual_attr.y_size'],[68,67]*8)
        self.assertEqual(lsc['manual_attr.matrix'],[1024]*4356)
        self.assertEqual(result['appliedHash'],result['readbackHash'])

    def test_lsc_mode_switch_rejects_edited_or_normalized_zero_geometry_before_writes(self):
        source = self.auto_lsc_geometry_fixture()
        mapped = self.backend.isp.map_calibration(source,{})['tuning']
        for key, value in (('manual_attr.x_size',[121]*32),('manual_attr.y_size',[0]*16)):
            requested = copy.deepcopy(mapped)
            requested['modules']['lsc'][key] = value
            with self.assertRaisesRegex(ValueError,'isp_(readonly_module_field|lsc_original_geometry_required)'):
                self.backend.isp.prepare(requested)
        self.assertEqual(self.backend.lib.writes,[])

    def test_lsc_geometry_is_still_readonly_after_manual_activation(self):
        source = self.auto_lsc_geometry_fixture()
        self.camera.execute('calibration_apply',{'result':source,'options':{}})
        self.camera.execute('tuning_get',{})
        requested = self.camera.configuration(self.camera.controls())
        requested['modules']['lsc']['manual_attr.x_size'][0] += 1
        before = len(self.backend.lib.writes)
        with self.assertRaisesRegex(ValueError,'isp_readonly_module_field'):
            self.backend.isp.prepare(requested)
        self.assertEqual(len(self.backend.lib.writes),before)

    def profiled_lsc_geometry_fixture(self):
        lib=self.backend.lib
        lib.names={**lib.names,2:'module_control'}
        lib.fields[2]=[('version',0,0,1,0,0,0),('module.u32Key',4,1,1,0,16383,1)]
        lib.state[2]=struct.pack('=iI',0,16382 & ~240)
        result = self.auto_lsc_geometry_fixture()
        binding = self.config['calibrationBindings']['lsc']
        metadata = dict(width=3840,height=2160,bitDepth=10,bayer='GBRG',packing='unpacked16le',stride=7680,blackLevel=0,whiteLevel=1023)
        capture = dict(source='synthetic-fixture',preprocessing='sensor_raw_unprocessed',sensorMode='fixture')
        binding['inputProfile'] = {'kind':'raw-sample','metadata':metadata,'capture':capture}
        result['inputArtifacts'] = [{'artifactId':'synthetic-flat','sha256':'a'*64,'bytes':16588800}]
        result['inputProfile'] = {'schema':'rdk.calibration-input-profile.v1','inputs':[{'artifactId':'synthetic-flat','sha256':'a'*64,'kind':'raw-sample','metadata':metadata,'capture':capture}]}
        result['algorithm'] = {'sourceSha256':'e'*64}
        result['parameters']['grid']['geometry'] = 'fixture-edge-nodes'
        result['parameters']['blackLevels'] = dict(R=50,Gr=50,Gb=50,B=50)
        result['parameters']['values'] = {key:[[1,2],[5,6]] for key in ('R','Gr','Gb','B')}
        native_bytes, sdk_bytes = b'fixture-native', b'fixture-sdk'
        binding['sdkProfile'] = {'schema':'rdk.x5-calibration-sdk-profile.v1',**{key:self.config[key] for key in ('sdkVersion','sensorConfig','cameraMode','csiPort')},
            'nativeSha256':hashlib.sha256(native_bytes).hexdigest(),'libvpfSha256':hashlib.sha256(sdk_bytes).hexdigest(),'librarySha256':hashlib.sha256(self.library.read_bytes()).hexdigest()}
        binding['lscGeometryProfile'] = {'schema':'rdk.x5-lsc-geometry-profile.v1','width':3840,'height':2160,'xSize':[120]*32,'ySize':[68,67]*8,
            'verticalLayout':'mirrored-half','sourceGridGeometry':'fixture-edge-nodes','engineSourceSha256':'e'*64,'inputBlackLevels':dict(R=50,Gr=50,Gb=50,B=50),'moduleControl':{'mask':240,'value':0}}
        sizes = [68,67]*8 + [67,68]*8
        binding['yPositionsNormalized'] = [sum(sizes[:i])/2160 for i in range(33)]
        original_read = Path.read_bytes
        def read(path):
            return native_bytes if str(path)==self.config['nativeLibrary'] else sdk_bytes if str(path)=='/usr/hobot/lib/libvpf.so.1' else original_read(path)
        return result, read

    def test_lsc_profile_resamples_actual_snapshot_segments_and_retains_unqualified_hardware_interpolation(self):
        result, read = self.profiled_lsc_geometry_fixture()
        with mock.patch.object(Path,'read_bytes',read):
            applied = self.camera.execute('calibration_apply',{'result':result,'options':{}})
        binding = self.config['calibrationBindings']['lsc']
        expected = [round((1+x+4*y)*1024) for y in binding['yPositionsNormalized'] for x in binding['xPositionsNormalized']]
        actual = applied['evidence']['config']['modules']['lsc']
        self.assertEqual(actual['manual_attr.matrix'],expected*4)
        self.assertEqual(actual['manual_attr.y_size'],[68,67]*8)
        self.assertEqual(applied['appliedHash'],applied['readbackHash'])
        self.assertEqual(applied['calibrationEvidence']['lscGeometryVerification'],'matched_declared_sdk_snapshot_geometry')
        self.assertEqual(applied['calibrationEvidence']['hardwareMeshInterpolation'],'unverified')

    def test_lsc_profile_rejects_wrong_geometry_extent_positions_source_and_missing_identity_before_writes(self):
        result, read = self.profiled_lsc_geometry_fixture()
        binding = self.config['calibrationBindings']['lsc']; original=copy.deepcopy(binding)
        cases = [
            ('lscGeometryProfile','verticalLayout','repeated-half','profile_invalid'),
            ('lscGeometryProfile','xSize',[120]*31+[True],'profile_invalid'),
            ('lscGeometryProfile','width',3841,'extent_mismatch'),
            ('lscGeometryProfile','xSize',[121,119]+[120]*30,'snapshot_mismatch'),
            ('lscGeometryProfile','engineSourceSha256','f'*64,'source_geometry_mismatch'),
            ('lscGeometryProfile','inputBlackLevels',dict(R=0,Gr=0,Gb=0,B=0),'input_offset_mismatch'),
            ('lscGeometryProfile','moduleControl',{'mask':240,'value':16},'pipeline_mismatch'),
            (None,'yPositionsNormalized',[i/32 for i in range(33)],'positions_mismatch'),
            (None,'channelOrder',['B','Gr','Gb','R'],'layout_mismatch'),
        ]
        with mock.patch.object(Path,'read_bytes',read):
            for category,key,value,error in cases:
                self.config['calibrationBindings']['lsc']=copy.deepcopy(original)
                target=self.config['calibrationBindings']['lsc']
                if category:target=target[category]
                target[key]=value
                with self.subTest(key=key,error=error),self.assertRaisesRegex(ValueError,'calibration_lsc_(geometry_'+error+'|'+error+')') as rejected:
                    self.camera.execute('calibration_apply',{'result':result,'options':{}})
                self.assertTrue(rejected.exception.calibration_mapping_prewrite)
            self.config['calibrationBindings']['lsc']=copy.deepcopy(original)
            self.config['calibrationBindings']['lsc'].pop('sdkProfile')
            with self.assertRaisesRegex(ValueError,'calibration_lsc_geometry_identity_required'):
                self.camera.execute('calibration_apply',{'result':result,'options':{}})
        self.assertEqual(self.backend.lib.writes,[]);self.assertEqual(self.backend.lib.loads,[])

    def test_invalid_calibration_output_hash_rejects_before_sdk_writes(self):
        for operation, values in (('ccm',[[1,0,0],[0,1,0],[0,0,1]]),('blc',dict(R=1,Gr=1,Gb=1,B=1))):
            for value in (None,'invalid','A'*64):
                result = self.result(operation,values)
                if value is None: result.pop('outputSha256')
                else: result['outputSha256'] = value
                with self.assertRaisesRegex(ValueError,'calibration_output_hash_required'):
                    self.camera.execute('calibration_apply',{'result':result,'options':{}})
        self.assertEqual(self.backend.lib.writes,[])
        self.assertEqual(self.backend.lib.loads,[])

    def test_awb_quantization_refuses_unqualified_sdk_or_invalid_profile_before_writes(self):
        binding=self.config['calibrationBindings']['awb']
        for policy in ([], {'kind':'unknown','sdkVersion':'wrong','libvpfSha256':'0'*64,'evidenceRef':'fixture'}):
            binding['gainQuantization']=policy
            with self.assertRaisesRegex(ValueError,'quantization_profile'):
                self.backend.isp.map_calibration(self.result('awb',[{'illuminantId':'day','redGain':1.5,'greenGain':1,'blueGain':2}]),{'illuminantId':'day'})
        self.assertEqual(self.backend.lib.writes,[])

    def test_awb_q10_encoder_keeps_codes_and_rejects_invalid_gains(self):
        policy={'kind':'x5-hbn-awb-q10-floor-v1','sdkVersion':'fixture-sdk','libvpfSha256':'0'*64,'evidenceRef':'fixture'}
        for value,expected in ((1.5,1.5),(1.500244140625,1.5),(1.5009765625,1.5009765625),(1.501708984375,1.5009765625),(2.004150390625,2.00390625)):
            self.assertEqual(isp_module.quantize_calibration_awb_gain(value,policy),expected)
        for value in (0,-1,True,float('inf'),float('nan'),1e100):
            with self.assertRaises(ValueError):isp_module.quantize_calibration_awb_gain(value,policy)
    def test_blc_uses_real_library_api_and_does_not_fabricate_blc_getter(self):
        result=self.camera.execute('calibration_apply',{'result':self.result('blc',dict(R=10,Gr=11,Gb=12,B=13)),'options':{}})
        self.assertEqual(json.loads(self.backend.lib.loads[-1])['blc'],[10,11,12,13]);self.assertFalse(result['calibrationEvidence']['fullFieldReadbackAvailable'])

    def profiled_blc(self):
        metadata = dict(width=2,height=2,bitDepth=12,bayer='RGGB',packing='unpacked16le',stride=4,blackLevel=0,whiteLevel=4095)
        capture = dict(target='lens_covered_dark',source='synthetic-fixture',preprocessing='sensor_raw_unprocessed',sensorMode='fixture-raw12',exposureUs=1000,analogGain=1)
        self.config['calibrationBindings']['blc']['inputProfile'] = {'kind':'raw-sample','metadata':metadata,'capture':capture}
        result = self.result('blc',dict(R=10,Gr=11,Gb=12,B=13))
        result['inputArtifacts'] = [{'artifactId':'frame-'+str(i),'sha256':str(i+1)*64,'bytes':8} for i in range(3)]
        result['inputProfile'] = {'schema':'rdk.calibration-input-profile.v1','inputs':[
            {**{key:row[key] for key in ('artifactId','sha256')},'kind':'raw-sample','metadata':copy.deepcopy(metadata),'capture':copy.deepcopy(capture)} for row in result['inputArtifacts']]}
        return result

    def test_profiled_blc_rejects_wrong_source_units_and_legacy_context_before_sdk_writes(self):
        original = self.profiled_blc()
        for category,key,value in [('metadata','bitDepth',10),('metadata','bayer','GBRG'),('capture','sensorMode','different-mode'),('capture','source','recorded-camera-artifact')]:
            result=copy.deepcopy(original);result['inputProfile']['inputs'][0][category][key]=value
            with self.assertRaisesRegex(ValueError,'calibration_input_profile_mismatch') as rejected:
                self.camera.execute('calibration_apply',{'result':result,'options':{}})
            self.assertTrue(rejected.exception.calibration_mapping_prewrite)
        legacy=copy.deepcopy(original);legacy.pop('inputProfile')
        with self.assertRaisesRegex(ValueError,'calibration_input_profile_required'):
            self.camera.execute('calibration_apply',{'result':legacy,'options':{}})
        self.assertEqual(self.backend.lib.loads,[]);self.assertEqual(self.backend.lib.writes,[])
        applied=self.camera.execute('calibration_apply',{'result':original,'options':{}})
        self.assertEqual(json.loads(self.backend.lib.loads[-1])['blc'],[10,11,12,13])
        self.assertEqual(applied['calibrationEvidence']['inputProfileVerification'],'matched_declared_input_profile')

    def test_profiled_blc_matches_actual_sdk_native_and_library_hashes(self):
        result=self.profiled_blc();binding=self.config['calibrationBindings']['blc']
        native_bytes=b'fixture-native-identity';sdk_bytes=b'fixture-sdk-identity'
        profile={'schema':'rdk.x5-calibration-sdk-profile.v1',**{key:self.config[key] for key in ('sdkVersion','sensorConfig','cameraMode','csiPort')},
                 'nativeSha256':hashlib.sha256(native_bytes).hexdigest(),'libvpfSha256':hashlib.sha256(sdk_bytes).hexdigest(),'librarySha256':hashlib.sha256(self.library.read_bytes()).hexdigest()}
        binding['sdkProfile']=profile
        original_read=Path.read_bytes
        def read(path):
            return native_bytes if str(path)==self.config['nativeLibrary'] else sdk_bytes if str(path)=='/usr/hobot/lib/libvpf.so.1' else original_read(path)
        with mock.patch.object(Path,'read_bytes',read):
            for key in ('sdkVersion','nativeSha256','librarySha256'):
                changed=copy.deepcopy(profile);changed[key]='wrong-sdk' if key=='sdkVersion' else '0'*64;binding['sdkProfile']=changed
                with self.assertRaisesRegex(ValueError,'calibration_sdk_(profile|library)_mismatch'):
                    self.camera.execute('calibration_apply',{'result':result,'options':{}})
            self.assertEqual(self.backend.lib.loads,[]);self.assertEqual(self.backend.lib.writes,[])
            binding['sdkProfile']=profile
            applied=self.camera.execute('calibration_apply',{'result':result,'options':{}})
        self.assertEqual(applied['calibrationEvidence']['sdkProfileVerification'],'matched_sdk_native_and_archived_library_identity')

    def test_raw_input_binding_checks_declared_light_illuminant_temperature_and_roi_types(self):
        original=self.profiled_blc();extra={'lightBlocked':True,'illuminantId':'fixture-D65','colorTemperatureK':6500,'roi':{'x':0,'y':0,'width':2,'height':2}}
        binding=self.config['calibrationBindings']['blc']['inputProfile'];binding['capture'].update(copy.deepcopy(extra))
        for row in original['inputProfile']['inputs']:row['capture'].update(copy.deepcopy(extra))
        for key,value in [('lightBlocked',1),('illuminantId','other-light'),('colorTemperatureK',True),('roi',{'x':False,'y':0,'width':2,'height':2})]:
            changed=copy.deepcopy(original);changed['inputProfile']['inputs'][0]['capture'][key]=value
            with self.subTest(key=key),self.assertRaisesRegex(ValueError,'calibration_input_profile_mismatch'):
                self.camera.execute('calibration_apply',{'result':changed,'options':{}})
        self.assertEqual(self.backend.lib.writes,[]);self.assertEqual(self.backend.lib.loads,[])
        for key,value in [('lightBlocked',1),('illuminantId','bad light'),('colorTemperatureK',500),('roi',{'x':0,'y':0,'width':4,'height':2})]:
            before=copy.deepcopy(binding['capture']);binding['capture'][key]=value
            with self.subTest(key=key),self.assertRaisesRegex(ValueError,'calibration_input_binding_invalid'):
                self.camera.execute('calibration_apply',{'result':original,'options':{}})
            binding['capture']=before
        applied=self.camera.execute('calibration_apply',{'result':original,'options':{}})
        self.assertEqual(applied['calibrationEvidence']['inputProfileVerification'],'matched_declared_input_profile')

    def test_ccm_input_profile_requires_declared_linear_rgb_preprocessing(self):
        result=self.result('ccm',[[1,0,0],[0,1,0],[0,0,1]])
        measurement=dict(measurementSpace='camera-linear-rgb',preprocessing='fixture-fixed-unity-wb',referenceEncoding='linear-srgb',referenceWhitePoint='D65',imageWidth=128,imageHeight=32)
        self.config['calibrationBindings']['ccm']['inputProfile']={'kind':'measurement','measurement':measurement}
        result['inputArtifacts']=[{'artifactId':'measurement','sha256':'1'*64,'bytes':500}]
        result['inputProfile']={'schema':'rdk.calibration-input-profile.v1','inputs':[{'artifactId':'measurement','sha256':'1'*64,'kind':'measurement','measurement':copy.deepcopy(measurement)}]}
        wrong=copy.deepcopy(result);wrong['inputProfile']['inputs'][0]['measurement']['preprocessing']='different-white-balance'
        with self.assertRaisesRegex(ValueError,'calibration_input_profile_mismatch'):
            self.camera.execute('calibration_apply',{'result':wrong,'options':{}})
        self.assertEqual(self.backend.lib.writes,[])
        applied=self.camera.execute('calibration_apply',{'result':result,'options':{}})
        self.assertEqual(applied['appliedHash'],applied['readbackHash'])

    def test_actual_calibration_write_failure_keeps_unconfirmed_state_without_mapping_rejection_marker(self):
        self.backend.lib.ignore=True
        with self.assertRaises(camera.NativeError) as failed:
            self.camera.execute('calibration_apply',{'result':self.result('ccm',[[1.2,0,0],[0,1,0],[0,0,1]]),'options':{}})
        self.assertFalse(getattr(failed.exception,'calibration_mapping_prewrite',False))
        self.assertTrue(self.camera.unconfirmed)
    def test_calibration_without_binding_or_wrong_illuminant_is_not_success_placeholder(self):
        del self.backend.isp.config['calibrationBindings']['ccm']
        with self.assertRaisesRegex(ValueError,'binding_required'):self.camera.execute('calibration_apply',{'result':self.result('ccm',[[1,0,0],[0,1,0],[0,0,1]])})
        with self.assertRaisesRegex(ValueError,'selection_required'):self.camera.execute('calibration_apply',{'result':self.result('awb',[])})
        self.assertEqual(self.backend.lib.writes,[])
    def raw_input(self):
        self.camera.config['rawReplayProfile']={'kind':'explicit-isolated-sdk-fixture-not-hardware-admission'}
        data=struct.pack('=4H',64,64,64,64);tuning=self.config_now()
        exposure=tuning['modules']['exposure']
        return {'tuning':tuning,'tuningHash':camera.digest(tuning),'raw':{'filename':'fixture.raw','contentBase64':base64.b64encode(data).decode(),'sha256':hashlib.sha256(data).hexdigest(),'metadata':{'width':2,'height':2,'bitDepth':10,'bayer':'RGGB','packing':'unpacked16le','stride':4,'exposureUs':exposure['manual_attr.exp_time']*1000000.0,'gain':exposure['manual_attr.again']}}}

    def test_replay_capture_metadata_mismatch_fails_before_applying_a_candidate(self):
        self.camera.config['modeReadbackEvidence']['exposure']='fixture/private-sdk-mode-roundtrip'
        task=self.raw_input();self.backend.lib.writes.clear()
        task['raw']['metadata']['gain']=99
        with self.assertRaisesRegex(ValueError,'capture_settings_mismatch'):self.camera.execute('process_raw',task)
        self.assertEqual(self.backend.lib.writes,[])
        self.assertEqual(getattr(self.backend,'replay_calls',0),0)
    def test_replay_materials_bind_complete_library_hash_and_actual_current_module_scope(self):
        isp=self.backend.isp; current=isp.read();saved=isp.load_snapshot(current['snapshotId'])
        material=isp.replay_materials()
        self.assertEqual(material['library'],self.library.read_bytes())
        self.assertEqual(material['librarySha256'],hashlib.sha256(material['library']).hexdigest())
        self.assertEqual(material['moduleMask'],sum(1<<isp.modules[name]['id'] for name in current['modules']))
        self.assertEqual(material['captureExposureUs'],current['modules']['exposure']['manual_attr.exp_time']*1000000.0)
        saved['librarySha256']='0'*64;isp_module.atomic_json(isp.dir/(current['snapshotId']+'.json'),saved)
        with self.assertRaisesRegex(ValueError,'library_hash_mismatch'):isp.replay_materials()
    def test_replay_requires_qualified_profile_even_when_mode_getters_are_qualified(self):
        self.camera.config['modeReadbackEvidence']['exposure']='fixture/private-sdk-mode-roundtrip'
        inputs=self.raw_input();del self.camera.config['rawReplayProfile'];calls=self.backend.lib.gets
        with self.assertRaisesRegex(ValueError,'profile_required'):self.camera.execute('process_raw',inputs)
        self.assertEqual(self.backend.lib.gets,calls)
    def test_raw_replay_receipt_binds_input_and_actual_tuning_and_outputs_png(self):
        self.camera.config['modeReadbackEvidence']['exposure']='fixture/private-sdk-mode-roundtrip'
        inputs=self.raw_input();result=self.camera.execute('process_raw',inputs)
        self.assertEqual(result['rawHash'],inputs['raw']['sha256']);self.assertEqual(result['readbackHash'],camera.digest(self.backend.isp.read()));self.assertEqual(result['evidence']['timestampSource'],'submitted_host_time_echoed_by_sdk');self.assertTrue(base64.b64decode(result['contentBase64']).startswith(b'\x89PNG'))
    def test_raw_hash_bad_layout_and_failed_cleanup_never_admit_new_write(self):
        self.camera.config['modeReadbackEvidence']['exposure']='fixture/private-sdk-mode-roundtrip'
        inputs=self.raw_input();inputs['raw']['sha256']='0'*64
        with self.assertRaisesRegex(ValueError,'hash_mismatch'):self.camera.execute('process_raw',inputs)
        self.backend.replay_fails=True;self.backend.cleanup_fails=True
        with self.assertRaises(camera.NativeError):self.camera.execute('process_raw',self.raw_input())
        self.assertTrue(self.camera.cleanup_required)
        with self.assertRaisesRegex(camera.NativeError,'cleanup_required'):self.camera.execute('controls_set',{'values':{'brightness':1}})

    def test_failed_replay_cleanup_remains_fenced_after_daemon_restart(self):
        self.camera.config['modeReadbackEvidence']['exposure'] = 'fixture/private-sdk-mode-roundtrip'
        self.backend.replay_fails = True
        self.backend.cleanup_fails = True
        with self.assertRaises(camera.NativeError):
            self.camera.execute('process_raw', self.raw_input())
        restarted = camera.Camera(self.config, backend=self.backend, preflight=lambda:{})
        self.assertTrue(restarted.cleanup_required)
        self.assertIsNone(restarted.original)
        with self.assertRaisesRegex(camera.NativeError, 'camera_stream_cleanup_required'):
            restarted.execute('controls_set', {'values':{'brightness':1}})
        # Stop must use the native stop's non-restarting cleanup, even while
        # the separate replay_cleanup (which restarts live flow) still fails.
        self.backend.stop = mock.Mock()
        restarted.execute('preview_stop', {})
        self.backend.stop.assert_called_once()
        self.assertFalse(restarted.cleanup_required)
        again = camera.Camera(self.config, backend=self.backend, preflight=lambda:{})
        self.assertFalse(again.cleanup_required)
        self.assertFalse(again.unconfirmed)
        again.execute('controls_set', {'values':{'brightness':1}})
    def test_raw_replay_requires_both_private_mode_qualifications_before_sdk(self):
        inputs=self.raw_input();before=(self.backend.lib.gets,len(self.backend.lib.writes),self.backend.id)
        with self.assertRaisesRegex(ValueError,'mode_qualification_required'):self.camera.execute('process_raw',inputs)
        self.assertEqual((self.backend.lib.gets,len(self.backend.lib.writes),self.backend.id),before);self.assertEqual(getattr(self.backend,'replay_calls',0),0)
        self.camera.config['modeReadbackEvidence']['exposure']='fixture/private-sdk-mode-roundtrip';del self.camera.config['modeReadbackEvidence']['awb']
        with self.assertRaisesRegex(ValueError,'mode_qualification_required'):self.camera.execute('process_raw',inputs)
        self.assertEqual(getattr(self.backend,'replay_calls',0),0)
    def test_raw_replay_equal_current_tuning_does_not_bypass_unknown_write_or_cleanup(self):
        self.camera.config['modeReadbackEvidence']['exposure']='fixture/private-sdk-mode-roundtrip';inputs=self.raw_input()
        self.camera.unconfirmed=True
        with self.assertRaisesRegex(ValueError,'restore_required'):self.camera.execute('process_raw',inputs)
        self.camera.unconfirmed=False;self.camera.cleanup_required=True
        with self.assertRaisesRegex(camera.NativeError,'cleanup_required'):self.camera.execute('process_raw',inputs)
        self.assertEqual(getattr(self.backend,'replay_calls',0),0);self.assertEqual(self.backend.lib.writes,[])
    def test_raw_invalid_container_pixels_reject_before_applying_requested_tuning(self):
        self.camera.config['modeReadbackEvidence']['exposure']='fixture/private-sdk-mode-roundtrip';inputs=self.raw_input()
        inputs['tuning']['modules']['cproc']['manual_attr.bright']=20;inputs['tuningHash']=camera.digest(inputs['tuning'])
        data=struct.pack('=4H',1024,64,64,64);inputs['raw'].update(contentBase64=base64.b64encode(data).decode(),sha256=hashlib.sha256(data).hexdigest())
        with self.assertRaisesRegex(ValueError,'pixel_out_of_range'):self.camera.execute('process_raw',inputs)
        self.assertEqual(self.backend.lib.writes,[]);self.assertEqual(getattr(self.backend,'replay_calls',0),0);self.assertFalse(self.camera.changed);self.assertFalse(self.camera.unconfirmed)
    def test_private_config_rejects_invented_policies_nonfinite_bounds_and_request_schema(self):
        invalid=dict(self.config,awbGainLimits={'min':.5,'max':float('inf'),'evidenceRef':'fiction'})
        with self.assertRaises(ValueError):camera.validate_config(invalid)
        with self.assertRaisesRegex(ValueError,'invalid_inputs'):self.camera.execute('calibration_apply',{'result':{},'nativeStruct':'AAAA'})

if __name__=='__main__':unittest.main(verbosity=2)
