/**
 * 工作台认证、SSO 会话镜像、权限边界收敛、fetch 封装与登录门脚本模块。
 * 由 observability-page-script-a.ts 统一装配。
 */
export const OPS_OBSERVABILITY_AUTH_SCRIPT = `
      // 主站会话镜像（localStorage）：键名必须与 apiHeaders 的小写会话头一致，
      // 避免大小写不同被 fetch 合并成逗号值导致服务端 64-hex 校验失败。
      function studioSessionHeaders(sharedOnly = false) {
        try {
          const headers = {};
          if (sharedOnly || !sessionStorage.getItem('d_obs_sso_session')) {
            const session = localStorage.getItem('rdk_sso_session_mirror');
            if (session) headers['x-rdk-sso-session'] = session;
            const cloud = localStorage.getItem('rdk_sso_session_mirror_cloud');
            if (cloud) headers['x-rdk-sso-session-cloud'] = cloud;
          }
          return headers;
        } catch {
          return {};
        }
      }

      // 主站 SSO 账号登录（组员/管理员）：成功后把主站会话存 sessionStorage。
      function obsSsoSessionId() {
        try { return sessionStorage.getItem('d_obs_sso_session') || ''; } catch { return ''; }
      }
      function obsActiveTenant() {
        try { return sessionStorage.getItem('d_obs_active_tenant') || ''; } catch { return ''; }
      }
      // Only an invalidation marker is shared. Each tab authenticates with the
      // server again. Never put credentials or account details in this marker.
      const obsIdentityKey = 'd_obs_identity_change:' + base;
      function obsIdentityMarker() {
        try { return localStorage.getItem(obsIdentityKey) || ''; } catch { return ''; }
      }
      function forgetObsTabIdentity() {
        try {
          sessionStorage.removeItem('d_obs_sso_session');
          sessionStorage.removeItem('d_obs_active_tenant');
        } catch {}
      }
      function rememberObsMarker(value) {
        try { sessionStorage.setItem(obsIdentityKey, value); } catch {}
      }
      function announceObsIdentityChange(signedIn) {
        const marker = String(Date.now()) + '-' + Math.random().toString(36).slice(2);
        try {
          localStorage.setItem(obsIdentityKey, marker);
          if (signedIn) rememberObsMarker(marker);
        } catch {}
      }
      // A tab can miss a storage event while suspended, including a history restore.
      const obsBootMarker = obsIdentityMarker();
      try {
        const previousMarker = sessionStorage.getItem(obsIdentityKey);
        if (obsBootMarker && previousMarker && previousMarker !== obsBootMarker) forgetObsTabIdentity();
        if (obsBootMarker) rememberObsMarker(obsBootMarker);
      } catch {}

      const opsSsoSession = obsSsoSessionId();
      const opsSsoActiveTenant = obsActiveTenant();
      // /auth/me 的启动结果：{user, tenants, admin, relayConfigured}。
      const obsAuthState = { me: null };
      let obsScopeVersion = 0;
      let obsScopeBlocked = false;
      let obsScopeRefresh = null;
      let obsAuthReadVersion = 0;

      // 独立部署用 URL ?ops-token= 一次性注入管理 token 存 sessionStorage（不留地址栏）。
      function standaloneAdminToken() {
        try {
          const url = new URL(location.href);
          const fromUrl = url.searchParams.get('ops-token');
          if (fromUrl) {
            sessionStorage.setItem('d_obs_admin_token', fromUrl);
            url.searchParams.delete('ops-token');
            history.replaceState(null, '', url);
          }
          return sessionStorage.getItem('d_obs_admin_token') || '';
        } catch {
          return '';
        }
      }
      const opsAdminToken = standaloneAdminToken();

      // 租户视图入口：?tenant-token= 一次性注入租户 token（同样只存 sessionStorage）。
      function standaloneTenantToken() {
        try {
          const url = new URL(location.href);
          const fromUrl = url.searchParams.get('tenant-token');
          if (fromUrl) {
            sessionStorage.setItem('d_obs_tenant_token', fromUrl);
            url.searchParams.delete('tenant-token');
            history.replaceState(null, '', url);
          }
          return sessionStorage.getItem('d_obs_tenant_token') || '';
        } catch {
          return '';
        }
      }
      const opsTenantToken = standaloneTenantToken();
      const opsTenantMode = Boolean(opsTenantToken && !opsAdminToken);

      // 组员视图模式：由 /auth/me 决定，启动时先给保守初值，me 解析后由 applyAuthMode 重算。
      let opsMemberMode = Boolean(opsSsoSession && opsSsoActiveTenant && !opsAdminToken && !opsTenantToken);
      let obsAppliedActionIdentity = null;

      function applyAuthMode(me) {
        const user = me && me.user;
        const identity = JSON.stringify([user && user.id != null ? String(user.id) : '', Boolean(me && me.admin)]);
        if (identity !== obsAppliedActionIdentity) {
          obsAppliedActionIdentity = identity;
          state.actions = null;
          if (state.actionLoop) {
            state.actionLoop.accessDenied = false;
            state.actionLoop.error = '';
            state.actionLoop.loaded = false;
            state.actionLoop.actions = [];
            state.actionLoop.stats = [];
          }
        }
        const tenants = (me && me.tenants) || [];
        opsMemberMode = Boolean(user && !me.admin && tenants.length && !opsAdminToken && !opsTenantToken && opsSsoActiveTenant);
        return opsMemberMode;
      }

      const apiHeaders = mutation => Object.assign(
        { 'content-type': 'application/json' },
        studioSessionHeaders(),
        opsAdminToken ? { 'x-admin-token': opsAdminToken } : {},
        opsTenantMode ? { 'x-tenant-token': opsTenantToken } : {},
        opsSsoSession ? { 'x-rdk-sso-session': opsSsoSession } : {},
        opsMemberMode ? { 'x-rdk-obs-tenant': opsSsoActiveTenant } : {},
        mutation ? { 'X-RDK-Ops-Action': 'observability' } : {},
      );

      let obsLogoutPending = false;
      async function obsLogout() {
        if (obsLogoutPending) return;
        obsLogoutPending = true;
        try {
          const response = await fetch(base + '/api/ops/auth/logout', {
            method: 'POST',
            credentials: 'same-origin',
            headers: Object.assign({ 'content-type': 'application/json' }, apiHeaders(false)),
          });
          const data = await response.json().catch(() => null);
          if (!response.ok || !data || data.ok !== true) throw new Error('logout_unconfirmed');
          try {
            ['d_obs_sso_session', 'd_obs_active_tenant', 'd_obs_admin_token', 'd_obs_tenant_token', obsIdentityKey]
              .forEach(key => sessionStorage.removeItem(key));
          } catch {}
          if (!opsAdminToken && !opsTenantMode) announceObsIdentityChange();
          location.reload();
        } catch {
          toast('退出未完成，登录信息尚未清除。请检查连接后重试退出。', false);
        } finally {
          obsLogoutPending = false;
        }
      }

      let obsGateProbe = null;
      let obsIdentityChanging = false;
      function obsReopenForIdentity() {
        if (obsIdentityChanging) return;
        obsIdentityChanging = true;
        forgetObsTabIdentity();
        if (!state.accessRendered) suspendObsAuthScope();
        location.reload();
      }
      function obsCheckGate() {
        if (obsGateProbe) return obsGateProbe;
        if (obsIdentityChanging || obsScopeBlocked || opsAdminToken || opsTenantMode || !state.accessRendered) return;
        const status = document.getElementById('obsSessionStatus');
        const check = document.getElementById('obsCheckSession');
        if (check) check.disabled = true;
        if (status) status.textContent = '正在核对主站登录状态…';
        // Recheck shared credentials independently of a stale per-tab header.
        // Do not grant access from a browser event or replace a live principal.
        obsGateProbe = (async () => {
          try {
            const response = await fetch(base + '/api/ops/auth/me', {
              cache: 'no-store', credentials: 'same-origin', headers: studioSessionHeaders(true),
              signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined,
            });
            const me = response.ok ? await response.json() : null;
            if (obsIdentityChanging || !state.accessRendered || obsScopeBlocked) return;
            if (!me || me.ok !== true || typeof me.admin !== 'boolean' || !('user' in me)) throw new Error();
            if (me.user && me.user.id) {
              obsReopenForIdentity();
            } else if (status) {
              status.textContent = '当前标签未识别到主站账号。请确认使用的是同一浏览器资料，或在此登录。';
            }
          } catch {
            if (status) status.textContent = '暂时无法核对登录状态，请检查网络后重试。';
          } finally {
            if (check) check.disabled = false;
          }
        })().finally(() => { obsGateProbe = null; });
        return obsGateProbe;
      }
      function obsResumeIdentity() {
        if (obsIdentityChanging || opsAdminToken || opsTenantMode || obsLogoutPending) return;
        const marker = obsIdentityMarker();
        if (marker && marker !== obsBootMarker) {
          obsReopenForIdentity();
        } else if (state.accessRendered) {
          return obsCheckGate();
        } else if (obsAuthState.me && obsAuthState.me.user) {
          return refreshObsAuthScope();
        }
      }
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('storage', event => {
          if (event.key === obsIdentityKey || event.key === 'rdk_sso_session_mirror' ||
              event.key === 'rdk_sso_session_mirror_cloud') obsResumeIdentity();
        });
        window.addEventListener('pageshow', event => { if (event.persisted) obsResumeIdentity(); });
        window.addEventListener('focus', () => { if (state.accessRendered) obsResumeIdentity(); });
      }

      async function obsAccessEnabled() {
        try {
          const response = await fetch(base + '/api/ops/observability/access', {
            headers: apiHeaders(false),
            credentials: 'same-origin',
          });
          const data = await response.json().catch(() => null);
          return response.ok && data && data.ok ? Boolean(data.enabled) : null;
        } catch {
          return null;
        }
      }

      async function obsLoadMe() {
        const version = ++obsAuthReadVersion;
        try {
          const response = await fetch(base + '/api/ops/auth/me', {
            headers: apiHeaders(false),
            credentials: 'same-origin',
          });
          if (!response.ok) return null;
          const data = await response.json().catch(() => null);
          if (
            version !== obsAuthReadVersion ||
            !data ||
            !data.ok ||
            !Object.prototype.hasOwnProperty.call(data, 'user') ||
            typeof data.admin !== 'boolean'
          ) {
            return null;
          }
          obsAuthState.me = data;
          return data;
        } catch {
          return null;
        }
      }

      function obsAuthScopeKey(me) {
        return JSON.stringify([
          me && me.user && me.user.id != null ? String(me.user.id) : '',
          Boolean(me && me.admin),
          (Array.isArray(me && me.tenants) ? me.tenants : [])
            .map(item => [String(item.tenantId || ''), String(item.role || 'member')])
            .sort((a, b) => a[0].localeCompare(b[0])),
        ]);
      }

      function suspendObsAuthScope() {
        if (obsScopeBlocked) return;
        obsScopeBlocked = true;
        obsScopeVersion++;
        obsAuthReadVersion++;
        state.overviewLoadRequestToken = (Number(state.overviewLoadRequestToken) || 0) + 1;
        state.overview = null;
        state.config = null;
        state.actions = null;
        state.objects = null;
        state.objectDetail = null;
        state.remediation = null;
        document.querySelectorAll('.view').forEach(node => node.replaceChildren());
        document.querySelectorAll('[role="dialog"],[aria-modal="true"]').forEach(node => {
          if (node.id !== 'authGate') node.remove();
        });
        document.body.classList.add('auth-gate');
        let gate = document.getElementById('authGate');
        if (!gate) {
          gate = make('div');
          gate.id = 'authGate';
          document.body.appendChild(gate);
        }
        gate.replaceChildren();
        gate.setAttribute('role', 'dialog');
        gate.setAttribute('aria-modal', 'true');
        gate.setAttribute('aria-labelledby', 'authScopeChangedTitle');
        const box = make('section', 'panel access');
        const title = add(box, 'h2', '', '权限已变化');
        title.id = 'authScopeChangedTitle';
        add(box, 'p', '', '旧视图已清除；重新加载后将按最新权限进入工作区。若仍无法访问，请联系管理员。');
        const retry = add(box, 'button', 'btn primary', '重新加载权限');
        retry.type = 'button';
        retry.addEventListener('click', () => location.reload());
        const logout = add(box, 'button', 'btn', '退出');
        logout.type = 'button';
        logout.addEventListener('click', () => obsLogout());
        gate.appendChild(box);
        projectTelemetryState('unauthorized');
      }

      function refreshObsAuthScope(denied = false) {
        const previous = obsAuthScopeKey(obsAuthState.me);
        if (denied) suspendObsAuthScope();
        if (!obsAuthState.me || !obsAuthState.me.user || opsAdminToken || opsTenantMode) {
          return Promise.resolve(!obsScopeBlocked);
        }
        if (obsScopeRefresh) return obsScopeRefresh;
        if (obsScopeBlocked && !denied) return Promise.resolve(false);
        const pending = (async () => {
          const me = await obsLoadMe();
          if (me && obsAuthScopeKey(me) !== previous) {
            suspendObsAuthScope();
            location.reload();
            return false;
          }
          return !obsScopeBlocked;
        })();
        obsScopeRefresh = pending;
        pending.finally(() => {
          if (obsScopeRefresh === pending) obsScopeRefresh = null;
        });
        return pending;
      }

      let obsForbiddenNotifiedAt = 0;
      let obsForbiddenCode = '';
      const OBS_IDENTITY_FORBIDDEN_CODES = ['not_a_member', 'tenant_disabled'];

      function handleForbidden(code) {
        if (!OBS_IDENTITY_FORBIDDEN_CODES.includes(code)) return false;
        const now = Date.now();
        projectTelemetryState('unauthorized');
        if (code !== obsForbiddenCode || now - obsForbiddenNotifiedAt > 15000) {
          obsForbiddenNotifiedAt = now;
          obsForbiddenCode = code;
          toast('权限已变化：' + friendlyError(code), false);
        }
        refreshObsAuthScope(true);
        return true;
      }

      async function request(path, options) {
        const version = obsScopeVersion;
        const scope = obsAuthScopeKey(obsAuthState.me);
        const checkScope = () => {
          if (obsScopeBlocked || version !== obsScopeVersion || scope !== obsAuthScopeKey(obsAuthState.me)) {
            throw new Error('obs_scope_changed');
          }
        };
        checkScope();
        const isMutation = Boolean(options && options.method && options.method !== 'GET');
        const response = await fetch(
          base + path,
          Object.assign({ credentials: 'same-origin', headers: apiHeaders(isMutation) }, options || {}),
        );
        checkScope();
        if (response.status === 401) {
          suspendObsAuthScope();
          if (!opsAdminToken && !opsTenantMode) renderAccess();
          throw new Error('not_authorized');
        }
        if (response.status === 403) {
          const denied = await response.json().catch(() => ({}));
          checkScope();
          const code = String((denied && (denied.error || denied.message)) || 'not_authorized');
          const deniedError = new Error(code);
          deniedError.status = 403;
          deniedError.forbidden = handleForbidden(code);
          if (!deniedError.forbidden) refreshObsAuthScope();
          throw deniedError;
        }
        const data = await response.json().catch(() => ({}));
        checkScope();
        if (!response.ok || !data.ok) {
          const failure = new Error(
            data.message || data.error || (data.result && data.result.error) || ('HTTP ' + response.status),
          );
          failure.status = response.status;
          if (data && data.preflight) failure.preflight = data.preflight;
          if (data && data.snapshot) failure.snapshot = data.snapshot;
          throw failure;
        }
        return data;
      }

      function accessVerificationPath() {
        return state.view === 'devices' && state.viewChild === 'logs'
          ? '/api/ops/observability/ssh-logs/targets'
          : '/api/ops/observability/access';
      }

      function renderObsLoginBrand() {
        const brand = make('div', 'auth-gate-brand');
        const src = document.getElementById('ditingBrandLogo')?.getAttribute('src');
        if (src) {
          const logo = add(brand, 'img', 'diting-brand-logo');
          logo.setAttribute('src', src);
          logo.setAttribute('alt', '地听');
          logo.setAttribute('width', '2012');
          logo.setAttribute('height', '782');
        } else {
          add(brand, 'strong', '', '地听');
        }
        add(brand, 'small', 'diting-brand-caption', '数据与可观测中心');
        return brand;
      }

      function renderAccess() {
        if (opsAdminToken || opsTenantMode) {
          projectTelemetryState('unauthorized');
          return;
        }
        projectTelemetryState('unauthorized');
        document.body.classList.add('auth-gate');
        const tour = document.getElementById('tourCard');
        if (tour) tour.remove();
        if (state.accessRendered) return;
        state.accessRendered = true;
        let gate = document.getElementById('authGate');
        if (!gate) {
          gate = make('div');
          gate.id = 'authGate';
          document.body.appendChild(gate);
        }
        gate.setAttribute('role', 'dialog');
        gate.setAttribute('aria-modal', 'true');
        gate.setAttribute('aria-labelledby', 'authGateTitle');
        gate.replaceChildren();
        gate.appendChild(renderObsLoginBrand());
        const relayReady = Boolean(obsAuthState.me && obsAuthState.me.relayConfigured);
        const box = make('section', 'panel access');
        box.dataset.accessScreen = 'true';
        const title = add(box, 'h2', '', '需要运营账号登录');
        title.id = 'authGateTitle';
        add(
          box,
          'p',
          '',
          relayReady
            ? '使用主站账号登录可处理行动队列。运营令牌可查看数据，不能代替个人审批。'
            : '本页数据受运营账号权限保护。当前环境仅开放运营令牌入口，请联系平台管理员获取令牌。',
        );

        let userField = null;
        if (relayReady) {
          const accountForm = make('form');
          accountForm.className = 'access-form';
          accountForm.noValidate = true;
          userField = field(accountForm, 'obsLoginUser', '主站账号', '', 'text', false);
          userField.placeholder = '账号名（与主站登录一致）';
          userField.autocomplete = 'username';
          const passField = field(accountForm, 'obsLoginPassword', '密码', '', 'password', false);
          passField.placeholder = '主站账号密码';
          const submit = add(accountForm, 'button', 'btn primary', '登录');
          submit.type = 'submit';
          const note = add(accountForm, 'div', 'feedback', ' ');
          accountForm.addEventListener('submit', async event => {
            event.preventDefault();
            const userName = String(userField.value || '').trim();
            const password = String(passField.value || '');
            if (!userName || !password) {
              note.textContent = '请输入账号和密码';
              note.className = 'feedback bad';
              return;
            }
            submit.disabled = true;
            submit.textContent = '登录中…';
            try {
              const response = await fetch(base + '/api/ops/auth/login', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ userName, password }),
              });
              const data = await response.json().catch(() => ({}));
              if (response.ok && data.ok && data.sessionId) {
                forgetObsTabIdentity();
                try { sessionStorage.setItem('d_obs_sso_session', data.sessionId); } catch {}
                announceObsIdentityChange(true);
                location.reload();
                return;
              }
              const relayCodes = [
                'missing_user_name_or_password', 'login_rate_limited', 'sso_relay_disabled',
                'sso_relay_unavailable', 'sso_login_failed', 'cross_origin_login_denied', 'invalid_origin',
              ];
              note.textContent = relayCodes.includes(String(data.error || ''))
                ? friendlyError(data.error)
                : '账号或密码不正确，请重试';
              note.className = 'feedback bad';
            } catch {
              note.textContent = '网络异常，请稍后重试';
              note.className = 'feedback bad';
            }
            submit.disabled = false;
            submit.textContent = '登录';
          });
          box.appendChild(accountForm);
          const check = add(box, 'button', 'btn', '已在其他标签登录？检查登录状态');
          check.id = 'obsCheckSession';
          check.type = 'button';
          check.addEventListener('click', obsCheckGate);
          const status = add(box, 'div', 'hint', '');
          status.id = 'obsSessionStatus';
          status.setAttribute('role', 'status');
          const divider = make('div', 'hint');
          divider.style.margin = '14px 0 6px';
          divider.textContent = '也可以使用运营令牌（管理员直连）：';
          box.appendChild(divider);
        }

        const form = make('form');
        form.className = 'access-form';
        form.noValidate = true;
        const input = field(form, 'opsTokenInput', '运营令牌', '', 'password', true);
        input.placeholder = '运营令牌（ops-token）';
        const submit = add(form, 'button', 'btn primary', '登录');
        submit.type = 'submit';
        const note = add(form, 'div', 'feedback', ' ');
        form.addEventListener('submit', async event => {
          event.preventDefault();
          const value = String(input.value || '').trim();
          if (!value) {
            note.textContent = '请输入运营令牌';
            note.className = 'feedback bad';
            return;
          }
          submit.disabled = true;
          submit.textContent = '验证中…';
          try {
            const response = await fetch(base+accessVerificationPath(), {
              headers: { 'content-type': 'application/json', 'x-admin-token': value },
            });
            if (response.ok) {
              sessionStorage.setItem('d_obs_admin_token', value);
              location.reload();
              return;
            }
            note.textContent = '令牌无效或权限不足，请核对后重试';
            note.className = 'feedback bad';
          } catch {
            note.textContent = '网络异常，请稍后重试';
            note.className = 'feedback bad';
          }
          submit.disabled = false;
          submit.textContent = '登录';
        });
        box.appendChild(form);
        gate.appendChild(box);
        const fresh = $('fresh');
        if (fresh) fresh.textContent = '真实数据和配置受运营账号权限保护';
        setTimeout(() => {
          try { (relayReady && userField ? userField : input).focus(); } catch {}
        }, 50);
      }

      function adminTenantQuery() {
        try {
          const me = obsAuthState.me;
          const tenant = obsActiveTenant();
          return me && me.admin && tenant ? '&tenant=' + encodeURIComponent(tenant) : '';
        } catch {
          return '';
        }
      }
`;
