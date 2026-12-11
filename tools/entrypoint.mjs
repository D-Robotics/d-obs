/**
 * 入口判断：当前模块是否就是 `node <path>` 启动的那个脚本。
 *
 * 经软链启动时（生产定时任务统一用 `/opt/d-obs/current/...`），`process.argv[1]` 是软链路径，
 * 而 `import.meta.url` 是 Node 解析软链后的真实路径。二者直接做字符串比较恒为 false，
 * 脚本会在 60 毫秒内「成功退出」而什么都没做——数据中心备份单元曾因此长期空转。
 * 这里统一按真实路径比较。调用方必须显式传入自己的 `import.meta.url`：若设默认值，
 * 取到的是本文件的地址，任何调用方都会被判为非入口。
 */
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function isMainImport(moduleUrl) {
  const entry = process.argv[1];
  if (!entry || !moduleUrl) return false;
  try {
    return pathToFileURL(realpathSync(resolve(entry))).href === moduleUrl;
  } catch {
    return false;
  }
}
