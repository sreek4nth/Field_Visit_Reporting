using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using FieldVisit.Api.Access;
using FieldVisit.Api.Common;
using FieldVisit.Api.Data;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace FieldVisit.Api.Visits;

public sealed record LocationRequest(string? Status, double? Latitude, double? Longitude, double? AccuracyMetres);

public sealed record VisitRequest(
    Guid? SubmissionId, Guid? PlaceId, string? Outcome, string? Note, DateTimeOffset? VisitedAtUtc, LocationRequest? Location);

public sealed record VisitView(
    Guid Id, Guid PlaceId, string PlaceName, string PlaceType, string Outcome, string? Note,
    DateTime VisitedAtUtc, DateTime ReceivedAtUtc, string LocationStatus);

public sealed record MyVisitsToday(string BusinessDate, string TimeZone, IReadOnlyList<VisitView> Items);

/// <summary>
/// Duplicate-safe visit recording (Set 03 02_Application_and_Data_Integrity.md).
/// One logical submission, identified by (team, executive, submission ID), produces exactly one stored visit.
/// </summary>
public sealed class VisitService(AppDbContext db, TimeProvider clock, ILogger<VisitService> logger)
{
    private sealed record Normalized(
        Guid SubmissionId, Guid PlaceId, string Outcome, string? Note, DateTime VisitedAtUtc,
        string LocationStatus, double? Latitude, double? Longitude, double? AccuracyMetres);

