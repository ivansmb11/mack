# The bots' computer: Hermes' desktop sandbox plus a notes app and a file manager, which Hermes' launcher
# pins to the dock when it finds them. Built into the bots' VM by scripts/bootstrap.sh; bump the tag in
# mack.config.yaml (guardrails.sandbox.image) and bootstrap.sh together, since Hermes only recreates a
# bot's container when the image name changes.
FROM nousresearch/hermes-sandbox:desktop
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends mousepad thunar \
 && rm -rf /var/lib/apt/lists/*
COPY chromium-guard.sh /usr/local/bin/chromium
RUN chmod 755 /usr/local/bin/chromium \
 && for alias in chromium-browser google-chrome google-chrome-stable; do ln -s chromium "/usr/local/bin/$alias"; done
