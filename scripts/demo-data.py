#!/usr/bin/env python3
"""Writes a made-up personal knowledge graph, for screenshots and for trying the app.

    scripts/demo-data.py [folder]        (default: demo-data/ in the project root)

Then point the app at it:

    PERSONAL_GRAPH_ROOT="$PWD/demo-data" cargo tauri dev

Everything in it is invented: Jane Doe, her contacts, example.com addresses and
555 phone numbers. The folder has the same layout as ~/Library/IntelligencePlatform,
with only the tables and columns the app reads. Dates are placed around today.
"""
import json
import plistlib
import random
import shutil
import sqlite3
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent / "demo-data"
APPLE_EPOCH = 978307200          # seconds between 1970 and 2001, where Apple's clocks start
NOW = time.time()
rng = random.Random(7)

# Source bit, record prefix, and the confidence that source's facts are stored with.
CONTACTS, CONVERSATION, CALENDAR, FAMILY, APPS, GROUPCHAT = (
    (1, "cnContact", 1.0), (2, "inPerson", 0.8), (256, "ekEvent", 0.8),
    (8192, "faFamilyCircle", 0.8), (32768, "lsBundleRecord", 0.8), (1048576, "inGroup", 0.9))


def apple(unix_seconds):
    return unix_seconds - APPLE_EPOCH


def days_ago(n, hour=12, minute=0):
    day = datetime.fromtimestamp(NOW) - timedelta(days=n)
    return day.replace(hour=hour, minute=minute, second=0, microsecond=0).timestamp()


# ---------------------------------------------------------------- the graph ----

rows = {"stable_graph": [], "event_graph": [], "expired_stable_graph": [], "expired_event_graph": []}
next_id = [700000000000000000]
next_rel = [1000]


def new_id():
    next_id[0] += 1
    return next_id[0]


def record(source):
    return f"{source[1]}:{rng.getrandbits(64):016X}"


def fact(subject, predicate, value, source, table="stable_graph", rec=None, age_days=None, confidence=None):
    """One plain fact: subject, predicate, value."""
    written = apple(days_ago(rng.uniform(0, 80) if age_days is None else age_days))
    rows[table].append((subject, predicate, 0, "", str(value), source[0],
                        source[2] if confidence is None else confidence, rec or record(source), written))


def relation(subject, predicate, kind, fields, source, table="stable_graph", rec=None, age_days=None):
    """One structured fact: several fields sharing a relationship id."""
    next_rel[0] += 1
    rec = rec or record(source)
    written = apple(days_ago(rng.uniform(0, 80) if age_days is None else age_days))
    for field, value in [("PS1", kind), *fields]:
        rows[table].append((subject, predicate, next_rel[0], field, str(value), source[0], source[2], rec, written))


def ref(subject):
    return f"md:{subject}"


def place(street, city, state, code, source=CONTACTS, name=None):
    pid = new_id()
    rec = record(source)
    fact(pid, "PS1", "SB152", source, rec=rec)
    fact(pid, "PS102", rec, source, rec=rec)
    if name:
        fact(pid, "PS33", name, source, rec=rec)
    if street:
        relation(pid, "PS317", "CS97", [("PS316", street), ("PS453", city), ("PS455", state), ("PS315", code),
                                         ("PS454", "US"), ("PS450", "United States")], source, rec=rec)
    return pid


def person(first, last=None, source=CONTACTS, phone=None, email=None, label="Mobile"):
    pid = new_id()
    rec = record(source)
    table = "event_graph" if source is CALENDAR else "stable_graph"
    fact(pid, "PS1", "SB104", source, table, rec)
    fact(pid, "PS102", rec, source, table, rec)
    if first:
        fact(pid, "PS33", " ".join(filter(None, [first, last])), source, table, rec)
        if source is CONTACTS:
            fact(pid, "PS312", first, source, table, rec)
            if last:
                fact(pid, "PS441", last, source, table, rec)
    if phone:
        relation(pid, "PS520", "CS97", [("PS407", phone), ("PS740", f"_$!<{label}>!$_")], source, table, rec)
    if email:
        relation(pid, "PS520", "CS97", [("PS406", email), ("PS740", "_$!<Work>!$_")], source, table, rec)
        if source is CALENDAR:
            fact(pid, "PS296", f"mailto:{email}", source, table, rec)
    return pid


