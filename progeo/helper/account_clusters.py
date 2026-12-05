"""Customer accounts for the migration: which projects of the old platform
belong together (a cluster -> one account of its own), found from the users
and their access (helper/legacy_users.py, migration.json) and the project
master data (bad_projects.php.json).

Signals, strongest first:
    owner           white-label partner of the old platform (protectsys, kaefer)
    SUsr relation   a former superuser of the project (3 per relation)
    project_kdname  the customer's name ("DFH", "blu by AUG. PRIEN GmbH")
    user relation   a user of the project, grouped by the address's domain
    project_manager the person / roofer looking after it ("Dachland")

Free-mail domains say nothing about a company: their former superusers
count as a person of their own. ProGeo's staff (by address and by name -
managers named like them, their private addresses) are no customers.

Every project goes to the one cluster with the strongest claim; a group
lying mostly inside a bigger one joins it. Clusters named in `split` are
divided by project_manager (DFH: one account per roofer, the rest stays
"DFH"). Clusters below `min_projects` are dropped - their projects stay
in the ProGeo account. Pure functions, no database: apply_account_clusters
creates the accounts.
"""
from __future__ import annotations

import hashlib
import re
from collections import Counter, defaultdict

FORMAT_VERSION = 1

FREEMAIL = frozenset({
    "gmail.com", "googlemail.com", "gmx.de", "gmx.net", "gmx.at", "gmx.ch", "gmx.com", "web.de", "t-online.de",
    "yahoo.com", "yahoo.de", "hotmail.com", "hotmail.de", "outlook.com", "outlook.de", "live.com", "live.de",
    "freenet.de", "icloud.com", "me.com", "mac.com", "aol.com", "aol.de", "online.de", "arcor.de", "posteo.de",
    "mail.de", "email.de", "kabelmail.de", "vodafone.de", "msn.com", "protonmail.com", "bluewin.ch", "ziggo.nl",
    "kpnmail.nl", "planet.nl", "home.nl", "orange.fr", "wanadoo.fr", "free.fr", "comcast.net", "1und1.de",
})
STAFF_DOMAINS = frozenset({"progeo.com"})
NO_COMPANY = frozenset({"", "progeo", "0", "2", "undefined", "-"})

FIELD_SCORES = {"owner": 4, "project_kdname": 2, "project_manager": 1}
SUPER_SCORE, USER_SCORE = 3, 1
MERGE_SHARE = 0.8


def _norm(text) -> str:
    return re.sub(r"\s+", " ", str(text or "").strip())


def _fold(text) -> str:
    """Lower case without umlauts - also the broken ones of the exports ("R�del")."""
    text = _norm(text).lower()
    for old, new in (("ä", "a"), ("ö", "o"), ("ü", "u"), ("ß", "ss"), ("ae", "a"), ("oe", "o"), ("ue", "u")):
        text = text.replace(old, new)
    return re.sub(r"[^a-z ]", "", text)


def account_hash(key: str) -> str:
    """Account.raw_hash of a cluster - the same for the same key, so applying
    the clusters again finds the accounts made the first time."""
    return hashlib.sha256(f"progeo-migration-cluster:{key}".encode()).hexdigest()


def staff_names(legacy_users) -> set[str]:
    """Last names of ProGeo's staff of the old platform (rights "a" or a
    progeo.com address)."""
    names = set()
    for user in legacy_users:
        email = str(user.get("email") or "").strip().lower()
        if user.get("rights") == "a" or email.rsplit("@", 1)[-1] in STAFF_DOMAINS:
            name = _fold(user.get("name"))
            if name:
                names.update(name.split())
    return names


def is_superuser(user) -> bool:
    """A former superuser: rights "s" or a SUsr relation."""
    return user.get("legacy_rights") == "s" or any(a.get("legacy_status") == "SUsr" for a in user.get("access", []))


_TEST_LOCAL_PART = re.compile(r"^test(?:[._-].*)?$")


def is_test_address(email: str) -> bool:
    """test@..., test.user@..., test_1@... - test logins of a customer: never
    a customer admin of its account."""
    return bool(_TEST_LOCAL_PART.match(str(email or "").strip().lower().split("@", 1)[0]))


