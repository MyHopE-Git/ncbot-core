const test = require('node:test');
const assert = require('node:assert/strict');
const { createRandomClick } = require('./playwrightHelpers');

test('randomClick สุ่มในกรอบและสั่ง Playwright click เพียงหนึ่งครั้ง', async () => {
  const clicks = [];
  const logs = [];
  const page = { mouse: { click: async (x, y) => clicks.push({ x, y }) } };
  const values = [0.999, 0.5];
  const randomClick = createRandomClick(page, (point) => logs.push(point), () => values.shift());

  const result = await randomClick(10, 20, 12, 22);

  assert.deepEqual(result, { x: 12, y: 21 });
  assert.deepEqual(clicks, [{ x: 12, y: 21 }]);
  assert.equal(clicks.length, 1);
  assert.deepEqual(logs, [{ x: 12, y: 21 }]);
});

test('randomClick รองรับมุมพิกัดกลับด้าน', async () => {
  const clicks = [];
  const page = { mouse: { click: async (x, y) => clicks.push({ x, y }) } };
  const randomClick = createRandomClick(page, () => {}, () => 0);

  await randomClick(232, 305, 201, 293);

  assert.deepEqual(clicks, [{ x: 201, y: 293 }]);
});

test('randomClick ปฏิเสธพิกัดไม่ถูกต้องและไม่ส่ง click', async () => {
  const clicks = [];
  const page = { mouse: { click: async (x, y) => clicks.push({ x, y }) } };
  const randomClick = createRandomClick(page);

  await assert.rejects(() => randomClick('x', 10, 20, 30), /พิกัดตัวเลข/);
  assert.equal(clicks.length, 0);
});
