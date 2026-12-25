/**
 * The public client key is safe for browser use; authorization is enforced by
 * Supabase Auth and row-level security. Keep sync disabled until Google OAuth
 * has been configured and the first-device backup gate is ready.
 */
export const STUDYFLOW_SYNC_CONFIG = Object.freeze({
  enabled: false,
  supabaseUrl: "https://soktzjmatwsuzdlbmlba.supabase.co",
  publishableKey: "sb_publishable_wQeULyzQpIkIrtfntcFeDw_bVcItbYI"
});

export function isStudyFlowSyncConfigured(config = STUDYFLOW_SYNC_CONFIG) {
  return config.enabled === true
    && typeof config.supabaseUrl === "string"
    && config.supabaseUrl.startsWith("https://")
    && typeof config.publishableKey === "string"
    && config.publishableKey.length > 20;
}
