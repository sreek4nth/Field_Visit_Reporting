using Microsoft.AspNetCore.Identity;

namespace FieldVisit.Api.Data;

public sealed class Team
{
    public Guid Id { get; set; }
    public required string Name { get; set; }

    /// <summary>IANA time zone ID. Asia/Kolkata for the pilot.</summary>
    public required string TimeZone { get; set; }

    public DateTime CreatedAtUtc { get; set; }
}

/// <summary>
/// Product account. ASP.NET Core Identity manages the credential columns.
/// Role and access state are read from the database on every protected request.
/// </summary>
public sealed class Account : IdentityUser<Guid>
{
    public Guid TeamId { get; set; }
    public Team? Team { get; set; }
    public string DisplayName { get; set; } = "";
    public string Role { get; set; } = "";
    public string Status { get; set; } = "";
    public DateTime CreatedAtUtc { get; set; }
    public DateTime? ActivatedAtUtc { get; set; }
    public DateTime? DeactivatedAtUtc { get; set; }
}

/// <summary>One-time executive invitation. Only the SHA-256 digest of the token is stored.</summary>
public sealed class Activation
{
    public Guid Id { get; set; }
    public Guid TeamId { get; set; }
    public Guid AccountId { get; set; }
    public required string TokenDigest { get; set; }
    public DateTime CreatedAtUtc { get; set; }
    public DateTime ExpiresAtUtc { get; set; }
    public DateTime? ConsumedAtUtc { get; set; }
    public DateTime? InvalidatedAtUtc { get; set; }
}

/// <summary>Access audit event, written in the same transaction as the accepted state change.</summary>
public sealed class AccessAuditEvent
{
    public Guid Id { get; set; }
    public Guid TeamId { get; set; }
    public Guid ActorAccountId { get; set; }
    public Guid TargetAccountId { get; set; }
    public required string Action { get; set; }
    public DateTime OccurredAtUtc { get; set; }
}

public sealed class Place
{
    public Guid Id { get; set; }
    public Guid TeamId { get; set; }
    public required string Name { get; set; }
    public required string Type { get; set; }
    public bool IsActive { get; set; }
    public DateTime CreatedAtUtc { get; set; }
    public DateTime UpdatedAtUtc { get; set; }
}