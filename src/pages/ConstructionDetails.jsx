import React, { useEffect, useState, useMemo, useRef, useCallback } from "react";
import { useSearchParams, Link } from "react-router-dom";
import { createPortal } from "react-dom";
import { format } from "date-fns";
import { 
  HardHat, 
  Upload, 
  Trash2, 
  Eye, 
  Calendar, 
  Building2, 
  FileText, 
  Image as ImageIcon, 
  Download, 
  Plus, 
  Search, 
  ArrowUpDown, 
  RefreshCw, 
  X, 
  Edit, 
  FileCheck, 
  Layers, 
  ExternalLink,
  ChevronDown,
  ChevronRight,
  LayoutGrid,
  List,
  FolderKanban,
  CheckCircle2,
  CloudDownload,
  Wifi,
  WifiOff,
  Check,
  Loader2,
  Folder,
  FolderUp,
  FolderTree,
  Users,
  Shield,
  Smartphone,
  AlertTriangle,
  LogIn,
  MoreVertical,
  FolderInput,
  Pencil
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { ConstructionDetails as ConstructionDetailsApi, Project } from "@/api/entities";
import { useAuth } from "@/context/AuthContext";
import { 
  saveDetailOffline, 
  saveMultipleDetailsOffline, 
  removeDetailOffline, 
  getOfflineDetailIds, 
  getAllOfflineDetails, 
  getOfflineFile,
  removeMultipleDetailsOffline,
  updateOfflineMetadata,
  formatBytes
} from "@/utils/offlineStorage";
import { AnimatePresence, motion } from "framer-motion";
import { toast } from "sonner";
import DrawingViewerModal from "@/components/DrawingViewerModal";

const GlassCard = ({ children, className = "" }) => (
  <div className={`bg-white/10 backdrop-blur-xl border border-white/20 rounded-2xl shadow-lg p-6 ${className}`}>
    {children}
  </div>
);

const ModalOverlay = ({ children, onClose }) => (
  <motion.div
    initial={{ opacity: 0 }}
    animate={{ opacity: 1 }}
    exit={{ opacity: 0 }}
    className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-50 p-4"
    onClick={onClose}
  >
    {children}
  </motion.div>
);

const ModalContent = ({ children, onClose, className = "" }) => (
  <motion.div
    initial={{ scale: 0.95, opacity: 0, y: 15 }}
    animate={{ scale: 1, opacity: 1, y: 0 }}
    exit={{ scale: 0.95, opacity: 0, y: 15 }}
    transition={{ type: "spring", damping: 25, stiffness: 280 }}
    className={`bg-slate-900/95 backdrop-blur-2xl border border-white/20 rounded-2xl shadow-2xl p-6 text-white max-h-[90vh] overflow-y-auto ${className}`}
    onClick={(e) => e.stopPropagation()}
  >
    {children}
  </motion.div>
);

// ---- Folder "last used" ordering (saved on this device) ----
const FOLDER_USAGE_KEY = "timesheet_cd_folder_last_used";

function readFolderUsage() {
  try {
    const parsed = JSON.parse(localStorage.getItem(FOLDER_USAGE_KEY) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function markFolderUsed(folderKey) {
  if (!folderKey) return;
  try {
    const usage = readFolderUsage();
    usage[folderKey] = Date.now();
    localStorage.setItem(FOLDER_USAGE_KEY, JSON.stringify(usage));
  } catch {
    /* storage unavailable (private mode) — ordering just stays alphabetical */
  }
}

// Package title + subfolder name for a drawing (same rules as the folder tree)
function folderPartsForItem(item) {
  const rawPath = (item.folder_path || "").trim();
  if (rawPath) {
    const parts = rawPath.split("/").map((p) => p.trim()).filter(Boolean);
    if (parts.length > 1) return { rootTitle: parts[0], subfolderName: parts.slice(1).join(" / ") };
    if (parts.length === 1) return { rootTitle: parts[0], subfolderName: "Drawings" };
  }
  return { rootTitle: item.project_name || "General Specifications", subfolderName: "General Drawings" };
}

const folderKeyFor = (rootTitle, subName) => `${rootTitle}___${subName}`;

// Folder paths are stored per drawing as "Package/Sub/Sub2"
const normPath = (p) => (p || "").split("/").map((s) => s.trim()).filter(Boolean).join("/");
const joinPath = (...parts) => normPath(parts.filter(Boolean).join("/"));
const prettyPath = (p) => (p ? p.split("/").join(" › ") : "");
const firstSegment = (p) => normPath(p).split("/")[0] || "";

/**
 * New folder_path for a drawing when its folder is renamed or moved.
 * folder: descriptor from describeFolder(); op: {type:"rename", name} | {type:"move", dest}
 */
function newPathForItem(item, folder, op) {
  let path = normPath(item.folder_path);
  if (folder.kind === "loose") {
    // Drawings sitting directly in a package (or with no folder): they move as a group
    return op.type === "move" ? normPath(op.dest) : path;
  }
  if (folder.kind === "package" && !path) path = folder.base; // grouped by project name only
  if (!(path === folder.base || path.startsWith(folder.base + "/"))) return path;
  const rest = path.slice(folder.base.length); // "" or "/Sub/Sub2"
  const name = folder.parent ? folder.base.slice(folder.parent.length + 1) : folder.base;
  if (op.type === "rename") return normPath(joinPath(folder.parent, op.name) + rest);
  return normPath(joinPath(op.dest, name) + rest);
}

// ⋮ menu on a package / folder header. Rendered in a portal: the blurred cards
// (backdrop-filter) would otherwise clip it and trap its tap-outside overlay.
function FolderMenu({ folder, isOpen, onToggle, onClose, canManage, onUploadHere, onAction }) {
  const btnRef = useRef(null);
  const [pos, setPos] = useState(null);
  const itemCls =
    "w-full flex items-center gap-2.5 px-3.5 py-3 text-sm text-left text-gray-200 hover:bg-white/10 transition-colors";

  const toggle = () => {
    const r = btnRef.current?.getBoundingClientRect();
    if (r) {
      const menuH = canManage ? 230 : 90;
      const below = r.bottom + 6 + menuH <= window.innerHeight;
      setPos({
        right: Math.max(8, window.innerWidth - r.right),
        top: below ? r.bottom + 6 : undefined,
        bottom: below ? undefined : window.innerHeight - r.top + 6,
      });
    }
    onToggle();
  };

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <button
        ref={btnRef}
        type="button"
        onClick={toggle}
        title="Folder options"
        aria-label={`Options for ${folder.label}`}
        className={`h-8 w-8 flex items-center justify-center rounded-xl border transition-colors ${
          isOpen ? "bg-white/15 text-white border-white/25" : "bg-white/5 text-gray-300 border-white/10 hover:text-white hover:bg-white/10"
        }`}
      >
        <MoreVertical className="h-4 w-4" />
      </button>
      {isOpen && pos &&
        createPortal(
          <div onClick={(e) => e.stopPropagation()}>
            <div className="fixed inset-0 z-[60]" onClick={onClose} onTouchMove={onClose} />
            <div
              className="fixed z-[61] w-60 rounded-2xl bg-slate-900 border border-white/15 shadow-2xl overflow-hidden py-1"
              style={{ right: pos.right, top: pos.top, bottom: pos.bottom }}
            >
              <div className="px-3.5 pt-1.5 pb-2 text-[11px] font-semibold text-gray-400 truncate border-b border-white/10">
                {folder.label}
              </div>
              <button type="button" className={itemCls} onClick={() => onUploadHere(folder)}>
                <Upload className="h-4 w-4 text-sky-400" /> Upload here
              </button>
              {canManage && (
                <>
                  {folder.kind !== "loose" && (
                    <button type="button" className={itemCls} onClick={() => onAction("rename", folder)}>
                      <Pencil className="h-4 w-4 text-amber-300" /> Rename folder
                    </button>
                  )}
                  <button type="button" className={itemCls} onClick={() => onAction("move", folder)}>
                    <FolderInput className="h-4 w-4 text-teal-300" /> Move folder
                  </button>
                  <button
                    type="button"
                    className={`${itemCls} text-rose-300 hover:bg-rose-500/15`}
                    onClick={() => onAction("delete", folder)}
                  >
                    <Trash2 className="h-4 w-4 text-rose-400" /> Delete folder
                  </button>
                </>
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

// Native <select> listing existing folders (e.g. "Parliament details › Fs")
// v2 (2026-12-17): everyone starts again on the Folders view once; the old key kept people
// stuck on a flat view (Grid/Maker/...) picked by mistake from unlabeled icons.
const VIEW_MODE_KEY = "timesheet_cd_view_mode_v2";
const VIEW_MODES = ["by_folder", "by_project", "grouped", "grid", "list"];

function FolderDestinationSelect({ id, value, onChange, options, disabled, topLabel = "Top level (no folder)" }) {
  const opts = value && !options.includes(value) ? [value, ...options] : options;
  return (
    <select
      id={id}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      className="w-full bg-slate-800 border border-white/15 text-white rounded-xl h-11 px-3 focus:border-teal-400 outline-none"
    >
      <option value="">{topLabel}</option>
      {opts.map((p) => (
        <option key={p} value={p}>
          {"\u00A0\u00A0".repeat(p.split("/").length - 1)}{prettyPath(p)}
        </option>
      ))}
    </select>
  );
}

export default function ConstructionDetails() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";

  const [searchParams, setSearchParams] = useSearchParams();

  // Helper to read initial project from URL or persistent localStorage
  const getSavedProject = () => {
    const fromUrl = searchParams.get("project");
    if (fromUrl) return fromUrl;
    try {
      const saved = localStorage.getItem("timesheet_last_cd_project");
      if (saved) return saved;
    } catch (_) {}
    return "all";
  };

  // Helper to read initial view mode (defaults to 'by_folder' as requested)
  const getSavedViewMode = () => {
    try {
      const saved = localStorage.getItem(VIEW_MODE_KEY);
      if (VIEW_MODES.includes(saved)) return saved;
    } catch (_) {}
    return "by_folder";
  };

  const [details, setDetails] = useState([]);
  const [manufacturers, setManufacturers] = useState([]);
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  
  // Offline State
  const [offlineIds, setOfflineIds] = useState(new Set());
  const [isOnline, setIsOnline] = useState(typeof navigator !== "undefined" ? navigator.onLine : true);
  const [isBatchCaching, setIsBatchCaching] = useState(false);
  const [cacheProgress, setCacheProgress] = useState({ current: 0, total: 0 });

  // Modals
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [uploadMode, setUploadMode] = useState("single"); // "single" | "folder"
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [isUploading, setIsUploading] = useState(false);

  // Admin Sharing Modal
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [shareProjectId, setShareProjectId] = useState(null);
  const [shareUsers, setShareUsers] = useState([]);
  const [isLoadingShares, setIsLoadingShares] = useState(false);
  const [isSavingShares, setIsSavingShares] = useState(false);

  // In-App Drawing Viewer Modal (PDFs & Images)
  const [viewingDrawing, setViewingDrawing] = useState(null);
  const [isViewerOpen, setIsViewerOpen] = useState(false);
  
  // Search, Filter & Sort
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedManufacturer, setSelectedManufacturer] = useState("all");
  const [selectedProject, setSelectedProject] = useState(getSavedProject);
  const [selectedFolder, setSelectedFolder] = useState("all");
  const [fileTypeFilter, setFileTypeFilter] = useState("all"); // all, pdf, image
  const [sortField, setSortField] = useState("manufacturer_then_details");
  const [viewMode, setViewMode] = useState(getSavedViewMode); // by_folder (default), by_project, grouped, grid, list
  const [collapsedGroups, setCollapsedGroups] = useState({});
  const [expandedFolders, setExpandedFolders] = useState({});
  // Last-used times per folder; refreshed on load and when a drawing is closed
  // (not on every tap, so folders don't jump around under your finger)
  const [folderUsage, setFolderUsage] = useState(() => readFolderUsage());

  // Single Upload Form State
  const [uploadFile, setUploadFile] = useState(null);
  const [uploadName, setUploadName] = useState("");
  const [uploadManufacturer, setUploadManufacturer] = useState("");
  const [uploadProjectId, setUploadProjectId] = useState("");
  const [uploadDestFolder, setUploadDestFolder] = useState(""); // existing folder to save into
  const [uploadNewSubfolder, setUploadNewSubfolder] = useState(""); // optional new subfolder inside it
  const [uploadDetailsText, setUploadDetailsText] = useState("");
  const [filePreviewUrl, setFilePreviewUrl] = useState(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef(null);

  // Folder Upload Form State
  const [folderFiles, setFolderFiles] = useState([]);
  const [folderPathsMap, setFolderPathsMap] = useState({});
  const [folderSummary, setFolderSummary] = useState([]);
  const [folderProjectId, setFolderProjectId] = useState("");
  const [folderDestFolder, setFolderDestFolder] = useState(""); // put the picked folder inside this one
  const folderInputRef = useRef(null);

  // Folder actions (rename / move / delete a whole folder)
  const [openFolderMenu, setOpenFolderMenu] = useState(null); // key of the folder whose ⋮ menu is open
  const [folderAction, setFolderAction] = useState(null); // { type: "rename"|"move"|"delete", folder }
  const [folderActionName, setFolderActionName] = useState("");
  const [folderActionDest, setFolderActionDest] = useState("");
  const [folderActionNewPackage, setFolderActionNewPackage] = useState("");
  const [folderActionProject, setFolderActionProject] = useState("keep");
  const [folderActionProgress, setFolderActionProgress] = useState(null); // { done, total }

  // Granular Upload Progress State
  const [uploadProgress, setUploadProgress] = useState({
    active: false,
    current: 0,
    total: 0,
    percent: 0,
    currentFileName: "",
    loadedBytes: 0,
    totalBytes: 0,
    successCount: 0,
    failedCount: 0,
    errorFiles: [],
    statusText: "",
    isPaused: false,
  });

  // Edit Form State
  const [editName, setEditName] = useState("");
  const [editManufacturer, setEditManufacturer] = useState("");
  const [editProjectId, setEditProjectId] = useState("");
  const [editFolderPath, setEditFolderPath] = useState("");
  const [editDetailsText, setEditDetailsText] = useState("");

  const popularManufacturers = [
    "Kingspan",
    "Catnic",
    "Celotex",
    "Knauf",
    "Rockwool",
    "British Gypsum",
    "Marley",
    "Sika",
    "Isover",
    "Wienerberger",
    "Ibstock",
    "Ancon",
    "Visqueen",
    "Schöck",
    "Velux",
    "Promat"
  ];

  // Refresh offline cached IDs
  const refreshOfflineIds = useCallback(async () => {
    try {
      const ids = await getOfflineDetailIds();
      setOfflineIds(ids);
    } catch (err) {
      console.error("Could not load offline IDs:", err);
    }
  }, []);

  // Online / Offline network listeners
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      toast.success("Network connection restored", { icon: <Wifi className="h-4 w-4 text-emerald-400" /> });
      fetchDetails();
    };
    const handleOffline = () => {
      setIsOnline(false);
      toast.info("Offline mode active: Cached details remain fully viewable", { icon: <WifiOff className="h-4 w-4 text-amber-400" /> });
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  // Sync selectedProject with URL search params and persist to localStorage
  useEffect(() => {
    const p = searchParams.get("project");
    if (p && p !== selectedProject) {
      setSelectedProject(p);
      try {
        localStorage.setItem("timesheet_last_cd_project", p);
      } catch (_) {}
    } else if (!p && selectedProject && selectedProject !== "all") {
      setSearchParams({ project: selectedProject });
    }
  }, [searchParams]);

  const handleSelectProjectFilter = (pId) => {
    setSelectedProject(pId);
    try {
      localStorage.setItem("timesheet_last_cd_project", pId);
    } catch (_) {}
    if (pId === "all") {
      searchParams.delete("project");
      setSearchParams(searchParams);
    } else {
      setSearchParams({ project: pId });
    }
  };

  const handleSetViewMode = (mode) => {
    setViewMode(mode);
    try {
      localStorage.setItem(VIEW_MODE_KEY, mode);
    } catch (_) {}
  };

  const toggleFolder = (folderKey) => {
    if (!expandedFolders[folderKey]) markFolderUsed(folderKey);
    setExpandedFolders((prev) => ({
      ...prev,
      [folderKey]: !prev[folderKey],
    }));
  };

  const handleExpandAllFolders = () => {
    const all = {};
    const walk = (entries) =>
      entries.forEach(([key, node]) => {
        all[key] = true;
        walk(node.childEntries);
      });
    groupedFolderTree.forEach(([, rootData]) => walk(rootData.childEntries));
    setExpandedFolders(all);
  };

  const handleCollapseAllFolders = () => {
    setExpandedFolders({});
  };

  const applyOfflineDetails = (cached) => {
    setDetails(cached || []);
    const mSet = new Set((cached || []).map((c) => c.manufacturer).filter(Boolean));
    setManufacturers(Array.from(mSet));

    const pMap = new Map();
    (cached || []).forEach((c) => {
      if (c.project_id && c.project_name && !pMap.has(c.project_id)) {
        pMap.set(c.project_id, { id: c.project_id, name: c.project_name });
      }
    });
    setProjects(Array.from(pMap.values()));
  };

  const fetchDetails = async () => {
    setLoading(true);
    try {
      let loadedFromNetwork = false;
      let showingOffline = false;

      // Show drawings saved on this device straight away (weak site signal must not
      // leave the list on a spinner); the server list replaces them when it arrives.
      if (navigator.onLine && user) {
        const cachedFirst = await getAllOfflineDetails().catch(() => []);
        if (cachedFirst && cachedFirst.length > 0) {
          applyOfflineDetails(cachedFirst);
          showingOffline = true;
          setLoading(false);
        }
      }

      // Only attempt network API calls if online AND user is logged in
      if (navigator.onLine && user) {
        try {
          const NETWORK_TIMEOUT_MS = 10000;
          const [detailsData, mList, projectsData] = await Promise.race([
            Promise.all([
              ConstructionDetailsApi.list(),
              ConstructionDetailsApi.getManufacturers().catch(() => []),
              Project.filter({ archived: null }).catch(() => [])
            ]),
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error("Server did not answer in time")), NETWORK_TIMEOUT_MS)
            ),
          ]);
          setDetails(detailsData || []);
          setManufacturers(mList || []);
          setProjects(projectsData || []);
          loadedFromNetwork = true;

          // Background refresh: re-download offline copies that differ from the server's
          // current file (e.g. drawings repaired on the server after they were saved offline).
          getAllOfflineDetails()
            .then((cachedList) => {
              const byId = new Map((detailsData || []).map((d) => [d.id, d]));
              const stale = (cachedList || []).filter((c) => {
                const fresh = byId.get(c.id);
                return fresh && fresh.size_bytes > 0 && c.cached_size_bytes !== fresh.size_bytes;
              });
              return stale.reduce(
                (p, c) => p.then(() =>
                  saveDetailOffline(byId.get(c.id), ConstructionDetailsApi.fileUrl(c.id)).catch((e) =>
                    console.debug("Offline refresh skipped for", c.id, e)
                  )
                ),
                Promise.resolve()
              );
            })
            .catch((e) => console.debug("Offline refresh check failed:", e));
        } catch (netErr) {
          console.warn("Online details fetch failed (falling back to offline storage):", netErr);
        }
      }

      // If not logged in, offline, or network fetch failed: load from offline storage
      if (!loadedFromNetwork && !showingOffline) {
        applyOfflineDetails(await getAllOfflineDetails());
      }

      await refreshOfflineIds();
    } catch (err) {
      console.error("Failed to load construction details:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDetails();
    refreshOfflineIds();
  }, [user]);

  // Handle preview URL cleanup for upload file
  useEffect(() => {
    if (!uploadFile) {
      setFilePreviewUrl(null);
      return;
    }
    if (uploadFile.type.startsWith("image/")) {
      const url = URL.createObjectURL(uploadFile);
      setFilePreviewUrl(url);
      return () => URL.revokeObjectURL(url);
    } else {
      setFilePreviewUrl(null);
    }
  }, [uploadFile]);

  const handleFileSelect = (file) => {
    if (!file) return;
    setUploadFile(file);
    if (!uploadName) {
      const cleanName = file.name.replace(/\.[^/.]+$/, "").replace(/[_-]/g, " ");
      const formattedName = cleanName
        .split(" ")
        .map(w => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
      setUploadName(formattedName);
    }
  };

  // Handle folder selection with webkitdirectory (PDF drawings only)
  const handleFolderSelect = (e) => {
    const rawFiles = Array.from(e.target.files || []);
    if (!rawFiles.length) return;

    // Filter strictly to PDF drawings
    const files = rawFiles.filter((f) => f.name.toLowerCase().endsWith(".pdf"));
    if (!files.length) {
      toast.error("No PDF drawing files found in the selected folder. Please choose a folder containing .pdf drawings.");
      return;
    }

    const skippedCount = rawFiles.length - files.length;
    if (skippedCount > 0) {
      toast.info(`Found ${files.length} PDF drawings (ignored ${skippedCount} non-PDF files).`);
    }

    setFolderFiles(files);

    const pathMap = {};
    const folderCounts = {};

    files.forEach((file) => {
      const relPath = file.webkitRelativePath || file.name;
      const normalized = relPath.replace(/\\/g, "/");
      const parts = normalized.split("/");
      if (parts.length > 1) {
        const folder = parts.slice(0, -1).join("/");
        pathMap[file.name] = folder;
        folderCounts[folder] = (folderCounts[folder] || 0) + 1;
      } else {
        pathMap[file.name] = "";
        folderCounts["Root"] = (folderCounts["Root"] || 0) + 1;
      }
    });

    setFolderPathsMap(pathMap);
    setFolderSummary(Object.entries(folderCounts).map(([folder, count]) => ({ folder, count })));
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileSelect(e.dataTransfer.files[0]);
    }
  };

  const handleOpenUploadModal = (prefillProjectId = null) => {
    const targetProj = prefillProjectId || (selectedProject !== "all" && selectedProject !== "none" ? selectedProject : "");
    setUploadProjectId(targetProj);
    setFolderProjectId(targetProj);
    setUploadDestFolder("");
    setUploadNewSubfolder("");
    setFolderDestFolder("");
    setUploadMode("single");
    setIsUploadModalOpen(true);
  };

  const handleUploadSubmit = async (e) => {
    e.preventDefault();
    if (!uploadFile) {
      toast.error("Please select a file to upload");
      return;
    }
    if (!uploadName.trim()) {
      toast.error("Please enter a name for this detail");
      return;
    }
    if (!uploadManufacturer.trim()) {
      toast.error("Please enter or select a manufacturer");
      return;
    }

    setIsUploading(true);
    const toastId = toast.loading("Uploading construction detail...");

    try {
      const created = await ConstructionDetailsApi.upload({
        file: uploadFile,
        name: uploadName.trim(),
        manufacturer: uploadManufacturer.trim(),
        folder_path: joinPath(uploadDestFolder, uploadNewSubfolder) || undefined,
        details: uploadDetailsText.trim() || undefined,
        project_id: uploadProjectId ? Number(uploadProjectId) : undefined,
      });

      // Auto-cache uploaded detail for immediate offline availability
      try {
        await saveDetailOffline(created, ConstructionDetailsApi.fileUrl(created.id));
        await refreshOfflineIds();
      } catch (cacheErr) {
        console.warn("Could not pre-cache uploaded detail:", cacheErr);
      }

      toast.success("Construction detail uploaded successfully!", { id: toastId });
      setIsUploadModalOpen(false);
      setUploadFile(null);
      setUploadName("");
      setUploadManufacturer("");
      setUploadDestFolder("");
      setUploadNewSubfolder("");
      setUploadProjectId("");
      setUploadDetailsText("");
      fetchDetails();
    } catch (err) {
      console.error("Upload failed:", err);
      toast.error("Failed to upload construction detail", { id: toastId });
    } finally {
      setIsUploading(false);
    }
  };

  // Granular Folder Upload Submission (file-by-file with live meter & auto-pause/resume on backgrounding)
  const handleFolderUploadSubmit = async (e, filesOverride = null) => {
    if (e && e.preventDefault) e.preventDefault();
    const filesToUpload = filesOverride || [...folderFiles];
    if (!filesToUpload.length) {
      toast.error("Please select a folder containing PDF drawings");
      return;
    }

    const totalFiles = filesToUpload.length;
    const totalBytes = filesToUpload.reduce((acc, f) => acc + (f.size || 0), 0);

    setIsUploading(true);
    setUploadProgress({
      active: true,
      current: 0,
      total: totalFiles,
      percent: 0,
      currentFileName: filesToUpload[0]?.name || "",
      loadedBytes: 0,
      totalBytes,
      successCount: 0,
      failedCount: 0,
      errorFiles: [],
      statusText: `Preparing to upload ${totalFiles} PDF drawings...`,
      isPaused: false,
    });

    // Request wakeLock so screen does not lock/sleep on mobile devices during upload
    let wakeLock = null;
    try {
      if ("wakeLock" in navigator && typeof navigator.wakeLock.request === "function") {
        wakeLock = await navigator.wakeLock.request("screen");
      }
    } catch (_) {}

    const uploadedDetails = [];
    const failedList = [];
    let processedBytes = 0;

    for (let i = 0; i < totalFiles; i++) {
      const file = filesToUpload[i];
      const relPath = file.webkitRelativePath || file.name;
      const normalized = relPath.replace(/\\/g, "/");
      const parts = normalized.split("/");
      const relFolder = parts.length > 1 ? parts.slice(0, -1).join("/") : (folderPathsMap[file.name] || "");
      // Nested inside the chosen destination folder (e.g. "Parliament details/<picked folder>")
      const folderPath = joinPath(folderDestFolder, relFolder);
      const topFolder = folderPath ? folderPath.split("/")[0] : "";
      const manufacturer = topFolder || "PDF Drawing";
      const rawName = file.name.replace(/\.[^/.]+$/, "");
      const cleanName = rawName.replace(/[_-]/g, " ").trim() || file.name;

      setUploadProgress((prev) => ({
        ...prev,
        current: i + 1,
        currentFileName: file.name,
        statusText: `Uploading drawing ${i + 1} of ${totalFiles} (${totalFiles - i} left)...`,
        isPaused: false,
      }));

      let success = false;
      let lastError = null;

      // Retry up to 3 times per file with auto-resume on app return if backgrounded
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          // If browser was switched/hidden, wait for user to switch back before firing request
          if (document.hidden) {
            setUploadProgress((prev) => ({ ...prev, isPaused: true, statusText: "App in background — resuming..." }));
            await new Promise((resolve) => {
              const onVisible = () => {
                if (!document.hidden) {
                  document.removeEventListener("visibilitychange", onVisible);
                  resolve();
                }
              };
              document.addEventListener("visibilitychange", onVisible);
              setTimeout(() => {
                document.removeEventListener("visibilitychange", onVisible);
                resolve();
              }, 45000);
            });
            setUploadProgress((prev) => ({ ...prev, isPaused: false }));
          }

          const created = await ConstructionDetailsApi.upload({
            file,
            name: cleanName,
            manufacturer,
            folder_path: folderPath || undefined,
            project_id: folderProjectId ? Number(folderProjectId) : undefined,
          });

          // Pre-cache immediately for offline access
          try {
            await saveDetailOffline(created, ConstructionDetailsApi.fileUrl(created.id));
          } catch (cacheErr) {
            console.warn("Could not cache file offline:", cacheErr);
          }

          uploadedDetails.push(created);
          success = true;
          break;
        } catch (err) {
          lastError = err;
          console.warn(`Upload attempt ${attempt} failed for ${file.name}:`, err);

          // If app was backgrounded during fetch failure, wait for foreground return
          if (document.hidden) {
            setUploadProgress((prev) => ({ ...prev, isPaused: true, statusText: "Waiting for app to return..." }));
            await new Promise((resolve) => {
              const onVisible = () => {
                if (!document.hidden) {
                  document.removeEventListener("visibilitychange", onVisible);
                  resolve();
                }
              };
              document.addEventListener("visibilitychange", onVisible);
              setTimeout(() => {
                document.removeEventListener("visibilitychange", onVisible);
                resolve();
              }, 45000);
            });
            setUploadProgress((prev) => ({ ...prev, isPaused: false }));
          } else if (attempt < 3) {
            // Short backoff before next attempt
            await new Promise((r) => setTimeout(r, 1200));
          }
        }
      }

      processedBytes += (file.size || 0);

      if (success) {
        setUploadProgress((prev) => ({
          ...prev,
          loadedBytes: processedBytes,
          percent: Math.min(100, Math.round(((i + 1) / totalFiles) * 100)),
          successCount: prev.successCount + 1,
        }));
      } else {
        failedList.push({ file, name: file.name, error: lastError?.message || "Upload failed" });
        setUploadProgress((prev) => ({
          ...prev,
          loadedBytes: processedBytes,
          percent: Math.min(100, Math.round(((i + 1) / totalFiles) * 100)),
          failedCount: prev.failedCount + 1,
          errorFiles: [...prev.errorFiles, { name: file.name, error: lastError?.message || "Upload failed" }],
        }));
      }
    }

    if (wakeLock) {
      try { await wakeLock.release(); } catch (_) {}
    }

    // Refresh UI and offline cache with uploaded items
    if (uploadedDetails.length > 0) {
      try {
        await refreshOfflineIds();
      } catch (_) {}
      fetchDetails();
    }

    if (failedList.length === 0) {
      toast.success(`Successfully uploaded all ${uploadedDetails.length} PDF drawings!`);
      // Brief delay so user sees 100% completion bar
      setTimeout(() => {
        setIsUploadModalOpen(false);
        setFolderFiles([]);
        setFolderPathsMap({});
        setFolderSummary([]);
        setFolderProjectId("");
        setFolderDestFolder("");
        setUploadProgress((prev) => ({ ...prev, active: false }));
        setIsUploading(false);
      }, 1000);
    } else {
      setIsUploading(false);
      setUploadProgress((prev) => ({ ...prev, active: false }));
      if (uploadedDetails.length > 0) {
        toast.warning(`Uploaded ${uploadedDetails.length} drawings (${failedList.length} failed)`);
      } else {
        toast.error(`All ${totalFiles} drawings failed to upload. Check connection.`);
      }
    }
  };

  const handleRetryFailed = () => {
    if (!uploadProgress.errorFiles.length) return;
    const failedNames = new Set(uploadProgress.errorFiles.map((e) => e.name));
    const toRetry = folderFiles.filter((f) => failedNames.has(f.name));
    if (toRetry.length) {
      setFolderFiles(toRetry);
      setUploadProgress((prev) => ({
        ...prev,
        errorFiles: [],
        failedCount: 0,
      }));
      setTimeout(() => {
        handleFolderUploadSubmit(null, toRetry);
      }, 50);
    }
  };

  const handleOpenEdit = (item) => {
    setEditingItem(item);
    setEditName(item.name || "");
    setEditManufacturer(item.manufacturer || "");
    setEditProjectId(item.project_id ? String(item.project_id) : "");
    setEditFolderPath(item.folder_path || "");
    setEditDetailsText(item.details || "");
    setIsEditModalOpen(true);
  };

  const handleEditSubmit = async (e) => {
    e.preventDefault();
    if (!editingItem) return;
    if (!editName.trim()) {
      toast.error("Name cannot be empty");
      return;
    }
    if (!editManufacturer.trim()) {
      toast.error("Manufacturer cannot be empty");
      return;
    }

    setIsUploading(true);
    const toastId = toast.loading("Updating details...");

    try {
      const updated = await ConstructionDetailsApi.update(editingItem.id, {
        name: editName.trim(),
        manufacturer: editManufacturer.trim(),
        details: editDetailsText.trim() || null,
        project_id: editProjectId ? Number(editProjectId) : 0,
        folder_path: editFolderPath.trim() || null,
      });

      // Update offline cache if item is already cached
      if (offlineIds.has(editingItem.id)) {
        try {
          await saveDetailOffline(updated, ConstructionDetailsApi.fileUrl(updated.id));
        } catch (cErr) {
          console.warn("Could not re-cache updated detail:", cErr);
        }
      }

      toast.success("Detail updated successfully!", { id: toastId });
      setIsEditModalOpen(false);
      setEditingItem(null);
      fetchDetails();
    } catch (err) {
      console.error("Update failed:", err);
      toast.error("Failed to update detail", { id: toastId });
    } finally {
      setIsUploading(false);
    }
  };

  const handleDelete = async (item) => {
    if (!window.confirm(`Are you sure you want to delete "${item.name}" from ${item.manufacturer}?`)) {
      return;
    }

    try {
      await ConstructionDetailsApi.remove(item.id);
      await removeDetailOffline(item.id);
      await refreshOfflineIds();
      toast.success("Construction detail deleted");
      setDetails((prev) => prev.filter((d) => d.id !== item.id));
      ConstructionDetailsApi.getManufacturers().then(setManufacturers).catch(() => {});
    } catch (err) {
      console.error("Delete failed:", err);
      toast.error("Failed to delete detail");
    }
  };

  // ===================== Folder actions =====================
  // Drawings a folder action applies to: every drawing in that folder (search and
  // manufacturer filters ignored), limited to the selected project if one is chosen.
  const inProjectScope = (d) =>
    selectedProject === "all"
      ? true
      : selectedProject === "none"
      ? !d.project_id
      : String(d.project_id) === String(selectedProject);

  // kind: "package" (top level, e.g. "Parliament details"), "sub" (a real subfolder,
  // e.g. "Parliament details/Fs", incl. its own subfolders) or "loose" (drawings directly
  // in a package / with no folder, shown as "Drawings" / "General Drawings").
  const describeFolder = (rootTitle, subName = null, subData = null) => {
    if (subName === null) {
      const items = details.filter((d) => inProjectScope(d) && folderPartsForItem(d).rootTitle === rootTitle);
      const hasRealPath = items.some((d) => firstSegment(d.folder_path) === rootTitle);
      return {
        key: `pkg___${rootTitle}`,
        kind: "package",
        rootTitle,
        base: rootTitle,
        parent: "",
        label: rootTitle,
        name: rootTitle,
        uploadDest: hasRealPath ? rootTitle : "",
        items,
      };
    }
    const samplePath = normPath(subData?.path ?? subData?.items?.[0]?.folder_path);
    if (!subData?.loose && samplePath.split("/").length > 1) {
      const items = details.filter((d) => {
        const p = normPath(d.folder_path);
        return inProjectScope(d) && (p === samplePath || p.startsWith(samplePath + "/"));
      });
      return {
        key: `sub___${samplePath}`,
        kind: "sub",
        rootTitle,
        base: samplePath,
        parent: firstSegment(samplePath),
        label: prettyPath(samplePath),
        name: samplePath.split("/").slice(1).join("/"),
        uploadDest: samplePath,
        items,
      };
    }
    const items = details.filter((d) => {
      const parts = folderPartsForItem(d);
      return inProjectScope(d) && parts.rootTitle === rootTitle && parts.subfolderName === subName;
    });
    return {
      key: `loose___${rootTitle}___${subName}`,
      kind: "loose",
      rootTitle,
      base: samplePath,
      parent: samplePath,
      label: samplePath ? `${rootTitle} › ${subName}` : `${rootTitle} (no folder)`,
      name: subName,
      uploadDest: samplePath,
      items,
    };
  };

  // Every existing folder path and its prefixes, e.g. "Parliament details", "Parliament details/Fs"
  const folderPrefixesByProject = useMemo(() => {
    const all = new Set();
    const byProject = new Map();
    details.forEach((d) => {
      const parts = normPath(d.folder_path).split("/").filter(Boolean);
      for (let i = 1; i <= parts.length; i++) {
        const prefix = parts.slice(0, i).join("/");
        all.add(prefix);
        const pk = d.project_id ? String(d.project_id) : "";
        if (!byProject.has(pk)) byProject.set(pk, new Set());
        byProject.get(pk).add(prefix);
      }
    });
    const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
    return {
      all: Array.from(all).sort(natural),
      byProject: new Map(Array.from(byProject.entries()).map(([k, v]) => [k, Array.from(v).sort(natural)])),
    };
  }, [details]);

  // Folders to offer for a project (falls back to all folders if the project has none yet)
  const folderOptionsFor = (projectId) => {
    if (!projectId) return folderPrefixesByProject.all;
    const list = folderPrefixesByProject.byProject.get(String(projectId));
    return list && list.length ? list : folderPrefixesByProject.all;
  };

  const handleUploadHere = (folder) => {
    setOpenFolderMenu(null);
    const projIds = Array.from(new Set(folder.items.map((d) => d.project_id).filter(Boolean)));
    const proj =
      projIds.length === 1
        ? String(projIds[0])
        : selectedProject !== "all" && selectedProject !== "none"
        ? String(selectedProject)
        : "";
    setUploadProjectId(proj);
    setFolderProjectId(proj);
    setUploadDestFolder(folder.uploadDest);
    setFolderDestFolder(folder.uploadDest);
    setUploadNewSubfolder("");
    // Package → usually a new subfolder of drawings; a folder → drawings into it
    setUploadMode(folder.kind === "package" ? "folder" : "single");
    setIsUploadModalOpen(true);
  };

  const openFolderAction = (type, folder) => {
    setOpenFolderMenu(null);
    setFolderAction({ type, folder });
    setFolderActionName(folder.kind === "loose" ? "" : folder.name);
    setFolderActionDest("");
    setFolderActionNewPackage("");
    setFolderActionProject("keep");
    setFolderActionProgress(null);
  };

  const closeFolderAction = () => {
    if (folderActionProgress) return; // busy
    setFolderAction(null);
  };

  // Destination folders a folder may be moved into (not itself or its own subfolders)
  const moveDestinationOptions = (folder) => {
    const opts = folderPrefixesByProject.all;
    if (!folder || folder.kind === "loose") return opts.filter((p) => p !== folder?.base);
    return opts.filter((p) => !(p === folder.base || p.startsWith(folder.base + "/")) && p !== folder.parent);
  };

  // Changes the action would make: [{ item, payload }]
  const planFolderChanges = () => {
    if (!folderAction) return { error: "No folder selected", changes: [] };
    const { type, folder } = folderAction;
    if (type === "rename") {
      const name = folderActionName.trim();
      if (!name) return { error: "Enter a folder name", changes: [] };
      if (name.includes("/")) return { error: "Folder name can't contain /", changes: [] };
      if (name === folder.name) return { error: "That's already the folder's name", changes: [] };
    }
    let dest = "";
    if (type === "move") {
      dest = folderActionDest === "__new__" ? normPath(folderActionNewPackage) : normPath(folderActionDest);
      if (folderActionDest === "__new__" && !dest) return { error: "Enter the new package name", changes: [] };
      if (folder.kind !== "loose" && (dest === folder.base || dest.startsWith(folder.base + "/"))) {
        return { error: "Can't move a folder into itself", changes: [] };
      }
    }
    const op = type === "rename" ? { type, name: folderActionName.trim() } : { type, dest };
    const changes = [];
    folder.items.forEach((item) => {
      const oldPath = normPath(item.folder_path);
      const newPath = newPathForItem(item, folder, op);
      const payload = {};
      if (newPath !== oldPath) {
        payload.folder_path = newPath || null;
        const oldTop = firstSegment(oldPath);
        const newTop = firstSegment(newPath);
        // Folder uploads use the package name as "manufacturer": keep it in step
        if (oldTop && newTop && oldTop !== newTop && item.manufacturer === oldTop) payload.manufacturer = newTop;
      }
      if (type === "move" && folderActionProject !== "keep") {
        const newProj = folderActionProject ? Number(folderActionProject) : 0;
        if ((item.project_id || 0) !== newProj) payload.project_id = newProj;
      }
      if (Object.keys(payload).length) changes.push({ item, payload, newPath });
    });
    if (!changes.length) return { error: "Nothing would change", changes };
    return { error: null, changes };
  };

  const handleRunFolderAction = async () => {
    if (!folderAction || folderActionProgress) return;
    if (!navigator.onLine) {
      toast.error("You're offline — folder changes need a connection");
      return;
    }
    const { type, folder } = folderAction;

    if (type === "delete") {
      const items = folder.items;
      setFolderActionProgress({ done: 0, total: items.length });
      const deletedIds = [];
      let failed = 0;
      for (let i = 0; i < items.length; i++) {
        try {
          await ConstructionDetailsApi.remove(items[i].id);
          deletedIds.push(items[i].id);
        } catch (err) {
          console.error("Delete failed for", items[i].id, err);
          failed += 1;
        }
        setFolderActionProgress({ done: i + 1, total: items.length });
      }
      try { await removeMultipleDetailsOffline(deletedIds); } catch (err) { console.warn(err); }
      setDetails((prev) => prev.filter((d) => !deletedIds.includes(d.id)));
      setFolderActionProgress(null);
      setFolderAction(null);
      await refreshOfflineIds();
      fetchDetails();
      if (failed) toast.warning(`Deleted ${deletedIds.length} drawings, ${failed} could not be deleted`);
      else toast.success(`Deleted folder "${folder.label}" (${deletedIds.length} ${deletedIds.length === 1 ? "drawing" : "drawings"})`);
      return;
    }

    const { error, changes } = planFolderChanges();
    if (error) {
      toast.error(error);
      return;
    }
    setFolderActionProgress({ done: 0, total: changes.length });
    const updated = [];
    let failed = 0;
    for (let i = 0; i < changes.length; i++) {
      try {
        updated.push(await ConstructionDetailsApi.update(changes[i].item.id, changes[i].payload));
      } catch (err) {
        console.error("Folder update failed for", changes[i].item.id, err);
        failed += 1;
      }
      setFolderActionProgress({ done: i + 1, total: changes.length });
    }
    try { await updateOfflineMetadata(updated); } catch (err) { console.warn(err); }
    // Keep the renamed / moved folder where it was in the "last used" order
    if (updated.length) {
      const { rootTitle, subfolderName } = folderPartsForItem(updated[0]);
      markFolderUsed(folderKeyFor(rootTitle, subfolderName));
      setFolderUsage(readFolderUsage());
    }
    setFolderActionProgress(null);
    setFolderAction(null);
    fetchDetails();
    const verb = type === "rename" ? "Renamed" : "Moved";
    if (failed) toast.warning(`${verb} ${updated.length} drawings, ${failed} failed — try again`);
    else toast.success(`${verb} "${folder.label}" (${updated.length} ${updated.length === 1 ? "drawing" : "drawings"})`);
  };

  // Toggle individual item offline cache
  const handleToggleOffline = async (item, e) => {
    if (e) e.stopPropagation();
    const isCached = offlineIds.has(item.id);

    if (isCached) {
      try {
        await removeDetailOffline(item.id);
        setOfflineIds((prev) => {
          const next = new Set(prev);
          next.delete(item.id);
          return next;
        });
        toast.info(`Removed "${item.name}" from offline storage`);
      } catch (err) {
        toast.error("Failed to remove from offline storage");
      }
    } else {
      const tId = toast.loading(`Saving "${item.name}" offline...`);
      try {
        await saveDetailOffline(item, ConstructionDetailsApi.fileUrl(item.id));
        setOfflineIds((prev) => new Set([...prev, item.id]));
        toast.success(`"${item.name}" is now available offline!`, { id: tId });
      } catch (err) {
        console.error("Offline save error:", err);
        toast.error("Failed to save offline. Ensure you have an active connection.", { id: tId });
      }
    }
  };

  // Batch Make Project / Filtered Details Available Offline
  const handleBatchMakeOffline = async (itemsToSave) => {
    if (!itemsToSave || itemsToSave.length === 0) {
      toast.info("No construction details to save offline");
      return;
    }

    setIsBatchCaching(true);
    setCacheProgress({ current: 0, total: itemsToSave.length });
    const toastId = toast.loading(`Downloading ${itemsToSave.length} details for offline use...`);

    try {
      const result = await saveMultipleDetailsOffline(
        itemsToSave,
        ConstructionDetailsApi.fileUrl,
        (progress) => {
          setCacheProgress({ current: progress.current, total: progress.total });
          toast.loading(`Caching for offline: ${progress.current} of ${progress.total} (${progress.lastItem?.name?.slice(0, 20)}...)`, { id: toastId });
        }
      );

      await refreshOfflineIds();
      toast.success(`Offline Ready! Successfully saved ${result.succeeded} construction details offline.`, { id: toastId });
    } catch (err) {
      console.error("Batch cache failed:", err);
      toast.error("Some files could not be saved offline", { id: toastId });
    } finally {
      setIsBatchCaching(false);
      setCacheProgress({ current: 0, total: 0 });
    }
  };

  // In-App Drawing Viewer Handler
  // Opens the PDF or drawing directly inside the app in full-screen (online or offline)
  // Prevents Android PWA crashes and prevents the app from closing or being minimized
  const handleOpenDrawing = (item, e) => {
    if (e && e.preventDefault) e.preventDefault();
    if (e && e.stopPropagation) e.stopPropagation();

    if (!item.size_bytes || item.size_bytes === 0) {
      toast.error("This drawing has 0 bytes (corrupted upload). Please delete and re-upload it.");
      return;
    }

    const isCached = offlineIds.has(item.id);
    if (!navigator.onLine && !isCached) {
      toast.error("This drawing is not saved offline. Connect to internet or tap the Cache button.");
      return;
    }

    const { rootTitle, subfolderName } = folderPartsForItem(item);
    markFolderUsed(folderKeyFor(rootTitle, subfolderName));

    setViewingDrawing(item);
    setIsViewerOpen(true);
  };

  const handleAction = async (item, action = "view") => {
    const isCached = offlineIds.has(item.id);

    if (action === "download") {
      if (isCached) {
        try {
          const fileData = await getOfflineFile(item.id);
          if (fileData?.objectUrl) {
            const a = document.createElement("a");
            a.href = fileData.objectUrl;
            a.download = item.filename || `${item.name}.pdf`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            toast.success("Downloaded from offline cache");
            return;
          }
        } catch (e) {
          console.warn("Offline download fallback:", e);
        }
      }

      if (!navigator.onLine) {
        toast.error("You are currently offline. Connect to network to download files.");
        return;
      }

      if (!window.confirm(`Download "${item.name}" (${item.filename})?`)) return;
      toast.info("Starting download...");
      const url = ConstructionDetailsApi.downloadUrl(item.id);
      window.open(url, "_blank");
      setTimeout(() => toast.success("Download requested"), 1000);
      return;
    }

    // "view" action: open PDF straight away in native reader
    handleOpenDrawing(item);
  };

  const toggleGroupCollapse = (key) => {
    setCollapsedGroups((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  // Admin Project Sharing Handlers
  const handleOpenShareModal = async (projId = null) => {
    const targetId = projId || (selectedProject !== "all" && selectedProject !== "none" ? Number(selectedProject) : projects[0]?.id);
    if (!targetId) {
      toast.info("Please select a project to manage user access");
      return;
    }
    setShareProjectId(Number(targetId));
    setIsShareModalOpen(true);
    setIsLoadingShares(true);
    try {
      const shares = await ConstructionDetailsApi.getProjectShares(targetId);
      setShareUsers(shares || []);
    } catch (err) {
      console.error("Failed to load user shares:", err);
      toast.error("Failed to load project user access list");
    } finally {
      setIsLoadingShares(false);
    }
  };

  const handleToggleUserShare = (userId) => {
    setShareUsers((prev) =>
      prev.map((u) => (u.user_id === userId ? { ...u, is_shared: !u.is_shared } : u))
    );
  };

  const handleSaveShares = async () => {
    if (!shareProjectId) return;
    setIsSavingShares(true);
    const toastId = toast.loading("Updating project access permissions...");
    try {
      const sharedUserIds = shareUsers.filter((u) => u.is_shared).map((u) => u.user_id);
      const updated = await ConstructionDetailsApi.updateProjectShares(shareProjectId, sharedUserIds);
      setShareUsers(updated || []);
      const targetProj = projects.find((p) => p.id === shareProjectId);
      toast.success(`Access updated for "${targetProj?.name || "project"}". Shared with ${sharedUserIds.length} users.`, { id: toastId });
      setIsShareModalOpen(false);
    } catch (err) {
      console.error("Failed to update shares:", err);
      toast.error("Failed to update user permissions", { id: toastId });
    } finally {
      setIsSavingShares(false);
    }
  };

  // Helper to determine file icon & color
  const getFileBadge = (filename = "", mime = "") => {
    const lower = filename.toLowerCase();
    if (lower.endsWith(".pdf") || mime.includes("pdf")) {
      return {
        label: "PDF",
        icon: FileText,
        color: "bg-red-500/20 text-red-400 border-red-500/30",
        isPdf: true,
      };
    }
    if (
      lower.endsWith(".jpg") ||
      lower.endsWith(".jpeg") ||
      lower.endsWith(".png") ||
      lower.endsWith(".webp") ||
      lower.endsWith(".svg") ||
      mime.startsWith("image/")
    ) {
      return {
        label: "IMAGE",
        icon: ImageIcon,
        color: "bg-emerald-500/20 text-emerald-400 border-emerald-500/30",
        isImage: true,
      };
    }
    return {
      label: "DOC",
      icon: FileCheck,
      color: "bg-blue-500/20 text-blue-400 border-blue-500/30",
      isDoc: true,
    };
  };

  // Extract all unique folders
  const allFolders = useMemo(() => {
    const set = new Set();
    details.forEach((d) => {
      if (d.folder_path) set.add(d.folder_path);
    });
    return Array.from(set).sort();
  }, [details]);

  // Filtered and Sorted Details
  const filteredAndSortedDetails = useMemo(() => {
    let list = [...details];

    // Search query filter
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter((item) => {
        return (
          (item.name && item.name.toLowerCase().includes(q)) ||
          (item.manufacturer && item.manufacturer.toLowerCase().includes(q)) ||
          (item.details && item.details.toLowerCase().includes(q)) ||
          (item.filename && item.filename.toLowerCase().includes(q)) ||
          (item.project_name && item.project_name.toLowerCase().includes(q)) ||
          (item.folder_path && item.folder_path.toLowerCase().includes(q))
        );
      });
    }

    // Manufacturer filter
    if (selectedManufacturer !== "all") {
      list = list.filter(
        (item) => item.manufacturer.toLowerCase() === selectedManufacturer.toLowerCase()
      );
    }

    // Project filter
    if (selectedProject !== "all") {
      if (selectedProject === "none") {
        list = list.filter((item) => !item.project_id);
      } else {
        list = list.filter((item) => String(item.project_id) === String(selectedProject));
      }
    }

    // Folder filter
    if (selectedFolder !== "all") {
      if (selectedFolder === "none") {
        list = list.filter((item) => !item.folder_path);
      } else {
        list = list.filter(
          (item) =>
            item.folder_path &&
            (item.folder_path === selectedFolder || item.folder_path.startsWith(selectedFolder + "/"))
        );
      }
    }

    // File type filter
    if (fileTypeFilter === "pdf") {
      list = list.filter(
        (item) => item.filename.toLowerCase().endsWith(".pdf") || (item.mime_type && item.mime_type.includes("pdf"))
      );
    } else if (fileTypeFilter === "image") {
      list = list.filter(
        (item) =>
          item.filename.toLowerCase().match(/\.(jpe?g|png|webp|svg|gif|bmp)$/) ||
          (item.mime_type && item.mime_type.startsWith("image/"))
      );
    }

    // Sorting
    list.sort((a, b) => {
      if (sortField === "manufacturer_then_details") {
        const mComp = (a.manufacturer || "").localeCompare(b.manufacturer || "", undefined, { sensitivity: "base" });
        if (mComp !== 0) return mComp;
        const dComp = (a.name || "").localeCompare(b.name || "", undefined, { sensitivity: "base" });
        if (dComp !== 0) return dComp;
        return (a.details || "").localeCompare(b.details || "", undefined, { sensitivity: "base" });
      }

      if (sortField === "project") {
        const pComp = (a.project_name || "zzz").localeCompare(b.project_name || "zzz", undefined, { sensitivity: "base" });
        if (pComp !== 0) return pComp;
        return (a.name || "").localeCompare(b.name || "", undefined, { sensitivity: "base" });
      }

      if (sortField === "folder") {
        const fComp = (a.folder_path || "zzz").localeCompare(b.folder_path || "zzz", undefined, { sensitivity: "base" });
        if (fComp !== 0) return fComp;
        return (a.name || "").localeCompare(b.name || "", undefined, { sensitivity: "base" });
      }

      if (sortField === "manufacturer") {
        return (a.manufacturer || "").localeCompare(b.manufacturer || "", undefined, { sensitivity: "base" });
      }

      if (sortField === "name") {
        return (a.name || "").localeCompare(b.name || "", undefined, { sensitivity: "base" });
      }

      if (sortField === "date_desc") {
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      }

      if (sortField === "date_asc") {
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      }

      return 0;
    });

    return list;
  }, [details, searchQuery, selectedManufacturer, selectedProject, selectedFolder, fileTypeFilter, sortField]);

  // Grouped by Manufacturer
  const groupedByManufacturer = useMemo(() => {
    const groups = {};
    filteredAndSortedDetails.forEach((item) => {
      const manuf = item.manufacturer || "Other";
      if (!groups[manuf]) groups[manuf] = [];
      groups[manuf].push(item);
    });

    Object.keys(groups).forEach((key) => {
      groups[key].sort((a, b) => (a.name || "").localeCompare(b.name || "", undefined, { sensitivity: "base" }));
    });

    return groups;
  }, [filteredAndSortedDetails]);

  // Grouped by Project
  const groupedByProject = useMemo(() => {
    const groups = {};
    filteredAndSortedDetails.forEach((item) => {
      const pName = item.project_name || "General (No Project)";
      if (!groups[pName]) {
        groups[pName] = {
          projectName: pName,
          projectId: item.project_id || null,
          items: [],
        };
      }
      groups[pName].items.push(item);
    });

    Object.keys(groups).forEach((key) => {
      groups[key].items.sort((a, b) => (a.name || "").localeCompare(b.name || "", undefined, { sensitivity: "base" }));
    });

    return groups;
  }, [filteredAndSortedDetails]);

  // Folder tree, any depth: Package ("Parliament details") -> folders ("Fire details")
  // -> their subfolders ("Quelfire") -> ... Drawings sitting directly in a package (or with
  // no folder at all) are shown as a "Drawings" / "General Drawings" group.
  // Node: { key, name, relPath, path, loose, items (direct), childEntries, allItems }
  const groupedFolderTree = useMemo(() => {
    const roots = new Map();
    const newNode = (rootTitle, name, relParts, path, loose) => ({
      key: folderKeyFor(rootTitle, relParts.join(" / ")),
      name,
      relPath: relParts.join(" / "),
      path,
      loose,
      items: [],
      children: new Map(),
    });

    filteredAndSortedDetails.forEach((item) => {
      const { rootTitle, subfolderName } = folderPartsForItem(item);
      if (!roots.has(rootTitle)) roots.set(rootTitle, { title: rootTitle, children: new Map() });
      const root = roots.get(rootTitle);
      const parts = normPath(item.folder_path).split("/").filter(Boolean);

      if (parts.length > 1) {
        let level = root.children;
        let node = null;
        for (let i = 1; i < parts.length; i++) {
          const childKey = "d:" + parts[i];
          if (!level.has(childKey)) {
            level.set(childKey, newNode(rootTitle, parts[i], parts.slice(1, i + 1), parts.slice(0, i + 1).join("/"), false));
          }
          node = level.get(childKey);
          level = node.children;
        }
        node.items.push(item);
      } else {
        const childKey = "l:" + subfolderName;
        if (!root.children.has(childKey)) {
          root.children.set(childKey, newNode(rootTitle, subfolderName, [subfolderName], parts.join("/"), true));
        }
        root.children.get(childKey).items.push(item);
      }
    });

    // Most recently used first; never-used after them in natural order (1, 2, 2M, 4 ... B, Fs).
    // A folder counts as used when it or anything inside it is.
    const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
    const byName = (a, b) =>
      (a.name || "").localeCompare(b.name || "", undefined, { numeric: true, sensitivity: "base" });

    // Returns [sortedEntries, lastUsed, allItems]; ordered arrays because plain objects
    // would always list integer-like names ("1", "2", "4") first.
    const finish = (childrenMap) => {
      const done = Array.from(childrenMap.values()).map((node) => {
        const [childEntries, childUsed, childItems] = finish(node.children);
        node.items.sort(byName);
        const used = Math.max(Number(folderUsage[node.key]) || 0, childUsed);
        const allItems = [...childItems, ...node.items];
        return {
          key: node.key,
          name: node.name,
          relPath: node.relPath,
          path: node.path,
          loose: node.loose,
          items: node.items,
          childEntries,
          allItems,
          used,
        };
      });
      done.sort((a, b) => (b.used - a.used) || natural(a.name, b.name));
      return [
        done.map((n) => [n.key, n]),
        Math.max(0, ...done.map((n) => n.used)),
        done.flatMap((n) => n.allItems),
      ];
    };

    const sortedTree = Array.from(roots.values()).map((root) => {
      const [childEntries, used, allItems] = finish(root.children);
      return [root.title, { title: root.title, childEntries, allItems, totalDrawings: allItems.length, used }];
    });
    sortedTree.sort(([a, ra], [b, rb]) => (rb.used - ra.used) || natural(a, b));
    return sortedTree;
  }, [filteredAndSortedDetails, folderUsage]);

  // Active Project metadata if filtering by specific project
  const activeProjectMeta = useMemo(() => {
    if (selectedProject === "all" || selectedProject === "none") return null;
    return projects.find((p) => String(p.id) === String(selectedProject)) || null;
  }, [selectedProject, projects]);

  // Statistics
  const stats = useMemo(() => {
    const totalCount = details.length;
    const totalManuf = new Set(details.map((d) => d.manufacturer?.toLowerCase())).size;
    const projectsWithDetailsCount = new Set(details.map((d) => d.project_id).filter(Boolean)).size;
    const foldersCount = allFolders.length;
    const offlineReadyCount = details.filter((d) => offlineIds.has(d.id)).length;
    const pdfCount = details.filter(
      (d) => d.filename?.toLowerCase().endsWith(".pdf") || d.mime_type?.includes("pdf")
    ).length;
    const imgCount = details.filter(
      (d) =>
        d.filename?.toLowerCase().match(/\.(jpe?g|png|webp|svg|gif|bmp)$/) ||
        d.mime_type?.startsWith("image/")
    ).length;
    return { totalCount, totalManuf, projectsWithDetailsCount, foldersCount, offlineReadyCount, pdfCount, imgCount };
  }, [details, offlineIds, allFolders]);

  const currentListOfflineCount = useMemo(() => {
    return filteredAndSortedDetails.filter((d) => offlineIds.has(d.id)).length;
  }, [filteredAndSortedDetails, offlineIds]);

  const allCurrentListOffline = filteredAndSortedDetails.length > 0 && currentListOfflineCount === filteredAndSortedDetails.length;

  const suggestedManufacturers = useMemo(() => {
    const set = new Set([...manufacturers, ...popularManufacturers]);
    return Array.from(set).sort();
  }, [manufacturers]);

  // One folder card; when open shows the folders inside it, then its own drawings (any depth)
  const renderFolderNode = (rootTitle, node, depth = 0) => {
    const folderKey = node.key;
    const isExpanded = !!searchQuery.trim() || !!expandedFolders[folderKey];
    const subOfflineCount = node.allItems.filter((d) => offlineIds.has(d.id)).length;
    const allSubOffline = node.allItems.length > 0 && subOfflineCount === node.allItems.length;

    return (
      <div key={folderKey} className="space-y-2">
        {/* Subfolder Accordion Header */}
        <div
          onClick={() => toggleFolder(folderKey)}
          className={`flex flex-col sm:flex-row sm:items-center justify-between p-3 sm:p-3.5 rounded-2xl cursor-pointer transition-all duration-200 border gap-2.5 ${
            isExpanded
              ? "bg-gradient-to-r from-teal-500/15 via-slate-850 to-slate-900 border-teal-500/40 shadow-lg shadow-teal-500/10"
              : "bg-slate-950/60 hover:bg-slate-900/80 border-white/10 hover:border-teal-500/30"
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`p-2 rounded-xl border transition-colors ${
                isExpanded
                  ? "bg-teal-500/25 text-teal-300 border-teal-500/40"
                  : "bg-white/5 text-teal-400 border-white/10 group-hover:bg-teal-500/15"
              }`}
            >
              <Folder className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-bold text-white group-hover:text-teal-300 transition-colors truncate">
                  {node.name}
                </h3>
                <Badge className="bg-teal-500/20 text-teal-300 border-teal-500/30 text-xs px-2.5 py-0.5 font-bold">
                  {node.allItems.length} {node.allItems.length === 1 ? "drawing" : "drawings"}
                </Badge>
                {node.childEntries.length > 0 && (
                  <span className="text-[11px] text-teal-300/80 font-semibold flex items-center gap-1">
                    <FolderTree className="h-3 w-3" />
                    {node.childEntries.length} {node.childEntries.length === 1 ? "folder" : "folders"}
                  </span>
                )}
                {allSubOffline && (
                  <Badge className="bg-emerald-500/20 text-emerald-300 border-emerald-500/30 text-[10px] px-2 py-0.5 font-semibold flex items-center gap-1">
                    <CheckCircle2 className="h-3 w-3" />
                    Offline Ready
                  </Badge>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 self-end sm:self-auto shrink-0" onClick={(e) => e.stopPropagation()}>
            <Button
              size="sm"
              onClick={() => handleBatchMakeOffline(node.allItems)}
              className={`text-xs h-7 sm:h-8 px-2.5 sm:px-3 rounded-xl font-semibold flex items-center gap-1.5 transition-all ${
                allSubOffline
                  ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/30"
                  : "bg-emerald-600 hover:bg-emerald-500 text-white"
              }`}
            >
              {allSubOffline ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="hidden sm:inline">Offline ({subOfflineCount})</span>
                </>
              ) : (
                <>
                  <CloudDownload className="h-3.5 w-3.5" />
                  <span>Make Offline ({node.allItems.length})</span>
                </>
              )}
            </Button>

            {user && isOnline && (() => {
              const subFolder = describeFolder(rootTitle, node.loose ? node.name : node.relPath, node);
              return (
                <FolderMenu
                  folder={subFolder}
                  isOpen={openFolderMenu === subFolder.key}
                  onToggle={() => setOpenFolderMenu(openFolderMenu === subFolder.key ? null : subFolder.key)}
                  onClose={() => setOpenFolderMenu(null)}
                  canManage={isAdmin}
                  onUploadHere={handleUploadHere}
                  onAction={openFolderAction}
                />
              );
            })()}

            <button
              type="button"
              onClick={() => toggleFolder(folderKey)}
              className="p-1.5 rounded-lg text-gray-400 hover:text-white transition-colors cursor-pointer"
              title={isExpanded ? "Collapse Folder" : "Expand Folder"}
            >
              <ChevronDown
                className={`h-5 w-5 transition-transform duration-200 ${
                  isExpanded ? "rotate-180 text-teal-400" : "text-gray-400"
                }`}
              />
            </button>
          </div>
        </div>

        {/* Expanded Drawings List */}
        <AnimatePresence>
          {isExpanded && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden"
            >
              {/* Folders inside this folder */}
              {node.childEntries.length > 0 && (
                <div className={`space-y-2.5 ml-2 pl-3 sm:pl-5 border-l-2 border-teal-500/25 ${node.items.length ? "mb-2.5" : ""}`}>
                  {node.childEntries.map(([, child]) => renderFolderNode(rootTitle, child, depth + 1))}
                </div>
              )}
              {node.items.length > 0 && (
              <div className="divide-y divide-white/10 rounded-2xl bg-black/40 border border-white/10 overflow-hidden shadow-inner">
                {node.items.map((drawing) => {
                  const isCached = offlineIds.has(drawing.id);
                  const isCorrupted = drawing.size_bytes === 0;
                  const directUrl = ConstructionDetailsApi.fileUrl(drawing.id);
                  return (
                    <div
                      key={drawing.id}
                      className="p-3 sm:p-3.5 hover:bg-white/5 transition-colors space-y-2 group"
                    >
                      {/* Top: Clickable drawing link — opens in-app viewer without closing app */}
                      <button
                        type="button"
                        onClick={(e) => handleOpenDrawing(drawing, e)}
                        className="flex items-start gap-3 min-w-0 w-full text-left cursor-pointer group-hover:text-teal-300 transition-colors"
                        title={
                          isCorrupted
                            ? "File was uploaded with 0 bytes (corrupted upload)"
                            : `Open ${drawing.filename || drawing.name} in viewer`
                        }
                      >
                        <div className={`p-2 rounded-xl shrink-0 mt-0.5 transition-colors ${
                          isCorrupted
                            ? "bg-rose-500/20 text-rose-400"
                            : "bg-teal-500/15 text-teal-400 group-hover:bg-teal-500/25"
                        }`}>
                          <FileText className="h-4 w-4" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-sm sm:text-base text-white group-hover:text-teal-300 break-words leading-snug flex items-center gap-2 flex-wrap">
                            <span>{drawing.name}</span>
                            {isCorrupted && (
                              <Badge className="bg-rose-500/20 text-rose-300 border-rose-500/30 text-[10px] px-2 py-0.5">
                                0 Bytes (Corrupted)
                              </Badge>
                            )}
                          </div>
                        </div>
                        {!isCorrupted && (
                          <ExternalLink className="h-4 w-4 text-gray-500 group-hover:text-teal-400 shrink-0 opacity-40 group-hover:opacity-100 transition-opacity mt-1" />
                        )}
                      </button>

                      {/* Underneath: File metadata & Drawing Options bar */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pl-9 sm:pl-11 pt-1 border-t border-white/5">
                        <div className="flex items-center gap-2 text-xs text-gray-400 min-w-0 flex-wrap">
                          <span className="font-mono text-[11px] text-gray-400 truncate max-w-[200px] sm:max-w-md">
                            {drawing.filename}
                          </span>
                          {drawing.size_bytes > 0 && (
                            <>
                              <span className="text-gray-600">•</span>
                              <span className="text-[11px] font-mono text-gray-400">
                                {formatBytes(drawing.size_bytes)}
                              </span>
                            </>
                          )}
                        </div>

                        {/* Drawing Options / Action Buttons */}
                        <div className="flex items-center gap-1.5 shrink-0 ml-auto" onClick={(e) => e.stopPropagation()}>
                          {!isCorrupted && (
                            <>
                              <button
                                type="button"
                                onClick={(e) => handleToggleOffline(drawing, e)}
                                title={isCached ? "Saved offline (click to remove)" : "Save for offline"}
                                className={`h-7 sm:h-8 px-2.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors border ${
                                  isCached
                                    ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/30"
                                    : "bg-white/5 text-gray-400 border-white/10 hover:text-emerald-400 hover:bg-white/10"
                                }`}
                              >
                                {isCached ? (
                                  <>
                                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                                    <span>Offline</span>
                                  </>
                                ) : (
                                  <>
                                    <CloudDownload className="h-3.5 w-3.5" />
                                    <span>Cache</span>
                                  </>
                                )}
                              </button>

                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleAction(drawing, "download")}
                                title="Download File"
                                className="text-gray-400 hover:text-white rounded-xl h-7 sm:h-8 px-2 sm:px-2.5 text-xs flex items-center gap-1"
                              >
                                <Download className="h-3.5 w-3.5" />
                                <span className="hidden sm:inline">Download</span>
                              </Button>
                            </>
                          )}

                          {isAdmin && (
                            <>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleOpenEdit(drawing)}
                                title="Edit Drawing"
                                className="text-gray-400 hover:text-white rounded-xl h-7 sm:h-8 px-2 text-xs flex items-center gap-1"
                              >
                                <Edit className="h-3.5 w-3.5" />
                                <span className="hidden sm:inline">Edit</span>
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleDelete(drawing)}
                                title="Delete Drawing"
                                className="text-gray-400 hover:text-rose-400 rounded-xl h-7 sm:h-8 px-2 text-xs flex items-center gap-1"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                <span className="hidden sm:inline">Delete</span>
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  return (
    <div className="space-y-6 pb-20">
      {/* Top Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <div className="p-3 rounded-2xl bg-gradient-to-br from-sky-500 to-blue-600 text-white shadow-xl shadow-sky-500/20">
              <HardHat className="h-7 w-7" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
                  Construction Details
                </h1>
                {isOnline ? (
                  <Badge className="bg-emerald-500/20 text-emerald-300 border-emerald-500/30 text-[10px] px-2 py-0.5">
                    <Wifi className="h-3 w-3 mr-1" /> Online
                  </Badge>
                ) : (
                  <Badge className="bg-amber-500/20 text-amber-300 border-amber-500/30 text-[10px] px-2 py-0.5">
                    <WifiOff className="h-3 w-3 mr-1" /> Offline Mode
                  </Badge>
                )}
              </div>
              <p className="text-gray-300 text-sm mt-0.5">
                Organized by project, folders & manufacturer with offline access on site.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Admin User Sharing Button */}
          {isAdmin && (
            <Button
              onClick={() => handleOpenShareModal()}
              variant="outline"
              className="border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 font-semibold h-11 px-4 rounded-xl flex items-center gap-2 shadow-lg"
              title="Assign project construction details to specific users"
            >
              <Users className="h-4 w-4 text-sky-400" />
              <span>Share Project</span>
            </Button>
          )}

          {/* Main "Make Available Offline" Button */}
          <Button
            onClick={() => handleBatchMakeOffline(filteredAndSortedDetails)}
            disabled={isBatchCaching || filteredAndSortedDetails.length === 0}
            className={`font-bold h-11 px-4 sm:px-5 rounded-xl shadow-lg transition-all flex items-center gap-2 ${
              allCurrentListOffline
                ? "bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 shadow-emerald-500/10"
                : "bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white shadow-emerald-600/25 transform hover:scale-[1.02] active:scale-[0.98]"
            }`}
            title="Download documents to this device for site access with no internet"
          >
            {isBatchCaching ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin text-white" />
                <span>Saving {cacheProgress.current}/{cacheProgress.total}...</span>
              </>
            ) : allCurrentListOffline ? (
              <>
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                <span>{selectedProject !== "all" ? "Project Offline Ready" : "All Offline Ready"} ({currentListOfflineCount})</span>
              </>
            ) : (
              <>
                <CloudDownload className="h-4 w-4" />
                <span>
                  {selectedProject !== "all" 
                    ? `Make Project Offline (${filteredAndSortedDetails.length})` 
                    : `Make Available Offline (${filteredAndSortedDetails.length})`}
                </span>
              </>
            )}
          </Button>

          {user ? (
            <Button
              onClick={() => handleOpenUploadModal()}
              className="bg-gradient-to-r from-sky-500 to-blue-600 hover:from-sky-400 hover:to-blue-500 text-white font-bold h-11 px-5 rounded-xl shadow-lg shadow-sky-500/25 flex items-center gap-2 transition-all transform hover:scale-[1.02] active:scale-[0.98]"
            >
              <Plus className="h-5 w-5" />
              Add Details
            </Button>
          ) : (
            <Button
              asChild
              className="bg-amber-500 hover:bg-amber-400 text-black font-bold h-11 px-5 rounded-xl shadow-lg flex items-center gap-2"
            >
              <Link to="/login">
                <LogIn className="h-4 w-4" />
                <span>Log In</span>
              </Link>
            </Button>
          )}
        </div>
      </div>

      {/* Guest / Offline Mode Notice Banner */}
      {!user && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-amber-200 text-xs gap-2.5 shadow-lg">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-amber-500/20 text-amber-300 shrink-0">
              <HardHat className="h-4 w-4" />
            </div>
            <div>
              <p className="font-bold text-sm text-amber-100">Offline / Guest View</p>
              <p className="text-amber-200/80 text-xs">
                You are viewing {details.length} drawings saved on this device. You can open any drawing directly without logging in.
              </p>
            </div>
          </div>
          <Button
            asChild
            size="sm"
            variant="outline"
            className="border-amber-500/40 hover:bg-amber-500/20 text-amber-200 rounded-xl text-xs h-8 px-3 shrink-0"
          >
            <Link to="/login" className="flex items-center gap-1.5 font-semibold">
              <LogIn className="h-3.5 w-3.5" />
              <span>Log In to Sync</span>
            </Link>
          </Button>
        </div>
      )}

      {/* Selected Project Highlight Banner */}
      {selectedProject !== "all" && (
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between p-4 bg-gradient-to-r from-sky-500/15 via-blue-500/10 to-transparent border border-sky-500/30 rounded-2xl gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-sky-500/20 text-sky-400 border border-sky-500/30">
              <FolderKanban className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs uppercase font-bold text-sky-400 tracking-wider">Filtered Project:</span>
                <span className="text-base font-black text-white">
                  {selectedProject === "none" ? "General / Unassigned" : (activeProjectMeta?.name || "Selected Project")}
                </span>
                {activeProjectMeta?.client && (
                  <span className="text-xs text-gray-400">({activeProjectMeta.client})</span>
                )}
              </div>
              <p className="text-xs text-gray-300 mt-0.5">
                Showing {filteredAndSortedDetails.length} {filteredAndSortedDetails.length === 1 ? "detail" : "details"} for this project ({currentListOfflineCount} saved offline).
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 self-end sm:self-auto">
            {isAdmin && selectedProject !== "none" && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleOpenShareModal(Number(selectedProject))}
                className="border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 rounded-xl text-xs h-8 px-3 font-semibold flex items-center gap-1.5"
              >
                <Users className="h-3.5 w-3.5 text-sky-400" />
                Assign Users
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleSelectProjectFilter("all")}
              className="hover:bg-white/10 text-gray-300 hover:text-white rounded-xl text-xs h-8 px-3"
            >
              <X className="h-3.5 w-3.5 mr-1" />
              Show All Projects
            </Button>
            <Button
              size="sm"
              onClick={() => handleOpenUploadModal(selectedProject)}
              className="bg-sky-500 hover:bg-sky-400 text-white rounded-xl text-xs h-8 px-3 font-semibold"
            >
              <Plus className="h-3.5 w-3.5 mr-1" />
              Add to this Project
            </Button>
          </div>
        </div>
      )}

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 md:gap-4">
        <GlassCard className="p-4 flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-sky-500/20 text-sky-400 border border-sky-500/30">
            <Layers className="h-5 w-5" />
          </div>
          <div>
            <div className="text-2xl font-black leading-none">{stats.totalCount}</div>
            <div className="text-xs text-gray-400 font-semibold mt-1">Total Details</div>
          </div>
        </GlassCard>

        <GlassCard className="p-4 flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-amber-500/20 text-amber-400 border border-amber-500/30">
            <FolderKanban className="h-5 w-5" />
          </div>
          <div>
            <div className="text-2xl font-black leading-none">{stats.projectsWithDetailsCount}</div>
            <div className="text-xs text-gray-400 font-semibold mt-1">Active Projects</div>
          </div>
        </GlassCard>

        <GlassCard className="p-4 flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-teal-500/20 text-teal-400 border border-teal-500/30">
            <FolderTree className="h-5 w-5" />
          </div>
          <div>
            <div className="text-2xl font-black leading-none">{stats.foldersCount}</div>
            <div className="text-xs text-gray-400 font-semibold mt-1">Folder Trees</div>
          </div>
        </GlassCard>

        <GlassCard className="p-4 flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
            <CloudDownload className="h-5 w-5" />
          </div>
          <div>
            <div className="text-2xl font-black leading-none flex items-center gap-1.5">
              <span>{stats.offlineReadyCount}</span>
              <span className="text-xs font-normal text-emerald-400/80">/ {stats.totalCount}</span>
            </div>
            <div className="text-xs text-gray-400 font-semibold mt-1">Available Offline</div>
          </div>
        </GlassCard>
      </div>

      {/* Filter and Control Bar */}
      <GlassCard className="p-4 space-y-4">
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
          {/* Search Input */}
          <div className="relative flex-1">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
            <Input
              type="text"
              placeholder="Search by name, project, folder, manufacturer, details or filename..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-10 pr-10 bg-white/5 border-white/10 text-white placeholder:text-gray-400 rounded-xl h-10 focus:border-sky-400 focus:ring-1 focus:ring-sky-400"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {/* Controls row */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Project Dropdown Selector */}
            <div className="flex items-center gap-1.5 bg-white/5 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-gray-300">
              <FolderKanban className="h-3.5 w-3.5 text-amber-400" />
              <span className="font-semibold text-gray-400">Project:</span>
              <select
                value={selectedProject}
                onChange={(e) => handleSelectProjectFilter(e.target.value)}
                className="appearance-none bg-transparent border-0 text-white font-medium text-xs focus:ring-0 cursor-pointer outline-none max-w-[150px] sm:max-w-[180px] truncate"
              >
                <option value="all" className="bg-slate-900 text-white">All Projects ({details.length})</option>
                <option value="none" className="bg-slate-900 text-white">General / Unassigned ({details.filter(d => !d.project_id).length})</option>
                {projects.map((p) => {
                  const pCount = details.filter(d => d.project_id === p.id).length;
                  return (
                    <option key={p.id} value={p.id} className="bg-slate-900 text-white">
                      {p.name} ({pCount})
                    </option>
                  );
                })}
              </select>
              <ChevronDown className="h-3 w-3 -ml-1 flex-shrink-0 text-gray-400 pointer-events-none" />
            </div>

            {/* Folder Dropdown Selector */}
            {allFolders.length > 0 && (
              <div className="flex items-center gap-1.5 bg-white/5 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-gray-300">
                <Folder className="h-3.5 w-3.5 text-teal-400" />
                <span className="font-semibold text-gray-400">Folder:</span>
                <select
                  value={selectedFolder}
                  onChange={(e) => setSelectedFolder(e.target.value)}
                  className="appearance-none bg-transparent border-0 text-white font-medium text-xs focus:ring-0 cursor-pointer outline-none max-w-[130px] sm:max-w-[160px] truncate"
                >
                  <option value="all" className="bg-slate-900 text-white">All Folders</option>
                  <option value="none" className="bg-slate-900 text-white">Root / Unfiled</option>
                  {allFolders.map((f) => {
                    const fCount = details.filter(d => d.folder_path === f).length;
                    return (
                      <option key={f} value={f} className="bg-slate-900 text-white">
                        {f} ({fCount})
                      </option>
                    );
                  })}
                </select>
                <ChevronDown className="h-3 w-3 -ml-1 flex-shrink-0 text-gray-400 pointer-events-none" />
              </div>
            )}

            {/* Sort Selector */}
            <div className="flex items-center gap-1.5 bg-white/5 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-gray-300">
              <ArrowUpDown className="h-3.5 w-3.5 text-sky-400" />
              <span className="font-semibold text-gray-400 hidden sm:inline">Sort:</span>
              <select
                value={sortField}
                onChange={(e) => setSortField(e.target.value)}
                className="appearance-none bg-transparent border-0 text-white font-medium text-xs focus:ring-0 cursor-pointer outline-none"
              >
                <option value="manufacturer_then_details" className="bg-slate-900 text-white">
                  Manufacturer → Details
                </option>
                <option value="project" className="bg-slate-900 text-white">
                  Project (A-Z)
                </option>
                <option value="folder" className="bg-slate-900 text-white">
                  Folder Hierarchy (A-Z)
                </option>
                <option value="name" className="bg-slate-900 text-white">
                  Detail Name (A-Z)
                </option>
                <option value="date_desc" className="bg-slate-900 text-white">
                  Date Added (Newest)
                </option>
                <option value="date_asc" className="bg-slate-900 text-white">
                  Date Added (Oldest)
                </option>
              </select>
              <ChevronDown className="h-3 w-3 -ml-1 flex-shrink-0 text-gray-400 pointer-events-none" />
            </div>

            {/* Type Filter */}
            <div className="flex items-center gap-1 bg-white/5 border border-white/10 rounded-xl p-1 text-xs">
              <button
                onClick={() => setFileTypeFilter("all")}
                className={`px-2.5 py-1 rounded-lg font-bold transition-colors ${
                  fileTypeFilter === "all" ? "bg-sky-500 text-white" : "text-gray-400 hover:text-white"
                }`}
              >
                All
              </button>
              <button
                onClick={() => setFileTypeFilter("pdf")}
                className={`px-2.5 py-1 rounded-lg font-bold transition-colors flex items-center gap-1 ${
                  fileTypeFilter === "pdf" ? "bg-red-500/80 text-white" : "text-gray-400 hover:text-white"
                }`}
              >
                <FileText className="h-3 w-3" />
                PDF
              </button>
              <button
                onClick={() => setFileTypeFilter("image")}
                className={`px-2.5 py-1 rounded-lg font-bold transition-colors flex items-center gap-1 ${
                  fileTypeFilter === "image" ? "bg-emerald-500/80 text-white" : "text-gray-400 hover:text-white"
                }`}
              >
                <ImageIcon className="h-3 w-3" />
                Images
              </button>
            </div>

            {/* View Mode Switcher */}
            <div className="flex flex-wrap items-center gap-1 max-w-full bg-white/5 border border-white/10 rounded-xl p-1 text-xs">
              <button
                onClick={() => handleSetViewMode("by_folder")}
                title="Group by Folder Structure"
                className={`p-1.5 rounded-lg transition-colors flex items-center gap-1 ${
                  viewMode === "by_folder" ? "bg-white/20 text-teal-400 font-bold" : "text-gray-400 hover:text-white"
                }`}
              >
                <FolderTree className="h-4 w-4" />
                <span className="text-[10px] font-bold">Folders</span>
              </button>
              <button
                onClick={() => handleSetViewMode("by_project")}
                title="Group by Project"
                className={`p-1.5 rounded-lg transition-colors flex items-center gap-1 ${
                  viewMode === "by_project" ? "bg-white/20 text-amber-400 font-bold" : "text-gray-400 hover:text-white"
                }`}
              >
                <FolderKanban className="h-4 w-4" />
                <span className="text-[10px] font-bold">Project</span>
              </button>
              <button
                onClick={() => handleSetViewMode("grouped")}
                title="Group by Manufacturer"
                className={`p-1.5 rounded-lg transition-colors flex items-center gap-1 ${
                  viewMode === "grouped" ? "bg-white/20 text-sky-400 font-bold" : "text-gray-400 hover:text-white"
                }`}
              >
                <Building2 className="h-4 w-4" />
                <span className="text-[10px] font-bold">Maker</span>
              </button>
              <button
                onClick={() => handleSetViewMode("grid")}
                title="Cards Grid"
                className={`p-1.5 rounded-lg transition-colors flex items-center gap-1 ${
                  viewMode === "grid" ? "bg-white/20 text-sky-400" : "text-gray-400 hover:text-white"
                }`}
              >
                <LayoutGrid className="h-4 w-4" />
                <span className="text-[10px] font-bold">Grid</span>
              </button>
              <button
                onClick={() => handleSetViewMode("list")}
                title="Table List"
                className={`p-1.5 rounded-lg transition-colors flex items-center gap-1 ${
                  viewMode === "list" ? "bg-white/20 text-sky-400" : "text-gray-400 hover:text-white"
                }`}
              >
                <List className="h-4 w-4" />
                <span className="text-[10px] font-bold">List</span>
              </button>
            </div>
          </div>
        </div>

        {/* Quick Filter Chips: Project Chips */}
        {projects.length > 0 && (
          <div className="flex items-center gap-2 overflow-x-auto pb-1 pt-1 scrollbar-none text-xs border-t border-white/5">
            <span className="text-gray-400 font-semibold flex items-center gap-1 flex-shrink-0">
              <FolderKanban className="h-3.5 w-3.5 text-amber-400" />
              Projects:
            </span>
            <button
              onClick={() => handleSelectProjectFilter("all")}
              className={`px-3 py-1 rounded-lg font-bold whitespace-nowrap transition-all border ${
                selectedProject === "all"
                  ? "bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-sm"
                  : "bg-white/5 text-gray-400 border-white/10 hover:text-white hover:bg-white/10"
              }`}
            >
              All ({details.length})
            </button>
            {projects.map((p) => {
              const count = details.filter((d) => d.project_id === p.id).length;
              if (count === 0 && selectedProject !== String(p.id)) return null;
              const isSelected = String(selectedProject) === String(p.id);
              return (
                <button
                  key={p.id}
                  onClick={() => handleSelectProjectFilter(isSelected ? "all" : String(p.id))}
                  className={`px-3 py-1 rounded-lg font-bold whitespace-nowrap transition-all border flex items-center gap-1.5 ${
                    isSelected
                      ? "bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-sm"
                      : "bg-white/5 text-gray-400 border-white/10 hover:text-white hover:bg-white/10"
                  }`}
                >
                  <span>{p.name}</span>
                  <span className="text-[10px] opacity-75 font-normal">({count})</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Quick Filter Chips: Folder Chips */}
        {allFolders.length > 0 && (
          <div className="flex items-center gap-2 overflow-x-auto pb-1 pt-1 scrollbar-none text-xs border-t border-white/5">
            <span className="text-gray-400 font-semibold flex items-center gap-1 flex-shrink-0">
              <Folder className="h-3.5 w-3.5 text-teal-400" />
              Folders:
            </span>
            <button
              onClick={() => setSelectedFolder("all")}
              className={`px-3 py-1 rounded-lg font-bold whitespace-nowrap transition-all border ${
                selectedFolder === "all"
                  ? "bg-teal-500/20 text-teal-300 border-teal-500/40 shadow-sm"
                  : "bg-white/5 text-gray-400 border-white/10 hover:text-white hover:bg-white/10"
              }`}
            >
              All Folders
            </button>
            {allFolders.map((f) => {
              const count = details.filter((d) => d.folder_path === f).length;
              const isSelected = selectedFolder === f;
              return (
                <button
                  key={f}
                  onClick={() => setSelectedFolder(isSelected ? "all" : f)}
                  className={`px-3 py-1 rounded-lg font-bold whitespace-nowrap transition-all border flex items-center gap-1.5 ${
                    isSelected
                      ? "bg-teal-500/20 text-teal-300 border-teal-500/40 shadow-sm"
                      : "bg-white/5 text-gray-400 border-white/10 hover:text-white hover:bg-white/10"
                  }`}
                >
                  <span>{f}</span>
                  <span className="text-[10px] opacity-75 font-normal">({count})</span>
                </button>
              );
            })}
          </div>
        )}
      </GlassCard>

      {/* Main Content Area */}
      {filteredAndSortedDetails.length === 0 ? (
        <GlassCard className="p-12 text-center flex flex-col items-center justify-center">
          <div className="p-4 rounded-2xl bg-white/5 border border-white/10 mb-4 text-sky-400">
            <HardHat className="h-12 w-12 opacity-80" />
          </div>
          <h3 className="text-xl font-bold text-white mb-2">No Construction Details Found</h3>
          <p className="text-gray-300 text-sm max-w-md mb-6">
            {searchQuery || selectedManufacturer !== "all" || selectedProject !== "all" || selectedFolder !== "all" || fileTypeFilter !== "all"
              ? "No construction details match your search or active filters. Try clearing your filters."
              : "Start by uploading your first technical construction detail, spec sheet, or entire drawing folder."}
          </p>
          {searchQuery || selectedManufacturer !== "all" || selectedProject !== "all" || selectedFolder !== "all" || fileTypeFilter !== "all" ? (
            <Button
              variant="outline"
              onClick={() => {
                setSearchQuery("");
                setSelectedManufacturer("all");
                handleSelectProjectFilter("all");
                setSelectedFolder("all");
                setFileTypeFilter("all");
              }}
              className="border-white/20 hover:bg-white/10 text-white"
            >
              Clear Filters
            </Button>
          ) : (
            <Button
              onClick={() => handleOpenUploadModal()}
              className="bg-gradient-to-r from-sky-500 to-blue-600 text-white font-bold px-6 py-2 rounded-xl"
            >
              <Plus className="h-4 w-4 mr-2" />
              Upload First Detail
            </Button>
          )}
        </GlassCard>
      ) : viewMode === "by_folder" ? (
        /* ================= HIERARCHICAL PROJECT FOLDERS VIEW ================= */
        <div className="space-y-6">
          {/* Header toolbar for Folders */}
          <div className="flex items-center justify-between pb-1 px-1">
            <div className="flex items-center gap-2">
              <FolderTree className="h-5 w-5 text-teal-400" />
              <span className="text-sm font-bold text-white">
                {groupedFolderTree.reduce((acc, [, r]) => acc + r.childEntries.length, 0)} Folders
                {activeProjectMeta ? ` in ${activeProjectMeta.name}` : ""}
              </span>
              <span className="text-xs text-gray-400 font-normal">
                ({filteredAndSortedDetails.length} drawings total)
              </span>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <button
                type="button"
                onClick={handleExpandAllFolders}
                className="text-teal-400 hover:text-teal-300 font-semibold hover:underline"
              >
                Expand All
              </button>
              <span className="text-gray-600">•</span>
              <button
                type="button"
                onClick={handleCollapseAllFolders}
                className="text-gray-400 hover:text-white font-semibold hover:underline"
              >
                Collapse All
              </button>
            </div>
          </div>

          {/* Grouped by Package / Root Title (e.g. "Parliament details") */}
          {groupedFolderTree.map(([rootTitle, rootData]) => {
            const rootItems = rootData.allItems;
            const rootOfflineCount = rootItems.filter((d) => offlineIds.has(d.id)).length;
            const allRootOffline = rootItems.length > 0 && rootOfflineCount === rootItems.length;

            return (
              <div key={rootTitle} className="space-y-3 p-4 rounded-3xl bg-slate-900/50 border border-teal-500/20 shadow-xl backdrop-blur-md">
                {/* Package / Title Banner */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-white/10 gap-2">
                  <div className="flex items-center gap-3">
                    <div className="p-2.5 rounded-2xl bg-teal-500/20 text-teal-300 border border-teal-500/30">
                      <FolderTree className="h-5 w-5" />
                    </div>
                    <div>
                      <h2 className="text-lg sm:text-xl font-bold text-white flex items-center gap-2 flex-wrap">
                        <span>{rootTitle}</span>
                        <Badge className="bg-teal-500/20 text-teal-300 border-teal-500/30 text-xs px-2.5 py-0.5 font-bold">
                          {rootData.totalDrawings} {rootData.totalDrawings === 1 ? "drawing" : "drawings"}
                        </Badge>
                      </h2>
                      <p className="text-xs text-teal-300/70 font-medium mt-0.5">
                        {rootData.childEntries.length} {rootData.childEntries.length === 1 ? "folder" : "folders"} inside
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      onClick={() => handleBatchMakeOffline(rootItems)}
                      className={`text-xs h-8 px-3 rounded-xl font-semibold flex items-center gap-1.5 transition-all ${
                        allRootOffline
                          ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/30"
                          : "bg-emerald-600 hover:bg-emerald-500 text-white"
                      }`}
                    >
                      {allRootOffline ? (
                        <>
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                          <span>All Offline ({rootOfflineCount})</span>
                        </>
                      ) : (
                        <>
                          <CloudDownload className="h-3.5 w-3.5" />
                          <span>Make All Offline ({rootData.totalDrawings})</span>
                        </>
                      )}
                    </Button>
                    {user && isOnline && (() => {
                      const pkgFolder = describeFolder(rootTitle);
                      return (
                        <FolderMenu
                          folder={pkgFolder}
                          isOpen={openFolderMenu === pkgFolder.key}
                          onToggle={() => setOpenFolderMenu(openFolderMenu === pkgFolder.key ? null : pkgFolder.key)}
                          onClose={() => setOpenFolderMenu(null)}
                          canManage={isAdmin}
                          onUploadHere={handleUploadHere}
                          onAction={openFolderAction}
                        />
                      );
                    })()}
                  </div>
                </div>

                {/* Subfolder Cards Underneath (e.g. Fs, G, 1, 2, B...) */}
                <div className="space-y-2.5 pt-1">
                  {rootData.childEntries.map(([, node]) => renderFolderNode(rootTitle, node))}
                </div>
              </div>
            );
          })}
        </div>
      ) : viewMode === "by_project" ? (
        /* ================= GROUPED BY PROJECT VIEW ================= */
        <div className="space-y-6">
          {Object.entries(groupedByProject).map(([pName, group]) => {
            const isCollapsed = !!collapsedGroups[`proj_${pName}`];
            const groupOfflineCount = group.items.filter(d => offlineIds.has(d.id)).length;
            const allGroupOffline = group.items.length > 0 && groupOfflineCount === group.items.length;

            return (
              <div key={pName} className="space-y-3">
                <div
                  onClick={() => toggleGroupCollapse(`proj_${pName}`)}
                  className="flex flex-col sm:flex-row sm:items-center justify-between p-3.5 bg-gradient-to-r from-amber-500/10 via-white/5 to-white/10 backdrop-blur-xl border border-white/15 rounded-xl cursor-pointer hover:bg-white/15 transition-all group gap-2"
                >
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-lg bg-amber-500/20 text-amber-400 border border-amber-500/30">
                      <FolderKanban className="h-5 w-5" />
                    </div>
                    <div>
                      <h2 className="text-lg font-bold text-white group-hover:text-amber-300 transition-colors flex items-center gap-2">
                        {pName}
                        <Badge className="bg-amber-500/20 text-amber-300 border-amber-500/30 text-xs px-2 py-0.5">
                          {group.items.length} {group.items.length === 1 ? "detail" : "details"}
                        </Badge>
                      </h2>
                    </div>
                  </div>

                  <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                    {isAdmin && group.projectId && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleOpenShareModal(group.projectId)}
                        className="text-xs h-8 px-3 rounded-lg border-sky-500/30 bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 font-semibold flex items-center gap-1.5"
                      >
                        <Users className="h-3.5 w-3.5 text-sky-400" />
                        <span>Assign Users</span>
                      </Button>
                    )}

                    <Button
                      size="sm"
                      onClick={() => handleBatchMakeOffline(group.items)}
                      className={`text-xs h-8 px-3 rounded-lg font-semibold flex items-center gap-1.5 transition-all ${
                        allGroupOffline
                          ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/30"
                          : "bg-emerald-600 hover:bg-emerald-500 text-white"
                      }`}
                    >
                      {allGroupOffline ? (
                        <>
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                          <span>Offline Ready ({groupOfflineCount})</span>
                        </>
                      ) : (
                        <>
                          <CloudDownload className="h-3.5 w-3.5" />
                          <span>Make Project Offline ({group.items.length})</span>
                        </>
                      )}
                    </Button>

                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => toggleGroupCollapse(`proj_${pName}`)}
                      className="text-gray-400 hover:text-white rounded-lg h-8 w-8"
                    >
                      {isCollapsed ? <ChevronRight className="h-5 w-5" /> : <ChevronDown className="h-5 w-5" />}
                    </Button>
                  </div>
                </div>

                <AnimatePresence>
                  {!isCollapsed && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.2 }}
                      className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4"
                    >
                      {group.items.map((item) => (
                        <DetailCard
                          key={item.id}
                          item={item}
                          getFileBadge={getFileBadge}
                          isOffline={offlineIds.has(item.id)}
                          onToggleOffline={(e) => handleToggleOffline(item, e)}
                          onAction={handleAction}
                          onEdit={() => handleOpenEdit(item)}
                          onDelete={() => handleDelete(item)}
                          onFilterProject={() => handleSelectProjectFilter(String(item.project_id))}
                          onFilterFolder={(f) => setSelectedFolder(f)}
                        />
                      ))}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </div>
      ) : viewMode === "grouped" ? (
        /* ================= GROUPED BY MANUFACTURER VIEW ================= */
        <div className="space-y-6">
          {Object.entries(groupedByManufacturer).map(([manuf, items]) => {
            const isCollapsed = !!collapsedGroups[manuf];
            const groupOfflineCount = items.filter(d => offlineIds.has(d.id)).length;
            const allGroupOffline = items.length > 0 && groupOfflineCount === items.length;

            return (
              <div key={manuf} className="space-y-3">
                <div
                  onClick={() => toggleGroupCollapse(manuf)}
                  className="flex items-center justify-between p-3.5 bg-white/10 backdrop-blur-xl border border-white/15 rounded-xl cursor-pointer hover:bg-white/15 transition-all group"
                >
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-lg bg-sky-500/20 text-sky-400 border border-sky-500/30">
                      <Building2 className="h-5 w-5" />
                    </div>
                    <div>
                      <h2 className="text-lg font-bold text-white group-hover:text-sky-300 transition-colors flex items-center gap-2">
                        {manuf}
                        <Badge className="bg-sky-500/20 text-sky-300 border-sky-500/30 text-xs px-2 py-0.5">
                          {items.length} {items.length === 1 ? "detail" : "details"}
                        </Badge>
                      </h2>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleBatchMakeOffline(items);
                      }}
                      className={`text-xs h-7 px-2.5 rounded-lg font-semibold flex items-center gap-1.5 transition-all ${
                        allGroupOffline
                          ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                          : "bg-white/10 hover:bg-emerald-600 text-gray-300 hover:text-white"
                      }`}
                    >
                      <CloudDownload className="h-3 w-3" />
                      <span className="hidden sm:inline">Make Offline</span>
                    </Button>
                    <span className="text-xs hidden sm:inline font-medium text-gray-400">
                      {isCollapsed ? "Expand" : "Collapse"}
                    </span>
                    {isCollapsed ? (
                      <ChevronRight className="h-5 w-5 text-gray-400 group-hover:text-white" />
                    ) : (
                      <ChevronDown className="h-5 w-5 text-gray-400 group-hover:text-white" />
                    )}
                  </div>
                </div>

                <AnimatePresence>
                  {!isCollapsed && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.2 }}
                      className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4"
                    >
                      {items.map((item) => (
                        <DetailCard
                          key={item.id}
                          item={item}
                          getFileBadge={getFileBadge}
                          isOffline={offlineIds.has(item.id)}
                          onToggleOffline={(e) => handleToggleOffline(item, e)}
                          onAction={handleAction}
                          onEdit={() => handleOpenEdit(item)}
                          onDelete={() => handleDelete(item)}
                          onFilterProject={() => item.project_id && handleSelectProjectFilter(String(item.project_id))}
                          onFilterFolder={(f) => setSelectedFolder(f)}
                        />
                      ))}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </div>
      ) : viewMode === "grid" ? (
        /* ================= CARDS GRID VIEW ================= */
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredAndSortedDetails.map((item) => (
            <DetailCard
              key={item.id}
              item={item}
              getFileBadge={getFileBadge}
              isOffline={offlineIds.has(item.id)}
              onToggleOffline={(e) => handleToggleOffline(item, e)}
              onAction={handleAction}
              onEdit={() => handleOpenEdit(item)}
              onDelete={() => handleDelete(item)}
              onFilterProject={() => item.project_id && handleSelectProjectFilter(String(item.project_id))}
              onFilterFolder={(f) => setSelectedFolder(f)}
            />
          ))}
        </div>
      ) : (
        /* ================= DENSE TABLE LIST VIEW ================= */
        <GlassCard className="p-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-white/10 bg-black/20 text-gray-400 text-xs font-bold uppercase tracking-wider">
                  <th className="py-3.5 px-4">Offline</th>
                  <th className="py-3.5 px-4">Project</th>
                  <th className="py-3.5 px-4">Folder</th>
                  <th className="py-3.5 px-4">Manufacturer</th>
                  <th className="py-3.5 px-4">Detail Name</th>
                  <th className="py-3.5 px-4 hidden md:table-cell">Specifications</th>
                  <th className="py-3.5 px-4">Type</th>
                  <th className="py-3.5 px-4 hidden sm:table-cell">Date Added</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {filteredAndSortedDetails.map((item) => {
                  const badge = getFileBadge(item.filename, item.mime_type);
                  const Icon = badge.icon;
                  const isCached = offlineIds.has(item.id);

                  return (
                    <tr key={item.id} className="hover:bg-white/5 transition-colors group">
                      <td className="py-3 px-4">
                        <button
                          onClick={(e) => handleToggleOffline(item, e)}
                          title={isCached ? "Saved offline (click to remove)" : "Click to make available offline"}
                          className={`p-1.5 rounded-lg border transition-colors ${
                            isCached
                              ? "bg-emerald-500/20 text-emerald-400 border-emerald-500/30"
                              : "bg-white/5 text-gray-500 hover:text-emerald-400 border-white/10"
                          }`}
                        >
                          {isCached ? <CheckCircle2 className="h-4 w-4" /> : <CloudDownload className="h-4 w-4" />}
                        </button>
                      </td>
                      <td className="py-3 px-4 font-semibold text-amber-400 whitespace-nowrap">
                        {item.project_name ? (
                          <span
                            onClick={() => handleSelectProjectFilter(String(item.project_id))}
                            className="cursor-pointer hover:underline flex items-center gap-1"
                          >
                            <FolderKanban className="h-3.5 w-3.5" />
                            {item.project_name}
                          </span>
                        ) : (
                          <span className="text-gray-500 text-xs italic">General</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-teal-300 text-xs whitespace-nowrap">
                        {item.folder_path ? (
                          <span
                            onClick={() => setSelectedFolder(item.folder_path)}
                            className="cursor-pointer hover:underline flex items-center gap-1 font-mono text-[11px]"
                          >
                            <Folder className="h-3.5 w-3.5 text-teal-400" />
                            {item.folder_path}
                          </span>
                        ) : (
                          <span className="text-gray-500 italic">Root</span>
                        )}
                      </td>
                      <td className="py-3 px-4 font-bold text-sky-400">
                        {item.manufacturer}
                      </td>
                      <td className="py-3 px-4 font-semibold text-white">
                        <button
                          type="button"
                          onClick={(e) => handleOpenDrawing(item, e)}
                          className="flex items-center gap-2 hover:text-teal-300 transition-colors cursor-pointer text-left"
                          title={`Open ${item.filename || item.name} in viewer`}
                        >
                          <Icon className="h-4 w-4 text-gray-400 group-hover:text-teal-400" />
                          <span>{item.name}</span>
                        </button>
                      </td>
                      <td className="py-3 px-4 text-gray-300 hidden md:table-cell max-w-xs truncate">
                        {item.details || <span className="text-gray-500 italic">No notes</span>}
                      </td>
                      <td className="py-3 px-4">
                        <Badge className={`${badge.color} text-[10px] px-2 py-0.5 border`}>
                          {badge.label}
                        </Badge>
                      </td>
                      <td className="py-3 px-4 text-gray-400 text-xs hidden sm:table-cell whitespace-nowrap">
                        {item.created_at ? format(new Date(item.created_at), "dd MMM yyyy") : "—"}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={(e) => handleOpenDrawing(item, e)}
                            title="Open in Drawing Viewer"
                            className="text-gray-400 hover:text-teal-400 rounded-full h-8 w-8"
                          >
                            <ExternalLink className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleOpenEdit(item)}
                            title="Edit"
                            className="text-gray-400 hover:text-white rounded-full h-8 w-8"
                          >
                            <Edit className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleAction(item, "download")}
                            title="Download"
                            className="text-gray-400 hover:text-emerald-400 rounded-full h-8 w-8"
                          >
                            <Download className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleDelete(item)}
                            title="Delete"
                            className="text-gray-400 hover:text-rose-400 rounded-full h-8 w-8"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </GlassCard>
      )}

      {/* ================= MODAL: ADD / UPLOAD DETAIL & FOLDER ================= */}
      <AnimatePresence>
        {isUploadModalOpen && (
          <ModalOverlay onClose={() => !isUploading && setIsUploadModalOpen(false)}>
            <ModalContent onClose={() => !isUploading && setIsUploadModalOpen(false)} className="w-full max-w-xl">
              <div className="flex items-center justify-between pb-3 border-b border-white/10 mb-4">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-sky-500/20 text-sky-400 border border-sky-500/30">
                    <Upload className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-xl font-bold text-white">Upload Construction Drawings</h2>
                    <p className="text-xs text-gray-400">Upload single detail or entire folders with preserved hierarchy</p>
                  </div>
                </div>
                <button
                  onClick={() => !isUploading && setIsUploadModalOpen(false)}
                  className="p-1 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 transition-colors"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {/* Mode Switcher Tabs */}
              <div className="flex rounded-xl bg-white/5 p-1 border border-white/10 mb-5">
                <button
                  type="button"
                  disabled={isUploading}
                  onClick={() => setUploadMode("single")}
                  className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-2 ${
                    uploadMode === "single"
                      ? "bg-sky-500 text-white shadow-md shadow-sky-500/25"
                      : "text-gray-400 hover:text-white"
                  } ${isUploading ? "opacity-50 cursor-not-allowed" : ""}`}
                >
                  <FileText className="h-4 w-4" />
                  Single Drawing
                </button>
                <button
                  type="button"
                  disabled={isUploading}
                  onClick={() => setUploadMode("folder")}
                  className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-2 ${
                    uploadMode === "folder"
                      ? "bg-sky-500 text-white shadow-md shadow-sky-500/25"
                      : "text-gray-400 hover:text-white"
                  } ${isUploading ? "opacity-50 cursor-not-allowed" : ""}`}
                >
                  <FolderUp className="h-4 w-4" />
                  Upload Entire Folder
                </button>
              </div>

              {uploadMode === "single" ? (
                /* SINGLE FILE UPLOAD FORM */
                <form onSubmit={handleUploadSubmit} className="space-y-4">
                  {/* File Drop Area */}
                  <div className="space-y-1.5">
                    <Label className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                      File (PDF, JPG, PNG, WEBP, etc.) *
                    </Label>
                    <div
                      onDragOver={(e) => { e.preventDefault(); setIsDragOver(true); }}
                      onDragLeave={() => setIsDragOver(false)}
                      onDrop={handleDrop}
                      onClick={() => fileInputRef.current?.click()}
                      className={`border-2 border-dashed rounded-2xl p-6 text-center cursor-pointer transition-all duration-200 ${
                        isDragOver
                          ? "border-sky-400 bg-sky-500/10 scale-[1.01]"
                          : uploadFile
                          ? "border-emerald-500/50 bg-emerald-500/10"
                          : "border-white/20 bg-white/5 hover:border-sky-400/50 hover:bg-white/10"
                      }`}
                    >
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".pdf,.jpg,.jpeg,.png,.webp,.svg,.gif,.bmp,.doc,.docx"
                        onChange={(e) => handleFileSelect(e.target.files?.[0])}
                        className="hidden"
                      />

                      {uploadFile ? (
                        <div className="flex items-center justify-center gap-4">
                          {filePreviewUrl ? (
                            <img
                              src={filePreviewUrl}
                              alt="Preview"
                              className="h-16 w-16 object-cover rounded-xl border border-white/20 shadow-md"
                            />
                          ) : (
                            <div className="p-3.5 rounded-xl bg-red-500/20 text-red-400 border border-red-500/30">
                              <FileText className="h-8 w-8" />
                            </div>
                          )}
                          <div className="text-left">
                            <p className="font-bold text-white text-sm truncate max-w-[240px] sm:max-w-xs">
                              {uploadFile.name}
                            </p>
                            <p className="text-xs text-gray-400 mt-0.5">
                              {(uploadFile.size / 1024).toFixed(1)} KB • {uploadFile.type || "Document"}
                            </p>
                            <span className="text-[11px] text-sky-400 font-semibold hover:underline mt-1 inline-block">
                              Click to change file
                            </span>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <div className="mx-auto w-12 h-12 rounded-2xl bg-sky-500/10 border border-sky-500/20 text-sky-400 flex items-center justify-center">
                            <Upload className="h-6 w-6" />
                          </div>
                          <div>
                            <p className="font-bold text-sm text-white">
                              Click to browse or drag & drop file here
                            </p>
                            <p className="text-xs text-gray-400 mt-1">
                              Supports PDF documents, technical drawings & high-res images
                            </p>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Detail Name */}
                  <div className="space-y-1.5">
                    <Label htmlFor="upload-name" className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                      Detail Name *
                    </Label>
                    <Input
                      id="upload-name"
                      required
                      placeholder="e.g. Cavity Wall Tie Detail, Slab Edge Spec, Lintel Detail"
                      value={uploadName}
                      onChange={(e) => setUploadName(e.target.value)}
                      className="bg-white/5 border-white/15 text-white placeholder:text-gray-500 rounded-xl h-11 focus:border-sky-400"
                    />
                  </div>

                  {/* Project Selection Dropdown */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="upload-project" className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                        Assign to Project (Optional)
                      </Label>
                      <span className="text-[11px] text-amber-400 font-medium">Allows filtering by project</span>
                    </div>
                    <select
                      id="upload-project"
                      value={uploadProjectId}
                      onChange={(e) => setUploadProjectId(e.target.value)}
                      className="w-full bg-slate-800 border border-white/15 text-white rounded-xl h-11 px-3 focus:border-sky-400 outline-none"
                    >
                      <option value="">No Project (General Specification)</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} {p.client ? `(${p.client})` : ""}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Destination folder + optional new subfolder */}
                  <div className="space-y-1.5">
                    <Label htmlFor="upload-dest" className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                      Save into folder
                    </Label>
                    <FolderDestinationSelect
                      id="upload-dest"
                      value={uploadDestFolder}
                      onChange={setUploadDestFolder}
                      options={folderOptionsFor(uploadProjectId)}
                    />
                    <Input
                      id="upload-new-sub"
                      placeholder={uploadDestFolder ? "New subfolder inside it (optional)" : "New folder / package name (optional)"}
                      value={uploadNewSubfolder}
                      onChange={(e) => setUploadNewSubfolder(e.target.value)}
                      className="bg-white/5 border-white/15 text-white placeholder:text-gray-500 rounded-xl h-11 focus:border-sky-400"
                    />
                    <p className="text-[11px] text-gray-400">
                      Will be saved in:{" "}
                      <span className="font-mono text-sky-300">
                        {prettyPath(joinPath(uploadDestFolder, uploadNewSubfolder)) || "No folder"}
                      </span>
                    </p>
                  </div>

                  {/* Manufacturer */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="upload-manuf" className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                        Manufacturer *
                      </Label>
                      <span className="text-[11px] text-gray-400">Type or pick from below</span>
                    </div>
                    <Input
                      id="upload-manuf"
                      required
                      placeholder="e.g. Kingspan, Catnic, Rockwool, Knauf, Sika"
                      value={uploadManufacturer}
                      onChange={(e) => setUploadManufacturer(e.target.value)}
                      className="bg-white/5 border-white/15 text-white placeholder:text-gray-500 rounded-xl h-11 focus:border-sky-400"
                    />

                    {/* Suggestion Chips */}
                    <div className="flex flex-wrap gap-1.5 pt-1 max-h-20 overflow-y-auto">
                      {suggestedManufacturers.slice(0, 8).map((m) => (
                        <button
                          type="button"
                          key={m}
                          onClick={() => setUploadManufacturer(m)}
                          className={`text-[11px] px-2.5 py-0.5 rounded-lg border font-medium transition-colors ${
                            uploadManufacturer.toLowerCase() === m.toLowerCase()
                              ? "bg-sky-500 text-white border-sky-400"
                              : "bg-white/5 text-gray-400 border-white/10 hover:text-white hover:bg-white/10"
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Details / Specifications */}
                  <div className="space-y-1.5">
                    <Label htmlFor="upload-details" className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                      Specifications / Details (Optional)
                    </Label>
                    <Textarea
                      id="upload-details"
                      rows={2}
                      placeholder="e.g. 100mm cavity insulation, fire rated to class A1..."
                      value={uploadDetailsText}
                      onChange={(e) => setUploadDetailsText(e.target.value)}
                      className="bg-white/5 border-white/15 text-white placeholder:text-gray-500 rounded-xl focus:border-sky-400 resize-none text-xs"
                    />
                  </div>

                  {/* Modal Actions */}
                  <div className="flex items-center justify-end gap-3 pt-3 border-t border-white/10">
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={isUploading}
                      onClick={() => setIsUploadModalOpen(false)}
                      className="text-gray-400 hover:text-white hover:bg-white/10 rounded-xl"
                    >
                      Cancel
                    </Button>
                    <Button
                      type="submit"
                      disabled={isUploading || !uploadFile || !uploadName.trim() || !uploadManufacturer.trim()}
                      className="bg-gradient-to-r from-sky-500 to-blue-600 hover:from-sky-400 hover:to-blue-500 text-white font-bold rounded-xl px-5 h-11 flex items-center gap-2"
                    >
                      {isUploading ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          <span>Uploading...</span>
                        </>
                      ) : (
                        <>
                          <Upload className="h-4 w-4" />
                          <span>Upload Detail</span>
                        </>
                      )}
                    </Button>
                  </div>
                </form>
              ) : (
                /* FOLDER UPLOAD FORM (PDF DRAWINGS ONLY) */
                <form onSubmit={handleFolderUploadSubmit} className="space-y-4">
                  {/* Folder Drop / Picker Box */}
                  <div className="space-y-1.5">
                    <Label className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                      Select Folder (PDF Drawings Only) *
                    </Label>
                    <div
                      onClick={() => !isUploading && folderInputRef.current?.click()}
                      className={`border-2 border-dashed rounded-2xl p-6 text-center transition-all duration-200 ${
                        isUploading
                          ? "border-white/10 bg-white/5 opacity-60 cursor-not-allowed"
                          : folderFiles.length > 0
                          ? "border-teal-500/50 bg-teal-500/10 cursor-pointer"
                          : "border-sky-400/40 bg-sky-500/5 hover:border-sky-400 hover:bg-sky-500/10 cursor-pointer"
                      }`}
                    >
                      <input
                        ref={folderInputRef}
                        type="file"
                        webkitdirectory=""
                        directory=""
                        multiple
                        accept=".pdf"
                        disabled={isUploading}
                        onChange={handleFolderSelect}
                        className="hidden"
                      />

                      <div className="mx-auto w-12 h-12 rounded-2xl bg-teal-500/15 text-teal-400 flex items-center justify-center mb-2">
                        <FolderUp className="h-6 w-6" />
                      </div>

                      {folderFiles.length > 0 ? (
                        <div>
                          <p className="font-bold text-white text-base">
                            {folderFiles.length} PDF drawings selected across {folderSummary.length} folders
                          </p>
                          {!isUploading && (
                            <span className="text-[11px] text-teal-400 font-semibold hover:underline mt-1 inline-block">
                              Click to select a different folder
                            </span>
                          )}
                        </div>
                      ) : (
                        <div>
                          <p className="font-bold text-white text-sm">
                            Click to select a folder from your computer
                          </p>
                          <p className="text-xs text-gray-400 mt-1 max-w-sm mx-auto">
                            All PDF drawings will be imported automatically with their names and folder hierarchy intact. No extra typing required!
                          </p>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Live Upload Progress Meter */}
                  {uploadProgress.active && (
                    <div className="rounded-2xl bg-slate-900/90 border border-teal-500/30 p-4 space-y-3.5 shadow-xl">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2.5">
                          <div className="p-2 rounded-xl bg-teal-500/20 text-teal-400 border border-teal-500/30">
                            <Loader2 className="h-5 w-5 animate-spin" />
                          </div>
                          <div>
                            <h4 className="text-sm font-bold text-white flex items-center gap-2">
                              Uploading Drawings
                              <span className="text-xs px-2 py-0.5 rounded-full bg-teal-500/20 text-teal-300 font-mono">
                                {uploadProgress.current} / {uploadProgress.total}
                              </span>
                            </h4>
                            <p className="text-xs text-teal-300/80 font-medium">
                              {uploadProgress.total - uploadProgress.current > 0
                                ? `${uploadProgress.total - uploadProgress.current} drawings left to upload`
                                : "Finalizing upload & offline cache..."}
                            </p>
                          </div>
                        </div>
                        <div className="text-right">
                          <span className="text-2xl font-black text-teal-400 font-mono">
                            {uploadProgress.percent}%
                          </span>
                          <div className="text-[11px] text-gray-400 font-mono">
                            {formatBytes(uploadProgress.loadedBytes)} / {formatBytes(uploadProgress.totalBytes)}
                          </div>
                        </div>
                      </div>

                      {/* Animated Progress Bar */}
                      <div className="w-full bg-black/50 rounded-full h-3 p-0.5 border border-white/10 overflow-hidden">
                        <div
                          className="bg-gradient-to-r from-teal-500 via-emerald-400 to-teal-300 h-full rounded-full transition-all duration-300 shadow-sm shadow-teal-500/50"
                          style={{ width: `${uploadProgress.percent}%` }}
                        />
                      </div>

                      {/* Current File and Saved Count */}
                      <div className="flex items-center justify-between text-xs bg-black/30 rounded-xl px-3 py-2 border border-white/5">
                        <div className="flex items-center gap-2 min-w-0 pr-2">
                          <FileText className="h-4 w-4 text-teal-400 shrink-0" />
                          <span className="text-gray-300 truncate font-mono text-[11px]">
                            {uploadProgress.currentFileName || "Processing drawing..."}
                          </span>
                        </div>
                        <span className="text-[11px] text-emerald-400 font-semibold shrink-0 flex items-center gap-1">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {uploadProgress.successCount} saved
                        </span>
                      </div>

                      {/* Background / Sleep Resilience Note */}
                      <div className="flex items-center justify-center gap-1.5 text-[11px] text-teal-300/80 bg-teal-500/10 rounded-xl py-1.5 px-3 border border-teal-500/20 text-center">
                        <Smartphone className="h-3.5 w-3.5 shrink-0 text-teal-400" />
                        <span>
                          {uploadProgress.isPaused
                            ? "App backgrounded — upload will resume automatically upon return"
                            : "Keep this tab open while uploading. Each drawing is saved and cached immediately."}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Failed Drawings Notice if any failed and upload completed */}
                  {!uploadProgress.active && uploadProgress.errorFiles.length > 0 && (
                    <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-bold text-amber-300 uppercase tracking-wider flex items-center gap-1.5">
                          <AlertTriangle className="h-4 w-4 text-amber-400" />
                          {uploadProgress.errorFiles.length} Drawings Could Not Be Uploaded:
                        </p>
                        <Button
                          type="button"
                          size="sm"
                          onClick={handleRetryFailed}
                          className="bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-xs h-7 px-2.5 rounded-lg border border-amber-500/30"
                        >
                          Retry Failed
                        </Button>
                      </div>
                      <div className="max-h-28 overflow-y-auto space-y-1">
                        {uploadProgress.errorFiles.map((errItem, idx) => (
                          <div key={idx} className="flex items-center justify-between text-xs text-gray-300 bg-black/30 px-2.5 py-1 rounded">
                            <span className="font-mono text-[11px] truncate max-w-[260px]">{errItem.name}</span>
                            <span className="text-amber-400 text-[10px]">{errItem.error}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Folder Breakdown Summary (only show when not actively uploading) */}
                  {!uploadProgress.active && folderSummary.length > 0 && (
                    <div className="p-3.5 rounded-xl bg-white/5 border border-white/10 max-h-44 overflow-y-auto space-y-1.5">
                      <p className="text-xs font-bold text-teal-300 uppercase tracking-wider">Will be saved as:</p>
                      {folderSummary.map(({ folder, count }) => (
                        <div key={folder} className="flex items-center justify-between text-xs text-gray-300 px-2 py-1 rounded bg-black/25">
                          <span className="flex items-center gap-1.5 truncate max-w-[300px]">
                            <Folder className="h-3.5 w-3.5 text-teal-400 shrink-0" />
                            <span className="font-mono text-[11px] truncate">
                              {prettyPath(joinPath(folderDestFolder, folder === "Root" ? "" : folder)) || "No folder"}
                            </span>
                          </span>
                          <span className="text-gray-400 font-semibold text-[11px] whitespace-nowrap">{count} PDF drawings</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Project Selector (only show when not actively uploading) */}
                  {!uploadProgress.active && (
                    <div className="space-y-1.5">
                      <Label htmlFor="folder-project" className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                        Assign Folder to Project (Optional)
                      </Label>
                      <select
                        id="folder-project"
                        value={folderProjectId}
                        disabled={isUploading}
                        onChange={(e) => setFolderProjectId(e.target.value)}
                        className="w-full bg-slate-800 border border-white/15 text-white rounded-xl h-11 px-3 focus:border-teal-400 outline-none"
                      >
                        <option value="">No Project (General Specifications)</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} {p.client ? `(${p.client})` : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {/* Destination: put the picked folder inside an existing one */}
                  {!uploadProgress.active && (
                    <div className="space-y-1.5">
                      <Label htmlFor="folder-dest" className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                        Put it inside folder
                      </Label>
                      <FolderDestinationSelect
                        id="folder-dest"
                        value={folderDestFolder}
                        disabled={isUploading}
                        onChange={setFolderDestFolder}
                        options={folderOptionsFor(folderProjectId)}
                        topLabel="Top level (as its own package)"
                      />
                      <p className="text-[11px] text-gray-400">
                        e.g. pick <span className="font-mono">Parliament details</span> and a phone folder called{" "}
                        <span className="font-mono">Roof</span> becomes{" "}
                        <span className="font-mono text-teal-300">Parliament details › Roof</span>.
                      </p>
                    </div>
                  )}

                  {/* Modal Actions */}
                  <div className="flex items-center justify-end gap-3 pt-3 border-t border-white/10">
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={isUploading}
                      onClick={() => {
                        setIsUploadModalOpen(false);
                        setUploadProgress((prev) => ({ ...prev, active: false, errorFiles: [], failedCount: 0 }));
                      }}
                      className="text-gray-400 hover:text-white hover:bg-white/10 rounded-xl"
                    >
                      {uploadProgress.errorFiles.length > 0 ? "Dismiss" : "Cancel"}
                    </Button>

                    {uploadProgress.active ? (
                      <Button
                        type="button"
                        disabled
                        className="bg-gradient-to-r from-teal-500 to-emerald-600 text-white font-bold rounded-xl px-5 h-11 flex items-center gap-2 opacity-95 cursor-not-allowed shadow-lg shadow-teal-500/20"
                      >
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Uploading {uploadProgress.current} of {uploadProgress.total} ({uploadProgress.percent}%)...</span>
                      </Button>
                    ) : uploadProgress.errorFiles.length > 0 ? (
                      <Button
                        type="button"
                        onClick={handleRetryFailed}
                        className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded-xl px-5 h-11 flex items-center gap-2 shadow-lg shadow-amber-500/20"
                      >
                        <RefreshCw className="h-4 w-4" />
                        <span>Retry {uploadProgress.errorFiles.length} Failed Drawings</span>
                      </Button>
                    ) : (
                      <Button
                        type="submit"
                        disabled={isUploading || folderFiles.length === 0}
                        className="bg-gradient-to-r from-teal-500 to-emerald-600 hover:from-teal-400 hover:to-emerald-500 text-white font-bold rounded-xl px-5 h-11 flex items-center gap-2"
                      >
                        <FolderUp className="h-4 w-4" />
                        <span>
                          {folderFiles.length > 0 
                            ? `Upload ${folderFiles.length} PDF Drawings`
                            : "Select a Folder to Upload"}
                        </span>
                      </Button>
                    )}
                  </div>
                </form>
              )}
            </ModalContent>
          </ModalOverlay>
        )}
      </AnimatePresence>

      {/* ================= MODAL: FOLDER ACTION (rename / move / delete) ================= */}
      <AnimatePresence>
        {folderAction && (() => {
          const { type, folder } = folderAction;
          const busy = !!folderActionProgress;
          const plan = type === "delete" ? { error: null, changes: [] } : planFolderChanges();
          const nestedCount =
            folder.kind === "loose" ? 0 : folder.items.filter((d) => normPath(d.folder_path) !== folder.base && normPath(d.folder_path).startsWith(folder.base + "/")).length;
          const renameTarget = type === "rename" ? joinPath(folder.parent, folderActionName.trim()) : "";
          const renameMerges =
            type === "rename" && !plan.error && folderPrefixesByProject.all.includes(renameTarget);
          const moveDest =
            folderActionDest === "__new__" ? normPath(folderActionNewPackage) : normPath(folderActionDest);
          const moveResult = folder.kind === "loose" ? moveDest : joinPath(moveDest, folder.name);
          const titles = { rename: "Rename folder", move: "Move folder", delete: "Delete folder" };
          const icons = {
            rename: <Pencil className="h-5 w-5" />,
            move: <FolderInput className="h-5 w-5" />,
            delete: <Trash2 className="h-5 w-5" />,
          };
          return (
            <ModalOverlay onClose={closeFolderAction}>
              <ModalContent onClose={closeFolderAction} className="w-full max-w-md">
                <div className="flex items-center justify-between pb-3 border-b border-white/10 mb-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`p-2 rounded-xl border ${
                        type === "delete"
                          ? "bg-rose-500/20 text-rose-400 border-rose-500/30"
                          : "bg-teal-500/20 text-teal-300 border-teal-500/30"
                      }`}
                    >
                      {icons[type]}
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-xl font-bold text-white">{titles[type]}</h2>
                      <p className="text-xs text-gray-400 truncate">
                        {folder.label} • {folder.items.length} {folder.items.length === 1 ? "drawing" : "drawings"}
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={closeFolderAction}
                    className="p-1 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 transition-colors"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>

                <div className="space-y-4">
                  {type === "rename" && (
                    <div className="space-y-1.5">
                      <Label htmlFor="folder-rename" className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                        New name
                      </Label>
                      <Input
                        id="folder-rename"
                        autoFocus
                        disabled={busy}
                        value={folderActionName}
                        onChange={(e) => setFolderActionName(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") handleRunFolderAction(); }}
                        className="bg-white/5 border-white/15 text-white rounded-xl h-11 focus:border-teal-400"
                      />
                      {!plan.error && (
                        <p className="text-xs text-gray-400">
                          <span className="font-mono">{folder.label}</span> →{" "}
                          <span className="font-mono text-teal-300">{prettyPath(renameTarget)}</span>
                        </p>
                      )}
                      {renameMerges && (
                        <p className="text-xs text-amber-300 flex items-start gap-1.5">
                          <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                          A folder with this name already exists — the drawings will be combined into it.
                        </p>
                      )}
                    </div>
                  )}

                  {type === "move" && (
                    <>
                      <div className="space-y-1.5">
                        <Label htmlFor="folder-move-dest" className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                          Move into
                        </Label>
                        <select
                          id="folder-move-dest"
                          value={folderActionDest}
                          disabled={busy}
                          onChange={(e) => setFolderActionDest(e.target.value)}
                          className="w-full bg-slate-800 border border-white/15 text-white rounded-xl h-11 px-3 focus:border-teal-400 outline-none"
                        >
                          <option value="">
                            {folder.kind === "loose" ? "No folder" : "Top level (its own package)"}
                          </option>
                          <option value="__new__">New package…</option>
                          {moveDestinationOptions(folder).map((p) => (
                            <option key={p} value={p}>
                              {"\u00A0\u00A0".repeat(p.split("/").length - 1)}{prettyPath(p)}
                            </option>
                          ))}
                        </select>
                        {folderActionDest === "__new__" && (
                          <Input
                            autoFocus
                            disabled={busy}
                            placeholder="New package name, e.g. Parliament roof"
                            value={folderActionNewPackage}
                            onChange={(e) => setFolderActionNewPackage(e.target.value)}
                            className="bg-white/5 border-white/15 text-white rounded-xl h-11 focus:border-teal-400"
                          />
                        )}
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="folder-move-project" className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                          Project
                        </Label>
                        <select
                          id="folder-move-project"
                          value={folderActionProject}
                          disabled={busy}
                          onChange={(e) => setFolderActionProject(e.target.value)}
                          className="w-full bg-slate-800 border border-white/15 text-white rounded-xl h-11 px-3 focus:border-teal-400 outline-none"
                        >
                          <option value="keep">Keep current project</option>
                          <option value="">No project (General)</option>
                          {projects.map((p) => (
                            <option key={p.id} value={String(p.id)}>
                              {p.name} {p.client ? `(${p.client})` : ""}
                            </option>
                          ))}
                        </select>
                      </div>
                      {!plan.error && (
                        <p className="text-xs text-gray-400">
                          Will be in:{" "}
                          <span className="font-mono text-teal-300">{prettyPath(moveResult) || "No folder"}</span>
                        </p>
                      )}
                    </>
                  )}

                  {type === "delete" && (
                    <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 space-y-2">
                      <p className="text-sm text-rose-200 font-semibold flex items-start gap-2">
                        <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0 text-rose-400" />
                        <span>
                          This permanently deletes {folder.items.length}{" "}
                          {folder.items.length === 1 ? "drawing" : "drawings"} from the server and from offline storage. It
                          can&apos;t be undone.
                        </span>
                      </p>
                      {nestedCount > 0 && (
                        <p className="text-xs text-rose-200/80">
                          Includes {nestedCount} {nestedCount === 1 ? "drawing" : "drawings"} in its subfolders.
                        </p>
                      )}
                      <ul className="text-xs text-gray-300 space-y-0.5 max-h-32 overflow-y-auto pl-1">
                        {folder.items.slice(0, 6).map((d) => (
                          <li key={d.id} className="truncate">• {d.name}</li>
                        ))}
                        {folder.items.length > 6 && (
                          <li className="text-gray-400">…and {folder.items.length - 6} more</li>
                        )}
                      </ul>
                    </div>
                  )}

                  {plan.error && type !== "delete" && plan.error !== "Nothing would change" && (
                    <p className="text-xs text-amber-300">{plan.error}</p>
                  )}

                  {busy && (
                    <div className="space-y-1.5">
                      <div className="w-full bg-black/50 rounded-full h-2.5 overflow-hidden border border-white/10">
                        <div
                          className={`h-full rounded-full transition-all ${type === "delete" ? "bg-rose-500" : "bg-teal-400"}`}
                          style={{ width: `${Math.round((folderActionProgress.done / Math.max(1, folderActionProgress.total)) * 100)}%` }}
                        />
                      </div>
                      <p className="text-xs text-gray-400 text-center">
                        {folderActionProgress.done} / {folderActionProgress.total} drawings…
                      </p>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-3 pt-3 border-t border-white/10">
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={busy}
                      onClick={closeFolderAction}
                      className="text-gray-400 hover:text-white hover:bg-white/10 rounded-xl"
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      disabled={busy || (type !== "delete" && !!plan.error) || folder.items.length === 0}
                      onClick={handleRunFolderAction}
                      className={`font-bold rounded-xl px-5 h-11 flex items-center gap-2 text-white ${
                        type === "delete"
                          ? "bg-rose-600 hover:bg-rose-500"
                          : "bg-gradient-to-r from-teal-500 to-emerald-600 hover:from-teal-400 hover:to-emerald-500"
                      }`}
                    >
                      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : icons[type]}
                      <span>
                        {type === "delete"
                          ? `Delete ${folder.items.length} ${folder.items.length === 1 ? "drawing" : "drawings"}`
                          : type === "rename"
                          ? "Rename"
                          : `Move ${plan.changes.length || folder.items.length} ${(plan.changes.length || folder.items.length) === 1 ? "drawing" : "drawings"}`}
                      </span>
                    </Button>
                  </div>
                </div>
              </ModalContent>
            </ModalOverlay>
          );
        })()}
      </AnimatePresence>

      {/* ================= MODAL: EDIT DETAIL ================= */}
      <AnimatePresence>
        {isEditModalOpen && (
          <ModalOverlay onClose={() => !isUploading && setIsEditModalOpen(false)}>
            <ModalContent onClose={() => !isUploading && setIsEditModalOpen(false)} className="w-full max-w-lg">
              <div className="flex items-center justify-between pb-3 border-b border-white/10 mb-4">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-sky-500/20 text-sky-400 border border-sky-500/30">
                    <Edit className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-xl font-bold text-white">Edit Construction Detail</h2>
                    <p className="text-xs text-gray-400">Update detail name, project, folder or manufacturer</p>
                  </div>
                </div>
                <button
                  onClick={() => !isUploading && setIsEditModalOpen(false)}
                  className="p-1 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 transition-colors"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <form onSubmit={handleEditSubmit} className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="edit-name" className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                    Detail Name *
                  </Label>
                  <Input
                    id="edit-name"
                    required
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="bg-white/5 border-white/15 text-white rounded-xl h-11 focus:border-sky-400"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="edit-project" className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                    Project
                  </Label>
                  <select
                    id="edit-project"
                    value={editProjectId}
                    onChange={(e) => setEditProjectId(e.target.value)}
                    className="w-full bg-slate-800 border border-white/15 text-white rounded-xl h-11 px-3 focus:border-sky-400 outline-none"
                  >
                    <option value="">No Project (General Specification)</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} {p.client ? `(${p.client})` : ""}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="edit-folder" className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                    Folder Path (Optional)
                  </Label>
                  <Input
                    id="edit-folder"
                    placeholder="e.g. Roofing/Parapets, Facades/Panel"
                    value={editFolderPath}
                    onChange={(e) => setEditFolderPath(e.target.value)}
                    className="bg-white/5 border-white/15 text-white rounded-xl h-11 focus:border-sky-400 font-mono text-xs"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="edit-manuf" className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                    Manufacturer *
                  </Label>
                  <Input
                    id="edit-manuf"
                    required
                    value={editManufacturer}
                    onChange={(e) => setEditManufacturer(e.target.value)}
                    className="bg-white/5 border-white/15 text-white rounded-xl h-11 focus:border-sky-400"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="edit-details" className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                    Specifications / Details
                  </Label>
                  <Textarea
                    id="edit-details"
                    rows={3}
                    value={editDetailsText}
                    onChange={(e) => setEditDetailsText(e.target.value)}
                    className="bg-white/5 border-white/15 text-white rounded-xl focus:border-sky-400 resize-none text-xs"
                  />
                </div>

                <div className="flex items-center justify-end gap-3 pt-3 border-t border-white/10">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={isUploading}
                    onClick={() => setIsEditModalOpen(false)}
                    className="text-gray-400 hover:text-white hover:bg-white/10 rounded-xl"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    disabled={isUploading || !editName.trim() || !editManufacturer.trim()}
                    className="bg-sky-500 hover:bg-sky-400 text-white font-bold rounded-xl px-5 h-11"
                  >
                    {isUploading ? "Saving..." : "Save Changes"}
                  </Button>
                </div>
              </form>
            </ModalContent>
          </ModalOverlay>
        )}
      </AnimatePresence>

      {/* ================= MODAL: ADMIN SHARE PROJECT DETAILS ================= */}
      <AnimatePresence>
        {isShareModalOpen && (
          <ModalOverlay onClose={() => !isSavingShares && setIsShareModalOpen(false)}>
            <ModalContent onClose={() => !isSavingShares && setIsShareModalOpen(false)} className="w-full max-w-lg">
              <div className="flex items-center justify-between pb-3 border-b border-white/10 mb-4">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-sky-500/20 text-sky-400 border border-sky-500/30">
                    <Users className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-xl font-bold text-white">Project User Access</h2>
                    <p className="text-xs text-gray-400">Select users who can access construction drawings for this project</p>
                  </div>
                </div>
                <button
                  onClick={() => !isSavingShares && setIsShareModalOpen(false)}
                  className="p-1 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 transition-colors"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="space-y-4">
                {/* Project Selector inside Share Modal */}
                <div className="space-y-1.5">
                  <Label htmlFor="share-proj-select" className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                    Select Project
                  </Label>
                  <select
                    id="share-proj-select"
                    value={shareProjectId || ""}
                    onChange={(e) => {
                      const pId = Number(e.target.value);
                      setShareProjectId(pId);
                      setIsLoadingShares(true);
                      ConstructionDetailsApi.getProjectShares(pId)
                        .then(setShareUsers)
                        .finally(() => setIsLoadingShares(false));
                    }}
                    className="w-full bg-slate-800 border border-white/15 text-white rounded-xl h-11 px-3 focus:border-sky-400 outline-none"
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} {p.client ? `(${p.client})` : ""}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Users Permission List */}
                <div className="space-y-2">
                  <Label className="text-xs font-bold text-gray-300 uppercase tracking-wider flex items-center justify-between">
                    <span>Team Members</span>
                    <span className="text-[11px] text-sky-400 font-normal">
                      {shareUsers.filter(u => u.is_shared).length} of {shareUsers.length} granted access
                    </span>
                  </Label>

                  {isLoadingShares ? (
                    <div className="flex flex-col items-center justify-center p-8 text-gray-400">
                      <Loader2 className="h-6 w-6 animate-spin text-sky-400 mb-2" />
                      <p className="text-xs">Loading user access list...</p>
                    </div>
                  ) : shareUsers.length === 0 ? (
                    <div className="p-6 text-center text-gray-400 text-xs bg-white/5 rounded-xl border border-white/10">
                      No users found.
                    </div>
                  ) : (
                    <div className="max-h-60 overflow-y-auto space-y-2 pr-1">
                      {shareUsers.map((u) => (
                        <div
                          key={u.user_id}
                          onClick={() => handleToggleUserShare(u.user_id)}
                          className={`flex items-center justify-between p-3 rounded-xl border cursor-pointer transition-all ${
                            u.is_shared
                              ? "bg-sky-500/15 border-sky-500/30 text-white"
                              : "bg-white/5 border-white/10 text-gray-300 hover:bg-white/10"
                          }`}
                        >
                          <div className="flex items-center gap-3">
                            <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold ${
                              u.role === "admin" ? "bg-amber-500/20 text-amber-300 border border-amber-500/30" : "bg-sky-500/20 text-sky-300 border border-sky-500/30"
                            }`}>
                              {u.full_name ? u.full_name.charAt(0).toUpperCase() : u.email.charAt(0).toUpperCase()}
                            </div>
                            <div>
                              <p className="text-sm font-semibold text-white leading-tight">
                                {u.full_name || u.email.split("@")[0]}
                              </p>
                              <p className="text-[11px] text-gray-400 leading-tight mt-0.5">{u.email}</p>
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            {u.role === "admin" && (
                              <Badge className="bg-amber-500/20 text-amber-300 border-amber-500/30 text-[9px] px-1.5 py-0">
                                Admin
                              </Badge>
                            )}
                            <div className={`w-5 h-5 rounded-md flex items-center justify-center border transition-all ${
                              u.is_shared ? "bg-sky-500 border-sky-400 text-white" : "border-white/30 bg-white/5"
                            }`}>
                              {u.is_shared && <Check className="h-3.5 w-3.5" />}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Modal Footer Actions */}
                <div className="flex items-center justify-end gap-3 pt-3 border-t border-white/10">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={isSavingShares}
                    onClick={() => setIsShareModalOpen(false)}
                    className="text-gray-400 hover:text-white hover:bg-white/10 rounded-xl"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    disabled={isSavingShares || isLoadingShares}
                    onClick={handleSaveShares}
                    className="bg-sky-500 hover:bg-sky-400 text-white font-bold rounded-xl px-5 h-11 flex items-center gap-2"
                  >
                    {isSavingShares ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Saving...</span>
                      </>
                    ) : (
                      <>
                        <Shield className="h-4 w-4" />
                        <span>Save Permissions</span>
                      </>
                    )}
                  </Button>
                </div>
              </div>
            </ModalContent>
          </ModalOverlay>
        )}
      </AnimatePresence>

      {/* In-App Full-Screen Drawing Viewer (PDFs & Images) */}
      <DrawingViewerModal
        isOpen={isViewerOpen}
        item={viewingDrawing}
        onClose={() => {
          setIsViewerOpen(false);
          setFolderUsage(readFolderUsage());
          setViewingDrawing(null);
        }}
        isCached={viewingDrawing ? offlineIds.has(viewingDrawing.id) : false}
        onToggleOffline={(e) => viewingDrawing && handleToggleOffline(viewingDrawing, e)}
        fileUrl={viewingDrawing ? ConstructionDetailsApi.fileUrl(viewingDrawing.id) : null}
      />
    </div>
  );
}

// Subcomponent: Construction Detail Card (with Project, Folder tag & Offline Status)
function DetailCard({ item, getFileBadge, isOffline, onToggleOffline, onAction, onEdit, onDelete, onFilterProject, onFilterFolder }) {
  const badge = getFileBadge(item.filename, item.mime_type);
  const Icon = badge.icon;


  return (
    <motion.div
      layout
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96 }}
    >
      <GlassCard className="group border-white/10 hover:border-sky-400/30 transition-all duration-300 h-full flex flex-col justify-between">
        <div>
          {/* Card Header: Icon & Action Buttons */}
          <div className="flex flex-wrap justify-between items-start gap-2 mb-3">
            <div className="flex flex-col gap-1.5 min-w-0 max-w-full">
              <div className="flex items-center gap-2 min-w-0">
                <div className="p-2.5 rounded-xl bg-white/5 border border-white/10 group-hover:bg-sky-500/10 text-sky-400 transition-all">
                  <Icon className="h-5 w-5" />
                </div>
                <Badge className="bg-sky-500/20 text-sky-300 border-sky-500/30 text-xs px-2.5 py-0.5 font-bold min-w-0 truncate">
                  {item.manufacturer}
                </Badge>
              </div>

              {/* Project & Folder Badges */}
              <div className="flex items-center gap-1.5 flex-wrap">
                {item.project_name ? (
                  <button
                    type="button"
                    onClick={onFilterProject}
                    className="flex items-center gap-1 text-[11px] font-semibold text-amber-300 bg-amber-500/15 border border-amber-500/25 px-2 py-0.5 rounded-lg hover:bg-amber-500/25 transition-colors text-left truncate max-w-[180px]"
                    title={`Project: ${item.project_name}`}
                  >
                    <FolderKanban className="h-3 w-3 flex-shrink-0 text-amber-400" />
                    <span className="truncate">{item.project_name}</span>
                  </button>
                ) : (
                  <span className="text-[10px] text-gray-500 italic pl-0.5">
                    General Specification
                  </span>
                )}

                {item.folder_path && (
                  <button
                    type="button"
                    onClick={() => onFilterFolder && onFilterFolder(item.folder_path)}
                    className="flex items-center gap-1 text-[10px] font-semibold text-teal-300 bg-teal-500/15 border border-teal-500/25 px-2 py-0.5 rounded-lg hover:bg-teal-500/25 transition-colors text-left truncate max-w-[180px]"
                    title={`Folder: ${item.folder_path}`}
                  >
                    <Folder className="h-3 w-3 flex-shrink-0 text-teal-400" />
                    <span className="truncate font-mono">{item.folder_path}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex gap-1 items-center flex-shrink-0 ml-auto">
              {/* Offline availability toggle */}
              <Button
                variant="ghost"
                size="icon"
                onClick={onToggleOffline}
                title={isOffline ? "Available offline (Click to remove)" : "Click to make available offline"}
                className={`rounded-full h-8 w-8 transition-colors ${
                  isOffline
                    ? "text-emerald-400 hover:text-emerald-300 bg-emerald-500/15"
                    : "text-gray-400 hover:text-emerald-400 hover:bg-white/10"
                }`}
              >
                {isOffline ? <CheckCircle2 className="h-4 w-4" /> : <CloudDownload className="h-4 w-4" />}
              </Button>

              <Button
                variant="ghost"
                size="icon"
                onClick={() => onAction(item, "view")}
                title="Open PDF directly"
                className="text-gray-400 hover:text-teal-400 rounded-full h-8 w-8"
              >
                <ExternalLink className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={onEdit}
                title="Edit"
                className="text-gray-400 hover:text-white rounded-full h-8 w-8"
              >
                <Edit className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => onAction(item, "download")}
                title="Download"
                className="text-gray-400 hover:text-emerald-400 rounded-full h-8 w-8"
              >
                <Download className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={onDelete}
                title="Delete"
                className="text-gray-400 hover:text-rose-400 rounded-full h-8 w-8"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {/* Title & Notes */}
          <div className="mb-3">
            <button 
              type="button"
              onClick={() => onAction(item, "view")}
              className="font-bold text-base text-white mb-1.5 group-hover:text-teal-300 transition-colors break-words cursor-pointer block text-left w-full"
              title={`Open ${item.filename || item.name} in viewer`}
            >
              {item.name}
            </button>

            {item.details && (
              <p className="text-xs text-gray-300 bg-white/5 p-2.5 rounded-xl border border-white/5 line-clamp-3 mb-2">
                {item.details}
              </p>
            )}
          </div>
        </div>

        {/* Footer Meta */}
        <div className="flex items-center justify-between text-[11px] text-gray-400 pt-3 border-t border-white/10 mt-auto">
          <div className="flex items-center gap-1.5">
            <Badge className={`${badge.color} text-[10px] px-2 py-0.5 border font-semibold`}>
              {badge.label}
            </Badge>
            {isOffline && (
              <span className="text-[10px] text-emerald-400 font-bold flex items-center gap-0.5">
                <Check className="h-3 w-3" /> Offline
              </span>
            )}
          </div>
          <span className="flex items-center gap-1 font-mono text-gray-500">
            <Calendar className="h-3 w-3" />
            {item.created_at ? format(new Date(item.created_at), "dd MMM yyyy") : ""}
          </span>
        </div>
      </GlassCard>
    </motion.div>
  );
}
