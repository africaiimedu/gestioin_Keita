"""Rapports de présence professionnels : passages, niveau, taux d'absence, alertes."""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timezone
from io import BytesIO

from openpyxl import Workbook
from reportlab.lib.colors import HexColor, white
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Image as ImagePdf
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import ROOT
from app.models import Etudiant, Utilisateur
from app.presence.models import PresenceCours, PresenceScan, PresenceSeance
from app.presence.service import FUSEAU, lire_reglages, purger_refus_anciens
from app.services.ecoles import ECOLES, ecole_connue, est_nom_ecole
from app.services.pdf_carte import assurer_polices

VERT = HexColor("#004C22")
OR = HexColor("#FEAB00")
CREME = HexColor("#F7F5F0")
GRIS = HexColor("#5F6B66")
ALERTE_BG = HexColor("#FDE8E8")
ALERTE_TX = HexColor("#8B1E1E")
MARGE = 36
_JOURS = ("lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche")


def _horodatage(moment: datetime) -> dict:
    local = _utc(moment).astimezone(FUSEAU)
    jour = local.strftime("%d/%m/%Y")
    heure = local.strftime("%H:%M")
    return {
        "jour": jour,
        "heure": heure,
        "jour_nom": _JOURS[local.weekday()],
        "quand": f"{_JOURS[local.weekday()]} {jour} · {heure}",
        "scanne_le": _utc(moment),
    }


def _utc(moment: datetime) -> datetime:
    if moment.tzinfo is None:
        return moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(timezone.utc)


def _ecole_filtre(valeur: str = "", classe: str = "") -> str:
    brut = (valeur or classe or "").strip()
    return ecole_connue(brut) or brut


def _meme_ecole(valeur: str, cible: str) -> bool:
    if not cible:
        return True
    return ecole_connue(valeur) == ecole_connue(cible) or (valeur or "").strip() == cible


def _programme_propre(valeur: str, ecole: str = "") -> str:
    programme = (valeur or "").strip()
    if not programme:
        return ""
    if est_nom_ecole(programme) or (ecole and programme.casefold() == ecole.casefold()):
        return ""
    return programme


def _texte(valeur) -> str:
    return (str(valeur or "")).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _style(nom: str, **options) -> ParagraphStyle:
    base = {"fontName": "DejaVu", "fontSize": 8, "leading": 10, "textColor": HexColor("#1D2B24")}
    base.update(options)
    return ParagraphStyle(nom, **base)


def seances_ids(db: Session, agent, *, seance_id=None, cours_id=None, classe="", ecole="", du=None, au=None) -> tuple[list[int], str]:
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
    ecole_cible = _ecole_filtre(ecole, classe)
    lignes = db.execute(requete.order_by(PresenceSeance.jour, PresenceSeance.debut)).all()
    return [seance.id for seance, _cours in lignes], ecole_cible


PAR_PAGE = 10


