const express = require('express');
const crypto = require('crypto');
const {
  WORKFLOWS_FILE,
  readJsonSafe,
  writeJsonSafe
} = require('../utils/storage');

function defaultWorkflows() {
  return {
    version: 1,
    settings: { repeat: true, intervalSeconds: 60, mouseOverlayEnabled: true },
    groups: []
  };
}

function normalizeConfig(body) {
  if (!body || !Array.isArray(body.groups)) {
    throw new Error('groups ต้องเป็น Array');
  }

  const settings = body.settings || {};
  const intervalSeconds = Number(settings.intervalSeconds);
  const groups = body.groups.map((group, index) => {
    const item = group && typeof group === 'object' ? group : {};
    const name = String(item.name || '').trim();
    const targetKey = String(item.targetKey || '').trim();
    if (!name) throw new Error(`กลุ่มงานลำดับ ${index + 1} ต้องมีชื่อกลุ่ม`);
    if (!targetKey) throw new Error(`กลุ่มงาน "${name}" ต้องเลือก Target/Port`);

    const steps = Array.isArray(item.steps)
      ? item.steps.map((step) => String(step || '').trim()).filter(Boolean)
      : [];

    return {
      id: String(item.id || crypto.randomUUID()),
      name: name.slice(0, 120),
      targetKey,
      steps,
      order: index + 1,
      enabled: item.enabled !== false
    };
  });

  return {
    version: 1,
    settings: {
      repeat: settings.repeat !== false,
      intervalSeconds: Number.isFinite(intervalSeconds)
        ? Math.max(1, Math.min(86400, Math.floor(intervalSeconds)))
        : 60,
      mouseOverlayEnabled: settings.mouseOverlayEnabled !== false
    },
    groups
  };
}

function createWorkflowsRouter({ workflowRunner, runner }) {
  const router = express.Router();

  router.get('/', (req, res) => {
    const config = readJsonSafe(WORKFLOWS_FILE, defaultWorkflows());
    res.json({ ok: true, config, status: workflowRunner.getStatus() });
  });

  router.put('/', (req, res) => {
    try {
      const config = normalizeConfig(req.body || {});
      writeJsonSafe(WORKFLOWS_FILE, config);
      res.json({ ok: true, config });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/start', (req, res) => {
    if (runner.getRunningKeys().length > 0) {
      return res.status(409).json({ error: 'มี Port กำลังทำงานผ่านระบบ Start All อยู่ กรุณาหยุดงานเดิมก่อนเริ่ม Workflow' });
    }
    const result = workflowRunner.start();
    if (!result.ok) return res.status(400).json(result);
    res.json({ ok: true, status: result.status });
  });

  router.post('/stop', (req, res) => {
    const result = workflowRunner.stop();
    if (!result.ok) {
      // ให้ Stop All เรียกได้โดยไม่ถือว่าเป็นข้อผิดพลาดเมื่อ Workflow หยุดอยู่แล้ว
      return res.json({ ok: true, running: false, message: result.error });
    }
    res.json({ ok: true, status: workflowRunner.getStatus() });
  });

  router.get('/status', (req, res) => {
    res.json({ ok: true, status: workflowRunner.getStatus() });
  });

  return router;
}

module.exports = { createWorkflowsRouter };