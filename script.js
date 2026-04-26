const revealElements = document.querySelectorAll(".reveal");
const metricValues = document.querySelectorAll(".metric-value");
const navLinks = document.querySelectorAll(".nav a");
const sections = document.querySelectorAll("main section[id]");

const refreshButton = document.getElementById("refresh-jobs");
const jobsStatus = document.getElementById("jobs-status");
const jobsUpdated = document.getElementById("jobs-updated");
const jobsNote = document.getElementById("jobs-note");
const sourceList = document.getElementById("source-list");
const roleFilters = document.getElementById("role-filters");
const shortcutGrid = document.getElementById("shortcut-grid");
const jobList = document.getElementById("job-list");
const jobEmpty = document.getElementById("job-empty");
const jobsCount = document.getElementById("jobs-count");
const jobsHeading = document.getElementById("jobs-heading");
const profileSkills = document.getElementById("profile-skills");
const liveSourceCount = document.getElementById("live-source-count");
const targetRoleCount = document.getElementById("target-role-count");
const refreshInterval = document.getElementById("refresh-interval");

const state = {
  payload: null,
  activeRoleId: "all",
  autoRefreshHandle: null,
  loading: false,
};

document.getElementById("year").textContent = new Date().getFullYear();

const revealObserver = new IntersectionObserver(
  (entries, observer) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;

      entry.target.classList.add("is-visible");

      if (entry.target.classList.contains("metric-card")) {
        const value = entry.target.querySelector(".metric-value");
        if (value && !value.dataset.animated) {
          animateMetric(value);
        }
      }

      observer.unobserve(entry.target);
    });
  },
  { threshold: 0.18 }
);

revealElements.forEach((element) => revealObserver.observe(element));

const sectionObserver = new IntersectionObserver(
  (entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;

      navLinks.forEach((link) => {
        const isActive = link.getAttribute("href") === `#${entry.target.id}`;
        link.classList.toggle("active", isActive);
      });
    });
  },
  { threshold: 0.45, rootMargin: "-15% 0px -35% 0px" }
);

sections.forEach((section) => sectionObserver.observe(section));

bindTilt(document.querySelectorAll("[data-tilt]"));

refreshButton?.addEventListener("click", () => {
  loadJobs({ forceRefresh: true });
});

metricValues.forEach((metric) => {
  metric.textContent = `0${metric.dataset.suffix || ""}`;
});

renderLoadingCards();
loadJobs();

async function loadJobs({ forceRefresh = false } = {}) {
  if (state.loading) return;

  state.loading = true;
  refreshButton.disabled = true;
  setStatus(forceRefresh ? "Refreshing" : "Syncing", "loading");
  jobsUpdated.textContent = forceRefresh
    ? "Pulling the latest matching roles..."
    : "Booting the live radar...";

  try {
    const url = forceRefresh ? "/api/jobs?refresh=1" : "/api/jobs";
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
    });

    if (!response.ok) {
      throw new Error(`Request failed with status ${response.status}`);
    }

    state.payload = await response.json();
    renderDashboard();
    setStatus(state.payload.jobs.length ? "Live" : "Ready", "ready");
  } catch (error) {
    console.error(error);
    setStatus("Offline", "error");
    jobsNote.textContent =
      "The dashboard needs the local server running to fetch live roles. Use start-site.ps1 to launch it.";
    jobsUpdated.textContent = "Live feeds are currently unavailable.";

    if (!state.payload) {
      renderErrorCard();
      sourceList.innerHTML = "";
      roleFilters.innerHTML = "";
      shortcutGrid.innerHTML = "";
      jobsCount.textContent = "Live data is unavailable until the local server is running.";
      liveSourceCount.textContent = "Server needed";
      targetRoleCount.textContent = "Resume map unavailable";
    }
  } finally {
    state.loading = false;
    refreshButton.disabled = false;
  }
}

