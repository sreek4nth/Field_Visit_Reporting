using FieldVisit.Api.Access;
using FieldVisit.Api.Common;
using FieldVisit.Api.Data;
using Microsoft.EntityFrameworkCore;

namespace FieldVisit.Api.Endpoints;

public sealed record NewExecutiveRequest(string? DisplayName, string? Email);
public sealed record PlaceRequest(string? Name, string? Type);

public static class AdminEndpoints
{
    public static void MapSetupEndpoints(this RouteGroupBuilder api)
    {
        // Both roles: active places of the caller's own team.
        api.MapGet("/places", async (string? q, HttpContext http, AppDbContext db, CancellationToken ct) =>
        {
            var me = http.Account();
            var query = db.Places.AsNoTracking().Where(p => p.TeamId == me.TeamId && p.IsActive);
            var text = q?.Trim() ?? "";
            if (text.Length > 0)
            {
                var pattern = "%" + EscapeLike(text) + "%";
                query = query.Where(p => EF.Functions.ILike(p.Name, pattern, "\\"));
            }

            var places = await query
                .OrderBy(p => p.Name).ThenBy(p => p.Id)
                .Take(Limits.PlaceSearchMax)
                .Select(p => new { id = p.Id, name = p.Name, type = p.Type })
                .ToListAsync(ct);
            return Results.Ok(places);
        }).RequireAccount(Roles.Owner, Roles.Executive);

        var admin = api.MapGroup("/admin").RequireAccount(Roles.Owner);

        admin.MapGet("/executives", async (HttpContext http, AccountService accounts, CancellationToken ct) =>
            Results.Ok(await accounts.ListExecutivesAsync(http.Account().TeamId, ct)));

        admin.MapPost("/executives", (NewExecutiveRequest body, HttpContext http, AccountService accounts, CancellationToken ct) =>
            accounts.ProvisionExecutiveAsync(http.Account(), body.DisplayName, body.Email, Origin(http), ct));

        admin.MapPost("/executives/{id:guid}/activation", (Guid id, HttpContext http, AccountService accounts, CancellationToken ct) =>
            accounts.ReissueInvitationAsync(http.Account(), id, Origin(http), ct));

        admin.MapPost("/executives/{id:guid}/deactivate", (Guid id, HttpContext http, AccountService accounts, CancellationToken ct) =>
            accounts.DeactivateExecutiveAsync(http.Account(), id, ct));

        admin.MapGet("/places", async (HttpContext http, AppDbContext db, CancellationToken ct) =>
        {
            var teamId = http.Account().TeamId;
            var places = await db.Places.AsNoTracking()
                .Where(p => p.TeamId == teamId)
                .OrderBy(p => p.Name).ThenBy(p => p.Id)
                .Select(p => new { id = p.Id, name = p.Name, type = p.Type, isActive = p.IsActive })
                .ToListAsync(ct);
            return Results.Ok(places);
        });

        admin.MapPost("/places", async (PlaceRequest body, HttpContext http, AppDbContext db, TimeProvider clock, CancellationToken ct) =>
        {
            if (ValidatePlace(body, out var name, out var type) is { } invalid)
            {
                return invalid;
            }

            var now = clock.GetUtcNow().UtcDateTime;
            var place = new Place
            {
                Id = Guid.CreateVersion7(),
                TeamId = http.Account().TeamId,
                Name = name,
                Type = type,
                IsActive = true,
                CreatedAtUtc = now,
                UpdatedAtUtc = now,
            };
            db.Places.Add(place);
            await db.SaveChangesAsync(ct);
            return Results.Json(ToView(place), statusCode: StatusCodes.Status201Created);
        });

        admin.MapPut("/places/{id:guid}", async (Guid id, PlaceRequest body, HttpContext http, AppDbContext db, TimeProvider clock, CancellationToken ct) =>
        {
            var teamId = http.Account().TeamId;
            var place = await db.Places.SingleOrDefaultAsync(p => p.Id == id && p.TeamId == teamId, ct);
            if (place is null)
            {
                return Problems.NotFound();
            }

            if (ValidatePlace(body, out var name, out var type) is { } invalid)
            {
                return invalid;
            }

            place.Name = name;
            place.Type = type;
            place.UpdatedAtUtc = clock.GetUtcNow().UtcDateTime;
            await db.SaveChangesAsync(ct);
            return Results.Ok(ToView(place));
        });

        admin.MapPost("/places/{id:guid}/deactivate", async (Guid id, HttpContext http, AppDbContext db, TimeProvider clock, CancellationToken ct) =>
        {
            var teamId = http.Account().TeamId;
            var place = await db.Places.SingleOrDefaultAsync(p => p.Id == id && p.TeamId == teamId, ct);
            if (place is null)
            {
                return Problems.NotFound();
            }

            if (place.IsActive)
            {
                place.IsActive = false;
                place.UpdatedAtUtc = clock.GetUtcNow().UtcDateTime;
                await db.SaveChangesAsync(ct);
            }

            return Results.NoContent();
        });
    }

    private static IResult? ValidatePlace(PlaceRequest body, out string name, out string type)
    {
        name = body.Name?.Trim() ?? "";
        type = body.Type?.Trim() ?? "";
        var errors = new Dictionary<string, string[]>();
        if (name.Length == 0 || name.Length > Limits.PlaceNameMax)
        {
            errors["name"] = [$"Enter a place name of up to {Limits.PlaceNameMax} characters."];
        }

        if (!PlaceTypes.All.Contains(type))
        {
            errors["type"] = ["Choose Office, Doctor/Clinic or Medical Store."];
        }

        return errors.Count > 0 ? Problems.Validation(errors) : null;
    }

    private static object ToView(Place place) =>
        new { id = place.Id, name = place.Name, type = place.Type, isActive = place.IsActive };

    private static string EscapeLike(string text) =>
        text.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_");

    private static string Origin(HttpContext http) => $"{http.Request.Scheme}://{http.Request.Host}";
}