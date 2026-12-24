const test = require('node:test');
const assert = require('node:assert/strict');
const { createScriptRunner } = require('./scriptRunner');

const targets = [
  { id: 'a', name: 'Bot-9101', host: '127.0.0.1', port: 9101, enabled: true },
  { id: 'b', name: 'Bot-9102', host: '127.0.0.1', port: 9102, enabled: true },
  { id: 'c', name: 'Bot-9103', host: '127.0.0.1', port: 9103, enabled: false }
];

const scripts = {
  'สคริปต์ทดสอบ': [
    '# comment',
    'const value = 1;',
    'await page.waitForTimeout(value);'
  ]
};

function nextTurn() {
  return new Promise((resolve) => setImmediate(resolve));
}

test('Start Script All starts every enabled Port concurrently using the selected Playwright script', async () => {
  let active = 0;
  let maxActive = 0;
  const calls = [];
  const runner = createScriptRunner({
    getScripts: () => scripts,
    onLog: () => {},
    onStatusChange: () => {},
    runScript: (options) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      calls.push(options);
      return new Promise((resolve) => {
        const finish = () => {
          active -= 1;
          resolve({ ok: false, cancelled: true, error: 'ผู้ใช้สั่งหยุดการทำงาน' });
        };
        if (options.signal.aborted) finish();
        else options.signal.addEventListener('abort', finish, { once: true });
      });
    }
  });

  const result = await runner.startAll(targets, 'สคริปต์ทดสอบ');
  await nextTurn();

  assert.equal(result.ok, true);
  assert.equal(result.started.length, 2);
  assert.equal(result.skipped.length, 0);
  assert.equal(result.failed.length, 0);
  assert.equal(maxActive, 2, 'both Playwright jobs should be active at the same time');
  assert.deepEqual(calls.map((call) => call.target.port).sort(), [9101, 9102]);
  for (const call of calls) {
    assert.equal(call.code, scripts['สคริปต์ทดสอบ'].join('\n'));
    assert.equal(call.compileWorkflowDsl, true);
    assert.equal(call.repeat, true);
    assert.equal(call.repeatDelayMs, 500);
    assert.equal(call.timeoutMs, 300000);
    assert.equal(call.showMouseOverlay, false);
  }
  assert.deepEqual(runner.getRunningKeys().sort(), ['127.0.0.1:9101', '127.0.0.1:9102']);

  const stopResult = runner.stopAll();
  assert.equal(stopResult.stopping.length, 2);
  await nextTurn();
  await nextTurn();
  assert.deepEqual(runner.getRunningKeys(), []);
});

test('a Port failure does not prevent other Ports from continuing', async () => {
  let resolveSecond;
  const runner = createScriptRunner({
    getScripts: () => scripts,
    onLog: () => {},
    onStatusChange: () => {},
    runScript: ({ target, signal }) => {
      if (target.port === 9101) {
        return Promise.resolve({ ok: false, error: 'CDP connection failed' });
      }
      return new Promise((resolve) => {
        resolveSecond = resolve;
        signal.addEventListener('abort', () => resolve({ ok: false, cancelled: true }), { once: true });
      });
    }
  });

  const result = await runner.startAll(targets, 'สคริปต์ทดสอบ');
  await nextTurn();
  await nextTurn();

  assert.equal(result.started.length, 2);
  assert.deepEqual(runner.getRunningKeys(), ['127.0.0.1:9102']);

  runner.stopAll();
  await nextTurn();
  await nextTurn();
  assert.equal(typeof resolveSecond, 'function');
  assert.deepEqual(runner.getRunningKeys(), []);
});

test('Start Script All rejects missing scripts and does not start any Port', async () => {
  let runCount = 0;
  const runner = createScriptRunner({
    getScripts: () => scripts,
    onLog: () => {},
    onStatusChange: () => {},
    runScript: async () => {
      runCount += 1;
      return { ok: true };
    }
  });

  const missing = await runner.startAll(targets, 'ไม่มีสคริปต์');
  assert.equal(missing.ok, false);
  assert.match(missing.error, /ไม่พบสคริปต์/);
  assert.deepEqual(runner.getRunningKeys(), []);
  assert.equal(runCount, 0);

  const noPorts = await runner.startAll(targets.map((target) => ({ ...target, enabled: false })), 'สคริปต์ทดสอบ');
  assert.equal(noPorts.ok, false);
  assert.match(noPorts.error, /ไม่มี Port/);
});

