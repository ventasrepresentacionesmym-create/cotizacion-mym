/* ============================================================
   COTIZADOR M&M MEDICAL — Versión Cloud (GitHub + Supabase + Vercel)
   ============================================================ */

const SUPABASE_URL = "https://stljwvpwozeagnbzqkeh.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InN0bGp3dnB3b3plYWduYnpxa2VoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkzNzMyNDIsImV4cCI6MjEwNDk0OTI0Mn0.sxDOIrsFbfKlUS3Sz5pLDgOAP7trVLL4OzKiXqgpNxI";

var sbClient = null;
function getSb() {
  if (!sbClient && window.supabase && window.supabase.createClient) {
    try {
      sbClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    } catch (e) {
      console.warn("Error inicializando cliente de Supabase:", e);
    }
  }
  return sbClient;
}

/* ============================================================
   FOLDER SAVER — Guarda PDFs en carpeta local via File System Access API
   - Primera vez: muestra selector de carpeta
   - Siguientes veces: guarda directo sin preguntar
   - Fallback: descarga normal si el navegador no soporta la API
   ============================================================ */
const FolderSaver = {
  DB_NAME: "CotizadorFS",
  DB_STORE: "handles",
  DB_KEY: "pdfFolder_2026_dropbox_v3",
  RESET_FLAG: "fs_reset_v2026_dropbox_v3",

  // Abre (o crea) la base IndexedDB donde guardamos los handles de carpetas
  _openIDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.DB_NAME, 1);
      req.onupgradeneeded = e => e.target.result.createObjectStore(this.DB_STORE);
      req.onsuccess = e => resolve(e.target.result);
      req.onerror = e => reject(e.target.error);
    });
  },

  async _getGenericHandle(key) {
    try {
      const db = await this._openIDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(this.DB_STORE, "readonly");
        const req = tx.objectStore(this.DB_STORE).get(key);
        req.onsuccess = e => resolve(e.target.result || null);
        req.onerror = e => reject(e.target.error);
      });
    } catch { return null; }
  },

  async _saveGenericHandle(key, handle) {
    try {
      const db = await this._openIDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(this.DB_STORE, "readwrite");
        const req = tx.objectStore(this.DB_STORE).put(handle, key);
        req.onsuccess = () => resolve();
        req.onerror = e => reject(e.target.error);
      });
    } catch { /* silencioso */ }
  },

  async _getHandle() {
    return await this._getGenericHandle(this.DB_KEY);
  },

  async _saveHandle(handle) {
    return await this._saveGenericHandle(this.DB_KEY, handle);
  },

  // Verifica que el permiso sigue vigente; si no, lo re-solicita
  async _verifyPermission(handle, mode = "readwrite") {
    try {
      const opts = { mode };
      if ((await handle.queryPermission(opts)) === "granted") return true;
      if ((await handle.requestPermission(opts)) === "granted") return true;
      return false;
    } catch {
      return false;
    }
  },

  _withTimeout(promise, ms, label) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(
        () => reject(new Error("Tiempo de espera agotado" + (label ? " (" + label + ")" : ""))),
        ms
      );
      Promise.resolve(promise).then(
        v => { clearTimeout(t); resolve(v); },
        e => { clearTimeout(t); reject(e); }
      );
    });
  },

  // Se llama al instante del clic, con el gesto del usuario todavía activo
  // (Chrome exige un clic reciente para volver a conceder permiso a la carpeta)
  async prepare() {
    if (!("showDirectoryPicker" in window)) {
      return { mode: "download", reason: "unsupported" };
    }
    let handle = null;
    try {
      handle = await this._withTimeout(this._getHandle(), 3000, "carpeta");
    } catch (e) {
      console.warn("No se pudo leer la carpeta configurada:", e);
    }
    if (!handle) {
      return { mode: "download", reason: "no-handle", needsSetup: true };
    }
    let granted = false;
    try {
      granted = await this._withTimeout(this._verifyPermission(handle, "readwrite"), 4000, "permiso de carpeta");
    } catch (e) {
      console.warn("Permiso de carpeta no concedido:", e);
    }
    if (!granted) {
      return { mode: "download", reason: "no-permission", folderName: handle.name };
    }
    return { mode: "folder", handle, folderName: handle.name };
  },

  // Entrega el PDF: lo escribe en la carpeta elegida o lo descarga.
  // Nunca se queda colgado: cada paso tiene tiempo máximo.
  async deliver(blob, filename, prepared) {
    if (prepared && prepared.mode === "folder") {
      try {
        const fileHandle = await this._withTimeout(prepared.handle.getFileHandle(filename, { create: true }), 5000, "archivo");
        const writable = await this._withTimeout(fileHandle.createWritable(), 5000, "escritura");
        await this._withTimeout(writable.write(blob), 20000, "datos");
        await this._withTimeout(writable.close(), 20000, "cierre");
        return { ok: true, where: "folder", folderName: prepared.folderName || prepared.handle.name || "" };
      } catch (e) {
        console.warn("No se pudo escribir en la carpeta; se descarga el PDF:", e);
      }
    }

    try {
      this._fallbackDownload(blob, filename);
    } catch (e) {
      console.warn("Error al descargar el PDF:", e);
      return { ok: false };
    }
    if (prepared && (prepared.needsSetup || prepared.reason === "no-permission")) {
      this.openModal();
    }
    return { ok: true, where: "download", folderName: prepared && prepared.folderName };
  },

  _fallbackDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  },

  openModal() {
    const m = document.getElementById("fsModalOverlay");
    if (m) m.style.display = "flex";
  },

  closeModal() {
    const m = document.getElementById("fsModalOverlay");
    if (m) m.style.display = "none";
  },

  async pickFolderFromModal() {
    this.closeModal();
    await this.changeFolder();
  },

  async updateStatusUI() {
    const btn = document.getElementById("btnFolderConfig");
    if (!btn) return;
    try {
      const h = await this._getHandle();
      if (h) {
        btn.innerHTML = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg> Carpeta: ${h.name} <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#10b981;margin-left:4px;" title="Carpeta conectada"></span>`;
      } else {
        btn.innerHTML = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg> Carpeta PDF <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#f59e0b;margin-left:4px;" title="Pendiente de configurar"></span>`;
      }
    } catch (e) {}
  },

  async initReset() {
    if (!localStorage.getItem(this.RESET_FLAG)) {
      try {
        const db = await this._openIDB();
        const tx = db.transaction(this.DB_STORE, "readwrite");
        const store = tx.objectStore(this.DB_STORE);
        store.clear();
      } catch (e) {
        console.warn("Reseteando handles:", e);
      }
      localStorage.setItem(this.RESET_FLAG, "true");
      console.log("🧹 Carpeta previa reseteada en todos los equipos.");
    }
    await this.updateStatusUI();
  },

  // Permite al usuario cambiar la carpeta guardada
  async changeFolder() {
    if (!("showDirectoryPicker" in window)) {
      return toast("Tu navegador no soporta esta función. Usa Chrome o Edge.", true);
    }
    try {
      const dirHandle = await window.showDirectoryPicker({
        id: "cotizacion-nueva-dropbox",
        mode: "readwrite",
        startIn: "documents"
      });
      await this._saveHandle(dirHandle);
      await this.updateStatusUI();
      toast(`✅ Carpeta configurada: ${dirHandle.name}`);
    } catch { /* cancelado */ }
  }
};
window.FolderSaver = FolderSaver;

/* ============================================================
   DATA SYNC — Sincronización desde Carpeta Dropbox o Archivos Locales
   ============================================================ */
const DataSync = {
  DB_KEY: "dataFolder",

  async getSavedFolder() {
    return await FolderSaver._getGenericHandle(this.DB_KEY);
  },

  async setSavedFolder(handle) {
    return await FolderSaver._saveGenericHandle(this.DB_KEY, handle);
  },

  async pickFolder() {
    if (!("showDirectoryPicker" in window)) {
      throw new Error("Tu navegador no soporta seleccionar carpetas directamente. Usa el selector de archivos manual.");
    }
    const handle = await window.showDirectoryPicker({
      id: "cotizaciones-datos",
      mode: "read",
      startIn: "documents"
    });
    await this.setSavedFolder(handle);
    return handle;
  },

  parseHtmlRows(html) {
    const trBlocks = html.split(/<tr[^>]*>/i);
    const result = [];
    for (let b = 1; b < trBlocks.length; b++) {
      const block = trBlocks[b];
      const tdMatches = [...block.matchAll(/<t[dh][^>]*>([\s\S]*?)(?=<\/t[dh]>|<t[dh]|$)/gi)];
      if (!tdMatches.length) continue;
      result.push(tdMatches.map(m => m[1].replace(/<[^>]+>/g, "").trim()));
    }
    return result;
  },

  toFloat(v) {
    if (v === null || v === undefined) return 0;
    if (typeof v === "number") return v;
    let s = String(v).trim();
    if (!s) return 0;
    if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
    const f = parseFloat(s);
    return isNaN(f) ? 0 : f;
  },

  colIndex(header, names) {
    const nameList = Array.isArray(names) ? names.map(n => n.toLowerCase().trim()) : [names.toLowerCase().trim()];
    return header.findIndex(h => {
      const normH = h.toLowerCase().trim();
      return nameList.some(n => normH === n || normH.includes(n));
    });
  },

  findHeaderRow(rows, mustHaveAnyOf) {
    const wanted = mustHaveAnyOf.map(w => w.toLowerCase());
    for (let i = 0; i < rows.length; i++) {
      const lc = rows[i].map(c => c.toLowerCase().trim());
      if (wanted.some(w => lc.includes(w))) return i;
    }
    return -1;
  },

  extractTable(html, headerHints) {
    const rows = this.parseHtmlRows(html);
    const idx = this.findHeaderRow(rows, headerHints);
    if (idx === -1) return { header: [], body: rows };
    return { header: rows[idx], body: rows.slice(idx + 1) };
  },

  // Genera el catálogo unificado combinando Artículos (catálogo maestro histórico) y Existencias (costos recientes)
  parseCatalog(htmlArticulos, htmlExistencias) {
    const products = new Map();

    // 1. Catálogo base completo (Listado_de_articulos)
    if (htmlArticulos) {
      const art = this.extractTable(htmlArticulos, ["codigo", "id", "articulo"]);
      const aiCodigo = this.colIndex(art.header, "codigo");
      const aiNombre = this.colIndex(art.header, "nombre");
      const aiProv = this.colIndex(art.header, "proveedor");
      const aiIva = this.colIndex(art.header, ["% iva", "iva"]);

      for (const r of art.body) {
        if (r.length <= Math.max(aiCodigo, aiNombre)) continue;
        const codigo = (r[aiCodigo] || "").trim();
        const nombre = (r[aiNombre] || "").trim();
        if (!codigo || !nombre || /^codigo/i.test(codigo) || /registro\(s\)/i.test(codigo) || /^TOTAL/i.test(codigo)) continue;
        const proveedor = aiProv !== -1 ? (r[aiProv] || "").trim() : "";
        let ivaPct = 0;
        if (aiIva !== -1) {
          const ivaVal = (r[aiIva] || "").toUpperCase();
          if (ivaVal.includes("19") || ivaVal.includes("B")) ivaPct = 0.19;
        }
        products.set(codigo, {
          codigo,
          descripcion: nombre,
          iva_pct: ivaPct,
          existencia: 0,
          costo: 0,
          proveedor
        });
      }
    }

    // 2. Existencias y costos (Resumen_de_existencias_UC)
    if (htmlExistencias) {
      const exi = this.extractTable(htmlExistencias, ["articulo", "promedio", "costo"]);
      const eiArticulo = this.colIndex(exi.header, "articulo");
      const eiNombre = this.colIndex(exi.header, "nombre");
      const eiProv = this.colIndex(exi.header, "proveedor");
      const eiIva = this.colIndex(exi.header, "iva");
      const eiExi = this.colIndex(exi.header, "exi.");
      const eiProm = this.colIndex(exi.header, ["promedio", "costo"]);

      for (const r of exi.body) {
        if (r.length <= Math.max(eiArticulo, 0)) continue;
        const raw = (r[eiArticulo !== -1 ? eiArticulo : 0] || "").trim();
        if (!raw || /registro\(s\)/i.test(raw) || /^TOTAL/i.test(raw)) continue;

        let codigo = raw;
        if (raw.includes("|")) codigo = raw.split("|")[0].trim();
        if (!codigo || /^articulo/i.test(codigo)) continue;

        const nombre = eiNombre !== -1 ? (r[eiNombre] || "").trim() : (r[1] || "").trim();
        const proveedor = eiProv !== -1 ? (r[eiProv] || "").trim() : "";
        const existencia = eiExi !== -1 ? this.toFloat(r[eiExi]) : 0;
        let ivaPct = 0;
        if (eiIva !== -1) {
          const rawIva = (r[eiIva] || "").toUpperCase();
          if (rawIva.includes("19") || rawIva.startsWith("B")) ivaPct = 0.19;
        }
        let costo = 0;
        if (eiProm !== -1) {
          costo = this.toFloat(r[eiProm]);
        } else if (r.length >= 13) {
          costo = this.toFloat(r[12]);
        }

        if (!products.has(codigo)) {
          products.set(codigo, {
            codigo,
            descripcion: nombre || codigo,
            iva_pct: ivaPct,
            existencia,
            costo,
            proveedor
          });
        } else {
          const p = products.get(codigo);
          if (costo > p.costo) p.costo = costo;
          if (eiExi !== -1) p.existencia = existencia;
          if (!p.proveedor && proveedor) p.proveedor = proveedor;
          if (!p.iva_pct && ivaPct) p.iva_pct = ivaPct;
          if (nombre && !p.descripcion) p.descripcion = nombre;
        }
      }
    }

    return Array.from(products.values());
  },

  parseClientes(html) {
    const rows = this.parseHtmlRows(html);
    const clientes = [];
    for (const cells of rows) {
      if (cells.length < 6) continue;
      let nombre = (cells[1] || "").replace(/^[, \t\r\n]+/, "").trim();
      const ciudad = (cells[3] || "").trim();
      const nit = (cells[5] || "").trim();
      // Descartar la fila de encabezado del reporte (Nombre / Ciudad / Nit)
      if (/^(nombre|clave)$/i.test(nombre) || /^nit$/i.test(nit)) continue;
      if (!nombre || /^TOTAL/i.test(nombre) || /^Directorio/i.test(nombre)) continue;
      clientes.push({ nombre, ciudad, nit });
    }
    return clientes;
  },

  async readFileFromHandle(fileHandle) {
    const file = await fileHandle.getFile();
    const buffer = await file.arrayBuffer();
    return new TextDecoder("iso-8859-1").decode(buffer);
  },

  async readFileFromInput(file) {
    const buffer = await file.arrayBuffer();
    return new TextDecoder("iso-8859-1").decode(buffer);
  },

  async syncFromFolder(onProgress) {
    let dirHandle = null;
    try {
      dirHandle = await FolderSaver._withTimeout(this.getSavedFolder(), 3000, "carpeta de datos");
    } catch (e) {
      console.warn("No se pudo leer la carpeta de datos:", e);
    }
    let permisoOk = false;
    if (dirHandle) {
      try {
        permisoOk = await FolderSaver._withTimeout(FolderSaver._verifyPermission(dirHandle, "read"), 4000, "permiso de carpeta");
      } catch (e) {
        console.warn("Permiso de carpeta de datos no concedido:", e);
      }
    }
    if (!dirHandle || !permisoOk) {
      dirHandle = await this.pickFolder();
    }

    onProgress({ pct: 5, msg: `Buscando archivos en carpeta "${dirHandle.name}"...` });

    let fileHandleArt = null;
    let fileHandleProd = null;
    let fileHandleClie = null;

    try {
      fileHandleArt = await dirHandle.getFileHandle("Listado_de_articulos.xls");
    } catch {
      for await (const [name, handle] of dirHandle.entries()) {
        if (handle.kind === "file" && /listado.*articulos.*\.xls/i.test(name)) {
          fileHandleArt = handle;
          break;
        }
      }
    }

    try {
      fileHandleProd = await dirHandle.getFileHandle("Resumen_de_existencias_UC.xls");
    } catch {
      for await (const [name, handle] of dirHandle.entries()) {
        if (handle.kind === "file" && /resumen.*existencias.*\.xls/i.test(name)) {
          fileHandleProd = handle;
          break;
        }
      }
    }

    try {
      fileHandleClie = await dirHandle.getFileHandle("Directorio.xls");
    } catch {
      for await (const [name, handle] of dirHandle.entries()) {
        if (handle.kind === "file" && /directorio.*\.xls/i.test(name)) {
          fileHandleClie = handle;
          break;
        }
      }
    }

    if (!fileHandleArt && !fileHandleProd) {
      throw new Error(`No se encontró ni "Listado_de_articulos.xls" ni "Resumen_de_existencias_UC.xls" en la carpeta "${dirHandle.name}".`);
    }
    if (!fileHandleClie) {
      throw new Error(`No se encontró el archivo "Directorio.xls" en la carpeta "${dirHandle.name}".`);
    }

    onProgress({ pct: 15, msg: "Leyendo archivos de Excel..." });
    const htmlArt = fileHandleArt ? await this.readFileFromHandle(fileHandleArt) : null;
    const htmlProd = fileHandleProd ? await this.readFileFromHandle(fileHandleProd) : null;
    const htmlClie = await this.readFileFromHandle(fileHandleClie);

    return await this.uploadToSupabase(htmlArt, htmlProd, htmlClie, onProgress);
  },

  async syncFromFiles(files, onProgress) {
    onProgress({ pct: 10, msg: "Analizando archivos seleccionados..." });
    const fileList = Array.from(files || []);

    const fileArt = fileList.find(f => /listado.*articulos/i.test(f.name) || /articulos/i.test(f.name));
    const fileProd = fileList.find(f => /resumen.*existencias/i.test(f.name) || /existencias/i.test(f.name));
    const fileClie = fileList.find(f => /directorio/i.test(f.name) || /clientes/i.test(f.name));

    if (!fileArt && !fileProd) {
      throw new Error("Debes incluir al menos 'Listado_de_articulos.xls' o 'Resumen_de_existencias_UC.xls'");
    }
    if (!fileClie) {
      throw new Error("Debes incluir el archivo de clientes 'Directorio.xls'");
    }

    onProgress({ pct: 15, msg: "Leyendo contenido de los archivos..." });
    const htmlArt = fileArt ? await this.readFileFromInput(fileArt) : null;
    const htmlProd = fileProd ? await this.readFileFromInput(fileProd) : null;
    const htmlClie = await this.readFileFromInput(fileClie);

    return await this.uploadToSupabase(htmlArt, htmlProd, htmlClie, onProgress);
  },

  async _fetchTable(table) {
    const sb = getSb();
    const rows = [];
    let from = 0;
    const step = 1000;
    for (;;) {
      const orderCol = table === "productos" ? "codigo" : "nombre";
      const { data, error } = await sb.from(table).select("*").order(orderCol).range(from, from + step - 1);
      if (error) throw new Error(`No se pudo leer la tabla ${table}: ${error.message}`);
      if (!data || !data.length) break;
      rows.push(...data);
      if (data.length < step) break;
      from += step;
    }
    return rows;
  },

  async _countTable(table) {
    const sb = getSb();
    const { count, error } = await sb.from(table).select("id", { count: "exact", head: true });
    if (error) throw new Error(`No se pudo verificar la tabla ${table}: ${error.message}`);
    return Number(count) || 0;
  },

  async _clearTable(table) {
    const sb = getSb();
    const { error } = await sb.from(table).delete().neq("id", "00000000-0000-0000-0000-000000000000");
    if (error) throw new Error(`No se pudo vaciar la tabla ${table}: ${error.message}`);
    // Si la nube rechazó el borrado (permisos), lo dice sin error: se verifica antes de insertar
    const restantes = await this._countTable(table);
    if (restantes > 0) {
      throw new Error(`La nube rechazó el vaciado de ${table} (quedan ${restantes} registros). No se insertó nada nuevo.`);
    }
  },

  async _insertChunks(table, rows, onRow) {
    const sb = getSb();
    const chunk = 500;
    for (let i = 0; i < rows.length; i += chunk) {
      const slice = rows.slice(i, i + chunk);
      const { error } = await sb.from(table).insert(slice);
      if (error) throw new Error(`Error subiendo ${table} a Supabase: ${error.message}`);
      if (onRow) onRow(Math.min(i + chunk, rows.length));
    }
  },

  async _restoreBackup(backupProd, backupClie, tablasVaciadas) {
    // Solo se restaura lo que realmente llegó a borrarse, para no duplicar datos
    let todoOk = true;
    for (const table of tablasVaciadas || ["productos", "clientes"]) {
      try {
        await this._clearTable(table);
        const rows = table === "productos" ? backupProd : backupClie;
        if (rows && rows.length) await this._insertChunks(table, rows);
      } catch (e) {
        todoOk = false;
        console.error("Error restaurando respaldo de " + table + ":", e);
      }
    }
    return todoOk;
  },

  async uploadToSupabase(htmlArt, htmlProd, htmlClie, onProgress) {
    if (this._syncing) throw new Error("Ya hay una sincronización en curso. Espera a que termine antes de volver a intentar.");
    this._syncing = true;
    try {
      return await this._uploadToSupabase(htmlArt, htmlProd, htmlClie, onProgress);
    } finally {
      this._syncing = false;
    }
  },

  async _uploadToSupabase(htmlArt, htmlProd, htmlClie, onProgress) {
    const sb = getSb();
    if (!sb) throw new Error("No hay conexión con Supabase.");

    onProgress({ pct: 20, msg: "Procesando productos y clientes..." });
    const productos = this.parseCatalog(htmlArt, htmlProd);
    const clientes = this.parseClientes(htmlClie);

    if (!productos.length) throw new Error("No se encontraron productos válidos en los archivos de catálogo.");
    if (!clientes.length) throw new Error("No se encontraron clientes válidos en el archivo de directorio.");

    onProgress({ pct: 26, msg: "Respaldando información actual..." });
    let backupProd = [], backupClie = [];
    try {
      backupProd = await this._fetchTable("productos");
      backupClie = await this._fetchTable("clientes");
    } catch (e) {
      throw new Error("Se abortó por seguridad para no perder datos: " + e.message);
    }

    const totalRecords = productos.length + clientes.length;
    let processedRecords = 0;
    const vaciadas = [];

    try {
      onProgress({ pct: 30, msg: "Preparando base de datos en la nube..." });
      await this._clearTable("productos");
      vaciadas.push("productos");
      await this._clearTable("clientes");
      vaciadas.push("clientes");

      await this._insertChunks("productos", productos, done => {
        processedRecords = done;
        const pct = 30 + Math.round((processedRecords / totalRecords) * 60);
        onProgress({
          pct,
          msg: `Subiendo catálogo de productos (${done.toLocaleString("es-CO")}/${productos.length.toLocaleString("es-CO")})...`
        });
      });

      await this._insertChunks("clientes", clientes, done => {
        const pct = 30 + Math.round(((productos.length + done) / totalRecords) * 60);
        onProgress({
          pct,
          msg: `Subiendo clientes (${done.toLocaleString("es-CO")}/${clientes.length.toLocaleString("es-CO")})...`
        });
      });
    } catch (e) {
      let mensajeRestaurado = "";
      if (vaciadas.length) {
        onProgress({ pct: 60, msg: "Ocurrió un error, restaurando el respaldo anterior..." });
        const restaurado = await this._restoreBackup(backupProd, backupClie, vaciadas);
        mensajeRestaurado = restaurado
          ? " Se restauró la información anterior."
          : " No se pudo restaurar automáticamente el respaldo; vuelve a sincronizar para completar los datos.";
      }
      throw new Error(e.message + mensajeRestaurado);
    }

    onProgress({ pct: 95, msg: "Recargando catálogo actualizado..." });
    await AppInit.bootCatalog();
    onProgress({ pct: 100, msg: "¡Base de datos actualizada con éxito!" });

    return {
      productos: productos.length,
      clientes: clientes.length
    };
  }
};
window.DataSync = DataSync;



