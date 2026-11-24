# Cody threads

Start a separate Pi conversation with context from the current conversation, keeping the parent unchanged.

## Usage

```text
/thread
/thread Sidebar design
```

Choose a title and the context to carry into the new thread:

- **Full conversation** — keep the current conversation branch.
- **Summary** — start with a concise recap focused on the thread's title.

The new thread waits for your input. You can also ask the assistant to open a thread using the `threads` tool; it shows the same dialog.

## Features

- Editable thread titles.
- Independent parent and child conversations.
- Confirmation showing the new thread's identifier and where it opened.

## Backend support

Herdr is currently the only supported backend. It opens threads in tabs in the same local space and provides a sidebar for viewing thread status and switching between threads. It requires Pi's interactive interface running in a local Herdr terminal.
