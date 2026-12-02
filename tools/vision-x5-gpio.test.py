#!/usr/bin/env python3
"""Private startup binding tests; no GPIO or hardware is accessed."""
import hashlib
import importlib.util
from pathlib import Path
import unittest
from unittest import mock

spec=importlib.util.spec_from_file_location('camera_gpio_tests',Path(__file__).with_name('vision-x5-camera.py'))
camera=importlib.util.module_from_spec(spec);spec.loader.exec_module(camera)
class Tests(unittest.TestCase):
    def config(self):
        policy={'kind':'imx415-host2-gpio351-3000ms-v1','shimSha256':hashlib.sha256(b'shim').hexdigest(),'libcamSha256':hashlib.sha256(b'cam').hexdigest()}
        return {'nativeLibrary':'/fixture/libvision_x5_native.so','gpioPermissionWait':policy}
    def bindings(self):
        return (mock.patch.object(camera.Path,'is_file',return_value=True),
                mock.patch.object(camera.Path,'stat',return_value=mock.Mock(st_size=4)),
                mock.patch.object(camera.Path,'read_bytes',new=lambda file:b'shim' if file.name=='libvision_x5_gpio_permission_wait.so' else b'cam'))
    def test_no_policy_has_no_reexec_and_unconfigured_activation_is_rejected(self):
        self.assertIsNone(camera.gpio_permission_environment({},{}))
        with self.assertRaisesRegex(camera.NativeError,'policy_required'):
            camera.gpio_permission_environment({}, {'RDK_X5_GPIO_PERMISSION_WAIT':'anything'})
    def test_verified_private_policy_prepares_an_exact_preload_without_replacing_other_environment(self):
        a,b,c=self.bindings()
        with a,b,c:
            env=camera.gpio_permission_environment(self.config(),{'SAFE_SETTING':'retained'})
        self.assertEqual(env,{'SAFE_SETTING':'retained','LD_PRELOAD':'/fixture/libvision_x5_gpio_permission_wait.so','RDK_X5_GPIO_PERMISSION_WAIT':'imx415-host2-gpio351-3000ms-v1'})
    def test_active_preload_requires_actual_mapping_and_does_not_reexec_forever(self):
        a,b,c=self.bindings()
        with a,b,c:
            env=camera.gpio_permission_environment(self.config(),{})
            with self.assertRaisesRegex(camera.NativeError,'not_active'):camera.gpio_permission_environment(self.config(),env,maps_text='')
            self.assertIsNone(camera.gpio_permission_environment(self.config(),env,maps_text='1234-5678 r-xp 0000 01:02 33 /fixture/libvision_x5_gpio_permission_wait.so'))
    def test_arbitrary_existing_preload_cannot_be_silently_combined(self):
        a,b,c=self.bindings()
        with a,b,c,self.assertRaisesRegex(camera.NativeError,'preload_conflict'):
            camera.gpio_permission_environment(self.config(),{'LD_PRELOAD':'/unrelated.so'})
    def test_changed_shim_or_sdk_binary_fails_before_sdk_loading(self):
        for key in ('shimSha256','libcamSha256'):
            cfg=self.config();cfg['gpioPermissionWait'][key]='0'*64
            a,b,c=self.bindings()
            with self.subTest(key=key),a,b,c,self.assertRaisesRegex(camera.NativeError,'binary_binding_mismatch'):
                camera.gpio_permission_environment(cfg,{})
    def test_embedding_never_claims_a_prepared_but_unloaded_preload_is_active(self):
        a,b,c=self.bindings()
        with a,b,c,mock.patch.dict(camera.os.environ,{},clear=True),mock.patch.object(camera.ctypes,'CDLL') as sdk:
            with self.assertRaisesRegex(camera.NativeError,'preload_required'):camera.NativeBackend(self.config())
            sdk.assert_not_called()
    def test_explicit_start_resets_shared_permission_budget_before_sdk_attach(self):
        backend=camera.NativeBackend.__new__(camera.NativeBackend);backend.config=self.config();backend.ctx=camera.ctypes.c_void_p(1)
        order=[];backend.open=mock.Mock(side_effect=lambda:order.append('open'))
        backend.gpio_wait_begin=mock.Mock(side_effect=lambda:order.append('budget'))
        backend.lib=mock.Mock();backend.lib.x5w_start.side_effect=lambda _ctx:(order.append('sdk_start') or 0)
        backend.start()
        self.assertEqual(order,['open','budget','sdk_start'])
    def test_loaded_compatibility_library_must_export_the_start_budget_boundary(self):
        with mock.patch.object(camera,'gpio_permission_environment',return_value=None),mock.patch.object(camera.ctypes,'CDLL',return_value=object()) as load:
            with self.assertRaisesRegex(camera.NativeError,'extension_required'):camera.NativeBackend(self.config())
            load.assert_called_once_with(None)
if __name__=='__main__':unittest.main(verbosity=2)
