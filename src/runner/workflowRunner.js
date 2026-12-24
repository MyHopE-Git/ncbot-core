const { normalizeHost } = require('../utils/storage');
const { compileWorkflowScript } = require('./workflowScript');

function buildGroupCode(group, scripts, log = () => {}) {
  const blocks = [];
  const names = Array.isArray(group.steps) ? group.steps : [];

  for (let index = 0; index < names.length; index += 1) {
    const scriptName = String(names[index] || '').trim();
    if (!scriptName) continue;

    const lines = scripts[scriptName];
    if (!Array.isArray(lines)) {
      log(group.targetKey, `[Workflow] ไม่พบสคริปต์ "${scriptName}" ในคลัง Tab 2 ข้าม Step นี้`, 'error');
      continue;
    }

    // รองรับบรรทัดคอมเมนต์แบบ # ที่ใช้ใน Script Studio เดิม
    const sourceCode = lines
      .map((line) => String(line ?? ''))
      .map((line) => line.trim().startsWith('#') ? '' : line)
      .join('\n')
      .trim();

    if (!sourceCode) {
      log(group.targetKey, `[Workflow] สคริปต์ "${scriptName}" ไม่มีคำสั่ง ข้าม Step นี้`, 'warn');
      continue;
    }

    // Compile only the Workflow DSL lines. Ordinary Playwright JavaScript is
    // passed through unchanged and remains inside this script's own scope.
    const code = compileWorkflowScript(sourceCode);
    const startMessage = `[Workflow] Step ${index + 1}/${names.length}: ${scriptName}`;
    const doneMessage = `[Workflow] Step ${index + 1}/${names.length} เสร็จ: ${scriptName}`;
    const nextMessage = `[Workflow] NEXT: จบสคริปต์ "${scriptName}" แล้วไป Step ถัดไป`;
    const breakMessage = `[Workflow] BREAK: จบกลุ่ม "${group.name}" แล้วไปกลุ่มถัดไป`;

    blocks.push([
      `console.log(${JSON.stringify(startMessage)});`,
      'try {',
      '  await (async () => {',
      code,
      '  })();',
      `  console.log(${JSON.stringify(doneMessage)});`,
      '} catch (__ncbotStepError) {',
      "  if (__ncbotStepError && __ncbotStepError.__ncbotWorkflowControl === 'next') {",
      `    console.log(${JSON.stringify(nextMessage)});`,
      "  } else if (__ncbotStepError && __ncbotStepError.__ncbotWorkflowControl === 'break') {",
      `    console.log(${JSON.stringify(breakMessage)});`,
      '    return;',
      '  } else {',
      '    throw __ncbotStepError;',
      '  }',
      '}'
    ].join('\n'));
  }

  return blocks.join('\n\n');
}

