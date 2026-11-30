import { expect, test } from 'bun:test';
import { groupRepoWorkspaces } from './repoWorkspaces';
import type { AsisV2PlanSummary } from './types';

function plan(id: string, overrides: Partial<AsisV2PlanSummary> = {}): AsisV2PlanSummary {
  return { id, title: id, projectId: 'alpha', projectName: 'shared-name', status: 'active', version: 1, branches: [], ...overrides };
}

test('groups by canonical ID despite name changes and keeps same-name repos distinct', () => {
  const [alpha, beta, legacy, unique] = groupRepoWorkspaces([
    plan('alpha'),
    plan('beta', { projectId: 'beta' }),
    plan('renamed', { projectName: 'new-name' }),
    plan('legacy', { projectId: '' }),
    plan('legacy-waiting', { projectId: '', status: 'waiting' }),
    plan('unique', { projectId: 'unique', projectName: 'unique-name' }),
  ]);
  expect(alpha.activePlans.map(item => item.id)).toEqual(['alpha', 'renamed']);
  expect(beta.activePlans.map(item => item.id)).toEqual(['beta']);
  expect(legacy.activePlans.map(item => item.id)).toEqual(['legacy', 'legacy-waiting']);
  expect(legacy.waitingCount).toBe(1);
  expect([alpha, beta, legacy, unique].map(repo => repo.displayLabel)).toEqual([
    'shared-name · alpha', 'shared-name · beta', 'shared-name · Sin ID', 'unique-name',
  ]);
});

test('keeps pinned plans first and counts live waiting plans and version conflicts per repo', () => {
  const plans = [
    plan('waiting', { status: 'waiting' }),
    plan('first-pin', { pinned: true, status: 'approved' }),
    plan('second-pin', { pinned: true, version: 3, viewingVersion: 2 }),
    plan('other', { projectId: 'beta', status: 'settled', hasConflict: true }),
  ];
  const [alpha, beta] = groupRepoWorkspaces(plans);
  expect(alpha.activePlans.map(item => item.id)).toEqual(['first-pin', 'second-pin', 'waiting']);
  expect(alpha.waitingCount).toBe(1);
  expect([alpha.activeCount, alpha.chronologyCount]).toEqual([3, 0]);
  expect(alpha.hasConflict).toBe(true);
  expect(beta.activePlans).toEqual([]);
  expect([beta.activeCount, beta.chronologyCount]).toEqual([0, 1]);
  expect(beta.hasConflict).toBe(false);
  expect(plans[0].id).toBe('waiting');
});

test('orders settled plans oldest first and keeps history without dates after dated entries', () => {
  const [repo] = groupRepoWorkspaces([
    plan('unknown', { status: 'settled', version: 8 }),
    plan('new', { status: 'settled', updatedAt: '2026-11-30T11:00:00Z' }),
    plan('old', { status: 'settled', updatedAt: '2026-11-30T12:00:00+02:00', version: 4 }),
    plan('same-time', { status: 'settled', updatedAt: '2026-11-30T10:00:00Z' }),
    plan('invalid', { status: 'settled', updatedAt: 'unknown' }),
  ]);
  expect(repo.chronology.map(item => [item.id, item.version])).toEqual([
    ['old', 4], ['same-time', 1], ['new', 1], ['unknown', 8], ['invalid', 1],
  ]);
  expect(repo.chronology[3].updatedAt).toBeUndefined();
});
