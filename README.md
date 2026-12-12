# <img src="public/tidystorage-logo.png" width="64" align="absmiddle" alt=""> TidyStorage

**Tired of opening files one by one just to decide what to keep?**

[![Platform tests](https://github.com/Aidirrr/TidyStorage/actions/workflows/test.yml/badge.svg)](https://github.com/Aidirrr/TidyStorage/actions/workflows/test.yml)

TidyStorage gives you a place to put files you *might* delete. Browse your downloads, preview a file, and move it into a review bundle. Changed your mind? Restore it to its original folder.

![Animated walkthrough showing Downloads, gallery view, and a staged item in the review bundle](docs/walkthrough.gif)

[Watch the full-resolution walkthrough](docs/walkthrough.webm)

## Get started

**Windows, macOS, and Linux** · Install Node.js 22 or later, extract the repository into a writable folder, and open a terminal there. In Windows Command Prompt, macOS Terminal, or a Linux shell, run:

```sh
npm start
```

Open **http://127.0.0.1:4789**. Press Ctrl+C in the terminal to stop. No dependency installation is needed.

The API and filesystem tests pass on all three platforms, including bundle and restore on Windows. The screenshots below were captured on macOS. HEIC conversion and Quick Look thumbnails use macOS services. [Cross-platform test results](https://github.com/Aidirrr/TidyStorage/actions/runs/48920803874)

## Features and screen tour

| Browse | Review |
| --- | --- |
| **List and inspector** · Sort by name or size, filter by file type, and inspect a selection.<br><br>![Downloads in list view](docs/review.png) | **Gallery** · Compare thumbnails and stage or keep items from their cards.<br><br>![Gallery of sample downloads](docs/gallery.png) |
| **Screenshots** · Find screenshots and recordings across supported locations in one view.<br><br>![Screenshots collection](docs/screenshots.png) | **Preview** · Open a larger image or read a text excerpt before deciding what to do.<br><br>![Preview of a Markdown file](docs/preview.png) |
| **Triage** · Work through one item at a time and choose what to keep or stage.<br><br>![Single-item triage view](docs/triage.png) | **Review bundle** · Inspect staged items and restore one or all. Restore handles filename collisions.<br><br>![Review bundle with a staged file](docs/bundle.png) |
| **Add custom folder** · Pin a frequently used folder under your home directory to the sidebar.<br><br>![Add custom folder dialog](docs/add-folder.png) | **Settings and safety** · Choose the review folder and control whether hidden items appear.<br><br>![Settings and safety dialog](docs/settings.png) |

## How it works

```mermaid
flowchart LR
  UI[Browser UI] --> API[Loopback Node server]
  API --> S[Scanner and path checks]
  S --> F[Local folders]
  API --> B[Bundle and restore]
  B --> R[Review folder and manifest]
  R -->|Restore via bundler| F
```

New installations stage files in **Review_Before_Delete** under your home directory. Settings can change the destination. Each move records its original path in the bundle manifest. Keep the manifest with its bundle for restores.

## Privacy and safety

Run as your regular desktop user. The app reads local files and moves the items you select. Moving a file from a cloud-synced directory can propagate that move to other devices. Try the workflow with a spare folder first.

The server binds to loopback and checks incoming hosts and browser origins. Local processes running as your user can access the API. Keep the server private and use review folders you control. Git excludes local settings, staged files, and manifests by default.

## Development

`public/` contains the browser UI. `src/backend/` contains the HTTP server, scanner, path checks, configuration, and move/restore logic. Run `npm test` for the API and filesystem tests. GitHub Actions runs the suite on macOS, Windows, and Linux.

Released under the [MIT License](LICENSE).

## Contribute

TidyStorage is open source. Feel free to contribute a fix, improve the docs, or share an idea in [GitHub Issues](https://github.com/Aidirrr/TidyStorage/issues). First-time contributors are welcome.
