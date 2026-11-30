---
name: deploy-render
description: Deliver the app to Render — register the Render environment, then run `spectoflow deliver`, which starts a deploy of the service through Render's API (POST /v1/services/{id}/deploys), follows it until it is live, and health-checks the service address.
capability: operations
inputs: A project that already builds, pushed to the repository the Render service is connected to, and — from the USER — the service id (srv-…). The API key is theirs and stays in their shell.
outputs: A `render` environment in `.spectoflow/config.json` and a delivery result — Render says live and the app is healthy, or the failure code with its cause.
standard: Render API (api-docs.render.com), The Twelve-Factor App
---
# Deploy to Render

Render builds and runs the app itself, from the repository the service is connected to; spectoflow only asks it to
deploy and waits for its verdict. Never push the user's secrets anywhere, never create Render resources on your own.
A Render service has no preview-or-production switch: it deploys what its branch holds.

## When to use
The Deliver step with a target of `platform` and a Render service, or the user says "deploy it on Render". Not for a
server or local Docker (skill `deploy`), not for Netlify, Cloudflare Pages, Vercel, Coolify or Dokploy (their own skills).

## Method
1. **Ask for what only the user knows**: the **service id** (`srv-…`, in the service's URL on the Render dashboard).
2. **Check what Render will deploy.** It deploys what is **pushed** to the connected branch, not this working folder:
   `git status` and the branch must be pushed first. Say so if they are not and stop — pushing is the user's call.
3. **Register it**: `spectoflow env add <name> --type=render --service=srv-… [--url=https://<public url> --health=/health] [--clear-cache]`
   (`--token-env=NAME` if the variable is not `RENDER_API_KEY`). Without `--url` the service's own address is read from Render.
4. **The key is the user's.** Tell them to create an API key (Render → Account Settings → API Keys) and
   `export RENDER_API_KEY=…` in the shell that runs spectoflow. Never ask them to paste it to you, never write it to a file.
5. **Deliver**: `spectoflow deliver --env=<name>` (a policy gate may ask the user first — wait for it).
6. **On failure, act on the code**: `untrusted-platform` → the user runs `spectoflow env trust <name>`; `platform-auth` → the
   key is missing or wrong; `platform-not-found` → wrong service id; `platform-unreachable`; `deploy-failed` → Render
   names the status (build_failed, update_failed…): read the logs on the Render dashboard, fix, push, deliver again;
   `deploy-timeout`; `health-failed`. At most **three** attempts for the same code, then report it blocked.

## Output contract
```
::spectoflow role=operations kind=summary msg=<delivered to <name> at <url>, live and healthy — or the code and the cause>
```
A delivery that did not end healthy is never reported as done: end with `REJECTED: <code> — <one-line cause>`.

## Quality bar
- [ ] `spectoflow deliver` exited 0 in this session, not an earlier one.
- [ ] No token was written to a file, put on a command line or printed.
