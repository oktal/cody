{
  lib,
  buildNpmPackage,
  nodejs_24,
  writeText,
  activitymap,
  buildInfo ? { },
}:
let
  manifest = builtins.fromJSON (builtins.readFile ../package.json);
  info = {
    version = manifest.version;
    commitHash = null;
    dirty = null;
  }
  // buildInfo;
  buildInfoModule = writeText "build-info.mjs" ''
    export const version = ${builtins.toJSON info.version};
    export const commitHash = ${builtins.toJSON info.commitHash};
    export const dirty = ${builtins.toJSON info.dirty};
  '';
in
buildNpmPackage {
  pname = "cody";
  version = manifest.version;
  src = lib.cleanSourceWith {
    src = ../.;
    filter =
      path: type:
      !(builtins.elem (baseNameOf path) [
        ".git"
        ".direnv"
        ".envrc"
        ".worktrees"
        "dist"
        "node_modules"
        "result"
        "target"
      ]);
  };
  nodejs = nodejs_24;
  npmDepsHash = "sha256-xdETqR+3cCKCEMHua+fHu9ryJJL9Au2amkuqfM/4D1o=";
  npmFlags = [
    "--omit=dev"
    "--ignore-scripts"
  ];
  dontNpmBuild = true;

  installPhase = ''
    runHook preInstall
    mkdir -p "$out/libexec/cody"
    cp -R bin lib packages node_modules package.json package-lock.json "$out/"
    install -m444 ${buildInfoModule} "$out/lib/cody/build-info.mjs"
    ln -s ${activitymap}/bin/cody-activitymap "$out/libexec/cody/activitymap"
    patchShebangs "$out/bin/cody"
    runHook postInstall
  '';

  meta.mainProgram = "cody";
}
