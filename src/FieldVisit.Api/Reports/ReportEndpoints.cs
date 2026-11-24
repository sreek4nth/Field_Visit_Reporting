using FieldVisit.Api.Access;
using FieldVisit.Api.Common;

namespace FieldVisit.Api.Reports;

public static class ReportEndpoints
{
    public static void MapReportEndpoints(this RouteGroupBuilder api)
    {
        var reports = api.MapGroup("/reports/visits").RequireAccount(Roles.Owner);

        reports.MapGet("", async (HttpContext http, ReportService service, CancellationToken ct) =>
        {
            var (filter, problem) = await service.ParseFilterAsync(http.Account(), http.Request.Query, ct);
            if (problem is not null) return problem;

            var errors = new Dictionary<string, string[]>();
            var page = ReadInt(http.Request.Query, "page", 1);
            var pageSize = ReadInt(http.Request.Query, "pageSize", ReportService.DefaultPageSize);
            if (page is null or < 1) errors["page"] = ["Page must be 1 or more."];
            if (pageSize is null or < 1 or > ReportService.MaxPageSize)
                errors["pageSize"] = [$"Page size must be between 1 and {ReportService.MaxPageSize}."];
            if (errors.Count > 0) return Problems.Validation(errors);

            return Results.Ok(await service.ReportAsync(filter!, page!.Value, pageSize!.Value, ct));
        });

        // Registered before "/{id}" so "export" is never read as an ID.
        reports.MapGet("/export", async (HttpContext http, ReportService service, CancellationToken ct) =>
        {
            var (filter, problem) = await service.ParseFilterAsync(http.Account(), http.Request.Query, ct);
            if (problem is not null) return problem;

            var (fileName, content) = await service.ExportAsync(filter!, ct);
            return Results.File(content, "text/csv; charset=utf-8", fileName);
        });

        reports.MapGet("/{id:guid}", async (Guid id, HttpContext http, ReportService service, CancellationToken ct) =>
            await service.DetailAsync(http.Account(), id, ct) is { } detail ? Results.Ok(detail) : Problems.NotFound());
    }

    /// <summary>Returns the default when absent, null when present but not a whole number.</summary>
    private static int? ReadInt(IQueryCollection query, string key, int fallback)
    {
        if (!query.TryGetValue(key, out var values) || values.Count == 0 || string.IsNullOrEmpty(values[0])) return fallback;
        return int.TryParse(values[0], out var n) ? n : null;
    }
}