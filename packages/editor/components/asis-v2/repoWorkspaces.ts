import { isPlanInConflict, type AsisV2PlanSummary } from './types';

export interface RepoWorkspace {
  key: string;
  projectName: string;
  displayLabel: string;
  activePlans: AsisV2PlanSummary[];
  activeCount: number;
  chronology: AsisV2PlanSummary[];
  chronologyCount: number;
  waitingCount: number;
  hasConflict: boolean;
}

function chronologyTime(plan: AsisV2PlanSummary): number {
  const timestamp = Date.parse(plan.updatedAt ?? '');
  return Number.isFinite(timestamp) ? timestamp : Infinity;
}

export function groupRepoWorkspaces(plans: readonly AsisV2PlanSummary[]): RepoWorkspace[] {
  const workspaces = new Map<string, RepoWorkspace>();
  const nameCounts = new Map<string, number>();
  for (const plan of plans) {
    const key = plan.projectId ? `id:${plan.projectId}` : `name:${plan.projectName}`;
    let repo = workspaces.get(key);
    if (!repo) {
      repo = {
        key,
        projectName: plan.projectName,
        displayLabel: plan.projectName,
        activePlans: [],
        activeCount: 0,
        chronology: [],
        chronologyCount: 0,
        waitingCount: 0,
        hasConflict: false,
      };
      workspaces.set(key, repo);
      nameCounts.set(plan.projectName, (nameCounts.get(plan.projectName) ?? 0) + 1);
    }
    if (plan.status === 'settled') {
      repo.chronology.push(plan);
    } else {
      repo.activePlans.push(plan);
      if (plan.status === 'waiting') repo.waitingCount += 1;
      repo.hasConflict ||= isPlanInConflict(plan);
    }
  }

  for (const repo of workspaces.values()) {
    if ((nameCounts.get(repo.projectName) ?? 0) > 1) {
      const discriminator = repo.key.startsWith('id:') ? repo.key.slice(3) : 'Sin ID';
      repo.displayLabel = `${repo.projectName} · ${discriminator}`;
    }
    repo.activeCount = repo.activePlans.length;
    repo.chronologyCount = repo.chronology.length;
    repo.activePlans.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
    // Versions belong to individual plans. Keep input order for equal or unknown times.
    repo.chronology.sort((a, b) => chronologyTime(a) - chronologyTime(b));
  }
  return [...workspaces.values()];
}
