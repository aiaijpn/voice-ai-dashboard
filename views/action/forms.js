export const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[c]);

const dialog = document.querySelector("#dialog");
const input = (label, name, value, { type = "text", limit = 300, required = false } = {}) =>
  `<label>${esc(label)}<input type="${type}" name="${name}" value="${esc(value)}" maxlength="${limit}" ${required ? "required" : ""}></label>`;
const options = (items, current) => items.map(([value, label]) =>
  `<option value="${esc(value)}"${String(value) === String(current) ? " selected" : ""}>${esc(label)}</option>`).join("");
const select = (label, name, items, value) =>
  `<label>${esc(label)}<select name="${name}">${options(items, value)}</select></label>`;
const section = (label, name, value, limit, required = false) =>
  `<label>${esc(label)}<textarea name="${name}" maxlength="${limit}" ${required ? "required" : ""}>${esc(value)}</textarea></label>`;

function open(title, fields, handler, watcher) {
  dialog.innerHTML = `<form><h2>${esc(title)}</h2><fieldset>${fields}
    <p role="status" class="dialog-status"></p>
    <div class="controls"><button type="submit" class="primary">保存</button><button type="button" data-cancel>閉じる</button></div></fieldset></form>`;
  const form = dialog.querySelector("form");
  const fieldset = form.querySelector("fieldset");
  form.querySelector("[data-cancel]").onclick = () => dialog.close();
  watcher?.(form);
  form.onsubmit = async (event) => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(form));
    fieldset.disabled = true;
    try {
      await handler(fields);
      dialog.close();
    } catch (error) {
      form.querySelector("[role=status]").textContent = error.message || "保存できませんでした。";
    } finally { fieldset.disabled = false; }
  };
  dialog.showModal();
}

export function projectForm(project, handler) {
  open(project ? "案件を編集" : "案件を追加", input("案件名", "name", project?.name, { required: true, limit: 80 }), handler);
}

export const projectTurns = {
  self: "栄一の手番",
  other: "相手待ち",
  active: "進行中",
};

export function projectStatusForm(project, handler) {
  const turns = [["", "未設定（待ちの記録がなければ栄一が多忙）"], ...Object.entries(projectTurns)];
  open(project.name + "の状況を更新",
    select("いまの状況", "turn", turns, project.status?.turn ?? "")
    + section("理由（何が止まっているか・何の返事を待っているか）", "reason", project.status?.reason, 160),
    ({ turn, reason }) => {
      reason = reason.trim();
      if ((turn === "self" || turn === "other") && !reason) {
        throw new Error("止まっている理由を入力してください。");
      }
      return handler(turn ? { turn, reason } : null);
    });
}

const waits = [["", "なし"], ["reply", "返事待ち"], ["payment", "入金待ち"]];
const stepOptions = (steps) => [...steps.map((step, index) => [index, step]), [steps.length, "すべて完了"]];
const parseSteps = (text) => text.split("\n").map((line) => line.trim()).filter(Boolean);

export function taskForm(task, handler) {
  const currentSteps = task?.steps || ["準備", "実行", "結果確認"];
  const fields = input("施策名", "title", task?.title, { required: true, limit: 100 })
    + section("工程（１行に１つ、最大８つ）", "steps", currentSteps.join("\n"), 199, true)
    + select("現在の工程", "stage", stepOptions(currentSteps), task?.stage || 0)
    + input("次の一手", "next", task?.next)
    + input("次に動く日", "date", task?.date, { type: "date" })
    + select("待ちの状態", "wait", waits, task?.wait);
  open(task ? "施策を編集" : "施策を追加", fields, (data) => {
    const steps = parseSteps(data.steps);
    if (!steps.length || steps.length > 8 || steps.some((item) => item.length > 24)) {
      throw new Error("工程を１〜８件、１件24文字以内で入力してください。");
    }
    return handler({ ...data, title: data.title.trim(), next: data.next.trim(), steps, stage: Number(data.stage) });
  }, (form) => {
    form.elements.steps.addEventListener("input", () => {
      const stage = form.elements.stage;
      const steps = parseSteps(form.elements.steps.value);
      stage.innerHTML = options(stepOptions(steps), Math.min(Number(stage.value), steps.length));
    });
  });
}

export function resultForm(task, handler) {
  open("行動結果を記録", section("実行結果", "result", "", 1000, true)
    + select("結果後の工程", "stage", stepOptions(task.steps), task.stage)
    + input("次の一手", "next", "")
    + input("次に動く日", "date", "", { type: "date" })
    + select("待ちの状態", "wait", waits, ""), (data) =>
    handler({ ...data, result: data.result.trim(), next: data.next.trim(), stage: Number(data.stage) }));
}

export function recordForm(date, handler) {
  open("関連記録を追加",
    input("日付", "date", date, { type: "date", required: true })
    + input("タイトル", "title", "", { limit: 120, required: true })
    + input("URL", "url", "", { type: "url", limit: 2000, required: true })
    + section("概要", "summary", "", 400), handler);
}
