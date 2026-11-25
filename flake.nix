{
  description = "Cody development environment";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  inputs.flake-utils.url = "github:numtide/flake-utils";

  outputs = {
    nixpkgs,
    flake-utils,
    ...
  }:
    flake-utils.lib.eachDefaultSystem (
      system: let
        pkgs = nixpkgs.legacyPackages.${system};
        activitymap = pkgs.callPackage ./packages/cody-activitymap/package.nix {};
      in {
        packages.activitymap = activitymap;

        devShells.default = pkgs.mkShell {
          packages = [
            pkgs.nodejs_24
            pkgs.cargo
            pkgs.rustc
            pkgs.rustfmt
            pkgs.clippy
            pkgs.stdenv.cc
            pkgs.nixfmt
          ];
        };
      }
    );
}
