# The bots' computer: Hermes' desktop sandbox plus a notes app and a file manager, which Hermes' launcher
# pins to the dock when it finds them. Built into the bots' VM by scripts/bootstrap.sh.
FROM nousresearch/hermes-sandbox:desktop
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends mousepad thunar \
 && rm -rf /var/lib/apt/lists/*
