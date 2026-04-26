"use strict";

const http = require("node:http");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { URL } = require("node:url");

const rootDir = __dirname;
const dataDir = path.join(rootDir, "data");
const profilePath = path.join(dataDir, "candidate-profile.json");
const jobsCachePath = path.join(dataDir, "jobs-cache.json");
const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));

loadEnvFile(path.join(rootDir, ".env"));

const PORT = Number(process.env.PORT || 4173);
const AUTO_REFRESH_MS = Number(process.env.JOBS_AUTO_REFRESH_MS || 15 * 60 * 1000);
const CACHE_TTL_MS = Number(process.env.JOBS_CACHE_TTL_MS || 10 * 60 * 1000);
const LINKEDIN_QUERY_LIMIT = Number(process.env.LINKEDIN_QUERY_LIMIT || 4);
const JOBS_LIMIT = Number(process.env.JOBS_LIMIT || 18);

const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
};

let jobsCache = {
  expiresAt: 0,
  payload: null,
};

let diskCache = loadDiskCache();

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);

    if (url.pathname === "/api/jobs") {
      const forceRefresh = url.searchParams.get("refresh") === "1";
      const payload = await getJobsPayload({ forceRefresh });
      return sendJson(response, 200, payload);
    }

    if (url.pathname === "/api/profile") {
      return sendJson(response, 200, buildPublicProfile(profile));
    }

    return serveStaticFile(url.pathname, response);
  } catch (error) {
    console.error(error);
    return sendJson(response, 500, {
      error: "internal_error",
      message: error.message,
    });
  }
});

server.listen(PORT, () => {
  console.log(`CV radar server running at http://localhost:${PORT}`);
});

async function getJobsPayload({ forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && jobsCache.payload && jobsCache.expiresAt > now) {
    return jobsCache.payload;
  }

  const sources = [];
  const liveJobs = [];
  const liveProviderLabels = [];
  const liveQueryPlans = buildLiveQueryPlans(profile);
  const diskCachedJobs = Array.isArray(diskCache?.jobs) ? diskCache.jobs : [];

  try {
    const linkedinJobs = await fetchLinkedInGuestJobs(
      liveQueryPlans.slice(0, Math.max(LINKEDIN_QUERY_LIMIT, liveQueryPlans.length))
    );
    liveJobs.push(...linkedinJobs);
    if (linkedinJobs.length) {
      liveProviderLabels.push("LinkedIn guest listings");
    }
    sources.push({
      id: "linkedin-guest",
      label: "LinkedIn guest listings",
      mode: "live",
      status: linkedinJobs.length ? "live" : "error",
      note: linkedinJobs.length
        ? `Guest API returned ${linkedinJobs.length} role cards across paginated analyst searches.`
        : "Guest listings returned no cards during this refresh.",
    });
  } catch (error) {
    console.warn("LinkedIn guest fetch failed:", error.message);
    sources.push({
      id: "linkedin-guest",
      label: "LinkedIn guest listings",
      mode: "live",
      status: "error",
      note: "Guest search was not reachable during this refresh.",
    });
  }

  if (process.env.ADZUNA_APP_ID && process.env.ADZUNA_APP_KEY) {
    try {
      const adzunaJobs = await fetchAdzunaJobs(
        profile.targetRoles
          .filter((role) => profile.liveQueries.includes(role.query))
          .slice(0, 3)
      );
      liveJobs.push(...adzunaJobs);
      if (adzunaJobs.length) {
        liveProviderLabels.push("Adzuna API");
      }
      sources.push({
        id: "adzuna",
        label: "Adzuna API",
        mode: "live",
        status: adzunaJobs.length ? "live" : "error",
        note: adzunaJobs.length
          ? `Official API returned ${adzunaJobs.length} roles.`
          : "Configured but returned no matching roles during this refresh.",
      });
    } catch (error) {
      console.warn("Adzuna fetch failed:", error.message);
      sources.push({
        id: "adzuna",
        label: "Adzuna API",
        mode: "live",
        status: "error",
        note: "Configured but unavailable during this refresh.",
      });
    }
  } else {
    sources.push({
      id: "adzuna",
      label: "Adzuna API",
      mode: "live",
      status: "disabled",
      note: "Add ADZUNA_APP_ID and ADZUNA_APP_KEY to enable official API coverage.",
    });
  }

  profile.searchSources.forEach((source) => {
    sources.push({
      id: source.id,
      label: source.label,
      mode: "launch",
      status: "launch",
      note: source.description,
    });
  });

  const jobs = dedupeJobs(liveJobs)
    .map((job) => scoreJob(job, profile))
    .filter((job) => !job.isBlockedByTitle && job.matchScore >= profile.minimumMatchScore)
    .sort(sortJobs)
    .slice(0, JOBS_LIMIT);

  const servedJobs = jobs.length ? jobs : diskCachedJobs;
  const servedFromCache = !jobs.length && diskCachedJobs.length > 0;

  if (jobs.length) {
    diskCache = {
      cachedAt: new Date().toISOString(),
      jobs,
    };
    saveDiskCache(diskCache);
  }

  if (servedFromCache) {
    sources.push({
      id: "disk-cache",
      label: "Saved radar cache",
      mode: "live",
      status: "live",
      note: `Using ${diskCachedJobs.length} last successful matches from ${diskCache.cachedAt}.`,
    });
  }

  const payload = {
    profile: buildPublicProfile(profile),
    meta: {
      fetchedAt: new Date().toISOString(),
      autoRefreshMs: AUTO_REFRESH_MS,
      cacheTtlMs: CACHE_TTL_MS,
      liveProviderLabels,
      servedFromCache,
      cachedAt: diskCache?.cachedAt || null,
      note: buildDashboardNote(liveProviderLabels, servedJobs.length, servedFromCache, diskCache?.cachedAt),
    },
    sources,
    jobs: servedJobs,
  };

  jobsCache = {
    expiresAt: now + CACHE_TTL_MS,
    payload,
  };

  return payload;
}