def construire(db: Session, agent, **filtres) -> dict:
    if purger_refus_anciens(db, garder=10):
        db.commit()
    reglages = lire_reglages(db)
    seuil = int(reglages.seuil_taux or 75)
    niveau = str(filtres.pop("niveau", "") or "").strip()
    tri = str(filtres.pop("tri", "") or "quand").strip().lower()
    ordre = str(filtres.pop("ordre", "") or "desc").strip().lower()
    page = max(1, int(filtres.pop("page", 1) or 1))
    page_taux = max(1, int(filtres.pop("page_taux", 1) or 1))
    paginer = bool(filtres.pop("paginer", True))

    ids, ecole = seances_ids(db, agent, **filtres)
    scans = _scans(db, ids, ecole=ecole)
    presents_bruts = [s for s in scans if s["statut"] == "accepte"]
    refus = [s for s in scans if s["statut"] == "refuse"]
    niveaux = sorted({p.get("niveau") for p in presents_bruts if p.get("niveau")})
    presents = [p for p in presents_bruts if not niveau or (p.get("niveau") or "") == niveau]
    if niveau:
        refus = [r for r in refus if (r.get("niveau") or "") == niveau]
    # Affichage + mémoire : seulement les 10 derniers refus (tri date décroissante déjà dans _scans)
    refus = refus[:10]
    presents = _trier_lignes(presents, tri=tri, ordre=ordre)
    # taux calculé sur les passages filtrés (école + niveau)
    taux = _taux_absence(db, presents, ecole=ecole, seuil=seuil)
    taux = _trier_lignes(
        taux,
        tri=tri if tri in {"ecole", "niveau"} else "ecole",
        ordre=ordre if tri in {"ecole", "niveau"} else "asc",
    )
    alertes = [t for t in taux if t["alerte"]]
    jours = sorted({p["jour"] for p in presents})

    pagination = _pagination(presents, page, PAR_PAGE) if paginer else _pagination(presents, 1, max(len(presents), 1))
    pagination_taux = _pagination(taux, page_taux, PAR_PAGE) if paginer else _pagination(taux, 1, max(len(taux), 1))
    page_passages = pagination["items"]
    page_taux_items = pagination_taux["items"]

    if tri in {"ecole", "niveau"}:
        passages_par_jour = [{
            "jour": "",
            "jour_nom": "Triés par " + ("école" if tri == "ecole" else "niveau"),
            "passages": page_passages,
        }] if page_passages else []
    else:
        passages_par_jour = _grouper_passages(page_passages)

    return {
        "passages": page_passages,
        "passages_par_jour": passages_par_jour,
        "passages_tous": presents,
        "seances": [],
        "refus": refus,
        "heures": [],
        "taux": page_taux_items,
        "taux_tous": taux,
        "alertes": alertes,
        "seuil": seuil,
        "graphique": _graphique(scans),
        "ecoles": list(ECOLES),
        "niveaux": niveaux,
        "pagination": pagination,
        "pagination_taux": pagination_taux,
        "tri": tri,
        "ordre": ordre,
        "resume": {
            "passages": len(presents),
            "etudiants": len({p["matricule"] for p in presents if p["matricule"]}),
            "jours": len(jours),
            "refus": len(refus),
            "alertes": len(alertes),
            "taux_absence_moyen": (
                round(sum(t["taux_absence"] for t in taux) / len(taux)) if taux else 0
            ),
            "ecole": ecole or "Toutes les écoles",
            "niveau": niveau or "Tous les niveaux",
            "periode": _libelle_periode(filtres.get("du"), filtres.get("au"), jours),
            "edite_le": datetime.now(FUSEAU).strftime("%d/%m/%Y à %H:%M"),
        },
    }


def _trier_lignes(lignes: list[dict], *, tri: str, ordre: str) -> list[dict]:
    reverse = ordre != "asc"
    if tri == "ecole":
        return sorted(
            lignes,
            key=lambda item: (
                (item.get("ecole") or "").casefold(),
                (item.get("niveau") or "").casefold(),
                (item.get("nom") or "").casefold(),
            ),
            reverse=reverse,
        )
    if tri == "niveau":
        return sorted(
            lignes,
            key=lambda item: (
                (item.get("niveau") or "").casefold(),
                (item.get("ecole") or "").casefold(),
                (item.get("nom") or "").casefold(),
            ),
            reverse=reverse,
        )
    return sorted(
        lignes,
        key=lambda item: item.get("scanne_le") or item.get("dernier_quand") or item.get("nom") or "",
        reverse=reverse,
    )


