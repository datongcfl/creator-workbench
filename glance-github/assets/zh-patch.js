(() => {
  const MONTHS = {
    January: '1月',
    February: '2月',
    March: '3月',
    April: '4月',
    May: '5月',
    June: '6月',
    July: '7月',
    August: '8月',
    September: '9月',
    October: '10月',
    November: '11月',
    December: '12月',
  };

  const WEEKDAYS = {
    Mo: '一',
    Tu: '二',
    We: '三',
    Th: '四',
    Fr: '五',
    Sa: '六',
    Su: '日',
    Mon: '一',
    Tue: '二',
    Wed: '三',
    Thu: '四',
    Fri: '五',
    Sat: '六',
    Sun: '日',
  };

  function translateNode(root) {
    if (!root || root.nodeType !== 1) return;

    const buttons = root.querySelectorAll('button, .collapsible-toggle, [data-collapse-toggle]');
    for (const btn of buttons) {
      const walker = document.createTreeWalker(btn, NodeFilter.SHOW_TEXT);
      let child;
      while ((child = walker.nextNode())) {
        const text = child.textContent.trim().toLowerCase();
        if (text === 'show more') {
          child.textContent = child.textContent.replace(/show\s+more/i, '展开更多');
        } else if (text === 'show less') {
          child.textContent = child.textContent.replace(/show\s+less/i, '收起');
        }
      }
    }

    const calendars = root.querySelectorAll('.calendar, [class*="calendar"]');
    for (const cal of calendars) {
      const walker = document.createTreeWalker(cal, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const raw = node.textContent;
        const trimmed = raw.trim();
        if (!trimmed) continue;

        if (MONTHS[trimmed]) {
          node.textContent = raw.replace(trimmed, MONTHS[trimmed]);
          continue;
        }
        if (WEEKDAYS[trimmed]) {
          node.textContent = raw.replace(trimmed, WEEKDAYS[trimmed]);
          continue;
        }
        for (const [en, zh] of Object.entries(MONTHS)) {
          if (trimmed.includes(en)) {
            node.textContent = raw.replace(en, zh);
            break;
          }
        }
        const weekMatch = node.textContent.match(/\bWeek\s+(\d+)\b/i);
        if (weekMatch) {
          node.textContent = node.textContent.replace(weekMatch[0], `第 ${weekMatch[1]} 周`);
        }
      }
    }
  }

  function run() {
    translateNode(document.body);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run, { once: true });
  } else {
    run();
  }

  let timer = null;
  const observer = new MutationObserver(() => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      run();
    }, 60);
  });

  if (document.documentElement) {
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }
})();