def phone(n):
    return f"+1 (217) 555-01{n:02d}"


# You.
home = place("123 Main Street", "Springfield", "IL", "62701")
office = place("500 Market Street", "Riverton", "IL", "62561")
me = person("Jane", "Doe", phone=phone(0), email="jane.doe@example.com")
fact(me, "nm_isCurrentUser", "true", CONTACTS)
fact(me, "nm_age", "34", FAMILY)
fact(me, "nm_familyMemberType", "ADULT", FAMILY)
relation(me, "PS520", "CS97", [("PS406", "jane@example.org"), ("PS740", "_$!<Home>!$_")], CONTACTS)
relation(me, "PS225", "CS29", [("PS107", ref(home)), ("PS733", "_$!<Home>!$_")], CONTACTS)
relation(me, "PS225", "CS29", [("PS107", ref(office)), ("PS733", "_$!<Work>!$_")], CONTACTS)

acme = new_id()
fact(acme, "PS1", "SB10", CONTACTS)
fact(acme, "PS33", "Acme Corp", CONTACTS)
relation(me, "PS500", "CS165", [("PS45", ref(acme))], CONTACTS)

# The people you know. Each: first, last, kind, and roughly how often you are in touch.
PEOPLE = [
    ("John", "Doe", "partner", 420), ("Mary", "Doe", "mother", 210), ("Robert", "Doe", "father", 95),
    ("Emily", "Doe", "sister", 260), ("Sam", "Rivera", "friend", 310), ("Priya", "Patel", "friend", 180),
    ("Alex", "Kim", "friend", 140), ("Morgan", "Lee", "friend", 75), ("Taylor", "Brooks", "friend", 48),
    ("Jordan", "Smith", "friend", 22), ("Casey", "Nguyen", "friend", 9), ("Riley", "Johnson", "friend", 6),
    ("Avery", "Chen", "coworker", 160), ("Dana", "Garcia", "coworker", 120), ("Chris", "Walker", "coworker", 64),
    ("Pat", "Murphy", "coworker", 31), ("Jamie", "Ortiz", "coworker", 12), ("Quinn", "Baker", "coworker", 4),
    ("Grace", "Doe", "family", 55), ("Henry", "Doe", "family", 18), ("Rosa", "Rivera", "friend", 3),
    ("Lee", "Thompson", None, 0), ("Noor", "Hassan", None, 0), ("Ben", "Carter", None, 2),
    ("Dr. Ellen", "Park", None, 0), ("Olivia", "Martin", None, 0), ("Marcus", "Reed", None, 1),
    ("Sofia", "Rossi", None, 0), ("Tom", "Becker", None, 0), ("Hana", "Sato", None, 0),
]
people = {}
for i, (first, last, kind, contact) in enumerate(PEOPLE, start=1):
    slug = f"{first.split()[-1]}.{last}".lower()
    pid = person(first, last, phone=phone(i), email=f"{slug}@example.com" if i % 3 else None)
    people[pid] = (f"{first} {last}", kind, contact)
by_name = {name: pid for pid, (name, _, _) in people.items()}

# People your Mac only knows from calendar invitations or group chats.
invitees = [person(f, l, CALENDAR, email=f"{f}.{l}@example.net".lower())
            for f, l in [("Nina", "Volkov"), ("Omar", "Haddad"), ("Kelly", "Tran"), ("Victor", "Mensah"),
                         ("Irene", "Costa"), ("Paul", "Sandoval")]]
strangers = [person(None, source=GROUPCHAT, phone=phone(60 + i)) for i in range(3)]

# Group conversations.
messages = new_id()
fact(messages, "PS1", "SB144", APPS)
fact(messages, "PS33", "Messages", APPS)
fact(messages, "nm_bundleID", "com.apple.MobileSMS", APPS)


