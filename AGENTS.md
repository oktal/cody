# Commenting style

- Keep comments short, concrete, and focused on purpose.
- Describe what a type represents, what a function does, or what a setting means.
- Document behavior, not instructions to the reader. Prefer “When unspecified, the backend chooses” over “Omit to use the backend default.”
- Keep summaries independent of field lists and literal defaults that can change.
- Put parameter-specific details on the relevant parameter or field, not in the enclosing type's summary.
- Use concrete names instead of jargon or vague references to other code.
- Explain non-obvious behavior where it applies; do not narrate implementation details or coding-session history.
- Update generated comments through their source schemas, not by editing generated files.

Example:

```ts
/** Parameters used to open a new thread. */
```
