# Socrates Bot

Asistente web interactivo con interfaz de voz y mascota virtual para el aprendizaje guiado de programacion (Python, JavaScript y SQL).

Proyecto desarrollado para el curso de Interaccion Humano-Computador (CC451).

## Integrantes del Grupo 1
1. Luis Alanya Campos
2. Jharvy Cadillo Tarazona
3. Pedro Vargas Alfaro

## Descripcion general
Socrates Bot es una Aplicacion Web Progresiva (PWA) pensada para estudiantes que inician en la programacion, facilitando ademas el acceso a personas con discapacidad motora o visual.

En lugar de entregar el codigo resuelto, el sistema plantea un metodo socratico guiado por voz: hace preguntas de orientacion para que el alumno descubra la solucion por su cuenta, relacionando el avance con el cuidado y evolucion de una mascota virtual (un pinguino).

## Funcionalidades
* **Cuentas de usuario**: registro e inicio de sesion, modo invitado (que conserva el progreso al crear la cuenta) y rol de docente protegido con un codigo de invitacion.
* **Varios lenguajes**: Python, JavaScript y SQL, con 8 retos cada uno. El codigo se **ejecuta en el navegador** del alumno (Pyodide, Web Workers y sql.js), nunca en el servidor.
* **Correccion automatica**: cada reto tiene pruebas reales (salida esperada, estructura del codigo, pruebas con otros valores ocultas). Los puntos solo se ganan al pasar todas.
* **Tutor socratico** con IA gratuita en cadena (Groq, Google Gemini y OpenRouter) y un motor local de reglas como ultimo recurso, de modo que siempre responde. Recuerda las pistas ya dadas en cada reto y **escala la ayuda** en 4 niveles (de una pregunta general a pasos guiados), considera los temas donde mas falla el estudiante y permite hacerle preguntas libres. Nunca entrega la solucion: se descartan respuestas con bloques de codigo y, en los retos del docente, las que copian su solucion.
* **Interfaz de voz** manos libres con lectura en voz alta (Web Speech API): navegar, ejecutar, pedir pistas, leer el enunciado o el resultado, cambiar de lenguaje, preguntar por tus puntos, mascota y tareas, controlar volumen y velocidad, usar la sala (chat, ejecutar) y el panel docente. **Dictado de codigo por voz en Python, JavaScript y SQL** ("escribe si edad mayor que 18", "escribe seleccionar nombre de estudiantes"). La lista completa esta en Ajustes > Comandos de voz.
* **Ajustes** (icono de controles en la barra superior): velocidad, volumen, tono y voz de la lectura, leer pistas automaticamente, sonidos, variante del reconocimiento (es-PE, es-MX...), alto contraste, cuatro tamanos de texto, espaciado de lectura, reducir animaciones y tamano de la letra del editor. Se guardan en la cuenta.
* **Mascota evolutiva** (Huevo, Aprendiz, Junior, Senior, Sabio) segun los puntos.
* **Salas colaborativas** en tiempo real (WebSockets): pizarra de codigo compartida, **chat**, lenguaje comun (Python, JavaScript o SQL con tablas de ejemplo) y boton **Ejecutar** que corre el codigo en el navegador y comparte la salida con toda la sala. Cada persona aparece con su nombre real y su pinguino; los docentes se distinguen en el chat. Se reconecta sola si se corta la conexion.
* **Panel docente** con clases protegidas por un codigo de 6 caracteres: resumen con alertas automaticas de estudiantes en riesgo, actividad de la semana, temas y retos mas dificiles, detalle por estudiante (historial, codigo de cada intento y **codigo en vivo**), mensajes y pistas al alumno (se leen en voz alta), tareas con fecha limite y porcentaje de entrega, exportacion a CSV y **editor de retos propios** que valida las pruebas con tu solucion antes de guardar.
* **Accesibilidad**: alto contraste, letra grande, velocidad de voz, navegacion por teclado y lector de pantalla.

## Estructura del proyecto
* `main.py`: aplicacion FastAPI (rutas base, WebSocket de salas, arranque).
* `config.py`: configuracion mediante variables de entorno.
* `app/db.py`, `app/models.py`: base de datos (SQLAlchemy; SQLite local o Postgres).
* `app/auth.py`, `app/routers/`: cuentas, sesiones, retos, intentos, tutor y panel docente.
* `app/languages.py`: registro de lenguajes disponibles.
* `app/exercises.py`: sincroniza `data/exercises/*.json` con la base de datos.
* `app/user_profile.py`, `app/pet_manager.py`: perfil del estudiante y evolucion de la mascota.
* `app/socratic_tutor.py`: tutor (Groq y respaldo local por lenguaje).
* `app/rooms_manager.py`: salas colaborativas.
* `data/exercises/`: retos de cada lenguaje (`python.json`, `javascript.json`, `sql.json`).
* `static/js/runners.js`, `static/js/workers/`: ejecutores de codigo del navegador.
* `static/js/grader.js`: corrector de pruebas.
* `static/js/app.js`, `voice_interface.js`, `editor.js`: interfaz, voz y editor.
* `tests/`: pruebas automaticas del servidor.

## Instalacion y ejecucion en tu PC

```bash
git clone https://github.com/Jharvichu/Socrates-Bot
cd Socrates-Bot
python -m venv venv
venv\Scripts\activate          # en Linux/Mac: source venv/bin/activate
pip install -r requirements.txt
cp .env.example .env            # opcional: agrega tu GROQ_API_KEY y un TEACHER_INVITE_CODE
python main.py
```

