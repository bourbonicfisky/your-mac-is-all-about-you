//! Read-only access to the SQLite databases that `knowledgeconstructiond` and
//! `intelligenceplatformd` keep in `~/Library/IntelligencePlatform`.
//!
//! `graph.db` is a triple store. Each row is (subject, predicate, object) plus
//! provenance. A row with `relationshipId = 0` is a plain fact; rows that share
//! a non-zero `relationshipId` together describe one structured fact (an
//! address, a calendar attendee). An object of the form `md:<id>` points at
//! another subject, and those are the links the viewer draws.

use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Seconds between 1970-01-01 and 2001-01-01, the epoch these databases use.
const APPLE_EPOCH: f64 = 978_307_200.0;
/// Beyond this a JSON number loses precision in JavaScript.
const MAX_SAFE_INT: i64 = (1 << 53) - 1;

const FDA_HINT: &str = "macOS protects this folder. Turn on Your Mac is all about you under System Settings → \
Privacy & Security → Full Disk Access, then quit and reopen the app.";

/// `sourceDuplicates` entries look like `cnContact:<id>`. The prefix names the
/// framework record a fact was derived from. These readable names are this
/// project's reading of those prefixes, not Apple's wording.
const SOURCE_NAMES: &[(&str, &str)] = &[
    ("cnContact", "Contacts"),
    ("ekEvent", "Calendar"),
    ("faFamilyCircle", "Family Sharing"),
    ("lsBundleRecord", "Installed apps"),
    ("inPerson", "Conversations"),
    ("inGroup", "Group conversations"),
    ("phPerson", "People in Photos"),
];

#[derive(Debug, Serialize)]
pub struct ViewerError {
    pub error: String,
    pub hint: String,
    /// True when macOS privacy protection (TCC) refused the read.
    pub denied: bool,
}

impl ViewerError {
    fn new(error: impl Into<String>) -> Self {
        Self { error: error.into(), hint: String::new(), denied: false }
    }
    fn hint(mut self, hint: &str) -> Self {
        self.hint = hint.to_string();
        self
    }
    fn denied(error: impl Into<String>) -> Self {
        Self { error: error.into(), hint: FDA_HINT.to_string(), denied: true }
    }
}

impl From<rusqlite::Error> for ViewerError {
    fn from(e: rusqlite::Error) -> Self {
        ViewerError::new(format!("Database error: {e}"))
    }
}

type Result<T> = std::result::Result<T, ViewerError>;

// ------------------------------------------------------------------ sqlite --

fn file_uri(path: &Path, params: &str) -> String {
    let mut out = String::from("file:");
    for b in path.to_string_lossy().bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out + params
}

/// Open a database strictly read-only.
pub fn connect(path: &Path) -> Result<Connection> {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if let Err(e) = std::fs::File::open(path) {
        return Err(match e.kind() {
            std::io::ErrorKind::PermissionDenied => ViewerError::denied(format!("macOS refused access to {name}.")),
            std::io::ErrorKind::NotFound => ViewerError::new(format!("{name} was not found.")),
            _ => ViewerError::new(format!("Could not open {name}: {e}")),
        });
    }
    let open = |uri: Option<String>| -> rusqlite::Result<Connection> {
        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let con = match uri {
            None => Connection::open_with_flags(path, flags)?,
            Some(uri) => Connection::open_with_flags(uri, flags | OpenFlags::SQLITE_OPEN_URI)?,
        };
        con.busy_timeout(Duration::from_secs(3))?;
        con.pragma_update(None, "query_only", "ON")?;
        con.query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get::<_, i64>(0))?;
        Ok(con)
    };
    // A plain read-only open reads through the live write-ahead log. If that is
    // refused, an immutable open reads the main file alone.
    open(None)
        .or_else(|_| open(Some(file_uri(path, "?mode=ro&immutable=1"))))
        .map_err(|e| ViewerError::new(format!("Could not open {name}: {e}")))
}

fn check_root(root: &Path) -> Result<()> {
    match std::fs::read_dir(root) {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
            Err(ViewerError::denied(format!("macOS refused access to {}.", root.display())))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err(ViewerError::new(format!(
            "{} does not exist.",
            root.display()
        ))
        .hint("This Mac has not built a personal knowledge graph, or it keeps it somewhere else.")),
        Err(e) => Err(ViewerError::new(format!("Could not read {}: {e}", root.display()))),
    }
}

fn ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn text(v: ValueRef) -> String {
    match v {
        ValueRef::Null => String::new(),
        ValueRef::Integer(i) => i.to_string(),
        ValueRef::Real(f) => f.to_string(),
        ValueRef::Text(t) => String::from_utf8_lossy(t).into_owned(),
        ValueRef::Blob(b) => format!("‹{} bytes›", b.len()),
    }
}

fn real(v: ValueRef) -> Option<f64> {
    match v {
        ValueRef::Integer(i) => Some(i as f64),
        ValueRef::Real(f) => Some(f),
        ValueRef::Text(t) => std::str::from_utf8(t).ok()?.trim().parse().ok(),
        _ => None,
    }
}

fn round(x: f64, places: i32) -> f64 {
    let m = 10f64.powi(places);
    (x * m).round() / m
}

/// Apple-epoch seconds to Unix seconds.
fn unix(apple: Option<f64>) -> Option<f64> {
    apple.filter(|t| t.is_finite()).map(|t| round(t + APPLE_EPOCH, 3))
}

fn table_names(con: &Connection) -> Result<HashSet<String>> {
    let mut stmt = con.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")?;
    let names = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<_>>()?;
    Ok(names)
}

fn string_map(con: &Connection, sql: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    if let Ok(mut stmt) = con.prepare(sql) {
        if let Ok(mut rows) = stmt.query([]) {
            while let Ok(Some(row)) = rows.next() {
                if let (Ok(k), Ok(v)) = (row.get_ref(0), row.get_ref(1)) {
                    if !matches!(k, ValueRef::Null) && !matches!(v, ValueRef::Null) {
                        out.insert(text(k), text(v));
                    }
                }
            }
        }
    }
    out
}

// ------------------------------------------------------------------- graph --

