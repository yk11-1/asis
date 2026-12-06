import { afterEach, describe, expect, test } from 'bun:test';
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { configStore } from '@plannotator/ui/config';
import { ThemeProvider, useTheme } from '@plannotator/ui/components/ThemeProvider';
import type { SkillCatalogEntry } from '@plannotator/ui/utils/skillReferences';
import {
  ASIS_V2_SETTINGS_STORAGE_KEY,
  AsisDecisionCapsule,
  AsisFloatingSidebar,
  AsisGateNotificationToast,
  AsisGitPanelView,
  AsisPlanHeaderBar,
  AsisSettingsModal,
  AsisSkillsView,
  DEFAULT_ASIS_V2_SETTINGS,
  loadAsisV2Settings,
  useAsisDesktopGateNotifications,
  type AsisV2BranchItem,
  type AsisV2GateNotification,
  type AsisV2PlanSummary,
  type AsisV2SettingsState,
} from './index';

const hasDom = typeof document !== 'undefined';

const EMOJI_RE = /[\p{Extended_Pictographic}]/u;
const FORBIDDEN_CHROME_GLYPHS_RE = /[◧⎇⋮↩✕✓▾▸→←●]/u;

let root: Root | null = null;
let host: HTMLElement | null = null;

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mount(node: React.ReactNode): Promise<HTMLElement> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(node);
  });
  await settle();
  return host;
}

function collectChromeText(container: HTMLElement): string {
  const clone = container.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[data-asis-user-title="true"]').forEach((el) => el.remove());
  return clone.textContent ?? '';
}

function dispatchPointer(
  target: EventTarget,
  type: string,
  init: { clientX?: number; clientY?: number; button?: number; pointerId?: number; relatedTarget?: EventTarget | null },
): void {
  const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
  const event = new EventCtor(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    button: init.button ?? 0,
    ...(init.relatedTarget !== undefined ? { relatedTarget: init.relatedTarget } : {}),
  });
  Object.defineProperty(event, 'pointerId', {
    value: init.pointerId ?? 1,
    configurable: true,
  });
  target.dispatchEvent(event);
}

async function setInputValue(
  input: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): Promise<void> {
  const proto =
    input instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

const SAMPLE_BRANCHES: AsisV2BranchItem[] = [
  {
    name: 'feat/edge-rollout',
    base: 'main',
    agent: 'Codex Agent',
    status: 'waiting',
    sha: '721ccf0',
    worktreePath: '/tmp/wt/edge',
  },
  {
    name: 'feat/edge-dns',
    base: 'feat/edge-rollout',
    agent: 'Codex Agent',
    status: 'tests ok',
  },
  {
    name: 'feat/edge-env',
    base: 'feat/edge-rollout',
    agent: 'Codex Agent',
    status: 'running',
  },
];

const SAMPLE_PLANS: AsisV2PlanSummary[] = [
  {
    id: 'plan-1',
    title: '🐙 Bloque 1 Backend',
    projectId: 'proj-asis',
    projectName: 'asis',
    version: 3,
    viewingVersion: 3,
    status: 'waiting',
    pinned: true,
    branches: SAMPLE_BRANCHES,
    skillNames: ['demo-orchestrator', 'demo-breakers'],
    sessionOwnerLabel: 'codex · T3',
  },
  {
    id: 'plan-2',
    title: 'DNS Rollout',
    projectId: 'proj-beta',
    projectName: 'acme-app',
    version: 2,
    viewingVersion: 1,
    status: 'waiting',
    hasConflict: true,
    branches: [{ name: 'feat/dns', base: 'main', status: 'waiting' }],
    skillNames: ['demo-brand-media'],
  },
  {
    id: 'plan-settled',
    title: 'Plan archivado',
    projectId: 'proj-asis',
    projectName: 'asis',
    version: 1,
    viewingVersion: 1,
    status: 'settled',
    branches: [{ name: 'main', base: null, status: 'settled' }],
  },
];

const SAMPLE_SKILLS: SkillCatalogEntry[] = [
  {
    name: 'demo-orchestrator',
    root: 'claude',
    description: 'Cuestiona supuestos antes de editar.',
    humanOnly: false,
    dir: '/skills/demo-orchestrator',
  },
  {
    name: 'demo-breakers',
    root: 'plannotator',
    description: 'Ejecuta breakers reales en sandbox.',
    humanOnly: true,
    dir: '/skills/demo-breakers',
  },
  {
    name: 'catalogo-extra',
    root: 'codex',
    description: 'Skill no referenciada en el plan actual.',
    humanOnly: false,
    dir: '/skills/catalogo-extra',
  },
];

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  if (host) {
    host.remove();
    host = null;
  }
});

