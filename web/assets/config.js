// Deployment config. Local dev: empty (the app talks to the same-origin HTTP
// API). The AWS deploy script overwrites the copy of this file in S3 with
// { wsUrl, mode } pointing at the API Gateway WebSocket endpoint.
window.SHIFTASSIST_CONFIG = {};
