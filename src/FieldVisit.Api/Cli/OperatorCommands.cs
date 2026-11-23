using FieldVisit.Api.Access;
using FieldVisit.Api.Common;
using FieldVisit.Api.Data;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace FieldVisit.Api.Cli;

/// <summary>
/// Operator-only commands run from the published app folder:
///   dotnet FieldVisit.Api.dll migrate
///   dotnet FieldVisit.Api.dll bootstrap-owner --team-name "..." --time-zone Asia/Kolkata --display-name "..." --email ...
/// The owner password is read from the FIELDVISIT_BOOTSTRAP_PASSWORD environment variable, never from arguments.
/// </summary>
public static class OperatorCommands
{
    public static readonly string[] Names = ["migrate", "bootstrap-owner"];

    public static async Task<int> RunAsync(WebApplication app, string command, string[] args)
    {
        using var scope = app.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();

        if (command == "migrate")
        {
            var pending = (await db.Database.GetPendingMigrationsAsync()).ToList();
            Console.WriteLine(pending.Count == 0
                ? "Database is up to date. No migrations to apply."
                : $"Applying {pending.Count} migration(s): {string.Join(", ", pending)}");
            await db.Database.MigrateAsync();
            var applied = (await db.Database.GetAppliedMigrationsAsync()).ToList();
            Console.WriteLine($"Migration head: {applied.LastOrDefault() ?? "(none)"}");
            return 0;
        }

        var options = ParseOptions(args);
        var teamName = options.GetValueOrDefault("team-name")?.Trim() ?? "";
        var timeZone = options.GetValueOrDefault("time-zone")?.Trim() ?? "Asia/Kolkata";
        var displayName = options.GetValueOrDefault("display-name")?.Trim() ?? "";
        var email = options.GetValueOrDefault("email")?.Trim() ?? "";
        var password = Environment.GetEnvironmentVariable("FIELDVISIT_BOOTSTRAP_PASSWORD") ?? "";

        var problems = new List<string>();
        if (teamName.Length is 0 or > 120) problems.Add("--team-name is required (up to 120 characters).");
        if (!TimeZoneInfo.TryFindSystemTimeZoneById(timeZone, out _)) problems.Add($"--time-zone '{timeZone}' is not a known IANA time zone.");
        if (displayName.Length is 0 or > Limits.DisplayNameMax) problems.Add("--display-name is required.");
        if (!AccountService.IsEmail(email)) problems.Add("--email must be a valid email address.");
        if (password.Length < Limits.PasswordMin || password.Length > Limits.PasswordMax)
            problems.Add($"Set FIELDVISIT_BOOTSTRAP_PASSWORD to a password of {Limits.PasswordMin}-{Limits.PasswordMax} characters.");

        if ((await db.Database.GetPendingMigrationsAsync()).Any())
            problems.Add("The database has pending migrations. Run the migrate command first.");

        var normalized = scope.ServiceProvider.GetRequiredService<ILookupNormalizer>().NormalizeEmail(email);
        if (problems.Count == 0 && await db.Users.AnyAsync(a => a.NormalizedEmail == normalized))
            problems.Add("An account with this email already exists.");

        if (problems.Count > 0)
        {
            foreach (var problem in problems) Console.Error.WriteLine($"error: {problem}");
            return 2;
        }

        var accounts = scope.ServiceProvider.GetRequiredService<AccountService>();
        var owner = await accounts.BootstrapOwnerAsync(teamName, timeZone, displayName, email, password, CancellationToken.None);
        Console.WriteLine($"Created team '{teamName}' ({owner.TeamId}, {timeZone}) with owner {email} ({owner.Id}).");
        return 0;
    }

    private static Dictionary<string, string> ParseOptions(string[] args)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        for (var i = 0; i < args.Length - 1; i++)
        {
            if (args[i].StartsWith("--", StringComparison.Ordinal))
            {
                result[args[i][2..]] = args[i + 1];
                i++;
            }
        }

        return result;
    }
}