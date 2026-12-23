/**
 * Product, UI/UX, and feature consolidation layer for the d-obs observability workbench.
 *
 * Responsibilities:
 *  - Eliminate pre-auth shell flash via a synchronous boot curtain released on auth resolution.
 *  - Streamline login gate: single primary account CTA, password visibility toggle, collapsible admin token form.
 *  - Introduce a 3-space Workspace Switcher (监控值班 / 数据与飞轮 / 设备与实验) without breaking deep-links or role guards.
 *  - Embed Gateway Semantic Investigation directly inside `#view-gateway` as a native tab (`gateway/semantic`) with live theme sync.
 *  - Unify fragmented experiences: Alert Rules ↔ Custom Strategies, Metric Sources ↔ Catalog, Skill Loop ↔ Evolution,
 *    Unified Onboarding & Tokens Hub (`#onboarding`), Overview legacy-form deduplication, and Unified AI Assistant quick chips.
 *  - Expose a declarative `ObsShell` lifecycle registry (`onView`, `onAuth`, `setSpace`, `openAssistantWithPrompt`, `openOnboarding`)
 *    so future extensions register cleanly instead of stacking monkey-patches.
 *
 * All DOM updates strictly use safe DOM APIs (createElement/textContent) with zero innerHTML writes.
 */

export const OPS_OBSERVABILITY_CONSOLIDATION_BOOT_SCRIPT = String.raw`
    try {
      if (document.documentElement && document.documentElement.classList) {
        document.documentElement.classList.add('obs-auth-pending');
        setTimeout(function () {
          try { document.documentElement.classList.remove('obs-auth-pending'); } catch (_) {}
        }, 4000);
      }
    } catch (_) {}
`;

