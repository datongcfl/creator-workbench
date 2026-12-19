const { randomUUID } = require('node:crypto');

function createAiTaskRegistry({ onChange = () => {}, id = randomUUID, now = () => new Date() } = {}) {
  const tasks = new Map();
  let latestTrace = null;
  const snapshot = () => {
    const activeRuns = Array.from(tasks.values(), ({ run }) => ({ ...run }));
    return { activeRuns, activeRun: activeRuns.at(-1) || null, latestTrace };
  };
  const publish = () => onChange(snapshot());

  return {
    snapshot,
    start(fields) {
      const run = { ...fields, id: id(), status: 'running', startedAt: now().toISOString() };
      const controller = new AbortController();
      tasks.set(run.id, { run, controller });
      publish();
      return { ...run, controller };
    },
    step(runId, label) {
      const task = tasks.get(runId);
      if (!task || task.run.status !== 'running' || !label) return false;
      task.run = { ...task.run, stepLabel: label };
      publish();
      return true;
    },
    finish(runId, trace = null) {
      if (!tasks.delete(runId)) return false;
      if (trace) latestTrace = trace;
      publish();
      return true;
    },
    cancel(runId = null) {
      let count = 0;
      for (const [taskId, task] of tasks) {
        if ((runId != null && runId !== taskId) || task.run.status !== 'running') continue;
        task.run = { ...task.run, status: 'cancelling' };
        task.controller.abort();
        count++;
      }
      if (count > 0) publish();
      return { cancelled: count > 0, count };
    },
    clear() {
      const former = [...tasks.values()];
      tasks.clear();
      latestTrace = null;
      for (const task of former) task.controller.abort();
      publish();
    },
  };
}

module.exports = { createAiTaskRegistry };
