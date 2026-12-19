function createRandomClick(page, onClick = () => {}, random = Math.random) {
  if (!page || !page.mouse || typeof page.mouse.click !== 'function') {
    throw new TypeError('createRandomClick ต้องได้รับ Playwright page ที่มี mouse.click');
  }

  return async function randomClick(x1, y1, x2, y2) {
    const values = [x1, y1, x2, y2].map(Number);
    if (!values.every(Number.isFinite)) {
      throw new TypeError('randomClick ต้องระบุพิกัดตัวเลข 4 ค่า: x1, y1, x2, y2');
    }

    const minX = Math.ceil(Math.min(values[0], values[2]));
    const maxX = Math.floor(Math.max(values[0], values[2]));
    const minY = Math.ceil(Math.min(values[1], values[3]));
    const maxY = Math.floor(Math.max(values[1], values[3]));
    if (minX > maxX || minY > maxY) {
      throw new RangeError('กรอบ Random Click ไม่มีช่วงพิกัดจำนวนเต็มให้สุ่ม');
    }

    const x = minX + Math.min(0.999999999, Math.max(0, Number(random()) || 0)) * (maxX - minX + 1);
    const y = minY + Math.min(0.999999999, Math.max(0, Number(random()) || 0)) * (maxY - minY + 1);
    const point = { x: Math.floor(x), y: Math.floor(y) };

    // หนึ่งการเรียก helper = หนึ่ง Playwright click เท่านั้น
    await page.mouse.click(point.x, point.y);
    onClick(point);
    return point;
  };
}

module.exports = { createRandomClick };
