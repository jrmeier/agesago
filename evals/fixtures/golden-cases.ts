import { NETWORK_VERSION, MAX_COMMANDS, MAX_FORMATION_WIDTH, MAX_PATROL_POINTS } from '../../src/network/protocol';
import { BALANCE } from '../../src/sim/balance';
import { MIN_SAVE_VERSION, SAVE_VERSION } from '../../src/core/saveVersion';
import type { MapType } from '../../src/core/maps';
import type { UnitKind } from '../../src/core/units';

export interface ProtocolEvalCase {
  id: string;
  validator: 'command' | 'config' | 'clientMessage';
  payload: unknown;
  expectedReject: boolean;
  description: string;
}

export const PROTOCOL_CASES: ProtocolEvalCase[] = [
  {
    id: 'proto-valid-move',
    validator: 'command',
    payload: { type: 'move', unitIds: [1, 2, 3], target: { x: 42.5, z: -18.25 }, formation: 'line', facing: 1.57, width: 24 },
    expectedReject: false,
    description: 'Valid move command with formation, facing, and width within bounds',
  },
  {
    id: 'proto-valid-patrol',
    validator: 'command',
    payload: { type: 'patrol', unitIds: [5], waypoints: [{ x: 10, z: 10 }, { x: 50, z: 50 }] },
    expectedReject: false,
    description: 'Valid patrol command within MAX_PATROL_POINTS',
  },
  {
    id: 'proto-valid-train',
    validator: 'command',
    payload: { type: 'train', buildingId: 12, unit: 'hoplite', count: 5 },
    expectedReject: false,
    description: 'Valid batch train command for hoplite',
  },
  {
    id: 'proto-valid-tribute',
    validator: 'command',
    payload: { type: 'tribute', to: 2, resource: 'gold', amount: 250 },
    expectedReject: false,
    description: 'Valid gold tribute to player 2',
  },
  {
    id: 'proto-valid-config',
    validator: 'config',
    payload: { seed: 424242, players: 2, mapSize: 'small', mapType: 'mediterranean', civs: ['hellenes', 'romans'] },
    expectedReject: false,
    description: 'Valid 2-player MatchConfig',
  },
  {
    id: 'proto-valid-client-create',
    validator: 'clientMessage',
    payload: {
      type: 'create',
      version: NETWORK_VERSION,
      name: 'Strategos',
      config: { seed: 12345, players: 2, mapSize: 'medium', mapType: 'highlands', civs: ['persians', 'celts'] },
    },
    expectedReject: false,
    description: 'Valid client create message with current NETWORK_VERSION',
  },
  {
    id: 'proto-valid-client-input',
    validator: 'clientMessage',
    payload: { type: 'input', turn: 10, commands: [{ type: 'townBell' }], hash: 'deadbeef' },
    expectedReject: false,
    description: 'Valid client input message with 8-char hex state hash',
  },
  {
    id: 'proto-reject-nan-target',
    validator: 'command',
    payload: { type: 'move', unitIds: [1], target: { x: Number.NaN, z: 10 } },
    expectedReject: true,
    description: 'Reject move command with NaN coordinate',
  },
  {
    id: 'proto-reject-oob-target',
    validator: 'command',
    payload: { type: 'attackMove', unitIds: [1], target: { x: 5000, z: 0 } },
    expectedReject: true,
    description: 'Reject attackMove with out-of-bounds coordinate (>1000)',
  },
  {
    id: 'proto-reject-wide-formation',
    validator: 'command',
    payload: { type: 'move', unitIds: [1], target: { x: 10, z: 10 }, width: MAX_FORMATION_WIDTH + 1 },
    expectedReject: true,
    description: 'Reject formation width exceeding MAX_FORMATION_WIDTH',
  },
  {
    id: 'proto-reject-patrol-overflow',
    validator: 'command',
    payload: {
      type: 'patrol',
      unitIds: [1],
      waypoints: Array.from({ length: MAX_PATROL_POINTS + 1 }, (_, i) => ({ x: i, z: i })),
    },
    expectedReject: true,
    description: 'Reject patrol with more than MAX_PATROL_POINTS waypoints',
  },
  {
    id: 'proto-reject-proto-unit',
    validator: 'command',
    payload: { type: 'train', buildingId: 10, unit: '__proto__', count: 1 },
    expectedReject: true,
    description: 'Reject prototype-pollution unit name in train command',
  },
  {
    id: 'proto-reject-train-batch-overflow',
    validator: 'command',
    payload: { type: 'train', buildingId: 10, unit: 'villager', count: BALANCE.maxTrainBatch + 1 },
    expectedReject: true,
    description: 'Reject train batch exceeding BALANCE.maxTrainBatch',
  },
  {
    id: 'proto-reject-negative-tribute',
    validator: 'command',
    payload: { type: 'tribute', to: 2, resource: 'food', amount: -500 },
    expectedReject: true,
    description: 'Reject negative tribute amount (resource duplication exploit)',
  },
  {
    id: 'proto-reject-tribute-bad-player',
    validator: 'command',
    payload: { type: 'tribute', to: 5, resource: 'gold', amount: 100 },
    expectedReject: true,
    description: 'Reject tribute to player id > 4',
  },
  {
    id: 'proto-reject-config-civ-mismatch',
    validator: 'config',
    payload: { seed: 42, players: 2, civs: ['hellenes'] },
    expectedReject: true,
    description: 'Reject MatchConfig where civs length does not match player count',
  },
  {
    id: 'proto-reject-stale-network-version',
    validator: 'clientMessage',
    payload: {
      type: 'create',
      version: NETWORK_VERSION - 1,
      name: 'OldClient',
      config: { seed: 123, players: 2 },
    },
    expectedReject: true,
    description: 'Reject create message with stale NETWORK_VERSION',
  },
  {
    id: 'proto-reject-command-flood',
    validator: 'clientMessage',
    payload: {
      type: 'input',
      turn: 1,
      commands: Array.from({ length: MAX_COMMANDS + 1 }, () => ({ type: 'townBell' })),
    },
    expectedReject: true,
    description: 'Reject input message exceeding MAX_COMMANDS flood limit',
  },
  {
    id: 'proto-reject-bad-join-code',
    validator: 'clientMessage',
    payload: { type: 'join', version: NETWORK_VERSION, code: '../etc', name: 'BadRoom' },
    expectedReject: true,
    description: 'Reject join message with malformed room code',
  },
];

