#!/usr/bin/env node
// Emit (do not save) an explicit native-Moss MCP configuration for this installed copy.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const serverName = 'rdk-vision-workshop';
const configKeys = [
  'RDK_CAMERA_WORKSHOP_CONFIG',
  'RDK_VISION_COURSE_TRAINING_RECEIPT',
  'RDK_VISION_COURSE_BOARD_ARCHIVE',
  'RDK_VISION_COURSE_PRESET_BOARD_ARCHIVE',
  'RDK_VISION_ROBOGO_TRAINING_PROFILE',
  'RDK_VISION_COURSE_DEVMACHINE_PROFILE',
  'RDK_VISION_COURSE_ISPCAL_REPOSITORY',
  'RDK_VISION_COURSE_SESSION_DIR',
  'RDK_VISION_COURSE_PREVIOUS_SESSION',
  'RDK_VISION_COURSE_STUDIO_MEDIA_DIR',
  'RDK_VISION_COURSE_BOARD_LAUNCHER',
];

export function studioConfig(node = process.execPath) {
  const { mcpServers } = JSON.parse(readFileSync(new URL('../.mcp.json', import.meta.url), 'utf8'));
  const { env: declaredEnv, ...declaration } = mcpServers[serverName];
  const env = {
    ...declaredEnv,
    ...Object.fromEntries(configKeys.filter(key => process.env[key]).map(key => [key, process.env[key]])),
  };
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  const config = {
    ...declaration,
    command: node,
    args: [fileURLToPath(new URL('./server.mjs', import.meta.url))],
    ...(Object.keys(env).length ? { env } : {}),
  };
  return { mcpServers: { [serverName]: config } };
}

const entry = process.argv[1];
if (entry && existsSync(entry) && import.meta.url === pathToFileURL(realpathSync(entry)).href) {
  console.log(JSON.stringify(studioConfig(), null, 2));
}
