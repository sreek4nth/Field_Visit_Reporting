using System.Data;
using System.Globalization;
using System.Text;
using FieldVisit.Api.Access;
using FieldVisit.Api.Common;
using FieldVisit.Api.Data;
using FieldVisit.Api.Visits;
using Microsoft.EntityFrameworkCore;

namespace FieldVisit.Api.Reports;

public sealed record DayCount(string Date, int Count);

public sealed record ExecutiveCount(Guid ExecutiveId, string ExecutiveName, int Count);

public sealed record ReportRow(
    Guid Id, Guid PlaceId, string PlaceName, string PlaceType, string Outcome, string? Note,
    DateTime VisitedAtUtc, string LocationStatus, Guid ExecutiveId, string ExecutiveName);

public sealed record VisitReport(
    string TimeZone, string From, string To, int TotalVisits,
    IReadOnlyList<DayCount> ByDay, IReadOnlyList<ExecutiveCount> ByExecutive,
    int Page, int PageSize, IReadOnlyList<ReportRow> Items);

public sealed record LocationDetail(string Status, double? Latitude, double? Longitude, double? AccuracyMetres);

public sealed record VisitDetail(
    Guid Id, Guid PlaceId, string PlaceName, string PlaceType, string Outcome, string? Note,
    DateTime VisitedAtUtc, DateTime ReceivedAtUtc, string LocationStatus, Guid ExecutiveId, string ExecutiveName,
    LocationDetail Location);

/// <summary>
/// Owner reporting (Set 02 03_Domain_Persistence_and_Reports.md, Query semantics).
/// One filter definition drives the summary, the page rows and the CSV export.
/// </summary>
public sealed class ReportService(AppDbContext db, TimeProvider clock)
{
    public const int DefaultPageSize = 50;
    public const int MaxPageSize = 100;
    public const int MaxRangeDays = 366;

    /// <summary>Validated, team-scoped report filter. Dates are inclusive local dates in the team's timezone.</summary>
    public sealed record Filter(
        Guid TeamId, TimeZoneInfo Zone, string TimeZoneId, DateOnly From, DateOnly To,
        DateTime StartUtc, DateTime EndUtc, Guid? ExecutiveId, string? PlaceType);

    /// <summary>
    /// Reads from, to, executiveId and placeType. Omit both dates for Today. Returns a problem result when invalid.
    /// </summary>
    public async Task<(Filter? Filter, IResult? Problem)> ParseFilterAsync(CurrentAccount me, IQueryCollection query, CancellationToken ct)
    {
        var errors = new Dictionary<string, string[]>();
        var zone = TimeZoneInfo.FindSystemTimeZoneById(me.TimeZone);
        var today = DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(clock.GetUtcNow().UtcDateTime, zone));

        string? fromText = Single(query, "from"), toText = Single(query, "to");
        DateOnly from = today, to = today;
        if (fromText is null != toText is null)
        {
            errors["from"] = ["Choose both a start date and an end date, or neither for Today."];
        }
        else if (fromText is not null)
        {
            if (!TryDate(fromText, out from)) errors["from"] = ["Use a date in the format YYYY-MM-DD."];
            if (!TryDate(toText!, out to)) errors["to"] = ["Use a date in the format YYYY-MM-DD."];
            if (errors.Count == 0 && to < from) errors["to"] = ["The end date must be on or after the start date."];
            if (errors.Count == 0 && to.DayNumber - from.DayNumber + 1 > MaxRangeDays)
                errors["to"] = [$"Choose a range of at most {MaxRangeDays} days."];
        }

        string? placeType = Single(query, "placeType");
        if (string.IsNullOrWhiteSpace(placeType)) placeType = null;
        else if (!PlaceTypes.All.Contains(placeType)) errors["placeType"] = ["Choose Office, Doctor/Clinic or Medical Store."];

        Guid? executiveId = null;
        var executiveText = Single(query, "executiveId");
        if (!string.IsNullOrWhiteSpace(executiveText))
        {
            if (Guid.TryParse(executiveText, out var parsed)) executiveId = parsed;
            else errors["executiveId"] = ["Choose an executive from the list."];
        }

        if (errors.Count > 0) return (null, Problems.Validation(errors));

