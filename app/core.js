/*
 * Study Jarvis core: pure functions shared by the app and the tests.
 * No DOM, no network. Every agent in the app (Gmail, Moodle, Syllabus,
 * Planner, Notifier) goes through these functions, so the logic that
 * decides what lands in the calendar is unit-tested.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Core = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const TYPES = ["exam", "test", "homework", "lab", "project", "lecture", "other"];

  // Keyword rules in Ukrainian, Russian and English. Order matters: first hit wins.
  const TYPE_RULES = [
    ["exam", /(екзамен|экзамен|exam\b|залік|зачет|зачёт|сесі)/i],
    ["test", /(контрольн|модульн|мкр|кр\b|тест|test|quiz|колоквіум|коллоквиум|midterm)/i],
    ["lab", /(лаб|lab\b|практичн|практическ|практикум)/i],
    ["project", /(проєкт|проект|project|курсов|coursework|реферат|есе|эссе|essay|розрахунков)/i],
    ["lecture", /(лекці|лекци|lecture|семінар|семинар|webinar|вебінар)/i],
    ["homework", /(домашн|дз\b|завдання|задание|assignment|homework|hw\b|здати|сдать|submit)/i],
  ];

  function classify(text) {
    const t = String(text || "");
    for (const [type, re] of TYPE_RULES) if (re.test(t)) return type;
    return "other";
  }

  // ---------- iCalendar (Moodle export, Google Calendar) ----------

  function unfold(text) {
    return String(text).replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
  }

  function unescapeIcs(v) {
    return v.replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\;/g, ";").replace(/\\\\/g, "\\");
  }

  // 20261203T215900Z | 20261203T235900 (floating, treat as Kyiv) | 20261203 (all-day)
  function parseIcsDate(value, params) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value.trim());
    if (!m) return null;
    const [, y, mo, d, h, mi, s, z] = m;
    if (h === undefined || /VALUE=DATE(?!-)/.test(params || "")) {
      return { iso: `${y}-${mo}-${d}`, allDay: true };
    }
    if (z) return { iso: `${y}-${mo}-${d}T${h}:${mi}:${s}Z`, allDay: false };
    return { iso: `${y}-${mo}-${d}T${h}:${mi}:${s}`, allDay: false };
  }

  function parseICS(text, source) {
    const lines = unfold(text).split("\n");
    const out = [];
    let cur = null;
    for (const line of lines) {
      if (line === "BEGIN:VEVENT") { cur = {}; continue; }
      if (line === "END:VEVENT") {
        if (cur && cur.start) {
          const title = cur.summary || "(без назви)";
          out.push(makeEvent({
            title,
            course: cur.categories || "",
            start: cur.start.iso,
            allDay: cur.start.allDay,
            notes: cur.description || "",
            type: classify(title + " " + (cur.description || "")),
            source: source || "ics",
            sourceId: cur.uid || "",
            url: cur.url || "",
          }));
        }
        cur = null;
        continue;
      }
      if (!cur) continue;
      const idx = line.indexOf(":");
      if (idx < 0) continue;
      const head = line.slice(0, idx);
      const value = line.slice(idx + 1);
      const [name, ...params] = head.split(";");
      const p = params.join(";");
      switch (name.toUpperCase()) {
        case "SUMMARY": cur.summary = unescapeIcs(value); break;
        case "DESCRIPTION": cur.description = unescapeIcs(value).slice(0, 2000); break;
        case "CATEGORIES": cur.categories = unescapeIcs(value); break;
        case "UID": cur.uid = value; break;
        case "URL": cur.url = value; break;
        case "DTSTART": cur.start = parseIcsDate(value, p); break;
        case "DTEND": if (!cur.start) cur.start = parseIcsDate(value, p); break;
      }
    }
    return out;
  }

  // ---------- events ----------

  function normTitle(t) {
    return String(t || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }

  function hash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36);
  }

  function isValidDate(s) {
    return typeof s === "string" && /^\d{4}-\d{2}-\d{2}/.test(s) && !isNaN(Date.parse(s.length === 10 ? s + "T00:00:00Z" : s));
  }

  function makeEvent(e) {
    const type = TYPES.includes(e.type) ? e.type : classify(e.title);
    const start = String(e.start || "");
    const ev = {
      title: String(e.title || "").slice(0, 200),
      course: String(e.course || "").slice(0, 120),
      start,
      allDay: Boolean(e.allDay) || start.length === 10,
      type,
      source: String(e.source || "manual"),
      sourceId: String(e.sourceId || ""),
      url: /^https:\/\//.test(e.url || "") ? e.url : "",
      notes: String(e.notes || "").slice(0, 2000),
      done: Boolean(e.done),
    };
    ev.id = e.id || hash(normTitle(ev.title) + "|" + ev.start.slice(0, 10) + "|" + normTitle(ev.course));
    return ev;
  }

  /**
   * Merge new events into existing ones. Same id (same title+day+course),
   * or the same sourceId from the same source, is one event: the newer
   * copy wins but keeps the user's "done" mark. Returns {events, added, updated}.
   */
  function mergeEvents(existing, incoming) {
    const byId = new Map(existing.map((e) => [e.id, e]));
    const bySource = new Map(existing.filter((e) => e.sourceId).map((e) => [e.source + "|" + e.sourceId, e.id]));
    let added = 0, updated = 0;
    for (const raw of incoming) {
      if (!isValidDate(raw.start)) continue;
      const e = makeEvent(raw);
      const prevId = (e.sourceId && bySource.get(e.source + "|" + e.sourceId)) || (byId.has(e.id) ? e.id : null);
      if (prevId) {
        const prev = byId.get(prevId);
        byId.delete(prevId);
        byId.set(e.id, { ...e, done: prev.done || e.done });
        updated++;
      } else {
        byId.set(e.id, e);
        added++;
      }
      if (e.sourceId) bySource.set(e.source + "|" + e.sourceId, e.id);
    }
    const events = [...byId.values()].sort((a, b) => toMs(a) - toMs(b));
    return { events, added, updated };
  }

  function toMs(e) {
    const s = e.start.length === 10 ? e.start + "T23:59:00" : e.start;
    return Date.parse(s);
  }

  // ---------- planner ----------

  // How much a missed item hurts, roughly in "hours of work" it represents.
  const WEIGHT = { exam: 10, test: 6, project: 8, lab: 4, homework: 3, lecture: 0.5, other: 1 };

  /**
   * Urgency 0..100: weight of the item divided by the days left, squashed.
   * An exam in 5 days outranks homework due in 2 days; anything overdue
   * and not done goes to the top.
   */
  function urgency(e, nowMs) {
    if (e.done) return 0;
    const days = (toMs(e) - nowMs) / 86400000;
    if (days < -1) return 0; // long gone
    const w = WEIGHT[e.type] ?? 1;
    const raw = w / Math.max(days, 0.25);
    return Math.round(100 * (1 - Math.exp(-raw / 3)));
  }

  function plan(events, nowMs, limit) {
    return events
      .map((e) => ({ ...e, urgency: urgency(e, nowMs) }))
      .filter((e) => e.urgency > 0)
      .sort((a, b) => b.urgency - a.urgency || toMs(a) - toMs(b))
      .slice(0, limit || 5);
  }

  /** Weekly load: sum of weights per ISO week, to spot crunch weeks. */
  function weekLoad(events, nowMs, weeks) {
    const out = [];
    const start = new Date(nowMs);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    for (let i = 0; i < (weeks || 6); i++) {
      const a = start.getTime() + i * 7 * 86400000;
      const b = a + 7 * 86400000;
      const items = events.filter((e) => !e.done && toMs(e) >= a && toMs(e) < b);
      out.push({ weekStart: new Date(a).toISOString().slice(0, 10), load: items.reduce((s, e) => s + (WEIGHT[e.type] ?? 1), 0), count: items.length });
    }
    return out;
  }

  // ---------- notifier: export with alarms ----------

  function icsEscape(s) {
    return String(s).replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\;");
  }

  function icsStamp(iso) {
    return iso.replace(/[-:]/g, "").replace(/\.\d+/, "");
  }

  // Reminders before the deadline, by type (minutes).
  const ALARMS = { exam: [7 * 1440, 1440], test: [3 * 1440, 1440], project: [3 * 1440, 1440], lab: [1440], homework: [1440, 180], lecture: [30], other: [1440] };

  function toICS(events) {
    const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//study-jarvis//UA", "CALSCALE:GREGORIAN", "X-WR-CALNAME:Study Jarvis"];
    for (const e of events) {
      if (e.done) continue;
      lines.push("BEGIN:VEVENT", `UID:${e.id}@study-jarvis`, `DTSTAMP:${icsStamp(new Date().toISOString())}`);
      if (e.allDay) {
        lines.push(`DTSTART;VALUE=DATE:${e.start.slice(0, 10).replace(/-/g, "")}`);
      } else {
        const iso = new Date(toMs(e)).toISOString();
        lines.push(`DTSTART:${icsStamp(iso)}`);
      }
      const label = { exam: "Екзамен", test: "Контрольна", project: "Проєкт", lab: "Лаба", homework: "ДЗ", lecture: "Пара", other: "" }[e.type];
      lines.push(`SUMMARY:${icsEscape((label ? label + ": " : "") + e.title + (e.course ? " — " + e.course : ""))}`);
      if (e.notes) lines.push(`DESCRIPTION:${icsEscape(e.notes.slice(0, 500))}`);
      if (e.url) lines.push(`URL:${e.url}`);
      for (const m of ALARMS[e.type] || [1440]) {
        lines.push("BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsEscape(e.title)}`, `TRIGGER:-PT${m}M`, "END:VALARM");
      }
      lines.push("END:VEVENT");
    }
    lines.push("END:VCALENDAR");
    return lines.join("\r\n");
  }

  // ---------- LLM agents: prompts and output validation ----------

  const GMAIL_QUERY =
    "(from:classroom.google.com OR from:moodle OR subject:(завдання OR задание OR assignment OR дедлайн OR deadline OR термін OR контрольна OR екзамен OR экзамен)) newer_than:120d";

  const EXTRACT_SCHEMA_HINT =
    'Return ONLY JSON: {"items":[{"title":string,"course":string,"start":"YYYY-MM-DD" or "YYYY-MM-DDTHH:MM" (Kyiv local time),"type":"exam|test|homework|lab|project|lecture|other","evidence":string}]}. ' +
    '"evidence" is the exact short phrase from the source that gives the date (max 120 chars). ' +
    "Only include items that have a concrete date or deadline. Never invent dates. If a date has no year, use the year that makes it the nearest future-or-recent date relative to the reference date. Ignore payment, login and marketing emails.";

  function emailExtractionPrompt(emails, todayIso) {
    const body = emails
      .map((m, i) => `--- EMAIL ${i + 1} (received ${m.date || "?"}) ---\nFrom: ${m.sender}\nSubject: ${m.subject}\n${String(m.body || m.snippet || "").slice(0, 1500)}`)
      .join("\n\n");
    return `You extract study deadlines for a university student. Reference date: ${todayIso}. The emails are notifications from Google Classroom, Moodle and teachers, in Ukrainian, Russian or English.\n${EXTRACT_SCHEMA_HINT}\n\n${body}`;
  }

  function syllabusExtractionPrompt(text, courseHint, todayIso) {
    return `You read a university course syllabus and list every dated assessment and deadline: exams, credit tests (залік), module tests (МКР), labs, homework, projects. Reference date: ${todayIso}. Course name hint: ${courseHint || "take it from the syllabus"}. If the syllabus gives only a week number, convert it using the semester start date if the syllabus states one; otherwise skip that item.\n${EXTRACT_SCHEMA_HINT}\n\nSYLLABUS:\n${String(text).slice(0, 60000)}`;
  }

  /** Keep only well-formed items from an LLM answer; never trust its shape. */
  function validateExtracted(answer, source) {
    const items = answer && Array.isArray(answer.items) ? answer.items : Array.isArray(answer) ? answer : [];
    const out = [];
    for (const it of items) {
      if (!it || typeof it !== "object") continue;
      const title = String(it.title || "").trim();
      const start = String(it.start || "").trim();
      if (!title || !isValidDate(start)) continue;
      const y = Number(start.slice(0, 4));
      if (y < 2020 || y > 2035) continue;
      out.push(makeEvent({
        title,
        course: it.course,
        start,
        allDay: start.length === 10,
        type: TYPES.includes(it.type) ? it.type : classify(title),
        source,
        notes: it.evidence ? "Джерело: " + String(it.evidence).slice(0, 200) : "",
        url: it.url,
        sourceId: it.sourceId,
      }));
    }
    return out;
  }


  // ---------- offline syllabus parser (no AI, no network) ----------

  const MONTHS = {
    // Ukrainian genitive, Russian genitive, English
    "січня": 1, "лютого": 2, "березня": 3, "квітня": 4, "травня": 5, "червня": 6, "липня": 7, "серпня": 8, "вересня": 9, "жовтня": 10, "листопада": 11, "грудня": 12,
    "января": 1, "февраля": 2, "марта": 3, "апреля": 4, "мая": 5, "июня": 6, "июля": 7, "августа": 8, "сентября": 9, "октября": 10, "ноября": 11, "декабря": 12,
    "january": 1, "february": 2, "march": 3, "april": 4, "may": 5, "june": 6, "july": 7, "august": 8, "september": 9, "october": 10, "november": 11, "december": 12,
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "jun": 6, "jul": 7, "aug": 8, "sep": 9, "sept": 9, "oct": 10, "nov": 11, "dec": 12,
  };
  const MONTH_RE = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join("|");

  function pad(n) { return String(n).padStart(2, "0"); }

  // Year for a date written without one: the closest to the reference date
  // (a syllabus in November talking about "15 січня" means next January).
  function guessYear(m, d, ref) {
    const y = ref.getUTCFullYear();
    let best = y, bestDist = Infinity;
    for (const cand of [y - 1, y, y + 1]) {
      const dist = Math.abs(Date.UTC(cand, m - 1, d) - ref.getTime());
      if (dist < bestDist) { best = cand; bestDist = dist; }
    }
    return best;
  }

  function validYmd(y, m, d) {
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCMonth() === m - 1;
  }

  /** All dates in one line: [{start, index, length}]. */
  function findDates(line, ref) {
    const out = [];
    const take = (y, m, d, hh, mm, index, length) => {
      if (!validYmd(y, m, d)) return;
      out.push({ start: `${y}-${pad(m)}-${pad(d)}` + (hh != null ? `T${pad(hh)}:${pad(mm)}` : ""), index, length });
    };
    const time = /^[^\d]{0,12}?(?:о|в|at|до|by)?\s*(\d{1,2})[:.](\d{2})\b/i;
    const timeAfter = (rest) => { const t = time.exec(rest); return t && +t[1] < 24 && +t[2] < 60 ? [+t[1], +t[2]] : [null, null]; };
    let m;
    // 08.12.2026, 8/12/26, 2026-12-08
    const num = /\b(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?\b|\b(20\d{2})-(\d{2})-(\d{2})\b/g;
    while ((m = num.exec(line))) {
      let y, mo, d;
      if (m[4]) { y = +m[4]; mo = +m[5]; d = +m[6]; }
      else {
        d = +m[1]; mo = +m[2];
        if (m[3]) y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
        else {
          // bare "08.12": skip things that look like times "10.25" next to "о/at"
          if (/(?:о|в|at)\s*$/i.test(line.slice(0, m.index))) continue;
          y = guessYear(mo, d, ref);
        }
      }
      const [hh, mm] = timeAfter(line.slice(m.index + m[0].length));
      take(y, mo, d, hh, mm, m.index, m[0].length);
    }
    // 8 грудня (2026), 8 December, December 8
    const words = new RegExp(`\\b(\\d{1,2})\\s+(${MONTH_RE})\\.?(?:\\s+(20\\d{2}))?|\\b(${MONTH_RE})\\.?\\s+(\\d{1,2})(?:,?\\s+(20\\d{2}))?`, "giu");
    while ((m = words.exec(line))) {
      const d = +(m[1] || m[5]);
      const mo = MONTHS[(m[2] || m[4]).toLowerCase()];
      const y = m[3] || m[6] ? +(m[3] || m[6]) : guessYear(mo, d, ref);
      const [hh, mm] = timeAfter(line.slice(m.index + m[0].length));
      take(y, mo, d, hh, mm, m.index, m[0].length);
    }
    return out;
  }

  function cleanTitle(line, dates) {
    let t = line;
    for (const d of [...dates].sort((a, b) => b.index - a.index)) t = t.slice(0, d.index) + " " + t.slice(d.index + d.length);
    t = t.replace(/(^|[\s,(])(о|об|в|at|до|by)?\s*\d{1,2}[:.]\d{2}(?=$|[\s,);])/giu, " ")
      .replace(/(^|\s)(здається|здати|сдать|сдается|due|deadline|дедлайн)?\s*(до|by|on)?\s*$/iu, "")
      .replace(/^[\s\d.)\-–—•*|:]+/, "")
      .replace(/[\s|–—\-:,;(]+$/, "")
      .replace(/\s{2,}/g, " ").trim();
    return t.slice(0, 120);
  }

  /**
   * Offline extractor: every line that has a date AND looks like an
   * assessment (exam, test, lab, homework, project) becomes an item, with
   * the line itself kept as evidence. Lines like "Лекція 3" are skipped.
   */
  function extractFromText(text, refIso, course) {
    const ref = new Date((refIso || new Date().toISOString()).slice(0, 10) + "T12:00:00Z");
    const lines = String(text).replace(/\r/g, "").split(/\n|(?<=[.;])\s+(?=[А-ЯІЇЄҐA-Z])/u);
    const items = [];
    for (const raw of lines) {
      const line = raw.replace(/\s+/g, " ").trim();
      if (line.length < 6 || line.length > 400) continue;
      const type = classify(line);
      if (type === "other" || type === "lecture") continue;
      const dates = findDates(line, ref);
      if (!dates.length) continue;
      const title = cleanTitle(line, dates) || type;
      for (const d of dates) items.push({ title, course: course || "", start: d.start, type, evidence: line.slice(0, 160) });
    }
    return { items };
  }

  // ---------- Moodle Web Services ----------

  const MOODLE_MODULE_TYPE = { assign: "homework", quiz: "test", workshop: "project", lesson: "homework", forum: "other", choice: "other", scorm: "homework", h5pactivity: "homework", lti: "homework" };

  /** core_calendar_get_action_events_by_timesort (and get_calendar_upcoming_view) -> items */
  function moodleEventsToItems(json) {
    const events = (json && json.events) || [];
    return events.filter((e) => e && (e.timesort || e.timestart)).map((e) => {
      const ts = (e.timesort || e.timestart) * 1000;
      const name = String(e.name || e.activityname || "").replace(/\s+(is due|має бути здано|срок сдачи)$/i, "");
      const byModule = MOODLE_MODULE_TYPE[e.modulename];
      return {
        title: name,
        course: (e.course && (e.course.fullname || e.course.shortname)) || "",
        start: new Date(ts).toISOString().replace(/\.\d{3}Z$/, "Z"),
        type: byModule && byModule !== "homework" ? byModule : classify(name) !== "other" ? classify(name) : byModule || "other",
        source: "moodle",
        sourceId: "moodle:" + (e.id || name + ts),
        url: e.url || "",
      };
    });
  }

  // ---------- Google Classroom ----------

  /** courses.courseWork.list item -> event (dueDate/dueTime are UTC). */
  function classroomWorkToItem(w, courseName) {
    if (!w || !w.dueDate) return null;
    const { year, month, day } = w.dueDate;
    const t = w.dueTime || {};
    const hasTime = t.hours != null || t.minutes != null;
    const start = hasTime
      ? new Date(Date.UTC(year, month - 1, day, t.hours || 0, t.minutes || 0)).toISOString().replace(/\.\d{3}Z$/, "Z")
      : `${year}-${pad(month)}-${pad(day)}`;
    const typeByWork = { QUIZ: "test", ASSIGNMENT: "homework", SHORT_ANSWER_QUESTION: "homework", MULTIPLE_CHOICE_QUESTION: "test" };
    const c = classify(w.title || "");
    return {
      title: w.title || "Завдання", course: courseName || "", start,
      type: c !== "other" ? c : typeByWork[w.workType] || "homework",
      source: "classroom", sourceId: "gc:" + w.id, url: w.alternateLink || "",
      notes: (w.description || "").slice(0, 300),
    };
  }

  return {
    TYPES, findDates, extractFromText, moodleEventsToItems, classroomWorkToItem, classify, parseICS, parseIcsDate, makeEvent, mergeEvents, toMs,
    urgency, plan, weekLoad, toICS, GMAIL_QUERY,
    emailExtractionPrompt, syllabusExtractionPrompt, validateExtracted, isValidDate,
  };
});
