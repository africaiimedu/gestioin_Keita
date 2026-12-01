const app = document.querySelector("#app");
function newKey() {
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
const state = { user: null, screen: "tableau", suite: "finances", carte: "etudiants", demo: null, catalog: null, idempotencyKey: newKey(), studentPage: 1, trail: [] };

const labels = {
  licence: "Licence", master: "Master", tech: "Tech Ingénieur",
  bachelor: "Bachelor", bachelor_1: "Bachelor 1", bachelor_2: "Bachelor 2", bachelor_3: "Bachelor 3",
  master_1: "Master 1", master_2: "Master 2",
  cpi_1: "CPI 1", cpi_2: "CPI 2", miage_1: "MIAGE 1", miage_2: "MIAGE 2", miage_3: "MIAGE 3",
  actif: "Actif", suspendu: "Suspendu", archive: "Archivé",
  active: "Carte active", limited: "Carte limitée", suspended: "Carte suspendue",
  super_admin: "Super admin", admin: "Admin", gestionnaire: "Gestionnaire",
};

const schools = [
  "AFRICAIIM Business School",
  "AFRICAIIM Tech",
  "AFRICAIIM École de Droit et Sciences Politiques",
  "AFRICAIIM Sup de Com",
  "AFRICAIIM Expertise Comptable",
  "AFRICAIIM Carrières Bancaires",
];

const months = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

function levelLabel(code) {
  if (/^(cpi|miage)_\d$/.test(String(code))) return labels[code];
  const year = { bachelor_1: "1re année", bachelor_2: "2e année", bachelor_3: "3e année", master_1: "1re année", master_2: "2e année" }[code];
  if (code === "bachelor" || String(code).startsWith("bachelor_")) return year ? `Bachelor · ${year}` : "Bachelor";
  if (code === "master" || code === "master_1" || code === "master_2") return year ? `Master · ${year}` : "Master";
  return labels[code] || code;
}

function notifyOverpay(message) {
  let dialog = document.querySelector("#overpay-dialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "overpay-dialog";
    dialog.className = "sheet notice";
    dialog.setAttribute("closedby", "none");
    document.body.appendChild(dialog);
    dialog.addEventListener("cancel", (event) => event.preventDefault());
  }
  dialog.innerHTML = `<form>
      <div class="dialog-head"><h2>Montant trop élevé</h2><button class="dialog-close" type="button" id="close-overpay">Fermer</button></div>
      <p>${esc(message)}</p>
      <button class="btn" id="ok-overpay" type="button">Fermer</button>
    </form>`;
  dialog.querySelector("#close-overpay").addEventListener("click", () => dialog.close());
  dialog.querySelector("#ok-overpay").addEventListener("click", () => dialog.close());
  if (!dialog.open) dialog.showModal();
}

function saved(message) {
  let box = document.querySelector("#saved-toast");
  if (!box) {
    box = document.createElement("p");
    box.id = "saved-toast";
    box.setAttribute("role", "status");
    document.body.appendChild(box);
  }
  box.replaceChildren();
  const mark = document.createElement("span");
  mark.setAttribute("aria-hidden", "true");
  mark.textContent = "✓";
  box.append(mark, document.createTextNode(message));
  box.hidden = false;
  box.classList.remove("is-leaving");
  requestAnimationFrame(() => box.classList.add("is-visible"));
  clearTimeout(saved.timer);
  clearTimeout(saved.hide);
  saved.timer = setTimeout(() => {
    box.classList.remove("is-visible");
    box.classList.add("is-leaving");
    saved.hide = setTimeout(() => { box.hidden = true; }, 320);
  }, 2200);
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
function grouped(value) {
  const amount = Math.trunc(Number(value) || 0);
  const sign = amount < 0 ? "-" : "";
  const body = Math.abs(amount).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${sign}${body}`;
}
function gnf(value) {
  return `${grouped(value)} GNF`;
}
function monthLabel(value) {
  const [year, month] = String(value).split("-");
  const name = months[Number(month) - 1];
  return name ? `${name} ${year}` : value;
}

function forecastShare(item) {
  const left = Math.max(0, Number(item.amount) || 0);
  const due = Math.max(Number(item.due) || left, 1);
  return Math.min(100, Math.round(left / due * 100));
}
function sortSchools(items) {
  return [...items].sort((a, b) => {
    const left = schools.indexOf(a.program);
    const right = schools.indexOf(b.program);
    return (left < 0 ? 99 : left) - (right < 0 ? 99 : right);
  });
}
async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", "X-Africaiim": "1", ...(options.headers || {}) },
  });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { error: "Réponse illisible" }; }
  if (response.status === 401 && !url.endsWith("/connexion")) {
    state.user = null;
    render();
    throw Object.assign(new Error(data.error || "Connexion requise"), { status: 401, data });
  }
  if (!response.ok) {
    const error = new Error(data.error || "Erreur");
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

function allowed(code) {
  const rights = state.user?.rights || [];
  if (rights.includes("*") || rights.includes(code)) return true;
  if (code === "cards.presence" && rights.includes("cards.manage")) return true;
  return false;
}

function carteGroups() {
  return [
    ["Cartes", [
      ["etudiants", "Étudiants", "/portail/cartes/admin/etudiants"],
      ["personnel", "Badges personnel", "/portail/cartes/admin/personnel"],
      ["atelier", "Atelier étudiants", "/portail/cartes/admin"],
      ["atelier-personnel", "Atelier personnel", "/portail/cartes/admin/atelier-personnel"],
      ["impression", "Impression", "/portail/cartes/admin/impression"],
      ["lot", "Lot d'impression", "/portail/cartes/admin/lot"],
      ["import", "Import", "/portail/cartes/admin/import"],
      ["journal", "Journal", "/portail/cartes/admin/journal"],
    ]],
    ["Cuisine", [
      ["cantine", "Cantine", "/portail/cartes/cantine"],
      ["gestion", "Gestion cuisine", "/portail/cartes/cantine/gestion"],
      ["menu", "Menu", "/portail/cartes/cantine/menu"],
      ["commandes", "Commandes", "/portail/cartes/cantine/commandes"],
      ["recus", "Reçus", "/portail/cartes/cantine/recus"],
      ["abonnes", "Abonnés", "/portail/cartes/cantine/abonnes"],
      ["rapport", "Rapport", "/portail/cartes/cantine/rapport"],
    ]],
    ["Liens", [
      ["controle", "Contrôle", "/portail/cartes/securite"],
      ["presences", "Présences", "/portail/cartes/presences/scanner"],
      ["presences-rapports", "Rapports présences", "/portail/cartes/presences/rapports"],
    ]],
  ];
}

function findCarte(id) {
  for (const [, items] of carteGroups()) {
    const found = items.find((item) => item[0] === id);
    if (found) return { id: found[0], label: found[1], path: found[2] };
  }
  return findCarte("etudiants");
}

function financeGroups() {
  const groups = [
    ["Pilotage", [
      (allowed("dashboard.read") || allowed("dashboard.counts")) && ["tableau", "Tableau de bord"],
    ]],
    ["Scolarité", [
      (allowed("student.read") || allowed("student.write")) && ["etudiants", "Étudiants"],
      allowed("payment.create") && ["paiement", "Encaisser"],
      allowed("student.read") && ["retards", "Relances"],
      allowed("student.read") && ["costumes", "Costumes"],
    ]],
    ["Caisse", [
      allowed("report.read") && ["journal", "Journal de caisse"],
      allowed("audit.read") && ["audit", "Journal d'audit"],
    ]],
    ["Réglages", [
      (allowed("fee.write") || allowed("settings.write")) && ["parametres", "Tarifs"],
    ]],
  ];
  return groups.map(([label, items]) => [label, items.filter(Boolean)]).filter(([, items]) => items.length);
}

function nav() {
  return financeGroups().flatMap(([, items]) => items);
}

function seesMoney() {
  return allowed("dashboard.read");
}

function staffHome() {
  if (allowed("dashboard.read") || allowed("dashboard.counts")) return { suite: "finances", screen: "tableau" };
  if (nav().length) return { suite: "finances", screen: nav()[0][0] };
  if (allowed("expense.write")) return { suite: "finances", screen: "depenses" };
  if (allowed("cards.manage")) return { suite: "cartes", carte: "etudiants", cartePath: findCarte("etudiants").path };
  if (allowed("cards.presence")) return { suite: "cartes", carte: "presences", cartePath: findCarte("presences").path };
  if (allowed("kitchen.manage")) return { suite: "cartes", carte: "cantine", cartePath: findCarte("cantine").path };
  return { suite: "finances", screen: "comptes" };
}

function openHome() {
  Object.assign(state, { studentId: undefined }, staffHome());
}

function placeAllowed() {
  if (state.suite === "cartes") {
    const kitchen = ["cantine", "gestion", "menu", "commandes", "recus", "abonnes", "rapport"].includes(state.carte);
    const presence = ["presences", "presences-rapports"].includes(state.carte);
    const controle = state.carte === "controle";
    if (kitchen) return allowed("kitchen.manage");
    if (presence) return allowed("cards.presence");
    if (controle) return allowed("cards.manage") || allowed("cards.presence");
    return allowed("cards.manage");
  }
  if (state.screen === "tableau") return allowed("dashboard.read") || allowed("dashboard.counts");
  if (state.screen === "depenses") return allowed("expense.write");
  if (state.screen === "comptes") return true;
  if (state.screen === "fiche") return allowed("student.read") || allowed("student.write");
  return nav().some(([id]) => id === state.screen);
}

function openHomeIfNeeded() {
  if (placeAllowed()) return false;
  openHome();
  rememberPlace();
  syncChrome();
  return true;
}

function passwordIssue(password) {
  const value = String(password || "");
  const ok = value.length >= 6 && /[A-ZÀ-ÖØ-Þ]/.test(value) && /[a-zà-öø-ÿ]/.test(value) && /\d/.test(value) && /[^A-Za-zÀ-ÖØ-öø-ÿ0-9]/.test(value);
  return ok ? "" : "Le mot de passe doit contenir au moins 6 caractères, dont une majuscule, une minuscule, un chiffre et un caractère spécial.";
}

function pageTitle() {
  if (state.suite === "finances" && state.screen === "comptes") return "Comptes";
  if (state.suite === "finances" && state.screen === "fiche") return "Fiche étudiant";
  if (state.suite === "finances" && state.screen === "depenses") return "Dépenses et décharges";
  if (state.suite === "cartes") {
    const page = findCarte(state.carte);
    return page.id === "atelier" ? "Atelier cartes" : page.label;
  }
  const item = nav().find(([id]) => id === state.screen);
  return item ? item[1] : "Scolarité";
}

const MENU_ICONS = {
  chart: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  people: "M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6M22 19v-1a4 4 0 0 0-3-3.9M16 4.1a3 3 0 0 1 0 5.8",
  cash: "M2 7h20v10H2zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M6 12h.01M18 12h.01",
  bell: "M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0",
  book: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5zM8 7h8M8 11h6",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10M9 12l2 2 4-4",
  tag: "M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8M7 7h.01",
  card: "M2 5h20v14H2zM2 10h20M6 15h4",
  brush: "M9.1 11.9 4 17v3h3l5.1-5.1M14 4l6 6-6.9 6.9-6-6zM16.5 1.5l6 6",
  print: "M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v8H6z",
  stack: "M12 2 2 7l10 5 10-5zM2 17l10 5 10-5M2 12l10 5 10-5",
  upload: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  plate: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8",
  menu: "M3 3h18v18H3zM7 8h10M7 12h10M7 16h6",
  bag: "M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4zM3 6h18M16 10a4 4 0 0 1-8 0",};
const MENU_INFO = {
  "screen:tableau": ["chart", "Encaissements et recouvrement"],
  "screen:etudiants": ["people", "Fiches et situation de paiement"],
  "screen:paiement": ["cash", "Enregistrer un paiement"],
  "screen:retards": ["bell", "Étudiants à relancer"],
  "screen:costumes": ["bag", "Costumes payés et non payés"],
  "screen:journal": ["book", "Encaissements du jour"],
  "screen:audit": ["shield", "Qui a fait quoi, et quand"],
  "screen:parametres": ["tag", "Frais par école et par niveau"],  "carte:etudiants": ["card", "Fiches et statut des cartes"],
  "carte:atelier": ["brush", "Composer le modèle de carte"],
  "carte:impression": ["print", "Imprimer une carte"],
  "carte:lot": ["stack", "Imprimer une école entière"],
  "carte:import": ["upload", "Ajouter des étudiants par fichier"],
  "carte:journal": ["list", "Historique des cartes"],
  "carte:cantine": ["plate", "Valider les repas par QR"],
  "carte:gestion": ["list", "Stock, achats et caisse de la cuisine"],
  "carte:menu": ["menu", "Plats, boissons et prix"],
  "carte:commandes": ["bag", "Commandes en cours"],
  "carte:recus": ["list", "Reçus de la cantine"],
  "carte:abonnes": ["people", "Liste des abonnés à télécharger"],
  "carte:rapport": ["chart", "Totaux de la cuisine"],
  "carte:controle": ["shield", "Vérifier un badge"],
  "carte:presences": ["people", "Pointer les présences par QR"],
  "carte:presences-rapports": ["chart", "Présents, absents et taux"],
};

function menuIcon(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${MENU_ICONS[name] || MENU_ICONS.list}"/></svg>`;
}

function dropHtml(label, items, attr, current) {
  if (!items.length) return "";
  const here = items.some(([id]) => id === current);
  return `<div class="nav-group${here ? " has-current" : ""}">
      <button type="button" class="nav-drop${here ? " actif" : ""}" data-landing-${attr}="${items[0][0]}" aria-expanded="false" aria-haspopup="true">${label}</button>
      <div class="nav-menu" role="menu"><p class="nav-menu-title">${label}</p>${items.map(([id, name]) => {
        const [icon, hint] = MENU_INFO[`${attr}:${id}`] || ["list", ""];
        return `<button type="button" role="menuitem" data-${attr}="${id}" class="${current === id ? "active" : ""}">
          <span class="nav-ico">${menuIcon(icon)}</span>
          <span class="nav-txt"><strong>${name}</strong>${hint ? `<small>${hint}</small>` : ""}</span>
        </button>`;
      }).join("")}</div>
    </div>`;
}

function closeMenus() {
  document.querySelectorAll(".nav-group").forEach((group) => {
    if (group.classList.contains("is-open") || group.matches(":hover")) group.classList.add("is-dismissed");
    group.classList.remove("is-open");
    group.querySelector(".nav-drop")?.setAttribute("aria-expanded", "false");
  });
}

function matchCarte(path) {
  const clean = String(path || "").split("?")[0];
  const items = carteGroups().flatMap(([, list]) => list);
  const found = items
    .filter((item) => clean === item[2] || clean.startsWith(`${item[2]}/`))
    .sort((a, b) => b[2].length - a[2].length)[0];
  return found ? found[0] : "";
}

function restorePlace() {
  const raw = location.hash.replace(/^#/, "");
  if (raw.startsWith("cartes/")) {
    const tail = raw.slice("cartes/".length).replace(/^\//, "");
    state.suite = "cartes";
    state.cartePath = `/portail/cartes/${tail}`;
    state.carte = matchCarte(state.cartePath) || "etudiants";
    if (!placeAllowed()) openHome();
    return;
  }
  if (!raw.startsWith("finances/")) return;
  const [screen, id] = raw.slice("finances/".length).split("/");
  const known = ["tableau", "etudiants", "paiement", "journal", "retards", "costumes", "audit", "parametres", "depenses", "comptes", "fiche"];
  if (!known.includes(screen)) return;
  state.suite = "finances";
  state.screen = screen;
  if (screen === "fiche" && id) state.studentId = Number(id);
  if (!placeAllowed()) openHome();
}

function rememberPlace() {
  if (!state.user || state.user.mustChangePassword) return;
  const hash = state.suite === "cartes"
    ? `cartes/${(state.cartePath || findCarte(state.carte).path).replace(/^\/portail\/cartes\/?/, "")}`
    : `finances/${state.screen}${state.screen === "fiche" && state.studentId ? `/${state.studentId}` : ""}`;
  const next = `#${hash}`;
  if (location.hash !== next) history.replaceState(null, "", next);
}

function watchCarteFrame(frame) {
  frame.addEventListener("load", () => {
    try {
      const loc = frame.contentWindow.location;
      const path = `${loc.pathname}${loc.search}`;
      if (!path.startsWith("/portail/cartes/") || path.includes("/login")) return;
      state.cartePath = path;
      const matched = matchCarte(path);
      if (matched) state.carte = matched;
      rememberPlace();
      syncChrome();
    } catch { /* la page embarquée n'est pas encore lisible */ }
  });
}

async function boot() {
  try { state.user = (await api("/api/moi")).user; } catch { state.user = null; }
  state.demo = await fetch("/api/demo").then((response) => response.json());
  if (state.user) {
    restorePlace();
    if (!placeAllowed()) openHome();
  }
  render();
  window.addEventListener("hashchange", () => {
    if (!state.user || state.user.mustChangePassword) return;
    restorePlace();
    if (!placeAllowed()) openHome();
    render();
  });
}

function stopDashboard() {
  clearInterval(state.dashRefresh);
  clearTimeout(state.dashClock);
}

function render() {
  stopDashboard();
  app.innerHTML = !state.user ? loginHtml() : state.user.mustChangePassword ? passwordGate() : shell();
  bind();
  rememberPlace();
}

const EYE_OPEN = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="2.6" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>`;
const EYE_SHUT = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="2.6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M4 20 20 4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;

/** Chaque champ mot de passe reçoit un œil pour l'afficher ou le masquer. */
function addPasswordEye(input) {
  if (input.dataset.eye || input.closest(".acc-pass")) return;
  input.dataset.eye = "1";
  const row = document.createElement("span");
  row.className = "password-row";
  input.replaceWith(row);
  row.append(input);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "eye";
  row.append(button);
  const paint = () => {
    const shown = input.type === "text";
    const label = shown ? "Masquer le mot de passe" : "Afficher le mot de passe";
    button.innerHTML = shown ? EYE_SHUT : EYE_OPEN;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", String(shown));
    button.title = label;
  };
  button.addEventListener("click", () => {
    input.type = input.type === "password" ? "text" : "password";
    paint();
    input.focus();
  });
  paint();
}

const eyeAllPasswords = () => document.querySelectorAll('input[type="password"]:not([data-eye])').forEach(addPasswordEye);
new MutationObserver(eyeAllPasswords).observe(document.body, { childList: true, subtree: true });
eyeAllPasswords();

function passwordGate() {
  return `<div class="login-photo"><div class="login-stack">
      <section class="login-card">
        <img class="brand-logo" src="/logo.png?v=clair" alt="Université AFRICAIIM">
        <p class="lead">Première connexion. Remplacez le mot de passe provisoire avant d'entrer.</p>
        <form id="first-password">
          <label>Nouveau mot de passe</label>
          <input name="next" type="password" autocomplete="new-password" required>
          <label>Confirmez le mot de passe</label>
          <input name="confirm" type="password" autocomplete="new-password" required>
          <p class="muted">Au moins 6 caractères, avec une majuscule, une minuscule, un chiffre et un caractère spécial.</p>
          <p id="first-error" class="error" hidden></p>
          <button class="btn" type="submit">Enregistrer mon mot de passe</button>
        </form>
        <button class="btn secondary" data-logout type="button">Sortir</button>
      </section>
    </div></div>`;
}

function loginHtml() {
  return `<div class="login-photo"><div class="login-stack">
      <section class="login-card">
        <img class="brand-logo" src="/logo.png?v=clair" alt="Université AFRICAIIM">
        <p class="lead">Connectez-vous à votre compte pour accéder à votre espace d'apprentissage.</p>
        <div class="login-glass is-open">
          <button class="welcome-toggle" id="welcome-toggle" type="button" aria-expanded="true">
            <span>Bienvenue à la gestion<br>de l'Université AFRICAIIM</span>
            <svg class="chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 14.5 12 8.5l6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="login-fold"><div class="login-fold-inner">
            <form id="login-form">
              <label>Nom d'utilisateur ou e-mail</label>
              <input name="email" type="text" autocomplete="username" required placeholder="prenom.nom ou e-mail">
              <label>Mot de passe</label>
              <input name="password" type="password" autocomplete="current-password" placeholder="Saisissez votre mot de passe" required>
              <label id="totp-row" hidden>Code de vérification<input name="totp" inputmode="numeric" autocomplete="one-time-code"></label>
              <p class="forgot"><button type="button" id="forgot">Mot de passe oublié ?</button></p>
              <p id="forgot-note" class="muted" hidden>Contactez la scolarité pour recevoir un nouveau mot de passe.</p>
              <p id="login-error" class="error" hidden></p>
              <button class="btn" type="submit">Se connecter</button>
            </form>
          </div></div>
        </div>
      </section>
      <button class="login-extra cookies" id="cookies-toggle" type="button">Avis sur les cookies</button>
      <p id="cookies-note" class="login-menu" hidden>Un cookie de session garde la connexion ouverte. Aucun cookie publicitaire.</p>
    </div></div>`;
}

function financeOnly() {
  return (nav().length > 0 || allowed("expense.write"))
    && !allowed("cards.manage")
    && !allowed("cards.presence")
    && !allowed("kitchen.manage");
}

function expensesButton(current) {
  if (!allowed("expense.write")) return "";
  return `<button type="button" data-screen="depenses" class="${current === "depenses" ? "actif" : ""}">Dépenses</button>`;
}

function accountsButton(current) {
  return `<button type="button" data-screen="comptes" class="${current === "comptes" ? "actif" : ""}">Comptes</button>`;
}

function financeBar(current) {
  const groups = financeGroups().map(([label, items]) => {
    if (items.length === 1) {
      const [id, name] = items[0];
      return `<button type="button" data-screen="${id}" class="${current === id ? "actif" : ""}">${name}</button>`;
    }
    return dropHtml(label, items, "screen", current);
  }).join("");
  return `${groups}${expensesButton(current)}${accountsButton(current)}`;
}

function shell() {
  const financeCurrent = state.suite === "finances" ? state.screen : "";
  const carteCurrent = state.suite === "cartes" ? state.carte : "";
  const onlyFinance = financeOnly();
  const cartes = allowed("cards.manage") ? carteGroups()[0][1].map(([id, name]) => [id, name]) : [];
  const cuisine = allowed("kitchen.manage") ? carteGroups()[1][1].map(([id, name]) => [id, name]) : [];
  const liens = (allowed("cards.manage") || allowed("cards.presence"))
    ? carteGroups()[2][1].filter(([id]) => id === "controle").map(([id, name]) => [id, name])
    : [];
  const presences = allowed("cards.presence")
    ? carteGroups()[2][1].filter(([id]) => id === "presences" || id === "presences-rapports")
    : [];
  const menu = onlyFinance
    ? financeBar(financeCurrent)
    : `${dropHtml("Finances", nav(), "screen", financeCurrent)}
        ${expensesButton(financeCurrent)}
        ${accountsButton(financeCurrent)}
        ${dropHtml("Cartes", cartes, "carte", carteCurrent)}
        ${dropHtml("Cuisine", cuisine, "carte", carteCurrent)}
        ${dropHtml("Présences", presences, "carte", carteCurrent)}
        ${liens.map(([id, name]) => `<button type="button" data-carte="${id}" class="${carteCurrent === id ? "actif" : ""}">${name}</button>`).join("")}`;
  const accueil = isHomeScreen();
  return `<div class="shell">
    <header class="app-top${onlyFinance ? " finance-bar" : ""}">
      <div class="barre-gauche">
        <button type="button" class="touche-retour" id="touche-retour"${accueil ? " hidden" : ""}>← Retour</button>
        <button type="button" class="puce-logo" data-home aria-label="Accueil"><img src="/logo.png?v=clair" alt="Université AFRICAIIM"></button>
      </div>
      <strong class="titre-barre" id="titre-barre">${esc(pageTitle())}</strong>
      <nav aria-label="Menu" id="main-nav">
        <div class="drawer-head"><span><small>Connecté</small><strong>${esc(state.user?.name || "")}</strong></span><button type="button" class="drawer-close" data-close-menu aria-label="Fermer le menu">Fermer</button></div>
        ${menu}<button type="button" class="lien${onlyFinance ? " drawer-only" : ""}" data-logout>Quitter</button></nav>
      ${onlyFinance ? `<button type="button" class="lien" data-logout>Quitter</button>` : ""}
      <button type="button" class="nav-toggle" id="nav-toggle" aria-label="Ouvrir le menu" aria-expanded="false" aria-controls="main-nav"><span></span><span></span><span></span></button>
    </header>
    <main id="screen"><p>Chargement…</p></main>
    <div class="nav-scrim" data-close-menu></div>
    ${mobileTabs(financeCurrent, carteCurrent)}</div>`;
}

function mobileTabs(financeCurrent, carteCurrent) {
  const finance = nav().filter(([id]) => ["tableau", "etudiants", "paiement", "retards", "journal"].includes(id)).slice(0, 4)
    .map(([id, name]) => ({ attr: "screen", id, name: { tableau: "Accueil", paiement: "Encaisser" }[id] || name, on: financeCurrent === id }));
  const cartes = carteGroups().slice(0, 2).flatMap(([group, items]) => items
    .filter(() => allowed(group === "Cartes" ? "cards.manage" : "kitchen.manage"))
    .map(([id, name]) => ({ attr: "carte", id, name, on: carteCurrent === id })));
  const cuisine = cartes.filter((tab) => tab.id === "cantine" || tab.id === "gestion");
  const tabs = [...cuisine, ...finance, ...cartes.filter((tab) => !cuisine.includes(tab))].slice(0, 4);
  if (!tabs.length) return "";
  return `<nav class="tabbar" aria-label="Accès rapide" style="--tabs:${tabs.length + 1}">
    ${tabs.map((tab) => {
      const [icon] = MENU_INFO[`${tab.attr}:${tab.id}`] || ["list"];
      return `<button type="button" data-${tab.attr}="${tab.id}" class="${tab.on ? "actif" : ""}">${menuIcon(icon)}<span>${esc(tab.name)}</span></button>`;
    }).join("")}
    <button type="button" data-open-menu aria-controls="main-nav"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg><span>Menu</span></button>
  </nav>`;
}

function setDrawer(open) {
  document.body.classList.toggle("menu-open", open);
  document.querySelector("#nav-toggle")?.setAttribute("aria-expanded", open ? "true" : "false");
}

function bindMenu(root) {
  root.querySelectorAll("[data-home]").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    closeMenus();
    button.blur();
    navigate({ studentId: "", ...staffHome() }, { force: true });
  }));
  root.querySelectorAll("[data-suite]").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    navigate({ suite: button.dataset.suite }, { force: true });
  }));
  root.querySelectorAll("[data-carte]").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    closeMenus();
    button.blur();
    navigate({ suite: "cartes", carte: button.dataset.carte }, { force: true });
  }));
  root.querySelectorAll("[data-screen]").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    closeMenus();
    button.blur();
    navigate({ suite: "finances", screen: button.dataset.screen }, { force: true });
  }));
  root.querySelectorAll(".nav-group").forEach((group) => group.addEventListener("mouseleave", () => {
    group.classList.remove("is-dismissed");
  }));
  root.querySelectorAll(".nav-drop").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    closeMenus();
    button.blur();
    if (button.dataset.landingScreen) {
      navigate({ suite: "finances", screen: button.dataset.landingScreen }, { force: true });
      return;
    }
    if (button.dataset.landingCarte) {
      navigate({ suite: "cartes", carte: button.dataset.landingCarte }, { force: true });
    }
  }));
}

function isHomeScreen() {
  const home = staffHome();
  if (home.suite === "cartes") return state.suite === "cartes" && state.carte === home.carte;
  return state.suite === "finances" && state.screen === home.screen && !state.studentId;
}

function placeNow() {
  return {
    suite: state.suite,
    screen: state.screen,
    carte: state.carte,
    cartePath: state.cartePath || "",
    studentId: state.studentId || "",
  };
}

function samePlace(a, b) {
  if (!a || !b) return false;
  return a.suite === b.suite
    && a.screen === b.screen
    && a.carte === b.carte
    && String(a.cartePath || "") === String(b.cartePath || "")
    && String(a.studentId || "") === String(b.studentId || "");
}

function syncBackButton() {
  const bouton = document.querySelector("#touche-retour");
  if (bouton) bouton.hidden = isHomeScreen();
}

function goBack() {
  const ici = placeNow();
  while (state.trail.length && samePlace(state.trail[state.trail.length - 1], ici)) state.trail.pop();
  const prev = state.trail.pop();
  if (!prev) {
    navigate({ studentId: "", ...staffHome() }, { silent: true, force: true });
    return;
  }
  navigate(prev, { silent: true });
}

function syncChrome() {
  const titre = document.querySelector("#titre-barre");
  if (titre) titre.textContent = pageTitle();
  syncBackButton();
  const navEl = document.querySelector(".app-top nav");
  if (!navEl) return;
  navEl.querySelectorAll(".nav-group").forEach((group) => {
    let here = false;
    group.querySelectorAll("[data-screen], [data-carte]").forEach((button) => {
      const on = button.dataset.screen
        ? state.suite === "finances" && button.dataset.screen === state.screen
        : state.suite === "cartes" && button.dataset.carte === state.carte;
      button.classList.toggle("active", on);
      if (on) here = true;
    });
    group.classList.toggle("has-current", here);
    group.querySelector(".nav-drop")?.classList.toggle("actif", here);
  });
  navEl.querySelectorAll(":scope > [data-carte]").forEach((button) => {
    button.classList.toggle("actif", state.suite === "cartes" && button.dataset.carte === state.carte);
  });
  navEl.querySelectorAll(":scope > [data-screen]").forEach((button) => {
    button.classList.toggle("actif", state.suite === "finances" && button.dataset.screen === state.screen);
  });
  document.querySelectorAll(".tabbar [data-screen], .tabbar [data-carte]").forEach((button) => {
    const on = button.dataset.screen
      ? state.suite === "finances" && button.dataset.screen === state.screen
      : state.suite === "cartes" && button.dataset.carte === state.carte;
    button.classList.toggle("actif", on);
  });
  closeMenus();
  setDrawer(false);
}

/** Sur téléphone, chaque ligne de tableau devient une carte : chaque cellule reçoit le titre de sa colonne. */
function labelTables(root) {
  root.querySelectorAll("table").forEach((table) => {
    const rows = [...(table.tHead?.rows || [])];
    if (!rows.length) return;
    const columns = [];
    rows.forEach((row) => {
      let index = 0;
      [...row.cells].forEach((cell) => {
        const text = cell.textContent.trim();
        for (let span = 0; span < (cell.colSpan || 1); span += 1) {
          columns[index] = columns[index] || [];
          if (text && !columns[index].includes(text)) columns[index].push(text);
          index += 1;
        }
      });
    });
    const labels = columns.map((parts) => (parts || []).join(" · "));
    table.classList.add("rows-as-cards");
    [...table.tBodies].forEach((body) => [...body.rows].forEach((row) => {
      let index = 0;
      [...row.cells].forEach((cell) => {
        if (!cell.hasAttribute("data-label")) cell.setAttribute("data-label", labels[index] || "");
        index += cell.colSpan || 1;
      });
    }));
  });
}

function watchTables() {
  let pending = 0;
  const run = () => {
    pending = 0;
    labelTables(document);
  };
  new MutationObserver(() => {
    if (!pending) pending = requestAnimationFrame(run);
  }).observe(document.body, { childList: true, subtree: true });
}

function navigate(patch, opts = {}) {
  const before = placeNow();
  const suiteChanged = Boolean(patch.suite && patch.suite !== state.suite);
  if (patch.suite) state.suite = patch.suite;
  if (patch.screen) state.screen = patch.screen;
  if ("studentId" in patch) state.studentId = patch.studentId;
  if (opts.silent) {
    if (patch.carte) state.carte = patch.carte;
    if ("cartePath" in patch) state.cartePath = patch.cartePath || (patch.carte ? findCarte(patch.carte).path : state.cartePath);
  } else if (patch.carte) {
    state.carte = patch.carte;
    state.cartePath = findCarte(patch.carte).path;
  }
  if (!opts.silent && !samePlace(before, placeNow())) {
    state.trail.push(before);
    if (state.trail.length > 40) state.trail.shift();
  }
  if (state.suite !== "finances" || state.screen !== "tableau") stopDashboard();
  rememberPlace();
  syncChrome(suiteChanged);
  if (state.suite === "cartes" && !suiteChanged && !opts.force) {
    const frame = document.querySelector(".carte-frame");
    const page = findCarte(state.carte);
    const dest = state.cartePath || page.path;
    if (frame) {
      frame.title = page.label;
      frame.src = dest;
      return;
    }
  }
  openScreen();
}

function bind() {
  bindMenu(document);
  if (!document.documentElement.dataset.menus) {
    document.documentElement.dataset.menus = "1";
    document.addEventListener("click", () => closeMenus());
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      closeMenus();
      setDrawer(false);
    });
    watchTables();
  }
  document.querySelector("#touche-retour")?.addEventListener("click", goBack);
  document.querySelectorAll("[data-logout]").forEach((button) => button.addEventListener("click", async () => {
    setDrawer(false);
    await api("/api/deconnexion", { method: "POST", body: "{}" });
    state.user = null;
    state.trail = [];
    history.replaceState(null, "", location.pathname);
    render();
  }));
  document.querySelectorAll("#nav-toggle, [data-open-menu]").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    setDrawer(!document.body.classList.contains("menu-open"));
  }));
  document.querySelectorAll("[data-close-menu]").forEach((element) => element.addEventListener("click", () => setDrawer(false)));
  if (!state.user) setDrawer(false);
  document.querySelector("#login-form")?.addEventListener("submit", onLogin);
  document.querySelector("#first-password")?.addEventListener("submit", onFirstPassword);
  document.querySelector("#welcome-toggle")?.addEventListener("click", () => {
    const glass = document.querySelector(".login-glass");
    const open = glass.classList.toggle("is-open");
    document.querySelector("#welcome-toggle").setAttribute("aria-expanded", open ? "true" : "false");
  });
  document.querySelector("#forgot")?.addEventListener("click", () => {
    const note = document.querySelector("#forgot-note");
    note.hidden = !note.hidden;
  });
  document.querySelector("#cookies-toggle")?.addEventListener("click", () => {
    const note = document.querySelector("#cookies-note");
    note.hidden = !note.hidden;
  });
  if (state.user) openScreen();
}

async function onFirstPassword(event) {
  event.preventDefault();
  const form = event.target;
  const error = document.querySelector("#first-error");
  error.hidden = true;
  if (form.next.value !== form.confirm.value) {
    error.hidden = false;
    error.textContent = "Les deux mots de passe ne sont pas identiques.";
    return;
  }
  const weak = passwordIssue(form.next.value);
  if (weak) {
    error.hidden = false;
    error.textContent = weak;
    return;
  }
  try {
    const data = await api("/api/compte/mot-de-passe", { method: "POST", body: JSON.stringify({ next: form.next.value }) });
    state.user = data.user;
    if (!location.hash) openHome();
    render();
  } catch (caught) {
    error.hidden = false;
    error.textContent = caught.message;
  }
}

function portalLocation(value) {
  if (!value) return "";
  try {
    const url = new URL(value, location.origin);
    let path = url.pathname + url.search;
    if (path.startsWith("/portail/cartes") || path.startsWith("/static/") || path.startsWith("/#")) return path;
    if (path.startsWith("/") && !path.startsWith("//")) return `/portail/cartes${path}`;
  } catch { /* ignore */ }
  return value;
}

async function onLogin(event) {
  event.preventDefault();
  const formEl = event.target;
  const submit = formEl.querySelector("[type=submit]");
  const form = new FormData(formEl);
  const error = document.querySelector("#login-error");
  error.hidden = true;
  if (submit) submit.disabled = true;
  try {
    const data = await api("/api/connexion", { method: "POST", body: JSON.stringify(Object.fromEntries(form)) });
    state.user = data.user;
    if (location.hash) restorePlace();
    else openHome();
    if (!placeAllowed()) openHome();
    render();
  } catch (caught) {
    if (caught.data?.totpRequired) {
      const row = document.querySelector("#totp-row");
      if (row) row.hidden = false;
      error.hidden = false;
      error.textContent = "Entrez le code de vérification, puis reconnectez-vous.";
      if (submit) submit.disabled = false;
      formEl.querySelector("[name=totp]")?.focus();
      return;
    }
    const identifiant = String(form.get("email") || "").trim();
    const looksStaff = /@/.test(identifiant) || identifiant.includes(".") || /^admin2$/i.test(identifiant);
    if (!looksStaff && identifiant && await studentLogin(identifiant, String(form.get("password") || "")).catch(() => false)) return;
    error.hidden = false;
    error.textContent = caught.message;
    if (submit) submit.disabled = false;
  }
}

async function studentLogin(email, password) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  const asPortal = (response) => {
    const loc = response.headers.get("location") || (response.url ? new URL(response.url, location.origin).pathname : "");
    if (!loc || /\/login\/?$/.test(loc.split("?")[0])) return "";
    return portalLocation(loc);
  };
  try {
    const page = await fetch("/portail/cartes/login", { credentials: "same-origin", redirect: "manual", signal: ctrl.signal });
    const already = asPortal(page);
    if (already) {
      location.href = already;
      return true;
    }
    const csrf = (await page.text()).match(/name="csrf" value="([^"]+)"/)?.[1];
    if (!csrf) return false;
    const sent = await fetch("/portail/cartes/login", {
      method: "POST",
      credentials: "same-origin",
      redirect: "manual",
      signal: ctrl.signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ identifiant: email, mot_de_passe: password, csrf, suivant: "" }),
    });
    const next = asPortal(sent);
    if (!next) return false;
    location.href = next;
    return true;
  } finally {
    clearTimeout(timer);
  }
}

async function openScreen() {
  const screen = document.querySelector("#screen");
  if (!screen) return;
  if (state.suite !== "finances" || state.screen !== "tableau") stopDashboard();
  if (state.suite === "cartes") {
    if (!placeAllowed()) {
      if (openHomeIfNeeded()) return openScreen();
      screen.classList.remove("carte-host");
      screen.innerHTML = `<p class="lead">Chargement de votre accueil…</p>`;
      return;
    }
    const page = findCarte(state.carte);
    const src = state.cartePath || page.path;
    screen.classList.add("carte-host");
    screen.innerHTML = `<iframe class="carte-frame" title="${esc(page.label)}" src="${src}"></iframe>`;
    watchCarteFrame(screen.querySelector(".carte-frame"));
    return;
  }
  screen.classList.remove("carte-host");
  try {
    const needCatalog = state.screen !== "tableau" || allowed("dashboard.read");
    if (needCatalog && !state.catalog) {
      state.catalog = await api("/api/referentiel");
      state.catalog.programs.sort((a, b) => {
        const left = schools.indexOf(a.name);
        const right = schools.indexOf(b.name);
        return (left < 0 ? 99 : left) - (right < 0 ? 99 : right);
      });
    }
    if (state.screen === "tableau") await showDashboard(screen);
    else if (state.screen === "etudiants") await showStudents(screen);
    else if (state.screen === "paiement") await showPayment(screen);
    else if (state.screen === "journal") await showJournal(screen);
    else if (state.screen === "retards") await showLate(screen);
    else if (state.screen === "costumes") await showCostumes(screen);
    else if (state.screen === "audit") await showAudit(screen);
    else if (state.screen === "parametres") showSettings(screen);
    else if (state.screen === "depenses") await showExpenses(screen);
    else     if (state.screen === "comptes") await showAccounts(screen);
    else if (state.screen === "fiche") await showStudent(screen, state.studentId);
  } catch (error) {
    if (error.status === 401) {
      state.user = null;
      render();
      return;
    }
    if (openHomeIfNeeded()) return openScreen();
    screen.innerHTML = `<p class="lead">Chargement de votre accueil…</p>`;
  }
  screen.classList.remove("enter");
  void screen.offsetWidth;
  screen.classList.add("enter");
}

function frenchDay(iso) {
  const [year, month, day] = String(iso || "").split("-").map(Number);
  if (!year || !month || !day) return iso || "";
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("fr-FR", {
    day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
  });
}

function frenchMoment(stamp) {
  const text = String(stamp || "").replace(" ", "T");
  const date = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text}Z`);
  if (Number.isNaN(date.getTime())) return String(stamp || "");
  return date.toLocaleString("fr-FR", {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Conakry",
  });
}

function bindDashboard(screen) {
  screen.querySelectorAll("[data-go]").forEach((button) => button.addEventListener("click", () => {
    state.status = button.dataset.filter || "";
    state.studentPage = 1;
    state.screen = button.dataset.go;
    render();
  }));
  if (!seesMoney()) return;
  screen.querySelectorAll("[data-status]").forEach((button) => button.addEventListener("click", () => {
    state.status = button.dataset.status;
    state.studentPage = 1;
    state.screen = "etudiants";
    render();
  }));
  screen.querySelectorAll("[data-student]").forEach((button) => button.addEventListener("click", () => openStudent(button.dataset.student)));
}

function programCodeOf(name, found = {}) {
  if (found.programCode) return String(found.programCode).toUpperCase();
  const fromCatalog = (state.catalog?.programs || []).find((item) => item.name === name);
  return String(fromCatalog?.code || "").toUpperCase();
}

function isTechSchool(item) {
  return String(item.programCode || "").toUpperCase() === "TECH";
}

/** Toutes les écoles, même sans étudiant, avec leur nombre d'inscrits par année exacte. */
function schoolCounts(data) {
  const counts = new Map((data.byProgram || []).map((item) => [item.program, item]));
  const names = (state.catalog?.programs || []).map((item) => item.name);
  const list = names.length ? names : [...counts.keys()];
  return sortSchools(list.map((name) => {
    const found = counts.get(name) || {};
    return {
      program: name,
      programCode: programCodeOf(name, found),
      students: found.students || 0,
      bachelor1: found.bachelor1 || 0,
      bachelor2: found.bachelor2 || 0,
      master1: found.master1 || 0,
      master2: found.master2 || 0,
      cpi1: found.cpi1 || 0,
      cpi2: found.cpi2 || 0,
      miage1: found.miage1 || 0,
      miage2: found.miage2 || 0,
      miage3: found.miage3 || 0,
      cpi: found.cpi || ((found.cpi1 || 0) + (found.cpi2 || 0)),
      miage: found.miage || ((found.miage1 || 0) + (found.miage2 || 0) + (found.miage3 || 0)),
      scholars: found.scholars || 0,
      paid: found.paid || 0,
      due: found.due || 0,
    };
  }));
}

function schoolLevelSpans(item) {
  if (isTechSchool(item)) {
    return `<span>CPI 1 <strong class="school-cpi1">${item.cpi1}</strong></span><span>CPI 2 <strong class="school-cpi2">${item.cpi2}</strong></span><span>MIAGE 1 <strong class="school-miage1">${item.miage1}</strong></span><span>MIAGE 2 <strong class="school-miage2">${item.miage2}</strong></span><span>MIAGE 3 <strong class="school-miage3">${item.miage3}</strong></span>`;
  }
  return `<span>Bachelor 1 <strong class="school-bachelor1">${item.bachelor1}</strong></span><span>Bachelor 2 <strong class="school-bachelor2">${item.bachelor2}</strong></span><span>Master 1 <strong class="school-master1">${item.master1}</strong></span><span>Master 2 <strong class="school-master2">${item.master2}</strong></span>`;
}

function shortSchool(name) {
  const short = String(name || "").replace(/^AFRICAIIM\s+/i, "").trim();
  return !short || short.toLowerCase() === "tech" ? String(name || "").replace(/^africaiim/i, "AFRICAIIM") : short;
}

function dashSignature(data) {
  return JSON.stringify({
    programs: sortSchools(data.byProgram || []).map((item) => item.program),
    statuses: Object.keys(data.counts || {}),
    methods: (data.byMethod || []).map((item) => item.label),
    months: (data.forecast || []).map((item) => item.month),
    debtors: (data.debtors || []).map((item) => item.id),
  });
}

function tickClock() {
  clearTimeout(state.dashClock);
  if (state.screen !== "tableau") return;
  const clock = document.querySelector("#dash-clock");
  if (!clock) return;
  const parts = new Intl.DateTimeFormat("fr-FR", {
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZone: "Africa/Conakry",
  }).formatToParts(new Date());
  const value = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  for (const [slot, type] of [["h", "hour"], ["m", "minute"], ["s", "second"]]) {
    const face = clock.querySelector(`[data-slot="${slot}"] span`);
    if (!face || face.textContent === value[type]) continue;
    if (reduced) {
      face.textContent = value[type];
      continue;
    }
    const card = face.parentElement;
    card.classList.remove("is-flip");
    void card.offsetWidth;
    card.classList.add("is-flip");
    window.setTimeout(() => { face.textContent = value[type]; }, 220);
  }
  state.dashClock = setTimeout(tickClock, 1000);
}

function patchDashboard(root, data, control) {
  const dueBase = Math.max(data.due, 1);
  const rate = Math.min(100, (data.rate?.tenths || 0) / 10);
  const write = (tone, text, width) => {
    const card = root.querySelector(`.dash-kpi.${tone}`);
    if (!card) return;
    card.querySelector(".value").textContent = text;
    card.querySelector(".dash-track i").style.width = `${width}%`;
  };
  if (seesMoney() && !data.hideAmounts) {
    write("tone-due", gnf(data.due), 100);
    write("tone-paid", gnf(data.paid), Math.min(100, Math.round(data.paid / dueBase * 100)));
    write("tone-left", gnf(data.reste), Math.min(100, Math.round(data.reste / dueBase * 100)));
    write("tone-rate", data.rate.label, rate);
    const ring = root.querySelector(".donut-value");
    if (ring) ring.style.setProperty("--pct", String(rate));
    const rateLabel = root.querySelector(".donut-label strong");
    if (rateLabel) rateLabel.textContent = data.rate.label;
    const badge = root.querySelector(".coherence");
    if (badge) {
      badge.className = `coherence ${control.ok ? "ok" : "bad"}`;
      badge.textContent = control.ok ? "Cohérence OK" : "Écart de cohérence";
    }
    for (const [key, , value, note] of peopleFigures(data)) {
      const tile = root.querySelector(`[data-people="${key}"]`);
      if (!tile) continue;
      tile.querySelector("strong").textContent = value;
      tile.querySelector(".muted").textContent = note;
    }
  }
  const cycles = data.cycles || { bachelor1: 0, bachelor2: 0, master1: 0, master2: 0, cpi: 0, miage: 0, scholars: 0 };
  const writeCycle = (sel, value) => {
    const el = root.querySelector(sel);
    if (el) el.textContent = String(value || 0);
  };
  writeCycle(".dash-bachelor1", cycles.bachelor1);
  writeCycle(".dash-bachelor2", cycles.bachelor2);
  writeCycle(".dash-master1", cycles.master1);
  writeCycle(".dash-master2", cycles.master2);
  writeCycle(".dash-cpi", cycles.cpi);
  writeCycle(".dash-miage", cycles.miage);
  writeCycle(".dash-scholars", cycles.scholars);
  const count = root.querySelector(".dash-count");
  if (count) count.textContent = String(data.students);
  const plural = root.querySelector(".dash-plural");
  if (plural) plural.textContent = data.students > 1 ? "s" : "";
  for (const item of schoolCounts(data)) {
    const chip = root.querySelector(`[data-school-count="${CSS.escape(item.program)}"]`);
    if (!chip) continue;
    const writeSchool = (sel, value) => {
      const el = chip.querySelector(sel);
      if (el) el.textContent = String(value || 0);
    };
    writeSchool(".school-bachelor1", item.bachelor1);
    writeSchool(".school-bachelor2", item.bachelor2);
    writeSchool(".school-master1", item.master1);
    writeSchool(".school-master2", item.master2);
    writeSchool(".school-cpi1", item.cpi1);
    writeSchool(".school-cpi2", item.cpi2);
    writeSchool(".school-miage1", item.miage1);
    writeSchool(".school-miage2", item.miage2);
    writeSchool(".school-miage3", item.miage3);
    writeSchool(".school-scholars", item.scholars);
    const paid = chip.querySelector(".school-paid");
    const due = chip.querySelector(".school-due");
    if (paid && seesMoney()) paid.textContent = gnf(item.paid);
    if (due && seesMoney()) due.textContent = gnf(item.due);
  }
  if (!seesMoney() || data.hideAmounts) return;
  data.forecast.forEach((item) => {
    const row = root.querySelector(`[data-month="${CSS.escape(item.month)}"]`);
    if (!row) return;
    row.querySelector("strong").textContent = gnf(item.amount);
    row.querySelector(".meter span").style.width = `${forecastShare(item)}%`;
  });
  data.debtors.forEach((item) => {
    const row = root.querySelector(`.dash-debtor[data-student="${CSS.escape(String(item.id))}"]`);
    if (!row) return;
    row.querySelector(".who strong").textContent = item.name;
    row.querySelector(".who .muted").textContent = item.program;
    row.querySelector(".due").textContent = gnf(item.reste);
  });
}

function peopleFigures(data) {
  const costume = { paid: 0, partial: 0, unpaid: 0, amount: 0, expected: 0, reste: 0, costumesPaid: 0, ...data.costume };
  const first = { unpaid: 0, none: 0, reste: 0, ...data.firstInstallment };
  const plural = (count, word) => `${count} ${word}${count > 1 ? "s" : ""}`;
  return [
    ["costume", "Costume payé (étudiants)", String(costume.paid), `${plural(costume.costumesPaid, "costume")} payé${costume.costumesPaid > 1 ? "s" : ""} · ${gnf(costume.amount)} versés sur ${gnf(costume.expected)}`, "costumes"],
    ["costume-reste", "Costume non payé (étudiants)", String(costume.unpaid), `Reste à payer ${gnf(costume.reste)}${costume.partial ? ` · dont ${costume.partial} payé${costume.partial > 1 ? "s" : ""} en partie` : ""}`, "costumes"],
    ["tranche", "1re tranche non payée (étudiants)", String(first.unpaid), `${first.none} sans aucun versement · reste ${gnf(first.reste)}`, "etudiants", "premiere_tranche"],
  ];
}

function peopleHtml(data) {
  return `<section class="stat-row dash-people" aria-label="Costumes et première tranche">
    ${peopleFigures(data).map(([key, label, value, note, go = "etudiants", filter = ""]) => `<button class="stat-tile" data-people="${key}" data-go="${go}" ${filter ? `data-filter="${filter}"` : ""} type="button">
      <span>${esc(label)}</span><strong>${esc(value)}</strong><span class="muted">${esc(note)}</span>
    </button>`).join("")}
  </section>
  <p class="row-actions"><a class="btn secondary" href="/api/listes/retards.pdf">Télécharger les étudiants en retard</a></p>`;
}

function dashboardHtml(data, control) {
  const countsOnly = !seesMoney() || data.hideAmounts;
  const cycles = data.cycles || { bachelor1: 0, bachelor2: 0, master1: 0, master2: 0, cpi: 0, miage: 0, scholars: 0 };
  const rate = Math.min(100, (data.rate?.tenths || 0) / 10);
  const circ = (2 * Math.PI * 46).toFixed(2);
  const dueBase = Math.max(data.due, 1);
  const paidShare = Math.min(100, Math.round(data.paid / dueBase * 100));
  const resteShare = Math.min(100, Math.round(data.reste / dueBase * 100));
  const kpiCard = (label, text, share, tone) => `<article class="dash-kpi ${tone}">
      <button data-go="etudiants" type="button">
        <span class="muted">${label}</span>
        <strong class="value">${text}</strong>
      </button>
      <span class="dash-track" aria-hidden="true"><i style="width:${share}%"></i></span>
    </article>`;
  const schoolMoney = (item) => countsOnly ? "" : `<span>Montant payé <strong class="school-paid">${gnf(item.paid)}</strong></span><span>Montant attendu <strong class="school-due">${gnf(item.due)}</strong></span>`;
  return `<div class="dash${countsOnly ? " dash-counts" : ""}">
    <header class="dash-hero">
      <div>
        <p class="mark">Scolarité · ${esc(frenchDay(data.asOf))}</p>
        <h1>Tableau de bord</h1>
        <p class="dash-lead">
          <time id="dash-clock" class="flip-clock">
            <span class="flip-slot" data-slot="h"><span>--</span></span><span class="flip-sep">:</span>
            <span class="flip-slot" data-slot="m"><span>--</span></span><span class="flip-sep">:</span>
            <span class="flip-slot" data-slot="s"><span>--</span></span>
          </time>
          <span>Conakry · <span class="dash-count">${data.students}</span> étudiant<span class="dash-plural">${data.students > 1 ? "s" : ""}</span></span>
        </p>
        <ul class="dash-cycles" aria-label="Totaux par année">
          <li>Bachelor 1 <strong class="dash-bachelor1">${cycles.bachelor1 || 0}</strong></li>
          <li>Bachelor 2 <strong class="dash-bachelor2">${cycles.bachelor2 || 0}</strong></li>
          <li>Master 1 <strong class="dash-master1">${cycles.master1 || 0}</strong></li>
          <li>Master 2 <strong class="dash-master2">${cycles.master2 || 0}</strong></li>
          <li>CPI <strong class="dash-cpi">${cycles.cpi || 0}</strong></li>
          <li>MIAGE <strong class="dash-miage">${cycles.miage || 0}</strong></li>
          <li><button class="dash-cycle-link" data-go="etudiants" data-filter="boursier" type="button">Boursiers <strong class="dash-scholars">${cycles.scholars || 0}</strong></button></li>
        </ul>
        <ul class="dash-schools" aria-label="${countsOnly ? "Effectifs par école" : "Effectifs et montants par école"}">${schoolCounts(data).map((item) => `<li data-school-count="${esc(item.program)}"><span class="name">${esc(shortSchool(item.program))}</span>${schoolLevelSpans(item)}<span>Boursiers <strong class="school-scholars">${item.scholars || 0}</strong></span>${schoolMoney(item)}</li>`).join("")}</ul>
      </div>
      ${countsOnly ? "" : `<div class="dash-hero-side">
        <div class="donut-wrap">
          <svg class="donut" viewBox="0 0 120 120" role="img" aria-label="Taux de recouvrement ${esc(data.rate.label)}">
            <defs><linearGradient id="ring" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1b7a45"/><stop offset="100%" stop-color="#d4a017"/></linearGradient></defs>
            <circle class="donut-track" cx="60" cy="60" r="46"></circle>
            <circle class="donut-value" cx="60" cy="60" r="46" style="--circ:${circ}; --pct:${rate}"></circle>
            <g class="orbit"><circle class="orbit-bead" cx="60" cy="14" r="3.4"></circle></g>
          </svg>
          <div class="donut-label"><strong>${esc(data.rate.label)}</strong><span class="muted">encaissé</span></div>
        </div>
        <span class="coherence ${control.ok ? "ok" : "bad"}">${control.ok ? "Cohérence OK" : "Écart de cohérence"}</span>
      </div>`}
    </header>
    ${countsOnly ? "" : `<section class="dash-kpis">
      ${kpiCard("Frais attendus", gnf(data.due), 100, "tone-due")}
      ${kpiCard("Encaissé", gnf(data.paid), paidShare, "tone-paid")}
      ${kpiCard("Reste à payer", gnf(data.reste), resteShare, "tone-left")}
      ${kpiCard("Taux de recouvrement", esc(data.rate.label), rate, "tone-rate")}
    </section>
    ${peopleHtml(data)}
    <section class="dash-split">
      <article class="card">
        <h2>Échéances encore ouvertes</h2>
        <p class="muted dash-forecast-hint">Chaque barre est la part encore due de cette échéance. Les paiements remplissent d'abord décembre, puis mars.</p>
        ${data.forecast.map((item) => `<div class="method-row" data-month="${esc(item.month)}"><p>${esc(monthLabel(item.month))}<strong>${gnf(item.amount)}</strong></p><div class="meter"><span class="left" style="width:${forecastShare(item)}%"></span></div></div>`).join("") || "<p>Aucune échéance future ouverte.</p>"}
      </article>
      <article class="card">
        <h2>Plus gros restes</h2>
        <div class="dash-debtors">${data.debtors.map((item, index) => `<button class="dash-debtor" data-student="${item.id}" type="button">
          <span class="rank">${String(index + 1).padStart(2, "0")}</span>
          <span class="who"><strong>${esc(item.name)}</strong><span class="muted">${esc(item.program)}</span></span>
          <strong class="due">${gnf(item.reste)}</strong>
        </button>`).join("")}</div>
      </article>
    </section>`}
  </div>`;
}

async function showDashboard(screen) {
  clearInterval(state.dashRefresh);
  clearTimeout(state.dashClock);
  state.dashSignature = "";
  const paint = async () => {
    const data = await api("/api/tableau");
    const control = seesMoney() && !data.hideAmounts ? await api("/api/coherence") : { ok: true };
    if (state.screen !== "tableau") return;
    const signature = dashSignature(data);
    const root = screen.querySelector(".dash");
    if (root && signature === state.dashSignature) {
      patchDashboard(root, data, control);
      return;
    }
    const y = document.scrollingElement ? document.scrollingElement.scrollTop : 0;
    screen.innerHTML = dashboardHtml(data, control);
    bindDashboard(screen);
    state.dashSignature = signature;
    tickClock();
    if (y && document.scrollingElement) document.scrollingElement.scrollTop = y;
  };
  await paint();
  if (state.screen !== "tableau") return;
  state.dashRefresh = setInterval(() => {
    if (state.screen !== "tableau") {
      clearInterval(state.dashRefresh);
      return;
    }
    paint().catch(() => {});
  }, 20000);
}

function kpi(label, value, raw = false) {
  return `<article class="kpi"><button data-go="etudiants" type="button"><span class="muted">${label}</span><p class="value">${raw ? esc(value) : gnf(value)}</p></button></article>`;
}

const STUDENT_SORTS = [
  ["nom", "Trier par nom (A → Z)"],
  ["recent", "Plus récents d'abord"],
  ["enregistrement", "Ordre d'enregistrement (1er inscrit en haut)"],
  ["ecole", "Trier par école"],
  ["niveau", "Trier par niveau"],
  ["bachelor_2", "Bachelor 2 d'abord"],
  ["telephone", "Trier par numéro de téléphone"],
];

function stampKey(value) {
  return String(value || "").replace("T", " ").slice(0, 19);
}

function shortStamp(value) {
  const [year, month, day] = stampKey(value).slice(0, 10).split("-");
  return year && month && day ? `${day}/${month}/${year}` : "";
}

function levelRank(code) {
  const order = ["cpi_1", "cpi_2", "bachelor", "bachelor_1", "bachelor_2", "bachelor_3", "miage_1", "miage_2", "miage_3", "master", "master_1", "master_2"];
  const index = order.indexOf(String(code || ""));
  return index === -1 ? order.length : index;
}

function sortStudents(students, mode) {
  const byName = (a, b) => a.name.localeCompare(b.name, "fr");
  const byOrder = (a, b) => stampKey(a.createdAt).localeCompare(stampKey(b.createdAt)) || a.id - b.id;
  const compare = {
    recent: (a, b) => byOrder(b, a),
    enregistrement: byOrder,
    ecole: (a, b) => String(a.program || "").localeCompare(String(b.program || ""), "fr") || byName(a, b),
    niveau: (a, b) => levelRank(a.level) - levelRank(b.level) || byName(a, b),
    bachelor_2: (a, b) => Number(a.level !== "bachelor_2") - Number(b.level !== "bachelor_2") || byName(a, b),
    telephone: (a, b) => String(a.phone || "￿").localeCompare(String(b.phone || "￿"), "fr") || byName(a, b),
  }[mode];
  if (compare) students.sort(compare);
  return students;
}

async function showStudents(screen) {
  const program = state.catalog.programs.map((item) => `<option value="${item.id}">${esc(item.name)}</option>`).join("");
  screen.innerHTML = `    <div class="top"><div><p class="mark">Registre</p><h1>Étudiants</h1>
      <p class="top-total"><strong id="student-total">…</strong> <span id="student-total-label">étudiants inscrits</span></p></div>
      <div class="row-actions">${allowed("student.write") ? `<button class="btn secondary" id="link-cards" type="button">Lier les cartes</button>` : ""}<a class="btn secondary" id="download-students" href="/api/listes/etudiants.pdf">Télécharger la liste</a><a class="btn secondary" href="/api/listes/retards.pdf">PDF — étudiants en retard</a><button class="btn" id="new-student" type="button">Nouvelle fiche</button></div></div>
    <div class="filters"><input id="q" placeholder="Nom, matricule ou téléphone" value="${esc(state.q || "")}">
      <select id="filiere"><option value="">Toutes les écoles</option>${program}</select>
      <select id="niveau"><option value="">Tous les niveaux</option>${(state.catalog.levels || []).map((item) => `<option value="${item.code}">${esc(item.label)}</option>`).join("")}</select>
      <select id="statut"><option value="">Tous les statuts</option>${state.catalog.statuses.map((item) => `<option value="${item.code}" ${state.status === item.code ? "selected" : ""}>${esc(item.label)}</option>`).join("")}<option value="premiere_tranche" ${state.status === "premiere_tranche" ? "selected" : ""}>1re tranche non payée</option><option value="boursier" ${state.status === "boursier" ? "selected" : ""}>Boursiers</option></select>
      <select id="telephone" aria-label="Filtrer par téléphone"><option value="">Tous les téléphones</option><option value="avec">Avec numéro</option><option value="sans">Sans numéro</option></select>
      <select id="tri" aria-label="Trier par">${STUDENT_SORTS.map(([code, label]) => `<option value="${code}" ${(state.studentSort || "nom") === code ? "selected" : ""}>${label}</option>`).join("")}</select></div>
    <div id="student-table"></div>
    <dialog id="fiche-dialog" class="sheet" closedby="none"></dialog>`;
  api("/api/etudiants").then((all) => {
    const total = all.students.length;
    const value = document.querySelector("#student-total");
    if (!value) return;
    value.textContent = String(total);
    document.querySelector("#student-total-label").textContent = total > 1 ? "étudiants inscrits" : "étudiant inscrit";
  }).catch(() => {});
  const load = async () => {
    const params = new URLSearchParams({
      q: document.querySelector("#q").value,
      filiere: document.querySelector("#filiere").value,
      niveau: document.querySelector("#niveau").value,
      statut: document.querySelector("#statut").value,
      telephone: document.querySelector("#telephone").value,
    });
    const download = document.querySelector("#download-students");
    if (download) download.href = `/api/listes/etudiants.pdf?${params}`;
    const data = await api(`/api/etudiants?${params}`);
    state.studentSort = document.querySelector("#tri").value;
    sortStudents(data.students, state.studentSort);
    const pageSize = 10;
    const pages = Math.max(1, Math.ceil(data.students.length / pageSize));
    if (state.studentPage > pages) state.studentPage = pages;
    const visible = data.students.slice((state.studentPage - 1) * pageSize, state.studentPage * pageSize);
    document.querySelector("#student-table").innerHTML = `<article class="card"><div class="table-scroll"><table><thead><tr><th>Matricule</th><th>Nom</th><th>Téléphone</th><th>Enregistré le</th><th>École</th><th class="num">Frais</th><th class="num">Payé</th><th class="num">Reste</th><th>Statut</th></tr></thead><tbody>
      ${visible.map((student) => `<tr class="clickable" data-student="${student.id}"><td>${esc(student.matricule)}</td><td class="name">${esc(student.name)}</td><td>${esc(student.phone || "—")}</td><td class="when">${esc(shortStamp(student.createdAt))}</td><td class="school">${esc(student.program)}<br><span class="muted">${esc(levelLabel(student.level))}</span></td><td class="num">${gnf(student.situation.due)}</td><td class="num">${gnf(student.situation.paid)}</td><td class="num">${gnf(student.situation.reste)}${student.situation.credit ? `<br><span class="muted">Crédit ${gnf(student.situation.credit)}</span>` : ""}</td><td><span class="tag ${student.situation.status}">${esc(student.situation.statusLabel)}</span></td></tr>`).join("")}
    </tbody></table></div>
      <div class="pager"><button type="button" id="page-prev" ${state.studentPage <= 1 ? "disabled" : ""}>Précédent</button><span>${data.students.length} étudiants · page ${state.studentPage} / ${pages}</span><button type="button" id="page-next" ${state.studentPage >= pages ? "disabled" : ""}>Suivant</button></div>
    </article>`;
    document.querySelectorAll("[data-student]").forEach((row) => row.addEventListener("click", () => openStudent(row.dataset.student)));
    document.querySelector("#page-prev").addEventListener("click", () => { state.studentPage -= 1; load(); });
    document.querySelector("#page-next").addEventListener("click", () => { state.studentPage += 1; load(); });
  };
  ["q", "filiere", "niveau", "statut", "telephone", "tri"].forEach((id) => document.querySelector(`#${id}`).addEventListener("input", () => { state.studentPage = 1; load(); }));
  document.querySelector("#link-cards")?.addEventListener("click", async () => {
    const button = document.querySelector("#link-cards");
    button.disabled = true;
    try {
      const report = await api("/api/cartes/synchroniser", { method: "POST", body: "{}" });
      const ignored = report.ignored ? ` ${report.ignored} fiche n'a pas pu partir.` : "";
      saved(`${report.sent} matricules liés aux cartes.${ignored}`);
    } catch (error) {
      saved(error.message);
    } finally {
      button.disabled = false;
    }
  });
  document.querySelector("#new-student").addEventListener("click", () => {
    const methods = state.catalog.methods.map((item) => `<option value="${item.code}">${esc(item.label)}</option>`).join("");
    const dialog = document.querySelector("#fiche-dialog");
    dialog.innerHTML = `<form id="create-student" novalidate>
        <div class="dialog-head"><h2>Nouvelle fiche</h2><button class="dialog-close" type="button" id="close-fiche">Fermer</button></div>
        <div class="duo"><p><label>Nom</label><input name="lastName" required autocomplete="off"></p><p><label>Prénom</label><input name="firstName" required autocomplete="off"></p></div>
        <div class="duo"><p><label>Matricule <span class="muted">(proposé, modifiable)</span></label><input name="matricule" autocomplete="off" placeholder="UA26AT0001" maxlength="31"></p>
          <p><label>Téléphone <span class="muted">(n'apparaît pas sur le reçu)</span></label><input name="phone" inputmode="tel" autocomplete="tel" required placeholder="620 00 00 00"></p></div>
        <p><label>E-mail étudiant <span class="muted">(automatique)</span></label><input name="accountPreview" readonly tabindex="-1" placeholder="prenom.nom@univ-africaiim.com"></p>
        <div class="duo"><p><label>École</label><select name="programId" required>${state.catalog.programs.map((item) => `<option value="${item.id}">${esc(item.name)}</option>`).join("")}</select></p>
          <p><label>Niveau</label><select name="level" required><option value="bachelor">Bachelor</option><option value="master">Master</option></select></p></div>
        <p id="year-row"><label id="year-label">Année de bachelor</label><select name="studyYear" required></select></p>
        <p class="muted" id="fee-hint"></p>
        <p><label>Inscription ou réinscription</label>
          <select name="enrollmentKind" required>
            <option value="inscription">Inscription (nouvelle)</option>
            <option value="reinscription">Réinscription (500 000 GNF)</option>
          </select>
        </p>
        <label class="check"><input type="checkbox" name="scholarship"> Boursier</label>
        <p id="scholarship-amount-row" hidden><label>Montant total de la bourse (GNF)</label><input name="scholarshipAmount" inputmode="numeric" placeholder="Ex. 15 000 000"></p>
        <p class="muted" id="scholarship-hint" hidden>La bourse est déduite des frais (après les versements déjà encaissés). L'inscription peut encore être payée. Seul l'argent réellement versé entre dans l'encaissé.</p>
        ${discountField()}
        <div class="duo" id="payment-fields"><p><label>Scolarité versée ce jour (GNF, sans le costume)</label><input name="paymentAmount" inputmode="numeric" required placeholder="0 si aucun versement"></p>
          <p><label>Moyen de paiement</label><select name="method" required>${methods}</select></p></div>
        ${costumeField("Avance ou solde costume à l'inscription (GNF)")}
        <p id="create-error" class="error" hidden></p>
        <button class="btn" type="submit">Enregistrer la fiche</button>
      </form>`;
    dialog.showModal();
    document.querySelector("#close-fiche").addEventListener("click", () => dialog.close());
    dialog.addEventListener("cancel", (event) => event.preventDefault());
    const form = document.querySelector("#create-student");
    const yearOptions = {
      bachelor: [["bachelor_1", "1re année"], ["bachelor_2", "2e année"], ["bachelor_3", "3e année"]],
      master: [["master_1", "1re année"], ["master_2", "2e année"]],
      cpi: [["cpi_1", "CPI 1"], ["cpi_2", "CPI 2"]],
      miage: [["miage_1", "MIAGE 1"], ["miage_2", "MIAGE 2"], ["miage_3", "MIAGE 3"]],
    };
    const trackOptions = {
      general: [["bachelor", "Bachelor"], ["master", "Master"]],
      tech: [["cpi", "Cycle Préparatoire Intégré (CPI)"], ["miage", "MIAGE"]],
    };
    const yearLabels = { bachelor: "Année de bachelor", master: "Année de master", cpi: "Année de CPI", miage: "Année de MIAGE" };
    const techSchool = () => String(state.catalog.programs.find((item) => item.id === Number(form.programId.value))?.code || "").toUpperCase() === "TECH";
    const schoolingOf = () => {
      const fee = state.catalog.fees.find((item) => item.program_id === Number(form.programId.value) && item.level === form.studyYear.value);
      return fee ? fee.tuition_amount : 0;
    };
    const registrationOf = () => {
      const fees = state.catalog.registrationFees || { bachelor: 0, master: 0, reenrollment: 500000 };
      if (form.enrollmentKind.value === "reinscription") return fees.reenrollment || 500000;
      if (form.studyYear.value.startsWith("master")) return fees.master;
      return techSchool() ? (fees.techBachelor ?? fees.bachelor) : fees.bachelor;
    };
    const tuitionOf = () => (schoolingOf() ? schoolingOf() + registrationOf() : 0);
    const isMaster = () => form.studyYear.value.startsWith("master") || form.level.value === "master";
    const cashOf = (tuition) => (isMaster() ? tuition : Math.max(0, tuition - (state.catalog.cashDiscount || 0)));
    const syncFee = () => {
      const tracks = trackOptions[techSchool() ? "tech" : "general"];
      if (!tracks.some(([code]) => code === form.level.value)) {
        form.level.innerHTML = tracks.map(([code, label]) => `<option value="${code}">${label}</option>`).join("");
      }
      const track = form.level.value;
      const options = yearOptions[track];
      const previous = form.studyYear.value;
      form.studyYear.innerHTML = options.map(([code, label]) => `<option value="${code}">${label}</option>`).join("");
      if (options.some(([code]) => code === previous)) form.studyYear.value = previous;
      document.querySelector("#year-label").textContent = yearLabels[track];
      const tuition = tuitionOf();
      const scholar = form.scholarship.checked;
      const grantRow = document.querySelector("#scholarship-amount-row");
      const grantHint = document.querySelector("#scholarship-hint");
      if (grantRow) grantRow.hidden = !scholar;
      if (grantHint) grantHint.hidden = !scholar;
      form.scholarshipAmount.required = scholar;
      const discountRow = form.querySelector(".discount-row");
      discountRow.hidden = scholar || isMaster();
      if (discountRow.hidden) form.cashDiscount.value = "non";
      const withDiscount = discountChosen(form);
      const typed = Number(form.paymentAmount.value.replace(/\D/g, "") || 0);
      const techCut = techSchool() && typed >= schoolingOf() ? Math.floor((registrationOf() * (state.catalog.techInscriptionRate || 25) + 50) / 100) : 0;
      const techNote = techSchool()
        ? ` Si toute la scolarité (${gnf(schoolingOf())}) est versée, l'inscription passe à ${gnf(registrationOf() - Math.floor((registrationOf() * (state.catalog.techInscriptionRate || 25) + 50) / 100))} (− 25 %).`
        : "";
      const grant = scholar ? Number(form.scholarshipAmount.value.replace(/\D/g, "") || 0) : 0;
      const dueAfterGrant = Math.max(0, tuition - grant);
      document.querySelector("#fee-hint").textContent = scholar
        ? `Boursier : frais ${gnf(tuition)} − bourse ${gnf(grant)} = ${gnf(dueAfterGrant)} à payer. L'inscription peut encore être encaissée. La bourse n'entre pas dans l'encaissé.`
        : `Frais annuels : ${gnf(tuition)} (scolarité ${gnf(schoolingOf())} + ${form.enrollmentKind.value === "reinscription" ? "réinscription" : "inscription"} ${gnf(registrationOf())}).${isMaster() ? " Pas de remise en Master." : (withDiscount ? ` Avec la remise : ${gnf(cashOf(tuition) - techCut)} à payer.` : " Sans remise.")}${techNote}`;
      document.querySelector("#payment-fields").hidden = false;
      const amount = form.paymentAmount;
      amount.required = true;
      form.method.required = Number(amount.value.replace(/\D/g, "") || 0) > 0;
      const costumeBox = form.querySelector(".costume-block");
      if (costumeBox) {
        costumeBox.hidden = isMaster();
        if (isMaster()) {
          if (form.costumeAmount) form.costumeAmount.value = "";
          if (form.costumeQuantity) form.costumeQuantity.value = "";
        }
      }
    };
    form.level.addEventListener("change", syncFee);
    form.studyYear.addEventListener("change", syncFee);
    form.programId.addEventListener("change", syncFee);
    form.enrollmentKind.addEventListener("change", syncFee);
    form.scholarship.addEventListener("change", syncFee);
    form.cashDiscount.addEventListener("change", syncFee);
    form.scholarshipAmount.addEventListener("input", (event) => {
      const digits = event.target.value.replace(/[^\d]/g, "");
      event.target.value = digits ? grouped(Number(digits)) : "";
    });
    form.paymentAmount.addEventListener("input", (event) => {
      const digits = event.target.value.replace(/[^\d]/g, "");
      event.target.value = digits ? grouped(Number(digits)) : "";
      syncFee();
    });
    wireCostume(form, () => {}, { fillOnCount: true });
    const syncEmail = () => { form.accountPreview.value = studentAddress(form.firstName.value, form.lastName.value); };
    form.firstName.addEventListener("input", syncEmail);
    form.lastName.addEventListener("input", syncEmail);
    form.matricule.addEventListener("input", () => {
      form.matricule.value = form.matricule.value.toUpperCase().replace(/\s+/g, "");
    });
    let proposed = "";
    const proposeMatricule = () => {
      const school = form.programId.value;
      api(`/api/etudiants/prochain-matricule?ecole=${encodeURIComponent(school)}`).then((data) => {
        if (form.programId.value !== school) return;
        if (!form.matricule.value || form.matricule.value === proposed) form.matricule.value = data.matricule;
        proposed = data.matricule;
      }).catch(() => {});
    };
    form.programId.addEventListener("change", proposeMatricule);
    proposeMatricule();
    syncFee();
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const error = document.querySelector("#create-error");
      error.hidden = true;
      const missing = [];
      if (form.lastName.value.trim().length < 2) missing.push("le nom");
      if (form.firstName.value.trim().length < 2) missing.push("le prénom");
      if ((form.phone.value || "").replace(/\D/g, "").length < 8) missing.push("le téléphone");
      if (!form.programId.value) missing.push("l'école");
      if (!form.level.value) missing.push("le niveau");
      if (!form.studyYear.value) missing.push("l'année");
      if (form.scholarship.checked && !form.scholarshipAmount.value.replace(/\D/g, "")) missing.push("le montant total de la bourse");
      if (form.paymentAmount.value.trim() === "") missing.push("le versement du jour");
      if (Number(form.paymentAmount.value.replace(/\D/g, "") || 0) > 0 && !form.method.value) missing.push("le moyen de paiement");
      if (missing.length) {
        error.hidden = false;
        error.textContent = `Renseignez ${missing.join(", ")} avant d'enregistrer.`;
        return;
      }
      {
        const typed = Number(form.paymentAmount.value.replace(/\D/g, "") || 0);
        const tuition = tuitionOf();
        const grant = form.scholarship.checked ? Number(form.scholarshipAmount.value.replace(/\D/g, "") || 0) : 0;
        const techCut = techSchool() && typed >= schoolingOf() ? Math.floor((registrationOf() * (state.catalog.techInscriptionRate || 25) + 50) / 100) : 0;
        const limit = Math.max(0, (discountChosen(form) ? cashOf(tuition) : tuition) - grant - techCut);
        if (typed > limit) {
          const notes = [];
          if (limit < tuition - techCut) notes.push(`remise de ${gnf(state.catalog.cashDiscount || 0)} déduite`);
          if (techCut) notes.push("inscription réduite de 25 %");
          const discount = notes.length ? `, ${notes.join(", ")}` : "";
          notifyOverpay(`La scolarité versée ce jour (${gnf(typed)}) est supérieure aux frais de scolarité à payer (${gnf(limit)}${discount}). Le costume est compté à part, il n'entre pas dans ce montant. La fiche n'a pas été enregistrée.`);
          return;
        }
      }
      const level = form.studyYear.value;
      const button = form.querySelector("[type=submit]");
      button.disabled = true;
      try {
        const created = await api("/api/etudiants", { method: "POST", body: JSON.stringify({
          lastName: form.lastName.value,
          firstName: form.firstName.value,
          phone: form.phone.value.trim(),
          programId: Number(form.programId.value),
          level,
          enrollmentKind: form.enrollmentKind.value,
          scholarship: form.scholarship.checked,
          scholarshipAmount: form.scholarship.checked ? form.scholarshipAmount.value.replace(/\D/g, "") : 0,
          cashDiscount: discountChosen(form),
          paymentAmount: form.paymentAmount.value.replace(/\D/g, ""),
          costumeAmount: isMaster() ? 0 : moneyOf(form.costumeAmount),
          costumeQuantity: isMaster() ? null : (Number(form.costumeQuantity?.value) || null),
          matricule: form.matricule.value.trim(),
          method: form.method.value,
        }) });
        const twins = created.namesakes?.length
          ? ` · homonyme de ${created.namesakes.map((row) => row.matricule).join(", ")}`
          : "";
        saved(created.student.accountEmail
          ? `Fiche enregistrée · compte ${created.student.accountEmail}${twins} · mot de passe de départ Africaiim2026@`
          : `Fiche enregistrée${twins}`);
        openStudent(created.student.id);
      } catch (caught) {
        if (caught.data?.code === "AMOUNT_TOO_HIGH") notifyOverpay(caught.message);
        error.hidden = false;
        error.textContent = caught.message;
        button.disabled = false;
      }
    });
  });
  await load();
}

