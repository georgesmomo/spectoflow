# The team runner

A **runner** is a machine, in a container, whose only job is to host the team server's projects: it holds the clones of the
repositories, runs the agents on them, and (optionally) deploys over ssh. It connects **out** to the server with a machine token, the
same way a member's laptop does; nothing connects in.

The image (`runner/Dockerfile`, build context = the repo root) contains Node 22, git, ssh + rsync, **the spectoflow CLI from this very
checkout**, and the agents' own official CLIs at pinned versions: **Claude Code** (`npm install -g @anthropic-ai/claude-code`, pinned
`2.1.311`, the `stable` tag when written) and **Codex** (`npm install -g @openai/codex`, pinned `0.168.0`). Change the pins with
`--build-arg CLAUDE_CODE_VERSION=… --build-arg CODEX_VERSION=…`. It runs as the unprivileged `node` user, has no Docker daemon, and its
auto-updater is off (the versions are the ones you built).

## Start it

1. On the server, create a machine token under the account that should **own** the runner's projects (that account becomes each
   project's Owner and invites the team):

   ```bash
   docker compose exec server node cli.js token create --name=runner --owner-email=you@example.com
   ```
2. Write `runner/runner.env` (start from `runner/runner.env.example`; it is git-ignored):

   ```
   SPECTOFLOW_SERVER_URL=https://dashboard.example.com
   SPECTOFLOW_MACHINE_TOKEN=spf_…
   SPECTOFLOW_MACHINE_NAME=team-runner      # informational: the server lists it under the name you gave the token
   ```

   Use the server's public **https** address. A machine token never travels over plain http (the hub refuses it, except to the same
   machine), even between two containers on one Docker network.
3. Start it (the `runner` profile keeps it out of a plain `docker compose up`):

   ```bash
   docker compose --profile runner up -d --build runner
   docker compose ps runner        # "healthy" once it is connected to the server
   ```

   Without compose: `docker build -f runner/Dockerfile -t spectoflow-runner .` then
   `docker run -d --name runner -e SPECTOFLOW_SERVER_URL=… -e SPECTOFLOW_MACHINE_TOKEN=… -v runner-workspace:/workspace -v runner-home:/home/node spectoflow-runner`.

The runner shows up as an online machine on the server (under the name you gave the token). It is **healthy** only while the hub is up
*and* connected: a wrong address or a revoked token shows as unhealthy, with the reason in `docker compose logs runner`. (A refused token
is reported as "run `spectoflow dashboard login` again", which is the laptop wording: on a runner, create a new machine token and update
`runner.env`.)

## Sign in to the agents (spectoflow never handles that token)

An agent on the runner can use **a member's own account** (an API key or a subscription they declared, in the Connections page), the
**runner's own** sign-in, or an API key in the runner's environment. For the runner's own sign-in, you do it yourself, inside the
container, with each vendor's own command:

```bash
docker compose exec runner claude login       # Claude Code
docker compose exec runner codex login        # Codex
```

The sign-in lives in the `runner-home` volume (`/home/node`), under the agents' own folders; spectoflow never reads it, stores it or
sends it anywhere. Read the vendors' terms about sharing a personal subscription across a team before you do this: the Connections page
shows the reminder, and an API key is the clean way to share. (`ANTHROPIC_API_KEY` / `CODEX_API_KEY` in `runner.env` also work.)

## Put a project on it

On the server's Connections page, connect GitHub or GitLab (`repositories.md`), *Browse repositories*, choose the runner under *Host on
runner*, and click *Host on runner* on a repository. The server mints a short-lived read credential and sends it to the runner over its
WebSocket. The runner:

1. clones the repository into `/workspace/.spectoflow/repos/<provider>/<owner>/<name>` (the credential is passed in the environment of
   that one `git` process as a header; it is not in the remote URL, a file, a log or the image);
2. runs `spectoflow init` there if the repository has no `.spectoflow/` yet (**not committed**: add and commit it from a pull request
   when you adopt spectoflow for the repository);
3. sets `remoteRuns: true` in the project's `config.json` and keeps that out of git (skip-worktree when the file is tracked, an
   exclude entry when not) so it cannot reach a teammate's clone through a commit;
4. registers and publishes it, so it appears on the server with the machine's owner as the project's Owner. The server links the
   repository to the project.

Run it again for the same repository (a restart with the volume intact) and nothing is cloned twice: the working tree is fast-forwarded.

### The remote-runs opt-in, and why the runner gives it

By default (D77, d09) a machine does not let the online dashboard start agents on it: its owner has to set `remoteRuns` in the
project's `config.json`, locally. A **runner is a dedicated machine whose reason to exist is to be driven from the server**, so
deploying the runner **is** that opt-in, and it gives it to the projects it hosts. Do not run a runner on a machine that is not meant
for that. The same flag also gates deploying from the online dashboard.

## From a task to a pull request

Members work as usual: start a task in isolation (a git worktree on the runner), review the diff, send feedback. With a repository linked
to the project, an **Open a pull request** button appears in the task drawer (online, for members with `project.write`): the runner
squashes the task's work into one commit authored by the app with the member as co-author and pushes `spectoflow/<task-id>`, the
server opens the pull request through the provider's API, and the link lands on the task. See `repositories.md` for the identity
and branch rules.

## Deploying from the dashboard

A member with **`project.deliver`** (Owner and Admin by default) can press **Deliver** on an environment in the project's Delivery
section (Info tab). What may be delivered from the online dashboard is decided on the machine, per environment:

- **`ssh`** environments: yes, when `remoteRuns` is on. The deploy is `rsync` then `ssh … docker compose up -d --build --wait` using
  **the runner's own ssh keys**. Give the runner one and authorise it on the target server (once):

  ```bash
  docker compose exec runner ssh-keygen -t ed25519            # then add ~/.ssh/id_ed25519.pub to the server's authorized_keys
  docker compose exec runner ssh deploy@app.example.com true  # once, to accept the host key (it never prompts afterwards)
  ```
- **`compose`** environments (Docker on the runner itself): only on a runner, and only if the container can reach a Docker daemon,
  which this image does not include. Mounting the host's Docker socket into the runner is equivalent to giving it root on the host:
  do it knowingly or not at all.
- Anywhere else (a member's own laptop): ssh only; compose environments stay local.

The environment must be named, and it comes from the project's committed `config.json` (an online member cannot edit it: files that
make tools run commands are refused online). Every delivery is audited (`op.deliver.run`, with the actor and the environment) and its
result, with who started it, is kept in `runtime.json` and shown in the Delivery section.

## Security notes

- The runner trusts the server it is logged in to (that is what the token means): the server can ask it to clone a repository and to
  run agents. Only deploy it against a server you run.
- A `provision` request is refused by any machine that is not a runner (`SPECTOFLOW_RUNNER=1`), so a server can never put a clone on a
  member's laptop.
- Agents on the runner can read their own environment: an API key in `runner.env` is the agent's credential. Prefer members' own
  accounts (decrypted only for one run, in that one process).
- The runner's volumes hold source code and the agents' sign-in. Back them up like any secret store, or accept re-cloning.
- Keep the image current: rebuild with newer pinned versions on purpose.

## What was verified

The image builds, starts with a machine token from its environment, connects to a local `--insecure-dev` server and shows as online;
`claude --version` and `codex --version` run in it. **Not verified:** a real `claude login` / `codex login` inside it, a real agent run
on it, a clone from a real GitHub or GitLab, an ssh deploy to a real server.
