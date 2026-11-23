using FieldVisit.Api.Common;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;

namespace FieldVisit.Api.Data;

public sealed class AppDbContext(DbContextOptions<AppDbContext> options)
    : IdentityUserContext<Account, Guid>(options)
{
    public DbSet<Team> Teams => Set<Team>();
    public DbSet<Activation> Activations => Set<Activation>();
    public DbSet<AccessAuditEvent> AccessAuditEvents => Set<AccessAuditEvent>();
    public DbSet<Place> Places => Set<Place>();

    protected override void OnModelCreating(ModelBuilder builder)
    {
        base.OnModelCreating(builder);

        builder.Entity<Team>(team =>
        {
            team.ToTable("teams");
            team.Property(t => t.Name).HasMaxLength(120).IsRequired();
            team.Property(t => t.TimeZone).HasMaxLength(64).IsRequired();
        });

        builder.Entity<Account>(account =>
        {
            account.ToTable("accounts", table =>
            {
                table.HasCheckConstraint("ck_accounts_role", InList("Role", Roles.All));
                table.HasCheckConstraint("ck_accounts_status", InList("Status", AccountStatuses.All));
            });
            account.Property(a => a.DisplayName).HasMaxLength(Limits.DisplayNameMax).IsRequired();
            account.Property(a => a.Role).HasMaxLength(16).IsRequired();
            account.Property(a => a.Status).HasMaxLength(24).IsRequired();

            // Normalized work email is unique across the pilot (Identity defines a non-unique index).
            account.HasIndex(a => a.NormalizedEmail).HasDatabaseName("EmailIndex").IsUnique();

            // (TeamId, Id) lets dependent rows prove they belong to the same team.
            account.HasAlternateKey(a => new { a.TeamId, a.Id });
            account.HasOne(a => a.Team).WithMany().HasForeignKey(a => a.TeamId).OnDelete(DeleteBehavior.Restrict);
            account.HasIndex(a => new { a.TeamId, a.Role, a.Status });
        });

        builder.Entity<Microsoft.AspNetCore.Identity.IdentityUserClaim<Guid>>().ToTable("account_claims");
        builder.Entity<Microsoft.AspNetCore.Identity.IdentityUserLogin<Guid>>().ToTable("account_logins");
        builder.Entity<Microsoft.AspNetCore.Identity.IdentityUserToken<Guid>>().ToTable("account_tokens");

        builder.Entity<Activation>(activation =>
        {
            activation.ToTable("activations");
            activation.Property(a => a.TokenDigest).HasMaxLength(64).IsRequired();
            activation.HasIndex(a => a.TokenDigest).IsUnique();
            activation.HasIndex(a => a.AccountId);
            activation.HasOne<Account>().WithMany()
                .HasForeignKey(a => new { a.TeamId, a.AccountId })
                .HasPrincipalKey(a => new { a.TeamId, a.Id })
                .OnDelete(DeleteBehavior.Restrict);
        });

        builder.Entity<AccessAuditEvent>(audit =>
        {
            audit.ToTable("access_audit_events", table =>
                table.HasCheckConstraint("ck_access_audit_events_action", InList("Action", AccessActions.All)));
            audit.Property(a => a.Action).HasMaxLength(40).IsRequired();
            audit.HasIndex(a => new { a.TeamId, a.OccurredAtUtc });
            audit.HasIndex(a => a.TargetAccountId);
            audit.HasOne<Account>().WithMany()
                .HasForeignKey(a => new { a.TeamId, a.ActorAccountId })
                .HasPrincipalKey(a => new { a.TeamId, a.Id })
                .OnDelete(DeleteBehavior.Restrict);
            audit.HasOne<Account>().WithMany()
                .HasForeignKey(a => new { a.TeamId, a.TargetAccountId })
                .HasPrincipalKey(a => new { a.TeamId, a.Id })
                .OnDelete(DeleteBehavior.Restrict);
        });

        builder.Entity<Place>(place =>
        {
            place.ToTable("places", table =>
            {
                table.HasCheckConstraint("ck_places_type", InList("Type", PlaceTypes.All));
                table.HasCheckConstraint("ck_places_name_not_blank", "length(btrim(\"Name\")) > 0");
            });
            place.Property(p => p.Name).HasMaxLength(Limits.PlaceNameMax).IsRequired();
            place.Property(p => p.Type).HasMaxLength(24).IsRequired();
            place.HasAlternateKey(p => new { p.TeamId, p.Id });
            place.HasOne<Team>().WithMany().HasForeignKey(p => p.TeamId).OnDelete(DeleteBehavior.Restrict);
            place.HasIndex(p => new { p.TeamId, p.IsActive, p.Name });
        });
    }

    private static string InList(string column, IEnumerable<string> values) =>
        $"\"{column}\" IN ({string.Join(", ", values.Select(v => $"'{v}'"))})";
}