def group(name, members):
    gid = new_id()
    rec = record(GROUPCHAT)
    fact(gid, "PS1", "SB2", GROUPCHAT, rec=rec)
    fact(gid, "PS102", rec, GROUPCHAT, rec=rec)
    if name:
        fact(gid, "PS33", name, GROUPCHAT, rec=rec)
    relation(gid, "PS753", "CS166", [("PS566", ref(m)) for m in members], GROUPCHAT, rec=rec)
    return gid


n = by_name.get
group("Doe Family", [me, n("John Doe"), n("Mary Doe"), n("Robert Doe"), n("Emily Doe"), n("Grace Doe"), n("Henry Doe")])
group("Book Club", [me, n("Sam Rivera"), n("Priya Patel"), n("Morgan Lee"), n("Rosa Rivera"), strangers[0]])
group("Trail Runners", [me, n("Alex Kim"), n("Taylor Brooks"), n("Jordan Smith"), strangers[1], strangers[2]])
group(None, [me, n("Sam Rivera"), n("Priya Patel")])
group(None, [me, n("Emily Doe"), n("John Doe")])
group(None, [me, n("Avery Chen"), n("Dana Garcia"), n("Chris Walker")])
group("Lunch Crew", [me, n("Avery Chen"), n("Dana Garcia"), n("Pat Murphy"), n("Jamie Ortiz")])

# Places events happen at.
venues = [place(None, None, None, None, CALENDAR, name) for name in
          ["Conference Room B", "Riverfront Cafe", "Springfield Public Library", "Lincoln Park Trailhead"]]
venues.append(office)

# Calendar events: title, days from today (negative is the future), hour, attendees, venue.
coworkers = [n("Avery Chen"), n("Dana Garcia"), n("Chris Walker"), n("Pat Murphy"), n("Jamie Ortiz"), n("Quinn Baker")]
EVENTS = [
    ("Weekly Team Sync", -1, 10, coworkers[:5] + invitees[:2], 0), ("1:1 with Avery", -1, 14, coworkers[:1], 0),
    ("Dentist", -2, 9, [], None), ("Book Club: November pick", -3, 19, [n("Sam Rivera"), n("Priya Patel"), n("Morgan Lee")], 2),
    ("Quarterly Planning", -4, 13, coworkers + invitees[:4], 4), ("Saturday Long Run", -5, 8, [n("Alex Kim"), n("Taylor Brooks")], 3),
    ("Dinner with Mom and Dad", -6, 18, [n("Mary Doe"), n("Robert Doe"), n("John Doe")], None),
    ("Design Review", -8, 11, coworkers[:3] + invitees[2:5], 0), ("Emily's Birthday", -12, 17, [n("Emily Doe"), n("John Doe"), n("Mary Doe")], None),
    ("Weekly Team Sync", 6, 10, coworkers[:5] + invitees[:2], 0), ("Coffee with Sam", 2, 8, [n("Sam Rivera")], 1),
    ("Product Demo", 3, 15, coworkers[:4] + invitees[1:6], 4), ("Vet appointment", 5, 16, [], None),
    ("Weekly Team Sync", 13, 10, coworkers[:5] + invitees[:1], 0), ("Canceled: Budget Review", 9, 13, coworkers[:2] + invitees[4:6], 0),
    ("Trail Cleanup Day", 15, 9, [n("Alex Kim"), n("Jordan Smith"), n("Taylor Brooks")], 3),
    ("All-Hands", 20, 11, coworkers + invitees, 4), ("Lunch with Priya", 22, 12, [n("Priya Patel")], 1),
    ("Onboarding: Jamie", 27, 9, coworkers[1:5], 0), ("Team Offsite", 34, 9, coworkers + invitees[:3], 4),
    ("Library Card Renewal", 41, 12, [], 2), ("Weekly Team Sync", 20, 10, coworkers[:5], 0),
]
for title, ago, hour, attendees, venue in EVENTS:
    eid = new_id()
    rec = record(CALENDAR)
    start = days_ago(ago, hour)
    age = max(ago, 0) + rng.uniform(0, 3)
    fact(eid, "PS1", "SB472", CALENDAR, "event_graph", rec, age)
    fact(eid, "PS102", rec, CALENDAR, "event_graph", rec, age)
    fact(eid, "PS33", title, CALENDAR, "event_graph", rec, age)
    fact(eid, "nm_isAllDay", "0", CALENDAR, "event_graph", rec, age)
    relation(eid, "nm_hasDate", "nm_dateRelationshipType",
             [("nm_imputedStartTime", f"{apple(start):.1f}"), ("nm_imputedEndTime", f"{apple(start + 3600):.1f}")],
             CALENDAR, "event_graph", rec, age)
    organizer = attendees[0] if attendees and title.startswith(("1:1", "Coffee", "Lunch", "Dinner")) else me
    relation(eid, "PS578", "CS38", [("PS143", ref(organizer)), ("PS734", "Chair")], CALENDAR, "event_graph", rec, age)
    for who in {me, *attendees}:
        relation(eid, "PS232", "CS38", [("PS143", ref(who)), ("PS734", "Required")], CALENDAR, "event_graph", rec, age)
    if venue is not None:
        relation(eid, "PS225", "CS29", [("PS107", ref(venues[venue]))], CALENDAR, "event_graph", rec, age)

