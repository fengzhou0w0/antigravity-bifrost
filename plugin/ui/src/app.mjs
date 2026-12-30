import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const LEVEL_ORDER = ['default', 'low', 'medium', 'high', 'xhigh', 'max'];
const THINKING_KEYS = ['low', 'medium', 'high', 'xhigh', 'max'];
const LEVEL_LABELS = {
  default: '默认',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
};
const LEVEL_SUFFIX_RE = /^(.*?)\s*\((Low|Medium|High|XHigh|Max)\)\s*$/i;
const TIER_DEFS = [
  { key: 'inherit', label: '默认继承' },
  { key: 'flash_lite', label: 'Flash Lite' },
  { key: 'flash', label: 'Flash' },
  { key: 'pro', label: 'Pro' },
];
const API_MODES = [
  { value: 'chat_completions', label: 'OpenAI Chat (/chat/completions)' },
  { value: 'codex_responses', label: 'OpenAI Responses (/responses)' },
  { value: 'anthropic_messages', label: 'Anthropic Messages (/messages)' },
  { value: 'gemini_native', label: 'Gemini Native' },
];

const app = new App({ name: 'AGY Bifrost', version: '2.43.1' }, {});

const USAGE_PREFS_KEY = 'bf-usage-prefs-v1';
const MIN_USAGE_REFRESH_MS = 300_000;

function loadUsageHiddenSet() {
  try {
    const raw = localStorage.getItem(USAGE_PREFS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.hiddenIds)) return new Set(parsed.hiddenIds.map(String));
  } catch {
    // Ignore storage errors in sandboxed iframes.
  }
  return new Set();
}

function saveUsageHiddenSet(hiddenSet) {
  try {
    localStorage.setItem(USAGE_PREFS_KEY, JSON.stringify({ hiddenIds: [...hiddenSet] }));
  } catch {
    // Ignore storage errors.
  }
}

let state = {
  activeTab: 'overview',
  dashboard: null,
  doctorOutput: '',
  updateInfo: null,
  modelSearch: '',
  providerSearch: '',
  expandedProvider: null,
  revealedUrlByScope: {},
  discoveredByScope: {},
  discSearchByScope: {},
  showAddCustom: false,
  confirmAction: null,
  toastTimer: null,
  subagentSaveSeq: 0,
  usage: null,
  usageLoading: false,
  usageError: '',
  usageSettingsOpen: false,
  usageHiddenIds: loadUsageHiddenSet(),
  usageExpandedDetails: {},
  usageRefreshTimer: null,
  usageDraftByKey: {},
  usageReqSeq: 0,
  usageCredBusyKey: '',
  usageDirty: false,
};

function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== '') node.textContent = text;
  return node;
}

function btn(label, onClick, className = 'bf-btn', disabled = false) {
  const b = el('button', className, label);
  b.type = 'button';
  b.disabled = disabled;
  b.addEventListener('click', (event) => {
    if (b.disabled) return;
    const result = onClick(event);
    if (result && typeof result.then === 'function') {
      b.disabled = true;
      result.finally(() => {
        if (b.isConnected) b.disabled = disabled;
      });
    }
  });
  return b;
}

function showToast(text, kind = 'info', duration = 3500) {
  const box = document.getElementById('bf-toast');
  if (!box) return;
  box.textContent = text;
  box.className = `bf-toast ${kind === 'err' ? 'err' : kind === 'ok' ? 'ok' : ''}`;
  box.hidden = false;
  if (state.toastTimer) clearTimeout(state.toastTimer);
  if (duration > 0) {
    state.toastTimer = setTimeout(() => {
      box.hidden = true;
    }, duration);
  }
}

function requestConfirm(text, onConfirm) {
  state.confirmAction = onConfirm;
  const wrap = document.getElementById('bf-confirm');
  const textEl = document.getElementById('bf-confirm-text');
  if (wrap && textEl) {
    textEl.textContent = text;
    wrap.hidden = false;
  }
}

function hideConfirm() {
  state.confirmAction = null;
  const wrap = document.getElementById('bf-confirm');
  if (wrap) wrap.hidden = true;
}

async function callTool(name, args = {}) {
  const res = await app.callServerTool({ name, arguments: args });
  const data = res?.structuredContent || null;
  if (res?.isError) {
    const msg =
      data?.error ||
      res?.content?.map((c) => c.text).filter(Boolean).join('\n') ||
      `调用 ${name} 失败`;
    throw new Error(msg);
  }
  return data;
}

function applyDashboard(data) {
  if (!data) return;
  state.dashboard = data;
  updateHeader();
  render();
}

async function refreshDashboard(notify = false) {
  const refreshBtn = document.getElementById('bf-btn-refresh');
  if (refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.textContent = '刷新中...';
  }
  try {
    const data = await callTool('bifrost_get_dashboard');
    applyDashboard(data);
    if (notify) {
      const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      const status = data?.patchStatus?.proxyHealthy ? '代理在线' : '代理未响应';
      showToast(`已刷新（${status} · ${t}）`, 'ok', 2500);
    }
  } catch (err) {
    showToast(`刷新失败：${err.message}`, 'err');
  } finally {
    if (refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.textContent = '刷新';
    }
  }
}

function updateHeader() {
  const d = state.dashboard;
  const ver = document.getElementById('bf-version');
  if (ver && d?.version) ver.textContent = `v${d.version}`;

  const proxyPill = document.getElementById('bf-pill-proxy');
  if (proxyPill) {
    const ok = Boolean(d?.patchStatus?.proxyHealthy);
    proxyPill.textContent = ok ? '本地代理在线 (50999)' : '本地代理未响应';
    proxyPill.className = `bf-pill ${ok ? 'ok' : 'err'}`;
  }

  const pfPill = document.getElementById('bf-pill-preflight');
  if (pfPill) {
    const ok = Boolean(d?.patchStatus?.preflightOk);
    pfPill.textContent = ok ? '补丁预检通过' : '补丁预检未通过';
    pfPill.className = `bf-pill ${ok ? 'ok' : 'warn'}`;
  }
}

function maskBaseUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '未配置';
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return s.length > 10 ? `${s.slice(0, 4)}***` : '***';
    }
    const host = u.hostname;
    let maskedHost = host;
    if (host.startsWith('[') && host.endsWith(']')) {
      const inner = host.slice(1, -1);
      const firstSeg = inner.split(':')[0] || 'ip6';
      maskedHost = `[${firstSeg}:***]`;
    } else if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      const parts = host.split('.');
      maskedHost = `${parts[0]}.*.*.${parts[3]}`;
    } else if (host.length > 6) {
      maskedHost = `${host.slice(0, 2)}***${host.slice(-3)}`;
    } else {
      maskedHost = '***';
    }
    const port = u.port ? `:${u.port}` : '';
    const pathname = u.pathname && u.pathname !== '/' ? u.pathname : '';
    return `${u.protocol}//${maskedHost}${port}${pathname}`;
  } catch {
    return s.length > 10 ? `${s.slice(0, 6)}***` : '***';
  }
}

