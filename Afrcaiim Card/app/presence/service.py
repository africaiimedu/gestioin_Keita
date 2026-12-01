"""Pointage : le QR du badge est réutilisé, l'heure retenue est celle du serveur."""

from __future__ import annotations

import json
import math
import re
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import delete, select, text
from sqlalchemy.orm import Session

from app.models import Carte, Etudiant
from app.presence.models import (
    PresenceCorrection,
    PresenceCours,
    PresenceReglages,
    PresenceScan,
    PresenceSeance,
)
from app.services.ecoles import ecole_connue, est_nom_ecole, libelle_niveau
from app.services.limite import autoriser
from app.services.metier import carte_courante
from app.services.statut import libelle_statut, statut_effectif

COURS_AUTO = "Présence du jour"

FUSEAU = ZoneInfo("Africa/Conakry")
ROLES_SCAN = frozenset({"admin", "securite", "scolarite", "professeur"})
ROLES_RAPPORT = frozenset({"admin", "scolarite", "professeur"})
ROLES_REGLAGES = frozenset({"admin", "scolarite"})

# Valeurs par défaut (modifiables dans Présences → Réglages).
CRENEAUX_DEFAUT = (
    {"nom": "Début des cours", "ouverture": "07:00", "reference": "08:00", "limite": "08:35"},
    {"nom": "Retour de pause", "ouverture": "12:00", "reference": "12:45", "limite": "13:05"},
    {"nom": "Sortie des classes", "ouverture": "16:30", "reference": "17:00", "limite": "17:30"},
)

_ID_LIEN = re.compile(r"/id/([A-Za-z0-9_\-]{16,120})", re.I)
_VERIF_LIEN = re.compile(
    r"/verif/([A-Za-z0-9-]{3,40})\?(?:[^#]*&)?t=([A-Za-z0-9_\-]{20,120})",
    re.I,
)
_VERIF_CHEMIN = re.compile(
    r"/verif/([A-Za-z0-9-]{3,40})/([A-Za-z0-9_\-]{16,120})",
    re.I,
)
_JETON = re.compile(r"^[A-Za-z0-9_\-]{16,120}$")


def jeton_depuis_scan(saisie: str) -> str:
    """Le badge porte déjà une adresse /id/{jeton}. On n'invente pas un autre QR."""
    texte = (saisie or "").strip()[:400].replace("&amp;", "&")
    if not texte:
        return ""
    lien = _ID_LIEN.search(texte) or _VERIF_CHEMIN.search(texte)
    if lien:
        return lien.group(lien.lastindex)
    ancien = _VERIF_LIEN.search(texte)
    if ancien:
        return ancien.group(2)
    nu = texte.split("?")[0].rstrip("/").split("/")[-1]
    if _JETON.match(nu) and " " not in texte:
        return nu
    return ""


def heure_locale(moment: datetime) -> str:
    return _utc(moment).astimezone(FUSEAU).strftime("%H:%M")


def jour_locale(moment: datetime) -> str:
    return _utc(moment).astimezone(FUSEAU).strftime("%d/%m/%Y")


def _utc(moment: datetime) -> datetime:
    if moment.tzinfo is None:
        return moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(timezone.utc)


def lire_reglages(db: Session) -> PresenceReglages:
    try:
        ligne = db.get(PresenceReglages, 1)
    except Exception:
        # Colonne creneaux_json absente après un déploiement sans redémarrage complet.
        db.rollback()
        from app.seed import _colonnes_presence
        _colonnes_presence()
        ligne = db.get(PresenceReglages, 1)
    if ligne is None:
        ligne = PresenceReglages(id=1, creneaux_json=json.dumps(list(CRENEAUX_DEFAUT), ensure_ascii=False))
        db.add(ligne)
        db.flush()
    else:
        try:
            vide = not (ligne.creneaux_json or "").strip()
        except Exception:
            vide = True
        if vide:
            ligne.creneaux_json = json.dumps(list(CRENEAUX_DEFAUT), ensure_ascii=False)
            db.flush()
    return ligne


