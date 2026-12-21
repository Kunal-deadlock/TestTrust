---
name: handoff-protocol
owner: kilo
description: How Kilo Code and Tirion split work and update BUILD_LOG.md after every task. Commit convention: every commit message starts with [kilo] or [tirion].
---

# Handoff Protocol (Kilo Code + Tirion)

## Work split

### Kilo Code owns
- Repo scaffolding, target-app with seeded flaky tests, config, SonarQube Cloud setup, GitHub workflows, scripts, README drafts
- Detector agent and Reporter agent
- Crash-recovery and checkpoint layer
- SonarQube gate skill, sonar-gate checks after each push

### Tirion owns
- Investigator, Fixer, and Verifier agents (the core "fix flaky tests" loop)
- The Omega team wiring that connects all agents
- Every fix at runtime: the Fixer calls `tirion --prompt "<task>"` headlessly
- Final integration, SonarQube cleanup, and the demo build

## Commit rules

- Every commit message starts with `[kilo]` or `[tirion]`.
- Kilo's commits: `[kilo] <description>`.
- Tirion's commits: `[tirion] <description>`.
- Tirion's share of commits and core logic must be equal to or larger than Kilo's.

## BUILD_LOG.md

Located at the repo root. Updated after every task. Format:

```markdown
# BUILD_LOG

| Date (UTC) | Agent | Task | Files changed | Why |
|------------|-------|------|---------------|-----|
| 2026-12-20T17:00:00Z | kilo | Created repo structure and Phase 1 skills | .agents/skills/* | Foundation for the agent team |
```

## Handoff procedure

1. When a task is assigned to the other agent, say so and stop. The other agent will pick it up.
2. Do not both edit the same file at the same time. Pull before starting, push when done.
3. Update BUILD_LOG.md after every completed task.
4. Commit with the correct `[kilo]` / `[tirion]` prefix.

## Pull-before-start / push-when-done

- Before editing any file, ensure you have the latest version (pull).
- After finishing a task, push your changes.
- If a merge conflict arises, resolve it before continuing.
