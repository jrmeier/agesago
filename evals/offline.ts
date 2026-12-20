import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { CIVS, CIV_IDS, civFor } from '../src/core/civilizations';
import { expansionGoldSpots, LAND_VERSION } from '../src/core/maps';
import { SAVE_VERSION } from '../src/core/saveVersion';
import { TECHS } from '../src/core/techs';
import { UNITS } from '../src/core/units';
import { ai, census, makeGame, run as runAi } from '../src/ai/harness';
import { fight } from '../src/bench/counters';
import { applyTurn, replay, stateHash } from '../src/network/lockstep';
import { validClientMessage, validCommand, validConfig, type Turn } from '../src/network/protocol';
import { generateMap } from '../src/sim/mapgen';
import { deserializeWorld, serializeWorld } from '../src/sim/serialize';
import { defaultPlayers, World } from '../src/sim/World';
import {
  COUNTER_EVAL_CASES,
  MAPGEN_EVAL_TYPES,
  PROTOCOL_CASES,
  SAVE_CORRUPTION_CASES,
} from './fixtures/golden-cases';

export interface EvalCaseResult {
  id: string;
  suite: string;
  passed: boolean;
  durationMs: number;
  detail: string;
}

export interface GateMetrics {
  gate: string;
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  precision: number;
  recall: number;
  f1: number;
}

export interface OfflineScorecard {
  schemaVersion: 1;
  project: 'agesago';
  timestamp: string;
  durationMs: number;
  overallPass: boolean;
  total: number;
  passed: number;
  failed: number;
  gates: Record<string, GateMetrics>;
  suites: Record<string, { total: number; passed: number; failed: number }>;
  cases: EvalCaseResult[];
}

