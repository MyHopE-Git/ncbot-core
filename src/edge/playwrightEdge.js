const vm = require('vm');
const { chromium } = require('playwright');
const { normalizeHost } = require('../utils/storage');
const { readGameWeight } = require('./gameWeightReader');
const { compileWorkflowScript } = require('../runner/workflowScript');
const { createRandomClick } = require('../runner/playwrightHelpers');
const { findImageOnPage } = require('../runner/imageMatcher');
const { createImageActions } = require('../runner/imageActions');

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

// วาดร่องรอยเมาส์เฉพาะบนหน้าเว็บเป้าหมายที่กำลังทดสอบ/ทำงาน
function installMouseVisualizerInPage() {
  const existingHost = document.getElementById('__ncbot_mouse_visualizer__');
  if (window.__ncbotMouseVisualizerCleanup && existingHost) return;
  existingHost?.remove();

  const host = document.createElement('div');
  host.id = '__ncbot_mouse_visualizer__';
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;overflow:hidden;';
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = `
    .mark{position:absolute;left:0;top:0;pointer-events:none;transform:translate(-50%,-50%);font:11px Arial,sans-serif;white-space:nowrap;animation:fadeOut 4s ease-out forwards}
    .dot{width:4.5px;height:4.5px;border-radius:50%;background:#ff3030;border:1px solid #fff;box-shadow:0 0 0 1.5px #111,0 0 6px #ff3030}
    .ring{position:relative;width:19px;height:19px;border-radius:50%;border:2px solid #ff3030;background:rgba(255,48,48,.18);box-shadow:0 0 0 1.5px #fff,0 0 0 3px #111,0 0 10px #ff3030;animation:pulse .55s ease-out 2,fadeOut 4s ease-out forwards}
    .center-dot{position:absolute;left:50%;top:50%;width:10px;height:10px;transform:translate(-50%,-50%);border-radius:50%;background:#ff9800;box-shadow:0 0 0 1px #111,0 0 3px #ff9800}
    .mark.press .dot,.mark.release .dot{background:#ffbf47}
    .mark.right .ring{border-color:#ffbf47;box-shadow:0 0 0 1.5px #111,0 0 10px #ffbf47}
    .tag{position:absolute;left:10px;top:-15px;padding:2px 4px;border:1px solid #111;border-radius:3px;background:rgba(10,12,16,.92);color:#fff;text-shadow:0 1px 1px #000;font:9px Consolas,monospace;box-shadow:0 1px 3px #000}
    .mark.click .tag{background:rgba(160,20,20,.96);border-color:#fff}
    .mark.right .tag{background:rgba(120,80,0,.96);border-color:#ffbf47}
    .cursor{position:absolute;display:none;left:0;top:0;pointer-events:none;transform:translate(-50%,-50%);font:11px Arial,sans-serif;white-space:nowrap}
    .cursor.visible{display:block}
    .cursor-dot{width:4px;height:4px;border-radius:50%;background:#ff3030;border:1px solid #fff;box-shadow:0 0 0 1px #111,0 0 5px #ff3030}
    .cursor-tag{position:absolute;left:8px;top:-14px;padding:2px 4px;border:1px solid #111;border-radius:3px;background:rgba(10,12,16,.92);color:#fff;font:9px Consolas,monospace}
    @keyframes pulse{0%{transform:scale(.75)}70%{transform:scale(1.35)}100%{transform:scale(1)}}
    @keyframes fadeOut{0%,68%{opacity:1}100%{opacity:0}}
  `;
  shadow.appendChild(style);

  const cursor = document.createElement('div');
  cursor.className = 'cursor';
  const cursorDot = document.createElement('div');
  cursorDot.className = 'cursor-dot';
  const cursorTag = document.createElement('span');
  cursorTag.className = 'cursor-tag';
  cursor.append(cursorDot, cursorTag);
  shadow.appendChild(cursor);
  document.documentElement.appendChild(host);

  let cursorHideTimer = null;
  const formatTime = () => new Date().toLocaleTimeString('th-TH', { hour12: false });
  const updateCursor = (event) => {
    const x = Number(event.clientX);
    const y = Number(event.clientY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    cursor.style.left = `${x}px`;
    cursor.style.top = `${y}px`;
    cursorTag.textContent = `MOVE (${Math.round(x)}, ${Math.round(y)}) ${formatTime()}`;
    cursor.classList.add('visible');
    if (cursorHideTimer) window.clearTimeout(cursorHideTimer);
    cursorHideTimer = window.setTimeout(() => cursor.classList.remove('visible'), 2200);
  };

  const addMark = (event, kind) => {
    const x = Number(event.clientX);
    const y = Number(event.clientY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;

    const mark = document.createElement('div');
    mark.className = `mark ${kind.toLowerCase()}`;
    mark.style.left = `${x}px`;
    mark.style.top = `${y}px`;
    const point = document.createElement('div');
    point.className = kind === 'CLICK' || kind === 'RIGHT' ? 'ring' : 'dot';
    const label = document.createElement('span');
    label.className = 'tag';
    label.textContent = `${kind} (${Math.round(x)}, ${Math.round(y)}) ${formatTime()}`;
    if (kind === 'CLICK' || kind === 'RIGHT') {
      const centerDot = document.createElement('span');
      centerDot.className = 'center-dot';
      point.appendChild(centerDot);
    }
    mark.append(point, label);
    shadow.appendChild(mark);

    while (shadow.querySelectorAll('.mark').length > 14) {
      shadow.querySelector('.mark')?.remove();
    }
    window.setTimeout(() => mark.remove(), 4000);
  };

  const handlers = {
    mousemove: (event) => updateCursor(event),
    mousedown: (event) => addMark(event, 'PRESS'),
    mouseup: (event) => addMark(event, 'RELEASE'),
    click: (event) => addMark(event, 'CLICK'),
    contextmenu: (event) => addMark(event, 'RIGHT'),
    wheel: (event) => addMark(event, 'WHEEL')
  };
  document.addEventListener('mousemove', handlers.mousemove, true);
  document.addEventListener('mousedown', handlers.mousedown, true);
  document.addEventListener('mouseup', handlers.mouseup, true);
  document.addEventListener('click', handlers.click, true);
  document.addEventListener('contextmenu', handlers.contextmenu, true);
  document.addEventListener('wheel', handlers.wheel, true);

  window.__ncbotMouseVisualizerCleanup = (keepRecentMarks = false) => {
    document.removeEventListener('mousemove', handlers.mousemove, true);
    document.removeEventListener('mousedown', handlers.mousedown, true);
    document.removeEventListener('mouseup', handlers.mouseup, true);
    document.removeEventListener('click', handlers.click, true);
    document.removeEventListener('contextmenu', handlers.contextmenu, true);
    document.removeEventListener('wheel', handlers.wheel, true);
    if (cursorHideTimer) window.clearTimeout(cursorHideTimer);
    cursor.classList.remove('visible');
    delete window.__ncbotMouseVisualizerCleanup;

    // คงจุดคลิกล่าสุดไว้ให้เห็นหลังทดสอบจบจน Animation จางหาย
    if (keepRecentMarks && shadow.querySelectorAll('.mark').length) {
      window.setTimeout(() => host.remove(), 4300);
    } else {
      host.remove();
    }
  };
}

function finishMouseVisualizerInPage() {
  try { window.__ncbotMouseVisualizerCleanup?.(true); } catch {}
}

function removeMouseVisualizerInPage() {
  try { window.__ncbotMouseVisualizerCleanup?.(false); } catch {}
  document.getElementById('__ncbot_mouse_visualizer__')?.remove();
  delete window.__ncbotMouseVisualizerCleanup;
}

async function installMouseVisualizer(page) {
  const installFrame = async (frame) => {
    if (page.isClosed()) return;
    await frame.evaluate(installMouseVisualizerInPage).catch(() => {});
  };
  const onFrameAttached = (frame) => { installFrame(frame).catch(() => {}); };
  const onFrameNavigated = (frame) => { installFrame(frame).catch(() => {}); };

  for (const frame of page.frames()) await installFrame(frame);
  page.on('frameattached', onFrameAttached);
  page.on('framenavigated', onFrameNavigated);

  return async () => {
    page.off('frameattached', onFrameAttached);
    page.off('framenavigated', onFrameNavigated);
    for (const frame of page.frames()) {
      await frame.evaluate(finishMouseVisualizerInPage).catch(() => {});
    }
  };
}

async function runPlaywrightScript({
  target,
  code,
  timeoutMs = 30000,
  onLog,
  signal,
  compileWorkflowDsl = false,
  showMouseOverlay = true,
  repeat = false,
  repeatDelayMs = 500
}) {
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
  let removeMouseOverlay = async () => {};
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

    // Overlay อยู่เฉพาะระหว่างงานนี้ และติดตั้งเฉพาะหน้า/iframe ของ Port เป้าหมาย
    if (showMouseOverlay !== false) {
      removeMouseOverlay = await installMouseVisualizer(page);
    } else {
      for (const frame of page.frames()) {
        await frame.evaluate(removeMouseVisualizerInPage).catch(() => {});
      }
    }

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

    // เรียกใช้งานได้สั้น ๆ ด้วย await randomClick(x1, y1, x2, y2)
    const randomClick = createRandomClick(page, ({ x, y }) => {
      logFn(`[Random Click] คลิก 1 ครั้งที่ X=${x}, Y=${y}`, 'success');
    });

    // ค้นหารูปจากคลัง Tab 2 บนภาพหน้าจอปัจจุบัน คืนค่าความเหมือน 0-100
    const iffind = async (filename) => {
      const match = await findImageOnPage(page, filename);
      logFn(`[iffind] ${match.filename}: เหมือน ${match.similarity}% | ตำแหน่ง X=${match.x}, Y=${match.y} | ขนาด ${match.width}x${match.height}`, 'info');
      return match.similarity;
    };

    // คำสั่งเมาส์ที่อิงตำแหน่งกึ่งกลางของภาพที่ค้นพบในคลัง Tab 2
    // ตั้งเกณฑ์เริ่มต้น 80% เพื่อป้องกันคลิกตำแหน่งสุ่มเมื่อไม่พบภาพจริง
    const imageActions = createImageActions({ page, log: logFn, finder: findImageOnPage });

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
      randomClick,
      rc: randomClick,
      iffind,
      ...imageActions,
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

    const executeOneCycle = async () => {
      // A fresh async-function scope per cycle allows scripts containing const/let
      // declarations to be safely repeated in the same browser/CDP connection.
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

      try {
        return await Promise.race([executionPromise, timeoutPromise, cancellationPromise]);
      } finally {
        if (timerId) clearTimeout(timerId);
      }
    };

    if (!repeat) {
      const result = await executeOneCycle();
      logFn(`[PW] รันสคริปต์บน ${targetKey} เสร็จสิ้น`, 'success');
      return { ok: true, result };
    }

    const safeRepeatDelayMs = Math.max(0, Math.min(60000, Number(repeatDelayMs) || 0));
    let cycle = 0;
    while (true) {
      if (signal?.aborted) throw new Error('ผู้ใช้สั่งหยุดการทำงาน');
      cycle += 1;
      logFn(`[PW] เริ่มรอบที่ ${cycle} บน ${targetKey}`, 'info');
      await executeOneCycle();
      logFn(`[PW] จบรอบที่ ${cycle} บน ${targetKey}`, 'success');

      // Clean script-created timers and CDP sessions between cycles to prevent
      // long-running Start All jobs from accumulating handles over time.
      for (const timer of activeTimers) {
        clearTimeout(timer);
        clearInterval(timer);
      }
      activeTimers.clear();
      for (const session of activeCdpSessions) {
        await session.detach().catch(() => {});
      }
      activeCdpSessions.clear();

      let delayTimer = null;
      const delayPromise = new Promise((resolve) => {
        delayTimer = setTimeout(resolve, safeRepeatDelayMs);
      });
      try {
        await Promise.race([delayPromise, cancellationPromise]);
      } finally {
        if (delayTimer) clearTimeout(delayTimer);
      }
    }
  } catch (err) {
    if (err && (err.__ncbotWorkflowControl === 'break' || err.__ncbotWorkflowControl === 'next')) {
      logFn(`[Workflow DSL] จบการทำงานด้วยคำสั่ง ${err.__ncbotWorkflowControl}`, 'warn');
      return { ok: true, control: err.__ncbotWorkflowControl };
    }
    if (signal?.aborted) {
      logFn(`[PW] ได้รับคำสั่งหยุดบน ${targetKey}`, 'warn');
      return { ok: false, cancelled: true, error: 'ผู้ใช้สั่งหยุดการทำงาน' };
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
    await removeMouseOverlay().catch(() => {});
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
