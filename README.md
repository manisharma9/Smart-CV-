# Mani Sharma CV Radar

This project is now a small local web app instead of a static page.

It includes:

- A redesigned futuristic CV site
- A live job radar with refresh
- CV-aware job matching logic
- Direct apply links for surfaced jobs
- Quick-launch search links for Irish job boards

## Run locally

From PowerShell in this folder:

```powershell
.\start-site.ps1
```

The script opens the correct local dashboard automatically. If needed, you can also open:

```text
http://localhost:4173
```

## Live sources

- LinkedIn guest job search is used as a live source in this version.
- Adzuna can be enabled by copying `.env.example` to `.env` and adding `ADZUNA_APP_ID` and `ADZUNA_APP_KEY`.
- Indeed Ireland, IrishJobs, Jobs.ie, and PublicJobs are wired in as fast search-launch links for the active role focus.

## Notes

- The refresh button pulls the latest jobs again and re-scores them against the CV profile.
- The page also auto-refreshes while open.
- Matching is based on target role alignment, analyst keywords, location fit, and resume skill overlap.
