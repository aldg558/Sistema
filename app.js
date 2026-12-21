/* IL SISTEMA: app del Player (v2, dopo il reset del 21/12/2026)
   Dati: copia locale in localStorage, sincronizzata con stato.json su Google Drive.
   Le abilità non sono un albero fisso: nascono e salgono dalle attività registrate. */
"use strict";

const STORAGE_KEY = "sistema.stato";
const XP = { bassa: 10, media: 25, alta: 100 };
const RANKS = [
  { r: "E", min: 1, max: 19 },
  { r: "D", min: 20, max: 39 },
  { r: "C", min: 40, max: 59 },
  { r: "B", min: 60, max: 74 },
  { r: "A", min: 75, max: 89 },
  { r: "S", min: 90, max: 100 },
];
const WARN_DAYS = [30, 14, 7, 3];
const PROVE = ["C", "B", "A", "S"]; // ranghi che richiedono una prova di avanzamento
const SKILL_MAX = 10;
const skillNeed = (lv) => 25 * lv; // XP per passare dal livello lv al successivo

let S = null; // stato corrente

/* ---------- utilità ---------- */
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function todayStr(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const monthStr = () => todayStr().slice(0, 7);
function daysUntil(iso) {
  const t = new Date(iso.slice(0, 10) + "T00:00:00");
  const n = new Date(todayStr() + "T00:00:00");
  return Math.round((t - n) / 86400000);
}
function rankOf(level) { return RANKS.find((k) => level >= k.min && level <= k.max) || RANKS[0]; }
function xpNeeded(level) {
  let need = 100 * Math.pow(1.08, level);
  if (RANKS.some((k) => k.min === level + 1)) need *= 1.5; // salto al cambio di rango
  return Math.round(need);
}

function toast(text, red = false) {
  const el = document.createElement("div");
  el.className = "toast" + (red ? " red" : "");
  el.textContent = text;
  $("#toasts").appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

function log(evento) {
  S.log = S.log || [];
  S.log.push({ data: todayStr(), evento });
}

/* touch = true quando i dati sono cambiati davvero: aggiorna il timestamp e avvia la sincronizzazione */
function save(touch = true) {
  if (touch) S.aggiornato_il = new Date().toISOString();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(S));
  if (touch) scheduleSync();
}

/* ---------- sincronizzazione con Google Drive ----------
   Il file condiviso è "stato.json" nel Drive del Player, creato da questa app
   (permesso drive.file: l'app vede solo i file che ha creato lei).
   Regola: vince la versione con "aggiornato_il" cambiato rispetto all'ultima sincronizzazione;
   se sono cambiate entrambe, decide il Player. */
const G = {
  scope: "https://www.googleapis.com/auth/drive.file",
  clientId: () => localStorage.getItem("sistema.gclient") || "",
  fileId: () => localStorage.getItem("sistema.gfile") || "",
  base: () => localStorage.getItem("sistema.sync_base") || "",
  token: null,
  exp: 0,
  client: null,
  busy: false,
  timer: null,
};

function syncStatus(text, state = "") {
  const el = $("#sync-ind");
  if (el) { el.textContent = text; el.dataset.state = state; }
  const st = $("#sync-status");
  if (st) st.textContent = text;
}

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((ok, ko) => {
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.onload = ok;
    s.onerror = () => ko(new Error("Libreria Google non raggiungibile"));
    document.head.appendChild(s);
  });
}

/* interactive = true solo dopo un tocco del Player: il popup di Google viene bloccato altrimenti */
async function getToken(interactive) {
  if (G.token && Date.now() < G.exp - 60000) return G.token;
  if (!interactive) throw new Error("accesso richiesto");
  await loadGis();
  return new Promise((ok, ko) => {
    G.client = google.accounts.oauth2.initTokenClient({
      client_id: G.clientId(),
      scope: G.scope,
      callback: (r) => {
        if (r.error) return ko(new Error(r.error));
        G.token = r.access_token;
        G.exp = Date.now() + (r.expires_in || 3600) * 1000;
        ok(G.token);
      },
      error_callback: (e) => ko(new Error(e.type || "accesso annullato")),
    });
    G.client.requestAccessToken({ prompt: "" });
  });
}

