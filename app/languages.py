# Registro de lenguajes de aprendizaje.
# "runtime" indica que ejecutor del navegador corre el codigo (ver static/js/runners.js).
# Agregar un lenguaje = una entrada aqui + un archivo data/exercises/<id>.json + su runner.

LANGUAGES = {
    "python": {
        "id": "python",
        "name": "Python",
        "runtime": "python",
        "file": "main.py",
        "comment": "#",
        "topics": {
            "variables": "Variables",
            "condicionales": "Condicionales",
            "bucles": "Bucles",
            "funciones": "Funciones",
        },
    },
    "javascript": {
        "id": "javascript",
        "name": "JavaScript",
        "runtime": "javascript",
        "file": "main.js",
        "comment": "//",
        "topics": {
            "variables": "Variables",
            "condicionales": "Condicionales",
            "bucles": "Bucles",
            "funciones": "Funciones",
        },
    },
    "sql": {
        "id": "sql",
        "name": "SQL",
        "runtime": "sql",
        "file": "consulta.sql",
        "comment": "--",
        "topics": {
            "select": "Consultas SELECT",
            "filtros": "Filtros y orden",
            "agregaciones": "Agregaciones",
            "joins": "Uniones (JOIN)",
        },
    },
}

DEFAULT_LANGUAGE = "python"


def is_valid_language(language: str) -> bool:
    return language in LANGUAGES


def language_name(language: str) -> str:
    return LANGUAGES.get(language, LANGUAGES[DEFAULT_LANGUAGE])["name"]
