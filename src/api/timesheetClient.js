// src/api/timesheetClient.js
import { clearStoredSession, saveReturnTo, setStoredSession } from "@/utils/auth";

const BASE = (import.meta.env.VITE_API_BASE || "").replace(/\/+$/, "");

let authNavigateHandler = null;

export function setAuthNavigateHandler(handler) {
  authNavigateHandler = handler;
}

function getAccessToken() {
  const token = localStorage.getItem("ts_token");
  if (token) return token;
  
  const cookie = document.cookie.split('; ').find(row => row.startsWith('access_token='));
  return cookie ? cookie.split('=')[1] : "";
}

async function fetchJson(path, { method = "GET", headers = {}, body, signal } = {}) {
  const url = path.startsWith("http") ? path : `${BASE}${path}`;
  
  const token = getAccessToken();

  const options = {
    method,
    credentials: "include",
    headers: {
      ...(body != null && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...(token ? { "Authorization": `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body == null || body instanceof FormData ? body : JSON.stringify(body),
    signal,
  };

  try {
    const resp = await fetch(url, options);

    if (!resp.ok) {
      if (resp.status === 401) {
        console.warn("Unauthorized: Session likely expired.");
        const currentPath = typeof window !== "undefined" ? window.location.pathname : "";
        if (!currentPath.startsWith("/construction-details")) {
          saveReturnTo(currentPath + window.location.search);
          clearStoredSession();
          window.dispatchEvent(new CustomEvent("timesheet:session-expired", { detail: { path: currentPath } }));
          if (!currentPath.startsWith("/login")) {
            if (authNavigateHandler) {
              authNavigateHandler("/login");
            } else {
              window.location.replace("/login");
            }
          }
        }
      }
      const text = await resp.text();
      const err = new Error(`HTTP ${resp.status}: ${text}`);
      err.status = resp.status;
      throw err;
    }

    const ct = resp.headers.get("content-type") || "";
    if (ct.includes("application/json")) return await resp.json();
    return await resp.text();
  } catch (err) {
    console.error(`Fetch failure for ${path}:`, err);
    throw err;
  }
}

const auth = {
  async me() {
    const data = await fetchJson("/me");
    if (data && typeof data === "object") {
      setStoredSession(data);
    }
    return data;
  },
  async updateMyUserData(payload) {
    const data = await fetchJson("/me", { method: "PUT", body: payload });
    if (data && typeof data === "object") {
      setStoredSession(data);
    }
    return data;
  },
  loginWithRedirect(returnTo, action = "login") {
    const rt = encodeURIComponent(returnTo || window.location.href);
    window.location.assign(`${BASE}/auth/google/login?returnTo=${rt}&action=${action}`);
  },
  async logout() {
    try { await fetchJson("/auth/logout", { method: "POST" }); } catch {}
    clearStoredSession();
    if (authNavigateHandler) {
      authNavigateHandler("/login");
    } else {
      window.location.replace("/login");
    }
  },
};

function mkEntity(path) {
  const base = path.replace(/\/+$/, "");
  return {
    async list(sort) {
      const qs = sort ? `?sort=${encodeURIComponent(sort)}` : "";
      return fetchJson(`${base}${qs}`);
    },
    async filter(query = {}, sort) {
      const params = new URLSearchParams();
      Object.entries(query).forEach(([k, v]) => {
        if (v !== undefined && v !== null) params.append(k, String(v));
      });
      if (sort) params.set("sort", sort);
      const qs = params.toString() ? `?${params.toString()}` : "";
      return fetchJson(`${base}${qs}`);
    },
    async get(id) {
      return fetchJson(`${base}/${encodeURIComponent(id)}`);
    },
    async create(data) {
      return fetchJson(base, { method: "POST", body: data });
    },
    async update(id, data) {
      return fetchJson(`${base}/${encodeURIComponent(id)}`, { method: "PUT", body: data });
    },
    async remove(id) {
      return fetchJson(`${base}/${encodeURIComponent(id)}`, { method: "DELETE" });
    },
  };
}

export const client = {
  baseUrl: BASE,
  fetchJson,
  auth,
  entities: {
    Project: {
      ...mkEntity("/projects"),
      async archive(id) { return fetchJson(`/projects/${encodeURIComponent(id)}/archive`, { method: "POST" }); },
      async restore(id) { return fetchJson(`/projects/${encodeURIComponent(id)}/restore`, { method: "POST" }); },
    },
    TimeEntry: {
      ...mkEntity("/time-entries"),
      async delete(id) { return mkEntity("/time-entries").remove(id); },
    },
    Hotel: mkEntity("/hotels"),
    Notes: mkEntity("/notes"),
    Receipts: {
      async list(query = {}, sort = "created_at_desc") { return mkEntity("/receipts").filter(query, sort); },
      async upload({ file, receipt_date, notes }) {
        const fd = new FormData();
        fd.append("file", file);
        if (receipt_date) fd.append("receipt_date", receipt_date);
        if (notes != null) fd.append("notes", notes);
        return fetchJson("/receipts/upload", { method: "POST", body: fd });
      },
      // File URLs rely on the httpOnly access_token cookie; tokens never go in URLs
      fileUrl(id) {
        return `${BASE}/receipts/${encodeURIComponent(id)}/file`;
      },
      async remove(id) { return mkEntity("/receipts").remove(id); },
    },
    Trainings: {
      async list() { return fetchJson("/trainings"); },
      async upload({ file, name, expiry_date }) {
        const fd = new FormData();
        fd.append("file", file);
        fd.append("name", name);
        fd.append("expiry_date", expiry_date);
        return fetchJson("/trainings/upload", { method: "POST", body: fd });
      },
      fileUrl(id) {
        return `${BASE}/trainings/${encodeURIComponent(id)}/file?_t=${Date.now()}`;
      },
      downloadUrl(id) {
        return `${BASE}/trainings/${encodeURIComponent(id)}/download?_t=${Date.now()}`;
      },
      async update(id, data) {
        return fetchJson(`/trainings/${encodeURIComponent(id)}`, { method: "PATCH", body: data });
      },
      async remove(id) { return fetchJson(`/trainings/${encodeURIComponent(id)}`, { method: "DELETE" }); },
    },
    Holidays: {
      ...mkEntity("/holidays"),
      async removeByDate(dateStr) { return fetchJson(`/holidays/date/${encodeURIComponent(dateStr)}`, { method: "DELETE" }); }
    },
    ConstructionDetails: {
      async list(query = {}, sort = "default") {
        const params = new URLSearchParams();
        Object.entries(query).forEach(([k, v]) => {
          if (v !== undefined && v !== null && v !== "") params.append(k, String(v));
        });
        if (sort) params.set("sort_by", sort);
        const qs = params.toString() ? `?${params.toString()}` : "";
        return fetchJson(`/construction-details${qs}`);
      },
      async upload({ file, name, manufacturer, details, project_id, folder_path }) {
        const fd = new FormData();
        fd.append("file", file);
        fd.append("name", name);
        fd.append("manufacturer", manufacturer);
        if (details != null) fd.append("details", details);
        if (project_id != null && project_id !== "" && project_id !== "none") {
          fd.append("project_id", String(project_id));
        }
        if (folder_path != null && folder_path !== "") {
          fd.append("folder_path", String(folder_path));
        }
        return fetchJson("/construction-details/upload", { method: "POST", body: fd });
      },
      async batchUpload({ files, folderPaths, defaultManufacturer, projectId, details }) {
        const fd = new FormData();
        for (const f of files) {
          fd.append("files", f);
        }
        if (folderPaths) {
          fd.append("folder_paths_json", JSON.stringify(folderPaths));
        }
        if (defaultManufacturer) {
          fd.append("default_manufacturer", defaultManufacturer);
        }
        if (projectId != null && projectId !== "" && projectId !== "none") {
          fd.append("project_id", String(projectId));
        }
        if (details) {
          fd.append("details", details);
        }
        return fetchJson("/construction-details/batch-upload", { method: "POST", body: fd });
      },
      async update(id, data) {
        return fetchJson(`/construction-details/${encodeURIComponent(id)}`, { method: "PATCH", body: data });
      },
      async remove(id) {
        return fetchJson(`/construction-details/${encodeURIComponent(id)}`, { method: "DELETE" });
      },
      async getManufacturers() {
        return fetchJson("/construction-details/manufacturers");
      },
      async getFolders(projectId) {
        const qs = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
        return fetchJson(`/construction-details/folders${qs}`);
      },
      async getProjectShares(projectId) {
        return fetchJson(`/construction-details/shares/project/${encodeURIComponent(projectId)}`);
      },
      async updateProjectShares(projectId, userIds) {
        return fetchJson(`/construction-details/shares/project/${encodeURIComponent(projectId)}`, {
          method: "POST",
          body: { user_ids: userIds },
        });
      },
      fileUrl(id) {
        return `${BASE}/construction-details/${encodeURIComponent(id)}/view?_t=${Date.now()}`;
      },
      downloadUrl(id) {
        return `${BASE}/construction-details/${encodeURIComponent(id)}/download?_t=${Date.now()}`;
      },
    },
  },
  earnings: {
    async forWeek(weekStart) {
      const qs = new URLSearchParams({ week_start: weekStart });
      return fetchJson(`/earnings/for-week?${qs.toString()}`);
    },
    async recalculate() { return fetchJson("/earnings/recalculate", { method: "POST" }); },
    async calculateWeek(payload) { return fetchJson("/earnings/calculate-week", { method: "POST", body: payload }); },
    async updateWeekWage(payload) { return fetchJson("/earnings/for-week", { method: "PATCH", body: payload }); },
  },
};

export default client;