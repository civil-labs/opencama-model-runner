# GitHub setup

One-time settings the repository needs, outside the code, for CI, image
publishing and releases to work. Only a repository or organization admin can make
them. The layout follows
[civil-os's](https://github.com/civil-labs/civil-os/blob/main/docs/github-setup.md)
and the settings match Record Keeper's.

## 1. Release App and its credentials

Do this before the first merge that adds the workflows: `release-please.yml` runs
on every push to `main` and fails without it.

Tags created with the default `GITHUB_TOKEN` don't trigger other workflows, so
release-please signs in as a GitHub App, which lets a release tag start
`images.yml`.

- [ ] Give the `civil-labs-release` GitHub App access to this repository.
- [ ] Add this repository to the ones that can read these organization-level
  Actions credentials:

  | Name | Kind |
  |---|---|
  | `RELEASE_PLEASE_APP_ID` | Organization **variable** |
  | `RELEASE_PLEASE_PRIVATE_KEY` | Organization **secret** |

  To check, each of these should print its name:

  ```sh
  gh api repos/civil-labs/opencama-model-runner/actions/organization-variables --jq '.variables[].name'
  gh api repos/civil-labs/opencama-model-runner/actions/organization-secrets --jq '.secrets[].name'
  ```

"Allow GitHub Actions to create and approve pull requests" can stay off:
release-please opens its PRs as the App.

## 2. Customer terms

- [ ] Share the organization-level Actions secret `CUSTOMER_DENYLIST` with this
  repository. It holds terms that must never appear in a public repository, one
  per line. CI prints only the names of files that match, never the terms.
  Without the secret, the check passes with a warning.

A repository secret with the same name replaces the organization's, so don't set
both.

## 3. Merge settings

- [ ] Allow squash merging only, with the PR's title as the commit message.
  release-please reads the title as a conventional commit.

  ```sh
  gh api -X PATCH repos/civil-labs/opencama-model-runner \
    -F allow_squash_merge=true -F allow_merge_commit=false -F allow_rebase_merge=false \
    -f squash_merge_commit_title=PR_TITLE -f squash_merge_commit_message=BLANK
  ```

## 4. Branch rules

[`.github/rulesets/main.json`](../.github/rulesets/main.json) holds the rules for
`main`. GitHub doesn't apply the file by itself, so change both together.

- [ ] Create the ruleset, after the workflows are on `main`:

  ```sh
  gh api -X POST repos/civil-labs/opencama-model-runner/rulesets \
    --input .github/rulesets/main.json
  ```

- [ ] To apply a later change to the file, such as a new required check:

  ```sh
  id=$(gh api repos/civil-labs/opencama-model-runner/rulesets --jq '.[] | select(.name == "Main Squash Only").id')
  gh api -X PUT "repos/civil-labs/opencama-model-runner/rulesets/$id" --input .github/rulesets/main.json
  ```

It requires a pull request with one approval, allows squash merges only, and
blocks force pushes and deleting `main`. The repository's owner can bypass it, as
in Record Keeper. These checks must pass:

| Check | What |
|---|---|
| `check` | The TypeScript apps: typecheck, lint, tests, build |
| `worker` | The Python worker: lint, formatting, types, tests |
| `image` | Every app's image builds and passes its own `image-test.sh` |
| `e2e` | A browser goes through the demo as two people, and an OpenTelemetry Collector reads the logs |
| `No customer-specific data` | No tracked file holds a term from `CUSTOMER_DENYLIST` |
| `conventional-title` | The PR's title is a conventional commit |

- **Parts that don't exist yet are skipped,** and a skipped check counts as
  passing. `scripts/components.sh` looks for `package.json`,
  `apps/worker/pyproject.toml` and `apps/*/Dockerfile`, so each check starts by
  itself when its app arrives.
- **A PR opened before the workflows reached `main`** has no checks to pass.
  Update its branch from `main` to run them.

## 5. GitHub Container Registry

The first `main` run of `images.yml` with a Dockerfile creates
`ghcr.io/civil-labs/opencama-model-runner/{backend,worker}`. For each
package, in its **Package settings**:

- [ ] Set the visibility to **public**, so deployments can pull it anonymously.
- [ ] Under **Manage Actions access**, check that this repository has **Write**.

The worker image contains openavmkit, which is AGPL-3.0. Make it public only once
it includes openavmkit's license and a link to its source.

## 6. After the first release

- [ ] The first `feat:` or `fix:` merge makes release-please open a PR for
  `v0.1.0`. Merging it tags the release, and the tag adds `:v0.1.0` to the images
  `main` already built for that commit.
- [ ] Check that both tags of an image have the same digest, and that this passes
  for each one:

  ```sh
  gh attestation verify oci://ghcr.io/civil-labs/opencama-model-runner/backend:v0.1.0 \
    --repo civil-labs/opencama-model-runner
  ```

## 7. Release image missing

A `v*` tag doesn't build images. Its `promote` jobs wait for the ones `main` built
for the same commit, and fail if one never appears, or if `:vX.Y.Z` already points
at a different image.

1. Re-run the failed `main` Images run for the tagged commit, and wait for it.
2. On the tag's Images run, choose **Re-run failed jobs**.
