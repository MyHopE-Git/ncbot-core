const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { compileWorkflowScript } = require('./workflowScript');
const { createRandomClick } = require('./playwrightHelpers');

test('plain Playwright script removes Script Studio # comments before vm execution', async () => {
  const clicks = [];
  const page = { mouse: { click: async (x, y) => clicks.push({ x, y }) } };
  const randomClick = createRandomClick(page, () => {}, () => 0.5);
  const source = [
    '# สุ่มคลิกเพียง 1 ครั้งภายในกรอบ X1,Y1 ถึง X2,Y2',
    'await randomClick(206, 178, 259, 220);'
  ].join('\n');

  const compiled = compileWorkflowScript(source);
  const wrapped = `(async () => {\n${compiled}\n})()`;
  const context = vm.createContext({ randomClick });
  await vm.runInContext(wrapped, context);

  assert.equal(clicks.length, 1);
  assert.ok(clicks[0].x >= 206 && clicks[0].x <= 259);
  assert.ok(clicks[0].y >= 178 && clicks[0].y <= 220);
  assert.doesNotMatch(compiled, /^\s*#/m);
});

test('workflow DSL also strips # comments while compiling DSL commands', () => {
  const compiled = compileWorkflowScript('# comment\nlog hello\n# another comment');
  assert.match(compiled, /console\.log\(\"hello\"\);/);
  assert.doesNotMatch(compiled, /^\s*#/m);
});
test('iffind DSL checks image similarity threshold and supports next/else/break', async () => {
  const source = [
    'iffind test.png > 80%',
    '  log เหมือนเกิน 80',
    '  next',
    'else',
    '  log เหมือนต่ำกว่า 80',
    '  break',
    'end if'
  ].join('\n');
  const compiled = compileWorkflowScript(source);
  assert.match(compiled, /await iffind\("test\.png"\) > 80/);

  const messages = [];
  const context = vm.createContext({
    iffind: async (name) => { assert.equal(name, 'test.png'); return 92; },
    console: { log: (message) => messages.push(message) },
    __ncbotControl: (action) => Object.assign(new Error(action), { __ncbotWorkflowControl: action })
  });
  await assert.rejects(() => vm.runInContext(`(async()=>{${compiled}})()`, context), (err) => err.__ncbotWorkflowControl === 'next');
  assert.deepEqual(messages, ['เหมือนเกิน 80']);
});

test('iffind DSL takes else branch and emits break when similarity is below threshold', async () => {
  const compiled = compileWorkflowScript('iffind test.png >= 80%\n log yes\nelse\n log ต่ำกว่าเกณฑ์\n break\nend if');
  const messages = [];
  const context = vm.createContext({
    iffind: async () => 37,
    console: { log: (message) => messages.push(message) },
    __ncbotControl: (action) => Object.assign(new Error(action), { __ncbotWorkflowControl: action })
  });
  await assert.rejects(() => vm.runInContext(`(async()=>{${compiled}})()`, context), (err) => err.__ncbotWorkflowControl === 'break');
  assert.deepEqual(messages, ['ต่ำกว่าเกณฑ์']);
});


test('image action DSL compiles Thai and space-containing PNG filenames to Playwright helpers', () => {
  const source = [
    'clickimg ภาพ มังกร.png',
    'dclickimg "test image.png"',
    'rclickimg test.png',
    'drclickimg test.png',
    'moveimg test.png'
  ].join('\n');
  const compiled = compileWorkflowScript(source);
  assert.match(compiled, /await clickimg\("ภาพ มังกร\.png"\);/);
  assert.match(compiled, /await dclickimg\("test image\.png"\);/);
  assert.match(compiled, /await rclickimg\("test\.png"\);/);
  assert.match(compiled, /await drclickimg\("test\.png"\);/);
  assert.match(compiled, /await moveimg\("test\.png"\);/);
});

test('image action DSL invokes the matching helper for every command', async () => {
  const source = [
    'clickimg test.png',
    'dclickimg test.png',
    'rclickimg test.png',
    'drclickimg test.png',
    'moveimg test.png'
  ].join('\n');
  const compiled = compileWorkflowScript(source);
  const calls = [];
  const sandbox = Object.fromEntries(
    ['clickimg', 'dclickimg', 'rclickimg', 'drclickimg', 'moveimg'].map((name) => [
      name,
      async (filename) => calls.push([name, filename])
    ])
  );
  await vm.runInContext(`(async()=>{${compiled}})()`, vm.createContext(sandbox));
  assert.deepEqual(calls, [
    ['clickimg', 'test.png'],
    ['dclickimg', 'test.png'],
    ['rclickimg', 'test.png'],
    ['drclickimg', 'test.png'],
    ['moveimg', 'test.png']
  ]);
});

test('iffind DSL accepts Thai filenames containing spaces', () => {
  const compiled = compileWorkflowScript('iffind "ภาพ มังกร.png" >= 80%\n log พบ\nend if');
  assert.match(compiled, /await iffind\("ภาพ มังกร\.png"\) >= 80/);
});
