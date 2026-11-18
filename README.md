# Cody

Cody is a set of extensions for the [Pi coding agent](https://pi.dev). It changes how a session looks in the terminal, not how Pi runs tools or manages conversations.

Cody groups consecutive tool calls to keep the conversation readable. Shell commands stay visible even when their output is collapsed. Expanding a call reveals its output, and edit previews show what changed.

The [status line](packages/cody-statusline/README.md) shows the current project, Git branch, model, context usage, and estimated cost.

## Try it

With Pi installed, these commands load Cody from the repository root for a single session:

```sh
npm ci
pi -e .
```

## Configuration

Cody works without a configuration file. Optional settings live in `~/.config/cody/config/config.json`, or `$XDG_CONFIG_HOME/cody/config/config.json` when `XDG_CONFIG_HOME` points to an absolute path.

Interface settings go under `extensions.ui` and footer settings under `extensions.statusline`. Pi picks up changes on `/reload`.

The [cody-core guide](packages/cody-core/README.md) covers the shared API for extensions that use Cody’s configuration and session data.
