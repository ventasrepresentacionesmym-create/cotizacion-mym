/* ============================================================
   ÓRDENES DE COMPRA
   Usa los terceros y productos ya sincronizados (app.js). El precio nunca
   se toma del catálogo: siempre se escribe a mano.
   Tabla en la nube: sql/ordenes_compra.sql
   ============================================================ */
const OC_CONDICIONES =
  "No se reciben productos con fecha de vencimiento menor de 24 meses.\n" +
  "No se reciben productos con registro INVIMA vencido.";
const OC_FIRMA = { nombre: "Orlando Mateus Álvarez", cargo: "Gerente Comercial" };
const OC_CARPETA = "ORDENES DE COMPRA";

const Ordenes = {
  lista: [],
  items: [],
  editId: null,
  tablaFalta: false,
  _busy: false,
  _numeroManual: false,

  // Un mismo proveedor se reconoce por su NIT; si no tiene, por su nombre
  clave(nombre, nit) {
    return String(nit || "").replace(/\D/g, "") || norm(nombre).replace(/\s+/g, " ").trim();
  },

  delProveedor(nombre, nit) {
    const k = this.clave(nombre, nit), n = norm(nombre).trim();
    return this.lista.filter(o => o.proveedor_clave === k || norm(o.proveedor_nombre).trim() === n);
  },

  nuevoItem() {
    return { codigo: "", descripcion: "", cantidad: 1, vrUnitario: 0, ivaPct: 0.19 };
  },

  totales(items) {
    let subtotal = 0, iva = 0;
    items.forEach(it => {
      const vt = (Number(it.cantidad) || 0) * (Number(it.vrUnitario) || 0);
      subtotal += vt;
      iva += vt * (Number(it.ivaPct) || 0);
    });
    return { subtotal, iva, total: subtotal + iva };
  },

  // Trae las órdenes de la nube. Lanza un error si no se pudieron leer.
  async cargar() {
    const sb = getSb();
    if (!sb) throw new Error("no hay conexión con la nube");
    const filas = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from("ordenes_compra").select("*")
        .order("created_at", { ascending: false }).order("id").range(from, from + 999);
      if (error) {
        this.tablaFalta = error.code === "PGRST205" || error.code === "42P01";
        throw new Error(this.tablaFalta
          ? "falta crear la tabla de órdenes de compra en Supabase (archivo sql/ordenes_compra.sql)"
          : error.message);
      }
      filas.push(...data);
      if (data.length < 1000) break;
    }
    this.tablaFalta = false;
    this.lista = filas;
  },

  abrir(id) { Router.go("orden", { id }); },

  bloquear(si, texto) {
    this._busy = si;
    document.querySelectorAll("#ocActions button").forEach(b => { b.disabled = si; });
    const est = document.getElementById("ocEstado");
    if (est) est.textContent = si ? texto || "" : "";
  },

  sugerirNumero() {
    if (this.editId || this._numeroManual) return;
    const v = id => document.getElementById(id).value.trim();
    const nombre = v("oc_proveedor");
    const prev = nombre ? this.delProveedor(nombre, v("oc_nit")) : [];
    const max = prev.reduce((m, o) => Math.max(m, o.numero), 0);
    document.getElementById("oc_numero").value = max ? max + 1 : "";
    document.getElementById("oc_numero_ayuda").textContent = !nombre ? "Se sugiere al elegir el proveedor"
      : max ? `La última de este proveedor fue la ${max}`
      : "Primera en el sistema: escribe el consecutivo que sigue";
  },

  elegirProveedor(c) {
    const pon = (id, val) => { document.getElementById(id).value = val || ""; };
    pon("oc_proveedor", c.cliente);
    pon("oc_nit", c.nit);
    pon("oc_ciudad", c.ciudad);
    // El directorio no trae asesor, dirección ni teléfono: se recuerdan de la última orden
    const ult = this.delProveedor(c.cliente, c.nit)[0];
    pon("oc_asesor", ult && ult.proveedor_asesor);
    pon("oc_direccion", ult && ult.proveedor_direccion);
    pon("oc_telefono", ult && ult.proveedor_telefono);
    this.sugerirNumero();
  },

  agregar() {
    this.items.push(this.nuevoItem());
    this.pintarItems();
    const cods = document.querySelectorAll("#ocBody .oc-cod");
    cods[cods.length - 1].focus();
  },

  quitar(i) {
    this.items.splice(i, 1);
    if (!this.items.length) this.items.push(this.nuevoItem());
    this.pintarItems();
  },

  pintarItems() {
    const body = document.getElementById("ocBody");
    body.innerHTML = this.items.map((it, i) => `
      <tr>
        <td class="col-num">${i + 1}</td>
        <td><input class="oc-cod" aria-label="Código" value="${esc(it.codigo)}" placeholder="Código..." autocomplete="off"><div class="ac-list ac-products"></div></td>
        <td><input class="oc-desc" aria-label="Descripción" value="${esc(it.descripcion)}" placeholder="Buscar o escribir producto..." autocomplete="off"><div class="ac-list ac-products"></div></td>
        <td><input class="oc-cant num" aria-label="Cantidad" type="number" min="0" step="any" value="${it.cantidad}"></td>
        <td><input class="oc-vu num" aria-label="Valor unitario" type="number" min="0" step="any" value="${it.vrUnitario || ""}" placeholder="Precio"></td>
        <td><input class="oc-iva num" aria-label="IVA %" type="number" min="0" step="1" value="${Math.round(it.ivaPct * 100)}"></td>
        <td class="num oc-vt"></td>
        <td class="col-act"><button type="button" class="btn-row-act btn-remove" title="Eliminar fila">✕</button></td>
      </tr>`).join("");

    const buscar = q => DB.getDatos().filter(d => matchSearch((d[0] || "") + " " + (d[1] || ""), q));
    const tarjeta = d => `
      <div class="ac-prod-top"><span class="ac-badge-code">${esc(d[0])}</span>
      <span class="ac-badge-iva">IVA ${Math.round((Number(d[2]) || 0) * 100)}%</span></div>
      <div class="ac-prod-name">${esc(d[1])}</div>`;

    [...body.rows].forEach((tr, i) => {
      const it = this.items[i], $ = s => tr.querySelector(s);
      const elegir = d => {
        it.codigo = d[0] || "";
        it.descripcion = d[1] || "";
        it.ivaPct = Number(d[2]) || 0;
        it.vrUnitario = 0; // el precio de otro producto no debe quedarse en la fila
        this.pintarItems();
        document.getElementById("ocBody").rows[i].querySelector(".oc-cant").select();
      };
      [".oc-cod", ".oc-desc"].forEach(s => attachAutocomplete($(s), $(s).nextElementSibling, buscar, tarjeta, elegir, "ac-prod-card"));
      $(".oc-cod").addEventListener("input", e => { it.codigo = e.target.value; });
      $(".oc-desc").addEventListener("input", e => { it.descripcion = e.target.value; });
      $(".oc-cant").addEventListener("input", e => { it.cantidad = parseNum(e.target.value); this.recalcular(); });
      $(".oc-vu").addEventListener("input", e => { it.vrUnitario = parseNum(e.target.value); e.target.classList.remove("err"); this.recalcular(); });
      $(".oc-iva").addEventListener("input", e => { it.ivaPct = parseNum(e.target.value) / 100; this.recalcular(); });
      $(".btn-remove").addEventListener("click", () => this.quitar(i));
    });
    this.recalcular();
  },

  recalcular() {
    document.querySelectorAll("#ocBody .oc-vt").forEach((td, i) => {
      const it = this.items[i];
      td.textContent = fmtCOP(it.cantidad * it.vrUnitario);
    });
    const t = this.totales(this.items);
    document.getElementById("oc_subtotal").textContent = fmtCOP(t.subtotal);
    document.getElementById("oc_iva").textContent = fmtCOP(t.iva);
    document.getElementById("oc_total").textContent = fmtCOP(t.total);
  },

  // Lee y revisa el formulario. Devuelve null (y avisa) si falta algo.
  leer() {
    const v = id => document.getElementById(id).value.trim();
    document.querySelectorAll("#view-orden .err").forEach(e => e.classList.remove("err"));
    const falta = [];
    const marcar = (el, txt) => { el.classList.add("err"); if (!falta.includes(txt)) falta.push(txt); };
    [["oc_proveedor", "Proveedor"], ["oc_fecha", "Fecha"], ["oc_elaboro", "Elaboró"]]
      .forEach(([id, txt]) => { if (!v(id)) marcar(document.getElementById(id), txt); });
    const numero = Number(v("oc_numero"));
    if (!Number.isInteger(numero) || numero < 1) marcar(document.getElementById("oc_numero"), "N.° de orden");

    const items = [];
    [...document.getElementById("ocBody").rows].forEach((tr, i) => {
      const it = this.items[i];
      const vacia = !String(it.codigo).trim() && !String(it.descripcion).trim();
      if (vacia && !(it.vrUnitario > 0)) return;
      if (vacia) marcar(tr.querySelector(".oc-desc"), "Descripción del producto");
      if (!(it.cantidad > 0)) marcar(tr.querySelector(".oc-cant"), "Cantidad");
      if (!(it.vrUnitario > 0)) marcar(tr.querySelector(".oc-vu"), "Valor unitario");
      items.push({ ...it, codigo: String(it.codigo).trim(), descripcion: String(it.descripcion).trim() });
    });
    if (!items.length) falta.push("al menos un producto");
    if (falta.length) { toast("Falta completar: " + falta.join(", "), true, 6000); return null; }

    return {
      numero, fecha: v("oc_fecha"),
      proveedor_clave: this.clave(v("oc_proveedor"), v("oc_nit")),
      proveedor_nombre: v("oc_proveedor"), proveedor_nit: v("oc_nit"), proveedor_ciudad: v("oc_ciudad"),
      proveedor_direccion: v("oc_direccion"), proveedor_telefono: v("oc_telefono"), proveedor_asesor: v("oc_asesor"),
      elaboro: v("oc_elaboro"), observaciones: v("oc_obs"), condiciones: v("oc_cond"),
      items, ...this.totales(items), updated_at: new Date().toISOString()
    };
  },

  async guardar(conPdf) {
    if (this._busy) return;
    const orden = this.leer();
    if (!orden) return;
    this.bloquear(true, "Guardando...");
    try {
      // Primero la carpeta: Chrome exige que el permiso se pida justo después del clic
      const destino = conPdf ? await FolderSaver.prepare() : null;
      const pdf = conPdf ? OrdenPdf.crear(orden) : null; // si el PDF falla, no se guarda nada
      const sb = getSb();
      if (!sb) throw new Error("no hay conexión con la nube");
      const tabla = sb.from("ordenes_compra");
      const { data, error } = this.editId
        ? await tabla.update(orden).eq("id", this.editId).select("id")
        : await tabla.insert(orden).select("id");
      if (error && error.code === "23505") {
        document.getElementById("oc_numero").classList.add("err");
        toast(`Ya existe la orden ${orden.numero} de ${orden.proveedor_nombre}. Cambia el número y guarda de nuevo.`, true, 7000);
        return;
      }
      if (error) throw new Error(error.code === "PGRST205" || error.code === "42P01"
        ? "falta crear la tabla de órdenes de compra en Supabase" : error.message);
      if (!data || !data.length) throw new Error("la orden ya no existe en la nube o no hay permiso para cambiarla");

      if (conPdf) await this.entregarPdf(pdf, orden, destino);
      else toast(`✅ Orden ${orden.numero} de ${orden.proveedor_nombre} guardada`);
      Router.go("ordenes", { year: Number(orden.fecha.slice(0, 4)) });
    } catch (e) {
      console.error("Error al guardar la orden:", e);
      toast("La orden NO se guardó: " + (e.message || e), true, 8000);
    } finally {
      this.bloquear(false);
    }
  },

  async entregarPdf(pdf, orden, destino) {
    const archivo = `ORDEN DE COMPRA No. ${orden.numero} - ${orden.proveedor_nombre}`
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120).replace(/[. ]+$/, "") + ".pdf";
    if (destino.mode === "folder") {
      try {
        const sub = await destino.handle.getDirectoryHandle(OC_CARPETA, { create: true });
        destino = { ...destino, handle: sub, folderName: `${destino.folderName}/${OC_CARPETA}` };
      } catch (e) { console.warn("No se pudo abrir la subcarpeta de órdenes; se usa la principal:", e); }
    }
    const r = await FolderSaver.deliver(pdf, archivo, destino);
    if (!r.ok) toast("La orden quedó guardada, pero no se pudo crear el PDF. Ábrela y vuelve a generarlo.", true, 8000);
    else toast(r.where === "folder" ? `✅ Orden guardada. PDF en "${r.folderName}"` : "✅ Orden guardada. PDF en tu carpeta de Descargas", false, 6000);
  },

  async eliminar() {
    const o = this.lista.find(x => x.id === this.editId);
    if (this._busy || !o) return;
    if (!confirm(`¿Eliminar la orden ${o.numero} de ${o.proveedor_nombre}? Esta acción no se puede deshacer.`)) return;
    this.bloquear(true, "Eliminando...");
    try {
      const { data, error } = await getSb().from("ordenes_compra").delete().eq("id", o.id).select("id");
      if (error) throw new Error(error.message);
      if (!data || !data.length) throw new Error("la nube no confirmó la eliminación");
      toast(`✅ Orden ${o.numero} eliminada`);
      Router.go("ordenes");
    } catch (e) {
      toast("No se pudo eliminar: " + (e.message || e), true, 7000);
    } finally {
      this.bloquear(false);
    }
  }
};
window.Ordenes = Ordenes;

