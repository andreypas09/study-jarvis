/* Study Jarvis app shell: UI, storage on the device, and the agents
 * (Moodle, Classroom, Syllabus, Reminders). All decision logic lives in
 * core.js and is unit-tested. */
(function () {
  "use strict";
  const C = window.Core;
  const CFG = window.STUDY_JARVIS_CONFIG || {};
  const $ = (id) => document.getElementById(id);
  const TYPE_LABEL = { exam: "Екзамен", test: "Контрольна", project: "Проєкт", lab: "Лаба", homework: "ДЗ", lecture: "Пара", other: "Інше" };
  const SRC_LABEL = { classroom: "classroom", syllabus: "силабус", moodle: "moodle", ics: "ics", manual: "вручну", example: "приклад" };
  const EMPTY = () => ({ events: [], log: [], lastSync: {}, notified: [] });

  // ---------- storage: this device only ----------
  const LS = "study-jarvis-v1";
  const SETTINGS = "study-jarvis-settings";
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { toast("Не вдалося зберегти дані на пристрої."); } };

  let state = Object.assign(EMPTY(), load(LS, {}));
  let settings = Object.assign({ moodleUrl: "", moodleToken: "", aiKey: "" }, load(SETTINGS, {}));
  let example = false;
  let filter = "all";

  function persist() { if (!example) save(LS, state); }

  function log(agent, text) {
    state.log.unshift({ t: new Date().toISOString(), agent, text: String(text).slice(0, 300) });
    state.log = state.log.slice(0, 50);
    renderLog();
  }

  function addEvents(items, agent) {
    const r = C.mergeEvents(state.events, items);
    state.events = r.events;
    log(agent, `додано ${r.added}, оновлено ${r.updated}`);
    persist();
    render();
    checkReminders();
    return r;
  }

  // ---------- helpers ----------
  function toast(msg) { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 3500); }
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "class") n.className = v; else if (k === "style") n.style.cssText = v; else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) n.append(k instanceof Node ? k : document.createTextNode(String(k)));
    return n;
  }
  const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
  const fmtDay = new Intl.DateTimeFormat("uk-UA", { weekday: "short", day: "numeric", month: "long" });
  const fmtTime = new Intl.DateTimeFormat("uk-UA", { hour: "2-digit", minute: "2-digit" });
  function countdown(e) {
    const ms = C.toMs(e) - Date.now();
    const d = ms / 86400000;
    if (ms < 0) return { text: d > -1 ? "термін минув сьогодні" : "прострочено", cls: "overdue" };
    if (d < 1) return { text: `через ${Math.max(1, Math.round(ms / 3600000))} год`, cls: "soon" };
    const n = Math.round(d);
    return { text: `через ${n} дн`, cls: n <= 2 ? "soon" : "" };
  }
  function itemCard(e, opts) {
    const cd = countdown(e);
    const when = new Date(C.toMs(e));
    const box = el("input", { type: "checkbox", "aria-label": "Виконано", onchange: () => { e.done = box.checked; persist(); render(); } });
    box.checked = e.done;
    const body = el("div", { class: "body" },
      el("div", { class: "title" }, e.title),
      el("div", { class: "meta" },
        el("span", { class: "pill", style: `--c: var(--${e.type})` }, TYPE_LABEL[e.type] || "Інше"),
        e.course ? el("span", {}, e.course) : null,
        el("span", { class: "when" }, fmtDay.format(when) + (e.allDay ? "" : ", " + fmtTime.format(when))),
        e.done ? null : el("span", { class: "when " + cd.cls }, cd.text),
        el("span", { class: "src" }, SRC_LABEL[e.source] || e.source),
        opts && opts.urgency != null ? el("span", { class: "urg", style: `--c: var(--${e.type})` }, `пріоритет ${opts.urgency}`) : null),
      e.notes || e.url ? el("div", { class: "notes" }, e.notes ? e.notes.slice(0, 180) : "", e.url ? [" ", el("a", { href: e.url, target: "_blank", rel: "noopener" }, "відкрити")] : null) : null);
    const del = el("button", { class: "icon-btn", "aria-label": "Видалити", title: "Видалити", onclick: () => { state.events = state.events.filter((x) => x.id !== e.id); persist(); render(); } }, "×");
    return el("div", { class: "item" + (e.done ? " done" : ""), style: `--c: var(--${e.type})` }, box, body, example ? el("span") : del);
  }

  // ---------- render ----------
  function render() {
    const has = state.events.length > 0;
    $("emptyState").hidden = has;
    $("todayContent").hidden = !has;
    $("exampleNote").hidden = !example;
    const now = Date.now();

    const focus = C.plan(state.events, now, 5);
    const f = $("focus"); f.replaceChildren();
    if (has && !focus.length) f.append(el("p", { class: "muted" }, "Усе виконано або нічого не горить."));
    focus.forEach((e) => f.append(itemCard(e, { urgency: e.urgency })));

    const wl = C.weekLoad(state.events, now, 6);
    const max = Math.max(10, ...wl.map((w) => w.load));
    const crunch = wl.reduce((a, b) => (b.load > a.load ? b : a), wl[0]);
    const label = (iso, o) => new Date(iso + "T12:00").toLocaleDateString("uk-UA", o);
    $("crunchTitle").textContent = crunch.load > 0 ? `Найважчий тиждень: з ${label(crunch.weekStart, { day: "numeric", month: "long" })}, ${crunch.count} пунктів` : "Наступні 6 тижнів";
    const w = $("weeks"); w.replaceChildren();
    wl.forEach((x) => w.append(el("div", { class: "wk" + (x === crunch && x.load > 0 ? " crunch" : ""), title: `${x.count} пунктів` },
      el("div", { class: "bar-track" }, el("div", { class: "bar", style: `height:${Math.round((x.load / max) * 100)}%` })),
      el("span", {}, label(x.weekStart, { day: "2-digit", month: "2-digit" })))));

    const types = ["all", ...C.TYPES.filter((t) => state.events.some((e) => e.type === t))];
    const fl = $("filters"); fl.replaceChildren();
    types.forEach((t) => fl.append(el("button", { class: "chip", "aria-pressed": String(filter === t), onclick: () => { filter = t; render(); } }, t === "all" ? "Усе" : TYPE_LABEL[t])));
    const ag = $("agenda"); ag.replaceChildren();
    const list = state.events.filter((e) => C.toMs(e) >= now - 2 * 86400000 && (filter === "all" || e.type === filter));
    if (!list.length) ag.append(el("p", { class: "muted" }, has ? "Для цього фільтра нічого немає." : "Подій ще немає. Додайте джерела на вкладці «Джерела»."));
    const todayKey = dayKey(now);
    let cur = null, box = null;
    for (const e of list) {
      const ms = C.toMs(e), k = dayKey(ms);
      if (k !== cur) {
        cur = k;
        box = el("div", { class: "day" }, el("div", { class: "day-head" }, el("b", {}, fmtDay.format(new Date(ms))), k === todayKey ? el("span", { class: "today" }, "сьогодні") : null));
        ag.append(box);
      }
      box.append(itemCard(e));
    }

    const ls = Object.values(state.lastSync || {}).sort().pop();
    $("syncInfo").textContent = example ? "Приклад" : ls ? "Оновлено " + new Date(ls).toLocaleString("uk-UA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "Ще не синхронізовано";
    $("dataInfo").textContent = `${state.events.length} подій, ${state.events.filter((e) => !e.done).length} невиконаних. Усе зберігається лише на цьому пристрої.`;
  }

  function renderLog() {
    const l = $("log"); l.replaceChildren();
    if (!state.log.length) { l.append(el("span", {}, "Поки порожньо.")); return; }
    state.log.forEach((x) => l.append(el("div", {}, new Date(x.t).toLocaleString("uk-UA", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) + " ", el("b", {}, x.agent), " " + x.text)));
  }

  // ---------- routing ----------
  const VIEWS = ["today", "calendar", "sources", "export"];
  function route() {
    const v = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "today";
    VIEWS.forEach((x) => { $("v-" + x).hidden = x !== v; });
    document.querySelectorAll("#tabs a").forEach((a) => a.setAttribute("aria-current", a.getAttribute("href") === "#" + v ? "page" : "false"));
    window.scrollTo(0, 0);
  }
  window.addEventListener("hashchange", route);

  function busy(btn, st, text) { btn.disabled = true; st.className = "status"; st.textContent = text; }
  function done(btn, st, text, ok) { btn.disabled = false; st.className = "status " + (ok ? "good" : "err"); st.textContent = text; }

  // ---------- agent: Moodle web services ----------
  async function moodleCall(base, token, fn, params) {
    const body = new URLSearchParams({ wstoken: token, wsfunction: fn, moodlewsrestformat: "json", ...params });
    const r = await fetch(base.replace(/\/+$/, "") + "/webservice/rest/server.php", { method: "POST", body });
    if (!r.ok) throw new Error(`Moodle відповів ${r.status}`);
    const j = await r.json();
    if (j && j.exception) throw new Error(j.errorcode === "invalidtoken" ? "Невірний токен Moodle." : j.message || j.errorcode);
    return j;
  }
  async function runMoodle() {
    leaveExample();
    const btn = $("runMoodle"), st = $("moodleStatus");
    const base = $("moodleUrl").value.trim(), token = $("moodleToken").value.trim();
    if (!/^https:\/\//.test(base) || !token) return done(btn, st, "Вкажіть адресу Moodle (https://…) і токен.", false);
    settings.moodleUrl = base; settings.moodleToken = token; save(SETTINGS, settings);
    busy(btn, st, "Підключаюсь до Moodle…");
    try {
      const now = Math.floor(Date.now() / 1000);
      const j = await moodleCall(base, token, "core_calendar_get_action_events_by_timesort", { timesortfrom: String(now - 7 * 86400), timesortto: String(now + 180 * 86400), limitnum: "200" });
      const items = C.moodleEventsToItems(j);
      log("Moodle", `отримано ${items.length} подій`);
      state.lastSync.moodle = new Date().toISOString();
      const r = addEvents(items, "Moodle");
      done(btn, st, `Готово: ${r.added} нових, ${r.updated} оновлено.`, true);
    } catch (e) {
      const msg = e instanceof TypeError ? "Не вдалося з'єднатися. Перевірте адресу, або цей Moodle закриває API для сторонніх застосунків: тоді скористайтеся імпортом .ics." : e.message;
      log("Moodle", "помилка: " + msg);
      done(btn, st, msg, false);
    }
  }

  // ---------- agent: Google Classroom ----------
  let gisPromise = null;
  function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("Не вдалося завантажити " + src)); document.head.append(s); }); }
  function googleToken() {
    if (!gisPromise) gisPromise = loadScript("https://accounts.google.com/gsi/client");
    return gisPromise.then(() => new Promise((res, rej) => {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: CFG.googleClientId,
        scope: "https://www.googleapis.com/auth/classroom.courses.readonly https://www.googleapis.com/auth/classroom.coursework.me.readonly",
        callback: (r) => (r && r.access_token ? res(r.access_token) : rej(new Error("Вхід через Google скасовано."))),
        error_callback: () => rej(new Error("Вхід через Google скасовано.")),
      });
      client.requestAccessToken();
    }));
  }
  async function gapi(token, path) {
    const r = await fetch("https://classroom.googleapis.com/v1/" + path, { headers: { Authorization: "Bearer " + token } });
    if (!r.ok) throw new Error(`Classroom відповів ${r.status}`);
    return r.json();
  }
  async function runClassroom() {
    leaveExample();
    const btn = $("runClassroom"), st = $("gcStatus");
    if (!CFG.googleClientId) return done(btn, st, "Вхід через Google ще не налаштований у цій збірці.", false);
    busy(btn, st, "Вхід через Google…");
    try {
      const token = await googleToken();
      st.textContent = "Читаю курси…";
      const courses = ((await gapi(token, "courses?studentId=me&courseStates=ACTIVE&pageSize=50")).courses) || [];
      const items = [];
      for (const [i, c] of courses.entries()) {
        st.textContent = `Курс ${i + 1} з ${courses.length}…`;
        const work = ((await gapi(token, `courses/${c.id}/courseWork?pageSize=100&orderBy=dueDate%20desc`)).courseWork) || [];
        work.forEach((w) => { const it = C.classroomWorkToItem(w, c.name); if (it) items.push(it); });
      }
      log("Classroom", `${courses.length} курсів, ${items.length} завдань з термінами`);
      state.lastSync.classroom = new Date().toISOString();
      const r = addEvents(items, "Classroom");
      done(btn, st, `Готово: ${r.added} нових, ${r.updated} оновлено.`, true);
    } catch (e) { log("Classroom", "помилка: " + e.message); done(btn, st, e.message, false); }
  }

  // ---------- agent: syllabus ----------
  let pdfjsPromise = null;
  async function pdfText(file) {
    if (!pdfjsPromise) pdfjsPromise = loadScript("https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js").then(() => {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
      return window.pdfjsLib;
    });
    const lib = await pdfjsPromise;
    const doc = await lib.getDocument({ data: await file.arrayBuffer() }).promise;
    const pages = [];
    for (let p = 1; p <= Math.min(doc.numPages, 60); p++) {
      const c = await (await doc.getPage(p)).getTextContent();
      // keep line breaks: pdf.js marks them with hasEOL
      pages.push(c.items.map((i) => i.str + (i.hasEOL ? "\n" : " ")).join(""));
    }
    return pages.join("\n");
  }
  async function askClaude(prompt) {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": settings.aiKey, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" },
      body: JSON.stringify({ model: CFG.aiModel || "claude-haiku-5-5", max_tokens: 4000, messages: [{ role: "user", content: prompt }] }),
    });
    if (!r.ok) throw new Error(r.status === 401 ? "Невірний ключ ШІ." : `ШІ відповів ${r.status}`);
    const j = await r.json();
    const text = (j.content || []).map((b) => b.text || "").join("");
    const m = text.match(/\{[\s\S]*\}/);
    return m ? JSON.parse(m[0]) : { items: [] };
  }
  async function runSyllabus() {
    leaveExample();
    const btn = $("runSyllabus"), st = $("syllabusStatus");
    busy(btn, st, "Читаю…");
    try {
      let text = $("syllabusText").value.trim();
      const file = $("syllabusFile").files[0];
      if (file) text = /pdf$/i.test(file.name) || file.type === "application/pdf" ? await pdfText(file) : await file.text();
      if (text.length < 100) throw new Error(file ? "У файлі майже немає тексту. Якщо це скан, вставте текст вручну." : "Додайте PDF або вставте текст силабусу.");
      const course = $("syllabusCourse").value.trim();
      const today = new Date().toISOString().slice(0, 10);
      let ans, how;
      if (settings.aiKey) {
        st.textContent = "ШІ шукає дати…";
        try { ans = await askClaude(C.syllabusExtractionPrompt(text, course, today)); how = "ШІ"; }
        catch (e) { log("Силабус", "ШІ недоступний (" + e.message + "), працює вбудований парсер"); }
      }
      if (!ans) { ans = C.extractFromText(text, today, course); how = "парсер"; }
      const items = C.validateExtracted(ans, "syllabus").map((e) => (course && !e.course ? { ...e, course } : e));
      log("Силабус", `${file ? file.name : "текст"} (${how}): ${items.length} дат`);
      const r = addEvents(items, "Силабус");
      done(btn, st, items.length ? `Готово: ${r.added} нових дат, ${r.updated} оновлено.` : "Дат з контрольними чи дедлайнами не знайдено.", items.length > 0);
    } catch (e) { done(btn, st, e.message || "Не вдалося розібрати силабус.", false); }
  }

  // ---------- import .ics ----------
  async function runIcs(file) {
    leaveExample();
    const st = $("icsStatus");
    try {
      const items = C.parseICS(await file.text(), "ics");
      if (!items.length) throw new Error("У файлі немає подій.");
      log("Імпорт", `${file.name}: ${items.length} подій`);
      const r = addEvents(items, "Імпорт");
      st.className = "status good"; st.textContent = `Додано ${r.added}, оновлено ${r.updated}.`;
    } catch (e) { st.className = "status err"; st.textContent = e.message || "Не вдалося прочитати файл."; }
  }

  // ---------- agent: reminders ----------
  function exportIcs() {
    const blob = new Blob([C.toICS(state.events)], { type: "text/calendar" });
    const a = el("a", { href: URL.createObjectURL(blob), download: "study-jarvis.ics" });
    document.body.append(a); a.click(); a.remove();
    $("exportStatus").className = "status good"; $("exportStatus").textContent = "Файл збережено. Відкрийте його, щоб додати в календар.";
    log("Нагадування", `експорт ${state.events.filter((e) => !e.done).length} подій у .ics`);
  }
  async function enableNotifications() {
    if (!("Notification" in window)) return toast("Цей браузер не підтримує сповіщення. Скористайтеся експортом .ics.");
    const p = await Notification.requestPermission();
    toast(p === "granted" ? "Сповіщення увімкнено" : "Сповіщення не дозволені");
    if (p === "granted") checkReminders();
  }
  async function checkReminders() {
    if (example || !("Notification" in window) || Notification.permission !== "granted") return;
    const now = Date.now();
    const due = state.events.filter((e) => !e.done && C.toMs(e) > now && C.toMs(e) - now < 86400000 && !state.notified.includes(e.id));
    if (!due.length) return;
    const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : null;
    for (const e of due.slice(0, 5)) {
      const title = `${TYPE_LABEL[e.type]}: ${e.title}`;
      const opts = { body: `${countdown(e).text}${e.course ? " · " + e.course : ""}`, tag: e.id, icon: "icons/icon-192.png" };
      try { reg ? await reg.showNotification(title, opts) : new Notification(title, opts); } catch (err) {}
      state.notified.push(e.id);
    }
    state.notified = state.notified.slice(-300);
    log("Нагадування", `сповіщення: ${due.length}`);
    persist();
  }

  // ---------- example ----------
  function loadExample() {
    example = true;
    const d = (days, hh) => { const t = new Date(Date.now() + days * 86400000); const p = (n) => String(n).padStart(2, "0"); return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}` + (hh ? `T${hh}` : ""); };
    state = Object.assign(EMPTY(), { events: C.mergeEvents([], [
      { title: "Лабораторна робота 4: індекси", course: "Бази даних", start: d(1, "23:59"), type: "lab" },
      { title: "МКР-2", course: "Теорія ймовірностей", start: d(4, "10:25"), type: "test", notes: "Джерело: «МКР-2 — 11-й тиждень, на практиці»" },
      { title: "Есе про етику ШІ", course: "Філософія", start: d(2, "20:00"), type: "homework" },
      { title: "Екзамен", course: "Алгоритми і структури даних", start: d(9), type: "exam" },
      { title: "Курсова: проміжний звіт", course: "Програмування", start: d(12, "18:00"), type: "project" },
      { title: "Залік", course: "Англійська мова", start: d(16), type: "exam" },
    ].map((e) => ({ ...e, source: "example" }))).events });
    render();
  }
  function leaveExample() {
    if (!example) return;
    example = false;
    state = Object.assign(EMPTY(), load(LS, {}));
    render();
  }

  // ---------- install (PWA) ----------
  let installEvt = null;
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvt = e; $("installPanel").hidden = false; });
  $("installBtn").addEventListener("click", async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; $("installPanel").hidden = true; });
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});

  // ---------- wire up ----------
  $("moodleUrl").value = settings.moodleUrl; $("moodleToken").value = settings.moodleToken; $("aiKey").value = settings.aiKey;
  $("aiKey").addEventListener("change", () => { settings.aiKey = $("aiKey").value.trim(); save(SETTINGS, settings); toast(settings.aiKey ? "Ключ збережено на пристрої" : "Ключ видалено"); });
  if (!CFG.googleClientId) { $("gcNote").textContent = "Вхід через Google з'явиться після налаштування ключа OAuth у цій збірці. Поки що: завдання Classroom потрапляють у Google Calendar, звідки їх можна експортувати в .ics."; }
  $("runMoodle").addEventListener("click", runMoodle);
  $("runClassroom").addEventListener("click", runClassroom);
  $("runSyllabus").addEventListener("click", runSyllabus);
  $("loadExample").addEventListener("click", loadExample);
  $("icsFile").addEventListener("change", (ev) => ev.target.files[0] && runIcs(ev.target.files[0]));
  $("exportBtn").addEventListener("click", exportIcs);
  $("notifyBtn").addEventListener("click", enableNotifications);
  $("clearBtn").addEventListener("click", () => { $("clearRow").hidden = true; $("clearConfirm").hidden = false; });
  $("clearNo").addEventListener("click", () => { $("clearRow").hidden = false; $("clearConfirm").hidden = true; });
  $("clearYes").addEventListener("click", () => { state = EMPTY(); persist(); render(); renderLog(); $("clearRow").hidden = false; $("clearConfirm").hidden = true; toast("Усе видалено"); });
  $("manualForm").addEventListener("submit", (ev) => {
    ev.preventDefault(); leaveExample();
    addEvents([{ title: $("mTitle").value, start: $("mDate").value, type: $("mType").value, course: $("mCourse").value, source: "manual" }], "Вручну");
    ev.target.reset(); toast("Додано в календар");
  });

  route(); render(); renderLog();
  checkReminders();
  setInterval(checkReminders, 15 * 60 * 1000);
  // Auto-sync Moodle on open if connected and last sync is older than 3 hours.
  if (settings.moodleUrl && settings.moodleToken && Date.now() - Date.parse(state.lastSync.moodle || 0) > 3 * 3600000) runMoodle();
})();
