"""Premier démarrage : compte administrateur."""

from __future__ import annotations

from sqlalchemy import func, select, text

from app.config import env
from app.database import Base, SessionLocal, engine
from app.models import Etudiant, Utilisateur, maintenant
from app.security import hash_mot_de_passe


def verifier_base() -> None:
    try:
        with engine.connect() as connexion:
            connexion.execute(text("SELECT 1"))
    except Exception as exc:
        raise RuntimeError(
            "PostgreSQL ne répond pas. Ouvrez Docker Desktop, puis dans ce dossier "
            "lancez : docker compose up -d\n"
            f"Détail technique : {exc}"
        ) from exc


def initialiser() -> None:
    from app.cuisine import models as _cuisine_models  # noqa: F401 — tables cuisine_*
    from app.presence import models as _presence_models  # noqa: F401 — tables presence_*

    Base.metadata.create_all(bind=engine)
    _colonnes_cantine()
    _colonnes_presence()
    from app.services.pdf_carte import assurer_modele_vivant

    assurer_modele_vivant("modele.json")
    assurer_modele_vivant("modele_personnel.json")
    with SessionLocal() as db:
        _assurer_admin(db)
        _assurer_cuisiniere(db)
        _assurer_exemple(db)
        _assurer_cantine_exemple(db)
        _assurer_menu(db)
        _retirer_ecoles_hors_liste(db)
        _assurer_comptes_atelier(db)
        from app.cuisine.seed import assurer_demo
        assurer_demo(db)


def _colonnes_cantine() -> None:
    with engine.begin() as connexion:
        connexion.execute(text("ALTER TABLE etudiants ADD COLUMN IF NOT EXISTS email VARCHAR(120) DEFAULT ''"))
        connexion.execute(
            text("ALTER TABLE etudiants ADD COLUMN IF NOT EXISTS solde_cantine INTEGER NOT NULL DEFAULT 0")
        )
        connexion.execute(text("ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS peut_valider_qr BOOLEAN"))
        connexion.execute(
            text(
                "UPDATE utilisateurs SET peut_valider_qr = TRUE "
                "WHERE peut_valider_qr IS NULL AND role IN ('cuisiniere', 'securite')"
            )
        )
        connexion.execute(text("UPDATE utilisateurs SET peut_valider_qr = FALSE WHERE peut_valider_qr IS NULL"))
        connexion.execute(text("ALTER TABLE utilisateurs ALTER COLUMN peut_valider_qr SET DEFAULT FALSE"))
        connexion.execute(text("ALTER TABLE utilisateurs ALTER COLUMN peut_valider_qr SET NOT NULL"))
        connexion.execute(text("ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS pin_cantine_hash VARCHAR(255)"))
        connexion.execute(text("ALTER TABLE plats ADD COLUMN IF NOT EXISTS photo_chemin VARCHAR(120)"))
        connexion.execute(text("ALTER TABLE plats ADD COLUMN IF NOT EXISTS prix_sans_solde INTEGER"))
        connexion.execute(
            text("ALTER TABLE commandes_cantine ADD COLUMN IF NOT EXISTS mode_paiement VARCHAR(20) NOT NULL DEFAULT 'solde'")
        )
        connexion.execute(
            text("ALTER TABLE etudiants ADD COLUMN IF NOT EXISTS sexe VARCHAR(1) NOT NULL DEFAULT 'M'")
        )
        connexion.execute(
            text("ALTER TABLE etudiants ADD COLUMN IF NOT EXISTS programme VARCHAR(200) NOT NULL DEFAULT ''")
        )
        connexion.execute(
            text("ALTER TABLE etudiants ADD COLUMN IF NOT EXISTS niveau VARCHAR(40) NOT NULL DEFAULT ''")
        )
        connexion.execute(text("ALTER TABLE travaux_impression ADD COLUMN IF NOT EXISTS personnel_id INTEGER"))
        connexion.execute(text("ALTER TABLE travaux_impression ADD COLUMN IF NOT EXISTS badge_id INTEGER"))
        connexion.execute(text("ALTER TABLE commandes_cantine ALTER COLUMN etudiant_id DROP NOT NULL"))
        connexion.execute(text("ALTER TABLE commandes_cantine ADD COLUMN IF NOT EXISTS utilisateur_id INTEGER"))
        connexion.execute(
            text("ALTER TABLE commandes_cantine ADD COLUMN IF NOT EXISTS nom_client VARCHAR(170) NOT NULL DEFAULT ''")
        )
        connexion.execute(
            text("ALTER TABLE etudiants ADD COLUMN IF NOT EXISTS abonne_cantine BOOLEAN NOT NULL DEFAULT FALSE")
        )
        connexion.execute(
            text("ALTER TABLE etudiants ADD COLUMN IF NOT EXISTS abonnement_mois INTEGER NOT NULL DEFAULT 0")
        )
        connexion.execute(text("ALTER TABLE etudiants ADD COLUMN IF NOT EXISTS abonnement_fin DATE"))
        connexion.execute(
            text("ALTER TABLE etudiants ADD COLUMN IF NOT EXISTS abonnement_montant INTEGER NOT NULL DEFAULT 0")
        )
        connexion.execute(
            text("ALTER TABLE personnels ADD COLUMN IF NOT EXISTS solde_cantine INTEGER NOT NULL DEFAULT 0")
        )
        connexion.execute(
            text("ALTER TABLE personnels ADD COLUMN IF NOT EXISTS abonne_cantine BOOLEAN NOT NULL DEFAULT FALSE")
        )
        connexion.execute(
            text("ALTER TABLE personnels ADD COLUMN IF NOT EXISTS abonnement_mois INTEGER NOT NULL DEFAULT 0")
        )
        connexion.execute(text("ALTER TABLE personnels ADD COLUMN IF NOT EXISTS abonnement_fin DATE"))
        connexion.execute(
            text("ALTER TABLE personnels ADD COLUMN IF NOT EXISTS abonnement_montant INTEGER NOT NULL DEFAULT 0")
        )
        connexion.execute(text("ALTER TABLE recus_cantine ADD COLUMN IF NOT EXISTS personnel_id INTEGER"))
        connexion.execute(
            text(
                "UPDATE etudiants SET abonnement_montant = abonnement_mois * 600000 "
                "WHERE abonne_cantine IS TRUE AND abonnement_mois > 0 AND abonnement_montant = 0"
            )
        )
        connexion.execute(
            text(
                "CREATE TABLE IF NOT EXISTS taches_cartes ("
                "nom VARCHAR(80) PRIMARY KEY, "
                "faite_le TIMESTAMPTZ NOT NULL)"
            )
        )


