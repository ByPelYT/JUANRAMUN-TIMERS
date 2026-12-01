import { createInsertSchema } from "drizzle-zod";
import {
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const committeesTable = pgTable("committees", {
  id: text("id").primaryKey(),
  abbreviation: text("abbreviation").notNull(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const committeeDelegationsTable = pgTable(
  "committee_delegations",
  {
    id: serial("id").primaryKey(),
    committeeId: text("committee_id")
      .notNull()
      .references(() => committeesTable.id, { onDelete: "cascade" }),
    country: text("country").notNull(),
    notes: text("notes").notNull().default(""),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("committee_delegations_committee_country_unique").on(
      table.committeeId,
      table.country,
    ),
    index("committee_delegations_committee_id_idx").on(table.committeeId),
  ],
);

export const committeeCredentialsTable = pgTable("committee_credentials", {
  committeeId: text("committee_id")
    .primaryKey()
    .references(() => committeesTable.id, { onDelete: "cascade" }),
  passwordHash: text("password_hash").notNull(),
  passwordCiphertext: text("password_ciphertext"),
  version: integer("version").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const committeeSessionsTable = pgTable(
  "committee_sessions",
  {
    committeeId: text("committee_id")
      .primaryKey()
      .references(() => committeesTable.id, { onDelete: "cascade" }),
    sessionId: text("session_id").unique(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  },
  (table) => [
    index("committee_sessions_session_id_idx").on(table.sessionId),
  ],
);

export const interventionsTable = pgTable(
  "committee_interventions",
  {
    id: serial("id").primaryKey(),
    committeeId: text("committee_id")
      .notNull()
      .references(() => committeesTable.id, { onDelete: "cascade" }),
    delegationId: integer("delegation_id")
      .notNull()
      .references(() => committeeDelegationsTable.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    resumedAt: timestamp("resumed_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    durationSeconds: integer("duration_seconds").notNull().default(0),
  },
  (table) => [
    index("committee_interventions_committee_started_idx").on(
      table.committeeId,
      table.startedAt,
    ),
  ],
);

export const committeeTimersTable = pgTable("committee_timers", {
  committeeId: text("committee_id")
    .primaryKey()
    .references(() => committeesTable.id, { onDelete: "cascade" }),
  durationSeconds: integer("duration_seconds").notNull().default(300),
  remainingSeconds: integer("remaining_seconds").notNull().default(300),
  status: text("status").notNull().default("idle"),
  deadlineAt: timestamp("deadline_at", { withTimezone: true }),
  currentInterventionId: integer("current_intervention_id").references(
    () => interventionsTable.id,
    { onDelete: "set null" },
  ),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const insertCommitteeSchema = createInsertSchema(committeesTable).omit({
  createdAt: true,
});
export const insertCommitteeDelegationSchema = createInsertSchema(
  committeeDelegationsTable,
).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export const insertCommitteeCredentialSchema = createInsertSchema(
  committeeCredentialsTable,
).omit({
  updatedAt: true,
});
export const insertCommitteeSessionSchema = createInsertSchema(
  committeeSessionsTable,
);
export const insertInterventionSchema = createInsertSchema(
  interventionsTable,
).omit({
  id: true,
  startedAt: true,
});
export const insertCommitteeTimerSchema = createInsertSchema(
  committeeTimersTable,
).omit({
  updatedAt: true,
});

export type Committee = typeof committeesTable.$inferSelect;
export type CommitteeDelegation = typeof committeeDelegationsTable.$inferSelect;
export type CommitteeCredential = typeof committeeCredentialsTable.$inferSelect;
export type CommitteeSession = typeof committeeSessionsTable.$inferSelect;
export type Intervention = typeof interventionsTable.$inferSelect;
export type CommitteeTimer = typeof committeeTimersTable.$inferSelect;