function buildPublicProfile(input) {
  return {
    name: input.name,
    headline: input.headline,
    location: input.location,
    searchLocation: input.searchLocation,
    summary: input.summary,
    skills: input.skills,
    targetRoles: input.targetRoles,
    searchSources: input.searchSources,
  };
}

function buildDashboardNote(liveProviderLabels, jobCount, servedFromCache = false, cachedAt = null) {
  if (servedFromCache) {
    return `Live refresh did not produce fresh matches, so the dashboard is showing the last successful radar snapshot from ${cachedAt || "an earlier run"}.`;
  }

  if (!liveProviderLabels.length) {
    return "Quick-launch job boards are ready. Connect an API source to deepen live coverage.";
  }

  if (!jobCount) {
    return `Live refresh ran successfully across ${liveProviderLabels.join(", ")}, but no jobs cleared the CV fit threshold on this pass.`;
  }

  return `Live jobs are coming from ${liveProviderLabels.join(", ")}. Results are scored for analyst role fit, location fit, and resume overlap.`;
}

function buildLiveQueryPlans(candidateProfile) {
  const plans = Array.isArray(candidateProfile.liveQueryVariants) && candidateProfile.liveQueryVariants.length
    ? candidateProfile.liveQueryVariants
    : candidateProfile.targetRoles
        .filter((role) => candidateProfile.liveQueries.includes(role.query))
        .map((role) => ({ roleId: role.id, query: role.query, pages: 1 }));

  return plans
    .map((plan) => {
      const role = candidateProfile.targetRoles.find((entry) => entry.id === plan.roleId);
      if (!role) return null;
      return {
        role,
        query: plan.query,
        pages: Math.max(1, Number(plan.pages || 1)),
      };
    })
    .filter(Boolean);
}

