const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let lastRouter = null;
const fakeExpress = {
  Router() {
    const handlers = new Map();
    lastRouter = {
      handlers,
      get(path, handler) { handlers.set(`GET ${path}`, handler); return this; },
      post(path, handler) { handlers.set(`POST ${path}`, handler); return this; },
      put(path, handler) { handlers.set(`PUT ${path}`, handler); return this; }
    };
    return lastRouter;
  }
};

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'express') return fakeExpress;
  return originalLoad.call(this, request, parent, isMain);
};
let createPortsRouter;
try {
  ({ createPortsRouter } = require('./ports.routes'));
} finally {
  Module._load = originalLoad;
}

function responseRecorder() {
  return {
    statusCode: 200,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; }
  };
}

test('POST /control/start-all forwards the selected script and saved targets to the runner', async () => {
  let receivedTargets = null;
  let receivedScriptName = null;
  const runner = {
    startAll: async (targets, scriptName) => {
      receivedTargets = targets;
      receivedScriptName = scriptName;
      return { ok: true, scriptName, started: [{ key: '127.0.0.1:9101' }], skipped: [], failed: [] };
    },
    getRunningKeys: () => []
  };
  const workflowRunner = { isRunning: () => false };
  const router = createPortsRouter({ runner, workflowRunner });
  const handler = router.handlers.get('POST /control/start-all');
  const res = responseRecorder();

  await handler({ body: { scriptName: 'ไป ไข่แม่มังกร' } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.ok, true);
  assert.equal(receivedScriptName, 'ไป ไข่แม่มังกร');
  assert.ok(Array.isArray(receivedTargets));
  assert.ok(receivedTargets.length >= 1);
});

test('POST /control/start-all refuses to start while Workflow is active', async () => {
  let startAllCalled = false;
  const runner = {
    startAll: async () => { startAllCalled = true; return { ok: true }; },
    getRunningKeys: () => []
  };
  const router = createPortsRouter({ runner, workflowRunner: { isRunning: () => true } });
  const res = responseRecorder();

  await router.handlers.get('POST /control/start-all')({ body: { scriptName: 'test' } }, res);

  assert.equal(res.statusCode, 409);
  assert.match(res.payload.error, /Workflow กำลังทำงานอยู่/);
  assert.equal(startAllCalled, false);
});

test('POST /control/stop-all aborts all runner jobs', () => {
  let stopAllCalled = false;
  const runner = {
    stopAll: () => { stopAllCalled = true; return { ok: true, stopping: ['127.0.0.1:9101'] }; },
    getRunningKeys: () => ['127.0.0.1:9101']
  };
  const router = createPortsRouter({ runner, workflowRunner: { isRunning: () => false } });
  const res = responseRecorder();

  router.handlers.get('POST /control/stop-all')({}, res);

  assert.equal(res.statusCode, 200);
  assert.equal(stopAllCalled, true);
  assert.deepEqual(res.payload.stopping, ['127.0.0.1:9101']);
  assert.deepEqual(res.payload.running, ['127.0.0.1:9101']);
});


test('POST /control/start starts only the selected Port and identifies the action as single-Port', async () => {
  let received = null;
  const runner = {
    start: (target, scriptName, options) => {
      received = { target, scriptName, options };
      return { ok: true, targetKey: `${target.host}:${target.port}`, scriptName };
    },
    getRunningKeys: () => ['127.0.0.1:9101']
  };
  const router = createPortsRouter({ runner, workflowRunner: { isRunning: () => false } });
  const res = responseRecorder();

  await router.handlers.get('POST /control/start')({
    body: { targetKey: '127.0.0.1:9101', scriptName: 'ไป ไข่แม่มังกร' }
  }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.ok, true);
  assert.equal(received.scriptName, 'ไป ไข่แม่มังกร');
  assert.equal(received.target.port, 9101);
  assert.deepEqual(received.options, { source: 'script-single' });
});


test('GET /state includes per-Port activity metadata when supported by the runner', () => {
  const activity = {
    '127.0.0.1:9101': { source: 'script-single', scriptName: 'test', phase: 'running' }
  };
  const runner = {
    getRunningKeys: () => ['127.0.0.1:9101'],
    getPortActivities: () => activity
  };
  const router = createPortsRouter({ runner, workflowRunner: { isRunning: () => false } });
  const res = responseRecorder();

  router.handlers.get('GET /state')({}, res);
  assert.deepEqual(res.payload.portActivities, activity);
  assert.deepEqual(res.payload.running, ['127.0.0.1:9101']);
});
