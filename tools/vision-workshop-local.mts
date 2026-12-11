/** Local operator workbench. Private config and state stay outside the checkout. */
import { visionWorkshopJsonIngress } from '../server/vision-workshop/vision-workshop-json-ingress.js';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { configureObservabilityAccess } from '../server/monitoring/observability-access-adapter.js';
import { registerVisionWorkshopRoutes } from '../server/vision-workshop/vision-workshop-routes.js';

const configFile = process.argv[2];
if (!configFile) throw new Error('Usage: node --import tsx tools/vision-workshop-local.mts /private/workbench.json');
const configInfo = fs.lstatSync(configFile);
if (!configInfo.isFile() || configInfo.isSymbolicLink() || (configInfo.mode & 0o777) !== 0o600 || configInfo.uid !== process.getuid?.()) throw new Error('Private workbench configuration required');
const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
if (!Number.isSafeInteger(config.port) || config.port < 1024 || config.port > 65535 || !path.isAbsolute(config.stateDir)) throw new Error('Invalid local workbench configuration');
// The standalone MCP connector always authenticates. Give it a real local
// administrator credential instead of relying on the browser's anonymous mode.
if (config.adminCredentialFile !== undefined) {
  if (typeof config.adminCredentialFile !== 'string' || !path.isAbsolute(config.adminCredentialFile)) throw new Error('Invalid administrator credential file');
  const info = fs.lstatSync(config.adminCredentialFile);
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o777) !== 0o600 || info.uid !== process.getuid?.()) throw new Error('Private administrator credential file required');
  const credential = fs.readFileSync(config.adminCredentialFile, 'utf8').trim();
  if (credential.length < 24 || credential.length > 4096 || /[\x00-\x20\x7f]/.test(credential)) throw new Error('Invalid administrator credential');
  process.env.RDK_CREDITS_ADMIN_TOKEN = credential;
}
// Trusted optional dependency paths, never accepted from a task/tool argument.
if (config.calibration) {
  for (const [key, env] of Object.entries({ ispstudioRoot: 'RDK_VISION_ISPSTUDIO_ROOT', ispcalRepository: 'RDK_VISION_ISPCAL_REPOSITORY', pythonExecutable: 'RDK_VISION_CALIBRATION_PYTHON', scriptPath: 'RDK_VISION_CALIBRATION_SCRIPT_PATH' })) {
    if (config.calibration[key] !== undefined) {
      if (typeof config.calibration[key] !== 'string' || !path.isAbsolute(config.calibration[key]) || /[\x00-\x1f\x7f]/.test(config.calibration[key])) throw new Error('Invalid calibration dependency path');
      process.env[env] = config.calibration[key];
    }
  }
}
process.env.RDK_VISION_DEVICE_ADAPTERS = JSON.stringify(config.adapters);
process.env.RDK_VISION_STATE_DIR = config.stateDir;
if (config.model) {
  process.env.RDK_VISION_AI_ENABLED = '1';
  process.env.RDK_VISION_AI_URL = config.model.baseUrl;
  process.env.RDK_VISION_AI_KEY = config.model.apiKey;
  process.env.RDK_VISION_AI_MODEL = config.model.model;
}
// This listener is deliberately loopback-only: its administrator is the local
// operator. Production deployment continues to use the existing SSO/admin gate.
configureObservabilityAccess({ getSessionSsoUser: () => null, isMultiUserWebDeployment: () => false,
  allowsAnonymousLocalOperator: () => config.adminCredentialFile === undefined, resolveChatPrincipalAccountId: () => '' });
const app = express();
app.use(visionWorkshopJsonIngress());
app.use(express.json({ limit: '2mb' }));
const router = express.Router();
registerVisionWorkshopRoutes(router, { localOperatorLogin: config.adminCredentialFile !== undefined });
app.use(router);
const server = app.listen(config.port, '127.0.0.1', () => {
  console.log(`Camera workbench: http://127.0.0.1:${config.port}/ops-observability/vision-workshop`);
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => server.close(() => process.exit(0)));
