import { copyFile, mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { agent, exec, fn, workflow, type CommandResult } from "cody-flow";
import { Type } from "typebox";

const prepareRecording = fn("Prepare", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cody-demo-"));
  return join(directory, "demo.gif");
});

const recordDemo = exec("Record", (gif: string) => ({
  executable: "vhs",
  inheritEnv: true,
  args: ["demos/readme/demo.tape", "--output", gif],
  env: { PI_SKIP_VERSION_CHECK: "1" },
}));

const validateRecording = fn(
  "Validate",
  async (gif: string, _recording: CommandResult) => {
    if ((await stat(gif)).size === 0) {
      throw new Error(`VHS produced an empty recording: ${gif}`);
    }
    return gif;
  },
);

/** Presentation assessment of a candidate README demo recording. */
type ReviewResult = {
  status: "ready" | "needs-retake" | "could-not-inspect";
  summary: string;
};

const review = agent("Review", {
  systemPrompt: `Review a short README demo of Cody as a viewer, not as a source-code auditor.

Inspect frames across the GIF, including the conversation, graph preview, and Code tab. The demo should clearly show a question and answer, followed by two parallel workflow steps joining a final step, then a switch to code. Check that the main text, graph labels, and icons are readable and that pacing feels reasonable.

Judge the overall presentation. A brief code excerpt, clipped long code lines, normal scrolling, and the preview covering earlier conversation are acceptable. This demo stops before execution; it does not need to show a running workflow or its results. Local usernames and repository paths are approved for display. Credentials, access tokens, and private conversation content are not.

Return ready when the demo communicates this sequence without a distracting error, unreadable graph, or sensitive disclosure. Use needs-retake only for a material problem, and could-not-inspect if you cannot examine the recording. Include the GIF path and concise findings with timestamps. Describe only what you actually observe. Do not edit or publish any files.`,
  prompt: (gif: string) => `Inspect this candidate README demo: ${gif}`,
  returns: Type.Object({
    status: Type.Union([
      Type.Literal("ready"),
      Type.Literal("needs-retake"),
      Type.Literal("could-not-inspect"),
    ]),
    summary: Type.String(),
  }),
});

const finalize = fn("Publish", async (gif: string, result: ReviewResult) => {
  if (result.status !== "ready") {
    return { ...result, gif, published: false };
  }
  const destination = resolve("demos/readme/demo.gif");
  await copyFile(gif, destination);
  return { ...result, gif: destination, published: true };
});

export default workflow("Record Cody demo", () => {
  const candidate = prepareRecording();
  const recording = recordDemo(candidate);
  const gif = validateRecording(candidate, recording);
  return finalize(gif, review(gif));
});
