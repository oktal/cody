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
  extensions,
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
      additionalExtensionPaths: [codyPackageRoot, ...extensions],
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

/**
 * A Cody application instance: the working directory, agent settings location,
 * and optional session and extra extensions it starts with.
 */
export class Cody {
  /**
   * @param {object} [options]
   * @param {string} [options.cwd] Directory the session works in.
   * @param {string} [options.agentDir] Directory holding the agent's credentials and settings.
   * @param {string} [options.session] Saved session file to open instead of starting a new one.
   * @param {string[]} [options.extensions] Paths of extensions to load in addition to the bundled ones.
   *   Extensions are never discovered automatically; only these paths load.
   */
  constructor({
    cwd = process.cwd(),
    agentDir = getAgentDir(),
    session,
    extensions = [],
  } = {}) {
    this.cwd = cwd;
    this.agentDir = agentDir;
    this.session = session;
    this.extensions = extensions;
  }

  createRuntime() {
    const sessionManager = this.session
      ? SessionManager.open(realpathSync(this.session))
      : SessionManager.create(this.cwd);
    const { extensions } = this;
    return createAgentSessionRuntime(
      (options) => createSession({ ...options, extensions }),
      {
        cwd: sessionManager.getCwd(),
        agentDir: this.agentDir,
        sessionManager,
      },
    );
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
