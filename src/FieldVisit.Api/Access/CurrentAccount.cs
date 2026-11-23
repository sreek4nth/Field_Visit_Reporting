using System.Security.Claims;
using FieldVisit.Api.Common;
using FieldVisit.Api.Data;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace FieldVisit.Api.Access;

/// <summary>The signed-in account as currently stored. Role and team always come from here, never from the client.</summary>
public sealed record CurrentAccount(Guid Id, Guid TeamId, string Role, string DisplayName, string TimeZone);

public static class CurrentAccountExtensions
{
    private static readonly object ItemKey = new();

    /// <summary>
    /// Requires an active account (and one of <paramref name="roles"/> when given) on every request.
    /// The account is reloaded from the database, so deactivation ends access for an existing session.
    /// </summary>
    public static TBuilder RequireAccount<TBuilder>(this TBuilder builder, params string[] roles)
        where TBuilder : IEndpointConventionBuilder =>
        builder.AddEndpointFilter(async (context, next) =>
        {
            var http = context.HttpContext;
            var account = await ResolveAsync(http);
            if (account is null)
            {
                return Problems.Unauthenticated(http.User.Identity?.IsAuthenticated == true ? "session_ended" : "not_signed_in");
            }

            if (roles.Length > 0 && !roles.Contains(account.Role))
            {
                return Problems.Forbidden();
            }

            http.Items[ItemKey] = account;
            return await next(context);
        });

    public static CurrentAccount Account(this HttpContext http) =>
        http.Items[ItemKey] as CurrentAccount
        ?? throw new InvalidOperationException("RequireAccount() is missing on this endpoint.");

    private static async Task<CurrentAccount?> ResolveAsync(HttpContext http)
    {
        if (http.User.Identity?.IsAuthenticated != true ||
            !Guid.TryParse(http.User.FindFirstValue(ClaimTypes.NameIdentifier), out var accountId))
        {
            return null;
        }

        var db = http.RequestServices.GetRequiredService<AppDbContext>();
        var row = await db.Users.AsNoTracking()
            .Where(a => a.Id == accountId)
            .Select(a => new { a.Id, a.TeamId, a.Role, a.Status, a.DisplayName, a.SecurityStamp, a.Team!.TimeZone })
            .SingleOrDefaultAsync(http.RequestAborted);

        var stampClaimType = http.RequestServices.GetRequiredService<IOptions<IdentityOptions>>()
            .Value.ClaimsIdentity.SecurityStampClaimType;

        if (row is null ||
            row.Status != AccountStatuses.Active ||
            row.SecurityStamp != http.User.FindFirstValue(stampClaimType))
        {
            // The account was deactivated or changed after this session started.
            await http.SignOutAsync(IdentityConstants.ApplicationScheme);
            return null;
        }

        return new CurrentAccount(row.Id, row.TeamId, row.Role, row.DisplayName, row.TimeZone);
    }
}