function groupLogicalModels(models, providers = []) {
  const providerIsCustom = new Map();
  const selectedMetaMap = new Map();
  for (const p of providers || []) {
    if (!p?.scopeKey) continue;
    providerIsCustom.set(p.scopeKey, Boolean(p.isCustom));
    for (const sm of p.selectedModels || []) {
      if (sm?.modelKey) selectedMetaMap.set(`${p.scopeKey}::${sm.modelKey}`, sm);
      if (sm?.externalModelName) selectedMetaMap.set(`${p.scopeKey}::${sm.externalModelName}`, sm);
    }
  }
  const groups = new Map();
  for (const m of models || []) {
    if (!m?.name) continue;
    const rawDisplay = String(m.displayName || m.externalModelName || m.name).trim();
    const match = LEVEL_SUFFIX_RE.exec(rawDisplay);
    const familyLabel = String(m.baseDisplayName || (match ? match[1] : rawDisplay)).trim();
    const scopeKey = m.scopeKey || m.provider || '';
    const modelKey = m.modelKey || m.externalModelName || rawDisplay;
    const key = `${scopeKey}::${modelKey}`;
    if (!groups.has(key)) {
      const sm = selectedMetaMap.get(key) || selectedMetaMap.get(`${scopeKey}::${m.externalModelName || ''}`);
      groups.set(key, {
        key,
        scopeKey,
        modelKey,
        isCustom: providerIsCustom.has(scopeKey)
          ? providerIsCustom.get(scopeKey)
          : m.isCustom === true || m.source === 'custom' || String(m.provider || '').startsWith('custom'),
        provider: m.provider || scopeKey,
        displayName: sm?.displayName || familyLabel,
        hasCustomDisplayName: Boolean(sm?.hasCustomDisplayName),
        externalModelName: m.externalModelName || modelKey,
        thinkingMode: sm?.thinkingMode || '',
        fixedEffort: sm?.fixedEffort || m.reasoningEffort || 'high',
        thinkingLevels: new Set(),
        nativeRoles: new Set(Array.isArray(sm?.nativeRoles) ? sm.nativeRoles : Array.isArray(m.nativeRoles) ? m.nativeRoles : []),
        variants: [],
      });
    }
    const g = groups.get(key);
    g.variants.push(m);
    const level = String(m.thinkingLevelVariant || m.reasoningEffort || (match ? match[2] : '') || '')
      .trim()
      .toLowerCase();
    if (THINKING_KEYS.includes(level)) g.thinkingLevels.add(level);
    if (Array.isArray(m.thinkingLevels)) {
      for (const lv of m.thinkingLevels) {
        const norm = String(lv || '').trim().toLowerCase();
        if (THINKING_KEYS.includes(norm)) g.thinkingLevels.add(norm);
      }
    }
    if (Array.isArray(m.nativeRoles)) {
      for (const r of m.nativeRoles) g.nativeRoles.add(r);
    }
  }
  return [...groups.values()];
}

function renderOverview(root) {
  const d = state.dashboard;
  const ps = d?.patchStatus || {};
  const slot = d?.slotUsage || { used: 0, capacity: 1651, activeVariants: 0 };
  const activeTiers = TIER_DEFS.filter((t) => Boolean(d?.subagentRouting?.tiers?.[t.key]?.model)).length;

  const grid = el('div', 'bf-grid');
  const addStat = (label, value, tone = '') => {
    const box = el('div', 'bf-stat');
    box.append(el('div', 'bf-stat-label', label));
    box.append(el('div', `bf-stat-val ${tone}`, value));
    grid.append(box);
  };
  addStat('本地代理 (50999)', ps.proxyHealthy ? '运行中' : '未响应', ps.proxyHealthy ? 'ok' : 'err');
  addStat('补丁预检', ps.preflightOk ? '通过' : '需检查', ps.preflightOk ? 'ok' : 'warn');
  addStat('已启用模型', `${slot.activeVariants} 变体 (${slot.used}/${slot.capacity})`);
  addStat('子代理接管', activeTiers > 0 ? `${activeTiers} / 4 档位` : '全部跟随原生');
  root.append(grid);

  if (ps.lastOp) {
    const opCard = el('div', 'bf-card');
    const head = el('div', 'bf-card-head');
    head.append(el('span', 'bf-card-title', '最近一次重启部署结果'));
    head.append(el('span', `bf-pill ${ps.lastOp.ok ? 'ok' : 'err'}`, ps.lastOp.ok ? '成功' : '失败'));
    opCard.append(head);
    opCard.append(
      el(
        'p',
        'bf-muted',
        `操作：${ps.lastOp.mode || '-'} ｜ 完成时间：${ps.lastOp.finishedAt || '-'} ｜ ${ps.lastOp.message || ''}`,
      ),
    );
    root.append(opCard);
  }

  const opsCard = el('div', 'bf-card');
  opsCard.append(el('div', 'bf-card-title', '补丁运维与更新'));
  opsCard.append(
    el(
      'p',
      'bf-muted',
      '所有会重启 Antigravity 的操作都会先执行只读预检（deploy.mjs --check），预检不通过不会关闭软件。',
    ),
  );
  const actions = el('div', 'bf-row');
  actions.append(
    btn('一键体检', async () => {
      try {
        showToast('正在运行体检...', 'info', 0);
        const res = await callTool('bifrost_run_doctor');
        state.doctorOutput = res?.output || '体检完成';
        showToast(res?.ok ? '体检通过' : '体检发现问题', res?.ok ? 'ok' : 'err');
        render();
      } catch (err) {
        state.doctorOutput = err.message;
        showToast(`体检失败：${err.message}`, 'err');
        render();
      }
    }),
    btn('检查更新', async () => {
      try {
        showToast('正在检查 GitHub 更新...', 'info', 0);
        const res = await callTool('bifrost_check_update');
        state.updateInfo = res;
        showToast(res?.hasUpdate ? `发现新版本（落后 ${res.behind} 个提交）` : '已是最新版本', 'ok');
        render();
      } catch (err) {
        showToast(`检查更新失败：${err.message}`, 'err');
      }
    }),
    btn(
      '拉取更新 + 重启部署',
      () => {
        requestConfirm('确认拉取最新代码、重新编译并关闭重启 Antigravity 部署补丁？当前对话会被中断。', async () => {
          try {
            const res = await callTool('bifrost_redeploy_and_restart', { confirm: true, pullFirst: true });
            showToast(res?.started ? '已启动后台更新部署任务，Antigravity 即将重启...' : res?.error || '启动失败', res?.started ? 'ok' : 'err', 0);
          } catch (err) {
            showToast(`启动失败：${err.message}`, 'err');
          }
        });
      },
      'bf-btn bf-btn-primary',
    ),
    btn('重新部署并重启', () => {
      requestConfirm('确认关闭并重启 Antigravity 重新部署当前补丁？当前对话会被中断。', async () => {
        try {
          const res = await callTool('bifrost_redeploy_and_restart', { confirm: true, pullFirst: false });
          showToast(res?.started ? '已启动后台部署任务，Antigravity 即将重启...' : res?.error || '启动失败', res?.started ? 'ok' : 'err', 0);
        } catch (err) {
          showToast(`启动失败：${err.message}`, 'err');
        }
      });
    }),
    btn(
      '还原官方文件并重启',
      () => {
        requestConfirm('确认还原 Antigravity 官方原始文件并重启？补丁将被卸载。', async () => {
          try {
            const res = await callTool('bifrost_restore_and_restart', { confirm: true });
            showToast(res?.started ? '已启动后台还原任务，Antigravity 即将重启...' : res?.error || '启动失败', res?.started ? 'ok' : 'err', 0);
          } catch (err) {
            showToast(`启动失败：${err.message}`, 'err');
          }
        });
      },
      'bf-btn bf-btn-danger',
      !ps.hasBackup,
    ),
  );
  opsCard.append(actions);

  if (state.updateInfo) {
    const u = state.updateInfo;
    opsCard.append(
      el(
        'p',
        'bf-muted',
        `分支：${u.branch || 'main'} ｜ 本地：${u.headShort || '-'} ｜ 远端：${u.remoteShort || '-'} ｜ ${u.dirty ? '有未提交修改' : '工作区干净'} ｜ ${u.hasUpdate ? `可拉取 ${u.behind} 个新提交` : '已是最新'}`,
      ),
    );
  }
  if (state.doctorOutput) {
    opsCard.append(el('pre', 'bf-pre', state.doctorOutput));
  }
  root.append(opsCard);

  const logCard = el('div', 'bf-card');
  const logHead = el('div', 'bf-card-head');
  logHead.append(el('span', 'bf-card-title', '最近代理日志（已自动脱敏）'));
  logHead.append(
    btn('刷新日志', async () => {
      try {
        const logs = await callTool('bifrost_get_logs', { maxLines: 80 });
        if (state.dashboard) state.dashboard.logs = logs;
        render();
        showToast(`已刷新日志（${(logs?.lines || []).length} 行）`, 'ok', 2200);
      } catch (err) {
        showToast(`读取日志失败：${err.message}`, 'err');
      }
    }),
  );
  logCard.append(logHead);
  const logLines = d?.logs?.lines || [];
  logCard.append(el('pre', 'bf-pre', logLines.length ? logLines.join('\n') : '暂无 [Proxy] / [Model Patch] 日志。'));
  root.append(logCard);
}

