{
  description = "Cody coding assistant";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  inputs.flake-utils.url = "github:numtide/flake-utils";

  outputs = {
    self,
    nixpkgs,
    flake-utils,
    ...
  }:
    flake-utils.lib.eachDefaultSystem (
      system: let
        pkgs = nixpkgs.legacyPackages.${system};
        activitymap = pkgs.callPackage ./packages/cody-activitymap/package.nix {};
        cody = pkgs.callPackage ./nix/cody.nix {
          inherit activitymap;
          buildInfo = {
            commitHash =
              self.rev or (
                if self ? dirtyRev
                then pkgs.lib.removeSuffix "-dirty" self.dirtyRev
                else null
              );
            dirty =
              if self ? rev
              then false
              else if self ? dirtyRev
              then true
              else null;
          };
        };
      in {
        packages = {
          inherit activitymap cody;
          default = cody;
        };
        apps.default = {
          type = "app";
          program = "${cody}/bin/cody";
        };
        apps.cody = {
          type = "app";
          program = "${cody}/bin/cody";
        };

        devShells.default = pkgs.mkShell {
          packages = [
            cody
            pkgs.nodejs_24
            pkgs.cargo
            pkgs.rustc
            pkgs.rustfmt
            pkgs.clippy
            pkgs.stdenv.cc
            pkgs.nixfmt
            pkgs.vhs
          ];
        };
      }
    );
}
