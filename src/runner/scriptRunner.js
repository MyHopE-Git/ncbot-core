const { normalizeHost } = require('../utils/storage');
const { createPortWorker } = require('./portWorker');

function createScriptRunner({
  getScripts,
  onLog = () => {},
  onStatusChange = () => {},
  runScript,
  workerFactory = (options, execute) => createPortWorker({ options, execute })
}) {
  const activeJobs = new Map(); // key: "host:port" -> dedicated Port Worker
  const portActivities = new Map(); // key -> { source, scriptName, phase, startedAt }

  // Lazy-load Playwright so the runner can be unit-tested with a fake executor.
  const executePlaywrightScript = runScript || ((options) => {
    const { runPlaywrightScript } = require('../edge/playwrightEdge');
    return runPlaywrightScript(options);
  });

  function targetKeyOf(target) {
    return `${normalizeHost(target.host)}:${Number(target.port)}`;
  }

  function getRunningKeys() {
    return Array.from(activeJobs.keys());
  }

  function getPortActivities() {
    return Object.fromEntries(
      Array.from(portActivities, ([key, activity]) => [key, { ...activity }])
    );
  }

  function notifyStatus() {
    onStatusChange(getRunningKeys(), getPortActivities());
  }

  function log(targetKey, message, level = 'info') {
    onLog(targetKey, message, level);
  }

  function resolveScript(scriptName) {
    const cleanName = String(scriptName || '').trim();
    if (!cleanName) {
      return { ok: false, error: 'กรุณาเลือกสคริปต์ก่อนเริ่มงาน' };
    }

    const scripts = getScripts();
    const lines = scripts && scripts[cleanName];
    if (!Array.isArray(lines)) {
      return { ok: false, error: `ไม่พบสคริปต์ "${cleanName}" ในคลัง Tab 2` };
    }

    const code = lines.map((line) => String(line ?? '')).join('\n').trim();
    const hasExecutableLine = lines.some((line) => {
      const text = String(line ?? '').trim();
      return text && !text.startsWith('#');
    });
    if (!code || !hasExecutableLine) {
      return { ok: false, error: `สคริปต์ "${cleanName}" ไม่มีคำสั่งให้ทำงาน` };
    }

    return { ok: true, name: cleanName, code };
  }

  function start(target, scriptName, { source = 'script-single' } = {}) {
    if (!target || !target.host || !Number.isInteger(Number(target.port))) {
      return { ok: false, error: 'ข้อมูล Target ไม่ถูกต้อง (ต้องมี host และ port)' };
    }

    const key = targetKeyOf(target);
    if (activeJobs.has(key)) {
      return { ok: false, error: `Port ${key} กำลังทำงานอยู่แล้ว` };
    }
    if (target.enabled === false) {
      return { ok: false, error: `Port ${key} ถูกพักงานอยู่` };
    }

    const resolved = resolveScript(scriptName);
    if (!resolved.ok) return resolved;

    const options = {
      target: { ...target, host: normalizeHost(target.host), port: Number(target.port) },
      code: resolved.code,
      timeoutMs: 300000,
      compileWorkflowDsl: true,
      showMouseOverlay: false,
      repeat: true,
      repeatDelayMs: 500,
      onLog
    };

    let worker;
    try {
      worker = workerFactory(options, executePlaywrightScript);
      if (!worker || typeof worker.start !== 'function' || typeof worker.stop !== 'function') {
        throw new TypeError('workerFactory ต้องคืนค่า Port Worker ที่มี start() และ stop()');
      }
    } catch (error) {
      log(key, `[Worker ${key}] สร้าง Worker ไม่สำเร็จ: ${error.message}`, 'error');
      return { ok: false, error: error.message };
    }

    // Register the Port before scheduling its asynchronous work. Each Port owns
    // its own Worker object, AbortController, and lifecycle; one failure is isolated.
    activeJobs.set(key, worker);
    portActivities.set(key, {
      source: source === 'script-all' ? 'script-all' : 'script-single',
      scriptName: resolved.name,
      phase: 'starting',
      startedAt: Date.now(),
      updatedAt: Date.now()
    });
    notifyStatus();
    log(key, `[Worker ${key}] เริ่มสคริปต์ "${resolved.name}"`, 'success');

    Promise.resolve()
      .then(() => {
        const activity = portActivities.get(key);
        if (activity && activeJobs.get(key) === worker) {
          portActivities.set(key, { ...activity, phase: 'running', updatedAt: Date.now() });
          notifyStatus();
        }
        return worker.start();
      })
      .then((result) => {
        if (worker.stopped) {
          log(key, `[Worker ${key}] หยุดสคริปต์ "${resolved.name}" แล้ว`, 'warn');
          return;
        }

        if (result && result.control) {
          const detail = result.control === 'break'
            ? 'ได้รับคำสั่ง break จึงหยุดการวนซ้ำ'
            : 'ได้รับคำสั่ง next แต่ไม่มี Step ถัดไปใน Start Script All จึงหยุด';
          log(key, `[Worker ${key}] ${detail}`, 'warn');
          return;
        }

        if (!result || !result.ok) {
          log(key, `[Worker ${key}] สคริปต์หยุดเพราะเกิดข้อผิดพลาด: ${result?.error || 'ไม่ทราบสาเหตุ'}`, 'error');
          return;
        }

        log(key, `[Worker ${key}] สคริปต์ "${resolved.name}" จบการทำงาน`, 'success');
      })
      .catch((error) => {
        if (worker.stopped) {
          log(key, `[Worker ${key}] หยุดสคริปต์ "${resolved.name}" แล้ว`, 'warn');
        } else {
          log(key, `[Worker ${key}] Runner error: ${error.message}`, 'error');
        }
      })
      .finally(() => {
        if (activeJobs.get(key) === worker) {
          activeJobs.delete(key);
          portActivities.delete(key);
          notifyStatus();
        }
      });

    return { ok: true, targetKey: key, scriptName: resolved.name };
  }

  async function startAll(targets, scriptName) {
    const eligibleTargets = (Array.isArray(targets) ? targets : [])
      .filter((target) => target && target.enabled !== false);

    if (!eligibleTargets.length) {
      return { ok: false, error: 'ไม่มี Port ที่เปิดใช้งานสำหรับ Start Script All', started: [], skipped: [], failed: [] };
    }

    const resolved = resolveScript(scriptName);
    if (!resolved.ok) {
      return { ok: false, error: resolved.error, started: [], skipped: [], failed: [] };
    }

    const started = [];
    const skipped = [];
    const failed = [];

    for (const target of eligibleTargets) {
      const key = targetKeyOf(target);
      const result = start(target, resolved.name, { source: 'script-all' });
      if (result.ok) {
        started.push({ key, name: target.name || key });
      } else if (/กำลังทำงานอยู่แล้ว/.test(result.error || '')) {
        skipped.push({ key, name: target.name || key, reason: result.error });
      } else {
        failed.push({ key, name: target.name || key, error: result.error || 'เริ่มงานไม่สำเร็จ' });
      }
    }

    return {
      ok: started.length > 0,
      scriptName: resolved.name,
      started,
      skipped,
      failed,
      running: getRunningKeys(),
      error: started.length ? null : 'ไม่มี Port ใหม่ที่เริ่มทำงานได้'
    };
  }

  function stop(targetKey) {
    const key = String(targetKey || '').trim();
    const worker = activeJobs.get(key);
    if (!worker) {
      return { ok: false, error: `Port ${key || '(ไม่ระบุ)'} ไม่ได้กำลังทำงาน` };
    }

    worker.stop();
    const activity = portActivities.get(key);
    if (activity) {
      portActivities.set(key, { ...activity, phase: 'stopping', updatedAt: Date.now() });
      notifyStatus();
    }
    log(key, `[Worker ${key}] ส่งสัญญาณหยุดแล้ว`, 'warn');
    return { ok: true, targetKey: key };
  }

  function stopAll() {
    const keys = getRunningKeys();
    for (const [key, worker] of activeJobs) {
      worker.stop();
      const activity = portActivities.get(key);
      if (activity) {
        portActivities.set(key, { ...activity, phase: 'stopping', updatedAt: Date.now() });
      }
      log(key, `[Worker ${key}] ส่งสัญญาณ Stop All แล้ว`, 'warn');
    }
    notifyStatus();
    return { ok: true, stopping: keys };
  }

  return {
    start,
    startAll,
    stop,
    stopAll,
    getRunningKeys,
    getPortActivities
  };
}

module.exports = {
  createScriptRunner
};