function renderModels(root) {
  const d = state.dashboard;
  const groups = groupLogicalModels(d?.models || [], d?.providers || []);
  const listWrap = el('div', 'bf-main');

  const renderList = () => {
    listWrap.replaceChildren();
    if (!groups.length) {
      listWrap.append(el('div', 'bf-card bf-empty', '当前未启用任何自定义模型。请切换到「提供方与密钥」添加服务商并勾选模型。'));
      return;
    }

    const q = state.modelSearch.trim().toLowerCase();
    const filtered = q
      ? groups.filter((g) => `${g.displayName} ${g.modelKey} ${g.provider}`.toLowerCase().includes(q))
      : groups;

    if (!filtered.length) {
      listWrap.append(el('div', 'bf-card bf-empty', '没有匹配的已启用模型。'));
      return;
    }

    for (const g of filtered) {
      const card = el('div', 'bf-card');
      const head = el('div', 'bf-card-head');
      const titleWrap = el('div', 'bf-row');
      titleWrap.append(el('strong', '', g.displayName));
      titleWrap.append(el('span', 'bf-badge', g.provider));
      head.append(titleWrap);
      head.append(
        btn(
          '停用',
          async () => {
            try {
              const res = await callTool('bifrost_toggle_model', {
                scopeKey: g.scopeKey,
                modelId: g.modelKey,
                enabled: false,
                isCustom: g.isCustom,
              });
              applyDashboard(res?.dashboard);
              showToast(`已停用 ${g.displayName}`, 'ok');
            } catch (err) {
              showToast(`停用失败：${err.message}`, 'err');
            }
          },
          'bf-btn bf-btn-danger',
        ),
      );
      card.append(head);

      // Inline rename
      const renameRow = el('div', 'bf-row');
      const nameInput = el('input', 'bf-input bf-grow');
      nameInput.value = g.displayName;
      nameInput.placeholder = '自定义显示名';
      renameRow.append(
        nameInput,
        btn('改名', async () => {
          try {
            const res = await callTool('bifrost_update_model_thinking', {
              scopeKey: g.scopeKey,
              modelKey: g.modelKey,
              isCustom: g.isCustom,
              displayName: nameInput.value.trim(),
            });
            applyDashboard(res?.dashboard);
            showToast('已更新显示名', 'ok');
          } catch (err) {
            showToast(`改名失败：${err.message}`, 'err');
          }
        }),
        btn('恢复默认名', async () => {
          try {
            const res = await callTool('bifrost_update_model_thinking', {
              scopeKey: g.scopeKey,
              modelKey: g.modelKey,
              isCustom: g.isCustom,
              resetDisplayName: true,
            });
            applyDashboard(res?.dashboard);
            showToast('已恢复默认名称', 'ok');
          } catch (err) {
            showToast(`操作失败：${err.message}`, 'err');
          }
        }),
      );
      card.append(renameRow);

      // Thinking mode (multi / fixed / off) + level controls
      const effectiveMode =
        g.thinkingMode || (g.thinkingLevels.size > 1 ? 'multi' : g.thinkingLevels.size === 1 ? 'fixed' : 'off');
      const modeRow = el('div', 'bf-row');
      modeRow.append(el('span', 'bf-muted', '思考模式：'));
      const modeSel = el('select', 'bf-select');
      for (const [val, lbl] of [
        ['multi', '多档展开'],
        ['fixed', '固定档位'],
        ['off', '关闭思考'],
      ]) {
        const opt = el('option', '', lbl);
        opt.value = val;
        modeSel.append(opt);
      }
      modeSel.value = effectiveMode;
      modeSel.addEventListener('change', async () => {
        const nextMode = modeSel.value;
        const payload = {
          scopeKey: g.scopeKey,
          modelKey: g.modelKey,
          isCustom: g.isCustom,
          thinkingMode: nextMode,
        };
        if (nextMode === 'multi') {
          payload.thinkingLevels = g.thinkingLevels.size
            ? THINKING_KEYS.filter((k) => g.thinkingLevels.has(k))
            : ['low', 'medium', 'high'];
        } else if (nextMode === 'fixed') {
          payload.fixedEffort = THINKING_KEYS.includes(g.fixedEffort) ? g.fixedEffort : 'high';
        }
        try {
          const res = await callTool('bifrost_update_model_thinking', payload);
          applyDashboard(res?.dashboard);
          showToast('已更新思考模式', 'ok');
        } catch (err) {
          modeSel.value = effectiveMode;
          showToast(`更新思考模式失败：${err.message}`, 'err');
        }
      });
      modeRow.append(modeSel);

      if (effectiveMode === 'fixed') {
        const fixedSel = el('select', 'bf-select');
        for (const lv of THINKING_KEYS) {
          const opt = el('option', '', LEVEL_LABELS[lv]);
          opt.value = lv;
          fixedSel.append(opt);
        }
        fixedSel.value = THINKING_KEYS.includes(g.fixedEffort) ? g.fixedEffort : 'high';
        fixedSel.addEventListener('change', async () => {
          try {
            const res = await callTool('bifrost_update_model_thinking', {
              scopeKey: g.scopeKey,
              modelKey: g.modelKey,
              isCustom: g.isCustom,
              thinkingMode: 'fixed',
              fixedEffort: fixedSel.value,
            });
            applyDashboard(res?.dashboard);
            showToast(`已切换固定档位为 ${LEVEL_LABELS[fixedSel.value]}`, 'ok');
          } catch (err) {
            showToast(`更新固定档位失败：${err.message}`, 'err');
          }
        });
        modeRow.append(fixedSel);
      }
      card.append(modeRow);

      if (effectiveMode === 'multi') {
        const lvRow = el('div', 'bf-row');
        lvRow.append(el('span', 'bf-muted', '可选档位：'));
        const activeSet = new Set(g.thinkingLevels);
        for (const lv of THINKING_KEYS) {
          const chip = el('button', `bf-chip ${activeSet.has(lv) ? 'active' : ''}`, LEVEL_LABELS[lv]);
          chip.type = 'button';
          chip.addEventListener('click', async () => {
            const nextSet = new Set(activeSet);
            if (nextSet.has(lv)) nextSet.delete(lv);
            else nextSet.add(lv);
            const nextLevels = THINKING_KEYS.filter((k) => nextSet.has(k));
            const payload =
              nextLevels.length === 0
                ? { scopeKey: g.scopeKey, modelKey: g.modelKey, isCustom: g.isCustom, thinkingMode: 'off' }
                : nextLevels.length === 1
                  ? {
                      scopeKey: g.scopeKey,
                      modelKey: g.modelKey,
                      isCustom: g.isCustom,
                      thinkingMode: 'fixed',
                      fixedEffort: nextLevels[0],
                    }
                  : {
                      scopeKey: g.scopeKey,
                      modelKey: g.modelKey,
                      isCustom: g.isCustom,
                      thinkingMode: 'multi',
                      thinkingLevels: nextLevels,
                    };
            try {
              const res = await callTool('bifrost_update_model_thinking', payload);
              applyDashboard(res?.dashboard);
              showToast('已更新思考档位', 'ok');
            } catch (err) {
              showToast(`更新思考档位失败：${err.message}`, 'err');
            }
          });
          lvRow.append(chip);
        }
        card.append(lvRow);
      }

      // Native Orchestrator / Executor roles
      const roleRow = el('div', 'bf-row');
      roleRow.append(el('span', 'bf-muted', '原生角色：'));
      for (const [roleKey, roleLabel] of [
        ['orchestrator', 'Orchestrator'],
        ['executor', 'Executor'],
      ]) {
        const lbl = el('label', 'bf-check');
        const chk = el('input');
        chk.type = 'checkbox';
        chk.checked = g.nativeRoles.has(roleKey);
        chk.addEventListener('change', async () => {
          const nextRoles = new Set(g.nativeRoles);
          if (chk.checked) nextRoles.add(roleKey);
          else nextRoles.delete(roleKey);
          try {
            const res = await callTool('bifrost_update_model_thinking', {
              scopeKey: g.scopeKey,
              modelKey: g.modelKey,
              isCustom: g.isCustom,
              nativeRoles: [...nextRoles],
            });
            applyDashboard(res?.dashboard);
            showToast('已更新原生角色设置', 'ok');
          } catch (err) {
            chk.checked = !chk.checked;
            showToast(`更新失败：${err.message}`, 'err');
          }
        });
        lbl.append(chk, el('span', '', roleLabel));
        roleRow.append(lbl);
      }
      card.append(roleRow);
      listWrap.append(card);
    }
  };

  const topBar = el('div', 'bf-row-between');
  const search = el('input', 'bf-input bf-grow');
  search.type = 'search';
  search.placeholder = '搜索已启用模型名称或 ID...';
  search.value = state.modelSearch;
  search.addEventListener('input', () => {
    state.modelSearch = search.value;
    renderList();
  });
  topBar.append(
    search,
    btn('重新加载配置', async () => {
      try {
        const res = await callTool('bifrost_reload_models');
        applyDashboard(res?.dashboard);
        showToast('已重新加载模型配置', 'ok');
      } catch (err) {
        showToast(`重载失败：${err.message}`, 'err');
      }
    }),
  );
  root.append(topBar, listWrap);
  renderList();
}

