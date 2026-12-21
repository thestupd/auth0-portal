# Changelog

## [0.12.0](https://github.com/thestupd/auth0-portal/compare/v0.11.0...v0.12.0) (2026-12-21)


### Features

* the portal's own date picker, select, switch, checkbox and number controls ([#35](https://github.com/thestupd/auth0-portal/issues/35)) ([b483950](https://github.com/thestupd/auth0-portal/commit/b4839508b186c74f52c42360bd70ba420d3ed9ba))

## [0.11.0](https://github.com/thestupd/auth0-portal/compare/v0.10.0...v0.11.0) (2026-12-21)


### Features

* MCP tools for clients and access requests ([#33](https://github.com/thestupd/auth0-portal/issues/33)) ([0ed994e](https://github.com/thestupd/auth0-portal/commit/0ed994e024f268b522094da8e0b13a9249877d83))

## [0.10.0](https://github.com/thestupd/auth0-portal/compare/v0.9.0...v0.10.0) (2026-12-21)


### Features

* public sign-in clients for single-page and native apps ([#29](https://github.com/thestupd/auth0-portal/issues/29)) ([f38e59c](https://github.com/thestupd/auth0-portal/commit/f38e59c5e4b0c99779f558c797f64cb6e54dcf68))
* several clients per application ([#31](https://github.com/thestupd/auth0-portal/issues/31)) ([ad5503b](https://github.com/thestupd/auth0-portal/commit/ad5503b02830c8617f000c43e0a91b81c5157d35))

## [0.9.0](https://github.com/thestupd/auth0-portal/compare/v0.8.0...v0.9.0) (2026-12-21)


### Features

* applications call each other as themselves, replacing service accounts ([#27](https://github.com/thestupd/auth0-portal/issues/27)) ([6515885](https://github.com/thestupd/auth0-portal/commit/6515885ce02fc043846aebd011649255743643ef))

## [0.8.0](https://github.com/thestupd/auth0-portal/compare/v0.7.1...v0.8.0) (2026-12-21)


### Features

* show the version in the sidebar and in /api/config ([#25](https://github.com/thestupd/auth0-portal/issues/25)) ([d45e418](https://github.com/thestupd/auth0-portal/commit/d45e418899e79198e556eaa821a4c8257ab2048d))

## [0.7.1](https://github.com/thestupd/auth0-portal/compare/v0.7.0...v0.7.1) (2026-12-21)


### Bug fixes

* accept portal tokens only from the portal's own clients ([#23](https://github.com/thestupd/auth0-portal/issues/23)) ([fcda7ef](https://github.com/thestupd/auth0-portal/commit/fcda7ef79aec5dc15d82fe4a923b180ac3b9dc7d))

## [0.7.0](https://github.com/thestupd/auth0-portal/compare/v0.6.0...v0.7.0) (2026-12-21)


### Features

* longer application tokens and a usage dashboard ([#21](https://github.com/thestupd/auth0-portal/issues/21)) ([772fca9](https://github.com/thestupd/auth0-portal/commit/772fca9364e3213b0936b5dee10f97356bb905a5))

## [0.6.0](https://github.com/thestupd/auth0-portal/compare/v0.5.0...v0.6.0) (2026-12-21)


### Features

* approval for new accounts, with auto-activated email domains ([#19](https://github.com/thestupd/auth0-portal/issues/19)) ([4be4555](https://github.com/thestupd/auth0-portal/commit/4be455579a92d12c3d21c7daa4ae5a6db08cf943))

## [0.5.0](https://github.com/thestupd/auth0-portal/compare/v0.4.0...v0.5.0) (2026-12-21)


### Features

* access requests for application roles ([#17](https://github.com/thestupd/auth0-portal/issues/17)) ([7c80392](https://github.com/thestupd/auth0-portal/commit/7c803921c3d84faaf41edd299042ab6eedcf47f2))

## [0.4.0](https://github.com/thestupd/auth0-portal/compare/v0.3.1...v0.4.0) (2026-12-21)


### Features

* application owners give their application's roles ([#12](https://github.com/thestupd/auth0-portal/issues/12)) ([aac7dd5](https://github.com/thestupd/auth0-portal/commit/aac7dd5d9b082dddd0f7b73856a14fe357cc6387))
* application owners manage their application and its roles ([#14](https://github.com/thestupd/auth0-portal/issues/14)) ([3b5d59e](https://github.com/thestupd/auth0-portal/commit/3b5d59eb11fed88e456c7802131551b7550d5c15))
* settings page for self-service and site branding ([#16](https://github.com/thestupd/auth0-portal/issues/16)) ([9624c6e](https://github.com/thestupd/auth0-portal/commit/9624c6e5dd261da26c7434aa3b250768080aa59c))

## [0.3.1](https://github.com/thestupd/auth0-portal/compare/v0.3.0...v0.3.1) (2026-12-20)


### Bug fixes

* make the build id unique per build ([#9](https://github.com/thestupd/auth0-portal/issues/9)) ([b9212c4](https://github.com/thestupd/auth0-portal/commit/b9212c4b70de15803557e2899ab657788fcc6116))

## [0.3.0](https://github.com/thestupd/auth0-portal/compare/v0.2.0...v0.3.0) (2026-12-19)


### Features

* AUTH0_LINK_CONNECTIONS limits automatic account linking to trusted connections ([b5bc4d6](https://github.com/thestupd/auth0-portal/commit/b5bc4d6a9eaeed1f240c6e0ed93c4fe850059a0c))


### Bug fixes

* accounts are linked only when both have verified the email ([b5bc4d6](https://github.com/thestupd/auth0-portal/commit/b5bc4d6a9eaeed1f240c6e0ed93c4fe850059a0c))
* delegated permissions (roles:write, roles:assign, groups:write, group ownership) can no longer pass on portal permissions the caller lacks ([b5bc4d6](https://github.com/thestupd/auth0-portal/commit/b5bc4d6a9eaeed1f240c6e0ed93c4fe850059a0c))
* group owners cannot change their own membership or give access past their own end date ([b5bc4d6](https://github.com/thestupd/auth0-portal/commit/b5bc4d6a9eaeed1f240c6e0ed93c4fe850059a0c))
* portal API access tokens last 15 minutes, so removed access takes effect quickly ([b5bc4d6](https://github.com/thestupd/auth0-portal/commit/b5bc4d6a9eaeed1f240c6e0ed93c4fe850059a0c))
* security headers and a Content-Security-Policy on everything the Worker serves ([b5bc4d6](https://github.com/thestupd/auth0-portal/commit/b5bc4d6a9eaeed1f240c6e0ed93c4fe850059a0c))
* sign-in and launch URLs must use https (http only on localhost) ([b5bc4d6](https://github.com/thestupd/auth0-portal/commit/b5bc4d6a9eaeed1f240c6e0ed93c4fe850059a0c))
* the first-administrator claim requires a verified email and works once per address ([b5bc4d6](https://github.com/thestupd/auth0-portal/commit/b5bc4d6a9eaeed1f240c6e0ed93c4fe850059a0c))
* the login action adds the email claim only for verified emails ([b5bc4d6](https://github.com/thestupd/auth0-portal/commit/b5bc4d6a9eaeed1f240c6e0ed93c4fe850059a0c))

## [0.2.0](https://github.com/thestupd/auth0-portal/compare/v0.1.0...v0.2.0) (2026-12-19)


### Features

* one-click Deploy to Cloudflare with a first-run setup page ([#5](https://github.com/thestupd/auth0-portal/issues/5)) ([b584fd3](https://github.com/thestupd/auth0-portal/commit/b584fd3e38782e9cb669c87130bf0418c8f73409))

## 0.1.0 (2026-12-18)


### Features

* `CLAIM_NAMESPACE` setting for the claims prefix (required by bootstrap) ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
* account linking: automatic at sign-in when exactly one other account has the same verified email, or by an administrator, moving groups and roles ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
* applications, permissions and roles on Auth0 RBAC, with groups whose members get the group's roles; group owners manage their own members ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
* audit log of every change, and recent sign-ins from Auth0 logs on user and application pages ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
* branding from the environment: `APP_NAME`, `APP_LOGO_URL`, `LOGIN_LOGO_URL`, `TENANT_LOGO_URL`, `WORKER_NAME` ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
* deploys from GitHub Actions on push to main, followed by bootstrap; all settings from environment variables ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
* end dates on group memberships and direct roles, removed by an hourly job ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
* first administrator claimed by `BOOTSTRAP_ADMIN_EMAIL` while nobody holds the role ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
* invites by email for people who have not signed in yet, applied on their first sign-in ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
* namespaced groups and roles claims, and each SSO app's own permissions in its ID token ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
* nightly drift sync between the portal and Auth0, with a guard against mass removal ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
* one-step offboarding: removes all access, blocks the account and revokes its sessions ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
* per-application sign-in gate: the login action lets people into an app only if they hold its `access` permission ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
* public About, Privacy and Terms pages, served when `ORG_NAME` is set ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
* remote MCP endpoint (`/mcp`) so AI assistants can make changes as you, with your permissions and in the audit log ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
* script to put your own Google OAuth client on the Auth0 Google connection ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
* service accounts for every application ([#8](https://github.com/thestupd/iam-portal/issues/8)) ([075d819](https://github.com/thestupd/iam-portal/commit/075d81979ecc8be7013cacc1ef94ff0a7c3ba431))
* shadcn-style Auth0 login page theme, applied by bootstrap ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
* sign-in on an Auth0 custom domain (`AUTH0_LOGIN_DOMAIN`) ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))


### Performance

* fewer Auth0 Management API calls (60 s list cache, bulk reads in sync and reconcile) ([947d1b3](https://github.com/thestupd/iam-portal/commit/947d1b3bc7eefcb7d474fda49d539b30f87c7721))
