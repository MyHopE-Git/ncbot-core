const vm = require('vm');
const { chromium } = require('playwright');
const { normalizeHost } = require('../utils/storage');
const { readGameWeight } = require('./gameWeightReader');
const { compileWorkflowScript } = require('../runner/workflowScript');

async function resolveNightcampPage(browser) {
  const contexts = browser.contexts();
  const context = contexts[0];
  if (!context) {
    throw new Error('ไม่พบ Browser Context จากการเชื่อมต่อ CDP');
  }
  const pages = context.pages();
  if (!pages.length) {
    throw new Error('ไม่พบแท็บ/หน้าเว็บที่เปิดอยู่ใน CDP Target');
  }
  const page = pages.find((p) => (p.url() || '').includes('nightcamp.app')) || pages[0];
  return { context, page };
}

async function runPlaywrightScript({ target, code, timeoutMs = 30000, onLog, signal, compileWorkflowDsl = false }) {
  if (!target || !target.host || !target.port) {
    return { ok: false, error: 'ไม่ได้ระบุ Port เป้าหมาย (host/port)' };
  }

  const host = normalizeHost(target.host);
  const port = Number(target.port);
  const targetKey = `${host}:${port}`;
  const endpoint = `http://${host}:${port}`;
  let scriptCode = String(code || '').trim();

  if (!scriptCode) {
    return { ok: false, error: 'สคริปต์ว่างเปล่า' };
  }
  if (signal?.aborted) {
    return { ok: false, error: 'ผู้ใช้สั่งหยุดการทำงาน' };
  }

  const logFn = (msg, level = 'info') => {
    if (typeof onLog === 'function') {
      onLog(targetKey, msg, level);
    }
  };

  let browser = null;
  const activeCdpSessions = new Set();
  const activeTimers = new Set();
  let abortHandler = null;

  const cancellationPromise = signal
    ? new Promise((_, reject) => {
        abortHandler = () => reject(new Error('ผู้ใช้สั่งหยุดการทำงาน'));
        if (signal.aborted) {
          abortHandler();
        } else {
          signal.addEventListener('abort', abortHandler, { once: true });
        }
      })
    : new Promise(() => {});
  cancellationPromise.catch(() => {});

  const createCdp = async (targetPage) => {
    const ctx = browser.contexts()[0];
    const session = await ctx.newCDPSession(targetPage);
    activeCdpSessions.add(session);
    return session;
  };

  try {
    if (compileWorkflowDsl) {
      scriptCode = compileWorkflowScript(scriptCode);
    }

    logFn(`[PW] กำลังเชื่อมต่อ CDP ที่ ${endpoint}...`, 'info');
    const connectPromise = chromium.connectOverCDP(endpoint, { timeout: 8000 });
    // หากผู้ใช้กดยกเลิกระหว่างกำลังเชื่อมต่อ ให้ปิด connection ที่อาจเปิดสำเร็จภายหลังด้วย
    connectPromise.then((connectedBrowser) => {
      if (signal?.aborted) {
        connectedBrowser.close().catch(() => {});
      }
    }).catch(() => {});
    browser = await Promise.race([connectPromise, cancellationPromise]);

    const { context, page } = await Promise.race([
      resolveNightcampPage(browser),
      cancellationPromise
    ]);

    const title = await Promise.race([
      page.title().catch(() => ''),
      cancellationPromise
    ]);
    const url = page.url() || '';
    logFn(`[PW] เชื่อมต่อสำเร็จ (${targetKey}) | ${title} | ${url}`, 'success');

    // แปลง import { chromium } from 'playwright' หรือ import ... ออกอัตโนมัติ หากผู้ใช้ก๊อปโค้ดไฟล์เดี่ยวมาวางตรงๆ
    const normalizedCode = scriptCode
      .replace(/^\s*import\s+.*?from\s+['"][^'"]+['"]\s*;?\s*$/gm, '')
      .replace(/\bprocess\.exit\s*\(\s*\d*\s*\)\s*;?/g, '/* process.exit ignored in runner */');

    const wrappedSource = `(async () => {\n${normalizedCode}\n})()`;

    const trackedSetTimeout = (fn, delay, ...args) => {
      const id = setTimeout(() => {
        activeTimers.delete(id);
        fn(...args);
      }, delay);
      activeTimers.add(id);
      return id;
    };
    const trackedSetInterval = (fn, delay, ...args) => {
      const id = setInterval(fn, delay, ...args);
      activeTimers.add(id);
      return id;
    };
    const trackedClearTimer = (id) => {
      clearTimeout(id);
      clearInterval(id);
      activeTimers.delete(id);
    };

    const checkwt = async () => {
      const weight = await readGameWeight(page, { attempts: 3, retryDelayMs: 250 });
      if (!weight) {
        throw new Error('checkwt: อ่านค่าน้ำหนักไม่สำเร็จ (ไม่พบข้อความน้ำหนักใน DOM/Canvas หรือข้อมูลเก่าเกิน 10 วินาที)');
      }
      const currentText = Number.isFinite(weight.current) && Number.isFinite(weight.max)
        ? ` | ${weight.current.toLocaleString('en-US')}/${weight.max.toLocaleString('en-US')}`
        : '';
      logFn(`[checkwt] น้ำหนัก ${weight.percent}%${currentText} | source=${weight.source}`, 'success');
      return weight.percent;
    };

    const ncbotControl = (action) => {
      const error = new Error(`Workflow control: ${action}`);
      error.name = 'NcbotWorkflowControl';
      error.__ncbotWorkflowControl = action;
      return error;
    };

    const sandbox = {
      console: {
        log: (...args) => logFn(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' '), 'info'),
        info: (...args) => logFn(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' '), 'info'),
        warn: (...args) => logFn(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' '), 'warn'),
        error: (...args) => logFn(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' '), 'error')
      },
      chromium,
      browser,
      context,
      page,
      target: { ...target, host, port, targetKey, endpoint },
      createCdp,
      checkwt,
      __ncbotControl: ncbotControl,
      setTimeout: trackedSetTimeout,
      clearTimeout: trackedClearTimer,
      setInterval: trackedSetInterval,
      clearInterval: trackedClearTimer,
      Date,
      Math,
      JSON,
      parseInt,
      parseFloat,
      Number,
      String,
      Boolean,
      Array,
      Object
    };

    const vmContext = vm.createContext(sandbox);
    const executionPromise = vm.runInContext(wrappedSource, vmContext, {
      filename: `pw-${targetKey}.js`,
      timeout: timeoutMs
    });

    let timerId = null;
    const timeoutPromise = new Promise((_, reject) => {
      timerId = setTimeout(() => {
        reject(new Error(`หมดเวลาทำงานสคริปต์ (${timeoutMs}ms)`));
      }, timeoutMs);
    });

    const result = await Promise.race([executionPromise, timeoutPromise, cancellationPromise]).finally(() => {
      if (timerId) clearTimeout(timerId);
    });

    logFn(`[PW] รันสคริปต์บน ${targetKey} เสร็จสิ้น`, 'success');
    return { ok: true, result };
  } catch (err) {
    if (err && (err.__ncbotWorkflowControl === 'break' || err.__ncbotWorkflowControl === 'next')) {
      logFn(`[Workflow DSL] จบการทดสอบสคริปด้วยคำสั่ง ${err.__ncbotWorkflowControl}`, 'warn');
      return { ok: true, control: err.__ncbotWorkflowControl };
    }
    logFn(`[PW] ผิดพลาดบน ${targetKey}: ${err.message}`, 'error');
    return { ok: false, error: err.message };
  } finally {
    if (signal && abortHandler) {
      signal.removeEventListener('abort', abortHandler);
    }
    for (const timer of activeTimers) {
      clearTimeout(timer);
      clearInterval(timer);
    }
    activeTimers.clear();
    for (const s of activeCdpSessions) {
      await s.detach().catch(() => {});
    }
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}

module.exports = {
  runPlaywrightScript
};