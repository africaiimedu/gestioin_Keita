(() => {
  const racine = document.getElementById("presence-app");
  if (!racine) return;

  const csrf = racine.dataset.csrf || "";
  const geoloc = racine.dataset.geoloc === "1";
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
  let lectureActive = false;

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
    const lignes = [];
    if (data.matricule) lignes.push(data.matricule);
    if (data.ecole) lignes.push(data.ecole);
    if (data.programme) lignes.push(data.programme);
    if (data.niveau) lignes.push(`Niveau ${data.niveau}`);
    if (data.heure) lignes.push(data.heure);
    metaEl.textContent = data.ok
      ? lignes.join(" · ")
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
    const ou = await coords();
    const corps = {
      csrf,
      code,
      type: "entree",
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

  async function ouvrirCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("getUserMedia indisponible");
    }
    const essais = [
      { audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } } },
      { audio: false, video: { facingMode: { exact: "environment" } } },
      { audio: false, video: { facingMode: "environment" } },
      { audio: false, video: true },
    ];
    let derniere = null;
    for (const contraintes of essais) {
      try {
        return await navigator.mediaDevices.getUserMedia(contraintes);
      } catch (err) {
        derniere = err;
      }
    }
    throw derniere || new Error("Caméra inaccessible");
  }

  function lireAvecJsQR() {
    if (!canvas || typeof jsQR !== "function" || video.readyState < 2) return "";
    const largeur = video.videoWidth || 0;
    const hauteur = video.videoHeight || 0;
    if (largeur < 32 || hauteur < 32) return "";
    // Réduire pour rester fluide sur téléphone.
    const maxCote = 640;
    const ratio = Math.min(1, maxCote / Math.max(largeur, hauteur));
    const w = Math.max(32, Math.floor(largeur * ratio));
    const h = Math.max(32, Math.floor(hauteur * ratio));
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return "";
    ctx.drawImage(video, 0, 0, w, h);
    const image = ctx.getImageData(0, 0, w, h);
    const code = jsQR(image.data, image.width, image.height, { inversionAttempts: "dontInvert" });
    return code?.data || "";
  }

  async function boucleBarcodeDetector(detecteur) {
    if (!lectureActive) return;
    if (video.readyState >= 2 && !envoi) {
      try {
        const codes = await detecteur.detect(video);
        if (codes[0]?.rawValue) await traiterCode(codes[0].rawValue);
      } catch { /* frame pas prête */ }
    }
    requestAnimationFrame(() => boucleBarcodeDetector(detecteur));
  }

  async function boucleJsQR() {
    if (!lectureActive) return;
    if (!envoi) {
      try {
        const valeur = lireAvecJsQR();
        if (valeur) await traiterCode(valeur);
      } catch { /* ignorer frame */ }
    }
    // ~8–10 fps : assez pour un badge, léger sur téléphone.
    setTimeout(boucleJsQR, 120);
  }

  async function demarrerCamera() {
    const aide = document.getElementById("presence-camera-aide");
    try {
      const flux = await ouvrirCamera();
      video.setAttribute("playsinline", "true");
      video.setAttribute("webkit-playsinline", "true");
      video.muted = true;
      video.srcObject = flux;
      await video.play();
      lectureActive = true;

      if ("BarcodeDetector" in window) {
        try {
          const formats = await BarcodeDetector.getSupportedFormats?.() || ["qr_code"];
          if (formats.includes("qr_code")) {
            const detecteur = new BarcodeDetector({ formats: ["qr_code"] });
            if (aide) aide.textContent = "Caméra prête : présentez le QR du badge face à l’objectif.";
            requestAnimationFrame(() => boucleBarcodeDetector(detecteur));
            return;
          }
        } catch { /* bascule jsQR */ }
      }

      if (typeof jsQR === "function") {
        if (aide) aide.textContent = "Caméra prête : présentez le QR du badge face à l’objectif.";
        boucleJsQR();
        return;
      }

      if (aide) {
        aide.textContent = "Lecture QR indisponible : rechargez la page, ou collez le lien /id/… ci-dessous.";
      }
    } catch {
      if (aide) {
        aide.textContent = "Caméra refusée ou indisponible : autorisez la caméra dans le navigateur, ou collez le lien du badge.";
      }
    }
  }

  window.addEventListener("online", synchroniser);
  window.addEventListener("pagehide", () => { lectureActive = false; });
  afficherFile();
  synchroniser();
  demarrerCamera();
  if (geoloc) coords();
})();