function createWorkflowRunner({ getWorkflows, getScripts, getTargets, onLog, onStatusChange, runScript }) {
  const executePlaywrightScript = runScript || ((options) => {
    const { runPlaywrightScript } = require('../edge/playwrightEdge');
    return runPlaywrightScript(options);
  });
  let activeRun = null;
  let lastStatus = {
    running: false,
    phase: 'idle',
    cycle: 0,
    currentGroup: null,
    startedAt: null,
    nextRunAt: null,
    nextRunInSeconds: null,
    queuedTargets: []
  };

  function log(targetKey, message, level = 'info') {
    if (typeof onLog === 'function') onLog(targetKey || 'WORKFLOW', message, level);
  }

  function publish(patch = {}) {
    lastStatus = { ...lastStatus, ...patch };
    if (typeof onStatusChange === 'function') onStatusChange({ ...lastStatus });
  }

  function targetKeyOf(target) {
    return `${normalizeHost(target.host)}:${Number(target.port)}`;
  }

  function normalizeTargetKey(value) {
    const key = String(value || '').trim();
    const separator = key.lastIndexOf(':');
    if (separator <= 0) return key;
    const host = normalizeHost(key.slice(0, separator));
    const port = Number(key.slice(separator + 1));
    return Number.isInteger(port) && port >= 1 && port <= 65535 ? `${host}:${port}` : key;
  }

  function sleepInterruptible(ms, runState) {
    return new Promise((resolve) => {
      if (runState.stopped || ms <= 0) return resolve();

      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        runState.abortController.signal.removeEventListener('abort', finish);
        resolve();
      };

      const timer = setTimeout(finish, ms);
      runState.abortController.signal.addEventListener('abort', finish, { once: true });
    });
  }


  async function runGroup(group, runState, cycle, groupIndex, groupCount, showMouseOverlay = true) {
    const targets = getTargets();
    const normalizedGroupKey = normalizeTargetKey(group.targetKey);
    const target = targets.find((item) => targetKeyOf(item) === normalizedGroupKey);

    if (!target) {
      log(group.targetKey || group.name, `ข้ามกลุ่ม "${group.name}": ไม่พบ Target/Port ที่ผูกไว้`, 'error');
      return false;
    }
    if (target.enabled === false) {
      log(group.targetKey, `ข้ามกลุ่ม "${group.name}": Port นี้ถูกพักงานใน Tab 1`, 'warn');
      return false;
    }

    const scripts = getScripts();
    let code;
    try {
      code = buildGroupCode(group, scripts, log);
    } catch (err) {
      log(group.targetKey, `กลุ่ม "${group.name}" มีคำสั่ง Workflow ไม่ถูกต้อง: ${err.message}`, 'error');
      return false;
    }
    if (!code) {
      log(group.targetKey, `ข้ามกลุ่ม "${group.name}": ไม่มี Step ที่รันได้`, 'warn');
      return false;
    }

    publish({
      phase: 'running-group',
      currentGroup: group.name,
      currentTarget: targetKeyOf(target),
      groupIndex,
      groupCount
    });
    log(group.targetKey, `เริ่มกลุ่มงาน "${group.name}" (ลำดับ ${group.order || groupIndex})`, 'success');

    const result = await executePlaywrightScript({
      target,
      code,
      timeoutMs: 300000,
      signal: runState.abortController.signal,
      onLog,
      showMouseOverlay
    });

    if (runState.stopped) return false;
    if (!result.ok) {
      log(group.targetKey, `กลุ่ม "${group.name}" หยุดเพราะสคริปต์ผิดพลาด: ${result.error}`, 'error');
      return false;
    }

    log(group.targetKey, `จบกลุ่มงาน "${group.name}"`, 'success');
    return true;
  }

  async function runLoop(runState) {
    let cycle = 0;

    try {
      while (!runState.stopped) {
        const config = getWorkflows() || {};
        const settings = config.settings || {};
        const groups = (Array.isArray(config.groups) ? config.groups : [])
          .filter((group) => group && group.enabled !== false)
          .sort((a, b) => Number(a.order || 0) - Number(b.order || 0));

        if (!groups.length) {
          log('WORKFLOW', 'ไม่มีกลุ่มงานที่เปิดใช้งาน จึงหยุด Scheduler', 'warn');
          break;
        }

        cycle += 1;
        const cycleTargets = Array.from(new Set(groups.map((group) => normalizeTargetKey(group.targetKey)).filter(Boolean)));
        publish({ cycle, phase: 'running-cycle', currentGroup: null, currentTarget: null, queuedTargets: cycleTargets, nextRunAt: null, nextRunInSeconds: null });
        log('WORKFLOW', `========== เริ่มรอบที่ ${cycle} (${groups.length} กลุ่ม) ==========`, 'info');

        let executedGroups = 0;
        for (let i = 0; i < groups.length; i += 1) {
          if (runState.stopped) break;
          const group = groups[i];
          const queuedTargets = Array.from(new Set(groups.slice(i + 1).map((item) => normalizeTargetKey(item.targetKey)).filter(Boolean)));
          publish({ queuedTargets });
          const didRun = await runGroup(group, runState, cycle, i + 1, groups.length, settings.mouseOverlayEnabled !== false);
          if (didRun) executedGroups += 1;
        }

        if (runState.stopped) break;
        log('WORKFLOW', `จบรอบที่ ${cycle} | ทำงานสำเร็จ ${executedGroups}/${groups.length} กลุ่ม`, 'success');

        if (executedGroups === 0) {
          log('WORKFLOW', 'ไม่มีกลุ่มงานที่ทำงานได้ในรอบนี้ หยุดเพื่อป้องกันการวนซ้ำโดยไม่มีงาน', 'warn');
          break;
        }

        if (settings.repeat === false) break;

        const intervalSeconds = Math.max(1, Math.min(86400, Number(settings.intervalSeconds) || 60));
        publish({
          phase: 'waiting',
          currentGroup: null,
          currentTarget: null,
          queuedTargets: cycleTargets,
          nextRunInSeconds: intervalSeconds,
          nextRunAt: Date.now() + intervalSeconds * 1000
        });
        log('WORKFLOW', `รอ ${intervalSeconds} วินาทีก่อนเริ่มรอบถัดไป`, 'info');
        await sleepInterruptible(intervalSeconds * 1000, runState);
      }
    } catch (err) {
      log('WORKFLOW', `Scheduler error: ${err.message}`, 'error');
    } finally {
      if (activeRun === runState) activeRun = null;
      publish({
        running: false,
        phase: 'idle',
        currentGroup: null,
        currentTarget: null,
        groupIndex: 0,
        groupCount: 0,
        nextRunInSeconds: null,
        nextRunAt: null,
        queuedTargets: [],
        stoppedAt: Date.now()
      });
      log('WORKFLOW', runState.stopped ? 'ได้รับคำสั่งหยุด Workflow แล้ว' : 'Workflow จบการทำงานแล้ว', 'warn');
    }
  }

  function start() {
    if (activeRun) return { ok: false, error: 'Workflow กำลังทำงานอยู่แล้ว' };

    const config = getWorkflows() || {};
    const groups = (Array.isArray(config.groups) ? config.groups : [])
      .filter((group) => group && group.enabled !== false && Array.isArray(group.steps) && group.steps.length > 0);
    if (!groups.length) {
      return { ok: false, error: 'ยังไม่มีกลุ่มงานที่เปิดใช้งานและมี Step ให้ทำงาน' };
    }

    const runState = {
      stopped: false,
      abortController: new AbortController()
    };
    activeRun = runState;
    publish({
      running: true,
      phase: 'starting',
      cycle: 0,
      currentGroup: null,
      currentTarget: null,
      groupIndex: 0,
      groupCount: 0,
      startedAt: Date.now(),
      stoppedAt: null,
      nextRunAt: null,
      nextRunInSeconds: null,
      queuedTargets: []
    });
    log('WORKFLOW', 'เริ่ม Workflow Scheduler', 'success');
    void runLoop(runState);
    return { ok: true, status: { ...lastStatus } };
  }

  function stop() {
    if (!activeRun) return { ok: false, error: 'Workflow ไม่ได้ทำงานอยู่' };
    activeRun.stopped = true;
    activeRun.abortController.abort();
    publish({ phase: 'stopping' });
    log('WORKFLOW', 'ส่งสัญญาณหยุด Workflow แล้ว', 'warn');
    return { ok: true };
  }

  function getStatus() {
    return { ...lastStatus, running: Boolean(activeRun) };
  }

  return { start, stop, getStatus, isRunning: () => Boolean(activeRun) };
}

module.exports = { createWorkflowRunner, buildGroupCode };