async function gfetch(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: "Bearer " + G.token } });
  if (r.status === 401) { G.token = null; throw new Error("accesso scaduto"); }
  if (!r.ok) throw new Error("Drive " + r.status);
  return r;
}

async function driveFindFile() {
  const q = encodeURIComponent("name='stato.json' and trashed=false");
  const r = await gfetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,modifiedTime)&orderBy=modifiedTime desc`);
  const files = (await r.json()).files || [];
  return files[0]?.id || "";
}

async function driveCreate(data) {
  const meta = { name: "stato.json", mimeType: "application/json" };
  const body = new FormData();
  body.append("metadata", new Blob([JSON.stringify(meta)], { type: "application/json" }));
  body.append("file", new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const r = await gfetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id", { method: "POST", body });
  return (await r.json()).id;
}

async function driveRead(id) {
  const r = await gfetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`);
  return r.json();
}

async function driveUpdate(id, data) {
  await gfetch(`https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=media`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data, null, 2),
  });
}

function scheduleSync() {
  if (!G.clientId() || !G.fileId()) return;
  clearTimeout(G.timer);
  G.timer = setTimeout(() => sync(false), 2500);
}

async function sync(interactive) {
  if (!G.clientId()) return syncStatus("Sync non configurata", "off");
  if (G.busy) return;
  G.busy = true;
  try {
    try {
      await getToken(interactive);
    } catch {
      return syncStatus("☁ Tocca per sincronizzare", "warn");
    }
    syncStatus("☁ Sincronizzazione…", "busy");
    let id = G.fileId();
    if (!id) {
      id = await driveFindFile();
      if (!id) {
        S.aggiornato_il ||= new Date().toISOString();
        id = await driveCreate(S);
        localStorage.setItem("sistema.gfile", id);
        localStorage.setItem("sistema.sync_base", S.aggiornato_il);
        save(false);
        return syncStatus("☁ Sincronizzato (file creato su Drive)", "ok");
      }
      localStorage.setItem("sistema.gfile", id);
    }
    const remote = await driveRead(id);
    const L = S.aggiornato_il || "";
    const R = remote.aggiornato_il || "";
    const base = G.base();
    let keep = "";
    if (L === R) keep = "none";
    else if (R !== base && L === base) keep = "remote";
    else if (L !== base && R === base) keep = "local";
    else {
      keep = await ask(
        "CONFLITTO DI SINCRONIZZAZIONE",
        `<p>I dati sono cambiati sia qui sia su Drive.</p>
         <p class="small">Questo dispositivo: livello ${S.player.livello}, ${S.player.xp_totale} XP totali, ${esc(L || "—")}<br>
         Drive: livello ${remote.player?.livello}, ${remote.player?.xp_totale} XP totali, ${esc(R || "—")}</p>`,
        [
          { label: "Tieni questo dispositivo", value: "local" },
          { label: "Tieni Drive", value: "remote" },
        ]
      );
    }
    if (keep === "remote") {
      if (!remote.player) throw new Error("file su Drive non valido");
      S = remote;
      migrate();
      save(false);
      render();
      toast("[STATO AGGIORNATO DA DRIVE]");
    } else if (keep === "local") {
      await driveUpdate(id, S);
    }
    localStorage.setItem("sistema.sync_base", S.aggiornato_il || "");
    syncStatus("☁ Sincronizzato " + new Date().toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" }), "ok");
  } catch (e) {
    if (String(e.message).includes("404")) localStorage.removeItem("sistema.gfile");
    syncStatus("⚠ Sync non riuscita: " + e.message, "err");
  } finally {
    G.busy = false;
  }
}

/* Finestra di dialogo: restituisce il valore del pulsante premuto */
function ask(title, bodyHTML, buttons) {
  return new Promise((resolve) => {
    const dlg = $("#dlg");
    $("#dlg-title").textContent = title;
    $("#dlg-body").innerHTML = bodyHTML;
    const bx = $("#dlg-buttons");
    bx.innerHTML = "";
    let done = false;
    // Il risultato arriva dal clic sul pulsante, non dall'evento "close",
    // che alcuni browser non emettono in modo affidabile.
    const finish = (v) => {
      if (done) return;
      done = true;
      if (dlg.open) dlg.close();
      resolve(v);
    };
    for (const b of buttons) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = b.label;
      if (b.cls) btn.className = b.cls;
      btn.addEventListener("click", () => finish(b.value));
      bx.appendChild(btn);
    }
    dlg.oncancel = (e) => {
      e.preventDefault(); // le finestre senza "Annulla" (es. zona penalità) non si chiudono con Esc
      if (buttons.some((b) => b.value === "annulla")) finish("annulla");
    };
    dlg.showModal();
  });
}

