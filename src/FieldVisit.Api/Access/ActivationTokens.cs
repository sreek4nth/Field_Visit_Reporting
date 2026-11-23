using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text;

namespace FieldVisit.Api.Access;

/// <summary>Invitation tokens: 256 random bits, sent once in the link fragment, stored only as a SHA-256 digest.</summary>
public static class ActivationTokens
{
    public const int MaxTokenLength = 128;

    public static string NewToken() => Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(32));

    public static string Digest(string token) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(token)));
}