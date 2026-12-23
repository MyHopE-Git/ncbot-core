const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

function createFakeBrowserHarness() {
  let connectCount = 0;
  let closeCount = 0;
  let clickCount = 0;

  const frame = { evaluate: async () => {} };
  const page = {
    url: () => 'https://nightcamp.app/',
    title: async () => 'NightCamp Test Page',
    frames: () => [frame],
    isClosed: () => false,
    mouse: {
      click: async () => { clickCount += 1; }
    }
  };
  const context = {
    pages: () => [page],
    newCDPSession: async () => ({ send: async () => {}, detach: async () => {} })
  };
  const browser = {
    contexts: () => [context],
    close: async () => { closeCount += 1; }
  };
  const chromium = {
    connectOverCDP: async () => {
      connectCount += 1;
      return browser;
    }
  };

  return {
    chromium,
    get connectCount() { return connectCount; },
    get closeCount() { return closeCount; },
    get clickCount() { return clickCount; }
  };
}

test('Playwright repeat mode reuses one CDP connection and stops cleanly after AbortSignal', async () => {
  const harness = createFakeBrowserHarness();
  const originalLoad = Module._load;
  let runPlaywrightScript;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'playwright') return { chromium: harness.chromium };
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    ({ runPlaywrightScript } = require('./playwrightEdge'));
  } finally {
    Module._load = originalLoad;
  }

  const controller = new AbortController();
  const logs = [];
  const result = await runPlaywrightScript({
    target: { host: '127.0.0.1', port: 9101 },
    code: 'await page.mouse.click(10, 20);',
    timeoutMs: 5000,
    onLog: (_target, message) => {
      logs.push(message);
      if (message.includes('จบรอบที่ 2')) controller.abort();
    },
    signal: controller.signal,
    compileWorkflowDsl: true,
    showMouseOverlay: false,
    repeat: true,
    repeatDelayMs: 0
  });

  assert.equal(result.ok, false);
  assert.equal(result.cancelled, true);
  assert.equal(harness.connectCount, 1, 'the same CDP connection should be reused for repeated cycles');
  assert.equal(harness.closeCount, 1, 'the CDP connection should be closed once when stopped');
  assert.equal(harness.clickCount, 2, 'the saved script should execute exactly twice before stop');
  assert.ok(logs.some((message) => message.includes('เริ่มรอบที่ 1')));
  assert.ok(logs.some((message) => message.includes('จบรอบที่ 2')));
});