/* ---------- caricamento ---------- */
async function fetchServerState() {
  const r = await fetch("../stato.json", { cache: "no-store" });
  if (!r.ok) throw new Error("stato.json non trovato sul server");
  return r.json();
}

async function load() {
  const local = localStorage.getItem(STORAGE_KEY);
  if (local) {
    S = JSON.parse(local);
  } else {
    try {
      S = await fetchServerState();
    } catch {
      // Online (GitHub Pages) stato.json non viene pubblicato: si importa dal dispositivo.
      S = await firstRunImport();
    }
  }
  migrate();
  save(false);
}

function firstRunImport() {
  return new Promise((resolve) => {
    const box = document.createElement("div");
    box.id = "first-run";
    box.innerHTML = `<main><div class="window">
      <div class="window-title">RISVEGLIO DEL PLAYER</div>
      <p>Nessun dato trovato su questo dispositivo.</p>
      <p class="muted small">Seleziona il file <code>stato.json</code>, per esempio dalla cartella <code>Sistema</code> di OneDrive. I dati restano solo su questo dispositivo.</p>
      <div class="buttons"><label class="btn">Seleziona stato.json<input type="file" hidden></label></div>
      <p id="first-run-err" class="small" style="color:var(--red)"></p>
    </div></main>`;
    document.querySelector(".topbar").after(box);
    document.querySelectorAll("body > main, .tabbar").forEach((el) => (el.hidden = true));
    box.querySelector("input").addEventListener("change", async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        const data = JSON.parse(await f.text());
        if (!data.player) throw new Error();
        box.remove();
        document.querySelectorAll("body > main, .tabbar").forEach((el) => (el.hidden = false));
        resolve(data);
      } catch {
        box.querySelector("#first-run-err").textContent = "[ERRORE: FILE NON VALIDO]";
        e.target.value = "";
      }
    });
  });
}

function migrate() {
  const p = S.player;
  p.xp_livello ??= 0;
  p.xp_totale ??= 0;
  p.gold ??= 0;
  p.xp_oggi ??= 0;
  p.prove_superate ??= [];
  delete p.punti_liberi;
  // vecchio formato (albero fisso): la serie passa al livello principale, l'albero viene tolto
  if (S.albero_abilita) {
    S.serie_giorni ??= S.albero_abilita.DSC?.sotto?.Costanza?.serie_giorni || 0;
    delete S.albero_abilita;
  }
  S.abilita ??= [];
  S.serie_giorni ??= 0;
  S.missione_giornaliera ??= { data: null, missioni: [], missione_recupero: null };
  S.missioni_settimanali ??= [];
  S.missioni_mensili ??= [];
  S.dungeon ??= [];
  S.log ??= [];
  for (const m of S.missione_giornaliera.missioni) m.xp ??= XP.bassa;
}