function renderDashboard() {
  const { profile, meta, sources, jobs } = state.payload;

  refreshInterval.textContent = Math.round(meta.autoRefreshMs / 60000);
  liveSourceCount.textContent = meta.liveProviderLabels.length
    ? `${meta.liveProviderLabels.length} live source${meta.liveProviderLabels.length === 1 ? "" : "s"}`
    : "Launch links ready";
  targetRoleCount.textContent = `${profile.targetRoles.length} role path${profile.targetRoles.length === 1 ? "" : "s"}`;
  jobsUpdated.textContent = `Last refreshed ${formatTimestamp(meta.fetchedAt)}`;
  jobsNote.textContent = meta.note;
  jobsCount.textContent = `${jobs.length} matched role${jobs.length === 1 ? "" : "s"} in the live radar`;

  profileSkills.innerHTML = profile.skills
    .slice(0, 10)
    .map((skill) => `<span>${escapeHtml(skill)}</span>`)
    .join("");

  renderSourceList(sources);
  renderRoleFilters(profile.targetRoles);
  renderShortcutLinks(profile);
  renderJobCards();
  scheduleAutoRefresh(meta.autoRefreshMs);
}

function renderSourceList(sources) {
  sourceList.innerHTML = sources
    .map((source) => {
      const statusClass = escapeHtml(source.status);
      const statusLabel =
        source.status === "disabled"
          ? "optional"
          : source.status === "launch"
          ? "launch"
          : source.status;

      return `<span class="source-chip ${statusClass}" title="${escapeAttribute(
        source.note || source.label
      )}">${escapeHtml(source.label)} · ${statusLabel}</span>`;
    })
    .join("");
}

function renderRoleFilters(targetRoles) {
  const filters = [
    { id: "all", label: "All matches", query: targetRoles[0]?.query || "business analyst" },
    ...targetRoles,
  ];

  roleFilters.innerHTML = filters
    .map((role) => {
      const activeClass = state.activeRoleId === role.id ? "active" : "";
      return `<button class="role-pill ${activeClass}" type="button" data-role-id="${escapeHtml(
        role.id
      )}">${escapeHtml(role.label)}</button>`;
    })
    .join("");

  roleFilters.querySelectorAll("[data-role-id]").forEach((button) => {
    button.addEventListener("click", () => {
      state.activeRoleId = button.dataset.roleId;
      renderRoleFilters(targetRoles);
      renderShortcutLinks(state.payload.profile);
      renderJobCards();
    });
  });
}

function renderShortcutLinks(profile) {
  const activeRole =
    profile.targetRoles.find((role) => role.id === state.activeRoleId) ||
    profile.targetRoles[0];

  const links = profile.searchSources.map((source) => ({
    ...source,
    url: buildSearchUrl(source.template, activeRole.query, activeRole.slug, profile.searchLocation),
  }));

  shortcutGrid.innerHTML = links
    .map(
      (link) => `
        <a class="shortcut-card" href="${escapeAttribute(link.url)}" target="_blank" rel="noreferrer">
          <span class="shortcut-label">${escapeHtml(link.modeLabel)}</span>
          <strong>${escapeHtml(link.label)}</strong>
          <span>${escapeHtml(link.description)}</span>
        </a>
      `
    )
    .join("");
}