Abre http://localhost:8000. Usa Chrome o Edge para el reconocimiento de voz.
La primera vez que ejecutes Python en el navegador se descargan unos 10 MB (quedan en cache); se necesita conexion a internet para esa descarga.

### Cuenta de docente
Define `TEACHER_INVITE_CODE` en `.env`, reinicia el servidor y en "Crear cuenta" elige "Docente" e ingresa ese codigo. Sin clases creadas, el panel muestra datos de ejemplo (marcados como tales).

1. En **Panel Docente** pulsa "Nueva clase" y comparte el codigo que aparece.
2. Los estudiantes lo escriben en **Mapa de Temas > Unirme** (pueden hacerlo tambien con cuenta de invitado).
3. En la pestana **Tareas** asigna retos del catalogo o propios; en **Mis retos** creas los tuyos.

Privacidad: el codigo que el alumno escribe solo se comparte en vivo con su docente mientras pertenece a una clase, se guarda unicamente en memoria y expira a los 10 minutos.

### Pruebas automaticas
```bash
pip install -r requirements-dev.txt
pytest
```

## Agregar o editar retos
Los retos viven en `data/exercises/<lenguaje>.json` y se sincronizan con la base de datos cada vez que arranca el servidor. Cada reto tiene `id`, `number`, `title`, `topic`, `difficulty`, `points`, `prompt`, `initial_code` y una lista `tests`. Tipos de prueba:

| `type` | Que comprueba |
|---|---|
| `code_regex` | El codigo contiene un patron (por ejemplo, que use `for`) |
| `stdout_equals` / `stdout_contains` / `stdout_regex` | La salida del programa |
| `rows_equal` | Las filas que devuelve una consulta SQL (`expected`, `ordered`) |

Opciones de las pruebas que ejecutan codigo: `replace: [buscar, reemplazar]` (probar con otros valores), `append` (agregar una llamada al final), `stdin`, `last_line`, `hidden` (no mostrar lo esperado) y `hint`. Para SQL, el campo `setup` del reto crea las tablas de ejemplo.

## Publicar gratis (usuarios reales)

Todo se puede alojar sin costo:

| Pieza | Servicio gratuito |
|---|---|
| Servidor | Render (plan gratuito, se duerme tras 15 min sin uso) |
| Base de datos | Postgres gratuito de Neon o Supabase |
| IA del tutor | Groq (opcional) |

1. Crea la base de datos en Neon o Supabase y copia su URL de conexion.
2. En Render crea un "Blueprint" desde este repositorio (usa `render.yaml`) o un "Web Service" con:
   * Build: `pip install -r requirements.txt`
   * Start: `uvicorn main:app --host 0.0.0.0 --port $PORT --proxy-headers --forwarded-allow-ips='*'`
3. En las variables de entorno define `APP_ENV=production`, `DATABASE_URL`, `TEACHER_INVITE_CODE` y, opcionalmente, `GROQ_API_KEY`.
4. Verifica `https://tu-app.onrender.com/healthz` y prueba la sala colaborativa con dos pestanas (confirma que los WebSockets funcionan en tu plan).

Importante: el disco de Render gratuito se borra al reiniciar, por eso en produccion hay que usar `DATABASE_URL` (Postgres) y no el SQLite local. Los limites de los planes gratuitos cambian: revisalos antes de publicar.

## Tutor con IA: proveedores gratuitos
Todo es opcional. Cada proveedor se activa al definir su clave en el entorno (ver `.env.example`):

| Proveedor | Clave gratis | Variables |
|---|---|---|
| Groq | console.groq.com/keys | `GROQ_API_KEY`, `GROQ_MODEL` |
| Google Gemini | aistudio.google.com/apikey | `GEMINI_API_KEY`, `GEMINI_MODEL` |
| OpenRouter | openrouter.ai/keys | `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` (elige uno `:free`) |

`AI_PROVIDERS` define el orden (por defecto `groq,gemini,openrouter`). Si un proveedor responde 429 (cupo agotado) o falla, queda en espera (respeta `Retry-After`) y se pasa al siguiente. Los nombres de modelos gratuitos y sus cupos cambian con frecuencia: si una pista deja de llegar de la IA, revisa en **Panel Docente > Resumen > Estado del tutor con IA** si el proveedor aparece "En espera" o "Falta el modelo" y el ultimo error, y ajusta `*_MODEL` en el entorno. Cada estudiante tiene ademas un limite de pistas por hora (`HINT_LIMIT_PER_HOUR`); al superarlo responde el tutor local.

## Docker y pruebas automáticas
```bash
docker build -t socrates-bot .
docker run -p 8000:8000 -e TEACHER_INVITE_CODE=mi-codigo socrates-bot
```
La imagen corre sin privilegios, con `APP_ENV=production` y un `HEALTHCHECK` sobre `/healthz`. Sin `DATABASE_URL` usa SQLite dentro del contenedor (se pierde al recrearlo): para datos permanentes usa Postgres.

`.github/workflows/ci.yml` ejecuta en cada push y pull request: `pytest`, la revision de sintaxis de todo el JavaScript y la construccion de la imagen con una prueba de `/healthz`.

La app envia cabeceras de seguridad (`nosniff`, `X-Frame-Options`, `Permissions-Policy`), comprime las respuestas con gzip y funciona sin conexion como PWA (las imagenes de la mascota son WebP, ~40 KB cada una).

## Licencia
Este proyecto cuenta con licencia abierta MIT. Para mas informacion, revisar el archivo LICENSE en la raiz del repositorio.
