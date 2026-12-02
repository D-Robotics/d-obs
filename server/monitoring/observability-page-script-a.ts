import { OPS_OBSERVABILITY_ROUTING_SCRIPT } from './observability-page-script-routing.js';
import { OPS_OBSERVABILITY_AUTH_SCRIPT } from './observability-page-script-auth.js';
import { OPS_OBSERVABILITY_NAVIGATION_SCRIPT } from './observability-page-script-navigation.js';
import { OPS_OBSERVABILITY_UI_HELPERS_SCRIPT } from './observability-page-script-ui-helpers.js';
import { OPS_OBSERVABILITY_METRICS_WORKSPACE_SCRIPT } from './observability-page-metrics-workspace.js';
import { OPS_OBSERVABILITY_ALERT_DETAIL_SCRIPT } from './observability-page-script-alert-detail.js';
import { OPS_OBSERVABILITY_INCIDENT_CENTER_SCRIPT } from './observability-page-script-incident-center.js';
import { OPS_OBSERVABILITY_RULES_WORKSPACE_SCRIPT } from './observability-page-rules-workspace.js';

export const OPS_OBSERVABILITY_SCRIPT_A = `    (() => {
      const $ = id => document.getElementById(id);
      const base = location.pathname.replace(/\\/ops-observability\\/?$/, '');
${OPS_OBSERVABILITY_ROUTING_SCRIPT}
${OPS_OBSERVABILITY_AUTH_SCRIPT}
${OPS_OBSERVABILITY_NAVIGATION_SCRIPT}
${OPS_OBSERVABILITY_UI_HELPERS_SCRIPT}
${OPS_OBSERVABILITY_METRICS_WORKSPACE_SCRIPT}
${OPS_OBSERVABILITY_ALERT_DETAIL_SCRIPT}
${OPS_OBSERVABILITY_INCIDENT_CENTER_SCRIPT}
${OPS_OBSERVABILITY_RULES_WORKSPACE_SCRIPT}
`;
