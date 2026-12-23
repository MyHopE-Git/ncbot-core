const { normalizeHost } = require('../utils/storage');

function createScriptRunner({
  getScripts,
  onLog = () => {},
  onStatusChange = () => {},
  runScript
}) {
  const activeJobs = new Map(); // key: "host:port" -> { controller, scriptName, promise }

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

  function notifyStatus() {
    onStatusChange(getRunningKeys());
  }

  function log(targetKey, message, level = 'info') {
    onLog(targetKey, message, level);
  }

  function resolveScript(scriptName) {
    const cleanName = String(scriptName || '').trim();
    if (!cleanName) {
      return { ok: false, error: 'กรุณาเลือกสคริปต์ก่อนกด Start Script All' };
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

  function start(target, scriptName) {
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

    const controller = new AbortController();
    const job = {
      controller,
      scriptName: resolved.name,
      promise: null
    };

    // Mark the Port as running before scheduling the Playwright task. This makes
    // a multi-Port start atomic from the UI's point of view and avoids races.
    activeJobs.set(key, job);
    notifyStatus();
    log(key, `[Start Script All] เริ่มสคริปต์ "${resolved.name}" ผ่าน Playwright (วนซ้ำจนกด Stop All)`, 'success');

    job.promise = Promise.resolve()
      .then(() => executePlaywrightScript({
        target: { ...target, host: normalizeHost(target.host), port: Number(target.port) },
        code: resolved.code,
        timeoutMs: 300000,
        onLog,
        signal: controller.signal,
        compileWorkflowDsl: true,
        showMouseOverlay: false,
        repeat: true,
        repeatDelayMs: 500
      }))
      .then((result) => {
        if (controller.signal.aborted) {
          log(key, `[Start Script All] หยุดสคริปต์ "${resolved.name}" แล้ว`, 'warn');
          return;
        }

        if (result && result.control) {
          const detail = result.control === 'break'
            ? 'ได้รับคำสั่ง break จึงหยุดการวนซ้ำ'
            : 'ได้รับคำสั่ง next แต่ไม่มี Step ถัดไปใน Start Script All จึงหยุด';
          log(key, `[Start Script All] ${detail}`, 'warn');
          return;
        }

        if (!result || !result.ok) {
          log(key, `[Start Script All] สคริปต์หยุดเพราะเกิดข้อผิดพลาด: ${result?.error || 'ไม่ทราบสาเหตุ'}`, 'error');
          return;
        }

        log(key, `[Start Script All] สคริปต์ "${resolved.name}" จบการทำงาน`, 'success');
      })
      .catch((err) => {
        if (controller.signal.aborted) {
          log(key, `[Start Script All] หยุดสคริปต์ "${resolved.name}" แล้ว`, 'warn');
        } else {
          log(key, `[Start Script All] Runner error: ${err.message}`, 'error');
        }
      })
      .finally(() => {
        if (activeJobs.get(key) === job) {
          activeJobs.delete(key);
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

    // start() registers each job synchronously; Playwright work is scheduled in
    // microtasks, so every Port begins connecting without waiting for the prior one.
    const started = [];
    const skipped = [];
    const failed = [];

    for (const target of eligibleTargets) {
      const key = targetKeyOf(target);
      const result = start(target, resolved.name);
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
    const job = activeJobs.get(key);
    if (!job) {
      return { ok: false, error: `Port ${key || '(ไม่ระบุ)'} ไม่ได้กำลังทำงาน` };
    }

    if (!job.controller.signal.aborted) {
      job.controller.abort();
      log(key, '[Start Script All] ส่งสัญญาณหยุดไปยัง Playwright แล้ว', 'warn');
    }
    return { ok: true, targetKey: key };
  }

  function stopAll() {
    const keys = getRunningKeys();
    for (const [key, job] of activeJobs) {
      if (!job.controller.signal.aborted) {
        job.controller.abort();
        log(key, '[Start Script All] ส่งสัญญาณ Stop All แล้ว', 'warn');
      }
    }
    return { ok: true, stopping: keys };
  }

  return {
    start,
    startAll,
    stop,
    stopAll,
    getRunningKeys
  };
}

module.exports = {
  createScriptRunner
};
