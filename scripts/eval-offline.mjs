import { createServer } from 'vite';

const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
});

try {
  const { runOfflineEvals } = await server.ssrLoadModule('/evals/offline.ts');
  const scorecard = await runOfflineEvals('.cache/evals/offline-scorecard.json');

  console.log('\n[eval:offline] agesago — ' + scorecard.passed + '/' + scorecard.total + ' passed in ' + scorecard.durationMs + 'ms');
  for (const [suite, stats] of Object.entries(scorecard.suites)) {
    console.log('  - ' + suite + ': ' + stats.passed + '/' + stats.total + ' passed');
  }
  for (const [name, gate] of Object.entries(scorecard.gates)) {
    console.log(
      '  - gate:' + name + ' P=' + gate.precision.toFixed(3) + ' R=' + gate.recall.toFixed(3) + ' F1=' + gate.f1.toFixed(3) + ' (tp=' + gate.tp + ' fp=' + gate.fp + ' tn=' + gate.tn + ' fn=' + gate.fn + ')'
    );
  }
  if (scorecard.failed > 0) {
    console.error('\nFailed cases:');
    for (const c of scorecard.cases.filter((x) => !x.passed)) {
      console.error('  FAIL [' + c.suite + '] ' + c.id + ': ' + c.detail);
    }
  }
  console.log('Scorecard written to .cache/evals/offline-scorecard.json');
  if (!scorecard.overallPass) process.exitCode = 1;
} finally {
  await server.close();
}