let STATE = {
  datos: [],
  cyp: { clientes: [], asesores: [] },
  cotizaciones: [],
  seq: {},
  lastUpdate: null,
  config: {
    showImages: false
  }
};

function persistStateLocal() {
  try {
    // Excluir imágenes base64 de la caché local para evitar QuotaExceededError (límite ~5 MB)
    const stateToSave = {
      ...STATE,
      cotizaciones: (STATE.cotizaciones || []).map(c => ({
        ...c,
        showImages: Boolean(c.showImages || (Array.isArray(c.items) && c.items.some(it => it.imagen && String(it.imagen).trim().length > 0))),
        items: (c.items || []).map(it => ({ ...it, imagen: "" }))
      }))
    };
    localStorage.setItem("cotizador_state_cache", JSON.stringify(stateToSave));
  } catch (e) {
    console.warn("⚠️ No se pudo guardar la caché local (posiblemente por falta de espacio):", e);
  }
}

function loadStateLocal() {
  try {
    const raw = localStorage.getItem("cotizador_state_cache");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        STATE = {
          ...STATE,
          ...parsed,
          config: { ...(STATE.config || { showImages: false }), ...(parsed.config || {}) }
        };
      }
    }
  } catch (e) {}
}

const DB = {
  getDatos() { return STATE.datos || []; },
  getCYP() { return STATE.cyp || { clientes: [], asesores: [] }; },
  getCotizaciones() { return STATE.cotizaciones || []; },
  setCotizaciones(v) { STATE.cotizaciones = v; persistStateLocal(); },
  nextNumero() {
    const year = new Date().getFullYear();
    const cots = STATE.cotizaciones || [];
    let maxN = 0;
    cots.forEach(c => {
      const m = String(c.numero || "").match(/^(?:C-)?(\d{4})-(\d+)$/);
      if (m && Number(m[1]) === year) {
        maxN = Math.max(maxN, parseInt(m[2], 10));
      }
    });
    return `C-${year}-${maxN + 1}`;
  }
};

function bumpNumero(numero) {
  // Preservar siempre el formato C-YYYY-N
  const m = /^(C-\d{4}-)(\d+)$/.exec(String(numero || ""));
  if (m) return m[1] + (parseInt(m[2], 10) + 1);
  // Fallback para formatos sin prefijo C-
  const parts = String(numero || "").split("-");
  parts[parts.length - 1] = String((Number(parts[parts.length - 1]) || 0) + 1);
  return parts.join("-");
}

// Último consecutivo real en la nube (null si no se pudo consultar)
async function fetchMaxNumeroCloud(sb, year) {
  if (!sb) return null;
  let maxN = 0;
  let from = 0;
  const step = 1000;
  for (;;) {
    const { data, error } = await sb.from("cotizaciones")
      .select("numero")
      .like("numero", `C-${year}-%`)
      .order("numero", { ascending: true })
      .range(from, from + step - 1);
    if (error) return null;
    if (!data || !data.length) break;
    for (const r of data) {
      const m = String(r.numero || "").match(/^C-(\d{4})-(\d+)$/);
      if (m && Number(m[1]) === year) maxN = Math.max(maxN, parseInt(m[2], 10));
    }
    if (data.length < step) break;
    from += step;
  }
  return maxN;
}

// Siguiente número consultando la nube en el momento de guardar;
// si la nube no responde, se usa la lista local como respaldo
async function nextNumeroCloud(sb) {
  const year = new Date().getFullYear();
  const localNext = parseInt(String(DB.nextNumero()).split("-").pop(), 10) || 1;
  const cloudMax = await fetchMaxNumeroCloud(sb, year);
  const next = cloudMax == null ? localNext : Math.max(localNext, cloudMax + 1);
  return `C-${year}-${next}`;
}

const DEFAULT_OBSERVACIONES =
  "Favor consignar a: Bancolombia – Cuenta de Ahorros N.º 72600001670, a nombre de Representaciones M&M Medical SAS.\n\n" +
  "No somos grandes contribuyentes ni autorretenedores de renta.\n\n" +
  "Somos grandes contribuyentes de ICA en Bucaramanga – Res. 1017 del 31/05/2021. Favor no practicar ReteICA en otros municipios.";

const DEFAULT_OBSERVACIONES_PRODUCTOS =
  "Garantía: 1 Año para equipos, 3 Meses para accesorios. Para elementos desechables y/o consumibles solo aplica garantía por defectos de fabricación. La garantía no incluye daños de elementos por desgaste natural, descuido, manipulación o uso indebido y pierde validez si los equipos son reparados, modificados o alterados.";

function toast(msg, isError, duration) {
  const t = document.getElementById("toast");
  if (!t) return;
  const m = /^(✅|⚠️|❌|⏳)\s*/u.exec(String(msg));
  t.textContent = m ? String(msg).slice(m[0].length) : msg;
  if (m || isError) t.insertAdjacentHTML("afterbegin", isError || (m && m[1] === "⚠️") ? '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.500L22 20.500H2zM12 10v5M12 17.800v.1"/></svg>' : m[1] === "⏳" ? '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>' : '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12.500l2.700 2.700L16 9.500"/></svg>');
  t.className = "toast show" + (isError ? " error" : "");
  clearTimeout(toast._h);
  toast._h = setTimeout(() => t.classList.remove("show"), duration || 3500);
}

function fmtCOP(n) {
  n = Math.round(Number(n) || 0);
  return "$" + n.toLocaleString("es-CO");
}

function parseNum(v) {
  if (typeof v === "number") return v;
  if (!v) return 0;
  let s = String(v).trim().replace(/[^\d.,-]/g, "");
  if (!s || s === "-") return 0;
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  if (lastComma > lastDot) {
    // Formato es-CO: 1.234,56 o 1234,56 → el separador decimal es la coma
    s = s.replace(/\./g, "").replace(/,/g, ".");
  } else if (lastDot >= 0 && lastComma >= 0) {
    // Formato con miles por coma: 1,234.56
    s = s.replace(/,/g, "");
  } else if (lastDot >= 0 && s.split(".").length > 2) {
    // Varios puntos: son separadores de miles (1.234.567)
    s = s.replace(/\./g, "");
  }
  return Number(s) || 0;
}

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Normaliza texto: minúsculas y sin tildes, para búsquedas tolerantes a acentos
function norm(s) {
  return String(s == null ? "" : s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

// Búsqueda inteligente y flexible: insensible a mayúsculas, tildes, espacios, guiones y con soporte multipalabra
function matchSearch(text, query) {
  const qNorm = norm(query).trim();
  if (!qNorm) return false;
  const tNorm = norm(text);
  if (tNorm.includes(qNorm)) return true;

  // Comparación ignorando separadores como espacios, guiones y puntos
  const cleanQ = qNorm.replace(/[\s\-_.,/]/g, "");
  const cleanT = tNorm.replace(/[\s\-_.,/]/g, "");
  if (cleanQ && cleanT.includes(cleanQ)) return true;

  // Búsqueda multipalabra (todas las palabras deben coincidir)
  const tokens = qNorm.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    return tokens.every(tok => {
      const cleanTok = tok.replace(/[\s\-_.,/]/g, "");
      return tNorm.includes(tok) || (cleanTok && cleanT.includes(cleanTok));
    });
  }
  return false;
}

function formatFechaHora(isoStr) {
  if (!isoStr) return "Sin registros previos";
  try {
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return "Sin registros previos";
    return d.toLocaleString("es-CO", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true
    });
  } catch (e) {
    return "Sin registros previos";
  }
}

/* ---------- IMAGE HELPER (Archivos, Portapapeles, Google Images) ---------- */
const ImageHelper = {
  fileToDataUrl(file, maxWidth = 500, maxHeight = 500) {
    return new Promise((resolve, reject) => {
      if (!file) return reject(new Error("No file"));
      const reader = new FileReader();
      reader.onload = (e) => {
        const rawUrl = e.target.result;
        const img = new Image();
        img.onload = () => {
          let w = img.width || 100;
          let h = img.height || 100;
          if (w > maxWidth || h > maxHeight) {
            const ratio = Math.min(maxWidth / w, maxHeight / h);
            w = Math.round(w * ratio);
            h = Math.round(h * ratio);
          }
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, w);
          canvas.height = Math.max(1, h);
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL("image/jpeg", 0.88);
          resolve(dataUrl);
        };
        img.onerror = () => resolve(rawUrl);
        img.src = rawUrl;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  },

  async handlePasteEvent(e, onImageExtracted) {
    const items = (e.clipboardData || e.originalEvent?.clipboardData)?.items;
    if (items) {
      for (let i = 0; i < items.length; i++) {
        if (items[i].type && items[i].type.indexOf("image") !== -1) {
          const blob = items[i].getAsFile();
          if (blob) {
            e.preventDefault();
            e.stopPropagation();
            const dataUrl = await this.fileToDataUrl(blob);
            onImageExtracted(dataUrl);
            return true;
          }
        }
      }
    }
    const pastedText = (e.clipboardData || window.clipboardData)?.getData("text");
    if (pastedText && /^https?:\/\/.*\.(png|jpg|jpeg|webp|gif|svg)(\?.*)?$/i.test(pastedText.trim())) {
      e.preventDefault();
      e.stopPropagation();
      const url = pastedText.trim();
      const img = new Image();
      img.crossOrigin = "Anonymous";
      img.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0);
          onImageExtracted(canvas.toDataURL("image/jpeg", 0.88));
        } catch (err) {
          onImageExtracted(url);
        }
      };
      img.onerror = () => onImageExtracted(url);
      img.src = url;
      return true;
    }
    return false;
  }
};

