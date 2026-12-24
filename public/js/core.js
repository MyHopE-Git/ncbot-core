window.NCBotCore = (() => {
  const state = {
    targets: [],
    scripts: {},
    runningKeys: [],
    portActivities: {},
    workflowStatus: { running: false, phase: 'idle', cycle: 0, currentGroup: null },
    activeTab: '1'
  };

  const tabModules = new Map();
  const stateListeners = new Set();

  const logBox = document.getElementById('logBox');
  const logTabBar = document.getElementById('logTabBar');
  const logEntries = [];
  const logCounts = new Map();
  const MAX_LOG_ENTRIES = 2500;
  let activeLogFilter = 'ALL';
  const globalStatusBadge = document.getElementById('globalStatusBadge');
  const globalScriptSelect = document.getElementById('globalScriptSelect');
  const workflowTopStatus = document.getElementById('workflowTopStatus');
  const workflowTopStatusText = document.getElementById('workflowTopStatusText');

  function nowTime() {
    return new Date().toLocaleTimeString('th-TH', { hour12: false });
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }

  function getLogTargets() {
    return state.targets
      .map((target) => {
        const rawHost = String(target.host || '127.0.0.1').trim().toLowerCase();
        const host = rawHost === 'localhost' ? '127.0.0.1' : rawHost;
        return {
          key: `${host}:${Number(target.port)}`,
          label: String(target.name || `Port ${target.port}`),
          port: Number(target.port)
        };
      })
      .filter((target, index, list) => Number.isInteger(target.port)
        && list.findIndex((item) => item.key === target.key) === index)
      .sort((a, b) => a.port - b.port);
  }

  function renderLogTabs() {
    if (!logTabBar) return;
    const targets = getLogTargets();
    if (activeLogFilter !== 'ALL' && !targets.some((item) => item.key === activeLogFilter)) {
      activeLogFilter = 'ALL';
    }
    const tabs = [{ key: 'ALL', label: 'Log รวม' }, ...targets.map((item) => ({
      key: item.key,
      label: `Port ${item.port}`
    }))];
    logTabBar.innerHTML = '';
    for (const tab of tabs) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `log-tab-btn${activeLogFilter === tab.key ? ' active' : ''}`;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(activeLogFilter === tab.key));
      button.textContent = tab.label;
      const count = tab.key === 'ALL' ? logEntries.length : (logCounts.get(tab.key) || 0);
      const countNode = document.createElement('span');
      countNode.className = 'log-tab-count';
      countNode.textContent = String(count);
      button.appendChild(countNode);
      button.addEventListener('click', () => {
        activeLogFilter = tab.key;
        renderLogTabs();
        renderLogEntries();
      });
      logTabBar.appendChild(button);
    }
  }

  function renderLogEntries() {
    if (!logBox) return;
    const visible = activeLogFilter === 'ALL'
      ? logEntries
      : logEntries.filter((entry) => entry.target === activeLogFilter);
    const fragment = document.createDocumentFragment();
    for (const entry of visible.slice(-MAX_LOG_ENTRIES)) {
      const div = document.createElement('div');
      div.className = `log-${entry.level || 'info'}`;
      div.textContent = `[${entry.time}] [${entry.target}] ${entry.message}`;
      fragment.appendChild(div);
    }
    logBox.replaceChildren(fragment);
    logBox.scrollTop = logBox.scrollHeight;
  }

  function appendLog({ time, target, level, message }) {
    const entry = {
      time: time || nowTime(),
      target: String(target || 'SYSTEM'),
      level: level || 'info',
      message: String(message ?? '')
    };
    logEntries.push(entry);
    logCounts.set(entry.target, (logCounts.get(entry.target) || 0) + 1);
    if (logEntries.length > MAX_LOG_ENTRIES) {
      const removed = logEntries.splice(0, logEntries.length - MAX_LOG_ENTRIES);
      for (const oldEntry of removed) {
        const nextCount = Math.max(0, (logCounts.get(oldEntry.target) || 0) - 1);
        if (nextCount) logCounts.set(oldEntry.target, nextCount);
        else logCounts.delete(oldEntry.target);
      }
    }
    renderLogTabs();
    if (activeLogFilter === 'ALL' || activeLogFilter === entry.target) {
      const div = document.createElement('div');
      div.className = `log-${entry.level}`;
      div.textContent = `[${entry.time}] [${entry.target}] ${entry.message}`;
      logBox?.appendChild(div);
      while (logBox && logBox.childElementCount > MAX_LOG_ENTRIES) logBox.firstElementChild?.remove();
      if (logBox) logBox.scrollTop = logBox.scrollHeight;
    }
  }

  function formatWorkflowCountdown(totalSeconds) {
    const safeSeconds = Math.max(0, Math.ceil(Number(totalSeconds) || 0));
    const hours = Math.floor(safeSeconds / 3600);
    const minutes = Math.floor((safeSeconds % 3600) / 60);
    const seconds = safeSeconds % 60;
    return hours > 0
      ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
      : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  function renderWorkflowTopStatus() {
    if (!workflowTopStatus || !workflowTopStatusText) return;
    const status = state.workflowStatus || {};
    workflowTopStatus.classList.remove('active', 'waiting', 'stopping', 'idle');

    if (!status.running) {
      workflowTopStatus.classList.add('idle');
      workflowTopStatusText.textContent = 'ใช้งาน: หยุด';
      workflowTopStatus.title = 'Workflow Scheduler หยุดทำงาน';
      return;
    }

    if (status.phase === 'waiting') {
      const deadline = status.nextRunAt == null ? NaN : Number(status.nextRunAt);
      const remaining = Number.isFinite(deadline)
        ? Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
        : Math.max(0, Number(status.nextRunInSeconds) || 0);
      const countdown = formatWorkflowCountdown(remaining);
      workflowTopStatus.classList.add('waiting');
      workflowTopStatusText.textContent = `พักงาน: ${countdown}`;
      workflowTopStatus.title = `พักระหว่างรอบ เหลือเวลา ${countdown}`;
      return;
    }

    if (status.phase === 'stopping') {
      workflowTopStatus.classList.add('stopping');
      workflowTopStatusText.textContent = 'ใช้งาน: กำลังหยุด';
      workflowTopStatus.title = 'กำลังหยุด Workflow';
      return;
    }

    workflowTopStatus.classList.add('active');
    const cycle = Number(status.cycle) || 1;
    const group = status.currentGroup ? ` · ${status.currentGroup}` : '';
    workflowTopStatusText.textContent = `ใช้งาน: รอบ ${cycle}${group}`;
    workflowTopStatus.title = `Workflow กำลังทำงาน รอบ ${cycle}${group}`;
  }

  function renderGlobalStatus() {
    renderWorkflowTopStatus();
    if (!globalStatusBadge) return;
    const activeCount = state.targets.filter((t) => t.enabled !== false).length;
    const pausedCount = state.targets.length - activeCount;

    if (state.workflowStatus?.running) {
      globalStatusBadge.textContent = `Workflow รอบ ${state.workflowStatus.cycle || 0}`;
      globalStatusBadge.className = 'badge active';
    } else if (state.runningKeys.length > 0) {
      globalStatusBadge.textContent = `Running (${state.runningKeys.length})`;
      globalStatusBadge.className = 'badge active';
    } else {
      globalStatusBadge.textContent = `ใช้งาน: ${activeCount} / พักงาน: ${pausedCount}`;
      globalStatusBadge.className = 'badge';
    }
  }

  function notifyStateChanged() {
    renderGlobalStatus();
    renderLogTabs();
    for (const fn of stateListeners) {
      try {
        fn({
          targets: [...state.targets],
          scripts: { ...state.scripts },
          runningKeys: [...state.runningKeys],
          portActivities: { ...state.portActivities },
          workflowStatus: { ...state.workflowStatus }
        });
      } catch (err) {
        appendLog({ target: 'UI-MODULE', level: 'error', message: `โมดูลอัปเดตสถานะผิดพลาด: ${err.message}` });
      }
    }
  }

  async function syncFromServer() {
    try {
      const res = await fetch('/api/state', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status} (${res.statusText})`);
      const data = await res.json();

      state.targets = Array.isArray(data.targets) ? data.targets : [];
      state.runningKeys = Array.isArray(data.running) ? data.running : [];
      state.portActivities = data.portActivities && typeof data.portActivities === 'object' ? data.portActivities : {};
      state.scripts = data.scripts && typeof data.scripts === 'object' ? data.scripts : {};

      if (globalScriptSelect) {
        const prevScript = globalScriptSelect.value;
        globalScriptSelect.innerHTML = '';
        for (const name of Object.keys(state.scripts)) {
          const opt = document.createElement('option');
          opt.value = name;
          opt.textContent = `Script: ${name}`;
          globalScriptSelect.appendChild(opt);
        }
        if (prevScript && state.scripts[prevScript]) {
          globalScriptSelect.value = prevScript;
        }
      }

      notifyStateChanged();
    } catch (err) {
      notifyStateChanged();
      appendLog({ target: 'SYNC', level: 'error', message: `ดึงข้อมูลจากเซิร์ฟเวอร์ไม่ได้: ${err.message}` });
    }
  }

  async function startTargetByKey(key, customScriptName) {
    const scriptName = customScriptName || (globalScriptSelect && globalScriptSelect.value) || 'sample_flow';
    try {
      const res = await fetch('/api/control/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetKey: key, scriptName })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        appendLog({ target: key, level: 'error', message: data.error || 'สั่งงานไม่สำเร็จ' });
        await syncFromServer();
        return { ok: false, error: data.error || 'สั่งงานไม่สำเร็จ' };
      }
      appendLog({ target: key, level: 'success', message: `ส่งคำสั่งเริ่ม Script "${scriptName}" แล้ว` });
      await syncFromServer();
      return { ok: true, data };
    } catch (err) {
      appendLog({ target: key, level: 'error', message: `สั่ง Start ผิดพลาด: ${err.message}` });
      await syncFromServer();
      return { ok: false, error: err.message };
    }
  }

  async function stopTargetByKey(key) {
    try {
      const res = await fetch('/api/control/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetKey: key })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        appendLog({ target: key, level: 'error', message: data.error || 'หยุดงานไม่สำเร็จ' });
        await syncFromServer();
        return { ok: false, error: data.error || 'หยุดงานไม่สำเร็จ' };
      }
      appendLog({ target: key, level: 'warn', message: 'ส่งคำสั่งหยุดเฉพาะ Port แล้ว' });
      await syncFromServer();
      return { ok: true, data };
    } catch (err) {
      appendLog({ target: key, level: 'error', message: `สั่ง Stop ผิดพลาด: ${err.message}` });
      await syncFromServer();
      return { ok: false, error: err.message };
    }
  }

  function registerTab(tabId, handlers) {
    tabModules.set(String(tabId), handlers || {});
    if (typeof handlers?.init === 'function') {
      try {
        handlers.init();
      } catch (err) {
        appendLog({ target: `TAB-${tabId}`, level: 'error', message: `โหลดแท็บ ${tabId} ผิดพลาด: ${err.message}` });
      }
    }
  }

  function switchTab(tabId) {
    const id = String(tabId);
    state.activeTab = id;
    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === id);
    });
    document.querySelectorAll('.page-view').forEach((p) => {
      p.style.display = p.id === `page-${id}` ? '' : 'none';
    });

    const mod = tabModules.get(id);
    if (typeof mod?.onActivate === 'function') {
      try {
        mod.onActivate();
      } catch (err) {
        appendLog({ target: `TAB-${id}`, level: 'error', message: `เปิดแท็บ ${id} ผิดพลาด: ${err.message}` });
      }
    }
  }

  function initGlobalEvents() {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    document.getElementById('btnGlobalStart')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const scriptName = String(globalScriptSelect?.value || '').trim();
      const activeTargets = state.targets.filter((target) => target.enabled !== false);
      const pausedCount = state.targets.length - activeTargets.length;

      if (!scriptName) {
        appendLog({ target: 'START-ALL', level: 'error', message: 'กรุณาเลือกสคริปต์จากรายการด้านบนก่อนเริ่มทำงาน' });
        return;
      }
      if (!activeTargets.length) {
        appendLog({ target: 'START-ALL', level: 'error', message: 'ไม่มี Port ที่เปิดใช้งานสำหรับเริ่มสคริปต์' });
        return;
      }

      if (button) button.disabled = true;
      appendLog({
        target: 'START-ALL',
        level: 'info',
        message: `กำลังเริ่มสคริปต์ "${scriptName}" พร้อมกัน ${activeTargets.length} Port${pausedCount ? ` | ข้าม Port พักงาน ${pausedCount} จอ` : ''}`
      });

      try {
        const res = await fetch('/api/control/start-all', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scriptName })
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok || !data.ok) {
          appendLog({ target: 'START-ALL', level: 'error', message: data.error || 'เริ่มสคริปต์ทุกจอไม่สำเร็จ' });
        } else {
          appendLog({
            target: 'START-ALL',
            level: 'success',
            message: `ส่งเริ่มสคริปต์ "${data.scriptName || scriptName}" แล้ว ${data.started?.length || 0} Port พร้อมกัน`
          });
        }

        for (const item of data.skipped || []) {
          appendLog({ target: item.key, level: 'warn', message: item.reason || 'ข้ามเพราะ Port กำลังทำงานอยู่' });
        }
        for (const item of data.failed || []) {
          appendLog({ target: item.key, level: 'error', message: item.error || 'เริ่มสคริปต์ไม่สำเร็จ' });
        }
      } catch (err) {
        appendLog({ target: 'START-ALL', level: 'error', message: `เรียก Start Script All ผิดพลาด: ${err.message}` });
      } finally {
        if (button) button.disabled = false;
        await syncFromServer();
      }
    });

    document.getElementById('btnGlobalWorkflowStart')?.addEventListener('click', async () => {
      try {
        const res = await fetch('/api/workflows/start', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          appendLog({ target: 'WORKFLOW', level: 'error', message: data.error || 'เริ่ม Workflow ไม่สำเร็จ' });
        } else {
          appendLog({ target: 'WORKFLOW', level: 'success', message: 'ส่งคำสั่งเริ่ม Workflow แล้ว' });
        }
      } catch (err) {
        appendLog({ target: 'WORKFLOW', level: 'error', message: `เริ่ม Workflow ผิดพลาด: ${err.message}` });
      }
      await syncFromServer();
    });

    document.getElementById('btnGlobalStop')?.addEventListener('click', async () => {
      try {
        const workflowRes = await fetch('/api/workflows/stop', { method: 'POST' });
        const workflowData = await workflowRes.json().catch(() => ({}));
        if (!workflowRes.ok) {
          appendLog({ target: 'WORKFLOW', level: 'error', message: workflowData.error || 'หยุด Workflow ไม่สำเร็จ' });
        }
      } catch (err) {
        appendLog({ target: 'WORKFLOW', level: 'error', message: `หยุด Workflow ไม่สำเร็จ: ${err.message}` });
      }

      try {
        const res = await fetch('/api/control/stop-all', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          appendLog({ target: 'START-ALL', level: 'error', message: data.error || 'ส่ง Stop All ไม่สำเร็จ' });
        } else if ((data.stopping || []).length) {
          appendLog({ target: 'START-ALL', level: 'warn', message: `ส่งคำสั่งหยุดไปยัง ${(data.stopping || []).length} Port แล้ว` });
        } else {
          appendLog({ target: 'START-ALL', level: 'info', message: 'ไม่มีสคริปต์ Playwright ที่กำลังทำงานอยู่' });
        }
      } catch (err) {
        appendLog({ target: 'START-ALL', level: 'error', message: `ส่ง Stop All ผิดพลาด: ${err.message}` });
      }
      await syncFromServer();
    });

    document.getElementById('btnClearLog')?.addEventListener('click', () => {
      if (activeLogFilter === 'ALL') {
        logEntries.length = 0;
        logCounts.clear();
      } else {
        for (let index = logEntries.length - 1; index >= 0; index -= 1) {
          if (logEntries[index].target === activeLogFilter) logEntries.splice(index, 1);
        }
        logCounts.delete(activeLogFilter);
      }
      renderLogTabs();
      renderLogEntries();
    });

    window.addEventListener('error', (event) => {
      appendLog({
        target: 'JS-ERROR',
        level: 'error',
        message: `${event.message} (${event.filename || ''}:${event.lineno || ''})`
      });
    });

    try {
      const wsProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${wsProtocol}//${location.host}`);

      ws.addEventListener('message', (event) => {
  try {
    const msg = JSON.parse(event.data);
    if (msg.type === 'log') appendLog(msg.data);
    if (msg.type === 'status') {
      state.runningKeys = Array.isArray(msg.running) ? msg.running : [];
      state.portActivities = msg.portActivities && typeof msg.portActivities === 'object' ? msg.portActivities : state.portActivities;
      notifyStateChanged();
    }
    if (msg.type === 'targets') {
      state.targets = Array.isArray(msg.targets) ? msg.targets : [];
      notifyStateChanged();
    }
    if (msg.type === 'workflow-status') {
      state.workflowStatus = msg.status && typeof msg.status === 'object'
        ? msg.status
        : { running: false, phase: 'idle', cycle: 0, currentGroup: null };
      notifyStateChanged();
    }
  } catch {
    // ignore malformed frame
  }
});

      ws.addEventListener('open', () => syncFromServer());
    } catch (err) {
      appendLog({ target: 'WS', level: 'warn', message: `WebSocket warning: ${err.message}` });
    }
  }

  initGlobalEvents();
  renderWorkflowTopStatus();
  renderLogTabs();
  renderLogEntries();
  // นับถอยหลังในหน้าเว็บจาก nextRunAt ที่เซิร์ฟเวอร์ส่งมา โดยไม่ต้อง poll เซิร์ฟเวอร์ทุกวินาที
  window.setInterval(renderWorkflowTopStatus, 1000);

  return {
    nowTime,
    escapeHtml,
    appendLog,
    syncFromServer,
    startTargetByKey,
    stopTargetByKey,
    registerTab,
    switchTab,
    onStateChange: (fn) => stateListeners.add(fn),
    getTargets: () => [...state.targets],
    getScripts: () => ({ ...state.scripts }),
    getRunningKeys: () => [...state.runningKeys],
    getPortActivities: () => ({ ...state.portActivities }),
    getWorkflowStatus: () => ({ ...state.workflowStatus })
  };
})();