function openStudent(id) {
  navigate({ suite: "finances", screen: "fiche", studentId: Number(id) });
}

async function showStudent(screen, id) {
  const data = await api(`/api/etudiants/${id}`);
  const student = data.student;
  const situation = data.situation;
  screen.innerHTML = `<div class="top"><div><p class="mark">${esc(student.matricule)}</p><h1>${esc(student.name)}</h1>
      <p>${esc(student.program)} · ${esc(levelLabel(student.level))} · ${esc(student.year)} · ${student.enrollmentKind === "reinscription" ? "Réinscription 500 000 GNF" : "Inscription"}</p>
      ${student.accountEmail ? `<p class="muted">Compte étudiant : ${esc(student.accountEmail)}</p>` : ""}
      <p class="muted">Téléphone : ${esc(student.phone || "non renseigné")}</p></div>
      <div class="row-actions">
        <button class="btn" id="pay-this" type="button">Encaisser</button>
        ${allowed("student.write") ? `<button class="btn secondary" id="edit-name" type="button">Corriger le nom</button>` : ""}
        ${allowed("student.write") ? `<button class="btn secondary" id="edit-matricule" type="button">Modifier le matricule</button>` : ""}
        ${allowed("payment.cancel") && student.status !== "archive" ? `<button class="btn secondary" id="change-program" type="button">Changer d'école ou de programme</button>` : ""}
        ${allowed("payment.cancel") && situation.reste > 0 ? `<button class="btn secondary" id="settle-balance" type="button">Mettre le reste à 0</button>` : ""}
        ${allowed("payment.cancel") && data.settled > 0 ? `<button class="btn secondary" id="reopen-balance" type="button">Rétablir le reste (${gnf(data.settled)})</button>` : ""}
        ${allowed("payment.cancel") ? `<button class="btn secondary" id="custom-fee" type="button">${student.customFee !== null ? "Modifier le prix exceptionnel" : "Prix exceptionnel"}</button>` : ""}
        ${allowed("student.write") ? `<button class="btn secondary" id="grant-scholarship" type="button">${student.scholarship ? "Modifier la bourse" : "Donner une bourse"}</button>` : ""}
      </div></div>
    ${student.scholarship ? `<p class="banner">Boursier${student.scholarshipAmount ? ` · bourse <strong>${gnf(student.scholarshipAmount)}</strong>` : ""} — déduite des frais dus (après les versements déjà encaissés). L'inscription peut encore être payée. La bourse n'entre pas dans l'encaissé.</p>` : ""}
    ${student.customFee !== null ? `<p class="banner">Prix exceptionnel : <strong>${gnf(student.customFee)}</strong> pour l'année, sans remise${student.customFeeReason ? ` · ${esc(student.customFeeReason)}` : ""}</p>` : ""}
    ${state.paymentReceipt ? `<div class="banner">Paiement mis à jour. Nouveau reçu <a href="/api/recus/${state.paymentReceipt.id}.pdf" target="_blank">${esc(state.paymentReceipt.number)}</a>${printButton(`/api/recus/${state.paymentReceipt.id}.pdf`)}. L'ancien reçu est annulé.</div>` : ""}
    <section class="kpis">${kpi("Frais dus", situation.due)}${kpi("Total payé", situation.paid)}${kpi("Reste", situation.reste)}${kpi("Statut", situation.statusLabel, true)}</section>
    ${data.discounts?.length || data.adjustments?.length ? `<p class="banner">${[...(data.discounts || []), ...(data.adjustments || [])].map((item) => esc(item.reason || item.label)).join(" · ")}</p>` : ""}
    <article class="card" style="margin-top:14px"><h2>Paiements</h2>
      <div class="table-scroll"><table><thead><tr><th>Date</th><th class="num">Montant</th><th>Moyen</th><th>Reçu</th><th></th></tr></thead><tbody>
      ${data.payments.map((payment) => `<tr><td>${esc(frenchDay(payment.paid_on))}${payment.date_unconfirmed ? "<br><span class='muted'>Date à confirmer</span>" : ""}</td><td class="num"><strong>${gnf(payment.amount)}</strong></td><td>${esc(state.catalog.methods.find((item) => item.code === payment.method)?.label || payment.method)}${payment.status === "annule" ? `<br><span class="tag trop_percu">Annulé</span>` : ""}</td><td>${payment.receipt_number ? `<a href="/api/recus/${payment.receipt_id}.pdf" target="_blank">${esc(payment.receipt_number)}</a>${payment.status === "valide" ? printButton(`/api/recus/${payment.receipt_id}.pdf`) : ""}` : ""}</td><td>${payment.status === "annule" ? esc(payment.cancel_reason || "Annulé") : (allowed("payment.cancel") ? `<button class="btn secondary" type="button" data-correct="${payment.id}">Corriger</button>` : "")}</td></tr>`).join("")}
      </tbody></table></div></article>
    ${costumeCard(data.costume)}
    ${cantineCard(data.cantine, id)}
    <article class="card" style="margin-top:14px"><h2>Échéances couvertes</h2>
      <div class="steps">${situation.plan.map((item, index) => {
        const covered = situation.covered[item.code] || 0;
        const share = item.amount ? Math.min(100, Math.round(covered / item.amount * 100)) : 100;
        const done = covered >= item.amount;
        const late = !done && item.dueOn < new Date().toISOString().slice(0, 10);
        const [tone, label] = done ? ["solde", "Réglée"] : late ? ["en_retard", "En retard"] : covered ? ["partiel", "Partielle"] : ["aucun_paiement", "À venir"];
        return `<div class="step ${done ? "is-done" : late ? "is-late" : ""}" style="animation-delay:${index * 70}ms">
          <span class="step-dot" aria-hidden="true">${done ? "✓" : index + 1}</span>
          <div class="step-body">
            <div class="step-head"><strong>${esc(item.label)}</strong><span class="tag ${tone}">${label}</span></div>
            <p class="muted">Avant le ${esc(frenchDay(item.dueOn))}</p>
            <span class="step-bar" aria-hidden="true"><i style="width:${share}%"></i></span>
            <p class="step-figs"><span>Couvert <strong>${gnf(covered)}</strong></span><span>sur ${gnf(item.amount)}</span></p>
          </div>
        </div>`;
      }).join("")}</div>
      <p class="muted">Carte étudiant : ${esc(labels[student.cardStatus] || student.cardStatus)}. Le même matricule sert à la carte et à la cantine. Un paiement saisi par erreur se corrige avec « Corriger », réservé à l'administrateur.</p></article>`;
  state.paymentReceipt = null;
  const costumeForm = document.querySelector("#costume-form");
  if (costumeForm) {
    costumeForm.paidOn.value = new Date().toISOString().slice(0, 10);
    costumeForm.amount.addEventListener("input", (event) => {
      const digits = event.target.value.replace(/[^\d]/g, "");
      event.target.value = digits ? grouped(Number(digits)) : "";
    });
    costumeForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const error = costumeForm.querySelector("[data-costume-error]");
      error.hidden = true;
      const amount = moneyOf(costumeForm.amount);
      if (!amount) {
        error.hidden = false;
        error.textContent = "Indiquez le montant versé pour le costume.";
        return;
      }
      const button = costumeForm.querySelector("[type=submit]");
      button.disabled = true;
      try {
        const result = await api(`/api/etudiants/${id}/costume`, { method: "POST", body: JSON.stringify({
          amount,
          paidOn: costumeForm.paidOn.value,
          method: costumeForm.method.value,
          note: costumeForm.note.value.trim(),
        }) });
        saved(result.receipt?.number ? `Versement du costume enregistré · reçu ${result.receipt.number}` : "Versement du costume enregistré");
        showStudent(screen, id);
      } catch (caught) {
        if (caught.data?.code === "AMOUNT_TOO_HIGH") notifyOverpay(caught.message);
        error.hidden = false;
        error.textContent = caught.message;
        button.disabled = false;
      }
    });
  }
  const abonnementForm = document.querySelector("#abonnement-form");
  if (abonnementForm) {
    abonnementForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const error = abonnementForm.querySelector("[data-abonnement-error]");
      error.hidden = true;
      const button = abonnementForm.querySelector("[type=submit]");
      button.disabled = true;
      try {
        const result = await api(`/api/etudiants/${id}/cantine/abonnement`, { method: "POST", body: JSON.stringify({ mois: abonnementForm.mois.value }) });
        saved(result.abonne ? `Abonnement cantine enregistré${result.recuNumero ? ` · reçu ${result.recuNumero}` : ""}. Le QR affiche Abonné.` : "Abonnement enregistré");
        showStudent(screen, id);
      } catch (caught) {
        error.hidden = false;
        error.textContent = caught.message;
        button.disabled = false;
      }
    });
  }
  const cantineForm = document.querySelector("#cantine-form");
  if (cantineForm) {
    cantineForm.amount.addEventListener("input", (event) => {
      const digits = event.target.value.replace(/[^\d]/g, "");
      event.target.value = digits ? grouped(Number(digits)) : "";
    });
    cantineForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const error = cantineForm.querySelector("[data-cantine-error]");
      error.hidden = true;
      const amount = moneyOf(cantineForm.amount);
      if (!amount) {
        error.hidden = false;
        error.textContent = "Indiquez le montant à ajouter au compte cantine.";
        return;
      }
      const button = cantineForm.querySelector("[type=submit]");
      button.disabled = true;
      try {
        await api(`/api/etudiants/${id}/cantine`, { method: "POST", body: JSON.stringify({ amount }) });
        saved("Compte cantine rechargé");
        showStudent(screen, id);
      } catch (caught) {
        error.hidden = false;
        error.textContent = caught.message;
        button.disabled = false;
      }
    });
  }
  document.querySelectorAll("[data-costume-cancel]").forEach((button) => button.addEventListener("click", async () => {
    const reason = window.prompt("Motif de l'annulation de ce versement de costume (au moins 5 caractères) :");
    if (!reason) return;
    try {
      await api(`/api/costumes/${button.dataset.costumeCancel}/annuler`, { method: "POST", body: JSON.stringify({ reason }) });
      saved("Versement du costume annulé");
      showStudent(screen, id);
    } catch (caught) {
      saved(caught.message);
    }
  }));
  document.querySelector("#edit-name")?.addEventListener("click", () => openNameEdit(student, () => showStudent(screen, id)));
  document.querySelector("#edit-matricule")?.addEventListener("click", () => openMatriculeEdit(student, () => showStudent(screen, id)));
  document.querySelector("#change-program")?.addEventListener("click", () => openProgramChange(student, situation, () => showStudent(screen, id)));
  const balanceAction = (selector, path, question, done) => document.querySelector(selector)?.addEventListener("click", async () => {
    const reason = window.prompt(question);
    if (reason === null) return;
    try {
      await api(`/api/etudiants/${id}/${path}`, { method: "POST", body: JSON.stringify({ reason }) });
      saved(done);
      showStudent(screen, id);
    } catch (caught) {
      saved(caught.message);
    }
  });
  balanceAction("#settle-balance", "solder",
    `Mettre le reste à payer à 0 pour ${student.name} ? Le reste actuel (${gnf(situation.reste)}) sera considéré comme réglé. Les paiements et reçus ne changent pas.\n\nMotif (au moins 5 caractères) :`,
    "Reste mis à 0 : l'étudiant est soldé");
  balanceAction("#reopen-balance", "retablir-reste",
    `Rétablir le reste de ${gnf(data.settled || 0)} pour ${student.name} ?\n\nMotif (au moins 5 caractères) :`,
    "Reste rétabli");
  document.querySelector("#grant-scholarship")?.addEventListener("click", async () => {
    const typed = window.prompt(`Montant total de la bourse pour ${student.name}, en GNF.\nIl est déduit des frais dus. L'inscription déjà payée reste un encaissement. La bourse n'entre pas dans l'encaissé.`,
      student.scholarshipAmount ? grouped(student.scholarshipAmount) : "");
    if (typed === null) return;
    const amount = typed.replace(/\D/g, "");
    if (!amount) {
      saved("Indiquez le montant total de la bourse");
      return;
    }
    try {
      await api(`/api/etudiants/${id}/bourse`, { method: "POST", body: JSON.stringify({ amount }) });
      saved("Bourse enregistrée (montant hors finances)");
      showStudent(screen, id);
    } catch (caught) {
      saved(caught.message);
    }
  });
  document.querySelector("#custom-fee")?.addEventListener("click", async () => {
    const typed = window.prompt(`Prix annuel exceptionnel pour ${student.name} (scolarité + inscription, sans remise), en GNF.\nLaisser vide pour revenir au barème normal.`,
      student.customFee !== null ? grouped(student.customFee) : "");
    if (typed === null) return;
    const reason = window.prompt("Motif (au moins 5 caractères) :", student.customFeeReason || "");
    if (reason === null) return;
    try {
      await api(`/api/etudiants/${id}/prix`, { method: "PUT", body: JSON.stringify({ amount: typed.replace(/\D/g, ""), reason }) });
      saved(typed.replace(/\D/g, "") ? "Prix exceptionnel enregistré" : "Retour au barème normal");
      showStudent(screen, id);
    } catch (caught) {
      saved(caught.message);
    }
  });
  document.querySelectorAll("[data-correct]").forEach((button) => button.addEventListener("click", () => {
    const payment = data.payments.find((item) => String(item.id) === button.dataset.correct);
    if (payment) openPaymentCorrection(payment, student, () => showStudent(screen, id));
  }));
  document.querySelector("#costume-count")?.addEventListener("change", async (event) => {
    const select = event.currentTarget;
    select.disabled = true;
    try {
      await api(`/api/etudiants/${id}/costume-nombre`, { method: "PUT", body: JSON.stringify({ quantity: Number(select.value) }) });
      saved(`Nombre de costumes : ${select.value}`);
      showStudent(screen, id);
    } catch (caught) {
      saved(caught.message);
      select.value = select.dataset.current;
      select.disabled = false;
    }
  });
  document.querySelector("#pay-this").addEventListener("click", () => {
    state.prefillStudent = { ...student, situation };
    state.screen = "paiement";
    state.idempotencyKey = newKey();
    render();
  });
}

