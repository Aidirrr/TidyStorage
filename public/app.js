/**
 * TidyStorage — Local Review Bundler Frontend
 * Vanilla ES6 module · Zero external dependencies · 100% offline
 */

const LARGE_THRESHOLD_BYTES = 50 * 1024 * 1024; // 50 MB
const SIZE_BATCH_CHUNK = 15;
const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.css', '.html', '.htm', '.xml', '.svg', '.csv', '.log', '.yml', '.yaml', '.toml',
  '.ini', '.conf', '.sh', '.zsh', '.bash', '.py', '.rb', '.go', '.rs', '.java', '.sql', '.env',
]);
const IMAGE_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.heic', '.heif', '.tif', '.tiff', '.avif', '.ico',
]);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi']);

// ============================================================================
// Application State
// ============================================================================

const state = {
  // Navigation view: 'browse' | 'screenshots' | 'bundle'
  view: 'browse',
  lastBrowseView: 'browse',
  currentPath: '',
  parentPath: null,
  breadcrumbs: [],

  // Display mode within browse/screenshots: 'list' | 'gallery' | 'triage'
  displayMode: 'list',
  inspectorOpen: true,

  // Filters & sorting
  search: '',
  filter: 'all', // 'all' | 'folder' | 'screenshot' | 'image' | 'video' | 'archive' | 'large'
  sortKey: 'size:desc',
  hideKept: false,

  // Config & roots
  homeDir: '',
  bundleDir: '',
  showHidden: false,
  screenshotLocation: '',
  screenshotCount: null,
  roots: [],
  customRoots: [],

  // Active item listing
  items: [],
  stats: { totalCount: 0, folderCount: 0, fileCount: 0, knownBytes: 0, keptCount: 0 },
  loading: false,
  error: null,
  loadToken: 0,

  // Selection & inspection
  selectedPaths: new Set(),
  lastCheckedIndex: null,
  inspectedPath: null,

  // Focus Triage state
  triageIndex: 0,
  triageSkipped: new Set(),
  triageStats: { bundled: 0, kept: 0, skipped: 0 },

  // Review Bundle state
  bundle: {
    bundleDir: '',
    exists: false,
    totalBytes: 0,
    totalCount: 0,
    activeCount: 0,
    externalDeletedCount: 0,
    categories: {},
    items: [],
  },
  bundleCategory: 'All',
  bundleSearch: '',

  // Undo stack for bundled batches
  undoStack: [],

  // Lightbox state
  lightbox: {
    open: false,
    items: [],
    index: 0,
  },

  // Caches
  folderPeekCache: new Map(),
  textPreviewCache: new Map(),
};

let searchDebounceTimer = null;
let confirmCallback = null;

// ============================================================================
// DOM References
// ============================================================================

const el = {
  sidebar: document.getElementById('sidebar'),
  sidebarBackdrop: document.getElementById('sidebarBackdrop'),
  btnOpenSidebar: document.getElementById('btnOpenSidebar'),
  btnCloseSidebar: document.getElementById('btnCloseSidebar'),
  quickLocationsList: document.getElementById('quickLocationsList'),
  customRootsList: document.getElementById('customRootsList'),
  btnAddFolderSidebar: document.getElementById('btnAddFolderSidebar'),
  btnAddFolderEmpty: document.getElementById('btnAddFolderEmpty'),

  bundleSidebarCard: document.getElementById('bundleSidebarCard'),
  sidebarBundleSize: document.getElementById('sidebarBundleSize'),
  sidebarBundleCount: document.getElementById('sidebarBundleCount'),
  sidebarBundleChips: document.getElementById('sidebarBundleChips'),
  btnOpenBundleView: document.getElementById('btnOpenBundleView'),
  btnRevealBundleSidebar: document.getElementById('btnRevealBundleSidebar'),

  browseNavControls: document.getElementById('browseNavControls'),
  btnUpLevel: document.getElementById('btnUpLevel'),
  btnRefresh: document.getElementById('btnRefresh'),
  breadcrumbs: document.getElementById('breadcrumbs'),
  btnOpenReviewFolderTop: document.getElementById('btnOpenReviewFolderTop'),
  btnThemeToggle: document.getElementById('btnThemeToggle'),
  iconThemeSun: document.getElementById('iconThemeSun'),
  iconThemeMoon: document.getElementById('iconThemeMoon'),
  btnOpenSettings: document.getElementById('btnOpenSettings'),

  browseToolbar: document.getElementById('browseToolbar'),
  modeButtons: Array.from(document.querySelectorAll('.segmented-btn[data-mode]')),
  searchInput: document.getElementById('searchInput'),
  btnClearSearch: document.getElementById('btnClearSearch'),
  sortSelect: document.getElementById('sortSelect'),
  btnToggleInspector: document.getElementById('btnToggleInspector'),
  filterPills: Array.from(document.querySelectorAll('.filter-pill[data-filter]')),
  chkHideKept: document.getElementById('chkHideKept'),
  dirStatsSummary: document.getElementById('dirStatsSummary'),
  btnSelectAllVisible: document.getElementById('btnSelectAllVisible'),

  browseWorkspace: document.getElementById('browseWorkspace'),
  contentPane: document.getElementById('contentPane'),
  inspectorDrawer: document.getElementById('inspectorDrawer'),
  btnCloseInspector: document.getElementById('btnCloseInspector'),
  inspectorBody: document.getElementById('inspectorBody'),
  bundleWorkspace: document.getElementById('bundleWorkspace'),

  selectionBar: document.getElementById('selectionBar'),
  selectionCountBadge: document.getElementById('selectionCountBadge'),
  selectionSizeText: document.getElementById('selectionSizeText'),
  btnBatchBundle: document.getElementById('btnBatchBundle'),
  btnBatchKeep: document.getElementById('btnBatchKeep'),
  btnClearSelection: document.getElementById('btnClearSelection'),

  quicklookModal: document.getElementById('quicklookModal'),
  qlTitle: document.getElementById('qlTitle'),
  qlMeta: document.getElementById('qlMeta'),
  qlCounter: document.getElementById('qlCounter'),
  qlMedia: document.getElementById('qlMedia'),
  qlPath: document.getElementById('qlPath'),
  btnQlClose: document.getElementById('btnQlClose'),
  btnQlPrev: document.getElementById('btnQlPrev'),
  btnQlNext: document.getElementById('btnQlNext'),
  btnQlReveal: document.getElementById('btnQlReveal'),
  btnQlKeep: document.getElementById('btnQlKeep'),
  btnQlBundle: document.getElementById('btnQlBundle'),

  addFolderModal: document.getElementById('addFolderModal'),
  addFolderForm: document.getElementById('addFolderForm'),
  customFolderInput: document.getElementById('customFolderInput'),
  addCurrentFolderBox: document.getElementById('addCurrentFolderBox'),
  addCurrentFolderPath: document.getElementById('addCurrentFolderPath'),
  btnAddCurrentFolder: document.getElementById('btnAddCurrentFolder'),
  addFolderError: document.getElementById('addFolderError'),

  settingsModal: document.getElementById('settingsModal'),
  settingsForm: document.getElementById('settingsForm'),
  settingsBundleDir: document.getElementById('settingsBundleDir'),
  settingsShowHidden: document.getElementById('settingsShowHidden'),
  settingsError: document.getElementById('settingsError'),

  confirmModal: document.getElementById('confirmModal'),
  confirmModalTitle: document.getElementById('confirmModalTitle'),
  confirmModalMessage: document.getElementById('confirmModalMessage'),
  btnConfirmCancel: document.getElementById('btnConfirmCancel'),
  btnConfirmOk: document.getElementById('btnConfirmOk'),

  toastStack: document.getElementById('toastStack'),
};

// ============================================================================
// Utilities & Formatting
// ============================================================================

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes, truncated = false) {
  if (bytes === null || bytes === undefined || Number.isNaN(Number(bytes))) {
    return '—';
  }
  const n = Number(bytes);
  if (n === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(Math.abs(n)) / Math.log(1024)), units.length - 1);
  const val = n / Math.pow(1024, i);
  const formatted = i === 0 ? `${Math.round(val)}` : val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2);
  return `${truncated ? '>' : ''}${formatted} ${units[i]}`;
}