    public async Task<IResult> SubmitAsync(CurrentAccount me, VisitRequest body, DateTime receivedAtUtc, CancellationToken ct)
    {
        if (Validate(body, receivedAtUtc, out var request) is { } invalid)
        {
            return invalid;
        }

        var fingerprint = Fingerprint(request);

        // A replay is checked before current place activity, so an accepted visit can be confirmed again
        // after its place is renamed or deactivated. Current account access was already checked by the filter.
        var existing = await FindAsync(me, request.SubmissionId, ct);
        if (existing is not null)
        {
            return Replay(existing, fingerprint);
        }

        await using var tx = await db.Database.BeginTransactionAsync(ct);

        // FOR SHARE blocks a concurrent place update or deactivation until this visit commits,
        // so the active-place decision and the insert are consistent.
        var place = (await db.Places
            .FromSql($"SELECT * FROM places WHERE \"Id\" = {request.PlaceId} FOR SHARE")
            .ToListAsync(ct)).SingleOrDefault();

        if (place is null || place.TeamId != me.TeamId)
        {
            return Problems.NotFound();
        }

        if (!place.IsActive)
        {
            return Problems.Conflict("place_inactive", "This place is no longer available. Choose another place.");
        }

        var visit = new Visit
        {
            Id = Guid.CreateVersion7(),
            TeamId = me.TeamId,
            ExecutiveId = me.Id,
            PlaceId = place.Id,
            SubmissionId = request.SubmissionId,
            RequestFingerprint = fingerprint,
            RecordedPlaceName = place.Name,
            RecordedPlaceType = place.Type,
            Outcome = request.Outcome,
            Note = request.Note,
            VisitedAtUtc = request.VisitedAtUtc,
            ReceivedAtUtc = receivedAtUtc,
            LocationStatus = request.LocationStatus,
            Latitude = request.Latitude,
            Longitude = request.Longitude,
            AccuracyMetres = request.AccuracyMetres,
        };
        db.Visits.Add(visit);

        try
        {
            await db.SaveChangesAsync(ct);
            await tx.CommitAsync(ct);
        }
        catch (DbUpdateException ex) when (ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
        {
            // A concurrent request with the same submission ID committed first: return the winning record.
            await tx.RollbackAsync(ct);
            db.ChangeTracker.Clear();
            var winner = await FindAsync(me, request.SubmissionId, ct)
                ?? throw new InvalidOperationException("Duplicate submission reported but no committed visit was found.");
            return Replay(winner, fingerprint);
        }

        logger.LogInformation("Visit {VisitId} recorded by {ExecutiveId} in team {TeamId}", visit.Id, me.Id, me.TeamId);
        return Results.Json(ToView(visit), statusCode: StatusCodes.Status201Created);
    }

    public async Task<MyVisitsToday> MineTodayAsync(CurrentAccount me, CancellationToken ct)
    {
        var zone = TimeZoneInfo.FindSystemTimeZoneById(me.TimeZone);
        var today = DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(clock.GetUtcNow().UtcDateTime, zone));
        var (startUtc, endUtc) = (LocalMidnightUtc(today, zone), LocalMidnightUtc(today.AddDays(1), zone));

        var items = await db.Visits.AsNoTracking()
            .Where(v => v.TeamId == me.TeamId && v.ExecutiveId == me.Id && v.VisitedAtUtc >= startUtc && v.VisitedAtUtc < endUtc)
            .OrderByDescending(v => v.VisitedAtUtc).ThenByDescending(v => v.Id)
            .ToListAsync(ct);

        return new MyVisitsToday(today.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), me.TimeZone, items.Select(ToView).ToList());
    }

    /// <summary>Local midnight of <paramref name="date"/> in <paramref name="zone"/>, as UTC. Skips a DST gap if one exists.</summary>
    public static DateTime LocalMidnightUtc(DateOnly date, TimeZoneInfo zone)
    {
        var local = date.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified);
        while (zone.IsInvalidTime(local))
        {
            local = local.AddMinutes(15);
        }

        return TimeZoneInfo.ConvertTimeToUtc(local, zone);
    }

    private Task<Visit?> FindAsync(CurrentAccount me, Guid submissionId, CancellationToken ct) =>
        db.Visits.AsNoTracking()
            .SingleOrDefaultAsync(v => v.TeamId == me.TeamId && v.ExecutiveId == me.Id && v.SubmissionId == submissionId, ct);

    private static IResult Replay(Visit existing, string fingerprint) =>
        existing.RequestFingerprint == fingerprint
            ? Results.Ok(ToView(existing))
            : Problems.Conflict("submission_conflict",
                "This save was already recorded with different details. Check My Visits before saving again.");

    private static VisitView ToView(Visit v) => new(
        v.Id, v.PlaceId, v.RecordedPlaceName, v.RecordedPlaceType, v.Outcome, v.Note,
        v.VisitedAtUtc, v.ReceivedAtUtc, v.LocationStatus);

    private static IResult? Validate(VisitRequest body, DateTime receivedAtUtc, out Normalized request)
    {
        request = null!;
        var errors = new Dictionary<string, string[]>();

        if (body.SubmissionId is null || body.SubmissionId == Guid.Empty)
            errors["submissionId"] = ["A submission ID is required."];
        if (body.PlaceId is null || body.PlaceId == Guid.Empty)
            errors["placeId"] = ["Choose a place."];

        var outcome = body.Outcome?.Trim() ?? "";
        if (!Outcomes.All.Contains(outcome))
            errors["outcome"] = ["Choose Met, Contact unavailable or Follow-up needed."];

        var note = body.Note?.Replace("\r\n", "\n").Trim();
        if (string.IsNullOrEmpty(note)) note = null;
        if (note is not null && note.Length > Limits.NoteMax)
            errors["note"] = [$"Keep the note to {Limits.NoteMax} characters."];

        var visitedAt = DateTime.MinValue;
        if (body.VisitedAtUtc is not { } submitted || submitted.Offset != TimeSpan.Zero)
        {
            errors["visitedAtUtc"] = ["Send the visit time in UTC."];
        }
        else
        {
            visitedAt = submitted.UtcDateTime;
            if (visitedAt > receivedAtUtc + Limits.VisitClockSkew || visitedAt < receivedAtUtc - Limits.VisitMaxAge)
                errors["visitedAtUtc"] = ["The visit time is outside the accepted range. Check the device clock."];
        }

        var location = body.Location;
        var status = location?.Status?.Trim() ?? "";
        double? lat = location?.Latitude, lon = location?.Longitude, acc = location?.AccuracyMetres;
        if (status == LocationStatuses.Captured)
        {
            if (lat is not { } la || !double.IsFinite(la) || la is < -90 or > 90 ||
                lon is not { } lo || !double.IsFinite(lo) || lo is < -180 or > 180 ||
                acc is not { } ac || !double.IsFinite(ac) || ac < 0)
            {
                errors["location"] = ["A captured location needs a valid latitude, longitude and accuracy."];
            }
        }
        else if (status == LocationStatuses.Unavailable)
        {
            if (lat is not null || lon is not null || acc is not null)
                errors["location"] = ["An unavailable location must not include coordinates or accuracy."];
        }
        else
        {
            errors["location"] = ["Location status must be captured or unavailable."];
        }

        if (errors.Count > 0)
        {
            return Problems.Validation(errors);
        }

        request = new Normalized(body.SubmissionId!.Value, body.PlaceId!.Value, outcome, note, visitedAt, status, lat, lon, acc);
        return null;
    }

    /// <summary>Stable digest of the normalized request. The same logical save always produces the same value.</summary>
    private static string Fingerprint(Normalized r)
    {
        static string N(double? value) => value?.ToString("R", CultureInfo.InvariantCulture) ?? "";
        var canonical = string.Join('\u001f',
            "v1", r.PlaceId.ToString("D"), r.Outcome, r.Note ?? "",
            r.VisitedAtUtc.Ticks.ToString(CultureInfo.InvariantCulture),
            r.LocationStatus, N(r.Latitude), N(r.Longitude), N(r.AccuracyMetres));
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(canonical)));
    }
}