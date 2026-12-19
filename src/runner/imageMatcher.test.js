const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { CAPTURES_DIR } = require('../utils/storage');
const { decodePng, findImageOnPage } = require('./imageMatcher');

function makePng(width, height, pixels) {
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const byte of buf) {
      c ^= byte;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const name = Buffer.from(type);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0); name.copy(out, 4); data.copy(out, 8);
    out.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1); raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const p = pixels[(y * width) + x];
      const i = row + 1 + x * 4;
      raw[i] = p[0]; raw[i+1] = p[1]; raw[i+2] = p[2]; raw[i+3] = 255;
    }
  }
  return Buffer.concat([
    Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))
  ]);
}

test('PNG decoder reads RGBA pixels and iffind locates a saved Tab 2 image', async () => {
  fs.mkdirSync(CAPTURES_DIR, { recursive: true });
  const filename = `__iffind_test_${process.pid}.png`;
  const fullPath = path.join(CAPTURES_DIR, filename);
  const refPixels = [
    [255,0,0], [0,255,0],
    [0,0,255], [255,255,0]
  ];
  const screenPixels = Array.from({ length: 36 }, () => [0,0,0]);
  // Place the 2x2 reference at x=2,y=1 in a 6x6 viewport.
  for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) screenPixels[(y + 1) * 6 + x + 2] = refPixels[y * 2 + x];
  const refBuffer = makePng(2, 2, refPixels);
  const screenBuffer = makePng(6, 6, screenPixels);
  fs.writeFileSync(fullPath, refBuffer);
  try {
    const decoded = decodePng(refBuffer);
    assert.equal(decoded.width, 2);
    assert.deepEqual([...decoded.data.subarray(0, 4)], [255,0,0,255]);
    const result = await findImageOnPage({ screenshot: async () => screenBuffer }, filename);
    assert.equal(result.similarity, 100);
    assert.equal(result.x, 2);
    assert.equal(result.y, 1);
  } finally {
    fs.unlinkSync(fullPath);
  }
});
