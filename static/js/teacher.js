// Panel docente: clases, seguimiento de estudiantes, tareas y editor de retos propios.
const TeacherPanel = (() => {
  const STATUS = {
    en_riesgo: { label: "En riesgo", chip: "chip-danger" },
    destacado: { label: "Destacado", chip: "chip-success" },
    avanzando: { label: "Avanzando", chip: "chip-primary" },
    sin_actividad: { label: "Sin actividad", chip: "chip-muted" }
  };
  const TEST_TYPES = {
    stdout_equals: { label: "La salida es exactamente…", field: "Texto esperado" },
    stdout_contains: { label: "La salida contiene…", field: "Texto que debe aparecer" },
    stdout_regex: { label: "La salida cumple el patrón…", field: "Patrón (expresión regular)" },
    code_regex: { label: "El código contiene…", field: "Patrón (expresión regular), por ejemplo \\bfor\\b" },
    rows_equal: { label: "La consulta devuelve las filas…", field: 'Filas en JSON, por ejemplo [[1,"Ana"],[2,"Luis"]]' }
  };
  const LIVE_POLL_MS = 5000;

  let app = null;
  let classes = [];
  let classId = null; // null = datos de ejemplo
  let overview = null;
  let tab = "overview";
  let wired = false;
  let editingId = null;
  let liveTimer = null;

  const $ = (id) => document.getElementById(id);
  const esc = (s) => app.escapeHtml(s == null ? "" : String(s));
  const num = (v) => (v == null ? "–" : v);

  function ago(iso) {
    if (!iso) return "Sin actividad";
    const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    if (mins < 1) return "Ahora mismo";
    if (mins < 60) return `Hace ${mins} min`;
    const hours = Math.round(mins / 60);
    if (hours < 48) return `Hace ${hours} h`;
    return `Hace ${Math.round(hours / 24)} días`;
  }

  function dueLabel(iso) {
    if (!iso) return "Sin fecha";
    return new Date(iso).toLocaleDateString("es", { day: "numeric", month: "short", year: "numeric" });
  }

  const statusChip = (status) => {
    const s = STATUS[status] || STATUS.avanzando;
    return `<span class="chip ${s.chip}">${esc(s.label)}</span>`;
  };

  const langName = (id) => app.languageInfo(id).name;

  async function guard(fn) {
    try {
      return await fn();
    } catch (e) {
      app.showToast(e.message || "No se pudo completar la acción");
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Carga y estructura
  // ---------------------------------------------------------------------------
  async function open(appInstance) {
    app = appInstance;
    wire();
    await loadClasses();
    await loadOverview();
    if (tab === "tasks") loadTasks();
    if (tab === "exercises") loadExercises();
  }

  async function loadClasses(selectId) {
    const data = await guard(() => app.api("/api/teacher/classrooms"));
    if (!data) return;
    classes = data.classrooms;
    const select = $("tp-class-select");
    select.innerHTML = "";
    classes.forEach((c) => {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = c.name + (c.archived ? " (archivada)" : "");
      select.appendChild(opt);
    });
    select.hidden = classes.length === 0;
    const wanted = selectId || classId;
    const found = classes.find((c) => c.id === wanted) || classes.find((c) => !c.archived) || classes[0];
    classId = found ? found.id : null;
    if (found) select.value = String(found.id);
  }

  async function loadOverview() {
    const url = classId ? `/api/teacher/classrooms/${classId}/overview` : "/api/teacher/demo";
    overview = await guard(() => app.api(url));
    if (!overview) return;
    $("dashboard-demo-note").hidden = !overview.demo;
    renderClassbar();
    renderOverview();
    renderStudents();
  }

  function renderClassbar() {
    const room = classes.find((c) => c.id === classId);
    $("tp-classbar").hidden = !room;
    if (!room) return;
    $("tp-join-code").textContent = room.join_code;
    $("tp-archive-class").textContent = room.archived ? "Restaurar clase" : "Archivar clase";
    $("tp-export-students").href = `/api/teacher/classrooms/${room.id}/export.csv?kind=students`;
    $("tp-export-attempts").href = `/api/teacher/classrooms/${room.id}/export.csv?kind=attempts`;
  }

  function selectTab(name, focus) {
    tab = name;
    document.querySelectorAll("#screen-p6 .tab").forEach((btn) => {
      const on = btn.dataset.tab === name;
      btn.setAttribute("aria-selected", String(on));
      btn.tabIndex = on ? 0 : -1;
      if (on && focus) btn.focus();
    });
    document.querySelectorAll("#screen-p6 .tab-panel").forEach((p) => {
      p.hidden = p.id !== `tp-panel-${name}`;
    });
    if (name === "tasks") loadTasks();
    if (name === "exercises") loadExercises();
  }

  // ---------------------------------------------------------------------------
  // Resumen
  // ---------------------------------------------------------------------------
  function renderOverview() {
    const m = overview.metrics;
    $("metric-enrolled").textContent = num(m.students);
    $("metric-active").textContent = num(m.active_now);
    $("metric-average").textContent = num(m.average_points);
    $("metric-success").textContent = m.success_rate == null ? "–" : `${m.success_rate}%`;
    $("metric-completion").textContent = m.assignment_completion == null ? "–" : `${m.assignment_completion}%`;
    $("metric-alert").textContent = num(m.alerts);

    // Alertas
    const alerts = overview.alerts || [];
    $("tp-alerts-card").hidden = alerts.length === 0;
    const list = $("tp-alerts");
    list.innerHTML = "";
    alerts.forEach((a) => {
      const li = document.createElement("li");
      li.innerHTML = `<div><strong>${esc(a.name)}</strong><small>${esc(a.reasons.join(" · "))}</small></div>`;
      if (!overview.demo) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-secondary btn-sm";
        btn.textContent = "Ver y ayudar";
        btn.addEventListener("click", () => openStudent(a.student_id));
        li.appendChild(btn);
      }
      list.appendChild(li);
    });

    renderActivity(overview.activity || []);
    renderBars($("topic-heatmap"), Object.entries(overview.topic_errors || {}).map(([topic, value]) => ({
      label: app.topicLabel(topic), value, text: `${value} errores`
    })), "Sin errores registrados todavía.");
    renderBars($("tp-hardest"), (overview.hardest_exercises || []).map((h) => ({
      label: h.title, value: h.fail_rate, text: `${h.fail_rate}% de fallos · ${h.attempts} intentos`, suffix: "%"
    })), "Aún no hay suficientes intentos.", 100);
  }

  function renderBars(container, items, emptyText, fixedMax) {
    container.innerHTML = "";
    if (!items.length) {
      container.innerHTML = `<li class="empty-state">${esc(emptyText)}</li>`;
      return;
    }
    items.sort((a, b) => b.value - a.value);
    const max = fixedMax || Math.max(1, ...items.map((i) => i.value));
    items.forEach((item) => {
      const li = document.createElement("li");
      li.className = "bar-item";
      li.title = `${item.label}: ${item.text}`;
      li.innerHTML = `<span class="bar-label">${esc(item.label)}</span>
        <span class="bar-value">${Number(item.value) || 0}${item.suffix || ""}</span>
        <span class="bar-track" aria-hidden="true"><span class="bar-fill" style="width:0%"></span></span>`;
      container.appendChild(li);
      requestAnimationFrame(() => {
        li.querySelector(".bar-fill").style.width = `${Math.round((item.value / max) * 100)}%`;
      });
    });
  }

  function renderActivity(days) {
    const chart = $("tp-activity");
    const table = $("tp-activity-table");
    chart.innerHTML = "";
    table.innerHTML = "";
    const max = Math.max(1, ...days.map((d) => d.attempts));
    const total = days.reduce((a, d) => a + d.attempts, 0);
    chart.setAttribute("aria-label", `Actividad de los últimos 7 días: ${total} intentos en total`);
    days.forEach((d) => {
      const date = new Date(d.date + "T12:00:00");
      const name = date.toLocaleDateString("es", { weekday: "short" });
      const full = date.toLocaleDateString("es", { weekday: "long", day: "numeric", month: "long" });
      const col = document.createElement("div");
      col.className = "tp-day";
      col.title = `${full}: ${d.attempts} intentos, ${d.passed} correctos`;
      const height = Math.round((d.attempts / max) * 100);
      const passedPct = d.attempts ? Math.round((d.passed / d.attempts) * 100) : 0;
      col.innerHTML = `<span class="tp-day-count">${d.attempts}</span>
        <div class="tp-day-bar" style="height:${height}%"><span style="height:${passedPct}%"></span></div>
        <span>${esc(name)}</span>`;
      chart.appendChild(col);
      table.insertAdjacentHTML("beforeend", `<tr><td>${esc(full)}</td><td class="num">${d.attempts}</td><td class="num">${d.passed}</td></tr>`);
    });
  }

  // ---------------------------------------------------------------------------
  // Estudiantes
  // ---------------------------------------------------------------------------
  function renderStudents() {
    const body = $("dashboard-students-body");
    body.innerHTML = "";
    const rows = overview.students || [];
    if (!rows.length) {
      const msg = classId
        ? `Nadie se ha unido todavía. Comparte el código ${esc(classes.find((c) => c.id === classId).join_code)} con tus estudiantes.`
        : "Todavía no hay estudiantes.";
      body.innerHTML = `<tr><td colspan="7" class="empty-cell">${msg}</td></tr>`;
      return;
    }
    rows.forEach((s) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td><span class="student-cell"><span class="student-initials" aria-hidden="true">${esc(app.initials(s.name))}</span>
          <span>${esc(s.name)}${s.is_guest ? '<span class="cell-sub">Invitado</span>' : ""}</span></span></td>
        <td class="num">${s.solved_count}</td>
        <td class="num">${s.points}</td>
        <td class="num">${s.pass_rate == null ? "–" : s.pass_rate + "%"}</td>
        <td>${esc(ago(s.last_seen_at))}</td>
        <td>${statusChip(s.status)}${s.reasons.length ? `<span class="cell-sub">${esc(s.reasons[0])}</span>` : ""}</td>
        <td class="row-actions"></td>`;
      if (classId) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-secondary btn-sm";
        btn.textContent = "Ver detalle";
        btn.setAttribute("aria-label", `Ver detalle de ${s.name}`);
        btn.addEventListener("click", () => openStudent(s.id));
        tr.querySelector(".row-actions").appendChild(btn);
      }
      body.appendChild(tr);
    });
  }

  // ---- Detalle de un estudiante
  async function openStudent(studentId) {
    const dialog = $("student-dialog");
    const data = await guard(() => app.api(`/api/teacher/classrooms/${classId}/students/${studentId}`));
    if (!data) return;
    const s = data.student;
    $("sd-title").textContent = s.name;
    $("sd-sub").innerHTML = `${statusChip(s.status)}<span>Mascota: ${esc(app.capitalize(s.pet_stage))}</span><span>Emoción: ${esc(s.emotion)}</span><span>${esc(ago(s.last_seen_at))}</span>`;

    const errors = Object.entries(data.errors_by_topic || {}).sort((a, b) => b[1] - a[1]);
    const body = $("sd-body");
    body.innerHTML = `
      ${s.reasons.length ? `<div class="demo-note"><span>${esc(s.reasons.join(" · "))}</span></div>` : ""}
      <div class="sd-stats">
        <div class="sd-stat"><b>${s.points}</b><span>Puntos</span></div>
        <div class="sd-stat"><b>${s.solved_count}</b><span>Retos resueltos</span></div>
        <div class="sd-stat"><b>${s.attempts}</b><span>Intentos</span></div>
        <div class="sd-stat"><b>${s.pass_rate == null ? "–" : s.pass_rate + "%"}</b><span>Aciertos</span></div>
        <div class="sd-stat"><b>${data.profile.frustration_level}</b><span>Frustración (0-100)</span></div>
      </div>

      <section class="sd-section" aria-labelledby="sd-live-h">
        <div class="live-head"><h3 id="sd-live-h">Código en vivo</h3>
          <span class="cell-sub" id="sd-live-meta">Consultando…</span></div>
        <pre class="code-view" id="sd-live-code" tabindex="0">–</pre>
      </section>

      <section class="sd-section"><h3>Enviar mensaje o pista</h3>
        <form class="msg-form" id="sd-msg-form">
          <label class="sr-only" for="sd-msg-body">Mensaje</label>
          <textarea id="sd-msg-body" class="form-input" rows="2" maxlength="1000" placeholder="Ej.: Fíjate en el caso contrario, ¿qué pasa si la edad es menor a 18?"></textarea>
          <div class="row">
            <select id="sd-msg-kind" class="form-input" aria-label="Tipo de mensaje" style="width:auto">
              <option value="hint">Pista (la lee en voz alta)</option><option value="message">Mensaje</option></select>
            <button type="submit" class="btn btn-primary btn-sm">Enviar</button>
          </div>
        </form>
      </section>

      <section class="sd-section"><h3>Errores por tema</h3>
        <ul class="bar-list" id="sd-errors"></ul></section>

      <section class="sd-section"><h3>Tareas de esta clase</h3>
        <ul class="attempt-list" id="sd-tasks"></ul></section>

      <section class="sd-section"><h3>Pistas de Sócrates <span class="cell-sub" style="display:inline">(${data.hints ? data.hints.total : 0} en total)</span></h3>
        <ul class="attempt-list" id="sd-hints"></ul></section>

      <section class="sd-section"><h3>Últimos intentos</h3>
        <ul class="attempt-list" id="sd-attempts"></ul></section>

      <section class="sd-section"><button type="button" class="btn btn-ghost btn-sm" id="sd-remove">Quitar de la clase</button></section>`;

    renderBars($("sd-errors"), errors.map(([t, v]) => ({ label: app.topicLabel(t), value: v, text: `${v} errores` })), "Sin errores registrados.");

    const tasks = $("sd-tasks");
    if (!data.tasks.length) tasks.innerHTML = '<li class="empty-state">No hay tareas asignadas.</li>';
    data.tasks.forEach((t) => {
      const li = document.createElement("li");
      li.innerHTML = `<div class="attempt-row"><span>${esc(t.title)} <span class="cell-sub">${esc(langName(t.language))} · ${esc(dueLabel(t.due_at))}</span></span>
        <span class="chip ${t.solved ? "chip-success" : "chip-muted"}">${t.solved ? "Entregada" : "Pendiente"}</span></div>`;
      tasks.appendChild(li);
    });

    const hintList = $("sd-hints");
    const recentHints = (data.hints && data.hints.recent) || [];
    if (!recentHints.length) hintList.innerHTML = '<li class="empty-state">No ha pedido pistas.</li>';
    recentHints.forEach((h) => {
      const li = document.createElement("li");
      li.innerHTML = `<div class="attempt-row hint-row"><span><strong>${esc(h.title)}</strong>
        <span class="cell-sub">Pista ${h.level} · ${esc(ago(h.created_at))} · ${esc(h.provider.startsWith("fallback") ? "tutor local" : h.provider)}</span>
        ${h.question ? `<span class="cell-sub">Preguntó: «${esc(h.question)}»</span>` : ""}
        <span class="hint-text">${esc(h.hint)}</span></span></div>`;
      hintList.appendChild(li);
    });

    const attempts = $("sd-attempts");
    if (!data.attempts.length) attempts.innerHTML = '<li class="empty-state">Aún no ha intentado ningún reto.</li>';
    data.attempts.slice(0, 15).forEach((a) => {
      const li = document.createElement("li");
      li.innerHTML = `<div class="attempt-row"><span>${esc(a.title)} <span class="cell-sub">${esc(ago(a.created_at))}${a.error_type ? " · " + esc(a.error_type) : ""}</span></span>
        <span class="row-actions"><span class="chip ${a.passed ? "chip-success" : "chip-danger"}">${a.passed ? "Correcto" : "Fallido"} ${a.tests_total ? `${a.tests_passed}/${a.tests_total}` : ""}</span>
        <button type="button" class="btn btn-ghost btn-sm">Ver código</button></span></div>`;
      const btn = li.querySelector("button");
      btn.addEventListener("click", async () => {
        const existing = li.querySelector("pre");
        if (existing) { existing.remove(); btn.textContent = "Ver código"; return; }
        const res = await guard(() => app.api(`/api/teacher/classrooms/${classId}/students/${studentId}/attempts/${a.id}`));
        if (!res) return;
        const pre = document.createElement("pre");
        pre.className = "code-view";
        pre.tabIndex = 0;
        pre.textContent = res.code || "(sin código guardado)";
        li.appendChild(pre);
        btn.textContent = "Ocultar código";
      });
      attempts.appendChild(li);
    });

    $("sd-msg-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const text = $("sd-msg-body").value.trim();
      if (!text) return;
      const ok = await guard(() => app.api(`/api/teacher/classrooms/${classId}/students/${studentId}/messages`, {
        method: "POST", body: { body: text, kind: $("sd-msg-kind").value }
      }));
      if (ok) { $("sd-msg-body").value = ""; app.showToast(`Enviado a ${s.name}`); }
    });

    $("sd-remove").addEventListener("click", async () => {
      if (!window.confirm(`¿Quitar a ${s.name} de la clase? Conserva su cuenta y su progreso.`)) return;
      const ok = await guard(() => app.api(`/api/teacher/classrooms/${classId}/students/${studentId}`, { method: "DELETE" }));
      if (ok) { dialog.close(); await refreshAll(); }
    });

    const pollLive = async () => {
      const res = await app.api(`/api/teacher/classrooms/${classId}/students/${studentId}/live`).catch(() => null);
      const meta = $("sd-live-meta");
      const pre = $("sd-live-code");
      if (!meta || !pre) return;
      if (!res || !res.available) {
        meta.textContent = "El estudiante no está escribiendo código ahora.";
        return;
      }
      pre.textContent = res.code || "(editor vacío)";
      const state = res.stale ? "Sin cambios hace un rato" : "En vivo";
      meta.textContent = `${res.exercise_title} · ${langName(res.language)} · ${state}`;
    };
    clearInterval(liveTimer);
    pollLive();
    liveTimer = setInterval(pollLive, LIVE_POLL_MS);
    dialog.showModal();
  }

  // ---------------------------------------------------------------------------
  // Tareas
  // ---------------------------------------------------------------------------
  async function loadTasks() {
    const hasClass = Boolean(classId);
    $("tp-assign-form").closest(".card").hidden = !hasClass;
    const body = $("tp-tasks-body");
    if (!hasClass) {
      body.innerHTML = '<tr><td colspan="5" class="empty-cell">Crea una clase para asignar tareas.</td></tr>';
      return;
    }
    const [tasks, catalog] = await Promise.all([
      guard(() => app.api(`/api/teacher/classrooms/${classId}/assignments`)),
      guard(() => app.api("/api/teacher/exercises?scope=catalog"))
    ]);
    if (!tasks || !catalog) return;

    const select = $("tp-assign-exercise");
    select.innerHTML = "";
    const groups = {};
    catalog.exercises.forEach((ex) => {
      if (!groups[ex.language]) {
        groups[ex.language] = document.createElement("optgroup");
        groups[ex.language].label = langName(ex.language);
        select.appendChild(groups[ex.language]);
      }
      const opt = document.createElement("option");
      opt.value = ex.id;
      opt.textContent = (ex.custom ? "★ " : "") + ex.title;
      groups[ex.language].appendChild(opt);
    });

    body.innerHTML = "";
    if (!tasks.assignments.length) {
      body.innerHTML = '<tr><td colspan="5" class="empty-cell">Aún no asignaste retos a esta clase.</td></tr>';
    }
    tasks.assignments.forEach((t) => {
      const pct = t.total ? Math.round((100 * t.completed) / t.total) : 0;
      const tr = document.createElement("tr");
      tr.innerHTML = `<td>${esc(t.title)}</td><td>${esc(langName(t.language))}</td><td>${esc(dueLabel(t.due_at))}</td>
        <td>${t.completed}/${t.total} <span class="cell-sub">${pct}%</span></td><td class="row-actions"></td>`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-ghost btn-sm";
      btn.textContent = "Quitar";
      btn.setAttribute("aria-label", `Quitar la tarea ${t.title}`);
      btn.addEventListener("click", async () => {
        const ok = await guard(() => app.api(`/api/teacher/classrooms/${classId}/assignments/${encodeURIComponent(t.exercise_id)}`, { method: "DELETE" }));
        if (ok) { loadTasks(); loadOverview(); }
      });
      tr.querySelector(".row-actions").appendChild(btn);
      body.appendChild(tr);
    });
  }

  // ---------------------------------------------------------------------------
  // Retos propios
  // ---------------------------------------------------------------------------
  async function loadExercises() {
    const data = await guard(() => app.api("/api/teacher/exercises?scope=mine"));
    if (!data) return;
    const body = $("tp-exercises-body");
    body.innerHTML = "";
    if (!data.exercises.length) {
      body.innerHTML = '<tr><td colspan="5" class="empty-cell">Todavía no creaste retos. Usa «Nuevo reto».</td></tr>';
    }
    data.exercises.forEach((ex) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `<td>${esc(ex.title)}<span class="cell-sub">${ex.tests.length} pruebas · ${esc(ex.difficulty)}</span></td>
        <td>${esc(langName(ex.language))}</td><td>${esc(app.topicLabelFor ? app.topicLabelFor(ex) : app.topicLabel(ex.topic))}</td>
        <td class="num">${ex.points}</td><td class="row-actions"></td>`;
      const actions = tr.querySelector(".row-actions");
      const edit = document.createElement("button");
      edit.type = "button"; edit.className = "btn btn-secondary btn-sm"; edit.textContent = "Editar";
      edit.setAttribute("aria-label", `Editar ${ex.title}`);
      edit.addEventListener("click", () => openExerciseEditor(ex));
      const del = document.createElement("button");
      del.type = "button"; del.className = "btn btn-ghost btn-sm"; del.textContent = "Eliminar";
      del.setAttribute("aria-label", `Eliminar ${ex.title}`);
      del.addEventListener("click", async () => {
        if (!window.confirm(`¿Eliminar el reto «${ex.title}»? Se quitará de las tareas de tus clases.`)) return;
        const res = await guard(() => app.api(`/api/teacher/exercises/${ex.id}`, { method: "DELETE" }));
        if (res) {
          app.showToast(res.archived ? "Reto archivado (se conserva el historial de los alumnos)" : "Reto eliminado");
          loadExercises();
        }
      });
      actions.append(edit, del);
      body.appendChild(tr);
    });
  }

  function fillTopics(selected) {
    const info = app.languageInfo($("ed-language").value);
    const topic = $("ed-topic");
    topic.innerHTML = "";
    Object.entries(info.topics || {}).forEach(([key, label]) => {
      const opt = document.createElement("option");
      opt.value = key;
      opt.textContent = label;
      topic.appendChild(opt);
    });
    if (selected) topic.value = selected;
    $("ed-setup-field").hidden = info.runtime !== "sql";
  }

  function addTestRow(spec = {}) {
    const row = document.createElement("div");
    row.className = "test-row";
    const type = spec.type || "stdout_equals";
    const typeOptions = Object.entries(TEST_TYPES)
      .map(([k, v]) => `<option value="${k}"${k === type ? " selected" : ""}>${esc(v.label)}</option>`).join("");
    row.innerHTML = `
      <div class="form-field"><label>Nombre de la prueba</label><input class="form-input t-name" maxlength="200" placeholder="Ej.: doble(4) devuelve 8"></div>
      <div class="form-field"><label>Tipo</label><select class="form-input t-type">${typeOptions}</select></div>
      <button type="button" class="btn btn-ghost btn-sm t-remove" aria-label="Quitar prueba">Quitar</button>
      <div class="form-field test-value"><label class="t-value-label"></label><textarea class="form-input mono t-value" rows="2" spellcheck="false"></textarea></div>
      <details><summary>Opciones avanzadas</summary>
        <div class="test-opts">
          <div class="form-field"><label>Agregar al final del código</label><input class="form-input mono t-append" placeholder="print(doble(4))"></div>
          <div class="form-field"><label>Entrada simulada (input)</label><input class="form-input mono t-stdin"></div>
          <div class="form-field"><label>Reemplazar en el código: buscar</label><input class="form-input mono t-rfind"></div>
          <div class="form-field"><label>…por</label><input class="form-input mono t-rwith"></div>
          <div class="form-field" style="grid-column:1/-1"><label>Pista si falla</label><input class="form-input t-hint" maxlength="300"></div>
          <label class="check"><input type="checkbox" class="t-last"> Comparar solo la última línea</label>
          <label class="check"><input type="checkbox" class="t-hidden"> Prueba oculta (no mostrar lo esperado)</label>
          <label class="check"><input type="checkbox" class="t-ordered"> Respetar el orden de las filas</label>
        </div>
      </details>`;
    const q = (sel) => row.querySelector(sel);
    q(".t-name").value = spec.name || "";
    q(".t-append").value = spec.append || "";
    q(".t-stdin").value = spec.stdin || "";
    if (spec.replace) { q(".t-rfind").value = spec.replace[0]; q(".t-rwith").value = spec.replace[1]; }
    q(".t-hint").value = spec.hint || "";
    q(".t-last").checked = Boolean(spec.last_line);
    q(".t-hidden").checked = Boolean(spec.hidden);
    q(".t-ordered").checked = Boolean(spec.ordered);
    if (type === "rows_equal") q(".t-value").value = spec.expected ? JSON.stringify(spec.expected) : "";
    else if (type.endsWith("regex")) q(".t-value").value = spec.pattern || "";
    else q(".t-value").value = spec.expected == null ? "" : String(spec.expected);

    const sync = () => { q(".t-value-label").textContent = TEST_TYPES[q(".t-type").value].field; };
    q(".t-type").addEventListener("change", sync);
    sync();
    q(".t-remove").addEventListener("click", () => row.remove());
    $("ed-tests").appendChild(row);
  }

  // Convierte las filas del formulario en la lista "tests" del reto
  function collectTests() {
    const tests = [];
    document.querySelectorAll("#ed-tests .test-row").forEach((row, i) => {
      const q = (sel) => row.querySelector(sel);
      const name = q(".t-name").value.trim();
      const type = q(".t-type").value;
      const value = q(".t-value").value;
      if (!name) throw new Error(`La prueba ${i + 1} necesita un nombre.`);
      const spec = { name, type };
      if (type === "rows_equal") {
        let rows;
        try { rows = JSON.parse(value); } catch (e) { throw new Error(`En «${name}», las filas no son un JSON válido.`); }
        if (!Array.isArray(rows) || !rows.every(Array.isArray)) throw new Error(`En «${name}», usa una lista de listas, por ejemplo [[1,"Ana"]].`);
        spec.expected = rows;
        if (q(".t-ordered").checked) spec.ordered = true;
      } else if (type.endsWith("regex")) {
        if (!value.trim()) throw new Error(`En «${name}», escribe el patrón.`);
        try { new RegExp(value, "im"); } catch (e) { throw new Error(`En «${name}», el patrón no es una expresión regular válida.`); }
        spec.pattern = value;
        spec.flags = "im";
      } else {
        spec.expected = value;
      }
      if (type !== "code_regex") {
        if (q(".t-append").value) spec.append = q(".t-append").value;
        if (q(".t-stdin").value) spec.stdin = q(".t-stdin").value;
        if (q(".t-rfind").value) spec.replace = [q(".t-rfind").value, q(".t-rwith").value];
        if (q(".t-last").checked) spec.last_line = true;
      }
      if (q(".t-hidden").checked) spec.hidden = true;
      if (q(".t-hint").value.trim()) spec.hint = q(".t-hint").value.trim();
      tests.push(spec);
    });
    if (!tests.length) throw new Error("Agrega al menos una prueba.");
    return tests;
  }

  function collectExercise() {
    const points = Number($("ed-points").value);
    const exercise = {
      language: $("ed-language").value,
      topic: $("ed-topic").value,
      difficulty: $("ed-difficulty").value,
      points: Number.isFinite(points) ? points : 20,
      title: $("ed-title-input").value.trim(),
      prompt: $("ed-prompt").value.trim(),
      initial_code: $("ed-initial").value,
      setup: $("ed-setup-field").hidden ? "" : $("ed-setup").value,
      solution_code: $("ed-solution").value,
      tests: collectTests()
    };
    if (exercise.title.length < 3) throw new Error("Escribe un título de al menos 3 letras.");
    if (exercise.prompt.length < 5) throw new Error("Escribe el enunciado del reto.");
    return exercise;
  }

  function showValidation(kind, text) {
    $("ed-validation").innerHTML = text ? `<div class="vmsg ${kind}"></div>` : "";
    if (text) $("ed-validation").firstChild.textContent = text;
  }

  // Ejecuta la solucion del docente contra sus propias pruebas, en su navegador
  async function validateExercise(exercise) {
    const info = app.languageInfo(exercise.language);
    const runner = window.Runners && window.Runners.get(info.runtime);
    if (!runner) return { ok: false, text: `No hay motor de ejecución para ${info.name}.` };
    if (!exercise.solution_code.trim()) {
      return { ok: false, text: "Escribe tu solución de referencia para poder probar las pruebas." };
    }
    const main = await runner.run(exercise.solution_code, { setup: exercise.setup, timeoutMs: 4000 });
    if (main.loadFailed) return { ok: false, text: main.stderr };
    if (!main.ok) return { ok: false, text: `Tu solución no se ejecuta:\n${main.stderr}` };
    const grade = await window.Grader.grade(exercise, exercise.solution_code, runner, { timeoutMs: 4000 });
    const lines = grade.results.map((r) => `${r.passed ? "✓" : "✗"} ${r.name}${!r.passed && r.message ? " — " + r.message : ""}`);
    let text = `${grade.passedCount}/${grade.total} pruebas pasan con tu solución.\n${lines.join("\n")}`;
    let kind = grade.passed;
    // Aviso: el codigo inicial no deberia aprobar el reto por si solo
    if (grade.passed && exercise.initial_code.trim()) {
      const starter = await runner.run(exercise.initial_code, { setup: exercise.setup, timeoutMs: 4000 });
      if (starter.ok) {
        const g2 = await window.Grader.grade(exercise, exercise.initial_code, runner, { timeoutMs: 4000 });
        if (g2.passed) {
          text += "\n⚠ Ojo: el código inicial ya aprueba todas las pruebas; el estudiante no tendría nada que resolver.";
          kind = false;
        }
      }
    }
    return { ok: kind, text };
  }

  function openExerciseEditor(ex) {
    editingId = ex ? ex.id : null;
    $("ed-title").textContent = ex ? "Editar reto" : "Nuevo reto";
    const sel = $("ed-language");
    sel.innerHTML = "";
    app.languages.forEach((l) => {
      const opt = document.createElement("option");
      opt.value = l.id; opt.textContent = l.name;
      sel.appendChild(opt);
    });
    sel.value = ex ? ex.language : app.language;
    fillTopics(ex && ex.topic);
    $("ed-difficulty").value = ex ? ex.difficulty : "Inicial";
    $("ed-points").value = ex ? ex.points : 20;
    $("ed-title-input").value = ex ? ex.title : "";
    $("ed-prompt").value = ex ? ex.prompt : "";
    $("ed-initial").value = ex ? ex.initial_code : "";
    $("ed-setup").value = ex ? ex.setup : "";
    $("ed-solution").value = ex ? ex.solution_code || "" : "";
    $("ed-tests").innerHTML = "";
    showValidation("", "");
    (ex && ex.tests.length ? ex.tests : [{}]).forEach(addTestRow);
    $("exercise-dialog").showModal();
  }

  async function saveExercise(ev) {
    ev.preventDefault();
    let exercise;
    try { exercise = collectExercise(); } catch (e) { showValidation("bad", e.message); return; }
    const saveBtn = $("ed-save");
    saveBtn.disabled = true;
    try {
      if (exercise.solution_code.trim()) {
        showValidation("info", "Comprobando tu solución…");
        const result = await validateExercise(exercise);
        showValidation(result.ok ? "ok" : "bad", result.text);
        if (!result.ok && !window.confirm("Tu solución no pasa todas las pruebas o hay avisos. ¿Guardar el reto de todos modos?")) return;
      }
      const url = editingId ? `/api/teacher/exercises/${editingId}` : "/api/teacher/exercises";
      const saved = await app.api(url, { method: editingId ? "PUT" : "POST", body: exercise });
      if (saved) {
        $("exercise-dialog").close();
        app.showToast("Reto guardado");
        loadExercises();
      }
    } catch (e) {
      showValidation("bad", e.message);
    } finally {
      saveBtn.disabled = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Estado del tutor con IA
  // ---------------------------------------------------------------------------
  const TUTOR_STATES = {
    activo: ["Activo", "chip-success"],
    en_espera: ["En espera", "chip-warning"],
    sin_clave: ["Sin clave", "chip-muted"],
    sin_modelo: ["Falta el modelo", "chip-danger"]
  };

  async function loadTutorStatus() {
    const body = $("tp-tutor-body");
    const data = await guard(() => app.api("/api/teacher/tutor-status"));
    if (!data) return;
    const rows = data.providers.map((p) => {
      const [label, chip] = TUTOR_STATES[p.state] || [p.state, "chip-muted"];
      return `<tr><td>${esc(p.name)}</td><td><code>${esc(p.model || "—")}</code></td>
        <td><span class="chip ${chip}">${esc(label)}</span>${p.cooldown_seconds ? `<span class="cell-sub">${p.cooldown_seconds} s</span>` : ""}</td>
        <td class="num">${p.ok} / ${p.fail}</td><td>${esc(p.last_error || "—")}</td></tr>`;
    }).join("");
    const usage = Object.entries(data.hints_last_7_days || {})
      .map(([k, v]) => `${k.startsWith("fallback") ? "tutor local" : k}: ${v}`).join(" · ") || "sin pistas todavía";
    body.innerHTML = `
      <p class="field-help">Las pistas se piden en orden a cada proveedor; si uno falla o se queda sin cupo, pasa al siguiente y, al final, al tutor local (que no necesita internet).
      Las claves y los modelos se configuran con variables de entorno (ver README).</p>
      <div class="table-scroll"><table class="data-table"><thead><tr><th scope="col">Proveedor</th><th scope="col">Modelo</th><th scope="col">Estado</th><th scope="col" class="num">Éxitos / fallos</th><th scope="col">Último error</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="field-help">Pistas de los últimos 7 días — ${esc(usage)}</p>`;
  }

  // ---------------------------------------------------------------------------
  // Eventos
  // ---------------------------------------------------------------------------
  async function refreshAll() {
    await loadClasses();
    await loadOverview();
    if (tab === "tasks") loadTasks();
  }

  function wire() {
    if (wired) return;
    wired = true;

    document.querySelectorAll("#screen-p6 .tab").forEach((btn) => {
      btn.addEventListener("click", () => selectTab(btn.dataset.tab));
      btn.addEventListener("keydown", (ev) => {
        const tabs = [...document.querySelectorAll("#screen-p6 .tab")];
        const i = tabs.indexOf(btn);
        let next = null;
        if (ev.key === "ArrowRight") next = tabs[(i + 1) % tabs.length];
        if (ev.key === "ArrowLeft") next = tabs[(i - 1 + tabs.length) % tabs.length];
        if (next) { ev.preventDefault(); selectTab(next.dataset.tab, true); }
      });
    });

    $("tp-class-select").addEventListener("change", async (ev) => {
      classId = Number(ev.target.value);
      await loadOverview();
      if (tab === "tasks") loadTasks();
    });

    $("tp-new-class").addEventListener("click", async () => {
      const name = (window.prompt("Nombre de la nueva clase (por ejemplo, «Algoritmos 2025-II»):") || "").trim();
      if (name.length < 2) return;
      const room = await guard(() => app.api("/api/teacher/classrooms", { method: "POST", body: { name } }));
      if (room) {
        app.showToast(`Clase creada. Código: ${room.join_code}`);
        await loadClasses(room.id);
        await loadOverview();
      }
    });

    $("tp-copy-code").addEventListener("click", async () => {
      const code = $("tp-join-code").textContent;
      try { await navigator.clipboard.writeText(code); app.showToast("Código copiado"); }
      catch (e) { app.showToast(`Código: ${code}`); }
    });

    $("tp-rename-class").addEventListener("click", async () => {
      const room = classes.find((c) => c.id === classId);
      const name = (window.prompt("Nuevo nombre de la clase:", room.name) || "").trim();
      if (name.length < 2 || name === room.name) return;
      if (await guard(() => app.api(`/api/teacher/classrooms/${classId}`, { method: "PATCH", body: { name } }))) refreshAll();
    });

    $("tp-regen-code").addEventListener("click", async () => {
      if (!window.confirm("El código actual dejará de funcionar para nuevos estudiantes. ¿Generar uno nuevo?")) return;
      if (await guard(() => app.api(`/api/teacher/classrooms/${classId}`, { method: "PATCH", body: { regenerate_code: true } }))) refreshAll();
    });

    $("tp-archive-class").addEventListener("click", async () => {
      const room = classes.find((c) => c.id === classId);
      const archived = !room.archived;
      if (archived && !window.confirm("Archivar la clase la oculta a los estudiantes y bloquea nuevos ingresos. ¿Continuar?")) return;
      if (await guard(() => app.api(`/api/teacher/classrooms/${classId}`, { method: "PATCH", body: { archived } }))) refreshAll();
    });

    $("tp-assign-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const exercise_id = $("tp-assign-exercise").value;
      const dueValue = $("tp-assign-due").value;
      // Fecha limite al final del dia, en la zona horaria del docente
      const due_at = dueValue ? new Date(dueValue + "T23:59:00").toISOString() : null;
      if (await guard(() => app.api(`/api/teacher/classrooms/${classId}/assignments`, { method: "POST", body: { exercise_id, due_at } }))) {
        app.showToast("Tarea asignada");
        $("tp-assign-due").value = "";
        loadTasks();
        loadOverview();
      }
    });

    $("tp-tutor").addEventListener("toggle", (ev) => { if (ev.target.open) loadTutorStatus(); });
    $("tp-new-exercise").addEventListener("click", () => openExerciseEditor(null));
    $("ed-add-test").addEventListener("click", () => addTestRow());
    $("ed-language").addEventListener("change", () => fillTopics());
    $("exercise-form").addEventListener("submit", saveExercise);
    $("ed-validate").addEventListener("click", async () => {
      let exercise;
      try { exercise = collectExercise(); } catch (e) { showValidation("bad", e.message); return; }
      showValidation("info", "Ejecutando tu solución…");
      const result = await validateExercise(exercise);
      showValidation(result.ok ? "ok" : "bad", result.text);
    });

    document.querySelectorAll("dialog [data-close]").forEach((btn) => {
      btn.addEventListener("click", () => btn.closest("dialog").close());
    });
    $("student-dialog").addEventListener("close", () => clearInterval(liveTimer));
  }

  // Ayudas para los comandos de voz
  function readAlerts() {
    const say = (t) => window.voiceInterface && window.voiceInterface.speak(t);
    if (!overview) return say("Todavía no cargué los datos de la clase.");
    const alerts = overview.alerts || [];
    if (!alerts.length) return say("Ningún estudiante está en riesgo ahora mismo.");
    const parts = alerts.slice(0, 4).map((a) => `${a.name}: ${a.reasons[0] || "necesita ayuda"}`);
    say(`${alerts.length} ${alerts.length === 1 ? "estudiante necesita" : "estudiantes necesitan"} ayuda. ${parts.join(". ")}.`);
  }

  return { open, readAlerts, showTab: (name) => selectTab(name) };
})();
window.TeacherPanel = TeacherPanel;