function renderProviders(root) {
  const providers = state.dashboard?.providers || [];
  const listWrap = el('div', 'bf-main');

  const topBar = el('div', 'bf-row-between');
  const search = el('input', 'bf-input bf-grow');
  search.type = 'search';
  search.placeholder = '搜索服务商预设或自定义节点...';
  search.value = state.providerSearch;
  search.addEventListener('input', () => {
    state.providerSearch = search.value;
    renderProviderList();
  });
  topBar.append(
    search,
    btn(
      state.showAddCustom ? '收起表单' : '+ 添加自定义提供方',
      () => {
        state.showAddCustom = !state.showAddCustom;
        render();
      },
      'bf-btn bf-btn-primary',
    ),
  );
  root.append(topBar);

  if (state.showAddCustom) {
    const formCard = el('div', 'bf-card');
    formCard.append(el('div', 'bf-card-title', '新增自定义 OpenAI / Anthropic / Gemini 节点'));
    const nameIn = el('input', 'bf-input');
    nameIn.placeholder = '节点名称（例如：我的中转站）';
    const urlIn = el('input', 'bf-input');
    urlIn.placeholder = 'Base URL（例如：https://api.example.com/v1）';
    const modeSel = el('select', 'bf-select');
    for (const m of API_MODES) {
      const opt = el('option', '', m.label);
      opt.value = m.value;
      modeSel.append(opt);
    }
    const keyIn = el('input', 'bf-input');
    keyIn.type = 'password';
    keyIn.placeholder = 'API Key（留空则稍后配置）';
    formCard.append(nameIn, urlIn, modeSel, keyIn);
    formCard.append(
      btn(
        '保存节点',
        async () => {
          if (!nameIn.value.trim() || !urlIn.value.trim()) {
            showToast('请填写节点名称和 Base URL', 'err');
            return;
          }
          try {
            const res = await callTool('bifrost_save_custom_provider', {
              name: nameIn.value.trim(),
              baseUrl: urlIn.value.trim(),
              apiMode: modeSel.value,
              apiKey: keyIn.value.trim() || undefined,
            });
            state.showAddCustom = false;
            applyDashboard(res?.dashboard);
            showToast('已新增自定义提供方', 'ok');
          } catch (err) {
            showToast(`保存失败：${err.message}`, 'err');
          }
        },
        'bf-btn bf-btn-primary',
      ),
    );
    root.append(formCard);
  }

  const sorted = [...providers].sort((a, b) => {
    const sa = (a.isCustom ? 2 : 0) + (a.hasApiKey ? 1 : 0);
    const sb = (b.isCustom ? 2 : 0) + (b.hasApiKey ? 1 : 0);
    if (sa !== sb) return sb - sa;
    return String(a.name || a.scopeKey).localeCompare(String(b.name || b.scopeKey));
  });

  const renderProviderList = () => {
    listWrap.replaceChildren();
    const q = state.providerSearch.trim().toLowerCase();
    const list = q
      ? sorted.filter((p) => `${p.name || ''} ${p.scopeKey || ''} ${p.description || ''}`.toLowerCase().includes(q))
      : sorted;

    for (const p of list) {
      const labelName = p.name || p.scopeKey;
      const expanded = state.expandedProvider === p.scopeKey;
      const card = el('div', 'bf-card');
      const head = el('div', 'bf-card-head');
      const left = el('div', 'bf-row');
      left.append(el('strong', '', labelName));
      if (p.isCustom) left.append(el('span', 'bf-badge', '自定义'));
      if (p.baseUrl) left.append(el('span', 'bf-pill ok', `地址已配`));
      left.append(el('span', `bf-pill ${p.hasApiKey ? 'ok' : ''}`, p.hasApiKey ? `密钥已配 ${p.maskedKey || ''}`.trim() : '未配密钥'));
      head.append(left);
      head.append(
        btn(expanded ? '收起' : '配置', () => {
          state.expandedProvider = expanded ? null : p.scopeKey;
          renderProviderList();
        }),
      );
      card.append(head);

      if (expanded) {
        const revealed = Boolean(state.revealedUrlByScope[p.scopeKey]);
        const privacyRow = el('div', 'bf-privacy-row');
        privacyRow.append(
          el('span', `bf-pill ${p.baseUrl ? 'ok' : ''}`, p.baseUrl ? `地址：${maskBaseUrl(p.baseUrl)}` : '地址：未配置'),
          el(
            'span',
            `bf-pill ${p.hasApiKey ? 'ok' : ''}`,
            p.hasApiKey ? `密钥：已保存（${p.maskedKey || '已脱敏'}）` : '密钥：未配置',
          ),
          btn(revealed ? '隐藏地址' : '显示/编辑地址', () => {
            state.revealedUrlByScope[p.scopeKey] = !revealed;
            renderProviderList();
          }),
        );
        card.append(privacyRow);

        const urlIn = el('input', 'bf-input bf-grow');
        urlIn.type = revealed ? 'text' : 'password';
        urlIn.placeholder = p.defaultBaseUrl ? `默认：${maskBaseUrl(p.defaultBaseUrl)}` : 'Base URL';
        urlIn.value = revealed ? p.baseUrl || '' : '';
        urlIn.hidden = !revealed;

        const modeSel = el('select', 'bf-select');
        for (const m of API_MODES) {
          const opt = el('option', '', m.label);
          opt.value = m.value;
          modeSel.append(opt);
        }
        if (p.apiMode) modeSel.value = p.apiMode;

        const keyIn = el('input', 'bf-input bf-grow');
        keyIn.type = 'password';
        keyIn.placeholder = p.hasApiKey
          ? `已保存（${p.maskedKey || '已脱敏'}），留空保持不变`
          : '输入 API Key（不会明文回显）';

        card.append(urlIn, modeSel, keyIn);
        const actRow = el('div', 'bf-row');
        actRow.append(
          btn(
            '保存凭据',
            async () => {
              try {
                const payload = {
                  scopeKey: p.scopeKey,
                  providerId: p.providerId,
                  isCustom: Boolean(p.isCustom),
                  apiMode: modeSel.value,
                  apiKey: keyIn.value.trim() || undefined,
                };
                if (revealed && urlIn.value.trim()) payload.baseUrl = urlIn.value.trim();
                const res = await callTool('bifrost_save_credentials', payload);
                state.usageReqSeq += 1;
                state.usageLoading = false;
                state.usageDirty = true;
                applyDashboard(res?.dashboard);
                showToast('已保存凭据', 'ok');
              } catch (err) {
                showToast(`保存失败：${err.message}`, 'err');
              }
            },
            'bf-btn bf-btn-primary',
          ),
          btn('探测模型', async () => {
            try {
              showToast('正在探测 /models ...', 'info', 0);
              const payload = {
                scopeKey: p.scopeKey,
                isCustom: Boolean(p.isCustom),
                apiMode: modeSel.value,
                apiKey: keyIn.value.trim() || undefined,
                forceRefresh: true,
              };
              if (revealed && urlIn.value.trim()) payload.baseUrl = urlIn.value.trim();
              const res = await callTool('bifrost_discover_models', payload);
              state.discoveredByScope[p.scopeKey] = res?.models || [];
              showToast(`探测完成：发现 ${(res?.models || []).length} 个模型`, 'ok');
              renderProviderList();
            } catch (err) {
              showToast(`探测失败：${err.message}`, 'err');
            }
          }),
        );
        if (p.hasApiKey) {
          actRow.append(
            btn(
              '清除密钥',
              () => {
                requestConfirm(`确认清除「${labelName}」已保存的 API Key？`, async () => {
                  try {
                    const res = await callTool('bifrost_save_credentials', {
                      scopeKey: p.scopeKey,
                      providerId: p.providerId,
                      isCustom: Boolean(p.isCustom),
                      clearApiKey: true,
                    });
                    state.usageReqSeq += 1;
                    state.usageLoading = false;
                    state.usageDirty = true;
                    applyDashboard(res?.dashboard);
                    showToast('已清除密钥', 'ok');
                  } catch (err) {
                    showToast(`清除失败：${err.message}`, 'err');
                  }
                });
              },
              'bf-btn bf-btn-danger',
            ),
          );
        }
        if (p.isCustom) {
          actRow.append(
            btn(
              '删除节点',
              () => {
                requestConfirm(`确认删除自定义提供方「${labelName}」？`, async () => {
                  try {
                    const res = await callTool('bifrost_delete_custom_provider', { scopeKey: p.scopeKey });
                    state.expandedProvider = null;
                    applyDashboard(res?.dashboard);
                    showToast('已删除节点', 'ok');
                  } catch (err) {
                    showToast(`删除失败：${err.message}`, 'err');
                  }
                });
              },
              'bf-btn bf-btn-danger',
            ),
          );
        }
        card.append(actRow);

        if (!p.isCustom && (p.providerId === 'xiaomi' || p.scopeKey === 'xiaomi')) {
          const cookieConfigured = isUsageCredentialConfigured('XIAOMI_MIMO_CONSOLE_COOKIE');
          card.append(el('div', 'bf-muted', '用量查询凭据（MiMo 用量接口不支持推理 API Key，需单独粘贴控制台 Cookie）：'));
          card.append(buildCredentialRow('XIAOMI_MIMO_CONSOLE_COOKIE', cookieConfigured, { localOnly: true }));
        }

        // Manual add model ID (for relays without /models)
        const manualRow = el('div', 'bf-row');
        const manualIn = el('input', 'bf-input bf-grow');
        manualIn.placeholder = '手动添加模型 ID（用于不支持 /models 探测的中转站）';
        manualRow.append(
          manualIn,
          btn('添加并启用', async () => {
            const id = manualIn.value.trim();
            if (!id) {
              showToast('请输入模型 ID', 'err');
              return;
            }
            try {
              const res = await callTool('bifrost_toggle_model', {
                scopeKey: p.scopeKey,
                modelId: id,
                enabled: true,
                isCustom: Boolean(p.isCustom),
              });
              applyDashboard(res?.dashboard);
              showToast(`已添加并启用 ${id}`, 'ok');
            } catch (err) {
              showToast(`添加失败：${err.message}`, 'err');
            }
          }),
        );
        card.append(manualRow);

        const discovered = state.discoveredByScope[p.scopeKey] ?? p.cachedModels ?? [];
        if (discovered.length) {
          const enabledIds = new Set(
            (state.dashboard?.models || [])
              .filter((m) => (m.scopeKey || m.provider) === p.scopeKey)
              .map((m) => m.modelKey || m.externalModelName),
          );
          const discWrap = el('div', 'bf-model-disc-list');
          const renderDiscItems = () => {
            discWrap.replaceChildren();
            const dq = String(state.discSearchByScope[p.scopeKey] || '').trim().toLowerCase();
            const filteredDisc = dq
              ? discovered.filter((dm) => `${dm.id || ''} ${dm.displayName || ''}`.toLowerCase().includes(dq))
              : discovered;
            for (const dm of filteredDisc.slice(0, 120)) {
              const item = el('div', 'bf-model-disc-item');
              const id = dm.id || dm.modelId || dm.name;
              item.append(el('span', '', dm.displayName && dm.displayName !== id ? `${dm.displayName} (${id})` : id));
              const isOn = enabledIds.has(id);
              item.append(
                btn(
                  isOn ? '已启用' : '启用',
                  async () => {
                    try {
                      const res = await callTool('bifrost_toggle_model', {
                        scopeKey: p.scopeKey,
                        modelId: id,
                        enabled: !isOn,
                        isCustom: Boolean(p.isCustom),
                        displayName: dm.displayName,
                        supportsThinking: dm.supportsThinking,
                        supportsVision: dm.supportsVision,
                        thinkingLevels: dm.thinkingLevels,
                      });
                      applyDashboard(res?.dashboard);
                      showToast(isOn ? `已禁用 ${id}` : `已启用 ${id}`, 'ok');
                    } catch (err) {
                      showToast(`操作失败：${err.message}`, 'err');
                    }
                  },
                  isOn ? 'bf-btn bf-btn-danger' : 'bf-btn bf-btn-primary',
                ),
              );
              discWrap.append(item);
            }
          };
          if (discovered.length > 8) {
            const discSearch = el('input', 'bf-input');
            discSearch.type = 'search';
            discSearch.placeholder = `筛选已发现的 ${discovered.length} 个模型...`;
            discSearch.value = state.discSearchByScope[p.scopeKey] || '';
            discSearch.addEventListener('input', () => {
              state.discSearchByScope[p.scopeKey] = discSearch.value;
              renderDiscItems();
            });
            card.append(discSearch);
          }
          renderDiscItems();
          card.append(discWrap);
        }
      }
      listWrap.append(card);
    }
  };

  root.append(listWrap);
  renderProviderList();
}