#[derive(Serialize, Clone)]
pub struct Fact {
    p: String,
    o: String,
    c: f64,
    s: i64,
    t: Option<f64>,
    src: Vec<String>,
}

#[derive(Serialize, Clone)]
pub struct Field {
    p: String,
    o: String,
}

#[derive(Serialize, Clone)]
pub struct Rel {
    p: String,
    rid: String,
    #[serde(rename = "type")]
    kind: String,
    c: f64,
    s: i64,
    t: Option<f64>,
    src: Vec<String>,
    fields: Vec<Field>,
}

#[derive(Serialize, Clone)]
pub struct Expired {
    p: String,
    rp: String,
    o: String,
    t: Option<f64>,
}

#[derive(Serialize, Clone)]
pub struct Entity {
    pub id: String,
    /// "stable" or "event": which of the two live tables it came from.
    pub g: &'static str,
    pub cls: String,
    pub label: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub me: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub when: Option<f64>,
    pub facts: Vec<Fact>,
    pub rels: Vec<Rel>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub tags: BTreeMap<String, f64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub expired: Vec<Expired>,
    /// Model inputs computed per person (time of day, weekday, Focus), from features.db.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub feat: BTreeMap<String, Value>,
    /// Interactions the system logged with this person.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ix: Option<Interactions>,
    /// Relevance scores right now and over the long term, from entityRelevanceInferences.db.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rel: Option<f64>,
    #[serde(rename = "relLong", skip_serializing_if = "Option::is_none")]
    pub rel_long: Option<f64>,
    /// "favorite", "emergency", "family": flags from entityImportanceSignals.db.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub marks: Vec<String>,
}

#[derive(Serialize, Clone, Default)]
pub struct Interactions {
    n: u32,
    last: Option<f64>,
    /// Count per app bundle id.
    apps: BTreeMap<String, u32>,
}

#[derive(Serialize, Clone, PartialEq, Eq, Hash, Debug)]
pub struct Edge {
    pub s: String,
    pub t: String,
    pub p: String,
    pub f: String,
}

#[derive(Serialize)]
pub struct Source {
    bit: i64,
    key: String,
    name: String,
}

#[derive(Serialize)]
pub struct Graph {
    pub meta: Value,
    pub classes: BTreeMap<String, String>,
    pub predicates: BTreeMap<String, String>,
    pub ranges: BTreeMap<String, String>,
    pub sources: Vec<Source>,
    pub entities: Vec<Entity>,
    pub edges: Vec<Edge>,
}

/// The subject id inside an `md:<id>` reference.
fn md_ref(object: &str) -> Option<&str> {
    let id = object.strip_prefix("md:")?;
    let digits = id.strip_prefix('-').unwrap_or(id);
    (!digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())).then_some(id)
}

/// Highest-confidence value; ties go to the longer, then the later alphabetically.
fn best(values: &[(f64, &str)]) -> Option<String> {
    values
        .iter()
        .filter(|(_, v)| !v.trim().is_empty())
        .max_by(|a, b| a.0.total_cmp(&b.0).then(a.1.len().cmp(&b.1.len())).then(a.1.cmp(b.1)))
        .map(|(_, v)| v.trim().to_string())
}

fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

fn entity_label(e: &Entity, classes: &BTreeMap<String, String>, members: usize) -> String {
    let fact = |pred: &str| -> Option<String> {
        let vals: Vec<(f64, &str)> =
            e.facts.iter().filter(|f| f.p == pred).map(|f| (f.c, f.o.as_str())).collect();
        best(&vals)
    };
    let field = |pred: &str, field: &str| -> Option<String> {
        let vals: Vec<(f64, &str)> = e
            .rels
            .iter()
            .filter(|r| r.p == pred)
            .flat_map(|r| r.fields.iter().filter(|f| f.p == field).map(move |f| (r.c, f.o.as_str())))
            .collect();
        best(&vals)
    };
    let join = |parts: [Option<String>; 2], sep: &str| -> Option<String> {
        let parts: Vec<String> = parts.into_iter().flatten().collect();
        (!parts.is_empty()).then(|| parts.join(sep))
    };

    if let Some(name) = fact("PS33") {
        return name; // name
    }
    if let Some(name) = join([fact("PS312"), fact("PS441")], " ") {
        return name; // first name, family name
    }
    if let Some(address) = join([field("PS317", "PS316"), field("PS317", "PS453")], ", ") {
        return address; // street, city
    }
    if let Some(v) = field("PS520", "PS406").or_else(|| field("PS520", "PS407")) {
        return v; // email, phone
    }
    if let Some(v) = fact("PS313").or_else(|| fact("PS296")) {
        // username, URL
        return v.trim_start_matches("mailto:").trim_start_matches("tel:").to_string();
    }
    let kind = classes.get(&e.cls).cloned().unwrap_or_else(|| {
        if e.cls.is_empty() { "entity".to_string() } else { e.cls.clone() }
    });
    if members > 0 {
        return format!("Group of {members}");
    }
    let tail: String = e.id.chars().rev().take(6).collect::<Vec<_>>().into_iter().rev().collect();
    format!("{} …{tail}", capitalize(&kind))
}

struct Ontology {
    classes: BTreeMap<String, String>,
    predicates: BTreeMap<String, String>,
    ranges: BTreeMap<String, String>,
    versions: BTreeMap<String, String>,
}

fn load_ontology(root: &Path) -> Ontology {
    let empty = BTreeMap::new;
    // Without ontology.db the graph is still browsable, with raw ids for labels.
    match connect(&root.join("ontology.db")) {
        Ok(con) => Ontology {
            classes: string_map(&con, "SELECT id, label FROM class"),
            predicates: string_map(&con, "SELECT id, label FROM predicate"),
            ranges: string_map(&con, "SELECT predicateId, \"range\" FROM predicate_range"),
            versions: string_map(&con, "SELECT fileName, versionNum FROM version"),
        },
        Err(_) => Ontology { classes: empty(), predicates: empty(), ranges: empty(), versions: empty() },
    }
}

fn mtime(path: &Path) -> Option<f64> {
    let modified = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(modified.duration_since(UNIX_EPOCH).ok()?.as_secs_f64())
}

