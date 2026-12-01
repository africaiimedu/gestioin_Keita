"""Présences : anti-doublon, hors séance, QR invalide, hors-ligne."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time, timedelta, timezone
from types import SimpleNamespace

from sqlalchemy import delete, select

from app.database import Base, SessionLocal, engine
from app.models import Carte, Etudiant, Utilisateur
from app.presence import models as presence_models  # noqa: F401
from app.presence.models import (
    PresenceCorrection,
    PresenceCours,
    PresenceReglages,
    PresenceScan,
    PresenceSeance,
    PresenceVerrou,
)
from app.presence.service import enregistrer_scan, jeton_depuis_scan, synchroniser
from app.security import hash_mot_de_passe
from app.seed import _colonnes_cantine, _colonnes_presence


_MATRICULE = "UA26PR0001"
_JETON = "presence-test-jeton-secret-001"
_AGENT = "test.presence.agent"


def _nettoyer() -> None:
    Base.metadata.create_all(bind=engine)
    _colonnes_cantine()
    _colonnes_presence()
    with SessionLocal() as db:
        etudiant = db.scalar(select(Etudiant).where(Etudiant.matricule == _MATRICULE))
        if etudiant:
            scans = db.scalars(select(PresenceScan.id).where(PresenceScan.etudiant_id == etudiant.id)).all()
            if scans:
                db.execute(delete(PresenceCorrection).where(PresenceCorrection.scan_id.in_(scans)))
            db.execute(delete(PresenceScan).where(PresenceScan.etudiant_id == etudiant.id))
            db.execute(delete(PresenceVerrou).where(PresenceVerrou.etudiant_id == etudiant.id))
            db.execute(delete(Carte).where(Carte.etudiant_id == etudiant.id))
            db.execute(delete(Utilisateur).where(Utilisateur.etudiant_id == etudiant.id))
            db.execute(delete(Etudiant).where(Etudiant.id == etudiant.id))
        agent = db.scalar(select(Utilisateur).where(Utilisateur.identifiant == _AGENT))
        if agent:
            seance_ids = list(db.scalars(select(PresenceSeance.id).where(PresenceSeance.professeur_id == agent.id)).all())
            cours_ids = list(db.scalars(select(PresenceCours.id).where(PresenceCours.professeur_id == agent.id)).all())
            scan_ids = list(db.scalars(select(PresenceScan.id).where(PresenceScan.agent_id == agent.id)).all())
            if scan_ids:
                db.execute(delete(PresenceCorrection).where(PresenceCorrection.scan_id.in_(scan_ids)))
            db.execute(delete(PresenceScan).where(PresenceScan.agent_id == agent.id))
            if seance_ids:
                db.execute(delete(PresenceScan).where(PresenceScan.seance_id.in_(seance_ids)))
                db.execute(delete(PresenceSeance).where(PresenceSeance.id.in_(seance_ids)))
            if cours_ids:
                autres = list(db.scalars(select(PresenceSeance.id).where(PresenceSeance.cours_id.in_(cours_ids))).all())
                if autres:
                    db.execute(delete(PresenceScan).where(PresenceScan.seance_id.in_(autres)))
                    db.execute(delete(PresenceSeance).where(PresenceSeance.id.in_(autres)))
                db.execute(delete(PresenceCours).where(PresenceCours.id.in_(cours_ids)))
            db.execute(delete(Utilisateur).where(Utilisateur.id == agent.id))
        auto = list(db.scalars(select(PresenceCours.id).where(PresenceCours.nom == "Présence du jour")).all())
        if auto:
            seances = list(db.scalars(select(PresenceSeance.id).where(PresenceSeance.cours_id.in_(auto))).all())
            if seances:
                db.execute(delete(PresenceScan).where(PresenceScan.seance_id.in_(seances)))
                db.execute(delete(PresenceSeance).where(PresenceSeance.id.in_(seances)))
            db.execute(delete(PresenceCours).where(PresenceCours.id.in_(auto)))
        db.commit()


def _preparer():
    _nettoyer()
    with SessionLocal() as db:
        reglages = db.get(PresenceReglages, 1)
        if reglages is None:
            reglages = PresenceReglages(id=1)
            db.add(reglages)
        reglages.delai_minutes = 60
        reglages.marge_avant_minutes = 15
        reglages.retard_minutes = 10
        reglages.geoloc_active = False
        etudiant = Etudiant(
            prenom="Awa",
            nom="Camara",
            matricule=_MATRICULE,
            filiere="AFRICAIIM Tech",
            programme="CPI — Cycle préparatoire intégré",
            niveau="CPI 1",
            annee_academique="2026-2027",
            date_validite=date(2027, 8, 31),
            email="awa.presence@example.com",
        )
        db.add(etudiant)
        db.flush()
        carte = Carte(
            etudiant_id=etudiant.id,
            jeton=_JETON,
            statut="active",
            date_emission=date.today(),
            date_validite=date(2027, 8, 31),
            numero_edition=1,
        )
        db.add(carte)
        agent = Utilisateur(
            identifiant=_AGENT,
            mot_de_passe_hash=hash_mot_de_passe("Africaiim-Presence-2026"),
            role="admin",
            actif=True,
            peut_valider_qr=True,
            doit_changer_mot_de_passe=False,
        )
        db.add(agent)
        db.flush()
        cours = PresenceCours(nom="Algèbre", classe="AFRICAIIM Tech", professeur_id=agent.id)
        db.add(cours)
        db.flush()
        debut = datetime.now(timezone.utc).astimezone().replace(hour=8, minute=0, second=0, microsecond=0)
        # séance large autour de « maintenant » pour les tests d'heure injectée
        seance = PresenceSeance(
            cours_id=cours.id,
            salle="A12",
            jour=debut.date(),
            debut=time(0, 0),
            fin=time(23, 59),
            professeur_id=agent.id,
        )
        db.add(seance)
        db.commit()
        return etudiant.id, agent.id, seance.id, carte.jeton


def test_jeton_lu_depuis_le_qr_du_badge():
    assert jeton_depuis_scan(f"https://cartes.example/id/{_JETON}") == _JETON
    assert jeton_depuis_scan(_JETON) == _JETON
    assert jeton_depuis_scan("pas un badge") == ""


def test_doublon_59_min_refuse_61_min_accepte():
    _etudiant_id, agent_id, _seance_id, jeton = _preparer()
    # Créneau matin : avant 8h35 (Conakry = UTC)
    t0 = datetime(2026, 11, 30, 7, 30, tzinfo=timezone.utc)
    with SessionLocal() as db:
        agent = db.get(Utilisateur, agent_id)
        premier = enregistrer_scan(
            db, agent=agent, saisie=jeton, seance_id=None, appareil="test", ip="127.0.0.1",
            horloge=lambda: t0, limiter=False,
        )
        assert premier["ok"] is True
        assert premier["matricule"] == _MATRICULE
        assert premier["ecole"]
        assert premier["programme"]
        scan = db.get(PresenceScan, premier["scan_id"])
        assert scan.nom and scan.matricule == _MATRICULE and scan.ecole and scan.programme
        refuse = enregistrer_scan(
            db, agent=agent, saisie=jeton, seance_id=None, appareil="test", ip="127.0.0.1",
            horloge=lambda: t0 + timedelta(minutes=59), limiter=False,
        )
        assert refuse["ok"] is False
        assert refuse["code"] == "doublon"
        assert "Déjà enregistré à" in refuse["message"]
        ok = enregistrer_scan(
            db, agent=agent, saisie=jeton, seance_id=None, appareil="test", ip="127.0.0.1",
            horloge=lambda: t0 + timedelta(minutes=61), limiter=False,
        )
        assert ok["ok"] is True
        refuses = db.scalars(select(PresenceScan).where(PresenceScan.statut == "refuse")).all()
        assert any(s.motif_refus.startswith("Déjà enregistré") for s in refuses)


def test_deux_scans_simultanes_un_seul_accepte():
    etudiant_id, agent_id, _seance_id, jeton = _preparer()
    t0 = datetime(2026, 11, 30, 8, 10, tzinfo=timezone.utc)

    def coup(_):
        with SessionLocal() as db:
            agent = db.get(Utilisateur, agent_id)
            return enregistrer_scan(
                db, agent=agent, saisie=jeton, seance_id=None, appareil="race", ip="127.0.0.1",
                horloge=lambda: t0, limiter=False,
            )

    with ThreadPoolExecutor(max_workers=2) as pool:
        resultats = list(pool.map(coup, range(2)))
    assert sum(1 for r in resultats if r["ok"]) == 1
    assert sum(1 for r in resultats if not r["ok"]) == 1
    with SessionLocal() as db:
        acceptes = db.scalars(
            select(PresenceScan).where(
                PresenceScan.etudiant_id == etudiant_id,
                PresenceScan.statut == "accepte",
                PresenceScan.scanne_le == t0,
            )
        ).all()
        assert len(acceptes) == 1


def test_qr_falsifie_et_hors_seance_et_inactif():
    _etudiant_id, agent_id, _seance_id, jeton = _preparer()
    t0 = datetime(2026, 11, 30, 12, 30, tzinfo=timezone.utc)
    with SessionLocal() as db:
        agent = db.get(Utilisateur, agent_id)
        faux = enregistrer_scan(
            db, agent=agent, saisie="jeton-invente-qui-nexiste-pas", seance_id=None,
            appareil="test", ip="127.0.0.1", horloge=lambda: t0, limiter=False,
        )
        assert faux["ok"] is False and faux["code"] == "qr_invalide"

        # Hors des 3 créneaux (avant 8h35 / 13h05 / 17h30)
        hors = enregistrer_scan(
            db, agent=agent, saisie=jeton, seance_id=None, appareil="test", ip="127.0.0.1",
            horloge=lambda: datetime(2026, 11, 30, 10, 0, tzinfo=timezone.utc), limiter=False,
        )
        assert hors["ok"] is False and hors["code"] == "hors_seance"
        assert "8:35" in hors["message"] or "08:35" in hors["message"] or "avant" in hors["message"]

        carte = db.scalar(select(Carte).where(Carte.jeton == jeton))
        carte.statut = "suspendue"
        db.commit()
        inactif = enregistrer_scan(
            db, agent=agent, saisie=jeton, seance_id=None, appareil="test", ip="127.0.0.1",
            horloge=lambda: datetime(2026, 11, 30, 8, 10, tzinfo=timezone.utc), limiter=False,
        )
        assert inactif["ok"] is False and inactif["code"] == "inactif"


def test_synchro_hors_ligne_respecte_l_ordre_anti_doublon():
    _etudiant_id, agent_id, _seance_id, jeton = _preparer()
    # Créneau retour de pause : avant 13h05
    t0 = datetime(2026, 11, 30, 12, 20, tzinfo=timezone.utc)
    with SessionLocal() as db:
        agent = db.get(Utilisateur, agent_id)
        # volontairement dans le désordre : le plus récent d'abord dans la liste
        resultats = synchroniser(
            db,
            agent=agent,
            scans=[
                {"code": jeton, "heure": (t0 + timedelta(minutes=10)).isoformat(), "appareil": "off"},
                {"code": jeton, "heure": t0.isoformat(), "appareil": "off"},
            ],
            ip="127.0.0.1",
            horloge=lambda: t0 + timedelta(minutes=30),
        )
        assert resultats[0]["ok"] is True  # après tri : t0
        assert resultats[1]["ok"] is False and resultats[1]["code"] == "doublon"
        hors = db.scalars(select(PresenceScan).where(PresenceScan.hors_ligne.is_(True))).all()
        assert len(hors) >= 2
        assert any(s.matricule == _MATRICULE and s.ecole for s in hors if s.statut == "accepte")
