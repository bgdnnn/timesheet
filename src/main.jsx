// src/main.jsx
import React from "react";
import ReactDOM from "react-dom/client";
import App from "@/App.jsx";
import "@/index.css";

// Keep API base available both via Vite and a global (for scripts)
if (!window.__API_BASE__) {
  window.__API_BASE__ =
    ((typeof import.meta !== "undefined" &&
      import.meta.env &&
      import.meta.env.VITE_API_BASE) ||
    "").replace(/\/+$/, "");
}

// Pull access_token from the URL fragment once after OAuth redirect
(function syncTokenFromHash() {
  const raw = window.location.hash || "";
  if (!raw.startsWith("#")) return;
  const params = new URLSearchParams(raw.slice(1));
  const token = params.get("access_token");
  if (token) {
    localStorage.setItem("access_token", token); // <— IMPORTANT: snake_case
    window.dispatchEvent(new Event("token-changed"));
    // Remove the hash so we don't repeat this on refresh
    window.history.replaceState(
      null,
      "",
      window.location.pathname + window.location.search
    );
  }
})();

// Offline support: the service worker (generated at build time, see
// vite-plugins/offlineShell.js) keeps a copy of the app on the device so the site
// opens with no signal and saved drawings can be viewed.
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js")
      .catch((err) => console.warn("[Offline] Service worker registration failed:", err));
    // Ask the browser not to evict saved drawings / the offline app under storage pressure
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }
  });
}

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
