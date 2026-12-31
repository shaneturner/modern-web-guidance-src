# Updating the locally installed skill

This is a fork of `GoogleChrome/modern-web-guidance-src` with telemetry and the `npx ...@latest` instructions removed. The `modern-web-guidance` skill on this machine is installed from a build of this repo, as a separate copy in each Claude profile:

- `~/.claude-personal/skills/modern-web-guidance`
- `~/.claude-work/skills/modern-web-guidance`

Changes here do not reach those copies until you build and install again.

## Rules

- Work on the `chore/upgrade-vulnerable-deps` branch. `main` is still Google's version, with telemetry.
- Do not install with `npx modern-web-guidance@latest`, `npx skills add GoogleChrome/modern-web-guidance` or the `googlechrome` plugin marketplace. Those install Google's version.
- Do not edit the installed copies. Change the source here, then reinstall.
- Remotes: `fork` (`shaneturner/modern-web-guidance-src`, public) is ours: pull from it and push to it. `origin` is Google's: never push to it.

## Rebuild and reinstall

Stop if `git status` shows changes you did not make, or if any step fails.

```sh
cd ~/Code/personal/modern-web-guidance-src
git status --short --branch   # expect chore/upgrade-vulnerable-deps
git pull --ff-only fork chore/upgrade-vulnerable-deps
pnpm install --frozen-lockfile && pnpm run build &&
node --test src/build/dist.test.ts &&   # fails if telemetry or @latest is back in the build
for p in personal work; do
  CLAUDE_CONFIG_DIR=~/.claude-$p node dist/skills-cli/skills/modern-web-guidance/modern-web.mjs install --global --yes --agent claude-code
done
```

## Check it

```sh
for p in personal work; do
  diff -rq ~/.claude-$p/skills/modern-web-guidance dist/skills-cli/skills/modern-web-guidance && echo "$p matches build"
  node ~/.claude-$p/skills/modern-web-guidance/modern-web.mjs search "light dismiss dialog" | head -1
done
```

Restart any open Claude session that does not show the new version.

## Bringing in Google's changes

Only do this when the user asks. Run `git fetch origin && git merge origin/main`, and keep this fork's side wherever a conflict would restore telemetry, `npx ...@latest` or the `update` command. Then run `pnpm install`, `pnpm audit` and `pnpm run preflight` before reinstalling.