pub fn load_graph(root: &Path) -> Result<Graph> {
    check_root(root)?;
    let onto = load_ontology(root);
    let graph_path = root.join("graph.db");
    let con = connect(&graph_path)?;
    let tables = table_names(&con)?;
    if !tables.contains("stable_graph") {
        return Err(ViewerError::new("graph.db has no stable_graph table.").hint(
            "The schema on this macOS version differs from the one this viewer was built against. \
             The Tables view still lets you browse every database.",
        ));
    }

    let mut entities: Vec<Entity> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut rel_index: HashMap<(usize, String, String), usize> = HashMap::new();
    let mut bit_prefixes: BTreeMap<i64, HashMap<String, usize>> = BTreeMap::new();
    let (mut n_stable, mut n_event, mut n_expired) = (0u64, 0u64, 0u64);

    for (graph, table) in [("stable", "stable_graph"), ("event", "event_graph")] {
        if !tables.contains(table) {
            continue;
        }
        let sql = format!(
            "SELECT CAST(subject AS TEXT), predicate, CAST(relationshipId AS TEXT), relationshipPredicate, \
             object, sources, confidence, sourceDuplicates, timestamp FROM {}",
            ident(table)
        );
        let mut stmt = con.prepare(&sql)?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            if graph == "stable" { n_stable += 1 } else { n_event += 1 }
            let sid = text(row.get_ref(0)?);
            let pred = text(row.get_ref(1)?);
            let rid = text(row.get_ref(2)?);
            let rpred = text(row.get_ref(3)?);
            let object = text(row.get_ref(4)?);
            let sources = real(row.get_ref(5)?).unwrap_or(0.0) as i64;
            let conf = round(real(row.get_ref(6)?).unwrap_or(0.0), 3);
            let src: Vec<String> =
                text(row.get_ref(7)?).split("^^").filter(|s| !s.is_empty()).map(str::to_string).collect();
            let ts = unix(real(row.get_ref(8)?));

            if sources > 0 && sources & (sources - 1) == 0 {
                // A single source bit: note which record prefixes it goes with.
                let seen = bit_prefixes.entry(sources).or_default();
                let prefixes: HashSet<&str> = src.iter().filter_map(|d| d.split(':').next()).collect();
                for p in prefixes {
                    *seen.entry(p.to_string()).or_default() += 1;
                }
            }

            let ei = *index.entry(sid.clone()).or_insert_with(|| {
                entities.push(Entity {
                    id: sid.clone(),
                    g: graph,
                    cls: String::new(),
                    label: String::new(),
                    me: false,
                    when: None,
                    facts: Vec::new(),
                    rels: Vec::new(),
                    tags: BTreeMap::new(),
                    expired: Vec::new(),
                    feat: BTreeMap::new(),
                    ix: None,
                    rel: None,
                    rel_long: None,
                    marks: Vec::new(),
                });
                entities.len() - 1
            });
            let e = &mut entities[ei];
            if rid == "0" {
                if pred == "PS1" && e.cls.is_empty() {
                    e.cls = object.clone();
                } else if pred == "nm_isCurrentUser" {
                    e.me = true;
                }
                e.facts.push(Fact { p: pred, o: object, c: conf, s: sources, t: ts, src });
            } else {
                let ri = *rel_index.entry((ei, pred.clone(), rid.clone())).or_insert_with(|| {
                    e.rels.push(Rel {
                        p: pred.clone(),
                        rid: rid.clone(),
                        kind: String::new(),
                        c: conf,
                        s: 0,
                        t: ts,
                        src,
                        fields: Vec::new(),
                    });
                    e.rels.len() - 1
                });
                let rel = &mut e.rels[ri];
                rel.s |= sources;
                rel.c = rel.c.max(conf);
                if rpred == "PS1" {
                    rel.kind = object;
                } else {
                    rel.fields.push(Field { p: rpred, o: object });
                }
            }
        }
    }

    for table in ["expired_stable_graph", "expired_event_graph"] {
        if !tables.contains(table) {
            continue;
        }
        let sql = format!(
            "SELECT CAST(subject AS TEXT), predicate, relationshipPredicate, object, timestamp FROM {}",
            ident(table)
        );
        let mut stmt = con.prepare(&sql)?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            n_expired += 1;
            if let Some(&ei) = index.get(&text(row.get_ref(0)?)) {
                entities[ei].expired.push(Expired {
                    p: text(row.get_ref(1)?),
                    rp: text(row.get_ref(2)?),
                    o: text(row.get_ref(3)?),
                    t: unix(real(row.get_ref(4)?)),
                });
            }
        }
    }

    let mut state = Map::new();
    if tables.contains("graph_state") {
        let mut stmt = con.prepare("SELECT key, value FROM graph_state")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let key = text(row.get_ref(0)?);
            if key.to_lowercase().ends_with("timestamp") {
                if let Some(t) = unix(real(row.get_ref(1)?)) {
                    state.insert(key, json!(t));
                }
            }
        }
    }
    drop(con);

    // Entity-to-entity links: any object of the form md:<subject id>.
    let mut edges: Vec<Edge> = Vec::new();
    let mut seen: HashSet<Edge> = HashSet::new();
    let mut members: HashMap<String, usize> = HashMap::new();
    for e in &entities {
        let plain = e.facts.iter().map(|f| (f.p.as_str(), "", f.o.as_str()));
        let nested =
            e.rels.iter().flat_map(|r| r.fields.iter().map(move |f| (r.p.as_str(), f.p.as_str(), f.o.as_str())));
        for (pred, field, object) in plain.chain(nested) {
            let Some(target) = md_ref(object) else { continue };
            if target == e.id || !index.contains_key(target) {
                continue;
            }
            let edge = Edge { s: e.id.clone(), t: target.to_string(), p: pred.to_string(), f: field.to_string() };
            if seen.insert(edge.clone()) {
                if pred == "PS753" {
                    *members.entry(e.id.clone()).or_default() += 1; // group includes individual
                }
                edges.push(edge);
            }
        }
    }

    attach_tagging(root, &mut entities, &index);
    attach_features(root, &mut entities, &index);
    attach_interactions(root, &mut entities, &index);
    attach_relevance(root, &mut entities, &index);

    for e in &mut entities {
        e.label = entity_label(e, &onto.classes, members.get(&e.id).copied().unwrap_or(0));
        e.when = e
            .rels
            .iter()
            .filter(|r| r.p == "nm_hasDate")
            .flat_map(|r| r.fields.iter())
            .filter(|f| matches!(f.p.as_str(), "nm_occurrenceDate" | "nm_imputedStartTime" | "PS29"))
            .find_map(|f| unix(f.o.trim().parse().ok()));
    }

    let sources = bit_prefixes
        .into_iter()
        .map(|(bit, seen)| {
            let key = seen.into_iter().max_by(|a, b| a.1.cmp(&b.1).then(b.0.cmp(&a.0))).map(|(k, _)| k).unwrap_or_default();
            let name = SOURCE_NAMES
                .iter()
                .find(|(k, _)| *k == key)
                .map(|(_, n)| n.to_string())
                .unwrap_or_else(|| if key.is_empty() { format!("source {bit}") } else { key.clone() });
            Source { bit, key, name }
        })
        .collect();

    let wal = PathBuf::from(format!("{}-wal", graph_path.display()));
    let modified = [mtime(&graph_path), mtime(&wal)].into_iter().flatten().fold(None, |a: Option<f64>, b| {
        Some(a.map_or(b, |a| a.max(b)))
    });
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0);

    Ok(Graph {
        meta: json!({
            "root": root.display().to_string(),
            "generated": now,
            "graphModified": modified,
            "triples": { "stable": n_stable, "event": n_event, "expired": n_expired },
            "graphState": state,
            "ontology": onto.versions,
            "languages": load_languages(root),
        }),
        classes: onto.classes,
        predicates: onto.predicates,
        ranges: onto.ranges,
        sources,
        entities,
        edges,
    })
}

