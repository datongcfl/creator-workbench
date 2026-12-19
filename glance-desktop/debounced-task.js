function createDebouncedTask(task, delay = 250) {
  let timer = null;
  let pending = false;
  return {
    schedule() {
      pending = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        pending = false;
        task();
      }, delay);
    },
    flush() {
      if (timer) clearTimeout(timer);
      timer = null;
      if (pending) {
        pending = false;
        task();
      }
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = false;
    },
    get pending() {
      return pending;
    },
  };
}

module.exports = { createDebouncedTask };
