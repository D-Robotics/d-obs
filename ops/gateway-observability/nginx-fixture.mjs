// Use the same checks for direct CLI runs, syntax tests and server startup.
import {execFileSync, spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const guard = fileURLToPath(new URL('./nginx-fixture.py', import.meta.url));
export function prepareNginx(binary) {
  const python = execFileSync('python3', ['-IB', guard, 'preflight', binary],
    {encoding:'utf8', stdio:['ignore','pipe','inherit']}).trim();
  process.umask(0o077);
  return (dir, filename) => {
    const args = action => ['-IB', guard, action, binary, dir, filename];
    execFileSync(python, args('check'), {timeout:10000, stdio:'inherit'});
    return spawn(python, args('run'), {stdio:'inherit'});
  };
}