def _colonnes_presence() -> None:
    with engine.begin() as connexion:
        for colonne, type_sql in (
            ("nom", "VARCHAR(170) NOT NULL DEFAULT ''"),
            ("matricule", "VARCHAR(40) NOT NULL DEFAULT ''"),
            ("ecole", "VARCHAR(150) NOT NULL DEFAULT ''"),
            ("programme", "VARCHAR(200) NOT NULL DEFAULT ''"),
            ("niveau", "VARCHAR(40) NOT NULL DEFAULT ''"),
        ):
            connexion.execute(text(f"ALTER TABLE presence_scans ADD COLUMN IF NOT EXISTS {colonne} {type_sql}"))
        connexion.execute(text("CREATE INDEX IF NOT EXISTS ix_presence_scans_matricule ON presence_scans (matricule)"))
        connexion.execute(text(
            "ALTER TABLE presence_reglages ADD COLUMN IF NOT EXISTS creneaux_json TEXT NOT NULL DEFAULT ''"
        ))


def _assurer_cantine_exemple(db) -> None:
    etudiant = db.scalar(select(Etudiant).where(Etudiant.matricule == "AIIM-2026-0142"))
    if etudiant is None:
        return
    if (etudiant.email or "") in ("", "amina.diop@africaiim.edu.gn"):
        etudiant.email = "jtoupou@univ-africaiim.com"
    if etudiant.email and etudiant.solde_cantine:
        db.commit()
        return
    if not etudiant.solde_cantine:
        etudiant.solde_cantine = 50000
    db.commit()


def _assurer_admin(db) -> None:
    identifiant = env("ADMIN_IDENTIFIANT", "africaiim").strip().lower()
    existe = db.scalar(
        select(Utilisateur).where(func.lower(Utilisateur.identifiant) == identifiant)
    )
    if existe is None:
        mot_de_passe = env("ADMIN_MOT_DE_PASSE")
        if len(mot_de_passe) < 10:
            raise RuntimeError("ADMIN_MOT_DE_PASSE doit contenir au moins 10 caractères dans le fichier .env.")
        db.add(
            Utilisateur(
                identifiant=identifiant,
                mot_de_passe_hash=hash_mot_de_passe(mot_de_passe),
                role="admin",
                actif=True,
                doit_changer_mot_de_passe=False,
                cree_le=maintenant(),
            )
        )
    elif existe.role != "admin":
        existe.role = "admin"
        existe.actif = True
    ancien = db.scalar(
        select(Utilisateur).where(func.lower(Utilisateur.identifiant) == "scolarite")
    )
    if ancien is not None and ancien.identifiant != identifiant and ancien.role == "admin":
        ancien.role = "scolarite"
    db.commit()