/// Per-person relationship scores (mother, coworker, …) from entityTagging.db.
fn attach_tagging(root: &Path, entities: &mut [Entity], index: &HashMap<String, usize>) {
    let path = root.join("Artifacts/entityTagging/entityTagging.db");
    let Ok(con) = connect(&path) else { return };
    let Ok(mut stmt) = con.prepare("SELECT * FROM entity_tagging") else { return };
    let cols: Vec<String> = stmt.column_names().into_iter().map(str::to_string).collect();
    let Some(id_col) = cols.iter().position(|c| c == "mdid") else { return };
    let Ok(mut rows) = stmt.query([]) else { return };
    while let Ok(Some(row)) = rows.next() {
        let Ok(id) = row.get_ref(id_col) else { continue };
        let Some(&ei) = index.get(&text(id)) else { continue };
        for (i, col) in cols.iter().enumerate() {
            if i == id_col || col == "eventid" {
                continue;
            }
            if let Ok(ValueRef::Real(v)) = row.get_ref(i) {
                if v > 0.0 {
                    entities[ei].tags.insert(col.clone(), round(v, 4));
                }
            }
        }
    }
}

/// The languages the system has concluded you use, most confident first.
/// inferred_triples.db keeps them as triples, one subject per language.
fn load_languages(root: &Path) -> Vec<Value> {
    let Ok(con) = connect(&root.join("Artifacts/internal/inferred_triples.db")) else { return Vec::new() };
    let Ok(mut stmt) = con.prepare("SELECT CAST(subject AS TEXT), predicate, object FROM languages") else {
        return Vec::new();
    };
    let Ok(mut rows) = stmt.query([]) else { return Vec::new() };
    let mut by_subject: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();
    while let Ok(Some(row)) = rows.next() {
        let (Ok(subject), Ok(predicate), Ok(object)) = (row.get_ref(0), row.get_ref(1), row.get_ref(2)) else { continue };
        by_subject.entry(text(subject)).or_default().insert(text(predicate), text(object));
    }
    let mut out: Vec<(f64, Value)> = Vec::new();
    for facts in by_subject.values() {
        let Some(code) = facts.get("PS33").filter(|c| !c.is_empty()) else { continue };
        let score = |key: &str| facts.get(key).and_then(|v| v.trim().parse::<f64>().ok());
        let sources: Vec<String> = facts.get("nm_sourceType").and_then(|v| serde_json::from_str(v).ok()).unwrap_or_default();
        let confidence = score("nm_confidence");
        out.push((
            confidence.unwrap_or(0.0),
            json!({
                "code": code,
                "region": facts.get("nm_localeIdentifier").filter(|r| !r.is_empty()),
                "confidence": confidence,
                "reading": score("nm_reading_confidence"),
                "writing": score("nm_writing_confidence"),
                "sources": sources,
            }),
        ));
    }
    out.sort_by(|a, b| b.0.total_cmp(&a.0));
    out.into_iter().map(|(_, v)| v).collect()
}

/// Strips the `md:` prefix some tables put in front of a subject id.
fn bare_id(id: &str) -> &str {
    id.strip_prefix("md:").unwrap_or(id)
}

/// features.db stores each value as an archived `MLFeatureValue`: a binary
/// property list written by NSKeyedArchiver. The root object holds `value`
/// (a number or a string) and `undefined`.
fn feature_value(blob: &[u8]) -> Option<Value> {
    fn deref<'a>(objects: &'a [plist::Value], v: &'a plist::Value) -> Option<&'a plist::Value> {
        match v {
            plist::Value::Uid(uid) => objects.get(uid.get() as usize),
            other => Some(other),
        }
    }
    let root = plist::Value::from_reader(std::io::Cursor::new(blob)).ok()?;
    let dict = root.as_dictionary()?;
    let objects = dict.get("$objects")?.as_array()?;
    let top = deref(objects, dict.get("$top")?.as_dictionary()?.get("root")?)?.as_dictionary()?;
    let undefined = top.get("undefined").and_then(|v| deref(objects, v)).and_then(plist::Value::as_boolean);
    if undefined == Some(true) {
        return None;
    }
    match deref(objects, top.get("value")?)? {
        plist::Value::Real(f) if f.is_finite() => Some(json!(round(*f, 5))),
        plist::Value::Integer(i) => i.as_signed().map(|i| json!(i)),
        plist::Value::Boolean(b) => Some(json!(b)),
        plist::Value::String(s) if s != "$null" => Some(json!(s)),
        _ => None,
    }
}

