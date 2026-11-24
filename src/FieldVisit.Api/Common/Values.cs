namespace FieldVisit.Api.Common;

/// <summary>Serialized enumeration values from Set 02 04_HTTP_Contract.md. Stored as text with check constraints.</summary>
public static class Roles
{
    public const string Owner = "owner";
    public const string Executive = "executive";
    public static readonly string[] All = [Owner, Executive];
}

public static class AccountStatuses
{
    public const string PendingActivation = "pending_activation";
    public const string Active = "active";
    public const string Inactive = "inactive";
    public static readonly string[] All = [PendingActivation, Active, Inactive];
}

public static class PlaceTypes
{
    public const string Office = "office";
    public const string DoctorClinic = "doctor_clinic";
    public const string MedicalStore = "medical_store";
    public static readonly string[] All = [Office, DoctorClinic, MedicalStore];
}

public static class AccessActions
{
    public const string OwnerProvisioned = "owner_provisioned";
    public const string ExecutiveProvisioned = "executive_provisioned";
    public const string InvitationReissued = "invitation_reissued";
    public const string AccountActivated = "account_activated";
    public const string ExecutiveDeactivated = "executive_deactivated";
    public static readonly string[] All =
        [OwnerProvisioned, ExecutiveProvisioned, InvitationReissued, AccountActivated, ExecutiveDeactivated];
}
public static class Outcomes
{
    public const string Met = "met";
    public const string ContactUnavailable = "contact_unavailable";
    public const string FollowUpNeeded = "follow_up_needed";
    public static readonly string[] All = [Met, ContactUnavailable, FollowUpNeeded];
}

public static class LocationStatuses
{
    public const string Captured = "captured";
    public const string Unavailable = "unavailable";
    public static readonly string[] All = [Captured, Unavailable];
}

public static class Limits
{
    public const int PlaceNameMax = 120;
    public const int DisplayNameMax = 100;
    public const int EmailMax = 254;
    public const int PasswordMin = 10;
    public const int PasswordMax = 128;
    public const int PlaceSearchMax = 100;
        public const int NoteMax = 500;

    /// <summary>Allowed device clock lead over the server when a visit is first received.</summary>
    public static readonly TimeSpan VisitClockSkew = TimeSpan.FromMinutes(15);

    /// <summary>Oldest device visit time accepted, relative to server receipt.</summary>
    public static readonly TimeSpan VisitMaxAge = TimeSpan.FromDays(7);
}