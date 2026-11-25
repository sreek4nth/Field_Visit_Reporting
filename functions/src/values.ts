// Serialized values and limits, unchanged from P03 (src/FieldVisit.Api/Common/Values.cs).

export const Roles = { Owner: 'owner', Executive: 'executive' } as const;
export type Role = (typeof Roles)[keyof typeof Roles];

export const AccountStatuses = {
  PendingActivation: 'pending_activation',
  Active: 'active',
  Inactive: 'inactive',
} as const;
export type AccountStatus = (typeof AccountStatuses)[keyof typeof AccountStatuses];

export const PlaceTypes = ['office', 'doctor_clinic', 'medical_store'] as const;
export type PlaceType = (typeof PlaceTypes)[number];

export const Outcomes = ['met', 'contact_unavailable', 'follow_up_needed'] as const;
export type Outcome = (typeof Outcomes)[number];

export const LocationStatuses = ['captured', 'unavailable'] as const;
export type LocationStatus = (typeof LocationStatuses)[number];

export const AccessActions = {
  OwnerProvisioned: 'owner_provisioned',
  ExecutiveProvisioned: 'executive_provisioned',
  InvitationReissued: 'invitation_reissued',
  AccountActivated: 'account_activated',
  ExecutiveDeactivated: 'executive_deactivated',
  /** P3.1: an imported active account set a Firebase credential through a new link. */
  AccountReactivated: 'account_reactivated',
} as const;

export const Limits = {
  PlaceNameMax: 120,
  DisplayNameMax: 100,
  EmailMax: 254,
  PasswordMin: 10,
  PasswordMax: 128,
  PlaceSearchMax: 100,
  NoteMax: 500,
  ActivationTokenMax: 128,
  /** Allowed device clock lead over the server when a visit is first received. */
  VisitClockSkewMs: 15 * 60_000,
  /** Oldest device visit time accepted, relative to server receipt. */
  VisitMaxAgeMs: 7 * 24 * 60 * 60_000,
  ReportDefaultPageSize: 50,
  ReportMaxPageSize: 100,
  ReportMaxRangeDays: 366,
} as const;

export const Collections = {
  Teams: 'teams',
  Accounts: 'accounts',
  AccountEmails: 'accountEmails',
  Activations: 'activations',
  AuditEvents: 'auditEvents',
  Places: 'places',
  Visits: 'visits',
  VisitSubmissions: 'visitSubmissions',
} as const;

export const placeTypeLabels: Record<PlaceType, string> = {
  office: 'Office',
  doctor_clinic: 'Doctor/Clinic',
  medical_store: 'Medical Store',
};

export const outcomeLabels: Record<Outcome, string> = {
  met: 'Met',
  contact_unavailable: 'Contact unavailable',
  follow_up_needed: 'Follow-up needed',
};

export const locationLabels: Record<LocationStatus, string> = {
  captured: 'Location captured',
  unavailable: 'Location unavailable',
};