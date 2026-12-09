// Corrector de pruebas. Evalua el codigo del alumno contra las pruebas definidas en cada reto.
//
// Tipos de prueba (campo "type"):
//   code_regex     -> el codigo fuente contiene un patron (estructura: if, for, def...)
//   stdout_equals  -> la salida es exactamente "expected"
//   stdout_contains-> la salida contiene "expected"
//   stdout_regex   -> la salida cumple "pattern"
//   rows_equal     -> (SQL) las filas devueltas son iguales a "expected"
// Opciones de las pruebas que ejecutan codigo:
//   replace: [buscar, reemplazar]  prueba con otros valores cambiando una linea del codigo
//   append: "codigo"               agrega una llamada al final (por ejemplo, print(f(5)))
//   stdin: "texto"                 entrada simulada
//   last_line: true                solo se compara la ultima linea de la salida
//   hidden: true                   no revela el valor esperado
//   hint: "texto"                  pista que se muestra si falla

const Grader = (() => {
  const normalizeText = (s) =>
    String(s || "")
      .replace(/\r/g, "")
      .split("\n")
      .map((l) => l.replace(/\s+$/, ""))
      .join("\n")
      .trim();

  const lastLine = (s) => {
    const lines = normalizeText(s).split("\n").filter((l) => l.trim() !== "");
    return lines.length ? lines[lines.length - 1].trim() : "";
  };

  const shorten = (s, n = 70) => {
    const text = String(s).replace(/\s*\n\s*/g, " ⏎ ");
    return text.length > n ? text.slice(0, n - 1) + "…" : text;
  };

  const sameCell = (a, b) => {
    if (typeof a === "number" || typeof b === "number") {
      const x = Number(a);
      const y = Number(b);
      return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) < 1e-6;
    }
    return String(a).trim() === String(b).trim();
  };

  const rowKey = (row) => JSON.stringify(row.map((c) => (typeof c === "number" ? Number(c.toFixed(6)) : String(c).trim())));

  function compareRows(actual, expected, ordered) {
    if (actual.length !== expected.length) return false;
    let a = actual;
    let e = expected;
    if (!ordered) {
      a = [...actual].sort((x, y) => rowKey(x).localeCompare(rowKey(y)));
      e = [...expected].sort((x, y) => rowKey(x).localeCompare(rowKey(y)));
    }
    return a.every((row, i) => row.length === e[i].length && row.every((cell, j) => sameCell(cell, e[i][j])));
  }

  function failureMessage(test, detail) {
    if (test.hidden) return test.hint || "No funcionó con otros valores de prueba.";
    return [detail, test.hint].filter(Boolean).join(" · ");
  }

  async function runOne(test, exercise, code, runner, timeoutMs) {
    if (test.type === "code_regex") {
      const regex = new RegExp(test.pattern, test.flags || "m");
      const found = regex.test(code);
      const passed = test.negate ? !found : found;
      return { passed, message: passed ? "" : failureMessage(test, "") };
    }

    // Pruebas que ejecutan el codigo
    let source = code;
    if (test.replace) {
      const [find, repl] = test.replace;
      if (!source.includes(find)) {
        return {
          passed: false,
          message: `No pude probar tu solución con otros valores. Conserva la línea «${find}».`,
        };
      }
      source = source.replace(find, repl);
    }
    if (test.append) source += "\n" + test.append;

    const res = await runner.run(source, { stdin: test.stdin || "", setup: exercise.setup || "", timeoutMs });
    if (res.timedOut) return { passed: false, message: "Tardó demasiado en ejecutarse." };
    if (!res.ok) {
      const lines = String(res.stderr || "Error").trim().split("\n");
      return { passed: false, message: failureMessage(test, "Error: " + lines[lines.length - 1]) };
    }

    if (test.type === "rows_equal") {
      const passed = compareRows(res.rows || [], test.expected || [], !!test.ordered);
      const got = (res.rows || []).length;
      const detail = test.hidden ? "" : `Obtuviste ${got} ${got === 1 ? "fila" : "filas"}; se esperaban ${test.expected.length}.`;
      return { passed, message: passed ? "" : failureMessage(test, detail) };
    }

    const output = test.last_line ? lastLine(res.stdout) : normalizeText(res.stdout);
    let passed = false;
    if (test.type === "stdout_equals") passed = output === normalizeText(test.expected);
    else if (test.type === "stdout_contains") passed = output.includes(normalizeText(test.expected));
    else if (test.type === "stdout_regex") passed = new RegExp(test.pattern, test.flags || "m").test(output);

    let detail = "";
    if (!passed && !test.hidden) {
      const expected = test.expected !== undefined ? `Esperaba «${shorten(test.expected)}». ` : "";
      detail = `${expected}Obtuviste «${shorten(output || "(sin salida)")}».`;
    }
    return { passed, message: passed ? "" : failureMessage(test, detail) };
  }

  async function grade(exercise, code, runner, { timeoutMs = 4000 } = {}) {
    const tests = exercise.tests || [];
    const results = [];
    for (const test of tests) {
      let outcome;
      try {
        outcome = await runOne(test, exercise, code, runner, timeoutMs);
      } catch (err) {
        outcome = { passed: false, message: "No se pudo evaluar esta prueba." };
      }
      results.push({ name: test.name, hidden: !!test.hidden, ...outcome });
    }
    const passedCount = results.filter((r) => r.passed).length;
    return { total: results.length, passedCount, passed: results.length > 0 && passedCount === results.length, results };
  }

  return { grade };
})();

window.Grader = Grader;
