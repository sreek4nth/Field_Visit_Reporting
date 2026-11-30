namespace FieldVisit.Api.Access;

/// <summary>
/// Caller address for rate limiting behind a hosting proxy (P3.2-RN WP3).
/// A caller can put anything in X-Forwarded-For; the hosting proxy APPENDS the address it saw at the right end, so only
/// the rightmost <c>trustedEntries</c> entries are trustworthy. The leftmost of those is the caller as the proxy saw it.
/// With 0 (default) the header is ignored and the socket address is used. A value smaller than the real number of
/// appended entries selects a proxy address and groups callers together (stricter); it can never select an entry the
/// caller wrote unless it is set higher than the measured value.
/// </summary>
public static class ClientAddress
{
    public static string Resolve(string? forwardedFor, string? socketAddress, int trustedEntries)
    {
        var trusted = Math.Max(0, trustedEntries);
        var chain = Entries(forwardedFor);
        if (trusted > 0 && chain.Length >= trusted)
        {
            return chain[^trusted];
        }

        return socketAddress ?? "unknown";
    }

    public static int Count(string? forwardedFor) => Entries(forwardedFor).Length;

    private static string[] Entries(string? forwardedFor) =>
        (forwardedFor ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}