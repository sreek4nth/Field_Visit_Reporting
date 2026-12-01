using System.Threading.RateLimiting;
using FieldVisit.Api.Access;
using FieldVisit.Api.Cli;
using FieldVisit.Api.Common;
using FieldVisit.Api.Data;
using FieldVisit.Api.Endpoints;
using FieldVisit.Api.Reports;
using FieldVisit.Api.Visits;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

var command = args.Length > 0 && OperatorCommands.Names.Contains(args[0]) ? args[0] : null;
var hostArgs = command is null ? args : args[1..];

var builder = WebApplication.CreateBuilder(hostArgs);

var connectionString = builder.Configuration.GetConnectionString("FieldVisit");
if (string.IsNullOrWhiteSpace(connectionString))
{
    Console.Error.WriteLine(
        "error: Set the database connection string in the ConnectionStrings__FieldVisit environment variable, " +
        "for example: Host=localhost;Port=5432;Database=fieldvisit;Username=postgres;Password=...");
    return 1;
}

var access = builder.Configuration.GetSection(AccessOptions.Section).Get<AccessOptions>() ?? new AccessOptions();
builder.Services.Configure<AccessOptions>(builder.Configuration.GetSection(AccessOptions.Section));

builder.Services.AddHealthChecks();
builder.Services.AddProblemDetails();
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddDbContext<AppDbContext>(options => options.UseNpgsql(connectionString));

// P3.2-RN: the public HTTPS origin (Render) gets Secure cookies regardless of the proxy's internal HTTP scheme.
var httpsOrigin = access.PublicOrigin.StartsWith("https://", StringComparison.OrdinalIgnoreCase);
var cookieSecurity = httpsOrigin ? CookieSecurePolicy.Always : CookieSecurePolicy.SameAsRequest;

// P3.2-RN: session and request-verification keys survive restarts and spin-down. The key ring lives in PostgreSQL,
// each key encrypted with a certificate that exists only in the host's secret settings. Required on an HTTPS origin.
var keyRing = builder.Services.AddDataProtection()
    .SetApplicationName("FieldVisit")
    .PersistKeysToDbContext<AppDbContext>();
var keyCertificate = DataProtectionCertificate.Load(builder.Configuration);
if (keyCertificate is not null)
{
    keyRing.ProtectKeysWithCertificate(keyCertificate).UnprotectKeysWithAnyCertificate(keyCertificate);
}
else if (command is null && httpsOrigin)
{
    Console.Error.WriteLine(
        "error: Access__PublicOrigin is HTTPS, so the key ring must be encrypted. Set DataProtection__CertificateBase64 " +
        "and DataProtection__CertificatePassword in the host's secret settings.");
    return 1;
}
builder.Services.AddScoped<AccountService>();
builder.Services.AddScoped<VisitService>();
builder.Services.AddScoped<ReportService>();

// Same-origin cookie session for the PWA (Set 02 05_Architecture_and_Platform.md, Identity).
builder.Services.AddAuthentication(IdentityConstants.ApplicationScheme).AddIdentityCookies();
builder.Services.AddIdentityCore<Account>(options =>
    {
        options.User.RequireUniqueEmail = true;
        options.User.AllowedUserNameCharacters = ""; // the user name is the validated work email
        options.Password.RequiredLength = Limits.PasswordMin;
        options.Password.RequireDigit = false;
        options.Password.RequireLowercase = false;
        options.Password.RequireUppercase = false;
        options.Password.RequireNonAlphanumeric = false;
        options.Password.RequiredUniqueChars = 1;
        options.Lockout.AllowedForNewUsers = true;
        options.Lockout.MaxFailedAccessAttempts = 10;
        options.Lockout.DefaultLockoutTimeSpan = TimeSpan.FromMinutes(15);
    })
    .AddEntityFrameworkStores<AppDbContext>()
    .AddSignInManager();

builder.Services.ConfigureApplicationCookie(options =>
{
    options.Cookie.Name = "fv.session";
    options.Cookie.HttpOnly = true;
    options.Cookie.SameSite = SameSiteMode.Strict;
    options.Cookie.SecurePolicy = cookieSecurity; // Always Secure on the public HTTPS origin
    options.ExpireTimeSpan = TimeSpan.FromHours(access.SessionHours);
    options.SlidingExpiration = true;
    options.Events.OnRedirectToLogin = context =>
    {
        context.Response.StatusCode = StatusCodes.Status401Unauthorized;
        return Task.CompletedTask;
    };
    options.Events.OnRedirectToAccessDenied = context =>
    {
        context.Response.StatusCode = StatusCodes.Status403Forbidden;
        return Task.CompletedTask;
    };
});