/* ============================================================
   ROUTER
   ============================================================ */
const Router = {
  current: "home",
  go(view, opts) {
    try {
      document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
      const target = document.getElementById("view-" + view);
      if (target) target.classList.add("active");
      const shell = document.querySelector(".app-shell");
      if (shell) shell.classList.toggle("wide-nueva", view === "nueva");
      this.current = view;
      if (view === "nueva") Views.renderNueva(opts && opts.record);
      if (view === "guardadas") Views.renderGuardadas();
      if (view === "asesores") Views.renderAsesores();
      if (view === "actualizar-excel") Views.renderActualizarExcel();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      console.error(e);
      toast("Error al abrir pantalla: " + e.message, true);
    }
  }
};

window.addEventListener("error", e => { console.error(e.error || e.message); });
window.addEventListener("unhandledrejection", e => { console.error(e.reason); });

/* ============================================================
   AUTOCOMPLETE
   ============================================================ */
function attachAutocomplete(inputEl, listEl, getItems, renderItem, onPick, itemClass = "ac-item") {
  if (!inputEl || !listEl) return;
  let hi = -1, items = [];
  function close() { listEl.classList.remove("show"); listEl.innerHTML = ""; hi = -1; }

  inputEl.addEventListener("input", () => {
    const q = norm(inputEl.value);
    items = q ? getItems(q).slice(0, 40) : [];
    if (!items.length) return close();
    listEl.innerHTML = items.map((it, i) => `<div class="${itemClass}" data-i="${i}">${renderItem(it)}</div>`).join("");
    listEl.classList.add("show");
    hi = -1;
  });

  listEl.addEventListener("mousedown", e => {
    const row = e.target.closest(`.${itemClass.split(" ")[0]}`) || e.target.closest(".ac-item");
    if (!row) return;
    e.preventDefault();
    onPick(items[+row.dataset.i]);
    close();
  });

  inputEl.addEventListener("keydown", e => {
    const rows = [...listEl.querySelectorAll(`.${itemClass.split(" ")[0]}`)];
    if (!rows.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); hi = Math.min(hi + 1, rows.length - 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); hi = Math.max(hi - 1, 0); }
    else if (e.key === "Enter") {
      e.preventDefault();
      if (hi >= 0 && items[hi]) { onPick(items[hi]); close(); }
      return;
    } else if (e.key === "Escape") {
      close();
      return;
    } else return;
    rows.forEach((r, i) => r.classList.toggle("hi", i === hi));
    rows[hi] && rows[hi].scrollIntoView({ block: "nearest" });
  });

  inputEl.addEventListener("blur", () => setTimeout(close, 200));
}

/* ============================================================
   COMBO DROPDOWN PERSONALIZADO (Lista desplegable + escritura libre)
   ============================================================ */
function attachDropdownCombo(inputEl, dropdownEl, arrowBtnEl, options) {
  if (!inputEl || !dropdownEl) return;
  let hi = -1;

  function render(filter = "") {
    const q = norm(filter);
    const filtered = q ? options.filter(o => norm(o).includes(q)) : options;
    const currentVal = norm(inputEl.value);

    if (!filtered.length) {
      dropdownEl.innerHTML = `<div style="padding:10px 14px;font-size:12.5px;color:var(--texto-suave);text-align:center">No hay coincidencias (puedes escribir texto libre)</div>`;
    } else {
      dropdownEl.innerHTML = filtered.map((opt, i) => {
        const isSelected = norm(opt) === currentVal;
        return `
          <div class="combo-option ${isSelected ? "selected" : ""}" data-i="${i}" data-val="${esc(opt)}">
            <span>${esc(opt)}</span>
            ${isSelected ? `<span style="color:var(--teal-600);font-size:13px;font-weight:bold">✓</span>` : ""}
          </div>
        `;
      }).join("");
    }
    hi = -1;
  }

  function open() {
    render(inputEl.value);
    dropdownEl.classList.add("show");
  }

  function close() {
    dropdownEl.classList.remove("show");
    hi = -1;
  }

  function toggle() {
    if (dropdownEl.classList.contains("show")) {
      close();
    } else {
      render("");
      dropdownEl.classList.add("show");
      inputEl.focus();
    }
  }

  inputEl.addEventListener("focus", () => open());
  inputEl.addEventListener("click", () => open());
  inputEl.addEventListener("input", () => {
    render(inputEl.value);
    dropdownEl.classList.add("show");
  });

  if (arrowBtnEl) {
    arrowBtnEl.addEventListener("mousedown", e => {
      e.preventDefault();
      toggle();
    });
  }

  dropdownEl.addEventListener("mousedown", e => {
    const optEl = e.target.closest(".combo-option");
    if (!optEl || !optEl.dataset.val) return;
    e.preventDefault();
    inputEl.value = optEl.dataset.val;
    close();
    inputEl.classList.remove("err");
    inputEl.dispatchEvent(new Event("input", { bubbles: true }));
    inputEl.dispatchEvent(new Event("change", { bubbles: true }));
  });

  inputEl.addEventListener("blur", () => setTimeout(close, 200));

  inputEl.addEventListener("keydown", e => {
    const rows = [...dropdownEl.querySelectorAll(".combo-option")];
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!dropdownEl.classList.contains("show")) { open(); return; }
      if (!rows.length) return;
      hi = Math.min(hi + 1, rows.length - 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!rows.length) return;
      hi = Math.max(hi - 1, 0);
    } else if (e.key === "Enter") {
      if (dropdownEl.classList.contains("show") && hi >= 0 && rows[hi] && rows[hi].dataset.val) {
        e.preventDefault();
        inputEl.value = rows[hi].dataset.val;
        close();
        return;
      }
    } else if (e.key === "Escape") {
      close();
      return;
    } else return;

    rows.forEach((r, i) => r.classList.toggle("hi", i === hi));
    rows[hi] && rows[hi].scrollIntoView({ block: "nearest" });
  });
}

// Deshabilitar modificación de valores numéricos con el scroll / rueda del mouse
window.addEventListener("wheel", function (e) {
  if (document.activeElement && document.activeElement.tagName === "INPUT" && document.activeElement.type === "number") {
    document.activeElement.blur();
  }
}, { passive: true });

/* ============================================================
   INICIALIZACIÓN Y CARGA DE SUPABASE
   ============================================================ */
const AppInit = {
  async boot() {
    loadStateLocal();
    await FolderSaver.initReset();
    const sb = getSb();
    const badge = document.getElementById("cloudStatus");

    if (!sb) {
      console.warn("Supabase no está disponible en este momento, usando caché local.");
      if (badge) {
        badge.innerHTML = '<span class="cloud-dot" style="background:#f59e0b"></span> Sin conexión · Caché local';
        badge.style.color = "#92400e";
        badge.style.background = "#fffbeb";
        badge.style.borderColor = "#fde68a";
      }
      return false;
    }

    try {
      // Carga en paralelo de asesores, clientes, cotizaciones y productos
      const [dbAsesoresRes, allClientes, allCotizaciones, productsRes] = await Promise.all([
        sb.from("asesores").select("nombre").order("nombre"),
        (async () => {
          let clientes = [];
          let fromC = 0;
          const stepC = 1000;
          let hasMoreC = true;
          while (hasMoreC) {
            const { data: chunkC, error: errC } = await sb.from("clientes")
              .select("nombre, ciudad, nit")
              .order("nombre")
              .range(fromC, fromC + stepC - 1);
            if (errC || !chunkC || !chunkC.length) {
              hasMoreC = false;
            } else {
              clientes.push(...chunkC);
              if (chunkC.length < stepC) hasMoreC = false;
              else fromC += stepC;
            }
          }
          return clientes;
        })(),
        (async () => {
          let cotizaciones = [];
          let fromCot = 0;
          const stepCot = 1000;
          let hasMoreCot = true;
          while (hasMoreCot) {
            const { data: chunkCot, error: errCot } = await sb.from("cotizaciones")
              .select("*")
              .order("created_at", { ascending: false })
              .range(fromCot, fromCot + stepCot - 1);
            if (errCot || !chunkCot || !chunkCot.length) {
              hasMoreCot = false;
            } else {
              cotizaciones.push(...chunkCot);
              if (chunkCot.length < stepCot) hasMoreCot = false;
              else fromCot += stepCot;
            }
          }
          return cotizaciones;
        })(),
        (async () => {
          let products = [];
          let from = 0;
          const step = 1000;
          let hasMore = true;
          let latestUpdated = null;
          while (hasMore) {
            const { data: dbProd, error } = await sb.from("productos")
              .select("codigo, descripcion, iva_pct, existencia, costo, proveedor, updated_at")
              .order("codigo", { ascending: true })
              .range(from, from + step - 1);
            if (error || !dbProd || !dbProd.length) {
              hasMore = false;
            } else {
              products.push(...dbProd);
              dbProd.forEach(p => {
                if (p && p.updated_at && (!latestUpdated || String(p.updated_at) > String(latestUpdated))) {
                  latestUpdated = p.updated_at;
                }
              });
              if (dbProd.length < step) hasMore = false;
              else from += step;
            }
          }
          return { products, latestUpdated };
        })()
      ]);

      // 1. Asesores
      STATE.cyp.asesores = (dbAsesoresRes && dbAsesoresRes.data && Array.isArray(dbAsesoresRes.data))
        ? dbAsesoresRes.data.map(a => a.nombre)
        : [];

      // 2. Clientes
      STATE.cyp.clientes = (allClientes || []).map(c => ({ cliente: c.nombre, ciudad: c.ciudad, nit: c.nit }));

      // 3. Cotizaciones
      STATE.cotizaciones = (allCotizaciones || []).map(c => {
        const hasItemImages = Array.isArray(c.items) && c.items.some(it => it.imagen && String(it.imagen).trim().length > 0);
        let obsGen = c.observaciones || "";
        let obsProd = "";
        const m = obsGen.match(/^\[OBS_PRODUCTOS\]([\s\S]*?)\[\/OBS_PRODUCTOS\]\s*/);
        if (m) {
          obsProd = m[1].trim();
          obsGen = obsGen.slice(m[0].length).trim();
        }
        return {
          numero: c.numero,
          fecha: c.fecha,
          cliente: c.cliente_nombre,
          nit: c.cliente_nit,
          ciudad: c.cliente_ciudad,
          contacto: c.contacto || "",
          asesor: c.asesor_nombre,
          tiempoEntrega: c.tiempo_entrega,
          formaPago: c.forma_pago,
          validez: c.validez,
          observaciones: obsGen,
          observacionesProductos: c.observaciones_productos || obsProd || "",
          subtotal: Number(c.subtotal) || 0,
          iva: Number(c.iva) || 0,
          total: Number(c.total) || 0,
          showImages: Boolean(c.show_images === true || hasItemImages),
          items: c.items || []
        };
      });

      // 4. Productos
      const allProducts = (productsRes && productsRes.products) || [];
      STATE.datos = allProducts.map(p => {
        const rawIva = Number(p.iva_pct) || 0;
        const ivaPct = rawIva > 1 ? rawIva / 100 : rawIva;
        return [
          p.codigo,
          p.descripcion,
          ivaPct,
          Number(p.existencia) || 0,
          Number(p.costo) || 0,
          p.proveedor || ""
        ];
      });

      if (productsRes && productsRes.latestUpdated) {
        STATE.lastUpdate = productsRes.latestUpdated;
      } else if (allProducts.length === 0) {
        STATE.lastUpdate = null;
      }

      persistStateLocal();
      console.log(`✅ Conectado a Supabase: ${STATE.datos.length} productos, ${STATE.cyp.clientes.length} clientes, ${STATE.cyp.asesores.length} asesores, ${STATE.cotizaciones.length} cotizaciones.`);

      if (badge) {
        badge.innerHTML = '<span class="cloud-dot"></span> Supabase · Conectado';
        badge.style.color = "";
        badge.style.background = "";
        badge.style.borderColor = "";
      }
      return true;
    } catch (e) {
      console.error("Error sincronizando con Supabase:", e);
      if (badge) {
        badge.innerHTML = '<span class="cloud-dot" style="background:#dc2626"></span> Error de conexión';
        badge.style.color = "#991b1b";
        badge.style.background = "#fef2f2";
        badge.style.borderColor = "#fecaca";
      }
      return false;
    }
  },

  // Recarga solo catálogo (productos + clientes + asesores) sin tocar cotizaciones en edición
  async bootCatalog() {
    const sb = getSb();
    if (!sb) return;
    try {
      const [dbAsesoresRes, allClientes, productsRes] = await Promise.all([
        sb.from("asesores").select("nombre").order("nombre"),
        (async () => {
          let clientes = [];
          let fromC = 0;
          let hasMoreC = true;
          while (hasMoreC) {
            const { data: chunkC, error: errC } = await sb.from("clientes")
              .select("nombre, ciudad, nit").order("nombre").range(fromC, fromC + 999);
            if (errC || !chunkC || !chunkC.length) { hasMoreC = false; }
            else {
              clientes.push(...chunkC);
              if (chunkC.length < 1000) hasMoreC = false;
              else fromC += 1000;
            }
          }
          return clientes;
        })(),
        (async () => {
          let products = [];
          let from = 0;
          let hasMore = true;
          let latestUpdated = null;
          while (hasMore) {
            const { data: dbProd, error } = await sb.from("productos")
              .select("codigo, descripcion, iva_pct, existencia, costo, proveedor, updated_at")
              .order("codigo", { ascending: true })
              .range(from, from + 999);
            if (error || !dbProd || !dbProd.length) { hasMore = false; }
            else {
              products.push(...dbProd);
              dbProd.forEach(p => {
                if (p && p.updated_at && (!latestUpdated || String(p.updated_at) > String(latestUpdated))) {
                  latestUpdated = p.updated_at;
                }
              });
              if (dbProd.length < 1000) hasMore = false;
              else from += 1000;
            }
          }
          return { products, latestUpdated };
        })()
      ]);

      STATE.cyp.asesores = (dbAsesoresRes && dbAsesoresRes.data && Array.isArray(dbAsesoresRes.data))
        ? dbAsesoresRes.data.map(a => a.nombre) : [];
      STATE.cyp.clientes = (allClientes || []).map(c => ({ cliente: c.nombre, ciudad: c.ciudad, nit: c.nit }));

      const allProducts = (productsRes && productsRes.products) || [];
      STATE.datos = allProducts.map(p => {
        const rawIva = Number(p.iva_pct) || 0;
        return [p.codigo, p.descripcion, rawIva > 1 ? rawIva / 100 : rawIva,
          Number(p.existencia) || 0, Number(p.costo) || 0, p.proveedor || ""];
      });
      if (productsRes && productsRes.latestUpdated) STATE.lastUpdate = productsRes.latestUpdated;
      persistStateLocal();
    } catch (e) {
      console.error("Error recargando catálogo:", e);
    }
  }
};

function startAppInit() {
  AppInit.ready = AppInit.boot().catch(e => console.error("Error en la carga inicial:", e));
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", startAppInit);
} else {
  startAppInit();
}

/* ============================================================
   VISTAS
   ============================================================ */
const Views = {};