function openNameEdit(student, onDone) {
  const dialog = document.createElement("dialog");
  dialog.className = "sheet notice";
  dialog.setAttribute("closedby", "none");
  dialog.innerHTML = `<form class="name-form" novalidate>
      <div class="dialog-head"><div><p class="mark">Fiche de ${esc(student.name)}</p><h2>Corriger le nom</h2></div>
        <button class="dialog-close" type="button" data-close>Fermer</button></div>
      <p class="muted">Corrigez une erreur de saisie. Les reçus et la carte afficheront le nom corrigé. Le compte étudiant suit le nouveau nom.</p>
      <div class="duo"><p><label>Nom</label><input name="lastName" value="${esc(student.lastName)}" required autocomplete="off"></p>
        <p><label>Prénom</label><input name="firstName" value="${esc(student.firstName)}" required autocomplete="off"></p></div>
      <p class="muted">Aperçu du compte : <strong data-email>${esc(student.accountEmail || "—")}</strong></p>
      <p class="error" data-error hidden></p>
      <div class="row-actions"><button class="btn secondary" type="button" data-close>Annuler</button><button class="btn" type="submit">Enregistrer le nom</button></div>
    </form>`;
  document.body.appendChild(dialog);
  const form = dialog.querySelector("form");
  const preview = form.querySelector("[data-email]");
  const syncEmail = () => { preview.textContent = studentAddress(form.firstName.value, form.lastName.value) || "—"; };
  form.firstName.addEventListener("input", syncEmail);
  form.lastName.addEventListener("input", syncEmail);
  const close = () => { dialog.close(); dialog.remove(); };
  dialog.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", close));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const error = form.querySelector("[data-error]");
    const button = form.querySelector("[type=submit]");
    error.hidden = true;
    button.disabled = true;
    try {
      const result = await api(`/api/etudiants/${student.id}/nom`, { method: "PUT", body: JSON.stringify({
        lastName: form.lastName.value,
        firstName: form.firstName.value,
      }) });
      close();
      if (!result.changed) saved("Nom inchangé");
      else if (result.student.accountEmail && result.student.accountEmail !== result.previousEmail) {
        saved(`Nom corrigé : ${result.student.name}. Compte étudiant : ${result.student.accountEmail}. Réimprimez la carte.`);
      } else if (result.card?.ok === false) {
        saved(`Nom corrigé : ${result.student.name}. La carte sera mise à jour à la prochaine synchronisation.`);
      } else saved(`Nom corrigé : ${result.student.name}. Réimprimez la carte.`);
      onDone();
    } catch (caught) {
      error.hidden = false;
      error.textContent = caught.message;
      button.disabled = false;
    }
  });
  dialog.showModal();
  form.lastName.select();
}