export const OPS_OBSERVABILITY_CONSOLIDATION_STYLE = String.raw`
  /* ---- Pre-auth curtain: eliminate authenticated shell flash before /auth/me resolves ---- */
  html.obs-auth-pending body.ops-observability > header,
  html.obs-auth-pending body.ops-observability > .app-shell,
  html.obs-auth-pending body.ops-observability .platform-assistant-trigger,
  html.obs-auth-pending body.ops-observability .platform-assistant-backdrop {
    visibility: hidden !important;
    opacity: 0 !important;
    pointer-events: none !important;
  }
  html.obs-auth-pending body.ops-observability::after {
    content: "正在验证身份并加载地听工作台…";
    position: fixed;
    inset: 0;
    z-index: 90;
    display: grid;
    place-items: center;
    background: var(--focus-canvas, var(--bg, #faf9f6));
    color: var(--focus-muted, var(--muted, #666861));
    font-size: 13px;
    font-weight: 500;
    letter-spacing: 0.01em;
  }

  /* ---- Refined Login Gate: single primary CTA + password visibility + collapsible token ---- */
  body.ops-observability #authGate .obs-password-wrap {
    position: relative;
    display: flex;
    align-items: center;
  }
  body.ops-observability #authGate .obs-password-wrap > input {
    width: 100%;
    padding-right: 54px;
  }
  body.ops-observability #authGate .obs-password-toggle {
    position: absolute;
    right: 6px;
    min-height: 28px;
    padding: 3px 8px;
    border: 1px solid var(--focus-line, var(--line));
    border-radius: 6px;
    background: var(--focus-subtle, var(--panel2));
    color: var(--focus-muted, var(--muted));
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
  }
  body.ops-observability #authGate .obs-password-toggle:hover {
    color: var(--focus-text, var(--text));
    border-color: var(--focus-line-strong, var(--line2));
  }
  body.ops-observability #authGate .obs-token-disclosure {
    margin-top: 16px;
    padding-top: 14px;
    border-top: 1px solid var(--focus-line, var(--line));
  }
  body.ops-observability #authGate .obs-token-disclosure > summary {
    cursor: pointer;
    list-style: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
    font-weight: 550;
    color: var(--focus-muted, var(--muted));
    padding: 4px 2px;
    border-radius: 6px;
  }
  body.ops-observability #authGate .obs-token-disclosure > summary::-webkit-details-marker {
    display: none;
  }
  body.ops-observability #authGate .obs-token-disclosure > summary::after {
    content: "展开 ▾";
    font-size: 11px;
    font-weight: 400;
    color: var(--focus-muted, var(--muted));
  }
  body.ops-observability #authGate .obs-token-disclosure[open] > summary::after {
    content: "收起 ▴";
  }
  body.ops-observability #authGate .obs-token-disclosure > summary:hover {
    color: var(--focus-text, var(--text));
  }
  body.ops-observability #authGate .obs-token-disclosure[open] > form {
    margin-top: 10px;
  }

  /* ---- 3-Space Workspace Switcher (Desktop Header + Mobile Drawer) ---- */
  body.ops-observability header .obs-space-switcher {
    display: inline-flex;
    align-items: center;
    flex: 0 0 auto;
    gap: 2px;
    margin: 0 0 0 8px;
    padding: 3px;
    border: 1px solid var(--focus-line, var(--line));
    border-radius: 9px;
    background: var(--focus-subtle, var(--panel2));
  }
  body.ops-observability .obs-space-switcher-mobile {
    display: none !important;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 3px;
    margin: 0 0 12px;
    padding: 3px;
    border: 1px solid var(--focus-line, var(--line));
    border-radius: 9px;
    background: var(--focus-subtle, var(--panel2));
  }
  body.ops-observability .obs-space-switcher[hidden],
  body.ops-observability .obs-space-switcher-mobile[hidden] {
    display: none !important;
  }
  body.ops-observability .obs-space-btn {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    border: 1px solid transparent;
    border-radius: 6px;
    padding: 5px 13px;
    min-height: 30px;
    background: transparent;
    color: var(--focus-muted, var(--muted));
    font: inherit;
    font-size: 12.5px;
    font-weight: 550;
    line-height: 1.2;
    text-align: center;
    cursor: pointer;
    white-space: nowrap;
    transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease;
  }
  body.ops-observability .obs-space-btn:hover {
    color: var(--focus-text, var(--text));
  }
  body.ops-observability .obs-space-btn[aria-pressed="true"] {
    background: var(--focus-surface, var(--panel));
    color: var(--green-strong, var(--focus-text, var(--text)));
    border-color: var(--focus-line, var(--line));
    font-weight: 660;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
  }
  body.ops-observability .obs-space-btn:focus:not(:focus-visible),
  body.ops-observability .module-tab:focus:not(:focus-visible) {
    outline: none;
    box-shadow: none;
  }
  body.ops-observability .obs-space-btn[aria-pressed="true"]:focus:not(:focus-visible) {
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
  }
  body.ops-observability .obs-space-dot {
    display: inline-block;
    flex: 0 0 auto;
    width: 6px;
    height: 6px;
    border-radius: 999px;
    background: var(--orange, #d97706);
  }
  body.ops-observability .obs-space-dot.critical {
    background: var(--red, #b42318);
  }
  body.ops-observability .obs-space-dot[hidden] {
    display: none !important;
  }
  /* Sleek unobtrusive sidebar scrollbar + bottom clearance above floating AI FAB */
  body.ops-observability .side-nav {
    scrollbar-width: thin;
    scrollbar-color: transparent transparent;
  }
  body.ops-observability .side-nav:hover {
    scrollbar-color: var(--focus-line-strong, var(--line2)) transparent;
  }
  body.ops-observability .side-nav::-webkit-scrollbar {
    width: 5px;
  }
  body.ops-observability .side-nav::-webkit-scrollbar-track {
    background: transparent;
  }
  body.ops-observability .side-nav::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 999px;
  }
  body.ops-observability .side-nav:hover::-webkit-scrollbar-thumb {
    background: var(--focus-line-strong, var(--line2));
  }
  body.ops-observability main {
    padding-bottom: 92px;
  }
  body.ops-observability .obs-space-hidden {
    display: none !important;
  }
  body.ops-observability .obs-space-shortcut {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  body.ops-observability .obs-space-shortcut-badge {
    margin-left: auto;
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--focus-subtle, var(--panel2));
    color: var(--focus-muted, var(--muted));
    border: 1px solid var(--focus-line, var(--line));
  }
  body.ops-observability .obs-ext-hint {
    margin-left: auto;
    font-size: 10px;
    color: var(--focus-muted, var(--muted));
  }

  /* ---- Unified Cross-Module Segmented Switchers & Bridges ---- */
  body.ops-observability .obs-unified-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    margin: 0 0 16px;
    padding: 8px 12px;
    border: 1px solid var(--focus-line, var(--line));
    border-radius: 10px;
    background: var(--focus-surface, var(--panel));
  }
  body.ops-observability .obs-unified-bar[hidden] {
    display: none !important;
  }
  body.ops-observability .obs-unified-pills {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    padding: 3px;
    border-radius: 8px;
    background: var(--focus-subtle, var(--panel2));
  }
  body.ops-observability .obs-unified-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    padding: 5px 12px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: var(--focus-muted, var(--muted));
    font: inherit;
    font-size: 12px;
    font-weight: 550;
    cursor: pointer;
    white-space: nowrap;
  }
  body.ops-observability .obs-unified-pill:hover {
    color: var(--focus-text, var(--text));
  }
  body.ops-observability .obs-unified-pill[aria-current="page"],
  body.ops-observability .obs-unified-pill[aria-pressed="true"] {
    background: var(--focus-surface, var(--panel));
    color: var(--focus-text, var(--text));
    border-color: var(--focus-line, var(--line));
    font-weight: 660;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05);
  }
  body.ops-observability .obs-unified-meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    font-size: 12px;
    color: var(--focus-muted, var(--muted));
  }
  body.ops-observability .obs-pill-count {
    font-size: 10.5px;
    padding: 1px 6px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--orange, #d97706) 14%, transparent);
    color: var(--orange, #b45309);
    font-variant-numeric: tabular-nums;
  }
  body.ops-observability .obs-pill-count[hidden] {
    display: none !important;
  }

  /* ---- Embedded Gateway Semantic Investigation Panel ---- */
  body.ops-observability .obs-semantic-embed-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    margin-bottom: 12px;
    padding: 10px 14px;
    border: 1px solid var(--focus-line, var(--line));
    border-radius: 10px;
    background: var(--focus-surface, var(--panel));
  }
  body.ops-observability .obs-semantic-embed-copy {
    min-width: 0;
  }
  body.ops-observability .obs-semantic-embed-copy strong {
    display: block;
    font-size: 13px;
    color: var(--focus-text, var(--text));
  }
  body.ops-observability .obs-semantic-embed-copy span {
    display: block;
    font-size: 12px;
    color: var(--focus-muted, var(--muted));
    margin-top: 2px;
  }
  body.ops-observability .obs-semantic-embed-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  body.ops-observability .obs-semantic-frame {
    display: block;
    width: 100%;
    min-height: 760px;
    height: min(82vh, 980px);
    border: 1px solid var(--focus-line, var(--line));
    border-radius: 12px;
    background: var(--focus-surface, var(--panel));
  }

  /* ---- Unified Onboarding & Credentials Hub Dialog ---- */
  body.ops-observability .obs-onboarding-backdrop {
    position: fixed;
    inset: 0;
    z-index: 75;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    background: rgba(15, 18, 22, 0.45);
    backdrop-filter: blur(2px);
  }
  body.ops-observability .obs-onboarding-backdrop[hidden] {
    display: none !important;
  }
  body.ops-observability .obs-onboarding-dialog {
    width: min(760px, 100%);
    max-height: calc(100dvh - 40px);
    overflow: auto;
    border: 1px solid var(--focus-line, var(--line));
    border-radius: 14px;
    background: var(--focus-surface, var(--panel));
    color: var(--focus-text, var(--text));
    padding: 22px 24px;
    box-shadow: 0 20px 56px rgba(0, 0, 0, 0.22);
  }
  body.ops-observability .obs-onboarding-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    margin-bottom: 16px;
  }
  body.ops-observability .obs-onboarding-head h2 {
    margin: 0 0 4px;
    font-size: 18px;
  }
  body.ops-observability .obs-onboarding-head p {
    margin: 0;
    font-size: 12.5px;
    color: var(--focus-muted, var(--muted));
  }
  body.ops-observability .obs-onboarding-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }
  body.ops-observability .obs-onboarding-card {
    display: grid;
    gap: 8px;
    align-content: start;
    padding: 16px;
    border: 1px solid var(--focus-line, var(--line));
    border-radius: 10px;
    background: var(--focus-canvas, var(--bg));
    text-align: left;
  }
  body.ops-observability .obs-onboarding-card-tag {
    display: inline-flex;
    justify-self: start;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 10.5px;
    font-weight: 600;
    background: var(--focus-subtle, var(--panel2));
    color: var(--green-strong, var(--green));
    border: 1px solid var(--focus-line, var(--line));
  }
  body.ops-observability .obs-onboarding-card h3 {
    margin: 0;
    font-size: 14px;
    color: var(--focus-text, var(--text));
  }
  body.ops-observability .obs-onboarding-card p {
    margin: 0;
    font-size: 12px;
    line-height: 1.55;
    color: var(--focus-muted, var(--muted));
  }
  body.ops-observability .obs-onboarding-card .btn {
    justify-self: start;
    margin-top: 4px;
  }

  /* ---- Overview Legacy Form Deduplication Strip ---- */
  body.ops-observability .obs-legacy-redirect {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
    padding: 14px 16px;
    border: 1px solid var(--focus-line, var(--line));
    border-radius: 10px;
    background: var(--focus-subtle, var(--panel2));
  }
  body.ops-observability .obs-legacy-redirect-copy strong {
    display: block;
    font-size: 13px;
    color: var(--focus-text, var(--text));
  }
  body.ops-observability .obs-legacy-redirect-copy span {
    display: block;
    font-size: 12px;
    color: var(--focus-muted, var(--muted));
    margin-top: 2px;
  }
  body.ops-observability .obs-legacy-redirect-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  body.ops-observability .obs-legacy-fallback {
    margin-top: 8px;
    border: 1px dashed var(--focus-line, var(--line));
    border-radius: 8px;
    padding: 6px 12px;
  }
  body.ops-observability .obs-legacy-fallback > summary {
    cursor: pointer;
    font-size: 11.5px;
    color: var(--focus-muted, var(--muted));
    padding: 4px 0;
  }

  /* ---- Unified AI Assistant Context Chips & Cross-View Bridges ---- */
  body.ops-observability .obs-ai-quick-bar {
    padding: 8px 20px 10px;
    border-bottom: 1px solid var(--focus-line, var(--line));
    display: grid;
    gap: 6px;
  }
  body.ops-observability .obs-ai-quick-label {
    font-size: 11px;
    color: var(--focus-muted, var(--muted));
  }
  body.ops-observability .obs-ai-quick-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  body.ops-observability .obs-ai-quick-chip {
    border: 1px solid var(--focus-line, var(--line));
    border-radius: 999px;
    padding: 4px 10px;
    min-height: 28px;
    background: var(--focus-subtle, var(--panel2));
    color: var(--focus-text, var(--text));
    font: inherit;
    font-size: 11.5px;
    cursor: pointer;
    transition: border-color 0.14s ease, background-color 0.14s ease;
  }
  body.ops-observability .obs-ai-quick-chip:hover {
    border-color: var(--green);
    color: var(--green-strong, var(--green));
  }
  body.ops-observability .obs-ai-bridge-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
  }

  /* ---- Responsive rules (narrow desktop keeps full switcher labels; mobile <=720px keeps 5-tab bottom bar untouched) ---- */
  @media (max-width: 1120px) and (min-width: 721px) {
    body.ops-observability header {
      padding: 0 16px;
      gap: 10px;
    }
    body.ops-observability header .brand {
      min-width: auto;
    }
    body.ops-observability header .brand-copy {
      display: none;
    }
    body.ops-observability header .obs-space-switcher {
      margin-left: 0;
    }
    body.ops-observability header .obs-space-btn {
      padding: 5px 9px;
      font-size: 12px;
    }
    body.ops-observability header .global-search-trigger {
      flex: 0 1 180px;
      min-width: 96px;
    }
  }
  @media (max-width: 860px) and (min-width: 721px) {
    body.ops-observability header .header-live {
      display: none;
    }
    body.ops-observability header .global-search-trigger {
      flex: 0 1 132px;
      min-width: 44px;
    }
    body.ops-observability header .global-search-trigger kbd {
      display: none;
    }
  }
  @media (max-width: 720px) {
    body.ops-observability header .obs-space-switcher {
      display: none !important;
    }
    body.ops-observability .module-tabs:not(.mobile-expanded) .obs-space-switcher-mobile {
      display: none !important;
    }
    body.ops-observability .module-tabs.mobile-expanded .obs-space-switcher-mobile:not([hidden]) {
      display: grid !important;
      width: 100%;
      margin-bottom: 10px;
    }
    body.ops-observability .obs-space-switcher-mobile .obs-space-btn {
      padding: 7px 6px;
      font-size: 12px;
    }
    body.ops-observability .module-tabs:not(.mobile-expanded) .nav-primary .module-tab.mobile-primary {
      display: flex !important;
    }
    body.ops-observability .obs-onboarding-grid {
      grid-template-columns: minmax(0, 1fr);
    }
    body.ops-observability .obs-semantic-frame {
      min-height: 560px;
      height: 72vh;
    }
    body.ops-observability .obs-ai-quick-bar {
      padding: 8px 16px;
    }
  }
`;

