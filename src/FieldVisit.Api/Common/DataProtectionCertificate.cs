using System.Security.Cryptography.X509Certificates;

namespace FieldVisit.Api.Common;

/// <summary>
/// Certificate that encrypts the Data Protection key ring stored in PostgreSQL (P3.2-RN WP4).
/// Supplied only through the host's secret settings, never in the repository, the image or the frontend:
///   DataProtection__CertificateBase64   PKCS#12 (.pfx) file, Base64-encoded
///   DataProtection__CertificatePassword password of that file
/// </summary>
public static class DataProtectionCertificate
{
    public const string Base64Key = "DataProtection:CertificateBase64";
    public const string PasswordKey = "DataProtection:CertificatePassword";

    public static X509Certificate2? Load(IConfiguration configuration)
    {
        var base64 = configuration[Base64Key];
        if (string.IsNullOrWhiteSpace(base64))
        {
            return null;
        }

        var certificate = X509CertificateLoader.LoadPkcs12(
            Convert.FromBase64String(base64.Trim()),
            configuration[PasswordKey],
            X509KeyStorageFlags.EphemeralKeySet);
        if (!certificate.HasPrivateKey)
        {
            throw new InvalidOperationException("The Data Protection certificate must include its private key.");
        }

        return certificate;
    }
}