// Sala colaborativa: pizarra de codigo compartida, chat, lenguaje comun y salida compartida.
// El codigo se ejecuta en el navegador de quien pulsa «Ejecutar»; el resultado se comparte con la sala.
const RoomUI = (() => {
  const SEND_DELAY_MS = 120;
  const RECONNECT_MS = [1000, 2000, 4000, 8000];
  const FATAL_CODES = new Set([4401, 4403, 4404, 4409]);
  const RUN_TIMEOUT_MS = 4000;

  let app = null;
  let socket = null;
  let roomId = null;
  let memberId = null;
  let language = "python";
  let setup = "";
  let retries = 0;
  let reconnectTimer = null;
  let sendTimer = null;
  let editingTimer = null;
  let running = false;
  let wired = false;
  let membersCache = [];
  let chatCache = [];

  const $ = (id) => document.getElementById(id);
  const editor = () => $("shared-code-editor");

  function setStatus(state, text) {
    const el = $("room-connection");
    if (el) { el.dataset.state = state; el.textContent = text; }
  }

  const roomNumber = () => (roomId || "").replace("sala-", "");
  const send = (obj) => {
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(obj));
  };
  const speak = (text) => { if (window.voiceInterface) window.voiceInterface.speak(text); };

  // ---------------------------------------------------------------------------
  // Conexion
  // ---------------------------------------------------------------------------
  function connect(appInstance, id) {
    app = appInstance;
    wire();
    if (socket && roomId === id && socket.readyState <= WebSocket.OPEN) return; // ya conectado
    disconnect();
    roomId = id;
    app.currentRoomId = id;
    retries = 0;
    document.querySelectorAll("#room-tabs .segmented-btn").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.room === id));
    });
    $("room-chat").innerHTML = "";
    open();
  }

  function open() {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    setStatus("connecting", retries ? "Reconectando…" : "Conectando…");
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws/room/${encodeURIComponent(roomId)}`);
    socket = ws;
    ws.onopen = () => { retries = 0; setStatus("online", `En línea · Sala ${roomNumber()}`); };
    ws.onmessage = (ev) => {
      let data;
      try { data = JSON.parse(ev.data); } catch (e) { return; }
      handle(data);
    };
    ws.onclose = (ev) => {
      if (socket !== ws) return; // cierre intencional (cambio de sala o de pantalla)
      if (ev.code === 4401) return setStatus("offline", "Inicia sesión");
      if (FATAL_CODES.has(ev.code)) {
        return setStatus("offline", ev.code === 4409 ? "Sala llena" : "Sala no disponible");
      }
      const wait = RECONNECT_MS[Math.min(retries, RECONNECT_MS.length - 1)];
      retries += 1;
      setStatus("offline", "Sin conexión · reintentando…");
      reconnectTimer = setTimeout(() => { if (socket === ws && roomId) open(); }, wait);
    };
  }

  function disconnect() {
    clearTimeout(reconnectTimer);
    clearTimeout(sendTimer);
    const ws = socket;
    socket = null;
    roomId = null;
    memberId = null;
    if (ws) ws.close();
  }

  // ---------------------------------------------------------------------------
  // Mensajes del servidor
  // ---------------------------------------------------------------------------
  function handle(data) {
    switch (data.type) {
      case "welcome":
        memberId = data.member.id;
        setLanguage(data.language, data.setup);
        applyRemoteCode(data.code || "", true);
        renderMembers(data.members || []);
        $("room-chat").innerHTML = "";
        chatCache = [];
        (data.chat || []).forEach((m) => addChat(m, true));
        if (data.last_run) showOutput(data.last_run);
        else resetOutput();
        speak(`Entraste a la sala ${roomNumber()} como ${data.member.name}`);
        break;
      case "code_update":
        applyRemoteCode(data.code);
        flashEditing(data.by);
        break;
      case "language_changed":
        setLanguage(data.language, data.setup);
        applyRemoteCode(data.code, true);
        resetOutput();
        app.showToast(`${data.by} cambió el lenguaje de la sala a ${app.languageInfo(data.language).name}`);
        break;
      case "chat":
        addChat(data);
        break;
      case "run_output":
        showOutput(data);
        break;
      case "member_joined":
        renderMembers(data.members || []);
        systemLine(`${data.member.name} se unió`);
        speak(`${data.member.name} se unió a la sala`);
        break;
      case "member_left":
        renderMembers(data.members || []);
        systemLine(`${data.member.name} salió`);
        speak(`${data.member.name} salió de la sala`);
        break;
      case "notice":
        app.showToast(data.message);
        break;
      default:
        break;
    }
  }

  // ---------------------------------------------------------------------------
  // Editor compartido
  // ---------------------------------------------------------------------------
  // Aplica el codigo recibido sin mover el cursor de quien esta escribiendo
  function applyRemoteCode(code, force) {
    const el = editor();
    if (!el || el.value === code) return;
    if (force) { el.value = code; return; }
    const old = el.value;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    let pre = 0;
    const max = Math.min(old.length, code.length);
    while (pre < max && old[pre] === code[pre]) pre += 1;
    let suf = 0;
    while (suf < max - pre && old[old.length - 1 - suf] === code[code.length - 1 - suf]) suf += 1;
    const delta = code.length - old.length;
    const shift = (pos) => (pos <= pre ? pos : pos >= old.length - suf ? pos + delta : pre);
    el.value = code;
    if (document.activeElement === el) el.setSelectionRange(Math.max(0, shift(start)), Math.max(0, shift(end)));
  }

  function flashEditing(name) {
    const label = $("room-editing");
    if (!label) return;
    label.textContent = `${name} está escribiendo…`;
    clearTimeout(editingTimer);
    editingTimer = setTimeout(() => { label.textContent = "Todos ven lo que escribes al instante."; }, 2000);
  }

  function setLanguage(id, newSetup) {
    const info = app.languageInfo(id);
    language = info.id;
    setup = newSetup || "";
    const select = $("room-language");
    if (select) select.value = info.id;
    const ext = (info.file.match(/\.[^.]+$/) || [""])[0];
    const name = $("room-file-name");
    if (name) name.textContent = `${roomId}${ext}`;
  }

  function fillLanguages() {
    const select = $("room-language");
    if (!select || select.options.length || !app.languages) return;
    app.languages.forEach((l) => {
      const opt = document.createElement("option");
      opt.value = l.id;
      opt.textContent = l.name;
      select.appendChild(opt);
    });
    select.value = language;
  }

  // ---------------------------------------------------------------------------
  // Ejecucion y salida
  // ---------------------------------------------------------------------------
  function resetOutput() {
    const out = $("room-output");
    out.dataset.state = "idle";
    out.textContent = "Pulsa «Ejecutar»: el código corre en tu navegador y el resultado lo ve toda la sala.";
    $("room-output-meta").textContent = "Nadie ha ejecutado todavía";
    $("room-output-meta").dataset.state = "idle";
  }

  function showOutput(r) {
    const out = $("room-output");
    const state = r.ok ? "success" : "error";
    out.dataset.state = state;
    const body = r.ok ? r.stdout || "(Sin salida de texto)" : r.stderr || (r.timed_out ? "El código tardó demasiado y se detuvo." : "Error desconocido");
    out.textContent = body;
    const meta = $("room-output-meta");
    meta.dataset.state = state;
    meta.textContent = `${r.by} · ${app.languageInfo(r.language).name} · ${(r.ms / 1000).toFixed(2)} s`;
  }

  async function run() {
    if (running) return;
    const info = app.languageInfo(language);
    const runner = window.Runners && window.Runners.get(info.runtime);
    if (!runner) { app.showToast(`No hay motor de ejecución para ${info.name}`); return; }
    running = true;
    const btn = $("room-run-btn");
    btn.setAttribute("aria-busy", "true");
    btn.disabled = true;
    $("room-output-meta").textContent = "Ejecutando…";
    try {
      const res = await runner.run(editor().value, { setup, timeoutMs: RUN_TIMEOUT_MS });
      if (res.cancelled) return;
      const payload = {
        type: "run_result",
        ok: Boolean(res.ok),
        stdout: res.stdout || "",
        stderr: res.stderr || "",
        ms: Math.round(res.ms || 0),
        timed_out: Boolean(res.timedOut)
      };
      send(payload);
      // Si no hay conexion, igual se ve el resultado de quien ejecuto
      if (!socket || socket.readyState !== WebSocket.OPEN) showOutput({ ...payload, by: "Tú", language });
    } finally {
      running = false;
      btn.removeAttribute("aria-busy");
      btn.disabled = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Chat y participantes
  // ---------------------------------------------------------------------------
  function addChat(m, silent) {
    chatCache.push(m);
    if (chatCache.length > 20) chatCache.shift();
    const list = $("room-chat");
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    const li = document.createElement("li");
    const mine = m.member_id === memberId;
    li.className = "chat-msg" + (mine ? " mine" : "") + (m.role === "docente" ? " teacher" : "");
    const head = document.createElement("span");
    head.className = "chat-msg-head";
    const time = new Date(m.ts * 1000).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
    head.textContent = `${mine ? "Tú" : m.name}${m.role === "docente" ? " · Docente" : ""} · ${time}`;
    const body = document.createElement("span");
    body.className = "chat-msg-body";
    body.textContent = m.text;
    li.append(head, body);
    list.appendChild(li);
    if (nearBottom || mine) list.scrollTop = list.scrollHeight;
    if (!silent && !mine && m.role === "docente") speak(`${m.name} escribió: ${m.text}`);
  }

  function systemLine(text) {
    const list = $("room-chat");
    const li = document.createElement("li");
    li.className = "chat-system";
    li.textContent = text;
    list.appendChild(li);
    list.scrollTop = list.scrollHeight;
  }

  function renderMembers(members) {
    membersCache = members;
    const listEl = $("room-members-list");
    listEl.innerHTML = "";
    if (!members.length) {
      listEl.innerHTML = '<li class="empty-state">Aún no hay nadie en esta sala.</li>';
      return;
    }
    members.forEach((m) => {
      const li = document.createElement("li");
      li.className = "participant-item";
      const isMe = m.id === memberId;
      if (isMe) li.classList.add("is-me");
      const stage = ["huevo", "aprendiz", "junior", "senior", "sabio"].includes(m.pet_stage) ? m.pet_stage : "huevo";
      const avatar = document.createElement("span");
      avatar.className = "participant-avatar";
      const img = document.createElement("img");
      img.src = `/static/img/mascota/${stage}.webp`;
      img.alt = "";
      avatar.appendChild(img);
      const info = document.createElement("span");
      info.className = "participant-info";
      const name = document.createElement("span");
      name.className = "participant-name";
      name.textContent = isMe ? `${m.name} (tú)` : m.name;
      const role = document.createElement("span");
      role.className = "participant-role";
      role.textContent = app.capitalize(m.role);
      info.append(name, role);
      const pet = document.createElement("span");
      pet.className = "chip";
      pet.textContent = app.capitalize(stage);
      pet.title = `Pingüino ${app.capitalize(stage)}`;
      li.append(avatar, info, pet);
      listEl.appendChild(li);
    });
  }

  // ---------------------------------------------------------------------------
  // Eventos de la pantalla (se enlazan una sola vez)
  // ---------------------------------------------------------------------------
  function wire() {
    fillLanguages();
    if (wired) return;
    wired = true;

    editor().addEventListener("input", () => {
      clearTimeout(sendTimer);
      sendTimer = setTimeout(() => send({ type: "code_change", code: editor().value }), SEND_DELAY_MS);
    });
    editor().addEventListener("keydown", (ev) => {
      if (ev.key === "Tab" && !ev.shiftKey) {
        ev.preventDefault();
        document.execCommand("insertText", false, "    ");
      } else if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        run();
      }
    });
    $("room-run-btn").addEventListener("click", run);
    $("room-language").addEventListener("change", (ev) => send({ type: "set_language", language: ev.target.value }));
    $("room-chat-form").addEventListener("submit", (ev) => {
      ev.preventDefault();
      const input = $("room-chat-input");
      const text = input.value.trim();
      if (!text) return;
      send({ type: "chat", text });
      input.value = "";
    });
  }

  // Ayudas para los comandos de voz
  function readChat() {
    const last = chatCache.slice(-3);
    if (!last.length) return speak("No hay mensajes en el chat.");
    speak(last.map((m) => (m.member_id === memberId ? `Tú dijiste: ${m.text}` : `${m.name} dijo: ${m.text}`)).join(". "));
  }

  function readMembers() {
    const names = membersCache.map((m) => (m.id === memberId ? "tú" : m.name));
    if (!names.length) return speak("No hay nadie en la sala.");
    const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} y ${names[names.length - 1]}` : names[0];
    speak(`En la sala ${roomNumber()} están: ${list}.`);
  }

  return {
    connect, disconnect, run, readChat, readMembers,
    sendChat: (text) => send({ type: "chat", text }),
    requestLanguage: (id) => send({ type: "set_language", language: id })
  };
})();
window.RoomUI = RoomUI;