/* ---------- FORMULARIO ---------- */
Views.renderOrden = async function (id) {
  const el = document.getElementById("view-orden");
  const turno = Ordenes._turno = {};
  Ordenes.editId = null;
  el.innerHTML = `<div class="empty">Cargando...</div>`;
  // Siempre con datos frescos: otro equipo pudo crear o cambiar órdenes
  let aviso = "";
  try {
    if (AppInit.ready) await AppInit.ready;
    await Ordenes.cargar();
  } catch (e) { aviso = e.message || String(e); }
  if (Ordenes._turno !== turno || Router.current !== "orden") return;
  const src = id ? Ordenes.lista.find(x => x.id === id) : null;
  if (id && (aviso || !src)) {
    toast(aviso ? "No se pudo abrir la orden: " + aviso : "Esa orden ya fue eliminada desde otro equipo.", true, 7000);
    return Router.go("ordenes");
  }

  const d = src || {};
  const hoy = new Date();
  const fecha = d.fecha || `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, "0")}-${String(hoy.getDate()).padStart(2, "0")}`;
  const elaboran = [...new Set([...DB.getCYP().asesores, d.elaboro].filter(Boolean))];
  Ordenes.editId = src ? src.id : null;
  Ordenes._numeroManual = false;
  Ordenes.items = src && src.items.length ? JSON.parse(JSON.stringify(src.items)) : [Ordenes.nuevoItem()];

  const campo = (idc, txt, val, ph = "") =>
    `<div><label for="${idc}">${txt}</label><input id="${idc}" value="${esc(val || "")}" placeholder="${ph}" autocomplete="off"></div>`;

  el.innerHTML = `
    <div class="section-head">
      <h2>${src ? `Orden de compra ${src.numero} · ${esc(src.proveedor_nombre)}` : "Nueva orden de compra"}</h2>
      <span class="back" onclick="Router.go('home')">← Volver al inicio</span>
    </div>
    ${aviso ? `<div class="card oc-aviso">Por ahora no se pueden guardar órdenes: ${esc(aviso)}.</div>` : ""}
    <div class="card">
      <div class="grid g4">
        <div class="field" style="grid-column:span 2"><label for="oc_proveedor">Proveedor *</label>
          <input id="oc_proveedor" value="${esc(d.proveedor_nombre || "")}" placeholder="Buscar en terceros o escribir..." autocomplete="off">
          <div class="ac-list" id="oc_ac_prov"></div></div>
        ${campo("oc_nit", "NIT", d.proveedor_nit)}
        ${campo("oc_ciudad", "Ciudad", d.proveedor_ciudad)}
      </div>
      <div class="grid g3" style="margin-top:14px">
        ${campo("oc_asesor", "Asesor del proveedor", d.proveedor_asesor, "Opcional")}
        ${campo("oc_direccion", "Dirección", d.proveedor_direccion, "Opcional")}
        ${campo("oc_telefono", "Teléfono", d.proveedor_telefono, "Opcional")}
      </div>
      <div class="grid g3" style="margin-top:14px">
        <div><label for="oc_numero">N.° de orden *</label><input id="oc_numero" type="number" min="1" step="1" value="${d.numero || ""}">
          <div class="oc-ayuda" id="oc_numero_ayuda"></div></div>
        <div><label for="oc_fecha">Fecha *</label><input id="oc_fecha" type="date" value="${esc(fecha)}"></div>
        <div><label for="oc_elaboro">Elaboró *</label><select id="oc_elaboro"><option value="">Selecciona...</option>
          ${elaboran.map(a => `<option ${a === d.elaboro ? "selected" : ""}>${esc(a)}</option>`).join("")}</select></div>
      </div>
    </div>
    <div class="card">
      <div class="section-head" style="margin-bottom:12px"><h3 style="margin:0;font-size:15px;color:var(--azul-950)">Productos</h3>
        <button type="button" class="btn btn-accent" onclick="Ordenes.agregar()">+ Agregar producto</button></div>
      <div class="items-table-wrap"><table class="items-table oc-table"><thead><tr>
        <th style="width:4%">N°</th><th style="width:15%">Código</th><th>Descripción</th><th style="width:9%">Cant.</th>
        <th style="width:13%">Vr. unit.</th><th style="width:7%">IVA %</th><th style="width:13%;text-align:right">Vr. total</th><th style="width:5%"></th>
      </tr></thead><tbody id="ocBody"></tbody></table></div>
      <div class="totals"><table>
        <tr><td>Subtotal</td><td id="oc_subtotal"></td></tr><tr><td>IVA</td><td id="oc_iva"></td></tr>
        <tr class="total"><td>TOTAL</td><td id="oc_total"></td></tr></table></div>
    </div>
    <div class="card grid g2">
      <div><label for="oc_cond">Condiciones de recepción</label><textarea id="oc_cond">${esc(src ? src.condiciones : OC_CONDICIONES)}</textarea></div>
      <div><label for="oc_obs">Observaciones</label><textarea id="oc_obs" placeholder="Opcional. Ej.: favor despachar urgente">${esc(d.observaciones || "")}</textarea></div>
    </div>
    <div class="btn-row" id="ocActions">
      <button type="button" class="btn btn-ghost" onclick="Ordenes.guardar(false)">${src ? "Guardar cambios" : "Guardar orden"}</button>
      <button type="button" class="btn btn-accent" onclick="Ordenes.guardar(true)">Guardar y generar PDF</button>
      ${src ? `<button type="button" class="btn btn-danger" onclick="Ordenes.eliminar()">Eliminar orden</button>` : ""}
      <span id="ocEstado" class="oc-ayuda" role="status" style="align-self:center"></span>
      <button type="button" class="btn btn-ghost" style="margin-left:auto" onclick="Router.go('ordenes')">Ver órdenes guardadas</button>
    </div>`;

  attachAutocomplete(document.getElementById("oc_proveedor"), document.getElementById("oc_ac_prov"),
    q => DB.getCYP().clientes.filter(c => matchSearch((c.cliente || "") + " " + (c.nit || ""), q)),
    c => `<div class="c1">${esc(c.cliente)}</div><div class="c2">${esc(c.nit || "")} · ${esc(c.ciudad || "")}</div>`,
    c => Ordenes.elegirProveedor(c));
  ["oc_proveedor", "oc_nit"].forEach(i => document.getElementById(i).addEventListener("change", () => Ordenes.sugerirNumero()));
  document.getElementById("oc_numero").addEventListener("input", e => { Ordenes._numeroManual = e.target.value !== ""; });
  Ordenes.pintarItems();
  Ordenes.sugerirNumero();
};

