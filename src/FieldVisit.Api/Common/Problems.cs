namespace FieldVisit.Api.Common;

/// <summary>Safe Problem Details responses with a stable `code` (Set 02 04_HTTP_Contract.md, Error handling).</summary>
public static class Problems
{
    public static IResult Validation(Dictionary<string, string[]> errors) =>
        Results.ValidationProblem(
            errors,
            title: "Some fields need attention.",
            extensions: new Dictionary<string, object?> { ["code"] = "validation_failed" });

    public static IResult Validation(string field, string message) =>
        Validation(new Dictionary<string, string[]> { [field] = [message] });

    public static IResult Unauthenticated(string code = "not_signed_in") =>
        Create(StatusCodes.Status401Unauthorized, code, "Sign in to continue.");

    public static IResult InvalidCredentials() =>
        Create(StatusCodes.Status401Unauthorized, "invalid_credentials", "The email or password is not correct.");

    public static IResult Forbidden() =>
        Create(StatusCodes.Status403Forbidden, "forbidden", "Your account cannot perform this action.");

    public static IResult NotFound() =>
        Create(StatusCodes.Status404NotFound, "not_found", "The record was not found.");

    public static IResult InvalidActivation() =>
        Create(StatusCodes.Status400BadRequest, "invalid_activation",
            "This activation link is not valid. Ask your owner for a new link.");

    public static IResult Conflict(string code, string title) =>
        Create(StatusCodes.Status409Conflict, code, title);

    public static IResult Create(int status, string code, string title) =>
        Results.Problem(
            title: title,
            statusCode: status,
            extensions: new Dictionary<string, object?> { ["code"] = code });

    /// <summary>For middleware that writes outside the endpoint pipeline.</summary>
    public static Task Write(HttpContext context, int status, string code, string title) =>
        Create(status, code, title).ExecuteAsync(context);
}