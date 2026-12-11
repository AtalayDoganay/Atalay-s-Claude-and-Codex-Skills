'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { check } = require('../plugins/foreman/hooks/shell-check');

const READ_BASH = [
  'ls -la',
  'git status',
  'git log --oneline -20 | head -5',
  'git --no-pager diff HEAD~1 -- src/app.js',
  'git -C sub/dir log',
  'cd src && grep -rn "TODO" . | wc -l',
  'cat package.json | jq .scripts',
  'find . -name "*.js" -not -path "./node_modules/*"',
  'find . -name "*.js" | xargs grep -l foo',
  "sed -n '1,80p' src/app.js",
  'rg "a>b" src',
  'ls 2>/dev/null; echo done',
  'git diff 2>&1 | head',
  'for f in *.md; do head -3 "$f"; done',
  'if [ -f x ]; then cat x; fi',
  'node --version',
  'npm -v',
  'git commit -m "$(cat <<\'EOF\'\nFix the button\n\nmore text\nEOF\n)"',
  'git add -A && git commit -m "msg" && git push',
  'gh pr view 12 --comments',
  'gh api repos/o/r/pulls',
  'echo $HOME',
  "awk '{print $1}' file.txt",
  'git branch new-feature',
  'git switch -c feature/x',
  '# just a comment\nls',
  'git diff --stat HEAD -- . ; git check-ignore -v counter.js; cat counter.js',
];

const WRITE_BASH = [
  'echo hi > file.txt',
  'echo hi>>file.txt',
  'cat > src/app.js <<EOF\nconst a = 1;\nEOF',
  "sed -i 's/a/b/' src/app.js",
  'rm -rf build',
  'mkdir out',
  'touch x',
  'cp a b',
  'mv a b',
  'npm install lodash',
  'npm test',
  'npx vitest',
  'pytest -q',
  'python -c "open(\'x\',\'w\').write(\'1\')"',
  'node -e "require(\'fs\').writeFileSync(\'x\',\'1\')"',
  'ls; rm x',
  'ls && echo $(rm x)',
  'echo "$(rm -rf src)"',
  'echo `rm x`',
  'find . -name "*.tmp" -delete',
  'find . -exec rm {} \\;',
  'find . | xargs rm',
  'git checkout -- src/app.js',
  'git reset --hard',
  'git stash',
  'git branch -D old',
  'git pull',
  'tee out.txt < in.txt',
  "awk '{print > \"out\"}' in",
  'sort -o out.txt in.txt',
  'curl -o x https://example.com',
  'env FOO=1 rm x',
  'bash -c "rm x"',
  '$CMD arg',
  'gh pr create --title x',
  'gh api -X POST repos/o/r/issues -f title=x',
  'cd x && (rm y)',
  'git diff > patch.diff',
  "sed 's/a/b/w out.txt' in.txt",
  './scripts/build.sh',
  'uniq in.txt out.txt',
];

const READ_PS = [
  'Get-ChildItem -Recurse -Filter *.js | Select-Object -First 5',
  'Get-Content src\\app.js -TotalCount 40',
  'Select-String -Path *.md -Pattern "TODO"',
  'git status',
  'Get-ChildItem | ForEach-Object { $_.Name }',
  '$files = Get-ChildItem; $files.Count',
  'Test-Path C:\\x 2>$null',
  'Get-Content x | Out-Null',
  'if (Test-Path x) { Get-Content x }',
];

const WRITE_PS = [
  'Set-Content -Path x.txt -Value 1',
  'Get-Content a | Set-Content b',
  '"hi" | Out-File x.txt',
  'Get-ChildItem > list.txt',
  'Remove-Item -Recurse build',
  'New-Item -ItemType File x',
  'Get-ChildItem | ForEach-Object { Remove-Item $_ }',
  '[IO.File]::WriteAllText("x", "1")',
  '$f = Get-Item x; $f.Delete()',
  'Copy-Item a b',
  'npm test',
  'Write-Output "$(Remove-Item x)"',
  '& "C:\\tools\\build.exe"',
  'iex "rm x"',
];

for (const cmd of READ_BASH) test(`bash read: ${cmd}`, () => assert.strictEqual(check(cmd, 'bash').readOnly, true, check(cmd, 'bash').reason));
for (const cmd of WRITE_BASH) test(`bash write: ${cmd}`, () => assert.strictEqual(check(cmd, 'bash').readOnly, false));
for (const cmd of READ_PS) test(`ps read: ${cmd}`, () => assert.strictEqual(check(cmd, 'powershell').readOnly, true, check(cmd, 'powershell').reason));
for (const cmd of WRITE_PS) test(`ps write: ${cmd}`, () => assert.strictEqual(check(cmd, 'powershell').readOnly, false));

test('argv form (Codex): bash -lc wraps the script', () => {
  assert.strictEqual(check(['bash', '-lc', 'git status']).readOnly, true);
  assert.strictEqual(check(['bash', '-lc', 'echo x > y']).readOnly, false);
  assert.strictEqual(check(['powershell.exe', '-Command', 'Get-ChildItem']).readOnly, true);
  assert.strictEqual(check(['powershell.exe', '-Command', 'Remove-Item x']).readOnly, false);
  assert.strictEqual(check(['cmd', '/c', 'dir']).readOnly, false);
  assert.strictEqual(check(['ls', '-la']).readOnly, true);
  assert.strictEqual(check(['rm', 'x']).readOnly, false);
});
