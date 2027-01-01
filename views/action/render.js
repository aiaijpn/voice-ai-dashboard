import { esc } from "./forms.js";

export function steps(task) {
  return `<ol class="steps" aria-label="工程">${task.steps.map((name, index) => {
    const done = index < task.stage;
    const current = index === task.stage;
    return `<li${done ? ' class="done"' : current ? ' aria-current="step"' : ""}>
      <i aria-hidden="true">${done ? "✓" : current ? "•" : ""}</i>${esc(name)}
      ${done ? '<span class="sr-only"> 完了</span>' : ""}</li>`;
  }).join("")}</ol>`;
}

function waitLabel(wait) {
  return { reply: "返事待ち", payment: "入金待ち" }[wait] || "";
}

function meta(task, day) {
  const last = task.history.at(-1);
  const date = task.date === day ? "今日" : task.date ? task.date.slice(5).replace("-", "/") : "";
  return `<div class="row card-footer"><span>${esc([date, waitLabel(task.wait)].filter(Boolean).join(" · "))}</span>
    <span>${last ? esc(last.date.slice(5).replace("-", "/") + " " + last.text.slice(0, 56)) : ""}</span></div>`;
}

export function overview(board, day, order) {
  const projectIds = order || board.projects.map(({ id }) => id);
  const cards = projectIds.map((id, index) => {
    const project = board.projects.find((entry) => entry.id === id);
    const task = project.tasks.find((entry) => entry.id === project.featured) || project.tasks[0];
    const focus = board.focus === id;
    return `<article class="card${focus ? " focus" : ""}" data-project="${id}">
      <a href="?project=${id}"><div class="row"><h2>${esc(project.name)}</h2><span>${focus ? "今週の重点" : "›"}</span></div>
      ${task ? `<p class="small">${esc(task.title)}</p>${steps(task)}${meta(task, day)}` : '<p class="small">課題を追加する</p>'}</a>
      ${order ? `<div class="controls">
      <button data-grab="${id}" aria-label="長押しして移動">☰</button>
      <button data-move="${id}" data-offset="-1"${index === 0 ? " disabled" : ""}>上へ</button>
      <button data-move="${id}" data-offset="1"${index === projectIds.length - 1 ? " disabled" : ""}>下へ</button>
      </div>` : ""}</article>`;
  }).join("");
  const tasks = board.projects.flatMap((project) => project.tasks);
  return `<div class="toolbar"><h1>進行中の案件</h1><span class="small">${board.projects.length}件</span></div>
    <div class="controls">
    ${order ? '<button data-op="save-order" class="primary">完了</button><button data-op="cancel-order">取消</button>'
      : '<button data-op="new-project">案件を追加</button>' + (board.projects.length > 1 ? '<button data-op="order">並べ替え</button>' : "")}
    </div>${cards || '<section class="card"><p>案件を追加して、課題と工程を登録します。</p><label>初期データから始める<input type="file" data-seed accept=".json,application/json"></label></section>'}
    <div class="row summary"><span>返事待ち ${tasks.filter((item) => item.wait === "reply").length}件</span>
    <span>入金待ち ${tasks.filter((item) => item.wait === "payment").length}件</span></div>`;
}

export function projectView(project, board, day) {
  const cards = project.tasks.map((task) => {
    const chosen = board.today?.date === day && board.today.project === project.id && board.today.task === task.id;
    const logs = task.history.slice().reverse().map((row) =>
      `<p><time>${esc(row.date)}</time>　${esc(row.text)}</p>`).join("");
    return `<article class="card">
      <div class="row"><h2>${esc(task.title)}</h2><span>${chosen ? (board.today.done ? "今日の一手・実行済み" : "今日の一手") : ""}</span></div>
      ${steps(task)}
      <p>${esc(task.next || "次の一手は未登録")}</p>${meta(task, day)}
      <div class="controls">
      <button data-op="edit-task" data-task="${task.id}">編集</button>
      <button data-op="choose" data-task="${task.id}" ${!task.next || chosen || task.stage === task.steps.length ? "disabled" : ""}>今日に選ぶ</button>
      <button data-op="result" data-task="${task.id}">結果を記録</button>
      ${project.featured !== task.id ? `<button data-op="feature" data-task="${task.id}">トップに表示</button>` : ""}
      </div>
      ${logs ? `<details><summary>実行履歴</summary>${logs}</details>` : ""}
    </article>`;
  }).join("");
  const records = project.records.slice().sort((a, b) => b.date.localeCompare(a.date)).map((record) =>
    `<article class="record"><time>${esc(record.date)}</time>　<a href="${esc(record.url)}">${esc(record.title)}</a>
      ${record.summary ? `<p class="small">${esc(record.summary)}</p>` : ""}</article>`).join("");
  return `<p><a href="/operator/action/">‹ 案件一覧</a></p>
    <div class="toolbar"><h1>${esc(project.name)}</h1><span class="small">${project.tasks.length}課題</span></div>
    <div class="controls"><button data-op="edit-project">案件名を編集</button>
    <button data-op="focus">${board.focus === project.id ? "今週の重点を解除" : "今週の重点にする"}</button>
    <button data-op="new-task">課題を追加</button></div>${cards}
    <section class="card"><div class="row"><h2>関連記録</h2><button data-op="record">追加</button></div>
    ${records || '<p class="small">チャット・Notion・資料のリンクを登録できます。</p>'}</section>`;
}
