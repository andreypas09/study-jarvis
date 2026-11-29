const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../app/core.js");

const MOODLE_ICS = [
  "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Moodle//EN",
  "BEGIN:VEVENT", "UID:1234@moodle.example", "SUMMARY:Лабораторна робота 3 здається",
  "DESCRIPTION:Звіт у PDF\\, до 23:59", "CATEGORIES:Бази даних",
  "DTSTART:20261203T215900Z", "DTEND:20261203T215900Z", "END:VEVENT",
  "BEGIN:VEVENT", "UID:99@moodle.example", "SUMMARY:Модульна контрольна робота",
  " 1", "DTSTART;VALUE=DATE:20261210", "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

test("parses Moodle iCal export incl. folded lines and all-day dates", () => {
  const ev = C.parseICS(MOODLE_ICS, "moodle");
  assert.equal(ev.length, 2);
  assert.equal(ev[0].type, "lab");
  assert.equal(ev[0].course, "Бази даних");
  assert.equal(ev[0].notes, "Звіт у PDF, до 23:59");
  assert.equal(ev[0].start, "2026-12-03T21:59:00Z");
  assert.equal(ev[1].title, "Модульна контрольна робота1");
  assert.equal(ev[1].allDay, true);
  assert.equal(ev[1].type, "test");
});

test("classifies in Ukrainian, Russian and English", () => {
  assert.equal(C.classify("Екзамен з матаналізу"), "exam");
  assert.equal(C.classify("Контрольная работа №2"), "test");
  assert.equal(C.classify("Homework 4: assignment"), "homework");
  assert.equal(C.classify("Курсовий проєкт"), "project");
  assert.equal(C.classify("Щось інше"), "other");
});

test("merge dedupes the same item from two sources and keeps done flag", () => {
  const a = C.mergeEvents([], [{ title: "ДЗ 5", course: "ОС", start: "2026-12-01", source: "gmail" }]);
  a.events[0].done = true;
  const b = C.mergeEvents(a.events, [{ title: "дз 5!", course: "ос", start: "2026-12-01T20:00", source: "syllabus" }]);
  assert.equal(b.events.length, 1);
  assert.equal(b.updated, 1);
  assert.equal(b.events[0].done, true);
});

test("merge updates an item whose date moved (same sourceId)", () => {
  const a = C.mergeEvents([], C.parseICS(MOODLE_ICS, "moodle"));
  const moved = MOODLE_ICS.replace("20261203T215900Z", "20261205T215900Z");
  const b = C.mergeEvents(a.events, C.parseICS(moved, "moodle"));
  assert.equal(b.events.length, 2);
  assert.ok(b.events.some((e) => e.start.startsWith("2026-12-05")));
});

test("merge drops items with invalid dates", () => {
  const r = C.mergeEvents([], [{ title: "x", start: "next tuesday" }, { title: "y", start: "2026-13-45" }]);
  assert.equal(r.events.length, 0);
});

test("planner ranks an exam in 5 days above homework in 4 days, ignores done", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const ev = C.mergeEvents([], [
    { title: "Екзамен", start: "2026-12-04", type: "exam" },
    { title: "ДЗ", start: "2026-12-03", type: "homework" },
    { title: "Old", start: "2026-11-01", type: "homework" },
  ]).events;
  const p = C.plan(ev, now, 5);
  assert.deepEqual(p.map((e) => e.title), ["Екзамен", "ДЗ"]);
});

test("export produces valid iCal with reminders", () => {
  const ev = C.parseICS(MOODLE_ICS, "moodle");
  const ics = C.toICS(ev);
  assert.match(ics, /^BEGIN:VCALENDAR/);
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 2);
  assert.match(ics, /TRIGGER:-PT1440M/);
  assert.match(ics, /DTSTART;VALUE=DATE:20261210/);
  // round trip
  assert.equal(C.parseICS(ics, "x").length, 2);
});

test("LLM output validation rejects invented or malformed items", () => {
  const ans = { items: [
    { title: "МКР-1", start: "2026-12-08", type: "test", evidence: "МКР-1 — 8 грудня" },
    { title: "", start: "2026-12-08" },
    { title: "No date", start: "TBD" },
    { title: "Weird year", start: "1999-01-01" },
    { title: "<img src=x>", start: "2026-12-09T10:00", type: "hack", url: "javascript:alert(1)" },
  ] };
  const v = C.validateExtracted(ans, "syllabus");
  assert.equal(v.length, 2);
  assert.equal(v[1].type, "other");
  assert.equal(v[1].url, "");
  assert.match(v[0].notes, /8 грудня/);
});

test("offline syllabus parser finds assessments in Ukrainian text", () => {
  const syl = `Робоча програма. Лекція 1 — 2 вересня.
МКР-1: 21 жовтня 2026 о 10:25
Лабораторна робота №3 здається до 03.11.2026
Залік — 22.12
Екзамен 15 січня
Consultation 5 Dec`;
  const r = C.extractFromText(syl, "2026-11-29", "Алгоритми");
  const byType = Object.fromEntries(r.items.map((i) => [i.type, i]));
  assert.equal(byType.test.start, "2026-10-21T10:25");
  assert.equal(byType.lab.start, "2026-11-03");
  assert.equal(byType.exam && r.items.filter((i) => i.type === "exam").map((i) => i.start).sort().join(","), "2026-12-22,2027-01-15");
  assert.ok(!r.items.some((i) => /Лекція/.test(i.title)));
  assert.equal(byType.lab.title, "Лабораторна робота №3");
  assert.equal(byType.test.title, "МКР-1");
  assert.equal(C.validateExtracted(r, "syllabus").length, 4);
});

test("Moodle web-service events map to typed items", () => {
  const items = C.moodleEventsToItems({ events: [
    { id: 7, name: "Лаба 2 is due", modulename: "assign", timesort: 1796000000, course: { fullname: "ОС" }, url: "https://moodle.example/mod/assign/view.php?id=1" },
    { id: 8, name: "Тест 3", modulename: "quiz", timesort: 1796100000, course: { fullname: "БД" } },
  ] });
  assert.equal(items.length, 2);
  assert.equal(items[0].type, "lab");
  assert.equal(items[0].title, "Лаба 2");
  assert.equal(items[1].type, "test");
  assert.equal(C.mergeEvents([], items).events.length, 2);
});

test("Classroom coursework with UTC due time", () => {
  const it = C.classroomWorkToItem({ id: "1", title: "Есе", workType: "ASSIGNMENT", dueDate: { year: 2026, month: 12, day: 3 }, dueTime: { hours: 21, minutes: 59 }, alternateLink: "https://classroom.google.com/c/x" }, "Філософія");
  assert.equal(it.start, "2026-12-03T21:59:00Z");
  assert.equal(it.type, "project");
  assert.equal(C.classroomWorkToItem({ title: "no due" }), null);
});
