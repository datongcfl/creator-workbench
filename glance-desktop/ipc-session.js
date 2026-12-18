const { pathToFileURL } = require('node:url');
function isTrustedRenderer(event, window, rendererPath) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents) return false;
  if (!event.senderFrame || event.senderFrame !== window.webContents.mainFrame) return false;
  try {
    const url = new URL(event.senderFrame.url);
    url.hash = '';
    return url.href === pathToFileURL(rendererPath).href;
  } catch { return false; }
}
module.exports = { isTrustedRenderer };
