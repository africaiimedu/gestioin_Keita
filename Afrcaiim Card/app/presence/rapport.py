"""Rapports de présence : séance, période, taux, refus, heures sur le campus."""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta, timezone
from io import BytesIO

from openpyxl import Workbook
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table
from reportlab.lib.styles import getSampleStyleSheet
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Etudiant, Utilisateur
from app.presence.models import PresenceCours, PresenceReglages, PresenceScan, PresenceSeance
from app.presence.service import FUSEAU, heure_locale, jour_locale, lire_reglages


def _utc(moment: datetime) -> datetime:
    if moment.tzinfo is None:
        return moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(timezone.utc)


def seances_visibles(db: Session, agent, *, seance_id=None, cours_id=None, classe="", du=None, au=None):
    requete = select(PresenceSeance, PresenceCours).join(PresenceCours, PresenceCours.id == PresenceSeance.cours_id)
    if getattr(agent, "role", "") == "professeur":
        requete = requete.where(PresenceSeance.professeur_id == agent.id)
    if seance_id:
        requete = requete.where(PresenceSeance.id == seance_id)
    if cours_id:
        requete = requete.where(PresenceSeance.cours_id == cours_id)
    if du:
        requete = requete.where(PresenceSeance.jour >= du)
    if au:
        requete = requete.where(PresenceSeance.jour <= au)
    if classe:
        requete = requete.where(PresenceCours.classe.ilike(classe.strip()))
    return db.execute(requete.order_by(PresenceSeance.jour, PresenceSeance.debut)).all()


def construire(db: Session, agent, **filtres) -> dict:
    reglages = lire_reglages(db)
    lignes = seances_visibles(db, agent, **filtres)
    seances = []
    for seance, cours in lignes:
        seances.append(_seance(db, seance, cours, reglages))
    scans = _scans(db, [item["id"] for item in seances])
    return {
        "seances": seances,
        "refus": [item for item in scans if item["statut"] == "refuse"],
        "heures": _heures([item for item in scans if item["statut"] == "accepte"]),
        "taux": _taux(seances, reglages.seuil_taux),
        "seuil": reglages.seuil_taux,
        "graphique": _graphique(scans),
    }


def _seance(db: Session, seance: PresenceSeance, cours: PresenceCours, reglages: PresenceReglages) -> dict:
    debut = datetime.combine(seance.jour, seance.debut, tzinfo=FUSEAU)
    limite = debut + timedelta(minutes=int(reglages.retard_minutes or 0))
    acceptes = db.scalars(
        select(PresenceScan)
        .where(PresenceScan.seance_id == seance.id, PresenceScan.statut == "accepte")
        .order_by(PresenceScan.scanne_le)
    ).all()
    vus = {}
    presents = []
    retards = []
    for scan in acceptes:
        if scan.etudiant_id in vus:
            continue
        vus[scan.etudiant_id] = True
        etudiant = db.get(Etudiant, scan.etudiant_id)
        if etudiant is None:
            continue
        fiche = _fiche(etudiant, scan, _utc(scan.scanne_le) > _utc(limite))
        presents.append(fiche)
        if fiche["retard"]:
            retards.append(fiche)
    absents = []
    if cours.classe:
        inscrits = db.scalars(select(Etudiant).where(Etudiant.filiere.ilike(cours.classe.strip()))).all()
        for etudiant in inscrits:
            if etudiant.id not in vus:
                absents.append({
                    "nom": f"{etudiant.prenom} {etudiant.nom}",
                    "matricule": etudiant.matricule,
                    "classe": etudiant.filiere,
                })
    return {
        "id": seance.id,
        "cours": cours.nom,
        "classe": cours.classe,
        "salle": seance.salle,
        "jour": seance.jour.strftime("%d/%m/%Y"),
        "debut": seance.debut.strftime("%H:%M"),
        "fin": seance.fin.strftime("%H:%M"),
        "presents": presents,
        "retards": retards,
        "absents": absents,
    }


