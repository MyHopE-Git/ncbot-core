(() => {
  const Core = window.NCBotCore;
  if (!Core) return;

  const $ = (id) => document.getElementById(id);
  const els = {
    repeat: $('workflowRepeat'),
    interval: $('workflowInterval'),
    mouseOverlay: $('workflowMouseOverlay'),
    groupList: $('workflowGroupList'),
    groupName: $('workflowGroupName'),
    targetSelect: $('workflowTargetSelect'),
    groupEnabled: $('workflowGroupEnabled'),
    scriptSelect: $('workflowScriptSelect'),
    stepList: $('workflowStepList'),
    stepCount: $('workflowStepCount'),
    editorMode: $('workflowEditorMode'),
    statusPanel: $('workflowRunStatus'),
    statusText: $('workflowRunStatusText'),
    start: $('btnWorkflowStart'),
    stop: $('btnWorkflowStop')
  };

  let config = {
    version: 1,
    settings: { repeat: true, intervalSeconds: 60, mouseOverlayEnabled: true },
    groups: []
  };
  let draft = null;
  let selectedStepIndex = -1;
  let loading = false;

  function newId() {
    return `wf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function sortedGroups() {
    return [...config.groups].sort((a, b) => Number(a.order || 0) - Number(b.order || 0));
  }

  function getGroupById(id) {
    return config.groups.find((group) => group.id === id) || null;
  }

  async function requestJson(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {})
      }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  }

  function setDraft(group) {
    draft = group
      ? {
          id: group.id,
          name: group.name || '',
          targetKey: group.targetKey || '',
          steps: Array.isArray(group.steps) ? [...group.steps] : [],
          order: Number(group.order) || 1,
          enabled: group.enabled !== false
        }
      : {
          id: newId(),
          name: '',
          targetKey: '',
          steps: [],
          order: config.groups.length + 1,
          enabled: true
        };
    selectedStepIndex = -1;
    renderEditor();
    renderGroupList();
  }

  function renderTargetOptions() {
    if (!els.targetSelect) return;
    const previous = draft?.targetKey || els.targetSelect.value;
    const targets = Core.getTargets();
    els.targetSelect.innerHTML = '';

    if (!targets.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = '-- ยังไม่มี Target ใน Tab 1 --';
      els.targetSelect.appendChild(option);
      return;
    }

    for (const target of targets) {
      const key = `${target.host}:${target.port}`;
      const option = document.createElement('option');
      option.value = key;
      const stateText = target.enabled === false ? 'พักงานใน Tab 1' : 'เปิดใช้งาน';
      option.textContent = `${target.name} (${key}) · ${stateText}`;
      els.targetSelect.appendChild(option);
    }

    if (previous && Array.from(els.targetSelect.options).some((option) => option.value === previous)) {
      els.targetSelect.value = previous;
    } else if (targets.length) {
      const enabled = targets.find((target) => target.enabled !== false) || targets[0];
      els.targetSelect.value = `${enabled.host}:${enabled.port}`;
      if (draft) draft.targetKey = els.targetSelect.value;
    }
  }

  function renderScriptOptions() {
    if (!els.scriptSelect) return;
    const scripts = Core.getScripts();
    const names = Object.keys(scripts);
    const previous = els.scriptSelect.value;
    els.scriptSelect.innerHTML = '';

    if (!names.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = '-- ยังไม่มี Script ใน Tab 2 --';
      els.scriptSelect.appendChild(option);
      return;
    }

    for (const name of names) {
      const option = document.createElement('option');
      option.value = name;
      option.textContent = name;
      els.scriptSelect.appendChild(option);
    }

    if (previous && names.includes(previous)) els.scriptSelect.value = previous;
  }

  function renderGroupList() {
    if (!els.groupList) return;
    els.groupList.innerHTML = '';
    const groups = sortedGroups();

    if (!groups.length) {
      const empty = document.createElement('div');
      empty.className = 'workflow-step-empty';
      empty.textContent = 'ยังไม่มีกลุ่มงาน กด “เพิ่มกลุ่ม” เพื่อเริ่มจัดลำดับงาน';
      els.groupList.appendChild(empty);
      updateGroupActionButtons();
      return;
    }

    groups.forEach((group, index) => {
      const target = Core.getTargets().find((item) => `${item.host}:${item.port}` === group.targetKey);
      const item = document.createElement('button');
      item.type = 'button';
      item.className = `workflow-group-item${draft?.id === group.id ? ' selected' : ''}${group.enabled === false ? ' paused' : ''}`;

      const main = document.createElement('span');
      main.className = 'workflow-group-main';
      const name = document.createElement('span');
      name.className = 'workflow-group-name';
      name.textContent = `${index + 1}. ${group.name}`;
      const meta = document.createElement('span');
      meta.className = 'workflow-group-meta';
      meta.textContent = `${target?.name || 'ไม่พบ Target'} · ${group.targetKey} · ${(group.steps || []).length} Steps`;
      main.append(name, meta);

      const status = document.createElement('span');
      status.className = `workflow-group-status${group.enabled === false ? ' paused' : ''}`;
      status.textContent = group.enabled === false ? 'พักอยู่' : 'เปิด';
      item.append(main, status);
      item.addEventListener('click', () => setDraft(group));
      els.groupList.appendChild(item);
    });

    updateGroupActionButtons();
  }

  function renderStepList() {
    if (!els.stepList) return;
    els.stepList.innerHTML = '';
    const steps = draft?.steps || [];

    if (!steps.length) {
      const empty = document.createElement('div');
      empty.className = 'workflow-step-empty';
      empty.textContent = 'ยังไม่มี Step — เลือก Script ด้านบนแล้วกด “เพิ่ม Step”';
      els.stepList.appendChild(empty);
    } else {
      steps.forEach((scriptName, index) => {
        const item = document.createElement('div');
        item.className = `workflow-step-item${selectedStepIndex === index ? ' selected' : ''}`;
        const number = document.createElement('span');
        number.className = 'workflow-step-number';
        number.textContent = `${index + 1}.`;
        const name = document.createElement('span');
        name.className = 'workflow-step-name';
        name.textContent = scriptName;
        item.append(number, name);
        item.addEventListener('click', () => {
          selectedStepIndex = index;
          renderStepList();
          updateStepActionButtons();
        });
        els.stepList.appendChild(item);
      });
    }

    if (els.stepCount) els.stepCount.textContent = `${steps.length} Steps`;
    updateStepActionButtons();
  }

  function renderEditor() {
    if (!draft) return;
    els.groupName.value = draft.name;
    els.groupEnabled.checked = draft.enabled !== false;
    els.editorMode.textContent = getGroupById(draft.id) ? 'กำลังแก้ไขกลุ่ม' : 'กลุ่มใหม่';
    renderTargetOptions();
    if (draft.targetKey) els.targetSelect.value = draft.targetKey;
    renderScriptOptions();
    renderStepList();
  }

  function updateGroupActionButtons() {
    const groups = sortedGroups();
    const index = groups.findIndex((group) => group.id === draft?.id);
    $('btnWorkflowGroupUp').disabled = index <= 0;
    $('btnWorkflowGroupDown').disabled = index < 0 || index >= groups.length - 1;
    $('btnWorkflowToggleGroup').disabled = index < 0;
    $('btnWorkflowDeleteGroup').disabled = index < 0;
    const group = index >= 0 ? groups[index] : null;
    $('btnWorkflowToggleGroup').textContent = group?.enabled === false ? 'เลิกพักกลุ่ม' : 'พักกลุ่ม';
  }

  function updateStepActionButtons() {
    const count = draft?.steps?.length || 0;
    $('btnWorkflowStepUp').disabled = selectedStepIndex <= 0;
    $('btnWorkflowStepDown').disabled = selectedStepIndex < 0 || selectedStepIndex >= count - 1;
    $('btnWorkflowRemoveStep').disabled = selectedStepIndex < 0;
  }

  function readEditor() {
    if (!draft) return null;
    return {
      id: draft.id,
      name: String(els.groupName.value || '').trim(),
      targetKey: String(els.targetSelect.value || '').trim(),
      steps: [...draft.steps],
      enabled: Boolean(els.groupEnabled.checked)
    };
  }

  async function saveConfig({ quiet = false } = {}) {
    try {
      const data = await requestJson('/api/workflows', {
        method: 'PUT',
        body: JSON.stringify(config)
      });
      config = data.config;
      renderGroupList();
      if (!quiet) Core.appendLog({ target: 'WORKFLOW', level: 'success', message: 'บันทึกการตั้งค่า Workflow แล้ว' });
      return true;
    } catch (err) {
      Core.appendLog({ target: 'WORKFLOW', level: 'error', message: `บันทึก Workflow ไม่สำเร็จ: ${err.message}` });
      return false;
    }
  }

  async function saveCurrentGroup({ quiet = false } = {}) {
    const value = readEditor();
    if (!value) return false;
    if (!value.name) {
      if (!quiet) Core.appendLog({ target: 'WORKFLOW', level: 'warn', message: 'กรุณาระบุชื่อกลุ่มงานก่อนบันทึก' });
      els.groupName.focus();
      return false;
    }
    if (!value.targetKey) {
      if (!quiet) Core.appendLog({ target: 'WORKFLOW', level: 'warn', message: 'กรุณาเลือก Target / Port ก่อนบันทึก' });
      els.targetSelect.focus();
      return false;
    }

    const current = getGroupById(value.id);
    // ชื่อกลุ่มเป็นตัวระบุการบันทึก: เปลี่ยนชื่อเป็นชื่อใหม่ให้สร้างกลุ่มใหม่
    // หากชื่อนั้นมีอยู่แล้ว ให้ถามก่อนและเขียนทับกลุ่มที่ใช้ชื่อนั้น
    const sameName = config.groups.find((group) =>
      String(group.name || '').trim().toLocaleLowerCase() === value.name.toLocaleLowerCase()
    );
    let targetId;
    let targetOrder;

    if (sameName) {
      if (sameName.id !== current?.id) {
        if (!window.confirm(`มีกลุ่มงานชื่อ "${value.name}" อยู่แล้ว\nต้องการบันทึกทับกลุ่มเดิมหรือไม่?`)) {
          Core.appendLog({ target: 'WORKFLOW', level: 'warn', message: `ยกเลิกการบันทึกทับกลุ่มงาน "${value.name}"` });
          return false;
        }
      }
      targetId = sameName.id;
      targetOrder = Number(sameName.order) || 1;
    } else if (current && current.name === value.name) {
      targetId = current.id;
      targetOrder = Number(current.order) || 1;
    } else {
      targetId = newId();
      targetOrder = Math.max(0, ...config.groups.map((group) => Number(group.order) || 0)) + 1;
    }

    const nextGroup = { ...value, id: targetId, order: targetOrder };
    const existingIndex = config.groups.findIndex((group) => group.id === targetId);
    if (existingIndex >= 0) config.groups[existingIndex] = nextGroup;
    else config.groups.push(nextGroup);

    config.groups.sort((a, b) => Number(a.order || 0) - Number(b.order || 0));
    config.groups.forEach((group, index) => { group.order = index + 1; });

    const saved = await saveConfig({ quiet: true });
    if (!saved) return false;
    setDraft(getGroupById(targetId));
    if (!quiet) Core.appendLog({ target: 'WORKFLOW', level: 'success', message: `บันทึกกลุ่มงาน "${value.name}" แล้ว` });
    return true;
  }

  async function saveSettings() {
    const interval = Number(els.interval.value);
    config.settings = {
      repeat: Boolean(els.repeat.checked),
      intervalSeconds: Number.isFinite(interval) ? Math.max(1, Math.min(86400, Math.floor(interval))) : 60,
      mouseOverlayEnabled: els.mouseOverlay ? Boolean(els.mouseOverlay.checked) : true
    };
    els.interval.value = String(config.settings.intervalSeconds);
    return saveConfig();
  }

  async function moveGroup(direction) {
    const groups = sortedGroups();
    const index = groups.findIndex((group) => group.id === draft?.id);
    const nextIndex = direction === 'up' ? index - 1 : index + 1;
    if (index < 0 || nextIndex < 0 || nextIndex >= groups.length) return;
    [groups[index], groups[nextIndex]] = [groups[nextIndex], groups[index]];
    groups.forEach((group, i) => { group.order = i + 1; });
    config.groups = groups;
    await saveConfig({ quiet: true });
  }

  async function toggleGroup() {
    const group = getGroupById(draft?.id);
    if (!group) return;
    group.enabled = group.enabled === false;
    await saveConfig({ quiet: true });
    setDraft(getGroupById(group.id));
    Core.appendLog({ target: 'WORKFLOW', level: 'info', message: `${group.enabled ? 'เปิดใช้งาน' : 'พัก'}กลุ่ม "${group.name}" แล้ว` });
  }

  async function deleteGroup() {
    const group = getGroupById(draft?.id);
    if (!group) return;
    if (!window.confirm(`ต้องการลบกลุ่มงาน "${group.name}" ใช่หรือไม่?`)) return;
    config.groups = config.groups.filter((item) => item.id !== group.id);
    config.groups.sort((a, b) => Number(a.order || 0) - Number(b.order || 0));
    config.groups.forEach((item, index) => { item.order = index + 1; });
    const saved = await saveConfig({ quiet: true });
    if (saved) {
      setDraft(null);
      Core.appendLog({ target: 'WORKFLOW', level: 'warn', message: `ลบกลุ่มงาน "${group.name}" แล้ว` });
    }
  }

  function addStep() {
    const scriptName = els.scriptSelect.value;
    if (!scriptName) {
      Core.appendLog({ target: 'WORKFLOW', level: 'warn', message: 'ยังไม่มี Script ให้เพิ่ม กรุณาสร้าง Script ใน Tab 2 ก่อน' });
      return;
    }
    draft.steps.push(scriptName);
    selectedStepIndex = draft.steps.length - 1;
    renderStepList();
  }

  function moveStep(direction) {
    if (!draft || selectedStepIndex < 0) return;
    const nextIndex = direction === 'up' ? selectedStepIndex - 1 : selectedStepIndex + 1;
    if (nextIndex < 0 || nextIndex >= draft.steps.length) return;
    [draft.steps[selectedStepIndex], draft.steps[nextIndex]] = [draft.steps[nextIndex], draft.steps[selectedStepIndex]];
    selectedStepIndex = nextIndex;
    renderStepList();
  }

  function removeStep() {
    if (!draft || selectedStepIndex < 0) return;
    draft.steps.splice(selectedStepIndex, 1);
    selectedStepIndex = Math.min(selectedStepIndex, draft.steps.length - 1);
    renderStepList();
  }

  function updateRunStatus(status = Core.getWorkflowStatus()) {
    const running = Boolean(status?.running);
    const waiting = running && status.phase === 'waiting';
    els.statusPanel.classList.toggle('running', running && !waiting);
    els.statusPanel.classList.toggle('waiting', waiting);

    if (!running) {
      els.statusText.textContent = 'Scheduler หยุดทำงาน';
    } else if (waiting) {
      const deadline = status.nextRunAt == null ? NaN : Number(status.nextRunAt);
      const remaining = Number.isFinite(deadline)
        ? Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
        : Math.max(0, Number(status.nextRunInSeconds) || 0);
      const hours = Math.floor(remaining / 3600);
      const minutes = Math.floor((remaining % 3600) / 60);
      const seconds = remaining % 60;
      const countdown = hours > 0
        ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
        : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
      els.statusText.textContent = `จบรอบ ${status.cycle || 0} แล้ว · พักงาน: ${countdown}`;
    } else if (status.currentGroup) {
      const progress = status.groupCount ? ` (${status.groupIndex}/${status.groupCount})` : '';
      els.statusText.textContent = `รอบ ${status.cycle || 0} · กำลังทำกลุ่ม: ${status.currentGroup}${progress}`;
    } else {
      els.statusText.textContent = `กำลังเตรียมรอบ ${status.cycle || 1}...`;
    }

    els.start.disabled = running;
    els.stop.disabled = !running;
  }

  async function startWorkflow() {
    // บันทึก Draft ปัจจุบันก่อนเริ่ม เพื่อไม่ให้ลำดับ Step ที่เพิ่งแก้หายไป
    if (draft && String(els.groupName.value || '').trim()) {
      const saved = await saveCurrentGroup();
      if (!saved) return;
    }

    config.settings = {
      repeat: Boolean(els.repeat.checked),
      intervalSeconds: Math.max(1, Math.min(86400, Number(els.interval.value) || 60)),
      mouseOverlayEnabled: els.mouseOverlay ? Boolean(els.mouseOverlay.checked) : true
    };
    if (!(await saveConfig({ quiet: true }))) return;

    try {
      await requestJson('/api/workflows/start', { method: 'POST', body: JSON.stringify({}) });
      Core.appendLog({ target: 'WORKFLOW', level: 'success', message: 'ส่งคำสั่งเริ่ม Workflow แล้ว' });
      const data = await requestJson('/api/workflows/status');
      updateRunStatus(data.status);
    } catch (err) {
      Core.appendLog({ target: 'WORKFLOW', level: 'error', message: `เริ่ม Workflow ไม่สำเร็จ: ${err.message}` });
    }
  }

  async function stopWorkflow() {
    try {
      await requestJson('/api/workflows/stop', { method: 'POST', body: JSON.stringify({}) });
      Core.appendLog({ target: 'WORKFLOW', level: 'warn', message: 'ส่งคำสั่งหยุด Workflow แล้ว' });
      const data = await requestJson('/api/workflows/status');
      updateRunStatus(data.status);
    } catch (err) {
      Core.appendLog({ target: 'WORKFLOW', level: 'error', message: `หยุด Workflow ไม่สำเร็จ: ${err.message}` });
    }
  }

  async function loadWorkflowConfig() {
    if (loading) return;
    loading = true;
    try {
      const data = await requestJson('/api/workflows');
      config = data.config || config;
      els.repeat.checked = config.settings?.repeat !== false;
      els.interval.value = String(config.settings?.intervalSeconds || 60);
      if (els.mouseOverlay) els.mouseOverlay.checked = config.settings?.mouseOverlayEnabled !== false;
      renderTargetOptions();
      renderScriptOptions();
      if (draft) {
        const saved = getGroupById(draft.id);
        setDraft(saved || null);
      } else {
        setDraft(sortedGroups()[0] || null);
      }
      updateRunStatus(data.status);
    } catch (err) {
      Core.appendLog({ target: 'WORKFLOW', level: 'error', message: `โหลด Workflow ไม่สำเร็จ: ${err.message}` });
    } finally {
      loading = false;
    }
  }

  function refreshSelectors() {
    const previousTarget = draft?.targetKey || els.targetSelect.value;
    const previousScript = els.scriptSelect.value;
    renderTargetOptions();
    renderScriptOptions();
    if (previousTarget && Array.from(els.targetSelect.options).some((option) => option.value === previousTarget)) {
      els.targetSelect.value = previousTarget;
    }
    if (previousScript && Array.from(els.scriptSelect.options).some((option) => option.value === previousScript)) {
      els.scriptSelect.value = previousScript;
    }
    renderGroupList();
    updateRunStatus();
  }

  function init() {
    $('btnWorkflowNewGroup').addEventListener('click', () => setDraft(null));
    $('btnWorkflowSaveGroup').addEventListener('click', () => saveCurrentGroup());
    $('btnWorkflowAddStep').addEventListener('click', addStep);
    $('btnWorkflowStepUp').addEventListener('click', () => moveStep('up'));
    $('btnWorkflowStepDown').addEventListener('click', () => moveStep('down'));
    $('btnWorkflowRemoveStep').addEventListener('click', removeStep);
    $('btnWorkflowGroupUp').addEventListener('click', () => moveGroup('up'));
    $('btnWorkflowGroupDown').addEventListener('click', () => moveGroup('down'));
    $('btnWorkflowToggleGroup').addEventListener('click', toggleGroup);
    $('btnWorkflowDeleteGroup').addEventListener('click', deleteGroup);
    $('btnSaveWorkflowSettings').addEventListener('click', saveSettings);
    els.mouseOverlay?.addEventListener('change', saveSettings);
    els.start.addEventListener('click', startWorkflow);
    els.stop.addEventListener('click', stopWorkflow);

    Core.onStateChange(() => refreshSelectors());
    setDraft(null);
    updateRunStatus();
    window.setInterval(() => updateRunStatus(), 1000);
  }

  Core.registerTab('3', {
    init,
    onActivate: loadWorkflowConfig
  });
})();