/// Per-person model inputs: how a person's interactions spread over the day,
/// the week and the Focus modes, plus a few yes/no facts.
fn attach_features(root: &Path, entities: &mut [Entity], index: &HashMap<String, usize>) {
    let Ok(con) = connect(&root.join("Artifacts/feature/features.db")) else { return };
    let Ok(mut stmt) = con.prepare(
        "SELECT featureName, subidentifierName, value FROM kv \
         WHERE viewName IN ('personEntityTagging', 'personEntityTaggingFacts')",
    ) else {
        return;
    };
    let Ok(mut rows) = stmt.query([]) else { return };
    while let Ok(Some(row)) = rows.next() {
        let (Ok(name), Ok(id), Ok(value)) = (row.get_ref(0), row.get_ref(1), row.get_ref(2)) else { continue };
        let Some(&ei) = index.get(bare_id(&text(id))) else { continue };
        let decoded = match value {
            ValueRef::Blob(b) => feature_value(b),
            ValueRef::Integer(i) => Some(json!(i)),
            ValueRef::Real(f) => Some(json!(round(f, 5))),
            ValueRef::Text(t) => Some(json!(String::from_utf8_lossy(t))),
            ValueRef::Null => None,
        };
        if let Some(v) = decoded {
            entities[ei].feat.insert(text(name), v);
        }
    }
}

/// How often, how recently and through which apps the system logged an
/// interaction with each person.
fn attach_interactions(root: &Path, entities: &mut [Entity], index: &HashMap<String, usize>) {
    let Ok(con) = connect(&root.join("Artifacts/internal/views.db")) else { return };
    let Ok(tables) = table_names(&con) else { return };
    // The bidirectional table covers both directions; the other only what you sent.
    let Some(table) = ["bidirectionalPersonInteractionMechanisms", "personInteractionMechanisms"]
        .into_iter()
        .find(|t| tables.contains(*t))
    else {
        return;
    };
    let sql = format!("SELECT entityIdentifier, interactionDate, bundleID FROM {}", ident(table));
    let Ok(mut stmt) = con.prepare(&sql) else { return };
    let Ok(mut rows) = stmt.query([]) else { return };
    while let Ok(Some(row)) = rows.next() {
        let (Ok(id), Ok(date), Ok(bundle)) = (row.get_ref(0), row.get_ref(1), row.get_ref(2)) else { continue };
        let Some(&ei) = index.get(bare_id(&text(id))) else { continue };
        let ix = entities[ei].ix.get_or_insert_with(Interactions::default);
        ix.n += 1;
        if let Some(when) = unix(real(date)) {
            ix.last = Some(ix.last.map_or(when, |last| last.max(when)));
        }
        *ix.apps.entry(text(bundle)).or_default() += 1;
    }
}

/// Relevance scores and the favorite / emergency contact / family flags.
fn attach_relevance(root: &Path, entities: &mut [Entity], index: &HashMap<String, usize>) {
    let dir = root.join("Artifacts/entityRelevance");
    if let Ok(con) = connect(&dir.join("entityRelevanceInferences.db")) {
        for (table, long) in [("person_entity_relevance", false), ("person_entity_longterm", true)] {
            let Ok(mut stmt) = con.prepare(&format!("SELECT mdid, relevanceScore FROM {table}")) else { continue };
            let Ok(mut rows) = stmt.query([]) else { continue };
            while let Ok(Some(row)) = rows.next() {
                let (Ok(id), Ok(score)) = (row.get_ref(0), row.get_ref(1)) else { continue };
                let Some(&ei) = index.get(bare_id(&text(id))) else { continue };
                let score = real(score).map(|s| round(s, 4));
                if long { entities[ei].rel_long = score } else { entities[ei].rel = score }
            }
        }
    }
    if let Ok(con) = connect(&dir.join("entityImportanceSignals.db")) {
        let sql = "SELECT CAST(entityIdentifier AS TEXT), isFavorite, isEmergencyContact, isICloudFamily \
                   FROM entityImportanceSignalsIDMap";
        let Ok(mut stmt) = con.prepare(sql) else { return };
        let Ok(mut rows) = stmt.query([]) else { return };
        while let Ok(Some(row)) = rows.next() {
            let Ok(id) = row.get_ref(0) else { continue };
            let Some(&ei) = index.get(bare_id(&text(id))) else { continue };
            for (col, mark) in [(1, "favorite"), (2, "emergency"), (3, "family")] {
                if row.get_ref(col).ok().and_then(real).unwrap_or(0.0) > 0.0 {
                    entities[ei].marks.push(mark.to_string());
                }
            }
        }
    }
}

// ------------------------------------------------------------------ tables --

fn find_databases(root: &Path) -> Vec<(String, PathBuf)> {
    fn walk(dir: &Path, root: &Path, depth: usize, out: &mut Vec<(String, PathBuf)>) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() && depth < 6 {
                walk(&path, root, depth + 1, out);
            } else if kind.is_file() && path.extension().is_some_and(|e| e == "db") {
                if let Ok(rel) = path.strip_prefix(root) {
                    out.push((rel.to_string_lossy().into_owned(), path.clone()));
                }
            }
        }
    }
    let mut out = Vec::new();
    walk(root, root, 0, &mut out);
    // Top-level databases first, then the ones in subfolders.
    out.sort_by_key(|(rel, _)| (rel.contains('/'), rel.to_lowercase()));
    out
}

fn is_fts_shadow(name: &str) -> bool {
    ["_fts", "_fts_data", "_fts_idx", "_fts_docsize", "_fts_config", "_fts_content"]
        .iter()
        .any(|suffix| name.ends_with(suffix))
}

pub fn list_databases(root: &Path) -> Result<Value> {
    check_root(root)?;
    let mut out = Vec::new();
    for (rel, path) in find_databases(root) {
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let mut entry = json!({ "path": rel, "size": size, "modified": mtime(&path), "tables": [] });
        match connect(&path).and_then(|con| list_tables(&con)) {
            Ok(tables) => entry["tables"] = Value::Array(tables),
            Err(e) => entry["error"] = json!(e.error),
        }
        out.push(entry);
    }
    Ok(json!({ "root": root.display().to_string(), "databases": out }))
}

