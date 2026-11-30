(() => {
  const racine = document.getElementById("presence-app");
  if (!racine) return;

  const csrf = racine.dataset.csrf || "";
  const geoloc = racine.dataset.geoloc === "1";
  const seanceEl = document.getElementById("seance_id");
  const typeEl = document.getElementById("type_scan");
  const codeEl = document.getElementById("presence-code");
  const formScan = document.getElementById("presence-manuel-scan");
  const resultat = document.getElementById("presence-resultat");
  const etatEl = document.getElementById("presence-etat");
  const nomEl = document.getElementById("presence-nom");
  const metaEl = document.getElementById("presence-meta");
  const photoEl = document.getElementById("presence-photo");
  const fileEl = document.getElementById("presence-file");
  const video = document.getElementById("presence-video");
  const canvas = document.getElementById("presence-canvas");
  const FILE = "africaiim-presences-offline";
  const APPAREIL = appareilId();
  let dernierCode = "";
  let dernierAt = 0;
  let envoi = false;
  let position = null;

  function appareilId() {
    const cle = "africaiim-presence-device";
    let valeur = localStorage.getItem(cle);
    if (!valeur) {
      valeur = `web-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
      localStorage.setItem(cle, valeur);
    }
    return valeur;
  }

  function lireFile() {
    try { return JSON.parse(localStorage.getItem(FILE) || "[]"); } catch { return []; }
  }

  function ecrireFile(liste) {
    localStorage.setItem(FILE, JSON.stringify(liste.slice(-200)));
    afficherFile();
  }

  function afficherFile() {
    const n = lireFile().length;
    fileEl.hidden = n === 0;
    fileEl.textContent = n ? `${n} scan${n > 1 ? "s" : ""} en attente hors ligne` : "";
  }

  function bip(ok) {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.value = ok ? 880 : 220;
      gain.gain.value = 0.05;
      osc.start();
      osc.stop(ctx.currentTime + (ok ? 0.12 : 0.28));
    } catch { /* silencieux */ }
    if (navigator.vibrate) navigator.vibrate(ok ? [40] : [80, 40, 80]);
  }

  function montrer(data) {
    resultat.hidden = false;
    resultat.className = `presence-resultat ${data.ok ? "ok" : "ko"}`;
    etatEl.textContent = data.ok ? (data.retard ? "Retard" : "Présent") : "Refusé";
    nomEl.textContent = data.nom || "";
    metaEl.textContent = data.ok
      ? `${data.classe || ""}${data.niveau ? ` · ${data.niveau}` : ""} · ${data.heure || ""}`
      : (data.message || "Scan refusé");
    if (data.photo) {
      photoEl.hidden = false;
      photoEl.src = data.photo;
    } else {
      photoEl.hidden = true;
      photoEl.removeAttribute("src");
    }
    bip(Boolean(data.ok));
  }

  async function coords() {
    if (!geoloc || !navigator.geolocation) return position;
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          position = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
          resolve(position);
        },
        () => resolve(position),
        { enableHighAccuracy: true, timeout: 2500, maximumAge: 15000 },
      );
    });
  }

  async function envoyer(code, horsLigne) {
    const seanceId = seanceEl.value;
    if (!seanceId) {
      montrer({ ok: false, message: "Choisissez le cours ou la salle de la séance en cours." });
      return;
    }
    const ou = await coords();
    const corps = {
      csrf,
      code,
      seance_id: Number(seanceId),
      type: typeEl.value || "entree",
      appareil: APPAREIL,
      latitude: ou?.latitude,
      longitude: ou?.longitude,
    };
    if (!navigator.onLine || horsLigne) {
      const file = lireFile();
      file.push({ ...corps, heure: new Date().toISOString() });
      ecrireFile(file);
      montrer({ ok: true, nom: "Scan enregistré hors ligne", message: "Il sera envoyé dès le retour du réseau.", heure: new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) });
      return;
    }
    try {
      const reponse = await fetch("/presences/api/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(corps),
      });
      const data = await reponse.json();
      montrer(data);
    } catch {
      const file = lireFile();
      file.push({ ...corps, heure: new Date().toISOString() });
      ecrireFile(file);
      montrer({ ok: true, nom: "Scan mis en file", message: "Réseau indisponible. Envoi plus tard." });
    }
  }

  async function synchroniser() {
    const file = lireFile();
    if (!file.length || !navigator.onLine) return;
    try {
      const reponse = await fetch("/presences/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ csrf, scans: file }),
      });
      if (!reponse.ok) return;
      ecrireFile([]);
    } catch { /* garde la file */ }
  }

  formScan.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const code = codeEl.value.trim();
    if (!code || envoi) return;
    envoi = true;
    await envoyer(code, false);
    codeEl.value = "";
    codeEl.focus();
    envoi = false;
  });

  document.getElementById("creer-seance")?.addEventListener("click", async () => {
    const form = document.getElementById("presence-seance");
    const corps = {
      csrf,
      nom: form.nom.value,
      classe: form.classe.value,
      salle: form.salle.value,
      jour: form.jour.value,
      debut: form.debut.value,
      fin: form.fin.value,
    };
    const reponse = await fetch("/presences/api/seance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(corps),
    });
    const data = await reponse.json();
    if (!data.ok) {
      montrer({ ok: false, message: data.message || "Impossible d'ouvrir la séance." });
      return;
    }
    const option = document.createElement("option");
    option.value = data.seance_id;
    option.textContent = data.libelle;
    option.selected = true;
    seanceEl.append(option);
    montrer({ ok: true, nom: "Séance ouverte", message: data.libelle, heure: "" });
  });

  async function traiterCode(code) {
    const propre = String(code || "").trim();
    if (!propre) return;
    const maintenant = Date.now();
    if (propre === dernierCode && maintenant - dernierAt < 2500) return;
    dernierCode = propre;
    dernierAt = maintenant;
    if (envoi) return;
    envoi = true;
    await envoyer(propre, false);
    envoi = false;
  }

  async function demarrerCamera() {
    const aide = document.getElementById("presence-camera-aide");
    if (!navigator.mediaDevices?.getUserMedia) {
      if (aide) aide.textContent = "Caméra indisponible sur cet appareil : utilisez le champ ci-dessous.";
      return;
    }
    try {
      const flux = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      video.srcObject = flux;
      await video.play();
      if ("BarcodeDetector" in window) {
        const detecteur = new BarcodeDetector({ formats: ["qr_code"] });
        const boucle = async () => {
          if (video.readyState >= 2) {
            try {
              const codes = await detecteur.detect(video);
              if (codes[0]?.rawValue) await traiterCode(codes[0].rawValue);
            } catch { /* image pas prête */ }
          }
          requestAnimationFrame(boucle);
        };
        requestAnimationFrame(boucle);
      } else if (aide) {
        aide.textContent = "Ce navigateur ne lit pas le QR en caméra continue : flashez avec une douchette ou collez le lien.";
      }
    } catch {
      if (aide) aide.textContent = "Caméra refusée : flashez avec une douchette ou collez le lien du badge.";
    }
  }

  window.addEventListener("online", synchroniser);
  afficherFile();
  synchroniser();
  demarrerCamera();
  if (geoloc) coords();
})();