function renderJobCards() {
  const payload = state.payload;
  if (!payload) return;

  const activeRole =
    payload.profile.targetRoles.find((role) => role.id === state.activeRoleId) ||
    payload.profile.targetRoles[0];

  const jobs =
    state.activeRoleId === "all"
      ? payload.jobs
      : payload.jobs.filter(
          (job) =>
            job.matchedRoleIds.includes(state.activeRoleId) ||
            job.queryRoleId === state.activeRoleId
        );

  jobsHeading.textContent =
    state.activeRoleId === "all"
      ? "Live roles aligned to the current CV profile"
      : `Live ${activeRole.label.toLowerCase()} matches`;
  jobsCount.textContent = `${jobs.length} role${jobs.length === 1 ? "" : "s"} shown for ${
    state.activeRoleId === "all" ? "all filters" : activeRole.label
  }`;

  if (!jobs.length) {
    jobList.innerHTML = "";
    jobEmpty.classList.remove("hidden");
    return;
  }

  jobEmpty.classList.add("hidden");

  jobList.innerHTML = jobs
    .map((job) => {
      const metaParts = [job.location, job.postedRelative, job.salary]
        .filter(Boolean)
        .map((part) => `<span>${escapeHtml(part)}</span>`)
        .join("");

      const tags = job.matchReasons
        .slice(0, 4)
        .map((reason) => `<span>${escapeHtml(reason)}</span>`)
        .join("");

      return `
        <article class="job-card is-visible" data-tilt>
          <div class="job-head">
            <div>
              <span class="job-source">${escapeHtml(job.sourceLabel)}</span>
              <h4 class="job-title">${escapeHtml(job.title)}</h4>
              <p class="job-company">${escapeHtml(job.company)}</p>
              <p class="job-subline">${escapeHtml(job.sourceNote)}</p>
            </div>

            <div class="job-score">
              <span>Match</span>
              <strong>${escapeHtml(String(job.matchScore))}%</strong>
            </div>
          </div>

          <div class="job-meta">${metaParts}</div>
          <p class="job-summary">${escapeHtml(job.summary)}</p>
          <div class="job-tags">${tags}</div>

          <div class="job-actions">
            <a class="button button-primary button-compact" href="${escapeAttribute(
              job.applyUrl
            )}" target="_blank" rel="noreferrer">
              Apply
            </a>
            <a class="job-link" href="${escapeAttribute(job.searchUrl)}" target="_blank" rel="noreferrer">
              Open board search
            </a>
          </div>
        </article>
      `;
    })
    .join("");

  bindTilt(jobList.querySelectorAll("[data-tilt]"));
}

function renderLoadingCards() {
  jobEmpty.classList.add("hidden");
  jobList.innerHTML = Array.from({ length: 3 })
    .map(
      () => `
        <article class="job-card skeleton">
          <div class="skeleton-line large"></div>
          <div class="skeleton-line medium" style="margin-top: 14px;"></div>
          <div class="skeleton-line short" style="margin-top: 22px;"></div>
          <div class="skeleton-line" style="margin-top: 18px;"></div>
          <div class="skeleton-line" style="margin-top: 10px;"></div>
        </article>
      `
    )
    .join("");
}

function renderErrorCard() {
  jobEmpty.classList.remove("hidden");
  jobList.innerHTML = "";
}

function scheduleAutoRefresh(autoRefreshMs) {
  if (state.autoRefreshHandle) {
    clearInterval(state.autoRefreshHandle);
  }

  state.autoRefreshHandle = setInterval(() => {
    loadJobs();
  }, autoRefreshMs);
}

function setStatus(label, type) {
  jobsStatus.textContent = label;
  jobsStatus.classList.remove("loading", "error", "ready");
  jobsStatus.classList.add(type);
}

function bindTilt(elements) {
  elements.forEach((card) => {
    if (card.dataset.tiltBound === "true") return;
    card.dataset.tiltBound = "true";

    card.addEventListener("pointermove", (event) => {
      const bounds = card.getBoundingClientRect();
      const x = (event.clientX - bounds.left) / bounds.width;
      const y = (event.clientY - bounds.top) / bounds.height;
      const rotateY = (x - 0.5) * 8;
      const rotateX = (0.5 - y) * 8;

      card.style.transform = `perspective(1200px) rotateX(${rotateX}deg) rotateY(${rotateY}deg) translateY(-2px)`;
    });

    card.addEventListener("pointerleave", () => {
      card.style.transform = "";
    });
  });
}

function animateMetric(element) {
  const target = Number(element.dataset.value || 0);
  const suffix = element.dataset.suffix || "";
  const duration = 1400;
  const start = performance.now();

  element.dataset.animated = "true";

  const updateValue = (timestamp) => {
    const progress = Math.min((timestamp - start) / duration, 1);
    const eased = 1 - Math.pow(1 - progress, 3);
    const current = Math.round(target * eased);

    element.textContent = `${current}${suffix}`;

    if (progress < 1) {
      requestAnimationFrame(updateValue);
    }
  };

  requestAnimationFrame(updateValue);
}

function buildSearchUrl(template, query, slug, location) {
  return template
    .replaceAll("{query}", encodeURIComponent(query))
    .replaceAll("{slug}", encodeURIComponent(slug))
    .replaceAll("{location}", encodeURIComponent(location));
}

function formatTimestamp(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "recently";

  return new Intl.DateTimeFormat("en-IE", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeAttribute(value) {
  return escapeHtml(value);
}