function openMatriculeEdit(student, onDone) {
  const dialog = document.createElement("dialog");
  dialog.className = "sheet notice";
  dialog.setAttribute("closedby", "none");
  dialog.innerHTML = `<form class="matricule-form" novalidate>
      <div class="dialog-head"><div><p class="mark">Fiche de ${esc(student.name)}</p><h2>Modifier le matricule</h2></div>
        <button class="dialog-close" type="button" data-close>Fermer</button></div>
      <p class="muted">Le matricule actuel est <strong>${esc(student.matricule)}</strong>. Le nouveau numéro s'applique à la scolarité, à la carte et à la cantine. Les reçus déjà émis gardent l'ancien numéro.</p>
      <label>Nouveau matricule</label>
      <input name="matricule" value="${esc(student.matricule)}" maxlength="31" autocomplete="off" required>
      <p class="muted">Lettres, chiffres et tirets, de 3 à 31 caractères (ex. UA26AT0001).</p>
      <p class="error" data-error hidden></p>
      <div class="row-actions"><button class="btn secondary" type="button" data-close>Annuler</button><button class="btn" type="submit">Enregistrer le matricule</button></div>
    </form>`;
  document.body.appendChild(dialog);
  const form = dialog.querySelector("form");
  const close = () => { dialog.close(); dialog.remove(); };
  dialog.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", close));
  form.matricule.addEventListener("input", () => { form.matricule.value = form.matricule.value.toUpperCase().replace(/\s+/g, ""); });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const error = form.querySelector("[data-error]");
    const button = form.querySelector("[type=submit]");
    error.hidden = true;
    button.disabled = true;
    try {
      const result = await api(`/api/etudiants/${student.id}/matricule`, { method: "PUT", body: JSON.stringify({ matricule: form.matricule.value }) });
      close();
      if (!result.previousMatricule) saved("Matricule inchangé");
      else if (result.card?.ok === false) saved(`Matricule ${result.student.matricule} enregistré. La carte sera mise à jour à la prochaine synchronisation.`);
      else saved(`Matricule ${result.student.matricule} enregistré. Réimprimez la carte.`);
      onDone();
    } catch (caught) {
      error.hidden = false;
      error.textContent = caught.message;
      button.disabled = false;
    }
  });
  dialog.showModal();
  form.matricule.select();
}

function openProgramChange(student, situation, onDone) {
  const yearOptions = {
    bachelor: [["bachelor_1", "1re année"], ["bachelor_2", "2e année"], ["bachelor_3", "3e année"]],
    master: [["master_1", "1re année"], ["master_2", "2e année"]],
    cpi: [["cpi_1", "CPI 1"], ["cpi_2", "CPI 2"]],
    miage: [["miage_1", "MIAGE 1"], ["miage_2", "MIAGE 2"], ["miage_3", "MIAGE 3"]],
  };
  const trackOptions = {
    general: [["bachelor", "Bachelor"], ["master", "Master"]],
    tech: [["cpi", "Cycle Préparatoire Intégré (CPI)"], ["miage", "MIAGE"]],
  };
  const trackOf = (level) => String(level || "").split("_")[0];
  const dialog = document.createElement("dialog");
  dialog.className = "sheet notice";
  dialog.setAttribute("closedby", "none");
  const programs = sortSchools(state.catalog.programs.map((item) => ({ ...item, program: item.name })))
    .map((item) => `<option value="${item.id}" ${item.id === student.programId ? "selected" : ""}>${esc(item.name)}</option>`).join("");
  dialog.innerHTML = `<form class="matricule-form" novalidate>
      <div class="dialog-head"><div><p class="mark">Fiche de ${esc(student.name)}</p><h2>Changer d'école ou de programme</h2></div>
        <button class="dialog-close" type="button" data-close>Fermer</button></div>
      <p class="muted">Actuellement : <strong>${esc(student.program)}</strong> · ${esc(levelLabel(student.level))}. Les frais suivent le tarif de la nouvelle école et du nouveau programme. Les paiements et les reçus déjà émis ne changent pas.</p>
      <label>Nouvelle école</label><select name="programId" required>${programs}</select>
      <div class="duo"><p><label>Cycle</label><select name="track" required></select></p>
        <p><label>Année</label><select name="level" required></select></p></div>
      <p class="banner" data-fee></p>
      <label>Matricule</label>
      <input name="matricule" value="${esc(student.matricule)}" maxlength="31" autocomplete="off" required>
      <p class="muted" data-matricule-hint>Le matricule reste ${esc(student.matricule)}.</p>
      <label>Motif du changement</label><textarea name="reason" rows="2" required placeholder="Ex. : l'étudiant passe de la Business School à l'École de Droit, Master 1"></textarea>
      <p class="error" data-error hidden></p>
      <div class="row-actions"><button class="btn secondary" type="button" data-close>Annuler</button><button class="btn" type="submit">Enregistrer le changement</button></div>
    </form>`;
  document.body.appendChild(dialog);
  const form = dialog.querySelector("form");
  const close = () => { dialog.close(); dialog.remove(); };
  dialog.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", close));
  const program = () => state.catalog.programs.find((item) => item.id === Number(form.programId.value));
  const techSchool = () => String(program()?.code || "").toUpperCase() === "TECH";
  let proposed = student.matricule;
  const syncTracks = () => {
    const tracks = trackOptions[techSchool() ? "tech" : "general"];
    const previous = form.track.value || trackOf(student.level);
    form.track.innerHTML = tracks.map(([code, label]) => `<option value="${code}">${label}</option>`).join("");
    if (tracks.some(([code]) => code === previous)) form.track.value = previous;
  };
  const syncYears = () => {
    const options = yearOptions[form.track.value] || [];
    const previous = form.level.value || student.level;
    form.level.innerHTML = options.map(([code, label]) => `<option value="${code}">${label}</option>`).join("");
    if (options.some(([code]) => code === previous)) form.level.value = previous;
  };
  const syncFee = () => {
    const box = form.querySelector("[data-fee]");
    if (student.customFee !== null) {
      box.textContent = `Prix exceptionnel conservé : ${gnf(student.customFee)} pour l'année. Les frais ne changent pas avec le programme.`;
      return;
    }
    const fee = state.catalog.fees.find((item) => item.program_id === Number(form.programId.value) && item.level === form.level.value);
    if (!fee) {
      box.textContent = "Aucun tarif pour ce programme dans cette école.";
      return;
    }
    const fees = state.catalog.registrationFees || { bachelor: 0, master: 0, reenrollment: 500000 };
    const registration = student.enrollmentKind === "reinscription"
      ? (fees.reenrollment || 500000)
      : (form.level.value.startsWith("master") ? fees.master : (techSchool() ? (fees.techBachelor ?? fees.bachelor) : fees.bachelor));
    const total = fee.tuition_amount + registration;
    const over = situation.paid - total;
    box.textContent = `Nouveaux frais annuels : ${gnf(total)} (scolarité ${gnf(fee.tuition_amount)} + inscription ${gnf(registration)}), avant remise ou bourse. Frais dus actuellement : ${gnf(situation.due)}. Déjà versé : ${gnf(situation.paid)}.${over > 0 ? ` Le déjà versé dépasse les nouveaux frais de ${gnf(over)} : ce sera un trop-perçu.` : ""}${form.level.value.startsWith("master") ? " Pas de remise de paiement comptant en Master : si elle était appliquée, elle sera retirée." : ""}`;
  };
  const matriculeHint = () => {
    form.querySelector("[data-matricule-hint]").textContent = form.matricule.value === student.matricule
      ? `Le matricule reste ${student.matricule}.`
      : `Nouveau matricule. La carte sera renommée ; les reçus déjà émis gardent ${student.matricule}. Remettez ${student.matricule} pour garder l'ancien.`;
  };
  const proposeMatricule = async () => {
    const untouched = form.matricule.value === proposed;
    if (Number(form.programId.value) === student.programId) {
      proposed = student.matricule;
    } else {
      try {
        proposed = (await api(`/api/etudiants/prochain-matricule?ecole=${encodeURIComponent(form.programId.value)}`)).matricule;
      } catch {
        proposed = student.matricule;
      }
    }
    if (untouched) form.matricule.value = proposed;
    matriculeHint();
  };
  form.programId.addEventListener("change", () => { syncTracks(); syncYears(); syncFee(); proposeMatricule(); });
  form.track.addEventListener("change", () => { syncYears(); syncFee(); });
  form.level.addEventListener("change", syncFee);
  form.matricule.addEventListener("input", () => {
    form.matricule.value = form.matricule.value.toUpperCase().replace(/\s+/g, "");
    matriculeHint();
  });
  syncTracks();
  syncYears();
  syncFee();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const error = form.querySelector("[data-error]");
    const button = form.querySelector("[type=submit]");
    error.hidden = true;
    button.disabled = true;
    try {
      const result = await api(`/api/etudiants/${student.id}/programme`, { method: "PUT", body: JSON.stringify({
        programId: Number(form.programId.value),
        level: form.level.value,
        matricule: form.matricule.value,
        reason: form.reason.value.trim(),
      }) });
      close();
      const parts = [`${result.student.program} · ${levelLabel(result.student.level)} enregistré. Frais dus : ${gnf(result.situation.due)}, reste ${gnf(result.situation.reste)}.`];
      if (result.discountRemoved) parts.push("La remise de paiement comptant a été retirée (pas de remise en Master).");
      if (result.situation.credit) parts.push(`Trop-perçu : ${gnf(result.situation.credit)}.`);
      if (result.previousMatricule) parts.push(`Nouveau matricule ${result.student.matricule}.`);
      parts.push(result.card?.ok === false ? "La carte sera mise à jour à la prochaine synchronisation." : "Réimprimez la carte.");
      saved(parts.join(" "));
      onDone();
    } catch (caught) {
      error.hidden = false;
      error.textContent = caught.message;
      button.disabled = false;
    }
  });
  dialog.showModal();
}