/* ---------- 📊 ACTUALIZAR DATOS (SINCRONIZACIÓN Y RESUMEN) ---------- */
Views.renderActualizarExcel = async function () {
  const el = document.getElementById("view-actualizar-excel");
  const totalProd = (STATE.datos || []).length;
  const totalClie = ((STATE.cyp && STATE.cyp.clientes) || []).length;
  const fechaStr = formatFechaHora(STATE.lastUpdate);

  const hasFSA = ("showDirectoryPicker" in window);
  let savedFolder = null;
  if (hasFSA) {
    try { savedFolder = await FolderSaver._withTimeout(DataSync.getSavedFolder(), 2500, "carpeta de datos"); } catch {}
  }
  const folderName = savedFolder ? savedFolder.name : null;

  el.innerHTML = `
    <div class="section-head">
      <h2>Estado de la Base de Datos</h2>
      <span class="back" onclick="Router.go('home')">← Volver al inicio</span>
    </div>

    <div class="card">
      <div style="font-size:14.5px;font-weight:700;color:var(--azul-950);margin-bottom:4px">
        Resumen de Datos Disponibles
      </div>
      <div style="font-size:13px;color:var(--texto-suave);line-height:1.45;margin-bottom:16px">
        Información actual sincronizada en la nube (Supabase):
      </div>

      <div class="data-summary-box">
        <div class="data-metric">
          <div class="data-metric-val" id="metricProd">${totalProd.toLocaleString("es-CO")}</div>
          <div class="data-metric-lbl"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8"/></svg> Productos</div>
        </div>
        <div class="data-metric">
          <div class="data-metric-val" id="metricClie">${totalClie.toLocaleString("es-CO")}</div>
          <div class="data-metric-lbl"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.4c2.1.8 3.5 2.8 3.5 5.6"/></svg> Clientes</div>
        </div>
        <div class="data-metric" style="grid-column: span 1;">
          <div class="data-metric-val" id="metricFecha" style="font-size:14.5px;font-weight:700;margin-top:4px;color:var(--teal-700)">${fechaStr}</div>
          <div class="data-metric-lbl" style="margin-top:4px"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg> Última Actualización</div>
        </div>
      </div>

      <!-- Sincronizador Web desde Dropbox / Carpeta Local -->
      <div class="sync-card">
        <div class="sync-title">
          <span><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 4v5h-5M3 20v-5h5"/><path d="M20 9a8.5 8.5 0 0 0-15-2.500M4 15a8.5 8.5 0 0 0 15 2.500"/></svg> Actualizar desde Dropbox / Carpeta Local</span>
          ${folderName ? `<span class="sync-folder-info" id="badgeFolderName"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg> Carpeta: ${esc(folderName)}</span>` : `<span class="sync-folder-info" id="badgeFolderName" style="display:none"></span>`}
        </div>
        <div class="sync-desc">
          Coloca los archivos <b>Listado_de_articulos.xls</b> (catálogo completo con y sin existencias), <b>Resumen_de_existencias_UC.xls</b> (costos y existencias) y <b>Directorio.xls</b> (clientes) en la carpeta y presiona el botón para sincronizar.
        </div>

        <div class="sync-progress-wrap" id="syncProgressWrap">
          <div class="sync-progress-bar" id="syncProgressBar"></div>
        </div>
        <div class="sync-status-msg" id="syncStatusMsg"></div>

        <div class="sync-actions">
          ${hasFSA ? `
            <button class="btn btn-accent" id="btnSyncFolder" style="padding:10px 18px;font-size:13.5px">
              <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 4v5h-5M3 20v-5h5"/><path d="M20 9a8.5 8.5 0 0 0-15-2.500M4 15a8.5 8.5 0 0 0 15 2.500"/></svg> Sincronizar desde carpeta Dropbox
            </button>
            <button class="btn btn-ghost" id="btnChangeDataFolder" title="Cambiar la carpeta de origen">
              <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg> Cambiar carpeta
            </button>
          ` : ""}
          <label class="btn btn-ghost" style="cursor:pointer;margin:0" title="Selecciona los 2 archivos XLS manualmente">
            <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M12 18v-6M9.500 14.500L12 12l2.500 2.500"/></svg> Subir archivos Excel manualmente
            <input type="file" id="manualFileInput" multiple accept=".xls,.html,.xlsx" style="display:none">
          </label>
          <button class="btn btn-ghost" id="btnReloadSupabase" style="margin-left:auto"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 4v6h-6"/><path d="M20.500 15a9 9 0 1 1-2-9.500L21 10"/></svg> Recargar datos</button>
        </div>
      </div>
    </div>
  `;

  const progressWrap = document.getElementById("syncProgressWrap");
  const progressBar = document.getElementById("syncProgressBar");
  const statusMsg = document.getElementById("syncStatusMsg");
  const btnSync = document.getElementById("btnSyncFolder");
  const btnChange = document.getElementById("btnChangeDataFolder");
  const btnReload = document.getElementById("btnReloadSupabase");
  const manualInput = document.getElementById("manualFileInput");

  function showProgress(pct, msg) {
    if (progressWrap) progressWrap.style.display = "block";
    if (progressBar) progressBar.style.width = pct + "%";
    if (statusMsg) {
      statusMsg.style.display = "block";
      statusMsg.textContent = msg;
    }
  }

  function hideProgress() {
    setTimeout(() => {
      if (progressWrap) progressWrap.style.display = "none";
      if (statusMsg) statusMsg.style.display = "none";
    }, 4000);
  }

  function refreshMetrics() {
    const pCount = (STATE.datos || []).length;
    const cCount = ((STATE.cyp && STATE.cyp.clientes) || []).length;
    document.getElementById("metricProd").textContent = pCount.toLocaleString("es-CO");
    document.getElementById("metricClie").textContent = cCount.toLocaleString("es-CO");
    document.getElementById("metricFecha").textContent = formatFechaHora(STATE.lastUpdate);
  }

  // Sincronización desde Carpeta (Dropbox)
  if (btnSync) {
    btnSync.addEventListener("click", async () => {
      const origLabel = btnSync.innerHTML;
      btnSync.disabled = true;
      btnSync.textContent = "Sincronizando...";
      if (btnChange) btnChange.disabled = true;
      if (btnReload) btnReload.disabled = true;

      try {
        const result = await DataSync.syncFromFolder(({ pct, msg }) => showProgress(pct, msg));
        refreshMetrics();
        toast(`✅ ¡Éxito! Sincronizados ${result.productos.toLocaleString("es-CO")} productos y ${result.clientes.toLocaleString("es-CO")} clientes.`);
        // Actualizar badge de carpeta
        const saved = await DataSync.getSavedFolder();
        if (saved && document.getElementById("badgeFolderName")) {
          const b = document.getElementById("badgeFolderName");
          b.innerHTML = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg> Carpeta: ${esc(saved.name)}`;
          b.style.display = "inline-flex";
        }
      } catch (err) {
        console.error("Error en sincronización:", err);
        showProgress(100, err.message);
        toast(err.message, true);
      } finally {
        btnSync.disabled = false;
        btnSync.innerHTML = origLabel;
        if (btnChange) btnChange.disabled = false;
        if (btnReload) btnReload.disabled = false;
        hideProgress();
      }
    });
  }

  // Cambiar Carpeta
  if (btnChange) {
    btnChange.addEventListener("click", async () => {
      try {
        const handle = await DataSync.pickFolder();
        const b = document.getElementById("badgeFolderName");
        if (b) {
          b.innerHTML = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg> Carpeta: ${esc(handle.name)}`;
          b.style.display = "inline-flex";
        }
        toast(`✅ Carpeta configurada: ${handle.name}`);
      } catch (e) {
        if (e.name !== "AbortError") toast(e.message, true);
      }
    });
  }

  // Subir archivos manualmente (.xls)
  if (manualInput) {
    manualInput.addEventListener("change", async (e) => {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;

      if (btnSync) btnSync.disabled = true;
      if (btnReload) btnReload.disabled = true;

      try {
        const result = await DataSync.syncFromFiles(files, ({ pct, msg }) => showProgress(pct, msg));
        refreshMetrics();
        toast(`✅ ¡Éxito! Sincronizados ${result.productos.toLocaleString("es-CO")} productos y ${result.clientes.toLocaleString("es-CO")} clientes.`);
      } catch (err) {
        console.error("Error en subida manual:", err);
        showProgress(100, err.message);
        toast(err.message, true);
      } finally {
        if (btnSync) btnSync.disabled = false;
        if (btnReload) btnReload.disabled = false;
        manualInput.value = "";
        hideProgress();
      }
    });
  }

  // Recargar desde Supabase
  if (btnReload) {
    btnReload.addEventListener("click", async () => {
      btnReload.disabled = true;
      btnReload.textContent = "Recargando...";
      try {
        // Comprobar primero que la nube responde, para no mostrar una recarga vacía como si fuera éxito
        const sb = getSb();
        const probe = sb ? await sb.from("productos").select("codigo", { count: "exact", head: true }) : { error: true };
        if (!sb || probe.error) {
          toast("No se pudo recargar desde la nube: la conexión falló. Revisa tu internet e intenta de nuevo.", true);
          return;
        }
        const ok = await AppInit.boot();
        refreshMetrics();
        if (!ok) {
          toast("No se pudo recargar desde la nube. Revisa tu internet e intenta de nuevo.", true);
          return;
        }
        const pCount = (STATE.datos || []).length;
        const cCount = ((STATE.cyp && STATE.cyp.clientes) || []).length;
        toast(`Datos recargados: ${pCount.toLocaleString("es-CO")} productos y ${cCount.toLocaleString("es-CO")} clientes.`);
      } catch (e) {
        toast("Error al conectar con la nube: " + e.message, true);
      } finally {
        btnReload.disabled = false;
        btnReload.innerHTML = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 4v6h-6"/><path d="M20.500 15a9 9 0 1 1-2-9.500L21 10"/></svg> Recargar datos';
      }
    });
  }
};

/* ---------- 👤 ASESORES ---------- */
Views.renderAsesores = function () {
  const el = document.getElementById("view-asesores");
  el.innerHTML = `
    <div class="section-head">
      <h2>Asesores</h2>
      <span class="back" onclick="Router.go('home')">← Volver al inicio</span>
    </div>
    <div class="card">
      <div class="search-bar">
        <input id="asesorNombre" placeholder="Nombre del nuevo asesor..." maxlength="80" autocomplete="off">
        <button class="btn btn-accent" id="addAsesorBtn">+ Agregar</button>
      </div>
      <div id="asesorList"></div>
    </div>
  `;

  let editingIndex = -1;
  let deletingIndex = -1;

  function getAsesoresList() {
    if (!STATE.cyp) STATE.cyp = { clientes: [], asesores: [] };
    if (!Array.isArray(STATE.cyp.asesores)) STATE.cyp.asesores = [];
    return STATE.cyp.asesores;
  }

  let asesorBusy = false;

  // Guarda el cambio en la nube y lanza un error si no quedó hecho
  async function syncAsesoresToSupabase(nombre, accion, nombreAntiguo) {
    const sb = getSb();
    if (!sb) throw new Error("sin conexión con la nube");
    const tabla = () => sb.from("asesores");
    let res;
    if (accion === "add") {
      res = await tabla().insert([{ nombre }]).select("nombre");
    } else if (accion === "edit") {
      res = await tabla().update({ nombre }).eq("nombre", nombreAntiguo).select("nombre");
    } else {
      res = await tabla().delete().eq("nombre", nombre).select("nombre");
    }
    if (res.error) throw new Error(res.error.message || "la nube rechazó el cambio");
    if (res.data && res.data.length) return;

    // La nube respondió sin error pero no cambió nada
    if (accion === "delete") {
      const check = await tabla().select("nombre").eq("nombre", nombre);
      if (!check.error && check.data && !check.data.length) return; // ya lo habían eliminado
    }
    throw new Error("la nube no aplicó el cambio; recarga la página para ver la lista actual");
  }

  // Primero la nube; la pantalla solo cambia si la nube confirmó
  async function cambiarAsesor(btn, nombre, accion, nombreAntiguo, aplicar) {
    if (asesorBusy) return false;
    asesorBusy = true;
    if (btn) btn.disabled = true;
    try {
      await syncAsesoresToSupabase(nombre, accion, nombreAntiguo);
      STATE.cyp.asesores = aplicar([...getAsesoresList()]);
      persistStateLocal();
      return true;
    } catch (e) {
      console.warn("Error sincronizando asesor con Supabase:", e);
      const queFallo = { add: "agregar", edit: "actualizar", delete: "eliminar" }[accion];
      const motivo = /failed to fetch|networkerror/i.test(e.message || "") ? "no hay conexión con la nube, revisa tu internet" : (e.message || e);
      toast(`No se pudo ${queFallo} el asesor: ${motivo}. No se hizo ningún cambio.`, true, 7000);
      return false;
    } finally {
      asesorBusy = false;
      if (btn) btn.disabled = false;
    }
  }

  function paintAsesores() {
    const list = document.getElementById("asesorList");
    if (!list) return;
    const asesores = getAsesoresList();

    if (!asesores.length) {
      list.innerHTML = `<div class="empty" style="padding:24px 0">No hay asesores registrados. Agrega uno arriba.</div>`;
      return;
    }

    list.innerHTML = asesores.map((a, i) => {
      if (editingIndex === i) {
        return `
          <div class="list-row" style="grid-template-columns:1fr auto auto;gap:8px;background:#f0f9fa;padding:8px 12px;cursor:default">
            <input id="editAsesorInput_${i}" value="${esc(a)}" maxlength="80" style="padding:6px 10px;font-size:13.5px;font-weight:600" />
            <button class="btn btn-accent" data-save-edit="${i}" style="padding:6px 12px">Guardar</button>
            <button class="btn btn-ghost" data-cancel-edit="${i}" style="padding:6px 12px">Cancelar</button>
          </div>
        `;
      }
      if (deletingIndex === i) {
        return `
          <div class="list-row" style="grid-template-columns:1fr auto auto;gap:8px;background:#fbeae6;padding:8px 12px;cursor:default">
            <span style="color:#c0442c;font-size:13px;font-weight:600">¿Eliminar a "${esc(a)}"?</span>
            <button class="btn btn-danger" data-confirm-del="${i}" style="background:#c0442c;color:#fff;padding:6px 12px">Sí, eliminar</button>
            <button class="btn btn-ghost" data-cancel-del="${i}" style="padding:6px 12px">Cancelar</button>
          </div>
        `;
      }
      return `
        <div class="list-row" style="grid-template-columns:1fr auto auto;gap:8px;cursor:default">
          <span style="font-weight:600;color:var(--azul-950);font-size:14px">${esc(a)}</span>
          <button class="btn btn-ghost" data-edit="${i}" style="padding:6px 14px">Editar</button>
          <button class="btn btn-danger" data-delete="${i}" style="padding:6px 14px">Eliminar</button>
        </div>
      `;
    }).join("");

    if (editingIndex >= 0) {
      const editInp = document.getElementById(`editAsesorInput_${editingIndex}`);
      if (editInp) {
        editInp.focus();
        editInp.select();
        editInp.addEventListener("keydown", e => {
          if (e.key === "Enter") {
            const btn = list.querySelector(`[data-save-edit="${editingIndex}"]`);
            if (btn) btn.click();
          } else if (e.key === "Escape") {
            editingIndex = -1;
            paintAsesores();
          }
        });
      }
    }

    list.querySelectorAll("[data-edit]").forEach(btn => btn.addEventListener("click", () => {
      editingIndex = Number(btn.dataset.edit);
      deletingIndex = -1;
      paintAsesores();
    }));

    list.querySelectorAll("[data-save-edit]").forEach(btn => btn.addEventListener("click", async () => {
      const i = Number(btn.dataset.saveEdit);
      const input = document.getElementById(`editAsesorInput_${i}`);
      const nuevo = input ? input.value.trim() : "";
      if (!nuevo) return toast("El nombre no puede quedar vacío", true);
      const asesoresActuales = [...getAsesoresList()];
      const antiguo = asesoresActuales[i];
      if (asesoresActuales.some((a, j) => j !== i && norm(a) === norm(nuevo))) {
        return toast("Ya existe un asesor con ese nombre", true);
      }
      if (nuevo !== antiguo) {
        const ok = await cambiarAsesor(btn, nuevo, "edit", antiguo, lista => lista.map(a => a === antiguo ? nuevo : a));
        if (!ok) return;
      }
      editingIndex = -1;
      toast("Asesor actualizado con éxito");
      paintAsesores();
    }));

    list.querySelectorAll("[data-cancel-edit]").forEach(btn => btn.addEventListener("click", () => {
      editingIndex = -1;
      paintAsesores();
    }));

    list.querySelectorAll("[data-delete]").forEach(btn => btn.addEventListener("click", () => {
      deletingIndex = Number(btn.dataset.delete);
      editingIndex = -1;
      paintAsesores();
    }));

    list.querySelectorAll("[data-confirm-del]").forEach(btn => btn.addEventListener("click", async () => {
      const i = Number(btn.dataset.confirmDel);
      const asesoresActuales = [...getAsesoresList()];
      if (i >= 0 && i < asesoresActuales.length) {
        const removed = asesoresActuales[i];
        const ok = await cambiarAsesor(btn, removed, "delete", null, lista => lista.filter(a => a !== removed));
        if (!ok) return;
        deletingIndex = -1;
        editingIndex = -1;
        toast(`Asesor "${removed}" eliminado`);
        paintAsesores();
      }
    }));

    list.querySelectorAll("[data-cancel-del]").forEach(btn => btn.addEventListener("click", () => {
      deletingIndex = -1;
      paintAsesores();
    }));
  }

  const addBtn = document.getElementById("addAsesorBtn");
  const addInput = document.getElementById("asesorNombre");

  async function handleAdd() {
    const nombre = addInput.value.trim();
    if (!nombre) return toast("Escribe el nombre del asesor", true);
    const asesoresActuales = [...getAsesoresList()];
    if (asesoresActuales.some(a => norm(a) === norm(nombre))) {
      return toast("Ese asesor ya existe", true);
    }
    const ok = await cambiarAsesor(addBtn, nombre, "add", null, lista => [...lista, nombre]);
    if (!ok) return;
    addInput.value = "";
    editingIndex = -1;
    deletingIndex = -1;
    toast("Asesor agregado correctamente");
    paintAsesores();
    addInput.focus();
  }

  addBtn.addEventListener("click", handleAdd);
  addInput.addEventListener("keydown", e => { if (e.key === "Enter") handleAdd(); });

  paintAsesores();
};

