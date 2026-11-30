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

    /// <summary>
    /// How many entries at the right end of X-Forwarded-For were appended by the trusted hosting proxy (Render).
    /// 0 (default, local runs) ignores the header. Only the rate limiter uses it; a caller-written entry is never selected
    /// unless this is set higher than the measured value. See ClientAddress.
    /// </summary>
    public int ForwardedTrustedEntries { get; set; }
}