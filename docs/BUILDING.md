# Building Your Mac is all about you

Everything needed to build the app, change it and publish a release. For what
the app is and how to use it, see the [README](../README.md).

## Building and running

You need Xcode's command line tools, Rust (the repository pins `stable` in
`rust-toolchain.toml`) and the Tauri CLI (`cargo install tauri-cli`).

```sh
cd src-tauri
cargo tauri dev      # run it from the terminal
cargo tauri build    # build "Your Mac is all about you.app"
```

The built app is at
`src-tauri/target/release/bundle/macos/Your Mac is all about you.app`. Drag it to
Applications to keep it.

### Full Disk Access

macOS guards `~/Library/IntelligencePlatform`, the folder the app reads. Whichever app asks for the files needs Full Disk
Access (System Settings → Privacy & Security → Full Disk Access).

- `cargo tauri dev` borrows the permission from your terminal.
- The built app needs its own entry in that list. If it is missing, the app says
  so and offers a button that opens the right settings pane. Because the app is
  signed locally, macOS may ask again after you rebuild it.

To look at a copy of the folder instead (a backup, or another Mac's data), set
`PERSONAL_GRAPH_ROOT` to its path before launching.

## How the project is laid out

```
web/                     the interface: plain HTML, CSS and JavaScript, no build step
src-tauri/src/graph.rs   reads the databases and builds the graph
src-tauri/src/main.rs    the app shell and its four commands
```

Where the data comes from:

| Shown in the app | Database | Table |
|---|---|---|
| Entities, facts, links | `graph.db` | `stable_graph`, `event_graph` |
| Retracted facts | `graph.db` | `expired_stable_graph`, `expired_event_graph` |
| Plain names for codes like `SB104` | `ontology.db` | `class`, `predicate` |
| Relationship scores | `Artifacts/entityTagging/entityTagging.db` | `entity_tagging` |
| Time, day and Focus shares | `Artifacts/feature/features.db` | `kv` |
| Interactions | `Artifacts/internal/views.db` | `bidirectionalPersonInteractionMechanisms` |
| Relevance | `Artifacts/entityRelevance/entityRelevanceInferences.db` | `person_entity_relevance`, `person_entity_longterm` |

`graph.db` is a triple store: rows of subject, predicate, object. A row with
`relationshipId = 0` is a plain fact. Rows sharing a non-zero `relationshipId`
form one structured fact, such as an address. An object of the form `md:<id>`
points at another subject; those are the links. Values in `features.db` are
archived CoreML feature values, decoded with the `plist` crate.

## Made-up data

To try the app or take screenshots without showing your own data, generate a
made-up graph (Jane Doe and friends) and point the app at it:

```sh
scripts/demo-data.py
PERSONAL_GRAPH_ROOT="$PWD/demo-data" cargo tauri dev
```

## Tests

Tests use a small made-up database, never your own data:

```sh
cd src-tauri && cargo test
```

## The icon

`src-tauri/icons/icon.svg` is the icon, and the only file to edit. Open it in
any vector editor, keep the `tile` and `art` groups, then run:

```sh
scripts/icons.sh
```

It rebuilds two icons from the SVG. macOS 26 and later get a layered icon
(`Icon.icon`, compiled into `Assets.car`), for which the system draws the
rounded tile itself; an icon in the older format is shrunk onto a grey plate
there. macOS 15 and earlier get the classic `icon.icns`. Compiling the layered
icon needs Xcode 26 or later, so `Assets.car` is kept in the repository and
building the app does not need it.

## Making a release

`cargo tauri build` signs the app for this Mac only. To make one that other
people can open, sign it with a Developer ID and have Apple notarize it:

```sh
scripts/release.sh                 # signed, notarized .dmg in dist/
scripts/release.sh --no-notarize   # signed only; nothing is sent to Apple
scripts/release.sh --native        # this Mac's processor only; quicker
```

The release is a universal app: one file that runs on Apple silicon and Intel
Macs, on macOS 13 or later. It is built and used on macOS 27 with Apple
silicon. The Intel half has been run under Rosetta on that Mac, not on an Intel
Mac or on macOS 15, so reports from those are welcome.

The script runs the tests, builds, signs with the hardened runtime, sends the
app and then the disk image to Apple's notary service, staples the tickets,
asks Gatekeeper to confirm, and writes a SHA-256 checksum beside the `.dmg`.

It reads four values from the environment or from a `.env` file in the project
root, which git ignores:

```sh
APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (TEAMID)"
APPLE_ID="you@example.com"
APPLE_PASSWORD="app-specific password from account.apple.com"
APPLE_TEAM_ID="TEAMID"
```

The version number comes from `src-tauri/tauri.conf.json`. A release signed
this way keeps its Full Disk Access grant across updates.
