import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerNodeAgent } from "#tools/complete-node";
import { createWorkflow } from "#tools/create-workflow";

export default async function flowExtension(pi: ExtensionAPI): Promise<void> {
  pi.registerTool(createWorkflow());
  await registerNodeAgent(pi);
}