def _fiche(etudiant: Etudiant, scan: PresenceScan, retard: bool) -> dict:
    return {
        "nom": f"{etudiant.prenom} {etudiant.nom}",
        "matricule": etudiant.matricule,
        "classe": etudiant.filiere or "",
        "heure": heure_locale(scan.scanne_le),
        "jour": jour_locale(scan.scanne_le),
        "type": scan.type_scan,
        "retard": retard,
        "hors_ligne": bool(scan.hors_ligne),
        "etudiant_id": etudiant.id,
        "seance_id": scan.seance_id,
    }


def _scans(db: Session, seance_ids: list[int]) -> list[dict]:
    if not seance_ids:
        return []
    lignes = db.scalars(
        select(PresenceScan).where(PresenceScan.seance_id.in_(seance_ids)).order_by(PresenceScan.scanne_le)
    ).all()
    resultat = []
    for scan in lignes:
        etudiant = db.get(Etudiant, scan.etudiant_id) if scan.etudiant_id else None
        agent = db.get(Utilisateur, scan.agent_id) if scan.agent_id else None
        resultat.append({
            "statut": scan.statut,
            "nom": f"{etudiant.prenom} {etudiant.nom}" if etudiant else "—",
            "matricule": etudiant.matricule if etudiant else "",
            "classe": etudiant.filiere if etudiant else "",
            "heure": heure_locale(scan.scanne_le),
            "jour": jour_locale(scan.scanne_le),
            "type": scan.type_scan,
            "motif": scan.motif_refus,
            "hors_ligne": bool(scan.hors_ligne),
            "agent": agent.identifiant if agent else "",
            "appareil": scan.appareil,
            "etudiant_id": scan.etudiant_id,
            "seance_id": scan.seance_id,
            "scanne_le": _utc(scan.scanne_le),
        })
    return resultat


