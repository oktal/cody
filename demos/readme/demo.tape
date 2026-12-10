Require cody
Output demo.gif
Set Shell "bash"
Set Width 1100
Set Height 850
Set FontSize 18
Set FontFamily "JetBrainsMono Nerd Font Mono"
Set TypingSpeed 50ms

Hide
Type "cody"
Enter
Sleep 5s
Show

Type "Read README.md and explain Cody in one short sentence starting with 'Cody is'."
Enter
Wait+Screen@1m /Cody is /
Sleep 2s

Type "Create a workflow that reads README.md to summarize Cody's purpose and key concepts, and independently reads package.json to identify the development, test, and build commands. Run these analyses in parallel, then use both results to write a concise getting-started guide for a new contributor, distinguishing verified facts from assumptions. Keep workflow and task titles short and concise (2-3 words each)."
Enter
Sleep 1s
Hide
Wait+Screen@2m /Trust generated workflow code for this session/
Show
Sleep 500ms
Enter
Wait+Screen@30s /\[ Graph \]/
Sleep 5s
Tab
Wait+Screen@5s /\[ Code \]/
Sleep 5s
