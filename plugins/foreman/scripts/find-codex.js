'use strict';
// Finds the Codex CLI without running it: the hook asks on every session start,
// and the worker needs to know whether a shell must start it (.cmd on Windows).

const fs = require('fs');
const path = require('path');

function findCodex(env = process.env) {
  if (env.FOREMAN_CODEX_BIN) return env.FOREMAN_CODEX_BIN;
  const win = process.platform === 'win32';
  const exts = win ? ['.exe', '.cmd', '.bat', '.com'] : [''];
  for (const dir of String(env.PATH || env.Path || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const file = path.join(dir, 'codex' + ext);
      try { if (fs.statSync(file).isFile()) return file; } catch { /* not here */ }
    }
  }
  return null;
}

module.exports = { findCodex };