def _pagination(lignes: list, page: int, par_page: int) -> dict:
    total = len(lignes)
    pages = max(1, (total + par_page - 1) // par_page) if total else 1
    page = max(1, min(int(page or 1), pages))
    debut = (page - 1) * par_page
    return {
        "page": page,
        "pages": pages,
        "total": total,
        "par_page": par_page,
        "items": lignes[debut:debut + par_page],
        "de": (debut + 1) if total else 0,
        "a": min(debut + par_page, total),
    }


def _libelle_periode(du, au, jours: list[str]) -> str:
    if du and au:
        return f"Du {du.strftime('%d/%m/%Y')} au {au.strftime('%d/%m/%Y')}"
    if du:
        return f"Depuis le {du.strftime('%d/%m/%Y')}"
    if au:
        return f"Jusqu’au {au.strftime('%d/%m/%Y')}"
    if jours:
        return f"Du {jours[0]} au {jours[-1]}" if len(jours) > 1 else jours[0]
    return "Période courante"


def _scans(db: Session, seance_ids: list[int], *, ecole: str = "") -> list[dict]:
    if not seance_ids:
        return []
    lignes = db.scalars(
        select(PresenceScan).where(PresenceScan.seance_id.in_(seance_ids)).order_by(PresenceScan.scanne_le.desc())
    ).all()
    resultat = []
    for scan in lignes:
        etudiant = db.get(Etudiant, scan.etudiant_id) if scan.etudiant_id else None
        agent = db.get(Utilisateur, scan.agent_id) if scan.agent_id else None
        ecole_scan = ecole_connue(scan.ecole) or scan.ecole or (
            ecole_connue(etudiant.filiere) if etudiant else ""
        ) or (etudiant.filiere if etudiant else "")
        if not _meme_ecole(ecole_scan, ecole):
            continue
        programme = _programme_propre(
            scan.programme or (etudiant.programme if etudiant else ""),
            ecole_scan,
        )
        horloge = _horodatage(scan.scanne_le)
        resultat.append({
            "statut": scan.statut,
            "nom": scan.nom or (f"{etudiant.prenom} {etudiant.nom}" if etudiant else "—"),
            "matricule": scan.matricule or (etudiant.matricule if etudiant else ""),
            "ecole": ecole_scan,
            "programme": programme,
            "niveau": scan.niveau or (etudiant.niveau if etudiant else "") or "",
            "classe": ecole_scan,
            "heure": horloge["heure"],
            "jour": horloge["jour"],
            "jour_nom": horloge["jour_nom"],
            "quand": horloge["quand"],
            "type": scan.type_scan,
            "motif": scan.motif_refus,
            "hors_ligne": bool(scan.hors_ligne),
            "agent": agent.identifiant if agent else "",
            "appareil": scan.appareil,
            "etudiant_id": scan.etudiant_id,
            "seance_id": scan.seance_id,
            "scanne_le": horloge["scanne_le"],
        })
    return resultat


def _grouper_passages(presents: list[dict]) -> list[dict]:
    """Passages regroupés par jour pour l’affichage du rapport."""
    groupes: dict[str, dict] = {}
    for p in presents:
        cle = p["jour"]
        bloc = groupes.setdefault(
            cle,
            {"jour": p["jour"], "jour_nom": p.get("jour_nom") or "", "passages": []},
        )
        bloc["passages"].append(p)
    # presents are newest-first : garder cet ordre pour les jours
    ordre = []
    vus = set()
    for p in presents:
        if p["jour"] not in vus:
            vus.add(p["jour"])
            ordre.append(p["jour"])
    return [groupes[j] for j in ordre]


def _taux_absence(db: Session, presents: list[dict], *, ecole: str, seuil: int) -> list[dict]:
    jours_controle = sorted({p["jour"] for p in presents})
    n_jours = len(jours_controle)
    if n_jours == 0:
        return []

    par_etu: dict[str, dict] = {}
    for p in presents:
        cle = p["matricule"] or f"id:{p['etudiant_id']}"
        fiche = par_etu.setdefault(
            cle,
            {
                "nom": p["nom"],
                "matricule": p["matricule"],
                "ecole": p["ecole"],
                "programme": p["programme"],
                "niveau": p["niveau"],
                "jours": set(),
                "dernier": None,
            },
        )
        fiche["jours"].add(p["jour"])
        if fiche["dernier"] is None or p["scanne_le"] > fiche["dernier"]["scanne_le"]:
            fiche["dernier"] = p
        if p["programme"] and not fiche["programme"]:
            fiche["programme"] = p["programme"]
        if p["niveau"] and not fiche["niveau"]:
            fiche["niveau"] = p["niveau"]

    if ecole:
        for etudiant in db.scalars(select(Etudiant).where(Etudiant.filiere == ecole)).all():
            cle = etudiant.matricule
            if cle in par_etu:
                continue
            programme = _programme_propre(etudiant.programme or "", ecole)
            par_etu[cle] = {
                "nom": f"{etudiant.prenom} {etudiant.nom}".strip(),
                "matricule": etudiant.matricule,
                "ecole": ecole,
                "programme": programme,
                "niveau": etudiant.niveau or "",
                "jours": set(),
                "dernier": None,
            }

    lignes = []
    for fiche in par_etu.values():
        presents_j = len(fiche["jours"])
        absents_j = max(0, n_jours - presents_j)
        taux_presence = round(100 * presents_j / n_jours) if n_jours else 0
        taux_absence = max(0, 100 - taux_presence)
        alerte = taux_presence < seuil
        dernier = fiche["dernier"]
        lignes.append({
            "nom": fiche["nom"],
            "matricule": fiche["matricule"],
            "ecole": fiche["ecole"],
            "programme": fiche["programme"],
            "niveau": fiche["niveau"],
            "classe": fiche["ecole"],
            "jours_presents": presents_j,
            "jours_absents": absents_j,
            "jours_attendus": n_jours,
            "faites": presents_j,
            "attendues": n_jours,
            "taux_presence": taux_presence,
            "taux_absence": taux_absence,
            "taux": taux_presence,
            "alerte": alerte,
            "dernier_jour": dernier["jour"] if dernier else "",
            "dernier_heure": dernier["heure"] if dernier else "",
            "dernier_quand": dernier["quand"] if dernier else "—",
        })
    lignes.sort(key=lambda item: (not item["alerte"], -item["taux_absence"], item["nom"]))
    return lignes


def _graphique(scans: list[dict]) -> list[dict]:
    comptes = defaultdict(int)
    for scan in scans:
        if scan["statut"] == "accepte":
            comptes[scan["jour"]] += 1
    maximum = max(comptes.values(), default=1)
    return [
        {"jour": jour, "nombre": nombre, "largeur": round(100 * nombre / maximum)}
        for jour, nombre in sorted(comptes.items())
    ]


def _pied(c, doc) -> None:
    c.saveState()
    c.setFont("DejaVu", 7.5)
    c.setFillColor(GRIS)
    c.drawString(MARGE, 18, "Université AFRICAIIM · Rapport de présences")
    c.drawRightString(A4[0] - MARGE, 18, f"Page {doc.page}")
    c.setStrokeColor(OR)
    c.setLineWidth(1.2)
    c.line(MARGE, 28, A4[0] - MARGE, 28)
    c.restoreState()


def pdf_rapport(donnees: dict) -> bytes:
    assurer_polices()
    tampon = BytesIO()
    doc = SimpleDocTemplate(
        tampon,
        pagesize=A4,
        leftMargin=MARGE,
        rightMargin=MARGE,
        topMargin=MARGE,
        bottomMargin=44,
        title="Rapport de présences",
        author="Université AFRICAIIM",
    )
    largeur = A4[0] - 2 * MARGE
    resume = donnees.get("resume") or {}
    titre = _style("titre", fontName="DejaVu-Bold", fontSize=15, leading=18, textColor=VERT)
    sous = _style("sous", fontSize=8.5, leading=11, textColor=GRIS)
    section = _style("section", fontName="DejaVu-Bold", fontSize=11, leading=14, textColor=VERT)
    cellule = _style("cellule", fontSize=7.5, leading=9.5)
    cellule_alerte = _style("cellule_alerte", fontSize=7.5, leading=9.5, textColor=ALERTE_TX)
    entete = _style("entete", fontName="DejaVu-Bold", fontSize=7.5, leading=9.5, textColor=white)
    kpi = _style("kpi", fontName="DejaVu-Bold", fontSize=9, leading=11, textColor=VERT, alignment=1)
    kpi_l = _style("kpi_l", fontSize=7.5, leading=9, textColor=GRIS, alignment=1)

    textes = [
        Paragraph("Rapport de présences", titre),
        Paragraph(
            _texte(
                f"{resume.get('ecole', 'Toutes les écoles')} · {resume.get('periode', '')} · "
                f"édité le {resume.get('edite_le', '')}"
            ),
            sous,
        ),
        Paragraph(
            _texte(
                f"Seuil d’alerte : présence &lt; {donnees.get('seuil', 75)} % "
                f"(taux d’absence &gt; {100 - int(donnees.get('seuil', 75))} %)"
            ),
            sous,
        ),
    ]
    logo = ROOT / "static" / "marque-identite.png"
    if not logo.is_file():
        logo = ROOT / "static" / "marque.png"
    if logo.is_file():
        image = ImagePdf(str(logo))
        ratio = image.imageWidth / image.imageHeight if image.imageHeight else 1
        image.drawHeight = 38
        image.drawWidth = 38 * ratio
        place = image.drawWidth + 10
        bandeau = Table([[image, textes]], colWidths=[place, largeur - place], hAlign="LEFT")
    else:
        bandeau = Table([[textes]], colWidths=[largeur], hAlign="LEFT")
    bandeau.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (0, 0), 10),
    ]))

    chiffres = Table(
        [[
            [Paragraph(str(resume.get("passages", 0)), kpi), Paragraph("Passages", kpi_l)],
            [Paragraph(str(resume.get("etudiants", 0)), kpi), Paragraph("Étudiants", kpi_l)],
            [Paragraph(str(resume.get("jours", 0)), kpi), Paragraph("Jours contrôlés", kpi_l)],
            [Paragraph(f"{resume.get('taux_absence_moyen', 0)} %", kpi), Paragraph("Absence moyenne", kpi_l)],
            [Paragraph(str(resume.get("alertes", 0)), kpi), Paragraph("Alertes", kpi_l)],
        ]],
        colWidths=[largeur / 5] * 5,
    )
    chiffres.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), CREME),
        ("BOX", (0, 0), (-1, -1), 0.6, VERT),
        ("INNERGRID", (0, 0), (-1, -1), 0.3, HexColor("#D9D4C7")),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))

    story = [bandeau, Spacer(1, 10), chiffres, Spacer(1, 12)]

    # Passages d'abord : jour + heure du scan bien visibles
    story.append(Paragraph("Détail des passages (jour et heure du scan)", section))
    story.append(Spacer(1, 4))
    cols_p = ["Date et heure du scan", "Étudiant", "Matricule", "École", "Programme", "Niveau"]
    table_p = [[Paragraph(c, entete) for c in cols_p]]
    passages_pdf = donnees.get("passages_tous") or donnees.get("passages") or []
    for p in passages_pdf:
        table_p.append([
            Paragraph(_texte(p.get("quand") or f"{p['jour']} · {p['heure']}"), cellule),
            Paragraph(_texte(p["nom"]), cellule),
            Paragraph(_texte(p["matricule"]), cellule),
            Paragraph(_texte(p["ecole"]), cellule),
            Paragraph(_texte(p["programme"]), cellule),
            Paragraph(_texte(p.get("niveau") or ""), cellule),
        ])
    if len(table_p) == 1:
        table_p.append([Paragraph("Aucun passage enregistré.", cellule)] + [""] * 5)
    parts_p = [0.22, 0.16, 0.12, 0.18, 0.18, 0.14]
    tab_p = Table(table_p, colWidths=[largeur * p for p in parts_p], repeatRows=1)
    style_p = [
        ("BACKGROUND", (0, 0), (-1, 0), VERT),
        ("LINEBELOW", (0, 0), (-1, 0), 1.2, OR),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("LEFTPADDING", (0, 0), (-1, -1), 3),
        ("RIGHTPADDING", (0, 0), (-1, -1), 3),
        ("LINEBELOW", (0, 1), (-1, -1), 0.25, HexColor("#D9D4C7")),
        ("BACKGROUND", (0, 1), (0, -1), HexColor("#EAF3ED")),
    ]
    for rang in range(2, len(table_p), 2):
        style_p.append(("BACKGROUND", (1, rang), (-1, rang), CREME))
    if len(table_p) == 2 and not passages_pdf:
        style_p.append(("SPAN", (0, 1), (-1, 1)))
    tab_p.setStyle(TableStyle(style_p))
    story.extend([tab_p, Spacer(1, 12)])

    # Taux d'absence / alertes
    story.append(Paragraph("Taux d’absence et alertes", section))
    story.append(Spacer(1, 4))
    cols_taux = ["Étudiant", "Matricule", "École", "Programme", "Niveau", "Dernier scan", "Présents", "Absence", "Alerte"]
    table_taux = [[Paragraph(c, entete) for c in cols_taux]]
    taux_pdf = donnees.get("taux_tous") or donnees.get("taux") or []
    for t in taux_pdf:
        sty = cellule_alerte if t["alerte"] else cellule
        table_taux.append([
            Paragraph(_texte(t["nom"]), sty),
            Paragraph(_texte(t["matricule"]), sty),
            Paragraph(_texte(t["ecole"]), sty),
            Paragraph(_texte(t["programme"]), sty),
            Paragraph(_texte(t["niveau"]), sty),
            Paragraph(_texte(t.get("dernier_quand") or "—"), sty),
            Paragraph(f"{t['jours_presents']}/{t['jours_attendus']}", sty),
            Paragraph(f"{t['taux_absence']} %", sty),
            Paragraph("Oui" if t["alerte"] else "—", sty),
        ])
    if len(table_taux) == 1:
        table_taux.append([Paragraph("Aucun étudiant sur la période.", cellule)] + [""] * 8)
    parts_t = [0.14, 0.10, 0.14, 0.14, 0.09, 0.17, 0.08, 0.07, 0.07]
    tab_t = Table(table_taux, colWidths=[largeur * p for p in parts_t], repeatRows=1)
    style_t = [
        ("BACKGROUND", (0, 0), (-1, 0), VERT),
        ("LINEBELOW", (0, 0), (-1, 0), 1.2, OR),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ("LEFTPADDING", (0, 0), (-1, -1), 2),
        ("RIGHTPADDING", (0, 0), (-1, -1), 2),
        ("LINEBELOW", (0, 1), (-1, -1), 0.25, HexColor("#D9D4C7")),
        ("ALIGN", (6, 1), (8, -1), "CENTER"),
    ]
    for i, t in enumerate(taux_pdf, start=1):
        if t["alerte"]:
            style_t.append(("BACKGROUND", (0, i), (-1, i), ALERTE_BG))
        elif i % 2 == 0:
            style_t.append(("BACKGROUND", (0, i), (-1, i), CREME))
    if len(table_taux) == 2 and not taux_pdf:
        style_t.append(("SPAN", (0, 1), (-1, 1)))
    tab_t.setStyle(TableStyle(style_t))
    story.append(tab_t)

    if donnees.get("refus"):
        story.extend([Spacer(1, 12), Paragraph("Scans refusés", section), Spacer(1, 4)])
        cols_r = ["Jour", "Heure", "Étudiant", "Matricule", "Motif"]
        table_r = [[Paragraph(c, entete) for c in cols_r]]
        for r in donnees["refus"]:
            table_r.append([
                Paragraph(_texte(r["jour"]), cellule),
                Paragraph(_texte(r["heure"]), cellule),
                Paragraph(_texte(r["nom"]), cellule),
                Paragraph(_texte(r["matricule"]), cellule),
                Paragraph(_texte(r["motif"]), cellule),
            ])
        tab_r = Table(table_r, colWidths=[largeur * p for p in (0.12, 0.10, 0.22, 0.14, 0.42)], repeatRows=1)
        tab_r.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), VERT),
            ("LINEBELOW", (0, 0), (-1, 0), 1.2, OR),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING", (0, 0), (-1, -1), 3),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
            ("LINEBELOW", (0, 1), (-1, -1), 0.25, HexColor("#D9D4C7")),
        ]))
        story.append(tab_r)

    doc.build(story, onFirstPage=_pied, onLaterPages=_pied)
    return tampon.getvalue()


