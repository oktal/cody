import {
  HerdrMux,
  type HerdrMuxOptions,
  type Mux,
  type SessionId,
} from "cody-core";

// @ts-expect-error Session IDs cannot be constructed from arbitrary strings.
const invalid: SessionId = "t1";
void invalid;

async function checkMux(options: HerdrMuxOptions): Promise<void> {
  const headless: Mux = new HerdrMux({ headless: true });
  const desktop: Mux = new HerdrMux({ headless: false });
  const dynamic: Mux = new HerdrMux(options);
  for (const mux of [headless, desktop, dynamic]) {
    const session: SessionId = await mux.start({
      executable: "node",
      args: ["--version"],
      cwd: "/tmp",
      env: { EXAMPLE: "value" },
    });
    // @ts-expect-error Presentation is optional regardless of construction mode.
    await mux.show(session);
    if (mux.show) {
      await mux.show(session, {
        group: { key: "run-1", title: "Build" },
      });
    }
    await mux.stop(session);
    // @ts-expect-error A Pi conversation ID is not a terminal session reference.
    await mux.stop("conversation-id");
  }
}
void checkMux;
