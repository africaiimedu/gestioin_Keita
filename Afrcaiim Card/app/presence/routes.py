"""Pages et API des présences par QR du badge."""

from __future__ import annotations

from datetime import date, datetime

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.deps import Redirection, get_db, maison, utilisateur_courant
from app.models import Etudiant, Utilisateur
from app.presence.models import PresenceScan
from app.presence.rapport import construire, pdf_rapport, xlsx_rapport
from app.presence.service import (
    FUSEAU,
    ROLES_RAPPORT,
    ROLES_REGLAGES,
    ROLES_SCAN,
    ajouter_manuel,
    enregistrer_scan,
    heure_locale,
    jour_locale,
    libelle_creneaux,
    lire_creneaux,
    lire_reglages,
    normaliser_creneaux,
    peut_scanner,
    synchroniser,
)
from app.ui import csrf_valide, render

router = APIRouter()


@router.get("/presences")
def page_accueil(request: Request, db: Session = Depends(get_db)):
    agent = utilisateur_courant(request, db)
    if agent is None:
        raise Redirection("/login")
    if agent.role == "etudiant":
        raise Redirection("/presences/moi")
    if peut_scanner(agent.role):
        raise Redirection("/presences/scanner")
    if agent.role in ROLES_RAPPORT:
        raise Redirection("/presences/rapports")
    raise Redirection(maison(agent.role))


@router.get("/presences/scanner")
def page_scanner(request: Request, db: Session = Depends(get_db)):
    agent = utilisateur_courant(request, db)
    if agent is None:
        raise Redirection("/login")
    if not peut_scanner(agent.role):
        raise Redirection(maison(agent.role))
    from app.presence.service import seance_automatique
    seance_automatique(db, datetime.now(FUSEAU), agent.id)
    db.commit()
    reglages = lire_reglages(db)
    return render(
        request,
        "presence_scanner.html",
        user=agent,
        reglages=reglages,
        horaires_pointage=libelle_creneaux(reglages),
    )


@router.get("/presences/rapports")
def page_rapports(
    request: Request,
    ecole: str = "",
    classe: str = "",
    niveau: str = "",
    tri: str = "quand",
    ordre: str = "desc",
    page: int = 1,
    page_taux: int = 1,
    du: str = "",
    au: str = "",
    db: Session = Depends(get_db),
):
    agent = utilisateur_courant(request, db)
    if agent is None:
        raise Redirection("/login")
    if agent.role not in ROLES_RAPPORT and agent.role not in ROLES_SCAN:
        raise Redirection(maison(agent.role))
    ecole_choisie = ecole or classe
    tri_propre = tri if tri in {"quand", "ecole", "niveau"} else "quand"
    ordre_propre = ordre if ordre in {"asc", "desc"} else "desc"
    donnees = construire(
        db,
        agent,
        ecole=ecole_choisie,
        niveau=niveau,
        tri=tri_propre,
        ordre=ordre_propre,
        page=page,
        page_taux=page_taux,
        du=_date(du),
        au=_date(au),
    )
    return render(
        request,
        "presence_rapports.html",
        user=agent,
        donnees=donnees,
        filtres={
            "ecole": ecole_choisie,
            "niveau": niveau,
            "tri": tri_propre,
            "ordre": ordre_propre,
            "du": du,
            "au": au,
            "page": donnees["pagination"]["page"],
            "page_taux": donnees["pagination_taux"]["page"],
        },
        peut_regler=agent.role in ROLES_REGLAGES,
        peut_corriger=agent.role in ROLES_RAPPORT or agent.role == "professeur",
    )


@router.get("/presences/reglages")
def page_reglages(request: Request, db: Session = Depends(get_db)):
    agent = utilisateur_courant(request, db)
    if agent is None:
        raise Redirection("/login")
    if agent.role not in ROLES_REGLAGES:
        raise Redirection("/presences")
    reglages = lire_reglages(db)
    return render(
        request,
        "presence_reglages.html",
        user=agent,
        reglages=reglages,
        creneaux=lire_creneaux(reglages),
    )


