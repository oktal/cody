import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { WorkflowRepository } from "#runtime/repository";
import { registerNodeAgent } from "#tools/complete-node";
import { createWorkflowTools } from "#tools/create-workflow";

export default async function flowExtension(pi: ExtensionAPI): Promise<void> {
  for (const tool of createWorkflowTools()) pi.registerTool(tool);

  /**
   * @decision `/workflow` hands the user's text to the agent (2026-12-18)
   *
   * In the context of starting saved workflows whose inputs are untyped builder parameters,
   * facing loose user text like "on this repo, skip the review questions",
   * we decided for a command that checks the name, then sends the agent the workflow's path and the user's text verbatim
   * and against parsing arguments in the command and typed input forms,
   * to achieve natural input without a parameter schema,
   * accepting one model turn per run and inputs the user must check in the review.
   */
  pi.registerCommand("workflow", {
    description: "Review and run a saved workflow",
    async getArgumentCompletions(prefix) {
      // Re-read on every call so files added mid-session appear without /reload.
      const entries = await WorkflowRepository.forProject(process.cwd()).list();
      return entries
        .filter(({ name }) => name.startsWith(prefix))
        .map(({ name }) => ({ value: `${name} `, label: name }));
    },
    async handler(args, ctx) {
      const [name, ...words] = args.trim().split(" ");
      const request = words.join(" ");
      const entries = await WorkflowRepository.forProject(ctx.cwd).list();
      const entry = entries.find((entry) => entry.name === name);
      if (!entry) {
        const names = entries.map((entry) => entry.name).join(", ");
        ctx.ui.notify(
          `Usage: /workflow <name> [what you want the workflow to do]\nSaved workflows: ${names || "none"}`,
          "warning",
        );
        return;
      }
      pi.sendUserMessage(
        `Run the saved workflow "${entry.name}" (${entry.filename}). Read that file to learn its builder parameters, derive concrete inputs from my request, and call open_workflow with name "${entry.name}" and those inputs. If I ask for a change that no input covers, pass it as patches. If a required input isn't clear from my request, ask me instead of guessing.\n\nMy request:\n${request || "(none given)"}`,
        { deliverAs: "followUp" },
      );
    },
  });

  await registerNodeAgent(pi);
}
