using FieldVisit.Api.Access;
using FieldVisit.Api.Common;
using FieldVisit.Api.Data;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace FieldVisit.Api.Endpoints;

public sealed record SignInRequest(string? Email, string? Password);
public sealed record RedeemRequest(string? Token, string? Password);

public static class SessionEndpoints
{
    public const string CredentialsRateLimit = "credentials";

    public static void MapSessionEndpoints(this RouteGroupBuilder api)
    {
        api.MapGet("/session/csrf", (HttpContext http, IAntiforgery antiforgery) =>
        {
            var tokens = antiforgery.GetAndStoreTokens(http);
            return Results.Ok(new { requestToken = tokens.RequestToken });
        });

        api.MapPost("/session", SignInAsync).RequireRateLimiting(CredentialsRateLimit);

        api.MapGet("/session", (HttpContext http) => Results.Ok(ToContext(http.Account()))).RequireAccount();

        api.MapDelete("/session", async (HttpContext http) =>
        {
            await http.SignOutAsync(IdentityConstants.ApplicationScheme);
            return Results.NoContent();
        });

        api.MapPost("/activations/redeem", (RedeemRequest body, AccountService accounts, CancellationToken ct) =>
                accounts.RedeemAsync(body.Token, body.Password, ct))
            .RequireRateLimiting(CredentialsRateLimit);
    }

    private static async Task<IResult> SignInAsync(
        SignInRequest body,
        HttpContext http,
        AppDbContext db,
        UserManager<Account> users,
        SignInManager<Account> signIn,
        IPasswordHasher<Account> hasher,
        CancellationToken ct)
    {
        var email = body.Email?.Trim() ?? "";
        var password = body.Password ?? "";
        if (email.Length == 0 || password.Length == 0 || email.Length > Limits.EmailMax || password.Length > Limits.PasswordMax)
        {
            return Problems.InvalidCredentials();
        }

        var account = await users.FindByEmailAsync(email);
        if (account is null || account.Status != AccountStatuses.Active || account.PasswordHash is null)
        {
            // Spend similar time to a real check and return the same error as a wrong password.
            hasher.VerifyHashedPassword(new Account(), DummyHash.Value, password);
            return Problems.InvalidCredentials();
        }

        var result = await signIn.CheckPasswordSignInAsync(account, password, lockoutOnFailure: true);
        if (!result.Succeeded)
        {
            return Problems.InvalidCredentials();
        }

        await http.SignOutAsync(IdentityConstants.ApplicationScheme); // replace any earlier identity
        await signIn.SignInAsync(account, isPersistent: true);

        var timeZone = await db.Teams.Where(t => t.Id == account.TeamId).Select(t => t.TimeZone).SingleAsync(ct);
        return Results.Ok(ToContext(new CurrentAccount(account.Id, account.TeamId, account.Role, account.DisplayName, timeZone)));
    }

    private static object ToContext(CurrentAccount account) => new
    {
        accountId = account.Id,
        displayName = account.DisplayName,
        role = account.Role,
        teamId = account.TeamId,
        timeZone = account.TimeZone,
    };

    private static readonly Lazy<string> DummyHash =
        new(() => new PasswordHasher<Account>().HashPassword(new Account(), Guid.NewGuid().ToString()));
}