#!/usr/bin/env python3
"""Supprime uniquement des scans de présence de test (pas les étudiants)."""

from __future__ import annotations

import sys
from datetime import date, datetime, time, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

# Permet d'exécuter : .venv/bin/python scripts/purger_scans_presence_test.py
RACINE = Path(__file__).resolve().parents[1]
if str(RACINE) not in sys.path:
    sys.path.insert(0, str(RACINE))

from sqlalchemy import delete, select

from app.database import SessionLocal
from app.presence.models import PresenceCorrection, PresenceScan

# Scans de test du 30/11/2026 (Afrique/Conakry)
MATRICULES = ("UA26AEDSP0025", "UA26AT0030", "UA26AT0028")
JOUR = date(2026, 11, 30)
FUSEAU = ZoneInfo("Africa/Conakry")


def main() -> None:
    debut = datetime.combine(JOUR, time.min, tzinfo=FUSEAU).astimezone(timezone.utc)
    fin = datetime.combine(JOUR, time.max, tzinfo=FUSEAU).astimezone(timezone.utc)
    with SessionLocal() as db:
        scans = list(
            db.scalars(
                select(PresenceScan).where(
                    PresenceScan.matricule.in_(MATRICULES),
                    PresenceScan.scanne_le >= debut,
                    PresenceScan.scanne_le <= fin,
                )
            ).all()
        )
        ids = [s.id for s in scans]
        print(f"Trouvé {len(ids)} scan(s) présence à supprimer :")
        for s in scans:
            print(f"  - {s.matricule} {s.nom} {s.scanne_le} statut={s.statut}")
        if not ids:
            return
        db.execute(delete(PresenceCorrection).where(PresenceCorrection.scan_id.in_(ids)))
        db.execute(delete(PresenceScan).where(PresenceScan.id.in_(ids)))
        db.commit()
        print("OK — étudiants inchangés, seuls les scans présence ont été effacés.")


if __name__ == "__main__":
    main()
