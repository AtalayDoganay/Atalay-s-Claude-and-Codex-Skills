'use strict';
// Decides whether a shell command only reads. The main agent may run read-only
// commands itself; anything else (writing files, installing, building, testing)
// has to go to a worker subagent.
// shortcut: a small lexer, not a full shell parser. Anything it does not
// understand counts as "not read-only", so a mistake costs one delegation,
// never a silent write.

const NULL_SINKS = new Set(['/dev/null', 'nul', '$null', '/dev/stdout', '/dev/stderr']);

// Commands that never write, whatever their arguments.
const SAFE = new Set([
  // POSIX / Git Bash
  'ls', 'dir', 'cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'fd', 'wc',
  'pwd', 'cd', 'pushd', 'popd', 'echo', 'printf', 'which', 'whereis', 'type', 'file',
  'stat', 'tree', 'du', 'df', 'sort', 'uniq', 'cut', 'tr', 'diff', 'cmp', 'basename',
  'dirname', 'realpath', 'readlink', 'date', 'uname', 'whoami', 'hostname', 'id', 'jq',
  'nl', 'column', 'od', 'xxd', 'hexdump', 'strings', 'md5sum', 'sha1sum', 'sha256sum',
  'true', 'false', 'test', '[', '[[', 'printenv', 'ps',
  // PowerShell (matched case-insensitively)
  'get-childitem', 'gci', 'get-content', 'gc', 'select-string', 'sls', 'get-item', 'gi',
  'get-itemproperty', 'gp', 'get-location', 'gl', 'set-location', 'sl', 'push-location',
  'pop-location', 'test-path', 'resolve-path', 'rvpa', 'split-path', 'join-path',
  'measure-object', 'measure', 'select-object', 'select', 'where-object', 'where', '?',
  'foreach-object', 'foreach', '%', 'sort-object', 'group-object', 'group',
  'format-table', 'ft', 'format-list', 'fl', 'format-wide', 'fw', 'out-string', 'out-host',
  'write-output', 'write', 'write-host', 'get-command', 'gcm', 'get-process', 'gps',
  'get-date', 'get-filehash', 'compare-object', 'convertfrom-json', 'convertto-json',
  'get-member', 'gm', 'get-help', 'findstr', 'get-psdrive', 'out-null',
]);

// Shell keywords: these run nothing themselves; the command after them is checked.
const KEYWORD_PREFIX = new Set(['do', 'then', 'else', 'if', 'elif', 'while', 'until', '!', 'time']);
const KEYWORD_ALONE = new Set(['for', 'done', 'fi', 'esac', 'case', 'in']);

const GIT_READ = new Set([
  'status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'ls-tree', 'blame', 'describe',
  'shortlog', 'grep', 'cat-file', 'fetch', 'add', 'commit', 'push', 'help', 'version',
  'merge-base', 'rev-list', 'whatchanged', 'count-objects', 'check-ignore', 'check-attr',
  'ls-remote', 'name-rev', 'for-each-ref', 'show-ref', 'show-branch', 'cherry', 'range-diff',
  'annotate', 'var', 'verify-commit', 'verify-tag',
]);

const GH_READ_VERBS = new Set(['view', 'list', 'diff', 'status', 'checks']);

