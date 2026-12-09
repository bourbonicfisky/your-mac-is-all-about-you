# Your Mac is all about you

See what your Mac has worked out about you.

![The Overview screen: a fact sheet that begins “Your Mac thinks you are Jane Doe, an adult of about 34”, followed by counts of people, groups and events](docs/screenshot.png)

*The Overview, shown with made-up data.*

macOS quietly builds a "personal knowledge graph": a record of the people you
know, how it thinks they are related to you, your calendar, your apps, and when
and how you talk to whom. Two system services, `knowledgeconstructiond` and
`intelligenceplatformd`, keep it as ordinary database files in
`~/Library/IntelligencePlatform`.

Your Mac is all about you is a small Mac app that opens those files, read-only,
and shows what is in them in words rather than rows. It is meant for people who
are curious about their own data and are not data engineers.

This is an independent project. It is not made by, affiliated with or endorsed
by Apple.

## Credit

This app exists because of the research and tooling published by
**Dario Pasquini and Michał Bazyli** at [8rank](https://8rank.ai):

- [Anatomy of Apple's Personal Knowledge Graph](https://8rank.ai/game/apple-intelligence-personal-knowledge-graph)
  (October 2026). The write-up that found the store, explained how it is laid
  out and what the system infers from it. Everything here builds on it.
- [Weaponizing Personalization: From Knowledge Graph to Extortion](https://8rank.ai/game/apple-intelligence-knowledge-graph-in-the-wrong-hands)
  (October 2026). The companion piece on why this matters: what such a store
  makes possible for someone who should not have it.
- [iKnow](https://github.com/8rank/iKnow) (Apache-2.0), their open-source
  dashboard: "See what your Mac knows about you."

iKnow is the thorough, technical tool. This app aims to be the
approachable one: the same data, with plain names instead of codes, a summary
before the detail, and a native Mac app instead of a script to run. It is a
separate implementation and shares no code with iKnow. If you want the full
analysis, read their work and use their tool.

Also of interest, from Apple's own research blog, on how analysis like this is
done on the device:

- [Learning Iconic Scenes with Differential Privacy](https://machinelearning.apple.com/research/scenes-differential-privacy) (2023)
- [A Multi-Task Neural Architecture for On-Device Scene Analysis](https://machinelearning.apple.com/research/on-device-scene-analysis) (2022)

## What you can see

The four sections are listed down the left side of the window.

- **Overview**: the short version. It opens with a fact sheet in plain
  sentences, in two parts. The first is what your Mac has concluded about you
  ("Your Mac thinks you are … an adult of about …, who lives in …"). The second
  is what its records show ("…has you most in touch with …, most often in the
  evening"), which is this app counting what your Mac has logged. Click any
  underlined value to see where it comes from and how sure your Mac is. Below
  the fact sheet: how many people, groups, events, places, organizations and
  apps the graph holds; the people it believes are your family, friends or
  coworkers; who you are most connected to; upcoming and recent calendar
  events; where all of it came from; and **What you can do about it**, an
  honest list of the few controls that exist.
- **People**: one row per person, with four sets of columns.
  - *Summary*: Apple's best guess at the relationship, how many interactions
    it logged, the last one, shared events and groups.
  - *Relationships*: the 17 scores the on-device model gives every person
    (family, friend, partner, parent, sibling, coworker and so on).
  - *Time and day*: when you interact with each person. Morning, afternoon,
    evening, night, and each day of the week.
  - *Focus*: which Focus was on during those interactions, Sleep included.
  Click a column to sort. Click a person, or move with ↑ and ↓ and press
  Return, to see everything about them.
- **Graph**: the picture. It opens on **Around you**: you in the middle, with
  only what is directly connected to you. Click anything to add what it
  connects to, and to open the inspector with every fact about it, where each
  fact came from, and how confident the system is. **Everything** shows the
  whole graph at once.
- **Raw tables**: the raw material, for when you want it. Every table in every
  database in the folder, with paging and a filter.

Searching from the Overview lists what matches, grouped by kind. Searching in
the other sections filters what is on screen.

To take a screenshot or show someone the app without showing your contacts,
click the eye in the toolbar (⇧⌘H). Names, numbers and other personal details
are blurred until you click it again.

Installed apps are switched off in the graph at first, because there are
hundreds of them. Turn them on under Show in the Graph section's sidebar.

Shortcuts: ⌘1 overview, ⌘2 people, ⌘3 graph, ⌘4 raw tables, ⌘F search,
⌘R reload, ⇧⌘H hide personal details, Esc clears the selection.

## Your data stays put

- The app only reads. It cannot change the graph.
- It makes no network requests. It has no permission to touch other files, run
  commands or reach the internet.
- Nothing is exported, copied or cached.
- `.gitignore` refuses database files, so a copy of your graph cannot be
  committed to this repository by accident.

## Getting it

Download the latest `.dmg` from the
[releases page](https://github.com/bourbonicfisky/your-mac-is-all-about-you/releases),
open it and drag the app to Applications. It is signed and notarized, and runs
on Apple silicon and Intel Macs with macOS 13 or later. The first time you open
it, it walks you through giving it Full Disk Access, which macOS requires
before any app can read these files.

## Building it yourself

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

macOS guards this folder. Whichever app asks for the files needs Full Disk
Access (System Settings → Privacy & Security → Full Disk Access).

- `cargo tauri dev` borrows the permission from your terminal.
- The built app needs its own entry in that list. If it is missing, the app says
  so and offers a button that opens the right settings pane. Because the app is
  signed locally, macOS may ask again after you rebuild it.

To look at a copy of the folder instead (a backup, or another Mac's data), set
`PERSONAL_GRAPH_ROOT` to its path before launching.

## How to read what you see

Apple does not document any of this. Some of what the app shows is a direct
reading of the data; some is this project's interpretation. The difference
matters:

- **Read directly**: names, phone numbers, addresses, events, who is in which
  group, the relationship scores, confidence values and dates.
- **Interpreted**:
  - The source names (Contacts, Calendar, Conversations, People in Photos…)
    are a reading of record prefixes such as `cnContact`, `ekEvent`, `inPerson`
    and `phPerson`.
  - The Time, Day and Focus columns come from values named, for example,
    `morningPopularityGivenPerson` and `sleepFocusPopularityGivenPerson`. The
    app presents them as "the share of your interactions with this person that
    happened in the morning". That reading fits the numbers (each group adds up
    to 100%) but it is inferred from the names.
  - App names for interactions (Messages, Calls…) are a reading of bundle
    identifiers such as `com.apple.MobileSMS`.
  - "Most in touch with", "most often in the evening" and "on Saturdays" in
    the fact sheet are this app's arithmetic over the interaction log, not
    conclusions your Mac has stored.
- **A score is the system's belief, not a fact.** "Friend 0.96" means a model
  on your Mac thinks so. It can be wrong, and often is.
- **Confidence is a rating of the source, mostly.** Every stored fact carries a
  confidence from 0 to 1. On the Mac this was built on, each source gets one
  fixed value (Contacts 1.00, group conversations 0.90, Calendar 0.80), so it
  says where a fact came from, not whether it is right. The Overview shows the
  values for your own Mac.
- **Greyed scores are probably not judgments.** When five or more people share
  exactly the same low score for a relationship (0.25 for "partner", say), the
  app treats it as a starting value the model gives everyone, shows it in grey
  and leaves it out of a person's relationship bars.
- **Greyed rows have too little behind them.** The time, day and Focus shares
  of someone with fewer than 10 logged interactions are shown without shading:
  "100% on weekdays" from three messages is not a pattern.
- When your Mac computes a value but has nothing to go on, for example Focus on
  a Mac with no Focus history, the app says so in a sentence instead of showing
  a table of zeros.

The layout of these databases can change between macOS releases. If the app
cannot make sense of the graph, the Raw tables section still works.

## For developers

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

To try the app or take screenshots without showing your own data, generate a
made-up graph (Jane Doe and friends) and point the app at it:

```sh
scripts/demo-data.py
PERSONAL_GRAPH_ROOT="$PWD/demo-data" cargo tauri dev
```

Tests use a small made-up database, never your own data:

```sh
cd src-tauri && cargo test
```

### The icon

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

### Making a release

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

## License

[MIT](LICENSE). The research this app builds on, and iKnow, belong to their
authors; see Credit above.