/* ---------- motore di esperienza ---------- */
function findSkill(nome) {
  const k = nome.trim().toLowerCase();
  return S.abilita.find((a) => a.nome.toLowerCase() === k);
}

function addSkillXP(nome, amt, tipo = "attiva") {
  let s = findSkill(nome);
  if (!s) {
    s = { nome: nome.trim(), tipo, livello: 1, xp: 0, acquisita_il: todayStr() };
    S.abilita.push(s);
    toast(`[NUOVA ABILITÀ ACQUISITA: ${s.nome.toUpperCase()}]`);
    log(`Nuova abilità acquisita: ${s.nome} (${tipo}).`);
  }
  if (s.livello >= SKILL_MAX) return s;
  s.xp += amt;
  while (s.livello < SKILL_MAX && s.xp >= skillNeed(s.livello)) {
    s.xp -= skillNeed(s.livello);
    s.livello += 1;
    const lbl = s.livello >= SKILL_MAX ? "MAX" : "Lv." + s.livello;
    toast(`[${s.nome.toUpperCase()} → ${lbl}]`);
    log(`${s.nome} sale a ${lbl}.`);
  }
  if (s.livello >= SKILL_MAX) s.xp = 0;
  return s;
}

function gainPlayerXP(amt) {
  const p = S.player;
  p.xp_totale += amt;
  p.xp_livello += amt;
  p.xp_oggi += amt;
  p.gold += amt / 2;
  for (;;) {
    const need = xpNeeded(p.livello);
    if (p.xp_livello < need || p.livello >= 100) break;
    const next = RANKS.find((k) => k.min === p.livello + 1);
    if (next && PROVE.includes(next.r) && !p.prove_superate.includes(next.r)) {
      toast(`[PROVA DI AVANZAMENTO RICHIESTA: RANGO ${next.r}]`, true);
      break;
    }
    p.xp_livello -= need;
    p.livello += 1;
    p.rango = rankOf(p.livello).r;
    toast(`[LIVELLO AUMENTATO → ${p.livello}]`);
    log(`Livello ${p.livello} raggiunto (rango ${p.rango}).`);
  }
}

/* Finestra "registra attività": l'XP va a un'abilità esistente o a una nuova.
   preset = { testo, xp, abilita } per le missioni; restituisce false se annullata. */
async function awardActivity(title, preset = {}) {
  const opts = S.abilita
    .map((a) => `<option value="${esc(a.nome)}" ${a.nome === preset.abilita ? "selected" : ""}>${esc(a.nome)} · Lv.${a.livello}</option>`)
    .join("");
  const fixedText = preset.testo != null;
  const html = `
    ${fixedText ? `<p>${esc(preset.testo)}</p>` : `<div class="label">ATTIVITÀ SVOLTA</div><input id="aw-text" class="field" placeholder="es. due ore sullo stampo, allenamento, chiamata con il fornitore">`}
    <div class="label">ABILITÀ</div>
    <select id="aw-skill">${opts}<option value="__new" ${!S.abilita.length || (preset.abilita && !findSkill(preset.abilita)) ? "selected" : ""}>+ Nuova abilità…</option></select>
    <div id="aw-new">
      <input id="aw-name" class="field" placeholder="Nome della nuova abilità" value="${esc(preset.abilita && !findSkill(preset.abilita) ? preset.abilita : "")}">
      <select id="aw-type"><option value="attiva">Attiva: qualcosa che sai fare</option><option value="passiva">Passiva: conoscenza o tratto</option></select>
    </div>
    ${preset.xp ? `<p class="muted small">Ricompensa: ${preset.xp} XP</p>` : `<div class="label">IMPEGNO</div>
    <select id="aw-xp"><option value="${XP.bassa}">Basso · ${XP.bassa} XP</option><option value="${XP.media}" selected>Medio · ${XP.media} XP</option><option value="${XP.alta}">Alto, risultato importante · ${XP.alta} XP</option></select>`}
    <p id="aw-err" class="small" style="color:var(--red)"></p>`;
  const dlgP = ask(title, html, [
    { label: "Conferma", value: "ok" },
    { label: "Annulla", value: "annulla", cls: "ghost" },
  ]);
  const sel = $("#aw-skill");
  const toggle = () => ($("#aw-new").hidden = sel.value !== "__new");
  sel.addEventListener("change", toggle);
  toggle();
  const res = await dlgP;
  if (res !== "ok") return false;
  const isNew = sel.value === "__new";
  const nome = isNew ? $("#aw-name").value.trim() : sel.value;
  const testo = fixedText ? preset.testo : $("#aw-text").value.trim();
  if (!nome || (!fixedText && !testo)) {
    toast("[ERRORE: SERVONO ATTIVITÀ E ABILITÀ]", true);
    return false;
  }
  const amt = preset.xp || Number($("#aw-xp").value);
  addSkillXP(nome, amt, isNew ? $("#aw-type").value : undefined);
  gainPlayerXP(amt);
  log(`${testo} → +${amt} XP a ${nome}.`);
  return true;
}