fn list_tables(con: &Connection) -> Result<Vec<Value>> {
    let mut stmt = con.prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )?;
    let found: Vec<(String, String)> = stmt
        .query_map([], |r| Ok((text(r.get_ref(0)?), text(r.get_ref(1)?))))?
        .collect::<rusqlite::Result<_>>()?;
    let mut tables = Vec::new();
    for (name, sql) in found {
        // Full-text index internals only duplicate the real tables.
        if is_fts_shadow(&name) || sql.to_uppercase().starts_with("CREATE VIRTUAL") {
            continue;
        }
        let rows: Option<i64> =
            con.query_row(&format!("SELECT count(*) FROM {}", ident(&name)), [], |r| r.get(0)).ok();
        tables.push(json!({ "name": name, "rows": rows }));
    }
    Ok(tables)
}

fn cell(v: ValueRef) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) if i.abs() > MAX_SAFE_INT => json!(i.to_string()),
        ValueRef::Integer(i) => json!(i),
        ValueRef::Real(f) => json!(f),
        ValueRef::Text(t) => {
            let s = String::from_utf8_lossy(t);
            let total = s.chars().count();
            if total > 4000 {
                let head: String = s.chars().take(4000).collect();
                json!(format!("{head}… (+{} characters)", total - 4000))
            } else {
                json!(s)
            }
        }
        ValueRef::Blob(b) => {
            let head = &b[..b.len().min(120)];
            match std::str::from_utf8(head) {
                Ok(s) if !s.is_empty() && !s.chars().any(char::is_control) => {
                    json!({ "$blob": b.len(), "preview": s })
                }
                _ => json!({ "$blob": b.len() }),
            }
        }
    }
}

pub fn read_table(root: &Path, db: &str, table: &str, offset: u32, limit: u32, query: &str) -> Result<Value> {
    check_root(root)?;
    // Only databases found under the root can be opened, whatever the caller sends.
    let path = find_databases(root)
        .into_iter()
        .find(|(rel, _)| rel == db)
        .map(|(_, path)| path)
        .ok_or_else(|| ViewerError::new("Unknown database."))?;
    let con = connect(&path)?;
    if !table_names(&con)?.contains(table) {
        return Err(ViewerError::new("Unknown table."));
    }
    let stmt = con.prepare(&format!("SELECT * FROM {} LIMIT 0", ident(table)))?;
    let cols: Vec<String> = stmt.column_names().into_iter().map(str::to_string).collect();
    drop(stmt);

    let mut filter = String::new();
    let mut params: Vec<SqlValue> = Vec::new();
    let query = query.trim();
    if !query.is_empty() && !cols.is_empty() {
        let like = format!("%{}%", query.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
        let tests: Vec<String> = cols
            .iter()
            .map(|c| format!("(typeof({0}) != 'blob' AND CAST({0} AS TEXT) LIKE ? ESCAPE '\\')", ident(c)))
            .collect();
        filter = format!(" WHERE {}", tests.join(" OR "));
        params = cols.iter().map(|_| SqlValue::Text(like.clone())).collect();
    }

    let total: i64 = con.query_row(
        &format!("SELECT count(*) FROM {}{filter}", ident(table)),
        rusqlite::params_from_iter(params.iter()),
        |r| r.get(0),
    )?;
    params.push(SqlValue::Integer(i64::from(limit.clamp(1, 500))));
    params.push(SqlValue::Integer(i64::from(offset)));
    let mut stmt = con.prepare(&format!("SELECT * FROM {}{filter} LIMIT ? OFFSET ?", ident(table)))?;
    let mut rows = stmt.query(rusqlite::params_from_iter(params.iter()))?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let mut cells = Vec::with_capacity(cols.len());
        for i in 0..cols.len() {
            cells.push(cell(row.get_ref(i)?));
        }
        out.push(Value::Array(cells));
    }
    Ok(json!({ "db": db, "table": table, "columns": cols, "total": total, "offset": offset, "rows": out }))
}

// ------------------------------------------------------------------- tests --

#[cfg(test)]
mod tests {
    use super::*;