        // The executive filter must name an executive in the owner's own team (active or inactive).
        if (executiveId is { } id &&
            !await db.Users.AsNoTracking().AnyAsync(a => a.Id == id && a.TeamId == me.TeamId && a.Role == Roles.Executive, ct))
        {
            return (null, Problems.NotFound());
        }

        var startUtc = VisitService.LocalMidnightUtc(from, zone);
        var endUtc = VisitService.LocalMidnightUtc(to.AddDays(1), zone);
        return (new Filter(me.TeamId, zone, me.TimeZone, from, to, startUtc, endUtc, executiveId, placeType), null);
    }

    /// <summary>The single team-scoped visit query shared by summary, rows and export.</summary>
    private IQueryable<Visit> Matching(Filter f)
    {
        var q = db.Visits.AsNoTracking()
            .Where(v => v.TeamId == f.TeamId && v.VisitedAtUtc >= f.StartUtc && v.VisitedAtUtc < f.EndUtc);
        if (f.ExecutiveId is { } executiveId) q = q.Where(v => v.ExecutiveId == executiveId);
        if (f.PlaceType is { } placeType) q = q.Where(v => v.RecordedPlaceType == placeType);
        return q;
    }

    private static IQueryable<Visit> Ordered(IQueryable<Visit> q) =>
        q.OrderByDescending(v => v.VisitedAtUtc).ThenByDescending(v => v.Id);

    public async Task<VisitReport> ReportAsync(Filter f, int page, int pageSize, CancellationToken ct)
    {
        // Totals, groups and page rows come from one snapshot.
        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, ct);

        var keys = await Matching(f).Select(v => new { v.VisitedAtUtc, v.ExecutiveId }).ToListAsync(ct);
        var rows = await Ordered(Matching(f)).Skip((page - 1) * pageSize).Take(pageSize).ToListAsync(ct);
        var names = await NamesAsync(f.TeamId, keys.Select(k => k.ExecutiveId).Distinct().ToList(), ct);

        await tx.CommitAsync(ct);

        var byDay = keys
            .GroupBy(k => LocalDate(k.VisitedAtUtc, f.Zone))
            .OrderBy(g => g.Key)
            .Select(g => new DayCount(Iso(g.Key), g.Count()))
            .ToList();
        var byExecutive = keys
            .GroupBy(k => k.ExecutiveId)
            .Select(g => new ExecutiveCount(g.Key, names.GetValueOrDefault(g.Key, ""), g.Count()))
            .OrderByDescending(e => e.Count).ThenBy(e => e.ExecutiveName, StringComparer.CurrentCultureIgnoreCase).ThenBy(e => e.ExecutiveId)
            .ToList();

        return new VisitReport(
            f.TimeZoneId, Iso(f.From), Iso(f.To), keys.Count, byDay, byExecutive, page, pageSize,
            rows.Select(v => ToRow(v, names)).ToList());
    }

    public async Task<VisitDetail?> DetailAsync(CurrentAccount me, Guid id, CancellationToken ct)
    {
        var v = await db.Visits.AsNoTracking().SingleOrDefaultAsync(x => x.Id == id && x.TeamId == me.TeamId, ct);
        if (v is null) return null;
        var names = await NamesAsync(me.TeamId, [v.ExecutiveId], ct);
        return new VisitDetail(
            v.Id, v.PlaceId, v.RecordedPlaceName, v.RecordedPlaceType, v.Outcome, v.Note, v.VisitedAtUtc, v.ReceivedAtUtc,
            v.LocationStatus, v.ExecutiveId, names.GetValueOrDefault(v.ExecutiveId, ""),
            new LocationDetail(v.LocationStatus, v.Latitude, v.Longitude, v.AccuracyMetres));
    }

    /// <summary>Every matching row in report order, independent of paging. Built fully before sending so a failure is visible.</summary>
    public async Task<(string FileName, byte[] Content)> ExportAsync(Filter f, CancellationToken ct)
    {
        var rows = await Ordered(Matching(f)).ToListAsync(ct);
        var names = await NamesAsync(f.TeamId, rows.Select(v => v.ExecutiveId).Distinct().ToList(), ct);

        var csv = new StringBuilder();
        csv.Append("visit_id,visit_datetime,executive,place,place_type,outcome,note,location_status\r\n");
        foreach (var v in rows)
        {
            csv.Append(v.Id.ToString("D")).Append(',')
                .Append(LocalIso(v.VisitedAtUtc, f.Zone)).Append(',')
                .Append(Csv.Text(names.GetValueOrDefault(v.ExecutiveId, ""), userEntered: true)).Append(',')
                .Append(Csv.Text(v.RecordedPlaceName, userEntered: true)).Append(',')
                .Append(Csv.Text(Labels.PlaceType(v.RecordedPlaceType))).Append(',')
                .Append(Csv.Text(Labels.Outcome(v.Outcome))).Append(',')
                .Append(Csv.Text(v.Note ?? "", userEntered: true)).Append(',')
                .Append(Csv.Text(Labels.Location(v.LocationStatus)))
                .Append("\r\n");
        }

        var fileName = f.From == f.To ? $"visits_{Iso(f.From)}.csv" : $"visits_{Iso(f.From)}_to_{Iso(f.To)}.csv";
        // UTF-8 with a byte-order mark so spreadsheet tools read non-English names correctly.
        return (fileName, [.. Encoding.UTF8.GetPreamble(), .. Encoding.UTF8.GetBytes(csv.ToString())]);
    }

    private async Task<Dictionary<Guid, string>> NamesAsync(Guid teamId, List<Guid> ids, CancellationToken ct) =>
        ids.Count == 0
            ? []
            : await db.Users.AsNoTracking()
                .Where(a => a.TeamId == teamId && ids.Contains(a.Id))
                .ToDictionaryAsync(a => a.Id, a => a.DisplayName, ct);

    private static ReportRow ToRow(Visit v, Dictionary<Guid, string> names) => new(
        v.Id, v.PlaceId, v.RecordedPlaceName, v.RecordedPlaceType, v.Outcome, v.Note, v.VisitedAtUtc, v.LocationStatus,
        v.ExecutiveId, names.GetValueOrDefault(v.ExecutiveId, ""));

    private static DateOnly LocalDate(DateTime utc, TimeZoneInfo zone) =>
        DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(utc, DateTimeKind.Utc), zone));

    private static string LocalIso(DateTime utc, TimeZoneInfo zone)
    {
        var instant = new DateTimeOffset(DateTime.SpecifyKind(utc, DateTimeKind.Utc));
        return TimeZoneInfo.ConvertTime(instant, zone).ToString("yyyy-MM-dd'T'HH:mm:sszzz", CultureInfo.InvariantCulture);
    }

    private static string Iso(DateOnly d) => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    private static bool TryDate(string text, out DateOnly date) =>
        DateOnly.TryParseExact(text, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out date);

    private static string? Single(IQueryCollection query, string key) =>
        query.TryGetValue(key, out var values) && values.Count > 0 ? values[0] : null;
}