function openPaymentCorrection(payment, student, onDone) {
  const dialog = document.createElement("dialog");
  dialog.className = "sheet notice";
  dialog.setAttribute("closedby", "none");
  const methods = state.catalog.methods.map((item) => `<option value="${item.code}" ${item.code === payment.method ? "selected" : ""}>${esc(item.label)}</option>`).join("");
  const bachelor = !String(student.level || "").startsWith("master");
  dialog.innerHTML = `<form class="matricule-form" novalidate>
      <div class="dialog-head"><div><p class="mark">${esc(student.name)}${payment.receipt_number ? ` · reçu ${esc(payment.receipt_number)}` : ""}</p><h2>Corriger le paiement</h2></div>
        <button class="dialog-close" type="button" data-close>Fermer</button></div>
      <p class="muted">Réservé à l'administrateur. Le paiement saisi par erreur (${esc(gnf(payment.amount))} du ${esc(frenchDay(payment.paid_on))}) est annulé avec un avoir, puis un nouveau reçu est émis avec les montants corrigés. Rien n'est effacé de l'historique.</p>
      <div class="duo"><p><label>Bonne scolarité versée (GNF, sans le costume)</label><input name="amount" inputmode="numeric" value="${esc(grouped(payment.amount))}" required></p>
        <p><label>Date</label><input name="paidOn" type="date" value="${esc(String(payment.paid_on).slice(0, 10))}" required></p></div>
      <div class="duo"><p><label>Moyen de paiement</label><select name="method" required>${methods}</select></p>
        <p><label>Référence <span class="muted">(facultatif)</span></label><input name="reference" value="${esc(payment.reference || "")}"></p></div>
      ${bachelor ? `<p><label>Remise de ${gnf(state.catalog.cashDiscount || 0)}</label><select name="cashDiscount">
        <option value="">Ne pas changer</option><option value="oui">Oui, déduire la remise</option><option value="non">Non, retirer la remise</option></select></p>` : ""}
      <label>Motif de la correction</label><textarea name="reason" rows="2" required placeholder="Ex. : montant mal saisi, 2.500.000 au lieu de 25.000.000"></textarea>
      <p class="error" data-error hidden></p>
      <div class="row-actions"><button class="btn secondary" type="button" data-close>Annuler</button><button class="btn" type="submit">Corriger et émettre le nouveau reçu</button></div>
    </form>`;
  document.body.appendChild(dialog);
  const form = dialog.querySelector("form");
  const key = newKey();
  const close = () => { dialog.close(); dialog.remove(); };
  dialog.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", close));
  form.amount.addEventListener("input", (event) => {
    const digits = event.target.value.replace(/[^\d]/g, "");
    event.target.value = digits ? grouped(Number(digits)) : "";
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const error = form.querySelector("[data-error]");
    const button = form.querySelector("[type=submit]");
    error.hidden = true;
    const amount = moneyOf(form.amount);
    const reason = form.reason.value.trim();
    if (!amount || reason.length < 5) {
      error.hidden = false;
      error.textContent = !amount ? "Indiquez le bon montant de scolarité." : "Indiquez le motif de la correction (au moins 5 caractères).";
      return;
    }
    button.disabled = true;
    try {
      const result = await api(`/api/paiements/${payment.id}/corriger`, { method: "POST", body: JSON.stringify({
        amount,
        paidOn: form.paidOn.value,
        method: form.method.value,
        reference: form.reference.value.trim(),
        cashDiscount: form.cashDiscount?.value || "",
        reason,
        idempotencyKey: key,
      }) });
      close();
      saved(`Paiement corrigé. Nouveau reçu ${result.receiptNumber}, ancien reçu annulé (avoir ${result.creditNote}).`);
      onDone(result);
    } catch (caught) {
      if (caught.data?.code === "AMOUNT_TOO_HIGH") notifyOverpay(caught.message);
      error.hidden = false;
      error.textContent = caught.message;
      button.disabled = false;
    }
  });
  dialog.showModal();
  form.amount.select();
}

function cantineCard(cantine, studentId) {
  const canCredit = allowed("payment.create") || allowed("cards.manage");
  if (!cantine?.found) {
    const note = cantine?.unavailable
      ? "Le compte cantine n'a pas pu être lu. Réessayez, ou ouvrez Cartes → Atelier étudiants."
      : "Pas de fiche carte pour ce matricule. Le solde cantine se crée dans Cartes → Atelier étudiants.";
    return `<article class="card costume-box" style="margin-top:14px"><h2>Cantine</h2><p class="muted">${esc(note)}</p></article>`;
  }
  const fin = cantine.abonnementFin ? frenchDay(cantine.abonnementFin) : "";
  const etat = cantine.abonne
    ? `Abonné${cantine.abonnementMois ? ` · ${cantine.abonnementMois} mois` : ""}${fin ? ` jusqu'au ${fin}` : ""}`
    : "Non abonné · le QR affichera Abonné seulement après enregistrement de l'abonnement";
  const mois = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => `<option value="${n}">${n} mois · ${gnf(n * 600000)}</option>`).join("");
  return `<article class="card costume-box" style="margin-top:14px">
    <div class="costume-head"><h2>Cantine</h2><span class="tag ${cantine.abonne ? "solde" : cantine.solde > 0 ? "partiel" : "aucun_paiement"}">${cantine.abonne ? "Abonné" : cantine.solde > 0 ? "Compte approvisionné" : "Non abonné"}</span></div>
    <p>${esc(etat)}</p>
    <div class="stat-row">
      <div class="stat-tile"><span>Solde du compte (repas à la caisse)</span><strong>${gnf(cantine.solde)}</strong></div>
      <div class="stat-tile"><span>Prix d'un repas (QR)</span><strong>${gnf(cantine.prixRepas || 0)}</strong></div>
    </div>
    ${canCredit && !cantine.abonne ? `<form id="abonnement-form" class="costume-form" novalidate>
        <p><label>Abonnement élèves (600 000 FG / mois, plat du jour et une bouteille d'eau)</label>
        <select name="mois">${mois}</select></p>
        <button class="btn" type="submit">Enregistrer l'abonnement</button>
        <p class="error" data-abonnement-error hidden></p>
      </form>
      <form id="cantine-form" class="costume-form" novalidate>
        <p><label>Ou recharger le compte repas (autre montant, sans abonnement)</label><input name="amount" inputmode="numeric" required placeholder="Ex. 50.000"></p>
        <button class="btn secondary" type="submit">Recharger le compte</button>
        <p class="error" data-cantine-error hidden></p>
      </form>
      <p class="muted">C'est l'abonnement, pas le solde, qui s'affiche sur le QR déjà imprimé. Un versement de 600 000 FG (ou 1 200 000, etc.) est bien un abonnement.</p>` : canCredit && cantine.abonne ? `<p class="muted">Le QR de la carte imprimée affiche maintenant l'abonnement. Aucun débit à chaque repas.</p>` : `<p class="muted">L'abonnement (600 000 FG / mois) s'affiche sur le QR une fois enregistré.</p>`}
  </article>`;
}

function costumeCard(costume) {
  if (!costume) return "";
  if (costume.required === false || costume.status === "sans_costume") {
    return `<article class="card costume-box" style="margin-top:14px">
      <div class="costume-head"><h2>Costume</h2><span class="tag aucun_paiement">Pas de costume</span></div>
      <p class="muted">Les étudiants en Master n'ont pas de costume à payer.</p>
    </article>`;
  }
  const tone = { paye: "solde", partiel: "partiel", non_paye: "en_retard", non_fixe: "aucun_paiement" }[costume.status] || "aucun_paiement";
  const share = costume.price ? Math.min(100, Math.round(costume.paid / costume.price * 100)) : 0;
  const methodLabel = (code) => state.catalog.methods.find((item) => item.code === code)?.label || "—";
  const canPay = allowed("payment.create") && costume.price > 0 && costume.reste > 0;
  const quantity = costume.quantity || 1;
  const minimum = costume.unitPrice ? Math.max(1, Math.ceil(costume.paid / costume.unitPrice)) : 1;
  const counts = Array.from({ length: 10 }, (_, index) => index + 1).filter((count) => count >= minimum || count === quantity)
    .map((count) => `<option value="${count}" ${count === quantity ? "selected" : ""}>${count} costume${count > 1 ? "s" : ""}</option>`).join("");
  return `<article class="card costume-box" style="margin-top:14px">
    <div class="costume-head"><h2>${quantity > 1 ? `Costumes (${quantity})` : "Costume"}</h2>
      ${costume.price && allowed("payment.create") ? `<label class="costume-count">Nombre<select id="costume-count" data-current="${quantity}">${counts}</select></label>` : ""}
      <span class="tag ${tone}">${esc(costume.statusLabel)}</span></div>
    ${costume.price ? `<div class="stat-row">
        <div class="stat-tile"><span>${quantity > 1 ? `${quantity} × ${esc(gnf(costume.unitPrice))}` : "Prix du costume"}</span><strong>${gnf(costume.price)}</strong></div>
        <div class="stat-tile"><span>Montant versé</span><strong>${gnf(costume.paid)}</strong></div>
        <div class="stat-tile ${costume.reste ? "alert" : ""}"><span>Reste à payer</span><strong>${gnf(costume.reste)}</strong></div>
      </div>
      <span class="step-bar costume-bar" aria-hidden="true"><i style="width:${share}%"></i></span>`
    : `<p class="muted">Le prix du costume n'est pas encore fixé. L'administrateur le règle dans Tarifs.</p>`}
    ${costume.entries.length ? `<div class="table-scroll"><table><thead><tr><th>Date</th><th class="num">Montant</th><th>Moyen</th><th>Reçu</th><th></th></tr></thead><tbody>
      ${costume.entries.map((entry) => `<tr><td class="when-cell">${esc(frenchDay(entry.paid_on))}</td><td class="num"><strong>${gnf(entry.amount)}</strong></td><td>${esc(methodLabel(entry.method))}</td>
        <td>${entry.receipt_number ? `<a href="/api/recus/${entry.receipt_id}.pdf" target="_blank">${esc(entry.receipt_number)}</a>`
          : entry.costume_receipt_number ? `<a href="/api/costumes/${entry.id}/recu.pdf" target="_blank">${esc(entry.costume_receipt_number)}</a>${entry.counted ? printButton(`/api/costumes/${entry.id}/recu.pdf`) : ""}`
          : `<span class="muted">Saisi sur la fiche</span>`}</td>
        <td>${!entry.counted ? `<span class="tag trop_percu">Annulé</span>${entry.cancel_reason ? ` <span class="muted">${esc(entry.cancel_reason)}</span>` : ""}` : (!entry.payment_id && allowed("payment.cancel") ? `<button class="btn secondary" type="button" data-costume-cancel="${entry.id}">Annuler</button>` : "")}</td></tr>`).join("")}
    </tbody></table></div>` : ""}
    ${canPay ? `<form id="costume-form" class="costume-form" novalidate>
        <p><label>Avance ou solde costume (GNF)</label><input name="amount" inputmode="numeric" required placeholder="Reste ${esc(grouped(costume.reste))} — une avance est possible"></p>
        <p><label>Date</label><input name="paidOn" type="date" required></p>
        <p><label>Moyen de paiement</label><select name="method">${state.catalog.methods.map((item) => `<option value="${item.code}">${esc(item.label)}</option>`).join("")}</select></p>
        <p><label>Observation <span class="muted">(facultatif)</span></label><input name="note" placeholder="Ex. avance costume"></p>
        <button class="btn" type="submit">Enregistrer le versement</button>
        <p class="error" data-costume-error hidden></p>
      </form>
      <p class="muted">Le reçu indique le prix du costume, l'avance versée ce jour et le reste à payer.</p>` : ""}
  </article>`;
}

function openPaymentUpdate(record, onDone) {
  const dialog = document.querySelector("#update-dialog");
  const methodLabel = (code) => state.catalog.methods.find((item) => item.code === code)?.label || code || "—";
  const history = record.history || [];
  const lastValid = history.filter((item) => item.status === "valide").at(-1);
  const methods = state.catalog.methods.map((item) => `<option value="${item.code}" ${item.code === lastValid?.method ? "selected" : ""}>${esc(item.label)}</option>`).join("");
  const identity = [record.matricule, record.program, record.level ? levelLabel(record.level) : ""].filter(Boolean).map(esc).join(" · ");
  dialog.innerHTML = `<form id="update-form" class="update-sheet" novalidate>
      <div class="dialog-head update-head">
        <div><p class="mark">Mise à jour du paiement</p><h2>${esc(record.name)}</h2><p class="muted">${identity}</p></div>
        <button class="dialog-close" id="close-update" type="button">Fermer</button>
      </div>
      <div class="stat-row update-tiles">
        <div class="stat-tile"><span>Montant dû</span><strong>${gnf(record.due)}</strong></div>
        <div class="stat-tile"><span>Déjà versé</span><strong>${gnf(record.tuitionPaid)}</strong></div>
        <div class="stat-tile ${record.reste ? "alert" : ""}"><span>Reste à payer</span><strong>${gnf(record.reste)}</strong></div>
      </div>
      <section class="update-history">
        <h3>Historique des versements <span class="muted">(${record.count})</span></h3>
        <div class="table-scroll"><table><thead><tr><th>Date</th><th class="num">Montant</th><th>Moyen</th><th>Reçu</th>${allowed("payment.cancel") ? "<th></th>" : ""}</tr></thead><tbody>
          ${history.map((item) => `<tr class="${item.status === "annule" ? "is-cancelled" : ""}">
            <td class="when-cell">${esc(frenchDay(item.paid_on))}</td>
            <td class="num"><strong>${gnf(item.amount)}</strong>${item.costume_amount ? `<br><span class="muted">Costume à part : ${gnf(item.costume_amount)}</span>` : ""}</td>
            <td>${esc(methodLabel(item.method))}${item.status === "annule" ? ` <span class="tag trop_percu">Annulé</span>` : ""}</td>
            <td>${item.receipt_number ? `<a href="/api/recus/${item.receipt_id}.pdf" target="_blank">${esc(item.receipt_number)}</a>` : `<span class="muted">Avant l'application</span>`}</td>
            ${allowed("payment.cancel") ? `<td>${item.status === "valide" ? `<button class="btn secondary" type="button" data-correct="${item.id}">Corriger</button>` : ""}</td>` : ""}
          </tr>`).join("")}
          ${(record.costumeOnly || []).map((item) => `<tr>
            <td class="when-cell">${esc(frenchDay(item.paid_on))}</td>
            <td class="num"><span class="muted">Costume payé seul :</span> <strong>${gnf(item.amount)}</strong></td>
            <td>${esc(methodLabel(item.method))}</td>
            <td>${item.costume_receipt_number ? `<a href="/api/costumes/${item.id}/recu.pdf" target="_blank">${esc(item.costume_receipt_number)}</a>${printButton(`/api/costumes/${item.id}/recu.pdf`)}` : `<span class="muted">Saisi sur la fiche</span>`}</td>
            ${allowed("payment.cancel") ? "<td></td>" : ""}
          </tr>`).join("")}
        </tbody></table></div>
      </section>
      <section class="update-new">
        <h3>Nouveau versement</h3>
        <p class="muted">Il s'ajoute à l'historique, rien n'est effacé. Le nouveau reçu reprend tous les versements précédents : c'est lui qui fait foi.</p>
        <div class="duo"><p><label>Scolarité versée ce jour (GNF, sans le costume)</label><input name="amount" inputmode="numeric" placeholder="${record.reste ? `Reste ${esc(grouped(record.reste))} · 0 si costume seul` : "0 si costume seul"}"></p>
        <p><label>Date</label><input name="paidOn" type="date" required value="${new Date().toISOString().slice(0, 10)}"></p></div>
        ${discountField()}
        <div id="update-preview" class="receipt-preview" hidden></div>
        ${costumeField()}
        <div class="duo"><p><label>Moyen de paiement</label><select name="method" required>${methods}</select></p>
        <p><label>Référence <span class="muted">(facultatif)</span></label><input name="reference" placeholder="Transaction, chèque ou bordereau"></p></div>
        <label>Observation <span class="muted">(facultatif)</span></label><textarea name="note" rows="2" placeholder="Motif du versement"></textarea>
        <p id="update-error" class="error" hidden></p>
        <button class="btn" type="submit">Enregistrer et émettre le reçu</button>
      </section>
    </form>`;
  dialog.showModal();
  document.querySelector("#close-update").addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", (event) => event.preventDefault());
  dialog.querySelectorAll("[data-correct]").forEach((button) => button.addEventListener("click", () => {
    const wrong = history.find((item) => String(item.id) === button.dataset.correct);
    if (!wrong) return;
    dialog.close();
    openPaymentCorrection(wrong, record, () => onDone?.());
  }));
  const form = document.querySelector("#update-form");
  const key = newKey();
  const payment = { id: record.lastPaymentId };
  const paintPreview = (data) => {
    const box = document.querySelector("#update-preview");
    if (!box) return;
    box.hidden = false;
    box.innerHTML = `<p class="preview-title"><span>Ce que portera le reçu</span></p>
      <p><span>Déjà versé avant ce jour</span><strong>${gnf(data.paidBefore)}</strong></p>
      <p class="today"><span>Versé ce jour</span><strong>${gnf(data.todayAmount)}</strong></p>
      <p><span>Cumul versé</span><strong>${gnf(data.paidAfter)}</strong></p>
      <p class="reste"><span>Reste à payer après ce versement</span><strong>${gnf(data.reste)}</strong></p>
      <p class="seal"><span>Mention du reçu</span><strong>${esc(data.seal)}</strong></p>
      ${data.limitedMessage ? `<p class="limited">${esc(data.limitedMessage)}</p>` : ""}
      ${data.cashDiscount ? `<p class="muted">Remise de ${gnf(state.catalog.cashDiscount || 0)} déduite du montant dû.</p>` : ""}`;
  };
  const refreshUpdatePreview = async () => {
    const amountValue = Number(form.amount.value.replace(/\D/g, ""));
    if (!amountValue) {
      document.querySelector("#update-preview").hidden = true;
      return;
    }
    try {
      const data = await api(`/api/paiements/${payment.id}/apercu`, { method: "POST", body: JSON.stringify({
        amount: amountValue,
        paidOn: form.paidOn.value,
        cashDiscount: discountChosen(form),
      }) });
      paintPreview(data);
    } catch (caught) {
      const box = document.querySelector("#update-preview");
      if (box) box.innerHTML = `<p class="error">${esc(caught.message)}</p>`;
    }
  };
  form.amount.addEventListener("input", (event) => {
    const digits = event.target.value.replace(/[^\d]/g, "");
    event.target.value = digits ? grouped(Number(digits)) : "";
    refreshUpdatePreview();
  });
  form.paidOn.addEventListener("change", refreshUpdatePreview);
  form.cashDiscount.addEventListener("change", refreshUpdatePreview);
  showDiscountFor(form, record.level, record.customFee ?? null);
  showCostumeFor(form, record.level);
  wireCostume(form);
  refreshUpdatePreview();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const error = document.querySelector("#update-error");
    error.hidden = true;
    const button = form.querySelector("[type=submit]");
    const amountValue = Number(form.amount.value.replace(/\D/g, ""));
    const costumeOnly = !amountValue && moneyOf(form.costumeAmount) > 0;
    const missing = [];
    if (!amountValue && !costumeOnly) missing.push("la scolarité versée (ou le costume s'il est payé seul)");
    if (!form.paidOn.value) missing.push("la date");
    if (!form.method.value) missing.push("le moyen de paiement");
    if (missing.length) {
      error.hidden = false;
      error.textContent = `Renseignez ${missing.join(", ")} avant d'enregistrer.`;
      return;
    }
    button.disabled = true;
    if (costumeOnly) {
      try {
        const result = await api(`/api/etudiants/${record.studentId}/costume`, { method: "POST", body: JSON.stringify({
          amount: moneyOf(form.costumeAmount),
          quantity: Number(form.costumeQuantity?.value) || null,
          paidOn: form.paidOn.value,
          method: form.method.value,
          note: form.note.value.trim() || "Costume payé seul",
        }) });
        dialog.close();
        saved("Versement du costume enregistré");
        const success = document.querySelector("#pay-success");
        if (success) success.innerHTML = `<div class="banner">Costume enregistré pour ${esc(record.name)}. ${costumeReceiptLink(result.receipt)} Reste costume : ${gnf(result.reste)}. Ce reçu reprend la scolarité et le costume.</div>`;
        if (onDone) onDone(null);
      } catch (caught) {
        if (caught.data?.code === "AMOUNT_TOO_HIGH") notifyOverpay(caught.message);
        error.hidden = false;
        error.textContent = caught.message;
        button.disabled = false;
      }
      return;
    }
    const payload = {
      amount: amountValue,
      costumeAmount: moneyOf(form.costumeAmount),
      costumeQuantity: Number(form.costumeQuantity?.value) || null,
      cashDiscount: discountChosen(form),
      paidOn: form.paidOn.value,
      method: form.method.value,
      reference: form.reference.value.trim(),
      note: form.note.value.trim(),
      idempotencyKey: key,
    };
    try {
      let result;
      try {
        result = await api(`/api/paiements/${payment.id}/mettre-a-jour`, { method: "POST", body: JSON.stringify(payload) });
      } catch (caught) {
        if (caught.data?.code === "DUPLICATE_REFERENCE" && window.confirm("Cette référence existe déjà. Continuer quand même ?")) {
          result = await api(`/api/paiements/${payment.id}/mettre-a-jour`, { method: "POST", body: JSON.stringify({ ...payload, acceptDuplicateReference: true }) });
        } else throw caught;
      }
      dialog.close();
      saved("Versement ajouté");
      if (onDone) onDone(result);
      } catch (caught) {
        if (caught.data?.code === "AMOUNT_TOO_HIGH") notifyOverpay(caught.message);
        error.hidden = false;
        error.textContent = caught.message;
        button.disabled = false;
      }
    });
}

async function loadCashPayments() {
  const box = document.querySelector("#cash-payments");
  if (!box) return;
  const data = await api("/api/caisse/etudiants");
  if (!data.students.length) {
    box.innerHTML = `<div class="empty"><span class="empty-icon" aria-hidden="true">GNF</span><p><strong>Aucun paiement enregistré.</strong></p><p class="muted">Cliquez sur « Ouvrir la caisse » : chaque paiement validé apparaîtra ici avec son reçu, et y restera.</p></div>`;
    return;
  }
  const { totals } = data;
  const plural = (count, word) => `${count} ${word}${count > 1 ? "s" : ""}`;
  const summary = `${plural(totals.students, "étudiant")} · ${plural(totals.payments, "versement")} · ${gnf(totals.tuition)} de scolarité${totals.costume ? ` · ${gnf(totals.costume)} de costumes à part` : ""}`;
  box.innerHTML = `<div class="cash-tools">
      <input id="cash-search" type="search" placeholder="Nom, matricule ou numéro de reçu" aria-label="Rechercher un étudiant">
      <p class="cash-count" id="cash-count">${summary}</p>
    </div>
    <p class="muted cash-legend">Total des versements validés, toutes dates confondues : scolarité ${gnf(totals.tuition)}${totals.costume ? ` ; costumes, comptés à part : ${gnf(totals.costume)}` : ""}. Les versements saisis à l'import comptent aussi.${totals.cancelled ? ` ${plural(totals.cancelled, "versement annulé")} non compté${totals.cancelled > 1 ? "s" : ""}.` : ""}</p>
    <div class="table-scroll"><table class="cash-table"><thead><tr><th>Dernier versement</th><th>Étudiant</th><th class="num">Total versé</th><th class="num">Reste à payer</th><th>Dernier reçu</th><th class="actions">Action</th></tr></thead><tbody>
    ${data.students.map((row) => `<tr hidden data-find="${esc(`${row.name} ${row.matricule} ${row.history.map((item) => item.receipt_number || "").join(" ")} ${(row.costumeOnly || []).map((item) => item.costume_receipt_number || "").join(" ")}`.toLowerCase())}">
      <td class="when-cell">${esc(frenchDay(row.lastPaidOn))}</td>
      <td><div class="who-cell"><strong>${esc(row.name)}</strong><span class="muted">${esc(row.matricule)}</span></div></td>
      <td class="num"><strong>${gnf(row.tuitionPaid)}</strong>${row.costumePaid ? `<br><span class="muted">Costume à part : ${gnf(row.costumePaid)}</span>` : ""}<br><span class="muted">${plural(row.count, "versement")}${row.cancelled ? ` · ${row.cancelled} annulé${row.cancelled > 1 ? "s" : ""}` : ""}</span></td>
      <td class="num">${row.reste ? gnf(row.reste) : `<span class="tag solde">Soldé</span>`}</td>
      <td class="receipt">${row.receiptNumber ? `<a href="${row.receiptUrl}" target="_blank">${esc(row.receiptNumber)}</a>${printButton(row.receiptUrl)}` : `<span class="muted">Avant l'application</span>`}</td>
      <td class="actions"><div class="row-actions">${row.lastPaymentId && allowed("payment.create") ? `<button data-update="${row.studentId}" class="btn secondary" type="button">Mettre à jour</button>` : ""}</div></td>
    </tr>`).join("")}
  </tbody></table></div>
  <div class="pager" id="cash-pager"><button type="button" id="cash-prev">Précédent</button><span id="cash-page"></span><button type="button" id="cash-next">Suivant</button></div>`;
  const search = box.querySelector("#cash-search");
  const rows = [...box.querySelectorAll("tbody tr")];
  const perPage = 10;
  let page = state.cashPage || 1;
  const paint = () => {
    const query = search.value.trim().toLowerCase();
    const matches = rows.filter((row) => !query || row.dataset.find.includes(query));
    const pages = Math.max(1, Math.ceil(matches.length / perPage));
    page = Math.min(Math.max(1, page), pages);
    if (!query) state.cashPage = page;
    const visible = new Set(matches.slice((page - 1) * perPage, page * perPage));
    rows.forEach((row) => { row.hidden = !visible.has(row); });
    box.querySelector("#cash-count").textContent = query ? `${matches.length} sur ${plural(totals.students, "étudiant")}` : summary;
    box.querySelector("#cash-page").textContent = matches.length
      ? `${(page - 1) * perPage + 1}–${Math.min(page * perPage, matches.length)} sur ${matches.length} · page ${page} / ${pages}`
      : "Aucun étudiant ne correspond";
    box.querySelector("#cash-prev").disabled = page <= 1;
    box.querySelector("#cash-next").disabled = page >= pages;
  };
  search.addEventListener("input", () => { page = 1; paint(); });
  box.querySelector("#cash-prev").addEventListener("click", () => { page -= 1; paint(); });
  box.querySelector("#cash-next").addEventListener("click", () => { page += 1; paint(); });
  paint();
  document.querySelectorAll("#cash-payments [data-update]").forEach((button) => button.addEventListener("click", () => {
    const record = data.students.find((item) => String(item.studentId) === button.dataset.update);
    openPaymentUpdate(record, async (result) => {
      const success = document.querySelector("#pay-success");
      if (success && result?.receiptNumber) {
        success.innerHTML = `<div class="banner">Versement ajouté à l'historique de ${esc(record.name)}. Nouveau reçu <a href="/api/recus/${result.receiptId}.pdf" target="_blank">${esc(result.receiptNumber)}</a>${printButton(`/api/recus/${result.receiptId}.pdf`)} : il reprend tous les versements précédents.</div>`;
      }
      await loadCashPayments();
    });
  }));
}