def _assurer_cuisiniere(db) -> None:
    identifiant = env("CUISINIERE_IDENTIFIANT", "cuisiniere").lower()
    existe = db.scalar(
        select(Utilisateur).where(func.lower(Utilisateur.identifiant) == identifiant)
    )
    if existe:
        return
    mot_de_passe = env("CUISINIERE_MOT_DE_PASSE")
    if len(mot_de_passe) < 10:
        raise RuntimeError(
            "CUISINIERE_MOT_DE_PASSE doit contenir au moins 10 caractères dans le fichier .env."
        )
    db.add(
        Utilisateur(
            identifiant=identifiant,
            mot_de_passe_hash=hash_mot_de_passe(mot_de_passe),
            role="cuisiniere",
            actif=True,
            doit_changer_mot_de_passe=True,
            cree_le=maintenant(),
        )
    )
    db.commit()


def _assurer_menu(db) -> None:
    from secrets import token_urlsafe

    from app.models import PointCantine

    if db.scalar(select(PointCantine).limit(1)) is None:
        db.add(PointCantine(nom="Cantine principale", jeton=token_urlsafe(24), actif=True))
        db.commit()
    from app.services.menu_officiel import appliquer_menu_diima

    appliquer_menu_diima(db, retirer_anciens=False)


def _assurer_comptes_atelier(db) -> None:
    """Les fiches déjà dans l'atelier ont un compte matricule + mot de passe de départ."""
    from app.services.comptes import assurer_compte_etudiant

    for etudiant in db.scalars(select(Etudiant)).all():
        try:
            assurer_compte_etudiant(db, etudiant)
        except ValueError:
            continue
    db.commit()


def _assurer_exemple(db) -> None:
    """Les étudiants arrivent par le site, avec une école de la liste officielle."""
    return


def _retirer_ecoles_hors_liste(db) -> None:
    from sqlalchemy import delete

    from app.config import ROOT
    from app.models import Carte, CommandeCantine, Journal, LigneCommande, MouvementCantine, Utilisateur
    from app.services.ecoles import ECOLES, annee_academique_courante
    from app.services.import_etudiants import validite_par_defaut
    from app.services.recus import detacher_fiche

    annee = annee_academique_courante()
    fin = validite_par_defaut(annee)
    for etudiant in list(db.scalars(select(Etudiant)).all()):
        if etudiant.filiere not in ECOLES:
            if etudiant.photo_chemin:
                chemin = (ROOT / etudiant.photo_chemin).resolve()
                if ROOT.resolve() in chemin.parents or chemin.parent == ROOT.resolve():
                    chemin.unlink(missing_ok=True)
            commandes = db.scalars(select(CommandeCantine.id).where(CommandeCantine.etudiant_id == etudiant.id)).all()
            detacher_fiche(db, etudiant.id, list(commandes), [carte.id for carte in etudiant.cartes])
            if commandes:
                db.execute(delete(LigneCommande).where(LigneCommande.commande_id.in_(commandes)))
                db.execute(delete(CommandeCantine).where(CommandeCantine.id.in_(commandes)))
            db.execute(delete(MouvementCantine).where(MouvementCantine.etudiant_id == etudiant.id))
            db.execute(delete(Journal).where(Journal.etudiant_id == etudiant.id))
            identifiants = [carte.id for carte in etudiant.cartes]
            if identifiants:
                db.execute(delete(Journal).where(Journal.carte_id.in_(identifiants)))
                db.execute(delete(MouvementCantine).where(MouvementCantine.carte_id.in_(identifiants)))
            db.execute(delete(Carte).where(Carte.etudiant_id == etudiant.id))
            db.execute(delete(Utilisateur).where(Utilisateur.etudiant_id == etudiant.id))
            db.delete(etudiant)
            continue
        etudiant.annee_academique = annee
        etudiant.date_validite = fin
        for carte in etudiant.cartes:
            if carte.statut != "remplacee":
                carte.date_validite = fin
    db.commit()
