'use strict';

/**
 * A dedicated asynchronous execution context for one CDP Port.
 * This is intentionally not a Node.js Worker Thread: Playwright/CDP is I/O-bound,
 * and keeping it in the main process avoids loading a separate Playwright runtime
 * for every Port. Each instance owns its AbortController and lifecycle.
 */
function createPortWorker({ execute, options }) {
  if (typeof execute !== 'function') throw new TypeError('Port Worker requires an execute function');

  const controller = new AbortController();
  let started = false;

  return {
    signal: controller.signal,
    start() {
      if (started) throw new Error('Port Worker has already been started');
      started = true;
      return Promise.resolve().then(() => execute({ ...options, signal: controller.signal }));
    },
    stop() {
      if (!controller.signal.aborted) controller.abort();
      return controller.signal.aborted;
    },
    get stopped() {
      return controller.signal.aborted;
    }
  };
}

module.exports = { createPortWorker };
