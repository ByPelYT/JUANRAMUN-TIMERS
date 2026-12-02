import { createClient } from "@supabase/supabase-js";
import type { Database } from "./schema/types";

function requiredEnvironmentValue(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} must be set for the MUN API.`);
  }
  return value;
}

const supabaseUrl = requiredEnvironmentValue("SUPABASE_URL");
const anonKey = requiredEnvironmentValue("SUPABASE_ANON_KEY");
const serviceRoleKey = requiredEnvironmentValue("SUPABASE_SERVICE_ROLE_KEY");

const clientOptions = {
  auth: {
    autoRefreshToken: false,
    detectSessionInUrl: false,
    persistSession: false,
  },
};

export const supabase = createClient<Database>(
  supabaseUrl,
  serviceRoleKey,
  clientOptions,
);

export function createAnonymousSupabaseClient() {
  return createClient<Database>(supabaseUrl, anonKey, clientOptions);
}

export function throwOnSupabaseError(
  error: { message: string } | null,
  operation: string,
): void {
  if (error) {
    throw new Error(`${operation}: ${error.message}`);
  }
}

export * from "./schema/types";
