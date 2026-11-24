using FieldVisit.Api.Access;
using FieldVisit.Api.Common;

namespace FieldVisit.Api.Visits;

public static class VisitEndpoints
{
    public static void MapVisitEndpoints(this RouteGroupBuilder api)
    {
        var visits = api.MapGroup("/visits").RequireAccount(Roles.Executive);

        // The executive and team always come from the session. The body has no identity fields.
        visits.MapPost("", (VisitRequest body, HttpContext http, VisitService service, TimeProvider clock, CancellationToken ct) =>
            service.SubmitAsync(http.Account(), body, clock.GetUtcNow().UtcDateTime, ct));

        visits.MapGet("/mine/today", async (HttpContext http, VisitService service, CancellationToken ct) =>
            Results.Ok(await service.MineTodayAsync(http.Account(), ct)));
    }
}