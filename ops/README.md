# Staged release controls (isolated rehearsal)

The Settings tab uses super_admin server actions. With KR_DEPLOY_AGENT and
KR_DEPLOY_TOKEN unset the tab remains informational. The operator runs a
single Node 22 agent outside the web container on a trusted private interface
(default loopback, port 9173). Keep its Docker access, Compose file and
release directory inaccessible to the web process. Use a private authenticated
transport and a random shared token of at least 32 bytes. Only the agent
needs KR_RELEASE_DIR (absolute path). Set KR_AGENT_BIND only on an isolated
network. Never expose the agent publicly.

The operator supplies compose.yml in that directory with services dashboard
and sync-worker, using KR_WEB_IMAGE and KR_WORKER_IMAGE for image references.
Use a dedicated Compose project and a single worker. Override both migration
entrypoints with node server.js and node dist/index.js. This flow supports
only pre-approved same-schema pairs. Validate schema compatibility and
preserve offline copies before staging. Schema is an operator attestation,
not a live migration check. Keep this agent disabled for production until
the production baseline and worker integration are rehearsed independently.

Stage local kr-dashboard:<sha> and kr-worker:<sha> images with OCI revision
labels and immutable image IDs. Only the trusted operator stages artifacts.
candidate.json contains a pair with revision (40 lowercase hex), schema
(compatibility identifier), dashboard and sync-worker (full sha256: IDs).
Initial state.json contains current (a pair), previous (null) and status
(idle). Replace candidate.json atomically. The CI fixture shows the format.
The agent never accepts a user-selected image, command or branch.

On interruption or failed recovery, reconcile both running IDs and their
health with the saved state before the operator resets blocked status.
During a dashboard restart reopen Settings if the browser disconnects.
Recovery covers images, not data written during a worker cycle.
