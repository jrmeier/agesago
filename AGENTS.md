# Agent Directions

## Orca agents

- **Prefer Orca-managed agents whenever delegation is useful or a skill calls
  for another agent.** Use Orca for research, implementation, independent
  critique, review, testing, and handoffs when available.
- Read [the repository Orca guide](.agents/skills/orca-agents/SKILL.md) before
  launching agents or creating worktrees. It covers CLI discovery, managed
  workspaces, supervised work, and explicit fallbacks.
- Keep routine work with the current agent. Additional agents must have bounded
  responsibilities and must preserve the task's authority and safety limits.
- Do not silently substitute native subagents, raw agent CLI processes, or
  unmanaged worktrees when Orca can do the job.

## Eval-Driven Verification & Guardrails

- **Fast offline evals (`npm run eval:offline`):** Runs deterministic synthetic
  golden fixtures against real `agesago` modules (multiplayer protocol safety,
  lockstep determinism & divergence detection, save/load round-trip & corruption
  rejection, civ/tech/mapgen contracts, core combat counter invariants, and AI
  harness determinism). Writes `.cache/evals/offline-scorecard.json`.
- **Full verification harness (`npm run verify`):** Runs hygiene/secret scan,
  strict TypeScript typecheck (`tsc`), offline evals, full Vitest unit suite,
  and Vite production build. Writes `.cache/verify/report.json`.
- **Rules:** Follow `.cursor/rules/three-role-workflow.mdc` (Planner /
  Implementer / Adversarial Reviewer) and `.cursor/rules/agent-governance.mdc`
  (lockstep determinism, `NETWORK_VERSION`/`SAVE_VERSION` discipline, no secrets,
  no destructive git operations, deploy via CI only).