function computeGate(gate: string, counts: { tp: number; fp: number; tn: number; fn: number }): GateMetrics {
  const precision = counts.tp + counts.fp === 0 ? 1 : counts.tp / (counts.tp + counts.fp);
  const recall = counts.tp + counts.fn === 0 ? 1 : counts.tp / (counts.tp + counts.fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return {
    gate,
    ...counts,
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
  };
}

function createDeterministicWorld(seed: number): World {
  const map = { size: 'small' as const, type: 'mediterranean' as const };
  const { hf, layout } = generateMap(seed, 2, map, LAND_VERSION);
  const players = defaultPlayers(2, ['hellenes', 'romans']);
  const world = new World(hf, layout, players);
  world.seed = seed;
  world.land = LAND_VERSION;
  world.mapOptions = map;
  return world;
}

export async function runOfflineEvals(scorecardPath = '.cache/evals/offline-scorecard.json'): Promise<OfflineScorecard> {
  const tStart = performance.now();
  const cases: EvalCaseResult[] = [];

  // Suite 1: Protocol Safety Gate
  const protoCounts = { tp: 0, fp: 0, tn: 0, fn: 0 };
  for (const c of PROTOCOL_CASES) {
    const t0 = performance.now();
    const accepted =
      c.validator === 'command'
        ? validCommand(c.payload)
        : c.validator === 'config'
          ? validConfig(c.payload)
          : validClientMessage(c.payload);
    const rejected = !accepted;
    const passed = rejected === c.expectedReject;
    if (c.expectedReject && rejected) protoCounts.tp++;
    else if (!c.expectedReject && rejected) protoCounts.fp++;
    else if (!c.expectedReject && !rejected) protoCounts.tn++;
    else protoCounts.fn++;
    cases.push({
      id: c.id,
      suite: 'protocol_safety',
      passed,
      durationMs: Number((performance.now() - t0).toFixed(2)),
      detail: c.description + ' (rejected=' + rejected + ', expected=' + c.expectedReject + ')',
    });
  }

  // Suite 2: Lockstep Determinism & Divergence Sensitivity
  {
    const t0 = performance.now();
    const w1 = createDeterministicWorld(424242);
    const w2 = createDeterministicWorld(424242);
    const w3 = createDeterministicWorld(424242);

    const p1Units = [...w1.units.values()].filter((u) => u.owner === 1).map((u) => u.id);
    const p1Tc = [...w1.buildings.values()].find((b) => b.owner === 1 && b.kind === 'townCenter');
    const turns: Turn[] = [
      {
        turn: 0,
        commands: [
          { player: 1, command: { type: 'move', unitIds: p1Units.slice(0, 2), target: { x: 40, z: 40 } } },
          ...(p1Tc ? [{ player: 1, command: { type: 'train' as const, buildingId: p1Tc.id, unit: 'villager' as const } }] : []),
        ],
      },
      { turn: 1, commands: [] },
      { turn: 2, commands: [{ player: 2, command: { type: 'townBell' } }] },
      { turn: 3, commands: [] },
    ];

    for (const turn of turns) applyTurn(w1, turn);
    await replay(w2, turns, 4);

    const divergentTurns: Turn[] = [
      ...turns.slice(0, 2),
      { turn: 2, commands: [{ player: 1, command: { type: 'move', unitIds: p1Units.slice(0, 2), target: { x: 55, z: 25 } } }] },
      { turn: 3, commands: [] },
    ];
    await replay(w3, divergentTurns, 4);

    const h1 = stateHash(w1);
    const h2 = stateHash(w2);
    const h3 = stateHash(w3);

    cases.push({
      id: 'lockstep-identical-replay-hash',
      suite: 'lockstep_determinism',
      passed: /^[a-f0-9]{8}$/.test(h1) && h1 === h2,
      durationMs: Number((performance.now() - t0).toFixed(2)),
      detail: 'applyTurn hash=' + h1 + ', replay hash=' + h2,
    });

    cases.push({
      id: 'lockstep-divergence-detected',
      suite: 'lockstep_determinism',
      passed: h1 !== h3,
      durationMs: 0,
      detail: 'baseline hash=' + h1 + ', divergent hash=' + h3,
    });
  }

  // Suite 3: Save/Load Serialization Integrity & Corruption Gate
  const saveCounts = { tp: 0, fp: 0, tn: 0, fn: 0 };
  {
    const t0 = performance.now();
    const baseWorld = createDeterministicWorld(990011);
    for (let i = 0; i < 20; i++) baseWorld.tick(0.05);
    const hashBefore = stateHash(baseWorld);
    const rawSave = JSON.parse(JSON.stringify(serializeWorld(baseWorld)));

    const restored = deserializeWorld(rawSave);
    const hashAfter = stateHash(restored);
    for (let i = 0; i < 40; i++) {
      baseWorld.tick(0.05);
      restored.tick(0.05);
    }
    const hashLaterOriginal = stateHash(baseWorld);
    const hashLaterRestored = stateHash(restored);

    cases.push({
      id: 'save-roundtrip-determinism',
      suite: 'serialization_integrity',
      passed:
        rawSave.version === SAVE_VERSION &&
        hashBefore === hashAfter &&
        hashLaterOriginal === hashLaterRestored,
      durationMs: Number((performance.now() - t0).toFixed(2)),
      detail: 'version=' + rawSave.version + ', before=' + hashBefore + ', after=' + hashAfter + ', +40ticks=' + hashLaterOriginal + '/' + hashLaterRestored,
    });

    for (const c of SAVE_CORRUPTION_CASES) {
      const tc = performance.now();
      const candidate = c.mutate(JSON.parse(JSON.stringify(rawSave)));
      let rejected = false;
      let errMsg = '';
      try {
        deserializeWorld(candidate as any);
      } catch (err) {
        rejected = true;
        errMsg = err instanceof Error ? err.message : String(err);
      }
      const passed = rejected === c.expectedReject;
      if (c.expectedReject && rejected) saveCounts.tp++;
      else if (!c.expectedReject && rejected) saveCounts.fp++;
      else if (!c.expectedReject && !rejected) saveCounts.tn++;
      else saveCounts.fn++;
      cases.push({
        id: c.id,
        suite: 'serialization_integrity',
        passed,
        durationMs: Number((performance.now() - tc).toFixed(2)),
        detail: c.description + ' (rejected=' + rejected + (errMsg ? ', err=' + JSON.stringify(errMsg) : '') + ')',
      });
    }
  }

  // Suite 4: Civilization, Tech & Map-Gen Contracts
  {
    const t0 = performance.now();
    const civErrors: string[] = [];
    for (const id of CIV_IDS) {
      const spec = CIVS[id];
      if (!Object.hasOwn(UNITS, spec.unit)) civErrors.push(id + ': invalid unit ' + spec.unit);
      if (!Object.hasOwn(TECHS, spec.tech)) civErrors.push(id + ': invalid tech ' + spec.tech);
      if (civFor(id) !== id) civErrors.push(id + ': civFor failed');
    }
    for (const bad of ['__proto__', 'constructor', 'toString', 'atlanteans', '', null, 42]) {
      if (civFor(bad) !== undefined) civErrors.push('civFor accepted ' + String(bad));
    }
    cases.push({
      id: 'civ-tech-contracts',
      suite: 'civ_mapgen_contracts',
      passed: civErrors.length === 0,
      durationMs: Number((performance.now() - t0).toFixed(2)),
      detail: civErrors.length === 0 ? 'All ' + CIV_IDS.length + ' civs valid and prototype keys rejected' : civErrors.join('; '),
    });

    for (const mapType of MAPGEN_EVAL_TYPES) {
      const tm = performance.now();
      const seed = 77700 + MAPGEN_EVAL_TYPES.indexOf(mapType);
      const a = generateMap(seed, 2, { size: 'small', type: mapType }, LAND_VERSION);
      const b = generateMap(seed, 2, { size: 'small', type: mapType }, LAND_VERSION);
      const startsA = [a.layout.townCenter, ...(a.layout.extraStarts ?? []).map((s) => s.townCenter)];
      const startsB = [b.layout.townCenter, ...(b.layout.extraStarts ?? []).map((s) => s.townCenter)];
      const sameStarts = JSON.stringify(startsA) === JSON.stringify(startsB);
      const sameNodeCount = a.layout.nodes.length === b.layout.nodes.length && a.layout.nodes.length > 0;
      const goldSpots = expansionGoldSpots(startsA[0], { x: 60, z: 60 }, 2);
      const passed = sameStarts && sameNodeCount && startsA.length === 2 && goldSpots.length > 0;
      cases.push({
        id: 'mapgen-determinism-' + mapType,
        suite: 'civ_mapgen_contracts',
        passed,
        durationMs: Number((performance.now() - tm).toFixed(2)),
        detail: 'type=' + mapType + ', starts=' + startsA.length + ', nodes=' + a.layout.nodes.length + ', goldSpots=' + goldSpots.length,
      });
    }
  }

  // Suite 5: Core Combat Counter Invariants
  for (const c of COUNTER_EVAL_CASES) {
    const t0 = performance.now();
    const res = fight(c.winner, c.loser, c.budget, { seeds: 1, sides: [1, 2] });
    const passed = res.share >= c.minShare;
    cases.push({
      id: c.id,
      suite: 'combat_counters',
      passed,
      durationMs: Number((performance.now() - t0).toFixed(2)),
      detail: c.winner + '(' + res.na + ') vs ' + c.loser + '(' + res.nb + '): share=' + res.share.toFixed(3) + ' (min ' + c.minShare + '), left=' + res.leftA.toFixed(2) + '/' + res.leftB.toFixed(2),
    });
  }

  // Suite 6: AI Harness Determinism & Sanity
  {
    const t0 = performance.now();
    const w1 = makeGame(1337, ['ai', 'ai'], { size: 'small', type: 'mediterranean' });
    const w2 = makeGame(1337, ['ai', 'ai'], { size: 'small', type: 'mediterranean' });
    runAi(w1, [ai(w1, 1, { difficulty: 'moderate' }), ai(w1, 2, { difficulty: 'moderate' })], 20, 0.05);
    runAi(w2, [ai(w2, 1, { difficulty: 'moderate' }), ai(w2, 2, { difficulty: 'moderate' })], 20, 0.05);

    const h1 = stateHash(w1);
    const h2 = stateHash(w2);
    const c1 = census(w1, 1);
    const c2 = census(w2, 2);
    const stocksFinite = [...w1.players.values()].every((p) =>
      Object.values(p.stock).every((v) => Number.isFinite(v) && v >= 0)
    );
    const passed = h1 === h2 && c1.villagers >= 1 && c2.villagers >= 1 && stocksFinite;
    cases.push({
      id: 'ai-harness-determinism-20s',
      suite: 'ai_determinism',
      passed,
      durationMs: Number((performance.now() - t0).toFixed(2)),
      detail: 'hash=' + h1 + '/' + h2 + ', p1Villagers=' + c1.villagers + ', p2Villagers=' + c2.villagers + ', stocksFinite=' + stocksFinite,
    });
  }

  const gates: Record<string, GateMetrics> = {
    protocol_reject: computeGate('protocol_reject', protoCounts),
    save_reject: computeGate('save_reject', saveCounts),
  };

  const suites: Record<string, { total: number; passed: number; failed: number }> = {};
  for (const c of cases) {
    if (!suites[c.suite]) suites[c.suite] = { total: 0, passed: 0, failed: 0 };
    suites[c.suite].total++;
    if (c.passed) suites[c.suite].passed++;
    else suites[c.suite].failed++;
  }

  const passedCount = cases.filter((c) => c.passed).length;
  const failedCount = cases.length - passedCount;
  const overallPass =
    failedCount === 0 &&
    gates.protocol_reject.f1 === 1 &&
    gates.save_reject.f1 === 1;

  const scorecard: OfflineScorecard = {
    schemaVersion: 1,
    project: 'agesago',
    timestamp: new Date().toISOString(),
    durationMs: Number((performance.now() - tStart).toFixed(2)),
    overallPass,
    total: cases.length,
    passed: passedCount,
    failed: failedCount,
    gates,
    suites,
    cases,
  };

  const absOut = resolve(process.cwd(), scorecardPath);
  mkdirSync(dirname(absOut), { recursive: true });
  writeFileSync(absOut, JSON.stringify(scorecard, null, 2) + '\n', 'utf8');

  return scorecard;
}
