using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace FieldVisit.Api.Data;

/// <summary>
/// Used only by `dotnet ef` to build the model for migrations. It never opens a connection,
/// so no database credentials are needed to add or script a migration.
/// </summary>
public sealed class DesignTimeDbContextFactory : IDesignTimeDbContextFactory<AppDbContext>
{
    public AppDbContext CreateDbContext(string[] args)
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseNpgsql("Host=localhost;Database=fieldvisit_design;Username=design")
            .Options;
        return new AppDbContext(options);
    }
}