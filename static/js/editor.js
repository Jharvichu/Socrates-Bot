// Modulo de soporte para el editor de codigo Python

const INDENT = "    ";

class CodeEditorHelper {
  constructor(textareaId, gutterId) {
    this.textarea = document.getElementById(textareaId);
    this.gutter = gutterId ? document.getElementById(gutterId) : null;
    this.lastLineCount = 0;
    this.bindEvents();
    this.updateGutter();
  }

  bindEvents() {
    if (!this.textarea) return;

    this.textarea.addEventListener("keydown", (e) => {
      // Tab inserta 4 espacios (Shift+Tab sigue moviendo el foco, para no atrapar al teclado)
      if (e.key === "Tab" && !e.shiftKey) {
        e.preventDefault();
        this.insertText(INDENT);
        return;
      }

      // Enter conserva la sangria y la aumenta despues de ":" (if, for, def...)
      if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const value = this.textarea.value;
        const start = this.textarea.selectionStart;
        const lineStart = value.lastIndexOf("\n", start - 1) + 1;
        const currentLine = value.substring(lineStart, start);
        const indent = (currentLine.match(/^\s*/) || [""])[0];
        const extra = /:\s*(#.*)?$/.test(currentLine) ? INDENT : "";
        e.preventDefault();
        this.insertText("\n" + indent + extra);
      }
    });

    this.textarea.addEventListener("input", () => this.updateGutter());
    this.textarea.addEventListener("scroll", () => {
      if (this.gutter) this.gutter.scrollTop = this.textarea.scrollTop;
    });
  }

  // Inserta texto respetando el historial de deshacer del navegador cuando es posible
  insertText(text) {
    const ta = this.textarea;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    let inserted = false;
    try {
      inserted = document.execCommand && document.execCommand("insertText", false, text);
    } catch (err) {
      inserted = false;
    }
    if (!inserted) {
      ta.value = ta.value.substring(0, start) + text + ta.value.substring(end);
      ta.selectionStart = ta.selectionEnd = start + text.length;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  // Numeros de linea a la izquierda del editor
  updateGutter() {
    if (!this.gutter || !this.textarea) return;
    const count = this.textarea.value.split("\n").length;
    if (count !== this.lastLineCount) {
      this.lastLineCount = count;
      let lines = "";
      for (let i = 1; i <= count; i++) lines += i + "\n";
      this.gutter.textContent = lines;
    }
    this.gutter.scrollTop = this.textarea.scrollTop;
  }

  setCode(code) {
    if (this.textarea) {
      this.textarea.value = code;
      this.updateGutter();
    }
  }

  getCode() {
    return this.textarea ? this.textarea.value : "";
  }

  clear() {
    if (this.textarea) {
      this.textarea.value = "";
      this.updateGutter();
      this.textarea.focus();
    }
  }
}

window.codeEditorHelper = null;
document.addEventListener("DOMContentLoaded", () => {
  window.codeEditorHelper = new CodeEditorHelper("code-editor", "code-gutter");
});
