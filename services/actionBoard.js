"use strict";

const blankBoard = () => ({ revision: 0, projects: [], today: null, focus: "" });
const string = (value, limit = 300) => typeof value === "string" && value.length <= limit;
const id = (value) => typeof value === "string" && /^[\w-]{1,64}$/.test(value);
const day = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const list = (items, limit, check) => Array.isArray(items) && items.length <= limit && items.every(check);
const unique = (items) => new Set(items.map((item) => item.id)).size === items.length;
const required = (value, limit) => string(value, limit) && value.trim().length > 0;
const validUrl = (value) => {
  if (!string(value, 2000)) return false;
  try { return ["https:", "http:"].includes(new URL(value).protocol); }
  catch { return false; }
};
const record = (row) => row && required(row.title, 120) && validUrl(row.url)
  && day(row.date) && string(row.summary, 400);
const result = (row) => row && day(row.date) && required(row.text, 1000);
const task = (row) => row && id(row.id) && required(row.title, 100)
  && list(row.steps, 8, (step) => required(step, 24)) && row.steps.length > 0
  && Number.isInteger(row.stage) && row.stage >= 0 && row.stage <= row.steps.length
  && string(row.next, 300) && (row.date === "" || day(row.date))
  && ["", "reply", "payment"].includes(row.wait) && list(row.history, 250, result);
const projectStatus = (value) => value === undefined || (value
  && ["self", "other", "active"].includes(value.turn) && string(value.reason, 160));

function dueDates(board) {
  return board.projects.flatMap((project) => {
    if (project.status?.turn === "other") return [];
    const featured = project.tasks.find(({ id }) => id === project.featured) ?? project.tasks[0];
    const dates = project.tasks.flatMap((task) => {
      if (task.wait || task.stage >= task.steps.length) return [];
      if (task.date) return [Number(task.date.replaceAll("-", ""))];
      if (task === featured && task.next && project.status?.turn === "self") return [1];
      return [];
    });
    return dates.length ? [Math.min(...dates)] : [];
  });
}

function dueCount(board, date = new Date()) {
  const japanDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo", dateStyle: "short" }).format(date);
  const today = Number(japanDay.replaceAll("-", ""));
  return dueDates(board).filter((due) => due <= today).length;
}

const project = (row) => row && id(row.id) && required(row.name, 80) && projectStatus(row.status)
  && list(row.tasks, 50, task) && unique(row.tasks)
  && (row.featured === "" || row.tasks.some((item) => item.id === row.featured))
  && list(row.records, 100, record);

function validBoard(board) {
  if (!board || !Number.isSafeInteger(board.revision) || board.revision < 0
    || !list(board.projects, 40, project) || !unique(board.projects)
    || !(board.focus === "" || board.projects.some((item) => item.id === board.focus))) return false;
  const today = board.today;
  return (today === null || (day(today.date) && id(today.project) && id(today.task)
    && string(today.action, 300) && typeof today.done === "boolean"
    && board.projects.some((item) => item.id === today.project && item.tasks.some((issue) => issue.id === today.task))))
    && JSON.stringify(board).length <= 250000;
}

module.exports = { blankBoard, validBoard, dueDates, dueCount };