/* ---------- LISTADO ---------- */
Views.renderOrdenes = async function (year) {
  const el = document.getElementById("view-ordenes");
  let anio = year || new Date().getFullYear();
  el.innerHTML = `
    <div class="section-head"><h2>Órdenes de compra guardadas</h2>
      <span class="back" onclick="Router.go('home')">← Volver al inicio</span></div>
    <div class="year-tabs" id="ocYears" role="group" aria-label="Año de las órdenes"></div>
    <div class="card">
      <div class="search-bar search-bar-dual">
        <input id="ocBuscar" aria-label="Buscar por número o proveedor" placeholder="Buscar por N.° o proveedor..." autocomplete="off">
        <input id="ocBuscarProd" aria-label="Buscar por producto" placeholder="Buscar por producto o código..." autocomplete="off">
      </div>
      <div class="list-row head"><span>N.°</span><span>Proveedor</span><span>Fecha</span><span>Elaboró</span><span style="justify-content:flex-end">Total</span></div>
      <div id="ocList"><div class="empty">Cargando...</div></div>
    </div>`;
  const list = document.getElementById("ocList");
  const pintar = () => {
    const anioDe = o => Number(String(o.fecha).slice(0, 4));
    const q = document.getElementById("ocBuscar").value.trim(), qp = document.getElementById("ocBuscarProd").value.trim();
    const halladas = Ordenes.lista.filter(o =>
      (!q || matchSearch(o.numero + " " + o.proveedor_nombre, q)) &&
      (!qp || o.items.some(it => matchSearch(it.codigo + " " + it.descripcion, qp))));
    // El número junto a cada año cuenta lo que coincide con la búsqueda
    const anios = [...new Set([...Ordenes.lista.map(anioDe), new Date().getFullYear(), anio])].sort((a, b) => b - a);
    const tabs = document.getElementById("ocYears");
    tabs.innerHTML = anios.map(y => `<button type="button" class="year-tab ${y === anio ? "active" : ""}" aria-pressed="${y === anio}">${y} <span>${halladas.filter(o => anioDe(o) === y).length}</span></button>`).join("");
    [...tabs.children].forEach((b, i) => b.addEventListener("click", () => { anio = anios[i]; pintar(); }));

    const filas = halladas.filter(o => anioDe(o) === anio)
      .sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)) || String(b.created_at).localeCompare(String(a.created_at)));
    list.innerHTML = filas.map(o => `
      <div class="list-row"><span class="n">${o.numero}</span><span>${esc(o.proveedor_nombre)}</span><span>${esc(o.fecha)}</span><span>${esc(o.elaboro)}</span>
      <span style="font-family:var(--mono);font-weight:700;color:var(--azul-950);text-align:right">${fmtCOP(o.total)}</span></div>`).join("")
      || `<div class="empty">${q || qp ? "Sin resultados en " + anio : "Todavía no hay órdenes de compra de " + anio}</div>`;
    if (filas.length) [...list.children].forEach((r, i) => r.addEventListener("click", () => Ordenes.abrir(filas[i].id)));
  };
  ["ocBuscar", "ocBuscarProd"].forEach(i => document.getElementById(i).addEventListener("input", pintar));
  try {
    await Ordenes.cargar();
    if (list.isConnected) pintar();
  } catch (e) {
    if (list.isConnected) list.innerHTML = `<div class="empty">No se pudieron leer las órdenes: ${esc(e.message || e)}.</div>`;
  }
};