function renderSubagents(root) {
  const d = state.dashboard;
  const STALE_PREFIX = '__stale__:';

  const officialFamilies = (d?.nativeSubagentModels || []).filter(
    (g) => g && g.familyKey && Array.isArray(g.levels) && g.levels.length > 0,
  );
  const customFamilyMap = new Map();
  const seen = new Set();
  for (const m of d?.models || []) {
    if (!m?.name || m.enabled === false || seen.has(m.name)) continue;
    seen.add(m.name);
    const rawDisplay = String(m.displayName || m.name).trim();
    const match = LEVEL_SUFFIX_RE.exec(rawDisplay);
    const familyLabel = String(m.baseDisplayName || (match ? match[1] : rawDisplay)).trim() || m.name;
    const scopePart = m.scopeKey || m.provider || '';
    const modelPart = m.modelKey || m.externalModelName || familyLabel;
    const familyKey = `custom:${scopePart}::${modelPart}`;
    const rawLevel = String(m.thinkingLevelVariant || m.reasoningEffort || (match ? match[2] : '') || '')
      .trim()
      .toLowerCase();
    const levelKey = LEVEL_ORDER.includes(rawLevel) ? rawLevel : 'default';
    if (!customFamilyMap.has(familyKey)) {
      customFamilyMap.set(familyKey, { familyKey, familyLabel, levels: [] });
    }
    customFamilyMap.get(familyKey).levels.push({
      value: m.name,
      levelKey,
      levelLabel: LEVEL_LABELS[levelKey] || '默认',
    });
  }
  const customFamilies = [...customFamilyMap.values()].map((g) => ({
    ...g,
    levels: [...g.levels].sort((a, b) => LEVEL_ORDER.indexOf(a.levelKey) - LEVEL_ORDER.indexOf(b.levelKey)),
  }));

  const familyByKey = new Map();
  const valueToFamily = new Map();
  for (const g of [...officialFamilies, ...customFamilies]) {
    familyByKey.set(g.familyKey, g);
    for (const lv of g.levels) valueToFamily.set(lv.value, { familyKey: g.familyKey, levelKey: lv.levelKey });
  }

  const card = el('div', 'bf-card');
  const head = el('div', 'bf-card-head');
  head.append(el('span', 'bf-card-title', '子代理按档位路由'));
  const statusEl = el('span', 'bf-pill', '加载中');
  head.append(statusEl);
  card.append(head);
  card.append(
    el(
      'p',
      'bf-muted',
      '为每个内置档位独立指定官方模型或自定义模型及思考档位；保存后对新派发的子代理立即生效。',
    ),
  );

  const savedTiers = d?.subagentRouting?.tiers || {};
  const rowHandles = [];
  let isBusy = false;

  const updateStatusBadge = (tiers) => {
    const n = TIER_DEFS.filter((t) => Boolean(tiers?.[t.key]?.model)).length;
    statusEl.textContent = n > 0 ? `已启用 ${n} 项接管` : '全部跟随原生';
    statusEl.className = `bf-pill ${n > 0 ? 'ok' : ''}`;
  };
  updateStatusBadge(savedTiers);

  const persist = async () => {
    const seq = ++state.subagentSaveSeq;
    const tiersPayload = {};
    for (const h of rowHandles) tiersPayload[h.key] = h.getRule();
    isBusy = true;
    for (const h of rowHandles) h.syncDisabled();
    statusEl.textContent = '保存中...';
    try {
      const res = await callTool('bifrost_save_subagent_routing', { tiers: tiersPayload });
      if (seq !== state.subagentSaveSeq) return;
      if (res?.dashboard) {
        state.dashboard = res.dashboard;
      } else if (res?.subagentRouting && state.dashboard) {
        state.dashboard.subagentRouting = res.subagentRouting;
      }
      const nextTiers = res?.subagentRouting?.tiers || tiersPayload;
      for (const h of rowHandles) h.pruneStale(nextTiers[h.key]?.model || '');
      updateStatusBadge(nextTiers);
      showToast('已保存子代理四档路由', 'ok');
    } catch (err) {
      if (seq !== state.subagentSaveSeq) return;
      showToast(`保存失败：${err.message}`, 'err');
      await refreshDashboard();
    } finally {
      if (seq === state.subagentSaveSeq) {
        isBusy = false;
        for (const h of rowHandles) h.syncDisabled();
      }
    }
  };

  for (const def of TIER_DEFS) {
    const cur = savedTiers[def.key] || { model: '', exemptBrowser: true };
    const row = el('div', 'bf-tier-row');
    const lblWrap = el('div', 'bf-tier-label');
    lblWrap.append(el('span', 'bf-tier-name', def.label), el('span', 'bf-tier-key', def.key));

    const famSel = el('select', 'bf-select bf-grow');
    const defOpt = el('option', '', '跟随 Antigravity 原生');
    defOpt.value = '';
    famSel.append(defOpt);
    if (officialFamilies.length) {
      const og = el('optgroup');
      og.label = '官方模型';
      for (const g of officialFamilies) {
        const opt = el('option', '', g.familyLabel);
        opt.value = g.familyKey;
        og.append(opt);
      }
      famSel.append(og);
    }
    if (customFamilies.length) {
      const cg = el('optgroup');
      cg.label = '自定义模型';
      for (const g of customFamilies) {
        const opt = el('option', '', g.familyLabel);
        opt.value = g.familyKey;
        cg.append(opt);
      }
      famSel.append(cg);
    }
    let staleOpt = null;
    if (cur.model && !valueToFamily.has(cur.model)) {
      staleOpt = el('option', '', `${cur.model}（当前未启用，自动回退原生）`);
      staleOpt.value = `${STALE_PREFIX}${cur.model}`;
      famSel.append(staleOpt);
    }

    const lvSel = el('select', 'bf-select');
    lvSel.style.minWidth = '96px';

    const brLabel = el('label', 'bf-check');
    const brChk = el('input');
    brChk.type = 'checkbox';
    brChk.checked = cur.exemptBrowser !== false;
    brLabel.append(brChk, el('span', '', '浏览器保持原生'));

    const handle = {
      key: def.key,
      syncDisabled() {
        const fk = famSel.value;
        const g = familyByKey.get(fk);
        famSel.disabled = isBusy;
        lvSel.disabled = isBusy || !g || g.levels.length <= 1;
        brChk.disabled = isBusy || !fk;
        brLabel.className = `bf-check ${brChk.disabled ? 'disabled' : ''}`;
      },
      populateLevels(fk, preferredLevel, exactVal) {
        lvSel.replaceChildren();
        const g = familyByKey.get(fk);
        if (!g || !g.levels.length) {
          const o = el('option', '', '默认');
          o.value = '';
          lvSel.append(o);
          lvSel.value = '';
          handle.syncDisabled();
          return;
        }
        for (const lv of g.levels) {
          const o = el('option', '', lv.levelLabel);
          o.value = lv.value;
          lvSel.append(o);
        }
        let target = exactVal ? g.levels.find((l) => l.value === exactVal) : null;
        if (!target && preferredLevel) target = g.levels.find((l) => l.levelKey === preferredLevel);
        if (!target) {
          target = g.levels.find((l) => l.levelKey === 'medium') || g.levels.find((l) => l.levelKey === 'high') || g.levels[0];
        }
        lvSel.value = target.value;
        handle.syncDisabled();
      },
      getRule() {
        const fk = famSel.value;
        const model = !fk ? '' : fk.startsWith(STALE_PREFIX) ? fk.slice(STALE_PREFIX.length) : lvSel.value || '';
        return { model, exemptBrowser: brChk.checked };
      },
      pruneStale(savedModel) {
        if (staleOpt && `${STALE_PREFIX}${savedModel}` !== staleOpt.value) {
          staleOpt.remove();
          staleOpt = null;
        }
      },
    };

    const mapped = cur.model ? valueToFamily.get(cur.model) : null;
    if (!cur.model) {
      famSel.value = '';
      handle.populateLevels('');
    } else if (mapped) {
      famSel.value = mapped.familyKey;
      handle.populateLevels(mapped.familyKey, mapped.levelKey, cur.model);
    } else {
      famSel.value = `${STALE_PREFIX}${cur.model}`;
      handle.populateLevels('');
    }

    famSel.addEventListener('change', () => {
      const prevLv = valueToFamily.get(lvSel.value)?.levelKey;
      handle.populateLevels(famSel.value, prevLv);
      handle.syncDisabled();
      void persist();
    });
    lvSel.addEventListener('change', () => void persist());
    brChk.addEventListener('change', () => void persist());

    row.append(lblWrap, famSel, lvSel, brLabel);
    card.append(row);
    rowHandles.push(handle);
  }

  card.append(
    el(
      'p',
      'bf-muted',
      '提示：浏览器子代理需要识别网页截图，接管模型不支持看图时建议保持勾选；选择「跟随 Antigravity 原生」后，对应行的「浏览器保持原生」会自动禁用。',
    ),
  );
  root.append(card);
}