@router.get("/presences/moi")
def page_moi(request: Request, db: Session = Depends(get_db)):
    agent = utilisateur_courant(request, db)
    if agent is None:
        raise Redirection("/login")
    if agent.role != "etudiant" or not agent.etudiant_id:
        raise Redirection(maison(agent.role))
    etudiant = db.get(Etudiant, agent.etudiant_id)
    scans = db.scalars(
        select(PresenceScan)
        .where(PresenceScan.etudiant_id == agent.etudiant_id, PresenceScan.statut == "accepte")
        .order_by(PresenceScan.scanne_le.desc())
        .limit(100)
    ).all()
    return render(
        request,
        "presence_moi.html",
        user=agent,
        etudiant=etudiant,
        scans=[{
            "jour": jour_locale(s.scanne_le),
            "heure": heure_locale(s.scanne_le),
            "type": s.type_scan,
            "hors_ligne": s.hors_ligne,
            "ecole": s.ecole,
            "programme": s.programme,
        } for s in scans],
    )


@router.post("/presences/api/scan")
async def api_scan(request: Request, db: Session = Depends(get_db)):
    agent = utilisateur_courant(request, db)
    if agent is None:
        return JSONResponse({"ok": False, "message": "Connectez-vous.", "code": "auth"}, status_code=401)
    if not peut_scanner(agent.role):
        return JSONResponse({"ok": False, "message": "Ce compte ne peut pas pointer.", "code": "role"}, status_code=403)
    corps = await _lire_json(request)
    if not csrf_valide(request, str(corps.get("csrf") or "")):
        return JSONResponse({"ok": False, "message": "Formulaire expiré. Rechargez la page.", "code": "csrf"}, status_code=400)
    try:
        resultat = enregistrer_scan(
            db,
            agent=agent,
            saisie=str(corps.get("code") or ""),
            seance_id=None,
            appareil=str(corps.get("appareil") or request.headers.get("user-agent", ""))[:80],
            ip=request.client.host if request.client else "",
            latitude=_flottant(corps.get("latitude")),
            longitude=_flottant(corps.get("longitude")),
            hors_ligne=False,
            type_scan=str(corps.get("type") or "entree"),
        )
    except Exception:
        db.rollback()
        return JSONResponse(
            {"ok": False, "message": "Erreur interne lors du scan. Réessayez.", "code": "erreur"},
            status_code=500,
        )
    return JSONResponse(resultat, status_code=200 if resultat["ok"] else 409)


@router.post("/presences/api/sync")
async def api_sync(request: Request, db: Session = Depends(get_db)):
    agent = utilisateur_courant(request, db)
    if agent is None:
        return JSONResponse({"ok": False, "message": "Connectez-vous.", "code": "auth"}, status_code=401)
    if not peut_scanner(agent.role):
        return JSONResponse({"ok": False, "message": "Accès refusé.", "code": "role"}, status_code=403)
    corps = await _lire_json(request)
    if not csrf_valide(request, str(corps.get("csrf") or "")):
        return JSONResponse({"ok": False, "message": "Formulaire expiré.", "code": "csrf"}, status_code=400)
    scans = corps.get("scans") if isinstance(corps.get("scans"), list) else []
    try:
        resultats = synchroniser(
            db,
            agent=agent,
            scans=scans[:200],
            ip=request.client.host if request.client else "",
        )
    except Exception:
        db.rollback()
        return JSONResponse(
            {"ok": False, "message": "Erreur interne lors de la synchronisation.", "code": "erreur"},
            status_code=500,
        )
    return JSONResponse({"ok": True, "resultats": resultats})


@router.post("/presences/api/manuel")
async def api_manuel(request: Request, db: Session = Depends(get_db)):
    agent = utilisateur_courant(request, db)
    if agent is None:
        return JSONResponse({"ok": False, "message": "Connectez-vous.", "code": "auth"}, status_code=401)
    corps = await _lire_json(request)
    if not csrf_valide(request, str(corps.get("csrf") or "")):
        return JSONResponse({"ok": False, "message": "Formulaire expiré.", "code": "csrf"}, status_code=400)
    try:
        resultat = ajouter_manuel(
            db,
            agent=agent,
            matricule=str(corps.get("matricule") or ""),
            seance_id=None,
            raison=str(corps.get("raison") or ""),
            type_scan=str(corps.get("type") or "entree"),
        )
    except Exception:
        db.rollback()
        return JSONResponse(
            {"ok": False, "message": "Erreur interne lors de la saisie manuelle.", "code": "erreur"},
            status_code=500,
        )
    return JSONResponse(resultat, status_code=200 if resultat["ok"] else 409)


