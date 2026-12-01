"""Présences : séances, scans, corrections. Rien ne se supprime."""

from __future__ import annotations

from datetime import date, datetime, time

from sqlalchemy import Boolean, Date, DateTime, Float, ForeignKey, Index, Integer, String, Text, Time, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.models import maintenant


class PresenceCours(Base):
    __tablename__ = "presence_cours"

    id: Mapped[int] = mapped_column(primary_key=True)
    nom: Mapped[str] = mapped_column(String(150))
    classe: Mapped[str] = mapped_column(String(150), default="")
    professeur_id: Mapped[int | None] = mapped_column(ForeignKey("utilisateurs.id"), nullable=True)
    cree_le: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=maintenant)


class PresenceSeance(Base):
    __tablename__ = "presence_seances"

    id: Mapped[int] = mapped_column(primary_key=True)
    cours_id: Mapped[int] = mapped_column(ForeignKey("presence_cours.id"), index=True)
    salle: Mapped[str] = mapped_column(String(80), default="")
    jour: Mapped[date] = mapped_column(Date, index=True)
    debut: Mapped[time] = mapped_column(Time)
    fin: Mapped[time] = mapped_column(Time)
    professeur_id: Mapped[int | None] = mapped_column(ForeignKey("utilisateurs.id"), nullable=True)
    cree_le: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=maintenant)


class PresenceScan(Base):
    __tablename__ = "presence_scans"
    __table_args__ = (
        Index("ix_presence_scans_etudiant_heure", "etudiant_id", "scanne_le"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    etudiant_id: Mapped[int | None] = mapped_column(ForeignKey("etudiants.id"), nullable=True)
    cours_id: Mapped[int | None] = mapped_column(ForeignKey("presence_cours.id"), nullable=True)
    seance_id: Mapped[int | None] = mapped_column(ForeignKey("presence_seances.id"), nullable=True, index=True)
    # Instantané du badge : figé au moment du scan.
    nom: Mapped[str] = mapped_column(String(170), default="")
    matricule: Mapped[str] = mapped_column(String(40), default="", index=True)
    ecole: Mapped[str] = mapped_column(String(150), default="")
    programme: Mapped[str] = mapped_column(String(200), default="")
    niveau: Mapped[str] = mapped_column(String(40), default="")
    scanne_le: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    heure_appareil: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    type_scan: Mapped[str] = mapped_column(String(10), default="entree")
    statut: Mapped[str] = mapped_column(String(10), index=True)
    motif_refus: Mapped[str] = mapped_column(String(400), default="")
    agent_id: Mapped[int | None] = mapped_column(ForeignKey("utilisateurs.id"), nullable=True)
    appareil: Mapped[str] = mapped_column(String(80), default="")
    ip: Mapped[str] = mapped_column(String(64), default="")
    latitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    longitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    hors_ligne: Mapped[bool] = mapped_column(Boolean, default=False)
    cree_le: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=maintenant)


class PresenceCorrection(Base):
    __tablename__ = "presence_corrections"

    id: Mapped[int] = mapped_column(primary_key=True)
    scan_id: Mapped[int | None] = mapped_column(ForeignKey("presence_scans.id"), nullable=True, index=True)
    modifie_par: Mapped[int] = mapped_column(ForeignKey("utilisateurs.id"))
    ancienne_valeur: Mapped[str] = mapped_column(Text, default="")
    nouvelle_valeur: Mapped[str] = mapped_column(Text, default="")
    raison: Mapped[str] = mapped_column(String(400))
    cree_le: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=maintenant)


class PresenceReglages(Base):
    __tablename__ = "presence_reglages"

    id: Mapped[int] = mapped_column(primary_key=True)
    delai_minutes: Mapped[int] = mapped_column(Integer, default=60)
    marge_avant_minutes: Mapped[int] = mapped_column(Integer, default=15)
    retard_minutes: Mapped[int] = mapped_column(Integer, default=10)
    seuil_taux: Mapped[int] = mapped_column(Integer, default=75)
    geoloc_active: Mapped[bool] = mapped_column(Boolean, default=False)
    campus_latitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    campus_longitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    campus_rayon_m: Mapped[int] = mapped_column(Integer, default=300)
    # JSON : [{nom, ouverture, reference, limite}] heures HH:MM (Conakry)
    creneaux_json: Mapped[str] = mapped_column(Text, default="")


class PresenceVerrou(Base):
    """Une ligne par étudiant, verrouillée le temps du contrôle anti-doublon."""

    __tablename__ = "presence_verrous"
    __table_args__ = (UniqueConstraint("etudiant_id"),)

    etudiant_id: Mapped[int] = mapped_column(ForeignKey("etudiants.id"), primary_key=True)