def _parse_hhmm(valeur: str) -> time | None:
    texte = str(valeur or "").strip()
    if not texte:
        return None
    try:
        parties = texte.split(":")
        h, m = int(parties[0]), int(parties[1]) if len(parties) > 1 else 0
        if 0 <= h <= 23 and 0 <= m <= 59:
            return time(h, m)
    except (TypeError, ValueError, IndexError):
        return None
    return None


def creneaux_defaut() -> list[dict]:
    return [dict(item) for item in CRENEAUX_DEFAUT]


def lire_creneaux(reglages: PresenceReglages | None = None) -> list[dict]:
    """Liste normalisée des créneaux : nom, ouverture, reference, limite (HH:MM)."""
    brut = ""
    if reglages is not None:
        brut = str(getattr(reglages, "creneaux_json", "") or "").strip()
    if not brut:
        return creneaux_defaut()
    try:
        data = json.loads(brut)
    except json.JSONDecodeError:
        return creneaux_defaut()
    if not isinstance(data, list) or not data:
        return creneaux_defaut()
    propres = []
    for item in data[:8]:
        if not isinstance(item, dict):
            continue
        nom = str(item.get("nom") or "").strip()[:80] or "Créneau"
        ouverture = _parse_hhmm(item.get("ouverture"))
        reference = _parse_hhmm(item.get("reference"))
        limite = _parse_hhmm(item.get("limite"))
        if not ouverture or not limite:
            continue
        if reference is None:
            reference = ouverture
        if limite < ouverture:
            continue
        propres.append({
            "nom": nom,
            "ouverture": ouverture.strftime("%H:%M"),
            "reference": reference.strftime("%H:%M"),
            "limite": limite.strftime("%H:%M"),
        })
    return propres or creneaux_defaut()


def normaliser_creneaux(payload) -> str:
    """Valide la liste envoyée par le formulaire et renvoie le JSON à stocker."""
    if isinstance(payload, str):
        try:
            payload = json.loads(payload)
        except json.JSONDecodeError as err:
            raise ValueError("Créneaux invalides.") from err
    if not isinstance(payload, list) or not payload:
        raise ValueError("Ajoutez au moins un créneau de pointage.")
    propres = []
    for item in payload[:8]:
        if not isinstance(item, dict):
            continue
        nom = str(item.get("nom") or "").strip()[:80] or "Créneau"
        ouverture = _parse_hhmm(item.get("ouverture"))
        reference = _parse_hhmm(item.get("reference"))
        limite = _parse_hhmm(item.get("limite"))
        if not ouverture or not limite:
            raise ValueError(f"Horaires incomplets pour « {nom} ».")
        if reference is None:
            reference = ouverture
        if limite < ouverture:
            raise ValueError(f"Pour « {nom} », la limite doit être après l’ouverture.")
        if not (ouverture <= reference <= limite):
            raise ValueError(
                f"Pour « {nom} », l’heure de référence (retard) doit être entre l’ouverture et la limite."
            )
        propres.append({
            "nom": nom,
            "ouverture": ouverture.strftime("%H:%M"),
            "reference": reference.strftime("%H:%M"),
            "limite": limite.strftime("%H:%M"),
        })
    if not propres:
        raise ValueError("Ajoutez au moins un créneau de pointage.")
    return json.dumps(propres, ensure_ascii=False)


def libelle_creneaux(reglages: PresenceReglages | None = None) -> str:
    items = lire_creneaux(reglages)
    return ", ".join(f"{c['nom']} (avant {c['limite']})" for c in items)


def peut_scanner(role: str) -> bool:
    return role in ROLES_SCAN


def peut_rapporter(role: str, seance: PresenceSeance | None = None, agent_id: int | None = None) -> bool:
    if role in {"admin", "scolarite"}:
        return True
    if role == "professeur" and seance is not None and seance.professeur_id == agent_id:
        return True
    if role == "professeur" and seance is None:
        return True
    return False