async function showPayment(screen) {
  screen.innerHTML = `<div class="top"><div><p class="mark">Caisse</p><h1>Enregistrer un paiement</h1>
      <p class="lead">Une ligne par étudiant. « Mettre à jour » ajoute le versement du jour à son historique, sans rien effacer, et émet un reçu qui reprend tous les versements précédents.</p></div>
      <button class="btn" id="open-pay" type="button">Ouvrir la caisse</button></div>
    <p id="pay-success"></p>
    <article class="card"><h2>Encaissements par étudiant</h2><div id="cash-payments"><p class="muted">Chargement…</p></div></article>
    <dialog id="update-dialog" class="sheet" closedby="none"></dialog>
    <dialog id="pay-dialog" class="sheet" closedby="none"><form id="pay-form">
        <div class="dialog-head"><h2>Encaissement</h2><button class="dialog-close" id="close-pay" type="button">Fermer</button></div>
        <label>Étudiant</label><input id="search" placeholder="Nom ou matricule" autocomplete="off" value="${esc(state.prefillStudent?.name || "")}" required>
        <div id="results"></div><input type="hidden" name="studentId" value="${esc(state.prefillStudent?.id || "")}">
        <div id="current"></div>
        <div class="duo"><p><label>Scolarité versée (GNF, sans le costume)</label><input name="amount" inputmode="numeric" placeholder="0 si seul le costume est payé"></p>
        <p><label>Date</label><input name="paidOn" type="date" required></p></div>
        ${discountField()}
        ${costumeField()}
        <label>Moyen de paiement</label><select name="method" required>${state.catalog.methods.map((item) => `<option value="${item.code}">${esc(item.label)}</option>`).join("")}</select>
        <label>Référence de transaction <span class="muted">(facultatif)</span></label><input name="reference" placeholder="Numéro de transaction, chèque ou bordereau">
        <label>Observation <span class="muted">(facultatif)</span></label><textarea name="note" placeholder="Motif du versement"></textarea>
        <label>Justificatif (image ou PDF, 2 Mo)</label><input name="file" type="file" accept="image/*,application/pdf">
        <div id="preview" class="preview"><p class="muted">Choisissez un étudiant et un montant.</p></div>
        <p id="pay-error" class="error" hidden></p>
        <button class="btn" type="submit">Valider le paiement</button>
      </form></dialog>`;
  const dialog = document.querySelector("#pay-dialog");
  const openPay = () => dialog.showModal();
  document.querySelector("#open-pay").addEventListener("click", openPay);
  document.querySelector("#close-pay").addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", (event) => event.preventDefault());
  if (state.prefillStudent) openPay();
  await loadCashPayments();
  document.querySelector("#pay-form [name=paidOn]").value = new Date().toISOString().slice(0, 10);
  const search = document.querySelector("#search");
  if (state.prefillStudent) showCurrent(state.prefillStudent);
  search.addEventListener("input", async () => {
    const data = await api(`/api/etudiants?q=${encodeURIComponent(search.value)}`);
    document.querySelector("#results").innerHTML = data.students.slice(0, 6).map((student) => `<button type="button" data-pick="${student.id}">${esc(student.name)} · ${esc(student.matricule)} · reste ${gnf(student.situation.reste)}</button>`).join("");
    document.querySelectorAll("[data-pick]").forEach((button) => button.addEventListener("click", async () => {
      const picked = data.students.find((student) => String(student.id) === button.dataset.pick);
      document.querySelector("#pay-form [name=studentId]").value = picked.id;
      search.value = picked.name;
      document.querySelector("#results").innerHTML = "";
      showCurrent(picked);
      refreshPreview();
    }));
  });
  document.querySelector("#pay-form [name=amount]").addEventListener("input", (event) => {
    const digits = event.target.value.replace(/[^\d]/g, "");
    event.target.value = digits ? grouped(Number(digits)) : "";
    refreshPreview();
  });
  wireCostume(document.querySelector("#pay-form"), refreshPreview);
  ["paidOn", "method", "reference", "cashDiscount"].forEach((name) => document.querySelector(`#pay-form [name=${name}]`).addEventListener("change", refreshPreview));
  document.querySelector("#pay-form").addEventListener("submit", submitPayment);
}

function showDiscountFor(form, level, customFee = null) {
  const row = form?.querySelector(".discount-row");
  if (!row) return;
  row.hidden = String(level || "").startsWith("master") || customFee !== null;
  if (row.hidden) form.cashDiscount.value = "non";
}

function showCostumeFor(form, level) {
  const box = form?.querySelector(".costume-block");
  if (!box) return;
  const master = String(level || "").startsWith("master");
  box.hidden = master;
  if (master) {
    if (form.costumeAmount) form.costumeAmount.value = "";
    if (form.costumeQuantity) form.costumeQuantity.value = "";
  }
}

function showCurrent(student) {
  const form = document.querySelector("#pay-form");
  showDiscountFor(form, student.level, student.customFee ?? null);
  showCostumeFor(form, student.level);
  const situation = student.situation;
  if (!situation) {
    document.querySelector("#current").innerHTML = `<div class="preview"><p><strong>${esc(student.name)}</strong> · ${esc(student.matricule)}</p></div>`;
    return;
  }
  document.querySelector("#current").innerHTML = `<div class="preview"><p><strong>${esc(student.name)}</strong> · ${esc(student.matricule)}</p>
    <p>Frais ${gnf(situation.due)} · déjà payé ${gnf(situation.paid)} · reste ${gnf(situation.reste)}</p>
    <p><span class="tag ${situation.status}">${esc(situation.statusLabel)}</span></p></div>`;
}

async function refreshPreview() {
  const form = document.querySelector("#pay-form");
  if (!form) return;
  const studentId = form.studentId.value;
  const amount = moneyOf(form.amount);
  const costumeAmount = moneyOf(form.costumeAmount);
  const costumeQuantity = Number(form.costumeQuantity?.value) || null;
  if (!studentId || (!amount && !costumeAmount)) return;
  try {
    const data = await api("/api/paiements/apercu", { method: "POST", body: JSON.stringify({
      studentId: Number(studentId), amount, costumeAmount, costumeQuantity, paidOn: form.paidOn.value,
      cashDiscount: discountChosen(form),
      reference: form.reference.value,
    }) });
    const costume = data.costume;
    if (data.costumeOnly) {
      document.querySelector("#preview").innerHTML = `<p><strong>Costume seul</strong> : aucune scolarité versée aujourd'hui, un reçu costume sera émis.</p>
        <p>Costume${costume.quantity > 1 ? ` : ${costume.quantity} × ${gnf(costume.unitPrice)} = ${gnf(costume.price)}` : ` : prix ${gnf(costume.price)}`} · versé ce jour <strong>${gnf(costume.today || 0)}</strong> · déjà versé ${gnf(costume.paid)} · reste après ${gnf(costume.resteAfter)}</p>
        <p class="muted">Scolarité inchangée : reste ${gnf(data.after.reste)}.</p>
        ${data.warnings.map((warning) => `<p class="limited">${esc(warning)}</p>`).join("")}`;
      return;
    }
    document.querySelector("#preview").innerHTML = `<p>Scolarité versée ce jour : <strong>${gnf(amount)}</strong></p>
      <p>Montant dû : <strong>${gnf(data.after.due)}</strong></p>
      <p>Cumul versé : <strong>${gnf(data.after.paid)}</strong></p>
      <p>Reste après ce paiement : <strong>${gnf(data.after.reste)}</strong></p>
      <p>Statut après : ${esc(data.after.statusLabel)}</p>
      ${costume?.price ? `<p>Costume (à part, hors scolarité)${costume.quantity > 1 ? ` : ${costume.quantity} × ${gnf(costume.unitPrice)} = ${gnf(costume.price)}` : ` : prix ${gnf(costume.price)}`} · versé ce jour ${gnf(costume.today || 0)} · déjà versé ${gnf(costume.paid)} · reste après ${gnf(costume.resteAfter)}</p>` : ""}
      ${data.warnings.map((warning) => `<p class="limited">${esc(warning)}</p>`).join("")}`;
  } catch (error) {
    document.querySelector("#preview").innerHTML = `<p class="error">${esc(error.message)}</p>`;
  }
}

async function submitPayment(event) {
  event.preventDefault();
  const error = document.querySelector("#pay-error");
  error.hidden = true;
  const form = event.target;
  const button = form.querySelector("[type=submit]");
  button.disabled = true;
  if (!form.studentId.value) {
    error.hidden = false;
    error.textContent = "Choisissez un étudiant dans la liste.";
    button.disabled = false;
    return;
  }
  const amount = moneyOf(form.amount);
  const costumeOnly = !amount && moneyOf(form.costumeAmount) > 0;
  if (!amount && !costumeOnly) {
    error.hidden = false;
    error.textContent = "Indiquez la scolarité versée, ou le montant du costume s'il est payé seul.";
    button.disabled = false;
    return;
  }
  if (!form.paidOn.value) {
    error.hidden = false;
    error.textContent = "Indiquez la date du versement.";
    button.disabled = false;
    return;
  }
  if (costumeOnly) {
    try {
      const result = await api(`/api/etudiants/${form.studentId.value}/costume`, { method: "POST", body: JSON.stringify({
        amount: moneyOf(form.costumeAmount),
        quantity: Number(form.costumeQuantity?.value) || null,
        paidOn: form.paidOn.value,
        method: form.method.value,
        note: form.note.value.trim() || "Costume payé seul",
      }) });
      document.querySelector("#pay-dialog")?.close();
      saved("Versement du costume enregistré");
      const success = document.querySelector("#pay-success");
      if (success) success.innerHTML = `<div class="banner">Costume enregistré. ${costumeReceiptLink(result.receipt)} Reste costume : ${gnf(result.reste)}. Ce reçu reprend la scolarité et le costume.</div>`;
      form.costumeAmount.value = "";
      await loadCashPayments();
    } catch (caught) {
      if (caught.data?.code === "AMOUNT_TOO_HIGH") notifyOverpay(caught.message);
      error.hidden = false;
      error.textContent = caught.message;
    } finally {
      button.disabled = false;
    }
    return;
  }
  const file = form.file.files[0];
  let attachment = null;
  if (file) attachment = { dataBase64: await fileToData(file), mime: file.type };
  const payload = {
    studentId: Number(form.studentId.value),
    amount,
    costumeAmount: moneyOf(form.costumeAmount),
    costumeQuantity: Number(form.costumeQuantity?.value) || null,
    cashDiscount: discountChosen(form),
    paidOn: form.paidOn.value,
    method: form.method.value,
    reference: form.reference.value.trim(),
    note: form.note.value.trim(),
    idempotencyKey: state.idempotencyKey,
    attachment,
  };
  try {
    let result;
    try {
      result = await api("/api/paiements", { method: "POST", body: JSON.stringify(payload) });
    } catch (caught) {
      if (caught.data?.code === "DUPLICATE_REFERENCE" && window.confirm("Cette référence existe déjà. Continuer quand même ?")) {
        result = await api("/api/paiements", { method: "POST", body: JSON.stringify({ ...payload, acceptDuplicateReference: true }) });
      } else throw caught;
    }
    document.querySelector("#pay-dialog")?.close();
    saved("Paiement enregistré");
    const success = document.querySelector("#pay-success");
    if (success) {
      const costumeNote = result.costume?.today ? ` Costume versé : ${gnf(result.costume.today)}, reste costume ${gnf(result.costume.reste)}.` : "";
      success.innerHTML = `<div class="banner">Paiement enregistré. Reçu <a href="/api/recus/${result.receiptId}.pdf" target="_blank">${esc(result.receiptNumber)}</a>${printButton(`/api/recus/${result.receiptId}.pdf`)}. Reste après paiement : ${gnf(result.after.reste)}. ${result.after.reste <= 0 ? "Mention du reçu : PAYÉ." : "Mention du reçu : ACOMPTE REÇU."}${costumeNote}</div>`;
    }
    if (form.costumeAmount) form.costumeAmount.value = "";
    if (form.cashDiscount) form.cashDiscount.value = "non";
    state.idempotencyKey = newKey();
    await loadCashPayments();
  } catch (caught) {
    if (caught.data?.code === "AMOUNT_TOO_HIGH") notifyOverpay(caught.message);
    error.hidden = false;
    error.textContent = caught.message;
  } finally {
    button.disabled = false;
  }
}

/** prenom.nom@univ-africaiim.com : le prénom le plus court (3 lettres au moins) et le nom le plus court. */
function studentAddress(firstName, lastName) {
  const words = (value) => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[’']/g, "")
    .split(/[^a-z0-9-]+/).map((word) => word.replace(/^-+|-+$/g, "")).filter(Boolean);
  const shortest = (list) => {
    const meaningful = list.filter((word) => word.replace(/-/g, "").length >= 3);
    return (meaningful.length ? meaningful : list).reduce((best, word) => (word.length < best.length ? word : best));
  };
  const first = words(firstName);
  const last = words(lastName);
  return first.length && last.length ? `${shortest(first)}.${shortest(last)}@univ-africaiim.com` : "";
}

function costumePriceSetting() {
  return Number(state.catalog?.settings?.costume_price || 0);
}

function discountField() {
  return `<p class="discount-row"><label>Remise de ${gnf(state.catalog.cashDiscount || 0)}</label><select name="cashDiscount">
      <option value="non">Non, pas de remise</option>
      <option value="oui">Oui, déduire ${gnf(state.catalog.cashDiscount || 0)}</option>
    </select></p>`;
}

function discountChosen(form) {
  const select = form?.querySelector("[name=cashDiscount]");
  return Boolean(select && !select.closest("[hidden]") && select.value === "oui");
}

function costumeField(label = "Avance ou solde costume (GNF)") {
  const price = costumePriceSetting();
  if (!price) return `<div class="costume-block"><p class="muted costume-hint">Costume : prix non fixé. L'administrateur le règle dans Tarifs.</p></div>`;
  const counts = Array.from({ length: 10 }, (_, index) => index + 1)
    .map((count) => `<option value="${count}">${count} costume${count > 1 ? "s" : ""} · ${gnf(count * price)}</option>`).join("");
  return `<div class="costume-block"><div class="costume-field">
      <div class="duo">
        <p><label>${esc(label)} <span class="muted">(avance possible)</span></label><input name="costumeAmount" inputmode="numeric" placeholder="0, une avance, ou le prix entier"></p>
        <p><label>Nombre de costumes</label><select name="costumeQuantity"><option value="">Selon le montant versé</option>${counts}</select></p>
      </div>
      <p class="costume-live muted" data-costume-live>Prix unitaire : ${gnf(price)}. Vous pouvez verser une avance ; le reçu indiquera le versé et le reste.</p>
    </div></div>`;
}

/** Nombre de costumes retenu à l'écran : celui choisi, sinon celui que le montant paie exactement. */
function costumeCountOf(form) {
  const price = costumePriceSetting();
  const chosen = Number(form.costumeQuantity?.value || 0);
  if (chosen) return chosen;
  const amount = moneyOf(form.costumeAmount);
  return price && amount > price && amount % price === 0 ? Math.min(20, amount / price) : null;
}

function wireCostume(form, onChange = () => {}, { fillOnCount = false } = {}) {
  const price = costumePriceSetting();
  const live = form.querySelector("[data-costume-live]");
  if (!form.costumeAmount || !price) return;
  const paint = () => {
    const amount = moneyOf(form.costumeAmount);
    const count = costumeCountOf(form) || 1;
    if (!amount && !form.costumeQuantity.value) {
      live.textContent = `Prix unitaire : ${gnf(price)}. Une avance est possible. Pour 2 costumes, versez ${gnf(2 * price)} ou choisissez « 2 costumes ».`;
      return;
    }
    const total = count * price;
    const rest = Math.max(0, total - amount);
    live.innerHTML = `<strong>${count} costume${count > 1 ? "s" : ""} × ${esc(gnf(price))} = ${esc(gnf(total))}</strong>${amount ? ` · ${rest ? `avance ${esc(gnf(amount))} · reste ${esc(gnf(rest))} (inscrit sur le reçu)` : `soldé ${esc(gnf(amount))}`}` : ""}`;
  };
  form.costumeAmount.addEventListener("input", (event) => {
    const digits = event.target.value.replace(/[^\d]/g, "");
    event.target.value = digits ? grouped(Number(digits)) : "";
    paint();
    onChange();
  });
  let filled = 0;
  form.costumeQuantity.addEventListener("change", () => {
    const amount = moneyOf(form.costumeAmount);
    if (fillOnCount && (!amount || amount === filled)) {
      filled = Number(form.costumeQuantity.value || 0) * price;
      form.costumeAmount.value = filled ? grouped(filled) : "";
    }
    paint();
    onChange();
  });
}

function moneyOf(input) {
  return Number(String(input?.value || "").replace(/\D/g, "") || 0);
}

function fileToData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function showJournal(screen) {
  screen.innerHTML = `<div class="top"><div><p class="mark">Caisse</p><h1>Journal du jour</h1>
      <p class="lead">Les encaissements d'une journée, avec leur total de contrôle.</p></div>
      <div class="row-actions"><a class="btn secondary" id="download-journal" href="/api/listes/journal.pdf">Télécharger la liste</a>
      <label class="top-field">Date du journal<input id="journal-date" type="date"></label></div></div>
    <div id="journal"></div>`;
  const input = document.querySelector("#journal-date");
  input.value = new Date().toISOString().slice(0, 10);
  const load = async () => {
    const download = document.querySelector("#download-journal");
    if (download) download.href = `/api/listes/journal.pdf?date=${encodeURIComponent(input.value)}`;
    const data = await api(`/api/journal?date=${input.value}`);
    document.querySelector("#journal").innerHTML = `<div class="stat-row">
        <div class="stat-tile strong"><span>Total encaissé</span><strong>${gnf(data.total)}</strong></div>
        <div class="stat-tile"><span>Paiements</span><strong>${data.count}</strong></div>
        <div class="stat-tile ${data.controlOk ? "ok" : "alert"}"><span>Contrôle</span><strong>${data.controlOk ? "Cohérent" : "Écart"}</strong></div>
        ${data.byMethod.map((item) => `<div class="stat-tile"><span>${esc(item.label)}</span><strong>${gnf(item.amount)}</strong></div>`).join("")}
      </div>
      ${data.unconfirmed ? `<div class="banner">${data.unconfirmed} paiement(s) ont une date à confirmer (import).</div>` : ""}
      <article class="card"><h2>Encaissements</h2>${data.rows.length ? `<div class="table-scroll"><table><thead><tr><th>Reçu</th><th>Étudiant</th><th class="num">Montant</th><th>Agent</th></tr></thead><tbody>
      ${data.rows.map((row) => `<tr><td><span class="tag action">${esc(row.receipt || "—")}</span></td><td class="name"><strong>${esc(row.last_name)}</strong> ${esc(row.first_name)}</td><td class="num"><strong>${gnf(row.amount)}</strong></td><td>${esc(row.agent)}</td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty"><span class="empty-icon" aria-hidden="true">GNF</span><p><strong>Aucun encaissement ce jour-là.</strong></p><p class="muted">Choisissez une autre date en haut à droite.</p></div>`}</article>`;
  };
  input.addEventListener("change", load);
  await load();
}

function plural(count, word) {
  return `${count} ${word}${count > 1 ? "s" : ""}`;
}

const WORD_UNITS = ["zéro", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix", "onze", "douze", "treize",
  "quatorze", "quinze", "seize", "dix-sept", "dix-huit", "dix-neuf"];

function tensInWords(n, plural) {
  if (n < 20) return WORD_UNITS[n];
  if (n < 70) {
    const tens = ["", "", "vingt", "trente", "quarante", "cinquante", "soixante"][Math.floor(n / 10)];
    const unit = n % 10;
    return unit === 0 ? tens : unit === 1 ? `${tens} et un` : `${tens}-${WORD_UNITS[unit]}`;
  }
  if (n < 80) return n === 71 ? "soixante et onze" : `soixante-${WORD_UNITS[n - 60]}`;
  return n === 80 ? (plural ? "quatre-vingts" : "quatre-vingt") : `quatre-vingt-${WORD_UNITS[n - 80]}`;
}

function hundredsInWords(n, plural) {
  if (n < 100) return tensInWords(n, plural);
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  const word = hundreds === 1 ? "cent" : `${WORD_UNITS[hundreds]} cent`;
  if (!rest) return hundreds > 1 && plural ? `${word}s` : word;
  return `${word} ${tensInWords(rest, plural)}`;
}

function amountInWords(amount) {
  if (!Number.isInteger(amount) || amount <= 0) return "";
  if (amount === 1) return "un franc guinéen";
  const parts = [];
  let rest = amount;
  for (const [value, one, many, plural] of [[1e9, "milliard", "milliards", true], [1e6, "million", "millions", true], [1e3, "mille", "mille", false]]) {
    if (rest < value) continue;
    const count = Math.floor(rest / value);
    rest -= count * value;
    parts.push(value === 1e3 && count === 1 ? "mille" : `${hundredsInWords(count, plural)} ${count > 1 ? many : one}`);
  }
  if (rest) parts.push(hundredsInWords(rest, true));
  const round = amount >= 1e6 && amount % 1e6 === 0;
  return `${parts.join(" ")} ${round ? "de " : ""}francs guinéens`;
}

function longFrenchDate(iso) {
  const [year, month, day] = String(iso || "").slice(0, 10).split("-").map(Number);
  if (!year) return "";
  return `${day === 1 ? "1er" : day} ${months[month - 1].toLowerCase()} ${year}`;
}

function costumeReceiptLink(receipt) {
  if (!receipt?.number) return "";
  const url = `/api/costumes/${receipt.id}/recu.pdf`;
  return `Reçu <a href="${url}" target="_blank">${esc(receipt.number)}</a>${printButton(url)}.`;
}

function printButton(url) {
  return ` <button class="print-link" type="button" data-print-url="${esc(url)}">Imprimer</button>`;
}

document.addEventListener("click", (event) => {
  const button = event.target.closest?.("[data-print-url]");
  if (!button) return;
  event.preventDefault();
  printDocument(button.dataset.printUrl);
});

/** Onglet ouvert pendant le clic : un onglet ouvert après une réponse du serveur serait bloqué par le navigateur. */
function openPrintTab() {
  const tab = window.open("", "_blank");
  if (tab) tab.document.title = "Impression…";
  return tab;
}

/**
 * Le document s'ouvre dans un onglet d'impression (imprimer.html) qui l'affiche comme une page web, puis
 * la fenêtre d'impression du système propose toutes les imprimantes installées sur ce poste. Imprimer
 * directement le PDF échoue sous Safari et, selon les versions, sous Windows.
 */
function printDocument(url, tab = null) {
  const page = `/imprimer.html?src=${encodeURIComponent(url)}`;
  const win = tab && !tab.closed ? tab : window.open(page, "_blank");
  if (!win) {
    saved("Le navigateur a bloqué l'onglet d'impression. Autorisez les fenêtres pour ce site, puis recommencez.");
    return;
  }
  if (win === tab) win.location.href = page;
  saved("Le document s'ouvre dans un nouvel onglet avec la fenêtre d'impression : choisissez l'imprimante parmi celles installées sur cet ordinateur.");
}

function dischargeText(values) {
  const blank = (value, hint) => (String(value || "").trim() ? `<strong>${esc(value)}</strong>` : `<span class="blank">${esc(hint)}</span>`);
  const amount = Number(values.amount || 0);
  return `<p>Je soussigné(e), ${blank(values.receiverName, "nom et prénom de la personne qui reçoit")}, ${blank(values.receiverPosition, "poste occupé")},
      reconnais avoir reçu de ${blank(values.giverName, "nom et prénom de la personne qui remet")}
      la somme de ${amount ? `<strong>${esc(gnf(amount))}</strong> (<strong>${esc(amountInWords(amount))}</strong>)` : `<span class="blank">montant</span>`}.</p>
    <p>Cette somme m'a été remise au titre de : ${blank(values.reason, "motif du versement")}.</p>
    <p>Je reconnais la réception effective de cette somme et déclare en assumer désormais l'entière responsabilité, la personne qui me l'a remise en étant déchargée.</p>
    <p>La présente décharge est établie pour servir et valoir ce que de droit.</p>
    <p>Fait à ${blank(values.city, "ville")}, le <strong>${esc(longFrenchDate(values.issuedOn))}</strong>.</p>`;
}

async function showExpenses(screen) {
  const filters = state.expenseFilters || {};
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
  const data = await api(`/api/depenses${query ? `?${query}` : ""}`);
  const { summary, defaults } = data;
  const categories = defaults.categories;
  const canCancel = allowed("payment.cancel");
  const top = data.byCategory[0]?.amount || 1;
  const row = (item) => {
    const cancelled = item.status === "annule";
    const state = cancelled ? `<span class="exp-state off">Annulée</span>`
      : item.handed_at ? `<span class="exp-state done">Remis</span>` : `<span class="exp-state wait">À remettre</span>`;
    const handover = cancelled ? `Motif d'annulation : ${esc(item.cancel_reason || "—")}`
      : `Donné par ${esc(item.giver_name)} · ${item.handed_at
        ? `remis le ${esc(frenchMoment(item.handed_at))}${item.handed_by_name ? ` (noté par ${esc(item.handed_by_name)})` : ""}`
        : "argent pas encore remis"}`;
    return `<li class="exp-item ${cancelled ? "is-cancelled" : ""}">
      <div class="exp-item-head">
        <span class="tag action">${esc(item.number)}</span>
        <span class="muted">${esc(frenchDay(item.issued_on))}</span>
        ${state}
        <strong class="exp-amount">${gnf(item.amount)}</strong>
      </div>
      <div class="exp-item-body">
        <div class="exp-who"><strong>${esc(item.receiver_name)}</strong><span class="muted">${esc(item.receiver_position)}</span></div>
        <div class="exp-what"><span class="exp-cat exp-cat-${esc(item.category)}">${esc(item.categoryLabel)}</span><span class="exp-reason">${esc(item.reason)}</span></div>
      </div>
      <div class="exp-item-foot">
        <p class="muted">${handover}</p>
        ${cancelled ? "" : `<div class="exp-actions">
          ${item.handed_at ? "" : `<button class="btn exp-hand" type="button" data-hand="${item.id}" data-number="${esc(item.number)}" data-amount="${esc(gnf(item.amount))}" data-receiver="${esc(item.receiver_name)}">Marquer remis</button>`}
          <button class="btn secondary" type="button" data-print="${item.id}">Imprimer</button>
          <a class="btn secondary" href="/api/depenses/${item.id}.pdf" target="_blank">PDF</a>
          ${canCancel ? `<button class="btn ghost" type="button" data-cancel-expense="${item.id}" data-number="${esc(item.number)}">Annuler</button>` : ""}
        </div>`}
      </div>
    </li>`;
  };
  screen.innerHTML = `<div class="top"><div><p class="mark">Trésorerie</p><h1>Dépenses</h1>
      <p class="lead">Chaque sortie d'argent fait l'objet d'une décharge de responsabilité financière numérotée, signée par les deux parties et imprimable tout de suite.</p></div>
      <div class="row-actions"><a class="btn secondary" href="/api/listes/depenses.pdf${query ? `?${query}` : ""}">Télécharger la liste</a><button class="btn" id="new-expense" type="button">Nouvelle décharge</button></div></div>
    <section class="exp-kpis">
      <article class="exp-kpi main"><span>Dépensé aujourd'hui</span><strong>${gnf(summary.today)}</strong><small>${plural(summary.todayCount, "décharge")}</small></article>
      <article class="exp-kpi"><span>Ce mois-ci</span><strong>${gnf(summary.month)}</strong><small>${plural(summary.monthCount, "décharge")}</small></article>
      <article class="exp-kpi"><span>Sur la période affichée</span><strong>${gnf(summary.period)}</strong><small>du ${esc(frenchDay(data.from))} au ${esc(frenchDay(data.to))}</small></article>
      <article class="exp-kpi ${summary.pendingCount ? "warn" : ""}"><span>Argent à remettre</span><strong>${gnf(summary.pending)}</strong><small>${summary.pendingCount ? `${plural(summary.pendingCount, "décharge")} pas encore remise${summary.pendingCount > 1 ? "s" : ""}` : "tout a été remis"}</small></article>
      <article class="exp-kpi ${summary.cancelledCount ? "warn" : ""}"><span>Annulées</span><strong>${summary.cancelledCount}</strong><small>non comptées dans les totaux</small></article>
    </section>
    <form class="exp-filters card" id="expense-filters">
      <label>Du<input type="date" name="du" value="${esc(data.from)}"></label>
      <label>Au<input type="date" name="au" value="${esc(data.to)}"></label>
      <label>Nature<select name="categorie"><option value="">Toutes</option>${categories.map((item) => `<option value="${item.code}" ${filters.categorie === item.code ? "selected" : ""}>${esc(item.label)}</option>`).join("")}</select></label>
      <label>État<select name="statut"><option value="">Toutes</option><option value="valide" ${filters.statut === "valide" ? "selected" : ""}>Valides</option><option value="a_remettre" ${filters.statut === "a_remettre" ? "selected" : ""}>À remettre</option><option value="remis" ${filters.statut === "remis" ? "selected" : ""}>Remises</option><option value="annule" ${filters.statut === "annule" ? "selected" : ""}>Annulées</option></select></label>
      <label class="grow">Recherche<input type="search" name="q" value="${esc(filters.q || "")}" placeholder="N°, bénéficiaire, motif…"></label>
      <button class="btn secondary" type="submit">Filtrer</button>
    </form>
    <div class="exp-layout">
      <article class="card exp-list"><h2>Décharges <span class="muted">· ${plural(data.expenses.length, "document")}</span></h2>
        ${data.expenses.length ? `<ul class="exp-items">${data.expenses.map(row).join("")}</ul>`
        : `<div class="empty"><span class="empty-icon" aria-hidden="true">GNF</span><p><strong>Aucune dépense sur cette période.</strong></p><p class="muted">« Nouvelle décharge » enregistre une sortie d'argent et imprime le document à signer.</p></div>`}
      </article>
      <aside class="card exp-side"><h2>Répartition</h2>
        ${data.byCategory.length ? data.byCategory.map((item) => `<div class="exp-bar">
            <p><span>${esc(item.label)}</span><strong>${gnf(item.amount)}</strong></p>
            <span class="exp-track"><i class="exp-cat-${esc(item.code)}" style="width:${Math.max(4, Math.round(item.amount / top * 100))}%"></i></span>
            <small class="muted">${plural(item.count, "décharge")}</small>
          </div>`).join("") : `<p class="muted">Les montants par nature de dépense s'afficheront ici.</p>`}
        <p class="exp-note">Une décharge enregistrée ne se modifie pas. En cas d'erreur, l'administrateur l'annule avec un motif, puis on en établit une nouvelle.</p>
      </aside>
    </div>
    <dialog id="expense-dialog" class="sheet exp-sheet" closedby="none"></dialog>`;

  document.querySelector("#expense-filters").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    state.expenseFilters = { du: form.du.value, au: form.au.value, categorie: form.categorie.value, statut: form.statut.value, q: form.q.value.trim() };
    showExpenses(screen);
  });
  document.querySelectorAll("[data-print]").forEach((button) => button.addEventListener("click", () => {
    printDocument(`/api/depenses/${button.dataset.print}.pdf`);
  }));
  document.querySelectorAll("[data-hand]").forEach((button) => button.addEventListener("click", async () => {
    const { number, amount, receiver } = button.dataset;
    if (!window.confirm(`Confirmer que ${amount} ont bien été remis à ${receiver} (décharge ${number}) ?\nCette action ne peut pas être annulée.`)) return;
    button.disabled = true;
    try {
      await api(`/api/depenses/${button.dataset.hand}/remis`, { method: "POST" });
      saved(`Décharge ${number} : argent remis`);
      showExpenses(screen);
    } catch (caught) {
      button.disabled = false;
      saved(caught.message);
    }
  }));
  document.querySelectorAll("[data-cancel-expense]").forEach((button) => button.addEventListener("click", async () => {
    const reason = window.prompt(`Motif de l'annulation de la décharge ${button.dataset.number} (au moins 5 caractères) :`);
    if (!reason) return;
    try {
      await api(`/api/depenses/${button.dataset.cancelExpense}/annuler`, { method: "POST", body: JSON.stringify({ reason }) });
      saved(`Décharge ${button.dataset.number} annulée`);
      showExpenses(screen);
    } catch (caught) {
      saved(caught.message);
    }
  }));
  document.querySelector("#new-expense").addEventListener("click", () => openExpenseForm(defaults, (expense, tab) => {
    printDocument(`/api/depenses/${expense.id}.pdf`, tab);
    showExpenses(screen);
  }));
}

