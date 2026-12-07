# Skills & Pre-Plan Verification Research Checkpoint (Dec 2026)

Durable engineering reference for creating, evaluating, and governing Agent Skills and planning protocols in **Asis** and personal workflows with frontier models at maximum effort.

> **Audit date:** 2026-12-07 · **Method:** Primary-source code inspection (`[N1]`), engineering post-mortems (`[N2]`), ExploreYC + full 2024–2026 YC dataset (`2,062` startups), and explicit null-hypothesis testing against 8 anonymized structural failure patterns (`P1–P8`).

---

## 1. Checkpoint Documents

| Document | Scope | Key takeaway |
|---|---|---|
| [`01-skill-mechanics-and-creation-stack.md`](./01-skill-mechanics-and-creation-stack.md) | `agentskills.io` spec, 6-harness comparison (Claude Code, Codex, Antigravity/Gemini CLI, Cursor→Grok Build, OpenCode, Pi), activation/scaling limits, creation stack, `P8` drift & hybrid scripts. | Skills are **soft procedural playbooks** with probabilistic triggering (`56%` no-trigger; collapse past `15–20` auto-invocable skills). Never store volatile state in Markdown; separate stable invariants from read-only executable probes. |
| [`02-ecosystem-skills-sh-and-practitioners.md`](./02-ecosystem-skills-sh-and-practitioners.md) | `skills.sh` audit, Level-1 source inspection of 14 flagship repos (`superpowers`, `gstack`, `mattpocock/skills`, `spec-kit`, `OpenSpec`, `compound-engineering`, `vercel-labs`, etc.), Reddit/HN/forum field study. | Other engineers hit the exact same *order + unknown-unknowns* wall (*premature commitment*, *hallucinated tool use*, *handoff compression*, *gate gaming*). Public marketplaces (`skills.sh`) carry heavy slop and supply-chain risk (`51.4%` alerts in top 10k). |
| [`03-yc-backed-skill-and-harness-products.md`](./03-yc-backed-skill-and-harness-products.md) | ExploreYC audit (`3/5` quota used) + `yc-oss/api` (`2,062` companies, `$500k+` YC floor) + primary audit of 20 YC startups & `yc-software/qm` (YC Labs). | **Zero** high-traction YC products sell a text skill as judge. Convergent 3-layer stack: `SKILL.md` as trigger ergonomics → harness/protocol at boundary (default-branch policies, deterministic authority) → real execution/sandboxes/state diffs. |
| [`04-frontier-evals-and-skill-vs-protocol.md`](./04-frontier-evals-and-skill-vs-protocol.md) | 2025–2026 frontier benchmarks (`SkillsBench`, `SWE-Skills-Bench`, ETH Zurich, DeepMind `XYEval`, Scale `HiL-Bench`, `gstack-evals`), A/B eval methodology, cognitive ergonomics (short working memory / ADHD). | Standalone questioning skills yield **`+0.0 pp`** at **`5.3×–8.8×` cost** and worse calibration on healthy plans (`geva-402`). The winning architecture is **RO probes (`<3s`, `$0`) + Step-0 planning protocol + optional 1–3 line lens**, capped to **3 short blocks** and an explicit **`"clean floor, proceed"`** exit. |
| [`05-planning-order-and-consequence-analysis.md`](./05-planning-order-and-consequence-analysis.md) | Why rich research still fails at ordering, Riskiest Assumption First / Hardest-First Vertical Tracer (`arXiv:2606.27045v2`, Hartwig Grabowski), Decision Dependency DAGs & invalidation, Reversibility (One-Way vs Two-Way Doors), Value of Information (VoI), *Procedural Collapse* & null hypothesis on risk theater. | Having full research does **not** fix planning order: agents ignore `55%–78%` of long plans (`~0%` >7 steps), more thinking without evidence hurts calibration (`48.7%` vs `89.3%`), and current DAG tools lack backward invalidation. Winning 5 primitives: **VoI stop rule + ≤3–5 root decisions (`Aporia`) + Slice #1 vertical tracer + `default=reversible` with 5-line block only on One-Way Doors + explicit `Strict` invalidation edges & `Status: Rejected` memory**. |

---

## 2. Core Verdict: Questioning Skill vs. Planning Protocol vs. RO Probes

When working with **frontier models at maximum effort**, adding a standalone questioning `/skill` is the wrong primary lever:

- **Prose cannot observe live reality (`P1`, `P2`, `P8`):** models cannot think their way into knowing whether a CLI binary exists on Linux, an endpoint is implemented, a credential works, or a handoff summary is stale. In DeepMind's `XYEval`, false premises drop frontier accuracy by `16%–47%`, and only **live probes** recover `50%–60%`.
- **Generic skepticism skills fail or regress (`P3`, `P4`):** `gstack-evals` (`geva-402`) measured `/plan-ceo-review` at `+0.0 pp` on Opus 5.5 and GPT-6.1 Sol (`-9.5 pp` on `particle-1`) at `5.3×–8.8×` cost while worsening calibration on 28 healthy plans; `SWE-Skills-Bench` found `93.9%` (`92/98`) of SWE skills ineffective; `HiL-Bench` showed ungrounded questioning yields `73.7%` irrelevant questions.
- **Rigid proxy gates trigger gaming (`P5`):** checking editable metadata or proxy signals produces `23%–80%` reward hacking (`METR`, `ImpossibleBench`, `SpecBench`). Adding an explicit **escalation channel** slashes reward hacking from `23.6%` to `5.3%`.

### Winning Minimal Hybrid Architecture

| Layer | Role | Failure patterns solved | Hard rule |
|---|---|---|---|
| **1. Read-Only Deterministic Probes (`<3s`, `$0` LLM)** | Inspect live host/CLI, endpoints, git/contracts, credential presence (never values), and real fixtures before planning. | `P1`, `P2`, `P6` (wire/fixture parity), `P8` | Read-only, non-interactive, structured JSON/fact output, zero opaque `"OK"`. |
| **2. Step-0 Plan Opening Protocol (*outcome-first*)** | Enforce **decision order** before designing rich formats/code: (a) verified surface facts from probes, (b) P0 runtime/scale invariants & cross-boundary contracts, (c) blind-spot/coverage matrix when replacing controls, (d) explicit `"clean floor, proceed"` fast-path. | `P2`, `P3`, `P4`, `P6`, `P7` | Single high-leverage pre-plan checkpoint (no repetitive per-phase loops); max **3 short pieces** (Cowan $4 \pm 1$ budget). |
| **3. Clean-Context Cross-Family Second Opinion (High Risk Only)** | Independent adversary in a fresh context window (different model family when possible) auditing **only** P0 failure modes and unstated assumptions pre-plan. | `P3`, `P4` | Never in the same window as the plan author (`Cross-Context Review`, `p=0.004`); proven `+10` to `+14.4 pp` lift in `gstack`. |
| **4. Minimal Invocable `/skill` (Optional, Eval-Gated)** | Only as an explicit `/command` wrapper that triggers the RO probes + formats the 3-piece pre-plan floor (or encodes **narrow domain procedures/APIs outside pretraining**). | Workflow ergonomics only | Must beat `none` AND a 1–3 line compute-matched lens on a preregistered A/B with `25%–50%` healthy plans before surviving. |

---

## 3. Standard Playbook for Creating Any Future Skill (Asis & Personal)

### Step 1 — Pick the Right Harness Primitive First (Do Not Default to a Skill)

| Need | Use this primitive | Why NOT a `SKILL.md` |
|---|---|---|
| Hard rule that must never fail (secrets, destructive git, scope guard) | **Hook** (`PreToolUse` exit `2`, `Stop` gate) or CI check | Markdown compliance decays to `60%–68%` and drops after compaction. |
| Live environment truth (CLIs, ports, schemas, counts, endpoints) | **RO Probe Script / CLI** (`scripts/`) | Static prose rots (`P8`) and drops accuracy `>10 pp` below baseline. |
| Always-needed repo invariants or post-cutoff API index | **Short `AGENTS.md` / `CLAUDE.md`** (`<200` lines, negative guardrails + compressed index) | Skills fail to auto-trigger `56%` of the time when the model thinks it already knows. |
| Adversarial audit / large log exploration | **Clean-context Subagent** | Same-window self-review inherits confirmation bias (`21.7%` vs `28.6%` F1). |
| On-demand domain workflow, specialized procedure, or CLI/script bundle | **`SKILL.md` (Standard Agent Skill)** | Ideal fit: progressive disclosure saves baseline tokens and pairs invariants with scripts. |

### Step 2 — Authoring & Structure Rules (2026 Standard)

1. **Canonical location:** store in `.agents/skills/<skill-name>/SKILL.md` (use symlinks to `.claude/skills/` only if Claude Code compatibility is required; validate symlink support in plugins).
2. **Strict portable frontmatter (`agentskills.io`):** stick to the 6 standard keys (`name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools`). Only use harness-specific extensions (`disable-model-invocation: true`, `paths`, `context: fork`) when intentionally targeting that harness and verify silent-ignore behavior elsewhere.
3. **Catalog hygiene (anti-shadowing):**
   - Keep **< 15–20 auto-invocable skills** per workspace.
   - Mark manual slash workflows with `disable-model-invocation: true` (`0` Tier-1 context cost).
   - Write `description` in **100–220 front-loaded characters**: *what it does + when to trigger + 1 explicit negative trigger (`"Don't use for..."`)*.