def _verrouiller(db: Session, etudiant_id: int) -> None:
    """Le contrôle et l'insertion tiennent le même verrou jusqu'au commit."""
    db.execute(
        text(
            """
            INSERT INTO presence_verrous (etudiant_id) VALUES (:id)
            ON CONFLICT (etudiant_id) DO UPDATE SET etudiant_id = presence_verrous.etudiant_id
            """
        ),
        {"id": etudiant_id},
    )
    if db.get_bind().dialect.name == "postgresql":
        db.execute(text("SELECT pg_advisory_xact_lock(:n)"), {"n": 7_400_000 + int(etudiant_id)})


def fiche_etudiant(etudiant: Etudiant | None) -> dict:
    """Nom, matricule, école, programme et niveau figés sur le scan."""
    if etudiant is None:
        return {"nom": "", "matricule": "", "ecole": "", "programme": "", "niveau": ""}
    ecole = ecole_connue(etudiant.filiere) or (etudiant.filiere or "").strip()
    # Le programme est distinct de l'école : on ne stocke jamais un nom d'école ici.
    programme = (etudiant.programme or "").strip()
    if est_nom_ecole(programme) or (ecole and programme.casefold() == ecole.casefold()):
        programme = ""
    niveau = libelle_niveau(etudiant.niveau, programme=programme) or (etudiant.niveau or "")
    return {
        "nom": f"{etudiant.prenom} {etudiant.nom}".strip(),
        "matricule": etudiant.matricule or "",
        "ecole": ecole,
        "programme": programme,
        "niveau": niveau,
    }


def seance_automatique(db: Session, moment: datetime, agent_id: int | None = None) -> PresenceSeance:
    """Une séance par jour calendaire : pas de création manuelle."""
    jour = _utc(moment).astimezone(FUSEAU).date()
    cours = db.scalar(select(PresenceCours).where(PresenceCours.nom == COURS_AUTO).limit(1))
    if cours is None:
        cours = PresenceCours(nom=COURS_AUTO, classe="", professeur_id=agent_id)
        db.add(cours)
        db.flush()
    seance = db.scalar(
        select(PresenceSeance).where(PresenceSeance.cours_id == cours.id, PresenceSeance.jour == jour).limit(1)
    )
    if seance is None:
        seance = PresenceSeance(
            cours_id=cours.id,
            salle="",
            jour=jour,
            debut=time(0, 0),
            fin=time(23, 59),
            professeur_id=agent_id,
        )
        db.add(seance)
        db.flush()
    return seance


def _poser(
    db: Session,
    *,
    etudiant: Etudiant | None,
    seance: PresenceSeance | None,
    moment: datetime,
    heure_appareil: datetime | None,
    type_scan: str,
    statut: str,
    motif: str,
    agent_id: int | None,
    appareil: str,
    ip: str,
    latitude: float | None,
    longitude: float | None,
    hors_ligne: bool,
) -> PresenceScan:
    fiche = fiche_etudiant(etudiant)
    scan = PresenceScan(
        etudiant_id=etudiant.id if etudiant else None,
        cours_id=seance.cours_id if seance else None,
        seance_id=seance.id if seance else None,
        nom=fiche["nom"][:170],
        matricule=fiche["matricule"][:40],
        ecole=fiche["ecole"][:150],
        programme=fiche["programme"][:200],
        niveau=fiche["niveau"][:40],
        scanne_le=_utc(moment),
        heure_appareil=_utc(heure_appareil) if heure_appareil else None,
        type_scan=type_scan if type_scan in {"entree", "sortie"} else "entree",
        statut=statut,
        motif_refus=motif[:400],
        agent_id=agent_id,
        appareil=(appareil or "")[:80],
        ip=(ip or "")[:64],
        latitude=latitude,
        longitude=longitude,
        hors_ligne=hors_ligne,
    )
    db.add(scan)
    db.flush()
    if statut == "refuse":
        purger_refus_anciens(db, garder=10)
    return scan


REFUS_MAX = 10