@router.post("/presences/api/reglages")
async def api_reglages(request: Request, db: Session = Depends(get_db)):
    agent = utilisateur_courant(request, db)
    if agent is None:
        return JSONResponse({"ok": False, "message": "Connectez-vous.", "code": "auth"}, status_code=401)
    if agent.role not in ROLES_REGLAGES:
        return JSONResponse({"ok": False, "message": "Accès refusé.", "code": "role"}, status_code=403)
    corps = await _lire_json(request)
    if not csrf_valide(request, str(corps.get("csrf") or "")):
        return JSONResponse({"ok": False, "message": "Formulaire expiré.", "code": "csrf"}, status_code=400)
    reglages = lire_reglages(db)
    try:
        reglages.creneaux_json = normaliser_creneaux(corps.get("creneaux"))
    except ValueError as err:
        return JSONResponse({"ok": False, "message": str(err)}, status_code=400)
    reglages.delai_minutes = max(1, min(240, int(corps.get("delai_minutes") or 60)))
    reglages.marge_avant_minutes = max(0, min(60, int(corps.get("marge_avant_minutes") or 15)))
    reglages.retard_minutes = max(0, min(60, int(corps.get("retard_minutes") or 10)))
    reglages.seuil_taux = max(1, min(100, int(corps.get("seuil_taux") or 75)))
    reglages.geoloc_active = bool(corps.get("geoloc_active"))
    if corps.get("campus_latitude") not in (None, ""):
        reglages.campus_latitude = float(corps["campus_latitude"])
    if corps.get("campus_longitude") not in (None, ""):
        reglages.campus_longitude = float(corps["campus_longitude"])
    reglages.campus_rayon_m = max(20, min(5000, int(corps.get("campus_rayon_m") or 300)))
    db.commit()
    return {"ok": True, "creneaux": lire_creneaux(reglages)}


@router.get("/presences/rapports.pdf")
def telecharger_pdf(
    request: Request,
    ecole: str = "",
    classe: str = "",
    niveau: str = "",
    tri: str = "quand",
    ordre: str = "desc",
    du: str = "",
    au: str = "",
    db: Session = Depends(get_db),
):
    agent = utilisateur_courant(request, db)
    if agent is None or (agent.role not in ROLES_RAPPORT and agent.role not in ROLES_SCAN):
        raise Redirection("/login")
    donnees = construire(
        db, agent,
        ecole=ecole or classe, niveau=niveau,
        tri=tri if tri in {"quand", "ecole", "niveau"} else "quand",
        ordre=ordre if ordre in {"asc", "desc"} else "desc",
        du=_date(du), au=_date(au), paginer=False,
    )
    return Response(
        pdf_rapport(donnees),
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="presences.pdf"'},
    )


@router.get("/presences/rapports.xlsx")
def telecharger_xlsx(
    request: Request,
    ecole: str = "",
    classe: str = "",
    niveau: str = "",
    tri: str = "quand",
    ordre: str = "desc",
    du: str = "",
    au: str = "",
    db: Session = Depends(get_db),
):
    agent = utilisateur_courant(request, db)
    if agent is None or (agent.role not in ROLES_RAPPORT and agent.role not in ROLES_SCAN):
        raise Redirection("/login")
    donnees = construire(
        db, agent,
        ecole=ecole or classe, niveau=niveau,
        tri=tri if tri in {"quand", "ecole", "niveau"} else "quand",
        ordre=ordre if ordre in {"asc", "desc"} else "desc",
        du=_date(du), au=_date(au), paginer=False,
    )
    return Response(
        xlsx_rapport(donnees),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="presences.xlsx"'},
    )


async def _lire_json(request: Request) -> dict:
    try:
        corps = await request.json()
        return corps if isinstance(corps, dict) else {}
    except Exception:
        return {}


def _date(valeur: str):
    if not valeur:
        return None
    try:
        return date.fromisoformat(valeur)
    except ValueError:
        return None


def _entier(valeur):
    try:
        return int(valeur) if valeur not in (None, "") else None
    except (TypeError, ValueError):
        return None


def _flottant(valeur):
    try:
        return float(valeur) if valeur not in (None, "") else None
    except (TypeError, ValueError):
        return None
