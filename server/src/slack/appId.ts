/** Slack app ids; the public `/patch` route checks `api_app_id` against it before any lookup. */
export const SLACK_APP_ID_PATTERN = /^A[A-Z0-9]{6,32}$/;
