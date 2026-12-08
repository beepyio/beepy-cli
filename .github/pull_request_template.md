## What and why

<!-- What changes for the user, and why. Link the issue it closes: "Closes #123". -->

## How it was tested

<!-- Commands you ran and what you saw; new or changed tests. -->

## Checklist

- [ ] The title follows [Conventional Commits](https://www.conventionalcommits.org/) (`feat(cli): …`, `fix(sdk): …`); it becomes the squash commit.
- [ ] `npm run check` passes locally.
- [ ] Every behaviour change has a test.
- [ ] User-visible text comes from `packages/cli/src/i18n/`; `--help` and the README match the change.
- [ ] No secrets, API keys or personal data in code, tests, fixtures or output.
