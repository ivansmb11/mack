#!/bin/bash
# Starts the bots' VM. `colima start` switches the global docker context to the VM it starts,
# which would silently move Iván's own docker commands, so the previous context is put back.
set -euo pipefail
previous=$(docker context show 2>/dev/null || echo colima)
colima start mack-bots --cpu 2 --memory 4 --disk 60 --vm-type vz --mount "$HOME/.hermes/profiles:w"
docker context use "$previous" >/dev/null
