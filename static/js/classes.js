// Lado del estudiante: unirse a clases, ver tareas, recibir mensajes del docente y
// compartir (solo con su docente) lo que escribe en el editor.
const ClassesUI = (() => {
  const SNAPSHOT_DELAY_MS = 3000;
  const MESSAGE_POLL_MS = 30000;
  let app = null;
  let enrolled = false;
  let lastAssignments = [];
  let started = false;
  let msgTimer = null;
  let snapTimer = null;
  let lastSnapshot = "";
  const shown = new Set();

  const $ = (id) => document.getElementById(id);
  const esc = (s) => app.escapeHtml(s);

  function formatDue(iso) {
    if (!iso) return "Sin fecha límite";
    const d = new Date(iso);
    return "Entrega: " + d.toLocaleDateString("es", { day: "numeric", month: "short" });
  }

  async function refresh() {
    if (!started) return;
    const [classes, tasks] = await Promise.all([
      app.api("/api/classrooms/mine"),
      app.api("/api/assignments/mine")
    ]);
    enrolled = classes.classrooms.length > 0;
    render(classes.classrooms, tasks.assignments);
  }

  function render(classrooms, assignments) {
    lastAssignments = assignments;
    const card = $("classes-card");
    card.hidden = classrooms.length === 0;

    const list = $("my-assignments");
    list.innerHTML = "";
    if (!assignments.length && classrooms.length) {
      list.innerHTML = '<li class="empty-state">Tu docente aún no asignó retos.</li>';
    }
    assignments.forEach((a) => {
      const li = document.createElement("li");
      li.className = a.solved ? "done" : a.overdue ? "late" : "";
      const state = a.solved
        ? '<span class="chip chip-success">Resuelto</span>'
        : a.overdue
          ? '<span class="chip chip-danger">Vencido</span>'
          : "";
      li.innerHTML = `
        <div>
          <strong>${esc(a.title)}</strong>
          <span class="cell-sub">${esc(a.classroom)} · ${esc(app.languageInfo(a.language).name)} · ${esc(formatDue(a.due_at))} · +${Number(a.points) || 0} pts</span>
        </div>
        <div class="row-actions">${state}<button type="button" class="btn btn-secondary btn-sm">${a.solved ? "Repetir" : "Resolver"}</button></div>`;
      li.querySelector("button").addEventListener("click", () => openAssignment(a));
      list.appendChild(li);
    });

    const chips = $("my-classes");
    chips.innerHTML = "";
    classrooms.forEach((c) => {
      const li = document.createElement("li");
      li.innerHTML = `<span>${esc(c.name)} · ${esc(c.teacher_name)}</span>
        <button type="button" class="btn-icon" aria-label="Salir de la clase ${esc(c.name)}"><svg class="icon"><use href="#i-x"/></svg></button>`;
      li.querySelector("button").addEventListener("click", () => leave(c));
      chips.appendChild(li);
    });
  }

  async function reloadExercises() {
    const keep = app.currentExercise && app.currentExercise.id;
    await app.setLanguage(app.language, { persist: false });
    if (keep && app.exercisesList.some((e) => e.id === keep)) app.selectExercise(keep);
  }

  async function openAssignment(a) {
    try {
      const known = app.exercisesList.some((e) => e.id === a.exercise_id);
      if (app.language !== a.language) await app.setLanguage(a.language);
      else if (!known) await app.setLanguage(a.language, { persist: false }); // asignado despues de cargar la lista
      app.selectExercise(a.exercise_id);
      app.navigateTo("screen-p3");
    } catch (e) {
      app.showToast(e.message);
    }
  }

  async function join(code) {
    try {
      const res = await app.api("/api/classrooms/join", { method: "POST", body: { code } });
      app.showToast(res.already_member ? `Ya estabas en ${res.name}` : `Te uniste a ${res.name}`);
      $("join-class-code").value = "";
      await refresh();
      await reloadExercises();
    } catch (e) {
      app.showToast(e.message);
    }
  }

  async function leave(c) {
    if (!window.confirm(`¿Salir de la clase «${c.name}»? Tu progreso se conserva.`)) return;
    try {
      await app.api(`/api/classrooms/${c.id}/membership`, { method: "DELETE" });
      app.showToast(`Saliste de ${c.name}`);
      await refresh();
      await reloadExercises();
    } catch (e) {
      app.showToast(e.message);
    }
  }

  // ---- Mensajes del docente
  async function pollMessages() {
    if (!started) return;
    try {
      const { messages } = await app.api("/api/messages/unread");
      messages.filter((m) => !shown.has(m.id)).forEach(showNote);
    } catch (e) {
      /* sin conexion: se reintenta en el siguiente ciclo */
    }
  }

  function showNote(m) {
    shown.add(m.id);
    const box = document.createElement("div");
    box.className = "teacher-note" + (m.kind === "hint" ? " hint" : "");
    box.innerHTML = `<strong>${m.kind === "hint" ? "Pista de" : "Mensaje de"} ${esc(m.from)}</strong>
      <p></p><button type="button" class="btn btn-secondary btn-sm">Entendido</button>`;
    box.querySelector("p").textContent = m.body;
    box.querySelector("button").addEventListener("click", async () => {
      box.remove();
      try {
        await app.api("/api/messages/read", { method: "POST", body: { ids: [m.id] } });
      } catch (e) { /* se vuelve a mostrar luego */ shown.delete(m.id); }
    });
    $("teacher-notes").appendChild(box);
    if (window.voiceInterface) window.voiceInterface.speak(`${m.kind === "hint" ? "Pista" : "Mensaje"} de ${m.from}: ${m.body}`);
  }

  // ---- Codigo en vivo (solo si el alumno esta en una clase)
  function scheduleSnapshot() {
    if (!enrolled || !started) return;
    clearTimeout(snapTimer);
    snapTimer = setTimeout(sendSnapshot, SNAPSHOT_DELAY_MS);
  }

  async function sendSnapshot() {
    if (!enrolled || !app.currentExercise || !window.codeEditorHelper) return;
    const code = window.codeEditorHelper.getCode();
    const key = app.currentExercise.id + "\n" + code;
    if (key === lastSnapshot) return;
    lastSnapshot = key;
    try {
      await app.api("/api/live/snapshot", { method: "PUT", body: { exercise_id: app.currentExercise.id, code } });
    } catch (e) {
      lastSnapshot = "";
    }
  }

  function start(appInstance, user) {
    app = appInstance;
    stop();
    const isStudent = user && user.role === "student";
    $("join-class-form").hidden = !isStudent;
    if (!isStudent) return;
    started = true;
    refresh().catch(() => {});
    pollMessages();
    msgTimer = setInterval(pollMessages, MESSAGE_POLL_MS);
  }

  function stop() {
    started = false;
    enrolled = false;
    clearInterval(msgTimer);
    clearTimeout(snapTimer);
    lastSnapshot = "";
    shown.clear();
    const notes = $("teacher-notes");
    if (notes) notes.innerHTML = "";
    const card = $("classes-card");
    if (card) card.hidden = true;
  }

  document.addEventListener("DOMContentLoaded", () => {
    const form = $("join-class-form");
    if (form) {
      form.addEventListener("submit", (ev) => {
        ev.preventDefault();
        const code = $("join-class-code").value.trim();
        if (code) join(code);
      });
    }
    const editor = $("code-editor");
    if (editor) editor.addEventListener("input", scheduleSnapshot);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) pollMessages();
    });
  });

  const pending = () => lastAssignments.filter((a) => !a.solved);

  return { start, stop, refresh, pending };
})();
window.ClassesUI = ClassesUI;