    /// A throwaway folder holding a tiny graph.db and ontology.db.
    fn fixture(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("personal-graph-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();

        let onto = Connection::open(root.join("ontology.db")).unwrap();
        onto.execute_batch(
            "CREATE TABLE class (id TEXT, label TEXT);
             CREATE TABLE predicate (id TEXT, label TEXT, maxCount INTEGER);
             CREATE TABLE predicate_range (predicateId TEXT, dataType TEXT, \"range\" TEXT);
             CREATE TABLE version (fileName TEXT, versionNum TEXT, compatibility TEXT);
             INSERT INTO class VALUES ('SB104', 'person'), ('SB2', 'group of humans'), ('SB152', 'place');
             INSERT INTO predicate VALUES ('PS33', 'name', 1), ('PS753', 'group includes individual', NULL);
             INSERT INTO predicate_range VALUES ('PS29', 'non-class', 'dateTime');
             INSERT INTO version VALUES ('class.json', 'v1', 'v1');",
        )
        .unwrap();

        let graph = Connection::open(root.join("graph.db")).unwrap();
        let cols = "(subject INTEGER, predicate TEXT, relationshipId INTEGER, relationshipPredicate TEXT, \
                    object TEXT, sources INTEGER, confidence DOUBLE, sourceDuplicates TEXT, timestamp DOUBLE)";
        graph
            .execute_batch(&format!(
                "CREATE TABLE stable_graph {cols};
                 CREATE TABLE event_graph {cols};
                 CREATE TABLE expired_stable_graph {cols};
                 CREATE TABLE graph_state (key TEXT, value ANY);
                 INSERT INTO graph_state VALUES ('buildFromScratchTimestamp', 0.0);
                 -- a person with two names of different confidence, flagged as the current user
                 INSERT INTO stable_graph VALUES
                   (700000000000000001, 'PS1', 0, '', 'SB104', 1, 1.0, 'cnContact:A', 100.0),
                   (700000000000000001, 'PS33', 0, '', 'Al', 1, 0.5, 'cnContact:A', 100.0),
                   (700000000000000001, 'PS33', 0, '', 'Alex Example', 1, 1.0, 'cnContact:A^^cnContact:B', 100.0),
                   (700000000000000001, 'nm_isCurrentUser', 0, '', 'true', 1, 1.0, 'cnContact:A', 100.0),
                 -- a person known only by first and family name
                   (700000000000000002, 'PS1', 0, '', 'SB104', 1, 1.0, 'cnContact:C', 100.0),
                   (700000000000000002, 'PS312', 0, '', 'Sam', 1, 1.0, 'cnContact:C', 100.0),
                   (700000000000000002, 'PS441', 0, '', 'Sample', 1, 1.0, 'cnContact:C', 100.0),
                 -- an unnamed group with two members and one dangling reference
                   (700000000000000003, 'PS1', 0, '', 'SB2', 256, 0.9, 'inGroup:G', 100.0),
                   (700000000000000003, 'PS753', -55, 'PS1', 'CS166', 256, 0.9, 'inGroup:G', 100.0),
                   (700000000000000003, 'PS753', -55, 'PS566', 'md:700000000000000001', 256, 0.9, 'inGroup:G', 100.0),
                   (700000000000000003, 'PS753', -55, 'PS566', 'md:700000000000000002', 256, 0.9, 'inGroup:G', 100.0),
                   (700000000000000003, 'PS753', -55, 'PS566', 'md:999', 256, 0.9, 'inGroup:G', 100.0),
                 -- a place labelled from its address
                   (700000000000000004, 'PS1', 0, '', 'SB152', 1, 1.0, 'cnContact:A', 100.0),
                   (700000000000000004, 'PS317', 77, 'PS316', '1 Infinite Loop', 1, 1.0, 'cnContact:A', 100.0),
                   (700000000000000004, 'PS317', 77, 'PS453', 'Cupertino', 1, 1.0, 'cnContact:A', 100.0);
                 INSERT INTO expired_stable_graph VALUES
                   (700000000000000001, 'PS33', 0, '', 'Old Name', 1, 1.0, 'cnContact:A', 50.0);"
            ))
            .unwrap();

        // One archived feature value per row, built the way NSKeyedArchiver lays it out.
        let archived = |value: plist::Value, undefined: bool| -> Vec<u8> {
            let mut top = plist::Dictionary::new();
            top.insert("undefined".into(), plist::Value::Boolean(undefined));
            top.insert("value".into(), plist::Value::Uid(plist::Uid::new(2)));
            top.insert("type".into(), plist::Value::Integer(2.into()));
            let mut root_ref = plist::Dictionary::new();
            root_ref.insert("root".into(), plist::Value::Uid(plist::Uid::new(1)));
            let mut doc = plist::Dictionary::new();
            doc.insert("$archiver".into(), plist::Value::String("NSKeyedArchiver".into()));
            doc.insert("$top".into(), plist::Value::Dictionary(root_ref));
            doc.insert(
                "$objects".into(),
                plist::Value::Array(vec![plist::Value::String("$null".into()), plist::Value::Dictionary(top), value]),
            );
            let mut out = Vec::new();
            plist::Value::Dictionary(doc).to_writer_binary(&mut out).unwrap();
            out
        };
        std::fs::create_dir_all(root.join("Artifacts/feature")).unwrap();
        let features = Connection::open(root.join("Artifacts/feature/features.db")).unwrap();
        features
            .execute_batch("CREATE TABLE kv (viewName TEXT, featureName TEXT, subidentifierName TEXT, value BLOB, confidence DOUBLE)")
            .unwrap();
        for (view, name, value, undefined) in [
            ("personEntityTagging", "sleepFocusPopularityGivenPerson", plist::Value::Real(0.25), false),
            ("personEntityTagging", "nightPopularityGivenPerson", plist::Value::Real(0.5), true),
            ("personEntityTaggingFacts", "iCloudFamilyMemberType", plist::Value::String("ADULT".into()), false),
            ("someOtherView", "ignored", plist::Value::Real(1.0), false),
        ] {
            features
                .execute(
                    "INSERT INTO kv VALUES (?, ?, 'md:700000000000000002', ?, NULL)",
                    rusqlite::params![view, name, archived(value, undefined)],
                )
                .unwrap();
        }

        std::fs::create_dir_all(root.join("Artifacts/internal")).unwrap();
        let inferred = Connection::open(root.join("Artifacts/internal/inferred_triples.db")).unwrap();
        inferred
            .execute_batch(
                "CREATE TABLE languages (subject INTEGER, predicate INTEGER, relationshipId INTEGER, relationshipPredicate INTEGER, object TEXT, score DOUBLE);
                 INSERT INTO languages (subject, predicate, relationshipId, object) VALUES
                   (11, 'PS1', 0, 'SB74'), (11, 'PS33', 0, 'fr'), (11, 'nm_confidence', 0, '0.1'),
                   (12, 'PS1', 0, 'SB74'), (12, 'PS33', 0, 'en'), (12, 'nm_localeIdentifier', 0, 'US'), (12, 'nm_confidence', 0, '0.6'),
                   (12, 'nm_writing_confidence', 0, '0.31'), (12, 'nm_sourceType', 0, '[\"Keyboards\", \"Messages\"]'),
                   (13, 'PS1', 0, 'SB74');",
            )
            .unwrap();
        let views = Connection::open(root.join("Artifacts/internal/views.db")).unwrap();
        views
            .execute_batch(
                "CREATE TABLE bidirectionalPersonInteractionMechanisms
                   (id INTEGER PRIMARY KEY, entityIdentifier TEXT, interactionDate DOUBLE, communicationMechanism INTEGER, bundleID TEXT);
                 INSERT INTO bidirectionalPersonInteractionMechanisms (entityIdentifier, interactionDate, communicationMechanism, bundleID) VALUES
                   ('md:700000000000000002', 10.0, 4, 'com.apple.MobileSMS'),
                   ('md:700000000000000002', 30.0, 4, 'com.apple.MobileSMS'),
                   ('md:700000000000000002', 20.0, 16, 'com.apple.InCallService'),
                   ('md:404', 20.0, 4, 'com.apple.MobileSMS');",
            )
            .unwrap();
        root
    }

    fn entity<'a>(g: &'a Graph, id: &str) -> &'a Entity {
        g.entities.iter().find(|e| e.id == id).unwrap()
    }