def purger_refus_anciens(db: Session, garder: int = REFUS_MAX) -> int:
    """Ne conserve que les N derniers scans refusés (avec motif) ; le reste est effacé."""
    ids = list(
        db.scalars(
            select(PresenceScan.id)
            .where(PresenceScan.statut == "refuse")
            .order_by(PresenceScan.scanne_le.desc())
            .offset(max(0, int(garder)))
        ).all()
    )
    if not ids:
        return 0
    db.execute(delete(PresenceScan).where(PresenceScan.id.in_(ids)))
    return len(ids)


def _reponse(ok: bool, message: str, code: str, **suite) -> dict:
    return {"ok": ok, "message": message, "code": code, **suite}


def _identite(etudiant: Etudiant, carte: Carte, moment: datetime, scan: PresenceScan, retard: bool) -> dict:
    fiche = fiche_etudiant(etudiant)
    return _reponse(
        True,
        "Présence enregistrée.",
        "accepte",
        nom=scan.nom or fiche["nom"],
        matricule=scan.matricule or fiche["matricule"],
        ecole=scan.ecole or fiche["ecole"],
        programme=scan.programme or fiche["programme"],
        niveau=scan.niveau or fiche["niveau"],
        photo=f"/photo/{carte.jeton}",
        heure=heure_locale(moment),
        retard=retard,
        scan_id=scan.id,
        hors_ligne=scan.hors_ligne,
    )


def _dans_zone(reglages: PresenceReglages, latitude: float | None, longitude: float | None) -> str:
    if not reglages.geoloc_active or reglages.campus_latitude is None or reglages.campus_longitude is None:
        return ""
    if latitude is None or longitude is None:
        return "La position du campus est exigée pour ce pointage."
    if _distance_m(latitude, longitude, reglages.campus_latitude, reglages.campus_longitude) > reglages.campus_rayon_m:
        return "Hors de la zone du campus."
    return ""


def _distance_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    rayon = 6_371_000
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlmb = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlmb / 2) ** 2
    return 2 * rayon * math.asin(math.sqrt(a))


def _fenetre(seance: PresenceSeance, marge: int) -> tuple[datetime, datetime, datetime]:
    debut = datetime.combine(seance.jour, seance.debut, tzinfo=FUSEAU)
    fin = datetime.combine(seance.jour, seance.fin, tzinfo=FUSEAU)
    if fin <= debut:
        fin += timedelta(days=1)
    return debut - timedelta(minutes=marge), debut, fin


def _creneau_pointage(
    moment: datetime,
    marge_avant: int = 0,
    creneaux: list[dict] | None = None,
) -> dict | None:
    """Retourne le créneau actif ou None si hors horaires configurés."""
    local = _utc(moment).astimezone(FUSEAU)
    jour = local.date()
    marge = max(0, int(marge_avant or 0))
    for item in (creneaux or creneaux_defaut()):
        ouverture = _parse_hhmm(item.get("ouverture"))
        reference = _parse_hhmm(item.get("reference")) or ouverture
        limite = _parse_hhmm(item.get("limite"))
        if not ouverture or not limite:
            continue
        debut = datetime.combine(jour, ouverture, tzinfo=FUSEAU) - timedelta(minutes=marge)
        ref = datetime.combine(jour, reference, tzinfo=FUSEAU)
        fin = datetime.combine(jour, limite, tzinfo=FUSEAU)
        if debut <= local <= fin:
            return {
                "nom": str(item.get("nom") or "Créneau"),
                "ouvert": debut,
                "reference": ref,
                "ferme": fin,
            }
    return None


def _message_hors_creneau(moment: datetime, creneaux: list[dict] | None = None) -> str:
    local = _utc(moment).astimezone(FUSEAU)
    items = creneaux or creneaux_defaut()
    limites = ", ".join(c["limite"] for c in items)
    noms = ", ".join(c["nom"] for c in items)
    return (
        f"Hors horaire de pointage ({local.strftime('%H:%M')}). "
        f"Le scan doit être fait avant {limites}"
        + (f" ({noms})." if noms else ".")
    )


