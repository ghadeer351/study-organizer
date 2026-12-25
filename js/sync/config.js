/**
 * Sync stays disabled until the final Supabase activation stage.
 * The publishable key is intentionally not committed to the repository.
 */
export const STUDYFLOW_SYNC_CONFIG = Object.freeze({
  enabled: false,
  supabaseUrl: "https://soktzjmatwsuzdlbmlba.supabase.co",
  publishableKey: ""
});

export function isStudyFlowSyncConfigured(config = STUDYFLOW_SYNC_CONFIG) {
  return config.enabled === true
    && typeof config.supabaseUrl === "string"
    && config.supabaseUrl.startsWith("https://")
    && typeof config.publishableKey === "string"
    && config.publishableKey.length > 20;
}