/// <summary>Display labels shared by the CSV export (match the PWA labels).</summary>
public static class Labels
{
    public static string PlaceType(string value) => value switch
    {
        PlaceTypes.Office => "Office",
        PlaceTypes.DoctorClinic => "Doctor/Clinic",
        PlaceTypes.MedicalStore => "Medical Store",
        _ => value,
    };

    public static string Outcome(string value) => value switch
    {
        Outcomes.Met => "Met",
        Outcomes.ContactUnavailable => "Contact unavailable",
        Outcomes.FollowUpNeeded => "Follow-up needed",
        _ => value,
    };

    public static string Location(string value) => value switch
    {
        LocationStatuses.Captured => "Location captured",
        LocationStatuses.Unavailable => "Location unavailable",
        _ => value,
    };
}

/// <summary>RFC 4180 field writing with spreadsheet formula neutralization for user-entered text.</summary>
public static class Csv
{
    private static readonly char[] FormulaPrefixes = ['=', '+', '-', '@', '\t', '\r'];

    public static string Text(string value, bool userEntered = false)
    {
        if (userEntered && value.Length > 0 && FormulaPrefixes.Contains(value[0]))
        {
            value = "'" + value;
        }

        var mustQuote = value.IndexOfAny([',', '"', '\r', '\n']) >= 0 || value != value.Trim();
        return mustQuote ? "\"" + value.Replace("\"", "\"\"") + "\"" : value;
    }
}