def enregistrer_scan(
    db: Session,
    *,
    agent,
    saisie: str,
    seance_id: int | None,
    appareil: str,
    ip: str,
    latitude: float | None = None,
    longitude: float | None = None,
    hors_ligne: bool = False,
    heure_appareil: datetime | None = None,
    type_scan: str = "entree",
    horloge=None,
    limiter: bool = True,
) -> dict:
    """Vérifie le badge et, si tout est bon, inscrit une seule présence."""
    maintenant = horloge() if horloge else datetime.now(timezone.utc)
    maintenant = _utc(maintenant)
    if not peut_scanner(getattr(agent, "role", "")):
        return _reponse(False, "Ce compte ne peut pas pointer les présences.", "role")

    if limiter and not autoriser(f"presence:{appareil or ip or agent.id}", 25, 15):
        return _reponse(False, "Cet appareil envoie trop de scans. Patientez un instant.", "trop_vite")

    moment = maintenant
    if hors_ligne and heure_appareil is not None:
        revendique = _utc(heure_appareil)
        if revendique > maintenant + timedelta(minutes=5):
            revendique = maintenant
        if maintenant - revendique > timedelta(hours=48):
            return _reponse(False, "Ce scan hors ligne est trop ancien pour être accepté.", "hors_ligne")
        moment = revendique

    reglages = lire_reglages(db)
    seance = db.get(PresenceSeance, seance_id) if seance_id else seance_automatique(db, moment, agent.id)
    jeton = jeton_depuis_scan(saisie)
    if not jeton:
        _poser(
            db, etudiant=None, seance=seance, moment=moment, heure_appareil=heure_appareil,
            type_scan=type_scan, statut="refuse", motif="Ce QR n'est pas un badge AFRICAIIM.",
            agent_id=agent.id, appareil=appareil, ip=ip, latitude=latitude, longitude=longitude,
            hors_ligne=hors_ligne,
        )
        db.commit()
        return _reponse(False, "Ce QR n'est pas un badge AFRICAIIM.", "qr_invalide")

    carte = db.scalar(select(Carte).where(Carte.jeton == jeton))
    if carte is None:
        _poser(
            db, etudiant=None, seance=seance, moment=moment, heure_appareil=heure_appareil,
            type_scan=type_scan, statut="refuse", motif="Ce QR n'est pas un badge AFRICAIIM.",
            agent_id=agent.id, appareil=appareil, ip=ip, latitude=latitude, longitude=longitude,
            hors_ligne=hors_ligne,
        )
        db.commit()
        return _reponse(False, "Ce QR n'est pas un badge AFRICAIIM.", "qr_invalide")

    etudiant = carte.etudiant
    fiche = fiche_etudiant(etudiant)
    _verrouiller(db, etudiant.id)
    courante = carte_courante(db, etudiant.id)
    if courante is None or courante.id != carte.id:
        motif = "Cet ancien badge n'est plus valable. Réimprimez le badge actuel."
        _poser(
            db, etudiant=etudiant, seance=seance, moment=moment, heure_appareil=heure_appareil,
            type_scan=type_scan, statut="refuse", motif=motif, agent_id=agent.id, appareil=appareil,
            ip=ip, latitude=latitude, longitude=longitude, hors_ligne=hors_ligne,
        )
        db.commit()
        return _reponse(False, motif, "qr_perime", **fiche)

    statut = statut_effectif(courante.statut, courante.date_validite, moment.astimezone(FUSEAU).date())
    if statut != "active":
        motif = f"Cet étudiant n'est pas actif : la carte est {libelle_statut(statut).lower()}."
        _poser(
            db, etudiant=etudiant, seance=seance, moment=moment, heure_appareil=heure_appareil,
            type_scan=type_scan, statut="refuse", motif=motif, agent_id=agent.id, appareil=appareil,
            ip=ip, latitude=latitude, longitude=longitude, hors_ligne=hors_ligne,
        )
        db.commit()
        return _reponse(False, motif, "inactif", photo=f"/photo/{courante.jeton}", **fiche)

    creneaux = lire_creneaux(reglages)
    creneau = _creneau_pointage(moment, reglages.marge_avant_minutes, creneaux)
    if creneau is None:
        motif = _message_hors_creneau(moment, creneaux)
        _poser(
            db, etudiant=etudiant, seance=seance, moment=moment, heure_appareil=heure_appareil,
            type_scan=type_scan, statut="refuse", motif=motif, agent_id=agent.id, appareil=appareil,
            ip=ip, latitude=latitude, longitude=longitude, hors_ligne=hors_ligne,
        )
        db.commit()
        return _reponse(False, motif, "hors_seance", **fiche)

    zone = _dans_zone(reglages, latitude, longitude)
    if zone:
        _poser(
            db, etudiant=etudiant, seance=seance, moment=moment, heure_appareil=heure_appareil,
            type_scan=type_scan, statut="refuse", motif=zone, agent_id=agent.id, appareil=appareil,
            ip=ip, latitude=latitude, longitude=longitude, hors_ligne=hors_ligne,
        )
        db.commit()
        return _reponse(False, zone, "hors_zone", **fiche)

    delai = timedelta(minutes=max(1, int(reglages.delai_minutes or 60)))
    proche = db.scalar(
        select(PresenceScan)
        .where(
            PresenceScan.etudiant_id == etudiant.id,
            PresenceScan.statut == "accepte",
            PresenceScan.scanne_le > moment - delai,
            PresenceScan.scanne_le < moment + delai,
        )
        .order_by(PresenceScan.scanne_le.desc())
        .limit(1)
    )
    if proche is not None:
        prochain = _utc(proche.scanne_le) + delai
        motif = f"Déjà enregistré à {heure_locale(proche.scanne_le)}. Prochain scan possible à partir de {heure_locale(prochain)}."
        _poser(
            db, etudiant=etudiant, seance=seance, moment=moment, heure_appareil=heure_appareil,
            type_scan=type_scan, statut="refuse", motif=motif, agent_id=agent.id, appareil=appareil,
            ip=ip, latitude=latitude, longitude=longitude, hors_ligne=hors_ligne,
        )
        db.commit()
        return _reponse(False, motif, "doublon", photo=f"/photo/{courante.jeton}", **fiche)

    scan = _poser(
        db, etudiant=etudiant, seance=seance, moment=moment, heure_appareil=heure_appareil,
        type_scan=type_scan, statut="accepte", motif="", agent_id=agent.id, appareil=appareil,
        ip=ip, latitude=latitude, longitude=longitude, hors_ligne=hors_ligne,
    )
    db.commit()
    retard = _utc(moment).astimezone(FUSEAU) > creneau["reference"] + timedelta(
        minutes=max(0, int(reglages.retard_minutes or 0))
    )
    return _identite(etudiant, courante, moment, scan, retard)


