using System.Net.Mail;
using FieldVisit.Api.Common;
using FieldVisit.Api.Data;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Npgsql;

namespace FieldVisit.Api.Access;

public sealed record ExecutiveView(
    Guid Id, string DisplayName, string Email, string Status, DateTime? InvitationExpiresAtUtc);

public sealed record Invitation(Guid Id, string ActivationUrl, DateTime InvitationExpiresAtUtc);

/// <summary>
/// Account access changes (Set 03 03_Access_Privacy_and_Audit.md). Every accepted change and its
/// audit event commit together. The target account row is locked first, so reissue, redemption and
/// deactivation of the same account are serialized.
/// </summary>
public sealed class AccountService(
    AppDbContext db,
    IPasswordHasher<Account> passwordHasher,
    ILookupNormalizer normalizer,
    TimeProvider clock,
    IOptions<AccessOptions> options,
    ILogger<AccountService> logger)
{
    private DateTime Now => clock.GetUtcNow().UtcDateTime;

    public async Task<List<ExecutiveView>> ListExecutivesAsync(Guid teamId, CancellationToken ct)
    {
        var now = Now;
        return await db.Users.AsNoTracking()
            .Where(a => a.TeamId == teamId && a.Role == Roles.Executive)
            .OrderBy(a => a.DisplayName).ThenBy(a => a.Id)
            .Select(a => new ExecutiveView(
                a.Id,
                a.DisplayName,
                a.Email!,
                a.Status,
                db.Activations
                    .Where(x => x.AccountId == a.Id && x.ConsumedAtUtc == null && x.InvalidatedAtUtc == null && x.ExpiresAtUtc > now)
                    .Max(x => (DateTime?)x.ExpiresAtUtc)))
            .ToListAsync(ct);
    }

    public async Task<IResult> ProvisionExecutiveAsync(CurrentAccount owner, string? displayName, string? email, string requestOrigin, CancellationToken ct)
    {
        var errors = new Dictionary<string, string[]>();
        var name = displayName?.Trim() ?? "";
        var mail = email?.Trim() ?? "";
        if (name.Length == 0 || name.Length > Limits.DisplayNameMax)
        {
            errors["displayName"] = [$"Enter a name of up to {Limits.DisplayNameMax} characters."];
        }

        if (!IsEmail(mail))
        {
            errors["email"] = ["Enter a valid work email address."];
        }

        if (errors.Count > 0)
        {
            return Problems.Validation(errors);
        }

        var normalized = normalizer.NormalizeEmail(mail);
        if (await db.Users.AnyAsync(a => a.NormalizedEmail == normalized, ct))
        {
            return DuplicateAccount();
        }

        var now = Now;
        var account = new Account
        {
            Id = Guid.CreateVersion7(),
            TeamId = owner.TeamId,
            UserName = mail,
            NormalizedUserName = normalizer.NormalizeName(mail),
            Email = mail,
            NormalizedEmail = normalized,
            EmailConfirmed = false,
            DisplayName = name,
            Role = Roles.Executive,
            Status = AccountStatuses.PendingActivation,
            LockoutEnabled = true,
            SecurityStamp = NewStamp(),
            ConcurrencyStamp = Guid.NewGuid().ToString(),
            CreatedAtUtc = now,
        };

        var (token, activation) = NewActivation(account, now);
        db.Users.Add(account);
        db.Activations.Add(activation);
        db.AccessAuditEvents.Add(Audit(owner.TeamId, owner.Id, account.Id, AccessActions.ExecutiveProvisioned, now));

        try
        {
            await db.SaveChangesAsync(ct); // one implicit transaction: account, invitation and audit
        }
        catch (DbUpdateException ex) when (ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
        {
            return DuplicateAccount();
        }

        logger.LogInformation("Executive {AccountId} provisioned in team {TeamId} by {ActorId}", account.Id, owner.TeamId, owner.Id);

        return Results.Json(new
        {
            id = account.Id,
            displayName = account.DisplayName,
            email = account.Email,
            status = account.Status,
            activationUrl = ActivationUrl(requestOrigin, token),
            invitationExpiresAtUtc = activation.ExpiresAtUtc,
        }, statusCode: StatusCodes.Status201Created);
    }

    public async Task<IResult> ReissueInvitationAsync(CurrentAccount owner, Guid executiveId, string requestOrigin, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var account = await LockAccountAsync(executiveId, ct);
        if (account is null || account.TeamId != owner.TeamId || account.Role != Roles.Executive)
        {
            return Problems.NotFound();
        }

        if (account.Status != AccountStatuses.PendingActivation)
        {
            return Problems.Conflict("activation_reissue_ineligible", "Only accounts waiting for activation can get a new link.");
        }

        var now = Now;
        await InvalidateOpenInvitationsAsync(account.Id, now, ct);
        var (token, activation) = NewActivation(account, now);
        db.Activations.Add(activation);
        db.AccessAuditEvents.Add(Audit(owner.TeamId, owner.Id, account.Id, AccessActions.InvitationReissued, now));
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);

        logger.LogInformation("Invitation reissued for {AccountId} in team {TeamId} by {ActorId}", account.Id, owner.TeamId, owner.Id);
        return Results.Ok(new Invitation(account.Id, ActivationUrl(requestOrigin, token), activation.ExpiresAtUtc));
    }

    public async Task<IResult> RedeemAsync(string? token, string? password, CancellationToken ct)
    {
        if (string.IsNullOrEmpty(token) || token.Length > ActivationTokens.MaxTokenLength)
        {
            return Problems.InvalidActivation();
        }

        // Check the password before touching the invitation, so a correctable mistake keeps the link usable.
        if (password is null || password.Length < Limits.PasswordMin || password.Length > Limits.PasswordMax)
        {
            return Problems.Validation("password", $"Use {Limits.PasswordMin} to {Limits.PasswordMax} characters.");
        }

        var digest = ActivationTokens.Digest(token);
        var accountId = await db.Activations.AsNoTracking()
            .Where(a => a.TokenDigest == digest)
            .Select(a => (Guid?)a.AccountId)
            .SingleOrDefaultAsync(ct);
        if (accountId is null)
        {
            return Problems.InvalidActivation();
        }

        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var account = await LockAccountAsync(accountId.Value, ct);
        var now = Now;

        // Conditional consume: only one request can move this invitation from open to consumed.
        var consumed = await db.Activations
            .Where(a => a.TokenDigest == digest && a.ConsumedAtUtc == null && a.InvalidatedAtUtc == null && a.ExpiresAtUtc > now)
            .ExecuteUpdateAsync(s => s.SetProperty(a => a.ConsumedAtUtc, (DateTime?)now), ct);

        if (consumed != 1 || account is null || account.Status != AccountStatuses.PendingActivation || account.Role != Roles.Executive)
        {
            await tx.RollbackAsync(ct);
            return Problems.InvalidActivation();
        }

        account.PasswordHash = passwordHasher.HashPassword(account, password);
        account.Status = AccountStatuses.Active;
        account.EmailConfirmed = true;
        account.ActivatedAtUtc = now;
        account.SecurityStamp = NewStamp();
        db.AccessAuditEvents.Add(Audit(account.TeamId, account.Id, account.Id, AccessActions.AccountActivated, now));
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);

        logger.LogInformation("Account {AccountId} activated in team {TeamId}", account.Id, account.TeamId);
        return Results.NoContent();
    }

    public async Task<IResult> DeactivateExecutiveAsync(CurrentAccount owner, Guid executiveId, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var account = await LockAccountAsync(executiveId, ct);
        if (account is null || account.TeamId != owner.TeamId || account.Role != Roles.Executive)
        {
            return Problems.NotFound();
        }

        if (account.Status == AccountStatuses.Inactive)
        {
            return Results.NoContent(); // repeated request: no change, no new audit event
        }

        var now = Now;
        account.Status = AccountStatuses.Inactive;
        account.DeactivatedAtUtc = now;
        account.SecurityStamp = NewStamp(); // existing sessions fail the per-request check
        await InvalidateOpenInvitationsAsync(account.Id, now, ct);
        db.AccessAuditEvents.Add(Audit(owner.TeamId, owner.Id, account.Id, AccessActions.ExecutiveDeactivated, now));
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);

        logger.LogInformation("Executive {AccountId} deactivated in team {TeamId} by {ActorId}", account.Id, owner.TeamId, owner.Id);
        return Results.NoContent();
    }

    /// <summary>Operator bootstrap of a team and its first owner (no public registration in the pilot).</summary>
    public async Task<Account> BootstrapOwnerAsync(string teamName, string timeZone, string displayName, string email, string password, CancellationToken ct)
    {
        var now = Now;
        var team = new Team { Id = Guid.CreateVersion7(), Name = teamName, TimeZone = timeZone, CreatedAtUtc = now };
        var owner = new Account
        {
            Id = Guid.CreateVersion7(),
            TeamId = team.Id,
            UserName = email,
            NormalizedUserName = normalizer.NormalizeName(email),
            Email = email,
            NormalizedEmail = normalizer.NormalizeEmail(email),
            EmailConfirmed = true,
            DisplayName = displayName,
            Role = Roles.Owner,
            Status = AccountStatuses.Active,
            LockoutEnabled = true,
            SecurityStamp = NewStamp(),
            ConcurrencyStamp = Guid.NewGuid().ToString(),
            CreatedAtUtc = now,
            ActivatedAtUtc = now,
        };
        owner.PasswordHash = passwordHasher.HashPassword(owner, password);

        db.Teams.Add(team);
        db.Users.Add(owner);
        db.AccessAuditEvents.Add(Audit(team.Id, owner.Id, owner.Id, AccessActions.OwnerProvisioned, now));
        await db.SaveChangesAsync(ct);
        return owner;
    }

    public static bool IsEmail(string value)
    {
        if (value.Length is 0 or > Limits.EmailMax || value.Any(char.IsWhiteSpace))
        {
            return false;
        }

        return MailAddress.TryCreate(value, out var parsed) && parsed.Address == value && value.Contains('@');
    }

    private static IResult DuplicateAccount() =>
        Problems.Conflict("duplicate_account", "An account with this email already exists.");

    private async Task<Account?> LockAccountAsync(Guid accountId, CancellationToken ct)
    {
        // Not composed further, so EF sends this SQL unchanged and the row lock is held until commit.
        var rows = await db.Users
            .FromSql($"SELECT * FROM accounts WHERE \"Id\" = {accountId} FOR UPDATE")
            .ToListAsync(ct);
        return rows.SingleOrDefault();
    }

    private Task<int> InvalidateOpenInvitationsAsync(Guid accountId, DateTime now, CancellationToken ct) =>
        db.Activations
            .Where(a => a.AccountId == accountId && a.ConsumedAtUtc == null && a.InvalidatedAtUtc == null)
            .ExecuteUpdateAsync(s => s.SetProperty(a => a.InvalidatedAtUtc, (DateTime?)now), ct);

    private (string Token, Activation Activation) NewActivation(Account account, DateTime now)
    {
        var token = ActivationTokens.NewToken();
        var activation = new Activation
        {
            Id = Guid.CreateVersion7(),
            TeamId = account.TeamId,
            AccountId = account.Id,
            TokenDigest = ActivationTokens.Digest(token),
            CreatedAtUtc = now,
            ExpiresAtUtc = now.AddHours(options.Value.InvitationLifetimeHours),
        };
        return (token, activation);
    }

    private string ActivationUrl(string requestOrigin, string token)
    {
        var origin = string.IsNullOrWhiteSpace(options.Value.PublicOrigin) ? requestOrigin : options.Value.PublicOrigin;
        return $"{origin.TrimEnd('/')}/activate#token={token}";
    }

    private static AccessAuditEvent Audit(Guid teamId, Guid actorId, Guid targetId, string action, DateTime now) => new()
    {
        Id = Guid.CreateVersion7(),
        TeamId = teamId,
        ActorAccountId = actorId,
        TargetAccountId = targetId,
        Action = action,
        OccurredAtUtc = now,
    };

    private static string NewStamp() => Guid.NewGuid().ToString("N");
}