/* ---------- 📁 COTIZACIONES GUARDADAS (BÚSQUEDA Y FILTRO INTERACTIVO) ---------- */
Views.renderGuardadas = function () {
  const el = document.getElementById("view-guardadas");

  el.innerHTML = `
    <div class="section-head">
      <h2>Cotizaciones guardadas</h2>
      <span class="back" onclick="Router.go('home')">← Volver al inicio</span>
    </div>
    <div class="card">
      <div class="search-bar search-bar-dual">
        <input id="cotSearch" placeholder="Buscar por N.°, cliente o asesor..." autocomplete="off">
        <input id="cotProductSearch" placeholder="Buscar por producto o código..." autocomplete="off">
      </div>
      <div class="list-row head" id="cotHeaderRow">
        <span data-sort="numero">N.° <b class="sort-ic"></b></span>
        <span data-sort="cliente">Cliente <b class="sort-ic"></b></span>
        <span data-sort="fecha">Fecha <b class="sort-ic"></b></span>
        <span data-sort="asesor">Asesor <b class="sort-ic"></b></span>
        <span data-sort="total" style="text-align:right">Total <b class="sort-ic"></b></span>
      </div>
      <div id="cotList"></div>
    </div>
  `;

  let sortCol = "numero";
  let sortAsc = false;
  let currentSearch = "";
  let currentProductSearch = "";

  function paint() {
    const list = document.getElementById("cotList");
    if (!list) return;

    let cots = DB.getCotizaciones().slice();
    const q = norm(currentSearch).trim();
    if (q) {
      cots = cots.filter(c =>
        (c.numero && norm(c.numero).includes(q)) ||
        (c.cliente && norm(c.cliente).includes(q)) ||
        (c.asesor && norm(c.asesor).includes(q))
      );
    }

    const qp = norm(currentProductSearch).trim();
    if (qp) {
      cots = cots.filter(c =>
        Array.isArray(c.items) && c.items.some(it =>
          it && matchSearch((it.codigo || "") + " " + (it.descripcion || ""), qp)
        )
      );
    }

    // Ordenamiento por columna
    cots.sort((a, b) => {
      let res = 0;
      if (sortCol === "numero") {
        res = String(a.numero || "").localeCompare(String(b.numero || ""), undefined, { numeric: true });
      } else if (sortCol === "cliente") {
        res = String(a.cliente || "").localeCompare(String(b.cliente || ""));
      } else if (sortCol === "fecha") {
        res = String(a.fecha || "").localeCompare(String(b.fecha || ""));
      } else if (sortCol === "asesor") {
        res = String(a.asesor || "").localeCompare(String(b.asesor || ""));
      } else if (sortCol === "total") {
        res = (Number(a.total) || 0) - (Number(b.total) || 0);
      }
      return sortAsc ? res : -res;
    });

    // Actualizar iconos de cabecera
    document.querySelectorAll("#cotHeaderRow span[data-sort]").forEach(sp => {
      const col = sp.dataset.sort;
      const ic = sp.querySelector(".sort-ic");
      if (col === sortCol) {
        sp.classList.add("sorted");
        if (ic) ic.textContent = sortAsc ? " ▲" : " ▼";
      } else {
        sp.classList.remove("sorted");
        if (ic) ic.textContent = "";
      }
    });

    if (!cots.length) {
      list.innerHTML = `<div class="empty"><div class="ic"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-5-5"/></svg></div>Sin resultados</div>`;
      return;
    }

    list.innerHTML = cots.map(c => `
      <div class="list-row" data-numero="${esc(c.numero)}">
        <span class="n">${esc(c.numero)}</span>
        <span>${esc(c.cliente || "—")}</span>
        <span>${esc(c.fecha || "")}</span>
        <span>${esc(c.asesor || "—")}</span>
        <span style="font-family:var(--mono);font-weight:700;color:var(--azul-950);text-align:right">${fmtCOP(c.total)}</span>
      </div>
    `).join("");

    list.querySelectorAll(".list-row[data-numero]").forEach(row => {
      row.addEventListener("click", () => Router.go("nueva", { record: row.dataset.numero }));
    });
  }

  // Eventos de ordenamiento en cabeceras
  document.querySelectorAll("#cotHeaderRow span[data-sort]").forEach(sp => {
    sp.addEventListener("click", () => {
      const col = sp.dataset.sort;
      if (sortCol === col) {
        sortAsc = !sortAsc;
      } else {
        sortCol = col;
        sortAsc = true;
      }
      paint();
    });
  });

  const searchInput = document.getElementById("cotSearch");
  searchInput.addEventListener("input", e => {
    currentSearch = e.target.value;
    paint();
  });

  const productSearchInput = document.getElementById("cotProductSearch");
  productSearchInput.addEventListener("input", e => {
    currentProductSearch = e.target.value;
    paint();
  });

  paint();
};

/* ---------- 📝 NUEVA / EDITAR COTIZACIÓN ---------- */
Views.renderNueva = function (numeroToLoad) {
  const el = document.getElementById("view-nueva");
  const existing = numeroToLoad
    ? DB.getCotizaciones().find(c => String(c.numero || "").trim().toUpperCase() === String(numeroToLoad || "").trim().toUpperCase())
    : null;
  const isEdit = !!existing;
  const source = isEdit ? existing : null;
  const numeroDisplay = isEdit ? existing.numero : "Se asigna al guardar";
  const _now = new Date();
  const hoy = `${_now.getFullYear()}-${String(_now.getMonth() + 1).padStart(2, "0")}-${String(_now.getDate()).padStart(2, "0")}`;

  // Determinar showImages exactamente para la cotización actual
  let showImages = false;
  if (source) {
    const hasItemImage = Array.isArray(source.items) && source.items.some(it => it.imagen && String(it.imagen).trim().length > 0);
    if (hasItemImage) {
      showImages = true;
    } else if (source.showImages === true) {
      showImages = true;
    } else {
      showImages = false;
    }
  } else {
    // Para una nueva cotización: usar la última preferencia del usuario
    showImages = Boolean(STATE.config && STATE.config.showImages);
  }
  ItemsUI.showImages = showImages;

  Cotizador._editingNumero = isEdit ? existing.numero : null;

  el.innerHTML = `
    <div class="section-head">
      <h2>${isEdit ? `Cotización ${esc(existing.numero)} <span style="font-size:12px;font-weight:700;color:var(--teal-700);background:#e6f6f8;padding:3px 10px;border-radius:12px;margin-left:8px;vertical-align:middle">Editando</span>` : "Nueva cotización"}</h2>
      <span class="back" onclick="Router.go('home')">← Volver al inicio</span>
    </div>

    <div class="card">
      <div class="grid g4">
        <div><label>N.°</label><input id="f_numero_display" data-numero="${isEdit ? esc(existing.numero) : ''}" value="${numeroDisplay}" disabled style="font-family:var(--mono);background:#f3f4f3;font-weight:700;color:var(--azul-950)"></div>
        <div><label>Fecha</label><input id="f_fecha" type="date" value="${source ? source.fecha : hoy}"></div>
        <div class="field">
          <label>Cliente *</label>
          <input id="f_cliente" autocomplete="off" value="${esc(source ? source.cliente || "" : "")}" placeholder="Buscar o escribir cliente...">
          <div class="ac-list" id="ac_cliente"></div>
        </div>
        <div><label>Asesor *</label>
          <select id="f_asesor">
            <option value="">Selecciona asesor…</option>
            ${DB.getCYP().asesores.map(a => `<option value="${esc(a)}" ${source && source.asesor === a ? "selected" : ""}>${esc(a)}</option>`).join("")}
          </select>
        </div>
      </div>
      <div class="grid g3" style="margin-top:14px">
        <div><label>NIT</label><input id="f_nit" value="${esc(source ? source.nit || "" : "")}" placeholder="Automático o escribir"></div>
        <div><label>Ciudad</label><input id="f_ciudad" value="${esc(source ? source.ciudad || "" : "")}" placeholder="Automático o escribir"></div>
        <div><label>Contacto</label><input id="f_contacto" value="${esc(source ? source.contacto || "" : "")}" placeholder="Persona de contacto"></div>
      </div>
      <div class="grid g3" style="margin-top:14px">
        <div>
          <label>Tiempo de entrega</label>
          <div class="combo-field">
            <input id="f_tiempo" value="${esc(source ? source.tiempoEntrega || "" : "")}" placeholder="Selecciona o escribe..." autocomplete="off">
            <div class="combo-arrow-btn" id="btn_arrow_tiempo" title="Ver opciones">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg>
            </div>
            <div class="combo-dropdown" id="dropdown_tiempo"></div>
          </div>
        </div>
        <div>
          <label>Forma de pago</label>
          <div class="combo-field">
            <input id="f_pago" value="${esc(source ? source.formaPago || "" : "")}" placeholder="Selecciona o escribe..." autocomplete="off">
            <div class="combo-arrow-btn" id="btn_arrow_pago" title="Ver opciones">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg>
            </div>
            <div class="combo-dropdown" id="dropdown_pago"></div>
          </div>
        </div>
        <div><label>Validez de la oferta</label><input id="f_validez" value="${esc(source ? source.validez || "15 días" : "15 días")}"></div>
      </div>
    </div>

    <div class="card">
      <div class="section-head" style="margin-bottom:12px;align-items:center;">
        <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap;">
          <h3 style="margin:0;font-size:15px;color:var(--azul-950)">Productos</h3>
          <label style="display:inline-flex;align-items:center;gap:7px;font-size:12.5px;font-weight:600;color:var(--azul-950);cursor:pointer;text-transform:none;margin:0;background:#f1f5f9;padding:5px 12px;border-radius:20px;border:1px solid #cbd5e1;user-select:none;">
            <input type="checkbox" id="toggle_imagenes" ${showImages ? "checked" : ""} style="width:15px;height:15px;accent-color:var(--teal-700);cursor:pointer;margin:0;">
            <span><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.800"/><path d="M21 16l-5-5-9 9"/></svg> Mostrar columna de imágenes</span>
          </label>
        </div>
        <div style="display:flex;gap:8px;">
          <button class="btn btn-ghost" onclick="ItemsUI.insertAt(0)" title="Insertar producto al inicio de la tabla">+ Insertar al inicio</button>
          <button class="btn btn-accent" onclick="ItemsUI.add()">+ Agregar producto</button>
        </div>
      </div>
      <div class="items-table-wrap"><table class="items-table ${showImages ? "table-with-img" : ""}" id="itemsTable">
        <thead><tr>
          <th class="col-num">N°</th>
          ${showImages ? '<th class="col-img">Imagen</th>' : ''}
          <th class="col-cod">Código</th>
          <th class="col-desc">Descripción</th>
          <th class="col-cant">Cant.</th>
          <th class="col-vu">Vr. unit.</th>
          <th class="col-iva">IVA %</th>
          <th class="col-vi">Valor IVA</th>
          <th class="col-vt">Valor total</th>
          <th class="col-util">% Util.</th>
          <th class="col-costo">Costo</th>
          <th class="col-prov">Proveedor</th>
          <th class="col-act"></th>
        </tr></thead>
        <tbody id="itemsBody"></tbody>
      </table></div>
      <div class="totals">
        <table>
          <tr><td>Subtotal</td><td id="t_subtotal">$0</td></tr>
          <tr><td>IVA</td><td id="t_iva">$0</td></tr>
          <tr class="total"><td>TOTAL</td><td id="t_total">$0</td></tr>
        </table>
      </div>
    </div>

    <div class="card">
      <label>Observación de los productos <span style="font-weight:normal;color:#64748b;font-size:12px;">(opcional)</span></label>
      <textarea id="f_obs_productos" rows="3" placeholder="Observaciones o notas adicionales sobre los productos..." style="min-height:65px;">${esc((function(){
        if (!source) return DEFAULT_OBSERVACIONES_PRODUCTOS;
        if (source.observacionesProductos !== undefined && source.observacionesProductos !== null) {
          return source.observacionesProductos;
        }
        const m = String(source.observaciones || "").match(/^\[OBS_PRODUCTOS\]([\s\S]*?)\[\/OBS_PRODUCTOS\]\s*/);
        return m ? m[1].trim() : DEFAULT_OBSERVACIONES_PRODUCTOS;
      })())}</textarea>
    </div>

    <div class="card">
      <label>Observaciones</label>
      <textarea id="f_obs">${esc(source ? (function(){
        const raw = source.observaciones || DEFAULT_OBSERVACIONES;
        const m = String(raw).match(/^\[OBS_PRODUCTOS\]([\s\S]*?)\[\/OBS_PRODUCTOS\]\s*/);
        return m ? raw.slice(m[0].length).trim() || DEFAULT_OBSERVACIONES : raw;
      })() : DEFAULT_OBSERVACIONES)}</textarea>
    </div>

    <div class="btn-row" id="cotizadorActions">
      <button type="button" class="btn btn-ghost" id="btnGuardar" onclick="Cotizador.save(false)">${isEdit ? "Guardar cambios" : "Guardar cotización"}</button>
      <button type="button" class="btn btn-accent" id="btnGuardarPdf" onclick="Cotizador.save(true)">${isEdit ? "Guardar cambios y descargar PDF" : "Guardar y generar PDF"}</button>
      ${isEdit ? `<button type="button" class="btn btn-danger" id="btnEliminar" onclick="Cotizador.remove()">Eliminar cotización</button>` : ""}
      ${isEdit ? `<button type="button" class="btn btn-ghost" id="btnDuplicar" style="border-color:#bae6fd;color:#0369a1;" onclick="Cotizador.duplicate()"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg> Duplicar cotización</button>` : ""}
      <button type="button" class="btn btn-ghost" onclick="Router.go('guardadas')" style="margin-left:auto">Ver cotizaciones guardadas</button>
    </div>
  `;

  const toggleImg = document.getElementById("toggle_imagenes");
  if (toggleImg) {
    toggleImg.addEventListener("change", (e) => {
      const checked = e.target.checked;
      if (isEdit && source) {
        source.showImages = checked;
      } else {
        STATE.config = STATE.config || {};
        STATE.config.showImages = checked;
        persistStateLocal();
      }
      ItemsUI.setShowImages(checked);
    });
  }

  if (isEdit && source && source.items && source.items.length) {
    ItemsUI.items = JSON.parse(JSON.stringify(source.items));
  } else {
    ItemsUI.items = [{ codigo: "", descripcion: "", cantidad: 1, vrUnitario: 0, ivaPct: 0.19, costo: 0, porcentaje: 0.25, proveedor: "", imagen: "" }];
  }
  ItemsUI.paint();

  attachAutocomplete(
    document.getElementById("f_cliente"), document.getElementById("ac_cliente"),
    q => DB.getCYP().clientes.filter(c => matchSearch((c.cliente || "") + " " + (c.nit || "") + " " + (c.ciudad || ""), q)),
    c => `<div class="c1">${esc(c.cliente)}</div><div class="c2">${esc(c.nit || "")} · ${esc(c.ciudad || "")}</div>`,
    c => {
      document.getElementById("f_cliente").value = c.cliente;
      document.getElementById("f_nit").value = c.nit || "";
      document.getElementById("f_ciudad").value = c.ciudad || "";
    }
  );

  attachDropdownCombo(
    document.getElementById("f_tiempo"),
    document.getElementById("dropdown_tiempo"),
    document.getElementById("btn_arrow_tiempo"),
    [
      "De 2 a 3 días hábiles",
      "De 3 a 5 días hábiles",
      "De 6 a 10 días hábiles",
      "Inmediata"
    ]
  );

  attachDropdownCombo(
    document.getElementById("f_pago"),
    document.getElementById("dropdown_pago"),
    document.getElementById("btn_arrow_pago"),
    [
      "Credito",
      "Contado",
      "50% Anticipo, 50% Contraentrega"
    ]
  );
};

