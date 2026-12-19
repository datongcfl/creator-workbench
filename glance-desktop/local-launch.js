const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);
function isSafeLocalDirectory(folderPath, { stat = (name) => fs.statSync(name) } = {}) {
  if (typeof folderPath !== 'string' || !folderPath) return false;
  if (/^(?:\\\\|\/\/)/.test(folderPath)) return false;
  if (!path.isAbsolute(folderPath)) return false;
  try { return stat(folderPath).isDirectory(); } catch { return false; }
}
async function launchVSCode(folderPath, { platform = process.platform, run = execFileAsync, start = spawn, isDirectory = (name) => fs.statSync(name).isDirectory(), exists = fs.existsSync } = {}) {
  if (!isSafeLocalDirectory(folderPath, { stat: (name) => ({ isDirectory: () => isDirectory(name) }) })) return false;
  try {
    let executable = 'code';
    if (platform === 'win32') {
      const { stdout } = await run('where.exe', ['code'], { windowsHide: true, timeout: 4000 });
      const candidates = String(stdout).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      executable = candidates.flatMap((candidate) => /\.exe$/i.test(candidate) ? [candidate] :
        /code\.cmd$/i.test(candidate) ? [path.win32.resolve(path.win32.dirname(candidate), '..', 'Code.exe')] : [])
        .find((candidate) => exists(candidate));
      if (!executable) return false;
    }
    return await new Promise((resolve) => {
      const child = start(executable, [folderPath], { windowsHide: true, detached: true, stdio: 'ignore' });
      child.once('error', () => resolve(false));
      child.once('spawn', () => { child.unref(); resolve(true); });
    });
  } catch { return false; }
}
module.exports = { launchVSCode, isSafeLocalDirectory };
