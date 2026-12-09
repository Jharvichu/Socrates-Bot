// Ejecutor de Python en el navegador (Pyodide = CPython compilado a WebAssembly).
// Corre en un Web Worker: si el codigo se cuelga, la pagina lo termina sin afectar al resto.
const PYODIDE_BASE = "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/";
importScripts(PYODIDE_BASE + "pyodide.js");

let pyodide = null;

// Quita del traceback los marcos internos de Pyodide para mostrar solo el codigo del alumno
function cleanTraceback(message) {
  const lines = String(message).split("\n");
  const start = lines.findIndex((l) => l.includes('File "<exec>"'));
  if (start === -1) return lines.filter((l) => !l.includes("/lib/python") && !l.includes("_pyodide")).join("\n").trim();
  return ["Traceback (most recent call last):", ...lines.slice(start)].join("\n").trim();
}

self.onmessage = async (event) => {
  const msg = event.data;

  if (msg.type === "init") {
    try {
      pyodide = await loadPyodide({ indexURL: PYODIDE_BASE });
      self.postMessage({ type: "ready" });
    } catch (err) {
      self.postMessage({ type: "init-error", error: String(err) });
    }
    return;
  }

  if (msg.type === "run") {
    const out = [];
    const errs = [];
    const started = performance.now();
    const stdinLines = String(msg.stdin || "").split("\n");
    let stdinIndex = 0;

    pyodide.setStdout({ batched: (s) => out.push(s) });
    pyodide.setStderr({ batched: (s) => errs.push(s) });
    pyodide.setStdin({ stdin: () => (stdinIndex < stdinLines.length ? stdinLines[stdinIndex++] : undefined) });

    let ok = true;
    let errorText = "";
    // Cada ejecucion usa un espacio de nombres nuevo para que las pruebas no se contaminen entre si
    const globals = pyodide.globals.get("dict")();
    try {
      await pyodide.runPythonAsync(String(msg.code), { globals });
    } catch (err) {
      ok = false;
      errorText = cleanTraceback(err && err.message ? err.message : err);
    } finally {
      globals.destroy();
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
