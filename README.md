# obsidian-bdc-plugin

Plugin de Obsidian para integrar la **Base de Conocimiento (BdC)** del proyecto `llm-wiki-assistant-unificado` con el vault de Obsidian y el chat LLM/Maubot.

---

## Requisitos

- [Node.js](https://nodejs.org/) ≥ 18
- [Obsidian](https://obsidian.md/) ≥ 1.4.0
- Acceso a la Mapeo API (`MAPEO_API_TOKEN`)
- GitHub Personal Access Token con scope `repo`

---

## Desarrollo

### 1. Instalar dependencias

```powershell
cd C:\Users\julia\Desktop\practicasCEPRUD\obsidian-bdc-plugin
npm install
```

> Si npm avisa de install-scripts bloqueados (esbuild):
> ```powershell
> npm install-scripts approve esbuild
> ```

### 2. Compilar (producción)

```powershell
npm run build
# Genera: main.js  (~145 KB, bundleado)
```

### 3. Compilar en modo watch (desarrollo)

```powershell
npm run dev
# Recompila automáticamente al guardar cualquier fichero src/
```

---

## Instalación del plugin en Obsidian

### Copiar ficheros al vault

```powershell
$dest = "C:\Users\julia\Desktop\practicasCEPRUD\BdC-CEPRUD\.obsidian\plugins\obsidian-bdc-plugin"
New-Item -ItemType Directory -Force $dest
Copy-Item "C:\Users\julia\Desktop\practicasCEPRUD\obsidian-bdc-plugin\main.js" $dest -Force
Copy-Item "C:\Users\julia\Desktop\practicasCEPRUD\obsidian-bdc-plugin\manifest.json" $dest -Force
Copy-Item "C:\Users\julia\Desktop\practicasCEPRUD\obsidian-bdc-plugin\versions.json" $dest -Force
Copy-Item "C:\Users\julia\Desktop\practicasCEPRUD\obsidian-bdc-plugin\styles.css" $dest -Force
```

> Repite este bloque después de cada `npm run build` para actualizar el plugin en el vault.

### Activar en Obsidian

1. Abre Obsidian con el vault `C:\Users\julia\Desktop\practicasCEPRUD\BdC-CEPRUD`
2. **Ajustes** (⚙️) → **Plugins de comunidad** → **Desactivar modo seguro** → Confirmar
3. Busca **"BdC – Base de Conocimiento CEPRUD"** → **Activar**

---

## Configuración del plugin

Ve a **Ajustes → BdC** y rellena:

| Campo | Valor |
|-------|-------|
| URL de la Mapeo API | `http://localhost:8001` |
| Token de la Mapeo API | Valor de `MAPEO_API_TOKEN` del servidor |
| ID usuario Moodle | Tu ID numérico (`/user/profile.php?id=X`) |
| ID del curso Moodle | ID del curso (`/course/view.php?id=X`) |
| GitHub Personal Access Token | `ghp_...` (scope `repo`) |
| Carpeta de sincronización | `BdC` (por defecto) |

Pulsa **"Probar"** → debe aparecer `✅ Conexión OK` con la URL de tu repo GitHub.

---

## Uso

### Comandos disponibles (Paleta de comandos `Ctrl+P`)

| Comando | Descripción |
|---------|-------------|
| `BdC: Sincronizar BdC desde GitHub` | Descarga todos los `.md` nuevos/modificados del repo al vault |
| `BdC: Probar conexión con la API` | Verifica que el token y los IDs son correctos |
| `BdC: Conectar con Matrix` | Inicia sesión en Synapse usando el login token de la Mapeo API |
| `BdC: Abrir chat con el asistente` | Abre el panel lateral de chat con Maubot/LLM |
| `BdC: Subir cambios a GitHub (Push)` | Sube ficheros `.md`/`.txt` nuevos o modificados del vault a GitHub |
| `BdC: Abrir panel de sincronización` | Muestra cambios locales pendientes y permite hacer Pull o Push |

### Icono en la barra lateral

El icono 💬 (message-circle) abre el panel de chat con el bot (disponible en Fase 5).

---

## Estructura del proyecto

```
obsidian-bdc-plugin/
├── src/
│   ├── main.ts           ← Clase principal del plugin
│   ├── settings.ts       ← Pantalla de ajustes (Settings Tab)
│   ├── mapeo-client.ts   ← Wrapper de /v1/mapeos y /v1/auth/matrix-token
│   ├── github-sync.ts    ← Sincronización GitHub ↔ Vault (Octokit REST)
│   └── ui/
│       ├── ChatView.ts   ← Panel lateral de chat Matrix (Fase 5)
│       └── SyncModal.ts  ← Modal de progreso de sync (Fase 6)
├── manifest.json
├── package.json
├── tsconfig.json
├── esbuild.config.mjs
└── versions.json
```

---

## Endpoints de la Mapeo API utilizados

| Método | Ruta | Para qué |
|--------|------|----------|
| `GET` | `/v1/mapeos?moodle_user_id=X&moodle_course_id=Y` | Obtener repo_url y matrix_room_id |
| `POST` | `/v1/auth/matrix-token` | Login token temporal de Matrix (5 min, 1 uso) |

La autenticación de GitHub se hace directamente contra la **GitHub Contents API** con `@octokit/rest`.  
Los mensajes de chat se envían/reciben contra la **Matrix CS API** con `matrix-js-sdk`.

---

## Fases de implementación

| Fase | Estado | Descripción |
|------|--------|-------------|
| 1 | ✅ | Scaffolding TypeScript + bundler esbuild |
| 2 | ✅ | Settings UI + Mapeo Client (`/v1/mapeos`) |
| 3 | ✅ | Sincronización GitHub → Vault (pull read-only) |
| 4 | ✅ | Auth Matrix (`/v1/auth/matrix-token` → access_token) |
| 5 | ✅ | Panel lateral de chat con Maubot |
| 6 | ✅ | Push Vault → GitHub (crear commits desde Obsidian) |
| 7 | 🔜 | Integración final + distribución |

---

## Troubleshooting

| Error | Causa | Solución |
|-------|-------|----------|
| `❌ Error 401` en "Probar" | Token de Mapeo API incorrecto | Revisar `MAPEO_API_TOKEN` en el servidor |
| `❌ No hay mapeo` | El alumno no ha entrado al bloque BdC en Moodle | Entrar al curso en Moodle y abrir la sala BdC |
| `❌ Error 401` en sync GitHub | GitHub Token inválido o sin scope `repo` | Regenerar token en github.com → Settings → Developer Settings |
| `❌ No se pudo leer el árbol` | Repo privado sin acceso | Verificar que el token tiene acceso al repo del mapeo |
| Plugin no aparece en Obsidian | Modo seguro activado | Ajustes → Plugins de comunidad → Desactivar modo seguro |