builder.Services.AddAntiforgery(options =>
{
    options.HeaderName = "X-CSRF-TOKEN";
    options.Cookie.Name = "fv.csrf";
    options.Cookie.HttpOnly = true;
    options.Cookie.SameSite = SameSiteMode.Strict;
    options.Cookie.SecurePolicy = cookieSecurity;
});

builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.OnRejected = (context, _) => new ValueTask(Problems.Write(
        context.HttpContext, StatusCodes.Status429TooManyRequests, "too_many_attempts",
        "Too many attempts. Wait a minute and try again."));
    options.AddPolicy(SessionEndpoints.CredentialsRateLimit, http =>
    {
        // P3.2-RN: behind Render the socket address is the proxy's, so the caller is taken only from the entries the
        // proxy appended (Access:ForwardedTrustedEntries). The entry count (no addresses) is logged to measure it.
        var forwardedFor = http.Request.Headers["X-Forwarded-For"].ToString();
        http.RequestServices.GetRequiredService<ILoggerFactory>().CreateLogger("FieldVisit.ClientAddress")
            .LogInformation("credential_attempt forwardedEntries={ForwardedEntries}", ClientAddress.Count(forwardedFor));
        var caller = ClientAddress.Resolve(forwardedFor, http.Connection.RemoteIpAddress?.ToString(), access.ForwardedTrustedEntries);
        return RateLimitPartition.GetFixedWindowLimiter(
            $"{caller}|{http.Request.Path}", // sign-in and activation counted separately
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = access.CredentialPermitsPerMinute,
                Window = TimeSpan.FromMinutes(1),
                QueueLimit = 0,
            });
    });
});

var app = builder.Build();

if (command is not null)
{
    return await OperatorCommands.RunAsync(app, command, hostArgs);
}
// P3.2-RN: Render terminates TLS and forwards plain HTTP inside its network; the container is reachable only through
// the public HTTPS origin. Mark requests as HTTPS so Secure cookies and request verification work (no header is trusted).
if (httpsOrigin)
{
    app.Use((context, next) =>
    {
        context.Request.Scheme = "https";
        return next(context);
    });
}
app.UseExceptionHandler();

// Protected responses, credential operations and exports must not be cached.
app.Use((context, next) =>
{
    if (context.Request.Path.StartsWithSegments("/api"))
    {
        context.Response.OnStarting(() =>
        {
            context.Response.Headers.CacheControl = "no-store";
            return Task.CompletedTask;
        });
    }

    return next(context);
});

var servesWebApp = Directory.Exists(app.Environment.WebRootPath);
if (servesWebApp)
{
    app.UseDefaultFiles();
    app.UseStaticFiles();
}

app.UseAuthentication();
app.UseRateLimiter();

// Browser request verification for every API mutation, including sign-in and activation.
app.Use(async (context, next) =>
{
    var method = context.Request.Method;
    var isMutation = !(HttpMethods.IsGet(method) || HttpMethods.IsHead(method) || HttpMethods.IsOptions(method) || HttpMethods.IsTrace(method));
    if (isMutation && context.Request.Path.StartsWithSegments("/api"))
    {
        var antiforgery = context.RequestServices.GetRequiredService<IAntiforgery>();
        try
        {
            await antiforgery.ValidateRequestAsync(context);
        }
        catch (AntiforgeryValidationException)
        {
            await Problems.Write(context, StatusCodes.Status403Forbidden, "request_verification_failed",
                "The request could not be verified. Reload the page and try again.");
            return;
        }
    }

    await next(context);
});

app.MapHealthChecks("/health");

var api = app.MapGroup("/api/v1");
api.MapGet("/status", (HttpContext context) =>
{
    context.Response.Headers.CacheControl = "no-store";
    return new ServiceStatus("field-visit", "ready");
});
api.MapSessionEndpoints();
api.MapSetupEndpoints();
api.MapVisitEndpoints();
api.MapReportEndpoints();

// Unknown API routes stay 404; other unknown paths load the PWA so client routes work on reload.
app.MapFallback("/api/{**rest}", () => Problems.NotFound());
if (servesWebApp)
{
    app.MapFallbackToFile("index.html");
}

app.Run();
return 0;

internal sealed record ServiceStatus(string Service, string Status);