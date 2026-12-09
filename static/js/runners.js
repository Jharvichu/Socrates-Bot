// Ejecutores de codigo del navegador. El codigo del alumno nunca llega al servidor:
// corre en un Web Worker propio que se puede terminar si se cuelga (bucle infinito).
//
// Interfaz comun de cada runner:
//   runner.prepare()          -> Promise que se cumple cuando el motor esta listo
//   runner.run(code, opts)    -> Promise<{ ok, stdout, stderr, timedOut, ms, columns?, rows? }>
//     opts: { stdin, setup, timeoutMs }

class WorkerRunner {
  constructor({ id, label, workerUrl, sizeHint, freshPerRun = false }) {
    this.id = id;
    this.label = label;
    this.workerUrl = workerUrl;
    this.sizeHint = sizeHint || "";
    this.freshPerRun = freshPerRun;
    this.worker = null;
    this.readyPromise = null;
    this.pending = new Map();
    this.nextId = 1;
    this.onStatus = null; // callback(estado, texto)
  }

  _status(state, text) {
    if (typeof this.onStatus === "function") this.onStatus(state, text);
  }

  _spawn() {
    this._teardown();
    const worker = new Worker(this.workerUrl);
    this.worker = worker;
    this.readyPromise = new Promise((resolve, reject) => {
      worker.onmessage = (event) => {
        const msg = event.data;
        if (msg.type === "ready") {
          resolve();
        } else if (msg.type === "init-error") {
          this.readyPromise = null;
          reject(new Error(msg.error));
        } else if (msg.type === "result") {
          const done = this.pending.get(msg.id);
          if (done) {
            this.pending.delete(msg.id);
            done(msg.result);
          }
        }
      };
      worker.onerror = (event) => {
        this.readyPromise = null;
        reject(new Error(event.message || "No se pudo iniciar el motor"));
      };
      worker.postMessage({ type: "init" });
    });
    return this.readyPromise;
  }

  _teardown() {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.readyPromise = null;
    // Cualquier ejecucion pendiente se descarta
    this.pending.forEach((done) => done({ ok: false, stdout: "", stderr: "Ejecución cancelada.", ms: 0, cancelled: true }));
    this.pending.clear();
  }

  // Descarga e inicia el motor (la primera vez de Python pesa unos 10 MB; despues queda en cache)
  async prepare() {
    if (this.readyPromise) return this.readyPromise;
    this._status("loading", `Cargando ${this.label}${this.sizeHint ? " (" + this.sizeHint + ", solo la primera vez)" : ""}…`);
    try {
      await this._spawn();
      this._status("ready", `${this.label} listo`);
    } catch (err) {
      this._status("error", `No se pudo cargar ${this.label}. Revisa tu conexión.`);
      throw err;
    }
    return this.readyPromise;
  }

  async run(code, opts = {}) {
    const timeoutMs = opts.timeoutMs || 4000;
    try {
      if (this.freshPerRun || !this.worker) {
        if (this.freshPerRun) this._teardown();
        await this.prepare();
      } else {
        await this.readyPromise;
      }
    } catch (err) {
      return { ok: false, stdout: "", stderr: `No se pudo cargar el motor de ${this.label}: ${err.message}`, ms: 0, loadFailed: true };
    }

    const worker = this.worker;
    const id = this.nextId++;

    return new Promise((resolve) => {
      let finished = false;
      const finish = (result) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (this.freshPerRun) this._teardown();
        resolve(result);
      };
      this.pending.set(id, finish);

      // Si se excede el tiempo se termina el worker; el motor se reinicia en la siguiente ejecucion
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this._teardown();
        finish({
          ok: false,
          stdout: "",
          stderr: `Tiempo límite excedido (${timeoutMs / 1000} s). Es probable que tu bucle nunca termine.`,
          timedOut: true,
          ms: timeoutMs,
        });
      }, timeoutMs);

      worker.postMessage({ type: "run", id, code, stdin: opts.stdin || "", setup: opts.setup || "" });
    });
  }
}

const RUNNERS = {
  python: new WorkerRunner({ id: "python", label: "Python", workerUrl: "/static/js/workers/python.worker.js", sizeHint: "≈10 MB" }),
  javascript: new WorkerRunner({ id: "javascript", label: "JavaScript", workerUrl: "/static/js/workers/javascript.worker.js", freshPerRun: true }),
  sql: new WorkerRunner({ id: "sql", label: "SQL", workerUrl: "/static/js/workers/sql.worker.js", sizeHint: "≈1 MB" }),
};

window.Runners = {
  get(runtime) {
    return RUNNERS[runtime] || null;
  },
  all: RUNNERS,
};