function openExpenseForm(defaults, onCreated) {
  const dialog = document.querySelector("#expense-dialog");
  dialog.innerHTML = `<form id="expense-form" class="exp-form" novalidate>
      <div class="dialog-head"><div><p class="mark">Nouvelle dépense</p><h2>Décharge de responsabilité financière</h2></div>
        <button class="dialog-close" type="button" id="close-expense">Fermer</button></div>
      <div class="exp-form-grid">
        <div class="exp-fields">
          <fieldset><legend>Montant</legend>
            <div class="duo"><p><label>Montant remis (GNF)</label><input name="amount" inputmode="numeric" required placeholder="Ex. 1.500.000" autocomplete="off"></p>
              <p><label>Nature de la dépense</label><select name="category">${defaults.categories.map((item) => `<option value="${item.code}" ${item.code === "autre" ? "selected" : ""}>${esc(item.label)}</option>`).join("")}</select></p></div>
            <p class="exp-words" data-words>Le montant en lettres s'écrit tout seul.</p>
          </fieldset>
          <fieldset><legend>Personne qui reçoit l'argent</legend>
            <div class="duo"><p><label>Nom et prénom</label><input name="receiverName" required maxlength="120" autocomplete="off"></p>
              <p><label>Poste occupé</label><input name="receiverPosition" required maxlength="80" placeholder="Ex. Responsable logistique" autocomplete="off"></p></div>
          </fieldset>
          <fieldset><legend>Personne qui remet l'argent</legend>
            <p><label>Nom et prénom</label><input name="giverName" required maxlength="120" value="${esc(defaults.giverName)}" autocomplete="off"></p>
          </fieldset>
          <fieldset><legend>Motif et lieu</legend>
            <p><label>Motif du versement</label><textarea name="reason" rows="2" required maxlength="300" placeholder="Ex. Achat de fournitures de bureau pour le secrétariat"></textarea></p>
            <div class="duo"><p><label>Fait à</label><input name="city" required maxlength="60" value="${esc(defaults.city)}"></p>
              <p><label>Date</label><input value="${esc(longFrenchDate(defaults.today))}" readonly tabindex="-1"></p></div>
          </fieldset>
          <p class="error" id="expense-error" hidden></p>
          <div class="row-actions"><button class="btn secondary" type="button" id="cancel-expense">Annuler</button>
            <button class="btn" type="submit">Enregistrer et imprimer</button></div>
        </div>
        <section class="exp-paper" aria-label="Aperçu de la décharge">
          <header><img src="/logo.png" alt=""><div><strong>Université AFRICAIIM</strong><span>Décharge n° attribué à l'enregistrement</span></div></header>
          <h3>DÉCHARGE DE RESPONSABILITÉ FINANCIÈRE</h3>
          <div class="exp-paper-text" data-paper></div>
          <div class="exp-paper-signs">
            <div><span>La personne qui remet l'argent</span><strong data-sign-giver></strong><i>Signature</i></div>
            <div><span>La personne qui reçoit l'argent</span><strong data-sign-receiver></strong><i>Signature</i></div>
          </div>
        </section>
      </div>
    </form>`;
  dialog.showModal();
  const form = dialog.querySelector("#expense-form");
  const close = () => dialog.close();
  dialog.querySelector("#close-expense").addEventListener("click", close);
  dialog.querySelector("#cancel-expense").addEventListener("click", close);
  dialog.addEventListener("cancel", (event) => event.preventDefault());
  const values = () => ({
    amount: moneyOf(form.amount),
    receiverName: form.receiverName.value.trim(),
    receiverPosition: form.receiverPosition.value.trim(),
    giverName: form.giverName.value.trim(),
    reason: form.reason.value.trim(),
    city: form.city.value.trim(),
    category: form.category.value,
    issuedOn: defaults.today,
  });
  const paint = () => {
    const current = values();
    form.querySelector("[data-paper]").innerHTML = dischargeText(current);
    form.querySelector("[data-words]").textContent = current.amount ? `Soit ${amountInWords(current.amount)}.` : "Le montant en lettres s'écrit tout seul.";
    form.querySelector("[data-sign-giver]").textContent = current.giverName || "—";
    form.querySelector("[data-sign-receiver]").textContent = current.receiverName || "—";
  };
  form.amount.addEventListener("input", (event) => {
    const digits = event.target.value.replace(/[^\d]/g, "");
    event.target.value = digits ? grouped(Number(digits)) : "";
  });
  form.addEventListener("input", paint);
  paint();
  form.amount.focus();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const error = form.querySelector("#expense-error");
    error.hidden = true;
    const current = values();
    const missing = [];
    if (!current.amount) missing.push("le montant");
    if (current.receiverName.length < 3) missing.push("le nom de la personne qui reçoit");
    if (current.receiverPosition.length < 2) missing.push("son poste");
    if (current.giverName.length < 3) missing.push("le nom de la personne qui remet");
    if (current.reason.length < 3) missing.push("le motif");
    if (current.city.length < 2) missing.push("la ville");
    if (missing.length) {
      error.hidden = false;
      error.textContent = `Renseignez ${missing.join(", ")}.`;
      return;
    }
    const button = form.querySelector("[type=submit]");
    button.disabled = true;
    const tab = openPrintTab();
    try {
      const result = await api("/api/depenses", { method: "POST", body: JSON.stringify(current) });
      dialog.close();
      saved(`Décharge ${result.expense.number} enregistrée`);
      onCreated(result.expense, tab);
    } catch (caught) {
      tab?.close();
      error.hidden = false;
      error.textContent = caught.message;
      button.disabled = false;
    }
  });
}

async function showLate(screen) {
  const data = await api("/api/retards");
  const rows = [...data.students].sort((a, b) => b.situation.overdueAmount - a.situation.overdueAmount);
  const overdue = rows.reduce((sum, row) => sum + row.situation.overdueAmount, 0);
  const monogram = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  const card = (row, index) => {
    const due = row.situation.due || 1;
    const ratio = Math.max(8, Math.min(100, Math.round(row.situation.overdueAmount / due * 100)));
    const delay = Math.min(index, 14) * 40;
    const days = row.situation.agingDays || 0;
    const delayLabel = days > 1 ? `${days} jours de retard` : `${days} jour de retard`;
    return `<article class="late-card" style="animation-delay:${delay}ms" data-late="${esc(`${row.student.name} ${row.student.matricule} ${row.student.program}`.toLowerCase())}">
      <header>
        <span class="late-avatar" aria-hidden="true">${esc(monogram(row.student.name))}</span>
        <div>
          <h2>${esc(row.student.name)}</h2>
          <p>${esc(row.student.program || "")}</p>
          <p class="muted">${esc(row.student.matricule)} · ${esc(levelLabel(row.student.level))}</p>
        </div>
        <span class="tag en_retard">${esc(delayLabel)}</span>
      </header>
      <div class="late-figures">
        <p>Reste à payer<strong>${gnf(row.situation.reste)}</strong></p>
        <p class="due">Déjà échu<strong>${gnf(row.situation.overdueAmount)}</strong></p>
      </div>
      <div class="meter" aria-hidden="true"><span class="left" style="width:${ratio}%; animation-delay:${delay + 160}ms"></span></div>
      <p class="late-ratio">${ratio} % de la scolarité est déjà échu</p>
      <label>Message à envoyer</label>
      <textarea readonly>${esc(row.message)}</textarea>
      <div class="row-actions">
        <button class="btn secondary" data-copy="${row.student.id}" type="button">Copier</button>
        <button class="btn" data-log="${row.student.id}" type="button">Noter la relance</button>
      </div>
    </article>`;
  };
  screen.innerHTML = `<div class="top"><div><p class="mark">Communication</p><h1>Étudiants en retard</h1></div>
    <a class="btn secondary" href="/api/listes/retards.pdf">Télécharger les étudiants en retard</a></div>
    <section class="late-hero">
      <article class="late-stat">
        <p><span class="pulse" aria-hidden="true"></span> À relancer</p>
        <strong>${rows.length}</strong>
        <span>${rows.length > 1 ? "étudiants ont une échéance dépassée" : "étudiant a une échéance dépassée"}</span>
      </article>
      <article class="late-stat late-stat-gold" style="animation-delay:90ms">
        <p>Impayé déjà échu</p>
        <strong>${gnf(overdue)}</strong>
        <span>Copiez le message, puis notez la relance. Elle reste dans l'historique.</span>
      </article>
    </section>
    ${rows.length ? `<div class="late-tools">
      <input class="late-search" id="late-search" type="search" placeholder="Nom, matricule ou école" aria-label="Filtrer les étudiants en retard">
      <p class="muted" id="late-count">${rows.length} fiche${rows.length > 1 ? "s" : ""}</p>
    </div>
    <p class="late-none" id="late-none" hidden>Aucun étudiant ne correspond à cette recherche.</p>
    <div class="late-grid" id="late-grid">${rows.map(card).join("")}</div>` : `<article class="late-card late-empty"><h2>Personne en retard</h2><p>Toutes les échéances ouvertes sont à jour.</p></article>`}`;
  const search = document.querySelector("#late-search");
  const count = document.querySelector("#late-count");
  const none = document.querySelector("#late-none");
  search?.addEventListener("input", () => {
    const query = search.value.trim().toLowerCase();
    let visible = 0;
    document.querySelectorAll(".late-card").forEach((item) => {
      const show = !query || item.dataset.late.includes(query);
      item.hidden = !show;
      if (show) visible += 1;
    });
    if (count) count.textContent = query ? `${visible} fiche${visible > 1 ? "s" : ""} sur ${rows.length}` : `${rows.length} fiche${rows.length > 1 ? "s" : ""}`;
    if (none) none.hidden = visible !== 0;
  });
  document.querySelectorAll("[data-copy]").forEach((button) => button.addEventListener("click", async () => {
    const text = button.closest(".late-card").querySelector("textarea").value;
    button.textContent = "Copié";
    button.classList.add("is-done");
    try { await navigator.clipboard.writeText(text); } catch { /* la copie peut être refusée par le navigateur */ }
  }));
  document.querySelectorAll("[data-log]").forEach((button) => button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await api("/api/relances", { method: "POST", body: JSON.stringify({ studentId: Number(button.dataset.log), channel: "copie" }) });
      button.textContent = "Notée";
      button.classList.add("is-done");
      button.closest(".late-card").classList.add("is-noted");
      saved("Relance notée");
    } catch (caught) {
      button.disabled = false;
      button.textContent = caught.message;
    }
  }));
}

function costumeDisplayName(student) {
  return `${String(student.lastName || "").toLocaleUpperCase("fr")} ${student.firstName || ""}`.trim();
}

async function showCostumes(screen) {
  const data = await api("/api/costumes");
  const totals = data.totals;
  const paid = data.paid || [];
  const unpaid = data.unpaid || [];
  const plural = (count, word) => `${count} ${word}${count > 1 ? "s" : ""}`;
  const bill = (row) => {
    const count = row.costumesPaid || 0;
    return `${count} ${count > 1 ? "costumes payés" : "costume payé"} · ${gnf(row.price)}`;
  };
  const person = (row, tone) => `<button class="costume-person" type="button" data-student="${row.student.id}">
      <span class="costume-avatar ${tone}">${esc(initials(row.student.name))}</span>
      <span class="costume-who"><strong>${esc(costumeDisplayName(row.student))}</strong><span>${esc(shortSchool(row.student.program))}</span><span class="costume-bill">${esc(bill(row))}</span></span>
      <span class="costume-state ${tone}">${tone === "paid" ? "Payé" : row.status === "partiel" ? "En partie" : "Sans costume"}</span>
    </button>`;
  const columnSum = (lines) => {
    const costumes = lines.reduce((total, row) => total + (row.costumesPaid || 0), 0);
    const price = lines.reduce((total, row) => total + (row.price || 0), 0);
    return `${plural(costumes, "costume")} payé${costumes > 1 ? "s" : ""} · ${gnf(price)}`;
  };
  screen.innerHTML = `<div class="costume-head"><div><h1>Costumes</h1>
      <p class="costume-hint">Cliquez un titre pour n'afficher que cette liste.</p></div>
      <div class="row-actions"><a class="btn secondary" href="/api/listes/costumes-payes.pdf">PDF – ont payé</a><a class="btn secondary" href="/api/listes/costumes-impayes.pdf">PDF – n'ont pas payé</a></div></div>
    ${totals.unitPrice ? `<div class="costume-board" data-focus="">
      <section class="costume-col paid">
        <h2><button type="button" data-costume-focus="paid">Ont payé le costume <span class="costume-count">${paid.length}</span></button></h2>
        <p class="costume-meta">${esc(columnSum(paid))}</p>
        <div class="costume-list">${paid.length ? paid.map((row) => person(row, "paid")).join("") : `<p class="muted">Aucun costume soldé.</p>`}</div>
      </section>
      <section class="costume-col unpaid">
        <h2><button type="button" data-costume-focus="unpaid">N'ont pas de costume <span class="costume-count">${unpaid.length}</span></button></h2>
        <p class="costume-meta">${esc(columnSum(unpaid))}</p>
        <div class="costume-list">${unpaid.length ? unpaid.map((row) => person(row, "unpaid")).join("") : `<p class="muted">Tout le monde a son costume.</p>`}</div>
      </section>
    </div>` : `<article class="card"><p class="muted">Le prix du costume n'est pas encore fixé. L'administrateur le règle dans Tarifs.</p></article>`}`;
  screen.querySelectorAll("[data-costume-focus]").forEach((button) => button.addEventListener("click", () => {
    const board = screen.querySelector(".costume-board");
    if (!board) return;
    const next = button.dataset.costumeFocus;
    board.dataset.focus = board.dataset.focus === next ? "" : next;
  }));
  screen.querySelectorAll("[data-student]").forEach((line) => line.addEventListener("click", () => openStudent(line.dataset.student)));
}

async function showAudit(screen) {
  const data = await api("/api/audit");
  const when = (value) => {
    const [day, time] = String(value || "").split(" ");
    return `<span class="when"><strong>${esc(frenchDay(day))}</strong><span class="muted">${esc((time || "").slice(0, 5))}</span></span>`;
  };
  const refused = data.logins.filter((entry) => !entry.success).length;
  screen.innerHTML = `<div class="top"><div><p class="mark">Contrôle</p><h1>Journal d'audit</h1>
      <p class="lead">Chaque action enregistrée dans l'application, avec son auteur et son heure.</p></div></div>
    <div class="stat-row">
      <div class="stat-tile"><span>Actions récentes</span><strong>${data.entries.length}</strong></div>
      <div class="stat-tile"><span>Connexions</span><strong>${data.logins.length}</strong></div>
      <div class="stat-tile ${refused ? "alert" : ""}"><span>Connexions refusées</span><strong>${refused}</strong></div>
    </div>
    <article class="card"><h2>Actions</h2>${data.entries.length ? `<div class="table-scroll"><table><thead><tr><th>Quand</th><th>Qui</th><th>Action</th><th>Élément</th></tr></thead><tbody>
    ${data.entries.map((entry) => `<tr><td>${when(entry.created_at)}</td><td><span class="who-chip">${esc(entry.user_name || "—")}</span></td><td><span class="tag action">${esc(entry.action)}</span></td><td class="muted">${esc(entry.entity)} ${esc(entry.entity_id || "")}</td></tr>`).join("")}
    </tbody></table></div>` : `<div class="empty"><span class="empty-icon" aria-hidden="true">✓</span><p>Aucune action pour le moment.</p></div>`}</article>
    <article class="card"><h2>Connexions</h2>${data.logins.length ? `<div class="table-scroll"><table><thead><tr><th>Quand</th><th>Compte</th><th>Résultat</th></tr></thead><tbody>
    ${data.logins.map((entry) => `<tr><td>${when(entry.created_at)}</td><td>${esc(entry.email)}</td><td><span class="tag ${entry.success ? "solde" : "en_retard"}">${entry.success ? "Réussie" : "Refusée"}</span></td></tr>`).join("")}
    </tbody></table></div>` : `<div class="empty"><span class="empty-icon" aria-hidden="true">✓</span><p>Aucune connexion enregistrée.</p></div>`}</article>`;
}

const FINANCE_RIGHTS = ["dashboard.read", "student.read", "student.write", "student.status", "payment.create", "payment.cancel", "receipt.read", "reminder.create", "report.read", "expense.write", "audit.read", "fee.write", "settings.write"];
const PASSWORD_RULE = "Au moins 6 caractères, avec une majuscule, une minuscule, un chiffre et un caractère spécial.";

function initials(name) {
  const words = String(name || "").trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] || "") + (words.length > 1 ? words[words.length - 1][0] : "")).toUpperCase() || "?";
}

function accountAreas(account) {
  const rights = account.rights || [];
  if (account.role === "super_admin" || rights.includes("*")) return ["all"];
  const areas = [];
  if (rights.some((code) => FINANCE_RIGHTS.includes(code))) areas.push("finance");
  if (rights.includes("dashboard.counts")) areas.push("counts");
  if (rights.includes("cards.manage")) areas.push("cards");
  if (rights.includes("cards.presence") && !rights.includes("cards.manage")) areas.push("presence");
  if (rights.includes("kitchen.manage")) areas.push("kitchen");
  return areas;
}

function areaPills(account) {
  const names = { all: "Tous les droits", finance: "Finances", counts: "Admin 2", cards: "Cartes", presence: "Présences", kitchen: "Cuisine" };
  const areas = accountAreas(account);
  if (!areas.length) return `<span class="acc-pill none">Aucun accès</span>`;
  return areas.map((area) => `<span class="acc-pill ${area}">${names[area]}</span>`).join("");
}

function roleBadge(account) {
  const code = account.role === "super_admin" ? "super" : account.role === "admin" ? "admin" : "staff";
  return `<span class="acc-role ${code}">${esc(account.roleLabel || "Compte")}</span>`;
}