def ajouter_manuel(
    db: Session,
    *,
    agent,
    matricule: str,
    seance_id: int | None = None,
    raison: str = "",
    type_scan: str = "entree",
    horloge=None,
) -> dict:
    """Présence saisie à la main : la séance du jour est automatique, la raison est obligatoire."""
    motif = (raison or "").strip()
    if len(motif) < 3:
        return _reponse(False, "Indiquez la raison de cette présence manuelle.", "raison")
    if agent.role not in ROLES_RAPPORT and agent.role != "professeur":
        return _reponse(False, "Vous ne pouvez pas ajouter une présence manuelle.", "role")
    moment = _utc(horloge() if horloge else datetime.now(timezone.utc))
    seance = db.get(PresenceSeance, seance_id) if seance_id else seance_automatique(db, moment, agent.id)
    if seance is None:
        return _reponse(False, "Cette séance est introuvable.", "seance")
    cours = db.get(PresenceCours, seance.cours_id)
    if agent.role == "professeur" and cours and cours.nom != COURS_AUTO and seance.professeur_id != agent.id:
        return _reponse(False, "Vous ne corrigez que les séances de vos cours.", "role")
    propre = (matricule or "").strip()
    etudiant = db.scalar(select(Etudiant).where(Etudiant.matricule == propre.upper()))
    if etudiant is None:
        etudiant = db.scalar(select(Etudiant).where(Etudiant.matricule == propre))
    if etudiant is None:
        return _reponse(False, "Aucun étudiant ne porte ce matricule.", "inconnu")
    courante = carte_courante(db, etudiant.id)
    if courante is None or statut_effectif(courante.statut, courante.date_validite) != "active":
        return _reponse(False, "Cet étudiant n'a pas de carte active.", "inactif")
    _verrouiller(db, etudiant.id)
    reglages = lire_reglages(db)
    delai = timedelta(minutes=max(1, int(reglages.delai_minutes or 60)))
    proche = db.scalar(
        select(PresenceScan)
        .where(
            PresenceScan.etudiant_id == etudiant.id,
            PresenceScan.statut == "accepte",
            PresenceScan.scanne_le > moment - delai,
        )
        .limit(1)
    )
    if proche is not None:
        return _reponse(
            False,
            f"Déjà enregistré à {heure_locale(proche.scanne_le)}. Prochain scan possible à partir de {heure_locale(_utc(proche.scanne_le) + delai)}.",
            "doublon",
        )
    scan = _poser(
        db, etudiant=etudiant, seance=seance, moment=moment, heure_appareil=None,
        type_scan=type_scan, statut="accepte", motif="", agent_id=agent.id, appareil="manuel",
        ip="", latitude=None, longitude=None, hors_ligne=False,
    )
    db.add(PresenceCorrection(
        scan_id=scan.id,
        modifie_par=agent.id,
        ancienne_valeur="",
        nouvelle_valeur=f"Présence manuelle · {type_scan} · {heure_locale(moment)}",
        raison=motif[:400],
    ))
    db.commit()
    return _identite(etudiant, courante, moment, scan, False)


