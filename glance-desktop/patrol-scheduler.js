function createPatrolScheduler({
  intervalMs = 30 * 60 * 1000,
  isBlocked = () => false,
  getEngine = () => null,
  readSettings = (_hours) => ({ autoPatrolHours: 0 }),
  fetchPatrol = async () => null,
  validatePatrol = (value) => value,
  setBackgroundError = () => {},
  pushState = () => {},
} = {}) {
  let timer = null;

  async function tick() {
    try {
      if (isBlocked()) return;
      const engine = getEngine();
      if (!engine) return;
      const cfg = engine.readModelsConfig();
      const { autoPatrolHours } = readSettings(cfg.autoPatrolHours);
      if (!autoPatrolHours || isBlocked()) return;
      const usage = engine.readUsage();
      const elapsedMs = usage.lastPatrolAt ? Date.now() - new Date(usage.lastPatrolAt).getTime() : Infinity;
      if (elapsedMs >= autoPatrolHours * 3600 * 1000) {
        const report = validatePatrol(await fetchPatrol());
        if (isBlocked()) return;
        const sourceTruncated = report.sourceTruncated ?? report.truncated;
        if (!report.stale && !sourceTruncated) {
          engine.recordPatrolTime();
          setBackgroundError(null);
        } else {
          setBackgroundError('定时巡检只取得部分或历史数据，未更新成功时间；请打开巡检页重试。');
        }
        pushState();
      }
    } catch {
      if (isBlocked()) return;
      setBackgroundError('定时巡检未完成，未更新成功时间；请打开巡检页重试。');
      pushState();
    }
  }

  return {
    start() {
      if (timer) clearInterval(timer);
      timer = setInterval(tick, intervalMs);
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
    tick,
    get active() {
      return Boolean(timer);
    },
  };
}

module.exports = { createPatrolScheduler };
