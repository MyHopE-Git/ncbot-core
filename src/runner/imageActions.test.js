const test = require('node:test');
const assert = require('node:assert/strict');
const { createImageActions } = require('./imageActions');

function makeHarness(similarity = 94) {
  const calls = [];
  const logs = [];
  const page = {
    mouse: {
      click: async (...args) => calls.push({ type: 'click', args }),
      move: async (...args) => calls.push({ type: 'move', args })
    }
  };
  const finder = async (_page, filename) => ({
    found: true, filename, similarity, x: 40, y: 20, width: 12, height: 10
  });
  const actions = createImageActions({ page, finder, log: (message, level) => logs.push({ message, level }) });
  return { calls, logs, actions };
}

test('image mouse commands act at the center of the matched image', async () => {
  const { calls, actions } = makeHarness();
  await actions.clickimg('test.png');
  await actions.dclickimg('test.png');
  await actions.rclickimg('test.png');
  await actions.drclickimg('test.png');
  await actions.moveimg('test.png');

  assert.deepEqual(calls, [
    { type: 'click', args: [46, 25, { button: 'left', clickCount: 1 }] },
    { type: 'click', args: [46, 25, { button: 'left', clickCount: 2 }] },
    { type: 'click', args: [46, 25, { button: 'right', clickCount: 1 }] },
    { type: 'click', args: [46, 25, { button: 'right', clickCount: 2 }] },
    { type: 'move', args: [46, 25] }
  ]);
});

test('image mouse commands do not click when similarity is below the default 80% guard', async () => {
  const { calls, logs, actions } = makeHarness(62.5);
  const result = await actions.clickimg('test.png');
  assert.equal(result.actionPerformed, false);
  assert.equal(calls.length, 0);
  assert.equal(logs.at(-1).level, 'warn');
});

test('image mouse commands accept a custom similarity threshold', async () => {
  const { calls, actions } = makeHarness(87);
  await actions.moveimg('test.png', 85);
  assert.equal(calls.length, 1);
  await actions.moveimg('test.png', 90);
  assert.equal(calls.length, 1);
});