function askConfirm(title, message, action) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "sheet notice acc-confirm";
    dialog.setAttribute("closedby", "none");
    dialog.innerHTML = `<form method="dialog">
        <div class="dialog-head"><h2>${esc(title)}</h2><button class="dialog-close" type="button" data-no>Fermer</button></div>
        <p>${esc(message)}</p>
        <div class="acc-foot"><span></span><div class="acc-foot-right"><button class="btn secondary" type="button" data-no>Garder le compte</button><button class="btn" type="button" data-yes>${esc(action)}</button></div></div>
      </form>`;
    document.body.appendChild(dialog);
    const finish = (value) => { dialog.close(); dialog.remove(); resolve(value); };
    dialog.addEventListener("cancel", (event) => event.preventDefault());
    dialog.querySelectorAll("[data-no]").forEach((button) => button.addEventListener("click", () => finish(false)));
    dialog.querySelector("[data-yes]").addEventListener("click", () => finish(true));
    dialog.showModal();
  });
}

async function showAccounts(screen) {
  const manager = allowed("user.write");
  const creator = state.user.role === "super_admin";
  const data = manager ? await api("/api/utilisateurs") : { users: [], rights: [] };
  const me = data.users.find((account) => account.id === state.user.id)
    || { id: state.user.id, name: state.user.name, email: state.user.email, role: state.user.role, roleLabel: state.user.role === "super_admin" ? "Super admin" : "Compte", rights: state.user.rights || [] };
  const count = (area) => data.users.filter((account) => {
    const areas = accountAreas(account);
    return areas.includes("all") || areas.includes(area);
  }).length;

  const meCard = `<aside class="acc-me">
      <div class="acc-me-head">
        <span class="acc-avatar big">${esc(initials(me.name))}</span>
        <div><p class="mark">Mon compte</p><h2>${esc(me.name || "")}</h2><p class="acc-mail">${esc(me.email || "")}</p></div>
      </div>
      <div class="acc-me-tags">${roleBadge(me)}${areaPills(me)}</div>
      <form id="my-password" class="acc-me-form">
        <h3>Changer mon mot de passe</h3>
        <label>Mot de passe actuel<input name="current" type="password" autocomplete="current-password" required></label>
        <label>Nouveau mot de passe<input name="next" type="password" autocomplete="new-password" required></label>
        <label>Confirmer le nouveau<input name="confirm" type="password" autocomplete="new-password" required></label>
        <p class="acc-hint">${PASSWORD_RULE}</p>
        <p class="error" data-me-error hidden></p>
        <button class="btn" type="submit">Mettre à jour</button>
      </form>
    </aside>`;

  const rows = data.users.map((account) => {
    const mine = account.id === state.user.id;
    const locked = account.role === "super_admin" && !creator;
    const search = `${account.name} ${account.email}`.toLowerCase();
    return `<li class="acc-row${mine ? " is-me" : ""}" data-search="${esc(search)}" data-areas="${accountAreas(account).join(" ")}">
        <span class="acc-avatar">${esc(initials(account.name))}</span>
        <div class="acc-id"><strong>${esc(account.name)}${mine ? ` <span class="acc-you">Vous</span>` : ""}</strong><span class="acc-mail">${esc(account.email)}</span></div>
        <div class="acc-tags">${roleBadge(account)}</div>
        <div class="acc-tags">${areaPills(account)}</div>
        <div class="acc-action">${mine ? `<span class="acc-note">Votre compte</span>` : locked ? `<span class="acc-note">Protégé</span>` : `<button class="acc-manage" type="button" data-manage="${account.id}">Gérer</button>`}</div>
      </li>`;
  }).join("");

  screen.innerHTML = `<section class="acc">
    <header class="acc-hero">
      <div>
        <p class="mark">Administration</p>
        <h1>Comptes</h1>
        <p class="acc-lead">${manager ? "Tous les comptes de l'application, au même endroit : création, autorisations, mise à jour et suppression." : "Votre compte et votre mot de passe."}</p>
      </div>
      ${creator ? `<button class="btn acc-add" type="button" id="add-account"><span aria-hidden="true">+</span> Nouveau compte</button>` : ""}
    </header>
    ${manager ? `<div class="acc-stats">
      <div class="acc-stat"><span>Comptes actifs</span><strong>${data.users.length}</strong></div>
      <div class="acc-stat finance"><span>Accès finances</span><strong>${count("finance")}</strong></div>
      <div class="acc-stat counts"><span>Accès Admin 2</span><strong>${count("counts")}</strong></div>
      <div class="acc-stat cards"><span>Accès cartes</span><strong>${count("cards")}</strong></div>
      <div class="acc-stat kitchen"><span>Accès cuisine</span><strong>${count("kitchen")}</strong></div>
    </div>` : ""}
    <p id="account-error" class="error" hidden></p>
    <div class="acc-layout${manager ? "" : " solo"}">
      ${manager ? `<div class="acc-main">
        <div class="acc-toolbar">
          <input type="search" id="acc-search" placeholder="Rechercher un nom ou un e-mail" aria-label="Rechercher un compte">
          <div class="acc-seg" role="group" aria-label="Filtrer">
            <button type="button" class="on" data-area="">Tous</button>
            <button type="button" data-area="finance">Finances</button>
            <button type="button" data-area="counts">Admin 2</button>
            <button type="button" data-area="cards">Cartes</button>
            <button type="button" data-area="kitchen">Cuisine</button>
          </div>
        </div>
        <ul class="acc-list">${rows}</ul>
        <p class="acc-empty" hidden>Aucun compte ne correspond.</p>
        <p class="acc-foot-note">Chaque e-mail se termine par @univ-africaiim.com. ${creator ? "Vous seul créez les comptes ; le mot de passe provisoire est changé à la première connexion." : "Seul le super admin crée un compte."}</p>
      </div>` : ""}
      ${meCard}
    </div>
  </section>`;

  const myForm = document.querySelector("#my-password");
  myForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const box = myForm.querySelector("[data-me-error]");
    box.hidden = true;
    const show = (message) => { box.hidden = false; box.textContent = message; };
    if (myForm.next.value !== myForm.confirm.value) return show("Les deux nouveaux mots de passe ne sont pas identiques.");
    const weak = passwordIssue(myForm.next.value);
    if (weak) return show(weak);
    try {
      await api("/api/compte/mot-de-passe", { method: "POST", body: JSON.stringify({ current: myForm.current.value, next: myForm.next.value }) });
      myForm.reset();
      saved("Mot de passe changé");
    } catch (caught) { show(caught.message); }
  });

  if (!manager) return;

  let area = "";
  const search = document.querySelector("#acc-search");
  const filter = () => {
    const query = search.value.trim().toLowerCase();
    let shown = 0;
    document.querySelectorAll(".acc-row").forEach((row) => {
      const areas = row.dataset.areas.split(" ");
      const ok = (!query || row.dataset.search.includes(query)) && (!area || areas.includes(area) || areas.includes("all"));
      row.hidden = !ok;
      if (ok) shown += 1;
    });
    document.querySelector(".acc-empty").hidden = shown > 0;
  };
  search.addEventListener("input", filter);
  document.querySelectorAll(".acc-seg button").forEach((button) => button.addEventListener("click", () => {
    area = button.dataset.area;
    document.querySelectorAll(".acc-seg button").forEach((item) => item.classList.toggle("on", item === button));
    filter();
  }));

  document.querySelector("#add-account")?.addEventListener("click", () => openAccountDialog(screen, data, null, creator));
  document.querySelectorAll("[data-manage]").forEach((button) => button.addEventListener("click", () => {
    const account = data.users.find((item) => String(item.id) === button.dataset.manage);
    if (account) openAccountDialog(screen, data, account, creator);
  }));
}

function openAccountDialog(screen, data, account, creator) {
  const creating = !account;
  const selected = account ? account.rights : [];
  const isSuper = account?.role === "super_admin";
  const has = (code) => selected.includes("*") || selected.includes(code);
  const labels = new Map(data.rights.map((right) => [right.code, right.label]));
  const financeList = FINANCE_RIGHTS.filter((code) => labels.has(code));
  const otherList = data.rights.map((right) => right.code)
    .filter((code) => !FINANCE_RIGHTS.includes(code) && !["cards.manage", "cards.presence", "kitchen.manage", "import.run", "dashboard.counts"].includes(code));
  const check = (code) => `<label class="acc-check"><input type="checkbox" name="right" value="${esc(code)}" ${has(code) ? "checked" : ""}><span>${esc(labels.get(code) || code)}</span></label>`;
  const switchTile = (code, title, text, tone) => `<label class="acc-tile ${tone}">
      <span class="acc-tile-text"><strong>${title}</strong><small>${text}</small></span>
      <input class="acc-switch" type="checkbox" name="right" value="${code}" ${has(code) ? "checked" : ""}>
    </label>`;

  const dialog = document.createElement("dialog");
  dialog.className = "sheet acc-dialog";
  dialog.setAttribute("closedby", "none");
  dialog.innerHTML = `<form novalidate>
      <div class="acc-dialog-head">
        <span class="acc-avatar big">${creating ? "+" : esc(initials(account.name))}</span>
        <div><p class="mark">${creating ? "Nouveau compte" : "Gérer le compte"}</p><h2>${creating ? "Créer un accès" : esc(account.name)}</h2>${creating ? "" : `<p class="acc-mail">${esc(account.email)}</p>`}</div>
        <button class="dialog-close" type="button" data-close>Fermer</button>
      </div>

      <section class="acc-section">
        <h3><span>1</span> Identité</h3>
        <div class="acc-grid">
          <label>Nom complet<input name="fullName" value="${esc(account?.name || "")}" placeholder="Prénom Nom" required></label>
          <label>E-mail professionnel<input name="email" type="email" value="${esc(account?.email || "")}" placeholder="prenom.nom@univ-africaiim.com" required></label>
        </div>
      </section>

      <section class="acc-section">
        <h3><span>2</span> Autorisations</h3>
        ${creator ? `<label class="acc-tile gold acc-super">
            <span class="acc-tile-text"><strong>Super admin</strong><small>Tous les droits, y compris la création des comptes.</small></span>
            <input class="acc-switch" type="checkbox" name="superAdmin" ${isSuper ? "checked" : ""}>
          </label>` : ""}
        <div class="acc-areas">
          <div class="acc-tile finance acc-finance">
            <label class="acc-tile-row">
              <span class="acc-tile-text"><strong>Finances</strong><small>Toute la finance d'un seul geste, ou page par page.</small></span>
              <span class="acc-count" data-finance-count></span>
              <input class="acc-switch" type="checkbox" data-all-finance>
            </label>
            <div class="acc-checks">${financeList.map(check).join("")}</div>
          </div>
          ${switchTile("dashboard.counts", "Admin 2", "Tableau de bord : effectifs par école et par classe, sans aucun montant.", "counts")}
          ${switchTile("cards.manage", "Gestion des cartes", "Étudiants, atelier, impression, import et contrôle.", "cards")}
          ${switchTile("cards.presence", "Présences", "Scanner les badges et consulter les rapports de présence.", "presence")}
          ${switchTile("kitchen.manage", "Cuisine", "Cantine, menus, commandes, reçus, abonnés et rapport.", "kitchen")}
          ${otherList.length ? `<div class="acc-tile other"><span class="acc-tile-text"><strong>Autres autorisations</strong></span><div class="acc-checks">${otherList.map(check).join("")}</div></div>` : ""}
        </div>
      </section>

      <section class="acc-section">
        <h3><span>3</span> Mot de passe</h3>
        <label>${creating ? "Mot de passe provisoire" : "Nouveau mot de passe"} ${creating ? "" : `<em>facultatif</em>`}
          <span class="acc-pass"><input name="password" type="password" autocomplete="new-password" placeholder="${creating ? "" : "Laisser vide pour ne pas le changer"}" ${creating ? "required" : ""}><button type="button" data-eye>Afficher</button></span>
        </label>
        <p class="acc-hint">${PASSWORD_RULE} ${creating ? "La personne le changera à sa première connexion." : "Elle pourra se connecter tout de suite avec ce mot de passe."}</p>
      </section>

      <p class="error" data-dialog-error hidden></p>
      <div class="acc-foot">
        ${creating ? "<span></span>" : `<button class="acc-delete" type="button" data-delete>Supprimer le compte</button>`}
        <div class="acc-foot-right">
          <button class="btn secondary" type="button" data-close>Fermer</button>
          <button class="btn" type="submit">${creating ? "Créer le compte" : "Enregistrer"}</button>
        </div>
      </div>
    </form>`;
  document.body.appendChild(dialog);
  const form = dialog.querySelector("form");
  const box = dialog.querySelector("[data-dialog-error]");
  const fail = (message) => { box.hidden = false; box.textContent = message; box.scrollIntoView({ block: "nearest" }); };
  const close = () => { dialog.close(); dialog.remove(); };
  dialog.addEventListener("cancel", (event) => event.preventDefault());
  dialog.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", close));

  const master = dialog.querySelector("[data-all-finance]");
  const financeItems = [...dialog.querySelectorAll(".acc-finance .acc-checks input")];
  const counter = dialog.querySelector("[data-finance-count]");
  const syncFinance = () => {
    const on = financeItems.filter((input) => input.checked).length;
    master.checked = on === financeItems.length;
    master.indeterminate = on > 0 && on < financeItems.length;
    counter.textContent = `${on}/${financeItems.length}`;
    dialog.querySelector(".acc-finance").classList.toggle("is-on", on > 0);
  };
  master.addEventListener("change", () => {
    financeItems.forEach((input) => { input.checked = master.checked; });
    syncFinance();
  });
  financeItems.forEach((input) => input.addEventListener("change", syncFinance));
  syncFinance();

  const superBox = dialog.querySelector("[name=superAdmin]");
  const syncSuper = () => dialog.querySelector(".acc-areas").classList.toggle("is-all", Boolean(superBox?.checked));
  superBox?.addEventListener("change", syncSuper);
  syncSuper();

  const eye = dialog.querySelector("[data-eye]");
  eye.addEventListener("click", () => {
    const input = form.password;
    input.type = input.type === "password" ? "text" : "password";
    eye.textContent = input.type === "password" ? "Afficher" : "Masquer";
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    box.hidden = true;
    const password = form.password.value;
    if (form.fullName.value.trim().length < 3) return fail("Indiquez le nom complet.");
    if (!/@univ-africaiim\.com$/i.test(form.email.value.trim())) return fail("L'e-mail doit se terminer par @univ-africaiim.com.");
    if (creating || password) {
      const weak = passwordIssue(password);
      if (weak) return fail(weak);
    }
    const rights = [...form.querySelectorAll("input[name=right]:checked")].map((input) => input.value);
    const superAdmin = Boolean(superBox?.checked);
    if (!superAdmin && !rights.length) return fail("Activez au moins une partie : Finances, Admin 2, Cartes, Présences ou Cuisine.");
    const body = { fullName: form.fullName.value.trim(), email: form.email.value.trim(), superAdmin, rights, password };
    const submit = form.querySelector("[type=submit]");
    submit.disabled = true;
    try {
      if (creating) await api("/api/utilisateurs", { method: "POST", body: JSON.stringify(body) });
      else await api(`/api/utilisateurs/${account.id}`, { method: "PUT", body: JSON.stringify(body) });
      close();
      saved(creating ? "Compte créé" : password ? "Compte mis à jour, nouveau mot de passe enregistré" : "Compte mis à jour");
      showAccounts(screen);
    } catch (caught) {
      submit.disabled = false;
      fail(caught.message);
    }
  });

  dialog.querySelector("[data-delete]")?.addEventListener("click", async () => {
    const ok = await askConfirm("Supprimer le compte", `${account.name} ne pourra plus se connecter. Les reçus et le journal gardent son nom.`, "Supprimer");
    if (!ok) return;
    try {
      await api(`/api/utilisateurs/${account.id}`, { method: "DELETE" });
      close();
      saved("Compte supprimé");
      showAccounts(screen);
    } catch (caught) { fail(caught.message); }
  });

  dialog.showModal();
}

function showSettings(screen) {
  const settings = state.catalog.settings;
  const offerLevels = ["bachelor_1", "bachelor_2", "bachelor_3", "master_1", "master_2"];
  const yearHeads = ["1re année", "2e année", "3e année", "1re année", "2e année"];
  const techLevels = ["cpi_1", "cpi_2", "miage_1", "miage_2", "miage_3"];
  const techHeads = techLevels.map((level) => labels[level]);
  const isTech = (program) => String(program.code || "").toUpperCase() === "TECH";
  const francs = (amount) => grouped(amount);
  const trancheFields = (fee, caption) => {
    if (!fee) return `<td class="fee-empty" colspan="1"><span class="muted">—</span></td>`;
    return `<td class="fee-cell">
      <button type="button" class="fee-open" data-fee="${fee.id}" data-label="${esc(caption)}"
        data-t1="${fee.registration_amount}" data-t2="${fee.installment_1}" data-t3="${fee.installment_2}"
        aria-label="${esc(caption)}">${francs(fee.tuition_amount)}</button>
    </td>`;
  };
  const feeTable = ([firstGroup, firstSpan, secondGroup, secondSpan], heads, levels, programs) => programs.length ? `<table class="fee-table">
            <thead>
              <tr class="fee-group">
                <th></th>
                <th colspan="${firstSpan}">${firstGroup}</th>
                <th colspan="${secondSpan}">${secondGroup}</th>
              </tr>
              <tr>
                <th>École</th>
                ${heads.map((year) => `<th class="num">${year}</th>`).join("")}
              </tr>
            </thead>
            <tbody>
              ${programs.map((program) => `<tr>
                <th scope="row">${esc(program.name)}</th>
                ${levels.map((level) => {
                  const fee = state.catalog.fees.find((item) => item.program_id === program.id && item.level === level);
                  return trancheFields(fee, `${program.name}, ${labels[level]}`);
                }).join("")}
              </tr>`).join("")}
            </tbody>
          </table>` : "";
  screen.innerHTML = `<div class="top"><div><p class="mark">Scolarité</p><h1>Tarifs des programmes</h1>
      <p class="lead">Cliquez un montant pour fixer la 1re, 2e et 3e tranche. Les frais d'inscription (ci-dessous) s'ajoutent encore à la 1re échéance. Bachelor 1 : 4 000 000 + inscription, puis 10 000 000 et 10 000 000. Bachelor 2 : 5 000 000 + inscription. Bachelor 3 : 6 000 000 + inscription. AFRICAIIM Tech reste à 20 % / 40 % / 40 %. Les fiches déjà créées suivent le nouveau tarif.</p></div></div>
    <div class="stat-row">
      <div class="stat-tile"><span>Inscription Licence et Bachelor</span><strong>${gnf(state.catalog.registrationFees?.bachelor || 0)}</strong></div>
      <div class="stat-tile"><span>Inscription AFRICAIIM Tech (CPI et MIAGE)</span><strong>${gnf(state.catalog.registrationFees?.techBachelor || 0)}</strong></div>
      <div class="stat-tile"><span>Inscription Master</span><strong>${gnf(state.catalog.registrationFees?.master || 0)}</strong></div>
      <div class="stat-tile"><span>Réinscription (toutes écoles)</span><strong>${gnf(state.catalog.registrationFees?.reenrollment || 500000)}</strong></div>
      <div class="stat-tile alert"><span>Inscription due en entier le</span><strong>5 octobre</strong></div>
      <div class="stat-tile"><span>Costume (prix unique)</span><strong>${Number(settings.costume_price) ? gnf(Number(settings.costume_price)) : "Non fixé"}</strong></div>
    </div>
    <article class="card costume-card">
      <form id="costume-price">
        <div><h2>Prix du costume</h2>
          <p class="muted">Même prix pour tous les étudiants, suivi à part de la scolarité. Le versement se saisit à l'encaissement ou sur la fiche de l'étudiant, et figure sur le reçu de paiement.</p></div>
        <div class="costume-row">
          <p><label>Prix du costume (GNF)</label><input name="costume_price" inputmode="numeric" required value="${Number(settings.costume_price) ? grouped(Number(settings.costume_price)) : ""}" placeholder="Ex. 500.000"></p>
          <button class="btn" type="submit">Enregistrer le prix</button>
        </div>
        <p class="error" data-costume-error hidden></p>
      </form>
    </article>
    <article class="card fee-board">
      <div class="table-scroll">
        ${feeTable(["Bachelor", 3, "Master", 2], yearHeads, offerLevels, state.catalog.programs.filter((program) => !isTech(program)))}
        ${feeTable(["Cycle Préparatoire Intégré", 2, "MIAGE", 3], techHeads, techLevels, state.catalog.programs.filter(isTech))}
      </div>
      <p class="muted fee-hint">Cliquez un total pour modifier les trois tranches. Le 20 % / 40 % / 40 % automatique reste pour AFRICAIIM Tech.</p>
    </article>
    <details class="card settings-card">
      <summary>Établissement</summary>
      <div>
        <form id="settings">
          <h2>Établissement</h2>
          <div class="settings-grid">
            <p><label>Nom</label><input name="school_name" value="${esc(settings.school_name)}"></p>
            <p><label>Ville</label><input name="school_city" value="${esc(settings.school_city)}"></p>
            <p><label>Adresse</label><input name="school_address" value="${esc(settings.school_address)}"></p>
            <p><label>Téléphone</label><input name="school_phone" value="${esc(settings.school_phone)}"></p>
            <p><label>E-mail</label><input name="school_email" value="${esc(settings.school_email || "")}"></p>
            <p><label>Site</label><input name="school_web" value="${esc(settings.school_web || "")}"></p>
            <p><label>Seuil de limitation de la carte (GNF)</label><input name="card_threshold" value="${esc(settings.card_threshold)}"></p>
          </div>
          <button class="btn" type="submit">Enregistrer</button>
        </form>
      </div>
    </details>`;
  const moneyDigits = (input) => {
    const digits = input.value.replace(/[^\d]/g, "");
    input.value = digits ? grouped(Number(digits)) : "";
    return Number(digits) || 0;
  };
  const openFeeEditor = (button) => {
    const dialog = document.createElement("dialog");
    dialog.className = "sheet notice";
    dialog.setAttribute("closedby", "none");
    const t1 = Number(button.dataset.t1) || 0;
    const t2 = Number(button.dataset.t2) || 0;
    const t3 = Number(button.dataset.t3) || 0;
    dialog.innerHTML = `<form class="fee-edit" novalidate>
      <div class="dialog-head"><div><p class="mark">Barème</p><h2>${esc(button.dataset.label)}</h2></div>
        <button class="dialog-close" type="button" data-close>Fermer</button></div>
      <p class="muted">Indiquez chaque tranche de scolarité. Le total est la somme des trois. Les frais d'inscription s'ajoutent encore à la 1re échéance sur la fiche de l'étudiant.</p>
      <div class="fee-tranches">
        <p><label>1re tranche — 5 octobre</label><input name="t1" inputmode="numeric" required value="${francs(t1)}"></p>
        <p><label>2e tranche — 5 décembre</label><input name="t2" inputmode="numeric" required value="${francs(t2)}"></p>
        <p><label>3e tranche — 5 mars</label><input name="t3" inputmode="numeric" required value="${francs(t3)}"></p>
      </div>
      <p class="fee-total">Total scolarité : <strong data-total>${gnf(t1 + t2 + t3)}</strong></p>
      <p><label>Ou total à répartir automatiquement (20 % / 40 % / 40 %)</label>
        <input name="total" inputmode="numeric" placeholder="Ex. 24.000.000" value=""></p>
      <p class="error" data-error hidden></p>
      <div class="row-actions">
        <button class="btn secondary" type="button" data-close>Annuler</button>
        <button class="btn" type="submit">Enregistrer les tranches</button>
      </div>
    </form>`;
    document.body.appendChild(dialog);
    const form = dialog.querySelector("form");
    const totalLabel = form.querySelector("[data-total]");
    const syncTotal = () => {
      totalLabel.textContent = gnf(moneyDigits(form.t1) + moneyDigits(form.t2) + moneyDigits(form.t3));
    };
    ["t1", "t2", "t3"].forEach((name) => form[name].addEventListener("input", syncTotal));
    form.total.addEventListener("input", () => {
      const amount = moneyDigits(form.total);
      if (!amount) return;
      const a = Math.floor((amount * 20 + 50) / 100);
      const b = Math.floor((amount * 40 + 50) / 100);
      form.t1.value = francs(a);
      form.t2.value = francs(b);
      form.t3.value = francs(amount - a - b);
      syncTotal();
    });
    const close = () => { dialog.close(); dialog.remove(); };
    dialog.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", close));
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const error = form.querySelector("[data-error]");
      const submit = form.querySelector("[type=submit]");
      error.hidden = true;
      const registration = moneyDigits(form.t1);
      const installment1 = moneyDigits(form.t2);
      const installment2 = moneyDigits(form.t3);
      if (registration + installment1 + installment2 <= 0) {
        error.hidden = false;
        error.textContent = "Le total des trois tranches doit être supérieur à zéro.";
        return;
      }
      submit.disabled = true;
      try {
        await api(`/api/baremes/${button.dataset.fee}`, {
          method: "PUT",
          body: JSON.stringify({ registration, installment1, installment2, installment3: 0 }),
        });
        close();
        state.catalog = null;
        saved("Tranches enregistrées");
        render();
      } catch (caught) {
        error.hidden = false;
        error.textContent = caught.message;
        submit.disabled = false;
      }
    });
    dialog.showModal();
    form.t1.select();
  };
  document.querySelectorAll(".fee-open").forEach((button) => {
    button.addEventListener("click", () => openFeeEditor(button));
  });
  const costumeForm = document.querySelector("#costume-price");
  costumeForm.costume_price.addEventListener("input", (event) => {
    const digits = event.target.value.replace(/[^\d]/g, "");
    event.target.value = digits ? grouped(Number(digits)) : "";
  });
  costumeForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const error = costumeForm.querySelector("[data-costume-error]");
    error.hidden = true;
    const price = Number(costumeForm.costume_price.value.replace(/\D/g, ""));
    if (!price) {
      error.hidden = false;
      error.textContent = "Indiquez le prix du costume, en francs entiers.";
      return;
    }
    try {
      await api("/api/parametres", { method: "PUT", body: JSON.stringify({ costume_price: price }) });
      state.catalog = null;
      saved("Prix du costume enregistré");
      render();
    } catch (caught) {
      error.hidden = false;
      error.textContent = caught.message;
    }
  });
  document.querySelector("#settings").addEventListener("submit", async (event) => {
    event.preventDefault();
    await api("/api/parametres", { method: "PUT", body: JSON.stringify(Object.fromEntries(new FormData(event.target))) });
    state.catalog = null;
    saved("Établissement enregistré");
    render();
  });
}

boot();
