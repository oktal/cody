# Cody

Cody is a terminal coding assistant built on [Pi](https://pi.dev). Ask it to trace a bug, explain unfamiliar code, or make a change in your repository. The conversation stays readable while it works: related tool calls are grouped, shell commands stay visible, and you can expand the output or inspect an edit before moving on.

## Working with Cody

- **Follow a session.** The [status line](packages/cody-statusline/README.md) shows your branch, model, and remaining context. Open the optional [activity map](packages/cody-activitymap/README.md) with `/activity-map` to see recent file reads, commands, and searches.
- **Check a source.** Ask Cody to [search the web](packages/cody-web-search/README.md) when a question depends on current documentation. Search results include citations so you can check the answer yourself.
- **Explore a side question.** In Herdr, `/thread` opens a [separate conversation](packages/cody-threads/README.md) in a new tab. Start it with the full history or a short recap, and leave the original session unchanged.

## Get started

From the repository root, launch Cody with Nix:

```sh
nix run
```

No separate Pi installation or configuration file is required. Cody uses your existing Pi credentials; if you haven’t signed in, type `/login`. To return to a saved conversation, run `nix run . -- --session /path/to/session.jsonl`.

## Development

`nix develop` provides the packaged `cody` command and the development tools. To run your working copy or check a change:

```sh
npm ci
./bin/cody
npm run check
```
