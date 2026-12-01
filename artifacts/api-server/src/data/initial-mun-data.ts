import {
  committeeDelegationsTable,
  committeeSessionsTable,
  committeeTimersTable,
  committeesTable,
  db,
} from "@workspace/db";
import { initialCommittees, initialDelegations } from "./mun-rosters";

export async function seedInitialMUNData(): Promise<void> {
  await db
    .insert(committeesTable)
    .values([...initialCommittees])
    .onConflictDoNothing();
  await db
    .insert(committeeSessionsTable)
    .values(initialCommittees.map(({ id }) => ({ committeeId: id })))
    .onConflictDoNothing();
  await db
    .insert(committeeTimersTable)
    .values(initialCommittees.map(({ id }) => ({ committeeId: id })))
    .onConflictDoNothing();

  const rows = Object.entries(initialDelegations).flatMap(
    ([committeeId, countries]) =>
      (countries ?? []).map((country) => ({
        committeeId,
        country,
      })),
  );

  for (let offset = 0; offset < rows.length; offset += 100) {
    await db
      .insert(committeeDelegationsTable)
      .values(rows.slice(offset, offset + 100))
      .onConflictDoNothing();
  }
}