// ---------- lexer ----------
// Produces a flat list of "segments" (simple commands as word arrays), walking
// into $( ), ` `, ( ) and { } so commands hidden inside them are checked too.
function lex(src, shell) {
  const ps = shell === 'powershell';
  const segments = [];
  let write = false; // a redirect to a real file was seen
  let i = 0;

  function parse(endChar) {
    let words = [];
    let word = '';
    let inWord = false;
    let pendingRedirect = false; // next word is a redirect target
    let heredocs = []; // delimiters waiting for the next newline

    const endWord = () => {
      if (!inWord) return;
      if (pendingRedirect) {
        if (!NULL_SINKS.has(word.toLowerCase()) && !/^&\d$/.test(word)) write = true;
        pendingRedirect = false;
      } else {
        words.push(word);
      }
      word = '';
      inWord = false;
    };
    const endSegment = () => {
      endWord();
      if (words.length) segments.push(words);
      words = [];
    };
    const skipHeredocBodies = () => {
      // i points just past a newline; consume each pending heredoc body.
      for (const { delim, strip } of heredocs) {
        while (i < src.length) {
          let end = src.indexOf('\n', i);
          if (end === -1) end = src.length;
          let line = src.slice(i, end).replace(/\r$/, '');
          if (strip) line = line.replace(/^\t+/, '');
          i = end + 1;
          if (line === delim) break;
        }
      }
      heredocs = [];
    };

    while (i < src.length) {
      const c = src[i];
      const next = src[i + 1];

      if (endChar && c === endChar) { i++; endSegment(); return; }

      // escapes
      if (!ps && c === '\\') { word += next ?? ''; inWord = true; i += 2; continue; }
      if (ps && c === '`') { word += next ?? ''; inWord = true; i += 2; continue; }

      // quotes
      if (c === "'") {
        const end = src.indexOf("'", i + 1);
        const stop = end === -1 ? src.length : end;
        word += src.slice(i + 1, stop);
        inWord = true;
        i = stop + 1;
        continue;
      }
      if (c === '"') {
        i++;
        inWord = true;
        while (i < src.length && src[i] !== '"') {
          if (!ps && src[i] === '\\') { word += src[i + 1] ?? ''; i += 2; continue; }
          if (ps && src[i] === '`') { word += src[i + 1] ?? ''; i += 2; continue; }
          if (src[i] === '$' && src[i + 1] === '(') { i += 2; parse(')'); word += 'SUBST'; continue; }
          if (!ps && src[i] === '`') { i++; parse('`'); word += 'SUBST'; continue; }
          word += src[i++];
        }
        i++;
        continue;
      }

      // substitutions and groups
      if (c === '$' && next === '(') { i += 2; parse(')'); word += 'SUBST'; inWord = true; continue; }
      if (c === '$' && next === '{') { // ${VAR}: part of the word
        const end = src.indexOf('}', i);
        const stop = end === -1 ? src.length : end + 1;
        word += src.slice(i, stop); inWord = true; i = stop; continue;
      }
      if (!ps && c === '`') { i++; endSegment(); parse('`'); continue; }
      if (c === '(') { i++; endSegment(); parse(')'); continue; }
      if (c === '{' && (ps || !inWord)) { i++; endSegment(); parse('}'); continue; }
      if (c === ')' || (c === '}' && (ps || !inWord))) { i++; endSegment(); continue; } // stray closer

      // comments
      if (c === '#' && !inWord) {
        const end = src.indexOf('\n', i);
        i = end === -1 ? src.length : end;
        continue;
      }

      // redirects
      if (c === '>' || (c === '&' && next === '>')) {
        // a pure fd prefix like "2" belongs to the redirect, not the command
        if (inWord && /^\d+$/.test(word)) { word = ''; inWord = false; } else endWord();
        i += c === '&' ? 2 : 1;
        if (src[i] === '>' || src[i] === '|') i++;
        if (src[i] === '&') { // >&2, 2>&1
          i++;
          while (i < src.length && /\d|-/.test(src[i])) i++;
          continue;
        }
        pendingRedirect = true;
        continue;
      }
      if (c === '<') {
        endWord();
        if (!ps && next === '<' && src[i + 2] === '<') { i += 3; continue; } // here-string
        if (!ps && next === '<') {
          i += 2;
          const strip = src[i] === '-';
          if (strip) i++;
          while (src[i] === ' ' || src[i] === '\t') i++;
          let delim = '';
          while (i < src.length && !/[\s;|&<>()]/.test(src[i])) delim += src[i++];
          heredocs.push({ delim: delim.replace(/['"\\]/g, ''), strip });
          continue;
        }
        i++;
        pendingRedirect = false; // input file: a word we simply drop
        let target = '';
        while (src[i] === ' ') i++;
        while (i < src.length && !/[\s;|&<>()]/.test(src[i])) target += src[i++];
        continue;
      }

      // separators
      if (c === '\n') { i++; endSegment(); if (heredocs.length) skipHeredocBodies(); continue; }
      if (c === ';' || c === '|' || c === '&') { i++; endSegment(); continue; }
      if (c === ' ' || c === '\t' || c === '\r') { endWord(); i++; continue; }

      word += c;
      inWord = true;
      i++;
    }
    endSegment();
  }

  parse(null);
  if (ps && /::|[\w\])]\.[A-Za-z_]\w*\(/.test(src.replace(/'[^']*'/g, "''"))) {
    write = true; // .NET static calls or method calls can do anything
  }
  return { segments, write };
}

// ---------- per-command rules ----------
function base(cmd) {
  return cmd.split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');
}

function gitIsRead(args) {
  let k = 0;
  while (k < args.length && args[k].startsWith('-')) {
    if (args[k] === '-C' || args[k] === '-c') k += 2; else k++;
  }
  const sub = (args[k] || '').toLowerCase();
  const rest = args.slice(k + 1);
  const has = (...flags) => rest.some(a => flags.includes(a));
  if (!sub) return true; // "git --version"
  if (GIT_READ.has(sub)) return true;
  if (sub === 'branch') return !has('-d', '-D', '--delete', '-m', '-M', '--move', '-c', '-C', '--copy', '-f', '--force');
  if (sub === 'remote') return rest.length === 0 || has('-v', '--verbose') || ['show', 'get-url'].includes(rest[0]);
  if (sub === 'stash') return ['list', 'show'].includes(rest[0]);
  if (sub === 'tag') return rest.length === 0 || has('-l', '--list');
  if (sub === 'config') return has('--get', '--get-all', '--list', '-l', '--get-regexp');
  if (sub === 'worktree') return rest[0] === 'list';
  if (sub === 'reflog') return !['expire', 'delete'].includes(rest[0]);
  if (sub === 'switch') return has('-c', '--create');
  if (sub === 'checkout') return rest.length === 2 && rest[0] === '-b';
  return false;
}

function ghIsRead(args) {
  const [group, verb] = args;
  if (group === 'auth') return verb === 'status';
  if (group === 'search') return true;
  if (group === 'api') {
    return !args.some((a, n) => /^(-f|-F|--field|--raw-field|--input)$/.test(a) ||
      ((a === '-X' || a === '--method') && (args[n + 1] || '').toUpperCase() !== 'GET'));
  }
  return GH_READ_VERBS.has(verb);
}

function segmentIsRead(words, shell) {
  let w = words.slice();
  // leading VAR=value (bash) or $x = ... (PowerShell)
  while (w.length && /^[A-Za-z_]\w*=/.test(w[0])) w.shift();
  if (shell === 'powershell' && w.length >= 2 && w[0].startsWith('$') && /^[+\-*/]?=$/.test(w[1])) w = w.slice(2);
  while (w.length && KEYWORD_PREFIX.has(w[0].toLowerCase())) w.shift();
  if (!w.length) return true;
  if (KEYWORD_ALONE.has(w[0])) return true; // "for f in *.js": the loop header runs nothing
  const first = w[0];
  const args = w.slice(1);
  if (first.startsWith('$')) return shell === 'powershell'; // PS: prints a value; bash: runs a variable
  if (first === 'SUBST') return false; // running the output of a substitution
  const cmd = base(first);

  // "anything --version" / "--help"
  if (args.length === 1 && /^(--version|-v|-V|--help|-h|version)$/.test(args[0])) return true;

  if (cmd === 'git') return gitIsRead(args);
  if (cmd === 'gh') return ghIsRead(args);
  if (cmd === 'find') return !args.some(a => /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(a));
  if (cmd === 'sed') {
    if (args.some(a => /^(-i|--in-place)/.test(a))) return false;
    return !args.some(a => !a.startsWith('-') && /(^|[;{}\n]|\/[gpiImM0-9]*)\s*[wWe](\s|$)/.test(a));
  }
  if (cmd === 'awk' || cmd === 'gawk') return !args.some(a => /system\s*\(|>|\||inplace/.test(a));
  if (cmd === 'command') return args[0] === '-v' || args[0] === '-V';
  if (cmd === 'env') return args.every(a => /^[A-Za-z_]\w*=/.test(a) || a.startsWith('-'));
  if (cmd === 'sort') return !args.some(a => /^(-o|--output)/.test(a));
  if (cmd === 'tree') return !args.some(a => a === '-o');
  if (cmd === 'rg') return !args.some(a => a.startsWith('--pre'));
  if (cmd === 'uniq' || cmd === 'xxd') return args.filter(a => !a.startsWith('-')).length <= 1;
  if (cmd === 'xargs') {
    // xargs runs its argument as a command: check that command instead
    let k = 0;
    while (k < args.length && args[k].startsWith('-')) {
      k += /^-[nIPdLsE]$/.test(args[k]) ? 2 : 1;
    }
    return k < args.length ? segmentIsRead(args.slice(k), shell) : true;
  }
  return SAFE.has(cmd);
}

// Unwraps ["bash", "-lc", "<script>"] style argv (Codex sends this shape).
function unwrap(command) {
  if (!Array.isArray(command)) return { text: String(command ?? ''), shell: null };
  const exe = base(command[0] || '');
  const flagAt = command.findIndex((a, n) => n > 0 && /^(-c|-lc|-ic|-command|\/c)$/i.test(a));
  if (flagAt !== -1 && command.length > flagAt + 1) {
    const shell = /^(powershell|pwsh)$/.test(exe) ? 'powershell' : exe === 'cmd' ? 'cmd' : 'bash';
    return { text: command.slice(flagAt + 1).join(' '), shell };
  }
  return { text: command.join(' '), shell: null };
}

/**
 * @param {string|string[]} command  the command as the tool received it
 * @param {'bash'|'powershell'} [shell]  which shell will run it
 * @returns {{readOnly: boolean, reason: string}}
 */
function check(command, shell = 'bash') {
  const un = unwrap(command);
  const sh = un.shell || shell;
  if (sh === 'cmd') return { readOnly: false, reason: 'cmd.exe scripts are not checked' };
  const { segments, write } = lex(un.text, sh);
  if (write) return { readOnly: false, reason: 'writes to a file' };
  for (const words of segments) {
    if (!segmentIsRead(words, sh)) return { readOnly: false, reason: `\`${words[0]}\` is not on the read-only list` };
  }
  return { readOnly: true, reason: '' };
}

module.exports = { check, lex, base, segmentIsRead };
