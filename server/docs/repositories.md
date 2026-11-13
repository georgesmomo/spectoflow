# Repositories: GitHub and GitLab

The team server can hold connections to GitHub and GitLab so that a project can be **hosted on a runner** (the server asks the
runner to clone the repository) and its finished tasks can become **pull requests / merge requests**. Everything is done from the
**Repositories** section of the Connections page (`/connections#repositories`).

What you need first:

- `BASE_URL` set to the server's public **https** address (every URL given to GitHub and GitLab is built from it).
- `SPECTOFLOW_VAULT_KEY` set (see the main README, "Vault"). The App's private key and every token are stored encrypted; without a
  vault key the server refuses to store them.
- Someone with the platform permission **`platform.manage_integrations`** (Platform Admin by default) to set GitHub or GitLab up
  once for the instance. After that, every member connects for themselves.

Nothing here ever shows a token again. A connection shows its name and account; a pasted token shows its last four characters.

## GitHub: one App per instance, created in one click

spectoflow uses a **GitHub App** (not a personal token, not an OAuth app): it is installed per organization or account, it acts
with short-lived tokens, and it can be limited to the repositories you choose.

1. **Create the App.** As a Platform Admin, open *Repositories > GitHub > Create the GitHub App*. Leave *Organization* empty to
   create it under your own account, or type an organization you own. Tick *public* only if you need to install it on accounts or
   organizations other than the one that owns it (a private App can only be installed where it was created).
   The server builds the App's *manifest* with its own address and posts it to GitHub; GitHub shows its confirmation page; you
   confirm; GitHub sends you back and the server exchanges the one-time code for the App's id, private key, client id/secret and
   webhook secret, and seals them in the vault. This is GitHub's
   [manifest flow](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest): the code is
   valid for one hour, so finish in one go.
2. **What the App is allowed to do.** `contents: write` and `pull_requests: write` (and the always-granted `metadata: read`).
   Nothing else: no issues, no workflows, no webhooks (the webhook is created inactive, its URL is a placeholder). In particular
   it cannot push a change to `.github/workflows/*` (GitHub requires the separate `workflows` permission for that); if you want
   that, add the permission on the App's settings page.
3. **Install it.** *Install on an account or organization* sends you to `github.com/apps/<slug>/installations/new`. Choose the
   account and the repositories (you can start with one). GitHub sends you back to the server.
4. **Connect.** The `installation_id` in that redirect is only a claim anyone can type, so the server does **not** trust it: it
   sends you through the App's OAuth sign-in (state + PKCE) and asks GitHub which installations *your* sign-in can reach
   (`GET /user/installations`). Only those become your connections. The user token it got for that call is thrown away.
   If the App was already installed by someone else, use *Connect an existing installation*: the same sign-in lists every
   installation you can use.
5. **Pick a repository.** *Browse repositories* on a connection lists what the installation can see. *Link to project* ties one to a
   project (needs `project.manage_settings` on it); *Host on runner* clones it on a runner and creates the project (see
   `runner.md`).

Installation access tokens are minted **when a call needs one**: a JWT signed (RS256) with the App's private key (issued 60 seconds
in the past, valid under 10 minutes) is exchanged at `POST /app/installations/{id}/access_tokens` for a token valid one hour,
**narrowed to the one repository** and, for a push or a pull request, to contents + pull requests. It is handed to one machine for one
git operation and not stored.

GitHub Enterprise Server: the base addresses can be overridden with `SPECTOFLOW_GITHUB_WEB_URL` and `SPECTOFLOW_GITHUB_API_URL`.
This is untested against a real GHES.

## GitLab: gitlab.com or your own instance

GitLab has no one-click equivalent for an instance-wide app, so the admin creates an **OAuth application** once and pastes its id and
secret:

