// Dictado de codigo por voz para JavaScript y SQL.
// Reutiliza el interprete de Python (frases habladas -> estructura) y traduce el resultado,
// de modo que las mismas frases sirven en los tres lenguajes:
//   "si edad mayor que 18" -> if (edad > 18) {      (JavaScript)
//   "seleccionar nombre de cursos" -> SELECT nombre\nFROM cursos   (SQL)
(() => {
  if (typeof VoiceInterface === "undefined") return;
  const proto = VoiceInterface.prototype;

  const STR_RE = /"(?:[^"\\]|\\.)*"/g;
  const AGG = { promedio: "AVG", suma: "SUM", total: "SUM", maximo: "MAX", minimo: "MIN", contar: "COUNT", cuenta: "COUNT" };
  const STOP = "y|como|de|donde|por|en|con|coma|mayor|menor|igual|distinto|diferente|es|punto|__AS__|__STR__";

  proto.currentLanguage = function () {
    return (this.app && this.app.language) || "python";
  };

  // ---------------------------------------------------------------------------
  // Punto de entrada: elige el traductor segun el lenguaje del reto
  // ---------------------------------------------------------------------------
  proto.translateDictation = function (c) {
    const lang = this.currentLanguage();
    if (lang === "javascript") return this.toJavaScript(c);
    if (lang === "sql") return this.toSql(c);
    return this.toPython(c);
  };

  // Aplica una transformacion solo fuera de los textos entre comillas
  const outsideStrings = (code, fn) => {
    let out = "";
    let last = 0;
    for (const m of code.matchAll(STR_RE)) {
      out += fn(code.slice(last, m.index)) + m[0];
      last = m.index + m[0].length;
    }
    return out + fn(code.slice(last));
  };

  // Separa argumentos por comas del nivel superior
  const splitArgs = (text) => {
    const parts = [];
    let depth = 0;
    let cur = "";
    for (const ch of text) {
      if ("([".includes(ch)) depth += 1;
      if (")]".includes(ch)) depth -= 1;
      if (ch === "," && depth === 0) { parts.push(cur.trim()); cur = ""; } else cur += ch;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts;
  };

  // ---------------------------------------------------------------------------
  // JavaScript
  // ---------------------------------------------------------------------------
  proto.jsExpr = function (expr) {
    return outsideStrings(expr, (s) =>
      s
        .replace(/\bTrue\b/g, "true")
        .replace(/\bFalse\b/g, "false")
        .replace(/\bNone\b/g, "null")
        .replace(/\band\b/g, "&&")
        .replace(/\bor\b/g, "||")
        .replace(/\bnot\s+/g, "!")
        .replace(/int\(input\(\)\)/g, "Number(prompt())")
        .replace(/\binput\(\)/g, "prompt()")
        .replace(/\blen\(([^()]*)\)/g, "$1.length")
        .replace(/([\w.]+) \/\/ ([\w.]+)/g, "Math.floor($1 / $2)")
    );
  };

  proto.jsDeclared = function (name) {
    const text = this.getEditorValue();
    return new RegExp(`\\b(?:let|const|var)\\s+${name}\\b|function\\s+\\w+\\([^)]*\\b${name}\\b|for\\s*\\((?:let|const)\\s+${name}\\b`).test(text);
  };

  proto.toJavaScript = function (c) {
    const t = c.t.trim();
    if (/^(cerrar llave|cierra llave|cerrar bloque|cierra el bloque|salir del bloque|fin del bloque)$/.test(t)) {
      return { code: "}", align: "close" };
    }
    const r = this.toPython(c);
    if (!r || r.command) return r;

    const code = r.code;
    let m;
    const out = (js, extra = {}) => ({ code: js, fallback: r.fallback, ...extra });

    if ((m = code.match(/^# ?(.*)$/))) return out(`// ${m[1]}`);
    if (code === "pass") return out("// no hace nada");
    if (code === "break" || code === "continue") return out(`${code};`);
    if ((m = code.match(/^elif (.*):$/))) return out(`} else if (${this.jsExpr(m[1])}) {`, { align: "else" });
    if (code === "else:") return out("} else {", { align: "else" });
    if ((m = code.match(/^if (.*):$/))) return out(`if (${this.jsExpr(m[1])}) {`);
    if ((m = code.match(/^while (.*):$/))) return out(`while (${this.jsExpr(m[1])}) {`);
    if ((m = code.match(/^for (\w+) in range\((.*)\):$/))) {
      const args = splitArgs(m[2]);
      const [from, to] = args.length > 1 ? [args[0], args[1]] : ["0", args[0] || "0"];
      return out(`for (let ${m[1]} = ${this.jsExpr(from)}; ${m[1]} < ${this.jsExpr(to)}; ${m[1]}++) {`);
    }
    if ((m = code.match(/^for (\w+) in (.*):$/))) return out(`for (const ${m[1]} of ${this.jsExpr(m[2])}) {`);
    if ((m = code.match(/^def (\w+)\((.*)\):$/))) return out(`function ${m[1]}(${m[2]}) {`);
    if ((m = code.match(/^return (.*)$/))) return out(`return ${this.jsExpr(m[1])};`);
    if ((m = code.match(/^print\((.*)\)$/))) return out(`console.log(${this.jsExpr(m[1])});`);
    if ((m = code.match(/^(\w+) (\+=|-=) (.*)$/))) return out(`${m[1]} ${m[2]} ${this.jsExpr(m[3])};`);
    if ((m = code.match(/^([A-Za-z_]\w*) = (.*)$/))) {
      const kw = this.jsDeclared(m[1]) ? "" : "let ";
      return out(`${kw}${m[1]} = ${this.jsExpr(m[2])};`);
    }
    return out(`${this.jsExpr(code)};`);
  };

  // La sangria en JavaScript sale de las llaves abiertas
  proto.computeIndentJs = function (before, align) {
    const noStrings = before.replace(STR_RE, "");
    const opens = (noStrings.match(/\{/g) || []).length;
    const closes = (noStrings.match(/\}/g) || []).length;
    let depth = opens - closes;
    if (align === "else" || align === "close") depth -= 1;
    return Math.max(0, depth) * 4;
  };

  const baseIndent = proto.computeIndent;
  proto.computeIndent = function (before, align) {
    const lang = this.currentLanguage();
    if (lang === "javascript") {
      this.pendingDedent = 0;
      return this.computeIndentJs(before, align);
    }
    if (lang === "sql") return 0;
    return baseIndent.call(this, before, align);
  };

  const baseExists = proto.variableExists;
  proto.variableExists = function (name) {
    if (!name) return false;
    if (this.currentLanguage() === "javascript") return this.jsDeclared(name);
    if (this.currentLanguage() === "sql") return false;
    return baseExists.call(this, name);
  };

  // ---------------------------------------------------------------------------
  // SQL
  // ---------------------------------------------------------------------------
  const ident = (words) =>
    words
      .trim()
      .split(/\s+/)
      .join("_")
      .replace(/[^a-z0-9_.]/g, "");

  // Convierte una frase hablada en una expresion SQL (columnas, condiciones, funciones)
  proto.sqlExpr = function (t, raw) {
    let text = ` ${this.wordsToNumbers(t)} `;
    let literal = null;

    const strMatch = text.match(/\b(?:texto|cadena|comillas|palabra) (.+?) $/);
    if (strMatch) {
      const words = strMatch[1].trim();
      literal = `'${this.rawTail(raw, this.wordCount(words)).replace(/'/g, "''")}'`;
      text = text.slice(0, strMatch.index) + " __STR__ ";
    }

    text = text
      .replace(/ (?:como|con el nombre|llamado) (\w+) $/, " __AS__ $1 ")
      .replace(/\b(?:todo|todos|todas)(?: los| las)?(?: datos| columnas| campos)?\b|\basterisco\b|\bestrella\b/g, " * ");

    // Funciones de agregacion: "promedio de nota" -> AVG(nota)
    const argRe = `(\\w+(?: (?!(?:${STOP})\\b)\\w+)?)`;
    text = text.replace(/\b(?:contar|cuenta) (?:filas|registros|\*)/g, " COUNT(*) ");
    text = text.replace(new RegExp(`\\b(promedio|suma|total|maximo|minimo|contar|cuenta)(?: de| del| de la)? ${argRe}`, "g"),
      (m, fn, arg) => (arg.trim() === "*" ? " COUNT(*) " : ` ${AGG[fn]}(${ident(arg)}) `));

    const ops = [
      [/\bno es nulo\b|\bno es null\b|\bno esta vacio\b/g, " IS NOT NULL "],
      [/\bes nulo\b|\bes null\b|\besta vacio\b/g, " IS NULL "],
      [/\b(es )?(distinto|diferente) (de|a)\b/g, " <> "],
      [/\b(es )?mayor o igual (que|a)\b/g, " >= "],
      [/\b(es )?menor o igual (que|a)\b/g, " <= "],
      [/\b(es )?mayor (que|a)\b/g, " > "],
      [/\b(es )?menor (que|a)\b/g, " < "],
      [/\b(es )?(igual igual|igual (a|que))\b/g, " = "],
      [/\bigual\b/g, " = "],
      [/\b(parecido a|se parece a|contiene)\b/g, " LIKE "],
      [/\bentre (\S+) y (\S+)\b/g, " BETWEEN $1 AND $2 "],
      [/\bmas\b/g, " + "],
      [/\bmenos\b/g, " - "],
      [/\bpor\b|\bmultiplicado por\b/g, " * "],
      [/\bdividido (entre|por)\b/g, " / "],
      [/\babre parentesis\b/g, " ( "],
      [/\bcierra parentesis\b/g, " ) "],
      [/\bcoma\b/g, " , "],
      [/\bpunto\b/g, " . "],
      [/\by\b/g, " AND "],
      [/\bo\b/g, " OR "],
      [/\bno\b/g, " NOT "],
      [/\b(el|la|los|las|columna|campo|es|valor de)\b/g, " "]
    ];
    for (const [re, rep] of ops) text = text.replace(re, rep);

    // Agrupa palabras consecutivas como un identificador: "nombre curso" -> nombre_curso
    const out = [];
    let run = [];
    const flush = () => { if (run.length) out.push(run.join("_")); run = []; };
    for (const tok of text.trim().split(/\s+/).filter(Boolean)) {
      if (/^[a-z_][a-z0-9_]*$/.test(tok) && !tok.startsWith("__")) run.push(tok);
      else { flush(); out.push(tok === "__AS__" ? "AS" : tok); }
    }
    flush();

    return out
      .join(" ")
      .replace(/__STR__/g, literal || "''")
      .replace(/ \. /g, ".")
      .replace(/\( /g, "(")
      .replace(/ \)/g, ")")
      .replace(/ ,/g, ",")
      .replace(/\s+/g, " ")
      .trim();
  };

  proto.toSql = function (c) {
    const t = c.t.trim();
    const raw = c.raw;
    let m;

    if (/^(nueva linea|linea nueva|salto de linea|enter|linea en blanco)$/.test(t)) return { command: "newline" };
    if (/^(terminar consulta|fin de la consulta|fin de consulta|punto y coma|cerrar consulta|terminar la consulta)$/.test(t)) {
      return { command: "append", text: ";", spoken: "Consulta terminada con punto y coma" };
    }
    if ((m = t.match(/^comentario (.+)$/))) return { code: `-- ${this.rawTail(raw, this.wordCount(m[1]))}` };

    // SELECT [DISTINCT] columnas [FROM tabla]
    if ((m = t.match(/^(?:seleccionar|selecciona|consultar|consulta|mostrar|muestra|dame|traer|trae|buscar|busca)(?: (distintos|distintas|unicos|unicas|sin repetir))? (.+)$/))) {
      const distinct = m[1] ? "DISTINCT " : "";
      let colsText = m[2];
      let table = "";
      const fm = colsText.match(/^(.+) (?:de|desde|from) (?:la |las |los )?(?:tabla )?(\w+)$/);
      // "promedio de nota" es una funcion sobre una columna, no "promedio de la tabla nota"
      if (fm && !AGG[fm[1].trim()]) {
        colsText = fm[1];
        table = fm[2];
      }
      const cols = colsText
        .split(/ coma | y (?!\w+ (?:mayor|menor|igual))/)
        .map((s) => this.sqlExpr(s.trim(), raw))
        .filter(Boolean)
        .join(", ");
      if (!cols) return null;
      return { code: `SELECT ${distinct}${cols}${table ? `\nFROM ${ident(table)}` : ""}` };
    }
    if ((m = t.match(/^(?:de|desde|from|de la tabla|desde la tabla) (?:la |las |los )?(?:tabla )?(\w+)$/))) {
      return { code: `FROM ${ident(m[1])}` };
    }
    if ((m = t.match(/^(?:unir|une|unir con|une con|juntar con|junta con|join)(?: con)? (?:la )?(?:tabla )?(\w+)(?: (?:en|por|donde|usando|cuando) (.+))?$/))) {
      const on = m[2] ? ` ON ${this.sqlExpr(m[2], raw)}` : "";
      return { code: `JOIN ${ident(m[1])}${on}` };
    }
    if ((m = t.match(/^(?:y )?(?:ademas|tambien) (?:donde )?(.+)$|^y donde (.+)$/))) {
      return { code: `AND ${this.sqlExpr(m[1] || m[2], raw)}` };
    }
    if ((m = t.match(/^(?:donde|filtrar por|filtra por|filtrando por|con la condicion|cuando) (.+)$/))) {
      return { code: `WHERE ${this.sqlExpr(m[1], raw)}` };
    }
    if ((m = t.match(/^(?:agrupar|agrupa|agrupado) por (.+)$/))) {
      return { code: `GROUP BY ${m[1].split(/ coma | y /).map(ident).join(", ")}` };
    }
    if ((m = t.match(/^(?:teniendo|que tengan) (.+)$/))) {
      return { code: `HAVING ${this.sqlExpr(m[1], raw)}` };
    }
    if ((m = t.match(/^(?:ordenar|ordena|ordenado|ordenados) por (.+?)(?: (descendente|ascendente|de mayor a menor|de menor a mayor|al reves))?$/))) {
      const desc = m[2] && /descendente|mayor a menor|reves/.test(m[2]) ? " DESC" : m[2] ? " ASC" : "";
      return { code: `ORDER BY ${m[1].split(/ coma | y /).map((p) => this.sqlExpr(p.trim(), raw)).join(", ")}${desc}` };
    }
    if ((m = t.match(/^(?:limitar|limita|limite|solo|mostrar solo|los primeros|primeros)(?: a| los| las| de)* (\d+)(?: filas| registros| resultados)?$/))) {
      return { code: `LIMIT ${m[1]}` };
    }

    const expr = this.sqlExpr(t, raw);
    return expr ? { code: expr, fallback: true } : null;
  };
})();
