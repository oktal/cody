# Cody

Cody is a set of extensions for the [Pi coding agent](https://pi.dev). It customizes the terminal interface and adds agent-facing tools while Pi owns tool execution and conversation management.

Cody groups consecutive tool calls to keep the conversation readable. Shell commands stay visible even when their output is collapsed. Expanding a call reveals its output, and edit previews show what changed.

The [status line](packages/cody-statusline/README.md) shows the current project, Git branch, model, context usage, and estimated cost.

[Web search](packages/cody-web-search/README.md) gives the agent research findings and cited sources using the OpenAI TypeScript SDK and Pi's existing Codex login.

## Try it

With Pi installed, these commands load Cody from the repository root for a single session:

```sh
npm ci
pi -e .
```

## Configuration

Cody works without a configuration file. Optional settings live in `~/.config/cody/config/config.json`, or `$XDG_CONFIG_HOME/cody/config/config.json` when `XDG_CONFIG_HOME` points to an absolute path.

Interface settings go under `extensions.ui`, footer settings under `extensions.statusline`, and search settings under `extensions.web-search`. Pi picks up changes on `/reload`.

The [cody-core guide](packages/cody-core/README.md) covers the shared API for extensions that use Cody’s configuration and session data.
