const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizePngName } = require('./fileNames');

test('sanitizePngName preserves Thai PNG names', () => {
  assert.equal(sanitizePngName('ภาพ มังกร.png'), 'ภาพ มังกร.png');
});

test('sanitizePngName normalizes Unicode and removes unsafe path characters', () => {
  assert.equal(sanitizePngName('../ภาพ:ทดสอบ.png'), 'ภาพ_ทดสอบ.png');
  assert.equal(sanitizePngName('folder\\รูป.png'), 'รูป.png');
});

test('sanitizePngName produces a safe fallback for blank names and Windows reserved names', () => {
  assert.match(sanitizePngName('...'), /^cap_\d+\.png$/);
  assert.equal(sanitizePngName('CON.png'), '_CON.png');
});