# Installed apps and who publishes them.
publishers = {}
for app, bundle, publisher in [
    ("Safari", "com.apple.Safari", "Apple"), ("Mail", "com.apple.mail", "Apple"), ("Calendar", "com.apple.iCal", "Apple"),
    ("Notes", "com.apple.Notes", "Apple"), ("Photos", "com.apple.Photos", "Apple"), ("Maps", "com.apple.Maps", "Apple"),
    ("Music", "com.apple.Music", "Apple"), ("Pages", "com.apple.iWork.Pages", "Apple"), ("Numbers", "com.apple.iWork.Numbers", "Apple"),
    ("Sketchpad", "com.example.sketchpad", "Example Software"), ("Budgeteer", "com.example.budgeteer", "Example Software"),
    ("TrailLog", "org.example.traillog", "Trail Collective"), ("Readwell", "com.example.readwell", "Readwell Labs"),
    ("TeamBoard", "com.example.teamboard", "Acme Software"), ("Notekeeper", "com.example.notekeeper", "Example Software"),
    ("Weatherly", "com.example.weatherly", "Blue Sky Apps"), ("Recipe Box", "com.example.recipebox", "Blue Sky Apps"),
    ("Timekeeper", "com.example.timekeeper", "Acme Software"),
]:
    if publisher not in publishers:
        publishers[publisher] = new_id()
        fact(publishers[publisher], "PS1", "SB10", APPS)
        fact(publishers[publisher], "PS33", publisher, APPS)
        fact(publishers[publisher], "nm_teamIdentifier", f"{rng.getrandbits(40):010X}", APPS)
    aid = new_id()
    fact(aid, "PS1", "SB144", APPS)
    fact(aid, "PS33", app, APPS)
    fact(aid, "nm_bundleID", bundle, APPS)
    fact(aid, "PS194", ref(publishers[publisher]), APPS)

# Facts your Mac has withdrawn but still keeps.
for pid, old in [(me, "Jane Smith"), (n("Sam Rivera"), "Samuel Rivera"), (n("Emily Doe"), "Em")]:
    rows["expired_stable_graph"].append((pid, "PS33", 0, "", old, 1, 1.0, record(CONTACTS), apple(days_ago(40))))
for i in range(9):
    rows["expired_event_graph"].append((new_id(), "PS33", 0, "", f"Canceled meeting {i + 1}", 256, 0.8,
                                        record(CALENDAR), apple(days_ago(20 + i))))


def database(path, schema):
    path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(path)
    con.executescript(schema)
    return con


if ROOT.exists():
    if not (ROOT / ".demo-data").exists():
        sys.exit(f"{ROOT} exists and was not made by this script; refusing to replace it.")
    shutil.rmtree(ROOT)
ROOT.mkdir(parents=True)
(ROOT / ".demo-data").write_text("Made-up data written by scripts/demo-data.py. Safe to delete.\n")

