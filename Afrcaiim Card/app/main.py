"""Application des cartes étudiantes AFRICAIIM."""

import logging
import threading
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.middleware.sessions import SessionMiddleware

from app.config import ROOT, base_url, charger_config, secret_session
from app.deps import Redirection
from app.routes.admin_routes import router as admin_router
from app.cuisine.routes import router as cuisine_router
from app.routes.cantine_routes import router as cantine_router
from app.routes.auth_routes import router as auth_router
from app.routes.espace_routes import router as espace_router
from app.routes.inscription_routes import router as inscription_router
from app.routes.menu_routes import router as menu_router
from app.routes.personnel_routes import router as personnel_router
from app.routes.public_routes import router as public_router
from app.routes.relais_routes import router as relais_router
from app.routes.securite_routes import router as securite_router
from app.routes.studio_routes import router as studio_router
from app.presence.routes import router as presence_router
from app.seed import initialiser, verifier_base

_PAGE_404 = """<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><title>Page introuvable</title></head>
<body style="font-family:Georgia,serif;background:#F4F1EA;color:#004C22;padding:3rem">
<h1>Page introuvable</h1>
<p><a href="/login">Retour à la connexion</a></p>
</body></html>"""


_ARRET_SYNCHRO = threading.Event()
_journal = logging.getLogger(__name__)


def _boucle_universite() -> None:
    """Rappel l'API Université toutes les dix minutes, sans attendre un clic atelier."""
    from app.database import SessionLocal
    from app.services.universite_api import api_configuree, completer_photos, synchro_etudiants

    delai = 8
    while not _ARRET_SYNCHRO.wait(delai):
        delai = 600
        if not api_configuree():
            continue
        try:
            with SessionLocal() as db:
                bilan = synchro_etudiants(db, retirer=False)
            completer_photos(bilan.pop("photos_a_prendre", []) or [], None)
        except Exception as exc:
            _journal.warning("Synchro Université automatique : %s", exc)


@asynccontextmanager
async def duree_de_vie(_app: FastAPI):
    verifier_base()
    initialiser()
    _ARRET_SYNCHRO.clear()
    threading.Thread(target=_boucle_universite, name="synchro-universite", daemon=True).start()
    yield
    _ARRET_SYNCHRO.set()


app = FastAPI(title="AFRICAIIM Cartes", docs_url=None, redoc_url=None, openapi_url=None, lifespan=duree_de_vie)
app.add_middleware(
    SessionMiddleware,
    secret_key=secret_session(),
    session_cookie="africard",
    same_site="lax",
    https_only=base_url().startswith("https://"),
    max_age=8 * 3600,
)

app.include_router(auth_router)
app.include_router(cantine_router)
app.include_router(cuisine_router)
app.include_router(menu_router)
app.include_router(studio_router)
app.include_router(admin_router)
app.include_router(personnel_router)
app.include_router(espace_router)
app.include_router(public_router)
app.include_router(securite_router)
app.include_router(presence_router)
app.include_router(inscription_router)
app.include_router(relais_router)
app.mount("/static", StaticFiles(directory=str(ROOT / "static")), name="static")
app.mount("/fonts", StaticFiles(directory=str(ROOT / "fonts")), name="fonts")


@app.middleware("http")
async def entetes_securite(request, suite):
    reponse = await suite(request)
    reponse.headers["X-Content-Type-Options"] = "nosniff"
    reponse.headers["X-Frame-Options"] = "DENY"
    reponse.headers["Referrer-Policy"] = "same-origin"
    reponse.headers["X-Robots-Tag"] = "noindex, nofollow"
    return reponse


@app.exception_handler(Redirection)
async def rediriger(_request, exc: Redirection):
    return RedirectResponse(exc.url, status_code=303)


@app.exception_handler(404)
async def page_absente(request, _exc):
    chemin = request.url.path or ""
    if "/api/" in chemin or chemin.endswith(".json"):
        from fastapi.responses import JSONResponse
        return JSONResponse({"ok": False, "message": "Ressource introuvable.", "code": "absent"}, status_code=404)
    return HTMLResponse(_PAGE_404, status_code=404)


@app.get("/theme.css")
def theme():
    couleurs = charger_config()["couleurs"]
    css = (
        ":root{"
        f"--vert:{couleurs['vert']};"
        f"--or:{couleurs['or']};"
        f"--gris:{couleurs['gris']};"
        f"--gris-clair:{couleurs['gris_clair']};"
        f"--creme:{couleurs['creme']};"
        f"--blanc:{couleurs['blanc']};"
        "}"
    )
    return Response(css, media_type="text/css")
