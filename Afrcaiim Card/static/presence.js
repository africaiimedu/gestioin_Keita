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
  let essaisSansCode = 0;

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
    essaisSansCode = 0;
    if (envoi) return;
    envoi = true;
    const aide = document.getElementById("presence-camera-aide");
    if (aide) aide.textContent = "QR lu — enregistrement…";
    await envoyer(propre, false);
    envoi = false;
    if (aide) aide.textContent = "Caméra prête : présentez le prochain badge.";
  }

  async function ouvrirCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("getUserMedia indisponible");
    }
    const essais = [
      { audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } } },
      { audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } } },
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

  function attendreVideo() {
    if (video.videoWidth > 0 && video.readyState >= 2) return Promise.resolve();
    return new Promise((resolve) => {
      const ok = () => {
        if (video.videoWidth > 0) {
          video.removeEventListener("loadeddata", ok);
          video.removeEventListener("playing", ok);
          resolve();
        }
      };
      video.addEventListener("loadeddata", ok);
      video.addEventListener("playing", ok);
      setTimeout(resolve, 2500);
    });
  }

  function decoderRegion(ctx, sx, sy, sw, sh, dw, dh) {
    if (typeof jsQR !== "function") return "";
    canvas.width = dw;
    canvas.height = dh;
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, dw, dh);
    const image = ctx.getImageData(0, 0, dw, dh);
    // attemptBoth : badges imprimés / reflets / fond coloré
    const code = jsQR(image.data, image.width, image.height, { inversionAttempts: "attemptBoth" });
    return code?.data || "";
  }

  function lireAvecJsQR() {
    if (!canvas || typeof jsQR !== "function" || video.readyState < 2) return "";
    const largeur = video.videoWidth || 0;
    const hauteur = video.videoHeight || 0;
    if (largeur < 32 || hauteur < 32) return "";
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return "";

    // Image entière d'abord (plus fiable sur téléphone).
    const essais = [
      Math.min(1, 900 / Math.max(largeur, hauteur)),
      Math.min(1, 640 / Math.max(largeur, hauteur)),
      Math.min(1, 480 / Math.max(largeur, hauteur)),
    ];
    for (const ratio of essais) {
      const fw = Math.max(48, Math.floor(largeur * ratio));
      const fh = Math.max(48, Math.floor(hauteur * ratio));
      const valeur = decoderRegion(ctx, 0, 0, largeur, hauteur, fw, fh);
      if (valeur) return valeur;
    }

    // Zone centrale (viseur).
    const cx = Math.floor(largeur * 0.1);
    const cy = Math.floor(hauteur * 0.14);
    const cw = Math.floor(largeur * 0.8);
    const ch = Math.floor(hauteur * 0.72);
    const ratioCentre = Math.min(1, 800 / Math.max(cw, ch));
    return decoderRegion(
      ctx, cx, cy, cw, ch,
      Math.max(48, Math.floor(cw * ratioCentre)),
      Math.max(48, Math.floor(ch * ratioCentre)),
    );
  }

  async function lireAvecBarcode(detecteur) {
    if (!detecteur || video.readyState < 2) return "";
    try {
      const codes = await detecteur.detect(video);
      return codes[0]?.rawValue || "";
    } catch {
      return "";
    }
  }

  function attendreJsQR(timeoutMs) {
    if (typeof jsQR === "function") return Promise.resolve(true);
    const debut = Date.now();
    return new Promise((resolve) => {
      const tick = () => {
        if (typeof jsQR === "function") return resolve(true);
        if (Date.now() - debut > timeoutMs) return resolve(false);
        setTimeout(tick, 40);
      };
      tick();
    });
  }

  async function boucleLecture(detecteur) {
    if (!lectureActive) return;
    const aide = document.getElementById("presence-camera-aide");
    if (!envoi) {
      let valeur = "";
      try {
        valeur = lireAvecJsQR();
        if (!valeur && detecteur) valeur = await lireAvecBarcode(detecteur);
      } catch { /* frame ignorée */ }
      if (valeur) {
        await traiterCode(valeur);
      } else {
        essaisSansCode += 1;
        if (aide && essaisSansCode === 40) {
          aide.textContent = "Cadrez le QR dans le cadre orange, bien à plat, sans reflet.";
        }
      }
    }
    setTimeout(() => boucleLecture(detecteur), 90);
  }

  async function demarrerCamera() {
    const aide = document.getElementById("presence-camera-aide");
    try {
      const flux = await ouvrirCamera();
      video.setAttribute("playsinline", "true");
      video.setAttribute("webkit-playsinline", "true");
      video.muted = true;
      video.playsInline = true;
      video.srcObject = flux;
      await video.play();
      await attendreVideo();
      lectureActive = true;

      const jsOk = await attendreJsQR(3000);
      let detecteur = null;
      if ("BarcodeDetector" in window) {
        try {
          const formats = await BarcodeDetector.getSupportedFormats?.() || ["qr_code"];
          if (formats.includes("qr_code")) {
            detecteur = new BarcodeDetector({ formats: ["qr_code"] });
          }
        } catch { /* jsQR suffit */ }
      }

      if (!jsOk && !detecteur) {
        if (aide) aide.textContent = "Lecture QR indisponible : rechargez la page (videz le cache), ou collez le lien /id/…";
        return;
      }

      if (aide) aide.textContent = "Caméra prête : placez le QR du badge dans le cadre orange.";
      boucleLecture(detecteur);
    } catch {
      if (aide) {
        aide.textContent = "Caméra refusée ou indisponible : autorisez la caméra, puis rechargez la page.";
      }
    }
  }

  window.addEventListener("online", synchroniser);
  window.addEventListener("pagehide", () => { lectureActive = false; });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    if (video.srcObject && video.paused) video.play().catch(() => {});
  });
  afficherFile();
  synchroniser();
  demarrerCamera();
  if (geoloc) coords();
})();