/* ---------- ITEMS UI ---------- */
const ItemsUI = {
  items: [],
  showImages: false,

  setShowImages(show) {
    this.showImages = !!show;
    const tbl = document.getElementById("itemsTable");
    if (tbl) {
      tbl.className = "items-table " + (this.showImages ? "table-with-img" : "");
      const thead = tbl.querySelector("thead tr");
      if (thead) {
        thead.innerHTML = `
          <th class="col-num">N°</th>
          ${this.showImages ? '<th class="col-img">Imagen</th>' : ''}
          <th class="col-cod">Código</th>
          <th class="col-desc">Descripción</th>
          <th class="col-cant">Cant.</th>
          <th class="col-vu">Vr. unit.</th>
          <th class="col-iva">IVA %</th>
          <th class="col-vi">Valor IVA</th>
          <th class="col-vt">Valor total</th>
          <th class="col-util">% Util.</th>
          <th class="col-costo">Costo</th>
          <th class="col-prov">Proveedor</th>
          <th class="col-act"></th>
        `;
      }
    }
    this.paint();
  },

  insertAt(index) {
    const newItem = {
      codigo: "",
      descripcion: "",
      cantidad: 1,
      vrUnitario: 0,
      ivaPct: 0.19,
      costo: 0,
      porcentaje: 0.25,
      proveedor: "",
      imagen: ""
    };
    if (typeof index !== "number" || index < 0 || index > this.items.length) {
      this.items.push(newItem);
    } else {
      this.items.splice(index, 0, newItem);
    }
    this.paint();
  },

  add() {
    this.insertAt(this.items.length);
  },

  remove(i) {
    this.items.splice(i, 1);
    if (!this.items.length) {
      this.items.push({ codigo: "", descripcion: "", cantidad: 1, vrUnitario: 0, ivaPct: 0.19, costo: 0, porcentaje: 0.25, proveedor: "", imagen: "" });
    }
    this.paint();
  },

  paint() {
    const body = document.getElementById("itemsBody");
    if (!body) return;

    body.innerHTML = this.items.map((it, i) => `
      <tr data-row="${i}">
        <td class="col-num">${i + 1}</td>
        ${this.showImages ? `
          <td class="col-img">
            <div class="img-cell-box">
              <input type="file" class="it-file-img" data-i="${i}" accept="image/*,.png,.jpg,.jpeg,.svg,.webp,.gif" style="display:none">
              <div class="img-thumb-box ${it.imagen ? "has-img" : ""}" data-i="${i}" tabindex="0" title="${it.imagen ? "Clic para cambiar o ✕ para quitar" : "Clic para subir imagen o pega con Ctrl+V"}">
                ${it.imagen ? `
                  <img src="${esc(it.imagen)}" class="img-thumb-preview" alt="Foto">
                  <button type="button" class="img-thumb-remove" data-i="${i}" title="Quitar imagen">✕</button>
                ` : `
                  <span class="img-thumb-placeholder"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.800"/><path d="M21 16l-5-5-9 9"/></svg></span>
                `}
              </div>
            </div>
          </td>
        ` : ''}
        <td>
          <input class="it-codigo" data-i="${i}" value="${esc(it.codigo)}" placeholder="Código..." autocomplete="off">
          <div class="ac-list ac-products" id="ac_item_cod_${i}"></div>
        </td>
        <td>
          <input class="it-desc" data-i="${i}" value="${esc(it.descripcion)}" placeholder="Descripción del producto..." autocomplete="off">
          <div class="ac-list ac-products" id="ac_item_desc_${i}"></div>
        </td>
        <td><input class="it-cant num" data-i="${i}" type="number" min="1" step="1" value="${it.cantidad != null ? it.cantidad : 1}"></td>
        <td><input class="it-vu num" data-i="${i}" type="number" min="0" step="1" value="${Math.round(it.vrUnitario || 0)}"></td>
        <td><input class="it-iva num" data-i="${i}" type="number" min="0" step="1" value="${Math.round((it.ivaPct || 0) * 100)}"></td>
        <td class="num" id="it-vi-${i}">${fmtCOP(0)}</td>
        <td class="num" id="it-vt-${i}">${fmtCOP(0)}</td>
        <td><input class="it-util num" data-i="${i}" type="number" min="0" step="1" value="${Math.round((it.porcentaje != null ? it.porcentaje : 0.25) * 100)}"></td>
        <td><input class="it-costo num" data-i="${i}" type="number" min="0" step="1" value="${Math.round(it.costo || 0)}"></td>
        <td><input class="it-prov" data-i="${i}" value="${esc(it.proveedor || "")}" placeholder="Proveedor"></td>
        <td class="col-act">
          <div class="row-actions">
            <button type="button" class="btn-row-act btn-insert" onclick="ItemsUI.insertAt(${i + 1})" title="Insertar producto debajo">+</button>
            <button type="button" class="btn-row-act btn-remove" onclick="ItemsUI.remove(${i})" title="Eliminar fila">✕</button>
          </div>
        </td>
      </tr>
    `).join("");

    this.items.forEach((it, i) => {
      const codInput = body.querySelector(`.it-codigo[data-i="${i}"]`);
      const descInput = body.querySelector(`.it-desc[data-i="${i}"]`);
      const acCodList = document.getElementById(`ac_item_cod_${i}`);
      const acDescList = document.getElementById(`ac_item_desc_${i}`);

      const onPickProduct = d => {
        const util = this.items[i].porcentaje != null ? this.items[i].porcentaje : 0.25;
        let ivaPct = Number(d[2]) || 0;
        if (ivaPct > 1) ivaPct = ivaPct / 100;
        this.items[i].codigo = d[0] || "";
        this.items[i].descripcion = d[1] || "";
        this.items[i].ivaPct = ivaPct;
        this.items[i].costo = Number(d[4]) || 0;
        this.items[i].proveedor = d[5] || "";
        this.items[i].porcentaje = util;
        this.items[i].vrUnitario = Math.round((Number(d[4]) || 0) * (1 + util));
        this.paint();
      };

      const renderProductItem = d => `
        <div class="ac-prod-top">
          <span class="ac-badge-code">${esc(d[0])}</span>
          <div style="display:flex;gap:6px;align-items:center">
            <span class="ac-badge-iva">IVA ${Math.round(((Number(d[2]) > 1 ? Number(d[2]) : Number(d[2]) * 100)) || 0)}%</span>
            ${d[4] ? `<span class="ac-badge-costo">Costo: ${fmtCOP(d[4])}</span>` : ""}
          </div>
        </div>
        <div class="ac-prod-name">${esc(d[1])}</div>
        ${d[5] ? `<div class="ac-prod-prov">Proveedor: <b>${esc(d[5])}</b></div>` : ""}
      `;

      const getProducts = q => {
        const datos = DB.getDatos();
        return datos.filter(d => matchSearch((d[0] || "") + " " + (d[1] || "") + " " + (d[5] || ""), q));
      };

      if (codInput && acCodList) attachAutocomplete(codInput, acCodList, getProducts, renderProductItem, onPickProduct, "ac-prod-card");
      if (descInput && acDescList) attachAutocomplete(descInput, acDescList, getProducts, renderProductItem, onPickProduct, "ac-prod-card");

      body.querySelector(`.it-desc[data-i="${i}"]`).addEventListener("input", e => { this.items[i].descripcion = e.target.value; });
      body.querySelector(`.it-codigo[data-i="${i}"]`).addEventListener("input", e => { this.items[i].codigo = e.target.value; });
      body.querySelector(`.it-cant[data-i="${i}"]`).addEventListener("input", e => { this.items[i].cantidad = parseNum(e.target.value); this.recalc(); });
      body.querySelector(`.it-vu[data-i="${i}"]`).addEventListener("input", e => { this.items[i].vrUnitario = parseNum(e.target.value); this.recalc(); });
      body.querySelector(`.it-iva[data-i="${i}"]`).addEventListener("input", e => { this.items[i].ivaPct = parseNum(e.target.value) / 100; this.recalc(); });
      body.querySelector(`.it-costo[data-i="${i}"]`).addEventListener("input", e => {
        this.items[i].costo = parseNum(e.target.value);
        const util = this.items[i].porcentaje != null ? this.items[i].porcentaje : 0.25;
        this.items[i].vrUnitario = Math.round(this.items[i].costo * (1 + util));
        const vuInput = body.querySelector(`.it-vu[data-i="${i}"]`);
        if (vuInput) vuInput.value = this.items[i].vrUnitario;
        this.recalc();
      });
      body.querySelector(`.it-prov[data-i="${i}"]`).addEventListener("input", e => { this.items[i].proveedor = e.target.value; });
      body.querySelector(`.it-util[data-i="${i}"]`).addEventListener("input", e => {
        this.items[i].porcentaje = parseNum(e.target.value) / 100;
        if (this.items[i].costo) {
          this.items[i].vrUnitario = Math.round(this.items[i].costo * (1 + this.items[i].porcentaje));
          const vuInput = body.querySelector(`.it-vu[data-i="${i}"]`);
          if (vuInput) vuInput.value = Math.round(this.items[i].vrUnitario);
        }
        this.recalc();
      });

      // Manejo de imágenes (archivo, clic, pegar)
      if (this.showImages) {
        const fileInput = body.querySelector(`.it-file-img[data-i="${i}"]`);
        const thumbBox = body.querySelector(`.img-thumb-box[data-i="${i}"]`);
        const rmBtn = body.querySelector(`.img-thumb-remove[data-i="${i}"]`);
        const rowEl = body.querySelector(`tr[data-row="${i}"]`);

        if (fileInput) {
          fileInput.addEventListener("change", async (e) => {
            const file = e.target.files && e.target.files[0];
            if (file) {
              try {
                const dataUrl = await ImageHelper.fileToDataUrl(file);
                this.items[i].imagen = dataUrl;
                this.paint();
                toast(`✅ Imagen cargada en el ítem ${i + 1}`);
              } catch (err) {
                toast("No se pudo procesar la imagen", true);
              }
            }
          });
        }

        if (thumbBox && fileInput) {
          thumbBox.addEventListener("click", (e) => {
            if (e.target.classList.contains("img-thumb-remove")) return;
            fileInput.click();
          });
        }

        if (rmBtn) {
          rmBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            this.items[i].imagen = "";
            this.paint();
          });
        }

        if (rowEl) {
          rowEl.addEventListener("paste", (e) => {
            if (e.defaultPrevented) return;
            ImageHelper.handlePasteEvent(e, (dataUrl) => {
              this.items[i].imagen = dataUrl;
              this.paint();
              toast(`✅ Imagen pegada en el ítem ${i + 1}`);
            });
          });
        }
      }
    });

    this.recalc();
  }
};

ItemsUI.recalc = function () {
  let subtotal = 0, iva = 0;
  this.items.forEach((it, i) => {
    const cant = Number(it.cantidad) || 0;
    const vu = Number(it.vrUnitario) || 0;
    const ivaPct = Number(it.ivaPct) || 0;
    const vt = cant * vu;
    const vi = vt * ivaPct;
    subtotal += vt;
    iva += vi;
    const eVi = document.getElementById(`it-vi-${i}`);
    const eVt = document.getElementById(`it-vt-${i}`);
    if (eVi) eVi.textContent = fmtCOP(vi);
    if (eVt) eVt.textContent = fmtCOP(vt);
  });
  const eSub = document.getElementById("t_subtotal");
  const eIva = document.getElementById("t_iva");
  const eTot = document.getElementById("t_total");
  if (eSub) eSub.textContent = fmtCOP(subtotal);
  if (eIva) eIva.textContent = fmtCOP(iva);
  if (eTot) eTot.textContent = fmtCOP(subtotal + iva);
};

/* ============================================================
   COTIZADOR — GUARDAR EN SUPABASE & GENERAR PDF
   ============================================================ */
