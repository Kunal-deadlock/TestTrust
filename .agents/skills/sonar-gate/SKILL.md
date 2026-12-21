---
name: sonar-gate
owner: kilo
description: Check SonarQube Cloud quality gate status after each push and fix issues before merge. Gate must PASS before any change is accepted. Used by Kilo's Reporter and CI workflows.
---

# SonarQube Gate Skill

## Purpose

Ensure every change pushed to the repo passes the SonarQube Cloud quality gate before it is merged. Used by Kilo Code for the TestTrust project.

## Pre-merge gate requirements

A change is accepted only when the SonarQube Cloud quality gate status is **PASSED** on the target branch (main). The gate evaluates:

- Bugs: 0 new bugs
- Vulnerabilities: 0 new vulnerabilities
- Code smells: 0 new code smells (or within threshold)
- Coverage: meets the project threshold (e.g. >= 80%)
- Duplicated lines: within threshold
- Security hotspots: reviewed

## Procedure after each push

1. Run `sonar-scanner` (or the SonarQube CLI) on the changed branch.
2. Wait for the analysis to complete (CI reports the task ID).
3. Query the quality gate status via the SonarQube Cloud API:
   `GET /api/qualitygates/project_status?projectKey=<key>&branch=<branch>`
4. If gate is **PASSED**: the change is mergeable.
5. If gate is **FAILED**: list the failing conditions. Do not merge. Fix the issues and re-push.

## Fixing SonarQube issues

- New bugs/vulnerabilities: fix the code, do not suppress.
- New code smells: refactor to comply with SonarQube rules; only suppress with a justified `// sonar-ignore` comment when a rule is a false positive.
- Coverage below threshold: add tests, do not weaken existing tests.
- Duplicated lines: extract shared helpers.

## Output schema

```json
{
  "projectKey": "string",
  "branch": "string",
  "gateStatus": "PASSED|FAILED|ERROR",
  "conditions": [ { "metric": "string", "comparator": "string", "errorThreshold": "number", "actualValue": "number", "status": "OK|ERROR" } ],
  "checkedAt": "ISO-8601",
  "mergeable": boolean
}
```

## Rules

- Nothing is accepted or merged until SonarQube passes.
- Never suppress security vulnerabilities.
- Record gate status in every morning report.
- Gate check must run after every push, not only at the end of the night.
