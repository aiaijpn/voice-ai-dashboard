import { esc, projectForm, projectStatusForm, taskForm, resultForm, recordForm } from "./forms.js";
import { overview, projectView } from "./render.js";

const content = document.querySelector("#content");
const status = document.querySelector("#status");
const todayBar = document.querySelector("#today");
const projectId = new URL(location.href).searchParams.get("project");
const day = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo", dateStyle: "short" }).format();
const projectById = (state, id = projectId) => state.projects.find((item) => item.id === id);
const taskById = (state, id) => projectById(state).tasks.find((item) => item.id === id);

let board;
let order = null;
let saving = false;
let drag = null;

function showStatus(message = "", error = false) {
  status.textContent = message;
  status.classList.toggle("error", error);
}

function render() {
  const project = projectById(board);
  content.innerHTML = project ? projectView(project, board, day()) : overview(board, day(), order);
  const picked = board.today?.date === day() ? board.today : null;
  const pickedProject = picked && projectById(board, picked.project);
  todayBar.innerHTML = `<div class="row"><strong>今日の一手</strong>${
    pickedProject ? `<a href="?project=${pickedProject.id}">${esc(picked.done ? "✓ " : "")}${esc(picked.action)}</a>`
      : '<span class="small">未決定</span>'
  }</div>`;
}

async function api(options) {
  const response = await fetch("state", options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "台帳を読み込めません。");
  return data;
}

async function commit(change) {
  if (saving) throw new Error("保存中です。");
  saving = true;
  try {
    const draft = structuredClone(board);
    change(draft);
    board = await api({
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft),
    });
    showStatus("保存しました。");
    render();
  } finally { saving = false; }
}

const withProject = (change) => commit((draft) => change(projectById(draft), draft));
const withTask = (id, change) => commit((draft) => change(taskById(draft, id), draft));
const actions = {
  "new-project": () => projectForm(null, ({ name }) => commit((draft) => {
    draft.projects.push({ id: crypto.randomUUID(), name: name.trim(), featured: "", tasks: [], records: [] });
  })),
  "edit-project": () => projectForm(projectById(board), ({ name }) => withProject((project) => { project.name = name.trim(); })),
  "project-status": (id) => projectStatusForm(projectById(board, id), (value) => commit((draft) => {
    const project = projectById(draft, id);
    if (value) project.status = value;
    else delete project.status;
  })),
  "new-task": () => taskForm(null, (values) => withProject((project) => {
    const task = { ...values, id: crypto.randomUUID(), history: [] };
    project.tasks.push(task);
    if (!project.featured) project.featured = task.id;
  })),
  "edit-task": (id) => taskForm(taskById(board, id), (values) => withTask(id, (task) => Object.assign(task, values))),
  choose: (id) => withTask(id, (task, draft) => {
    draft.today = { date: day(), project: projectId, task: task.id, action: task.next, done: false };
  }),
  result: (id) => resultForm(taskById(board, id), (values) => withTask(id, (task, draft) => {
    const { result, ...changes } = values;
    if (!result) throw new Error("実行結果を入力してください。");
    task.history.push({ date: day(), text: result });
    Object.assign(task, changes);
    if (draft.today?.date === day() && draft.today.project === projectId && draft.today.task === id) {
      draft.today.done = true;
    }
  })),
  feature: (id) => withProject((project) => { project.featured = id; }),
  focus: () => withProject((project, draft) => { draft.focus = draft.focus === project.id ? "" : project.id; }),
  record: () => recordForm(day(), (values) => withProject((project) => project.records.push(values))),
  order: () => { order = board.projects.map(({ id }) => id); render(); },
  "cancel-order": () => { order = null; render(); },
  "save-order": async () => {
    await commit((draft) => { draft.projects = order.map((id) => projectById(draft, id)); });
    order = null;
    render();
  },
};

content.addEventListener("change", async (event) => {
  if (!event.target.matches("[data-seed]") || board?.projects.length || saving) return;
  const file = event.target.files[0];
  if (!file) return;
  try {
    if (file.size > 250000) throw new Error("初期データのサイズを確認してください。");
    const seed = JSON.parse(await file.text());
    if (!Array.isArray(seed.projects) || !seed.projects.length) throw new Error("案件のある初期データを選んでください。");
    await commit((draft) => {
      draft.projects = seed.projects;
      draft.focus = seed.focus ?? "";
      draft.today = seed.today ?? null;
    });
  } catch (error) { showStatus(error.message, true); }
  finally { event.target.value = ""; }
});

function move(id, to) {
  const from = order.indexOf(id);
  if (from < 0 || to < 0 || to >= order.length || from === to) return;
  order.splice(from, 1);
  order.splice(to, 0, id);
}

content.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button || !board || saving) return;
  try {
    if (button.dataset.move && order) {
      const id = button.dataset.move;
      move(id, order.indexOf(id) + Number(button.dataset.offset));
      render();
      content.querySelector(`[data-grab="${id}"]`)?.focus();
    } else if (actions[button.dataset.op]) {
      await actions[button.dataset.op](button.dataset.targetProject ?? button.dataset.task);
    }
  } catch (error) { showStatus(error.message, true); }
});

content.addEventListener("pointerdown", (event) => {
  const handle = event.target.closest("[data-grab]");
  if (!handle || !order || !event.isPrimary || event.button !== 0) return;
  const card = handle.closest("[data-project]");
  drag = { id: handle.dataset.grab, pointer: event.pointerId, card };
  card.dataset.dragging = "";
  handle.setPointerCapture(event.pointerId);
});

content.addEventListener("pointermove", (event) => {
  if (!drag || drag.pointer !== event.pointerId) return;
  const target = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-project]");
  if (!target || target === drag.card) return;
  const from = order.indexOf(drag.id);
  const to = order.indexOf(target.dataset.project);
  if (to < 0) return;
  move(drag.id, to);
  if (from < to) target.after(drag.card);
  else target.before(drag.card);
  drag.card.querySelector("[data-grab]").setPointerCapture(event.pointerId);
});

function finishDrag(event) {
  if (!drag || drag.pointer !== event.pointerId) return;
  drag = null;
  render();
}
content.addEventListener("pointerup", finishDrag);
content.addEventListener("pointercancel", finishDrag);

try {
  board = await api();
  showStatus(projectId && !projectById(board) ? "指定の案件がありません。" : "");
  render();
  if (location.hash.startsWith("#task-")) {
    document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }
} catch (error) { showStatus(error.message, true); }