async function registerActivity() {
  const ok = await awardActivity("REGISTRA ATTIVITÀ");
  if (!ok) return;
  save();
  render();
}

/* ---------- ciclo giornaliero e penalità ---------- */
async function dailyRollover() {
  const md = S.missione_giornaliera;
  const today = todayStr();
  if (S.giorni_grazia.mese !== monthStr()) {
    S.giorni_grazia = { mese: monthStr(), rimasti: 2 };
  }
  if (md.data === today) return;

  if (md.data) {
    const incomplete = md.missioni.some((m) => !m.fatta);
    if (incomplete) {
      const g = S.giorni_grazia.rimasti;
      const res = await ask(
        "ZONA PENALITÀ",
        `<p>La missione giornaliera del <b>${esc(md.data)}</b> non è stata completata.</p>
         <p class="muted small">Penalità: serie azzerata, −50% dell'XP di quel giorno, missione di recupero oggi.</p>`,
        [
          ...(g > 0 ? [{ label: `Usa giorno di grazia (${g} rimasti)`, value: "grazia" }] : []),
          { label: "Forza maggiore", value: "forza" },
          { label: "Accetta la penalità", value: "pena", cls: "danger" },
        ]
      );
      if (res === "grazia") {
        S.giorni_grazia.rimasti -= 1;
        log(`Giorno di grazia usato per il ${md.data}.`);
        toast("[GIORNO DI GRAZIA CONSUMATO]");
      } else if (res === "forza") {
        log(`Forza maggiore dichiarata per il ${md.data}.`);
        toast("[FORZA MAGGIORE REGISTRATA]");
      } else {
        const p = S.player;
        const lost = Math.floor(p.xp_oggi / 2);
        p.xp_livello = Math.max(0, p.xp_livello - lost);
        p.xp_totale = Math.max(0, p.xp_totale - lost);
        p.gold = Math.max(0, p.gold - lost / 2);
        S.serie_giorni = 0;
        md.missione_recupero = { data: today, testo: "1 ora di lavoro profondo extra, oltre alle missioni normali", fatta: false };
        log(`Penalità per il ${md.data}: −${lost} XP, serie azzerata, missione di recupero.`);
        toast("[ZONA PENALITÀ ATTIVATA]", true);
      }
    }
  }
  if (md.missione_recupero && md.missione_recupero.data !== today) md.missione_recupero = null;
  md.data = today;
  md.missioni.forEach((m) => (m.fatta = false));
  S.player.xp_oggi = 0;
  save();
}

