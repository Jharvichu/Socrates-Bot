// Ejecutor de SQL en el navegador con sql.js (SQLite compilado a WebAssembly).
const SQLJS_BASE = "https://cdn.jsdelivr.net/npm/sql.js@1.10.3/dist/";
importScripts(SQLJS_BASE + "sql-wasm.js");

let SQL = null;

function formatTable(columns, values) {
  const cells = values.map((row) => row.map((v) => (v === null ? "NULL" : String(v))));
  const widths = columns.map((c, i) => Math.max(String(c).length, ...cells.map((r) => r[i].length)));
  const line = (row) => row.map((c, i) => String(c).padEnd(widths[i])).join(" | ");
  const sep = widths.map((w) => "-".repeat(w)).join("-+-");
  return [line(columns), sep, ...cells.map(line)].join("\n");
}

self.onmessage = async (event) => {
  const msg = event.data;

  if (msg.type === "init") {
    try {
      SQL = await initSqlJs({ locateFile: (file) => SQLJS_BASE + file });
      self.postMessage({ type: "ready" });
    } catch (err) {
      self.postMessage({ type: "init-error", error: String(err) });
    }
    return;
  }

  if (msg.type === "run") {
    const started = performance.now();
    let ok = true;
    let stdout = "";
    let errorText = "";
    let columns = [];
    let rows = [];
    // Cada ejecucion parte de una base de datos nueva con las tablas de ejemplo del reto
    const db = new SQL.Database();
    try {
      if (msg.setup) db.exec(String(msg.setup));
      const results = db.exec(String(msg.code));
      if (results.length) {
        const last = results[results.length - 1];
        columns = last.columns;
        rows = last.values;
        stdout = formatTable(columns, rows) + `\n\n(${rows.length} ${rows.length === 1 ? "fila" : "filas"})\n`;
      } else {
        stdout = "La consulta se ejecutó, pero no devolvió filas.\n";
      }
    } catch (err) {
      ok = false;
      errorText = "Error de SQL: " + (err && err.message ? err.message : String(err));
    } finally {
      db.close();
    }

    self.postMessage({
      type: "result",
      id: msg.id,
      result: { ok, stdout, stderr: errorText, columns, rows, ms: Math.round(performance.now() - started) },
    });
  }
};
