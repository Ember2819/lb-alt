#!/usr/bin/env bash
set -Eeuo pipefail

if [[ ${1:-} == --help ]]; then
  echo "Usage: sudo ./install.sh [--config /path/to/host.json | --restore /path/to/backup.tar.gz] [--skip-email-check]"
  echo "Installs Docker Engine and Compose on a fresh Debian or Ubuntu host when needed."
  exit
fi
if [[ $(id -u) != 0 ]]; then
  exec sudo -- "$0" "$@"
fi
if ! command -v docker >/dev/null; then
  # shellcheck source=/dev/null
  . /etc/os-release
  case "$ID" in
    debian|ubuntu) ;;
    *) echo "Install Docker Engine with Docker Compose on this OS first." >&2; exit 1 ;;
  esac
  echo "Installing Docker Engine and the Compose plugin from Docker's signed apt repository."
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y --no-install-recommends ca-certificates curl
  install -d -m 0755 /etc/apt/keyrings
  key=$(mktemp)
  trap 'rm -f "$key"' EXIT
  repo="https://download.docker.com/linux/$ID"
  curl -fsSL --retry 3 "$repo/gpg" -o "$key"
  echo "1500c1f56fa9e26b9b8f42452a553675796ade0807cdce11975eb98170b3a570  $key" | sha256sum --check
  install -m 0644 "$key" /etc/apt/keyrings/pierkit-docker.asc
  cat > /etc/apt/sources.list.d/pierkit-docker.sources <<APT
Types: deb
URIs: $repo
Suites: ${UBUNTU_CODENAME:-$VERSION_CODENAME}
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/pierkit-docker.asc
APT
  apt-get update
  apt-get install -y --no-install-recommends docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  systemctl enable --now docker
  rm -f "$key"
  trap - EXIT
fi
docker info >/dev/null || { echo "Start Docker Engine and rerun ./install.sh." >&2; exit 1; }
docker compose version || { echo "Install Docker Compose v2.20.2 or newer first." >&2; exit 1; }
exec "$(dirname "$(realpath "$0")")/pierkit" install "$@"
