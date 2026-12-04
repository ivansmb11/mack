#!/bin/bash
# Starts the bots' VM. `colima start` switches the global docker context to the VM it starts,
# which would silently move Iván's own docker commands, so the previous context is put back.
# 6 GB: each bot's open screen with Chromium costs ~1–1.5 GB on top of its container; the Mac has 16 GB and the
# default Colima VM takes 6, so this fits two or three live screens and screens stop when idle.
set -euo pipefail
previous=$(docker context show 2>/dev/null || echo colima)
colima start mack-bots --cpu 4 --memory 6 --disk 60 --vm-type vz --mount "$HOME/.hermes/profiles:w"
docker context use "$previous" >/dev/null

# gVisor gives every bot container its own kernel. Docker finds the shim by name (io.containerd.runsc.v1),
# so no daemon.json change or Docker restart is needed. https://gvisor.dev/docs/user_guide/install/
colima ssh -p mack-bots -- sudo sh -euc '
  command -v runsc >/dev/null && exit 0
  command -v zstd >/dev/null || { apt-get update -qq && apt-get install -y -qq zstd; }
  cd "$(mktemp -d)"
  url=https://storage.googleapis.com/gvisor/releases/release/latest/$(uname -m)
  curl -fsSLO "$url/gvisor.tar.zstd" && curl -fsSLO "$url/gvisor.tar.zstd.sha512"
  sha512sum -c gvisor.tar.zstd.sha512
  tar --zstd -xf gvisor.tar.zstd -C /usr/local/bin'