COLUMNS = ("(subject INTEGER, predicate TEXT, relationshipId INTEGER, relationshipPredicate TEXT, object TEXT, "
           "sources INTEGER, confidence DOUBLE, sourceDuplicates TEXT, timestamp DOUBLE)")
graph = database(ROOT / "graph.db", "".join(f"CREATE TABLE {t} {COLUMNS};" for t in rows)
                 + "CREATE TABLE graph_state (key TEXT, value ANY);")
for table, values in rows.items():
    graph.executemany(f"INSERT INTO {table} VALUES (?,?,?,?,?,?,?,?,?)", values)
graph.executemany("INSERT INTO graph_state VALUES (?, ?)", [
    ("buildFromScratchTimestamp", apple(days_ago(390))), ("expiredTriplesPruneTimestamp", apple(days_ago(3, 17, 55)))])
graph.commit()

# Apple's names for the codes used above.
ontology = database(ROOT / "ontology.db", """
    CREATE TABLE class (id TEXT, label TEXT);
    CREATE TABLE predicate (id TEXT, label TEXT, maxCount INTEGER);
    CREATE TABLE predicate_range (predicateId TEXT, dataType TEXT, "range" TEXT);
    CREATE TABLE version (fileName TEXT, versionNum TEXT, compatibility TEXT);""")
ontology.executemany("INSERT INTO class VALUES (?, ?)", list({
    "SB104": "person", "SB2": "group of humans", "SB472": "calendar event", "SB152": "place", "SB10": "organization",
    "SB144": "software", "SB74": "language", "CS22": "identifier relationship type", "CS97": "address relationship type",
    "CS29": "location relationship type", "CS38": "participation relationship type",
    "CS165": "employment relationship type", "CS166": "group relationship type"}.items()))
ontology.executemany("INSERT INTO predicate VALUES (?, ?, NULL)", list({
    "PS1": "is a", "PS33": "name", "PS102": "same as", "PS107": "has location", "PS143": "attendee identifier",
    "PS194": "published by", "PS225": "has location relationship", "PS232": "has attendee", "PS29": "start time",
    "PS30": "end time", "PS296": "URL", "PS312": "first name", "PS315": "postal code", "PS316": "full street address",
    "PS317": "has address", "PS406": "email address", "PS407": "phone number", "PS441": "family name",
    "PS45": "member of", "PS450": "address country", "PS453": "city", "PS454": "country code ISO 3166-1 alpha-2",
    "PS455": "administrative district", "PS500": "employer", "PS520": "has contact information",
    "PS566": "group has part", "PS578": "has organizer", "PS733": "personalized label",
    "PS734": "participant obligation", "PS740": "contact label", "PS753": "group includes individual"}.items()))
ontology.executemany("INSERT INTO predicate_range VALUES (?, 'non-class', 'dateTime')", [("PS29",), ("PS30",)])
ontology.executemany("INSERT INTO version VALUES (?, ?, ?)", [
    ("class.json", "v4.32", "v4.31"), ("predicate.json", "v7.21", "v7.13"),
    ("inheritance.json", "v5.05", "v5.04"), ("relationship_type.json", "v1.14", "v1.13")])
ontology.commit()

# --------------------------------------------- what your Mac worked out ----

TAGS = ["mother", "father", "parent", "sister", "brother", "sibling", "family", "friend", "familyAndFriends",
        "partner", "coworker", "alumni", "child", "son", "daughter", "myself", "unknown"]
# The scores everyone with a family signal shares: starting values, not judgments.
STARTING = {"partner": 0.25, "parent": 0.25, "sibling": 0.25, "child": 0.25, "mother": 0.13, "father": 0.13,
            "sister": 0.13, "brother": 0.13, "son": 0.13, "daughter": 0.13, "coworker": 0.4}
tagging = database(ROOT / "Artifacts/entityTagging/entityTagging.db",
                   f"CREATE TABLE entity_tagging (mdid TEXT, {', '.join(t + ' DOUBLE' for t in TAGS)}, eventid INTEGER);")
