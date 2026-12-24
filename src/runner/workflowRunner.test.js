const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorkflowRunner } = require('./workflowRunner');

const workflowConfig = {
  settings: { repeat: false, intervalSeconds: 60, mouseOverlayEnabled: false },
  groups: [
    { id: 'a', name: 'กลุ่ม 9101', targetKey: '127.0.0.1:9101', steps: ['งาน'], order: 1, enabled: true },
    { id: 'b', name: 'กลุ่ม 9102', targetKey: '127.0.0.1:9102', steps: ['งาน'], order: 2, enabled: true }
  ]
};
const savedTargets = [
  { host: '127.0.0.1', port: 9101, enabled: true },
  { host: '127.0.0.1', port: 9102, enabled: true }
];

function nextTurn() { return new Promise((resolve) => setImmediate(resolve)); }

test('Workflow publishes the active Port and queued Port targets for Tab 1 status', async () => {
  const resolvers = [];
  const runner = createWorkflowRunner({
    getWorkflows: () => workflowConfig,
    getScripts: () => ({ งาน: ['console.log("ok");'] }),
    getTargets: () => savedTargets,
    onLog: () => {},
    onStatusChange: () => {},
    runScript: () => new Promise((resolve) => resolvers.push(resolve))
  });

  const started = runner.start();
  assert.equal(started.ok, true);
  await nextTurn();
  await nextTurn();

  let status = runner.getStatus();
  assert.equal(status.running, true);
  assert.equal(status.phase, 'running-group');
  assert.equal(status.currentTarget, '127.0.0.1:9101');
  assert.deepEqual(status.queuedTargets, ['127.0.0.1:9102']);
  assert.equal(resolvers.length, 1);

  resolvers[0]({ ok: true });
  await nextTurn();
  await nextTurn();

  status = runner.getStatus();
  assert.equal(status.currentTarget, '127.0.0.1:9102');
  assert.deepEqual(status.queuedTargets, []);
  assert.equal(resolvers.length, 2);

  resolvers[1]({ ok: true });
  await nextTurn();
  await nextTurn();
  assert.equal(runner.getStatus().running, false);
  assert.deepEqual(runner.getStatus().queuedTargets, []);
});
