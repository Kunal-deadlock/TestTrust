---
name: morning-report
owner: kilo
description: Generate the TestTrust morning report in Markdown: flaky tests found (flip rates before/after), fixed/failed/quarantined with reasons, crashes and recoveries, final SonarQube gate status, "Needs you" items, and the headline "Suite flake rate: X% -> Y%". Optional Slack/Discord webhook.
---

# Morning Report Skill

## Purpose

Generate the end-of-night / morning report for the TestTrust unattended flake-hunting run. Used by the Reporter agent.

## Report format (Markdown)

```markdown
# TestTrust Morning Report

Generated: <ISO-8601 timestamp>
Run ID: <runId>
Duration: <HH:MM:SS>

## Headline

Suite flake rate: X% -> Y%

*X% = flaky tests / total tests before the run. Y% = flaky tests / total tests after fixes applied.*

## Flaky tests found

| Test | Cause | Flip rate before | Flip rate after | Status | PR |
|------|-------|------------------|-----------------|--------|----|
| src/foo.test.ts | timing | 40% | 0% | Fixed | #12 |
| src/bar.test.ts | shared-state | 30% | 30% | Failed (max retries) | — |

*Flip rate = runs where result changed / total runs.*

## Fixed tests

| Test | Cause | Change | PR link |
|------|-------|--------|---------|
| ... | ... | ... | ... |

## Failed tests (max retries exhausted)

| Test | Cause | Reason | Needs you? |
|------|-------|--------|------------|
| ... | ... | ... | Yes |

## Quarantined tests (last resort)

| Test | Cause | Reason for quarantine |
|------|-------|----------------------|
| ... | ... | ... |

## Crashes and recoveries

| Time stopped | Time resumed | Resumed from | Work repeated? |
|--------------|--------------|--------------|----------------|
| 03:12 | 03:13 | verify step of test X | No |

## Final SonarQube quality gate

Status: PASSED | FAILED
Project: <key>
Branch: main
Conditions: <list of failing conditions, if any>

## Needs you (human decisions required)

- <item 1>
- <item 2>

## Summary

- Flaky tests detected: N
- Fixed: N
- Failed: N
- Quarantined: N
- Crashes: N
- Recoveries: N
```

## Optional webhook

If `WEBHOOK_URL` is set (Slack or Discord), POST the report as a JSON payload:

```json
{
  "text": "TestTrust Morning Report: Suite flake rate X% -> Y%. Fixed N, failed N, quarantined N. Gate: PASSED.",
  "blocks": [...]
}
```

## Rules

- Be honest: include failures and quarantines, not only successes.
- Never hide a weak assertion or deleted test.
- "Needs you" items must be actionable by a human.
- The headline is exactly one line: "Suite flake rate: X% -> Y%".
