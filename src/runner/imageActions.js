const { findImageOnPage } = require('./imageMatcher');

/**
 * Creates image-relative mouse actions for a Playwright page.
 * The default 80% guard prevents clicking the best-scoring random region when
 * the reference image is not actually visible on screen.
 */
function createImageActions({ page, log = () => {}, finder = findImageOnPage } = {}) {
  if (!page || !page.mouse) {
    throw new TypeError('createImageActions ต้องได้รับ Playwright page ที่มี mouse');
  }

  async function locate(filename, actionName, minSimilarity = 80) {
    const threshold = Number(minSimilarity);
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
      throw new RangeError('ค่า minSimilarity ต้องอยู่ระหว่าง 0 ถึง 100');
    }

    const match = await finder(page, filename);
    const details = `${match.filename}: ${match.similarity}% | X=${match.x}, Y=${match.y} | ${match.width}x${match.height}`;
    if (Number(match.similarity) < threshold) {
      log(`[${actionName}] ไม่ดำเนินการ เพราะคะแนน ${match.similarity}% ต่ำกว่าเกณฑ์ ${threshold}% (${details})`, 'warn');
      return { ...match, actionPerformed: false, centerX: null, centerY: null };
    }

    const centerX = Math.round(Number(match.x) + Number(match.width) / 2);
    const centerY = Math.round(Number(match.y) + Number(match.height) / 2);
    if (![centerX, centerY].every(Number.isFinite)) {
      throw new Error(`[${actionName}] ตำแหน่งภาพที่ค้นหาได้ไม่ถูกต้อง`);
    }
    return { ...match, actionPerformed: true, centerX, centerY };
  }

  async function runMouseAction(actionName, filename, minSimilarity, action) {
    const match = await locate(filename, actionName, minSimilarity);
    if (!match.actionPerformed) return match;
    await action(match.centerX, match.centerY);
    log(`[${actionName}] ${match.filename} ที่ X=${match.centerX}, Y=${match.centerY} | เหมือน ${match.similarity}%`, 'success');
    return match;
  }

  return {
    clickimg: (filename, minSimilarity = 80) => runMouseAction(
      'clickimg', filename, minSimilarity,
      (x, y) => page.mouse.click(x, y, { button: 'left', clickCount: 1 })
    ),
    dclickimg: (filename, minSimilarity = 80) => runMouseAction(
      'dclickimg', filename, minSimilarity,
      (x, y) => page.mouse.click(x, y, { button: 'left', clickCount: 2 })
    ),
    rclickimg: (filename, minSimilarity = 80) => runMouseAction(
      'rclickimg', filename, minSimilarity,
      (x, y) => page.mouse.click(x, y, { button: 'right', clickCount: 1 })
    ),
    drclickimg: (filename, minSimilarity = 80) => runMouseAction(
      'drclickimg', filename, minSimilarity,
      (x, y) => page.mouse.click(x, y, { button: 'right', clickCount: 2 })
    ),
    moveimg: (filename, minSimilarity = 80) => runMouseAction(
      'moveimg', filename, minSimilarity,
      (x, y) => page.mouse.move(x, y)
    )
  };
}

module.exports = { createImageActions };
