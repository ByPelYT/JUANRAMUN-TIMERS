export type CommitteeRow = {
  id: string;
  abbreviation: string;
  name: string;
  created_at: string;
}

export type CommitteeDelegationRow = {
  id: number;
  committee_id: string;
  country: string;
  notes: string;
  is_active: boolean;
  archived_at: string | null;
  updated_at: string;
  created_at: string;
}

export type CommitteeCredentialRow = {
  committee_id: string;
  password_hash: string;
  password_ciphertext: string | null;
  password_fingerprint: string;
  auth_user_id: string | null;
  version: number;
  updated_at: string;
}

export type CommitteeSessionRow = {
  committee_id: string;
  session_id: string | null;
  started_at: string | null;
  last_seen_at: string | null;
}

export type InterventionRow = {
  id: number;
  committee_id: string;
  delegation_id: number;
  day_id: number | null;
  status: string;
  started_at: string;
  resumed_at: string | null;
  ended_at: string | null;
  duration_seconds: number;
}

export type CommitteeTimerRow = {
  committee_id: string;
  duration_seconds: number;
  remaining_seconds: number;
  status: string;
  deadline_at: string | null;
  current_intervention_id: number | null;
  updated_at: string;
}

export type ConferenceDayRow = {
  id: number;
  day_number: number;
  label: string;
  created_at: string;
}

export type DelegationAttendanceRow = {
  id: number;
  committee_id: string;
  delegation_id: number;
  day_id: number;
  status: "present" | "absent" | "late" | "excused";
  updated_at: string;
  created_at: string;
}

export type DayIssueRow = {
  id: number;
  day_id: number;
  committee_id: string | null;
  title: string;
  description: string;
  severity: "low" | "medium" | "high";
  resolved: boolean;
  created_at: string;
  updated_at: string;
}

export type CommitteeDelegationOrderRow = {
  committee_id: string;
  delegation_id: number;
  position: number;
  updated_at: string;
}

export type CommitteeAllianceRow = {
  id: number;
  committee_id: string;
  name: string;
  created_at: string;
  updated_at: string;
}

export type CommitteeAllianceMemberRow = {
  alliance_id: number;
  delegation_id: number;
  created_at: string;
}

type TableDefinition<Row, Insert, Update> = {
  Row: Row;
  Insert: Insert;
  Update: Update;
  Relationships: [];
};

type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export interface Database {
  public: {
    Tables: {
      committees: TableDefinition<
        CommitteeRow,
        Pick<CommitteeRow, "id" | "abbreviation" | "name"> &
          Partial<CommitteeRow>,
        Partial<CommitteeRow>
      >;
      committee_delegations: TableDefinition<
        CommitteeDelegationRow,
        Pick<CommitteeDelegationRow, "committee_id" | "country"> &
          Partial<CommitteeDelegationRow>,
        Partial<CommitteeDelegationRow>
      >;
      committee_credentials: TableDefinition<
        CommitteeCredentialRow,
        Pick<
          CommitteeCredentialRow,
          | "committee_id"
          | "password_hash"
          | "password_fingerprint"
        > &
          Partial<CommitteeCredentialRow>,
        Partial<CommitteeCredentialRow>
      >;
      committee_sessions: TableDefinition<
        CommitteeSessionRow,
        Pick<CommitteeSessionRow, "committee_id"> &
          Partial<CommitteeSessionRow>,
        Partial<CommitteeSessionRow>
      >;
      committee_interventions: TableDefinition<
        InterventionRow,
        Pick<
          InterventionRow,
          "committee_id" | "delegation_id" | "status"
        > &
          Partial<InterventionRow>,
        Partial<InterventionRow>
      >;
      committee_timers: TableDefinition<
        CommitteeTimerRow,
        Pick<CommitteeTimerRow, "committee_id"> & Partial<CommitteeTimerRow>,
        Partial<CommitteeTimerRow>
      >;
      conference_days: TableDefinition<
        ConferenceDayRow,
        Pick<ConferenceDayRow, "day_number" | "label"> & Partial<ConferenceDayRow>,
        Partial<ConferenceDayRow>
      >;
      delegation_attendance: TableDefinition<
        DelegationAttendanceRow,
        Pick<DelegationAttendanceRow, "committee_id" | "delegation_id" | "day_id" | "status"> &
          Partial<DelegationAttendanceRow>,
        Partial<DelegationAttendanceRow>
      >;
      day_issues: TableDefinition<
        DayIssueRow,
        Pick<DayIssueRow, "day_id" | "title" | "severity"> &
          Partial<DayIssueRow>,
        Partial<DayIssueRow>
      >;
      committee_delegation_order: TableDefinition<
        CommitteeDelegationOrderRow,
        Pick<CommitteeDelegationOrderRow, "committee_id" | "delegation_id" | "position"> &
          Partial<CommitteeDelegationOrderRow>,
        Partial<CommitteeDelegationOrderRow>
      >;
      committee_alliances: TableDefinition<
        CommitteeAllianceRow,
        Pick<CommitteeAllianceRow, "committee_id" | "name"> & Partial<CommitteeAllianceRow>,
        Partial<CommitteeAllianceRow>
      >;
      committee_alliance_members: TableDefinition<
        CommitteeAllianceMemberRow,
        Pick<CommitteeAllianceMemberRow, "alliance_id" | "delegation_id"> &
          Partial<CommitteeAllianceMemberRow>,
        Partial<CommitteeAllianceMemberRow>
      >;
    };
    Views: Record<string, never>;
    Functions: {
      mun_acquire_committee_session: {
        Args: {
          p_committee_id: string;
          p_credential_version: number;
          p_password_hash: string;
          p_session_id: string;
          p_now: string;
        };
        Returns: string;
      };
      mun_finalize_committee_timer: {
        Args: { p_committee_id: string };
        Returns: CommitteeTimerRow[];
      };
      mun_apply_committee_timer_action: {
        Args: {
          p_committee_id: string;
          p_action: string;
          p_delegation_id: number | null;
          p_duration_seconds: number | null;
        };
        Returns: Json;
      };
      mun_apply_committee_timer_action_for_day: {
        Args: {
          p_committee_id: string;
          p_action: string;
          p_delegation_id: number | null;
          p_duration_seconds: number | null;
          p_day_id: number | null;
        };
        Returns: Json;
      };
      mun_set_committee_password: {
        Args: {
          p_committee_id: string;
          p_password_hash: string;
          p_password_ciphertext: string;
          p_password_fingerprint: string;
          p_auth_user_id: string;
          p_now: string;
        };
        Returns: boolean;
      };
      mun_save_committee_alliance: {
        Args: {
          p_committee_id: string;
          p_alliance_id: number | null;
          p_name: string;
          p_delegation_ids: number[];
        };
        Returns: number;
      };
      mun_archive_committee_delegation: {
        Args: {
          p_committee_id: string;
          p_delegation_id: number;
        };
        Returns: boolean;
      };
      mun_add_or_reactivate_committee_delegation: {
        Args: {
          p_committee_id: string;
          p_country: string;
        };
        Returns: Json;
      };
      mun_save_committee_speaking_order: {
        Args: {
          p_committee_id: string;
          p_delegation_ids: number[];
        };
        Returns: number[];
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}
