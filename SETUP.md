# Profile README setup

This repository is the GitHub profile README for `machinya1701`. GitHub shows `README.md` on the
profile page because the repository name matches the username and the repository is public.

## How the cards work

`scripts/profile-stats.mjs` reads the GitHub GraphQL API and writes light and dark SVG cards to
`assets/`:

| Card | Shows |
| --- | --- |
| `stats-*.svg` | contributions, active days, pull requests opened and merged, merge rate, average PRs per month, issues, repositories |
| `streak-*.svg` | total contributions, current streak, longest streak |
| `languages-*.svg` | language share across owned, non-fork repositories, each weighted by the square root of its size so no single repository dominates |
| `heatmap-*.svg` | contribution heatmap for the last 26 weeks |
| `banner-*.svg` | the header banner (text is set in `BANNER` at the top of the script) |

It also refreshes the achievements block in `README.md` between the `ACHIEVEMENTS` markers. The
profile view counter comes from komarev.com and the tech icons from skillicons.dev; everything else is
generated here, so no third-party stats service can take the profile down.

The workflow `.github/workflows/profile-stats.yml` runs the tests and, once the token below is set,
regenerates the cards daily and commits them when they change.

## Including private work

The default Actions token only sees public activity, so the workflow does not use it: until the
token below exists, the daily run tests the generator and keeps the committed cards (generated
locally with private work included) rather than replacing them with public-only numbers. The
footer date on each card shows when it was last refreshed. To turn on daily refreshes:

1. Create a **fine-grained personal access token** (Settings, Developer settings, Personal access
   tokens, Fine-grained tokens):
   - Resource owner: `machinya1701`
   - Repository access: All repositories
   - Permissions (all read-only): Metadata, Contents, Pull requests, Issues
   - Expiry: one year, with a calendar reminder to rotate it
2. Add it to this repository as an Actions secret named `PROFILE_STATS_TOKEN`
   (Settings, Secrets and variables, Actions).
3. Run the workflow once from the Actions tab (Profile stats, Run workflow).

If a fine-grained token under-counts pull requests, use a classic token with the `repo` and
`read:user` scopes instead. It grants more than the cards need, so prefer the fine-grained token.

Also keep **Include private contributions on my profile** switched on (Settings, Public profile,
Contributions and activity), so private work counts on the contribution calendar.

## Run locally

```bash
node --test "scripts/*.test.mjs"
GITHUB_TOKEN="$(gh auth token)" node scripts/profile-stats.mjs
```

Node 20 or newer, no dependencies.

## Branch protection

`main` is deliberately left unprotected here, because the stats workflow commits refreshed cards
straight to it. Script changes still go through pull requests.
