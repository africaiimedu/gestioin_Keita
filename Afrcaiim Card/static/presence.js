(() => {
  const racine = document.getElementById("presence-app");
  if (!racine) return;

  const PREFIX = (location.pathname.indexOf("/portail/cartes/") === 0 || location.pathname === "/portail/cartes")
    ? "/portail/cartes"
    : "";
  const csrf = racine.dataset.csrf || "";
  const geoloc = racine.dataset.geoloc === "1";
  const debugMode = racine.dataset.debug === "1" || /[?&]debug=1(?:&|$)/.test(location.search);
  const codeEl = document.getElementById("presence-code");
  const formScan = document.getElementById("presence-manuel-scan");
  const formMatricule = document.getElementById("presence-matricule-scan");
  const photoInput = document.getElementById("presence-photo-input");
  const resultat = document.getElementById("presence-resultat");
  const etatEl = document.getElementById("presence-etat");
  const nomEl = document.getElementById("presence-nom");
  const metaEl = document.getElementById("presence-meta");
  const photoEl = document.getElementById("presence-photo");
  const fileEl = document.getElementById("presence-file");
  const video = document.getElementById("presence-video");
  const canvas = document.getElementById("presence-canvas");
  const aide = document.getElementById("presence-camera-aide");
  const btnStart = document.getElementById("presence-demarrer");
  const outils = document.getElementById("presence-outils");
  const btnTorche = document.getElementById("presence-torche");
  const btnSwitch = document.getElementById("presence-camera-switch");
  const btnStop = document.getElementById("presence-stop");
  const debugEl = document.getElementById("presence-debug");
  const FILE = "africaiim-presences-offline";
  const APPAREIL = appareilId();

  let scanner = null;
  let cameraFacing = "environment";
  let torcheOn = false;
  let envoi = false;
  let pauseJusqua = 0;
  let dernierCode = "";
  let position = null;
  let frames = 0;
  let framesAt = Date.now();
  let fps = 0;
  const debug = {
    camera: "arrêtée",
    resolution: "—",
    fps: 0,
    dernierDecode: "—",
    derniereErreur: "—",
    derniereApi: "—",
  };

  function appareilId() {
    const cle = "africaiim-presence-device";
    let valeur = localStorage.getItem(cle);
    if (!valeur) {
      valeur = `web-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
      localStorage.setItem(cle, valeur);
    }
    return valeur;
  }

  function logDebug() {
    if (!debugMode || !debugEl) return;
    debugEl.hidden = false;
    debug.fps = fps;
    debugEl.textContent = [
      `caméra: ${debug.camera}`,
      `résolution: ${debug.resolution}`,
      `images/s: ${debug.fps}`,
      `dernier décodage: ${debug.dernierDecode}`,
      `dernière erreur décodage: ${debug.derniereErreur}`,
      `dernière API: ${debug.derniereApi}`,
      `préfixe: ${PREFIX || "(direct)"}`,
      `QrScanner: ${typeof QrScanner !== "undefined" ? "oui" : "non"}`,
      `jsQR: ${typeof jsQR === "function" ? "oui" : "non"}`,
    ].join("\n");
  }

  function dire(msg) {
    if (aide) aide.textContent = msg;
  }

  function lireFile() {
    try { return JSON.parse(localStorage.getItem(FILE) || "[]"); } catch { return []; }
  }

  function ecrireFile(liste) {
    const propre = Array.isArray(liste)
      ? liste.filter((x) => x && (x.code || x.matricule)).slice(-50)
      : [];
    if (propre.length) localStorage.setItem(FILE, JSON.stringify(propre));
    else localStorage.removeItem(FILE);
    afficherFile();
  }

  function afficherFile() {
    if (!fileEl) return;
    const n = lireFile().length;
    if (!n) {
      fileEl.hidden = true;
      fileEl.textContent = "";
      return;
    }
    fileEl.hidden = false;
    if (navigator.onLine) {
      fileEl.textContent = `${n} scan${n > 1 ? "s" : ""} en cours d’envoi…`;
    } else {
      fileEl.textContent = `${n} scan${n > 1 ? "s" : ""} en attente (hors ligne)`;
    }
  }

  function cacherDemarrer() {
    if (!btnStart) return;
    btnStart.hidden = true;
    btnStart.setAttribute("aria-hidden", "true");
    btnStart.style.display = "none";
    document.getElementById("presence-camera-box")?.classList.add("is-live");
  }

  function montrerDemarrer() {
    if (!btnStart) return;
    btnStart.hidden = false;
    btnStart.removeAttribute("aria-hidden");
    btnStart.style.display = "";
    document.getElementById("presence-camera-box")?.classList.remove("is-live");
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
    if (!data.ok && data.message) lignes.length = 0;
    metaEl.textContent = data.ok ? lignes.join(" · ") : (data.message || "Scan refusé");
    if (data.photo) {
      photoEl.hidden = false;
      photoEl.src = data.photo.startsWith("http") || data.photo.startsWith("/")
        ? (data.photo.startsWith("/portail/") || data.photo.startsWith("http") ? data.photo : `${PREFIX}${data.photo}`)
        : data.photo;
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

  async function envoyer(code, { matricule = false, raison = "" } = {}) {
    const ou = await coords();
    const url = matricule
      ? `${PREFIX}/presences/api/manuel`
      : `${PREFIX}/presences/api/scan`;
    const corps = matricule
      ? { csrf, matricule: code, raison: raison || "Saisie manuelle scanner", type: "entree" }
      : {
        csrf,
        code,
        type: "entree",
        appareil: APPAREIL,
        latitude: ou?.latitude,
        longitude: ou?.longitude,
      };

    if (!navigator.onLine) {
      const file = lireFile();
      file.push({ ...corps, heure: new Date().toISOString(), _matricule: matricule });
      ecrireFile(file);
      montrer({
        ok: false,
        nom: "Hors ligne",
        message: "Pas de réseau : le scan sera renvoyé automatiquement.",
      });
      debug.derniereApi = "hors ligne → file locale";
      logDebug();
      return;
    }
    try {
      const reponse = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(corps),
      });
      let data = {};
      try { data = await reponse.json(); } catch { data = { ok: false, message: "Réponse serveur invalide." }; }
      debug.derniereApi = `${reponse.status} ${JSON.stringify(data).slice(0, 220)}`;
      logDebug();
      if (!reponse.ok && data.ok === undefined) {
        montrer({ ok: false, message: data.message || `Erreur serveur (${reponse.status}).` });
        return;
      }
      montrer(data);
      // En ligne et réponse reçue : vider une ancienne file résiduelle
      if (lireFile().length) synchroniser();
    } catch (err) {
      // Uniquement une vraie coupure réseau (pas une erreur métier HTTP)
      const file = lireFile();
      file.push({ ...corps, heure: new Date().toISOString(), _matricule: matricule });
      ecrireFile(file);
      debug.derniereApi = `réseau KO: ${err?.message || err}`;
      logDebug();
      montrer({
        ok: false,
        nom: "Réseau coupé",
        message: "Scan mis en attente. Il sera envoyé dès que le réseau revient.",
      });
    }
  }

  async function synchroniser() {
    const file = lireFile();
    if (!file.length) {
      afficherFile();
      return;
    }
    if (!navigator.onLine) {
      afficherFile();
      return;
    }
    afficherFile();
    const restants = [];
    try {
      const scans = file.filter((item) => !item._matricule);
      const manuels = file.filter((item) => item._matricule);
      if (scans.length) {
        const reponse = await fetch(`${PREFIX}/presences/api/sync`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ csrf, scans }),
        });
        if (!reponse.ok) {
          // Échec serveur : on abandonne la file pour ne pas bloquer l’écran « hors ligne » à tort
          debug.derniereApi = `sync ${reponse.status}`;
          logDebug();
          ecrireFile([]);
          return;
        }
      }
      for (const item of manuels) {
        try {
          const reponse = await fetch(`${PREFIX}/presences/api/manuel`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify(item),
          });
          if (!reponse.ok) continue;
        } catch {
          restants.push(item);
        }
      }
      ecrireFile(restants);
    } catch {
      afficherFile();
    }
  }

  async function traiterCode(code) {
    const propre = String(code || "").trim();
    if (!propre) return;
    const maintenant = Date.now();
    if (maintenant < pauseJusqua) return;
    if (propre === dernierCode && maintenant < pauseJusqua + 500) return;
    if (envoi) return;
    envoi = true;
    dernierCode = propre;
    pauseJusqua = maintenant + 2000;
    debug.dernierDecode = propre.slice(0, 120);
    logDebug();
    dire("QR lu — enregistrement…");
    await envoyer(propre, { matricule: false });
    envoi = false;
    dire("Caméra prête : présentez le prochain badge.");
  }

  function compterFrame() {
    frames += 1;
    const now = Date.now();
    if (now - framesAt >= 1000) {
      fps = frames;
      frames = 0;
      framesAt = now;
      if (video.videoWidth) debug.resolution = `${video.videoWidth}×${video.videoHeight}`;
      logDebug();
    }
  }

  function messageErreurCamera(err) {
    const nom = String(err?.name || "");
    const msg = String(err?.message || err || "");
    if (nom === "NotAllowedError" || /permission|denied|notallowed/i.test(msg)) {
      return "Permission caméra refusée. Autorisez la caméra dans Réglages Safari, puis réessayez.";
    }
    if (nom === "NotFoundError" || /not found|no device/i.test(msg)) {
      return "Aucune caméra détectée sur cet appareil.";
    }
    if (nom === "NotReadableError" || /trackstart|in use|busy/i.test(msg)) {
      return "Caméra utilisée par une autre application. Fermez-la puis réessayez.";
    }
    if (nom === "SecurityError" || /secure|https/i.test(msg)) {
      return "La caméra exige une page HTTPS sécurisée.";
    }
    return `Caméra indisponible (${nom || "erreur"}). Réessayez ou utilisez la photo / le matricule.`;
  }

  async function demarrerQrScanner() {
    if (typeof QrScanner === "undefined") {
      throw new Error("Librairie QrScanner absente (fichier non chargé).");
    }
    QrScanner.WORKER_PATH = `${PREFIX}/static/qr-scanner-worker.min.js`;
    if (scanner) {
      try { await scanner.stop(); scanner.destroy(); } catch { /* ignore */ }
      scanner = null;
    }
    scanner = new QrScanner(
      video,
      (result) => {
        compterFrame();
        const texte = typeof result === "string" ? result : (result?.data || "");
        if (texte) traiterCode(texte);
      },
      {
        returnDetailedScanResult: true,
        preferredCamera: cameraFacing,
        maxScansPerSecond: 12,
        highlightScanRegion: false,
        highlightCodeOutline: false,
        calculateScanRegion: (v) => {
          // ~75 % de la zone centrale
          const w = v.videoWidth || 640;
          const h = v.videoHeight || 480;
          const side = Math.floor(Math.min(w, h) * 0.78);
          return {
            x: Math.floor((w - side) / 2),
            y: Math.floor((h - side) / 2),
            width: side,
            height: side,
            downScaledWidth: Math.min(800, side),
            downScaledHeight: Math.min(800, side),
          };
        },
      },
    );
    await scanner.start();
    debug.camera = `active (${cameraFacing})`;
    debug.resolution = `${video.videoWidth || "?"}×${video.videoHeight || "?"}`;
    logDebug();
  }

  async function demarrerFallbackJsQR() {
    if (typeof jsQR !== "function") throw new Error("jsQR indisponible");
    const contraintes = {
      audio: false,
      video: {
        facingMode: { ideal: cameraFacing },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    };
    let flux;
    try {
      flux = await navigator.mediaDevices.getUserMedia(contraintes);
    } catch {
      flux = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
    }
    video.srcObject = flux;
    video.setAttribute("playsinline", "true");
    video.muted = true;
    await video.play();
    debug.camera = `jsQR (${cameraFacing})`;
    logDebug();
    const boucle = () => {
      if (!video.srcObject) return;
      compterFrame();
      if (!envoi && Date.now() >= pauseJusqua && video.readyState >= 2 && canvas) {
        try {
          const w = video.videoWidth;
          const h = video.videoHeight;
          const side = Math.floor(Math.min(w, h) * 0.85);
          const sx = Math.floor((w - side) / 2);
          const sy = Math.floor((h - side) / 2);
          const dim = Math.min(720, side);
          canvas.width = dim;
          canvas.height = dim;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          ctx.drawImage(video, sx, sy, side, side, 0, 0, dim, dim);
          const img = ctx.getImageData(0, 0, dim, dim);
          const code = jsQR(img.data, dim, dim, { inversionAttempts: "attemptBoth" });
          if (code?.data) traiterCode(code.data);
        } catch (err) {
          debug.derniereErreur = String(err?.message || err);
          logDebug();
        }
      }
      setTimeout(boucle, 80);
    };
    boucle();
  }

  async function demarrerCamera() {
    dire("Ouverture de la caméra…");
    cacherDemarrer();
    try {
      if (!window.isSecureContext && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
        throw Object.assign(new Error("HTTPS requis"), { name: "SecurityError" });
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        throw Object.assign(new Error("getUserMedia absent"), { name: "NotSupportedError" });
      }
      try {
        await demarrerQrScanner();
      } catch (err) {
        debug.derniereErreur = `QrScanner: ${err?.message || err}`;
        logDebug();
        await demarrerFallbackJsQR();
      }
      cacherDemarrer();
      if (outils) outils.hidden = false;
      dire("Caméra prête : placez le QR bien à plat dans le cadre orange (10–30 cm).");
    } catch (err) {
      montrerDemarrer();
      if (outils) outils.hidden = true;
      debug.camera = "erreur";
      debug.derniereErreur = String(err?.message || err);
      logDebug();
      dire(messageErreurCamera(err));
    }
  }

  async function arreterCamera() {
    try {
      if (scanner) {
        await scanner.stop();
        scanner.destroy();
        scanner = null;
      }
    } catch { /* ignore */ }
    const flux = video.srcObject;
    if (flux && typeof flux.getTracks === "function") {
      flux.getTracks().forEach((t) => t.stop());
    }
    video.srcObject = null;
    torcheOn = false;
    if (outils) outils.hidden = true;
    montrerDemarrer();
    debug.camera = "arrêtée";
    logDebug();
    dire("Caméra arrêtée. Appuyez sur « Démarrer la caméra » pour reprendre.");
  }

  async function basculerTorche() {
    try {
      if (scanner?.hasFlash?.()) {
        torcheOn = !torcheOn;
        await scanner.toggleFlash();
        btnTorche.textContent = torcheOn ? "Lampe off" : "Lampe";
        return;
      }
      const piste = video.srcObject?.getVideoTracks?.()[0];
      const caps = piste?.getCapabilities?.() || {};
      if (!caps.torch) {
        dire("Lampe torche non supportée sur cet appareil.");
        return;
      }
      torcheOn = !torcheOn;
      await piste.applyConstraints({ advanced: [{ torch: torcheOn }] });
      btnTorche.textContent = torcheOn ? "Lampe off" : "Lampe";
    } catch (err) {
      debug.derniereErreur = `torche: ${err?.message || err}`;
      logDebug();
      dire("Impossible d’activer la lampe torche.");
    }
  }

  async function changerCamera() {
    cameraFacing = cameraFacing === "environment" ? "user" : "environment";
    await arreterCamera();
    await demarrerCamera();
  }

  async function focuser(ev) {
    try {
      const piste = video.srcObject?.getVideoTracks?.()[0] || scanner?._stream?.getVideoTracks?.()?.[0];
      const caps = piste?.getCapabilities?.() || {};
      if (!caps.focusMode || !caps.focusMode.includes("continuous")) return;
      await piste.applyConstraints({ advanced: [{ focusMode: "continuous" }] });
      if (caps.focusDistance) {
        // tap-to-focus approximation
        await piste.applyConstraints({ advanced: [{ focusMode: "manual", focusDistance: caps.focusDistance.max || 0 }] });
        setTimeout(() => {
          piste.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {});
        }, 400);
      }
      dire("Mise au point…");
    } catch { /* ignore */ }
  }

  async function decoderPhoto(fichier) {
    if (!fichier) return;
    dire("Analyse de la photo…");
    try {
      const bitmap = await createImageBitmap(fichier);
      const max = 1200;
      const ratio = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
      const w = Math.max(32, Math.floor(bitmap.width * ratio));
      const h = Math.max(32, Math.floor(bitmap.height * ratio));
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(bitmap, 0, 0, w, h);
      let texte = "";
      if (typeof jsQR === "function") {
        const img = ctx.getImageData(0, 0, w, h);
        texte = jsQR(img.data, w, h, { inversionAttempts: "attemptBoth" })?.data || "";
      }
      if (!texte && typeof QrScanner !== "undefined" && QrScanner.scanImage) {
        texte = await QrScanner.scanImage(fichier, { returnDetailedScanResult: true }).then((r) => r?.data || r || "").catch(() => "");
      }
      if (!texte) {
        dire("Aucun QR lisible sur cette photo. Recadrez plus près, sans reflet.");
        debug.derniereErreur = "photo: aucun QR";
        logDebug();
        return;
      }
      await traiterCode(texte);
    } catch (err) {
      debug.derniereErreur = `photo: ${err?.message || err}`;
      logDebug();
      dire("Impossible d’analyser la photo.");
    }
  }

  btnStart?.addEventListener("click", (ev) => {
    ev.preventDefault();
    demarrerCamera();
  });
  btnStop?.addEventListener("click", (ev) => {
    ev.preventDefault();
    arreterCamera();
  });
  btnTorche?.addEventListener("click", (ev) => {
    ev.preventDefault();
    basculerTorche();
  });
  btnSwitch?.addEventListener("click", (ev) => {
    ev.preventDefault();
    changerCamera();
  });
  video.addEventListener("click", focuser);

  formScan?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const code = codeEl.value.trim();
    if (!code || envoi) return;
    envoi = true;
    await envoyer(code);
    codeEl.value = "";
    envoi = false;
  });

  formMatricule?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const mat = document.getElementById("presence-matricule")?.value.trim();
    if (!mat || envoi) return;
    envoi = true;
    await envoyer(mat, { matricule: true, raison: "Saisie manuelle scanner" });
    document.getElementById("presence-matricule").value = "";
    envoi = false;
  });

  photoInput?.addEventListener("change", async () => {
    const fichier = photoInput.files?.[0];
    photoInput.value = "";
    await decoderPhoto(fichier);
  });

  document.addEventListener("visibilitychange", async () => {
    if (document.hidden) {
      if (scanner || video.srcObject) await arreterCamera();
    }
  });
  window.addEventListener("pagehide", () => { arreterCamera(); });
  window.addEventListener("online", () => {
    afficherFile();
    synchroniser();
  });
  window.addEventListener("offline", afficherFile);

  if (debugMode) {
    debugEl.hidden = false;
    logDebug();
  }
  // Ancienne file bloquée alors qu'on est en ligne : synchroniser puis effacer
  if (navigator.onLine && lireFile().length) {
    synchroniser().then(() => {
      if (navigator.onLine) ecrireFile([]);
    });
  } else {
    afficherFile();
  }
  setInterval(() => {
    if (navigator.onLine && lireFile().length) synchroniser();
  }, 15000);
  dire("Appuyez sur « Démarrer la caméra » (obligatoire sur iPhone), puis visez le QR.");
})();