async function completeDaily(id) {
  const md = S.missione_giornaliera;
  const m = md.missioni.find((x) => x.id === id);
  if (!m || m.fatta) return;
  const ok = await awardActivity("MISSIONE GIORNALIERA", { testo: m.testo, xp: m.xp, abilita: m.abilita });
  if (!ok) return render();
  m.fatta = true;
  if (md.missioni.every((x) => x.fatta)) {
    S.serie_giorni = (S.serie_giorni || 0) + 1;
    toast("[MISSIONE GIORNALIERA COMPLETATA]");
    toast(`[SERIE: ${S.serie_giorni} GIORNI]`);
    log(`Missione giornaliera completata. Serie: ${S.serie_giorni}.`);
  }
  save();
  render();
}

async function completePeriodic(listName, idx) {
  const m = S[listName][idx];
  if (!m || m.fatta) return;
  const ok = await awardActivity("MISSIONE", { testo: m.testo, xp: m.xp || XP.media, abilita: m.abilita });
  if (!ok) return render();
  m.fatta = true;
  save();
  render();
}

async function completeRecupero() {
  const r = S.missione_giornaliera.missione_recupero;
  if (!r || r.fatta) return;
  const res = await ask("MISSIONE DI RECUPERO", `<p>${esc(r.testo)}</p><p class="muted small">Il recupero chiude la penalità e non dà XP.</p>`, [
    { label: "Completata", value: "ok" },
    { label: "Annulla", value: "annulla", cls: "ghost" },
  ]);
  if (res !== "ok") return render();
  r.fatta = true;
  log("Missione di recupero completata.");
  toast("[PENALITÀ ESTINTA]");
  save();
  render();
}

/* ---------- rendering ---------- */
function renderStato() {
  const p = S.player;
  $("#p-nome").textContent = p.nome;
  $("#p-livello").textContent = p.livello;
  $("#p-rango").textContent = p.rango;
  $("#p-gold").innerHTML = `<span class="gold">${Math.floor(p.gold)} ₲</span>`;
  $("#p-classe").textContent = p.classe;
  $("#p-obiettivo").textContent = p.classe_obiettivo;
  $("#p-serie").textContent = `${S.serie_giorni || 0} giorni`;
  $("#p-grazia").textContent = `${S.giorni_grazia.rimasti} / 2`;
  const need = xpNeeded(p.livello);
  $("#p-xpbar").style.width = Math.min(100, (100 * p.xp_livello) / need) + "%";
  $("#p-xptext").textContent = `${p.xp_livello} / ${need} XP · oggi +${p.xp_oggi} XP · totale ${p.xp_totale} XP`;

  const list = [...S.abilita].sort((a, b) => b.livello - a.livello || b.xp - a.xp);
  $("#skill-list").innerHTML = list.length
    ? list
        .map((a) => {
          const max = a.livello >= SKILL_MAX;
          const pct = max ? 100 : (100 * a.xp) / skillNeed(a.livello);
          return `<div class="skill"><div class="skill-head"><span>${esc(a.nome)} <span class="muted small">${a.tipo === "passiva" ? "passiva" : "attiva"}</span></span>
            <span class="num">${max ? "MAX" : "Lv." + a.livello}</span></div>
            <div class="bar"><div class="fill" style="width:${pct}%"></div></div></div>`;
        })
        .join("")
    : `<div class="empty">Nessuna abilità. Le abilità nascono dalle attività che registri.</div>`;
}

function questHTML(m, attr) {
  const tags = m.abilita || "";
  return `<label class="quest ${m.fatta ? "done" : ""}">
    <input type="checkbox" ${m.fatta ? "checked disabled" : ""} ${attr}>
    <div><div class="qtext">${esc(m.testo)}</div><div class="tags">${tags ? esc(tags) + " · " : ""}${m.xp || XP.media} XP</div></div></label>`;
}