const Cotizador = {
  _editingNumero: null,
  _isBusy: false,

  _updateButtonsBusy(busy, activeBtnId, busyText) {
    const ids = ["btnGuardar", "btnGuardarPdf", "btnEliminar", "btnDuplicar"];
    ids.forEach(id => {
      const b = document.getElementById(id);
      if (!b) return;
      b.disabled = busy;
      if (busy) {
        b.style.opacity = "0.6";
        b.style.pointerEvents = "none";
        if (id === activeBtnId && busyText) {
          if (!b.dataset.origText) b.dataset.origText = b.innerHTML;
          b.textContent = busyText;
        }
      } else {
        b.style.opacity = "";
        b.style.pointerEvents = "";
        if (b.dataset.origText) {
          b.innerHTML = b.dataset.origText;
          delete b.dataset.origText;
        }
      }
    });
  },

  _lock(activeBtnId, busyText) {
    if (this._isBusy) {
      toast("⏳ Espera un momento: hay otra operación en curso.");
      return false;
    }
    this._isBusy = true;
    this._updateButtonsBusy(true, activeBtnId, busyText);
    return true;
  },

  _unlock() {
    this._isBusy = false;
    this._updateButtonsBusy(false);
  },

  async _waitReady() {
    try {
      if (AppInit.ready) await AppInit.ready;
    } catch (e) { /* la carga inicial ya registró el error */ }
  },

  // Detecta la columna rechazada por el esquema de Supabase para reintentar sin ella
  _badColumnFromError(msg, row) {
    const text = String(msg || "");
    const patterns = [
      /column "?([a-zA-Z0-9_]+)"? of relation "[^"]+" does not exist/i,
      /column "?([a-zA-Z0-9_]+)"? does not exist/i,
      /Could not find the '([a-zA-Z0-9_]+)' column/i
    ];
    for (const re of patterns) {
      const m = text.match(re);
      if (m && m[1] && row && Object.prototype.hasOwnProperty.call(row, m[1])) return m[1];
    }
    if (/contacto/i.test(text) && row && Object.prototype.hasOwnProperty.call(row, "contacto")) return "contacto";
    if (/show_images/i.test(text) && row && Object.prototype.hasOwnProperty.call(row, "show_images")) return "show_images";
    return null;
  },

  // Inserta una cotización nueva en la nube, reintentando el consecutivo si choca.
  // allowBump=false (al restaurar una edición) evita crear una copia con otro número.
  async _insertCloud(sb, record, allowBump = true) {
    let numero = record.numero;
    let row = this.toDbRow({ ...record, numero });
    const badCols = new Set();
    let lastError = "";
    for (let t = 0; t < 50; t++) {
      const testRow = { ...row };
      badCols.forEach(col => delete testRow[col]);
      const { error } = await sb.from("cotizaciones").insert(testRow).select("numero");
      if (!error) return { ok: true, numero };
      lastError = error.message || String(error);
      if (error.code === "23505" || /duplicate key/i.test(lastError)) {
        if (!allowBump) {
          return { ok: false, error: `ya existe otra cotización con el número ${numero}` };
        }
        numero = bumpNumero(numero);
        row = this.toDbRow({ ...record, numero });
        continue;
      }
      const badCol = this._badColumnFromError(lastError, row);
      if (badCol) {
        badCols.add(badCol);
        continue;
      }
      return { ok: false, error: lastError };
    }
    return { ok: false, error: lastError || "No se encontró un número libre" };
  },

  // Actualiza una cotización existente y confirma que la fila realmente se modificó
  async _updateCloud(sb, record) {
    const badCols = new Set();
    let lastError = "";
    for (let t = 0; t < 5; t++) {
      const fullRow = this.toDbRow(record);
      const testRow = { ...fullRow };
      badCols.forEach(col => delete testRow[col]);
      const { data, error } = await sb.from("cotizaciones").update(testRow).eq("numero", record.numero).select("numero");
      if (!error) {
        if (data && data.length) return { ok: true };
        // La cotización ya no existe en la nube: se vuelve a crear con el mismo número
        return this._insertCloud(sb, record, false);
      }
      lastError = error.message || String(error);
      const badCol = this._badColumnFromError(lastError, fullRow);
      if (badCol) {
        badCols.add(badCol);
        continue;
      }
      return { ok: false, error: lastError };
    }
    return { ok: false, error: lastError || "No se pudo actualizar la cotización" };
  },

  collect() {
    return {
      cliente: (document.getElementById("f_cliente") ? document.getElementById("f_cliente").value : "").trim(),
      nit: (document.getElementById("f_nit") ? document.getElementById("f_nit").value : "").trim(),
      ciudad: (document.getElementById("f_ciudad") ? document.getElementById("f_ciudad").value : "").trim(),
      contacto: (document.getElementById("f_contacto") ? document.getElementById("f_contacto").value : "").trim(),
      tiempoEntrega: (document.getElementById("f_tiempo") ? document.getElementById("f_tiempo").value : "").trim(),
      formaPago: (document.getElementById("f_pago") ? document.getElementById("f_pago").value : "").trim(),
      validez: (document.getElementById("f_validez") ? document.getElementById("f_validez").value : "").trim(),
      asesor: (document.getElementById("f_asesor") ? document.getElementById("f_asesor").value : "").trim(),
      fecha: (document.getElementById("f_fecha") ? document.getElementById("f_fecha").value : "").trim(),
      observaciones: document.getElementById("f_obs") ? document.getElementById("f_obs").value : "",
      observacionesProductos: document.getElementById("f_obs_productos") ? document.getElementById("f_obs_productos").value : "",
      showImages: document.getElementById("toggle_imagenes") ? document.getElementById("toggle_imagenes").checked : false
    };
  },

  validate(data, withPdf) {
    document.querySelectorAll("#view-nueva .err").forEach(e => e.classList.remove("err"));

    const missing = [];
    if (!data.fecha) {
      missing.push("Fecha");
      const el = document.getElementById("f_fecha");
      if (el) el.classList.add("err");
    }

    if (!withPdf) {
      // Para guardar borrador/cotización: Fecha, Cliente y Asesor son obligatorios
      if (!data.cliente) {
        missing.push("Cliente");
        const el = document.getElementById("f_cliente");
        if (el) el.classList.add("err");
      }
      if (!data.asesor) {
        missing.push("Asesor");
        const el = document.getElementById("f_asesor");
        if (el) el.classList.add("err");
      }
      return missing;
    } else {
      // Para generar PDF: TODOS los campos son obligatorios
      const required = {
        cliente: "Cliente",
        contacto: "Contacto",
        tiempoEntrega: "Tiempo de entrega",
        formaPago: "Forma de pago",
        validez: "Validez de la oferta",
        asesor: "Asesor"
      };
      const map = {
        cliente: "f_cliente",
        contacto: "f_contacto",
        tiempoEntrega: "f_tiempo",
        formaPago: "f_pago",
        validez: "f_validez",
        asesor: "f_asesor"
      };
      for (const key in required) {
        if (!data[key]) {
          missing.push(required[key]);
          const el = document.getElementById(map[key]);
          if (el) el.classList.add("err");
        }
      }
      return missing;
    }
  },

  // Avisa si hay productos en $0 antes de crear el PDF. Devuelve false si el usuario decide corregirlos
  _confirmZeroPrices() {
    const enCero = [];
    ItemsUI.items.forEach((it, i) => {
      const tieneDatos = [it.codigo, it.descripcion, it.imagen].some(v => v && String(v).trim());
      if (tieneDatos && Math.round(Number(it.vrUnitario) || 0) <= 0) enCero.push({ it, i });
    });
    if (!enCero.length) return true;

    const maxLista = 8;
    const lista = enCero.slice(0, maxLista).map(({ it, i }) => {
      const nombre = [it.codigo, it.descripcion].map(v => String(v || "").trim()).filter(Boolean).join(" - ");
      return `• Fila ${i + 1}: ${(nombre || "Producto sin nombre").slice(0, 70)}`;
    });
    if (enCero.length > maxLista) lista.push(`• y ${enCero.length - maxLista} más`);

    const seguir = confirm(
      `Hay ${enCero.length} producto(s) con precio en $0:\n\n${lista.join("\n")}\n\n` +
      "Aceptar: generar el PDF así.\nCancelar: volver y corregir el precio."
    );
    if (seguir) return true;

    enCero.forEach(({ i }) => {
      const input = document.querySelector(`#itemsBody .it-vu[data-i="${i}"]`);
      if (input) input.classList.add("err");
    });
    toast("No se guardó ni se generó el PDF. Corrige los precios marcados en rojo.", true, 6000);
    return false;
  },

  async save(withPdf) {
    const data = this.collect();
    const missing = this.validate(data, withPdf);

    if (missing.length) {
      if (withPdf) {
        return toast("Para generar el PDF debes completar: " + missing.join(", "), true);
      } else {
        return toast("Falta completar: " + missing.join(", "), true);
      }
    }

    const items = ItemsUI.items.filter(it => (it.codigo && String(it.codigo).trim()) || (it.descripcion && String(it.descripcion).trim()) || (it.imagen && String(it.imagen).trim()));
    if (withPdf && !items.length) {
      return toast("Para generar el PDF debes agregar al menos un producto a la cotización", true);
    }

    let subtotal = 0, iva = 0;
    items.forEach(it => {
      const cant = Number(it.cantidad) || 0;
      const vu = Number(it.vrUnitario) || 0;
      const ivaP = Number(it.ivaPct) || 0;
      const vt = cant * vu;
      subtotal += vt;
      iva += vt * ivaP;
    });

    const editNumero = this._editingNumero || (document.getElementById("f_numero_display") ? document.getElementById("f_numero_display").dataset.numero : null) || null;
    const isEdit = Boolean(editNumero);

    if (!this._lock(
      withPdf ? "btnGuardarPdf" : "btnGuardar",
      withPdf ? (isEdit ? "Guardando y generando PDF..." : "Generando PDF...") : (isEdit ? "Guardando cambios..." : "Guardando...")
    )) return;

    try {
      // Preparar la carpeta del PDF de inmediato, mientras el clic del usuario sigue siendo válido
      // (Chrome exige un clic reciente para conceder el permiso de escritura)
      let pdfTarget = null;
      if (withPdf) {
        pdfTarget = await FolderSaver.prepare();
        // Se pregunta después de preparar la carpeta, para no perder el clic que exige Chrome
        if (!this._confirmZeroPrices()) return;
      }

      await this._waitReady();
      const sb = getSb();
      if (!sb) {
        return toast("Sin conexión con la nube. La cotización NO se guardó; revisa tu internet e intenta de nuevo.", true);
      }

      let numero = editNumero || await nextNumeroCloud(sb);

      const isShowingImages = Boolean(data.showImages || items.some(it => it.imagen && String(it.imagen).trim().length > 0));
      const record = { numero, ...data, showImages: isShowingImages, items, subtotal, iva, total: subtotal + iva };

      // Generar el PDF antes de tocar la nube: si el PDF falla, no se guarda nada
      let pdfBlob = null;
      let pdfNumero = null;
      if (withPdf) {
        try {
          pdfBlob = PdfBuilder.build(record);
          pdfNumero = record.numero;
        } catch (e) {
          console.error("Error generando el PDF:", e);
          toast("No se pudo generar el PDF: " + (e.message || e) + ". La cotización NO se guardó.", true, 8000);
          return;
        }
      }

      const cloudResult = isEdit
        ? await this._updateCloud(sb, record)
        : await this._insertCloud(sb, record);

      if (!cloudResult.ok) {
        return toast(
          `No se pudo guardar en la nube${cloudResult.error ? ": " + cloudResult.error : ""}. ` +
          (isEdit ? "Los cambios NO se guardaron" : "La cotización NO se guardó") +
          "; revisa tu internet e intenta de nuevo.",
          true
        );
      }

      if (!isEdit && cloudResult.numero) {
        numero = cloudResult.numero;
        record.numero = numero;
      }

      // Guardar en memoria local solo después de confirmar la nube
      const all = [...DB.getCotizaciones()];
      const idx = all.findIndex(c => String(c.numero || "").trim() === String(record.numero || "").trim());
      if (idx >= 0) all[idx] = record;
      else all.push(record);
      DB.setCotizaciones(all);

      toast(isEdit ? `✅ Cotización ${record.numero} actualizada` : `✅ Cotización ${record.numero} guardada`);

      if (withPdf) {
        if (pdfNumero !== record.numero) {
          // El número cambió por un choque en la nube: regenerar el PDF con el número definitivo
          try { pdfBlob = PdfBuilder.build(record); pdfNumero = record.numero; }
          catch (e) { console.error("Error regenerando el PDF:", e); }
        }
        await this.writePdf(record, pdfBlob, pdfTarget);
      }

      Router.go("guardadas");
    } catch (err) {
      console.error("Error al guardar cotización:", err);
      toast("Error al guardar: " + (err.message || err), true);
    } finally {
      this._unlock();
    }
  },

  toDbRow(r) {
    return {
      numero: r.numero,
      fecha: r.fecha,
      cliente_nombre: r.cliente,
      cliente_nit: r.nit,
      cliente_ciudad: r.ciudad,
      contacto: r.contacto,
      asesor_nombre: r.asesor,
      tiempo_entrega: r.tiempoEntrega,
      forma_pago: r.formaPago,
      validez: r.validez,
      observaciones: (function(){
        let obsGen = r.observaciones != null ? String(r.observaciones) : "";
        const obsP = r.observacionesProductos != null ? String(r.observacionesProductos).trim() : "";
        obsGen = obsGen.replace(/^\[OBS_PRODUCTOS\][\s\S]*?\[\/OBS_PRODUCTOS\]\s*/, "");
        if (obsP) {
          return `[OBS_PRODUCTOS]\n${obsP}\n[/OBS_PRODUCTOS]\n\n${obsGen}`;
        }
        return obsGen;
      })(),
      observaciones_productos: r.observacionesProductos != null ? String(r.observacionesProductos) : "",
      subtotal: r.subtotal,
      iva: r.iva,
      total: r.total,
      items: r.items,
      show_images: !!r.showImages,
      updated_at: new Date().toISOString()
    };
  },

  async duplicate(numero) {
    numero = numero || this._editingNumero || (document.getElementById("f_numero_display") ? document.getElementById("f_numero_display").dataset.numero : null);
    if (!numero) {
      return toast("No se encontró la cotización para duplicar.", true);
    }

    // Fotografía de lo que hay en pantalla ANTES de esperar la red
    const formData = this.collect();
    const formItems = JSON.parse(JSON.stringify(ItemsUI.items.filter(it =>
      (it.codigo && String(it.codigo).trim()) ||
      (it.descripcion && String(it.descripcion).trim()) ||
      (it.imagen && String(it.imagen).trim())
    )));

    if (!this._lock("btnDuplicar", "Duplicando...")) return;

    try {
      await this._waitReady();
      const source = DB.getCotizaciones().find(c => String(c.numero || "").trim() === String(numero || "").trim()) || null;
      if (!source) {
        return toast("No se encontró la cotización para duplicar. Ábrela de nuevo desde la lista.", true);
      }
      const sb = getSb();
      if (!sb) {
        return toast("Sin conexión con la nube: no se puede duplicar en este momento.", true);
      }

      let newNumero = await nextNumeroCloud(sb);
      const numerosUsados = new Set(DB.getCotizaciones().map(c => String(c.numero || "").trim()));
      for (let g = 0; numerosUsados.has(newNumero) && g < 200; g++) newNumero = bumpNumero(newNumero);

      const _now = new Date();
      const hoy = `${_now.getFullYear()}-${String(_now.getMonth() + 1).padStart(2, "0")}-${String(_now.getDate()).padStart(2, "0")}`;

      // Usar los productos y datos actuales de la pantalla si existen para no perder cambios recientes
      const useItems = (formItems.length > 0) ? formItems : JSON.parse(JSON.stringify((source && source.items) || []));
      let subtotal = 0, iva = 0;
      useItems.forEach(it => {
        const cant = Number(it.cantidad) || 0;
        const vu = Number(it.vrUnitario) || 0;
        const ivaP = Number(it.ivaPct) || 0;
        const vt = cant * vu;
        subtotal += vt;
        iva += vt * ivaP;
      });

      const isShowingImages = Boolean(formData.showImages || useItems.some(it => it.imagen && String(it.imagen).trim().length > 0));

      const copy = {
        numero: newNumero,
        fecha: hoy,
        cliente: formData.cliente || (source && source.cliente) || "",
        nit: formData.nit || (source && source.nit) || "",
        ciudad: formData.ciudad || (source && source.ciudad) || "",
        contacto: formData.contacto || (source && source.contacto) || "",
        asesor: formData.asesor || (source && source.asesor) || "",
        tiempoEntrega: formData.tiempoEntrega || (source && source.tiempoEntrega) || "",
        formaPago: formData.formaPago || (source && source.formaPago) || "",
        validez: formData.validez || (source && source.validez) || "",
        observaciones: (formData.observaciones != null && formData.observaciones !== "") ? formData.observaciones : ((source && source.observaciones) || ""),
        observacionesProductos: (formData.observacionesProductos != null && formData.observacionesProductos !== "") ? formData.observacionesProductos : ((source && source.observacionesProductos) || ""),
        showImages: isShowingImages,
        items: JSON.parse(JSON.stringify(useItems)),
        subtotal,
        iva,
        total: subtotal + iva
      };

      const cloudResult = await this._insertCloud(sb, copy);
      if (!cloudResult.ok) {
        return toast(`No se pudo duplicar en la nube${cloudResult.error ? ": " + cloudResult.error : ""}. Intenta de nuevo.`, true);
      }
      copy.numero = cloudResult.numero;

      DB.setCotizaciones([...DB.getCotizaciones(), copy]);

      toast(`✅ Cotización duplicada como ${copy.numero}`);

      // Abrir la copia para que el usuario pueda editarla de inmediato
      Router.go("nueva", { record: copy.numero });
    } catch (err) {
      console.error("Error al duplicar cotización:", err);
      toast("Error al duplicar: " + (err.message || err), true);
    } finally {
      this._unlock();
    }
  },

  async remove(numero) {
    numero = numero || this._editingNumero || (document.getElementById("f_numero_display") ? document.getElementById("f_numero_display").dataset.numero : null);
    if (!numero) {
      return toast("No se encontró el número de la cotización a eliminar.", true);
    }
    if (!confirm(`¿Estás seguro de que deseas eliminar la cotización ${numero}? Esta acción no se puede deshacer.`)) {
      return;
    }
    if (!this._lock("btnEliminar", "Eliminando...")) return;

    try {
      await this._waitReady();
      const sb = getSb();
      if (!sb) {
        return toast("Sin conexión con la nube: la cotización NO se eliminó. Intenta de nuevo.", true);
      }
      const { error } = await sb.from("cotizaciones").delete().eq("numero", numero).select("numero");
      if (error) {
        return toast(`No se pudo eliminar en la nube${error.message ? ": " + error.message : ""}. La cotización NO se eliminó.`, true);
      }
      // Confirmar que la fila realmente ya no existe (detecta rechazos silenciosos de permisos)
      const { data: stillThere, error: checkErr } = await sb.from("cotizaciones").select("numero").eq("numero", numero);
      if (!checkErr && stillThere && stillThere.length) {
        return toast(`La nube rechazó la eliminación de ${numero}. La cotización NO se eliminó.`, true);
      }
      DB.setCotizaciones(DB.getCotizaciones().filter(c => String(c.numero || "").trim() !== String(numero).trim()));
      toast(`✅ Cotización ${numero} eliminada`);
      Router.go("guardadas");
    } catch (e) {
      console.error("Error al eliminar cotización:", e);
      toast("Error al eliminar: " + (e.message || e), true);
    } finally {
      this._unlock();
    }
  },

  async writePdf(record, blob, prepared) {
    if (!blob) {
      try {
        blob = PdfBuilder.build(record);
      } catch (e) {
        console.error(e);
        toast("No se pudo generar el PDF de " + record.numero + ": " + (e.message || e) + ". La cotización sí quedó guardada; corrígela y vuelve a generar el PDF.", true, 9000);
        return false;
      }
    }

    const filename = `${record.numero}.pdf`;
    const res = await FolderSaver.deliver(blob, filename, prepared);

    if (!res.ok) {
      toast(`⚠️ No se pudo guardar el archivo ${filename}. La cotización sí quedó guardada en la nube; vuelve a intentar el PDF desde "Archivo → Guardar como" o revisa la carpeta configurada.`, true, 9000);
      return false;
    }

    if (res.where === "folder") {
      toast(`✅ PDF ${filename} guardado en la carpeta "${res.folderName}"`, false, 5000);
    } else if (res.folderName) {
      toast(`PDF ${filename} descargado (no se pudo escribir en "${res.folderName}")`, false, 7000);
    } else {
      toast(`PDF ${filename} descargado a tu carpeta de Descargas`, false, 6000);
    }

    // Subir a Supabase Storage en segundo plano
    const sb = getSb();
    if (sb) {
      sb.storage.from("cotizaciones-pdf").upload(filename, blob, { upsert: true }).catch(e => {
        console.warn("Error subiendo PDF a Supabase Storage:", e);
      });
    }
    return true;
  }
};

/* ============================================================
   GENERADOR DE PDF (jsPDF) — diseño profesional y limpio
   ============================================================ */
