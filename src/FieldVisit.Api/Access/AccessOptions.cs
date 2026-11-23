namespace FieldVisit.Api.Access;

public sealed class AccessOptions
{
    public const string Section = "Access";

    /// <summary>
    /// App origin used in activation links, for example https://pilot.example.test.
    /// When empty, the origin of the owner's request is used (local development only).
    /// </summary>
    public string PublicOrigin { get; set; } = "";

    public int InvitationLifetimeHours { get; set; } = 24;

    /// <summary>Sign-in and activation attempts allowed per client IP address per minute.</summary>
    public int CredentialPermitsPerMinute { get; set; } = 20;

    public int SessionHours { get; set; } = 12;
}