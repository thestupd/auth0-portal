# Contributing

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Before you start

- **Bugs and small fixes:** open a pull request directly, or an issue if you are not sure it is a bug.
- **New features or behavior changes:** open an issue first, so we can agree on the approach before you
  spend time on it.
- **Security problems:** do not open a public issue; see [SECURITY.md](SECURITY.md).

## Setup

You need Node 24, a Cloudflare account and an Auth0 tenant (a free one is fine). Follow
[Local development](README.md#local-development) in the README. For changes that do not touch Auth0 or the
database, `npm install && npm run check` is enough.

## Making a change

1. Branch from `main`.
2. Keep the change focused: one fix or feature per pull request.
3. Add or update unit tests (`src/**/*.test.ts`, Vitest). Decision logic belongs in pure functions
   (`src/api/policy.ts`) so it can be tested without Auth0. A change to routes that talk to Auth0 belongs in
   `src/api/clients.flow.test.ts` too, which runs the API against an in-memory stand-in for Auth0.
4. Run `npm run check` (Biome, TypeScript, tests). CI runs the same checks.
5. Update the README when you change behavior, settings or the API.
6. Nothing deployment-specific goes in the code: new settings are environment variables, documented in
   `.env.example` and the README's configuration table.

## Pull request titles

Pull requests are squash-merged, and their titles become the commit messages that
[release-please](https://github.com/googleapis/release-please) reads to version releases and write the
changelog. Use [Conventional Commits](https://www.conventionalcommits.org):

| Title                                                                      | Release           |
| -------------------------------------------------------------------------- | ----------------- |
| `fix: keep invites when a group is renamed`                                | patch             |
| `feat: service accounts`                                                   | minor             |
| `feat!: rename the claims prefix setting` (or a `BREAKING CHANGE:` footer) | major             |
| `docs:`, `chore:`, `refactor:`, `test:`, `ci:`, `build:`                   | none on their own |

Describe in the pull request what changed and why, how you tested it, and anything operators must do on
upgrade (new settings, Auth0 scopes, migrations).

## Database changes

Edit `src/db/schema.ts`, run `npm run db:generate`, and commit the new file in `drizzle/`. Migrations must
work on a database that already has data: never edit a migration that has been released.

## License

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