def build(migration, projects, legacy_users, min_projects: int = 5, split=("DFH",)) -> dict:
    """{"version", "settings", "summary", "clusters": [...]} - see the module doc."""
    staff = staff_names(legacy_users)
    projects = {str(p.get("project_ID")).strip(): p for p in projects}
    split = {_fold(name) for name in split}

    def staff_name(text) -> bool:
        return bool(set(_fold(text).split()) & staff)

    claims = defaultdict(lambda: {"projects": Counter(), "users": set(), "super": set(), "names": Counter()})
    migrated_projects = set()

    for user in migration.get("users", []):
        email = user["email"]
        domain = email.rsplit("@", 1)[-1]
        migrated_projects.update(str(a["project_id"]) for a in user.get("access", []))
        if domain in STAFF_DOMAINS:
            continue
        superuser = is_superuser(user)
        if domain in FREEMAIL:
            if not superuser or staff_name(user.get("last_name")):
                continue
            key = f"person:{email}"
        else:
            key = f"domain:{domain}"
        claim = claims[key]
        claim["users"].add(email)
        if superuser and user.get("kind", "user") == "user" and not is_test_address(email):
            claim["super"].add(email)
        if user.get("company"):
            claim["names"][_norm(user["company"])] += 1
        for access in user.get("access", []):
            claim["projects"][str(access["project_id"])] += (
                SUPER_SCORE if access.get("legacy_status") == "SUsr" else USER_SCORE
            )

    for project_id, project in projects.items():
        for field, score in FIELD_SCORES.items():
            name = _norm(project.get(field))
            if name.lower() in NO_COMPANY or len(name) < 3:
                continue
            if field == "project_manager" and staff_name(name):
                continue
            claim = claims[f"company:{name.lower()}"]
            claim["names"][name] += 1
            claim["projects"][project_id] += score

    # The strongest claim wins each project; a tie goes to the bigger cluster.
    size = {key: len(claim["projects"]) for key, claim in claims.items()}
    owner = {}
    for key, claim in claims.items():
        for project_id, score in claim["projects"].items():
            rank = (score, size[key], key)
            if project_id not in owner or rank > owner[project_id][1]:
                owner[project_id] = (key, rank)
    assigned = defaultdict(list)
    for project_id, (key, _rank) in owner.items():
        assigned[key].append(project_id)

    # A group lying mostly inside a bigger cluster joins it (Dachland -> DFH).
    for key in sorted(assigned, key=lambda k: (size[k], k)):
        claimed = set(claims[key]["projects"])
        for other in sorted(assigned, key=lambda k: (-len(assigned[k]), k)):
            if other != key and len(assigned[other]) > len(claimed) \
                    and len(claimed & set(assigned[other])) >= MERGE_SHARE * len(claimed):
                assigned[other].extend(assigned.pop(key))
                break

    def label(key):
        names = claims[key]["names"]
        return names.most_common(1)[0][0] if names else key.split(":", 1)[1]

    # Split the named clusters by project_manager: one account per manager
    # with enough projects, the rest keeps the cluster's name.
    groups = []
    for key, project_ids in assigned.items():
        name = label(key)
        if _fold(name) not in split:
            groups.append((key, name, project_ids))
            continue
        by_manager = defaultdict(list)
        for project_id in project_ids:
            manager = _norm(projects.get(project_id, {}).get("project_manager"))
            by_manager[manager if manager and not staff_name(manager) else ""].append(project_id)
        rest = list(by_manager.pop("", []))
        for manager, ids in by_manager.items():
            if len(ids) >= min_projects:
                groups.append((f"{key}/manager:{manager.lower()}", f"{name} - {manager}", ids))
            else:
                rest.extend(ids)
        if rest:
            groups.append((key, name, rest))

    clusters = []
    for key, name, project_ids in groups:
        if len(project_ids) < min_projects:
            continue
        base = key.split("/", 1)[0]
        claim = claims[base]
        ids = sorted(set(project_ids), key=int)
        clusters.append({
            "key": key,
            "name": name,
            "apply": True,
            "account_hash": account_hash(key),
            "signal": base.split(":", 1)[0],
            "projects": [int(project_id) for project_id in ids],
            "superusers": sorted(claim["super"]) if "/" not in key else [],
            "users": sorted(claim["users"]) if "/" not in key else [],
            "projects_with_migrated_users": sum(1 for project_id in ids if project_id in migrated_projects),
            "claimed_but_elsewhere": sorted(int(p) for p in set(claim["projects"]) - set(ids)
                                             if p.isdigit())[:50],
            "sample_project_names": sorted({_norm(projects[p].get("project_name")) for p in ids if p in projects})[:6],
        })
    clusters.sort(key=lambda cluster: (-len(cluster["projects"]), cluster["name"]))

    in_clusters = {project_id for cluster in clusters for project_id in cluster["projects"]}
    dropped_superusers = sorted(
        {email for key, claim in claims.items() for email in claim["super"]}
        - {email for cluster in clusters for email in cluster["superusers"]}
    )
    return {
        "version": FORMAT_VERSION,
        "settings": {"min_projects": min_projects, "split": sorted(split)},
        "summary": {"clusters": len(clusters), "projects_in_clusters": len(in_clusters),
                    "projects_total": len(projects), "superusers": sum(len(c["superusers"]) for c in clusters),
                    "superusers_without_cluster": dropped_superusers},
        "clusters": clusters,
    }