function formatDate(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '—';
  const now = new Date();
  const diffMs = now - d;
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();

  if (sameDay) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  if (diffMs > 0 && diffMs < 6 * 86400000) {
    const days = Math.floor(diffMs / 86400000);
    return days <= 1 ? 'Yesterday' : `${days}d ago`;
  }
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString([], sameYear
    ? { month: 'short', day: 'numeric' }
    : { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatDateTime(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function basename(filePath) {
  if (!filePath) return '';
  const cleaned = String(filePath).replace(/^[A-Za-z]:\\.*|^\\\\.*$/, value => value.replaceAll('\\', '/')).replace(/\/+$/, '');
  const idx = cleaned.lastIndexOf('/');
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

function getExtension(item) {
  if (item.extension) return String(item.extension).toLowerCase();
  const name = item.name || basename(item.path || '');
  const idx = name.lastIndexOf('.');
  return idx > 0 ? name.slice(idx).toLowerCase() : '';
}

function isImageItem(item) {
  if (!item || item.isDirectory) return false;
  if (VIDEO_EXTENSIONS.has(getExtension(item))) return false;
  if (item.kind === 'image' || item.kind === 'screenshot' || item.isScreenshot) return true;
  return IMAGE_EXTENSIONS.has(getExtension(item));
}

function isVideoItem(item) {
  if (!item || item.isDirectory) return false;
  if (item.kind === 'video') return true;
  return VIDEO_EXTENSIONS.has(getExtension(item));
}

function hasImagePreview(item) {
  if (!item || item.isDirectory) return false;
  return isImageItem(item) || (isVideoItem(item) && Boolean(item.isCloudOnly));
}

function isTextItem(item) {
  if (!item || item.isDirectory) return false;
  return TEXT_EXTENSIONS.has(getExtension(item));
}

function isSelectable(item) {
  return Boolean(item && !item.protected && !item.isBundleFolder);
}

function previewUrl(filePath, thumb = true) {
  return `/api/preview?path=${encodeURIComponent(filePath)}&thumb=${thumb ? 1 : 0}`;
}

function parseSortKey(key) {
  const [sort, order] = String(key || 'size:desc').split(':');
  return { sort: sort || 'size', order: order || 'desc' };
}

function shortenHome(p) {
  if (!p) return '';
  if (state.homeDir && p.startsWith(state.homeDir)) {
    return '~' + p.slice(state.homeDir.length);
  }
  return p;
}

// ============================================================================
// Inline SVG Icons
// ============================================================================

const ICONS = {
  screenshots: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/></svg>`,
  desktop: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`,
  downloads: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  documents: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>`,
  pictures: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
  movies: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="20" rx="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/></svg>`,
  home: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>`,
  folder: `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  folderLg: `<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  file: `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><polyline points="13 2 13 9 20 9"/></svg>`,
  fileLg: `<svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><polyline points="13 2 13 9 20 9"/></svg>`,
  video: `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>`,
  videoLg: `<svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>`,
  archive: `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8v13H3V8"/><path d="M1 3h22v5H1z"/><path d="M10 12h4"/></svg>`,
  bundleBox: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8"/><path d="M23 3H1v5h22V3z"/><path d="M10 12h4"/></svg>`,
  check: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
  finder: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`,
  restore: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>`,
  zoom: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>`,
  shield: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>`,
};

function getRootIcon(root) {
  const key = String(root.icon || root.id || root.kind || '').toLowerCase();
  if (key.includes('screenshot')) return ICONS.screenshots;
  if (key.includes('desktop')) return ICONS.desktop;
  if (key.includes('download')) return ICONS.downloads;
  if (key.includes('document')) return ICONS.documents;
  if (key.includes('picture') || key.includes('photo')) return ICONS.pictures;
  if (key.includes('movie') || key.includes('video')) return ICONS.movies;
  if (key.includes('home')) return ICONS.home;
  return ICONS.folder;
}

function getItemIcon(item, large = false) {
  if (item.isBundleFolder) return large ? ICONS.folderLg : ICONS.archive;
  if (item.isDirectory) return large ? ICONS.folderLg : ICONS.folder;
  if (isVideoItem(item)) return large ? ICONS.videoLg : ICONS.video;
  if (item.kind === 'archive') return ICONS.archive;
  if (isImageItem(item)) return ICONS.pictures;
  return large ? ICONS.fileLg : ICONS.file;
}

// ============================================================================
// API Helper
// ============================================================================

async function apiFetch(url, options = {}) {
  const init = {
    headers: { Accept: 'application/json', ...(options.headers || {}) },
    ...options,
  };
  if (init.body && typeof init.body === 'object' && !(init.body instanceof FormData)) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(init.body);
  }

  const res = await fetch(url, init);
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const msg = (data && typeof data === 'object' && (data.error || data.message)) || `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data;
}

// ============================================================================
// Theme Management
// ============================================================================

function initTheme() {
  const saved = localStorage.getItem('tidystage-theme');
  const theme = saved === 'light' || saved === 'dark' ? saved : 'dark';
  applyTheme(theme);
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('tidystage-theme', theme);
  if (theme === 'dark') {
    el.iconThemeSun.classList.remove('hidden');
    el.iconThemeMoon.classList.add('hidden');
  } else {
    el.iconThemeSun.classList.add('hidden');
    el.iconThemeMoon.classList.remove('hidden');
  }
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'dark';
  applyTheme(current === 'dark' ? 'light' : 'dark');
}

// ============================================================================
// Toast Notifications & Undo
// ============================================================================

function showToast({ title, subtitle = '', tone = 'default', actionLabel = '', onAction = null, duration = 6500 }) {
  const toast = document.createElement('div');
  toast.className = `toast ${tone ? `toast-${tone}` : ''}`;

  const bodyHtml = `
    <div class="toast-body">
      <div class="toast-title">${escapeHtml(title)}</div>
      ${subtitle ? `<div class="toast-sub">${escapeHtml(subtitle)}</div>` : ''}
    </div>
  `;

  const actionsDiv = document.createElement('div');
  actionsDiv.className = 'toast-actions';

  toast.innerHTML = bodyHtml;

  if (actionLabel && typeof onAction === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-safe btn-sm';
    btn.textContent = actionLabel;
    btn.addEventListener('click', () => {
      dismiss();
      Promise.resolve(onAction()).catch((err) => showToast({ title: 'Action failed', subtitle: err.message, tone: 'error' }));
    });
    actionsDiv.appendChild(btn);
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'icon-btn subtle';
  closeBtn.setAttribute('aria-label', 'Dismiss notification');
  closeBtn.innerHTML = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6 6 18M6 6l12 12"/></svg>`;
  closeBtn.addEventListener('click', dismiss);
  actionsDiv.appendChild(closeBtn);

  toast.appendChild(actionsDiv);
  el.toastStack.appendChild(toast);

  while (el.toastStack.children.length > 4) {
    el.toastStack.firstElementChild.remove();
  }

  let timer = null;
  if (duration > 0) {
    timer = setTimeout(dismiss, duration);
  }

  function dismiss() {
    if (timer) clearTimeout(timer);
    toast.remove();
  }
}

// ============================================================================
// Data Loading: Roots, Bundle, Browse, Screenshots, Async Sizes
// ============================================================================

async function loadInitialData() {
  try {
    const [health, rootsData, bundleData] = await Promise.all([
      apiFetch('/api/health').catch(() => ({})),
      apiFetch('/api/roots'),
      apiFetch('/api/bundle'),
    ]);

    state.homeDir = health.homeDir || '';
    state.bundleDir = rootsData.bundleDir || bundleData.bundleDir || health.bundleDir || '';
    state.showHidden = Boolean(rootsData.showHidden);
    state.screenshotLocation = rootsData.screenshotLocation || '';
    state.roots = Array.isArray(rootsData.roots) ? rootsData.roots : [];
    state.customRoots = Array.isArray(rootsData.customRoots) ? rootsData.customRoots : [];

    applyBundleState(bundleData);
    renderSidebar();

    refreshScreenshotCount();

    const preferred =
      state.roots.find((r) => r.exists && r.id === 'downloads') ||
      state.roots.find((r) => r.exists && r.id === 'desktop') ||
      state.roots.find((r) => r.exists && r.kind !== 'screenshots' && r.id !== 'screenshots') ||
      state.roots[0];

    if (preferred && preferred.id !== 'screenshots' && preferred.kind !== 'screenshots' && preferred.path) {
      await openBrowsePath(preferred.path);
    } else {
      await openScreenshotsView();
    }
  } catch (err) {
    state.error = err.message || 'Could not connect to TidyStorage server.';
    renderContentPane();
    showToast({ title: 'Connection error', subtitle: state.error, tone: 'error' });
  }
}

async function refreshRoots() {
  try {
    const data = await apiFetch('/api/roots');
    state.roots = Array.isArray(data.roots) ? data.roots : [];
    state.customRoots = Array.isArray(data.customRoots) ? data.customRoots : [];
    if (data.bundleDir) state.bundleDir = data.bundleDir;
    if (typeof data.showHidden === 'boolean') state.showHidden = data.showHidden;
    renderSidebar();
  } catch (err) {
    console.error('refreshRoots failed:', err);
  }
}

async function refreshScreenshotCount() {
  try {
    const data = await apiFetch('/api/screenshots?sort=mtime&order=desc');
    state.screenshotCount = data.stats?.totalCount ?? (Array.isArray(data.items) ? data.items.length : 0);
    renderSidebar();
  } catch {
    // Non-critical background badge update
  }
}

async function refreshBundle() {
  try {
    const data = await apiFetch('/api/bundle');
    applyBundleState(data);
    renderSidebar();
    if (state.view === 'bundle') {
      renderBundleView();
    }
  } catch (err) {
    showToast({ title: 'Failed to load Review Bundle', subtitle: err.message, tone: 'error' });
  }
}

function applyBundleState(bundleData) {
  if (!bundleData) return;
  const items = Array.isArray(bundleData.items) ? bundleData.items : [];
  state.bundle = {
    bundleDir: bundleData.bundleDir || state.bundleDir || '',
    exists: Boolean(bundleData.exists),
    totalBytes: Number(bundleData.totalBytes || 0),
    totalCount: Number(bundleData.totalCount ?? items.length),
    activeCount: Number(bundleData.activeCount ?? items.filter((i) => i.existsInBundle !== false).length),
    externalDeletedCount: Number(bundleData.externalDeletedCount ?? items.filter((i) => i.existsInBundle === false).length),
    categories: bundleData.categories || {},
    items,
  };
  if (state.bundle.bundleDir) {
    state.bundleDir = state.bundle.bundleDir;
  }
}

async function openBrowsePath(dirPath, { preserveMode = true } = {}) {
  state.view = 'browse';
  state.lastBrowseView = 'browse';
  state.currentPath = dirPath;
  if (!preserveMode) {
    state.displayMode = 'list';
  }
  state.selectedPaths.clear();
  state.lastCheckedIndex = null;
  state.triageIndex = 0;
  state.triageSkipped.clear();
  closeMobileSidebar();
  updateShellVisibility();
  renderSidebar();
  await fetchCurrentListing();
}

async function openScreenshotsView() {
  state.view = 'screenshots';
  state.lastBrowseView = 'screenshots';
  state.displayMode = 'gallery';
  if (state.sortKey === 'size:desc' || state.sortKey === 'kind:asc') {
    state.sortKey = 'mtime:desc';
    el.sortSelect.value = state.sortKey;
  }
  state.filter = 'all';
  syncFilterPillsUI();
  state.selectedPaths.clear();
  state.lastCheckedIndex = null;
  state.triageIndex = 0;
  state.triageSkipped.clear();
  closeMobileSidebar();
  updateShellVisibility();
  renderSidebar();
  await fetchCurrentListing();
}

async function openBundleView() {
  state.view = 'bundle';
  state.selectedPaths.clear();
  closeMobileSidebar();
  updateShellVisibility();
  renderSidebar();
  renderBreadcrumbs();
  await refreshBundle();
  renderBundleView();
}

async function fetchCurrentListing() {
  if (state.view === 'bundle') {
    await refreshBundle();
    return;
  }

  const token = ++state.loadToken;
  state.loading = true;
  state.error = null;
  renderBreadcrumbs();
  renderContentPane();

  const { sort, order } = parseSortKey(state.sortKey);

  try {
    let data;
    if (state.view === 'screenshots') {
      const screenshotSort = ['mtime', 'size', 'name'].includes(sort) ? sort : 'mtime';
      const params = new URLSearchParams({
        sort: screenshotSort,
        order,
        search: state.search.trim(),
        hideKept: String(state.hideKept),
      });
      data = await apiFetch(`/api/screenshots?${params.toString()}`);
      if (token !== state.loadToken) return;

      let items = Array.isArray(data.items) ? data.items : [];
      if (state.filter === 'large') {
        items = items.filter((item) => Number(item.sizeBytes || 0) >= LARGE_THRESHOLD_BYTES);
      } else if (state.filter !== 'all' && state.filter !== 'screenshot') {
        items = items.filter((item) => matchesFilterClient(item, state.filter));
      }

      state.items = items;
      state.parentPath = null;
      state.breadcrumbs = [];
      state.stats = data.stats || {
        totalCount: items.length,
        folderCount: 0,
        fileCount: items.length,
        knownBytes: items.reduce((sum, i) => sum + Number(i.sizeBytes || 0), 0),
        keptCount: items.filter((i) => i.isKept).length,
      };
      if (!state.search.trim() && !state.hideKept && state.filter === 'all') {
        state.screenshotCount = state.stats.totalCount;
        renderSidebar();
      }
    } else {
      const isLarge = state.filter === 'large';
      const kindParam = isLarge ? 'all' : state.filter;
      const params = new URLSearchParams({
        path: state.currentPath,
        showHidden: String(state.showHidden),
        sort,
        order,
        search: state.search.trim(),
        kind: kindParam,
        hideKept: String(state.hideKept),
        minBytes: isLarge ? String(LARGE_THRESHOLD_BYTES) : '0',
      });
      data = await apiFetch(`/api/browse?${params.toString()}`);
      if (token !== state.loadToken) return;

      state.currentPath = data.path || state.currentPath;
      state.parentPath = data.parentPath ?? null;
      state.breadcrumbs = Array.isArray(data.breadcrumbs) ? data.breadcrumbs : [];
      state.items = Array.isArray(data.items) ? data.items : [];
      state.stats = data.stats || {
        totalCount: state.items.length,
        folderCount: state.items.filter((i) => i.isDirectory).length,
        fileCount: state.items.filter((i) => !i.isDirectory).length,
        knownBytes: state.items.reduce((sum, i) => sum + Number(i.sizeBytes || 0), 0),
        keptCount: state.items.filter((i) => i.isKept).length,
      };
    }

    state.loading = false;

    if (!state.inspectedPath || !state.items.some((i) => i.path === state.inspectedPath)) {
      state.inspectedPath = state.items.length > 0 ? state.items[0].path : null;
    }

    const triageItems = getTriageQueue();
    if (state.triageIndex >= triageItems.length) {
      state.triageIndex = Math.max(0, triageItems.length - 1);
    }

    renderBreadcrumbs();
    renderToolbarMeta();
    renderContentPane();
    renderInspector();
    renderSelectionBar();
    renderSidebar();

    hydratePendingSizes(token);
  } catch (err) {
    if (token !== state.loadToken) return;
    state.loading = false;
    state.error = err.message || 'Unable to load directory.';
    state.items = [];
    renderBreadcrumbs();
    renderToolbarMeta();
    renderContentPane();
    renderInspector();
  }
}

function matchesFilterClient(item, filter) {
  if (filter === 'all') return true;
  if (filter === 'folder') return Boolean(item.isDirectory);
  if (filter === 'screenshot') return Boolean(item.isScreenshot || item.kind === 'screenshot');
  if (filter === 'image') return isImageItem(item);
  if (filter === 'video') return isVideoItem(item);
  if (filter === 'archive') return item.kind === 'archive';
  if (filter === 'large') return Number(item.sizeBytes || 0) >= LARGE_THRESHOLD_BYTES;
  return item.kind === filter;
}

async function hydratePendingSizes(token) {
  const pending = state.items.filter((item) => item.sizeReady === false || (item.isDirectory && item.sizeBytes == null));
  if (pending.length === 0) return;

  for (let i = 0; i < pending.length; i += SIZE_BATCH_CHUNK) {
    if (token !== state.loadToken) return;
    const chunk = pending.slice(i, i + SIZE_BATCH_CHUNK);
    const paths = chunk.map((c) => c.path);

    try {
      const data = await apiFetch('/api/sizes', {
        method: 'POST',
        body: { paths },
      });
      if (token !== state.loadToken) return;

      const sizesMap = (data && data.sizes) || {};
      let updatedAny = false;

      for (const item of state.items) {
        const info = sizesMap[item.path];
        if (info) {
          item.sizeBytes = Number(info.bytes ?? 0);
          item.sizeReady = true;
          item.sizeTruncated = Boolean(info.truncated);
          if (info.itemCount !== undefined && info.itemCount !== null) {
            item.childCount = Number(info.itemCount);
          }
          updatedAny = true;
        }
      }

      if (updatedAny) {
        state.stats.knownBytes = state.items.reduce((sum, it) => sum + Number(it.sizeBytes || 0), 0);

        if (state.filter === 'large') {
          state.items = state.items.filter((it) => it.sizeReady === false || Number(it.sizeBytes || 0) >= LARGE_THRESHOLD_BYTES);
        }

        const { sort, order } = parseSortKey(state.sortKey);
        const shouldResort =
          sort === 'size' &&
          state.selectedPaths.size === 0 &&
          state.displayMode !== 'triage';

        if (shouldResort) {
          sortItemsInPlace(state.items, sort, order);
          const scrollTop = el.contentPane.scrollTop;
          renderContentPane();
          el.contentPane.scrollTop = scrollTop;
        } else {
          updateSizeCellsInPlace();
        }

        renderToolbarMeta();
        renderSelectionBar();
        if (state.inspectedPath && paths.includes(state.inspectedPath)) {
          renderInspector();
        }
      }
    } catch (err) {
      console.warn('Size hydration batch error:', err);
    }
  }
}

function sortItemsInPlace(items, sort, order) {
  const dir = order === 'asc' ? 1 : -1;
  items.sort((a, b) => {
    if (sort === 'size') {
      const sa = a.sizeBytes ?? -1;
      const sb = b.sizeBytes ?? -1;
      if (sa !== sb) return (sa - sb) * dir;
    } else if (sort === 'mtime') {
      const ma = a.mtimeMs ?? 0;
      const mb = b.mtimeMs ?? 0;
      if (ma !== mb) return (ma - mb) * dir;
    } else if (sort === 'kind') {
      const ka = String(a.kind || '');
      const kb = String(b.kind || '');
      if (ka !== kb) return ka.localeCompare(kb) * dir;
    }
    return String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' }) * (sort === 'name' ? dir : 1);
  });
}

function updateSizeCellsInPlace() {
  if (state.displayMode === 'triage') {
    const queue = getTriageQueue();
    const current = queue[state.triageIndex];
    const sizeEl = el.contentPane.querySelector('.triage-size-big');
    if (current && sizeEl) {
      sizeEl.textContent = current.sizeReady === false ? 'Calculating…' : formatBytes(current.sizeBytes, current.sizeTruncated);
    }
    return;
  }

  const maxBytes = getMaxBytes(state.items);

  if (state.displayMode === 'list') {
    const rows = el.contentPane.querySelectorAll('tr.file-row');
    for (const row of rows) {
      const p = row.dataset.path;
      const item = state.items.find((i) => i.path === p);
      if (!item) continue;
      const sizeTd = row.querySelector('td.col-size');
      if (sizeTd) {
        sizeTd.innerHTML = renderSizeCellHtml(item, maxBytes);
      }
      const subline = row.querySelector('.item-subline');
      if (subline && item.isDirectory && item.childCount != null) {
        subline.textContent = `${item.childCount.toLocaleString()} item${item.childCount === 1 ? '' : 's'}`;
      }
    }
  } else if (state.displayMode === 'gallery') {
    const cards = el.contentPane.querySelectorAll('.gallery-card');
    for (const card of cards) {
      const p = card.dataset.path;
      const item = state.items.find((i) => i.path === p);
      if (!item) continue;
      const sizeSpan = card.querySelector('.gallery-size');
      if (sizeSpan) {
        sizeSpan.innerHTML =
          item.sizeReady === false
            ? `<span class="size-shimmer">Calculating…</span>`
            : escapeHtml(formatBytes(item.sizeBytes, item.sizeTruncated));
      }
    }
  }
}

function getMaxBytes(items) {
  let max = 0;
  for (const item of items) {
    const b = Number(item.sizeBytes || 0);
    if (b > max) max = b;
  }
  return max || 1;
}

// ============================================================================
// Folder Peek & Text Preview Helpers
// ============================================================================

async function fetchFolderPeek(folderPath) {
  if (state.folderPeekCache.has(folderPath)) {
    return state.folderPeekCache.get(folderPath);
  }
  const data = await apiFetch(`/api/folder-peek?path=${encodeURIComponent(folderPath)}`);
  state.folderPeekCache.set(folderPath, data);
  return data;
}

async function fetchTextSnippet(filePath) {
  if (state.textPreviewCache.has(filePath)) {
    return state.textPreviewCache.get(filePath);
  }
  const res = await fetch(previewUrl(filePath, false));
  if (!res.ok) throw new Error('Preview unavailable');
  const txt = await res.text();
  const clipped = txt.length > 4000 ? txt.slice(0, 4000) + '\n… (truncated)' : txt;
  state.textPreviewCache.set(filePath, clipped);
  return clipped;
}

// ============================================================================
// Actions: Bundle, Restore, Keep, Reveal, Custom Roots, Settings
// ============================================================================

async function bundlePaths(paths, { advanceTriage = false } = {}) {
  const selectable = paths.filter((p) => {
    const item = state.items.find((i) => i.path === p);
    return !item || isSelectable(item);
  });

  if (selectable.length === 0) {
    showToast({
      title: 'Protected item',
      subtitle: 'Protected system or top-level folders cannot be bundled.',
      tone: 'error',
    });
    return;
  }

  try {
    const categoryHint = state.view === 'screenshots' ? 'Screenshots' : undefined;
    const res = await apiFetch('/api/bundle/add', {
      method: 'POST',
      body: categoryHint ? { paths: selectable, categoryHint } : { paths: selectable },
    });

    if (res.state) {
      applyBundleState(res.state);
    } else {
      await refreshBundle();
    }

    const bundledArr = Array.isArray(res.bundled) ? res.bundled : [];
    const errorsArr = Array.isArray(res.errors) ? res.errors : [];

    const bundledIds = bundledArr
      .map((entry) => (typeof entry === 'string' ? entry : entry.id))
      .filter(Boolean);
    const bundledOriginalPaths = new Set(
      bundledArr
        .map((entry) => (typeof entry === 'object' ? entry.originalPath : null))
        .filter(Boolean)
    );

    const errorPathSet = new Set(errorsArr.map((e) => e.path).filter(Boolean));
    for (const p of selectable) {
      if (!errorPathSet.has(p)) bundledOriginalPaths.add(p);
    }

    const prevInspectedIdx = state.items.findIndex((i) => i.path === state.inspectedPath);
    state.items = state.items.filter((i) => !bundledOriginalPaths.has(i.path));
    for (const p of bundledOriginalPaths) {
      state.selectedPaths.delete(p);
    }

    if (state.inspectedPath && bundledOriginalPaths.has(state.inspectedPath)) {
      const nextItem = state.items[Math.min(prevInspectedIdx, state.items.length - 1)] || null;
      state.inspectedPath = nextItem ? nextItem.path : null;
    }

    state.stats.totalCount = Math.max(0, state.items.length);
    state.stats.knownBytes = state.items.reduce((sum, it) => sum + Number(it.sizeBytes || 0), 0);
    state.stats.keptCount = state.items.filter((it) => it.isKept).length;

    if (advanceTriage) {
      state.triageStats.bundled += bundledOriginalPaths.size;
      const queue = getTriageQueue();
      if (state.triageIndex >= queue.length) {
        state.triageIndex = Math.max(0, queue.length - 1);
      }
    }

    if (state.lightbox.open) {
      state.lightbox.items = state.lightbox.items.filter((i) => !bundledOriginalPaths.has(i.path));
      if (state.lightbox.items.length === 0) {
        closeLightbox();
      } else {
        state.lightbox.index = Math.min(state.lightbox.index, state.lightbox.items.length - 1);
        renderLightbox();
      }
    }

    const folderLabel = basename(state.bundleDir) || 'Review_Before_Delete';
    const count = bundledArr.length || bundledOriginalPaths.size;
    if (count > 0) {
      const firstName =
        (bundledArr[0] && typeof bundledArr[0] === 'object' && bundledArr[0].name) ||
        basename(selectable[0]);
      const batch = {
        ids: bundledIds,
        count,
        label: count === 1 ? `"${firstName}"` : `${count} items`,
      };
      if (bundledIds.length > 0) {
        state.undoStack.push(batch);
      }

      showToast({
        title: `Bundled ${batch.label} into ${folderLabel}`,
        subtitle: 'Moved safely for review — press Z or click Undo to restore.',
        tone: 'stage',
        actionLabel: bundledIds.length > 0 ? 'Undo / Restore' : '',
        onAction: bundledIds.length > 0 ? () => undoBatch(batch) : null,
      });
    }

    if (errorsArr.length > 0) {
      showToast({
        title: `${errorsArr.length} item(s) skipped`,
        subtitle: errorsArr[0].error || errorsArr[0].message || 'Could not move item.',
        tone: 'error',
      });
    }

    renderSidebar();
    renderToolbarMeta();
    renderContentPane();
    renderInspector();
    renderSelectionBar();
    if (state.view === 'screenshots') {
      state.screenshotCount = Math.max(0, (state.screenshotCount ?? 0) - count);
      renderSidebar();
    } else {
      refreshScreenshotCount();
    }
  } catch (err) {
    showToast({ title: 'Could not bundle item', subtitle: err.message, tone: 'error' });
  }
}

async function undoBatch(batch) {
  if (!batch || !batch.ids || batch.ids.length === 0) return;
  const idx = state.undoStack.indexOf(batch);
  if (idx >= 0) state.undoStack.splice(idx, 1);

  let restoredCount = 0;
  let lastError = '';
  for (const id of batch.ids) {
    try {
      const res = await apiFetch('/api/bundle/restore', {
        method: 'POST',
        body: { id },
      });
      if (res.state) applyBundleState(res.state);
      restoredCount += 1;
    } catch (err) {
      lastError = err.message;
    }
  }

  renderSidebar();
  if (state.view === 'bundle') {
    await refreshBundle();
  } else {
    state.folderPeekCache.clear();
    await fetchCurrentListing();
    refreshScreenshotCount();
  }

  if (restoredCount > 0) {
    showToast({
      title: `Restored ${restoredCount === 1 ? batch.label : `${restoredCount} items`}`,
      subtitle: 'Moved back to original location.',
      tone: 'safe',
    });
  } else if (lastError) {
    showToast({ title: 'Restore failed', subtitle: lastError, tone: 'error' });
  }
}

async function undoLastBundled() {
  if (state.undoStack.length === 0) {
    showToast({ title: 'Nothing to undo', subtitle: 'Bundle an item first to undo with Z.' });
    return;
  }
  const latest = state.undoStack.pop();
  await undoBatch(latest);
}

async function restoreSingleEntry(id, entryName) {
  try {
    const res = await apiFetch('/api/bundle/restore', {
      method: 'POST',
      body: { id },
    });
    if (res.state) {
      applyBundleState(res.state);
    } else {
      await refreshBundle();
    }
    renderSidebar();
    if (state.view === 'bundle') {
      renderBundleView();
    } else {
      await fetchCurrentListing();
    }
    refreshScreenshotCount();
    showToast({
      title: `Restored "${entryName || basename(res.restoredTo || '')}"`,
      subtitle: res.restoredTo ? `Returned to ${shortenHome(res.restoredTo)}` : 'Returned to original location.',
      tone: 'safe',
    });
  } catch (err) {
    showToast({ title: 'Restore failed', subtitle: err.message, tone: 'error' });
  }
}

async function restoreAllEntries() {
  try {
    const res = await apiFetch('/api/bundle/restore-all', { method: 'POST' });
    if (res.state) {
      applyBundleState(res.state);
    } else {
      await refreshBundle();
    }
    state.undoStack = [];
    renderSidebar();
    if (state.view === 'bundle') {
      renderBundleView();
    } else {
      await fetchCurrentListing();
    }
    refreshScreenshotCount();

    const restoredCount = Array.isArray(res.restored) ? res.restored.length : Number(res.restored || 0);
    const errCount = Array.isArray(res.errors) ? res.errors.length : 0;
    showToast({
      title: `Restored ${restoredCount} item${restoredCount === 1 ? '' : 's'}`,
      subtitle: errCount > 0 ? `${errCount} item(s) could not be restored.` : 'All staged files moved back to their original paths.',
      tone: errCount > 0 ? 'stage' : 'safe',
    });
  } catch (err) {
    showToast({ title: 'Restore All failed', subtitle: err.message, tone: 'error' });
  }
}

async function pruneMissingEntries() {
  try {
    const res = await apiFetch('/api/bundle/prune-missing', { method: 'POST' });
    if (res.state) {
      applyBundleState(res.state);
    } else {
      await refreshBundle();
    }
    renderSidebar();
    renderBundleView();
    showToast({
      title: `Cleared ${res.removedCount ?? 0} already-removed entr${res.removedCount === 1 ? 'y' : 'ies'}`,
      subtitle: 'Review Bundle manifest is now synced with the file system.',
      tone: 'safe',
    });
  } catch (err) {
    showToast({ title: 'Failed to clear entries', subtitle: err.message, tone: 'error' });
  }
}

async function setKeptStatus(paths, kept, { advanceTriage = false } = {}) {
  if (!paths || paths.length === 0) return;
  try {
    await apiFetch('/api/keep', {
      method: 'POST',
      body: { paths, kept: Boolean(kept) },
    });

    const pathSet = new Set(paths);
    for (const item of state.items) {
      if (pathSet.has(item.path)) {
        item.isKept = Boolean(kept);
      }
    }

    if (kept && state.hideKept) {
      state.items = state.items.filter((i) => !pathSet.has(i.path));
      for (const p of pathSet) state.selectedPaths.delete(p);
      if (state.inspectedPath && pathSet.has(state.inspectedPath)) {
        state.inspectedPath = state.items[0]?.path || null;
      }
    }

    state.stats.keptCount = state.items.filter((i) => i.isKept).length;

    if (advanceTriage) {
      state.triageStats.kept += paths.length;
      if (!state.hideKept) {
        state.triageSkipped.add(paths[0]);
      }
      const queue = getTriageQueue();
      if (state.triageIndex >= queue.length) {
        state.triageIndex = Math.max(0, queue.length - 1);
      }
    }

    renderToolbarMeta();
    renderContentPane();
    renderInspector();
    renderSelectionBar();
    if (state.lightbox.open) renderLightbox();

    showToast({
      title: kept
        ? `Marked ${paths.length === 1 ? `"${basename(paths[0])}"` : `${paths.length} items`} as Kept`
        : `Unmarked ${paths.length === 1 ? `"${basename(paths[0])}"` : `${paths.length} items`}`,
      tone: 'safe',
      duration: 3200,
    });
  } catch (err) {
    showToast({ title: 'Could not update Kept state', subtitle: err.message, tone: 'error' });
  }
}

async function revealInFileManager(targetPath, openFolder = false) {
  if (!targetPath) return;
  try {
    await apiFetch('/api/reveal', {
      method: 'POST',
      body: { path: targetPath, openFolder: Boolean(openFolder) },
    });
  } catch (err) {
    showToast({ title: 'Could not open in your file manager', subtitle: err.message, tone: 'error' });
  }
}

async function addCustomRoot(folderPath) {
  await apiFetch('/api/roots/custom', {
    method: 'POST',
    body: { path: folderPath.trim() },
  });
  await refreshRoots();
  showToast({ title: 'Folder pinned to sidebar', subtitle: shortenHome(folderPath.trim()), tone: 'safe' });
}

async function removeCustomRoot(folderPath) {
  try {
    await apiFetch('/api/roots/custom', {
      method: 'DELETE',
      body: { path: folderPath },
    });
    await refreshRoots();
  } catch (err) {
    showToast({ title: 'Could not remove folder', subtitle: err.message, tone: 'error' });
  }
}

// ============================================================================
// Rendering: Shell, Sidebar, Breadcrumbs, Toolbar
// ============================================================================

function updateShellVisibility() {
  const isBundle = state.view === 'bundle';
  el.browseToolbar.classList.toggle('hidden', isBundle);
  el.browseWorkspace.classList.toggle('hidden', isBundle);
  el.bundleWorkspace.classList.toggle('hidden', !isBundle);
  el.browseNavControls.classList.toggle('hidden', isBundle);
  if (isBundle) {
    el.selectionBar.classList.add('hidden');
  }

  for (const btn of el.modeButtons) {
    const active = btn.dataset.mode === state.displayMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  }

  const showInspector = !isBundle && state.displayMode !== 'triage' && state.inspectorOpen;
  el.inspectorDrawer.classList.toggle('collapsed', !showInspector);
  el.btnToggleInspector.classList.toggle('active', state.inspectorOpen);
}

function renderSidebar() {
  const hasScreenshotsInRoots = state.roots.some((r) => r.id === 'screenshots' || r.kind === 'screenshots');
  const quickList = [];

  if (!hasScreenshotsInRoots) {
    quickList.push({
      id: 'screenshots',
      name: 'Screenshots',
      kind: 'screenshots',
      icon: 'screenshots',
      exists: true,
      itemCount: state.screenshotCount,
      description: 'Smart screenshot gallery',
    });
  }

  for (const root of state.roots) {
    if (root.exists === false) continue;
    const isShot = root.id === 'screenshots' || root.kind === 'screenshots';
    quickList.push({
      ...root,
      itemCount: isShot && state.screenshotCount !== null ? state.screenshotCount : root.itemCount,
    });
  }

  el.quickLocationsList.innerHTML = quickList
    .map((root) => {
      const isShot = root.id === 'screenshots' || root.kind === 'screenshots';
      const active =
        (isShot && state.view === 'screenshots') ||
        (!isShot && state.view === 'browse' && state.currentPath === root.path);
      const badge = root.itemCount !== null && root.itemCount !== undefined
        ? `<span class="nav-badge">${Number(root.itemCount).toLocaleString()}</span>`
        : '';
      return `
        <li>
          <button
            class="nav-item ${active ? 'active' : ''}"
            type="button"
            data-nav-kind="${isShot ? 'screenshots' : 'browse'}"
            data-path="${escapeHtml(root.path || '')}"
            title="${escapeHtml(root.description || root.path || root.name)}"
          >
            <span class="nav-icon">${getRootIcon(root)}</span>
            <span class="nav-label">${escapeHtml(root.name)}</span>
            ${badge}
          </button>
        </li>
      `;
    })
    .join('');

  if (state.customRoots.length === 0) {
    el.customRootsList.innerHTML = '';
    el.btnAddFolderEmpty.classList.remove('hidden');
  } else {
    el.btnAddFolderEmpty.classList.add('hidden');
    el.customRootsList.innerHTML = state.customRoots
      .map((root) => {
        const active = state.view === 'browse' && state.currentPath === root.path;
        return `
          <li class="nav-item-wrap">
            <button
              class="nav-item ${active ? 'active' : ''}"
              type="button"
              data-nav-kind="browse"
              data-path="${escapeHtml(root.path)}"
              title="${escapeHtml(root.path)}"
            >
              <span class="nav-icon">${ICONS.folder}</span>
              <span class="nav-label">${escapeHtml(root.name || basename(root.path))}</span>
              ${root.itemCount != null ? `<span class="nav-badge">${Number(root.itemCount).toLocaleString()}</span>` : ''}
            </button>
            <button
              class="nav-remove-btn"
              type="button"
              data-remove-custom="${escapeHtml(root.path)}"
              title="Remove from sidebar (does not touch folder)"
              aria-label="Remove ${escapeHtml(root.name || basename(root.path))} from sidebar"
            >
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M18 6 6 18M6 6l12 12"/></svg>
            </button>
          </li>
        `;
      })
      .join('');
  }

  const activeCount = state.bundle.activeCount;
  el.bundleSidebarCard.classList.toggle('has-items', activeCount > 0);
  el.bundleSidebarCard.classList.toggle('viewing', state.view === 'bundle');
  el.sidebarBundleSize.textContent = formatBytes(state.bundle.totalBytes);
  el.sidebarBundleCount.textContent = `${activeCount} item${activeCount === 1 ? '' : 's'} staged`;

  const catSummary = normalizeBundleCategories(state.bundle);
  el.sidebarBundleChips.innerHTML = catSummary
    .slice(0, 4)
    .map((c) => `<span class="bundle-chip">${escapeHtml(c.name)} · ${c.count}</span>`)
    .join('');
}

function normalizeBundleCategories(bundle) {
  const map = new Map();
  const items = Array.isArray(bundle.items) ? bundle.items : [];
  for (const item of items) {
    if (item.existsInBundle === false) continue;
    const cat = item.category || 'Other';
    const existing = map.get(cat) || { name: cat, count: 0, bytes: 0 };
    existing.count += 1;
    existing.bytes += Number(item.sizeBytes || 0);
    map.set(cat, existing);
  }
  if (map.size === 0 && bundle.categories && typeof bundle.categories === 'object') {
    if (Array.isArray(bundle.categories)) {
      for (const entry of bundle.categories) {
        if (entry && entry.name) {
          map.set(entry.name, { name: entry.name, count: Number(entry.count || 0), bytes: Number(entry.bytes || 0) });
        }
      }
    } else {
      for (const [k, v] of Object.entries(bundle.categories)) {
        if (typeof v === 'number') {
          map.set(k, { name: k, count: v, bytes: 0 });
        } else if (v && typeof v === 'object') {
          map.set(k, { name: k, count: Number(v.count || 0), bytes: Number(v.bytes || 0) });
        }
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => b.count - a.count);
}

function renderBreadcrumbs() {
  if (state.view === 'bundle') {
    el.breadcrumbs.innerHTML = `
      <button class="crumb-btn" type="button" data-back-to-browse>← Back to Browse</button>
      <span class="crumb-sep">/</span>
      <span class="crumb-current">
        ${ICONS.bundleBox}
        <span>Review Bundle</span>
      </span>
    `;
    return;
  }

  if (state.view === 'screenshots') {
    el.btnUpLevel.disabled = true;
    el.breadcrumbs.innerHTML = `
      <span class="crumb-current">
        ${ICONS.screenshots}
        <span>Screenshots · Smart View</span>
      </span>
    `;
    return;
  }

  el.btnUpLevel.disabled = !state.parentPath || state.parentPath === state.currentPath;

  const crumbs = state.breadcrumbs.length > 0
    ? state.breadcrumbs
    : state.currentPath
      ? [{ name: basename(state.currentPath) || '/', path: state.currentPath }]
      : [];

  el.breadcrumbs.innerHTML = crumbs
    .map((crumb, idx) => {
      const isLast = idx === crumbs.length - 1;
      const sep = idx > 0 ? `<span class="crumb-sep">/</span>` : '';
      if (isLast) {
        return `${sep}<span class="crumb-current" title="${escapeHtml(crumb.path)}">${escapeHtml(crumb.name)}</span>`;
      }
      return `${sep}<button class="crumb-btn" type="button" data-crumb-path="${escapeHtml(crumb.path)}" title="${escapeHtml(crumb.path)}">${escapeHtml(crumb.name)}</button>`;
    })
    .join('');
}

function renderToolbarMeta() {
  const count = state.items.length;
  const known = formatBytes(state.stats.knownBytes);
  const kept = state.items.filter((i) => i.isKept).length;
  const parts = [`${count} item${count === 1 ? '' : 's'}`, known];
  if (kept > 0) parts.push(`${kept} kept`);
  el.dirStatsSummary.textContent = parts.join(' · ');

  const selectableCount = state.items.filter(isSelectable).length;
  const allSelected = selectableCount > 0 && state.items.filter(isSelectable).every((i) => state.selectedPaths.has(i.path));
  el.btnSelectAllVisible.textContent = allSelected ? 'Deselect All' : 'Select All';
  el.btnSelectAllVisible.disabled = selectableCount === 0;
}

function syncFilterPillsUI() {
  for (const pill of el.filterPills) {
    pill.classList.toggle('active', pill.dataset.filter === state.filter);
  }
}

// ============================================================================
// Rendering: Browse Views (List, Gallery, Focus Triage)
// ============================================================================

function renderContentPane() {
  if (state.loading) {
    el.contentPane.innerHTML = `
      <div class="state-box">
        <div class="spinner" aria-hidden="true"></div>
        <h3 class="state-title">Scanning folder…</h3>
        <p class="state-desc">Reading metadata and preparing visual previews.</p>
      </div>
    `;
    return;
  }

  if (state.error) {
    el.contentPane.innerHTML = `
      <div class="state-box">
        <div class="state-icon">${ICONS.folder}</div>
        <h3 class="state-title">Could not open location</h3>
        <p class="state-desc">${escapeHtml(state.error)}</p>
        <button class="btn btn-ghost btn-sm" type="button" data-retry-load>Try Again</button>
      </div>
    `;
    return;
  }

  if (state.items.length === 0) {
    const hasFilters = state.search.trim() || state.filter !== 'all' || state.hideKept;
    el.contentPane.innerHTML = `
      <div class="state-box">
        <div class="state-icon">${state.view === 'screenshots' ? ICONS.screenshots : ICONS.folder}</div>
        <h3 class="state-title">${hasFilters ? 'No matching items' : 'This folder is clean'}</h3>
        <p class="state-desc">
          ${hasFilters
            ? 'Try clearing your search text or switching back to the All filter.'
            : 'There are no items to review in this location.'}
        </p>
        ${hasFilters ? `<button class="btn btn-ghost btn-sm" type="button" data-reset-filters>Reset Filters</button>` : ''}
      </div>
    `;
    return;
  }

  if (state.displayMode === 'list') {
    renderListView();
  } else if (state.displayMode === 'gallery') {
    renderGalleryView();
  } else {
    renderTriageView();
  }
}

function renderSizeCellHtml(item, maxBytes) {
  if (item.sizeReady === false || (item.isDirectory && item.sizeBytes == null)) {
    return `<span class="size-shimmer">Calculating…</span>`;
  }
  const bytes = Number(item.sizeBytes || 0);
  const pct = maxBytes > 0 ? Math.max(bytes > 0 ? 3 : 0, Math.min(100, Math.round((bytes / maxBytes) * 100))) : 0;
  const isLarge = bytes >= LARGE_THRESHOLD_BYTES;
  return `
    <div class="size-cell">
      <div class="size-top">
        <span class="size-value tabular">${escapeHtml(formatBytes(bytes, item.sizeTruncated))}</span>
      </div>
      <div class="size-bar-track">
        <div class="size-bar-fill ${isLarge ? 'is-large' : ''}" style="width:${pct}%"></div>
      </div>
    </div>
  `;
}

function renderBadgesHtml(item) {
  const badges = [];
  if (item.isBundleFolder) {
    badges.push(`<span class="badge badge-review-folder" title="This is your TidyStorage Review Bundle folder">Review Folder</span>`);
  } else if (item.protected) {
    badges.push(`<span class="badge badge-protected" title="${escapeHtml(item.protectedReason || 'Protected path')}">Protected</span>`);
  }
  if (item.isKept) {
    badges.push(`<span class="badge badge-kept">Kept</span>`);
  }
  if (item.isScreenshot && state.view !== 'screenshots') {
    badges.push(`<span class="badge badge-screenshot">Screenshot</span>`);
  }
  if (item.isCloudOnly) {
    badges.push(`<span class="badge badge-cloud" title="Stored in iCloud (not downloaded locally) — previewed via macOS QuickLook">iCloud</span>`);
  }
  return badges.join('');
}

function renderListView() {
  const maxBytes = getMaxBytes(state.items);
  const selectableItems = state.items.filter(isSelectable);
  const allChecked = selectableItems.length > 0 && selectableItems.every((i) => state.selectedPaths.has(i.path));

  const rowsHtml = state.items
    .map((item, idx) => {
      const selectable = isSelectable(item);
      const checked = state.selectedPaths.has(item.path);
      const inspected = state.inspectedPath === item.path;
      const thumbHtml = hasImagePreview(item)
        ? `<img src="${previewUrl(item.path, true)}" alt="" loading="lazy" data-fallback-icon />`
        : getItemIcon(item, false);
      const thumbClass = item.isBundleFolder ? 'is-bundle' : item.isDirectory ? 'is-folder' : '';

      const subline = item.isDirectory
        ? item.childCount != null
          ? `${item.childCount.toLocaleString()} item${item.childCount === 1 ? '' : 's'}`
          : 'Folder'
        : state.view === 'screenshots'
          ? shortenHome(item.parentPath || '')
          : (getExtension(item).replace('.', '').toUpperCase() || item.kind || '');

      return `
        <tr
          class="file-row ${checked ? 'checked' : ''} ${inspected ? 'inspected' : ''} ${item.isKept ? 'is-kept' : ''}"
          data-path="${escapeHtml(item.path)}"
          data-index="${idx}"
        >
          <td class="col-check">
            <input
              type="checkbox"
              class="row-check"
              data-check-path="${escapeHtml(item.path)}"
              data-index="${idx}"
              ${checked ? 'checked' : ''}
              ${selectable ? '' : 'disabled'}
              aria-label="Select ${escapeHtml(item.name)}"
              title="${selectable ? 'Select for batch bundling' : escapeHtml(item.protectedReason || 'Protected item')}"
            />
          </td>
          <td class="col-name">
            <div class="name-cell">
              <div class="item-thumb ${thumbClass}">${thumbHtml}</div>
              <div class="name-meta">
                <div class="name-line">
                  <span class="item-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
                  ${renderBadgesHtml(item)}
                </div>
                <div class="item-subline tabular">${escapeHtml(subline)}</div>
              </div>
            </div>
          </td>
          <td class="col-kind">
            <span class="badge badge-kind">${escapeHtml(item.isDirectory ? 'Folder' : item.kind || 'File')}</span>
          </td>
          <td class="col-date tabular" title="${escapeHtml(formatDateTime(item.mtimeMs))}">
            ${escapeHtml(formatDate(item.mtimeMs))}
          </td>
          <td class="col-size">
            ${renderSizeCellHtml(item, maxBytes)}
          </td>
          <td class="col-actions">
            <div class="row-actions">
              <button
                class="row-action-btn stage-btn"
                type="button"
                data-action="bundle"
                data-path="${escapeHtml(item.path)}"
                ${selectable ? '' : 'disabled'}
                title="${selectable ? 'Bundle for Review (Safe Move)' : escapeHtml(item.protectedReason || 'Protected')}"
              >
                ${ICONS.bundleBox}
                <span>Bundle</span>
              </button>
              <button
                class="row-action-btn keep-btn ${item.isKept ? 'active' : ''}"
                type="button"
                data-action="keep"
                data-path="${escapeHtml(item.path)}"
                title="${item.isKept ? 'Unmark Kept' : 'Mark as Kept'}"
              >
                ${ICONS.check}
              </button>
              <button
                class="row-action-btn"
                type="button"
                data-action="reveal"
                data-path="${escapeHtml(item.path)}"
                title="Reveal in your file manager"
              >
                ${ICONS.finder}
              </button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  el.contentPane.innerHTML = `
    <table class="list-table">
      <thead>
        <tr>
          <th class="col-check">
            <input type="checkbox" id="theadSelectAll" class="row-check" ${allChecked ? 'checked' : ''} ${selectableItems.length ? '' : 'disabled'} aria-label="Select all visible" />
          </th>
          <th class="col-name">Name</th>
          <th class="col-kind">Kind</th>
          <th class="col-date">Modified</th>
          <th class="col-size">Size</th>
          <th class="col-actions">Actions</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;

  attachImageFallbacks(el.contentPane);
}

function renderGalleryView() {
  const cardsHtml = state.items
    .map((item, idx) => {
      const selectable = isSelectable(item);
      const checked = state.selectedPaths.has(item.path);
      const inspected = state.inspectedPath === item.path;
      const isImg = hasImagePreview(item);
      const mediaHtml = isImg
        ? `<img src="${previewUrl(item.path, true)}" alt="${escapeHtml(item.name)}" loading="lazy" data-fallback-icon />`
        : `
          <div class="gallery-fallback ${item.isDirectory ? 'is-folder' : ''}">
            ${getItemIcon(item, true)}
            <span class="gallery-fallback-label">${escapeHtml(item.isDirectory ? (item.childCount != null ? `${item.childCount} items` : 'Folder') : (getExtension(item).toUpperCase() || item.kind || 'File'))}</span>
          </div>
        `;

      const sizeDisplay =
        item.sizeReady === false || (item.isDirectory && item.sizeBytes == null)
          ? `<span class="size-shimmer">Calculating…</span>`
          : escapeHtml(formatBytes(item.sizeBytes, item.sizeTruncated));

      return `
        <article
          class="gallery-card ${checked ? 'checked' : ''} ${inspected ? 'inspected' : ''}"
          data-path="${escapeHtml(item.path)}"
          data-index="${idx}"
        >
          <div class="gallery-media">
            <div class="gallery-check-wrap">
              <input
                type="checkbox"
                class="row-check"
                data-check-path="${escapeHtml(item.path)}"
                data-index="${idx}"
                ${checked ? 'checked' : ''}
                ${selectable ? '' : 'disabled'}
                aria-label="Select ${escapeHtml(item.name)}"
              />
            </div>
            <div class="gallery-badges">${renderBadgesHtml(item)}</div>
            ${mediaHtml}
            <div class="gallery-hover-actions">
              <button class="gallery-pill-btn" type="button" data-action="quicklook" data-path="${escapeHtml(item.path)}" title="QuickLook (Space)">
                ${ICONS.zoom}
                <span>Preview</span>
              </button>
              <div style="display:flex;gap:4px;">
                <button class="gallery-pill-btn" type="button" data-action="keep" data-path="${escapeHtml(item.path)}" title="${item.isKept ? 'Unmark Kept' : 'Mark Kept'}">
                  ${ICONS.check}
                </button>
                <button class="gallery-pill-btn stage" type="button" data-action="bundle" data-path="${escapeHtml(item.path)}" ${selectable ? '' : 'disabled'} title="Bundle for Review">
                  ${ICONS.bundleBox}
                  <span>Bundle</span>
                </button>
              </div>
            </div>
          </div>
          <div class="gallery-info">
            <div class="gallery-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</div>
            <div class="gallery-meta-row tabular">
              <span class="gallery-size">${sizeDisplay}</span>
              <span>${escapeHtml(formatDate(item.mtimeMs))}</span>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  el.contentPane.innerHTML = `<div class="gallery-grid">${cardsHtml}</div>`;
  attachImageFallbacks(el.contentPane);
}

// ============================================================================
// Focus Triage View (1-by-1 Decision Deck)
// ============================================================================

function getTriageQueue() {
  return state.items.filter((item) => isSelectable(item) && !state.triageSkipped.has(item.path));
}

function renderTriageView() {
  const totalSelectable = state.items.filter(isSelectable).length;
  const queue = getTriageQueue();

  if (queue.length === 0) {
    const skippedCount = state.triageSkipped.size;
    el.contentPane.innerHTML = `
      <div class="triage-shell">
        <div class="triage-done">
          <div class="triage-done-icon">${ICONS.shield}</div>
          <h2 class="state-title">Triage Complete for This View</h2>
          <p class="state-desc">
            You bundled <strong>${state.triageStats.bundled}</strong>, kept <strong>${state.triageStats.kept}</strong>, and skipped <strong>${skippedCount}</strong> item${skippedCount === 1 ? '' : 's'}.
            Nothing has been permanently deleted.
          </p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:6px;">
            <button class="btn btn-stage" type="button" data-open-bundle>Review Bundle (${state.bundle.activeCount})</button>
            ${skippedCount > 0 ? `<button class="btn btn-ghost" type="button" data-triage-reset-skipped>Review ${skippedCount} Skipped</button>` : ''}
            <button class="btn btn-ghost" type="button" data-switch-mode="list">Back to List</button>
          </div>
        </div>
      </div>
    `;
    return;
  }

  state.triageIndex = Math.max(0, Math.min(state.triageIndex, queue.length - 1));
  const item = queue[state.triageIndex];
  state.inspectedPath = item.path;

  const doneCount = Math.max(0, totalSelectable - queue.length);
  const currentNum = doneCount + state.triageIndex + 1;
  const pct = totalSelectable > 0 ? Math.round(((currentNum - 1) / totalSelectable) * 100) : 0;

  let stageHtml = '';
  if (isVideoItem(item) && !item.isCloudOnly) {
    stageHtml = `
      <video controls preload="metadata" src="${previewUrl(item.path, false)}"></video>
      <button class="btn btn-ghost btn-sm triage-zoom-btn" type="button" data-action="quicklook" data-path="${escapeHtml(item.path)}">
        ${ICONS.zoom}<span>Expand</span><kbd>Space</kbd>
      </button>
    `;
  } else if (hasImagePreview(item)) {
    stageHtml = `
      <img src="${previewUrl(item.path, false)}" alt="${escapeHtml(item.name)}" data-action="quicklook" data-path="${escapeHtml(item.path)}" data-fallback-icon />
      <button class="btn btn-ghost btn-sm triage-zoom-btn" type="button" data-action="quicklook" data-path="${escapeHtml(item.path)}">
        ${ICONS.zoom}<span>QuickLook</span><kbd>Space</kbd>
      </button>
    `;
  } else if (item.isDirectory) {
    stageHtml = `
      <div id="triageFolderPeek" class="triage-peek">
        <div class="triage-peek-header">
          <span>Folder contents preview</span>
          <span class="tabular">Loading sample…</span>
        </div>
      </div>
    `;
  } else if (isTextItem(item)) {
    stageHtml = `
      <div id="triageTextPreview" class="triage-peek">
        <div class="triage-peek-header"><span>Text Preview</span><span>Loading…</span></div>
      </div>
    `;
  } else {
    stageHtml = `
      <div class="gallery-fallback">
        ${getItemIcon(item, true)}
        <span class="gallery-fallback-label">${escapeHtml(getExtension(item).toUpperCase() || item.kind || 'File')}</span>
      </div>
    `;
  }

  const sizeLabel =
    item.sizeReady === false || (item.isDirectory && item.sizeBytes == null)
      ? 'Calculating…'
      : formatBytes(item.sizeBytes, item.sizeTruncated);

  el.contentPane.innerHTML = `
    <div class="triage-shell">
      <div class="triage-header">
        <div class="triage-progress-wrap">
          <div class="triage-progress-labels tabular">
            <span><strong>Card ${currentNum}</strong> of ${totalSelectable}</span>
            <span>${queue.length} remaining in deck</span>
          </div>
          <div class="triage-progress-bar">
            <div class="triage-progress-fill" style="width:${pct}%"></div>
          </div>
        </div>
        <div class="triage-session-pills tabular">
          <span class="badge badge-review-folder">Bundled: ${state.triageStats.bundled}</span>
          <span class="badge badge-kept">Kept: ${state.triageStats.kept}</span>
          <span class="badge badge-kind">Skipped: ${state.triageStats.skipped}</span>
        </div>
      </div>

      <article class="triage-card">
        <div class="triage-stage">${stageHtml}</div>

        <div class="triage-details">
          <div class="triage-title-row">
            <h2 class="triage-filename">${escapeHtml(item.name)}</h2>
            <span class="triage-size-big tabular">${escapeHtml(sizeLabel)}</span>
          </div>
          <div class="triage-path mono" title="${escapeHtml(item.path)}">${escapeHtml(shortenHome(item.path))}</div>
          <div class="triage-meta-strip tabular">
            <span class="badge badge-kind">${escapeHtml(item.isDirectory ? 'Folder' : item.kind || 'File')}</span>
            ${renderBadgesHtml(item)}
            <span>Modified ${escapeHtml(formatDateTime(item.mtimeMs))}</span>
            ${item.isDirectory && item.childCount != null ? `<span>· ${item.childCount.toLocaleString()} items</span>` : ''}
          </div>
        </div>

        <div class="triage-actions">
          <button class="btn btn-stage btn-lg" type="button" data-triage-action="bundle">
            ${ICONS.bundleBox}
            <span>Bundle for Review</span>
            <kbd>B</kbd>
          </button>
          <button class="btn btn-ghost btn-lg" type="button" data-triage-action="skip">
            <span>Skip</span>
            <kbd>S</kbd>
          </button>
          <button class="btn btn-safe btn-lg" type="button" data-triage-action="keep">
            ${ICONS.check}
            <span>Keep</span>
            <kbd>K</kbd>
          </button>
        </div>
      </article>

      <div class="triage-secondary-bar">
        <span>Shortcuts: <kbd>B</kbd> Bundle · <kbd>S</kbd> Skip · <kbd>K</kbd> Keep · <kbd>Z</kbd> Undo · <kbd>Space</kbd> QuickLook</span>
        <div class="triage-secondary-actions">
          ${item.isDirectory ? `<button class="btn btn-ghost btn-sm" type="button" data-triage-action="open">Open Folder <kbd>O</kbd></button>` : ''}
          <button class="btn btn-ghost btn-sm" type="button" data-triage-action="reveal">Reveal in your file manager <kbd>F</kbd></button>
          <button class="btn btn-ghost btn-sm" type="button" data-triage-action="undo" ${state.undoStack.length === 0 ? 'disabled' : ''}>Undo Last <kbd>Z</kbd></button>
        </div>
      </div>
    </div>
  `;

  attachImageFallbacks(el.contentPane);

  if (item.isDirectory) {
    loadFolderPeekInto(document.getElementById('triageFolderPeek'), item.path);
  } else if (isTextItem(item)) {
    loadTextPreviewInto(document.getElementById('triageTextPreview'), item.path);
  }
}

async function loadFolderPeekInto(container, folderPath) {
  if (!container) return;
  try {
    const peek = await fetchFolderPeek(folderPath);
    if (!container.isConnected) return;
    const sample = Array.isArray(peek.sample) ? peek.sample : [];
    const total = peek.totalEntries ?? sample.length;

    if (sample.length === 0) {
      container.innerHTML = `
        <div class="triage-peek-header">
          <span>Folder contents</span>
          <span class="tabular">Empty folder</span>
        </div>
        <p class="state-desc" style="text-align:center;margin:28px 0;">This folder contains 0 files.</p>
      `;
      return;
    }

    container.innerHTML = `
      <div class="triage-peek-header">
        <span>Top entries inside folder</span>
        <span class="tabular">Showing ${sample.length} of ${Number(total).toLocaleString()}</span>
      </div>
      <ul class="peek-list">
        ${sample
          .map(
            (entry) => `
          <li class="peek-row">
            <span class="peek-row-left">
              <span class="nav-icon">${entry.isDirectory ? ICONS.folder : ICONS.file}</span>
              <span class="peek-row-name" title="${escapeHtml(entry.name)}">${escapeHtml(entry.name)}</span>
            </span>
            <span class="peek-row-size tabular">${entry.isDirectory ? 'Folder' : escapeHtml(formatBytes(entry.sizeBytes))}</span>
          </li>
        `
          )
          .join('')}
      </ul>
    `;
  } catch (err) {
    if (!container.isConnected) return;
    container.innerHTML = `
      <div class="triage-peek-header"><span>Folder contents</span></div>
      <p class="state-desc">Could not peek inside folder (${escapeHtml(err.message)}).</p>
    `;
  }
}

async function loadTextPreviewInto(container, filePath) {
  if (!container) return;
  try {
    const text = await fetchTextSnippet(filePath);
    if (!container.isConnected) return;
    container.innerHTML = `
      <div class="triage-peek-header"><span>Text Preview</span></div>
      <pre class="inspector-preview-text mono">${escapeHtml(text)}</pre>
    `;
  } catch {
    if (!container.isConnected) return;
    container.innerHTML = `<div class="gallery-fallback">${ICONS.fileLg}<span class="gallery-fallback-label">Preview unavailable</span></div>`;
  }
}

function handleTriageAction(action) {
  const queue = getTriageQueue();
  const item = queue[state.triageIndex];

  if (action === 'undo') {
    undoLastBundled();
    return;
  }
  if (!item) return;

  if (action === 'bundle') {
    bundlePaths([item.path], { advanceTriage: true });
  } else if (action === 'keep') {
    setKeptStatus([item.path], true, { advanceTriage: true });
  } else if (action === 'skip') {
    state.triageSkipped.add(item.path);
    state.triageStats.skipped += 1;
    renderTriageView();
  } else if (action === 'open' && item.isDirectory) {
    openBrowsePath(item.path);
  } else if (action === 'reveal') {
    revealInFileManager(item.path, false);
  }
}

// ============================================================================
// Rendering: Right Inspector Drawer
// ============================================================================

function renderInspector() {
  if (!state.inspectorOpen || state.displayMode === 'triage' || state.view === 'bundle') {
    return;
  }

  const item = state.items.find((i) => i.path === state.inspectedPath);
  if (!item) {
    el.inspectorBody.innerHTML = `
      <div class="inspector-empty">
        <p>Select any file or folder to inspect its preview, size, and contents.</p>
      </div>
    `;
    return;
  }

  const selectable = isSelectable(item);
  const sizeText =
    item.sizeReady === false || (item.isDirectory && item.sizeBytes == null)
      ? 'Calculating…'
      : formatBytes(item.sizeBytes, item.sizeTruncated);

  let previewHtml = '';
  if (isVideoItem(item) && !item.isCloudOnly) {
    previewHtml = `<video controls preload="metadata" src="${previewUrl(item.path, false)}"></video>`;
  } else if (hasImagePreview(item)) {
    previewHtml = `
      <img src="${previewUrl(item.path, false)}" alt="${escapeHtml(item.name)}" data-action="quicklook" data-path="${escapeHtml(item.path)}" data-fallback-icon />
      <button class="btn btn-ghost btn-sm inspector-zoom" type="button" data-action="quicklook" data-path="${escapeHtml(item.path)}" title="QuickLook (Space)">
        ${ICONS.zoom}
      </button>
    `;
  } else if (isTextItem(item)) {
    previewHtml = `<div id="inspectorTextBox" style="width:100%;padding:10px;color:var(--text-muted);font-size:11.5px;">Loading text preview…</div>`;
  } else {
    previewHtml = `
      <div class="gallery-fallback ${item.isDirectory ? 'is-folder' : ''}">
        ${getItemIcon(item, true)}
        <span class="gallery-fallback-label">${escapeHtml(item.isDirectory ? 'Folder' : getExtension(item).toUpperCase() || item.kind || 'File')}</span>
      </div>
    `;
  }

  el.inspectorBody.innerHTML = `
    <div class="inspector-preview">${previewHtml}</div>

    <div class="inspector-name-block">
      <h3 class="inspector-filename">${escapeHtml(item.name)}</h3>
      <div class="inspector-badges">
        <span class="badge badge-kind">${escapeHtml(item.isDirectory ? 'Folder' : item.kind || 'File')}</span>
        ${renderBadgesHtml(item)}
      </div>
    </div>

    ${
      !selectable
        ? `<div class="protected-note">
             <strong>Safe Guard:</strong> ${escapeHtml(item.protectedReason || (item.isBundleFolder ? 'This is your Review Bundle staging folder and cannot be bundled into itself.' : 'Protected paths cannot be bundled.'))}
           </div>`
        : ''
    }

    <div class="inspector-actions">
      <button class="btn btn-stage btn-block" type="button" data-action="bundle" data-path="${escapeHtml(item.path)}" ${selectable ? '' : 'disabled'}>
        ${ICONS.bundleBox}
        <span>Bundle for Review</span>
      </button>
      <div class="inspector-actions-row">
        <button class="btn btn-safe btn-sm" type="button" data-action="keep" data-path="${escapeHtml(item.path)}">
          ${ICONS.check}
          <span>${item.isKept ? 'Unmark Kept' : 'Mark Kept'}</span>
        </button>
        <button class="btn btn-ghost btn-sm" type="button" data-action="reveal" data-path="${escapeHtml(item.path)}">
          ${ICONS.finder}
          <span>File manager</span>
        </button>
      </div>
      ${
        item.isDirectory
          ? `<button class="btn btn-ghost btn-sm btn-block" type="button" data-action="open-folder" data-path="${escapeHtml(item.path)}">Open Folder</button>`
          : ''
      }
    </div>

    <div class="meta-grid tabular">
      <div class="meta-row">
        <span class="meta-key">Size</span>
        <span class="meta-val">${escapeHtml(sizeText)}</span>
      </div>
      ${
        item.isDirectory && item.childCount != null
          ? `<div class="meta-row"><span class="meta-key">Items</span><span class="meta-val">${item.childCount.toLocaleString()}</span></div>`
          : ''
      }
      <div class="meta-row">
        <span class="meta-key">Modified</span>
        <span class="meta-val">${escapeHtml(formatDateTime(item.mtimeMs))}</span>
      </div>
      <div class="meta-row">
        <span class="meta-key">Location</span>
        <span class="meta-val mono" style="font-size:11px;color:var(--text-secondary);">${escapeHtml(item.path)}</span>
      </div>
    </div>

    ${
      item.isDirectory
        ? `<div class="inspector-peek-card">
             <div class="inspector-section-title">
               <span>Folder Contents</span>
               <span id="inspectorPeekCount" class="tabular"></span>
             </div>
             <div id="inspectorFolderPeek" class="peek-list">
               <span class="size-shimmer">Peeking inside…</span>
             </div>
           </div>`
        : ''
    }
  `;

  attachImageFallbacks(el.inspectorBody);

  if (item.isDirectory) {
    loadInspectorPeek(item.path);
  } else if (isTextItem(item)) {
    loadInspectorText(item.path);
  }
}

async function loadInspectorPeek(folderPath) {
  const container = document.getElementById('inspectorFolderPeek');
  const countEl = document.getElementById('inspectorPeekCount');
  if (!container) return;
  try {
    const peek = await fetchFolderPeek(folderPath);
    if (!container.isConnected || state.inspectedPath !== folderPath) return;
    const sample = Array.isArray(peek.sample) ? peek.sample : [];
    const total = peek.totalEntries ?? sample.length;
    if (countEl) countEl.textContent = `${Number(total).toLocaleString()} total`;

    if (sample.length === 0) {
      container.innerHTML = `<span style="color:var(--text-muted);font-size:12px;">Empty folder</span>`;
      return;
    }

    container.innerHTML = sample
      .slice(0, 12)
      .map(
        (entry) => `
      <div class="peek-row">
        <span class="peek-row-left">
          <span class="nav-icon">${entry.isDirectory ? ICONS.folder : ICONS.file}</span>
          <span class="peek-row-name" title="${escapeHtml(entry.name)}">${escapeHtml(entry.name)}</span>
        </span>
        <span class="peek-row-size tabular">${entry.isDirectory ? 'Folder' : escapeHtml(formatBytes(entry.sizeBytes))}</span>
      </div>
    `
      )
      .join('');
  } catch {
    if (container.isConnected) {
      container.innerHTML = `<span style="color:var(--text-muted);font-size:12px;">Unable to read contents.</span>`;
    }
  }
}

async function loadInspectorText(filePath) {
  const box = document.getElementById('inspectorTextBox');
  if (!box) return;
  try {
    const txt = await fetchTextSnippet(filePath);
    if (!box.isConnected || state.inspectedPath !== filePath) return;
    box.outerHTML = `<pre class="inspector-preview-text mono">${escapeHtml(txt)}</pre>`;
  } catch {
    if (box.isConnected) {
      box.textContent = 'Preview unavailable.';
    }
  }
}

// ============================================================================
// Rendering: Floating Selection Bar
// ============================================================================

function renderSelectionBar() {
  if (state.view === 'bundle' || state.displayMode === 'triage' || state.selectedPaths.size === 0) {
    el.selectionBar.classList.add('hidden');
    return;
  }

  let totalBytes = 0;
  let count = 0;
  for (const p of state.selectedPaths) {
    const item = state.items.find((i) => i.path === p);
    if (item) {
      count += 1;
      totalBytes += Number(item.sizeBytes || 0);
    }
  }

  if (count === 0) {
    el.selectionBar.classList.add('hidden');
    return;
  }

  el.selectionCountBadge.textContent = `${count} selected`;
  el.selectionSizeText.textContent = formatBytes(totalBytes);
  el.selectionBar.classList.remove('hidden');
}

// ============================================================================
// Rendering: Dedicated Review Bundle View
// ============================================================================

function renderBundleView() {
  const b = state.bundle;
  const categories = normalizeBundleCategories(b);
  const allItems = b.items || [];

  const q = state.bundleSearch.trim().toLowerCase();
  const filtered = allItems.filter((entry) => {
    const matchesCat = state.bundleCategory === 'All' || (entry.category || 'Other') === state.bundleCategory;
    const matchesSearch =
      !q ||
      String(entry.name || '').toLowerCase().includes(q) ||
      String(entry.originalPath || '').toLowerCase().includes(q) ||
      String(entry.category || '').toLowerCase().includes(q);
    return matchesCat && matchesSearch;
  });

  const tabsHtml = [
    `<button class="filter-pill ${state.bundleCategory === 'All' ? 'active' : ''}" type="button" data-bundle-cat="All">All (${allItems.length})</button>`,
    ...categories.map(
      (cat) =>
        `<button class="filter-pill ${state.bundleCategory === cat.name ? 'active' : ''}" type="button" data-bundle-cat="${escapeHtml(cat.name)}">${escapeHtml(cat.name)} (${cat.count})</button>`
    ),
  ].join('');

  const itemsHtml =
    filtered.length === 0
      ? `
        <div class="state-box">
          <div class="state-icon">${ICONS.bundleBox}</div>
          <h3 class="state-title">${allItems.length === 0 ? 'Your Review Bundle is empty' : 'No matching staged items'}</h3>
          <p class="state-desc">
            ${
              allItems.length === 0
                ? 'Browse your folders or Screenshots and click "Bundle for Review" to stage items safely here.'
                : 'Try switching categories or clearing your search query.'
            }
          </p>
          ${allItems.length === 0 ? `<button class="btn btn-primary btn-sm" type="button" data-back-to-browse>Start Browsing</button>` : ''}
        </div>
      `
      : filtered
          .map((entry) => {
            const exists = entry.existsInBundle !== false;
            const isImg = exists && !entry.isDirectory && IMAGE_EXTENSIONS.has(String(entry.extension || getExtension(entry)).toLowerCase());
            const thumbHtml = isImg
              ? `<img src="${previewUrl(entry.bundledPath, true)}" alt="" loading="lazy" data-fallback-icon />`
              : entry.isDirectory
                ? ICONS.folder
                : ICONS.file;

            return `
              <article class="bundle-item-card ${exists ? '' : 'missing-in-bundle'}">
                <div class="bundle-item-thumb">${thumbHtml}</div>
                <div class="bundle-item-info">
                  <div class="bundle-item-top">
                    <span class="bundle-item-name">${escapeHtml(entry.name)}</span>
                    <span class="badge badge-kind">${escapeHtml(entry.category || 'Other')}</span>
                    <span class="badge badge-kind tabular">${escapeHtml(formatBytes(entry.sizeBytes))}</span>
                    ${entry.isDirectory && entry.itemCount != null ? `<span class="badge badge-kind tabular">${Number(entry.itemCount).toLocaleString()} items</span>` : ''}
                    ${!exists ? `<span class="badge badge-protected">Already removed externally</span>` : ''}
                    <span class="stats-summary tabular">Staged ${escapeHtml(formatDateTime(entry.bundledAt))}</span>
                  </div>
                  <div class="bundle-item-paths mono">
                    <div class="bundle-path-line" title="${escapeHtml(entry.originalPath)}">Original: ${escapeHtml(shortenHome(entry.originalPath))}</div>
                    <div class="bundle-path-line" title="${escapeHtml(entry.bundledPath)}"><span class="bundle-path-arrow">→</span>Bundled: ${escapeHtml(shortenHome(entry.bundledPath))}</div>
                  </div>
                </div>
                <div class="bundle-item-actions">
                  <button
                    class="btn btn-ghost btn-sm"
                    type="button"
                    data-bundle-reveal="${escapeHtml(entry.bundledPath)}"
                    ${exists ? '' : 'disabled'}
                    title="Reveal staged item in your file manager"
                  >
                    ${ICONS.finder}
                    <span>Reveal in your file manager</span>
                  </button>
                  <button
                    class="btn btn-safe btn-sm"
                    type="button"
                    data-bundle-restore="${escapeHtml(entry.id)}"
                    data-bundle-name="${escapeHtml(entry.name)}"
                    ${exists ? '' : 'disabled'}
                    title="Move item back to its original path"
                  >
                    ${ICONS.restore}
                    <span>Restore to Original Path</span>
                  </button>
                </div>
              </article>
            `;
          })
          .join('');

  el.bundleWorkspace.innerHTML = `
    <div class="bundle-view-inner">
      <div class="bundle-banner">
        <span class="bundle-banner-icon">${ICONS.shield}</span>
        <p>
          These items have been moved safely into <code class="mono">${escapeHtml(b.bundleDir || state.bundleDir)}</code>.
          <strong>Nothing has been deleted yet.</strong> Review them here or in your file manager, restore anything you want to keep, and delete the folder yourself whenever you're ready.
        </p>
      </div>

      <div class="bundle-stats-strip tabular">
        <div class="stat-card">
          <span class="stat-card-label">Total Staged Items</span>
          <span class="stat-card-value">${b.activeCount.toLocaleString()}</span>
          <span class="stat-card-sub">${b.totalCount !== b.activeCount ? `${b.totalCount} tracked in manifest` : 'Ready for final review'}</span>
        </div>
        <div class="stat-card">
          <span class="stat-card-label">Space Ready to Reclaim</span>
          <span class="stat-card-value">${escapeHtml(formatBytes(b.totalBytes))}</span>
          <span class="stat-card-sub">Reclaimed once you remove the folder</span>
        </div>
        <div class="stat-card">
          <span class="stat-card-label">Categories</span>
          <span class="stat-card-value">${categories.length}</span>
          <span class="stat-card-sub">${categories.slice(0, 3).map((c) => `${c.name} (${c.count})`).join(', ') || 'None yet'}</span>
        </div>
      </div>

      <div class="bundle-actions-bar">
        <div class="bundle-actions-left">
          <button class="btn btn-primary" type="button" data-open-bundle-finder>
            ${ICONS.finder}
            <span>Open Bundle Folder in your file manager</span>
          </button>
          <button class="btn btn-safe" type="button" data-restore-all ${b.activeCount === 0 ? 'disabled' : ''}>
            ${ICONS.restore}
            <span>Restore All</span>
          </button>
        </div>
        <div class="bundle-actions-right">
          <button class="btn btn-ghost btn-sm" type="button" data-refresh-bundle>Refresh</button>
        </div>
      </div>

      ${
        b.externalDeletedCount > 0
          ? `<div class="external-notice">
               <span><strong>${b.externalDeletedCount}</strong> staged item${b.externalDeletedCount === 1 ? ' was' : 's were'} already removed externally outside TidyStorage (e.g. via your file manager).</span>
               <button class="btn btn-ghost btn-sm" type="button" data-prune-missing>Clear Already-Deleted Entries</button>
             </div>`
          : ''
      }

      <div class="bundle-tabs-bar">
        <div class="bundle-tabs">${tabsHtml}</div>
        <div class="search-field">
          <svg class="search-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          <input id="bundleSearchInput" type="text" placeholder="Search staged items…" value="${escapeHtml(state.bundleSearch)}" autocomplete="off" />
        </div>
      </div>

      <div class="bundle-list">${itemsHtml}</div>
    </div>
  `;

  attachImageFallbacks(el.bundleWorkspace);

  const searchBox = document.getElementById('bundleSearchInput');
  if (searchBox) {
    searchBox.addEventListener('input', (e) => {
      state.bundleSearch = e.target.value;
      renderBundleView();
      const refreshedInput = document.getElementById('bundleSearchInput');
      if (refreshedInput) {
        refreshedInput.focus();
        refreshedInput.setSelectionRange(refreshedInput.value.length, refreshedInput.value.length);
      }
    });
  }
}

// ============================================================================
// QuickLook Lightbox
// ============================================================================

function openLightboxForPath(targetPath) {
  const list = state.items.filter((i) => !i.isDirectory || i.path === targetPath);
  const idx = list.findIndex((i) => i.path === targetPath);
  if (idx < 0) return;

  state.lightbox = {
    open: true,
    items: list,
    index: idx,
  };
  el.quicklookModal.classList.remove('hidden');
  renderLightbox();
}

function closeLightbox() {
  state.lightbox.open = false;
  el.quicklookModal.classList.add('hidden');
  el.qlMedia.innerHTML = '';
}

function renderLightbox() {
  if (!state.lightbox.open) return;
  const item = state.lightbox.items[state.lightbox.index];
  if (!item) {
    closeLightbox();
    return;
  }

  const selectable = isSelectable(item);
  el.qlTitle.textContent = item.name;
  el.qlMeta.textContent = `${formatBytes(item.sizeBytes, item.sizeTruncated)} · ${formatDateTime(item.mtimeMs)}`;
  el.qlCounter.textContent = `${state.lightbox.index + 1} / ${state.lightbox.items.length}`;
  el.qlPath.textContent = shortenHome(item.path);
  el.btnQlPrev.disabled = state.lightbox.index <= 0;
  el.btnQlNext.disabled = state.lightbox.index >= state.lightbox.items.length - 1;
  el.btnQlBundle.disabled = !selectable;
  el.btnQlKeep.querySelector('span').textContent = item.isKept ? 'Unmark Kept' : 'Mark Kept';

  if (isVideoItem(item) && !item.isCloudOnly) {
    el.qlMedia.innerHTML = `<video controls autoplay src="${previewUrl(item.path, false)}"></video>`;
  } else if (hasImagePreview(item)) {
    el.qlMedia.innerHTML = `<img src="${previewUrl(item.path, false)}" alt="${escapeHtml(item.name)}" data-fallback-icon />`;
  } else if (isTextItem(item)) {
    el.qlMedia.innerHTML = `<pre class="mono">Loading preview…</pre>`;
    fetchTextSnippet(item.path)
      .then((txt) => {
        if (state.lightbox.open && state.lightbox.items[state.lightbox.index]?.path === item.path) {
          el.qlMedia.innerHTML = `<pre class="mono">${escapeHtml(txt)}</pre>`;
        }
      })
      .catch(() => {
        el.qlMedia.innerHTML = `<div class="gallery-fallback">${ICONS.fileLg}<span>Preview unavailable</span></div>`;
      });
  } else {
    el.qlMedia.innerHTML = `
      <div class="gallery-fallback" style="color:#cbd5e1;">
        ${getItemIcon(item, true)}
        <span class="gallery-fallback-label">${escapeHtml(item.isDirectory ? 'Folder' : getExtension(item).toUpperCase() || item.kind || 'File')}</span>
      </div>
    `;
  }

  attachImageFallbacks(el.qlMedia);
}

// ============================================================================
// Modals (Add Custom Folder, Settings, Confirm)
// ============================================================================

function openModal(modalEl) {
  modalEl.classList.remove('hidden');
}

function closeModal(modalEl) {
  modalEl.classList.add('hidden');
}

function openAddFolderModal() {
  el.customFolderInput.value = '';
  el.addFolderError.classList.add('hidden');

  const alreadyPinned =
    !state.currentPath ||
    state.roots.some((r) => r.path === state.currentPath) ||
    state.customRoots.some((r) => r.path === state.currentPath);

  if (state.view === 'browse' && state.currentPath && !alreadyPinned) {
    el.addCurrentFolderPath.textContent = shortenHome(state.currentPath);
    el.addCurrentFolderBox.classList.remove('hidden');
  } else {
    el.addCurrentFolderBox.classList.add('hidden');
  }

  openModal(el.addFolderModal);
  setTimeout(() => el.customFolderInput.focus(), 30);
}

function openSettingsModal() {
  el.settingsBundleDir.value = state.bundleDir || '';
  el.settingsShowHidden.checked = Boolean(state.showHidden);
  el.settingsError.classList.add('hidden');
  openModal(el.settingsModal);
}

function openConfirmDialog({ title, message, confirmLabel = 'Confirm', onConfirm }) {
  el.confirmModalTitle.textContent = title;
  el.confirmModalMessage.textContent = message;
  el.btnConfirmOk.textContent = confirmLabel;
  confirmCallback = onConfirm;
  openModal(el.confirmModal);
}

function closeMobileSidebar() {
  el.sidebar.classList.remove('open');
  el.sidebarBackdrop.classList.add('hidden');
}

function attachImageFallbacks(rootEl) {
  const imgs = rootEl.querySelectorAll('img[data-fallback-icon]');
  for (const img of imgs) {
    const replaceWithFallback = () => {
      const wrapper = document.createElement('div');
      wrapper.className = 'gallery-fallback';
      wrapper.innerHTML = ICONS.file;
      img.replaceWith(wrapper);
    };
    if (img.complete && img.naturalWidth === 0) {
      replaceWithFallback();
      continue;
    }
    img.addEventListener('error', replaceWithFallback, { once: true });
  }
}

// ============================================================================
// Selection Helpers (Multi-select + Shift Range)
// ============================================================================

function toggleItemChecked(itemPath, index, shiftKey) {
  const item = state.items.find((i) => i.path === itemPath);
  if (!item || !isSelectable(item)) return;

  if (shiftKey && state.lastCheckedIndex !== null && state.lastCheckedIndex !== index) {
    const start = Math.min(state.lastCheckedIndex, index);
    const end = Math.max(state.lastCheckedIndex, index);
    const shouldCheck = !state.selectedPaths.has(itemPath);
    for (let i = start; i <= end; i++) {
      const candidate = state.items[i];
      if (candidate && isSelectable(candidate)) {
        if (shouldCheck) state.selectedPaths.add(candidate.path);
        else state.selectedPaths.delete(candidate.path);
      }
    }
  } else {
    if (state.selectedPaths.has(itemPath)) {
      state.selectedPaths.delete(itemPath);
    } else {
      state.selectedPaths.add(itemPath);
    }
  }

  state.lastCheckedIndex = index;
  renderContentPane();
  renderToolbarMeta();
  renderSelectionBar();
}

function toggleSelectAllVisible() {
  const selectable = state.items.filter(isSelectable);
  if (selectable.length === 0) return;
  const allSelected = selectable.every((i) => state.selectedPaths.has(i.path));
  if (allSelected) {
    state.selectedPaths.clear();
  } else {
    for (const item of selectable) {
      state.selectedPaths.add(item.path);
    }
  }
  renderContentPane();
  renderToolbarMeta();
  renderSelectionBar();
}

// ============================================================================
// Event Wiring
// ============================================================================

function bindEvents() {
  el.sidebar.addEventListener('click', (e) => {
    const removeBtn = e.target.closest('[data-remove-custom]');
    if (removeBtn) {
      e.stopPropagation();
      removeCustomRoot(removeBtn.dataset.removeCustom);
      return;
    }
    const navBtn = e.target.closest('[data-nav-kind]');
    if (navBtn) {
      if (navBtn.dataset.navKind === 'screenshots') {
        openScreenshotsView();
      } else if (navBtn.dataset.path) {
        openBrowsePath(navBtn.dataset.path);
      }
    }
  });

  el.btnOpenSidebar.addEventListener('click', () => {
    el.sidebar.classList.add('open');
    el.sidebarBackdrop.classList.remove('hidden');
  });
  el.btnCloseSidebar.addEventListener('click', closeMobileSidebar);
  el.sidebarBackdrop.addEventListener('click', closeMobileSidebar);

  el.btnAddFolderSidebar.addEventListener('click', openAddFolderModal);
  el.btnAddFolderEmpty.addEventListener('click', openAddFolderModal);
  el.btnOpenBundleView.addEventListener('click', openBundleView);
  el.btnRevealBundleSidebar.addEventListener('click', () => revealInFileManager(state.bundleDir, true));
  el.btnOpenReviewFolderTop.addEventListener('click', () => revealInFileManager(state.bundleDir, true));

  el.btnUpLevel.addEventListener('click', () => {
    if (state.parentPath) openBrowsePath(state.parentPath);
  });
  el.btnRefresh.addEventListener('click', () => {
    state.folderPeekCache.clear();
    state.textPreviewCache.clear();
    fetchCurrentListing();
    refreshBundle();
  });
  el.btnThemeToggle.addEventListener('click', toggleTheme);
  el.btnOpenSettings.addEventListener('click', openSettingsModal);

  el.breadcrumbs.addEventListener('click', (e) => {
    const backBtn = e.target.closest('[data-back-to-browse]');
    if (backBtn) {
      if (state.lastBrowseView === 'screenshots') {
        openScreenshotsView();
      } else if (state.currentPath) {
        openBrowsePath(state.currentPath);
      } else {
        openScreenshotsView();
      }
      return;
    }
    const crumb = e.target.closest('[data-crumb-path]');
    if (crumb && crumb.dataset.crumbPath) {
      openBrowsePath(crumb.dataset.crumbPath);
    }
  });

  for (const btn of el.modeButtons) {
    btn.addEventListener('click', () => {
      state.displayMode = btn.dataset.mode;
      updateShellVisibility();
      renderContentPane();
      renderInspector();
      renderSelectionBar();
    });
  }

  el.searchInput.addEventListener('input', () => {
    state.search = el.searchInput.value;
    el.btnClearSearch.classList.toggle('hidden', !state.search);
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      fetchCurrentListing();
    }, 180);
  });

  el.btnClearSearch.addEventListener('click', () => {
    el.searchInput.value = '';
    state.search = '';
    el.btnClearSearch.classList.add('hidden');
    fetchCurrentListing();
    el.searchInput.focus();
  });

  el.sortSelect.addEventListener('change', () => {
    state.sortKey = el.sortSelect.value;
    fetchCurrentListing();
  });

  for (const pill of el.filterPills) {
    pill.addEventListener('click', () => {
      state.filter = pill.dataset.filter;
      syncFilterPillsUI();
      fetchCurrentListing();
    });
  }

  el.chkHideKept.addEventListener('change', () => {
    state.hideKept = el.chkHideKept.checked;
    fetchCurrentListing();
  });

  el.btnToggleInspector.addEventListener('click', () => {
    state.inspectorOpen = !state.inspectorOpen;
    updateShellVisibility();
    renderInspector();
  });
  el.btnCloseInspector.addEventListener('click', () => {
    state.inspectorOpen = false;
    updateShellVisibility();
  });

  el.btnSelectAllVisible.addEventListener('click', toggleSelectAllVisible);

  el.contentPane.addEventListener('click', (e) => {
    if (e.target.closest('[data-retry-load]')) {
      fetchCurrentListing();
      return;
    }
    if (e.target.closest('[data-reset-filters]')) {
      state.search = '';
      el.searchInput.value = '';
      el.btnClearSearch.classList.add('hidden');
      state.filter = 'all';
      state.hideKept = false;
      el.chkHideKept.checked = false;
      syncFilterPillsUI();
      fetchCurrentListing();
      return;
    }
    if (e.target.closest('[data-open-bundle]')) {
      openBundleView();
      return;
    }
    if (e.target.closest('[data-triage-reset-skipped]')) {
      state.triageSkipped.clear();
      state.triageIndex = 0;
      renderTriageView();
      return;
    }
    const switchBtn = e.target.closest('[data-switch-mode]');
    if (switchBtn) {
      state.displayMode = switchBtn.dataset.switchMode;
      updateShellVisibility();
      renderContentPane();
      renderInspector();
      return;
    }

    const triageBtn = e.target.closest('[data-triage-action]');
    if (triageBtn) {
      handleTriageAction(triageBtn.dataset.triageAction);
      return;
    }

    if (e.target.id === 'theadSelectAll') {
      toggleSelectAllVisible();
      return;
    }

    const checkInput = e.target.closest('input[data-check-path]');
    if (checkInput) {
      e.stopPropagation();
      toggleItemChecked(checkInput.dataset.checkPath, Number(checkInput.dataset.index), e.shiftKey);
      return;
    }

    const actionBtn = e.target.closest('[data-action]');
    if (actionBtn) {
      e.stopPropagation();
      const targetPath = actionBtn.dataset.path;
      const action = actionBtn.dataset.action;
      if (action === 'bundle') {
        bundlePaths([targetPath]);
      } else if (action === 'keep') {
        const item = state.items.find((i) => i.path === targetPath);
        if (item) setKeptStatus([targetPath], !item.isKept);
      } else if (action === 'reveal') {
        revealInFileManager(targetPath, false);
      } else if (action === 'quicklook') {
        openLightboxForPath(targetPath);
      }
      return;
    }

    const rowOrCard = e.target.closest('.file-row, .gallery-card');
    if (rowOrCard) {
      const p = rowOrCard.dataset.path;
      const idx = Number(rowOrCard.dataset.index);
      if (e.metaKey || e.ctrlKey || e.shiftKey) {
        toggleItemChecked(p, idx, e.shiftKey);
      }
      state.inspectedPath = p;
      for (const node of el.contentPane.querySelectorAll('.file-row.inspected, .gallery-card.inspected')) {
        node.classList.remove('inspected');
      }
      rowOrCard.classList.add('inspected');
      renderInspector();
    }
  });

  el.contentPane.addEventListener('dblclick', (e) => {
    if (e.target.closest('button, input')) return;
    const rowOrCard = e.target.closest('.file-row, .gallery-card');
    if (!rowOrCard) return;
    const item = state.items.find((i) => i.path === rowOrCard.dataset.path);
    if (!item) return;
    if (item.isDirectory) {
      openBrowsePath(item.path);
    } else {
      openLightboxForPath(item.path);
    }
  });

  el.inspectorBody.addEventListener('click', (e) => {
    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;
    const targetPath = actionEl.dataset.path;
    const action = actionEl.dataset.action;
    if (action === 'bundle') {
      bundlePaths([targetPath]);
    } else if (action === 'keep') {
      const item = state.items.find((i) => i.path === targetPath);
      if (item) setKeptStatus([targetPath], !item.isKept);
    } else if (action === 'reveal') {
      revealInFileManager(targetPath, false);
    } else if (action === 'open-folder') {
      openBrowsePath(targetPath);
    } else if (action === 'quicklook') {
      openLightboxForPath(targetPath);
    }
  });

  el.btnBatchBundle.addEventListener('click', () => {
    bundlePaths(Array.from(state.selectedPaths));
  });
  el.btnBatchKeep.addEventListener('click', () => {
    setKeptStatus(Array.from(state.selectedPaths), true);
  });
  el.btnClearSelection.addEventListener('click', () => {
    state.selectedPaths.clear();
    renderContentPane();
    renderToolbarMeta();
    renderSelectionBar();
  });

  el.bundleWorkspace.addEventListener('click', (e) => {
    if (e.target.closest('[data-back-to-browse]')) {
      if (state.lastBrowseView === 'screenshots') openScreenshotsView();
      else if (state.currentPath) openBrowsePath(state.currentPath);
      else openScreenshotsView();
      return;
    }
    if (e.target.closest('[data-open-bundle-finder]')) {
      revealInFileManager(state.bundle.bundleDir || state.bundleDir, true);
      return;
    }
    if (e.target.closest('[data-refresh-bundle]')) {
      refreshBundle();
      return;
    }
    if (e.target.closest('[data-prune-missing]')) {
      pruneMissingEntries();
      return;
    }
    if (e.target.closest('[data-restore-all]')) {
      openConfirmDialog({
        title: 'Restore All Staged Items?',
        message: `Move all ${state.bundle.activeCount} staged item(s) (${formatBytes(state.bundle.totalBytes)}) back to their original paths?`,
        confirmLabel: 'Restore All',
        onConfirm: () => restoreAllEntries(),
      });
      return;
    }
    const catTab = e.target.closest('[data-bundle-cat]');
    if (catTab) {
      state.bundleCategory = catTab.dataset.bundleCat;
      renderBundleView();
      return;
    }
    const revealBtn = e.target.closest('[data-bundle-reveal]');
    if (revealBtn) {
      revealInFileManager(revealBtn.dataset.bundleReveal, false);
      return;
    }
    const restoreBtn = e.target.closest('[data-bundle-restore]');
    if (restoreBtn) {
      restoreSingleEntry(restoreBtn.dataset.bundleRestore, restoreBtn.dataset.bundleName);
    }
  });

  el.btnQlClose.addEventListener('click', closeLightbox);
  el.quicklookModal.addEventListener('click', (e) => {
    if (e.target.hasAttribute('data-close-lightbox')) closeLightbox();
  });
  el.btnQlPrev.addEventListener('click', () => {
    if (state.lightbox.index > 0) {
      state.lightbox.index -= 1;
      renderLightbox();
    }
  });
  el.btnQlNext.addEventListener('click', () => {
    if (state.lightbox.index < state.lightbox.items.length - 1) {
      state.lightbox.index += 1;
      renderLightbox();
    }
  });
  el.btnQlReveal.addEventListener('click', () => {
    const item = state.lightbox.items[state.lightbox.index];
    if (item) revealInFileManager(item.path, false);
  });
  el.btnQlKeep.addEventListener('click', () => {
    const item = state.lightbox.items[state.lightbox.index];
    if (item) setKeptStatus([item.path], !item.isKept);
  });
  el.btnQlBundle.addEventListener('click', () => {
    const item = state.lightbox.items[state.lightbox.index];
    if (item) bundlePaths([item.path]);
  });

  document.addEventListener('click', (e) => {
    const closer = e.target.closest('[data-close-modal]');
    if (closer) {
      const id = closer.getAttribute('data-close-modal');
      const modal = document.getElementById(id);
      if (modal) closeModal(modal);
    }
  });

  el.btnAddCurrentFolder.addEventListener('click', async () => {
    if (!state.currentPath) return;
    try {
      await addCustomRoot(state.currentPath);
      closeModal(el.addFolderModal);
    } catch (err) {
      el.addFolderError.textContent = err.message;
      el.addFolderError.classList.remove('hidden');
    }
  });

  el.addFolderForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const val = el.customFolderInput.value.trim();
    if (!val) return;
    el.addFolderError.classList.add('hidden');
    try {
      await addCustomRoot(val);
      closeModal(el.addFolderModal);
    } catch (err) {
      el.addFolderError.textContent = err.message;
      el.addFolderError.classList.remove('hidden');
    }
  });

  el.settingsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.settingsError.classList.add('hidden');
    const newBundleDir = el.settingsBundleDir.value.trim();
    const newShowHidden = el.settingsShowHidden.checked;

    try {
      const res = await apiFetch('/api/settings', {
        method: 'POST',
        body: { bundleDir: newBundleDir, showHidden: newShowHidden },
      });
      if (res.config) {
        if (res.config.bundleDir) state.bundleDir = res.config.bundleDir;
        if (typeof res.config.showHidden === 'boolean') state.showHidden = res.config.showHidden;
      } else {
        state.bundleDir = newBundleDir;
        state.showHidden = newShowHidden;
      }
      closeModal(el.settingsModal);
      showToast({ title: 'Settings saved', subtitle: `Review folder: ${shortenHome(state.bundleDir)}`, tone: 'safe' });
      await Promise.all([refreshRoots(), refreshBundle(), state.view !== 'bundle' ? fetchCurrentListing() : Promise.resolve()]);
    } catch (err) {
      el.settingsError.textContent = err.message;
      el.settingsError.classList.remove('hidden');
    }
  });

  el.btnConfirmCancel.addEventListener('click', () => {
    confirmCallback = null;
    closeModal(el.confirmModal);
  });
  el.btnConfirmOk.addEventListener('click', () => {
    const fn = confirmCallback;
    confirmCallback = null;
    closeModal(el.confirmModal);
    if (typeof fn === 'function') {
      Promise.resolve(fn()).catch((err) => showToast({ title: 'Action failed', subtitle: err.message, tone: 'error' }));
    }
  });

  document.addEventListener('keydown', handleKeyDown);
}

function isTypingTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function isAnyModalOpen() {
  return (
    !el.addFolderModal.classList.contains('hidden') ||
    !el.settingsModal.classList.contains('hidden') ||
    !el.confirmModal.classList.contains('hidden')
  );
}

function handleKeyDown(e) {
  if (e.key === 'Escape') {
    if (state.lightbox.open) {
      e.preventDefault();
      closeLightbox();
      return;
    }
    if (!el.addFolderModal.classList.contains('hidden')) {
      closeModal(el.addFolderModal);
      return;
    }
    if (!el.settingsModal.classList.contains('hidden')) {
      closeModal(el.settingsModal);
      return;
    }
    if (!el.confirmModal.classList.contains('hidden')) {
      closeModal(el.confirmModal);
      return;
    }
    if (state.selectedPaths.size > 0) {
      state.selectedPaths.clear();
      renderContentPane();
      renderToolbarMeta();
      renderSelectionBar();
    }
    return;
  }

  if (isTypingTarget(e.target) || isAnyModalOpen()) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;

  const key = e.key.toLowerCase();

  if (state.lightbox.open) {
    const current = state.lightbox.items[state.lightbox.index];
    if (e.key === 'ArrowLeft' && state.lightbox.index > 0) {
      e.preventDefault();
      state.lightbox.index -= 1;
      renderLightbox();
    } else if (e.key === 'ArrowRight' && state.lightbox.index < state.lightbox.items.length - 1) {
      e.preventDefault();
      state.lightbox.index += 1;
      renderLightbox();
    } else if (key === 'b' && current && isSelectable(current)) {
      e.preventDefault();
      bundlePaths([current.path]);
    } else if (key === 'k' && current) {
      e.preventDefault();
      setKeptStatus([current.path], !current.isKept);
    } else if (e.code === 'Space') {
      e.preventDefault();
      closeLightbox();
    }
    return;
  }

  if (key === 'z') {
    e.preventDefault();
    undoLastBundled();
    return;
  }

  if (state.view === 'bundle') return;

  if (e.key === '/') {
    e.preventDefault();
    el.searchInput.focus();
    el.searchInput.select();
    return;
  }

  if (key === 'r') {
    e.preventDefault();
    state.folderPeekCache.clear();
    fetchCurrentListing();
    refreshBundle();
    return;
  }

  if (state.displayMode === 'triage') {
    const queue = getTriageQueue();
    const current = queue[state.triageIndex];
    if (key === 'b') {
      e.preventDefault();
      handleTriageAction('bundle');
    } else if (key === 's' || e.key === 'ArrowRight') {
      e.preventDefault();
      handleTriageAction('skip');
    } else if (key === 'k') {
      e.preventDefault();
      handleTriageAction('keep');
    } else if (key === 'o') {
      e.preventDefault();
      handleTriageAction('open');
    } else if (key === 'f') {
      e.preventDefault();
      handleTriageAction('reveal');
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (state.triageIndex > 0) {
        state.triageIndex -= 1;
        renderTriageView();
      }
    } else if (e.code === 'Space' && current) {
      e.preventDefault();
      openLightboxForPath(current.path);
    }
    return;
  }

  if (e.code === 'Space') {
    if (state.inspectedPath) {
      e.preventDefault();
      openLightboxForPath(state.inspectedPath);
    }
    return;
  }

  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (state.items.length === 0) return;
    e.preventDefault();
    const curIdx = state.items.findIndex((i) => i.path === state.inspectedPath);
    const nextIdx =
      e.key === 'ArrowDown'
        ? Math.min(state.items.length - 1, curIdx + 1)
        : Math.max(0, curIdx <= 0 ? 0 : curIdx - 1);
    const nextItem = state.items[nextIdx];
    if (nextItem) {
      state.inspectedPath = nextItem.path;
      for (const node of el.contentPane.querySelectorAll('.file-row.inspected, .gallery-card.inspected')) {
        node.classList.remove('inspected');
      }
      const targetNode = el.contentPane.querySelector(`[data-index="${nextIdx}"]`);
      if (targetNode) {
        targetNode.classList.add('inspected');
        targetNode.scrollIntoView({ block: 'nearest' });
      }
      renderInspector();
    }
    return;
  }

  if (e.key === 'Enter' && state.inspectedPath) {
    const item = state.items.find((i) => i.path === state.inspectedPath);
    if (item && item.isDirectory) {
      e.preventDefault();
      openBrowsePath(item.path);
    }
  }
}

// ============================================================================
// Bootstrap
// ============================================================================

initTheme();
bindEvents();
updateShellVisibility();
loadInitialData();