test('Start Script All skips already-running Ports and starts the remaining ones', async () => {
  const controllers = [];
  const runner = createScriptRunner({
    getScripts: () => scripts,
    onLog: () => {},
    onStatusChange: () => {},
    runScript: ({ signal }) => new Promise((resolve) => {
      controllers.push(signal);
      signal.addEventListener('abort', () => resolve({ ok: false, cancelled: true }), { once: true });
    })
  });

  const first = runner.start(targets[0], 'สคริปต์ทดสอบ');
  assert.equal(first.ok, true);
  const all = await runner.startAll(targets, 'สคริปต์ทดสอบ');
  await nextTurn();

  assert.equal(all.started.length, 1);
  assert.equal(all.skipped.length, 1);
  assert.equal(all.skipped[0].key, '127.0.0.1:9101');
  assert.deepEqual(runner.getRunningKeys().sort(), ['127.0.0.1:9101', '127.0.0.1:9102']);

  runner.stopAll();
  await nextTurn();
  await nextTurn();
  assert.ok(controllers.every((signal) => signal.aborted));
  assert.deepEqual(runner.getRunningKeys(), []);
});

test('a dedicated Port Worker is created for each enabled Port and supports independent stop', async () => {
  const { createPortWorker } = require('./portWorker');
  const workers = new Map();
  const logs = [];
  const eightTargets = Array.from({ length: 8 }, (_, index) => ({
    id: String(index + 1), name: `Port-${9101 + index}`, host: '127.0.0.1', port: 9101 + index, enabled: true
  }));
  const runner = createScriptRunner({
    getScripts: () => scripts,
    onLog: (...args) => logs.push(args),
    onStatusChange: () => {},
    runScript: ({ signal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve({ ok: false, cancelled: true }), { once: true });
    }),
    workerFactory: (options, execute) => {
      const worker = createPortWorker({ options, execute });
      workers.set(`${options.target.host}:${options.target.port}`, worker);
      return worker;
    }
  });

  const started = await runner.startAll(eightTargets, 'สคริปต์ทดสอบ');
  await nextTurn();
  assert.equal(started.started.length, 8);
  assert.equal(workers.size, 8);
  assert.equal(runner.getRunningKeys().length, 8);
  assert.ok(logs.some(([key, message]) => key === '127.0.0.1:9108' && /เริ่มสคริปต์/.test(message)));

  assert.equal(runner.stop('127.0.0.1:9108').ok, true);
  await nextTurn();
  await nextTurn();
  assert.equal(runner.getRunningKeys().includes('127.0.0.1:9108'), false);
  assert.equal(runner.getRunningKeys().length, 7);

  runner.stopAll();
  await nextTurn();
  await nextTurn();
  assert.deepEqual(runner.getRunningKeys(), []);
});


test('per-Port activity records source, script name and independent stopping state', async () => {
  let finish;
  const changes = [];
  const runner = createScriptRunner({
    getScripts: () => scripts,
    onLog: () => {},
    onStatusChange: (keys, activities) => changes.push({ keys, activities }),
    runScript: ({ signal }) => new Promise((resolve) => {
      finish = resolve;
      signal.addEventListener('abort', () => resolve({ ok: false, cancelled: true }), { once: true });
    })
  });

  const started = runner.start(targets[0], 'สคริปต์ทดสอบ', { source: 'script-single' });
  assert.equal(started.ok, true);
  assert.equal(runner.getPortActivities()['127.0.0.1:9101'].source, 'script-single');
  assert.equal(runner.getPortActivities()['127.0.0.1:9101'].phase, 'starting');

  await nextTurn();
  assert.equal(runner.getPortActivities()['127.0.0.1:9101'].phase, 'running');

  assert.equal(runner.stop('127.0.0.1:9101').ok, true);
  assert.equal(runner.getPortActivities()['127.0.0.1:9101'].phase, 'stopping');
  await nextTurn();
  await nextTurn();
  assert.deepEqual(runner.getPortActivities(), {});
  assert.ok(changes.some((change) => change.activities['127.0.0.1:9101']?.phase === 'stopping'));
  assert.equal(typeof finish, 'function');
});

test('Start Script All tags each active Port with the Start Script All source', async () => {
  const runner = createScriptRunner({
    getScripts: () => scripts,
    onLog: () => {},
    onStatusChange: () => {},
    runScript: ({ signal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve({ ok: false, cancelled: true }), { once: true });
    })
  });

  const result = await runner.startAll(targets.slice(0, 2), 'สคริปต์ทดสอบ');
  assert.equal(result.ok, true);
  await nextTurn();
  const activity = runner.getPortActivities();
  assert.equal(activity['127.0.0.1:9101'].source, 'script-all');
  assert.equal(activity['127.0.0.1:9102'].source, 'script-all');
  runner.stopAll();
  await nextTurn();
  await nextTurn();
  assert.deepEqual(runner.getPortActivities(), {});
});