for pid, (name, kind, contact) in people.items():
    if kind is None and contact == 0:
        continue
    tags = dict.fromkeys(TAGS, 0.0)
    family = kind in ("partner", "mother", "father", "sister", "family")
    if family:
        tags.update(STARTING)
        tags["family"] = rng.choice([0.95, 0.96])
        tags["familyAndFriends"] = 0.88 if contact < 100 else 0.95
        if contact >= 100:
            tags["friend"] = 0.96
        if kind == "partner":
            tags["partner"] = 0.91
        elif kind in ("mother", "father", "sister"):
            tags[kind] = 0.84
            tags["parent" if kind != "sister" else "sibling"] = 0.86
    elif kind == "friend":
        tags["friend"] = 0.96 if contact > 20 else round(rng.uniform(0.3, 0.7), 2)
        tags["familyAndFriends"] = round(min(0.96, 0.75 + contact / 1000), 2)
        tags["family"] = round(rng.uniform(0.05, 0.45), 2)
    elif kind == "coworker":
        tags["coworker"] = 0.93 if contact > 20 else 0.62
        tags["friend"] = round(rng.uniform(0.1, 0.5), 2)
        tags["familyAndFriends"] = round(rng.uniform(0.2, 0.6), 2)
    else:
        tags["unknown"] = 0.7
    tagging.execute(f"INSERT INTO entity_tagging VALUES (?, {', '.join('?' * len(TAGS))}, 1)",
                    [str(pid), *[tags[t] for t in TAGS]])
tagging.commit()

# The interaction log, and the time-of-day and day-of-week shares your Mac derives from it.
MECHANISMS = [("com.apple.MobileSMS", 4, 62), ("com.apple.Contacts.Autocomplete", 0, 20), ("com.apple.InCallService", 16, 8),
              ("com.apple.mobilemail", 2, 6), ("com.apple.CalendarUI", 0, 4)]
views = database(ROOT / "Artifacts/internal/views.db", """CREATE TABLE bidirectionalPersonInteractionMechanisms
    (id INTEGER PRIMARY KEY AUTOINCREMENT, entityIdentifier TEXT, interactionDate DOUBLE, communicationMechanism INTEGER, bundleID TEXT);""")
features = database(ROOT / "Artifacts/feature/features.db",
                    "CREATE TABLE kv (viewName TEXT, featureName TEXT, subidentifierName TEXT, value BLOB, confidence DOUBLE);")


def archived(value):
    """A number the way CoreML stores a feature value: a keyed archive in a binary property list."""
    return plistlib.dumps({
        "$version": 100000, "$archiver": "NSKeyedArchiver", "$top": {"root": plistlib.UID(1)},
        "$objects": ["$null", {"undefined": False, "type": 2, "value": plistlib.UID(2)}, float(value)],
    }, fmt=plistlib.FMT_BINARY)


DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
FOCUSES = ["default", "work", "personalTime", "sleep", "driving", "exercise", "gaming", "mindfulness", "reading"]
for pid, (name, kind, contact) in people.items():
    if not contact:
        continue
    work = kind == "coworker"
    hours = ([9, 10, 11, 13, 14, 15, 16] * 5 + [8, 17, 19] if work
             else [18, 19, 20, 21, 22] * 6 + [12, 13, 15, 16, 17] * 3 + [7, 8, 9, 10] + [23, 0])
    when = []
    for _ in range(contact):
        day = datetime.fromtimestamp(NOW) - timedelta(days=rng.triangular(0.2, 75, 6))
        if work and day.weekday() > 4:
            day -= timedelta(days=day.weekday() - 4)
        elif not work and day.weekday() < 5 and rng.random() < 0.35:
            day += timedelta(days=5 - day.weekday()) if day + timedelta(days=5 - day.weekday()) < datetime.fromtimestamp(NOW) else timedelta(0)
        day = day.replace(hour=rng.choice(hours), minute=rng.randrange(60))
        when.append(day)
        bundle, mechanism, _ = rng.choices(MECHANISMS, weights=[m[2] for m in MECHANISMS])[0]
        views.execute("INSERT INTO bidirectionalPersonInteractionMechanisms (entityIdentifier, interactionDate, communicationMechanism, bundleID) VALUES (?,?,?,?)",
                      (ref(pid), apple(day.timestamp()), mechanism, bundle))
    if contact < 4:
        continue
    share = lambda test: sum(1 for d in when if test(d)) / len(when)
    values = {
        "morning": share(lambda d: 6 <= d.hour < 12), "afternoon": share(lambda d: 12 <= d.hour < 18),
        "evening": share(lambda d: 18 <= d.hour < 23), "night": share(lambda d: d.hour >= 23 or d.hour < 6),
        "weekday": share(lambda d: d.weekday() < 5), "weekend": share(lambda d: d.weekday() > 4),
        **{day: share(lambda d, i=i: d.weekday() == i) for i, day in enumerate(DAYS)},
    }
    stored = [(f"{k}PopularityGivenPerson", v) for k, v in values.items()]
    stored += [(f"{k}FocusPopularityGivenPerson", 0.0) for k in FOCUSES]   # no Focus history on this Mac
    features.executemany("INSERT INTO kv VALUES ('personEntityTagging', ?, ?, ?, NULL)",
                         [(key, ref(pid), archived(v)) for key, v in stored])
