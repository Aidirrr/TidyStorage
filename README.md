# TidyStage · Folder Review Bundler

Review clutter in Downloads, Desktop, and other local folders. Keep the items you need and move the rest into a review folder. Restore an item if you change your mind. You control final deletion in your file manager.

![TidyStage showing sample downloads in list view](docs/review.png)

[Watch the nine-second walkthrough from Downloads to the review bundle](docs/walkthrough.webm)

## Run locally

Install Node.js 22 or later on macOS, Windows, or Linux. Download and extract this repository into a writable folder. Open a terminal there and run:

```sh
npm start
```

Open **http://127.0.0.1:4789** in your browser. Press Ctrl+C in the terminal to stop. The app uses built-in Node modules and needs no dependency installation.

## Features

- Browse in list, gallery, or one-at-a-time triage view. Filter by type, inspect folder sizes, and preview supported media or text.
- Mark items to keep, stage a selection, or restore individual items or the whole bundle. Restore handles filename collisions.
- Add a folder under your home directory if your Downloads or Documents folder lives somewhere else. Open items’ locations in the desktop file manager. Linux uses `xdg-open`. HEIC conversion and Quick Look thumbnails use macOS services.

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
