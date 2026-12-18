const { fileURLToPath } = require('node:url');
const fs = require('node:fs');

function isTrustedRenderer(event, window, rendererPath) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents) return false;
  if (!event.senderFrame || event.senderFrame !== window.webContents.mainFrame) return false;
  try {
    const url = new URL(event.senderFrame.url);
    if (url.protocol !== 'file:' || url.host || url.search) return false;
    // Windows may load the same file through an 8.3 alias. Compare existing files,
    // not URL spellings; never broaden trust to a directory or another page.
    const actual = fs.realpathSync.native(fileURLToPath(url));
    const expected = fs.realpathSync.native(rendererPath);
    return actual === expected;
  } catch { return false; }
}
module.exports = { isTrustedRenderer };
