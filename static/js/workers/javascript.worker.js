// Ejecutor de JavaScript en un Web Worker aislado de la pagina.
// El runner crea un worker nuevo por ejecucion, asi que ningun estado se filtra entre pruebas.

function format(value) {
  if (typeof value === "string") return value;
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (typeof value === "function") return `[Function: ${value.name || "anonymous"}]`;
  if (typeof value === "object") {
    try {
      if (Array.isArray(value)) return value.length ? `[ ${value.map(formatInner).join(", ")} ]` : "[]";
      return JSON.stringify(value);
    } catch (e) {
      return String(value);
    }
  }
  return String(value);
}

function formatInner(value) {
  return typeof value === "string" ? `'${value}'` : format(value);
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

self.onmessage = async (event) => {
  const msg = event.data;
  if (msg.type === "init") {
    self.postMessage({ type: "ready" });
    return;
  }

  if (msg.type === "run") {
    const out = [];
    const errs = [];
    const started = performance.now();
    const write = (target) => (...args) => target.push(args.map(format).join(" "));
    self.console = { log: write(out), info: write(out), debug: write(out), warn: write(errs), error: write(errs) };

    let ok = true;
    let errorText = "";
    try {
      // new AsyncFunction permite usar await en el nivel superior y aisla las variables
      await new AsyncFunction(String(msg.code))();
    } catch (err) {
      ok = false;
      errorText = err && err.name ? `${err.name}: ${err.message}` : String(err);
    }

    self.postMessage({
      type: "result",
      id: msg.id,
      result: {
        ok,
        stdout: out.length ? out.join("\n") + "\n" : "",
        stderr: ok ? errs.join("\n") : errorText,
        ms: Math.round(performance.now() - started),
      },
    });
  }
};