async function fetchLinkedInGuestJobs(queryPlans) {
  const jobs = [];

  for (const plan of queryPlans) {
    for (let pageIndex = 0; pageIndex < plan.pages; pageIndex += 1) {
      const start = pageIndex * 25;
      const url = buildLinkedInGuestApiUrl(plan.query, profile.searchLocation, start);
      const html = await fetchText(url, {
        headers: {
          "accept-language": "en-IE,en;q=0.9",
          "user-agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0 Safari/537.36",
        },
      });

      const cards = parseLinkedInGuestCards(html, plan.role, plan.query);
      jobs.push(...cards);

      if (cards.length < 10) {
        break;
      }
    }
  }

  return jobs;
}

function parseLinkedInGuestCards(html, role, query = role.query) {
  const cardMatches = html.match(/<li>\s*<div class="base-card[\s\S]*?<\/li>/g) || [];

  return cardMatches
    .map((card) => {
      const href = extractMatch(card, /<a class="base-card__full-link[^"]*" href="([^"]+)"/i);
      const title = cleanText(extractMatch(card, /<h3 class="base-search-card__title">\s*([\s\S]*?)<\/h3>/i));
      const company = cleanText(
        extractMatch(card, /<h4 class="base-search-card__subtitle">[\s\S]*?<a[^>]*>\s*([\s\S]*?)\s*<\/a>/i)
      );
      const location = cleanText(
        extractMatch(card, /<span class="job-search-card__location">\s*([\s\S]*?)\s*<\/span>/i)
      );
      const postedAt = extractMatch(card, /<time[^>]*datetime="([^"]+)"/i);
      const postedRelative = cleanText(
        extractMatch(card, /<time[^>]*>\s*([\s\S]*?)\s*<\/time>/i, "Recently posted")
      );

      if (!href || !title) return null;

      return {
        id: `linkedin-${hashString(`${stripQuery(href)}-${role.id}`)}`,
        title,
        company: company || "LinkedIn employer",
        location: location || profile.location,
        description: "",
        salary: "",
        postedAt: postedAt || "",
        postedRelative: postedRelative || "Recently posted",
        applyUrl: stripQuery(decodeHtmlEntities(href)),
        searchUrl: buildSearchUrl(
          "https://www.linkedin.com/jobs/search/?keywords={query}&location={location}",
          query,
          role.slug,
          profile.searchLocation
        ),
        sourceId: "linkedin-guest",
        sourceLabel: "LinkedIn live match",
        sourceNote: `Matched from LinkedIn's paginated guest search for "${query}".`,
        queryRoleId: role.id,
        rawScoreBase: role.weight,
      };
    })
    .filter(Boolean);
}

async function fetchAdzunaJobs(roleQueries) {
  const jobs = [];

  for (const role of roleQueries) {
    const params = new URLSearchParams({
      app_id: process.env.ADZUNA_APP_ID,
      app_key: process.env.ADZUNA_APP_KEY,
      "content-type": "application/json",
      results_per_page: "12",
      what: role.query,
      where: profile.searchLocation,
      full_time: "1",
      permanent: "1",
      sort_by: "date",
    });

    const endpoint = `https://api.adzuna.com/v1/api/jobs/ie/search/1?${params.toString()}`;
    const payload = await fetchJson(endpoint);

    for (const item of payload.results || []) {
      jobs.push({
        id: `adzuna-${item.id}`,
        title: item.title || role.label,
        company: item.company?.display_name || "Unknown company",
        location: item.location?.display_name || profile.location,
        description: item.description || "",
        salary: formatSalary(item.salary_min, item.salary_max),
        postedAt: item.created || "",
        postedRelative: item.created ? formatRelativeTime(item.created) : "Recently posted",
        applyUrl: item.redirect_url,
        searchUrl: buildSearchUrl(
          "https://www.linkedin.com/jobs/search/?keywords={query}&location={location}",
          role.query,
          role.slug,
          profile.searchLocation
        ),
        sourceId: "adzuna",
        sourceLabel: "Adzuna live match",
        sourceNote: "Official Adzuna API result. Review Adzuna branding requirements if you enable this feed publicly.",
        queryRoleId: role.id,
        rawScoreBase: role.weight,
      });
    }
  }

  return jobs;
}

function scoreJob(job, candidateProfile) {
  const haystack = normalizeText(
    [job.title, job.company, job.location, job.description].join(" ")
  );
  const normalizedTitle = normalizeText(job.title);
  const matchedRoleIds = [];
  const matchedTerms = [];
  let roleFit = job.rawScoreBase || 0.55;

  for (const role of candidateProfile.targetRoles) {
    const roleNeedle = normalizeText(role.query);
    if (haystack.includes(roleNeedle)) {
      matchedRoleIds.push(role.id);
      matchedTerms.push(role.label);
      roleFit = Math.max(roleFit, role.weight);
      continue;
    }

    const tokens = roleNeedle.split(" ").filter(Boolean);
    const hitCount = tokens.filter((token) => haystack.includes(token)).length;
    const requiredHits = tokens.length <= 2 ? tokens.length : Math.ceil(tokens.length / 2);
    if (tokens.length && hitCount >= requiredHits) {
      matchedRoleIds.push(role.id);
      matchedTerms.push(role.label);
      roleFit = Math.max(roleFit, Math.max(0.58, role.weight - 0.1));
    }
  }

  const matchedSkills = uniqueValues(candidateProfile.skills.filter((skill) =>
    haystack.includes(normalizeText(skill))
  ));
  const matchedContext = uniqueValues(candidateProfile.contextKeywords.filter((term) =>
    haystack.includes(normalizeText(term))
  ));
  const locationMatches = candidateProfile.preferredLocations.filter((location) =>
    haystack.includes(normalizeText(location))
  );
  const isBlockedByTitle = candidateProfile.blockedTitleTerms.some((term) =>
    normalizedTitle.includes(normalizeText(term))
  );

  let score =
    0.22 +
    roleFit * 0.48 +
    Math.min(matchedSkills.length, 4) * 0.05 +
    Math.min(matchedContext.length, 4) * 0.035 +
    Math.min(locationMatches.length, 2) * 0.07;

  if (isBlockedByTitle) {
    score -= 0.42;
  }

  if (/\b8\+\b|\b10\+\b|\b12\+\b/.test(haystack)) {
    score -= 0.18;
  }

  if (/contract/i.test(job.title) || /day rate/i.test(haystack)) {
    score -= 0.04;
  }

  score = clamp(score, 0, 0.99);

  const matchReasons = [];
  if (matchedTerms.length) {
    matchReasons.push(`${matchedTerms[0]} pathway`);
  }
  if (matchedSkills.length) {
    matchReasons.push(matchedSkills.slice(0, 2).join(" and "));
  }
  if (locationMatches.length) {
    matchReasons.push(locationMatches.slice(0, 2).join(" / ") + " fit");
  }
  if (!matchReasons.length) {
    matchReasons.push("Analyst title overlap");
  }

  return {
    ...job,
    isBlockedByTitle,
    matchScore: Math.round(score * 100),
    matchedRoleIds: uniqueValues(matchedRoleIds.length ? matchedRoleIds : [job.queryRoleId]),
    matchReasons: uniqueValues(matchReasons),
    summary: buildSummary(job, matchedSkills, matchedContext),
  };
}

function buildSummary(job, matchedSkills, matchedContext) {
  if (job.description) {
    return truncate(cleanText(job.description), 220);
  }

  const overlapBits = uniqueValues([...matchedSkills, ...matchedContext]).slice(0, 3);
  if (overlapBits.length) {
    return `This listing overlaps with ${overlapBits.join(", ")} and was pulled into the radar because its title and location align with the CV.`;
  }

  return "This role aligned on title and location, so it has been surfaced as a fast-apply match for the current CV profile.";
}

function sortJobs(left, right) {
  if (right.matchScore !== left.matchScore) {
    return right.matchScore - left.matchScore;
  }

  return new Date(right.postedAt || 0).getTime() - new Date(left.postedAt || 0).getTime();
}

function dedupeJobs(items) {
  const seen = new Map();

  for (const item of items) {
    const key = normalizeText([item.title, item.company, item.location].join("|"));
    const existing = seen.get(key);

    if (!existing || sortJobs(item, existing) < 0) {
      seen.set(key, item);
    }
  }

  return [...seen.values()];
}

async function serveStaticFile(requestPath, response) {
  const safePath = requestPath === "/" ? "/index.html" : requestPath;
  const relativePath = safePath.replace(/^\/+/, "");
  const filePath = path.join(rootDir, path.normalize(relativePath));

  if (!filePath.startsWith(rootDir)) {
    return sendText(response, 403, "Forbidden");
  }

  try {
    const file = await fsp.readFile(filePath);
    const type = mimeTypes[path.extname(filePath).toLowerCase()] || "application/octet-stream";
    response.writeHead(200, {
      "content-type": type,
      "cache-control": "no-store",
    });
    response.end(file);
  } catch (error) {
    if (error.code === "ENOENT") {
      return sendText(response, 404, "Not found");
    }

    throw error;
  }
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(payload, null, 2));
}

