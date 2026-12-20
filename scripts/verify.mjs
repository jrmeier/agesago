import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

const tTotal = performance.now();
const gates = [];

function runGate(name, fn) {
  const t0 = performance.now();
  process.stdout.write('\n[verify] Running gate: ' + name + '...\n');
  try {
    const summary = fn();
    const durationMs = Number((performance.now() - t0).toFixed(1));
    gates.push({ name, passed: true, durationMs, summary });
    process.stdout.write('[verify] PASS ' + name + ' (' + durationMs + 'ms) — ' + summary + '\n');
  } catch (err) {
    const durationMs = Number((performance.now() - t0).toFixed(1));
    const message = err instanceof Error ? err.message : String(err);
    gates.push({ name, passed: false, durationMs, summary: message });
    process.stderr.write('[verify] FAIL ' + name + ' (' + durationMs + 'ms) — ' + message + '\n');
  }
}

function runCmd(cmd, args) {
  const res = spawnSync(cmd, args, {
    stdio: 'inherit',
    env: process.env,
    shell: false,
  });
  if (res.status !== 0) {
    throw new Error(cmd + ' ' + args.join(' ') + ' exited with code ' + (res.status ?? 'signal'));
  }
}

runGate('hygiene', () => {
  const requiredPaths = [
    'AGENTS.md',
    '.cursor/rules/three-role-workflow.mdc',
    '.cursor/rules/agent-governance.mdc',
    'evals/offline.ts',
    'scripts/eval-offline.mjs',
  ];
  for (const p of requiredPaths) {
    if (!existsSync(p)) throw new Error('Missing required governance/eval file: ' + p);
  }

  const gitignore = readFileSync('.gitignore', 'utf8');
  if (!gitignore.split(/\r?\n/).includes('.cache/')) {
    throw new Error('.gitignore must exclude .cache/');
  }

  const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
    .split(/\r?\n/)
    .filter(Boolean);

  const secretPatterns = [
    { label: 'private-key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
    { label: 'github-pat', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
    { label: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
    { label: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
    { label: 'openai-key', re: /\bsk-[A-Za-z0-9]{32,}\b/ },
  ];

  const findings = [];
  for (const file of tracked) {
    if (file === 'scripts/verify.mjs') continue;
    if (/\.(png|jpg|jpeg|gif|webp|ogg|mp3|wav|woff2?|ttf|ico|svg)$/i.test(file)) continue;
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    for (const pat of secretPatterns) {
      if (pat.re.test(text)) findings.push(file + ' (' + pat.label + ')');
    }
  }
  if (findings.length > 0) {
    throw new Error('Potential secrets detected in tracked files: ' + findings.join(', '));
  }

  const saveVersionSrc = readFileSync('src/core/saveVersion.ts', 'utf8');
  const protoSrc = readFileSync('src/network/protocol.ts', 'utf8');
  if (!/export const SAVE_VERSION = \d+;/.test(saveVersionSrc)) {
    throw new Error('SAVE_VERSION constant missing or malformed in src/core/saveVersion.ts');
  }
  if (!/export const NETWORK_VERSION = \d+;/.test(protoSrc)) {
    throw new Error('NETWORK_VERSION constant missing or malformed in src/network/protocol.ts');
  }

  return 'Scanned ' + tracked.length + ' tracked files; 0 secrets; governance & version invariants clean';
});

runGate('typecheck', () => {
  runCmd('npm', ['run', 'typecheck']);
  return 'tsc strict typecheck clean';
});

runGate('eval_offline', () => {
  runCmd('npm', ['run', 'eval:offline']);
  const scorecard = JSON.parse(readFileSync('.cache/evals/offline-scorecard.json', 'utf8'));
  if (!scorecard.overallPass || scorecard.failed !== 0) {
    throw new Error('Offline eval failed: ' + scorecard.passed + '/' + scorecard.total);
  }
  return scorecard.passed + '/' + scorecard.total + ' passed in ' + scorecard.durationMs + 'ms (protocol_reject F1=' + scorecard.gates.protocol_reject.f1.toFixed(3) + ', save_reject F1=' + scorecard.gates.save_reject.f1.toFixed(3) + ')';
});

runGate('unit_tests', () => {
  const maxWorkers = process.env.VERIFY_MAX_WORKERS || '6';
  runCmd('npm', ['test', '--', '--maxWorkers=' + maxWorkers]);
  return 'vitest unit suite green (maxWorkers=' + maxWorkers + ')';
});

runGate('build', () => {
  runCmd('npm', ['run', 'build']);
  return 'vite production build clean';
});

const totalDurationMs = Number((performance.now() - tTotal).toFixed(1));
const passedCount = gates.filter((g) => g.passed).length;
const overallPass = passedCount === gates.length;

const report = {
  schemaVersion: 1,
  project: 'agesago',
  timestamp: new Date().toISOString(),
  durationMs: totalDurationMs,
  overallPass,
  passed: passedCount,
  total: gates.length,
  gates,
};

const outDir = resolve(process.cwd(), '.cache/verify');
mkdirSync(outDir, { recursive: true });
writeFileSync(resolve(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');

console.log('\n[verify] Overall: ' + (overallPass ? 'PASS' : 'FAIL') + ' (' + passedCount + '/' + gates.length + ' gates in ' + (totalDurationMs / 1000).toFixed(1) + 's)');
console.log('Report written to .cache/verify/report.json');

if (!overallPass) process.exit(1);