export interface SaveCorruptionCase {
  id: string;
  description: string;
  expectedReject: boolean;
  mutate: (save: Record<string, any>) => Record<string, any>;
}

export const SAVE_CORRUPTION_CASES: SaveCorruptionCase[] = [
  {
    id: 'save-valid-roundtrip',
    description: 'Unmodified current-version save loads cleanly',
    expectedReject: false,
    mutate: (save) => save,
  },
  {
    id: 'save-reject-version-too-old',
    description: 'Reject save older than MIN_SAVE_VERSION',
    expectedReject: true,
    mutate: (save) => ({ ...save, version: MIN_SAVE_VERSION - 1 }),
  },
  {
    id: 'save-reject-version-future',
    description: 'Reject save newer than SAVE_VERSION',
    expectedReject: true,
    mutate: (save) => ({ ...save, version: SAVE_VERSION + 1 }),
  },
  {
    id: 'save-reject-player-count-mismatch',
    description: 'Reject save with mismatched playerCount',
    expectedReject: true,
    mutate: (save) => ({ ...save, playerCount: 4 }),
  },
  {
    id: 'save-reject-duplicate-entity-id',
    description: 'Reject save containing duplicate entity IDs',
    expectedReject: true,
    mutate: (save) => {
      const units = save.units.map((u: Record<string, any>, idx: number) =>
        idx === 1 ? { ...u, id: save.units[0].id } : u
      );
      return { ...save, units };
    },
  },
  {
    id: 'save-reject-unknown-civ',
    description: 'Reject save with unknown civilization id',
    expectedReject: true,
    mutate: (save) => {
      const players = save.players.map((p: Record<string, any>, idx: number) =>
        idx === 0 ? { ...p, player: { ...p.player, civ: 'atlanteans' } } : p
      );
      return { ...save, players };
    },
  },
  {
    id: 'save-reject-proto-unit-kind',
    description: 'Reject save with prototype-pollution unit kind',
    expectedReject: true,
    mutate: (save) => {
      const units = save.units.map((u: Record<string, any>, idx: number) =>
        idx === 0 ? { ...u, kind: 'constructor' } : u
      );
      return { ...save, units };
    },
  },
  {
    id: 'save-reject-illegal-siege-pack',
    description: 'Reject save with siege deployed flag on non-packing villager',
    expectedReject: true,
    mutate: (save) => {
      const units = save.units.map((u: Record<string, any>, idx: number) =>
        idx === 0 ? { ...u, kind: 'villager', deployed: true } : u
      );
      return { ...save, units };
    },
  },
];

export const MAPGEN_EVAL_TYPES: readonly MapType[] = [
  'mediterranean',
  'highlands',
  'riverValley',
  'forest',
  'islands',
];

export interface CounterEvalCase {
  id: string;
  winner: UnitKind;
  loser: UnitKind;
  budget: number;
  minShare: number;
  description: string;
}

export const COUNTER_EVAL_CASES: CounterEvalCase[] = [
  {
    id: 'counter-hoplite-beats-horseman',
    winner: 'hoplite',
    loser: 'horseman',
    budget: 1000,
    minShare: 0.55,
    description: 'Spear infantry (hoplite) beats cavalry (horseman) at equal budget',
  },
  {
    id: 'counter-horseman-beats-archer',
    winner: 'horseman',
    loser: 'archer',
    budget: 1000,
    minShare: 0.55,
    description: 'Cavalry (horseman) beats ranged (archer) at equal budget',
  },
  {
    id: 'counter-swordsman-beats-hoplite',
    winner: 'swordsman',
    loser: 'hoplite',
    budget: 1000,
    minShare: 0.55,
    description: 'Melee infantry (swordsman) beats spear (hoplite) at equal budget',
  },
];