function renderMissioni() {
  const md = S.missione_giornaliera;
  $("#daily-list").innerHTML = md.missioni.length
    ? md.missioni.map((m) => questHTML(m, `data-daily="${m.id}"`)).join("")
    : `<div class="empty">Missioni da definire.</div>`;
  const done = md.missioni.filter((m) => m.fatta).length;
  $("#daily-status").textContent = `Progresso: ${done} / ${md.missioni.length}`;

  const r = md.missione_recupero;
  $("#recupero-box").hidden = !r;
  if (r) $("#recupero-text").innerHTML = `<label class="quest ${r.fatta ? "done" : ""}"><input type="checkbox" ${r.fatta ? "checked disabled" : ""} data-recupero><div class="qtext">${esc(r.testo)}</div></label>`;

  const list = (name, sel) => {
    const arr = S[name];
    $(sel).innerHTML = arr.length ? arr.map((m, i) => questHTML(m, `data-periodic="${name}|${i}"`)).join("") : `<div class="empty">Nessuna missione assegnata.</div>`;
  };
  list("missioni_settimanali", "#weekly-list");
  list("missioni_mensili", "#monthly-list");
}

function renderDungeon() {
  if (!S.dungeon.length) {
    $("#dungeon-list").innerHTML = `<div class="window"><div class="window-title">DUNGEON</div><div class="empty">Nessun dungeon attivo.</div></div>`;
    return;
  }
  $("#dungeon-list").innerHTML = S.dungeon
    .map((d) => {
      const bosses = d.boss || [];
      const red = bosses.some((b) => b.portale_rosso && daysUntil(b.data) >= 0);
      const bossHTML = bosses
        .map((b) => {
          const n = daysUntil(b.data);
          const cls = n < 0 ? "muted" : n <= 7 ? "danger" : n <= 30 ? "warn" : "";
          const when = n < 0 ? "concluso" : n === 0 ? "OGGI" : `tra ${n} giorni`;
          return `<div class="boss"><div>${esc(b.nome)}${b.portale_rosso ? ` <span class="tag-red">PORTALE ROSSO</span>` : ""}
            <div class="muted small">${esc(b.data)}</div></div><div class="countdown ${cls}">${when}</div></div>`;
        })
        .join("");
      const piani = (d.piani || []).map((p) => `<div class="small">› ${esc(p.nome)}</div>`).join("");
      return `<div class="window ${red ? "red" : ""}">
        <div class="window-title ${red ? "red" : ""}">${esc(d.nome.toUpperCase())}</div>
        <div class="grid2"><div><span class="label">CATEGORIA</span> <span class="val">${esc(d.categoria)}</span></div>
        <div><span class="label">RANGO</span> <span class="val">${esc(d.rango || "?")}</span></div>
        ${d.categoria === "Accademico" ? `<div class="span2"><span class="label">APPELLO</span> <span class="val">${esc(d.appello || "da fissare")}</span></div>` : ""}</div>
        ${piani ? `<div class="label">PIANI</div>${piani}` : ""}
        ${bossHTML ? `<div class="label" style="margin-top:10px">BOSS</div>${bossHTML}` : ""}
      </div>`;
    })
    .join("");
}

function renderRegistro() {
  const inv = S.inventario || {};
  const cons = [`Giorno di grazia ×${S.giorni_grazia.rimasti}`, ...(inv.consumabili || [])];
  const group = (t, arr) => `<div class="inv-group"><div class="label">${t}</div>${arr.length ? arr.map(esc).join(" · ") : '<span class="empty">vuoto</span>'}</div>`;
  $("#inventory").innerHTML =
    group("CONSUMABILI", cons) + group("EQUIPAGGIAMENTO", inv.equipaggiamento || []) + group("TOMI", inv.tomi || []) + group("ARTEFATTI", inv.artefatti || []);
  $("#log-list").innerHTML = S.log
    .slice(-60)
    .reverse()
    .map((l) => `<div class="log"><span class="d">${esc(l.data)}</span>${esc(l.evento)}</div>`)
    .join("");
}

function render() {
  $("#today").textContent = new Date().toLocaleDateString("it-IT", { weekday: "short", day: "numeric", month: "short" });
  renderStato();
  renderMissioni();
  renderDungeon();
  renderRegistro();
}

