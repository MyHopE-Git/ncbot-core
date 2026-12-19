const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { CAPTURES_DIR } = require('../utils/storage');

const referenceCache = new Map();

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
}

function decodePng(input) {
  const buf = Buffer.isBuffer(input) ? input : fs.readFileSync(input);
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(signature)) throw new Error('ไฟล์รูปไม่ใช่ PNG ที่ถูกต้อง');
  let offset = 8, width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat = [];
  let palette = null, transparency = null;
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset); offset += 4;
    const type = buf.toString('ascii', offset, offset + 4); offset += 4;
    if (offset + length + 4 > buf.length) throw new Error('ข้อมูล PNG ไม่สมบูรณ์');
    const data = buf.subarray(offset, offset + length); offset += length + 4;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') transparency = data;
    else if (type === 'IEND') break;
  }
  if (!width || !height || bitDepth !== 8 || interlace !== 0) throw new Error('รองรับ PNG แบบ 8-bit และ non-interlaced เท่านั้น');
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 })[colorType];
  if (!channels) throw new Error(`ไม่รองรับ PNG color type ${colorType}`);
  const stride = width * channels;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  if (raw.length < (stride + 1) * height) throw new Error('ข้อมูลพิกเซล PNG ไม่ครบ');
  const unpacked = Buffer.alloc(stride * height);
  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    const rowStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const value = raw[src++];
      const left = x >= channels ? unpacked[rowStart + x - channels] : 0;
      const up = y ? unpacked[rowStart - stride + x] : 0;
      const upLeft = y && x >= channels ? unpacked[rowStart - stride + x - channels] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = Math.floor((left + up) / 2);
      else if (filter === 4) predictor = paeth(left, up, upLeft);
      else if (filter !== 0) throw new Error(`PNG filter ${filter} ไม่รองรับ`);
      unpacked[rowStart + x] = (value + predictor) & 255;
    }
  }
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0, p = 0; i < width * height; i++, p += channels) {
    const q = i * 4;
    if (colorType === 6) { rgba[q] = unpacked[p]; rgba[q+1] = unpacked[p+1]; rgba[q+2] = unpacked[p+2]; rgba[q+3] = unpacked[p+3]; }
    else if (colorType === 2) { rgba[q] = unpacked[p]; rgba[q+1] = unpacked[p+1]; rgba[q+2] = unpacked[p+2]; rgba[q+3] = 255; }
    else if (colorType === 0) { rgba[q] = rgba[q+1] = rgba[q+2] = unpacked[p]; rgba[q+3] = 255; }
    else if (colorType === 4) { rgba[q] = rgba[q+1] = rgba[q+2] = unpacked[p]; rgba[q+3] = unpacked[p+1]; }
    else {
      const index = unpacked[p], pi = index * 3;
      if (!palette || pi + 2 >= palette.length) throw new Error('PNG palette ไม่สมบูรณ์');
      rgba[q] = palette[pi]; rgba[q+1] = palette[pi+1]; rgba[q+2] = palette[pi+2];
      rgba[q+3] = transparency && index < transparency.length ? transparency[index] : 255;
    }
  }
  return { width, height, data: rgba };
}

function getReference(filename) {
  const name = path.basename(String(filename || '').trim());
  if (!name || name !== String(filename || '').trim() || !name.toLowerCase().endsWith('.png')) {
    throw new Error('iffind ต้องระบุชื่อไฟล์ .png ที่อยู่ในคลังรูป Tab 2 เช่น iffind test.png > 80%');
  }
  const fullPath = path.resolve(CAPTURES_DIR, name);
  if (!fullPath.startsWith(path.resolve(CAPTURES_DIR) + path.sep) || !fs.existsSync(fullPath)) {
    throw new Error(`ไม่พบรูป "${name}" ในคลังรูป Tab 2`);
  }
  const stat = fs.statSync(fullPath);
  const cached = referenceCache.get(fullPath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.image;
  const image = decodePng(fullPath);
  referenceCache.set(fullPath, { mtimeMs: stat.mtimeMs, size: stat.size, image });
  return image;
}

function similarityAt(screen, ref, x, y, sampleStep) {
  let error = 0, count = 0;
  for (let ry = 0; ry < ref.height; ry += sampleStep) {
    let si = ((y + ry) * screen.width + x) * 4;
    let ri = (ry * ref.width) * 4;
    for (let rx = 0; rx < ref.width; rx += sampleStep) {
      const sa = screen.data[si + 3], ra = ref.data[ri + 3];
      if (sa > 16 && ra > 16) {
        error += Math.abs(screen.data[si] - ref.data[ri]);
        error += Math.abs(screen.data[si + 1] - ref.data[ri + 1]);
        error += Math.abs(screen.data[si + 2] - ref.data[ri + 2]);
        count += 3;
      }
      si += sampleStep * 4; ri += sampleStep * 4;
    }
  }
  return count ? Math.max(0, 100 * (1 - error / (count * 255))) : 0;
}

async function findImageOnPage(page, filename) {
  const ref = getReference(filename);
  const shot = await page.screenshot({ type: 'png', fullPage: false, animations: 'disabled' });
  const screen = decodePng(shot);
  if (ref.width > screen.width || ref.height > screen.height) {
    throw new Error(`รูปอ้างอิง ${ref.width}x${ref.height}px ใหญ่กว่า Viewport ${screen.width}x${screen.height}px`);
  }
  // Sampling keeps matching responsive on large game viewports while retaining a useful pixel score.
  const sampleStep = Math.max(1, Math.floor(Math.sqrt((ref.width * ref.height) / 700)));
  const scanStep = 4;
  let best = { score: -1, x: 0, y: 0 };
  const maxX = screen.width - ref.width, maxY = screen.height - ref.height;
  for (let y = 0; y <= maxY; y += scanStep) {
    for (let x = 0; x <= maxX; x += scanStep) {
      const score = similarityAt(screen, ref, x, y, sampleStep);
      if (score > best.score) best = { score, x, y };
      if (score >= 99.95) return { found: true, similarity: 100, x, y, width: ref.width, height: ref.height, filename };
    }
  }
  // Refine a small neighborhood around the best coarse candidate.
  const coarse = best;
  for (let y = Math.max(0, coarse.y - 2); y <= Math.min(maxY, coarse.y + 2); y++) {
    for (let x = Math.max(0, coarse.x - 2); x <= Math.min(maxX, coarse.x + 2); x++) {
      const score = similarityAt(screen, ref, x, y, sampleStep);
      if (score > best.score) best = { score, x, y };
    }
  }
  return { found: true, similarity: Number(best.score.toFixed(2)), x: best.x, y: best.y, width: ref.width, height: ref.height, filename };
}

module.exports = { decodePng, findImageOnPage };
