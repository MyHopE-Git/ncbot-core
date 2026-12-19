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