def synchroniser(db: Session, *, agent, scans: list[dict], ip: str, horloge=None) -> list[dict]:
    """Rejoue les scans hors ligne dans l'ordre de leur heure, avec la même règle."""
    tries = sorted(scans, key=lambda item: str(item.get("heure") or ""))
    resultats = []
    for item in tries:
        heure = _lire_heure(item.get("heure"))
        resultats.append(enregistrer_scan(
            db,
            agent=agent,
            saisie=str(item.get("code") or ""),
            seance_id=item.get("seance_id"),
            appareil=str(item.get("appareil") or ""),
            ip=ip,
            latitude=_flottant(item.get("latitude")),
            longitude=_flottant(item.get("longitude")),
            hors_ligne=True,
            heure_appareil=heure,
            type_scan=str(item.get("type") or "entree"),
            horloge=horloge,
        ))
    return resultats


def _lire_heure(valeur) -> datetime | None:
    if not valeur:
        return None
    try:
        moment = datetime.fromisoformat(str(valeur).replace("Z", "+00:00"))
    except ValueError:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=FUSEAU)
    return moment


def _flottant(valeur) -> float | None:
    if valeur is None or valeur == "":
        return None
    try:
        return float(valeur)
    except (TypeError, ValueError):
        return None


def ouvrir_seance(
    db: Session,
    *,
    agent,
    nom: str,
    classe: str,
    salle: str,
    jour,
    debut,
    fin,
) -> PresenceSeance:
    if agent.role not in ROLES_SCAN:
        raise PermissionError("Ce compte ne peut pas ouvrir une séance.")
    titre = (nom or "").strip() or ("Contrôle d'entrée" if agent.role == "securite" else "")
    if len(titre) < 2:
        raise ValueError("Indiquez le nom du cours.")
    cours = db.scalar(
        select(PresenceCours).where(PresenceCours.nom == titre, PresenceCours.classe == (classe or "").strip())
    )
    if cours is None:
        cours = PresenceCours(nom=titre, classe=(classe or "").strip(), professeur_id=agent.id)
        db.add(cours)
        db.flush()
    seance = PresenceSeance(
        cours_id=cours.id,
        salle=(salle or "").strip()[:80],
        jour=jour,
        debut=debut,
        fin=fin,
        professeur_id=agent.id,
    )
    db.add(seance)
    db.commit()
    return seance
