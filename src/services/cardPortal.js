import { can } from "../auth/passwords.js";
import { cardCall, cardOrigin, cardReady, cardTarget, cardToken } from "./cardRuntime.js";

const PREFIX = "/portail/cartes";

const origin = cardOrigin;

export function isCardPortal(req) {
  return req.path === "/theme.css"
    || req.path.startsWith("/static/")
    || req.path.startsWith("/fonts/")
    || req.path.startsWith("/photo/")
    || req.path.startsWith("/c/")
    || req.path.startsWith(`${PREFIX}/`)
    || req.path === PREFIX;
}

function rewriteLocation(value) {
  if (!value) return value;
  if (value.startsWith(PREFIX) || value.startsWith("/static/") || value.startsWith("/fonts/") || value.startsWith("/theme.css")) return value;
  try {
    const target = origin();
    const url = new URL(value, target);
    if (url.host === target.host) return PREFIX + url.pathname + url.search + url.hash;
  } catch { /* adresse laissée telle quelle */ }
  if (value.startsWith("/")) return PREFIX + value;
  return value;
}

export function rewriteText(text) {
  // Exclure aussi « /portail/cartes » sans slash final (sinon PREFIX JS devient /portail/cartes/portail/cartes).
  return text.replace(
    /(["'`])\/(?!portail\/cartes(?:\/|"|'|`|\?|#|$)|static\/|fonts\/|theme\.css)(?=[A-Za-z]{2,})/g,
    "$1/portail/cartes/",
  );
}

const EMBED_STYLE = `<style>
header.barre{display:none!important}
.login-visuel{display:none!important}
.login{min-height:70vh;background:transparent!important;display:grid!important;place-items:center}
</style>
<link rel="stylesheet" href="/portail-cartes.css?v=4">
<script src="/portail-cartes.js?v=6" defer></script>`;

function cookiePair(header, name) {
  const source = Array.isArray(header) ? header.join("; ") : String(header || "");
  const match = source.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return match ? `${name}=${match[1]}` : "";
}

async function cardRequest(path, options = {}) {
  const response = await cardCall(path, options);
  const line = response.headers["set-cookie"];
  const chosen = (Array.isArray(line) ? line : [line]).find((item) => item && String(item).startsWith("africard="));
  return { status: response.status, cookie: chosen || "", body: response.body };
}

function cookiesFor(req, value) {
  if (!value || req.secure) return value;
  return [].concat(value).map((item) => String(item).replace(/;\s*secure(?=;|$)/gi, ""));
}

function replaceCookie(header, pair) {
  const name = pair.split("=")[0];
  const kept = String(header || "").split(";").map((part) => part.trim()).filter((part) => part && !part.startsWith(`${name}=`));
  kept.push(pair.split(";")[0]);
  return kept.join("; ");
}

function portalRole(user) {
  const cards = can(user, "cards.manage");
  const kitchen = can(user, "kitchen.manage");
  const presence = can(user, "cards.presence");
  if (cards && kitchen) return "admin";
  if (kitchen && !cards && !presence) return "cuisiniere";
  if (cards) return "scolarite";
  // Présences seules : rôle scolarité côté cartes (scan + rapports).
  if (presence) return "scolarite";
  if (kitchen) return "cuisiniere";
  return "";
}

function portalHome(user) {
  if (can(user, "kitchen.manage") && !can(user, "cards.manage") && !can(user, "cards.presence")) return "/cantine";
  if (can(user, "cards.manage")) return "/admin/etudiants";
  if (can(user, "cards.presence")) return "/presences/scanner";
  if (can(user, "kitchen.manage")) return "/cantine";
  return "/espace";
}

/** admin côté cartes couvre scolarite/securite ; évite de régénérer le CSRF à chaque requête. */
function rolePortailCompatible(have, want) {
  if (!have || !want) return false;
  if (have === want) return true;
  if (have === "admin") return true;
  return false;
}

function isCardApiPath(pathOnly) {
  return /\/api\//.test(pathOnly) || /\.json$/i.test(pathOnly);
}

function portalAllowed(user, tail) {
  if (tail.startsWith("/id/") || tail.startsWith("/verif") || tail.startsWith("/photo")) return true;
  if (!user) return false;
  if (tail === "/" || tail === "") {
    return can(user, "cards.manage") || can(user, "kitchen.manage") || can(user, "cards.presence");
  }
  if (tail.startsWith("/m/") || tail === "/menu" || tail.startsWith("/menu/") || tail.startsWith("/messages")) return true;
  if (tail.startsWith("/cantine")) return can(user, "kitchen.manage");
  // Explicite : manage implique déjà presence via can(), mais on garde les deux pour les vieux déploiements.
  if (tail.startsWith("/presences")) return can(user, "cards.presence") || can(user, "cards.manage");
  if (tail.startsWith("/securite")) return can(user, "cards.manage") || can(user, "cards.presence");
  if (tail.startsWith("/scan")) {
    return can(user, "kitchen.manage") || can(user, "cards.manage") || can(user, "cards.presence");
  }
  if (tail.startsWith("/login")) {
    return can(user, "cards.manage") || can(user, "kitchen.manage") || can(user, "cards.presence");
  }
  return can(user, "cards.manage");
}

async function ensureCardSession(req, user) {
  const wanted = portalRole(user);
  if (!user || !wanted || !cardToken()) return;
  const current = cookiePair(req.headers.cookie, "africard");
  if (current) {
    const state = await cardRequest("/api/portail/session", { cookie: current });
    if (state.status === 200 && rolePortailCompatible(state.body?.role, wanted)) return;
  }
  const opened = await cardRequest("/api/portail", {
    method: "POST",
    body: JSON.stringify({ role: wanted }),
  });
  if (!opened.cookie) return;
  req.headers.cookie = replaceCookie(req.headers.cookie, opened.cookie);
  req.portalCookie = opened.cookie;
}

function unavailable(req, res) {
  const pathOnly = String(req.path || req.url || "").split("?")[0];
  if (isCardApiPath(pathOnly) || req.method === "POST") {
    res.status(503).json({
      ok: false,
      message: "L'application des cartes démarre ou ne répond pas. Réessayez dans quelques secondes.",
      code: "indisponible",
    });
    return;
  }
  res.status(503).type("html").send(`<!doctype html><meta charset="utf-8"><title>Cartes</title>
    <p style="font-family:Georgia,serif;color:#0c3d2e;padding:28px 24px;line-height:1.5">L'application des cartes démarre ou ne répond pas. Rechargez cette page dans quelques secondes.</p>`);
}

async function forward(req, res, targetPath, rewrite, body = null) {
  if (!(await cardReady(8_000))) return unavailable(req, res);
  const { transport, options, host } = cardTarget();
  const headers = { ...req.headers, host };
  delete headers["accept-encoding"];
  if (Buffer.isBuffer(body)) {
    headers["content-length"] = String(body.length);
    delete headers["transfer-encoding"];
  }
  const proxyReq = transport.request({
    ...options,
    method: req.method,
    path: targetPath,
    headers,
  }, (upstream) => {
    const type = String(upstream.headers["content-type"] || "");
    const cheminJs = targetPath.split("?")[0];
    // Ne pas réécrire les libs minifiées (ex. jsQR) : le rewrite casse le code et le scan QR mobile échoue.
    const libVendue = (
      /\.min\.js$/i.test(cheminJs)
      || /\/jsqr(\.min)?\.js$/i.test(cheminJs)
      || /\/qr-scanner/i.test(cheminJs)
      || /\/presence\.js$/i.test(cheminJs)
    );
    const textual = rewrite && !libVendue && (/text\/html|javascript|ecmascript/.test(type) || cheminJs.endsWith(".js"));
    const headersOut = { ...upstream.headers };
    delete headersOut["x-frame-options"];
    delete headersOut["content-security-policy"];
    if (headersOut.location) headersOut.location = rewriteLocation(String(headersOut.location));
    const cookies = [].concat(headersOut["set-cookie"] || [], req.portalCookie || []);
    if (cookies.length) headersOut["set-cookie"] = cookiesFor(req, cookies);
    if (!textual) {
      res.writeHead(upstream.statusCode || 502, headersOut);
      upstream.pipe(res);
      return;
    }
    const chunks = [];
    upstream.on("data", (chunk) => chunks.push(chunk));
    upstream.on("end", () => {
      let text = rewriteText(Buffer.concat(chunks).toString("utf8"));
      if (/text\/html/.test(type) && text.includes("barre") && req.cardEmbed !== false) {
        const style = text.includes('class="atelier')
          ? `<style>header.barre{display:none!important}html,body{height:100%!important;background:#eceff1!important}</style>`
          : EMBED_STYLE;
        text = text.replace("</head>", `${style}</head>`);
      }
      const body = Buffer.from(text);
      delete headersOut["content-length"];
      delete headersOut["transfer-encoding"];
      delete headersOut["content-encoding"];
      headersOut["content-length"] = String(body.length);
      res.writeHead(upstream.statusCode || 502, headersOut);
      res.end(body);
    });
  });
  proxyReq.on("error", () => {
    if (!res.headersSent) unavailable(req, res);
  });
  if (body) proxyReq.end(body);
  else req.pipe(proxyReq);
}

const MATRICULE_EDIT = /^\/admin\/etudiants\/(\d+)\/matricule$/;

function readBody(req, limit = 8192) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("Formulaire trop long"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sameOrigin(req) {
  const origin = req.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === req.get("host");
  } catch {
    return false;
  }
}

function matriculeOutcome(error) {
  if (error?.status === 409) return "pris";
  if (error?.status === 400) return "format";
  if (error?.status === 403) return "droit";
  return "erreur";
}

/** Un matricule changé depuis la fiche carte part de la scolarité, qui renomme ensuite la carte. */
async function interceptMatricule(req, res, user, pathOnly, renameMatricule, body) {
  const match = pathOnly.match(MATRICULE_EDIT);
  if (!match || req.method !== "POST" || !user || !renameMatricule) return null;
  const back = `${PREFIX}/admin/etudiants/${match[1]}`;
  if (!sameOrigin(req)) {
    res.status(403).type("text").send("Origine refusée");
    return true;
  }
  const form = new URLSearchParams((body || Buffer.alloc(0)).toString("utf8"));
  let outcome;
  try {
    outcome = await renameMatricule(user, form.get("ancien") || "", form.get("matricule") || "");
  } catch (error) {
    outcome = matriculeOutcome(error);
  }
  if (outcome) {
    res.redirect(303, `${back}?matricule=${outcome}`);
    return true;
  }
  return body;
}

export function attachCardPortal(app, resolveUser = () => null, { renameMatricule = null, ensureStudentCard = null } = {}) {
  app.get("/c/:jeton", (req, res) => {
    const jeton = String(req.params.jeton || "").replace(/[^A-Za-z0-9_-]/g, "");
    if (jeton.length < 16) {
      res.status(404).type("text").send("QR inconnu");
      return;
    }
    res.redirect(302, `${PREFIX}/id/${encodeURIComponent(jeton)}`);
  });
  app.use("/static", (req, res) => forward(req, res, req.originalUrl, true));
  app.use("/fonts", (req, res) => forward(req, res, req.originalUrl, false));
  app.use("/photo", (req, res) => forward(req, res, req.originalUrl, false));
  app.get("/theme.css", (req, res) => forward(req, res, req.originalUrl, false));
  app.use(PREFIX, async (req, res) => {
    // Lire le corps tout de suite : un await avant le pipe perd l'enregistrement de la carte.
    let body = null;
    if (req.method !== "GET" && req.method !== "HEAD") {
      try {
        body = await readBody(req, 12 * 1024 * 1024);
      } catch {
        if (!res.headersSent) res.status(413).type("text").send("Enregistrement trop volumineux");
        return;
      }
    }
    let tail = req.url && req.url !== "/" ? req.url : "/";
    if (!tail.startsWith("/")) tail = `/${tail}`;
    const user = await resolveUser(req);
    req.cardEmbed = Boolean(user);
    const pathOnly = tail.split("?")[0];
    if (pathOnly.startsWith("/admin/comptes") || (user && pathOnly.startsWith("/compte"))) {
      res.status(200).type("html").send(`<!doctype html><meta charset="utf-8"><title>Comptes</title>
        <script>(window.top || window).location.href = "/#finances/comptes";</script>
        <p style="font-family:Georgia,serif;color:#0c3d2e;padding:28px 24px">Les comptes se gèrent uniquement dans <a href="/#finances/comptes" target="_top">Comptes</a>.</p>`);
      return;
    }
    if (user && !portalAllowed(user, pathOnly)) {
      // Les appels scan/API attendent du JSON : une redirection HTML donne « Réponse serveur invalide ».
      if (isCardApiPath(pathOnly) || (req.method !== "GET" && req.method !== "HEAD" && pathOnly.startsWith("/presences"))) {
        res.status(403).json({ ok: false, message: "Accès refusé.", code: "role" });
        return;
      }
      res.redirect(302, PREFIX + portalHome(user));
      return;
    }
    try {
      const intercepted = await interceptMatricule(req, res, user, pathOnly, renameMatricule, body);
      if (intercepted === true) return;
      if (Buffer.isBuffer(intercepted)) body = intercepted;
      if (req.method === "POST" && pathOnly === "/login" && ensureStudentCard) {
        const identifiant = String(new URLSearchParams(body.toString("utf8")).get("identifiant") || "").trim();
        if (/^[A-Za-z0-9][A-Za-z0-9-]{2,30}$/.test(identifiant)) {
          await ensureStudentCard(identifiant).catch(() => false);
        }
      }
    } catch {
      if (!res.headersSent) res.status(400).type("text").send("Formulaire illisible");
      return;
    }
    if (!(await cardReady(8_000))) return unavailable(req, res);
    ensureCardSession(req, user).then(() => {
      if (res.headersSent) return;
      if (user && (pathOnly === "/" || pathOnly === "/login" || tail.startsWith("/login?"))) {
        tail = portalHome(user);
      }
      forward(req, res, tail, true, body);
    }).catch(() => {
      if (!res.headersSent) unavailable(req, res);
    });
  });
}
