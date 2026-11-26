import { realpathSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname } from "node:path";
import {
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  getAgentDir,
  InteractiveMode,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";

const manifest = findPackageJSON(import.meta.url);
if (!manifest) throw new Error("Cannot locate Cody’s package.json");
const codyPackageRoot = dirname(manifest);

async function createSession({
  cwd,
  agentDir,
  sessionManager,
  sessionStartEvent,
}) {
  const settingsManager = SettingsManager.create(cwd, agentDir, {
    projectTrusted: false,
  });
  const services = await createAgentSessionServices({
    cwd,
    agentDir,
    settingsManager,
    resourceLoaderOptions: {
      noExtensions: true,
      additionalExtensionPaths: [codyPackageRoot],
    },
  });
  const diagnostics = [
    ...services.diagnostics,
    ...services.resourceLoader
      .getExtensions()
      .errors.map(({ path, error }) => ({
        type: "error",
        message: `Failed to load extension ${path}: ${error}`,
      })),
  ];
  return {
    ...(await createAgentSessionFromServices({
      services,
      sessionManager,
      sessionStartEvent,
    })),
    services,
    diagnostics,
  };
}

export class Cody {
  constructor({ cwd = process.cwd(), agentDir = getAgentDir(), session } = {}) {
    this.cwd = cwd;
    this.agentDir = agentDir;
    this.session = session;
  }

  createRuntime() {
    const sessionManager = this.session
      ? SessionManager.open(realpathSync(this.session))
      : SessionManager.create(this.cwd);
    return createAgentSessionRuntime(createSession, {
      cwd: sessionManager.getCwd(),
      agentDir: this.agentDir,
      sessionManager,
    });
  }

  async run() {
    const runtime = await this.createRuntime();
    try {
      await new InteractiveMode(runtime, {
        startupDiagnostics: [...runtime.diagnostics],
        modelFallbackMessage: runtime.modelFallbackMessage,
      }).run();
    } finally {
      await runtime.dispose();
    }
  }
}
