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

public static class Limits
{
    public const int PlaceNameMax = 120;
    public const int DisplayNameMax = 100;
    public const int EmailMax = 254;
    public const int PasswordMin = 10;
    public const int PasswordMax = 128;
    public const int PlaceSearchMax = 100;
}