def _heures(acceptes: list[dict]) -> list[dict]:
    groupes = defaultdict(list)
    for scan in acceptes:
        if scan["etudiant_id"]:
            groupes[(scan["etudiant_id"], scan["jour"])].append(scan)
    lignes = []
    for (_eid, jour), scans in groupes.items():
        scans.sort(key=lambda item: item["scanne_le"])
        entree = None
        total = 0
        for scan in scans:
            if scan["type"] == "entree" and entree is None:
                entree = scan
            elif scan["type"] == "sortie" and entree is not None:
                total += int((scan["scanne_le"] - entree["scanne_le"]).total_seconds() // 60)
                entree = None
        if total:
            lignes.append({"nom": scans[0]["nom"], "matricule": scans[0]["matricule"], "jour": jour, "minutes": total})
    return lignes


def _taux(seances: list[dict], seuil: int) -> list[dict]:
    if not seances:
        return []
    par_etudiant = defaultdict(lambda: {"nom": "", "matricule": "", "classe": "", "attendues": 0, "faites": 0})
    seances_par_classe = defaultdict(int)
    for seance in seances:
        if seance["classe"]:
            seances_par_classe[seance["classe"].casefold()] += 1
    for seance in seances:
        cle_classe = seance["classe"].casefold()
        vus = set()
        for present in seance["presents"]:
            vus.add(present["matricule"])
            fiche = par_etudiant[present["matricule"]]
            fiche.update(nom=present["nom"], matricule=present["matricule"], classe=present["classe"])
        for absent in seance["absents"]:
            fiche = par_etudiant[absent["matricule"]]
            fiche.update(nom=absent["nom"], matricule=absent["matricule"], classe=absent["classe"])
        for matricule, fiche in par_etudiant.items():
            if seance["classe"] and fiche["classe"].casefold() == cle_classe:
                fiche["attendues"] += 1
                if matricule in vus:
                    fiche["faites"] += 1
    lignes = []
    for fiche in par_etudiant.values():
        if not fiche["attendues"]:
            continue
        taux = round(100 * fiche["faites"] / fiche["attendues"])
        lignes.append({**fiche, "taux": taux, "alerte": taux < seuil})
    lignes.sort(key=lambda item: (not item["alerte"], item["nom"]))
    return lignes


def _graphique(scans: list[dict]) -> list[dict]:
    comptes = defaultdict(int)
    for scan in scans:
        if scan["statut"] == "accepte":
            comptes[scan["jour"]] += 1
    maximum = max(comptes.values(), default=1)
    return [{"jour": jour, "nombre": nombre, "largeur": round(100 * nombre / maximum)} for jour, nombre in sorted(comptes.items())]


def pdf_rapport(donnees: dict) -> bytes:
    tampon = BytesIO()
    doc = SimpleDocTemplate(tampon, pagesize=A4, leftMargin=14 * mm, rightMargin=14 * mm, topMargin=14 * mm, bottomMargin=14 * mm)
    styles = getSampleStyleSheet()
    story = [Paragraph("Présences — Université AFRICAIIM", styles["Title"]), Spacer(1, 6 * mm)]
    for seance in donnees["seances"]:
        story.append(Paragraph(
            f"{seance['cours']} · {seance['classe'] or 'classe non précisée'} · {seance['jour']} {seance['debut']}–{seance['fin']} · {seance['salle']}",
            styles["Heading3"],
        ))
        story.append(Paragraph(
            f"Présents {len(seance['presents'])} · Retards {len(seance['retards'])} · Absents {len(seance['absents'])}",
            styles["Normal"],
        ))
        lignes = [["Heure", "Étudiant", "Matricule", "Statut"]]
        for present in seance["presents"]:
            lignes.append([present["heure"], present["nom"], present["matricule"], "Retard" if present["retard"] else "Présent"])
        for absent in seance["absents"]:
            lignes.append(["—", absent["nom"], absent["matricule"], "Absent"])
        story.append(Table(lignes, repeatRows=1))
        story.append(Spacer(1, 4 * mm))
    if donnees["refus"]:
        story.append(Paragraph("Scans refusés", styles["Heading3"]))
        lignes = [["Heure", "Étudiant", "Motif"]]
        for refus in donnees["refus"]:
            lignes.append([f"{refus['jour']} {refus['heure']}", refus["nom"], refus["motif"]])
        story.append(Table(lignes, repeatRows=1))
    doc.build(story)
    return tampon.getvalue()


def xlsx_rapport(donnees: dict) -> bytes:
    classeur = Workbook()
    feuille = classeur.active
    feuille.title = "Présences"
    feuille.append(["Jour", "Heure", "Cours", "Salle", "Étudiant", "Matricule", "Classe", "Statut", "Hors ligne"])
    for seance in donnees["seances"]:
        for present in seance["presents"]:
            feuille.append([
                seance["jour"], present["heure"], seance["cours"], seance["salle"],
                present["nom"], present["matricule"], present["classe"],
                "Retard" if present["retard"] else "Présent",
                "Oui" if present["hors_ligne"] else "",
            ])
        for absent in seance["absents"]:
            feuille.append([seance["jour"], "", seance["cours"], seance["salle"], absent["nom"], absent["matricule"], absent["classe"], "Absent", ""])
    refus = classeur.create_sheet("Refus")
    refus.append(["Jour", "Heure", "Étudiant", "Matricule", "Motif", "Appareil", "Agent", "Hors ligne"])
    for ligne in donnees["refus"]:
        refus.append([ligne["jour"], ligne["heure"], ligne["nom"], ligne["matricule"], ligne["motif"], ligne["appareil"], ligne["agent"], "Oui" if ligne["hors_ligne"] else ""])
    heures = classeur.create_sheet("Heures")
    heures.append(["Jour", "Étudiant", "Matricule", "Minutes sur le campus"])
    for ligne in donnees["heures"]:
        heures.append([ligne["jour"], ligne["nom"], ligne["matricule"], ligne["minutes"]])
    taux = classeur.create_sheet("Taux")
    taux.append(["Étudiant", "Matricule", "Classe", "Présences", "Séances", "Taux", "Alerte"])
    for ligne in donnees["taux"]:
        taux.append([ligne["nom"], ligne["matricule"], ligne["classe"], ligne["faites"], ligne["attendues"], ligne["taux"], "Oui" if ligne["alerte"] else ""])
    tampon = BytesIO()
    classeur.save(tampon)
    return tampon.getvalue()
