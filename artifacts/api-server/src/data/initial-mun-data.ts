import { supabase, throwOnSupabaseError } from "@workspace/db";
import { initialCommittees, initialDelegations } from "./mun-rosters";

export async function seedInitialMUNData(): Promise<void> {
  const committeesResult = await supabase
    .from("committees")
    .upsert(
      initialCommittees.map(({ id, abbreviation, name }) => ({
        id,
        abbreviation,
        name,
      })),
      { onConflict: "id", ignoreDuplicates: true },
    );
  throwOnSupabaseError(committeesResult.error, "Unable to seed committees");

  const sessionsResult = await supabase.from("committee_sessions").upsert(
    initialCommittees.map(({ id }) => ({ committee_id: id })),
    { onConflict: "committee_id", ignoreDuplicates: true },
  );
  throwOnSupabaseError(sessionsResult.error, "Unable to seed committee sessions");

  const daysResult = await supabase.from("conference_days").upsert(
    [1, 2, 3].map((dayNumber) => ({
      day_number: dayNumber,
      label: `Día ${dayNumber}`,
    })),
    { onConflict: "day_number", ignoreDuplicates: true },
  );
  throwOnSupabaseError(daysResult.error, "Unable to seed conference days");

  const timersResult = await supabase.from("committee_timers").upsert(
    initialCommittees.map(({ id }) => ({ committee_id: id })),
    { onConflict: "committee_id", ignoreDuplicates: true },
  );
  throwOnSupabaseError(timersResult.error, "Unable to seed committee timers");

  const rows = Object.entries(initialDelegations).flatMap(
    ([committeeId, countries]) =>
      (countries ?? []).map((country) => ({
        committee_id: committeeId,
        country,
      })),
  );

  for (let offset = 0; offset < rows.length; offset += 100) {
    const delegationsResult = await supabase
      .from("committee_delegations")
      .upsert(rows.slice(offset, offset + 100), {
        onConflict: "committee_id,country",
        ignoreDuplicates: true,
      });
    throwOnSupabaseError(
      delegationsResult.error,
      "Unable to seed committee delegations",
    );
  }
}