const PdfBuilder = {
  PAGE_W: 612,
  PAGE_H: 792,
  M: 28.35,

  build(r) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: "pt", format: [this.PAGE_W, this.PAGE_H], orientation: "p" });
    this.renderContent(doc, r);
    this.renderPageFooters(doc);
    return doc.output("blob");
  },

  // Dibuja en el PDF los trazos del logo de la pantalla inicial (#logoMM):
  // se ve nítido a cualquier tamaño y casi no pesa. Los trazos solo usan M, L, H, V, C y Z absolutos.
  drawLogo(doc, x, y, maxW, maxH) {
    const svg = document.getElementById("logoMM");
    if (!svg) throw new Error("no se encontró el logo en la página");
    const [vx, vy, vw, vh] = svg.getAttribute("viewBox").split(/\s+/).map(Number);
    const k = Math.min(maxW / vw, maxH / vh);
    const px = n => x + (n - vx) * k;
    const py = n => y + (n - vy) * k;

    svg.querySelectorAll("path").forEach(p => {
      const tokens = p.getAttribute("d").match(/[a-zA-Z]|-?\d*\.?\d+/g);
      const ops = [];
      let cmd = "", cx = 0, cy = 0, i = 0;
      const num = () => Number(tokens[i++]);
      while (i < tokens.length) {
        if (/[a-zA-Z]/.test(tokens[i])) cmd = tokens[i++];
        if (cmd === "Z") { ops.push({ op: "h" }); continue; }
        if (cmd === "C") {
          const c = [num(), num(), num(), num(), num(), num()];
          cx = c[4]; cy = c[5];
          ops.push({ op: "c", c: c.map((n, j) => j % 2 ? py(n) : px(n)) });
          continue;
        }
        if (cmd === "M" || cmd === "L") { cx = num(); cy = num(); }
        else if (cmd === "H") cx = num();
        else if (cmd === "V") cy = num();
        else throw new Error("trazo no soportado: " + cmd);
        ops.push({ op: cmd === "M" ? "m" : "l", c: [px(cx), py(cy)] });
      }
      doc.setFillColor(p.closest("[fill]").getAttribute("fill"));
      doc.path(ops);
      doc.fillEvenOdd();
    });
  },

  renderContent(doc, r) {
    const M = this.M;
    const pageW = this.PAGE_W;
    const pageH = this.PAGE_H;
    const bottomLimit = pageH - 48;
    const contentW = pageW - 2 * M;
    const navy = [27, 58, 107];
    const bgBadge = [238, 242, 247];
    const bgPanel = [250, 251, 252];
    const bgZebra = [247, 249, 251];
    const border = [214, 222, 232];
    const borderSoft = [230, 234, 240];
    const textDark = [43, 43, 43];
    const textMuted = [102, 102, 102];
    const labelKey = [138, 148, 163];

    let y = 28;

    const ensureSpace = (yy, needed) => {
      if (yy + needed <= bottomLimit) return yy;
      doc.addPage([pageW, pageH], "p");
      return M + 8;
    };

    // 1. ENCABEZADO: Logo + Información de la empresa
    const logoW = 120, logoH = 48;
    try {
      this.drawLogo(doc, M, y + 2, logoW, logoH);
    } catch (e) {
      console.warn("No se pudo dibujar el logo en el PDF:", e);
    }

    const infoX = M + logoW + 12;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(...navy);
    doc.text("REPRESENTACIONES M&M MEDICAL SAS", infoX, y + 10);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(...textMuted);
    const compLines = [
      "NIT: 901265748-6",
      "Calle 32 # 29 - 17 Barrio La Aurora, Bucaramanga - Santander",
      "Tel: 3153761841 - 3045393418 - 3162230465",
      "ventas.representacionesmym@gmail.com",
      "www.representacionesmymmedical.com"
    ];
    compLines.forEach((line, idx) => {
      doc.text(line, infoX, y + 21 + idx * 9.5);
    });

    // Badge Cotización
    const badgeW = 120;
    const badgeX = pageW - M - badgeW;
    const badgeY = y;

    doc.setFillColor(...navy);
    doc.roundedRect(badgeX, badgeY, badgeW, 20, 3, 3, "F");
    doc.rect(badgeX, badgeY + 16, badgeW, 4, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text("COTIZACIÓN", badgeX + badgeW / 2, badgeY + 14, { align: "center" });

    doc.setFillColor(...bgBadge);
    doc.setDrawColor(...border);
    doc.setLineWidth(0.8);
    doc.rect(badgeX, badgeY + 20, badgeW, 20, "FD");
    doc.setTextColor(...navy);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.text(String(r.numero || "C-2026-1"), badgeX + badgeW / 2, badgeY + 34, { align: "center" });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...textMuted);
    doc.text("Fecha: " + (r.fecha || ""), badgeX + badgeW, badgeY + 52, { align: "right" });

    y += 66;

    // Línea divisoria azul
    doc.setDrawColor(...navy);
    doc.setLineWidth(2);
    doc.line(M, y, pageW - M, y);
    y += 12;

    // 2. PANEL DE INFORMACIÓN DEL CLIENTE (Anchos optimizados para evitar textos cortados)
    const clientCells = [
      { label: "CLIENTE", value: r.cliente || "—", w: contentW * 0.34 },
      { label: "NIT", value: r.nit || "—", w: contentW * 0.18 },
      { label: "CIUDAD", value: r.ciudad || "—", w: contentW * 0.26 },
      { label: "CONTACTO", value: r.contacto || "—", w: contentW * 0.22 }
    ];
    y = ensureSpace(y, 80);
    y = this.renderPanel(doc, clientCells, M, y, contentW, bgPanel, border, labelKey, textDark);
    y += 8;

    // 3. CONDICIONES COMERCIALES
    const termsCells = [
      { label: "TIEMPO DE ENTREGA", value: r.tiempoEntrega || "—", w: contentW * 0.34 },
      { label: "FORMA DE PAGO", value: r.formaPago || "—", w: contentW * 0.33 },
      { label: "VALIDEZ DE LA OFERTA", value: r.validez || "15 días", w: contentW * 0.33 }
    ];
    y = ensureSpace(y, 80);
    y = this.renderPanel(doc, termsCells, M, y, contentW, bgPanel, border, labelKey, textDark);
    y += 14;

    // 4. TABLA DE PRODUCTOS
    const showImages = r.showImages !== undefined ? !!r.showImages : (STATE.config && !!STATE.config.showImages);

    let cols = [];
    if (showImages) {
      const numW = 20;
      const imgW = 75;
      const codW = 76;
      const cantW = 32;
      const vuW = 68;
      const ivaW = 36;
      const vtW = 72;
      const descW = contentW - numW - imgW - codW - cantW - vuW - ivaW - vtW;
      cols = [
        { key: "num", label: "N°", w: numW, align: "center" },
        { key: "imagen", label: "IMAGEN", w: imgW, align: "center" },
        { key: "codigo", label: "CÓDIGO", w: codW, align: "center" },
        { key: "descripcion", label: "DESCRIPCIÓN", w: descW, align: "left" },
        { key: "cantidad", label: "CANT.", w: cantW, align: "center" },
        { key: "vrUnitario", label: "VR. UNITARIO", w: vuW, align: "right" },
        { key: "ivaPct", label: "IVA %", w: ivaW, align: "center" },
        { key: "valorTotal", label: "VR. TOTAL", w: vtW, align: "right" }
      ];
    } else {
      const numW = 24;
      const codW = 76;
      const cantW = 36;
      const vuW = 72;
      const ivaW = 40;
      const vtW = 76;
      const descW = contentW - numW - codW - cantW - vuW - ivaW - vtW;
      cols = [
        { key: "num", label: "N°", w: numW, align: "center" },
        { key: "codigo", label: "CÓDIGO", w: codW, align: "center" },
        { key: "descripcion", label: "DESCRIPCIÓN", w: descW, align: "left" },
        { key: "cantidad", label: "CANT.", w: cantW, align: "center" },
        { key: "vrUnitario", label: "VR. UNITARIO", w: vuW, align: "right" },
        { key: "ivaPct", label: "IVA %", w: ivaW, align: "center" },
        { key: "valorTotal", label: "VR. TOTAL", w: vtW, align: "right" }
      ];
    }

    const drawTableHeader = (yy) => {
      doc.setFillColor(...navy);
      doc.roundedRect(M, yy, contentW, 20, 3, 3, "F");
      doc.rect(M, yy + 15, contentW, 5, "F");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(8);
      doc.setTextColor(255, 255, 255);
      let curX = M;
      cols.forEach(c => {
        let tx = curX + 6;
        if (c.align === "center") tx = curX + c.w / 2;
        else if (c.align === "right") tx = curX + c.w - 6;
        doc.text(c.label, tx, yy + 13, { align: c.align });
        curX += c.w;
      });
      return yy + 20;
    };

    y = ensureSpace(y, 34);
    y = drawTableHeader(y);

    const items = Array.isArray(r.items) ? r.items : [];
    doc.setLineWidth(0.6);

    const descCol = cols.find(c => c.key === "descripcion");

    items.forEach((it, idx) => {
      const vt = (Number(it.cantidad) || 0) * (Number(it.vrUnitario) || 0);
      const isEven = idx % 2 === 1;

      doc.setFont("helvetica", "normal");
      doc.setFontSize(8.5);
      const descLines = doc.splitTextToSize(String(it.descripcion || ""), (descCol ? descCol.w : 150) - 12);
      const minRowH = (showImages && it.imagen) ? 58 : (showImages ? 28 : 20);
      const rowH = Math.max(minRowH, 10 + descLines.length * 10);

      const yBefore = y;
      y = ensureSpace(y, rowH);
      if (y !== yBefore) y = drawTableHeader(y);

      if (isEven) {
        doc.setFillColor(...bgZebra);
        doc.rect(M, y, contentW, rowH, "F");
      }

      doc.setDrawColor(...borderSoft);
      doc.line(M, y + rowH, pageW - M, y + rowH);

      doc.setTextColor(...textDark);

      // Posición vertical del texto de una línea: centrado verticalmente exacto
      const textY = y + rowH / 2 + 3;

      cols.forEach(c => {
        const colIdx = cols.indexOf(c);
        const colX = M + cols.slice(0, colIdx).reduce((acc, prev) => acc + prev.w, 0);

        if (c.key === "num") {
          doc.text(String(idx + 1), colX + c.w / 2, textY, { align: "center" });
        } else if (c.key === "imagen") {
          if (it.imagen) {
            try {
              const maxW = c.w - 10;
              const maxH = rowH - 8;
              let imgW = maxW, imgH = maxH;
              if (doc.getImageProperties) {
                const props = doc.getImageProperties(it.imagen);
                if (props && props.width && props.height) {
                  const ratio = Math.min(maxW / props.width, maxH / props.height);
                  imgW = props.width * ratio;
                  imgH = props.height * ratio;
                }
              }
              const ix = colX + (c.w - imgW) / 2;
              const iy = y + (rowH - imgH) / 2;
              doc.addImage(it.imagen, "JPEG", ix, iy, imgW, imgH, undefined, "FAST");
            } catch (e1) {
              try {
                const ix = colX + 5;
                const iy = y + 4;
                doc.addImage(it.imagen, "PNG", ix, iy, c.w - 10, rowH - 8, undefined, "FAST");
              } catch (e2) {
                console.warn("Error agregando imagen a PDF:", e2);
              }
            }
          }
        } else if (c.key === "codigo") {
          doc.text(String(it.codigo || ""), colX + c.w / 2, textY, { align: "center" });
        } else if (c.key === "descripcion") {
          const descY = y + (rowH - descLines.length * 10) / 2 + 7.5;
          doc.text(descLines, colX + 6, descY);
        } else if (c.key === "cantidad") {
          doc.text(String(it.cantidad || 0), colX + c.w / 2, textY, { align: "center" });
        } else if (c.key === "vrUnitario") {
          doc.text(fmtCOP(it.vrUnitario), colX + c.w - 6, textY, { align: "right" });
        } else if (c.key === "ivaPct") {
          const ivaStr = Math.round((Number(it.ivaPct) || 0) * 100) + "%";
          doc.text(ivaStr, colX + c.w / 2, textY, { align: "center" });
        } else if (c.key === "valorTotal") {
          doc.text(fmtCOP(vt), colX + c.w - 6, textY, { align: "right" });
        }
      });

      y += rowH;
    });

    y += 8;

    y = ensureSpace(y, 106);

    // 5. TOTALES
    const totW = 195;
    const totX = pageW - M - totW;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(...textDark);
    doc.text("Subtotal:", totX + 10, y + 12);
    doc.text(fmtCOP(r.subtotal), totX + totW - 10, y + 12, { align: "right" });
    y += 16;

    doc.text("IVA:", totX + 10, y + 12);
    doc.text(fmtCOP(r.iva), totX + totW - 10, y + 12, { align: "right" });
    y += 16;

    doc.setDrawColor(...border);
    doc.setLineWidth(0.8);
    doc.line(totX, y, totX + totW, y);
    y += 3;

    doc.setFillColor(...navy);
    doc.roundedRect(totX, y, totW, 22, 3, 3, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.text("TOTAL:", totX + 12, y + 15);
    doc.text(fmtCOP(r.total), totX + totW - 12, y + 15, { align: "right" });
    y += 34;

    // 5.1 OBSERVACIÓN DE LOS PRODUCTOS (OPCIONAL)
    let obsText = (r.observaciones && r.observaciones.trim()) || DEFAULT_OBSERVACIONES;
    let obsProdText = (r.observacionesProductos !== undefined && r.observacionesProductos !== null)
      ? String(r.observacionesProductos).trim()
      : DEFAULT_OBSERVACIONES_PRODUCTOS;
    const obsMatch = obsText.match(/^\[OBS_PRODUCTOS\]([\s\S]*?)\[\/OBS_PRODUCTOS\]\s*/);
    if (obsMatch) {
      if (!obsProdText) obsProdText = obsMatch[1].trim();
      obsText = obsText.slice(obsMatch[0].length).trim() || DEFAULT_OBSERVACIONES;
    }

    if (obsProdText) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.6);
      const obsProdLines = doc.splitTextToSize(obsProdText, contentW - 20);
      const obsProdH = Math.max(34, 22 + obsProdLines.length * 9.5);

      y = ensureSpace(y, obsProdH + 12);
      const pBoxTop = y;

      doc.setFillColor(...bgPanel);
      doc.setDrawColor(...border);
      doc.setLineWidth(0.8);
      doc.roundedRect(M, pBoxTop, contentW, obsProdH, 4, 4, "FD");

      doc.setFont("helvetica", "bold");
      doc.setFontSize(8);
      doc.setTextColor(...navy);
      doc.text("OBSERVACIÓN DE PRODUCTOS", M + 10, pBoxTop + 14);

      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.6);
      doc.setTextColor(...textDark);
      doc.text(obsProdLines, M + 10, pBoxTop + 25);

      y = pBoxTop + obsProdH + 10;
    }

    // 6. OBSERVACIONES + FIRMA
    const obsW = contentW * 0.58;
    const firW = contentW - obsW - 12;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.6);
    const obsLines = doc.splitTextToSize(obsText, obsW - 20);
    const obsH = Math.max(92, 24 + obsLines.length * 10);

    y = ensureSpace(y, obsH + 26);
    const boxTop = y;

    doc.setFillColor(...bgPanel);
    doc.setDrawColor(...border);
    doc.setLineWidth(0.8);
    doc.roundedRect(M, boxTop, obsW, obsH, 4, 4, "FD");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(...navy);
    doc.text("OBSERVACIONES Y CONDICIONES", M + 10, boxTop + 14);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.6);
    doc.setTextColor(...textDark);
    doc.text(obsLines, M + 10, boxTop + 26);

    const firX = M + obsW + 12;
    doc.setFillColor(...bgPanel);
    doc.setDrawColor(...border);
    doc.setLineWidth(0.8);
    doc.roundedRect(firX, boxTop, firW, obsH, 4, 4, "FD");

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(...textMuted);
    doc.text("Cordialmente,", firX + 12, boxTop + 24);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(...navy);
    doc.text(String(r.asesor || "Equipo de Ventas"), firX + 12, boxTop + 52);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...textMuted);
    doc.text("Representaciones M&M Medical SAS", firX + 12, boxTop + 65);

    y = boxTop + obsH + 16;

    return y;
  },

  renderPageFooters(doc) {
    const pageW = this.PAGE_W;
    const pageH = this.PAGE_H;
    const M = this.M;
    const footerColor = [154, 163, 177];
    const borderSoft = [230, 234, 240];
    const pages = doc.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
      doc.setPage(i);
      const fy = pageH - 26;
      doc.setDrawColor(...borderSoft);
      doc.setLineWidth(0.6);
      doc.line(M, fy, pageW - M, fy);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.5);
      doc.setTextColor(...footerColor);
      doc.text(
        `Representaciones M&M Medical SAS · Bucaramanga, Colombia · Documento generado electrónicamente · Página ${i} de ${pages}`,
        pageW / 2,
        fy + 12,
        { align: "center" }
      );
    }
  },

  renderPanel(doc, cells, x0, y0, totalW, bgColor, borderColor, labelColor, valColor) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    const wrapped = cells.map(c => doc.splitTextToSize(String(c.value || "—"), c.w - 12));
    const maxLines = Math.max(1, ...wrapped.map(l => l.length));
    const h = 18 + maxLines * 11;

    doc.setFillColor(...bgColor);
    doc.setDrawColor(...borderColor);
    doc.setLineWidth(0.8);
    doc.roundedRect(x0, y0, totalW, h, 4, 4, "FD");

    let curX = x0;
    cells.forEach((c, idx) => {
      if (idx > 0) {
        doc.setDrawColor(...borderColor);
        doc.line(curX, y0, curX, y0 + h);
      }
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.2);
      doc.setTextColor(...labelColor);
      doc.text(c.label, curX + 6, y0 + 11);

      doc.setFont("helvetica", "bold");
      doc.setFontSize(8.8);
      doc.setTextColor(...valColor);
      doc.text(wrapped[idx], curX + 6, y0 + 23);

      curX += c.w;
    });

    return y0 + h;
  }
};

window.Router = Router;
window.Cotizador = Cotizador;
window.ItemsUI = ItemsUI;
window.Views = Views;
window.DB = DB;
window.AppInit = AppInit;