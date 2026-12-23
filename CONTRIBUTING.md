# Contributing

Thanks for your interest in TestTrust.

## Setup

Use Node.js 22.18.0 or newer (see `.nvmrc`). Install each package separately:

```bash
cd target-app && npm ci
cd ../dashboard && npm ci
cd ../testtrust && npm ci
```

## Checks before a pull request

Run the typecheck and tests for the packages you changed:

```bash
cd target-app && npm run typecheck && npm test
cd ../dashboard && npm run typecheck && npm test
cd ../testtrust && npm test
```

From the repository root, after installing each package, you can run
`npm run typecheck` and `npm test`.

## Rules

- Do not edit files under `runs/` by hand. They are the recorded evidence of a
  run. To produce new evidence, run the agents.
- Do not weaken, skip, or delete tests to make a check pass.
- Keep application behavior unchanged unless the change is the point of the pull
  request.
- Keep the dashboard read-only. It must never write to `runs/`.
- Do not commit secrets or local `.env` files.
- Keep pull requests small and describe what changed and how you checked it.

## Reporting security issues

Do not open a public issue for a security problem. Follow
[SECURITY.md](SECURITY.md).