function formatCountdown(targetMs) {
  if (!Number.isFinite(targetMs)) return '';
  const diff = targetMs - Date.now();
  if (diff <= 0) return '即将重置';
  const totalMinutes = Math.floor(diff / 60_000);
  if (totalMinutes < 60) return `${Math.max(1, totalMinutes)} 分钟后`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours < 24) return mins > 0 ? `${hours} 小时 ${mins} 分后` : `${hours} 小时后`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days} 天 ${remHours} 小时后` : `${days} 天后`;
}

function formatClockTime(epochMs) {
  if (!Number.isFinite(epochMs)) return '';
  try {
    return new Date(epochMs).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

function formatAmount(amount, unit) {
  if (!Number.isFinite(amount)) return '-';
  const formatted = Math.abs(amount) >= 1000 ? amount.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) : amount.toFixed(2);
  if (unit === 'CNY') return `¥${formatted}`;
  if (unit === 'USD') return `$${formatted}`;
  return `${formatted} ${unit || ''}`.trim();
}

function formatCount(value, unit) {
  if (!Number.isFinite(value)) return '';
  if (unit === 'USD') return `$${value.toFixed(2)}`;
  if (unit === 'credit' && value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (unit === 'credit' && value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (unit === 'credit' && value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function levelClassForRemaining(remainingPercent) {
  if (remainingPercent < 15) return 'err';
  if (remainingPercent < 40) return 'warn';
  return 'ok';
}

function stopUsageAutoRefresh() {
  if (state.usageRefreshTimer) {
    clearInterval(state.usageRefreshTimer);
    state.usageRefreshTimer = null;
  }
}

function startUsageAutoRefresh(intervalMs) {
  stopUsageAutoRefresh();
  const safeMs = Math.max(MIN_USAGE_REFRESH_MS, Number(intervalMs) || MIN_USAGE_REFRESH_MS);
  state.usageRefreshTimer = setInterval(() => {
    if (state.activeTab === 'usage' && !state.usageLoading) {
      void loadUsage(false);
    }
  }, safeMs);
}

async function loadUsage(force = false) {
  if (state.usageLoading) return;
  const seq = (state.usageReqSeq += 1);
  state.usageLoading = true;
  state.usageError = '';
  if (state.activeTab === 'usage') render();
  try {
    const data = await callTool('bifrost_get_usage', { force });
    if (seq !== state.usageReqSeq) return;
    state.usage = data;
    state.usageDirty = false;
    if (state.activeTab === 'usage') {
      startUsageAutoRefresh(data?.refreshIntervalMs);
    }
    if (force) showToast('已刷新 API 用量与余额', 'ok', 2000);
  } catch (err) {
    if (seq !== state.usageReqSeq) return;
    state.usageError = err.message || String(err);
    if (force) showToast(`刷新用量失败：${state.usageError}`, 'err');
  } finally {
    if (seq === state.usageReqSeq) {
      state.usageLoading = false;
      if (state.activeTab === 'usage') render();
    }
  }
}

const CREDENTIAL_LABELS = {
  XIAOMI_MIMO_CONSOLE_COOKIE: '小米 MiMo 控制台 Cookie（约 24 小时有效）',
};

function isUsageCredentialConfigured(keyName) {
  const providers = state.usage?.providers;
  if (Array.isArray(providers)) {
    const owner = providers.find((p) => p.editableCredentialKey === keyName);
    if (owner) return owner.status !== 'unconfigured';
  }
  return Boolean(state.dashboard?.usageCredentialStates?.[keyName]);
}

function setUsageCredentialState(keyName, configured) {
  if (state.dashboard) {
    state.dashboard.usageCredentialStates = {
      ...(state.dashboard.usageCredentialStates || {}),
      [keyName]: Boolean(configured),
    };
  }
}

function buildCredentialRow(keyName, configured, options = {}) {
  const localOnly = Boolean(options.localOnly);
  const busy = state.usageCredBusyKey === keyName;
  const wrap = el('div', 'bf-usage-limit');
  wrap.append(
    el('div', 'bf-usage-sub', `${CREDENTIAL_LABELS[keyName] || keyName} · ${configured ? '已配置' : '未配置'}`),
  );
  const rerender = () => {
    if (localOnly && wrap.parentNode) {
      wrap.replaceWith(buildCredentialRow(keyName, isUsageCredentialConfigured(keyName), { localOnly: true }));
    } else {
      render();
    }
  };
  const row = el('div', 'bf-usage-cred-row');
  const input = el('input', 'bf-input bf-grow');
  input.type = 'password';
  input.autocomplete = 'off';
  input.disabled = busy;
  input.value = state.usageDraftByKey[keyName] || '';
  input.placeholder = `粘贴新的 ${keyName}...`;
  input.addEventListener('input', () => {
    state.usageDraftByKey[keyName] = input.value;
  });
  const saveBtn = btn(busy ? '处理中...' : '保存', async () => {
    const val = input.value.trim();
    if (!val) {
      showToast('请先输入凭据内容', 'err', 2200);
      return;
    }
    state.usageCredBusyKey = keyName;
    rerender();
    try {
      const seq = (state.usageReqSeq += 1);
      const res = await callTool('bifrost_save_usage_credential', { key: keyName, value: val });
      delete state.usageDraftByKey[keyName];
      setUsageCredentialState(keyName, Boolean(res?.configured ?? true));
      if (seq === state.usageReqSeq && res?.snapshot) state.usage = res.snapshot;
      showToast(`已保存 ${keyName}`, 'ok', 2500);
    } catch (err) {
      showToast(`保存失败：${err.message}`, 'err');
    } finally {
      state.usageCredBusyKey = '';
      rerender();
    }
  }, 'bf-btn bf-btn-primary', busy);
  const clearBtn = btn('清除', () => {
    if (state.usageCredBusyKey) return;
    requestConfirm(`确定清除 .env 中的 ${keyName} 吗？`, async () => {
      state.usageCredBusyKey = keyName;
      rerender();
      try {
        const seq = (state.usageReqSeq += 1);
        const res = await callTool('bifrost_save_usage_credential', { key: keyName, clear: true });
        delete state.usageDraftByKey[keyName];
        setUsageCredentialState(keyName, false);
        if (seq === state.usageReqSeq && res?.snapshot) state.usage = res.snapshot;
        showToast(`已清除 ${keyName}`, 'ok', 2500);
      } catch (err) {
        showToast(`清除失败：${err.message}`, 'err');
      } finally {
        state.usageCredBusyKey = '';
        rerender();
      }
    });
  }, 'bf-btn bf-btn-danger', !configured || busy);
  row.append(input, saveBtn, clearBtn);
  wrap.append(row);
  return wrap;
}

function renderUsageCard(provider) {
  const card = el('div', `bf-usage-card${provider.status === 'unconfigured' ? ' unconfigured' : ''}`);
  const head = el('div', 'bf-usage-head');
  head.append(el('span', 'bf-usage-title', provider.title));
  const badges = el('div', 'bf-usage-badges');
  if (Array.isArray(provider.subscriptions)) {
    for (const sub of provider.subscriptions) {
      const label = sub.status === 'expired' ? `${sub.type} (已过期)` : sub.type;
      badges.append(el('span', `bf-pill${sub.status === 'expired' ? ' err' : ' ok'}`, label));
    }
  }
  if (provider.stale) {
    const stalePill = el('span', 'bf-pill warn', '缓存数据');
    stalePill.title = provider.error?.message || '本次刷新失败，保留上次成功数据';
    badges.append(stalePill);
  } else if (provider.status === 'unconfigured') {
    badges.append(el('span', 'bf-pill', '未配置'));
  } else if (provider.status === 'error') {
    badges.append(el('span', 'bf-pill err', provider.error?.code === 'sessionExpired' ? 'Cookie 已过期' : '读取失败'));
  }
  head.append(badges);
  card.append(head);

  if (Array.isArray(provider.subscriptions)) {
    for (const sub of provider.subscriptions) {
      if (Number.isFinite(sub.expiresAt)) {
        card.append(el('div', 'bf-usage-sub', `套餐到期：${new Date(sub.expiresAt).toLocaleDateString('zh-CN')}（${formatCountdown(sub.expiresAt)}）`));
      }
    }
  }

  if (Array.isArray(provider.balances) && provider.balances.length > 0) {
    for (const bal of provider.balances) {
      const row = el('div', 'bf-usage-kv');
      row.append(
        el('span', 'bf-usage-kv-label', bal.label),
        el('span', `bf-usage-kv-val${bal.kind === 'total' ? ' primary' : ''}`, formatAmount(bal.amount, bal.unit)),
      );
      card.append(row);
    }
  }

  if (Array.isArray(provider.limits) && provider.limits.length > 0) {
    for (const lim of provider.limits) {
      const box = el('div', 'bf-usage-limit');
      const hasRem = Number.isFinite(lim.remainingPercent)
        ? true
        : Number.isFinite(lim.usedPercent);
      const rem = Number.isFinite(lim.remainingPercent)
        ? lim.remainingPercent
        : hasRem
          ? 100 - lim.usedPercent
          : 0;
      const cls = hasRem ? levelClassForRemaining(rem) : '';
      const top = el('div', 'bf-usage-limit-top');
      top.append(
        el('span', '', lim.label),
        el('span', `bf-usage-limit-val ${cls}`, hasRem ? `剩 ${rem.toFixed(rem % 1 === 0 ? 0 : 1)}%` : '-'),
      );
      const bar = el('div', 'bf-usage-bar');
      const fill = el('div', `bf-usage-bar-fill ${cls}`);
      fill.style.width = hasRem ? `${Math.max(0, Math.min(100, rem))}%` : '0%';
      bar.append(fill);
      box.append(top, bar);

      const subParts = [];
      if (Number.isFinite(lim.used) && Number.isFinite(lim.limit)) {
        subParts.push(`已用 ${formatCount(lim.used, lim.unit)} / ${formatCount(lim.limit, lim.unit)}`);
      }
      if (Number.isFinite(lim.resetsAt)) {
        subParts.push(`重置：${formatCountdown(lim.resetsAt)}`);
      }
      if (subParts.length > 0) {
        const sub = el('div', 'bf-usage-sub');
        for (const text of subParts) sub.append(el('span', '', text));
        box.append(sub);
      }

      if (Array.isArray(lim.details) && lim.details.length > 0) {
        const detailKey = `${provider.id}:${lim.key}`;
        const expanded = Boolean(state.usageExpandedDetails[detailKey]);
        const toggleBtn = btn(expanded ? '收起明细' : `查看明细 (${lim.details.length})`, () => {
          state.usageExpandedDetails[detailKey] = !expanded;
          render();
        }, 'bf-chip');
        box.append(toggleBtn);
        if (expanded) {
          const list = el('div', 'bf-usage-details');
          for (const d of lim.details) {
            const dRow = el('div', 'bf-row-between');
            const valText = Number.isFinite(d.limit)
              ? `${formatCount(d.used, d.unit)} / ${formatCount(d.limit, d.unit)}`
              : formatCount(d.used, d.unit);
            dRow.append(el('span', '', d.label), el('span', '', valText));
            list.append(dRow);
          }
          box.append(list);
        }
      }
      card.append(box);
    }
  }

  if (Array.isArray(provider.billing) && provider.billing.length > 0) {
    for (const bill of provider.billing) {
      const cur = bill.current;
      if (!cur) continue;
      const isDiscount = Number.isFinite(cur.multiplier) && cur.multiplier < 1;
      const endText = Number.isFinite(cur.endsAt) ? ` · ${formatCountdown(cur.endsAt)}切换` : '';
      card.append(el('span', `bf-usage-billing${isDiscount ? ' discount' : ''}`, `${cur.label}${endText}`));
    }
  }

  if (provider.status === 'unconfigured') {
    card.append(el('p', 'bf-muted', provider.credentialHint || `请在 .env 中配置 ${provider.credentialRef || 'API Key'}`));
    if (provider.editableCredentialKey) {
      card.append(buildCredentialRow(provider.editableCredentialKey, false));
    }
  } else if (provider.status === 'error') {
    card.append(el('div', 'bf-usage-err', provider.error?.message || '读取失败'));
    if (provider.editableCredentialKey && provider.error?.code === 'sessionExpired') {
      card.append(buildCredentialRow(provider.editableCredentialKey, true));
    }
  }
  if (provider.stale && provider.error?.message) {
    card.append(el('div', 'bf-usage-sub', `上次刷新失败：${provider.error.message}`));
  }

  return card;
}

function renderUsage(root) {
  const toolbarCard = el('div', 'bf-card');
  const toolbar = el('div', 'bf-usage-toolbar');
  const meta = el('div', 'bf-usage-meta');
  const updatedText = state.usage?.generatedAt
    ? `更新于 ${formatClockTime(state.usage.generatedAt)}`
    : state.usageLoading
      ? '正在读取...'
      : '尚未加载';
  const intervalMin = Math.max(5, Math.round((state.usage?.refreshIntervalMs || MIN_USAGE_REFRESH_MS) / 60_000));
  meta.append(el('span', '', updatedText), el('span', '', `· 每 ${intervalMin} 分钟自动刷新`));
  const actions = el('div', 'bf-row');
  actions.append(
    btn(state.usageSettingsOpen ? '收起设置' : '显示与凭据', () => {
      state.usageSettingsOpen = !state.usageSettingsOpen;
      render();
    }),
    btn(state.usageLoading ? '刷新中...' : '强制刷新', () => void loadUsage(true), 'bf-btn bf-btn-primary', state.usageLoading),
  );
  toolbar.append(meta, actions);
  toolbarCard.append(toolbar);

  const providers = Array.isArray(state.usage?.providers) ? state.usage.providers : [];
  if (state.usageSettingsOpen) {
    const checkSection = el('div', 'bf-usage-checks');
    for (const p of providers) {
      const label = el('label', 'bf-check');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = !state.usageHiddenIds.has(p.id);
      cb.addEventListener('change', () => {
        if (cb.checked) state.usageHiddenIds.delete(p.id);
        else state.usageHiddenIds.add(p.id);
        saveUsageHiddenSet(state.usageHiddenIds);
        render();
      });
      label.append(cb, el('span', '', p.title));
      checkSection.append(label);
    }
    toolbarCard.append(el('div', 'bf-muted', '显示开关（保存在本地面板偏好）'), checkSection);

    const editableKeys = Array.isArray(state.usage?.editableCredentialKeys)
      ? state.usage.editableCredentialKeys
      : ['XIAOMI_MIMO_CONSOLE_COOKIE'];
    toolbarCard.append(el('div', 'bf-muted', '独立凭据配置（写入 ~/.gemini/antigravity/.env，保存后立即清空输入框）'));
    for (const keyName of editableKeys) {
      const owner = providers.find((p) => p.editableCredentialKey === keyName);
      const configured = Boolean(owner && owner.status !== 'unconfigured');
      toolbarCard.append(buildCredentialRow(keyName, configured));
    }
  }
  root.append(toolbarCard);

  if (state.usageError && !state.usage) {
    root.append(el('div', 'bf-card', state.usageError));
    return;
  }
  if (!state.usage) {
    root.append(el('div', 'bf-loading', '正在查询各 API 提供方的用量与余额...'));
    return;
  }

  const visible = providers.filter((p) => !state.usageHiddenIds.has(p.id));
  if (visible.length === 0) {
    root.append(el('div', 'bf-empty', '当前所有提供方均已隐藏，可在「显示与凭据」中重新勾选。'));
    return;
  }

  const configured = visible.filter((p) => p.status !== 'unconfigured');
  const unconfigured = visible.filter((p) => p.status === 'unconfigured');
  const grid = el('div', 'bf-usage-grid');
  for (const p of [...configured, ...unconfigured]) {
    grid.append(renderUsageCard(p));
  }
  root.append(grid);
}

function render() {
  const main = document.getElementById('bf-main');
  if (!main) return;
  main.replaceChildren();
  if (!state.dashboard && state.activeTab !== 'usage') {
    main.append(el('div', 'bf-loading', '正在加载 AGY Bifrost 数据...'));
    return;
  }
  for (const tabBtn of document.querySelectorAll('.bf-tab')) {
    tabBtn.classList.toggle('active', tabBtn.dataset.tab === state.activeTab);
  }
  if (state.activeTab === 'overview') renderOverview(main);
  else if (state.activeTab === 'models') renderModels(main);
  else if (state.activeTab === 'providers') renderProviders(main);
  else if (state.activeTab === 'subagents') renderSubagents(main);
  else if (state.activeTab === 'usage') renderUsage(main);
}

function bindStaticEvents() {
  for (const tabBtn of document.querySelectorAll('.bf-tab')) {
    tabBtn.addEventListener('click', () => {
      hideConfirm();
      const nextTab = tabBtn.dataset.tab || 'overview';
      state.activeTab = nextTab;
      if (nextTab === 'usage') {
        if ((!state.usage || state.usageDirty) && !state.usageLoading) {
          void loadUsage(state.usageDirty);
        } else {
          startUsageAutoRefresh(state.usage?.refreshIntervalMs);
        }
      } else {
        stopUsageAutoRefresh();
      }
      render();
    });
  }
  document.getElementById('bf-btn-refresh')?.addEventListener('click', () => {
    void refreshDashboard(true);
    if (state.activeTab === 'usage') void loadUsage(true);
  });
  document.getElementById('bf-btn-folder')?.addEventListener('click', async () => {
    const folderBtn = document.getElementById('bf-btn-folder');
    if (folderBtn) folderBtn.disabled = true;
    try {
      const res = await callTool('bifrost_open_config_folder');
      showToast(res?.path ? `已打开配置目录：${res.path}` : '已打开配置目录', 'ok', 2500);
    } catch (err) {
      showToast(`打开失败：${err.message}`, 'err');
    } finally {
      if (folderBtn) folderBtn.disabled = false;
    }
  });
  document.getElementById('bf-confirm-cancel')?.addEventListener('click', hideConfirm);
  document.getElementById('bf-confirm-ok')?.addEventListener('click', () => {
    const fn = state.confirmAction;
    hideConfirm();
    if (fn) void fn();
  });
}

// Register handlers BEFORE connect() so no notification is missed.
app.ontoolresult = (result) => {
  const sc = result?.structuredContent;
  if (sc && (Array.isArray(sc.models) || 'patchStatus' in sc)) {
    applyDashboard(sc);
  }
};
app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function boot() {
  bindStaticEvents();
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (!state.dashboard) {
    await refreshDashboard();
  }
}

void boot();
