"""Pages et API des présences par QR du badge."""

from __future__ import annotations

from datetime import date, datetime, time

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.deps import Redirection, get_db, maison, utilisateur_courant
from app.models import Etudiant, Utilisateur
from app.presence.models import PresenceCours, PresenceScan, PresenceSeance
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
    lire_reglages,
    ouvrir_seance,
    peut_scanner,
    synchroniser,
)
from app.ui import csrf_valide, render

router = APIRouter()


def _seances_du_jour(db: Session, agent: Utilisateur) -> list[PresenceSeance]:
    aujourdhui = datetime.now(FUSEAU).date()
    requete = (
        select(PresenceSeance)
        .where(PresenceSeance.jour == aujourdhui)
        .order_by(PresenceSeance.debut)
    )
    if agent.role == "professeur":
        requete = requete.where(PresenceSeance.professeur_id == agent.id)
    return list(db.scalars(requete).all())


def _libelle_seance(db: Session, seance: PresenceSeance) -> str:
    cours = db.get(PresenceCours, seance.cours_id)
    nom = cours.nom if cours else "Séance"
    salle = f" · {seance.salle}" if seance.salle else ""
    return f"{nom}{salle} · {seance.debut.strftime('%H:%M')}–{seance.fin.strftime('%H:%M')}"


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
    seances = _seances_du_jour(db, agent)
    cours = db.scalars(select(PresenceCours).order_by(PresenceCours.nom)).all()
    reglages = lire_reglages(db)
    return render(
        request,
        "presence_scanner.html",
        user=agent,
        seances=[{"id": s.id, "libelle": _libelle_seance(db, s)} for s in seances],
        cours=cours,
        reglages=reglages,
        aujourdhui=datetime.now(FUSEAU).date().isoformat(),
    )


@router.get("/presences/rapports")
def page_rapports(
    request: Request,
    seance_id: int | None = None,
    cours_id: int | None = None,
    classe: str = "",
    du: str = "",
    au: str = "",
    db: Session = Depends(get_db),
):
    agent = utilisateur_courant(request, db)
    if agent is None:
        raise Redirection("/login")
    if agent.role not in ROLES_RAPPORT and agent.role not in ROLES_SCAN:
        raise Redirection(maison(agent.role))
    filtres = {
        "seance_id": seance_id,
        "cours_id": cours_id or None,
        "classe": classe,
        "du": _date(du),
        "au": _date(au),
    }
    donnees = construire(db, agent, **filtres)
    cours = db.scalars(select(PresenceCours).order_by(PresenceCours.nom)).all()
    return render(
        request,
        "presence_rapports.html",
        user=agent,
        donnees=donnees,
        cours=cours,
        filtres={"seance_id": seance_id or "", "cours_id": cours_id or "", "classe": classe, "du": du, "au": au},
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
    return render(request, "presence_reglages.html", user=agent, reglages=lire_reglages(db))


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
    donnees = construire(db, type("A", (), {"role": "admin", "id": 0})(), classe=etudiant.filiere if etudiant else "")
    taux = next((t for t in donnees["taux"] if t["matricule"] == (etudiant.matricule if etudiant else "")), None)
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
        } for s in scans],
        taux=taux,
        seuil=donnees["seuil"],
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
    resultat = enregistrer_scan(
        db,
        agent=agent,
        saisie=str(corps.get("code") or ""),
        seance_id=_entier(corps.get("seance_id")),
        appareil=str(corps.get("appareil") or request.headers.get("user-agent", ""))[:80],
        ip=request.client.host if request.client else "",
        latitude=_flottant(corps.get("latitude")),
        longitude=_flottant(corps.get("longitude")),
        hors_ligne=False,
        type_scan=str(corps.get("type") or "entree"),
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
    resultats = synchroniser(
        db,
        agent=agent,
        scans=scans[:200],
        ip=request.client.host if request.client else "",
    )
    return {"ok": True, "resultats": resultats}


@router.post("/presences/api/seance")
async def api_seance(request: Request, db: Session = Depends(get_db)):
    agent = utilisateur_courant(request, db)
    if agent is None:
        return JSONResponse({"ok": False, "message": "Connectez-vous.", "code": "auth"}, status_code=401)
    corps = await _lire_json(request)
    if not csrf_valide(request, str(corps.get("csrf") or "")):
        return JSONResponse({"ok": False, "message": "Formulaire expiré.", "code": "csrf"}, status_code=400)
    try:
        seance = ouvrir_seance(
            db,
            agent=agent,
            nom=str(corps.get("nom") or ""),
            classe=str(corps.get("classe") or ""),
            salle=str(corps.get("salle") or ""),
            jour=_date(str(corps.get("jour") or "")) or datetime.now(FUSEAU).date(),
            debut=_heure(str(corps.get("debut") or "08:00")),
            fin=_heure(str(corps.get("fin") or "10:00")),
        )
    except PermissionError as exc:
        return JSONResponse({"ok": False, "message": str(exc), "code": "role"}, status_code=403)
    except ValueError as exc:
        return JSONResponse({"ok": False, "message": str(exc), "code": "valeur"}, status_code=400)
    return {"ok": True, "seance_id": seance.id, "libelle": _libelle_seance(db, seance)}


@router.post("/presences/api/manuel")
async def api_manuel(request: Request, db: Session = Depends(get_db)):
    agent = utilisateur_courant(request, db)
    if agent is None:
        return JSONResponse({"ok": False, "message": "Connectez-vous.", "code": "auth"}, status_code=401)
    corps = await _lire_json(request)
    if not csrf_valide(request, str(corps.get("csrf") or "")):
        return JSONResponse({"ok": False, "message": "Formulaire expiré.", "code": "csrf"}, status_code=400)
    resultat = ajouter_manuel(
        db,
        agent=agent,
        matricule=str(corps.get("matricule") or ""),
        seance_id=int(corps.get("seance_id") or 0),
        raison=str(corps.get("raison") or ""),
        type_scan=str(corps.get("type") or "entree"),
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
    return {"ok": True}


@router.get("/presences/rapports.pdf")
def telecharger_pdf(
    request: Request,
    seance_id: int | None = None,
    cours_id: int | None = None,
    classe: str = "",
    du: str = "",
    au: str = "",
    db: Session = Depends(get_db),
):
    agent = utilisateur_courant(request, db)
    if agent is None or (agent.role not in ROLES_RAPPORT and agent.role not in ROLES_SCAN):
        raise Redirection("/login")
    donnees = construire(db, agent, seance_id=seance_id, cours_id=cours_id or None, classe=classe, du=_date(du), au=_date(au))
    return Response(
        pdf_rapport(donnees),
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="presences.pdf"'},
    )


@router.get("/presences/rapports.xlsx")
def telecharger_xlsx(
    request: Request,
    seance_id: int | None = None,
    cours_id: int | None = None,
    classe: str = "",
    du: str = "",
    au: str = "",
    db: Session = Depends(get_db),
):
    agent = utilisateur_courant(request, db)
    if agent is None or (agent.role not in ROLES_RAPPORT and agent.role not in ROLES_SCAN):
        raise Redirection("/login")
    donnees = construire(db, agent, seance_id=seance_id, cours_id=cours_id or None, classe=classe, du=_date(du), au=_date(au))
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


def _heure(valeur: str) -> time:
    try:
        return time.fromisoformat(valeur)
    except ValueError:
        return time(8, 0)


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
