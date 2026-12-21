# Graph Report - TestTrust  (2026-12-21)

## Corpus Check
- cluster-only mode — file stats not available

## Summary
- 384 nodes · 649 edges · 20 communities (14 shown, 6 thin omitted)
- Extraction: 99% EXTRACTED · 1% INFERRED · 0% AMBIGUOUS · INFERRED: 5 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `e7279c58`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- Community 0
- Community 1
- Community 2
- Community 3
- Community 4
- Community 5
- Community 6
- Community 7
- Community 8
- Community 9
- Community 10
- Community 11
- Community 12
- Community 13
- Community 14
- Community 15

## God Nodes (most connected - your core abstractions)
1. `compilerOptions` - 18 edges
2. `loadSnapshot()` - 16 edges
3. `detectFlakyTests()` - 14 edges
4. `loadCheckpoint()` - 14 edges
5. `saveCheckpoint()` - 14 edges
6. `recordCrash()` - 12 edges
7. `recordResume()` - 12 edges
8. `fixTest()` - 12 edges
9. `compilerOptions` - 12 edges
10. `investigateFlakyTests()` - 11 edges

## Surprising Connections (you probably didn't know these)
- `fixTest()` --calls--> `loadCheckpoint()`  [EXTRACTED]
  testtrust/agents/fixer.ts → testtrust/lib/checkpoint.ts
- `verifyFix()` --calls--> `loadCheckpoint()`  [EXTRACTED]
  testtrust/agents/verifier.ts → testtrust/lib/checkpoint.ts
- `fixTest()` --calls--> `recordCrash()`  [EXTRACTED]
  testtrust/agents/fixer.ts → testtrust/lib/checkpoint.ts
- `verifyFix()` --calls--> `recordCrash()`  [EXTRACTED]
  testtrust/agents/verifier.ts → testtrust/lib/checkpoint.ts
- `fixTest()` --calls--> `recordResume()`  [EXTRACTED]
  testtrust/agents/fixer.ts → testtrust/lib/checkpoint.ts

## Import Cycles
- None detected.

## Communities (20 total, 6 thin omitted)

### Community 0 - "Community 0"
Cohesion: 0.05
Nodes (42): description, devDependencies, tsx, @types/node, typescript, vitest, engines, node (+34 more)

### Community 1 - "Community 1"
Cohesion: 0.10
Nodes (38): computeFlipRate(), detectFlakyTests(), ensureDirs(), loadExistingQueue(), log(), mainFile, parseVitestOutput(), QUEUE_FILE (+30 more)

### Community 2 - "Community 2"
Cohesion: 0.18
Nodes (31): demoSnapshot(), asNumber(), asRecord(), asString(), asStringArray(), buildTestRows(), deriveStage(), flakeRates() (+23 more)

### Community 3 - "Community 3"
Cohesion: 0.08
Nodes (11): fetchJson(), FetchOptions, add(), divide(), isPositive(), multiply(), subtract(), daysUntilYearEnd() (+3 more)

### Community 4 - "Community 4"
Cohesion: 0.10
Nodes (19): @future-agi/omega-core, applyPatch(), buildTirionPrompt(), callTirion(), createInitialStateWithRun(), Diagnosis, DIAGNOSIS_DIR, fixAllDiagnosed() (+11 more)

### Community 5 - "Community 5"
Cohesion: 0.13
Nodes (23): ensureDirs(), main(), ROOT, RUNS_DIR, STEP_LOG, stepLog(), drain(), ensureDirs() (+15 more)

### Community 6 - "Community 6"
Cohesion: 0.10
Nodes (24): countTestsInSuite(), CrashLogEntry, Diagnosis, DIAGNOSIS_DIR, execSync(), FIXES_DIR, FixResult, generateMorningReport() (+16 more)

### Community 7 - "Community 7"
Cohesion: 0.09
Nodes (21): @future-agi/omega-memory, @future-agi/omega-sdk, description, devDependencies, @future-agi/omega-core, @future-agi/omega-memory, @future-agi/omega-sdk, tsx (+13 more)

### Community 8 - "Community 8"
Cohesion: 0.10
Nodes (20): compilerOptions, allowImportingTsExtensions, esModuleInterop, forceConsistentCasingInFileNames, module, moduleResolution, noEmit, noImplicitOverride (+12 more)

### Community 9 - "Community 9"
Cohesion: 0.12
Nodes (9): RunStateManager, mainFile, ROOT, RUNS_DIR, stateMgr, STEP_LOG, stepLog(), TeamConfig (+1 more)

### Community 10 - "Community 10"
Cohesion: 0.17
Nodes (16): checkSonarGate(), createInitialStateWithRun(), Diagnosis, DIAGNOSIS_DIR, FIXES_DIR, log(), mainFile, ROOT (+8 more)

### Community 11 - "Community 11"
Cohesion: 0.12
Nodes (16): agents, detector, fixer, investigator, reporter, verifier, checkpointFile, maxAttemptsPerTest (+8 more)

### Community 12 - "Community 12"
Cohesion: 0.20
Nodes (14): DEFAULT_RUNS, env(), handle(), isSafePublicPath(), json(), MIME, options(), port (+6 more)

### Community 13 - "Community 13"
Cohesion: 0.13
Nodes (14): compilerOptions, declaration, esModuleInterop, forceConsistentCasingInFileNames, module, moduleResolution, outDir, resolveJsonModule (+6 more)

## Knowledge Gaps
- **8 isolated node(s):** `tsx`, `vitest`, `eslint`, `tsx`, `vitest` (+3 more)
  These have ≤1 connection - possible missing edges. (Counts symbols only; 209 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **6 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `@future-agi/omega-core` connect `Community 4` to `Community 1`, `Community 6`, `Community 7`, `Community 9`, `Community 10`?**
  _High betweenness centrality (0.268) - this node is a cross-community bridge._
- **What connects `tsx`, `vitest`, `eslint` to the rest of the system?**
  _8 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Community 0` be split into smaller, more focused modules?**
  _Cohesion score 0.046511627906976744 - nodes in this community are weakly interconnected._
- **Why does `typescript` connect `Community 0` to `Community 7`?**
  _High betweenness centrality (0.169) - this node is a cross-community bridge._
- **Should `Community 1` be split into smaller, more focused modules?**
  _Cohesion score 0.09856035437430787 - nodes in this community are weakly interconnected._
- **Should `Community 3` be split into smaller, more focused modules?**
  _Cohesion score 0.08266129032258064 - nodes in this community are weakly interconnected._
- **Should `Community 4` be split into smaller, more focused modules?**
  _Cohesion score 0.10256410256410256 - nodes in this community are weakly interconnected._