describe.if(hasDom)('Asis Bloque 2 components (asis-v2)', () => {
  test('collapsed active plans support keyboard navigation, controlled dismissal and row deletion', async () => {
    const selected: string[] = [];
    const deleted: string[] = [];
    const container = await mount(
      <AsisFloatingSidebar
        activeView="plan"
        onSelectView={() => {}}
        plans={[
          SAMPLE_PLANS[0],
          { ...SAMPLE_PLANS[1], projectId: 'proj-asis', projectName: 'asis' },
          SAMPLE_PLANS[2],
        ]}
        activePlanId="plan-1"
        onSelectPlan={(id) => selected.push(id)}
        onDeletePlan={(id) => deleted.push(id)}
        onOpenSettings={() => {}}
        initialCollapsed
      />,
    );
    const trigger = container.querySelector<HTMLButtonElement>('[data-asis-active-plans-trigger]')!;
    const card = container.querySelector<HTMLElement>('[data-asis-active-plans-card]')!;
    const options = [...card.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    const [first, second, archived] = options;
    const press = async (target: EventTarget, key: string) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      await act(async () => target.dispatchEvent(event));
      return event;
    };

    expect(trigger.previousElementSibling?.getAttribute('role')).toBe('separator');
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    expect(trigger.getAttribute('aria-controls')).toBe(card.id);
    expect(trigger.querySelector('use')?.getAttribute('href')).toBe('#iconoir-menu');
    expect(trigger.querySelector('.is-err')).not.toBeNull();
    expect(card.dataset.state).toBe('closed');
    expect(card.getAttribute('aria-hidden')).toBe('true');
    expect(card.closest('aside')).toBeNull();
    expect(options).toHaveLength(3);
    expect(first.getAttribute('aria-selected')).toBe('true');
    expect(first.querySelector('use')?.getAttribute('href')).toBe('#iconoir-check');
    expect(first.querySelector('[data-asis-user-title]')?.textContent).toBe(SAMPLE_PLANS[0].title);
    expect(first.textContent).toContain('codex · T3');
    expect(second.textContent).toContain('409');
    await press(trigger, 'ArrowDown');
    expect(card.dataset.state).toBe('open');
    expect(card.getAttribute('aria-hidden')).toBe('false');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(first);
    await press(first, 'ArrowUp');
    expect(document.activeElement).toBe(archived);
    await press(archived, 'ArrowDown');
    expect(document.activeElement).toBe(first);
    await press(first, 'End');
    expect(document.activeElement).toBe(archived);
    await press(archived, 'Home');
    expect(document.activeElement).toBe(first);
    await act(async () => dispatchPointer(second, 'pointermove', {}));
    expect(second.parentElement?.classList.contains('hi')).toBe(true);
    expect(document.activeElement).toBe(first);
    await press(first, 'ArrowDown');
    expect(document.activeElement).toBe(second);
    expect(second.parentElement?.classList.contains('hi')).toBe(true);
    await act(async () => dispatchPointer(first, 'pointermove', {}));
    expect(first.parentElement?.classList.contains('hi')).toBe(true);
    expect(document.activeElement).toBe(second);
    await press(second, 'Enter');
    expect(selected).toEqual(['plan-2']);
    expect(card.dataset.state).toBe('closed');
    expect(document.activeElement).toBe(trigger);

    await act(async () => trigger.click());
    const trash = card.querySelector<HTMLButtonElement>('[data-asis-delete-plan="plan-1"]')!;
    expect(trash.querySelector('use')?.getAttribute('href')).toBe('#iconoir-trash');
    expect(trash.closest('[role="option"]')).toBeNull();
    await act(async () => trash.click());
    expect(deleted).toEqual(['plan-1']);
    expect(selected).toEqual(['plan-2']);
    expect(card.dataset.state).toBe('open');
    await press(first, 'Delete');
    expect(deleted).toEqual(['plan-1', 'plan-1']);
    await press(first, 'Escape');
    expect(document.activeElement).toBe(trigger);
    expect(card.dataset.state).toBe('closed');

    await act(async () => trigger.click());
    expect((await press(first, 'Tab')).defaultPrevented).toBe(false);
    expect(card.dataset.state).toBe('closed');
    await act(async () => trigger.click());
    await act(async () => dispatchPointer(trigger, 'pointerdown', {}));
    expect(card.dataset.state).toBe('open');
    await act(async () => dispatchPointer(container, 'pointerdown', {}));
    expect(card.dataset.state).toBe('closed');

    await act(async () => trigger.click());
    const toggle = container.querySelector<HTMLButtonElement>('[data-asis-sidebar-toggle]')!;
    await act(async () => toggle.click());
    expect(card.dataset.state).toBe('closed');
    expect(container.querySelector('[data-asis-active-plans-trigger]')).toBeNull();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('aside [data-asis-delete-plan="plan-1"]')!.click();
      container.querySelector<HTMLButtonElement>('[data-asis-settled-toggle]')!.click();
    });
    await act(async () => container.querySelector<HTMLButtonElement>('aside [data-asis-delete-plan="plan-settled"]')!.click());
    expect(deleted).toEqual(['plan-1', 'plan-1', 'plan-1', 'plan-settled']);
    expect(selected).toEqual(['plan-2']);
  });

  test('the active plans card clamps to the viewport and safely focuses its empty state', async () => {
    const props = {
      activeView: 'plan' as const,
      onSelectView: () => {},
      activePlanId: null,
      onSelectPlan: () => {},
      onOpenSettings: () => {},
      initialCollapsed: true,
    };
    const container = await mount(<AsisFloatingSidebar {...props} plans={[SAMPLE_PLANS[0]]} />);
    const trigger = container.querySelector<HTMLButtonElement>('[data-asis-active-plans-trigger]')!;
    const card = container.querySelector<HTMLElement>('[data-asis-active-plans-card]')!;
    let rect = { right: window.innerWidth - 2, top: window.innerHeight - 1 };
    trigger.getBoundingClientRect = () => rect as DOMRect;
    Object.defineProperties(card, {
      offsetWidth: { value: 300 },
      offsetHeight: { value: 200 },
    });
    expect(trigger.querySelector('.is-wait')).not.toBeNull();
    await act(async () => trigger.click());
    expect(card.style.left).toBe(`${window.innerWidth - 308}px`);
    expect(card.style.top).toBe(`${window.innerHeight - 208}px`);

    rect = { right: 48, top: -20 };
    window.dispatchEvent(new Event('scroll'));
    expect(card.style.left).toBe('58px');
    expect(card.style.top).toBe('8px');
    rect.top = 57;
    window.dispatchEvent(new Event('resize'));
    expect(card.style.top).toBe('57px');

    await act(async () => root!.render(<AsisFloatingSidebar {...props} plans={[]} />));
    expect(card.textContent).toContain('Sin planes activos.');
    expect(card.querySelector('[role="option"]')).toBeNull();
    expect(document.activeElement).toBe(card);
    await act(async () => trigger.click());
    await act(async () => trigger.click());
    expect(document.activeElement).toBe(card);
  });

  test('repo drill-down supports keyboard entry, back navigation, and selection', async () => {
    const picked: string[] = [];
    const plans = SAMPLE_PLANS.map((plan) => ({ ...plan, projectName: 'asis' }));
    const container = await mount(
      <AsisFloatingSidebar
        activeView="plan"
        onSelectView={() => {}}
        plans={plans}
        activePlanId={null}
        onSelectPlan={(id) => picked.push(id)}
        onOpenSettings={() => {}}
        activePlansIcon="iconoir-folder"
        initialCollapsed
      />,
    );
    const trigger = container.querySelector<HTMLButtonElement>('[data-asis-active-plans-trigger]')!;
    const card = container.querySelector<HTMLElement>('[data-asis-active-plans-card]')!;
    const press = (target: EventTarget, key: string) =>
      act(async () => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
    expect(trigger.querySelector('use')?.getAttribute('href')).toBe('#iconoir-folder');
    const groups = container.querySelectorAll('[data-asis-active-plans] section');
    expect([...groups].map((group) => group.getAttribute('aria-label'))).toEqual([
      'asis · proj-asis', 'asis · proj-beta',
    ]);
    await press(trigger, 'ArrowUp');
    const beta = document.activeElement!;
    expect(beta.textContent).toContain('asis · proj-beta');
    expect(beta.textContent).toContain('1 activo · 0 pasos');
    expect(card.querySelector('[role="option"]')).toBeNull();
    await press(beta, 'Enter');
    expect(card.querySelector('.asis-v2-workspace-name')?.textContent).toBe('asis · proj-beta');
    expect(document.activeElement?.textContent).toContain('DNS Rollout');
    expect(card.textContent).toContain('Sin planes archivados.');
    await press(document.activeElement!, 'ArrowLeft');
    expect(document.activeElement?.textContent).toContain('asis · proj-beta');
    await press(document.activeElement!, 'Home');
    expect(document.activeElement?.textContent).toContain('1 activo · 1 paso');
    await press(document.activeElement!, ' ');
    await press(document.activeElement!, 'Backspace');
    expect(document.activeElement?.textContent).toContain('asis · proj-asis');
    await press(document.activeElement!, 'End');
    await press(document.activeElement!, 'Enter');
    await press(document.activeElement!, ' ');
    expect(picked).toEqual(['plan-2']);
    expect(document.activeElement).toBe(trigger);
  });

  test('deleting a repo’s last plan keeps Repos open when a later update brings the repo back', async () => {
    const [alpha, beta] = SAMPLE_PLANS;
    const props = {
      activeView: 'plan' as const,
      initialCollapsed: true,
      onSelectView: () => {},
      onSelectPlan: () => {},
      onOpenSettings: () => {},
      onDeletePlan: (id: string) => {
        expect(id).toBe(beta.id);
        root!.render(<AsisFloatingSidebar {...props} plans={[alpha]} activePlanId={alpha.id} />);
      },
    };
    const container = await mount(<AsisFloatingSidebar {...props} plans={[beta, alpha]} activePlanId={beta.id} />);
    const trigger = container.querySelector<HTMLButtonElement>('[data-asis-active-plans-trigger]')!;
    const card = container.querySelector<HTMLElement>('[data-asis-active-plans-card]')!;
    const heading = () => card.querySelector('.asis-v2-workspace-name')?.textContent;
    await act(async () => trigger.click());
    expect(heading()).toBe('acme-app');
    await act(async () => card.querySelector<HTMLButtonElement>('[data-asis-delete-plan="plan-2"]')!.click());
    expect(heading()).toBe('Repos');
    const focusedRepo = document.activeElement;
    expect(focusedRepo?.textContent).toContain('asis');

    const incoming = { ...beta, id: 'plan-new', title: 'New incoming plan' };
    await act(async () => {
      root!.render(<AsisFloatingSidebar {...props} plans={[incoming, alpha]} activePlanId={alpha.id} />);
    });
    expect(heading()).toBe('Repos');
    expect(document.activeElement).toBe(focusedRepo);
    expect(card.textContent).toContain('acme-app');
    expect(card.textContent).not.toContain('New incoming plan');
  });

  test('pointer hover highlights a row without displacing keyboard focus or Arrow/Enter navigation', async () => {
    const picked: string[] = [];
    const threePlans: AsisV2PlanSummary[] = [
      SAMPLE_PLANS[0],
      { ...SAMPLE_PLANS[1], projectId: 'proj-asis', projectName: 'asis' },
      {
        ...SAMPLE_PLANS[1],
        projectId: 'proj-asis',
        projectName: 'asis',
        id: 'plan-3',
        title: 'Plan 3 · Tercero',
        hasConflict: false,
        sessionOwnerLabel: 'codex · T3 · …99887766',
      },
    ];
    const container = await mount(
      <AsisFloatingSidebar
        activeView="plan"
        onSelectView={() => {}}
        plans={threePlans}
        activePlanId="plan-1"
        onSelectPlan={(id) => picked.push(id)}
        onOpenSettings={() => {}}
        initialCollapsed
      />,
    );
    const trigger = container.querySelector<HTMLButtonElement>('[data-asis-active-plans-trigger]')!;
    const card = container.querySelector<HTMLElement>('[data-asis-active-plans-card]')!;
    const listbox = card.querySelector<HTMLElement>('[role="listbox"]')!;
    const [opt1, opt2, opt3] = [...card.querySelectorAll<HTMLButtonElement>('[role="option"]')];

    await act(async () => trigger.click());
    expect(document.activeElement).toBe(opt1);
    expect(opt1.parentElement?.classList.contains('hi')).toBe(true);

    // Hovering option 2 visually highlights it, but ArrowDown still advances from focused option 1 to option 2 (not option 3).
    await act(async () => dispatchPointer(opt2, 'pointermove', {}));
    expect(opt2.parentElement?.classList.contains('hi')).toBe(true);
    expect(opt1.parentElement?.classList.contains('hi')).toBe(false);
    expect(document.activeElement).toBe(opt1);
    await act(async () => opt1.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
    expect(document.activeElement).toBe(opt2);
    expect(opt2.parentElement?.classList.contains('hi')).toBe(true);

    // Hovering option 3 and leaving returns highlight to focused option 2; hovering option 3 then pressing Enter still activates focused option 2.
    await act(async () => dispatchPointer(opt3, 'pointermove', {}));
    expect(opt3.parentElement?.classList.contains('hi')).toBe(true);
    await act(async () => dispatchPointer(listbox, 'pointerout', { relatedTarget: container }));
    expect(opt2.parentElement?.classList.contains('hi')).toBe(true);
    await act(async () => dispatchPointer(opt3, 'pointermove', {}));
    expect(document.activeElement).toBe(opt2);
    await act(async () => opt2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(picked).toEqual(['plan-2']);
    expect(card.dataset.state).toBe('closed');
  });

  test('zero Unicode emojis or forbidden glyphs in UI chrome across all 6 components while preserving user plan title emoji', async () => {
    const container = await mount(
      <ThemeProvider defaultTheme="light" defaultColorTheme="papel-puro">
        <div>
          <AsisFloatingSidebar
            activeView="plan"
            onSelectView={() => {}}
            plans={SAMPLE_PLANS}
            activePlanId="plan-1"
            onSelectPlan={() => {}}
            onOpenSettings={() => {}}
            activeSkillCount={2}
            branchCount={3}
            isUnifiedMode
            isConnectedSse
            onTogglePin={() => {}}
            onToggleSettle={() => {}}
          />
          <AsisPlanHeaderBar
            title="🐙 Bloque 1 Backend"
            projectName="asis"
            version={3}
            viewingVersion={3}
            status="waiting"
            branches={SAMPLE_BRANCHES}
            canRename
            onRenameTitle={() => {}}
            onToggleSettle={() => {}}
            onOpenGitView={() => {}}
            capsuleSlot={
              <AsisDecisionCapsule
                version={3}
                canEditMarkdown
                onToggleEdit={() => {}}
                activeSkillCount={2}
                annotationCount={1}
                onOpenSkills={() => {}}
                onFeedback={() => {}}
                onApprove={() => {}}
              />
            }
          />
          <AsisSkillsView
            planTitle="🐙 Bloque 1 Backend"
            markdown="Usamos /demo-orchestrator en este plan."
            initialCatalog={SAMPLE_SKILLS}
          />
          <AsisGitPanelView
            planTitle="🐙 Bloque 1 Backend"
            projectName="asis"
            branches={SAMPLE_BRANCHES}
            settings={DEFAULT_ASIS_V2_SETTINGS}
            onOpenSettings={() => {}}
          />
          <AsisSettingsModal
            open
            onClose={() => {}}
            settings={DEFAULT_ASIS_V2_SETTINGS}
            onUpdateSettings={() => {}}
            isUnifiedMode
            isConnectedSse
            activeProjectName="asis"
            activePlanId="plan-1"
          />
          <AsisGateNotificationToast
            enabled
            notifications={[
              {
                id: 'gate-chrome-1',
                planId: 'plan-1',
                projectName: 'asis',
                planTitle: '🐙 Bloque 1 Backend',
                version: 3,
              },
            ]}
            onOpenPlan={() => {}}
            onDismiss={() => {}}
          />
        </div>
      </ThemeProvider>,
    );

    // User-provided plan title with emoji renders verbatim intact
    const userTitles = [...container.querySelectorAll('[data-asis-user-title="true"]')].map(
      (el) => el.textContent,
    );
    expect(userTitles.some((text) => text === '🐙 Bloque 1 Backend')).toBe(true);

    // Chrome text (excluding user titles) contains ZERO Unicode emojis & ZERO forbidden symbol glyphs
    const chromeText = collectChromeText(container);
    expect(EMOJI_RE.test(chromeText)).toBe(false);
    expect(FORBIDDEN_CHROME_GLYPHS_RE.test(chromeText)).toBe(false);

    // All icons use Iconoir SVG <use href="#iconoir-...">
    const uses = [...container.querySelectorAll('svg use')];
    expect(uses.length).toBeGreaterThan(10);
    for (const useEl of uses) {
      expect(useEl.getAttribute('href')?.startsWith('#iconoir-')).toBe(true);
    }
  });

  test('AsisFloatingSidebar: collapse/expand, live search, "/" shortcut, Settled fold, plan switch, Settings & SSE pill', async () => {
    const selectedPlans: string[] = [];
    const selectedViews: string[] = [];
    let settingsOpened = 0;

    const container = await mount(
      <AsisFloatingSidebar
        activeView="plan"
        onSelectView={(v) => selectedViews.push(v)}
        plans={SAMPLE_PLANS}
        activePlanId="plan-1"
        onSelectPlan={(id) => selectedPlans.push(id)}
        onOpenSettings={() => {
          settingsOpened += 1;
        }}
        activeSkillCount={2}
        branchCount={3}
        isUnifiedMode
        isConnectedSse
      />,
    );

    const sidebar = container.querySelector('[data-asis-v2-sidebar="true"]')!;
    expect(sidebar.getAttribute('data-collapsed')).toBe('false');
    expect(container.querySelector('[data-asis-sse-status="connected"]')?.textContent).toContain('SSE');

    // Collapse via toggle button
    const toggleBtn = container.querySelector<HTMLButtonElement>('[data-asis-sidebar-toggle="true"]')!;
    await act(async () => {
      toggleBtn.click();
    });
    expect(sidebar.getAttribute('data-collapsed')).toBe('true');

    // Global '/' expands sidebar and focuses search input
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }));
    });
    await settle();
    expect(sidebar.getAttribute('data-collapsed')).toBe('false');
    const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(document.activeElement).toBe(searchInput);

    // Live search filters active plans (by project/skill/title)
    await setInputValue(searchInput, 'demo-brand-media');
    expect(container.querySelectorAll('[data-asis-active-plans="true"] [data-asis-plan-row]')).toHaveLength(1);
    const active = container.querySelector('[data-asis-active-plans="true"]')!;
    const repo = active.querySelector('section[aria-label="acme-app"]')!;
    expect(repo.textContent).toContain('1 waiting');
    expect(repo.querySelector('[data-asis-plan-row="plan-2"]')).not.toBeNull();
    expect(active.querySelector('section[aria-label="asis"]')).toBeNull();

    // Clear search and verify plan switch
    await setInputValue(searchInput, '');
    const plan2Btn = container.querySelector<HTMLButtonElement>('[data-asis-plan-row="plan-2"] button')!;
    await act(async () => {
      plan2Btn.click();
    });
    expect(selectedPlans).toEqual(['plan-2']);

    // Settled fold toggle reveals settled plans
    expect(container.querySelector('[data-asis-settled-list="true"]')).toBeNull();
    const settledToggle = container.querySelector<HTMLButtonElement>('[data-asis-settled-toggle="true"]')!;
    await act(async () => {
      settledToggle.click();
    });
    expect(container.querySelector('[data-asis-settled-list="true"] section[aria-label="asis"] [data-asis-plan-row="plan-settled"]')).not.toBeNull();

    // Settings button & Quick Git button
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-asis-open-settings="true"]')!.click();
      container.querySelector<HTMLButtonElement>('[data-asis-quick-git="true"]')!.click();
    });
    expect(settingsOpened).toBe(1);
    expect(selectedViews).toEqual(['git']);
  });

  test('AsisFloatingSidebar minimizedOnly: omits toggle, shows floating hover cards for each rail icon, opens active plans on /, and settles from ActivePlansCard', async () => {
    const settledCalls: Array<{ id: string; settled: boolean }> = [];
    const container = await mount(
      <AsisFloatingSidebar
        activeView="plan"
        onSelectView={() => {}}
        plans={SAMPLE_PLANS}
        activePlanId="plan-1"
        onSelectPlan={() => {}}
        onOpenSettings={() => {}}
        activeSkillCount={4}
        activeSkillNames={['asis-visual-explainer', 'asis-review', 'demo-skill', 'demo-driver']}
        branchCount={3}
        branchNames={['feat/planner-visual-embeds-rail', 'main', 't3/notes']}
        treeNodeCount={9}
        activePlanTitle="🐙 Bloque 1 Backend"
        activePlanVersion={3}
        isUnifiedMode
        isConnectedSse
        minimizedOnly
        onToggleSettle={(id, nextSettled) => settledCalls.push({ id, settled: nextSettled })}
      />,
    );

    const sidebar = container.querySelector('[data-asis-v2-sidebar="true"]')!;
    expect(sidebar.getAttribute('data-collapsed')).toBe('true');
    expect(container.querySelector('[data-asis-sidebar-toggle="true"]')).toBeNull();

    const hoverExpectations = [
      { selector: '[data-asis-view="plan"]', target: 'plan', heading: 'Plan', pill: 'v3', detail: '🐙 Bloque 1 Backend' },
      { selector: '[data-asis-view="tree"]', target: 'tree', heading: 'Árbol de Contexto', pill: '9 nodos', detail: 'Mapa de secciones y dependencias' },
      { selector: '[data-asis-view="skills"]', target: 'skills', heading: 'Skills del Plan', pill: '4 activas', detail: 'asis-visual-explainer · asis-review · demo-skill +1' },
      { selector: '[data-asis-view="git"]', target: 'git', heading: 'Git · Push & Merge', pill: '3 ramas', detail: 'feat/planner-visual-embeds-rail · main +1' },
      { selector: '[data-asis-active-plans-trigger="true"]', target: 'plans', heading: 'Planes activos', pill: '2 activos', detail: 'asis' },
      { selector: '[data-asis-open-settings="true"]', target: 'settings', heading: 'Configuración', pill: 'SSE', detail: 'Tema Papel Puro y preferencias' },
    ] as const;

    for (const item of hoverExpectations) {
      const btn = container.querySelector<HTMLButtonElement>(item.selector)!;
      expect(btn.hasAttribute('title')).toBe(false);
      await act(async () => {
        dispatchPointer(btn, 'pointerover', {});
      });
      const card = container.querySelector('[data-asis-rail-hover-card="true"]')!;
      expect(card).not.toBeNull();
      expect(card.getAttribute('data-asis-rail-hover-for')).toBe(item.target);
      expect(card.textContent).toContain(item.heading);
      expect(card.textContent).toContain(item.pill);
      expect(card.textContent).toContain(item.detail);
      await act(async () => {
        dispatchPointer(btn, 'pointerout', { relatedTarget: container });
      });
      expect(container.querySelector('[data-asis-rail-hover-card="true"]')).toBeNull();
    }

    // Pressing '/' in minimizedOnly mode opens AsisActivePlansCard instead of expanding sidebar
    const plansBtn = container.querySelector<HTMLButtonElement>('[data-asis-active-plans-trigger="true"]')!;
    await act(async () => {
      dispatchPointer(plansBtn, 'pointerover', {});
    });
    expect(container.querySelector('[data-asis-rail-hover-card="true"]')).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }));
    });
    await settle();
    expect(sidebar.getAttribute('data-collapsed')).toBe('true');
    const plansCard = container.querySelector<HTMLElement>('[data-asis-active-plans-card="true"]')!;
    expect(plansCard.dataset.state).toBe('open');
    // Hover card hides while AsisActivePlansCard is open
    expect(container.querySelector('[data-asis-rail-hover-card="true"]')).toBeNull();

    // Archive and reactivate directly inside AsisActivePlansCard
    await act(async () => {
      plansCard.querySelector<HTMLButtonElement>('[data-asis-settle-plan="plan-1"]')!.click();
      plansCard.querySelector<HTMLButtonElement>('[data-asis-settle-plan="plan-settled"]')!.click();
    });
    expect(settledCalls).toEqual([
      { id: 'plan-1', settled: true },
      { id: 'plan-settled', settled: false },
    ]);
  });

  test('header can hide branch controls and keep its title read-only', async () => {
    const container = await mount(<AsisPlanHeaderBar title="Session title" projectName="Project" version={1} status="active" branches={SAMPLE_BRANCHES} showBranchControl={false} />);
    const header = container.querySelector('[data-asis-v2-header]')!;
    expect(header.textContent).toContain('Session title');
    expect(header.querySelector('[data-asis-branch-pill]')).toBeNull();
    expect(header.querySelector('[data-asis-branch-popover]')).toBeNull();
    expect(header.querySelectorAll('button')).toHaveLength(0);
    await act(async () => { (header.querySelector('[data-asis-user-title]') as HTMLElement)?.click(); });
    expect(header.querySelector('input')).toBeNull();
  });

  test('AsisPlanHeaderBar: 3 zones, multi-branch (+2) pill, popover open/Escape/Abrir Git, and inline rename', async () => {
    const renamed: string[] = [];
    let openedGit = 0;

    const container = await mount(
      <AsisPlanHeaderBar
        title="Edge Rollout"
        projectName="acme-app"
        planId="plan-1"
        version={2}
        viewingVersion={2}
        status="waiting"
        branches={SAMPLE_BRANCHES}
        canRename
        onRenameTitle={(next) => renamed.push(next)}
        onOpenGitView={() => {
          openedGit += 1;
        }}
        capsuleSlot={<div data-test-capsule-slot="true" />}
      />,
    );

    // Must NOT use <header> element to preserve legacy header query contracts
    expect(container.querySelector('header')).toBeNull();
    expect(container.querySelector('[data-asis-v2-header="true"]')).not.toBeNull();
    expect(container.querySelector('[data-test-capsule-slot="true"]')).not.toBeNull();

    // Single-line header: no second project row or branch status row; project name lives in title tooltip
    expect(container.querySelector('.asis-v2-project-row')).toBeNull();
    expect(container.querySelector('.asis-v2-plan-project')).toBeNull();
    expect(container.querySelector('.asis-v2-branch-status')).toBeNull();
    expect(container.querySelector('[data-asis-branch-status="true"]')).toBeNull();
    expect(container.querySelector<HTMLElement>('.asis-v2-doc-title')?.getAttribute('title')).toBe(
      'Edge Rollout · acme-app',
    );

    // Branch pill displays multi-branch (+2) label and version
    const branchBtn = container.querySelector<HTMLButtonElement>('[data-asis-branch-pill="true"]')!;
    expect(branchBtn.textContent).toContain('feat/edge-rollout (+2) · v2');
    expect(branchBtn.getAttribute('aria-expanded')).toBe('false');
    expect(branchBtn.classList.contains('is-conflict')).toBe(false);

    // Open branch popover
    await act(async () => {
      branchBtn.click();
    });
    expect(branchBtn.getAttribute('aria-expanded')).toBe('true');
    const popover = container.querySelector('[data-asis-branch-popover="true"]')!;
    expect(popover).not.toBeNull();
    expect(popover.textContent).toContain('feat/edge-dns');
    expect(popover.textContent).toContain('feat/edge-env');

    // Escape closes popover and restores focus to branch button
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[data-asis-branch-popover="true"]')).toBeNull();
    expect(document.activeElement).toBe(branchBtn);

    // Open again and click "Abrir Git · Push & Merge"
    await act(async () => {
      branchBtn.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-asis-open-git-from-popover="true"]')!.click();
    });
    expect(openedGit).toBe(1);
    expect(container.querySelector('[data-asis-branch-popover="true"]')).toBeNull();

    // Inline rename: clicking title focuses/selects input -> Enter saves and restores focus
    const editBtn = container.querySelector<HTMLButtonElement>('button[data-asis-user-title]')!;
    expect(container.querySelectorAll('.asis-v2-plan-identity button')).toHaveLength(1);
    await act(async () => {
      editBtn.click();
    });
    const renameInput = container.querySelector<HTMLInputElement>('input[aria-label="Editar título del plan"]')!;
    expect(renameInput).not.toBeNull();
    expect(document.activeElement).toBe(renameInput);
    expect(renameInput.selectionStart).toBe(0);
    expect(renameInput.selectionEnd).toBe('Edge Rollout'.length);
    await setInputValue(renameInput, 'Edge Rollout v2');
    // IME composition ignores Enter
    await act(async () => {
      renameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
    });
    expect(renamed).toEqual([]);
    await act(async () => {
      renameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(renamed).toEqual(['Edge Rollout v2']);

    // Escape cancels without saving and restores focus
    const title = container.querySelector<HTMLButtonElement>('button[data-asis-user-title]')!;
    expect(document.activeElement).toBe(title);
    await act(async () => title.click());
    const cancelInput = container.querySelector<HTMLInputElement>('.asis-v2-title-input')!;
    await setInputValue(cancelInput, 'Discard this title');
    await act(async () => {
      cancelInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[data-asis-user-title]')?.textContent).toBe('Edge Rollout');
    expect(document.activeElement).toBe(container.querySelector<HTMLButtonElement>('button[data-asis-user-title]'));
    expect(renamed).toEqual(['Edge Rollout v2']);

    // Window blur (e.g. OS emoji picker via Super+., relatedTarget === null) keeps rename input open and preserves draft
    await act(async () => container.querySelector<HTMLButtonElement>('button[data-asis-user-title]')!.click());
    const emojiInput = container.querySelector<HTMLInputElement>('.asis-v2-title-input')!;
    await setInputValue(emojiInput, 'Edge Rollout 🚀');
    await act(async () => {
      emojiInput.blur();
    });
    const stillOpenInput = container.querySelector<HTMLInputElement>('input.asis-v2-title-input');
    expect(stillOpenInput).not.toBeNull();
    expect(stillOpenInput?.value).toBe('Edge Rollout 🚀');

    // Outside pointerdown cancels without saving
    await act(async () => {
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(container.querySelector('input.asis-v2-title-input')).toBeNull();
    expect(container.querySelector('[data-asis-user-title]')?.textContent).toBe('Edge Rollout');
    expect(renamed).toEqual(['Edge Rollout v2']);

    // Blur to another in-page focusable element (e.g. Tab) cancels without saving
    await act(async () => container.querySelector<HTMLButtonElement>('button[data-asis-user-title]')!.click());
    const tabInput = container.querySelector<HTMLInputElement>('.asis-v2-title-input')!;
    await setInputValue(tabInput, 'Tab discarded title');
    await act(async () => {
      branchBtn.focus();
    });
    expect(container.querySelector('input.asis-v2-title-input')).toBeNull();
    expect(container.querySelector('[data-asis-user-title]')?.textContent).toBe('Edge Rollout');
    expect(renamed).toEqual(['Edge Rollout v2']);

    // Switching planId cancels an in-progress rename without calling onRenameTitle
    await act(async () => container.querySelector<HTMLButtonElement>('button[data-asis-user-title]')!.click());
    expect(container.querySelector('input.asis-v2-title-input')).not.toBeNull();
    await act(async () => {
      root?.render(
        <AsisPlanHeaderBar
          title="Otro Plan"
          projectName="acme-app"
          planId="plan-2"
          version={1}
          viewingVersion={1}
          status="active"
          branches={SAMPLE_BRANCHES}
          canRename
          onRenameTitle={(next) => renamed.push(next)}
          capsuleSlot={<div data-test-capsule-slot="true" />}
        />,
      );
    });
    await settle();
    expect(container.querySelector('input.asis-v2-title-input')).toBeNull();
    expect(container.querySelector('[data-asis-user-title]')?.textContent).toBe('Otro Plan');
    expect(renamed).toEqual(['Edge Rollout v2']);

    // Conflict state marks the single-line branch pill without adding a second status row
    await act(async () => {
      root?.render(
        <AsisPlanHeaderBar
          title="Edge Rollout"
          projectName="acme-app"
          planId="plan-1"
          version={3}
          viewingVersion={2}
          status="waiting"
          hasConflict
          branches={SAMPLE_BRANCHES}
          onOpenGitView={() => {}}
          capsuleSlot={<div data-test-capsule-slot="true" />}
        />,
      );
    });
    await settle();
    const conflictPill = container.querySelector<HTMLButtonElement>('[data-asis-branch-pill="true"]')!;
    expect(conflictPill.classList.contains('is-conflict')).toBe(true);
    expect(conflictPill.getAttribute('data-asis-branch-conflict')).toBe('true');
    expect(conflictPill.getAttribute('title')).toBe('v3 disponible');
    expect(container.querySelector('.asis-v2-branch-status')).toBeNull();
  });

  test('AsisDecisionCapsule: 4px drag threshold, detach + undo re-anchor, comment drawer submit, and 409 conflict guard', async () => {
    const quickComments: string[] = [];
    let approveCalls = 0;
    let adoptCalls = 0;

    const CapsuleHarness: React.FC<{ conflict?: { expectedVersion: number; currentVersion: number } | null }> = ({
      conflict = null,
    }) => {
      const stageRef = useRef<HTMLDivElement>(null);
      const headerRef = useRef<HTMLDivElement>(null);
      return (
        <div ref={stageRef} style={{ width: '900px', height: '600px', position: 'relative' }}>
          <div ref={headerRef}>
            <AsisDecisionCapsule
              boundsRef={stageRef}
              headerRef={headerRef}
              planLabel="asis / Bloque 2 v1"
              version={1}
              conflict={conflict}
              onAdoptLatestConflict={() => {
                adoptCalls += 1;
              }}
              onOpenSkills={() => {}}
              onAddQuickComment={(text) => quickComments.push(text)}
              onFeedback={() => {}}
              onApprove={() => {
                approveCalls += 1;
              }}
            />
          </div>
        </div>
      );
    };

    const container = await mount(<CapsuleHarness />);
    expect(container.querySelector('[data-asis-capsule-diff="true"]')).toBeNull();
    expect(container.querySelector('[data-asis-capsule="true"]')?.textContent).not.toContain('Cambios');
    const wrap = container.querySelector<HTMLElement>('[data-asis-capsule-wrap="true"]')!;
    const dragHandle = container.querySelector<HTMLButtonElement>('[data-asis-capsule-drag="true"]')!;
    const stage = wrap.parentElement!.parentElement!;
    stage.getBoundingClientRect = () => new DOMRect(0, 0, 900, 600);
    wrap.getBoundingClientRect = () =>
      new DOMRect(Number.parseFloat(wrap.style.left) || 0, Number.parseFloat(wrap.style.top) || 0, 350, 40);
    const commentToggle = container.querySelector<HTMLButtonElement>('[data-asis-capsule-comment="true"]')!;
    const drawer = container.querySelector('[data-asis-comment-drawer="true"]')!;

    // Below 4px threshold: stays docked
    await act(async () => {
      dispatchPointer(dragHandle, 'pointerdown', { clientX: 100, clientY: 20, button: 0, pointerId: 7 });
      dispatchPointer(dragHandle, 'pointermove', { clientX: 102, clientY: 21, button: 0, pointerId: 7 });
    });
    expect(wrap.getAttribute('data-detached')).toBe('false');
    expect(container.querySelector('[data-asis-capsule-dock="true"]')).toBeNull();

    // Past 4px threshold: detaches and reveals re-anchor undo button
    await act(async () => {
      dispatchPointer(dragHandle, 'pointermove', { clientX: 140, clientY: 570, button: 0, pointerId: 7 });
      dispatchPointer(dragHandle, 'pointerup', { clientX: 140, clientY: 570, button: 0, pointerId: 7 });
    });
    expect(wrap.getAttribute('data-detached')).toBe('true');
    const dockBtn = container.querySelector<HTMLButtonElement>('[data-asis-capsule-dock="true"]')!;
    expect(dockBtn).not.toBeNull();
    expect(dockBtn.getAttribute('aria-label')).toBe('Volver a anclar la cápsula');

    await act(async () => {
      commentToggle.click();
    });
    expect(drawer.classList.contains('is-open')).toBe(true);
    expect(drawer.classList.contains('opens-up')).toBe(true);

    // Click undo re-anchors capsule back to docked center-top
    await act(async () => {
      dockBtn.click();
    });
    expect(wrap.getAttribute('data-detached')).toBe('false');
    expect(container.querySelector('[data-asis-capsule-dock="true"]')).toBeNull();
    expect(drawer.classList.contains('opens-up')).toBe(false);

    // General Comment drawer attaches the draft.
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Escribir comentario general"]')!;
    await setInputValue(textarea, 'Validar contraste en Papel Puro');
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-asis-drawer-attach="true"]')!.click();
    });
    expect(quickComments).toEqual(['Validar contraste en Papel Puro']);
    expect(drawer.classList.contains('is-open')).toBe(false);

    // Re-render in 409 Conflict state: blind Approve is blocked and Cargar v2 calls onAdoptLatestConflict
    await act(async () => {
      root?.render(<CapsuleHarness conflict={{ expectedVersion: 1, currentVersion: 2 }} />);
    });
    await settle();

    expect(container.querySelector('[data-asis-capsule="true"]')?.getAttribute('data-conflict')).toBe('true');
    expect(container.querySelector('[data-asis-capsule-approve="true"]')).toBeNull();
    expect(container.querySelector<HTMLButtonElement>('[data-asis-capsule-feedback="true"]')?.disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('[data-asis-drawer-send="true"]')?.disabled).toBe(true);
    const adoptBtn = container.querySelector<HTMLButtonElement>('[data-asis-conflict-adopt="true"]')!;
    expect(adoptBtn).not.toBeNull();
    expect(adoptBtn.textContent).toContain('Cargar v2');

    await act(async () => {
      adoptBtn.click();
    });
    expect(adoptCalls).toBe(1);
    expect(approveCalls).toBe(0);
  });

  test('AsisDecisionCapsule retains the optional legacy diff action', async () => {
    let toggles = 0;
    const container = await mount(<AsisDecisionCapsule version={2} canShowDiff onToggleDiff={() => { toggles++; }} />);
    const button = container.querySelector<HTMLButtonElement>('[data-asis-capsule-diff="true"]');
    expect(button).not.toBeNull();
    expect(button?.disabled).toBe(false);
    await act(async () => { button!.click(); });
    expect(toggles).toBe(1);
  });

  test('AsisDecisionCapsule without active gate: opens drawer when empty, enables feedback with annotations, and keeps capsule separator', async () => {
    let feedbackCalls = 0;
    const sentComments: string[] = [];

    const container = await mount(
      <AsisDecisionCapsule
        version={2}
        status="approved"
        hasActiveGate={false}
        annotationCount={0}
        feedbackTitle="Copiar feedback (sin compuerta activa)"
        onFeedback={() => {
          feedbackCalls += 1;
          return true;
        }}
        onSendWithComment={(text) => {
          sentComments.push(text);
          return true;
        }}
        approveDisabled
      />,
    );

    expect(container.querySelector('.asis-v2-capsule-sep')).not.toBeNull();
    const feedbackBtn = container.querySelector<HTMLButtonElement>('[data-asis-capsule-feedback="true"]')!;
    const drawer = container.querySelector('[data-asis-comment-drawer="true"]')!;
    const drawerSend = container.querySelector<HTMLButtonElement>('[data-asis-drawer-send="true"]')!;

    // Enabled even without active gate, with descriptive title
    expect(feedbackBtn.disabled).toBe(false);
    expect(feedbackBtn.getAttribute('title')).toBe('Copiar feedback (sin compuerta activa)');
    expect(drawerSend.disabled).toBe(true);

    // Clicking capsule Feedback with 0 annotations and empty draft opens the drawer instead of doing nothing
    await act(async () => {
      feedbackBtn.click();
    });
    expect(drawer.classList.contains('is-open')).toBe(true);
    expect(feedbackCalls).toBe(0);

    // Typing a comment enables Enviar feedback in drawer
    const ta = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Escribir comentario general"]')!;
    await setInputValue(ta, 'Ajustar timeout en prod');
    expect(drawerSend.disabled).toBe(false);
    await act(async () => {
      drawerSend.click();
    });
    await settle();
    expect(sentComments).toEqual(['Ajustar timeout en prod']);
    expect(drawer.classList.contains('is-open')).toBe(false);

    // With existing annotations (💬 2) and empty draft, BOTH capsule Feedback and drawer Enviar feedback work directly
    await act(async () => {
      root?.render(
        <AsisDecisionCapsule
          version={2}
          status="approved"
          hasActiveGate={false}
          annotationCount={2}
          feedbackTitle="Copiar feedback (sin compuerta activa)"
          onFeedback={() => {
            feedbackCalls += 1;
            return true;
          }}
          approveDisabled
        />,
      );
    });
    await settle();
    expect(container.querySelector<HTMLButtonElement>('[data-asis-capsule-feedback="true"]')?.disabled).toBe(false);
    expect(container.querySelector<HTMLButtonElement>('[data-asis-drawer-send="true"]')?.disabled).toBe(false);
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-asis-capsule-feedback="true"]')!.click();
    });
    await settle();
    expect(feedbackCalls).toBe(1);
  });

  test('AsisSkillsView & AsisGitPanelView: active skills detection + honest Bloque 1.5 disabled Git controls', async () => {
    const container = await mount(
      <div>
        <AsisSkillsView
          planTitle="Bloque 2 UI"
          markdown="Aplicamos /demo-orchestrator y $demo-breakers."
          initialCatalog={SAMPLE_SKILLS}
        />
        <AsisGitPanelView
          planTitle="Bloque 2 UI"
          projectName="asis"
          branches={SAMPLE_BRANCHES}
          settings={{ conventionalCommits: true, requireNeonReviewBeforePush: true }}
        />
      </div>,
    );

    // Active skills grid detects only the 2 referenced skills
    const activeCards = container.querySelectorAll('[data-asis-active-skills-grid="true"] [data-asis-skill-card]');
    expect(activeCards).toHaveLength(2);
    expect(container.querySelector('[data-asis-installed-skills-list="true"]')).toBeNull();

    // Expanding installed catalog reveals the remaining unreferenced skill
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-asis-installed-skills-toggle="true"]')!.click();
    });
    expect(
      container.querySelector('[data-asis-installed-skills-list="true"] [data-asis-skill-card="catalogo-extra"]'),
    ).not.toBeNull();

    // Git view renders branch tree and explicitly disabled Bloque 1.5 controls (zero fake push)
    const gitView = container.querySelector('[data-asis-git-view="true"]')!;
    expect(gitView.textContent).toContain('feat/edge-rollout');
    expect(gitView.textContent).toContain('feat/edge-dns');
    const groupBtn = gitView.querySelector<HTMLButtonElement>('[data-asis-git-group-btn="true"]')!;
    const pushBtn = gitView.querySelector<HTMLButtonElement>('[data-asis-git-push-btn="true"]')!;
    expect(groupBtn.disabled).toBe(true);
    expect(pushBtn.disabled).toBe(true);
  });

  test('AsisSettingsModal: 5 tabs, Apariencia switches real ThemeProvider mode (light -> dark), and Escape closes modal', async () => {
    let closed = 0;
    const settingsPatchLog: Array<Partial<AsisV2SettingsState>> = [];
    let observedMode = '';

    const ModeObserver: React.FC = () => {
      const { mode } = useTheme();
      observedMode = mode;
      return null;
    };

    const container = await mount(
      <ThemeProvider defaultTheme="light" defaultColorTheme="papel-puro">
        <ModeObserver />
        <AsisSettingsModal
          open
          onClose={() => {
            closed += 1;
          }}
          settings={DEFAULT_ASIS_V2_SETTINGS}
          onUpdateSettings={(patch) => settingsPatchLog.push(patch)}
          isUnifiedMode
          isConnectedSse
          activeProjectName="asis"
          activePlanId="plan-1"
        />
      </ThemeProvider>,
    );

    // Renders all 5 tabs
    const tabs = container.querySelectorAll('[data-asis-settings-tab]');
    expect(tabs).toHaveLength(5);

    // Toggle a setting in General
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-asis-setting-toggle="blockBlind409"]')!.click();
    });
    expect(settingsPatchLog).toEqual([{ blockBlind409: false }]);

    expect(tabs[1].textContent).toContain('Theme');
    expect(tabs[1].querySelector('use')?.getAttribute('href')).toBe('#iconoir-palette');

    // Switch to Theme tab and toggle ThemeProvider light -> dark
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-asis-settings-tab="appearance"]')!.click();
    });
    expect(container.querySelectorAll('[data-asis-theme-option]')).toHaveLength(0);
    expect(container.textContent).toContain('Papel Puro');
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-asis-mode-option="light"]')!.click();
    });
    expect(observedMode).toBe('light');
    expect(document.documentElement.classList.contains('light')).toBe(true);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-asis-mode-option="dark"]')!.click();
    });
    expect(observedMode).toBe('dark');
    expect(document.documentElement.classList.contains('light')).toBe(false);

    // Escape closes modal
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(closed).toBe(1);
  });

  test('Theme grid switch persists a real choice', async () => {
    const original = configStore.get('gridEnabled');
    try {
      const container = await mount(<ThemeProvider><AsisSettingsModal open initialTab="appearance" onClose={() => {}} settings={DEFAULT_ASIS_V2_SETTINGS} onUpdateSettings={() => {}} /></ThemeProvider>);
      const toggle = container.querySelector<HTMLButtonElement>('[aria-label="Cuadrícula"]')!;
      await act(async () => toggle.click());
      expect(configStore.get('gridEnabled')).toBe(!original);
      expect(toggle.getAttribute('aria-checked')).toBe(String(!original));
    } finally {
      await act(async () => { configStore.set('gridEnabled', original); });
    }
  });

  test('Theme plan width passes the selected width to its host', async () => {
    const widths: string[] = [];
    const container = await mount(<ThemeProvider><AsisSettingsModal open initialTab="appearance" onClose={() => {}} settings={DEFAULT_ASIS_V2_SETTINGS} onUpdateSettings={() => {}} planWidth="compact" onPlanWidthChange={width => widths.push(width)} /></ThemeProvider>);
    const select = container.querySelector<HTMLSelectElement>('#asis-plan-width')!;
    await act(async () => { select.value = 'wide'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(widths).toEqual(['wide']);
  });

  test('Theme text size changes the document setting', async () => {
    const original = configStore.get('documentTextSize');
    try {
      const container = await mount(<ThemeProvider><AsisSettingsModal open initialTab="appearance" onClose={() => {}} settings={DEFAULT_ASIS_V2_SETTINGS} onUpdateSettings={() => {}} /></ThemeProvider>);
      const group = container.querySelector('[aria-label="Tamaño del texto"]')!;
      const button = Array.from(group.querySelectorAll('button')).find(item => item.textContent === '21 px')!;
      await act(async () => button.click());
      expect(configStore.get('documentTextSize')).toBe(21);
      expect(button.getAttribute('aria-pressed')).toBe('true');
    } finally {
      await act(async () => { configStore.set('documentTextSize', original); });
    }
  });

  test('Theme document font saves presets and normalized installed family', async () => {
    const original = configStore.get('documentFontFamily');
    try {
      const container = await mount(<ThemeProvider><AsisSettingsModal open initialTab="appearance" onClose={() => {}} settings={DEFAULT_ASIS_V2_SETTINGS} onUpdateSettings={() => {}} /></ThemeProvider>);
      const select = container.querySelector<HTMLSelectElement>('#asis-document-font')!;
      await act(async () => { select.value = 'serif'; select.dispatchEvent(new Event('change', { bubbles: true })); });
      expect(configStore.get('documentFontFamily')).toBe('serif');
      await act(async () => { select.value = 'custom'; select.dispatchEvent(new Event('change', { bubbles: true })); });
      const input = container.querySelector<HTMLInputElement>('input')!;
      await setInputValue(input, '  Example Font  ');
      await act(async () => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
      expect(configStore.get('documentFontFamily')).toBe('Example Font');
      await setInputValue(input, '   ');
      await act(async () => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
      expect(configStore.get('documentFontFamily')).toBe('');
      expect(select.value).toBe('');
      expect(container.querySelector('input')).toBeNull();
    } finally {
      await act(async () => { configStore.set('documentFontFamily', original); });
    }
  });

  test('AsisGateNotificationToast: renders title/subtitle/actions, preserves user emoji with zero chrome emojis, fires callbacks, and hides when disabled', async () => {
    const opened: string[] = [];
    const dismissed: string[] = [];
    const notifications: AsisV2GateNotification[] = [
      {
        id: 'notif-1',
        planId: 'plan-42',
        projectName: 'asis',
        planTitle: '🐙 Bloque 2 UI',
        version: 4,
      },
    ];

    const container = await mount(
      <AsisGateNotificationToast
        notifications={notifications}
        enabled
        onOpenPlan={(id) => opened.push(id)}
        onDismiss={(id) => dismissed.push(id)}
      />,
    );

    const region = container.querySelector('[data-asis-v2-gate-toasts="true"]')!;
    expect(region).not.toBeNull();
    expect(region.getAttribute('role')).toBe('region');
    expect(region.getAttribute('aria-label')).toBe('Notificaciones de planes');

    const titleEl = container.querySelector('.asis-v2-gate-toast-title')!;
    expect(titleEl.textContent).toBe('asis · 🐙 Bloque 2 UI (v4)');
    expect(container.querySelector('.asis-v2-gate-toast-sub')?.textContent).toBe(
      'esperando feedback',
    );

    // User emoji preserved in planTitle; zero emojis or forbidden glyphs in UI chrome
    expect(container.querySelector('[data-asis-user-title="true"]')?.textContent).toBe(
      '🐙 Bloque 2 UI',
    );
    const chromeText = collectChromeText(container);
    expect(EMOJI_RE.test(chromeText)).toBe(false);
    expect(FORBIDDEN_CHROME_GLYPHS_RE.test(chromeText)).toBe(false);

    // Iconoir icons wired for bell, arrow-right, and xmark
    const hrefs = [...container.querySelectorAll('svg use')].map((el) =>
      el.getAttribute('href'),
    );
    expect(hrefs).toContain('#iconoir-bell');
    expect(hrefs).toContain('#iconoir-arrow-right');
    expect(hrefs).toContain('#iconoir-xmark');

    // Clicking "Ir al plan" invokes onOpenPlan(id)
    const openBtn = container.querySelector<HTMLButtonElement>(
      '[data-asis-gate-toast-open="notif-1"]',
    )!;
    expect(openBtn.textContent).toContain('Ir al plan');
    await act(async () => {
      openBtn.click();
    });
    expect(opened).toEqual(['notif-1']);

    // Clicking dismiss invokes onDismiss(id)
    const dismissBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Descartar notificación"]',
    )!;
    await act(async () => {
      dismissBtn.click();
    });
    expect(dismissed).toEqual(['notif-1']);

    // Hides completely when enabled={false}
    await act(async () => {
      root?.render(
        <AsisGateNotificationToast
          notifications={notifications}
          enabled={false}
          onOpenPlan={() => {}}
          onDismiss={() => {}}
        />,
      );
    });
    await settle();
    expect(container.querySelector('[data-asis-v2-gate-toasts="true"]')).toBeNull();
  });

  test('loadAsisV2Settings: defaults inAppGateNotifications=true and desktopPushNotifications=false for legacy storage payloads', () => {
    const previousRaw = window.localStorage.getItem(ASIS_V2_SETTINGS_STORAGE_KEY);
    try {
      window.localStorage.setItem(
        ASIS_V2_SETTINGS_STORAGE_KEY,
        JSON.stringify({
          autoGroupWorktrees: false,
          blockBlind409: true,
        }),
      );
      const loaded = loadAsisV2Settings();
      expect(loaded.autoGroupWorktrees).toBe(false);
      expect(loaded.blockBlind409).toBe(true);
      expect(loaded.inAppGateNotifications).toBe(true);
      expect(loaded.desktopPushNotifications).toBe(false);
    } finally {
      if (previousRaw === null) {
        window.localStorage.removeItem(ASIS_V2_SETTINGS_STORAGE_KEY);
      } else {
        window.localStorage.setItem(ASIS_V2_SETTINGS_STORAGE_KEY, previousRaw);
      }
    }
  });

  test('AsisSettingsModal General tab: exposes notification toggles and invokes Notification.requestPermission() on desktop push toggle', async () => {
    const originalNotificationDesc = Object.getOwnPropertyDescriptor(window, 'Notification');
    let permissionCalls = 0;
    let nextPermission: NotificationPermission = 'granted';

    class MockNotification {
      static permission: NotificationPermission = 'default';
      static async requestPermission(): Promise<NotificationPermission> {
        permissionCalls += 1;
        MockNotification.permission = nextPermission;
        return nextPermission;
      }
    }

    Object.defineProperty(window, 'Notification', {
      value: MockNotification,
      configurable: true,
      writable: true,
    });

    try {
      const patches: Array<Partial<AsisV2SettingsState>> = [];
      const container = await mount(
        <ThemeProvider defaultTheme="light" defaultColorTheme="papel-puro">
          <AsisSettingsModal
            open
            onClose={() => {}}
            settings={DEFAULT_ASIS_V2_SETTINGS}
            onUpdateSettings={(patch) => patches.push(patch)}
          />
        </ThemeProvider>,
      );

      const inAppToggle = container.querySelector<HTMLButtonElement>(
        '[data-asis-setting-toggle="inAppGateNotifications"]',
      )!;
      const desktopToggle = container.querySelector<HTMLButtonElement>(
        '[data-asis-setting-toggle="desktopPushNotifications"]',
      )!;
      expect(inAppToggle).not.toBeNull();
      expect(desktopToggle).not.toBeNull();
      expect(inAppToggle.getAttribute('aria-checked')).toBe('true');
      expect(desktopToggle.getAttribute('aria-checked')).toBe('false');

      // Toggle in-app gate notifications OFF
      await act(async () => {
        inAppToggle.click();
      });
      expect(patches[0]).toEqual({ inAppGateNotifications: false });

      // Toggle desktop push ON when permission is granted
      await act(async () => {
        desktopToggle.click();
      });
      await settle();
      expect(permissionCalls).toBe(1);
      expect(patches[1]).toEqual({ desktopPushNotifications: true });
      expect(container.querySelector('[data-asis-desktop-push-status]')).toBeNull();

      // Toggle desktop push ON when permission is denied -> shows inline warning note & keeps false
      MockNotification.permission = 'default';
      nextPermission = 'denied';
      await act(async () => {
        desktopToggle.click();
      });
      await settle();
      expect(permissionCalls).toBe(2);
      expect(patches[2]).toEqual({ desktopPushNotifications: false });
      const statusNote = container.querySelector('[data-asis-desktop-push-status="denied"]')!;
      expect(statusNote).not.toBeNull();
      expect(statusNote.querySelector('svg use')?.getAttribute('href')).toBe(
        '#iconoir-warning-triangle',
      );
      expect(EMOJI_RE.test(statusNote.textContent ?? '')).toBe(false);
    } finally {
      if (originalNotificationDesc) {
        Object.defineProperty(window, 'Notification', originalNotificationDesc);
      } else {
        delete (window as unknown as Record<string, unknown>).Notification;
      }
    }
  });

  test('useAsisDesktopGateNotifications: fires only when enabled && document.hidden && granted, deduplicates, and onclick focuses + opens plan', async () => {
    const originalNotificationDesc = Object.getOwnPropertyDescriptor(window, 'Notification');
    const originalHiddenDesc = Object.getOwnPropertyDescriptor(document, 'hidden');
    const originalFocusDesc = Object.getOwnPropertyDescriptor(window, 'focus');

    let isHidden = true;
    let focusCalls = 0;
    const opened: string[] = [];
    const created: Array<{
      title: string;
      options?: NotificationOptions;
      onclick: (() => void) | null;
      closed: boolean;
    }> = [];

    class MockDesktopNotification {
      static permission: NotificationPermission = 'granted';
      title: string;
      options?: NotificationOptions;
      onclick: (() => void) | null = null;
      closed = false;

      constructor(title: string, options?: NotificationOptions) {
        this.title = title;
        this.options = options;
        created.push(this);
      }

      close() {
        this.closed = true;
      }
    }

    Object.defineProperty(window, 'Notification', {
      value: MockDesktopNotification,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(document, 'hidden', {
      get: () => isHidden,
      configurable: true,
    });
    Object.defineProperty(window, 'focus', {
      value: () => {
        focusCalls += 1;
      },
      configurable: true,
      writable: true,
    });

    const sampleNotif: AsisV2GateNotification = {
      id: 'gate-1',
      planId: 'plan-99',
      projectName: 'acme-app',
      planTitle: 'Storage Sync',
      version: 3,
    };

    const HookHarness: React.FC<{
      notifications: AsisV2GateNotification[];
      enabled: boolean;
    }> = ({ notifications, enabled }) => {
      useAsisDesktopGateNotifications({
        notifications,
        enabled,
        onOpenPlan: (id) => opened.push(id),
      });
      return null;
    };

    try {
      // Disabled -> does not fire
      await mount(<HookHarness notifications={[sampleNotif]} enabled={false} />);
      expect(created).toHaveLength(0);

      // Visible tab (document.hidden === false) -> does not fire
      isHidden = false;
      await act(async () => {
        root?.render(<HookHarness notifications={[sampleNotif]} enabled />);
      });
      await settle();
      expect(created).toHaveLength(0);

      // Hidden tab but permission !== 'granted' -> does not fire
      isHidden = true;
      MockDesktopNotification.permission = 'default';
      await act(async () => {
        root?.render(<HookHarness notifications={[{ ...sampleNotif }]} enabled />);
      });
      await settle();
      expect(created).toHaveLength(0);

      // enabled && document.hidden && permission === 'granted' -> fires once
      MockDesktopNotification.permission = 'granted';
      await act(async () => {
        root?.render(<HookHarness notifications={[{ ...sampleNotif }]} enabled />);
      });
      await settle();
      expect(created).toHaveLength(1);
      expect(created[0].title).toBe('acme-app · Storage Sync (v3)');
      expect(created[0].options).toEqual({
        body: 'Esperando feedback en Asis',
        tag: 'asis-gate-gate-1',
      });

      // Repeated renders with same notification ID are deduplicated
      await act(async () => {
        root?.render(<HookHarness notifications={[{ ...sampleNotif }]} enabled />);
      });
      await settle();
      expect(created).toHaveLength(1);

      // Triggering onclick focuses window, calls onOpenPlan(id), and closes notification
      created[0].onclick?.();
      expect(focusCalls).toBe(1);
      expect(opened).toEqual(['gate-1']);
      expect(created[0].closed).toBe(true);

      // Dismissing notification prunes its ID so a future re-arrival can fire cleanly
      await act(async () => {
        root?.render(<HookHarness notifications={[]} enabled />);
      });
      await settle();
      await act(async () => {
        root?.render(<HookHarness notifications={[{ ...sampleNotif }]} enabled />);
      });
      await settle();
      expect(created).toHaveLength(2);
    } finally {
      if (originalNotificationDesc) {
        Object.defineProperty(window, 'Notification', originalNotificationDesc);
      } else {
        delete (window as unknown as Record<string, unknown>).Notification;
      }
      if (originalHiddenDesc) {
        Object.defineProperty(document, 'hidden', originalHiddenDesc);
      } else {
        delete (document as unknown as Record<string, unknown>).hidden;
      }
      if (originalFocusDesc) {
        Object.defineProperty(window, 'focus', originalFocusDesc);
      } else {
        delete (window as unknown as Record<string, unknown>).focus;
      }
    }
  });
});
