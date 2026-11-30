import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

const run=promisify(execFile);
const commit='889d1a02e8a4eaca16b4df44cc54b24ab7a100f0';
const runOptions={timeout:30000,maxBuffer:4*1024*1024};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

export async function recomputeCalibrationDemo() {
  const source=process.env.RDK_VISION_COURSE_ISPCAL_REPOSITORY;
  if(!source||!isAbsolute(source)) throw new Error('camera_calibration_source_unconfigured');
  const staging=await mkdtemp(join(tmpdir(),'rdk-course-calibration-'));
  try {
    // Only the pinned algorithm source and fixed upstream demo are executable here.
    const archive=join(staging,'ispcal.tar');
    let snapshot;
    try {
      snapshot=await run('git',['-C',source,'archive','--format=tar',commit,'ispcal'],{...runOptions,encoding:'buffer'});
    } catch {throw new Error('camera_calibration_source_unavailable');}
    await writeFile(archive,snapshot.stdout);
    await run('tar',['-xf',archive,'-C',staging],runOptions);
    const output=join(staging,'result');
    let receipt;
    try {
      receipt=await run('python3',['-EB','-m','ispcal','demo','--output',output],{...runOptions,cwd:staging});
    } catch {throw new Error('camera_calibration_upstream_execution_failed');}
    const lines=receipt.stdout.trim().split('\n');
    const metrics=Object.fromEntries(lines.map(line=>{
      const [key,value]=line.split(': ');
      return [key,Number(value)];
    }));
    if(Object.keys(metrics).length!==9||Object.values(metrics).some(value=>!Number.isFinite(value))) {
      throw new Error('camera_calibration_upstream_receipt_invalid');
    }
    const result=await readFile(join(output,'static_calibrations.json'));
    return {status:'computed',commit,input:'upstream_synthetic_raw_demo',deviceUsed:false,metrics,
      parameterTableSha256:hash(result)};
  } finally {
    await rm(staging,{recursive:true,force:true});
  }
}