1. In GitLab: *Admin > Applications > New application* (self-managed, instance-wide), or *your group > Settings > Applications*, or
   *your avatar > Edit profile > Access > Applications*. ([docs](https://docs.gitlab.com/integration/oauth_provider/))
2. **Redirect URI:** `<BASE_URL>/connect/gitlab/callback` (the page shows the exact address).
3. **Scopes:** tick **`api`** and nothing else. `api` is needed because merge requests are created through the API
   (`write_repository` alone can push but cannot open one).
4. Keep *Confidential* ticked (the default). Save, and copy the *Application ID* and the *Secret* (shown once).
5. On the Connections page: *Repositories > GitLab*: the GitLab address (`https://gitlab.com`, or yours; https, no path), the id and
   the secret. The secret is sealed in the vault.
6. Each member clicks **Connect with GitLab**. The server runs the authorization-code flow with `state` and PKCE; the access
   token (about two hours) and the refresh token are sealed in the vault.

Refresh: before any call the server checks the access token's expiry and, if it is within two minutes, refreshes it. GitLab
**rotates** the refresh token on every refresh (the old one stops working), so the new pair is stored before it is used, and
concurrent calls share one refresh. If GitLab refuses the refresh token (revoked, or unused for too long) the member is told to
connect again.

A GitLab OAuth grant acts **as the member** who connected, so merge requests are opened by that member; commits are still authored by
the generic `spectoflow[bot]` identity with the requester as co-author. (A bot actor on GitLab needs a project access token: use the
token fallback below.)

## The token fallback

*Repositories > Or paste an access token*: a **fine-grained personal access token** (GitHub; `Contents` and `Pull requests`
read/write on the repositories you choose) or a **personal / project access token** (GitLab; scope `api`, role Developer or more).
The server tries it against the provider before keeping it (so a typo is caught now), then seals it in the vault. For GitLab, give the
address unless the GitLab application above is already configured. It works without the App or the OAuth application, at the price of
being a long-lived credential tied to one person or project.

## Linking, and who can do what

| Action | Permission |
|---|---|
| Create / remove the GitHub App, save / remove the GitLab application | `platform.manage_integrations` (Platform Admin) |
| Connect, browse, disconnect your own connections | any signed-in member (they are yours) |
| Link or unlink a repository on a project | `project.manage_settings` on the project, and the connection must be yours |
| Open a pull request, sync a runner's clone | `project.write` on the project |
| Host a repository on a runner | you own the runner machine, and the connection is yours |

The credential is sent to **the machine that hosts the project** (the runner, or the owner's own computer for a project published from it),
over that machine's authenticated connection, for that one operation, and nowhere else. Link a repository through a connection of yours
only for projects whose machine you are willing to hand a one-hour, one-repository token.

Linking a repository gives the project's writers the ability to push **`spectoflow/<task-id>` branches** and open pull requests with
that connection's credentials: nothing else. The server chooses the branch name; it never pushes to another branch and never
force-pushes over commits it did not make (a branch that already exists with someone else's commits is refused).

## Commits: the app writes them, the member is co-author

When a task becomes a pull request, the runner squashes the task's work into **one commit** on top of where it started:

- **author and committer:** the app: `<slug>[bot]` with the email `<bot user id>+<slug>[bot]@users.noreply.github.com` (the bot
  account's id is fetched from `GET /users/<slug>[bot]` and cached), so GitHub shows the App. For a GitLab grant or a pasted token:
  `spectoflow[bot]`.
- **trailer:** `Co-authored-by: <member name> <email>` as the last paragraph. The name is the part of the member's email before the `@`
  (accounts have no display name yet). The email is the member's own address **only if it is verified**; otherwise a noreply address
  (`<user id>@users.noreply.<this server's host>`) is used, so nobody can be credited by an address they merely typed at signup.
- A `Co-authored-by:` line in a task's text is dropped: the trailer is the app's to write.

Re-sending after review feedback replaces the app's own earlier push (`--force-with-lease`, only when the branch tip is exactly what the
runner pushed last). The pull request / merge request is opened by the **server** through the provider's API with the same token; if one
already exists for the branch it is returned instead of an error. The link lands on the task like a local PR.

## Audit

`integration.github.start|create|delete`, `integration.gitlab.set|delete`, `repo.connect`, `repo.disconnect`, `repo.link`, `repo.unlink`,
`repo.sync`, `repo.push`, `repo.pr`, `runner.provision`, and (see the main README) `op.deliver.run`. Each has the actor, the project, a
short target and harmless facts (provider, repository, branch, commit sha). Never a token.

## What was checked, and what was not

The endpoints, field names, scopes and limits above were checked against GitHub's and GitLab's documentation. The server's side of
every exchange is tested against a scripted GitHub and GitLab (`server/test/helpers/providers.js`), and the git operations with the
real `git` against a local repository. **No real GitHub or GitLab was contacted**: there were no credentials to do so. In particular
the manifest's `hook_attributes` (inactive webhook with a placeholder URL), the exact acceptance of `callback_urls`, and the bot
account's email format (from secondary sources, not GitHub's own page) are what to look at first if a real round trip fails.