export const OPS_OBSERVABILITY_CONSOLIDATION_SCRIPT = String.raw`
      (function initObservabilityConsolidation() {
        if (typeof document === 'undefined' || !document.body) return;
        if (document.body.dataset && document.body.dataset.obsConsolidated === '1') return;
        if (document.body.dataset) document.body.dataset.obsConsolidated = '1';

        const isElement = node => Boolean(node && node.nodeType === 1 || (node && typeof node.tagName === 'string'));
        const createEl = (tag, cls, text) => {
          const el = document.createElement(tag);
          if (cls) el.className = cls;
          if (text !== undefined && text !== null) el.textContent = String(text);
          return el;
        };
        const appendEl = (parent, tag, cls, text) => {
          const el = createEl(tag, cls, text);
          parent.appendChild(el);
          return el;
        };
        const findViewModule = (key, scope) => Array.from((scope || document).querySelectorAll('[data-view-module]')).find(node => node.getAttribute('data-view-module') === key) || null;
        const findModuleTab = (key, scope) => Array.from((scope || document).querySelectorAll('[data-module-tab]')).find(node => node.getAttribute('data-module-tab') === key) || null;

        /* ---- 1. Pre-auth curtain release ---- */
        function releaseAuthCurtain() {
          try {
            if (document.documentElement && document.documentElement.classList) {
              document.documentElement.classList.remove('obs-auth-pending');
            }
          } catch (_) {}
        }

        /* ---- 2. Declarative ObsShell Registry (P2 foundation) ---- */
        const viewListeners = [];
        const authListeners = [];
        const SPACES = [
          {
            id: 'ops',
            label: '监控值班',
            landing: 'overview',
            description: '总览、告警处置、链路、网关与观测查询',
            views: ['overview', 'alerts', 'traces', 'gateway', 'signals', 'investigate', 'service-levels', 'database', 'data-health', 'platform', 'tenants']
          },
          {
            id: 'data',
            label: '数据与飞轮',
            landing: 'collection/tasks',
            description: '数据采集、资产数据集、实验验收与 AI 进化飞轮',
            views: ['collection', 'data', 'operator-metrics', 'signals/quality', 'signals/panels', 'skill-loop', 'evolution']
          },
          {
            id: 'edge',
            label: '设备与实验',
            landing: 'devices',
            description: '边缘设备、端侧大模型、视觉工作台与诊断插件',
            views: ['devices', 'plugins']
          }
        ];

        const spaceState = { current: 'ops', manual: false, onboardingOpen: false, returnFocus: null };

        function isRestrictedRole() {
          return Boolean(
            (typeof opsTenantMode !== 'undefined' && opsTenantMode) ||
            (typeof opsMemberMode !== 'undefined' && opsMemberMode)
          );
        }

        function spaceForRoute(source, name) {
          const src = String(source || name || 'overview');
          const root = String(name || src.split('/')[0] || 'overview');
          if (root === 'collection' || root === 'data' || root === 'operator-metrics' || root === 'skill-loop' || root === 'evolution' || src === 'signals/quality') {
            return 'data';
          }
          if (root === 'devices' || root === 'plugins') {
            return 'edge';
          }
          return 'ops';
        }

        /* ---- 3. Extend routes for gateway/semantic & onboarding ---- */
        if (typeof viewModuleChildren !== 'undefined' && Array.isArray(viewModuleChildren.gateway) && !viewModuleChildren.gateway.includes('semantic')) {
          viewModuleChildren.gateway.splice(1, 0, 'semantic');
        }
        if (typeof viewAliases !== 'undefined') {
          viewAliases['semantic-investigation'] = ['gateway', 'semantic'];
          viewAliases['gateway-semantic'] = ['gateway', 'semantic'];
          viewAliases['onboarding'] = ['signals', 'tokens'];
        }
        if (typeof moduleNavKey !== 'undefined') {
          moduleNavKey['gateway/semantic'] = 'gateway';
        }
        if (typeof viewMeta !== 'undefined') {
          viewMeta['gateway/semantic'] = ['可观测中心 / 网关 · 语义排查', '网关请求语义排查', '分析模型网关请求、Fallback 切换证据链与超时根因。'];
        }
        if (typeof simpleTabDefaults !== 'undefined' && Array.isArray(simpleTabDefaults.gateway) && !simpleTabDefaults.gateway.includes('gateway/semantic')) {
          simpleTabDefaults.gateway.splice(1, 0, 'gateway/semantic');
        }
        if (typeof commandItems !== 'undefined' && Array.isArray(commandItems)) {
          if (!commandItems.some(item => item.view === 'gateway/semantic')) {
            commandItems.push({ view: 'gateway/semantic', label: '网关请求语义排查', hint: 'Fallback 切换证据链与超时根因', keywords: '语义排查 Auto Ontology 模型网关', icon: '◈', group: '调查' });
          }
          if (!commandItems.some(item => item.view === 'onboarding')) {
            commandItems.push({ view: 'signals/tokens', label: '接入与凭据中心', hint: 'OTLP / RDK 设备 / 租户 / 文件上传凭据', keywords: 'onboarding token 接入指南', icon: '⚙', group: '管理' });
          }
        }

        /* ---- 4. Login Gate Enhancement (password toggle + collapsible admin token) ---- */
        function enhanceLoginGate() {
          const gate = document.getElementById('authGate');
          if (!gate) return;
          releaseAuthCurtain();
          if (gate.dataset && gate.dataset.obsEnhanced === '1') return;
          const forms = Array.from(gate.querySelectorAll('form.access-form'));
          const passInput = document.getElementById('obsLoginPassword');
          if (passInput && passInput.parentElement && !passInput.parentElement.classList.contains('obs-password-wrap')) {
            const wrap = createEl('div', 'obs-password-wrap');
            passInput.parentElement.insertBefore(wrap, passInput);
            wrap.appendChild(passInput);
            const toggle = appendEl(wrap, 'button', 'obs-password-toggle', '显示');
            toggle.type = 'button';
            toggle.setAttribute('aria-label', '显示密码');
            toggle.setAttribute('aria-pressed', 'false');
            toggle.addEventListener('click', () => {
              const show = passInput.type === 'password';
              passInput.type = show ? 'text' : 'password';
              toggle.textContent = show ? '隐藏' : '显示';
              toggle.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
              toggle.setAttribute('aria-pressed', String(show));
            });
          }
          if (forms.length >= 2) {
            const tokenForm = forms[1];
            const box = tokenForm.parentElement;
            if (box && !box.querySelector('.obs-token-disclosure')) {
              const prev = tokenForm.previousElementSibling;
              const details = createEl('details', 'obs-token-disclosure');
              details.id = 'obsTokenLoginDisclosure';
              appendEl(details, 'summary', '', '管理员运营令牌直连');
              box.insertBefore(details, tokenForm);
              if (prev && prev.classList && prev.classList.contains('hint')) prev.remove();
              details.appendChild(tokenForm);
              const tokenSubmit = tokenForm.querySelector('button[type="submit"]');
              if (tokenSubmit) {
                tokenSubmit.classList.remove('primary');
                tokenSubmit.textContent = '使用令牌登录';
              }
            }
          }
          if (gate.dataset) gate.dataset.obsEnhanced = '1';
        }

        /* ---- 5. Embedded Gateway Semantic Investigation Tab ---- */
        let semanticFrameLoaded = false;
        function currentThemeName() {
          return (document.documentElement && document.documentElement.dataset && document.documentElement.dataset.theme === 'dark') ? 'dark' : 'light';
        }
        function syncSemanticFrameTheme() {
          const frame = document.getElementById('gatewaySemanticFrame');
          if (!frame || !frame.contentWindow || typeof frame.contentWindow.postMessage !== 'function') return;
          try {
            const origin = typeof location !== 'undefined' && location.origin ? location.origin : '*';
            frame.contentWindow.postMessage({ type: 'dobs-theme', theme: currentThemeName() }, origin);
          } catch (_) {}
        }
        function ensureGatewaySemanticTab() {
          const section = document.getElementById('view-gateway');
          if (!section) return;
          const switcher = section.querySelector('.module-switcher');
          const modelPoolTab = switcher && findModuleTab('gateway/model-pool', switcher);
          if (switcher && !findModuleTab('gateway/semantic', switcher)) {
            const tab = createEl('button', 'module-switch-tab', '请求语义排查');
            tab.type = 'button';
            tab.setAttribute('role', 'tab');
            tab.setAttribute('data-module-tab', 'gateway/semantic');
            tab.setAttribute('aria-selected', 'false');
            tab.addEventListener('click', () => {
              if (typeof setView === 'function') setView('gateway/semantic');
            });
            if (modelPoolTab) switcher.insertBefore(tab, modelPoolTab);
            else switcher.appendChild(tab);
          }
          if (!findViewModule('gateway/semantic', section)) {
            const panel = createEl('div', 'view-module');
            panel.setAttribute('data-view-module', 'gateway/semantic');
            panel.setAttribute('role', 'tabpanel');
            panel.setAttribute('aria-label', '网关请求语义排查');
            panel.hidden = true;
            const head = appendEl(panel, 'div', 'obs-semantic-embed-head');
            const copy = appendEl(head, 'div', 'obs-semantic-embed-copy');
            appendEl(copy, 'strong', '', '模型网关请求与 Fallback 语义排查');
            appendEl(copy, 'span', '', '直接复用网关审计证据与语义查询引擎，与当前登录身份和亮暗主题保持同步。');
            const actions = appendEl(head, 'div', 'obs-semantic-embed-actions');
            const reloadBtn = appendEl(actions, 'button', 'btn', '刷新排查');
            reloadBtn.type = 'button';
            reloadBtn.addEventListener('click', () => loadGatewaySemanticFrame(true));
            const openExt = appendEl(actions, 'a', 'btn', '新窗口打开 ↗');
            openExt.id = 'gatewaySemanticExternalLink';
            openExt.target = '_blank';
            openExt.rel = 'noopener noreferrer';
            openExt.href = (typeof location !== 'undefined' ? location.pathname.replace(/\/$/, '') : './ops-observability') + '/semantic-investigation';
            const frameHost = appendEl(panel, 'div', 'obs-semantic-frame-host');
            frameHost.id = 'gatewaySemanticHost';
            section.appendChild(panel);
          }
          const legacyLink = document.getElementById('semanticInvestigationWorkspaceLink');
          if (legacyLink && legacyLink.dataset && legacyLink.dataset.obsBound !== '1') {
            legacyLink.dataset.obsBound = '1';
            legacyLink.addEventListener('click', event => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1) return;
              event.preventDefault();
              if (typeof setView === 'function') setView('gateway/semantic');
            });
          }
        }
        function loadGatewaySemanticFrame(forceReload) {
          const host = document.getElementById('gatewaySemanticHost');
          if (!host) return;
          if (typeof isRestrictedRole === 'function' && isRestrictedRole()) return;
          let frame = document.getElementById('gatewaySemanticFrame');
          const targetUrl = (typeof location !== 'undefined' ? location.pathname.replace(/\/$/, '') : './ops-observability') + '/semantic-investigation?embed=1&theme=' + encodeURIComponent(currentThemeName());
          if (!frame) {
            frame = createEl('iframe', 'obs-semantic-frame');
            frame.id = 'gatewaySemanticFrame';
            frame.title = '模型网关请求语义排查';
            frame.setAttribute('loading', 'lazy');
            frame.addEventListener('load', syncSemanticFrameTheme);
            host.replaceChildren(frame);
            frame.src = targetUrl;
            semanticFrameLoaded = true;
          } else if (forceReload || !semanticFrameLoaded) {
            frame.src = targetUrl;
            semanticFrameLoaded = true;
          } else {
            syncSemanticFrameTheme();
          }
        }

        /* ---- 6. 3-Space Workspace Switcher ---- */
        let spaceButtons = [];
        function ensureExtraSidebarShortcuts() {
          const infraItems = document.getElementById('nav-group-infra-items');
          if (infraItems && !document.getElementById('visionWorkshopShortcutLink')) {
            const visionLink = createEl('a', 'module-tab obs-space-shortcut', '视觉工作台');
            visionLink.id = 'visionWorkshopShortcutLink';
            visionLink.title = '打开相机接入、ISP 标定与 AI 调试工作台';
            const pathname = typeof location !== 'undefined' && location.pathname ? location.pathname.replace(/\/$/, '') : './ops-observability';
            visionLink.href = pathname + '/vision-workshop';
            visionLink.setAttribute('data-obs-space', 'edge');
            appendEl(visionLink, 'span', 'obs-ext-hint', '↗');
            infraItems.appendChild(visionLink);
          }
          if (infraItems && !document.getElementById('robotEpisodeShortcutLink')) {
            const robotLink = createEl('a', 'module-tab obs-space-shortcut', '机器人执行');
            robotLink.id = 'robotEpisodeShortcutLink';
            robotLink.title = '打开机器人技能契约与 Episode 执行回执工作台';
            const pathname = typeof location !== 'undefined' && location.pathname ? location.pathname.replace(/\/$/, '') : './ops-observability';
            robotLink.href = pathname + '/robot-episodes';
            robotLink.setAttribute('data-obs-space', 'ops');
            appendEl(robotLink, 'span', 'obs-ext-hint', '↗');
            infraItems.appendChild(robotLink);
          }
          const dataItems = document.getElementById('nav-group-data-items');
          if (dataItems && !document.getElementById('accountActivityShortcutBtn')) {
            const accBtn = createEl('button', 'module-tab obs-space-shortcut', '账号行为审计');
            accBtn.id = 'accountActivityShortcutBtn';
            accBtn.type = 'button';
            accBtn.title = '按 SSO 账号排查 Run、会话、配置变更与事件流水';
            accBtn.setAttribute('data-obs-space', 'ops');
            accBtn.setAttribute('data-obs-shortcut', 'platform/accounts');
            accBtn.addEventListener('click', () => {
              if (typeof setView === 'function') setView('platform/accounts');
            });
            dataItems.appendChild(accBtn);
          }
          const advItems = document.getElementById('nav-group-advanced-items');
          if (advItems && !document.getElementById('onboardingHubNavBtn')) {
            const obBtn = createEl('button', 'module-tab obs-space-shortcut', '接入与凭据中心');
            obBtn.id = 'onboardingHubNavBtn';
            obBtn.type = 'button';
            obBtn.title = '统一管理应用 OTLP、RDK 设备、租户探针与文件上传凭据';
            obBtn.setAttribute('data-obs-space', 'ops,data');
            obBtn.addEventListener('click', () => openOnboardingHub());
            advItems.appendChild(obBtn);
          }
        }

        function createSpaceSwitcherNode(id, cls) {
          const switcher = createEl('div', cls);
          switcher.id = id;
          switcher.setAttribute('role', 'group');
          switcher.setAttribute('aria-label', '切换工作空间');
          SPACES.forEach(space => {
            const btn = appendEl(switcher, 'button', 'obs-space-btn', space.label);
            btn.type = 'button';
            btn.dataset.workspaceSpace = space.id;
            btn.title = space.description;
            btn.setAttribute('aria-pressed', String(space.id === spaceState.current));
            const dot = appendEl(btn, 'span', 'obs-space-dot');
            dot.hidden = true;
            dot.setAttribute('aria-hidden', 'true');
            btn.addEventListener('click', () => applySpace(space.id, true));
            spaceButtons.push(btn);
          });
          return switcher;
        }

        function buildSpaceSwitcher() {
          const nav = document.getElementById('moduleTabs');
          const header = document.querySelector('header');
          if (!document.getElementById('workspaceSpaceSwitcher')) {
            const desktop = createSpaceSwitcherNode('workspaceSpaceSwitcher', 'obs-space-switcher');
            const searchBtn = header && document.getElementById('globalSearchTrigger');
            if (header && searchBtn && searchBtn.parentElement === header) {
              header.insertBefore(desktop, searchBtn);
            } else if (header) {
              header.appendChild(desktop);
            } else if (nav) {
              const navMain = nav.querySelector('.nav-main');
              if (navMain && navMain.parentElement === nav) nav.insertBefore(desktop, navMain);
              else nav.insertBefore(desktop, nav.firstChild);
            }
          }
          if (nav && header && !document.getElementById('workspaceSpaceSwitcherMobile')) {
            const mobile = createSpaceSwitcherNode('workspaceSpaceSwitcherMobile', 'obs-space-switcher-mobile');
            const navMain = nav.querySelector('.nav-main');
            if (navMain && navMain.parentElement === nav) nav.insertBefore(mobile, navMain);
            else nav.insertBefore(mobile, nav.firstChild);
          }
        }

        function itemSpaces(node) {
          const explicit = node.getAttribute && node.getAttribute('data-obs-space');
          if (explicit) return explicit.split(',');
          const view = node.dataset && node.dataset.view ? String(node.dataset.view) : '';
          const id = node.id || '';
          const href = node.getAttribute ? String(node.getAttribute('href') || '') : '';
          if (id === 'semanticInvestigationWorkspaceLink') return []; /* moved into Gateway tab */
          if (id === 'edgeLlmWorkspaceLink' || id === 'pluginCenterNav' || id === 'visionWorkshopShortcutLink') return ['edge'];
          if (/grafana/.test(href)) return ['ops'];
          if (['overview', 'alerts/center', 'traces', 'gateway', 'signals'].includes(view)) return ['ops'];
          if (['investigate', 'service-levels', 'database', 'data-health'].includes(view)) return ['ops'];
          if (['alerts/rules', 'alerts/channels', 'alerts/silence', 'platform', 'tenants'].includes(view)) return ['ops'];
          if (view === 'alerts/strategies') return []; /* unified inside alerts/rules switcher */
          if (['collection/tasks', 'operator-metrics', 'signals/quality', 'signals/panels', 'skill-loop', 'evolution'].includes(view)) return ['data'];
          if (view === 'devices') return ['edge'];
          return ['ops'];
        }

        function syncSpaceBadges() {
          const switcher = document.getElementById('workspaceSpaceSwitcher');
          if (!switcher) return;
          const incNode = document.getElementById('incidentCount');
          const incCount = incNode && !incNode.hidden ? Number(incNode.textContent) || 0 : 0;
          const revNode = document.getElementById('navReviewNotice');
          const hasReview = Boolean(revNode && !revNode.hidden);
          spaceButtons.forEach(btn => {
            const dot = btn.querySelector('.obs-space-dot');
            if (!dot) return;
            const id = btn.dataset.workspaceSpace;
            if (id === 'ops') {
              dot.hidden = incCount <= 0 || spaceState.current === 'ops';
              dot.classList.toggle('critical', incCount > 0);
            } else if (id === 'data') {
              dot.hidden = !hasReview || spaceState.current === 'data';
              dot.classList.remove('critical');
            } else {
              dot.hidden = true;
            }
          });
        }

        function renderSpaceVisibility() {
          const nav = document.getElementById('moduleTabs');
          const switcher = document.getElementById('workspaceSpaceSwitcher');
          const mobileSwitcher = document.getElementById('workspaceSpaceSwitcherMobile');
          if (!nav || !switcher) return;
          const restricted = isRestrictedRole();
          switcher.hidden = restricted;
          if (mobileSwitcher) mobileSwitcher.hidden = restricted;
          if (restricted) {
            nav.querySelectorAll('.obs-space-hidden').forEach(node => node.classList.remove('obs-space-hidden'));
            const sc = document.getElementById('accountActivityShortcutBtn');
            const ob = document.getElementById('onboardingHubNavBtn');
            const vw = document.getElementById('visionWorkshopShortcutLink');
            [sc, ob, vw].forEach(el => { if (el) el.classList.add('obs-space-hidden'); });
            return;
          }
          const active = spaceState.current;
          if (nav.dataset) nav.dataset.activeSpace = active;
          spaceButtons.forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.workspaceSpace === active)));

          const tabs = Array.from(nav.querySelectorAll('.module-tab'));
          tabs.forEach(tab => {
            const spaces = itemSpaces(tab);
            const visible = spaces.includes(active);
            tab.classList.toggle('obs-space-hidden', !visible);
          });

          const groupLabels = {
            ops: { data: '可靠性与排查', infra: '存储与基础设施', advanced: '告警与平台配置' },
            data: { data: '增长、质量与进化', infra: '数据资产健康', advanced: '接入与凭据' },
            edge: { data: '实验与扩展', infra: '端侧模型与视觉', advanced: '扩展插件' }
          };
          const secondaryLabel = nav.querySelector('.nav-secondary-label');
          let visibleGroups = 0;
          Array.from(nav.querySelectorAll('.nav-group')).forEach(group => {
            const key = group.dataset && group.dataset.navGroup;
            const items = Array.from(group.querySelectorAll('.module-tab'));
            const anyVisible = items.some(item => !item.hidden && !item.classList.contains('hidden') && !item.classList.contains('obs-space-hidden'));
            group.classList.toggle('obs-space-hidden', !anyVisible);
            if (anyVisible) {
              visibleGroups += 1;
              const labelNode = group.querySelector('.nav-toggle-label');
              const mapped = groupLabels[active] && groupLabels[active][key];
              if (labelNode && mapped) labelNode.textContent = mapped;
              /* In data and edge spaces, auto-expand groups so every workspace item is immediately visible without extra clicks */
              if (active !== 'ops') group.open = true;
            }
          });
          if (secondaryLabel) {
            secondaryLabel.classList.toggle('obs-space-hidden', visibleGroups === 0);
            secondaryLabel.textContent = active === 'ops' ? '更多监控与配置' : active === 'data' ? '分析与进化' : '端侧与实验工作台';
          }
          /* Highlight shortcut button when on platform/accounts */
          const accBtn = document.getElementById('accountActivityShortcutBtn');
          if (accBtn && typeof state !== 'undefined') {
            const onAcc = state.viewSource === 'platform/accounts';
            accBtn.classList.toggle('active', onAcc);
            if (onAcc) accBtn.setAttribute('aria-current', 'page');
            else accBtn.removeAttribute('aria-current');
          }
          syncSpaceBadges();
        }

        function applySpace(spaceId, navigate) {
          const found = SPACES.find(item => item.id === spaceId);
          if (!found) return;
          spaceState.current = found.id;
          renderSpaceVisibility();
          if (navigate && typeof setView === 'function' && typeof state !== 'undefined') {
            const currentSpace = spaceForRoute(state.viewSource, state.view);
            if (currentSpace !== found.id) setView(found.landing);
          }
        }

        /* ---- 7. Unified Feature Switchers (Rules/Strategies, Metrics/Catalog, Skill/Evolution, Onboarding Strip) ---- */
        function createUnifiedBar(id, pills, metaText, extraActions) {
          const bar = createEl('div', 'obs-unified-bar');
          bar.id = id;
          const group = appendEl(bar, 'div', 'obs-unified-pills');
          group.setAttribute('role', 'navigation');
          pills.forEach(item => {
            const btn = appendEl(group, 'button', 'obs-unified-pill', item.label);
            btn.type = 'button';
            btn.dataset.unifiedTarget = item.route;
            if (item.countId) {
              const count = appendEl(btn, 'span', 'obs-pill-count');
              count.dataset.mirrorCount = item.countId;
              count.hidden = true;
            }
            btn.addEventListener('click', () => {
              if (typeof item.onClick === 'function') item.onClick();
              else if (typeof setView === 'function') setView(item.route);
            });
          });
          const meta = appendEl(bar, 'div', 'obs-unified-meta');
          if (metaText) appendEl(meta, 'span', '', metaText);
          (extraActions || []).forEach(action => {
            const btn = appendEl(meta, 'button', 'btn', action.label);
            btn.type = 'button';
            btn.addEventListener('click', action.onClick);
          });
          return bar;
        }

        function ensureUnifiedBars() {
          /* A. Unified Alert Rules + Custom PromQL Strategies Bar */
          const rulesMod = findViewModule('alerts/rules');
          if (rulesMod && !document.getElementById('obsUnifiedRulesBarA')) {
            rulesMod.insertBefore(createUnifiedBar('obsUnifiedRulesBarA', [
              { label: '平台内置策略', route: 'alerts/rules' },
              { label: '自定义 PromQL 策略', route: 'alerts/strategies' }
            ], '统一规则视图', [
              { label: '通知模板', onClick: () => typeof setView === 'function' && setView('alerts/channels') },
              { label: '告警屏蔽', onClick: () => typeof setView === 'function' && setView('alerts/silence') }
            ]), rulesMod.firstChild);
          }
          const stratMod = findViewModule('alerts/strategies');
          if (stratMod && !document.getElementById('obsUnifiedRulesBarB')) {
            stratMod.insertBefore(createUnifiedBar('obsUnifiedRulesBarB', [
              { label: '平台内置策略', route: 'alerts/rules' },
              { label: '自定义 PromQL 策略', route: 'alerts/strategies' }
            ], '统一规则视图', [
              { label: '通知模板', onClick: () => typeof setView === 'function' && setView('alerts/channels') },
              { label: '告警屏蔽', onClick: () => typeof setView === 'function' && setView('alerts/silence') }
            ]), stratMod.firstChild);
          }

          /* B. Unified Skill Loop + Daily Evolution Hub Bar */
          const skillView = document.getElementById('view-skill-loop');
          if (skillView && !document.getElementById('obsUnifiedFlywheelBarA')) {
            skillView.insertBefore(createUnifiedBar('obsUnifiedFlywheelBarA', [
              { label: 'Skill 数据闭环', route: 'skill-loop', countId: 'skillLoopCount' },
              { label: '每日自我进化', route: 'evolution', countId: 'evolutionCount' }
            ], 'AI 飞轮与候选审核'), skillView.firstChild);
          }
          const evoView = document.getElementById('view-evolution');
          if (evoView && !document.getElementById('obsUnifiedFlywheelBarB')) {
            evoView.insertBefore(createUnifiedBar('obsUnifiedFlywheelBarB', [
              { label: 'Skill 数据闭环', route: 'skill-loop', countId: 'skillLoopCount' },
              { label: '每日自我进化', route: 'evolution', countId: 'evolutionCount' }
            ], 'AI 飞轮与候选审核'), evoView.firstChild);
          }

          /* C. Unified Metric Catalog + Alert Metric Sources Cross-Link */
          const catalogMod = findViewModule('signals/catalog');
          if (catalogMod && !document.getElementById('obsUnifiedCatalogBarA')) {
            catalogMod.insertBefore(createUnifiedBar('obsUnifiedCatalogBarA', [
              { label: '全量指标字典', route: 'signals/catalog' },
              { label: '告警指标与数据源', route: 'alerts/metrics' }
            ], '统一指标目录'), catalogMod.firstChild);
          }
          const alertMetricsMod = findViewModule('alerts/metrics');
          if (alertMetricsMod && !document.getElementById('obsUnifiedCatalogBarB')) {
            alertMetricsMod.insertBefore(createUnifiedBar('obsUnifiedCatalogBarB', [
              { label: '全量指标字典', route: 'signals/catalog' },
              { label: '告警指标与数据源', route: 'alerts/metrics' }
            ], '统一指标目录'), alertMetricsMod.firstChild);
          }

          /* D. Unified Onboarding & Credentials Strip on Token/Register/Tenant pages */
          const onboardingPills = [
            { label: '应用 OTLP 凭据', route: 'signals/tokens' },
            { label: 'RDK 边缘设备', route: 'devices/register' },
            { label: '业务团队租户', route: 'tenants/create' },
            { label: '离线文件接收', route: 'data/tasks' }
          ];
          [
            ['signals/tokens', 'obsOnboardingStripTokens'],
            ['devices/register', 'obsOnboardingStripDevices'],
            ['tenants/create', 'obsOnboardingStripTenants']
          ].forEach(([key, id]) => {
            const mod = findViewModule(key);
            if (mod && !document.getElementById(id)) {
              mod.insertBefore(createUnifiedBar(id, onboardingPills, '统一接入与凭据中心', [
                { label: '接入指南总览', onClick: () => openOnboardingHub() }
              ]), mod.firstChild);
            }
          });
        }

        function syncUnifiedBars() {
          const source = typeof state !== 'undefined' ? String(state.viewSource || state.view || '') : '';
          const restricted = isRestrictedRole();
          document.querySelectorAll('.obs-unified-bar').forEach(bar => {
            /* Member mode only allows alerts/strategies, not alerts/rules */
            if (restricted && (bar.id === 'obsUnifiedRulesBarA' || bar.id === 'obsUnifiedRulesBarB')) {
              bar.hidden = true;
              return;
            }
            bar.hidden = false;
            bar.querySelectorAll('.obs-unified-pill').forEach(btn => {
              const active = btn.dataset.unifiedTarget === source;
              if (active) btn.setAttribute('aria-current', 'page');
              else btn.removeAttribute('aria-current');
            });
            bar.querySelectorAll('[data-mirror-count]').forEach(badge => {
              const srcNode = document.getElementById(badge.dataset.mirrorCount);
              const val = srcNode && !srcNode.hidden ? Number(srcNode.textContent) : 0;
              badge.textContent = val > 0 ? String(val) : '';
              badge.hidden = !(val > 0);
            });
          });
        }

        /* ---- 8. Unified Onboarding & Credentials Hub Dialog ---- */
        let onboardingBackdrop = null;
        function ensureOnboardingHub() {
          if (onboardingBackdrop) return onboardingBackdrop;
          const backdrop = createEl('div', 'obs-onboarding-backdrop');
          backdrop.id = 'obsOnboardingBackdrop';
          backdrop.hidden = true;
          const dialog = appendEl(backdrop, 'section', 'obs-onboarding-dialog');
          dialog.setAttribute('role', 'dialog');
          dialog.setAttribute('aria-modal', 'true');
          dialog.setAttribute('aria-labelledby', 'obsOnboardingTitle');
          const head = appendEl(dialog, 'div', 'obs-onboarding-head');
          const titleBox = appendEl(head, 'div');
          const title = appendEl(titleBox, 'h2', '', '接入与凭据中心');
          title.id = 'obsOnboardingTitle';
          appendEl(titleBox, 'p', '', '按接入场景选择对应的凭据签发与配置入口，无需在多个菜单里来回寻找。');
          const closeBtn = appendEl(head, 'button', 'btn', '关闭');
          closeBtn.type = 'button';
          closeBtn.addEventListener('click', closeOnboardingHub);
          const grid = appendEl(dialog, 'div', 'obs-onboarding-grid');
          [
            { tag: 'OTLP 三信号', title: '应用 / 服务遥测上报', desc: '使用官方 OpenTelemetry SDK 直接上报 traces、metrics、logs，签发按人/服务/租户归账的 Bearer 凭据。', route: 'signals/tokens', cta: '签发 OTLP 凭据 →' },
            { tag: 'Edge Agent', title: 'RDK 边缘设备接入', desc: '为 RDK X5 / S600 等开发板签发 256-bit 设备 Token，部署 edge-agent 上报心跳与板级指标。', route: 'devices/register', cta: '注册边缘设备 →' },
            { tag: '多租户隔离', title: '业务团队 / 租户接入', desc: '为独立业务团队创建隔离租户、签发外置探针 Token，并分配 owner / member 组员权限。', route: 'tenants/create', cta: '创建团队租户 →' },
            { tag: '数据资产归档', title: '离线文件 / 数据集接收', desc: '创建带预期数量与 SHA-256 校验的文件接收任务，签发单任务上传凭据并归档至数据集。', route: 'data/tasks', cta: '前往文件接收任务 →' }
          ].forEach(card => {
            const item = appendEl(grid, 'article', 'obs-onboarding-card');
            appendEl(item, 'span', 'obs-onboarding-card-tag', card.tag);
            appendEl(item, 'h3', '', card.title);
            appendEl(item, 'p', '', card.desc);
            const go = appendEl(item, 'button', 'btn primary', card.cta);
            go.type = 'button';
            go.addEventListener('click', () => {
              closeOnboardingHub();
              if (typeof setView === 'function') setView(card.route);
            });
          });
          backdrop.addEventListener('click', event => { if (event.target === backdrop) closeOnboardingHub(); });
          document.body.appendChild(backdrop);
          onboardingBackdrop = backdrop;
          return backdrop;
        }
        function openOnboardingHub() {
          if (isRestrictedRole()) return;
          const backdrop = ensureOnboardingHub();
          spaceState.returnFocus = document.activeElement;
          spaceState.onboardingOpen = true;
          backdrop.hidden = false;
          const closeBtn = backdrop.querySelector('.obs-onboarding-head .btn');
          if (closeBtn && typeof closeBtn.focus === 'function') closeBtn.focus();
        }
        function closeOnboardingHub() {
          if (!onboardingBackdrop || onboardingBackdrop.hidden) return;
          spaceState.onboardingOpen = false;
          onboardingBackdrop.hidden = true;
          if (spaceState.returnFocus && typeof spaceState.returnFocus.focus === 'function') {
            try { spaceState.returnFocus.focus(); } catch (_) {}
          }
          spaceState.returnFocus = null;
        }

        /* ---- 9. Overview Legacy Form Deduplication ---- */
        function deduplicateOverviewDiagnostics() {
          const details = document.getElementById('overviewDiagnostics');
          if (!details || details.dataset && details.dataset.obsDeduped === '1') return;
          const legacyWorkbench = details.querySelector('.incident-section');
          if (!legacyWorkbench) return;
          if (details.dataset) details.dataset.obsDeduped = '1';
          const redirect = createEl('div', 'obs-legacy-redirect');
          const copy = appendEl(redirect, 'div', 'obs-legacy-redirect-copy');
          appendEl(copy, 'strong', '', '事故处置与维护窗口已统一至「告警中心」与「告警屏蔽」');
          appendEl(copy, 'span', '', '避免总览与告警模块重复操作；点击右侧按钮直接进入标准工作区。');
          const actions = appendEl(redirect, 'div', 'obs-legacy-redirect-actions');
          const goAlerts = appendEl(actions, 'button', 'btn primary', '前往告警中心 →');
          goAlerts.type = 'button';
          goAlerts.addEventListener('click', () => { if (typeof setView === 'function') setView('alerts/center'); });
          if (!isRestrictedRole()) {
            const goSilence = appendEl(actions, 'button', 'btn', '管理告警屏蔽 →');
            goSilence.type = 'button';
            goSilence.addEventListener('click', () => { if (typeof setView === 'function') setView('alerts/silence'); });
          }
          const fallback = createEl('details', 'obs-legacy-fallback');
          fallback.id = 'obsLegacyOverviewWorkbench';
          appendEl(fallback, 'summary', '', '展开旧版内联事故与维护表单（兼容入口）');
          if (legacyWorkbench.parentElement) {
            legacyWorkbench.parentElement.insertBefore(redirect, legacyWorkbench);
            legacyWorkbench.parentElement.insertBefore(fallback, legacyWorkbench);
            fallback.appendChild(legacyWorkbench);
          }
        }

        /* ---- 10. Unified AI Assistant Quick Prompt Chips & Cross-View Bridges ---- */
        const CONTEXT_PROMPTS = {
          overview: ['总结当前进行中告警和优先处置顺序', '检查平台近期 5xx 与模型网关健康状态', '查看今日服务可靠性 SLO 与错误预算'],
          alerts: ['列出当前未认领或严重级别告警', '帮我查看最近触发最多的告警规则', '检查当前生效的维护屏蔽窗口'],
          signals: ['查看最近 1 小时错误日志按服务分布', '查询近期请求量与错误率指标趋势', '推荐当前业务值得建看板的核心指标'],
          'signals/panels': ['基于现有核心指标帮我设计一套业务看板方案', '解读当前看板各指标的异常波动'],
          gateway: ['检查当前模型池健康与 Fallback 路由现状', '排查最近一个窗口里模型网关失败率最高的接口'],
          traces: ['查找最近失败或耗时异常的 Agent Run', '分析近期工具调用失败最集中的原因'],
          investigate: ['汇总当前异常事件、告警与 SLO 的关联证据', '哪些客户端版本或组件最集中出现错误'],
          devices: ['列出当前在线与失联的 RDK 边缘设备', '检查近期边缘设备心跳异常'],
          collection: ['查看当前采集接收器与运行记录状态', '检查最近一次归档和数据集快照情况'],
          data: ['汇总当前数据资产、数据集与改善验收状态', '检查待验收闭环的最新证据进展']
        };

        function openAssistantWithPrompt(promptText) {
          const trigger = document.getElementById('platformAssistantTrigger');
          const dialog = document.getElementById('platformAssistantDialog');
          if (typeof PlatformAssistant !== 'undefined' && PlatformAssistant && typeof PlatformAssistant.open === 'function') {
            PlatformAssistant.open();
          } else if (trigger) {
            trigger.click();
          }
          const input = document.getElementById('platformAssistantInput');
          if (input && promptText) {
            input.value = String(promptText).slice(0, 2000);
            try { input.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) {}
            if (typeof input.focus === 'function') input.focus();
          }
          if (dialog) renderAssistantQuickChips();
        }

        function renderAssistantQuickChips() {
          const dialog = document.getElementById('platformAssistantDialog');
          if (!dialog) return;
          let bar = document.getElementById('obsAiQuickBar');
          const workContext = document.getElementById('platformAssistantWorkContext');
          if (!bar && workContext && workContext.parentElement) {
            bar = createEl('div', 'obs-ai-quick-bar');
            bar.id = 'obsAiQuickBar';
            appendEl(bar, 'span', 'obs-ai-quick-label', '结合当前页面的快捷提问（统一 AI 入口）');
            appendEl(bar, 'div', 'obs-ai-quick-chips');
            workContext.parentElement.insertBefore(bar, workContext.nextSibling);
          }
          if (!bar) return;
          const chipsRoot = bar.querySelector('.obs-ai-quick-chips');
          if (!chipsRoot) return;
          const src = typeof state !== 'undefined' ? String(state.viewSource || state.view || 'overview') : 'overview';
          const root = src.split('/')[0];
          const prompts = CONTEXT_PROMPTS[src] || CONTEXT_PROMPTS[root] || CONTEXT_PROMPTS.overview;
          chipsRoot.replaceChildren();
          prompts.forEach(text => {
            const chip = appendEl(chipsRoot, 'button', 'obs-ai-quick-chip', text);
            chip.type = 'button';
            chip.addEventListener('click', () => {
              const input = document.getElementById('platformAssistantInput');
              if (!input) return;
              input.value = text;
              try { input.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) {}
              if (typeof input.focus === 'function') input.focus();
            });
          });
        }

        function ensureAiBridges() {
          /* Bridge inside NL Query section on signals/metrics */
          const nlBtn = document.getElementById('nlQueryBtn');
          if (nlBtn && nlBtn.parentElement && !document.getElementById('obsAiBridgeNl')) {
            const bridge = createEl('button', 'btn obs-ai-bridge-btn', '在统一 AI 助手中问 ✦');
            bridge.id = 'obsAiBridgeNl';
            bridge.type = 'button';
            bridge.addEventListener('click', () => {
              const q = (document.getElementById('nlQueryInput') || {}).value || '';
              openAssistantWithPrompt(q.trim() || '帮我查询最近 1 小时的关键业务指标和异常波动');
            });
            nlBtn.parentElement.appendChild(bridge);
          }
          /* Bridge inside Custom Board more actions */
          const boardAi = document.getElementById('boardAiBtn');
          if (boardAi && boardAi.parentElement && !document.getElementById('obsAiBridgeBoard')) {
            const bridge = createEl('button', 'btn obs-ai-bridge-btn', '用统一 AI 助手规划看板 ✦');
            bridge.id = 'obsAiBridgeBoard';
            bridge.type = 'button';
            bridge.addEventListener('click', () => openAssistantWithPrompt('帮我结合当前平台指标设计一个业务监控看板'));
            boardAi.parentElement.appendChild(bridge);
          }
        }

        function syncInvestigationAiBridge() {
          const copilot = document.querySelector('#view-investigate .ai-copilot .copilot-ask');
          if (copilot && !document.getElementById('obsAiBridgeCopilot')) {
            const bridge = createEl('button', 'btn obs-ai-bridge-btn', '用统一 AI 助手深挖 ✦');
            bridge.id = 'obsAiBridgeCopilot';
            bridge.type = 'button';
            bridge.addEventListener('click', () => {
              const q = (document.getElementById('copilotQuestion') || {}).value || '';
              openAssistantWithPrompt(q.trim() || '结合当前异常事件和告警证据，帮我进一步定位根因');
            });
            copilot.appendChild(bridge);
          }
        }

        /* ---- 11. Wire Declarative Lifecycle Hooks ---- */
        function onViewSync() {
          const source = typeof state !== 'undefined' ? String(state.viewSource || state.view || 'overview') : 'overview';
          const name = typeof state !== 'undefined' ? String(state.view || 'overview') : 'overview';
          const targetSpace = spaceForRoute(source, name);
          if (targetSpace !== spaceState.current) spaceState.current = targetSpace;
          ensureGatewaySemanticTab();
          renderSpaceVisibility();
          syncUnifiedBars();
          renderAssistantQuickChips();
          if (source === 'gateway/semantic') loadGatewaySemanticFrame(false);
          if (name === 'investigate') syncInvestigationAiBridge();
          viewListeners.forEach(fn => { try { fn({ name, source, space: spaceState.current }); } catch (_) {} });
        }

        function onAuthSync(me) {
          releaseAuthCurtain();
          renderSpaceVisibility();
          syncUnifiedBars();
          authListeners.forEach(fn => { try { fn(me); } catch (_) {} });
        }

        if (typeof setView === 'function') {
          const baseSetView = setView;
          setView = function (requested, updateHash) {
            try {
              return baseSetView.apply(this, arguments);
            } finally {
              try { onViewSync(); } catch (_) {}
            }
          };
        }
        if (typeof applyAuthMode === 'function') {
          const baseApplyAuthMode = applyAuthMode;
          applyAuthMode = function (me) {
            const result = baseApplyAuthMode.apply(this, arguments);
            try { onAuthSync(me); } catch (_) {}
            return result;
          };
        }
        if (typeof renderAccess === 'function') {
          const baseRenderAccess = renderAccess;
          renderAccess = function () {
            const result = baseRenderAccess.apply(this, arguments);
            try { enhanceLoginGate(); } catch (_) {}
            return result;
          };
        }
        if (typeof renderOverview === 'function') {
          const baseRenderOverview = renderOverview;
          renderOverview = function () {
            const result = baseRenderOverview.apply(this, arguments);
            try {
              releaseAuthCurtain();
              deduplicateOverviewDiagnostics();
              syncSpaceBadges();
            } catch (_) {}
            return result;
          };
        }
        if (typeof loadAll === 'function') {
          const baseLoadAll = loadAll;
          loadAll = async function () {
            try {
              return await baseLoadAll.apply(this, arguments);
            } finally {
              try {
                releaseAuthCurtain();
                syncSpaceBadges();
                syncUnifiedBars();
              } catch (_) {}
            }
          };
        }

        /* Observe authGate creation (e.g. renderObsNoTenantScreen) and theme toggle for iframe sync */
        if (typeof MutationObserver === 'function') {
          try {
            const bodyObs = new MutationObserver(() => {
              if (document.getElementById('authGate')) enhanceLoginGate();
              if (document.body.classList && document.body.classList.contains('auth-gate')) releaseAuthCurtain();
            });
            bodyObs.observe(document.body, { childList: true, attributes: true, attributeFilter: ['class'] });
          } catch (_) {}
          if (document.documentElement) {
            try {
              const themeObs = new MutationObserver(() => syncSemanticFrameTheme());
              themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
            } catch (_) {}
          }
        }

        if (typeof document.addEventListener === 'function') {
          document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && spaceState.onboardingOpen) {
              event.preventDefault();
              closeOnboardingHub();
            }
          });
        }

        const assistantTrigger = document.getElementById('platformAssistantTrigger');
        if (assistantTrigger) {
          assistantTrigger.addEventListener('click', () => renderAssistantQuickChips());
        }

        /* Initialize static consolidation UI */
        ensureExtraSidebarShortcuts();
        buildSpaceSwitcher();
        ensureGatewaySemanticTab();
        ensureUnifiedBars();
        ensureAiBridges();
        onViewSync();

        /* If already running with token auth or in non-auth-gate test harness, release curtain safely */
        if ((typeof opsAdminToken !== 'undefined' && opsAdminToken) || (typeof opsTenantMode !== 'undefined' && opsTenantMode)) {
          releaseAuthCurtain();
        }

        const api = {
          version: '1.0',
          spaces: SPACES,
          setSpace: applySpace,
          spaceForRoute,
          openOnboarding: openOnboardingHub,
          closeOnboarding: closeOnboardingHub,
          openAssistantWithPrompt,
          releaseAuthCurtain,
          onView: fn => { if (typeof fn === 'function') viewListeners.push(fn); },
          onAuth: fn => { if (typeof fn === 'function') authListeners.push(fn); }
        };
        if (typeof window !== 'undefined') window.ObsShell = api;
        if (typeof globalThis !== 'undefined') globalThis.ObsShell = api;
      })();
`;
