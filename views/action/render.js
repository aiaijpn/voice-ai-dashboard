import { esc, projectTurns } from "./forms.js";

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

function featuredTask(project) {
  return project.tasks.find((task) => task.id === project.featured) || project.tasks[0];
}

function projectStatus(project, task) {
  const wait = waitLabel(task?.wait);
  const { turn, reason } = project.status ?? (wait
    ? { turn: "other", reason: task.title + "： " + wait }
    : { turn: "busy", reason: "理由未登録 · コウメイ君のサポート不足" });
  return `<div class="project-status" data-turn="${esc(turn)}">
    <strong>${esc(projectTurns[turn] || "栄一が多忙（仮）")}</strong>
    ${reason ? `<p>${esc(reason)}</p>` : ""}</div>`;
}

function statusButton(project) {
  return `<button class="status-button" data-op="project-status" data-target-project="${esc(project.id)}"
    aria-label="${esc(project.name)}の状況を更新">状況を更新</button>`;
}

function shortDate(value) {
  return value.slice(5).replace("-", "/");
}

function latestAction(tasks) {
  return tasks.flatMap((task) => task.history).reduce((latest, entry) =>
    !latest || entry.date >= latest.date ? entry : latest, null);
}

function actionMeta(last, day) {
  if (!last) return '<div class="card-footer small">行動記録なし</div>';
  const elapsed = (Date.parse(day) - Date.parse(last.date)) / 86400000;
  const age = elapsed === 0 ? "今日" : elapsed > 0 ? `${elapsed}日経過` : "";
  return `<div class="card-footer">
    <div class="row"><span>最終行動 <time datetime="${esc(last.date)}">${esc(shortDate(last.date))}</time></span>
    ${age ? `<strong class="elapsed">${age}</strong>` : ""}</div>
    <p class="small">${esc(last.text)}</p></div>`;
}

function nextDate(task, day) {
  const date = task.date === day ? "今日" : task.date ? shortDate(task.date) : "";
  const details = [date ? `次に動く日 ${date}` : "", waitLabel(task.wait)].filter(Boolean).join(" · ");
  return details ? `<p class="small next-date">${esc(details)}</p>` : "";
}

function eiichiCard(board) {
  const entries = board.projects.flatMap((project) => {
    if (project.status?.turn !== "self") return [];
    const task = featuredTask(project);
    if (!task?.next || task.wait || task.stage >= task.steps.length) return [];
    return [`<li><a href="?project=${encodeURIComponent(project.id)}#task-${encodeURIComponent(task.id)}">
      <span class="small">${esc(project.name)}</span><strong>${esc(task.next)}</strong></a></li>`];
  });
  return `<section class="card eiichi-card" aria-labelledby="eiichi-card-title">
    <div class="row"><h2 id="eiichi-card-title">栄一</h2><span>今日の栄一対応 ${esc(board.dueCount ?? 0)}件</span></div>
    ${entries.length ? `<ul>${entries.join("")}</ul>` : '<p class="small">登録済みの項目に、いま栄一が動くことはありません。</p>'}
  </section>`;
}

export function overview(board, day, order) {
  const projectIds = order || board.projects.map(({ id }) => id);
  const cards = projectIds.map((id, index) => {
    const project = board.projects.find((entry) => entry.id === id);
    const task = featuredTask(project);
    const focus = board.focus === id;
    return `<article class="card${focus ? " focus" : ""}" data-project="${id}">
      <a href="?project=${id}"><div class="row"><h2>${esc(project.name)}</h2><span>${focus ? "今週の重点" : "›"}</span></div>
      ${projectStatus(project, task)}
      ${task ? `<p class="small">${esc(task.title)}</p>${steps(task)}${actionMeta(latestAction(project.tasks), day)}${nextDate(task, day)}` : '<p class="small">施策を追加する</p>'}</a>
      ${!order ? statusButton(project) : ""}
      ${order ? `<div class="controls">
      <button data-grab="${id}" aria-label="長押しして移動">☰</button>
      <button data-move="${id}" data-offset="-1"${index === 0 ? " disabled" : ""}>上へ</button>
      <button data-move="${id}" data-offset="1"${index === projectIds.length - 1 ? " disabled" : ""}>下へ</button>
      </div>` : ""}</article>`;
  }).join("");
  const tasks = board.projects.flatMap((project) => project.tasks);
  return `${order ? "" : eiichiCard(board)}<div class="toolbar"><h1>進行中の案件</h1><span class="small">${board.projects.length}件</span></div>
    <div class="controls">
    ${order ? '<button data-op="save-order" class="primary">完了</button><button data-op="cancel-order">取消</button>'
      : '<button data-op="new-project">案件を追加</button>' + (board.projects.length > 1 ? '<button data-op="order">並べ替え</button>' : "")}
    </div>${cards || '<section class="card"><p>案件を追加して、施策と工程を登録します。</p><label>初期データから始める<input type="file" data-seed accept=".json,application/json"></label></section>'}
    <div class="row summary"><span>返事待ち ${tasks.filter((item) => item.wait === "reply").length}件</span>
    <span>入金待ち ${tasks.filter((item) => item.wait === "payment").length}件</span></div>`;
}

export function projectView(project, board, day) {
  const cards = project.tasks.map((task) => {
    const chosen = board.today?.date === day && board.today.project === project.id && board.today.task === task.id;
    const logs = task.history.slice().reverse().map((row) =>
      `<p><time>${esc(row.date)}</time>　${esc(row.text)}</p>`).join("");
    return `<article class="card initiative" id="task-${encodeURIComponent(task.id)}">
      <div class="row"><h3>${esc(task.title)}</h3><span>${chosen ? (board.today.done ? "今日の一手・実行済み" : "今日の一手") : ""}</span></div>
      ${steps(task)}
      <p class="initiative-next"><span>次の一手</span> ${esc(task.next || "未登録")}</p>
      ${actionMeta(latestAction([task]), day)}${nextDate(task, day)}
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
  return `<p><a href="./">案件一覧に戻る</a></p>
    <h1>${esc(project.name)}</h1>
    ${projectStatus(project, featuredTask(project))}
    <div class="controls">${statusButton(project)}<button data-op="edit-project">案件名を編集</button>
    <button data-op="focus">${board.focus === project.id ? "今週の重点を解除" : "今週の重点にする"}</button>
    </div>
    <section aria-labelledby="initiatives-heading">
      <div class="toolbar initiative-heading"><h2 id="initiatives-heading">栄一の施策 <span class="small">${project.tasks.length}件</span></h2>
      <button data-op="new-task">施策を追加</button></div>
      ${cards || '<p class="card small">施策を追加すると、ここにカードが並びます。</p>'}
    </section>
    <section class="card"><div class="row"><h2>関連記録</h2><button data-op="record">追加</button></div>
    ${records || '<p class="small">チャット・Notion・資料のリンクを登録できます。</p>'}</section>`;
}