views.commit()
features.commit()

# How relevant each person is rated, and the marks for favorites and family.
relevance = database(ROOT / "Artifacts/entityRelevance/entityRelevanceInferences.db", """
    CREATE TABLE person_entity_relevance (mdid TEXT, relevanceScore DOUBLE, explanation TEXT, inferenceEventId INTEGER);
    CREATE TABLE person_entity_longterm (mdid TEXT, relevanceScore DOUBLE, explanation TEXT, inferenceEventId INTEGER);""")
signals = database(ROOT / "Artifacts/entityRelevance/entityImportanceSignals.db", """CREATE TABLE entityImportanceSignalsIDMap
    (entityIdentifier INTEGER, isFavorite BOOLEAN, isEmergencyContact BOOLEAN, isICloudFamily BOOLEAN, relationshipLabel TEXT);""")
for pid, (name, kind, contact) in people.items():
    if contact >= 40:
        score = round(min(0.45, contact / 1100 + rng.uniform(0.0, 0.06)), 2)
        relevance.execute("INSERT INTO person_entity_relevance VALUES (?, ?, '', 1)", (ref(pid), score))
        relevance.execute("INSERT INTO person_entity_longterm VALUES (?, ?, '', 1)", (ref(pid), round(score * 0.8, 2)))
    favorite, family = contact >= 200, kind in ("partner", "mother", "father", "sister")
    if favorite or family:
        signals.execute("INSERT INTO entityImportanceSignalsIDMap VALUES (?, ?, ?, ?, '')",
                        (pid, favorite, kind == "partner", family))
relevance.commit()
signals.commit()

# The languages your Mac has concluded you use.
languages = database(ROOT / "Artifacts/internal/inferred_triples.db", """CREATE TABLE languages
    (subject INTEGER, predicate INTEGER, relationshipId INTEGER, relationshipPredicate INTEGER, object TEXT,
     score DOUBLE, sources INTEGER, timestamp DOUBLE);""")
for subject, (code, region, confidence, reading, writing, sources) in enumerate([
        ("en", "US", 0.92, 0.9, 0.88, ["Keyboards", "Messages", "Mail"]), ("es", None, 0.18, 0.2, 0.05, ["Messages"])], start=11):
    triples = [("PS1", "SB74"), ("PS33", code), ("nm_confidence", confidence), ("nm_reading_confidence", reading),
               ("nm_writing_confidence", writing), ("nm_sourceType", json.dumps(sources))]
    if region:
        triples.append(("nm_localeIdentifier", region))
    languages.executemany("INSERT INTO languages (subject, predicate, relationshipId, object) VALUES (?, ?, 0, ?)",
                          [(subject, p, str(o)) for p, o in triples])
languages.commit()

for con in (graph, ontology, tagging, views, features, relevance, signals, languages):
    con.close()
print(f"Wrote a made-up graph to {ROOT}")
print(f'Open it with:  PERSONAL_GRAPH_ROOT="{ROOT}" cargo tauri dev')