def xlsx_rapport(donnees: dict) -> bytes:
    classeur = Workbook()
    feuille = classeur.active
    feuille.title = "Passages"
    feuille.append([
        "Date et heure du scan", "Jour", "Heure", "Étudiant", "Matricule",
        "École", "Programme", "Niveau", "Hors ligne",
    ])
    for p in (donnees.get("passages_tous") or donnees.get("passages") or []):
        feuille.append([
            p.get("quand") or f"{p['jour']} · {p['heure']}",
            p["jour"], p["heure"], p["nom"], p["matricule"], p["ecole"], p["programme"],
            p.get("niveau") or "", "Oui" if p.get("hors_ligne") else "",
        ])
    absence = classeur.create_sheet("Taux d'absence")
    absence.append([
        "Étudiant", "Matricule", "École", "Programme", "Niveau", "Dernier scan",
        "Jours présents", "Jours absents", "Jours contrôlés",
        "Taux présence %", "Taux absence %", "Alerte",
    ])
    for t in (donnees.get("taux_tous") or donnees.get("taux") or []):
        absence.append([
            t["nom"], t["matricule"], t["ecole"], t["programme"], t["niveau"],
            t.get("dernier_quand") or "",
            t["jours_presents"], t["jours_absents"], t["jours_attendus"],
            t["taux_presence"], t["taux_absence"], "Oui" if t["alerte"] else "",
        ])
    refus = classeur.create_sheet("Refus")
    refus.append(["Date et heure", "Jour", "Heure", "Étudiant", "Matricule", "Motif", "Appareil", "Agent", "Hors ligne"])
    for ligne in donnees.get("refus") or []:
        refus.append([
            ligne.get("quand") or f"{ligne['jour']} · {ligne['heure']}",
            ligne["jour"], ligne["heure"], ligne["nom"], ligne["matricule"], ligne["motif"],
            ligne["appareil"], ligne["agent"], "Oui" if ligne["hors_ligne"] else "",
        ])
    tampon = BytesIO()
    classeur.save(tampon)
    return tampon.getvalue()