function sendText(response, statusCode, text) {
  response.writeHead(statusCode, {
    "content-type": "text/plain; charset=utf-8",
  });
  response.end(text);
}

function buildSearchUrl(template, query, slug, location) {
  return template
    .replaceAll("{query}", encodeURIComponent(query))
    .replaceAll("{slug}", encodeURIComponent(slug))
    .replaceAll("{location}", encodeURIComponent(location));
}

function buildLinkedInGuestApiUrl(query, location, start) {
  const params = new URLSearchParams({
    keywords: query,
    location,
    sortBy: "DD",
    f_TPR: "r2592000",
    start: String(start),
  });

  return `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?${params.toString()}`;
}

async function fetchText(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} for ${url}`);
    }

    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchJson(url, options = {}) {
  const text = await fetchText(url, options);
  return JSON.parse(text);
}

function extractMatch(text, pattern, fallback = "") {
  const match = text.match(pattern);
  return match ? decodeHtmlEntities(match[1]) : fallback;
}

function cleanText(value) {
  return decodeHtmlEntities(
    String(value)
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

function decodeHtmlEntities(value) {
  return String(value)
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

function formatSalary(min, max) {
  if (!min && !max) return "";

  const formatter = new Intl.NumberFormat("en-IE", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: 0,
  });

  if (min && max) {
    return `${formatter.format(min)} - ${formatter.format(max)}`;
  }

  return formatter.format(min || max);
}

function formatRelativeTime(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "Recently posted";

  const diffMs = date.getTime() - Date.now();
  const diffHours = Math.round(diffMs / (1000 * 60 * 60));

  const formatter = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  if (Math.abs(diffHours) < 24) {
    return formatter.format(diffHours, "hour");
  }

  const diffDays = Math.round(diffHours / 24);
  return formatter.format(diffDays, "day");
}

function stripQuery(url) {
  return String(url).split("?")[0];
}

function normalizeText(value) {
  return String(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s/+-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function truncate(value, length) {
  if (value.length <= length) return value;
  return `${value.slice(0, length - 1).trim()}...`;
}

function uniqueValues(values) {
  return [...new Set(values)];
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function hashString(value) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash << 5) - hash + value.charCodeAt(index);
    hash |= 0;
  }
  return Math.abs(hash).toString(16);
}

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;

  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) continue;

    const key = trimmed.slice(0, separatorIndex).trim();
    const value = trimmed.slice(separatorIndex + 1).trim().replace(/^"(.*)"$/, "$1");

    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function loadDiskCache() {
  try {
    if (!fs.existsSync(jobsCachePath)) {
      return { cachedAt: null, jobs: [] };
    }

    const raw = fs.readFileSync(jobsCachePath, "utf8");
    const parsed = JSON.parse(raw);
    return {
      cachedAt: parsed.cachedAt || null,
      jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
    };
  } catch (error) {
    console.warn("Could not load jobs cache:", error.message);
    return { cachedAt: null, jobs: [] };
  }
}

function saveDiskCache(payload) {
  try {
    fs.writeFileSync(jobsCachePath, JSON.stringify(payload, null, 2), "utf8");
  } catch (error) {
    console.warn("Could not save jobs cache:", error.message);
  }
}