/* ---------- PDF (carta) ---------- */
const OrdenPdf = {
  crear(o) {
    const doc = new window.jspdf.jsPDF({ unit: "pt", format: [612, 792] });
    const M = 38, R = 612 - M, W = R - M, FIN = 744;
    const azul = [27, 58, 107], teal = [15, 122, 138], texto = [31, 42, 58], suave = [92, 106, 125], linea = [217, 224, 233];
    const t = (s, x, y, tam = 9, negrita = false, color = texto, align = "left") => {
      doc.setFont("helvetica", negrita ? "bold" : "normal"); doc.setFontSize(tam); doc.setTextColor(...color);
      doc.text(s, x, y, { align });
    };
    const partir = (s, ancho, tam, negrita = false) => {
      doc.setFont("helvetica", negrita ? "bold" : "normal"); doc.setFontSize(tam);
      return doc.splitTextToSize(String(s), ancho);
    };
    const nuevaPag = () => { doc.addPage([612, 792]); return 40; };

    // Encabezado
    PdfBuilder.drawLogo(doc, M, 30, 130, 54);
    t("Orden de compra", R, 54, 20, true, azul, "right");
    t(`No. ${o.numero}   |   Fecha: ${o.fecha.split("-").reverse().join("/")}`, R, 72, 10, true, texto, "right");
    doc.setDrawColor(...azul); doc.setLineWidth(2); doc.line(M, 96, R, 96);

    // Comprador y proveedor
    const bloque = (x, titulo, nombre, lineas) => {
      const ancho = W / 2 - 16;
      t(titulo, x, 116, 9, true, teal);
      let y = 131;
      partir(nombre, ancho, 11, true).forEach(l => { t(l, x, y, 11, true, azul); y += 13; });
      lineas.filter(Boolean).forEach(s => partir(s, ancho, 9).forEach(l => { t(l, x, y); y += 12; }));
      return y;
    };
    let y = 8 + Math.max(
      bloque(M, "Comprador", "Representaciones M&M Medical S.A.S", ["NIT 901265748-6", "Calle 32 # 29-17, Barrio La Aurora",
        "Bucaramanga, Santander", "Cel. 315 376 1841 - 316 223 0465", "ventas.representacionesmym@gmail.com"]),
      bloque(M + W / 2 + 16, "Proveedor", o.proveedor_nombre, [o.proveedor_nit && "NIT " + o.proveedor_nit,
        o.proveedor_asesor && "Asesor: " + o.proveedor_asesor, o.proveedor_direccion, o.proveedor_ciudad,
        o.proveedor_telefono && "Tel. " + o.proveedor_telefono]));

    // Productos
    const cols = [["N.°", 24, "center"], ["Código", 78, "left"], ["Descripción", 0, "left"], ["Cant.", 42, "right"],
      ["Vr. unitario", 68, "right"], ["IVA", 34, "center"], ["Vr. total", 74, "right"]];
    cols[2][1] = W - cols.reduce((s, c) => s + c[1], 0);
    let cx = M;
    const pos = cols.map(([, w, al]) => { const x = al === "right" ? cx + w - 6 : al === "center" ? cx + w / 2 : cx + 6; cx += w; return x; });
    const cabeza = () => {
      doc.setFillColor(...azul); doc.rect(M, y, W, 21, "F");
      cols.forEach((c, i) => t(c[0], pos[i], y + 14, 8.5, true, [255, 255, 255], c[2]));
      y += 21;
    };
    cabeza();
    o.items.forEach((it, n) => {
      const cod = partir(it.codigo, cols[1][1] - 10, 8.5, true), desc = partir(it.descripcion, cols[2][1] - 12, 8.5);
      const alto = Math.max(cod.length, desc.length) * 10.5 + 11;
      if (y + alto > FIN) { y = nuevaPag(); cabeza(); }
      const medio = y + alto / 2 + 3;
      const varias = (ls, i, neg, col) => ls.forEach((l, k) => t(l, pos[i], medio + (k - (ls.length - 1) / 2) * 10.5, 8.5, neg, col));
      t(String(n + 1), pos[0], medio, 8.5, false, suave, "center");
      varias(cod, 1, true, azul); varias(desc, 2, false, texto);
      t(Number(it.cantidad).toLocaleString("es-CO"), pos[3], medio, 8.5, false, texto, "right");
      t(fmtCOP(it.vrUnitario), pos[4], medio, 8.5, false, texto, "right");
      t(Math.round(it.ivaPct * 100) + "%", pos[5], medio, 8.5, false, texto, "center");
      t(fmtCOP(it.cantidad * it.vrUnitario), pos[6], medio, 8.5, true, texto, "right");
      y += alto;
      doc.setDrawColor(...linea); doc.setLineWidth(0.7); doc.line(M, y, R, y);
    });

    // Totales
    y += 12;
    if (y + 76 > FIN) y = nuevaPag();
    const tx = R - 205;
    [["Subtotal", o.subtotal], ["IVA", o.iva]].forEach(([k, val]) => {
      t(k, tx + 10, y + 11); t(fmtCOP(val), R - 10, y + 11, 9, false, texto, "right"); y += 17;
    });
    doc.setFillColor(...azul); doc.roundedRect(tx, y + 2, 205, 27, 4, 4, "F");
    t("Total", tx + 10, y + 20, 12, true, [255, 255, 255]);
    t(fmtCOP(o.total), R - 10, y + 20, 12, true, [255, 255, 255], "right");
    y += 46;

    // Condiciones y observaciones
    [["Condiciones de recepción", o.condiciones], ["Observaciones", o.observaciones]].forEach(([titulo, s]) => {
      if (!s) return;
      const ls = partir(s, W, 9);
      if (y + 26 > FIN) y = nuevaPag();
      t(titulo, M, y, 9, true, teal); y += 13;
      ls.forEach(l => { if (y > FIN) y = nuevaPag(); t(l, M, y); y += 12; });
      y += 8;
    });

    // Firmas
    if (y + 74 > FIN) y = nuevaPag();
    y += 44;
    doc.setDrawColor(...texto); doc.setLineWidth(0.8);
    [[M, OC_FIRMA.nombre, OC_FIRMA.cargo], [M + W / 2 + 16, o.elaboro, "Elaboró"]].forEach(([x, nombre, cargo]) => {
      doc.line(x, y, x + W / 2 - 16, y);
      t(nombre, x, y + 14, 9.5, true, azul); t(cargo, x, y + 26, 9, false, suave);
    });
    PdfBuilder.renderPageFooters(doc);
    return doc.output("blob");
  }
};
window.OrdenPdf = OrdenPdf;