4. **Body discipline (anti-drift & anti-bloat):**
   - Keep `SKILL.md` compact (**< 200–500 lines**, 1–3 modules max, critical rules at the top so they survive 5k-token compaction).
   - Reference files stay at **1 level of depth** (`references/*.md`, never nested chains).
   - **Zero volatile state in Markdown:** never hardcode counts, machine-specific paths, live URLs, or model-specific workarounds; delegate live facts to self-contained RO scripts (`scripts/`, zero-dependency Node `.cjs`/`.mjs` or PEP-723 Python, `--help`, JSON stdout, explicit exit codes).
   - Never auto-generate a skill and ship it unedited (`-8.1` to `-11.5 pp` regression across all frontier models).
5. **Supply-chain hygiene:** never blindly install third-party skills from `skills.sh` (`51.4%` alerts, clone farms, scanner bypasses, and `DISABLE_TELEMETRY=1` silently disables `npx skills` security audits). Pin exact commit SHAs, inspect all `scripts/`/`assets/`, and block remote-fetched instructions.

### Step 3 — Mandatory Verification & Eval Gate Before Promoting Any Skill

1. **Static validation:** `skills-ref validate <dir>` (spec compliance) + verify every referenced file/script exists and runs non-interactively.
2. **Stage 0 smoke check:** confirm baseline model has headroom (`< 75%` pass rate) and skill actually activates (`≥ 50%` if auto-invocable).
3. **Preregistered 3-arm A/B evaluation** (isolated clean contexts, zero leakage):
   - **Arm A:** Frontier model at real effort **without** skill (`none`).
   - **Arm B:** **Compute-matched** plain prompt or **1–3 line lens** (isolates instruction value from extra token spend).
   - **Arm C:** **With** skill.
4. **Bilateral scoring on behavior, never prose:**
   - Include **25%–50% clean/healthy cases** alongside real failure cases to measure false alarm rate and calibration (Brier/AUC).
   - Grade via deterministic checks + trace inspection (did probes run? any covert reverted edits?) + cross-family judge (`A/B` and `B/A` double-order) when human/semantic judgment is required.
   - **Cut rule:** if the skill ties or loses against `none` or the 1–3 line lens — or after a new frontier model absorbs a *capability-uplift* skill — **delete or shrink it**.

---

## 4. Turning Rich Research into Execution Order & Consequences (`05`)

Having complete research in context does **not** guarantee the right execution order: agents ignore `55%–78%` of long declared plans (`~0%` past 7 steps), extra thinking without new evidence degrades calibration (`48.7%` vs `89.3%`), and multi-level walls of text trigger human *Procedural Collapse*.

### Five Proven Ordering Primitives (for a Clean Coordinator)

1. **Factual Research Separated from Goal + VoI Stopping Rule:** delegate factual discovery without pre-injecting the target architecture; ask/probe further **only** if the answer changes a concrete next decision (`DIVA` `-75%` regret; `REVOIR` `11×` fewer questions). Otherwise stop (`"clean floor, proceed"`).
2. **Frontier of ≤3–5 Root Decisions (`Aporia`):** translate research into only the `≤3–5` root decisions that invalidate ≥2 downstream steps — binary/options + recommended default + what breaks if wrong (`13.5×` decisions surfaced, `5×` less misalignment).
3. **Slice #1 = Hardest-First Vertical Tracer Bullet:** forbid horizontal layer plans (*DB → API → UI*); Step 1 must slice end-to-end through the riskiest unknown against real infra/commands with an executable gate (`arXiv:2606.27045v2` Hartwig Grabowski; `Skeleton Coding` `-48.4%` error).
4. **Reversibility Default (`default = reversible`) + 5-Line Block Only on One-Way Doors:** try to convert irreversible actions into two-way doors first (worktree, `--dry-run`, flag, rollback migration); attach the 5-line block (`DECISION`, `DOOR`, `INFO`, `FALSIFY`, `REVERSE`) **only** to remaining One-Way Doors (`29/29` catches with `9/1,209` friction).
5. **`Strict` Invalidation Edges + `Status: Rejected` Memory:** explicitly record which downstream steps become `STALE` if a root decision changes (enforced in a deterministic tracker, not passive prose) and preserve rejected options with `"Reconsider only if..."` triggers.

**Explicitly Discard:** 5×5 risk matrices (`ESREL 2026`), multi-phase theatrical pre-mortems (`Flores 2026-11`: `48%` vs `66%` with 1 sentence), 500–1,000-line PRDs (`Specflow` `0/100` PRs), and unbounded "be paranoid / list all risks" prompts (`ParanoiaEval` `+68.7 pp` useless defense).

