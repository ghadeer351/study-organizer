/**
 * Google OAuth wrapper for StudyFlow.
 *
 * The Supabase SDK is loaded only when the user explicitly starts the auth
 * flow. No SDK, network call, or session is created during app startup.
 */

import { STUDYFLOW_SYNC_CONFIG, isStudyFlowSyncConfigured } from "./config.js";

let clientPromise;

export async function getStudyFlowSupabaseClient(config = STUDYFLOW_SYNC_CONFIG) {
  if (!isStudyFlowSyncConfigured(config)) {
    throw new Error("StudyFlow cloud sync is not configured or is still disabled.");
  }
  if (!clientPromise) {
    clientPromise = import("https://esm.sh/@supabase/supabase-js@2")
      .then(({ createClient }) => createClient(config.supabaseUrl, config.publishableKey, {
        auth: {
          flowType: "pkce",
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true
        },
        global: {
          headers: { "X-Client-Info": "studyflow-web" }
        }
      }))
      .catch((error) => {
        clientPromise = null;
        throw error;
      });
  }
  return clientPromise;
}

export async function signInWithGoogle(client, redirectTo = globalThis.location?.href) {
  if (!client?.auth?.signInWithOAuth) throw new TypeError("A StudyFlow Supabase client is required.");
  const result = await client.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo,
      queryParams: { prompt: "select_account" }
    }
  });
  if (result.error) throw result.error;
  return result.data;
}

export async function getStudyFlowSession(client) {
  if (!client?.auth?.getSession) throw new TypeError("A StudyFlow Supabase client is required.");
  const result = await client.auth.getSession();
  if (result.error) throw result.error;
  return result.data.session || null;
}

export async function signOutStudyFlow(client) {
  if (!client?.auth?.signOut) throw new TypeError("A StudyFlow Supabase client is required.");
  const result = await client.auth.signOut({ scope: "local" });
  if (result.error) throw result.error;
  return true;
}

export function onStudyFlowAuthStateChange(client, callback) {
  if (!client?.auth?.onAuthStateChange || typeof callback !== "function") {
    throw new TypeError("A Supabase client and auth callback are required.");
  }
  const { data, error } = client.auth.onAuthStateChange((event, session) => callback(event, session));
  if (error) throw error;
  return () => data.subscription.unsubscribe();
}
