# Storage Organizer

## Releasing
- Merging into `main` deploys to production (`.github/workflows/deploy.yml`).
- Work on a branch. Merge into `main` **only when the owner says so** (e.g. "merge and deploy"). That command covers that one release, not later ones.
- Before merging: run `npm test` and check the change against `wrangler dev`.
- After merging: check the Deploy workflow run and report whether it succeeded.
- A change to existing tables needs a file in `migrations/`, run once; `schema.sql` only creates what is missing.

See README.md for setup, features and the required GitHub secrets.
