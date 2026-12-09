// Ajustes de voz, pantalla y editor. Se aplican al instante, se guardan en el navegador
// (para verse antes de iniciar sesion) y en la cuenta (para seguirte a otros equipos).
const AppSettings = (() => {
  const STORAGE_KEY = "socrates.settings.v1";
  const SAVE_DELAY_MS = 700;
  const FONT_SCALES = [1, 1.15, 1.3, 1.5];

  const DEFAULTS = {
    tts_speed: 1.0,
    tts_volume: 1.0,
    tts_pitch: 1.0,
    tts_voice: "",
    auto_read_hints: true,
    earcons: true,
    recognition_lang: "",
    high_contrast: false,
    font_scale: 1.0,
    text_spacing: false,
    reduce_motion: false,
    editor_font_size: 15
  };

  // Lista que se muestra en Ajustes: frases de ejemplo por pantalla
  const COMMAND_HELP = [
    { title: "En cualquier pantalla", items: [
      "Ir al mapa / laboratorio / mascota / sala dos / panel docente", "Volver", "¿Dónde estoy?", "Repite",
      "Silencio · Pausa · Continúa", "Apaga el micrófono",
      "Más rápido · Más lento · Velocidad normal", "Sube el volumen · Baja el volumen · Volumen al máximo",
      "Activa el alto contraste · Desactiva el alto contraste", "Letra más grande · Letra más pequeña",
      "Abre los ajustes · Cierra los ajustes", "Cambia a JavaScript · Usa SQL · Practica Python",
      "¿Cuántos puntos tengo? · ¿Cómo está mi mascota?", "¿Qué tareas tengo?"
    ] },
    { title: "Laboratorio", items: [
      "Ejecutar código", "Dame una pista · Lee la pista", "Lee el enunciado · Lee mi código · Lee el resultado",
      "Ejercicio tres · Siguiente ejercicio · Ejercicio anterior", "Reinicia el ejercicio",
      "Deshacer · Borra la última línea · Borra todo"
    ] },
    { title: "Dictado de código (Python, JavaScript y SQL)", items: [
      "Escribe variable edad igual a 15", "Escribe si edad mayor que 18 · Escribe si no · Salir del bloque",
      "Escribe imprimir texto Hola mundo", "Escribe para i en rango de 5", "Escribe definir función doble con n",
      "SQL: Escribe seleccionar nombre y ciudad de estudiantes", "SQL: Escribe donde nota mayor que 15",
      "SQL: Escribe ordenar por nota descendente · Escribe terminar consulta",
      "Modo dictado (todo lo que digas se escribe) · Terminar dictado"
    ] },
    { title: "Sala grupal", items: [
      "Entrar a la sala dos", "Ejecutar código (corre la pizarra de la sala)", "Escribe en el chat hola a todos",
      "Lee el chat", "¿Quién está en la sala?", "Cambia la sala a SQL"
    ] },
    { title: "Panel docente", items: [
      "¿Quién necesita ayuda?", "Abre la pestaña tareas · estudiantes · resumen · mis retos"
    ] }
  ];

  let app = null;
  let settings = { ...DEFAULTS };
  let saveTimer = null;
  let wired = false;
  let loggedIn = false;

  const $ = (id) => document.getElementById(id);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const voice = () => window.voiceInterface;

  // --- lectura / escritura local
  function readLocal() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    } catch (e) {
      return {};
    }
  }
  const writeLocal = () => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch (e) { /* modo privado */ }
  };

  function sanitize(raw) {
    const out = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS)) {
      if (raw[key] === undefined || raw[key] === null) continue;
      if (typeof DEFAULTS[key] === "boolean") out[key] = Boolean(raw[key]);
      else if (typeof DEFAULTS[key] === "string") out[key] = String(raw[key]);
      else if (Number.isFinite(Number(raw[key]))) out[key] = Number(raw[key]);
    }
    out.tts_speed = clamp(out.tts_speed, 0.5, 2);
    out.tts_volume = clamp(out.tts_volume, 0, 1);
    out.tts_pitch = clamp(out.tts_pitch, 0.5, 1.5);
    out.editor_font_size = Math.round(clamp(out.editor_font_size, 11, 26));
    if (!FONT_SCALES.includes(out.font_scale)) out.font_scale = 1;
    return out;
  }

  // ---------------------------------------------------------------------------
  // Aplicar al documento y a la voz
  // ---------------------------------------------------------------------------
  function apply() {
    const root = document.documentElement;
    const body = document.body;
    root.style.setProperty("--font-scale", String(settings.font_scale));
    root.style.setProperty("--editor-font", `${settings.editor_font_size / 16}rem`);
    body.classList.toggle("high-contrast", settings.high_contrast);
    body.classList.toggle("large-font", settings.font_scale > 1);
    body.classList.toggle("text-spacing", settings.text_spacing);
    body.classList.toggle("reduce-motion", settings.reduce_motion);

    const v = voice();
    if (v) {
      v.ttsSpeed = settings.tts_speed;
      v.ttsVolume = settings.tts_volume;
      v.ttsPitch = settings.tts_pitch;
      v.ttsVoiceName = settings.tts_voice;
      v.earconsEnabled = settings.earcons;
      v.autoReadHints = settings.auto_read_hints;
      if (v.setRecognitionLang) v.setRecognitionLang(settings.recognition_lang);
    }
    // El selector rapido de la barra superior sigue la velocidad actual
    const quick = $("tts-speed-select");
    if (quick) {
      const wanted = String(settings.tts_speed);
      let opt = Array.from(quick.options).find((o) => parseFloat(o.value) === settings.tts_speed);
      if (!opt) {
        opt = document.createElement("option");
        opt.value = wanted;
        opt.textContent = `${settings.tts_speed.toFixed(2).replace(/0$/, "")}x`;
        opt.dataset.custom = "1";
        quick.querySelectorAll("option[data-custom]").forEach((o) => o.remove());
        quick.appendChild(opt);
      }
      quick.value = opt.value;
    }
    if (app) app.syncToggleStates();
    syncControls();
  }

  // ---------------------------------------------------------------------------
  // API publica
  // ---------------------------------------------------------------------------
  function get(key) {
    return key ? settings[key] : { ...settings };
  }

  function set(partial, { persist = true } = {}) {
    settings = sanitize({ ...settings, ...partial });
    writeLocal();
    apply();
    if (persist && loggedIn) scheduleSave();
  }

  function reset() {
    settings = { ...DEFAULTS };
    writeLocal();
    apply();
    if (loggedIn) scheduleSave();
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, SAVE_DELAY_MS);
  }

  async function save() {
    if (!app || !loggedIn) return;
    try {
      const profileType = (app.userProfile && app.userProfile.profile_type) || "estandar";
      const accessibility = {};
      for (const key of Object.keys(DEFAULTS)) accessibility[key] = settings[key];
      app.userProfile = await app.api("/api/accessibility", {
        method: "POST",
        body: { profile_type: profileType, settings: accessibility }
      });
    } catch (e) {
      app.showToast("No se pudieron guardar los ajustes en tu cuenta");
    }
  }

  // Al iniciar sesion, la cuenta manda sobre lo guardado en este navegador
  function loadFromProfile(accessibility) {
    loggedIn = true;
    settings = sanitize({ ...DEFAULTS, ...(accessibility || {}) });
    writeLocal();
    apply();
  }

  function init(appInstance) {
    app = appInstance;
    settings = sanitize(readLocal());
    wire();
    apply();
  }

  // ---------------------------------------------------------------------------
  // Pantalla de ajustes
  // ---------------------------------------------------------------------------
  function fillVoices() {
    const select = $("st-voice");
    if (!select || !window.speechSynthesis) return;
    const all = window.speechSynthesis.getVoices();
    const spanish = all.filter((v) => /^es\b/i.test(v.lang));
    const list = spanish.length ? spanish : all;
    select.innerHTML = '<option value="">Automática (español)</option>';
    list.forEach((v) => {
      const opt = document.createElement("option");
      opt.value = v.name;
      opt.textContent = `${v.name} (${v.lang})`;
      select.appendChild(opt);
    });
    select.value = list.some((v) => v.name === settings.tts_voice) ? settings.tts_voice : "";
  }

  function syncControls() {
    if (!$("st-speed")) return;
    $("st-speed").value = settings.tts_speed;
    $("st-speed-out").textContent = `${settings.tts_speed.toFixed(2)}x`;
    $("st-volume").value = settings.tts_volume;
    $("st-volume-out").textContent = `${Math.round(settings.tts_volume * 100)}%`;
    $("st-pitch").value = settings.tts_pitch;
    $("st-pitch-out").textContent = settings.tts_pitch.toFixed(2);
    $("st-auto-hints").checked = settings.auto_read_hints;
    $("st-earcons").checked = settings.earcons;
    $("st-reclang").value = settings.recognition_lang;
    $("st-contrast").checked = settings.high_contrast;
    $("st-fontscale").value = String(settings.font_scale);
    $("st-spacing").checked = settings.text_spacing;
    $("st-motion").checked = settings.reduce_motion;
    $("st-editorfont").value = settings.editor_font_size;
    $("st-editorfont-out").textContent = `${settings.editor_font_size} px`;
  }

  function renderCommands() {
    const box = $("st-commands");
    if (!box || box.childElementCount) return;
    COMMAND_HELP.forEach((group) => {
      const det = document.createElement("details");
      const sum = document.createElement("summary");
      sum.textContent = group.title;
      const ul = document.createElement("ul");
      group.items.forEach((text) => {
        const li = document.createElement("li");
        li.textContent = text;
        ul.appendChild(li);
      });
      det.append(sum, ul);
      box.appendChild(det);
    });
  }

  function open() {
    const dialog = $("settings-dialog");
    if (!dialog) return;
    fillVoices();
    syncControls();
    renderCommands();
    if (!dialog.open) dialog.showModal();
  }

  function close() {
    const dialog = $("settings-dialog");
    if (dialog && dialog.open) dialog.close();
  }

  function stepFont(delta) {
    const i = FONT_SCALES.indexOf(settings.font_scale);
    const next = clamp(i + delta, 0, FONT_SCALES.length - 1);
    if (next === i) return false;
    set({ font_scale: FONT_SCALES[next] });
    return true;
  }

  function wire() {
    if (wired) return;
    wired = true;
    const on = (id, event, fn) => { const el = $(id); if (el) el.addEventListener(event, fn); };

    on("settings-btn", "click", open);
    on("st-speed", "input", (e) => set({ tts_speed: Number(e.target.value) }));
    on("st-volume", "input", (e) => set({ tts_volume: Number(e.target.value) }));
    on("st-pitch", "input", (e) => set({ tts_pitch: Number(e.target.value) }));
    on("st-voice", "change", (e) => set({ tts_voice: e.target.value }));
    on("st-auto-hints", "change", (e) => set({ auto_read_hints: e.target.checked }));
    on("st-earcons", "change", (e) => set({ earcons: e.target.checked }));
    on("st-reclang", "change", (e) => set({ recognition_lang: e.target.value }));
    on("st-contrast", "change", (e) => set({ high_contrast: e.target.checked }));
    on("st-fontscale", "change", (e) => set({ font_scale: Number(e.target.value) }));
    on("st-spacing", "change", (e) => set({ text_spacing: e.target.checked }));
    on("st-motion", "change", (e) => set({ reduce_motion: e.target.checked }));
    on("st-editorfont", "input", (e) => set({ editor_font_size: Number(e.target.value) }));
    on("st-reset", "click", () => {
      reset();
      if (app) app.showToast("Ajustes restablecidos");
    });
    on("st-test-voice", "click", () => {
      if (voice()) voice().speak("Así suena mi voz con tus ajustes. ¿Quieres que la cambiemos?");
    });

    const dialog = $("settings-dialog");
    if (dialog) {
      dialog.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => dialog.close()));
    }
    if (window.speechSynthesis) {
      window.speechSynthesis.addEventListener("voiceschanged", fillVoices);
    }
  }

  return { init, get, set, reset, open, close, stepFont, loadFromProfile, COMMAND_HELP };
})();
window.AppSettings = AppSettings;
