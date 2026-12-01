# syntax=docker/dockerfile:1
# P3.2-RN: one container serving the ASP.NET Core 10 API and the built React PWA from one origin (Render Free).
# No secrets are baked in: the connection string, public origin and key-ring certificate come from Render settings.

# 1) Build the PWA (static files only; no Vite dev server in production).
FROM node:22-bookworm-slim AS web
WORKDIR /src/web
COPY src/field-visit-web/package.json src/field-visit-web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY src/field-visit-web/ ./
RUN npm run build

# 2) Publish the API.
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS api
WORKDIR /src
COPY global.json ./
COPY src/FieldVisit.Api/FieldVisit.Api.csproj src/FieldVisit.Api/
RUN dotnet restore src/FieldVisit.Api/FieldVisit.Api.csproj
COPY src/FieldVisit.Api/ src/FieldVisit.Api/
RUN dotnet publish src/FieldVisit.Api/FieldVisit.Api.csproj -c Release -o /app --no-restore

# 3) Runtime: the API with the PWA in wwwroot, as a non-root user.
FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS runtime
WORKDIR /app
COPY --from=api /app ./
COPY --from=web /src/web/dist ./wwwroot
# Kerberos runtime library the PostgreSQL driver probes for at startup (keeps logs free of a misleading error).
USER root
RUN apt-get update && apt-get install -y --no-install-recommends libgssapi-krb5-2 && rm -rf /var/lib/apt/lists/*
ENV ASPNETCORE_ENVIRONMENT=Production \
    DOTNET_NOLOGO=1 \
    DOTNET_CLI_TELEMETRY_OPTOUT=1
USER $APP_UID
EXPOSE 10000
# Render injects PORT (default 10000); listen on all interfaces on that port. Migrations never run here:
# the operator runs `migrate` from a secure workstation before exposing a new schema.
CMD ["sh", "-c", "ASPNETCORE_HTTP_PORTS=${PORT:-10000} exec dotnet FieldVisit.Api.dll"]