    #[test]
    fn builds_entities_labels_and_links() {
        let root = fixture("graph");
        let g = load_graph(&root).unwrap();
        assert_eq!(g.entities.len(), 4);

        let me = entity(&g, "700000000000000001");
        assert_eq!(me.label, "Alex Example", "the higher-confidence name wins");
        assert!(me.me);
        assert_eq!(me.cls, "SB104");
        assert_eq!(me.expired.len(), 1);
        assert_eq!(me.facts[2].src, ["cnContact:A", "cnContact:B"]);
        assert_eq!(me.facts[0].t, Some(100.0 + APPLE_EPOCH));

        assert_eq!(entity(&g, "700000000000000002").label, "Sam Sample");
        assert_eq!(entity(&g, "700000000000000004").label, "1 Infinite Loop, Cupertino");

        let group = entity(&g, "700000000000000003");
        assert_eq!(group.label, "Group of 2");
        assert_eq!(group.rels.len(), 1, "rows sharing a relationshipId fold into one structured fact");
        assert_eq!(group.rels[0].kind, "CS166");
        assert_eq!(group.rels[0].fields.len(), 3);

        // Per-person extras join on the subject id, with or without the md: prefix.
        let sam = serde_json::to_value(entity(&g, "700000000000000002")).unwrap();
        assert_eq!(sam["feat"]["sleepFocusPopularityGivenPerson"], 0.25);
        assert_eq!(sam["feat"]["iCloudFamilyMemberType"], "ADULT");
        assert!(sam["feat"].get("nightPopularityGivenPerson").is_none(), "undefined values are left out");
        assert!(sam["feat"].get("ignored").is_none());
        assert_eq!(sam["ix"]["n"], 3);
        assert_eq!(sam["ix"]["last"], 30.0 + APPLE_EPOCH);
        assert_eq!(sam["ix"]["apps"]["com.apple.MobileSMS"], 2);
        assert!(serde_json::to_value(me).unwrap().get("ix").is_none());

        // Languages come most confident first; a subject with no language code is skipped.
        let languages = g.meta["languages"].as_array().unwrap();
        assert_eq!(languages.len(), 2);
        assert_eq!(languages[0]["code"], "en");
        assert_eq!(languages[0]["region"], "US");
        assert_eq!(languages[0]["writing"], 0.31);
        assert_eq!(languages[0]["sources"], json!(["Keyboards", "Messages"]));
        assert_eq!(languages[1]["code"], "fr");
        assert!(languages[1]["region"].is_null());

        // The reference to md:999 has no entity behind it, so it is not a link.
        assert_eq!(g.edges.len(), 2);
        assert!(g.edges.iter().all(|e| e.s == "700000000000000003" && e.p == "PS753" && e.f == "PS566"));

        let json = serde_json::to_value(&g).unwrap();
        assert_eq!(json["meta"]["triples"]["stable"], 15);
        assert_eq!(json["meta"]["triples"]["expired"], 1);
        assert_eq!(json["sources"][0]["name"], "Contacts");
        assert_eq!(json["sources"][1]["key"], "inGroup");
        assert_eq!(json["classes"]["SB104"], "person");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn browses_tables_without_losing_big_integers() {
        let root = fixture("tables");
        let dbs = list_databases(&root).unwrap();
        let paths: Vec<&str> = dbs["databases"].as_array().unwrap().iter().map(|d| d["path"].as_str().unwrap()).collect();
        assert_eq!(paths, [
                "graph.db",
                "ontology.db",
                "Artifacts/feature/features.db",
                "Artifacts/internal/inferred_triples.db",
                "Artifacts/internal/views.db"
            ]);

        let page = read_table(&root, "graph.db", "stable_graph", 0, 2, "").unwrap();
        assert_eq!(page["total"], 15);
        assert_eq!(page["rows"].as_array().unwrap().len(), 2);
        assert_eq!(page["rows"][0][0], "700000000000000001", "64-bit ids travel as strings");

        let hits = read_table(&root, "graph.db", "stable_graph", 0, 100, "infinite").unwrap();
        assert_eq!(hits["total"], 1);
        let literal = read_table(&root, "graph.db", "stable_graph", 0, 100, "%").unwrap();
        assert_eq!(literal["total"], 0, "wildcards in the filter are matched literally");

        assert!(read_table(&root, "../etc/passwd", "x", 0, 10, "").is_err());
        assert!(read_table(&root, "graph.db", "nope\"; DROP TABLE stable_graph; --", 0, 10, "").is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn opens_databases_read_only() {
        let root = fixture("readonly");
        let con = connect(&root.join("graph.db")).unwrap();
        assert!(con.execute("DELETE FROM stable_graph", []).is_err());
        assert!(con.execute("CREATE TABLE t (x)", []).is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn recognises_entity_references() {
        assert_eq!(md_ref("md:123"), Some("123"));
        assert_eq!(md_ref("md:-123"), Some("-123"));
        assert_eq!(md_ref("md:"), None);
        assert_eq!(md_ref("md:12a"), None);
        assert_eq!(md_ref("mailto:a@example.com"), None);
    }

    /// Reads the real folder on this Mac and prints counts only, no contents.
    /// Run with `cargo test real_data -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_data_smoke() {
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap();
        let root = home.join("Library/IntelligencePlatform");
        let g = load_graph(&root).unwrap();
        let dbs = list_databases(&root).unwrap();
        let bytes = serde_json::to_vec(&g).unwrap().len();
        println!(
            "entities {} edges {} sources {} json {:.2} MB databases {}",
            g.entities.len(),
            g.edges.len(),
            g.sources.len(),
            bytes as f64 / 1e6,
            dbs["databases"].as_array().unwrap().len()
        );
        assert!(g.entities.iter().all(|e| !e.label.is_empty()));
    }
}
