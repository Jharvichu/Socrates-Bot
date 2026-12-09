// Controlador principal de la aplicacion Socrates Bot

// Fases de la mascota (umbrales iguales a app/pet_manager.py)
const PET_STAGES = [
  { key: "huevo", name: "Huevo de Pingüino", short: "Huevo", min: 0,
    reflection: "Fase de descubrimiento. Estás empezando tu camino en el mundo de la programación." },
  { key: "aprendiz", name: "Pingüino Aprendiz", short: "Aprendiz", min: 20,
    reflection: "Fase de adaptación. Ya entiendes cómo la computadora toma decisiones con condicionales." },
  { key: "junior", name: "Pingüino Junior", short: "Junior", min: 50,
    reflection: "Fase de consolidación. Has dominado la repetición y el manejo de colecciones de datos." },
  { key: "senior", name: "Pingüino Senior", short: "Senior", min: 90,
    reflection: "Fase de abstracción. Sabes crear funciones limpias y resolver problemas complejos." },
  { key: "sabio", name: "Pingüino Sabio", short: "Sabio", min: 140,
    reflection: "Fase de maestría. Tienes la base sólida para aprender cualquier otro lenguaje y guiar a otros." }
];

// Etiquetas de todos los temas de todos los lenguajes (el panel docente los mezcla)
const TOPIC_LABELS = {
  variables: "Variables",
  condicionales: "Condicionales",
  bucles: "Bucles",
  funciones: "Funciones",
  select: "Consultas SELECT",
  filtros: "Filtros y orden",
  agregaciones: "Agregaciones",
  joins: "Uniones (JOIN)"
};

const SCREEN_LABELS = {
  "screen-p1": "Calibración",
  "screen-p2": "Mapa de Temas",
  "screen-p3": "Laboratorio",
  "screen-p4": "Mascota",
  "screen-p5": "Sala Grupal",
  "screen-p6": "Panel Docente"
};

const IDLE_CONSOLE_TEXT = "Presiona «Ejecutar» o di «Ejecutar código» para ver el resultado aquí.";
const RUN_TIMEOUT_MS = 4000;

class SocratesApp {
  constructor() {
    this.currentScreen = "screen-p1";
    this.currentExercise = null;
    this.exercisesList = [];
    this.consecutiveErrors = 0;
    this.userProfile = null;
    this.user = null;
    this.socket = null;
    this.screenHistory = [];
    this.currentRoomId = "sala-1";
    this.languages = [];
    this.language = "python";
    this.running = false;
    this.lastTestFeedback = "";
    this.authMode = "login";
    this.init();
  }

  async init() {
    if (window.AppSettings) window.AppSettings.init(this);
    this.bindAuthEvents();
    this.bindNavigationEvents();
    this.bindAccessibilityControls();
    this.bindShortcuts();
    this.bindRunnerStatus();
    this.initPWA();
    await this.bootstrap();
  }

  // Registro del Service Worker para funcionamiento PWA
  initPWA() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/static/sw.js", { scope: "/" }).catch((err) => {
        console.warn("Fallo al registrar service worker:", err);
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Comunicacion con el servidor
  // ---------------------------------------------------------------------------