function bossWarnings() {
  for (const d of S.dungeon) {
    for (const b of d.boss || []) {
      const n = daysUntil(b.data);
      if (b.portale_rosso && (WARN_DAYS.includes(n) || (n >= 0 && n < 3))) {
        toast(`[PORTALE ROSSO] ${b.nome}: ${n === 0 ? "OGGI" : n + " giorni"}`, true);
      }
    }
  }
}

/* ---------- eventi ---------- */
function bindEvents() {
  $("#g-client").value = G.clientId();
  $("#sync-ind").addEventListener("click", () => sync(true));
  $("#btn-sync").addEventListener("click", () => sync(true));
  $("#btn-glink").addEventListener("click", () => {
    const id = $("#g-client").value.trim();
    if (!/\.apps\.googleusercontent\.com$/.test(id)) return toast("[ERRORE: CLIENT ID NON VALIDO]", true);
    if (id !== G.clientId()) {
      localStorage.setItem("sistema.gclient", id);
      localStorage.removeItem("sistema.gfile");
      G.token = null;
    }
    sync(true);
  });
  $("#btn-gunlink").addEventListener("click", () => {
    ["sistema.gclient", "sistema.gfile", "sistema.sync_base"].forEach((k) => localStorage.removeItem(k));
    G.token = null;
    $("#g-client").value = "";
    syncStatus("Sync non configurata", "off");
    toast("[DRIVE SCOLLEGATO]");
  });

  $("#btn-activity").addEventListener("click", registerActivity);

  document.querySelectorAll(".tabbar button").forEach((b) =>
    b.addEventListener("click", () => {
      document.querySelectorAll(".tabbar button").forEach((x) => x.classList.toggle("active", x === b));
      document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + b.dataset.tab));
      window.scrollTo(0, 0);
    })
  );

  document.body.addEventListener("click", (e) => {
    const t = e.target;
    if (t.matches("[data-daily]")) { e.preventDefault(); completeDaily(Number(t.dataset.daily)); }
    else if (t.matches("[data-periodic]")) { e.preventDefault(); const [n, i] = t.dataset.periodic.split("|"); completePeriodic(n, Number(i)); }
    else if (t.matches("[data-recupero]")) { e.preventDefault(); completeRecupero(); }
  });

  $("#btn-export").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(S, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "stato.json";
    a.click();
    URL.revokeObjectURL(a.href);
    toast("[STATO ESPORTATO]");
  });

  $("#btn-import").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!data.player) throw new Error("formato non valido");
      const res = await ask("IMPORTA", "<p>I dati su questo dispositivo verranno sostituiti con quelli del file.</p>", [
        { label: "Sostituisci", value: "ok", cls: "danger" },
        { label: "Annulla", value: "annulla", cls: "ghost" },
      ]);
      if (res !== "ok") return;
      S = data;
      migrate();
      save();
      render();
      toast("[STATO IMPORTATO]");
    } catch (err) {
      toast("[ERRORE: FILE NON VALIDO]", true);
    }
    e.target.value = "";
  });

  $("#btn-reload").addEventListener("click", async () => {
    const res = await ask("RICARICA", "<p>I dati su questo dispositivo verranno sostituiti con <code>stato.json</code> del server.</p>", [
      { label: "Ricarica", value: "ok", cls: "danger" },
      { label: "Annulla", value: "annulla", cls: "ghost" },
    ]);
    if (res !== "ok") return;
    try {
      S = await fetchServerState();
      migrate();
      await dailyRollover();
      save();
      render();
      toast("[STATO RICARICATO]");
    } catch {
      toast("[ERRORE: SERVER NON RAGGIUNGIBILE]", true);
    }
  });
}

/* ---------- avvio ---------- */
(async function main() {
  await load();
  bindEvents();
  render();
  await dailyRollover();
  save(false);
  render();
  bossWarnings();
  sync(false);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") sync(false);
  });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
