/**
 * Reads the current game weight using the same sources as the supplied F9
 * console script, without installing its alarms, overlay, keyboard handlers,
 * farm detector, or any other unrelated behavior.
 *
 * Read order:
 *   1. #iv-weight / #iv-weight-t
 *   2. Small DOM text elements containing "น้ำหนัก"
 *   3. Nearby body text
 *   4. Recent text observed from Canvas fillText/strokeText (10s freshness)
 */

async function readGameWeight(page, options = {}) {
  const attempts = Math.max(1, Math.min(5, Number(options.attempts) || 3));
  const retryDelayMs = Math.max(0, Math.min(2000, Number(options.retryDelayMs) || 250));

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (page.isClosed?.()) {
      throw new Error('หน้าเกมถูกปิด ไม่สามารถอ่านน้ำหนักได้');
    }

    const result = await page.evaluate(() => {
      const READER_KEY = '__NCBOT_WEIGHT_READER_V1__';

      const normalizeText = (value) =>
        String(value || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();

      const parseNum = (value) => {
        if (typeof value !== 'string') return null;
        const number = parseInt(value.replace(/,/g, ''), 10);
        return Number.isFinite(number) ? number : null;
      };

      const isIgnoredNoiseText = (text) =>
        /ปาร์ตี้|กระดานรายวัน|ล่าอัศวิน|ส่งส้อมจิ๋ว|ตัวละคร\s*\d+\s*\/\s*\d+|อุปกรณ์\s*\d+\s*\/\s*\d+|Lv\s*\d+.*ธาตุ|อมตะ/i.test(text);

      const isReasonablePercentForRatio = (percent, current, max) => {
        if (!Number.isFinite(percent) || percent < 0 || percent > 100) return false;
        if (!Number.isFinite(current) || !Number.isFinite(max) || max <= 0) return true;
        return Math.abs(percent - ((current / max) * 100)) <= 15;
      };

      const parseWeightObject = (rawText, source = 'unknown') => {
        const text = normalizeText(rawText);
        if (!text || isIgnoredNoiseText(text)) return null;

        const weightLabelRegex =
          /น้ำหนัก\s*[:\-]?\s*(?:(\d+(?:\.\d+)?)%\s*)?(?:(\d{1,3}(?:,\d{3})+|\d+)\s*\/\s*(\d{1,3}(?:,\d{3})+|\d+))?(?:\s*\(?(\d+(?:\.\d+)?)%\)?)?/i;
        const ratioThenPctRegex =
          /(?:^|[^\d,])(\d{1,3}(?:,\d{3})+|\d+)\s*\/\s*(\d{1,3}(?:,\d{3})+|\d+)[\s\S]{0,90}?(\d+(?:\.\d+)?)%(?=\s*(?:[·•|\-]|(?:ถึง|เกิน)\s*\d+%|$|\n|\r))/;

        const labelled = text.match(weightLabelRegex);
        if (labelled) {
          const pctA = labelled[1] ? parseFloat(labelled[1]) : null;
          const current = labelled[2] ? parseNum(labelled[2]) : null;
          const max = labelled[3] ? parseNum(labelled[3]) : null;
          const pctB = labelled[4] ? parseFloat(labelled[4]) : null;

          let percent = pctA ?? pctB;
          if (percent === null && current !== null && max !== null && max > 0) {
            percent = Math.round((current / max) * 100);
          }

          if (percent !== null && Number.isFinite(percent) && percent >= 0 && percent <= 100) {
            if (current !== null && max !== null) {
              if (max <= 0 || current < 0 || !isReasonablePercentForRatio(percent, current, max)) {
                return null;
              }
            }
            return {
              percent,
              current,
              max,
              raw: labelled[0].trim(),
              source,
              pattern: 'weight-label',
              updatedAt: Date.now()
            };
          }
        }

        const ratio = text.match(ratioThenPctRegex);
        if (ratio) {
          const current = parseNum(ratio[1]);
          const max = parseNum(ratio[2]);
          const percent = parseFloat(ratio[3]);
          if (
            current !== null &&
            max !== null &&
            max > 0 &&
            current >= 0 &&
            isReasonablePercentForRatio(percent, current, max)
          ) {
            return {
              percent,
              current,
              max,
              raw: ratio[0].trim(),
              source,
              pattern: 'ratio-then-pct',
              updatedAt: Date.now()
            };
          }
        }
        return null;
      };

      // Install a lightweight Canvas text observer once per page. This is only
      // the weight extraction part of the supplied console script.
      let reader = window[READER_KEY];
      if (!reader) {
        reader = { last: null, patches: [] };
        window[READER_KEY] = reader;
      }

      // Re-check the wrappers on every read. Another console helper may restore
      // Canvas prototypes after this reader was first installed.
      const constructors = [
        window.CanvasRenderingContext2D,
        window.OffscreenCanvasRenderingContext2D
      ];

      for (const Ctx of constructors) {
        if (!Ctx || !Ctx.prototype) continue;
        for (const method of ['fillText', 'strokeText']) {
          const original = Ctx.prototype[method];
          if (typeof original !== 'function' || original.__ncbotWeightWrapped) continue;

          const wrapped = function (text, ...rest) {
            if (typeof text === 'string') {
              const parsed = parseWeightObject(text, 'canvas');
              if (parsed) reader.last = parsed;
            }
            return original.call(this, text, ...rest);
          };
          wrapped.__ncbotWeightWrapped = true;
          Ctx.prototype[method] = wrapped;
          reader.patches.push({ proto: Ctx.prototype, method, original, wrapped });
        }
      }

      // 1. Direct game HUD elements.
      for (const id of ['iv-weight', 'iv-weight-t']) {
        const element = document.getElementById(id);
        if (element) {
          const parsed = parseWeightObject(element.innerText || element.textContent || '', `#${id}`);
          if (parsed) {
            reader.last = parsed;
            return parsed;
          }
        }
      }

      // 2. Search compact DOM elements, preferring the smallest complete match.
      const candidates = document.querySelectorAll('div, span, p, b, strong, label, td');
      let best = null;

      for (const element of candidates) {
        if (
          element.id === 'nc-f9-tag' ||
          element.id === 'nc-f9-blackout' ||
          (typeof element.className === 'string' && element.className.split(/\s+/).includes('ft'))
        ) {
          continue;
        }

        const text = normalizeText(element.innerText || element.textContent || '');
        if (!text || text.length > 140) continue;

        const parsed = parseWeightObject(text, 'dom');
        if (parsed) {
          const complete =
            typeof parsed.percent === 'number' &&
            typeof parsed.current === 'number' &&
            typeof parsed.max === 'number';
          const score = text.length - (complete ? 20 : 0);
          if (!best || score < best.score) best = { parsed, score };
        }
      }

      if (best) {
        reader.last = best.parsed;
        return best.parsed;
      }

      // 3. Search a small text window around known weight labels.
      const bodyText = normalizeText(document.body?.innerText || '');
      for (const anchor of ['น้ำหนัก', 'เกิน 90%', 'ถึง 90%']) {
        let from = 0;
        while (from < bodyText.length) {
          const index = bodyText.indexOf(anchor, from);
          if (index < 0) break;
          const slice = bodyText.slice(Math.max(0, index - 80), Math.min(bodyText.length, index + 80));
          const parsed = parseWeightObject(slice, `dom-slice:${anchor}`);
          if (parsed) {
            reader.last = parsed;
            return parsed;
          }
          from = index + anchor.length;
        }
      }

      // 4. Reuse only the weight field if the supplied F9 console reader is
      // already installed. None of its alert/overlay behavior is invoked here.
      const consoleWeight = window.__NC_F9_STATE__?.weight;
      const cachedCandidates = [reader.last, consoleWeight]
        .filter((item) =>
          item &&
          Number.isFinite(item.percent) &&
          Number.isFinite(item.updatedAt) &&
          Date.now() - item.updatedAt <= 10000
        )
        .sort((a, b) => b.updatedAt - a.updatedAt);

      // Canvas/state fallback: same 10s freshness rule as the supplied console
      // code; never silently use an old value.
      if (cachedCandidates.length) {
        return { ...cachedCandidates[0], source: cachedCandidates[0].source || 'canvas' };
      }

      return null;
    });

    if (result && Number.isFinite(result.percent)) {
      return result;
    }

    if (attempt < attempts && retryDelayMs > 0) {
      await page.waitForTimeout(retryDelayMs);
    }
  }

  return null;
}

module.exports = { readGameWeight };
