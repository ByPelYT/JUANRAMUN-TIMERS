import {
  createAnonymousSupabaseClient,
  supabase,
  throwOnSupabaseError,
} from "@workspace/db";
import type { CommitteeId } from "../data/mun-rosters";

type CommitteeAuthAccount = {
  userId: string;
  created: boolean;
};

function getCommitteeAuthEmail(committeeId: CommitteeId): string {
  const projectUrl = process.env.SUPABASE_URL;
  if (!projectUrl) {
    throw new Error("SUPABASE_URL must be set for committee authentication.");
  }
  const hostname = new URL(projectUrl).hostname;
  return `committee-${committeeId}@${hostname}`;
}

export async function upsertCommitteeAuthAccount(
  committeeId: CommitteeId,
  password: string,
  existingUserId: string | null,
): Promise<CommitteeAuthAccount> {
  const email = getCommitteeAuthEmail(committeeId);
  if (existingUserId) {
    const { data, error } = await supabase.auth.admin.updateUserById(
      existingUserId,
      {
        password,
        app_metadata: {
          mun_role: "committee",
          committee_id: committeeId,
        },
      },
    );
    throwOnSupabaseError(error, "Unable to update Supabase committee account");
    if (!data.user) {
      throw new Error("Supabase did not return the updated committee account.");
    }
    return { userId: data.user.id, created: false };
  }

  const pageSize = 1000;
  let existingUser:
    | {
        id: string;
        email?: string | null;
        app_metadata: Record<string, unknown>;
      }
    | undefined;
  for (let page = 1; !existingUser; page += 1) {
    const { data: usersData, error: usersError } =
      await supabase.auth.admin.listUsers({ page, perPage: pageSize });
    throwOnSupabaseError(
      usersError,
      "Unable to look up Supabase committee account",
    );
    const users: Array<{
      id: string;
      email?: string | null;
      app_metadata: Record<string, unknown>;
    }> = usersData.users;
    existingUser = users.find((user) => user.email === email);
    if (existingUser || users.length < pageSize) {
      break;
    }
  }
  if (existingUser) {
    if (
      existingUser.app_metadata["mun_role"] !== "committee" ||
      existingUser.app_metadata["committee_id"] !== committeeId
    ) {
      throw new Error(
        `Supabase Auth email ${email} is already assigned to another account.`,
      );
    }
    const { data, error } = await supabase.auth.admin.updateUserById(
      existingUser.id,
      {
        password,
        app_metadata: {
          mun_role: "committee",
          committee_id: committeeId,
        },
      },
    );
    throwOnSupabaseError(error, "Unable to update Supabase committee account");
    if (!data.user) {
      throw new Error("Supabase did not return the updated committee account.");
    }
    return { userId: data.user.id, created: false };
  }

  const { data, error } = await supabase.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    app_metadata: {
      mun_role: "committee",
      committee_id: committeeId,
    },
  });
  throwOnSupabaseError(error, "Unable to create Supabase committee account");
  if (!data.user) {
    throw new Error("Supabase did not return the created committee account.");
  }
  return { userId: data.user.id, created: true };
}

export async function rollbackCommitteeAuthAccount(
  userId: string,
  created: boolean,
  previousPassword: string | null,
): Promise<void> {
  if (created || previousPassword === null) {
    const { error } = await supabase.auth.admin.deleteUser(userId);
    throwOnSupabaseError(error, "Unable to roll back Supabase committee account");
    return;
  }

  const { error } = await supabase.auth.admin.updateUserById(userId, {
    password: previousPassword,
  });
  throwOnSupabaseError(error, "Unable to restore Supabase committee password");
}

export async function verifyCommitteeAuthAccount(
  committeeId: CommitteeId,
  password: string,
  expectedUserId: string | null,
): Promise<boolean> {
  if (!expectedUserId) {
    throw new Error(
      `Committee ${committeeId} has no linked Supabase Auth account; set its code in the admin panel.`,
    );
  }

  const authClient = createAnonymousSupabaseClient();
  const { data, error } = await authClient.auth.signInWithPassword({
    email: getCommitteeAuthEmail(committeeId),
    password,
  });
  if (error?.code === "invalid_credentials") {
    return false;
  }
  throwOnSupabaseError(error, "Supabase rejected committee authentication");

  const user = data.user;
  if (
    !user ||
    user.id !== expectedUserId ||
    user.app_metadata["mun_role"] !== "committee" ||
    user.app_metadata["committee_id"] !== committeeId
  ) {
    throw new Error("Supabase committee account metadata does not match.");
  }
  return true;
}
