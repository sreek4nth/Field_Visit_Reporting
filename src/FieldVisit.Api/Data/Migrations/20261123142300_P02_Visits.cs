using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace FieldVisit.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class P02_Visits : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "visits",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TeamId = table.Column<Guid>(type: "uuid", nullable: false),
                    ExecutiveId = table.Column<Guid>(type: "uuid", nullable: false),
                    PlaceId = table.Column<Guid>(type: "uuid", nullable: false),
                    SubmissionId = table.Column<Guid>(type: "uuid", nullable: false),
                    RequestFingerprint = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    RecordedPlaceName = table.Column<string>(type: "character varying(120)", maxLength: 120, nullable: false),
                    RecordedPlaceType = table.Column<string>(type: "character varying(24)", maxLength: 24, nullable: false),
                    Outcome = table.Column<string>(type: "character varying(24)", maxLength: 24, nullable: false),
                    Note = table.Column<string>(type: "character varying(500)", maxLength: 500, nullable: true),
                    VisitedAtUtc = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    ReceivedAtUtc = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    LocationStatus = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    Latitude = table.Column<double>(type: "double precision", nullable: true),
                    Longitude = table.Column<double>(type: "double precision", nullable: true),
                    AccuracyMetres = table.Column<double>(type: "double precision", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_visits", x => x.Id);
                    table.CheckConstraint("ck_visits_location_shape", "(\"LocationStatus\" = 'unavailable' AND \"Latitude\" IS NULL AND \"Longitude\" IS NULL AND \"AccuracyMetres\" IS NULL) OR (\"LocationStatus\" = 'captured' AND \"Latitude\" BETWEEN -90 AND 90 AND \"Longitude\" BETWEEN -180 AND 180 AND \"AccuracyMetres\" >= 0)");
                    table.CheckConstraint("ck_visits_location_status", "\"LocationStatus\" IN ('captured', 'unavailable')");
                    table.CheckConstraint("ck_visits_note_length", "\"Note\" IS NULL OR (length(\"Note\") BETWEEN 1 AND 500)");
                    table.CheckConstraint("ck_visits_outcome", "\"Outcome\" IN ('met', 'contact_unavailable', 'follow_up_needed')");
                    table.CheckConstraint("ck_visits_recorded_place_type", "\"RecordedPlaceType\" IN ('office', 'doctor_clinic', 'medical_store')");
                    table.ForeignKey(
                        name: "FK_visits_accounts_TeamId_ExecutiveId",
                        columns: x => new { x.TeamId, x.ExecutiveId },
                        principalTable: "accounts",
                        principalColumns: new[] { "TeamId", "Id" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_visits_places_TeamId_PlaceId",
                        columns: x => new { x.TeamId, x.PlaceId },
                        principalTable: "places",
                        principalColumns: new[] { "TeamId", "Id" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_visits_TeamId_ExecutiveId_SubmissionId",
                table: "visits",
                columns: new[] { "TeamId", "ExecutiveId", "SubmissionId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_visits_TeamId_ExecutiveId_VisitedAtUtc",
                table: "visits",
                columns: new[] { "TeamId", "ExecutiveId", "VisitedAtUtc" });

            migrationBuilder.CreateIndex(
                name: "IX_visits_TeamId_PlaceId",
                table: "visits",
                columns: new[] { "TeamId", "PlaceId" });

            migrationBuilder.CreateIndex(
                name: "IX_visits_TeamId_VisitedAtUtc",
                table: "visits",
                columns: new[] { "TeamId", "VisitedAtUtc" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "visits");
        }
    }
}
