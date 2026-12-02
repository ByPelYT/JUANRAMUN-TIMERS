export function normalizeSpeakingOrder(
  rosterIds: readonly number[],
  savedOrder: readonly number[],
): number[] {
  const validIds = new Set(rosterIds);
  const included = new Set<number>();
  const order: number[] = [];

  for (const id of savedOrder) {
    if (validIds.has(id) && !included.has(id)) {
      included.add(id);
      order.push(id);
    }
  }

  return order;
}

export function isValidSpeakingOrder(
  rosterIds: readonly number[],
  proposedOrder: readonly number[],
): boolean {
  const roster = new Set(rosterIds);
  return (
    roster.size === rosterIds.length &&
    new Set(proposedOrder).size === proposedOrder.length &&
    proposedOrder.every((id) => roster.has(id))
  );
}

export type CommitteeDelegationUpsertResult =
  | {
      status: "created" | "reactivated";
      delegation: { id: number; country: string; notes: string };
    }
  | { status: "duplicate" };

export function normalizeCommitteeCountryName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const country = value.trim();
  return country.length > 0 && country.length <= 100 ? country : null;
}

export function readCommitteeDelegationUpsertResult(
  value: unknown,
): CommitteeDelegationUpsertResult | null {
  if (!value || typeof value !== "object" || !("status" in value)) {
    return null;
  }
  if (value.status === "duplicate") return { status: "duplicate" };
  if (
    (value.status !== "created" && value.status !== "reactivated") ||
    !("delegation" in value) ||
    !value.delegation ||
    typeof value.delegation !== "object" ||
    !("id" in value.delegation) ||
    typeof value.delegation.id !== "number" ||
    !Number.isSafeInteger(value.delegation.id) ||
    value.delegation.id <= 0 ||
    !("country" in value.delegation) ||
    typeof value.delegation.country !== "string" ||
    !("notes" in value.delegation) ||
    typeof value.delegation.notes !== "string"
  ) {
    return null;
  }
  return {
    status: value.status,
    delegation: {
      id: value.delegation.id,
      country: value.delegation.country,
      notes: value.delegation.notes,
    },
  };
}

export async function addOrReactivateCommitteeDelegation(
  execute: (args: {
    p_committee_id: string;
    p_country: string;
  }) => Promise<{ data: unknown; error: { message: string } | null }>,
  committeeId: string,
  country: string,
): Promise<CommitteeDelegationUpsertResult> {
  const { data, error } = await execute({
    p_committee_id: committeeId,
    p_country: country,
  });
  if (error) {
    throw new Error(`Unable to add committee country: ${error.message}`);
  }
  const result = readCommitteeDelegationUpsertResult(data);
  if (!result) {
    throw new Error("The committee country operation returned invalid data.");
  }
  return result;
}

export async function archiveCommitteeDelegation(
  execute: (args: {
    p_committee_id: string;
    p_delegation_id: number;
  }) => Promise<{ data: boolean | null; error: { message: string } | null }>,
  committeeId: string,
  delegationId: number,
): Promise<boolean> {
  const { data, error } = await execute({
    p_committee_id: committeeId,
    p_delegation_id: delegationId,
  });
  if (error) {
    throw new Error(`Unable to archive committee delegation: ${error.message}`);
  }
  return data === true;
}

export function readAllianceMemberIds(value: unknown): number[] | null {
  if (
    !Array.isArray(value) ||
    value.some(
      (id) => typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0,
    ) ||
    new Set(value).size !== value.length
  ) {
    return null;
  }
  return value as number[];
}