  async api(path, { method = "GET", body = null, expectAuth = true } = {}) {
    const options = { method, credentials: "same-origin", headers: {} };
    if (body !== null) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    const res = await fetch(path, options);
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && expectAuth) {
      this.showAuthGate("login", "Tu sesión terminó. Vuelve a entrar para continuar.");
      throw new Error("Sesión expirada");
    }
    if (!res.ok) {
      const err = new Error(this.errorMessage(data));
      err.status = res.status;
      throw err;
    }
    return data;
  }

  errorMessage(data) {
    const detail = data && data.detail;
    if (Array.isArray(detail) && detail.length) {
      const field = (detail[0].loc || []).slice(-1)[0];
      if (field === "password") return "La contraseña debe tener al menos 8 caracteres.";
      if (field === "name") return "Escribe tu nombre (mínimo 2 letras).";
      if (field === "email") return "Escribe un correo válido.";
      return "Revisa los datos ingresados.";
    }
    return typeof detail === "string" && detail ? detail : "Ocurrió un error. Intenta de nuevo.";
  }

  // ---------------------------------------------------------------------------
  // Sesion y acceso
  // ---------------------------------------------------------------------------

  async bootstrap() {
    try {
      const me = await this.api("/api/auth/me", { expectAuth: false });
      if (me.authenticated) {
        await this.enterApp(me.user);
      } else {
        this.showAuthGate("login");
      }
    } catch (e) {
      console.warn("No se pudo consultar la sesión:", e);
      this.showAuthGate("login", "No se pudo conectar con el servidor.");
    }
  }

  async enterApp(user) {
    this.user = user;
    this.userProfile = user.profile;
    this.hideAuthGate();
    this.updateUserMenu();
    this.applyProfileSettings();
    if (window.ClassesUI) window.ClassesUI.start(this, user);

    try {
      const langData = await this.api("/api/languages");
      this.languages = langData.languages || [];
      this.renderLanguageSelect();
      const preferred = (this.userProfile && this.userProfile.language) || langData.default || "python";
      await this.setLanguage(this.languages.some((l) => l.id === preferred) ? preferred : this.languages[0].id, { persist: false });
    } catch (e) {
      console.warn("Error cargando lenguajes y ejercicios:", e);
    }
    this.updatePetUI(this.userProfile.pet_stage);
    this.renderTopicsTree();
  }

  showAuthGate(mode = "login", message = "") {
    const gate = document.getElementById("auth-gate");
    const shell = document.getElementById("app-shell");
    if (!gate) return;
    this.setAuthMode(mode);
    this.showAuthError(message);
    const upgrading = !!(this.user && this.user.is_guest);
    document.getElementById("auth-cancel").hidden = !upgrading || !this.user;
    document.getElementById("auth-guest").hidden = upgrading;
    gate.hidden = false;
    if (shell) shell.setAttribute("inert", "");
    setTimeout(() => {
      const first = document.getElementById(mode === "register" ? "auth-name" : "auth-email");
      if (first) first.focus();
    }, 50);
  }

  hideAuthGate() {
    const gate = document.getElementById("auth-gate");
    const shell = document.getElementById("app-shell");
    if (gate) gate.hidden = true;
    if (shell) shell.removeAttribute("inert");
    const pass = document.getElementById("auth-password");
    if (pass) pass.value = "";
  }

  setAuthMode(mode) {
    this.authMode = mode;
    const registering = mode === "register";
    document.querySelectorAll(".auth-tabs .segmented-btn").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.mode === mode));
      btn.setAttribute("aria-selected", String(btn.dataset.mode === mode));
    });
    document.querySelectorAll("#auth-form [data-only='register']").forEach((el) => {
      el.hidden = !registering;
    });
    const isTeacher = this.selectedRole() === "teacher";
    document.getElementById("auth-invite-field").hidden = !(registering && isTeacher);
    const submit = document.getElementById("auth-submit");
    submit.textContent = registering ? "Crear cuenta" : "Entrar";
    document.getElementById("auth-password").setAttribute("autocomplete", registering ? "new-password" : "current-password");
    this.showAuthError("");
  }

  selectedRole() {
    const checked = document.querySelector('input[name="auth-role"]:checked');
    return checked ? checked.value : "student";
  }

  showAuthError(message) {
    const el = document.getElementById("auth-error");
    if (!el) return;
    el.textContent = message || "";
    el.hidden = !message;
  }

  bindAuthEvents() {
    document.querySelectorAll(".auth-tabs .segmented-btn").forEach((btn) => {
      btn.addEventListener("click", () => this.setAuthMode(btn.dataset.mode));
    });
    document.querySelectorAll('input[name="auth-role"]').forEach((radio) => {
      radio.addEventListener("change", () => this.setAuthMode(this.authMode));
    });

    const form = document.getElementById("auth-form");
    if (form) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const submit = document.getElementById("auth-submit");
        const email = document.getElementById("auth-email").value.trim();
        const password = document.getElementById("auth-password").value;
        if (!email || !password) {
          this.showAuthError("Escribe tu correo y tu contraseña.");
          return;
        }
        submit.setAttribute("aria-busy", "true");
        submit.disabled = true;
        try {
          let data;
          if (this.authMode === "register") {
            const role = this.selectedRole();
            data = await this.api("/api/auth/register", {
              method: "POST",
              expectAuth: false,
              body: {
                name: document.getElementById("auth-name").value.trim(),
                email,
                password,
                role,
                invite_code: role === "teacher" ? document.getElementById("auth-invite").value : ""
              }
            });
          } else {
            data = await this.api("/api/auth/login", { method: "POST", expectAuth: false, body: { email, password } });
          }
          await this.enterApp(data.user);
          this.showToast(this.authMode === "register" ? "¡Cuenta creada! Bienvenido." : `Hola de nuevo, ${data.user.name}`);
        } catch (err) {
          this.showAuthError(err.message);
        } finally {
          submit.removeAttribute("aria-busy");
          submit.disabled = false;
        }
      });
    }

    const guestBtn = document.getElementById("auth-guest");
    if (guestBtn) {
      guestBtn.addEventListener("click", async () => {
        guestBtn.disabled = true;
        try {
          const data = await this.api("/api/auth/guest", { method: "POST", expectAuth: false });
          await this.enterApp(data.user);
        } catch (err) {
          this.showAuthError(err.message);
        } finally {
          guestBtn.disabled = false;
        }
      });
    }

    const cancelBtn = document.getElementById("auth-cancel");
    if (cancelBtn) cancelBtn.addEventListener("click", () => this.hideAuthGate());

    const logoutBtn = document.getElementById("logout-btn");
    if (logoutBtn) {
      logoutBtn.addEventListener("click", async () => {
        try {
          await this.api("/api/auth/logout", { method: "POST", expectAuth: false });
        } catch (e) {
          // Si falla igual reiniciamos la interfaz
        }
        window.location.reload();
      });
    }

    const upgradeBtn = document.getElementById("user-upgrade-btn");
    if (upgradeBtn) upgradeBtn.addEventListener("click", () => this.showAuthGate("register"));
  }

  updateUserMenu() {
    const menu = document.getElementById("user-menu");
    if (!menu || !this.user) return;
    const isTeacher = this.user.role === "teacher";
    menu.hidden = false;
    document.getElementById("user-name").textContent = this.user.name;
    document.getElementById("user-avatar").textContent = this.initials(this.user.name);
    document.getElementById("user-role").textContent = this.user.is_guest ? "Invitado" : isTeacher ? "Docente" : "Estudiante";
    document.getElementById("user-upgrade-btn").hidden = !this.user.is_guest;
    document.querySelectorAll("[data-role='teacher']").forEach((el) => {
      el.hidden = !isTeacher;
    });
  }

  // ---------------------------------------------------------------------------
  // Perfil y accesibilidad
  // ---------------------------------------------------------------------------

  // Aplica preferencias de accesibilidad guardadas
  applyProfileSettings() {
    if (!this.userProfile) return;
    if (window.AppSettings) window.AppSettings.loadFromProfile(this.userProfile.accessibility || {});
    const profileType = this.userProfile.profile_type;
    if (profileType) {
      const radio = document.querySelector(`input[name="calib-profile-type"][value="${profileType}"]`);
      if (radio) radio.checked = true;
    }
  }

  // Refleja el estado de los interruptores para lectores de pantalla
  syncToggleStates() {
    const contrastBtn = document.getElementById("toggle-contrast-btn");
    const fontBtn = document.getElementById("toggle-font-btn");
    if (contrastBtn) contrastBtn.setAttribute("aria-pressed", String(document.body.classList.contains("high-contrast")));
    if (fontBtn) fontBtn.setAttribute("aria-pressed", String(document.body.classList.contains("large-font")));
  }

  // ---------------------------------------------------------------------------
  // Lenguajes y ejercicios
  // ---------------------------------------------------------------------------

  languageInfo(id = this.language) {
    return this.languages.find((l) => l.id === id) || { id, name: id, runtime: id, file: "main.txt", topics: {} };
  }

  renderLanguageSelect() {
    const select = document.getElementById("language-select");
    if (!select) return;
    select.innerHTML = "";
    this.languages.forEach((lang) => {
      const option = document.createElement("option");
      option.value = lang.id;
      option.textContent = lang.name;
      select.appendChild(option);
    });
    select.value = this.language;
  }

  // Cambia el lenguaje de practica: recarga los retos y prepara el motor de ejecucion
  async setLanguage(languageId, { persist = true } = {}) {
    const info = this.languageInfo(languageId);
    this.language = info.id;
    const select = document.getElementById("language-select");
    if (select) select.value = info.id;

    const fileName = document.getElementById("editor-file-name");
    if (fileName) fileName.textContent = info.file;
    const mapName = document.getElementById("map-language-name");
    if (mapName) mapName.textContent = info.name;

    const data = await this.api(`/api/exercises?language=${encodeURIComponent(info.id)}`);
    this.exercisesList = data.exercises || [];
    this.currentExercise = null;

    const solved = this.getSolvedIds();
    const firstPending = this.exercisesList.find((ex) => !solved.has(ex.id)) || this.exercisesList[0];
    if (firstPending) this.selectExercise(firstPending.id);
    this.renderTopicsTree();

    // Descarga el motor en segundo plano para que la primera ejecucion sea rapida
    const runner = window.Runners && window.Runners.get(info.runtime);
    if (runner) runner.prepare().catch(() => {});

    if (persist) {
      this.api("/api/preferences", { method: "POST", body: { language: info.id } })
        .then((profile) => { this.userProfile = profile; })
        .catch(() => {});
      this.showToast(`Ahora practicas ${info.name}`);
      if (window.voiceInterface) window.voiceInterface.speak(`Lenguaje cambiado a ${info.name}`);
    }
  }

  getSolvedIds() {
    const prog = this.userProfile && this.userProfile.progress;
    return new Set((prog && prog.exercises_solved) || []);
  }

  // ---------------------------------------------------------------------------
  // Navegacion
  // ---------------------------------------------------------------------------

  // Navegacion entre pantallas P1 a P6
  navigateTo(screenId, options = {}) {
    const target = document.getElementById(screenId);
    if (!target) return;

    if (screenId === "screen-p6" && (!this.user || this.user.role !== "teacher")) {
      this.showToast("El panel docente es solo para cuentas de docente");
      if (window.voiceInterface) window.voiceInterface.speak("El panel docente es solo para docentes");
      return;
    }

    // Historial para el comando de voz "volver"
    if (!options.fromHistory && screenId !== this.currentScreen) {
      this.screenHistory.push(this.currentScreen);
      if (this.screenHistory.length > 20) this.screenHistory.shift();
    }

    const changedScreen = screenId !== this.currentScreen;

    document.querySelectorAll(".screen-view").forEach((view) => {
      view.classList.remove("active");
    });
    target.classList.add("active");
    this.currentScreen = screenId;

    // Actualiza botones de navegacion activos
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      const isActive = btn.dataset.target === screenId;
      btn.classList.toggle("active", isActive);
      if (isActive) {
        btn.setAttribute("aria-current", "page");
        btn.scrollIntoView({ block: "nearest", inline: "nearest" });
      } else {
        btn.removeAttribute("aria-current");
      }
    });

    const sectionLabel = document.getElementById("topbar-section");
    if (sectionLabel) sectionLabel.textContent = SCREEN_LABELS[screenId] || "";

    if (changedScreen) {
      window.scrollTo({ top: 0, behavior: "auto" });
    }

    if (screenId === "screen-p5") {
      window.RoomUI.connect(this, options.roomId || this.currentRoomId || "sala-1");
    } else if (window.RoomUI) {
      window.RoomUI.disconnect();
    }

    if (screenId === "screen-p2") {
      this.renderTopicsTree();
    }

    if (screenId === "screen-p6" && window.TeacherPanel) {
      window.TeacherPanel.open(this);
    }
    if (screenId === "screen-p2" && window.ClassesUI && this.user && this.user.role === "student") {
      window.ClassesUI.refresh().catch(() => {});
    }
  }

  // Regresa a la pantalla anterior; devuelve false si no hay historial
  goBack() {
    const previous = this.screenHistory.pop();
    if (!previous) return false;
    this.navigateTo(previous, { fromHistory: true });
    return true;
  }

  bindNavigationEvents() {
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.navigateTo(btn.dataset.target);
      });
    });

    const micBtn = document.getElementById("toggle-mic-btn");
    if (micBtn) {
      micBtn.addEventListener("click", () => {
        if (window.voiceInterface) {
          window.voiceInterface.toggleListening();
        }
      });
    }

    document.querySelectorAll("#room-tabs .segmented-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.navigateTo("screen-p5", { roomId: btn.dataset.room });
      });
    });

    const langSelect = document.getElementById("language-select");
    if (langSelect) {
      langSelect.addEventListener("change", (e) => {
        this.setLanguage(e.target.value).catch((err) => {
          console.warn("No se pudo cambiar el lenguaje:", err);
          this.showToast("No se pudo cambiar el lenguaje");
        });
      });
    }
  }

  // Atajos de teclado del laboratorio
  bindShortcuts() {
    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && this.currentScreen === "screen-p3") {
        e.preventDefault();
        this.runCode();
      }
    });
  }

  bindAccessibilityControls() {
    const contrastBtn = document.getElementById("toggle-contrast-btn");
    if (contrastBtn) {
      contrastBtn.addEventListener("click", () => {
        const active = !window.AppSettings.get("high_contrast");
        window.AppSettings.set({ high_contrast: active });
        if (window.voiceInterface) {
          window.voiceInterface.speak(active ? "Modo alto contraste activado" : "Modo normal activado");
        }
      });
    }

    const fontBtn = document.getElementById("toggle-font-btn");
    if (fontBtn) {
      fontBtn.addEventListener("click", () => {
        // Alterna entre texto normal y grande; los demas niveles se eligen en Ajustes
        window.AppSettings.set({ font_scale: window.AppSettings.get("font_scale") > 1 ? 1 : 1.15 });
      });
    }

    const ttsSpeedSelect = document.getElementById("tts-speed-select");
    if (ttsSpeedSelect) {
      ttsSpeedSelect.addEventListener("change", (e) => {
        const speed = parseFloat(e.target.value);
        window.AppSettings.set({ tts_speed: speed });
        if (window.voiceInterface) window.voiceInterface.speak(`Velocidad de voz ajustada a ${speed} equis`);
      });
    }

    const askForm = document.getElementById("tutor-ask-form");
    if (askForm) {
      askForm.addEventListener("submit", (ev) => {
        ev.preventDefault();
        const input = document.getElementById("tutor-ask-input");
        const text = input.value.trim();
        if (!text) return;
        input.value = "";
        this.requestSocraticHint(text);
      });
    }

    const saveCalibBtn = document.getElementById("save-calibration-btn");
    if (saveCalibBtn) {
      saveCalibBtn.addEventListener("click", async () => {
        const checked = document.querySelector('input[name="calib-profile-type"]:checked');
        const pType = checked ? checked.value : "estandar";
        const speed = window.AppSettings.get("tts_speed");
        const highCont = window.AppSettings.get("high_contrast");

        saveCalibBtn.setAttribute("aria-busy", "true");
        try {
          this.userProfile = await this.api("/api/accessibility", {
            method: "POST",
            body: {
              profile_type: pType,
              settings: { tts_speed: speed, high_contrast: highCont, hands_free_voice: true }
            }
          });
          if (window.voiceInterface) {
            window.voiceInterface.speak("Calibración guardada correctamente. Vamos al mapa.");
          }
          this.showToast("Preferencias guardadas");
          this.navigateTo("screen-p2");
        } catch (e) {
          console.warn("Fallo guardando calibracion:", e);
          this.showToast("No se pudieron guardar las preferencias");
        } finally {
          saveCalibBtn.removeAttribute("aria-busy");
        }
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Mapa de habilidades (P2)
  // ---------------------------------------------------------------------------

  topicLabel(topic) {
    const info = this.languageInfo();
    return (info.topics && info.topics[topic]) || TOPIC_LABELS[topic] || this.capitalize(topic);
  }

  renderTopicsTree() {
    const container = document.getElementById("topics-tree-container");
    if (!container) return;
    container.innerHTML = "";

    const solved = this.getSolvedIds();
    const groups = new Map();
    this.exercisesList.forEach((ex) => {
      const topic = ex.topic || "otros";
      if (!groups.has(topic)) groups.set(topic, []);
      groups.get(topic).push(ex);
    });

    let groupIndex = 0;
    groups.forEach((exercises, topic) => {
      groupIndex += 1;
      const solvedInTopic = exercises.filter((ex) => solved.has(ex.id)).length;

      const section = document.createElement("section");
      section.className = "topic-section";
      section.setAttribute("aria-label", `Tema ${this.topicLabel(topic)}`);
      section.innerHTML = `
        <div class="topic-section-head">
          <span class="topic-index" aria-hidden="true">${groupIndex}</span>
          <h2 class="topic-section-title"></h2>
          <span class="topic-section-count">${solvedInTopic}/${exercises.length} resueltos</span>
        </div>
        <div class="topics-grid"></div>
      `;
      section.querySelector(".topic-section-title").textContent = this.topicLabel(topic);
      const grid = section.querySelector(".topics-grid");

      exercises.forEach((ex) => {
        const isSolved = solved.has(ex.id);
        const isActive = this.currentExercise && this.currentExercise.id === ex.id;
        const card = document.createElement("article");
        card.className = "topic-node";
        if (isActive) card.classList.add("active");
        if (isSolved) card.classList.add("solved");

        card.innerHTML = `
          <div class="topic-node-head">
            <span class="topic-node-num">Ejercicio ${Number(ex.number) || ""}</span>
            <span class="chip">${this.escapeHtml(ex.difficulty || "Inicial")}</span>
            ${isSolved ? '<span class="chip chip-success"><svg class="icon"><use href="#i-check"/></svg>Resuelto</span>' : ""}
            ${isActive && !isSolved ? '<span class="chip chip-primary">En curso</span>' : ""}
          </div>
          <h3 class="topic-node-title">${this.escapeHtml(ex.title)}</h3>
          <p class="topic-node-prompt">${this.escapeHtml(ex.prompt)}</p>
          <div class="topic-node-foot">
            <span class="topic-node-points">+${Number(ex.points) || 0} pts</span>
            <button class="btn ${isSolved ? "btn-secondary" : "btn-primary"} btn-sm">
              ${isSolved ? "Repasar" : "Resolver"}
              <svg class="icon"><use href="#i-arrow"/></svg>
            </button>
          </div>
        `;
        const btn = card.querySelector("button");
        btn.setAttribute("aria-label", `Resolver ejercicio ${ex.number}: ${ex.title} en el laboratorio`);
        btn.addEventListener("click", () => {
          this.selectExercise(ex.id);
          this.navigateTo("screen-p3");
        });
        grid.appendChild(card);
      });

      container.appendChild(section);
    });

    // Resumen global de progreso (del lenguaje activo)
    const total = this.exercisesList.length;
    const done = this.exercisesList.filter((ex) => solved.has(ex.id)).length;
    const countEl = document.getElementById("map-progress-count");
    const fillEl = document.getElementById("map-progress-fill");
    if (countEl) countEl.textContent = `${done}/${total}`;
    if (fillEl) fillEl.style.width = total ? `${Math.round((done / total) * 100)}%` : "0%";
  }

  // ---------------------------------------------------------------------------
  // Laboratorio (P3)
  // ---------------------------------------------------------------------------

  // Selecciona un ejercicio para el laboratorio
  selectExercise(exerciseId) {
    const ex = this.exercisesList.find((e) => e.id === exerciseId);
    if (!ex) return;
    this.currentExercise = ex;

    const titleEl = document.getElementById("current-exercise-title");
    const promptEl = document.getElementById("current-exercise-prompt");
    const metaEl = document.getElementById("current-exercise-meta");
    if (titleEl) titleEl.textContent = `Ejercicio ${ex.number}: ${ex.title}`;
    if (promptEl) promptEl.textContent = ex.prompt;
    if (metaEl) {
      const solved = this.getSolvedIds().has(ex.id);
      metaEl.innerHTML = `
        <span class="chip chip-primary">${this.escapeHtml(this.topicLabel(ex.topic))}</span>
        <span class="chip">${this.escapeHtml(ex.difficulty || "Inicial")}</span>
        <span class="chip">+${Number(ex.points) || 0} pts</span>
        ${solved ? '<span class="chip chip-success"><svg class="icon"><use href="#i-check"/></svg>Resuelto</span>' : ""}
      `;
    }

    if (window.codeEditorHelper) {
      window.codeEditorHelper.setCode(ex.initial_code || "");
    }
    // Un reto distinto empieza con una conversacion limpia con Socrates
    if (this.chatExerciseId !== ex.id) {
      this.chatExerciseId = ex.id;
      this.resetChat();
    }
    this.setConsole("idle", IDLE_CONSOLE_TEXT, "En tu navegador · límite 4 s");
    this.renderTestResults(null);
    this.lastTestFeedback = "";
    this.consecutiveErrors = 0;

    if (this.currentScreen === "screen-p2") {
      this.renderTopicsTree();
    }
  }

  resetChat() {
    const chat = document.getElementById("socratic-chat");
    if (!chat) return;
    chat.innerHTML = "";
    const bubble = document.createElement("div");
    bubble.className = "chat-bubble socrates";
    bubble.textContent = "Hola. Lee con atención el reto. Cuando escribas tu código, ejecútalo para probarlo o pídeme una pista si algo no queda claro.";
    chat.appendChild(bubble);
  }

  // Cambia el texto y el estado visual de la consola
  setConsole(state, text, statusText) {
    const consoleEl = document.getElementById("console-output");
    const statusEl = document.getElementById("console-status");
    if (consoleEl) {
      consoleEl.dataset.state = state;
      consoleEl.textContent = text;
    }
    if (statusEl) {
      statusEl.dataset.state = state;
      statusEl.textContent = statusText;
    }
  }

  // Los motores avisan cuando descargan o terminan de cargar para que el alumno sepa que esta pasando
  bindRunnerStatus() {
    if (!window.Runners) return;
    Object.values(window.Runners.all).forEach((runner) => {
      runner.onStatus = (state, text) => {
        const statusEl = document.getElementById("console-status");
        const info = this.languageInfo();
        if (!statusEl || runner.id !== info.runtime) return;
        if (state === "loading" || state === "error") {
          statusEl.dataset.state = state === "loading" ? "running" : "error";
          statusEl.textContent = text;
        } else if (state === "ready" && !this.running) {
          statusEl.dataset.state = "online";
          statusEl.textContent = `${runner.label} listo`;
        }
      };
    });
  }

  // Pinta la lista de pruebas debajo de la consola
  renderTestResults(grade) {
    const box = document.getElementById("test-results");
    if (!box) return;
    if (!grade || !grade.total) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    const allPassed = grade.passed;
    box.hidden = false;
    box.innerHTML = "";

    const summary = document.createElement("div");
    summary.className = "test-summary";
    summary.dataset.state = allPassed ? "pass" : "fail";
    summary.textContent = allPassed
      ? `Pruebas superadas: ${grade.passedCount}/${grade.total}`
      : `Pruebas: ${grade.passedCount}/${grade.total} superadas`;
    box.appendChild(summary);

    const list = document.createElement("ul");
    list.className = "test-list";
    grade.results.forEach((r) => {
      const li = document.createElement("li");
      li.className = `test-item ${r.passed ? "pass" : "fail"}`;
      li.innerHTML = `<svg class="icon"><use href="#${r.passed ? "i-check" : "i-x"}"/></svg><span><span class="test-name"></span><span class="test-msg" hidden></span></span>`;
      li.querySelector(".test-name").textContent = r.name + (r.hidden ? " (prueba oculta)" : "");
      if (!r.passed && r.message) {
        const msg = li.querySelector(".test-msg");
        msg.textContent = r.message;
        msg.hidden = false;
      }
      list.appendChild(li);
    });
    box.appendChild(list);
  }

  errorKind(text) {
    const match = String(text || "").match(/\b([A-Z][A-Za-z]+Error)\b/);
    if (match) return match[1];
    if (/Error de SQL/i.test(text)) return "SQLError";
    return "";
  }

  // Ejecuta el codigo en el navegador (Web Worker) y evalua las pruebas del reto
  async runCode() {
    if (!this.currentExercise || this.running) return;
    const exercise = this.currentExercise;
    const info = this.languageInfo(exercise.language);
    const runner = window.Runners && window.Runners.get(info.runtime);
    const code = window.codeEditorHelper ? window.codeEditorHelper.getCode() : "";
    const runBtn = document.getElementById("run-code-btn");

    if (!runner) {
      this.setConsole("error", `No hay un motor de ejecución para ${info.name}.`, "Sin motor");
      return;
    }

    this.running = true;
    if (runBtn) runBtn.setAttribute("aria-busy", "true");
    this.setConsole("running", "Ejecutando…", "Ejecutando…");
    this.renderTestResults(null);

    try {
      const main = await runner.run(code, { setup: exercise.setup || "", timeoutMs: RUN_TIMEOUT_MS });
      if (main.cancelled) return;
      if (main.loadFailed) {
        this.setConsole("error", main.stderr, "Sin conexión");
        return;
      }

      const seconds = (main.ms / 1000).toFixed(3);
      let passed = false;
      let grade = null;
      this.lastTestFeedback = "";

      if (main.ok) {
        this.setConsole("success", `Ejecución exitosa (${seconds}s):\n${main.stdout || "(Sin salida de texto)"}`, `Ejecutado · ${seconds}s`);
        if (exercise.tests && exercise.tests.length) {
          grade = await window.Grader.grade(exercise, code, runner, { timeoutMs: RUN_TIMEOUT_MS });
          passed = grade.passed;
          this.renderTestResults(grade);
          this.lastTestFeedback = grade.results
            .filter((r) => !r.passed)
            .map((r) => `- ${r.name}${r.message ? ": " + r.message : ""}`)
            .join("\n");
          if (!passed) {
            const statusEl = document.getElementById("console-status");
            if (statusEl) {
              statusEl.dataset.state = "error";
              statusEl.textContent = `${grade.passedCount}/${grade.total} pruebas`;
            }
          }
        } else {
          passed = true;
        }
      } else {
        this.setConsole(
          "error",
          `Error al ejecutar (${seconds}s):\n${main.stderr || main.stdout}`,
          main.timedOut ? "Tiempo agotado" : "Error"
        );
      }

      this.announceRunResult(main, grade, passed);
      this.consecutiveErrors = passed ? 0 : this.consecutiveErrors + 1;

      await this.submitAttempt(exercise, code, passed, grade, main);

      // Autointervencion socratica tras 3 fallos consecutivos
      if (this.consecutiveErrors >= 3) {
        this.requestSocraticHint();
      }
    } catch (e) {
      console.warn("Error ejecutando el codigo:", e);
      this.setConsole("error", "No se pudo ejecutar el código: " + e.message, "Error");
    } finally {
      this.running = false;
      if (runBtn) runBtn.removeAttribute("aria-busy");
    }
  }

  // Mensajes por voz y sonidos segun el resultado
  announceRunResult(main, grade, passed) {
    const voice = window.voiceInterface;
    if (!voice) return;
    if (passed) {
      voice.playEarcon("success");
      voice.speak(grade ? "¡Excelente! Pasaron todas las pruebas." : "Código ejecutado con éxito.");
    } else if (main.ok && grade) {
      voice.playEarcon("error");
      voice.speak(`Pasaron ${grade.passedCount} de ${grade.total} pruebas. Puedes decir: dame una pista.`);
    } else {
      voice.playEarcon("error");
      voice.speak("Se detectó un error. Puedes decir: dame una pista.");
    }
  }

  // Registra el intento en el servidor: puntos, mascota y seguimiento docente
  async submitAttempt(exercise, code, passed, grade, main) {
    try {
      const wasSolved = this.getSolvedIds().has(exercise.id);
      const previousStage = this.userProfile && this.userProfile.pet_stage;
      const data = await this.api("/api/attempts", {
        method: "POST",
        body: {
          exercise_id: exercise.id,
          passed,
          tests_passed: grade ? grade.passedCount : 0,
          tests_total: grade ? grade.total : 0,
          error_type: main.timedOut ? "timeout" : this.errorKind(main.stderr) || (main.ok && !passed ? "pruebas" : ""),
          code
        }
      });

      if (data.profile) this.userProfile = data.profile;
      if (data.pet_state) this.updatePetUI(data.pet_state.stage_key, data.pet_state);

      if (data.first_solve && !wasSolved) {
        this.celebratePet();
        if (data.pet_state && previousStage && data.pet_state.stage_key !== previousStage) {
          this.showToast(`¡Tu mascota evolucionó a ${data.pet_state.stage_name || data.pet_state.stage_key}!`);
        } else {
          this.showToast(`¡Reto resuelto! +${data.points_awarded} pts`);
        }
        this.markExerciseSolvedInHeader();
      }
    } catch (e) {
      console.warn("No se pudo registrar el intento:", e);
    }
  }

  // Agrega la etiqueta "Resuelto" al reto actual sin reiniciar el editor
  markExerciseSolvedInHeader() {
    const metaEl = document.getElementById("current-exercise-meta");
    if (!metaEl || metaEl.querySelector(".chip-success")) return;
    metaEl.insertAdjacentHTML("beforeend", '<span class="chip chip-success"><svg class="icon"><use href="#i-check"/></svg>Resuelto</span>');
  }

  // Solicita pista al Tutor Socratico (IA o motor local)
  async requestSocraticHint(question = "") {
    if (!this.currentExercise || this.hintBusy) return;
    question = typeof question === "string" ? question.trim() : "";
    this.hintBusy = true;
    const code = window.codeEditorHelper ? window.codeEditorHelper.getCode() : "";
    const consoleEl = document.getElementById("console-output");
    const lastOutput = consoleEl.dataset.state === "idle" ? "" : consoleEl.textContent;
    const hintBtn = document.getElementById("hint-btn");

    const chatBox = document.getElementById("socratic-chat");
    if (question) {
      const mine = document.createElement("div");
      mine.className = "chat-bubble user";
      mine.textContent = question;
      chatBox.appendChild(mine);
    }
    const thinkingBubble = document.createElement("div");
    thinkingBubble.className = "chat-bubble socrates thinking";
    thinkingBubble.textContent = "Sócrates está analizando tu código";
    chatBox.appendChild(thinkingBubble);
    chatBox.scrollTop = chatBox.scrollHeight;
    if (hintBtn) hintBtn.setAttribute("aria-busy", "true");

    try {
      const data = await this.api("/api/socratic-hint", {
        method: "POST",
        body: {
          exercise_id: this.currentExercise.id,
          user_code: code,
          execution_output: lastOutput,
          test_feedback: this.lastTestFeedback,
          consecutive_errors: this.consecutiveErrors,
          user_emotion: this.consecutiveErrors >= 3 ? "frustrado" : "curioso",
          question
        }
      });
      thinkingBubble.classList.remove("thinking");
      thinkingBubble.textContent = data.hint;
      if (data.level > 1) thinkingBubble.setAttribute("title", `Pista ${data.level}`);

      // Lectura por voz de la pista
      if (window.voiceInterface && window.voiceInterface.autoReadHints !== false) {
        window.voiceInterface.speak(data.hint);
      }
    } catch (e) {
      thinkingBubble.classList.remove("thinking");
      thinkingBubble.textContent = "Revisa los últimos cambios de tu código paso a paso. ¿Recuerdas qué operación necesitabas realizar primero?";
    } finally {
      this.hintBusy = false;
      chatBox.scrollTop = chatBox.scrollHeight;
      if (hintBtn) hintBtn.removeAttribute("aria-busy");
    }
  }

  // ---------------------------------------------------------------------------
  // Mascota
  // ---------------------------------------------------------------------------

  // Actualiza la mascota en el Workspace, la barra lateral y el Santuario
  updatePetUI(stageKey, petData = null) {
    const stageIndex = Math.max(0, PET_STAGES.findIndex((s) => s.key === stageKey));
    const stage = PET_STAGES[stageIndex];
    const imgPath = `/static/img/mascota/${stage.key}.webp`;

    const petImg = document.getElementById("workspace-pet-img");
    const petStageText = document.getElementById("workspace-pet-stage");
    const petMoodText = document.getElementById("workspace-pet-mood");
    const petDescText = document.getElementById("workspace-pet-desc");

    if (petImg) {
      petImg.src = imgPath;
      petImg.alt = `Mascota virtual en fase ${stage.name}`;
    }
    if (petStageText) petStageText.textContent = stage.name;
    if (petData) {
      if (petMoodText) petMoodText.textContent = `Estado de ánimo: ${this.capitalize(petData.mood)}`;
      if (petDescText) petDescText.textContent = petData.norman_reflection || petData.description;
    }

    // Progreso hacia la siguiente fase
    const points = (this.userProfile && this.userProfile.progress && this.userProfile.progress.points) || 0;
    const next = PET_STAGES[stageIndex + 1];
    const pct = next ? Math.min(100, Math.round(((points - stage.min) / (next.min - stage.min)) * 100)) : 100;
    const nextText = next ? `${Math.max(0, next.min - points)} pts para ${next.short}` : "Fase máxima alcanzada";

    const sidebarImg = document.getElementById("sidebar-pet-img");
    const sidebarStage = document.getElementById("sidebar-pet-stage");
    const sidebarBar = document.getElementById("sidebar-xp-bar");
    const sidebarText = document.getElementById("sidebar-xp-text");
    if (sidebarImg) sidebarImg.src = imgPath;
    if (sidebarStage) sidebarStage.textContent = stage.name;
    if (sidebarBar) {
      sidebarBar.setAttribute("aria-valuenow", String(Math.max(0, pct)));
      sidebarBar.querySelector(".progress-fill").style.width = `${Math.max(0, pct)}%`;
    }
    if (sidebarText) sidebarText.textContent = `${points} pts · ${nextText}`;

    const sancImg = document.getElementById("sanctuary-pet-img");
    const sancStage = document.getElementById("sanctuary-stage");
    const sancDesc = document.getElementById("sanctuary-desc");
    const sancPoints = document.getElementById("sanctuary-points");
    const sancNext = document.getElementById("sanctuary-next");
    const sancFill = document.getElementById("sanctuary-xp-fill");
    if (sancImg) {
      sancImg.src = imgPath;
      sancImg.alt = stage.name;
    }
    if (sancStage) sancStage.textContent = stage.name;
    if (sancDesc) sancDesc.textContent = (petData && petData.norman_reflection) || stage.reflection;
    if (sancPoints) sancPoints.textContent = `${points} pts`;
    if (sancNext) sancNext.textContent = nextText;
    if (sancFill) sancFill.style.width = `${Math.max(0, pct)}%`;

    // Galeria de fases: alcanzadas, actual y bloqueadas
    document.querySelectorAll(".stage-card").forEach((card) => {
      const idx = PET_STAGES.findIndex((s) => s.key === card.dataset.stage);
      card.classList.toggle("current", idx === stageIndex);
      card.classList.toggle("reached", idx < stageIndex);
      card.classList.toggle("locked", idx > stageIndex);
    });
  }

  // Pequena animacion de celebracion de la mascota
  celebratePet() {
    const petImg = document.getElementById("workspace-pet-img");
    if (!petImg) return;
    petImg.classList.remove("celebrate");
    void petImg.offsetWidth;
    petImg.classList.add("celebrate");
  }

  // Notificacion visual breve (la voz ya anuncia los eventos importantes)
  showToast(message) {
    const region = document.getElementById("toast-region");
    if (!region) return;
    const toast = document.createElement("div");
    toast.className = "toast";
    toast.innerHTML = '<svg class="icon"><use href="#i-check"/></svg><span></span>';
    toast.querySelector("span").textContent = message;
    region.appendChild(toast);
    setTimeout(() => {
      toast.classList.add("leaving");
      setTimeout(() => toast.remove(), 300);
    }, 3200);
  }

  // ---------------------------------------------------------------------------
  // Utilidades
  // ---------------------------------------------------------------------------

  capitalize(text) {
    return text ? String(text).charAt(0).toUpperCase() + String(text).slice(1) : "";
  }

  escapeHtml(text) {
    return String(text == null ? "" : text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  initials(name) {
    return String(name || "?")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p.charAt(0).toUpperCase())
      .join("");
  }
}

window.socratesApp = null;
document.addEventListener("DOMContentLoaded", () => {
  window.socratesApp = new SocratesApp();
});
